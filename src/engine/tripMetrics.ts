import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import { normalizeTrainNumber } from '../data/timetableOverrides';
import type { StationEta, TelemetryStatus, Train } from '../types/railway';
import {
  MINUTES_PER_DAY,
  formatMinutesToTime,
  interpolateScheduledState,
  normalizeSimMinutesForTimeline,
  parseTimeToMinutes,
  resolveScheduleTimeline,
} from './routeMath';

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
}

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
  liveStatus?: LiveTrainEnrichment | null
): DelayAdjustedProgressResult {
  const normNum = normalizeTrainNumber(train.trainNumber);
  const liveMatches = Boolean(
    liveStatus &&
      liveStatus.source === 'live' &&
      normalizeTrainNumber(liveStatus.trainNumber) === normNum
  );
  const delayMins = liveMatches
    ? Math.max(0, Math.round(liveStatus!.delayMinutes ?? 0))
    : Math.max(0, Math.round(fallbackDelayMins || 0));

  const delayedEvalMins = ((simMinutes - delayMins) % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const baseState = interpolateScheduledState(train, delayedEvalMins, totalDistanceKm);
  const resolved = resolveScheduleTimeline(train.stops);
  const normSim = normalizeSimMinutesForTimeline(resolved, simMinutes);
  const firstStop = train.stops[0];
  const lastStop = train.stops[train.stops.length - 1];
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

  if (liveMatches && liveStatus) {
    const stops = train.stops;
    const hint = parseShortOfDistanceHint(liveStatus.statusText, stops);
    const liveCurCode = liveStatus.currentStationCode?.trim().toUpperCase();
    const liveNextCode = liveStatus.nextStationCode?.trim().toUpperCase();
    const liveCurStopRecord = liveCurCode
      ? liveStatus.stops.find((ls) => ls.stationCode.trim().toUpperCase() === liveCurCode)
      : undefined;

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
    } else if (liveNextCode) {
      // 2. Explicit upcoming nextStationCode from live API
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
    } else if (liveCurCode) {
      // 3. Explicit currentStationCode from live API
      const curIdx = stops.findIndex((s) => s.stationCode.toUpperCase() === liveCurCode);
      if (curIdx >= 0) {
        const curStop = stops[curIdx]!;
        const nextStop = stops[curIdx + 1] ?? null;
        const arrivedNotDeparted = Boolean(
          liveCurStopRecord?.actualArr && !liveCurStopRecord?.actualDep
        );
        const textMentionsCrossed = Boolean(
          (hint && hint.kind === 'AFTER' && hint.targetIdx === curIdx) ||
            (liveStatus.statusText &&
              /\b(?:crossed|departed|left|passed)\b/i.test(liveStatus.statusText))
        );

        if (arrivedNotDeparted && !textMentionsCrossed) {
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
            nextStop && resolved[curIdx + 1]
              ? Math.max(1, Math.round(resolved[curIdx + 1]!.arrMinutes + delayMins - normSim))
              : null;
          livePositionApplied = true;
        } else if (nextStop) {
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
            const schedTarget = resolved[curIdx + 1]?.arrMinutes ?? 0;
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
    hasLiveDelay: liveMatches,
    livePositionApplied,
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
  liveStatus?: LiveTrainEnrichment | null
): StationEta[] {
  if (timelineStops.length === 0) return [];
  const safeDelay = Math.max(0, Math.round(delayMins || 0));
  const resolved = resolveScheduleTimeline(train.stops);
  const firstTrainAnchor = resolved[0]?.depMinutes ?? resolved[0]?.arrMinutes ?? 0;
  const normSim = normalizeSimMinutesForTimeline(resolved, simMinutes);
  const monotonicSched = buildMonotonicEtaScheduleMinutes(timelineStops, firstTrainAnchor);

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

    if (hint && hint.kind === 'BEFORE') {
      liveMinUpcomingIdx = hint.targetIdx;
    } else if (liveNextCode) {
      const nextIdx = timelineStops.findIndex(
        (s) => s.stationCode.trim().toUpperCase() === liveNextCode
      );
      if (nextIdx >= 0) liveMinUpcomingIdx = nextIdx;
    } else if (liveCurCode) {
      const curIdx = timelineStops.findIndex(
        (s) => s.stationCode.trim().toUpperCase() === liveCurCode
      );
      if (curIdx >= 0) {
        const liveCurRecord = liveStopsByCode.get(liveCurCode);
        const textCrossed = Boolean(
          (hint && hint.kind === 'AFTER' && hint.targetIdx === curIdx) ||
            (liveStatus.statusText &&
              /\b(?:crossed|departed|left|passed)\b/i.test(liveStatus.statusText))
        );
        if (liveCurRecord?.actualArr && !liveCurRecord.actualDep && !textCrossed) {
          liveAtStationIdx = curIdx;
          liveMinUpcomingIdx = curIdx + 1;
        } else if (textCrossed) {
          liveMinUpcomingIdx = curIdx + 1;
        } else {
          // Train has not passed stops downstream of curIdx
          liveMinUpcomingIdx = curIdx + 1;
        }
      }
    }
  }

  return timelineStops.map((eta, idx): StationEta => {
    const code = eta.stationCode.trim().toUpperCase();
    const sched = monotonicSched[idx];
    const stopDelay = Math.max(
      0,
      Math.round(liveStopsByCode.get(code)?.delayMinutes ?? safeDelay)
    );
    const delayedArrMins =
      sched?.arrMins !== null && sched?.arrMins !== undefined
        ? sched.arrMins + stopDelay
        : null;
    const delayedDepMins =
      sched?.depMins !== null && sched?.depMins !== undefined
        ? sched.depMins + stopDelay
        : null;
    const delayedRefMins = delayedDepMins ?? delayedArrMins;

    let status = eta.status;
    if (liveAtStationIdx !== null && idx === liveAtStationIdx) {
      status = 'AT_STATION';
    } else if (liveMinUpcomingIdx !== null) {
      if (idx < liveMinUpcomingIdx && liveAtStationIdx !== idx) {
        status = 'PASSED';
      } else if (idx >= liveMinUpcomingIdx) {
        status = Math.abs(currentKm - eta.distanceKm) <= 0.25 && idx === liveMinUpcomingIdx
          ? 'AT_STATION'
          : 'UPCOMING';
      }
    } else if (
      status === 'PASSED' &&
      stopDelay > 0 &&
      delayedRefMins !== null &&
      delayedRefMins > normSim
    ) {
      status = Math.abs(currentKm - eta.distanceKm) <= 0.25 ? 'AT_STATION' : 'UPCOMING';
    }

    const liveStop = liveStopsByCode.get(code);
    const applyShift = stopDelay > 0 || status !== 'PASSED';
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
