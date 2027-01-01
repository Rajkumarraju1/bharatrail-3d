import type {
  Station,
  StationTrackLayout,
  Train,
  TrainDirection,
  TrainTelemetry,
} from '../types/railway';
import {
  DEFAULT_TRACK_HALF_SPACING,
  computeStationTrackLayout,
  computeTerminusDeadEndGapsKm,
  evaluateTurnoutLateralAtKm,
  isKmInIntervals,
  kmToProgress,
  type KmInterval,
} from './routeMath';

export type SignalAspect = 'RED' | 'YELLOW' | 'DOUBLE_YELLOW' | 'GREEN';
export type SignalKind = 'ABS' | 'HOME' | 'STARTER';

export const DEFAULT_ABS_BLOCK_KM = 9.0;
export const MIN_SIGNAL_SEPARATION_KM = 2.6;
export const SIGNAL_HOLD_STOP_KM = 0.55;
export const SIGNAL_CAUTION_APPROACH_KM = 4.2;
export const SIGNAL_LATERAL_CLEARANCE = 0.21;

export interface BlockSignalDef {
  id: string;
  direction: TrainDirection;
  blockIndex: number;
  km: number;
  progress: number;
  blockStartKm: number;
  blockEndKm: number;
  lateralOffset: number;
  kind: SignalKind;
  stationCode?: string;
}

export interface EvaluatedBlockSignal extends BlockSignalDef {
  aspect: SignalAspect;
  clearBlocksAhead: number;
  occupied: boolean;
}

export interface CorridorSignalsByDirection {
  DOWN: BlockSignalDef[];
  UP: BlockSignalDef[];
  all: BlockSignalDef[];
}

export interface EvaluatedSignalsByDirection {
  DOWN: EvaluatedBlockSignal[];
  UP: EvaluatedBlockSignal[];
  all: EvaluatedBlockSignal[];
}

export interface TrainSignalControl {
  nextSignal: EvaluatedBlockSignal | null;
  distanceToSignalKm: number | null;
  shouldHoldAtRed: boolean;
  speedCapKmph: number;
}

function isMajorSignalStation(station: Station, totalDistanceKm: number): boolean {
  return (
    station.isJunction ||
    station.platforms >= 4 ||
    station.distanceKm <= 0.5 ||
    station.distanceKm >= totalDistanceKm - 0.5
  );
}

/**
 * Computes left-hand lateral offset (relative to the corridor centerline) for a signal mast
 * facing an approaching train on `direction`, avoiding fanned platform tracks/decks at yards.
 */
export function computeLeftHandSignalOffset(
  km: number,
  direction: TrainDirection,
  stationLayouts: StationTrackLayout[]
): number {
  const sideSign = direction === 'DOWN' ? -1 : 1;
  let maxTrackAbs = DEFAULT_TRACK_HALF_SPACING;

  for (const layout of stationLayouts) {
    if (!layout.isMultiPlatform) continue;
    if (km < layout.entryStartKm - 0.2 || km > layout.exitEndKm + 0.2) continue;

    for (const track of layout.platformTracks) {
      if (track.side !== sideSign) continue;
      const lat = Math.abs(
        evaluateTurnoutLateralAtKm(
          layout,
          track.platformNumber,
          km,
          sideSign * DEFAULT_TRACK_HALF_SPACING,
          track.trackOffset
        )
      );
      if (lat > maxTrackAbs) {
        maxTrackAbs = lat;
      }
    }

    if (km >= layout.entryEndKm - 0.25 && km <= layout.exitStartKm + 0.25) {
      for (const deckOffset of layout.deckOffsets) {
        if (Math.sign(deckOffset) === sideSign) {
          maxTrackAbs = Math.max(maxTrackAbs, Math.abs(deckOffset) + 0.04);
        }
      }
    }
  }

  return sideSign * (maxTrackAbs + SIGNAL_LATERAL_CLEARANCE);
}

function isInsideStationPlatformDeck(km: number, stationLayouts: StationTrackLayout[]): boolean {
  return stationLayouts.some(
    (layout) => km >= layout.entryEndKm - 0.15 && km <= layout.exitStartKm + 0.15
  );
}

function buildDirectionSignals(
  direction: TrainDirection,
  stations: Station[],
  stationLayouts: StationTrackLayout[],
  totalDistanceKm: number,
  absBlockKm: number,
  deadEndGapsOverride?: readonly KmInterval[]
): BlockSignalDef[] {
  const layoutByCode = new Map<string, StationTrackLayout>();
  for (const l of stationLayouts) {
    layoutByCode.set(l.stationCode, l);
  }

  interface AnchorCandidate {
    km: number;
    kind: SignalKind;
    stationCode?: string;
  }

  const anchors: AnchorCandidate[] = [];

  for (const station of stations) {
    if (!isMajorSignalStation(station, totalDistanceKm)) continue;
    const layout = layoutByCode.get(station.code);
    if (!layout) continue;

    if (direction === 'DOWN') {
      if (station.distanceKm > 1.5 && layout.terminusEnd !== 'START') {
        anchors.push({
          km: Math.max(0.5, layout.entryStartKm - 0.35),
          kind: 'HOME',
          stationCode: station.code,
        });
      }
      if (station.distanceKm < totalDistanceKm - 1.5 && layout.terminusEnd !== 'END') {
        anchors.push({
          km: Math.min(totalDistanceKm - 1.5, Math.max(station.distanceKm + 0.4, layout.exitStartKm + 0.35)),
          kind: 'STARTER',
          stationCode: station.code,
        });
      }
    } else {
      if (station.distanceKm < totalDistanceKm - 1.5 && layout.terminusEnd !== 'END') {
        anchors.push({
          km: Math.min(totalDistanceKm - 0.5, layout.exitEndKm + 0.35),
          kind: 'HOME',
          stationCode: station.code,
        });
      }
      if (station.distanceKm > 1.5 && layout.terminusEnd !== 'START') {
        anchors.push({
          km: Math.max(1.5, Math.min(station.distanceKm - 0.4, layout.entryEndKm - 0.35)),
          kind: 'STARTER',
          stationCode: station.code,
        });
      }
    }
  }

  // Sort anchors strictly along direction of travel
  anchors.sort((a, b) => (direction === 'DOWN' ? a.km - b.km : b.km - a.km));

  // Deduplicate anchors that are closer than MIN_SIGNAL_SEPARATION_KM
  const filteredAnchors: AnchorCandidate[] = [];
  for (const cand of anchors) {
    const prev = filteredAnchors[filteredAnchors.length - 1];
    if (prev && Math.abs(cand.km - prev.km) < MIN_SIGNAL_SEPARATION_KM) {
      continue;
    }
    filteredAnchors.push(cand);
  }

  // Insert ABS block signals cleanly between anchors and corridor ends
  const endKm = direction === 'DOWN' ? totalDistanceKm - 1.2 : 1.2;
  const startKm = direction === 'DOWN' ? 0.5 : totalDistanceKm - 0.5;
  const fullList: AnchorCandidate[] = [];

  const pushIntervalAbs = (fromKm: number, toKm: number, includeFrom: boolean) => {
    const signedDist = toKm - fromKm;
    const dist = Math.abs(signedDist);
    if (dist < absBlockKm * 1.15) return;
    const segments = Math.max(1, Math.round(dist / absBlockKm));
    const startIdx = includeFrom ? 0 : 1;
    for (let i = startIdx; i < segments; i++) {
      const km = fromKm + (i / segments) * signedDist;
      if (Math.abs(km - toKm) < MIN_SIGNAL_SEPARATION_KM) continue;
      if (isInsideStationPlatformDeck(km, stationLayouts)) continue;
      fullList.push({ km, kind: 'ABS' });
    }
  };

  if (filteredAnchors.length === 0) {
    pushIntervalAbs(startKm, endKm, true);
  } else {
    pushIntervalAbs(startKm, filteredAnchors[0]!.km, true);
    for (let i = 0; i < filteredAnchors.length; i++) {
      const cur = filteredAnchors[i]!;
      fullList.push(cur);
      const nextTarget = i + 1 < filteredAnchors.length ? filteredAnchors[i + 1]!.km : endKm;
      pushIntervalAbs(cur.km, nextTarget, false);
    }
  }

  // Enforce monotonic travel order and minimum separation
  fullList.sort((a, b) => (direction === 'DOWN' ? a.km - b.km : b.km - a.km));
  const cleanList: AnchorCandidate[] = [];
  for (const item of fullList) {
    const prev = cleanList[cleanList.length - 1];
    if (prev && Math.abs(item.km - prev.km) < MIN_SIGNAL_SEPARATION_KM) {
      if (prev.kind === 'ABS' && item.kind !== 'ABS') {
        cleanList[cleanList.length - 1] = item;
      }
      continue;
    }
    cleanList.push(item);
  }

  // Exclude any signals falling inside a mid-corridor stub terminus dead-end gap
  const deadEndGaps =
    deadEndGapsOverride ?? computeTerminusDeadEndGapsKm(stationLayouts, totalDistanceKm);
  const gapCheckedList =
    deadEndGaps.length === 0
      ? cleanList
      : cleanList.filter((item) => !isKmInIntervals(item.km, deadEndGaps));

  return gapCheckedList.map((entry, idx) => {
    const nextEntry = gapCheckedList[idx + 1];
    const blockEndKm = nextEntry
      ? nextEntry.km
      : direction === 'DOWN'
        ? totalDistanceKm
        : 0;
    const stationPart = entry.stationCode ? `-${entry.stationCode}` : '';
    return {
      id: `${direction}-${entry.kind}${stationPart}-${idx}`,
      direction,
      blockIndex: idx,
      km: Number(entry.km.toFixed(3)),
      progress: kmToProgress(entry.km, totalDistanceKm),
      blockStartKm: Number(entry.km.toFixed(3)),
      blockEndKm: Number(blockEndKm.toFixed(3)),
      lateralOffset: computeLeftHandSignalOffset(entry.km, direction, stationLayouts),
      kind: entry.kind,
      stationCode: entry.stationCode,
    };
  });
}

/**
 * Partitions the corridor spline (`progress 0..1`) into sequential ABS / Home / Starter signal
 * blocks for both `DOWN` and `UP` lines.
 */
export function buildCorridorSignals(
  stations: Station[],
  totalDistanceKm: number,
  absBlockKm: number = DEFAULT_ABS_BLOCK_KM,
  deadEndGapsOverride?: readonly KmInterval[]
): CorridorSignalsByDirection {
  const stationLayouts = stations.map((s) =>
    computeStationTrackLayout(s, totalDistanceKm, stations)
  );
  const downSignals = buildDirectionSignals(
    'DOWN',
    stations,
    stationLayouts,
    totalDistanceKm,
    absBlockKm,
    deadEndGapsOverride
  );
  const upSignals = buildDirectionSignals(
    'UP',
    stations,
    stationLayouts,
    totalDistanceKm,
    absBlockKm,
    deadEndGapsOverride
  );

  return {
    DOWN: downSignals,
    UP: upSignals,
    all: [...downSignals, ...upSignals],
  };
}

export const ASPECT_CODE_RED = 0;
export const ASPECT_CODE_YELLOW = 1;
export const ASPECT_CODE_DOUBLE_YELLOW = 2;
export const ASPECT_CODE_GREEN = 3;

export function aspectFromCode(code: number): SignalAspect {
  if (code <= ASPECT_CODE_RED) return 'RED';
  if (code === ASPECT_CODE_YELLOW) return 'YELLOW';
  if (code === ASPECT_CODE_DOUBLE_YELLOW) return 'DOUBLE_YELLOW';
  return 'GREEN';
}

export function aspectCodeFromClearBlockCount(clearBlocksAhead: number): number {
  if (clearBlocksAhead <= 0) return ASPECT_CODE_RED;
  if (clearBlocksAhead === 1) return ASPECT_CODE_YELLOW;
  if (clearBlocksAhead === 2) return ASPECT_CODE_DOUBLE_YELLOW;
  return ASPECT_CODE_GREEN;
}

/**
 * Evaluates a single signal aspect given a precomputed array of block occupancy booleans
 * ahead along that direction (`occupiedBlocks[blockIndex]`).
 */
export function aspectFromClearBlockCount(clearBlocksAhead: number): SignalAspect {
  return aspectFromCode(aspectCodeFromClearBlockCount(clearBlocksAhead));
}

/**
 * Determines if a train at `trainKm` occupies a block `[blockStartKm, blockEndKm]` on its direction.
 * Trains stabled/halted inside terminal bay ends (`<= 0.12 km` or `>= totalDistanceKm - 0.12 km`) do
 * not lock mainline blocks once cleared into terminal platforms.
 */
function isTrainOccupyingBlock(
  trainKm: number,
  trainStatus: TrainTelemetry['status'] | undefined,
  signal: BlockSignalDef,
  isLastBlock: boolean,
  totalDistanceKm: number
): boolean {
  if (
    trainStatus === 'HALTED' &&
    (trainKm <= 0.12 || trainKm >= totalDistanceKm - 0.12)
  ) {
    return false;
  }

  const tol = 0.02;
  if (signal.direction === 'DOWN') {
    if (isLastBlock) {
      return trainKm >= signal.blockStartKm - tol && trainKm <= signal.blockEndKm;
    }
    return trainKm >= signal.blockStartKm - tol && trainKm < signal.blockEndKm - tol;
  }

  if (isLastBlock) {
    return trainKm <= signal.blockStartKm + tol && trainKm >= signal.blockEndKm;
  }
  return trainKm <= signal.blockStartKm + tol && trainKm > signal.blockEndKm + tol;
}

/**
 * Zero-allocation occupancy + 4-aspect evaluator writing integer aspect codes directly
 * into caller-provided `Uint8Array` buffers (safe for 60/120Hz `useFrame`).
 */
export function evaluateDirectionAspectsInto(
  signals: BlockSignalDef[],
  trains: Train[],
  telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined>,
  totalDistanceKm: number,
  occupiedOut: Uint8Array,
  aspectOut: Uint8Array
): void {
  const sigCount = signals.length;
  const trainCount = trains.length;

  for (let i = 0; i < sigCount; i++) {
    const sig = signals[i]!;
    const isLast = i === sigCount - 1;
    let isOcc = 0;

    for (let t = 0; t < trainCount; t++) {
      const train = trains[t]!;
      if (train.direction !== sig.direction) continue;
      const tel = telemetryByTrain[train.trainNumber];
      if (!tel) continue;

      if (isTrainOccupyingBlock(tel.currentKm, tel.status, sig, isLast, totalDistanceKm)) {
        isOcc = 1;
        break;
      }
    }
    occupiedOut[i] = isOcc;
  }

  for (let i = 0; i < sigCount; i++) {
    let clearBlocksAhead = 0;
    for (let look = 0; look < 3; look++) {
      const checkIdx = i + look;
      if (checkIdx >= sigCount) {
        clearBlocksAhead += 1;
        continue;
      }
      if (occupiedOut[checkIdx] !== 0) {
        break;
      }
      clearBlocksAhead += 1;
    }
    aspectOut[i] = aspectCodeFromClearBlockCount(clearBlocksAhead);
  }
}

export function evaluateDirectionSignals(
  signals: BlockSignalDef[],
  trains: Train[],
  telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined>,
  totalDistanceKm: number
): EvaluatedBlockSignal[] {
  const occupied = new Uint8Array(signals.length);
  const aspects = new Uint8Array(signals.length);
  evaluateDirectionAspectsInto(
    signals,
    trains,
    telemetryByTrain,
    totalDistanceKm,
    occupied,
    aspects
  );

  return signals.map((sig, i) => {
    let clearBlocksAhead = 0;
    for (let look = 0; look < 3; look++) {
      const checkIdx = i + look;
      if (checkIdx >= signals.length) {
        clearBlocksAhead += 1;
        continue;
      }
      if (occupied[checkIdx] !== 0) {
        break;
      }
      clearBlocksAhead += 1;
    }

    return {
      ...sig,
      occupied: occupied[i] !== 0,
      clearBlocksAhead,
      aspect: aspectFromCode(aspects[i]!),
    };
  });
}

/**
 * Evaluates all `DOWN` and `UP` corridor signals under 4-aspect Indian Railways logic.
 */
export function evaluateBlockSignals(
  corridorSignals: CorridorSignalsByDirection,
  trains: Train[],
  telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined>,
  totalDistanceKm: number
): EvaluatedSignalsByDirection {
  const downEval = evaluateDirectionSignals(
    corridorSignals.DOWN,
    trains,
    telemetryByTrain,
    totalDistanceKm
  );
  const upEval = evaluateDirectionSignals(
    corridorSignals.UP,
    trains,
    telemetryByTrain,
    totalDistanceKm
  );

  return {
    DOWN: downEval,
    UP: upEval,
    all: [...downEval, ...upEval],
  };
}

/**
 * Resolves speed modulation (`YELLOW` / `DOUBLE_YELLOW` restriction) and safe stop holding
 * before a `RED` signal ahead for a specific train, including approach holds when the
 * station throat ahead is occupied or has no empty conflict-free platform.
 */
export interface ThroatPathCheckResult {
  clear: boolean;
  reason: 'CLEAR' | 'THROAT_OCCUPIED' | 'NO_EMPTY_PLATFORM';
  assignedPlatform?: number;
}

export const DEFAULT_THROAT_CONSIST_HALF_SPAN_KM = 1.45;

/**
 * Checks whether `incomingTrain` has both a clear switch throat and an unoccupied platform berth
 * at `station` before accepting a `HOME` or `STARTER` signal aspect.
 */
export function checkStationThroatPathClear(
  layout: StationTrackLayout,
  station: Station,
  incomingTrain: Train,
  trains: readonly Train[],
  telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'> | undefined>,
  assignedPlatformsByTrain: Record<string, Record<string, number> | undefined>,
  totalDistanceKm: number,
  foulingMarginKm: number = 0.14,
  mode: 'HOME' | 'STARTER' = 'HOME'
): ThroatPathCheckResult {
  const isStarter = mode === 'STARTER';
  const throatIsEntry = isStarter
    ? incomingTrain.direction === 'UP'
    : incomingTrain.direction === 'DOWN';
  const approachThroatStart = throatIsEntry
    ? Math.max(0, layout.entryStartKm - 0.1)
    : Math.max(0, layout.exitStartKm - foulingMarginKm);
  const approachThroatEnd = throatIsEntry
    ? Math.min(totalDistanceKm, layout.entryEndKm + foulingMarginKm)
    : Math.min(totalDistanceKm, layout.exitEndKm + 0.1);

  const incomingPf =
    assignedPlatformsByTrain[incomingTrain.trainNumber]?.[station.code] ??
    incomingTrain.stops.find((s) => s.stationCode === station.code)?.platform ??
    (incomingTrain.direction === 'DOWN' ? 1 : 2);
  const incomingSide: -1 | 1 = incomingPf % 2 === 1 ? -1 : 1;
  const mainlineSide: -1 | 1 = incomingTrain.direction === 'DOWN' ? -1 : 1;
  const requiresCrossover = incomingSide !== mainlineSide;

  const occupiedPlatforms = new Set<number>();
  const stationTol = 0.35;

  for (const other of trains) {
    if (other.trainNumber === incomingTrain.trainNumber) continue;
    const otherTel = telemetryByTrain[other.trainNumber];
    if (!otherTel) continue;

    // 1. Check whether another train is fouling/traversing the approach throat or diamond crossover
    const otherAtTerminalBuffer =
      otherTel.status === 'HALTED' &&
      (otherTel.currentKm <= 0.12 || otherTel.currentKm >= totalDistanceKm - 0.12);

    if (!otherAtTerminalBuffer) {
      const otherHalfSpan = otherTel.status === 'RUNNING' ? DEFAULT_THROAT_CONSIST_HALF_SPAN_KM : 0.25;
      const otherMinKm = Math.max(0, otherTel.currentKm - otherHalfSpan);
      const otherMaxKm = Math.min(totalDistanceKm, otherTel.currentKm + otherHalfSpan);
      const overlapsApproachThroat =
        otherMaxKm >= approachThroatStart && otherMinKm <= approachThroatEnd;
      const inFlatPlatform =
        otherMinKm >= layout.entryEndKm + foulingMarginKm &&
        otherMaxKm <= layout.exitStartKm - foulingMarginKm;
      const onCrossSideSameThroat =
        requiresCrossover && otherTel.status === 'RUNNING' && overlapsApproachThroat;
      if (
        overlapsApproachThroat &&
        !inFlatPlatform &&
        (isStarter ||
          other.direction === incomingTrain.direction ||
          onCrossSideSameThroat ||
          otherTel.status === 'RUNNING')
      ) {
        return { clear: false, reason: 'THROAT_OCCUPIED', assignedPlatform: incomingPf };
      }
    }

    // 2. For arriving HOME signals, check whether this train occupies a platform berth at `station`
    if (!isStarter && Math.abs(otherTel.currentKm - station.distanceKm) <= stationTol) {
      const otherPf =
        assignedPlatformsByTrain[other.trainNumber]?.[station.code] ??
        other.stops.find((s) => s.stationCode === station.code)?.platform;
      if (otherPf !== undefined) {
        occupiedPlatforms.add(otherPf);
        if (otherPf === incomingPf) {
          return { clear: false, reason: 'NO_EMPTY_PLATFORM', assignedPlatform: incomingPf };
        }
      }
    }
  }

  if (!isStarter && occupiedPlatforms.size >= Math.max(1, Math.round(station.platforms))) {
    return { clear: false, reason: 'NO_EMPTY_PLATFORM', assignedPlatform: incomingPf };
  }

  return { clear: true, reason: 'CLEAR', assignedPlatform: incomingPf };
}

export function evaluateTrainSignalControl(
  train: Train,
  currentKm: number,
  nominalSpeedKmph: number,
  evaluatedSignals: EvaluatedSignalsByDirection,
  approachClearance?: Pick<ThroatPathCheckResult, 'clear'>
): TrainSignalControl {
  const dirSignals = train.direction === 'DOWN' ? evaluatedSignals.DOWN : evaluatedSignals.UP;
  let nextSignal: EvaluatedBlockSignal | null = null;
  let bestDist = Infinity;

  for (const sig of dirSignals) {
    const forwardDist =
      train.direction === 'DOWN' ? sig.km - currentKm : currentKm - sig.km;
    if (forwardDist > 0.02 && forwardDist < bestDist) {
      bestDist = forwardDist;
      nextSignal = sig;
    }
  }

  if (!nextSignal || !Number.isFinite(bestDist)) {
    return {
      nextSignal: null,
      distanceToSignalKm: null,
      shouldHoldAtRed: false,
      speedCapKmph: Infinity,
    };
  }

  let speedCapKmph = Infinity;
  let shouldHoldAtRed = false;
  const effectiveAspect: SignalAspect =
    approachClearance &&
    !approachClearance.clear &&
    (nextSignal.kind === 'HOME' || nextSignal.kind === 'STARTER')
      ? 'RED'
      : nextSignal.aspect;

  if (effectiveAspect === 'RED') {
    if (bestDist <= SIGNAL_HOLD_STOP_KM) {
      shouldHoldAtRed = true;
      speedCapKmph = 0;
    } else if (bestDist <= SIGNAL_CAUTION_APPROACH_KM) {
      const frac =
        (bestDist - SIGNAL_HOLD_STOP_KM) /
        Math.max(0.1, SIGNAL_CAUTION_APPROACH_KM - SIGNAL_HOLD_STOP_KM);
      // Taper caution approach speed smoothly down toward 0 before stop point
      speedCapKmph = Math.max(4, Math.min(nominalSpeedKmph, 12 + frac * 42));
    } else {
      // Train has passed a YELLOW signal and is running in a single-clear caution block
      speedCapKmph = Math.min(nominalSpeedKmph, 54);
    }
  } else if (nextSignal.aspect === 'YELLOW') {
    if (bestDist <= 6.5) {
      speedCapKmph = Math.min(nominalSpeedKmph, 56);
    }
  } else if (nextSignal.aspect === 'DOUBLE_YELLOW') {
    if (bestDist <= 7.0) {
      speedCapKmph = Math.min(nominalSpeedKmph, Math.max(68, nominalSpeedKmph * 0.78));
    }
  }

  return {
    nextSignal,
    distanceToSignalKm: bestDist,
    shouldHoldAtRed,
    speedCapKmph,
  };
}
