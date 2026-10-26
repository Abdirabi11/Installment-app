import type { ReactNode } from 'react';

import { DashboardShell } from './_components/dashboard-shell';
import { ScrollToTop } from './_components/scroll-to-top';

// Stays a Server Component — all the interactivity (session restore,
// mobile nav state, logout) lives in DashboardShell ("use client"); the
// scroll-to-top button is its own small client island, on every page.
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <DashboardShell>{children}</DashboardShell>
      <ScrollToTop />
    </>
  );
}
