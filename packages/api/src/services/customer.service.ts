import type { CreateCustomerInput, SearchCustomerInput, UpdateCustomerInput } from '@alacak-takip/shared';
import { Prisma, Role, type Customer } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { computeBlindIndex, decrypt, encrypt } from '../security/encryption.js';
import { ForbiddenError, NotFoundError } from '../security/errors.js';
import { assertAssignableInBranch } from './assignee.util.js';
import { writeAuditLog } from './audit.service.js';
import { instantDayRange } from './localDate.util.js';
import { lockBranchForReference } from './branch.service.js';

// §13.1 — Scope is enforced in the repository/service layer, not the route,
// and is not optional so it cannot be forgotten.
export const customerScopeFilter = (auth: AuthContext): Prisma.CustomerWhereInput => {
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

const assertCustomerAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

// A branch-scoped role cannot create/move a customer outside its own scope,
// regardless of what the request body asks for.
const constrainToScope = (auth: AuthContext, branchId: string, assignedUserId: string | undefined) => {
  if (auth.role === Role.COLLECTION_AGENT) {
    return { branchId: auth.branchId as string, assignedUserId: assignedUserId ?? auth.userId };
  }
  if (auth.role === Role.BRANCH_MANAGER) {
    return { branchId: auth.branchId as string, assignedUserId };
  }
  return { branchId, assignedUserId };
};

// Audit rows are not further encrypted, so raw PII must never land in
// oldValue/newValue — only a change flag does. The audit trail proves *that*
// a TCKN was changed and *by whom*, never *what it was changed to*.
const sanitizeForAudit = (input: Partial<CreateCustomerInput | UpdateCustomerInput>): Record<string, unknown> => {
  const { nationalId, passportNo, taxNo, ...rest } = input;
  return {
    ...rest,
    nationalIdSet: nationalId !== undefined,
    passportNoSet: passportNo !== undefined,
    taxNoSet: taxNo !== undefined,
  };
};

export type CustomerListDto = {
  id: string;
  customerNo: string;
  type: string;
  fullName: string;
  phone: string;
  email: string | null;
  branchId: string;
  assignedUserId: string | null;
  riskLevel: string;
  hasNationalId: boolean;
  hasPassport: boolean;
  hasTaxNo: boolean;
  createdAt: Date;
};

export type CustomerDetailDto = CustomerListDto & {
  phoneAlt: string | null;
  address: string | null;
  notes: string | null;
  preferredLanguage: 'TR' | 'EN';
  communicationConsent: boolean;
  consentUpdatedAt: Date | null;
  channelPreference: 'SMS' | 'EMAIL';
  nationalId: string | null;
  passportNo: string | null;
  taxNo: string | null;
};

const toListDto = (c: Customer): CustomerListDto => ({
  id: c.id,
  customerNo: c.customerNo,
  type: c.type,
  fullName: c.fullName,
  phone: c.phone,
  email: c.email,
  branchId: c.branchId,
  assignedUserId: c.assignedUserId,
  riskLevel: c.riskLevel,
  hasNationalId: c.nationalIdEnc !== null,
  hasPassport: c.passportEnc !== null,
  hasTaxNo: c.taxNoEnc !== null,
  createdAt: c.createdAt,
});

// Only the single-record detail view decrypts PII — list/search results
// never carry plaintext TCKN/passport/tax number.
const toDetailDto = (c: Customer): CustomerDetailDto => ({
  ...toListDto(c),
  phoneAlt: c.phoneAlt,
  address: c.address,
  notes: c.notes,
  preferredLanguage: c.preferredLanguage,
  communicationConsent: c.communicationConsent,
  consentUpdatedAt: c.consentUpdatedAt,
  channelPreference: c.channelPreference,
  nationalId: c.nationalIdEnc ? decrypt(c.nationalIdEnc) : null,
  passportNo: c.passportEnc ? decrypt(c.passportEnc) : null,
  taxNo: c.taxNoEnc ? decrypt(c.taxNoEnc) : null,
});

export const createCustomer = async (
  auth: AuthContext,
  input: CreateCustomerInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<CustomerDetailDto> => {
  assertCustomerAccess(auth);
  const { branchId, assignedUserId } = constrainToScope(auth, input.branchId, input.assignedUserId);
  if (assignedUserId !== undefined) {
    await assertAssignableInBranch(prisma, assignedUserId, branchId);
  }

  const customer = await prisma.$transaction(async (tx) => {
    // Customer.branchId has no foreign key: check the branch exists and hold
    // it against a concurrent branch delete until this commits.
    await lockBranchForReference(tx, branchId);
    const created = await tx.customer.create({
      data: {
        customerNo: input.customerNo,
        type: input.type,
        fullName: input.fullName,
        phone: input.phone,
        branchId,
        ...(assignedUserId !== undefined ? { assignedUserId } : {}),
        ...(input.phoneAlt !== undefined ? { phoneAlt: input.phoneAlt } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.preferredLanguage !== undefined ? { preferredLanguage: input.preferredLanguage } : {}),
        ...(input.channelPreference !== undefined ? { channelPreference: input.channelPreference } : {}),
        ...(input.communicationConsent !== undefined
          ? { communicationConsent: input.communicationConsent, consentUpdatedAt: new Date() }
          : {}),
        ...(input.nationalId
          ? { nationalIdEnc: encrypt(input.nationalId), nationalIdIdx: computeBlindIndex(input.nationalId) }
          : {}),
        ...(input.passportNo
          ? { passportEnc: encrypt(input.passportNo), passportIdx: computeBlindIndex(input.passportNo) }
          : {}),
        ...(input.taxNo ? { taxNoEnc: encrypt(input.taxNo), taxNoIdx: computeBlindIndex(input.taxNo) } : {}),
      },
    });

    // INV-8: audit write inside the same transaction as the mutation.
    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'customer.create',
      entityType: 'Customer',
      entityId: created.id,
      newValue: sanitizeForAudit(input),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return created;
  });

  return toDetailDto(customer);
};

export const updateCustomer = async (
  auth: AuthContext,
  id: string,
  input: UpdateCustomerInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<CustomerDetailDto> => {
  assertCustomerAccess(auth);
  const scope = customerScopeFilter(auth);

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.customer.findFirst({ where: { id, ...scope } });
    if (!existing) {
      throw new NotFoundError('Customer not found');
    }

    const branchId = input.branchId ?? existing.branchId;
    const assignedUserId = input.assignedUserId ?? existing.assignedUserId ?? undefined;
    const constrained = constrainToScope(auth, branchId, assignedUserId);
    // Only when this update touches assignment — an unrelated edit (a phone
    // number) must not fail on an assignment made before this rule existed.
    if ((input.assignedUserId !== undefined || input.branchId !== undefined) && constrained.assignedUserId !== undefined) {
      await assertAssignableInBranch(tx, constrained.assignedUserId, constrained.branchId);
    }

    if (constrained.branchId !== existing.branchId) {
      await lockBranchForReference(tx, constrained.branchId);
    }
    const result = await tx.customer.update({
      where: { id },
      data: {
        branchId: constrained.branchId,
        ...(constrained.assignedUserId !== undefined ? { assignedUserId: constrained.assignedUserId } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.phoneAlt !== undefined ? { phoneAlt: input.phoneAlt } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.preferredLanguage !== undefined ? { preferredLanguage: input.preferredLanguage } : {}),
        ...(input.channelPreference !== undefined ? { channelPreference: input.channelPreference } : {}),
        // KVKK: when consent was given or withdrawn is part of the record;
        // the change itself lands in this update's audit row.
        ...(input.communicationConsent !== undefined && input.communicationConsent !== existing.communicationConsent
          ? { communicationConsent: input.communicationConsent, consentUpdatedAt: new Date() }
          : {}),
        ...(input.nationalId !== undefined
          ? { nationalIdEnc: encrypt(input.nationalId), nationalIdIdx: computeBlindIndex(input.nationalId) }
          : {}),
        ...(input.passportNo !== undefined
          ? { passportEnc: encrypt(input.passportNo), passportIdx: computeBlindIndex(input.passportNo) }
          : {}),
        ...(input.taxNo !== undefined
          ? { taxNoEnc: encrypt(input.taxNo), taxNoIdx: computeBlindIndex(input.taxNo) }
          : {}),
      },
    });

    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'customer.update',
      entityType: 'Customer',
      entityId: id,
      oldValue: sanitizeForAudit({
        fullName: existing.fullName,
        phone: existing.phone,
        branchId: existing.branchId,
        assignedUserId: existing.assignedUserId ?? undefined,
      }),
      newValue: sanitizeForAudit(input),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return result;
  });

  return toDetailDto(updated);
};

export const getCustomerById = async (auth: AuthContext, id: string): Promise<CustomerDetailDto> => {
  assertCustomerAccess(auth);
  const scope = customerScopeFilter(auth);
  const customer = await prisma.customer.findFirst({ where: { id, ...scope } });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }
  return toDetailDto(customer);
};

export type CustomerSearchResult = { items: CustomerListDto[]; total: number; page: number; pageSize: number };

export const searchCustomers = async (auth: AuthContext, query: SearchCustomerInput): Promise<CustomerSearchResult> => {
  assertCustomerAccess(auth);
  const scope = customerScopeFilter(auth);

  const created = instantDayRange(query);
  // Filters sit in an AND beside the scope, never spread over it: a
  // branchId filter must narrow a branch manager's view, not replace their
  // own-branch scope (§13.1).
  const filters: Prisma.CustomerWhereInput = {
    ...(query.branchId ? { branchId: query.branchId } : {}),
    ...(created ? { createdAt: created } : {}),
    ...(query.riskLevel ? { riskLevel: query.riskLevel } : {}),
    ...(query.nationalId ? { nationalIdIdx: computeBlindIndex(query.nationalId) } : {}),
    ...(query.passportNo ? { passportIdx: computeBlindIndex(query.passportNo) } : {}),
    ...(query.taxNo ? { taxNoIdx: computeBlindIndex(query.taxNo) } : {}),
    ...(query.q
      ? {
          OR: [
            { fullName: { contains: query.q, mode: Prisma.QueryMode.insensitive } },
            { phone: { contains: query.q } },
            { customerNo: { contains: query.q, mode: Prisma.QueryMode.insensitive } },
          ],
        }
      : {}),
  };
  const where: Prisma.CustomerWhereInput = { AND: [scope, filters] };

  const [items, total] = await prisma.$transaction([
    prisma.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.customer.count({ where }),
  ]);

  return { items: items.map(toListDto), total, page: query.page, pageSize: query.pageSize };
};
