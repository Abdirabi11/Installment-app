'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { useAuthStore } from '@/store/auth.store';

// The two halves of "Güvenlik & Denetim". Security events are SYSTEM_ADMIN
// only (MANAGE_USERS); the financial trail is also open to the
// GENERAL_MANAGER (VIEW_FINANCIAL_AUDIT), who sees just that tab.
const TABS = [
  { label: 'Güvenlik Olayları', href: '/admin/audit-logs', adminOnly: true },
  { label: 'Finansal Denetim', href: '/admin/financial-audit', adminOnly: false },
] as const;

export function AuditTabs() {
  const pathname = usePathname();
  const isAdmin = useAuthStore((s) => s.user?.role) === 'SYSTEM_ADMIN';
  const tabs = TABS.filter((t) => isAdmin || !t.adminOnly);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold text-slate-900">Güvenlik &amp; Denetim</h1>
      <nav aria-label="Denetim bölümleri" className="flex gap-1 border-b border-slate-200">
        {tabs.map((t) => {
          const active = pathname === t.href;
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? 'page' : undefined}
              className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
                active ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
