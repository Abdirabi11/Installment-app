import type { Role } from './auth-types';









const CANCEL_COLLECTION_ROLES: readonly Role[] = ['BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER'];
const ISSUE_REFUND_ROLES: readonly Role[] = ['ACCOUNTING', 'GENERAL_MANAGER'];

export const canSeeCancelCollection = (role: Role | undefined): boolean => !!role && CANCEL_COLLECTION_ROLES.includes(role);
export const canSeeIssueRefund = (role: Role | undefined): boolean => !!role && ISSUE_REFUND_ROLES.includes(role);




const CANCEL_DRAFT_FILE_ROLES: readonly Role[] = ['COLLECTION_AGENT', 'BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER'];
const CLOSE_ACTIVE_FILE_ROLES: readonly Role[] = ['BRANCH_MANAGER', 'GENERAL_MANAGER'];
export const canSeeCancelFile = (role: Role | undefined, status: string): boolean =>
  !!role && (status === 'DRAFT' ? CANCEL_DRAFT_FILE_ROLES.includes(role) : status === 'ACTIVE' && CLOSE_ACTIVE_FILE_ROLES.includes(role));



const CUSTOMER_BRANCH_ACCESS_ROLES: readonly Role[] = ['ACCOUNTING', 'GENERAL_MANAGER'];
export const canManageCustomerBranchAccess = (role: Role | undefined): boolean => !!role && CUSTOMER_BRANCH_ACCESS_ROLES.includes(role);
