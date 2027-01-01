import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import masCbeRaw from '../../public/data/corridors/mas-cbe.json';
import { getTimelineDotVariant } from '../components/JourneyTimeline';
import { getTrainConsistSpec } from '../scene/TrainFleet';
import type { CorridorDataset, Station } from '../types/railway';
import {
  CORRIDOR_ARC_LENGTH_DIVISIONS,
  DEFAULT_TRACK_HALF_SPACING,
  PLATFORM_BAY_STEP,
  PLATFORM_CANOPY_WIDTH,
  PLATFORM_DECK_WIDTH,
  TRAIN_ENVELOPE_HALF_WIDTH,
  auditCorridorStationClearances,
  buildCorridorCurve,
  buildSmoothedCurvePoints,
  computeCorridorJourneyTimeline,
  computeDelayMinutes,
  computeOpenMainlineSpansKm,
  computeStationETAs,
  computeStationTrackLayout,
  computeTerminusDeadEndGapsKm,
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

    // Corridor Journey Timeline includes all in-between passing stations in travel order
    const fullDown = computeCorridorJourneyTimeline(shatabdi, dataset.stations, 160, 0, parseTimeToMinutes('18:20'));
    expect(fullDown).toHaveLength(15);
    expect(fullDown[0]!.stationCode).toBe('SBC');
    expect(fullDown[0]!.isIntermediate).toBe(false);
    expect(fullDown[0]!.status).toBe('PASSED');
    expect(getTimelineDotVariant(fullDown[0]!)).toBe('MAIN_PASSED');

    // Intermediate stations before 160 km (KJM, WFD, BWT, KPN, JTJ) are PASSED -> small green dots
    const passedJtj = fullDown.find((e) => e.stationCode === 'JTJ')!;
    expect(passedJtj.isIntermediate).toBe(true);
    expect(passedJtj.status).toBe('PASSED');
    expect(getTimelineDotVariant(passedJtj)).toBe('INTERMEDIATE_PASSED_GREEN');

    // Intermediate station after 160 km (VN at 164 km, WJR at 256 km) are UPCOMING -> subtle unfilled dots
    const upcomingVn = fullDown.find((e) => e.stationCode === 'VN')!;
    expect(upcomingVn.isIntermediate).toBe(true);
    expect(upcomingVn.status).toBe('UPCOMING');
    expect(getTimelineDotVariant(upcomingVn)).toBe('INTERMEDIATE_UPCOMING_UNFILLED');
    expect(upcomingVn.estimatedArr).not.toBeNull();

    // Main halt KPD (232 km) remains clearly non-intermediate
    const mainKpd = fullDown.find((e) => e.stationCode === 'KPD')!;
    expect(mainKpd.isIntermediate).toBe(false);
    expect(mainKpd.platform).toBe(3);

    // UP direction (MAS -> SBC) orders all 15 stations in descending km (362 -> 0) with intermediate passed states
    const upShatabdi = dataset.trains.find((t) => t.trainNumber === '12007')!;
    const fullUp = computeCorridorJourneyTimeline(upShatabdi, dataset.stations, 250, 0, parseTimeToMinutes('07:25'));
    expect(fullUp.map((e) => e.stationCode)).toEqual(
      dataset.stations.map((s) => s.code).reverse()
    );
    const upPassedAjj = fullUp.find((e) => e.stationCode === 'AJJ')!;
    expect(upPassedAjj.isIntermediate).toBe(true);
    expect(upPassedAjj.status).toBe('PASSED');
    expect(getTimelineDotVariant(upPassedAjj)).toBe('INTERMEDIATE_PASSED_GREEN');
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

  it('guarantees track, train-envelope, canopy, and neighbor throat clearance across every station in SBC-MAS, MAS-CBE, and dense pairs', () => {
    const masCbe = masCbeRaw as CorridorDataset;
    const sbcMasAudits = auditCorridorStationClearances(
      dataset.stations,
      dataset.corridor.totalDistanceKm
    );
    const masCbeAudits = auditCorridorStationClearances(
      masCbe.stations,
      masCbe.corridor.totalDistanceKm
    );

    for (const audit of [...sbcMasAudits, ...masCbeAudits]) {
      expect(audit.passed, `${audit.stationCode} failed clearance audit`).toBe(true);
      expect(audit.overlapsNeighbor, `${audit.stationCode} overlaps neighbor`).toBe(false);
      expect(audit.hasValidThroat, `${audit.stationCode} invalid throat`).toBe(true);
      expect(audit.minTrackToDeckEdgeClearance).toBeGreaterThanOrEqual(0.22);
      expect(audit.minTrainEnvelopeClearance).toBeGreaterThan(0.1);
    }

    // Verify canopies stay narrower than platform decks so tracks stay strictly unobstructed laterally
    expect(PLATFORM_CANOPY_WIDTH).toBeLessThan(PLATFORM_DECK_WIDTH);
    expect(TRAIN_ENVELOPE_HALF_WIDTH).toBeLessThan(0.12);

    // Dense 5 km terminal-to-neighbor pair still reserves clean turnout throat with zero overlap
    const denseStations = [
      { code: 'TERM', name: 'Terminus', distanceKm: 0, isJunction: false, platforms: 12 },
      { code: 'SUB1', name: 'Suburban', distanceKm: 5, isJunction: false, platforms: 4 },
      { code: 'SUB2', name: 'Outer', distanceKm: 12, isJunction: false, platforms: 3 },
    ];
    const denseAudits = auditCorridorStationClearances(denseStations, 100);
    for (const audit of denseAudits) {
      expect(audit.passed).toBe(true);
      expect(audit.overlapsNeighbor).toBe(false);
      expect(audit.hasValidThroat).toBe(true);
    }
  });

  it('treats mid-corridor flagged MAS as a dead-end reversing terminus with single Basin Bridge throat while leaving unflagged through-stations unchanged', () => {
    const stations: Station[] = [
      { code: 'AJJ', name: 'Arakkonam Jn', distanceKm: 832.7, isJunction: true, platforms: 6 },
      {
        code: 'MAS',
        name: 'MGR Chennai Central',
        distanceKm: 901.7,
        isJunction: true,
        platforms: 12,
        isTerminus: true,
        terminusEnd: 'START',
      },
      { code: 'ENR', name: 'Ennore', distanceKm: 921.7, isJunction: false, platforms: 2 },
    ];
    const masLayout = computeStationTrackLayout(stations[1]!, 3258.7, stations);
    expect(masLayout.terminusEnd).toBe('START');
    expect(masLayout.entryStartKm).toBe(901.7);
    expect(masLayout.entryEndKm).toBe(901.7);
    expect(masLayout.exitStartKm).toBeGreaterThan(905);
    expect(masLayout.exitEndKm).toBeGreaterThan(masLayout.exitStartKm);
    expect(masLayout.platformTracks).toHaveLength(12);

    const midAudits = auditCorridorStationClearances(stations, 3258.7);
    expect(midAudits.every((a) => a.passed && a.hasValidThroat && !a.overlapsNeighbor)).toBe(true);

    // Same coordinates without isTerminus/terminusEnd retain standard double-ended through-station throats
    const throughMas: Station[] = [
      stations[0]!,
      { code: 'MAS', name: 'MGR Chennai Central', distanceKm: 901.7, isJunction: true, platforms: 12 },
      stations[2]!,
    ];
    const throughLayout = computeStationTrackLayout(throughMas[1]!, 3258.7, throughMas);
    expect(throughLayout.terminusEnd).toBeUndefined();
    expect(throughLayout.entryEndKm).toBeGreaterThan(throughLayout.entryStartKm);
    expect(throughLayout.exitEndKm).toBeGreaterThan(throughLayout.exitStartKm);

    // Endpoint-only corridors emit no mid-corridor dead-end exclusion gaps
    const sbcMasLayouts = dataset.stations.map((s) =>
      computeStationTrackLayout(s, dataset.corridor.totalDistanceKm, dataset.stations)
    );
    expect(computeTerminusDeadEndGapsKm(sbcMasLayouts, dataset.corridor.totalDistanceKm)).toEqual([]);
    expect(computeOpenMainlineSpansKm(sbcMasLayouts, dataset.corridor.totalDistanceKm)).toEqual([
      { minKm: 0, maxKm: 362 },
    ]);

    // Mid-corridor START terminus (901.7 km) clips [863.7, 901.7] behind concourse
    const startLayouts = stations.map((s) => computeStationTrackLayout(s, 3258.7, stations));
    const startGaps = computeTerminusDeadEndGapsKm(startLayouts, 3258.7);
    expect(startGaps).toEqual([
      {
        stationCode: 'MAS',
        deadEndKm: 901.7,
        terminusEnd: 'START',
        minKm: 863.7,
        maxKm: 901.7,
      },
    ]);
    expect(computeOpenMainlineSpansKm(startLayouts, 3258.7)).toEqual([
      { minKm: 0, maxKm: 863.7 },
      { minKm: 901.7, maxKm: 3258.7 },
    ]);

    // Mid-corridor END terminus (12511 MAS at 2357 km) clips [2357, 2395] past buffer stops
    const endStations: Station[] = [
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
    const endLayouts = endStations.map((s) => computeStationTrackLayout(s, 3258.7, endStations));
    expect(computeTerminusDeadEndGapsKm(endLayouts, 3258.7)).toEqual([
      {
        stationCode: 'MAS',
        deadEndKm: 2357,
        terminusEnd: 'END',
        minKm: 2357,
        maxKm: 2395,
      },
    ]);
    expect(computeOpenMainlineSpansKm(endLayouts, 3258.7)).toEqual([
      { minKm: 0, maxKm: 2357 },
      { minKm: 2395, maxKm: 3258.7 },
    ]);
  });
});
