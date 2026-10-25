import {
  createCustomerSchema,
  customerBranchAccessParamSchema,
  grantCustomerBranchAccessSchema,
  idParamSchema,
  revokeCustomerBranchAccessSchema,
  searchCustomerQuerySchema,
  searchCustomerSchema,
  updateCustomerSchema,
} from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  createCustomerHandler,
  getCustomerHandler,
  grantCustomerBranchAccessHandler,
  listCustomerBranchAccessHandler,
  revokeCustomerBranchAccessHandler,
  searchCustomersByBodyHandler,
  searchCustomersHandler,
  updateCustomerHandler,
} from '../handlers/customer.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware, idempotent } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';




const customerIdempotency = idempotent({ sensitiveResponse: true });

export const customerRouter: RouterType = Router();



customerRouter.post(
  '/customers',
  authMiddleware,
  globalApiRateLimiter,
  customerIdempotency,
  validate({ body: createCustomerSchema }),
  createCustomerHandler,
);
customerRouter.get(
  '/customers',
  authMiddleware,
  globalApiRateLimiter,
  validate({ query: searchCustomerQuerySchema }),
  searchCustomersHandler,
);



customerRouter.post(
  '/customers/search',
  authMiddleware,
  globalApiRateLimiter,
  validate({ body: searchCustomerSchema }),
  searchCustomersByBodyHandler,
);
customerRouter.get(
  '/customers/:id',
  authMiddleware,
  globalApiRateLimiter,
  validate({ params: idParamSchema }),
  getCustomerHandler,
);
customerRouter.patch(
  '/customers/:id',
  authMiddleware,
  globalApiRateLimiter,
  validate({ params: idParamSchema }),
  customerIdempotency,
  validate({ body: updateCustomerSchema }),
  updateCustomerHandler,
);





customerRouter.get(
  '/customers/:id/branch-access',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: idParamSchema }),
  listCustomerBranchAccessHandler,
);
customerRouter.post(
  '/customers/:id/branch-access',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('MANAGE_CUSTOMER_BRANCH_ACCESS'),
  validate({ params: idParamSchema }),
  idempotencyMiddleware,
  validate({ body: grantCustomerBranchAccessSchema }),
  grantCustomerBranchAccessHandler,
);
customerRouter.post(
  '/customers/:id/branch-access/:accessId/revoke',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('MANAGE_CUSTOMER_BRANCH_ACCESS'),
  validate({ params: customerBranchAccessParamSchema }),
  idempotencyMiddleware,
  validate({ body: revokeCustomerBranchAccessSchema }),
  revokeCustomerBranchAccessHandler,
);
