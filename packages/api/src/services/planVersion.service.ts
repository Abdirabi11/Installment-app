import { deriveInstallmentStatus, openLines, type LocalDate, type PlanLine } from '@alacak-takip/domain';
import { CHANGE_REQUEST_KIND_LABELS, type PlanLineDto } from '@alacak-takip/shared';
import { Prisma, type Installment, type InstallmentPlan, type PlanChangeKind, type StaffNotification } from '@prisma/client';

import type { TraceContext } from '../middlewares/traceContext.js';
import { writeAuditLog } from './audit.service.js';
import { istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';

// ══════════ Plan versions — §24, §41.3, §41.8, INV-6 ══════════
// "Mevcut taksit planı doğrudan değiştirilmemelidir": the plan in force is
// SUPERSEDED with every row and allocation as it was, and a new ACTIVE
// version holds the lines computed by the domain (planChange). Used by
// change requests (vade değiştirme, borç azaltma, borç silme) and by a
// collection cancellation that reaches a superseded version
// (COLLECTION_REVERSAL). The caller holds lockFileForFinancialMutation.

type Tx = Prisma.TransactionClient;

export const isoDay = (d: LocalDate): string => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

export const lineDtos = (lines: readonly PlanLine[]): PlanLineDto[] =>
  lines.map((l) => ({ sourceInstallmentId: l.sourceInstallmentId, seq: l.seq, dueDate: isoDay(l.dueDate), amount: l.amount.toString() }));

export type PlanWithInstallments = InstallmentPlan & { installments: Installment[] };

// The open part of a plan (domain openLines over the stored rows).
export const openLinesOfPlan = (plan: PlanWithInstallments): PlanLine[] =>
  openLines(
    plan.installments.map((i) => ({
      id: i.id,
      seq: i.seq,
      dueDate: toLocalDate(i.dueDate),
      amount: decimalToMinorUnits(i.amount),
      paidAmount: decimalToMinorUnits(i.paidAmount),
      cancelled: i.status === 'CANCELLED',
    })),
  );

export const readActivePlan = async (db: Tx, fileId: string): Promise<PlanWithInstallments | null> =>
  db.installmentPlan.findFirst({ where: { fileId, status: 'ACTIVE' }, include: { installments: { orderBy: { seq: 'asc' } } } });

export type NewVersion = {
  changeKind: PlanChangeKind;
  reason: string;
  // Who applied it: the approver of a change request, or the user who
  // cancelled the collection.
  changedById: string;
  changeRequestId: string | null;
};

// The plan in force becomes SUPERSEDED first (the partial unique index
// allows one ACTIVE plan per file, INV-5); the new version is created ACTIVE
// with the given lines, unpaid, statuses derived for today. An empty line
// list is allowed: a write-off or a reduction of the whole balance leaves a
// version that owes nothing, so the supersedes chain stays unbroken and
// every applied change has its version.
export const supersedeWithVersion = async (
  tx: Tx,
  current: InstallmentPlan,
  lines: readonly PlanLine[],
  version: NewVersion,
  now: Date,
): Promise<InstallmentPlan> => {
  await tx.installmentPlan.update({ where: { id: current.id }, data: { status: 'SUPERSEDED' } });
  const latest = await tx.installmentPlan.aggregate({ where: { fileId: current.fileId }, _max: { version: true } });
  const next = await tx.installmentPlan.create({
    data: {
      fileId: current.fileId,
      version: (latest._max.version ?? current.version) + 1,
      planType: 'CUSTOM',
      intervalType: current.intervalType,
      fixedDueDay: current.fixedDueDay,
      installmentCount: lines.length,
      status: 'ACTIVE',
      supersedesId: current.id,
      activatedAt: now,
      activatedById: version.changedById,
      changeKind: version.changeKind,
      changeReason: version.reason,
      changedById: version.changedById,
      changeRequestId: version.changeRequestId,
    },
  });
  if (lines.length > 0) {
    const today = istanbulDate(now);
    await tx.installment.createMany({
      data: lines.map((l) => ({
        planId: next.id,
        seq: l.seq,
        dueDate: localDateToJsDate(l.dueDate),
        amount: minorUnitsToDecimal(l.amount),
        paidAmount: new Prisma.Decimal(0),
        status: deriveInstallmentStatus({ amount: l.amount, paidAmount: 0n, dueDate: l.dueDate, firstAllocationDate: null, today, cancelled: false }),
        sourceInstallmentId: l.sourceInstallmentId,
      })),
    });
  }
  return next;
};

// ══════════ A PENDING change request can no longer be applied ══════════
// The file left ACTIVE (paid off, cancelled), or its plan was replaced by a
// version the request was not built on (a collection reversal). Marked
// STALE in the caller's transaction, audited (change_request.stale), and the
// requester is told (§39). Returns the notification rows so the caller can
// push them over the socket after commit.
export const markPendingRequestsStale = async (
  tx: Tx,
  params: {
    fileId: string;
    why: string;
    actorUserId: string | null;
    trace: TraceContext | undefined;
    meta: { ip: string | null; userAgent: string | null };
    now: Date;
  },
): Promise<StaffNotification[]> => {
  const pending = await tx.changeRequest.findMany({ where: { fileId: params.fileId, status: 'PENDING' }, include: { file: { select: { fileNo: true } } } });
  const created: StaffNotification[] = [];
  for (const request of pending) {
    const flipped = await tx.changeRequest.updateMany({
      where: { id: request.id, status: 'PENDING' },
      data: { status: 'STALE', decidedAt: params.now, decisionNote: params.why },
    });
    if (flipped.count !== 1) continue;
    await writeAuditLog(tx, params.trace, {
      userId: params.actorUserId,
      action: 'change_request.stale',
      entityType: 'ChangeRequest',
      entityId: request.id,
      oldValue: { status: 'PENDING' },
      newValue: { status: 'STALE', fileId: request.fileId, kind: request.kind },
      ip: params.meta.ip,
      userAgent: params.meta.userAgent,
      note: params.why,
    });
    created.push(
      await createDecidedNotification(tx, {
        requestId: request.id,
        requestedById: request.requestedById,
        fileId: request.fileId,
        fileNo: request.file.fileNo,
        kind: request.kind,
        status: 'STALE',
      }),
    );
  }
  return created;
};

// §39 — the decision back to the requester (approved, rejected, stale).
export const createDecidedNotification = async (
  tx: Tx,
  params: {
    requestId: string;
    requestedById: string;
    fileId: string;
    fileNo: string;
    kind: 'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'DEBT_WRITE_OFF' | 'RESTRUCTURE';
    status: 'APPROVED' | 'REJECTED' | 'STALE';
  },
): Promise<StaffNotification> => {
  const label = CHANGE_REQUEST_KIND_LABELS[params.kind];
  const verdict = params.status === 'APPROVED' ? 'onaylandı' : params.status === 'REJECTED' ? 'reddedildi' : 'geçersiz oldu';
  return tx.staffNotification.create({
    data: {
      userId: params.requestedById,
      type: 'CHANGE_REQUEST_DECIDED',
      title: `Talebiniz ${verdict}: ${label} – ${params.fileNo}`,
      body:
        params.status === 'STALE'
          ? 'Dosya talepten sonra değişti; talep uygulanamadı. Gerekirse yeni talep oluşturun.'
          : params.status === 'APPROVED'
            ? 'Değişiklik uygulandı; yeni plan sürümü oluşturuldu.'
            : 'Talep reddedildi. Açıklama için talebe bakın.',
      link: `/files/${params.fileId}`,
      payload: { requestId: params.requestId, fileId: params.fileId, fileNo: params.fileNo, kind: params.kind, status: params.status },
      dedupeKey: `change-request-decided-${params.requestId}`,
    },
  });
};
