import type { PaymentMethod } from '@prisma/client';

import { prisma } from '../db.js';
import type { AuthContext } from '../security/authContext.js';
import { NotFoundError } from '../security/errors.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';
import { decimalToMinorUnits } from './money.util.js';
import { scopedFileIdsForCustomer } from './scopeGuard.js';














export type AdvanceStatus = 'AVAILABLE' | 'USED' | 'VOIDED';

export type CustomerAdvanceDto = {
  id: string;
  currency: string;
  amount: string; 
  usedAmount: string;
  available: string; 
  status: AdvanceStatus;
  createdAt: Date;
  voidedAt: Date | null;
  
  
  source: { collectionId: string; receiptNo: string; fileId: string; fileNo: string } | null;
};

export type CustomerAdvancesDto = {
  customerId: string;
  
  
  balances: Array<{ currency: string; available: string }>;
  items: CustomerAdvanceDto[]; 
};

export const getCustomerAdvances = async (auth: AuthContext, customerId: string): Promise<CustomerAdvancesDto> => {
  const customer = await prisma.customer.findFirst({ where: { id: customerId, ...customerScopeFilter(auth) }, select: { id: true } });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }

  const advances = await prisma.customerAdvance.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' } });

  const sourceIds = advances.map((a) => a.sourceCollectionId).filter((id): id is string => id !== null);
  const visibleFileIds = await scopedFileIdsForCustomer(prisma, auth, customerId);
  const sources =
    sourceIds.length === 0
      ? []
      : await prisma.collection.findMany({
          where: { id: { in: sourceIds }, ...(visibleFileIds === null ? {} : { fileId: { in: visibleFileIds } }) },
          select: { id: true, receiptNo: true, fileId: true, file: { select: { fileNo: true } } },
        });
  const sourceById = new Map(sources.map((s) => [s.id, s]));

  const balances = new Map<string, bigint>();
  const items = advances.map((a): CustomerAdvanceDto => {
    const amount = decimalToMinorUnits(a.amount);
    const used = decimalToMinorUnits(a.usedAmount);
    const available = a.voidedAt ? 0n : amount - used;
    if (available > 0n) balances.set(a.currency, (balances.get(a.currency) ?? 0n) + available);
    const src = a.sourceCollectionId ? sourceById.get(a.sourceCollectionId) : undefined;
    return {
      id: a.id,
      currency: a.currency,
      amount: amount.toString(),
      usedAmount: used.toString(),
      available: available.toString(),
      status: a.voidedAt ? 'VOIDED' : available > 0n ? 'AVAILABLE' : 'USED',
      createdAt: a.createdAt,
      voidedAt: a.voidedAt,
      source: src ? { collectionId: src.id, receiptNo: src.receiptNo, fileId: src.fileId, fileNo: src.file.fileNo } : null,
    };
  });

  return {
    customerId,
    balances: [...balances.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, available]) => ({ currency, available: available.toString() })),
    items,
  };
};









export type CorrectionBlocker =
  | 'COLLECTION_ALREADY_CANCELLED'
  | 'DOWN_PAYMENT_NOT_CANCELLABLE'
  | 'ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE'
  | 'COLLECTION_ADVANCE_IN_USE'
  | 'NO_ACTIVE_PLAN';

export type CollectionDetailDto = {
  id: string;
  receiptNo: string;
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string; 
  amount: string;
  currency: string;
  paidAt: Date;
  method: PaymentMethod;
  description: string | null;
  isDownPayment: boolean;
  cancelledAt: Date | null;
  replacesId: string | null;
  fundedByAdvanceId: string | null;
  allocations: Array<{ installmentId: string; amount: string }>;
  
  
  bankedAdvance: { amount: string; usedAmount: string; voided: boolean } | null;
  correctionBlockers: CorrectionBlocker[];
};

export const getCollectionDetail = async (auth: AuthContext, collectionId: string): Promise<CollectionDetailDto> => {
  const collection = await prisma.collection.findFirst({
    where: { id: collectionId, file: fileScopeFilter(auth) },
    include: {
      allocations: { select: { installmentId: true, amount: true } },
      file: { select: { fileNo: true, customer: { select: { fullName: true } } } },
    },
  });
  if (!collection) {
    throw new NotFoundError('Collection not found');
  }

  const [banked, activePlan] = await Promise.all([
    prisma.customerAdvance.findMany({ where: { sourceCollectionId: collectionId } }),
    prisma.installmentPlan.findFirst({ where: { fileId: collection.fileId, status: 'ACTIVE' }, select: { id: true } }),
  ]);
  const bankedAmount = banked.reduce((s, a) => s + decimalToMinorUnits(a.amount), 0n);
  const bankedUsed = banked.reduce((s, a) => s + decimalToMinorUnits(a.usedAmount), 0n);

  const blockers: CorrectionBlocker[] = [];
  if (collection.cancelledAt) blockers.push('COLLECTION_ALREADY_CANCELLED');
  if (collection.isDownPayment) blockers.push('DOWN_PAYMENT_NOT_CANCELLABLE');
  if (collection.fundedByAdvanceId) blockers.push('ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE');
  if (banked.some((a) => decimalToMinorUnits(a.usedAmount) > 0n)) blockers.push('COLLECTION_ADVANCE_IN_USE');
  if (!activePlan) blockers.push('NO_ACTIVE_PLAN');

  return {
    id: collection.id,
    receiptNo: collection.receiptNo,
    fileId: collection.fileId,
    fileNo: collection.file.fileNo,
    customerId: collection.customerId,
    customerName: collection.file.customer.fullName,
    amount: decimalToMinorUnits(collection.amount).toString(),
    currency: collection.currency,
    paidAt: collection.paidAt,
    method: collection.method,
    description: collection.description,
    isDownPayment: collection.isDownPayment,
    cancelledAt: collection.cancelledAt,
    replacesId: collection.replacesId,
    fundedByAdvanceId: collection.fundedByAdvanceId,
    allocations: collection.allocations.map((a) => ({ installmentId: a.installmentId, amount: decimalToMinorUnits(a.amount).toString() })),
    bankedAdvance:
      banked.length === 0 ? null : { amount: bankedAmount.toString(), usedAmount: bankedUsed.toString(), voided: banked.every((a) => a.voidedAt !== null) },
    correctionBlockers: blockers,
  };
};
