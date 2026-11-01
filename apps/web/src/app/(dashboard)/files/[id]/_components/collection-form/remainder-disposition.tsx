'use client';

import type { UseFormRegister } from 'react-hook-form';

import type { CollectionFormValues } from './form-schema';

import { formatMinorUnits } from '@/lib/money-format';
import type { ReceivableFileItem } from '@/lib/file-types';

type RemainderDispositionProps = {
  remainder: bigint | null; // null: the server reported a remainder the preview did not see
  currency: string;
  selected: CollectionFormValues['dispositionKind'];
  register: UseFormRegister<CollectionFormValues>;
  offsetFiles: ReceivableFileItem[] | undefined; // undefined while loading
  offsetError: string | undefined;
  showRequired: boolean;
  // Flagging an overpayment for refund is for supervisors only — the server
  // refuses it from a collection agent (REFUND_DISPOSITION_REQUIRES_SUPERVISOR).
  allowRefund: boolean;
  // Offsetting to another file applies an advance — ACCOUNTING / GENERAL_MANAGER
  // only (APPLY_ADVANCE); the server refuses it from branch staff.
  allowOffset: boolean;
};

const OPTIONS = [
  {
    kind: 'ADVANCE',
    title: 'Müşteri avansı olarak sakla',
    body: 'Tutar müşterinin hesabında avans olarak durur; ileride herhangi bir dosyasının taksitlerine uygulanabilir.',
  },
  {
    kind: 'OFFSET',
    title: 'Başka dosyaya mahsup et',
    body: 'Tutar hemen, aynı müşterinin seçilen aktif dosyasının en eski açık taksitlerine uygulanır; o dosyanın açık borcunu aşan kısım müşteri avansı olarak kalır.',
  },
  {
    kind: 'REFUND',
    title: 'İade için işaretle',
    body: 'Tutar avans olarak ayrılır ve iade bekler. Parayı geri ödemek ayrıca muhasebe tarafından (iade yetkisiyle) yapılır.',
  },
] as const;

// INV-7: an overpayment is never dropped — posting cannot go ahead until
// the agent says where the rest goes.
export function RemainderDisposition({
  remainder,
  currency,
  selected,
  register,
  offsetFiles,
  offsetError,
  showRequired,
  allowRefund,
  allowOffset,
}: RemainderDispositionProps) {
  const options = OPTIONS.filter((o) => (allowRefund || o.kind !== 'REFUND') && (allowOffset || o.kind !== 'OFFSET'));
  return (
    <fieldset className="rounded-md border border-amber-300 bg-amber-50/50 p-4">
      <legend className="px-1 text-sm font-semibold text-amber-900">
        Fazla ödeme{remainder !== null ? `: ${formatMinorUnits(remainder.toString(), currency)}` : ''} — ne yapılsın?
      </legend>
      <div className="mt-1 grid gap-2 sm:grid-cols-3">
        {options.map((o) => {
          const disabled = o.kind === 'OFFSET' && offsetFiles !== undefined && offsetFiles.length === 0;
          return (
            <label
              key={o.kind}
              className={`flex cursor-pointer flex-col gap-1 rounded-md border bg-white p-3 text-sm ${
                selected === o.kind ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-200 hover:border-slate-400'
              } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
            >
              <span className="flex items-center gap-2 font-medium text-slate-900">
                <input type="radio" value={o.kind} disabled={disabled} {...register('dispositionKind')} />
                {o.title}
              </span>
              <span className="text-xs text-slate-600">
                {disabled ? 'Bu müşterinin aynı para biriminde başka aktif dosyası yok.' : o.body}
              </span>
            </label>
          );
        })}
      </div>

      {selected === 'OFFSET' && (
        <div className="mt-3">
          <label htmlFor="offsetTargetFileId" className="block text-sm font-medium text-slate-700">
            Mahsup edilecek dosya
          </label>
          {offsetFiles === undefined ? (
            <p className="mt-1 text-sm text-slate-500">Dosyalar yükleniyor…</p>
          ) : (
            <select
              id="offsetTargetFileId"
              className="mt-1 block w-full max-w-md rounded-md border border-slate-300 px-3 py-2 text-sm"
              {...register('offsetTargetFileId')}
            >
              <option value="">Seçin…</option>
              {offsetFiles.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileNo} — {f.description ?? 'açıklama yok'} (toplam {formatMinorUnits(f.totalAmount, f.currency)})
                </option>
              ))}
            </select>
          )}
          {offsetError && <p className="mt-1 text-sm text-red-600">{offsetError}</p>}
        </div>
      )}

      {showRequired && !selected && <p className="mt-2 text-sm font-medium text-red-600">Fazla ödeme için bir seçim yapın.</p>}
    </fieldset>
  );
}
