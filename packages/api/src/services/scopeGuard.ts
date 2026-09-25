import type { Prisma, PrismaClient } from '@prisma/client';

import type { AuthContext } from '../security/authContext.js';
import { NotFoundError, ScopeDeniedError } from '../security/errors.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';

// ══════════ §13.1 scope guards for write and download paths ══════════
// Reads already scope by folding fileScopeFilter/customerScopeFilter into
// their own `where` (an out-of-scope id simply isn't found → 404). Writes and
// signed-URL issuance need an explicit yes/no instead, taken on the exact
// row they are about to act on, so these guards distinguish:
//   - row does not exist           → NotFoundError     (404)
//   - row exists, outside scope    → ScopeDeniedError  (403, OUT_OF_SCOPE)
// The scope predicate itself is never restated here — it is always the same
// fileScopeFilter/customerScopeFilter the read paths use, so the §13.1 rule
// stays written in exactly one place. SYSTEM_ADMIN is rejected by those
// filters themselves (ForbiddenError) before any row is read.
//
// Pass the transaction client when calling from inside a financial
// transaction, *after* lockFileForFinancialMutation: reassigning a file
// (branchId/assignedUserId) writes the same row, so the lock guarantees the
// scope checked here is the scope that holds when the mutation commits.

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

// For a customer-wide read that spans several files (the account statement):
// null = unrestricted (ACCOUNTING / GENERAL_MANAGER), otherwise the ids of
// exactly those of this customer's files the caller may see.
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
