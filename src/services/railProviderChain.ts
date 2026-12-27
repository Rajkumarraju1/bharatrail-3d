import type { TelemetryStatus } from '../types/railway';

export type RailProviderId = 'RAILRADAR' | 'RAILCORE' | 'RAILKIT';

export type FeedQueryScope = 'corridor' | 'train' | 'station' | 'route';

export interface RailFeedQuery {
  scope: FeedQueryScope;
  corridorId: string;
  trainNumber?: string;
  stationCode?: string;
  fromCode?: string;
  toCode?: string;
}

export interface LiveTrainOverride {
  trainNumber: string;
  delayMins?: number;
  currentKm?: number;
  speedKmph?: number;
  status?: TelemetryStatus;
  reportedAtIso?: string;
}

export interface ProviderChainEntry {
  id: RailProviderId;
  priority: 1 | 2 | 3;
  apiKey: string;
  baseUrl: string;
}

export type ProviderFailureReason =
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_PAYLOAD'
  | 'NO_MATCHING_DATA'
  | 'OFFLINE';

export interface ProviderAttempt {
  provider: RailProviderId;
  ok: boolean;
  reason?: ProviderFailureReason;
  httpStatus?: number;
}

export interface ProviderChainResolution {
  ok: boolean;
  provider: RailProviderId | null;
  trainOverrides: Record<string, LiveTrainOverride>;
  reason?: ProviderFailureReason | 'NO_API_KEY';
  httpStatus?: number;
  attempts: ProviderAttempt[];
}

export const DEFAULT_PROVIDER_TIMEOUT_MS = 4500;

const PROVIDER_ORDER: readonly {
  id: RailProviderId;
  priority: 1 | 2 | 3;
  envKeys: readonly string[];
  urlEnvKey: string;
  defaultBaseUrl: string;
}[] = [
  {
    id: 'RAILRADAR',
    priority: 1,
    envKeys: ['RAILRADAR_API_KEY', 'VITE_RAILRADAR_API_KEY'],
    urlEnvKey: 'RAILRADAR_API_URL',
    defaultBaseUrl: 'https://api.railradar.in/v1',
  },
  {
    id: 'RAILCORE',
    priority: 2,
    envKeys: ['RAILCORE_API_KEY', 'VITE_RAILCORE_API_KEY'],
    urlEnvKey: 'RAILCORE_API_URL',
    defaultBaseUrl: 'https://api.railcore.in/v1',
  },
  {
    id: 'RAILKIT',
    priority: 3,
    envKeys: ['RAILKIT_API_KEY', 'VITE_RAILKIT_API_KEY'],
    urlEnvKey: 'RAILKIT_API_URL',
    defaultBaseUrl: 'https://api.railkit.in/v1',
  },
];

/**
 * Builds the ordered Primary -> Secondary -> Tertiary provider list from server env vars
 * without ever exposing API keys in client bundle globals.
 */
export function buildProviderChainFromEnv(
  env: Record<string, string | undefined>
): ProviderChainEntry[] {
  const chain: ProviderChainEntry[] = [];

  for (const spec of PROVIDER_ORDER) {
    let resolvedKey = '';
    for (const envKey of spec.envKeys) {
      const val = env[envKey]?.trim();
      if (val) {
        resolvedKey = val;
        break;
      }
    }
    if (!resolvedKey) continue;

    const customBase = env[spec.urlEnvKey]?.trim()?.replace(/\/+$/, '');
    chain.push({
      id: spec.id,
      priority: spec.priority,
      apiKey: resolvedKey,
      baseUrl: customBase || spec.defaultBaseUrl,
    });
  }

  return chain;
}

export function buildProviderUrl(entry: ProviderChainEntry, query: RailFeedQuery): string {
  const base = entry.baseUrl.replace(/\/+$/, '');
  const corridorParam = `corridor=${encodeURIComponent(query.corridorId)}`;

  if (query.scope === 'train' && query.trainNumber) {
    return `${base}/trains/${encodeURIComponent(query.trainNumber)}/live?${corridorParam}`;
  }
  if (query.scope === 'station' && query.stationCode) {
    return `${base}/stations/${encodeURIComponent(query.stationCode)}/board?${corridorParam}`;
  }
  if (query.scope === 'route' && query.fromCode && query.toCode) {
    return `${base}/routes/live?${corridorParam}&from=${encodeURIComponent(query.fromCode)}&to=${encodeURIComponent(query.toCode)}`;
  }
  return `${base}/corridors/${encodeURIComponent(query.corridorId)}/live`;
}

export function parseLiveFeedOverrides(payload: unknown): Record<string, LiveTrainOverride> | null {
  if (!payload || typeof payload !== 'object') return null;

  const obj = payload as Record<string, unknown>;
  let rawList: unknown[] | null = null;

  if (Array.isArray(obj.trains)) {
    rawList = obj.trains;
  } else if (Array.isArray(obj.data)) {
    rawList = obj.data;
  } else if (Array.isArray(payload)) {
    rawList = payload;
  } else if (
    obj.trainNumber !== undefined ||
    obj.train_no !== undefined ||
    obj.number !== undefined
  ) {
    rawList = [obj];
  } else if (obj.train && typeof obj.train === 'object') {
    rawList = [obj.train];
  }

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
      entry.status === 'RUNNING' ||
      entry.status === 'HALTED' ||
      entry.status === 'SIGNAL_ESTIMATED'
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

function matchesQueryScope(
  overrides: Record<string, LiveTrainOverride>,
  query: RailFeedQuery
): boolean {
  const keys = Object.keys(overrides);
  if (keys.length === 0) return false;
  if (query.scope === 'train' && query.trainNumber) {
    return Boolean(overrides[query.trainNumber.trim()]);
  }
  return true;
}

/**
 * Executes an ordered on-demand fallback walk across configured providers:
 * Primary -> Secondary -> Tertiary.
 * Moves immediately to the next provider on network failure, timeout, HTTP 429, HTTP error,
 * invalid payload, or empty/non-matching data, stopping as soon as one provider succeeds.
 */
export async function queryProvidersInOrder(options: {
  providers: ProviderChainEntry[];
  query: RailFeedQuery;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ProviderChainResolution> {
  const {
    providers,
    query,
    fetchImpl = typeof fetch === 'function' ? fetch : undefined,
    timeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS,
  } = options;

  if (providers.length === 0) {
    return {
      ok: false,
      provider: null,
      trainOverrides: {},
      reason: 'NO_API_KEY',
      attempts: [],
    };
  }

  if (!fetchImpl) {
    return {
      ok: false,
      provider: null,
      trainOverrides: {},
      reason: 'OFFLINE',
      attempts: [],
    };
  }

  const attempts: ProviderAttempt[] = [];
  let lastReason: ProviderFailureReason = 'NETWORK_ERROR';
  let lastStatus: number | undefined;

  for (const entry of providers) {
    const url = buildProviderUrl(entry, query);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer =
      controller && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;

    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-api-key': entry.apiKey,
        },
        ...(controller ? { signal: controller.signal } : {}),
      });

      if (response.status === 429) {
        lastReason = 'RATE_LIMITED';
        lastStatus = 429;
        attempts.push({ provider: entry.id, ok: false, reason: 'RATE_LIMITED', httpStatus: 429 });
        continue;
      }

      if (!response.ok) {
        lastReason = 'HTTP_ERROR';
        lastStatus = response.status;
        attempts.push({
          provider: entry.id,
          ok: false,
          reason: 'HTTP_ERROR',
          httpStatus: response.status,
        });
        continue;
      }

      const json = (await response.json()) as unknown;
      const overrides = parseLiveFeedOverrides(json);
      if (!overrides) {
        lastReason = 'INVALID_PAYLOAD';
        lastStatus = response.status;
        attempts.push({
          provider: entry.id,
          ok: false,
          reason: 'INVALID_PAYLOAD',
          httpStatus: response.status,
        });
        continue;
      }

      if (!matchesQueryScope(overrides, query)) {
        lastReason = 'NO_MATCHING_DATA';
        lastStatus = response.status;
        attempts.push({
          provider: entry.id,
          ok: false,
          reason: 'NO_MATCHING_DATA',
          httpStatus: response.status,
        });
        continue;
      }

      attempts.push({ provider: entry.id, ok: true, httpStatus: response.status });
      return {
        ok: true,
        provider: entry.id,
        trainOverrides: overrides,
        attempts,
      };
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
      lastReason = isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR';
      attempts.push({ provider: entry.id, ok: false, reason: lastReason });
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  return {
    ok: false,
    provider: null,
    trainOverrides: {},
    reason: lastReason,
    ...(lastStatus !== undefined ? { httpStatus: lastStatus } : {}),
    attempts,
  };
}
