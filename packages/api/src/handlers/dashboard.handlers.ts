import type { DashboardFilterInput, ExecutiveDailyCollectionsQueryInput, ExecutiveSummaryQueryInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { getDashboard } from '../services/dashboard.service.js';
import { getExecutiveDailyCollections, getExecutiveSummary } from '../services/executive.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const getDashboardHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as DashboardFilterInput;
  const kpis = await getDashboard(auth, query, new Date());
  res.status(200).json(kpis);
};

export const getExecutiveSummaryHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as ExecutiveSummaryQueryInput;
  res.status(200).json(await getExecutiveSummary(auth, query, new Date()));
};

export const getExecutiveDailyCollectionsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as ExecutiveDailyCollectionsQueryInput;
  res.status(200).json(await getExecutiveDailyCollections(auth, query, new Date()));
};
