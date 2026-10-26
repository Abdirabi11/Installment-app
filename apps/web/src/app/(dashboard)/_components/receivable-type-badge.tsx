import { RECEIVABLE_TYPE_LABELS, type ReceivableTypeInput } from '@alacak-takip/shared';

// Alacak Türü at a glance in every list: Tedavi in a soft sky blue,
// Ortodonti in violet. The label is always written out, so the colour is a
// shortcut, never the only signal.
const STYLES: Readonly<Record<ReceivableTypeInput, string>> = {
  TEDAVI: 'bg-sky-50 text-sky-800 ring-sky-200',
  ORTODONTI: 'bg-violet-100 text-violet-800 ring-violet-300',
};

const DOTS: Readonly<Record<ReceivableTypeInput, string>> = {
  TEDAVI: 'bg-sky-500',
  ORTODONTI: 'bg-violet-500',
};

export function ReceivableTypeBadge({ type, className = '' }: { type: ReceivableTypeInput; className?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STYLES[type]} ${className}`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${DOTS[type]}`} />
      {RECEIVABLE_TYPE_LABELS[type]}
    </span>
  );
}
