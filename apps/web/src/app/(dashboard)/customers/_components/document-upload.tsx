'use client';

import { documentTypeSchema, type DocumentTypeInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { checkDocumentFile, uploadDocument } from '@/lib/document-api';
import { getApiErrorMessage } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

type DocumentUploadProps = {
  customerId: string;
  fileId?: string;
  typeLabels: Record<DocumentTypeInput, string>;
};

// §18 — the file goes through the API, which enforces the size cap, the
// type/magic-byte check and the hash. The checks here only spare the user
// a pointless upload; the API's verdict is the one that counts.
export function DocumentUpload({ customerId, fileId, typeLabels }: DocumentUploadProps) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [type, setType] = useState<DocumentTypeInput>('ID_CARD');
  const [file, setFile] = useState<File | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  // One key per chosen file: a double-click or network retry uploads it
  // once (INV-13); a new file, or a successful upload, gets a new key.
  const { key: idempotencyKey, renew: renewIdempotencyKey } = useIdempotencyKey();

  const mutation = useMutation({
    mutationFn: (selected: File) =>
      uploadDocument({ customerId, ...(fileId ? { fileId } : {}), type, file: selected }, idempotencyKey),
    onSuccess: () => {
      renewIdempotencyKey();
      setFile(null);
      if (inputRef.current) inputRef.current.value = '';
      // Every documents list (any customer/file/page) refetches.
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
    },
  });

  const onFileChange = (selected: File | null): void => {
    mutation.reset();
    renewIdempotencyKey();
    setFile(selected);
    setLocalError(selected ? checkDocumentFile(selected) : null);
  };

  const canUpload = file !== null && localError === null && !mutation.isPending;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (file && canUpload) mutation.mutate(file);
      }}
      className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-end"
    >
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">Belge türü</span>
        <select
          value={type}
          onChange={(e) => setType(e.target.value as DocumentTypeInput)}
          className="rounded-md border border-slate-300 px-3 py-2"
        >
          {documentTypeSchema.options.map((t) => (
            <option key={t} value={t}>
              {typeLabels[t]}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-1 flex-col gap-1 text-sm">
        <span className="text-slate-600">Dosya (PDF, JPEG veya PNG, en fazla 10 MB)</span>
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
          onChange={(e) => onFileChange(e.target.files?.[0] ?? null)}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
      </label>

      <button
        type="submit"
        disabled={!canUpload}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {mutation.isPending ? 'Yükleniyor…' : 'Yükle'}
      </button>

      {(localError ?? mutation.isError) && (
        <p role="alert" className="text-sm text-red-600 sm:basis-full">
          {localError ?? getApiErrorMessage(mutation.error, 'Belge yüklenemedi.')}
        </p>
      )}
      {mutation.isSuccess && (
        <p role="status" className="text-sm text-emerald-700 sm:basis-full">
          Belge yüklendi.
        </p>
      )}
    </form>
  );
}
