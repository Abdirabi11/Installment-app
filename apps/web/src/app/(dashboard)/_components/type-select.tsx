'use client';

import { RECEIVABLE_TYPE_LABELS, receivableTypeSchema, type ReceivableTypeInput } from '@alacak-takip/shared';

// §4 ALACAK TÜRÜ as a list filter: Tümü / Tedavi / Ortodonti.
export function TypeSelect({ value, onChange, id }: { value: ReceivableTypeInput | ''; onChange: (v: ReceivableTypeInput | '') => void; id?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as ReceivableTypeInput | '')} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm">
      <option value="">Tümü</option>
      {receivableTypeSchema.options.map((t) => (
        <option key={t} value={t}>
          {RECEIVABLE_TYPE_LABELS[t]}
        </option>
      ))}
    </select>
  );
}
