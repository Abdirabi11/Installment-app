import { RECEIVABLE_TYPE_LABELS, type ReceivableTypeInput } from '@alacak-takip/shared';

import { RECEIVABLE_TYPE_COLORS } from '@/lib/receivable-type-colors';

// Alacak Türü at a glance in every list — the same colours as the
// dashboard's charts (lib/receivable-type-colors). The label is always
// written out, so the colour is a shortcut, never the only signal.
export function ReceivableTypeBadge({ type, className = '' }: { type: ReceivableTypeInput; className?: string }) {
  const c = RECEIVABLE_TYPE_COLORS[type];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${c.soft} ${c.ring} ${className}`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${c.dot}`} />
      {RECEIVABLE_TYPE_LABELS[type]}
    </span>
  );
}
