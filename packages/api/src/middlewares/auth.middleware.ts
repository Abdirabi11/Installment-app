import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { verifyAccessToken } from '../security/jwt.js';
import { assertMfaSatisfied } from '../security/mfaPolicy.js';
import { writeSecurityEvent } from '../services/audit.service.js';
import { assertSessionAlive } from '../services/session.service.js';
import { getTraceContext } from './traceContext.js';

const BEARER_PREFIX = 'Bearer ';

// Extracts and verifies the RS256 access token, then attaches the decoded
// claims to req.auth for authMiddleware/rbacMiddleware/handlers downstream.
export const authMiddleware: RequestHandler = async (
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  const header = req.header('authorization');
  const token = header?.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length) : undefined;

  if (!token) {
    next(new UnauthorizedError('Missing bearer token'));
    return;
  }

  try {
    const payload = await verifyAccessToken(token);
    // Terminated sessions (logout, admin, reuse detection, 2FA reset) and
    // deactivated users stop here — not 15 minutes later when the JWT expires.
    await assertSessionAlive(payload.sessionId, payload.sub, new Date());
    // §6.1 — mandatory-MFA roles act only through MFA-verified sessions,
    // on every request, not just at login.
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
    req.auth = {
      userId: payload.sub,
      role: payload.role,
      branchId: payload.branchId,
      sessionId: payload.sessionId,
    };
    // Mutate the existing AsyncLocalStorage store (already running) so log
    // lines and audit writes downstream carry userId too — §20.
    const trace = getTraceContext();
    if (trace) {
      trace.userId = payload.sub;
    }
    next();
  } catch (err) {
    next(err);
  }
};
