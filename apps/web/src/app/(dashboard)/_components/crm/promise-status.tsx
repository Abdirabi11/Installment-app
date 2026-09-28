'use client';

import { PROMISE_STATUS_LABELS, PROMISE_STATUS_STYLES } from '@/lib/crm-labels';
import { formatMinorUnits } from '@/lib/money-format';
import type { PaymentPromise } from '@/lib/promise-types';

// The evaluator's answer (§8) — shown, never chosen. PENDING explains when
// it will be judged; judged promises show how much of it arrived.
export function PromiseStatusCell({ promise }: { promise: PaymentPromise }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className={`w-fit rounded-full px-2.5 py-0.5 text-xs font-medium ${PROMISE_STATUS_STYLES[promise.status]}`}>
        {PROMISE_STATUS_LABELS[promise.status]}
      </span>
      {promise.status === 'PENDING' && <span className="text-xs text-slate-400">Söz tarihinde otomatik değerlendirilir</span>}
      {(promise.status === 'KEPT' || promise.status === 'PARTIALLY_KEPT' || promise.status === 'BROKEN') && (
        <span className="text-xs text-slate-500">
          Tahsil edilen: {formatMinorUnits(promise.keptAmount, promise.currency)} / {formatMinorUnits(promise.amount, promise.currency)}
        </span>
      )}
    </div>
  );
}
