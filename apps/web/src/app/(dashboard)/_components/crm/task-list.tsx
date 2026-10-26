'use client';

import Link from 'next/link';
import { useState } from 'react';

import { CalendarIcon, FileIcon, TASK_TYPE_ICON } from './icons';
import { TaskStatusActions } from './task-status-actions';
import { daysUntil, dueLabel } from './time';
import { Badge } from './ui';

import { PRIORITY_LABELS, PRIORITY_TONE, TASK_STATUS_LABELS, TASK_STATUS_TONE, TASK_TYPE_LABELS } from '@/lib/crm-labels';
import type { Task } from '@/lib/task-types';
import { useAuthStore } from '@/store/auth.store';

const EDGE: Record<Task['priority'], string> = {
  URGENT: 'before:bg-red-500',
  HIGH: 'before:bg-orange-400',
  NORMAL: 'before:bg-slate-300',
  LOW: 'before:bg-gray-200',
};

function TaskCard({ task, showCustomer }: { task: Task; showCustomer: boolean }) {
  const me = useAuthStore((s) => s.user?.id);
  const Icon = TASK_TYPE_ICON[task.type];
  const closed = task.status === 'DONE' || task.status === 'CANCELLED';
  const days = daysUntil(task.dueDate);
  const dueTone = closed ? 'text-slate-400' : days < 0 ? 'text-red-600' : days === 0 ? 'text-amber-600' : 'text-slate-500';

  return (
    <li
      className={`relative flex flex-col gap-3 overflow-hidden rounded-xl border border-slate-200 bg-white p-4 pl-5 shadow-sm transition hover:shadow-md before:absolute before:inset-y-0 before:left-0 before:w-1.5 sm:flex-row sm:items-center ${EDGE[task.priority]} ${
        closed ? 'opacity-70' : ''
      }`}
    >
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${closed ? 'bg-slate-100 text-slate-400' : 'bg-slate-900 text-white'}`}>
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className={`font-semibold ${closed ? 'text-slate-500 line-through decoration-slate-300' : 'text-slate-900'}`}>{TASK_TYPE_LABELS[task.type]}</p>
          <Badge tone={TASK_STATUS_TONE[task.status]} dot>
            {TASK_STATUS_LABELS[task.status]}
          </Badge>
          <Badge tone={PRIORITY_TONE[task.priority]}>{PRIORITY_LABELS[task.priority]}</Badge>
          {task.autoCreated && <Badge tone="gray">Otomatik</Badge>}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className={`inline-flex items-center gap-1 font-medium ${dueTone}`}>
            <CalendarIcon className="h-3.5 w-3.5" />
            {new Date(task.dueDate).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })}
            {!closed && <span>· {dueLabel(days)}</span>}
          </span>
          <Link href={`/files/${task.fileId}`} className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900">
            <FileIcon className="h-3.5 w-3.5" /> Dosyayı aç
          </Link>
          {showCustomer && (
            <Link href={`/customers/${task.customerId}?tab=tasks`} className="text-slate-500 hover:text-slate-900">
              Müşteri →
            </Link>
          )}
          <span className="text-slate-400">{task.ownerId === me ? 'Sizde' : 'Başka personelde'}</span>
        </div>
      </div>
      <TaskStatusActions task={task} />
    </li>
  );
}

type Group = { key: string; title: string; tone: string; tasks: Task[] };

// Open work first, grouped the way an agent plans a day; closed tasks folded.
export function TaskList({ tasks, showCustomer = false }: { tasks: Task[]; showCustomer?: boolean }) {
  const [showClosed, setShowClosed] = useState(false);
  const open = tasks.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS').sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const closed = tasks.filter((t) => t.status === 'DONE' || t.status === 'CANCELLED');
  const groups: Group[] = [
    { key: 'overdue', title: 'Gecikmiş', tone: 'text-red-600', tasks: open.filter((t) => daysUntil(t.dueDate) < 0) },
    { key: 'today', title: 'Bugün', tone: 'text-amber-600', tasks: open.filter((t) => daysUntil(t.dueDate) === 0) },
    { key: 'upcoming', title: 'Yaklaşan', tone: 'text-slate-600', tasks: open.filter((t) => daysUntil(t.dueDate) > 0) },
  ].filter((g) => g.tasks.length > 0);

  return (
    <div className="flex flex-col gap-6">
      {groups.length === 0 && closed.length > 0 && <p className="text-sm text-slate-500">Açık görev yok — hepsi kapanmış.</p>}
      {groups.map((g) => (
        <section key={g.key} aria-label={g.title}>
          <h3 className={`mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider ${g.tone}`}>
            {g.title} <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">{g.tasks.length}</span>
          </h3>
          <ul className="flex flex-col gap-2">
            {g.tasks.map((t) => (
              <TaskCard key={t.id} task={t} showCustomer={showCustomer} />
            ))}
          </ul>
        </section>
      ))}
      {closed.length > 0 && (
        <section aria-label="Kapananlar">
          <button type="button" onClick={() => setShowClosed((v) => !v)} className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-800">
            {showClosed ? '▾' : '▸'} Kapananlar ({closed.length})
          </button>
          {showClosed && (
            <ul className="flex flex-col gap-2">
              {closed.map((t) => (
                <TaskCard key={t.id} task={t} showCustomer={showCustomer} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
