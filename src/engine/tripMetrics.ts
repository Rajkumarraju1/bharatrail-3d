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
    'source' | 'provider' | 'syncedAtIso' | 'trainOverrides'
  > | null;
  fleetTrainDelayMins?: number;
  fleetTrainLastUpdatedIso?: string | null;
}): LiveTrainEnrichment | null {
  const targetNorm = normalizeTrainNumber(params.trainNumber);
  if (
    params.directLiveStatus &&
    params.directLiveStatus.source === 'live' &&
    normalizeTrainNumber(params.directLiveStatus.trainNumber) === targetNorm
  ) {
    return params.directLiveStatus;
  }

  if (params.liveFeedStatus?.source !== 'LIVE CACHE') {
    return null;
  }

  const feedOverride = findFeedOverrideForTrain(
    params.liveFeedStatus.trainOverrides,
    params.trainNumber
  );
  if (!feedOverride) {
    return null;
  }

  const resolvedDelayMins = Math.max(
    0,
    Math.round(feedOverride.delayMins ?? params.fleetTrainDelayMins ?? 0)
  );
  const statusText =
    feedOverride.statusText ??
    (feedOverride.currentStationCode
      ? `LIVE CACHE · At ${feedOverride.currentStationCode}${resolvedDelayMins > 0 ? ` (+${resolvedDelayMins}m)` : ''}`
      : undefined);

  return {
    trainNumber: feedOverride.trainNumber || params.trainNumber,
    stops: feedOverride.stops ?? [],
    journeyDate: '',
    delayMinutes: resolvedDelayMins,
    delayMins: resolvedDelayMins,
    ...(feedOverride.currentStationCode
      ? { currentStationCode: feedOverride.currentStationCode }
      : {}),
    ...(feedOverride.currentStationName
      ? { currentStationName: feedOverride.currentStationName }
      : {}),
    ...(feedOverride.nextStationCode ? { nextStationCode: feedOverride.nextStationCode } : {}),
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
  if (next.source === 'LIVE CACHE') {
    return {
      ...next,
      trainOverrides: {
        ...prev.trainOverrides,
        ...next.trainOverrides,
      },
    };
  }
  if (prev.source === 'LIVE CACHE' && Object.keys(prev.trainOverrides).length > 0) {
    return prev;
  }
  return next;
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

export interface TimelineStatusBadge {
  kind: 'live' | 'schedule_delayed' | 'schedule_fallback' | 'sim_delayed' | 'sim_ontime';
  label: string;
  title: string;
}

/**
 * Resolves the JourneyTimeline header status pill consistently across live API,
 * CORRIDOR FLEET simulation (`GPS` / `CELL_TOWER`), and schedule fallback states.
 */
export function resolveTimelineStatusBadge(params: {
  liveMatchesTrain: boolean;
  liveStatus?: LiveTrainEnrichment | null;
  delayMins: number;
  signalSource?: SignalSource;
}): TimelineStatusBadge {
  const safeDelay = Math.max(0, Math.round(params.delayMins || 0));
  if (params.liveMatchesTrain && params.liveStatus?.source === 'live') {
    const cur = params.liveStatus.currentStationCode?.trim().toUpperCase();
    const pf = params.liveStatus.platform?.trim();
    return {
      kind: 'live',
      label: `${cur ? `At ${cur} · ` : ''}${safeDelay > 0 ? `Delayed ${safeDelay}m` : 'On Time Live'}${pf ? ` · PF ${pf}` : ''}`,
      title: params.liveStatus.statusText ?? 'Live railway status synced',
    };
  }
  if (params.signalSource && params.signalSource !== 'SCHEDULE_INTERPOLATED') {
    if (safeDelay > 0) {
      return {
        kind: 'sim_delayed',
        label: `Sim · +${safeDelay}m`,
        title: `Corridor telemetry simulation (${params.signalSource}) running +${safeDelay}m behind schedule`,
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
      label: `Schedule Est (+${safeDelay}m)`,
      title: `Schedule-interpolated estimate with +${safeDelay}m delay offset`,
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
    const liveStop = liveStopsByCode.get(code);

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
    } else {
      const checkDelay =
        liveStop?.delayMinutes !== undefined ? Math.round(liveStop.delayMinutes) : safeDelay;
      const checkRefMins = (sched?.depMins ?? sched?.arrMins ?? null);
      if (
        status === 'PASSED' &&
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
