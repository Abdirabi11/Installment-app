import type { SecurityAuditLogQueryInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getSecurityAuditLog } from '../services/audit.service.js';

// §14.1 — the admin security screen. rbacMiddleware('MANAGE_USERS') already
// restricts this to SYSTEM_ADMIN before the handler ever runs.
export const getAuditLogsHandler = async (req: Request, res: Response): Promise<void> => {
  const query = req.query as unknown as SecurityAuditLogQueryInput;
  res.status(200).json(await getSecurityAuditLog(query));
};
