import { bucketDueDateRange } from '@alacak-takip/domain';
import type { CreateFileInput, SearchFileInput } from '@alacak-takip/shared';
import { Prisma, Role, type ReceivableFile } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError, NotFoundError } from '../security/errors.js';
import { assertAssignableInBranch } from './assignee.util.js';
import { writeAuditLog } from './audit.service.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';
import { generateFileNo } from './sequence.util.js';
import { instantDayRange, istanbulDate, localDateToJsDate } from './localDate.util.js';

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

const toFileDto = (f: ReceivableFile): ReceivableFileDto => ({
  id: f.id,
  fileNo: f.fileNo,
  customerId: f.customerId,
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
  const { branchId, assignedUserId } = constrainToScope(auth, input.branchId, input.assignedUserId);
  if (assignedUserId !== undefined) {
    await assertAssignableInBranch(prisma, assignedUserId, branchId);
  }

  // The customer must already be visible to this actor's scope — a file
  // cannot be opened for a customer the caller couldn't otherwise see.
  const customerScope = ((): Prisma.CustomerWhereInput => {
    switch (auth.role) {
      case Role.COLLECTION_AGENT:
        return { branchId: auth.branchId as string, assignedUserId: auth.userId };
      case Role.BRANCH_MANAGER:
        return { branchId: auth.branchId as string };
      default:
        return {};
    }
  })();
  const customer = await prisma.customer.findFirst({ where: { id: input.customerId, ...customerScope } });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }

  const downPayment = input.downPayment ?? 0n;

  const file = await prisma.$transaction(async (tx) => {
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
  const file = await prisma.receivableFile.findFirst({ where: { id, ...scope } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  return toFileDto(file);
};

export type FileSearchResult = { items: ReceivableFileDto[]; total: number; page: number; pageSize: number };

// An active plan holding an overdue (or partly paid and overdue)
// installment, optionally due within a date range — the same definition
// the executive summary uses for "Gecikmede" and its aging buckets.
const hasOverdueInstallment = (dueDate?: Prisma.DateTimeFilter): Prisma.ReceivableFileWhereInput => ({
  plans: {
    some: {
      status: 'ACTIVE',
      installments: { some: { status: { in: ['OVERDUE', 'PARTIAL_OVERDUE'] }, ...(dueDate ? { dueDate } : {}) } },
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
    ...(query.q ? { fileNo: { contains: query.q, mode: Prisma.QueryMode.insensitive } } : {}),
    ...(query.staffId ? { assignedUserId: query.staffId } : {}),
  };
  const where: Prisma.ReceivableFileWhereInput = { AND: [scope, filters, ...healthFilters(query, new Date())] };

  const [items, total] = await prisma.$transaction([
    prisma.receivableFile.findMany({
      where,
      orderBy: { openedAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.receivableFile.count({ where }),
  ]);

  return { items: items.map(toFileDto), total, page: query.page, pageSize: query.pageSize };
};
