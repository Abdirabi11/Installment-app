import { allocate, type AllocationMode, type InstallmentSnapshot, type LocalDate } from '@alacak-takip/domain';
import { useMemo } from 'react';

import { dateInputToLocalDate, localDateToDateInput, utcToday } from '@/lib/local-date';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import type { Plan } from '@/lib/plan-types';

// One installment as the posting form sees it. Built from the same fields
// collection.service.ts snapshots, so allocate() here and there agree.
export type InstallmentRow = {
  id: string;
  seq: number;
  dueDate: LocalDate;
  amount: bigint;
  paidAmount: bigint;
  remaining: bigint;
  overdue: boolean; // unpaid and due before (server) today
};

const compare = (a: LocalDate, b: LocalDate): number => a.year - b.year || a.month - b.month || a.day - b.day;

export const buildRows = (plan: Plan, today: LocalDate): InstallmentRow[] =>
  plan.installments.map((i) => {
    const amount = BigInt(i.amount);
    const paidAmount = BigInt(i.paidAmount);
    const dueDate = dateInputToLocalDate(i.dueDate.slice(0, 10));
    const remaining = amount - paidAmount;
    return { id: i.id, seq: i.seq, dueDate, amount, paidAmount, remaining, overdue: remaining > 0n && compare(dueDate, today) < 0 };
  });

// Unpaid installments due before the target and before today — exactly
// allocate()'s WARN_OLDER_OVERDUE_EXISTS condition, listed for the modal.
export const olderOverdueThan = (rows: InstallmentRow[], targetId: string): InstallmentRow[] => {
  const target = rows.find((r) => r.id === targetId);
  if (!target) return [];
  return rows.filter((r) => r.id !== targetId && r.overdue && compare(r.dueDate, target.dueDate) < 0);
};

export type ModeKind = 'AUTO' | 'TARGETED' | 'MANUAL';

export type ManualIssue = { kind: 'INVALID' } | { kind: 'EXCEEDS'; remaining: bigint };

export type ManualState = {
  splits: Array<{ installmentId: string; amount: bigint }>;
  issues: Record<string, ManualIssue>;
  total: bigint;
};

// Reads the per-installment inputs of the MANUAL table: blank = not paid
// towards; unparsable or over the installment's remaining = a row error
// (INV-3), reported next to that row rather than as one engine message.
export const readManual = (rows: InstallmentRow[], inputs: Readonly<Record<string, string>>): ManualState => {
  const splits: ManualState['splits'] = [];
  const issues: ManualState['issues'] = {};
  let total = 0n;
  for (const row of rows) {
    const raw = inputs[row.id]?.trim() ?? '';
    if (raw === '') continue;
    const amount = parseMajorAmountToMinorUnits(raw);
    if (amount === null) {
      issues[row.id] = { kind: 'INVALID' };
      continue;
    }
    if (amount === 0n) continue;
    if (amount > row.remaining) issues[row.id] = { kind: 'EXCEEDS', remaining: row.remaining };
    splits.push({ installmentId: row.id, amount });
    total += amount;
  }
  return { splits, issues, total };
};

export const toSnapshot = (rows: InstallmentRow[]): InstallmentSnapshot[] =>
  rows.map((r) => ({ id: r.id, seq: r.seq, dueDate: r.dueDate, amount: r.amount, paidAmount: r.paidAmount }));

export const buildMode = (kind: ModeKind, targetedInstallmentId: string, manual: ManualState): AllocationMode | null => {
  if (kind === 'AUTO') return { kind: 'AUTO' };
  if (kind === 'TARGETED') return targetedInstallmentId ? { kind: 'TARGETED', installmentId: targetedInstallmentId } : null;
  return manual.splits.length > 0 ? { kind: 'MANUAL', splits: manual.splits } : null;
};

// The same pure function the server runs inside the posting transaction.
export const previewAllocation = (amount: bigint | null, rows: InstallmentRow[], mode: AllocationMode | null, today: LocalDate) =>
  amount === null || amount <= 0n || mode === null ? null : allocate(amount, toSnapshot(rows), mode, today);

// "Today" as the API computes it for allocation (UTC calendar date), stable
// across renders — it only changes when the day does.
export const useServerToday = (): LocalDate => {
  const key = localDateToDateInput(utcToday());
  return useMemo(() => dateInputToLocalDate(key), [key]);
};

// A correction (§17) cancels the original first, then posts the
// replacement against the installments as they are *after* that reversal —
// so the preview must add the original's allocations back.
export const withAllocationsReversed = (rows: InstallmentRow[], allocations: ReadonlyArray<{ installmentId: string; amount: string }>, today: LocalDate): InstallmentRow[] =>
  rows.map((r) => {
    const reversed = allocations.filter((a) => a.installmentId === r.id).reduce((s, a) => s + BigInt(a.amount), 0n);
    if (reversed === 0n) return r;
    const paidAmount = r.paidAmount - reversed;
    const remaining = r.amount - paidAmount;
    return { ...r, paidAmount, remaining, overdue: remaining > 0n && compare(r.dueDate, today) < 0 };
  });
