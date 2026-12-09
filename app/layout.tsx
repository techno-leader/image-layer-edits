import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Onest } from 'next/font/google';
import { Toaster } from '@/lib/client/toast';
import './heyrav.css';
import './globals.css';

const onest = Onest({ subsets: ['latin'], variable: '--font-onest', display: 'swap' });

export const metadata: Metadata = {
  title: 'Image Layer Edits - heyrav studio',
  description: 'Scan a flat ad into editable layers and edit its copy like Photoshop, without generating the picture again.',
  icons: { icon: '/brand/favicon-32.png', apple: '/brand/apple-touch-icon.png' },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={onest.variable}>
      <body className="min-h-screen">
        <header className="nav app-nav">
          <a href="/" className="app-name">
            <span className="logo">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/lockup.svg" alt="heyrav" width={74} height={24} />
            </span>
            <span className="divider-v" aria-hidden />
            <span className="label">Studio</span>
          </a>
          <span className="label">Image Layer Edits</span>
        </header>
        <main>{children}</main>
        <Toaster />
      </body>
    </html>
  );
}
