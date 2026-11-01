'use client';

import { RECEIVABLE_TYPE_LABELS } from '@alacak-takip/shared';

import { AGING_LABELS, HEALTH_LABELS, type Drilldown } from '@/lib/drilldown';
import { useStaffOptions } from '@/lib/lookup-api';

const DAY = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayLabel = (ymd: string): string => {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return DAY.format(Date.UTC(y, m - 1, d));
};

// The dashboard filters a list was opened with, each removable — so a list
// reached from a chart never looks unfiltered.
export function DrilldownChips({ drilldown, onClear }: { drilldown: Drilldown; onClear: (key: keyof Drilldown) => void }) {
  const staff = useStaffOptions(drilldown.staffId !== undefined);
  const chips: Array<{ key: keyof Drilldown; label: string }> = [];
  if (drilldown.health && !drilldown.agingBucket) chips.push({ key: 'health', label: HEALTH_LABELS[drilldown.health] });
  if (drilldown.agingBucket) chips.push({ key: 'agingBucket', label: `Gecikme: ${AGING_LABELS[drilldown.agingBucket]}` });
  if (drilldown.staffId) {
    const name = staff.data?.find((s) => s.id === drilldown.staffId)?.fullName;
    chips.push({ key: 'staffId', label: `Personel: ${name ?? '…'}` });
  }
  if (drilldown.type) chips.push({ key: 'type', label: `Alacak Türü: ${RECEIVABLE_TYPE_LABELS[drilldown.type]}` });
  if (drilldown.dueDateFrom && drilldown.dueDateTo) {
    chips.push({ key: 'dueDateFrom', label: `Vadesi ${dayLabel(drilldown.dueDateFrom)} – ${dayLabel(drilldown.dueDateTo)}, ödenmemiş` });
  }
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Gösterge panelinden gelen filtreler">
      <span className="text-slate-500">Gösterge panelinden:</span>
      {chips.map((c) => (
        <span key={c.key} className="inline-flex items-center gap-1 rounded-full bg-slate-900 py-1 pl-3 pr-1 text-xs font-medium text-white">
          {c.label}
          <button type="button" onClick={() => onClear(c.key)} aria-label={`${c.label} filtresini kaldır`} className="rounded-full px-1.5 hover:bg-white/20">
            ×
          </button>
        </span>
      ))}
    </div>
  );
}
