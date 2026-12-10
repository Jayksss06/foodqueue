import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  XenditPaymentProvider,
  verifyXenditCallbackToken,
  parseXenditWebhookPayload,
} from '@/server/providers/payment/xendit-payment-provider';
import {
  getXenditMode,
  isSimulationAllowed,
  assertSimulationAllowed,
  isXenditSandboxSimulateAllowed,
  assertXenditSandboxSimulateAllowed,
} from '@/server/providers/payment/payment-config';
import { getActivePaymentProvider } from '@/server/providers/payment/payment-provider.factory';
import {
  normalizeIndonesianPhoneToE164,
  sanitizeVaDisplayName,
} from '@/server/providers/payment/payment-channels';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe('Xendit Callback Token Verification', () => {
  it('accepts exact matching token in constant time', () => {
    expect(verifyXenditCallbackToken('xnd-webhook-secret-123', 'xnd-webhook-secret-123')).toBe(true);
  });

  it('rejects mismatched, empty, or missing tokens', () => {
    expect(verifyXenditCallbackToken('wrong-token', 'xnd-webhook-secret-123')).toBe(false);
    expect(verifyXenditCallbackToken('', 'xnd-webhook-secret-123')).toBe(false);
    expect(verifyXenditCallbackToken(null, 'xnd-webhook-secret-123')).toBe(false);
    expect(verifyXenditCallbackToken('xnd-webhook-secret-123', '')).toBe(false);
  });
});

describe('Xendit Webhook Payload Parser', () => {
  it('parses v3 payment.capture event into PAID action', () => {
    const parsed = parseXenditWebhookPayload({
      event: 'payment.capture',
      business_id: 'biz-123',
      created: '2026-11-24T10:00:00Z',
      data: {
        payment_id: 'py-abc-123',
        payment_request_id: 'pr-xyz-789',
        reference_id: 'FQ-2026-00001-QRIS-AB12CD',
        request_amount: 39000,
        channel_code: 'QRIS',
        status: 'SUCCEEDED',
        captures: [{ capture_id: 'cptr-001', capture_amount: 39000 }],
        metadata: { order_id: 'ord_123' },
      },
    });

    expect(parsed.action).toBe('PAID');
    expect(parsed.paymentRequestId).toBe('pr-xyz-789');
    expect(parsed.gatewayPaymentId).toBe('py-abc-123');
    expect(parsed.referenceId).toBe('FQ-2026-00001-QRIS-AB12CD');
    expect(parsed.orderIdFromMetadata).toBe('ord_123');
    expect(parsed.amount).toBe(39000);
    expect(parsed.eventId).toBe('cptr-001');
  });

  it('parses v2 payment.succeeded event into PAID action', () => {
    const parsed = parseXenditWebhookPayload({
      event: 'payment.succeeded',
      data: {
        id: 'py-v2-001',
        payment_request_id: 'pr-v2-999',
        reference_id: 'FQ-2026-00002',
        amount: 25000,
        status: 'SUCCEEDED',
      },
    });

    expect(parsed.action).toBe('PAID');
    expect(parsed.paymentRequestId).toBe('pr-v2-999');
    expect(parsed.amount).toBe(25000);
  });

  it('parses payment.failure and payment_request.expiry events', () => {
    const failed = parseXenditWebhookPayload({
      event: 'payment.failure',
      data: {
        payment_id: 'py-fail-1',
        payment_request_id: 'pr-fail-1',
        failure_code: 'INSUFFICIENT_BALANCE',
        status: 'FAILED',
      },
    });
    expect(failed.action).toBe('FAILED');
    expect(failed.failureCode).toBe('INSUFFICIENT_BALANCE');

    const expired = parseXenditWebhookPayload({
      event: 'payment_request.expiry',
      data: {
        payment_request_id: 'pr-exp-1',
        reference_id: 'FQ-2026-00003',
        status: 'EXPIRED',
      },
    });
    expect(expired.action).toBe('EXPIRED');
    expect(expired.paymentRequestId).toBe('pr-exp-1');
  });

  it('parses refund.succeeded and refund.failed events', () => {
    const refunded = parseXenditWebhookPayload({
      event: 'refund.succeeded',
      data: {
        id: 'rfd-123',
        payment_request_id: 'pr-123',
        amount: 39000,
        status: 'SUCCEEDED',
      },
    });
    expect(refunded.action).toBe('REFUND_SUCCEEDED');
    expect(refunded.refundId).toBe('rfd-123');
  });
});

describe('XenditPaymentProvider Core API v3', () => {
  const testCreds = {
    secretKey: 'xnd_development_test_secret_key',
    webhookToken: 'test-webhook-token',
    apiBaseUrl: 'https://api.xendit.co',
    apiVersion: '2024-11-11',
    mode: 'SANDBOX' as const,
  };

  it('creates QRIS charge with v3 headers and generates local QR data URL', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          payment_request_id: 'pr-qris-001',
          reference_id: 'FQ-2026-00010-QRIS-123456',
          status: 'REQUIRES_ACTION',
          actions: [
            {
              type: 'PRESENT_TO_CUSTOMER',
              descriptor: 'QR_STRING',
              value: '00020101021226680016ID.CO.QRIS.WWW0118936009143000000000303UMI',
            },
          ],
        }),
    });

    const provider = new XenditPaymentProvider(testCreds, mockFetch as unknown as typeof fetch);
    const charge = await provider.createCharge({
      orderId: 'ord_1',
      orderNumber: 'FQ-2026-00010',
      externalReference: 'FQ-2026-00010-QRIS-123456',
      amount: 39000,
      method: 'QRIS',
      channelCode: 'QRIS',
      customerName: 'Rina Kartika',
      customerEmail: 'rina@mahasiswa.ac.id',
      expiresAt: new Date('2026-11-24T12:00:00Z'),
      returnUrls: {
        successUrl: 'https://foodqueue.id/orders/ord_1?payment=success',
        failureUrl: 'https://foodqueue.id/orders/ord_1/pay?payment=failed',
      },
      subAccountId: 'sub_acc_tenant_01',
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.xendit.co/v3/payment_requests');
    expect(init.method).toBe('POST');
    expect(init.headers['api-version']).toBe('2024-11-11');
    expect(init.headers['for-user-id']).toBe('sub_acc_tenant_01');
    expect(init.headers.Authorization).toMatch(/^Basic /);

    const body = JSON.parse(init.body);
    expect(body.channel_code).toBe('QRIS');
    expect(body.request_amount).toBe(39000);
    expect(body.currency).toBe('IDR');
    expect(body.country).toBe('ID');

    expect(charge.transactionReference).toBe('pr-qris-001');
    expect(charge.qrPayload).toContain('ID.CO.QRIS');
    expect(charge.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('creates Virtual Account charge with sanitized display name and extracts VA number', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          payment_request_id: 'pr-va-001',
          reference_id: 'FQ-2026-00011-BCA_VIRTUAL_ACCOUNT-ABCDEF',
          status: 'REQUIRES_ACTION',
          actions: [
            {
              type: 'PRESENT_TO_CUSTOMER',
              descriptor: 'VIRTUAL_ACCOUNT_NUMBER',
              value: '3901081234567890',
            },
          ],
        }),
    });

    const provider = new XenditPaymentProvider(testCreds, mockFetch as unknown as typeof fetch);
    const charge = await provider.createCharge({
      orderId: 'ord_2',
      orderNumber: 'FQ-2026-00011',
      externalReference: 'FQ-2026-00011-BCA_VIRTUAL_ACCOUNT-ABCDEF',
      amount: 55000,
      method: 'VIRTUAL_ACCOUNT',
      channelCode: 'BCA_VIRTUAL_ACCOUNT',
      customerName: 'Dr. Eko Prasetyo, M.T.',
      customerEmail: 'eko@kampus.ac.id',
      expiresAt: new Date('2026-11-24T12:00:00Z'),
      returnUrls: {
        successUrl: 'https://foodqueue.id/orders/ord_2',
        failureUrl: 'https://foodqueue.id/orders/ord_2/pay',
      },
    });

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.channel_code).toBe('BCA_VIRTUAL_ACCOUNT');
    expect(body.channel_properties.display_name).toBe('FoodQueue Dr Eko Prasetyo M T');
    expect(charge.vaNumber).toBe('3901081234567890');
  });

  it('creates E-Wallet charge with normalized E.164 phone for OVO and extracts redirect URL', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          payment_request_id: 'pr-ew-001',
          reference_id: 'FQ-2026-00012-OVO-112233',
          status: 'REQUIRES_ACTION',
          actions: [
            {
              type: 'REDIRECT_CUSTOMER',
              descriptor: 'WEB_URL',
              value: 'https://checkout.xendit.co/web/ovo-demo',
            },
          ],
        }),
    });

    const provider = new XenditPaymentProvider(testCreds, mockFetch as unknown as typeof fetch);
    const charge = await provider.createCharge({
      orderId: 'ord_3',
      orderNumber: 'FQ-2026-00012',
      externalReference: 'FQ-2026-00012-OVO-112233',
      amount: 21000,
      method: 'EWALLET',
      channelCode: 'OVO',
      customerName: 'Budi Prakoso',
      customerEmail: 'budi@mahasiswa.ac.id',
      customerPhone: '081377770002',
      expiresAt: new Date('2026-11-24T12:00:00Z'),
      returnUrls: {
        successUrl: 'https://foodqueue.id/orders/ord_3?payment=success',
        failureUrl: 'https://foodqueue.id/orders/ord_3/pay?payment=failed',
      },
    });

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.channel_code).toBe('OVO');
    expect(body.channel_properties.account_mobile_number).toBe('+6281377770002');
    expect(body.customer.mobile_number).toBe('+6281377770002');
    expect(charge.checkoutUrl).toBe('https://checkout.xendit.co/web/ovo-demo');
  });

  it('requires phone number for OVO e-wallet', async () => {
    const provider = new XenditPaymentProvider(testCreds, vi.fn() as unknown as typeof fetch);
    await expect(
      provider.createCharge({
        orderId: 'ord_4',
        orderNumber: 'FQ-2026-00013',
        externalReference: 'FQ-2026-00013-OVO-445566',
        amount: 21000,
        method: 'EWALLET',
        channelCode: 'OVO',
        customerName: 'Tanpa Nomor',
        customerEmail: 'guest@foodqueue.id',
        customerPhone: null,
        expiresAt: new Date('2026-11-24T12:00:00Z'),
        returnUrls: {
          successUrl: 'https://foodqueue.id/orders/ord_4',
          failureUrl: 'https://foodqueue.id/orders/ord_4/pay',
        },
      })
    ).rejects.toThrow(/Nomor HP akun OVO wajib diisi/);
  });

  it('returns MANUAL_REQUIRED for Virtual Account refund and calls /refunds for QRIS', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      text: async () =>
        JSON.stringify({
          id: 'rfd-qris-999',
          status: 'SUCCEEDED',
        }),
    });

    const provider = new XenditPaymentProvider(testCreds, mockFetch as unknown as typeof fetch);

    const vaRefund = await provider.refund({
      referenceId: 'RFD-VA-1',
      transactionReference: 'pr-va-001',
      amount: 55000,
      channelCode: 'BCA_VIRTUAL_ACCOUNT',
    });
    expect(vaRefund.status).toBe('MANUAL_REQUIRED');
    expect(mockFetch).not.toHaveBeenCalled();

    const qrisRefund = await provider.refund({
      referenceId: 'RFD-QRIS-1',
      transactionReference: 'pr-qris-001',
      amount: 39000,
      channelCode: 'QRIS',
    });
    expect(qrisRefund.status).toBe('SUCCESS');
    expect(qrisRefund.refundId).toBe('rfd-qris-999');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.xendit.co/refunds',
      expect.objectContaining({ method: 'POST' })
    );
  });
});

describe('Production Guard & Payment Environment Config', () => {
  it('detects Sandbox vs Production Xendit API key modes', () => {
    expect(getXenditMode('xnd_production_abc123')).toBe('PRODUCTION');
    expect(getXenditMode('xnd_development_abc123')).toBe('SANDBOX');
    expect(getXenditMode('')).toBe('UNCONFIGURED');
  });

  it('automatically disables simulation in production and in Xendit mode', () => {
    (process.env as any).NODE_ENV = 'development';
    process.env.PAYMENT_PROVIDER = 'MOCK';
    process.env.ENABLE_PAYMENT_SIMULATION = 'true';
    expect(isSimulationAllowed()).toBe(true);

    // Switching to XENDIT disables simulation even in local development
    process.env.PAYMENT_PROVIDER = 'XENDIT';
    expect(isSimulationAllowed()).toBe(false);
    expect(() => assertSimulationAllowed()).toThrow(/FORBIDDEN/);

    // NODE_ENV=production ALWAYS disables simulation and blocks MOCK provider
    (process.env as any).NODE_ENV = 'production';
    process.env.PAYMENT_PROVIDER = 'MOCK';
    process.env.ENABLE_PAYMENT_SIMULATION = 'true';
    expect(isSimulationAllowed()).toBe(false);
    expect(() => getActivePaymentProvider()).toThrow(/PAYMENT_CONFIG_ERROR/);
  });

  it('normalizes Indonesian phones and VA display names properly', () => {
    expect(normalizeIndonesianPhoneToE164('0812-3456-7890')).toBe('+6281234567890');
    expect(normalizeIndonesianPhoneToE164('6281234567890')).toBe('+6281234567890');
    expect(normalizeIndonesianPhoneToE164('+6281234567890')).toBe('+6281234567890');
    expect(sanitizeVaDisplayName('Ibu Hj. Siti Sari!')).toBe('FoodQueue Ibu Hj Siti Sari');
  });

  it('allows Xendit Sandbox simulate ONLY with xnd_development_ key and blocks in Live Production', async () => {
    (process.env as any).NODE_ENV = 'production';
    process.env.PAYMENT_PROVIDER = 'XENDIT';
    process.env.XENDIT_SECRET_KEY = 'xnd_development_sandbox_only_123';
    expect(isXenditSandboxSimulateAllowed()).toBe(true);
    expect(() => assertXenditSandboxSimulateAllowed()).not.toThrow();

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'SUCCEEDED' }),
    });
    const sandboxProvider = new XenditPaymentProvider(
      {
        secretKey: 'xnd_development_sandbox_only_123',
        webhookToken: 'wh-1',
        apiBaseUrl: 'https://api.xendit.co',
        apiVersion: '2024-11-11',
        mode: 'SANDBOX',
      },
      mockFetch as unknown as typeof fetch
    );
    const simRes = await sandboxProvider.simulateSandboxCharge('pr-qris-001', 16000);
    expect(simRes.simulated).toBe(true);
    expect(simRes.status).toBe('SUCCEEDED');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.xendit.co/v3/payment_requests/pr-qris-001/simulate',
      expect.objectContaining({ method: 'POST' })
    );

    // Switching to Live Production MUST block sandbox simulate everywhere
    process.env.XENDIT_SECRET_KEY = 'xnd_production_live_secret_key';
    expect(isXenditSandboxSimulateAllowed()).toBe(false);
    expect(() => assertXenditSandboxSimulateAllowed()).toThrow(/FORBIDDEN/);

    const liveProvider = new XenditPaymentProvider(
      {
        secretKey: 'xnd_production_live_secret_key',
        webhookToken: 'wh-live',
        apiBaseUrl: 'https://api.xendit.co',
        apiVersion: '2024-11-11',
        mode: 'PRODUCTION',
      },
      vi.fn() as unknown as typeof fetch
    );
    await expect(liveProvider.simulateSandboxCharge('pr-live-001', 16000)).rejects.toThrow(/FORBIDDEN/);
  });
});

describe('P0 Hardening: Webhook P2002 Idempotency, Refund Order Sync & Atomic CAS', () => {
  it('returns duplicate response when parallel webhook triggers Prisma P2002 on paymentAttempt.create', async () => {
    process.env.XENDIT_SECRET_KEY = 'xnd_development_test_key';
    process.env.XENDIT_WEBHOOK_TOKEN = 'secret-webhook-token';

    const { prisma } = await import('@/lib/prisma');
    const { PaymentService } = await import('@/server/services/payment.service');

    vi.spyOn(prisma.payment, 'findFirst').mockResolvedValueOnce({
      id: 'pay-p2002-1',
      orderId: 'ord-p2002-1',
      amount: 25000,
      method: 'QRIS',
      channelCode: 'QRIS',
      status: 'PENDING',
      transactionReference: 'pr-p2002-1',
      order: {
        id: 'ord-p2002-1',
        orderNumber: 'FQ-2026-00099',
        status: 'PENDING_PAYMENT',
        tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
      },
    } as any);
    vi.spyOn(prisma.paymentAttempt, 'findFirst').mockResolvedValueOnce(null);
    const p2002Error = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    vi.spyOn(prisma.paymentAttempt, 'create').mockRejectedValueOnce(p2002Error);

    const res = await PaymentService.handleXenditWebhook(
      {
        event: 'payment.failure',
        data: {
          payment_id: 'py-race-1',
          payment_request_id: 'pr-p2002-1',
          failure_code: 'EXPIRED',
          status: 'FAILED',
        },
      },
      'secret-webhook-token'
    );

    expect(res).toEqual({
      received: true,
      processed: false,
      duplicate: true,
      paymentId: 'pay-p2002-1',
    });
  });

  it('transitions CANCELLED or REJECTED order to REFUNDED on REFUND_SUCCEEDED webhook', async () => {
    process.env.XENDIT_SECRET_KEY = 'xnd_development_test_key';
    process.env.XENDIT_WEBHOOK_TOKEN = 'secret-webhook-token';

    const { prisma } = await import('@/lib/prisma');
    const { PaymentService } = await import('@/server/services/payment.service');
    const { OrderService } = await import('@/server/services/order.service');

    vi.spyOn(prisma.payment, 'findFirst').mockResolvedValueOnce({
      id: 'pay-rfd-1',
      orderId: 'ord-rfd-1',
      amount: 39000,
      method: 'QRIS',
      channelCode: 'QRIS',
      status: 'PAID',
      transactionReference: 'pr-rfd-1',
      order: {
        id: 'ord-rfd-1',
        orderNumber: 'FQ-2026-00100',
        status: 'REJECTED',
        tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
      },
    } as any);
    vi.spyOn(prisma.paymentAttempt, 'findFirst').mockResolvedValueOnce(null);
    vi.spyOn(prisma.paymentAttempt, 'create').mockResolvedValueOnce({ id: 'att-rfd-1' } as any);
    vi.spyOn(prisma.payment, 'update').mockResolvedValueOnce({ id: 'pay-rfd-1', status: 'REFUNDED' } as any);
    const changeStatusSpy = vi
      .spyOn(OrderService, 'changeOrderStatus')
      .mockResolvedValueOnce({ id: 'ord-rfd-1', status: 'REFUNDED' } as any);

    const res = await PaymentService.handleXenditWebhook(
      {
        event: 'refund.succeeded',
        data: {
          id: 'rfd-wh-001',
          payment_request_id: 'pr-rfd-1',
          amount: 39000,
          status: 'SUCCEEDED',
        },
      },
      'secret-webhook-token'
    );

    expect(res).toEqual({
      received: true,
      processed: true,
      action: 'REFUND_SUCCEEDED',
      paymentId: 'pay-rfd-1',
    });
    expect(changeStatusSpy).toHaveBeenCalledWith(
      { id: 'SYSTEM', role: 'SYSTEM' },
      'ord-rfd-1',
      'REFUNDED',
      expect.stringContaining('rfd-wh-001')
    );
  });

  it('throws CONFLICT and skips external gateway side-effects when atomic CAS fails in OrderService.changeOrderStatus', async () => {
    const { prisma } = await import('@/lib/prisma');
    const { OrderService } = await import('@/server/services/order.service');
    const factory = await import('@/server/providers/payment/payment-provider.factory');

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce({
      id: 'ord-cas-1',
      orderNumber: 'FQ-2026-00101',
      status: 'PAID',
      tenantId: 'ten-1',
      pickupSlotId: 'slot-1',
      userId: 'user-1',
      items: [],
      payment: {
        id: 'pay-cas-1',
        status: 'PAID',
        provider: 'XENDIT',
        amount: 25000,
        channelCode: 'QRIS',
        transactionReference: 'pr-cas-1',
      },
      tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
      pickupSlot: { id: 'slot-1' },
    } as any);

    const mockTx = {
      order: {
        updateMany: vi.fn().mockResolvedValueOnce({ count: 0 }),
        findUniqueOrThrow: vi.fn(),
      },
    };
    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (cb: any) => cb(mockTx));
    const providerSpy = vi.spyOn(factory, 'getPaymentProviderByName');

    await expect(
      OrderService.changeOrderStatus({ id: 'owner-1', role: 'TENANT', tenantId: 'ten-1' }, 'ord-cas-1', 'REJECTED', 'Stok habis')
    ).rejects.toThrow('CONFLICT: Status pesanan telah berubah oleh proses lain.');

    expect(mockTx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ord-cas-1', status: 'PAID' },
        data: expect.objectContaining({ status: 'REJECTED' }),
      })
    );
    expect(mockTx.order.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(providerSpy).not.toHaveBeenCalled();
  });

  it('uses SYSTEM actor when PaymentService.simulatePaymentOutcome succeeds', async () => {
    (process.env as any).NODE_ENV = 'development';
    process.env.PAYMENT_PROVIDER = 'MOCK';
    process.env.ENABLE_PAYMENT_SIMULATION = 'true';

    const { prisma } = await import('@/lib/prisma');
    const { PaymentService } = await import('@/server/services/payment.service');
    const { OrderService } = await import('@/server/services/order.service');
    const { NotificationService } = await import('@/server/services/notification.service');

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce({
      id: 'ord-sim-1',
      orderNumber: 'FQ-2026-00102',
      userId: 'cust-1',
      isGuest: false,
      guestToken: null,
      status: 'PENDING_PAYMENT',
      total: 18000,
      expiresAt: new Date(Date.now() + 60_000),
      payment: {
        id: 'pay-sim-1',
        provider: 'MOCK',
        method: 'QRIS',
        channelCode: 'QRIS',
        status: 'PENDING',
      },
      tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
    } as any);
    vi.spyOn(prisma.paymentAttempt, 'create').mockResolvedValueOnce({ id: 'att-sim-1' } as any);
    vi.spyOn(prisma.payment, 'update').mockResolvedValueOnce({ id: 'pay-sim-1', status: 'PAID' } as any);
    const changeStatusSpy = vi
      .spyOn(OrderService, 'changeOrderStatus')
      .mockResolvedValueOnce({ id: 'ord-sim-1', status: 'PAID' } as any);
    vi.spyOn(NotificationService, 'createNotification').mockResolvedValueOnce({} as any);

    const res = await PaymentService.simulatePaymentOutcome(
      {
        id: 'cust-1',
        name: 'Budi',
        email: 'budi@test.com',
        role: 'CUSTOMER',
        status: 'ACTIVE',
        sessionVersion: 0,
      },
      'ord-sim-1',
      'SUCCESS'
    );

    expect(res.success).toBe(true);
    expect(changeStatusSpy).toHaveBeenCalledWith(
      { id: 'SYSTEM', role: 'SYSTEM' },
      'ord-sim-1',
      'PAID',
      expect.any(String)
    );
  });

  it('transitions order to REFUNDED via SYSTEM actor after OrderService.changeOrderStatus receives SUCCESS refund', async () => {
    const { prisma } = await import('@/lib/prisma');
    const { OrderService } = await import('@/server/services/order.service');
    const { PickupSlotService } = await import('@/server/services/pickup-slot.service');
    const { NotificationService } = await import('@/server/services/notification.service');
    const factory = await import('@/server/providers/payment/payment-provider.factory');

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce({
      id: 'ord-rfd-sync-1',
      orderNumber: 'FQ-2026-00103',
      status: 'PAID',
      tenantId: 'ten-1',
      pickupSlotId: 'slot-1',
      userId: 'user-1',
      items: [{ menuId: 'menu-1', quantity: 1 }],
      payment: {
        id: 'pay-rfd-sync-1',
        status: 'PAID',
        provider: 'XENDIT',
        method: 'QRIS',
        amount: 30000,
        channelCode: 'QRIS',
        transactionReference: 'pr-rfd-sync-1',
      },
      tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
      pickupSlot: { id: 'slot-1' },
    } as any);

    const mockTx = {
      order: {
        updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValueOnce({ id: 'ord-rfd-sync-1', status: 'REJECTED' }),
      },
      $executeRaw: vi.fn().mockResolvedValueOnce(1),
      orderStatusLog: { create: vi.fn().mockResolvedValueOnce({}) },
      user: { findUnique: vi.fn().mockResolvedValueOnce({ id: 'owner-1' }) },
    };
    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (cb: any) => cb(mockTx));
    vi.spyOn(PickupSlotService, 'releaseSlot').mockResolvedValueOnce(undefined);
    vi.spyOn(NotificationService, 'createNotification').mockResolvedValueOnce({} as any);
    vi.spyOn(factory, 'getPaymentProviderByName').mockReturnValueOnce({
      refund: vi.fn().mockResolvedValueOnce({
        status: 'SUCCESS',
        refundId: 'rfd-auto-777',
        message: 'Refund QRIS berhasil',
      }),
    } as any);
    vi.spyOn(prisma.paymentAttempt, 'create').mockResolvedValueOnce({ id: 'att-rfd-sync-1' } as any);
    const paymentUpdateSpy = vi
      .spyOn(prisma.payment, 'update')
      .mockResolvedValueOnce({ id: 'pay-rfd-sync-1', status: 'REFUNDED' } as any);

    // Intercept the nested recursive call to changeOrderStatus(..., 'REFUNDED', ...)
    const origChangeOrderStatus = OrderService.changeOrderStatus.bind(OrderService);
    const changeStatusSpy = vi
      .spyOn(OrderService, 'changeOrderStatus')
      .mockImplementationOnce(origChangeOrderStatus)
      .mockResolvedValueOnce({ id: 'ord-rfd-sync-1', status: 'REFUNDED' } as any);

    const finalOrder = await OrderService.changeOrderStatus(
      { id: 'owner-1', role: 'TENANT', tenantId: 'ten-1' },
      'ord-rfd-sync-1',
      'REJECTED',
      'Menu habis'
    );

    expect(paymentUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pay-rfd-sync-1' },
        data: expect.objectContaining({ status: 'REFUNDED' }),
      })
    );
    expect(changeStatusSpy).toHaveBeenNthCalledWith(
      2,
      { id: 'SYSTEM', role: 'SYSTEM' },
      'ord-rfd-sync-1',
      'REFUNDED',
      expect.stringContaining('rfd-auto-777')
    );
    expect(finalOrder.status).toBe('REFUNDED');
  });
});

describe('P1 Hardening: OVO Charge Reuse, Superseded PAID Sync & Checkout Concurrency', () => {
  it('reuses active OVO charge when customerPhone is unchanged and creates a new charge when phone changes', async () => {
    process.env.PAYMENT_PROVIDER = 'XENDIT';
    process.env.XENDIT_SECRET_KEY = 'xnd_development_test_key';
    process.env.XENDIT_WEBHOOK_TOKEN = 'secret-webhook-token';

    const { prisma } = await import('@/lib/prisma');
    const { PaymentService } = await import('@/server/services/payment.service');
    const { SystemSettingService } = await import('@/server/services/system-setting.service');
    const factory = await import('@/server/providers/payment/payment-provider.factory');

    const futureExpiry = new Date(Date.now() + 10 * 60_000);
    const baseOrder = {
      id: 'ord-ovo-1',
      orderNumber: 'FQ-2026-00201',
      userId: 'cust-ovo-1',
      isGuest: false,
      guestToken: null,
      guestName: null,
      guestPhone: null,
      status: 'PENDING_PAYMENT',
      total: 25000,
      expiresAt: futureExpiry,
      tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
      user: { phone: '081377770002' },
      payment: {
        id: 'pay-ovo-1',
        orderId: 'ord-ovo-1',
        amount: 25000,
        method: 'EWALLET',
        channelCode: 'OVO',
        provider: 'XENDIT',
        status: 'PENDING',
        transactionReference: 'pr-ovo-existing-1',
        externalReference: 'FQ-2026-00201-OVO-AAA111',
        expiresAt: futureExpiry,
        paymentData: {
          checkoutUrl: 'https://checkout.xendit.co/web/ovo-existing',
          instructions: ['Buka aplikasi OVO'],
          expiresAt: futureExpiry.toISOString(),
          customerPhone: '081377770002',
        },
      },
    };

    const userSession = {
      id: 'cust-ovo-1',
      name: 'Budi',
      email: 'budi@kampus.ac.id',
      role: 'CUSTOMER' as const,
      status: 'ACTIVE' as const,
      sessionVersion: 0,
    };

    const createChargeMock = vi.fn().mockResolvedValue({
      transactionReference: 'pr-ovo-new-2',
      externalReference: 'FQ-2026-00201-OVO-BBB222',
      provider: 'XENDIT',
      channelCode: 'OVO',
      status: 'PENDING',
      checkoutUrl: 'https://checkout.xendit.co/web/ovo-new',
      expiresAt: futureExpiry.toISOString(),
      instructions: ['Buka aplikasi OVO baru'],
    });
    const cancelChargeMock = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(factory, 'getActivePaymentProvider').mockReturnValue({
      name: 'XENDIT',
      createCharge: createChargeMock,
      cancelCharge: cancelChargeMock,
    } as any);
    vi.spyOn(factory, 'getPaymentProviderByName').mockReturnValue({
      name: 'XENDIT',
      cancelCharge: cancelChargeMock,
    } as any);
    vi.spyOn(SystemSettingService, 'getSettings').mockResolvedValue({
      platformFee: 1000,
      paymentExpiryMinutes: 15,
      slotDurationMinutes: 15,
      maintenanceMode: false,
    } as any);

    // 1. Refresh dengan nomor HP yang sama -> HARUS me-reuse charge OVO aktif
    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce(baseOrder as any);
    const reusedRes = await PaymentService.initiatePayment(userSession, 'ord-ovo-1', 'EWALLET', {
      channelCode: 'OVO',
      customerPhone: ' 081377770002 ',
    });

    expect(reusedRes.reused).toBe(true);
    expect(reusedRes.charge.transactionReference).toBe('pr-ovo-existing-1');
    expect(createChargeMock).not.toHaveBeenCalled();

    // 2. Mengirim nomor HP berbeda -> HARUS membatalkan charge lama & membuat charge baru dengan customerPhone tersimpan
    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce(baseOrder as any);
    const upsertSpy = vi.spyOn(prisma.payment, 'upsert').mockResolvedValueOnce({
      ...baseOrder.payment,
      transactionReference: 'pr-ovo-new-2',
    } as any);
    vi.spyOn(prisma.paymentAttempt, 'create').mockResolvedValueOnce({ id: 'att-ovo-2' } as any);

    const refreshedRes = await PaymentService.initiatePayment(userSession, 'ord-ovo-1', 'EWALLET', {
      channelCode: 'OVO',
      customerPhone: '081988887777',
    });

    expect(refreshedRes.reused).toBe(false);
    expect(cancelChargeMock).toHaveBeenCalledWith('pr-ovo-existing-1');
    expect(createChargeMock).toHaveBeenCalledTimes(1);
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          paymentData: expect.objectContaining({
            customerPhone: '081988887777',
          }),
        }),
      })
    );
  });

  it('syncs transactionReference and channelCode when PAID webhook arrives for a superseded charge', async () => {
    process.env.XENDIT_SECRET_KEY = 'xnd_development_test_key';
    process.env.XENDIT_WEBHOOK_TOKEN = 'secret-webhook-token';

    const { prisma } = await import('@/lib/prisma');
    const { PaymentService } = await import('@/server/services/payment.service');
    const { OrderService } = await import('@/server/services/order.service');
    const { NotificationService } = await import('@/server/services/notification.service');

    vi.spyOn(prisma.payment, 'findFirst').mockResolvedValueOnce({
      id: 'pay-sup-1',
      orderId: 'ord-sup-1',
      amount: 39000,
      method: 'VIRTUAL_ACCOUNT',
      channelCode: 'BCA_VIRTUAL_ACCOUNT',
      status: 'PENDING',
      transactionReference: 'pr-new-va-222',
      order: {
        id: 'ord-sup-1',
        orderNumber: 'FQ-2026-00202',
        status: 'PENDING_PAYMENT',
        total: 39000,
        tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
      },
    } as any);
    vi.spyOn(prisma.paymentAttempt, 'findFirst').mockResolvedValueOnce(null);
    const updateManySpy = vi.spyOn(prisma.payment, 'updateMany').mockResolvedValueOnce({ count: 1 } as any);
    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce({
      id: 'ord-sup-1',
      orderNumber: 'FQ-2026-00202',
      status: 'PENDING_PAYMENT',
      total: 39000,
      payment: { id: 'pay-sup-1', method: 'QRIS', channelCode: 'QRIS' },
      tenant: { id: 'ten-1', name: 'Kantin A', ownerId: 'owner-1' },
    } as any);
    vi.spyOn(prisma.paymentAttempt, 'create').mockResolvedValueOnce({ id: 'att-sup-1' } as any);
    vi.spyOn(OrderService, 'changeOrderStatus').mockResolvedValueOnce({ id: 'ord-sup-1', status: 'PAID' } as any);
    vi.spyOn(NotificationService, 'createNotification').mockResolvedValueOnce({} as any);

    const res = await PaymentService.handleXenditWebhook(
      {
        event: 'payment.capture',
        data: {
          payment_id: 'py-old-qris-1',
          payment_request_id: 'pr-old-qris-111',
          reference_id: 'FQ-2026-00202-QRIS-OLD',
          request_amount: 39000,
          channel_code: 'QRIS',
          status: 'SUCCEEDED',
          captures: [{ capture_id: 'cptr-sup-1', capture_amount: 39000 }],
          metadata: { order_id: 'ord-sup-1' },
        },
      },
      'secret-webhook-token'
    );

    expect(res.processed).toBe(true);
    expect(updateManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pay-sup-1', status: { not: 'PAID' } },
        data: expect.objectContaining({
          status: 'PAID',
          transactionReference: 'pr-old-qris-111',
          channelCode: 'QRIS',
        }),
      })
    );
  });

  it('rejects soft-deleted menu in registered user cart and acquires advisory lock inside createOrder transaction', async () => {
    const { prisma } = await import('@/lib/prisma');
    const { OrderService } = await import('@/server/services/order.service');
    const { SystemSettingService } = await import('@/server/services/system-setting.service');

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce(null);
    vi.spyOn(SystemSettingService, 'getSettings').mockResolvedValueOnce({
      platformFee: 1000,
      paymentExpiryMinutes: 15,
      slotDurationMinutes: 15,
      maintenanceMode: false,
    } as any);
    vi.spyOn(prisma, '$executeRawUnsafe').mockResolvedValueOnce(0 as any);

    const executeRawMock = vi.fn().mockResolvedValue(1);
    const mockTx = {
      $executeRaw: executeRawMock,
      order: { count: vi.fn().mockResolvedValueOnce(0) },
      cart: {
        findUnique: vi.fn().mockResolvedValueOnce({
          id: 'cart-1',
          tenantId: 'ten-1',
          tenant: { id: 'ten-1', status: 'ACTIVE', isAcceptingOrders: true },
          items: [
            {
              id: 'ci-1',
              menuId: 'menu-deleted',
              quantity: 1,
              priceSnapshot: 15000,
              menu: {
                id: 'menu-deleted',
                name: 'Bakso Lama',
                price: 15000,
                preparationTime: 10,
                deletedAt: new Date('2026-10-01T00:00:00Z'),
              },
            },
          ],
        }),
      },
    };
    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (cb: any) => cb(mockTx));

    await expect(
      OrderService.createOrder(
        {
          id: 'user-1',
          name: 'Rina',
          email: 'rina@kampus.ac.id',
          role: 'CUSTOMER',
          status: 'ACTIVE',
          sessionVersion: 0,
        },
        {
          pickupSlotId: 'slot-1',
          idempotencyKey: 'idem-deleted-menu-1',
        }
      )
    ).rejects.toThrow(/MENU_NOT_FOUND/);

    expect(executeRawMock).toHaveBeenCalledTimes(1);
    expect(mockTx.order.count).toHaveBeenCalledTimes(1);
  });

  it('sorts items ascending by menuId, enforces deleted_at IS NULL, and uses order_number_seq in createOrder', async () => {
    const { prisma } = await import('@/lib/prisma');
    const { OrderService } = await import('@/server/services/order.service');
    const { PickupSlotService } = await import('@/server/services/pickup-slot.service');
    const { SystemSettingService } = await import('@/server/services/system-setting.service');

    vi.spyOn(prisma.order, 'findUnique').mockResolvedValueOnce(null);
    vi.spyOn(SystemSettingService, 'getSettings').mockResolvedValueOnce({
      platformFee: 1000,
      paymentExpiryMinutes: 15,
      slotDurationMinutes: 15,
      maintenanceMode: false,
    } as any);
    vi.spyOn(prisma, '$executeRawUnsafe').mockResolvedValueOnce(0 as any);
    vi.spyOn(PickupSlotService, 'reserveSlot').mockResolvedValueOnce(undefined);

    const updateCalls: Array<{ sql: string; values: unknown[] }> = [];
    const executeRawMock = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      updateCalls.push({ sql: strings.join('?'), values });
      return 1;
    });
    const queryRawMock = vi.fn().mockResolvedValueOnce([{ nextval: BigInt(42) }]);

    const mockTx = {
      $executeRaw: executeRawMock,
      $queryRaw: queryRawMock,
      order: {
        count: vi.fn().mockResolvedValueOnce(0),
        findUnique: vi.fn().mockResolvedValueOnce(null),
        create: vi.fn().mockImplementationOnce(async ({ data }: any) => ({ id: 'ord-seq-1', ...data })),
      },
      menu: {
        findMany: vi.fn().mockResolvedValueOnce([
          {
            id: 'menu-z',
            tenantId: 'ten-1',
            name: 'Menu Z',
            price: 12000,
            preparationTime: 10,
            tenant: { id: 'ten-1', status: 'ACTIVE', isAcceptingOrders: true },
          },
          {
            id: 'menu-a',
            tenantId: 'ten-1',
            name: 'Menu A',
            price: 15000,
            preparationTime: 10,
            tenant: { id: 'ten-1', status: 'ACTIVE', isAcceptingOrders: true },
          },
        ]),
      },
      pickupSlot: {
        findUnique: vi.fn().mockResolvedValueOnce({
          id: 'slot-future',
          tenantId: 'ten-1',
          status: 'OPEN',
          startAt: new Date(Date.now() + 30 * 60_000),
        }),
      },
      orderItem: { createMany: vi.fn().mockResolvedValueOnce({ count: 2 }) },
      payment: { create: vi.fn().mockResolvedValueOnce({ id: 'pay-seq-1' }) },
      orderStatusLog: { create: vi.fn().mockResolvedValueOnce({ id: 'log-seq-1' }) },
    };
    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (cb: any) => cb(mockTx));

    const order = await OrderService.createOrder(null, {
      pickupSlotId: 'slot-future',
      idempotencyKey: 'idem-seq-order-1',
      isGuest: true,
      guestName: 'Andi Tamu',
      guestPhone: '081234567890',
      // Deliberately unsorted descending order: menu-z before menu-a
      guestItems: [
        { menuId: 'menu-z', quantity: 1 },
        { menuId: 'menu-a', quantity: 2 },
      ],
    });

    // Call 0 = pg_advisory_xact_lock, Call 1 = menu-a, Call 2 = menu-z
    expect(updateCalls[0].sql).toContain('pg_advisory_xact_lock');
    expect(updateCalls[1].sql).toContain('AND "deleted_at" IS NULL');
    expect(updateCalls[1].values).toContain('menu-a');
    expect(updateCalls[2].values).toContain('menu-z');
    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(order.orderNumber).toMatch(/^FQ-\d{4}-00042$/);
  });
});
