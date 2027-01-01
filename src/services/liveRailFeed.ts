import {
  type FeedQueryScope,
  type LiveTrainOverride,
  type ProviderAttempt,
  type ProviderChainEntry,
  type ProviderFailureReason,
  type RailFeedQuery,
  type RailProviderId,
  buildProviderChainFromEnv,
  parseLiveFeedOverrides,
  queryProvidersInOrder,
} from './railProviderChain';

export type {
  FeedQueryScope,
  LiveTrainOverride,
  ProviderAttempt,
  ProviderChainEntry,
  ProviderFailureReason,
  RailFeedQuery,
  RailProviderId,
};

export const DEFAULT_LIVE_FEED_TTL_MS = 15 * 60 * 1000;
const STORAGE_KEY_PREFIX = 'bharatrail:liveFeed:';

export type CorridorFeedSource = 'SIMULATION' | 'LIVE CACHE';

export type LiveFeedFallbackReason =
  | ProviderFailureReason
  | 'NO_API_KEY'
  | 'UNCACHED';

export interface LiveCorridorFeedResult {
  source: CorridorFeedSource;
  provider: RailProviderId | null;
  syncedAtIso: string | null;
  cacheExpiresAtMs: number | null;
  fromCache: boolean;
  reason?: LiveFeedFallbackReason;
  httpStatus?: number;
  /** True when a train-scope live lookup returned 404 / NO_MATCHING_DATA across both /live and /trains/{num} */
  notFoundInLiveFeed?: boolean;
  /** Normalized train numbers confirmed missing in the live feed */
  notFoundTrainNumbers?: readonly string[];
  attempts?: ProviderAttempt[];
  trainOverrides: Record<string, LiveTrainOverride>;
}

interface CachedFeedRecord {
  cacheKey: string;
  provider: RailProviderId | null;
  syncedAtIso: string;
  expiresAtMs: number;
  trainOverrides: Record<string, LiveTrainOverride>;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface SyncLiveQueryBaseOptions {
  corridorId: string;
  /** Explicit provider key or custom env override (primarily for unit tests). */
  apiKey?: string;
  envOverride?: Record<string, string | undefined>;
  providers?: ProviderChainEntry[];
  proxyEndpoint?: string;
  ttlMs?: number;
  timeoutMs?: number;
  nowMs?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  storage?: StorageLike | null;
  isOnline?: boolean;
}

export interface SyncLiveCorridorOptions extends SyncLiveQueryBaseOptions {}

export interface SyncLiveTrainOptions extends SyncLiveQueryBaseOptions {
  trainNumber: string;
}

export interface SyncLiveStationOptions extends SyncLiveQueryBaseOptions {
  stationCode: string;
}

export interface SyncLiveRouteOptions extends SyncLiveQueryBaseOptions {
  fromCode: string;
  toCode: string;
}

const memoryFeedCache = new Map<string, CachedFeedRecord>();

/**
 * Checks whether at least one provider API key is configured server-side via `.env` / `.env.local`,
 * or inside a test `envOverride`, without reading raw secret strings into client bundles.
 */
export function hasConfiguredLiveFeedProviders(
  explicitKey?: string,
  envOverride?: Record<string, string | undefined>
): boolean {
  if (explicitKey !== undefined) {
    return explicitKey.trim().length > 0;
  }
  if (envOverride !== undefined) {
    return buildProviderChainFromEnv(envOverride).length > 0;
  }
  return typeof __RAIL_LIVE_CONFIGURED__ === 'boolean' ? __RAIL_LIVE_CONFIGURED__ : false;
}

export function getConfiguredRailApiKey(
  explicitKey?: string,
  envOverride?: Record<string, string | undefined>
): string | null {
  if (explicitKey !== undefined) {
    const trimmed = explicitKey.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (envOverride !== undefined) {
    const first = buildProviderChainFromEnv(envOverride)[0];
    return first?.apiKey ?? null;
  }
  return null;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function buildFeedCacheKey(query: RailFeedQuery): string {
  switch (query.scope) {
    case 'train':
      return `train:${query.corridorId}:${(query.trainNumber ?? '').trim()}`;
    case 'station':
      return `station:${query.corridorId}:${(query.stationCode ?? '').trim().toUpperCase()}`;
    case 'route':
      return `route:${query.corridorId}:${(query.fromCode ?? '').trim().toUpperCase()}:${(query.toCode ?? '').trim().toUpperCase()}`;
    case 'corridor':
    default:
      return `corridor:${query.corridorId}`;
  }
}

function readStoredCache(
  cacheKey: string,
  storage: StorageLike | null
): CachedFeedRecord | null {
  const mem = memoryFeedCache.get(cacheKey);
  if (mem) return mem;
  if (!storage) return null;

  try {
    const raw = storage.getItem(`${STORAGE_KEY_PREFIX}${cacheKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedFeedRecord>;
    if (
      typeof parsed?.cacheKey !== 'string' ||
      typeof parsed?.syncedAtIso !== 'string' ||
      typeof parsed?.expiresAtMs !== 'number' ||
      typeof parsed?.trainOverrides !== 'object' ||
      parsed.trainOverrides === null
    ) {
      return null;
    }
    const record: CachedFeedRecord = {
      cacheKey: parsed.cacheKey,
      provider: parsed.provider ?? null,
      syncedAtIso: parsed.syncedAtIso,
      expiresAtMs: parsed.expiresAtMs,
      trainOverrides: parsed.trainOverrides,
    };
    memoryFeedCache.set(cacheKey, record);
    return record;
  } catch {
    return null;
  }
}

function writeStoredCache(record: CachedFeedRecord, storage: StorageLike | null): void {
  memoryFeedCache.set(record.cacheKey, record);
  if (!storage) return;
  try {
    storage.setItem(`${STORAGE_KEY_PREFIX}${record.cacheKey}`, JSON.stringify(record));
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}

export function clearLiveFeedCache(
  cacheKey?: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (cacheKey) {
    memoryFeedCache.delete(cacheKey);
    try {
      storage?.removeItem?.(`${STORAGE_KEY_PREFIX}${cacheKey}`);
    } catch {
      // Ignore cleanup errors
    }
    return;
  }

  for (const key of Array.from(memoryFeedCache.keys())) {
    try {
      storage?.removeItem?.(`${STORAGE_KEY_PREFIX}${key}`);
    } catch {
      // Ignore cleanup errors
    }
  }
  memoryFeedCache.clear();
}

export function createSimulationFallbackResult(
  reason: LiveFeedFallbackReason,
  httpStatus?: number,
  attempts?: ProviderAttempt[],
  notFoundTrainNumber?: string
): LiveCorridorFeedResult {
  const cleanMiss = notFoundTrainNumber?.trim();
  return {
    source: 'SIMULATION',
    provider: null,
    syncedAtIso: null,
    cacheExpiresAtMs: null,
    fromCache: false,
    reason,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(cleanMiss
      ? {
          notFoundInLiveFeed: true,
          notFoundTrainNumbers: [cleanMiss],
        }
      : {}),
    ...(attempts ? { attempts } : {}),
    trainOverrides: {},
  };
}

/**
 * Reads cached feed data for any query scope (`corridor`, `train`, `station`, `route`)
 * with zero network calls.
 */
export function getCachedFeedForQuery(
  query: RailFeedQuery,
  nowMs: number = Date.now(),
  storage: StorageLike | null = getDefaultStorage()
): LiveCorridorFeedResult {
  const cacheKey = buildFeedCacheKey(query);
  const cached = readStoredCache(cacheKey, storage);
  if (!cached || nowMs >= cached.expiresAtMs) {
    return createSimulationFallbackResult('UNCACHED');
  }
  return {
    source: 'LIVE CACHE',
    provider: cached.provider,
    syncedAtIso: cached.syncedAtIso,
    cacheExpiresAtMs: cached.expiresAtMs,
    fromCache: true,
    trainOverrides: cached.trainOverrides,
  };
}

export function getCachedCorridorStatus(
  corridorId: string,
  nowMs: number = Date.now(),
  storage: StorageLike | null = getDefaultStorage()
): LiveCorridorFeedResult {
  return getCachedFeedForQuery({ scope: 'corridor', corridorId }, nowMs, storage);
}

function buildProxyRequestUrl(proxyEndpoint: string, query: RailFeedQuery): string {
  const params = new URLSearchParams();
  params.set('scope', query.scope);
  params.set('corridor', query.corridorId);
  if (query.trainNumber) params.set('train', query.trainNumber);
  if (query.stationCode) params.set('station', query.stationCode);
  if (query.fromCode) params.set('from', query.fromCode);
  if (query.toCode) params.set('to', query.toCode);
  return `${proxyEndpoint}?${params.toString()}`;
}

/**
 * Core cache-first + on-demand query pipeline:
 * 1. Returns valid 15-minute cached data immediately with zero network traffic.
 * 2. In browser proxy mode, calls `/api/rail-feed` so API keys remain strictly server-side.
 * 3. In direct chain / test mode (`providers` / `envOverride` / `apiKey`), walks Primary -> Secondary -> Tertiary.
 * 4. Always falls back cleanly to `'SIMULATION'` without throwing.
 */
async function syncFeedQuery(
  query: RailFeedQuery,
  options: SyncLiveQueryBaseOptions
): Promise<LiveCorridorFeedResult> {
  const {
    apiKey,
    envOverride,
    providers,
    proxyEndpoint = '/api/rail-feed',
    ttlMs = DEFAULT_LIVE_FEED_TTL_MS,
    timeoutMs,
    nowMs = Date.now(),
    forceRefresh = false,
    fetchImpl = typeof fetch === 'function' ? fetch : undefined,
    storage = getDefaultStorage(),
    isOnline =
      typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
        : true,
  } = options;

  const hasExplicitChain = Boolean(
    providers !== undefined || envOverride !== undefined || apiKey !== undefined
  );
  const resolvedProviders =
    providers ??
    (envOverride !== undefined
      ? buildProviderChainFromEnv(envOverride)
      : apiKey !== undefined && apiKey.trim().length > 0
        ? [{ id: 'RAILRADAR' as const, priority: 1 as const, apiKey: apiKey.trim(), baseUrl: 'https://api.railradar.in/v1' }]
        : []);

  const configured = hasExplicitChain
    ? resolvedProviders.length > 0
    : hasConfiguredLiveFeedProviders();

  if (!configured) {
    return createSimulationFallbackResult('NO_API_KEY');
  }

  const cacheKey = buildFeedCacheKey(query);
  if (!forceRefresh) {
    const cached = getCachedFeedForQuery(query, nowMs, storage);
    if (cached.source === 'LIVE CACHE') {
      return cached;
    }
  }

  if (!isOnline || !fetchImpl) {
    return createSimulationFallbackResult('OFFLINE');
  }

  const safeTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_LIVE_FEED_TTL_MS;
  const expiresAtMs = nowMs + safeTtlMs;
  const syncedAtIso = new Date(nowMs).toISOString();

  if (hasExplicitChain) {
    const resolution = await queryProvidersInOrder({
      providers: resolvedProviders,
      query,
      fetchImpl,
      timeoutMs,
    });
    if (!resolution.ok) {
      return createSimulationFallbackResult(
        resolution.reason ?? 'NETWORK_ERROR',
        resolution.httpStatus,
        resolution.attempts,
        resolution.notFoundInLiveFeed && query.scope === 'train' ? query.trainNumber : undefined
      );
    }

    writeStoredCache(
      {
        cacheKey,
        provider: resolution.provider,
        syncedAtIso,
        expiresAtMs,
        trainOverrides: resolution.trainOverrides,
      },
      storage
    );

    return {
      source: 'LIVE CACHE',
      provider: resolution.provider,
      syncedAtIso,
      cacheExpiresAtMs: expiresAtMs,
      fromCache: false,
      attempts: resolution.attempts,
      trainOverrides: resolution.trainOverrides,
    };
  }

  // Server-side Vite proxy path (keeps all API keys strictly out of browser bundles)
  try {
    const response = await fetchImpl(buildProxyRequestUrl(proxyEndpoint, query), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (response.status === 429) {
      return createSimulationFallbackResult('RATE_LIMITED', 429);
    }
    if (!response.ok) {
      return createSimulationFallbackResult('HTTP_ERROR', response.status);
    }

    const body = (await response.json()) as {
      source?: string;
      provider?: RailProviderId | null;
      reason?: LiveFeedFallbackReason;
      httpStatus?: number;
      notFoundInLiveFeed?: boolean;
      attempts?: ProviderAttempt[];
      trainOverrides?: Record<string, LiveTrainOverride>;
      trains?: unknown;
      data?: unknown;
    };

    if (body?.source === 'SIMULATION') {
      return createSimulationFallbackResult(
        body.reason ?? 'NETWORK_ERROR',
        body.httpStatus,
        body.attempts,
        body.notFoundInLiveFeed && query.scope === 'train' ? query.trainNumber : undefined
      );
    }

    const overrides =
      body?.trainOverrides && Object.keys(body.trainOverrides).length > 0
        ? body.trainOverrides
        : parseLiveFeedOverrides(body);

    if (!overrides || Object.keys(overrides).length === 0) {
      return createSimulationFallbackResult(
        'NO_MATCHING_DATA',
        response.status,
        body?.attempts,
        query.scope === 'train' ? query.trainNumber : undefined
      );
    }

    const activeProvider = body?.provider ?? null;
    writeStoredCache(
      {
        cacheKey,
        provider: activeProvider,
        syncedAtIso,
        expiresAtMs,
        trainOverrides: overrides,
      },
      storage
    );

    return {
      source: 'LIVE CACHE',
      provider: activeProvider,
      syncedAtIso,
      cacheExpiresAtMs: expiresAtMs,
      fromCache: false,
      attempts: body?.attempts,
      trainOverrides: overrides,
    };
  } catch {
    return createSimulationFallbackResult('NETWORK_ERROR');
  }
}

export function syncLiveCorridorStatus(
  options: SyncLiveCorridorOptions
): Promise<LiveCorridorFeedResult> {
  return syncFeedQuery({ scope: 'corridor', corridorId: options.corridorId }, options);
}

export function syncLiveSingleTrain(
  options: SyncLiveTrainOptions
): Promise<LiveCorridorFeedResult> {
  return syncFeedQuery(
    { scope: 'train', corridorId: options.corridorId, trainNumber: options.trainNumber },
    options
  );
}

export function syncLiveStationBoard(
  options: SyncLiveStationOptions
): Promise<LiveCorridorFeedResult> {
  return syncFeedQuery(
    { scope: 'station', corridorId: options.corridorId, stationCode: options.stationCode },
    options
  );
}

export function syncLiveRouteSearch(
  options: SyncLiveRouteOptions
): Promise<LiveCorridorFeedResult> {
  return syncFeedQuery(
    {
      scope: 'route',
      corridorId: options.corridorId,
      fromCode: options.fromCode,
      toCode: options.toCode,
    },
    options
  );
}
