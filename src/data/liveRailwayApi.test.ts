import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCooldowns,
  clearLiveRailwayApiCache,
  DEFAULT_LIVE_STATUS_TTL_MS,
  ERROR_COOLDOWN_MS,
  EXHAUSTED_NOTICE_MESSAGE,
  fetchLiveTrainsBetween,
  fetchLiveTrainStatus,
  getCachedLiveTrainStatus,
  getProviderCooldownUntil,
  isLiveRailwayApiConfigured,
  type LiveRailwayStorageLike,
  QUOTA_COOLDOWN_MS,
  resolveLiveRailwayProviders,
} from './liveRailwayApi';

function createMemoryStorage(): LiveRailwayStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('liveRailwayApi 4-provider failover & caching layer', () => {
  beforeEach(() => {
    clearLiveRailwayApiCache(null);
  });

  it('returns status unconfigured cleanly when no provider env vars are set', async () => {
    expect(isLiveRailwayApiConfigured({})).toBe(false);
    expect(resolveLiveRailwayProviders({})).toEqual([]);
    expect(isLiveRailwayApiConfigured({ VITE_RAILWAY_API_1_BASE_URL: 'https://api.railcore.tech' })).toBe(
      false,
    );

    const fetchSpy = vi.fn();
    const res = await fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride: {},
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage: null,
    });

    expect(res.status).toBe('unconfigured');
    expect(res.source).toBe('static');
    expect(res.delayMinutes).toBe(0);
    expect(res.stops).toEqual([]);

    const pairRes = await fetchLiveTrainsBetween('TBM', 'NLR', '2026-12-27', {
      envOverride: {},
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage: null,
    });
    expect(pairRes.status).toBe('unconfigured');
    expect(pairRes.source).toBe('static');
    expect(pairRes.trains).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('caches hits in memory + sessionStorage (~10m TTL) and deduplicates concurrent clicks', async () => {
    const storage = createMemoryStorage();
    const envOverride = {
      VITE_RAILWAY_API_BASE_URL: 'https://api.railcore.tech',
      VITE_RAILWAY_API_HOST: 'irctc1.p.rapidapi.com',
      VITE_RAILWAY_API_KEY: 'test-key-only',
    };
    expect(isLiveRailwayApiConfigured(envOverride)).toBe(true);

    let resolveFetch: ((val: Response) => void) | null = null;
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      nowMs: 1_000_000,
    });
    const p2 = fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      nowMs: 1_000_500,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolveFetch!({
      ok: true,
      status: 200,
      json: async () => ({
        status: true,
        data: {
          origin_code: 'TBM',
          delay: 11,
          current_station_code: 'MS',
          current_station_name: 'Chennai Egmore',
          platform: '4',
          status_message: 'Delayed 11m',
          route: [
            { stationCode: 'TBM', scheduledDep: '17:30', actualDep: '17:41', platform: '3' },
            { stationCode: 'MS', scheduledArr: '18:00', scheduledDep: '18:05', platform: '4' },
          ],
        },
      }),
    } as unknown as Response);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe('live');
    expect(r1.providerUsed).toBe('provider-1');
    expect(r1.source).toBe('live');
    expect(r1.originCode).toBe('TBM');
    expect(r1.delayMinutes).toBe(11);
    expect(r1.currentStationCode).toBe('MS');
    expect(r1.platform).toBe('4');
    expect(r1.stops).toHaveLength(2);
    expect(r2.delayMinutes).toBe(11);

    // Subsequent click within 10 min TTL reads from cache without network hit
    const cached = await fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      nowMs: 1_000_000 + DEFAULT_LIVE_STATUS_TTL_MS - 1_000,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(cached.status).toBe('cached');
    expect(cached.fromCache).toBe(true);
    expect(cached.delayMinutes).toBe(11);

    // Rehydrating synchronously from sessionStorage even after memory cleared works within TTL
    clearLiveRailwayApiCache(null);
    const hydrated = getCachedLiveTrainStatus('12759', '2026-12-27', {
      storage,
      nowMs: 1_000_000 + 60_000,
    });
    expect(hydrated?.status).toBe('cached');
    expect(hydrated?.delayMinutes).toBe(11);
  });

  it('fails over across 4 providers on 429 quota limits and skips cooled-down providers on subsequent calls', async () => {
    const storage = createMemoryStorage();
    const envOverride = {
      VITE_RAILWAY_API_1_BASE_URL: 'https://p1.example.com',
      VITE_RAILWAY_API_1_KEY: 'k1',
      VITE_RAILWAY_API_2_BASE_URL: 'https://p2.example.com',
      VITE_RAILWAY_API_2_KEY: 'k2',
      VITE_RAILWAY_API_3_BASE_URL: 'https://p3.example.com',
      VITE_RAILWAY_API_3_KEY: 'k3',
      VITE_RAILWAY_API_4_BASE_URL: 'https://p4.example.com',
      VITE_RAILWAY_API_4_KEY: 'k4',
    };

    expect(resolveLiveRailwayProviders(envOverride).map((p) => p.id)).toEqual([
      'provider-1',
      'provider-2',
      'provider-3',
      'provider-4',
    ]);

    const calledHosts: string[] = [];
    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      const host = new URL(String(url)).hostname;
      calledHosts.push(host);
      if (host === 'p1.example.com') {
        return { ok: false, status: 429 } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: true,
          data: { origin_code: 'TBM', delay: 7, current_station_code: 'NLR' },
        }),
      } as unknown as Response;
    });

    const t0 = 5_000_000;
    const res1 = await fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      nowMs: t0,
    });
    expect(res1.status).toBe('live');
    expect(res1.providerUsed).toBe('provider-2');
    expect(res1.delayMinutes).toBe(7);
    expect(calledHosts).toEqual(['p1.example.com', 'p2.example.com']);
    expect(getProviderCooldownUntil('provider-1', t0, storage)).toBe(t0 + QUOTA_COOLDOWN_MS);

    // Next distinct train request 1 minute later skips cooled-down p1 and hits p2 directly
    calledHosts.length = 0;
    const res2 = await fetchLiveTrainStatus('12077', '2026-12-27', {
      envOverride,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      nowMs: t0 + 60_000,
    });
    expect(res2.status).toBe('live');
    expect(res2.providerUsed).toBe('provider-2');
    expect(calledHosts).toEqual(['p2.example.com']);
  });

  it('returns status exhausted with friendly notice when all 4 providers fail, and recovers after clearCooldowns()', async () => {
    const storage = createMemoryStorage();
    const envOverride = {
      VITE_RAILWAY_API_1_BASE_URL: 'https://p1.example.com',
      VITE_RAILWAY_API_1_KEY: 'k1',
      VITE_RAILWAY_API_2_BASE_URL: 'https://p2.example.com',
      VITE_RAILWAY_API_2_KEY: 'k2',
      VITE_RAILWAY_API_3_BASE_URL: 'https://p3.example.com',
      VITE_RAILWAY_API_3_KEY: 'k3',
      VITE_RAILWAY_API_4_BASE_URL: 'https://p4.example.com',
      VITE_RAILWAY_API_4_KEY: 'k4',
    };

    const t0 = 10_000_000;
    const failFetch = vi.fn(async (url: RequestInfo | URL) => {
      const host = new URL(String(url)).hostname;
      if (host === 'p1.example.com') return { ok: false, status: 429 } as unknown as Response;
      if (host === 'p2.example.com') return { ok: false, status: 403 } as unknown as Response;
      if (host === 'p3.example.com') return { ok: false, status: 503 } as unknown as Response;
      throw new Error('Network unreachable');
    });

    const exhaustedRes = await fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: failFetch as unknown as typeof fetch,
      storage,
      nowMs: t0,
    });

    expect(exhaustedRes.status).toBe('exhausted');
    expect(exhaustedRes.source).toBe('static');
    expect(exhaustedRes.message).toBe(EXHAUSTED_NOTICE_MESSAGE);
    expect(exhaustedRes.delayMinutes).toBe(0);
    expect(getProviderCooldownUntil('provider-1', t0, storage)).toBe(t0 + QUOTA_COOLDOWN_MS);
    expect(getProviderCooldownUntil('provider-2', t0, storage)).toBe(t0 + ERROR_COOLDOWN_MS);
    expect(getProviderCooldownUntil('provider-3', t0, storage)).toBe(t0 + ERROR_COOLDOWN_MS);
    expect(getProviderCooldownUntil('provider-4', t0, storage)).toBe(t0 + ERROR_COOLDOWN_MS);

    // Calling again immediately skips all 4 cooled-down providers cleanly with 0 extra fetches
    const callCountBefore = failFetch.mock.calls.length;
    const cachedExhausted = await fetchLiveTrainsBetween('TBM', 'NLR', '2026-12-27', {
      envOverride,
      fetchImpl: failFetch as unknown as typeof fetch,
      storage,
      nowMs: t0 + 30_000,
    });
    expect(cachedExhausted.status).toBe('exhausted');
    expect(cachedExhausted.message).toBe(EXHAUSTED_NOTICE_MESSAGE);
    expect(failFetch).toHaveBeenCalledTimes(callCountBefore);

    // Manual "Retry" clears cooldowns and allows fresh fetch
    clearCooldowns(storage);
    const recoverFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: true, data: { delay: 0, current_station_code: 'MS' } }),
    }));
    const recovered = await fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: recoverFetch as unknown as typeof fetch,
      storage,
      nowMs: t0 + 35_000,
      forceRefresh: true,
    });
    expect(recovered.status).toBe('live');
    expect(recovered.providerUsed).toBe('provider-1');
  });

  it('rejects empty HTTP 200 payloads (missing trainNumber, empty stops, no delay/station) instead of returning phantom source: live', async () => {
    const storage = createMemoryStorage();
    const envOverride = {
      VITE_RAILWAY_API_1_BASE_URL: 'https://p1.example.com',
      VITE_RAILWAY_API_1_KEY: 'k1',
      VITE_RAILWAY_API_2_BASE_URL: 'https://p2.example.com',
      VITE_RAILWAY_API_2_KEY: 'k2',
    };

    // All providers return HTTP 200 with empty {} / empty stops and no live fields
    const empty200Fetch = vi.fn(async (url: RequestInfo | URL) => {
      const host = new URL(String(url)).hostname;
      if (host === 'p1.example.com') {
        return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: true, data: { stops: [] } }),
      } as unknown as Response;
    });

    const t0 = 20_000_000;
    const missRes = await fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: empty200Fetch as unknown as typeof fetch,
      storage,
      nowMs: t0,
    });
    expect(missRes.status).toBe('exhausted');
    expect(missRes.source).toBe('static');
    expect(getProviderCooldownUntil('provider-1', t0, storage)).toBe(t0 + ERROR_COOLDOWN_MS);
    expect(getProviderCooldownUntil('provider-2', t0, storage)).toBe(t0 + ERROR_COOLDOWN_MS);

    // If provider-1 returns empty 200 {} while provider-2 returns real telemetry, failover promotes provider-2
    clearCooldowns(storage);
    const failoverFetch = vi.fn(async (url: RequestInfo | URL) => {
      const host = new URL(String(url)).hostname;
      if (host === 'p1.example.com') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: true, data: {} }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: true,
          data: { trainNumber: '12759', delay: 29, currentStationCode: 'NLR' },
        }),
      } as unknown as Response;
    });

    const res = await fetchLiveTrainStatus('12759', '2026-12-27', {
      envOverride,
      fetchImpl: failoverFetch as unknown as typeof fetch,
      storage,
      nowMs: t0 + 5_000,
    });
    expect(res.status).toBe('live');
    expect(res.providerUsed).toBe('provider-2');
    expect(res.delayMinutes).toBe(29);
    expect(res.currentStationCode).toBe('NLR');
  });
});
