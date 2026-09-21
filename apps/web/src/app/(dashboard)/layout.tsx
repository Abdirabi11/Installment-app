import type { ReactNode } from 'react';

import { DashboardShell } from './_components/dashboard-shell';

// Stays a Server Component — all the interactivity (session restore,
// mobile nav state, logout) lives in DashboardShell ("use client").
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <DashboardShell>{children}</DashboardShell>;
}
