import { formatMinorUnits } from './money-format';

// DashboardKpis (dashboard-types.ts) carries bare minor-unit strings with no
// currency field — the aggregate query sums across files without grouping
// by currency (packages/api/src/repositories/sql/reports.repository.ts).
// Every ReceivableFile column in prisma/schema.prisma is `currency Char(3)`
// (multi-currency capable), so this hardcoded 'TRY' is a display-layer
// assumption, not a guarantee from the API — a genuinely multi-currency
// portfolio would need per-currency totals from the endpoint first.
export const formatDashboardAmount = (minorUnits: string): string => formatMinorUnits(minorUnits, 'TRY');
