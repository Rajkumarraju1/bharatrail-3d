import { describe, expect, it } from 'vitest';
import hybMasRawDataset from '../../public/data/corridors/hyb-mas.json';
import askDvgUblRaw from '../../public/data/corridors/ask-dvg-ubl.json';
import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import { parseLiveFeedOverrides } from '../services/railProviderChain';
import { computeFleetTelemetry, createSimulationState } from './telemetrySim';
import type { CorridorDataset, Train } from '../types/railway';
import { computeCorridorJourneyTimeline } from './routeMath';
import {
  STATIC_SCHEDULE_PING_ANCHOR_ISO,
  computeRemainingStopKm,
  computeStopTripKm,
  computeTimelineDayDividers,
  computeTripKmProgress,
  evaluateTrainOperatingCalendar,
  filterLiveStatusForSelectedRunDay,
  formatJourneyDayDividerLabel,
  getRunStartDateIsoForOffset,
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
    ).toMatchObject({ kind: 'sim_delayed', label: 'Sim · Delayed by 8 min' });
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
    ).toMatchObject({ kind: 'live', label: 'At NLR · Delayed by 29 min · PF 3' });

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
    // Mid-corridor halted 12512 at MAS (actualArr without actualDep, nextStationCode: GDR) stays AT_STATION, not PASSED
    expect(reconciled.find((s) => s.stationCode === 'MAS')?.status).toBe('AT_STATION');
    // Downstream GDR has no actualArr yet, so +17m current delay propagates cleanly (01:13 -> 01:30)
    expect(reconciled.find((s) => s.stationCode === 'GDR')?.estimatedArr).toBe('01:30');
    expect(reconciled.find((s) => s.stationCode === 'GDR')?.status).toBe('UPCOMING');
  });

  it('keeps pre-departure origin (12623 at MAS 7:05 PM IST), mid-corridor halts, and completed terminus rakes AT_STATION instead of flipping to PASSED', () => {
    const train12623: Train = {
      trainNumber: '12623',
      name: 'Chennai Tiruvananthapuram SF Mail',
      category: 'Mail/Express',
      direction: 'DOWN',
      stops: [
        { stationCode: 'MAS', arr: null, dep: '19:45', haltMins: 0, distanceKm: 0, platform: 6 },
        { stationCode: 'AJJ', arr: '20:40', dep: '20:42', haltMins: 2, distanceKm: 69, platform: 3 },
        { stationCode: 'KPD', arr: '21:28', dep: '21:30', haltMins: 2, distanceKm: 130, platform: 5 },
        { stationCode: 'TVC', arr: '11:25', dep: null, haltMins: 0, distanceKm: 923, platform: 1 },
      ],
    };
    const stations12623 = train12623.stops.map((s) => ({
      code: s.stationCode,
      name: s.stationCode,
      distanceKm: s.distanceKm,
      isJunction: false,
      platforms: 6,
    }));
    const sim1905 = 19 * 60 + 5;

    // 1) Pre-departure 12623 at 7:05 PM IST with RailRadar liveCurCode='MAS', liveNextCode='KPD', PF 9
    //    (even when liveNextCode skips intermediate stop AJJ, progress must stay HALTED at MAS!)
    const live12623AtMas: LiveTrainEnrichment = {
      trainNumber: '12623',
      stops: [{ stationCode: 'MAS', scheduledDep: '19:45', platform: '9', delayMinutes: 0 }],
      journeyDate: '2027-01-01',
      delayMinutes: 0,
      delayMins: 0,
      currentStationCode: 'MAS',
      nextStationCode: 'KPD',
      platform: '9',
      statusText: 'MAS (at-station)',
      fetchedAtIso: '2027-01-01T13:35:00.000Z',
      status: 'live',
      source: 'live',
    };

    const progress12623 = resolveDelayAdjustedTrainProgress(
      train12623,
      sim1905,
      0,
      923,
      live12623AtMas
    );
    expect(progress12623.status).toBe('HALTED');
    expect(progress12623.currentKm).toBe(0);
    expect(progress12623.currentStationCode).toBe('MAS');
    expect(progress12623.currentPlatform).toBe(9);

    const raw12623 = computeCorridorJourneyTimeline(
      train12623,
      stations12623,
      progress12623.currentKm,
      progress12623.delayMins,
      sim1905
    );
    const reconciled12623 = reconcileTimelineStopsWithDelay(
      raw12623,
      train12623,
      progress12623.currentKm,
      progress12623.delayMins,
      sim1905,
      live12623AtMas,
      progress12623.status
    );
    expect(reconciled12623[0]?.stationCode).toBe('MAS');
    expect(reconciled12623[0]?.status).toBe('AT_STATION');
    expect(reconciled12623[1]?.status).toBe('UPCOMING');
    expect(reconciled12623[2]?.stationCode).toBe('KPD');
    expect(reconciled12623[2]?.status).toBe('UPCOMING');
    expect(reconciled12623[2]?.etaMinsFromNow).toBe(143);

    // 2) liveNextCode-only payload without liveCurCode must still never flip origin from AT_STATION to PASSED
    const liveNextOnly: LiveTrainEnrichment = {
      trainNumber: '12623',
      stops: [],
      journeyDate: '2027-01-01',
      delayMinutes: 0,
      delayMins: 0,
      nextStationCode: 'KPD',
      fetchedAtIso: '2027-01-01T13:35:00.000Z',
      status: 'live',
      source: 'live',
    };
    const progressNextOnly = resolveDelayAdjustedTrainProgress(
      train12623,
      sim1905,
      0,
      923,
      liveNextOnly
    );
    expect(progressNextOnly.status).toBe('HALTED');
    expect(progressNextOnly.currentKm).toBe(0);
    const reconciledNextOnly = reconcileTimelineStopsWithDelay(
      raw12623,
      train12623,
      0,
      0,
      sim1905,
      liveNextOnly,
      'HALTED'
    );
    expect(reconciledNextOnly[0]?.status).toBe('AT_STATION');
    expect(reconciledNextOnly[1]?.status).toBe('UPCOMING');
    expect(reconciledNextOnly[2]?.status).toBe('UPCOMING');

    // 3) Completed terminus rake (liveCurCode at final stop TVC, empty stops, no liveNextCode) stays AT_STATION
    const simAfterArr = 12 * 60;
    const liveCompletedAtTvc: LiveTrainEnrichment = {
      trainNumber: '12623',
      stops: [],
      journeyDate: '2027-01-02',
      delayMinutes: 0,
      delayMins: 0,
      currentStationCode: 'TVC',
      fetchedAtIso: '2027-01-02T06:30:00.000Z',
      status: 'live',
      source: 'live',
    };
    const rawCompleted = computeCorridorJourneyTimeline(
      train12623,
      stations12623,
      923,
      0,
      simAfterArr
    );
    const reconciledCompleted = reconcileTimelineStopsWithDelay(
      rawCompleted,
      train12623,
      923,
      0,
      simAfterArr,
      liveCompletedAtTvc,
      'HALTED'
    );
    expect(reconciledCompleted[0]?.status).toBe('PASSED');
    expect(reconciledCompleted[2]?.status).toBe('PASSED');
    expect(reconciledCompleted[3]?.stationCode).toBe('TVC');
    expect(reconciledCompleted[3]?.status).toBe('AT_STATION');
  });

  it('resolves unlisted intermediate live stops (12623 at ABU delayed 15m at 7:59 PM IST) as RUNNING between MAS and KPD instead of pinning at 0.0 km', () => {
    const train12623: Train = {
      trainNumber: '12623',
      name: 'Chennai Tiruvananthapuram SF Mail',
      category: 'Mail/Express',
      direction: 'DOWN',
      stops: [
        { stationCode: 'MAS', arr: null, dep: '19:45', haltMins: 0, distanceKm: 0, platform: 6 },
        { stationCode: 'KPD', arr: '21:28', dep: '21:30', haltMins: 2, distanceKm: 130, platform: 5 },
        { stationCode: 'TVC', arr: '11:25', dep: null, haltMins: 0, distanceKm: 923, platform: 1 },
      ],
    };
    const stations12623 = train12623.stops.map((s) => ({
      code: s.stationCode,
      name: s.stationCode,
      distanceKm: s.distanceKm,
      isJunction: false,
      platforms: 6,
    }));
    const stationIndexCoords = {
      MAS: { lat: 13.08476, lng: 80.27486 },
      ABU: { lat: 13.11431, lng: 80.15252 },
      KPD: { lat: 12.97273, lng: 79.13534 },
    };

    // 7:59 PM IST (19:59) with 15m delay -> 19:45 + 15m = 20:00 > 19:59,
    // yet live payload proves 12623 has departed MAS and is passing unlisted ABU (Ambattur).
    const sim1959 = 19 * 60 + 59;
    const liveAtAbu: LiveTrainEnrichment = {
      trainNumber: '12623',
      stops: [],
      journeyDate: '2027-01-01',
      delayMinutes: 15,
      delayMins: 15,
      currentStationCode: 'ABU',
      currentStationName: 'Ambattur',
      nextStationCode: 'KPD',
      statusText: 'ABU (at-station)',
      fetchedAtIso: '2027-01-01T14:29:00.000Z',
      status: 'live',
      source: 'live',
    };

    // 1) With stationIndex coordinates: projects ABU cleanly onto MAS (0) -> KPD (130) (~13.5 km)
    const progressWithGeo = resolveDelayAdjustedTrainProgress(
      train12623,
      sim1959,
      0,
      923,
      liveAtAbu,
      { stationIndex: stationIndexCoords }
    );
    expect(progressWithGeo.status).toBe('RUNNING');
    expect(progressWithGeo.currentKm).toBeGreaterThan(10);
    expect(progressWithGeo.currentKm).toBeLessThan(25);
    expect(progressWithGeo.currentStationCode).toBeNull();
    expect(progressWithGeo.nextStationCode).toBe('KPD');
    expect(progressWithGeo.delayMins).toBe(15);

    const rawTimeline = computeCorridorJourneyTimeline(
      train12623,
      stations12623,
      progressWithGeo.currentKm,
      progressWithGeo.delayMins,
      sim1959
    );
    const reconciled = reconcileTimelineStopsWithDelay(
      rawTimeline,
      train12623,
      progressWithGeo.currentKm,
      progressWithGeo.delayMins,
      sim1959,
      liveAtAbu,
      progressWithGeo.status
    );
    expect(reconciled[0]?.stationCode).toBe('MAS');
    expect(reconciled[0]?.status).toBe('PASSED');
    expect(reconciled[1]?.stationCode).toBe('KPD');
    expect(reconciled[1]?.status).toBe('UPCOMING');
    expect(reconciled[1]?.estimatedArr).toBe('21:43'); // 21:28 + 15m

    // 2) Without stationIndex coords or nextStationCode (minimal live payload): still advances cleanly past MAS
    const liveAtAbuMinimal: LiveTrainEnrichment = {
      ...liveAtAbu,
      nextStationCode: undefined,
    };
    const progressFallback = resolveDelayAdjustedTrainProgress(
      train12623,
      sim1959,
      0,
      923,
      liveAtAbuMinimal
    );
    expect(progressFallback.status).toBe('RUNNING');
    expect(progressFallback.currentKm).toBeGreaterThan(0);
    expect(progressFallback.currentKm).toBeLessThan(130);
    expect(progressFallback.nextStationCode).toBe('KPD');

    const rawFallback = computeCorridorJourneyTimeline(
      train12623,
      stations12623,
      progressFallback.currentKm,
      progressFallback.delayMins,
      sim1959
    );
    const reconciledFallback = reconcileTimelineStopsWithDelay(
      rawFallback,
      train12623,
      progressFallback.currentKm,
      progressFallback.delayMins,
      sim1959,
      liveAtAbuMinimal,
      progressFallback.status
    );
    expect(reconciledFallback[0]?.status).toBe('PASSED');
    expect(reconciledFallback[1]?.status).toBe('UPCOMING');

    // 3) With explicit live distanceFromOriginKm bridged from /api/rail-feed
    const bridgedAbu = resolveLiveFeedStatusForTrain({
      trainNumber: '12623',
      liveFeedStatus: {
        source: 'LIVE CACHE',
        provider: 'RAILRADAR',
        syncedAtIso: '2027-01-01T14:29:00.000Z',
        trainOverrides: {
          '12623': {
            trainNumber: '12623',
            delayMins: 15,
            currentKm: 16,
            currentStationCode: 'ABU',
            nextStationCode: 'KPD',
          },
        },
      },
    });
    expect(bridgedAbu?.distanceFromOriginKm).toBe(16);
    const progressFromDist = resolveDelayAdjustedTrainProgress(
      train12623,
      sim1959,
      0,
      923,
      bridgedAbu
    );
    expect(progressFromDist.status).toBe('RUNNING');
    expect(progressFromDist.currentKm).toBeCloseTo(16, 1);

    // 4) Delay badge wording uses "Delayed by {n} min" and keeps "On Time" unchanged when delay === 0
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: true,
        liveStatus: liveAtAbu,
        delayMins: 15,
        signalSource: 'GPS',
      })
    ).toMatchObject({ kind: 'live', label: 'At ABU · Delayed by 15 min' });
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: false,
        liveStatus: null,
        delayMins: 15,
        signalSource: 'SCHEDULE_INTERPOLATED',
      })
    ).toMatchObject({ kind: 'schedule_delayed', label: 'Schedule Est · Delayed by 15 min' });
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: false,
        liveStatus: null,
        delayMins: 0,
        signalSource: 'GPS',
      })
    ).toMatchObject({ kind: 'sim_ontime', label: 'Sim · On Time' });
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

  it('enforces TrainRunLifecycleState for weekly off-day trains (22856 on Fri 01 Jan 2027), multi-day Thursday runs on Friday, and future-date "Not started" live payloads', () => {
    // Friday, Jan 1, 2027 at 20:33 IST = 2027-01-01T15:03:00.000Z
    const friJan1At2033Ist = new Date('2027-01-01T15:03:00.000Z');
    const sim2033 = 20 * 60 + 33;

    // 1) 22856 Tirupati–Santragachi Weekly SF Express (runs Mondays only: runningDays: [1])
    const train22856: Train = {
      trainNumber: '22856',
      name: 'Tirupati-Santragachi Weekly SF Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      runningDays: [1],
      stops: [
        { stationCode: 'TPTY', arr: null, dep: '19:55', haltMins: 0, distanceKm: 0, platform: 1 },
        { stationCode: 'RU', arr: '20:10', dep: '20:12', haltMins: 2, distanceKm: 15, platform: 2 },
        { stationCode: 'GDR', arr: '21:58', dep: '22:00', haltMins: 2, distanceKm: 125, platform: 2 },
        { stationCode: 'SRC', arr: '22:10', dep: null, haltMins: 0, distanceKm: 1597, platform: 4 },
      ],
    };
    const stations22856 = train22856.stops.map((s) => ({
      code: s.stationCode,
      name: s.stationCode,
      distanceKm: s.distanceKm,
      isJunction: false,
      platforms: 4,
    }));

    const cal22856 = evaluateTrainOperatingCalendar(train22856, friJan1At2033Ist, sim2033, null);
    expect(cal22856.lifecycleState).toBe('NOT_RUNNING_TODAY');
    expect(cal22856.isOperatingToday).toBe(false);
    expect(cal22856.todayIstIso).toBe('2027-01-01');
    expect(cal22856.todayIstWeekday).toBe(5);
    expect(cal22856.nextRunDateIso).toBe('2027-01-04');
    expect(cal22856.nextRunLabel).toBe('Mon, 04 Jan');

    const prog22856 = resolveDelayAdjustedTrainProgress(
      train22856,
      sim2033,
      0,
      1597,
      null,
      { nowDate: friJan1At2033Ist }
    );
    expect(prog22856.lifecycleState).toBe('NOT_RUNNING_TODAY');
    expect(prog22856.status).toBe('HALTED');
    expect(prog22856.currentKm).toBe(0);
    expect(prog22856.speedKmph).toBe(0);
    expect(prog22856.currentStationCode).toBe('TPTY');
    expect(prog22856.nextStationEtaMins).toBeNull();
    expect(prog22856.nextRunLabel).toBe('Mon, 04 Jan');

    // Timeline has ZERO PASSED stops and NO bogus same-day ETAs when NOT_RUNNING_TODAY
    const raw22856 = computeCorridorJourneyTimeline(
      train22856,
      stations22856,
      prog22856.currentKm,
      prog22856.delayMins,
      sim2033
    );
    const reconciled22856 = reconcileTimelineStopsWithDelay(
      raw22856,
      train22856,
      prog22856.currentKm,
      prog22856.delayMins,
      sim2033,
      null,
      prog22856.status,
      prog22856.lifecycleState
    );
    expect(reconciled22856[0]?.status).toBe('AT_STATION');
    expect(reconciled22856.slice(1).every((s) => s.status === 'UPCOMING')).toBe(true);
    expect(reconciled22856.every((s) => s.status !== 'PASSED')).toBe(true);
    expect(reconciled22856.every((s) => s.etaMinsFromNow === null)).toBe(true);
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: false,
        liveStatus: null,
        delayMins: 0,
        signalSource: 'SCHEDULE_INTERPOLATED',
        lifecycleState: prog22856.lifecycleState,
        nextRunLabel: prog22856.nextRunLabel,
      })
    ).toMatchObject({ kind: 'not_running', label: 'Not running today · Next Mon, 04 Jan' });

    // Corridor fleet telemetry also pins non-operating corridor trains via runningDaysByTrain lookup
    const miniCorridor: CorridorDataset = {
      corridor: {
        id: 'TPTY-SRC-TEST',
        name: 'Tirupati-Santragachi Test',
        zones: ['SCR', 'SER'],
        totalDistanceKm: 1597,
        waypoints: [
          { lat: 13.62, lng: 79.42, worldX: 0, worldY: 0.1, worldZ: 0 },
          { lat: 22.58, lng: 88.28, worldX: 100, worldY: 0.1, worldZ: -100 },
        ],
      },
      stations: stations22856,
      trains: [{ ...train22856, runningDays: undefined }],
    };
    const simStateFri = createSimulationState(miniCorridor, friJan1At2033Ist);
    const fleetSnapFri = computeFleetTelemetry(
      miniCorridor,
      simStateFri,
      friJan1At2033Ist.toISOString(),
      { '22856': [1] }
    );
    expect(fleetSnapFri.telemetryByTrain['22856']?.status).toBe('HALTED');
    expect(fleetSnapFri.telemetryByTrain['22856']?.currentKm).toBe(0);
    expect(fleetSnapFri.telemetryByTrain['22856']?.speedKmph).toBe(0);
    expect(fleetSnapFri.lifecycleByTrain?.['22856']).toEqual({
      state: 'NOT_RUNNING_TODAY',
      nextRunLabel: 'Mon, 04 Jan',
    });

    // 2) Thursday-started multi-day weekly train (runningDays: [4], Thu 10:00 -> Fri 04:00 -> Fri 18:00 -> Sat 06:00) IS legitimately RUNNING on Friday 20:33 IST
    const thuMultiDayTrain: Train = {
      trainNumber: '22502',
      name: 'New Tinsukia-SMVB Weekly SF Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      runningDays: [4],
      stops: [
        { stationCode: 'NTSK', arr: null, dep: '10:00', haltMins: 0, distanceKm: 0, platform: 1 },
        { stationCode: 'NJP', arr: '04:00', dep: '04:15', haltMins: 15, distanceKm: 900, platform: 2 },
        { stationCode: 'HWH', arr: '18:00', dep: '18:15', haltMins: 15, distanceKm: 1500, platform: 5 },
        { stationCode: 'VSKP', arr: '06:00', dep: null, haltMins: 0, distanceKm: 2300, platform: 3 },
      ],
    };
    const calThuRun = evaluateTrainOperatingCalendar(thuMultiDayTrain, friJan1At2033Ist, sim2033, null);
    expect(calThuRun.isOperatingToday).toBe(true);
    expect(calThuRun.activeRunDaysAgo).toBe(1);
    expect(calThuRun.lifecycleState).toBe('RUNNING');
    const progThuRun = resolveDelayAdjustedTrainProgress(
      thuMultiDayTrain,
      sim2033,
      0,
      2300,
      null,
      { nowDate: friJan1At2033Ist }
    );
    expect(progThuRun.lifecycleState).toBe('RUNNING');
    expect(progThuRun.status).toBe('RUNNING');
    expect(progThuRun.currentKm).toBeGreaterThan(0);

    // 3) Future-date "Not started from Tirupati" RailRadar payload (startDate: 2027-01-04, no currentStationCode)
    //    must pin train to NOT_RUNNING_TODAY even when train.runningDays is omitted.
    const parsedOverrides = parseLiveFeedOverrides({
      success: true,
      data: {
        trainNumber: '22856',
        startDate: '2027-01-04',
        status: 'not-started',
        statusText: 'Not started from Tirupati',
        delayMinutes: 0,
      },
    });
    expect(parsedOverrides?.['22856']?.startDateIso).toBe('2027-01-04');
    expect(parsedOverrides?.['22856']?.notStarted).toBe(true);
    expect(parsedOverrides?.['22856']?.status).toBe('HALTED');

    const bridgedFuture22856 = resolveLiveFeedStatusForTrain({
      trainNumber: '22856',
      liveFeedStatus: {
        source: 'LIVE CACHE',
        provider: 'RAILRADAR',
        syncedAtIso: friJan1At2033Ist.toISOString(),
        trainOverrides: parsedOverrides ?? {},
      },
    });
    expect(bridgedFuture22856?.runStartDateIso).toBe('2027-01-04');
    expect(bridgedFuture22856?.notStarted).toBe(true);

    const progFromFutureLive = resolveDelayAdjustedTrainProgress(
      { ...train22856, runningDays: undefined },
      sim2033,
      0,
      1597,
      bridgedFuture22856,
      { nowDate: friJan1At2033Ist }
    );
    expect(progFromFutureLive.lifecycleState).toBe('NOT_RUNNING_TODAY');
    expect(progFromFutureLive.status).toBe('HALTED');
    expect(progFromFutureLive.currentKm).toBe(0);
    expect(progFromFutureLive.nextRunLabel).toBe('Mon, 04 Jan');

    // 4) Same-day "Not started" payload pins PRE_DEPARTURE at origin (0.0 km, HALTED) even if clock passed scheduled dep
    const sameDayNotStarted: LiveTrainEnrichment = {
      trainNumber: '22856',
      stops: [],
      journeyDate: '2027-01-01',
      runStartDateIso: '2027-01-01',
      notStarted: true,
      delayMinutes: 0,
      delayMins: 0,
      statusText: 'Not started from Tirupati',
      fetchedAtIso: friJan1At2033Ist.toISOString(),
      status: 'live',
      source: 'live',
    };
    const progSameDayNotStarted = resolveDelayAdjustedTrainProgress(
      { ...train22856, runningDays: undefined },
      sim2033,
      0,
      1597,
      sameDayNotStarted,
      { nowDate: friJan1At2033Ist }
    );
    expect(progSameDayNotStarted.lifecycleState).toBe('PRE_DEPARTURE');
    expect(progSameDayNotStarted.status).toBe('HALTED');
    expect(progSameDayNotStarted.currentKm).toBe(0);
  });

  it('marks 17238 (Mon-Fri 16:30->20:55) as COMPLETED on Fri 01 Jan 2027 at 21:20 IST even when live startDate rolled to 2027-01-04, while keeping 22856 NOT_RUNNING_TODAY', () => {
    const friJan1At2120Ist = new Date('2027-01-01T15:50:00.000Z'); // 21:20 IST on Friday, Jan 1, 2027
    const sim2120 = 21 * 60 + 20;

    const train17238: Train = {
      trainNumber: '17238',
      name: 'Bitragunta MEMU Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      runningDays: [1, 2, 3, 4, 5],
      stops: [
        { stationCode: 'MASS', arr: null, dep: '16:30', haltMins: 0, distanceKm: 0 },
        { stationCode: 'WCN', arr: '16:49', dep: '16:50', haltMins: 1, distanceKm: 13.6 },
        { stationCode: 'PON', arr: '17:13', dep: '17:15', haltMins: 2, distanceKm: 41 },
        { stationCode: 'GDR', arr: '19:08', dep: '19:10', haltMins: 2, distanceKm: 136 },
        { stationCode: 'BTTR', arr: '20:55', dep: null, haltMins: 0, distanceKm: 215 },
      ],
    };

    const rolledLive17238: LiveTrainEnrichment = {
      trainNumber: '17238',
      trainName: 'Bitragunta MEMU Express',
      stops: [],
      journeyDate: '2027-01-04',
      runStartDateIso: '2027-01-04',
      notStarted: true,
      delayMinutes: 0,
      delayMins: 0,
      currentStationCode: 'MASS',
      distanceFromOriginKm: 0,
      statusText: 'MASS (at-station)',
      fetchedAtIso: friJan1At2120Ist.toISOString(),
      status: 'live',
      source: 'live',
    };

    const cal17238 = evaluateTrainOperatingCalendar(
      train17238,
      friJan1At2120Ist,
      sim2120,
      rolledLive17238
    );
    expect(cal17238.lifecycleState).toBe('COMPLETED');
    expect(cal17238.isOperatingToday).toBe(true);
    expect(cal17238.nextRunDateIso).toBe('2027-01-04');
    expect(cal17238.nextRunLabel).toBe('Mon, 04 Jan');

    const prog17238 = resolveDelayAdjustedTrainProgress(
      train17238,
      sim2120,
      0,
      215,
      rolledLive17238,
      { nowDate: friJan1At2120Ist }
    );
    expect(prog17238.lifecycleState).toBe('COMPLETED');
    expect(prog17238.status).toBe('HALTED');
    expect(prog17238.currentKm).toBe(215);
    expect(prog17238.currentStationCode).toBe('BTTR');
    expect(prog17238.nextStationCode).toBeNull();
    expect(prog17238.nextRunLabel).toBe('Mon, 04 Jan');

    const badge17238 = resolveTimelineStatusBadge({
      liveMatchesTrain: true,
      liveStatus: rolledLive17238,
      delayMins: 0,
      lifecycleState: prog17238.lifecycleState,
      nextRunLabel: prog17238.nextRunLabel,
    });
    expect(badge17238.label).toBe('Completed today · Next Mon, 04 Jan');

    const timeline17238 = reconcileTimelineStopsWithDelay(
      computeCorridorJourneyTimeline(
        train17238,
        train17238.stops.map((s) => ({
          code: s.stationCode,
          name: s.stationCode,
          distanceKm: s.distanceKm,
          isJunction: false,
          platforms: 2,
        })),
        prog17238.currentKm,
        0,
        sim2120
      ),
      train17238,
      prog17238.currentKm,
      0,
      sim2120,
      rolledLive17238,
      prog17238.status,
      prog17238.lifecycleState
    );
    expect(timeline17238.slice(0, -1).every((s) => s.status === 'PASSED')).toBe(true);
    expect(timeline17238[timeline17238.length - 1]?.stationCode).toBe('BTTR');
    expect(timeline17238[timeline17238.length - 1]?.status).toBe('AT_STATION');

    // Meanwhile 22856 (Monday-only [1]) on the same Friday remains NOT_RUNNING_TODAY pinned at origin
    const train22856: Train = {
      trainNumber: '22856',
      name: 'Tirupati - Santragachi Weekly SF Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      runningDays: [1],
      stops: [
        { stationCode: 'TPTY', arr: null, dep: '18:10', haltMins: 0, distanceKm: 0 },
        { stationCode: 'GDR', arr: '19:43', dep: '19:45', haltMins: 2, distanceKm: 94 },
        { stationCode: 'SRC', arr: '20:15', dep: null, haltMins: 0, distanceKm: 1597 },
      ],
    };
    const rolledLive22856: LiveTrainEnrichment = {
      ...rolledLive17238,
      trainNumber: '22856',
      currentStationCode: 'TPTY',
      statusText: 'Not started from Tirupati',
    };
    const cal22856 = evaluateTrainOperatingCalendar(
      train22856,
      friJan1At2120Ist,
      sim2120,
      rolledLive22856
    );
    expect(cal22856.lifecycleState).toBe('NOT_RUNNING_TODAY');
    expect(cal22856.nextRunLabel).toBe('Mon, 04 Jan');
    const prog22856 = resolveDelayAdjustedTrainProgress(
      train22856,
      sim2120,
      0,
      1597,
      rolledLive22856,
      { nowDate: friJan1At2120Ist }
    );
    expect(prog22856.lifecycleState).toBe('NOT_RUNNING_TODAY');
    expect(prog22856.currentKm).toBe(0);
  });

  it('surfaces Legacy / Not in Live Feed status badge and preserves notFoundTrainNumbers across mergeLiveFeedResults for 17230', () => {
    const existingLiveFeed = {
      source: 'LIVE CACHE' as const,
      provider: 'RAILRADAR' as const,
      syncedAtIso: '2027-01-02T00:10:00+05:30',
      cacheExpiresAtMs: Date.now() + 60_000,
      fromCache: false,
      trainOverrides: {
        '12603': { trainNumber: '12603', delayMins: 14 },
      },
    };
    const missFeed17230 = {
      source: 'SIMULATION' as const,
      provider: null,
      syncedAtIso: null,
      cacheExpiresAtMs: null,
      fromCache: false,
      reason: 'HTTP_ERROR' as const,
      httpStatus: 404,
      notFoundInLiveFeed: true,
      notFoundTrainNumbers: ['17230'],
      trainOverrides: {},
    };

    const merged = mergeLiveFeedResults(existingLiveFeed, missFeed17230);
    expect(merged.trainOverrides['12603']?.delayMins).toBe(14);
    expect(merged.notFoundTrainNumbers).toContain('17230');

    const resolved17230 = resolveLiveFeedStatusForTrain({
      trainNumber: '17230',
      liveFeedStatus: merged,
    });
    expect(resolved17230).not.toBeNull();
    expect(resolved17230?.source).toBe('static');
    expect(resolved17230?.notFoundInLiveFeed).toBe(true);

    const badge = resolveTimelineStatusBadge({
      liveMatchesTrain: true,
      liveStatus: resolved17230,
      delayMins: 0,
      signalSource: 'SCHEDULE_INTERPOLATED',
    });
    expect(badge.kind).toBe('legacy_not_in_live');
    expect(badge.label).toBe('Legacy / Not in Live Feed');
    expect(badge.title).toContain('17230');
  });

  it('gates 14708 live rake at PNU (Day 2, runStartDate=2027-01-01) by Yesterday vs Today vs Tomorrow at 01:15 AM IST on Jan 02, 2027 and computes Day dividers', () => {
    // Saturday, Jan 02, 2027 at 01:15 AM IST = 2027-01-01T19:45:00.000Z
    const satJan2At0115Ist = new Date('2027-01-01T19:45:00.000Z');
    const sim0115 = 1 * 60 + 15; // 75 mins

    expect(getRunStartDateIsoForOffset(satJan2At0115Ist, -1)).toBe('2027-01-01');
    expect(getRunStartDateIsoForOffset(satJan2At0115Ist, 0)).toBe('2027-01-02');
    expect(getRunStartDateIsoForOffset(satJan2At0115Ist, 1)).toBe('2027-01-03');

    const train14708: Train = {
      trainNumber: '14708',
      name: 'Ranakpur Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      stops: [
        { stationCode: 'DDR', arr: null, dep: '12:35', haltMins: 0, distanceKm: 0, platform: 1 },
        { stationCode: 'BVI', arr: '13:02', dep: '13:05', haltMins: 3, distanceKm: 25, platform: 6 },
        { stationCode: 'ST', arr: '17:05', dep: '17:10', haltMins: 5, distanceKm: 252, platform: 2 },
        { stationCode: 'ADI', arr: '21:45', dep: '22:00', haltMins: 15, distanceKm: 480, platform: 3 },
        { stationCode: 'MSH', arr: '23:30', dep: '23:32', haltMins: 2, distanceKm: 548, platform: 1 },
        { stationCode: 'PNU', arr: '01:10', dep: '01:20', haltMins: 10, distanceKm: 613, platform: 2 },
        { stationCode: 'ABR', arr: '02:05', dep: '02:15', haltMins: 10, distanceKm: 665, platform: 1 },
        { stationCode: 'JU', arr: '06:45', dep: '07:00', haltMins: 15, distanceKm: 935, platform: 2 },
        { stationCode: 'HMH', arr: '11:30', dep: null, haltMins: 0, distanceKm: 1212, platform: 1 },
      ],
    };

    const stations14708 = train14708.stops.map((s) => ({
      code: s.stationCode,
      name: s.stationCode,
      distanceKm: s.distanceKm,
      isJunction: s.stationCode === 'ADI' || s.stationCode === 'PNU' || s.stationCode === 'JU',
      platforms: 4,
    }));

    const liveYesterdayRake: LiveTrainEnrichment = {
      trainNumber: '14708',
      trainName: 'Ranakpur Express',
      journeyDate: '2027-01-01',
      runStartDateIso: '2027-01-01',
      delayMinutes: 0,
      delayMins: 0,
      currentStationCode: 'PNU',
      currentStationName: 'Palanpur Jn',
      nextStationCode: 'ABR',
      distanceFromOriginKm: 613,
      platform: '2',
      statusText: 'PNU (at-station)',
      fetchedAtIso: satJan2At0115Ist.toISOString(),
      status: 'live',
      source: 'live',
      stops: [
        { stationCode: 'DDR', scheduledDep: '12:35', actualDep: '12:35', delayMinutes: 0, distanceKm: 0, dayOffset: 0 },
        { stationCode: 'MSH', scheduledArr: '23:30', scheduledDep: '23:32', actualArr: '23:30', actualDep: '23:32', delayMinutes: 0, distanceKm: 548, dayOffset: 0 },
        { stationCode: 'PNU', scheduledArr: '01:10', scheduledDep: '01:20', actualArr: '01:10', actualDep: null, delayMinutes: 0, platform: '2', distanceKm: 613, dayOffset: 1 },
      ],
    };

    // 1) Selected "Yesterday" (-1 -> 2027-01-01): matches active live rake at PNU (Day 2, Jan 02)
    const gatedYesterday = filterLiveStatusForSelectedRunDay({
      liveStatus: liveYesterdayRake,
      selectedRunDay: -1,
      istNowDate: satJan2At0115Ist,
    });
    expect(gatedYesterday).not.toBeNull();
    expect(gatedYesterday?.currentStationCode).toBe('PNU');

    const progYesterday = resolveDelayAdjustedTrainProgress(
      train14708,
      sim0115,
      0,
      1212,
      liveYesterdayRake,
      { nowDate: satJan2At0115Ist, selectedRunDay: -1 }
    );
    expect(progYesterday.lifecycleState).toBe('AT_STATION');
    expect(progYesterday.status).toBe('HALTED');
    expect(progYesterday.currentStationCode).toBe('PNU');
    expect(progYesterday.currentPlatform).toBe(2);
    expect(progYesterday.currentKm).toBe(613);
    expect(progYesterday.hasLiveDelay).toBe(true);
    expect(progYesterday.livePositionApplied).toBe(true);

    const badgeYesterday = resolveTimelineStatusBadge({
      liveMatchesTrain: true,
      liveStatus: gatedYesterday,
      delayMins: progYesterday.delayMins,
      signalSource: 'GPS',
      lifecycleState: progYesterday.lifecycleState,
      originCode: 'DDR',
      scheduledDep: '12:35',
      timeFormat: '12h',
    });
    expect(badgeYesterday.kind).toBe('live');
    expect(badgeYesterday.label).toBe('At PNU · On Time Live · PF 2');

    const rawYesterday = computeCorridorJourneyTimeline(
      train14708,
      stations14708,
      progYesterday.currentKm,
      progYesterday.delayMins,
      sim0115
    );
    const timelineYesterday = reconcileTimelineStopsWithDelay(
      rawYesterday,
      train14708,
      progYesterday.currentKm,
      progYesterday.delayMins,
      sim0115,
      gatedYesterday,
      progYesterday.status,
      progYesterday.lifecycleState,
      -1
    );
    expect(timelineYesterday.slice(0, 5).every((s) => s.status === 'PASSED')).toBe(true);
    expect(timelineYesterday[5]?.stationCode).toBe('PNU');
    expect(timelineYesterday[5]?.status).toBe('AT_STATION');
    expect(timelineYesterday[6]?.stationCode).toBe('ABR');
    expect(timelineYesterday[6]?.status).toBe('UPCOMING');
    expect(timelineYesterday[6]?.etaMinsFromNow).toBe(50);

    const dividersYesterday = computeTimelineDayDividers(timelineYesterday, '2027-01-01');
    expect(dividersYesterday.size).toBe(1);
    expect(dividersYesterday.get(5)).toEqual({
      dayNumber: 2,
      dayOffset: 1,
      dateIso: '2027-01-02',
      label: 'Day 2 · Jan 02, Sat',
    });

    // 2) Selected "Today" (0 -> 2027-01-02): strips Yesterday's PNU rake; stays scheduled PRE_DEPARTURE at DDR
    const gatedToday = filterLiveStatusForSelectedRunDay({
      liveStatus: liveYesterdayRake,
      selectedRunDay: 0,
      istNowDate: satJan2At0115Ist,
    });
    expect(gatedToday).toBeNull();

    const progToday = resolveDelayAdjustedTrainProgress(
      train14708,
      sim0115,
      25, // stale delay must NOT bleed when live rake belonged to Yesterday
      1212,
      liveYesterdayRake,
      { nowDate: satJan2At0115Ist, selectedRunDay: 0 }
    );
    expect(progToday.lifecycleState).toBe('PRE_DEPARTURE');
    expect(progToday.status).toBe('HALTED');
    expect(progToday.currentStationCode).toBe('DDR');
    expect(progToday.currentKm).toBe(0);
    expect(progToday.speedKmph).toBe(0);
    expect(progToday.delayMins).toBe(0);
    expect(progToday.hasLiveDelay).toBe(false);
    expect(progToday.livePositionApplied).toBe(false);

    const badgeToday = resolveTimelineStatusBadge({
      liveMatchesTrain: false,
      liveStatus: gatedToday,
      delayMins: progToday.delayMins,
      signalSource: 'SCHEDULE_INTERPOLATED',
      lifecycleState: progToday.lifecycleState,
      originCode: 'DDR',
      scheduledDep: '12:35',
      timeFormat: '12h',
    });
    expect(badgeToday.kind).toBe('pre_departure');
    expect(badgeToday.label).toBe('Yet to start · Departs DDR at 12:35 PM');

    const rawToday = computeCorridorJourneyTimeline(
      train14708,
      stations14708,
      progToday.currentKm,
      progToday.delayMins,
      sim0115
    );
    const timelineToday = reconcileTimelineStopsWithDelay(
      rawToday,
      train14708,
      progToday.currentKm,
      progToday.delayMins,
      sim0115,
      gatedToday,
      progToday.status,
      progToday.lifecycleState,
      0
    );
    expect(timelineToday[0]?.stationCode).toBe('DDR');
    expect(timelineToday[0]?.status).toBe('AT_STATION');
    expect(timelineToday.slice(1).every((s) => s.status === 'UPCOMING')).toBe(true);
    expect(timelineToday.some((s) => s.status === 'PASSED')).toBe(false);
    expect(timelineToday[5]?.stationCode).toBe('PNU');
    expect(timelineToday[5]?.status).toBe('UPCOMING');

    const dividersToday = computeTimelineDayDividers(timelineToday, '2027-01-02');
    expect(dividersToday.get(5)).toEqual({
      dayNumber: 2,
      dayOffset: 1,
      dateIso: '2027-01-03',
      label: 'Day 2 · Jan 03, Sun',
    });

    // 3) Selected "Tomorrow" (+1 -> 2027-01-03): also strips Yesterday's live rake and advances Day 2 divider to Jan 04, Mon
    expect(
      filterLiveStatusForSelectedRunDay({
        liveStatus: liveYesterdayRake,
        selectedRunDay: 1,
        istNowDate: satJan2At0115Ist,
      })
    ).toBeNull();
    const progTomorrow = resolveDelayAdjustedTrainProgress(
      train14708,
      sim0115,
      0,
      1212,
      liveYesterdayRake,
      { nowDate: satJan2At0115Ist, selectedRunDay: 1 }
    );
    expect(progTomorrow.lifecycleState).toBe('PRE_DEPARTURE');
    expect(progTomorrow.currentStationCode).toBe('DDR');
    expect(progTomorrow.currentKm).toBe(0);
    expect(computeTimelineDayDividers(timelineToday, '2027-01-03').get(5)?.label).toBe(
      'Day 2 · Jan 04, Mon'
    );
  });

  it('computes Day 2 & Day 3 dividers cleanly across multi-day routes and intermediate passing stops without false delay jumps', () => {
    expect(formatJourneyDayDividerLabel('2027-01-01', 1)).toBe('Day 2 · Jan 02, Sat');
    expect(formatJourneyDayDividerLabel('2027-01-01', 2)).toBe('Day 3 · Jan 03, Sun');
    expect(formatJourneyDayDividerLabel(null, 1)).toBe('Day 2');

    const multiDayTimeline = [
      { stationCode: 'TVCN', stationName: 'TVCN', distanceKm: 0, scheduledArr: null, scheduledDep: '06:35', estimatedArr: null, estimatedDep: '06:35', haltMins: 0, status: 'PASSED' as const, etaMinsFromNow: null },
      { stationCode: 'MAS', stationName: 'MAS', distanceKm: 901, scheduledArr: '23:05', scheduledDep: '23:35', estimatedArr: '23:25', estimatedDep: '23:55', haltMins: 30, status: 'PASSED' as const, etaMinsFromNow: null },
      // Delayed intermediate passing stop right before midnight (estimated 00:08 due to +20m delay, scheduled span is 23:35 -> 23:55)
      { stationCode: 'ENR', stationName: 'ENR', distanceKm: 916, scheduledArr: null, scheduledDep: null, estimatedArr: '00:08', estimatedDep: '00:08', haltMins: 0, isIntermediate: true, status: 'PASSED' as const, etaMinsFromNow: null },
      { stationCode: 'SPE', stationName: 'SPE', distanceKm: 984, scheduledArr: '23:55', scheduledDep: '23:57', estimatedArr: '00:15', estimatedDep: '00:17', haltMins: 2, status: 'PASSED' as const, etaMinsFromNow: null },
      { stationCode: 'GDR', stationName: 'GDR', distanceKm: 1038, scheduledArr: '01:38', scheduledDep: '01:40', estimatedArr: '01:58', estimatedDep: '02:00', haltMins: 2, status: 'AT_STATION' as const, etaMinsFromNow: 0 },
      { stationCode: 'NGP', stationName: 'NGP', distanceKm: 1995, scheduledArr: '16:40', scheduledDep: '16:45', estimatedArr: '17:00', estimatedDep: '17:05', haltMins: 5, status: 'UPCOMING' as const, etaMinsFromNow: 900 },
      { stationCode: 'VGLJ', stationName: 'VGLJ', distanceKm: 2670, scheduledArr: '04:08', scheduledDep: '04:16', estimatedArr: '04:28', estimatedDep: '04:36', haltMins: 8, status: 'UPCOMING' as const, etaMinsFromNow: 1588 },
      { stationCode: 'GKP', stationName: 'GKP', distanceKm: 3259, scheduledArr: '15:15', scheduledDep: null, estimatedArr: '15:35', estimatedDep: null, haltMins: 0, status: 'UPCOMING' as const, etaMinsFromNow: 2255 },
    ];

    const dividers = computeTimelineDayDividers(multiDayTimeline, '2027-01-01');
    // ENR & SPE stay on Day 1 despite delayed estimated times; Day 2 starts cleanly at GDR and Day 3 at VGLJ
    expect(dividers.has(2)).toBe(false);
    expect(dividers.has(3)).toBe(false);
    expect(dividers.get(4)).toEqual({
      dayNumber: 2,
      dayOffset: 1,
      dateIso: '2027-01-02',
      label: 'Day 2 · Jan 02, Sat',
    });
    expect(dividers.get(6)).toEqual({
      dayNumber: 3,
      dayOffset: 2,
      dateIso: '2027-01-03',
      label: 'Day 3 · Jan 03, Sun',
    });
  });

  it('advances 11063 (CSMT 22:52 -> MS 21:45+1) into active Day-2 run on Yesterday (-1) at Jan 02 afternoon IST instead of showing Yet to start', () => {
    // Saturday, Jan 02, 2027 at 15:53 IST = 2027-01-02T10:23:00.000Z
    const satJan2At1553Ist = new Date('2027-01-02T10:23:00.000Z');
    const sim1553 = 15 * 60 + 53; // 953 mins

    const train11063: Train = {
      trainNumber: '11063',
      name: 'Mumbai CSMT - Chennai Egmore Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      stops: [
        { stationCode: 'CSMT', arr: null, dep: '22:52', haltMins: 0, distanceKm: 0, platform: 1 },
        { stationCode: 'PUNE', arr: '02:35', dep: '02:40', haltMins: 5, distanceKm: 192, platform: 3 },
        { stationCode: 'SUR', arr: '06:35', dep: '06:40', haltMins: 5, distanceKm: 455, platform: 2 },
        { stationCode: 'GTL', arr: '12:40', dep: '12:45', haltMins: 5, distanceKm: 835, platform: 4 },
        { stationCode: 'HX', arr: '15:10', dep: '15:12', haltMins: 2, distanceKm: 980, platform: 2 },
        { stationCode: 'RU', arr: '17:55', dep: '18:00', haltMins: 5, distanceKm: 1143, platform: 3 },
        { stationCode: 'MS', arr: '21:45', dep: null, haltMins: 0, distanceKm: 1284, platform: 6 },
      ],
    };

    // Case A: Live feed reports Today's (2027-01-02) unstarted 22:52 run -> gated out for Yesterday (-1),
    // so Yesterday falls back cleanly to Day-2 elapsed schedule (~17h into run, past HX toward RU)
    const todayNotStartedLive: LiveTrainEnrichment = {
      trainNumber: '11063',
      trainName: 'Mumbai CSMT - Chennai Egmore Express',
      journeyDate: '2027-01-02',
      runStartDateIso: '2027-01-02',
      notStarted: true,
      delayMinutes: 0,
      delayMins: 0,
      currentStationCode: 'CSMT',
      statusText: 'Not started from CSMT',
      fetchedAtIso: satJan2At1553Ist.toISOString(),
      status: 'live',
      source: 'live',
      stops: [],
    };
    const progYesterdayFallback = resolveDelayAdjustedTrainProgress(
      train11063,
      sim1553,
      0,
      1284,
      todayNotStartedLive,
      { nowDate: satJan2At1553Ist, selectedRunDay: -1 }
    );
    expect(progYesterdayFallback.lifecycleState).not.toBe('PRE_DEPARTURE');
    expect(progYesterdayFallback.lifecycleState).toBe('RUNNING');
    expect(progYesterdayFallback.status).toBe('RUNNING');
    expect(progYesterdayFallback.currentKm).toBeGreaterThan(980);
    expect(progYesterdayFallback.currentKm).toBeLessThan(1143);
    const badgeYesterdayFallback = resolveTimelineStatusBadge({
      liveMatchesTrain: false,
      liveStatus: null,
      delayMins: 0,
      signalSource: 'SCHEDULE_INTERPOLATED',
      lifecycleState: progYesterdayFallback.lifecycleState,
      originCode: 'CSMT',
      scheduledDep: '22:52',
      timeFormat: '12h',
    });
    expect(badgeYesterdayFallback.kind).not.toBe('pre_departure');
    expect(badgeYesterdayFallback.label).not.toContain('Yet to start');

    // Case B: Live feed matches Yesterday (2027-01-01) with active Day-2 position near HX
    const yesterdayActiveLive: LiveTrainEnrichment = {
      ...todayNotStartedLive,
      journeyDate: '2027-01-01',
      runStartDateIso: '2027-01-01',
      notStarted: false,
      currentStationCode: 'HX',
      nextStationCode: 'RU',
      distanceFromOriginKm: 980,
      delayMinutes: 10,
      delayMins: 10,
      statusText: 'Crossed HX',
    };
    const progYesterdayLive = resolveDelayAdjustedTrainProgress(
      train11063,
      sim1553,
      0,
      1284,
      yesterdayActiveLive,
      { nowDate: satJan2At1553Ist, selectedRunDay: -1 }
    );
    expect(progYesterdayLive.lifecycleState).toBe('RUNNING');
    expect(progYesterdayLive.hasLiveDelay).toBe(true);
    expect(progYesterdayLive.currentKm).toBeGreaterThan(900);

    // Case C: Stale Yesterday (2027-01-01) payload erroneously carrying notStarted=true 17h past 22:52
    // must NOT freeze Yesterday's Day-2 run at PRE_DEPARTURE / "Yet to start"
    const yesterdayStaleNotStarted: LiveTrainEnrichment = {
      ...todayNotStartedLive,
      journeyDate: '2027-01-01',
      runStartDateIso: '2027-01-01',
      notStarted: true,
      statusText: 'Not started from CSMT',
    };
    const progYesterdayStaleGuard = resolveDelayAdjustedTrainProgress(
      train11063,
      sim1553,
      0,
      1284,
      yesterdayStaleNotStarted,
      { nowDate: satJan2At1553Ist, selectedRunDay: -1 }
    );
    expect(progYesterdayStaleGuard.lifecycleState).toBe('RUNNING');
    expect(progYesterdayStaleGuard.currentKm).toBeGreaterThan(980);

    // Case D: Selecting Today (0) at 15:53 IST (before 22:52 CSMT dep) stays PRE_DEPARTURE / "Yet to start"
    const progToday = resolveDelayAdjustedTrainProgress(
      train11063,
      sim1553,
      0,
      1284,
      todayNotStartedLive,
      { nowDate: satJan2At1553Ist, selectedRunDay: 0 }
    );
    expect(progToday.lifecycleState).toBe('PRE_DEPARTURE');
    expect(progToday.currentStationCode).toBe('CSMT');
    expect(progToday.currentKm).toBe(0);
    expect(
      resolveTimelineStatusBadge({
        liveMatchesTrain: true,
        liveStatus: todayNotStartedLive,
        delayMins: 0,
        lifecycleState: progToday.lifecycleState,
        originCode: 'CSMT',
        scheduledDep: '22:52',
        timeFormat: '12h',
      }).label
    ).toBe('Yet to start · Departs CSMT at 10:52 PM');
  });
});
