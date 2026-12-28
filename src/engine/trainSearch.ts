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
import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import {
  applyTimetableOverride,
  applyTrainModelTimetableOverride,
  EXTRA_STATION_DISPLAY_NAMES,
  normalizeTrainNumber,
  resolveOverriddenStops,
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
  MINUTES_PER_DAY,
  type TerminusEnd,
  WORLD_UNITS_PER_DEG_LAT,
  WORLD_UNITS_PER_DEG_LNG,
  parseTimeToMinutes,
  resolveScheduleTimeline,
} from './routeMath';
import { getTimetableOverrideRule } from '../data/timetableOverrides';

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

function longestOrderedOverlapCount(
  stops: readonly RealTrainStopTuple[],
  corridorIndexByCode: ReadonlyMap<string, number>,
  ascending: boolean
): number {
  const indices: number[] = [];
  for (const s of stops) {
    const idx = corridorIndexByCode.get(s[0]);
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

    const fromCIdx = indexMap.get(fromCode);
    const toCIdx = indexMap.get(toCode);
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

  const ordered = [...exactNum, ...prefixNum, ...otherMatches].slice(0, 24);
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
  liveOverlay?: LiveTrainEnrichment | null
): Train {
  const realStops = resolveOverriddenStops(match.trainNumber, match.realStops);
  const safeTotalKm = Math.max(1, totalCorridorDistanceKm);
  const firstKm = realStops[0]?.[3] ?? 0;
  const lastKm = realStops[realStops.length - 1]?.[3] ?? firstKm;
  const spanKm = Math.max(1, Math.abs(lastKm - firstKm));
  const isDescending = match.direction === 'UP';

  const liveStopByCode = new Map<string, { platform?: string }>();
  const normMatchNum = normalizeTrainNumber(match.trainNumber);
  if (
    liveOverlay &&
    liveOverlay.source === 'live' &&
    normalizeTrainNumber(liveOverlay.trainNumber) === normMatchNum
  ) {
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

    const liveStopPlatform = liveStopByCode.get(code)?.platform;
    const rawPlatform =
      liveStopPlatform ??
      (idx === 0 && liveOverlay?.source === 'live' ? liveOverlay.platform : undefined);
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

  return {
    trainNumber: match.trainNumber,
    name: match.name,
    category: match.category,
    direction: match.direction,
    runningDays: match.runningDays,
    stops,
  };
}

export interface StationFocusResolution {
  focusStationCode: string | null;
  outsideCorridorMap: boolean;
  requestedCode: string;
}

/**
 * Safely resolves which 3D corridor station `CameraRig` should focus when the user clicks
 * a stop in `JourneyTimeline` or switches to Station View. Non-corridor stops (e.g., overridden
 * origin `TBM`/`MS`/`MSB` on `#4 HYB-MAS`) resolve to the nearest shared corridor anchor along
 * `trainStops` (e.g., `SPE`) rather than falling back to `corridorStations[0]` (`HYB`).
 */
export function resolveCorridorStationFocus(
  requestedCode: string,
  corridorStations: readonly Pick<Station, 'code' | 'distanceKm'>[],
  trainStops?: readonly { stationCode: string }[]
): StationFocusResolution {
  const cleanReq = requestedCode.trim().toUpperCase();
  if (corridorStations.length === 0) {
    return { focusStationCode: null, outsideCorridorMap: true, requestedCode: cleanReq };
  }

  const corridorSet = new Set(corridorStations.map((s) => s.code));
  if (cleanReq && corridorSet.has(cleanReq)) {
    return { focusStationCode: cleanReq, outsideCorridorMap: false, requestedCode: cleanReq };
  }

  if (trainStops && trainStops.length > 0) {
    const reqIdx = trainStops.findIndex((s) => s.stationCode.toUpperCase() === cleanReq);
    const anchorIdx = reqIdx >= 0 ? reqIdx : 0;

    let bestCode: string | null = null;
    let bestStopDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < trainStops.length; i++) {
      const code = trainStops[i]!.stationCode.toUpperCase();
      if (!corridorSet.has(code)) continue;
      const dist = Math.abs(i - anchorIdx);
      if (dist < bestStopDist) {
        bestStopDist = dist;
        bestCode = code;
      }
    }
    if (bestCode) {
      return { focusStationCode: bestCode, outsideCorridorMap: true, requestedCode: cleanReq };
    }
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
  } = params;

  for (const spec of segmentSpecs) {
    if (!datasetsById[spec.corridorId]) {
      return null;
    }
  }

  const combinedWaypoints: Waypoint[] = [];
  const rawStations: Station[] = [];
  const seenStationCodes = new Set<string>();
  let cumulativeKm = 0;

  for (const spec of segmentSpecs) {
    const ds = datasetsById[spec.corridorId]!;
    const fromCode = spec.fromCode.trim().toUpperCase();
    const toCode = spec.toCode.trim().toUpperCase();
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

    for (const st of sliceStations) {
      const code = st.code.trim().toUpperCase();
      if (seenStationCodes.has(code)) continue;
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

  const inferredTermini = inferMidCorridorTerminusEnds(
    rawStations.map((s) => s.code.trim().toUpperCase())
  );
  // Explicit terminusEndByCode overrides always take precedence over neighbor-inferred flags
  const effectiveTerminusByCode: Record<string, TerminusEnd> = {
    ...inferredTermini,
    ...(terminusEndByCode ?? {}),
  };
  const stations: Station[] = rawStations.map((st) => {
    const code = st.code.trim().toUpperCase();
    const terminusEnd = effectiveTerminusByCode[code];
    return terminusEnd ? { ...st, isTerminus: true, terminusEnd } : st;
  });

  const totalDistanceKm = stations[stations.length - 1]?.distanceKm ?? cumulativeKm;
  const stationByCode = new Map(stations.map((s) => [s.code.trim().toUpperCase(), s]));

  const trains: Train[] = [];
  if (injectTrain) {
    trains.push(alignTrainModelToStitchedCorridor(injectTrain, stations));
  }

  const injectedNorm = injectTrain ? normalizeTrainNumber(injectTrain.trainNumber) : '';
  for (const baseTrain of baseDataset?.trains ?? []) {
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
      waypoints: combinedWaypoints,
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

/**
 * Automatically plans an ordered multi-corridor `CorridorStitchPlan` over `PAN_INDIA_CORRIDORS`
 * from a train's stop list (`RealTrainStopTuple[]`, `TrainStop[]`, or station codes), returning `null`
 * if a single corridor already covers the route or no monotonic multi-segment path exists.
 */
export function planCorridorChainForStops(
  stops: readonly (RealTrainStopTuple | TrainStop | string)[],
  options?: {
    readonly baseCorridorId?: string;
    readonly trainNumber?: string | null;
    readonly corridorsOverride?: readonly (readonly [string, CompactPanIndiaCorridor])[];
  }
): CorridorStitchPlan | null {
  const catalog = options?.corridorsOverride ?? PAN_INDIA_CORRIDORS;
  const indexedCorridors = catalog.map(([id, cor]) => {
    const upperCodes = cor[5].map((c) => c.trim().toUpperCase());
    const idxMap = new Map<string, number>();
    upperCodes.forEach((c, idx) => idxMap.set(c, idx));
    return { id, cor, upperCodes, idxMap, totalKm: cor[4], zones: [...cor[3]] };
  });

  const byStation = new Map<string, typeof indexedCorridors>();
  for (const item of indexedCorridors) {
    for (const c of item.upperCodes) {
      const list = byStation.get(c);
      if (list) list.push(item);
      else byStation.set(c, [item]);
    }
  }

  const anchors: string[] = [];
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
    if (!code || anchors[anchors.length - 1] === code) continue;
    if (byStation.has(code)) {
      anchors.push(code);
    }
  }

  if (anchors.length < 2) return null;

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
      return null;
    }
  }

  interface DpNode {
    cost: number;
    segs: CorridorChainSegmentSpec[];
  }
  const n = anchors.length;
  const dp: (DpNode | null)[] = new Array(n).fill(null);
  dp[0] = { cost: 0, segs: [] };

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
        const missed = j - i + 1 - covered;
        const segCost = 1000 + missed * 2500 - covered * 120 + item.totalKm * 0.05;
        const nextCost = cur.cost + segCost;
        if (!dp[j] || nextCost < dp[j]!.cost) {
          dp[j] = {
            cost: nextCost,
            segs: [...cur.segs, { corridorId: item.id, fromCode, toCode }],
          };
        }
      }
    }

    // Bridge adjacent un-halted junction pairs across 2 corridors when no direct edge advances i
    if (!dp[i + 1]) {
      const nextCode = anchors[i + 1]!;
      const nextCandidates = byStation.get(nextCode) ?? [];
      for (const corA of candidates) {
        const si = corA.idxMap.get(fromCode);
        if (si === undefined) continue;
        for (const hub of corA.upperCodes) {
          if (hub === fromCode || hub === nextCode) continue;
          for (const corB of nextCandidates) {
            if (!corB.idxMap.has(hub)) continue;
            const bridgeCost = cur.cost + 2050 + (corA.totalKm + corB.totalKm) * 0.05;
            if (!dp[i + 1] || bridgeCost < dp[i + 1]!.cost) {
              dp[i + 1] = {
                cost: bridgeCost,
                segs: [
                  ...cur.segs,
                  { corridorId: corA.id, fromCode, toCode: hub },
                  { corridorId: corB.id, fromCode: hub, toCode: nextCode },
                ],
              };
            }
          }
        }
      }
    }
  }

  const finalPlan = dp[n - 1];
  if (!finalPlan || finalPlan.segs.length <= 1) return null;

  const segmentSpecs = finalPlan.segs;
  const requiredCorridorIds = Array.from(new Set(segmentSpecs.map((s) => s.corridorId)));
  const orderedStations = collectOrderedStationCodesForSpecs(segmentSpecs, catalog);
  const terminusEndByCode = inferMidCorridorTerminusEnds(orderedStations);
  const baseCorridorId = options?.baseCorridorId ?? segmentSpecs[0]!.corridorId;
  const normNum = normalizeTrainNumber(options?.trainNumber);
  const zoneSet = new Set<string>();
  const corMap = new Map(catalog);
  for (const id of requiredCorridorIds) {
    for (const z of corMap.get(id)?.[3] ?? []) zoneSet.add(z);
  }
  const fromName = STATION_BY_CODE.get(segmentSpecs[0]!.fromCode)?.name ?? segmentSpecs[0]!.fromCode;
  const toName =
    STATION_BY_CODE.get(segmentSpecs[segmentSpecs.length - 1]!.toCode)?.name ??
    segmentSpecs[segmentSpecs.length - 1]!.toCode;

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
  readonly corridorsOverride?: readonly (readonly [string, CompactPanIndiaCorridor])[];
}): CorridorStitchPlan | null {
  const normTrain = normalizeTrainNumber(params.trainNumber);
  const catalog = params.corridorsOverride ?? PAN_INDIA_CORRIDORS;
  const profile = normTrain ? STITCH_PROFILE_BY_TRAIN.get(normTrain) : undefined;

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
  if (params.baseCorridorId === 'TVC-MAS' && touchesTvcn) {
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
      baseCorridorId: params.baseCorridorId ?? undefined,
      trainNumber: normTrain || null,
      corridorsOverride: catalog,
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
}): CorridorDataset | null {
  const { plan, datasetsById, baseDataset, overlayMatch } = params;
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
    const rawOverlay = buildRealTrainCorridorModel(overlayMatch, overlayMatch.corridorDistanceKm);
    injectTrain = applyTrainModelTimetableOverride(rawOverlay);
  } else if (targetNum) {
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

  return stitchOrderedCorridorChain({
    corridorId: baseDataset?.corridor.id ?? plan.baseCorridorId,
    corridorName: plan.corridorName,
    zones: plan.zones,
    segmentSpecs: plan.segmentSpecs,
    datasetsById,
    baseDataset,
    injectTrain,
    terminusEndByCode: plan.terminusEndByCode,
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

  // Locate stops that sit directly on stitched corridor stations
  const anchorIndices: number[] = [];
  for (let i = 0; i < train.stops.length; i++) {
    const code = train.stops[i]!.stationCode.trim().toUpperCase();
    if (stitchedByCode.has(code)) {
      anchorIndices.push(i);
    }
  }
  if (anchorIndices.length === 0) return train;

  const getSourceKm = (idx: number): number => {
    const stop = train.stops[idx]!;
    return realKmByCode.get(stop.stationCode.trim().toUpperCase()) ?? stop.distanceKm;
  };

  const firstAnchorDist = stitchedByCode.get(
    train.stops[anchorIndices[0]!]!.stationCode.trim().toUpperCase()
  )!.distanceKm;
  const lastAnchorDist = stitchedByCode.get(
    train.stops[anchorIndices[anchorIndices.length - 1]!]!.stationCode.trim().toUpperCase()
  )!.distanceKm;
  const stitchedDirSign =
    anchorIndices.length >= 2
      ? lastAnchorDist >= firstAnchorDist
        ? 1
        : -1
      : train.direction === 'UP'
        ? -1
        : 1;

  const alignedStops: TrainStop[] = [];
  for (let idx = 0; idx < train.stops.length; idx++) {
    const stop = train.stops[idx]!;
    const code = stop.stationCode.trim().toUpperCase();
    const direct = stitchedByCode.get(code);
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
      const prevDist = stitchedByCode.get(
        train.stops[prevAnchorIdx]!.stationCode.trim().toUpperCase()
      )!.distanceKm;
      const nextDist = stitchedByCode.get(
        train.stops[nextAnchorIdx]!.stationCode.trim().toUpperCase()
      )!.distanceKm;
      const srcPrev = getSourceKm(prevAnchorIdx);
      const srcNext = getSourceKm(nextAnchorIdx);
      const srcCur = getSourceKm(idx);
      const span = srcNext - srcPrev;
      const frac = Math.abs(span) > 1e-4 ? Math.max(0, Math.min(1, (srcCur - srcPrev) / span)) : 0.5;
      const interpKm = Math.round((prevDist + frac * (nextDist - prevDist)) * 10) / 10;
      alignedStops.push({ ...stop, distanceKm: interpKm });
      continue;
    }

    if (prevAnchorIdx >= 0) {
      const prevAnchorDist = stitchedByCode.get(
        train.stops[prevAnchorIdx]!.stationCode.trim().toUpperCase()
      )!.distanceKm;
      const srcPrev = getSourceKm(prevAnchorIdx);
      const srcCur = getSourceKm(idx);
      const delta = Math.abs(srcCur - srcPrev);
      const offsetKm = Math.round((prevAnchorDist + stitchedDirSign * delta) * 10) / 10;
      const directRealKm = realKmByCode.get(code);
      const prevEmittedKm = alignedStops[idx - 1]?.distanceKm ?? prevAnchorDist;
      const useRealKm =
        stitchedDirSign > 0 &&
        directRealKm !== undefined &&
        directRealKm > prevAnchorDist + 0.05 &&
        directRealKm > prevEmittedKm + 0.05;
      alignedStops.push({
        ...stop,
        distanceKm: useRealKm ? Math.round(directRealKm * 10) / 10 : offsetKm,
      });
      continue;
    }

    alignedStops.push({
      ...stop,
      distanceKm: stitchedByCode.get(
        train.stops[nextAnchorIdx]!.stationCode.trim().toUpperCase()
      )!.distanceKm,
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
