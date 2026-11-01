import { isAxiosError } from 'axios';

// Mirrors packages/api/src/middlewares/error.middleware.ts's ErrorBody —
// every error response from the API has this exact shape.
export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

const isApiErrorBody = (data: unknown): data is ApiErrorBody =>
  typeof data === 'object' &&
  data !== null &&
  'error' in data &&
  typeof (data as { error: unknown }).error === 'object' &&
  (data as { error: { message?: unknown } }).error !== null &&
  typeof (data as { error: { message?: unknown } }).error.message === 'string';

// A single place to turn "whatever axios threw" into a string a form can
// show next to its fields, instead of every call site re-deriving it.
export const getApiErrorMessage = (error: unknown, fallback = 'Something went wrong. Please try again.'): string => {
  if (isAxiosError(error) && isApiErrorBody(error.response?.data)) {
    // Turkish text for the codes any screen can hit; the server's own
    // (English, developer-facing) message otherwise.
    return COMMON_ERROR_MESSAGES[error.response.data.error.code] ?? error.response.data.error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return fallback;
};

export const getApiErrorCode = (error: unknown): string | undefined =>
  isAxiosError(error) && isApiErrorBody(error.response?.data) ? error.response.data.error.code : undefined;

// VALIDATION_ERROR's details are the ZodError issues (error.middleware.ts).
// Only the first path segment is kept: that is the form field it belongs to.
export type FieldIssue = { field: string; message: string };

export const getValidationIssues = (error: unknown): FieldIssue[] => {
  if (!isAxiosError(error) || !isApiErrorBody(error.response?.data) || error.response.data.error.code !== 'VALIDATION_ERROR') {
    return [];
  }
  const details = error.response.data.error.details;
  if (!Array.isArray(details)) return [];
  return details.flatMap((issue: unknown) => {
    if (typeof issue !== 'object' || issue === null) return [];
    const { path, message } = issue as { path?: unknown; message?: unknown };
    const field = Array.isArray(path) && (typeof path[0] === 'string' || typeof path[0] === 'number') ? String(path[0]) : '';
    return typeof message === 'string' ? [{ field, message }] : [];
  });
};

// The API's messages are English and written for developers; a screen
// passes Turkish text for the codes its users can actually hit. Unknown
// codes fall back to the server's own message, so nothing is swallowed.
export const describeApiError = (error: unknown, messages: Readonly<Record<string, string>> = {}, fallback?: string): string => {
  if (isAxiosError(error) && error.response?.status === 429) {
    // A locked password confirmation is its own message, not "too many requests".
    if (getApiErrorCode(error) === 'PASSWORD_CONFIRMATION_RATE_LIMITED') return COMMON_ERROR_MESSAGES['PASSWORD_CONFIRMATION_RATE_LIMITED'] ?? '';
    return 'Çok fazla istek gönderildi. Lütfen biraz sonra tekrar deneyin.';
  }
  if (isAxiosError(error) && !error.response) {
    return 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.';
  }
  const code = getApiErrorCode(error);
  if (code !== undefined) {
    const known = messages[code] ?? COMMON_ERROR_MESSAGES[code];
    if (known !== undefined) return known;
  }
  return getApiErrorMessage(error, fallback);
};

const COMMON_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  VALIDATION_ERROR: 'Girilen bilgiler geçersiz; işaretli alanları kontrol edin.',
  ASSIGNEE_NOT_IN_BRANCH: 'Sorumlu personel, kaydın şubesinde çalışan aktif bir tahsilat personeli veya şube müdürü olmalıdır.',
  ROLE_NOT_ELIGIBLE: 'Bu işlem için rolünüz yetkili değil.',
  PERMISSION_MISSING: 'Bu işlem için gerekli yetkiye sahip değilsiniz.',
  IDEMPOTENCY_REQUEST_IN_PROGRESS: 'Bu işlem zaten işleniyor; birkaç saniye sonra sonucu kontrol edin.',
  IDEMPOTENCY_KEY_REUSED: 'Bu form daha önce farklı bilgilerle gönderildi. Sayfayı yenileyip tekrar deneyin.',
  // Password confirmation for high-risk actions (ConfirmActionDialog shows
  // these next to the password field; elsewhere they are the fallback).
  PASSWORD_CONFIRMATION_REQUIRED: 'Bu işlem için mevcut şifrenizle onay gerekiyor.',
  PASSWORD_CONFIRMATION_FAILED: 'Şifre hatalı.',
  PASSWORD_CONFIRMATION_RATE_LIMITED: 'Çok fazla hatalı şifre denemesi. Lütfen 15 dakika sonra tekrar deneyin.',
  NOT_FOUND: 'Kayıt bulunamadı.',
  CUSTOMER_REQUIRED_FIELDS_MISSING: 'Telefon, adres ve kimlik numarası (bireysel müşteri için TCKN, kurumsal müşteri için Vergi No) zorunludur.',
  // §13.1 customer identity & single-branch rule.
  CUSTOMER_ALREADY_EXISTS: 'Bu kimlik numarası veya telefon başka bir müşteriye kayıtlı.',
  CUSTOMER_NO_TAKEN: 'Bu müşteri numarası zaten kullanılıyor.',
  CUSTOMER_BRANCH_NOT_AUTHORIZED: 'Bu şubenin müşteriye erişimi yok. Dosya açmak için Muhasebe veya Genel Müdür’den şube erişimi isteyin.',
  SHARED_CUSTOMER_HOME_LOCKED: 'Paylaşılan bir müşterinin şubesini veya sorumlusunu yalnızca ana şube, Muhasebe veya Genel Müdür değiştirebilir.',
  BRANCH_ACCESS_HOME_BRANCH: 'Bu şube zaten müşterinin ana şubesi.',
  BRANCH_ACCESS_ALREADY_GRANTED: 'Bu şubenin müşteriye erişimi zaten var.',
  BRANCH_ACCESS_ALREADY_REVOKED: 'Bu erişim zaten kaldırılmış.',
  BRANCH_ACCESS_IN_USE: 'Şubenin bu müşteriye ait açık (taslak veya aktif) dosyası var; erişim kaldırılmadan önce dosyalar kapatılmalı veya iptal edilmelidir.',
  BRANCH_INACTIVE: 'Pasif bir şubeye erişim verilemez.',
};
