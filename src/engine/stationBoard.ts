import type {
  Station,
  Train,
  TrainDirection,
  TrainTelemetry,
} from '../types/railway';
import { buildTrainConsistUnits } from './coachLayout';
import {
  getTrainMaxSpeedKmph,
  normalizeSimMinutesForTimeline,
  resolveScheduleTimeline,
} from './routeMath';
import {
  type EvaluatedSignalsByDirection,
  type SignalAspect,
  evaluateTrainSignalControl,
} from './signaling';
import { resolveStationPlatformAssignments } from './platformConflict';
import type { NextStationInfo } from './telemetrySim';

export type StationTrainArrivalStatus =
  | 'AT_PLATFORM'
  | 'PASSING'
  | 'APPROACHING'
  | 'DEPARTED';

export type StationBoardFilter = 'ALL' | 'AT' | TrainDirection;

export type StationDwellRole = 'ORIGINATING' | 'DWELLING' | 'TERMINATING' | null;

export interface StationBoardOptions {
  /** Corridor or wall-clock minutes since midnight (fallback for trains without per-train clocks). */
  corridorClockMins?: number;
  /** Per-train effective timeline minutes since midnight. */
  clockMinsByTrain?: Record<string, number>;
  /** Optional snapshot `nextStationByTrain` for exact platform/halt alignment. */
  nextStationByTrain?: Record<string, NextStationInfo>;
}

export interface StationBoardEntry {
  train: Train;
  direction: TrainDirection;
  stopsAtStation: boolean;
  platform: number | null;
  status: StationTrainArrivalStatus;
  dwellRole: StationDwellRole;
  scheduledArr: string | null;
  scheduledDep: string | null;
  departsInMins: number | null;
  departureNote: string | null;
  distanceAwayKm: number;
  speedKmph: number;
  etaMins: number | null;
  etaLabel: string;
  consistPreview: string;
  totalUnits: number;
  signalAspect: SignalAspect | null;
}

export const MAJOR_CORRIDOR_JUNCTION_CODES = new Set<string>([
  'SBC',
  'BNC',
  'KJM',
  'BWT',
  'JTJ',
  'KPD',
  'AJJ',
  'MAS',
]);

export function isMajorCorridorHub(station: Station): boolean {
  return (
    station.isJunction ||
    station.platforms >= 4 ||
    MAJOR_CORRIDOR_JUNCTION_CODES.has(station.code)
  );
}

/**
 * Compresses a train's full unit consist into a compact readable formation string,
 * e.g. `LOCO · 1A · 2A×2 · 3A×4 · SL×4 · GS×2`.
 */
export function formatConsistPreview(train: Train): {
  consistPreview: string;
  totalUnits: number;
} {
  const units = buildTrainConsistUnits(train);
  const runs: { label: string; count: number }[] = [];

  for (const unit of units) {
    const label = unit.tierCode;
    const prev = runs[runs.length - 1];
    if (prev && prev.label === label) {
      prev.count += 1;
    } else {
      runs.push({ label, count: 1 });
    }
  }

  const consistPreview = runs
    .map((r) => (r.count > 1 ? `${r.label}×${r.count}` : r.label))
    .join(' · ');

  return {
    consistPreview,
    totalUnits: units.length,
  };
}

export function formatStationEtaLabel(
  etaMins: number | null,
  status: StationTrainArrivalStatus
): string {
  if (status === 'AT_PLATFORM') return 'AT PLATFORM';
  if (status === 'PASSING') return 'PASSING';
  if (status === 'DEPARTED' || etaMins === null) return 'DEPARTED';
  if (etaMins <= 1) return '< 1 min';
  if (etaMins >= 60) {
    const hrs = Math.floor(etaMins / 60);
    const rem = etaMins % 60;
    return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
  }
  return `${etaMins} min`;
}

export function formatDepartureCountdownNote(
  scheduledDep: string | null,
  scheduledArr: string | null,
  dwellRole: StationDwellRole,
  departsInMins: number | null
): string | null {
  if (dwellRole === 'TERMINATING') {
    return scheduledArr ? `Terminates · Arr ${scheduledArr}` : 'Terminates at platform';
  }
  if (!scheduledDep) return null;
  if (departsInMins === null) {
    return `Departs ${scheduledDep}`;
  }
  if (departsInMins <= 0) {
    return `Departing ${scheduledDep}`;
  }
  if (departsInMins >= 60) {
    const hrs = Math.floor(departsInMins / 60);
    const rem = departsInMins % 60;
    const dur = rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
    return `Departs ${scheduledDep} · in ${dur}`;
  }
  return `Departs ${scheduledDep} · in ${departsInMins} min`;
}

const STATUS_SORT_RANK: Record<StationTrainArrivalStatus, number> = {
  AT_PLATFORM: 0,
  PASSING: 1,
  APPROACHING: 2,
  DEPARTED: 3,
};

/**
 * Computes live station board entries for `station`, including approaching UP & DOWN
 * trains, originating/dwelling AT_PLATFORM trains with departure countdowns, distance away,
 * speed, calculated ETA, signal aspect, and consist preview.
 */
export function computeStationBoardEntries(
  station: Station,
  trains: Train[],
  telemetryByTrain: Record<string, TrainTelemetry | undefined>,
  evaluatedSignals?: EvaluatedSignalsByDirection,
  options?: StationBoardOptions
): StationBoardEntry[] {
  const entries: StationBoardEntry[] = [];
  const stationToleranceKm = 0.35;

  // Build effective telemetry map including scheduled pre-departure origin claims for conflict guarding
  const effectiveTelemetryMap: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined> = {
    ...telemetryByTrain,
  };
  for (const train of trains) {
    if (effectiveTelemetryMap[train.trainNumber]) continue;
    const stopIdx = train.stops.findIndex((s) => s.stationCode === station.code);
    if (stopIdx !== 0) continue;
    const rawClock =
      options?.clockMinsByTrain?.[train.trainNumber] ?? options?.corridorClockMins;
    if (rawClock === undefined) continue;
    const resolvedStops = resolveScheduleTimeline(train.stops);
    const firstResolved = resolvedStops[0];
    const timelineClock = normalizeSimMinutesForTimeline(resolvedStops, rawClock);
    if (firstResolved && timelineClock < firstResolved.depMinutes) {
      effectiveTelemetryMap[train.trainNumber] = {
        currentKm: station.distanceKm,
        status: 'HALTED',
      };
    }
  }

  const resolvedStationPlatforms = resolveStationPlatformAssignments(
    station,
    trains,
    effectiveTelemetryMap
  );

  for (const train of trains) {
    const tel = telemetryByTrain[train.trainNumber];
    const nextInfo = options?.nextStationByTrain?.[train.trainNumber];
    const stopIdx = train.stops.findIndex((s) => s.stationCode === station.code);
    const stop = stopIdx >= 0 ? train.stops[stopIdx] : undefined;
    const stopsAtStation = Boolean(stop);
    const platform = stop?.platform ?? null;

    const resolvedStops = resolveScheduleTimeline(train.stops);
    const stopResolved = stopIdx >= 0 ? resolvedStops[stopIdx] : undefined;
    const rawClock =
      options?.clockMinsByTrain?.[train.trainNumber] ?? options?.corridorClockMins;
    const timelineClock =
      rawClock !== undefined ? normalizeSimMinutesForTimeline(resolvedStops, rawClock) : null;
    const firstResolved = resolvedStops[0];
    const isAtOriginPosition =
      !tel || (stop !== undefined && Math.abs(tel.currentKm - stop.distanceKm) <= stationToleranceKm);
    const isPreDepartureAtOrigin =
      stopIdx === 0 &&
      isAtOriginPosition &&
      timelineClock !== null &&
      firstResolved !== undefined &&
      timelineClock < firstResolved.depMinutes;

    // Require telemetry unless the train is explicitly scheduled pre-departure at this origin station
    if (!tel && !isPreDepartureAtOrigin) continue;

    const currentKm = tel?.currentKm ?? stop?.distanceKm ?? 0;
    const currentSpeed = tel?.speedKmph ?? 0;

    const signedRemainingKm =
      train.direction === 'DOWN'
        ? station.distanceKm - currentKm
        : currentKm - station.distanceKm;

    const isMatchedHaltedAtThisStation =
      nextInfo?.currentStationCode === station.code && tel?.status === 'HALTED';

    let status: StationTrainArrivalStatus;
    if (
      isPreDepartureAtOrigin ||
      isMatchedHaltedAtThisStation ||
      Math.abs(signedRemainingKm) <= stationToleranceKm
    ) {
      status = stopsAtStation ? 'AT_PLATFORM' : 'PASSING';
    } else if (signedRemainingKm > stationToleranceKm) {
      status = 'APPROACHING';
    } else {
      status = 'DEPARTED';
    }

    const guardedPlatform =
      stopsAtStation && status !== 'DEPARTED'
        ? (resolvedStationPlatforms[train.trainNumber] ?? platform)
        : platform;

    let dwellRole: StationDwellRole = null;
    if (status === 'AT_PLATFORM') {
      if (stopIdx === 0) {
        dwellRole = 'ORIGINATING';
      } else if (stopIdx === train.stops.length - 1) {
        dwellRole = 'TERMINATING';
      } else if (stopIdx > 0) {
        dwellRole = 'DWELLING';
      }
    }

    let departsInMins: number | null = null;
    if (status === 'AT_PLATFORM' && stop?.dep) {
      if (timelineClock !== null && stopResolved) {
        departsInMins = Math.max(0, Math.round(stopResolved.depMinutes - timelineClock));
      } else if (dwellRole === 'DWELLING' && stop.haltMins > 0) {
        departsInMins = stop.haltMins;
      }
    }

    const departureNote =
      status === 'AT_PLATFORM'
        ? formatDepartureCountdownNote(
            stop?.dep ?? null,
            stop?.arr ?? null,
            dwellRole,
            departsInMins
          )
        : null;

    const distanceAwayKm =
      status === 'AT_PLATFORM' || status === 'PASSING'
        ? 0
        : Math.round(Math.abs(signedRemainingKm) * 10) / 10;

    let etaMins: number | null = null;
    if (status === 'AT_PLATFORM' || status === 'PASSING') {
      etaMins = 0;
    } else if (status === 'APPROACHING') {
      const effectiveSpeed =
        currentSpeed >= 20
          ? currentSpeed
          : Math.max(35, Math.min(85, getTrainMaxSpeedKmph(train) * 0.68));
      etaMins = Math.max(1, Math.round((distanceAwayKm / effectiveSpeed) * 60));
    }

    const { consistPreview, totalUnits } = formatConsistPreview(train);
    const signalAspect = evaluatedSignals
      ? evaluateTrainSignalControl(
          train,
          currentKm,
          getTrainMaxSpeedKmph(train),
          evaluatedSignals
        ).nextSignal?.aspect ?? null
      : null;

    entries.push({
      train,
      direction: train.direction,
      stopsAtStation,
      platform: guardedPlatform,
      status,
      dwellRole,
      scheduledArr: stop?.arr ?? null,
      scheduledDep: stop?.dep ?? null,
      departsInMins,
      departureNote,
      distanceAwayKm,
      speedKmph: Math.round(currentSpeed),
      etaMins,
      etaLabel: formatStationEtaLabel(etaMins, status),
      consistPreview,
      totalUnits,
      signalAspect,
    });
  }

  entries.sort((a, b) => {
    const rankDiff = STATUS_SORT_RANK[a.status] - STATUS_SORT_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;

    // Inside AT_PLATFORM, order trains departing soonest first (originating/dwelling before terminating)
    if (a.status === 'AT_PLATFORM' && b.status === 'AT_PLATFORM') {
      const aDep = a.departsInMins ?? Number.POSITIVE_INFINITY;
      const bDep = b.departsInMins ?? Number.POSITIVE_INFINITY;
      if (aDep !== bDep) return aDep - bDep;
    }

    if (a.etaMins !== null && b.etaMins !== null && a.etaMins !== b.etaMins) {
      return a.etaMins - b.etaMins;
    }
    if (a.distanceAwayKm !== b.distanceAwayKm) {
      return a.distanceAwayKm - b.distanceAwayKm;
    }
    return a.train.trainNumber.localeCompare(b.train.trainNumber);
  });

  return entries;
}

/**
 * Filters station board entries by `ALL`, `AT` (currently at platform / passing),
 * `DOWN` (toward MAS), or `UP` (toward SBC).
 */
export function filterStationBoardEntries(
  entries: StationBoardEntry[],
  filter: StationBoardFilter,
  includeDeparted = false
): StationBoardEntry[] {
  return entries.filter((entry) => {
    if (filter === 'AT') {
      return entry.status === 'AT_PLATFORM' || entry.status === 'PASSING';
    }
    if (filter !== 'ALL' && entry.direction !== filter) {
      return false;
    }
    if (!includeDeparted && entry.status === 'DEPARTED') {
      return false;
    }
    return true;
  });
}

export function countAtStationEntries(entries: StationBoardEntry[]): number {
  let count = 0;
  for (const entry of entries) {
    if (entry.status === 'AT_PLATFORM' || entry.status === 'PASSING') {
      count += 1;
    }
  }
  return count;
}

/**
 * Selects a station on the corridor to enter unobstructed STATION 3D view (`stationBoardOpen: false`).
 */
export function selectStationForUnobstructedView(stationCode: string): {
  selectedStationCode: string;
  cameraMode: 'STATION';
  stationBoardOpen: false;
} {
  return {
    selectedStationCode: stationCode,
    cameraMode: 'STATION',
    stationBoardOpen: false,
  };
}

/**
 * Resolves `stationBoardOpen` when changing camera modes: leaving STATION always closes the board.
 */
export function resolveStationBoardOnCameraChange<T extends string>(
  nextCameraMode: T,
  prevBoardOpen: boolean
): boolean {
  return nextCameraMode === 'STATION' ? prevBoardOpen : false;
}

/**
 * Toggles the Live Station Telemetry Board only when actively in STATION view.
 */
export function toggleStationBoardInCameraMode(
  cameraMode: string,
  prevBoardOpen: boolean
): boolean {
  return cameraMode === 'STATION' ? !prevBoardOpen : false;
}
