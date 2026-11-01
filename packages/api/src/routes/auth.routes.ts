import { changePasswordSchema, loginSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { changePasswordHandler, login, logout, refresh } from '../handlers/auth.handlers.js';
import { authMiddlewareAllowingPasswordChange } from '../middlewares/auth.middleware.js';
import {
  authAccountRateLimiter,
  authIpRateLimiter,
  authUserRateLimiter,
  refreshRateLimiter,
} from '../middlewares/rateLimit.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const authRouter: RouterType = Router();

// §6.4: "Login — 10 failed per 5 min per IP + 5 per 15 min per account".
// Both limiters must pass.
// Express 5 forwards a rejected async handler's error to next() automatically.
authRouter.post('/auth/login', authIpRateLimiter, authAccountRateLimiter, validate({ body: loginSchema }), login);
// Refresh and logout: their own higher limit (see refreshRateLimiter) — a
// page reload must not sign the user out, and a rate-limited logout would
// leave the session alive server-side.
authRouter.post('/auth/refresh', refreshRateLimiter, refresh);
authRouter.post('/auth/logout', refreshRateLimiter, logout);
// Self-service password change; the one route open to an account that still
// holds its administrator-issued temporary password.
authRouter.post(
  '/auth/password',
  authMiddlewareAllowingPasswordChange,
  authUserRateLimiter,
  validate({ body: changePasswordSchema }),
  changePasswordHandler,
);
