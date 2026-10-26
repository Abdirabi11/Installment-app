import { frontDeskWindow } from '@alacak-takip/domain';
import type { FrontDeskListQueryInput } from '@alacak-takip/shared';

import {
  listCollectedPayments,
  listExpectedInstallments,
  listMissedInstallments,
  type FrontDeskCollection,
  type FrontDeskInstallment,
  type FrontDeskPage,
} from '../repositories/sql/frontDesk.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { istanbulDate, localDateToJsDate } from './localDate.util.js';

// Banko Ekranı. "Today" is the İstanbul calendar day; the window is turned
// into calendar days by the pure domain function, and the repository
// applies the caller's §13.1 scope from the AuthContext. Every response
// says which days it covers, so the screen can label them.

type Window = { from: string; to: string } | null;
export type FrontDeskListDto<T> = FrontDeskPage<T> & { window: Window };

const iso = (d: Date): string => d.toISOString().slice(0, 10);

export const getExpectedInstallments = async (auth: AuthContext, q: FrontDeskListQueryInput, now: Date): Promise<FrontDeskListDto<FrontDeskInstallment>> => {
  const today = istanbulDate(now);
  const w = frontDeskWindow(today, q.window, 'AHEAD');
  const [from, to] = [localDateToJsDate(w.from), localDateToJsDate(w.to)];
  const page = await listExpectedInstallments(auth, localDateToJsDate(today), from, to, q);
  return { ...page, window: { from: iso(from), to: iso(to) } };
};

export const getCollectedPayments = async (auth: AuthContext, q: FrontDeskListQueryInput, now: Date): Promise<FrontDeskListDto<FrontDeskCollection>> => {
  const w = frontDeskWindow(istanbulDate(now), q.window, 'BEHIND');
  const [from, to] = [localDateToJsDate(w.from), localDateToJsDate(w.to)];
  const page = await listCollectedPayments(auth, from, to, q);
  return { ...page, window: { from: iso(from), to: iso(to) } };
};

// No window: every installment still unpaid past its due date.
export const getMissedInstallments = async (auth: AuthContext, q: FrontDeskListQueryInput, now: Date): Promise<FrontDeskListDto<FrontDeskInstallment>> => {
  const page = await listMissedInstallments(auth, localDateToJsDate(istanbulDate(now)), q);
  return { ...page, window: null };
};
