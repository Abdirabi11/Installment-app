import { CHANGE_REQUEST_KIND_LABELS, type ChangeRequestApproverAvailabilityDto, type ChangeRequestKind, type ChangeRequestPreviewDto } from '@alacak-takip/shared';

// Pure rules for the file page's "İşlemler" menu and change-request dialog
// (§34 Genel Yönetici = approver). No I/O, so they are unit-tested.

// A holder of the matching APPROVE grant applies the change themselves
// ("Vade Değişikliği"); everyone else files a request for someone to
// approve ("Vade Değişikliği Talebi").
export const changeActionLabel = (kind: ChangeRequestKind, approver: boolean): string =>
  approver ? CHANGE_REQUEST_KIND_LABELS[kind] : `${CHANGE_REQUEST_KIND_LABELS[kind]} Talebi`;

// Nobody but the requester could approve this kind for this file (the
// server's GET …/change-requests/approvers): the dialog warns.
export const noApproverFor = (availability: ChangeRequestApproverAvailabilityDto | undefined, kind: ChangeRequestKind): boolean =>
  availability?.kinds.find((k) => k.kind === kind)?.approverAvailable === false;

// …and blocks Gönder while the request would need approval — before the
// preview, or when the preview says NEEDS_APPROVAL. A change that applies at
// once (a vade move within the free days) is not blocked; the API decides
// the same way (409 NO_APPROVER_AVAILABLE).
export const blockedForNoApprover = (noApprover: boolean, preview: Pick<ChangeRequestPreviewDto, 'approval'> | null): boolean =>
  noApprover && (preview === null || preview.approval === 'NEEDS_APPROVAL');
