import { NextRequest } from 'next/server';
import { PickupSlotService } from '@/server/services/pickup-slot.service';
import { SlotPolicy } from '@/server/domain/slot-policy';
import { apiSuccess } from '@/server/http/response';
import { handleRouteError } from '@/server/http/error-handler';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(req.url);

    const defaultDateStr = SlotPolicy.formatDateInJakarta(new Date());
    const rawDate = searchParams.get('date')?.trim();
    const dateStr = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : defaultDateStr;
    const parsedPrep = parseInt(searchParams.get('prep') || '10', 10);
    const prepMinutes = Number.isFinite(parsedPrep) ? Math.min(120, Math.max(0, parsedPrep)) : 10;

    const slots = await PickupSlotService.getAvailableSlots(id, dateStr, prepMinutes);
    return apiSuccess(slots);
  } catch (error) {
    return handleRouteError(error);
  }
}
