import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LIVE_FEED_TTL_MS,
  type StorageLike,
  clearLiveFeedCache,
  getCachedCorridorStatus,
  getConfiguredRailApiKey,
  syncLiveCorridorStatus,
} from './liveRailFeed';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, val) => {
      store.set(key, val);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

describe('liveRailFeed quota-safe adapter', () => {
  beforeEach(() => {
    clearLiveFeedCache();
  });

  it('reads optional VITE_RAILRADAR_API_KEY / VITE_RAILCORE_API_KEY cleanly and returns SIMULATION without key', async () => {
    expect(getConfiguredRailApiKey(undefined, {})).toBeNull();
    expect(getConfiguredRailApiKey(undefined, { VITE_RAILRADAR_API_KEY: '  radar-123  ' })).toBe(
      'radar-123'
    );
    expect(getConfiguredRailApiKey(undefined, { VITE_RAILCORE_API_KEY: 'core-456' })).toBe(
      'core-456'
    );

    const fetchSpy = vi.fn();
    const res = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      envOverride: {},
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage: createMemoryStorage(),
    });

    expect(res.source).toBe('SIMULATION');
    expect(res.reason).toBe('NO_API_KEY');
    expect(res.trainOverrides).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('caches LIVE CACHE within TTL, serves cache without burning quota, and refreshes after expiry', async () => {
    const storage = createMemoryStorage();
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        trains: [
          { trainNumber: '12658', delayMins: 14, speedKmph: 92 },
          { trainNumber: '20608', delayMins: 0, speedKmph: 128 },
        ],
      }),
    });

    const t0 = 1_700_000_000_000;
    const uncached = getCachedCorridorStatus('SBC-MAS', t0, storage);
    expect(uncached.source).toBe('SIMULATION');
    expect(uncached.reason).toBe('UNCACHED');

    const first = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      apiKey: 'demo-key',
      nowMs: t0,
      ttlMs: DEFAULT_LIVE_FEED_TTL_MS,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      isOnline: true,
    });
    expect(first.source).toBe('LIVE CACHE');
    expect(first.fromCache).toBe(false);
    expect(first.trainOverrides['12658']?.delayMins).toBe(14);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Second manual sync within 15-min TTL hits cache with zero extra network call
    const cachedHit = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      apiKey: 'demo-key',
      nowMs: t0 + 5 * 60 * 1000,
      ttlMs: DEFAULT_LIVE_FEED_TTL_MS,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      isOnline: true,
    });
    expect(cachedHit.source).toBe('LIVE CACHE');
    expect(cachedHit.fromCache).toBe(true);
    expect(cachedHit.trainOverrides['20608']?.speedKmph).toBe(128);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Past TTL expiry, cached read returns SIMULATION and manual sync fetches fresh once
    const afterExpiry = t0 + DEFAULT_LIVE_FEED_TTL_MS + 1000;
    expect(getCachedCorridorStatus('SBC-MAS', afterExpiry, storage).source).toBe('SIMULATION');

    const refreshed = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      apiKey: 'demo-key',
      nowMs: afterExpiry,
      ttlMs: DEFAULT_LIVE_FEED_TTL_MS,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      isOnline: true,
    });
    expect(refreshed.source).toBe('LIVE CACHE');
    expect(refreshed.fromCache).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('falls back safely to SIMULATION without throwing on offline, 429 rate-limit, or network failure', async () => {
    const storage = createMemoryStorage();

    // Offline
    const offlineFetch = vi.fn();
    const offlineRes = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      apiKey: 'demo-key',
      isOnline: false,
      fetchImpl: offlineFetch as unknown as typeof fetch,
      storage,
    });
    expect(offlineRes.source).toBe('SIMULATION');
    expect(offlineRes.reason).toBe('OFFLINE');
    expect(offlineFetch).not.toHaveBeenCalled();

    // HTTP 429 Rate limit
    const rateLimitRes = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      apiKey: 'demo-key',
      isOnline: true,
      fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 429 }) as unknown as typeof fetch,
      storage,
    });
    expect(rateLimitRes.source).toBe('SIMULATION');
    expect(rateLimitRes.reason).toBe('RATE_LIMITED');
    expect(rateLimitRes.httpStatus).toBe(429);

    // Network rejection
    const netErrRes = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      apiKey: 'demo-key',
      isOnline: true,
      fetchImpl: vi.fn().mockRejectedValue(new Error('Network down')) as unknown as typeof fetch,
      storage,
    });
    expect(netErrRes.source).toBe('SIMULATION');
    expect(netErrRes.reason).toBe('NETWORK_ERROR');
  });
});
