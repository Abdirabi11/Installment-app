import {
  loginEnrollStartSchema,
  loginEnrollVerifySchema,
  loginRecoveryCodeSchema,
  loginSchema,
  changePasswordSchema,
  loginTotpSchema,
  stepUpSchema,
  totpEnrollVerifySchema,
} from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  changePasswordHandler,
  login,
  loginEnrollStart,
  loginEnrollVerify,
  loginRecoveryCode,
  loginTotp,
  logout,
  refresh,
  stepUp,
  totpEnrollStart,
  totpEnrollVerify,
} from '../handlers/auth.handlers.js';
import { authMiddleware, authMiddlewareAllowingPasswordChange } from '../middlewares/auth.middleware.js';
import {
  authAccountRateLimiter,
  authChallengeRateLimiter,
  authIpRateLimiter,
  authUserRateLimiter,
  refreshRateLimiter,
} from '../middlewares/rateLimit.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const authRouter: RouterType = Router();

// §6.4: "Login / 2FA — 5 per 15 min per IP + per account". Both
// limiters must pass; login/totp key on the challenge, not an email, so it
// relies on the IP limiter plus the account limiter already consumed at
// /auth/login.
// Express 5 forwards a rejected async handler's error to next() automatically.
authRouter.post('/auth/login', authIpRateLimiter, authAccountRateLimiter, validate({ body: loginSchema }), login);
authRouter.post('/auth/login/totp', authIpRateLimiter, authChallengeRateLimiter, validate({ body: loginTotpSchema }), loginTotp);
authRouter.post(
  '/auth/login/recovery-code',
  authIpRateLimiter,
  authChallengeRateLimiter,
  validate({ body: loginRecoveryCodeSchema }),
  loginRecoveryCode,
);
// §6.1 forced enrollment — mandatory-MFA roles without TOTP, authenticated
// only by the enrollment token /auth/login returned.
authRouter.post('/auth/login/enroll/start', authIpRateLimiter, validate({ body: loginEnrollStartSchema }), loginEnrollStart);
authRouter.post(
  '/auth/login/enroll/verify',
  authIpRateLimiter,
  authChallengeRateLimiter,
  validate({ body: loginEnrollVerifySchema }),
  loginEnrollVerify,
);
// Refresh and logout: their own higher limit (see refreshRateLimiter) — a
// page reload must not sign the user out, and a rate-limited logout would
// leave the session alive server-side.
authRouter.post('/auth/refresh', refreshRateLimiter, refresh);
authRouter.post('/auth/logout', refreshRateLimiter, logout);
authRouter.post(
  '/auth/step-up',
  authIpRateLimiter,
  authMiddleware,
  authUserRateLimiter,
  validate({ body: stepUpSchema }),
  stepUp,
);
// Voluntary enrollment for a signed-in user (any role).
authRouter.post('/auth/totp/enroll/start', authIpRateLimiter, authMiddleware, authUserRateLimiter, totpEnrollStart);
authRouter.post(
  '/auth/totp/enroll/verify',
  authIpRateLimiter,
  authMiddleware,
  authUserRateLimiter,
  validate({ body: totpEnrollVerifySchema }),
  totpEnrollVerify,
);
// Self-service password change; the one route open to an account that still
// holds its administrator-issued temporary password.
authRouter.post(
  '/auth/password',
  authMiddlewareAllowingPasswordChange,
  authUserRateLimiter,
  validate({ body: changePasswordSchema }),
  changePasswordHandler,
);
