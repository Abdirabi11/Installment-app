import { formatMinorUnits } from './money-format';








export const formatDashboardAmount = (minorUnits: string): string => formatMinorUnits(minorUnits, 'TRY');
