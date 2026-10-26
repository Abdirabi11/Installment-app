import { currencySchema, format as formatMoney } from '@alacak-takip/shared';
import type { LocalDate } from '@alacak-takip/domain';

// §17 "Template rendering is centralised, Turkish and English, with the
// customer's language on the customer record." SMS text is kept short and
// plain (one segment where possible); e-mail adds a subject.
export type TemplateName = 'COLLECTION_RECEIPT' | 'DUE_REMINDER' | 'OVERDUE_NOTICE' | 'PROMISE_REMINDER';
export type Language = 'TR' | 'EN';

export type TemplateVars = {
  customerName: string;
  amountMinor: bigint;
  currency: string;
  date: LocalDate; // payment date, due date or promised date
  fileNo: string;
  receiptNo?: string;
};

export type Rendered = { subject: string; text: string };

const LOCALE: Record<Language, string> = { TR: 'tr-TR', EN: 'en-GB' };

const formatDate = (d: LocalDate, language: Language): string =>
  new Intl.DateTimeFormat(LOCALE[language], { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(d.year, d.month - 1, d.day)),
  );

type Strings = { subject: string; body: (v: Record<'name' | 'amount' | 'date' | 'fileNo' | 'receiptNo', string>) => string };

const TEMPLATES: Record<TemplateName, Record<Language, Strings>> = {
  COLLECTION_RECEIPT: {
    TR: {
      subject: 'Ödemeniz alındı',
      body: (v) => `Sayın ${v.name}, ${v.date} tarihli ${v.amount} tutarındaki ödemeniz alınmıştır (dosya ${v.fileNo}, makbuz ${v.receiptNo}). Teşekkür ederiz.`,
    },
    EN: {
      subject: 'Payment received',
      body: (v) => `Dear ${v.name}, we have received your payment of ${v.amount} on ${v.date} (file ${v.fileNo}, receipt ${v.receiptNo}). Thank you.`,
    },
  },
  DUE_REMINDER: {
    TR: {
      subject: 'Ödeme hatırlatması',
      body: (v) => `Sayın ${v.name}, ${v.fileNo} numaralı dosyanızın ${v.amount} tutarındaki taksitinin son ödeme tarihi bugün (${v.date}).`,
    },
    EN: {
      subject: 'Payment reminder',
      body: (v) => `Dear ${v.name}, the instalment of ${v.amount} on file ${v.fileNo} is due today (${v.date}).`,
    },
  },
  OVERDUE_NOTICE: {
    TR: {
      subject: 'Gecikmiş ödeme',
      body: (v) => `Sayın ${v.name}, ${v.fileNo} numaralı dosyanızın ${v.date} vadeli ${v.amount} tutarındaki taksiti gecikmiştir. Lütfen en kısa sürede ödeme yapınız.`,
    },
    EN: {
      subject: 'Overdue payment',
      body: (v) => `Dear ${v.name}, the instalment of ${v.amount} on file ${v.fileNo}, due ${v.date}, is overdue. Please pay as soon as possible.`,
    },
  },
  PROMISE_REMINDER: {
    TR: {
      subject: 'Ödeme sözü hatırlatması',
      body: (v) => `Sayın ${v.name}, ${v.date} tarihinde ${v.amount} ödeme sözünüzü hatırlatırız (dosya ${v.fileNo}).`,
    },
    EN: {
      subject: 'Payment promise reminder',
      body: (v) => `Dear ${v.name}, a reminder of your promise to pay ${v.amount} on ${v.date} (file ${v.fileNo}).`,
    },
  },
};

export const renderTemplate = (template: TemplateName, language: Language, vars: TemplateVars): Rendered => {
  const strings = TEMPLATES[template][language];
  const amount = formatMoney({ amount: vars.amountMinor, currency: currencySchema.parse(vars.currency) }, LOCALE[language]);
  return {
    subject: strings.subject,
    text: strings.body({
      name: vars.customerName,
      amount,
      date: formatDate(vars.date, language),
      fileNo: vars.fileNo,
      receiptNo: vars.receiptNo ?? '',
    }),
  };
};

// Automated collection messages — the ones the İYS legal gate
// (AUTOMATED_DEBTOR_SMS_ENABLED) covers for SMS. A receipt is transactional:
// the customer just paid and is told so.
export const isAutomatedCollectionMessage = (template: TemplateName): boolean => template !== 'COLLECTION_RECEIPT';
