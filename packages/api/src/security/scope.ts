import { Role } from '@prisma/client';

import type { AuthContext } from './authContext.js';
import { ForbiddenError } from './errors.js';

export type BranchStaffScope = { branchId?: string | undefined; staffId?: string | undefined };

// §13.1's scope rule, generalized for any report/dashboard/export query
// that takes an optional branchId/staffId filter: an agent is forced to
// their own branch and themselves, a branch manager to their own branch
// (optionally narrowed to one of their own branch's staff), accounting/GM
// may pass any branchId/staffId — or none, meaning "all" — and SYSTEM_ADMIN
// has no financial/customer data access at all. Used by dashboard.service,
// export.service and report.service so the rule is written exactly once.
export const resolveBranchStaffScope = (auth: AuthContext, requested: BranchStaffScope): BranchStaffScope => {
  switch (auth.role) {
    case Role.COLLECTION_AGENT: {
      if (!auth.branchId) {
        throw new ForbiddenError('Agent has no assigned branch');
      }
      return { branchId: auth.branchId, staffId: auth.userId };
    }
    case Role.BRANCH_MANAGER: {
      if (!auth.branchId) {
        throw new ForbiddenError('Branch manager has no assigned branch');
      }
      return { branchId: auth.branchId, ...(requested.staffId !== undefined ? { staffId: requested.staffId } : {}) };
    }
    case Role.ACCOUNTING:
    case Role.GENERAL_MANAGER:
      return {
        ...(requested.branchId !== undefined ? { branchId: requested.branchId } : {}),
        ...(requested.staffId !== undefined ? { staffId: requested.staffId } : {}),
      };
    case Role.SYSTEM_ADMIN:
      throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};
