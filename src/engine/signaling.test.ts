import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import type { CorridorDataset, TrainTelemetry } from '../types/railway';
import { MINUTES_PER_DAY, parseTimeToMinutes } from './routeMath';
import {
  ASPECT_CODE_DOUBLE_YELLOW,
  ASPECT_CODE_GREEN,
  ASPECT_CODE_RED,
  ASPECT_CODE_YELLOW,
  SIGNAL_HOLD_STOP_KM,
  aspectFromClearBlockCount,
  buildCorridorSignals,
  evaluateBlockSignals,
  evaluateDirectionAspectsInto,
  evaluateTrainSignalControl,
} from './signaling';
import {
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

    const baseState = createSimulationState(subsetDataset, 10, '2026-12-14T09:00:00.000Z');
    const depLead = parseTimeToMinutes('22:40');
    const depTrail = parseTimeToMinutes('14:45');

    // Lead Chennai Mail (~182 km, halted/slowed in valley); trailing Vande Bharat (~172 km, 1 block behind)
    const phaseLeadMins =
      (depLead + 170 - baseState.profilesByTrain[lead.trainNumber]!.startMinutes + MINUTES_PER_DAY) %
      MINUTES_PER_DAY;
    const phaseTrailMins =
      (depTrail + 94 - baseState.profilesByTrain[trail.trainNumber]!.startMinutes + MINUTES_PER_DAY) %
      MINUTES_PER_DAY;

    let simState = {
      ...baseState,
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
    for (let step = 0; step < 36; step++) {
      simState = advanceSimulation(simState, 2, '2026-12-14T09:01:00.000Z');
      const snap = computeFleetTelemetry(subsetDataset, simState);
      const lKm = snap.telemetryByTrain[lead.trainNumber]!.currentKm;
      const tKm = snap.telemetryByTrain[trail.trainNumber]!.currentKm;
      expect(lKm - tKm).toBeGreaterThanOrEqual(SIGNAL_HOLD_STOP_KM);
      expect(targetLeadKm).toBeGreaterThan(0);
      expect(stopKm).toBeGreaterThan(0);
    }
  });
});
