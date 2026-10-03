import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Toaster } from '@/lib/client/toast';
import './globals.css';

export const metadata: Metadata = {
  title: 'Image Layer Edits',
  description: 'Scan a flat ad into editable layers and edit its copy like Photoshop, without generating the picture again.',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        <header className="border-b border-brand-sage/20 bg-white/70 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-3 px-6">
            <a href="/" className="flex items-center gap-2 font-semibold text-brand-forest">
              <span className="grid h-7 w-7 place-items-center rounded-md bg-brand-forest text-xs font-bold text-brand-lime">IL</span>
              Image Layer Edits
            </a>
          </div>
        </header>
        <main className="mx-auto max-w-[1600px]">{children}</main>
        <Toaster />
      </body>
    </html>
  );
}
