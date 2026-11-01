import {
  describeStatementChange,
  formatDateTr,
  REPORT_TYPE_LABELS,
  STATEMENT_ENTRY_LABELS,
  type StatementExportQueryInput,
  type StatementQueryInput,
} from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { prisma } from '../db.js';
import { buildExcelWorkbook, buildPdfReport, type ReportDocument } from '../exports/renderers.js';
import { getAccountStatement } from '../repositories/sql/statement.repository.js';
import { UnauthorizedError } from '../security/errors.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const getStatementHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { customerId, fileId } = req.query as unknown as StatementQueryInput;
  const lines = await getAccountStatement(auth, customerId, fileId);
  res.status(200).json({ customerId, fileId: fileId ?? null, lines });
};

// GET /statements/export — the Ekstre as PDF or Excel (§19, §41.15), the
// same lines as GET /statements (same §13.1 scope, same order, same running
// balance), rendered by the report renderers. A change-request line carries
// talep eden, onaylayan and gerekçe in its description. Synchronous: one
// customer's statement is small; reportRateLimiter throttles it like an
// export.
const GENERATED_AT = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

export const exportStatementHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { customerId, fileId, format } = req.query as unknown as StatementExportQueryInput;
  const now = new Date();
  const lines = await getAccountStatement(auth, customerId, fileId);
  const [customer, file] = await Promise.all([
    prisma.customer.findUniqueOrThrow({ where: { id: customerId }, select: { customerNo: true, fullName: true } }),
    fileId ? prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId }, select: { fileNo: true } }) : null,
  ]);
  const doc: ReportDocument = {
    reportType: 'ACCOUNT_STATEMENT',
    title: REPORT_TYPE_LABELS.ACCOUNT_STATEMENT,
    meta: [
      { label: 'Müşteri', value: `${customer.fullName} (${customer.customerNo})` },
      { label: 'Kapsam', value: file ? `Dosya ${file.fileNo}` : 'Tüm dosyalar' },
      { label: 'Oluşturulma', value: GENERATED_AT.format(now) },
    ],
    rows: lines.map((l) => ({
      entryDate: l.entryDate,
      label: l.change?.label ?? STATEMENT_ENTRY_LABELS[l.entryType] ?? l.entryType,
      description: l.change ? describeStatementChange(l.change) : l.description,
      debit: l.debit,
      credit: l.credit,
      runningBalance: l.runningBalance,
    })),
    lookups: { branchName: () => null, staffName: () => null },
  };
  const buffer = format === 'PDF' ? await buildPdfReport(doc) : await buildExcelWorkbook(doc);
  const name = `Hesap Ekstresi ${file?.fileNo ?? customer.customerNo} ${formatDateTr(now).replace(/\./g, '-')}.${format === 'PDF' ? 'pdf' : 'xlsx'}`;
  res.setHeader('Content-Type', format === 'PDF' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.status(200).send(buffer);
};
