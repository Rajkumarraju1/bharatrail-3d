export interface LiveRailwayProviderConfig {
  id: string;
  slot: number;
  baseUrl: string;
  host?: string;
  apiKey: string;
}

export type LiveRailwayApiConfig = LiveRailwayProviderConfig;

export type LiveApiStatus =
  | 'live'
  | 'cached'
  | 'exhausted'
  | 'unconfigured'
  | 'error';

export interface LiveNormalizedStop {
  stationCode: string;
  stationName?: string;
  scheduledArr?: string | null;
  scheduledDep?: string | null;
  actualArr?: string | null;
  actualDep?: string | null;
  delayMinutes?: number;
  platform?: string;
  distanceKm?: number;
  dayOffset?: number;
  lat?: number;
  lng?: number;
}

export interface LiveTrainEnrichment {
  trainNumber: string;
  trainName?: string;
  trainType?: string;
  sourceCode?: string;
  sourceName?: string;
  destinationCode?: string;
  destinationName?: string;
  runningDays?: readonly number[];
  totalDistanceKm?: number;
  originCode?: string;
  stops: readonly LiveNormalizedStop[];
  journeyDate: string;
  delayMinutes: number;
  /** Backwards-compatible alias of `delayMinutes` */
  delayMins: number;
  currentStationCode?: string;
  currentStationName?: string;
  nextStationCode?: string;
  distanceFromOriginKm?: number;
  runStartDateIso?: string;
  notStarted?: boolean;
  platform?: string;
  statusText?: string;
  /** Backwards-compatible alias of `statusText` */
  statusMessage?: string;
  fetchedAtIso: string;
  status: LiveApiStatus;
  providerUsed?: string;
  message?: string;
  source: 'live' | 'static';
  fromCache?: boolean;
  /** True when live lookup returned 404 / NO_MATCHING_DATA across live and schedule endpoints */
  notFoundInLiveFeed?: boolean;
}

export interface LiveTrainsBetweenResult {
  fromCode: string;
  toCode: string;
  journeyDate: string;
  trains: readonly LiveTrainEnrichment[];
  fetchedAtIso: string;
  status: LiveApiStatus;
  providerUsed?: string;
  message?: string;
  source: 'live' | 'static';
  fromCache?: boolean;
  /** True when live lookup returned 404 / NO_MATCHING_DATA across live and schedule endpoints */
  notFoundInLiveFeed?: boolean;
}

export interface LiveRailwayStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface FetchLiveTrainStatusOptions {
  /** Override Vite env for tests without mutating import.meta.env */
  envOverride?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  storage?: LiveRailwayStorageLike | null;
  ttlMs?: number;
  timeoutMs?: number;
  nowMs?: number;
  forceRefresh?: boolean;
}

interface StoredLiveCacheEntry<T> {
  expiresAtMs: number;
  data: T;
}

export const DEFAULT_LIVE_STATUS_TTL_MS = 10 * 60 * 1000;
export const QUOTA_COOLDOWN_MS = 60 * 60 * 1000;
export const ERROR_COOLDOWN_MS = 10 * 60 * 1000;
export const EXHAUSTED_NOTICE_MESSAGE =
  'Live status unavailable — API limit reached. Showing scheduled timetable.';

const SESSION_STORAGE_PREFIX = 'bharatrail:liveRailway:';
const COOLDOWN_STORAGE_KEY = 'bharatrail:liveRailwayCooldowns';

const memoryTrainCache = new Map<string, StoredLiveCacheEntry<LiveTrainEnrichment>>();
const memoryBetweenCache = new Map<string, StoredLiveCacheEntry<LiveTrainsBetweenResult>>();
const inFlightTrainRequests = new Map<string, Promise<LiveTrainEnrichment>>();
const inFlightBetweenRequests = new Map<string, Promise<LiveTrainsBetweenResult>>();
const memoryCooldowns = new Map<string, number>();

function buildTrainCacheKey(trainNumber: string, journeyDate: string): string {
  return `train:${trainNumber.trim().toUpperCase()}:${journeyDate.trim()}`;
}

function buildPairCacheKey(fromCode: string, toCode: string, journeyDate: string): string {
  return `pair:${fromCode.trim().toUpperCase()}:${toCode.trim().toUpperCase()}:${journeyDate.trim()}`;
}

function getDefaultStorage(): LiveRailwayStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access errors in private browsing / SSR
  }
  return null;
}

function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.startsWith('http://') || trimmed.startsWith('https://')
    ? trimmed
    : `https://${trimmed}`;
}

function inferHostHeader(baseUrl: string, explicitHost: string): string | undefined {
  if (explicitHost) return explicitHost;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.hostname.includes('rapidapi')) {
      return parsed.hostname;
    }
  } catch {
    // Ignore invalid URL parse
  }
  return undefined;
}

/**
 * Resolves up to 4 failover providers configured via `VITE_RAILWAY_API_1_*`..`VITE_RAILWAY_API_4_*`,
 * falling back cleanly to un-numbered `VITE_RAILWAY_API_*` as Provider #1 when slot 1 is unset.
 */
export function resolveLiveRailwayProviders(
  envOverride?: Record<string, string | undefined>
): LiveRailwayProviderConfig[] {
  const metaEnv =
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const readEnv = (key: string): string => (envOverride?.[key] ?? metaEnv[key] ?? '').trim();

  const providers: LiveRailwayProviderConfig[] = [];

  for (let slot = 1; slot <= 4; slot++) {
    let rawBase = readEnv(`VITE_RAILWAY_API_${slot}_BASE_URL`);
    let rawHost = readEnv(`VITE_RAILWAY_API_${slot}_HOST`);
    let apiKey = readEnv(`VITE_RAILWAY_API_${slot}_KEY`);

    if (slot === 1 && !rawBase && !rawHost && !apiKey) {
      rawBase = readEnv('VITE_RAILWAY_API_BASE_URL');
      rawHost = readEnv('VITE_RAILWAY_API_HOST');
      apiKey = readEnv('VITE_RAILWAY_API_KEY');
    }

    const baseUrl = normalizeBaseUrl(rawBase || rawHost);
    if (!baseUrl || !apiKey) continue;

    providers.push({
      id: `provider-${slot}`,
      slot,
      baseUrl,
      host: inferHostHeader(baseUrl, rawHost),
      apiKey,
    });
  }

  return providers;
}

export function resolveLiveRailwayApiConfig(
  envOverride?: Record<string, string | undefined>
): LiveRailwayProviderConfig | null {
  return resolveLiveRailwayProviders(envOverride)[0] ?? null;
}

export function isLiveRailwayApiConfigured(
  envOverride?: Record<string, string | undefined>
): boolean {
  return resolveLiveRailwayProviders(envOverride).length > 0;
}

function loadPersistedCooldowns(
  storage?: LiveRailwayStorageLike | null
): Record<string, number> {
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return {};
  try {
    const raw = targetStorage.getItem(COOLDOWN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function persistCooldowns(
  map: Map<string, number>,
  storage?: LiveRailwayStorageLike | null
): void {
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return;
  try {
    const obj: Record<string, number> = {};
    for (const [k, v] of map.entries()) {
      obj[k] = v;
    }
    targetStorage.setItem(COOLDOWN_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage write errors
  }
}

export function getProviderCooldownUntil(
  providerId: string,
  nowMs = Date.now(),
  storage?: LiveRailwayStorageLike | null
): number | null {
  const memUntil = memoryCooldowns.get(providerId);
  if (memUntil !== undefined) {
    if (nowMs < memUntil) return memUntil;
    memoryCooldowns.delete(providerId);
  }

  const persisted = loadPersistedCooldowns(storage);
  const storedUntil = persisted[providerId];
  if (storedUntil !== undefined && nowMs < storedUntil) {
    memoryCooldowns.set(providerId, storedUntil);
    return storedUntil;
  }
  return null;
}

function setProviderCooldown(
  providerId: string,
  durationMs: number,
  nowMs: number,
  storage?: LiveRailwayStorageLike | null
): void {
  const until = nowMs + durationMs;
  const persisted = loadPersistedCooldowns(storage);
  for (const [k, v] of Object.entries(persisted)) {
    if (nowMs < v && !memoryCooldowns.has(k)) {
      memoryCooldowns.set(k, v);
    }
  }
  memoryCooldowns.set(providerId, until);
  persistCooldowns(memoryCooldowns, storage);
}

/**
 * Clears all active per-provider cooldown timers so manual "Retry" / "Refresh Live"
 * can probe configured providers immediately.
 */
export function clearCooldowns(storage?: LiveRailwayStorageLike | null): void {
  memoryCooldowns.clear();
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return;
  try {
    targetStorage.removeItem?.(COOLDOWN_STORAGE_KEY);
  } catch {
    // Ignore storage remove errors
  }
}

export function clearLiveRailwayApiCache(storage?: LiveRailwayStorageLike | null): void {
  memoryTrainCache.clear();
  memoryBetweenCache.clear();
  inFlightTrainRequests.clear();
  inFlightBetweenRequests.clear();
  clearCooldowns(storage);

  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage || !targetStorage.removeItem) return;
  try {
    if (typeof window !== 'undefined' && targetStorage === window.sessionStorage) {
      const keysToDelete: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(SESSION_STORAGE_PREFIX)) {
          keysToDelete.push(k);
        }
      }
      for (const k of keysToDelete) {
        window.sessionStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore sessionStorage cleanup issues
  }
}

function readCachedEntry<T extends { fromCache?: boolean; status?: LiveApiStatus }>(
  memMap: Map<string, StoredLiveCacheEntry<T>>,
  cacheKey: string,
  nowMs: number,
  storage?: LiveRailwayStorageLike | null
): T | null {
  const mem = memMap.get(cacheKey);
  if (mem) {
    if (nowMs < mem.expiresAtMs) {
      return { ...mem.data, fromCache: true, status: 'cached' };
    }
    memMap.delete(cacheKey);
  }

  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return null;

  try {
    const raw = targetStorage.getItem(`${SESSION_STORAGE_PREFIX}${cacheKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLiveCacheEntry<T>;
    if (!parsed || typeof parsed.expiresAtMs !== 'number' || nowMs >= parsed.expiresAtMs) {
      targetStorage.removeItem?.(`${SESSION_STORAGE_PREFIX}${cacheKey}`);
      return null;
    }
    memoryCacheSet(memMap, cacheKey, parsed);
    return { ...parsed.data, fromCache: true, status: 'cached' };
  } catch {
    return null;
  }
}

function memoryCacheSet<T>(
  memMap: Map<string, StoredLiveCacheEntry<T>>,
  cacheKey: string,
  entry: StoredLiveCacheEntry<T>
): void {
  memMap.set(cacheKey, entry);
}

function writeCachedEntry<T extends { fromCache?: boolean }>(
  memMap: Map<string, StoredLiveCacheEntry<T>>,
  cacheKey: string,
  data: T,
  nowMs: number,
  ttlMs: number,
  storage?: LiveRailwayStorageLike | null
): void {
  const entry: StoredLiveCacheEntry<T> = {
    expiresAtMs: nowMs + ttlMs,
    data: { ...data, fromCache: false },
  };
  memMap.set(cacheKey, entry);

  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return;
  try {
    targetStorage.setItem(`${SESSION_STORAGE_PREFIX}${cacheKey}`, JSON.stringify(entry));
  } catch {
    // Ignore quota exceeded / privacy restrictions
  }
}

export function getCachedLiveTrainStatus(
  trainNumber: string,
  journeyDateIso: string,
  options?: Pick<FetchLiveTrainStatusOptions, 'nowMs' | 'storage'>
): LiveTrainEnrichment | null {
  const cleanNum = trainNumber.trim();
  const cleanDate = journeyDateIso.trim();
  if (!cleanNum || !cleanDate) return null;
  const nowMs = options?.nowMs ?? Date.now();
  return readCachedEntry(
    memoryTrainCache,
    buildTrainCacheKey(cleanNum, cleanDate),
    nowMs,
    options?.storage
  );
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Number.parseFloat(val.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

const LIVE_MONTH_INDEX: Readonly<Record<string, number>> = {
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
  const namedMatch = /^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/.exec(s);
  if (namedMatch) {
    const dd = Number.parseInt(namedMatch[1]!, 10);
    const mm = LIVE_MONTH_INDEX[namedMatch[2]!.slice(0, 3).toUpperCase()];
    const yyyy = Number.parseInt(namedMatch[3]!, 10);
    if (mm && dd >= 1 && dd <= 31) {
      return `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  return undefined;
}

function normalizeNullableClock(val: unknown): string | null | undefined {
  if (val === undefined) return undefined;
  if (val === null) return null;
  const s = String(val).trim();
  if (!s || s === '--' || s === '--:--' || s.toUpperCase() === 'NONE') return null;
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (match) {
    return `${String(Number.parseInt(match[1]!, 10)).padStart(2, '0')}:${match[2]}`;
  }
  const isoMatch = /T(\d{2}):(\d{2})(?::\d{2})?/.exec(s);
  if (isoMatch) {
    return `${isoMatch[1]}:${isoMatch[2]}`;
  }
  return undefined;
}

function parseNormalizedStops(rawStops: unknown): LiveNormalizedStop[] {
  if (!Array.isArray(rawStops)) return [];
  const stops: LiveNormalizedStop[] = [];
  for (const raw of rawStops) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (row.isHalt === false) continue;
    const stObj =
      row.station && typeof row.station === 'object'
        ? (row.station as Record<string, unknown>)
        : null;
    const code = String(
      row.stationCode ?? row.station_code ?? row.code ?? row.stnCode ?? stObj?.code ?? ''
    )
      .trim()
      .toUpperCase();
    if (!code) continue;

    const platformRaw = row.platform ?? row.platform_number ?? row.expected_platform;
    const platform =
      platformRaw !== undefined && platformRaw !== null && String(platformRaw).trim()
        ? String(platformRaw).trim()
        : undefined;

    const latVal = toFiniteNumber(row.lat ?? stObj?.lat);
    const lngVal = toFiniteNumber(row.lng ?? stObj?.lng);
    const rawDay = toFiniteNumber(row.dayOffset ?? row.arrivalDay ?? row.departureDay ?? row.day);
    const dayOffset =
      rawDay !== null
        ? Math.max(0, Math.round(rawDay) - (row.dayOffset !== undefined ? 0 : 1))
        : undefined;

    stops.push({
      stationCode: code,
      stationName:
        typeof (row.stationName ?? row.station_name ?? stObj?.name) === 'string'
          ? String(row.stationName ?? row.station_name ?? stObj?.name).trim()
          : undefined,
      scheduledArr: normalizeNullableClock(
        row.scheduledArr ?? row.scheduledArrival ?? row.sta ?? row.arrival ?? row.arr
      ),
      scheduledDep: normalizeNullableClock(
        row.scheduledDep ?? row.scheduledDeparture ?? row.std ?? row.departure ?? row.dep
      ),
      actualArr: normalizeNullableClock(
        row.actualArr ?? row.actualArrival ?? row.eta ?? row.actual_arrival
      ),
      actualDep: normalizeNullableClock(
        row.actualDep ?? row.actualDeparture ?? row.etd ?? row.actual_departure
      ),
      delayMinutes:
        toFiniteNumber(
          row.delayMinutes ?? row.delayDeparture ?? row.delayArrival ?? row.delay ?? row.delay_mins
        ) ?? undefined,
      platform,
      distanceKm:
        toFiniteNumber(row.distanceKm ?? row.distance ?? row.distance_from_source) ?? undefined,
      dayOffset,
      ...(latVal !== null && lngVal !== null ? { lat: latVal, lng: lngVal } : {}),
    });
  }
  return stops;
}

const LIVE_WEEKDAY_NAME_MAP: Readonly<Record<string, number>> = {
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

function parseLiveRunningDays(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  const days = new Set<number>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 6) {
        days.add(item);
      } else if (typeof item === 'string') {
        const mapped = LIVE_WEEKDAY_NAME_MAP[item.trim().toUpperCase()];
        if (mapped !== undefined) days.add(mapped);
      }
    }
  } else if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!v) continue;
      const mapped = LIVE_WEEKDAY_NAME_MAP[k.trim().toUpperCase()];
      if (mapped !== undefined) days.add(mapped);
    }
  }
  return days.size > 0 ? Array.from(days).sort((a, b) => a - b) : undefined;
}

function normalizeLiveTrainRecord(
  rawBody: unknown,
  fallbackTrainNumber: string,
  journeyDate: string,
  nowMs: number,
  providerUsed: string
): LiveTrainEnrichment | null {
  if (!rawBody || typeof rawBody !== 'object') return null;
  const body = rawBody as Record<string, unknown>;
  const nestedTrain =
    body.train && typeof body.train === 'object'
      ? (body.train as Record<string, unknown>)
      : null;

  const explicitTrainRaw =
    body.trainNumber ?? body.train_number ?? body.trainNo ?? nestedTrain?.number;
  const hasExplicitTrainNumber =
    explicitTrainRaw !== undefined &&
    explicitTrainRaw !== null &&
    String(explicitTrainRaw).trim().length > 0;
  const trainNumber = hasExplicitTrainNumber
    ? String(explicitTrainRaw).trim()
    : fallbackTrainNumber.trim();
  if (!trainNumber) return null;

  const stops = parseNormalizedStops(
    body.stops ?? body.route ?? body.stations ?? body.upcoming_stations ?? body.previous_stations
  );

  const trainNameRaw = body.trainName ?? body.train_name ?? nestedTrain?.name ?? body.name;
  const trainName =
    typeof trainNameRaw === 'string' && trainNameRaw.trim() ? trainNameRaw.trim() : undefined;

  const trainTypeRaw = nestedTrain?.type ?? body.trainType ?? body.train_type ?? body.type;
  const trainType =
    typeof trainTypeRaw === 'string' && trainTypeRaw.trim() ? trainTypeRaw.trim() : undefined;

  const srcObj =
    nestedTrain?.source && typeof nestedTrain.source === 'object'
      ? (nestedTrain.source as Record<string, unknown>)
      : body.source && typeof body.source === 'object'
        ? (body.source as Record<string, unknown>)
        : null;
  const dstObj =
    nestedTrain?.destination && typeof nestedTrain.destination === 'object'
      ? (nestedTrain.destination as Record<string, unknown>)
      : body.destination && typeof body.destination === 'object'
        ? (body.destination as Record<string, unknown>)
        : null;

  const sourceCodeRaw =
    srcObj?.code ??
    body.sourceCode ??
    body.source_code ??
    body.originCode ??
    body.origin_code ??
    body.source_stn_code ??
    (typeof body.source === 'string' ? body.source : undefined) ??
    stops[0]?.stationCode;
  const sourceCode =
    typeof sourceCodeRaw === 'string' && sourceCodeRaw.trim()
      ? sourceCodeRaw.trim().toUpperCase()
      : undefined;
  const sourceNameRaw = srcObj?.name ?? body.sourceName ?? body.source_name ?? stops[0]?.stationName;
  const sourceName =
    typeof sourceNameRaw === 'string' && sourceNameRaw.trim() ? sourceNameRaw.trim() : undefined;

  const destinationCodeRaw =
    dstObj?.code ??
    body.destinationCode ??
    body.destination_code ??
    body.dest_stn_code ??
    (typeof body.destination === 'string' ? body.destination : undefined) ??
    stops[stops.length - 1]?.stationCode;
  const destinationCode =
    typeof destinationCodeRaw === 'string' && destinationCodeRaw.trim()
      ? destinationCodeRaw.trim().toUpperCase()
      : undefined;
  const destinationNameRaw =
    dstObj?.name ??
    body.destinationName ??
    body.destination_name ??
    stops[stops.length - 1]?.stationName;
  const destinationName =
    typeof destinationNameRaw === 'string' && destinationNameRaw.trim()
      ? destinationNameRaw.trim()
      : undefined;

  const runningDays = parseLiveRunningDays(
    nestedTrain?.runDays ??
      nestedTrain?.runningDays ??
      body.runDays ??
      body.runningDays ??
      body.running_days ??
      body.days
  );
  const totalDistanceRaw = toFiniteNumber(
    nestedTrain?.distance ?? body.totalDistanceKm ?? body.total_distance ?? body.distance
  );
  const totalDistanceKm =
    totalDistanceRaw !== null && totalDistanceRaw > 0 ? totalDistanceRaw : undefined;

  const rawDelayField =
    toFiniteNumber(body.delayMinutes) ??
    toFiniteNumber(body.delay) ??
    toFiniteNumber(body.delayMins) ??
    toFiniteNumber(body.delay_mins) ??
    toFiniteNumber(body.late_mins) ??
    toFiniteNumber(body.delayInMinutes);
  const delayMinutes = Math.max(0, Math.round(rawDelayField ?? 0));

  const originCode = sourceCode;

  const currentStationCodeRaw =
    body.currentStationCode ?? body.current_station_code ?? body.curStnCode;
  const currentStationCode =
    typeof currentStationCodeRaw === 'string' && currentStationCodeRaw.trim()
      ? currentStationCodeRaw.trim().toUpperCase()
      : undefined;

  const currentStationNameRaw =
    body.currentStationName ?? body.current_station_name ?? body.current_station;
  const currentStationName =
    typeof currentStationNameRaw === 'string' && currentStationNameRaw.trim()
      ? currentStationNameRaw.trim()
      : undefined;

  const nextStationCodeRaw =
    body.nextStationCode ?? body.next_station_code ?? body.upcomingStationCode;
  const nextStationCode =
    typeof nextStationCodeRaw === 'string' && nextStationCodeRaw.trim()
      ? nextStationCodeRaw.trim().toUpperCase()
      : undefined;

  const statusTextRaw = body.statusText ?? body.status_message ?? body.title ?? body.message;
  const statusText =
    typeof statusTextRaw === 'string' && statusTextRaw.trim()
      ? statusTextRaw.trim()
      : undefined;

  const runStartDateIso = normalizeUpstreamDateIso(
    body.startDate ??
      body.start_date ??
      body.runDate ??
      body.run_date ??
      body.departureDate ??
      body.departure_date ??
      body.journeyDate ??
      body.journey_date
  );
  const rawStatusField =
    typeof body.train_status === 'string'
      ? body.train_status.toLowerCase().trim()
      : typeof body.run_status === 'string'
        ? body.run_status.toLowerCase().trim()
        : typeof body.running_status === 'string'
          ? body.running_status.toLowerCase().trim()
          : '';
  const notStarted = Boolean(
    body.notStarted === true ||
      body.hasStarted === false ||
      rawStatusField === 'not-started' ||
      rawStatusField === 'not_started' ||
      rawStatusField === 'not started' ||
      rawStatusField === 'yet-to-start' ||
      rawStatusField === 'yet_to_start' ||
      rawStatusField === 'yet to start' ||
      (statusText && /\b(?:not\s+started|yet\s+to\s+start|has\s+not\s+started)\b/i.test(statusText))
  );

  // Reject empty HTTP 200 payloads (e.g. {}, missing trainNumber, and empty stops with no live telemetry)
  // instead of synthesizing a phantom "On Time Live" result.
  const hasLiveSignal =
    stops.length > 0 ||
    rawDelayField !== null ||
    Boolean(currentStationCode) ||
    Boolean(nextStationCode) ||
    Boolean(runStartDateIso) ||
    notStarted;
  if (!hasLiveSignal) {
    return null;
  }

  const platformRaw = body.platform ?? body.platform_number ?? body.expected_platform;
  const platform =
    platformRaw !== undefined && platformRaw !== null && String(platformRaw).trim()
      ? String(platformRaw).trim()
      : undefined;

  return {
    trainNumber,
    ...(trainName ? { trainName } : {}),
    ...(trainType ? { trainType } : {}),
    ...(sourceCode ? { sourceCode } : {}),
    ...(sourceName ? { sourceName } : {}),
    ...(destinationCode ? { destinationCode } : {}),
    ...(destinationName ? { destinationName } : {}),
    ...(runningDays ? { runningDays } : {}),
    ...(totalDistanceKm !== undefined ? { totalDistanceKm } : {}),
    originCode,
    stops,
    journeyDate: runStartDateIso ?? journeyDate,
    delayMinutes,
    delayMins: delayMinutes,
    currentStationCode,
    currentStationName,
    ...(nextStationCode ? { nextStationCode } : {}),
    ...(runStartDateIso ? { runStartDateIso } : {}),
    ...(notStarted ? { notStarted: true } : {}),
    platform,
    statusText,
    statusMessage: statusText,
    fetchedAtIso: new Date(nowMs).toISOString(),
    status: 'live',
    providerUsed,
    source: 'live',
    fromCache: false,
  };
}

function isQuotaErrorPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const obj = payload as Record<string, unknown>;
  const msg = String(obj.message ?? obj.error ?? obj.detail ?? '').toLowerCase();
  return msg.includes('quota') || msg.includes('rate limit') || msg.includes('limit exceeded');
}

function parseLiveStatusPayload(
  payload: unknown,
  trainNumber: string,
  journeyDate: string,
  nowMs: number,
  providerUsed: string
): LiveTrainEnrichment | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  if (root.status === false || root.success === false) {
    return null;
  }

  const body =
    root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? root.data
      : root.body && typeof root.body === 'object' && !Array.isArray(root.body)
        ? root.body
        : root;

  return normalizeLiveTrainRecord(body, trainNumber, journeyDate, nowMs, providerUsed);
}

function parseLiveBetweenPayload(
  payload: unknown,
  journeyDate: string,
  nowMs: number,
  providerUsed: string
): LiveTrainEnrichment[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as Record<string, unknown>;
  if (root.status === false || root.success === false) return [];

  const list = Array.isArray(root.data)
    ? root.data
    : Array.isArray(root.trains)
      ? root.trains
      : Array.isArray(payload)
        ? (payload as unknown[])
        : [];

  const out: LiveTrainEnrichment[] = [];
  for (const item of list) {
    const parsed = normalizeLiveTrainRecord(item, '', journeyDate, nowMs, providerUsed);
    if (parsed) out.push(parsed);
  }
  return out;
}

function buildStaticTrainFallback(
  trainNumber: string,
  journeyDate: string,
  nowMs: number,
  status: Extract<LiveApiStatus, 'unconfigured' | 'exhausted' | 'error'>
): LiveTrainEnrichment {
  return {
    trainNumber,
    stops: [],
    journeyDate,
    delayMinutes: 0,
    delayMins: 0,
    fetchedAtIso: new Date(nowMs).toISOString(),
    status,
    ...(status === 'exhausted' ? { message: EXHAUSTED_NOTICE_MESSAGE } : {}),
    source: 'static',
    fromCache: false,
  };
}

function buildStaticBetweenFallback(
  fromCode: string,
  toCode: string,
  journeyDate: string,
  nowMs: number,
  status: Extract<LiveApiStatus, 'unconfigured' | 'exhausted' | 'error'>
): LiveTrainsBetweenResult {
  return {
    fromCode,
    toCode,
    journeyDate,
    trains: [],
    fetchedAtIso: new Date(nowMs).toISOString(),
    status,
    ...(status === 'exhausted' ? { message: EXHAUSTED_NOTICE_MESSAGE } : {}),
    source: 'static',
    fromCache: false,
  };
}

function buildHeaders(config: LiveRailwayProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'x-api-key': config.apiKey,
    'x-rapidapi-key': config.apiKey,
    Accept: 'application/json',
  };
  if (config.host) {
    headers['x-rapidapi-host'] = config.host;
  }
  return headers;
}

async function fetchJsonWithFailover<T>(
  providers: readonly LiveRailwayProviderConfig[],
  buildUrl: (provider: LiveRailwayProviderConfig) => string,
  parsePayload: (payload: unknown, providerId: string) => T | null,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  nowMs: number,
  storage?: LiveRailwayStorageLike | null
): Promise<{ result: T; providerUsed: string } | 'exhausted'> {
  let attemptedOrCooled = false;

  for (const provider of providers) {
    const cooledUntil = getProviderCooldownUntil(provider.id, nowMs, storage);
    if (cooledUntil !== null && nowMs < cooledUntil) {
      attemptedOrCooled = true;
      continue;
    }

    attemptedOrCooled = true;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
      const res = await fetchImpl(buildUrl(provider), {
        method: 'GET',
        headers: buildHeaders(provider),
        signal: controller?.signal,
      });

      if (res.status === 429) {
        setProviderCooldown(provider.id, QUOTA_COOLDOWN_MS, nowMs, storage);
        continue;
      }

      if (!res.ok) {
        setProviderCooldown(provider.id, ERROR_COOLDOWN_MS, nowMs, storage);
        continue;
      }

      const payload = (await res.json()) as unknown;
      if (isQuotaErrorPayload(payload)) {
        setProviderCooldown(provider.id, QUOTA_COOLDOWN_MS, nowMs, storage);
        continue;
      }

      const parsed = parsePayload(payload, provider.id);
      if (parsed === null) {
        setProviderCooldown(provider.id, ERROR_COOLDOWN_MS, nowMs, storage);
        continue;
      }

      return { result: parsed, providerUsed: provider.id };
    } catch {
      setProviderCooldown(provider.id, ERROR_COOLDOWN_MS, nowMs, storage);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  return attemptedOrCooled ? 'exhausted' : 'exhausted';
}

/**
 * Fetches optional live running status across a 4-provider failover pool
 * (`VITE_RAILWAY_API_1_*`..`VITE_RAILWAY_API_4_*`), with per-provider cooldowns
 * (60m on 429 quota, 10m on 401/403/5xx/timeout/network error), 10m memory + sessionStorage caching,
 * request deduplication, and structured `'live' | 'cached' | 'exhausted' | 'unconfigured' | 'error'` status.
 */
export async function fetchLiveTrainStatus(
  trainNumber: string,
  journeyDateIso: string,
  options?: FetchLiveTrainStatusOptions
): Promise<LiveTrainEnrichment> {
  const cleanNum = trainNumber.trim();
  const cleanDate = journeyDateIso.trim();
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_LIVE_STATUS_TTL_MS;
  const timeoutMs = options?.timeoutMs ?? 6000;

  const providers = resolveLiveRailwayProviders(options?.envOverride);
  if (providers.length === 0) {
    return buildStaticTrainFallback(cleanNum, cleanDate, nowMs, 'unconfigured');
  }

  if (!cleanNum || !cleanDate) {
    return buildStaticTrainFallback(cleanNum, cleanDate, nowMs, 'error');
  }

  const cacheKey = buildTrainCacheKey(cleanNum, cleanDate);
  if (!options?.forceRefresh) {
    const cached = readCachedEntry(memoryTrainCache, cacheKey, nowMs, options?.storage);
    if (cached) return cached;
  }

  const pending = inFlightTrainRequests.get(cacheKey);
  if (pending) {
    return pending;
  }

  const fetchImpl = options?.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : null);
  if (!fetchImpl) {
    return buildStaticTrainFallback(cleanNum, cleanDate, nowMs, 'error');
  }

  const requestPromise = (async (): Promise<LiveTrainEnrichment> => {
    try {
      const outcome = await fetchJsonWithFailover(
        providers,
        (provider) => {
          const url = new URL(`${provider.baseUrl}/api/v1/liveTrainStatus`);
          url.searchParams.set('trainNo', cleanNum);
          url.searchParams.set('startDay', '0');
          url.searchParams.set('date', cleanDate.replace(/-/g, ''));
          return url.toString();
        },
        (payload, providerId) =>
          parseLiveStatusPayload(payload, cleanNum, cleanDate, nowMs, providerId),
        fetchImpl,
        timeoutMs,
        nowMs,
        options?.storage
      );

      if (outcome === 'exhausted') {
        return buildStaticTrainFallback(cleanNum, cleanDate, nowMs, 'exhausted');
      }

      writeCachedEntry(
        memoryTrainCache,
        cacheKey,
        outcome.result,
        nowMs,
        ttlMs,
        options?.storage
      );
      return outcome.result;
    } catch {
      return buildStaticTrainFallback(cleanNum, cleanDate, nowMs, 'error');
    } finally {
      inFlightTrainRequests.delete(cacheKey);
    }
  })();

  inFlightTrainRequests.set(cacheKey, requestPromise);
  return requestPromise;
}

/**
 * Fetches optional live trains between `(fromCode, toCode)` across the 4-provider failover pool
 * with 10-minute memory + sessionStorage caching, request deduplication, and silent exhausted fallback.
 */
export async function fetchLiveTrainsBetween(
  fromCode: string,
  toCode: string,
  journeyDateIso: string,
  options?: FetchLiveTrainStatusOptions
): Promise<LiveTrainsBetweenResult> {
  const cleanFrom = fromCode.trim().toUpperCase();
  const cleanTo = toCode.trim().toUpperCase();
  const cleanDate = journeyDateIso.trim();
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_LIVE_STATUS_TTL_MS;
  const timeoutMs = options?.timeoutMs ?? 6000;

  const providers = resolveLiveRailwayProviders(options?.envOverride);
  if (providers.length === 0) {
    return buildStaticBetweenFallback(cleanFrom, cleanTo, cleanDate, nowMs, 'unconfigured');
  }

  if (!cleanFrom || !cleanTo || !cleanDate) {
    return buildStaticBetweenFallback(cleanFrom, cleanTo, cleanDate, nowMs, 'error');
  }

  const cacheKey = buildPairCacheKey(cleanFrom, cleanTo, cleanDate);
  if (!options?.forceRefresh) {
    const cached = readCachedEntry(memoryBetweenCache, cacheKey, nowMs, options?.storage);
    if (cached) return cached;
  }

  const pending = inFlightBetweenRequests.get(cacheKey);
  if (pending) {
    return pending;
  }

  const fetchImpl = options?.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : null);
  if (!fetchImpl) {
    return buildStaticBetweenFallback(cleanFrom, cleanTo, cleanDate, nowMs, 'error');
  }

  const requestPromise = (async (): Promise<LiveTrainsBetweenResult> => {
    try {
      const outcome = await fetchJsonWithFailover(
        providers,
        (provider) => {
          const url = new URL(`${provider.baseUrl}/api/v3/trainBetweenStations`);
          url.searchParams.set('fromStationCode', cleanFrom);
          url.searchParams.set('toStationCode', cleanTo);
          url.searchParams.set('dateOfJourney', cleanDate);
          return url.toString();
        },
        (payload, providerId) => ({
          fromCode: cleanFrom,
          toCode: cleanTo,
          journeyDate: cleanDate,
          trains: parseLiveBetweenPayload(payload, cleanDate, nowMs, providerId),
          fetchedAtIso: new Date(nowMs).toISOString(),
          status: 'live' as const,
          providerUsed: providerId,
          source: 'live' as const,
          fromCache: false,
        }),
        fetchImpl,
        timeoutMs,
        nowMs,
        options?.storage
      );

      if (outcome === 'exhausted') {
        return buildStaticBetweenFallback(cleanFrom, cleanTo, cleanDate, nowMs, 'exhausted');
      }

      writeCachedEntry(
        memoryBetweenCache,
        cacheKey,
        outcome.result,
        nowMs,
        ttlMs,
        options?.storage
      );
      return outcome.result;
    } catch {
      return buildStaticBetweenFallback(cleanFrom, cleanTo, cleanDate, nowMs, 'error');
    } finally {
      inFlightBetweenRequests.delete(cacheKey);
    }
  })();

  inFlightBetweenRequests.set(cacheKey, requestPromise);
  return requestPromise;
}
