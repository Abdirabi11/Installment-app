'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import type { Role } from '@/lib/auth-types';

type MenuItem = { label: string; href: string };





const MENU_ITEMS: MenuItem[] = [
  { label: 'Gösterge Paneli', href: '/' },
  { label: 'Müşteriler', href: '/customers' },
  { label: 'Alacak Dosyaları', href: '/files' },
  { label: 'Tahsilatlar', href: '/collections' },
  { label: 'Görevler', href: '/tasks' },
  { label: 'Ödeme Sözleri', href: '/promises' },
  { label: 'Raporlar', href: '/reports' },
];




const GENERAL_MANAGER_ITEMS: MenuItem[] = [
  { label: 'Şubeler', href: '/admin/branches' },
  { label: 'Finansal Denetim', href: '/admin/financial-audit' },
];

const ADMIN_ITEMS: MenuItem[] = [
  { label: 'Kullanıcılar', href: '/admin/users' },
  { label: 'Şubeler', href: '/admin/branches' },
  { label: 'Webhook Abonelikleri', href: '/admin/webhooks' },
  { label: 'Güvenlik & Denetim', href: '/admin/audit-logs' },
];




const canViewMainMenu = (role: Role): boolean => role !== 'SYSTEM_ADMIN';

type SidebarProps = {
  role: Role;
  open: boolean;
  onClose: () => void;
};

export function Sidebar({ role, open, onClose }: SidebarProps) {
  const pathname = usePathname();
  const items = canViewMainMenu(role) ? [...MENU_ITEMS, ...(role === 'GENERAL_MANAGER' ? GENERAL_MANAGER_ITEMS : [])] : [];
  const isAdmin = role === 'SYSTEM_ADMIN';

  
  
  const isActive = (href: string): boolean =>
    pathname === href ||
    (href.startsWith('/admin/') && pathname.startsWith(`${href}/`)) ||
    (href === '/admin/audit-logs' && pathname === '/admin/financial-audit');
  const linkClass = (href: string): string =>
    `rounded-md px-3 py-2 text-sm font-medium ${
      isActive(href) ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <>
      {open && <div className="fixed inset-0 z-20 bg-black/30 sm:hidden" onClick={onClose} aria-hidden="true" />}
      <aside
        
        
        
        className={`fixed inset-y-0 left-0 z-30 flex w-64 flex-col overflow-y-auto transform border-r border-slate-200 bg-white transition-transform duration-200 ease-in-out sm:sticky sm:top-0 sm:z-auto sm:h-screen sm:self-start sm:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-6 py-5 text-lg font-semibold text-slate-900">TAKSİT TAKİP SİSTEMİ</div>
        <nav className="flex flex-1 flex-col gap-1 px-3">
          {items.map((item) => (
            <Link key={item.href} href={item.href} onClick={onClose} className={linkClass(item.href)}>
              {item.label}
            </Link>
          ))}
          {!isAdmin && items.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Bu rol için menü öğesi bulunmuyor.</p>}
        </nav>

        {/* Visible only to SYSTEM_ADMIN — every /admin route is gated
            server-side by rbacMiddleware regardless of whether these links
            are shown. */}
        {isAdmin && (
          <nav className="flex flex-col gap-1 border-t border-slate-200 px-3 py-3">
            {ADMIN_ITEMS.map((item) => (
              <Link key={item.href} href={item.href} onClick={onClose} className={linkClass(item.href)}>
                {item.label}
              </Link>
            ))}
          </nav>
        )}
      </aside>
    </>
  );
}
