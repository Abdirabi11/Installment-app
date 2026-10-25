'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

type OneTimeSecretProps = {
  title: string;
  label: string;
  value: string;
  children?: ReactNode; 
  onDone: () => void;
};





export function OneTimeSecret({ title, label, value, children, onDone }: OneTimeSecretProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [revealed, setRevealed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (copyState === 'idle') return;
    const t = setTimeout(() => setCopyState('idle'), 2500);
    return () => clearTimeout(t);
  }, [copyState]);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyState('copied');
    } catch {
      
      
      setRevealed(true);
      requestAnimationFrame(() => inputRef.current?.select());
      setCopyState('failed');
    }
  };

  return (
    <div role="alert" className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4">
      <div>
        <p className="font-semibold text-amber-900">{title}</p>
        <p className="mt-1 text-sm text-amber-800">
          Bu değer <strong>yalnızca bir kez</strong> gösterilir; sunucuda okunabilir bir kopyası tutulmaz. Kapattıktan sonra tekrar
          görüntülenemez.
        </p>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-amber-900">{label}</span>
        <div className="flex gap-2">
          <input
            ref={inputRef}
            readOnly
            type={revealed ? 'text' : 'password'}
            value={value}
            autoComplete="off"
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            className="min-w-0 flex-1 rounded-md border border-amber-300 bg-white px-3 py-2 font-mono text-sm text-slate-900"
          />
          <button
            type="button"
            onClick={() => setRevealed((r) => !r)}
            className="rounded-md border border-amber-300 bg-white px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100"
          >
            {revealed ? 'Gizle' : 'Göster'}
          </button>
          <button
            type="button"
            onClick={() => void copy()}
            className="rounded-md bg-amber-600 px-3 py-2 text-sm font-medium text-white hover:bg-amber-700"
          >
            {copyState === 'copied' ? 'Kopyalandı ✓' : 'Kopyala'}
          </button>
        </div>
        {copyState === 'failed' && <span className="text-xs text-amber-900">Otomatik kopyalanamadı — metin seçildi, elle kopyalayın.</span>}
      </label>

      {children && <div className="text-sm text-amber-900">{children}</div>}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={onDone}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Kaydettim, kapat
        </button>
      </div>
    </div>
  );
}
