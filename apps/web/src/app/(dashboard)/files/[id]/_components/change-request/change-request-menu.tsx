'use client';

import type { ChangeRequestKind } from '@alacak-takip/shared';
import { useEffect, useRef, useState } from 'react';

import { ChangeRequestDialog } from './change-request-dialog';

import { changeActionLabel } from '@/lib/change-request-rules';
import type { ReceivableFileItem } from '@/lib/file-types';
import { canApproveChange, canRequestChange } from '@/lib/permissions';
import type { Plan } from '@/lib/plan-types';
import { useAuthStore } from '@/store/auth.store';

const KINDS: readonly ChangeRequestKind[] = ['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF'];

// "İşlemler" on the file page: the change requests the user holds the
// request grant for (client, 2026-11-01). Only on an ACTIVE file with a
// plan; disabled while a request is pending (one per file, §25 / 409
// PENDING_REQUEST_EXISTS).
export function ChangeRequestMenu({ file, plan, hasPending, onDone }: { file: ReceivableFileItem; plan: Plan | undefined; hasPending: boolean; onDone: (message: string) => void }) {
  const user = useAuthStore((s) => s.user);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ChangeRequestKind | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  const allowed = KINDS.filter((k) => canRequestChange(user, k));
  if (allowed.length === 0 || file.status !== 'ACTIVE' || !plan) return null;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
      >
        İşlemler ▾
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-60 overflow-hidden rounded-md border border-slate-200 bg-white shadow-lg">
          {hasPending && <p className="border-b border-slate-100 px-3 py-2 text-xs text-amber-800">Bu dosyada onay bekleyen bir talep var.</p>}
          {allowed.map((k) => (
            <button
              key={k}
              type="button"
              role="menuitem"
              disabled={hasPending}
              onClick={() => {
                setOpen(false);
                setKind(k);
              }}
              className={`block w-full px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 ${k === 'DEBT_WRITE_OFF' ? 'text-red-700' : 'text-slate-700'}`}
            >
              {changeActionLabel(k, canApproveChange(user, k))}
            </button>
          ))}
        </div>
      )}
      {kind !== null && (
        <ChangeRequestDialog
          kind={kind}
          file={file}
          plan={plan}
          onClose={() => setKind(null)}
          onDone={(message) => {
            setKind(null);
            onDone(message);
          }}
        />
      )}
    </div>
  );
}
