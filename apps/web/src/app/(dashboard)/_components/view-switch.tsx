'use client';

import { DASHBOARD_VIEWS, DASHBOARD_VIEW_LABELS, type DashboardView } from '@/lib/dashboard-view';
import { RECEIVABLE_TYPE_COLORS } from '@/lib/receivable-type-colors';

// "Birleşik | Tedavi | Ortodonti | Karşılaştır" (§4 ALACAK TÜRÜ). A
// segmented control; wraps on a phone instead of scrolling.
export function ViewSwitch({ view, onChange }: { view: DashboardView; onChange: (view: DashboardView) => void }) {
  return (
    <div role="radiogroup" aria-label="Alacak türü görünümü" className="inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
      {DASHBOARD_VIEWS.map((v) => {
        const selected = v === view;
        const dot = v === 'TEDAVI' || v === 'ORTODONTI' ? RECEIVABLE_TYPE_COLORS[v].dot : null;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(v)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500 ${
              selected ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {dot && <span aria-hidden className={`size-2 rounded-full ${dot}`} />}
            {DASHBOARD_VIEW_LABELS[v]}
          </button>
        );
      })}
    </div>
  );
}
