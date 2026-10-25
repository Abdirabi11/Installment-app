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






authRouter.post('/auth/login', authIpRateLimiter, authAccountRateLimiter, validate({ body: loginSchema }), login);
authRouter.post('/auth/login/totp', authIpRateLimiter, authChallengeRateLimiter, validate({ body: loginTotpSchema }), loginTotp);
authRouter.post(
  '/auth/login/recovery-code',
  authIpRateLimiter,
  authChallengeRateLimiter,
  validate({ body: loginRecoveryCodeSchema }),
  loginRecoveryCode,
);


authRouter.post('/auth/login/enroll/start', authIpRateLimiter, validate({ body: loginEnrollStartSchema }), loginEnrollStart);
authRouter.post(
  '/auth/login/enroll/verify',
  authIpRateLimiter,
  authChallengeRateLimiter,
  validate({ body: loginEnrollVerifySchema }),
  loginEnrollVerify,
);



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

authRouter.post('/auth/totp/enroll/start', authIpRateLimiter, authMiddleware, authUserRateLimiter, totpEnrollStart);
authRouter.post(
  '/auth/totp/enroll/verify',
  authIpRateLimiter,
  authMiddleware,
  authUserRateLimiter,
  validate({ body: totpEnrollVerifySchema }),
  totpEnrollVerify,
);


authRouter.post(
  '/auth/password',
  authMiddlewareAllowingPasswordChange,
  authUserRateLimiter,
  validate({ body: changePasswordSchema }),
  changePasswordHandler,
);
