import { money, parseCurrency, toMajorUnitsString } from '@alacak-takip/shared';

// DashboardKpis (dashboard-types.ts) carries bare minor-unit strings with no
// currency field — the aggregate query sums across files without grouping
// by currency (packages/api/src/repositories/sql/reports.repository.ts).
// Every ReceivableFile column in prisma/schema.prisma is `currency Char(3)`
// (multi-currency capable), so this hardcoded 'TRY' is a display-layer
// assumption, not a guarantee from the API — flagged here rather than
// buried, since a genuinely multi-currency portfolio would need the
// endpoint to return per-currency totals before this could be correct.
const DASHBOARD_CURRENCY = parseCurrency('TRY');

// toMajorUnitsString (packages/shared/money) does the bigint-safe
// minor-to-major conversion; this only adds the currency suffix for display.
export const formatDashboardAmount = (minorUnits: string): string =>
  `${toMajorUnitsString(money(BigInt(minorUnits), DASHBOARD_CURRENCY))} ₺`;
