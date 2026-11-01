import type { ReceivableTypeInput } from '@alacak-takip/shared';

// One colour per Alacak Türü, used by every chart and by
// ReceivableTypeBadge (§4: Tedavi and Ortodonti side by side). Chosen for
// at least 3:1 contrast as graphics on white AND on the dashboard's dark
// hero (slate-900) — sky-600 and violet-500 — and always paired with the
// written label, so colour is never the only signal.
export const RECEIVABLE_TYPE_COLORS: Readonly<
  Record<ReceivableTypeInput, { hex: string; bar: string; dot: string; text: string; soft: string; ring: string }>
> = {
  TEDAVI: { hex: '#0284c7', bar: 'bg-sky-600', dot: 'bg-sky-600', text: 'text-sky-700', soft: 'bg-sky-50 text-sky-800', ring: 'ring-sky-200' },
  ORTODONTI: { hex: '#8b5cf6', bar: 'bg-violet-500', dot: 'bg-violet-500', text: 'text-violet-700', soft: 'bg-violet-100 text-violet-800', ring: 'ring-violet-300' },
};

// The combined series in a comparison (the "Toplam" line).
export const TOTAL_SERIES = { hex: '#334155', dot: 'bg-slate-700', label: 'Toplam' } as const;

export const RECEIVABLE_TYPES: readonly ReceivableTypeInput[] = ['TEDAVI', 'ORTODONTI'];
