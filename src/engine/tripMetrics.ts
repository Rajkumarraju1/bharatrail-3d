import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import { normalizeTrainNumber } from '../data/timetableOverrides';
import type { LiveCorridorFeedResult, LiveTrainOverride } from '../services/liveRailFeed';
import type { SignalSource, StationEta, TelemetryStatus, Train, TrainTelemetry } from '../types/railway';
import {
  MINUTES_PER_DAY,
  formatMinutesToTime,
  interpolateScheduledState,
  normalizeSimMinutesForTimeline,
  parseTimeToMinutes,
  resolveScheduleTimeline,
} from './routeMath';
import { formatClockTime, type RunDayOffset, type TimeFormat } from './trainSearch';

export interface TripKmProgress {
  originKm: number;
  destKm: number;
  tripTotalKm: number;
  tripElapsedKm: number;
  progressPct: number;
  rawChainageKm: number;
}

/**
 * Returns the corridor chainage km coordinate (`0` for DOWN, `totalDistanceKm` for UP)
 * of a train's own origin stop.
 */
export function getTrainOriginChainageKm(
  train: Pick<Train, 'direction' | 'stops'>,
  corridorTotalDistanceKm: number
): number {
  return (
    train.stops[0]?.distanceKm ?? (train.direction === 'UP' ? corridorTotalDistanceKm : 0)
  );
}

/**
 * Converts a corridor chainage station marker into ascending trip km (`0` at origin → `tripTotalKm` at terminus).
 */
export function computeStopTripKm(
  stopChainageKm: number,
  originChainageKm: number
): number {
  if (!Number.isFinite(stopChainageKm) || !Number.isFinite(originChainageKm)) return 0;
  return Math.max(0, Math.round(Math.abs(stopChainageKm - originChainageKm) * 10) / 10);
}

/**
 * Converts raw corridor chainage (`telemetry.currentKm`) into forward trip elapsed distance and
 * `0% → 100%` progress for both DOWN and UP trains without altering engine/spline coordinates.
 */
export function computeTripKmProgress(
  train: Pick<Train, 'direction' | 'stops'>,
  currentChainageKm: number,
  corridorTotalDistanceKm: number
): TripKmProgress {
  const safeTotal =
    Number.isFinite(corridorTotalDistanceKm) && corridorTotalDistanceKm > 0
      ? corridorTotalDistanceKm
      : 1;
  const originKm = getTrainOriginChainageKm(train, corridorTotalDistanceKm);
  const destKm =
    train.stops[train.stops.length - 1]?.distanceKm ??
    (train.direction === 'UP' ? 0 : safeTotal);
  const tripTotalKm = Math.max(1, Math.abs(destKm - originKm));
  const safeCurrent = Number.isFinite(currentChainageKm) ? currentChainageKm : originKm;
  const tripElapsedKm = Math.min(tripTotalKm, Math.max(0, Math.abs(safeCurrent - originKm)));
  const progressPct = Math.min(100, Math.max(0, (tripElapsedKm / tripTotalKm) * 100));

  return {
    originKm,
    destKm,
    tripTotalKm,
    tripElapsedKm,
    progressPct,
    rawChainageKm: safeCurrent,
  };
}

/**
 * Computes the remaining distance in kilometers between the train's current corridor chainage
 * and a target upcoming station (works uniformly for both DOWN ascending and UP descending runs).
 */
export function computeRemainingStopKm(
  train: Pick<Train, 'stops'> | null | undefined,
  currentChainageKm: number,
  targetStationCode: string | null | undefined,
  corridorStations?: readonly { code: string; distanceKm: number }[]
): number | null {
  if (!targetStationCode || !Number.isFinite(currentChainageKm)) return null;
  const upperTarget = targetStationCode.trim().toUpperCase();
  if (!upperTarget) return null;

  const stop = train?.stops.find((s) => s.stationCode.toUpperCase() === upperTarget);
  const station = corridorStations?.find((s) => s.code.toUpperCase() === upperTarget);
  const targetKm = stop?.distanceKm ?? station?.distanceKm;
  if (targetKm === undefined || !Number.isFinite(targetKm)) return null;

  return Math.max(0, Math.round(Math.abs(targetKm - currentChainageKm) * 10) / 10);
}

export const STATIC_SCHEDULE_PING_ANCHOR_ISO = '2026-01-01T00:00:00.000Z';

function findFeedOverrideForTrain(
  overrides: Readonly<Record<string, LiveTrainOverride>> | undefined,
  trainNumber: string
): LiveTrainOverride | null {
  if (!overrides) return null;
  const direct = overrides[trainNumber] ?? overrides[trainNumber.trim()];
  if (direct) return direct;
  const targetNorm = normalizeTrainNumber(trainNumber);
  if (!targetNorm) return null;
  for (const [key, value] of Object.entries(overrides)) {
    if (
      normalizeTrainNumber(key) === targetNorm ||
      normalizeTrainNumber(value.trainNumber) === targetNorm
    ) {
      return value;
    }
  }
  return null;
}

/**
 * Bridges `/api/rail-feed` (`LIVE CACHE`) overrides into the shared `LiveTrainEnrichment`
 * shape consumed by `resolveDelayAdjustedTrainProgress`, `activeTelemetry`, and `JourneyTimeline`
 * whenever direct browser-side `liveRailwayApi` status is not active.
 */
export function resolveLiveFeedStatusForTrain(params: {
  trainNumber: string;
  directLiveStatus?: LiveTrainEnrichment | null;
  liveFeedStatus?: Pick<
    LiveCorridorFeedResult,
    | 'source'
    | 'provider'
    | 'syncedAtIso'
    | 'trainOverrides'
    | 'notFoundInLiveFeed'
    | 'notFoundTrainNumbers'
  > | null;
  fleetTrainDelayMins?: number;
  fleetTrainLastUpdatedIso?: string | null;
}): LiveTrainEnrichment | null {
  const targetNorm = normalizeTrainNumber(params.trainNumber);
  if (
    params.directLiveStatus &&
    normalizeTrainNumber(params.directLiveStatus.trainNumber) === targetNorm &&
    (params.directLiveStatus.source === 'live' || params.directLiveStatus.notFoundInLiveFeed)
  ) {
    return params.directLiveStatus;
  }

  const isConfirmedNotFoundInFeed = Boolean(
    params.liveFeedStatus?.notFoundTrainNumbers?.some(
      (n) => normalizeTrainNumber(n) === targetNorm
    )
  );

  if (params.liveFeedStatus?.source === 'LIVE CACHE') {
    const feedOverride = findFeedOverrideForTrain(
      params.liveFeedStatus.trainOverrides,
      params.trainNumber
    );
    if (feedOverride) {
      const resolvedDelayMins = Math.max(
        0,
        Math.round(feedOverride.delayMins ?? params.fleetTrainDelayMins ?? 0)
      );
      const statusText =
        feedOverride.statusText ??
        (feedOverride.currentStationCode
          ? `LIVE CACHE · At ${feedOverride.currentStationCode}${resolvedDelayMins > 0 ? ` (Delayed by ${resolvedDelayMins} min)` : ''}`
          : undefined);

      const resolvedOriginCode =
        feedOverride.sourceCode ?? feedOverride.stops?.[0]?.stationCode;

      return {
        trainNumber: feedOverride.trainNumber || params.trainNumber,
        ...(feedOverride.trainName ? { trainName: feedOverride.trainName } : {}),
        ...(feedOverride.trainType ? { trainType: feedOverride.trainType } : {}),
        ...(feedOverride.sourceCode ? { sourceCode: feedOverride.sourceCode } : {}),
        ...(feedOverride.sourceName ? { sourceName: feedOverride.sourceName } : {}),
        ...(feedOverride.destinationCode ? { destinationCode: feedOverride.destinationCode } : {}),
        ...(feedOverride.destinationName ? { destinationName: feedOverride.destinationName } : {}),
        ...(feedOverride.runningDays && feedOverride.runningDays.length > 0
          ? { runningDays: [...feedOverride.runningDays] }
          : {}),
        ...(feedOverride.totalDistanceKm !== undefined
          ? { totalDistanceKm: feedOverride.totalDistanceKm }
          : {}),
        ...(resolvedOriginCode ? { originCode: resolvedOriginCode } : {}),
        stops: feedOverride.stops ?? [],
        journeyDate: feedOverride.startDateIso ?? '',
        delayMinutes: resolvedDelayMins,
        delayMins: resolvedDelayMins,
        ...(feedOverride.currentStationCode
          ? { currentStationCode: feedOverride.currentStationCode }
          : {}),
        ...(feedOverride.currentStationName
          ? { currentStationName: feedOverride.currentStationName }
          : {}),
        ...(feedOverride.nextStationCode ? { nextStationCode: feedOverride.nextStationCode } : {}),
        ...(feedOverride.currentKm !== undefined
          ? { distanceFromOriginKm: feedOverride.currentKm }
          : {}),
        ...(feedOverride.startDateIso ? { runStartDateIso: feedOverride.startDateIso } : {}),
        ...(feedOverride.notStarted ? { notStarted: true } : {}),
        ...(feedOverride.platform ? { platform: feedOverride.platform } : {}),
        ...(statusText ? { statusText, statusMessage: statusText } : {}),
        fetchedAtIso:
          feedOverride.reportedAtIso ??
          params.liveFeedStatus.syncedAtIso ??
          params.fleetTrainLastUpdatedIso ??
          STATIC_SCHEDULE_PING_ANCHOR_ISO,
        status: 'live',
        providerUsed: params.liveFeedStatus.provider ?? 'LIVE CACHE',
        source: 'live',
        fromCache: true,
      };
    }
  }

  if (isConfirmedNotFoundInFeed) {
    return {
      trainNumber: params.trainNumber,
      stops: [],
      journeyDate: '',
      delayMinutes: 0,
      delayMins: 0,
      fetchedAtIso:
        params.liveFeedStatus?.syncedAtIso ??
        params.fleetTrainLastUpdatedIso ??
        STATIC_SCHEDULE_PING_ANCHOR_ISO,
      status: 'error',
      source: 'static',
      notFoundInLiveFeed: true,
      message:
        'Not found in live Indian Railways feed — this train may be renumbered or retired (e.g., 17230 → 20630).',
    };
  }

  return null;
}

/**
 * Resolves the fallback delay applied before `activeLiveStatus`: never erases synced
 * `/api/rail-feed` (`LIVE CACHE`) overrides to `0` when viewing a train in Search mode.
 */
export function resolveSearchFallbackDelayMins(params: {
  isRealTrainActive: boolean;
  fleetBaseDelayMins: number;
  liveFeedSource?: LiveCorridorFeedResult['source'];
}): number {
  if (!params.isRealTrainActive) {
    return params.fleetBaseDelayMins;
  }
  return params.liveFeedSource === 'LIVE CACHE' ? params.fleetBaseDelayMins : 0;
}

/**
 * Merges incoming `/api/rail-feed` sync responses without erasing existing `LIVE CACHE`
 * per-train overrides when a corridor-scope query fails over with `SIMULATION` (e.g., 404).
 */
export function mergeLiveFeedResults(
  prev: LiveCorridorFeedResult,
  next: LiveCorridorFeedResult
): LiveCorridorFeedResult {
  const mergedNotFoundSet = new Set<string>(prev.notFoundTrainNumbers ?? []);
  for (const n of next.notFoundTrainNumbers ?? []) {
    mergedNotFoundSet.add(n);
  }
  if (next.source === 'LIVE CACHE') {
    for (const key of Object.keys(next.trainOverrides)) {
      const normKey = normalizeTrainNumber(key);
      for (const existing of Array.from(mergedNotFoundSet)) {
        if (normalizeTrainNumber(existing) === normKey) {
          mergedNotFoundSet.delete(existing);
        }
      }
    }
    const notFoundList = Array.from(mergedNotFoundSet);
    return {
      ...next,
      ...(notFoundList.length > 0 ? { notFoundTrainNumbers: notFoundList } : {}),
      trainOverrides: {
        ...prev.trainOverrides,
        ...next.trainOverrides,
      },
    };
  }
  const notFoundList = Array.from(mergedNotFoundSet);
  if (prev.source === 'LIVE CACHE' && Object.keys(prev.trainOverrides).length > 0) {
    return {
      ...prev,
      ...(notFoundList.length > 0
        ? {
            notFoundInLiveFeed: next.notFoundInLiveFeed ?? prev.notFoundInLiveFeed,
            notFoundTrainNumbers: notFoundList,
          }
        : {}),
    };
  }
  return {
    ...next,
    ...(notFoundList.length > 0
      ? {
          notFoundInLiveFeed: true,
          notFoundTrainNumbers: notFoundList,
        }
      : {}),
  };
}

/**
 * Resolves a non-ticking `lastUpdated` ISO timestamp for `activeTelemetry`:
 * - Live API responses anchor to `liveFetchedAtIso`.
 * - `SCHEDULE_INTERPOLATED` and `deadZoneActive` freeze to the fleet/schedule anchor
 *   instead of ticking on every animation frame.
 */
export function resolveActiveTelemetryLastUpdated(params: {
  signalSource: SignalSource;
  deadZoneActive: boolean;
  liveFetchedAtIso?: string | null;
  fleetLastUpdatedIso?: string | null;
  fallbackAnchorIso?: string | null;
}): string {
  if (params.liveFetchedAtIso) {
    return params.liveFetchedAtIso;
  }
  if (params.signalSource === 'SCHEDULE_INTERPOLATED') {
    return params.fallbackAnchorIso || STATIC_SCHEDULE_PING_ANCHOR_ISO;
  }
  if (params.deadZoneActive) {
    return (
      params.fleetLastUpdatedIso ||
      params.fallbackAnchorIso ||
      STATIC_SCHEDULE_PING_ANCHOR_ISO
    );
  }
  return (
    params.fleetLastUpdatedIso ||
    params.fallbackAnchorIso ||
    STATIC_SCHEDULE_PING_ANCHOR_ISO
  );
}

/**
 * Resolves the active 3D scene/fleet train so that whenever an active Search/real-train
 * overlay matches a train present inside `sceneTrains` (e.g., stitched `12512` once its
 * 21 segments finish loading), it promotes that train over any temporary proxy train (`20633`).
 */
export function resolvePreferredFleetActiveTrain<T extends Pick<Train, 'trainNumber'>>(
  sceneTrains: readonly T[],
  selectedTrainNumber: string | null | undefined,
  overlayTrainNumber?: string | null | undefined
): T | null {
  if (sceneTrains.length === 0) return null;
  if (overlayTrainNumber) {
    const overlayNorm = normalizeTrainNumber(overlayTrainNumber);
    const exactOverlayTrain = sceneTrains.find(
      (t) => normalizeTrainNumber(t.trainNumber) === overlayNorm
    );
    if (exactOverlayTrain) {
      return exactOverlayTrain;
    }
  }
  if (selectedTrainNumber) {
    const selectedNorm = normalizeTrainNumber(selectedTrainNumber);
    const matched = sceneTrains.find(
      (t) =>
        t.trainNumber === selectedTrainNumber ||
        normalizeTrainNumber(t.trainNumber) === selectedNorm
    );
    if (matched) {
      return matched;
    }
  }
  return sceneTrains[0] ?? null;
}

/**
 * Overrides `[fleetTargetTrainNumber]` in `fleetTelemetryByTrain` with `activeTelemetry`
 * whenever the active HUD/live/real train state diverges from the synthetic fleet snapshot,
 * keeping 3D mesh, Follow Train, and Cab POV synchronized with HUD and JourneyTimeline km.
 */
export function mergeCanvasTelemetryOverride(
  fleetTelemetryByTrain: Readonly<Record<string, TrainTelemetry>>,
  fleetTargetTrainNumber: string | null | undefined,
  activeTrain: Pick<Train, 'trainNumber'> | null | undefined,
  activeTelemetry: TrainTelemetry | undefined
): Record<string, TrainTelemetry> {
  if (!fleetTargetTrainNumber || !activeTrain || !activeTelemetry) {
    return fleetTelemetryByTrain as Record<string, TrainTelemetry>;
  }
  const fleetEntry = fleetTelemetryByTrain[fleetTargetTrainNumber];
  const diverges =
    !fleetEntry ||
    Math.abs(fleetEntry.currentKm - activeTelemetry.currentKm) > 1e-3 ||
    fleetEntry.delayMins !== activeTelemetry.delayMins ||
    fleetEntry.status !== activeTelemetry.status ||
    fleetEntry.signalSource !== activeTelemetry.signalSource;
  if (!diverges) {
    return fleetTelemetryByTrain as Record<string, TrainTelemetry>;
  }
  return {
    ...fleetTelemetryByTrain,
    [fleetTargetTrainNumber]: {
      ...activeTelemetry,
      trainNumber: fleetTargetTrainNumber,
    },
  };
}

export type TrainRunLifecycleState =
  | 'NOT_RUNNING_TODAY'
  | 'PRE_DEPARTURE'
  | 'RUNNING'
  | 'AT_STATION'
  | 'COMPLETED';

export interface TrainOperatingCalendarResult {
  lifecycleState: TrainRunLifecycleState;
  isOperatingToday: boolean;
  todayIstIso: string;
  todayIstWeekday: number;
  activeRunDaysAgo: number | null;
  nextRunDateIso: string | null;
  nextRunLabel: string | null;
}

const IST_OFFSET_MS = 330 * 60 * 1000;
const CALENDAR_WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const CALENDAR_MONTHS_SHORT = [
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

const LIVE_NOT_STARTED_RE = /\b(?:not\s+started|yet\s+to\s+start|has\s+not\s+started)\b/i;

function formatShortCalendarDate(year: number, monthIdx0: number, day: number, weekday: number): {
  iso: string;
  label: string;
} {
  const dd = String(day).padStart(2, '0');
  const mm = String(monthIdx0 + 1).padStart(2, '0');
  const wk = CALENDAR_WEEKDAYS_SHORT[weekday] ?? 'Day';
  const mon = CALENDAR_MONTHS_SHORT[monthIdx0] ?? 'Jan';
  return {
    iso: `${String(year).padStart(4, '0')}-${mm}-${dd}`,
    label: `${wk}, ${dd} ${mon}`,
  };
}

function getIstCalendarDate(date: Date = new Date()): {
  iso: string;
  label: string;
  weekday: number;
  shiftedMs: number;
} {
  const safeMs = Number.isFinite(date.getTime()) ? date.getTime() : Date.now();
  const shiftedMs = safeMs + IST_OFFSET_MS;
  const shifted = new Date(shiftedMs);
  const weekday = shifted.getUTCDay();
  const formatted = formatShortCalendarDate(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    weekday
  );
  return { ...formatted, weekday, shiftedMs };
}

function formatIsoDateShortLabel(isoDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return null;
  const y = Number.parseInt(match[1]!, 10);
  const m = Number.parseInt(match[2]!, 10);
  const d = Number.parseInt(match[3]!, 10);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return formatShortCalendarDate(y, m - 1, d, dt.getUTCDay()).label;
}

function findNextRunningDate(
  runningDays: readonly number[],
  todayShiftedMs: number,
  includeToday = false
): { iso: string; label: string } | null {
  const startOffset = includeToday ? 0 : 1;
  for (let offset = startOffset; offset <= 7; offset++) {
    const dt = new Date(todayShiftedMs + offset * 86_400_000);
    const wk = dt.getUTCDay();
    if (runningDays.includes(wk)) {
      return formatShortCalendarDate(
        dt.getUTCFullYear(),
        dt.getUTCMonth(),
        dt.getUTCDate(),
        wk
      );
    }
  }
  return null;
}

function parseIsoCalendarParts(isoDate: string | null | undefined): {
  year: number;
  month: number;
  day: number;
} | null {
  if (!isoDate) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function addDaysToIsoDate(
  isoDate: string | null | undefined,
  dayOffset: number
): { iso: string; monthShort: string; dayPadded: string; weekdayShort: string } | null {
  const parts = parseIsoCalendarParts(isoDate);
  if (!parts) return null;
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + Math.trunc(dayOffset)));
  const year = dt.getUTCFullYear();
  const monthIdx0 = dt.getUTCMonth();
  const day = dt.getUTCDate();
  const weekday = dt.getUTCDay();
  const dayPadded = String(day).padStart(2, '0');
  const monthPadded = String(monthIdx0 + 1).padStart(2, '0');
  return {
    iso: `${String(year).padStart(4, '0')}-${monthPadded}-${dayPadded}`,
    monthShort: CALENDAR_MONTHS_SHORT[monthIdx0] ?? 'Jan',
    dayPadded,
    weekdayShort: CALENDAR_WEEKDAYS_SHORT[weekday] ?? 'Day',
  };
}

/**
 * Resolves the IST (`YYYY-MM-DD`) run start date corresponding to the user's selected
 * `RunDayOffset` (`-1` Yesterday, `0` Today, `+1` Tomorrow).
 */
export function getRunStartDateIsoForOffset(
  istNowDate: Date = new Date(),
  runDayOffset: RunDayOffset = 0
): string {
  const today = getIstCalendarDate(istNowDate);
  const target = new Date(today.shiftedMs + runDayOffset * 86_400_000);
  return formatShortCalendarDate(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    target.getUTCDate(),
    target.getUTCDay()
  ).iso;
}

/**
 * Gates a live rake payload against the user's selected `RunDayOffset` (`Yesterday / Today / Tomorrow`)
 * so an older live rake (e.g. yesterday's Day-2 rake currently at PNU) never bleeds its live
 * position, delay, or platform into Today's or Tomorrow's un-started run.
 *
 * - Exact date match (`liveStartIso === selectedDateIso`): returns `liveStatus`.
 * - Older live rake (`liveStartIso < selectedDateIso`): returns `null`.
 * - Future rolled live date (`liveStartIso > selectedDateIso`): allowed only on `selectedRunDay === 0`
 *   so `evaluateTrainOperatingCalendar` preserves completed-today (`17238`) vs off-day (`22856`) handling.
 * - `notFoundInLiveFeed` / non-live notices pass through unchanged.
 */
export function filterLiveStatusForSelectedRunDay(params: {
  liveStatus?: LiveTrainEnrichment | null;
  selectedRunDay?: RunDayOffset;
  istNowDate?: Date;
}): LiveTrainEnrichment | null {
  const { liveStatus, selectedRunDay, istNowDate = new Date() } = params;
  if (!liveStatus) return null;
  if (liveStatus.notFoundInLiveFeed || liveStatus.source !== 'live') {
    return liveStatus;
  }
  if (selectedRunDay === undefined) {
    return liveStatus;
  }

  const selectedDateIso = getRunStartDateIsoForOffset(istNowDate, selectedRunDay);
  const liveStartIso = (liveStatus.runStartDateIso ?? liveStatus.journeyDate ?? '').trim();
  const hasValidLiveDate = /^\d{4}-\d{2}-\d{2}$/.test(liveStartIso);

  if (hasValidLiveDate) {
    if (liveStartIso === selectedDateIso) {
      return liveStatus;
    }
    if (liveStartIso < selectedDateIso) {
      return null;
    }
    return selectedRunDay === 0 ? liveStatus : null;
  }

  return selectedRunDay === 0 ? liveStatus : null;
}

export interface TimelineDayDivider {
  dayNumber: number;
  dayOffset: number;
  dateIso: string | null;
  label: string;
}

/**
 * Formats a subtle journey-day separator label derived from the selected run start date
 * and 0-based stop day offset (e.g., `"Day 2 · Jan 02, Sat"`).
 */
export function formatJourneyDayDividerLabel(
  runStartDateIso: string | null | undefined,
  dayOffset: number
): string {
  const safeOffset = Math.max(0, Math.floor(dayOffset));
  const dayNumber = safeOffset + 1;
  const shifted = addDaysToIsoDate(runStartDateIso, safeOffset);
  if (!shifted) {
    return `Day ${dayNumber}`;
  }
  return `Day ${dayNumber} · ${shifted.monthShort} ${shifted.dayPadded}, ${shifted.weekdayShort}`;
}

/**
 * Computes a map from `timelineStops` index -> `TimelineDayDivider` for every stop where the
 * journey crosses into a new calendar day (Day 2, Day 3, ...), immune to delay jitter on
 * intermediate passing stops.
 */
export function computeTimelineDayDividers(
  timelineStops: readonly StationEta[],
  runStartDateIso?: string | null
): Map<number, TimelineDayDivider> {
  const dividers = new Map<number, TimelineDayDivider>();
  if (timelineStops.length === 0) return dividers;

  let firstAnchor = 0;
  for (const eta of timelineStops) {
    const raw = eta.scheduledDep ?? eta.scheduledArr ?? eta.estimatedDep ?? eta.estimatedArr;
    if (raw) {
      firstAnchor = parseTimeToMinutes(raw);
      break;
    }
  }

  const monotonicSched = buildMonotonicEtaScheduleMinutes(timelineStops, firstAnchor);
  const stopRefMins: Array<number | null> = monotonicSched.map(
    (m) => m.arrMins ?? m.depMins ?? null
  );

  // Interpolate intermediate passing stops (no scheduled times) between surrounding scheduled stops
  for (let i = 0; i < timelineStops.length; i++) {
    if (stopRefMins[i] !== null) continue;
    let prevIdx = i - 1;
    while (prevIdx >= 0 && stopRefMins[prevIdx] === null) prevIdx--;
    let nextIdx = i + 1;
    while (nextIdx < timelineStops.length && stopRefMins[nextIdx] === null) nextIdx++;

    if (prevIdx >= 0 && nextIdx < timelineStops.length) {
      const prevMins = monotonicSched[prevIdx]!.depMins ?? stopRefMins[prevIdx]!;
      const nextMins = monotonicSched[nextIdx]!.arrMins ?? stopRefMins[nextIdx]!;
      const prevKm = timelineStops[prevIdx]!.distanceKm;
      const nextKm = timelineStops[nextIdx]!.distanceKm;
      const spanKm = Math.abs(nextKm - prevKm);
      const frac =
        spanKm > 1e-4
          ? Math.min(1, Math.max(0, Math.abs(timelineStops[i]!.distanceKm - prevKm) / spanKm))
          : (i - prevIdx) / (nextIdx - prevIdx);
      stopRefMins[i] = prevMins + frac * Math.max(0, nextMins - prevMins);
    } else if (prevIdx >= 0) {
      stopRefMins[i] = stopRefMins[prevIdx]!;
    } else if (nextIdx < timelineStops.length) {
      stopRefMins[i] = stopRefMins[nextIdx]!;
    }
  }

  let prevDayOffset = 0;
  for (let i = 0; i < timelineStops.length; i++) {
    const mins = stopRefMins[i] ?? null;
    const dayOffset =
      mins !== null ? Math.max(prevDayOffset, Math.floor(mins / MINUTES_PER_DAY)) : prevDayOffset;
    if (i > 0 && dayOffset > prevDayOffset) {
      const shifted = addDaysToIsoDate(runStartDateIso, dayOffset);
      dividers.set(i, {
        dayNumber: dayOffset + 1,
        dayOffset,
        dateIso: shifted?.iso ?? null,
        label: formatJourneyDayDividerLabel(runStartDateIso, dayOffset),
      });
    }
    prevDayOffset = dayOffset;
  }

  return dividers;
}

/**
 * Evaluates a train's calendar operating state in IST (UTC+05:30), combining upstream live
 * future-start / not-started signals with multi-day-aware `runningDays` checks (`daysAgo in [0..5]`)
 * so off-day weekly/bi-weekly trains stay `NOT_RUNNING_TODAY` while overnight/multi-day trains
 * that started on an earlier valid weekday remain legitimately active.
 *
 * When `selectedRunDay` (`-1` Yesterday / `0` Today / `+1` Tomorrow) is provided, evaluates the
 * exact selected run-start date without folding Day-1 pre-departure into Day 2.
 */
export function evaluateTrainOperatingCalendar(
  train: Pick<Train, 'trainNumber' | 'stops' | 'runningDays'>,
  istNowDate: Date = new Date(),
  simMinutes: number = 0,
  liveStatus?: LiveTrainEnrichment | null,
  delayMins = 0,
  selectedRunDay?: RunDayOffset
): TrainOperatingCalendarResult {
  const today = getIstCalendarDate(istNowDate);
  const safeDelay = Math.max(0, Math.round(delayMins || 0));
  const normSimClock = ((simMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const normNum = normalizeTrainNumber(train.trainNumber);
  const effectiveLive = filterLiveStatusForSelectedRunDay({
    liveStatus,
    selectedRunDay,
    istNowDate,
  });
  const liveMatches = Boolean(
    effectiveLive &&
      effectiveLive.source === 'live' &&
      normalizeTrainNumber(effectiveLive.trainNumber) === normNum
  );

  const rd = train.runningDays;
  const isNonDaily = Array.isArray(rd) && rd.length > 0 && rd.length < 7;
  const explicitlyOperatesToday = Array.isArray(rd) && rd.length > 0 && rd.includes(today.weekday);
  const resolved = train.stops.length > 0 ? resolveScheduleTimeline(train.stops) : [];
  const firstDep = resolved[0]?.depMinutes ?? resolved[0]?.arrMinutes ?? 0;
  const lastArr = resolved[resolved.length - 1]?.arrMinutes ?? firstDep;

  // Explicit run-start-day evaluation (Yesterday = -1, Today = 0, Tomorrow = +1)
  if (selectedRunDay !== undefined) {
    const selectedShiftedMs = today.shiftedMs + selectedRunDay * 86_400_000;
    const selectedDt = new Date(selectedShiftedMs);
    const selectedWeekday = selectedDt.getUTCDay();
    const selectedFmt = formatShortCalendarDate(
      selectedDt.getUTCFullYear(),
      selectedDt.getUTCMonth(),
      selectedDt.getUTCDate(),
      selectedWeekday
    );
    const selectedRunElapsedMins = normSimClock - selectedRunDay * MINUTES_PER_DAY;
    const upstreamStartIso = liveMatches ? effectiveLive?.runStartDateIso?.trim() : undefined;

    if (
      upstreamStartIso &&
      /^\d{4}-\d{2}-\d{2}$/.test(upstreamStartIso) &&
      upstreamStartIso > selectedFmt.iso
    ) {
      const nextLabel = formatIsoDateShortLabel(upstreamStartIso) ?? upstreamStartIso;
      const operatesOnSelectedDay =
        Array.isArray(rd) && rd.length > 0 ? rd.includes(selectedWeekday) : true;
      if (
        selectedRunDay === 0 &&
        operatesOnSelectedDay &&
        resolved.length >= 2 &&
        selectedRunElapsedMins >= lastArr + safeDelay
      ) {
        return {
          lifecycleState: 'COMPLETED',
          isOperatingToday: true,
          todayIstIso: today.iso,
          todayIstWeekday: today.weekday,
          activeRunDaysAgo: 0,
          nextRunDateIso: upstreamStartIso,
          nextRunLabel: nextLabel,
        };
      }
      return {
        lifecycleState: 'NOT_RUNNING_TODAY',
        isOperatingToday: false,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: null,
        nextRunDateIso: upstreamStartIso,
        nextRunLabel: nextLabel,
      };
    }

    if (isNonDaily && !rd.includes(selectedWeekday)) {
      const next = findNextRunningDate(rd, selectedShiftedMs, false);
      return {
        lifecycleState: 'NOT_RUNNING_TODAY',
        isOperatingToday: false,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: null,
        nextRunDateIso: next?.iso ?? null,
        nextRunLabel: next?.label ?? null,
      };
    }

    const liveNotStarted = Boolean(
      liveMatches &&
        (effectiveLive?.notStarted ||
          (effectiveLive?.statusText && LIVE_NOT_STARTED_RE.test(effectiveLive.statusText)))
    );
    const isStaleYesterdayNotStarted =
      selectedRunDay === -1 && selectedRunElapsedMins > firstDep + safeDelay + 120;
    if (liveNotStarted && !isStaleYesterdayNotStarted) {
      return {
        lifecycleState: 'PRE_DEPARTURE',
        isOperatingToday: true,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: selectedRunDay === -1 ? 1 : 0,
        nextRunDateIso: selectedFmt.iso,
        nextRunLabel: selectedFmt.label,
      };
    }

    const originCode = train.stops[0]?.stationCode?.trim().toUpperCase();
    const destCode = train.stops[train.stops.length - 1]?.stationCode?.trim().toUpperCase();
    const liveCurCode = liveMatches
      ? effectiveLive?.currentStationCode?.trim().toUpperCase()
      : undefined;
    const liveNextCode = liveMatches
      ? effectiveLive?.nextStationCode?.trim().toUpperCase()
      : undefined;
    const originLiveStop =
      liveMatches && originCode
        ? effectiveLive?.stops.find((s) => s.stationCode.trim().toUpperCase() === originCode)
        : undefined;
    const liveConfirmsDepartedOnSelectedDate = Boolean(
      liveMatches &&
        (!upstreamStartIso || upstreamStartIso === selectedFmt.iso) &&
        ((liveCurCode && originCode && liveCurCode !== originCode) ||
          (typeof effectiveLive?.distanceFromOriginKm === 'number' &&
            Number.isFinite(effectiveLive.distanceFromOriginKm) &&
            effectiveLive.distanceFromOriginKm > 0.25) ||
          Boolean(originLiveStop?.actualDep))
    );

    if (selectedRunElapsedMins < firstDep + safeDelay && !liveConfirmsDepartedOnSelectedDate) {
      return {
        lifecycleState: 'PRE_DEPARTURE',
        isOperatingToday: true,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: selectedRunDay === -1 ? 1 : 0,
        nextRunDateIso: selectedFmt.iso,
        nextRunLabel: selectedFmt.label,
      };
    }

    const liveConfirmsStillEnRoute = Boolean(
      liveMatches &&
        (!upstreamStartIso || upstreamStartIso === selectedFmt.iso) &&
        ((liveNextCode && (!destCode || liveCurCode !== destCode)) ||
          (liveCurCode && destCode && liveCurCode !== destCode))
    );

    if (selectedRunElapsedMins >= lastArr + safeDelay && !liveConfirmsStillEnRoute) {
      const next = findNextRunningDate(
        Array.isArray(rd) && rd.length > 0 ? rd : [0, 1, 2, 3, 4, 5, 6],
        selectedShiftedMs,
        false
      );
      return {
        lifecycleState: 'COMPLETED',
        isOperatingToday: true,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: selectedRunDay === -1 ? 1 : 0,
        nextRunDateIso: next?.iso ?? null,
        nextRunLabel: next?.label ?? null,
      };
    }

    return {
      lifecycleState: 'RUNNING',
      isOperatingToday: true,
      todayIstIso: today.iso,
      todayIstWeekday: today.weekday,
      activeRunDaysAgo: selectedRunDay === -1 ? 1 : 0,
      nextRunDateIso: null,
      nextRunLabel: null,
    };
  }

  // 1. Live payload references a future run start date (e.g., 22856's 04 Jan run on 01 Jan,
  //    or 17238 after its Friday 16:30 -> 20:55 run already finished and RailRadar rolled to 04 Jan).
  const upstreamStartIso = liveMatches ? effectiveLive?.runStartDateIso?.trim() : undefined;
  if (upstreamStartIso && /^\d{4}-\d{2}-\d{2}$/.test(upstreamStartIso) && upstreamStartIso > today.iso) {
    const nextLabel = formatIsoDateShortLabel(upstreamStartIso) ?? upstreamStartIso;
    const completedTodayWindow =
      explicitlyOperatesToday &&
      resolved.length >= 2 &&
      normSimClock >= lastArr + safeDelay;
    if (completedTodayWindow) {
      return {
        lifecycleState: 'COMPLETED',
        isOperatingToday: true,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: 0,
        nextRunDateIso: upstreamStartIso,
        nextRunLabel: nextLabel,
      };
    }
    return {
      lifecycleState: 'NOT_RUNNING_TODAY',
      isOperatingToday: false,
      todayIstIso: today.iso,
      todayIstWeekday: today.weekday,
      activeRunDaysAgo: null,
      nextRunDateIso: upstreamStartIso,
      nextRunLabel: nextLabel,
    };
  }

  const liveNotStarted = Boolean(
    liveMatches &&
      (liveStatus?.notStarted ||
        (liveStatus?.statusText && LIVE_NOT_STARTED_RE.test(liveStatus.statusText)))
  );

  // 2. Live payload explicitly reports "Not started" / "Yet to start"
  if (liveNotStarted) {
    if (isNonDaily && !rd.includes(today.weekday)) {
      const next = findNextRunningDate(rd, today.shiftedMs, false);
      return {
        lifecycleState: 'NOT_RUNNING_TODAY',
        isOperatingToday: false,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: null,
        nextRunDateIso: next?.iso ?? null,
        nextRunLabel: next?.label ?? null,
      };
    }
    return {
      lifecycleState: 'PRE_DEPARTURE',
      isOperatingToday: true,
      todayIstIso: today.iso,
      todayIstWeekday: today.weekday,
      activeRunDaysAgo: 0,
      nextRunDateIso: today.iso,
      nextRunLabel: today.label,
    };
  }

  // 3. Multi-day-aware runningDays check (daysAgo in 0..5)
  if (isNonDaily) {
    const originCode = train.stops[0]?.stationCode?.trim().toUpperCase();
    const liveCurCode = liveMatches ? liveStatus?.currentStationCode?.trim().toUpperCase() : undefined;
    const liveConfirmsActiveMovingRun = Boolean(
      liveMatches &&
        (!upstreamStartIso || upstreamStartIso <= today.iso) &&
        ((liveCurCode && originCode && liveCurCode !== originCode) ||
          (typeof liveStatus?.distanceFromOriginKm === 'number' &&
            Number.isFinite(liveStatus.distanceFromOriginKm) &&
            liveStatus.distanceFromOriginKm > 0.25))
    );

    let completedToday = false;
    for (let daysAgo = 0; daysAgo <= 5; daysAgo++) {
      const depWeekday = (((today.weekday - daysAgo) % 7) + 7) % 7;
      if (!rd.includes(depWeekday)) continue;
      const elapsedOnRun = daysAgo * MINUTES_PER_DAY + normSimClock;
      if (daysAgo === 0) {
        if (elapsedOnRun < firstDep + safeDelay) {
          return {
            lifecycleState: 'PRE_DEPARTURE',
            isOperatingToday: true,
            todayIstIso: today.iso,
            todayIstWeekday: today.weekday,
            activeRunDaysAgo: 0,
            nextRunDateIso: today.iso,
            nextRunLabel: today.label,
          };
        }
        if (elapsedOnRun <= lastArr + safeDelay) {
          return {
            lifecycleState: 'RUNNING',
            isOperatingToday: true,
            todayIstIso: today.iso,
            todayIstWeekday: today.weekday,
            activeRunDaysAgo: 0,
            nextRunDateIso: today.iso,
            nextRunLabel: today.label,
          };
        }
        completedToday = true;
      } else if (elapsedOnRun >= firstDep && elapsedOnRun <= lastArr + safeDelay) {
        return {
          lifecycleState: 'RUNNING',
          isOperatingToday: true,
          todayIstIso: today.iso,
          todayIstWeekday: today.weekday,
          activeRunDaysAgo: daysAgo,
          nextRunDateIso: null,
          nextRunLabel: null,
        };
      }
    }

    if (completedToday && !liveConfirmsActiveMovingRun) {
      const next = findNextRunningDate(rd, today.shiftedMs, false);
      return {
        lifecycleState: 'COMPLETED',
        isOperatingToday: true,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: 0,
        nextRunDateIso: next?.iso ?? null,
        nextRunLabel: next?.label ?? null,
      };
    }

    if (!liveConfirmsActiveMovingRun) {
      const next = findNextRunningDate(rd, today.shiftedMs, false);
      return {
        lifecycleState: 'NOT_RUNNING_TODAY',
        isOperatingToday: false,
        todayIstIso: today.iso,
        todayIstWeekday: today.weekday,
        activeRunDaysAgo: null,
        nextRunDateIso: next?.iso ?? null,
        nextRunLabel: next?.label ?? null,
      };
    }
  }

  // 4. Daily train or live-confirmed active run
  const normTimelineSim = resolved.length > 0 ? normalizeSimMinutesForTimeline(resolved, normSimClock) : normSimClock;
  if (normTimelineSim < firstDep + safeDelay) {
    return {
      lifecycleState: 'PRE_DEPARTURE',
      isOperatingToday: true,
      todayIstIso: today.iso,
      todayIstWeekday: today.weekday,
      activeRunDaysAgo: 0,
      nextRunDateIso: today.iso,
      nextRunLabel: today.label,
    };
  }
  if (normTimelineSim >= lastArr + safeDelay) {
    const next = findNextRunningDate([0, 1, 2, 3, 4, 5, 6], today.shiftedMs, false);
    return {
      lifecycleState: 'COMPLETED',
      isOperatingToday: true,
      todayIstIso: today.iso,
      todayIstWeekday: today.weekday,
      activeRunDaysAgo: 0,
      nextRunDateIso: next?.iso ?? null,
      nextRunLabel: next?.label ?? null,
    };
  }
  return {
    lifecycleState: 'RUNNING',
    isOperatingToday: true,
    todayIstIso: today.iso,
    todayIstWeekday: today.weekday,
    activeRunDaysAgo: 0,
    nextRunDateIso: null,
    nextRunLabel: null,
  };
}

export interface TimelineStatusBadge {
  kind:
    | 'legacy_not_in_live'
    | 'live'
    | 'not_running'
    | 'pre_departure'
    | 'schedule_delayed'
    | 'schedule_fallback'
    | 'sim_delayed'
    | 'sim_ontime';
  label: string;
  title: string;
}

/**
 * Resolves the JourneyTimeline header status pill consistently across live API,
 * legacy/not-found feed misses, calendar non-operating days, pre-departure runs,
 * CORRIDOR FLEET simulation (`GPS` / `CELL_TOWER`), and schedule fallback states.
 */
export function resolveTimelineStatusBadge(params: {
  liveMatchesTrain: boolean;
  liveStatus?: LiveTrainEnrichment | null;
  delayMins: number;
  signalSource?: SignalSource;
  lifecycleState?: TrainRunLifecycleState;
  nextRunLabel?: string | null;
  originCode?: string | null;
  scheduledDep?: string | null;
  timeFormat?: TimeFormat;
}): TimelineStatusBadge {
  if (params.liveMatchesTrain && params.liveStatus?.notFoundInLiveFeed) {
    return {
      kind: 'legacy_not_in_live',
      label: 'Legacy / Not in Live Feed',
      title:
        params.liveStatus.message ??
        'Not found in live Indian Railways feed — this train may be renumbered or retired (e.g., 17230 → 20630).',
    };
  }
  if (params.lifecycleState === 'NOT_RUNNING_TODAY') {
    return {
      kind: 'not_running',
      label: params.nextRunLabel
        ? `Not running today · Next ${params.nextRunLabel}`
        : 'Not running today',
      title: params.nextRunLabel
        ? `This train does not operate today. Next scheduled departure: ${params.nextRunLabel}.`
        : 'This train does not operate today.',
    };
  }
  if (params.lifecycleState === 'COMPLETED') {
    return {
      kind: 'sim_ontime',
      label: params.nextRunLabel
        ? `Completed today · Next ${params.nextRunLabel}`
        : 'Completed today',
      title: params.nextRunLabel
        ? `Today's run has completed at its destination. Next scheduled departure: ${params.nextRunLabel}.`
        : "Today's run has completed at its destination.",
    };
  }
  const hasLiveActiveNotUnstarted = Boolean(
    params.liveMatchesTrain &&
      params.liveStatus?.source === 'live' &&
      !params.liveStatus.notStarted
  );
  if (params.lifecycleState === 'PRE_DEPARTURE' && !hasLiveActiveNotUnstarted) {
    const cleanOrigin = params.originCode?.trim().toUpperCase() || '';
    const depDisplay = params.scheduledDep
      ? formatClockTime(params.scheduledDep, params.timeFormat ?? '12h')
      : null;
    const label =
      cleanOrigin && depDisplay
        ? `Yet to start · Departs ${cleanOrigin} at ${depDisplay}`
        : cleanOrigin
          ? `Yet to start · Origin ${cleanOrigin}`
          : 'Yet to start';
    return {
      kind: 'pre_departure',
      label,
      title:
        cleanOrigin && depDisplay
          ? `Scheduled to depart ${cleanOrigin} at ${depDisplay}. Live tracking activates once this run begins.`
          : 'This run has not started yet.',
    };
  }
  const safeDelay = Math.max(0, Math.round(params.delayMins || 0));
  if (params.liveMatchesTrain && params.liveStatus?.source === 'live') {
    const cur = params.liveStatus.currentStationCode?.trim().toUpperCase();
    const pf = params.liveStatus.platform?.trim();
    return {
      kind: 'live',
      label: `${cur ? `At ${cur} · ` : ''}${safeDelay > 0 ? `Delayed by ${safeDelay} min` : 'On Time Live'}${pf ? ` · PF ${pf}` : ''}`,
      title: params.liveStatus.statusText ?? 'Live railway status synced',
    };
  }
  if (params.signalSource && params.signalSource !== 'SCHEDULE_INTERPOLATED') {
    if (safeDelay > 0) {
      return {
        kind: 'sim_delayed',
        label: `Sim · Delayed by ${safeDelay} min`,
        title: `Corridor telemetry simulation (${params.signalSource}) running delayed by ${safeDelay} min`,
      };
    }
    return {
      kind: 'sim_ontime',
      label: 'Sim · On Time',
      title: `Corridor telemetry simulation (${params.signalSource}) running on time`,
    };
  }
  if (safeDelay > 0) {
    return {
      kind: 'schedule_delayed',
      label: `Schedule Est · Delayed by ${safeDelay} min`,
      title: `Schedule-interpolated estimate delayed by ${safeDelay} min`,
    };
  }
  return {
    kind: 'schedule_fallback',
    label: 'Schedule Est (no live delay)',
    title: 'Live delay/position unavailable; showing static schedule estimates',
  };
}

export interface DelayAdjustedProgressResult {
  currentKm: number;
  speedKmph: number;
  status: TelemetryStatus;
  currentStationCode: string | null;
  currentPlatform: number | null;
  nextStationCode: string | null;
  nextStationPlatform: number | null;
  nextStationEtaMins: number | null;
  delayMins: number;
  hasLiveDelay: boolean;
  livePositionApplied: boolean;
  lifecycleState: TrainRunLifecycleState;
  nextRunDateIso?: string | null;
  nextRunLabel?: string | null;
}

const LIVE_AT_STATION_STATUS_RE =
  /\b(?:at[\s-]station|halted|not\s+started|yet\s+to\s+start|scheduled)\b/i;
const LIVE_CROSSED_STATUS_RE = /\b(?:crossed|departed|left|passed)\b/i;

function parseShortOfDistanceHint(
  statusText: string | undefined,
  stops: Train['stops']
): { targetIdx: number; shortKm: number; kind: 'BEFORE' | 'AFTER' } | null {
  if (!statusText) return null;
  const beforeMatch = statusText.match(
    /(\d+(?:\.\d+)?)\s*kms?\s*(?:short\s+of|before|prior\s+to|to\s+reach|to|approaching)\s+([A-Z]{2,5})\b/i
  );
  if (beforeMatch?.[1] && beforeMatch?.[2]) {
    const code = beforeMatch[2].toUpperCase();
    const targetIdx = stops.findIndex((s) => s.stationCode.toUpperCase() === code);
    const shortKm = Number.parseFloat(beforeMatch[1]);
    if (targetIdx >= 0 && Number.isFinite(shortKm) && shortKm > 0) {
      return { targetIdx, shortKm, kind: 'BEFORE' };
    }
  }
  const crossedMatch = statusText.match(
    /(?:crossed|departed|left|passed)\s+([A-Z]{2,5})\b/i
  );
  if (crossedMatch?.[1]) {
    const code = crossedMatch[1].toUpperCase();
    const targetIdx = stops.findIndex((s) => s.stationCode.toUpperCase() === code);
    if (targetIdx >= 0) {
      return { targetIdx, shortKm: 0, kind: 'AFTER' };
    }
  }
  return null;
}

function clampBetweenStops(
  candidateKm: number,
  aKm: number,
  bKm: number,
  isDescending: boolean,
  marginKm = 0.6
): number {
  if (isDescending) {
    // Travel goes high km -> low km (aKm > bKm)
    const high = Math.max(aKm, bKm) - marginKm;
    const low = Math.min(aKm, bKm) + marginKm;
    if (low >= high) return (aKm + bKm) * 0.5;
    return Math.min(high, Math.max(low, candidateKm));
  }
  const low = Math.min(aKm, bKm) + marginKm;
  const high = Math.max(aKm, bKm) - marginKm;
  if (low >= high) return (aKm + bKm) * 0.5;
  return Math.min(high, Math.max(low, candidateKm));
}

export interface LiveProgressStationContext {
  corridorStations?: readonly {
    code: string;
    distanceKm: number;
    lat?: number;
    lng?: number;
  }[];
  stationIndex?: Readonly<Record<string, { lat?: number; lng?: number }>> | null;
  nowDate?: Date;
  selectedRunDay?: RunDayOffset;
}

function interpolateTimelineAtElapsedMins(
  train: Train,
  resolved: ReturnType<typeof resolveScheduleTimeline>,
  elapsedEvalMins: number,
  totalDistanceKm: number
): ReturnType<typeof interpolateScheduledState> {
  const first = resolved[0];
  const last = resolved[resolved.length - 1];
  if (!first || !last) {
    return interpolateScheduledState(train, elapsedEvalMins, totalDistanceKm);
  }
  const second = resolved[1] ?? null;

  if (elapsedEvalMins <= first.depMinutes) {
    return {
      currentKm: first.distanceKm,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: first.stationCode,
      currentPlatform: first.platform ?? null,
      nextStationCode: second?.stationCode ?? null,
      nextStationPlatform: second?.platform ?? null,
      nextStationEtaMins: second
        ? Math.max(1, Math.round(second.arrMinutes - elapsedEvalMins))
        : null,
      progressRatio: 0,
    };
  }

  if (elapsedEvalMins >= last.arrMinutes) {
    return {
      currentKm: last.distanceKm,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: last.stationCode,
      currentPlatform: last.platform ?? null,
      nextStationCode: null,
      nextStationPlatform: null,
      nextStationEtaMins: null,
      progressRatio: 1,
    };
  }

  const tripSpanKm = Math.max(1, Math.abs(last.distanceKm - first.distanceKm));

  for (let i = 0; i < resolved.length; i++) {
    const cur = resolved[i]!;
    const next = resolved[i + 1] ?? null;
    if (elapsedEvalMins >= cur.arrMinutes && elapsedEvalMins <= cur.depMinutes) {
      return {
        currentKm: cur.distanceKm,
        speedKmph: 0,
        status: 'HALTED',
        currentStationCode: cur.stationCode,
        currentPlatform: cur.platform ?? null,
        nextStationCode: next?.stationCode ?? null,
        nextStationPlatform: next?.platform ?? null,
        nextStationEtaMins: next
          ? Math.max(1, Math.round(next.arrMinutes - elapsedEvalMins))
          : null,
        progressRatio: Math.min(1, Math.max(0, Math.abs(cur.distanceKm - first.distanceKm) / tripSpanKm)),
      };
    }
    if (next && elapsedEvalMins > cur.depMinutes && elapsedEvalMins < next.arrMinutes) {
      const legMins = Math.max(1, next.arrMinutes - cur.depMinutes);
      const ratio = Math.min(1, Math.max(0, (elapsedEvalMins - cur.depMinutes) / legMins));
      const currentKm = cur.distanceKm + ratio * (next.distanceKm - cur.distanceKm);
      const legKm = Math.abs(next.distanceKm - cur.distanceKm);
      const speedKmph = Math.round((legKm / (legMins / 60)) * 10) / 10;
      return {
        currentKm,
        speedKmph,
        status: 'RUNNING',
        currentStationCode: null,
        currentPlatform: null,
        nextStationCode: next.stationCode,
        nextStationPlatform: next.platform ?? null,
        nextStationEtaMins: Math.max(1, Math.round(next.arrMinutes - elapsedEvalMins)),
        progressRatio: Math.min(1, Math.max(0, Math.abs(currentKm - first.distanceKm) / tripSpanKm)),
      };
    }
  }

  return interpolateScheduledState(train, elapsedEvalMins, totalDistanceKm);
}

function lookupStationLatLng(
  code: string,
  stationContext?: LiveProgressStationContext
): { lat: number; lng: number } | null {
  const upper = code.trim().toUpperCase();
  if (!upper || !stationContext) return null;
  const idxEntry = stationContext.stationIndex?.[upper];
  if (
    idxEntry &&
    typeof idxEntry.lat === 'number' &&
    Number.isFinite(idxEntry.lat) &&
    typeof idxEntry.lng === 'number' &&
    Number.isFinite(idxEntry.lng)
  ) {
    return { lat: idxEntry.lat, lng: idxEntry.lng };
  }
  const corrEntry = stationContext.corridorStations?.find(
    (s) => s.code.trim().toUpperCase() === upper
  );
  if (
    corrEntry &&
    typeof corrEntry.lat === 'number' &&
    Number.isFinite(corrEntry.lat) &&
    typeof corrEntry.lng === 'number' &&
    Number.isFinite(corrEntry.lng)
  ) {
    return { lat: corrEntry.lat, lng: corrEntry.lng };
  }
  return null;
}

function projectLatLngOntoSegment(
  cur: { lat: number; lng: number },
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): { t: number; perpDeg: number } | null {
  const cosLat = Math.cos((((a.lat + b.lat) * 0.5) * Math.PI) / 180);
  const dx = (b.lng - a.lng) * cosLat;
  const dy = b.lat - a.lat;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return null;
  const px = (cur.lng - a.lng) * cosLat;
  const py = cur.lat - a.lat;
  const t = (px * dx + py * dy) / lenSq;
  const perpDeg = Math.hypot(px - t * dx, py - t * dy);
  return { t, perpDeg };
}

/**
 * Resolves a train's active track progress (`currentKm`, speed, halt state, next station, ETA)
 * accounting for active live delay (`simMinutes - delayMins`) and live tracker station/distance
 * anchors so downstream stations are not falsely passed and remaining distance stays consistent.
 */
export function resolveDelayAdjustedTrainProgress(
  train: Train,
  simMinutes: number,
  fallbackDelayMins: number,
  totalDistanceKm: number,
  liveStatus?: LiveTrainEnrichment | null,
  stationContext?: LiveProgressStationContext
): DelayAdjustedProgressResult {
  const normNum = normalizeTrainNumber(train.trainNumber);
  const selectedRunDay = stationContext?.selectedRunDay;
  const effectiveLiveStatus = filterLiveStatusForSelectedRunDay({
    liveStatus,
    selectedRunDay,
    istNowDate: stationContext?.nowDate,
  });
  const liveWasGatedOut = Boolean(
    liveStatus &&
      liveStatus.source === 'live' &&
      normalizeTrainNumber(liveStatus.trainNumber) === normNum &&
      !effectiveLiveStatus
  );
  const liveMatches = Boolean(
    effectiveLiveStatus &&
      effectiveLiveStatus.source === 'live' &&
      normalizeTrainNumber(effectiveLiveStatus.trainNumber) === normNum
  );
  const delayMins = liveMatches
    ? Math.max(0, Math.round(effectiveLiveStatus!.delayMinutes ?? 0))
    : liveWasGatedOut
      ? 0
      : Math.max(0, Math.round(fallbackDelayMins || 0));

  const calendar = evaluateTrainOperatingCalendar(
    train,
    stationContext?.nowDate ?? new Date(),
    simMinutes,
    effectiveLiveStatus,
    delayMins,
    selectedRunDay
  );
  const firstStop = train.stops[0];
  const secondStop = train.stops[1] ?? null;
  const lastStop = train.stops[train.stops.length - 1];

  if (calendar.lifecycleState === 'NOT_RUNNING_TODAY') {
    const parsedPf =
      liveMatches && effectiveLiveStatus?.platform
        ? Number.parseInt(effectiveLiveStatus.platform, 10)
        : Number.NaN;
    const originPlatform =
      Number.isInteger(parsedPf) && parsedPf > 0 ? parsedPf : (firstStop?.platform ?? null);
    return {
      currentKm: firstStop?.distanceKm ?? 0,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: firstStop?.stationCode ?? null,
      currentPlatform: originPlatform,
      nextStationCode: secondStop?.stationCode ?? null,
      nextStationPlatform: secondStop?.platform ?? null,
      nextStationEtaMins: null,
      delayMins: 0,
      hasLiveDelay: liveMatches,
      livePositionApplied: liveMatches,
      lifecycleState: 'NOT_RUNNING_TODAY',
      nextRunDateIso: calendar.nextRunDateIso,
      nextRunLabel: calendar.nextRunLabel,
    };
  }

  // When today's run already completed (even if the live provider rolled startDate to the next run),
  // pin cleanly at destination instead of letting a future-run origin payload snap back to 0 km.
  if (calendar.lifecycleState === 'COMPLETED' && lastStop) {
    const liveRolledToFutureRun = Boolean(
      liveMatches &&
        effectiveLiveStatus?.runStartDateIso &&
        effectiveLiveStatus.runStartDateIso > calendar.todayIstIso
    );
    const destLiveStop =
      liveMatches && !liveRolledToFutureRun
        ? effectiveLiveStatus?.stops.find(
            (s) => s.stationCode.trim().toUpperCase() === lastStop.stationCode.trim().toUpperCase()
          )
        : undefined;
    const parsedDestPf = destLiveStop?.platform
      ? Number.parseInt(destLiveStop.platform, 10)
      : Number.NaN;
    const destPlatform =
      Number.isInteger(parsedDestPf) && parsedDestPf > 0
        ? parsedDestPf
        : (lastStop.platform ?? null);

    return {
      currentKm: lastStop.distanceKm,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: lastStop.stationCode,
      currentPlatform: destPlatform,
      nextStationCode: null,
      nextStationPlatform: null,
      nextStationEtaMins: null,
      delayMins: liveRolledToFutureRun ? 0 : delayMins,
      hasLiveDelay: liveMatches && !liveRolledToFutureRun,
      livePositionApplied: liveMatches,
      lifecycleState: 'COMPLETED',
      nextRunDateIso: calendar.nextRunDateIso,
      nextRunLabel: calendar.nextRunLabel,
    };
  }

  const resolved = resolveScheduleTimeline(train.stops);
  const firstDepForNotStarted = resolved[0]?.depMinutes ?? resolved[0]?.arrMinutes ?? 0;
  const normClock = ((simMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const normSim =
    selectedRunDay !== undefined
      ? normClock - selectedRunDay * MINUTES_PER_DAY
      : normalizeSimMinutesForTimeline(resolved, simMinutes);
  const rawLiveNotStarted = Boolean(
    liveMatches &&
      (effectiveLiveStatus?.notStarted ||
        (effectiveLiveStatus?.statusText && LIVE_NOT_STARTED_RE.test(effectiveLiveStatus.statusText)))
  );
  const isStaleYesterdayNotStarted =
    rawLiveNotStarted &&
    selectedRunDay === -1 &&
    normSim > firstDepForNotStarted + delayMins + 120;
  const liveExplicitNotStarted = rawLiveNotStarted && !isStaleYesterdayNotStarted;

  if (
    calendar.lifecycleState === 'PRE_DEPARTURE' &&
    (liveExplicitNotStarted || selectedRunDay !== undefined)
  ) {
    const parsedPf =
      liveMatches && effectiveLiveStatus?.platform
        ? Number.parseInt(effectiveLiveStatus.platform, 10)
        : Number.NaN;
    const originPlatform =
      Number.isInteger(parsedPf) && parsedPf > 0 ? parsedPf : (firstStop?.platform ?? null);
    const nextEta =
      secondStop && resolved[1]
        ? Math.max(1, Math.round(resolved[1].arrMinutes + delayMins - normSim))
        : null;
    return {
      currentKm: firstStop?.distanceKm ?? 0,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: firstStop?.stationCode ?? null,
      currentPlatform: originPlatform,
      nextStationCode: secondStop?.stationCode ?? null,
      nextStationPlatform: secondStop?.platform ?? null,
      nextStationEtaMins: nextEta,
      delayMins,
      hasLiveDelay: liveMatches && !isStaleYesterdayNotStarted,
      livePositionApplied: liveMatches && liveExplicitNotStarted,
      lifecycleState: 'PRE_DEPARTURE',
      nextRunDateIso: calendar.nextRunDateIso,
      nextRunLabel: calendar.nextRunLabel,
    };
  }

  const delayedEvalMins = ((simMinutes - delayMins) % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const baseState =
    selectedRunDay !== undefined
      ? interpolateTimelineAtElapsedMins(train, resolved, normSim - delayMins, totalDistanceKm)
      : interpolateScheduledState(train, delayedEvalMins, totalDistanceKm);
  const isDescending =
    train.direction === 'UP' ||
    ((lastStop?.distanceKm ?? 0) < (firstStop?.distanceKm ?? 0));

  let currentKm = baseState.currentKm;
  let speedKmph = baseState.speedKmph;
  let status: TelemetryStatus = baseState.status;
  let currentStationCode = baseState.currentStationCode;
  let currentPlatform = baseState.currentPlatform;
  let nextStationCode = baseState.nextStationCode;
  let nextStationPlatform = baseState.nextStationPlatform;
  let nextStationEtaMins = baseState.nextStationEtaMins;
  let livePositionApplied = false;

  if (liveMatches && effectiveLiveStatus && !isStaleYesterdayNotStarted) {
    const liveStatus = effectiveLiveStatus;
    const stops = train.stops;
    const hint = parseShortOfDistanceHint(liveStatus.statusText, stops);
    const liveCurCode = liveStatus.currentStationCode?.trim().toUpperCase();
    const liveNextCode = liveStatus.nextStationCode?.trim().toUpperCase();
    const liveCurIdx = liveCurCode
      ? stops.findIndex((s) => s.stationCode.toUpperCase() === liveCurCode)
      : -1;
    const liveCurStopRecord = liveCurCode
      ? liveStatus.stops.find((ls) => ls.stationCode.trim().toUpperCase() === liveCurCode)
      : undefined;
    const originStopCode = stops[0]?.stationCode.trim().toUpperCase();
    const originLiveRecord = originStopCode
      ? liveStatus.stops.find((ls) => ls.stationCode.trim().toUpperCase() === originStopCode)
      : undefined;
    const textMentionsCrossed = Boolean(
      (hint && hint.kind === 'AFTER' && hint.targetIdx === liveCurIdx) ||
        (liveStatus.statusText && LIVE_CROSSED_STATUS_RE.test(liveStatus.statusText))
    );
    const textMentionsAtStation = Boolean(
      liveStatus.statusText && LIVE_AT_STATION_STATUS_RE.test(liveStatus.statusText)
    );
    const firstDepMins = resolved[0]?.depMinutes ?? null;
    const liveDistFromOrigin =
      typeof liveStatus.distanceFromOriginKm === 'number' &&
      Number.isFinite(liveStatus.distanceFromOriginKm)
        ? liveStatus.distanceFromOriginKm
        : undefined;
    const hasLiveDepartedOrigin = Boolean(
      (liveCurCode && originStopCode && liveCurCode !== originStopCode) ||
        (liveDistFromOrigin !== undefined && liveDistFromOrigin > 0.25) ||
        originLiveRecord?.actualDep ||
        textMentionsCrossed
    );
    const isPreDepartureAtOrigin = Boolean(
      firstDepMins !== null &&
        normSim < firstDepMins + delayMins &&
        !hasLiveDepartedOrigin &&
        !(hint && hint.kind === 'BEFORE')
    );
    const isHaltedAtLiveCur = Boolean(
      liveCurIdx >= 0 &&
        !textMentionsCrossed &&
        ((liveCurStopRecord?.actualArr && !liveCurStopRecord?.actualDep) ||
          (liveCurIdx === 0 && isPreDepartureAtOrigin) ||
          (textMentionsAtStation && !liveCurStopRecord?.actualDep) ||
          (liveCurIdx === stops.length - 1 && !liveNextCode))
    );

    // 1. Explicit distance / "short of <CODE>" hint in live status text
    if (hint && hint.kind === 'BEFORE' && hint.targetIdx > 0) {
      const targetStop = stops[hint.targetIdx]!;
      const prevStop = stops[hint.targetIdx - 1]!;
      const rawBeforeKm = isDescending
        ? targetStop.distanceKm + hint.shortKm
        : targetStop.distanceKm - hint.shortKm;
      currentKm = clampBetweenStops(
        rawBeforeKm,
        prevStop.distanceKm,
        targetStop.distanceKm,
        isDescending,
        0.5
      );
      speedKmph = baseState.speedKmph > 0 ? baseState.speedKmph : 55;
      status = 'RUNNING';
      currentStationCode = null;
      currentPlatform = null;
      nextStationCode = targetStop.stationCode;
      nextStationPlatform = targetStop.platform ?? null;
      const schedTarget = resolved[hint.targetIdx]?.arrMinutes ?? 0;
      const delayedEta = Math.round(schedTarget + delayMins - normSim);
      nextStationEtaMins =
        delayedEta > 0
          ? delayedEta
          : Math.max(1, Math.round((Math.abs(targetStop.distanceKm - currentKm) / Math.max(35, speedKmph)) * 60));
      livePositionApplied = true;
    } else if (isHaltedAtLiveCur && liveCurIdx >= 0) {
      // 2. Confirmed at-station / pre-departure / terminus halt at liveCurCode
      const curStop = stops[liveCurIdx]!;
      const nextStop = stops[liveCurIdx + 1] ?? null;
      currentKm = curStop.distanceKm;
      speedKmph = 0;
      status = 'HALTED';
      currentStationCode = curStop.stationCode;
      const parsedPf = liveStatus.platform ? Number.parseInt(liveStatus.platform, 10) : Number.NaN;
      currentPlatform =
        Number.isInteger(parsedPf) && parsedPf > 0 ? parsedPf : (curStop.platform ?? null);
      nextStationCode = nextStop?.stationCode ?? null;
      nextStationPlatform = nextStop?.platform ?? null;
      nextStationEtaMins =
        nextStop && resolved[liveCurIdx + 1]
          ? Math.max(1, Math.round(resolved[liveCurIdx + 1]!.arrMinutes + delayMins - normSim))
          : null;
      livePositionApplied = true;
    } else if (
      liveCurCode &&
      liveCurIdx === -1 &&
      hasLiveDepartedOrigin &&
      stops.length >= 2
    ) {
      // 3. Unlisted intermediate live stop (e.g., ABU / Ambattur between MAS and KPD):
      //    never pin back to origin at 0.0 km when live feed proves the train is past origin.
      const originKm = stops[0]!.distanceKm;
      const corrStation = stationContext?.corridorStations?.find(
        (s) => s.code.trim().toUpperCase() === liveCurCode
      );
      const curGeo = lookupStationLatLng(liveCurCode, stationContext);

      let prevIdx = -1;
      let nextIdx = -1;

      if (liveNextCode) {
        const foundNext = stops.findIndex((s) => s.stationCode.toUpperCase() === liveNextCode);
        if (foundNext > 0) {
          prevIdx = foundNext - 1;
          nextIdx = foundNext;
        }
      }

      if (prevIdx < 0 && liveDistFromOrigin !== undefined && liveDistFromOrigin > 0.25) {
        for (let i = 0; i < stops.length - 1; i++) {
          const tripA = Math.abs(stops[i]!.distanceKm - originKm);
          const tripB = Math.abs(stops[i + 1]!.distanceKm - originKm);
          const lo = Math.min(tripA, tripB);
          const hi = Math.max(tripA, tripB);
          if (liveDistFromOrigin >= lo && liveDistFromOrigin <= hi) {
            prevIdx = i;
            nextIdx = i + 1;
            break;
          }
        }
        if (prevIdx < 0) {
          prevIdx = stops.length - 2;
          nextIdx = stops.length - 1;
        }
      }

      if (prevIdx < 0 && corrStation) {
        for (let i = 0; i < stops.length - 1; i++) {
          const lo = Math.min(stops[i]!.distanceKm, stops[i + 1]!.distanceKm);
          const hi = Math.max(stops[i]!.distanceKm, stops[i + 1]!.distanceKm);
          if (corrStation.distanceKm >= lo && corrStation.distanceKm <= hi) {
            prevIdx = i;
            nextIdx = i + 1;
            break;
          }
        }
      }

      if (prevIdx < 0 && curGeo) {
        let bestPerp = 0.6;
        for (let i = 0; i < stops.length - 1; i++) {
          const geoA = lookupStationLatLng(stops[i]!.stationCode, stationContext);
          const geoB = lookupStationLatLng(stops[i + 1]!.stationCode, stationContext);
          if (!geoA || !geoB) continue;
          const proj = projectLatLngOntoSegment(curGeo, geoA, geoB);
          if (proj && proj.t >= -0.05 && proj.t <= 1.05 && proj.perpDeg < bestPerp) {
            bestPerp = proj.perpDeg;
            prevIdx = i;
            nextIdx = i + 1;
          }
        }
      }

      if (prevIdx < 0) {
        const baseNextIdx = baseState.nextStationCode
          ? stops.findIndex((s) => s.stationCode.toUpperCase() === baseState.nextStationCode!.toUpperCase())
          : -1;
        if (baseNextIdx > 0) {
          prevIdx = baseNextIdx - 1;
          nextIdx = baseNextIdx;
        } else {
          prevIdx = 0;
          nextIdx = 1;
        }
      }

      const prevStop = stops[prevIdx]!;
      const nextStop = stops[nextIdx]!;
      const prevKm = prevStop.distanceKm;
      const nextKm = nextStop.distanceKm;
      const legSpanKm = Math.abs(nextKm - prevKm);

      let resolvedKm: number | null = null;

      // 3a. Live distanceFromOriginKm
      if (liveDistFromOrigin !== undefined && liveDistFromOrigin > 0.25) {
        const candidateKm = isDescending
          ? originKm - liveDistFromOrigin
          : originKm + liveDistFromOrigin;
        resolvedKm = clampBetweenStops(candidateKm, prevKm, nextKm, isDescending, 0.5);
      }

      // 3b. Corridor station distanceKm if strictly inside this leg
      if (resolvedKm === null && corrStation) {
        const lo = Math.min(prevKm, nextKm);
        const hi = Math.max(prevKm, nextKm);
        if (corrStation.distanceKm > lo + 0.1 && corrStation.distanceKm < hi - 0.1) {
          resolvedKm = clampBetweenStops(corrStation.distanceKm, prevKm, nextKm, isDescending, 0.5);
        }
      }

      // 3c. Geographic projection of unlisted station lat/lng onto [prevStop -> nextStop]
      if (resolvedKm === null && curGeo) {
        const geoA = lookupStationLatLng(prevStop.stationCode, stationContext);
        const geoB = lookupStationLatLng(nextStop.stationCode, stationContext);
        if (geoA && geoB) {
          const proj = projectLatLngOntoSegment(curGeo, geoA, geoB);
          if (proj && proj.t >= -0.05 && proj.t <= 1.05 && proj.perpDeg <= 0.6) {
            const frac = Math.min(0.95, Math.max(0.05, proj.t));
            resolvedKm = clampBetweenStops(
              prevKm + frac * (nextKm - prevKm),
              prevKm,
              nextKm,
              isDescending,
              0.5
            );
          }
        }
      }

      // 3d. Clean forward schedule interpolation fallback past prevStop toward nextStop
      if (resolvedKm === null) {
        const prevDepMins = resolved[prevIdx]?.depMinutes ?? resolved[prevIdx]?.arrMinutes ?? 0;
        const nextArrMins = resolved[nextIdx]?.arrMinutes ?? prevDepMins + 60;
        const legDurationMins = Math.max(10, nextArrMins - prevDepMins);
        const elapsedMins = Math.max(0, normSim - prevDepMins);
        const frac =
          elapsedMins > 0
            ? Math.min(0.88, Math.max(0.06, elapsedMins / legDurationMins))
            : Math.min(0.15, Math.max(0.05, 8 / Math.max(10, legSpanKm)));
        resolvedKm = clampBetweenStops(
          prevKm + frac * (nextKm - prevKm),
          prevKm,
          nextKm,
          isDescending,
          0.5
        );
      }

      currentKm = resolvedKm;
      speedKmph = baseState.speedKmph > 0 ? baseState.speedKmph : 60;
      status = 'RUNNING';
      currentStationCode = null;
      currentPlatform = null;
      nextStationCode = nextStop.stationCode;
      nextStationPlatform = nextStop.platform ?? null;
      const schedTarget = resolved[nextIdx]?.arrMinutes ?? 0;
      const delayedEta = Math.round(schedTarget + delayMins - normSim);
      nextStationEtaMins =
        delayedEta > 0
          ? delayedEta
          : Math.max(
              1,
              Math.round((Math.abs(nextKm - currentKm) / Math.max(35, speedKmph)) * 60)
            );
      livePositionApplied = true;
    } else if (liveNextCode && !isPreDepartureAtOrigin) {
      // 3. Explicit upcoming nextStationCode from live API (only when train has departed)
      const nextIdx = stops.findIndex((s) => s.stationCode.toUpperCase() === liveNextCode);
      if (nextIdx > 0) {
        const targetStop = stops[nextIdx]!;
        const prevStop = stops[nextIdx - 1]!;
        const hasAlreadyPassed = isDescending
          ? currentKm <= targetStop.distanceKm + 0.25
          : currentKm >= targetStop.distanceKm - 0.25;
        if (hasAlreadyPassed || nextStationCode !== targetStop.stationCode) {
          const fallbackShort = Math.min(6, Math.abs(targetStop.distanceKm - prevStop.distanceKm) * 0.25);
          const clampedTargetKm = isDescending
            ? targetStop.distanceKm + fallbackShort
            : targetStop.distanceKm - fallbackShort;
          currentKm = clampBetweenStops(
            hasAlreadyPassed ? clampedTargetKm : currentKm,
            prevStop.distanceKm,
            targetStop.distanceKm,
            isDescending,
            0.5
          );
          speedKmph = baseState.speedKmph > 0 ? baseState.speedKmph : 55;
          status = 'RUNNING';
          currentStationCode = null;
          currentPlatform = null;
          nextStationCode = targetStop.stationCode;
          nextStationPlatform = targetStop.platform ?? null;
          const schedTarget = resolved[nextIdx]?.arrMinutes ?? 0;
          const delayedEta = Math.round(schedTarget + delayMins - normSim);
          nextStationEtaMins =
            delayedEta > 0
              ? delayedEta
              : Math.max(
                  1,
                  Math.round((Math.abs(targetStop.distanceKm - currentKm) / Math.max(35, speedKmph)) * 60)
                );
          livePositionApplied = true;
        }
      }
    } else if (liveCurIdx >= 0 && !isPreDepartureAtOrigin) {
      // 4. Explicit currentStationCode from live API while running between curStop and nextStop
      const curStop = stops[liveCurIdx]!;
      const nextStop = stops[liveCurIdx + 1] ?? null;
      if (nextStop) {
        const driftedPastNext = isDescending
          ? currentKm <= nextStop.distanceKm + 0.25
          : currentKm >= nextStop.distanceKm - 0.25;
        if (driftedPastNext) {
          // Keep train inside the leg between curStop and nextStop
          const fallbackShort = Math.min(6, Math.abs(nextStop.distanceKm - curStop.distanceKm) * 0.25);
          const rawBeforeNext = isDescending
            ? nextStop.distanceKm + fallbackShort
            : nextStop.distanceKm - fallbackShort;
          currentKm = clampBetweenStops(
            rawBeforeNext,
            curStop.distanceKm,
            nextStop.distanceKm,
            isDescending,
            0.5
          );
          speedKmph = baseState.speedKmph > 0 ? baseState.speedKmph : 55;
          status = 'RUNNING';
          currentStationCode = null;
          currentPlatform = null;
          nextStationCode = nextStop.stationCode;
          nextStationPlatform = nextStop.platform ?? null;
          const schedTarget = resolved[liveCurIdx + 1]?.arrMinutes ?? 0;
          const delayedEta = Math.round(schedTarget + delayMins - normSim);
          nextStationEtaMins =
            delayedEta > 0
              ? delayedEta
              : Math.max(
                  1,
                  Math.round((Math.abs(nextStop.distanceKm - currentKm) / Math.max(35, speedKmph)) * 60)
                );
          livePositionApplied = true;
        }
      }
    }
  }

  let finalLifecycleState: TrainRunLifecycleState;
  if (status === 'HALTED') {
    if (
      firstStop &&
      Math.abs(currentKm - firstStop.distanceKm) <= 0.25 &&
      (nextStationCode !== null || calendar.lifecycleState === 'PRE_DEPARTURE')
    ) {
      finalLifecycleState = 'PRE_DEPARTURE';
    } else if (
      lastStop &&
      Math.abs(currentKm - lastStop.distanceKm) <= 0.25 &&
      nextStationCode === null
    ) {
      finalLifecycleState = 'COMPLETED';
    } else {
      finalLifecycleState = 'AT_STATION';
    }
  } else {
    finalLifecycleState = 'RUNNING';
  }

  return {
    currentKm,
    speedKmph,
    status,
    currentStationCode,
    currentPlatform,
    nextStationCode,
    nextStationPlatform,
    nextStationEtaMins,
    delayMins,
    hasLiveDelay: liveMatches && !isStaleYesterdayNotStarted,
    livePositionApplied,
    lifecycleState: finalLifecycleState,
    nextRunDateIso: calendar.nextRunDateIso,
    nextRunLabel: calendar.nextRunLabel,
  };
}

function buildMonotonicEtaScheduleMinutes(
  timelineStops: readonly StationEta[],
  firstTrainStopArrOrDep: number
): Array<{ arrMins: number | null; depMins: number | null }> {
  let prevAnchor = firstTrainStopArrOrDep;
  return timelineStops.map((eta) => {
    let arrMins = eta.scheduledArr ? parseTimeToMinutes(eta.scheduledArr) : null;
    if (arrMins !== null) {
      while (arrMins < prevAnchor) arrMins += MINUTES_PER_DAY;
      prevAnchor = arrMins;
    }
    let depMins = eta.scheduledDep ? parseTimeToMinutes(eta.scheduledDep) : null;
    if (depMins !== null) {
      while (depMins < prevAnchor) depMins += MINUTES_PER_DAY;
      prevAnchor = depMins;
    }
    return { arrMins, depMins };
  });
}

/**
 * Reconciles `JourneyTimeline` stop statuses and `Est` arrival/departure times with active live
 * delay offsets and live position markers: prevents downstream stops from being falsely marked
 * `PASSED` while delay-shifted estimates or live tracker coordinates show the train has not yet
 * reached them, and shifts downstream `Est` times instead of leaving `Est === Sch`.
 */
export function reconcileTimelineStopsWithDelay(
  timelineStops: readonly StationEta[],
  train: Train,
  currentKm: number,
  delayMins: number,
  simMinutes: number,
  liveStatus?: LiveTrainEnrichment | null,
  telemetryStatus?: TelemetryStatus,
  lifecycleState?: TrainRunLifecycleState,
  selectedRunDay?: RunDayOffset
): StationEta[] {
  if (timelineStops.length === 0) return [];
  if (lifecycleState === 'NOT_RUNNING_TODAY') {
    return timelineStops.map((eta, idx): StationEta => ({
      ...eta,
      status: idx === 0 ? 'AT_STATION' : 'UPCOMING',
      estimatedArr: eta.scheduledArr,
      estimatedDep: eta.scheduledDep,
      etaMinsFromNow: null,
    }));
  }
  if (lifecycleState === 'COMPLETED') {
    const lastIdx = timelineStops.length - 1;
    return timelineStops.map((eta, idx): StationEta => ({
      ...eta,
      status: idx === lastIdx ? 'AT_STATION' : 'PASSED',
      etaMinsFromNow: idx === lastIdx ? 0 : null,
    }));
  }
  const safeDelay = Math.max(0, Math.round(delayMins || 0));
  const resolved = resolveScheduleTimeline(train.stops);
  const firstTrainAnchor = resolved[0]?.depMinutes ?? resolved[0]?.arrMinutes ?? 0;
  const normClock = ((simMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const normSim =
    selectedRunDay !== undefined
      ? normClock - selectedRunDay * MINUTES_PER_DAY
      : normalizeSimMinutesForTimeline(resolved, simMinutes);
  const monotonicSched = buildMonotonicEtaScheduleMinutes(timelineStops, firstTrainAnchor);
  const isDescending =
    train.direction === 'UP' ||
    ((train.stops[train.stops.length - 1]?.distanceKm ?? 0) < (train.stops[0]?.distanceKm ?? 0));

  const normNum = normalizeTrainNumber(train.trainNumber);
  const liveMatches = Boolean(
    liveStatus &&
      liveStatus.source === 'live' &&
      normalizeTrainNumber(liveStatus.trainNumber) === normNum
  );

  const liveStopsByCode = new Map<
    string,
    { actualArr?: string | null; actualDep?: string | null; delayMinutes?: number }
  >();
  if (liveMatches && liveStatus) {
    for (const ls of liveStatus.stops) {
      liveStopsByCode.set(ls.stationCode.trim().toUpperCase(), {
        actualArr: ls.actualArr,
        actualDep: ls.actualDep,
        delayMinutes: ls.delayMinutes,
      });
    }
  }

  let liveMinUpcomingIdx: number | null = null;
  let liveAtStationIdx: number | null = null;
  let hasLiveDepartedOrigin = false;

  if (liveMatches && liveStatus) {
    const hint = parseShortOfDistanceHint(
      liveStatus.statusText,
      timelineStops.map((eta) => ({
        stationCode: eta.stationCode,
        arr: eta.scheduledArr,
        dep: eta.scheduledDep,
        haltMins: eta.haltMins,
        distanceKm: eta.distanceKm,
      }))
    );
    const liveNextCode = liveStatus.nextStationCode?.trim().toUpperCase();
    const liveCurCode = liveStatus.currentStationCode?.trim().toUpperCase();
    const curIdx = liveCurCode
      ? timelineStops.findIndex((s) => s.stationCode.trim().toUpperCase() === liveCurCode)
      : -1;
    const liveCurRecord = liveCurCode ? liveStopsByCode.get(liveCurCode) : undefined;
    const textCrossed = Boolean(
      (hint && hint.kind === 'AFTER' && hint.targetIdx === curIdx) ||
        (liveStatus.statusText && LIVE_CROSSED_STATUS_RE.test(liveStatus.statusText))
    );
    const textAtStation = Boolean(
      liveStatus.statusText && LIVE_AT_STATION_STATUS_RE.test(liveStatus.statusText)
    );
    const originStopCode = timelineStops[0]?.stationCode.trim().toUpperCase();
    const originLiveRecord = originStopCode ? liveStopsByCode.get(originStopCode) : undefined;
    const originDepMins = monotonicSched[0]?.depMins ?? null;
    const liveDistFromOrigin =
      typeof liveStatus.distanceFromOriginKm === 'number' &&
      Number.isFinite(liveStatus.distanceFromOriginKm)
        ? liveStatus.distanceFromOriginKm
        : undefined;
    hasLiveDepartedOrigin = Boolean(
      (liveCurCode && originStopCode && liveCurCode !== originStopCode) ||
        (liveDistFromOrigin !== undefined && liveDistFromOrigin > 0.25) ||
        originLiveRecord?.actualDep ||
        textCrossed
    );
    const isOriginPreDeparture = Boolean(
      originDepMins !== null &&
        normSim < originDepMins + safeDelay &&
        !hasLiveDepartedOrigin
    );

    if (hint && hint.kind === 'BEFORE') {
      liveMinUpcomingIdx = hint.targetIdx;
    } else {
      let resolvedHaltedAtCur = false;
      if (curIdx >= 0 && !textCrossed) {
        const curStop = timelineStops[curIdx]!;
        const isAtLiveCur =
          (telemetryStatus === 'HALTED' && Math.abs(currentKm - curStop.distanceKm) <= 0.25) ||
          (curIdx === 0 && isOriginPreDeparture) ||
          Boolean(liveCurRecord?.actualArr && !liveCurRecord.actualDep) ||
          Boolean(textAtStation && !liveCurRecord?.actualDep) ||
          (curIdx === timelineStops.length - 1 && !liveNextCode);
        if (isAtLiveCur) {
          liveAtStationIdx = curIdx;
          liveMinUpcomingIdx = curIdx + 1;
          resolvedHaltedAtCur = true;
        }
      }

      if (!resolvedHaltedAtCur) {
        if (liveNextCode) {
          const nextIdx = timelineStops.findIndex(
            (s) => s.stationCode.trim().toUpperCase() === liveNextCode
          );
          if (nextIdx >= 0) {
            // Never flip origin (index 0) from AT_STATION to PASSED when halted or pre-departure
            // without an explicit departure/crossed signal.
            const originStation = timelineStops[0];
            const atOriginNow =
              originStation !== undefined &&
              (originStation.status === 'AT_STATION' ||
                Math.abs(currentKm - originStation.distanceKm) <= 0.25);
            if (
              atOriginNow &&
              !hasLiveDepartedOrigin &&
              (telemetryStatus === 'HALTED' || isOriginPreDeparture)
            ) {
              liveAtStationIdx = 0;
              liveMinUpcomingIdx = 1;
            } else {
              liveMinUpcomingIdx = nextIdx;
            }
          }
        } else if (curIdx >= 0) {
          // Train has not passed stops downstream of curIdx
          liveMinUpcomingIdx = curIdx + 1;
        }
      }
    }
  }

  return timelineStops.map((eta, idx): StationEta => {
    const code = eta.stationCode.trim().toUpperCase();
    const sched = monotonicSched[idx];
    const liveStop = liveStopsByCode.get(code);

    let status = eta.status;
    if (lifecycleState === 'PRE_DEPARTURE') {
      status = idx === 0 ? 'AT_STATION' : 'UPCOMING';
    } else if (liveAtStationIdx !== null && idx === liveAtStationIdx) {
      status = 'AT_STATION';
    } else if (liveMinUpcomingIdx !== null) {
      if (idx < liveMinUpcomingIdx && liveAtStationIdx !== idx) {
        status = 'PASSED';
      } else if (idx >= liveMinUpcomingIdx) {
        status = Math.abs(currentKm - eta.distanceKm) <= 0.25 && idx === liveMinUpcomingIdx
          ? 'AT_STATION'
          : 'UPCOMING';
      }
    } else if (selectedRunDay !== undefined) {
      const checkDelay =
        liveStop?.delayMinutes !== undefined ? Math.round(liveStop.delayMinutes) : safeDelay;
      const arrRef = sched?.arrMins ?? null;
      const depRef = sched?.depMins ?? null;
      if (Math.abs(currentKm - eta.distanceKm) <= 0.25) {
        status = 'AT_STATION';
      } else if (depRef !== null || arrRef !== null) {
        const passRef = (depRef ?? arrRef)! + checkDelay;
        const arrCheck = (arrRef ?? depRef)! + checkDelay;
        if (normSim >= passRef) {
          status = 'PASSED';
        } else if (normSim >= arrCheck) {
          status = 'AT_STATION';
        } else {
          status = 'UPCOMING';
        }
      } else {
        const passedByKm = isDescending
          ? eta.distanceKm > currentKm + 0.25
          : eta.distanceKm < currentKm - 0.25;
        status = passedByKm ? 'PASSED' : 'UPCOMING';
      }
    } else {
      const checkDelay =
        liveStop?.delayMinutes !== undefined ? Math.round(liveStop.delayMinutes) : safeDelay;
      const checkRefMins = (sched?.depMins ?? sched?.arrMins ?? null);
      if (
        status === 'PASSED' &&
        !(idx === 0 && hasLiveDepartedOrigin) &&
        checkDelay > 0 &&
        checkRefMins !== null &&
        checkRefMins + checkDelay > normSim
      ) {
        status = Math.abs(currentKm - eta.distanceKm) <= 0.25 ? 'AT_STATION' : 'UPCOMING';
      }
    }

    // Prefer per-stop observed/delay data when present; never back-apply downstream/current delay
    // onto origin or already-passed stops that have no per-stop live offset.
    const hasStopSpecificDelay = liveStop?.delayMinutes !== undefined;
    const stopDelay = hasStopSpecificDelay
      ? Math.round(liveStop!.delayMinutes!)
      : status === 'PASSED'
        ? 0
        : safeDelay;
    const delayedArrMins =
      sched?.arrMins !== null && sched?.arrMins !== undefined
        ? sched.arrMins + stopDelay
        : null;
    const delayedDepMins =
      sched?.depMins !== null && sched?.depMins !== undefined
        ? sched.depMins + stopDelay
        : null;

    const applyShift = hasStopSpecificDelay || (stopDelay > 0 && status !== 'PASSED') || status !== 'PASSED';
    const nextEstimatedArr =
      liveStop?.actualArr ??
      (eta.scheduledArr && applyShift && delayedArrMins !== null
        ? formatMinutesToTime(delayedArrMins)
        : eta.estimatedArr);
    const nextEstimatedDep =
      liveStop?.actualDep ??
      (eta.scheduledDep && applyShift && delayedDepMins !== null
        ? formatMinutesToTime(delayedDepMins)
        : eta.estimatedDep);

    let nextEtaMinsFromNow: number | null = eta.etaMinsFromNow;
    if (status === 'PASSED') {
      nextEtaMinsFromNow = null;
    } else if (status === 'AT_STATION') {
      nextEtaMinsFromNow = 0;
    } else {
      const targetMins = delayedArrMins ?? delayedDepMins;
      if (targetMins !== null) {
        const diff = Math.round(targetMins - normSim);
        nextEtaMinsFromNow = diff > 0 ? diff : liveMinUpcomingIdx !== null ? 1 : 0;
      }
    }

    return {
      ...eta,
      status,
      estimatedArr: nextEstimatedArr,
      estimatedDep: nextEstimatedDep,
      etaMinsFromNow: nextEtaMinsFromNow,
    };
  });
}
