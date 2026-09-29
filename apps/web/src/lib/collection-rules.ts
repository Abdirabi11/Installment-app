import type { Role } from './auth-types';

// Mirrors of the server's posting controls (packages/api env.ts defaults,
// @alacak-takip/domain checkCollectionControls). The server decides; these
// only let the form explain a rule before it is hit.
export const BACKDATE_WINDOW_DAYS = 3;
export const MIN_BACKDATE_REASON_LENGTH = 10;

// Branch managers, accounting and the general manager may backdate past the
// window (with a reason) and handle large or refundable overpayments.
export const isPostingSupervisor = (role: Role | undefined): boolean =>
  role === 'BRANCH_MANAGER' || role === 'ACCOUNTING' || role === 'GENERAL_MANAGER';

// Whole days from a YYYY-MM-DD date input to today's date input.
export const daysBack = (dateInput: string, todayInput: string): number => {
  const toDay = (v: string): number => {
    const [y = 1970, m = 1, d = 1] = v.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 86_400_000;
  };
  return toDay(todayInput) - toDay(dateInput);
};
