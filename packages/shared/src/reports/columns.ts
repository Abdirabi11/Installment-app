import { formatCount, formatDateTr, formatMinorUnits, formatMonthTr, formatRatio } from '../format/turkish.js';
import type { RenderableReportType } from '../schemas/report.js';

// Per-report columns — Turkish headers, names instead of ids — for every
// place a report is shown: the web table and the CSV / Excel / PDF files
// the export worker renders. One definition, so a figure never reads one
// way on screen and another on paper.
//
// Rows are reports.repository.ts's: money as minor-unit strings, counts as
// numbers, dates as Date (in the worker) or ISO strings (in the browser).
// Each column yields a typed cell; the renderer decides the presentation —
// "405.700,00 ₺" on screen and in a PDF, a real number with a ₺ format in
// Excel, a plain "405700,00" in CSV.

export type ReportRow = Record<string, unknown>;

// Names behind the ids in a row — the browser from the lookup endpoints,
// the worker from the database.
export type ReportLookups = {
  branchName: (id: string | null | undefined) => string | null;
  staffName: (id: string | null | undefined) => string | null;
};

export type ReportCell =
  | { kind: 'text'; text: string }
  | { kind: 'money'; minor: bigint | null } // TRY minor units
  | { kind: 'count'; value: number | null }
  | { kind: 'ratio'; value: number | null } // 1 = 100%
  | { kind: 'date'; date: Date | null };

export type ReportColumn = {
  key: string;
  header: string;
  align: 'left' | 'right';
  // Relative width, for the PDF and Excel layouts.
  width: number;
  // Optional grouping for layouts with a two-level header (the PDF):
  // "Dosya" over Toplam · Aktif · Tamamlanan · Silinen. Flat outputs (the
  // web table, CSV, Excel) keep using `header`, which stands on its own.
  group?: string;
  shortHeader?: string;
  cell: (row: ReportRow, lookups: ReportLookups) => ReportCell;
};

// Rows produced by GROUPING SETS roll-ups (grand totals, branch subtotals)
// are shown emphasised.
export type RowEmphasis = 'none' | 'subtotal' | 'total';

export const REPORT_TYPE_LABELS: Readonly<Record<RenderableReportType, string>> = {
  FINANCIAL_SUMMARY: 'Finansal Özet',
  COLLECTION_REPORT: 'Tahsilat Raporu',
  AGING_REPORT: 'Yaşlandırma Raporu',
  CASH_FLOW: '30/60/90 Nakit Akışı',
  STAFF_PERFORMANCE: 'Personel Performansı',
  MONTHLY_SUMMARY: 'Vadeye Göre Aylık Özet',
  BRANCH_PERFORMANCE: 'Şube Performansı',
  OVERDUE_CLASSES: 'Gecikmiş Alacaklar (Gecikme Sınıfları)',
  DEBT_ADJUSTMENTS: 'Borç Azaltma / Silme Raporu',
  ACCOUNT_STATEMENT: 'Müşteri Hesap Ekstresi',
};

// Borç Azaltma / Silme Raporu: DebtAdjustment.kind.
export const DEBT_ADJUSTMENT_KIND_LABELS: Readonly<Record<string, string>> = {
  REDUCTION: 'Borç Azaltma',
  WRITE_OFF: 'Borç Silme',
};

export const PAYMENT_METHOD_LABELS: Readonly<Record<string, string>> = {
  CASH: 'Nakit',
  TRANSFER: 'Havale',
  EFT: 'EFT',
  CREDIT_CARD: 'Kredi Kartı',
  CHEQUE: 'Çek',
  PROMISSORY_NOTE: 'Senet',
  OTHER: 'Diğer',
};

// §30 Gecikme Yaşlandırma Raporu — its rows exactly as the spec writes
// them (agingBucketCaseSql in reports.repository.ts).
export const AGING_BUCKET_LABELS: Readonly<Record<string, string>> = {
  NOT_DUE: 'Vadesi Gelmemiş',
  EARLY: '1–7 Gün',
  FOLLOW_UP: '8–30 Gün',
  SERIOUS: '31–60 Gün',
  CRITICAL: '61–90 Gün',
  LEGAL_CANDIDATE: '90+ Gün',
};

// §20 gecikme sınıfları by code (aging-classes.ts), for the OVERDUE_CLASSES report.
const AGING_CLASS_NAMES: Readonly<Record<string, string>> = {
  NEW_OVERDUE: 'Yeni Gecikme',
  FIRST_FOLLOW_UP: '1. Takip',
  SECOND_FOLLOW_UP: '2. Takip',
  CRITICAL_30: 'Kritik',
  HIGH_RISK: 'Yüksek Risk',
  VERY_HIGH_RISK: 'Çok Yüksek Risk',
  LEGAL_CANDIDATE: 'Hukuki Takip Adayı',
};

const COLLECTION_DIMENSION_LABELS: Readonly<Record<string, string>> = {
  BRANCH: 'Şube',
  STAFF: 'Personel',
  METHOD: 'Ödeme Yöntemi',
  ACCOUNT: 'Hesap',
  TOTAL: 'Genel Toplam',
};

export const EMPTY_CELL_TEXT = '—';
const BRANCH_UNKNOWN = 'Bilinmeyen şube';
const STAFF_UNKNOWN = 'Bilinmeyen personel';

const str = (row: ReportRow, key: string): string | null => {
  const v = row[key];
  return typeof v === 'string' ? v : null;
};
const num = (row: ReportRow, key: string): number | null => {
  const v = row[key];
  return typeof v === 'number' ? v : null;
};
const text = (t: string): ReportCell => ({ kind: 'text', text: t });
const toDate = (v: unknown): Date | null => {
  const d = v instanceof Date ? v : typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

const money = (key: string, header: string, grouping?: { group: string; shortHeader: string }): ReportColumn => ({
  key,
  header,
  ...(grouping ?? {}),
  align: 'right',
  width: 1.2,
  cell: (row) => {
    const v = str(row, key);
    return { kind: 'money', minor: v === null ? null : BigInt(v) };
  },
});

const count = (key: string, header: string, grouping?: { group: string; shortHeader: string }): ReportColumn => ({
  key,
  header,
  ...(grouping ?? {}),
  align: 'right',
  width: 0.8,
  cell: (row) => ({ kind: 'count', value: num(row, key) }),
});

const branchColumn = (header: string, totalLabel: string): ReportColumn => ({
  key: 'branchId',
  header,
  align: 'left',
  width: 1.6,
  cell: (row, lookups) => {
    const id = str(row, 'branchId');
    return text(id === null ? totalLabel : (lookups.branchName(id) ?? BRANCH_UNKNOWN));
  },
});

// Collections carry a bare account uuid (no account directory exists yet),
// so the most readable form is a short reference.
const shortAccountRef = (id: string): string => `Hesap …${id.slice(-6).toUpperCase()}`;

// A collection-report row only fills the column of its own dimension; the
// others are rolled up ("—" rather than a misleading "Tümü" per cell).
const onlyFor =
  (dimension: string, cell: (row: ReportRow, lookups: ReportLookups) => ReportCell) =>
  (row: ReportRow, lookups: ReportLookups): ReportCell =>
    row['dimension'] === dimension ? cell(row, lookups) : text(EMPTY_CELL_TEXT);

const COLUMNS: Readonly<Record<RenderableReportType, readonly ReportColumn[]>> = {
  FINANCIAL_SUMMARY: [
    {
      key: 'branchName',
      header: 'Şube Adı',
      align: 'left',
      width: 1.6,
      cell: (row) => text(str(row, 'branchId') === null ? 'Genel Toplam' : (str(row, 'branchName') ?? BRANCH_UNKNOWN)),
    },
    count('fileCount', 'Toplam Dosya', { group: 'Dosya', shortHeader: 'Toplam' }),
    count('activeFileCount', 'Aktif Dosya', { group: 'Dosya', shortHeader: 'Aktif' }),
    count('completedFileCount', 'Tamamlanan Dosya', { group: 'Dosya', shortHeader: 'Tamamlanan' }),
    count('writtenOffFileCount', 'Silinen Dosya', { group: 'Dosya', shortHeader: 'Silinen' }),
    money('totalActiveDebt', 'Aktif Borç'),
    money('totalOverdue', 'Gecikmiş Tutar'),
    money('totalCollectedInPeriod', 'Dönem Tahsilatı'),
  ],
  COLLECTION_REPORT: [
    { key: 'period', header: 'Dönem', align: 'left', width: 0.9, cell: (row) => ({ kind: 'date', date: toDate(row['period']) }) },
    {
      key: 'dimension',
      header: 'Kırılım',
      align: 'left',
      width: 1,
      cell: (row) => {
        const d = str(row, 'dimension');
        return text(d === null ? EMPTY_CELL_TEXT : (COLLECTION_DIMENSION_LABELS[d] ?? d));
      },
    },
    {
      key: 'branchId',
      header: 'Şube',
      align: 'left',
      width: 1.5,
      cell: onlyFor('BRANCH', (row, l) => text(l.branchName(str(row, 'branchId')) ?? BRANCH_UNKNOWN)),
    },
    {
      key: 'staffId',
      header: 'Personel',
      align: 'left',
      width: 1.3,
      cell: onlyFor('STAFF', (row, l) => text(l.staffName(str(row, 'staffId')) ?? STAFF_UNKNOWN)),
    },
    {
      key: 'method',
      header: 'Ödeme Yöntemi',
      align: 'left',
      width: 1,
      cell: onlyFor('METHOD', (row) => {
        const m = str(row, 'method');
        return text(m === null ? EMPTY_CELL_TEXT : (PAYMENT_METHOD_LABELS[m] ?? 'Diğer'));
      }),
    },
    {
      key: 'accountId',
      header: 'Hesap',
      align: 'left',
      width: 1.1,
      cell: onlyFor('ACCOUNT', (row) => {
        const id = str(row, 'accountId');
        return text(id === null ? 'Hesap belirtilmemiş' : shortAccountRef(id));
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
      width: 1.7,
      cell: (row) => {
        const b = str(row, 'bucket');
        return text(b === null ? 'Şube Toplamı' : (AGING_BUCKET_LABELS[b] ?? 'Diğer'));
      },
    },
    count('fileCount', 'Dosya Sayısı'),
    count('installmentCount', 'Taksit'),
    money('totalOverdueAmount', 'Tutar'),
  ],
  CASH_FLOW: [
    branchColumn('Şube', 'Genel Toplam'),
    money('due0To30', '0–30 Gün', { group: 'Vadesi Gelecek', shortHeader: '0–30 Gün' }),
    money('due31To60', '31–60 Gün', { group: 'Vadesi Gelecek', shortHeader: '31–60 Gün' }),
    money('due61To90', '61–90 Gün', { group: 'Vadesi Gelecek', shortHeader: '61–90 Gün' }),
    money('due90Plus', '90+ Gün', { group: 'Vadesi Gelecek', shortHeader: '90+ Gün' }),
    money('totalDue', 'Toplam'),
  ],
  STAFF_PERFORMANCE: [
    { key: 'staffName', header: 'Personel', align: 'left', width: 1.4, cell: (row) => text(str(row, 'staffName') ?? STAFF_UNKNOWN) },
    branchColumn('Şube', EMPTY_CELL_TEXT),
    // §33 Personel Performansı, in the spec's order; main KPI: Tahsil
    // Edilen / Vadesi Gelen Alacak (Tahsilat Oranı).
    count('assignedFileCount', 'Atanan Dosya'),
    money('dueAmount', 'Vadesi Gelen Alacak'),
    money('collectedAmount', 'Tahsil Edilen'),
    { key: 'kpi', header: 'Tahsilat Oranı', align: 'right', width: 0.9, cell: (row) => ({ kind: 'ratio', value: num(row, 'kpi') }) },
    count('interactionCount', 'Yapılan Görüşme'),
    count('promisesTaken', 'Alınan Ödeme Sözü'),
    count('promisesKept', 'Tutulan Ödeme Sözü'),
    count('promisesBroken', 'Tutulmayan Ödeme Sözü'),
    count('recoveredFileCount', 'Gecikmeden Kurtarılan Dosya'),
  ],
  // §32 Şube Performansı — one row per branch, then the total (branchId null).
  BRANCH_PERFORMANCE: [
    branchColumn('Şube', 'Genel Toplam'),
    money('dueAmount', 'Vadesi Gelen'),
    money('collectedAmount', 'Tahsil Edilen'),
    { key: 'collectionRate', header: 'Tahsilat Oranı', align: 'right', width: 0.9, cell: (row) => ({ kind: 'ratio', value: num(row, 'collectionRate') }) },
    money('overdueAmount', 'Gecikmiş Alacak'),
    money('overdue30PlusAmount', '30+ Gün Gecikmiş'),
    money('legalAmount', 'Hukuki Takip'),
    money('restructuredAmount', 'Yapılandırılmış Borç'),
  ],
  // §20 classes (Sistem Ayarları), then the total (code null).
  OVERDUE_CLASSES: [
    {
      key: 'code',
      header: 'Gecikme Sınıfı',
      align: 'left',
      width: 1.6,
      cell: (row) => {
        const c = str(row, 'code');
        return text(c === null ? 'Toplam' : `${AGING_CLASS_NAMES[c] ?? c} (${str(row, 'rangeLabel') ?? ''})`);
      },
    },
    count('fileCount', 'Dosya Sayısı'),
    count('installmentCount', 'Taksit'),
    money('amount', 'Tutar'),
  ],
  // getMonthlySummary: one row per month ("2026-10"), month null = total.
  // The client's five columns, in their order and wording.
  MONTHLY_SUMMARY: [
    {
      key: 'month',
      header: 'Ay',
      align: 'left',
      width: 1.2,
      cell: (row) => {
        const m = str(row, 'month');
        return text(m === null ? 'Toplam' : formatMonthTr(m));
      },
    },
    money('newDebtAmount', 'Toplam Borçlandırma'),
    money('expectedAmount', 'Alınması Gereken'),
    money('collectedAmount', 'Alınan'),
    money('uncollectedAmount', 'Alınamayan'),
    count('activeFileCount', 'Aktif Dosya'),
  ],
  // getDebtAdjustmentReport: one row per approved reduction / write-off,
  // then a total row (kind null).
  DEBT_ADJUSTMENTS: [
    { key: 'decidedAt', header: 'Onay Tarihi', align: 'left', width: 0.9, cell: (row) => ({ kind: 'date', date: toDate(row['decidedAt']) }) },
    { key: 'fileNo', header: 'Dosya No', align: 'left', width: 1, cell: (row) => text(str(row, 'fileNo') ?? (row['kind'] === null ? 'Toplam' : EMPTY_CELL_TEXT)) },
    branchColumn('Şube', EMPTY_CELL_TEXT),
    {
      key: 'kind',
      header: 'İşlem',
      align: 'left',
      width: 0.9,
      cell: (row) => {
        const k = str(row, 'kind');
        return text(k === null ? EMPTY_CELL_TEXT : (DEBT_ADJUSTMENT_KIND_LABELS[k] ?? k));
      },
    },
    money('amount', 'Tutar'),
    { key: 'requestedByName', header: 'Talep Eden', align: 'left', width: 1.2, cell: (row) => text(str(row, 'requestedByName') ?? EMPTY_CELL_TEXT) },
    { key: 'approvedByName', header: 'Onaylayan', align: 'left', width: 1.2, cell: (row) => text(str(row, 'approvedByName') ?? EMPTY_CELL_TEXT) },
    { key: 'reason', header: 'Gerekçe', align: 'left', width: 2.2, cell: (row) => text(str(row, 'reason') ?? EMPTY_CELL_TEXT) },
  ],
  // GET /statements/export: the statement's own lines, in order.
  ACCOUNT_STATEMENT: [
    { key: 'entryDate', header: 'Tarih', align: 'left', width: 0.8, cell: (row) => ({ kind: 'date', date: toDate(row['entryDate']) }) },
    { key: 'label', header: 'İşlem', align: 'left', width: 1.1, cell: (row) => text(str(row, 'label') ?? EMPTY_CELL_TEXT) },
    { key: 'description', header: 'Açıklama', align: 'left', width: 2.6, cell: (row) => text(str(row, 'description') ?? EMPTY_CELL_TEXT) },
    money('debit', 'Borç'),
    money('credit', 'Alacak'),
    money('runningBalance', 'Bakiye'),
  ],
};

export const reportColumns = (reportType: RenderableReportType): readonly ReportColumn[] => COLUMNS[reportType];

export const rowEmphasis = (reportType: RenderableReportType, row: ReportRow): RowEmphasis => {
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
    case 'BRANCH_PERFORMANCE':
      return row['branchId'] === null ? 'total' : 'none';
    case 'OVERDUE_CLASSES':
      return row['code'] === null ? 'total' : 'none';
    case 'MONTHLY_SUMMARY':
      return row['month'] === null ? 'total' : 'none';
    case 'DEBT_ADJUSTMENTS':
      return row['kind'] === null ? 'total' : 'none';
    case 'ACCOUNT_STATEMENT':
      return 'none';
  }
};

// ══════════ Row order ══════════
// The report queries return rows in id / code order (GROUPING SETS output,
// uuids, bucket codes alphabetically: CRITICAL, EARLY, FOLLOW_UP…). Shown
// as-is, a month's grand total lands between branch rows and aging groups
// read "Kritik, Erken, Takip". Readers get: by period; within it, branches,
// then staff, methods, accounts, the total last; names in Turkish order;
// aging groups from youngest to oldest with each branch's subtotal after
// them; the all-branches total at the end.
const DIMENSION_RANK: Readonly<Record<string, number>> = { BRANCH: 0, STAFF: 1, METHOD: 2, ACCOUNT: 3, TOTAL: 4 };
const BUCKET_RANK: Readonly<Record<string, number>> = { NOT_DUE: -1, EARLY: 0, FOLLOW_UP: 1, SERIOUS: 2, CRITICAL: 3, LEGAL_CANDIDATE: 4 };
const byTurkish = (a: string, b: string): number => a.localeCompare(b, 'tr');
const nullsLast = (a: unknown, b: unknown): number => (a === null && b !== null ? 1 : b === null && a !== null ? -1 : 0);

const branchLabel = (row: ReportRow, lookups: ReportLookups): string =>
  str(row, 'branchName') ?? lookups.branchName(str(row, 'branchId')) ?? '';

const collectionLabel = (row: ReportRow, lookups: ReportLookups): string => {
  switch (row['dimension']) {
    case 'BRANCH':
      return lookups.branchName(str(row, 'branchId')) ?? '';
    case 'STAFF':
      return lookups.staffName(str(row, 'staffId')) ?? '';
    case 'METHOD':
      return PAYMENT_METHOD_LABELS[str(row, 'method') ?? ''] ?? '';
    case 'ACCOUNT':
      return str(row, 'accountId') ?? '';
    default:
      return '';
  }
};

const time = (v: unknown): number => toDate(v)?.getTime() ?? 0;

export const orderReportRows = (reportType: RenderableReportType, rows: readonly ReportRow[], lookups: ReportLookups): ReportRow[] => {
  const sorted = [...rows];
  switch (reportType) {
    case 'COLLECTION_REPORT':
      return sorted.sort(
        (a, b) =>
          time(a['period']) - time(b['period']) ||
          (DIMENSION_RANK[String(a['dimension'])] ?? 9) - (DIMENSION_RANK[String(b['dimension'])] ?? 9) ||
          byTurkish(collectionLabel(a, lookups), collectionLabel(b, lookups)),
      );
    case 'AGING_REPORT':
      return sorted.sort(
        (a, b) =>
          nullsLast(a['branchId'], b['branchId']) ||
          byTurkish(branchLabel(a, lookups), branchLabel(b, lookups)) ||
          nullsLast(a['bucket'], b['bucket']) ||
          (BUCKET_RANK[String(a['bucket'])] ?? 9) - (BUCKET_RANK[String(b['bucket'])] ?? 9),
      );
    case 'FINANCIAL_SUMMARY':
    case 'CASH_FLOW':
      return sorted.sort((a, b) => nullsLast(a['branchId'], b['branchId']) || byTurkish(branchLabel(a, lookups), branchLabel(b, lookups)));
    case 'STAFF_PERFORMANCE':
      return sorted.sort((a, b) => byTurkish(str(a, 'staffName') ?? '', str(b, 'staffName') ?? ''));
    case 'BRANCH_PERFORMANCE':
      return sorted.sort((a, b) => nullsLast(a['branchId'], b['branchId']) || byTurkish(branchLabel(a, lookups), branchLabel(b, lookups)));
    case 'OVERDUE_CLASSES':
      // Already in class order (mildest first); the total last.
      return sorted.sort((a, b) => nullsLast(a['code'], b['code']));
    case 'MONTHLY_SUMMARY':
      // "YYYY-MM" sorts chronologically as text; the total row last.
      return sorted.sort((a, b) => nullsLast(a['month'], b['month']) || (str(a, 'month') ?? '').localeCompare(str(b, 'month') ?? ''));
    case 'DEBT_ADJUSTMENTS':
      // Oldest first, the total row last.
      return sorted.sort((a, b) => nullsLast(a['kind'], b['kind']) || time(a['decidedAt']) - time(b['decidedAt']));
    case 'ACCOUNT_STATEMENT':
      // Already in ledger order (the running balance depends on it).
      return sorted;
  }
};

// A cell as display text — the web table and the PDF.
export const cellText = (cell: ReportCell): string => {
  switch (cell.kind) {
    case 'text':
      return cell.text;
    case 'money':
      return cell.minor === null ? EMPTY_CELL_TEXT : formatMinorUnits(cell.minor, 'TRY');
    case 'count':
      return cell.value === null ? EMPTY_CELL_TEXT : formatCount(cell.value);
    case 'ratio':
      return cell.value === null ? EMPTY_CELL_TEXT : formatRatio(cell.value);
    case 'date':
      return cell.date === null ? EMPTY_CELL_TEXT : formatDateTr(cell.date);
  }
};
