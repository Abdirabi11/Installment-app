import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { verifyAccessToken } from '../security/jwt.js';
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
