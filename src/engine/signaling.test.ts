import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import type { CorridorDataset, Station, TrainTelemetry } from '../types/railway';
import {
  MINUTES_PER_DAY,
  computeStationTrackLayout,
  computeTerminusDeadEndGapsKm,
  isKmInIntervals,
  parseTimeToMinutes,
} from './routeMath';
import {
  ASPECT_CODE_DOUBLE_YELLOW,
  ASPECT_CODE_GREEN,
  ASPECT_CODE_RED,
  ASPECT_CODE_YELLOW,
  SIGNAL_HOLD_STOP_KM,
  aspectFromClearBlockCount,
  buildCorridorSignals,
  checkStationThroatPathClear,
  evaluateBlockSignals,
  evaluateDirectionAspectsInto,
  evaluateTrainSignalControl,
} from './signaling';
import {
  type SimulationState,
  advanceSimulation,
  computeFleetTelemetry,
  createSimulationState,
} from './telemetrySim';

const dataset = rawDataset as CorridorDataset;

describe('Indian Railways 4-aspect ABS block signaling', () => {
  it('partitions SBC-MAS into monotonic left-hand ABS + Home/Starter blocks for DOWN and UP', () => {
    const signals = buildCorridorSignals(dataset.stations, dataset.corridor.totalDistanceKm);

    expect(signals.DOWN.length).toBeGreaterThanOrEqual(20);
    expect(signals.UP.length).toBeGreaterThanOrEqual(20);

    // DOWN signals progress monotonically from SBC (0 km) toward MAS (362 km) on left (-lateral) side
    for (let i = 0; i < signals.DOWN.length; i++) {
      const sig = signals.DOWN[i]!;
      expect(sig.direction).toBe('DOWN');
      expect(sig.progress).toBeGreaterThanOrEqual(0);
      expect(sig.progress).toBeLessThanOrEqual(1);
      expect(sig.lateralOffset).toBeLessThan(0);
      if (i > 0) {
        expect(sig.km).toBeGreaterThan(signals.DOWN[i - 1]!.km);
      }
    }

    // UP signals progress monotonically from MAS (362 km) toward SBC (0 km) on left (+lateral) side
    for (let i = 0; i < signals.UP.length; i++) {
      const sig = signals.UP[i]!;
      expect(sig.direction).toBe('UP');
      expect(sig.progress).toBeGreaterThanOrEqual(0);
      expect(sig.progress).toBeLessThanOrEqual(1);
      expect(sig.lateralOffset).toBeGreaterThan(0);
      if (i > 0) {
        expect(sig.km).toBeLessThan(signals.UP[i - 1]!.km);
      }
    }

    expect(signals.DOWN.some((s) => s.kind === 'HOME' && s.stationCode === 'JTJ')).toBe(true);
    expect(signals.UP.some((s) => s.kind === 'STARTER' && s.stationCode === 'KPD')).toBe(true);
  });

  it('transitions strictly RED -> YELLOW -> DOUBLE_YELLOW -> GREEN behind occupied block', () => {
    expect(aspectFromClearBlockCount(0)).toBe('RED');
    expect(aspectFromClearBlockCount(1)).toBe('YELLOW');
    expect(aspectFromClearBlockCount(2)).toBe('DOUBLE_YELLOW');
    expect(aspectFromClearBlockCount(3)).toBe('GREEN');
    expect(aspectFromClearBlockCount(8)).toBe('GREEN');

    const signals = buildCorridorSignals(dataset.stations, dataset.corridor.totalDistanceKm);
    const downSigs = signals.DOWN;
    const occupiedBlockIdx = 12;
    const targetSig = downSigs[occupiedBlockIdx]!;
    const leadMidKm = (targetSig.blockStartKm + targetSig.blockEndKm) * 0.5;

    const leadTrain = dataset.trains.find((t) => t.direction === 'DOWN')!;
    const telemetryByTrain: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'>> = {
      [leadTrain.trainNumber]: {
        currentKm: leadMidKm,
        status: 'RUNNING',
      },
    };

    const evaluated = evaluateBlockSignals(
      signals,
      [leadTrain],
      telemetryByTrain,
      dataset.corridor.totalDistanceKm
    );

    expect(evaluated.DOWN[occupiedBlockIdx]!.aspect).toBe('RED');
    expect(evaluated.DOWN[occupiedBlockIdx - 1]!.aspect).toBe('YELLOW');
    expect(evaluated.DOWN[occupiedBlockIdx - 2]!.aspect).toBe('DOUBLE_YELLOW');
    expect(evaluated.DOWN[occupiedBlockIdx - 3]!.aspect).toBe('GREEN');

    // Opposite UP line remains completely unaffected (all GREEN)
    for (const upSig of evaluated.UP) {
      expect(upSig.aspect).toBe('GREEN');
    }

    // Advance lead train forward by 1 block: aspect wave moves forward cleanly
    const nextSig = downSigs[occupiedBlockIdx + 1]!;
    telemetryByTrain[leadTrain.trainNumber] = {
      currentKm: (nextSig.blockStartKm + nextSig.blockEndKm) * 0.5,
      status: 'RUNNING',
    };
    const advancedEval = evaluateBlockSignals(
      signals,
      [leadTrain],
      telemetryByTrain,
      dataset.corridor.totalDistanceKm
    );

    expect(advancedEval.DOWN[occupiedBlockIdx + 1]!.aspect).toBe('RED');
    expect(advancedEval.DOWN[occupiedBlockIdx]!.aspect).toBe('YELLOW');
    expect(advancedEval.DOWN[occupiedBlockIdx - 1]!.aspect).toBe('DOUBLE_YELLOW');
    expect(advancedEval.DOWN[occupiedBlockIdx - 2]!.aspect).toBe('GREEN');

    // Zero-allocation Uint8Array evaluator matches evaluated signal aspects 1:1
    const occScratch = new Uint8Array(downSigs.length);
    const aspectScratch = new Uint8Array(downSigs.length);
    evaluateDirectionAspectsInto(
      downSigs,
      [leadTrain],
      telemetryByTrain,
      dataset.corridor.totalDistanceKm,
      occScratch,
      aspectScratch
    );
    expect(aspectScratch[occupiedBlockIdx + 1]).toBe(ASPECT_CODE_RED);
    expect(aspectScratch[occupiedBlockIdx]).toBe(ASPECT_CODE_YELLOW);
    expect(aspectScratch[occupiedBlockIdx - 1]).toBe(ASPECT_CODE_DOUBLE_YELLOW);
    expect(aspectScratch[occupiedBlockIdx - 2]).toBe(ASPECT_CODE_GREEN);
  });

  it('modulates approaching train speeds under DOUBLE_YELLOW/YELLOW and holds before RED signal', () => {
    const signals = buildCorridorSignals(dataset.stations, dataset.corridor.totalDistanceKm);
    const downTrains = dataset.trains.filter((t) => t.direction === 'DOWN');
    const leadTrain = downTrains[0]!;
    const trailTrain = downTrains[1]!;

    const blockIdx = 10;
    const redSignal = signals.DOWN[blockIdx]!;
    const leadKm = (redSignal.blockStartKm + redSignal.blockEndKm) * 0.5;

    const evalForLeadOnly = evaluateBlockSignals(
      signals,
      [leadTrain],
      {
        [leadTrain.trainNumber]: { currentKm: leadKm, status: 'RUNNING' },
      },
      dataset.corridor.totalDistanceKm
    );

    // At 0.35 km ahead of RED signal (within SIGNAL_HOLD_STOP_KM = 0.55 km), train must hold at 0 km/h
    const holdCtrl = evaluateTrainSignalControl(trailTrain, redSignal.km - 0.35, 110, evalForLeadOnly);
    expect(holdCtrl.nextSignal?.aspect).toBe('RED');
    expect(holdCtrl.shouldHoldAtRed).toBe(true);
    expect(holdCtrl.speedCapKmph).toBe(0);

    // Approaching YELLOW (1 block clear) restricts speed below nominal 120 km/h
    const yellowSig = evalForLeadOnly.DOWN[blockIdx - 1]!;
    const yellowCtrl = evaluateTrainSignalControl(
      trailTrain,
      yellowSig.km - 2.0,
      120,
      evalForLeadOnly
    );
    expect(yellowCtrl.nextSignal?.aspect).toBe('YELLOW');
    expect(yellowCtrl.shouldHoldAtRed).toBe(false);
    expect(yellowCtrl.speedCapKmph).toBeLessThan(70);

    // Approaching DOUBLE_YELLOW (2 blocks clear) trims speed cautiously below 120 km/h
    const dySig = evalForLeadOnly.DOWN[blockIdx - 2]!;
    const dyCtrl = evaluateTrainSignalControl(trailTrain, dySig.km - 2.0, 120, evalForLeadOnly);
    expect(dyCtrl.nextSignal?.aspect).toBe('DOUBLE_YELLOW');
    expect(dyCtrl.shouldHoldAtRed).toBe(false);
    expect(dyCtrl.speedCapKmph).toBeLessThan(120);
  });

  it('prevents a trailing train from crossing into a RED-protected occupied block in advanceSimulation', () => {
    const lead = dataset.trains.find((t) => t.trainNumber === '12658')!;
    const trail = dataset.trains.find((t) => t.trainNumber === '20608')!;
    const subsetDataset: CorridorDataset = {
      ...dataset,
      trains: [lead, trail],
    };

    const signals = buildCorridorSignals(dataset.stations, dataset.corridor.totalDistanceKm);
    const redSignal = signals.DOWN[15]!;
    const targetLeadKm = (redSignal.blockStartKm + redSignal.blockEndKm) * 0.5;
    const stopKm = redSignal.km - SIGNAL_HOLD_STOP_KM - 0.2;

    const baseState = createSimulationState(subsetDataset, '2026-12-14T09:00:00.000Z');
    const depLead = parseTimeToMinutes('22:40');
    const depTrail = parseTimeToMinutes('14:45');

    // Lead Chennai Mail (~182 km, halted/slowed in valley); trailing Vande Bharat (~172 km, 1 block behind)
    const phaseLeadMins =
      (depLead + 170 - baseState.profilesByTrain[lead.trainNumber]!.startMinutes + MINUTES_PER_DAY) %
      MINUTES_PER_DAY;
    const phaseTrailMins =
      (depTrail + 94 - baseState.profilesByTrain[trail.trainNumber]!.startMinutes + MINUTES_PER_DAY) %
      MINUTES_PER_DAY;

    let simState: SimulationState = {
      ...baseState,
      istSynced: false,
      profilesByTrain: {
        ...baseState.profilesByTrain,
        [lead.trainNumber]: {
          ...baseState.profilesByTrain[lead.trainNumber]!,
          delayMins: 0,
          initialPhaseMinutes: phaseLeadMins,
        },
        [trail.trainNumber]: {
          ...baseState.profilesByTrain[trail.trainNumber]!,
          delayMins: 0,
          initialPhaseMinutes: phaseTrailMins,
        },
      },
    };

    const preSnap = computeFleetTelemetry(subsetDataset, simState);
    const startLeadKm = preSnap.telemetryByTrain[lead.trainNumber]!.currentKm;
    const startTrailKm = preSnap.telemetryByTrain[trail.trainNumber]!.currentKm;
    expect(startLeadKm - startTrailKm).toBeGreaterThan(5);

    const occupiedSig = signals.DOWN.find(
      (s) => startLeadKm >= s.blockStartKm && startLeadKm < s.blockEndKm
    )!;
    expect(occupiedSig).toBeDefined();

    // Advance fast trailing Vande Bharat toward lead's occupied block; it must slow and hold before RED signal
    for (let step = 0; step < 24; step++) {
      simState = advanceSimulation(simState, 20, '2026-12-14T09:01:00.000Z');
      const snap = computeFleetTelemetry(subsetDataset, simState);
      const lKm = snap.telemetryByTrain[lead.trainNumber]!.currentKm;
      const tKm = snap.telemetryByTrain[trail.trainNumber]!.currentKm;
      expect(lKm - tKm).toBeGreaterThanOrEqual(SIGNAL_HOLD_STOP_KM);
      expect(targetLeadKm).toBeGreaterThan(0);
      expect(stopKm).toBeGreaterThan(0);
    }
  });

  it('holds an incoming train at the outer HOME signal when throat switches are fouled or all platforms are occupied', () => {
    const kpd = dataset.stations.find((s) => s.code === 'KPD')!; // 5 PF at 232 km
    const kpdLayout = computeStationTrackLayout(kpd, 362, dataset.stations);
    const signals = buildCorridorSignals(dataset.stations, 362);
    const kpdHomeDown = signals.DOWN.find((s) => s.kind === 'HOME' && s.stationCode === 'KPD')!;
    expect(kpdHomeDown).toBeDefined();

    const incoming = dataset.trains.find((t) => t.direction === 'DOWN')!;
    const blocker = dataset.trains.find(
      (t) => t.direction === 'DOWN' && t.trainNumber !== incoming.trainNumber
    )!;

    // Blocker fouling the DOWN entry throat just inside entryStartKm..entryEndKm
    const throatFouledTel: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'>> = {
      [incoming.trainNumber]: { currentKm: kpdHomeDown.km - 0.35, status: 'RUNNING' },
      [blocker.trainNumber]: { currentKm: kpdLayout.entryStartKm + 1.0, status: 'RUNNING' },
    };
    const clearanceBlocked = checkStationThroatPathClear(
      kpdLayout,
      kpd,
      incoming,
      [incoming, blocker],
      throatFouledTel,
      {},
      362
    );
    expect(clearanceBlocked.clear).toBe(false);
    expect(clearanceBlocked.reason).toBe('THROAT_OCCUPIED');

    const evalSignals = evaluateBlockSignals(signals, [incoming, blocker], throatFouledTel, 362);
    const holdCtrl = evaluateTrainSignalControl(
      incoming,
      kpdHomeDown.km - 0.35,
      110,
      evalSignals,
      clearanceBlocked
    );
    expect(holdCtrl.nextSignal?.kind).toBe('HOME');
    expect(holdCtrl.shouldHoldAtRed).toBe(true);
    expect(holdCtrl.speedCapKmph).toBe(0);

    // Clear throat and free platform lets incoming train proceed cleanly
    const clearTel: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'>> = {
      [incoming.trainNumber]: { currentKm: kpdHomeDown.km - 0.35, status: 'RUNNING' },
    };
    const clearanceOk = checkStationThroatPathClear(
      kpdLayout,
      kpd,
      incoming,
      [incoming],
      clearTel,
      {},
      362
    );
    expect(clearanceOk.clear).toBe(true);

    // STARTER hold: departing train cannot enter exit ladder while lead train's consist still occupies exit throat
    const sbc = dataset.stations[0]!;
    const sbcLayout = computeStationTrackLayout(sbc, 362, dataset.stations);
    const starterBlocked = checkStationThroatPathClear(
      sbcLayout,
      sbc,
      incoming,
      [incoming, blocker],
      {
        [incoming.trainNumber]: { currentKm: sbcLayout.exitStartKm - 0.1, status: 'RUNNING' },
        [blocker.trainNumber]: { currentKm: sbcLayout.exitStartKm + 2.0, status: 'RUNNING' },
      },
      {},
      362,
      0.14,
      'STARTER'
    );
    expect(starterBlocked.clear).toBe(false);
    expect(starterBlocked.reason).toBe('THROAT_OCCUPIED');
  });

  it('omits dead-end starter/home/ABS signals inside mid-corridor END terminus concourse gaps (e.g. 12511 MAS)', () => {
    const stations: Station[] = [
      { code: 'ENR', name: 'Ennore', distanceKm: 2337, isJunction: false, platforms: 2 },
      {
        code: 'MAS',
        name: 'MGR Chennai Central',
        distanceKm: 2357,
        isJunction: true,
        platforms: 12,
        isTerminus: true,
        terminusEnd: 'END',
      },
      { code: 'AJJ', name: 'Arakkonam Jn', distanceKm: 2426, isJunction: true, platforms: 6 },
    ];
    const layouts = stations.map((s) => computeStationTrackLayout(s, 3258.7, stations));
    const gaps = computeTerminusDeadEndGapsKm(layouts, 3258.7);
    const signals = buildCorridorSignals(stations, 3258.7);

    expect(signals.DOWN.some((s) => s.stationCode === 'MAS' && s.kind === 'HOME')).toBe(true);
    expect(signals.DOWN.some((s) => s.stationCode === 'MAS' && s.kind === 'STARTER')).toBe(false);
    expect(signals.UP.some((s) => s.stationCode === 'MAS' && s.kind === 'STARTER')).toBe(true);
    expect(signals.UP.some((s) => s.stationCode === 'MAS' && s.kind === 'HOME')).toBe(false);
    expect(signals.all.some((s) => isKmInIntervals(s.km, gaps))).toBe(false);
  });
});
