import { PERMISSION_ELIGIBLE_ROLES } from '@alacak-takip/shared';
import { Permission, Role } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { evaluateRbac, rolesEligibleForPermission, STEP_UP_WINDOW_MS, type OperationKey } from '../src/security/rbac.js';

const NOW = new Date('2026-09-17T12:00:00Z');
const FRESH_STEP_UP = new Date(NOW.getTime() - 60_000); // 1 min ago
const STALE_STEP_UP = new Date(NOW.getTime() - (STEP_UP_WINDOW_MS + 60_000)); // 6 min ago

const ALL_ROLES = Object.values(Role);

const allow = (operation: OperationKey, role: Role, opts: { hasPermission?: boolean; stepUpAt?: Date | null } = {}) =>
  evaluateRbac(
    operation,
    {
      role,
      hasPermission: opts.hasPermission ?? true,
      stepUpAt: 'stepUpAt' in opts ? (opts.stepUpAt ?? null) : FRESH_STEP_UP,
    },
    NOW,
  );

describe('§13.2 operation matrix — baseline (no permission, no step-up)', () => {
  const cases: Array<[OperationKey, readonly Role[]]> = [
    ['VIEW_FILE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['VIEW_STATEMENT', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['CREATE_FILE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['MANAGE_PLAN', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['POST_COLLECTION', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['APPLY_ADVANCE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['ADD_INTERACTION', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['REQUEST_RESTRUCTURE', [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['MANAGE_USERS', [Role.SYSTEM_ADMIN]],
    ['TERMINATE_SESSIONS', [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER]],
    ['VIEW_FINANCIAL_AUDIT', [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER]],
    ['MANAGE_BRANCHES', [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER]],
    ['MANAGE_CUSTOMER_BRANCH_ACCESS', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['VIEW_FORENSIC_REPORT', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
  ];

  it.each(cases)('%s is allowed for exactly the eligible roles', (operation, eligibleRoles) => {
    for (const role of ALL_ROLES) {
      const decision = evaluateRbac(operation, { role, hasPermission: true, stepUpAt: null }, NOW);
      if (eligibleRoles.includes(role)) {
        expect(decision).toEqual({ allowed: true });
      } else {
        expect(decision).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
      }
    }
  });
});

describe('§13.2 — PERM operations (no step-up required)', () => {
  const cases: Array<[OperationKey, readonly Role[]]> = [
    ['CHANGE_DUE_DATE', [Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
    ['CLOSE_FILE', [Role.BRANCH_MANAGER, Role.GENERAL_MANAGER]],
  ];

  it.each(cases)('%s requires the eligible role AND the permission grant', (operation, eligibleRoles) => {
    for (const role of eligibleRoles) {
      expect(evaluateRbac(operation, { role, hasPermission: true, stepUpAt: null }, NOW)).toEqual({ allowed: true });
      expect(evaluateRbac(operation, { role, hasPermission: false, stepUpAt: null }, NOW)).toEqual({
        allowed: false,
        reason: 'PERMISSION_MISSING',
      });
    }
    // A role outside the matrix is denied on role eligibility even with the permission granted.
    expect(evaluateRbac(operation, { role: Role.COLLECTION_AGENT, hasPermission: true, stepUpAt: null }, NOW)).toEqual({
      allowed: false,
      reason: 'ROLE_NOT_ELIGIBLE',
    });
  });

  it('does not require step-up even when stepUpAt is null', () => {
    expect(evaluateRbac('CLOSE_FILE', { role: Role.GENERAL_MANAGER, hasPermission: true, stepUpAt: null }, NOW)).toEqual({
      allowed: true,
    });
  });
});

describe('§13.2 — PERM+2FA operations', () => {
  const cases: Array<[OperationKey, readonly Role[]]> = [
    ['APPROVE_RESTRUCTURE', [Role.GENERAL_MANAGER]],
    ['CANCEL_COLLECTION', [Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['ISSUE_REFUND', [Role.ACCOUNTING, Role.GENERAL_MANAGER]],
    ['REDUCE_DEBT', [Role.GENERAL_MANAGER]],
    ['WRITE_OFF_DEBT', [Role.GENERAL_MANAGER]],
    ['TRANSFER_TO_LEGAL', [Role.GENERAL_MANAGER]],
  ];

  it.each(cases)('%s allows an eligible role only with permission AND fresh step-up', (operation, eligibleRoles) => {
    for (const role of eligibleRoles) {
      expect(allow(operation, role)).toEqual({ allowed: true });
      expect(allow(operation, role, { hasPermission: false })).toEqual({
        allowed: false,
        reason: 'PERMISSION_MISSING',
      });
      expect(allow(operation, role, { stepUpAt: null })).toEqual({
        allowed: false,
        reason: 'STEP_UP_REQUIRED',
      });
      expect(allow(operation, role, { stepUpAt: STALE_STEP_UP })).toEqual({
        allowed: false,
        reason: 'STEP_UP_REQUIRED',
      });
    }
  });

  it.each(cases)('%s denies an ineligible role even with permission and fresh step-up', (operation, eligibleRoles) => {
    const ineligible = ALL_ROLES.filter((role) => !eligibleRoles.includes(role));
    for (const role of ineligible) {
      expect(allow(operation, role)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
  });

  it('a step-up exactly at the 5 minute boundary is still valid', () => {
    const boundary = new Date(NOW.getTime() - STEP_UP_WINDOW_MS);
    expect(allow('CANCEL_COLLECTION', Role.ACCOUNTING, { stepUpAt: boundary })).toEqual({ allowed: true });
  });

  it('a step-up one millisecond past the 5 minute boundary is stale', () => {
    const pastBoundary = new Date(NOW.getTime() - STEP_UP_WINDOW_MS - 1);
    expect(allow('CANCEL_COLLECTION', Role.ACCOUNTING, { stepUpAt: pastBoundary })).toEqual({
      allowed: false,
      reason: 'STEP_UP_REQUIRED',
    });
  });
});

describe('SYSTEM_ADMIN separation of duties', () => {
  it('is denied on every financial operation regardless of permission/step-up', () => {
    const financialOps: OperationKey[] = [
      'VIEW_FILE',
      'VIEW_STATEMENT',
      'CREATE_FILE',
      'MANAGE_PLAN',
      'POST_COLLECTION',
      'APPLY_ADVANCE',
      'CANCEL_COLLECTION',
      'ISSUE_REFUND',
      'REDUCE_DEBT',
      'WRITE_OFF_DEBT',
      'TRANSFER_TO_LEGAL',
      'CHANGE_DUE_DATE',
      'CLOSE_FILE',
    ];
    for (const operation of financialOps) {
      expect(allow(operation, Role.SYSTEM_ADMIN)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
  });
});

describe('user management', () => {
  it('MANAGE_USERS: SYSTEM_ADMIN only, no step-up', () => {
    for (const role of ALL_ROLES) {
      expect(allow('MANAGE_USERS', role, { stepUpAt: null }).allowed).toBe(role === Role.SYSTEM_ADMIN);
    }
  });

  it('MANAGE_USER_SECURITY: SYSTEM_ADMIN only, and only with a fresh step-up', () => {
    for (const role of ALL_ROLES.filter((r) => r !== Role.SYSTEM_ADMIN)) {
      expect(allow('MANAGE_USER_SECURITY', role)).toEqual({ allowed: false, reason: 'ROLE_NOT_ELIGIBLE' });
    }
    expect(allow('MANAGE_USER_SECURITY', Role.SYSTEM_ADMIN).allowed).toBe(true);
    expect(allow('MANAGE_USER_SECURITY', Role.SYSTEM_ADMIN, { stepUpAt: null })).toEqual({ allowed: false, reason: 'STEP_UP_REQUIRED' });
    expect(allow('MANAGE_USER_SECURITY', Role.SYSTEM_ADMIN, { stepUpAt: STALE_STEP_UP })).toEqual({
      allowed: false,
      reason: 'STEP_UP_REQUIRED',
    });
  });

  it('rolesEligibleForPermission follows the matrix, and never includes SYSTEM_ADMIN', () => {
    expect([...rolesEligibleForPermission(Permission.DEBT_WRITE_OFF)]).toEqual([Role.GENERAL_MANAGER]);
    expect([...rolesEligibleForPermission(Permission.COLLECTION_CANCEL)].sort()).toEqual(
      [Role.ACCOUNTING, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER].sort(),
    );
    for (const permission of Object.values(Permission)) {
      expect(rolesEligibleForPermission(permission)).not.toContain(Role.SYSTEM_ADMIN);
      expect(rolesEligibleForPermission(permission)).not.toContain(Role.COLLECTION_AGENT);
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
});
