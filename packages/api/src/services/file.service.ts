import { bucketDueDateRange, isFileBranchAuthorized } from '@alacak-takip/domain';
import type { CreateFileInput, SearchFileInput } from '@alacak-takip/shared';
import { Prisma, Role, type ReceivableFile } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { assertAssignableInBranch } from './assignee.util.js';
import { writeAuditLog } from './audit.service.js';
import { authorizeOperation } from './authorization.service.js';
import { customerScopeFilter } from './customer.service.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';
import { generateFileNo } from './sequence.util.js';
import { calendarDayRange, instantDayRange, istanbulDate, localDateToJsDate } from './localDate.util.js';

// §13.1 — the exact scopeFilter shape given in the architecture, applied to
// ReceivableFile instead of the example's generic ctx.
export const fileScopeFilter = (auth: AuthContext): Prisma.ReceivableFileWhereInput => {
  switch (auth.role) {
    case Role.COLLECTION_AGENT: {
      if (!auth.branchId) {
        throw new ForbiddenError('Agent has no assigned branch');
      }
      return { branchId: auth.branchId, assignedUserId: auth.userId };
    }
    case Role.BRANCH_MANAGER: {
      if (!auth.branchId) {
        throw new ForbiddenError('Branch manager has no assigned branch');
      }
      return { branchId: auth.branchId };
    }
    case Role.ACCOUNTING:
    case Role.GENERAL_MANAGER:
      return {};
    case Role.SYSTEM_ADMIN:
      throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

const assertFileAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

const constrainToScope = (auth: AuthContext, branchId: string, assignedUserId: string | undefined) => {
  if (auth.role === Role.COLLECTION_AGENT) {
    return { branchId: auth.branchId as string, assignedUserId: assignedUserId ?? auth.userId };
  }
  if (auth.role === Role.BRANCH_MANAGER) {
    return { branchId: auth.branchId as string, assignedUserId };
  }
  return { branchId, assignedUserId };
};

export type ReceivableFileDto = {
  id: string;
  fileNo: string;
  customerId: string;
  // The customer's (patient's) name, shown beside the file number on every
  // file screen so staff never have to open the customer to know whose it is.
  customerName: string;
  branchId: string;
  assignedUserId: string | null;
  type: string;
  description: string | null;
  currency: string;
  totalAmount: string;
  downPayment: string;
  status: string;
  legalStatus: string;
  openedAt: Date;
  closedAt: Date | null;
};

// Every file read selects the customer's name alongside the file.
const withCustomerName = { customer: { select: { fullName: true } } } as const satisfies Prisma.ReceivableFileInclude;
type FileWithCustomerName = ReceivableFile & { customer: { fullName: string } };

const toFileDto = (f: FileWithCustomerName): ReceivableFileDto => ({
  id: f.id,
  fileNo: f.fileNo,
  customerId: f.customerId,
  customerName: f.customer.fullName,
  branchId: f.branchId,
  assignedUserId: f.assignedUserId,
  type: f.type,
  description: f.description,
  currency: f.currency,
  totalAmount: decimalToMinorUnits(f.totalAmount).toString(),
  downPayment: decimalToMinorUnits(f.downPayment).toString(),
  status: f.status,
  legalStatus: f.legalStatus,
  openedAt: f.openedAt,
  closedAt: f.closedAt,
});

export const createFile = async (
  auth: AuthContext,
  input: CreateFileInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<ReceivableFileDto> => {
  assertFileAccess(auth);
  await authorizeOperation(auth, 'CREATE_FILE', meta, now);
  const { branchId, assignedUserId } = constrainToScope(auth, input.branchId, input.assignedUserId);
  if (assignedUserId !== undefined) {
    await assertAssignableInBranch(prisma, assignedUserId, branchId);
  }

  const downPayment = input.downPayment ?? 0n;

  const file = await prisma.$transaction(async (tx) => {
    // FOR SHARE: a concurrent branch-access revoke (FOR UPDATE on this row)
    // waits for this file to commit, or has already committed and is seen
    // below — the branch check holds for the file actually written.
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${input.customerId}::uuid FOR SHARE`;
    // The customer must already be visible to this actor's scope — a file
    // cannot be opened for a customer the caller couldn't otherwise see.
    const customer = await tx.customer.findFirst({
      where: { id: input.customerId, ...customerScopeFilter(auth) },
      select: { branchId: true, branchAccess: { where: { revokedAt: null }, select: { branchId: true } } },
    });
    if (!customer) {
      throw new NotFoundError('Customer not found');
    }
    // §13.1 single-branch rule: only the home branch or a branch granted
    // access by ACCOUNTING / GM opens files for this customer — whoever asks.
    if (!isFileBranchAuthorized(branchId, customer.branchId, customer.branchAccess.map((a) => a.branchId))) {
      throw new DomainError(
        'CUSTOMER_BRANCH_NOT_AUTHORIZED',
        "This branch has no access to the customer; ACCOUNTING or GENERAL_MANAGER must grant it before a file can be opened here",
      );
    }

    const fileNo = await generateFileNo(tx, now);

    const created = await tx.receivableFile.create({
      data: {
        fileNo,
        customerId: input.customerId,
        branchId,
        type: input.type,
        currency: input.currency,
        totalAmount: minorUnitsToDecimal(input.totalAmount),
        downPayment: minorUnitsToDecimal(downPayment),
        ...(assignedUserId !== undefined ? { assignedUserId } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
      include: withCustomerName,
    });

    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'file.create',
      entityType: 'ReceivableFile',
      entityId: created.id,
      newValue: {
        fileNo: created.fileNo,
        customerId: input.customerId,
        branchId,
        type: input.type,
        currency: input.currency,
        totalAmount: input.totalAmount.toString(),
        downPayment: downPayment.toString(),
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return created;
  });

  return toFileDto(file);
};

export const getFileById = async (auth: AuthContext, id: string): Promise<ReceivableFileDto> => {
  assertFileAccess(auth);
  const scope = fileScopeFilter(auth);
  const file = await prisma.receivableFile.findFirst({ where: { id, ...scope }, include: withCustomerName });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  return toFileDto(file);
};

export type FileSearchResult = { items: ReceivableFileDto[]; total: number; page: number; pageSize: number };

// An active plan holding an overdue (or partly paid and overdue)
// installment, optionally owed within a date range — the same definition
// the executive summary uses for "Gecikmede" and its aging buckets. The
// range applies to the effective due date (§8.1: a carried remainder is
// owed on the date it moved to), as the summary's SQL reads it.
const hasOverdueInstallment = (dueDate?: Prisma.DateTimeFilter): Prisma.ReceivableFileWhereInput => ({
  plans: {
    some: {
      status: 'ACTIVE',
      installments: {
        some: {
          status: { in: ['OVERDUE', 'PARTIAL_OVERDUE'] },
          ...(dueDate ? { OR: [{ carriedDueDate: dueDate }, { carriedDueDate: null, dueDate }] } : {}),
        },
      },
    },
  },
});

// health / agingBucket: the dashboard's payment-health split, over active
// files only. "Today" is the executive summary's (İstanbul calendar day), so a
// chart segment and the list it opens count the same files.
const healthFilters = (query: SearchFileInput, now: Date): Prisma.ReceivableFileWhereInput[] => {
  if (query.agingBucket) {
    const range = bucketDueDateRange(query.agingBucket, istanbulDate(now));
    if (!range) return [{ id: { in: [] } }];
    const dueDate: Prisma.DateTimeFilter = { lte: localDateToJsDate(range.to), ...(range.from ? { gte: localDateToJsDate(range.from) } : {}) };
    return [{ status: 'ACTIVE' }, hasOverdueInstallment(dueDate)];
  }
  if (query.health === 'OVERDUE') return [{ status: 'ACTIVE' }, hasOverdueInstallment()];
  if (query.health === 'ON_TIME') return [{ status: 'ACTIVE' }, { NOT: hasOverdueInstallment() }];
  return [];
};

// §30 rows as a file predicate (the customer list a row opens): an
// installment in the aging bucket (same rule as healthFilters' agingBucket),
// or NOT_DUE — still owed on an installment that is not late. ACTIVE files.
export const fileAgingRowFilter = (bucket: string, now: Date): Prisma.ReceivableFileWhereInput => {
  if (bucket === 'NOT_DUE') {
    return {
      status: 'ACTIVE',
      plans: {
        some: {
          status: 'ACTIVE',
          installments: { some: { status: { in: ['PENDING', 'DUE_TODAY', 'PARTIAL'] }, amount: { gt: prisma.installment.fields.paidAmount } } },
        },
      },
    };
  }
  const range = bucketDueDateRange(bucket, istanbulDate(now));
  if (!range) return { id: { in: [] } };
  const dueDate: Prisma.DateTimeFilter = { lte: localDateToJsDate(range.to), ...(range.from ? { gte: localDateToJsDate(range.from) } : {}) };
  return { AND: [{ status: 'ACTIVE' }, hasOverdueInstallment(dueDate)] };
};

// dueDateFrom / dueDateTo: the dashboard's month outlook (reportsRepository.
// getMonthOutlook) as a list. An ACTIVE file whose ACTIVE plan still has
// money owed — amount > paidAmount on an installment that is not CANCELLED —
// with an effective due date (§8.1: a carried remainder is owed where it
// moved to) inside the range. The same predicate the bars sum, so
// "Bu Ay Geciken" and "Gelecek Ay Beklenen" open exactly the files they count.
const dueWindowFilters = (query: SearchFileInput): Prisma.ReceivableFileWhereInput[] => {
  const dueDate = calendarDayRange({ dateFrom: query.dueDateFrom, dateTo: query.dueDateTo });
  if (!dueDate) return [];
  return [
    { status: 'ACTIVE' },
    {
      plans: {
        some: {
          status: 'ACTIVE',
          installments: {
            some: {
              status: { not: 'CANCELLED' },
              amount: { gt: prisma.installment.fields.paidAmount },
              OR: [{ carriedDueDate: dueDate }, { carriedDueDate: null, dueDate }],
            },
          },
        },
      },
    },
  ];
};

export const searchFiles = async (auth: AuthContext, query: SearchFileInput): Promise<FileSearchResult> => {
  assertFileAccess(auth);
  const scope = fileScopeFilter(auth);

  const opened = instantDayRange(query);
  // Filters sit in an AND beside the scope, never spread over it: a
  // branchId filter must narrow a branch manager's view, not replace their
  // own-branch scope (§13.1).
  const filters: Prisma.ReceivableFileWhereInput = {
    ...(query.branchId ? { branchId: query.branchId } : {}),
    ...(opened ? { openedAt: opened } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.legalStatus ? { legalStatus: query.legalStatus } : {}),
    // q matches the file number or the customer's name.
    ...(query.q
      ? {
          OR: [
            { fileNo: { contains: query.q, mode: Prisma.QueryMode.insensitive } },
            { customer: { fullName: { contains: query.q, mode: Prisma.QueryMode.insensitive } } },
          ],
        }
      : {}),
    ...(query.staffId ? { assignedUserId: query.staffId } : {}),
    ...(query.type ? { type: query.type } : {}),
  };
  const where: Prisma.ReceivableFileWhereInput = { AND: [scope, filters, ...healthFilters(query, new Date()), ...dueWindowFilters(query)] };

  const [items, total] = await prisma.$transaction([
    prisma.receivableFile.findMany({
      where,
      orderBy: { openedAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: withCustomerName,
    }),
    prisma.receivableFile.count({ where }),
  ]);

  return { items: items.map(toFileDto), total, page: query.page, pageSize: query.pageSize };
};
