import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  checkMemoryRateLimit,
  checkRateLimit,
  createRateLimitExceededResponse,
  getClientIp,
  resetMemoryRateLimitStore,
} from '@/server/http/rate-limit';

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  resetMemoryRateLimitStore();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe('Hybrid Rate Limiter (P1.1)', () => {
  it('allows requests up to the configured limit and blocks overflow with retryAfterSeconds', () => {
    const startMs = 1_700_000_000_000;
    const r1 = checkMemoryRateLimit('test:login:1.2.3.4', 3, 60, startMs);
    const r2 = checkMemoryRateLimit('test:login:1.2.3.4', 3, 60, startMs + 5000);
    const r3 = checkMemoryRateLimit('test:login:1.2.3.4', 3, 60, startMs + 10000);
    const r4 = checkMemoryRateLimit('test:login:1.2.3.4', 3, 60, startMs + 15000);

    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(2);
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(1);
    expect(r3.allowed).toBe(true);
    expect(r3.remaining).toBe(0);
    expect(r4.allowed).toBe(false);
    expect(r4.remaining).toBe(0);
    expect(r4.retryAfterSeconds).toBe(45);

    // Resets automatically after window expires
    const r5 = checkMemoryRateLimit('test:login:1.2.3.4', 3, 60, startMs + 61_000);
    expect(r5.allowed).toBe(true);
    expect(r5.remaining).toBe(2);
  });

  it('builds standard HTTP 429 response with rate-limit headers', async () => {
    const blocked = {
      allowed: false,
      limit: 5,
      remaining: 0,
      resetAtUnix: 1_800_000_060,
      retryAfterSeconds: 42,
      backend: 'memory' as const,
    };

    const res = createRateLimitExceededResponse(blocked, 'Terlalu cepat');
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(res.headers.get('X-RateLimit-Limit')).toBe('5');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');

    const json = await res.json();
    expect(json.error?.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(json.error?.message).toBe('Terlalu cepat');
  });

  it('uses single atomic Upstash Lua EVAL pipeline (no extra PEXPIRE roundtrip) and falls back safely to memory on network error', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://example-redis.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => [{ result: [1, 60_000] }],
    } as Response);

    const upstashRes = await checkRateLimit('ip-1', {
      namespace: 'auth:login',
      limit: 5,
      windowSeconds: 60,
    });
    // Single atomic HTTP roundtrip even on count === 1 (INCR + PEXPIRE inside Lua EVAL)
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(body[0][0]).toBe('EVAL');
    expect(body[0][1]).toContain('PEXPIRE');
    expect(upstashRes.backend).toBe('upstash');
    expect(upstashRes.allowed).toBe(true);
    expect(upstashRes.remaining).toBe(4);

    // Simulate Upstash outage -> graceful fallback to memory limiter
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network timeout'));
    const fallbackRes = await checkRateLimit('ip-2', {
      namespace: 'auth:login',
      limit: 5,
      windowSeconds: 60,
    });
    expect(fallbackRes.backend).toBe('memory');
    expect(fallbackRes.allowed).toBe(true);
  });

  it('prioritizes trusted edge proxy headers (x-vercel-forwarded-for > x-real-ip > x-forwarded-for) to prevent IP spoofing', () => {
    // x-vercel-forwarded-for must win over spoofed x-forwarded-for and x-real-ip
    const reqVercel = new NextRequest('https://foodqueue-putd.vercel.app/api/orders', {
      headers: {
        'x-vercel-forwarded-for': '203.0.113.50, 10.0.0.2',
        'x-real-ip': '198.51.100.7',
        'x-forwarded-for': '192.0.2.99, 10.0.0.1',
      },
    });
    expect(getClientIp(reqVercel)).toBe('203.0.113.50');

    // x-real-ip must win over x-forwarded-for when x-vercel-forwarded-for is absent
    const reqRealIp = new NextRequest('https://foodqueue-putd.vercel.app/api/orders', {
      headers: {
        'x-real-ip': '198.51.100.7',
        'x-forwarded-for': '192.0.2.99, 10.0.0.1',
      },
    });
    expect(getClientIp(reqRealIp)).toBe('198.51.100.7');

    // Fallback to first hop of x-forwarded-for when neither trusted header is present
    const reqForwarded = new NextRequest('https://foodqueue-putd.vercel.app/api/orders', {
      headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
    });
    expect(getClientIp(reqForwarded)).toBe('203.0.113.10');

    const reqEmpty = new NextRequest('https://foodqueue-putd.vercel.app/api/orders');
    expect(getClientIp(reqEmpty)).toBe('unknown-ip');
  });
});
