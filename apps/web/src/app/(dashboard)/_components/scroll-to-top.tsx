'use client';

import { useEffect, useState } from 'react';

const SHOW_AFTER_PX = 300;

// "Başa dön": long lists and the dashboard scroll the window (the sidebar is
// sticky, <main> grows with its content), so the window is what we watch
// and scroll. Hidden near the top; once hidden it is also invisible to the
// keyboard and screen readers.
//
// z-20: above the page, below the mobile sidebar (z-30), dialogs (z-40) and
// the step-up prompt / toasts (z-50) — it must never float over an open
// dialog's backdrop.
export function ScrollToTop() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let frame = 0;
    const update = (): void => {
      frame = 0;
      setVisible(window.scrollY > SHOW_AFTER_PX);
    };
    // One state check per animation frame, however fast scroll events come.
    const onScroll = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    update(); // a page restored mid-scroll starts with the button shown
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, []);

  const scrollUp = (): void => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  };

  return (
    <button
      type="button"
      onClick={scrollUp}
      aria-label="Sayfanın başına dön"
      title="Başa dön"
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      className={`fixed bottom-4 right-4 z-20 flex h-12 w-12 items-center justify-center rounded-full bg-slate-900 text-white shadow-lg ring-1 ring-slate-900/10 transition duration-200 hover:-translate-y-0.5 hover:bg-sky-600 hover:shadow-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 sm:bottom-8 sm:right-8 ${
        visible ? 'visible translate-y-0 opacity-100' : 'pointer-events-none invisible translate-y-2 opacity-0'
      }`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
        <path d="M12 19V5" />
        <path d="M5 12l7-7 7 7" />
      </svg>
    </button>
  );
}
