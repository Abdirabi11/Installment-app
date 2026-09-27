import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

// §16 — generic tabular renderers. Every report row shape here is a flat
// object with different keys per report type, so rather than hand-build a
// bespoke layout per (reportType × format) combination — ten renderers for
// five reports and two formats — one column-from-keys renderer covers all
// of them. Bespoke per-report layouts (logos, section headers, chart
// pages) are a presentation-polish concern the sprint didn't ask for.
export type ReportRow = Record<string, unknown>;

const EXCEL_SHEET_NAME_MAX = 31; // Excel's own hard limit

export const buildExcelWorkbook = async (title: string, rows: readonly ReportRow[]): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Alacak Takip';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(title.slice(0, EXCEL_SHEET_NAME_MAX));

  if (rows.length === 0) {
    sheet.addRow(['No data for the selected filters']);
  } else {
    const columns = Object.keys(rows[0] as ReportRow);
    sheet.columns = columns.map((key) => ({ header: key, key, width: 22 }));
    for (const row of rows) {
      sheet.addRow(row);
    }
    sheet.getRow(1).font = { bold: true };
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
};

// ══════════ CSV (RFC 4180) ══════════
// UTF-8 with a byte-order mark, so Excel opens Turkish characters correctly;
// CRLF line endings; every field quoted if it contains a delimiter, quote or
// newline.
//
// Formula injection: a spreadsheet treats a cell starting with = + - @ (or
// tab / carriage return) as a formula, so a customer named "=HYPERLINK(...)"
// would run when an accountant opens the export. Such text is prefixed with
// an apostrophe (OWASP's advice). Numbers are left alone — a negative amount
// like -1500 is data, not a formula — so only values that are not plain
// numbers get the prefix.
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : typeof value === 'bigint' ? value.toString() : String(value);
  if (typeof value === 'string' && FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const buildCsv = (rows: readonly ReportRow[]): Buffer => {
  const BOM = '\uFEFF';
  if (rows.length === 0) {
    return Buffer.from(`${BOM}No data for the selected filters\r\n`, 'utf8');
  }
  const columns = Object.keys(rows[0] as ReportRow);
  const lines = [columns.map(csvCell).join(','), ...rows.map((row) => columns.map((c) => csvCell(row[c])).join(','))];
  return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
};

export const buildPdfReport = async (title: string, rows: readonly ReportRow[]): Promise<Buffer> => {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4', layout: 'landscape' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).text(title, { underline: true });
    doc.moveDown();

    if (rows.length === 0) {
      doc.fontSize(11).text('No data for the selected filters.');
    } else {
      const columns = Object.keys(rows[0] as ReportRow);
      doc.fontSize(9).font('Helvetica-Bold').text(columns.join('   |   '));
      doc.moveDown(0.5).font('Helvetica');
      for (const row of rows) {
        doc.text(columns.map((c) => String(row[c] ?? '')).join('   |   '));
      }
    }

    doc.end();
  });
};
