import { applyAdvanceSchema, idempotencyKeyHeaderSchema, issueRefundSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { applyAdvanceHandler, issueRefundHandler } from '../handlers/financial.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const financialRouter: RouterType = Router();

// PERM+2FA (REFUND_ISSUE) — §13.2.
financialRouter.post(
  '/refunds',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('ISSUE_REFUND'),
  validate({ headers: idempotencyKeyHeaderSchema }),
  idempotencyMiddleware,
  validate({ body: issueRefundSchema }),
  issueRefundHandler,
);

financialRouter.post(
  '/advances/apply',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('APPLY_ADVANCE'),
  validate({ headers: idempotencyKeyHeaderSchema }),
  idempotencyMiddleware,
  validate({ body: applyAdvanceSchema }),
  applyAdvanceHandler,
);
