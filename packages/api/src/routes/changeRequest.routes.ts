import {
  approveChangeRequestSchema,
  cancelChangeRequestSchema,
  changeRequestKindSchema,
  changeRequestPreviewSchema,
  createChangeRequestSchema,
  idParamSchema,
  listChangeRequestsQuerySchema,
  rejectChangeRequestSchema,
  updateSystemSettingsSchema,
} from '@alacak-takip/shared';
import { Router, type NextFunction, type Request, type RequestHandler, type Response, type Router as RouterType } from 'express';

import {
  approveChangeRequestHandler,
  cancelChangeRequestHandler,
  changeRequestApproversHandler,
  countChangeRequestsHandler,
  createChangeRequestHandler,
  getChangeRequestHandler,
  getSystemSettingsHandler,
  listChangeRequestsHandler,
  listFileChangeRequestsHandler,
  previewChangeRequestHandler,
  rejectChangeRequestHandler,
  updateSystemSettingsHandler,
} from '../handlers/changeRequest.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { requirePasswordConfirmation } from '../middlewares/confirmPassword.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter, writeRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacAnyMiddleware, rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import { UnauthorizedError } from '../security/errors.js';
import { APPROVE_OPERATION, REQUEST_OPERATION } from '../security/rbac.js';
import { authorizeOperation } from '../services/authorization.service.js';
import { changeRequestKindOf } from '../services/changeRequest.service.js';

export const changeRequestRouter: RouterType = Router();

// ══════════ Change requests — vade değiştirme, borç azaltma, borç silme ══════════
// Spec §25 pattern, §34, §35 (changeRequest.service.ts). Authorization runs
// here AND in the service (defence in depth). The operation depends on the
// request's kind: on create it is read from the raw body (an unknown kind
// falls through to body validation, which refuses it); on a decision from
// the stored request.

const meta = (req: Request) => ({ ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null });

// REQUEST_<kind> — before the password check, so an ineligible role is
// refused for its role rather than asked for a password.
const authorizeRequestKind: RequestHandler = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  if (!req.auth) {
    next(new UnauthorizedError('Authentication required'));
    return;
  }
  const kind = changeRequestKindSchema.safeParse((req.body as { kind?: unknown } | undefined)?.kind);
  if (!kind.success) {
    next();
    return;
  }
  try {
    await authorizeOperation(req.auth, REQUEST_OPERATION[kind.data], meta(req));
    next();
  } catch (err) {
    next(err);
  }
};

// APPROVE_<kind of the stored request> — approve and reject.
const authorizeDecision: RequestHandler = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  if (!req.auth) {
    next(new UnauthorizedError('Authentication required'));
    return;
  }
  try {
    const kind = await changeRequestKindOf((req.params as { id: string }).id);
    if (kind !== null) await authorizeOperation(req.auth, APPROVE_OPERATION[kind], meta(req));
    next();
  } catch (err) {
    next(err);
  }
};

// §9 — what sending would do. Read-only: no password, no idempotency claim.
changeRequestRouter.post(
  '/files/:id/change-requests/preview',
  authMiddleware,
  globalApiRateLimiter,
  validate({ params: idParamSchema }),
  authorizeRequestKind,
  validate({ body: changeRequestPreviewSchema }),
  previewChangeRequestHandler,
);

// File a request (or, per the auto-apply rule, apply it at once). The
// user's own password confirms it; the idempotency check runs on the RAW
// body, before validation turns amountKurus into a bigint.
changeRequestRouter.post(
  '/files/:id/change-requests',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  validate({ params: idParamSchema }),
  authorizeRequestKind,
  requirePasswordConfirmation('change_request.create'),
  idempotencyMiddleware,
  validate({ body: createChangeRequestSchema }),
  createChangeRequestHandler,
);

// §34: may this file's change requests be approved by anyone (the "İşlemler"
// labels and the NO_APPROVER_AVAILABLE warning). Read-only; for a caller
// who may request at least one kind.
changeRequestRouter.get(
  '/files/:id/change-requests/approvers',
  authMiddleware,
  globalApiRateLimiter,
  rbacAnyMiddleware('REQUEST_DUE_DATE_CHANGE', 'REQUEST_DEBT_REDUCTION', 'REQUEST_DEBT_WRITE_OFF'),
  validate({ params: idParamSchema }),
  changeRequestApproversHandler,
);

changeRequestRouter.get(
  '/files/:id/change-requests',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_CHANGE_REQUESTS'),
  validate({ params: idParamSchema }),
  listFileChangeRequestsHandler,
);

// "Onay Bekleyenler" (?actionable=true) and every request in scope.
changeRequestRouter.get(
  '/change-requests',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_CHANGE_REQUESTS'),
  validate({ query: listChangeRequestsQuerySchema }),
  listChangeRequestsHandler,
);

// The sidebar badge.
changeRequestRouter.get('/change-requests/count', authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_CHANGE_REQUESTS'), countChangeRequestsHandler);

changeRequestRouter.get(
  '/change-requests/:id',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_CHANGE_REQUESTS'),
  validate({ params: idParamSchema }),
  getChangeRequestHandler,
);

changeRequestRouter.post(
  '/change-requests/:id/approve',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  validate({ params: idParamSchema }),
  authorizeDecision,
  requirePasswordConfirmation('change_request.approve'),
  idempotencyMiddleware,
  validate({ body: approveChangeRequestSchema }),
  approveChangeRequestHandler,
);

// A required note, no password.
changeRequestRouter.post(
  '/change-requests/:id/reject',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  validate({ params: idParamSchema }),
  authorizeDecision,
  idempotencyMiddleware,
  validate({ body: rejectChangeRequestSchema }),
  rejectChangeRequestHandler,
);

// The requester withdraws it (checked in the service).
changeRequestRouter.post(
  '/change-requests/:id/cancel',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  validate({ params: idParamSchema }),
  rbacMiddleware('VIEW_CHANGE_REQUESTS'),
  idempotencyMiddleware,
  validate({ body: cancelChangeRequestSchema }),
  cancelChangeRequestHandler,
);

// ══════════ Sistem Ayarları — §34 Sistem Yöneticisi ══════════
changeRequestRouter.get('/admin/settings', authMiddleware, globalApiRateLimiter, rbacMiddleware('MANAGE_SETTINGS'), getSystemSettingsHandler);
changeRequestRouter.put(
  '/admin/settings',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('MANAGE_SETTINGS'),
  idempotencyMiddleware,
  validate({ body: updateSystemSettingsSchema }),
  updateSystemSettingsHandler,
);
