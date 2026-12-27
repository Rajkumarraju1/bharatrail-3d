import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import gdrRuRaw from '../../public/data/corridors/gdr-ru.json';
import sbcTkAskRaw from '../../public/data/corridors/sbc-tk-ask.json';
import type { CorridorDataset, TrainTelemetry } from '../types/railway';
import {
  computeStationBerthLimits,
  resolveCorridorPlatformAssignments,
  resolveStationPlatformAssignments,
  resolveStationViewThroatExclusions,
} from './platformConflict';
import {
  computeStationTrackLayout,
  computeTrainTrackOffset,
  getPlatformTrackOffset,
} from './routeMath';
import { computeFleetTelemetry, createSimulationState } from './telemetrySim';

const dataset = rawDataset as CorridorDataset;
const gdrRuDataset = gdrRuRaw as CorridorDataset;
const sbcTkAskDataset = sbcTkAskRaw as CorridorDataset;

describe('Same-Platform Conflict Guard', () => {
  it('assigns distinct platforms when two trains simultaneously claim the same scheduled platform at KPD and MAS', () => {
    const kpd = dataset.stations.find((s) => s.code === 'KPD')!; // 5 platforms (both 12007 & 20608 want PF 4)
    const mas = dataset.stations.find((s) => s.code === 'MAS')!; // 12 platforms (both 12007 & 20608 want PF 2)

    // Both 12007 (UP) and 20608 (DOWN) claiming KPD at the same time (12007 closer / at platform)
    const kpdResolved = resolveStationPlatformAssignments(kpd, dataset.trains, {
      '12007': { currentKm: 232.0, status: 'HALTED' },
      '20608': { currentKm: 224.0, status: 'RUNNING' },
      '12658': { currentKm: 220.0, status: 'RUNNING' },
    });

    expect(kpdResolved['12007']).toBe(4);
    expect(kpdResolved['20608']).toBeDefined();
    expect(kpdResolved['20608']).not.toBe(kpdResolved['12007']);
    expect(new Set(Object.values(kpdResolved)).size).toBe(Object.keys(kpdResolved).length);

    // Verify 3D turnout track offset separates them physically onto distinct platforms
    const train20608 = dataset.trains.find((t) => t.trainNumber === '20608')!;
    const train12007 = dataset.trains.find((t) => t.trainNumber === '12007')!;
    const off12007 = computeTrainTrackOffset(train12007, dataset.stations, 232, 362, {
      KPD: kpdResolved['12007']!,
    });
    const off20608 = computeTrainTrackOffset(train20608, dataset.stations, 232, 362, {
      KPD: kpdResolved['20608']!,
    });
    expect(off12007).toBeCloseTo(getPlatformTrackOffset(kpdResolved['12007']!), 6);
    expect(off20608).toBeCloseTo(getPlatformTrackOffset(kpdResolved['20608']!), 6);
    expect(off12007).not.toBeCloseTo(off20608, 3);

    // All 6 corridor trains terminating/dwelling at MAS simultaneously receive unique platforms
    const allAtMasTelemetry: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'>> = {};
    for (const train of dataset.trains) {
      allAtMasTelemetry[train.trainNumber] = { currentKm: 362, status: 'HALTED' };
    }
    const masResolved = resolveStationPlatformAssignments(mas, dataset.trains, allAtMasTelemetry);
    const masPfs = Object.values(masResolved);
    expect(masPfs).toHaveLength(dataset.trains.length);
    expect(new Set(masPfs).size).toBe(masPfs.length);
  });

  it('fills every available platform across all colliding trains and releases claims once a train departs', () => {
    const bwt = dataset.stations.find((s) => s.code === 'BWT')!; // 4 platforms
    const syntheticTrains = [0, 1, 2, 3].map((i) => ({
      trainNumber: `9900${i}`,
      name: `Express ${i}`,
      category: 'Mail/Express' as const,
      direction: 'DOWN' as const,
      stops: [
        {
          stationCode: 'BWT',
          arr: '10:00',
          dep: '10:02',
          haltMins: 2,
          distanceKm: 70,
          platform: 1, // All 4 request PF 1 simultaneously!
        },
        {
          stationCode: 'MAS',
          arr: '15:00',
          dep: null,
          haltMins: 0,
          distanceKm: 362,
          platform: 1,
        },
      ],
    }));

    const occupiedAllFour = resolveStationPlatformAssignments(bwt, syntheticTrains, {
      '99000': { currentKm: 70, status: 'HALTED' },
      '99001': { currentKm: 69, status: 'RUNNING' },
      '99002': { currentKm: 65, status: 'RUNNING' },
      '99003': { currentKm: 60, status: 'RUNNING' },
    });
    expect(new Set(Object.values(occupiedAllFour)).size).toBe(4);
    expect(Object.values(occupiedAllFour).sort()).toEqual([1, 2, 3, 4]);

    // Once 99000 departs past BWT (72 km > 70.35 km), it releases PF 1 for 99001
    const afterDeparture = resolveStationPlatformAssignments(bwt, syntheticTrains, {
      '99000': { currentKm: 72, status: 'RUNNING' },
      '99001': { currentKm: 70, status: 'HALTED' },
    });
    expect(afterDeparture['99000']).toBeUndefined();
    expect(afterDeparture['99001']).toBe(1);
  });

  it('populates conflict-free assignedPlatformsByTrain inside computeFleetTelemetry at any IST snapshot', () => {
    const state = createSimulationState(dataset, '2026-12-16T18:35:00.000Z'); // 00:05 IST
    const snap = computeFleetTelemetry(dataset, state, '2026-12-16T18:35:00.000Z');

    expect(snap.assignedPlatformsByTrain).toBeDefined();
    const corridorMap = resolveCorridorPlatformAssignments(
      dataset.stations,
      dataset.trains,
      snap.telemetryByTrain
    );
    expect(snap.assignedPlatformsByTrain).toEqual(corridorMap);

    // For every station, active/approaching platform claims never contain duplicates
    for (const station of dataset.stations) {
      const stationPfs: number[] = [];
      for (const train of dataset.trains) {
        const pf = snap.assignedPlatformsByTrain?.[train.trainNumber]?.[station.code];
        if (pf !== undefined) {
          stationPfs.push(pf);
        }
      }
      if (stationPfs.length <= station.platforms) {
        expect(new Set(stationPfs).size).toBe(stationPfs.length);
      }
    }
  });

  it('computes strict switch-throat berth fouling limits at 4-PF junctions and prioritizes active departures over completed rakes', () => {
    const gdr = gdrRuDataset.stations.find((s) => s.code === 'GDR')!;
    const gdrBerth = computeStationBerthLimits(
      gdr,
      gdrRuDataset.corridor.totalDistanceKm,
      gdrRuDataset.stations
    );
    expect(gdrBerth.isStartTerminus).toBe(true);
    expect(gdrBerth.berthStartKm).toBe(0);
    expect(gdrBerth.berthEndKm).toBeLessThan(3.9);

    const daySnap = computeFleetTelemetry(
      gdrRuDataset,
      createSimulationState(gdrRuDataset, '2026-12-25T05:00:00.000Z'),
      '2026-12-25T05:00:00.000Z'
    );
    const gdrPfs = resolveStationPlatformAssignments(gdr, gdrRuDataset.trains, daySnap.telemetryByTrain);
    expect(new Set(Object.values(gdrPfs)).size).toBe(Object.keys(gdrPfs).length);
  });

  it('enforces Station View berth/throat mutual exclusion and outer HOME approach hold on SBC-TK-ASK', () => {
    const sbc = sbcTkAskDataset.stations.find((s) => s.code === 'SBC')!;
    const sbcLayout = computeStationTrackLayout(
      sbc,
      sbcTkAskDataset.corridor.totalDistanceKm,
      sbcTkAskDataset.stations
    );
    const sbcBerth = computeStationBerthLimits(
      sbc,
      sbcTkAskDataset.corridor.totalDistanceKm,
      sbcTkAskDataset.stations
    );

    // 16579 traversing SBC exit ladder fan while 12629 attempts to follow on adjacent PF 3 branch
    const overlapTelemetry: Record<string, Pick<TrainTelemetry, 'currentKm' | 'status'>> = {
      '16579': { currentKm: 8.2, status: 'RUNNING' },
      '12629': { currentKm: 5.4, status: 'RUNNING' },
      '16580': { currentKm: 13.0, status: 'RUNNING' },
    };
    const assigned = resolveCorridorPlatformAssignments(
      sbcTkAskDataset.stations,
      sbcTkAskDataset.trains,
      overlapTelemetry,
      sbcTkAskDataset.corridor.totalDistanceKm
    );
    const exclusions = resolveStationViewThroatExclusions(
      sbcTkAskDataset.stations,
      sbcTkAskDataset.trains,
      overlapTelemetry,
      assigned,
      sbcTkAskDataset.corridor.totalDistanceKm
    );

    // 16579 clears first; 12629 is held cleanly inside its flat PF 3 berth; UP 16580 holds outside exitEndKm (HOME approach)
    expect(exclusions.holdsByTrain['16579']).toBeUndefined();
    expect(exclusions.holdsByTrain['12629']?.reason).toBe('STARTER_BERTH_HOLD');
    expect(exclusions.holdsByTrain['12629']?.maxLeadKm).toBeLessThan(sbcBerth.berthEndKm);
    expect(exclusions.holdsByTrain['16580']?.reason).toBe('HOME_APPROACH_HOLD');
    expect(exclusions.holdsByTrain['16580']?.minLeadKm).toBeGreaterThan(sbcLayout.exitEndKm);
  });
});
