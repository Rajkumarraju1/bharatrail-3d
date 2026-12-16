import type { Train, TrainCategory, TrainDirection } from '../types/railway';
import { MINUTES_PER_DAY, resolveScheduleTimeline } from './routeMath';

export type RunDayOffset = -1 | 0 | 1;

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

/**
 * Mode A — Station-to-Station Search:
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
 * Matches trains by number (exact matches ranked first) or case-insensitive name substring.
 */
export function searchTrainsByQuery(trains: Train[], query: string): Train[] {
  const q = query.trim().toLowerCase();
  if (!q) return trains;

  const exactNum: Train[] = [];
  const prefixNum: Train[] = [];
  const substringMatches: Train[] = [];

  for (const train of trains) {
    const numLower = train.trainNumber.toLowerCase();
    const nameLower = train.name.toLowerCase();

    if (numLower === q) {
      exactNum.push(train);
    } else if (numLower.startsWith(q)) {
      prefixNum.push(train);
    } else if (numLower.includes(q) || nameLower.includes(q)) {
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
