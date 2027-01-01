import { NextRequest } from 'next/server';
import { withAuth, AuthContext, getRouteParam } from '@/server/http/auth-guard';
import { NotificationService } from '@/server/services/notification.service';
import { apiSuccess } from '@/server/http/response';
import { handleRouteError } from '@/server/http/error-handler';

export const PATCH = withAuth(
  async (req: NextRequest, ctx: AuthContext, routeContext: unknown) => {
    try {
      const id = await getRouteParam(routeContext, 'id', req);

      await NotificationService.markAsRead(ctx.user.id, id);
      return apiSuccess({ message: 'Notifikasi ditandai sebagai dibaca.' });
    } catch (error) {
      return handleRouteError(error);
    }
  }
);
