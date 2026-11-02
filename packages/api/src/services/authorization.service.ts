import { prisma } from '../db.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError } from '../security/errors.js';
import { evaluateRbac, OPERATIONS, type OperationKey, type OperationRule, type RbacDecision, type RbacDenialReason } from '../security/rbac.js';
import { writeSecurityEvent } from './audit.service.js';

type Meta = { ip: string | null; userAgent: string | null };

// The one authorization path for an operation from §13.2: role eligibility
// plus, where the rule names one, a live UserPermission grant. A denial is
// always written as a PERMISSION_DENIED security event (§14.1) and thrown as
// 403 with the RbacDenialReason as its code. rbacMiddleware calls this for
// route-level checks; services call it directly where the operation depends
// on the record's state (cancelling an ACTIVE file, replacing a plan,
// changing a customer's identity fields, offsetting an overpayment).
// The security event is written outside any caller transaction, so it
// survives the rollback the thrown 403 causes.
const decide = async (auth: AuthContext, operation: OperationKey, now: Date): Promise<RbacDecision> => {
  const rule: OperationRule = OPERATIONS[operation];

  let hasPermission = true;
  if (rule.permission && rule.roles.includes(auth.role)) {
    const grant = await prisma.userPermission.findUnique({
      where: { userId_permission: { userId: auth.userId, permission: rule.permission } },
    });
    hasPermission = grant !== null && (grant.expiresAt === null || grant.expiresAt > now);
  }
  return evaluateRbac(operation, { role: auth.role, hasPermission });
};

const deny = async (auth: AuthContext, operation: string, reason: RbacDenialReason, meta: Meta): Promise<never> => {
  await writeSecurityEvent({
    eventType: 'PERMISSION_DENIED',
    userId: auth.userId,
    entityType: 'Operation',
    entityId: operation,
    ip: meta.ip,
    userAgent: meta.userAgent,
    note: reason,
  });
  throw new ForbiddenError(`RBAC denied (${operation}): ${reason}`, reason);
};

export const authorizeOperation = async (auth: AuthContext, operation: OperationKey, meta: Meta, now: Date = new Date()): Promise<void> => {
  const decision = await decide(auth, operation, now);
  if (!decision.allowed) await deny(auth, operation, decision.reason, meta);
};

// Route gate for an endpoint that serves more than one tier, where only the
// service can tell which one a request needs (a file's first plan vs a
// replacement; working one's own task vs managing tasks): passes when ANY
// of the operations would. The service then calls authorizeOperation with
// the exact one. A denial is one security event naming all of them.
export const authorizeAnyOperation = async (auth: AuthContext, operations: readonly OperationKey[], meta: Meta, now: Date = new Date()): Promise<void> => {
  let reason: RbacDenialReason = 'ROLE_NOT_ELIGIBLE';
  for (const operation of operations) {
    const decision = await decide(auth, operation, now);
    if (decision.allowed) return;
    if (decision.reason === 'PERMISSION_MISSING') reason = 'PERMISSION_MISSING';
  }
  await deny(auth, operations.join('|'), reason, meta);
};

// Role eligibility alone (no grant lookup, no security event): for a service
// that branches on what the caller's role may do rather than refusing.
export const isRoleEligible = (auth: Pick<AuthContext, 'role'>, operation: OperationKey): boolean =>
  (OPERATIONS[operation] as OperationRule).roles.includes(auth.role);
