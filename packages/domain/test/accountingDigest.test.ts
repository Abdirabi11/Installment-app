import { branchSummaryPayloadSchema, LEGAL_SUMMARY_BODY_MAX, legalThresholdSummaryPayloadSchema, type LegalThresholdSummaryFile } from '@alacak-takip/shared';
import { describe, expect, it } from 'vitest';

import {
  dueTodaySummaryDigest,
  legalThresholdSummaryDigest,
  overdueSummaryDigest,
  summarizeByBranch,
  type SummaryInstallment,
} from '../src/staffNotification/accountingDigest.js';

// Muhasebe digests (§34 "Tahsilat kontrolü", client 2026-11-02): one digest
// per user, totals per currency, per-branch breakdown, no patient names.

const BR_A = '00000000-0000-4000-8000-00000000000a';
const BR_B = '00000000-0000-4000-8000-00000000000b';
const BR_C = '00000000-0000-4000-8000-00000000000c';
const NAMES = new Map([
  [BR_A, 'Şişli'],
  [BR_B, 'Avcılar'],
  [BR_C, 'Çorlu'],
]);
const TL = (kurus: bigint): bigint => kurus;

const row = (fileId: string, branchId: string, remaining: bigint, currency = 'TRY'): SummaryInstallment => ({ fileId, branchId, currency, remaining });

describe('summarizeByBranch', () => {
  it('totals installments, distinct files and money per currency, overall and per branch', () => {
    const p = summarizeByBranch(
      '2026-11-02',
      [
        row('f1', BR_A, TL(150_000n)),
        row('f1', BR_A, TL(50_050n)), // same file, second installment
        row('f2', BR_A, TL(1_00n), 'EUR'),
        row('f3', BR_B, TL(99_999n)),
      ],
      NAMES,
    );
    expect(p).not.toBeNull();
    expect(p).toEqual({
      date: '2026-11-02',
      installmentCount: 4,
      fileCount: 3,
      totals: [
        { currency: 'EUR', amount: '100' },
        { currency: 'TRY', amount: '300049' },
      ],
      branches: [
        // by name, Turkish collation: Avcılar < Şişli
        { branchId: BR_B, branchName: 'Avcılar', installmentCount: 1, fileCount: 1, totals: [{ currency: 'TRY', amount: '99999' }] },
        {
          branchId: BR_A,
          branchName: 'Şişli',
          installmentCount: 3,
          fileCount: 2,
          totals: [
            { currency: 'EUR', amount: '100' },
            { currency: 'TRY', amount: '200050' },
          ],
        },
      ],
    });
    expect(branchSummaryPayloadSchema.parse(p)).toEqual(p);
  });

  it('per-branch totals add up to the overall totals (no money lost or doubled)', () => {
    const rows = [row('a', BR_A, 1n), row('b', BR_B, 2n), row('c', BR_C, 3n), row('c', BR_C, 4n), row('d', BR_A, 5n)];
    const p = summarizeByBranch('2026-11-02', rows, NAMES);
    const sum = p?.branches.reduce((s, b) => s + BigInt(b.totals[0]?.amount ?? '0'), 0n);
    expect(sum).toBe(15n);
    expect(p?.totals).toEqual([{ currency: 'TRY', amount: '15' }]);
    expect(p?.branches.reduce((s, b) => s + b.installmentCount, 0)).toBe(5);
    expect(p?.branches.reduce((s, b) => s + b.fileCount, 0)).toBe(4);
  });

  it('is null when nothing is open (no empty digest), ignoring fully paid rows', () => {
    expect(summarizeByBranch('2026-11-02', [], NAMES)).toBeNull();
    expect(summarizeByBranch('2026-11-02', [row('f', BR_A, 0n)], NAMES)).toBeNull();
  });
});

describe('dueTodaySummaryDigest / overdueSummaryDigest', () => {
  const rows = [row('f1', BR_A, 4_500_00n), row('f2', BR_B, 1_250_50n), row('f2', BR_B, 1_000_00n)];

  it('Bugün vadesi gelen: counts in the title, totals and branches in the body', () => {
    const d = dueTodaySummaryDigest('2026-11-02', rows, NAMES);
    expect(d?.title).toBe('Bugün vadesi gelen: 3 taksit, 2 dosya');
    expect(d?.body).toBe('Toplam beklenen tahsilat: 6.750,50 ₺. Şubeler — Avcılar: 2 taksit, 2.250,50 ₺; Şişli: 1 taksit, 4.500,00 ₺.');
  });

  it('Vadesi geçti: yesterday’s unpaid installments', () => {
    const d = overdueSummaryDigest('2026-11-01', rows, NAMES);
    expect(d?.title).toBe('Vadesi geçti: 3 taksit, 2 dosya');
    expect(d?.body).toContain('Dün vadesi gelen ve ödenmeyen taksitler. Toplam: 6.750,50 ₺.');
    expect(d?.payload.date).toBe('2026-11-01');
  });

  it('nothing to say → no digest', () => {
    expect(dueTodaySummaryDigest('2026-11-02', [], NAMES)).toBeNull();
    expect(overdueSummaryDigest('2026-11-01', [], NAMES)).toBeNull();
  });
});

describe('legalThresholdSummaryDigest', () => {
  const file = (n: number, days: number): LegalThresholdSummaryFile => ({
    fileId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    planId: `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`,
    fileNo: `F-${String(n).padStart(3, '0')}`,
    branchId: BR_A,
    branchName: 'Şişli',
    daysOverdue: days,
    openBalance: '123456',
    currency: 'TRY',
  });

  it('one digest: most overdue first, file no / branch / days / balance per line', () => {
    const d = legalThresholdSummaryDigest('2026-11-02', 91, [file(2, 91), file(1, 120)]);
    expect(d?.title).toBe('Hukuki takip eşiği aşıldı: 2 dosya');
    expect(d?.body).toBe('F-001 · Şişli · 120 gün · 1.234,56 ₺\nF-002 · Şişli · 91 gün · 1.234,56 ₺');
    expect(d?.payload.fileCount).toBe(2);
    expect(legalThresholdSummaryPayloadSchema.parse(d?.payload)).toEqual(d?.payload);
  });

  it(`lists at most ${LEGAL_SUMMARY_BODY_MAX} in the body, every file in the payload`, () => {
    const files = Array.from({ length: 25 }, (_, i) => file(i + 1, 100));
    const d = legalThresholdSummaryDigest('2026-11-02', 91, files);
    expect(d?.body.split('\n')).toHaveLength(LEGAL_SUMMARY_BODY_MAX + 1);
    expect(d?.body.endsWith('… ve 5 dosya daha')).toBe(true);
    expect(d?.payload.files).toHaveLength(25);
    expect(d?.payload.fileCount).toBe(25);
  });

  it('no file crossed → no digest', () => {
    expect(legalThresholdSummaryDigest('2026-11-02', 91, [])).toBeNull();
  });
});
