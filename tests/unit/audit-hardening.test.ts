import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { handleRouteError } from '@/server/http/error-handler';
import { parsePagination } from '@/server/http/response';
import { SlotPolicy } from '@/server/domain/slot-policy';
import { formatSlotTime, formatTimeRange, generatePickupCode } from '@/lib/utils';
import { signSessionToken, COOKIE_NAME } from '@/lib/jwt';
import { proxy } from '@/proxy';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe('Error Handler Mapping & Production Info-Disclosure Guard', () => {
  it('maps newly added domain prefixes to accurate HTTP statuses (401/403/409)', async () => {
    const cases: Array<[string, number, string]> = [
      ['INVALID_CREDENTIALS: Email atau password tidak sesuai.', 401, 'INVALID_CREDENTIALS'],
      ['ACCOUNT_SUSPENDED: Akun Anda dinonaktifkan.', 403, 'ACCOUNT_SUSPENDED'],
      ['EMAIL_TAKEN: Email sudah terdaftar.', 409, 'EMAIL_TAKEN'],
      ['CONFLICT: Status pesanan telah berubah oleh proses lain.', 409, 'CONFLICT'],
      ['INSUFFICIENT_STOCK: Stok tersisa 1.', 409, 'INSUFFICIENT_STOCK'],
      ['REVIEW_NOT_ALLOWED: Pesanan belum selesai.', 409, 'REVIEW_NOT_ALLOWED'],
      ['REVIEW_EXISTS: Sudah pernah mengulas.', 409, 'REVIEW_EXISTS'],
    ];

    for (const [message, expectedStatus, expectedCode] of cases) {
      const res = handleRouteError(new Error(message));
      expect(res.status).toBe(expectedStatus);
      const body = await res.json();
      expect(body.error?.code).toBe(expectedCode);
    }
  });

  it('redacts raw internal exception messages on HTTP 500 in production', async () => {
    (process.env as any).NODE_ENV = 'production';
    const res = handleRouteError(new Error('PrismaClientKnownRequestError: relation "users" syntax detail'));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error?.code).toBe('INTERNAL_ERROR');
    expect(body.error?.message).not.toContain('PrismaClient');
    expect(body.error?.message).toBe('Terjadi kesalahan internal pada server. Silakan coba lagi.');
  });
});

describe('Asia/Jakarta (WIB) Timezone Helpers & CSPRNG Pickup Code', () => {
  it('computes deterministic WIB dayOfWeek, UTC @db.Date, and WIB day boundaries', () => {
    // 2026-10-04 adalah hari Minggu (0), 2026-10-05 adalah hari Senin (1)
    expect(SlotPolicy.getDayOfWeekInJakarta('2026-10-04')).toBe(0);
    expect(SlotPolicy.getDayOfWeekInJakarta('2026-10-05')).toBe(1);
    expect(SlotPolicy.getUtcDateOnly('2026-10-05').toISOString()).toBe('2026-10-05T00:00:00.000Z');

    const bounds = SlotPolicy.getJakartaDayBounds('2026-10-05');
    expect(bounds.startOfDay.toISOString()).toBe('2026-10-04T17:00:00.000Z');
    expect(bounds.endOfDay.toISOString()).toBe('2026-10-05T16:59:59.999Z');
  });

  it('formats slot times explicitly in Asia/Jakarta regardless of OS timezone', () => {
    // 04:30 UTC == 11:30 WIB, 04:45 UTC == 11:45 WIB
    const start = new Date('2026-10-05T04:30:00.000Z');
    const end = new Date('2026-10-05T04:45:00.000Z');
    expect(formatSlotTime(start)).toBe('11:30');
    expect(formatTimeRange(start, end)).toBe('11:30–11:45');
  });

  it('generates 6-character unambiguous CSPRNG pickup codes', () => {
    const allowedRegex = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
    const generated = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const code = generatePickupCode();
      expect(code).toMatch(allowedRegex);
      generated.add(code);
    }
    expect(generated.size).toBeGreaterThan(45);
  });
});

describe('Pagination Clamping & Tenants Combined Filter Query', () => {
  it('clamps invalid, negative, and excessive pagination parameters safely', () => {
    expect(parsePagination(new URLSearchParams('page=-5&pageSize=99999'), 25, 100)).toEqual({
      page: 1,
      pageSize: 100,
    });
    expect(parsePagination(new URLSearchParams('page=abc&pageSize=0'), 20, 100)).toEqual({
      page: 1,
      pageSize: 20,
    });
    expect(parsePagination(new URLSearchParams('page=3&pageSize=50'), 25, 100)).toEqual({
      page: 3,
      pageSize: 50,
    });
  });

  it('combines search query (q) and category filter via AND without overwriting OR in GET /api/tenants', async () => {
    const { prisma } = await import('@/lib/prisma');
    const findManySpy = vi.spyOn(prisma.tenant, 'findMany').mockResolvedValueOnce([] as any);

    const { GET } = await import('@/app/api/tenants/route');
    const req = new NextRequest('http://localhost:3000/api/tenants?q=sari&category=makanan-berat');
    const res = await GET(req);
    expect(res.status).toBe(200);

    const callArg = findManySpy.mock.calls[0]?.[0] as any;
    expect(callArg.where.status).toBe('ACTIVE');
    expect(Array.isArray(callArg.where.AND)).toBe(true);
    expect(callArg.where.AND).toHaveLength(2);
    expect(callArg.where.AND[0].OR).toBeDefined();
    expect(callArg.where.AND[1].OR).toBeDefined();
  });
});

describe('AnalyticsService WIB Labels & Admin TopTenants DTO', () => {
  it('formats tenant dashboard slotBoard timeLabel in WIB and returns location & ordersCount for admin topTenants', async () => {
    const { prisma } = await import('@/lib/prisma');
    const { AnalyticsService } = await import('@/server/services/analytics.service');

    vi.spyOn(prisma.order, 'findMany').mockResolvedValueOnce([
      {
        id: 'ord-1',
        orderNumber: 'FQ-2026-00001',
        status: 'PAID',
        subtotal: 20000,
        total: 21000,
        pickupSlotId: 'slot-1',
        pickupCode: 'ABC234',
        guestName: 'Rina',
        guestPhone: '08123456789',
        user: null,
        items: [{ menuNameSnapshot: 'Nasi Goreng', quantity: 1 }],
        pickupSlot: {
          id: 'slot-1',
          startAt: new Date('2026-10-05T05:00:00.000Z'), // 12:00 WIB
          endAt: new Date('2026-10-05T05:15:00.000Z'), // 12:15 WIB
          capacity: 10,
        },
      },
    ] as any);

    const tenantDash = await AnalyticsService.getTenantDashboard('ten-1', '2026-10-05');
    expect(tenantDash.slotBoard[0]?.timeLabel).toBe('12:00–12:15');

    vi.spyOn(prisma.order, 'findMany').mockResolvedValueOnce([] as any);
    vi.spyOn(prisma.user, 'count').mockResolvedValueOnce(5);
    vi.spyOn(prisma.tenant, 'count').mockResolvedValueOnce(2).mockResolvedValueOnce(2);
    vi.spyOn(prisma.order, 'count')
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(8)
      .mockResolvedValueOnce(1);
    vi.spyOn(prisma.order, 'groupBy').mockResolvedValueOnce([] as any);
    vi.spyOn(prisma.tenant, 'findMany').mockResolvedValueOnce([
      {
        id: 'ten-1',
        name: 'Warung Bu Sari',
        location: 'Kantin Lt. 1',
        ratingAvg: 4.8,
        ratingCount: 10,
        _count: { orders: 14 },
      },
    ] as any);
    vi.spyOn(prisma.order, 'aggregate').mockResolvedValueOnce({
      _sum: { total: 200000, fee: 8000 },
    } as any);

    const adminDash = await AnalyticsService.getAdminDashboard();
    expect(adminDash.topTenants[0]).toEqual({
      id: 'ten-1',
      name: 'Warung Bu Sari',
      location: 'Kantin Lt. 1',
      ratingAvg: 4.8,
      ratingCount: 10,
      ordersCount: 14,
    });
  });
});

describe('Security Hardening: Next.js 16 Proxy, Cron Bearer Guard, & Logout Revocation', () => {
  it('enforces role-based redirects in src/proxy.ts for /admin and /tenant routes', async () => {
    process.env.JWT_SECRET = 'test-secret-key-for-proxy-verification-min-32-chars';

    // 1. Unauthenticated -> redirect /login
    const unauthReq = new NextRequest('http://localhost:3000/admin/orders');
    const unauthRes = await proxy(unauthReq);
    expect(unauthRes.status).toBe(307);
    expect(unauthRes.headers.get('location')).toBe('http://localhost:3000/login');

    // 2. CUSTOMER token accessing /admin -> redirect /login
    const custToken = await signSessionToken({
      sub: 'cust-1',
      name: 'Rina',
      email: 'rina@test.id',
      role: 'CUSTOMER',
      sessionVersion: 0,
    });
    const custReq = new NextRequest('http://localhost:3000/admin', {
      headers: { cookie: `${COOKIE_NAME}=${custToken}` },
    });
    const custRes = await proxy(custReq);
    expect(custRes.status).toBe(307);
    expect(custRes.headers.get('location')).toBe('http://localhost:3000/login');

    // 3. TENANT token accessing /tenant -> allowed (200 NextResponse.next)
    const tenantToken = await signSessionToken({
      sub: 'ten-owner-1',
      name: 'Bu Sari',
      email: 'sari@test.id',
      role: 'TENANT',
      sessionVersion: 0,
      tenantId: 'ten-1',
    });
    const tenantReq = new NextRequest('http://localhost:3000/tenant/orders', {
      headers: { cookie: `${COOKIE_NAME}=${tenantToken}` },
    });
    const tenantRes = await proxy(tenantReq);
    expect(tenantRes.status).toBe(200);

    // 4. TENANT token accessing /admin -> redirect /login
    const tenantAdminReq = new NextRequest('http://localhost:3000/admin/settings', {
      headers: { cookie: `${COOKIE_NAME}=${tenantToken}` },
    });
    const tenantAdminRes = await proxy(tenantAdminReq);
    expect(tenantAdminRes.status).toBe(307);
  });

  it('rejects query ?key= and enforces Authorization Bearer header in /api/cron/expire-orders', async () => {
    process.env.CRON_SECRET = 'super-secret-cron-token-2026';
    const { OrderService } = await import('@/server/services/order.service');
    vi.spyOn(OrderService, 'expireStaleOrders').mockResolvedValueOnce(2);

    const { GET } = await import('@/app/api/cron/expire-orders/route');

    // Query parameter ?key= harus ditolak (401)
    const queryReq = new NextRequest(
      'http://localhost:3000/api/cron/expire-orders?key=super-secret-cron-token-2026'
    );
    const queryRes = await GET(queryReq);
    expect(queryRes.status).toBe(401);

    // Authorization Bearer yang valid diterima (200)
    const bearerReq = new NextRequest('http://localhost:3000/api/cron/expire-orders', {
      headers: { authorization: 'Bearer super-secret-cron-token-2026' },
    });
    const bearerRes = await GET(bearerReq);
    expect(bearerRes.status).toBe(200);
    const body = await bearerRes.json();
    expect(body.data.expiredCount).toBe(2);
  });

  it('increments user.sessionVersion in DB upon POST /api/auth/logout', async () => {
    process.env.JWT_SECRET = 'test-secret-key-for-logout-revocation-min-32-chars';
    const { prisma } = await import('@/lib/prisma');
    const token = await signSessionToken({
      sub: 'usr-logout-1',
      name: 'Admin',
      email: 'admin@foodqueue.id',
      role: 'ADMIN',
      sessionVersion: 2,
    });

    vi.spyOn(prisma.user, 'findUnique').mockResolvedValueOnce({
      id: 'usr-logout-1',
      name: 'Admin',
      email: 'admin@foodqueue.id',
      role: 'ADMIN',
      status: 'ACTIVE',
      sessionVersion: 2,
      tenant: null,
    } as any);
    const updateSpy = vi.spyOn(prisma.user, 'update').mockResolvedValueOnce({} as any);

    const { POST } = await import('@/app/api/auth/logout/route');
    const req = new NextRequest('http://localhost:3000/api/auth/logout', {
      method: 'POST',
      headers: { cookie: `${COOKIE_NAME}=${token}` },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith({
      where: { id: 'usr-logout-1' },
      data: { sessionVersion: { increment: 1 } },
    });
  });
});
