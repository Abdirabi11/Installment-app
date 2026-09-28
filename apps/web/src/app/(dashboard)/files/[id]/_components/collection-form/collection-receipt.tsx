'use client';

import Link from 'next/link';

import { AllocationPreview } from './allocation-preview';
import type { InstallmentRow } from './allocation-model';

import type { CollectionDto } from '@/lib/collection-types';
import { formatMinorUnits } from '@/lib/money-format';

const DISPOSITION_TEXT = {
  ADVANCE: 'müşteri avansı olarak saklandı',
  OFFSET: 'diğer dosyaya mahsup edildi (o dosyanın açık borcunu aşan kısım varsa müşteri avansı olarak kaldı)',
  REFUND: 'iade için ayrıldı (muhasebe onayı bekliyor)',
} as const;

type CollectionReceiptProps = {
  collection: CollectionDto;
  rowsAtSubmit: InstallmentRow[];
  disposition: keyof typeof DISPOSITION_TEXT | null;
  fileId: string;
  onAnother: () => void;
  anotherLabel?: string;
  hideFileLink?: boolean;
};

// The server's own answer — receipt number and the allocation it actually
// made (which, if the file changed in between, may differ from the preview).
export function CollectionReceipt({ collection, rowsAtSubmit, disposition, fileId, onAnother, anotherLabel = 'Yeni Tahsilat', hideFileLink = false }: CollectionReceiptProps) {
  const remainder = BigInt(collection.remainder);
  return (
    <div role="status" className="flex flex-col gap-4 rounded-lg border border-emerald-200 bg-white p-6 shadow-sm">
      <div>
        <p className="text-sm font-medium text-emerald-700">Tahsilat kaydedildi</p>
        <p className="mt-1 text-2xl font-semibold text-slate-900">{formatMinorUnits(collection.amount, collection.currency)}</p>
        <p className="mt-1 text-sm text-slate-600">
          Makbuz No: <span className="font-mono font-medium text-slate-900">{collection.receiptNo}</span>
        </p>
      </div>

      <AllocationPreview
        title="Taksitlere dağıtım"
        rows={rowsAtSubmit}
        allocations={collection.allocations.map((a) => ({ installmentId: a.installmentId, amount: BigInt(a.amount) }))}
        remainder={0n}
        currency={collection.currency}
      />

      {remainder > 0n && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Fazla ödeme {formatMinorUnits(collection.remainder, collection.currency)} {disposition ? DISPOSITION_TEXT[disposition] : ''}.
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={onAnother}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          {anotherLabel}
        </button>
        {!hideFileLink && (
          <Link href={`/files/${fileId}`} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
            Dosyaya Dön
          </Link>
        )}
      </div>
    </div>
  );
}
