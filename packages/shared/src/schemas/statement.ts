import { z } from 'zod';

export const statementQuerySchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
});
export type StatementQueryInput = z.infer<typeof statementQuerySchema>;

// GET /statements/export — the Ekstre as a file (§19 "PDF / Excel olarak
// dışarı aktarılabilmelidir", §41.15). Same scope as the statement itself.
export const statementExportQuerySchema = statementQuerySchema.extend({
  format: z.enum(['PDF', 'EXCEL']),
});
export type StatementExportQueryInput = z.infer<typeof statementExportQuerySchema>;

// A statement line that comes from an approved change request (§19: "Vade
// Değişikliği", "Borç Azaltma", "Borç Silme" with talep eden, onaylayan and
// gerekçe). Null on every other line.
export type StatementChangeInfo = {
  kind: 'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'DEBT_WRITE_OFF' | 'COLLECTION_REVERSAL';
  label: string;
  requestId: string | null;
  requestedBy: string | null;
  approvedBy: string | null;
  reason: string | null;
  planVersion: number | null;
};

// The statement's "İşlem" column — the web table and the exported file.
export const STATEMENT_ENTRY_LABELS: Readonly<Record<string, string>> = {
  DEBT: 'Borç',
  COLLECTION: 'Tahsilat',
  REFUND: 'İade',
  WRITE_OFF: 'Borç Silme',
  DISCOUNT: 'Borç Azaltma',
  ADVANCE_IN: 'Alacak (Fazla Ödeme)',
  ADVANCE_APPLIED: 'Alacak Kullanımı',
  REVERSAL: 'Ters Kayıt (İptal)',
  PLAN_CHANGE: 'Vade Değişikliği',
};

// "Talep: … · Onay: … · Gerekçe: …" — a change line's detail, one string.
export const describeStatementChange = (change: StatementChangeInfo): string =>
  [
    change.planVersion !== null ? `Plan v${change.planVersion}` : null,
    change.requestedBy !== null ? `Talep eden: ${change.requestedBy}` : null,
    change.approvedBy !== null ? `Onaylayan: ${change.approvedBy}` : null,
    change.reason !== null ? `Gerekçe: ${change.reason}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
