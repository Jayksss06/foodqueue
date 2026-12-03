import { NextRequest } from 'next/server';
import { withAuth, AuthContext, getRouteParam } from '@/server/http/auth-guard';
import { adminOrderPaymentActionSchema } from '@/validators';
import { PaymentService } from '@/server/services/payment.service';
import { OrderService } from '@/server/services/order.service';
import { apiSuccess } from '@/server/http/response';
import { handleRouteError } from '@/server/http/error-handler';

export const POST = withAuth(
  async (req: NextRequest, ctx: AuthContext, routeContext: unknown) => {
    try {
      const orderId = await getRouteParam(routeContext, 'id', req);
      const body = await req.json();
      const validated = adminOrderPaymentActionSchema.parse(body);

      if (validated.action === 'SYNC_GATEWAY') {
        const synced = await PaymentService.syncPaymentStatus(ctx.user, orderId);
        return apiSuccess({
          action: 'SYNC_GATEWAY',
          ...synced,
        });
      }

      if (validated.action === 'MARK_MANUAL_REFUNDED') {
        const resolved = await PaymentService.resolveAdminManualRefund(
          orderId,
          ctx.user.id,
          validated.note
        );
        return apiSuccess({
          action: 'MARK_MANUAL_REFUNDED',
          ...resolved,
        });
      }

      // CANCEL_AND_REFUND
      const updated = await OrderService.changeOrderStatus(
        { id: ctx.user.id, role: 'ADMIN' },
        orderId,
        'CANCELLED',
        validated.note?.trim() || 'Dibatalkan & diproses refund oleh Administrator.'
      );
      return apiSuccess({
        action: 'CANCEL_AND_REFUND',
        orderStatus: updated.status,
      });
    } catch (error) {
      return handleRouteError(error);
    }
  },
  { roles: ['ADMIN'] }
);
