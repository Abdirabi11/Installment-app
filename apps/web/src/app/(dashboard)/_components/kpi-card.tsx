import { RECEIVABLE_TYPE_LABELS, type ReceivableTypeInput } from '@alacak-takip/shared';
import Link from 'next/link';

import { RECEIVABLE_TYPE_COLORS, RECEIVABLE_TYPES } from '@/lib/receivable-type-colors';

type KpiCardProps = {
  label: string;
  value: string;
  // The list behind the figure (drill-down), when there is one.
  href?: string | undefined;
  hint?: string | undefined;
};

const CARD = 'block rounded-lg border border-slate-200 bg-white p-4 shadow-sm';
const LINK = 'transition hover:border-slate-300 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500';

export function KpiCard({ label, value, href, hint }: KpiCardProps) {
  const body = (
    <>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </>
  );
  return href ? (
    <Link href={href} title={`${label}: ${value} — listeyi aç`} className={`${CARD} ${LINK}`}>
      {body}
    </Link>
  ) : (
    <div className={CARD}>{body}</div>
  );
}

// Karşılaştır: the figure for Tedavi and Ortodonti side by side, and the
// total under them; each type opens its own list.
export function KpiCompareCard({
  label,
  values,
  total,
  hrefs,
}: {
  label: string;
  values: Record<ReceivableTypeInput, string>;
  total: string;
  hrefs?: Partial<Record<ReceivableTypeInput, string | undefined>>;
}) {
  return (
    <div className={CARD}>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {RECEIVABLE_TYPES.map((t) => {
          const href = hrefs?.[t];
          const inner = (
            <>
              <span className="flex items-center gap-1 text-xs text-slate-500">
                <span aria-hidden className={`size-2 rounded-full ${RECEIVABLE_TYPE_COLORS[t].dot}`} />
                {RECEIVABLE_TYPE_LABELS[t]}
              </span>
              <span className={`block text-lg font-semibold tabular-nums ${RECEIVABLE_TYPE_COLORS[t].text}`}>{values[t]}</span>
            </>
          );
          return href ? (
            <Link key={t} href={href} title={`${label} · ${RECEIVABLE_TYPE_LABELS[t]}: ${values[t]} — listeyi aç`} className={`-m-1 rounded-md p-1 hover:bg-slate-50 ${LINK}`}>
              {inner}
            </Link>
          ) : (
            <div key={t}>{inner}</div>
          );
        })}
      </div>
      <p className="mt-2 border-t border-slate-100 pt-2 text-xs text-slate-500">
        Toplam <span className="font-semibold tabular-nums text-slate-900">{total}</span>
      </p>
    </div>
  );
}
