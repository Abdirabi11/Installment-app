import { decideBranchAccessGrant, decideBranchAccessRevoke } from '@alacak-takip/domain';
import type { GrantCustomerBranchAccessInput, RevokeCustomerBranchAccessInput } from '@alacak-takip/shared';
import { Prisma, Role } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { ConflictError, DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { isRoleEligible } from './authorization.service.js';
import { assertAssignableInBranch } from './assignee.util.js';
import { writeAuditLog } from './audit.service.js';
import { lockBranchForReference } from './branch.service.js';
import { customerScopeFilter } from './customer.service.js';

// ══════════ §13.1 shared customer profile (client, 2026-10) ══════════
// A customer has one home branch. When the patient walks into another
// branch, that branch cannot register them again (TCKN / VKN / phone are
// unique); the GENERAL_MANAGER grants it access to the existing
// profile instead, and it then opens its own receivable file. A grant is
// never deleted: a revoke stamps revokedAt (a trigger refuses anything
// else), so who could see a patient, and when, stays answerable.
//
// Concurrency: grant and revoke lock the customer row FOR UPDATE; file
// creation holds it FOR SHARE while it checks the branch is authorised. A
// revoke therefore never slips between that check and the file insert, and
// two grants for the same branch serialise (the partial unique index
// CustomerBranchAccess_one_active_key is the backstop).

type Meta = { ip: string | null; userAgent: string | null };

export type CustomerBranchAccessDto = {
  id: string;
  branchId: string;
  branchName: string;
  assignedUserId: string | null;
  assignedUserName: string | null;
  reason: string;
  grantedAt: Date;
  grantedByName: string | null;
  revokedAt: Date | null;
  revokedByName: string | null;
  revokeReason: string | null;
};

export type CustomerBranchAccessListDto = {
  homeBranch: { id: string; name: string };
  grants: CustomerBranchAccessDto[];
};

type AccessRow = Prisma.CustomerBranchAccessGetPayload<{ include: { branch: { select: { name: true } } } }>;

// The user ids on a grant have no foreign keys (like Customer.assignedUserId),
// so names are resolved in one lookup; a missing user reads as null.
const toDtos = async (rows: readonly AccessRow[]): Promise<CustomerBranchAccessDto[]> => {
  const userIds = [...new Set(rows.flatMap((r) => [r.assignedUserId, r.grantedById, r.revokedById]).filter((v): v is string => v !== null))];
  const users = userIds.length > 0 ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
  const name = (id: string | null): string | null => (id === null ? null : (users.find((u) => u.id === id)?.fullName ?? null));
  return rows.map((r) => ({
    id: r.id,
    branchId: r.branchId,
    branchName: r.branch.name,
    assignedUserId: r.assignedUserId,
    assignedUserName: name(r.assignedUserId),
    reason: r.reason,
    grantedAt: r.grantedAt,
    grantedByName: name(r.grantedById),
    revokedAt: r.revokedAt,
    revokedByName: name(r.revokedById),
    revokeReason: r.revokeReason,
  }));
};

const toDto = async (row: AccessRow): Promise<CustomerBranchAccessDto> => {
  const [dto] = await toDtos([row]);
  if (dto === undefined) throw new Error('toDtos returned no row for one input');
  return dto;
};

// Who else works this customer. Anyone who can open the profile sees its
// active grants; ACCOUNTING and GENERAL_MANAGER also see revoked ones.
export const listCustomerBranchAccess = async (auth: AuthContext, customerId: string): Promise<CustomerBranchAccessListDto> => {
  const customer = await prisma.customer.findFirst({ where: { id: customerId, ...customerScopeFilter(auth) }, select: { branchId: true } });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }
  const withHistory = auth.role === Role.ACCOUNTING || auth.role === Role.GENERAL_MANAGER;
  const [home, rows] = await Promise.all([
    prisma.branch.findUnique({ where: { id: customer.branchId }, select: { id: true, name: true } }),
    prisma.customerBranchAccess.findMany({
      where: { customerId, ...(withHistory ? {} : { revokedAt: null }) },
      include: { branch: { select: { name: true } } },
      orderBy: { grantedAt: 'desc' },
    }),
  ]);
  return { homeBranch: home ?? { id: customer.branchId, name: '' }, grants: await toDtos(rows) };
};

const lockCustomer = async (tx: Prisma.TransactionClient, customerId: string): Promise<{ id: string; branchId: string }> => {
  const rows = await tx.$queryRaw<Array<{ id: string; branchId: string }>>`
    SELECT id, "branchId" FROM "Customer" WHERE id = ${customerId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
  const row = rows[0];
  if (!row) {
    throw new NotFoundError('Customer not found');
  }
  return row;
};

const assertOverrideRole = (auth: AuthContext): void => {
  // rbacMiddleware already gates the route (MANAGE_CUSTOMER_BRANCH_ACCESS);
  // repeated here — from the same matrix — so the service cannot be reached
  // by another path without it.
  if (!isRoleEligible(auth, 'MANAGE_CUSTOMER_BRANCH_ACCESS')) {
    throw new ForbiddenError('Only the GENERAL_MANAGER can manage customer branch access', 'ROLE_NOT_ELIGIBLE');
  }
};

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

export const grantCustomerBranchAccess = async (
  auth: AuthContext,
  customerId: string,
  input: GrantCustomerBranchAccessInput,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<CustomerBranchAccessDto> => {
  assertOverrideRole(auth);
  const row = await prisma
    .$transaction(async (tx) => {
      const customer = await lockCustomer(tx, customerId);
      // Holds the branch against a concurrent delete, like any reference to it.
      await lockBranchForReference(tx, input.branchId);
      const branch = await tx.branch.findUniqueOrThrow({ where: { id: input.branchId }, select: { isActive: true } });
      const active = await tx.customerBranchAccess.findMany({ where: { customerId, revokedAt: null }, select: { branchId: true } });

      const decision = decideBranchAccessGrant({
        homeBranchId: customer.branchId,
        targetBranchId: input.branchId,
        targetBranchActive: branch.isActive,
        activeGrantBranchIds: active.map((a) => a.branchId),
      });
      if (!decision.ok) {
        switch (decision.error) {
          case 'TARGET_IS_HOME_BRANCH':
            throw new DomainError('BRANCH_ACCESS_HOME_BRANCH', 'This branch is already the customer’s home branch');
          case 'ALREADY_GRANTED':
            throw new ConflictError('BRANCH_ACCESS_ALREADY_GRANTED', 'This branch already has access to the customer');
          case 'BRANCH_INACTIVE':
            throw new DomainError('BRANCH_INACTIVE', 'Access cannot be granted to an inactive branch');
        }
      }
      // The grant's assignee works the customer at the granted branch, so
      // the §13.1 assignment rule applies to that branch.
      if (input.assignedUserId !== undefined) {
        await assertAssignableInBranch(tx, input.assignedUserId, input.branchId);
      }

      const created = await tx.customerBranchAccess.create({
        data: {
          customerId,
          branchId: input.branchId,
          reason: input.reason,
          grantedById: auth.userId,
          ...(input.assignedUserId !== undefined ? { assignedUserId: input.assignedUserId } : {}),
        },
        include: { branch: { select: { name: true } } },
      });
      // INV-8: in the same transaction as the grant.
      await writeAuditLog(tx, trace, {
        userId: auth.userId,
        action: 'customer.branch_access.grant',
        entityType: 'Customer',
        entityId: customerId,
        newValue: { accessId: created.id, branchId: created.branchId, assignedUserId: created.assignedUserId, homeBranchId: customer.branchId },
        ip: meta.ip,
        userAgent: meta.userAgent,
        note: input.reason,
      });
      return created;
    })
    .catch((err: unknown) => {
      if (isUniqueViolation(err)) {
        throw new ConflictError('BRANCH_ACCESS_ALREADY_GRANTED', 'This branch already has access to the customer');
      }
      throw err;
    });
  return toDto(row);
};

export const revokeCustomerBranchAccess = async (
  auth: AuthContext,
  customerId: string,
  accessId: string,
  input: RevokeCustomerBranchAccessInput,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<CustomerBranchAccessDto> => {
  assertOverrideRole(auth);
  const row = await prisma.$transaction(async (tx) => {
    await lockCustomer(tx, customerId);
    const grant = await tx.customerBranchAccess.findFirst({ where: { id: accessId, customerId } });
    if (!grant) {
      throw new NotFoundError('Branch access grant not found');
    }
    const openFilesInBranch = await tx.receivableFile.count({
      where: { customerId, branchId: grant.branchId, status: { in: ['DRAFT', 'ACTIVE'] } },
    });
    const decision = decideBranchAccessRevoke({ revoked: grant.revokedAt !== null, openFilesInBranch });
    if (!decision.ok) {
      switch (decision.error) {
        case 'ALREADY_REVOKED':
          throw new ConflictError('BRANCH_ACCESS_ALREADY_REVOKED', 'This branch access was already revoked');
        case 'BRANCH_HAS_OPEN_FILES':
          throw new DomainError(
            'BRANCH_ACCESS_IN_USE',
            `The branch still has ${openFilesInBranch} open file(s) for this customer; close or cancel them before revoking access`,
          );
      }
    }
    const revoked = await tx.customerBranchAccess.update({
      where: { id: accessId },
      data: { revokedAt: new Date(), revokedById: auth.userId, revokeReason: input.reason },
      include: { branch: { select: { name: true } } },
    });
    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'customer.branch_access.revoke',
      entityType: 'Customer',
      entityId: customerId,
      oldValue: { accessId: grant.id, branchId: grant.branchId, assignedUserId: grant.assignedUserId },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.reason,
    });
    return revoked;
  });
  return toDto(row);
};
