'use client';

import { adminReasonSchema, createBranchSchema, updateBranchSchema } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../../../_components/dialog-shell';
import { createBranch, deleteBranch, updateBranch, type BranchRow } from '@/lib/branch-api';
import { describeApiError, getApiErrorCode } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

const inputCls = (invalid: boolean): string =>
  `rounded-md border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 ${
    invalid ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
  }`;

const BRANCH_ERRORS = {
  BRANCH_CODE_TAKEN: 'Bu şube kodu zaten kullanılıyor. Başka bir kod seçin.',
  NOT_FOUND: 'Şube bulunamadı; başka biri silmiş olabilir. Listeyi yenileyin.',
};

function Buttons({ pending, submitLabel, onCancel, danger = false }: { pending: boolean; submitLabel: string; onCancel: () => void; danger?: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <button
        type="button"
        onClick={onCancel}
        disabled={pending}
        className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
      >
        Vazgeç
      </button>
      <button
        type="submit"
        disabled={pending}
        className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60 ${
          danger ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-800'
        }`}
      >
        {pending ? 'İşleniyor…' : submitLabel}
      </button>
    </div>
  );
}

function ReasonField({ id, value, onChange, error }: { id: string; value: string; onChange: (v: string) => void; error: string | null }) {
  return (
    <label className="flex flex-col gap-1 text-sm" htmlFor={id}>
      <span className="text-slate-700">Gerekçe (denetim kaydına yazılır)</span>
      <textarea id={id} rows={2} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={error !== null} className={inputCls(error !== null)} />
      {error && <span className="text-xs text-red-600">{error}</span>}
    </label>
  );
}

// Add (branch undefined) or edit a branch: code, name and a reason.
export function BranchFormDialog({ branch, onClose, onSaved }: { branch?: BranchRow; onClose: () => void; onSaved: (b: BranchRow) => void }) {
  const editing = branch !== undefined;
  const [code, setCode] = useState(branch?.code ?? '');
  const [name, setName] = useState(branch?.name ?? '');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { key } = useIdempotencyKey();

  const changes = editing
    ? { ...(code.trim().toUpperCase() !== branch.code ? { code } : {}), ...(name.trim() !== branch.name ? { name } : {}), reason }
    : { code, name, reason };
  const parsed = editing ? updateBranchSchema.safeParse(changes) : createBranchSchema.safeParse(changes);
  const unchanged = editing && code.trim().toUpperCase() === branch.code && name.trim() === branch.name;

  const codeError = touched && !/^[A-Za-z0-9-]{2,20}$/.test(code.trim()) ? 'Kod 2–20 karakter olmalı: harf (A–Z), rakam veya tire.' : null;
  const nameError = touched && name.trim().length < 2 ? 'Şube adı en az 2 karakter olmalıdır.' : null;
  const reasonError = touched && !adminReasonSchema.safeParse({ reason }).success ? 'Gerekçe en az 3 karakter olmalıdır.' : null;

  const mutation = useMutation({
    // Only reached once parsed.success (checked on submit); parse() re-narrows each shape.
    mutationFn: () => (editing ? updateBranch(branch.id, updateBranchSchema.parse(changes), key) : createBranch(createBranchSchema.parse(changes), key)),
    onSuccess: onSaved,
  });

  return (
    <DialogShell title={editing ? 'Şubeyi düzenle' : 'Yeni şube'} subtitle={editing ? `${branch.code} — ${branch.name}` : 'Şube kodu benzersiz olmalıdır (ör. AVC).'}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (parsed.success && !unchanged) mutation.mutate();
        }}
        className="flex flex-col gap-3"
      >
        <label className="flex flex-col gap-1 text-sm" htmlFor="branch-code">
          <span className="text-slate-700">Şube Kodu</span>
          <input id="branch-code" value={code} maxLength={20} autoFocus={!editing} onChange={(e) => setCode(e.target.value)} aria-invalid={codeError !== null} className={`${inputCls(codeError !== null)} uppercase`} />
          {codeError && <span className="text-xs text-red-600">{codeError}</span>}
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="branch-name">
          <span className="text-slate-700">Şube Adı</span>
          <input id="branch-name" value={name} maxLength={100} autoFocus={editing} onChange={(e) => setName(e.target.value)} aria-invalid={nameError !== null} className={inputCls(nameError !== null)} />
          {nameError && <span className="text-xs text-red-600">{nameError}</span>}
        </label>
        <ReasonField id="branch-reason" value={reason} onChange={setReason} error={reasonError} />
        {unchanged && touched && <p className="text-xs text-slate-500">Değişiklik yok.</p>}
        {mutation.isError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {describeApiError(mutation.error, BRANCH_ERRORS)}
          </p>
        )}
        <Buttons pending={mutation.isPending} submitLabel={editing ? 'Kaydet' : 'Şubeyi Ekle'} onCancel={onClose} />
      </form>
    </DialogShell>
  );
}

// Delete: only an empty branch. The server is the authority (422
// BRANCH_NOT_EMPTY); the dialog explains the refusal with the branch's counts.
export function DeleteBranchDialog({ branch, onClose, onDeleted }: { branch: BranchRow; onClose: () => void; onDeleted: () => void }) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { key } = useIdempotencyKey();
  const valid = adminReasonSchema.safeParse({ reason }).success;
  const mutation = useMutation({ mutationFn: () => deleteBranch(branch.id, reason, key), onSuccess: onDeleted });

  const notEmpty = getApiErrorCode(mutation.error) === 'BRANCH_NOT_EMPTY';
  const contents = `${branch.userCount} kullanıcı, ${branch.customerCount} müşteri ve ${branch.fileCount} dosya`;

  return (
    <DialogShell title="Şubeyi sil" subtitle={`${branch.code} — ${branch.name}`}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (valid) mutation.mutate();
        }}
        className="flex flex-col gap-3"
      >
        <p className="text-sm text-slate-600">
          Yalnızca hiç kullanıcısı, müşterisi ve dosyası olmayan bir şube silinebilir. Silme kalıcıdır ve denetim kaydına yazılır.
        </p>
        <ReasonField id="branch-delete-reason" value={reason} onChange={setReason} error={touched && !valid ? 'Gerekçe en az 3 karakter olmalıdır.' : null} />
        {mutation.isError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {notEmpty
              ? `Bu şube silinemez: ${contents} bağlı. Geçmişi olan bir şube finansal kaydın parçasıdır ve silinmez.`
              : describeApiError(mutation.error, BRANCH_ERRORS)}
          </p>
        )}
        <Buttons pending={mutation.isPending} submitLabel="Şubeyi Sil" onCancel={onClose} danger />
      </form>
    </DialogShell>
  );
}
