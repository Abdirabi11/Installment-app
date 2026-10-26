import type { Role } from './auth-types';

// Mirrors packages/api/src/security/rbac.ts's OPERATIONS[...].roles for the
// two operations gated client-side here. This is a UX filter only — it
// hides a button for a role that's flat-out ineligible — never the
// authorization boundary. rbacMiddleware's actual gate also checks a
// specific UserPermission grant and (for both of these) a fresh TOTP
// step-up; neither is visible to the client, so an eligible role here can
// still get a 403 when the action is attempted. There is no "my granted
// permissions" endpoint to check further ahead of time.
const CANCEL_COLLECTION_ROLES: readonly Role[] = ['BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER'];
const ISSUE_REFUND_ROLES: readonly Role[] = ['ACCOUNTING', 'GENERAL_MANAGER'];

export const canSeeCancelCollection = (role: Role | undefined): boolean => !!role && CANCEL_COLLECTION_ROLES.includes(role);
export const canSeeIssueRefund = (role: Role | undefined): boolean => !!role && ISSUE_REFUND_ROLES.includes(role);

// Cancelling a file opened by mistake: a DRAFT by anyone who works files
// (CREATE_FILE), an ACTIVE one only by CLOSE_FILE roles (plus the FILE_CLOSE
// grant, which the server checks).
const CANCEL_DRAFT_FILE_ROLES: readonly Role[] = ['COLLECTION_AGENT', 'BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER'];
const CLOSE_ACTIVE_FILE_ROLES: readonly Role[] = ['BRANCH_MANAGER', 'GENERAL_MANAGER'];
export const canSeeCancelFile = (role: Role | undefined, status: string): boolean =>
  !!role && (status === 'DRAFT' ? CANCEL_DRAFT_FILE_ROLES.includes(role) : status === 'ACTIVE' && CLOSE_ACTIVE_FILE_ROLES.includes(role));

// §13.1 shared customer profile: granting / revoking another branch's
// access to a customer (MANAGE_CUSTOMER_BRANCH_ACCESS).
const CUSTOMER_BRANCH_ACCESS_ROLES: readonly Role[] = ['ACCOUNTING', 'GENERAL_MANAGER'];
export const canManageCustomerBranchAccess = (role: Role | undefined): boolean => !!role && CUSTOMER_BRANCH_ACCESS_ROLES.includes(role);
