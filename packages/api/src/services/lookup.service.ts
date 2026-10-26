import { Role } from '@prisma/client';

import { prisma } from '../db.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError } from '../security/errors.js';

// ══════════ Filter lookups — branch and staff names for dropdowns ══════════
// The dashboard and reports filter by branch / staff id; screens need the
// names to offer them. Scoped exactly like resolveBranchStaffScope honours
// those filters (§13.1): ACCOUNTING / GENERAL_MANAGER — every branch and
// every collector; BRANCH_MANAGER — their branch and its staff; an agent —
// their branch and themselves. Names only: no emails, phones or roles
// beyond what a filter needs. SYSTEM_ADMIN has its own /admin/branches and
// no business-data access (§13.2).

export type BranchLookup = { id: string; code: string; name: string; isActive: boolean };
export type StaffLookup = { id: string; fullName: string; role: Role; branchId: string | null; isActive: boolean };

const assertBusinessRole = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

const seesAllBranches = (auth: AuthContext): boolean => auth.role === Role.ACCOUNTING || auth.role === Role.GENERAL_MANAGER;

export const listBranchLookups = async (auth: AuthContext): Promise<BranchLookup[]> => {
  assertBusinessRole(auth);
  return prisma.branch.findMany({
    where: seesAllBranches(auth) ? {} : { id: auth.branchId ?? '00000000-0000-0000-0000-000000000000' },
    select: { id: true, code: true, name: true, isActive: true },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
};

// Collectors and the managers who also collect — the people a report's
// "staff" dimension is about. Deactivated staff stay listed (flagged): their
// past collections are still in the reports.
export const listStaffLookups = async (auth: AuthContext): Promise<StaffLookup[]> => {
  assertBusinessRole(auth);
  const roles = { role: { in: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER] } };
  const where =
    auth.role === Role.COLLECTION_AGENT
      ? { id: auth.userId }
      : auth.role === Role.BRANCH_MANAGER
        ? { ...roles, branchId: auth.branchId ?? '00000000-0000-0000-0000-000000000000' }
        : roles;
  return prisma.user.findMany({
    where,
    select: { id: true, fullName: true, role: true, branchId: true, isActive: true },
    orderBy: [{ isActive: 'desc' }, { fullName: 'asc' }],
  });
};
