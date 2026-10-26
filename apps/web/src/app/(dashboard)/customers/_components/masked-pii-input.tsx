'use client';

import { useState } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';

type MaskedPiiInputProps = {
  label: string;
  registration: UseFormRegisterReturn;
  error?: string | undefined;
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
};

// TCKN/Passport/Tax No are §6.2 "encrypted at rest ... searchable via a
// blind index" PII — masked by default like a password field so it isn't
// left in plaintext on screen (shoulder-surfing, screen-share, session
// recording), with autoComplete off so the browser never offers to save or
// autofill it.
export function MaskedPiiInput({ label, registration, error, placeholder, maxLength, required = false }: MaskedPiiInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div>
      <label htmlFor={registration.name} className="block text-sm font-medium text-slate-700">
        {label}
        {required && <span className="text-red-600"> *</span>}
      </label>
      <div className="mt-1 flex gap-2">
        <input
          id={registration.name}
          type={visible ? 'text' : 'password'}
          autoComplete="off"
          placeholder={placeholder}
          maxLength={maxLength}
          aria-invalid={error ? 'true' : 'false'}
          aria-required={required}
          className="block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...registration}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="shrink-0 rounded-md border border-slate-300 px-3 text-sm text-slate-600 hover:bg-slate-50"
        >
          {visible ? 'Gizle' : 'Göster'}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
