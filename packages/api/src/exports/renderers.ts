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
