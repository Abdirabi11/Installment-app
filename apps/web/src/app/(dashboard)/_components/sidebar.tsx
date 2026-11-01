'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import type { Role } from '@/lib/auth-types';
import { CHANGE_REQUESTS_COUNT_KEY, countActionableChangeRequests } from '@/lib/change-request-api';
import { canApproveAnyChange } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

type MenuItem = { label: string; href: string; badge?: 'approvals' };
type MenuGroup = { heading: string; items: MenuItem[] };

// §3 Ana Menü — "Sol menü aşağıdaki başlıklardan oluşmalıdır", in the
// spec's order and with its names. Visibility follows the role (§34):
// SYSTEM_ADMIN has no financial / customer data (§13.2), so it sees only
// the last two headings; the others see the operational menu.
const MAIN: MenuItem[] = [
  { label: 'Dashboard', href: '/' },
  { label: 'Müşteriler / Borçlular', href: '/customers' },
  { label: 'Alacak Dosyaları', href: '/files' },
  { label: 'Taksit Planları', href: '/plans' },
  { label: 'Tahsilatlar', href: '/collections' },
  { label: 'Gecikmiş Alacaklar', href: '/overdue' },
  { label: 'Ödeme Sözleri', href: '/promises' },
  // Change requests (vade / borç azaltma / borç silme) until Yapılandırma
  // itself is built (§42 phase 2); the badge counts what the user may decide.
  { label: 'Yapılandırmalar', href: '/restructurings', badge: 'approvals' },
  { label: 'İadeler', href: '/refunds' },
  { label: 'Hukuki Takip', href: '/legal' },
  { label: 'Görevler', href: '/tasks' },
  { label: 'Raporlar', href: '/reports' },
];

// "Kullanıcı ve Yetkiler" and "Ayarlar": the existing admin screens,
// grouped. The owner (GENERAL_MANAGER) has branch management and the
// financial audit trail; everything else is the administrator's.
const adminGroups = (role: Role): MenuGroup[] => {
  if (role === 'SYSTEM_ADMIN') {
    return [
      {
        heading: 'Kullanıcı ve Yetkiler',
        items: [
          { label: 'Kullanıcılar', href: '/admin/users' },
          { label: 'Şubeler', href: '/admin/branches' },
        ],
      },
      {
        heading: 'Ayarlar',
        items: [
          { label: 'Sistem Ayarları', href: '/admin/settings' },
          { label: 'Webhook Abonelikleri', href: '/admin/webhooks' },
          { label: 'Güvenlik & Denetim', href: '/admin/audit-logs' },
        ],
      },
    ];
  }
  if (role === 'GENERAL_MANAGER') {
    return [
      { heading: 'Kullanıcı ve Yetkiler', items: [{ label: 'Şubeler', href: '/admin/branches' }] },
      { heading: 'Ayarlar', items: [{ label: 'Finansal Denetim', href: '/admin/financial-audit' }] },
    ];
  }
  return [];
};

type SidebarProps = {
  role: Role;
  open: boolean;
  onClose: () => void;
};

export function Sidebar({ role, open, onClose }: SidebarProps) {
  const pathname = usePathname();
  const user = useAuthStore((s) => s.user);
  const financial = role !== 'SYSTEM_ADMIN';
  const approver = financial && canApproveAnyChange(user);
  const countQuery = useQuery({ queryKey: CHANGE_REQUESTS_COUNT_KEY, queryFn: countActionableChangeRequests, enabled: approver, refetchInterval: 60_000 });
  const pendingCount = approver ? (countQuery.data ?? 0) : 0;
  const groups = adminGroups(role);

  // Nested pages (/admin/users/<id>, /restructurings/<id>) light up their
  // menu entry; "Güvenlik & Denetim" also covers its Finansal Denetim tab
  // for the administrator.
  const isActive = (href: string): boolean =>
    pathname === href ||
    (href !== '/' && pathname.startsWith(`${href}/`)) ||
    (role === 'SYSTEM_ADMIN' && href === '/admin/audit-logs' && pathname === '/admin/financial-audit');
  const linkClass = (href: string): string =>
    `flex items-center justify-between rounded-md px-3 py-2 text-sm font-medium ${
      isActive(href) ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;
  const link = (item: MenuItem) => (
    <Link key={item.href} href={item.href} onClick={onClose} className={linkClass(item.href)}>
      {item.label}
      {item.badge === 'approvals' && pendingCount > 0 && (
        <span aria-label={`${pendingCount} onay bekleyen`} className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white">
          {pendingCount > 99 ? '99+' : pendingCount}
        </span>
      )}
    </Link>
  );

  return (
    <>
      {open && <div className="fixed inset-0 z-20 bg-black/30 sm:hidden" onClick={onClose} aria-hidden="true" />}
      <aside
        // Mobile: an off-canvas drawer (fixed). sm and up: sticky to the
        // viewport at full height while the page scrolls beside it; a menu
        // taller than the screen scrolls inside the sidebar itself.
        className={`fixed inset-y-0 left-0 z-30 flex w-64 flex-col overflow-y-auto transform border-r border-slate-200 bg-white transition-transform duration-200 ease-in-out sm:sticky sm:top-0 sm:z-auto sm:h-screen sm:self-start sm:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-6 py-5 text-lg font-semibold text-slate-900">TAKSİT TAKİP SİSTEMİ</div>
        <nav aria-label="Ana menü" className="flex flex-1 flex-col gap-1 px-3 pb-4">
          {financial && MAIN.map(link)}
          {groups.map((g) => (
            <div key={g.heading} className="mt-3 flex flex-col gap-1 border-t border-slate-200 pt-3">
              <p className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{g.heading}</p>
              {g.items.map(link)}
            </div>
          ))}
          {!financial && groups.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Bu rol için menü öğesi bulunmuyor.</p>}
        </nav>
      </aside>
    </>
  );
}
