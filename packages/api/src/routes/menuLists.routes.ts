import {
  listLegalCandidatesQuerySchema,
  listOverdueQuerySchema,
  listPlansQuerySchema,
  listRefundsQuerySchema,
  type ListLegalCandidatesQuery,
  type ListOverdueQuery,
  type ListPlansQuery,
  type ListRefundsQuery,
} from '@alacak-takip/shared';
import { Router, type Request, type Response, type Router as RouterType } from 'express';

import { authMiddleware } from '../middlewares/auth.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import { UnauthorizedError } from '../security/errors.js';
import { listLegalCandidates, listOverdue, listPlans, listRefunds } from '../services/menuLists.service.js';

// §3 Ana Menü lists: Taksit Planları, Gecikmiş Alacaklar, Hukuki Takip
// (Adaylar, §26 — read-only, phase 2 per §42), İadeler (§18). Viewing tier
// (VIEW_FILE); the data scope (§13.1) is applied in menuLists.service.
export const menuListsRouter: RouterType = Router();

const auth = (req: Request) => {
  if (!req.auth) throw new UnauthorizedError('Authentication required');
  return req.auth;
};

menuListsRouter.get('/plans', authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_FILE'), validate({ query: listPlansQuerySchema }), async (req: Request, res: Response) => {
  res.status(200).json(await listPlans(auth(req), req.query as unknown as ListPlansQuery));
});

menuListsRouter.get('/overdue', authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_FILE'), validate({ query: listOverdueQuerySchema }), async (req: Request, res: Response) => {
  res.status(200).json(await listOverdue(auth(req), req.query as unknown as ListOverdueQuery, new Date()));
});

menuListsRouter.get(
  '/legal/candidates',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: listLegalCandidatesQuerySchema }),
  async (req: Request, res: Response) => {
    res.status(200).json(await listLegalCandidates(auth(req), req.query as unknown as ListLegalCandidatesQuery, new Date()));
  },
);

menuListsRouter.get('/refunds', authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_FILE'), validate({ query: listRefundsQuerySchema }), async (req: Request, res: Response) => {
  res.status(200).json(await listRefunds(auth(req), req.query as unknown as ListRefundsQuery));
});
