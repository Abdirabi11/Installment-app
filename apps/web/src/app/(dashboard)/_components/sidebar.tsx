'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import type { Role } from '@/lib/auth-types';

type MenuItem = { label: string; href: string };

// §3's main menu, as of this sprint. Every one of these now has a real
// page — Görevler/Ödeme Sözleri/Raporlar are new this sprint, and Alacak
// Dosyaları/Tahsilatlar (previously wired to routes with no page behind
// them yet) now resolve to real list views too.
const MENU_ITEMS: MenuItem[] = [
  { label: 'Dashboard', href: '/' },
  { label: 'Müşteriler', href: '/customers' },
  { label: 'Alacak Dosyaları', href: '/files' },
  { label: 'Tahsilatlar', href: '/collections' },
  { label: 'Görevler', href: '/tasks' },
  { label: 'Ödeme Sözleri', href: '/promises' },
  { label: 'Raporlar', href: '/reports' },
];

// rbac.ts's VIEW_FILE/VIEW_DASHBOARD/VIEW_REPORTS all exclude SYSTEM_ADMIN
// — it has no financial/customer data access at all (§13.2), so none of
// this menu applies to that role. It gets exactly one link instead, below.
const canViewMainMenu = (role: Role): boolean => role !== 'SYSTEM_ADMIN';

type SidebarProps = {
  role: Role;
  open: boolean;
  onClose: () => void;
};

export function Sidebar({ role, open, onClose }: SidebarProps) {
  const pathname = usePathname();
  const items = canViewMainMenu(role) ? MENU_ITEMS : [];
  const isAdmin = role === 'SYSTEM_ADMIN';

  const linkClass = (href: string): string =>
    `rounded-md px-3 py-2 text-sm font-medium ${
      pathname === href ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <>
      {open && <div className="fixed inset-0 z-20 bg-black/30 sm:hidden" onClick={onClose} aria-hidden="true" />}
      <aside
        className={`fixed inset-y-0 left-0 z-30 flex w-64 flex-col transform border-r border-slate-200 bg-white transition-transform duration-200 ease-in-out sm:static sm:z-auto sm:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-6 py-5 text-lg font-semibold text-slate-900">Alacak Takip</div>
        <nav className="flex flex-1 flex-col gap-1 px-3">
          {items.map((item) => (
            <Link key={item.href} href={item.href} onClick={onClose} className={linkClass(item.href)}>
              {item.label}
            </Link>
          ))}
          {!isAdmin && items.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Bu rol için menü öğesi bulunmuyor.</p>}
        </nav>

        {/* Visible only to SYSTEM_ADMIN — §14.1's security screen, gated
            server-side by rbacMiddleware('MANAGE_USERS') regardless of
            whether this link is shown. */}
        {isAdmin && (
          <div className="border-t border-slate-200 px-3 py-3">
            <Link href="/admin/audit-logs" onClick={onClose} className={linkClass('/admin/audit-logs')}>
              Güvenlik &amp; Denetim
            </Link>
          </div>
        )}
      </aside>
    </>
  );
}
