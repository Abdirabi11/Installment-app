import { applyAdvanceSchema, idParamSchema, idempotencyKeyHeaderSchema, issueRefundSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { applyAdvanceHandler, issueRefundHandler } from '../handlers/financial.handlers.js';
import { getCustomerAdvancesHandler } from '../handlers/financialReads.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { requirePasswordConfirmation } from '../middlewares/confirmPassword.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const financialRouter: RouterType = Router();

// PERM (REFUND_ISSUE) — §13.2.
financialRouter.post(
  '/refunds',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('ISSUE_REFUND'),
  validate({ headers: idempotencyKeyHeaderSchema }),
  requirePasswordConfirmation('refund.issue'),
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
  requirePasswordConfirmation('advance.apply'),
  idempotencyMiddleware,
  validate({ body: applyAdvanceSchema }),
  applyAdvanceHandler,
);

// Read-only: the customer's advance balances (per currency) and history —
// shown before a refund or an application so the amount is not a guess.
// Viewing tier, scoped like every customer read (out of scope → 404).
financialRouter.get(
  '/customers/:id/advances',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: idParamSchema }),
  getCustomerAdvancesHandler,
);
