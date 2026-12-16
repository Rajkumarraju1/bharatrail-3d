import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import type { CorridorDataset } from '../types/railway';
import {
  computeFleetTelemetry,
  createSimulationState,
  setTrainRunDayOffset,
} from './telemetrySim';
import {
  formatDurationMinutes,
  resolveTrainRunMetadata,
  searchTrainsBetweenStations,
  searchTrainsByQuery,
} from './trainSearch';

const dataset = rawDataset as CorridorDataset;

describe('trainSearch Station-to-Station & Direct Run-Day resolution', () => {
  it('filters trains by From -> To corridor direction with accurate times, halts, and duration', () => {
    expect(formatDurationMinutes(125)).toBe('2h 05m');
    expect(formatDurationMinutes(45)).toBe('45m');
    expect(searchTrainsBetweenStations(dataset.trains, 'SBC', 'SBC')).toEqual([]);

    // DOWN SBC -> MAS lists 12610, 20608, 12008, 12658 in chronological departure order
    const downMatches = searchTrainsBetweenStations(dataset.trains, 'SBC', 'MAS');
    expect(downMatches.map((m) => m.trainNumber)).toEqual([
      '12610',
      '20608',
      '12008',
      '12658',
    ]);

    const vbMatch = downMatches.find((m) => m.trainNumber === '20608')!;
    expect(vbMatch.departureTime).toBe('14:45');
    expect(vbMatch.arrivalTime).toBe('18:10');
    expect(vbMatch.durationMinutes).toBe(205);
    expect(vbMatch.durationFormatted).toBe('3h 25m');
    expect(vbMatch.haltsInBetween).toBe(1);
    expect(vbMatch.dayShift).toBe(0);

    const mailMatch = downMatches.find((m) => m.trainNumber === '12658')!;
    expect(mailMatch.departureTime).toBe('22:40');
    expect(mailMatch.arrivalTime).toBe('04:35');
    expect(mailMatch.durationMinutes).toBe(355);
    expect(mailMatch.durationFormatted).toBe('5h 55m');
    expect(mailMatch.dayShift).toBe(1);

    // Swapped direction MAS -> KPD returns only UP trains stopping at both MAS & KPD
    const upKpdMatches = searchTrainsBetweenStations(dataset.trains, 'MAS', 'KPD');
    expect(upKpdMatches.map((m) => m.trainNumber)).toEqual(['12007', '12609']);
  });

  it('finds trains by number or name and resolves Yesterday/Today/Tomorrow run days', () => {
    const numMatches = searchTrainsByQuery(dataset.trains, '20608');
    expect(numMatches).toHaveLength(1);
    expect(numMatches[0]?.name).toBe('Vande Bharat Express');

    const shatabdiMatches = searchTrainsByQuery(dataset.trains, 'shatabdi');
    expect(shatabdiMatches.map((t) => t.trainNumber)).toEqual(['12008', '12007']);

    const mail = dataset.trains.find((t) => t.trainNumber === '12658')!;
    // Yesterday's overnight 12658 is still LIVE at 02:00 (120 mins), COMPLETED by 09:00 (540 mins)
    const yesterdayNight = resolveTrainRunMetadata(mail, -1, 120);
    expect(yesterdayNight.runDayLabel).toBe('Yesterday');
    expect(yesterdayNight.spansMidnight).toBe(true);
    expect(yesterdayNight.runStatus).toBe('LIVE');

    const yesterdayMorning = resolveTrainRunMetadata(mail, -1, 540);
    expect(yesterdayMorning.runStatus).toBe('COMPLETED');

    const todayRun = resolveTrainRunMetadata(mail, 0, 540);
    expect(todayRun.runDayLabel).toBe('Today');
    expect(todayRun.runStatus).toBe('LIVE');

    const tomorrowRun = resolveTrainRunMetadata(mail, 1, 540);
    expect(tomorrowRun.runDayLabel).toBe('Tomorrow');
    expect(tomorrowRun.runStatus).toBe('SCHEDULED');
  });

  it('resolves live, yesterday-completed, and tomorrow-scheduled corridor positions in telemetrySim', () => {
    const baseState = createSimulationState(dataset, 10, '2026-12-15T09:00:00.000Z');
    const liveSnap = computeFleetTelemetry(dataset, baseState, '2026-12-15T09:00:00.000Z');
    const liveMail = liveSnap.telemetryByTrain['12658']!;
    expect(liveMail.currentKm).toBeGreaterThan(0);
    expect(liveMail.currentKm).toBeLessThan(362);

    const yestState = setTrainRunDayOffset(baseState, '12658', -1);
    const yestSnap = computeFleetTelemetry(dataset, yestState, '2026-12-15T09:00:00.000Z');
    expect(yestSnap.telemetryByTrain['12658']!.currentKm).toBe(362);
    expect(yestSnap.telemetryByTrain['12658']!.speedKmph).toBe(0);
    expect(yestSnap.nextStationByTrain['12658']!.currentStationCode).toBe('MAS');
    expect(yestSnap.nextStationByTrain['12658']!.currentPlatform).toBe(6);

    const tomState = setTrainRunDayOffset(baseState, '12658', 1);
    const tomSnap = computeFleetTelemetry(dataset, tomState, '2026-12-15T09:00:00.000Z');
    expect(tomSnap.telemetryByTrain['12658']!.currentKm).toBe(0);
    expect(tomSnap.telemetryByTrain['12658']!.speedKmph).toBe(0);
    expect(tomSnap.nextStationByTrain['12658']!.currentStationCode).toBe('SBC');
    expect(tomSnap.nextStationByTrain['12658']!.currentPlatform).toBe(3);
  });
});
