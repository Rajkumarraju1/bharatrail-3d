import type {
  CorridorDataset,
  SignalSource,
  Station,
  TelemetryStatus,
  Train,
  TrainTelemetry,
} from '../types/railway';
import {
  DEFAULT_BERTH_FOULING_MARGIN_KM,
  resolveCorridorPlatformAssignments,
} from './platformConflict';
import {
  MINUTES_PER_DAY,
  computeStationTrackLayout,
  formatMinutesToTime,
  interpolateScheduledState,
  parseTimeToMinutes,
  resolveScheduleTimeline,
} from './routeMath';
import {
  type CorridorSignalsByDirection,
  SIGNAL_HOLD_STOP_KM,
  buildCorridorSignals,
  checkStationThroatPathClear,
  evaluateBlockSignals,
  evaluateTrainSignalControl,
} from './signaling';
import { type RunDayOffset, resolveTrainRunMetadata } from './trainSearch';
import {
  type TrainRunLifecycleState,
  evaluateTrainOperatingCalendar,
} from './tripMetrics';

export type SimSpeed = 1;
export const REAL_TIME_SIM_SPEED: SimSpeed = 1;
export const MAX_FRAME_DELTA_SECONDS = 0.05;
export const IST_UTC_OFFSET_MINUTES = 330;
export const DEFAULT_SIM_BASE_CLOCK_MINS = 9 * 60;

const IST_MONTHS_SHORT = [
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

/**
 * Computes India Standard Time (UTC+05:30 / Asia/Kolkata) minutes since midnight in [0..1439]
 * strictly via UTC offset arithmetic without requiring any external service or OS timezone lookup.
 */
export function getIstMinutesOfDay(date: Date = new Date()): number {
  const timeMs = date.getTime();
  if (!Number.isFinite(timeMs)) return 0;
  const shiftedMs = timeMs + IST_UTC_OFFSET_MINUTES * 60_000;
  const totalMins = Math.floor(shiftedMs / 60_000);
  return ((totalMins % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

export interface FormattedIstClock {
  minutesOfDay: number;
  timeString: string;
  timeWithSeconds: string;
  dateString: string;
}

export function formatIstClockAndDate(date: Date = new Date()): FormattedIstClock {
  const timeMs = date.getTime();
  const safeMs = Number.isFinite(timeMs) ? timeMs : Date.now();
  const shifted = new Date(safeMs + IST_UTC_OFFSET_MINUTES * 60_000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const month = IST_MONTHS_SHORT[shifted.getUTCMonth()] ?? 'Jan';
  const year = shifted.getUTCFullYear();

  return {
    minutesOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    timeString: `${hh}:${mm} IST`,
    timeWithSeconds: `${hh}:${mm}:${ss} IST`,
    dateString: `${dd} ${month} ${year}`,
  };
}

export const ACCEL_LIMIT_KMPH_PER_SEC: Record<Train['category'], number> = {
  'Vande Bharat': 3.2,
  Shatabdi: 2.6,
  Intercity: 2.2,
  'Mail/Express': 1.9,
};

export const DECEL_LIMIT_KMPH_PER_SEC: Record<Train['category'], number> = {
  'Vande Bharat': 3.8,
  Shatabdi: 3.2,
  Intercity: 2.8,
  'Mail/Express': 2.5,
};

/**
 * Ramps instantaneous speed smoothly toward `targetSpeedKmph` subject to category
 * acceleration/deceleration limits (km/h per simulated second).
 */
export function rampSpeedKmph(
  currentSpeedKmph: number,
  targetSpeedKmph: number,
  category: Train['category'],
  simDeltaSeconds: number
): number {
  const safeCurrent = Number.isFinite(currentSpeedKmph) ? Math.max(0, currentSpeedKmph) : 0;
  const safeTarget = Number.isFinite(targetSpeedKmph) ? Math.max(0, targetSpeedKmph) : 0;
  if (!Number.isFinite(simDeltaSeconds) || simDeltaSeconds <= 0) {
    return safeCurrent;
  }

  const diff = safeTarget - safeCurrent;
  const maxRate =
    diff >= 0 ? ACCEL_LIMIT_KMPH_PER_SEC[category] : DECEL_LIMIT_KMPH_PER_SEC[category];
  const maxStep = maxRate * simDeltaSeconds;

  if (Math.abs(diff) <= maxStep) {
    return safeTarget;
  }
  return Math.max(0, safeCurrent + Math.sign(diff) * maxStep);
}

export function clampSimDeltaSeconds(
  rawDeltaSeconds: number,
  maxStep: number = MAX_FRAME_DELTA_SECONDS
): number {
  if (!Number.isFinite(rawDeltaSeconds) || rawDeltaSeconds <= 0) return 0;
  return Math.min(rawDeltaSeconds, maxStep);
}

export interface TrainSimProfile {
  startMinutes: number;
  endMinutes: number;
  durationMinutes: number;
  initialPhaseMinutes: number;
  delayMins: number;
}

export interface SimulationState {
  elapsedSimMins: number;
  simSpeed: SimSpeed;
  deadZoneActive: boolean;
  baseClockMins?: number;
  istSynced?: boolean;
  profilesByTrain: Record<string, TrainSimProfile>;
  lastLivePingIsoByTrain: Record<string, string>;
  speedKmphByTrain: Record<string, number>;
  holdShiftMinsByTrain?: Record<string, number>;
  runDayOffsetByTrain?: Record<string, RunDayOffset>;
  corridorContext?: {
    trains: Train[];
    stations?: Station[];
    totalDistanceKm: number;
    signals?: CorridorSignalsByDirection;
  };
}

export function getCorridorClockMinutes(
  state: Pick<SimulationState, 'baseClockMins' | 'elapsedSimMins'>
): number {
  const base = state.baseClockMins ?? DEFAULT_SIM_BASE_CLOCK_MINS;
  const raw = base + state.elapsedSimMins;
  return ((raw % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

export function setTrainRunDayOffset(
  state: SimulationState,
  trainNumber: string,
  dayOffset: RunDayOffset
): SimulationState {
  const nextSpeeds = { ...state.speedKmphByTrain };
  if (dayOffset !== 0) {
    nextSpeeds[trainNumber] = 0;
  }
  return {
    ...state,
    runDayOffsetByTrain: {
      ...state.runDayOffsetByTrain,
      [trainNumber]: dayOffset,
    },
    speedKmphByTrain: nextSpeeds,
  };
}

const DEFAULT_DELAY_BY_CATEGORY: Record<Train['category'], number> = {
  Shatabdi: 0,
  'Vande Bharat': 0,
  Intercity: 4,
  'Mail/Express': 8,
};

function parseAnchorDate(nowDateOrIso: Date | string): Date {
  if (nowDateOrIso instanceof Date) {
    return Number.isFinite(nowDateOrIso.getTime()) ? nowDateOrIso : new Date();
  }
  const parsed = new Date(nowDateOrIso);
  return Number.isFinite(parsed.getTime()) ? parsed : new Date();
}

/**
 * Initializes real-time (1x IST) telemetry state for a loaded corridor dataset,
 * anchored to current India Standard Time (UTC+05:30).
 */
export function createSimulationState(
  dataset: CorridorDataset,
  nowDateOrIso: Date | string = new Date()
): SimulationState {
  const anchorDate = parseAnchorDate(nowDateOrIso);
  const nowIso = anchorDate.toISOString();
  const istMins = getIstMinutesOfDay(anchorDate);

  const profilesByTrain: Record<string, TrainSimProfile> = {};
  const lastLivePingIsoByTrain: Record<string, string> = {};
  const speedKmphByTrain: Record<string, number> = {};
  const holdShiftMinsByTrain: Record<string, number> = {};

  dataset.trains.forEach((train, idx) => {
    const timeline = resolveScheduleTimeline(train.stops);
    const startMinutes = timeline[0]?.depMinutes ?? 0;
    const endMinutes = timeline[timeline.length - 1]?.arrMinutes ?? startMinutes + 300;
    const durationMinutes = Math.max(60, endMinutes - startMinutes);
    const initialPhaseMinutes = ((idx + 0.32) / Math.max(1, dataset.trains.length)) * durationMinutes;
    const delayMins = DEFAULT_DELAY_BY_CATEGORY[train.category];

    profilesByTrain[train.trainNumber] = {
      startMinutes,
      endMinutes,
      durationMinutes,
      initialPhaseMinutes,
      delayMins,
    };
    lastLivePingIsoByTrain[train.trainNumber] = nowIso;
    holdShiftMinsByTrain[train.trainNumber] = 0;

    const scheduleEvalMins = (istMins - delayMins + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const initialSched = interpolateScheduledState(
      train,
      scheduleEvalMins,
      dataset.corridor.totalDistanceKm
    );
    speedKmphByTrain[train.trainNumber] = initialSched.speedKmph;
  });

  const signals = buildCorridorSignals(dataset.stations, dataset.corridor.totalDistanceKm);

  return {
    elapsedSimMins: 0,
    simSpeed: REAL_TIME_SIM_SPEED,
    deadZoneActive: false,
    baseClockMins: istMins,
    istSynced: true,
    profilesByTrain,
    lastLivePingIsoByTrain,
    speedKmphByTrain,
    holdShiftMinsByTrain,
    runDayOffsetByTrain: {},
    corridorContext: {
      trains: dataset.trains,
      stations: dataset.stations,
      totalDistanceKm: dataset.corridor.totalDistanceKm,
      signals,
    },
  };
}

/**
 * Syncs the simulation clock immediately to real-world India Standard Time (UTC+05:30)
 * at `1x` speed, resetting hold offsets and re-anchoring train speeds to current IST schedules.
 */
export function syncSimulationToRealIst(
  state: SimulationState,
  nowDate: Date = new Date()
): SimulationState {
  const istMins = getIstMinutesOfDay(nowDate);
  const resetHolds: Record<string, number> = {};
  const nextSpeeds: Record<string, number> = { ...state.speedKmphByTrain };

  for (const key of Object.keys(state.profilesByTrain)) {
    resetHolds[key] = 0;
  }

  if (state.corridorContext) {
    for (const train of state.corridorContext.trains) {
      const profile = state.profilesByTrain[train.trainNumber];
      const baseDelay = profile?.delayMins ?? 0;
      const dayOffset = state.runDayOffsetByTrain?.[train.trainNumber] ?? 0;
      const runMeta =
        dayOffset !== 0 ? resolveTrainRunMetadata(train, dayOffset, istMins) : null;
      if (runMeta && runMeta.runStatus !== 'LIVE') {
        nextSpeeds[train.trainNumber] = 0;
        continue;
      }
      const scheduleEvalMins = (istMins - baseDelay + MINUTES_PER_DAY) % MINUTES_PER_DAY;
      const sched = interpolateScheduledState(
        train,
        scheduleEvalMins,
        state.corridorContext.totalDistanceKm
      );
      nextSpeeds[train.trainNumber] = sched.speedKmph;
    }
  }

  return {
    ...state,
    elapsedSimMins: 0,
    simSpeed: REAL_TIME_SIM_SPEED,
    baseClockMins: istMins,
    istSynced: true,
    holdShiftMinsByTrain: resetHolds,
    speedKmphByTrain: nextSpeeds,
  };
}

/**
 * Applies optional live delay updates retrieved from a quota-safe external feed without
 * disturbing offline simulation when overrides are absent.
 */
export function applyLiveFeedOverridesToSimulation(
  state: SimulationState,
  overrides: Record<string, { delayMins?: number }>
): SimulationState {
  const nextProfiles: Record<string, TrainSimProfile> = { ...state.profilesByTrain };
  let changed = false;

  for (const [trainNo, override] of Object.entries(overrides)) {
    const prev = nextProfiles[trainNo];
    if (!prev || override.delayMins === undefined || !Number.isFinite(override.delayMins)) {
      continue;
    }
    const clampedDelay = Math.max(0, Math.round(override.delayMins));
    if (prev.delayMins !== clampedDelay) {
      nextProfiles[trainNo] = { ...prev, delayMins: clampedDelay };
      changed = true;
    }
  }

  return changed ? { ...state, profilesByTrain: nextProfiles } : state;
}

function getEffectiveClockForProfile(
  elapsedSimMins: number,
  profile: TrainSimProfile | undefined,
  holdShiftMins = 0,
  istSynced = false,
  baseClockMins = DEFAULT_SIM_BASE_CLOCK_MINS
): number {
  const rawElapsed = Math.max(0, elapsedSimMins - holdShiftMins);
  if (istSynced) {
    return ((baseClockMins + rawElapsed) % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  }
  if (!profile) return 0;
  const totalWindow = profile.durationMinutes + profile.delayMins;
  const cycleOffset = (profile.initialPhaseMinutes + rawElapsed) % totalWindow;
  return profile.startMinutes + cycleOffset;
}

function evaluateTargetSpeedKmph(
  train: Train,
  idx: number,
  elapsedSimMins: number,
  profile: TrainSimProfile | undefined,
  totalDistanceKm: number,
  deadZoneActive: boolean,
  dayOffset: RunDayOffset = 0,
  holdShiftMins = 0,
  istSynced = false,
  baseClockMins = DEFAULT_SIM_BASE_CLOCK_MINS
): number {
  const corridorClock = baseClockMins + elapsedSimMins;
  if (dayOffset !== 0) {
    const runMeta = resolveTrainRunMetadata(train, dayOffset, corridorClock);
    if (runMeta.runStatus !== 'LIVE') {
      return 0;
    }
  }

  const delayMins = profile?.delayMins ?? 0;
  const actualClockMins = getEffectiveClockForProfile(
    elapsedSimMins,
    profile,
    holdShiftMins,
    istSynced,
    baseClockMins
  );
  const scheduleEvalMins = (actualClockMins - delayMins + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const scheduledState = interpolateScheduledState(train, scheduleEvalMins, totalDistanceKm);
  let target = scheduledState.speedKmph;

  // Apply gentle low-frequency sensor drift before rate-limited speed ramping
  if (!deadZoneActive && scheduledState.status === 'RUNNING' && target > 8) {
    target = Math.max(0, target + Math.sin(elapsedSimMins * 0.45 + idx * 1.7) * 0.6);
  }
  return target;
}

/**
 * Advances real-time (1x IST) corridor progression from delta seconds, smoothly ramping
 * each train's real schedule/live speed (km/h/s limits) and enforcing 4-aspect ABS signal holds.
 */
export function advanceSimulation(
  state: SimulationState,
  deltaSeconds: number,
  nowIso: string = new Date().toISOString()
): SimulationState {
  if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) {
    return state;
  }

  const deltaSimMins = (deltaSeconds / 60) * REAL_TIME_SIM_SPEED;
  const nextElapsedSimMins = state.elapsedSimMins + deltaSimMins;
  const simDeltaSeconds = deltaSeconds * REAL_TIME_SIM_SPEED;

  const nextLastPing = state.deadZoneActive
    ? state.lastLivePingIsoByTrain
    : Object.fromEntries(
        Object.keys(state.profilesByTrain).map((trainNumber) => [trainNumber, nowIso])
      );

  const nextSpeedByTrain: Record<string, number> = { ...state.speedKmphByTrain };
  const nextHoldShiftByTrain: Record<string, number> = { ...(state.holdShiftMinsByTrain ?? {}) };

  if (state.corridorContext) {
    const { trains, totalDistanceKm } = state.corridorContext;
    const corridorSignals =
      state.corridorContext.signals ??
      buildCorridorSignals(state.corridorContext.stations ?? [], totalDistanceKm);
    const baseClockMins = state.baseClockMins ?? DEFAULT_SIM_BASE_CLOCK_MINS;
    const istSynced = Boolean(state.istSynced);
    const corridorClockNow = baseClockMins + state.elapsedSimMins;

    const preStepPositions: Record<string, { currentKm: number; status: TelemetryStatus }> = {};
    for (const train of trains) {
      const profile = state.profilesByTrain[train.trainNumber];
      const baseDelayMins = profile?.delayMins ?? 0;
      const holdShift = nextHoldShiftByTrain[train.trainNumber] ?? 0;
      const dayOffset = state.runDayOffsetByTrain?.[train.trainNumber] ?? 0;
      const runMeta =
        dayOffset !== 0
          ? resolveTrainRunMetadata(train, dayOffset, corridorClockNow)
          : null;

      if (runMeta && runMeta.runStatus !== 'LIVE') {
        const anchorStop =
          runMeta.runStatus === 'COMPLETED'
            ? train.stops[train.stops.length - 1]
            : train.stops[0];
        preStepPositions[train.trainNumber] = {
          currentKm: anchorStop?.distanceKm ?? 0,
          status: 'HALTED',
        };
        continue;
      }

      const clockMins = getEffectiveClockForProfile(
        state.elapsedSimMins,
        profile,
        holdShift,
        istSynced,
        baseClockMins
      );
      const scheduleEvalMins = (clockMins - baseDelayMins + MINUTES_PER_DAY) % MINUTES_PER_DAY;
      const sched = interpolateScheduledState(train, scheduleEvalMins, totalDistanceKm);
      preStepPositions[train.trainNumber] = {
        currentKm: sched.currentKm,
        status: sched.status,
      };
    }

    const evaluatedSignals = evaluateBlockSignals(
      corridorSignals,
      trains,
      preStepPositions,
      totalDistanceKm
    );
    const contextStations = state.corridorContext.stations ?? [];
    const preAssignedPlatforms =
      contextStations.length > 0
        ? resolveCorridorPlatformAssignments(contextStations, trains, preStepPositions)
        : {};
    const stationByCode = new Map(contextStations.map((s) => [s.code, s]));
    const layoutByStationCode = new Map<
      string,
      ReturnType<typeof computeStationTrackLayout>
    >();

    trains.forEach((train, idx) => {
      const profile = state.profilesByTrain[train.trainNumber];
      const prevHoldShift = nextHoldShiftByTrain[train.trainNumber] ?? 0;
      const prePos = preStepPositions[train.trainNumber];
      const curKm = prePos?.currentKm ?? train.stops[0]?.distanceKm ?? 0;
      const dayOffset = state.runDayOffsetByTrain?.[train.trainNumber] ?? 0;

      const nominalTarget = evaluateTargetSpeedKmph(
        train,
        idx,
        nextElapsedSimMins,
        profile,
        totalDistanceKm,
        state.deadZoneActive,
        dayOffset,
        prevHoldShift,
        istSynced,
        baseClockMins
      );

      const baseSigCtrl = evaluateTrainSignalControl(train, curKm, nominalTarget, evaluatedSignals);
      let approachClearance: { clear: boolean } | undefined;
      if (
        (baseSigCtrl.nextSignal?.kind === 'HOME' || baseSigCtrl.nextSignal?.kind === 'STARTER') &&
        baseSigCtrl.nextSignal.stationCode
      ) {
        const homeStation = stationByCode.get(baseSigCtrl.nextSignal.stationCode);
        if (homeStation && homeStation.platforms > 2) {
          let layout = layoutByStationCode.get(homeStation.code);
          if (!layout) {
            layout = computeStationTrackLayout(homeStation, totalDistanceKm, contextStations);
            layoutByStationCode.set(homeStation.code, layout);
          }
          approachClearance = checkStationThroatPathClear(
            layout,
            homeStation,
            train,
            trains,
            preStepPositions,
            preAssignedPlatforms,
            totalDistanceKm,
            DEFAULT_BERTH_FOULING_MARGIN_KM,
            baseSigCtrl.nextSignal.kind
          );
        }
      }

      const sigCtrl = evaluateTrainSignalControl(
        train,
        curKm,
        nominalTarget,
        evaluatedSignals,
        approachClearance
      );
      const effectiveTarget =
        nominalTarget <= 0.5 ? nominalTarget : Math.min(nominalTarget, sigCtrl.speedCapKmph);
      const prevSpeed = nextSpeedByTrain[train.trainNumber] ?? nominalTarget;
      const nextSpeed = rampSpeedKmph(
        prevSpeed,
        effectiveTarget,
        train.category,
        simDeltaSeconds
      );
      nextSpeedByTrain[train.trainNumber] = nextSpeed;

      if (nominalTarget <= 0.5) {
        nextHoldShiftByTrain[train.trainNumber] = prevHoldShift;
      } else if (sigCtrl.shouldHoldAtRed) {
        nextHoldShiftByTrain[train.trainNumber] = prevHoldShift + deltaSimMins;
      } else {
        let advanceFraction =
          nominalTarget > 1 && sigCtrl.speedCapKmph < nominalTarget
            ? Math.max(0.05, Math.min(1, nextSpeed / nominalTarget))
            : 1;

        if (sigCtrl.nextSignal?.aspect === 'RED' && profile) {
          const dirSign = train.direction === 'DOWN' ? 1 : -1;
          const holdBoundaryKm = sigCtrl.nextSignal.km - dirSign * SIGNAL_HOLD_STOP_KM;
          const baseDelay = profile.delayMins ?? 0;
          const candidateClock = getEffectiveClockForProfile(
            state.elapsedSimMins + deltaSimMins * advanceFraction,
            profile,
            prevHoldShift,
            istSynced,
            baseClockMins
          );
          const candidateSched = interpolateScheduledState(
            train,
            (candidateClock - baseDelay + MINUTES_PER_DAY) % MINUTES_PER_DAY,
            totalDistanceKm
          );
          const crossesHold =
            (dirSign > 0 && curKm <= holdBoundaryKm && candidateSched.currentKm > holdBoundaryKm) ||
            (dirSign < 0 && curKm >= holdBoundaryKm && candidateSched.currentKm < holdBoundaryKm);
          if (crossesHold) {
            const totalMove = Math.abs(candidateSched.currentKm - curKm);
            const allowedMove = Math.max(0, Math.abs(holdBoundaryKm - curKm));
            const clampScale = totalMove > 1e-4 ? Math.min(1, allowedMove / totalMove) : 0;
            advanceFraction *= clampScale;
            if (clampScale < 0.08) {
              nextSpeedByTrain[train.trainNumber] = 0;
            }
          }
        }

        nextHoldShiftByTrain[train.trainNumber] =
          prevHoldShift + deltaSimMins * Math.max(0, 1 - advanceFraction);
      }
    });
  }

  return {
    ...state,
    elapsedSimMins: nextElapsedSimMins,
    lastLivePingIsoByTrain: nextLastPing,
    speedKmphByTrain: nextSpeedByTrain,
    holdShiftMinsByTrain: nextHoldShiftByTrain,
  };
}

/**
 * Returns the train's active monotonic clock time (in minutes) within its journey window,
 * aligned with `computeStationETAs`.
 */
export function getTrainEffectiveClockMinutes(
  state: SimulationState,
  train: Train
): number {
  const profile = state.profilesByTrain[train.trainNumber];
  const holdShift = state.holdShiftMinsByTrain?.[train.trainNumber] ?? 0;
  const rawElapsed = Math.max(0, state.elapsedSimMins - holdShift);
  if (state.istSynced) {
    const base = state.baseClockMins ?? DEFAULT_SIM_BASE_CLOCK_MINS;
    return ((base + rawElapsed) % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  }
  if (!profile) return 0;

  const totalWindow = profile.durationMinutes + profile.delayMins;
  const cycleOffset = (profile.initialPhaseMinutes + rawElapsed) % totalWindow;
  return profile.startMinutes + cycleOffset;
}

/**
 * Formats the simulation clock starting from a baseline clock anchor (defaults to 09:00).
 */
export function formatSimulationClock(
  elapsedSimMins: number,
  baseClockMins = DEFAULT_SIM_BASE_CLOCK_MINS
): string {
  return formatMinutesToTime(baseClockMins + elapsedSimMins);
}

/**
 * Selects live signal source based on corridor geography:
 * - CELL_TOWER in the Eastern Ghats gradient (80–165 km) & dense metro approaches
 * - GPS along open corridor stretches
 */
export function resolveLiveSignalSource(currentKm: number, totalDistanceKm: number): SignalSource {
  if (currentKm <= 16 || currentKm >= totalDistanceKm - 18) {
    return 'CELL_TOWER';
  }
  if (currentKm >= 80 && currentKm <= 165) {
    return 'CELL_TOWER';
  }
  return 'GPS';
}

export interface NextStationInfo {
  code: string | null;
  platform: number | null;
  etaMins: number | null;
  currentStationCode: string | null;
  currentPlatform: number | null;
}

export interface FleetTrainLifecycleInfo {
  state: TrainRunLifecycleState;
  nextRunLabel: string | null;
}

export interface FleetTelemetrySnapshot {
  telemetryByTrain: Record<string, TrainTelemetry>;
  nextStationByTrain: Record<string, NextStationInfo>;
  clockMinsByTrain: Record<string, number>;
  assignedPlatformsByTrain?: Record<string, Record<string, number>>;
  lifecycleByTrain?: Record<string, FleetTrainLifecycleInfo>;
}

/**
 * Computes live (or Dead-Zone schedule-interpolated) telemetry for every train in the corridor.
 */
export function computeFleetTelemetry(
  dataset: CorridorDataset,
  state: SimulationState,
  nowIso: string = new Date().toISOString(),
  runningDaysByTrain?: Readonly<Record<string, readonly number[]>>
): FleetTelemetrySnapshot {
  const telemetryByTrain: Record<string, TrainTelemetry> = {};
  const nextStationByTrain: Record<string, NextStationInfo> = {};
  const clockMinsByTrain: Record<string, number> = {};
  const lifecycleByTrain: Record<string, FleetTrainLifecycleInfo> = {};
  const anchorDate = parseAnchorDate(nowIso);

  dataset.trains.forEach((train) => {
    const profile = state.profilesByTrain[train.trainNumber];
    const baseDelayMins = profile?.delayMins ?? 0;
    const holdDelayMins = Math.round(state.holdShiftMinsByTrain?.[train.trainNumber] ?? 0);
    let delayMins = baseDelayMins + holdDelayMins;

    // A train running `baseDelayMins` late sits at the track position scheduled earlier,
    // while `holdShiftMins` is already applied inside `getTrainEffectiveClockMinutes`.
    const actualClockMins = getTrainEffectiveClockMinutes(state, train);
    const scheduleEvalMins = (actualClockMins - baseDelayMins + MINUTES_PER_DAY) % MINUTES_PER_DAY;

    const dayOffset = state.runDayOffsetByTrain?.[train.trainNumber] ?? 0;
    const corridorClockMins = getCorridorClockMinutes(state);
    const runMeta =
      dayOffset !== 0
        ? resolveTrainRunMetadata(train, dayOffset, corridorClockMins)
        : null;

    const effectiveRunningDays =
      train.runningDays ??
      runningDaysByTrain?.[train.trainNumber] ??
      runningDaysByTrain?.[train.trainNumber.trim().replace(/^0+/, '')];
    const calendarCheck =
      dayOffset === 0 &&
      effectiveRunningDays &&
      effectiveRunningDays.length > 0 &&
      effectiveRunningDays.length < 7
        ? evaluateTrainOperatingCalendar(
            { ...train, runningDays: effectiveRunningDays },
            anchorDate,
            actualClockMins,
            null,
            baseDelayMins
          )
        : null;

    let scheduledState = interpolateScheduledState(
      train,
      scheduleEvalMins,
      dataset.corridor.totalDistanceKm
    );

    if (calendarCheck?.lifecycleState === 'NOT_RUNNING_TODAY') {
      const firstStop = train.stops[0];
      const secondStop = train.stops[1];
      delayMins = 0;
      scheduledState = {
        currentKm: firstStop?.distanceKm ?? 0,
        speedKmph: 0,
        status: 'HALTED',
        currentStationCode: firstStop?.stationCode ?? null,
        currentPlatform: firstStop?.platform ?? null,
        nextStationCode: secondStop?.stationCode ?? null,
        nextStationPlatform: secondStop?.platform ?? null,
        nextStationEtaMins: null,
        progressRatio: 0,
      };
      lifecycleByTrain[train.trainNumber] = {
        state: 'NOT_RUNNING_TODAY',
        nextRunLabel: calendarCheck.nextRunLabel,
      };
    } else if (runMeta && runMeta.runStatus === 'COMPLETED') {
      const lastStop = train.stops[train.stops.length - 1];
      scheduledState = {
        currentKm: lastStop?.distanceKm ?? dataset.corridor.totalDistanceKm,
        speedKmph: 0,
        status: 'HALTED',
        currentStationCode: lastStop?.stationCode ?? null,
        currentPlatform: lastStop?.platform ?? null,
        nextStationCode: null,
        nextStationPlatform: null,
        nextStationEtaMins: null,
        progressRatio: 1,
      };
    } else if (runMeta && runMeta.runStatus === 'SCHEDULED') {
      const firstStop = train.stops[0];
      const secondStop = train.stops[1];
      scheduledState = {
        currentKm: firstStop?.distanceKm ?? 0,
        speedKmph: 0,
        status: 'HALTED',
        currentStationCode: firstStop?.stationCode ?? null,
        currentPlatform: firstStop?.platform ?? null,
        nextStationCode: secondStop?.stationCode ?? null,
        nextStationPlatform: secondStop?.platform ?? null,
        nextStationEtaMins: null,
        progressRatio: 0,
      };
    }

    const isNotRunningToday = calendarCheck?.lifecycleState === 'NOT_RUNNING_TODAY';
    const rawSpeed =
      isNotRunningToday || (runMeta && runMeta.runStatus !== 'LIVE')
        ? 0
        : (state.speedKmphByTrain[train.trainNumber] ?? scheduledState.speedKmph);
    const speedKmph =
      scheduledState.status === 'HALTED' && rawSpeed <= 0.25
        ? 0
        : Math.max(0, Math.round(rawSpeed * 10) / 10);

    let status: TelemetryStatus = scheduledState.status;
    let signalSource: SignalSource;
    let lastUpdated: string;

    if (state.deadZoneActive) {
      signalSource = 'SCHEDULE_INTERPOLATED';
      status = 'SIGNAL_ESTIMATED';
      lastUpdated = state.lastLivePingIsoByTrain[train.trainNumber] ?? nowIso;
    } else {
      signalSource = resolveLiveSignalSource(
        scheduledState.currentKm,
        dataset.corridor.totalDistanceKm
      );
      lastUpdated = state.lastLivePingIsoByTrain[train.trainNumber] ?? nowIso;
    }

    telemetryByTrain[train.trainNumber] = {
      trainNumber: train.trainNumber,
      currentKm: scheduledState.currentKm,
      speedKmph,
      delayMins,
      status,
      signalSource,
      lastUpdated,
    };

    nextStationByTrain[train.trainNumber] = {
      code: scheduledState.nextStationCode,
      platform: scheduledState.nextStationPlatform,
      etaMins: scheduledState.nextStationEtaMins,
      currentStationCode: scheduledState.currentStationCode,
      currentPlatform: scheduledState.currentPlatform,
    };

    clockMinsByTrain[train.trainNumber] =
      runMeta && runMeta.runStatus === 'SCHEDULED'
        ? corridorClockMins
        : scheduleEvalMins;
  });

  // Same-Platform Conflict Guard across all stations: reassign colliding trains when free platforms exist
  const assignedPlatformsByTrain = resolveCorridorPlatformAssignments(
    dataset.stations,
    dataset.trains,
    telemetryByTrain
  );
  const sortedStations = [...dataset.stations].sort((a, b) => a.distanceKm - b.distanceKm);
  for (const train of dataset.trains) {
    const trainNumber = train.trainNumber;
    const nextInfo = nextStationByTrain[trainNumber];
    const tel = telemetryByTrain[trainNumber];
    if (!nextInfo || !tel) continue;

    // Resolve intermediate corridor station ahead when schedule only encodes origin->terminus endpoints
    if (train.stops.length <= 2 && !nextInfo.currentStationCode && tel.status !== 'HALTED') {
      const aheadStation =
        train.direction === 'DOWN'
          ? sortedStations.find((s) => s.distanceKm > tel.currentKm + 0.35)
          : [...sortedStations].reverse().find((s) => s.distanceKm < tel.currentKm - 0.35);
      if (aheadStation) {
        const distAheadKm = Math.abs(aheadStation.distanceKm - tel.currentKm);
        const effSpeedKmph = Math.max(42, tel.speedKmph >= 15 ? tel.speedKmph : 58);
        const defaultPf = Math.min(
          Math.max(1, Math.round(aheadStation.platforms)),
          train.direction === 'DOWN' ? 1 : 2
        );
        nextInfo.code = aheadStation.code;
        nextInfo.platform =
          assignedPlatformsByTrain[trainNumber]?.[aheadStation.code] ?? defaultPf;
        nextInfo.etaMins = Math.max(1, Math.round((distAheadKm / effSpeedKmph) * 60));
      }
    }

    const trainOverrides = assignedPlatformsByTrain[trainNumber];
    if (!trainOverrides) continue;
    if (nextInfo.currentStationCode && trainOverrides[nextInfo.currentStationCode] !== undefined) {
      nextInfo.currentPlatform = trainOverrides[nextInfo.currentStationCode]!;
    }
    if (nextInfo.code && trainOverrides[nextInfo.code] !== undefined) {
      nextInfo.platform = trainOverrides[nextInfo.code]!;
    }
  }

  return {
    telemetryByTrain,
    nextStationByTrain,
    clockMinsByTrain,
    assignedPlatformsByTrain,
    lifecycleByTrain,
  };
}

export interface FleetActivitySummary {
  totalTrains: number;
  runningCount: number;
  haltedCount: number;
  estimatedCount: number;
  activeTrainNumbers: string[];
  nextDepartureTrainNumber: string | null;
  nextDepartureTime: string | null;
  nextDepartureInMins: number | null;
}

/**
 * Summarizes live corridor fleet activity vs. scheduled terminal halts for clear HUD visibility.
 */
export function summarizeFleetActivity(
  trains: Train[],
  telemetryByTrain: Record<string, TrainTelemetry>,
  corridorClockMins?: number
): FleetActivitySummary {
  let runningCount = 0;
  let haltedCount = 0;
  let estimatedCount = 0;
  const activeTrainNumbers: string[] = [];

  let nextDepartureTrainNumber: string | null = null;
  let nextDepartureTime: string | null = null;
  let nextDepartureInMins: number | null = null;

  const normalizedClock =
    typeof corridorClockMins === 'number' && Number.isFinite(corridorClockMins)
      ? ((corridorClockMins % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
      : null;

  for (const train of trains) {
    const tel = telemetryByTrain[train.trainNumber];
    const status = tel?.status ?? 'HALTED';

    if (status === 'RUNNING') {
      runningCount += 1;
      activeTrainNumbers.push(train.trainNumber);
    } else if (status === 'SIGNAL_ESTIMATED') {
      estimatedCount += 1;
      activeTrainNumbers.push(train.trainNumber);
    } else {
      haltedCount += 1;

      if (normalizedClock !== null) {
        const depTimeStr = train.stops[0]?.dep ?? null;
        if (depTimeStr) {
          const depMins = parseTimeToMinutes(depTimeStr);
          const waitMins = ((depMins - normalizedClock) % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
          if (waitMins > 0 && (nextDepartureInMins === null || waitMins < nextDepartureInMins)) {
            nextDepartureInMins = waitMins;
            nextDepartureTrainNumber = train.trainNumber;
            nextDepartureTime = depTimeStr;
          }
        }
      }
    }
  }

  return {
    totalTrains: trains.length,
    runningCount,
    haltedCount,
    estimatedCount,
    activeTrainNumbers,
    nextDepartureTrainNumber,
    nextDepartureTime,
    nextDepartureInMins,
  };
}

/**
 * Computes an adaptive simulation emit interval (ms) from corridor complexity and UI mode
 * so long stitched pan-India routes avoid excessive 35 Hz fleet/DOM recomputation.
 */
export function resolveSimulationEmitIntervalMs(
  stationCount: number,
  isLandingMode: boolean
): number {
  if (isLandingMode) return 1000;
  if (stationCount >= 60) return 250;
  if (stationCount >= 25) return 120;
  return 56;
}

/**
 * Bounds frame delta seconds proportionally to the configured emit interval so 1x IST
 * progression stays accurate even when UI/telemetry emissions are throttled.
 */
export function clampThrottledSimDeltaSeconds(
  rawDeltaSec: number,
  emitIntervalMs: number
): number {
  if (!Number.isFinite(rawDeltaSec) || rawDeltaSec <= 0) return 0;
  const maxStepSec = Math.min(2.0, Math.max(MAX_FRAME_DELTA_SECONDS, (emitIntervalMs / 1000) * 1.5));
  return Math.min(maxStepSec, rawDeltaSec);
}
