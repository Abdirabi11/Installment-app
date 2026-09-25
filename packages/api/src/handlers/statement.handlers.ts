import type { StatementQueryInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getAccountStatement } from '../repositories/sql/statement.repository.js';
import { UnauthorizedError } from '../security/errors.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const getStatementHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { customerId, fileId } = req.query as unknown as StatementQueryInput;
  const lines = await getAccountStatement(auth, customerId, fileId);
  res.status(200).json({ customerId, fileId: fileId ?? null, lines });
};
