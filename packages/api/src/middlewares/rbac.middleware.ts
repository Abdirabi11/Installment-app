import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import type { OperationKey } from '../security/rbac.js';
import { authorizeOperation } from '../services/authorization.service.js';

// Factory: rbacMiddleware('CANCEL_COLLECTION') enforces the exact role +
// Permission rule for that operation from §13.2. Must run after
// authMiddleware. Every denial — not just PERM ones — is a §14.1
// "permission denial" security event (authorizeOperation), so the security
// screen also catches a role that simply isn't eligible at all.
export const rbacMiddleware = (operation: OperationKey): RequestHandler => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    try {
      await authorizeOperation(req.auth, operation, { ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null });
      next();
    } catch (err) {
      next(err);
    }
  };
};
