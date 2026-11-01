'use client';

import { useQueryClient } from '@tanstack/react-query';

import { ReasonAction } from '../../../_components/reason-action';
import { cancelFile } from '@/lib/file-api';
import type { ReceivableFileItem } from '@/lib/file-types';

const MESSAGES: Readonly<Record<string, string>> = {
  FILE_HAS_COLLECTIONS:
    'Bu dosyada geçerli tahsilat var; dosya iptal edilemez. Önce yanlış girilen tahsilatları iptal edin. Peşinatlı dosyalar bu yolla iptal edilemez — muhasebe ile görüşün.',
  FILE_NOT_CANCELLABLE: 'Bu dosya artık iptal edilebilir durumda değil. Sayfayı yenileyin.',
  PERMISSION_MISSING: 'Aktif bir dosyayı iptal etmek için dosya kapatma (FILE_CLOSE) yetkisi gerekir.',
  FORBIDDEN: 'Bu dosyayı iptal etme yetkiniz yok.',
};

// A file opened by mistake: DRAFT → cancelled outright; ACTIVE (no live
// collections) → its debt is reversed in the ledger, its plan, promises and
// open tasks close with it. The reason goes into the audit row.
export function CancelFileButton({ file }: { file: ReceivableFileItem }) {
  const queryClient = useQueryClient();
  const active = file.status === 'ACTIVE';
  return (
    <ReasonAction
      label="Dosyayı İptal Et"
      title="Dosyayı iptal et"
      tone="danger"
      minReasonLength={10}
      confirmLabel="Dosyayı iptal et"
      description={
        active ? (
          <>
            Yanlışlıkla açılmış bir dosya içindir. Dosyanın borcu defterde ters kayıtla kapatılır (kayıt silinmez), taksit planı iptal olur,
            bekleyen ödeme sözleri ve açık görevler kapanır. <strong>Geri alınamaz.</strong> Geçerli tahsilatı olan dosya iptal edilemez.
          </>
        ) : (
          <>Taslak dosya iptal edilir; henüz hiçbir borç kaydı oluşmadığı için başka bir etkisi yoktur.</>
        )
      }
      requirePassword
      run={(reason, key, confirmPassword) => cancelFile(file.id, reason, key, confirmPassword)}
      errorMessages={MESSAGES}
      onSuccess={() => {
        void queryClient.invalidateQueries({ queryKey: ['file', file.id] });
        void queryClient.invalidateQueries({ queryKey: ['plan', file.id] });
        void queryClient.invalidateQueries({ queryKey: ['statement'] });
        void queryClient.invalidateQueries({ queryKey: ['files'] });
        void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      }}
    />
  );
}
