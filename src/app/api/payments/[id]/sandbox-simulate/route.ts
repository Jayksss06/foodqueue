import { NextRequest } from 'next/server';
import { withOptionalAuth, OptionalAuthContext, getRouteParam } from '@/server/http/auth-guard';
import { syncPaymentSchema } from '@/validators';
import { PaymentService } from '@/server/services/payment.service';
import { isXenditSandboxSimulateAllowed } from '@/server/providers/payment/payment-config';
import { apiForbidden, apiSuccess } from '@/server/http/response';
import { handleRouteError } from '@/server/http/error-handler';
import {
  checkRateLimit,
  createRateLimitExceededResponse,
  getClientIp,
} from '@/server/http/rate-limit';

export const POST = withOptionalAuth(
  async (req: NextRequest, ctx: OptionalAuthContext, routeContext: unknown) => {
    try {
      if (!isXenditSandboxSimulateAllowed()) {
        return apiForbidden(
          'Simulasi Sandbox Xendit dinonaktifkan pada mode Live Production atau saat provider bukan Xendit Sandbox.'
        );
      }

      const orderId = await getRouteParam(routeContext, 'id', req);
      const rateLimit = await checkRateLimit(`${orderId}:${ctx.user?.id || getClientIp(req)}`, {
        namespace: 'payments:sandbox-simulate',
        limit: 10,
        windowSeconds: 60,
      });
      if (!rateLimit.allowed) {
        return createRateLimitExceededResponse(
          rateLimit,
          'Terlalu banyak percobaan simulasi Sandbox. Tunggu beberapa detik.'
        );
      }

      const { searchParams } = new URL(req.url);
      let parsedBody: { token?: string } = {};
      try {
        const body = await req.json();
        parsedBody = syncPaymentSchema.parse(body);
      } catch {
        parsedBody = {};
      }

      const guestToken =
        parsedBody.token || searchParams.get('token') || req.headers.get('x-guest-token');

      const result = await PaymentService.simulateXenditSandboxPayment(
        { user: ctx.user, guestToken },
        orderId
      );

      return apiSuccess(result);
    } catch (error) {
      return handleRouteError(error);
    }
  }
);
