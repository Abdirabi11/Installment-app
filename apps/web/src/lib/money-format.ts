import { money, parseCurrency, toMajorUnitsString } from '@alacak-takip/shared';

// Unlike dashboard-money.ts's DashboardKpis (which carry no currency field
// at all), every ReceivableFile/Installment DTO has its own `currency` —
// this formats a minor-units string against whatever that record's actual
// currency is, never a hardcoded assumption.
export const formatMinorUnits = (minorUnits: string, currency: string): string =>
  `${toMajorUnitsString(money(BigInt(minorUnits), parseCurrency(currency)))} ${currency}`;
