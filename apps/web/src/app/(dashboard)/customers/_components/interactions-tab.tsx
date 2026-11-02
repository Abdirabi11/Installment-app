'use client';

import type { ChannelInput, InteractionOutcomeInput } from '@alacak-takip/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import type { AiFollowUp } from '../../_components/crm/ai-draft';
import type { PickedCustomer } from '../../_components/crm/customer-picker';
import { CHANNEL_ICON, FileIcon, PlusIcon } from '../../_components/crm/icons';
import { InteractionDialog } from '../../_components/crm/interaction-dialog';
import { PromiseDialog } from '../../_components/crm/promise-dialog';
import { TaskDialog } from '../../_components/crm/task-dialog';
import { dateTimeLabel, dayKey, dayLabel, relativeTime, timeLabel } from '../../_components/crm/time';
import { Avatar, Badge, PrimaryButton } from '../../_components/crm/ui';

import { CHANNEL_LABELS, OUTCOME_LABELS, OUTCOME_TONE } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { searchFiles } from '@/lib/file-api';
import { searchInteractions } from '@/lib/interaction-api';
import type { Interaction } from '@/lib/interaction-types';
import { searchPromises } from '@/lib/promise-api';
import { canAddInteraction } from '@/lib/permissions';
import { searchTasks } from '@/lib/task-api';
import { useAuthStore } from '@/store/auth.store';

const DOT: Record<InteractionOutcomeInput, string> = {
  PROMISE_GIVEN: 'bg-emerald-500',
  WILL_PAY: 'bg-emerald-500',
  WILL_PAY_PARTIAL: 'bg-emerald-400',
  PAID_TO_VERIFY: 'bg-blue-500',
  UNREACHABLE: 'bg-slate-400',
  WRONG_RECORD: 'bg-gray-300',
  OTHER: 'bg-slate-400',
  DISPUTES: 'bg-red-500',
  REQUESTS_RESTRUCTURE: 'bg-amber-500',
  LEGAL_MATTER: 'bg-red-600',
};

const PAGE_SIZE = 20;

// §43: "What has been done to collect this debt, by whom, and when?" —
// answered at a glance (summary) and in full (timeline, newest first).
export function InteractionsTab({ customer }: { customer: PickedCustomer }) {
  const mayLog = canAddInteraction(useAuthStore((s) => s.user?.role));
  const [logging, setLogging] = useState(false);
  const [promiseFrom, setPromiseFrom] = useState<{ channel: ChannelInput; fileId: string; ai: AiFollowUp | null } | null>(null);
  // The AI's suggested follow-up task, offered after the interaction (and
  // promise) are saved. The agent confirms it in the normal task form.
  const [taskFrom, setTaskFrom] = useState<{ fileId: string; ai: AiFollowUp & { task: NonNullable<AiFollowUp['task']> } } | null>(null);
  const offerTask = (fileId: string, ai: AiFollowUp | null, savedMessage: string): void => {
    if (ai?.task) setTaskFrom({ fileId, ai: { ...ai, task: ai.task } });
    setFlash(savedMessage);
  };
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t);
  }, [flash]);

  const feed = useInfiniteQuery({
    queryKey: ['interactions', { customerId: customer.id, pageSize: PAGE_SIZE }],
    queryFn: ({ pageParam }) => searchInteractions({ customerId: customer.id, page: pageParam, pageSize: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
  const pendingPromises = useQuery({
    queryKey: ['promises', { customerId: customer.id, status: 'PENDING', pageSize: 1 }],
    queryFn: () => searchPromises({ customerId: customer.id, status: 'PENDING', page: 1, pageSize: 1 }),
  });
  const openTasks = useQuery({
    queryKey: ['tasks', { customerId: customer.id, status: 'OPEN', pageSize: 1 }],
    queryFn: () => searchTasks({ customerId: customer.id, status: 'OPEN', page: 1, pageSize: 1 }),
  });
  const activeTasks = useQuery({
    queryKey: ['tasks', { customerId: customer.id, status: 'IN_PROGRESS', pageSize: 1 }],
    queryFn: () => searchTasks({ customerId: customer.id, status: 'IN_PROGRESS', page: 1, pageSize: 1 }),
  });
  const files = useQuery({
    queryKey: ['files', { customerId: customer.id, purpose: 'names' }],
    queryFn: () => searchFiles({ customerId: customer.id, pageSize: 100 }),
  });
  const fileNo = useMemo(() => new Map((files.data?.items ?? []).map((f) => [f.id, f.fileNo])), [files.data]);

  const items = feed.data?.pages.flatMap((p) => p.items) ?? [];
  const total = feed.data?.pages[0]?.total ?? 0;
  const last = items[0];
  const days: Array<{ key: string; label: string; items: Interaction[] }> = [];
  for (const i of items) {
    const k = dayKey(i.occurredAt);
    const group = days[days.length - 1];
    if (group?.key === k) group.items.push(i);
    else days.push({ key: k, label: dayLabel(i.occurredAt), items: [i] });
  }

  return (
    <div className="flex flex-col gap-6">
      {/* ── At a glance ── */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <SummaryCard label="Son temas">
          {last ? (
            <>
              <p className="text-lg font-semibold text-slate-900">{relativeTime(last.occurredAt)}</p>
              <p className="mt-0.5 truncate text-xs text-slate-500">
                {CHANNEL_LABELS[last.channel]} · {last.userName ?? '—'}
              </p>
            </>
          ) : (
            <p className="text-lg font-semibold text-slate-400">Henüz yok</p>
          )}
        </SummaryCard>
        <SummaryCard label="Toplam temas">
          <p className="text-lg font-semibold text-slate-900">{feed.isSuccess ? total : '…'}</p>
          <p className="mt-0.5 text-xs text-slate-500">görüşme kaydı</p>
        </SummaryCard>
        <SummaryCard label="Bekleyen söz" href={`?tab=promises`}>
          <p className="text-lg font-semibold text-violet-700">{pendingPromises.data?.total ?? '…'}</p>
          <p className="mt-0.5 text-xs text-slate-500">değerlendirilmeyi bekliyor</p>
        </SummaryCard>
        <SummaryCard label="Açık görev" href={`?tab=tasks`}>
          <p className="text-lg font-semibold text-amber-700">
            {openTasks.isSuccess && activeTasks.isSuccess ? openTasks.data.total + activeTasks.data.total : '…'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">açık veya devam eden</p>
        </SummaryCard>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">Görüşme geçmişi</h2>
        {mayLog && (
          <PrimaryButton type="button" onClick={() => setLogging(true)}>
            <PlusIcon className="h-4 w-4" /> Görüşme Kaydet
          </PrimaryButton>
        )}
      </div>

      {flash && (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
          {flash}
        </p>
      )}

      {feed.isPending && <TimelineSkeleton />}
      {feed.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(feed.error, {}, 'Görüşmeler yüklenemedi.')}
        </p>
      )}
      {feed.isSuccess && items.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 px-6 py-12 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-slate-400 shadow-sm ring-1 ring-slate-200">
            <CHANNEL_ICON.PHONE className="h-6 w-6" />
          </span>
          <p className="font-medium text-slate-700">Bu müşteriyle henüz görüşme kaydı yok</p>
          <p className="max-w-sm text-sm text-slate-500">İlk aramayı, SMS&apos;i veya ziyareti kaydedin — kim, ne zaman, ne sonuçla iletişim kurduğu burada görünür.</p>
        </div>
      )}

      {items.length > 0 && (
        <div className="relative ml-4 border-l-2 border-slate-200 pb-1">
          {days.map((d) => (
            <section key={d.key} aria-label={d.label} className="relative pt-1">
              {/* the pill sits on the rail, which runs unbroken behind it */}
              <h3 className="relative -ml-[1.1rem] mb-3 inline-block rounded-full bg-slate-900 px-3 py-1 text-xs font-semibold text-white shadow-sm ring-4 ring-white">{d.label}</h3>
              <ol className="relative pb-2">
                {d.items.map((i) => {
                  const Icon = CHANNEL_ICON[i.channel];
                  return (
                    <li key={i.id} className="relative mb-5 ml-8 last:mb-4">
                      <span
                        className={`absolute -left-[3.05rem] top-1 flex h-8 w-8 items-center justify-center rounded-full text-white shadow ring-4 ring-white ${DOT[i.outcome]}`}
                        title={CHANNEL_LABELS[i.channel]}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:shadow-md">
                        <header className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={OUTCOME_TONE[i.outcome]}>{OUTCOME_LABELS[i.outcome]}</Badge>
                            <span className="text-sm text-slate-600">{CHANNEL_LABELS[i.channel]}</span>
                            <time dateTime={i.occurredAt} title={dateTimeLabel(i.occurredAt)} className="text-sm text-slate-400">
                              {timeLabel(i.occurredAt)} · {relativeTime(i.occurredAt)}
                            </time>
                          </div>
                          <span className="flex items-center gap-2 text-sm text-slate-700">
                            <Avatar name={i.userName} />
                            {i.userName ?? 'Bilinmiyor'}
                          </span>
                        </header>
                        {i.note && <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-700">{i.note}</p>}
                        {i.fileId && (
                          <Link
                            href={`/files/${i.fileId}`}
                            className="mt-2 inline-flex items-center gap-1 rounded-md bg-slate-50 px-2 py-1 text-xs font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-100"
                          >
                            <FileIcon className="h-3.5 w-3.5" /> {fileNo.get(i.fileId) ?? 'Dosya'}
                          </Link>
                        )}
                      </article>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
          {feed.hasNextPage && (
            <button
              type="button"
              onClick={() => void feed.fetchNextPage()}
              disabled={feed.isFetchingNextPage}
              className="ml-8 mt-1 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-60"
            >
              {feed.isFetchingNextPage ? 'Yükleniyor…' : `Daha eski görüşmeler (${total - items.length})`}
            </button>
          )}
        </div>
      )}

      {logging && (
        <InteractionDialog
          customer={customer}
          onClose={() => setLogging(false)}
          onSaved={({ fileId, ai }) => {
            setLogging(false);
            offerTask(fileId, ai, 'Görüşme kaydedildi.');
          }}
          onPromiseGiven={(ctx) => {
            // Straight on to the promise — the agent is still on the phone.
            setLogging(false);
            setPromiseFrom(ctx);
          }}
        />
      )}
      {promiseFrom && (
        <PromiseDialog
          customer={customer}
          initialChannel={promiseFrom.channel}
          initialFileId={promiseFrom.fileId}
          {...(promiseFrom.ai?.promise
            ? { initialAmount: promiseFrom.ai.promise.amount, initialPromisedAt: promiseFrom.ai.promise.promisedAt, aiWarnings: promiseFrom.ai.warnings }
            : {})}
          onClose={() => {
            setPromiseFrom(null);
            offerTask(promiseFrom.fileId, promiseFrom.ai, 'Görüşme kaydedildi (ödeme sözü kaydedilmedi).');
          }}
          onSaved={() => {
            setPromiseFrom(null);
            offerTask(promiseFrom.fileId, promiseFrom.ai, 'Görüşme ve ödeme sözü kaydedildi.');
          }}
        />
      )}
      {taskFrom && (
        <TaskDialog
          customer={customer}
          initialFileId={taskFrom.fileId}
          suggestion={taskFrom.ai.task}
          aiWarnings={taskFrom.ai.warnings}
          onClose={() => setTaskFrom(null)}
          onSaved={() => {
            setTaskFrom(null);
            setFlash('Takip görevi oluşturuldu.');
          }}
        />
      )}
    </div>
  );
}

function SummaryCard({ label, href, children }: { label: string; href?: string; children: React.ReactNode }) {
  const inner = (
    <>
      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      <div className="mt-1">{children}</div>
    </>
  );
  const cls = 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm';
  return href ? (
    <Link href={href} className={`${cls} transition hover:border-slate-300 hover:shadow-md`}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

function TimelineSkeleton() {
  return (
    <div className="ml-4 flex animate-pulse flex-col gap-5 border-l-2 border-slate-100 pl-8" aria-hidden="true">
      {[0, 1, 2].map((n) => (
        <div key={n} className="h-20 rounded-xl bg-slate-100" />
      ))}
    </div>
  );
}
