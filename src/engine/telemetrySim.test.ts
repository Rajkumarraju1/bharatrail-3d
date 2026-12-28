import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import sbcTkAskRaw from '../../public/data/corridors/sbc-tk-ask.json';
import { interpolateScheduledState, parseTimeToMinutes } from './routeMath';
import type { CorridorDataset } from '../types/railway';
import {
  ACCEL_LIMIT_KMPH_PER_SEC,
  DECEL_LIMIT_KMPH_PER_SEC,
  REAL_TIME_SIM_SPEED,
  advanceSimulation,
  applyLiveFeedOverridesToSimulation,
  clampSimDeltaSeconds,
  clampThrottledSimDeltaSeconds,
  computeFleetTelemetry,
  createSimulationState,
  formatIstClockAndDate,
  getCorridorClockMinutes,
  getIstMinutesOfDay,
  getTrainEffectiveClockMinutes,
  rampSpeedKmph,
  resolveLiveSignalSource,
  resolveSimulationEmitIntervalMs,
  summarizeFleetActivity,
  syncSimulationToRealIst,
} from './telemetrySim';

const dataset = rawDataset as CorridorDataset;
const sbcTkAskDataset = sbcTkAskRaw as CorridorDataset;

describe('telemetrySim', () => {
  it('advances clock strictly in real-time (1x IST) without custom speed multipliers', () => {
    const initial = createSimulationState(dataset, '2026-12-14T03:30:00.000Z'); // 09:00 IST
    expect(initial.simSpeed).toBe(REAL_TIME_SIM_SPEED);
    expect(initial.istSynced).toBe(true);
    expect(getCorridorClockMinutes(initial)).toBe(9 * 60);

    const noStep = advanceSimulation(initial, 0);
    expect(noStep.elapsedSimMins).toBe(0);
    expect(clampSimDeltaSeconds(0.5)).toBe(0.05);
    expect(clampSimDeltaSeconds(-1)).toBe(0);
    expect(clampSimDeltaSeconds(0.016)).toBeCloseTo(0.016, 6);

    const afterOneMin = advanceSimulation(initial, 60);
    expect(afterOneMin.elapsedSimMins).toBeCloseTo(1, 6);
    expect(getCorridorClockMinutes(afterOneMin)).toBeCloseTo(9 * 60 + 1, 6);
  });

  it('assigns GPS and CELL_TOWER live signal sources outside dead zones', () => {
    expect(resolveLiveSignalSource(10, 362)).toBe('CELL_TOWER');
    expect(resolveLiveSignalSource(120, 362)).toBe('CELL_TOWER');
    expect(resolveLiveSignalSource(210, 362)).toBe('GPS');
    expect(resolveLiveSignalSource(350, 362)).toBe('CELL_TOWER');
  });

  it('falls back to SCHEDULE_INTERPOLATED and SIGNAL_ESTIMATED when Dead Zone is active', () => {
    const initial = createSimulationState(dataset, '2026-12-14T09:00:00.000Z');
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

    // Multi-step real-time 1x advanceSimulation ramps train speed gradually (20608 live at 16:30 IST / 11:00 UTC)
    let state = createSimulationState(dataset, '2026-12-14T11:00:00.000Z');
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

    const base = createSimulationState(dataset, '2026-12-16T03:30:00.000Z');
    expect(base.istSynced).toBe(true);

    // Re-syncing to real IST 23:10 sets speed 1x, baseClockMins = 1390, and tracks real IST clock
    const istDate = new Date('2026-12-16T17:40:00.000Z'); // 23:10 IST
    const synced = syncSimulationToRealIst(base, istDate);
    expect(synced.istSynced).toBe(true);
    expect(synced.simSpeed).toBe(REAL_TIME_SIM_SPEED);
    expect(getCorridorClockMinutes(synced)).toBe(23 * 60 + 10);

    const train12658 = dataset.trains.find((t) => t.trainNumber === '12658')!;
    expect(getTrainEffectiveClockMinutes(synced, train12658)).toBe(23 * 60 + 10);

    // Advancing 5 minutes at real-time 1x advances corridor IST clock to 23:15
    const advancedIst = advanceSimulation(synced, 300, '2026-12-16T17:45:00.000Z');
    expect(advancedIst.istSynced).toBe(true);
    expect(getCorridorClockMinutes(advancedIst)).toBe(23 * 60 + 15);

    // Live feed delay overrides apply cleanly to matching trains only
    const withDelay = applyLiveFeedOverridesToSimulation(advancedIst, {
      '12658': { delayMins: 19 },
      UNKNOWN: { delayMins: 42 },
    });
    expect(withDelay.profilesByTrain['12658']!.delayMins).toBe(19);
  });

  it('summarizes active vs. terminal-halted corridor trains accurately across late-night and daytime IST windows', () => {
    // 00:37 IST = 19:07 UTC previous day -> overnight 12658 Chennai Mail is RUNNING; 5 daytime trains are HALTED
    const nightState = createSimulationState(dataset, '2026-12-16T19:07:00.000Z');
    const nightSnapshot = computeFleetTelemetry(dataset, nightState, '2026-12-16T19:07:00.000Z');
    const nightSummary = summarizeFleetActivity(
      dataset.trains,
      nightSnapshot.telemetryByTrain,
      getCorridorClockMinutes(nightState)
    );

    expect(nightSummary.totalTrains).toBe(6);
    expect(nightSummary.runningCount).toBe(1);
    expect(nightSummary.haltedCount).toBe(5);
    expect(nightSummary.estimatedCount).toBe(0);
    expect(nightSummary.activeTrainNumbers).toEqual(['12658']);
    expect(nightSummary.nextDepartureTrainNumber).toBe('12007');
    expect(nightSummary.nextDepartureTime).toBe('06:00');
    expect(nightSummary.nextDepartureInMins).toBe(5 * 60 + 23);

    // Midnight continuity: 23:55 IST advancing 10 minutes into 00:05 IST keeps 12658 active
    const beforeMidnight = createSimulationState(dataset, '2026-12-16T18:25:00.000Z'); // 23:55 IST
    const afterMidnight = advanceSimulation(beforeMidnight, 600, '2026-12-16T18:35:00.000Z'); // 00:05 IST
    const postMidnightSnapshot = computeFleetTelemetry(
      dataset,
      afterMidnight,
      '2026-12-16T18:35:00.000Z'
    );
    const postMidnightSummary = summarizeFleetActivity(
      dataset.trains,
      postMidnightSnapshot.telemetryByTrain,
      getCorridorClockMinutes(afterMidnight)
    );
    expect(postMidnightSummary.activeTrainNumbers).toEqual(['12658']);

    // Daytime window: 17:15 IST (11:45 UTC) has multiple active trains simultaneously mid-run
    const dayState = createSimulationState(dataset, '2026-12-16T11:45:00.000Z');
    const daySnapshot = computeFleetTelemetry(dataset, dayState, '2026-12-16T11:45:00.000Z');
    const daySummary = summarizeFleetActivity(
      dataset.trains,
      daySnapshot.telemetryByTrain,
      getCorridorClockMinutes(dayState)
    );
    expect(daySummary.totalTrains).toBe(6);
    expect(daySummary.runningCount).toBeGreaterThanOrEqual(3);
    expect(daySummary.activeTrainNumbers).toEqual(
      expect.arrayContaining(['12609', '20608', '12008'])
    );
  });

  it('resolves the real upcoming station on SBC-TK-ASK instead of defaulting to ASK PF 1 at Km 31', () => {
    // At 00:31 IST (~19:01 UTC prior day) 16579 is running near Km 31 after GHL (25 km), ahead of DBL (41 km)
    const state = createSimulationState(sbcTkAskDataset, '2026-12-25T19:01:00.000Z');
    const snap = computeFleetTelemetry(sbcTkAskDataset, state, '2026-12-25T19:01:00.000Z');
    const tel16579 = snap.telemetryByTrain['16579']!;
    const next16579 = snap.nextStationByTrain['16579']!;
    expect(tel16579.currentKm).toBeGreaterThan(25);
    expect(tel16579.currentKm).toBeLessThan(41);
    expect(next16579.code).toBe('DBL');
    expect(next16579.code).not.toBe('ASK');

    // Also verifies 2-stop origin->terminus fallback picks upcoming corridor station DBL instead of ASK
    const twoStopDataset: CorridorDataset = {
      ...sbcTkAskDataset,
      trains: sbcTkAskDataset.trains.map((t) =>
        t.trainNumber === '16579'
          ? { ...t, stops: [t.stops[0]!, t.stops[t.stops.length - 1]!] }
          : t
      ),
    };
    const fallbackSnap = computeFleetTelemetry(
      twoStopDataset,
      createSimulationState(twoStopDataset, '2026-12-25T19:15:00.000Z'),
      '2026-12-25T19:15:00.000Z'
    );
    expect(fallbackSnap.telemetryByTrain['16579']!.currentKm).toBeGreaterThan(25);
    expect(fallbackSnap.telemetryByTrain['16579']!.currentKm).toBeLessThan(41);
    expect(fallbackSnap.nextStationByTrain['16579']!.code).toBe('DBL');
  });

  it('scales emit interval cleanly on long 105-station routes and landing overview while preserving 1x IST delta clamping', () => {
    expect(resolveSimulationEmitIntervalMs(16, false)).toBe(56);
    expect(resolveSimulationEmitIntervalMs(32, false)).toBe(120);
    expect(resolveSimulationEmitIntervalMs(105, false)).toBe(250);
    expect(resolveSimulationEmitIntervalMs(105, true)).toBe(1000);
    expect(resolveSimulationEmitIntervalMs(16, true)).toBe(1000);

    expect(clampThrottledSimDeltaSeconds(0.25, 250)).toBe(0.25);
    expect(clampThrottledSimDeltaSeconds(1.0, 1000)).toBe(1.0);
    expect(clampThrottledSimDeltaSeconds(10, 250)).toBe(0.375);
    expect(clampThrottledSimDeltaSeconds(-1, 250)).toBe(0);
  });
});
