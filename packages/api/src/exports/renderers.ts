import { createRequire } from 'node:module';

import {
  cellText,
  formatMinorUnitsPlain,
  minorUnitsToPlainDecimal,
  orderReportRows,
  reportColumns,
  reportHighlights,
  rowEmphasis,
  type ReportCell,
  type Highlight,
  type ReportColumn,
  type ReportLookups,
  type ReportRow,
  type RenderableReportType,
  type RowEmphasis,
} from '@alacak-takip/shared';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

// §16 — report files, rendered by the report-export worker. Every report
// goes through the shared report columns (@alacak-takip/shared — the same
// ones the web table uses): Turkish headers, branch and staff names instead
// of ids, amounts in lira rather than raw kuruş, roll-up rows emphasised.
// Each format presents a cell its own way:
//   PDF   — a branded, paged report in IBM Plex Sans (the PDF standard
//           fonts cannot draw ş, ğ, ı, İ or ₺): summary cards, a grouped
//           table with the unit in the header ("Aktif Borç (₺)");
//   Excel — real numbers with ₺ / % / date formats, so they can be summed;
//   CSV   — ";"-separated, decimal comma, UTF-8 with BOM: how a Turkish-
//           locale Excel opens a CSV into columns and reads the numbers.
export type { ReportRow };

export type ReportDocument = {
  reportType: RenderableReportType;
  title: string;
  // What the report covers, shown under the title: period, scope,
  // generation time — { label: 'Dönem', value: '01.09.2026 – 30.09.2026' }.
  meta: ReadonlyArray<{ label: string; value: string }>;
  rows: readonly ReportRow[];
  lookups: ReportLookups;
};

export const NO_DATA_TEXT = 'Seçilen filtreler için veri bulunamadı.';

const cellsOf = (doc: ReportDocument): { columns: readonly ReportColumn[]; body: Array<{ cells: ReportCell[]; emphasis: RowEmphasis }> } => {
  const columns = reportColumns(doc.reportType);
  return {
    columns,
    body: orderReportRows(doc.reportType, doc.rows, doc.lookups).map((row) => ({
      cells: columns.map((c) => c.cell(row, doc.lookups)),
      emphasis: rowEmphasis(doc.reportType, row),
    })),
  };
};

// ══════════ Excel ══════════
const EXCEL_SHEET_NAME_MAX = 31; // Excel's own hard limit
// Characters Excel refuses in a sheet name.
const sheetName = (title: string): string => title.replace(/[\\/?*[\]:]/g, '-').slice(0, EXCEL_SHEET_NAME_MAX);

const MONEY_FORMAT = '#,##0.00 "₺"';
const COUNT_FORMAT = '#,##0';
const RATIO_FORMAT = '0.0%';
const DATE_FORMAT = 'dd.mm.yyyy';

// An İstanbul calendar date as the UTC-midnight Date Excel stores for it,
// so the sheet shows the same day the office sees.
const istanbulCalendarDate = (d: Date): Date => {
  const [day = 1, month = 1, year = 1970] = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Istanbul' })
    .format(d)
    .split('.')
    .map(Number);
  return new Date(Date.UTC(year, month - 1, day));
};

// A spreadsheet number is a double, the one place an amount leaves bigint:
// built from the exact decimal text and exact for any amount below 2^53
// kuruş (≈ 90 trillion ₺). Beyond that it is written as text, never rounded.
const MAX_EXACT_MINOR = BigInt(Number.MAX_SAFE_INTEGER);
const excelValue = (cell: ReportCell): { value: ExcelJS.CellValue; numFmt?: string } => {
  switch (cell.kind) {
    case 'text':
      return { value: cell.text };
    case 'money':
      if (cell.minor === null) return { value: null };
      if (cell.minor > MAX_EXACT_MINOR || cell.minor < -MAX_EXACT_MINOR) return { value: cellText(cell) };
      return { value: Number(minorUnitsToPlainDecimal(cell.minor).replace(',', '.')), numFmt: MONEY_FORMAT };
    case 'count':
      return cell.value === null ? { value: null } : { value: cell.value, numFmt: COUNT_FORMAT };
    case 'ratio':
      return cell.value === null ? { value: null } : { value: cell.value, numFmt: RATIO_FORMAT };
    case 'date':
      return cell.date === null ? { value: null } : { value: istanbulCalendarDate(cell.date), numFmt: DATE_FORMAT };
  }
};

export const buildExcelWorkbook = async (doc: ReportDocument): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'TAKSİT TAKİP SİSTEMİ';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(sheetName(doc.title));
  const { columns, body } = cellsOf(doc);

  sheet.addRow([doc.title]).font = { bold: true, size: 14 };
  for (const { label, value } of doc.meta) sheet.addRow([`${label}: ${value}`]).font = { color: { argb: 'FF64748B' } };
  sheet.addRow([]);

  if (body.length === 0) {
    sheet.addRow([NO_DATA_TEXT]);
  } else {
    const header = sheet.addRow(columns.map((c) => c.header));
    header.font = { bold: true };
    header.eachCell((cell, i) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FF94A3B8' } } };
      cell.alignment = { horizontal: columns[i - 1]?.align === 'right' ? 'right' : 'left', vertical: 'middle' };
    });
    for (const { cells, emphasis } of body) {
      const row = sheet.addRow(cells.map(() => null));
      cells.forEach((cell, i) => {
        const target = row.getCell(i + 1);
        const { value, numFmt } = excelValue(cell);
        target.value = value;
        if (numFmt) target.numFmt = numFmt;
        target.alignment = { horizontal: columns[i]?.align === 'right' ? 'right' : 'left' };
      });
      if (emphasis !== 'none') {
        row.font = { bold: true };
        row.eachCell({ includeEmpty: true }, (c) => {
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: emphasis === 'total' ? 'FFE2E8F0' : 'FFF1F5F9' } };
        });
      }
    }
    // Header stays in view; filter arrows on it.
    sheet.views = [{ state: 'frozen', ySplit: header.number }];
    sheet.autoFilter = { from: { row: header.number, column: 1 }, to: { row: header.number, column: columns.length } };
  }
  columns.forEach((c, i) => {
    sheet.getColumn(i + 1).width = Math.round(12 * c.width + 6);
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
};

// ══════════ CSV ══════════
// ";" separators and a decimal comma: a Turkish-locale Excel splits a CSV
// on ";" and reads "405700,00" as a number (a ","-separated file opens as
// one column). UTF-8 with a byte-order mark so Turkish letters survive; CRLF
// line endings; RFC 4180 quoting.
//
// Formula injection: a spreadsheet treats a cell starting with = + - @ (or
// tab / carriage return) as a formula, so a name like "=HYPERLINK(...)"
// would run when an accountant opens the export. Such text is prefixed with
// an apostrophe (OWASP's advice). Numbers are left alone — a negative amount
// like -1500,50 is data, not a formula — so only values that are not plain
// numbers get the prefix.
const CSV_SEPARATOR = ';';
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+([.,]\d+)?$/;

export const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : typeof value === 'bigint' ? value.toString() : String(value);
  if (typeof value === 'string' && FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) {
    text = `'${text}`;
  }
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const RATIO_DECIMAL = new Intl.NumberFormat('tr-TR', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 });
const COUNT_PLAIN = new Intl.NumberFormat('tr-TR', { useGrouping: false, maximumFractionDigits: 0 });

const csvValue = (cell: ReportCell): string => {
  switch (cell.kind) {
    case 'text':
      return csvCell(cell.text);
    case 'money':
      return cell.minor === null ? '' : minorUnitsToPlainDecimal(cell.minor);
    case 'count':
      return cell.value === null ? '' : COUNT_PLAIN.format(cell.value);
    case 'ratio':
      return cell.value === null ? '' : RATIO_DECIMAL.format(cell.value * 100);
    case 'date':
      return cell.date === null ? '' : cellText(cell);
  }
};

// Units move into the header, so the cells stay plain numbers.
const csvHeader = (column: ReportColumn, sample: ReportCell | undefined): string => {
  const unit = sample?.kind === 'money' ? ' (₺)' : sample?.kind === 'ratio' ? ' (%)' : '';
  return csvCell(`${column.header}${unit}`);
};

export const buildCsv = (doc: ReportDocument): Buffer => {
  const BOM = '﻿';
  const { columns, body } = cellsOf(doc);
  if (body.length === 0) {
    return Buffer.from(`${BOM}${NO_DATA_TEXT}\r\n`, 'utf8');
  }
  const first = body[0]?.cells ?? [];
  const lines = [
    columns.map((c, i) => csvHeader(c, first[i])).join(CSV_SEPARATOR),
    ...body.map(({ cells }) => cells.map(csvValue).join(CSV_SEPARATOR)),
  ];
  return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
};

// ══════════ PDF ══════════
// IBM Plex Sans (@ibm/plex-sans, pinned — OFL, free to embed; every Turkish
// letter and ₺, digits of equal width so amounts line up in columns). The
// WOFF build: fontkit, which PDFKit embeds fonts with, fails on WOFF2.
const require = createRequire(import.meta.url);
const plex = (weight: string): string => require.resolve(`@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-${weight}.woff`);
const FONT = { regular: plex('Regular'), medium: plex('Medium'), semibold: plex('SemiBold'), bold: plex('Bold') } as const;
type FontName = keyof typeof FONT;

// Slate neutrals and one emerald accent — the web app's palette.
const INK = '#0F172A';
const BODY = '#1E293B';
const MUTED = '#64748B';
const FAINT = '#94A3B8';
const RULE = '#E2E8F0';
const RULE_STRONG = '#CBD5E1';
const TOTAL_FILL = '#F1F5F9';
const ACCENT = '#10B981';
const NEGATIVE = '#BE123C';

const PAGE_MARGIN = 40;
const BAND_HEIGHT = 34;
const FOOTER_SPACE = 34;
const CELL_PAD_X = 6;
const CELL_PAD_Y = 6;
const BODY_SIZE = 8.5;
const LABEL_SIZE = 6.5;

export const CONFIDENTIALITY_NOTICE =
  'Gizli — yalnızca kurum içi kullanım içindir. İçerdiği kişisel veriler 6698 sayılı KVKK kapsamında korunur.';

const upper = (text: string): string => text.toLocaleUpperCase('tr-TR');

// Table text: amounts without the ₺ — the unit is in the column header.
const pdfCellText = (cell: ReportCell): string => (cell.kind === 'money' && cell.minor !== null ? formatMinorUnitsPlain(cell.minor) : cellText(cell));
const pdfHeader = (column: ReportColumn, sample: ReportCell | undefined, grouped: boolean): string => {
  const base = grouped && column.shortHeader ? column.shortHeader : column.header;
  return sample?.kind === 'money' ? `${base} (₺)` : base;
};

export const buildPdfReport = async (doc: ReportDocument): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ margin: PAGE_MARGIN, size: 'A4', layout: 'landscape', bufferPages: true, info: { Title: doc.title, Creator: 'TAKSİT TAKİP SİSTEMİ' } });
    const chunks: Buffer[] = [];
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    for (const [name, file] of Object.entries(FONT)) pdf.registerFont(name, file);

    const W = pdf.page.width;
    const H = pdf.page.height;
    const left = PAGE_MARGIN;
    const usable = W - 2 * PAGE_MARGIN;
    const bottom = H - PAGE_MARGIN - FOOTER_SPACE;
    const font = (name: FontName, size: number, color: string): PDFKit.PDFDocument => pdf.font(name).fontSize(size).fillColor(color);

    // ── Brand band, on every page ──
    const drawBand = (): void => {
      pdf.rect(0, 0, W, BAND_HEIGHT).fill(INK);
      pdf.roundedRect(left, (BAND_HEIGHT - 12) / 2, 12, 12, 3).fill(ACCENT);
      font('semibold', 10, '#FFFFFF').text('TAKSİT TAKİP SİSTEMİ', left + 19, BAND_HEIGHT / 2 - 6.5, { lineBreak: false });
      font('medium', LABEL_SIZE, FAINT).text('GİZLİ · KURUM İÇİ', left, BAND_HEIGHT / 2 - 3.5, { width: usable, align: 'right', characterSpacing: 0.8, lineBreak: false });
    };
    drawBand();

    // ── Title and what the report covers ──
    let y = BAND_HEIGHT + 24;
    font('bold', 20, INK).text(doc.title, left, y, { lineBreak: false });
    y += 32;
    let x = left;
    for (const { label, value } of doc.meta) {
      font('medium', LABEL_SIZE, MUTED);
      const labelText = upper(label);
      font('regular', 9, BODY);
      const w = Math.max(pdf.font('medium').fontSize(LABEL_SIZE).widthOfString(labelText, { characterSpacing: 0.6 }), pdf.font('regular').fontSize(9).widthOfString(value));
      font('medium', LABEL_SIZE, MUTED).text(labelText, x, y, { characterSpacing: 0.6, lineBreak: false });
      font('regular', 9, BODY).text(value, x, y + 10, { lineBreak: false });
      x += w + 28;
    }
    y += 34;

    // ── Summary cards ──
    const highlights: Highlight[] = reportHighlights(doc.reportType, doc.rows);
    if (highlights.length > 0) {
      const gap = 12;
      const cardH = 62;
      const cardW = (usable - gap * (highlights.length - 1)) / highlights.length;
      highlights.forEach((h, i) => {
        const cx = left + i * (cardW + gap);
        pdf.roundedRect(cx, y, cardW, cardH, 6).lineWidth(0.8).strokeColor(RULE).stroke();
        font('medium', LABEL_SIZE, MUTED).text(upper(h.label), cx + 12, y + 11, { width: cardW - 24, characterSpacing: 0.6, lineBreak: false });
        font('semibold', 16, h.tone === 'negative' ? NEGATIVE : INK).text(cellText(h.cell), cx + 12, y + 23, { width: cardW - 24, lineBreak: false });
        if (h.note) font('regular', 7.5, MUTED).text(h.note, cx + 12, y + 44, { width: cardW - 24, lineBreak: false });
      });
      y += cardH + 22;
    }

    const { columns, body } = cellsOf(doc);
    if (body.length === 0) {
      pdf.roundedRect(left, y, usable, 56, 6).fill(TOTAL_FILL);
      font('regular', 10, MUTED).text(NO_DATA_TEXT, left, y + 22, { width: usable, align: 'center' });
    } else {
      const totalWeight = columns.reduce((s, c) => s + c.width, 0);
      const widths = columns.map((c) => (usable * c.width) / totalWeight);
      const xs = widths.map((_, i) => left + widths.slice(0, i).reduce((s, w) => s + w, 0));
      const grouped = columns.some((c) => c.group);
      const sample = body[0]?.cells ?? [];
      const headers = columns.map((c, i) => upper(pdfHeader(c, sample[i], grouped)));
      const alignOf = (i: number): 'left' | 'right' => (columns[i]?.align === 'right' ? 'right' : 'left');

      const textHeight = (texts: readonly string[], name: FontName, size: number, spacing = 0): number => {
        pdf.font(name).fontSize(size);
        return Math.max(...texts.map((t, i) => pdf.heightOfString(t, { width: (widths[i] ?? 0) - 2 * CELL_PAD_X, characterSpacing: spacing })));
      };

      // Header: an optional group row ("DOSYA" over its columns), then the
      // column labels, then a firm rule.
      const drawHeader = (): void => {
        if (grouped) {
          let i = 0;
          while (i < columns.length) {
            const group = columns[i]?.group;
            let j = i;
            while (j + 1 < columns.length && group && columns[j + 1]?.group === group) j++;
            if (group) {
              const gx = xs[i] ?? left;
              const gw = (xs[j] ?? left) + (widths[j] ?? 0) - gx;
              font('medium', LABEL_SIZE, MUTED).text(upper(group), gx + CELL_PAD_X, y, { width: gw - 2 * CELL_PAD_X, align: 'center', characterSpacing: 0.6, lineBreak: false });
              pdf.moveTo(gx + CELL_PAD_X, y + 11).lineTo(gx + gw - CELL_PAD_X, y + 11).lineWidth(0.6).strokeColor(RULE_STRONG).stroke();
            }
            i = j + 1;
          }
          y += 16;
        }
        const h = textHeight(headers, 'medium', LABEL_SIZE, 0.5) + 2 * CELL_PAD_Y;
        headers.forEach((t, i) => {
          font('medium', LABEL_SIZE, MUTED).text(t, (xs[i] ?? left) + CELL_PAD_X, y + CELL_PAD_Y, { width: (widths[i] ?? 0) - 2 * CELL_PAD_X, align: alignOf(i), characterSpacing: 0.5 });
        });
        y += h;
        pdf.moveTo(left, y).lineTo(left + usable, y).lineWidth(1).strokeColor(INK).stroke();
      };
      drawHeader();

      for (const { cells, emphasis } of body) {
        const texts = cells.map(pdfCellText);
        const name: FontName = emphasis === 'none' ? 'regular' : 'semibold';
        const h = textHeight(texts, name, BODY_SIZE) + 2 * CELL_PAD_Y;
        if (y + h > bottom) {
          pdf.addPage();
          drawBand();
          y = BAND_HEIGHT + 22;
          drawHeader(); // every page opens with the column headers
        }
        if (emphasis === 'total') {
          pdf.rect(left, y, usable, h).fill(TOTAL_FILL);
          pdf.moveTo(left, y).lineTo(left + usable, y).lineWidth(0.8).strokeColor(INK).stroke();
        }
        texts.forEach((t, i) => {
          font(name, BODY_SIZE, emphasis === 'none' ? BODY : INK).text(t, (xs[i] ?? left) + CELL_PAD_X, y + CELL_PAD_Y, { width: (widths[i] ?? 0) - 2 * CELL_PAD_X, align: alignOf(i) });
        });
        y += h;
        if (emphasis !== 'total') pdf.moveTo(left, y).lineTo(left + usable, y).lineWidth(0.5).strokeColor(RULE).stroke();
      }
    }

    // ── Footer on every page: confidentiality, and where you are ──
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      // Text inside the bottom margin would make PDFKit open a new, empty
      // page; the footer lives there, so the margin is lifted while it is
      // written.
      pdf.page.margins.bottom = 0;
      const fy = H - PAGE_MARGIN - 10;
      pdf.moveTo(left, fy - 8).lineTo(left + usable, fy - 8).lineWidth(0.5).strokeColor(RULE).stroke();
      font('regular', 6.5, FAINT).text(CONFIDENTIALITY_NOTICE, left, fy, { width: usable * 0.72, lineBreak: false });
      font('medium', 7, MUTED).text(`${doc.title} · Sayfa ${i - range.start + 1} / ${range.count}`, left, fy, { width: usable, align: 'right', lineBreak: false });
    }
    pdf.end();
  });
