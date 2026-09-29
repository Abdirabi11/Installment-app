import type { ReportTypeInput } from '@alacak-takip/shared';

import { formatCount, formatMinorUnits, formatRatio } from './money-format';
import type { ReportRow } from './report-types';

// Per-report column definitions for the on-screen report table: Turkish
// headers, formatted values, no ids. Row shapes mirror reports.repository.ts
// (money = minor-unit strings, counts = numbers).

export type ReportLookups = {
  branchName: (id: string | null | undefined) => string | null;
  staffName: (id: string | null | undefined) => string | null;
};

export type ColumnAlign = 'left' | 'right';

export type ReportColumn = {
  key: string;
  header: string;
  align: ColumnAlign;
  render: (row: ReportRow, lookups: ReportLookups) => string;
};

// Rows produced by GROUPING SETS roll-ups (grand totals, branch subtotals)
// are rendered emphasised.
export type RowEmphasis = 'none' | 'subtotal' | 'total';

const DASH = '—';

const str = (row: ReportRow, key: string): string | null => {
  const v = row[key];
  return typeof v === 'string' ? v : null;
};

const num = (row: ReportRow, key: string): number | null => {
  const v = row[key];
  return typeof v === 'number' ? v : null;
};

const money = (key: string, header: string): ReportColumn => ({
  key,
  header,
  align: 'right',
  render: (row) => {
    const v = str(row, key);
    return v === null ? DASH : formatMinorUnits(v, 'TRY');
  },
});

const count = (key: string, header: string): ReportColumn => ({
  key,
  header,
  align: 'right',
  render: (row) => {
    const v = num(row, key);
    return v === null ? DASH : formatCount(v);
  },
});

const BRANCH_UNKNOWN = 'Bilinmeyen şube';

const branchColumn = (header: string, totalLabel: string): ReportColumn => ({
  key: 'branchId',
  header,
  align: 'left',
  render: (row, lookups) => {
    const id = str(row, 'branchId');
    return id === null ? totalLabel : (lookups.branchName(id) ?? BRANCH_UNKNOWN);
  },
});

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Nakit',
  TRANSFER: 'Havale',
  EFT: 'EFT',
  CREDIT_CARD: 'Kredi Kartı',
  CHEQUE: 'Çek',
  PROMISSORY_NOTE: 'Senet',
  OTHER: 'Diğer',
};

// AGING_BUCKET_CASE_SQL in reports.repository.ts.
export const AGING_BUCKET_LABELS: Record<string, string> = {
  EARLY: 'Erken (1–7 gün)',
  FOLLOW_UP: 'Takip (8–30 gün)',
  SERIOUS: 'Ciddi (31–60 gün)',
  CRITICAL: 'Kritik (61–90 gün)',
  LEGAL_CANDIDATE: 'Hukuki Takip Adayı (91+ gün)',
};

const COLLECTION_DIMENSION_LABELS: Record<string, string> = {
  BRANCH: 'Şube',
  STAFF: 'Personel',
  METHOD: 'Ödeme Yöntemi',
  ACCOUNT: 'Hesap',
  TOTAL: 'Genel Toplam',
};

const formatDate = (value: unknown): string => {
  if (typeof value !== 'string') return DASH;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? DASH : d.toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' });
};

// Collections carry a bare account uuid (no account directory exists yet),
// so the most readable form is a short reference.
const shortAccountRef = (id: string): string => `Hesap …${id.slice(-6).toUpperCase()}`;

// A collection-report row only fills the column of its own dimension; the
// others are rolled up ("—" rather than a misleading "Tümü" per cell).
const onlyFor =
  (dimension: string, render: (row: ReportRow, lookups: ReportLookups) => string) =>
  (row: ReportRow, lookups: ReportLookups): string =>
    row['dimension'] === dimension ? render(row, lookups) : DASH;

const COLUMNS: Record<ReportTypeInput, ReportColumn[]> = {
  FINANCIAL_SUMMARY: [
    {
      key: 'branchName',
      header: 'Şube Adı',
      align: 'left',
      render: (row) => (str(row, 'branchId') === null ? 'Genel Toplam' : (str(row, 'branchName') ?? BRANCH_UNKNOWN)),
    },
    count('fileCount', 'Toplam Dosya'),
    count('activeFileCount', 'Aktif Dosya'),
    count('completedFileCount', 'Tamamlanan Dosya'),
    count('writtenOffFileCount', 'Silinen Dosya'),
    money('totalActiveDebt', 'Aktif Borç'),
    money('totalOverdue', 'Gecikmiş Tutar'),
    money('totalCollectedInPeriod', 'Dönem Tahsilatı'),
  ],
  COLLECTION_REPORT: [
    { key: 'period', header: 'Dönem', align: 'left', render: (row) => formatDate(row['period']) },
    {
      key: 'dimension',
      header: 'Kırılım',
      align: 'left',
      render: (row) => {
        const d = str(row, 'dimension');
        return d === null ? DASH : (COLLECTION_DIMENSION_LABELS[d] ?? d);
      },
    },
    {
      key: 'branchId',
      header: 'Şube',
      align: 'left',
      render: onlyFor('BRANCH', (row, l) => l.branchName(str(row, 'branchId')) ?? BRANCH_UNKNOWN),
    },
    {
      key: 'staffId',
      header: 'Personel',
      align: 'left',
      render: onlyFor('STAFF', (row, l) => l.staffName(str(row, 'staffId')) ?? 'Bilinmeyen personel'),
    },
    {
      key: 'method',
      header: 'Ödeme Yöntemi',
      align: 'left',
      render: onlyFor('METHOD', (row) => {
        const m = str(row, 'method');
        return m === null ? DASH : (PAYMENT_METHOD_LABELS[m] ?? 'Diğer');
      }),
    },
    {
      key: 'accountId',
      header: 'Hesap',
      align: 'left',
      render: onlyFor('ACCOUNT', (row) => {
        const id = str(row, 'accountId');
        return id === null ? 'Hesap belirtilmemiş' : shortAccountRef(id);
      }),
    },
    count('collectionCount', 'Tahsilat Adedi'),
    money('totalAmount', 'Tahsilat Tutarı'),
  ],
  AGING_REPORT: [
    branchColumn('Şube', 'Tüm Şubeler'),
    {
      key: 'bucket',
      header: 'Gecikme Grubu',
      align: 'left',
      render: (row) => {
        const b = str(row, 'bucket');
        return b === null ? 'Şube Toplamı' : (AGING_BUCKET_LABELS[b] ?? 'Diğer');
      },
    },
    count('fileCount', 'Dosya'),
    count('installmentCount', 'Taksit'),
    money('totalOverdueAmount', 'Gecikmiş Tutar'),
  ],
  CASH_FLOW: [
    branchColumn('Şube', 'Genel Toplam'),
    money('due0To30', '0–30 Gün'),
    money('due31To60', '31–60 Gün'),
    money('due61To90', '61–90 Gün'),
    money('due90Plus', '90+ Gün'),
    money('totalDue', 'Toplam'),
  ],
  STAFF_PERFORMANCE: [
    { key: 'staffName', header: 'Personel', align: 'left', render: (row) => str(row, 'staffName') ?? 'Bilinmeyen personel' },
    branchColumn('Şube', DASH),
    money('dueAmount', 'Beklenen Tahsilat'),
    money('collectedAmount', 'Tahsil Edilen'),
    {
      key: 'kpi',
      header: 'Başarı Oranı',
      align: 'right',
      render: (row) => {
        const k = num(row, 'kpi');
        return k === null ? DASH : formatRatio(k);
      },
    },
  ],
};

export const reportColumns = (reportType: ReportTypeInput): ReportColumn[] => COLUMNS[reportType];

export const rowEmphasis = (reportType: ReportTypeInput, row: ReportRow): RowEmphasis => {
  switch (reportType) {
    case 'FINANCIAL_SUMMARY':
    case 'CASH_FLOW':
      return row['branchId'] === null ? 'total' : 'none';
    case 'AGING_REPORT':
      return row['bucket'] === null ? 'subtotal' : 'none';
    case 'COLLECTION_REPORT':
      return row['dimension'] === 'TOTAL' ? 'total' : 'none';
    case 'STAFF_PERFORMANCE':
      return 'none';
  }
};
