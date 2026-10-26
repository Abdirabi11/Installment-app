'use client';

import { useState } from 'react';

type MaskedPiiDisplayProps = {
  label: string;
  value: string | null;
};

// The detail view decrypts PII server-side (§6.2 — only the single-record
// GET does), so the plaintext is already in this page's data. Masking it
// behind a reveal toggle here is about the *screen*, not the network: a
// value sitting visible in the DOM is exposed to shoulder-surfing, screen
// shares and session-replay tooling the same as a password field would be.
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
