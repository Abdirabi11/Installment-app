import type { ReactNode } from 'react';

import { DashboardShell } from './_components/dashboard-shell';
import { ScrollToTop } from './_components/scroll-to-top';




export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <DashboardShell>{children}</DashboardShell>
      <ScrollToTop />
    </>
  );
}
