import { NextRequest } from 'next/server';
import { apiSuccess } from '@/server/http/response';
import { getAuthenticatedUser } from '@/server/http/auth-guard';
import { prisma } from '@/lib/prisma';
import { COOKIE_NAME } from '@/lib/jwt';

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser(req);
    if (user) {
      // Increment sessionVersion agar seluruh JWT lama milik user langsung ter-revoke di sisi server
      await prisma.user.update({
        where: { id: user.id },
        data: { sessionVersion: { increment: 1 } },
      });
    }
  } catch (err) {
    console.warn('[Auth Logout] Gagal merevoke sessionVersion di database:', err);
  }

  const response = apiSuccess({ message: 'Logout berhasil.' });
  response.cookies.delete(COOKIE_NAME);
  return response;
}
