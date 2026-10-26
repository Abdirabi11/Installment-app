import { NextResponse, type NextRequest } from 'next/server';

// Content-Security-Policy with a fresh nonce per request (Next.js's own
// pattern): Next reads the nonce from the request's CSP header and puts it
// on every script it renders, so no other inline or injected script runs.
// The access token lives in memory — an XSS would be a session takeover,
// which is what this closes off.
//
// - scripts: only nonce'd ones ('strict-dynamic' lets those load their
//   chunks); dev adds 'unsafe-eval' for React Refresh / HMR;
// - styles: 'unsafe-inline' — the charts set bar widths via style="…";
//   style attributes cannot carry a nonce, and CSS cannot run script;
// - connect: this origin plus the API (REST and Socket.IO); document
//   downloads are navigations to signed URLs, not fetches;
// - no plugins, no embedding in frames, forms only to this origin.
const apiOrigin = ((): string => {
  try {
    return new URL(process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3000').origin;
  } catch {
    return '';
  }
})();
const apiSocketOrigin = apiOrigin.replace(/^http/, 'ws');

export const buildCsp = (nonce: string, dev: boolean): string =>
  [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin} ${apiSocketOrigin}${dev ? ' ws: wss:' : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

export function middleware(request: NextRequest): NextResponse {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce, process.env.NODE_ENV !== 'production');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only — not static assets, and not prefetches (their HTML is
      // never executed, and a nonce per prefetch would be wasted work).
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
