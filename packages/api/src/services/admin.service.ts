import { randomBytes } from 'node:crypto';

import type { ChangeUserAccessInput, CreateUserInput, GrantPermissionInput, ListUsersQueryInput, UpdateUserInput } from '@alacak-takip/shared';
import type { Permission, Prisma, Role } from '@prisma/client';

import { prisma } from '../db.js';
import { redis } from '../redis.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { logWithContext } from '../observability/logger.js';
import { disconnectSessionFamily, disconnectUser } from '../realtime/emitter.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { hashPassword } from '../security/password.js';
import { rolesEligibleForPermission } from '../security/rbac.js';
import { writeAuditLog } from './audit.service.js';
import { lockUserSessions } from './session.service.js';











type Meta = { ip: string | null; userAgent: string | null };

export type AdminUserDto = {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  branchId: string | null;
  isActive: boolean;
  mustChangePassword: boolean;
  totpEnabled: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  permissions: Array<{ permission: Permission; grantedAt: Date; expiresAt: Date | null }>;
};

const userDtoSelect = {
  id: true,
  email: true,
  fullName: true,
  role: true,
  branchId: true,
  isActive: true,
  mustChangePassword: true,
  totpEnabled: true,
  lastLoginAt: true,
  createdAt: true,
  permissions: { select: { permission: true, grantedAt: true, expiresAt: true }, orderBy: { permission: 'asc' } },
} as const satisfies Prisma.UserSelect;

const loadTarget = async (tx: Prisma.TransactionClient, userId: string) => {
  const user = await tx.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new NotFoundError('User not found');
  }
  return user;
};




const assertMayManageSessionsOf = (actor: AuthContext, target: { role: Role }): void => {
  if (target.role === 'SYSTEM_ADMIN' && actor.role !== 'SYSTEM_ADMIN') {
    throw new ForbiddenError("Only a system administrator can manage an administrator's sessions", 'TARGET_NOT_ALLOWED');
  }
};

const refuseSelf = (actor: AuthContext, targetUserId: string, what: string): void => {
  if (actor.userId === targetUserId) {
    
    
    throw new DomainError('CANNOT_TARGET_SELF', `An administrator cannot ${what} on their own account`);
  }
};



export type UserListResult = { items: AdminUserDto[]; total: number; page: number; pageSize: number };

export const listUsers = async (query: ListUsersQueryInput): Promise<UserListResult> => {
  const where: Prisma.UserWhereInput = {
    ...(query.role !== undefined ? { role: query.role } : {}),
    ...(query.branchId !== undefined ? { branchId: query.branchId } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: userDtoSelect,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.user.count({ where }),
  ]);
  return { items, total, page: query.page, pageSize: query.pageSize };
};

export const getUser = async (userId: string): Promise<AdminUserDto> => {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: userDtoSelect });
  if (!user) {
    throw new NotFoundError('User not found');
  }
  return user;
};



const generateTemporaryPassword = (): string => randomBytes(24).toString('base64url');

export const createUser = async (
  actor: AuthContext,
  input: CreateUserInput,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ user: AdminUserDto; temporaryPassword: string }> => {
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const branchId = input.branchId ?? null;

  const user = await prisma.$transaction(async (tx) => {
    if (branchId) {
      const branch = await tx.branch.findUnique({ where: { id: branchId } });
      if (!branch || !branch.isActive) {
        throw new DomainError('BRANCH_NOT_FOUND', 'branchId must reference an active branch');
      }
    }
    
    
    const clash = await tx.user.findFirst({ where: { email: { equals: input.email, mode: 'insensitive' } } });
    if (clash) {
      throw new DomainError('EMAIL_TAKEN', 'A user with this email already exists');
    }

    const created = await tx.user.create({
      
      
      data: { email: input.email, fullName: input.fullName, role: input.role, branchId, passwordHash, mustChangePassword: true },
      select: userDtoSelect,
    });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.create',
      entityType: 'User',
      entityId: created.id,
      newValue: { email: created.email, fullName: created.fullName, role: created.role, branchId: created.branchId },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'temporary password issued to administrator',
    });

    return created;
  });

  return { user, temporaryPassword };
};



const grantSnapshot = (g: { permission: Permission; grantedBy: string; grantedAt: Date; expiresAt: Date | null }) => ({
  permission: g.permission,
  grantedBy: g.grantedBy,
  grantedAt: g.grantedAt.toISOString(),
  expiresAt: g.expiresAt?.toISOString() ?? null,
});



export const grantPermission = async (
  actor: AuthContext,
  targetUserId: string,
  input: GrantPermissionInput,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<AdminUserDto> => {
  refuseSelf(actor, targetUserId, 'grant permissions');
  if (input.expiresAt && input.expiresAt <= now) {
    throw new DomainError('EXPIRY_IN_PAST', 'expiresAt must be in the future');
  }

  return prisma.$transaction(async (tx) => {
    const target = await loadTarget(tx, targetUserId);
    if (!target.isActive) {
      throw new DomainError('USER_INACTIVE', 'Cannot grant permissions to an inactive user');
    }
    
    
    const eligible = rolesEligibleForPermission(input.permission);
    if (!eligible.includes(target.role)) {
      throw new DomainError(
        'PERMISSION_NOT_APPLICABLE',
        `${input.permission} does not apply to role ${target.role} (eligible: ${eligible.join(', ') || 'none'})`,
      );
    }

    const key = { userId_permission: { userId: targetUserId, permission: input.permission } };
    const previous = await tx.userPermission.findUnique({ where: key });
    const expiresAt = input.expiresAt ?? null;
    await tx.userPermission.upsert({
      where: key,
      create: { userId: targetUserId, permission: input.permission, grantedBy: actor.userId, expiresAt },
      update: { grantedBy: actor.userId, grantedAt: now, expiresAt },
    });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'permission.grant',
      entityType: 'UserPermission',
      entityId: `${targetUserId}:${input.permission}`,
      
      
      ...(previous ? { oldValue: grantSnapshot(previous) } : {}),
      newValue: { targetUserId, permission: input.permission, grantedBy: actor.userId, expiresAt: expiresAt?.toISOString() ?? null },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.reason,
    });

    return tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
  });
};



export const revokePermission = async (
  actor: AuthContext,
  targetUserId: string,
  permission: Permission,
  reason: string,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<AdminUserDto> =>
  prisma.$transaction(async (tx) => {
    await loadTarget(tx, targetUserId);
    const key = { userId_permission: { userId: targetUserId, permission } };
    const previous = await tx.userPermission.findUnique({ where: key });
    if (!previous) {
      throw new NotFoundError('Permission is not granted to this user');
    }
    await tx.userPermission.delete({ where: key });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'permission.revoke',
      entityType: 'UserPermission',
      entityId: `${targetUserId}:${permission}`,
      oldValue: grantSnapshot(previous),
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: reason,
    });

    return tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
  });



export type AdminSessionDto = {
  id: string;
  familyId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
  expiresAt: Date;
  mfaAt: Date | null;
  stepUpAt: Date | null;
};

export const listActiveSessions = async (actor: AuthContext, targetUserId: string, now: Date): Promise<AdminSessionDto[]> => {
  assertMayManageSessionsOf(actor, await loadTarget(prisma, targetUserId));
  return prisma.session.findMany({
    where: { userId: targetUserId, revokedAt: null, expiresAt: { gt: now } },
    select: { id: true, familyId: true, ip: true, userAgent: true, createdAt: true, expiresAt: true, mfaAt: true, stepUpAt: true },
    orderBy: { createdAt: 'desc' },
  });
};





export const terminateSessions = async (
  actor: AuthContext,
  targetUserId: string,
  sessionId: string | undefined,
  reason: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ revoked: number }> => {
  const result = await prisma.$transaction(async (tx) => {
    assertMayManageSessionsOf(actor, await loadTarget(tx, targetUserId));

    let familyId: string | undefined;
    if (sessionId) {
      const session = await tx.session.findUnique({ where: { id: sessionId } });
      if (!session || session.userId !== targetUserId) {
        throw new NotFoundError('Session not found for this user');
      }
      familyId = session.familyId;
    }

    await lockUserSessions(tx, targetUserId);
    const revoked = await tx.session.updateMany({
      where: { userId: targetUserId, revokedAt: null, ...(familyId ? { familyId } : {}) },
      data: { revokedAt: now },
    });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'auth.session_revoked',
      entityType: sessionId ? 'Session' : 'User',
      entityId: sessionId ?? targetUserId,
      newValue: { targetUserId, scope: sessionId ? 'session' : 'all', familyId: familyId ?? null, sessionsRevoked: revoked.count },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: `admin_terminated: ${reason}`,
    });

    return { revoked: revoked.count, familyId };
  });

  if (result.familyId) {
    disconnectSessionFamily(result.familyId);
  } else {
    disconnectUser(targetUserId);
  }
  return { revoked: result.revoked };
};









export const resetTotp = async (
  actor: AuthContext,
  targetUserId: string,
  reason: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ sessionsRevoked: number; recoveryCodesCleared: number }> => {
  refuseSelf(actor, targetUserId, 'reset two-factor authentication');

  const result = await prisma.$transaction(async (tx) => {
    const target = await loadTarget(tx, targetUserId);

    await tx.user.update({
      where: { id: targetUserId },
      data: { totpEnabled: false, totpSecret: null, totpLastStep: null },
    });
    const cleared = await tx.recoveryCode.deleteMany({ where: { userId: targetUserId, usedAt: null } });
    await lockUserSessions(tx, targetUserId);
    const revoked = await tx.session.updateMany({ where: { userId: targetUserId, revokedAt: null }, data: { revokedAt: now } });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.totp_reset',
      entityType: 'User',
      entityId: targetUserId,
      oldValue: { totpEnabled: target.totpEnabled, pendingSecret: !target.totpEnabled && target.totpSecret !== null },
      newValue: { totpEnabled: false, recoveryCodesCleared: cleared.count, sessionsRevoked: revoked.count },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: reason,
    });

    return { sessionsRevoked: revoked.count, recoveryCodesCleared: cleared.count };
  });

  disconnectUser(targetUserId);
  return result;
};








export const updateUser = async (
  actor: AuthContext,
  targetUserId: string,
  input: UpdateUserInput,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<AdminUserDto> =>
  prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${targetUserId}::uuid FOR UPDATE`;
    const target = await loadTarget(tx, targetUserId);
    const fullName = input.fullName !== undefined && input.fullName !== target.fullName ? input.fullName : undefined;
    const newEmail = input.email !== undefined && input.email !== target.email ? input.email : undefined;
    if (fullName === undefined && newEmail === undefined) {
      return tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
    }
    
    if (newEmail !== undefined && newEmail.toLowerCase() !== target.email.toLowerCase()) {
      const clash = await tx.user.findFirst({ where: { email: { equals: newEmail, mode: 'insensitive' }, id: { not: targetUserId } } });
      if (clash) {
        throw new DomainError('EMAIL_TAKEN', 'A user with this email already exists');
      }
    }
    const user = await tx.user.update({
      where: { id: targetUserId },
      data: { ...(fullName !== undefined ? { fullName } : {}), ...(newEmail !== undefined ? { email: newEmail } : {}) },
      select: userDtoSelect,
    });
    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.update',
      entityType: 'User',
      entityId: targetUserId,
      oldValue: { ...(fullName !== undefined ? { fullName: target.fullName } : {}), ...(newEmail !== undefined ? { email: target.email } : {}) },
      newValue: { ...(fullName !== undefined ? { fullName } : {}), ...(newEmail !== undefined ? { email: newEmail } : {}) },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.reason,
    });
    return user;
  });



const ASSIGNABLE: ReadonlySet<Role> = new Set<Role>(['COLLECTION_AGENT', 'BRANCH_MANAGER']);


















export const changeUserAccess = async (
  actor: AuthContext,
  targetUserId: string,
  input: ChangeUserAccessInput,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ user: AdminUserDto; sessionsRevoked: number; permissionsRevoked: Permission[] }> => {
  refuseSelf(actor, targetUserId, 'change the role or branch');
  const role = input.role;
  const branchId = input.branchId ?? null;

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${targetUserId}::uuid FOR UPDATE`;
    const target = await loadTarget(tx, targetUserId);
    if (target.role === role && target.branchId === branchId) {
      const user = await tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
      return { user, sessionsRevoked: 0, permissionsRevoked: [] as Permission[], changed: false };
    }
    if (branchId !== null) {
      const branch = await tx.branch.findUnique({ where: { id: branchId } });
      if (!branch || !branch.isActive) {
        throw new DomainError('BRANCH_NOT_FOUND', 'branchId must reference an active branch');
      }
    }

    const strandsWork = ASSIGNABLE.has(target.role) && (!ASSIGNABLE.has(role) || branchId !== target.branchId);
    if (strandsWork) {
      const [files, customers, grants, tasks] = await Promise.all([
        tx.receivableFile.count({ where: { assignedUserId: targetUserId, status: { in: ['DRAFT', 'ACTIVE'] } } }),
        tx.customer.count({ where: { assignedUserId: targetUserId, deletedAt: null } }),
        tx.customerBranchAccess.count({ where: { assignedUserId: targetUserId, revokedAt: null } }),
        tx.collectionTask.count({ where: { ownerId: targetUserId, status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
      ]);
      if (files + customers + grants + tasks > 0) {
        throw new DomainError(
          'USER_HAS_OPEN_ASSIGNMENTS',
          `Reassign this user's open work first: ${files} file(s), ${customers} customer(s), ${grants} shared-customer assignment(s), ${tasks} open task(s)`,
        );
      }
    }

    const grantsHeld = await tx.userPermission.findMany({ where: { userId: targetUserId } });
    const revoke = grantsHeld.filter((g) => !rolesEligibleForPermission(g.permission).includes(role));
    for (const g of revoke) {
      await tx.userPermission.delete({ where: { userId_permission: { userId: targetUserId, permission: g.permission } } });
      await writeAuditLog(tx, trace, {
        userId: actor.userId,
        action: 'permission.revoke',
        entityType: 'UserPermission',
        entityId: `${targetUserId}:${g.permission}`,
        oldValue: grantSnapshot(g),
        ip: meta.ip,
        userAgent: meta.userAgent,
        note: `role changed to ${role}: ${input.reason}`,
      });
    }

    await tx.user.update({ where: { id: targetUserId }, data: { role, branchId } });
    await lockUserSessions(tx, targetUserId);
    const revoked = await tx.session.updateMany({ where: { userId: targetUserId, revokedAt: null }, data: { revokedAt: now } });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.role_change',
      entityType: 'User',
      entityId: targetUserId,
      oldValue: { role: target.role, branchId: target.branchId },
      newValue: { role, branchId, permissionsRevoked: revoke.map((g) => g.permission), sessionsRevoked: revoked.count },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.reason,
    });

    const user = await tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
    return { user, sessionsRevoked: revoked.count, permissionsRevoked: revoke.map((g) => g.permission), changed: true };
  });

  if (result.changed) disconnectUser(targetUserId);
  return { user: result.user, sessionsRevoked: result.sessionsRevoked, permissionsRevoked: result.permissionsRevoked };
};


















export const resetPassword = async (
  actor: AuthContext,
  targetUserId: string,
  reason: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ user: AdminUserDto; temporaryPassword: string; sessionsRevoked: number }> => {
  refuseSelf(actor, targetUserId, 'reset the password');
  
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${targetUserId}::uuid FOR UPDATE`;
    const target = await loadTarget(tx, targetUserId);
    await tx.user.update({ where: { id: targetUserId }, data: { passwordHash, mustChangePassword: true } });
    await lockUserSessions(tx, targetUserId);
    const revoked = await tx.session.updateMany({ where: { userId: targetUserId, revokedAt: null }, data: { revokedAt: now } });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.password_reset',
      entityType: 'User',
      entityId: targetUserId,
      oldValue: { mustChangePassword: target.mustChangePassword },
      newValue: { mustChangePassword: true, sessionsRevoked: revoked.count },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: reason,
    });

    const user = await tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
    return { user, sessionsRevoked: revoked.count, email: target.email };
  });

  disconnectUser(targetUserId);
  
  
  await redis.del(`rl:auth-account:acct:${result.email.trim().toLowerCase()}`).catch((err: unknown) => {
    logWithContext('warn', 'password reset: could not clear the login rate limit', {
      userId: targetUserId,
      error: err instanceof Error ? err.message : err,
    });
  });
  return { user: result.user, temporaryPassword, sessionsRevoked: result.sessionsRevoked };
};









export const deactivateUser = async (
  actor: AuthContext,
  targetUserId: string,
  reason: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ user: AdminUserDto; sessionsRevoked: number }> => {
  
  
  refuseSelf(actor, targetUserId, 'deactivate');

  const result = await prisma.$transaction(async (tx) => {
    const target = await loadTarget(tx, targetUserId);
    if (!target.isActive) {
      throw new DomainError('USER_ALREADY_INACTIVE', 'User is already deactivated');
    }
    await tx.user.update({ where: { id: targetUserId }, data: { isActive: false } });
    await lockUserSessions(tx, targetUserId);
    const revoked = await tx.session.updateMany({ where: { userId: targetUserId, revokedAt: null }, data: { revokedAt: now } });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.deactivate',
      entityType: 'User',
      entityId: targetUserId,
      oldValue: { isActive: true },
      newValue: { isActive: false, sessionsRevoked: revoked.count },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: reason,
    });

    const user = await tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
    return { user, sessionsRevoked: revoked.count };
  });

  disconnectUser(targetUserId);
  return result;
};

export const reactivateUser = async (
  actor: AuthContext,
  targetUserId: string,
  reason: string,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<AdminUserDto> =>
  prisma.$transaction(async (tx) => {
    const target = await loadTarget(tx, targetUserId);
    if (target.isActive) {
      throw new DomainError('USER_ALREADY_ACTIVE', 'User is already active');
    }
    await tx.user.update({ where: { id: targetUserId }, data: { isActive: true } });

    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.reactivate',
      entityType: 'User',
      entityId: targetUserId,
      oldValue: { isActive: false },
      newValue: { isActive: true },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: reason,
    });

    return tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
  });
