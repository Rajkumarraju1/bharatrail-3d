import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import { getTrainConsistSpec } from '../scene/TrainFleet';
import type { CorridorDataset } from '../types/railway';
import {
  CORRIDOR_ARC_LENGTH_DIVISIONS,
  DEFAULT_TRACK_HALF_SPACING,
  PLATFORM_BAY_STEP,
  buildCorridorCurve,
  buildSmoothedCurvePoints,
  computeDelayMinutes,
  computeStationETAs,
  computeStationTrackLayout,
  computeTrainTrackOffset,
  evaluateTurnoutLateralAtKm,
  formatMinutesToTime,
  getLadderSwitchWindow,
  getPlatformTrackOffset,
  interpolateScheduledState,
  kmToProgress,
  parseTimeToMinutes,
  progressToKm,
  projectLatLngToWorld,
  resolveScheduleTimeline,
  sampleRouteAtKm,
} from './routeMath';

const dataset = rawDataset as CorridorDataset;

describe('sbc-mas.json dataset integrity', () => {
  it('defines SBC-MAS corridor with 15 real lat/lng stations and >= 3 trains', () => {
    expect(dataset.corridor.id).toBe('SBC-MAS');
    expect(dataset.corridor.totalDistanceKm).toBe(362);
    expect(dataset.corridor.zones).toEqual(['SWR', 'SR']);
    expect(dataset.corridor.waypoints.length).toBeGreaterThanOrEqual(20);

    const codes = dataset.stations.map((s) => s.code);
    expect(codes).toEqual([
      'SBC',
      'KJM',
      'WFD',
      'BWT',
      'KPN',
      'JTJ',
      'VN',
      'AB',
      'KPD',
      'WJR',
      'AJJ',
      'TRL',
      'AVD',
      'PER',
      'MAS',
    ]);

    const junctions = dataset.stations.filter((s) => s.isJunction).map((s) => s.code);
    expect(junctions).toEqual(['JTJ', 'KPD', 'AJJ']);

    for (const s of dataset.stations) {
      expect(typeof s.lat).toBe('number');
      expect(typeof s.lng).toBe('number');
    }

    const sbcWorld = projectLatLngToWorld(
      dataset.stations[0]!.lat!,
      dataset.stations[0]!.lng!,
      dataset.stations[0]!.elevationM ?? 918
    );
    const masWorld = projectLatLngToWorld(
      dataset.stations[dataset.stations.length - 1]!.lat!,
      dataset.stations[dataset.stations.length - 1]!.lng!,
      dataset.stations[dataset.stations.length - 1]!.elevationM ?? 6
    );
    expect(sbcWorld.worldX).toBeLessThan(-250);
    expect(sbcWorld.worldY).toBeGreaterThan(6.5);
    expect(masWorld.worldX).toBeGreaterThan(240);
    expect(masWorld.worldY).toBeLessThan(0.2);

    expect(dataset.trains.length).toBeGreaterThanOrEqual(3);
    const stationSet = new Set(codes);
    for (const train of dataset.trains) {
      for (const stop of train.stops) {
        expect(stationSet.has(stop.stationCode)).toBe(true);
      }
    }
  });
});

describe('routeMath spline and distance mapping', () => {
  it('clamps and round-trips kmToProgress / progressToKm', () => {
    expect(kmToProgress(-10, 362)).toBe(0);
    expect(kmToProgress(181, 362)).toBeCloseTo(0.5, 6);
    expect(kmToProgress(400, 362)).toBe(1);
    expect(progressToKm(0.5, 362)).toBeCloseTo(181, 6);
  });

  it('offsets DOWN and UP tracks in parallel and reverses tangents', () => {
    const curve = buildCorridorCurve(dataset.corridor.waypoints);
    const downSample = sampleRouteAtKm(curve, 148, dataset.corridor.totalDistanceKm, 'DOWN');
    const upSample = sampleRouteAtKm(curve, 148, dataset.corridor.totalDistanceKm, 'UP');

    // Parallel offset distance = 2 * DEFAULT_TRACK_HALF_SPACING (0.56)
    const dx = downSample.position.x - upSample.position.x;
    const dy = downSample.position.y - upSample.position.y;
    const dz = downSample.position.z - upSample.position.z;
    expect(Math.hypot(dx, dy, dz)).toBeCloseTo(DEFAULT_TRACK_HALF_SPACING * 2, 4);

    // Sweeping corridor spline spans > 550 world units with high-res arc-length LUT & Z curvature
    expect(curve.getLength()).toBeGreaterThan(550);
    expect(curve.arcLengthDivisions).toBeGreaterThanOrEqual(CORRIDOR_ARC_LENGTH_DIVISIONS);
    const zVals = dataset.corridor.waypoints.map((w) => w.worldZ);
    expect(Math.max(...zVals) - Math.min(...zVals)).toBeGreaterThan(100);

    // Tangents point in opposite directions
    const dot =
      downSample.tangent.x * upSample.tangent.x +
      downSample.tangent.y * upSample.tangent.y +
      downSample.tangent.z * upSample.tangent.z;
    expect(dot).toBeCloseTo(-1, 4);
  });
});

describe('routeMath schedule, overnight wrap, delay, and ETA math', () => {
  it('handles overnight wrap-around for 12658 Chennai Mail', () => {
    const mail = dataset.trains.find((t) => t.trainNumber === '12658')!;
    const resolved = resolveScheduleTimeline(mail.stops);
    expect(resolved[0]?.depMinutes).toBe(parseTimeToMinutes('22:40'));
    // 04:35 next day = 1440 + 275 = 1715
    expect(resolved[resolved.length - 1]?.arrMinutes).toBe(1715);

    // At 00:59 (59 mins past midnight), train is halted at JTJ (148 km)
    const haltState = interpolateScheduledState(
      mail,
      parseTimeToMinutes('00:59'),
      dataset.corridor.totalDistanceKm
    );
    expect(haltState.status).toBe('HALTED');
    expect(haltState.speedKmph).toBe(0);
    expect(haltState.currentStationCode).toBe('JTJ');
    expect(haltState.currentKm).toBe(148);

    // At 01:36, train is running between JTJ (148) and KPD (232)
    const runState = interpolateScheduledState(
      mail,
      parseTimeToMinutes('01:36'),
      dataset.corridor.totalDistanceKm
    );
    expect(runState.status).toBe('RUNNING');
    expect(runState.speedKmph).toBeGreaterThan(50);
    expect(runState.currentKm).toBeGreaterThan(148);
    expect(runState.currentKm).toBeLessThan(232);
    expect(runState.nextStationCode).toBe('KPD');
  });

  it('smoothly accelerates from 0 and supports UP-direction trains', () => {
    const upShatabdi = dataset.trains.find((t) => t.trainNumber === '12007')!;
    // Departed MAS (362 km) at 06:00; check 06:01 (accelerating) vs 06:45 (cruising)
    const accel = interpolateScheduledState(
      upShatabdi,
      parseTimeToMinutes('06:01'),
      dataset.corridor.totalDistanceKm
    );
    const cruise = interpolateScheduledState(
      upShatabdi,
      parseTimeToMinutes('06:45'),
      dataset.corridor.totalDistanceKm
    );

    expect(accel.status).toBe('RUNNING');
    expect(accel.currentKm).toBeLessThan(362);
    expect(accel.speedKmph).toBeLessThan(cruise.speedKmph);
    expect(cruise.currentKm).toBeGreaterThan(232);
    expect(cruise.nextStationCode).toBe('KPD');
  });

  it('computes delay minutes and per-station ETAs accurately', () => {
    const shatabdi = dataset.trains.find((t) => t.trainNumber === '12008')!;
    // Scheduled at SBC dep 16:15 (0 km), KPD arr 19:13 (232 km).
    // If at 19:28 the train is at 232 km, it is +15 mins delayed.
    const simTime = parseTimeToMinutes('19:28');
    const delay = computeDelayMinutes(shatabdi, 232, simTime);
    expect(delay).toBe(15);

    const etas = computeStationETAs(shatabdi, 232, delay, simTime);
    expect(etas.map((e) => e.status)).toEqual(['PASSED', 'AT_STATION', 'UPCOMING']);
    expect(etas[1]?.platform).toBe(3);
    expect(etas[2]?.estimatedArr).toBe(formatMinutesToTime(parseTimeToMinutes('21:25') + 15));
  });
});

describe('rule-based station track layout and platform routing', () => {
  it('keeps wayside stations (platforms <= 2) on straight UP/DOWN mainlines with no throat', () => {
    const waysideLayout = computeStationTrackLayout(
      { code: 'WYS', name: 'Wayside Halt', distanceKm: 100, isJunction: false, platforms: 2 },
      362
    );
    expect(waysideLayout.isMultiPlatform).toBe(false);
    expect(waysideLayout.throatKm).toBe(0);
    expect(waysideLayout.platformTracks.map((t) => t.trackOffset)).toEqual([
      -DEFAULT_TRACK_HALF_SPACING,
      DEFAULT_TRACK_HALF_SPACING,
    ]);
  });

  it('fans multi-platform stations into PF 1..N with non-overlapping SBC/KJM throats', () => {
    const sbc = dataset.stations.find((s) => s.code === 'SBC')!;
    const kjm = dataset.stations.find((s) => s.code === 'KJM')!;
    const sbcLayout = computeStationTrackLayout(sbc, 362, dataset.stations);
    const kjmLayout = computeStationTrackLayout(kjm, 362, dataset.stations);

    expect(sbcLayout.isMultiPlatform).toBe(true);
    expect(sbcLayout.platformTracks).toHaveLength(10);
    expect(getPlatformTrackOffset(1)).toBeCloseTo(-DEFAULT_TRACK_HALF_SPACING, 5);
    expect(getPlatformTrackOffset(2)).toBeCloseTo(DEFAULT_TRACK_HALF_SPACING, 5);
    expect(getPlatformTrackOffset(3)).toBeCloseTo(-(DEFAULT_TRACK_HALF_SPACING + PLATFORM_BAY_STEP), 5);
    expect(getPlatformTrackOffset(4)).toBeCloseTo(DEFAULT_TRACK_HALF_SPACING + PLATFORM_BAY_STEP, 5);
    // SBC exit throat finishes cleanly before KJM entry throat begins
    expect(sbcLayout.exitEndKm).toBeLessThan(kjmLayout.entryStartKm);
  });

  it('smoothly switches trains step-by-step through station throat onto assigned platform track', () => {
    const mail = dataset.trains.find((t) => t.trainNumber === '12658')!;
    // At KPD (232 km), 12658 is assigned PF 5 (tier 2)
    const kpd = dataset.stations.find((s) => s.code === 'KPD')!;
    const kpdLayout = computeStationTrackLayout(kpd, 362, dataset.stations);
    const pf5Offset = getPlatformTrackOffset(5);

    // Outside station throat -> DOWN mainline (-DEFAULT_TRACK_HALF_SPACING)
    expect(computeTrainTrackOffset(mail, dataset.stations, 210, 362)).toBeCloseTo(
      -DEFAULT_TRACK_HALF_SPACING,
      5
    );
    // Mid entry throat -> stepping from mainline toward PF 5
    const midThroatKm = (kpdLayout.entryStartKm + kpdLayout.entryEndKm) / 2;
    const midOffset = computeTrainTrackOffset(mail, dataset.stations, midThroatKm, 362);
    expect(midOffset).toBeLessThan(-DEFAULT_TRACK_HALF_SPACING);
    expect(midOffset).toBeGreaterThan(pf5Offset);
    // At KPD platform -> PF 5
    expect(computeTrainTrackOffset(mail, dataset.stations, 232, 362)).toBeCloseTo(pf5Offset, 5);
  });

  it('smoothly merges outermost platform tracks (PF 1..N) and train routing without sharp elbows', () => {
    const sbc = dataset.stations.find((s) => s.code === 'SBC')!;
    const mas = dataset.stations.find((s) => s.code === 'MAS')!;
    const sbcLayout = computeStationTrackLayout(sbc, 362, dataset.stations);
    const masLayout = computeStationTrackLayout(mas, 362, dataset.stations);

    // Every outermost tier switches across a substantial overlapping window, never compressed < 0.7 km
    const sbcOuterWin = getLadderSwitchWindow(sbcLayout, 4);
    expect(sbcOuterWin.exitSwitchEndKm - sbcOuterWin.exitSwitchStartKm).toBeGreaterThan(0.7);
    expect(
      evaluateTurnoutLateralAtKm(sbcLayout, 10, sbcLayout.exitEndKm, DEFAULT_TRACK_HALF_SPACING, getPlatformTrackOffset(10))
    ).toBeCloseTo(DEFAULT_TRACK_HALF_SPACING, 5);

    // MAS PF 12 (outermost UP side) transitions smoothly without large per-step jumps
    const masPf12Offset = getPlatformTrackOffset(12);
    let prev = evaluateTurnoutLateralAtKm(
      masLayout,
      12,
      masLayout.entryStartKm,
      DEFAULT_TRACK_HALF_SPACING,
      masPf12Offset
    );
    expect(prev).toBeCloseTo(DEFAULT_TRACK_HALF_SPACING, 5);
    const steps = 40;
    for (let i = 1; i <= steps; i++) {
      const km =
        masLayout.entryStartKm + (i / steps) * (masLayout.entryEndKm - masLayout.entryStartKm);
      const cur = evaluateTurnoutLateralAtKm(
        masLayout,
        12,
        km,
        DEFAULT_TRACK_HALF_SPACING,
        masPf12Offset
      );
      expect(Math.abs(cur - prev)).toBeLessThan(0.32);
      prev = cur;
    }
    expect(prev).toBeCloseTo(masPf12Offset, 5);

    // Train 12609 (UP) departing MAS PF 10 smoothly merges back to +DEFAULT_TRACK_HALF_SPACING mainline
    const upIntercity = dataset.trains.find((t) => t.trainNumber === '12609')!;
    expect(computeTrainTrackOffset(upIntercity, dataset.stations, 362, 362)).toBeCloseTo(
      getPlatformTrackOffset(10),
      5
    );
    expect(computeTrainTrackOffset(upIntercity, dataset.stations, 325, 362)).toBeCloseTo(
      DEFAULT_TRACK_HALF_SPACING,
      5
    );

    // PER -> MAS gives spacious separation and a long, gentle 12-PF MAS entry throat (> 6 km)
    const per = dataset.stations.find((s) => s.code === 'PER')!;
    const perLayout = computeStationTrackLayout(per, 362, dataset.stations);
    expect(mas.distanceKm - per.distanceKm).toBeGreaterThanOrEqual(12);
    expect(perLayout.exitStartKm).toBeLessThan(masLayout.entryStartKm);
    expect(masLayout.entryEndKm - masLayout.entryStartKm).toBeGreaterThan(6);
  });

  it('defines 16/14/13/16 unit consists by category that fit comfortably within station platforms', () => {
    const mailSpec = getTrainConsistSpec('Mail/Express');
    const shatabdiSpec = getTrainConsistSpec('Shatabdi');
    const intercitySpec = getTrainConsistSpec('Intercity');
    const vbSpec = getTrainConsistSpec('Vande Bharat');

    expect(mailSpec.totalUnits).toBe(16);
    expect(mailSpec.isEmu).toBe(false);
    expect(shatabdiSpec.totalUnits).toBe(14);
    expect(shatabdiSpec.isEmu).toBe(false);
    expect(intercitySpec.totalUnits).toBe(13);
    expect(intercitySpec.isEmu).toBe(false);
    expect(vbSpec.totalUnits).toBe(16);
    expect(vbSpec.isEmu).toBe(true);
    expect(vbSpec.pantographUnits).toEqual([2, 6, 9, 13]);

    const vbTrain = dataset.trains.find((t) => t.category === 'Vande Bharat');
    expect(vbTrain?.trainNumber).toBe('20608');

    // Verify full 16-unit Vande Bharat consist length fits inside flat deck portion of every station (including SBC/MAS)
    const maxConsistKm = (vbSpec.totalUnits - 1) * vbSpec.carSpacingKm;
    for (const station of dataset.stations) {
      const layout = computeStationTrackLayout(station, 362, dataset.stations);
      const platLenKm = layout.exitStartKm - layout.entryEndKm;
      const isTerminus = station.distanceKm === 0 || station.distanceKm === 362;
      const minFlatSpan = isTerminus ? platLenKm * 0.89 : platLenKm * 0.78;
      expect(minFlatSpan).toBeGreaterThan(maxConsistKm);
    }

    const waysideLayout = computeStationTrackLayout(
      { code: 'WYS', name: 'Wayside Halt', distanceKm: 100, isJunction: false, platforms: 2 },
      362
    );
    expect(waysideLayout.platformLengthWorld).toBeGreaterThanOrEqual(16.5);
    expect((waysideLayout.exitStartKm - waysideLayout.entryEndKm) * 0.78).toBeGreaterThan(
      maxConsistKm
    );

    // Tight bends (JTJ/BWT) are corner-eased cleanly with high arc-length resolution and locked endpoints
    const smoothedPts = buildSmoothedCurvePoints(dataset.corridor.waypoints);
    expect(smoothedPts.length).toBeGreaterThan(dataset.corridor.waypoints.length);
    expect(smoothedPts[0]!.x).toBeCloseTo(dataset.corridor.waypoints[0]!.worldX, 5);
    expect(smoothedPts[smoothedPts.length - 1]!.x).toBeCloseTo(
      dataset.corridor.waypoints[dataset.corridor.waypoints.length - 1]!.worldX,
      5
    );
    expect(CORRIDOR_ARC_LENGTH_DIVISIONS).toBeGreaterThanOrEqual(6400);
  });
});
