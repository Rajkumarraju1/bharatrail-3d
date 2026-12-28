import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LIVE_FEED_TTL_MS,
  type StorageLike,
  clearLiveFeedCache,
  getCachedCorridorStatus,
  getConfiguredRailApiKey,
  hasConfiguredLiveFeedProviders,
  syncLiveCorridorStatus,
  syncLiveRouteSearch,
  syncLiveSingleTrain,
  syncLiveStationBoard,
} from './liveRailFeed';
import { buildProviderChainFromEnv, parseLiveFeedOverrides, queryProvidersInOrder } from './railProviderChain';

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

describe('liveRailFeed multi-key proxy & quota-safe adapter', () => {
  beforeEach(() => {
    clearLiveFeedCache();
  });

  it('builds strict Primary -> Secondary -> Tertiary chain from env and returns SIMULATION when unconfigured', async () => {
    expect(hasConfiguredLiveFeedProviders(undefined, {})).toBe(false);
    expect(getConfiguredRailApiKey(undefined, {})).toBeNull();

    const chain = buildProviderChainFromEnv({
      VITE_RAILKIT_API_KEY: 'kit-3',
      VITE_RAILCORE_API_KEY: 'core-2',
      VITE_RAILRADAR_API_KEY: 'radar-1',
    });
    expect(chain.map((c) => c.id)).toEqual(['RAILRADAR', 'RAILCORE', 'RAILKIT']);
    expect(chain.map((c) => c.priority)).toEqual([1, 2, 3]);
    expect(hasConfiguredLiveFeedProviders(undefined, { VITE_RAILKIT_API_KEY: 'kit-3' })).toBe(true);

    const fetchSpy = vi.fn();
    const res = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      envOverride: {},
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage: createMemoryStorage(),
    });

    expect(res.source).toBe('SIMULATION');
    expect(res.provider).toBeNull();
    expect(res.reason).toBe('NO_API_KEY');
    expect(res.trainOverrides).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('automatically walks Primary -> Secondary -> Tertiary on 429, timeout, error, or empty data', async () => {
    const storage = createMemoryStorage();
    const envThreeKeys = {
      VITE_RAILRADAR_API_KEY: 'radar-primary',
      VITE_RAILCORE_API_KEY: 'core-secondary',
      VITE_RAILKIT_API_KEY: 'kit-tertiary',
    };

    // Primary returns 429; Secondary returns empty ({ trains: [] }); Tertiary succeeds cleanly
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ trains: [] }) })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          trains: [{ trainNumber: '12658', delayMins: 9 }],
        }),
      });

    const t0 = 1_700_000_000_000;
    const res = await syncLiveSingleTrain({
      corridorId: 'SBC-MAS',
      trainNumber: '12658',
      envOverride: envThreeKeys,
      nowMs: t0,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      isOnline: true,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(res.source).toBe('LIVE CACHE');
    expect(res.provider).toBe('RAILKIT');
    expect(res.trainOverrides['12658']?.delayMins).toBe(9);
    expect(res.attempts).toEqual([
      { provider: 'RAILRADAR', ok: false, reason: 'RATE_LIMITED', httpStatus: 429 },
      { provider: 'RAILCORE', ok: false, reason: 'NO_MATCHING_DATA', httpStatus: 200 },
      { provider: 'RAILKIT', ok: true, httpStatus: 200 },
    ]);

    // Verify timeout / network error also triggers next provider without throwing
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    const timeoutFetch = vi
      .fn()
      .mockRejectedValueOnce(abortErr)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ trains: [{ trainNumber: '20608', delayMins: 2 }] }),
      });

    const chain = buildProviderChainFromEnv(envThreeKeys);
    const timeoutRes = await queryProvidersInOrder({
      providers: chain,
      query: { scope: 'station', corridorId: 'SBC-MAS', stationCode: 'KPD' },
      fetchImpl: timeoutFetch as unknown as typeof fetch,
      timeoutMs: 2500,
    });

    expect(timeoutRes.ok).toBe(true);
    expect(timeoutRes.provider).toBe('RAILCORE');
    expect(timeoutRes.attempts).toEqual([
      { provider: 'RAILRADAR', ok: false, reason: 'TIMEOUT' },
      { provider: 'RAILCORE', ok: true, httpStatus: 200 },
    ]);
    // Tertiary was NOT called once Secondary succeeded (quota preserved)
    expect(timeoutFetch).toHaveBeenCalledTimes(2);
  });

  it('honors 15-minute cache first across corridor, single-train, station, and route queries', async () => {
    const storage = createMemoryStorage();
    const envKeys = { VITE_RAILRADAR_API_KEY: 'radar-1' };
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ trains: [{ trainNumber: '12658', delayMins: 14 }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ trains: [{ trainNumber: '12007', delayMins: 3 }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ trains: [{ trainNumber: '20608', delayMins: 0 }] }),
      });

    const t0 = 1_700_000_000_000;
    expect(getCachedCorridorStatus('SBC-MAS', t0, storage).source).toBe('SIMULATION');

    const c1 = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      envOverride: envKeys,
      nowMs: t0,
      ttlMs: DEFAULT_LIVE_FEED_TTL_MS,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
    });
    expect(c1.source).toBe('LIVE CACHE');
    expect(c1.provider).toBe('RAILRADAR');
    expect(c1.fromCache).toBe(false);

    // Repeat corridor query within 15 min hits cache with zero extra network call
    const c2 = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      envOverride: envKeys,
      nowMs: t0 + 10 * 60 * 1000,
      ttlMs: DEFAULT_LIVE_FEED_TTL_MS,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
    });
    expect(c2.fromCache).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Independent on-demand Station Board & Route searches cache cleanly
    const st1 = await syncLiveStationBoard({
      corridorId: 'SBC-MAS',
      stationCode: 'JTJ',
      envOverride: envKeys,
      nowMs: t0,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
    });
    const st2 = await syncLiveStationBoard({
      corridorId: 'SBC-MAS',
      stationCode: 'JTJ',
      envOverride: envKeys,
      nowMs: t0 + 60_000,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
    });
    expect(st1.fromCache).toBe(false);
    expect(st2.fromCache).toBe(true);

    const rt1 = await syncLiveRouteSearch({
      corridorId: 'SBC-MAS',
      fromCode: 'SBC',
      toCode: 'MAS',
      envOverride: envKeys,
      nowMs: t0,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
    });
    const rt2 = await syncLiveRouteSearch({
      corridorId: 'SBC-MAS',
      fromCode: 'SBC',
      toCode: 'MAS',
      envOverride: envKeys,
      nowMs: t0 + 60_000,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
    });
    expect(rt1.fromCache).toBe(false);
    expect(rt2.fromCache).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('falls back safely to SIMULATION when offline or when all configured providers fail', async () => {
    const storage = createMemoryStorage();
    const envKeys = {
      VITE_RAILRADAR_API_KEY: 'radar-1',
      VITE_RAILCORE_API_KEY: 'core-2',
      VITE_RAILKIT_API_KEY: 'kit-3',
    };

    const offlineFetch = vi.fn();
    const offlineRes = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      envOverride: envKeys,
      isOnline: false,
      fetchImpl: offlineFetch as unknown as typeof fetch,
      storage,
    });
    expect(offlineRes.source).toBe('SIMULATION');
    expect(offlineRes.reason).toBe('OFFLINE');
    expect(offlineFetch).not.toHaveBeenCalled();

    const allFailFetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce({ ok: false, status: 503 });

    const allFailRes = await syncLiveCorridorStatus({
      corridorId: 'SBC-MAS',
      envOverride: envKeys,
      isOnline: true,
      fetchImpl: allFailFetch as unknown as typeof fetch,
      storage,
    });
    expect(allFailRes.source).toBe('SIMULATION');
    expect(allFailRes.provider).toBeNull();
    expect(allFailRes.reason).toBe('HTTP_ERROR');
    expect(allFailRes.attempts).toHaveLength(3);
  });

  it('unwraps RailRadar single-object data payload (delayMinutes, currentLocation, nextHalt, distanceFromOriginKm, lastUpdatedAt) on scope=train', async () => {
    const railRadarPayload = {
      success: true,
      data: {
        trainNumber: '12759',
        trainName: 'Hyderabad CHARMINAR SF EXP',
        lastUpdatedAt: '2026-12-27T23:08:19+05:30',
        status: 'running',
        delayMinutes: 33,
        previousHalt: { stationCode: 'KVZ', stationName: 'Kavali' },
        nextHalt: { stationCode: 'OGL', stationName: 'Ongole' },
        currentLocation: {
          stationCode: 'SDM',
          stationName: 'Surareddipalem',
          status: 'at-station',
          distanceFromOriginKm: 311.8,
          speedKmh: 0,
          delayMinutes: 33,
        },
        route: [
          { stationCode: 'TBM', platform: '6' },
          { stationCode: 'SDM', platform: '1' },
        ],
      },
    };

    const directParsed = parseLiveFeedOverrides(railRadarPayload);
    expect(directParsed?.['12759']).toMatchObject({
      trainNumber: '12759',
      delayMins: 33,
      currentKm: 311.8,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: 'SDM',
      currentStationName: 'Surareddipalem',
      nextStationCode: 'OGL',
      platform: '1',
      reportedAtIso: '2026-12-27T23:08:19+05:30',
    });

    const storage = createMemoryStorage();
    const fetchSpy = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => railRadarPayload,
    });
    const res = await syncLiveSingleTrain({
      corridorId: 'HYB-MAS',
      trainNumber: '12759',
      envOverride: { VITE_RAILRADAR_API_KEY: 'radar-1' },
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      isOnline: true,
    });
    expect(res.source).toBe('LIVE CACHE');
    expect(res.provider).toBe('RAILRADAR');
    expect(res.trainOverrides['12759']?.delayMins).toBe(33);
    expect(res.trainOverrides['12759']?.nextStationCode).toBe('OGL');
  });

  it('extracts normalized per-stop actual/scheduled times and delays from RailRadar route[] halts', () => {
    const parsed = parseLiveFeedOverrides({
      success: true,
      data: {
        trainNumber: '12512',
        lastUpdatedAt: '2026-12-27T23:12:00+05:30',
        status: 'running',
        delayMinutes: 17,
        currentLocation: { stationCode: 'MAS', status: 'at-station', delayMinutes: 17 },
        nextHalt: { stationCode: 'GDR' },
        route: [
          {
            stationCode: 'TVCN',
            isHalt: true,
            scheduledDeparture: '2026-12-27T06:35:00+05:30',
            actualDeparture: '2026-12-27T06:35:00+05:30',
            delayDeparture: 0,
            platform: '6',
          },
          {
            stationCode: 'ALLP',
            isHalt: false,
          },
          {
            stationCode: 'QLN',
            isHalt: true,
            scheduledArrival: '2026-12-27T07:32:00+05:30',
            scheduledDeparture: '2026-12-27T07:35:00+05:30',
            actualArrival: '2026-12-27T07:40:32+05:30',
            actualDeparture: '2026-12-27T07:56:36+05:30',
            delayDeparture: 22,
            platform: '2',
          },
          {
            stationCode: 'ERS',
            isHalt: true,
            scheduledArrival: '2026-12-27T10:30:00+05:30',
            actualArrival: '2026-12-27T10:19:25+05:30',
            delayArrival: -11,
            platform: '1',
          },
        ],
      },
    });

    const stops = parsed?.['12512']?.stops;
    expect(stops).toHaveLength(3);
    expect(stops?.[0]).toMatchObject({
      stationCode: 'TVCN',
      scheduledDep: '06:35',
      actualDep: '06:35',
      delayMinutes: 0,
      platform: '6',
    });
    expect(stops?.[1]).toMatchObject({
      stationCode: 'QLN',
      actualArr: '07:40',
      actualDep: '07:56',
      delayMinutes: 22,
      platform: '2',
    });
    expect(stops?.[2]).toMatchObject({
      stationCode: 'ERS',
      actualArr: '10:19',
      delayMinutes: -11,
    });
  });
});
