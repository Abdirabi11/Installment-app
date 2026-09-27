'use client';

import type { UseFormRegisterReturn } from 'react-hook-form';

type CommunicationFieldsProps = {
  language: UseFormRegisterReturn;
  channel: UseFormRegisterReturn;
  consent: UseFormRegisterReturn;
};

// §17 / KVKK — how, in what language, and whether the customer may be
// contacted automatically. Consent is an explicit, unchecked-by-default
// opt-in; without it the system sends this customer nothing.
export function CommunicationFields({ language, channel, consent }: CommunicationFieldsProps) {
  return (
    <fieldset className="grid grid-cols-1 gap-4 rounded-md border border-slate-200 p-4 sm:grid-cols-2">
      <legend className="px-1 text-sm font-medium text-slate-700">İletişim</legend>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-700">Dil</span>
        <select {...language} className="rounded-md border border-slate-300 px-3 py-2">
          <option value="TR">Türkçe</option>
          <option value="EN">English</option>
        </select>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-700">Tercih edilen kanal</span>
        <select {...channel} className="rounded-md border border-slate-300 px-3 py-2">
          <option value="SMS">SMS</option>
          <option value="EMAIL">E-posta</option>
        </select>
      </label>

      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input type="checkbox" {...consent} className="mt-1" />
        <span className="text-slate-700">
          Müşteri, ödeme hatırlatmaları ve makbuzlar için kendisiyle iletişim kurulmasına açıkça onay verdi (KVKK).
          <span className="block text-slate-500">Onay yoksa otomatik mesaj gönderilmez.</span>
        </span>
      </label>
    </fieldset>
  );
}
