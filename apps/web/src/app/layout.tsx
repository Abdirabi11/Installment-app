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
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
