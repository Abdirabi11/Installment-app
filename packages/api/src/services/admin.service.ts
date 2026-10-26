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

// The administrator corrects a user's display name and/or sign-in email.
// The row is locked first so the audit row's oldValue is what was actually
// replaced, even when two administrators edit at once. Fields submitted
// unchanged are not changes; nothing changed writes no audit row. Sessions
// are untouched: neither is a credential (the password and 2FA stay), and
// the user sees the change at their next sign-in or refresh. An email must
// stay unique, compared case-insensitively as on create.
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
    // Only a different address can clash; a letter-case fix of one's own cannot.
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

// ── Role & branch ──────────────────────────────────────────────────────────

const ASSIGNABLE: ReadonlySet<Role> = new Set<Role>(['COLLECTION_AGENT', 'BRANCH_MANAGER']);

// Changing who someone is (§13.1: what they may see is their role and
// branch). MANAGE_USER_SECURITY at the route: a SYSTEM_ADMIN with a fresh
// 2FA step-up — promoting an account to GENERAL_MANAGER or SYSTEM_ADMIN is
// what a hijacked admin session would do first. In one transaction, with
// its audit row ("user.role_change", always audited per §14):
//   - never on the administrator's own account (separation of duties; also
//     what keeps at least one SYSTEM_ADMIN in place);
//   - refused while the person still holds open work the change would
//     strand — DRAFT/ACTIVE files, live customers, active branch-access
//     grants assigned to them, open tasks — whenever they leave their
//     branch or stop being assignable; those are reassigned first (§13.1:
//     work is assigned only within the record's own branch);
//   - sensitive permissions the new role may not hold are revoked (§13: a
//     grant only means something for a role the matrix lets use it);
//   - every session ends and open sockets are cut: an access token carries
//     the role and branch for up to 15 minutes, and the old ones must not
//     outlive the change. A role that needs 2FA enrols at next sign-in.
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

// ── Password reset ─────────────────────────────────────────────────────────

// A staff member locked out of their account (forgotten password, or the
// login limiter after failed attempts). MANAGE_USER_SECURITY at the route —
// SYSTEM_ADMIN with a fresh 2FA step-up — since a reset hands the admin a
// working password for someone else's account. In one transaction with its
// audit row ("user.password_reset", never the password or its hash):
//   - never on the administrator's own account (they change their own
//     password themselves, knowing the current one);
//   - a new random temporary password (as on create), Argon2id-hashed,
//     with mustChangePassword: the account can do nothing but replace it;
//   - every session ends and open sockets are cut, so whoever held the old
//     password keeps nothing.
// 2FA is left as it is: a lost phone is resetTotp, a separate decision.
// The per-account login limiter is cleared afterwards, so the person can
// sign in now rather than when its 15-minute window runs out. An inactive
// account may be reset (e.g. before reactivation) but still cannot sign in.
export const resetPassword = async (
  actor: AuthContext,
  targetUserId: string,
  reason: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ user: AdminUserDto; temporaryPassword: string; sessionsRevoked: number }> => {
  refuseSelf(actor, targetUserId, 'reset the password');
  // Argon2id is deliberately slow: hash before the transaction opens.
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
  // Same key as authAccountRateLimiter (rate-limit-redis: prefix + key). A
  // failure here only means the person waits out the window: logged, not fatal.
  await redis.del(`rl:auth-account:acct:${result.email.trim().toLowerCase()}`).catch((err: unknown) => {
    logWithContext('warn', 'password reset: could not clear the login rate limit', {
      userId: targetUserId,
      error: err instanceof Error ? err.message : err,
    });
  });
  return { user: result.user, temporaryPassword, sessionsRevoked: result.sessionsRevoked };
};

// ── Deactivation ───────────────────────────────────────────────────────────

// Offboarding / suspected compromise. The account can no longer sign in
// (login checks isActive), and every existing token dies on its next request
// (assertSessionAlive checks isActive) — its sessions are also revoked here
// explicitly, and open sockets cut, so nothing depends on that check alone.
// Data, permissions and history stay: deactivation is reversible and nothing
// is deleted.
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
