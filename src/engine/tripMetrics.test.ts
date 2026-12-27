import { describe, expect, it } from 'vitest';
import hybMasRawDataset from '../../public/data/corridors/hyb-mas.json';
import askDvgUblRaw from '../../public/data/corridors/ask-dvg-ubl.json';
import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import type { CorridorDataset, Train } from '../types/railway';
import { computeCorridorJourneyTimeline } from './routeMath';
import {
  computeRemainingStopKm,
  computeStopTripKm,
  computeTripKmProgress,
  getTrainOriginChainageKm,
  reconcileTimelineStopsWithDelay,
  resolveDelayAdjustedTrainProgress,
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
});
