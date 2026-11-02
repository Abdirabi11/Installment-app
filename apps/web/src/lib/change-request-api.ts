import {
  NO_APPROVER_AVAILABLE_MESSAGE,
  type ChangeRequestApproverAvailabilityDto,
  type ChangeRequestDecisionResult,
  type ChangeRequestDetailDto,
  type ChangeRequestDto,
  type ChangeRequestKind,
  type ChangeRequestListDto,
  type ChangeRequestPreviewDto,
  type ChangeRequestStatus,
  type LocalDateInput,
  type ReductionDistribution,
  type SystemSettingsDto,
  type UpdateSystemSettingsInput,
} from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import { withConfirmPassword } from './password-confirmation';

// Change requests — vade değiştirme, borç azaltma, borç silme (spec §25
// pattern, §34, §35; changeRequest.service.ts). Filing one and approving one
// are confirmed with the user's own password (ConfirmActionDialog);
// rejecting needs a note. Money on the wire: kuruş digit strings.

export type ChangeRequestBody =
  | { kind: 'DUE_DATE_CHANGE'; basePlanId: string; payload: { changes: Array<{ installmentId: string; newDueDate: LocalDateInput }> }; reason: string }
  | { kind: 'DEBT_REDUCTION'; basePlanId: string; payload: { amountKurus: string; distribution: ReductionDistribution }; reason: string }
  | { kind: 'DEBT_WRITE_OFF'; basePlanId: string; payload: Record<string, never>; reason: string; confirmFileNo?: string };

export const previewChangeRequest = async (fileId: string, body: ChangeRequestBody): Promise<ChangeRequestPreviewDto> => {
  // The preview never takes the typed file number (it writes nothing).
  const { kind, basePlanId, payload, reason } = body;
  return (await apiClient.post<ChangeRequestPreviewDto>(`/files/${fileId}/change-requests/preview`, { kind, basePlanId, payload, reason })).data;
};

export const createChangeRequest = async (fileId: string, body: ChangeRequestBody, idempotencyKey: string, confirmPassword?: string): Promise<ChangeRequestDecisionResult> =>
  (await apiClient.post<ChangeRequestDecisionResult>(`/files/${fileId}/change-requests`, withConfirmPassword(body, confirmPassword), idempotencyHeaders(idempotencyKey))).data;

export const listFileChangeRequests = async (fileId: string): Promise<ChangeRequestDto[]> =>
  (await apiClient.get<{ items: ChangeRequestDto[] }>(`/files/${fileId}/change-requests`)).data.items;

export type ChangeRequestListQuery = {
  status?: ChangeRequestStatus;
  kind?: ChangeRequestKind;
  branchId?: string;
  actionable?: boolean;
  page?: number;
  pageSize?: number;
};

export const listChangeRequests = async (query: ChangeRequestListQuery): Promise<ChangeRequestListDto> =>
  (
    await apiClient.get<ChangeRequestListDto>('/change-requests', {
      params: { ...query, ...(query.actionable !== undefined ? { actionable: String(query.actionable) } : {}) },
    })
  ).data;

export const countActionableChangeRequests = async (): Promise<number> => (await apiClient.get<{ count: number }>('/change-requests/count')).data.count;

export const getChangeRequest = async (id: string): Promise<ChangeRequestDetailDto> => (await apiClient.get<ChangeRequestDetailDto>(`/change-requests/${id}`)).data;

export const approveChangeRequest = async (
  id: string,
  body: { confirmFileNo?: string; decisionNote?: string },
  idempotencyKey: string,
  confirmPassword?: string,
): Promise<ChangeRequestDecisionResult> =>
  (await apiClient.post<ChangeRequestDecisionResult>(`/change-requests/${id}/approve`, withConfirmPassword(body, confirmPassword), idempotencyHeaders(idempotencyKey))).data;

export const rejectChangeRequest = async (id: string, decisionNote: string, idempotencyKey: string): Promise<ChangeRequestDecisionResult> =>
  (await apiClient.post<ChangeRequestDecisionResult>(`/change-requests/${id}/reject`, { decisionNote }, idempotencyHeaders(idempotencyKey))).data;

export const cancelChangeRequest = async (id: string, idempotencyKey: string): Promise<ChangeRequestDecisionResult> =>
  (await apiClient.post<ChangeRequestDecisionResult>(`/change-requests/${id}/cancel`, {}, idempotencyHeaders(idempotencyKey))).data;

// Sistem Ayarları (SYSTEM_ADMIN).
export const getSystemSettings = async (): Promise<SystemSettingsDto> => (await apiClient.get<SystemSettingsDto>('/admin/settings')).data;
export const updateSystemSettings = async (input: UpdateSystemSettingsInput, idempotencyKey: string): Promise<SystemSettingsDto> =>
  (await apiClient.put<SystemSettingsDto>('/admin/settings', input, idempotencyHeaders(idempotencyKey))).data;

export const CHANGE_REQUESTS_COUNT_KEY = ['change-requests', 'count'] as const;

// Every code these endpoints can answer, in Turkish.
// §34: per kind the user may request on this file — do they approve it
// themselves, and could anyone else (the NO_APPROVER_AVAILABLE warning).
export const getChangeRequestApprovers = async (fileId: string): Promise<ChangeRequestApproverAvailabilityDto> =>
  (await apiClient.get<ChangeRequestApproverAvailabilityDto>(`/files/${fileId}/change-requests/approvers`)).data;

export const CHANGE_REQUEST_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  NO_APPROVER_AVAILABLE: NO_APPROVER_AVAILABLE_MESSAGE,
  PLAN_CHANGED: 'Dosyanın planı siz işlem yaparken değişti. Önizleme yenilendi; kontrol edip tekrar deneyin.',
  PENDING_REQUEST_EXISTS: 'Bu dosyada onay bekleyen bir talep var. Önce o talep sonuçlanmalı veya geri çekilmeli.',
  RESTRUCTURE_PENDING: 'Bu dosya için bekleyen bir yapılandırma talebi var; önce talep sonuçlandırılmalı.',
  REQUEST_STALE: 'Dosya talepten sonra değişti, yeni talep oluşturun.',
  REQUEST_NOT_PENDING: 'Bu talep artık onay beklemiyor (başka biri karar vermiş veya geri çekilmiş olabilir).',
  SELF_APPROVAL_FORBIDDEN: 'Kendi talebinize karar veremezsiniz; isterseniz talebi geri çekin.',
  NOT_REQUESTER: 'Talebi yalnızca talep eden kişi geri çekebilir.',
  FILE_NOT_ACTIVE: 'Bu işlem yalnızca aktif bir dosyada yapılabilir.',
  NO_ACTIVE_PLAN: 'Dosyanın aktif bir taksit planı yok.',
  NOTHING_OPEN: 'Dosyada ödenmemiş taksit kalmamış.',
  UNKNOWN_INSTALLMENT: 'Seçilen taksit artık açık değil. Sayfayı yenileyip tekrar deneyin.',
  DUPLICATE_INSTALLMENT: 'Aynı taksit iki kez seçilmiş.',
  DUE_DATE_IN_PAST: 'Yeni vade tarihi bugünden önce olamaz.',
  NO_CHANGE: 'Hiçbir vade değişmiyor.',
  REDUCTION_NOT_POSITIVE: 'Azaltılacak tutar sıfırdan büyük olmalıdır.',
  REDUCTION_EXCEEDS_BALANCE: 'Azaltılacak tutar kalan borçtan büyük olamaz.',
  FILE_NO_MISMATCH: 'Yazdığınız dosya numarası bu dosyanınkiyle eşleşmiyor.',
  LEDGER_MISMATCH: 'Taksitler ile defter kaydı tutmuyor; borç silinemedi. Lütfen sistem yöneticisine bildirin (mutabakat kontrolü gerekli).',
  PERMISSION_MISSING: 'Bu işlem için gerekli yetkiye sahip değilsiniz. Sistem yöneticisinden yetki isteyin.',
  ROLE_NOT_ELIGIBLE: 'Rolünüz bu işlemi yapamaz.',
  OUT_OF_SCOPE: 'Bu dosya yetki alanınızın dışında.',
};
