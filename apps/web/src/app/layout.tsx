import type { Metadata } from 'next';

import { Providers } from './providers';
import './globals.css';




export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'TAKSİT TAKİP SİSTEMİ',
  description: 'Taksit Takip Sistemi',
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
