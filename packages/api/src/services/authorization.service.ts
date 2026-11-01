import { prisma } from '../db.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError } from '../security/errors.js';
import { evaluateRbac, OPERATIONS, type OperationKey, type OperationRule } from '../security/rbac.js';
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
export const authorizeOperation = async (auth: AuthContext, operation: OperationKey, meta: Meta, now: Date = new Date()): Promise<void> => {
  const rule: OperationRule = OPERATIONS[operation];

  let hasPermission = true;
  if (rule.permission) {
    const grant = await prisma.userPermission.findUnique({
      where: { userId_permission: { userId: auth.userId, permission: rule.permission } },
    });
    hasPermission = grant !== null && (grant.expiresAt === null || grant.expiresAt > now);
  }

  const decision = evaluateRbac(operation, { role: auth.role, hasPermission });
  if (!decision.allowed) {
    await writeSecurityEvent({
      eventType: 'PERMISSION_DENIED',
      userId: auth.userId,
      entityType: 'Operation',
      entityId: operation,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: decision.reason,
    });
    throw new ForbiddenError(`RBAC denied (${operation}): ${decision.reason}`, decision.reason);
  }
};
