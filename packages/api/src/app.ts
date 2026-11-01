import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';

import { env } from './config/env.js';
import { errorMiddleware } from './middlewares/error.middleware.js';
import { unauthenticatedIpRateLimiter } from './middlewares/rateLimit.middleware.js';
import { requestIdMiddleware } from './middlewares/requestId.middleware.js';
import { responseTimeMiddleware } from './middlewares/responseTime.middleware.js';
import { adminRouter } from './routes/admin.routes.js';
import { authRouter } from './routes/auth.routes.js';
import { changeRequestRouter } from './routes/changeRequest.routes.js';
import { collectionRouter } from './routes/collection.routes.js';
import { customerRouter } from './routes/customer.routes.js';
import { dashboardRouter } from './routes/dashboard.routes.js';
import { documentRouter } from './routes/document.routes.js';
import { fileRouter } from './routes/file.routes.js';
import { financialRouter } from './routes/financial.routes.js';
import { forensicRouter } from './routes/forensic.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { interactionRouter } from './routes/interaction.routes.js';
import { lookupRouter } from './routes/lookup.routes.js';
import { menuListsRouter } from './routes/menuLists.routes.js';
import { planRouter } from './routes/plan.routes.js';
import { promiseRouter } from './routes/promise.routes.js';
import { reportRouter } from './routes/report.routes.js';
import { staffNotificationRouter } from './routes/staffNotification.routes.js';
import { statementRouter } from './routes/statement.routes.js';
import { taskRouter } from './routes/task.routes.js';
import { webhookRouter } from './routes/webhook.routes.js';

export const createApp = (): Express => {
  const app = express();
  // req.ip must be the client, not Caddy — every IP rate limit, audit row
  // and the refresh grace window key off it (TRUST_PROXY_HOPS in env.ts).
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(requestIdMiddleware);
  app.use(responseTimeMiddleware);

  app.use(healthRouter);
  // Per-IP flood guard for traffic without a valid access token only;
  // authenticated routes are limited per user after authMiddleware (§6.4).
  app.use(unauthenticatedIpRateLimiter);
  app.use(authRouter);
  app.use(customerRouter);
  app.use(documentRouter);
  app.use(fileRouter);
  app.use(changeRequestRouter);
  app.use(planRouter);
  app.use(menuListsRouter);
  app.use(collectionRouter);
  app.use(financialRouter);
  app.use(statementRouter);
  app.use(forensicRouter);
  app.use(promiseRouter);
  app.use(taskRouter);
  app.use(interactionRouter);
  app.use(lookupRouter);
  app.use(dashboardRouter);
  app.use(reportRouter);
  app.use(adminRouter);
  app.use(staffNotificationRouter);
  app.use(webhookRouter);

  // Further feature routers are mounted here as they land.

  app.use(errorMiddleware);

  return app;
};
