import { Role, type Prisma, type PrismaClient } from '@prisma/client';

import { DomainError } from '../security/errors.js';

// Who a customer or receivable file may be assigned to: an active collection
// agent or branch manager of that record's own branch. Without this the id
// was stored as given — a user of another branch (the record then sits in
// one branch's portfolio but another branch's KPIs), an accounting user, the
// SYSTEM_ADMIN, or a deactivated account nobody works.
const ASSIGNABLE_ROLES: ReadonlySet<Role> = new Set([Role.COLLECTION_AGENT, Role.BRANCH_MANAGER]);

export const assertAssignableInBranch = async (
  db: PrismaClient | Prisma.TransactionClient,
  assignedUserId: string,
  branchId: string,
): Promise<void> => {
  const user = await db.user.findUnique({ where: { id: assignedUserId }, select: { role: true, branchId: true, isActive: true } });
  if (!user || !user.isActive || !ASSIGNABLE_ROLES.has(user.role) || user.branchId !== branchId) {
    throw new DomainError(
      'ASSIGNEE_NOT_IN_BRANCH',
      'The assignee must be an active collection agent or branch manager of the same branch',
    );
  }
};
