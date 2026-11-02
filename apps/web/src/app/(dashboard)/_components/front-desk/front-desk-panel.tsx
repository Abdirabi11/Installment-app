'use client';

import { PAYMENT_METHOD_LABELS } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { ChoiceChip } from '../crm/ui';
import { Pagination } from '../pagination';
import { ReceivableTypeBadge } from '../receivable-type-badge';

import { getApiErrorMessage } from '@/lib/errors';
import { getFrontDeskCollected, getFrontDeskExpected, getFrontDeskMissed } from '@/lib/front-desk-api';
import type { FrontDeskCollection, FrontDeskInstallment, FrontDeskList, FrontDeskPage, FrontDeskWindow } from '@/lib/front-desk-types';
import { dateInputToLocalDate, formatLocalDate } from '@/lib/local-date';
import { formatCount, formatMinorUnits } from '@/lib/money-format';

// ══════════ Banko Ekranı ══════════
// The front desk's day at a glance: what should come in, what came in,
// what was missed. The API scopes every list from the token — an agent sees
// the patients assigned to them, a branch manager the whole branch — so
// this component never sends a branch or staff filter.

const PAGE_SIZE = 10;

const day = (iso: string): string => formatLocalDate(dateInputToLocalDate(iso));

const LISTS: ReadonlyArray<{ key: FrontDeskList; title: string; tone: string; activeTone: string }> = [
  { key: 'expected', title: 'Alması Gereken Taksitler', tone: 'border-slate-200', activeTone: 'border-slate-900 ring-1 ring-slate-900' },
  { key: 'collected', title: 'Aldığı Taksitler', tone: 'border-slate-200', activeTone: 'border-emerald-600 ring-1 ring-emerald-600' },
  { key: 'missed', title: 'Alamadığı Taksitler', tone: 'border-slate-200', activeTone: 'border-red-600 ring-1 ring-red-600' },
];

const AMOUNT_TONE: Record<FrontDeskList, string> = { expected: 'text-slate-900', collected: 'text-emerald-700', missed: 'text-red-700' };

export function FrontDeskPanel({ scope }: { scope: 'own' | 'branch' | 'all' }) {
  const [period, setPeriod] = useState<FrontDeskWindow>('TODAY');
  const [active, setActive] = useState<FrontDeskList>('expected');
  const [pages, setPages] = useState<Record<FrontDeskList, number>>({ expected: 1, collected: 1, missed: 1 });

  // Keys start with 'dashboard' so a posted or cancelled collection
  // (dashboard:invalidate over the socket) refreshes all three lists.
  const expected = useQuery({
    queryKey: ['dashboard', 'front-desk', 'expected', period, pages.expected],
    queryFn: () => getFrontDeskExpected({ window: period, page: pages.expected, pageSize: PAGE_SIZE }),
  });
  const collected = useQuery({
    queryKey: ['dashboard', 'front-desk', 'collected', period, pages.collected],
    queryFn: () => getFrontDeskCollected({ window: period, page: pages.collected, pageSize: PAGE_SIZE }),
  });
  const missed = useQuery({
    queryKey: ['dashboard', 'front-desk', 'missed', pages.missed],
    queryFn: () => getFrontDeskMissed({ window: period, page: pages.missed, pageSize: PAGE_SIZE }),
  });
  const queries = { expected, collected, missed };

  const changeWindow = (w: FrontDeskWindow): void => {
    setPeriod(w);
    setPages({ expected: 1, collected: 1, missed: 1 });
  };
  const setPage = (list: FrontDeskList) => (page: number) => setPages((p) => ({ ...p, [list]: page }));

  const subtitle = (list: FrontDeskList): string => {
    if (list === 'missed') return 'Vadesi geçmiş, ödenmemiş';
    if (list === 'expected') return period === 'TODAY' ? 'Bugün vadesi gelen' : 'Bugün ve önümüzdeki 6 gün';
    return period === 'TODAY' ? 'Bugün tahsil edilen' : 'Son 7 gün';
  };

  const current = queries[active];

  return (
    <section id="banko" aria-labelledby="front-desk-title" className="scroll-mt-4 flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="front-desk-title" className="text-lg font-semibold text-slate-900">
            Banko Ekranı
          </h2>
          <p className="text-sm text-slate-500">{scope === 'own' ? 'Size atanmış hastalar' : scope === 'branch' ? 'Şubenizin tüm hastaları' : 'Tüm şubelerin hastaları'}</p>
        </div>
        <div className="flex gap-2" role="group" aria-label="Dönem">
          <ChoiceChip selected={period === 'TODAY'} onClick={() => changeWindow('TODAY')}>
            Bugün
          </ChoiceChip>
          <ChoiceChip selected={period === 'WEEK'} onClick={() => changeWindow('WEEK')}>
            Bu Hafta
          </ChoiceChip>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="tablist" aria-label="Banko listeleri">
        {LISTS.map((l) => {
          const q = queries[l.key];
          const selected = active === l.key;
          return (
            <button
              key={l.key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActive(l.key)}
              className={`flex flex-col items-start gap-1 rounded-lg border bg-white p-4 text-left transition hover:bg-slate-50 ${selected ? l.activeTone : l.tone}`}
            >
              <span className="text-sm font-medium text-slate-700">{l.title}</span>
              {q.isSuccess ? (
                <>
                  <span className={`text-2xl font-semibold tabular-nums ${AMOUNT_TONE[l.key]}`}>{formatMinorUnits(q.data.totalAmount, 'TRY')}</span>
                  <span className="text-xs text-slate-500">
                    {formatCount(q.data.total)} {l.key === 'collected' ? 'tahsilat' : 'taksit'} · {subtitle(l.key)}
                  </span>
                </>
              ) : (
                <span className="mt-1 h-8 w-32 animate-pulse rounded bg-slate-100" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>

      <div role="tabpanel">
        {current.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
        {current.isError && (
          <p role="alert" className="text-sm text-red-600">
            {getApiErrorMessage(current.error, 'Liste yüklenemedi.')}
          </p>
        )}
        {active === 'collected'
          ? collected.isSuccess && <CollectedTable page={collected.data} showPostedBy={scope !== 'own'} onPage={setPage('collected')} />
          : queries[active].isSuccess && (
              <InstallmentTable page={(queries[active].data as FrontDeskPage<FrontDeskInstallment>)} missed={active === 'missed'} onPage={setPage(active)} />
            )}
      </div>
    </section>
  );
}

const th = 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-500';
const td = 'px-3 py-2 text-slate-700';

// Patient and file, with the file's Alacak Türü badge beside the file number
// so the desk sees Tedavi / Ortodonti without opening the file.
function PatientCells({ row }: { row: { customerId: string; customerName: string; fileId: string; fileNo: string; fileType: FrontDeskInstallment['fileType'] } }) {
  return (
    <>
      <td className={`${td} font-medium text-slate-900`}>
        <Link href={`/customers/${row.customerId}`} className="underline-offset-2 hover:underline">
          {row.customerName}
        </Link>
      </td>
      <td className={td}>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/files/${row.fileId}`} className="font-mono text-xs underline-offset-2 hover:underline">
            {row.fileNo}
          </Link>
          <ReceivableTypeBadge type={row.fileType} />
        </div>
      </td>
    </>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="rounded-md bg-slate-50 px-3 py-6 text-center text-sm text-slate-500">{text}</p>;
}

function InstallmentTable({ page, missed, onPage }: { page: FrontDeskPage<FrontDeskInstallment>; missed: boolean; onPage: (p: number) => void }) {
  if (page.total === 0) return <Empty text={missed ? 'Vadesi geçmiş ödenmemiş taksit yok.' : 'Bu dönemde vadesi gelen taksit yok.'} />;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50">
          <tr>
            <th className={th}>Hasta Adı</th>
            <th className={th}>Dosya No</th>
            <th className={th}>Taksit</th>
            <th className={th}>Vade</th>
            <th className={`${th} text-right`}>Kalan Tutar</th>
            <th className={th}>
              <span className="sr-only">İşlem</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {page.items.map((r) => (
            <tr key={r.installmentId} className="hover:bg-slate-50">
              <PatientCells row={r} />
              <td className={td}>{r.seq}. taksit</td>
              <td className={td}>
                {day(r.dueDate)}
                {missed && <span className="ml-2 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">{r.daysOverdue} gün gecikti</span>}
              </td>
              <td className={`${td} text-right font-medium tabular-nums`}>{formatMinorUnits(r.remainingAmount, r.currency)}</td>
              <td className={`${td} text-right`}>
                <Link href={`/files/${r.fileId}/collections/new`} className="rounded-md bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800">
                  Tahsilat Al
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pagination page={page.page} pageSize={page.pageSize} total={page.total} onPageChange={onPage} />
    </div>
  );
}

function CollectedTable({ page, showPostedBy, onPage }: { page: FrontDeskPage<FrontDeskCollection>; showPostedBy: boolean; onPage: (p: number) => void }) {
  if (page.total === 0) return <Empty text="Bu dönemde tahsilat yok." />;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50">
          <tr>
            <th className={th}>Makbuz No</th>
            <th className={th}>Hasta Adı</th>
            <th className={th}>Dosya No</th>
            <th className={th}>Tarih</th>
            <th className={th}>Yöntem</th>
            {showPostedBy && <th className={th}>Tahsil Eden</th>}
            <th className={`${th} text-right`}>Tutar</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {page.items.map((r) => (
            <tr key={r.collectionId} className="hover:bg-slate-50">
              <td className={`${td} font-mono text-xs`}>{r.receiptNo}</td>
              <PatientCells row={r} />
              <td className={td}>{day(r.paidAt)}</td>
              <td className={td}>
                {PAYMENT_METHOD_LABELS[r.method] ?? r.method}
                {r.isDownPayment ? ' (Peşinat)' : ''}
              </td>
              {showPostedBy && <td className={td}>{r.postedByName ?? '—'}</td>}
              <td className={`${td} text-right font-medium tabular-nums text-emerald-700`}>{formatMinorUnits(r.amount, r.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pagination page={page.page} pageSize={page.pageSize} total={page.total} onPageChange={onPage} />
    </div>
  );
}
