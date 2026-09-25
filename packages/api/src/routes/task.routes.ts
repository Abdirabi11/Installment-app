import { createTaskSchema, idParamSchema, searchTaskSchema, updateTaskSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { createTaskHandler, searchTasksHandler, updateTaskHandler } from '../handlers/task.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const taskRouter: RouterType = Router();

// Viewing tier — same as View file/statement (§13.2).
taskRouter.get(
  '/tasks',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchTaskSchema }),
  searchTasksHandler,
);

// §13.2 "Add interaction / promise" tier — ADD_INTERACTION. A manually
// created CollectionTask is the same kind of front-line follow-up action.
taskRouter.post(
  '/tasks',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('ADD_INTERACTION'),
  idempotencyMiddleware,
  validate({ body: createTaskSchema }),
  createTaskHandler,
);

taskRouter.patch(
  '/tasks/:id',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('ADD_INTERACTION'),
  validate({ params: idParamSchema }),
  idempotencyMiddleware,
  validate({ body: updateTaskSchema }),
  updateTaskHandler,
);
