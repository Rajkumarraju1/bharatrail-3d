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
  trainName?: string;
  trainType?: string;
  sourceCode?: string;
  sourceName?: string;
  destinationCode?: string;
  destinationName?: string;
  runningDays?: readonly number[];
  totalDistanceKm?: number;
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
  startDateIso?: string;
  notStarted?: boolean;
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
  /** True when both `/trains/{num}/live` and `/trains/{num}` returned 404 / NO_MATCHING_DATA */
  notFoundInLiveFeed?: boolean;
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

/**
 * Builds the static-schedule fallback URL (`/trains/{trainNumber}`) used ONLY when
 * `/trains/{trainNumber}/live` returns 404 or empty data on a provider.
 */
export function buildProviderTrainScheduleUrl(
  entry: ProviderChainEntry,
  trainNumber: string
): string {
  const base = entry.baseUrl.replace(/\/+$/, '');
  return `${base}/trains/${encodeURIComponent(trainNumber.trim())}`;
}

const MONTH_NAME_TO_INDEX: Readonly<Record<string, number>> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

function normalizeUpstreamDateIso(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const s = val.trim();
  if (!s) return undefined;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (dmyMatch) {
    const dd = Number.parseInt(dmyMatch[1]!, 10);
    const mm = Number.parseInt(dmyMatch[2]!, 10);
    const yyyy = Number.parseInt(dmyMatch[3]!, 10);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  const namedMatch = /^(\d{1,2})\s+([A-Za-z]{3,9})(?:\s+(\d{4}))?$/.exec(s);
  if (namedMatch) {
    const dd = Number.parseInt(namedMatch[1]!, 10);
    const mm = MONTH_NAME_TO_INDEX[namedMatch[2]!.slice(0, 3).toUpperCase()];
    const yyyy = namedMatch[3] ? Number.parseInt(namedMatch[3], 10) : null;
    if (mm && dd >= 1 && dd <= 31 && yyyy) {
      return `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  return undefined;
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

const WEEKDAY_NAME_TO_NUM: Readonly<Record<string, number>> = {
  SUN: 0,
  SUNDAY: 0,
  MON: 1,
  MONDAY: 1,
  TUE: 2,
  TUES: 2,
  TUESDAY: 2,
  WED: 3,
  WEDNESDAY: 3,
  THU: 4,
  THUR: 4,
  THURS: 4,
  THURSDAY: 4,
  FRI: 5,
  FRIDAY: 5,
  SAT: 6,
  SATURDAY: 6,
};

function parseUpstreamRunningDays(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  const days = new Set<number>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 6) {
        days.add(item);
      } else if (typeof item === 'string') {
        const mapped = WEEKDAY_NAME_TO_NUM[item.trim().toUpperCase()];
        if (mapped !== undefined) days.add(mapped);
      }
    }
  } else if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!v) continue;
      const mapped = WEEKDAY_NAME_TO_NUM[k.trim().toUpperCase()];
      if (mapped !== undefined) days.add(mapped);
    }
  }
  return days.size > 0 ? Array.from(days).sort((a, b) => a - b) : undefined;
}

function parseRouteStops(rawRoute: unknown): LiveNormalizedStop[] {
  if (!Array.isArray(rawRoute)) return [];
  const stops: LiveNormalizedStop[] = [];
  for (const raw of rawRoute) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (row.isHalt === false) continue;
    const stObj =
      row.station && typeof row.station === 'object'
        ? (row.station as Record<string, unknown>)
        : null;
    const code = String(row.stationCode ?? row.station_code ?? row.code ?? stObj?.code ?? '')
      .trim()
      .toUpperCase();
    if (!code) continue;

    const scheduledArr = normalizeRouteClock(
      row.scheduledArr ?? row.scheduledArrival ?? row.sta ?? row.arrival ?? row.arr
    );
    const scheduledDep = normalizeRouteClock(
      row.scheduledDep ?? row.scheduledDeparture ?? row.std ?? row.departure ?? row.dep
    );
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
    // Prefer arrivalDay over departureDay so midnight-straddling stops (23:50 Day 1 / 00:10 Day 2)
    // keep stopDayOffset = 0 instead of shifting arrival ahead by 24h.
    const dayRaw = row.dayOffset ?? row.arrivalDay ?? row.departureDay;
    const dayOffset =
      typeof dayRaw === 'number' && Number.isFinite(dayRaw)
        ? Math.max(0, Math.round(dayRaw) - (row.dayOffset !== undefined ? 0 : 1))
        : undefined;
    const stationNameRaw = row.stationName ?? row.station_name ?? stObj?.name;
    const latRaw = row.lat ?? stObj?.lat;
    const lngRaw = row.lng ?? stObj?.lng;
    const lat = typeof latRaw === 'number' && Number.isFinite(latRaw) ? latRaw : undefined;
    const lng = typeof lngRaw === 'number' && Number.isFinite(lngRaw) ? lngRaw : undefined;

    stops.push({
      stationCode: code,
      ...(typeof stationNameRaw === 'string' && stationNameRaw.trim()
        ? { stationName: stationNameRaw.trim() }
        : {}),
      ...(scheduledArr !== undefined ? { scheduledArr } : {}),
      ...(scheduledDep !== undefined ? { scheduledDep } : {}),
      ...(actualArr !== undefined ? { actualArr } : {}),
      ...(actualDep !== undefined ? { actualDep } : {}),
      ...(delayMinutes !== undefined ? { delayMinutes } : {}),
      ...(platform ? { platform } : {}),
      ...(distanceKm !== undefined ? { distanceKm } : {}),
      ...(dayOffset !== undefined ? { dayOffset } : {}),
      ...(lat !== undefined && lng !== undefined ? { lat, lng } : {}),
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

    const rawLocStatus = typeof currentLoc?.status === 'string' ? currentLoc.status.toLowerCase().trim() : '';
    const rawEntryStatus = typeof entry.status === 'string' ? entry.status.toUpperCase().trim() : '';
    const statusTextRaw = entry.statusText ?? entry.status_message ?? entry.message;
    const statusText =
      typeof statusTextRaw === 'string' && statusTextRaw.trim()
        ? statusTextRaw.trim()
        : currentLoc?.stationCode && currentLoc?.status
          ? `${String(currentLoc.stationCode).trim().toUpperCase()} (${String(currentLoc.status)})`
          : undefined;

    const notStarted = Boolean(
      entry.notStarted === true ||
        entry.hasStarted === false ||
        rawLocStatus === 'not-started' ||
        rawLocStatus === 'not_started' ||
        rawLocStatus === 'not started' ||
        rawLocStatus === 'yet-to-start' ||
        rawLocStatus === 'yet_to_start' ||
        rawLocStatus === 'yet to start' ||
        rawEntryStatus === 'NOT_STARTED' ||
        rawEntryStatus === 'YET_TO_START' ||
        (statusText && /\b(?:not\s+started|yet\s+to\s+start|has\s+not\s+started)\b/i.test(statusText))
    );

    const status =
      notStarted || rawLocStatus === 'at-station' || rawEntryStatus === 'HALTED'
        ? 'HALTED'
        : rawEntryStatus === 'RUNNING'
          ? 'RUNNING'
          : rawEntryStatus === 'SIGNAL_ESTIMATED'
            ? 'SIGNAL_ESTIMATED'
            : undefined;

    const startDateIso = normalizeUpstreamDateIso(
      entry.startDate ??
        entry.start_date ??
        entry.runDate ??
        entry.run_date ??
        entry.journeyDate ??
        entry.journey_date ??
        entry.departureDate ??
        entry.departure_date ??
        currentLoc?.startDate ??
        currentLoc?.runDate
    );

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

    const reportedAtRaw = entry.reportedAtIso ?? entry.lastUpdatedAt ?? entry.fetchedAtIso;
    const reportedAtIso =
      typeof reportedAtRaw === 'string' && reportedAtRaw.trim()
        ? reportedAtRaw.trim()
        : undefined;

    const parsedStops = parseRouteStops(entry.route ?? entry.stops);

    const trainNameRaw =
      entry.trainName ?? entry.train_name ?? nestedTrain?.name ?? entry.name;
    const trainName =
      typeof trainNameRaw === 'string' && trainNameRaw.trim() ? trainNameRaw.trim() : undefined;

    const trainTypeRaw =
      nestedTrain?.type ?? entry.trainType ?? entry.train_type ?? entry.type;
    const trainType =
      typeof trainTypeRaw === 'string' && trainTypeRaw.trim() ? trainTypeRaw.trim() : undefined;

    const srcObj =
      nestedTrain?.source && typeof nestedTrain.source === 'object'
        ? (nestedTrain.source as Record<string, unknown>)
        : entry.source && typeof entry.source === 'object'
          ? (entry.source as Record<string, unknown>)
          : null;
    const dstObj =
      nestedTrain?.destination && typeof nestedTrain.destination === 'object'
        ? (nestedTrain.destination as Record<string, unknown>)
        : entry.destination && typeof entry.destination === 'object'
          ? (entry.destination as Record<string, unknown>)
          : null;

    const sourceCodeRaw =
      srcObj?.code ??
      entry.sourceCode ??
      entry.source_code ??
      (typeof entry.source === 'string' ? entry.source : undefined) ??
      parsedStops[0]?.stationCode;
    const sourceCode =
      typeof sourceCodeRaw === 'string' && sourceCodeRaw.trim()
        ? sourceCodeRaw.trim().toUpperCase()
        : undefined;
    const sourceNameRaw =
      srcObj?.name ?? entry.sourceName ?? entry.source_name ?? parsedStops[0]?.stationName;
    const sourceName =
      typeof sourceNameRaw === 'string' && sourceNameRaw.trim()
        ? sourceNameRaw.trim()
        : undefined;

    const destinationCodeRaw =
      dstObj?.code ??
      entry.destinationCode ??
      entry.destination_code ??
      (typeof entry.destination === 'string' ? entry.destination : undefined) ??
      parsedStops[parsedStops.length - 1]?.stationCode;
    const destinationCode =
      typeof destinationCodeRaw === 'string' && destinationCodeRaw.trim()
        ? destinationCodeRaw.trim().toUpperCase()
        : undefined;
    const destinationNameRaw =
      dstObj?.name ??
      entry.destinationName ??
      entry.destination_name ??
      parsedStops[parsedStops.length - 1]?.stationName;
    const destinationName =
      typeof destinationNameRaw === 'string' && destinationNameRaw.trim()
        ? destinationNameRaw.trim()
        : undefined;

    // Preserve source/destination lat/lng onto boundary stops when the live route omits per-stop coords
    if (parsedStops.length > 0 && srcObj) {
      const sLat = typeof srcObj.lat === 'number' && Number.isFinite(srcObj.lat) ? srcObj.lat : undefined;
      const sLng = typeof srcObj.lng === 'number' && Number.isFinite(srcObj.lng) ? srcObj.lng : undefined;
      const firstStop = parsedStops[0]!;
      if (sLat !== undefined && sLng !== undefined && firstStop.lat === undefined && firstStop.stationCode === sourceCode) {
        firstStop.lat = sLat;
        firstStop.lng = sLng;
      }
    }
    if (parsedStops.length > 0 && dstObj) {
      const dLat = typeof dstObj.lat === 'number' && Number.isFinite(dstObj.lat) ? dstObj.lat : undefined;
      const dLng = typeof dstObj.lng === 'number' && Number.isFinite(dstObj.lng) ? dstObj.lng : undefined;
      const lastStop = parsedStops[parsedStops.length - 1]!;
      if (dLat !== undefined && dLng !== undefined && lastStop.lat === undefined && lastStop.stationCode === destinationCode) {
        lastStop.lat = dLat;
        lastStop.lng = dLng;
      }
    }

    const runningDays = parseUpstreamRunningDays(
      nestedTrain?.runDays ??
        nestedTrain?.runningDays ??
        entry.runDays ??
        entry.runningDays ??
        entry.running_days ??
        entry.days
    );
    const totalDistRaw =
      nestedTrain?.distance ?? entry.totalDistanceKm ?? entry.total_distance ?? entry.distance;
    const totalDistanceKm =
      typeof totalDistRaw === 'number' && Number.isFinite(totalDistRaw) && totalDistRaw > 0
        ? totalDistRaw
        : undefined;

    overrides[trainNumber] = {
      trainNumber,
      ...(trainName ? { trainName } : {}),
      ...(trainType ? { trainType } : {}),
      ...(sourceCode ? { sourceCode } : {}),
      ...(sourceName ? { sourceName } : {}),
      ...(destinationCode ? { destinationCode } : {}),
      ...(destinationName ? { destinationName } : {}),
      ...(runningDays ? { runningDays } : {}),
      ...(totalDistanceKm !== undefined ? { totalDistanceKm } : {}),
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
      ...(startDateIso ? { startDateIso } : {}),
      ...(notStarted ? { notStarted: true } : {}),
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

  const tryFetchAndParse = async (
    entry: ProviderChainEntry,
    url: string
  ): Promise<
    | { ok: true; httpStatus: number; overrides: Record<string, LiveTrainOverride> }
    | { ok: false; reason: ProviderFailureReason; httpStatus?: number }
  > => {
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
        return { ok: false, reason: 'RATE_LIMITED', httpStatus: 429 };
      }

      if (!response.ok) {
        return { ok: false, reason: 'HTTP_ERROR', httpStatus: response.status };
      }

      const json = (await response.json()) as unknown;
      const overrides = parseLiveFeedOverrides(json);
      if (!overrides) {
        return { ok: false, reason: 'INVALID_PAYLOAD', httpStatus: response.status };
      }

      if (!matchesQueryScope(overrides, query)) {
        return { ok: false, reason: 'NO_MATCHING_DATA', httpStatus: response.status };
      }

      return { ok: true, httpStatus: response.status, overrides };
    } catch (err) {
      const isTimeout =
        err instanceof Error &&
        (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
      return { ok: false, reason: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR' };
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  };

  const scheduleFallbackCandidates: ProviderChainEntry[] = [];

  for (const entry of providers) {
    const url = buildProviderUrl(entry, query);
    const outcome = await tryFetchAndParse(entry, url);

    if (outcome.ok) {
      attempts.push({ provider: entry.id, ok: true, httpStatus: outcome.httpStatus });
      return {
        ok: true,
        provider: entry.id,
        trainOverrides: outcome.overrides,
        attempts,
      };
    }

    if (
      query.scope === 'train' &&
      query.trainNumber &&
      (outcome.httpStatus === 404 || outcome.reason === 'NO_MATCHING_DATA')
    ) {
      scheduleFallbackCandidates.push(entry);
    }

    lastReason = outcome.reason;
    if (outcome.httpStatus !== undefined) {
      lastStatus = outcome.httpStatus;
    }
    attempts.push({
      provider: entry.id,
      ok: false,
      reason: outcome.reason,
      ...(outcome.httpStatus !== undefined ? { httpStatus: outcome.httpStatus } : {}),
    });
  }

  // Second-pass fallback to `/trains/{num}` ONLY after all providers fail `/trains/{num}/live`,
  // and only for providers that returned HTTP 404 or NO_MATCHING_DATA on `/live`.
  let confirmedBothEndpointsMissed = false;
  if (query.scope === 'train' && query.trainNumber && scheduleFallbackCandidates.length > 0) {
    for (const entry of scheduleFallbackCandidates) {
      const scheduleUrl = buildProviderTrainScheduleUrl(entry, query.trainNumber);
      const fallbackOutcome = await tryFetchAndParse(entry, scheduleUrl);
      if (fallbackOutcome.ok) {
        attempts.push({ provider: entry.id, ok: true, httpStatus: fallbackOutcome.httpStatus });
        return {
          ok: true,
          provider: entry.id,
          trainOverrides: fallbackOutcome.overrides,
          attempts,
        };
      }
      if (fallbackOutcome.httpStatus === 404 || fallbackOutcome.reason === 'NO_MATCHING_DATA') {
        confirmedBothEndpointsMissed = true;
      }
    }
  }

  const anyRateLimited = attempts.some((a) => a.reason === 'RATE_LIMITED');
  const notFoundInLiveFeed = Boolean(
    query.scope === 'train' &&
      query.trainNumber &&
      confirmedBothEndpointsMissed &&
      !anyRateLimited
  );

  return {
    ok: false,
    provider: null,
    trainOverrides: {},
    reason: lastReason,
    ...(lastStatus !== undefined ? { httpStatus: lastStatus } : {}),
    ...(notFoundInLiveFeed ? { notFoundInLiveFeed: true } : {}),
    attempts,
  };
}
