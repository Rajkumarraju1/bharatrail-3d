import { describe, expect, it } from 'vitest';
import hybMasRawDataset from '../../public/data/corridors/hyb-mas.json';
import stationIndexJson from '../../public/data/timetable/stationIndex.json';
import type { RealStationIndexEntry } from '../data/realTimetable';
import type { CorridorDataset } from '../types/railway';
import { resolveDynamicRealTrainRoute } from './dynamicRoute';
import { buildCorridorCurve, kmToProgress, projectLatLngToWorld } from './routeMath';

const hybMasCorridor = hybMasRawDataset as CorridorDataset;
const compiledStationIndex = stationIndexJson as Record<string, RealStationIndexEntry>;

describe('resolveDynamicRealTrainRoute dynamic 3D extension polyline builder', () => {
  it('resolves only the extension segment (TBM -> MS -> MSB -> SPE) and snaps SPE onto the 3D track centerline', () => {
    const stops = [
      { stationCode: 'TBM' },
      { stationCode: 'MS' },
      { stationCode: 'MSB' },
      { stationCode: 'SPE' },
      { stationCode: 'GDR' },
      { stationCode: 'NLR' },
      { stationCode: 'HYB' },
    ];

    const res = resolveDynamicRealTrainRoute(stops, {
      corridorStations: hybMasCorridor.stations,
      corridorWaypoints: hybMasCorridor.corridor.waypoints,
      stationIndex: compiledStationIndex,
    });

    expect(res.extendsBeyondCorridor).toBe(true);
    expect(res.extensionStationCodes).toEqual(['TBM', 'MS', 'MSB']);
    // Only draws the extension up to first shared corridor anchor SPE (not parallel to GDR..HYB)
    expect(res.resolvedStationCodes).toEqual(['TBM', 'MS', 'MSB', 'SPE']);
    expect(res.waypoints).toHaveLength(4);

    // TBM waypoint starts from projected WGS-84 coordinates at low rail height
    const tbmCoord = compiledStationIndex.TBM!;
    const expectedTbm = projectLatLngToWorld(tbmCoord.lat!, tbmCoord.lng!, 0);
    expect(res.waypoints[0]!.worldX).toBe(expectedTbm.worldX);
    expect(res.waypoints[0]!.worldZ).toBe(expectedTbm.worldZ);
    expect(res.waypoints[0]!.worldY).toBeGreaterThanOrEqual(0.08);

    // Final extension waypoint snaps flush to SPE's actual 3D corridor curve centerline
    const speStation = hybMasCorridor.stations.find((s) => s.code === 'SPE')!;
    const totalDistKm = hybMasCorridor.stations[hybMasCorridor.stations.length - 1]!.distanceKm;
    const curve = buildCorridorCurve([...hybMasCorridor.corridor.waypoints]);
    const expectedSpe = curve.getPointAt(kmToProgress(speStation.distanceKm, totalDistKm));
    const snappedSpe = res.waypoints[res.waypoints.length - 1]!;
    expect(Math.abs(snappedSpe.worldX - expectedSpe.x)).toBeLessThan(0.01);
    expect(Math.abs(snappedSpe.worldY - expectedSpe.y)).toBeLessThan(0.01);
    expect(Math.abs(snappedSpe.worldZ - expectedSpe.z)).toBeLessThan(0.01);
  });

  it('uses non-blocking fallback (no redundant polyline) when all stops belong to the mapped 3D corridor', () => {
    const insideCorridorStops = hybMasCorridor.stations.map((s) => ({ stationCode: s.code }));

    const res = resolveDynamicRealTrainRoute(insideCorridorStops, {
      corridorStations: hybMasCorridor.stations,
      corridorWaypoints: hybMasCorridor.corridor.waypoints,
      stationIndex: compiledStationIndex,
    });

    expect(res.extendsBeyondCorridor).toBe(false);
    expect(res.extensionStationCodes).toEqual([]);
    expect(res.waypoints).toEqual([]);
  });

  it('skips stations lacking coordinates gracefully without crashing', () => {
    const res = resolveDynamicRealTrainRoute(
      [
        { stationCode: 'TBM' },
        { stationCode: 'UNKNOWN_STN' },
        { stationCode: 'HYB' },
      ],
      {
        corridorStations: hybMasCorridor.stations,
        corridorWaypoints: hybMasCorridor.corridor.waypoints,
        stationIndex: {
          TBM: compiledStationIndex.TBM!,
          HYB: compiledStationIndex.HYB!,
        },
      },
    );

    expect(res.extendsBeyondCorridor).toBe(true);
    expect(res.resolvedStationCodes).toEqual(['TBM', 'HYB']);
    expect(res.waypoints).toHaveLength(2);
  });
});
