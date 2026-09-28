'use client';

import type { ReactNode } from 'react';

type DialogShellProps = { title: string; subtitle?: ReactNode; wide?: boolean; children: ReactNode };

// The overlay + panel every file-screen dialog uses. z-40: the TOTP
// step-up prompt (z-50) must open above it.
export function DialogShell({ title, subtitle, wide = false, children }: DialogShellProps) {
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:items-center">
      <div role="dialog" aria-modal="true" aria-label={title} className={`my-8 w-full rounded-lg bg-white p-6 shadow-lg ${wide ? 'max-w-3xl' : 'max-w-md'}`}>
        <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
        {subtitle && <div className="mt-1 text-sm text-slate-500">{subtitle}</div>}
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}
