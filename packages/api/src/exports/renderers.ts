import { createRequire } from 'node:module';

import {
  cellText,
  minorUnitsToPlainDecimal,
  orderReportRows,
  reportColumns,
  rowEmphasis,
  type ReportCell,
  type ReportColumn,
  type ReportLookups,
  type ReportRow,
  type ReportTypeInput,
  type RowEmphasis,
} from '@alacak-takip/shared';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

// §16 — report files, rendered by the report-export worker. Every report
// goes through the shared report columns (@alacak-takip/shared — the same
// ones the web table uses): Turkish headers, branch and staff names instead
// of ids, amounts in lira rather than raw kuruş, roll-up rows emphasised.
// Each format presents a cell its own way:
//   PDF   — "405.700,00 ₺", laid out as a paged table in DejaVu Sans (the
//           PDF standard fonts cannot draw ş, ğ, ı, İ or ₺);
//   Excel — real numbers with ₺ / % / date formats, so they can be summed;
//   CSV   — ";"-separated, decimal comma, UTF-8 with BOM: how a Turkish-
//           locale Excel opens a CSV into columns and reads the numbers.
export type { ReportRow };

export type ReportDocument = {
  reportType: ReportTypeInput;
  title: string;
  // Lines under the title: period, branch/staff filter, generation time.
  subtitle: readonly string[];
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
  workbook.creator = 'Alacak Takip';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(sheetName(doc.title));
  const { columns, body } = cellsOf(doc);

  sheet.addRow([doc.title]).font = { bold: true, size: 14 };
  for (const line of doc.subtitle) sheet.addRow([line]).font = { color: { argb: 'FF64748B' } };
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
// DejaVu Sans (dejavu-fonts-ttf, a pinned dependency — Bitstream Vera
// licence, free to embed): every Turkish letter and ₺.
const require = createRequire(import.meta.url);
const FONT_REGULAR = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const FONT_BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

const PAGE_MARGIN = 36;
const CELL_PAD_X = 5;
const CELL_PAD_Y = 4;
const BODY_SIZE = 8.5;
const COLOR = { text: '#0F172A', muted: '#64748B', header: '#E2E8F0', zebra: '#F8FAFC', subtotal: '#F1F5F9', total: '#E2E8F0', rule: '#CBD5E1' };

export const buildPdfReport = async (doc: ReportDocument): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ margin: PAGE_MARGIN, size: 'A4', layout: 'landscape', bufferPages: true, info: { Title: doc.title, Creator: 'Alacak Takip' } });
    const chunks: Buffer[] = [];
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.registerFont('Body', FONT_REGULAR);
    pdf.registerFont('Bold', FONT_BOLD);

    const left = PAGE_MARGIN;
    const usable = pdf.page.width - 2 * PAGE_MARGIN;
    const bottom = pdf.page.height - PAGE_MARGIN - 18; // room for the footer

    pdf.font('Bold').fontSize(16).fillColor(COLOR.text).text(doc.title, left, PAGE_MARGIN);
    pdf.moveDown(0.3).font('Body').fontSize(9).fillColor(COLOR.muted);
    for (const line of doc.subtitle) pdf.text(line);
    pdf.moveDown(0.8);

    const { columns, body } = cellsOf(doc);
    if (body.length === 0) {
      pdf.font('Body').fontSize(11).fillColor(COLOR.text).text(NO_DATA_TEXT);
    } else {
      const totalWeight = columns.reduce((s, c) => s + c.width, 0);
      const widths = columns.map((c) => (usable * c.width) / totalWeight);

      const rowHeight = (texts: readonly string[], font: 'Body' | 'Bold'): number => {
        pdf.font(font).fontSize(BODY_SIZE);
        return Math.max(...texts.map((t, i) => pdf.heightOfString(t, { width: (widths[i] ?? 0) - 2 * CELL_PAD_X }))) + 2 * CELL_PAD_Y;
      };
      const drawRow = (texts: readonly string[], y: number, h: number, font: 'Body' | 'Bold', fill: string | null): void => {
        if (fill) pdf.rect(left, y, usable, h).fill(fill);
        pdf.font(font).fontSize(BODY_SIZE).fillColor(COLOR.text);
        let x = left;
        texts.forEach((t, i) => {
          const w = widths[i] ?? 0;
          pdf.text(t, x + CELL_PAD_X, y + CELL_PAD_Y, { width: w - 2 * CELL_PAD_X, align: columns[i]?.align === 'right' ? 'right' : 'left' });
          x += w;
        });
        pdf.moveTo(left, y + h).lineTo(left + usable, y + h).lineWidth(0.4).strokeColor(COLOR.rule).stroke();
      };

      const headers = columns.map((c) => c.header);
      const headerHeight = rowHeight(headers, 'Bold');
      let y = pdf.y;
      const drawHeader = (): void => {
        drawRow(headers, y, headerHeight, 'Bold', COLOR.header);
        y += headerHeight;
      };
      drawHeader();

      body.forEach(({ cells, emphasis }, index) => {
        const texts = cells.map(cellText);
        const font = emphasis === 'none' ? 'Body' : 'Bold';
        const h = rowHeight(texts, font);
        if (y + h > bottom) {
          pdf.addPage();
          y = PAGE_MARGIN;
          drawHeader(); // every page opens with the column headers
        }
        const fill = emphasis === 'total' ? COLOR.total : emphasis === 'subtotal' ? COLOR.subtotal : index % 2 === 1 ? COLOR.zebra : null;
        drawRow(texts, y, h, font, fill);
        y += h;
      });
    }

    // Footer on every page: what this is, and where you are in it.
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      // Text inside the bottom margin would make PDFKit open a new, empty
      // page; the footer lives there, so the margin is lifted while it is
      // written.
      pdf.page.margins.bottom = 0;
      pdf
        .font('Body')
        .fontSize(7.5)
        .fillColor(COLOR.muted)
        .text(`Alacak Takip · ${doc.title} · Sayfa ${i - range.start + 1} / ${range.count}`, left, pdf.page.height - PAGE_MARGIN - 8, {
          width: usable,
          align: 'right',
          lineBreak: false,
        });
    }
    pdf.end();
  });
