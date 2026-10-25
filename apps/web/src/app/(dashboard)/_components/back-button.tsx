'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';





let navigatedInApp = false;


export function useTrackInAppNavigation(): void {
  const pathname = usePathname();
  const initial = useRef(pathname);
  useEffect(() => {
    if (pathname !== initial.current) navigatedInApp = true;
  }, [pathname]);
}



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
