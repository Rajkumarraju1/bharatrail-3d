import type { Station, Train, TrainTelemetry } from '../types/railway';
import { computeStationTrackLayout } from './routeMath';

export const DEFAULT_BERTH_FOULING_MARGIN_KM = 0.14;
export const DEFAULT_THROAT_CONSIST_HALF_SPAN_KM = 1.45;
export const DEFAULT_HOME_APPROACH_HOLD_MARGIN_KM = 0.35;

export interface StationBerthLimits {
  stationCode: string;
  berthStartKm: number;
  berthEndKm: number;
  berthLengthKm: number;
  isStartTerminus: boolean;
  isEndTerminus: boolean;
}

/**
 * Computes the clear parking/berth envelope `[berthStartKm, berthEndKm]` inside a station's
 * flat platform tracks, strictly inset from switch turnout frogs/throats by `foulingMarginKm`.
 */
export function computeStationBerthLimits(
  station: Station,
  totalDistanceKm: number,
  allStations?: readonly Station[],
  foulingMarginKm: number = DEFAULT_BERTH_FOULING_MARGIN_KM
): StationBerthLimits {
  const layout = computeStationTrackLayout(
    station,
    totalDistanceKm,
    allStations ? [...allStations] : undefined
  );
  const isStartTerminus =
    layout.entryStartKm === layout.entryEndKm &&
    (layout.terminusEnd === 'START' || station.distanceKm <= 0.5);
  const isEndTerminus =
    layout.exitStartKm === layout.exitEndKm &&
    (layout.terminusEnd === 'END' || station.distanceKm >= totalDistanceKm - 0.5);

  const rawStart = isStartTerminus ? layout.entryEndKm : layout.entryEndKm + foulingMarginKm;
  const rawEnd = isEndTerminus ? layout.exitStartKm : layout.exitStartKm - foulingMarginKm;
  const berthStartKm = Math.min(rawStart, station.distanceKm);
  const berthEndKm = Math.max(rawEnd, berthStartKm + 0.1);

  return {
    stationCode: station.code,
    berthStartKm,
    berthEndKm,
    berthLengthKm: Math.max(0.1, berthEndKm - berthStartKm),
    isStartTerminus,
    isEndTerminus,
  };
}

interface PlatformClaimCandidate {
  trainNumber: string;
  priorityRank: 0 | 1 | 2;
  distanceKm: number;
  preferredPlatform: number;
  hasExplicitPlatform: boolean;
}

function pickNearestFreePlatform(
  preferred: number,
  totalPlatforms: number,
  occupied: Set<number>
): number {
  if (!occupied.has(preferred)) {
    return preferred;
  }

  let bestSameSide: number | null = null;
  let bestSameSideDist = Infinity;
  let bestAny: number | null = null;
  let bestAnyDist = Infinity;

  for (let pf = 1; pf <= totalPlatforms; pf++) {
    if (occupied.has(pf)) continue;
    const dist = Math.abs(pf - preferred);
    if (pf % 2 === preferred % 2) {
      if (dist < bestSameSideDist || (dist === bestSameSideDist && pf < (bestSameSide ?? Infinity))) {
        bestSameSide = pf;
        bestSameSideDist = dist;
      }
    }
    if (dist < bestAnyDist || (dist === bestAnyDist && pf < (bestAny ?? Infinity))) {
      bestAny = pf;
      bestAnyDist = dist;
    }
  }

  return bestSameSide ?? bestAny ?? preferred;
}

/**
 * Resolves conflict-free platform assignments (`1..station.platforms`) for all trains
 * currently occupying (`AT_STATION`) or approaching (`APPROACHING`) `station`.
 * Guarantees two active/approaching trains are never assigned the same platform simultaneously
 * when free platforms exist; departed trains release their platform claim automatically.
 */
export function resolveStationPlatformAssignments(
  station: Station,
  trains: Train[],
  telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined>,
  totalDistanceKm?: number,
  allStations?: readonly Station[]
): Record<string, number> {
  const totalPlatforms = Math.max(1, Math.round(station.platforms));
  const stationToleranceKm = 0.35;
  const layout =
    totalDistanceKm !== undefined
      ? computeStationTrackLayout(
          station,
          totalDistanceKm,
          allStations ? [...allStations] : undefined
        )
      : null;
  const candidates: PlatformClaimCandidate[] = [];

  for (const train of trains) {
    const tel = telemetryByTrain[train.trainNumber];
    if (!tel) continue;

    const stop = train.stops.find((s) => s.stationCode === station.code);
    if (!stop) continue;

    const signedRemainingKm =
      train.direction === 'DOWN'
        ? station.distanceKm - tel.currentKm
        : tel.currentKm - station.distanceKm;

    const isAtStation = Math.abs(signedRemainingKm) <= stationToleranceKm;
    const isApproaching = signedRemainingKm > stationToleranceKm;
    const isInsideStationThroat =
      layout !== null &&
      layout.isMultiPlatform &&
      tel.currentKm >= layout.entryStartKm - 0.1 &&
      tel.currentKm <= layout.exitEndKm + 0.1;

    if (!isAtStation && !isApproaching && !isInsideStationThroat) {
      // Train has already cleared this station's berth and switch throats
      continue;
    }

    const fallbackPf = train.direction === 'DOWN' ? 1 : 2;
    const preferredPlatform = Math.min(
      totalPlatforms,
      Math.max(1, stop.platform ?? fallbackPf)
    );

    const isDestinationTerminated =
      tel.status === 'HALTED' &&
      isAtStation &&
      ((station.distanceKm >= Math.max(1, (train.stops[train.stops.length - 1]?.distanceKm ?? 0) - 0.5) &&
        train.direction === 'DOWN') ||
        (station.distanceKm <= 0.5 && train.direction === 'UP'));

    const isDepartingInsideThroat = !isAtStation && !isApproaching && isInsideStationThroat;
    candidates.push({
      trainNumber: train.trainNumber,
      priorityRank: isAtStation || isDepartingInsideThroat ? (isDestinationTerminated ? 2 : 0) : 1,
      distanceKm: isAtStation || isDepartingInsideThroat ? 0 : Math.abs(signedRemainingKm),
      preferredPlatform,
      hasExplicitPlatform: stop.platform !== undefined,
    });
  }

  candidates.sort((a, b) => {
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    if (a.hasExplicitPlatform !== b.hasExplicitPlatform) {
      return a.hasExplicitPlatform ? -1 : 1;
    }
    return a.trainNumber.localeCompare(b.trainNumber);
  });

  const occupied = new Set<number>();
  const assignedByTrain: Record<string, number> = {};

  for (const cand of candidates) {
    const chosen = pickNearestFreePlatform(cand.preferredPlatform, totalPlatforms, occupied);
    occupied.add(chosen);
    assignedByTrain[cand.trainNumber] = chosen;
  }

  return assignedByTrain;
}

/**
 * Resolves conflict-free platform assignments per train and station across the entire corridor:
 * `result[trainNumber][stationCode] = assignedPlatform`.
 */
export function resolveCorridorPlatformAssignments(
  stations: Station[],
  trains: Train[],
  telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined>,
  totalDistanceKm?: number
): Record<string, Record<string, number>> {
  const byTrain: Record<string, Record<string, number>> = {};

  for (const station of stations) {
    const stationAssignments = resolveStationPlatformAssignments(
      station,
      trains,
      telemetryByTrain,
      totalDistanceKm,
      stations
    );
    for (const [trainNumber, pf] of Object.entries(stationAssignments)) {
      let trainMap = byTrain[trainNumber];
      if (!trainMap) {
        trainMap = {};
        byTrain[trainNumber] = trainMap;
      }
      trainMap[station.code] = pf;
    }
  }

  return byTrain;
}

export type ThroatHoldReason = 'HOME_APPROACH_HOLD' | 'STARTER_BERTH_HOLD';

export interface StationThroatExclusionHold {
  heldRawKm: number;
  maxLeadKm?: number;
  minLeadKm?: number;
  reason: ThroatHoldReason;
  stationCode: string;
}

export interface StationThroatExclusionResult {
  holdsByTrain: Record<string, StationThroatExclusionHold>;
  stickyPlatformByTrain: Record<string, Record<string, number>>;
}

function getConsistSpanAroundKm(
  rawKm: number,
  direction: Train['direction'],
  consistLengthKm: number,
  totalDistanceKm: number
): { minKm: number; maxKm: number } {
  const halfConsistKm = consistLengthKm * 0.5;
  const endMarginKm =
    totalDistanceKm >= 120 ? 0.28 : Math.max(0.06, Math.min(0.28, totalDistanceKm * 0.0015));
  const minCenterKm = Math.min(totalDistanceKm * 0.5, halfConsistKm + endMarginKm);
  const maxCenterKm = Math.max(
    totalDistanceKm * 0.5,
    totalDistanceKm - halfConsistKm - endMarginKm
  );
  const blendSpanKm = 10;
  const clampedRaw = Math.min(totalDistanceKm, Math.max(0, rawKm));
  let centerKm = clampedRaw;
  if (totalDistanceKm > blendSpanKm * 2) {
    if (clampedRaw < blendSpanKm) {
      centerKm = minCenterKm + (clampedRaw / blendSpanKm) * (blendSpanKm - minCenterKm);
    } else if (clampedRaw > totalDistanceKm - blendSpanKm) {
      const t = (clampedRaw - (totalDistanceKm - blendSpanKm)) / blendSpanKm;
      centerKm = totalDistanceKm - blendSpanKm + t * (maxCenterKm - (totalDistanceKm - blendSpanKm));
    }
  } else {
    const ratio = totalDistanceKm > 0 ? clampedRaw / totalDistanceKm : 0;
    centerKm = minCenterKm + ratio * (maxCenterKm - minCenterKm);
  }
  const dirSign = direction === 'DOWN' ? 1 : -1;
  const leadKm = centerKm + dirSign * halfConsistKm;
  const tailKm = centerKm - dirSign * halfConsistKm;
  return {
    minKm: Math.min(leadKm, tailKm),
    maxKm: Math.max(leadKm, tailKm),
  };
}

/**
 * Enforces berth & switch-throat mutual exclusion across multi-platform station throats
 * so two consists cannot simultaneously occupy or render across converging ladder/crossover
 * splines. Any second consist entering a shared throat is held on its flat berth (departures)
 * or outside its outer HOME approach (arrivals) while preserving sticky platform reservations.
 */
export function resolveStationViewThroatExclusions(
  stations: readonly Station[],
  trains: readonly Train[],
  telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined>,
  assignedPlatformsByTrain: Record<string, Record<string, number>> | undefined,
  totalDistanceKm: number,
  consistLengthKmByTrain?: Record<string, number>
): StationThroatExclusionResult {
  const holdsByTrain: Record<string, StationThroatExclusionHold> = {};
  const stickyPlatformByTrain: Record<string, Record<string, number>> = {};

  for (const train of trains) {
    stickyPlatformByTrain[train.trainNumber] = {
      ...(assignedPlatformsByTrain?.[train.trainNumber] ?? {}),
    };
  }

  for (const station of stations) {
    if (station.platforms <= 2) continue;
    const layout = computeStationTrackLayout(station, totalDistanceKm, [...stations]);
    if (!layout.isMultiPlatform) continue;

    const berth = computeStationBerthLimits(
      station,
      totalDistanceKm,
      stations,
      DEFAULT_BERTH_FOULING_MARGIN_KM
    );

    // Preserve sticky platform reservation for any train occupying [entryStartKm .. exitEndKm]
    const stationOccupiedPfs = new Set<number>();
    for (const train of trains) {
      const pf = stickyPlatformByTrain[train.trainNumber]?.[station.code];
      if (pf !== undefined) stationOccupiedPfs.add(pf);
    }
    for (const train of trains) {
      const tel = telemetryByTrain[train.trainNumber];
      if (!tel) continue;
      if (stickyPlatformByTrain[train.trainNumber]?.[station.code] !== undefined) continue;
      const stop = train.stops.find((s) => s.stationCode === station.code);
      if (!stop) continue;
      const consistLenKm =
        consistLengthKmByTrain?.[train.trainNumber] ?? DEFAULT_THROAT_CONSIST_HALF_SPAN_KM * 2;
      const span = getConsistSpanAroundKm(tel.currentKm, train.direction, consistLenKm, totalDistanceKm);
      if (span.maxKm >= layout.entryStartKm - 0.1 && span.minKm <= layout.exitEndKm + 0.1) {
        const preferred = Math.min(
          Math.max(1, Math.round(station.platforms)),
          Math.max(1, stop.platform ?? (train.direction === 'DOWN' ? 1 : 2))
        );
        const chosen = pickNearestFreePlatform(
          preferred,
          Math.max(1, Math.round(station.platforms)),
          stationOccupiedPfs
        );
        stationOccupiedPfs.add(chosen);
        stickyPlatformByTrain[train.trainNumber]![station.code] = chosen;
      }
    }

    const zones: Array<{ kind: 'ENTRY' | 'EXIT'; startKm: number; endKm: number }> = [];
    if (layout.entryEndKm > layout.entryStartKm + 0.05) {
      zones.push({ kind: 'ENTRY', startKm: layout.entryStartKm, endKm: layout.entryEndKm });
    }
    if (layout.exitEndKm > layout.exitStartKm + 0.05) {
      zones.push({ kind: 'EXIT', startKm: layout.exitStartKm, endKm: layout.exitEndKm });
    }

    for (const zone of zones) {
      interface ZoneContender {
        train: Train;
        rawKm: number;
        status: TrainTelemetry['status'];
        minKm: number;
        maxKm: number;
        consistLenKm: number;
        isDepartingFromStation: boolean;
        clearanceProgress: number;
      }

      const contenders: ZoneContender[] = [];
      for (const train of trains) {
        const tel = telemetryByTrain[train.trainNumber];
        if (!tel) continue;
        const consistLenKm = consistLengthKmByTrain?.[train.trainNumber] ?? DEFAULT_THROAT_CONSIST_HALF_SPAN_KM * 2;
        const span = getConsistSpanAroundKm(tel.currentKm, train.direction, consistLenKm, totalDistanceKm);

        const overlapsZone =
          span.maxKm >= zone.startKm - 0.05 && span.minKm <= zone.endKm + 0.05;
        if (!overlapsZone) continue;

        const isInsideFlatBerth =
          span.minKm >= berth.berthStartKm - 0.05 && span.maxKm <= berth.berthEndKm + 0.05;
        if (tel.status === 'HALTED' && isInsideFlatBerth) {
          // Parked safely inside flat platform bounds; does not foul converging switches
          continue;
        }

        const isDepartingFromStation =
          (train.direction === 'DOWN' && zone.kind === 'EXIT') ||
          (train.direction === 'UP' && zone.kind === 'ENTRY');

        const clearanceProgress =
          train.direction === 'DOWN' ? span.maxKm - zone.startKm : zone.endKm - span.minKm;

        contenders.push({
          train,
          rawKm: tel.currentKm,
          status: tel.status,
          minKm: span.minKm,
          maxKm: span.maxKm,
          consistLenKm,
          isDepartingFromStation,
          clearanceProgress,
        });
      }

      if (contenders.length <= 1) continue;

      // Train furthest through the converging throat keeps the reserved route; others hold clear
      contenders.sort((a, b) => {
        if (a.status !== b.status) {
          if (a.status === 'RUNNING') return -1;
          if (b.status === 'RUNNING') return 1;
        }
        if (Math.abs(b.clearanceProgress - a.clearanceProgress) > 1e-4) {
          return b.clearanceProgress - a.clearanceProgress;
        }
        return a.train.trainNumber.localeCompare(b.train.trainNumber);
      });

      for (let i = 1; i < contenders.length; i++) {
        const held = contenders[i]!;
        const tr = held.train;
        const halfConsist = held.consistLenKm * 0.5;

        if (held.isDepartingFromStation) {
          // Hold departing train strictly inside flat station berth before switch mouth
          const safeBerthCenterKm =
            tr.direction === 'DOWN'
              ? Math.max(0, berth.berthEndKm - halfConsist - 0.08)
              : Math.min(totalDistanceKm, berth.berthStartKm + halfConsist + 0.08);
          holdsByTrain[tr.trainNumber] = {
            heldRawKm:
              tr.direction === 'DOWN'
                ? Math.min(held.rawKm, Math.max(0, safeBerthCenterKm - 0.28))
                : Math.max(held.rawKm, Math.min(totalDistanceKm, safeBerthCenterKm + 0.28)),
            maxLeadKm: tr.direction === 'DOWN' ? berth.berthEndKm - 0.06 : undefined,
            minLeadKm: tr.direction === 'UP' ? berth.berthStartKm + 0.06 : undefined,
            reason: 'STARTER_BERTH_HOLD',
            stationCode: station.code,
          };
        } else {
          // Hold approaching train cleanly on outer HOME approach before switch throat
          const approachLimitKm =
            tr.direction === 'DOWN'
              ? Math.max(0, zone.startKm - halfConsist - DEFAULT_HOME_APPROACH_HOLD_MARGIN_KM)
              : Math.min(
                  totalDistanceKm,
                  zone.endKm + halfConsist + DEFAULT_HOME_APPROACH_HOLD_MARGIN_KM
                );
          holdsByTrain[tr.trainNumber] = {
            heldRawKm:
              tr.direction === 'DOWN'
                ? Math.min(held.rawKm, approachLimitKm)
                : Math.max(held.rawKm, approachLimitKm),
            maxLeadKm:
              tr.direction === 'DOWN' ? Math.max(0, zone.startKm - 0.15) : undefined,
            minLeadKm:
              tr.direction === 'UP' ? Math.min(totalDistanceKm, zone.endKm + 0.15) : undefined,
            reason: 'HOME_APPROACH_HOLD',
            stationCode: station.code,
          };
        }
      }
    }
  }

  return { holdsByTrain, stickyPlatformByTrain };
}
