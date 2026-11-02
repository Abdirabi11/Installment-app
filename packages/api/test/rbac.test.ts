import {
  defaultPermissionsForRole as sharedDefaultPermissionsForRole,
  PERMISSION_DEFAULT_ROLES,
  PERMISSION_ELIGIBLE_ROLES,
  permissionsEligibleForRole as sharedPermissionsForRole,
} from '@alacak-takip/shared';
import { Permission, Role } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  APPROVE_OPERATION,
  defaultPermissionsForRole,
  evaluateRbac,
  OPERATIONS,
  permissionsEligibleForRole,
  REQUEST_OPERATION,
  rolesEligibleForPermission,
  type OperationKey,
} from '../src/security/rbac.js';

const ALL_ROLES = Object.values(Role);

const allow = (operation: OperationKey, role: Role, opts: { hasPermission?: boolean } = {}) =>
  evaluateRbac(operation, { role, hasPermission: opts.hasPermission ?? true });

describe('§13.2 operation matrix — baseline (no permission)', () => {
  const cases: Array<[OperationKey, readonly Role[]]> = [
    ['VIEW_FILE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['VIEW_STATEMENT', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    // Branch daily work (client 2026-10-29) — not Muhasebe (§34, 2026-11-02).
    ['CREATE_CUSTOMER', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['REASSIGN_CUSTOMER', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['CREATE_FILE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['MANAGE_PLAN', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['POST_COLLECTION', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['APPLY_ADVANCE', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['REPLACE_PLAN', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['CANCEL_FILE', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['EDIT_CUSTOMER_IDENTITY', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['ADD_INTERACTION', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['WORK_OWN_TASK', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['REQUEST_RESTRUCTURE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['MANAGE_USERS', [Role.SYSTEM_ADMIN]],
    ['TERMINATE_SESSIONS', [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER]],
    ['VIEW_FINANCIAL_AUDIT', [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER]],
    ['MANAGE_BRANCHES', [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER]],
    ['MANAGE_CUSTOMER_BRANCH_ACCESS', [Role.GENERAL_MANAGER]],
    ['VIEW_FORENSIC_REPORT', [Role.GENERAL_MANAGER]],
    ['VIEW_CHANGE_REQUESTS', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['MANAGE_SETTINGS', [Role.SYSTEM_ADMIN]],
  ];

  it.each(cases)('%s is allowed for exactly the eligible roles', (operation, eligibleRoles) => {
    for (const role of ALL_ROLES) {
      const decision = evaluateRbac(operation, { role, hasPermission: true });
      if (eligibleRoles.includes(role)) {
        expect(decision).toEqual({ allowed: true });
      } else {
        expect(decision).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
      }
    }
  });
});

describe('§13.2 — PERM operations', () => {
  const cases: Array<[OperationKey, readonly Role[]]> = [
    ['CLOSE_FILE', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['APPROVE_RESTRUCTURE', [Role.GENERAL_MANAGER]],
    ['CANCEL_COLLECTION', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['ISSUE_REFUND', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['TRANSFER_TO_LEGAL', [Role.GENERAL_MANAGER]],
    // Change requests (client, 2026-11-01): grants decide who may REQUEST;
    // APPROVING follows §34.
    ['REQUEST_DUE_DATE_CHANGE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['REQUEST_DEBT_REDUCTION', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['REQUEST_DEBT_WRITE_OFF', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['APPROVE_DUE_DATE_CHANGE', [Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['APPROVE_DEBT_REDUCTION', [Role.GENERAL_MANAGER]],
    ['APPROVE_DEBT_WRITE_OFF', [Role.GENERAL_MANAGER]],
  ];

  it.each(cases)('%s requires the eligible role AND the permission grant', (operation, eligibleRoles) => {
    for (const role of eligibleRoles) {
      expect(evaluateRbac(operation, { role, hasPermission: true })).toEqual({ allowed: true });
      expect(evaluateRbac(operation, { role, hasPermission: false })).toEqual({
        allowed: false,
        reason: 'PERMISSION_MISSING',
      });
    }
    // SYSTEM_ADMIN is outside every one of them, grant or not.
    expect(evaluateRbac(operation, { role: Role.SYSTEM_ADMIN, hasPermission: true })).toEqual({
      allowed: false,
      reason: 'ROLE_NOT_ELIGIBLE',
    });
  });

  it.each(cases)('%s denies an ineligible role even with the permission', (operation, eligibleRoles) => {
    const ineligible = ALL_ROLES.filter((role) => !eligibleRoles.includes(role));
    for (const role of ineligible) {
      expect(allow(operation, role)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
  });
});

// Client decision, 2026-10-29: branch staff (COLLECTION_AGENT, BRANCH_MANAGER)
// do the day-to-day work in their branch; every financial change is
// ACCOUNTING's or the GENERAL_MANAGER's. A grant a branch manager still holds
// from before the decision must change nothing — role eligibility is checked
// before the grant.
describe('client decision 2026-10-29 — branch staff vs. financial changes', () => {
  const BRANCH_STAFF = [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER];
  const FINANCE = [Role.ACCOUNTING, Role.GENERAL_MANAGER];

  it.each<OperationKey>(['VIEW_FILE', 'VIEW_STATEMENT', 'POST_COLLECTION', 'VIEW_DASHBOARD', 'VIEW_REPORTS', 'EXPORT_REPORT'])(
    '%s stays open to branch staff and finance',
    (operation) => {
      for (const role of [...BRANCH_STAFF, ...FINANCE]) {
        expect(allow(operation, role), role).toEqual({ allowed: true });
      }
    },
  );

  // Branch daily work: still open to branch staff and the GENERAL_MANAGER;
  // no longer Muhasebe's (§34, client 2026-11-02).
  it.each<OperationKey>(['CREATE_CUSTOMER', 'REASSIGN_CUSTOMER', 'CREATE_FILE', 'MANAGE_PLAN', 'ADD_INTERACTION'])(
    '%s stays open to branch staff and the GENERAL_MANAGER',
    (operation) => {
      for (const role of [...BRANCH_STAFF, Role.GENERAL_MANAGER]) {
        expect(allow(operation, role), role).toEqual({ allowed: true });
      }
      expect(allow(operation, Role.ACCOUNTING)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    },
  );

  it.each<OperationKey>([
    'CANCEL_COLLECTION',
    'ISSUE_REFUND',
    'APPLY_ADVANCE',
    'CANCEL_FILE',
    'CLOSE_FILE',
    'REPLACE_PLAN',
    'EDIT_CUSTOMER_IDENTITY',
  ])('%s: branch staff refused on role even holding the grant; ACCOUNTING and GENERAL_MANAGER allowed', (operation) => {
    for (const role of BRANCH_STAFF) {
      expect(allow(operation, role, { hasPermission: true }), role).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
    for (const role of FINANCE) {
      expect(allow(operation, role, { hasPermission: true }), role).toEqual({ allowed: true });
    }
  });

  it('restructure rules are unchanged: requested by agents, branch managers and the GM; approved by the GM with the grant', () => {
    expect(ALL_ROLES.filter((r) => allow('REQUEST_RESTRUCTURE', r).allowed).sort()).toEqual(
      [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER].sort(),
    );
    expect(ALL_ROLES.filter((r) => allow('APPROVE_RESTRUCTURE', r).allowed)).toEqual([Role.GENERAL_MANAGER]);
    expect(allow('APPROVE_RESTRUCTURE', Role.GENERAL_MANAGER, { hasPermission: false })).toEqual({ allowed: false, reason: 'PERMISSION_MISSING' });
  });

  // Superseded for change requests by the client decision of 2026-11-01:
  // requesting a vade değiştirme / borç azaltma / borç silme is granted per
  // user (a request moves no money), and a branch manager approves vade
  // changes of its branch. Every other special permission stays out of
  // branch staff's reach.
  it('branch staff may only be granted the change-request rights', () => {
    const allowed: Record<Role, Permission[]> = {
      COLLECTION_AGENT: [Permission.DUE_DATE_CHANGE, Permission.DEBT_REDUCE, Permission.DEBT_WRITE_OFF],
      BRANCH_MANAGER: [Permission.DUE_DATE_CHANGE, Permission.DEBT_REDUCE, Permission.DEBT_WRITE_OFF, Permission.DUE_DATE_CHANGE_APPROVE],
      ACCOUNTING: [],
      GENERAL_MANAGER: [],
      SYSTEM_ADMIN: [],
    };
    for (const role of BRANCH_STAFF) {
      expect(permissionsEligibleForRole(role).sort(), role).toEqual([...allowed[role]].sort());
    }
  });
});

describe('client decision 2026-11-01 — change requests', () => {
  const kinds = ['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF'] as const;

  it('every financial role may be granted the right to REQUEST each kind; SYSTEM_ADMIN never', () => {
    for (const kind of kinds) {
      for (const role of [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]) {
        expect(allow(REQUEST_OPERATION[kind], role), `${kind} ${role}`).toEqual({ allowed: true });
        expect(allow(REQUEST_OPERATION[kind], role, { hasPermission: false }), `${kind} ${role}`).toEqual({ allowed: false, reason: 'PERMISSION_MISSING' });
      }
      expect(allow(REQUEST_OPERATION[kind], Role.SYSTEM_ADMIN)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
  });

  it('§34: a branch manager approves vade changes only; the GM approves all three; accounting and agents approve nothing', () => {
    const approvers = (kind: (typeof kinds)[number]) => ALL_ROLES.filter((r) => allow(APPROVE_OPERATION[kind], r).allowed).sort();
    expect(approvers('DUE_DATE_CHANGE')).toEqual([Role.BRANCH_MANAGER, Role.GENERAL_MANAGER].sort());
    expect(approvers('DEBT_REDUCTION')).toEqual([Role.GENERAL_MANAGER]);
    expect(approvers('DEBT_WRITE_OFF')).toEqual([Role.GENERAL_MANAGER]);
  });

  it('default grants: accounting requests all three; the GM requests and approves all three; a branch manager approves vade; an agent holds none', () => {
    const changePerms: Permission[] = [
      Permission.DUE_DATE_CHANGE,
      Permission.DEBT_REDUCE,
      Permission.DEBT_WRITE_OFF,
      Permission.DUE_DATE_CHANGE_APPROVE,
      Permission.DEBT_REDUCE_APPROVE,
      Permission.DEBT_WRITE_OFF_APPROVE,
    ];
    const defaultsOf = (role: Role) => defaultPermissionsForRole(role).filter((p) => changePerms.includes(p)).sort();
    expect(defaultsOf(Role.ACCOUNTING)).toEqual([Permission.DUE_DATE_CHANGE, Permission.DEBT_REDUCE, Permission.DEBT_WRITE_OFF].sort());
    expect(defaultsOf(Role.GENERAL_MANAGER)).toEqual([...changePerms].sort());
    expect(defaultsOf(Role.BRANCH_MANAGER)).toEqual([Permission.DUE_DATE_CHANGE_APPROVE]);
    expect(defaultsOf(Role.COLLECTION_AGENT)).toEqual([]);
  });
});

describe('SYSTEM_ADMIN separation of duties', () => {
  it('is denied on every financial operation regardless of permission', () => {
    const financialOps: OperationKey[] = [
      'VIEW_FILE',
      'VIEW_STATEMENT',
      'CREATE_FILE',
      'MANAGE_PLAN',
      'POST_COLLECTION',
      'APPLY_ADVANCE',
      'CANCEL_COLLECTION',
      'ISSUE_REFUND',
      'REQUEST_DEBT_REDUCTION',
      'REQUEST_DEBT_WRITE_OFF',
      'REQUEST_DUE_DATE_CHANGE',
      'APPROVE_DEBT_REDUCTION',
      'APPROVE_DEBT_WRITE_OFF',
      'APPROVE_DUE_DATE_CHANGE',
      'VIEW_CHANGE_REQUESTS',
      'TRANSFER_TO_LEGAL',
      'CLOSE_FILE',
      'CANCEL_FILE',
      'REPLACE_PLAN',
      'EDIT_CUSTOMER_IDENTITY',
    ];
    for (const operation of financialOps) {
      expect(allow(operation, Role.SYSTEM_ADMIN)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
  });
});

describe('user management', () => {
  it.each<OperationKey>(['MANAGE_USERS', 'MANAGE_USER_SECURITY', 'MANAGE_WEBHOOKS', 'CREATE_WEBHOOK'])('%s: SYSTEM_ADMIN only', (operation) => {
    for (const role of ALL_ROLES) {
      expect(allow(operation, role).allowed).toBe(role === Role.SYSTEM_ADMIN);
    }
  });

  it('rolesEligibleForPermission follows the matrix, and never includes SYSTEM_ADMIN', () => {
    expect([...rolesEligibleForPermission(Permission.DEBT_WRITE_OFF)].sort()).toEqual(
      [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER].sort(),
    );
    expect([...rolesEligibleForPermission(Permission.COLLECTION_CANCEL)].sort()).toEqual([Role.ACCOUNTING, Role.GENERAL_MANAGER].sort());
    expect([...rolesEligibleForPermission(Permission.LEGAL_TRANSFER)]).toEqual([Role.GENERAL_MANAGER]);
    expect([...rolesEligibleForPermission(Permission.DEBT_WRITE_OFF_APPROVE)]).toEqual([Role.GENERAL_MANAGER]);
    for (const permission of Object.values(Permission)) {
      expect(rolesEligibleForPermission(permission)).not.toContain(Role.SYSTEM_ADMIN);
    }
  });

  // The admin screen's copy (packages/shared) must say exactly what the API
  // enforces — for every permission, including any added later.
  it('PERMISSION_ELIGIBLE_ROLES in @alacak-takip/shared matches rolesEligibleForPermission', () => {
    expect(Object.keys(PERMISSION_ELIGIBLE_ROLES).sort()).toEqual(Object.values(Permission).sort());
    for (const permission of Object.values(Permission)) {
      expect([...PERMISSION_ELIGIBLE_ROLES[permission]].sort(), permission).toEqual([...rolesEligibleForPermission(permission)].sort());
    }
  });

  // What "Bu rolün tüm özel yetkilerini ver" and "Eksik yetki" are measured
  // against: a role's DEFAULT permissions (client decisions 2026-10 and
  // 2026-11-01) — a subset of what it may be granted, the same answer
  // client- and server-side.
  it('defaultPermissionsForRole: accounting its six, the GM all, a branch manager vade approval, others none; shared copy agrees', () => {
    expect(defaultPermissionsForRole(Role.ACCOUNTING).sort()).toEqual(
      [Permission.DEBT_REDUCE, Permission.DEBT_WRITE_OFF, Permission.COLLECTION_CANCEL, Permission.REFUND_ISSUE, Permission.DUE_DATE_CHANGE, Permission.FILE_CLOSE].sort(),
    );
    expect(defaultPermissionsForRole(Role.GENERAL_MANAGER).sort()).toEqual(Object.values(Permission).sort());
    expect(defaultPermissionsForRole(Role.BRANCH_MANAGER)).toEqual([Permission.DUE_DATE_CHANGE_APPROVE]);
    for (const role of [Role.COLLECTION_AGENT, Role.SYSTEM_ADMIN]) {
      expect(defaultPermissionsForRole(role), role).toEqual([]);
    }
    for (const role of ALL_ROLES) {
      expect([...sharedDefaultPermissionsForRole(role)].sort(), role).toEqual([...defaultPermissionsForRole(role)].sort());
      expect([...sharedPermissionsForRole(role)].sort(), role).toEqual([...permissionsEligibleForRole(role)].sort());
      // A default is always grantable.
      for (const permission of defaultPermissionsForRole(role)) expect(permissionsEligibleForRole(role)).toContain(permission);
    }
  });

  it('PERMISSION_DEFAULT_ROLES never exceeds PERMISSION_ELIGIBLE_ROLES', () => {
    for (const permission of Object.values(Permission)) {
      for (const role of PERMISSION_DEFAULT_ROLES[permission]) expect(PERMISSION_ELIGIBLE_ROLES[permission], `${permission} ${role}`).toContain(role);
    }
  });
});

// ══════════ Muhasebe (ACCOUNTING) — exactly §34 plus explicit client decisions ══════════
// §34: Tahsilat kontrolü, Kasa / banka işlemleri, Ekstre, Finansal raporlar.
// Client 2026-10-29: the financial changes (each still behind its §35 grant).
// Client 2026-11-01: change requests by grant. Everything else is gone.
describe('Muhasebe authority (§34, client 2026-10-29 / 2026-11-01 / 2026-11-02)', () => {
  const KEEP: Array<[OperationKey, string]> = [
    ['VIEW_FILE', '§34 Tahsilat kontrolü (read)'],
    ['VIEW_CHANGE_REQUESTS', '§34 Tahsilat kontrolü (read)'],
    ['VIEW_STATEMENT', '§34 Ekstre'],
    ['VIEW_DASHBOARD', '§34 Finansal raporlar'],
    ['VIEW_REPORTS', '§34 Finansal raporlar'],
    ['EXPORT_REPORT', '§34 Finansal raporlar / Ekstre export'],
    ['POST_COLLECTION', '§34 Kasa / banka işlemleri'],
    ['CANCEL_COLLECTION', 'client 2026-10-29 (+COLLECTION_CANCEL)'],
    ['ISSUE_REFUND', 'client 2026-10-29 (+REFUND_ISSUE)'],
    ['CLOSE_FILE', 'client 2026-10-29 (+FILE_CLOSE)'],
    ['CANCEL_FILE', 'client 2026-10-29'],
    ['REPLACE_PLAN', 'client 2026-10-29'],
    ['APPLY_ADVANCE', 'client 2026-10-29'],
    ['EDIT_CUSTOMER_IDENTITY', 'client 2026-10-29'],
    ['REQUEST_DUE_DATE_CHANGE', 'client 2026-11-01 (+DUE_DATE_CHANGE)'],
    ['REQUEST_DEBT_REDUCTION', 'client 2026-11-01 (+DEBT_REDUCE)'],
    ['REQUEST_DEBT_WRITE_OFF', 'client 2026-11-01 (+DEBT_WRITE_OFF)'],
    ['WORK_OWN_TASK', 'a task assigned to them (start / complete)'],
    ['VIEW_OWN_NOTIFICATIONS', '§39 own inbox'],
  ];
  it.each(KEEP)('keeps %s (%s)', (operation) => {
    expect(allow(operation, Role.ACCOUNTING)).toEqual({ allowed: true });
  });

  it('holds nothing else — every other operation is ROLE_NOT_ELIGIBLE', () => {
    const kept = new Set<string>(KEEP.map(([op]) => op));
    for (const operation of Object.keys(OPERATIONS) as OperationKey[]) {
      if (kept.has(operation)) continue;
      expect(allow(operation, Role.ACCOUNTING), operation).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
  });

  it('still cannot approve borç azaltma / borç silme / vade, nor request a restructuring', () => {
    for (const op of ['APPROVE_DEBT_REDUCTION', 'APPROVE_DEBT_WRITE_OFF', 'APPROVE_DUE_DATE_CHANGE', 'APPROVE_RESTRUCTURE', 'REQUEST_RESTRUCTURE'] as const) {
      expect(allow(op, Role.ACCOUNTING)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
  });

  it('the GENERAL_MANAGER keeps every operation Muhasebe lost', () => {
    for (const op of ['CREATE_CUSTOMER', 'REASSIGN_CUSTOMER', 'CREATE_FILE', 'MANAGE_PLAN', 'ADD_INTERACTION', 'VIEW_FORENSIC_REPORT', 'MANAGE_CUSTOMER_BRANCH_ACCESS'] as const) {
      expect(allow(op, Role.GENERAL_MANAGER)).toEqual({ allowed: true });
    }
  });
});
