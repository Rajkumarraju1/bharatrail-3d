import { describe, expect, it } from 'vitest';
import hybMasRawDataset from '../../public/data/corridors/hyb-mas.json';
import askDvgUblRaw from '../../public/data/corridors/ask-dvg-ubl.json';
import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import type { CorridorDataset, Train } from '../types/railway';
import { computeCorridorJourneyTimeline } from './routeMath';
import {
  STATIC_SCHEDULE_PING_ANCHOR_ISO,
  computeRemainingStopKm,
  computeStopTripKm,
  computeTripKmProgress,
  getTrainOriginChainageKm,
  mergeCanvasTelemetryOverride,
  mergeLiveFeedResults,
  reconcileTimelineStopsWithDelay,
  resolveActiveTelemetryLastUpdated,
  resolveDelayAdjustedTrainProgress,
  resolveLiveFeedStatusForTrain,
  resolvePreferredFleetActiveTrain,
  resolveSearchFallbackDelayMins,
  resolveTimelineStatusBadge,
} from './tripMetrics';

const askDvgUbl = askDvgUblRaw as CorridorDataset;

describe('tripMetrics UI trip-odometer conversion', () => {
  it('converts UP train #156 56912 reverse corridor chainage near UBL (302.3 / 303) to forward trip odometer (0.7 / 303 km)', () => {
    const t56912 = askDvgUbl.trains.find((t) => t.trainNumber === '56912')!;
    expect(t56912.direction).toBe('UP');
    expect(t56912.stops[0]?.stationCode).toBe('UBL');
    expect(t56912.stops[0]?.distanceKm).toBe(303);

    const atOrigin = computeTripKmProgress(
      t56912,
      303,
      askDvgUbl.corridor.totalDistanceKm
    );
    expect(atOrigin.originKm).toBe(303);
    expect(atOrigin.destKm).toBe(0);
    expect(atOrigin.tripTotalKm).toBe(303);
    expect(atOrigin.tripElapsedKm).toBe(0);
    expect(atOrigin.progressPct).toBe(0);
    expect(atOrigin.rawChainageKm).toBe(303);

    const shortlyAfterUbl = computeTripKmProgress(
      t56912,
      302.3,
      askDvgUbl.corridor.totalDistanceKm
    );
    expect(shortlyAfterUbl.tripElapsedKm).toBeCloseTo(0.7, 3);
    expect(shortlyAfterUbl.progressPct).toBeCloseTo((0.7 / 303) * 100, 3);
    expect(shortlyAfterUbl.rawChainageKm).toBe(302.3);

    const midTrip = computeTripKmProgress(
      t56912,
      151.5,
      askDvgUbl.corridor.totalDistanceKm
    );
    expect(midTrip.tripElapsedKm).toBeCloseTo(151.5, 3);
    expect(midTrip.progressPct).toBeCloseTo(50, 3);

    const atTerminus = computeTripKmProgress(
      t56912,
      0,
      askDvgUbl.corridor.totalDistanceKm
    );
    expect(atTerminus.tripElapsedKm).toBe(303);
    expect(atTerminus.progressPct).toBe(100);
  });

  it('orders UP JourneyTimeline station km markers ascending from 0 km (origin) to 303 km (terminus) while preserving DOWN ascending markers', () => {
    const t56912 = askDvgUbl.trains.find((t) => t.trainNumber === '56912')!;
    const t56911 = askDvgUbl.trains.find((t) => t.trainNumber === '56911')!;

    const upOriginKm = getTrainOriginChainageKm(t56912, askDvgUbl.corridor.totalDistanceKm);
    const upTimeline = computeCorridorJourneyTimeline(t56912, askDvgUbl.stations, 302.3, 4, 41);
    const upTripKms = upTimeline.map((eta) => computeStopTripKm(eta.distanceKm, upOriginKm));

    expect(upTimeline[0]?.stationCode).toBe('UBL');
    expect(upTimeline[upTimeline.length - 1]?.stationCode).toBe('ASK');
    expect(upTripKms[0]).toBe(0);
    expect(upTripKms[upTripKms.length - 1]).toBe(303);
    for (let i = 1; i < upTripKms.length; i++) {
      expect(upTripKms[i]!).toBeGreaterThan(upTripKms[i - 1]!);
    }

    const downOriginKm = getTrainOriginChainageKm(t56911, askDvgUbl.corridor.totalDistanceKm);
    const downTimeline = computeCorridorJourneyTimeline(t56911, askDvgUbl.stations, 120, 4, 150);
    const downTripKms = downTimeline.map((eta) => computeStopTripKm(eta.distanceKm, downOriginKm));
    const downProgress = computeTripKmProgress(t56911, 120, askDvgUbl.corridor.totalDistanceKm);

    expect(downOriginKm).toBe(0);
    expect(downProgress.tripElapsedKm).toBe(120);
    expect(downProgress.tripTotalKm).toBe(303);
    expect(downProgress.progressPct).toBeCloseTo((120 / 303) * 100, 3);
    expect(downTripKms[0]).toBe(0);
    expect(downTripKms[downTripKms.length - 1]).toBe(303);
    for (let i = 1; i < downTripKms.length; i++) {
      expect(downTripKms[i]!).toBeGreaterThan(downTripKms[i - 1]!);
    }
  });

  it('computes remaining distance in km to next upcoming station for DOWN and UP trains', () => {
    const t56912 = askDvgUbl.trains.find((t) => t.trainNumber === '56912')!;
    const t56911 = askDvgUbl.trains.find((t) => t.trainNumber === '56911')!;

    // Simulate 12759 Charminar Express approaching GDR at 126.3 km when GDR is at 152.2 km
    const fakeCharminar = {
      stops: [
        { stationCode: 'TBM', arr: null, dep: '17:30', haltMins: 0, distanceKm: 0 },
        { stationCode: 'GDR', arr: '20:40', dep: '20:45', haltMins: 5, distanceKm: 152.2 },
      ],
    };
    expect(computeRemainingStopKm(fakeCharminar, 126.3, 'GDR')).toBeCloseTo(25.9, 1);

    // UP train moving from 303 km toward DVG / ASK
    const dvgStop = t56912.stops.find((s) => s.stationCode === 'DVG');
    if (dvgStop) {
      expect(computeRemainingStopKm(t56912, dvgStop.distanceKm + 14.4, 'DVG')).toBeCloseTo(14.4, 1);
    }
    expect(computeRemainingStopKm(t56911, 100, 'NONEXISTENT')).toBeNull();
  });

  it('propagates +19m live delay and live position on 12759 Charminar Express around 20:26 IST so NYP is not prematurely Passed and downstream Est shifts by +19m', () => {
    const hybMas = hybMasRawDataset as CorridorDataset;
    const train12759: Train = {
      trainNumber: '12759',
      name: 'Charminar Express',
      category: 'Mail/Express',
      direction: 'UP',
      stops: [
        { stationCode: 'TBM', arr: null, dep: '17:30', haltMins: 0, distanceKm: 715 },
        { stationCode: 'MS', arr: '18:00', dep: '18:05', haltMins: 5, distanceKm: 692 },
        { stationCode: 'MSB', arr: '18:18', dep: '18:20', haltMins: 2, distanceKm: 688 },
        { stationCode: 'SPE', arr: '19:19', dep: '19:20', haltMins: 1, distanceKm: 655 },
        { stationCode: 'NYP', arr: '19:44', dep: '19:45', haltMins: 1, distanceKm: 634 },
        { stationCode: 'GDR', arr: '20:40', dep: '20:45', haltMins: 5, distanceKm: 585 },
        { stationCode: 'NLR', arr: '21:10', dep: '21:11', haltMins: 1, distanceKm: 560 },
        { stationCode: 'HYB', arr: '08:00', dep: null, haltMins: 0, distanceKm: 0 },
      ],
    };

    const live19LateShortOfNyp: LiveTrainEnrichment = {
      trainNumber: '12759',
      stops: [],
      journeyDate: '2026-12-27',
      delayMinutes: 19,
      delayMins: 19,
      currentStationCode: 'SPE',
      nextStationCode: 'NYP',
      statusText: 'Running 19m late · 6 km short of NYP',
      fetchedAtIso: '2026-12-27T14:56:00.000Z',
      status: 'live',
      source: 'live',
    };

    // At 20:26 IST with live tracker reporting +19m and 6 km short of NYP:
    const progressAt2026 = resolveDelayAdjustedTrainProgress(
      train12759,
      20 * 60 + 26,
      0,
      hybMas.corridor.totalDistanceKm,
      live19LateShortOfNyp
    );
    expect(progressAt2026.hasLiveDelay).toBe(true);
    expect(progressAt2026.delayMins).toBe(19);
    expect(progressAt2026.status).toBe('RUNNING');
    expect(progressAt2026.nextStationCode).toBe('NYP');
    expect(computeRemainingStopKm(train12759, progressAt2026.currentKm, 'NYP')).toBeCloseTo(6, 1);

    const rawTimeline = computeCorridorJourneyTimeline(
      train12759,
      train12759.stops.map((s) => ({
        code: s.stationCode,
        name: s.stationCode,
        distanceKm: s.distanceKm,
        isJunction: false,
        platforms: 2,
      })),
      progressAt2026.currentKm,
      progressAt2026.delayMins,
      20 * 60 + 26
    );
    const reconciled = reconcileTimelineStopsWithDelay(
      rawTimeline,
      train12759,
      progressAt2026.currentKm,
      progressAt2026.delayMins,
      20 * 60 + 26,
      live19LateShortOfNyp
    );

    const nyp = reconciled.find((s) => s.stationCode === 'NYP')!;
    const gdr = reconciled.find((s) => s.stationCode === 'GDR')!;
    const nlr = reconciled.find((s) => s.stationCode === 'NLR')!;
    const spe = reconciled.find((s) => s.stationCode === 'SPE')!;

    expect(spe.status).toBe('PASSED');
    expect(nyp.status).toBe('UPCOMING');
    expect(nyp.estimatedArr).toBe('20:03'); // 19:44 + 19m
    expect(nyp.estimatedDep).toBe('20:04'); // 19:45 + 19m
    expect(gdr.status).toBe('UPCOMING');
    expect(gdr.estimatedArr).toBe('20:59'); // 20:40 + 19m
    expect(nlr.estimatedArr).toBe('21:29'); // 21:10 + 19m

    // Pure delay-clock case without live position clues (at 19:55 IST, +19m late):
    // Unshifted 19:55 > NYP 19:45, but delayed Est 20:04 > 19:55 so NYP must stay UPCOMING!
    const pureDelayProgress = resolveDelayAdjustedTrainProgress(
      train12759,
      19 * 60 + 55,
      19,
      hybMas.corridor.totalDistanceKm,
      null
    );
    expect(pureDelayProgress.nextStationCode).toBe('NYP');
    expect(pureDelayProgress.nextStationEtaMins).toBe(8); // 19:44 + 19m - 19:55 = 8m

    // Even if passed an unshifted currentKm past NYP, reconcileTimelineStopsWithDelay refuses to mark NYP PASSED when delayed Est (20:04) > 19:55
    const unshiftedRawAt1955 = computeCorridorJourneyTimeline(
      train12759,
      train12759.stops.map((s) => ({
        code: s.stationCode,
        name: s.stationCode,
        distanceKm: s.distanceKm,
        isJunction: false,
        platforms: 2,
      })),
      625, // past NYP (634 km in UP)
      19,
      19 * 60 + 55
    );
    const fixedAt1955 = reconcileTimelineStopsWithDelay(
      unshiftedRawAt1955,
      train12759,
      625,
      19,
      19 * 60 + 55,
      null
    );
    const fixedNyp = fixedAt1955.find((s) => s.stationCode === 'NYP')!;
    expect(fixedNyp.status).toBe('UPCOMING');
    expect(fixedNyp.estimatedArr).toBe('20:03');
    expect(fixedNyp.estimatedDep).toBe('20:04');
  });

  it('merges diverging activeTelemetry into canvasTelemetryByTrain and anchors Last ping cleanly across live, SCHEDULE_INTERPOLATED, deadZone, and fleet states', () => {
    const fleetSnapshotByTrain = {
      '12759': {
        trainNumber: '12759',
        currentKm: 240.0,
        speedKmph: 95,
        delayMins: 8,
        status: 'RUNNING' as const,
        signalSource: 'GPS' as const,
        lastUpdated: '2026-12-27T16:10:05.000Z',
      },
      '12727': {
        trainNumber: '12727',
        currentKm: 110.0,
        speedKmph: 88,
        delayMins: 0,
        status: 'RUNNING' as const,
        signalSource: 'GPS' as const,
        lastUpdated: '2026-12-27T16:10:05.000Z',
      },
    };

    // Unchanged telemetry keeps original reference cleanly
    const synced = mergeCanvasTelemetryOverride(
      fleetSnapshotByTrain,
      '12759',
      { trainNumber: '12759' },
      fleetSnapshotByTrain['12759']
    );
    expect(synced).toBe(fleetSnapshotByTrain);

    // Diverging real/live 12759 override replaces [fleetActiveTrain.trainNumber] so Follow Train / Cab POV match HUD km & delay
    const liveActiveTelemetry = {
      trainNumber: '12759',
      currentKm: 229.7,
      speedKmph: 72,
      delayMins: 19,
      status: 'RUNNING' as const,
      signalSource: 'GPS' as const,
      lastUpdated: '2026-12-27T16:08:00.000Z',
    };
    const mergedCanvas = mergeCanvasTelemetryOverride(
      fleetSnapshotByTrain,
      '12759',
      { trainNumber: '12759' },
      liveActiveTelemetry
    );
    expect(mergedCanvas).not.toBe(fleetSnapshotByTrain);
    expect(mergedCanvas['12759']?.currentKm).toBe(229.7);
    expect(mergedCanvas['12759']?.delayMins).toBe(19);
    expect(mergedCanvas['12727']).toBe(fleetSnapshotByTrain['12727']);

    // Last ping anchoring:
    // 1. Live fetch wins even when signalSource or fleet clocks exist
    expect(
      resolveActiveTelemetryLastUpdated({
        signalSource: 'GPS',
        deadZoneActive: false,
        liveFetchedAtIso: '2026-12-27T16:08:00.000Z',
        fleetLastUpdatedIso: '2026-12-27T16:10:05.000Z',
        fallbackAnchorIso: '2026-12-27T16:00:00.000Z',
      })
    ).toBe('2026-12-27T16:08:00.000Z');

    // 2. SCHEDULE_INTERPOLATED ignores ticking fleet clock and freezes to fallbackAnchorIso
    expect(
      resolveActiveTelemetryLastUpdated({
        signalSource: 'SCHEDULE_INTERPOLATED',
        deadZoneActive: false,
        liveFetchedAtIso: null,
        fleetLastUpdatedIso: '2026-12-27T16:10:05.000Z',
        fallbackAnchorIso: '2026-12-27T16:00:00.000Z',
      })
    ).toBe('2026-12-27T16:00:00.000Z');

    // 3. Dead Zone / missing anchors stay static and never return current wall-clock time
    expect(
      resolveActiveTelemetryLastUpdated({
        signalSource: 'SCHEDULE_INTERPOLATED',
        deadZoneActive: true,
      })
    ).toBe(STATIC_SCHEDULE_PING_ANCHOR_ISO);

    // 4. JourneyTimeline status badge reflects CORRIDOR FLEET simulation delay/source cleanly
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: false,
        liveStatus: null,
        delayMins: 8,
        signalSource: 'GPS',
      })
    ).toMatchObject({ kind: 'sim_delayed', label: 'Sim · +8m' });
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: false,
        liveStatus: null,
        delayMins: 0,
        signalSource: 'CELL_TOWER',
      })
    ).toMatchObject({ kind: 'sim_ontime', label: 'Sim · On Time' });
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: false,
        liveStatus: null,
        delayMins: 0,
        signalSource: 'SCHEDULE_INTERPOLATED',
      })
    ).toMatchObject({ kind: 'schedule_fallback', label: 'Schedule Est (no live delay)' });
  });

  it('bridges synced /api/rail-feed (LIVE CACHE) overrides into Search-mode activeTelemetry and JourneyTimeline instead of forcing fallbackDelay = 0', () => {
    const train12759: Train = {
      trainNumber: '12759',
      name: 'Charminar Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      stops: [
        { stationCode: 'TBM', arr: null, dep: '17:30', haltMins: 0, distanceKm: 0 },
        { stationCode: 'SPE', arr: '19:19', dep: '19:20', haltMins: 1, distanceKm: 85.2 },
        { stationCode: 'GDR', arr: '20:40', dep: '20:45', haltMins: 5, distanceKm: 139.2 },
        { stationCode: 'NLR', arr: '21:10', dep: '21:11', haltMins: 1, distanceKm: 178.2 },
        { stationCode: 'KVZ', arr: '21:48', dep: '21:49', haltMins: 1, distanceKm: 235.7 },
        { stationCode: 'HYB', arr: '08:00', dep: null, haltMins: 0, distanceKm: 717.2 },
      ],
    };

    const syncedCorridorFeed = {
      source: 'LIVE CACHE' as const,
      provider: 'RAILRADAR' as const,
      syncedAtIso: '2026-12-27T16:15:00.000Z',
      trainOverrides: {
        '12759': {
          trainNumber: '12759',
          delayMins: 29,
          currentStationCode: 'NLR',
          nextStationCode: 'KVZ',
          platform: '3',
          reportedAtIso: '2026-12-27T16:14:30.000Z',
        },
      },
    };

    // Search mode with un-synced SIMULATION feed keeps 0 fallback delay
    expect(
      resolveSearchFallbackDelayMins({
        isRealTrainActive: true,
        fleetBaseDelayMins: 8,
        liveFeedSource: 'SIMULATION',
      })
    ).toBe(0);

    // Search mode with LIVE CACHE preserves synced delay instead of wiping to 0
    expect(
      resolveSearchFallbackDelayMins({
        isRealTrainActive: true,
        fleetBaseDelayMins: 29,
        liveFeedSource: 'LIVE CACHE',
      })
    ).toBe(29);

    const bridgedLive = resolveLiveFeedStatusForTrain({
      trainNumber: '12759',
      directLiveStatus: null,
      liveFeedStatus: syncedCorridorFeed,
      fleetTrainDelayMins: 29,
    });
    expect(bridgedLive).not.toBeNull();
    expect(bridgedLive?.source).toBe('live');
    expect(bridgedLive?.delayMinutes).toBe(29);
    expect(bridgedLive?.currentStationCode).toBe('NLR');
    expect(bridgedLive?.nextStationCode).toBe('KVZ');
    expect(bridgedLive?.fetchedAtIso).toBe('2026-12-27T16:14:30.000Z');

    // Progress at 21:49 IST (+29m delayed, nextStationCode: KVZ): KVZ Est becomes 22:17, status remains UPCOMING
    const progress = resolveDelayAdjustedTrainProgress(
      train12759,
      21 * 60 + 49,
      29,
      717.2,
      bridgedLive
    );
    expect(progress.hasLiveDelay).toBe(true);
    expect(progress.delayMins).toBe(29);
    expect(progress.nextStationCode).toBe('KVZ');

    const rawTimeline = computeCorridorJourneyTimeline(
      train12759,
      train12759.stops.map((s) => ({
        code: s.stationCode,
        name: s.stationCode,
        distanceKm: s.distanceKm,
        isJunction: false,
        platforms: 4,
      })),
      progress.currentKm,
      progress.delayMins,
      21 * 60 + 49
    );
    const reconciled = reconcileTimelineStopsWithDelay(
      rawTimeline,
      train12759,
      progress.currentKm,
      progress.delayMins,
      21 * 60 + 49,
      bridgedLive
    );
    const kvz = reconciled.find((s) => s.stationCode === 'KVZ')!;
    expect(kvz.status).toBe('UPCOMING');
    expect(kvz.estimatedArr).toBe('22:17');
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: true,
        liveStatus: bridgedLive,
        delayMins: progress.delayMins,
        signalSource: 'GPS',
      })
    ).toMatchObject({ kind: 'live', label: 'At NLR · Delayed 29m · PF 3' });

    // Corridor 404 fallback preserves existing per-train LIVE CACHE override instead of wiping back to SIMULATION
    const cachedTrainFeed = {
      source: 'LIVE CACHE' as const,
      provider: 'RAILRADAR' as const,
      syncedAtIso: '2026-12-27T17:38:19.000Z',
      cacheExpiresAtMs: null,
      fromCache: false,
      trainOverrides: {
        '12759': {
          trainNumber: '12759',
          delayMins: 33,
          currentKm: 311.8,
          currentStationCode: 'SDM',
          nextStationCode: 'OGL',
          reportedAtIso: '2026-12-27T23:08:19+05:30',
        },
      },
    };
    const failedCorridorFeed = {
      source: 'SIMULATION' as const,
      provider: null,
      syncedAtIso: null,
      cacheExpiresAtMs: null,
      fromCache: false,
      reason: 'HTTP_ERROR' as const,
      httpStatus: 404,
      trainOverrides: {},
    };
    const preserved = mergeLiveFeedResults(cachedTrainFeed, failedCorridorFeed);
    expect(preserved.source).toBe('LIVE CACHE');
    expect(preserved.trainOverrides['12759']?.delayMins).toBe(33);
    expect(preserved.trainOverrides['12759']?.nextStationCode).toBe('OGL');
  });

  it('prefers RailRadar per-stop actual/scheduled times for past halts instead of back-applying downstream delay to origin/passed stops', () => {
    const train12512: Train = {
      trainNumber: '12512',
      name: 'Gorakhpur Rapti Sagar SF Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      stops: [
        { stationCode: 'TVCN', arr: null, dep: '06:35', haltMins: 0, distanceKm: 0 },
        { stationCode: 'QLN', arr: '07:32', dep: '07:35', haltMins: 3, distanceKm: 57.7 },
        { stationCode: 'ERS', arr: '10:30', dep: '10:35', haltMins: 5, distanceKm: 199.1 },
        { stationCode: 'MAS', arr: '23:05', dep: '23:35', haltMins: 30, distanceKm: 901.6 },
        { stationCode: 'GDR', arr: '01:13', dep: '01:15', haltMins: 2, distanceKm: 1039.4 },
      ],
    };

    const liveFeed12512 = {
      source: 'LIVE CACHE' as const,
      provider: 'RAILRADAR' as const,
      syncedAtIso: '2026-12-27T17:52:00.000Z',
      trainOverrides: {
        '12512': {
          trainNumber: '12512',
          delayMins: 17,
          currentKm: 901.6,
          currentStationCode: 'MAS',
          nextStationCode: 'GDR',
          stops: [
            { stationCode: 'TVCN', scheduledDep: '06:35', actualDep: '06:35', delayMinutes: 0 },
            { stationCode: 'QLN', actualArr: '07:40', actualDep: '07:56', delayMinutes: 22 },
            { stationCode: 'ERS', actualArr: '10:19', delayMinutes: -11 },
            { stationCode: 'MAS', actualArr: '23:22', delayMinutes: 17 },
          ],
        },
      },
    };

    const bridged = resolveLiveFeedStatusForTrain({
      trainNumber: '12512',
      liveFeedStatus: liveFeed12512,
    });
    expect(bridged?.stops).toHaveLength(4);

    const rawTimeline = computeCorridorJourneyTimeline(
      train12512,
      train12512.stops.map((s) => ({
        code: s.stationCode,
        name: s.stationCode,
        distanceKm: s.distanceKm,
        isJunction: false,
        platforms: 4,
      })),
      901.6,
      17,
      23 * 60 + 25
    );
    const reconciled = reconcileTimelineStopsWithDelay(
      rawTimeline,
      train12512,
      901.6,
      17,
      23 * 60 + 25,
      bridged
    );

    expect(reconciled.find((s) => s.stationCode === 'TVCN')?.estimatedDep).toBe('06:35');
    expect(reconciled.find((s) => s.stationCode === 'QLN')?.estimatedArr).toBe('07:40');
    expect(reconciled.find((s) => s.stationCode === 'ERS')?.estimatedArr).toBe('10:19');
    expect(reconciled.find((s) => s.stationCode === 'MAS')?.estimatedArr).toBe('23:22');
    // Downstream GDR has no actualArr yet, so +17m current delay propagates cleanly (01:13 -> 01:30)
    expect(reconciled.find((s) => s.stationCode === 'GDR')?.estimatedArr).toBe('01:30');
    expect(reconciled.find((s) => s.stationCode === 'GDR')?.status).toBe('UPCOMING');
  });

  it('promotes stitched overlay train (12512) over proxy fallback (20633) and keys canvas telemetry onto 12512', () => {
    const stitchedTrains: Train[] = [
      {
        trainNumber: '12512',
        name: 'Gorakhpur Rapti Sagar SF Express',
        category: 'Mail/Express',
        direction: 'DOWN',
        stops: [
          { stationCode: 'TVCN', arr: null, dep: '06:35', haltMins: 0, distanceKm: 0 },
          { stationCode: 'MAS', arr: '23:05', dep: '23:35', haltMins: 30, distanceKm: 901.6 },
        ],
      },
      {
        trainNumber: '20633',
        name: 'Thiruvananthapuram–Chennai Vande Bharat',
        category: 'Vande Bharat',
        direction: 'DOWN',
        stops: [
          { stationCode: 'TVC', arr: null, dep: '05:30', haltMins: 0, distanceKm: 0 },
          { stationCode: 'MAS', arr: '17:45', dep: null, haltMins: 0, distanceKm: 929 },
        ],
      },
    ];

    // Before stitched 12512 loads (un-stitched tvc-mas.json contains only 20633), keep proxy 20633
    const beforeStitch = resolvePreferredFleetActiveTrain(
      [stitchedTrains[1]!],
      '20633',
      '12512'
    );
    expect(beforeStitch?.trainNumber).toBe('20633');

    // Once stitched sceneDataset includes 12512, immediately promote 12512 despite stale selectedTrainNumber='20633'
    const afterStitch = resolvePreferredFleetActiveTrain(
      stitchedTrains,
      '20633',
      '12512'
    );
    expect(afterStitch?.trainNumber).toBe('12512');

    // Unrelated Search overlay keeps selectedTrainNumber untouched when not present in sceneTrains
    expect(resolvePreferredFleetActiveTrain(stitchedTrains, '20633', '16346')?.trainNumber).toBe('20633');
    expect(resolvePreferredFleetActiveTrain(stitchedTrains, '20633', null)?.trainNumber).toBe('20633');

    // mergeCanvasTelemetryOverride keys onto promoted '12512' without mutating 20633's schedule
    const merged = mergeCanvasTelemetryOverride(
      {
        '12512': {
          trainNumber: '12512',
          currentKm: 900,
          speedKmph: 80,
          delayMins: 0,
          status: 'RUNNING',
          signalSource: 'GPS',
          lastUpdated: '2026-12-27T17:50:00.000Z',
        },
        '20633': {
          trainNumber: '20633',
          currentKm: 410,
          speedKmph: 110,
          delayMins: 0,
          status: 'RUNNING',
          signalSource: 'GPS',
          lastUpdated: '2026-12-27T17:50:00.000Z',
        },
      },
      afterStitch?.trainNumber,
      stitchedTrains[0],
      {
        trainNumber: '12512',
        currentKm: 945.2,
        speedKmph: 0,
        delayMins: 17,
        status: 'HALTED',
        signalSource: 'GPS',
        lastUpdated: '2026-12-27T17:52:00.000Z',
      }
    );
    expect(merged['12512']?.currentKm).toBe(945.2);
    expect(merged['12512']?.delayMins).toBe(17);
    expect(merged['20633']?.currentKm).toBe(410);
    expect(merged['20633']?.delayMins).toBe(0);

    // Generalized promotion works identically for any curated/auto-stitched train (12511, 12515, 12625, 12760)
    const generalizedFleet: Train[] = [
      { ...stitchedTrains[0]!, trainNumber: '12515', name: 'TVC-GHY Express' },
      { ...stitchedTrains[0]!, trainNumber: '12625', name: 'Kerala Express' },
      stitchedTrains[1]!,
    ];
    expect(resolvePreferredFleetActiveTrain(generalizedFleet, '20633', '12515')?.trainNumber).toBe('12515');
    expect(resolvePreferredFleetActiveTrain(generalizedFleet, '20633', '12625')?.trainNumber).toBe('12625');
  });
});
