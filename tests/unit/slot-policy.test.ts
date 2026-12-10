import { describe, it, expect } from 'vitest';
import { SlotPolicy } from '@/server/domain/slot-policy';

describe('SlotPolicy Domain Unit Tests', () => {
  it('should generate correct slot intervals with explicit Asia/Jakarta (+07:00) timestamps', () => {
    const slots = SlotPolicy.generateSlotsForDate('2026-10-05', '11:00', '12:00', 15);
    expect(slots.length).toBe(4);
    expect(slots[0].startTimeLabel).toBe('11:00');
    expect(slots[0].endTimeLabel).toBe('11:15');
    expect(slots[0].startAt.toISOString()).toBe('2026-10-05T04:00:00.000Z');
    expect(slots[0].endAt.toISOString()).toBe('2026-10-05T04:15:00.000Z');
    expect(slots[3].startTimeLabel).toBe('11:45');
    expect(slots[3].endTimeLabel).toBe('12:00');
    expect(slots[3].startAt.toISOString()).toBe('2026-10-05T04:45:00.000Z');
    expect(slots[3].endAt.toISOString()).toBe('2026-10-05T05:00:00.000Z');
  });

  it('should format startTimeLabel, endTimeLabel, and date in Asia/Jakarta even under TZ=UTC', () => {
    const now = new Date('2026-10-05T02:00:00.000Z'); // 09:00 WIB
    const result = SlotPolicy.evaluateAvailability({
      slot: {
        id: 'slot-wib',
        date: new Date('2026-10-05T00:00:00.000Z'), // Prisma @db.Date
        startAt: new Date('2026-10-05T04:00:00.000Z'), // 11:00 WIB
        endAt: new Date('2026-10-05T04:15:00.000Z'), // 11:15 WIB
        capacity: 10,
        currentOrders: 2,
        status: 'OPEN',
      },
      now,
      preparationMinutes: 15,
    });

    expect(result.isAvailable).toBe(true);
    expect(result.date).toBe('2026-10-05');
    expect(result.startTimeLabel).toBe('11:00');
    expect(result.endTimeLabel).toBe('11:15');

    // Rollover melewati tengah malam WIB (17:30 UTC == 00:30 WIB hari berikutnya)
    const midnightResult = SlotPolicy.evaluateAvailability({
      slot: {
        id: 'slot-wib-midnight',
        date: new Date('2026-10-05T17:30:00.000Z'),
        startAt: new Date('2026-10-05T17:30:00.000Z'),
        endAt: new Date('2026-10-05T17:45:00.000Z'),
        capacity: 5,
        currentOrders: 0,
        status: 'OPEN',
      },
      now,
      preparationMinutes: 10,
    });

    expect(midnightResult.date).toBe('2026-10-06');
    expect(midnightResult.startTimeLabel).toBe('00:30');
    expect(midnightResult.endTimeLabel).toBe('00:45');
  });

  it('should mark slot as full when currentOrders reaches capacity', () => {
    const now = new Date('2026-10-05T10:00:00Z');
    const result = SlotPolicy.evaluateAvailability({
      slot: {
        id: 'slot-1',
        date: '2026-10-05',
        startAt: new Date('2026-10-05T12:00:00Z'),
        endAt: new Date('2026-10-05T12:15:00Z'),
        capacity: 10,
        currentOrders: 10, // Full!
        status: 'OPEN',
      },
      now,
      preparationMinutes: 10,
    });

    expect(result.isAvailable).toBe(false);
    expect(result.remainingCapacity).toBe(0);
    expect(result.reason).toContain('Slot penuh');
  });

  it('should mark slot as unavailable when too close to preparation time', () => {
    // Current time is 11:25
    const now = new Date('2026-10-05T11:25:00.000Z');
    // Slot starts at 11:30 (only 5 mins ahead)
    const slotStart = new Date('2026-10-05T11:30:00.000Z');
    // But menu preparation time takes 15 minutes!
    const prepMinutes = 15;

    const result = SlotPolicy.evaluateAvailability({
      slot: {
        id: 'slot-2',
        date: '2026-10-05',
        startAt: slotStart,
        endAt: new Date('2026-10-05T11:45:00.000Z'),
        capacity: 10,
        currentOrders: 2,
        status: 'OPEN',
      },
      now,
      preparationMinutes: prepMinutes,
    });

    expect(result.isAvailable).toBe(false);
    expect(result.reason).toContain('Terlalu dekat dengan waktu persiapan');
  });

  it('should mark slot as unavailable when tenant is not accepting orders', () => {
    const now = new Date('2026-10-05T09:00:00.000Z');
    const result = SlotPolicy.evaluateAvailability({
      slot: {
        id: 'slot-3',
        date: '2026-10-05',
        startAt: new Date('2026-10-05T12:00:00.000Z'),
        endAt: new Date('2026-10-05T12:15:00.000Z'),
        capacity: 10,
        currentOrders: 1,
        status: 'OPEN',
      },
      now,
      preparationMinutes: 10,
      isTenantAcceptingOrders: false,
    });

    expect(result.isAvailable).toBe(false);
    expect(result.reason).toContain('tidak menerima pesanan');
  });

  it('should mark slot as available when all criteria are satisfied', () => {
    const now = new Date('2026-10-05T09:00:00.000Z');
    const result = SlotPolicy.evaluateAvailability({
      slot: {
        id: 'slot-4',
        date: '2026-10-05',
        startAt: new Date('2026-10-05T12:00:00.000Z'),
        endAt: new Date('2026-10-05T12:15:00.000Z'),
        capacity: 10,
        currentOrders: 4,
        status: 'OPEN',
      },
      now,
      preparationMinutes: 15,
      isTenantAcceptingOrders: true,
      isTenantActive: true,
    });

    expect(result.isAvailable).toBe(true);
    expect(result.remainingCapacity).toBe(6);
  });

  it('should reject invalid hour format or invalid time range in operatingHourItemSchema', async () => {
    const { operatingHourItemSchema } = await import('@/validators');

    // Jam tidak valid (misal 25:99)
    const invalidFormat = operatingHourItemSchema.safeParse({
      dayOfWeek: 1,
      openTime: '25:99',
      closeTime: '17:00',
      isClosed: false,
    });
    expect(invalidFormat.success).toBe(false);

    // Jam tutup lebih awal dari jam buka saat stand buka
    const invalidRange = operatingHourItemSchema.safeParse({
      dayOfWeek: 1,
      openTime: '17:00',
      closeTime: '08:00',
      isClosed: false,
    });
    expect(invalidRange.success).toBe(false);

    // Jam valid saat buka
    const validOpen = operatingHourItemSchema.safeParse({
      dayOfWeek: 1,
      openTime: '08:30',
      closeTime: '16:00',
      isClosed: false,
    });
    expect(validOpen.success).toBe(true);

    // Jam saat stand tutup (isClosed: true)
    const validClosed = operatingHourItemSchema.safeParse({
      dayOfWeek: 0,
      openTime: '00:00',
      closeTime: '00:00',
      isClosed: true,
    });
    expect(validClosed.success).toBe(true);
  });
});
