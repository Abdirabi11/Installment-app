'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { ConfirmActionDialog } from '../../../_components/confirm-action-dialog';

import { cancelCollection } from '@/lib/collection-api';
import { newIdempotencyKey } from '@/lib/idempotency';

type CancelCollectionButtonProps = {
  collectionId: string;
  fileId: string;
};

// PERM (CANCEL_COLLECTION, §13.2) and a high-risk action: the shared
// confirmation dialog captures the reason (cancelCollectionSchema requires
// it) and the user's current password before anything is sent. A fresh
// Idempotency-Key per dialog open — each open is a new user-intended
// cancellation attempt (INV-13); a wrong password does not use it up.
export function CancelCollectionButton({ collectionId, fileId }: CancelCollectionButtonProps) {
  const queryClient = useQueryClient();
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  return (
    <>
      <button
        type="button"
        onClick={() => setIdempotencyKey(newIdempotencyKey())}
        className="text-sm font-medium text-red-600 underline-offset-2 hover:underline"
      >
        Tahsilatı İptal Et
      </button>

      {idempotencyKey !== null && (
        <ConfirmActionDialog
          title="Tahsilatı İptal Et"
          summary="Bu işlem geri alınamaz; tahsilat ters kayıt (reversal) ile iptal edilecek."
          confirmLabel="Onayla"
          tone="danger"
          reason={{}}
          requirePassword
          run={({ reason, confirmPassword }) => cancelCollection(collectionId, reason, idempotencyKey, confirmPassword)}
          onSuccess={() => {
            setIdempotencyKey(null);
            void queryClient.invalidateQueries({ queryKey: ['plan', fileId] });
            void queryClient.invalidateQueries({
              predicate: (query) => query.queryKey[0] === 'statement' && query.queryKey.includes(fileId),
            });
          }}
          onCancel={() => setIdempotencyKey(null)}
        />
      )}
    </>
  );
}
