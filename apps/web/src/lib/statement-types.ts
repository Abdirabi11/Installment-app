import type { StatementChangeInfo } from '@alacak-takip/shared';

// Mirrors packages/api/src/repositories/sql/statement.repository.ts's
// StatementLine. Notably has NO currency field even though LedgerEntry has
// one in the DB — getAccountStatement's SELECT never projects it. Callers
// format debit/credit/runningBalance against the *file's* currency
// (ReceivableFileDto.currency), which is the only currency source
// available once a fileId narrows the statement to one file.
export type StatementEntryType =
  | 'DEBT'
  | 'COLLECTION'
  | 'REFUND'
  | 'WRITE_OFF'
  | 'DISCOUNT'
  | 'ADVANCE_IN'
  | 'ADVANCE_APPLIED'
  | 'REVERSAL'
  // Not money: a due-date change (debit and credit 0), shown where it happened.
  | 'PLAN_CHANGE';

export type StatementLine = {
  id: string;
  entryDate: string;
  entryType: StatementEntryType;
  description: string;
  debit: string;
  credit: string;
  runningBalance: string;
  fileId: string | null;
  sourceType: string;
  sourceId: string;
  reversesId: string | null;
  // §19: a line from an approved change request (vade değişikliği, borç
  // azaltma, borç silme) — talep eden, onaylayan, gerekçe. Null otherwise.
  change: StatementChangeInfo | null;
};

export type StatementResult = {
  customerId: string;
  fileId: string | null;
  lines: StatementLine[];
};
