'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { ApplyAdvanceDialog } from './apply-advance-dialog';

import { customerAdvancesKey, getCustomerAdvances } from '@/lib/advance-api';
import { availableIn } from '@/lib/advance-types';
import type { ReceivableFileItem } from '@/lib/file-types';
import { formatMinorUnits } from '@/lib/money-format';

// Shown only when the customer holds usable advance money in this file's
// currency — the amount comes from GET /customers/:id/advances.
export function ApplyAdvanceButton({ file }: { file: ReceivableFileItem }) {
  const [open, setOpen] = useState(false);
  const advances = useQuery({ queryKey: customerAdvancesKey(file.customerId), queryFn: () => getCustomerAdvances(file.customerId) });
  const available = availableIn(advances.data, file.currency);
  // Keep an open dialog mounted even when the application just used the
  // last of the balance (or paid the file off): its success view lives there.
  if (!open && (available === 0n || file.status !== 'ACTIVE')) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-100"
      >
        Avans Uygula ({formatMinorUnits(available.toString(), file.currency)})
      </button>
      {open && <ApplyAdvanceDialog customerId={file.customerId} currency={file.currency} fixedFile={file} onClose={() => setOpen(false)} />}
    </>
  );
}
