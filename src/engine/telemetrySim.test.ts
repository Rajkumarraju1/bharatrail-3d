import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import { interpolateScheduledState, parseTimeToMinutes } from './routeMath';
import type { CorridorDataset } from '../types/railway';
import {
  ACCEL_LIMIT_KMPH_PER_SEC,
  DECEL_LIMIT_KMPH_PER_SEC,
  advanceSimulation,
  applyLiveFeedOverridesToSimulation,
  clampSimDeltaSeconds,
  computeFleetTelemetry,
  createSimulationState,
  formatIstClockAndDate,
  getCorridorClockMinutes,
  getIstMinutesOfDay,
  getTrainEffectiveClockMinutes,
  rampSpeedKmph,
  resolveLiveSignalSource,
  setSimulationSpeedWithClockMode,
  syncSimulationToRealIst,
} from './telemetrySim';

const dataset = rawDataset as CorridorDataset;

describe('telemetrySim', () => {
  it('advances simulation time proportionally to Pause, 1x, 10x, and 60x', () => {
    const initial = createSimulationState(dataset, 1, '2026-12-14T09:00:00.000Z');

    const paused = advanceSimulation({ ...initial, simSpeed: 0 }, 60);
    expect(paused.elapsedSimMins).toBe(0);
    expect(clampSimDeltaSeconds(0.5)).toBe(0.05);
    expect(clampSimDeltaSeconds(-1)).toBe(0);
    expect(clampSimDeltaSeconds(0.016)).toBeCloseTo(0.016, 6);

    const x1 = advanceSimulation({ ...initial, simSpeed: 1 }, 60);
    expect(x1.elapsedSimMins).toBeCloseTo(1, 6);

    const x10 = advanceSimulation({ ...initial, simSpeed: 10 }, 60);
    expect(x10.elapsedSimMins).toBeCloseTo(10, 6);

    const x60 = advanceSimulation({ ...initial, simSpeed: 60 }, 60);
    expect(x60.elapsedSimMins).toBeCloseTo(60, 6);
  });

  it('assigns GPS and CELL_TOWER live signal sources outside dead zones', () => {
    expect(resolveLiveSignalSource(10, 362)).toBe('CELL_TOWER');
    expect(resolveLiveSignalSource(120, 362)).toBe('CELL_TOWER');
    expect(resolveLiveSignalSource(210, 362)).toBe('GPS');
    expect(resolveLiveSignalSource(350, 362)).toBe('CELL_TOWER');
  });

  it('falls back to SCHEDULE_INTERPOLATED and SIGNAL_ESTIMATED when Dead Zone is active', () => {
    const initial = createSimulationState(dataset, 10, '2026-12-14T09:00:00.000Z');
    const liveSnap = computeFleetTelemetry(dataset, initial, '2026-12-14T09:00:00.000Z');
    for (const train of dataset.trains) {
      const tel = liveSnap.telemetryByTrain[train.trainNumber]!;
      expect(['GPS', 'CELL_TOWER']).toContain(tel.signalSource);
      expect(['RUNNING', 'HALTED']).toContain(tel.status);
    }

    const deadZoneState = advanceSimulation(
      { ...initial, deadZoneActive: true },
      30,
      '2026-12-14T09:00:30.000Z'
    );
    const deadSnap = computeFleetTelemetry(
      dataset,
      deadZoneState,
      '2026-12-14T09:00:30.000Z'
    );

    for (const train of dataset.trains) {
      const tel = deadSnap.telemetryByTrain[train.trainNumber]!;
      expect(tel.signalSource).toBe('SCHEDULE_INTERPOLATED');
      expect(tel.status).toBe('SIGNAL_ESTIMATED');
      // Last live ping timestamp remains frozen from before dead-zone drop
      expect(tel.lastUpdated).toBe('2026-12-14T09:00:00.000Z');
    }
  });

  it('achieves realistic 95-130 km/h open-line speeds with smooth ghat/station easing and km/h/s ramping', () => {
    const vb = dataset.trains.find((t) => t.trainNumber === '20608')!;
    const mail = dataset.trains.find((t) => t.trainNumber === '12658')!;

    // Vande Bharat open flat KPD -> MAS cruise reaches ~115-130 km/h; ghat / approach runs slower
    const vbOpen = interpolateScheduledState(vb, parseTimeToMinutes('17:20'), 362);
    const vbGhat = interpolateScheduledState(vb, parseTimeToMinutes('15:46'), 362);
    expect(vbOpen.status).toBe('RUNNING');
    expect(vbOpen.speedKmph).toBeGreaterThanOrEqual(110);
    expect(vbOpen.speedKmph).toBeLessThanOrEqual(130);
    expect(vbGhat.speedKmph).toBeLessThan(vbOpen.speedKmph);

    // Mail/Express open JTJ -> KPD valley reaches ~95-105 km/h
    const mailOpen = interpolateScheduledState(mail, parseTimeToMinutes('01:36'), 362);
    expect(mailOpen.status).toBe('RUNNING');
    expect(mailOpen.speedKmph).toBeGreaterThanOrEqual(95);
    expect(mailOpen.speedKmph).toBeLessThanOrEqual(105);

    // Pure ramp helper enforces smooth acceleration and braking rates
    expect(rampSpeedKmph(0, 125, 'Vande Bharat', 1)).toBeCloseTo(
      ACCEL_LIMIT_KMPH_PER_SEC['Vande Bharat'],
      5
    );
    expect(rampSpeedKmph(120, 60, 'Shatabdi', 2)).toBeCloseTo(
      120 - 2 * DECEL_LIMIT_KMPH_PER_SEC.Shatabdi,
      5
    );

    // Multi-step 1x advanceSimulation ramps train speed gradually instead of jumping instantaneously
    let state = createSimulationState(dataset, 1, '2026-12-14T09:00:00.000Z');
    state = {
      ...state,
      speedKmphByTrain: {
        ...state.speedKmphByTrain,
        '20608': 0,
      },
    };
    const prevSpeeds: number[] = [];
    for (let s = 0; s < 5; s++) {
      state = advanceSimulation(state, 1, `2026-12-14T09:00:0${s + 1}.000Z`);
      prevSpeeds.push(state.speedKmphByTrain['20608']!);
    }
    expect(prevSpeeds[0]).toBeGreaterThan(0);
    expect(prevSpeeds[0]).toBeLessThanOrEqual(ACCEL_LIMIT_KMPH_PER_SEC['Vande Bharat'] + 0.01);
    expect(prevSpeeds[4]).toBeLessThan(20);
    for (let i = 1; i < prevSpeeds.length; i++) {
      expect(prevSpeeds[i]! - prevSpeeds[i - 1]!).toBeLessThanOrEqual(
        ACCEL_LIMIT_KMPH_PER_SEC['Vande Bharat'] + 0.01
      );
    }
  });

  it('computes UTC+05:30 IST clock values without external APIs and toggles Real IST sync smoothly', () => {
    expect(getIstMinutesOfDay(new Date('2026-12-16T00:00:00.000Z'))).toBe(5 * 60 + 30);
    expect(getIstMinutesOfDay(new Date('2026-12-16T18:01:39.000Z'))).toBe(23 * 60 + 31);
    expect(getIstMinutesOfDay(new Date('2026-12-16T18:30:00.000Z'))).toBe(0);

    const formatted = formatIstClockAndDate(new Date('2026-12-16T18:31:45.000Z'));
    expect(formatted.minutesOfDay).toBe(1);
    expect(formatted.timeString).toBe('00:01 IST');
    expect(formatted.timeWithSeconds).toBe('00:01:45 IST');
    expect(formatted.dateString).toBe('17 Dec 2026');

    const base = createSimulationState(dataset, 10, '2026-12-16T09:00:00.000Z');
    expect(base.istSynced).toBe(false);

    // Syncing to real IST 23:10 sets speed 1x, baseClockMins = 1390, and tracks real IST clock
    const istDate = new Date('2026-12-16T17:40:00.000Z'); // 23:10 IST
    const synced = syncSimulationToRealIst(base, istDate);
    expect(synced.istSynced).toBe(true);
    expect(synced.simSpeed).toBe(1);
    expect(getCorridorClockMinutes(synced)).toBe(23 * 60 + 10);

    const train12658 = dataset.trains.find((t) => t.trainNumber === '12658')!;
    expect(getTrainEffectiveClockMinutes(synced, train12658)).toBe(23 * 60 + 10);

    // Advancing 5 minutes at 1x keeps Real IST synced; changing to 10x flips to custom rate seamlessly
    const advancedIst = advanceSimulation(synced, 300, '2026-12-16T17:45:00.000Z');
    expect(advancedIst.istSynced).toBe(true);
    expect(getCorridorClockMinutes(advancedIst)).toBe(23 * 60 + 15);

    const customRate = setSimulationSpeedWithClockMode(advancedIst, 10);
    expect(customRate.istSynced).toBe(false);
    expect(customRate.simSpeed).toBe(10);
    expect(getCorridorClockMinutes(customRate)).toBe(23 * 60 + 15);

    // Live feed delay overrides apply cleanly to matching trains only
    const withDelay = applyLiveFeedOverridesToSimulation(customRate, {
      '12658': { delayMins: 19 },
      UNKNOWN: { delayMins: 42 },
    });
    expect(withDelay.profilesByTrain['12658']!.delayMins).toBe(19);
  });
});
