import type { Prisma, PrismaClient } from '@prisma/client';

import type { AuthContext } from '../security/authContext.js';
import { NotFoundError, ScopeDeniedError } from '../security/errors.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';


















type Db = Prisma.TransactionClient | PrismaClient;

export const assertFileInScope = async (
  db: Db,
  auth: AuthContext,
  fileId: string,
): Promise<{ id: string; customerId: string }> => {
  const scope = fileScopeFilter(auth);
  const file = await db.receivableFile.findUnique({ where: { id: fileId }, select: { id: true, customerId: true } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  const inScope = await db.receivableFile.count({ where: { id: fileId, ...scope } });
  if (inScope === 0) {
    throw new ScopeDeniedError('ReceivableFile', fileId);
  }
  return file;
};

export const assertCustomerInScope = async (db: Db, auth: AuthContext, customerId: string): Promise<void> => {
  const scope = customerScopeFilter(auth);
  const customer = await db.customer.findUnique({ where: { id: customerId }, select: { id: true } });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }
  const inScope = await db.customer.count({ where: { id: customerId, ...scope } });
  if (inScope === 0) {
    throw new ScopeDeniedError('Customer', customerId);
  }
};




export const scopedFileIdsForCustomer = async (
  db: Db,
  auth: AuthContext,
  customerId: string,
): Promise<string[] | null> => {
  const scope = fileScopeFilter(auth);
  if (Object.keys(scope).length === 0) {
    return null;
  }
  const files = await db.receivableFile.findMany({ where: { customerId, ...scope }, select: { id: true } });
  return files.map((f) => f.id);
};
