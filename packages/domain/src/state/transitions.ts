import { err, ok, type Result } from '../result.js';

// Domain-local mirrors of the Prisma enums (packages/domain has no Prisma
// dependency — §2). Keep these string unions in sync with schema.prisma.
export type FileStatus = 'DRAFT' | 'ACTIVE' | 'COMPLETED' | 'WRITTEN_OFF' | 'CANCELLED';
export type PlanStatus = 'DRAFT' | 'ACTIVE' | 'SUPERSEDED' | 'CANCELLED' | 'COMPLETED';
export type Permission =
  | 'DEBT_REDUCE'
  | 'DEBT_WRITE_OFF'
  | 'COLLECTION_CANCEL'
  | 'REFUND_ISSUE'
  | 'RESTRUCTURE_APPROVE'
  | 'DUE_DATE_CHANGE'
  | 'LEGAL_TRANSFER'
  | 'FILE_CLOSE';

export type DomainError = { readonly code: string; readonly message: string };

// §8 — explicit transition tables, not a library. Each transition declares
// a required permission and/or a guard predicate.
export type Transition<S, C> = {
  readonly from: S;
  readonly to: S;
  readonly permission?: Permission;
  readonly guard?: (ctx: C) => Result<void, DomainError>;
};

// ══════════ FileStatus ══════════

// Facts the guards need, pre-computed by the caller (repository/service
// layer) — the domain never performs I/O to gather them itself.
export type FileCtx = {
  readonly hasActivePlan: boolean;
  readonly balance: bigint;
  readonly collectionsPostedCount: number;
  readonly newDebtAdded: boolean;
};

export const hasActivePlan = (ctx: FileCtx): Result<void, DomainError> =>
  ctx.hasActivePlan ? ok(undefined) : err({ code: 'NO_ACTIVE_PLAN', message: 'File has no ACTIVE plan' });

export const balanceIsZero = (ctx: FileCtx): Result<void, DomainError> =>
  ctx.balance === 0n ? ok(undefined) : err({ code: 'BALANCE_NOT_ZERO', message: 'File balance is not zero' });

export const noCollectionsPosted = (ctx: FileCtx): Result<void, DomainError> =>
  ctx.collectionsPostedCount === 0
    ? ok(undefined)
    : err({ code: 'COLLECTIONS_POSTED', message: 'Collections have already been posted against this file' });

export const newDebtAdded = (ctx: FileCtx): Result<void, DomainError> =>
  ctx.newDebtAdded ? ok(undefined) : err({ code: 'NO_NEW_DEBT', message: 'No new debt has been added to this file' });

// §8 — verbatim.
export const fileTransitions: readonly Transition<FileStatus, FileCtx>[] = [
  { from: 'DRAFT', to: 'ACTIVE', guard: hasActivePlan },
  { from: 'DRAFT', to: 'CANCELLED' },
  { from: 'ACTIVE', to: 'COMPLETED', guard: balanceIsZero },
  { from: 'ACTIVE', to: 'WRITTEN_OFF', permission: 'DEBT_WRITE_OFF' },
  { from: 'ACTIVE', to: 'CANCELLED', permission: 'FILE_CLOSE', guard: noCollectionsPosted },
  { from: 'COMPLETED', to: 'ACTIVE', guard: newDebtAdded },
  { from: 'WRITTEN_OFF', to: 'ACTIVE', permission: 'DEBT_WRITE_OFF' },
];

// legalStatus (NONE → CANDIDATE → TRANSFERRED → IN_PROCEEDINGS → RESOLVED)
// transitions independently of FileStatus — a file in legal follow-up stays
// ACTIVE (INV-12) — and is out of scope for this table.

// ══════════ PlanStatus ══════════

export type PlanCtx = {
  // INV-1: downPayment + Σ installments === totalAmount.
  readonly inv1Satisfied: boolean;
  readonly balanceIsZero: boolean;
  readonly restructureApproved: boolean;
};

export const inv1Satisfied = (ctx: PlanCtx): Result<void, DomainError> =>
  ctx.inv1Satisfied
    ? ok(undefined)
    : err({ code: 'INV1_VIOLATED', message: 'downPayment + Σ installments must exactly equal totalAmount' });

export const planBalanceIsZero = (ctx: PlanCtx): Result<void, DomainError> =>
  ctx.balanceIsZero ? ok(undefined) : err({ code: 'BALANCE_NOT_ZERO', message: 'Plan balance is not zero' });

export const restructureApproved = (ctx: PlanCtx): Result<void, DomainError> =>
  ctx.restructureApproved
    ? ok(undefined)
    : err({ code: 'RESTRUCTURE_NOT_APPROVED', message: 'No approved restructuring supersedes this plan' });

// Plan: DRAFT → ACTIVE (INV-1 gate) → COMPLETED, or ACTIVE → SUPERSEDED on
// approved restructuring — §8.
export const planTransitions: readonly Transition<PlanStatus, PlanCtx>[] = [
  { from: 'DRAFT', to: 'ACTIVE', guard: inv1Satisfied },
  { from: 'ACTIVE', to: 'COMPLETED', guard: planBalanceIsZero },
  { from: 'ACTIVE', to: 'SUPERSEDED', guard: restructureApproved },
];

// ══════════ Generic driver ══════════

export const findTransition = <S, C>(
  transitions: readonly Transition<S, C>[],
  from: S,
  to: S,
): Transition<S, C> | undefined => transitions.find((t) => t.from === from && t.to === to);

export type TransitionDenialReason = 'NO_SUCH_TRANSITION' | 'PERMISSION_REQUIRED' | 'GUARD_FAILED';

export type TransitionDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: TransitionDenialReason; readonly guardError?: DomainError };

// Pure: does not check the permission grant itself (that requires a DB
// lookup) — the caller resolves `hasPermission` beforehand and passes it in,
// the same pattern rbacMiddleware/evaluateRbac already use.
export const checkTransition = <S, C>(
  transitions: readonly Transition<S, C>[],
  from: S,
  to: S,
  ctx: C,
  hasPermission: boolean,
): TransitionDecision => {
  const transition = findTransition(transitions, from, to);
  if (!transition) {
    return { allowed: false, reason: 'NO_SUCH_TRANSITION' };
  }
  if (transition.permission && !hasPermission) {
    return { allowed: false, reason: 'PERMISSION_REQUIRED' };
  }
  if (transition.guard) {
    const result = transition.guard(ctx);
    if (!result.ok) {
      return { allowed: false, reason: 'GUARD_FAILED', guardError: result.error };
    }
  }
  return { allowed: true };
};
