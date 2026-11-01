// Turkish text for every code a collection posting can fail with — the
// allocation engine's own codes (@alacak-takip/domain allocate(), shown
// live in the preview) and collection.service.ts's DomainErrors (from the
// API). The engine's messages are English and carry raw minor units
// ("Splits sum to 12345 but amount is …"), so they are never shown as-is.
export const COLLECTION_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  // allocate()
  ZERO_AMOUNT: 'Tutar sıfırdan büyük olmalıdır.',
  NEGATIVE_AMOUNT: 'Tutar negatif olamaz.',
  INSTALLMENT_NOT_FOUND: 'Seçilen taksit bu planda bulunamadı. Sayfayı yenileyin.',
  MANUAL_SPLITS_EMPTY: 'Manuel dağıtımda en az bir taksite tutar girin.',
  MANUAL_SPLIT_NON_POSITIVE: 'Manuel dağıtımdaki her tutar sıfırdan büyük olmalıdır.',
  MANUAL_SPLIT_DUPLICATE_INSTALLMENT: 'Aynı taksit iki kez seçilmiş.',
  MANUAL_SPLIT_EXCEEDS_REMAINING: 'Bir taksite kalan borcundan fazla tutar yazılamaz.',
  MANUAL_SPLIT_SUM_MISMATCH: 'Manuel dağıtım toplamı tahsilat tutarına eşit olmalıdır.',
  // collection.service.ts
  FILE_NOT_ACTIVE: 'Bu dosya aktif değil; tahsilat alınamaz.',
  NO_ACTIVE_PLAN: 'Bu dosyanın aktif bir taksit planı yok.',
  OLDER_OVERDUE_REQUIRES_ACKNOWLEDGEMENT: 'Hedeflenen taksitten daha eski gecikmiş taksit var; devam etmek için onay gerekiyor.',
  REMAINDER_DISPOSITION_REQUIRED:
    'Taksitler bu arada değişmiş: tutarın bir kısmı artık hiçbir taksite dağıtılamıyor. Fazla ödeme için bir seçim yapın.',
  OFFSET_TARGET_INVALID: 'Mahsup edilecek dosya aynı müşteriye ait, aktif ve farklı bir dosya olmalıdır.',
  CURRENCY_MISMATCH: 'Mahsup edilecek dosya farklı bir para biriminde.',
  // cancellation / correction (cancelCollectionCore) and advances
  COLLECTION_ALREADY_CANCELLED: 'Bu tahsilat zaten iptal edilmiş.',
  DOWN_PAYMENT_NOT_CANCELLABLE: 'Peşinat tahsilatı iptal edilemez veya düzeltilemez.',
  ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE: 'Avanstan yapılan bir uygulama bu yolla iptal edilemez veya düzeltilemez.',
  COLLECTION_ADVANCE_IN_USE:
    'Bu tahsilatın fazla ödemesinden oluşan avans kısmen veya tamamen kullanılmış ya da iade edilmiş; tahsilat iptal edilemez. Muhasebe ile görüşün.',
  // The file's debt was written off (borç silme): nothing can become owed
  // again on it (client, 2026-11-01).
  FILE_WRITTEN_OFF: 'Bu dosyanın borcu silinmiş; tahsilatları iptal edilemez veya düzeltilemez. Muhasebe ile görüşün.',
  COLLECTION_NOT_IN_FILE: 'Tahsilat bu dosyaya ait değil.',
  INSUFFICIENT_ADVANCE_BALANCE: 'Tutar, müşterinin kullanılabilir avans bakiyesini aşıyor. Bakiye bu arada değişmiş olabilir.',
  ADVANCE_VOIDED: 'Bu avans, kaynağı olan tahsilat iptal edildiği için geçersiz.',
  ADVANCE_CUSTOMER_MISMATCH: 'Avans bu dosyanın müşterisine ait değil.',
  NOTHING_TO_APPLY: 'Seçilen dosyada ödenecek açık taksit yok; başka bir dosya veya seçenek belirleyin.',
  OUT_OF_SCOPE: 'Bu dosya (veya mahsup edilecek dosya) yetki alanınızın dışında.',
  // posting controls (domain checkCollectionControls)
  PAID_AT_IN_FUTURE: 'Ödeme tarihi ileri bir tarih olamaz.',
  PAID_AT_BEFORE_FILE: 'Ödeme tarihi dosyanın açıldığı tarihten önce olamaz.',
  BACKDATE_REQUIRES_SUPERVISOR: '3 günden eski tarihli tahsilatı yalnızca şube müdürü, muhasebe veya genel müdür girebilir.',
  BACKDATE_REASON_REQUIRED: 'Geriye tarihli tahsilat için en az 10 karakterlik bir gerekçe girin.',
  COLLECTION_AMOUNT_OVER_LIMIT: 'Tek seferde girilebilecek en yüksek tahsilat tutarı aşıldı. Tutarı kontrol edin.',
  REFUND_DISPOSITION_REQUIRES_SUPERVISOR: 'Fazla ödemeyi iade için yalnızca şube müdürü, muhasebe veya genel müdür işaretleyebilir.',
  OVERPAYMENT_REQUIRES_SUPERVISOR: 'Bu büyüklükte bir fazla ödemeyi yalnızca şube müdürü, muhasebe veya genel müdür girebilir.',
  NOT_FOUND: 'Dosya bulunamadı.',
};

export const collectionErrorText = (code: string, fallback: string): string => COLLECTION_ERROR_MESSAGES[code] ?? fallback;
