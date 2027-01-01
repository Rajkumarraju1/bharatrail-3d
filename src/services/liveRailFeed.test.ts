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

  it('parses nested RailRadar train metadata (12603 Charlapalli SF Express MAS->CHZ, runDays, lat/lng) and falls back to /trains/{num} only on /live 404', async () => {
    const payload12603Live = {
      success: true,
      data: {
        trainNumber: '12603',
        trainName: 'Charlapalli SF Express',
        startDate: '2027-01-01',
        lastUpdatedAt: '2027-01-01T23:00:00+05:30',
        status: 'running',
        delayMinutes: 29,
        train: {
          number: '12603',
          name: 'Charlapalli SF Express',
          type: 'Superfast Express',
          source: { code: 'MAS', name: 'MGR Chennai Central', lat: 13.083847, lng: 80.275512 },
          destination: { code: 'CHZ', name: 'Charlapalli', lat: 17.4577, lng: 78.6062 },
          runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
          distance: 694.7,
        },
        currentLocation: {
          stationCode: 'MDKU',
          stationName: 'Modukuru',
          status: 'at-station',
          distanceFromOriginKm: 384.9,
          delayMinutes: 29,
        },
        route: [
          {
            stationCode: 'MAS',
            stationName: 'MGR Chennai Central',
            isHalt: true,
            scheduledDeparture: '2027-01-01T16:45:00+05:30',
            departureDay: 1,
            platform: '3',
            distance: 0,
          },
          {
            stationCode: 'GNT',
            stationName: 'Guntur Junction',
            isHalt: true,
            scheduledArrival: '2027-01-01T23:50:00+05:30',
            scheduledDeparture: '2027-01-02T00:10:00+05:30',
            arrivalDay: 1,
            departureDay: 2,
            platform: '1',
            distance: 421.8,
          },
          {
            stationCode: 'CHZ',
            stationName: 'Charlapalli',
            isHalt: true,
            scheduledArrival: '2027-01-02T05:05:00+05:30',
            arrivalDay: 2,
            platform: '1',
            distance: 694.7,
          },
        ],
      },
    };

    const parsed = parseLiveFeedOverrides(payload12603Live);
    expect(parsed?.['12603']).toMatchObject({
      trainNumber: '12603',
      trainName: 'Charlapalli SF Express',
      trainType: 'Superfast Express',
      sourceCode: 'MAS',
      sourceName: 'MGR Chennai Central',
      destinationCode: 'CHZ',
      destinationName: 'Charlapalli',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      totalDistanceKm: 694.7,
      delayMins: 29,
    });
    expect(parsed?.['12603']?.stops?.[0]).toMatchObject({
      stationCode: 'MAS',
      lat: 13.083847,
      lng: 80.275512,
      dayOffset: 0,
    });
    expect(parsed?.['12603']?.stops?.[1]).toMatchObject({
      stationCode: 'GNT',
      scheduledArr: '23:50',
      scheduledDep: '00:10',
      dayOffset: 0,
    });
    expect(parsed?.['12603']?.stops?.[2]).toMatchObject({
      stationCode: 'CHZ',
      stationName: 'Charlapalli',
      lat: 17.4577,
      lng: 78.6062,
      distanceKm: 694.7,
      dayOffset: 1,
    });

    // When /trains/{num}/live returns 404, queryProvidersInOrder falls back to /trains/{num}
    const schedulePayload = {
      success: true,
      data: {
        train: {
          number: '17238',
          name: 'Bitragunta MEMU Express',
          type: 'MEMU',
          source: { code: 'MASS', name: 'Chennai Central Suburban', lat: 13.083601, lng: 80.274238 },
          destination: { code: 'BTTR', name: 'Bitragunta', lat: 14.7686, lng: 79.9835 },
          runDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
          distance: 210.6,
        },
        route: [
          {
            station: { code: 'MASS', name: 'Chennai Central Suburban', lat: 13.083601, lng: 80.274238 },
            isHalt: true,
            departure: '16:30',
            departureDay: 1,
            distance: 0,
            platform: '9',
          },
          {
            station: { code: 'BTTR', name: 'Bitragunta', lat: 14.7686, lng: 79.9835 },
            isHalt: true,
            arrival: '20:55',
            arrivalDay: 1,
            distance: 210.6,
            platform: '1',
          },
        ],
      },
    };

    const storage = createMemoryStorage();
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => schedulePayload,
      });

    const fallbackRes = await syncLiveSingleTrain({
      corridorId: 'MAS-GDR',
      trainNumber: '17238',
      envOverride: { VITE_RAILRADAR_API_KEY: 'radar-1' },
      fetchImpl: fetchSpy as unknown as typeof fetch,
      storage,
      isOnline: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('/trains/17238/live');
    expect(String(fetchSpy.mock.calls[1]?.[0])).toMatch(/\/trains\/17238$/);
    expect(fallbackRes.source).toBe('LIVE CACHE');
    expect(fallbackRes.trainOverrides['17238']).toMatchObject({
      trainNumber: '17238',
      trainName: 'Bitragunta MEMU Express',
      sourceCode: 'MASS',
      destinationCode: 'BTTR',
      runningDays: [1, 2, 3, 4, 5],
      totalDistanceKm: 210.6,
    });
    expect(fallbackRes.trainOverrides['17238']?.stops?.[0]).toMatchObject({
      stationCode: 'MASS',
      scheduledDep: '16:30',
      lat: 13.083601,
      lng: 80.274238,
    });
  });

  it('sets notFoundInLiveFeed=true when both /trains/{num}/live and /trains/{num} return 404 (e.g. 17230), but not on 429 rate limits', async () => {
    const storage = createMemoryStorage();
    const missFetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({ ok: false, status: 404 });

    const missRes = await syncLiveSingleTrain({
      corridorId: 'RU-TPTY-KPD',
      trainNumber: '17230',
      envOverride: { VITE_RAILRADAR_API_KEY: 'radar-1' },
      fetchImpl: missFetch as unknown as typeof fetch,
      storage,
      isOnline: true,
    });
    expect(missFetch).toHaveBeenCalledTimes(2);
    expect(missRes.source).toBe('SIMULATION');
    expect(missRes.notFoundInLiveFeed).toBe(true);
    expect(missRes.notFoundTrainNumbers).toEqual(['17230']);

    const rateLimitFetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 429 });
    const rlRes = await syncLiveSingleTrain({
      corridorId: 'RU-TPTY-KPD',
      trainNumber: '17230',
      envOverride: { VITE_RAILRADAR_API_KEY: 'radar-1' },
      fetchImpl: rateLimitFetch as unknown as typeof fetch,
      storage,
      isOnline: true,
      forceRefresh: true,
    });
    expect(rlRes.source).toBe('SIMULATION');
    expect(rlRes.reason).toBe('RATE_LIMITED');
    expect(rlRes.notFoundInLiveFeed).toBeUndefined();
  });
});
