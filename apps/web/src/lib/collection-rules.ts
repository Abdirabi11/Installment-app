import type { Role } from './auth-types';




export const BACKDATE_WINDOW_DAYS = 3;
export const MIN_BACKDATE_REASON_LENGTH = 10;



export const isPostingSupervisor = (role: Role | undefined): boolean =>
  role === 'BRANCH_MANAGER' || role === 'ACCOUNTING' || role === 'GENERAL_MANAGER';


export const daysBack = (dateInput: string, todayInput: string): number => {
  const toDay = (v: string): number => {
    const [y = 1970, m = 1, d = 1] = v.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 86_400_000;
  };
  return toDay(todayInput) - toDay(dateInput);
};
