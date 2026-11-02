import type { FindingIdParamInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { getForensicReport } from '../services/forensic.service.js';

export const getForensicReportHandler = async (req: Request, res: Response): Promise<void> => {
  if (!req.auth) throw new UnauthorizedError('Authentication required');
  const { findingId } = req.params as unknown as FindingIdParamInput;
  res.status(200).json(await getForensicReport(req.auth, findingId));
};
