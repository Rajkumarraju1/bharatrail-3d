import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import type { CorridorDataset, TrainTelemetry } from '../types/railway';
import { buildCorridorSignals, evaluateBlockSignals } from './signaling';
import {
  computeStationBoardEntries,
  countAtStationEntries,
  filterStationBoardEntries,
  formatConsistPreview,
  formatStationEtaLabel,
  isMajorCorridorHub,
  resolveStationBoardOnCameraChange,
  selectStationForUnobstructedView,
  toggleStationBoardInCameraMode,
} from './stationBoard';

const dataset = rawDataset as CorridorDataset;

describe('Station Board Telemetry & ETA helpers', () => {
  it('identifies major junctions/hubs and formats compact consist previews without booking UI data', () => {
    const hubCodes = dataset.stations.filter((s) => isMajorCorridorHub(s)).map((s) => s.code);
    expect(hubCodes).toContain('SBC');
    expect(hubCodes).toContain('KJM');
    expect(hubCodes).toContain('BWT');
    expect(hubCodes).toContain('JTJ');
    expect(hubCodes).toContain('KPD');
    expect(hubCodes).toContain('AJJ');
    expect(hubCodes).toContain('MAS');

    const mail = dataset.trains.find((t) => t.trainNumber === '12658')!;
    const mailConsist = formatConsistPreview(mail);
    expect(mailConsist.consistPreview).toContain('LOCO');
    expect(mailConsist.consistPreview).toContain('1A');
    expect(mailConsist.consistPreview).toContain('3A');
    expect(mailConsist.consistPreview).toContain('SL');
    expect(mailConsist.totalUnits).toBeGreaterThanOrEqual(12);

    const vb = dataset.trains.find((t) => t.trainNumber === '20608')!;
    const vbConsist = formatConsistPreview(vb);
    expect(vbConsist.totalUnits).toBe(16);
    expect(vbConsist.consistPreview).toContain('EC');
    expect(vbConsist.consistPreview).toContain('CC');

    expect(formatStationEtaLabel(0, 'AT_PLATFORM')).toBe('AT PLATFORM');
    expect(formatStationEtaLabel(14, 'APPROACHING')).toBe('14 min');
    expect(formatStationEtaLabel(75, 'APPROACHING')).toBe('1h 15m');
  });

  it('computes approaching/at-platform status, ETA sorting, platform, and signal aspect accurately', () => {
    const jtj = dataset.stations.find((s) => s.code === 'JTJ')!; // 148 km
    const signals = buildCorridorSignals(dataset.stations, dataset.corridor.totalDistanceKm);

    // 12658 (DOWN, stops at JTJ PF 4): halted right at JTJ platform -> AT_PLATFORM (0 min)
    // 12610 (DOWN, stops at JTJ PF 1): 128 km, 80 km/h -> 20 km away -> ETA 15 min
    // 12609 (UP, stops at JTJ PF 5): 208 km, 100 km/h -> 60 km away -> ETA 36 min
    // 20608 (DOWN, non-stop at JTJ): 118 km, 120 km/h -> 30 km away -> ETA 15 min (PASSING/NON-STOP)
    // 12007 (UP, already passed JTJ toward SBC at 90 km) -> DEPARTED
    const telemetryByTrain: Record<string, TrainTelemetry> = {
      '12658': {
        trainNumber: '12658',
        currentKm: 148.0,
        speedKmph: 0,
        delayMins: 0,
        status: 'HALTED',
        signalSource: 'CELL_TOWER',
        lastUpdated: '2026-12-14T09:00:00.000Z',
      },
      '12610': {
        trainNumber: '12610',
        currentKm: 128.0,
        speedKmph: 80,
        delayMins: 0,
        status: 'RUNNING',
        signalSource: 'CELL_TOWER',
        lastUpdated: '2026-12-14T09:00:00.000Z',
      },
      '12609': {
        trainNumber: '12609',
        currentKm: 208.0,
        speedKmph: 100,
        delayMins: 0,
        status: 'RUNNING',
        signalSource: 'GPS',
        lastUpdated: '2026-12-14T09:00:00.000Z',
      },
      '20608': {
        trainNumber: '20608',
        currentKm: 118.0,
        speedKmph: 120,
        delayMins: 0,
        status: 'RUNNING',
        signalSource: 'CELL_TOWER',
        lastUpdated: '2026-12-14T09:00:00.000Z',
      },
      '12007': {
        trainNumber: '12007',
        currentKm: 90.0,
        speedKmph: 115,
        delayMins: 0,
        status: 'RUNNING',
        signalSource: 'CELL_TOWER',
        lastUpdated: '2026-12-14T09:00:00.000Z',
      },
    };

    const evalSignals = evaluateBlockSignals(
      signals,
      dataset.trains,
      telemetryByTrain,
      dataset.corridor.totalDistanceKm
    );
    const entries = computeStationBoardEntries(jtj, dataset.trains, telemetryByTrain, evalSignals);

    // AT_PLATFORM first
    expect(entries[0]!.train.trainNumber).toBe('12658');
    expect(entries[0]!.status).toBe('AT_PLATFORM');
    expect(entries[0]!.platform).toBe(4);
    expect(entries[0]!.etaLabel).toBe('AT PLATFORM');

    // APPROACHING trains ordered by ETA, then distance
    const approaching = entries.filter((e) => e.status === 'APPROACHING');
    expect(approaching.map((e) => e.train.trainNumber)).toEqual(['12610', '20608', '12609']);
    expect(approaching[0]!.distanceAwayKm).toBe(20);
    expect(approaching[0]!.etaMins).toBe(15);
    expect(approaching[0]!.platform).toBe(1);
    expect(approaching[0]!.signalAspect).not.toBeNull();

    expect(approaching[1]!.stopsAtStation).toBe(false);
    expect(approaching[1]!.platform).toBeNull();
    expect(approaching[1]!.etaMins).toBe(15);

    expect(approaching[2]!.direction).toBe('UP');
    expect(approaching[2]!.distanceAwayKm).toBe(60);
    expect(approaching[2]!.etaMins).toBe(36);
    expect(approaching[2]!.platform).toBe(5);

    // DEPARTED last
    const last = entries[entries.length - 1]!;
    expect(last.train.trainNumber).toBe('12007');
    expect(last.status).toBe('DEPARTED');
    expect(last.etaMins).toBeNull();
    expect(last.etaLabel).toBe('DEPARTED');
  });

  it('enters STATION view with board closed by default, toggles manually in STATION, and closes when switching modes', () => {
    const picked = selectStationForUnobstructedView('JTJ');
    expect(picked).toEqual({
      selectedStationCode: 'JTJ',
      cameraMode: 'STATION',
      stationBoardOpen: false,
    });

    // Manual Board toggle only operates while in STATION view
    expect(toggleStationBoardInCameraMode('STATION', false)).toBe(true);
    expect(toggleStationBoardInCameraMode('STATION', true)).toBe(false);
    expect(toggleStationBoardInCameraMode('OVERVIEW', false)).toBe(false);
    expect(toggleStationBoardInCameraMode('FOLLOW', true)).toBe(false);

    // Switching out of STATION closes stationBoardOpen
    expect(resolveStationBoardOnCameraChange('STATION', true)).toBe(true);
    expect(resolveStationBoardOnCameraChange('OVERVIEW', true)).toBe(false);
    expect(resolveStationBoardOnCameraChange('FOLLOW', true)).toBe(false);
    expect(resolveStationBoardOnCameraChange('CAB', true)).toBe(false);
  });

  it('resolves pre-departure originating trains as AT_PLATFORM with departure countdown and supports AT filter', () => {
    const sbc = dataset.stations.find((s) => s.code === 'SBC')!;
    const jtJ = dataset.stations.find((s) => s.code === 'JTJ')!;

    // Synthetic late-night 23:30 originating train from SBC PF 8 -> MAS
    const lateNightTrain = {
      trainNumber: '12692',
      name: 'Bengaluru–Chennai Night Mail',
      category: 'Mail/Express' as const,
      direction: 'DOWN' as const,
      stops: [
        {
          stationCode: 'SBC',
          arr: null,
          dep: '23:30',
          haltMins: 0,
          distanceKm: 0,
          platform: 8,
        },
        {
          stationCode: 'JTJ',
          arr: '02:05',
          dep: '02:07',
          haltMins: 2,
          distanceKm: 148,
          platform: 2,
        },
        {
          stationCode: 'MAS',
          arr: '05:25',
          dep: null,
          haltMins: 0,
          distanceKm: 362,
          platform: 5,
        },
      ],
    };

    // At 23:09 (21 mins before 23:30 departure) at SBC:
    // even with minimal halted origin telemetry, train resolves cleanly as AT_PLATFORM / ORIGINATING
    const evalClock2309 = 23 * 60 + 9;
    const entriesWithTel = computeStationBoardEntries(
      sbc,
      [lateNightTrain, ...dataset.trains],
      {
        '12692': {
          trainNumber: '12692',
          currentKm: 0,
          speedKmph: 0,
          delayMins: 0,
          status: 'HALTED',
          signalSource: 'CELL_TOWER',
          lastUpdated: '2026-12-16T17:39:00.000Z',
        },
        '12609': {
          trainNumber: '12609',
          currentKm: 40,
          speedKmph: 95,
          delayMins: 0,
          status: 'RUNNING',
          signalSource: 'GPS',
          lastUpdated: '2026-12-16T17:39:00.000Z',
        },
        '12008': {
          trainNumber: '12008',
          currentKm: 120,
          speedKmph: 115,
          delayMins: 0,
          status: 'RUNNING',
          signalSource: 'CELL_TOWER',
          lastUpdated: '2026-12-16T17:39:00.000Z',
        },
      },
      undefined,
      { corridorClockMins: evalClock2309 }
    );

    const originEntry = entriesWithTel.find((e) => e.train.trainNumber === '12692')!;
    expect(originEntry).toBeDefined();
    expect(originEntry.status).toBe('AT_PLATFORM');
    expect(originEntry.dwellRole).toBe('ORIGINATING');
    expect(originEntry.platform).toBe(8);
    expect(originEntry.departsInMins).toBe(21);
    expect(originEntry.departureNote).toBe('Departs 23:30 · in 21 min');
    expect(originEntry.etaLabel).toBe('AT PLATFORM');

    // Also verifies pre-departure originating train appears even before active telemetry ping
    const preSpawnEntries = computeStationBoardEntries(
      sbc,
      [lateNightTrain],
      {},
      undefined,
      { corridorClockMins: evalClock2309 }
    );
    expect(preSpawnEntries).toHaveLength(1);
    expect(preSpawnEntries[0]!.status).toBe('AT_PLATFORM');
    expect(preSpawnEntries[0]!.departureNote).toBe('Departs 23:30 · in 21 min');

    // Verify AT filter isolates only trains currently at the station
    expect(countAtStationEntries(entriesWithTel)).toBe(1);
    const atOnly = filterStationBoardEntries(entriesWithTel, 'AT', false);
    expect(atOnly.map((e) => e.train.trainNumber)).toEqual(['12692']);

    // Verify DOWN / UP filtering separates approaching vs departed cleanly
    const downOnly = filterStationBoardEntries(entriesWithTel, 'DOWN', false);
    expect(downOnly.map((e) => e.train.trainNumber)).toEqual(['12692']); // 12008 departed SBC
    const upOnly = filterStationBoardEntries(entriesWithTel, 'UP', false);
    expect(upOnly.map((e) => e.train.trainNumber)).toEqual(['12609']);

    // Intermediate dwelling halt countdown at JTJ (clock = 02:05 -> 2 min left to 02:07 dep)
    const dwellEntries = computeStationBoardEntries(
      jtJ,
      [lateNightTrain],
      {
        '12692': {
          trainNumber: '12692',
          currentKm: 148,
          speedKmph: 0,
          delayMins: 0,
          status: 'HALTED',
          signalSource: 'CELL_TOWER',
          lastUpdated: '2026-12-16T20:35:00.000Z',
        },
      },
      undefined,
      { corridorClockMins: 2 * 60 + 5 }
    );
    expect(dwellEntries[0]!.status).toBe('AT_PLATFORM');
    expect(dwellEntries[0]!.dwellRole).toBe('DWELLING');
    expect(dwellEntries[0]!.departsInMins).toBe(2);
    expect(dwellEntries[0]!.departureNote).toBe('Departs 02:07 · in 2 min');

    // Same-Platform Conflict Guard prevents duplicate active platforms on Station Board
    const kpd = dataset.stations.find((s) => s.code === 'KPD')!; // 12007 and 20608 both request PF 4
    const kpdEntries = computeStationBoardEntries(kpd, dataset.trains, {
      '12007': {
        trainNumber: '12007',
        currentKm: 232,
        speedKmph: 0,
        delayMins: 0,
        status: 'HALTED',
        signalSource: 'CELL_TOWER',
        lastUpdated: '2026-12-16T18:00:00.000Z',
      },
      '20608': {
        trainNumber: '20608',
        currentKm: 226,
        speedKmph: 120,
        delayMins: 0,
        status: 'RUNNING',
        signalSource: 'GPS',
        lastUpdated: '2026-12-16T18:00:00.000Z',
      },
    });
    const pfs = kpdEntries.map((e) => e.platform).filter((pf): pf is number => pf !== null);
    expect(pfs).toHaveLength(2);
    expect(new Set(pfs).size).toBe(2);
  });
});
