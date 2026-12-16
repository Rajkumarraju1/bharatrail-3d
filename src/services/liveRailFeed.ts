import type { TelemetryStatus } from '../types/railway';

export const DEFAULT_LIVE_FEED_TTL_MS = 15 * 60 * 1000;
const STORAGE_KEY_PREFIX = 'bharatrail:liveFeed:';

export type CorridorFeedSource = 'SIMULATION' | 'LIVE CACHE';

export type LiveFeedFallbackReason =
  | 'NO_API_KEY'
  | 'OFFLINE'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_PAYLOAD'
  | 'UNCACHED';

export interface LiveTrainOverride {
  trainNumber: string;
  delayMins?: number;
  currentKm?: number;
  speedKmph?: number;
  status?: TelemetryStatus;
  reportedAtIso?: string;
}

export interface LiveCorridorFeedResult {
  source: CorridorFeedSource;
  syncedAtIso: string | null;
  cacheExpiresAtMs: number | null;
  fromCache: boolean;
  reason?: LiveFeedFallbackReason;
  httpStatus?: number;
  trainOverrides: Record<string, LiveTrainOverride>;
}

interface CachedFeedRecord {
  corridorId: string;
  syncedAtIso: string;
  expiresAtMs: number;
  trainOverrides: Record<string, LiveTrainOverride>;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface SyncLiveCorridorOptions {
  corridorId: string;
  apiKey?: string;
  envOverride?: Record<string, string | undefined>;
  endpointUrl?: string;
  ttlMs?: number;
  nowMs?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  storage?: StorageLike | null;
  isOnline?: boolean;
}

const memoryFeedCache = new Map<string, CachedFeedRecord>();

function readImportMetaEnv(): Record<string, string | undefined> | undefined {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    return meta?.env;
  } catch {
    return undefined;
  }
}

export function getConfiguredRailApiConfig(
  explicitKey?: string,
  envOverride?: Record<string, string | undefined>
): { provider: 'RAILRADAR' | 'RAILCORE'; apiKey: string; endpointOverride?: string } | null {
  const env = envOverride ?? readImportMetaEnv();

  if (explicitKey !== undefined) {
    const trimmed = explicitKey.trim();
    if (!trimmed) return null;
    return {
      provider: env?.VITE_RAILCORE_API_KEY ? 'RAILCORE' : 'RAILRADAR',
      apiKey: trimmed,
      endpointOverride: env?.VITE_RAIL_LIVE_ENDPOINT?.trim() || undefined,
    };
  }

  const radarKey = env?.VITE_RAILRADAR_API_KEY?.trim();
  if (radarKey) {
    return {
      provider: 'RAILRADAR',
      apiKey: radarKey,
      endpointOverride: env?.VITE_RAIL_LIVE_ENDPOINT?.trim() || undefined,
    };
  }

  const coreKey = env?.VITE_RAILCORE_API_KEY?.trim();
  if (coreKey) {
    return {
      provider: 'RAILCORE',
      apiKey: coreKey,
      endpointOverride: env?.VITE_RAIL_LIVE_ENDPOINT?.trim() || undefined,
    };
  }

  return null;
}

export function getConfiguredRailApiKey(
  explicitKey?: string,
  envOverride?: Record<string, string | undefined>
): string | null {
  return getConfiguredRailApiConfig(explicitKey, envOverride)?.apiKey ?? null;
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

function readStoredCache(
  corridorId: string,
  storage: StorageLike | null
): CachedFeedRecord | null {
  const mem = memoryFeedCache.get(corridorId);
  if (mem) return mem;
  if (!storage) return null;

  try {
    const raw = storage.getItem(`${STORAGE_KEY_PREFIX}${corridorId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedFeedRecord>;
    if (
      typeof parsed?.corridorId !== 'string' ||
      typeof parsed?.syncedAtIso !== 'string' ||
      typeof parsed?.expiresAtMs !== 'number' ||
      typeof parsed?.trainOverrides !== 'object' ||
      parsed.trainOverrides === null
    ) {
      return null;
    }
    const record: CachedFeedRecord = {
      corridorId: parsed.corridorId,
      syncedAtIso: parsed.syncedAtIso,
      expiresAtMs: parsed.expiresAtMs,
      trainOverrides: parsed.trainOverrides,
    };
    memoryFeedCache.set(corridorId, record);
    return record;
  } catch {
    return null;
  }
}

function writeStoredCache(record: CachedFeedRecord, storage: StorageLike | null): void {
  memoryFeedCache.set(record.corridorId, record);
  if (!storage) return;
  try {
    storage.setItem(`${STORAGE_KEY_PREFIX}${record.corridorId}`, JSON.stringify(record));
  } catch {
    // Quota or private-browsing storage failures fall back quietly to memory cache
  }
}

export function clearLiveFeedCache(
  corridorId?: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (corridorId) {
    memoryFeedCache.delete(corridorId);
    try {
      storage?.removeItem?.(`${STORAGE_KEY_PREFIX}${corridorId}`);
    } catch {
      // Ignore storage cleanup error
    }
    return;
  }

  for (const key of Array.from(memoryFeedCache.keys())) {
    try {
      storage?.removeItem?.(`${STORAGE_KEY_PREFIX}${key}`);
    } catch {
      // Ignore storage cleanup error
    }
  }
  memoryFeedCache.clear();
}

export function createSimulationFallbackResult(
  reason: LiveFeedFallbackReason,
  httpStatus?: number
): LiveCorridorFeedResult {
  return {
    source: 'SIMULATION',
    syncedAtIso: null,
    cacheExpiresAtMs: null,
    fromCache: false,
    reason,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    trainOverrides: {},
  };
}

/**
 * Reads cached corridor feed status without triggering any network request.
 */
export function getCachedCorridorStatus(
  corridorId: string,
  nowMs: number = Date.now(),
  storage: StorageLike | null = getDefaultStorage()
): LiveCorridorFeedResult {
  const cached = readStoredCache(corridorId, storage);
  if (!cached || nowMs >= cached.expiresAtMs) {
    return createSimulationFallbackResult('UNCACHED');
  }
  return {
    source: 'LIVE CACHE',
    syncedAtIso: cached.syncedAtIso,
    cacheExpiresAtMs: cached.expiresAtMs,
    fromCache: true,
    trainOverrides: cached.trainOverrides,
  };
}

function parseLiveFeedOverrides(payload: unknown): Record<string, LiveTrainOverride> | null {
  if (!payload || typeof payload !== 'object') return null;

  const obj = payload as Record<string, unknown>;
  const rawList = Array.isArray(obj.trains)
    ? obj.trains
    : Array.isArray(obj.data)
      ? obj.data
      : Array.isArray(payload)
        ? payload
        : null;

  if (!rawList) return null;

  const overrides: Record<string, LiveTrainOverride> = {};
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const trainNumberRaw = entry.trainNumber ?? entry.train_no ?? entry.number;
    if (typeof trainNumberRaw !== 'string' && typeof trainNumberRaw !== 'number') continue;
    const trainNumber = String(trainNumberRaw).trim();
    if (!trainNumber) continue;

    const delayRaw = entry.delayMins ?? entry.delay_minutes ?? entry.delay;
    const delayMins =
      typeof delayRaw === 'number' && Number.isFinite(delayRaw)
        ? Math.max(0, Math.round(delayRaw))
        : undefined;

    const kmRaw = entry.currentKm ?? entry.distanceKm;
    const currentKm =
      typeof kmRaw === 'number' && Number.isFinite(kmRaw) ? Math.max(0, kmRaw) : undefined;

    const speedRaw = entry.speedKmph ?? entry.speed;
    const speedKmph =
      typeof speedRaw === 'number' && Number.isFinite(speedRaw)
        ? Math.max(0, speedRaw)
        : undefined;

    const status =
      entry.status === 'RUNNING' || entry.status === 'HALTED' || entry.status === 'SIGNAL_ESTIMATED'
        ? entry.status
        : undefined;

    overrides[trainNumber] = {
      trainNumber,
      ...(delayMins !== undefined ? { delayMins } : {}),
      ...(currentKm !== undefined ? { currentKm } : {}),
      ...(speedKmph !== undefined ? { speedKmph } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(typeof entry.reportedAtIso === 'string' ? { reportedAtIso: entry.reportedAtIso } : {}),
    };
  }

  return overrides;
}

function resolveDefaultFeedEndpoint(
  provider: 'RAILRADAR' | 'RAILCORE',
  corridorId: string,
  overrideUrl?: string
): string {
  if (overrideUrl) {
    return `${overrideUrl}${overrideUrl.includes('?') ? '&' : '?'}corridor=${encodeURIComponent(corridorId)}`;
  }
  const base =
    provider === 'RAILCORE'
      ? 'https://api.railcore.in/v1/corridors'
      : 'https://api.railradar.in/v1/corridors';
  return `${base}/${encodeURIComponent(corridorId)}/live`;
}

/**
 * Quota-safe on-demand corridor live feed sync:
 * - Returns cached LIVE CACHE within TTL (default 15 minutes) without consuming API quota.
 * - Performs at most one manual fetch on explicit invocation (no polling intervals or retries).
 * - Falls back cleanly to SIMULATION without throwing if unconfigured, offline, rate-limited (429),
 *   or experiencing HTTP/network errors.
 */
export async function syncLiveCorridorStatus(
  options: SyncLiveCorridorOptions
): Promise<LiveCorridorFeedResult> {
  const {
    corridorId,
    apiKey,
    envOverride,
    endpointUrl,
    ttlMs = DEFAULT_LIVE_FEED_TTL_MS,
    nowMs = Date.now(),
    forceRefresh = false,
    fetchImpl = typeof fetch === 'function' ? fetch : undefined,
    storage = getDefaultStorage(),
    isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true,
  } = options;

  const config = getConfiguredRailApiConfig(apiKey, envOverride);
  if (!config) {
    return createSimulationFallbackResult('NO_API_KEY');
  }

  if (!forceRefresh) {
    const cached = getCachedCorridorStatus(corridorId, nowMs, storage);
    if (cached.source === 'LIVE CACHE') {
      return cached;
    }
  }

  if (!isOnline || !fetchImpl) {
    return createSimulationFallbackResult('OFFLINE');
  }

  const targetUrl = resolveDefaultFeedEndpoint(
    config.provider,
    corridorId,
    endpointUrl ?? config.endpointOverride
  );

  try {
    const response = await fetchImpl(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-api-key': config.apiKey,
      },
    });

    if (response.status === 429) {
      return createSimulationFallbackResult('RATE_LIMITED', 429);
    }

    if (!response.ok) {
      return createSimulationFallbackResult('HTTP_ERROR', response.status);
    }

    const json = (await response.json()) as unknown;
    const overrides = parseLiveFeedOverrides(json);
    if (!overrides) {
      return createSimulationFallbackResult('INVALID_PAYLOAD', response.status);
    }

    const syncedAtIso = new Date(nowMs).toISOString();
    const safeTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_LIVE_FEED_TTL_MS;
    const expiresAtMs = nowMs + safeTtlMs;

    writeStoredCache(
      {
        corridorId,
        syncedAtIso,
        expiresAtMs,
        trainOverrides: overrides,
      },
      storage
    );

    return {
      source: 'LIVE CACHE',
      syncedAtIso,
      cacheExpiresAtMs: expiresAtMs,
      fromCache: false,
      trainOverrides: overrides,
    };
  } catch {
    return createSimulationFallbackResult('NETWORK_ERROR');
  }
}
