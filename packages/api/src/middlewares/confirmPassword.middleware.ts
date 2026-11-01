import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { env } from '../config/env.js';
import { UnauthorizedError } from '../security/errors.js';
import { confirmOwnPassword, type SensitiveAction } from '../services/passwordConfirmation.service.js';
import { getTraceContext } from './traceContext.js';

// Factory: requirePasswordConfirmation('collection.cancel'). Mount after
// authMiddleware and rbacMiddleware (an ineligible role is refused for its
// role, not asked for a password) and BEFORE idempotency and body
// validation. The body's confirmPassword is removed here first, on every
// request and whatever the flag, so nothing downstream — the idempotency
// request hash, the stored record, strict Zod schemas, handlers, audit
// rows, logs — ever sees it.
//
// CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS=false turns the check off; the
// field is then accepted and ignored. `when` limits it to some requests of
// a route (an OFFSET remainder on a collection post).
export const requirePasswordConfirmation = (action: SensitiveAction, opts: { when?: (req: Request) => boolean } = {}): RequestHandler => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const body: unknown = req.body;
    let supplied: unknown;
    if (typeof body === 'object' && body !== null && !Array.isArray(body) && 'confirmPassword' in body) {
      const record = body as Record<string, unknown>;
      supplied = record['confirmPassword'];
      delete record['confirmPassword'];
    }

    if (!env.CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS || (opts.when !== undefined && !opts.when(req))) {
      next();
      return;
    }
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    try {
      await confirmOwnPassword(req.auth, supplied, action, getTraceContext(), { ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null });
      next();
    } catch (err) {
      next(err);
    }
  };
};
