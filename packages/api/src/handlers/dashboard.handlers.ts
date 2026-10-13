import type { DashboardFilterInput, ExecutiveSummaryQueryInput, FrontDeskListQueryInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { getDashboard } from '../services/dashboard.service.js';
import { getExecutiveSummary } from '../services/executive.service.js';
import { getCollectedPayments, getExpectedInstallments, getMissedInstallments } from '../services/frontDesk.service.js';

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

// Banko Ekranı — scope from the token only, never from the query (§13.1).
export const getFrontDeskExpectedHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getExpectedInstallments(auth, req.query as unknown as FrontDeskListQueryInput, new Date()));
};

export const getFrontDeskCollectedHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getCollectedPayments(auth, req.query as unknown as FrontDeskListQueryInput, new Date()));
};

export const getFrontDeskMissedHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getMissedInstallments(auth, req.query as unknown as FrontDeskListQueryInput, new Date()));
};
