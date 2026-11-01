'use client';

import { RECEIVABLE_TYPE_LABELS, type ExecutiveSummary, type ReceivableTypeInput } from '@alacak-takip/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { CLICKABLE, Card, Donut, tl } from './visuals';
import { filesByTypeHref } from '@/lib/drilldown';
import { formatBps, formatCount } from '@/lib/money-format';
import { RECEIVABLE_TYPE_COLORS } from '@/lib/receivable-type-colors';

// The active portfolio by Alacak Türü: how the open balance splits between
// Tedavi and Ortodonti. Same colours as ReceivableTypeBadge — sky for
// Tedavi, violet for Ortodonti — so a slice reads like the badge on every
// list. Figures come from the summary's own snapshot and scope (a branch
// manager sees their branch), and the slices add up to the portfolio card.
// Each slice opens /files?status=ACTIVE&type=… — exactly the active files
// it counts; the ring and the rows beside it (keyboard) carry the same links.

// The one palette of every type chart (lib/receivable-type-colors): the
// ring is a conic-gradient, so it needs the hex values; legend dots use the
// classes.
const COLORS: Record<ReceivableTypeInput, { hex: string; dot: string; text: string }> = RECEIVABLE_TYPE_COLORS;

export function ReceivableTypeChart({ s }: { s: ExecutiveSummary }) {
  const router = useRouter();
  const split = s.receivableTypeSplit;
  const tedavi = split.find((t) => t.type === 'TEDAVI');
  const ortodonti = split.find((t) => t.type === 'ORTODONTI');
  const open = split.reduce((acc, t) => acc + BigInt(t.outstanding), 0n);
  const files = split.reduce((acc, t) => acc + t.activeFileCount, 0);
  const description = split
    .map((t) => `${RECEIVABLE_TYPE_LABELS[t.type]}: ${tl(t.outstanding)} (${formatBps(t.outstandingShareBps)})`)
    .join(', ');

  return (
    <Card title="Tedavi / Ortodonti Dağılımı" subtitle="Aktif dosyaların açık bakiyesi, alacak türüne göre">
      {files === 0 ? (
        <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">Aktif dosya yok.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-6">
          <Donut
            // The ring is drawn clockwise from the top: Tedavi, then Ortodonti.
            bps={open > 0n ? (tedavi?.outstandingShareBps ?? 0) : null}
            fill={COLORS.TEDAVI.hex}
            rest={COLORS.ORTODONTI.hex}
            // The centre holds a short figure: Tedavi's share; amounts sit beside.
            centerLabel={open > 0n ? formatBps(tedavi?.outstandingShareBps ?? 0) : '—'}
            centerSub="Tedavi"
            label={`Açık bakiyenin alacak türüne göre dağılımı — ${description}`}
            onPick={(part) => router.push(filesByTypeHref(part === 'fill' ? 'TEDAVI' : 'ORTODONTI'))}
          />
          <ul className="grid flex-1 gap-4">
            {[tedavi, ortodonti].map((t) =>
              t ? (
                <li key={t.type}>
                  <Link
                    href={filesByTypeHref(t.type)}
                    title={`${RECEIVABLE_TYPE_LABELS[t.type]}: ${tl(t.outstanding)} · ${formatBps(t.outstandingShareBps)} / toplam · ${formatCount(t.activeFileCount)} dosya`}
                    aria-label={`${RECEIVABLE_TYPE_LABELS[t.type]}: ${tl(t.outstanding)} açık bakiye, ${formatCount(t.activeFileCount)} aktif dosya — dosyaları aç`}
                    className={`-m-2 block rounded-xl p-2 hover:bg-slate-50 ${CLICKABLE}`}
                  >
                    <p className="flex items-center gap-2 text-sm text-slate-500">
                      <span aria-hidden className={`size-2.5 rounded-full ${COLORS[t.type].dot}`} />
                      {RECEIVABLE_TYPE_LABELS[t.type]}
                      <span className={`ml-auto font-semibold tabular-nums ${COLORS[t.type].text}`}>{formatBps(t.outstandingShareBps)}</span>
                    </p>
                    <p className="text-2xl font-semibold tabular-nums text-slate-900">{tl(t.outstanding)}</p>
                    <p className="text-xs text-slate-500">
                      {formatCount(t.activeFileCount)} aktif dosya · toplam {tl(t.totalDebt)}
                    </p>
                  </Link>
                </li>
              ) : null,
            )}
          </ul>
        </div>
      )}
    </Card>
  );
}
