import { Router, type Router as RouterType } from 'express';

import { prisma } from '../db.js';

export const healthRouter: RouterType = Router();

healthRouter.get('/health/live', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

healthRouter.get('/health/ready', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'not_ready' });
  }
});
