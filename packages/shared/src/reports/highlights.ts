import { formatCount, formatRatio } from '../format/turkish.js';
import type { RenderableReportType } from '../schemas/report.js';
import type { ReportCell, ReportRow } from './columns.js';

// The three or four figures a reader wants before the table — the summary
// cards at the top of a report file. Computed from the report's own rows
// (its total / subtotal rows where the query provides them), money in exact
// bigint, so a card always equals the table below it.

export type Highlight = {
  label: string;
  cell: ReportCell;
  // A short line of context under the figure ("Aktif borcun %15,9'u").
  note?: string;
  // Colour hint for the figure: overdue money reads as a warning.
  tone?: 'default' | 'negative';
};

const minor = (row: ReportRow | undefined, key: string): bigint => {
  const v = row?.[key];
  return typeof v === 'string' ? BigInt(v) : 0n;
};
const num = (row: ReportRow | undefined, key: string): number => {
  const v = row?.[key];
  return typeof v === 'number' ? v : 0;
};
const sumMinor = (rows: readonly ReportRow[], key: string): bigint => rows.reduce((s, r) => s + minor(r, key), 0n);
const sumNum = (rows: readonly ReportRow[], key: string): number => rows.reduce((s, r) => s + num(r, key), 0);
// part / whole as a ratio for display; null when there is nothing to measure.
const ratio = (part: bigint, whole: bigint): number | null => (whole > 0n ? Number((part * 10_000n) / whole) / 10_000 : null);
const money = (m: bigint): ReportCell => ({ kind: 'money', minor: m });
const count = (n: number): ReportCell => ({ kind: 'count', value: n });
const share = (part: bigint, whole: bigint, of: string): string | undefined => {
  const r = ratio(part, whole);
  return r === null ? undefined : `${of} ${formatRatio(r)}`;
};

export const reportHighlights = (reportType: RenderableReportType, rows: readonly ReportRow[]): Highlight[] => {
  if (rows.length === 0) return [];
  switch (reportType) {
    case 'FINANCIAL_SUMMARY': {
      const total = rows.find((r) => r['branchId'] === null);
      const active = minor(total, 'totalActiveDebt');
      const overdue = minor(total, 'totalOverdue');
      return [
        { label: 'Aktif Borç', cell: money(active), note: `${formatCount(num(total, 'activeFileCount'))} aktif dosya` },
        { label: 'Gecikmiş Tutar', cell: money(overdue), tone: 'negative', ...optionalNote(share(overdue, active, 'Aktif borcun')) },
        { label: 'Dönem Tahsilatı', cell: money(minor(total, 'totalCollectedInPeriod')) },
        { label: 'Dosyalar', cell: count(num(total, 'fileCount')), note: `${formatCount(num(total, 'completedFileCount'))} tamamlandı` },
      ];
    }
    case 'AGING_REPORT': {
      const subtotals = rows.filter((r) => r['bucket'] === null);
      const overdue = sumMinor(subtotals, 'totalOverdueAmount');
      const legal = sumMinor(
        rows.filter((r) => r['bucket'] === 'LEGAL_CANDIDATE'),
        'totalOverdueAmount',
      );
      return [
        { label: 'Toplam Gecikmiş', cell: money(overdue), tone: 'negative' },
        { label: 'Gecikmiş Dosya', cell: count(sumNum(subtotals, 'fileCount')), note: `${formatCount(subtotals.length)} şube` },
        { label: 'Gecikmiş Taksit', cell: count(sumNum(subtotals, 'installmentCount')) },
        { label: '90+ Gün', cell: money(legal), tone: 'negative', ...optionalNote(share(legal, overdue, 'Gecikmenin')) },
      ];
    }
    case 'CASH_FLOW': {
      const total = rows.find((r) => r['branchId'] === null);
      const all = minor(total, 'totalDue');
      return [
        { label: 'Önümüzdeki 30 Gün', cell: money(minor(total, 'due0To30')), ...optionalNote(share(minor(total, 'due0To30'), all, 'Beklenenin')) },
        { label: '31–60 Gün', cell: money(minor(total, 'due31To60')) },
        { label: '61–90 Gün', cell: money(minor(total, 'due61To90')) },
        { label: 'Toplam Beklenen', cell: money(all) },
      ];
    }
    case 'COLLECTION_REPORT': {
      const totals = rows.filter((r) => r['dimension'] === 'TOTAL');
      const amount = sumMinor(totals, 'totalAmount');
      const n = sumNum(totals, 'collectionCount');
      return [
        { label: 'Toplam Tahsilat', cell: money(amount) },
        { label: 'Tahsilat Adedi', cell: count(n) },
        { label: 'Ortalama Tahsilat', cell: money(n > 0 ? amount / BigInt(n) : 0n) },
      ];
    }
    case 'STAFF_PERFORMANCE': {
      const due = sumMinor(rows, 'dueAmount');
      const collected = sumMinor(rows, 'collectedAmount');
      return [
        { label: 'Beklenen Tahsilat', cell: money(due) },
        { label: 'Tahsil Edilen', cell: money(collected) },
        { label: 'Ekip Başarı Oranı', cell: { kind: 'ratio', value: ratio(collected, due) } },
        { label: 'Personel', cell: count(rows.length) },
      ];
    }
    case 'MONTHLY_SUMMARY': {
      const total = rows.find((r) => r['month'] === null);
      const expected = minor(total, 'expectedAmount');
      const collected = minor(total, 'collectedAmount');
      const uncollected = minor(total, 'uncollectedAmount');
      return [
        { label: 'Toplam Borçlandırma', cell: money(minor(total, 'newDebtAmount')), note: `${formatCount(rows.length - 1)} ay` },
        { label: 'Alınması Gereken', cell: money(expected), note: `${formatCount(num(total, 'activeFileCount'))} aktif dosya` },
        { label: 'Alınan', cell: money(collected), ...optionalNote(share(collected, expected, 'Alınması gerekenin')) },
        { label: 'Alınamayan', cell: money(uncollected), tone: 'negative', ...optionalNote(share(uncollected, expected, 'Alınması gerekenin')) },
      ];
    }
    case 'BRANCH_PERFORMANCE': {
      const total = rows.find((r) => r['branchId'] === null);
      const due = minor(total, 'dueAmount');
      const collected = minor(total, 'collectedAmount');
      return [
        { label: 'Vadesi Gelen', cell: money(due) },
        { label: 'Tahsil Edilen', cell: money(collected), ...optionalNote(share(collected, due, 'Vadesi gelenin')) },
        { label: 'Gecikmiş Alacak', cell: money(minor(total, 'overdueAmount')), tone: 'negative' },
        { label: 'Hukuki Takip', cell: money(minor(total, 'legalAmount')) },
      ];
    }
    case 'OVERDUE_CLASSES': {
      const total = rows.find((r) => r['code'] === null);
      return [
        { label: 'Gecikmiş Tutar', cell: money(minor(total, 'amount')), tone: 'negative' },
        { label: 'Dosya', cell: count(num(total, 'fileCount')) },
        { label: 'Taksit', cell: count(num(total, 'installmentCount')) },
      ];
    }
    case 'DEBT_ADJUSTMENTS': {
      const lines = rows.filter((r) => r['kind'] !== null);
      const reductions = lines.filter((r) => r['kind'] === 'REDUCTION');
      const writeOffs = lines.filter((r) => r['kind'] === 'WRITE_OFF');
      return [
        { label: 'Borç Azaltma', cell: money(sumMinor(reductions, 'amount')), note: `${formatCount(reductions.length)} işlem` },
        { label: 'Borç Silme', cell: money(sumMinor(writeOffs, 'amount')), note: `${formatCount(writeOffs.length)} işlem`, tone: 'negative' },
        { label: 'Toplam', cell: money(sumMinor(lines, 'amount')) },
      ];
    }
    case 'ACCOUNT_STATEMENT': {
      const last = rows.at(-1);
      return [
        { label: 'Toplam Borç', cell: money(sumMinor(rows, 'debit')) },
        { label: 'Toplam Alacak', cell: money(sumMinor(rows, 'credit')) },
        { label: 'Bakiye', cell: money(minor(last, 'runningBalance')) },
      ];
    }
  }
};

// exactOptionalPropertyTypes: a note is either a string or absent.
const optionalNote = (note: string | undefined): { note?: string } => (note === undefined ? {} : { note });
