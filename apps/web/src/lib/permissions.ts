import type { PermissionInput } from '@alacak-takip/shared';

import type { AuthUser, Role } from './auth-types';

// Mirrors packages/api/src/security/rbac.ts's OPERATIONS[...].roles for the
// operations gated client-side here. This is a UX filter only — it
// hides a button for a role that's flat-out ineligible — never the
// authorization boundary. rbacMiddleware's actual gate also checks a
// specific UserPermission grant, which is not visible to the client, so an eligible role here can
// still get a 403 when the action is attempted. There is no "my granted
// permissions" endpoint to check further ahead of time.

// Client decision, 2026-10-29: branch staff (COLLECTION_AGENT, BRANCH_MANAGER)
// do the branch's day-to-day work; every financial change below is
// ACCOUNTING's or the GENERAL_MANAGER's (rbac.ts: CANCEL_COLLECTION,
// ISSUE_REFUND, APPLY_ADVANCE, CANCEL_FILE / CLOSE_FILE, REPLACE_PLAN,
// EDIT_CUSTOMER_IDENTITY).
const FINANCE_ROLES: readonly Role[] = ['ACCOUNTING', 'GENERAL_MANAGER'];
const isFinance = (role: Role | undefined): boolean => !!role && FINANCE_ROLES.includes(role);

// Cancel and correct a collection (CANCEL_COLLECTION + the COLLECTION_CANCEL grant).
export const canSeeCancelCollection = isFinance;
// Refund (ISSUE_REFUND + the REFUND_ISSUE grant).
export const canSeeIssueRefund = isFinance;
// Apply a customer's advance to a file — POST /advances/apply and the
// OFFSET remainder option when posting (APPLY_ADVANCE).
export const canApplyAdvance = isFinance;

// Cancelling a file, in any status (CANCEL_FILE); an ACTIVE one also needs
// the FILE_CLOSE grant, which the server checks.
export const canSeeCancelFile = (role: Role | undefined, status: string): boolean =>
  isFinance(role) && (status === 'DRAFT' || status === 'ACTIVE');

// Identity fields of a customer — type, full name, T.C. Kimlik No, passport,
// tax number (EDIT_CUSTOMER_IDENTITY). Contact details stay editable by the
// branch.
export const canEditCustomerIdentity = isFinance;

// Branch daily work (client 2026-10-29: Banko and Şube Müdürü — view, new
// customer, new file + first plan, notes / promises / tasks) and the
// GENERAL_MANAGER. Not Muhasebe: §34 gives it Tahsilat kontrolü, Kasa /
// banka işlemleri, Ekstre and Finansal raporlar only, so it reads these
// records but does not create or change them.
const BRANCH_WORK_ROLES: readonly Role[] = ['COLLECTION_AGENT', 'BRANCH_MANAGER', 'GENERAL_MANAGER'];
const isBranchWork = (role: Role | undefined): boolean => !!role && BRANCH_WORK_ROLES.includes(role);

// Yeni Müşteri (CREATE_CUSTOMER).
export const canCreateCustomer = isBranchWork;
// Yeni Alacak Dosyası and its first plan (CREATE_FILE, MANAGE_PLAN).
export const canCreateFile = isBranchWork;
// Görüşme Kaydet, Ödeme Sözü Ekle / Düzenle / İptal, Görev Ekle and
// managing tasks — cancel, reassign (ADD_INTERACTION).
export const canAddInteraction = isBranchWork;
// A customer's home branch and Sorumlu Personel (REASSIGN_CUSTOMER).
export const canReassignCustomer = isBranchWork;
// Başla / Tamamla on a task: anyone who manages tasks, or the task's own
// owner (WORK_OWN_TASK — Muhasebe may be assigned one).
export const canWorkTask = (user: Pick<AuthUser, 'id' | 'role'> | null | undefined, task: { ownerId: string }): boolean =>
  !!user && (isBranchWork(user.role) || (user.role === 'ACCOUNTING' && task.ownerId === user.id));

// §13.1 shared customer profile: granting / revoking another branch's
// access to a customer (MANAGE_CUSTOMER_BRANCH_ACCESS) — the owner only.
const CUSTOMER_BRANCH_ACCESS_ROLES: readonly Role[] = ['GENERAL_MANAGER'];
export const canManageCustomerBranchAccess = (role: Role | undefined): boolean => !!role && CUSTOMER_BRANCH_ACCESS_ROLES.includes(role);

// Vade değiştirme / borç azaltma / borç silme as change requests (client,
// 2026-11-01): grants decide, not hard-coded roles — rbac.ts REQUEST_* /
// APPROVE_*. Request grants: DUE_DATE_CHANGE / DEBT_REDUCE / DEBT_WRITE_OFF;
// approve grants: *_APPROVE. Both known from the session
// (AuthUser.permissions); SYSTEM_ADMIN never (no financial access). The
// server checks role eligibility, the grant and the file's branch again.
type SessionUser = Pick<AuthUser, 'role' | 'permissions'> | null | undefined;
type ChangeKind = 'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'DEBT_WRITE_OFF';
const holds = (user: SessionUser, permission: PermissionInput): boolean => !!user && user.role !== 'SYSTEM_ADMIN' && user.permissions.includes(permission);

const REQUEST_GRANT: Readonly<Record<ChangeKind, PermissionInput>> = {
  DUE_DATE_CHANGE: 'DUE_DATE_CHANGE',
  DEBT_REDUCTION: 'DEBT_REDUCE',
  DEBT_WRITE_OFF: 'DEBT_WRITE_OFF',
};
const APPROVE_GRANT: Readonly<Record<ChangeKind, PermissionInput>> = {
  DUE_DATE_CHANGE: 'DUE_DATE_CHANGE_APPROVE',
  DEBT_REDUCTION: 'DEBT_REDUCE_APPROVE',
  DEBT_WRITE_OFF: 'DEBT_WRITE_OFF_APPROVE',
};

export const canRequestChange = (user: SessionUser, kind: ChangeKind): boolean => holds(user, REQUEST_GRANT[kind]);
export const canApproveChange = (user: SessionUser, kind: ChangeKind): boolean => holds(user, APPROVE_GRANT[kind]);
// "Onay Bekleyenler" in the sidebar: holders of any approve grant.
export const canApproveAnyChange = (user: SessionUser): boolean => (Object.keys(APPROVE_GRANT) as ChangeKind[]).some((k) => canApproveChange(user, k));
