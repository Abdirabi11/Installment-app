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

// A customer response carries the decrypted T.C. Kimlik / passport / tax
// number: the 24-hour replay cache stores it encrypted, never as a second,
// plaintext copy of what the Customer table keeps encrypted (KVKK).
const customerIdempotency = idempotent({ sensitiveResponse: true });

export const customerRouter: RouterType = Router();

// Re-applied here (after authMiddleware) so it keys by userId — the app-wide
// mount in app.ts runs before auth and can only key by IP.
// Registering a customer: CREATE_CUSTOMER (branch staff and the
// GENERAL_MANAGER — not Muhasebe, client 2026-10-29 / §34).
customerRouter.post(
  '/customers',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('CREATE_CUSTOMER'),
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
// A read, but POST: T.C. Kimlik / passport / tax numbers must never be part
// of a URL (KVKK — access logs, history, proxies). No Idempotency-Key: it
// writes nothing (see the exemption list in idempotency.routes.test.ts).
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

// §13.1 shared customer profile. Reading who else works a customer: anyone
// who can open the profile (the service scopes it). Granting and revoking:
// GENERAL_MANAGER (MANAGE_CUSTOMER_BRANCH_ACCESS), idempotent,
// a reason in the body that lands in the audit row.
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
