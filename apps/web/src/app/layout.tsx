import type { Metadata } from 'next';

import { Providers } from './providers';
import './globals.css';

// Rendered per request: the CSP nonce (src/middleware.ts) is fresh every
// time, and a page prerendered at build time would carry none — its
// scripts would be blocked.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Alacak Takip',
  description: 'Taksitli Alacak Takip Modülü',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr">
      {/* Browser extensions (Grammarly: data-gr-ext-installed, …) add
          attributes to <body> before React hydrates. This silences only
          attribute differences on <body> itself, one level deep; a real
          mismatch anywhere inside the app is still reported. */}
      <body suppressHydrationWarning>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
