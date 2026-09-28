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
  NOTHING_TO_APPLY: 'Mahsup edilecek dosyada ödenecek açık taksit yok; başka bir seçenek belirleyin.',
  OUT_OF_SCOPE: 'Bu dosya (veya mahsup edilecek dosya) yetki alanınızın dışında.',
  NOT_FOUND: 'Dosya bulunamadı.',
};

export const collectionErrorText = (code: string, fallback: string): string => COLLECTION_ERROR_MESSAGES[code] ?? fallback;
