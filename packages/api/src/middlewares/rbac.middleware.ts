import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { prisma } from '../db.js';
import { ForbiddenError, UnauthorizedError } from '../security/errors.js';
import { evaluateRbac, OPERATIONS, type OperationKey, type OperationRule } from '../security/rbac.js';
import { writeSecurityEvent } from '../services/audit.service.js';

// Factory: rbacMiddleware('CANCEL_COLLECTION') enforces the exact role +
// Permission + step-up rule for that operation from §13.2. Must run after
// authMiddleware.
export const rbacMiddleware = (operation: OperationKey): RequestHandler => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }

    const rule: OperationRule = OPERATIONS[operation];
    const auth = req.auth;

    try {
      let hasPermission = true;
      if (rule.permission) {
        const grant = await prisma.userPermission.findUnique({
          where: { userId_permission: { userId: auth.userId, permission: rule.permission } },
        });
        hasPermission = grant !== null && (grant.expiresAt === null || grant.expiresAt > new Date());
      }

      let stepUpAt: Date | null = null;
      if (rule.requireStepUp) {
        const session = await prisma.session.findUnique({ where: { id: auth.sessionId } });
        stepUpAt = session?.stepUpAt ?? null;
      }

      const decision = evaluateRbac(operation, { role: auth.role, hasPermission, stepUpAt }, new Date());
      if (!decision.allowed) {
        // §14.1 "permission denials" — every denied operation, not just
        // PERM+2FA ones, so the security screen also catches a role that
        // simply isn't eligible for an operation at all.
        await writeSecurityEvent({
          eventType: 'PERMISSION_DENIED',
          userId: auth.userId,
          entityType: 'Operation',
          entityId: operation,
          ip: req.ip ?? null,
          userAgent: req.header('user-agent') ?? null,
          note: decision.reason,
        });
        next(new ForbiddenError(`RBAC denied (${operation}): ${decision.reason}`, decision.reason));
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
};
