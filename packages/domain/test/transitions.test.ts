import { describe, expect, it } from 'vitest';

import {
  checkTransition,
  fileTransitions,
  planTransitions,
  type FileCtx,
  type PlanCtx,
} from '../src/state/transitions.js';

const fileCtx = (overrides: Partial<FileCtx> = {}): FileCtx => ({
  hasActivePlan: false,
  balance: 0n,
  collectionsPostedCount: 0,
  newDebtAdded: false,
  ...overrides,
});

const planCtx = (overrides: Partial<PlanCtx> = {}): PlanCtx => ({
  inv1Satisfied: false,
  balanceIsZero: false,
  restructureApproved: false,
  ...overrides,
});

describe('FileStatus transitions', () => {
  it('DRAFT → ACTIVE requires hasActivePlan', () => {
    expect(checkTransition(fileTransitions, 'DRAFT', 'ACTIVE', fileCtx({ hasActivePlan: false }), false)).toEqual({
      allowed: false,
      reason: 'GUARD_FAILED',
      guardError: { code: 'NO_ACTIVE_PLAN', message: expect.any(String) },
    });
    expect(checkTransition(fileTransitions, 'DRAFT', 'ACTIVE', fileCtx({ hasActivePlan: true }), false)).toEqual({
      allowed: true,
    });
  });

  it('DRAFT → CANCELLED has no guard or permission', () => {
    expect(checkTransition(fileTransitions, 'DRAFT', 'CANCELLED', fileCtx(), false)).toEqual({ allowed: true });
  });

  it('ACTIVE → COMPLETED requires a zero balance', () => {
    expect(checkTransition(fileTransitions, 'ACTIVE', 'COMPLETED', fileCtx({ balance: 100n }), false)).toEqual({
      allowed: false,
      reason: 'GUARD_FAILED',
      guardError: { code: 'BALANCE_NOT_ZERO', message: expect.any(String) },
    });
    expect(checkTransition(fileTransitions, 'ACTIVE', 'COMPLETED', fileCtx({ balance: 0n }), false)).toEqual({
      allowed: true,
    });
  });

  it('ACTIVE → WRITTEN_OFF requires the DEBT_WRITE_OFF permission, no guard', () => {
    expect(checkTransition(fileTransitions, 'ACTIVE', 'WRITTEN_OFF', fileCtx(), false)).toEqual({
      allowed: false,
      reason: 'PERMISSION_REQUIRED',
    });
    expect(checkTransition(fileTransitions, 'ACTIVE', 'WRITTEN_OFF', fileCtx(), true)).toEqual({ allowed: true });
  });

  it('ACTIVE → CANCELLED requires FILE_CLOSE permission AND no collections posted', () => {
    expect(
      checkTransition(fileTransitions, 'ACTIVE', 'CANCELLED', fileCtx({ collectionsPostedCount: 0 }), false),
    ).toEqual({ allowed: false, reason: 'PERMISSION_REQUIRED' });
    expect(
      checkTransition(fileTransitions, 'ACTIVE', 'CANCELLED', fileCtx({ collectionsPostedCount: 1 }), true),
    ).toEqual({
      allowed: false,
      reason: 'GUARD_FAILED',
      guardError: { code: 'COLLECTIONS_POSTED', message: expect.any(String) },
    });
    expect(
      checkTransition(fileTransitions, 'ACTIVE', 'CANCELLED', fileCtx({ collectionsPostedCount: 0 }), true),
    ).toEqual({ allowed: true });
  });

  it('COMPLETED → ACTIVE requires newDebtAdded', () => {
    expect(checkTransition(fileTransitions, 'COMPLETED', 'ACTIVE', fileCtx({ newDebtAdded: false }), false)).toEqual({
      allowed: false,
      reason: 'GUARD_FAILED',
      guardError: { code: 'NO_NEW_DEBT', message: expect.any(String) },
    });
    expect(checkTransition(fileTransitions, 'COMPLETED', 'ACTIVE', fileCtx({ newDebtAdded: true }), false)).toEqual({
      allowed: true,
    });
  });

  it('WRITTEN_OFF → ACTIVE requires the DEBT_WRITE_OFF permission', () => {
    expect(checkTransition(fileTransitions, 'WRITTEN_OFF', 'ACTIVE', fileCtx(), false)).toEqual({
      allowed: false,
      reason: 'PERMISSION_REQUIRED',
    });
    expect(checkTransition(fileTransitions, 'WRITTEN_OFF', 'ACTIVE', fileCtx(), true)).toEqual({ allowed: true });
  });

  it('rejects any transition not in the table', () => {
    expect(checkTransition(fileTransitions, 'CANCELLED', 'ACTIVE', fileCtx(), true)).toEqual({
      allowed: false,
      reason: 'NO_SUCH_TRANSITION',
    });
    expect(checkTransition(fileTransitions, 'DRAFT', 'WRITTEN_OFF', fileCtx(), true)).toEqual({
      allowed: false,
      reason: 'NO_SUCH_TRANSITION',
    });
  });
});

describe('PlanStatus transitions', () => {
  it('DRAFT → ACTIVE is the INV-1 gate', () => {
    expect(checkTransition(planTransitions, 'DRAFT', 'ACTIVE', planCtx({ inv1Satisfied: false }), false)).toEqual({
      allowed: false,
      reason: 'GUARD_FAILED',
      guardError: { code: 'INV1_VIOLATED', message: expect.any(String) },
    });
    expect(checkTransition(planTransitions, 'DRAFT', 'ACTIVE', planCtx({ inv1Satisfied: true }), false)).toEqual({
      allowed: true,
    });
  });

  it('ACTIVE → COMPLETED requires a zero balance', () => {
    expect(
      checkTransition(planTransitions, 'ACTIVE', 'COMPLETED', planCtx({ balanceIsZero: false }), false),
    ).toEqual({
      allowed: false,
      reason: 'GUARD_FAILED',
      guardError: { code: 'BALANCE_NOT_ZERO', message: expect.any(String) },
    });
    expect(checkTransition(planTransitions, 'ACTIVE', 'COMPLETED', planCtx({ balanceIsZero: true }), false)).toEqual({
      allowed: true,
    });
  });

  it('ACTIVE → SUPERSEDED requires an approved restructuring', () => {
    expect(
      checkTransition(planTransitions, 'ACTIVE', 'SUPERSEDED', planCtx({ restructureApproved: false }), false),
    ).toEqual({
      allowed: false,
      reason: 'GUARD_FAILED',
      guardError: { code: 'RESTRUCTURE_NOT_APPROVED', message: expect.any(String) },
    });
    expect(
      checkTransition(planTransitions, 'ACTIVE', 'SUPERSEDED', planCtx({ restructureApproved: true }), false),
    ).toEqual({ allowed: true });
  });

  it('rejects any transition not in the table (e.g. DRAFT → SUPERSEDED, no mutation allowed)', () => {
    expect(checkTransition(planTransitions, 'DRAFT', 'SUPERSEDED', planCtx(), true)).toEqual({
      allowed: false,
      reason: 'NO_SUCH_TRANSITION',
    });
    expect(checkTransition(planTransitions, 'COMPLETED', 'ACTIVE', planCtx(), true)).toEqual({
      allowed: false,
      reason: 'NO_SUCH_TRANSITION',
    });
  });
});
