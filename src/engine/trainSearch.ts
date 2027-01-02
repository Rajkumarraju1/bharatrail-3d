import {
  PAN_INDIA_CORRIDORS,
  PAN_INDIA_STATIONS,
  type CompactPanIndiaCorridor,
  type CompactPanIndiaTrain,
  type PanIndiaStationEntry,
} from '../data/panIndiaRouteIndex';
import type {
  RealStationIndexEntry,
  RealTrain,
  RealTrainStopTuple,
} from '../data/realTimetable';
import type {
  LiveNormalizedStop,
  LiveTrainEnrichment,
} from '../data/liveRailwayApi';
import type { LiveTrainOverride } from '../services/railProviderChain';
import {
  applyTimetableOverride,
  applyTrainModelTimetableOverride,
  EXTRA_STATION_DISPLAY_NAMES,
  getTimetableOverrideRule,
  normalizeTrainNumber,
  resolveOverriddenStops,
  resolveStationDisplayName,
} from '../data/timetableOverrides';
import type {
  CorridorDataset,
  Station,
  Train,
  TrainCategory,
  TrainDirection,
  TrainStop,
  Waypoint,
} from '../types/railway';
import {
  GEO_ORIGIN_LAT,
  GEO_ORIGIN_LNG,
  KM_PER_WORLD_UNIT,
  MINUTES_PER_DAY,
  type TerminusEnd,
  WORLD_UNITS_PER_DEG_LAT,
  WORLD_UNITS_PER_DEG_LNG,
  parseTimeToMinutes,
  projectLatLngToWorld,
  resolveScheduleTimeline,
} from './routeMath';

export type RunDayOffset = -1 | 0 | 1;

export type TimeFormat = '12h' | '24h';

/**
 * Formats an `HH:MM` clock string or minute count `[0, ...)` into `12h` (`"6:10 PM"`, `"12:02 AM"`)
 * or `24h` (`"18:10"`, `"00:02"`) display format. Minutes >= 1440 wrap modulo 1440.
 */
export function formatClockTime(
  hhmmOrMinutes: string | number | null | undefined,
  format: TimeFormat = '12h'
): string {
  if (hhmmOrMinutes === null || hhmmOrMinutes === undefined) {
    return '--:--';
  }

  let totalMins: number | null = null;
  if (typeof hhmmOrMinutes === 'number') {
    if (!Number.isFinite(hhmmOrMinutes)) return '--:--';
    totalMins = Math.floor(
      ((hhmmOrMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
    );
  } else {
    const trimmed = hhmmOrMinutes.trim();
    if (!trimmed || trimmed === '--:--') return '--:--';
    const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
    if (!match) return trimmed;
    const rawH = Number.parseInt(match[1]!, 10);
    const rawM = Number.parseInt(match[2]!, 10);
    if (rawM < 0 || rawM > 59) return trimmed;
    const wrappedH = ((rawH % 24) + 24) % 24;
    totalMins = wrappedH * 60 + rawM;
  }

  const hh = Math.floor(totalMins / 60);
  const mm = totalMins % 60;
  const mmStr = String(mm).padStart(2, '0');

  if (format === '24h') {
    return `${String(hh).padStart(2, '0')}:${mmStr}`;
  }

  const period = hh >= 12 ? 'PM' : 'AM';
  const hour12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${hour12}:${mmStr} ${period}`;
}

export interface RunDayOption {
  dayOffset: RunDayOffset;
  label: string;
  shortLabel: string;
}

export const RUN_DAY_OPTIONS: readonly RunDayOption[] = [
  { dayOffset: -1, label: 'Yesterday', shortLabel: 'Yesterday' },
  { dayOffset: 0, label: 'Today', shortLabel: 'Today' },
  { dayOffset: 1, label: 'Tomorrow', shortLabel: 'Tomorrow' },
];

export const CITY_STATE_STATION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  bangalore: ['SBC', 'YPR', 'SMVB', 'KJM', 'BNC'],
  bengaluru: ['SBC', 'YPR', 'SMVB', 'KJM', 'BNC'],
  goa: ['MAO', 'VSG', 'THVM', 'KRMI'],
  panaji: ['MAO', 'VSG', 'THVM', 'KRMI'],
  panjim: ['MAO', 'VSG', 'THVM', 'KRMI'],
  mumbai: ['CSMT', 'BCT', 'DR', 'KYN', 'TNA', 'PNVL', 'CLA', 'BVI'],
  bombay: ['CSMT', 'BCT', 'DR', 'KYN', 'TNA', 'PNVL'],
  delhi: ['NDLS', 'GZB'],
  'new delhi': ['NDLS'],
  chennai: ['MAS', 'MS', 'TBM', 'PER', 'AVD'],
  madras: ['MAS', 'MS', 'TBM', 'PER', 'AVD'],
  hyderabad: ['HYB', 'SC', 'KCG', 'LPI'],
  secunderabad: ['SC', 'HYB', 'KCG', 'LPI'],
  kolkata: ['HWH', 'SDAH', 'SRC', 'BDC'],
  calcutta: ['HWH', 'SDAH', 'SRC', 'BDC'],
  pune: ['PUNE'],
  ahmedabad: ['ADI'],
  jaipur: ['JP', 'GTJT'],
  kochi: ['ERS', 'AWY'],
  cochin: ['ERS', 'AWY'],
  ernakulam: ['ERS', 'AWY'],
  trivandrum: ['TVC'],
  thiruvananthapuram: ['TVC'],
};

export interface StationSearchMatch {
  train: Train;
  trainNumber: string;
  name: string;
  category: TrainCategory;
  direction: TrainDirection;
  fromCode: string;
  toCode: string;
  departureTime: string;
  arrivalTime: string;
  departureMinutes: number;
  arrivalMinutes: number;
  durationMinutes: number;
  durationFormatted: string;
  dayShift: number;
  haltsInBetween: number;
  fromPlatform?: number;
  toPlatform?: number;
}

export interface DirectTrainRunResolution {
  train: Train;
  dayOffset: RunDayOffset;
  runDayLabel: string;
  runStatus: 'LIVE' | 'COMPLETED' | 'SCHEDULED';
  spansMidnight: boolean;
  originCode: string;
  destinationCode: string;
  scheduledDep: string;
  scheduledArr: string;
}

export interface PanIndiaLegMatch {
  corridorId: string;
  corridorNumber: number;
  corridorName: string;
  corridorShortLabel: string;
  corridorDistanceKm: number;
  trainNumber: string;
  name: string;
  category: TrainCategory;
  direction: TrainDirection;
  fromCode: string;
  fromName: string;
  toCode: string;
  toName: string;
  departureTime: string;
  arrivalTime: string;
  departureMinutes: number;
  arrivalMinutes: number;
  durationMinutes: number;
  durationFormatted: string;
  dayShift: number;
  haltsInBetween: number;
  distanceKm: number;
  runningDays?: readonly number[];
  fromPlatform?: number;
  toPlatform?: number;
}

export interface SearchPanIndiaRoutesOptions {
  activeCorridorId?: string;
  /** Optional local calendar date (ISO YYYY-MM-DD) for runningDays filtering */
  journeyDate?: string;
  /** Optional override for today's ISO YYYY-MM-DD date (defaults to local today) */
  todayIsoDate?: string;
  /** Optional current IST clock in minutes [0, 1440) used to sort today's upcoming departures first */
  currentTimeMinutes?: number;
  /** Optional per-train runningDays overrides (0=Sun..6=Sat) */
  runningDaysByTrain?: Readonly<Record<string, readonly number[]>>;
  /** Optional corridor catalog override (defaults to PAN_INDIA_CORRIDORS) */
  corridorsOverride?: readonly (readonly [string, CompactPanIndiaCorridor])[];
}

export type DepartureStatusKind = 'UPCOMING' | 'EN_ROUTE' | 'DEPARTED';

export interface DepartureStatusInfo {
  kind: DepartureStatusKind;
  hasDeparted: boolean;
  label: string;
}

export const WEEKDAY_SHORT_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function getLocalTodayIsoDate(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getCurrentIstClockMinutes(now = new Date()): number {
  const timeMs = now.getTime();
  const safeMs = Number.isFinite(timeMs) ? timeMs : Date.now();
  const shifted = new Date(safeMs + 330 * 60_000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

export interface DepartureLiveOverlay {
  delayMinutes?: number;
  currentStationCode?: string;
  actualDepTime?: string;
  originCode?: string;
}

export function getLegDepartureStatus(
  leg: Pick<PanIndiaLegMatch, 'fromCode' | 'departureTime' | 'departureMinutes' | 'durationMinutes'>,
  simTimeMinutes: number,
  timeFormat: TimeFormat = '12h',
  liveOverlay?: DepartureLiveOverlay | null
): DepartureStatusInfo {
  const wrappedSim = ((simTimeMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const baseDepMins = ((leg.departureMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const delayMins = Math.max(0, Math.round(liveOverlay?.delayMinutes ?? 0));
  const actualDepParsed = liveOverlay?.actualDepTime
    ? parseTimeToMinutes(liveOverlay.actualDepTime)
    : null;
  const adjustedDepMins =
    actualDepParsed !== null
      ? actualDepParsed
      : (baseDepMins + delayMins) % MINUTES_PER_DAY;
  const adjustedArrMins = adjustedDepMins + Math.max(1, leg.durationMinutes);
  const originLabel = liveOverlay?.originCode?.trim() || leg.fromCode;
  const formattedDep = formatClockTime(adjustedDepMins, timeFormat);
  const delaySuffix = delayMins > 0 ? ` · Delayed ${delayMins}m` : '';

  if (wrappedSim < adjustedDepMins) {
    return {
      kind: 'UPCOMING',
      hasDeparted: false,
      label: `Departs ${originLabel} at ${formattedDep}${delaySuffix}`,
    };
  }
  if (wrappedSim < adjustedArrMins) {
    return {
      kind: 'EN_ROUTE',
      hasDeparted: true,
      label:
        delayMins > 0
          ? `Left ${originLabel} at ${formattedDep}${delaySuffix}`
          : `Left ${originLabel} at ${formattedDep} · En route`,
    };
  }
  return {
    kind: 'DEPARTED',
    hasDeparted: true,
    label: `Left ${originLabel} at ${formattedDep}${delaySuffix}`,
  };
}

export function parseIsoDateToWeekday(isoDate: string | null | undefined): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((isoDate ?? '').trim());
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date.getDay();
}

export function formatJourneyDateDisplay(isoDate: string | null | undefined): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((isoDate ?? '').trim());
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  const dayName = WEEKDAY_SHORT_NAMES[date.getDay()];
  const monthName = MONTH_SHORT_NAMES[date.getMonth()];
  return `${dayName}, ${day} ${monthName} ${year}`;
}

export function doesTrainRunOnWeekday(
  runningDays: readonly number[] | undefined,
  weekday: number | null
): boolean {
  if (weekday === null || !runningDays || runningDays.length === 0) {
    return true;
  }
  return runningDays.includes(weekday);
}

export function formatRunningDaysBadge(
  runningDays: readonly number[] | undefined,
  selectedWeekday: number | null
): string {
  if (!runningDays || runningDays.length === 0 || runningDays.length >= 7) {
    return 'Daily';
  }
  if (selectedWeekday !== null && runningDays.includes(selectedWeekday)) {
    return `Runs on ${WEEKDAY_SHORT_NAMES[selectedWeekday]}`;
  }
  const labels = runningDays
    .map((d) => WEEKDAY_SHORT_NAMES[d])
    .filter((label): label is (typeof WEEKDAY_SHORT_NAMES)[number] => Boolean(label));
  return labels.length > 0 ? `Runs ${labels.join('/')}` : 'Daily';
}

export interface PanIndiaTransferRoute {
  id: string;
  transferCode: string;
  transferName: string;
  leg1: PanIndiaLegMatch;
  leg2: PanIndiaLegMatch;
  totalDistanceKm: number;
  waitMinutes: number;
  waitFormatted: string;
  totalDurationMinutes: number;
  totalDurationFormatted: string;
}

export interface PanIndiaRouteSearchResult {
  fromCodes: string[];
  toCodes: string[];
  directMatches: PanIndiaLegMatch[];
  transferMatches: PanIndiaTransferRoute[];
}

export interface ParsedOriginDestinationQuery {
  fromQuery: string;
  toQuery: string;
}

const STATION_BY_CODE = new Map<string, PanIndiaStationEntry>(
  PAN_INDIA_STATIONS.map((s) => [s.code, s])
);

const CORRIDOR_BY_ID = new Map<string, CompactPanIndiaCorridor>(PAN_INDIA_CORRIDORS);

const CORRIDORS_BY_STATION = new Map<
  string,
  { corridorId: string; corridor: CompactPanIndiaCorridor; stationIdx: number }[]
>();

for (const [corridorId, corridor] of PAN_INDIA_CORRIDORS) {
  const stationCodes = corridor[5];
  for (let idx = 0; idx < stationCodes.length; idx++) {
    const code = stationCodes[idx]!;
    const list = CORRIDORS_BY_STATION.get(code);
    const entry = { corridorId, corridor, stationIdx: idx };
    if (list) {
      list.push(entry);
    } else {
      CORRIDORS_BY_STATION.set(code, [entry]);
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchesWholeWord(text: string, term: string): boolean {
  const clean = term.trim();
  if (!clean) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(clean)}(?:$|[^a-z0-9])`, 'i');
  return re.test(text);
}

export function resolveCityStateAliasCodes(query: string): readonly string[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return [];
  return CITY_STATE_STATION_ALIASES[clean] ?? [];
}

/**
 * Word-boundary and city/state alias-aware matcher for corridor and train search.
 * Prevents false positives such as "Goa" matching "Goalpara" while mapping city names
 * like "Bangalore" or "Goa" to their serving station codes.
 */
export function matchesCorridorOrTrainSearch(
  searchableTexts: readonly string[],
  corridorStationCodes: readonly string[] | undefined,
  query: string
): boolean {
  const trimmed = query.trim();
  const q = trimmed.toLowerCase();
  if (!q) return false;

  const isExplicitAllCapsCode =
    trimmed.length >= 2 && trimmed === trimmed.toUpperCase() && /^[A-Z0-9]+$/.test(trimmed);

  const aliasCodes = CITY_STATE_STATION_ALIASES[q];
  if (aliasCodes && !isExplicitAllCapsCode) {
    if (corridorStationCodes?.some((code) => aliasCodes.includes(code))) {
      return true;
    }
    return searchableTexts.some((text) => matchesWholeWord(text, q));
  }

  const upperCode = q.toUpperCase();
  if (corridorStationCodes?.includes(upperCode)) {
    return true;
  }

  if (aliasCodes) {
    if (corridorStationCodes?.some((code) => aliasCodes.includes(code))) {
      return true;
    }
    return searchableTexts.some((text) => matchesWholeWord(text, q));
  }

  if (/^[a-z]+$/i.test(q) && q.length <= 3) {
    return searchableTexts.some((text) => matchesWholeWord(text, q));
  }

  if (/^[a-z]+$/i.test(q) && q.length === 4) {
    const startRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(q)}`, 'i');
    return searchableTexts.some((text) => startRe.test(text));
  }

  return searchableTexts.some((text) => text.toLowerCase().includes(q));
}

export function getRunDayLabel(dayOffset: RunDayOffset): string {
  return RUN_DAY_OPTIONS.find((opt) => opt.dayOffset === dayOffset)?.label ?? 'Today';
}

export function formatDurationMinutes(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function formatMinutesClock(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Strips combobox suffixes like `SBC — KSR Bengaluru City` down to `SBC` and resolves
 * station codes, city/state aliases, or station names across all 338 corridors.
 */
export function resolveStationQueryCodes(query: string): string[] {
  const raw = query.trim();
  if (!raw) return [];

  const comboboxCode = /^([A-Z0-9]{2,6})\s+[—–-]\s+/.exec(raw);
  if (comboboxCode?.[1]) {
    const candidate = comboboxCode[1].toUpperCase();
    if (STATION_BY_CODE.has(candidate)) {
      return [candidate];
    }
  }

  const upper = raw.toUpperCase();
  const lower = raw.toLowerCase();
  const isExplicitAllCapsCode =
    raw.length >= 2 && raw === upper && /^[A-Z0-9]+$/.test(raw);

  const aliasCodes = CITY_STATE_STATION_ALIASES[lower];
  if (aliasCodes && (!isExplicitAllCapsCode || !STATION_BY_CODE.has(upper))) {
    const active = aliasCodes.filter((code) => STATION_BY_CODE.has(code));
    if (active.length > 0) return active;
  }

  if (STATION_BY_CODE.has(upper)) {
    return [upper];
  }

  const wholeWordMatches: string[] = [];
  const prefixMatches: string[] = [];
  const substringMatches: string[] = [];

  const safeStartRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(lower)}`, 'i');

  for (const st of PAN_INDIA_STATIONS) {
    const nameLower = st.name.toLowerCase();
    if (nameLower === lower) {
      return [st.code];
    }
    if (matchesWholeWord(st.name, lower)) {
      wholeWordMatches.push(st.code);
    } else if (lower.length >= 2 && (st.code.toLowerCase().startsWith(lower) || safeStartRe.test(st.name))) {
      prefixMatches.push(st.code);
    } else if (lower.length >= 4 && nameLower.includes(lower)) {
      substringMatches.push(st.code);
    }
  }

  const combined = [...wholeWordMatches, ...prefixMatches, ...substringMatches];
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const code of combined) {
    if (!seen.has(code)) {
      seen.add(code);
      deduped.push(code);
    }
  }
  deduped.sort((a, b) => {
    const aJcn = STATION_BY_CODE.get(a)?.isJunction ? 0 : 1;
    const bJcn = STATION_BY_CODE.get(b)?.isJunction ? 0 : 1;
    if (aJcn !== bJcn) return aJcn - bJcn;
    return a.localeCompare(b);
  });
  return deduped.slice(0, 12);
}

export function getStationSuggestions(query: string, limit = 16): PanIndiaStationEntry[] {
  const clean = query.trim();
  if (!clean) {
    return [];
  }
  const codes = resolveStationQueryCodes(clean);
  const out: PanIndiaStationEntry[] = [];
  for (const code of codes) {
    const entry = STATION_BY_CODE.get(code);
    if (entry) out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

export function parseOriginDestinationQuery(
  query: string
): ParsedOriginDestinationQuery | null {
  const match = /^\s*(.+?)\s+(?:to|->|=>|↔)\s+(.+?)\s*$/i.exec(query);
  if (!match?.[1] || !match[2]) return null;
  const fromQuery = match[1].trim();
  const toQuery = match[2].trim();
  if (!fromQuery || !toQuery) return null;
  return { fromQuery, toQuery };
}

function resolveCompactTrainStops(
  stops: CompactPanIndiaTrain[4]
): { stationIdx: number; depMinutes: number; arrMinutes: number; dep: string | null; arr: string | null; platform?: number }[] {
  let dayOffsetMins = 0;
  let prevAnchor = -1;
  return stops.map((stop, idx) => {
    const [stationIdx, dep, arr, platform] = stop;
    const rawArr = arr !== null ? parseTimeToMinutes(arr) : null;
    const rawDep = dep !== null ? parseTimeToMinutes(dep) : null;

    let arrMinutes: number;
    if (rawArr !== null) {
      let candidate = rawArr + dayOffsetMins;
      while (prevAnchor >= 0 && candidate < prevAnchor) {
        dayOffsetMins += MINUTES_PER_DAY;
        candidate += MINUTES_PER_DAY;
      }
      arrMinutes = candidate;
    } else if (rawDep !== null) {
      let candidate = rawDep + dayOffsetMins;
      while (prevAnchor >= 0 && candidate < prevAnchor) {
        dayOffsetMins += MINUTES_PER_DAY;
        candidate += MINUTES_PER_DAY;
      }
      arrMinutes = candidate;
    } else {
      arrMinutes = Math.max(0, prevAnchor);
    }

    let depMinutes: number;
    if (rawDep !== null) {
      let candidate = rawDep + dayOffsetMins;
      while (candidate < arrMinutes) {
        dayOffsetMins += MINUTES_PER_DAY;
        candidate += MINUTES_PER_DAY;
      }
      depMinutes = candidate;
    } else {
      depMinutes = arrMinutes;
    }

    prevAnchor = idx === 0 ? depMinutes : Math.max(arrMinutes, depMinutes);
    return { stationIdx, depMinutes, arrMinutes, dep, arr, platform };
  });
}

function resolveCorridorLegMatches(
  corridorId: string,
  corridor: CompactPanIndiaCorridor,
  fromCode: string,
  toCode: string,
  runningDaysByTrain?: Readonly<Record<string, readonly number[]>>
): PanIndiaLegMatch[] {
  const [corridorNumber, shortLabel, corridorName, , corridorDistanceKm, stationCodes, distancesKm, trains] =
    corridor;
  const fromCorridorIdx = stationCodes.indexOf(fromCode);
  const toCorridorIdx = stationCodes.indexOf(toCode);
  if (fromCorridorIdx < 0 || toCorridorIdx < 0 || fromCorridorIdx === toCorridorIdx) {
    return [];
  }

  const wantedDir: TrainDirection = fromCorridorIdx < toCorridorIdx ? 'DOWN' : 'UP';
  const fromDistKm = distancesKm[fromCorridorIdx] ?? 0;
  const toDistKm = distancesKm[toCorridorIdx] ?? 0;
  const legDistanceKm = Math.max(1, Math.round(Math.abs(toDistKm - fromDistKm)));
  const fromName = STATION_BY_CODE.get(fromCode)?.name ?? fromCode;
  const toName = STATION_BY_CODE.get(toCode)?.name ?? toCode;

  const matches: PanIndiaLegMatch[] = [];

  for (const train of trains) {
    const [trainNumber, trainName, category, direction, rawStops, tupleRunningDays] = train;
    const runningDays = tupleRunningDays ?? runningDaysByTrain?.[trainNumber];
    if (direction !== wantedDir || rawStops.length < 2) continue;

    const resolvedStops = resolveCompactTrainStops(rawStops);
    const firstStop = resolvedStops[0]!;
    const lastStop = resolvedStops[resolvedStops.length - 1]!;

    const exactFromStopIdx = resolvedStops.findIndex((s) => s.stationIdx === fromCorridorIdx);
    const exactToStopIdx = resolvedStops.findIndex((s) => s.stationIdx === toCorridorIdx);

    let departureMinutes: number;
    let arrivalMinutes: number;
    let departureTime: string;
    let arrivalTime: string;
    let haltsInBetween = 0;
    let fromPlatform: number | undefined;
    let toPlatform: number | undefined;

    if (exactFromStopIdx >= 0 && exactToStopIdx >= 0 && exactFromStopIdx < exactToStopIdx) {
      const fStop = resolvedStops[exactFromStopIdx]!;
      const tStop = resolvedStops[exactToStopIdx]!;
      departureMinutes = fStop.depMinutes;
      arrivalMinutes = tStop.arrMinutes;
      departureTime = fStop.dep ?? fStop.arr ?? formatMinutesClock(departureMinutes);
      arrivalTime = tStop.arr ?? tStop.dep ?? formatMinutesClock(arrivalMinutes);
      haltsInBetween = Math.max(0, exactToStopIdx - exactFromStopIdx - 1);
      fromPlatform = fStop.platform;
      toPlatform = tStop.platform;
    } else {
      const minSpan = Math.min(firstStop.stationIdx, lastStop.stationIdx);
      const maxSpan = Math.max(firstStop.stationIdx, lastStop.stationIdx);
      if (
        fromCorridorIdx < minSpan ||
        fromCorridorIdx > maxSpan ||
        toCorridorIdx < minSpan ||
        toCorridorIdx > maxSpan
      ) {
        continue;
      }

      const interpolateAtIdx = (targetIdx: number): { mins: number; time: string; pf?: number } => {
        const exact = resolvedStops.find((s) => s.stationIdx === targetIdx);
        if (exact) {
          const mins = targetIdx === fromCorridorIdx ? exact.depMinutes : exact.arrMinutes;
          const time =
            targetIdx === fromCorridorIdx
              ? (exact.dep ?? exact.arr ?? formatMinutesClock(mins))
              : (exact.arr ?? exact.dep ?? formatMinutesClock(mins));
          return { mins, time, pf: exact.platform };
        }
        const totalSpanKm = Math.max(
          1,
          Math.abs((distancesKm[lastStop.stationIdx] ?? 0) - (distancesKm[firstStop.stationIdx] ?? 0))
        );
        const targetOffsetKm = Math.abs(
          (distancesKm[targetIdx] ?? 0) - (distancesKm[firstStop.stationIdx] ?? 0)
        );
        const ratio = Math.min(1, Math.max(0, targetOffsetKm / totalSpanKm));
        const mins = Math.round(
          firstStop.depMinutes + (lastStop.arrMinutes - firstStop.depMinutes) * ratio
        );
        return { mins, time: formatMinutesClock(mins) };
      };

      const startInterp = interpolateAtIdx(fromCorridorIdx);
      const endInterp = interpolateAtIdx(toCorridorIdx);
      departureMinutes = startInterp.mins;
      arrivalMinutes = Math.max(startInterp.mins + 1, endInterp.mins);
      departureTime = startInterp.time;
      arrivalTime = endInterp.time;
      fromPlatform = startInterp.pf;
      toPlatform = endInterp.pf;
      haltsInBetween = resolvedStops.filter((s) =>
        direction === 'DOWN'
          ? s.stationIdx > fromCorridorIdx && s.stationIdx < toCorridorIdx
          : s.stationIdx < fromCorridorIdx && s.stationIdx > toCorridorIdx
      ).length;
    }

    const durationMinutes = Math.max(1, arrivalMinutes - departureMinutes);
    const dayShift =
      Math.floor(arrivalMinutes / MINUTES_PER_DAY) -
      Math.floor(departureMinutes / MINUTES_PER_DAY);

    matches.push({
      corridorId,
      corridorNumber,
      corridorName,
      corridorShortLabel: shortLabel,
      corridorDistanceKm,
      trainNumber,
      name: trainName,
      category,
      direction,
      fromCode,
      fromName,
      toCode,
      toName,
      departureTime,
      arrivalTime,
      departureMinutes,
      arrivalMinutes,
      durationMinutes,
      durationFormatted: formatDurationMinutes(durationMinutes),
      dayShift,
      haltsInBetween,
      distanceKm: legDistanceKm,
      runningDays,
      fromPlatform,
      toPlatform,
    });
  }

  matches.sort((a, b) => a.departureMinutes - b.departureMinutes);
  return matches;
}

/**
 * Pan-India route finder across all 339 corridors:
 * 1. Direct match first across any corridor in either DOWN or UP direction.
 * 2. 1-transfer fallback via shared junction stations when no direct corridor connects origin and destination.
 * Optionally filters by local `journeyDate` (ISO YYYY-MM-DD), treating trains without `runningDays` as Daily.
 */
export function searchPanIndiaRoutes(
  fromQuery: string,
  toQuery: string,
  options?: SearchPanIndiaRoutesOptions
): PanIndiaRouteSearchResult {
  const fromCodes = resolveStationQueryCodes(fromQuery);
  const toCodes = resolveStationQueryCodes(toQuery);

  if (fromCodes.length === 0 || toCodes.length === 0) {
    return { fromCodes, toCodes, directMatches: [], transferMatches: [] };
  }

  const selectedWeekday = parseIsoDateToWeekday(options?.journeyDate);
  const todayIso = options?.todayIsoDate ?? getLocalTodayIsoDate();
  const isTodayJourney = Boolean(
    options?.journeyDate && options.journeyDate.trim() === todayIso
  );
  const simTimeMinutes =
    isTodayJourney &&
    options?.currentTimeMinutes !== undefined &&
    Number.isFinite(options.currentTimeMinutes)
      ? options.currentTimeMinutes
      : null;
  const corridorsCatalog = options?.corridorsOverride ?? PAN_INDIA_CORRIDORS;
  const corridorByIdMap = options?.corridorsOverride
    ? new Map<string, CompactPanIndiaCorridor>(corridorsCatalog)
    : CORRIDOR_BY_ID;

  let corridorsByStationMap = CORRIDORS_BY_STATION;
  if (options?.corridorsOverride) {
    corridorsByStationMap = new Map();
    for (const [cid, corridor] of corridorsCatalog) {
      const sCodes = corridor[5];
      for (let idx = 0; idx < sCodes.length; idx++) {
        const code = sCodes[idx]!;
        const list = corridorsByStationMap.get(code);
        const item = { corridorId: cid, corridor, stationIdx: idx };
        if (list) list.push(item);
        else corridorsByStationMap.set(code, [item]);
      }
    }
  }

  const fromRank = new Map(fromCodes.map((c, idx) => [c, idx]));
  const toRank = new Map(toCodes.map((c, idx) => [c, idx]));

  const directRaw: { match: PanIndiaLegMatch; score: number }[] = [];
  const seenDirect = new Set<string>();

  for (const [corridorId, corridor] of corridorsCatalog) {
    const stationCodes = corridor[5];
    const corridorFrom = fromCodes.filter((c) => stationCodes.includes(c));
    if (corridorFrom.length === 0) continue;
    const corridorTo = toCodes.filter((c) => stationCodes.includes(c));
    if (corridorTo.length === 0) continue;

    for (const fCode of corridorFrom) {
      for (const tCode of corridorTo) {
        if (fCode === tCode) continue;
        const legs = resolveCorridorLegMatches(
          corridorId,
          corridor,
          fCode,
          tCode,
          options?.runningDaysByTrain
        );
        for (const leg of legs) {
          if (!doesTrainRunOnWeekday(leg.runningDays, selectedWeekday)) continue;
          const key = `${leg.corridorId}:${leg.trainNumber}:${leg.fromCode}:${leg.toCode}`;
          if (seenDirect.has(key)) continue;
          seenDirect.add(key);

          const activeBonus = options?.activeCorridorId === leg.corridorId ? -5 : 0;
          const aliasScore = (fromRank.get(fCode) ?? 10) * 4 + (toRank.get(tCode) ?? 10) * 4;
          const score = activeBonus + aliasScore + leg.distanceKm * 0.01;
          directRaw.push({ match: leg, score });
        }
      }
    }
  }

  if (directRaw.length > 0) {
    directRaw.sort((a, b) => {
      if (simTimeMinutes !== null) {
        const aDep = getLegDepartureStatus(a.match, simTimeMinutes).hasDeparted ? 1 : 0;
        const bDep = getLegDepartureStatus(b.match, simTimeMinutes).hasDeparted ? 1 : 0;
        if (aDep !== bDep) return aDep - bDep;
      }
      if (Math.abs(a.score - b.score) > 0.5) return a.score - b.score;
      return a.match.departureMinutes - b.match.departureMinutes;
    });
    return {
      fromCodes,
      toCodes,
      directMatches: directRaw.slice(0, 48).map((x) => x.match),
      transferMatches: [],
    };
  }

  // 1-Transfer fallback via shared junction/interchange stations
  const leg1CorridorMap = new Map<string, Set<string>>();
  for (const fCode of fromCodes) {
    for (const hit of corridorsByStationMap.get(fCode) ?? []) {
      const set = leg1CorridorMap.get(hit.corridorId) ?? new Set<string>();
      set.add(fCode);
      leg1CorridorMap.set(hit.corridorId, set);
    }
  }

  const leg2CorridorMap = new Map<string, Set<string>>();
  for (const tCode of toCodes) {
    for (const hit of corridorsByStationMap.get(tCode) ?? []) {
      const set = leg2CorridorMap.get(hit.corridorId) ?? new Set<string>();
      set.add(tCode);
      leg2CorridorMap.set(hit.corridorId, set);
    }
  }

  const transferCandidates: { route: PanIndiaTransferRoute; rankScore: number }[] = [];
  const seenTransferPair = new Set<string>();

  for (const [c1Id, fSet] of leg1CorridorMap) {
    const c1 = corridorByIdMap.get(c1Id);
    if (!c1) continue;
    const c1Codes = c1[5];

    for (const [c2Id, tSet] of leg2CorridorMap) {
      if (c1Id === c2Id) continue;
      const c2 = corridorByIdMap.get(c2Id);
      if (!c2) continue;
      const c2CodeSet = new Set(c2[5]);

      const sharedStations = c1Codes.filter(
        (code) => c2CodeSet.has(code) && !fromRank.has(code) && !toRank.has(code)
      );
      if (sharedStations.length === 0) continue;

      for (const transferCode of sharedStations) {
        const transferInfo = STATION_BY_CODE.get(transferCode);
        const isJunctionPenalty = transferInfo?.isJunction ? 0 : 120;

        for (const fCode of fSet) {
          if (fCode === transferCode) continue;
          const leg1List = resolveCorridorLegMatches(
            c1Id,
            c1,
            fCode,
            transferCode,
            options?.runningDaysByTrain
          ).filter((leg) => doesTrainRunOnWeekday(leg.runningDays, selectedWeekday));
          if (leg1List.length === 0) continue;

          for (const tCode of tSet) {
            if (tCode === transferCode || tCode === fCode) continue;
            const leg2List = resolveCorridorLegMatches(
              c2Id,
              c2,
              transferCode,
              tCode,
              options?.runningDaysByTrain
            );
            if (leg2List.length === 0) continue;

            const pairKey = `${c1Id}:${fCode}->${transferCode}->${c2Id}:${tCode}`;
            if (seenTransferPair.has(pairKey)) continue;
            seenTransferPair.add(pairKey);

            // Pick best synchronized connection (min realistic wait >= 20 mins) matching operating weekdays
            let bestLeg1: PanIndiaLegMatch | null = null;
            let bestLeg2: PanIndiaLegMatch | null = null;
            let bestWait = Number.POSITIVE_INFINITY;

            for (const l1 of leg1List) {
              const l1ArrMod = ((l1.arrivalMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
              const l1ArrDayOffset = Math.floor(l1.arrivalMinutes / MINUTES_PER_DAY);
              for (const l2 of leg2List) {
                const l2DepMod = ((l2.departureMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
                let wait = (l2DepMod - l1ArrMod + MINUTES_PER_DAY) % MINUTES_PER_DAY;
                if (wait < 20) wait += MINUTES_PER_DAY;
                const layoverRolloverDays = Math.floor((l1ArrMod + wait) / MINUTES_PER_DAY);
                const leg2ExpectedWeekday =
                  selectedWeekday !== null
                    ? (selectedWeekday + l1ArrDayOffset + layoverRolloverDays) % 7
                    : null;
                if (!doesTrainRunOnWeekday(l2.runningDays, leg2ExpectedWeekday)) {
                  continue;
                }
                if (wait < bestWait) {
                  bestWait = wait;
                  bestLeg1 = l1;
                  bestLeg2 = l2;
                }
              }
            }

            if (!bestLeg1 || !bestLeg2) continue;

            const totalDistanceKm = bestLeg1.distanceKm + bestLeg2.distanceKm;
            const totalDurationMinutes =
              bestLeg1.durationMinutes + bestWait + bestLeg2.durationMinutes;
            const aliasPriority =
              (fromRank.get(fCode) ?? 10) * 60 + (toRank.get(tCode) ?? 10) * 40;
            const corridorSpanKm =
              bestLeg1.corridorDistanceKm + bestLeg2.corridorDistanceKm;
            const rankScore =
              isJunctionPenalty +
              aliasPriority +
              totalDistanceKm * 0.5 +
              corridorSpanKm * 0.04 +
              bestWait * 0.02;

            transferCandidates.push({
              rankScore,
              route: {
                id: `${pairKey}:${bestLeg1.trainNumber}+${bestLeg2.trainNumber}`,
                transferCode,
                transferName: transferInfo?.name ?? transferCode,
                leg1: bestLeg1,
                leg2: bestLeg2,
                totalDistanceKm,
                waitMinutes: bestWait,
                waitFormatted: formatDurationMinutes(bestWait),
                totalDurationMinutes,
                totalDurationFormatted: formatDurationMinutes(totalDurationMinutes),
              },
            });
          }
        }
      }
    }
  }

  transferCandidates.sort((a, b) => {
    if (simTimeMinutes !== null) {
      const aDep = getLegDepartureStatus(a.route.leg1, simTimeMinutes).hasDeparted ? 1 : 0;
      const bDep = getLegDepartureStatus(b.route.leg1, simTimeMinutes).hasDeparted ? 1 : 0;
      if (aDep !== bDep) return aDep - bDep;
    }
    return a.rankScore - b.rankScore;
  });

  // Keep best route per corridor-pair + transfer hub to avoid repetitive clutter
  const dedupedTransfers: PanIndiaTransferRoute[] = [];
  const seenHubCorridors = new Set<string>();
  for (const item of transferCandidates) {
    const key = `${item.route.leg1.corridorId}:${item.route.transferCode}:${item.route.leg2.corridorId}:${item.route.leg2.toCode}`;
    if (seenHubCorridors.has(key)) continue;
    seenHubCorridors.add(key);
    dedupedTransfers.push(item.route);
    if (dedupedTransfers.length >= 24) break;
  }

  return {
    fromCodes,
    toCodes,
    directMatches: [],
    transferMatches: dedupedTransfers,
  };
}

/**
 * Mode A — Station-to-Station Search (single-corridor Train[]):
 * Filters trains calling at both `fromStationCode` and `toStationCode` in that travel order,
 * returning departure/arrival times, platform numbers, and total journey duration sorted by departure.
 */
export function searchTrainsBetweenStations(
  trains: Train[],
  fromStationCode: string,
  toStationCode: string
): StationSearchMatch[] {
  const from = fromStationCode.trim().toUpperCase();
  const to = toStationCode.trim().toUpperCase();
  if (!from || !to || from === to) return [];

  const matches: StationSearchMatch[] = [];

  for (const train of trains) {
    const fromIdx = train.stops.findIndex((s) => s.stationCode.toUpperCase() === from);
    const toIdx = train.stops.findIndex((s) => s.stationCode.toUpperCase() === to);
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= toIdx) continue;

    const resolved = resolveScheduleTimeline(train.stops);
    const fromResolved = resolved[fromIdx];
    const toResolved = resolved[toIdx];
    const fromStop = train.stops[fromIdx];
    const toStop = train.stops[toIdx];
    if (!fromResolved || !toResolved || !fromStop || !toStop) continue;

    const durationMinutes = Math.max(0, toResolved.arrMinutes - fromResolved.depMinutes);
    const dayShift =
      Math.floor(toResolved.arrMinutes / MINUTES_PER_DAY) -
      Math.floor(fromResolved.depMinutes / MINUTES_PER_DAY);

    matches.push({
      train,
      trainNumber: train.trainNumber,
      name: train.name,
      category: train.category,
      direction: train.direction,
      fromCode: fromStop.stationCode,
      toCode: toStop.stationCode,
      departureTime: fromStop.dep ?? fromStop.arr ?? '--:--',
      arrivalTime: toStop.arr ?? toStop.dep ?? '--:--',
      departureMinutes: fromResolved.depMinutes,
      arrivalMinutes: toResolved.arrMinutes,
      durationMinutes,
      durationFormatted: formatDurationMinutes(durationMinutes),
      dayShift,
      haltsInBetween: Math.max(0, toIdx - fromIdx - 1),
      fromPlatform: fromStop.platform,
      toPlatform: toStop.platform,
    });
  }

  matches.sort((a, b) => a.departureMinutes - b.departureMinutes);
  return matches;
}

/**
 * Mode B — Direct Train Search:
 * Matches trains by number (exact matches ranked first) or word/alias-aware name match.
 */
export function searchTrainsByQuery(trains: Train[], query: string): Train[] {
  const q = query.trim().toLowerCase();
  if (!q) return trains;

  const exactNum: Train[] = [];
  const prefixNum: Train[] = [];
  const substringMatches: Train[] = [];

  for (const train of trains) {
    const numLower = train.trainNumber.toLowerCase();

    if (numLower === q) {
      exactNum.push(train);
    } else if (numLower.startsWith(q)) {
      prefixNum.push(train);
    } else if (
      numLower.includes(q) ||
      matchesCorridorOrTrainSearch(
        [train.name],
        train.stops.map((s) => s.stationCode),
        q
      )
    ) {
      substringMatches.push(train);
    }
  }

  return [...exactNum, ...prefixNum, ...substringMatches];
}

/**
 * Resolves a train's start-day metadata (`Yesterday`, `Today`, `Tomorrow`) and run lifecycle
 * status (`LIVE`, `COMPLETED`, or `SCHEDULED`), disambiguating overnight/multi-day runs cleanly.
 */
export function resolveTrainRunMetadata(
  train: Train,
  dayOffset: RunDayOffset,
  corridorClockMins = 9 * 60
): DirectTrainRunResolution {
  const resolved = resolveScheduleTimeline(train.stops);
  const first = resolved[0];
  const last = resolved[resolved.length - 1];
  const firstRaw = train.stops[0];
  const lastRaw = train.stops[train.stops.length - 1];
  const spansMidnight = Boolean(last && last.arrMinutes >= MINUTES_PER_DAY);

  let runStatus: DirectTrainRunResolution['runStatus'] = 'LIVE';
  if (dayOffset === 1) {
    runStatus = 'SCHEDULED';
  } else if (dayOffset === -1) {
    // Yesterday's overnight train stays live if current time-of-day is before its post-midnight arrival
    const normalizedClock =
      ((corridorClockMins % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const postMidnightArr = last ? last.arrMinutes - MINUTES_PER_DAY : -1;
    if (spansMidnight && normalizedClock <= postMidnightArr) {
      runStatus = 'LIVE';
    } else {
      runStatus = 'COMPLETED';
    }
  }

  return {
    train,
    dayOffset,
    runDayLabel: getRunDayLabel(dayOffset),
    runStatus,
    spansMidnight,
    originCode: first?.stationCode ?? '---',
    destinationCode: last?.stationCode ?? '---',
    scheduledDep: firstRaw?.dep ?? firstRaw?.arr ?? '--:--',
    scheduledArr: lastRaw?.arr ?? lastRaw?.dep ?? '--:--',
  };
}

export interface SearchRealTimetableOptions {
  activeCorridorId?: string;
  journeyDate?: string;
  todayIsoDate?: string;
  currentTimeMinutes?: number;
  corridorsOverride?: readonly (readonly [string, CompactPanIndiaCorridor])[];
  stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null;
}

export interface RealTimetableRouteMatch extends PanIndiaLegMatch {
  dataSource: 'REAL_TIMETABLE';
  trainType?: string;
  matchedCorridorStopCount: number;
  realStops: readonly RealTrainStopTuple[];
  realTrain: RealTrain;
  /** True when timetable/metadata came from a live railway API response rather than static realTrains.json */
  isLiveTimetable?: boolean;
  /** True when a full live route replaced mismatched local endpoints/corridor (reassigned train number takeover) */
  liveFullRouteTakeover?: boolean;
  /** True when a live API response returned mismatched endpoints WITHOUT a full stop list */
  liveEndpointMismatch?: boolean;
  /** Summary of the mismatched live train (e.g., "Sabari Superfast Express (TVC → SC)") when `liveEndpointMismatch` is true */
  liveReassignedRoute?: string;
  /** Human-readable mismatch/unverified warning when a partial live payload was blocked from overlaying local stops */
  liveMismatchWarning?: string;
}

export interface RealTimetableRouteSearchResult {
  fromCodes: string[];
  toCodes: string[];
  directMatches: RealTimetableRouteMatch[];
  source: 'REAL_TIMETABLE';
}

export interface MappedCorridorSummary {
  corridorId: string;
  corridorNumber: number;
  corridorName: string;
  corridorShortLabel: string;
  corridorDistanceKm: number;
  direction: TrainDirection;
  matchedCorridorStopCount: number;
  score: number;
}

export function inferRealTrainCategory(
  type?: string,
  name?: string,
  _number?: string
): TrainCategory {
  const combined = `${type ?? ''} ${name ?? ''}`.toUpperCase();
  if (combined.includes('VANDE BHARAT') || /\bVB\b/.test(combined)) {
    return 'Vande Bharat';
  }
  if (
    combined.includes('JAN SHATABDI') ||
    combined.includes('SHATABDI') ||
    /\bSHT\b/.test(combined) ||
    /\bJS\b/.test(combined)
  ) {
    return 'Shatabdi';
  }
  if (
    combined.includes('INTERCITY') ||
    combined.includes('PINAKINI') ||
    combined.includes('LALBAGH') ||
    combined.includes('BRINDAVAN') ||
    /\bIC\b/.test(combined)
  ) {
    return 'Intercity';
  }
  return 'Mail/Express';
}

/**
 * Explicit same-complex suburban/terminal station code aliases used ONLY for corridor anchor
 * and distanceKm lookups — preserving the passenger-facing `stationCode` in UI and stops
 * (e.g., `MASS` stays displayed as `MASS` "Chennai Central Suburban" while anchoring onto `MAS`).
 */
export const CORRIDOR_TERMINAL_STATION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  MASS: ['MAS'],
  CSTM: ['CSMT'],
  CSMT: ['CSTM'],
  KSR: ['SBC'],
  SBC: ['KSR'],
  MMCT: ['BCT'],
  BCT: ['MMCT'],
  KCVL: ['TVCN'],
  ALD: ['PRYJ'],
  PRYJ: ['ALD'],
  MGS: ['DDU'],
  DDU: ['MGS'],
  JHS: ['VGLJ'],
  VGLJ: ['JHS'],
  BSBS: ['BNRS'],
  BNRS: ['BSBS'],
};

/**
 * Resolves a stop's station code to a matching corridor station code via direct lookup first,
 * then explicit same-complex terminal aliases (`CORRIDOR_TERMINAL_STATION_ALIASES`).
 */
export function resolveCorridorAnchorCode(
  stationCode: string,
  hasCode: (candidate: string) => boolean
): string | null {
  const upper = stationCode.trim().toUpperCase();
  if (!upper) return null;
  if (hasCode(upper)) return upper;
  const aliases = CORRIDOR_TERMINAL_STATION_ALIASES[upper];
  if (aliases) {
    for (const alias of aliases) {
      if (hasCode(alias)) return alias;
    }
  }
  return null;
}

function longestOrderedOverlapCount(
  stops: readonly RealTrainStopTuple[],
  corridorIndexByCode: ReadonlyMap<string, number>,
  ascending: boolean
): number {
  const indices: number[] = [];
  for (const s of stops) {
    const resolvedCode = resolveCorridorAnchorCode(s[0], (c) => corridorIndexByCode.has(c));
    const idx = resolvedCode ? corridorIndexByCode.get(resolvedCode) : undefined;
    if (idx !== undefined) {
      indices.push(ascending ? idx : -idx);
    }
  }
  if (indices.length === 0) return 0;

  // Compute Longest Non-Decreasing / Strictly Increasing Subsequence length (O(k^2), k <= ~40)
  const dp = new Array<number>(indices.length).fill(1);
  let best = 1;
  for (let i = 1; i < indices.length; i++) {
    for (let j = 0; j < i; j++) {
      if (indices[j]! < indices[i]! && dp[j]! + 1 > dp[i]!) {
        dp[i] = dp[j]! + 1;
      }
    }
    if (dp[i]! > best) best = dp[i]!;
  }
  return best;
}

/**
 * Maps a real Indian Railways train onto the best overlapping 3D corridor in `CORRIDOR_REGISTRY`
 * by counting monotonically ordered station overlaps on the queried segment and full route.
 */
export function mapRealTrainToBestCorridor(
  stops: readonly RealTrainStopTuple[],
  fromStopIdx: number,
  toStopIdx: number,
  activeCorridorId?: string,
  corridorsOverride?: readonly (readonly [string, CompactPanIndiaCorridor])[]
): MappedCorridorSummary {
  const corridorsCatalog = corridorsOverride ?? PAN_INDIA_CORRIDORS;
  const safeFromIdx = Math.max(0, Math.min(stops.length - 1, fromStopIdx));
  const safeToIdx = Math.max(safeFromIdx, Math.min(stops.length - 1, toStopIdx));
  const legStops = stops.slice(safeFromIdx, safeToIdx + 1);
  const fromCode = legStops[0]?.[0] ?? '';
  const toCode = legStops[legStops.length - 1]?.[0] ?? '';

  let best: MappedCorridorSummary | null = null;

  for (const [corridorId, corridor] of corridorsCatalog) {
    const [corridorNumber, shortLabel, corridorName, , corridorDistanceKm, stationCodes] =
      corridor;
    const indexMap = new Map<string, number>();
    stationCodes.forEach((code, idx) => indexMap.set(code, idx));

    const fromAnchor = resolveCorridorAnchorCode(fromCode, (c) => indexMap.has(c));
    const toAnchor = resolveCorridorAnchorCode(toCode, (c) => indexMap.has(c));
    const fromCIdx = fromAnchor ? indexMap.get(fromAnchor) : undefined;
    const toCIdx = toAnchor ? indexMap.get(toAnchor) : undefined;
    const legDown = longestOrderedOverlapCount(legStops, indexMap, true);
    const legUp = longestOrderedOverlapCount(legStops, indexMap, false);
    const fullDown = longestOrderedOverlapCount(stops, indexMap, true);
    const fullUp = longestOrderedOverlapCount(stops, indexMap, false);

    let direction: TrainDirection = 'DOWN';
    let legOverlap = legDown;
    let fullOverlap = fullDown;

    if (fromCIdx !== undefined && toCIdx !== undefined && fromCIdx !== toCIdx) {
      direction = fromCIdx < toCIdx ? 'DOWN' : 'UP';
      legOverlap = direction === 'DOWN' ? legDown : legUp;
      fullOverlap = direction === 'DOWN' ? fullDown : fullUp;
    } else if (legUp > legDown || (legUp === legDown && fullUp > fullDown)) {
      direction = 'UP';
      legOverlap = legUp;
      fullOverlap = fullUp;
    }

    if (legOverlap === 0 && fullOverlap === 0) continue;

    const hasFrom = fromCIdx !== undefined;
    const hasTo = toCIdx !== undefined;
    const endpointScore = hasFrom && hasTo ? 500 : hasFrom ? 130 : hasTo ? 100 : 0;
    const activeBonus = activeCorridorId === corridorId ? 2 : 0;
    const score =
      endpointScore +
      legOverlap * 100 +
      fullOverlap * 20 +
      activeBonus -
      corridorDistanceKm * 0.001;

    if (!best || score > best.score) {
      best = {
        corridorId,
        corridorNumber,
        corridorName,
        corridorShortLabel: shortLabel,
        corridorDistanceKm,
        direction,
        matchedCorridorStopCount: Math.max(legOverlap, fullOverlap),
        score,
      };
    }
  }

  if (best) return best;

  const fallback = corridorsCatalog[0];
  if (!fallback) {
    return {
      corridorId: 'SBC-MAS',
      corridorNumber: 1,
      corridorName: 'Bengaluru – Chennai Corridor',
      corridorShortLabel: 'SBC ↔ MAS',
      corridorDistanceKm: 362,
      direction: 'DOWN',
      matchedCorridorStopCount: 0,
      score: 0,
    };
  }
  const [corridorId, corridor] = fallback;
  return {
    corridorId,
    corridorNumber: corridor[0],
    corridorName: corridor[1],
    corridorShortLabel: corridor[2],
    corridorDistanceKm: corridor[4],
    direction: 'DOWN',
    matchedCorridorStopCount: 0,
    score: 0,
  };
}

function resolveRealQueryCodes(
  query: string,
  stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null
): string[] {
  const baseCodes = resolveStationQueryCodes(query);
  const seen = new Set(baseCodes);
  const out = [...baseCodes];
  const cleanUpper = query.trim().toUpperCase();
  const cleanLower = query.trim().toLowerCase();

  // Include Kochuveli / Thiruvananthapuram North terminals alongside TVC in real-timetable search
  if (
    cleanUpper === 'TVC' ||
    cleanUpper === 'TVCN' ||
    cleanUpper === 'KCVL' ||
    cleanLower === 'kochuveli' ||
    seen.has('TVC')
  ) {
    for (const extra of ['TVC', 'TVCN', 'KCVL']) {
      if (!seen.has(extra)) {
        seen.add(extra);
        out.push(extra);
      }
    }
  }

  if (!stationIndex) return out.slice(0, 12);

  if (cleanUpper && stationIndex[cleanUpper] && !seen.has(cleanUpper)) {
    seen.add(cleanUpper);
    out.unshift(cleanUpper);
  }

  if (cleanLower.length >= 2) {
    for (const [code, entry] of Object.entries(stationIndex)) {
      if (seen.has(code)) continue;
      if (entry.name.toLowerCase().includes(cleanLower)) {
        seen.add(code);
        out.push(code);
        if (out.length >= 16) break;
      }
    }
  }

  return out.slice(0, 12);
}

/**
 * Queries real-world Indian Railways timetable entries (`realTrains.json`) using
 * pan-India station/city aliases, weekday filtering (`runningDays`), live IST departure
 * sorting (`UPCOMING` ahead of departed on today's date), and automatic best-corridor
 * mapping onto `CORRIDOR_REGISTRY`.
 */
export function searchRealTimetableRoutes(
  realTrains: readonly RealTrain[],
  fromQuery: string,
  toQuery: string,
  options?: SearchRealTimetableOptions
): RealTimetableRouteSearchResult {
  const fromCodes = resolveRealQueryCodes(fromQuery, options?.stationIndex);
  const toCodes = resolveRealQueryCodes(toQuery, options?.stationIndex);

  if (fromCodes.length === 0 || toCodes.length === 0 || realTrains.length === 0) {
    return { fromCodes, toCodes, directMatches: [], source: 'REAL_TIMETABLE' };
  }

  const fromRank = new Map(fromCodes.map((c, idx) => [c, idx]));
  const toRank = new Map(toCodes.map((c, idx) => [c, idx]));
  const selectedWeekday = parseIsoDateToWeekday(options?.journeyDate);
  const todayIso = options?.todayIsoDate ?? getLocalTodayIsoDate();
  const isTodayJourney = Boolean(
    options?.journeyDate && options.journeyDate.trim() === todayIso
  );
  const simTimeMinutes =
    isTodayJourney &&
    options?.currentTimeMinutes !== undefined &&
    Number.isFinite(options.currentTimeMinutes)
      ? options.currentTimeMinutes
      : null;

  const candidates: { match: RealTimetableRouteMatch; aliasScore: number }[] = [];

  for (const rawTrain of realTrains) {
    const train = applyTimetableOverride(rawTrain);
    if (!doesTrainRunOnWeekday(train.runningDays, selectedWeekday)) continue;
    if (train.stops.length < 2) continue;

    let bestPair: { fIdx: number; tIdx: number; aliasScore: number } | null = null;
    for (let i = 0; i < train.stops.length; i++) {
      const fCode = train.stops[i]![0];
      const fRank = fromRank.get(fCode);
      if (fRank === undefined) continue;
      for (let j = i + 1; j < train.stops.length; j++) {
        const tCode = train.stops[j]![0];
        const tRank = toRank.get(tCode);
        if (tRank === undefined || fCode === tCode) continue;
        const score = fRank * 10 + tRank * 10;
        if (!bestPair || score < bestPair.aliasScore) {
          bestPair = { fIdx: i, tIdx: j, aliasScore: score };
        }
      }
    }

    if (!bestPair) continue;

    const fromStop = train.stops[bestPair.fIdx]!;
    const toStop = train.stops[bestPair.tIdx]!;
    const fromCode = fromStop[0];
    const toCode = toStop[0];
    const fromName =
      EXTRA_STATION_DISPLAY_NAMES[fromCode] ??
      options?.stationIndex?.[fromCode]?.name ??
      STATION_BY_CODE.get(fromCode)?.name ??
      fromCode;
    const toName =
      EXTRA_STATION_DISPLAY_NAMES[toCode] ??
      options?.stationIndex?.[toCode]?.name ??
      STATION_BY_CODE.get(toCode)?.name ??
      toCode;

    const departureTime = fromStop[2] ?? fromStop[1] ?? '--:--';
    const arrivalTime = toStop[1] ?? toStop[2] ?? '--:--';
    const rawDepMins = parseTimeToMinutes(departureTime);
    const rawArrMins = parseTimeToMinutes(arrivalTime);
    const depTimeOfDay = rawDepMins ?? 0;
    const dayShift = Math.max(0, toStop[4] - fromStop[4]);
    let arrMinutes = (rawArrMins ?? depTimeOfDay) + dayShift * MINUTES_PER_DAY;
    if (arrMinutes <= depTimeOfDay) {
      arrMinutes += MINUTES_PER_DAY;
    }

    const durationMinutes = Math.max(1, arrMinutes - depTimeOfDay);
    const resolvedDayShift = Math.floor(arrMinutes / MINUTES_PER_DAY);
    const distanceKm = Math.max(1, Math.round(toStop[3] - fromStop[3]));
    const haltsInBetween = Math.max(0, bestPair.tIdx - bestPair.fIdx - 1);

    const mapped = mapRealTrainToBestCorridor(
      train.stops,
      bestPair.fIdx,
      bestPair.tIdx,
      options?.activeCorridorId,
      options?.corridorsOverride
    );

    const match: RealTimetableRouteMatch = {
      dataSource: 'REAL_TIMETABLE',
      trainType: train.type,
      corridorId: mapped.corridorId,
      corridorNumber: mapped.corridorNumber,
      corridorName: mapped.corridorName,
      corridorShortLabel: mapped.corridorShortLabel,
      corridorDistanceKm: mapped.corridorDistanceKm,
      matchedCorridorStopCount: mapped.matchedCorridorStopCount,
      trainNumber: train.number,
      name: train.name,
      category: inferRealTrainCategory(train.type, train.name, train.number),
      direction: mapped.direction,
      fromCode,
      fromName,
      toCode,
      toName,
      departureTime,
      arrivalTime,
      departureMinutes: depTimeOfDay,
      arrivalMinutes: arrMinutes,
      durationMinutes,
      durationFormatted: formatDurationMinutes(durationMinutes),
      dayShift: resolvedDayShift,
      haltsInBetween,
      distanceKm,
      runningDays: train.runningDays,
      realStops: train.stops,
      realTrain: train,
    };

    candidates.push({ match, aliasScore: bestPair.aliasScore });
  }

  candidates.sort((a, b) => {
    if (simTimeMinutes !== null) {
      const aDep = getLegDepartureStatus(a.match, simTimeMinutes).hasDeparted ? 1 : 0;
      const bDep = getLegDepartureStatus(b.match, simTimeMinutes).hasDeparted ? 1 : 0;
      if (aDep !== bDep) return aDep - bDep;
    }
    if (a.aliasScore !== b.aliasScore) return a.aliasScore - b.aliasScore;
    if (a.match.departureMinutes !== b.match.departureMinutes) {
      return a.match.departureMinutes - b.match.departureMinutes;
    }
    return a.match.durationMinutes - b.match.durationMinutes;
  });

  return {
    fromCodes,
    toCodes,
    directMatches: candidates.slice(0, 48).map((c) => c.match),
    source: 'REAL_TIMETABLE',
  };
}

/**
 * Queries real trains directly by train number, train name, or station codes.
 */
export function searchRealTrainsByQuery(
  realTrains: readonly RealTrain[],
  query: string,
  options?: Pick<SearchRealTimetableOptions, 'activeCorridorId' | 'corridorsOverride' | 'stationIndex'>
): RealTimetableRouteMatch[] {
  const q = query.trim().toLowerCase();
  const qNorm = normalizeTrainNumber(query).toLowerCase();
  if (!q || realTrains.length === 0) return [];

  const exactNum: RealTrain[] = [];
  const prefixNum: RealTrain[] = [];
  const otherMatches: RealTrain[] = [];

  for (const rawTrain of realTrains) {
    const train = applyTimetableOverride(rawTrain);
    const numLower = normalizeTrainNumber(train.number).toLowerCase();
    if (numLower === q || (qNorm && numLower === qNorm)) {
      exactNum.push(train);
    } else if (numLower.startsWith(q) || (qNorm && numLower.startsWith(qNorm))) {
      prefixNum.push(train);
    } else if (
      numLower.includes(q) ||
      matchesCorridorOrTrainSearch(
        [train.name],
        train.stops.map((s) => s[0]),
        q
      )
    ) {
      otherMatches.push(train);
    }
  }

  const rawOrdered = [...exactNum, ...prefixNum, ...otherMatches];
  const slipVariantRe = /[-_\s]slip\b/i;
  const userAskedForSlip = /\bslip\b/i.test(q);
  const baseNumbersPresent = new Set<string>();
  for (const train of rawOrdered) {
    if (!slipVariantRe.test(train.number.trim())) {
      const baseKey = normalizeTrainNumber(train.number).toLowerCase();
      if (baseKey) baseNumbersPresent.add(baseKey);
    }
  }
  const ordered = rawOrdered
    .filter((train) => {
      if (!slipVariantRe.test(train.number.trim()) || userAskedForSlip) return true;
      const baseKey = normalizeTrainNumber(train.number).toLowerCase();
      return !baseNumbersPresent.has(baseKey);
    })
    .slice(0, 24);
  return ordered.map((train) => {
    const first = train.stops[0]!;
    const last = train.stops[train.stops.length - 1]!;
    const mapped = mapRealTrainToBestCorridor(
      train.stops,
      0,
      train.stops.length - 1,
      options?.activeCorridorId,
      options?.corridorsOverride
    );
    const depTime = first[2] ?? first[1] ?? '--:--';
    const arrTime = last[1] ?? last[2] ?? '--:--';
    const rawDepMins = parseTimeToMinutes(depTime) ?? 0;
    const rawArrMins = parseTimeToMinutes(arrTime) ?? rawDepMins;
    const dayShift = Math.max(0, last[4] - first[4]);
    let arrMins = rawArrMins + dayShift * MINUTES_PER_DAY;
    if (arrMins <= rawDepMins) arrMins += MINUTES_PER_DAY;
    const durationMinutes = Math.max(1, arrMins - rawDepMins);

    return {
      dataSource: 'REAL_TIMETABLE',
      trainType: train.type,
      corridorId: mapped.corridorId,
      corridorNumber: mapped.corridorNumber,
      corridorName: mapped.corridorName,
      corridorShortLabel: mapped.corridorShortLabel,
      corridorDistanceKm: mapped.corridorDistanceKm,
      matchedCorridorStopCount: mapped.matchedCorridorStopCount,
      trainNumber: train.number,
      name: train.name,
      category: inferRealTrainCategory(train.type, train.name, train.number),
      direction: mapped.direction,
      fromCode: first[0],
      fromName:
        EXTRA_STATION_DISPLAY_NAMES[first[0]] ??
        options?.stationIndex?.[first[0]]?.name ??
        STATION_BY_CODE.get(first[0])?.name ??
        first[0],
      toCode: last[0],
      toName:
        EXTRA_STATION_DISPLAY_NAMES[last[0]] ??
        options?.stationIndex?.[last[0]]?.name ??
        STATION_BY_CODE.get(last[0])?.name ??
        last[0],
      departureTime: depTime,
      arrivalTime: arrTime,
      departureMinutes: rawDepMins,
      arrivalMinutes: arrMins,
      durationMinutes,
      durationFormatted: formatDurationMinutes(durationMinutes),
      dayShift: Math.floor(arrMins / MINUTES_PER_DAY),
      haltsInBetween: Math.max(0, train.stops.length - 2),
      distanceKm: Math.max(1, Math.round(last[3] - first[3])),
      runningDays: train.runningDays,
      realStops: train.stops,
      realTrain: train,
    };
  });
}

export type LiveTimetableMetadataSource = Pick<
  LiveTrainOverride,
  | 'trainNumber'
  | 'trainName'
  | 'trainType'
  | 'sourceCode'
  | 'sourceName'
  | 'destinationCode'
  | 'destinationName'
  | 'runningDays'
  | 'totalDistanceKm'
  | 'stops'
> & {
  source?: 'live' | 'static';
};

/**
 * Extracts a lightweight station metadata map (`name`, optional `lat`/`lng`) from a live
 * provider's stop list and source/destination descriptors so newly added stations (such as
 * `CHZ` Charlapalli or `MASS` Chennai Central Suburban) display proper names & coordinates.
 */
export function extractStationMetaFromLiveOverride(
  override: LiveTimetableMetadataSource | null | undefined
): Record<string, RealStationIndexEntry> {
  const out: Record<string, RealStationIndexEntry> = {};
  if (!override) return out;
  if (override.source === 'static') return out;

  const upsert = (codeRaw?: string, nameRaw?: string, lat?: number, lng?: number) => {
    const code = codeRaw?.trim().toUpperCase();
    if (!code) return;
    const cleanName = nameRaw?.trim();
    const existing = out[code];
    out[code] = {
      code,
      name: cleanName && cleanName.toUpperCase() !== code ? cleanName : (existing?.name ?? code),
      ...(typeof lat === 'number' && Number.isFinite(lat)
        ? { lat }
        : existing?.lat !== undefined
          ? { lat: existing.lat }
          : {}),
      ...(typeof lng === 'number' && Number.isFinite(lng)
        ? { lng }
        : existing?.lng !== undefined
          ? { lng: existing.lng }
          : {}),
      trainIndices: existing?.trainIndices ?? [],
    };
  };

  for (const s of override.stops ?? []) {
    upsert(s.stationCode, s.stationName, s.lat, s.lng);
  }
  upsert(override.sourceCode, override.sourceName);
  upsert(override.destinationCode, override.destinationName);
  return out;
}

/**
 * Converts a full live provider stop list (`LiveTrainOverride` or `LiveTrainEnrichment`) into
 * a validated `RealTrain` record with strictly monotonic `distanceKm` and `dayOffset`.
 * Returns `null` for partial/incomplete status payloads (< 2 valid timed halts or no positive
 * distance span) so callers fall back cleanly to `realTrains.json`.
 */
export function buildRealTrainFromLiveOverride(
  override: LiveTimetableMetadataSource | null | undefined
): RealTrain | null {
  if (!override) return null;
  if (override.source === 'static') return null;
  const trainNumber = override.trainNumber?.trim();
  if (!trainNumber) return null;

  const rawStops = override.stops ?? [];
  if (rawStops.length < 2) return null;

  // Deduplicate station codes while preserving first-seen travel order
  const dedupedRaw: LiveNormalizedStop[] = [];
  const seenCodes = new Set<string>();
  for (const stop of rawStops) {
    const code = stop.stationCode?.trim().toUpperCase();
    if (!code || seenCodes.has(code)) continue;
    const hasClock = Boolean(
      stop.scheduledArr || stop.scheduledDep || stop.actualArr || stop.actualDep
    );
    if (!hasClock) continue;
    seenCodes.add(code);
    dedupedRaw.push({ ...stop, stationCode: code });
  }
  if (dedupedRaw.length < 2) return null;

  // Require full-route start/end timing cues so 2-stop partial delay stubs do not replace full timetables
  const firstRaw = dedupedRaw[0]!;
  const lastRaw = dedupedRaw[dedupedRaw.length - 1]!;
  const hasOriginDep = Boolean(firstRaw.scheduledDep ?? firstRaw.actualDep ?? firstRaw.scheduledArr);
  const hasDestArr = Boolean(lastRaw.scheduledArr ?? lastRaw.actualArr ?? lastRaw.scheduledDep);
  if (!hasOriginDep || !hasDestArr) return null;

  // Validate monotonic dayOffset across midnight transitions
  let dayOffset = 0;
  let prevClockMins = -1;
  const timedRows: {
    code: string;
    arr: string | null;
    dep: string | null;
    rawKm: number | null;
    stopDayOffset: number;
    absAnchorMins: number;
  }[] = [];

  for (let i = 0; i < dedupedRaw.length; i++) {
    const row = dedupedRaw[i]!;
    const arr =
      i === 0
        ? null
        : (row.scheduledArr ?? row.actualArr ?? row.scheduledDep ?? row.actualDep ?? null);
    const dep =
      i === dedupedRaw.length - 1
        ? null
        : (row.scheduledDep ?? row.actualDep ?? row.scheduledArr ?? row.actualArr ?? null);

    const arrMins = arr ? parseTimeToMinutes(arr) : null;
    const depMins = dep ? parseTimeToMinutes(dep) : null;
    if (arrMins === null && depMins === null) continue;

    if (typeof row.dayOffset === 'number' && Number.isFinite(row.dayOffset)) {
      const candidateDay = Math.max(0, Math.round(row.dayOffset));
      if (candidateDay > dayOffset) {
        dayOffset = candidateDay;
      }
    }

    const firstMins = arrMins ?? depMins!;
    const candidateAbs = dayOffset * MINUTES_PER_DAY + firstMins;
    if (prevClockMins >= 0 && candidateAbs < prevClockMins) {
      dayOffset += Math.ceil((prevClockMins - candidateAbs) / MINUTES_PER_DAY);
    }
    const stopDayOffset = dayOffset;
    const absAnchorMins = stopDayOffset * MINUTES_PER_DAY + firstMins;
    prevClockMins = absAnchorMins;

    if (depMins !== null) {
      const depAbs = dayOffset * MINUTES_PER_DAY + depMins;
      if (depAbs < prevClockMins) {
        dayOffset += Math.ceil((prevClockMins - depAbs) / MINUTES_PER_DAY);
      }
      prevClockMins = Math.max(prevClockMins, dayOffset * MINUTES_PER_DAY + depMins);
    }

    const rawKm =
      typeof row.distanceKm === 'number' && Number.isFinite(row.distanceKm) && row.distanceKm >= 0
        ? row.distanceKm
        : null;
    timedRows.push({ code: row.stationCode, arr, dep, rawKm, stopDayOffset, absAnchorMins });
  }

  if (timedRows.length < 2) return null;

  // Validate monotonic distanceKm (either per-stop distances with positive span or totalDistanceKm projection)
  const validKmRows = timedRows.filter((r) => r.rawKm !== null);
  const maxRawKm = validKmRows.reduce((mx, r) => Math.max(mx, r.rawKm!), 0);
  const safeTotalKm =
    typeof override.totalDistanceKm === 'number' &&
    Number.isFinite(override.totalDistanceKm) &&
    override.totalDistanceKm > 0
      ? override.totalDistanceKm
      : maxRawKm;

  if (safeTotalKm <= 0) {
    return null;
  }

  const hasPerStopKm = validKmRows.length >= 2 && maxRawKm > 0;
  const firstAbs = timedRows[0]!.absAnchorMins;
  const lastAbs = timedRows[timedRows.length - 1]!.absAnchorMins;
  const totalSpanMins = Math.max(1, lastAbs - firstAbs);

  let prevKm = 0;
  const stops: RealTrainStopTuple[] = timedRows.map((row, idx) => {
    let km: number;
    if (idx === 0) {
      km = 0;
    } else if (hasPerStopKm && row.rawKm !== null) {
      km = Math.round(Math.max(prevKm, row.rawKm) * 10) / 10;
    } else if (idx === timedRows.length - 1) {
      km = Math.round(Math.max(prevKm, safeTotalKm) * 10) / 10;
    } else {
      const frac = Math.max(0, Math.min(1, (row.absAnchorMins - firstAbs) / totalSpanMins));
      km = Math.round(Math.max(prevKm, frac * safeTotalKm) * 10) / 10;
    }
    prevKm = km;
    return [row.code, row.arr, row.dep, km, row.stopDayOffset];
  });

  if (stops[stops.length - 1]![3] <= 0) return null;

  const cleanName = override.trainName?.trim() || `Train ${trainNumber}`;
  const cleanType = override.trainType?.trim();
  const runningDays =
    override.runningDays && override.runningDays.length > 0
      ? Array.from(new Set(override.runningDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort(
          (a, b) => a - b
        )
      : undefined;

  return {
    number: trainNumber,
    name: cleanName,
    ...(cleanType ? { type: cleanType } : {}),
    ...(runningDays && runningDays.length > 0 ? { runningDays } : {}),
    stops,
  };
}

export interface LiveEndpointConsistencyResult {
  consistent: boolean;
  liveOrigin?: string;
  liveDest?: string;
  sharedStopCount: number;
}

function areStationCodesEquivalent(a?: string, b?: string): boolean {
  const ca = a?.trim().toUpperCase();
  const cb = b?.trim().toUpperCase();
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  if (CORRIDOR_TERMINAL_STATION_ALIASES[ca]?.includes(cb)) return true;
  if (CORRIDOR_TERMINAL_STATION_ALIASES[cb]?.includes(ca)) return true;
  return false;
}

function expandStationCodeSetWithAliases(codes: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const raw of codes) {
    const code = raw?.trim().toUpperCase();
    if (!code) continue;
    set.add(code);
    const aliases = CORRIDOR_TERMINAL_STATION_ALIASES[code];
    if (aliases) {
      for (const alias of aliases) set.add(alias);
    }
  }
  return set;
}

/**
 * Verifies whether a live provider response's origin/destination/stops are consistent with
 * the local train/corridor before overriding 3D corridor anchors or triggering a re-stitch.
 * Allows legitimate terminal shifts/extensions (e.g., `12603` MAS->HYB => MAS->CHZ, `12759`
 * MAS->HYB => TBM->HYB, `14708` BDTS->BKN => DDR->HMH) while blocking reassigned train numbers
 * whose live route serves a completely different region (e.g., `16325` INDB->TVC => NIL->KTYM,
 * `20976` UDZ->AII => AGC->HWH, `22688` CDG->MAS => BSB->MYS).
 */
export function isLiveTrainEndpointConsistentWithLocal(
  localStopCodes: readonly string[],
  liveOverlay: LiveTimetableMetadataSource | null | undefined
): LiveEndpointConsistencyResult {
  if (!liveOverlay || liveOverlay.source === 'static') {
    return { consistent: true, sharedStopCount: 0 };
  }
  const cleanLocal = localStopCodes
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  if (cleanLocal.length < 2) {
    return { consistent: true, sharedStopCount: 0 };
  }

  const liveStopCodes = (liveOverlay.stops ?? [])
    .map((s) => s.stationCode?.trim().toUpperCase())
    .filter((c): c is string => Boolean(c));
  const liveOrigin = liveOverlay.sourceCode?.trim().toUpperCase() || liveStopCodes[0];
  const liveDest =
    liveOverlay.destinationCode?.trim().toUpperCase() || liveStopCodes[liveStopCodes.length - 1];
  if (!liveOrigin && !liveDest && liveStopCodes.length < 2) {
    return { consistent: true, sharedStopCount: 0 };
  }

  const localOrigin = cleanLocal[0]!;
  const localDest = cleanLocal[cleanLocal.length - 1]!;
  const localExpanded = expandStationCodeSetWithAliases(cleanLocal);
  const liveList =
    liveStopCodes.length >= 2
      ? liveStopCodes
      : [liveOrigin, liveDest].filter((c): c is string => Boolean(c));
  const liveUnique = Array.from(new Set(liveList));

  let sharedStopCount = 0;
  for (const code of liveUnique) {
    if (localExpanded.has(code)) {
      sharedStopCount++;
    }
  }

  const originMatches = areStationCodesEquivalent(localOrigin, liveOrigin);
  const destMatches = areStationCodesEquivalent(localDest, liveDest);

  // If both endpoints match, always consistent.
  if (originMatches && destMatches) {
    return { consistent: true, liveOrigin, liveDest, sharedStopCount };
  }

  // If one endpoint matches (common for terminal shifts & extensions like 12603 MAS->CHZ or 12759 TBM->HYB):
  // consistent unless both routes have >= 3 stops and share literally only that 1 endpoint in opposite directions.
  if (originMatches || destMatches) {
    const bothDetailed = cleanLocal.length >= 3 && liveUnique.length >= 3;
    const consistent = !bothDetailed || sharedStopCount >= 2;
    return { consistent, liveOrigin, liveDest, sharedStopCount };
  }

  // Neither endpoint matches: allow only when there is strong shared-route overlap (e.g., 14708 BDTS->BKN => DDR->HMH).
  const minCount = Math.max(1, Math.min(new Set(cleanLocal).size, liveUnique.length));
  const overlapRatio = sharedStopCount / minCount;
  const consistent = sharedStopCount >= 2 && overlapRatio >= 0.35;
  return { consistent, liveOrigin, liveDest, sharedStopCount };
}

/**
 * Formats a concise warning when a live response has mismatched endpoints relative to the local
 * corridor/train AND lacks a full stop list to replace the local route safely.
 */
function buildPartialLiveMismatchWarning(
  trainNumber: string,
  liveOverlay: LiveTimetableMetadataSource,
  liveOrigin?: string,
  liveDest?: string
): string {
  const liveName = liveOverlay.trainName?.trim();
  const routePart = liveOrigin && liveDest ? `${liveOrigin} → ${liveDest}` : '';
  const identity = [liveName, routePart ? `(${routePart})` : ''].filter(Boolean).join(' ');
  return `Live #${trainNumber}${identity ? ` reports ${identity}` : ''} without a full stop list — local timetable kept unverified (live delay/status not overlaid).`;
}

/**
 * Merges live metadata (`trainName`, `runningDays`, and full current `stops` when present)
 * onto an existing `RealTimetableRouteMatch`:
 * - When `liveOverlay` provides a valid full stop list (`>= 2` timed halts with positive distance),
 *   the live timetable takes over completely (even when endpoints differ from a stale/reassigned local entry).
 * - When endpoints mismatch and `liveOverlay` lacks a full stop list, local name/stops are kept
 *   intact without overlaying mismatched live name/delay, and `liveEndpointMismatch` + warning are set.
 */
export function mergeLiveMetadataIntoRealMatch(
  match: RealTimetableRouteMatch,
  liveOverlay: LiveTimetableMetadataSource | null | undefined,
  stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null
): RealTimetableRouteMatch {
  if (!liveOverlay || liveOverlay.source === 'static') return match;
  if (normalizeTrainNumber(liveOverlay.trainNumber) !== normalizeTrainNumber(match.trainNumber)) {
    return match;
  }

  const nextName = liveOverlay.trainName?.trim() || match.name;
  const nextType = liveOverlay.trainType?.trim() || match.trainType;
  const nextCategory =
    liveOverlay.trainName || liveOverlay.trainType
      ? inferRealTrainCategory(nextType, nextName, match.trainNumber)
      : match.category;
  const nextRunningDays =
    liveOverlay.runningDays && liveOverlay.runningDays.length > 0
      ? [...liveOverlay.runningDays]
      : match.runningDays;

  const endpointCheck = isLiveTrainEndpointConsistentWithLocal(
    match.realStops.map((s) => s[0]),
    liveOverlay
  );
  const liveRealTrain = buildRealTrainFromLiveOverride(liveOverlay);

  if (!liveRealTrain) {
    // Without a full live stop list, NEVER merge mismatched live name/delay onto local stops.
    if (!endpointCheck.consistent) {
      const reassignedRoute =
        endpointCheck.liveOrigin && endpointCheck.liveDest
          ? `${endpointCheck.liveOrigin} → ${endpointCheck.liveDest}`
          : undefined;
      return {
        ...match,
        liveEndpointMismatch: true,
        ...(reassignedRoute ? { liveReassignedRoute: reassignedRoute } : {}),
        liveMismatchWarning: buildPartialLiveMismatchWarning(
          match.trainNumber,
          liveOverlay,
          endpointCheck.liveOrigin,
          endpointCheck.liveDest
        ),
      };
    }

    if (
      nextName === match.name &&
      nextType === match.trainType &&
      nextRunningDays === match.runningDays
    ) {
      return match;
    }
    return {
      ...match,
      name: nextName,
      trainType: nextType,
      category: nextCategory,
      runningDays: nextRunningDays,
      realTrain: {
        ...match.realTrain,
        name: nextName,
        ...(nextType ? { type: nextType } : {}),
        ...(nextRunningDays ? { runningDays: [...nextRunningDays] } : {}),
      },
    };
  }

  const mergedStationIndex: Record<string, RealStationIndexEntry> = {
    ...(stationIndex ?? {}),
    ...extractStationMetaFromLiveOverride(liveOverlay),
  };

  // On endpoint mismatch (e.g., reassigned number with full live route) or full-route local match,
  // discard stale local endpoints and adopt full live origin -> live destination.
  const staticWasFullRoute =
    !endpointCheck.consistent ||
    (match.realStops.length >= 2 &&
      match.fromCode === match.realStops[0]![0] &&
      match.toCode === match.realStops[match.realStops.length - 1]![0]);
  let fromIdx = 0;
  let toIdx = liveRealTrain.stops.length - 1;
  if (!staticWasFullRoute) {
    const fIdx = liveRealTrain.stops.findIndex((s) => s[0] === match.fromCode);
    const tIdx = liveRealTrain.stops.findIndex((s) => s[0] === match.toCode);
    if (fIdx >= 0 && tIdx > fIdx) {
      fromIdx = fIdx;
      toIdx = tIdx;
    }
  }

  const fromStop = liveRealTrain.stops[fromIdx]!;
  const toStop = liveRealTrain.stops[toIdx]!;
  const depTime = fromStop[2] ?? fromStop[1] ?? match.departureTime;
  const arrTime = toStop[1] ?? toStop[2] ?? match.arrivalTime;
  const rawDepMins = parseTimeToMinutes(depTime) ?? match.departureMinutes;
  const rawArrBase = parseTimeToMinutes(arrTime) ?? rawDepMins;
  let arrMins = rawArrBase + Math.max(0, toStop[4] - fromStop[4]) * MINUTES_PER_DAY;
  if (arrMins < rawDepMins) arrMins += MINUTES_PER_DAY;
  const durationMinutes = Math.max(1, arrMins - rawDepMins);
  const mapped = mapRealTrainToBestCorridor(
    liveRealTrain.stops,
    fromIdx,
    toIdx,
    endpointCheck.consistent ? match.corridorId : undefined
  );

  const resolveName = (code: string) =>
    EXTRA_STATION_DISPLAY_NAMES[code] ??
    mergedStationIndex[code]?.name ??
    STATION_BY_CODE.get(code)?.name ??
    code;

  return {
    ...match,
    ...(!endpointCheck.consistent
      ? {
          corridorId: mapped.corridorId,
          corridorNumber: mapped.corridorNumber,
          corridorName: mapped.corridorName,
          corridorShortLabel: mapped.corridorShortLabel,
          corridorDistanceKm: mapped.corridorDistanceKm,
          matchedCorridorStopCount: mapped.matchedCorridorStopCount,
        }
      : {}),
    name: nextName,
    trainType: nextType,
    category: nextCategory,
    runningDays: nextRunningDays,
    direction: mapped.direction,
    fromCode: fromStop[0],
    fromName: resolveName(fromStop[0]),
    toCode: toStop[0],
    toName: resolveName(toStop[0]),
    departureTime: depTime,
    arrivalTime: arrTime,
    departureMinutes: rawDepMins,
    arrivalMinutes: arrMins,
    durationMinutes,
    durationFormatted: formatDurationMinutes(durationMinutes),
    dayShift: Math.floor(arrMins / MINUTES_PER_DAY),
    haltsInBetween: Math.max(0, toIdx - fromIdx - 1),
    distanceKm: Math.max(1, Math.round(toStop[3] - fromStop[3])),
    realStops: liveRealTrain.stops,
    realTrain: liveRealTrain,
    isLiveTimetable: true,
    liveFullRouteTakeover: Boolean(match.liveFullRouteTakeover || !endpointCheck.consistent),
    liveEndpointMismatch: false,
    liveReassignedRoute: undefined,
    liveMismatchWarning: undefined,
  };
}

/**
 * Ensures an active real-train overlay / live-takeover train (e.g., `11063` Mumbai CSMT -> Chennai Egmore)
 * is always present inside `dataset.trains` so `TrainFleet` renders it and `Follow Train` targets it
 * instead of falling back to unrelated local corridor trains (`12793` / `12794`).
 */
export function ensureActiveOverlayTrainInDataset(
  dataset: CorridorDataset,
  activeTrain: Train | null | undefined,
  realStops?: readonly RealTrainStopTuple[]
): CorridorDataset {
  if (!activeTrain) return dataset;
  const targetNorm = normalizeTrainNumber(activeTrain.trainNumber);
  if (!targetNorm) return dataset;
  const alreadyPresent = dataset.trains.some(
    (t) => normalizeTrainNumber(t.trainNumber) === targetNorm
  );
  if (alreadyPresent) return dataset;

  const aligned = alignTrainModelToStitchedCorridor(activeTrain, dataset.stations, realStops);
  const maxKm = Math.max(1, dataset.corridor.totalDistanceKm);
  const clampedStops = aligned.stops.map((s) => ({
    ...s,
    distanceKm: Math.min(maxKm, Math.max(0, Number.isFinite(s.distanceKm) ? s.distanceKm : 0)),
  }));
  const firstKm = clampedStops[0]?.distanceKm ?? 0;
  const lastKm = clampedStops[clampedStops.length - 1]?.distanceKm ?? maxKm;
  const spawnedTrain: Train = {
    ...aligned,
    direction: lastKm >= firstKm ? 'DOWN' : 'UP',
    stops: clampedStops,
  };

  return {
    ...dataset,
    trains: [spawnedTrain, ...dataset.trains],
  };
}

/**
 * Checks whether an active real-train overlay belongs to `corridorId`, keeping full-route
 * live takeovers active across the asynchronous corridor handoff off a stale local corridor.
 */
export function isOverlayMatchingCorridor(
  overlay:
    | {
        corridorId: string;
        match: Pick<RealTimetableRouteMatch, 'corridorId' | 'liveFullRouteTakeover'>;
      }
    | null
    | undefined,
  corridorId: string | undefined
): boolean {
  if (!overlay || !corridorId) return false;
  return (
    overlay.corridorId === corridorId ||
    overlay.match.corridorId === corridorId ||
    Boolean(overlay.match.liveFullRouteTakeover)
  );
}

/**
 * Promotes a full-route `FleetLiveResolution` (when a reassigned local fleet train like
 * `20630` on `#341 TVCN-QLN` or `11063` on `#116 MS-VM` is replaced by its live route)
 * into a `RealTimetableRouteMatch` anchored to the live route's real corridor instead of
 * the stale local corridor.
 */
export function buildRealMatchFromFleetLiveTakeover(
  resolution: FleetLiveResolution,
  preferredCorridorId?: string | null,
  stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null
): RealTimetableRouteMatch | null {
  if (!resolution.replacedLocalStopsWithLive || !resolution.liveRealTrain) {
    return null;
  }
  const rt = resolution.liveRealTrain;
  if (rt.stops.length < 2) return null;

  const mapped =
    resolution.mappedLiveCorridor ??
    mapRealTrainToBestCorridor(rt.stops, 0, rt.stops.length - 1);
  const corridorId =
    preferredCorridorId && !preferredCorridorId.startsWith('DIRECT:')
      ? preferredCorridorId
      : mapped.corridorId;
  const corEntry = PAN_INDIA_CORRIDORS.find(([id]) => id === corridorId)?.[1];
  const fromStop = rt.stops[0]!;
  const toStop = rt.stops[rt.stops.length - 1]!;
  const depTime = fromStop[2] ?? fromStop[1] ?? '00:00';
  const arrTime = toStop[1] ?? toStop[2] ?? depTime;
  const rawDepMins = parseTimeToMinutes(depTime) ?? 0;
  const rawArrBase = parseTimeToMinutes(arrTime) ?? rawDepMins;
  let arrMins = rawArrBase + Math.max(0, toStop[4] - fromStop[4]) * MINUTES_PER_DAY;
  if (arrMins < rawDepMins) arrMins += MINUTES_PER_DAY;
  const durationMinutes = Math.max(1, arrMins - rawDepMins);

  const resolveName = (code: string) =>
    resolveStationDisplayName(code, STATION_BY_CODE.get(code)?.name, stationIndex);

  return {
    dataSource: 'REAL_TIMETABLE',
    trainNumber: rt.number,
    name: rt.name,
    trainType: rt.type,
    category: resolution.train.category,
    corridorId,
    corridorNumber: corEntry?.[0] ?? mapped.corridorNumber,
    corridorName: corEntry?.[2] ?? mapped.corridorName,
    corridorShortLabel: corEntry?.[1] ?? mapped.corridorShortLabel,
    corridorDistanceKm: Math.max(
      corEntry?.[4] ?? mapped.corridorDistanceKm,
      Math.round(toStop[3])
    ),
    matchedCorridorStopCount: mapped.matchedCorridorStopCount,
    direction: mapped.direction,
    fromCode: fromStop[0],
    fromName: resolveName(fromStop[0]),
    toCode: toStop[0],
    toName: resolveName(toStop[0]),
    departureTime: depTime,
    arrivalTime: arrTime,
    departureMinutes: rawDepMins,
    arrivalMinutes: arrMins,
    durationMinutes,
    durationFormatted: formatDurationMinutes(durationMinutes),
    dayShift: Math.floor(arrMins / MINUTES_PER_DAY),
    haltsInBetween: Math.max(0, rt.stops.length - 2),
    distanceKm: Math.max(1, Math.round(toStop[3] - fromStop[3])),
    runningDays: rt.runningDays ? [...rt.runningDays] : undefined,
    realStops: rt.stops,
    realTrain: rt,
    isLiveTimetable: true,
    liveFullRouteTakeover: true,
    liveEndpointMismatch: false,
  };
}

export interface FleetLiveResolution {
  train: Train;
  /** Validated full live `RealTrain` when live payload replaces a mismatched or fuller corridor fleet train */
  liveRealTrain: RealTrain | null;
  /** Stop list used for corridor stitching (`liveRealTrain.stops` on full live takeover, else local stops) */
  stitchStops: readonly (RealTrainStopTuple | TrainStop)[];
  /** Best mapped corridor summary for `liveRealTrain` when full live takeover replaces a mismatched local corridor */
  mappedLiveCorridor: MappedCorridorSummary | null;
  /** True when mismatched local corridor stops/name/type were discarded in favor of the full live timetable */
  replacedLocalStopsWithLive: boolean;
  /** True when endpoints mismatched AND live payload lacked a full stop list (blocks overlaying live name/delay) */
  liveMismatchBlocked: boolean;
  mismatchWarning: string | null;
}

/**
 * Resolves a local corridor-fleet `Train` (e.g., `20630` on `#341 TVCN-QLN`) against an incoming
 * live feed payload:
 * - On endpoint mismatch WITH a valid full live stop list (`>= 2` timed halts): discards the local
 *   corridor's mismatched 2-station stops and shuttle name/category completely, building the active
 *   `Train`, stitch stops, and category directly from `buildRealTrainFromLiveOverride(liveOverlay)`.
 * - On endpoint mismatch WITHOUT a full live stop list: blocks overlaying the live train name or
 *   delay (`At RU · Delayed by 35 min`) onto local stops and surfaces an explicit warning.
 */
export function resolveFleetTrainWithLiveOverlay(
  fleetTrain: Train,
  liveOverlay: LiveTrainEnrichment | null | undefined,
  totalCorridorDistanceKm: number,
  corridorStations?: readonly Station[]
): FleetLiveResolution {
  const normNum = normalizeTrainNumber(fleetTrain.trainNumber);
  const liveMatches = Boolean(
    liveOverlay &&
      liveOverlay.source === 'live' &&
      normalizeTrainNumber(liveOverlay.trainNumber) === normNum
  );
  if (!liveMatches || !liveOverlay) {
    return {
      train: fleetTrain,
      liveRealTrain: null,
      stitchStops: fleetTrain.stops,
      mappedLiveCorridor: null,
      replacedLocalStopsWithLive: false,
      liveMismatchBlocked: false,
      mismatchWarning: null,
    };
  }

  const endpointCheck = isLiveTrainEndpointConsistentWithLocal(
    fleetTrain.stops.map((s) => s.stationCode),
    liveOverlay
  );
  const liveRealTrain = buildRealTrainFromLiveOverride(liveOverlay);

  if (!endpointCheck.consistent) {
    if (liveRealTrain) {
      const mapped = mapRealTrainToBestCorridor(
        liveRealTrain.stops,
        0,
        liveRealTrain.stops.length - 1
      );
      const liveCategory = inferRealTrainCategory(
        liveRealTrain.type,
        liveRealTrain.name,
        liveRealTrain.number
      );
      const liveTotalKm = Math.max(
        totalCorridorDistanceKm,
        mapped.corridorDistanceKm,
        liveRealTrain.stops[liveRealTrain.stops.length - 1]?.[3] ?? 1
      );
      const fullLiveTrain = buildRealTrainCorridorModel(
        {
          trainNumber: liveRealTrain.number,
          name: liveRealTrain.name,
          category: liveCategory,
          direction: mapped.direction,
          runningDays: liveRealTrain.runningDays,
          realStops: liveRealTrain.stops,
        },
        liveTotalKm,
        liveOverlay,
        corridorStations
      );
      return {
        train: fullLiveTrain,
        liveRealTrain,
        stitchStops: liveRealTrain.stops,
        mappedLiveCorridor: mapped,
        replacedLocalStopsWithLive: true,
        liveMismatchBlocked: false,
        mismatchWarning: null,
      };
    }

    // Mismatched live payload without a full stop list: keep local stops/name/category intact and block live delay overlay
    return {
      train: fleetTrain,
      liveRealTrain: null,
      stitchStops: fleetTrain.stops,
      mappedLiveCorridor: null,
      replacedLocalStopsWithLive: false,
      liveMismatchBlocked: true,
      mismatchWarning: buildPartialLiveMismatchWarning(
        fleetTrain.trainNumber,
        liveOverlay,
        endpointCheck.liveOrigin,
        endpointCheck.liveDest
      ),
    };
  }

  // Endpoints consistent with local corridor: merge live name/runningDays cleanly
  return {
    train: {
      ...fleetTrain,
      name: liveOverlay.trainName?.trim() || fleetTrain.name,
      runningDays:
        liveOverlay.runningDays && liveOverlay.runningDays.length > 0
          ? [...liveOverlay.runningDays]
          : fleetTrain.runningDays,
    },
    liveRealTrain,
    stitchStops: liveRealTrain ? liveRealTrain.stops : fleetTrain.stops,
    mappedLiveCorridor: null,
    replacedLocalStopsWithLive: false,
    liveMismatchBlocked: false,
    mismatchWarning: null,
  };
}

/**
 * Converts a matched `RealTimetableRouteMatch` into a `Train` model whose stops and
 * monotonic `distanceKm` align with the mapped 3D corridor's `UP`/`DOWN` orientation,
 * preserving the real train number, name, verified terminal overrides, optional live API
 * platforms/stations, and timetable inside Journey Timeline & HUD.
 */
export function buildRealTrainCorridorModel(
  match: Pick<
    RealTimetableRouteMatch,
    'trainNumber' | 'name' | 'category' | 'direction' | 'runningDays' | 'realStops'
  >,
  totalCorridorDistanceKm: number,
  liveOverlay?: LiveTrainEnrichment | null,
  corridorStations?: readonly Station[]
): Train {
  const normMatchNum = normalizeTrainNumber(match.trainNumber);
  const liveMatches = Boolean(
    liveOverlay &&
      liveOverlay.source === 'live' &&
      normalizeTrainNumber(liveOverlay.trainNumber) === normMatchNum
  );
  const endpointConsistent = liveMatches
    ? isLiveTrainEndpointConsistentWithLocal(
        match.realStops.map((s) => s[0]),
        liveOverlay
      ).consistent
    : true;
  const liveRealTrain = liveMatches ? buildRealTrainFromLiveOverride(liveOverlay) : null;
  // Block partial live payloads from overwriting local name/category/platforms when endpoints mismatch,
  // while allowing a complete live stop list (`liveRealTrain`) to take over the route cleanly.
  const blockPartialMismatch = liveMatches && !endpointConsistent && !liveRealTrain;
  const realStops = liveRealTrain
    ? liveRealTrain.stops
    : resolveOverriddenStops(match.trainNumber, match.realStops);
  const safeTotalKm = Math.max(1, totalCorridorDistanceKm);
  const firstKm = realStops[0]?.[3] ?? 0;
  const lastKm = realStops[realStops.length - 1]?.[3] ?? firstKm;
  const spanKm = Math.max(1, Math.abs(lastKm - firstKm));
  const isDescending = match.direction === 'UP';

  const liveStopByCode = new Map<string, { platform?: string }>();
  if (liveMatches && !blockPartialMismatch && liveOverlay) {
    for (const ls of liveOverlay.stops) {
      liveStopByCode.set(ls.stationCode.trim().toUpperCase(), { platform: ls.platform });
    }
  }

  const stops: TrainStop[] = realStops.map((s, idx) => {
    const [code, arr, dep, km] = s;
    const frac = Math.max(0, Math.min(1, (km - firstKm) / spanKm));
    const projectedKm = isDescending
      ? Math.round((1 - frac) * safeTotalKm * 10) / 10
      : Math.round(frac * safeTotalKm * 10) / 10;

    let haltMins = 0;
    if (arr && dep) {
      const a = parseTimeToMinutes(arr);
      const d = parseTimeToMinutes(dep);
      if (a !== null && d !== null) {
        haltMins = d >= a ? d - a : d + MINUTES_PER_DAY - a;
      }
    }

    const livePlatformCode = resolveCorridorAnchorCode(code, (c) => liveStopByCode.has(c));
    const liveStopPlatform = livePlatformCode ? liveStopByCode.get(livePlatformCode)?.platform : undefined;
    const rawPlatform =
      liveStopPlatform ??
      (idx === 0 && liveMatches && !blockPartialMismatch ? liveOverlay?.platform : undefined);
    const parsedPlatform = rawPlatform ? Number.parseInt(rawPlatform, 10) : Number.NaN;

    return {
      stationCode: code,
      arr,
      dep,
      haltMins,
      distanceKm: projectedKm,
      ...(Number.isInteger(parsedPlatform) && parsedPlatform > 0
        ? { platform: parsedPlatform }
        : {}),
    };
  });

  const allowLiveMeta = liveMatches && !blockPartialMismatch;
  const effectiveName = (allowLiveMeta ? liveOverlay?.trainName?.trim() : undefined) || match.name;
  const effectiveRunningDays =
    allowLiveMeta && liveOverlay?.runningDays && liveOverlay.runningDays.length > 0
      ? [...liveOverlay.runningDays]
      : match.runningDays;
  const effectiveCategory =
    allowLiveMeta && (liveOverlay?.trainName || liveOverlay?.trainType)
      ? inferRealTrainCategory(liveOverlay.trainType, effectiveName, match.trainNumber)
      : match.category;

  const builtModel: Train = {
    trainNumber: match.trainNumber,
    name: effectiveName,
    category: effectiveCategory,
    direction: match.direction,
    runningDays: effectiveRunningDays,
    stops,
  };

  if (corridorStations && corridorStations.length > 0) {
    return alignTrainModelToStitchedCorridor(builtModel, corridorStations, realStops);
  }
  return builtModel;
}

export interface StationFocusResolution {
  focusStationCode: string | null;
  outsideCorridorMap: boolean;
  requestedCode: string;
  /** Exact interpolated corridor distance (km) along the active 3D route polyline when a stop sits on-track without its own 3D yard entry */
  focusDistanceKm?: number | null;
  /** True when camera focus is interpolated directly along the 3D track polyline rather than snapping to a modeled yard station */
  interpolatedOnTrack?: boolean;
}

export interface LiveTakeoverHandoffGuardInput {
  readonly datasetCorridorId: string | null | undefined;
  readonly selectedCorridorId: string | null | undefined;
  readonly takeoverTrainNumber: string | null | undefined;
  readonly pendingSwitch?: {
    readonly corridorId: string;
    readonly trainNumber: string;
  } | null;
  readonly lockedSearchedTrainNumber?: string | null;
}

/**
 * Pure guard preventing a stale corridor dataset's live-takeover effect (e.g. cached live
 * `12109` on `#171 KYN-NK-MMR-BSL`) from hijacking `selectedCorridorId` or overwriting
 * `pendingTrainSwitchRef` while the user is switching to a different train/corridor
 * (e.g. `22503` on `#330 NJP-NBQ-GHY`).
 */
export function shouldApplyLiveTakeoverHandoff(
  input: LiveTakeoverHandoffGuardInput
): boolean {
  const {
    datasetCorridorId,
    selectedCorridorId,
    takeoverTrainNumber,
    pendingSwitch,
    lockedSearchedTrainNumber,
  } = input;

  if (!datasetCorridorId || !selectedCorridorId) return false;
  // Never fire takeover handoff from a stale dataset while a corridor switch is already in flight
  if (datasetCorridorId !== selectedCorridorId) return false;

  const normTakeover = normalizeTrainNumber(takeoverTrainNumber);
  if (pendingSwitch) {
    if (pendingSwitch.corridorId !== datasetCorridorId) return false;
    const normPending = normalizeTrainNumber(pendingSwitch.trainNumber);
    if (normPending && normTakeover && normPending !== normTakeover) return false;
  }

  if (lockedSearchedTrainNumber) {
    const normLocked = normalizeTrainNumber(lockedSearchedTrainNumber);
    if (normLocked && normTakeover && normLocked !== normTakeover) return false;
  }

  return true;
}

export interface CorridorLoadTrainResolutionInput {
  readonly loadedCorridorId: string;
  readonly loadedTrains: readonly Pick<Train, 'trainNumber'>[];
  readonly fallbackInitialTrainNumber: string | null;
  readonly pendingSwitch?: {
    readonly corridorId: string;
    readonly trainNumber: string;
    readonly preserveRequestedTrainNumber?: boolean;
  } | null;
  readonly lockedSearchedTrainNumber?: string | null;
  readonly activeOverlay?: {
    readonly corridorId: string;
    readonly match: Pick<RealTimetableRouteMatch, 'trainNumber' | 'corridorId' | 'liveFullRouteTakeover'>;
  } | null;
}

/**
 * Pure guard resolving which train number should remain active when a corridor JSON finishes
 * loading asynchronously — preventing stale corridor defaults (e.g. `20825` on `#27 HWH-PUNE`)
 * from overwriting an actively searched or live-resolving train number (e.g. `11437`).
 */
export function resolveCorridorLoadSelectedTrain(
  input: CorridorLoadTrainResolutionInput
): string | null {
  const {
    loadedCorridorId,
    loadedTrains,
    fallbackInitialTrainNumber,
    pendingSwitch,
    lockedSearchedTrainNumber,
    activeOverlay,
  } = input;

  if (pendingSwitch && pendingSwitch.corridorId === loadedCorridorId) {
    const reqNum = pendingSwitch.trainNumber.trim();
    if (reqNum) {
      const normReq = normalizeTrainNumber(reqNum);
      const exactLoaded = loadedTrains.find(
        (t) => t.trainNumber === reqNum || normalizeTrainNumber(t.trainNumber) === normReq
      );
      if (exactLoaded) return exactLoaded.trainNumber;
      if (pendingSwitch.preserveRequestedTrainNumber) {
        return reqNum;
      }
    }
    if (lockedSearchedTrainNumber && lockedSearchedTrainNumber.trim()) {
      return lockedSearchedTrainNumber.trim();
    }
    return loadedTrains[0]?.trainNumber ?? null;
  }

  if (lockedSearchedTrainNumber && lockedSearchedTrainNumber.trim()) {
    return lockedSearchedTrainNumber.trim();
  }

  if (
    activeOverlay &&
    isOverlayMatchingCorridor(activeOverlay, loadedCorridorId) &&
    activeOverlay.match.trainNumber.trim()
  ) {
    return activeOverlay.match.trainNumber.trim();
  }

  return fallbackInitialTrainNumber ?? loadedTrains[0]?.trainNumber ?? null;
}

function projectPointFractionAlongSegment(
  lat: number,
  lng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): { t: number; perpKm: number } {
  const cosLat = Math.cos((((aLat + bLat) * 0.5) * Math.PI) / 180);
  const kmPerDegLat = 111.132;
  const kmPerDegLng = 111.32 * Math.max(0.1, cosLat);
  const ax = 0;
  const ay = 0;
  const bx = (bLng - aLng) * kmPerDegLng;
  const by = (bLat - aLat) * kmPerDegLat;
  const px = (lng - aLng) * kmPerDegLng;
  const py = (lat - aLat) * kmPerDegLat;
  const lenSq = bx * bx + by * by;
  if (lenSq < 1e-6) {
    return { t: 0, perpKm: Math.hypot(px - ax, py - ay) };
  }
  const rawT = (px * bx + py * by) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const projX = ax + t * bx;
  const projY = ay + t * by;
  return { t, perpKm: Math.hypot(px - projX, py - projY) };
}

/**
 * Safely resolves where `CameraRig` should focus when the user clicks any stop in `JourneyTimeline`
 * or switches to Station View:
 * 1. Direct/aliased station in `corridorStations` -> focuses that 3D station (`outsideCorridorMap: false`).
 * 2. Un-modeled / close-in stop along the active corridor span (e.g. `BNC` 3.7 km from `SBC` on 12627,
 *    `DDCC` 75.3 km from `PUNE` on 11437, or `NYP` between `SPE` and `GDR`) -> interpolates its exact
 *    `focusDistanceKm` along the active 3D route polyline (`interpolatedOnTrack: true`, `outsideCorridorMap: false`)
 *    so the camera focuses right on the track with zero "outside the 3D yard map" banner.
 * 3. Truly off-corridor stop with no matching route span or track coordinate (e.g. `TBM`/`MS`/`MSB` on
 *    un-stitched `#4 HYB-MAS`) -> anchors to nearest shared station with `outsideCorridorMap: true`.
 */
export function resolveCorridorStationFocus(
  requestedCode: string,
  corridorStations: readonly Pick<Station, 'code' | 'distanceKm' | 'lat' | 'lng'>[],
  trainStops?: readonly {
    stationCode: string;
    distanceKm?: number;
    lat?: number;
    lng?: number;
  }[],
  options?: {
    readonly totalDistanceKm?: number;
    readonly stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null;
  }
): StationFocusResolution {
  const cleanReq = requestedCode.trim().toUpperCase();
  if (corridorStations.length === 0) {
    return { focusStationCode: null, outsideCorridorMap: true, requestedCode: cleanReq };
  }

  const corridorByCode = new Map<string, Pick<Station, 'code' | 'distanceKm' | 'lat' | 'lng'>>();
  for (const s of corridorStations) {
    corridorByCode.set(s.code.trim().toUpperCase(), s);
  }
  const directAnchor = resolveCorridorAnchorCode(cleanReq, (c) => corridorByCode.has(c));
  if (directAnchor) {
    const matchedSt = corridorByCode.get(directAnchor);
    return {
      focusStationCode: matchedSt?.code ?? directAnchor,
      outsideCorridorMap: false,
      requestedCode: cleanReq,
    };
  }

  const sortedCorridor = [...corridorStations].sort((a, b) => a.distanceKm - b.distanceKm);
  const minCorridorKm = sortedCorridor[0]!.distanceKm;
  const maxCorridorKm = Math.max(
    options?.totalDistanceKm ?? sortedCorridor[sortedCorridor.length - 1]!.distanceKm,
    sortedCorridor[sortedCorridor.length - 1]!.distanceKm
  );

  const resolveStopLatLng = (
    code: string,
    stop?: { lat?: number; lng?: number }
  ): { lat: number; lng: number } | null => {
    if (
      stop &&
      typeof stop.lat === 'number' &&
      Number.isFinite(stop.lat) &&
      typeof stop.lng === 'number' &&
      Number.isFinite(stop.lng)
    ) {
      return { lat: stop.lat, lng: stop.lng };
    }
    const idxEntry = options?.stationIndex?.[code];
    if (
      idxEntry &&
      typeof idxEntry.lat === 'number' &&
      Number.isFinite(idxEntry.lat) &&
      typeof idxEntry.lng === 'number' &&
      Number.isFinite(idxEntry.lng)
    ) {
      return { lat: idxEntry.lat, lng: idxEntry.lng };
    }
    const fb = FALLBACK_BRIDGE_STATION_COORDS[code];
    if (fb) return { lat: fb.lat, lng: fb.lng };
    return null;
  };

  let nearestAnchorCode: string | null = null;
  let reqStopObj:
    | { stationCode: string; distanceKm?: number; lat?: number; lng?: number }
    | undefined;
  let matchedTrainMinKm = minCorridorKm;
  let matchedTrainMaxKm = maxCorridorKm;
  let hasMatchedTrainSpan = false;

  if (trainStops && trainStops.length > 0) {
    const reqIdx = trainStops.findIndex((s) => s.stationCode.trim().toUpperCase() === cleanReq);
    reqStopObj = reqIdx >= 0 ? trainStops[reqIdx] : undefined;
    const anchorIdx = reqIdx >= 0 ? reqIdx : 0;

    let prevAnchorIdx = -1;
    let prevAnchorStation: Pick<Station, 'code' | 'distanceKm' | 'lat' | 'lng'> | null = null;
    let nextAnchorIdx = -1;
    let nextAnchorStation: Pick<Station, 'code' | 'distanceKm' | 'lat' | 'lng'> | null = null;
    let minSpanKm = Number.POSITIVE_INFINITY;
    let maxSpanKm = Number.NEGATIVE_INFINITY;

    let bestStopDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < trainStops.length; i++) {
      const code = trainStops[i]!.stationCode.trim().toUpperCase();
      const matchedKey = resolveCorridorAnchorCode(code, (c) => corridorByCode.has(c));
      if (!matchedKey) continue;
      const st = corridorByCode.get(matchedKey)!;
      if (st.distanceKm < minSpanKm) minSpanKm = st.distanceKm;
      if (st.distanceKm > maxSpanKm) maxSpanKm = st.distanceKm;

      const dist = Math.abs(i - anchorIdx);
      if (dist < bestStopDist) {
        bestStopDist = dist;
        nearestAnchorCode = st.code;
      }
      if (reqIdx >= 0) {
        if (i < reqIdx) {
          prevAnchorIdx = i;
          prevAnchorStation = st;
        } else if (i > reqIdx && nextAnchorIdx < 0) {
          nextAnchorIdx = i;
          nextAnchorStation = st;
        }
      }
    }
    if (Number.isFinite(minSpanKm) && Number.isFinite(maxSpanKm)) {
      matchedTrainMinKm = minSpanKm;
      matchedTrainMaxKm = maxSpanKm;
      hasMatchedTrainSpan = true;
    }

    // Bracketed between two corridor stations along the train's route (e.g. BNC 3.7 km from SBC
    // on 12627, DDCC 75.3 km from PUNE on 11437, NYP between SPE & GDR, KVZ between NLR & OGL):
    // interpolate its exact 3D track position and return outsideCorridorMap: false.
    if (reqIdx >= 0 && prevAnchorIdx >= 0 && nextAnchorIdx >= 0 && prevAnchorStation && nextAnchorStation) {
      const prevStop = trainStops[prevAnchorIdx]!;
      const nextStop = trainStops[nextAnchorIdx]!;
      const reqStop = trainStops[reqIdx]!;
      let frac: number | null = null;

      if (
        typeof prevStop.distanceKm === 'number' &&
        Number.isFinite(prevStop.distanceKm) &&
        typeof reqStop.distanceKm === 'number' &&
        Number.isFinite(reqStop.distanceKm) &&
        typeof nextStop.distanceKm === 'number' &&
        Number.isFinite(nextStop.distanceKm) &&
        Math.abs(nextStop.distanceKm - prevStop.distanceKm) > 1e-4
      ) {
        const rawRatio =
          (reqStop.distanceKm - prevStop.distanceKm) / (nextStop.distanceKm - prevStop.distanceKm);
        if (rawRatio > 0 && rawRatio < 1) {
          frac = rawRatio;
        }
      }

      if (frac === null) {
        const reqGeo = resolveStopLatLng(cleanReq, reqStop);
        if (
          reqGeo &&
          typeof prevAnchorStation.lat === 'number' &&
          typeof prevAnchorStation.lng === 'number' &&
          typeof nextAnchorStation.lat === 'number' &&
          typeof nextAnchorStation.lng === 'number'
        ) {
          frac = projectPointFractionAlongSegment(
            reqGeo.lat,
            reqGeo.lng,
            prevAnchorStation.lat,
            prevAnchorStation.lng,
            nextAnchorStation.lat,
            nextAnchorStation.lng
          ).t;
        }
      }

      if (frac === null) {
        frac = (reqIdx - prevAnchorIdx) / Math.max(1, nextAnchorIdx - prevAnchorIdx);
      }

      const rawInterpKm =
        prevAnchorStation.distanceKm +
        frac * (nextAnchorStation.distanceKm - prevAnchorStation.distanceKm);
      const focusDistanceKm =
        Math.round(Math.max(minCorridorKm, Math.min(maxCorridorKm, rawInterpKm)) * 10) / 10;
      const closerCode =
        Math.abs(focusDistanceKm - prevAnchorStation.distanceKm) <=
        Math.abs(focusDistanceKm - nextAnchorStation.distanceKm)
          ? prevAnchorStation.code
          : nextAnchorStation.code;

      return {
        focusStationCode: closerCode,
        focusDistanceKm,
        interpolatedOnTrack: true,
        outsideCorridorMap: false,
        requestedCode: cleanReq,
      };
    }
  }

  // Unbracketed stop with geographic coordinates lying directly on the train's active modeled
  // corridor span (<= 15 km): project onto that track segment cleanly rather than surfacing an
  // outside-corridor warning, while rejecting stops that fall only near an unused corridor tail
  // (e.g. TBM/MS/MSB south of SPE on un-stitched #4 HYB-MAS).
  const reqGeo = resolveStopLatLng(cleanReq, reqStopObj);
  if (reqGeo && sortedCorridor.length >= 2) {
    let bestPerpKm = Number.POSITIVE_INFINITY;
    let bestKm: number | null = null;
    let bestCode: string | null = null;
    for (let i = 0; i < sortedCorridor.length - 1; i++) {
      const a = sortedCorridor[i]!;
      const b = sortedCorridor[i + 1]!;
      if (
        hasMatchedTrainSpan &&
        (a.distanceKm < matchedTrainMinKm - 0.1 || b.distanceKm > matchedTrainMaxKm + 0.1)
      ) {
        continue;
      }
      if (
        typeof a.lat !== 'number' ||
        typeof a.lng !== 'number' ||
        typeof b.lat !== 'number' ||
        typeof b.lng !== 'number'
      ) {
        continue;
      }
      const proj = projectPointFractionAlongSegment(reqGeo.lat, reqGeo.lng, a.lat, a.lng, b.lat, b.lng);
      if (proj.perpKm < bestPerpKm) {
        bestPerpKm = proj.perpKm;
        bestKm = a.distanceKm + proj.t * (b.distanceKm - a.distanceKm);
        bestCode = proj.t <= 0.5 ? a.code : b.code;
      }
    }
    if (bestKm !== null && bestPerpKm <= 15) {
      return {
        focusStationCode: bestCode ?? nearestAnchorCode,
        focusDistanceKm: Math.round(Math.max(minCorridorKm, Math.min(maxCorridorKm, bestKm)) * 10) / 10,
        interpolatedOnTrack: true,
        outsideCorridorMap: false,
        requestedCode: cleanReq,
      };
    }
  }

  if (nearestAnchorCode) {
    return { focusStationCode: nearestAnchorCode, outsideCorridorMap: true, requestedCode: cleanReq };
  }

  return {
    focusStationCode: corridorStations[corridorStations.length - 1]?.code ?? corridorStations[0]?.code ?? null,
    outsideCorridorMap: true,
    requestedCode: cleanReq,
  };
}

export interface CorridorJunctionHandoffResult {
  targetCorridorId: string;
  shouldSwapCorridor: boolean;
  focusStationCode: string | null;
  outsideCorridorMap: boolean;
  junctionCode: string | null;
  requestedCode: string;
}

const TBM_SPE_CONNECTOR_STATIONS = new Set(['TBM', 'MS', 'MSB']);
const HYB_MAS_MAINLINE_STATIONS = new Set([
  'HYB',
  'CTYL',
  'NLDA',
  'MRGA',
  'NDKD',
  'GNT',
  'TEL',
  'CLX',
  'OGL',
  'NLR',
  'GDR',
  'SPE',
  'MAS',
]);

/**
 * Resolves a seamless junction handoff between `#340 TBM-SPE` and `#4 HYB-MAS` at `SPE`
 * when viewing `12759 Charminar Express` (or any through-running train traversing `TBM/MS/MSB`
 * and `SPE/HYB-MAS`), while falling back to `resolveCorridorStationFocus` for un-modeled
 * off-corridor stops such as `NYP` or `KVZ`.
 */
export function resolveCorridorJunctionHandoff(
  requestedCode: string,
  activeCorridorId: string,
  activeCorridorStations: readonly Pick<Station, 'code' | 'distanceKm'>[],
  trainStops?: readonly { stationCode: string }[]
): CorridorJunctionHandoffResult {
  const cleanReq = requestedCode.trim().toUpperCase();
  const stopCodes = new Set((trainStops ?? []).map((s) => s.stationCode.trim().toUpperCase()));
  const touchesTbmSpeConnector =
    TBM_SPE_CONNECTOR_STATIONS.has(cleanReq) ||
    stopCodes.has('TBM') ||
    stopCodes.has('MS') ||
    stopCodes.has('MSB');
  const isTbmSpePair =
    (activeCorridorId === 'HYB-MAS' || activeCorridorId === 'TBM-SPE') &&
    touchesTbmSpeConnector;

  if (isTbmSpePair) {
    if (TBM_SPE_CONNECTOR_STATIONS.has(cleanReq)) {
      return {
        targetCorridorId: 'TBM-SPE',
        shouldSwapCorridor: activeCorridorId !== 'TBM-SPE',
        focusStationCode: cleanReq,
        outsideCorridorMap: false,
        junctionCode: 'SPE',
        requestedCode: cleanReq,
      };
    }

    if (activeCorridorId === 'TBM-SPE') {
      if (HYB_MAS_MAINLINE_STATIONS.has(cleanReq)) {
        return {
          targetCorridorId: 'HYB-MAS',
          shouldSwapCorridor: true,
          focusStationCode: cleanReq,
          outsideCorridorMap: false,
          junctionCode: 'SPE',
          requestedCode: cleanReq,
        };
      }
      // Un-modeled mainline stop (e.g., NYP or KVZ) while inspecting TBM-SPE:
      // swap back to #4 HYB-MAS and anchor cleanly using mainline station order.
      const hybMasProxyStations = Array.from(HYB_MAS_MAINLINE_STATIONS).map((code, idx) => ({
        code,
        distanceKm: idx,
      }));
      const anchored = resolveCorridorStationFocus(cleanReq, hybMasProxyStations, trainStops);
      return {
        targetCorridorId: 'HYB-MAS',
        shouldSwapCorridor: true,
        focusStationCode: anchored.focusStationCode,
        outsideCorridorMap: anchored.outsideCorridorMap,
        junctionCode: 'SPE',
        requestedCode: cleanReq,
      };
    }
  }

  const localFocus = resolveCorridorStationFocus(cleanReq, activeCorridorStations, trainStops);
  return {
    targetCorridorId: activeCorridorId,
    shouldSwapCorridor: false,
    focusStationCode: localFocus.focusStationCode,
    outsideCorridorMap: localFocus.outsideCorridorMap,
    junctionCode: null,
    requestedCode: localFocus.requestedCode,
  };
}

/**
 * Stitches `#340 TBM-SPE` (`TBM -> MS -> MSB -> SPE`) and `#4 HYB-MAS` (`SPE -> ... -> HYB`)
 * in memory at runtime into one continuous 3D corridor from Tambaram to Hyderabad Deccan:
 * - Preserves `TBM` (10 PF), `MS` (11 PF), `MSB` (10 PF), and deduplicates the shared `SPE` (4 PF)
 *   junction station without duplicate vertices or reversed spline segments.
 * - Shifts upstream `HYB-MAS` stations (`GDR`..`HYB`) to monotonically ascending `distanceKm`
 *   starting from `tbmSpe.corridor.totalDistanceKm` (`85.2 -> 717.2 km`).
 * - Optionally splices `KVZ` (`4 PF`, `14.9132, 79.9929`) from `#103 GDR-OGL` into `[NLR .. OGL]`
 *   without pulling in minor `GDR-OGL` halts, preserving `>= 56 km` spacing and `worldY >= 0.04`.
 * - Remaps train stop distances/directions onto the continuous stitched chainage cleanly.
 */
export function stitchTbmSpeWithHybMasDataset(
  tbmSpeDataset: CorridorDataset,
  hybMasDataset: CorridorDataset,
  gdrOglDataset?: CorridorDataset
): CorridorDataset {
  const speFallbackWp = tbmSpeDataset.corridor.waypoints[tbmSpeDataset.corridor.waypoints.length - 1];
  const speTbmStation =
    tbmSpeDataset.stations.find((s) => s.code === 'SPE') ??
    tbmSpeDataset.stations[tbmSpeDataset.stations.length - 1];
  const speHybStation = hybMasDataset.stations.find((s) => s.code === 'SPE');
  const speLat = speHybStation?.lat ?? speTbmStation?.lat ?? speFallbackWp?.lat ?? 13.7024;
  const speLng = speHybStation?.lng ?? speTbmStation?.lng ?? speFallbackWp?.lng ?? 80.0205;
  const tbmSpeLenKm = tbmSpeDataset.corridor.totalDistanceKm;
  const hybSpeKm = speHybStation?.distanceKm ?? 632;

  const kvzSourceStation = gdrOglDataset?.stations.find(
    (s) => s.code.trim().toUpperCase() === 'KVZ'
  );
  const kvzWaypoint: Waypoint | null = kvzSourceStation
    ? (() => {
        const matchedWp = gdrOglDataset?.corridor.waypoints.find(
          (w) =>
            kvzSourceStation.lat !== undefined &&
            kvzSourceStation.lng !== undefined &&
            Math.hypot(w.lat - kvzSourceStation.lat, w.lng - kvzSourceStation.lng) < 0.02
        );
        if (matchedWp) {
          return {
            ...matchedWp,
            worldY: Math.max(0.04, Number.isFinite(matchedWp.worldY) ? matchedWp.worldY : 0.14),
          };
        }
        const lat = kvzSourceStation.lat ?? 14.9132;
        const lng = kvzSourceStation.lng ?? 79.9929;
        return {
          lat,
          lng,
          worldX: Math.round((lng - GEO_ORIGIN_LNG) * WORLD_UNITS_PER_DEG_LNG * 100) / 100,
          worldY: 0.14,
          worldZ: Math.round(-(lat - GEO_ORIGIN_LAT) * WORLD_UNITS_PER_DEG_LAT * 100) / 100,
        };
      })()
    : null;

  // 1. Continuous non-overlapping waypoints: TBM -> ... -> SPE -> GDR -> NLR -> (KVZ) -> OGL -> ... -> HYB
  const hybWps = hybMasDataset.corridor.waypoints;
  let hybSpeWpIdx = hybWps.findIndex(
    (w) => Math.hypot(w.lat - speLat, w.lng - speLng) < 0.03
  );
  if (hybSpeWpIdx < 0) {
    let bestDist = Infinity;
    for (let i = 0; i < hybWps.length; i++) {
      const w = hybWps[i]!;
      const d = Math.hypot(w.lat - speLat, w.lng - speLng);
      if (d < bestDist) {
        bestDist = d;
        hybSpeWpIdx = i;
      }
    }
  }

  const combinedWaypoints: Waypoint[] = [];
  const pushUniqueWp = (wp: Waypoint) => {
    const prev = combinedWaypoints[combinedWaypoints.length - 1];
    if (prev && Math.hypot(prev.lat - wp.lat, prev.lng - wp.lng) < 1e-5) return;
    combinedWaypoints.push({ ...wp });
  };

  for (const wp of tbmSpeDataset.corridor.waypoints) {
    pushUniqueWp(wp);
  }
  const upstreamWps = hybSpeWpIdx > 0 ? hybWps.slice(0, hybSpeWpIdx).reverse() : [];
  const nlrHybStation = hybMasDataset.stations.find((s) => s.code.trim().toUpperCase() === 'NLR');
  const oglHybStation = hybMasDataset.stations.find((s) => s.code.trim().toUpperCase() === 'OGL');
  let patchedUpstreamWps: Waypoint[] = upstreamWps;
  if (kvzWaypoint && nlrHybStation?.lat !== undefined && oglHybStation?.lat !== undefined) {
    const minSpanLat = Math.min(nlrHybStation.lat, oglHybStation.lat) + 0.05;
    const maxSpanLat = Math.max(nlrHybStation.lat, oglHybStation.lat) - 0.05;
    let replacedMid = false;
    patchedUpstreamWps = [];
    for (const wp of upstreamWps) {
      if (!replacedMid && wp.lat >= minSpanLat && wp.lat <= maxSpanLat) {
        patchedUpstreamWps.push(kvzWaypoint);
        replacedMid = true;
        continue;
      }
      patchedUpstreamWps.push(wp);
    }
    if (!replacedMid) {
      const nlrIdx = patchedUpstreamWps.findIndex(
        (w) =>
          Math.hypot(w.lat - nlrHybStation.lat!, w.lng - (nlrHybStation.lng ?? w.lng)) < 0.03
      );
      if (nlrIdx >= 0) {
        patchedUpstreamWps = [
          ...patchedUpstreamWps.slice(0, nlrIdx + 1),
          kvzWaypoint,
          ...patchedUpstreamWps.slice(nlrIdx + 1),
        ];
      }
    }
  }
  for (const wp of patchedUpstreamWps) {
    pushUniqueWp(wp);
  }

  // 2. Deduplicated station list with monotonically ascending distanceKm
  const prefixStations: Station[] = tbmSpeDataset.stations.map((s) => ({ ...s }));
  const seenCodes = new Set(prefixStations.map((s) => s.code.trim().toUpperCase()));
  const upstreamStations: Station[] = hybMasDataset.stations
    .filter((s) => {
      const code = s.code.trim().toUpperCase();
      return (
        code !== 'MAS' &&
        code !== 'SPE' &&
        !seenCodes.has(code) &&
        s.distanceKm <= hybSpeKm + 0.01
      );
    })
    .sort((a, b) => b.distanceKm - a.distanceKm)
    .map((s) => {
      const shiftedKm = Math.round((tbmSpeLenKm + (hybSpeKm - s.distanceKm)) * 10) / 10;
      seenCodes.add(s.code.trim().toUpperCase());
      return {
        ...s,
        distanceKm: shiftedKm,
      };
    });

  if (kvzSourceStation && !seenCodes.has('KVZ')) {
    const stitchedNlr = upstreamStations.find((s) => s.code.trim().toUpperCase() === 'NLR');
    const stitchedOgl = upstreamStations.find((s) => s.code.trim().toUpperCase() === 'OGL');
    const gdrOglNlr = gdrOglDataset?.stations.find((s) => s.code.trim().toUpperCase() === 'NLR');
    const gdrOglOgl = gdrOglDataset?.stations.find((s) => s.code.trim().toUpperCase() === 'OGL');
    if (stitchedNlr && stitchedOgl) {
      const nlrSrcKm = gdrOglNlr?.distanceKm ?? 38;
      const oglSrcKm = gdrOglOgl?.distanceKm ?? 154;
      const frac =
        oglSrcKm > nlrSrcKm
          ? Math.max(
              0.15,
              Math.min(0.85, (kvzSourceStation.distanceKm - nlrSrcKm) / (oglSrcKm - nlrSrcKm))
            )
          : 0.5;
      const kvzStitchedKm =
        Math.round(
          (stitchedNlr.distanceKm + frac * (stitchedOgl.distanceKm - stitchedNlr.distanceKm)) * 10
        ) / 10;
      seenCodes.add('KVZ');
      upstreamStations.push({
        ...kvzSourceStation,
        distanceKm: kvzStitchedKm,
      });
      upstreamStations.sort((a, b) => a.distanceKm - b.distanceKm);
    }
  }

  const stations: Station[] = [...prefixStations, ...upstreamStations];
  const totalDistanceKm =
    stations[stations.length - 1]?.distanceKm ?? Math.round((tbmSpeLenKm + hybSpeKm) * 10) / 10;

  // 3. Remap HYB-MAS trains onto the continuous TBM (0) -> HYB (totalDistanceKm) chainage
  const mapHybKmToStitched = (hybKm: number): number =>
    Math.round((tbmSpeLenKm + (hybSpeKm - hybKm)) * 10) / 10;

  const trains: Train[] = [];
  for (const t of hybMasDataset.trains) {
    const normNum = normalizeTrainNumber(t.trainNumber);
    if (normNum === '12759') {
      const downstreamStops: TrainStop[] = t.stops
        .filter((s) => {
          const c = s.stationCode.trim().toUpperCase();
          return c !== 'MAS' && s.distanceKm <= hybSpeKm + 0.01;
        })
        .map((s) => ({
          ...s,
          distanceKm:
            s.stationCode.trim().toUpperCase() === 'SPE'
              ? tbmSpeLenKm
              : mapHybKmToStitched(s.distanceKm),
        }));
      trains.push({
        ...t,
        direction: 'DOWN',
        stops: [
          { stationCode: 'TBM', arr: null, dep: '17:30', haltMins: 0, distanceKm: 0 },
          { stationCode: 'MS', arr: '18:00', dep: '18:05', haltMins: 5, distanceKm: 25 },
          { stationCode: 'MSB', arr: '18:18', dep: '18:20', haltMins: 2, distanceKm: 50 },
          ...downstreamStops,
        ],
      });
      continue;
    }
    if (normNum === '12760') {
      const upstreamStops: TrainStop[] = t.stops
        .filter((s) => {
          const c = s.stationCode.trim().toUpperCase();
          return c !== 'MAS' && s.distanceKm <= hybSpeKm + 0.01;
        })
        .map((s) => ({
          ...s,
          distanceKm:
            s.stationCode.trim().toUpperCase() === 'SPE'
              ? tbmSpeLenKm
              : mapHybKmToStitched(s.distanceKm),
        }));
      trains.push({
        ...t,
        direction: 'UP',
        stops: [
          ...upstreamStops,
          { stationCode: 'MSB', arr: '06:58', dep: '07:00', haltMins: 2, distanceKm: 50 },
          { stationCode: 'MS', arr: '07:15', dep: '07:20', haltMins: 5, distanceKm: 25 },
          { stationCode: 'TBM', arr: '07:55', dep: null, haltMins: 0, distanceKm: 0 },
        ],
      });
      continue;
    }

    const mappedStops = t.stops
      .filter((s) => s.distanceKm <= hybSpeKm + 0.01)
      .map((s) => ({
        ...s,
        distanceKm: mapHybKmToStitched(s.distanceKm),
      }));
    if (mappedStops.length >= 2) {
      trains.push({
        ...t,
        direction: t.direction === 'DOWN' ? 'UP' : 'DOWN',
        stops: mappedStops,
      });
    }
  }

  return {
    corridor: {
      id: hybMasDataset.corridor.id,
      name: 'Tambaram – Chennai Beach – Gudur – Hyderabad Corridor',
      zones: ['SR', 'SCR'],
      totalDistanceKm,
      waypoints: combinedWaypoints,
    },
    stations,
    trains,
  };
}

/**
 * Stitches the #341 `TVCN-QLN` connector (`TVCN -> QLN`) ahead of #30 `TVC-MAS`
 * (`QLN -> KYJ -> ERS -> CBE -> MAS`) at runtime so trains starting or stopping at
 * Thiruvananthapuram North (`TVCN`, e.g., 12512 Rapti Sagar Express) run continuously onto
 * `TVC-MAS` with real 3D `TVCN` (6 PF) and `QLN` (6 PF) yards and zero corridor swap.
 */
export function stitchTvcnQlnWithTvcMasDataset(
  tvcnQlnDataset: CorridorDataset,
  tvcMasDataset: CorridorDataset
): CorridorDataset {
  const qlnTvcn = tvcnQlnDataset.stations.find((s) => s.code.trim().toUpperCase() === 'QLN');
  const qlnTvc = tvcMasDataset.stations.find((s) => s.code.trim().toUpperCase() === 'QLN');
  const qlnLat = qlnTvc?.lat ?? qlnTvcn?.lat ?? 8.8861;
  const qlnLng = qlnTvc?.lng ?? qlnTvcn?.lng ?? 76.5944;
  const tvcnQlnLenKm = qlnTvcn?.distanceKm ?? tvcnQlnDataset.corridor.totalDistanceKm;
  const qlnTvcKm = qlnTvc?.distanceKm ?? 65;
  const shiftKm = tvcnQlnLenKm - qlnTvcKm;

  // 1. Continuous non-overlapping waypoints: TVCN -> ... -> QLN -> KYJ -> ... -> MAS
  const tvcWps = tvcMasDataset.corridor.waypoints;
  let tvcQlnWpIdx = tvcWps.findIndex(
    (w) => Math.hypot(w.lat - qlnLat, w.lng - qlnLng) < 0.03
  );
  if (tvcQlnWpIdx < 0) {
    let bestDist = Infinity;
    for (let i = 0; i < tvcWps.length; i++) {
      const w = tvcWps[i]!;
      const d = Math.hypot(w.lat - qlnLat, w.lng - qlnLng);
      if (d < bestDist) {
        bestDist = d;
        tvcQlnWpIdx = i;
      }
    }
  }

  const combinedWaypoints: Waypoint[] = [];
  const pushUniqueWp = (wp: Waypoint) => {
    const prev = combinedWaypoints[combinedWaypoints.length - 1];
    if (prev && Math.hypot(prev.lat - wp.lat, prev.lng - wp.lng) < 1e-5) return;
    combinedWaypoints.push({
      ...wp,
      worldY: Math.max(0.04, Number.isFinite(wp.worldY) ? wp.worldY : 0.1),
    });
  };

  for (const wp of tvcnQlnDataset.corridor.waypoints) {
    pushUniqueWp(wp);
  }
  const upstreamWps = tvcQlnWpIdx >= 0 ? tvcWps.slice(tvcQlnWpIdx + 1) : tvcWps;
  for (const wp of upstreamWps) {
    pushUniqueWp(wp);
  }

  // 2. Deduplicated station list with monotonically ascending distanceKm
  const prefixStations: Station[] = tvcnQlnDataset.stations.map((s) => ({ ...s }));
  const seenCodes = new Set(prefixStations.map((s) => s.code.trim().toUpperCase()));
  const upstreamStations: Station[] = tvcMasDataset.stations
    .filter((s) => {
      const code = s.code.trim().toUpperCase();
      return code !== 'TVC' && code !== 'QLN' && !seenCodes.has(code) && s.distanceKm > qlnTvcKm;
    })
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .map((s) => {
      seenCodes.add(s.code.trim().toUpperCase());
      return {
        ...s,
        distanceKm: Math.round((s.distanceKm + shiftKm) * 10) / 10,
      };
    });

  const stations: Station[] = [...prefixStations, ...upstreamStations];
  const totalDistanceKm =
    stations[stations.length - 1]?.distanceKm ??
    Math.round((tvcMasDataset.corridor.totalDistanceKm + shiftKm) * 10) / 10;

  // 3. Remap TVC-MAS trains onto continuous TVCN (0) -> QLN (57.7) -> MAS chainage
  const trains: Train[] = [];
  for (const t of tvcMasDataset.trains) {
    const mappedStops: TrainStop[] = [];
    for (const s of t.stops) {
      const code = s.stationCode.trim().toUpperCase();
      if (code === 'TVC' || s.distanceKm <= 0.01) {
        mappedStops.push({ ...s, stationCode: 'TVCN', distanceKm: 0 });
      } else if (code === 'QLN') {
        mappedStops.push({ ...s, distanceKm: tvcnQlnLenKm });
      } else if (s.distanceKm > qlnTvcKm + 0.01) {
        mappedStops.push({
          ...s,
          distanceKm: Math.round((s.distanceKm + shiftKm) * 10) / 10,
        });
      }
    }
    if (mappedStops.length >= 2) {
      trains.push({
        ...t,
        stops: mappedStops,
      });
    }
  }

  return {
    corridor: {
      id: tvcMasDataset.corridor.id,
      name: 'Thiruvananthapuram North – Kollam – Chennai Corridor',
      zones: ['SR'],
      totalDistanceKm,
      waypoints: combinedWaypoints,
    },
    stations,
    trains,
  };
}

export interface CorridorChainSegmentSpec {
  corridorId: string;
  fromCode: string;
  toCode: string;
  /** True when synthesized as a direct coordinate polyline bridge between stops lacking a corridor JSON */
  isDirectBridge?: boolean;
  /** Optional timetable distance (km) hint for direct coordinate bridges */
  bridgeDistanceKm?: number;
}

/**
 * Fallback geographic coordinates for major Indian Railways junctions/terminals used ONLY
 * when synthesizing a direct coordinate polyline bridge and neither loaded corridor JSONs,
 * `stationIndex.json`, nor live stop metadata supplied `(lat, lng)`.
 */
const FALLBACK_BRIDGE_STATION_COORDS: Readonly<
  Record<string, { lat: number; lng: number; platforms?: number; isJunction?: boolean }>
> = {
  CSMT: { lat: 18.9398, lng: 72.8355, platforms: 18, isJunction: false },
  CSTM: { lat: 18.9398, lng: 72.8355, platforms: 18, isJunction: false },
  DR: { lat: 19.0172, lng: 72.843, platforms: 8, isJunction: true },
  KYN: { lat: 19.2347, lng: 73.1297, platforms: 8, isJunction: true },
  LNL: { lat: 18.7481, lng: 73.4072, platforms: 3, isJunction: false },
  PUNE: { lat: 18.5294, lng: 73.8731, platforms: 6, isJunction: true },
  DD: { lat: 18.4648, lng: 74.5789, platforms: 6, isJunction: true },
  SUR: { lat: 17.6645, lng: 75.8934, platforms: 5, isJunction: true },
  KLBG: { lat: 17.3193, lng: 76.8266, platforms: 4, isJunction: false },
  WADI: { lat: 17.0543, lng: 76.9916, platforms: 4, isJunction: true },
  RC: { lat: 16.1977, lng: 77.3398, platforms: 3, isJunction: false },
  GTL: { lat: 15.1756, lng: 77.3666, platforms: 7, isJunction: true },
  RU: { lat: 13.6363, lng: 79.5063, platforms: 5, isJunction: true },
  AJJ: { lat: 13.0815, lng: 79.668, platforms: 8, isJunction: true },
  PER: { lat: 13.107, lng: 80.2445, platforms: 4, isJunction: false },
  MAS: { lat: 13.0827, lng: 80.275, platforms: 12, isJunction: false },
  MS: { lat: 13.0777, lng: 80.2602, platforms: 11, isJunction: false },
  MSB: { lat: 13.0928, lng: 80.2927, platforms: 10, isJunction: true },
  TBM: { lat: 12.9255, lng: 80.118, platforms: 10, isJunction: false },
  TVC: { lat: 8.4867, lng: 76.9512, platforms: 5, isJunction: false },
  TVCN: { lat: 8.5241, lng: 76.9061, platforms: 6, isJunction: false },
  QLN: { lat: 8.8866, lng: 76.5968, platforms: 6, isJunction: true },
  SC: { lat: 17.4332, lng: 78.5015, platforms: 10, isJunction: true },
  HYB: { lat: 17.3921, lng: 78.4673, platforms: 6, isJunction: false },
  CHZ: { lat: 17.4547, lng: 78.5985, platforms: 9, isJunction: false },
  SBC: { lat: 12.9781, lng: 77.5713, platforms: 10, isJunction: true },
  NDLS: { lat: 28.6429, lng: 77.2191, platforms: 16, isJunction: true },
  NZM: { lat: 28.5879, lng: 77.2508, platforms: 7, isJunction: true },
  JHS: { lat: 25.4484, lng: 78.5685, platforms: 8, isJunction: true },
  HWH: { lat: 22.5839, lng: 88.3426, platforms: 23, isJunction: false },
  LTT: { lat: 19.0703, lng: 72.8917, platforms: 5, isJunction: false },
  BAU: { lat: 21.3344, lng: 76.1987, platforms: 2, isJunction: false },
  MKP: { lat: 25.0635, lng: 81.0937, platforms: 2, isJunction: true },
  PCOI: { lat: 25.3886, lng: 81.8691, platforms: 4, isJunction: true },
  PBH: { lat: 25.9195, lng: 81.9958, platforms: 2, isJunction: true },
  SLN: { lat: 26.265, lng: 82.065, platforms: 4, isJunction: true },
  BNRS: { lat: 25.3082, lng: 82.9719, platforms: 8, isJunction: false },
  BSB: { lat: 25.3273, lng: 82.9865, platforms: 9, isJunction: true },
  PRYJ: { lat: 25.445, lng: 81.8286, platforms: 10, isJunction: true },
  ALD: { lat: 25.445, lng: 81.8286, platforms: 10, isJunction: true },
  FD: { lat: 26.7689, lng: 82.1325, platforms: 4, isJunction: true },
  AY: { lat: 26.7878, lng: 82.1995, platforms: 4, isJunction: false },
  AHH: { lat: 30.6836, lng: 75.8295, platforms: 2, isJunction: false },
  LDH: { lat: 30.9124, lng: 75.8479, platforms: 7, isJunction: true },
  JAT: { lat: 32.707, lng: 74.8801, platforms: 3, isJunction: false },
  SVDK: { lat: 32.9912, lng: 74.9317, platforms: 3, isJunction: false },
};

/**
 * Computes minimum station-to-station chainage (km) required on a synthesized DIRECT bridge leg
 * so both endpoints retain full unclamped platform aprons and gentle turnout fan angles
 * (preventing narrow/short platform collapse and berth-limit rake truncation at terminal fans
 * like BSB 9 PF -> BNRS 8 PF or PER 4 PF -> MS 11 PF).
 */
function computeStationYardHalfWidthWu(platforms: number): number {
  const safePf = Math.max(1, Math.round(platforms));
  const maxTier = Math.floor((safePf - 1) / 2);
  return 0.28 + maxTier * 0.68;
}

function computeStationApronAndThroatKm(
  platforms: number,
  isEndpointTerminus: boolean
): { apronKm: number; throatKm: number } {
  const safePf = Math.max(1, Math.round(platforms));
  const platWorld = safePf > 2 ? Math.min(20.0, 17.5 + (safePf - 3) * 0.22) : 17.0;
  const halfKm = platWorld * 0.5 * KM_PER_WORLD_UNIT;
  const apronKm = isEndpointTerminus
    ? Math.max(halfKm, platWorld * 0.78 * KM_PER_WORLD_UNIT)
    : halfKm;
  const throatKm = safePf > 2 ? Math.max(5.8, 3.2 + Math.floor((safePf - 1) / 2) * 1.55) : 0;
  return { apronKm, throatKm };
}

function computeRequiredBridgeSpacingKm(
  pfFrom: number,
  pfTo: number,
  isFromStartTerminus: boolean,
  isToEndTerminus: boolean
): number {
  const fromSpec = computeStationApronAndThroatKm(pfFrom, isFromStartTerminus);
  const toSpec = computeStationApronAndThroatKm(pfTo, isToEndTerminus);
  const throatSum = fromSpec.throatKm + toSpec.throatKm;
  return Math.ceil((fromSpec.apronKm + toSpec.apronKm + throatSum * 0.85 + 0.8) * 10) / 10;
}

function unprojectWorldToLatLng(worldX: number, worldZ: number): { lat: number; lng: number } {
  return {
    lat: Number((GEO_ORIGIN_LAT - worldZ / WORLD_UNITS_PER_DEG_LAT).toFixed(5)),
    lng: Number((GEO_ORIGIN_LNG + worldX / WORLD_UNITS_PER_DEG_LNG).toFixed(5)),
  };
}

function haversineDistanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/**
 * Ordered 21-segment pan-India corridor chain covering all 54 3D stations of
 * 12512 Gorakhpur Rapti Sagar SF Express (`TVCN -> QLN -> KYJ -> ERS -> TCR ->
 * WKI -> OTP -> PGT -> MAS -> GDR -> OGL -> BZA -> KMT -> WL -> KZJ -> RDM ->
 * SKZR -> BPQ -> CD -> HGT -> SEGM -> NGP -> PAR -> AMLA -> BZU -> GDYA ->
 * ET -> BPL -> LAR -> VGLJ -> ORAI -> PHN -> CNB -> ON -> BBK -> GD -> MUR ->
 * BST -> KLD -> GKP`) across existing corridors plus `#341 TVCN-QLN` and `#342 WKI-OTP-PGT`.
 */
export interface TerminusThroatHint {
  /** Neighbor station codes situated on the single reversing throat side of this stub-end terminal */
  readonly throatNeighbors: readonly string[];
}

/**
 * Geographic single-throat approach lookup used to automatically infer dead-end orientation
 * (`START` vs `END`) when stitching pan-India corridors through a mid-route stub terminus.
 */
export const TERMINUS_THROAT_HINTS: Readonly<Record<string, TerminusThroatHint>> = {
  MAS: { throatNeighbors: ['ENR', 'GDR', 'SPE', 'OGL'] },
  CSMT: { throatNeighbors: ['DR', 'TNA', 'KYN'] },
  CSTM: { throatNeighbors: ['DR', 'TNA', 'KYN'] },
  SDAH: { throatNeighbors: ['RHA', 'BRP'] },
  CAPE: { throatNeighbors: ['NCJ', 'ANY', 'NJT'] },
  VSKP: { throatNeighbors: ['VZM'] },
};

/**
 * Infers `START` vs `END` dead-end concourse orientation for any mid-corridor stub terminus
 * in an ordered station sequence based on which adjacent station lies on its single throat.
 */
export function inferMidCorridorTerminusEnds(
  stationCodes: readonly string[]
): Record<string, TerminusEnd> {
  const inferred: Record<string, TerminusEnd> = {};
  for (let i = 1; i < stationCodes.length - 1; i++) {
    const code = stationCodes[i]!.trim().toUpperCase();
    const hint = TERMINUS_THROAT_HINTS[code];
    if (!hint) continue;
    const prevCode = stationCodes[i - 1]!.trim().toUpperCase();
    const nextCode = stationCodes[i + 1]!.trim().toUpperCase();
    const throatSet = new Set(hint.throatNeighbors);
    const prevIsThroat = throatSet.has(prevCode);
    const nextIsThroat = throatSet.has(nextCode);
    if (nextIsThroat && !prevIsThroat) {
      inferred[code] = 'START';
    } else if (prevIsThroat && !nextIsThroat) {
      inferred[code] = 'END';
    }
  }
  return inferred;
}

export interface CorridorOptionalSpliceSpec {
  readonly corridorId: string;
  readonly stationCode: string;
  readonly betweenCodes: readonly [string, string];
}

export interface CorridorStitchProfile {
  readonly trainNumbers: readonly string[];
  readonly baseCorridorId: string;
  readonly corridorName: string;
  readonly zones: readonly string[];
  readonly segmentSpecs: readonly CorridorChainSegmentSpec[];
  readonly terminusEndByCode?: Readonly<Record<string, TerminusEnd>>;
  readonly optionalSplices?: readonly CorridorOptionalSpliceSpec[];
  readonly maxSpeedKmph?: number;
}

export interface CorridorStitchPlan {
  readonly planKey: string;
  readonly baseCorridorId: string;
  readonly corridorName: string;
  readonly zones: string[];
  readonly segmentSpecs: readonly CorridorChainSegmentSpec[];
  readonly requiredCorridorIds: readonly string[];
  readonly terminusEndByCode: Readonly<Record<string, TerminusEnd>>;
  readonly optionalSplices: readonly CorridorOptionalSpliceSpec[];
  readonly injectTrainNumber: string | null;
  readonly maxSpeedKmph?: number;
  readonly isCurated: boolean;
}

export const RAPTI_SAGAR_12512_SEGMENT_SPECS: readonly CorridorChainSegmentSpec[] = [
  { corridorId: 'TVCN-QLN', fromCode: 'TVCN', toCode: 'QLN' },
  { corridorId: 'KYJ-QLN-TVC', fromCode: 'QLN', toCode: 'KYJ' },
  { corridorId: 'ERS-ALLP-KYJ', fromCode: 'KYJ', toCode: 'ERS' },
  { corridorId: 'TCR-AWY-ERS', fromCode: 'ERS', toCode: 'TCR' },
  { corridorId: 'PGT-SRR-TCR', fromCode: 'TCR', toCode: 'WKI' },
  { corridorId: 'WKI-OTP-PGT', fromCode: 'WKI', toCode: 'PGT' },
  { corridorId: 'TVC-MAS', fromCode: 'PGT', toCode: 'MAS' },
  { corridorId: 'MAS-GDR', fromCode: 'MAS', toCode: 'GDR' },
  { corridorId: 'GDR-OGL', fromCode: 'GDR', toCode: 'OGL' },
  { corridorId: 'OGL-BZA', fromCode: 'OGL', toCode: 'BZA' },
  { corridorId: 'HYB-VSKP', fromCode: 'BZA', toCode: 'KMT' },
  { corridorId: 'KZJ-KMT-DKJ', fromCode: 'KMT', toCode: 'KZJ' },
  { corridorId: 'KZJ-RDM-SKZR', fromCode: 'KZJ', toCode: 'SKZR' },
  { corridorId: 'NGP-HYB', fromCode: 'SKZR', toCode: 'BPQ' },
  { corridorId: 'WR-CD-BPQ', fromCode: 'BPQ', toCode: 'HGT' },
  { corridorId: 'NGP-HYB', fromCode: 'HGT', toCode: 'NGP' },
  { corridorId: 'BPL-BZU-NGP', fromCode: 'NGP', toCode: 'BPL' },
  { corridorId: 'BPL-BINA-VGLJ', fromCode: 'BPL', toCode: 'VGLJ' },
  { corridorId: 'VGLJ-ORAI-CNB', fromCode: 'VGLJ', toCode: 'CNB' },
  { corridorId: 'CNB-LKO-BBK-GD', fromCode: 'CNB', toCode: 'GD' },
  { corridorId: 'LKO-HJP', fromCode: 'GD', toCode: 'GKP' },
] as const;

export const RAPTI_SAGAR_12512_REQUIRED_CORRIDOR_IDS: readonly string[] = Array.from(
  new Set(RAPTI_SAGAR_12512_SEGMENT_SPECS.map((s) => s.corridorId))
);

const RAPTI_SAGAR_12511_SEGMENT_SPECS: readonly CorridorChainSegmentSpec[] = [
  ...RAPTI_SAGAR_12512_SEGMENT_SPECS,
]
  .reverse()
  .map((s) => ({
    corridorId: s.corridorId,
    fromCode: s.toCode,
    toCode: s.fromCode,
  }));

/**
 * Data-driven registry of multi-corridor flagship routes needing curated slice paths,
 * connector extensions, or explicit stub-end reversing terminus overrides.
 */
export const STITCH_TRAIN_PROFILES: readonly CorridorStitchProfile[] = [
  {
    trainNumbers: ['12512'],
    baseCorridorId: 'TVC-MAS',
    corridorName: 'Thiruvananthapuram North – Gorakhpur Rapti Sagar Corridor',
    zones: ['SR', 'SCR', 'CR', 'WCR', 'NCR', 'NER'],
    segmentSpecs: RAPTI_SAGAR_12512_SEGMENT_SPECS,
    terminusEndByCode: { MAS: 'START' },
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12511'],
    baseCorridorId: 'LKO-HJP',
    corridorName: 'Gorakhpur – Thiruvananthapuram North Rapti Sagar Corridor',
    zones: ['NER', 'NCR', 'WCR', 'CR', 'SCR', 'SR'],
    segmentSpecs: RAPTI_SAGAR_12511_SEGMENT_SPECS,
    terminusEndByCode: { MAS: 'END' },
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12759', '12760'],
    baseCorridorId: 'HYB-MAS',
    corridorName: 'Tambaram – Chennai Beach – Gudur – Hyderabad Corridor',
    zones: ['SR', 'SCR'],
    segmentSpecs: [
      { corridorId: 'TBM-SPE', fromCode: 'TBM', toCode: 'SPE' },
      { corridorId: 'HYB-MAS', fromCode: 'SPE', toCode: 'HYB' },
    ],
    optionalSplices: [
      { corridorId: 'GDR-OGL', stationCode: 'KVZ', betweenCodes: ['NLR', 'OGL'] },
    ],
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12515'],
    baseCorridorId: 'TVC-MAS',
    corridorName: 'Thiruvananthapuram – Chennai – Howrah – Guwahati Express Corridor',
    zones: ['SR', 'SCR', 'ECoR', 'SER', 'ER', 'NFR'],
    segmentSpecs: [
      { corridorId: 'TVC-MAS', fromCode: 'TVC', toCode: 'MAS' },
      { corridorId: 'HWH-MAS', fromCode: 'MAS', toCode: 'HWH' },
      { corridorId: 'HWH-GHY', fromCode: 'HWH', toCode: 'GHY' },
    ],
    terminusEndByCode: { MAS: 'START' },
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12516'],
    baseCorridorId: 'HWH-GHY',
    corridorName: 'Guwahati – Howrah – Chennai – Thiruvananthapuram Express Corridor',
    zones: ['NFR', 'ER', 'SER', 'ECoR', 'SCR', 'SR'],
    segmentSpecs: [
      { corridorId: 'HWH-GHY', fromCode: 'GHY', toCode: 'HWH' },
      { corridorId: 'HWH-MAS', fromCode: 'HWH', toCode: 'MAS' },
      { corridorId: 'TVC-MAS', fromCode: 'MAS', toCode: 'TVC' },
    ],
    terminusEndByCode: { MAS: 'END' },
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12625'],
    baseCorridorId: 'TVC-MAS',
    corridorName: 'Thiruvananthapuram – Renigunta – Vijayawada – New Delhi Kerala Corridor',
    zones: ['SR', 'SCR', 'CR', 'WCR', 'NCR', 'NR'],
    segmentSpecs: [
      { corridorId: 'TVC-MAS', fromCode: 'TVC', toCode: 'KPD' },
      { corridorId: 'RU-TPTY-KPD', fromCode: 'KPD', toCode: 'RU' },
      { corridorId: 'GDR-RU', fromCode: 'RU', toCode: 'GDR' },
      { corridorId: 'MAS-NDLS', fromCode: 'GDR', toCode: 'NDLS' },
    ],
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12626'],
    baseCorridorId: 'MAS-NDLS',
    corridorName: 'New Delhi – Vijayawada – Renigunta – Thiruvananthapuram Kerala Corridor',
    zones: ['NR', 'NCR', 'WCR', 'CR', 'SCR', 'SR'],
    segmentSpecs: [
      { corridorId: 'MAS-NDLS', fromCode: 'NDLS', toCode: 'GDR' },
      { corridorId: 'GDR-RU', fromCode: 'GDR', toCode: 'RU' },
      { corridorId: 'RU-TPTY-KPD', fromCode: 'RU', toCode: 'KPD' },
      { corridorId: 'TVC-MAS', fromCode: 'KPD', toCode: 'TVC' },
    ],
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12507'],
    baseCorridorId: 'TVC-MAS',
    corridorName: 'Ernakulam – Chennai Central – Howrah – Silchar Aronai Corridor',
    zones: ['SR', 'SCR', 'ECoR', 'SER', 'ER', 'NFR'],
    segmentSpecs: [
      { corridorId: 'TCR-AWY-ERS', fromCode: 'ERS', toCode: 'TCR' },
      { corridorId: 'TVC-MAS', fromCode: 'TCR', toCode: 'MAS' },
      { corridorId: 'HWH-MAS', fromCode: 'MAS', toCode: 'HWH' },
      { corridorId: 'HWH-GHY', fromCode: 'HWH', toCode: 'GHY' },
    ],
    terminusEndByCode: { MAS: 'START' },
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12508'],
    baseCorridorId: 'HWH-GHY',
    corridorName: 'Silchar – Guwahati – Howrah – Chennai Central – Ernakulam Aronai Corridor',
    zones: ['NFR', 'ER', 'SER', 'ECoR', 'SCR', 'SR'],
    segmentSpecs: [
      { corridorId: 'HWH-GHY', fromCode: 'GHY', toCode: 'HWH' },
      { corridorId: 'HWH-MAS', fromCode: 'HWH', toCode: 'MAS' },
      { corridorId: 'TVC-MAS', fromCode: 'MAS', toCode: 'TCR' },
      { corridorId: 'TCR-AWY-ERS', fromCode: 'TCR', toCode: 'ERS' },
    ],
    terminusEndByCode: { MAS: 'END' },
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12509'],
    baseCorridorId: 'SBC-MAS',
    corridorName: 'SMVT Bengaluru – Chennai Central – Howrah – Guwahati Kaziranga Corridor',
    zones: ['SWR', 'SR', 'SCR', 'ECoR', 'SER', 'ER', 'NFR'],
    segmentSpecs: [
      { corridorId: 'SBC-MAS', fromCode: 'SBC', toCode: 'MAS' },
      { corridorId: 'HWH-MAS', fromCode: 'MAS', toCode: 'HWH' },
      { corridorId: 'HWH-GHY', fromCode: 'HWH', toCode: 'GHY' },
    ],
    terminusEndByCode: { MAS: 'START' },
    maxSpeedKmph: 110,
  },
  {
    trainNumbers: ['12510'],
    baseCorridorId: 'HWH-GHY',
    corridorName: 'Guwahati – Howrah – Chennai Central – Bengaluru Kaziranga Corridor',
    zones: ['NFR', 'ER', 'SER', 'ECoR', 'SCR', 'SR', 'SWR'],
    segmentSpecs: [
      { corridorId: 'HWH-GHY', fromCode: 'GHY', toCode: 'HWH' },
      { corridorId: 'HWH-MAS', fromCode: 'HWH', toCode: 'MAS' },
      { corridorId: 'SBC-MAS', fromCode: 'MAS', toCode: 'SBC' },
    ],
    terminusEndByCode: { MAS: 'END' },
    maxSpeedKmph: 110,
  },
];

const STITCH_PROFILE_BY_TRAIN = new Map<string, CorridorStitchProfile>();
for (const profile of STITCH_TRAIN_PROFILES) {
  for (const num of profile.trainNumbers) {
    STITCH_PROFILE_BY_TRAIN.set(normalizeTrainNumber(num), profile);
  }
}

function findNearestWaypointIndexForStation(
  waypoints: readonly Waypoint[],
  station: Pick<Station, 'lat' | 'lng'>
): number {
  if (waypoints.length === 0 || station.lat === undefined || station.lng === undefined) {
    return 0;
  }
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < waypoints.length; i++) {
    const wp = waypoints[i]!;
    const dist = Math.hypot(wp.lat - station.lat, wp.lng - station.lng);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Stitches an ordered sequence of corridor slices at runtime into a single continuous
 * 3D `CorridorDataset` (deduplicating seam waypoints and shifting cumulative station km),
 * returning `null` if any required segment dataset is not yet loaded.
 */
export function stitchOrderedCorridorChain(params: {
  corridorId: string;
  corridorName: string;
  zones: string[];
  segmentSpecs: readonly CorridorChainSegmentSpec[];
  datasetsById: Readonly<Record<string, CorridorDataset>>;
  baseDataset?: CorridorDataset;
  injectTrain?: Train;
  terminusEndByCode?: Readonly<Record<string, TerminusEnd>>;
  stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null;
  liveStops?: readonly LiveNormalizedStop[];
}): CorridorDataset | null {
  const {
    corridorId,
    corridorName,
    zones,
    segmentSpecs,
    datasetsById,
    baseDataset,
    injectTrain,
    terminusEndByCode,
    stationIndex,
    liveStops,
  } = params;

  for (const spec of segmentSpecs) {
    if (spec.isDirectBridge) continue;
    if (!datasetsById[spec.corridorId]) {
      return null;
    }
  }

  // Build station metadata & coordinate lookup across all loaded datasets, stationIndex, live stops, and major terminal fallbacks
  const stationMetaByCode = new Map<
    string,
    { lat: number; lng: number; name?: string; platforms?: number; isJunction?: boolean }
  >();
  for (const [code, fb] of Object.entries(FALLBACK_BRIDGE_STATION_COORDS)) {
    stationMetaByCode.set(code, { ...fb });
  }
  if (stationIndex) {
    for (const [rawCode, entry] of Object.entries(stationIndex)) {
      const code = (entry.code || rawCode).trim().toUpperCase();
      if (
        code &&
        typeof entry.lat === 'number' &&
        Number.isFinite(entry.lat) &&
        typeof entry.lng === 'number' &&
        Number.isFinite(entry.lng)
      ) {
        const prev = stationMetaByCode.get(code);
        stationMetaByCode.set(code, {
          ...prev,
          lat: entry.lat,
          lng: entry.lng,
          ...(entry.name ? { name: entry.name } : {}),
        });
      }
    }
  }
  for (const ls of liveStops ?? []) {
    const code = ls.stationCode.trim().toUpperCase();
    if (
      code &&
      typeof ls.lat === 'number' &&
      Number.isFinite(ls.lat) &&
      typeof ls.lng === 'number' &&
      Number.isFinite(ls.lng)
    ) {
      const prev = stationMetaByCode.get(code);
      stationMetaByCode.set(code, {
        ...prev,
        lat: ls.lat,
        lng: ls.lng,
        ...(ls.stationName ? { name: ls.stationName } : {}),
      });
    }
  }
  for (const ds of Object.values(datasetsById)) {
    for (const st of ds.stations) {
      const code = st.code.trim().toUpperCase();
      if (
        code &&
        typeof st.lat === 'number' &&
        Number.isFinite(st.lat) &&
        typeof st.lng === 'number' &&
        Number.isFinite(st.lng)
      ) {
        stationMetaByCode.set(code, {
          lat: st.lat,
          lng: st.lng,
          name: st.name,
          platforms: st.platforms,
          isJunction: st.isJunction,
        });
      }
    }
  }

  const resolveBridgeStationMeta = (code: string) => {
    const upper = code.trim().toUpperCase();
    const direct = stationMetaByCode.get(upper);
    if (direct) return direct;
    const aliases = CORRIDOR_TERMINAL_STATION_ALIASES[upper];
    if (aliases) {
      for (const alias of aliases) {
        const hit = stationMetaByCode.get(alias);
        if (hit) return hit;
      }
    }
    return null;
  };

  const combinedWaypoints: Waypoint[] = [];
  const rawStations: Station[] = [];
  const seenStationCodes = new Set<string>();
  let cumulativeKm = 0;

  const stopMatchesCode = (stopCode: string, targetCode: string): boolean => {
    const sc = stopCode.trim().toUpperCase();
    const tc = targetCode.trim().toUpperCase();
    if (!sc || !tc) return false;
    if (sc === tc) return true;
    return (
      CORRIDOR_TERMINAL_STATION_ALIASES[sc]?.includes(tc) === true ||
      CORRIDOR_TERMINAL_STATION_ALIASES[tc]?.includes(sc) === true
    );
  };

  for (let specIdx = 0; specIdx < segmentSpecs.length; specIdx++) {
    const spec = segmentSpecs[specIdx]!;
    const fromCode = spec.fromCode.trim().toUpperCase();
    const toCode = spec.toCode.trim().toUpperCase();

    if (spec.isDirectBridge) {
      if (seenStationCodes.has(toCode)) {
        return null;
      }
      const fromMeta = resolveBridgeStationMeta(fromCode);
      const toMeta = resolveBridgeStationMeta(toCode);
      if (!fromMeta || !toMeta) {
        return null;
      }

      // Discover intermediate stops of injectTrain that sit cleanly along this DIRECT bridge leg
      // (e.g., MKP between STA and PRYJ, or MKP/ALD/PBH between STA and SLN) so the bridge
      // follows real railway geography and registers clickable 3D stations instead of skipping them.
      const bridgeNodeCodes: string[] = [fromCode];
      const bridgeHopDistances: (number | null)[] = [];
      if (injectTrain && injectTrain.stops.length >= 3) {
        const fromStopIdx = injectTrain.stops.findIndex((s) =>
          stopMatchesCode(s.stationCode, fromCode)
        );
        const toStopIdx = injectTrain.stops.findIndex(
          (s, idx) => idx > fromStopIdx && stopMatchesCode(s.stationCode, toCode)
        );
        if (fromStopIdx >= 0 && toStopIdx > fromStopIdx + 1) {
          const toStopKm = injectTrain.stops[toStopIdx]!.distanceKm;
          let prevAcceptedKm = injectTrain.stops[fromStopIdx]!.distanceKm;
          const acceptedMids: Array<{ code: string; km: number }> = [];
          for (let k = fromStopIdx + 1; k < toStopIdx; k++) {
            const st = injectTrain.stops[k]!;
            const midCode = st.stationCode.trim().toUpperCase();
            if (!midCode || seenStationCodes.has(midCode) || bridgeNodeCodes.includes(midCode)) {
              continue;
            }
            if (stopMatchesCode(midCode, fromCode) || stopMatchesCode(midCode, toCode)) {
              continue;
            }
            const midMeta = resolveBridgeStationMeta(midCode);
            if (!midMeta) continue;
            const gapLeft = st.distanceKm - prevAcceptedKm;
            const gapRight = toStopKm - st.distanceKm;
            if (gapLeft >= 18 && gapRight >= 18) {
              acceptedMids.push({ code: midCode, km: st.distanceKm });
              prevAcceptedKm = st.distanceKm;
            }
          }
          let prevKm = injectTrain.stops[fromStopIdx]!.distanceKm;
          for (const mid of acceptedMids) {
            bridgeNodeCodes.push(mid.code);
            bridgeHopDistances.push(Math.max(18, Math.round((mid.km - prevKm) * 10) / 10));
            prevKm = mid.km;
          }
          bridgeNodeCodes.push(toCode);
          bridgeHopDistances.push(
            toStopKm > prevKm ? Math.round((toStopKm - prevKm) * 10) / 10 : null
          );
        } else {
          bridgeNodeCodes.push(toCode);
          bridgeHopDistances.push(spec.bridgeDistanceKm ?? null);
        }
      } else {
        bridgeNodeCodes.push(toCode);
        bridgeHopDistances.push(spec.bridgeDistanceKm ?? null);
      }

      if (!seenStationCodes.has(fromCode)) {
        const projectedFrom = projectLatLngToWorld(fromMeta.lat, fromMeta.lng, 0);
        const fromWp: Waypoint = {
          lat: fromMeta.lat,
          lng: fromMeta.lng,
          worldX: projectedFrom.worldX,
          worldY: Math.max(0.08, projectedFrom.worldY),
          worldZ: projectedFrom.worldZ,
        };
        if (combinedWaypoints.length === 0) {
          combinedWaypoints.push(fromWp);
        }
        seenStationCodes.add(fromCode);
        rawStations.push({
          code: fromCode,
          name: resolveStationDisplayName(
            fromCode,
            fromMeta.name ?? STATION_BY_CODE.get(fromCode)?.name,
            stationIndex
          ),
          distanceKm: Math.round(cumulativeKm * 10) / 10,
          isJunction: fromMeta.isJunction ?? STATION_BY_CODE.get(fromCode)?.isJunction ?? false,
          platforms: fromMeta.platforms ?? 4,
          lat: fromMeta.lat,
          lng: fromMeta.lng,
        });
      }

      // Peek outgoing tangent of the next real corridor segment (if any) for smooth leading-bridge entry
      let nextRealTangent: { x: number; z: number } | null = null;
      const nextSpec = segmentSpecs[specIdx + 1];
      if (nextSpec && !nextSpec.isDirectBridge && datasetsById[nextSpec.corridorId]) {
        const nextDs = datasetsById[nextSpec.corridorId]!;
        const nFrom = nextDs.stations.find(
          (s) => s.code.trim().toUpperCase() === nextSpec.fromCode.trim().toUpperCase()
        );
        const nTo = nextDs.stations.find(
          (s) => s.code.trim().toUpperCase() === nextSpec.toCode.trim().toUpperCase()
        );
        if (nFrom && nTo && nextDs.corridor.waypoints.length >= 2) {
          const fIdx = findNearestWaypointIndexForStation(nextDs.corridor.waypoints, nFrom);
          const tIdx = findNearestWaypointIndexForStation(nextDs.corridor.waypoints, nTo);
          const stepSign = tIdx >= fIdx ? 1 : -1;
          const aWp = nextDs.corridor.waypoints[fIdx];
          const bWp = nextDs.corridor.waypoints[fIdx + stepSign];
          if (aWp && bWp) {
            const dx = bWp.worldX - aWp.worldX;
            const dz = bWp.worldZ - aWp.worldZ;
            const len = Math.hypot(dx, dz);
            if (len > 1e-4) {
              nextRealTangent = { x: dx / len, z: dz / len };
            }
          }
        }
      }

      const totalHops = bridgeNodeCodes.length - 1;
      for (let hopIdx = 0; hopIdx < totalHops; hopIdx++) {
        const hopFromCode = bridgeNodeCodes[hopIdx]!;
        const hopToCode = bridgeNodeCodes[hopIdx + 1]!;
        const hopFromMeta = resolveBridgeStationMeta(hopFromCode);
        const hopToMeta = resolveBridgeStationMeta(hopToCode);
        if (!hopFromMeta || !hopToMeta) return null;

        let startWp = combinedWaypoints[combinedWaypoints.length - 1];
        if (!startWp) {
          const projectedFrom = projectLatLngToWorld(hopFromMeta.lat, hopFromMeta.lng, 0);
          startWp = {
            lat: hopFromMeta.lat,
            lng: hopFromMeta.lng,
            worldX: projectedFrom.worldX,
            worldY: Math.max(0.08, projectedFrom.worldY),
            worldZ: projectedFrom.worldZ,
          };
          combinedWaypoints.push(startWp);
        }

        const isLeadingFreeOrigin =
          specIdx === 0 && hopIdx === 0 && rawStations.length === 1 && Boolean(nextSpec);
        const isTrailingFreeTerminus =
          specIdx === segmentSpecs.length - 1 && hopIdx === totalHops - 1;
        const isMidBridgeStop = hopIdx < totalHops - 1;

        const fromStationEntry = rawStations[rawStations.length - 1];
        const fromPlatforms = fromStationEntry?.platforms ?? hopFromMeta.platforms ?? 4;
        const toPlatforms = isMidBridgeStop
          ? Math.min(2, hopToMeta.platforms ?? 2)
          : (hopToMeta.platforms ?? 4);

        const geoKm = haversineDistanceKm(
          { lat: startWp.lat, lng: startWp.lng },
          { lat: hopToMeta.lat, lng: hopToMeta.lng }
        );
        const rawHopKm = bridgeHopDistances[hopIdx];
        const baseHopKm = Math.max(
          2,
          rawHopKm !== null && rawHopKm !== undefined && Number.isFinite(rawHopKm) && rawHopKm >= 1
            ? Math.round(rawHopKm * 10) / 10
            : Math.round(Math.max(2, geoKm * 1.15) * 10) / 10
        );
        const minSafeKm = computeRequiredBridgeSpacingKm(
          fromPlatforms,
          toPlatforms,
          rawStations.length === 1,
          isTrailingFreeTerminus
        );
        let segLengthKm = Math.max(baseHopKm, minSafeKm);

        const projectedTo = projectLatLngToWorld(hopToMeta.lat, hopToMeta.lng, 0);
        let endX = projectedTo.worldX;
        const endY = Math.max(0.08, projectedTo.worldY);
        let endZ = projectedTo.worldZ;

        const prevWp =
          combinedWaypoints.length >= 2
            ? combinedWaypoints[combinedWaypoints.length - 2]!
            : null;
        let inDirX = 1;
        let inDirZ = 0;
        let hasInDir = false;
        if (prevWp) {
          const idx = startWp.worldX - prevWp.worldX;
          const idz = startWp.worldZ - prevWp.worldZ;
          const ilen = Math.hypot(idx, idz);
          if (ilen > 1e-4) {
            inDirX = idx / ilen;
            inDirZ = idz / ilen;
            hasInDir = true;
          }
        }

        let rawWorldSep = Math.hypot(endX - startWp.worldX, endZ - startWp.worldZ);
        let geoDirX = rawWorldSep > 1e-4 ? (endX - startWp.worldX) / rawWorldSep : inDirX;
        let geoDirZ = rawWorldSep > 1e-4 ? (endZ - startWp.worldZ) / rawWorldSep : inDirZ;

        const turnDot = hasInDir
          ? Math.max(-1, Math.min(1, inDirX * geoDirX + inDirZ * geoDirZ))
          : 1;
        const rawTurnRad = Math.acos(turnDot);

        // When a trailing free terminal bridge (e.g. PCOI -> BSB -> BNRS or DDU -> BSB -> BNRS)
        // turns sharply (> 8°), route a 3-zone straight -> wide circular arc -> straight alignment:
        // - Zone 1 keeps `fromCode`'s entire platform yard & exit throat dead straight along `inDir`
        // - Zone 2 sweeps ONLY the open 2-track mainline around a wide constant-radius curve (R >= 28 wu)
        // - Zone 3 keeps `toCode`'s entire entry throat & terminal concourse dead straight along `endDir`
        // eliminating pinched V-bends and overlapping inner-track sleepers completely.
        if (isTrailingFreeTerminus && hasInDir && rawTurnRad > 0.14) {
          const fromGeom = computeStationApronAndThroatKm(fromPlatforms, rawStations.length === 1);
          const toGeom = computeStationApronAndThroatKm(toPlatforms, true);
          const maxYardHalfW = Math.max(
            computeStationYardHalfWidthWu(fromPlatforms),
            computeStationYardHalfWidthWu(toPlatforms)
          );

          const cross = inDirX * geoDirZ - inDirZ * geoDirX;
          const turnSign = cross >= 0 ? 1 : -1;
          const turnRad = Math.min(rawTurnRad, (135 * Math.PI) / 180);

          const straightStartWu = Math.max(
            18,
            (fromGeom.apronKm + fromGeom.throatKm * 1.15) / KM_PER_WORLD_UNIT
          );
          const straightEndWu = Math.max(
            20,
            (toGeom.apronKm + toGeom.throatKm * 1.15) / KM_PER_WORLD_UNIT
          );
          const curveRadiusWu = Math.max(28, maxYardHalfW * 9 + turnRad * 8);
          const arcLenWu = curveRadiusWu * turnRad;
          const totalCurveWu = straightStartWu + arcLenWu + straightEndWu;

          segLengthKm = Math.max(
            segLengthKm,
            Math.ceil(totalCurveWu * KM_PER_WORLD_UNIT * 10) / 10
          );

          const phi0 = Math.atan2(inDirZ, inDirX);
          const arcStartX = startWp.worldX + inDirX * straightStartWu;
          const arcStartZ = startWp.worldZ + inDirZ * straightStartWu;
          const centerX = arcStartX + curveRadiusWu * (-turnSign * inDirZ);
          const centerZ = arcStartZ + curveRadiusWu * (turnSign * inDirX);

          const n1 = Math.max(3, Math.ceil(straightStartWu / 10));
          for (let k = 1; k <= n1; k++) {
            const distS = (k / n1) * straightStartWu;
            const wx = Number((startWp.worldX + inDirX * distS).toFixed(2));
            const wz = Number((startWp.worldZ + inDirZ * distS).toFixed(2));
            const frac = distS / totalCurveWu;
            const wy = Math.max(0.04, startWp.worldY + (endY - startWp.worldY) * frac);
            const geoPos = unprojectWorldToLatLng(wx, wz);
            combinedWaypoints.push({
              lat: geoPos.lat,
              lng: geoPos.lng,
              worldX: wx,
              worldY: wy,
              worldZ: wz,
            });
          }

          const n2 = Math.max(10, Math.ceil(((turnRad * 180) / Math.PI) / 5.5));
          for (let k = 1; k <= n2; k++) {
            const alpha = (k / n2) * turnRad;
            const phi = phi0 + turnSign * alpha;
            const wx = Number((centerX + curveRadiusWu * (turnSign * Math.sin(phi))).toFixed(2));
            const wz = Number((centerZ + curveRadiusWu * (-turnSign * Math.cos(phi))).toFixed(2));
            const frac = (straightStartWu + curveRadiusWu * alpha) / totalCurveWu;
            const wy = Math.max(0.04, startWp.worldY + (endY - startWp.worldY) * frac);
            const geoPos = unprojectWorldToLatLng(wx, wz);
            combinedWaypoints.push({
              lat: geoPos.lat,
              lng: geoPos.lng,
              worldX: wx,
              worldY: wy,
              worldZ: wz,
            });
          }

          const phiEnd = phi0 + turnSign * turnRad;
          const endDirX = Math.cos(phiEnd);
          const endDirZ = Math.sin(phiEnd);
          const arcEndX = centerX + curveRadiusWu * (turnSign * Math.sin(phiEnd));
          const arcEndZ = centerZ + curveRadiusWu * (-turnSign * Math.cos(phiEnd));

          const n3 = Math.max(3, Math.ceil(straightEndWu / 10));
          for (let k = 1; k <= n3; k++) {
            const distE = (k / n3) * straightEndWu;
            const wx = Number((arcEndX + endDirX * distE).toFixed(2));
            const wz = Number((arcEndZ + endDirZ * distE).toFixed(2));
            const frac = (straightStartWu + arcLenWu + distE) / totalCurveWu;
            const wy = Math.max(0.04, startWp.worldY + (endY - startWp.worldY) * frac);
            const geoPos = unprojectWorldToLatLng(wx, wz);
            combinedWaypoints.push({
              lat: geoPos.lat,
              lng: geoPos.lng,
              worldX: wx,
              worldY: wy,
              worldZ: wz,
            });
          }

          endX = Number((arcEndX + endDirX * straightEndWu).toFixed(2));
          endZ = Number((arcEndZ + endDirZ * straightEndWu).toFixed(2));
          const endGeoFinal = unprojectWorldToLatLng(endX, endZ);

          cumulativeKm = Math.round((cumulativeKm + segLengthKm) * 10) / 10;
          seenStationCodes.add(hopToCode);
          rawStations.push({
            code: hopToCode,
            name: resolveStationDisplayName(
              hopToCode,
              hopToMeta.name ?? STATION_BY_CODE.get(hopToCode)?.name,
              stationIndex
            ),
            distanceKm: cumulativeKm,
            isJunction: hopToMeta.isJunction ?? STATION_BY_CODE.get(hopToCode)?.isJunction ?? false,
            platforms: toPlatforms,
            lat: endGeoFinal.lat,
            lng: endGeoFinal.lng,
          });
          continue;
        }

        // Preserve realistic world-space length (~3.45 wu/km) on short terminal bridges
        // so wide multi-platform terminal fans never wrap around corners or collapse into short strips.
        const minWorldSep = segLengthKm * 3.45;
        if (isTrailingFreeTerminus && rawWorldSep < minWorldSep) {
          endX = Number((startWp.worldX + geoDirX * minWorldSep).toFixed(2));
          endZ = Number((startWp.worldZ + geoDirZ * minWorldSep).toFixed(2));
          rawWorldSep = minWorldSep;
        } else if (isLeadingFreeOrigin && rawWorldSep < minWorldSep && combinedWaypoints.length === 1) {
          const shiftedStartX = Number((endX - geoDirX * minWorldSep).toFixed(2));
          const shiftedStartZ = Number((endZ - geoDirZ * minWorldSep).toFixed(2));
          const shiftedGeo = unprojectWorldToLatLng(shiftedStartX, shiftedStartZ);
          startWp = {
            ...startWp,
            lat: shiftedGeo.lat,
            lng: shiftedGeo.lng,
            worldX: shiftedStartX,
            worldZ: shiftedStartZ,
          };
          combinedWaypoints[0] = startWp;
          if (rawStations[0]) {
            rawStations[0] = {
              ...rawStations[0],
              lat: shiftedGeo.lat,
              lng: shiftedGeo.lng,
            };
          }
          rawWorldSep = minWorldSep;
        } else if (rawWorldSep < 0.12) {
          endX = Number((startWp.worldX + geoDirX * 0.45).toFixed(2));
          endZ = Number((startWp.worldZ + geoDirZ * 0.45).toFixed(2));
          rawWorldSep = 0.45;
        }

        // Compute C1-continuous cubic Hermite tangents so multi-PF junctions (BSB, TNA, PER)
        // exit/enter straight along their corridor tangent before gently curving into the terminal.
        const useHermiteStart = hasInDir && rawWorldSep >= 8;
        const t0X = useHermiteStart ? inDirX : geoDirX;
        const t0Z = useHermiteStart ? inDirZ : geoDirZ;
        const useHermiteEnd =
          !isTrailingFreeTerminus &&
          hopIdx === totalHops - 1 &&
          nextRealTangent !== null &&
          nextRealTangent.x * geoDirX + nextRealTangent.z * geoDirZ > -0.35;
        const t1X = useHermiteEnd && nextRealTangent ? nextRealTangent.x : geoDirX;
        const t1Z = useHermiteEnd && nextRealTangent ? nextRealTangent.z : geoDirZ;

        const handleScale =
          turnDot < 0.2
            ? Math.min(rawWorldSep * 0.6, Math.max(rawWorldSep * 0.45, 24))
            : rawWorldSep * 0.42;
        const m0X = t0X * handleScale;
        const m0Z = t0Z * handleScale;
        const m1X = t1X * handleScale;
        const m1Z = t1Z * handleScale;

        const steps = Math.max(
          8,
          Math.min(32, Math.ceil(Math.max(segLengthKm / 9, rawWorldSep / 4.5)))
        );
        for (let step = 1; step <= steps; step++) {
          const t = step / steps;
          const t2 = t * t;
          const t3 = t2 * t;
          const h00 = 2 * t3 - 3 * t2 + 1;
          const h10 = t3 - 2 * t2 + t;
          const h01 = -2 * t3 + 3 * t2;
          const h11 = t3 - t2;

          const wx = Number(
            (h00 * startWp.worldX + h10 * m0X + h01 * endX + h11 * m1X).toFixed(2)
          );
          const wz = Number(
            (h00 * startWp.worldZ + h10 * m0Z + h01 * endZ + h11 * m1Z).toFixed(2)
          );
          const wy = Math.max(0.04, startWp.worldY + (endY - startWp.worldY) * t);
          const geoPos =
            step === steps && !isTrailingFreeTerminus
              ? { lat: hopToMeta.lat, lng: hopToMeta.lng }
              : unprojectWorldToLatLng(wx, wz);

          combinedWaypoints.push({
            lat: geoPos.lat,
            lng: geoPos.lng,
            worldX: wx,
            worldY: wy,
            worldZ: wz,
          });
        }

        const endGeoFinal = isTrailingFreeTerminus
          ? unprojectWorldToLatLng(endX, endZ)
          : { lat: hopToMeta.lat, lng: hopToMeta.lng };

        cumulativeKm = Math.round((cumulativeKm + segLengthKm) * 10) / 10;
        seenStationCodes.add(hopToCode);
        rawStations.push({
          code: hopToCode,
          name: resolveStationDisplayName(
            hopToCode,
            hopToMeta.name ?? STATION_BY_CODE.get(hopToCode)?.name,
            stationIndex
          ),
          distanceKm: cumulativeKm,
          isJunction: hopToMeta.isJunction ?? STATION_BY_CODE.get(hopToCode)?.isJunction ?? false,
          platforms: toPlatforms,
          lat: endGeoFinal.lat,
          lng: endGeoFinal.lng,
        });
      }
      continue;
    }

    const ds = datasetsById[spec.corridorId]!;
    const stFrom = ds.stations.find((s) => s.code.trim().toUpperCase() === fromCode);
    const stTo = ds.stations.find((s) => s.code.trim().toUpperCase() === toCode);
    if (!stFrom || !stTo) {
      return null;
    }

    const forward = stTo.distanceKm >= stFrom.distanceKm;
    const fWpIdx = findNearestWaypointIndexForStation(ds.corridor.waypoints, stFrom);
    const tWpIdx = findNearestWaypointIndexForStation(ds.corridor.waypoints, stTo);
    const sliceWps =
      fWpIdx <= tWpIdx
        ? ds.corridor.waypoints.slice(fWpIdx, tWpIdx + 1)
        : ds.corridor.waypoints.slice(tWpIdx, fWpIdx + 1).reverse();

    sliceWps.forEach((wp, wpPos) => {
      const prev = combinedWaypoints[combinedWaypoints.length - 1];
      const dupThreshold = wpPos === 0 ? 0.008 : 1e-5;
      if (prev && Math.hypot(prev.lat - wp.lat, prev.lng - wp.lng) < dupThreshold) {
        return;
      }
      combinedWaypoints.push({
        ...wp,
        worldY: Math.max(0.04, Number.isFinite(wp.worldY) ? wp.worldY : 0.1),
      });
    });

    const minKm = Math.min(stFrom.distanceKm, stTo.distanceKm) - 0.01;
    const maxKm = Math.max(stFrom.distanceKm, stTo.distanceKm) + 0.01;
    const sliceStations = ds.stations
      .filter((s) => s.distanceKm >= minKm && s.distanceKm <= maxKm)
      .sort((a, b) => (forward ? a.distanceKm - b.distanceKm : b.distanceKm - a.distanceKm));

    for (let slicePos = 0; slicePos < sliceStations.length; slicePos++) {
      const st = sliceStations[slicePos]!;
      const code = st.code.trim().toUpperCase();
      if (seenStationCodes.has(code)) {
        // Only the leading handoff junction (`fromCode`) may already exist from the prior segment.
        // Revisiting any other station indicates a folded U-turn/loop over an already-traversed track.
        if (slicePos === 0 && code === fromCode) {
          continue;
        }
        return null;
      }
      seenStationCodes.add(code);
      const localKm = Math.abs(st.distanceKm - stFrom.distanceKm);
      const stitchedKm = Math.round((cumulativeKm + localKm) * 10) / 10;
      rawStations.push({
        ...st,
        distanceKm: stitchedKm,
      });
    }

    const segLengthKm = Math.abs(stTo.distanceKm - stFrom.distanceKm);
    cumulativeKm = Math.round((cumulativeKm + segLengthKm) * 10) / 10;
  }

  // Infer mid-corridor stub termini from the corridor backbone before splicing wayside stops
  // so throat-neighbor checks (e.g. MAS -> GDR/ENR) remain deterministic.
  const inferredTermini = inferMidCorridorTerminusEnds(
    rawStations.map((s) => s.code.trim().toUpperCase())
  );
  // Explicit terminusEndByCode overrides always take precedence over neighbor-inferred flags
  const effectiveTerminusByCode: Record<string, TerminusEnd> = {
    ...inferredTermini,
    ...(terminusEndByCode ?? {}),
  };

  // Register well-spaced intermediate stops of injectTrain that sit along real stitched
  // corridor legs (e.g. BAU Burhanpur between BSL and KNW on pune-ndls) as lightweight
  // 2-PF wayside stations so clicking them focuses directly on the 3D track without false
  // "outside the 3D yard map" banners or crowding neighboring multi-PF throats.
  if (injectTrain && injectTrain.stops.length >= 3 && rawStations.length >= 2) {
    const backboneByCode = new Map<string, Station>();
    for (const st of rawStations) {
      backboneByCode.set(st.code.trim().toUpperCase(), st);
    }
    const lookupBackbone = (code: string): Station | undefined => {
      const resolved = resolveCorridorAnchorCode(code, (c) => backboneByCode.has(c));
      return resolved ? backboneByCode.get(resolved) : undefined;
    };

    const midTerminusZones: Array<{ km: number; end: TerminusEnd }> = [];
    for (const st of rawStations) {
      const tEnd = effectiveTerminusByCode[st.code.trim().toUpperCase()];
      if (tEnd) {
        midTerminusZones.push({ km: st.distanceKm, end: tEnd });
      }
    }

    const stopAnchors: Array<{ stopIdx: number; station: Station }> = [];
    for (let i = 0; i < injectTrain.stops.length; i++) {
      const hit = lookupBackbone(injectTrain.stops[i]!.stationCode);
      if (hit) {
        stopAnchors.push({ stopIdx: i, station: hit });
      }
    }

    if (stopAnchors.length >= 2) {
      const spliced: Station[] = [];
      const minWaysideClearanceKm = 16;
      const minMajorStopClearanceKm = 6;
      const minDeadEndGapClearanceKm = 28;
      const isClearOfAll = (candidateKm: number, clearanceKm: number): boolean => {
        for (const tz of midTerminusZones) {
          // Guard the clipped dead-end side of mid-corridor stub termini (e.g. MAS on 12512)
          // while allowing normal throat-side / corridor-endpoint stops (e.g. DR 9.1 km from CSMT).
          const inDeadEndZone =
            tz.end === 'START'
              ? candidateKm < tz.km && tz.km - candidateKm < minDeadEndGapClearanceKm
              : candidateKm > tz.km && candidateKm - tz.km < minDeadEndGapClearanceKm;
          if (inDeadEndZone || Math.abs(candidateKm - tz.km) < clearanceKm) return false;
        }
        for (const existing of rawStations) {
          if (Math.abs(candidateKm - existing.distanceKm) < clearanceKm) return false;
        }
        for (const added of spliced) {
          if (Math.abs(candidateKm - added.distanceKm) < clearanceKm) return false;
        }
        return true;
      };

      for (let a = 0; a < stopAnchors.length - 1; a++) {
        const left = stopAnchors[a]!;
        const right = stopAnchors[a + 1]!;
        if (right.stopIdx <= left.stopIdx + 1) continue;
        const leftKm = left.station.distanceKm;
        const rightKm = right.station.distanceKm;
        if (Math.abs(rightKm - leftKm) < minMajorStopClearanceKm * 2) continue;

        const leftSrcKm = injectTrain.stops[left.stopIdx]!.distanceKm;
        const rightSrcKm = injectTrain.stops[right.stopIdx]!.distanceKm;
        const srcSpan = rightSrcKm - leftSrcKm;

        for (let sIdx = left.stopIdx + 1; sIdx < right.stopIdx; sIdx++) {
          const midStop = injectTrain.stops[sIdx]!;
          const midCode = midStop.stationCode.trim().toUpperCase();
          if (!midCode || seenStationCodes.has(midCode) || lookupBackbone(midCode)) continue;

          const meta = resolveBridgeStationMeta(midCode);
          const catalogEntry = STATION_BY_CODE.get(midCode);
          const isMajorStop = Boolean(
            meta?.isJunction || catalogEntry?.isJunction || (meta?.platforms ?? 0) >= 4
          );
          const requiredClearanceKm = isMajorStop
            ? minMajorStopClearanceKm
            : minWaysideClearanceKm;

          const rawFrac =
            Math.abs(srcSpan) > 1e-4
              ? (midStop.distanceKm - leftSrcKm) / srcSpan
              : (sIdx - left.stopIdx) / (right.stopIdx - left.stopIdx);
          const clampedFrac = Math.max(0.04, Math.min(0.96, rawFrac));
          let stitchedKm = Math.round((leftKm + clampedFrac * (rightKm - leftKm)) * 10) / 10;

          // Keep spliced wayside stops (e.g. DR Dadar between CSMT 12 PF and TNA 10 PF)
          // outside neighboring multi-platform exit/entry turnout throats so wide terminal fans
          // converge cleanly into the 2-track mainline without pinching or crowding outer sleepers.
          let prevBackbone: Station | null = null;
          let nextBackbone: Station | null = null;
          for (const existing of rawStations) {
            if (existing.distanceKm <= stitchedKm) {
              if (!prevBackbone || existing.distanceKm > prevBackbone.distanceKm) {
                prevBackbone = existing;
              }
            }
            if (existing.distanceKm >= stitchedKm) {
              if (!nextBackbone || existing.distanceKm < nextBackbone.distanceKm) {
                nextBackbone = existing;
              }
            }
          }
          if (
            prevBackbone &&
            nextBackbone &&
            prevBackbone !== nextBackbone &&
            (prevBackbone.platforms > 2 || nextBackbone.platforms > 2)
          ) {
            const waysideHalfKm = 17.0 * 0.5 * KM_PER_WORLD_UNIT;
            const prevIsStart =
              prevBackbone.distanceKm <= 0.5 ||
              effectiveTerminusByCode[prevBackbone.code.trim().toUpperCase()] === 'START';
            const nextIsEnd =
              nextBackbone.distanceKm >= cumulativeKm - 0.5 ||
              effectiveTerminusByCode[nextBackbone.code.trim().toUpperCase()] === 'END';
            const prevGeom = computeStationApronAndThroatKm(prevBackbone.platforms, prevIsStart);
            const nextGeom = computeStationApronAndThroatKm(nextBackbone.platforms, nextIsEnd);

            const throatSafeMinKm =
              prevBackbone.distanceKm + prevGeom.apronKm + prevGeom.throatKm + 0.35 + waysideHalfKm;
            const throatSafeMaxKm =
              nextBackbone.distanceKm - nextGeom.apronKm - nextGeom.throatKm - 0.35 - waysideHalfKm;

            if (throatSafeMinKm <= throatSafeMaxKm) {
              stitchedKm =
                Math.round(
                  Math.max(throatSafeMinKm, Math.min(throatSafeMaxKm, stitchedKm)) * 10
                ) / 10;
            } else {
              const apronMinKm = prevBackbone.distanceKm + prevGeom.apronKm + 0.5 + waysideHalfKm;
              const apronMaxKm = nextBackbone.distanceKm - nextGeom.apronKm - 0.5 - waysideHalfKm;
              if (apronMinKm < apronMaxKm) {
                const totalThroat = prevGeom.throatKm + nextGeom.throatKm;
                const share = totalThroat > 0 ? prevGeom.throatKm / totalThroat : 0.5;
                const balancedKm = apronMinKm + (apronMaxKm - apronMinKm) * share;
                if (stitchedKm < throatSafeMinKm || stitchedKm > throatSafeMaxKm) {
                  stitchedKm = Math.round(balancedKm * 10) / 10;
                }
              }
            }
          }

          if (!isClearOfAll(stitchedKm, requiredClearanceKm)) continue;

          const fallbackLat =
            left.station.lat !== undefined && right.station.lat !== undefined
              ? Number((left.station.lat + clampedFrac * (right.station.lat - left.station.lat)).toFixed(5))
              : undefined;
          const fallbackLng =
            left.station.lng !== undefined && right.station.lng !== undefined
              ? Number((left.station.lng + clampedFrac * (right.station.lng - left.station.lng)).toFixed(5))
              : undefined;

          seenStationCodes.add(midCode);
          spliced.push({
            code: midCode,
            name: resolveStationDisplayName(
              midCode,
              meta?.name ?? catalogEntry?.name,
              stationIndex
            ),
            distanceKm: stitchedKm,
            isJunction: meta?.isJunction ?? catalogEntry?.isJunction ?? false,
            platforms: 2,
            lat: meta?.lat ?? fallbackLat,
            lng: meta?.lng ?? fallbackLng,
          });
        }
      }

      if (spliced.length > 0) {
        rawStations.push(...spliced);
        rawStations.sort((a, b) => a.distanceKm - b.distanceKm);
      }
    }
  }

  const stations: Station[] = rawStations.map((st) => {
    const code = st.code.trim().toUpperCase();
    const terminusEnd = effectiveTerminusByCode[code];
    return terminusEnd ? { ...st, isTerminus: true, terminusEnd } : st;
  });

  const totalDistanceKm = stations[stations.length - 1]?.distanceKm ?? cumulativeKm;
  const stationByCode = new Map(stations.map((s) => [s.code.trim().toUpperCase(), s]));

  // Insert collinear straight-departure / straight-arrival control waypoints on sparse terminal
  // chords (e.g. CSMT -> TNA's 124 wu single chord before a 43° bend) so wide multi-platform
  // terminal fans merge smoothly onto the 2-track mainline along the terminal heading before
  // entering the downstream curve.
  const paddedWaypoints: Waypoint[] = [...combinedWaypoints];
  const firstSt = stations[0];
  if (firstSt && firstSt.platforms >= 5 && paddedWaypoints.length >= 2) {
    const wp0 = paddedWaypoints[0]!;
    const wp1 = paddedWaypoints[1]!;
    const segLen = Math.hypot(wp1.worldX - wp0.worldX, wp1.worldZ - wp0.worldZ);
    if (segLen > 24) {
      const startGeom = computeStationApronAndThroatKm(firstSt.platforms, true);
      const straightClearWu = (startGeom.apronKm + startGeom.throatKm * 1.15) / KM_PER_WORLD_UNIT;
      const padEndWu = Math.min(segLen * 0.72, Math.max(straightClearWu, segLen * 0.5));
      const padSteps = Math.max(3, Math.min(8, Math.ceil(padEndWu / 14)));
      const inserted: Waypoint[] = [];
      for (let k = 1; k <= padSteps; k++) {
        const frac = (k / padSteps) * (padEndWu / segLen);
        if (frac >= 0.95) break;
        inserted.push({
          lat: Number((wp0.lat + (wp1.lat - wp0.lat) * frac).toFixed(5)),
          lng: Number((wp0.lng + (wp1.lng - wp0.lng) * frac).toFixed(5)),
          worldX: Number((wp0.worldX + (wp1.worldX - wp0.worldX) * frac).toFixed(2)),
          worldY: Math.max(0.04, wp0.worldY + (wp1.worldY - wp0.worldY) * frac),
          worldZ: Number((wp0.worldZ + (wp1.worldZ - wp0.worldZ) * frac).toFixed(2)),
        });
      }
      if (inserted.length > 0) {
        paddedWaypoints.splice(1, 0, ...inserted);
      }
    }
  }
  const lastSt = stations[stations.length - 1];
  if (lastSt && lastSt !== firstSt && lastSt.platforms >= 5 && paddedWaypoints.length >= 2) {
    const wpPrev = paddedWaypoints[paddedWaypoints.length - 2]!;
    const wpLast = paddedWaypoints[paddedWaypoints.length - 1]!;
    const segLen = Math.hypot(wpLast.worldX - wpPrev.worldX, wpLast.worldZ - wpPrev.worldZ);
    if (segLen > 24) {
      const endGeom = computeStationApronAndThroatKm(lastSt.platforms, true);
      const straightClearWu = (endGeom.apronKm + endGeom.throatKm * 1.15) / KM_PER_WORLD_UNIT;
      const padSpanWu = Math.min(segLen * 0.72, Math.max(straightClearWu, segLen * 0.5));
      const padSteps = Math.max(3, Math.min(8, Math.ceil(padSpanWu / 14)));
      const inserted: Waypoint[] = [];
      for (let k = padSteps; k >= 1; k--) {
        const frac = 1 - (k / padSteps) * (padSpanWu / segLen);
        if (frac <= 0.05) continue;
        inserted.push({
          lat: Number((wpPrev.lat + (wpLast.lat - wpPrev.lat) * frac).toFixed(5)),
          lng: Number((wpPrev.lng + (wpLast.lng - wpPrev.lng) * frac).toFixed(5)),
          worldX: Number((wpPrev.worldX + (wpLast.worldX - wpPrev.worldX) * frac).toFixed(2)),
          worldY: Math.max(0.04, wpPrev.worldY + (wpLast.worldY - wpPrev.worldY) * frac),
          worldZ: Number((wpPrev.worldZ + (wpLast.worldZ - wpPrev.worldZ) * frac).toFixed(2)),
        });
      }
      if (inserted.length > 0) {
        paddedWaypoints.splice(paddedWaypoints.length - 1, 0, ...inserted);
      }
    }
  }

  const trains: Train[] = [];
  if (injectTrain) {
    trains.push(alignTrainModelToStitchedCorridor(injectTrain, stations));
  }

  const injectedNorm = injectTrain ? normalizeTrainNumber(injectTrain.trainNumber) : '';
  const baseTrainsToKeep =
    baseDataset && baseDataset.corridor.id === corridorId ? baseDataset.trains : [];
  for (const baseTrain of baseTrainsToKeep) {
    if (injectedNorm && normalizeTrainNumber(baseTrain.trainNumber) === injectedNorm) {
      continue;
    }
    const mappedStops: TrainStop[] = [];
    for (const stop of baseTrain.stops) {
      const st = stationByCode.get(stop.stationCode.trim().toUpperCase());
      if (!st) continue;
      mappedStops.push({
        ...stop,
        distanceKm: st.distanceKm,
      });
    }
    if (mappedStops.length >= 2) {
      const firstKm = mappedStops[0]!.distanceKm;
      const lastKm = mappedStops[mappedStops.length - 1]!.distanceKm;
      trains.push({
        ...baseTrain,
        direction: lastKm >= firstKm ? 'DOWN' : 'UP',
        stops: mappedStops,
      });
    }
  }

  return {
    corridor: {
      id: corridorId,
      name: corridorName,
      zones,
      totalDistanceKm,
      waypoints: paddedWaypoints,
    },
    stations,
    trains,
  };
}

function buildStitchPlanKey(
  baseCorridorId: string,
  segmentSpecs: readonly CorridorChainSegmentSpec[],
  injectTrainNumber: string | null,
  terminusEndByCode: Readonly<Record<string, TerminusEnd>>
): string {
  const segSig = segmentSpecs.map((s) => `${s.corridorId}:${s.fromCode}->${s.toCode}`).join(',');
  const termSig = Object.entries(terminusEndByCode)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(';');
  return `${baseCorridorId}|${injectTrainNumber ?? ''}|${segSig}|${termSig}`;
}

function collectOrderedStationCodesForSpecs(
  segmentSpecs: readonly CorridorChainSegmentSpec[],
  corridorsCatalog: readonly (readonly [string, CompactPanIndiaCorridor])[] = PAN_INDIA_CORRIDORS
): string[] {
  const byId = new Map<string, CompactPanIndiaCorridor>(corridorsCatalog);
  const out: string[] = [];
  const seen = new Set<string>();

  for (const spec of segmentSpecs) {
    if (spec.isDirectBridge) {
      for (const rawCode of [spec.fromCode, spec.toCode]) {
        const code = rawCode.trim().toUpperCase();
        if (code && !seen.has(code)) {
          seen.add(code);
          out.push(code);
        }
      }
      continue;
    }
    const cor = byId.get(spec.corridorId);
    if (!cor) continue;
    const codes = cor[5];
    const fromIdx = codes.findIndex((c) => c.toUpperCase() === spec.fromCode.toUpperCase());
    const toIdx = codes.findIndex((c) => c.toUpperCase() === spec.toCode.toUpperCase());
    if (fromIdx < 0 || toIdx < 0) continue;
    const step = toIdx >= fromIdx ? 1 : -1;
    for (let k = fromIdx; ; k += step) {
      const code = codes[k]!.toUpperCase();
      if (!seen.has(code)) {
        seen.add(code);
        out.push(code);
      }
      if (k === toIdx) break;
    }
  }

  return out;
}

/** Stub-end termini that must never be used as un-halted pass-through hubs in 2-corridor bridges */
const STUB_TERMINUS_BRIDGE_EXCLUSIONS = new Set<string>([
  ...Object.keys(TERMINUS_THROAT_HINTS),
  'HWH',
  'KOAA',
  'BCT',
  'MMCT',
  'LTT',
  'BDTS',
  'TVC',
  'TVCN',
  'RMM',
  'VSG',
  'NZM',
]);

/**
 * Automatically plans an ordered multi-corridor `CorridorStitchPlan` over `PAN_INDIA_CORRIDORS`
 * from a train's stop list (`RealTrainStopTuple[]`, `TrainStop[]`, or station codes), returning `null`
 * if a single corridor already covers the route or no monotonic, revisit-free multi-segment path exists.
 */
export function planCorridorChainForStops(
  stops: readonly (RealTrainStopTuple | TrainStop | string)[],
  options?: {
    readonly baseCorridorId?: string;
    readonly trainNumber?: string | null;
    readonly corridorsOverride?: readonly (readonly [string, CompactPanIndiaCorridor])[];
    /** When true, bridges un-modeled legs between live stops with a direct coordinate polyline segment */
    readonly allowDirectBridge?: boolean;
    /** When true, returns a 1-segment CorridorStitchPlan even when a single corridor covers the stops (used on live takeovers off a stale corridor) */
    readonly allowSingleCorridorPlan?: boolean;
  }
): CorridorStitchPlan | null {
  const catalog = options?.corridorsOverride ?? PAN_INDIA_CORRIDORS;
  const indexedCorridors = catalog.map(([id, cor]) => {
    const upperCodes = cor[5].map((c) => c.trim().toUpperCase());
    const distances = cor[6];
    const idxMap = new Map<string, number>();
    upperCodes.forEach((c, idx) => idxMap.set(c, idx));
    return { id, cor, upperCodes, distances, idxMap, totalKm: cor[4], zones: [...cor[3]] };
  });

  const byStation = new Map<string, typeof indexedCorridors>();
  for (const item of indexedCorridors) {
    for (const c of item.upperCodes) {
      const list = byStation.get(c);
      if (list) list.push(item);
      else byStation.set(c, [item]);
    }
  }

  const collectSlice = (
    cor: (typeof indexedCorridors)[number],
    fromCode: string,
    toCode: string
  ): { codes: string[]; distKm: number } | null => {
    const si = cor.idxMap.get(fromCode);
    const sj = cor.idxMap.get(toCode);
    if (si === undefined || sj === undefined || si === sj) return null;
    const step = sj > si ? 1 : -1;
    const codes: string[] = [];
    for (let k = si; ; k += step) {
      codes.push(cor.upperCodes[k]!);
      if (k === sj) break;
    }
    const distKm = Math.abs((cor.distances[sj] ?? 0) - (cor.distances[si] ?? 0));
    return { codes, distKm };
  };

  const hasStationRevisit = (visited: ReadonlySet<string>, codes: readonly string[]): boolean => {
    // codes[0] is the handoff junction (`fromCode`); every subsequent station must be unvisited.
    for (let m = 1; m < codes.length; m++) {
      if (visited.has(codes[m]!)) return true;
    }
    return false;
  };

  const rawExtractedStops: Array<{ code: string; km: number | null }> = [];
  for (const rawStop of stops) {
    const code = (
      typeof rawStop === 'string'
        ? rawStop
        : Array.isArray(rawStop)
          ? rawStop[0]
          : (rawStop as TrainStop).stationCode
    )
      .trim()
      .toUpperCase();
    const rawKm =
      typeof rawStop === 'string'
        ? null
        : Array.isArray(rawStop)
          ? Number.isFinite(rawStop[3])
            ? rawStop[3]
            : null
          : Number.isFinite((rawStop as TrainStop).distanceKm)
            ? (rawStop as TrainStop).distanceKm
            : null;
    if (!code) continue;
    rawExtractedStops.push({ code, km: rawKm });
  }

  const anchors: string[] = [];
  const anchorSourceKm: (number | null)[] = [];
  for (let idx = 0; idx < rawExtractedStops.length; idx++) {
    const { code, km } = rawExtractedStops[idx]!;
    const anchorCode = resolveCorridorAnchorCode(code, (c) => byStation.has(c));
    const isEndpointFallback =
      Boolean(options?.allowDirectBridge) &&
      (idx === 0 || idx === rawExtractedStops.length - 1);
    const chosenCode = anchorCode ?? (isEndpointFallback ? code : null);
    if (!chosenCode || anchors[anchors.length - 1] === chosenCode) continue;
    anchors.push(chosenCode);
    anchorSourceKm.push(km);
  }

  if (anchors.length < 2 && options?.allowDirectBridge && rawExtractedStops.length >= 2) {
    anchors.length = 0;
    anchorSourceKm.length = 0;
    for (const { code, km } of rawExtractedStops) {
      if (anchors[anchors.length - 1] === code) continue;
      anchors.push(code);
      anchorSourceKm.push(km);
    }
  }

  if (anchors.length < 2) return null;

  const anchorSet = new Set(anchors);
  const firstCode = anchors[0]!;
  const lastCode = anchors[anchors.length - 1]!;
  for (const item of byStation.get(firstCode) ?? []) {
    const sFirst = item.idxMap.get(firstCode);
    const sLast = item.idxMap.get(lastCode);
    if (sFirst === undefined || sLast === undefined || sFirst === sLast) continue;
    const dir = sLast > sFirst ? 1 : -1;
    let covered = 0;
    let prevPos = sFirst - dir;
    for (const a of anchors) {
      const pos = item.idxMap.get(a);
      if (pos === undefined) continue;
      if ((dir > 0 && pos > prevPos && pos <= sLast) || (dir < 0 && pos < prevPos && pos >= sLast)) {
        covered++;
        prevPos = pos;
      }
    }
    if (covered >= Math.max(anchors.length - 1, Math.ceil(anchors.length * 0.85))) {
      if (!options?.allowSingleCorridorPlan) {
        return null;
      }
      const singleSpecs: CorridorChainSegmentSpec[] = [
        { corridorId: item.id, fromCode: firstCode, toCode: lastCode },
      ];
      const normNum = normalizeTrainNumber(options?.trainNumber);
      const fromName = resolveStationDisplayName(firstCode, STATION_BY_CODE.get(firstCode)?.name);
      const toName = resolveStationDisplayName(lastCode, STATION_BY_CODE.get(lastCode)?.name);
      return {
        planKey: buildStitchPlanKey(item.id, singleSpecs, normNum || null, {}),
        baseCorridorId: item.id,
        corridorName: `${fromName} – ${toName} Stitched Corridor`,
        zones: item.zones.length > 0 ? [...item.zones] : ['IR'],
        segmentSpecs: singleSpecs,
        requiredCorridorIds: [item.id],
        terminusEndByCode: {},
        optionalSplices: [],
        injectTrainNumber: normNum || null,
        isCurated: false,
      };
    }
  }

  interface DpNode {
    cost: number;
    segs: CorridorChainSegmentSpec[];
    visited: ReadonlySet<string>;
  }
  const n = anchors.length;
  const dp: (DpNode | null)[] = new Array(n).fill(null);
  dp[0] = { cost: 0, segs: [], visited: new Set([anchors[0]!]) };

  for (let i = 0; i < n - 1; i++) {
    const cur = dp[i];
    if (!cur) continue;
    const fromCode = anchors[i]!;
    const candidates = byStation.get(fromCode) ?? [];

    for (const item of candidates) {
      const si = item.idxMap.get(fromCode);
      if (si === undefined) continue;
      for (let j = i + 1; j < n; j++) {
        const toCode = anchors[j]!;
        const sj = item.idxMap.get(toCode);
        if (sj === undefined || sj === si) continue;
        const dir = sj > si ? 1 : -1;
        let lastPos = si;
        let covered = 2;
        let ordered = true;
        for (let k = i + 1; k < j; k++) {
          const sk = item.idxMap.get(anchors[k]!);
          if (sk === undefined) continue;
          if ((dir > 0 && (sk <= lastPos || sk >= sj)) || (dir < 0 && (sk >= lastPos || sk <= sj))) {
            ordered = false;
            break;
          }
          lastPos = sk;
          covered++;
        }
        if (!ordered) continue;
        const slice = collectSlice(item, fromCode, toCode);
        if (!slice || hasStationRevisit(cur.visited, slice.codes)) continue;
        const missed = j - i + 1 - covered;
        const segCost = 1000 + missed * 2500 - covered * 120 + item.totalKm * 0.05;
        const nextCost = cur.cost + segCost;
        if (!dp[j] || nextCost < dp[j]!.cost) {
          const nextVisited = new Set(cur.visited);
          for (let m = 1; m < slice.codes.length; m++) {
            nextVisited.add(slice.codes[m]!);
          }
          dp[j] = {
            cost: nextCost,
            segs: [...cur.segs, { corridorId: item.id, fromCode, toCode }],
            visited: nextVisited,
          };
        }
      }
    }

    // Bridge adjacent un-halted junction pairs across 2 corridors when no direct edge advances i.
    // Enforce no station revisits, disallow un-halted stub-end termini as pass-through hubs,
    // and reject extreme distance detours relative to the stop-level span.
    if (!dp[i + 1]) {
      const nextCode = anchors[i + 1]!;
      const nextCandidates = byStation.get(nextCode) ?? [];
      const kmA = anchorSourceKm[i];
      const kmB = anchorSourceKm[i + 1];
      const expectedSpanKm =
        kmA !== null && kmA !== undefined && kmB !== null && kmB !== undefined && kmB > kmA
          ? kmB - kmA
          : null;
      const maxBridgeKm =
        expectedSpanKm !== null ? Math.max(expectedSpanKm * 2.5, expectedSpanKm + 60) : null;

      for (const corA of candidates) {
        const si = corA.idxMap.get(fromCode);
        if (si === undefined) continue;
        for (const hub of corA.upperCodes) {
          if (hub === fromCode || hub === nextCode) continue;
          if (cur.visited.has(hub)) continue;
          if (STUB_TERMINUS_BRIDGE_EXCLUSIONS.has(hub) && !anchorSet.has(hub)) continue;
          const sliceA = collectSlice(corA, fromCode, hub);
          if (!sliceA || hasStationRevisit(cur.visited, sliceA.codes)) continue;
          if (maxBridgeKm !== null && sliceA.distKm > maxBridgeKm) continue;
          const visitedAfterA = new Set(cur.visited);
          for (let m = 1; m < sliceA.codes.length; m++) {
            visitedAfterA.add(sliceA.codes[m]!);
          }
          for (const corB of nextCandidates) {
            if (!corB.idxMap.has(hub)) continue;
            const sliceB = collectSlice(corB, hub, nextCode);
            if (!sliceB || hasStationRevisit(visitedAfterA, sliceB.codes)) continue;
            const bridgeDistKm = sliceA.distKm + sliceB.distKm;
            if (maxBridgeKm !== null && bridgeDistKm > maxBridgeKm) continue;
            const bridgeCost =
              cur.cost + 2050 + bridgeDistKm * 1.5 + (corA.totalKm + corB.totalKm) * 0.05;
            if (!dp[i + 1] || bridgeCost < dp[i + 1]!.cost) {
              const nextVisited = new Set(visitedAfterA);
              for (let m = 1; m < sliceB.codes.length; m++) {
                nextVisited.add(sliceB.codes[m]!);
              }
              dp[i + 1] = {
                cost: bridgeCost,
                segs: [
                  ...cur.segs,
                  { corridorId: corA.id, fromCode, toCode: hub },
                  { corridorId: corB.id, fromCode: hub, toCode: nextCode },
                ],
                visited: nextVisited,
              };
            }
          }
        }
      }
    }

    // Direct coordinate polyline fallback when no corridor JSON or 2-corridor hub bridges fromCode -> nextCode
    if (!dp[i + 1] && options?.allowDirectBridge) {
      let targetIdx = i + 1;
      while (targetIdx < n && cur.visited.has(anchors[targetIdx]!)) {
        targetIdx++;
      }
      if (targetIdx < n && !dp[targetIdx]) {
        const nextCode = anchors[targetIdx]!;
        const kmA = anchorSourceKm[i];
        const kmB = anchorSourceKm[targetIdx];
        const expectedSpanKm =
          kmA !== null && kmA !== undefined && kmB !== null && kmB !== undefined && kmB > kmA
            ? kmB - kmA
            : null;
        const directBridgeCost = cur.cost + 3_000 + (expectedSpanKm ?? 50) * 2;
        const nextVisited = new Set(cur.visited);
        nextVisited.add(nextCode);
        dp[targetIdx] = {
          cost: directBridgeCost,
          segs: [
            ...cur.segs,
            {
              corridorId: `DIRECT:${fromCode}-${nextCode}`,
              fromCode,
              toCode: nextCode,
              isDirectBridge: true,
              ...(expectedSpanKm !== null ? { bridgeDistanceKm: expectedSpanKm } : {}),
            },
          ],
          visited: nextVisited,
        };
      }
    }
  }

  const finalPlan = dp[n - 1];
  const minSegments =
    options?.allowSingleCorridorPlan || finalPlan?.segs.some((s) => s.isDirectBridge) ? 1 : 2;
  if (!finalPlan || finalPlan.segs.length < minSegments) return null;

  const segmentSpecs = finalPlan.segs;
  const requiredCorridorIds = Array.from(
    new Set(segmentSpecs.filter((s) => !s.isDirectBridge).map((s) => s.corridorId))
  );
  const orderedStations = collectOrderedStationCodesForSpecs(segmentSpecs, catalog);
  const terminusEndByCode = inferMidCorridorTerminusEnds(orderedStations);
  const corMap = new Map(catalog);

  // Pick a real corridor that actually participates in this stitch as baseCorridorId —
  // never preserve a stale local corridor (e.g. #116 MS-VM) that isn't part of the live route.
  let longestRealCorridorId: string | null = null;
  let longestRealSpanKm = -1;
  for (const spec of segmentSpecs) {
    if (spec.isDirectBridge) continue;
    const cor = corMap.get(spec.corridorId);
    const codes = cor?.[5];
    const dists = cor?.[6];
    let span = cor?.[4] ?? 0;
    if (codes && dists) {
      const si = codes.findIndex((c) => c.toUpperCase() === spec.fromCode.toUpperCase());
      const sj = codes.findIndex((c) => c.toUpperCase() === spec.toCode.toUpperCase());
      if (si >= 0 && sj >= 0) {
        span = Math.abs((dists[sj] ?? 0) - (dists[si] ?? 0));
      }
    }
    if (span > longestRealSpanKm) {
      longestRealSpanKm = span;
      longestRealCorridorId = spec.corridorId;
    }
  }

  const normNum = normalizeTrainNumber(options?.trainNumber);
  const baseCorridorId =
    options?.baseCorridorId && requiredCorridorIds.includes(options.baseCorridorId)
      ? options.baseCorridorId
      : longestRealCorridorId ??
        requiredCorridorIds[0] ??
        `DIRECT:${segmentSpecs[0]!.fromCode}-${segmentSpecs[segmentSpecs.length - 1]!.toCode}`;
  const zoneSet = new Set<string>();
  for (const id of requiredCorridorIds) {
    for (const z of corMap.get(id)?.[3] ?? []) zoneSet.add(z);
  }
  const firstSegFrom = segmentSpecs[0]!.fromCode;
  const lastSegTo = segmentSpecs[segmentSpecs.length - 1]!.toCode;
  const fromName = resolveStationDisplayName(firstSegFrom, STATION_BY_CODE.get(firstSegFrom)?.name);
  const toName = resolveStationDisplayName(lastSegTo, STATION_BY_CODE.get(lastSegTo)?.name);

  return {
    planKey: buildStitchPlanKey(
      baseCorridorId,
      segmentSpecs,
      normNum || null,
      terminusEndByCode
    ),
    baseCorridorId,
    corridorName: `${fromName} – ${toName} Stitched Corridor`,
    zones: zoneSet.size > 0 ? Array.from(zoneSet) : ['IR'],
    segmentSpecs,
    requiredCorridorIds,
    terminusEndByCode,
    optionalSplices: [],
    injectTrainNumber: normNum || null,
    isCurated: false,
  };
}

/**
 * Resolves the active `CorridorStitchPlan` for any curated flagship route, `TVCN` terminal
 * connector run, or multi-corridor train using `STITCH_TRAIN_PROFILES` + `planCorridorChainForStops`.
 */
export function resolveStitchPlanForTrain(params: {
  readonly trainNumber?: string | null;
  readonly baseCorridorId?: string | null;
  readonly stops?: readonly (RealTrainStopTuple | TrainStop | string)[];
  readonly overlayFromCode?: string | null;
  readonly fromSearchOverlay?: boolean;
  /** True when a live full route replaced mismatched local corridor endpoints (clears stale corridor & enables direct coordinate bridges) */
  readonly isLiveFullRouteTakeover?: boolean;
  readonly allowDirectBridge?: boolean;
  readonly allowSingleCorridorPlan?: boolean;
  readonly corridorsOverride?: readonly (readonly [string, CompactPanIndiaCorridor])[];
}): CorridorStitchPlan | null {
  const normTrain = normalizeTrainNumber(params.trainNumber);
  const catalog = params.corridorsOverride ?? PAN_INDIA_CORRIDORS;
  const profile =
    !params.isLiveFullRouteTakeover && normTrain
      ? STITCH_PROFILE_BY_TRAIN.get(normTrain)
      : undefined;

  if (profile) {
    const allowsManualProfile =
      params.baseCorridorId === profile.baseCorridorId ||
      (normTrain === '12512' && params.baseCorridorId === 'TVC-MAS');
    if (params.fromSearchOverlay || !params.baseCorridorId || allowsManualProfile) {
      const orderedStations = collectOrderedStationCodesForSpecs(profile.segmentSpecs, catalog);
      const inferredTermini = inferMidCorridorTerminusEnds(orderedStations);
      const terminusEndByCode: Record<string, TerminusEnd> = {
        ...inferredTermini,
        ...(profile.terminusEndByCode ?? {}),
      };
      const requiredCorridorIds = Array.from(
        new Set(profile.segmentSpecs.map((s) => s.corridorId))
      );
      return {
        planKey: buildStitchPlanKey(
          profile.baseCorridorId,
          profile.segmentSpecs,
          normTrain,
          terminusEndByCode
        ),
        baseCorridorId: profile.baseCorridorId,
        corridorName: profile.corridorName,
        zones: [...profile.zones],
        segmentSpecs: profile.segmentSpecs,
        requiredCorridorIds,
        terminusEndByCode,
        optionalSplices: profile.optionalSplices ?? [],
        injectTrainNumber: normTrain,
        maxSpeedKmph: profile.maxSpeedKmph,
        isCurated: true,
      };
    }
  }

  const cleanFrom = params.overlayFromCode?.trim().toUpperCase() ?? '';
  const touchesTvcn =
    cleanFrom === 'TVCN' ||
    Boolean(
      params.stops?.some((s) => {
        const code =
          typeof s === 'string'
            ? s
            : Array.isArray(s)
              ? s[0]
              : (s as TrainStop).stationCode;
        return code.trim().toUpperCase() === 'TVCN';
      })
    );
  if (!params.isLiveFullRouteTakeover && params.baseCorridorId === 'TVC-MAS' && touchesTvcn) {
    const segmentSpecs: CorridorChainSegmentSpec[] = [
      { corridorId: 'TVCN-QLN', fromCode: 'TVCN', toCode: 'QLN' },
      { corridorId: 'TVC-MAS', fromCode: 'QLN', toCode: 'MAS' },
    ];
    return {
      planKey: buildStitchPlanKey('TVC-MAS', segmentSpecs, normTrain || null, {}),
      baseCorridorId: 'TVC-MAS',
      corridorName: 'Thiruvananthapuram North – Chennai Central Corridor',
      zones: ['SR'],
      segmentSpecs,
      requiredCorridorIds: ['TVCN-QLN', 'TVC-MAS'],
      terminusEndByCode: {},
      optionalSplices: [],
      injectTrainNumber: normTrain || null,
      isCurated: true,
    };
  }

  if (params.stops && params.stops.length >= 2) {
    return planCorridorChainForStops(params.stops, {
      baseCorridorId: params.isLiveFullRouteTakeover
        ? undefined
        : (params.baseCorridorId ?? undefined),
      trainNumber: normTrain || null,
      corridorsOverride: catalog,
      allowDirectBridge: Boolean(
        params.allowDirectBridge ?? (params.fromSearchOverlay || params.isLiveFullRouteTakeover)
      ),
      allowSingleCorridorPlan: Boolean(
        params.allowSingleCorridorPlan || params.isLiveFullRouteTakeover
      ),
    });
  }

  return null;
}

/**
 * Stitches a complete runtime `CorridorDataset` from any resolved `CorridorStitchPlan`
 * while leaving all static corridor JSONs unmodified.
 */
export function buildStitchedDatasetFromPlan(params: {
  readonly plan: CorridorStitchPlan;
  readonly datasetsById: Readonly<Record<string, CorridorDataset>>;
  readonly baseDataset?: CorridorDataset;
  readonly overlayMatch?: RealTimetableRouteMatch | null;
  readonly liveOverlay?: LiveTrainEnrichment | null;
  readonly stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null;
}): CorridorDataset | null {
  const { plan, datasetsById, baseDataset, overlayMatch, liveOverlay, stationIndex } = params;
  for (const id of plan.requiredCorridorIds) {
    if (!datasetsById[id]) return null;
  }

  if (
    plan.baseCorridorId === 'HYB-MAS' &&
    plan.segmentSpecs.some((s) => s.corridorId === 'TBM-SPE') &&
    datasetsById['TBM-SPE'] &&
    (baseDataset ?? datasetsById['HYB-MAS'])
  ) {
    return stitchTbmSpeWithHybMasDataset(
      datasetsById['TBM-SPE']!,
      (baseDataset ?? datasetsById['HYB-MAS'])!,
      datasetsById['GDR-OGL']
    );
  }

  if (
    plan.segmentSpecs.length === 2 &&
    plan.segmentSpecs[0]!.corridorId === 'TVCN-QLN' &&
    plan.segmentSpecs[1]!.corridorId === 'TVC-MAS' &&
    datasetsById['TVCN-QLN'] &&
    (baseDataset ?? datasetsById['TVC-MAS'])
  ) {
    return stitchTvcnQlnWithTvcMasDataset(
      datasetsById['TVCN-QLN']!,
      (baseDataset ?? datasetsById['TVC-MAS'])!
    );
  }

  let injectTrain: Train | undefined;
  const targetNum = plan.injectTrainNumber;
  if (
    overlayMatch &&
    (!targetNum || normalizeTrainNumber(overlayMatch.trainNumber) === targetNum)
  ) {
    const liveFullOverride =
      liveOverlay?.source === 'live' ? buildRealTrainFromLiveOverride(liveOverlay) : null;
    const endpointConsistent = liveOverlay
      ? isLiveTrainEndpointConsistentWithLocal(
          overlayMatch.realStops.map((s) => s[0]),
          liveOverlay
        ).consistent
      : true;
    const effectiveLiveForModel = liveFullOverride || endpointConsistent ? liveOverlay : null;
    const rawOverlay = buildRealTrainCorridorModel(
      overlayMatch,
      overlayMatch.corridorDistanceKm,
      effectiveLiveForModel
    );
    injectTrain =
      liveFullOverride
        ? rawOverlay
        : applyTrainModelTimetableOverride(rawOverlay, undefined, effectiveLiveForModel);
  } else if (targetNum) {
    const liveFullOverride =
      liveOverlay?.source === 'live' &&
      normalizeTrainNumber(liveOverlay.trainNumber) === targetNum
        ? buildRealTrainFromLiveOverride(liveOverlay)
        : null;
    if (liveFullOverride) {
      const mapped = mapRealTrainToBestCorridor(
        liveFullOverride.stops,
        0,
        liveFullOverride.stops.length - 1
      );
      injectTrain = buildRealTrainCorridorModel(
        {
          trainNumber: liveFullOverride.number,
          name: liveFullOverride.name,
          category: inferRealTrainCategory(
            liveFullOverride.type,
            liveFullOverride.name,
            liveFullOverride.number
          ),
          direction: mapped.direction,
          runningDays: liveFullOverride.runningDays,
          realStops: liveFullOverride.stops,
        },
        Math.max(
          mapped.corridorDistanceKm,
          liveFullOverride.stops[liveFullOverride.stops.length - 1]?.[3] ?? 1
        ),
        liveOverlay
      );
    } else {
      const overrideRule = getTimetableOverrideRule(targetNum);
      const firstCode = plan.segmentSpecs[0]!.fromCode;
      const lastCode = plan.segmentSpecs[plan.segmentSpecs.length - 1]!.toCode;
      const baseTrainMatch = baseDataset?.trains.find(
        (t) => normalizeTrainNumber(t.trainNumber) === targetNum
      );
      const fallbackTrain: Train = baseTrainMatch ?? {
        trainNumber: targetNum,
        name: overrideRule?.name ?? `${targetNum} ${plan.corridorName.replace(' Corridor', '')}`,
        category: 'Mail/Express',
        direction: 'DOWN',
        runningDays: overrideRule?.runningDays,
        maxSpeedKmph: plan.maxSpeedKmph ?? 110,
        stops: [
          { stationCode: firstCode, arr: null, dep: '06:00', haltMins: 0, distanceKm: 0, platform: 1 },
          { stationCode: lastCode, arr: '18:00', dep: null, haltMins: 0, distanceKm: 1000, platform: 2 },
        ],
      };
      injectTrain = applyTrainModelTimetableOverride(fallbackTrain);
    }
  }

  const matchingBaseDataset =
    baseDataset && baseDataset.corridor.id === plan.baseCorridorId
      ? baseDataset
      : datasetsById[plan.baseCorridorId];

  return stitchOrderedCorridorChain({
    corridorId: plan.baseCorridorId,
    corridorName: plan.corridorName,
    zones: plan.zones,
    segmentSpecs: plan.segmentSpecs,
    datasetsById,
    baseDataset: matchingBaseDataset,
    injectTrain,
    terminusEndByCode: plan.terminusEndByCode,
    stationIndex,
    liveStops: liveOverlay?.stops,
  });
}

/**
 * Stitches the complete 21-segment `12512 Gorakhpur Rapti Sagar SF Express` corridor
 * (`TVCN -> QLN -> ... -> MAS -> GDR -> NLR -> ... -> BPL -> VGLJ -> ORAI -> CNB -> GD -> GKP`)
 * at runtime while leaving existing static corridor JSONs unmodified.
 */
export function stitchFull12512CorridorDataset(
  baseCorridorId: string,
  datasetsById: Readonly<Record<string, CorridorDataset>>,
  baseDataset?: CorridorDataset
): CorridorDataset | null {
  const plan = resolveStitchPlanForTrain({
    trainNumber: '12512',
    baseCorridorId,
    fromSearchOverlay: true,
  });
  if (!plan) return null;
  return buildStitchedDatasetFromPlan({
    plan: { ...plan, baseCorridorId },
    datasetsById,
    baseDataset: baseDataset ?? datasetsById[baseCorridorId],
  });
}

/**
 * Aligns a train model's stops onto exact station chainage coordinates of a stitched
 * corridor (`TBM -> MS -> MSB -> SPE -> ... -> HYB`), preserving off-corridor stops
 * (e.g., `NYP`, `KVZ`, `BZA`) via piecewise-linear interpolation between anchors.
 */
export function alignTrainModelToStitchedCorridor(
  train: Train,
  stitchedStations: readonly Station[],
  realStops?: readonly RealTrainStopTuple[]
): Train {
  if (train.stops.length === 0 || stitchedStations.length === 0) return train;
  const stitchedByCode = new Map<string, Station>();
  for (const s of stitchedStations) {
    stitchedByCode.set(s.code.trim().toUpperCase(), s);
  }
  const realKmByCode = new Map<string, number>();
  for (const rs of realStops ?? []) {
    realKmByCode.set(rs[0].trim().toUpperCase(), rs[3]);
  }

  const lookupStitchedStation = (stationCode: string): Station | undefined => {
    const resolved = resolveCorridorAnchorCode(stationCode, (c) => stitchedByCode.has(c));
    return resolved ? stitchedByCode.get(resolved) : undefined;
  };

  // Locate stops that sit directly on stitched corridor stations (including explicit terminal aliases like MASS -> MAS)
  const rawAnchorIndices: number[] = [];
  for (let i = 0; i < train.stops.length; i++) {
    const code = train.stops[i]!.stationCode.trim().toUpperCase();
    if (lookupStitchedStation(code)) {
      rawAnchorIndices.push(i);
    }
  }
  if (rawAnchorIndices.length === 0) return train;

  const getAnchorDist = (stopIdx: number): number =>
    lookupStitchedStation(train.stops[stopIdx]!.stationCode.trim().toUpperCase())!.distanceKm;

  // Determine dominant travel direction along the stitched corridor from consecutive anchor steps
  let incSteps = 0;
  let decSteps = 0;
  for (let i = 1; i < rawAnchorIndices.length; i++) {
    const prevD = getAnchorDist(rawAnchorIndices[i - 1]!);
    const curD = getAnchorDist(rawAnchorIndices[i]!);
    if (curD > prevD + 1e-4) incSteps++;
    else if (curD < prevD - 1e-4) decSteps++;
  }
  const firstRawDist = getAnchorDist(rawAnchorIndices[0]!);
  const lastRawDist = getAnchorDist(rawAnchorIndices[rawAnchorIndices.length - 1]!);
  const stitchedDirSign =
    incSteps !== decSteps
      ? incSteps > decSteps
        ? 1
        : -1
      : rawAnchorIndices.length >= 2 && Math.abs(lastRawDist - firstRawDist) > 1e-4
        ? lastRawDist >= firstRawDist
          ? 1
          : -1
        : train.direction === 'UP'
          ? -1
          : 1;

  // Keep only the longest strictly monotonic subsequence of corridor anchors along `stitchedDirSign`
  // so any out-of-order/backtracking outlier stop cannot jump backward and interleave timeline rows.
  let anchorIndices: number[] = rawAnchorIndices;
  if (rawAnchorIndices.length >= 2) {
    const m = rawAnchorIndices.length;
    const lisLen = new Array<number>(m).fill(1);
    const lisPrev = new Array<number>(m).fill(-1);
    let bestEnd = 0;
    for (let i = 0; i < m; i++) {
      const distI = getAnchorDist(rawAnchorIndices[i]!);
      for (let j = 0; j < i; j++) {
        const distJ = getAnchorDist(rawAnchorIndices[j]!);
        const strictlyMonotonic =
          stitchedDirSign > 0 ? distI > distJ + 1e-4 : distI < distJ - 1e-4;
        if (strictlyMonotonic && lisLen[j]! + 1 > lisLen[i]!) {
          lisLen[i] = lisLen[j]! + 1;
          lisPrev[i] = j;
        }
      }
      if (lisLen[i]! > lisLen[bestEnd]!) {
        bestEnd = i;
      }
    }
    const monotonic: number[] = [];
    for (let k = bestEnd; k >= 0; k = lisPrev[k]!) {
      monotonic.push(rawAnchorIndices[k]!);
    }
    monotonic.reverse();
    if (monotonic.length > 0) {
      anchorIndices = monotonic;
    }
  }
  const monotonicAnchorSet = new Set<number>(anchorIndices);

  const getSourceKm = (idx: number): number => {
    const stop = train.stops[idx]!;
    return realKmByCode.get(stop.stationCode.trim().toUpperCase()) ?? stop.distanceKm;
  };

  const clampMonotonicKm = (candidateKm: number, prevEmittedKm: number | undefined): number => {
    if (prevEmittedKm === undefined) return candidateKm;
    return stitchedDirSign > 0
      ? Math.max(prevEmittedKm, candidateKm)
      : Math.min(prevEmittedKm, candidateKm);
  };

  const alignedStops: TrainStop[] = [];
  for (let idx = 0; idx < train.stops.length; idx++) {
    const stop = train.stops[idx]!;
    const code = stop.stationCode.trim().toUpperCase();
    const prevEmittedKm = alignedStops[idx - 1]?.distanceKm;
    const direct = monotonicAnchorSet.has(idx) ? lookupStitchedStation(code) : undefined;
    if (direct) {
      alignedStops.push({ ...stop, distanceKm: direct.distanceKm });
      continue;
    }

    let prevAnchorIdx = -1;
    let nextAnchorIdx = -1;
    for (const aIdx of anchorIndices) {
      if (aIdx < idx) prevAnchorIdx = aIdx;
      else if (aIdx > idx && nextAnchorIdx < 0) nextAnchorIdx = aIdx;
    }

    if (prevAnchorIdx >= 0 && nextAnchorIdx >= 0) {
      const prevDist = getAnchorDist(prevAnchorIdx);
      const nextDist = getAnchorDist(nextAnchorIdx);
      const srcPrev = getSourceKm(prevAnchorIdx);
      const srcNext = getSourceKm(nextAnchorIdx);
      const srcCur = getSourceKm(idx);
      const span = srcNext - srcPrev;
      const frac = Math.abs(span) > 1e-4 ? Math.max(0, Math.min(1, (srcCur - srcPrev) / span)) : 0.5;
      const rawInterpKm = Math.round((prevDist + frac * (nextDist - prevDist)) * 10) / 10;
      const boundedKm =
        stitchedDirSign > 0
          ? Math.min(nextDist, clampMonotonicKm(rawInterpKm, prevEmittedKm))
          : Math.max(nextDist, clampMonotonicKm(rawInterpKm, prevEmittedKm));
      alignedStops.push({ ...stop, distanceKm: boundedKm });
      continue;
    }

    if (prevAnchorIdx >= 0) {
      const prevAnchorDist = getAnchorDist(prevAnchorIdx);
      const srcPrev = getSourceKm(prevAnchorIdx);
      const srcCur = getSourceKm(idx);
      const delta = Math.abs(srcCur - srcPrev);
      const offsetKm = Math.round((prevAnchorDist + stitchedDirSign * delta) * 10) / 10;
      const directRealKm = realKmByCode.get(code);
      const prevKmRef = prevEmittedKm ?? prevAnchorDist;
      const useRealKm =
        stitchedDirSign > 0 &&
        directRealKm !== undefined &&
        directRealKm > prevAnchorDist + 0.05 &&
        directRealKm > prevKmRef + 0.05;
      const chosenKm = useRealKm ? Math.round(directRealKm * 10) / 10 : offsetKm;
      alignedStops.push({
        ...stop,
        distanceKm: clampMonotonicKm(chosenKm, prevEmittedKm),
      });
      continue;
    }

    alignedStops.push({
      ...stop,
      distanceKm: getAnchorDist(nextAnchorIdx),
    });
  }

  const firstDist = alignedStops[0]!.distanceKm;
  const lastDist = alignedStops[alignedStops.length - 1]!.distanceKm;
  return {
    ...train,
    direction: lastDist >= firstDist ? 'DOWN' : 'UP',
    stops: alignedStops,
  };
}
