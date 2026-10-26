'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

// Whether this tab has moved between pages inside the app since it loaded.
// Until it has, router.back() has no in-app page to return to: a detail
// page opened from a pasted link, a new tab or a bookmark would leave the
// app (or do nothing), so BackButton goes to its fallback instead.
let navigatedInApp = false;

// Called once, in DashboardShell: flags the first route change.
export function useTrackInAppNavigation(): void {
  const pathname = usePathname();
  const initial = useRef(pathname);
  useEffect(() => {
    if (pathname !== initial.current) navigatedInApp = true;
  }, [pathname]);
}

// "← Geri Dön" at the top of a detail page: back to wherever the user came
// from, or to `fallbackHref` (the page's list) when there is nowhere to go back to.
export function BackButton({ fallbackHref, label = 'Geri Dön' }: { fallbackHref: string; label?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => (navigatedInApp ? router.back() : router.push(fallbackHref))}
      className="group inline-flex items-center gap-1.5 self-start rounded-md text-sm text-slate-500 transition-colors hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500"
    >
      <span aria-hidden className="transition-transform group-hover:-translate-x-0.5">
        ←
      </span>
      {label}
    </button>
  );
}
