import type { Metadata, Viewport } from 'next'
import './globals.css'
import ConditionalSidebar from '@/components/ConditionalSidebar'
import ServiceWorkerRegister from '@/components/ServiceWorkerRegister'
import ViewportLock from '@/components/ViewportLock'

export const metadata: Metadata = {
  title: 'Crypto Tax Italia',
  description: 'Dichiarazione fiscale crypto automatica — quadro RT/RW italiano',
  manifest: '/manifest.json',
  other: { 'apple-mobile-web-app-capable': 'yes' },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'CryptoTax',
  },
  icons: {
    icon: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
  },
}

export const viewport: Viewport = {
  themeColor: '#000000',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="it" className="dark">
      <body className="app-shell flex md:flex-row md:overflow-hidden bg-[#0f1117]">
        <ServiceWorkerRegister />
        <ViewportLock />
        <ConditionalSidebar>{children}</ConditionalSidebar>
      </body>
    </html>
  )
}
