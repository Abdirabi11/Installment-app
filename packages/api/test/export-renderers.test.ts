import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { buildCsv, buildExcelWorkbook, buildPdfReport, NO_DATA_TEXT, type ReportDocument } from '../src/exports/renderers.js';

// The report files' content (renderers.ts), without the queue or storage
// around them: Turkish headers, names instead of ids, lira instead of raw
// kuruş, Turkish letters that survive, and a CSV a Turkish Excel opens in
// columns. Each assertion is one of the bugs the Beta audit found.

const BRANCH_A = '11111111-1111-4111-8111-111111111111';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const names: Record<string, string> = { [BRANCH_A]: 'Ataşehir Şubesi', [BRANCH_B]: 'İstwest Şubesi' };
const lookups: ReportDocument['lookups'] = { branchName: (id) => (id ? (names[id] ?? null) : null), staffName: () => null };

// 26.000,00 ₺ overdue in Ataşehir — stored as 2600000 kuruş.
const aging = (rows: ReportDocument['rows'] = [
  { branchId: BRANCH_A, bucket: 'FOLLOW_UP', fileCount: 3, installmentCount: 4, totalOverdueAmount: '2600000' },
  { branchId: BRANCH_A, bucket: null, fileCount: 3, installmentCount: 4, totalOverdueAmount: '2600000' },
]): ReportDocument => ({
  reportType: 'AGING_REPORT',
  title: 'Yaşlandırma Raporu',
  subtitle: ['30.09.2026 itibarıyla', 'Tüm şubeler', 'Oluşturulma: 30.09.2026 14:05'],
  rows,
  lookups,
});

const pdfPages = (pdf: Buffer): number => (pdf.toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? []).length;

describe('CSV', () => {
  it('is ";"-separated with Turkish headers, the branch name, and lira with a decimal comma', () => {
    const text = buildCsv(aging()).toString('utf8');
    expect(text.startsWith('﻿')).toBe(true); // BOM: Excel keeps ş, ğ, İ
    const lines = text.slice(1).trimEnd().split('\r\n');
    expect(lines).toEqual([
      'Şube;Gecikme Grubu;Dosya;Taksit;Gecikmiş Tutar (₺)',
      'Ataşehir Şubesi;Takip (8–30 gün);3;4;26000,00', // not 2600000
      'Ataşehir Şubesi;Şube Toplamı;3;4;26000,00',
    ]);
  });

  it('writes ratios as plain percentages and dates as dd.mm.yyyy', () => {
    const staff = buildCsv({
      reportType: 'STAFF_PERFORMANCE',
      title: 'Personel Performansı',
      subtitle: [],
      rows: [{ staffId: 'x', staffName: 'Zeynep Arslan', branchId: BRANCH_B, dueAmount: '15840000', collectedAmount: '15180000', kpi: 0.958 }],
      lookups,
    }).toString('utf8');
    expect(staff).toContain('Zeynep Arslan;İstwest Şubesi;158400,00;151800,00;95,8');
    const collections = buildCsv({
      reportType: 'COLLECTION_REPORT',
      title: 'Tahsilat Raporu',
      subtitle: [],
      rows: [{ period: new Date('2026-09-01T00:00:00Z'), branchId: null, staffId: null, method: 'CASH', accountId: null, dimension: 'METHOD', collectionCount: 1234, totalAmount: '123456789' }],
      lookups,
    }).toString('utf8');
    expect(collections).toContain('01.09.2026;Ödeme Yöntemi;—;—;Nakit;—;1234;1234567,89');
  });

  it('says so in Turkish when there is nothing to export', () => {
    expect(buildCsv(aging([])).toString('utf8')).toBe(`﻿${NO_DATA_TEXT}\r\n`);
  });
});

describe('row order', () => {
  it('aging groups run youngest to oldest with each branch’s subtotal after them, branches in Turkish order', () => {
    const rows = ['CRITICAL', 'EARLY', null, 'LEGAL_CANDIDATE', 'FOLLOW_UP', 'SERIOUS'].flatMap((bucket) => [
      { branchId: BRANCH_B, bucket, fileCount: 1, installmentCount: 1, totalOverdueAmount: '100' },
      { branchId: BRANCH_A, bucket, fileCount: 1, installmentCount: 1, totalOverdueAmount: '100' },
    ]);
    const groups = buildCsv(aging(rows)).toString('utf8').slice(1).trimEnd().split('\r\n').slice(1).map((l) => l.split(';').slice(0, 2).join(' / '));
    const order = ['Erken (1–7 gün)', 'Takip (8–30 gün)', 'Ciddi (31–60 gün)', 'Kritik (61–90 gün)', 'Hukuki Takip Adayı (91+ gün)', 'Şube Toplamı'];
    expect(groups).toEqual([...order.map((g) => `Ataşehir Şubesi / ${g}`), ...order.map((g) => `İstwest Şubesi / ${g}`)]);
  });

  it('a collection report reads by month: branches, staff, methods, accounts — the month’s total last', () => {
    const month = (d: string) => new Date(`${d}T00:00:00Z`);
    const row = (period: string, dimension: string, extra: Record<string, unknown>) => ({
      period: month(period), branchId: null, staffId: null, method: null, accountId: null, dimension, collectionCount: 1, totalAmount: '100', ...extra,
    });
    const csv = buildCsv({
      reportType: 'COLLECTION_REPORT',
      title: 'Tahsilat Raporu',
      subtitle: [],
      rows: [
        row('2026-08-01', 'TOTAL', {}),
        row('2026-07-01', 'METHOD', { method: 'CASH' }),
        row('2026-07-01', 'TOTAL', {}),
        row('2026-07-01', 'BRANCH', { branchId: BRANCH_B }),
        row('2026-07-01', 'BRANCH', { branchId: BRANCH_A }),
      ],
      lookups,
    }).toString('utf8');
    const kinds = csv.slice(1).trimEnd().split('\r\n').slice(1).map((l) => l.split(';').slice(0, 3).join(' '));
    expect(kinds).toEqual(['01.07.2026 Şube Ataşehir Şubesi', '01.07.2026 Şube İstwest Şubesi', '01.07.2026 Ödeme Yöntemi —', '01.07.2026 Genel Toplam —', '01.08.2026 Genel Toplam —']);
  });
});

describe('Excel', () => {
  const read = async (buffer: Buffer): Promise<ExcelJS.Worksheet> => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = wb.worksheets[0];
    if (!sheet) throw new Error('no sheet');
    return sheet;
  };

  it('has a title block, Turkish headers, names, and amounts as real numbers in lira with a ₺ format', async () => {
    const sheet = await read(await buildExcelWorkbook(aging()));
    expect(sheet.name).toBe('Yaşlandırma Raporu');
    expect(sheet.getCell('A1').value).toBe('Yaşlandırma Raporu');
    const headerRow = sheet.getRow(6); // row 1 title, 2–4 subtitle, 5 blank
    expect(headerRow.values).toEqual([undefined, 'Şube', 'Gecikme Grubu', 'Dosya', 'Taksit', 'Gecikmiş Tutar']);
    const first = sheet.getRow(7);
    expect(first.getCell(1).value).toBe('Ataşehir Şubesi');
    expect(first.getCell(2).value).toBe('Takip (8–30 gün)');
    expect(first.getCell(5).value).toBe(26000); // a number an accountant can sum — not "2600000"
    expect(first.getCell(5).numFmt).toBe('#,##0.00 "₺"');
    expect(first.getCell(3).value).toBe(3);
  });

  it('emphasises roll-up rows and keeps the header in view', async () => {
    const sheet = await read(await buildExcelWorkbook(aging()));
    expect(sheet.getRow(8).font?.bold).toBe(true); // "Şube Toplamı"
    expect(sheet.getRow(7).font?.bold).not.toBe(true);
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 6 });
  });

  it('turns characters Excel forbids in sheet names into dashes', async () => {
    const sheet = await read(
      await buildExcelWorkbook({ reportType: 'CASH_FLOW', title: '30/60/90 Nakit Akışı', subtitle: [], rows: [], lookups }),
    );
    expect(sheet.name).toBe('30-60-90 Nakit Akışı');
    expect(sheet.getCell('A3').value).toBe(NO_DATA_TEXT);
  });

  it('never rounds: an amount beyond exact double range is written as text', async () => {
    const huge = '99999999999999999'; // 17 digits of kuruş, above 2^53
    const sheet = await read(await buildExcelWorkbook(aging([{ branchId: BRANCH_A, bucket: 'EARLY', fileCount: 1, installmentCount: 1, totalOverdueAmount: huge }])));
    expect(sheet.getRow(7).getCell(5).value).toBe('999.999.999.999.999,99 ₺');
  });
});

describe('PDF', () => {
  it('embeds DejaVu Sans — the standard PDF fonts cannot draw ş, ğ, ı, İ or ₺ — and not Helvetica', async () => {
    const raw = (await buildPdfReport(aging())).toString('latin1');
    expect(raw.startsWith('%PDF')).toBe(true);
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+DejaVuSans\b/);
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+DejaVuSans-Bold\b/);
    expect(raw).not.toContain('/Helvetica');
  });

  it('one page for a short report — the footer does not spill onto a blank page', async () => {
    expect(pdfPages(await buildPdfReport(aging()))).toBe(1);
    expect(pdfPages(await buildPdfReport(aging([])))).toBe(1);
  });

  it('a long report runs onto more pages instead of off the bottom', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ branchId: i % 2 ? BRANCH_A : BRANCH_B, bucket: 'EARLY', fileCount: i, installmentCount: i, totalOverdueAmount: String(i * 10_000) }));
    expect(pdfPages(await buildPdfReport(aging(many)))).toBeGreaterThan(2);
  });
});
