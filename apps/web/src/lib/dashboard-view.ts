import type { ReceivableTypeInput } from '@alacak-takip/shared';

// The dashboard's view switch (§4 ALACAK TÜRÜ, client decision):
// Birleşik (both types together), Tedavi, Ortodonti, or Karşılaştır (both
// side by side). Kept in the URL (?type=…) so links and the back button
// work; the last choice is also remembered in this browser.
export const DASHBOARD_VIEWS = ['ALL', 'TEDAVI', 'ORTODONTI', 'COMPARE'] as const;
export type DashboardView = (typeof DASHBOARD_VIEWS)[number];

export const DASHBOARD_VIEW_LABELS: Readonly<Record<DashboardView, string>> = {
  ALL: 'Birleşik',
  TEDAVI: 'Tedavi',
  ORTODONTI: 'Ortodonti',
  COMPARE: 'Karşılaştır',
};

export const isDashboardView = (v: string | null | undefined): v is DashboardView => (DASHBOARD_VIEWS as readonly string[]).includes(v ?? '');

// The view from ?type=; absent or unknown → the remembered one → Birleşik.
export const resolveView = (param: string | null, remembered: string | null): DashboardView =>
  isDashboardView(param) ? param : isDashboardView(remembered) ? remembered : 'ALL';

// What the API is asked for: one type, or both (Birleşik and Karşılaştır —
// the latter reads the response's byType).
export const viewReceivableType = (view: DashboardView): ReceivableTypeInput | undefined =>
  view === 'TEDAVI' || view === 'ORTODONTI' ? view : undefined;

// The URL with the view set; Birleşik is the default and leaves no param.
export const withView = (search: string, view: DashboardView): string => {
  const params = new URLSearchParams(search);
  if (view === 'ALL') params.delete('type');
  else params.set('type', view);
  const q = params.toString();
  return q ? `?${q}` : '?';
};

const STORAGE_KEY = 'dashboard.view';

// Browser storage can be missing or throw (private mode, blocked site
// data): the dashboard works without it.
export const readStoredView = (): string | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

export const storeView = (view: DashboardView): void => {
  try {
    window.localStorage.setItem(STORAGE_KEY, view);
  } catch {
    // ignore — remembering is a convenience
  }
};
