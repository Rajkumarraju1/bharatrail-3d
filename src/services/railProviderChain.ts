import type { LiveNormalizedStop } from '../data/liveRailwayApi';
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
  currentStationCode?: string;
  currentStationName?: string;
  nextStationCode?: string;
  platform?: string;
  statusText?: string;
  stops?: readonly LiveNormalizedStop[];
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

function normalizeRouteClock(val: unknown): string | null | undefined {
  if (val === undefined) return undefined;
  if (val === null) return null;
  const s = String(val).trim();
  if (!s || s === '--' || s === '--:--' || s.toUpperCase() === 'NONE') return null;
  const hhmmMatch = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (hhmmMatch) {
    return `${String(Number.parseInt(hhmmMatch[1]!, 10)).padStart(2, '0')}:${hhmmMatch[2]}`;
  }
  const isoMatch = /T(\d{2}):(\d{2})(?::\d{2})?/.exec(s);
  if (isoMatch) {
    return `${isoMatch[1]}:${isoMatch[2]}`;
  }
  return undefined;
}

function parseRouteStops(rawRoute: unknown): LiveNormalizedStop[] {
  if (!Array.isArray(rawRoute)) return [];
  const stops: LiveNormalizedStop[] = [];
  for (const raw of rawRoute) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (row.isHalt === false) continue;
    const code = String(row.stationCode ?? row.station_code ?? row.code ?? '')
      .trim()
      .toUpperCase();
    if (!code) continue;

    const scheduledArr = normalizeRouteClock(row.scheduledArr ?? row.scheduledArrival ?? row.sta ?? row.arr);
    const scheduledDep = normalizeRouteClock(row.scheduledDep ?? row.scheduledDeparture ?? row.std ?? row.dep);
    const actualArr = normalizeRouteClock(row.actualArr ?? row.actualArrival ?? row.eta);
    const actualDep = normalizeRouteClock(row.actualDep ?? row.actualDeparture ?? row.etd);
    const rawDelay = row.delayMinutes ?? row.delayDeparture ?? row.delayArrival ?? row.delay;
    const delayMinutes =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay) ? Math.round(rawDelay) : undefined;
    const platformRaw = row.platform ?? row.platform_number ?? row.expected_platform;
    const platform =
      platformRaw !== undefined && platformRaw !== null && String(platformRaw).trim()
        ? String(platformRaw).trim()
        : undefined;
    const distRaw = row.distanceKm ?? row.distance;
    const distanceKm =
      typeof distRaw === 'number' && Number.isFinite(distRaw) ? distRaw : undefined;
    const dayRaw = row.dayOffset ?? row.departureDay ?? row.arrivalDay;
    const dayOffset =
      typeof dayRaw === 'number' && Number.isFinite(dayRaw)
        ? Math.max(0, Math.round(dayRaw) - (row.dayOffset !== undefined ? 0 : 1))
        : undefined;

    stops.push({
      stationCode: code,
      ...(typeof (row.stationName ?? row.station_name) === 'string'
        ? { stationName: String(row.stationName ?? row.station_name).trim() }
        : {}),
      ...(scheduledArr !== undefined ? { scheduledArr } : {}),
      ...(scheduledDep !== undefined ? { scheduledDep } : {}),
      ...(actualArr !== undefined ? { actualArr } : {}),
      ...(actualDep !== undefined ? { actualDep } : {}),
      ...(delayMinutes !== undefined ? { delayMinutes } : {}),
      ...(platform ? { platform } : {}),
      ...(distanceKm !== undefined ? { distanceKm } : {}),
      ...(dayOffset !== undefined ? { dayOffset } : {}),
    });
  }
  return stops;
}

export function parseLiveFeedOverrides(payload: unknown): Record<string, LiveTrainOverride> | null {
  if (!payload || typeof payload !== 'object') return null;

  const obj = payload as Record<string, unknown>;
  if (obj.success === false || obj.status === false) return null;

  let rawList: unknown[] | null = null;

  if (Array.isArray(obj.trains)) {
    rawList = obj.trains;
  } else if (Array.isArray(obj.data)) {
    rawList = obj.data;
  } else if (Array.isArray(payload)) {
    rawList = payload;
  } else if (obj.data && typeof obj.data === 'object') {
    const dataObj = obj.data as Record<string, unknown>;
    if (Array.isArray(dataObj.trains)) {
      rawList = dataObj.trains;
    } else if (
      dataObj.trainNumber !== undefined ||
      dataObj.train_no !== undefined ||
      dataObj.number !== undefined ||
      (dataObj.train && typeof dataObj.train === 'object')
    ) {
      rawList = [dataObj];
    } else {
      const mapEntries = Object.entries(dataObj).filter(
        ([, val]) => val && typeof val === 'object' && !Array.isArray(val)
      );
      if (mapEntries.length > 0) {
        rawList = mapEntries.map(([k, val]) => ({
          trainNumber: k,
          ...(val as Record<string, unknown>),
        }));
      }
    }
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
    const nestedTrain =
      entry.train && typeof entry.train === 'object'
        ? (entry.train as Record<string, unknown>)
        : null;
    const currentLoc =
      entry.currentLocation && typeof entry.currentLocation === 'object'
        ? (entry.currentLocation as Record<string, unknown>)
        : null;
    const prevHalt =
      entry.previousHalt && typeof entry.previousHalt === 'object'
        ? (entry.previousHalt as Record<string, unknown>)
        : null;
    const nextHalt =
      entry.nextHalt && typeof entry.nextHalt === 'object'
        ? (entry.nextHalt as Record<string, unknown>)
        : null;

    const trainNumberRaw =
      entry.trainNumber ?? entry.train_no ?? entry.number ?? nestedTrain?.number;
    if (typeof trainNumberRaw !== 'string' && typeof trainNumberRaw !== 'number') continue;
    const trainNumber = String(trainNumberRaw).trim();
    if (!trainNumber) continue;

    const delayRaw =
      entry.delayMinutes ??
      entry.delayMins ??
      entry.delay_minutes ??
      entry.delay ??
      currentLoc?.delayMinutes;
    const delayMins =
      typeof delayRaw === 'number' && Number.isFinite(delayRaw)
        ? Math.max(0, Math.round(delayRaw))
        : undefined;

    const kmRaw =
      entry.currentKm ??
      entry.distanceKm ??
      entry.distanceFromOriginKm ??
      currentLoc?.distanceFromOriginKm;
    const currentKm =
      typeof kmRaw === 'number' && Number.isFinite(kmRaw) ? Math.max(0, kmRaw) : undefined;

    const speedRaw = entry.speedKmph ?? entry.speed ?? currentLoc?.speedKmh;
    const speedKmph =
      typeof speedRaw === 'number' && Number.isFinite(speedRaw)
        ? Math.max(0, speedRaw)
        : undefined;

    const rawLocStatus = typeof currentLoc?.status === 'string' ? currentLoc.status.toLowerCase() : '';
    const rawEntryStatus = typeof entry.status === 'string' ? entry.status.toUpperCase() : '';
    const status =
      rawLocStatus === 'at-station' || rawEntryStatus === 'HALTED'
        ? 'HALTED'
        : rawEntryStatus === 'RUNNING'
          ? 'RUNNING'
          : rawEntryStatus === 'SIGNAL_ESTIMATED'
            ? 'SIGNAL_ESTIMATED'
            : undefined;

    const currentStationCodeRaw =
      entry.currentStationCode ??
      entry.current_station_code ??
      entry.curStnCode ??
      currentLoc?.stationCode ??
      prevHalt?.stationCode;
    const currentStationCode =
      typeof currentStationCodeRaw === 'string' && currentStationCodeRaw.trim()
        ? currentStationCodeRaw.trim().toUpperCase()
        : undefined;

    const currentStationNameRaw =
      entry.currentStationName ??
      entry.current_station_name ??
      entry.current_station ??
      currentLoc?.stationName ??
      prevHalt?.stationName;
    const currentStationName =
      typeof currentStationNameRaw === 'string' && currentStationNameRaw.trim()
        ? currentStationNameRaw.trim()
        : undefined;

    const nextStationCodeRaw =
      entry.nextStationCode ??
      entry.next_station_code ??
      entry.upcomingStationCode ??
      nextHalt?.stationCode;
    const nextStationCode =
      typeof nextStationCodeRaw === 'string' && nextStationCodeRaw.trim()
        ? nextStationCodeRaw.trim().toUpperCase()
        : undefined;

    let routePlatform: unknown;
    if (Array.isArray(entry.route) && currentStationCode) {
      const matchedRouteStop = entry.route.find(
        (rs) =>
          rs &&
          typeof rs === 'object' &&
          String((rs as Record<string, unknown>).stationCode ?? '')
            .trim()
            .toUpperCase() === currentStationCode
      ) as Record<string, unknown> | undefined;
      routePlatform = matchedRouteStop?.platform;
    }
    const platformRaw =
      entry.platform ?? entry.platform_number ?? entry.expected_platform ?? routePlatform;
    const platform =
      platformRaw !== undefined && platformRaw !== null && String(platformRaw).trim()
        ? String(platformRaw).trim()
        : undefined;

    const statusTextRaw = entry.statusText ?? entry.status_message ?? entry.message;
    const statusText =
      typeof statusTextRaw === 'string' && statusTextRaw.trim()
        ? statusTextRaw.trim()
        : currentStationCode && currentLoc?.status
          ? `${currentStationCode} (${String(currentLoc.status)})`
          : undefined;

    const reportedAtRaw = entry.reportedAtIso ?? entry.lastUpdatedAt ?? entry.fetchedAtIso;
    const reportedAtIso =
      typeof reportedAtRaw === 'string' && reportedAtRaw.trim()
        ? reportedAtRaw.trim()
        : undefined;

    const parsedStops = parseRouteStops(entry.route ?? entry.stops);

    overrides[trainNumber] = {
      trainNumber,
      ...(delayMins !== undefined ? { delayMins } : {}),
      ...(currentKm !== undefined ? { currentKm } : {}),
      ...(speedKmph !== undefined ? { speedKmph } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(reportedAtIso ? { reportedAtIso } : {}),
      ...(currentStationCode ? { currentStationCode } : {}),
      ...(currentStationName ? { currentStationName } : {}),
      ...(nextStationCode ? { nextStationCode } : {}),
      ...(platform ? { platform } : {}),
      ...(statusText ? { statusText } : {}),
      ...(parsedStops.length > 0 ? { stops: parsedStops } : {}),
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
    const clean = query.trainNumber.trim();
    if (overrides[clean]) return true;
    const stripped = clean.replace(/^0+/, '');
    return keys.some((k) => k.trim().replace(/^0+/, '') === stripped);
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
