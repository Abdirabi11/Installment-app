import {
  formatCount,
  formatMinorUnits,
  LEGAL_SUMMARY_BODY_MAX,
  type BranchSummaryEntry,
  type BranchSummaryPayload,
  type LegalThresholdSummaryFile,
  type LegalThresholdSummaryPayload,
} from '@alacak-takip/shared';

// Muhasebe digests — §34 "Tahsilat kontrolü", client decision 2026-11-02
// (§39 names no recipient roles). Pure: the caller injects the open
// installments (already narrowed to the recipient's §13.1 scope), the
// branch names and the day; this builds ONE digest — counts and totals per
// currency, overall and per branch. Never a patient name: counts, file
// numbers, branch names and amounts only.

export type SummaryInstallment = {
  readonly fileId: string;
  readonly branchId: string;
  readonly currency: string;
  readonly remaining: bigint; // minor units still open
};

export type SummaryDigest = {
  readonly title: string;
  readonly body: string;
  readonly payload: BranchSummaryPayload;
};

type Tally = { files: Set<string>; installments: number; totals: Map<string, bigint> };

const newTally = (): Tally => ({ files: new Set(), installments: 0, totals: new Map() });

const add = (t: Tally, r: SummaryInstallment): void => {
  t.files.add(r.fileId);
  t.installments += 1;
  t.totals.set(r.currency, (t.totals.get(r.currency) ?? 0n) + r.remaining);
};

const totalsOf = (t: Tally): BranchSummaryPayload['totals'] =>
  [...t.totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount.toString() }));

const totalsText = (totals: BranchSummaryPayload['totals']): string => totals.map((x) => formatMinorUnits(x.amount, x.currency)).join(' + ');

// The per-branch breakdown, by branch name (Turkish collation), then id.
const branchesOf = (byBranch: ReadonlyMap<string, Tally>, branchNames: ReadonlyMap<string, string>): BranchSummaryEntry[] =>
  [...byBranch.entries()]
    .map(([branchId, t]) => ({
      branchId,
      branchName: branchNames.get(branchId) ?? '',
      installmentCount: t.installments,
      fileCount: t.files.size,
      totals: totalsOf(t),
    }))
    .sort((a, b) => a.branchName.localeCompare(b.branchName, 'tr') || a.branchId.localeCompare(b.branchId));

// The overall tally and the per-branch one, or null when nothing is open —
// an empty digest is noise, so none is sent.
export const summarizeByBranch = (
  date: string,
  installments: readonly SummaryInstallment[],
  branchNames: ReadonlyMap<string, string>,
): BranchSummaryPayload | null => {
  const open = installments.filter((i) => i.remaining > 0n);
  if (open.length === 0) return null;
  const all = newTally();
  const byBranch = new Map<string, Tally>();
  for (const r of open) {
    add(all, r);
    const t = byBranch.get(r.branchId) ?? newTally();
    add(t, r);
    byBranch.set(r.branchId, t);
  }
  return {
    date,
    installmentCount: all.installments,
    fileCount: all.files.size,
    totals: totalsOf(all),
    branches: branchesOf(byBranch, branchNames),
  };
};

const branchLines = (p: BranchSummaryPayload): string =>
  p.branches.map((b) => `${b.branchName}: ${formatCount(b.installmentCount)} taksit, ${totalsText(b.totals)}`).join('; ');

export const dueTodaySummaryDigest = (date: string, installments: readonly SummaryInstallment[], branchNames: ReadonlyMap<string, string>): SummaryDigest | null => {
  const payload = summarizeByBranch(date, installments, branchNames);
  if (!payload) return null;
  return {
    title: `Bugün vadesi gelen: ${formatCount(payload.installmentCount)} taksit, ${formatCount(payload.fileCount)} dosya`,
    body: `Toplam beklenen tahsilat: ${totalsText(payload.totals)}. Şubeler — ${branchLines(payload)}.`,
    payload,
  };
};

// date: the day the installments fell due (yesterday).
export const overdueSummaryDigest = (date: string, installments: readonly SummaryInstallment[], branchNames: ReadonlyMap<string, string>): SummaryDigest | null => {
  const payload = summarizeByBranch(date, installments, branchNames);
  if (!payload) return null;
  return {
    title: `Vadesi geçti: ${formatCount(payload.installmentCount)} taksit, ${formatCount(payload.fileCount)} dosya`,
    body: `Dün vadesi gelen ve ödenmeyen taksitler. Toplam: ${totalsText(payload.totals)}. Şubeler — ${branchLines(payload)}.`,
    payload,
  };
};

export type LegalThresholdSummaryDigest = {
  readonly title: string;
  readonly body: string;
  readonly payload: LegalThresholdSummaryPayload;
};

// Hukuki takip eşiği aşıldı: the files that crossed it tonight, most
// overdue first (then file number). The body lists at most
// LEGAL_SUMMARY_BODY_MAX; the payload carries every one.
export const legalThresholdSummaryDigest = (
  date: string,
  thresholdDays: number,
  files: readonly LegalThresholdSummaryFile[],
): LegalThresholdSummaryDigest | null => {
  if (files.length === 0) return null;
  const sorted = [...files].sort((a, b) => b.daysOverdue - a.daysOverdue || a.fileNo.localeCompare(b.fileNo));
  const shown = sorted.slice(0, LEGAL_SUMMARY_BODY_MAX);
  const lines = shown.map((f) => `${f.fileNo} · ${f.branchName} · ${formatCount(f.daysOverdue)} gün · ${formatMinorUnits(f.openBalance, f.currency)}`);
  const rest = sorted.length - shown.length;
  return {
    title: `Hukuki takip eşiği aşıldı: ${formatCount(sorted.length)} dosya`,
    body: `${lines.join('\n')}${rest > 0 ? `\n… ve ${formatCount(rest)} dosya daha` : ''}`,
    payload: { date, thresholdDays, fileCount: sorted.length, files: sorted },
  };
};
