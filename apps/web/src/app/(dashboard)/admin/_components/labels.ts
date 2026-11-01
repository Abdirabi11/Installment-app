import type { PermissionInput, RoleInput, WebhookEventInput } from '@alacak-takip/shared';

export const ROLE_LABELS: Record<RoleInput, string> = {
  COLLECTION_AGENT: 'Tahsilat Personeli',
  BRANCH_MANAGER: 'Şube Müdürü',
  ACCOUNTING: 'Muhasebe',
  GENERAL_MANAGER: 'Genel Müdür',
  SYSTEM_ADMIN: 'Sistem Yöneticisi',
};

export const PERMISSION_LABELS: Record<PermissionInput, { label: string; description: string }> = {
  DEBT_REDUCE: { label: 'Borç Azaltma Talebi', description: 'Bir dosyanın borcunu azaltma talebi oluşturma (onaya gider)' },
  DEBT_WRITE_OFF: { label: 'Borç Silme Talebi', description: 'Tahsil edilemeyen borcun silinmesini talep etme (onaya gider)' },
  COLLECTION_CANCEL: { label: 'Tahsilat İptali', description: 'Kaydedilmiş bir tahsilatı ters kayıtla iptal etme' },
  REFUND_ISSUE: { label: 'İade', description: 'Müşteri avansından para iadesi yapma' },
  RESTRUCTURE_APPROVE: { label: 'Yapılandırma Onayı', description: 'Ödeme planı yapılandırma taleplerini onaylama' },
  DUE_DATE_CHANGE: { label: 'Vade Değişikliği Talebi', description: 'Taksit vadelerinin değiştirilmesini talep etme (onaya gider)' },
  LEGAL_TRANSFER: { label: 'Hukuka Aktarım', description: 'Dosyayı hukuki takibe aktarma' },
  FILE_CLOSE: { label: 'Dosya Kapatma', description: 'Alacak dosyasını kapatma' },
  DUE_DATE_CHANGE_APPROVE: { label: 'Vade Değişikliği Onayı', description: 'Vade değişikliği taleplerini onaylama / reddetme (şube müdürü: kendi şubesi)' },
  DEBT_REDUCE_APPROVE: { label: 'Borç Azaltma Onayı', description: 'Borç azaltma taleplerini onaylama / reddetme' },
  DEBT_WRITE_OFF_APPROVE: { label: 'Borç Silme Onayı', description: 'Borç silme taleplerini onaylama / reddetme' },
};

export const WEBHOOK_EVENT_LABELS: Record<WebhookEventInput, { label: string; description: string }> = {
  CollectionPosted: { label: 'Tahsilat Kaydedildi', description: 'Bir tahsilat başarıyla kaydedildiğinde' },
  CollectionCancelled: { label: 'Tahsilat İptal Edildi', description: 'Bir tahsilat ters kayıtla iptal edildiğinde' },
};

// Turkish text for the admin API's DomainError codes (admin.service.ts,
// webhook.service.ts). Anything else falls back to the server's message.
export const ADMIN_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  EMAIL_TAKEN: 'Bu e-posta adresiyle kayıtlı bir kullanıcı zaten var.',
  BRANCH_NOT_FOUND: 'Seçilen şube bulunamadı veya aktif değil.',
  CANNOT_TARGET_SELF: 'Bu işlemi kendi hesabınız üzerinde yapamazsınız (görevler ayrılığı).',
  USER_INACTIVE: 'Pasif bir kullanıcıya yetki verilemez. Önce kullanıcıyı yeniden etkinleştirin.',
  USER_ALREADY_INACTIVE: 'Kullanıcı zaten pasif.',
  USER_ALREADY_ACTIVE: 'Kullanıcı zaten aktif.',
  EXPIRY_IN_PAST: 'Bitiş tarihi gelecekte olmalıdır.',
  PERMISSION_NOT_APPLICABLE: 'Bu yetki kullanıcının rolü için geçerli değil.',
  USER_HAS_OPEN_ASSIGNMENTS:
    'Kullanıcının üzerinde açık işler var (dosya, müşteri, paylaşılan müşteri veya görev). Rolünü ya da şubesini değiştirmeden önce bunları başka bir personele atayın.',
};

export const formatDateTime = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
