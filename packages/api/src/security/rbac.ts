import { PERMISSION_DEFAULT_ROLES } from '@alacak-takip/shared';
import { Permission, Role } from '@prisma/client';

// The exact operation matrix from ARCHITECTURE.md §13.2. "own"/"branch" scope
// rows (e.g. View file) are data-scope concerns enforced in the repository
// layer per §13.1 — scopeFilter(ctx) — not here; this module only encodes
// role eligibility and the specific Permission grant.
export type OperationRule = {
  roles: readonly Role[];
  permission?: Permission;
};

export const OPERATIONS = {
  VIEW_FILE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §13.2 has no explicit "View statement" row — same viewing tier as
  // View file, since a statement is just that file/customer's ledger.
  VIEW_STATEMENT: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // Registering a new customer (POST /customers). Client decision
  // 2026-10-29: "yeni müşteri" is the branch's daily work (Banko, Şube
  // Müdürü); §34 gives Muhasebe no customer creation — the GENERAL_MANAGER
  // keeps it. Checked at the route and again in customer.service.
  CREATE_CUSTOMER: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
  },
  // Moving a customer to another home branch or changing its Sorumlu
  // Personel (PATCH /customers/:id with a changed branchId / assignedUserId).
  // Branch work (client 2026-10-29); not in §34 for Muhasebe. Checked in
  // customer.service against the stored record, because the same PATCH also
  // carries contact and identity edits.
  REASSIGN_CUSTOMER: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
  },
  // Opening a receivable file and its FIRST plan: branch daily work (client
  // 2026-10-29: "yeni dosya + ilk plan"). §34 gives Muhasebe none of it.
  CREATE_FILE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
  },
  // A file's FIRST plan — preview/generation, draft edits and activation;
  // activation's real protection is the INV-1 math check in plan.service.ts.
  // Same tier as CREATE_FILE. A plan on a file that already had one is
  // REPLACE_PLAN; plan.service picks the one that applies.
  MANAGE_PLAN: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
  },
  // Client decision (2026-10-29): creating or activating a plan on a file
  // that already has (or had) an activated plan is a financial change —
  // ACCOUNTING / GENERAL_MANAGER only. Checked in plan.service.ts, because
  // "first plan or replacement" depends on the file's state, not the route.
  REPLACE_PLAN: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  POST_COLLECTION: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // Applying a customer's stored advance to a file (POST /advances/apply,
  // and the OFFSET remainder disposition when posting) moves money the
  // customer already paid between debts — a financial change, ACCOUNTING /
  // GENERAL_MANAGER only (client decision, 2026-10-29).
  APPLY_ADVANCE: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §13.2 "Add interaction / promise": görüşme, ödeme sözü (take, edit,
  // cancel) and manual tasks (create, reassign, cancel). §34 gives it to
  // Tahsilat Personeli ("Ödeme sözü alma"); client 2026-10-29 to Banko and
  // Şube Müdürü ("not / söz"). Not Muhasebe — it reads them (VIEW_FILE).
  ADD_INTERACTION: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
  },
  // Starting or completing a task one already owns (PATCH /tasks/:id with
  // status IN_PROGRESS / DONE, nothing else). Every business role, because
  // a task may be assigned to any of them; task.service refuses anything
  // beyond that for a caller without ADD_INTERACTION.
  WORK_OWN_TASK: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  REQUEST_RESTRUCTURE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
  },
  APPROVE_RESTRUCTURE: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.RESTRUCTURE_APPROVE,
  },
  // Cancelling or correcting a collection (client decision, 2026-10-29:
  // financial changes are ACCOUNTING / GENERAL_MANAGER only).
  CANCEL_COLLECTION: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.COLLECTION_CANCEL,
  },
  ISSUE_REFUND: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.REFUND_ISSUE,
  },
  // ── Change requests: vade değiştirme, borç azaltma, borç silme ──────────
  // Client decision (2026-11-01), superseding the 2026-10-29 rule for these
  // three: grants decide, not hard-coded roles. Any financial role may be
  // granted the right to REQUEST one (§34 Sistem Yöneticisi: "Yetki"; §25
  // "Tahsilat personeli yalnızca talep oluşturabilmelidir"); a request moves
  // no money. APPROVING follows §34: Şube Müdürü "Belirli vade
  // değişikliklerini onaylama" (own branch — §13.1 scope, checked on the
  // file), Genel Yönetici "Borç azaltma onayı". §34 names no approver for
  // borç silme; it is the extreme form of borç azaltma and follows the same
  // GM approval. Branch scope is enforced in changeRequest.service on the
  // file itself.
  REQUEST_DUE_DATE_CHANGE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.DUE_DATE_CHANGE,
  },
  REQUEST_DEBT_REDUCTION: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.DEBT_REDUCE,
  },
  REQUEST_DEBT_WRITE_OFF: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.DEBT_WRITE_OFF,
  },
  APPROVE_DUE_DATE_CHANGE: {
    roles: [Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
    permission: Permission.DUE_DATE_CHANGE_APPROVE,
  },
  APPROVE_DEBT_REDUCTION: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.DEBT_REDUCE_APPROVE,
  },
  APPROVE_DEBT_WRITE_OFF: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.DEBT_WRITE_OFF_APPROVE,
  },
  // Listing / reading change requests: the viewing tier; what is visible is
  // the caller's §13.1 file scope (changeRequest.service).
  VIEW_CHANGE_REQUESTS: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  TRANSFER_TO_LEGAL: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.LEGAL_TRANSFER,
  },
  // Cancelling a receivable file, in any status (client decision,
  // 2026-10-29): ACCOUNTING / GENERAL_MANAGER only — POST /files/:id/cancel.
  CANCEL_FILE: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // ...and an ACTIVE one additionally needs the FILE_CLOSE grant
  // (fileLifecycle.service.ts, since it depends on the file's status).
  CLOSE_FILE: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.FILE_CLOSE,
  },
  // Customer identity fields — type, full name, T.C. Kimlik No, passport,
  // tax number — change only by ACCOUNTING / GENERAL_MANAGER (client
  // decision, 2026-10-29). Branch staff may still correct contact details.
  // Checked in customer.service.ts against the stored values, so an edit
  // form that sends unchanged identity fields back is not refused.
  EDIT_CUSTOMER_IDENTITY: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  MANAGE_USERS: {
    roles: [Role.SYSTEM_ADMIN],
  },
  // §34 Sistem Yöneticisi: "Sistem ayarları" (Sistem Ayarları page,
  // GET/PUT /admin/settings). Every change is audited.
  MANAGE_SETTINGS: {
    roles: [Role.SYSTEM_ADMIN],
  },
  // §13.1 shared customer profile (client, 2026-10): granting another branch
  // access to an existing customer, and revoking it. The owner's override
  // of the single-branch rule; every grant states a reason and is audited
  // in its transaction. Not Muhasebe: neither §34 nor a client decision
  // gives it to them (they still read the grants — VIEW_FILE).
  MANAGE_CUSTOMER_BRANCH_ACCESS: {
    roles: [Role.GENERAL_MANAGER],
  },
  // §39 the header bell: one's own in-app notifications (read, mark read).
  // Every signed-in role has an inbox; the data scope is the caller's own
  // rows, enforced in staffNotification.service.
  VIEW_OWN_NOTIFICATIONS: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER, Role.SYSTEM_ADMIN],
  },
  // Remote logout: listing a user's sessions and terminating one or all of
  // them. The one slice of user management the clinic owner also holds, so
  // a lost phone or a dismissed employee can be cut off without waiting for
  // IT. It grants nothing and only takes access away, so no extra
  // permission: in an incident it must be fast. admin.service refuses a GENERAL_MANAGER
  // targeting a SYSTEM_ADMIN, so a hijacked owner account cannot lock out
  // the people who would respond.
  TERMINATE_SESSIONS: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  // The financial audit trail (§14): who posted, cancelled, corrected or
  // refunded what. Read-only. The owner needs it to supervise the money;
  // the administrator to investigate. Customer names are withheld from
  // SYSTEM_ADMIN in the service (§13.2: no access to customer data).
  VIEW_FINANCIAL_AUDIT: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  // Şube Yönetimi: list, create, rename and delete (empty) branches. The
  // owner runs the organisation; the administrator sets it up.
  MANAGE_BRANCHES: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  // The subset of user management that changes another user's access:
  // granting/revoking sensitive permissions, role/branch changes and
  // password resets. Kept as its own operation so it can be tightened
  // independently of MANAGE_USERS.
  MANAGE_USER_SECURITY: {
    roles: [Role.SYSTEM_ADMIN],
  },
  // §19 outbound webhooks. Listing and disabling: SYSTEM_ADMIN.
  MANAGE_WEBHOOKS: {
    roles: [Role.SYSTEM_ADMIN],
  },
  // Creating one: a subscription is a standing channel that sends collection
  // data to a URL outside the system. Kept separate from MANAGE_WEBHOOKS so
  // it can be tightened independently.
  CREATE_WEBHOOK: {
    roles: [Role.SYSTEM_ADMIN],
  },
  // §13.2 has no explicit dashboard/reports row. Treated as the same viewing
  // tier as View file / View statement — reports surface the same data
  // those already expose, just aggregated.
  VIEW_DASHBOARD: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  VIEW_REPORTS: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // Exporting is the same data as VIEW_REPORTS, just generated as a file —
  // gated at the same tier; §12.2/§16's 10-per-hour reportRateLimiter is the
  // actual throttle on abuse, not a narrower role set.
  EXPORT_REPORT: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §12.4 Adli Muhasebe: the forensic report on a reconciliation finding.
  // The owner, who sees every branch, so there is no data-scope question.
  // Not Muhasebe: §34's "Finansal raporlar" are the §29 reports, not the
  // forensic investigation of the system itself.
  VIEW_FORENSIC_REPORT: {
    roles: [Role.GENERAL_MANAGER],
  },
} as const satisfies Record<string, OperationRule>;

export type OperationKey = keyof typeof OPERATIONS;

export type RbacDecisionInput = {
  role: Role;
  hasPermission: boolean;
};

export type RbacDenialReason = 'ROLE_NOT_ELIGIBLE' | 'PERMISSION_MISSING';

export type RbacDecision = { allowed: true } | { allowed: false; reason: RbacDenialReason };

// Pure — no I/O — so the full §13.2 matrix is testable without a database
// or an Express request.
export const evaluateRbac = (operation: OperationKey, input: RbacDecisionInput): RbacDecision => {
  const rule: OperationRule = OPERATIONS[operation];

  if (!rule.roles.includes(input.role)) {
    return { allowed: false, reason: 'ROLE_NOT_ELIGIBLE' };
  }

  if (rule.permission && !input.hasPermission) {
    return { allowed: false, reason: 'PERMISSION_MISSING' };
  }

  return { allowed: true };
};

// §13: "Permission grants individual sensitive operations per user on top of
// the role" — a grant only means something for a role the matrix lets use it.
// Derived from OPERATIONS so it can never drift from the matrix itself.
export const rolesEligibleForPermission = (permission: Permission): readonly Role[] => {
  const roles = new Set<Role>();
  for (const rule of Object.values(OPERATIONS) as OperationRule[]) {
    if (rule.permission === permission) {
      for (const role of rule.roles) roles.add(role);
    }
  }
  return [...roles];
};

// The other direction: every special permission the matrix lets this role
// use (what an admin MAY grant it).
export const permissionsEligibleForRole = (role: Role): Permission[] =>
  (Object.values(Permission) as Permission[]).filter((permission) => rolesEligibleForPermission(permission).includes(role));

// What a role holds BY DEFAULT — a subset of what it is eligible for:
// granted by "Bu rolün tüm özel yetkilerini ver", counted by "Eksik yetki"
// (admin.service grantRoleDefaults / missingPermissions). The table lives in
// @alacak-takip/shared (PERMISSION_DEFAULT_ROLES) so the admin screen shows
// the same thing; rbac.test.ts checks it never exceeds eligibility.
export const defaultPermissionsForRole = (role: Role): Permission[] =>
  (Object.values(Permission) as Permission[]).filter(
    (permission) => PERMISSION_DEFAULT_ROLES[permission].includes(role) && rolesEligibleForPermission(permission).includes(role),
  );

// The change-request operations, per kind.
export const REQUEST_OPERATION: Readonly<Record<'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'DEBT_WRITE_OFF', OperationKey>> = {
  DUE_DATE_CHANGE: 'REQUEST_DUE_DATE_CHANGE',
  DEBT_REDUCTION: 'REQUEST_DEBT_REDUCTION',
  DEBT_WRITE_OFF: 'REQUEST_DEBT_WRITE_OFF',
};
export const APPROVE_OPERATION: Readonly<Record<'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'DEBT_WRITE_OFF', OperationKey>> = {
  DUE_DATE_CHANGE: 'APPROVE_DUE_DATE_CHANGE',
  DEBT_REDUCTION: 'APPROVE_DEBT_REDUCTION',
  DEBT_WRITE_OFF: 'APPROVE_DEBT_WRITE_OFF',
};
