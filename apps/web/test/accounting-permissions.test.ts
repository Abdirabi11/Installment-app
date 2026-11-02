import { NO_APPROVER_AVAILABLE_MESSAGE, type ChangeRequestApproverAvailabilityDto } from '@alacak-takip/shared';
import { describe, expect, it } from 'vitest';

import type { Role } from '@/lib/auth-types';
import { blockedForNoApprover, changeActionLabel, noApproverFor } from '@/lib/change-request-rules';
import {
  canAddInteraction,
  canApproveChange,
  canCreateCustomer,
  canCreateFile,
  canManageCustomerBranchAccess,
  canReassignCustomer,
  canWorkTask,
} from '@/lib/permissions';

// The web mirrors rbac.ts (a UX filter — the API is the boundary).
// Part A (client 2026-11-02): Muhasebe no longer sees Yeni Müşteri, Yeni
// Dosya / plan, Görüşme / Söz / Görev actions, branch-access grants or the
// customer's branch / Sorumlu Personel; everyone else is unchanged.
const ROLES: Role[] = ['COLLECTION_AGENT', 'BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER', 'SYSTEM_ADMIN'];

describe('Part A — buttons hidden for ACCOUNTING', () => {
  it.each([
    ['canCreateCustomer', canCreateCustomer],
    ['canCreateFile', canCreateFile],
    ['canAddInteraction', canAddInteraction],
    ['canReassignCustomer', canReassignCustomer],
  ] as const)('%s: branch staff and the GENERAL_MANAGER only', (_name, can) => {
    expect(ROLES.filter((r) => can(r))).toEqual(['COLLECTION_AGENT', 'BRANCH_MANAGER', 'GENERAL_MANAGER']);
    expect(can(undefined)).toBe(false);
  });

  it('branch access grants: the GENERAL_MANAGER only', () => {
    expect(ROLES.filter((r) => canManageCustomerBranchAccess(r))).toEqual(['GENERAL_MANAGER']);
  });

  it('Başla / Tamamla: Muhasebe only on its own task; branch staff and the GM on any task in scope', () => {
    const task = { ownerId: 'acct-1' };
    expect(canWorkTask({ id: 'acct-1', role: 'ACCOUNTING' }, task)).toBe(true);
    expect(canWorkTask({ id: 'acct-2', role: 'ACCOUNTING' }, task)).toBe(false);
    expect(canWorkTask({ id: 'agent', role: 'COLLECTION_AGENT' }, task)).toBe(true);
    expect(canWorkTask({ id: 'gm', role: 'GENERAL_MANAGER' }, task)).toBe(true);
    expect(canWorkTask({ id: 'admin', role: 'SYSTEM_ADMIN' }, { ownerId: 'admin' })).toBe(false);
    expect(canWorkTask(null, task)).toBe(false);
  });
});

describe('Part E — İşlemler labels and the no-approver warning', () => {
  const gm = { role: 'GENERAL_MANAGER' as const, permissions: ['DEBT_REDUCE', 'DEBT_REDUCE_APPROVE', 'DUE_DATE_CHANGE'] as const };
  const acct = { role: 'ACCOUNTING' as const, permissions: ['DEBT_REDUCE', 'DUE_DATE_CHANGE', 'DEBT_WRITE_OFF'] as const };

  it('a holder of the approve grant sees the plain label; everyone else "… Talebi"', () => {
    const label = (u: typeof gm | typeof acct, kind: 'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'DEBT_WRITE_OFF') =>
      changeActionLabel(kind, canApproveChange({ role: u.role, permissions: [...u.permissions] }, kind));
    expect(label(gm, 'DEBT_REDUCTION')).toBe('Borç Azaltma');
    expect(label(gm, 'DUE_DATE_CHANGE')).toBe('Vade Değişikliği Talebi'); // no DUE_DATE_CHANGE_APPROVE
    expect(label(acct, 'DEBT_REDUCTION')).toBe('Borç Azaltma Talebi');
    expect(label(acct, 'DUE_DATE_CHANGE')).toBe('Vade Değişikliği Talebi');
    expect(label(acct, 'DEBT_WRITE_OFF')).toBe('Borç Silme Talebi');
    expect(changeActionLabel('DUE_DATE_CHANGE', true)).toBe('Vade Değişikliği');
    expect(changeActionLabel('DEBT_WRITE_OFF', true)).toBe('Borç Silme');
  });

  const availability: ChangeRequestApproverAvailabilityDto = {
    kinds: [
      { kind: 'DUE_DATE_CHANGE', requesterIsApprover: false, approverAvailable: false },
      { kind: 'DEBT_REDUCTION', requesterIsApprover: false, approverAvailable: true },
    ],
  };

  it('warns only for a kind nobody could approve (and not while loading)', () => {
    expect(noApproverFor(availability, 'DUE_DATE_CHANGE')).toBe(true);
    expect(noApproverFor(availability, 'DEBT_REDUCTION')).toBe(false);
    expect(noApproverFor(availability, 'DEBT_WRITE_OFF')).toBe(false); // not requestable → not listed
    expect(noApproverFor(undefined, 'DUE_DATE_CHANGE')).toBe(false);
  });

  it('blocks Gönder while the request would need approval; a change applied at once is not blocked', () => {
    expect(blockedForNoApprover(true, null)).toBe(true);
    expect(blockedForNoApprover(true, { approval: 'NEEDS_APPROVAL' })).toBe(true);
    expect(blockedForNoApprover(true, { approval: 'WITHIN_FREE_DAYS' })).toBe(false);
    expect(blockedForNoApprover(true, { approval: 'REQUESTER_IS_APPROVER' })).toBe(false);
    expect(blockedForNoApprover(false, { approval: 'NEEDS_APPROVAL' })).toBe(false);
  });

  it('the warning text is the one the API returns with 409 NO_APPROVER_AVAILABLE', () => {
    expect(NO_APPROVER_AVAILABLE_MESSAGE).toBe('Bu talebi onaylayabilecek yetkili bulunmuyor. Sistem Yöneticisinden onay yetkisi tanımlamasını isteyin.');
  });
});
