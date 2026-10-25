import { phoneKey } from '@alacak-takip/domain';
import {
  missingCustomerFields,
  type CreateCustomerInput,
  type CustomerConflictDetails,
  type CustomerConflictField,
  type SearchCustomerInput,
  type UpdateCustomerInput,
} from '@alacak-takip/shared';
import { Prisma, Role, type Customer, type PrismaClient } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { logWithContext } from '../observability/logger.js';
import type { AuthContext } from '../security/authContext.js';
import { computeBlindIndex, decrypt, encrypt } from '../security/encryption.js';
import { ConflictError, DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { assertAssignableInBranch } from './assignee.util.js';
import { writeAuditLog, writeSecurityEvent } from './audit.service.js';
import { instantDayRange } from './localDate.util.js';
import { lockBranchForReference } from './branch.service.js';










export const customerScopeFilter = (auth: AuthContext): Prisma.CustomerWhereInput => {
  switch (auth.role) {
    case Role.COLLECTION_AGENT: {
      if (!auth.branchId) {
        throw new ForbiddenError('Agent has no assigned branch');
      }
      return {
        OR: [
          { branchId: auth.branchId, assignedUserId: auth.userId },
          { branchAccess: { some: { branchId: auth.branchId, assignedUserId: auth.userId, revokedAt: null } } },
        ],
      };
    }
    case Role.BRANCH_MANAGER: {
      if (!auth.branchId) {
        throw new ForbiddenError('Branch manager has no assigned branch');
      }
      return {
        OR: [{ branchId: auth.branchId }, { branchAccess: { some: { branchId: auth.branchId, revokedAt: null } } }],
      };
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



const constrainToScope = (auth: AuthContext, branchId: string, assignedUserId: string | undefined) => {
  if (auth.role === Role.COLLECTION_AGENT) {
    return { branchId: auth.branchId as string, assignedUserId: assignedUserId ?? auth.userId };
  }
  if (auth.role === Role.BRANCH_MANAGER) {
    return { branchId: auth.branchId as string, assignedUserId };
  }
  return { branchId, assignedUserId };
};









type Db = Prisma.TransactionClient | PrismaClient;

type IdentityProbe = { nationalId?: string | undefined; taxNo?: string | undefined; phone?: string | undefined };
type IdentityMatch = { field: CustomerConflictField; id: string; customerNo: string; branchId: string };

const findIdentityConflict = async (db: Db, probe: IdentityProbe, excludeId: string | null): Promise<IdentityMatch | null> => {
  const notSelf = excludeId !== null ? { id: { not: excludeId } } : {};
  const select = { id: true, customerNo: true, branchId: true } as const;
  if (probe.nationalId !== undefined) {
    const hit = await db.customer.findFirst({ where: { nationalIdIdx: computeBlindIndex(probe.nationalId), deletedAt: null, ...notSelf }, select });
    if (hit) return { field: 'nationalId', ...hit };
  }
  if (probe.taxNo !== undefined) {
    const hit = await db.customer.findFirst({ where: { taxNoIdx: computeBlindIndex(probe.taxNo), deletedAt: null, ...notSelf }, select });
    if (hit) return { field: 'taxNo', ...hit };
  }
  if (probe.phone !== undefined) {
    
    
    const rows = await db.$queryRaw<Array<{ id: string; customerNo: string; branchId: string }>>`
      SELECT id, "customerNo", "branchId" FROM "Customer"
      WHERE customer_phone_key("phone") = customer_phone_key(${probe.phone})
        AND "deletedAt" IS NULL
        AND (${excludeId}::uuid IS NULL OR id <> ${excludeId}::uuid)
      LIMIT 1`;
    const hit = rows[0];
    if (hit) return { field: 'phone', ...hit };
  }
  return null;
};

const CONFLICT_FIELD_LABEL: Readonly<Record<CustomerConflictField, string>> = {
  nationalId: 'T.C. Kimlik No',
  taxNo: 'Vergi No',
  phone: 'Phone number',
};






const identityConflictError = async (
  auth: AuthContext,
  match: IdentityMatch,
  operation: 'create' | 'update',
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<ConflictError> => {
  const [branch, visible] = await Promise.all([
    prisma.branch.findUnique({ where: { id: match.branchId }, select: { name: true } }),
    prisma.customer.count({ where: { id: match.id, ...customerScopeFilter(auth) } }),
  ]);
  try {
    await writeSecurityEvent({
      eventType: 'DUPLICATE_CUSTOMER_BLOCKED',
      userId: auth.userId,
      entityType: 'Customer',
      entityId: match.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      requestId: trace?.requestId ?? null,
      note: `${operation} refused: ${match.field} already registered`,
    });
  } catch (auditErr: unknown) {
    logWithContext('error', 'failed to write duplicate-customer security event', {
      error: auditErr instanceof Error ? auditErr.message : auditErr,
    });
  }
  const details: CustomerConflictDetails = {
    field: match.field,
    customerNo: match.customerNo,
    homeBranchName: branch?.name ?? '',
    customerId: visible > 0 ? match.id : null,
  };
  return new ConflictError(
    'CUSTOMER_ALREADY_EXISTS',
    `${CONFLICT_FIELD_LABEL[match.field]} is already registered to customer ${match.customerNo}`,
    details,
  );
};

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';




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

  
  
  
  const probe: IdentityProbe = { nationalId: input.nationalId, taxNo: input.taxNo, phone: input.phone };
  const existing = await findIdentityConflict(prisma, probe, null);
  if (existing) {
    throw await identityConflictError(auth, existing, 'create', trace, meta);
  }

  const customer = await prisma.$transaction(async (tx) => {
    
    
    await lockBranchForReference(tx, branchId);
    const created = await tx.customer.create({
      data: {
        customerNo: input.customerNo,
        type: input.type,
        fullName: input.fullName,
        phone: input.phone,
        address: input.address,
        branchId,
        ...(assignedUserId !== undefined ? { assignedUserId } : {}),
        ...(input.phoneAlt !== undefined ? { phoneAlt: input.phoneAlt } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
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
  }).catch(async (err: unknown) => {
    
    
    if (isUniqueViolation(err)) {
      const raced = await findIdentityConflict(prisma, probe, null);
      if (raced) throw await identityConflictError(auth, raced, 'create', trace, meta);
      if (await prisma.customer.count({ where: { customerNo: input.customerNo } })) {
        throw new ConflictError('CUSTOMER_NO_TAKEN', `Customer number ${input.customerNo} is already in use`);
      }
    }
    throw err;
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

    
    
    
    const missing = missingCustomerFields({
      type: input.type ?? existing.type,
      fullName: input.fullName ?? existing.fullName,
      phone: input.phone ?? existing.phone,
      address: input.address ?? existing.address,
      hasNationalId: input.nationalId !== undefined || existing.nationalIdEnc !== null,
      hasTaxNo: input.taxNo !== undefined || existing.taxNoEnc !== null,
    });
    if (missing.length > 0) {
      throw new DomainError('CUSTOMER_REQUIRED_FIELDS_MISSING', `Customer record is missing required fields: ${missing.join(', ')}`);
    }

    
    
    
    const conflict = await findIdentityConflict(
      tx,
      {
        nationalId: input.nationalId,
        taxNo: input.taxNo,
        phone: input.phone !== undefined && phoneKey(input.phone) !== phoneKey(existing.phone) ? input.phone : undefined,
      },
      id,
    );
    if (conflict) {
      throw await identityConflictError(auth, conflict, 'update', trace, meta);
    }

    
    
    
    
    
    const viaGrant = (auth.role === Role.COLLECTION_AGENT || auth.role === Role.BRANCH_MANAGER) && existing.branchId !== auth.branchId;
    if (viaGrant) {
      const movesBranch = input.branchId !== undefined && input.branchId !== existing.branchId;
      const movesAssignee = input.assignedUserId !== undefined && input.assignedUserId !== existing.assignedUserId;
      if (movesBranch || movesAssignee) {
        throw new ForbiddenError(
          "Only the customer's home branch, ACCOUNTING or GENERAL_MANAGER can change its branch or assignee",
          'SHARED_CUSTOMER_HOME_LOCKED',
        );
      }
    }

    const branchId = input.branchId ?? existing.branchId;
    const assignedUserId = input.assignedUserId ?? existing.assignedUserId ?? undefined;
    const constrained = viaGrant
      ? { branchId: existing.branchId, assignedUserId: existing.assignedUserId ?? undefined }
      : constrainToScope(auth, branchId, assignedUserId);
    
    
    if (!viaGrant && (input.assignedUserId !== undefined || input.branchId !== undefined) && constrained.assignedUserId !== undefined) {
      await assertAssignableInBranch(tx, constrained.assignedUserId, constrained.branchId);
    }

    if (constrained.branchId !== existing.branchId) {
      await lockBranchForReference(tx, constrained.branchId);
      
      
      
      
      const redundant = await tx.customerBranchAccess.findFirst({ where: { customerId: id, branchId: constrained.branchId, revokedAt: null } });
      if (redundant) {
        await tx.customerBranchAccess.update({
          where: { id: redundant.id },
          data: { revokedAt: new Date(), revokedById: auth.userId, revokeReason: 'Home branch moved to this branch' },
        });
        await writeAuditLog(tx, trace, {
          userId: auth.userId,
          action: 'customer.branch_access.revoke',
          entityType: 'Customer',
          entityId: id,
          oldValue: { accessId: redundant.id, branchId: redundant.branchId, assignedUserId: redundant.assignedUserId },
          ip: meta.ip,
          userAgent: meta.userAgent,
          note: 'Home branch moved to this branch',
        });
      }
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
  }).catch(async (err: unknown) => {
    if (isUniqueViolation(err)) {
      const raced = await findIdentityConflict(prisma, { nationalId: input.nationalId, taxNo: input.taxNo, phone: input.phone }, id);
      if (raced) throw await identityConflictError(auth, raced, 'update', trace, meta);
    }
    throw err;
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
  
  
  
  const filters: Prisma.CustomerWhereInput = {
    
    ...(query.branchId
      ? { AND: [{ OR: [{ branchId: query.branchId }, { branchAccess: { some: { branchId: query.branchId, revokedAt: null } } }] }] }
      : {}),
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
