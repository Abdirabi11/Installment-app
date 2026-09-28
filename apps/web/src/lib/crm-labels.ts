import type {
  ChannelInput,
  InteractionOutcomeInput,
  PromiseStatusInput,
  TaskPriorityInput,
  TaskStatusInput,
  TaskTypeInput,
} from '@alacak-takip/shared';

// One place for the CRM vocabulary shown to agents (Turkish), shared by the
// list pages and the customer tabs.

export const CHANNEL_LABELS: Record<ChannelInput, string> = {
  PHONE: 'Telefon',
  WHATSAPP: 'WhatsApp',
  SMS: 'SMS',
  EMAIL: 'E-posta',
  IN_PERSON: 'Yüz Yüze',
  OTHER: 'Diğer',
};

export const OUTCOME_LABELS: Record<InteractionOutcomeInput, string> = {
  UNREACHABLE: 'Ulaşılamadı',
  WILL_PAY: 'Ödeyecek',
  PAID_TO_VERIFY: 'Ödediğini söylüyor (kontrol edilecek)',
  PROMISE_GIVEN: 'Ödeme sözü verdi',
  WILL_PAY_PARTIAL: 'Kısmi ödeyecek',
  DISPUTES: 'Borca itiraz ediyor',
  REQUESTS_RESTRUCTURE: 'Yapılandırma istiyor',
  LEGAL_MATTER: 'Hukuki konu',
  WRONG_RECORD: 'Yanlış kayıt / numara',
  OTHER: 'Diğer',
};

export const OUTCOME_STYLES: Record<InteractionOutcomeInput, string> = {
  UNREACHABLE: 'bg-slate-100 text-slate-700',
  WILL_PAY: 'bg-emerald-100 text-emerald-800',
  PAID_TO_VERIFY: 'bg-sky-100 text-sky-800',
  PROMISE_GIVEN: 'bg-emerald-100 text-emerald-800',
  WILL_PAY_PARTIAL: 'bg-emerald-50 text-emerald-700',
  DISPUTES: 'bg-red-100 text-red-800',
  REQUESTS_RESTRUCTURE: 'bg-amber-100 text-amber-800',
  LEGAL_MATTER: 'bg-red-100 text-red-800',
  WRONG_RECORD: 'bg-slate-100 text-slate-500',
  OTHER: 'bg-slate-100 text-slate-700',
};

// §8: only the nightly evaluator moves a promise out of PENDING, from the
// money actually collected; the UI shows its answer, it does not decide it.
export const PROMISE_STATUS_LABELS: Record<PromiseStatusInput, string> = {
  PENDING: 'Bekliyor',
  KEPT: 'Tutuldu',
  PARTIALLY_KEPT: 'Kısmen Tutuldu',
  BROKEN: 'Bozuldu',
  CANCELLED: 'İptal Edildi',
};

export const PROMISE_STATUS_STYLES: Record<PromiseStatusInput, string> = {
  PENDING: 'bg-slate-100 text-slate-700',
  KEPT: 'bg-emerald-100 text-emerald-800',
  PARTIALLY_KEPT: 'bg-amber-100 text-amber-800',
  BROKEN: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-slate-100 text-slate-400',
};

export const TASK_TYPE_LABELS: Record<TaskTypeInput, string> = {
  OVERDUE_CALL: 'Gecikmiş Arama',
  PROMISE_FOLLOWUP: 'Söz Takibi',
  DOCUMENT_REQUEST: 'Belge Talebi',
  LEGAL_PREP: 'Hukuki Hazırlık',
  OTHER: 'Diğer',
};

export const TASK_STATUS_LABELS: Record<TaskStatusInput, string> = {
  OPEN: 'Açık',
  IN_PROGRESS: 'Devam Ediyor',
  DONE: 'Tamamlandı',
  CANCELLED: 'İptal',
};

export const TASK_STATUS_STYLES: Record<TaskStatusInput, string> = {
  OPEN: 'bg-amber-100 text-amber-800',
  IN_PROGRESS: 'bg-sky-100 text-sky-800',
  DONE: 'bg-emerald-100 text-emerald-800',
  CANCELLED: 'bg-slate-100 text-slate-400',
};

export const PRIORITY_LABELS: Record<TaskPriorityInput, string> = {
  LOW: 'Düşük',
  NORMAL: 'Normal',
  HIGH: 'Yüksek',
  URGENT: 'Acil',
};

// Error codes the CRM endpoints can return, in Turkish.
export const CRM_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  TASK_OWNER_INVALID: 'Görev sorumlusu bu dosyada çalışabilecek aktif bir personel olmalıdır.',
  TASK_ALREADY_CLOSED: 'Bu görev zaten kapatılmış.',
  PROMISE_NOT_PENDING: 'Yalnızca bekleyen bir söz iptal edilebilir; bu söz değerlendirilmiş veya iptal edilmiş.',
  INTERACTION_IN_FUTURE: 'Görüşme zamanı ileri bir tarih olamaz.',
  NOT_FOUND: 'Kayıt bulunamadı veya yetki alanınızın dışında.',
};
