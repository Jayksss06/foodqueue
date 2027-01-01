import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { OrderService } from '@/server/services/order.service';
import { apiSuccess, apiUnauthorized } from '@/server/http/response';
import { handleRouteError } from '@/server/http/error-handler';

function isValidCronBearer(authHeader: string | null, expectedSecret: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const receivedSecret = authHeader.slice('Bearer '.length).trim();
  if (!receivedSecret) {
    return false;
  }
  const receivedDigest = crypto.createHash('sha256').update(receivedSecret).digest();
  const expectedDigest = crypto.createHash('sha256').update(expectedSecret).digest();
  return crypto.timingSafeEqual(receivedDigest, expectedDigest);
}

/**
 * Dedicated endpoint untuk pembersihan pesanan kedaluwarsa secara otomatis
 * Dapat dipicu secara terjadwal melalui Vercel Cron, GitHub Actions, atau scheduled worker.
 */
export async function GET(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET?.trim();

    if (process.env.NODE_ENV === 'production' && !cronSecret) {
      return apiUnauthorized('CRON_SECRET wajib dikonfigurasi pada mode production.');
    }

    // Verifikasi Bearer token secara constant-time (tanpa menerima secret via query URL)
    if (cronSecret && !isValidCronBearer(authHeader, cronSecret)) {
      return apiUnauthorized('Unauthorized cron request');
    }

    const expiredCount = await OrderService.expireStaleOrders();
    return apiSuccess({
      message: 'Pembersihan pesanan kedaluwarsa berhasil dieksekusi',
      expiredCount,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
