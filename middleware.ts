import { NextRequest, NextResponse } from 'next/server'

export function middleware(request: NextRequest) {
  const session = request.cookies.get('session')?.value
  const { pathname } = request.nextUrl

  const publicPaths = ['/', '/login', '/register', '/trial', '/api/auth/login', '/api/auth/register', '/api/auth/me', '/api/auth/logout', '/api/health']
  if (publicPaths.some(p => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next()
  }

  if (!session) {
    // Dietro un reverse proxy request.url può riflettere l'host interno: host e protocollo si leggono dagli header del proxy.
    // (Next vieta una Location relativa nel middleware: Invalid URL.)
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? request.nextUrl.host
    const proto = request.headers.get('x-forwarded-proto') ?? 'https'
    const response = NextResponse.redirect(`${proto}://${host}/login?redirect=${encodeURIComponent(pathname)}`)
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }

  const response = NextResponse.next()
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

export const config = {
  // Solo pagine: le API rispondono 401 JSON negli handler (l'edge non ha accesso al DB).
  matcher: [
    '/dashboard/:path*',
    '/assistant/:path*',
    '/admin/:path*',
    '/transactions/:path*',
    '/wallets/:path*',
    '/import/:path*',
    '/tax-report/:path*',
    '/rules/:path*',
    '/anomalie/:path*',
    '/impostazioni/:path*',
  ],
}
