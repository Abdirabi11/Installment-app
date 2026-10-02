import { randomBytes } from 'node:crypto';

import type { CreateUserInput, GrantPermissionInput, ListUsersQueryInput } from '@alacak-takip/shared';
import type { Permission, Prisma, Role } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { disconnectSessionFamily, disconnectUser } from '../realtime/emitter.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { hashPassword } from '../security/password.js';
import { rolesEligibleForPermission } from '../security/rbac.js';
import { writeAuditLog } from './audit.service.js';
import { lockUserSessions } from './session.service.js';

// ══════════ SYSTEM_ADMIN user & permission management — §13, §14 ══════════
// Every mutation writes its AuditLog row inside the same transaction as the
// change itself (INV-8): actor, action, target, old/new value, the stated
// reason, IP, user agent and request id. Secrets — passwords, hashes, TOTP
// secrets, recovery codes — never appear in an audit row.
//
// RBAC (MANAGE_USERS / MANAGE_USER_SECURITY) is enforced at the route; these
// functions additionally refuse to let an admin target themselves where that
// would defeat the control (self-grant, self 2FA reset).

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

// TERMINATE_SESSIONS is shared with GENERAL_MANAGER; only a SYSTEM_ADMIN
// may see or end a SYSTEM_ADMIN's sessions, so the clinic owner's account,
// if hijacked, cannot lock out the administrators who would respond.
const assertMayManageSessionsOf = (actor: AuthContext, target: { role: Role }): void => {
  if (target.role === 'SYSTEM_ADMIN' && actor.role !== 'SYSTEM_ADMIN') {
    throw new ForbiddenError("Only a system administrator can manage an administrator's sessions", 'TARGET_NOT_ALLOWED');
  }
};

const refuseSelf = (actor: AuthContext, targetUserId: string, what: string): void => {
  if (actor.userId === targetUserId) {
    // Separation of duties (§25.1): the admin who controls a security
    // setting must not be the one it applies to.
    throw new DomainError('CANNOT_TARGET_SELF', `An administrator cannot ${what} on their own account`);
  }
};

// ── Users ──────────────────────────────────────────────────────────────────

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

export const listBranches = () =>
  prisma.branch.findMany({ select: { id: true, code: true, name: true, isActive: true }, orderBy: { code: 'asc' } });

// 24 random bytes, base64url: 192 bits. Returned exactly once, to the admin,
// for handing to the new user out of band; only its Argon2id hash is stored.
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
    // Case-insensitive: "Ali@x.com" and "ali@x.com" must not become two
    // accounts that the unique index would happily allow.
    const clash = await tx.user.findFirst({ where: { email: { equals: input.email, mode: 'insensitive' } } });
    if (clash) {
      throw new DomainError('EMAIL_TAKEN', 'A user with this email already exists');
    }

    const created = await tx.user.create({
      // mustChangePassword: the administrator has seen this password; the
      // account can do nothing but replace it until the user has.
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

// ── Permissions ────────────────────────────────────────────────────────────

const grantSnapshot = (g: { permission: Permission; grantedBy: string; grantedAt: Date; expiresAt: Date | null }) => ({
  permission: g.permission,
  grantedBy: g.grantedBy,
  grantedAt: g.grantedAt.toISOString(),
  expiresAt: g.expiresAt?.toISOString() ?? null,
});

// Grant, or re-grant with a new expiry. The audit row carries the previous
// grant (if any) as oldValue, so a changed expiry is as visible as a new grant.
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
    // A grant to a role the operation matrix never lets use it would be a
    // dormant privilege waiting for a role change — refuse it outright.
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
      // Omitted (not null) when there was no previous grant — Prisma rejects
      // a bare null for a Json column.
      ...(previous ? { oldValue: grantSnapshot(previous) } : {}),
      newValue: { targetUserId, permission: input.permission, grantedBy: actor.userId, expiresAt: expiresAt?.toISOString() ?? null },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.reason,
    });

    return tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
  });
};

// Takes effect on the target's very next request: rbacMiddleware reads the
// grant from the database each time, it is never cached in the token.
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

// ── Sessions ───────────────────────────────────────────────────────────────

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

// sessionId given: terminate that one session (its whole rotation family, so
// no sibling row keeps its tokens alive). Omitted: every session of the user.
// Audited under auth.session_revoked, so terminations also appear on the
// §14.1 security screen as SESSION_REVOKED. Open sockets are cut after commit.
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

// ── 2FA reset ──────────────────────────────────────────────────────────────

// For a lost or compromised authenticator. Clears the secret and every unused
// recovery code, and terminates all sessions — they were MFA-verified with
// the device being retired. A mandatory-MFA role is then forced through
// enrollment at next login (and gets fresh recovery codes there); other
// roles sign in with their password and may re-enroll. Used recovery codes
// are kept: they are the record of past recoveries.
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

// ── Deactivation ───────────────────────────────────────────────────────────

// Offboarding / suspected compromise. The account can no longer sign in
// (login checks isActive), and every existing token dies on its next request
// (assertSessionAlive checks isActive) — its sessions are also revoked here
// explicitly, and open sockets cut, so nothing depends on that check alone.
// Data, permissions and history stay: deactivation is reversible and nothing
// is deleted.
// The administrator corrects a user's display name. The row is locked first
// so the audit row's oldValue is the name actually replaced, even when two
// administrators edit at once. Submitting the current name changes nothing
// and writes no audit row. Sessions are untouched: the name is not a
// credential, and the user sees it at their next sign-in or refresh.
export const updateUser = async (
  actor: AuthContext,
  targetUserId: string,
  input: { fullName: string; reason: string },
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<AdminUserDto> =>
  prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${targetUserId}::uuid FOR UPDATE`;
    const target = await loadTarget(tx, targetUserId);
    if (target.fullName === input.fullName) {
      return tx.user.findUniqueOrThrow({ where: { id: targetUserId }, select: userDtoSelect });
    }
    const user = await tx.user.update({ where: { id: targetUserId }, data: { fullName: input.fullName }, select: userDtoSelect });
    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'user.update',
      entityType: 'User',
      entityId: targetUserId,
      oldValue: { fullName: target.fullName },
      newValue: { fullName: input.fullName },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.reason,
    });
    return user;
  });

export const deactivateUser = async (
  actor: AuthContext,
  targetUserId: string,
  reason: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ user: AdminUserDto; sessionsRevoked: number }> => {
  // Also what guarantees at least one active SYSTEM_ADMIN always remains: the
  // actor is one, and cannot be the target.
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
