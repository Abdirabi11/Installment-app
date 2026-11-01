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
  // §23 düzenleme
  PROMISE_NOT_EDITABLE: 'Sonuçlanmış söz düzenlenemez, yeni söz oluşturun.',
  PROMISE_CHANGED: 'Söz siz düzenlerken başka biri tarafından değiştirildi. Liste yenilendi; tekrar deneyin.',
  PROMISE_DATE_IN_PAST: 'Söz Tarihi bugünden önce olamaz.',
  INTERVIEW_DATE_IN_FUTURE: 'Görüşme Tarihi bugünden sonra olamaz.',
  INTERVIEW_DATE_MOVED_LATER: 'Görüşme Tarihi ileri alınamaz; ancak daha erken bir tarihe düzeltilebilir.',
  PROMISE_AMOUNT_EXCEEDS_BALANCE: 'Söz Verilen Tutar dosyanın kalan borcundan büyük olamaz.',
  OWNER_NOT_ELIGIBLE: 'Sorumlu Personel bu müşteriye erişimi olan aktif bir personel olmalıdır.',
  NOTHING_TO_CHANGE: 'Hiçbir alan değişmedi.',
  INTERACTION_IN_FUTURE: 'Görüşme zamanı ileri bir tarih olamaz.',
  NOT_FOUND: 'Kayıt bulunamadı veya yetki alanınızın dışında.',
};

// ── Badge tones (see _components/crm/ui.tsx Badge) ──────────────────────────
type Tone = 'slate' | 'amber' | 'blue' | 'emerald' | 'red' | 'orange' | 'violet' | 'gray';

export const PRIORITY_TONE: Record<TaskPriorityInput, Tone> = { URGENT: 'red', HIGH: 'orange', NORMAL: 'slate', LOW: 'gray' };
export const TASK_STATUS_TONE: Record<TaskStatusInput, Tone> = { OPEN: 'amber', IN_PROGRESS: 'blue', DONE: 'emerald', CANCELLED: 'gray' };
export const PROMISE_STATUS_TONE: Record<PromiseStatusInput, Tone> = {
  PENDING: 'violet',
  KEPT: 'emerald',
  PARTIALLY_KEPT: 'amber',
  BROKEN: 'red',
  CANCELLED: 'gray',
};
export const OUTCOME_TONE: Record<InteractionOutcomeInput, Tone> = {
  PROMISE_GIVEN: 'emerald',
  WILL_PAY: 'emerald',
  WILL_PAY_PARTIAL: 'emerald',
  PAID_TO_VERIFY: 'blue',
  UNREACHABLE: 'slate',
  WRONG_RECORD: 'gray',
  OTHER: 'slate',
  DISPUTES: 'red',
  REQUESTS_RESTRUCTURE: 'amber',
  LEGAL_MATTER: 'red',
};

// Outcome chips grouped the way an agent thinks after a call.
export const OUTCOME_GROUPS: ReadonlyArray<{ label: string; outcomes: readonly InteractionOutcomeInput[] }> = [
  { label: 'Ödeme niyeti', outcomes: ['PROMISE_GIVEN', 'WILL_PAY', 'WILL_PAY_PARTIAL', 'PAID_TO_VERIFY'] },
  { label: 'Ulaşılamadı / kayıt', outcomes: ['UNREACHABLE', 'WRONG_RECORD', 'OTHER'] },
  { label: 'Dikkat gerektiren', outcomes: ['DISPUTES', 'REQUESTS_RESTRUCTURE', 'LEGAL_MATTER'] },
];

// §8 promise evaluation, in words a manager can act on. Keep in step with
// promise.service.ts evaluatePromises: runs nightly (00:20) for promises
// whose date has come, sums the customer's non-cancelled collections dated
// from the interview day to the promised day, and re-runs at once when a
// collection is posted for that customer.
export const PROMISE_AUTO_STATUS_TITLE = 'Söz durumları otomatik belirlenir';
export const PROMISE_AUTO_STATUS_TEXT =
  'Tutuldu, Kısmen Tutuldu ve Bozuldu durumları elle seçilmez. Müşterinin ödemek için söz gününün tamamı vardır: söz günü bittikten sonraki gece (00:20) sistem görüşme günü ile söz günü arasındaki gerçek tahsilat kayıtlarını toplar ve durumu buna göre günceller. Söz günü dolmadan tutarın tamamı tahsil edilirse söz hemen Tutuldu olur; eksik ödeme veya ödeme yoksa sonuç ancak gün bitince verilir. Yanlış kaydedilmiş veya geri alınmış bir sözü yalnızca iptal edebilirsiniz.';
