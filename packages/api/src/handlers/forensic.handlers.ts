import type { FindingIdParamInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getForensicReport } from '../services/forensic.service.js';

export const getForensicReportHandler = async (req: Request, res: Response): Promise<void> => {
  const { findingId } = req.params as unknown as FindingIdParamInput;
  res.status(200).json(await getForensicReport(findingId));
};
