'use client';

import { useState } from 'react';

type MaskedPiiDisplayProps = {
  label: string;
  value: string | null;
};






export function MaskedPiiDisplay({ label, value }: MaskedPiiDisplayProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 flex items-center gap-2 text-sm text-slate-900">
        {value ? (
          <>
            <span className="font-mono">{visible ? value : '•'.repeat(Math.min(value.length, 12))}</span>
            <button type="button" onClick={() => setVisible((v) => !v)} className="text-xs text-slate-500 underline underline-offset-2">
              {visible ? 'Gizle' : 'Göster'}
            </button>
          </>
        ) : (
          <span className="text-slate-400">—</span>
        )}
      </dd>
    </div>
  );
}
