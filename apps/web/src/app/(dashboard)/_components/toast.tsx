'use client';

export type ToastItem = { id: string; message: string; href?: string; linkLabel?: string };

type ToastStackProps = {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
};

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) {
    return null;
  }

  return (
    <div className="fixed right-4 top-4 z-50 flex flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="relative w-80 rounded-lg border border-slate-200 bg-white p-4 pr-8 shadow-lg">
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Kapat"
            className="absolute right-2 top-2 text-slate-400 hover:text-slate-600"
          >
            ×
          </button>
          <p className="text-sm text-slate-700">{t.message}</p>
          {t.href && (
            <a
              href={t.href}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-block text-sm font-medium text-slate-900 underline underline-offset-2"
            >
              {t.linkLabel ?? 'İndir'}
            </a>
          )}
        </div>
      ))}
    </div>
  );
}
