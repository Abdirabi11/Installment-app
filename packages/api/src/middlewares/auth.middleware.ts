import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { ForbiddenError, UnauthorizedError } from '../security/errors.js';
import { verifyAccessToken } from '../security/jwt.js';
import { assertMfaSatisfied } from '../security/mfaPolicy.js';
import { writeSecurityEvent } from '../services/audit.service.js';
import { assertSessionAlive } from '../services/session.service.js';
import { getTraceContext } from './traceContext.js';

const BEARER_PREFIX = 'Bearer ';

type AuthOptions = {
  
  
  
  allowPendingPasswordChange: boolean;
};



const createAuthMiddleware = (options: AuthOptions): RequestHandler =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const header = req.header('authorization');
    const token = header?.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length) : undefined;

    if (!token) {
      next(new UnauthorizedError('Missing bearer token'));
      return;
    }

    try {
      const payload = await verifyAccessToken(token);
      
      
      const { mustChangePassword } = await assertSessionAlive(payload.sessionId, payload.sub, new Date());
      
      
      try {
        assertMfaSatisfied(payload);
      } catch (mfaErr) {
        await writeSecurityEvent({
          eventType: 'PERMISSION_DENIED',
          userId: payload.sub,
          entityType: 'Session',
          entityId: payload.sessionId,
          ip: req.ip ?? null,
          userAgent: req.header('user-agent') ?? null,
          note: 'mfa_required',
        });
        throw mfaErr;
      }
      
      
      
      if (mustChangePassword && !options.allowPendingPasswordChange) {
        throw new ForbiddenError('You must change your temporary password before continuing', 'PASSWORD_CHANGE_REQUIRED');
      }
      req.auth = {
        userId: payload.sub,
        role: payload.role,
        branchId: payload.branchId,
        sessionId: payload.sessionId,
      };
      
      
      const trace = getTraceContext();
      if (trace) {
        trace.userId = payload.sub;
      }
      next();
    } catch (err) {
      next(err);
    }
  };

export const authMiddleware: RequestHandler = createAuthMiddleware({ allowPendingPasswordChange: false });


export const authMiddlewareAllowingPasswordChange: RequestHandler = createAuthMiddleware({ allowPendingPasswordChange: true });
