import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { COOKIE_NAME, verifySessionToken } from '@/lib/jwt';

/**
 * Next.js 16 Proxy untuk proteksi rute portal pengelola (/admin/* & /tenant/*) di sisi server
 * sebelum HTML halaman di-render. Verifikasi penuh sessionVersion & status ACTIVE tetap ditegakkan
 * pada setiap endpoint API melalui withAuth().
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const token = request.cookies.get(COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  const payload = await verifySessionToken(token);
  if (!payload) {
    const response = NextResponse.redirect(new URL('/login', request.url));
    response.cookies.delete(COOKIE_NAME);
    return response;
  }

  if (pathname.startsWith('/admin') && payload.role !== 'ADMIN') {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  if (
    pathname.startsWith('/tenant') &&
    payload.role !== 'TENANT' &&
    payload.role !== 'ADMIN'
  ) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/admin/:path*', '/tenant/:path*'],
};
