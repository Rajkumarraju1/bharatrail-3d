import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import hybMasRawDataset from '../../public/data/corridors/hyb-mas.json';
import tbmSpeRawDataset from '../../public/data/corridors/tbm-spe.json';
import gdrOglRawDataset from '../../public/data/corridors/gdr-ogl.json';
import tvcMasRawDataset from '../../public/data/corridors/tvc-mas.json';
import tvcnQlnRawDataset from '../../public/data/corridors/tvcn-qln.json';
import kyjQlnTvcRaw from '../../public/data/corridors/kyj-qln-tvc.json';
import ersAllpKyjRaw from '../../public/data/corridors/ers-allp-kyj.json';
import tcrAwyErsRaw from '../../public/data/corridors/tcr-awy-ers.json';
import pgtSrrTcrRaw from '../../public/data/corridors/pgt-srr-tcr.json';
import wkiOtpPgtRaw from '../../public/data/corridors/wki-otp-pgt.json';
import masGdrRaw from '../../public/data/corridors/mas-gdr.json';
import oglBzaRaw from '../../public/data/corridors/ogl-bza.json';
import hybVskpRaw from '../../public/data/corridors/hyb-vskp.json';
import kzjKmtDkjRaw from '../../public/data/corridors/kzj-kmt-dkj.json';
import kzjRdmSkzrRaw from '../../public/data/corridors/kzj-rdm-skzr.json';
import ngpHybRaw from '../../public/data/corridors/ngp-hyb.json';
import wrCdBpqRaw from '../../public/data/corridors/wr-cd-bpq.json';
import bplBzuNgpRaw from '../../public/data/corridors/bpl-bzu-ngp.json';
import bplBinaVgljRaw from '../../public/data/corridors/bpl-bina-vglj.json';
import vgljOraiCnbRaw from '../../public/data/corridors/vglj-orai-cnb.json';
import cnbLkoBbkGdRaw from '../../public/data/corridors/cnb-lko-bbk-gd.json';
import lkoHjpRaw from '../../public/data/corridors/lko-hjp.json';
import hwhMasRaw from '../../public/data/corridors/hwh-mas.json';
import hwhGhyRaw from '../../public/data/corridors/hwh-ghy.json';
import ruTptyKpdRaw from '../../public/data/corridors/ru-tpty-kpd.json';
import gdrRuRaw from '../../public/data/corridors/gdr-ru.json';
import masNdlsRaw from '../../public/data/corridors/mas-ndls.json';
import { buildJourneyTimelineStations } from '../components/JourneyTimeline';
import {
  computeCorridorJourneyTimeline,
  auditCorridorStationClearances,
} from './routeMath';
import {
  searchAllCorridorTrains,
  searchCorridors,
} from '../data/corridors';
import {
  clearRealTimetableCache,
  loadRealTimetable,
  type RealTrain,
} from '../data/realTimetable';
import {
  applyTimetableOverride,
  applyTrainModelTimetableOverride,
  normalizeTrainNumber,
  resolveOverriddenStops,
  resolveStationDisplayName,
} from '../data/timetableOverrides';
import type { CorridorDataset } from '../types/railway';
import {
  computeFleetTelemetry,
  createSimulationState,
  setTrainRunDayOffset,
} from './telemetrySim';
import {
  alignTrainModelToStitchedCorridor,
  buildRealTrainCorridorModel,
  buildStitchedDatasetFromPlan,
  CITY_STATE_STATION_ALIASES,
  formatClockTime,
  formatDurationMinutes,
  formatJourneyDateDisplay,
  formatRunningDaysBadge,
  getLegDepartureStatus,
  inferMidCorridorTerminusEnds,
  parseIsoDateToWeekday,
  parseOriginDestinationQuery,
  planCorridorChainForStops,
  RAPTI_SAGAR_12512_REQUIRED_CORRIDOR_IDS,
  resolveCorridorJunctionHandoff,
  resolveCorridorStationFocus,
  resolveStationQueryCodes,
  resolveStitchPlanForTrain,
  resolveTrainRunMetadata,
  searchPanIndiaRoutes,
  searchRealTimetableRoutes,
  searchRealTrainsByQuery,
  searchTrainsBetweenStations,
  searchTrainsByQuery,
  STITCH_TRAIN_PROFILES,
  stitchFull12512CorridorDataset,
  stitchOrderedCorridorChain,
  stitchTbmSpeWithHybMasDataset,
  stitchTvcnQlnWithTvcMasDataset,
  TERMINUS_THROAT_HINTS,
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
    const baseState = createSimulationState(dataset, '2026-12-15T03:30:00.000Z'); // 09:00 IST
    const liveSnap = computeFleetTelemetry(dataset, baseState, '2026-12-15T03:30:00.000Z');
    // At 09:00 IST, 12610 (08:05 -> 14:20) is actively running mid-corridor
    const liveIntercity = liveSnap.telemetryByTrain['12610']!;
    expect(liveIntercity.currentKm).toBeGreaterThan(0);
    expect(liveIntercity.currentKm).toBeLessThan(362);

    const yestState = setTrainRunDayOffset(baseState, '12658', -1);
    const yestSnap = computeFleetTelemetry(dataset, yestState, '2026-12-15T03:30:00.000Z');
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

  it('resolves city/state aliases including Bangalore/Bengaluru, Goa, and prevents Goa -> Goalpara false positives', () => {
    expect(CITY_STATE_STATION_ALIASES.bangalore).toEqual(['SBC', 'YPR', 'SMVB', 'KJM', 'BNC']);
    expect(CITY_STATE_STATION_ALIASES.bengaluru).toEqual(['SBC', 'YPR', 'SMVB', 'KJM', 'BNC']);
    expect(CITY_STATE_STATION_ALIASES.goa).toEqual(['MAO', 'VSG', 'THVM', 'KRMI']);

    expect(resolveStationQueryCodes('Bangalore')).toEqual(['SBC', 'YPR', 'SMVB', 'KJM']);
    expect(resolveStationQueryCodes('Bengaluru')).toEqual(['SBC', 'YPR', 'SMVB', 'KJM']);
    expect(resolveStationQueryCodes('Yesvantpur')).toEqual(['YPR']);
    expect(resolveStationQueryCodes('Goa')).toEqual(['MAO', 'VSG', 'THVM', 'KRMI']);
    expect(resolveStationQueryCodes('Mumbai')).toContain('CSMT');
    expect(resolveStationQueryCodes('Delhi')).toContain('NDLS');
    expect(resolveStationQueryCodes('Delhi')).not.toContain('DLI');
    expect(resolveStationQueryCodes('Chennai')).toContain('MAS');
    expect(resolveStationQueryCodes('Hyderabad')).toContain('HYB');
    expect(resolveStationQueryCodes('Kolkata')).toContain('HWH');
    expect(resolveStationQueryCodes('Pune')).toEqual(['PUNE']);
    expect(resolveStationQueryCodes('Ahmedabad')).toEqual(['ADI']);
    expect(resolveStationQueryCodes('Jaipur')).toContain('JP');
    expect(resolveStationQueryCodes('Kochi')).toContain('ERS');
    expect(resolveStationQueryCodes('Trivandrum')).toEqual(['TVC']);
    expect(resolveStationQueryCodes('SBC — KSR Bengaluru City')).toEqual(['SBC']);

    // Word-boundary + alias guard: "Goa" must never match "Goalpara" on NJP-NBQ-GHY
    const goaCorridors = searchCorridors('Goa');
    expect(goaCorridors.some((c) => c.id === 'NJP-NBQ-GHY')).toBe(false);
    expect(goaCorridors.some((c) => c.id === 'GWL-BIX')).toBe(false);
    expect(goaCorridors.some((c) => c.id === 'UBL-VSG')).toBe(true);
    expect(goaCorridors.some((c) => c.id === 'KAWR-MAO-VSG')).toBe(true);

    const goaTrains = searchAllCorridorTrains('Goa');
    expect(goaTrains.some((t) => t.corridorId === 'NJP-NBQ-GHY')).toBe(false);
    expect(goaTrains.some((t) => t.trainNumber === '12779')).toBe(true);
    expect(goaTrains.some((t) => t.corridorId === 'UBL-VSG')).toBe(true);

    // "Bangalore" alias finds Bengaluru corridors and trains instead of returning empty
    expect(searchCorridors('Bangalore').some((c) => c.id === 'SBC-UBL')).toBe(true);
    expect(searchAllCorridorTrains('Bangalore').some((t) => t.corridorId === 'SBC-MAS')).toBe(true);
  });

  it('finds direct YPR-VSG routes for Bengaluru/Bangalore/Yesvantpur -> Goa and falls back to 1-transfer for SBC -> Goa', () => {
    // Direct journeys on #339 YPR-VSG take priority over 1-transfer fallbacks
    for (const origin of ['Bengaluru', 'Bangalore', 'Yesvantpur']) {
      const directRes = searchPanIndiaRoutes(origin, 'Goa');
      expect(directRes.directMatches.length).toBeGreaterThan(0);
      expect(directRes.directMatches[0]!.corridorId).toBe('YPR-VSG');
      expect(directRes.directMatches[0]!.fromCode).toBe('YPR');
      expect(['MAO', 'VSG']).toContain(directRes.directMatches[0]!.toCode);
      expect(directRes.directMatches[0]!.direction).toBe('DOWN');
      expect(directRes.transferMatches).toEqual([]);
    }

    // Reverse Goa -> Bengaluru / Yesvantpur also returns direct UP journeys on YPR-VSG
    const goaToBlr = searchPanIndiaRoutes('Goa', 'Bengaluru');
    expect(goaToBlr.directMatches.length).toBeGreaterThan(0);
    expect(goaToBlr.directMatches[0]!.corridorId).toBe('YPR-VSG');
    expect(goaToBlr.directMatches[0]!.direction).toBe('UP');

    // Specific station without direct Goa train (SBC -> Goa) falls back to 1-transfer via UBL
    const sbcToGoa = searchPanIndiaRoutes('SBC', 'Goa');
    expect(sbcToGoa.directMatches).toEqual([]);
    expect(sbcToGoa.transferMatches.length).toBeGreaterThan(0);

    const topTransfer = sbcToGoa.transferMatches[0]!;
    expect(topTransfer.transferCode).toBe('UBL');
    expect(topTransfer.leg1.corridorId).toBe('SBC-UBL');
    expect(topTransfer.leg1.fromCode).toBe('SBC');
    expect(topTransfer.leg1.toCode).toBe('UBL');
    expect(topTransfer.leg1.direction).toBe('DOWN');
    expect(topTransfer.leg2.corridorId).toBe('UBL-VSG');
    expect(topTransfer.leg2.fromCode).toBe('UBL');
    expect(['MAO', 'VSG']).toContain(topTransfer.leg2.toCode);
    expect(topTransfer.leg2.direction).toBe('DOWN');

    // Single-input "Bengaluru to Goa" parsing matches cleanly
    const parsedOd = parseOriginDestinationQuery('Bengaluru to Goa');
    expect(parsedOd).toEqual({ fromQuery: 'Bengaluru', toQuery: 'Goa' });

    // Direct pan-India lookups support both DOWN and UP across corridors
    const blrToChennai = searchPanIndiaRoutes('Bangalore', 'Chennai');
    expect(blrToChennai.directMatches.some((m) => m.corridorId === 'SBC-MAS' && m.direction === 'DOWN')).toBe(true);
    expect(blrToChennai.transferMatches).toEqual([]);

    const chennaiToBlr = searchPanIndiaRoutes('Chennai', 'Bengaluru');
    expect(chennaiToBlr.directMatches.some((m) => m.corridorId === 'SBC-MAS' && m.direction === 'UP')).toBe(true);

    const hydToPune = searchPanIndiaRoutes('Hyderabad', 'Pune');
    expect(hydToPune.directMatches.some((m) => m.corridorId === 'HYB-PUNE' && m.direction === 'DOWN')).toBe(true);

    const adiToJaipur = searchPanIndiaRoutes('Ahmedabad', 'Jaipur');
    expect(adiToJaipur.directMatches.length).toBeGreaterThan(0);
    expect(adiToJaipur.directMatches[0]!.direction).toBe('UP');

    const kochiToTvc = searchPanIndiaRoutes('Kochi', 'Trivandrum');
    expect(kochiToTvc.directMatches.some((m) => m.fromCode === 'ERS' && m.toCode === 'TVC')).toBe(true);

    // Remaining quick-route chips + graceful empty state
    const nelloreToChennai = searchPanIndiaRoutes('Nellore', 'Chennai');
    expect(nelloreToChennai.directMatches.length).toBeGreaterThan(0);
    expect(nelloreToChennai.directMatches[0]!.fromCode).toBe('NLR');

    const delhiToMumbai = searchPanIndiaRoutes('Delhi', 'Mumbai');
    expect(delhiToMumbai.directMatches.length).toBeGreaterThan(0);
    expect(delhiToMumbai.directMatches[0]!.corridorId).toBe('NDLS-CSMT');

    const unknownEmpty = searchPanIndiaRoutes('Atlantis', 'Goa');
    expect(unknownEmpty.fromCodes).toEqual([]);
    expect(unknownEmpty.directMatches).toEqual([]);
    expect(unknownEmpty.transferMatches).toEqual([]);
  });

  it('filters direct and 1-transfer routes by journeyDate and optional runningDays metadata', () => {
    expect(parseIsoDateToWeekday('2026-12-27')).toBe(0);
    expect(parseIsoDateToWeekday('2026-12-28')).toBe(1);
    expect(parseIsoDateToWeekday('2026-12-29')).toBe(2);
    expect(parseIsoDateToWeekday('invalid-date')).toBeNull();
    expect(formatJourneyDateDisplay('2026-12-27')).toBe('Sun, 27 Dec 2026');
    expect(formatRunningDaysBadge(undefined, 0)).toBe('Daily');
    expect(formatRunningDaysBadge([0, 3], 0)).toBe('Runs on Sun');

    // Omitting journeyDate keeps all YPR->Goa direct legs visible even with restricted schedules.
    const runningDaysByTrain: Record<string, readonly number[]> = {
      '26655': [0, 3], // Sun & Wed only
      '17313': [1, 4], // Mon & Thu only
      '12777': [0], // SBC -> UBL overnight (21:15 Sun -> 05:05 Mon)
      '20709': [1], // UBL -> VSG morning (06:15 Mon)
      '20661': [3], // Wed only
      '12079': [3], // Wed only
      '12039': [3], // Wed only
      '17311': [3], // Wed only
    };

    const allDatesResult = searchPanIndiaRoutes('YPR', 'Goa', { runningDaysByTrain });
    const allDatesNumbers = new Set(allDatesResult.directMatches.map((m) => m.trainNumber));
    expect(allDatesNumbers).toContain('26655');
    expect(allDatesNumbers).toContain('17313');
    expect(allDatesNumbers).toContain('17347');

    const sundayDirect = searchPanIndiaRoutes('YPR', 'Goa', {
      journeyDate: '2026-12-27',
      runningDaysByTrain,
    });
    const sundayNumbers = sundayDirect.directMatches.map((m) => m.trainNumber);
    expect(sundayNumbers).toContain('26655');
    expect(sundayNumbers).toContain('17347'); // omitted runningDays => Daily
    expect(sundayNumbers).not.toContain('17313');
    const vbMatch = sundayDirect.directMatches.find((m) => m.trainNumber === '26655');
    expect(formatRunningDaysBadge(vbMatch?.runningDays, parseIsoDateToWeekday('2026-12-27'))).toBe(
      'Runs on Sun',
    );
    const dailyMatch = sundayDirect.directMatches.find((m) => m.trainNumber === '17347');
    expect(
      formatRunningDaysBadge(dailyMatch?.runningDays, parseIsoDateToWeekday('2026-12-27')),
    ).toBe('Daily');

    const mondayDirect = searchPanIndiaRoutes('YPR', 'Goa', {
      journeyDate: '2026-12-28',
      runningDaysByTrain,
    });
    const mondayNumbers = mondayDirect.directMatches.map((m) => m.trainNumber);
    expect(mondayNumbers).not.toContain('26655');
    expect(mondayNumbers).toContain('17313');
    expect(mondayNumbers).toContain('17347');

    // 1-transfer overnight rollover: 12777 departs SBC Sun 21:15, arrives UBL Mon 05:05;
    // connects to 20709 departing UBL Mon 06:15 -> VSG.
    const sundayTransfer = searchPanIndiaRoutes('SBC', 'Goa', {
      journeyDate: '2026-12-27',
      runningDaysByTrain,
    });
    expect(
      sundayTransfer.transferMatches.some(
        (t) =>
          t.leg1.trainNumber === '12777' &&
          t.leg2.trainNumber === '20709' &&
          t.transferCode === 'UBL',
      ),
    ).toBe(true);

    // On Monday, 12777 does not run so the 12777 -> 20709 connection is excluded.
    const mondayTransfer = searchPanIndiaRoutes('SBC', 'Goa', {
      journeyDate: '2026-12-28',
      runningDaysByTrain,
    });
    expect(
      mondayTransfer.transferMatches.some(
        (t) => t.leg1.trainNumber === '12777' && t.leg2.trainNumber === '20709',
      ),
    ).toBe(false);
  });

  it('computes live IST departure status badges and sorts upcoming departures ahead on today', () => {
    // At 17:20 IST (1040 mins) — defaults to 12h formatting, supports 24h mode:
    expect(
      getLegDepartureStatus(
        {
          fromCode: 'NLR',
          departureTime: '18:10',
          departureMinutes: 18 * 60 + 10,
          durationMinutes: 160,
        },
        17 * 60 + 20,
      ),
    ).toEqual({
      kind: 'UPCOMING',
      hasDeparted: false,
      label: 'Departs NLR at 6:10 PM',
    });

    expect(
      getLegDepartureStatus(
        {
          fromCode: 'NLR',
          departureTime: '18:10',
          departureMinutes: 18 * 60 + 10,
          durationMinutes: 160,
        },
        17 * 60 + 20,
        '24h',
      ),
    ).toEqual({
      kind: 'UPCOMING',
      hasDeparted: false,
      label: 'Departs NLR at 18:10',
    });

    expect(
      getLegDepartureStatus(
        {
          fromCode: 'NLR',
          departureTime: '16:30',
          departureMinutes: 16 * 60 + 30,
          durationMinutes: 160,
        },
        17 * 60 + 20,
      ),
    ).toEqual({
      kind: 'EN_ROUTE',
      hasDeparted: true,
      label: 'Left NLR at 4:30 PM · En route',
    });

    expect(
      getLegDepartureStatus(
        {
          fromCode: 'NLR',
          departureTime: '09:00',
          departureMinutes: 9 * 60,
          durationMinutes: 150,
        },
        17 * 60 + 20,
      ),
    ).toEqual({
      kind: 'DEPARTED',
      hasDeparted: true,
      label: 'Left NLR at 9:00 AM',
    });

    // Overnight train (23:10 -> 01:50 next day): upcoming at 17:20, en route at 23:30.
    const overnightLeg = {
      fromCode: 'YPR',
      departureTime: '23:10',
      departureMinutes: 23 * 60 + 10,
      durationMinutes: 160,
    };
    expect(getLegDepartureStatus(overnightLeg, 17 * 60 + 20).kind).toBe('UPCOMING');
    expect(getLegDepartureStatus(overnightLeg, 23 * 60 + 30, '12h')).toEqual({
      kind: 'EN_ROUTE',
      hasDeparted: true,
      label: 'Left YPR at 11:10 PM · En route',
    });
    expect(getLegDepartureStatus(overnightLeg, 23 * 60 + 30, '24h')).toEqual({
      kind: 'EN_ROUTE',
      hasDeparted: true,
      label: 'Left YPR at 23:10 · En route',
    });

    // Sorting on today's date puts upcoming departures (simTime < depTime) before departed ones.
    // On YPR -> Goa (YPR-VSG), DOWN trains depart at 16:00 (26655), 23:10 (17313), 23:30 (17347).
    // At 17:20 IST (1040 mins), 17313 & 17347 are upcoming while 26655 left at 16:00.
    const todaySorted = searchPanIndiaRoutes('YPR', 'Goa', {
      journeyDate: '2026-12-27',
      todayIsoDate: '2026-12-27',
      currentTimeMinutes: 17 * 60 + 20,
    });
    const firstDepartedIdx = todaySorted.directMatches.findIndex(
      (m) => getLegDepartureStatus(m, 17 * 60 + 20).hasDeparted,
    );
    const lastUpcomingIdx = todaySorted.directMatches.reduce(
      (acc, m, idx) => (!getLegDepartureStatus(m, 17 * 60 + 20).hasDeparted ? idx : acc),
      -1,
    );
    expect(lastUpcomingIdx).toBeGreaterThanOrEqual(0);
    expect(firstDepartedIdx).toBeGreaterThan(lastUpcomingIdx);

    // Future date keeps chronological departure order (16:00 ahead of 23:10) unaffected by simTime.
    const tomorrowSorted = searchPanIndiaRoutes('YPR', 'Goa', {
      journeyDate: '2026-12-28',
      todayIsoDate: '2026-12-27',
      currentTimeMinutes: 17 * 60 + 20,
    });
    expect(tomorrowSorted.directMatches[0]!.trainNumber).toBe('26655');
  });

  it('searches mock real-timetable fixtures with aliases, weekday filtering, live status, and corridor mapping', async () => {
    const mockRealTrains: RealTrain[] = [
      {
        number: '12712',
        name: 'Pinakini SF Express',
        type: 'IC',
        stops: [
          ['MAS', null, '14:10', 0, 0],
          ['SPE', '15:18', '15:20', 84, 0],
          ['GDR', '16:13', '16:15', 137, 0],
          ['NLR', '16:43', '16:45', 175, 0],
          ['OGL', '18:10', '18:12', 291, 0],
          ['BZA', '20:45', null, 430, 0],
        ],
      },
      {
        number: '12077',
        name: 'MGR Chennai Central - Vijayawada Jan Shatabdi Express',
        type: 'JS',
        runningDays: [0, 1, 3, 4, 5, 6], // Except Tuesday (2)
        stops: [
          ['MAS', null, '07:40', 0, 0],
          ['GDR', '09:28', '09:30', 137, 0],
          ['NLR', '09:58', '10:00', 175, 0],
          ['OGL', '11:28', '11:30', 291, 0],
          ['BZA', '14:10', null, 430, 0],
        ],
      },
      {
        number: '17309',
        name: 'Yesvantpur - Vasco da Gama Express',
        type: 'EXP',
        runningDays: [0, 2, 4, 5],
        stops: [
          ['YPR', null, '14:30', 0, 0],
          ['TK', '15:22', '15:24', 65, 0],
          ['ASK', '16:45', '16:50', 161, 0],
          ['DVG', '18:45', '18:47', 320, 0],
          ['UBL', '21:15', '21:25', 463, 0],
          ['DWR', '21:50', '21:52', 483, 0],
          ['LD', '23:10', '23:12', 553, 0],
          ['MAO', '02:40', '02:45', 668, 1],
          ['VSG', '03:35', null, 695, 1],
        ],
      },
      {
        number: '17310',
        name: 'Vasco da Gama - Yesvantpur Express',
        type: 'EXP',
        stops: [
          ['VSG', null, '16:00', 0, 0],
          ['MAO', '16:28', '16:33', 27, 0],
          ['LD', '19:40', '19:42', 142, 0],
          ['UBL', '21:15', '21:25', 232, 0],
          ['YPR', '06:45', null, 695, 1],
        ],
      },
    ];

    // 1. Graceful fallback when realTrains.json is absent on disk
    clearRealTimetableCache();
    const loadedFallback = await loadRealTimetable();
    expect(loadedFallback.source).toBe('fallback');
    expect(loadedFallback.trains).toEqual([]);

    // 2. Alias resolution + weekday filtering: Chennai -> Nellore on Tuesday (2026-12-29) excludes 12077
    const tueChennaiNlr = searchRealTimetableRoutes(mockRealTrains, 'Chennai', 'Nellore', {
      journeyDate: '2026-12-29',
    });
    expect(tueChennaiNlr.source).toBe('REAL_TIMETABLE');
    expect(tueChennaiNlr.directMatches.map((m) => m.trainNumber)).toEqual(['12712']);

    // 3. On Sunday (2026-12-27) at 11:00 IST (660 mins):
    //    12077 (07:40 -> 09:58) has already departed ('Left MAS at 07:40')
    //    12712 (14:10 -> 16:43) is upcoming ('Departs MAS at 14:10') and sorts first!
    const sunChennaiNlr = searchRealTimetableRoutes(mockRealTrains, 'Chennai', 'Nellore', {
      journeyDate: '2026-12-27',
      todayIsoDate: '2026-12-27',
      currentTimeMinutes: 11 * 60,
    });
    expect(sunChennaiNlr.directMatches.map((m) => m.trainNumber)).toEqual(['12712', '12077']);

    const pinakini = sunChennaiNlr.directMatches[0]!;
    const janShatabdi = sunChennaiNlr.directMatches[1]!;
    expect(pinakini.category).toBe('Intercity');
    expect(janShatabdi.category).toBe('Shatabdi');
    expect(getLegDepartureStatus(pinakini, 11 * 60, '12h')).toEqual({
      kind: 'UPCOMING',
      hasDeparted: false,
      label: 'Departs MAS at 2:10 PM',
    });
    expect(getLegDepartureStatus(pinakini, 11 * 60, '24h')).toEqual({
      kind: 'UPCOMING',
      hasDeparted: false,
      label: 'Departs MAS at 14:10',
    });
    expect(getLegDepartureStatus(janShatabdi, 11 * 60, '12h')).toEqual({
      kind: 'DEPARTED',
      hasDeparted: true,
      label: 'Left MAS at 7:40 AM',
    });
    expect(getLegDepartureStatus(janShatabdi, 11 * 60, '24h')).toEqual({
      kind: 'DEPARTED',
      hasDeparted: true,
      label: 'Left MAS at 07:40',
    });
    expect(pinakini.corridorId).toBe('MAS-VSKP');

    // 4. Bengaluru -> Goa maps 17309 directly onto corridor #339 YPR-VSG (DOWN)
    const blrGoaReal = searchRealTimetableRoutes(mockRealTrains, 'Bengaluru', 'Goa', {
      journeyDate: '2026-12-27',
    });
    const yprVsgMatch = blrGoaReal.directMatches[0]!;
    expect(yprVsgMatch.trainNumber).toBe('17309');
    expect(yprVsgMatch.corridorId).toBe('YPR-VSG');
    expect(yprVsgMatch.direction).toBe('DOWN');
    expect(yprVsgMatch.distanceKm).toBe(668);

    const downModel = buildRealTrainCorridorModel(yprVsgMatch, yprVsgMatch.corridorDistanceKm);
    expect(downModel.trainNumber).toBe('17309');
    expect(downModel.name).toBe('Yesvantpur - Vasco da Gama Express');
    expect(downModel.stops).toHaveLength(9);
    expect(downModel.stops[0]!.distanceKm).toBe(0);
    expect(downModel.stops[downModel.stops.length - 1]!.distanceKm).toBe(
      yprVsgMatch.corridorDistanceKm,
    );

    // 5. Reverse Goa -> Bangalore maps 17310 onto YPR-VSG (UP) with descending chainage
    const goaBlrReal = searchRealTimetableRoutes(mockRealTrains, 'Goa', 'Bangalore');
    const upMatch = goaBlrReal.directMatches[0]!;
    expect(upMatch.trainNumber).toBe('17310');
    expect(upMatch.corridorId).toBe('YPR-VSG');
    expect(upMatch.direction).toBe('UP');
    const upModel = buildRealTrainCorridorModel(upMatch, upMatch.corridorDistanceKm);
    expect(upModel.stops[0]!.distanceKm).toBeGreaterThan(
      upModel.stops[upModel.stops.length - 1]!.distanceKm,
    );

    // 6. Direct Train # / Name query searches real trains
    const queryHits = searchRealTrainsByQuery(mockRealTrains, 'Jan Shatabdi');
    expect(queryHits.map((m) => m.trainNumber)).toEqual(['12077']);
  });

  it('formats 12h/24h clock strings and wrapped minute values across edge cases', () => {
    expect(formatClockTime('00:02')).toBe('12:02 AM');
    expect(formatClockTime('00:02', '12h')).toBe('12:02 AM');
    expect(formatClockTime('00:02', '24h')).toBe('00:02');

    expect(formatClockTime('12:00', '12h')).toBe('12:00 PM');
    expect(formatClockTime('12:00', '24h')).toBe('12:00');

    expect(formatClockTime('18:10', '12h')).toBe('6:10 PM');
    expect(formatClockTime('18:10', '24h')).toBe('18:10');

    expect(formatClockTime('23:59', '12h')).toBe('11:59 PM');
    expect(formatClockTime('23:59', '24h')).toBe('23:59');

    // Wrap minutes >= 1440 modulo 1440 cleanly
    expect(formatClockTime(1442, '12h')).toBe('12:02 AM');
    expect(formatClockTime(1442, '24h')).toBe('00:02');
    expect(formatClockTime(18 * 60 + 10 + 1440, '12h')).toBe('6:10 PM');
    expect(formatClockTime('--:--', '12h')).toBe('--:--');
    expect(formatClockTime(null, '12h')).toBe('--:--');
  });

  it('applies verified static terminal overrides (12759 Charminar TBM/MS/MSB) and live delay-adjusted departure badges', () => {
    // Raw static JSON entry has outdated MAS origin at 18:10
    const outdatedStaticCharminar: RealTrain[] = [
      {
        number: '12759',
        name: 'Charminar Express',
        type: 'SF',
        stops: [
          ['MAS', null, '18:10', 0, 0],
          ['SPE', '19:19', '19:20', 66, 0],
          ['GDR', '20:40', '20:45', 143, 0],
          ['NLR', '21:10', '21:11', 171, 0],
          ['HYB', '08:00', null, 790, 1],
        ],
      },
    ];

    // Searching "Chennai -> Nellore" resolves MS (18:05) -> NLR (21:10), preserving origin TBM (17:30) and MSB (18:20)
    const chennaiToNlr = searchRealTimetableRoutes(outdatedStaticCharminar, 'Chennai', 'Nellore');
    expect(chennaiToNlr.directMatches).toHaveLength(1);
    const charminar = chennaiToNlr.directMatches[0]!;
    expect(charminar.trainNumber).toBe('12759');
    expect(charminar.fromCode).toBe('MS');
    expect(charminar.departureTime).toBe('18:05');
    expect(charminar.toCode).toBe('NLR');
    expect(charminar.arrivalTime).toBe('21:10');
    expect(charminar.realStops.slice(0, 3)).toEqual([
      ['TBM', null, '17:30', 0, 0],
      ['MS', '18:00', '18:05', 25, 0],
      ['MSB', '18:18', '18:20', 29, 0],
    ]);

    // Searching "TBM -> Nellore" starts directly from Tambaram at 17:30
    const tbmToNlr = searchRealTimetableRoutes(outdatedStaticCharminar, 'TBM', 'NLR');
    expect(tbmToNlr.directMatches[0]!.fromCode).toBe('TBM');
    expect(tbmToNlr.directMatches[0]!.departureTime).toBe('17:30');

    // buildRealTrainCorridorModel preserves TBM -> MS -> MSB -> ... -> HYB stops and monotonic distances
    const model = buildRealTrainCorridorModel(charminar, charminar.corridorDistanceKm);
    expect(model.stops.slice(0, 3).map((s) => s.stationCode)).toEqual(['TBM', 'MS', 'MSB']);
    expect(model.stops[model.stops.length - 1]!.stationCode).toBe('HYB');

    // Timeline filtering against mapped #4 HYB-MAS keeps TBM/MS/MSB and NEVER leaks MAS terminal
    const hybMasCorridor = hybMasRawDataset as CorridorDataset;
    const filteredStations = buildJourneyTimelineStations(model, hybMasCorridor.stations, true);
    const filteredCodes = filteredStations.map((s) => s.code);
    // Repeated calls to resolveOverriddenStops / applyTimetableOverride are idempotent (zero duplicate MS/MSB rows)
    const doubleApplied = applyTimetableOverride(applyTimetableOverride(outdatedStaticCharminar[0]!));
    expect(doubleApplied.stops.slice(0, 4).map((s) => s[0])).toEqual(['TBM', 'MS', 'MSB', 'SPE']);
    const idempotentStops = resolveOverriddenStops('12759', doubleApplied.stops);
    expect(new Set(idempotentStops.map((s) => s[0])).size).toBe(idempotentStops.length);
    expect(new Set(filteredCodes).size).toBe(filteredCodes.length);

    const timeline = computeCorridorJourneyTimeline(
      model,
      filteredStations,
      0,
      0,
      17 * 60 + 35,
    );
    expect(timeline.slice(0, 3).map((s) => s.stationCode)).toEqual(['TBM', 'MS', 'MSB']);
    expect(timeline.some((s) => s.stationCode === 'MAS')).toBe(false);

    // Safe station-focus resolver: clicking non-corridor TBM/MS/MSB anchors on nearest shared corridor stop (SPE), NEVER HYB!
    for (const nonCorridorStop of ['TBM', 'MS', 'MSB']) {
      const focus = resolveCorridorStationFocus(nonCorridorStop, hybMasCorridor.stations, model.stops);
      expect(focus.outsideCorridorMap).toBe(true);
      expect(focus.focusStationCode).toBe('SPE');
      expect(focus.focusStationCode).not.toBe('HYB');
    }

    // Valid corridor stop (NLR) focuses NLR cleanly without outsideCorridorMap warning
    const nlrFocus = resolveCorridorStationFocus('NLR', hybMasCorridor.stations, model.stops);
    expect(nlrFocus).toEqual({
      focusStationCode: 'NLR',
      outsideCorridorMap: false,
      requestedCode: 'NLR',
    });

    // Live delay overlay adjusts departure status in 12h mode (e.g. "Left TBM at 5:35 PM · Delayed 11m")
    const statusWithDelay = getLegDepartureStatus(
      {
        fromCode: 'TBM',
        departureTime: '17:24',
        departureMinutes: 17 * 60 + 24,
        durationMinutes: 220,
      },
      18 * 60 + 10,
      '12h',
      { delayMinutes: 11, originCode: 'TBM' },
    );
    expect(statusWithDelay).toEqual({
      kind: 'EN_ROUTE',
      hasDeparted: true,
      label: 'Left TBM at 5:35 PM · Delayed 11m',
    });

    // Real station display names & off-corridor stop focus (NYP, KVZ -> NLR anchor)
    expect(resolveStationDisplayName('KVZ')).toBe('Kavali');
    expect(resolveStationDisplayName('NYP')).toBe('Nayudupeta');
    expect(
      resolveStationDisplayName('BZA', null, {
        BZA: { name: 'VIJAYAWADA JN' },
      })
    ).toBe('Vijayawada Jn');

    const modelWithKvz = {
      ...model,
      stops: [
        ...model.stops.slice(0, 4),
        { stationCode: 'NYP', arr: '19:44', dep: '19:45', haltMins: 1, distanceKm: 89 },
        ...model.stops.slice(4, 6),
        { stationCode: 'KVZ', arr: '21:48', dep: '21:49', haltMins: 1, distanceKm: 207 },
        ...model.stops.slice(6),
      ],
    };
    const kvzStations = buildJourneyTimelineStations(
      modelWithKvz,
      hybMasCorridor.stations,
      true,
      {
        KVZ: { name: 'KAVALI' },
        NYP: { name: 'NAYADUPETA' },
      }
    );
    expect(kvzStations.find((s) => s.code === 'KVZ')?.name).toBe('Kavali');
    expect(kvzStations.find((s) => s.code === 'NYP')?.name).toBe('Nayudupeta');

    const kvzFocus = resolveCorridorStationFocus('KVZ', hybMasCorridor.stations, modelWithKvz.stops);
    expect(kvzFocus.outsideCorridorMap).toBe(true);
    expect(kvzFocus.focusStationCode).toBe('NLR');
    expect(kvzFocus.focusStationCode).not.toBe('HYB');

    // Junction handoff swap at SPE between #4 HYB-MAS and #340 TBM-SPE:
    for (const connectorStop of ['TBM', 'MS', 'MSB']) {
      const toConnector = resolveCorridorJunctionHandoff(
        connectorStop,
        'HYB-MAS',
        hybMasCorridor.stations,
        modelWithKvz.stops
      );
      expect(toConnector).toEqual({
        targetCorridorId: 'TBM-SPE',
        shouldSwapCorridor: true,
        focusStationCode: connectorStop,
        outsideCorridorMap: false,
        junctionCode: 'SPE',
        requestedCode: connectorStop,
      });
    }

    // While on TBM-SPE, clicking SPE/GDR/NLR/HYB swaps cleanly back to #4 HYB-MAS
    for (const mainlineStop of ['SPE', 'GDR', 'NLR', 'HYB']) {
      const backToMainline = resolveCorridorJunctionHandoff(
        mainlineStop,
        'TBM-SPE',
        [
          { code: 'TBM', distanceKm: 0 },
          { code: 'MS', distanceKm: 25 },
          { code: 'MSB', distanceKm: 29 },
          { code: 'SPE', distanceKm: 85.2 },
        ],
        modelWithKvz.stops
      );
      expect(backToMainline).toEqual({
        targetCorridorId: 'HYB-MAS',
        shouldSwapCorridor: true,
        focusStationCode: mainlineStop,
        outsideCorridorMap: false,
        junctionCode: 'SPE',
        requestedCode: mainlineStop,
      });
    }

    // Un-modeled intermediate stop (KVZ / NYP) retains fallback outsideCorridorMap anchor notice
    const kvzFromConnector = resolveCorridorJunctionHandoff(
      'KVZ',
      'TBM-SPE',
      [
        { code: 'TBM', distanceKm: 0 },
        { code: 'MS', distanceKm: 25 },
        { code: 'MSB', distanceKm: 29 },
        { code: 'SPE', distanceKm: 85.2 },
      ],
      modelWithKvz.stops
    );
    expect(kvzFromConnector).toEqual({
      targetCorridorId: 'HYB-MAS',
      shouldSwapCorridor: true,
      focusStationCode: 'NLR',
      outsideCorridorMap: true,
      junctionCode: 'SPE',
      requestedCode: 'KVZ',
    });
  });

  it('enforces 12759 override at the JourneyTimeline boundary even for corridor/live-merged train objects starting at MAS', () => {
    const hybMasCorridor = hybMasRawDataset as CorridorDataset;
    const rawCorridor12759 = hybMasCorridor.trains.find((t) => t.trainNumber === '12759')!;
    expect(rawCorridor12759.stops[0]?.stationCode).toBe('MAS');

    // Train number normalization handles spaces, prefixes, and suffixes
    expect(normalizeTrainNumber(' 12759 ')).toBe('12759');
    expect(normalizeTrainNumber('#12759-SPL')).toBe('12759');
    expect(normalizeTrainNumber('T-12759 EXP')).toBe('12759');
    expect(normalizeTrainNumber('012759')).toBe('12759');

    // Even a prefixed/live-merged corridor 12759 object gets overridden to TBM -> MS -> MSB -> SPE ...
    const prefixedCorridorTrain = {
      ...rawCorridor12759,
      trainNumber: ' #12759-SPL ',
    };
    const overriddenModel = applyTrainModelTimetableOverride(
      prefixedCorridorTrain,
      hybMasCorridor.stations,
      {
        trainNumber: '12759',
        stops: [{ stationCode: 'GDR', platform: '3' }],
      }
    );

    expect(overriddenModel.stops.slice(0, 4).map((s) => s.stationCode)).toEqual([
      'TBM',
      'MS',
      'MSB',
      'SPE',
    ]);
    expect(overriddenModel.stops.some((s) => s.stationCode === 'MAS')).toBe(false);
    // TBM/MS/MSB never inherit MAS's PF 4 badge; corridor SPE keeps PF 2 and live GDR updates to PF 3
    expect(overriddenModel.stops[0]?.platform).toBeUndefined();
    expect(overriddenModel.stops[1]?.platform).toBeUndefined();
    expect(overriddenModel.stops[2]?.platform).toBeUndefined();
    expect(overriddenModel.stops.find((s) => s.stationCode === 'SPE')?.platform).toBe(2);
    expect(overriddenModel.stops.find((s) => s.stationCode === 'GDR')?.platform).toBe(3);

    // Passing +3 corridor stops (CLX, MRGA, NDKD) stay intact without re-injecting MAS
    const timelineStations = buildJourneyTimelineStations(
      prefixedCorridorTrain,
      hybMasCorridor.stations,
      false
    );
    expect(timelineStations.some((s) => s.code === 'MAS')).toBe(false);

    const timeline = computeCorridorJourneyTimeline(
      overriddenModel,
      timelineStations,
      overriddenModel.stops[0]!.distanceKm,
      0,
      17 * 60 + 25
    );
    expect(timeline[0]?.stationCode).toBe('TBM');
    expect(timeline[0]?.scheduledDep).toBe('17:30');
    expect(timeline.some((eta) => eta.stationCode === 'MAS')).toBe(false);
    const passingCodes = timeline.filter((eta) => eta.isIntermediate).map((eta) => eta.stationCode);
    expect(passingCodes).toEqual(['CLX', 'NDKD', 'MRGA']);
  });

  it('stitches #340 TBM-SPE and #4 HYB-MAS into a continuous TBM->MS->MSB->SPE->GDR->NLR->HYB 3D track without swapping at SPE', () => {
    const tbmSpe = tbmSpeRawDataset as CorridorDataset;
    const hybMas = hybMasRawDataset as CorridorDataset;
    const stitched = stitchTbmSpeWithHybMasDataset(tbmSpe, hybMas);

    expect(stitched.corridor.id).toBe('HYB-MAS');
    expect(stitched.stations).toHaveLength(15);

    const codes = stitched.stations.map((s) => s.code);
    expect(codes.slice(0, 6)).toEqual(['TBM', 'MS', 'MSB', 'SPE', 'GDR', 'NLR']);
    expect(codes[codes.length - 1]).toBe('HYB');
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).not.toContain('MAS');

    // Real terminal/connector platform counts + single deduplicated SPE (4 PF)
    expect(stitched.stations.find((s) => s.code === 'TBM')?.platforms).toBe(10);
    expect(stitched.stations.find((s) => s.code === 'MS')?.platforms).toBe(11);
    expect(stitched.stations.find((s) => s.code === 'MSB')?.platforms).toBe(10);
    expect(stitched.stations.filter((s) => s.code === 'SPE')).toHaveLength(1);
    expect(stitched.stations.find((s) => s.code === 'SPE')?.platforms).toBe(4);

    // Strictly monotonically increasing chainage across SPE junction (0 -> 85.2 -> 139.2 -> ... -> 717.2)
    for (let i = 1; i < stitched.stations.length; i++) {
      expect(stitched.stations[i]!.distanceKm).toBeGreaterThan(
        stitched.stations[i - 1]!.distanceKm
      );
    }
    expect(stitched.stations[0]!.distanceKm).toBe(0);
    expect(stitched.stations.find((s) => s.code === 'SPE')?.distanceKm).toBe(85.2);
    expect(stitched.stations.find((s) => s.code === 'GDR')?.distanceKm).toBe(139.2);
    expect(stitched.stations[stitched.stations.length - 1]!.distanceKm).toBe(717.2);
    expect(stitched.corridor.totalDistanceKm).toBe(717.2);

    // Continuous waypoints with no duplicate vertices across SPE
    expect(stitched.corridor.waypoints.length).toBe(28);
    for (let i = 1; i < stitched.corridor.waypoints.length; i++) {
      const wp1 = stitched.corridor.waypoints[i - 1]!;
      const wp2 = stitched.corridor.waypoints[i]!;
      expect(Math.hypot(wp2.lat - wp1.lat, wp2.lng - wp1.lng)).toBeGreaterThan(1e-5);
    }

    // Verify smooth approach/exit tangent through MS (no V-kink across Chennai Chennai Egmore yard)
    for (let i = 1; i <= 6; i++) {
      const a = stitched.corridor.waypoints[i - 1]!;
      const b = stitched.corridor.waypoints[i]!;
      const c = stitched.corridor.waypoints[i + 1]!;
      const v1x = b.worldX - a.worldX;
      const v1z = b.worldZ - a.worldZ;
      const v2x = c.worldX - b.worldX;
      const v2z = c.worldZ - b.worldZ;
      const dot = (v1x * v2x + v1z * v2z) / (Math.hypot(v1x, v1z) * Math.hypot(v2x, v2z));
      const deltaDeg = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      expect(deltaDeg).toBeLessThan(20);
    }

    // Align 12759 stops (including off-corridor NYP & KVZ) onto stitched continuous curve
    const base12759 = hybMas.trains.find((t) => t.trainNumber === '12759')!;
    const realWithIntermediates = {
      ...applyTrainModelTimetableOverride(base12759, stitched.stations),
      stops: [
        { stationCode: 'TBM', arr: null, dep: '17:30', haltMins: 0, distanceKm: 0 },
        { stationCode: 'MS', arr: '18:00', dep: '18:05', haltMins: 5, distanceKm: 25 },
        { stationCode: 'MSB', arr: '18:18', dep: '18:20', haltMins: 2, distanceKm: 29 },
        { stationCode: 'SPE', arr: '19:28', dep: '19:30', haltMins: 2, distanceKm: 112, platform: 2 },
        { stationCode: 'NYP', arr: '19:44', dep: '19:45', haltMins: 1, distanceKm: 139 },
        { stationCode: 'GDR', arr: '20:28', dep: '20:30', haltMins: 2, distanceKm: 166 },
        { stationCode: 'NLR', arr: '20:58', dep: '21:00', haltMins: 2, distanceKm: 205 },
        { stationCode: 'KVZ', arr: '21:48', dep: '21:49', haltMins: 1, distanceKm: 255 },
        { stationCode: 'OGL', arr: '22:30', dep: '22:32', haltMins: 2, distanceKm: 322 },
        { stationCode: 'HYB', arr: '07:50', dep: null, haltMins: 0, distanceKm: 744 },
      ],
    };
    const aligned = alignTrainModelToStitchedCorridor(realWithIntermediates, stitched.stations);
    expect(aligned.direction).toBe('DOWN');
    for (let i = 1; i < aligned.stops.length; i++) {
      expect(aligned.stops[i]!.distanceKm).toBeGreaterThan(aligned.stops[i - 1]!.distanceKm);
    }
    expect(aligned.stops.find((s) => s.stationCode === 'SPE')?.distanceKm).toBe(85.2);
    expect(aligned.stops.find((s) => s.stationCode === 'GDR')?.distanceKm).toBe(139.2);
    const nypKm = aligned.stops.find((s) => s.stationCode === 'NYP')!.distanceKm;
    expect(nypKm).toBeGreaterThan(85.2);
    expect(nypKm).toBeLessThan(139.2);

    // Zero corridor swap: TBM, MS, MSB, SPE, GDR, NLR, HYB all pan smoothly on stitched curve
    for (const directStop of ['TBM', 'MS', 'MSB', 'SPE', 'GDR', 'NLR', 'HYB']) {
      const focus = resolveCorridorStationFocus(directStop, stitched.stations, aligned.stops);
      expect(focus.outsideCorridorMap).toBe(false);
      expect(focus.focusStationCode).toBe(directStop);
    }

    // Un-modeled intermediate stops still anchor to nearest stitched stop with outsideCorridorMap: true
    const nypFocus = resolveCorridorStationFocus('NYP', stitched.stations, aligned.stops);
    expect(nypFocus.outsideCorridorMap).toBe(true);
    expect(nypFocus.focusStationCode).toBe('SPE');
    const kvzFocus = resolveCorridorStationFocus('KVZ', stitched.stations, aligned.stops);
    expect(kvzFocus.outsideCorridorMap).toBe(true);
    expect(kvzFocus.focusStationCode).toBe('NLR');
  });

  it('splices KVZ (4 PF, 14.9132, 79.9929) from #103 GDR-OGL between NLR and OGL without minor halts or corridor swap', () => {
    const tbmSpe = tbmSpeRawDataset as CorridorDataset;
    const hybMas = hybMasRawDataset as CorridorDataset;
    const gdrOgl = gdrOglRawDataset as CorridorDataset;
    const stitched = stitchTbmSpeWithHybMasDataset(tbmSpe, hybMas, gdrOgl);

    // Exactly KVZ spliced in alongside existing 15 stations (none of VKT/KJJ/BTTR/TTU/SKM pulled in)
    expect(stitched.stations).toHaveLength(16);
    const codes = stitched.stations.map((s) => s.code);
    expect(codes.slice(0, 8)).toEqual(['TBM', 'MS', 'MSB', 'SPE', 'GDR', 'NLR', 'KVZ', 'OGL']);
    for (const minorCode of ['VKT', 'KJJ', 'BTTR', 'TTU', 'SKM']) {
      expect(codes).not.toContain(minorCode);
    }

    const nlr = stitched.stations.find((s) => s.code === 'NLR')!;
    const kvz = stitched.stations.find((s) => s.code === 'KVZ')!;
    const ogl = stitched.stations.find((s) => s.code === 'OGL')!;
    expect(kvz.platforms).toBe(4);
    expect(kvz.lat).toBe(14.9132);
    expect(kvz.lng).toBe(79.9929);
    expect(kvz.distanceKm).toBeGreaterThan(nlr.distanceKm);
    expect(kvz.distanceKm).toBeLessThan(ogl.distanceKm);
    expect(kvz.distanceKm - nlr.distanceKm).toBeGreaterThanOrEqual(56);
    expect(ogl.distanceKm - kvz.distanceKm).toBeGreaterThanOrEqual(56);

    // Strictly monotonic station chainage + KVZ waypoint spliced cleanly with worldY >= 0.04
    for (let i = 1; i < stitched.stations.length; i++) {
      expect(stitched.stations[i]!.distanceKm).toBeGreaterThan(
        stitched.stations[i - 1]!.distanceKm
      );
    }
    const kvzWp = stitched.corridor.waypoints.find(
      (w) => Math.hypot(w.lat - 14.9132, w.lng - 79.9929) < 1e-4
    );
    expect(kvzWp).toBeDefined();
    expect(kvzWp?.worldY ?? 0.14).toBeGreaterThanOrEqual(0.04);

    // alignTrainModelToStitchedCorridor pins 12759 KVZ directly onto stitched KVZ chainage
    const base12759 = hybMas.trains.find((t) => t.trainNumber === '12759')!;
    const model12759 = {
      ...applyTrainModelTimetableOverride(base12759, stitched.stations),
      stops: [
        { stationCode: 'TBM', arr: null, dep: '17:30', haltMins: 0, distanceKm: 0 },
        { stationCode: 'MS', arr: '18:00', dep: '18:05', haltMins: 5, distanceKm: 25 },
        { stationCode: 'MSB', arr: '18:18', dep: '18:20', haltMins: 2, distanceKm: 29 },
        { stationCode: 'SPE', arr: '19:28', dep: '19:30', haltMins: 2, distanceKm: 112, platform: 2 },
        { stationCode: 'NYP', arr: '19:44', dep: '19:45', haltMins: 1, distanceKm: 139 },
        { stationCode: 'GDR', arr: '20:28', dep: '20:30', haltMins: 2, distanceKm: 166 },
        { stationCode: 'NLR', arr: '20:58', dep: '21:00', haltMins: 2, distanceKm: 205 },
        { stationCode: 'KVZ', arr: '21:48', dep: '21:49', haltMins: 1, distanceKm: 255 },
        { stationCode: 'OGL', arr: '22:30', dep: '22:32', haltMins: 2, distanceKm: 322 },
        { stationCode: 'HYB', arr: '07:50', dep: null, haltMins: 0, distanceKm: 744 },
      ],
    };
    const aligned = alignTrainModelToStitchedCorridor(model12759, stitched.stations);
    expect(aligned.stops.find((s) => s.stationCode === 'KVZ')?.distanceKm).toBe(kvz.distanceKm);

    // Clicking KVZ focuses KVZ directly (outsideCorridorMap: false); NYP still anchors at SPE
    const kvzFocus = resolveCorridorStationFocus('KVZ', stitched.stations, aligned.stops);
    expect(kvzFocus).toEqual({
      focusStationCode: 'KVZ',
      outsideCorridorMap: false,
      requestedCode: 'KVZ',
    });
    const nypFocus = resolveCorridorStationFocus('NYP', stitched.stations, aligned.stops);
    expect(nypFocus).toEqual({
      focusStationCode: 'SPE',
      outsideCorridorMap: true,
      requestedCode: 'NYP',
    });
  });

  it('applies full Indian Railways schedule override for 12512 Rapti Sagar Express (TVCN 06:35, QLN 07:32/07:35, KYJ 08:18/08:20, MAS 23:05/23:35)', () => {
    const stale12512: RealTrain = {
      number: '12512',
      name: 'Rapti Sagar Expres',
      type: 'SF',
      runningDays: [0, 2, 3],
      stops: [
        ['TVC', null, '05:30', 0, 0],
        ['QLN', '06:30', '06:35', 56, 0],
        ['KYJ', '07:10', '07:12', 94, 0],
        ['MAS', '23:05', '23:25', 991, 0],
        ['GKP', '15:10', null, 3251, 2],
      ],
    };

    const res = searchRealTimetableRoutes([stale12512], 'Trivandrum', 'Chennai');
    expect(res.directMatches).toHaveLength(1);
    const m = res.directMatches[0]!;
    expect(m.trainNumber).toBe('12512');
    expect(m.name).toBe('Gorakhpur Rapti Sagar SF Express');
    expect(m.fromCode).toBe('TVCN');
    expect(m.departureTime).toBe('06:35');
    expect(m.arrivalTime).toBe('23:05');

    const qln = m.realStops.find((s) => s[0] === 'QLN')!;
    const kyj = m.realStops.find((s) => s[0] === 'KYJ')!;
    const mas = m.realStops.find((s) => s[0] === 'MAS')!;
    const gkp = m.realStops.find((s) => s[0] === 'GKP')!;
    expect(qln).toEqual(['QLN', '07:32', '07:35', 57.7, 0]);
    expect(kyj).toEqual(['KYJ', '08:18', '08:20', 98.5, 0]);
    expect(mas).toEqual(['MAS', '23:05', '23:35', 901.6, 0]);
    expect(gkp).toEqual(['GKP', '15:15', null, 3241.7, 2]);
    expect(resolveStationDisplayName('TVCN')).toBe('Thiruvananthapuram North');
    expect(resolveStationDisplayName('ORAI')).toBe('Orai');
  });

  it('stitches #341 TVCN-QLN ahead of #30 TVC-MAS for 12512 Rapti Sagar Express with real 6-PF TVCN/QLN yards and leaves baseline TVC-MAS intact', () => {
    const tvcMas = tvcMasRawDataset as CorridorDataset;
    const tvcnQln = tvcnQlnRawDataset as CorridorDataset;

    // Baseline #30 TVC-MAS remains untouched
    expect(tvcMas.stations[0]!.code).toBe('TVC');
    expect(tvcMas.corridor.totalDistanceKm).toBe(929);

    const stitched = stitchTvcnQlnWithTvcMasDataset(tvcnQln, tvcMas);
    expect(stitched.corridor.id).toBe('TVC-MAS');
    expect(stitched.stations[0]!.code).toBe('TVCN');
    expect(stitched.stations[0]!.platforms).toBe(6);
    expect(stitched.stations[0]!.distanceKm).toBe(0);
    expect(stitched.stations[1]!.code).toBe('QLN');
    expect(stitched.stations[1]!.platforms).toBe(6);
    expect(stitched.stations[1]!.distanceKm).toBe(57.7);
    expect(stitched.stations[2]!.code).toBe('KYJ');
    expect(stitched.stations[2]!.distanceKm).toBe(98.7);
    expect(stitched.stations.some((s) => s.code === 'TVC')).toBe(false);
    expect(stitched.corridor.totalDistanceKm).toBe(921.7);

    // Strictly monotonic station chainage and worldY >= 0.04 without duplicate adjacent waypoints
    for (let i = 1; i < stitched.stations.length; i++) {
      expect(stitched.stations[i]!.distanceKm).toBeGreaterThan(
        stitched.stations[i - 1]!.distanceKm
      );
    }
    for (let i = 0; i < stitched.corridor.waypoints.length; i++) {
      const wp = stitched.corridor.waypoints[i]!;
      expect(wp.worldY).toBeGreaterThanOrEqual(0.04);
      if (i > 0) {
        const prev = stitched.corridor.waypoints[i - 1]!;
        expect(Math.hypot(wp.lat - prev.lat, wp.lng - prev.lng)).toBeGreaterThan(1e-5);
      }
    }

    // Align 12512 search match onto stitched TVCN -> QLN -> ... -> MAS corridor
    const stale12512: RealTrain = {
      number: '12512',
      name: 'Rapti Sagar Express',
      type: 'SF',
      runningDays: [0, 2, 3],
      stops: [
        ['TVC', null, '05:30', 0, 0],
        ['QLN', '06:30', '06:35', 56, 0],
        ['MAS', '23:05', '23:25', 991, 0],
        ['GKP', '15:10', null, 3251, 2],
      ],
    };
    const res = searchRealTimetableRoutes([stale12512], 'TVCN', 'Chennai');
    expect(res.directMatches).toHaveLength(1);
    const match12512 = res.directMatches[0]!;
    const realModel = buildRealTrainCorridorModel(
      match12512,
      stitched.corridor.totalDistanceKm
    );
    const overriddenModel = applyTrainModelTimetableOverride(realModel, stitched.stations);
    const aligned = alignTrainModelToStitchedCorridor(
      overriddenModel,
      stitched.stations,
      match12512.realStops
    );
    expect(aligned.stops[0]!.stationCode).toBe('TVCN');
    expect(aligned.stops[0]!.distanceKm).toBe(0);
    expect(aligned.stops.find((s) => s.stationCode === 'QLN')?.distanceKm).toBe(57.7);
    expect(aligned.stops.find((s) => s.stationCode === 'MAS')?.distanceKm).toBe(921.7);

    const tvcnFocus = resolveCorridorStationFocus('TVCN', stitched.stations, aligned.stops);
    expect(tvcnFocus).toEqual({
      focusStationCode: 'TVCN',
      outsideCorridorMap: false,
      requestedCode: 'TVCN',
    });
  });

  it('unclamps post-MAS stop distances (GDR .. BST, KLD, GKP) for 12512 on stitched TVC-MAS so JourneyTimeline shows strictly increasing real-world km', () => {
    const tvcMas = tvcMasRawDataset as CorridorDataset;
    const tvcnQln = tvcnQlnRawDataset as CorridorDataset;
    const stitched = stitchTvcnQlnWithTvcMasDataset(tvcnQln, tvcMas);

    const stale12512: RealTrain = {
      number: '12512',
      name: 'Rapti Sagar Express',
      type: 'SF',
      runningDays: [0, 2, 3],
      stops: [
        ['TVC', null, '05:30', 0, 0],
        ['QLN', '06:30', '06:35', 56, 0],
        ['MAS', '23:05', '23:25', 991, 0],
        ['GKP', '15:10', null, 3251, 2],
      ],
    };
    const res = searchRealTimetableRoutes([stale12512], 'TVCN', 'Chennai');
    const match12512 = res.directMatches[0]!;
    const realModel = buildRealTrainCorridorModel(
      match12512,
      stitched.corridor.totalDistanceKm
    );
    const overriddenModel = applyTrainModelTimetableOverride(realModel, stitched.stations);
    const aligned = alignTrainModelToStitchedCorridor(
      overriddenModel,
      stitched.stations,
      match12512.realStops
    );

    const masIdx = aligned.stops.findIndex((s) => s.stationCode === 'MAS');
    expect(masIdx).toBeGreaterThan(0);
    expect(aligned.stops[masIdx]!.distanceKm).toBe(921.7);

    // Every stop beyond MAS is strictly increasing and never repeats 921.7 km
    for (let i = masIdx + 1; i < aligned.stops.length; i++) {
      expect(aligned.stops[i]!.distanceKm).toBeGreaterThan(aligned.stops[i - 1]!.distanceKm);
      expect(aligned.stops[i]!.distanceKm).toBeGreaterThan(921.7);
    }

    expect(aligned.stops.find((s) => s.stationCode === 'BST')?.distanceKm).toBe(3178.2);
    expect(aligned.stops.find((s) => s.stationCode === 'KLD')?.distanceKm).toBe(3207.8);
    expect(aligned.stops.find((s) => s.stationCode === 'GKP')?.distanceKm).toBe(3241.7);

    // JourneyTimeline synthesis & ETA pipeline keeps post-MAS real-world distances unclamped
    const timelineStations = buildJourneyTimelineStations(aligned, stitched.stations, true);
    const etas = computeCorridorJourneyTimeline(aligned, timelineStations, 1000, 0, 1440);
    const etaByCode = new Map(etas.map((e) => [e.stationCode, e]));
    expect(etaByCode.get('MAS')?.distanceKm).toBe(921.7);
    expect(etaByCode.get('BST')?.distanceKm).toBe(3178.2);
    expect(etaByCode.get('KLD')?.distanceKm).toBe(3207.8);
    expect(etaByCode.get('GKP')?.distanceKm).toBe(3241.7);

    // Even when realStops tuple array is omitted, trailing stops remain strictly increasing past MAS
    const alignedWithoutTuples = alignTrainModelToStitchedCorridor(overriddenModel, stitched.stations);
    for (let i = masIdx + 1; i < alignedWithoutTuples.stops.length; i++) {
      expect(alignedWithoutTuples.stops[i]!.distanceKm).toBeGreaterThan(
        alignedWithoutTuples.stops[i - 1]!.distanceKm
      );
    }
  });

  it('stitches the full 21-segment 12512 corridor (TVCN -> OTP -> MAS -> NLR -> WL -> RDM -> BPQ -> NGP -> BPL -> VGLJ -> ORAI -> CNB -> GD -> GKP) with 54/59 real 3D stops, 5 waysides interpolated, and zero clearance errors', () => {
    const datasetsById: Record<string, CorridorDataset> = {
      'TVCN-QLN': tvcnQlnRawDataset as CorridorDataset,
      'KYJ-QLN-TVC': kyjQlnTvcRaw as CorridorDataset,
      'ERS-ALLP-KYJ': ersAllpKyjRaw as CorridorDataset,
      'TCR-AWY-ERS': tcrAwyErsRaw as CorridorDataset,
      'PGT-SRR-TCR': pgtSrrTcrRaw as CorridorDataset,
      'WKI-OTP-PGT': wkiOtpPgtRaw as CorridorDataset,
      'TVC-MAS': tvcMasRawDataset as CorridorDataset,
      'MAS-GDR': masGdrRaw as CorridorDataset,
      'GDR-OGL': gdrOglRawDataset as CorridorDataset,
      'OGL-BZA': oglBzaRaw as CorridorDataset,
      'HYB-VSKP': hybVskpRaw as CorridorDataset,
      'KZJ-KMT-DKJ': kzjKmtDkjRaw as CorridorDataset,
      'KZJ-RDM-SKZR': kzjRdmSkzrRaw as CorridorDataset,
      'NGP-HYB': ngpHybRaw as CorridorDataset,
      'WR-CD-BPQ': wrCdBpqRaw as CorridorDataset,
      'BPL-BZU-NGP': bplBzuNgpRaw as CorridorDataset,
      'BPL-BINA-VGLJ': bplBinaVgljRaw as CorridorDataset,
      'VGLJ-ORAI-CNB': vgljOraiCnbRaw as CorridorDataset,
      'CNB-LKO-BBK-GD': cnbLkoBbkGdRaw as CorridorDataset,
      'LKO-HJP': lkoHjpRaw as CorridorDataset,
    };
    expect(Object.keys(datasetsById).sort()).toEqual(
      [...RAPTI_SAGAR_12512_REQUIRED_CORRIDOR_IDS].sort()
    );

    const full = stitchFull12512CorridorDataset(
      'TVC-MAS',
      datasetsById,
      datasetsById['TVC-MAS']
    );
    expect(full).not.toBeNull();
    const stitched = full!;

    expect(stitched.corridor.id).toBe('TVC-MAS');
    expect(stitched.stations[0]!.code).toBe('TVCN');
    expect(stitched.stations[stitched.stations.length - 1]!.code).toBe('GKP');
    expect(stitched.corridor.totalDistanceKm).toBeGreaterThan(3200);
    expect(stitched.corridor.totalDistanceKm).toBeLessThan(3320);

    // Strictly monotonic station spacing >= 15 km and 0 clearance failures
    for (let i = 1; i < stitched.stations.length; i++) {
      const gapKm =
        Math.round((stitched.stations[i]!.distanceKm - stitched.stations[i - 1]!.distanceKm) * 10) /
        10;
      expect(gapKm).toBeGreaterThanOrEqual(15);
    }
    const clearances = auditCorridorStationClearances(
      stitched.stations,
      stitched.corridor.totalDistanceKm
    );
    expect(clearances.filter((c) => !c.passed || c.overlapsNeighbor)).toHaveLength(0);

    // MAS sits mid-corridor at ~901.7 km as an explicit START stub terminus (single Basin Bridge throat)
    const stitchedMas = stitched.stations.find((s) => s.code === 'MAS')!;
    expect(stitchedMas.isTerminus).toBe(true);
    expect(stitchedMas.terminusEnd).toBe('START');
    const masClearance = clearances.find((c) => c.stationCode === 'MAS')!;
    expect(masClearance.passed).toBe(true);
    expect(masClearance.hasValidThroat).toBe(true);

    // All 54 3D stops + OTP present; 5 wayside stops remain safely interpolated without crowded 3D yards
    const stationSet = new Set(stitched.stations.map((s) => s.code));
    for (const code of ['TVCN', 'QLN', 'OTP', 'MAS', 'NLR', 'WL', 'RDM', 'BPQ', 'NGP', 'BPL', 'VGLJ', 'ORAI', 'CNB', 'BST', 'KLD', 'GKP']) {
      expect(stationSet.has(code), `Missing 3D station ${code}`).toBe(true);
    }
    for (const wayside of ['HAD', 'AFK', 'IJK', 'ASH', 'BNZ']) {
      expect(stationSet.has(wayside), `Crowded wayside ${wayside} should stay off-yard`).toBe(false);
    }

    // Both 12512 query and Chennai->Nellore OD query align all 59 stops monotonically onto stitched corridor
    const full12512 = stitched.trains.find((t) => t.trainNumber === '12512')!;
    expect(full12512).toBeDefined();
    expect(full12512.stops).toHaveLength(59);
    for (let i = 1; i < full12512.stops.length; i++) {
      expect(full12512.stops[i]!.distanceKm).toBeGreaterThan(
        full12512.stops[i - 1]!.distanceKm
      );
    }
    expect(full12512.stops[full12512.stops.length - 1]!.stationCode).toBe('GKP');
    expect(full12512.stops[full12512.stops.length - 1]!.distanceKm).toBe(
      stitched.corridor.totalDistanceKm
    );
    expect(resolveStationDisplayName('OTP')).toBe('Ottappalam');

    // Focusing NLR (from Chennai->Nellore) and OTP/GKP all hit directly with outsideCorridorMap: false
    for (const directCode of ['TVCN', 'OTP', 'MAS', 'NLR', 'RDM', 'VGLJ', 'ORAI', 'BST', 'KLD', 'GKP']) {
      expect(resolveCorridorStationFocus(directCode, stitched.stations, full12512.stops)).toEqual({
        focusStationCode: directCode,
        outsideCorridorMap: false,
        requestedCode: directCode,
      });
    }
    // Wayside HAD anchors safely to KYJ/AMPA rather than terminal jump
    const hadFocus = resolveCorridorStationFocus('HAD', stitched.stations, full12512.stops);
    expect(hadFocus.outsideCorridorMap).toBe(true);
    expect(['KYJ', 'AMPA']).toContain(hadFocus.focusStationCode);
  });

  it('infers START vs END mid-corridor stub termini from TERMINUS_THROAT_HINTS with explicit overrides taking precedence', () => {
    expect(TERMINUS_THROAT_HINTS.MAS?.throatNeighbors).toContain('ENR');

    // Moving AJJ -> MAS -> ENR (exit onto Basin Bridge throat) infers MAS: 'START'
    expect(inferMidCorridorTerminusEnds(['KPD', 'AJJ', 'MAS', 'ENR', 'PON'])).toEqual({
      MAS: 'START',
    });
    // Reversed ENR -> MAS -> AJJ (entry from Basin Bridge throat) infers MAS: 'END'
    expect(inferMidCorridorTerminusEnds(['PON', 'ENR', 'MAS', 'AJJ', 'KPD'])).toEqual({
      MAS: 'END',
    });
    // Unknown or single-ended terminals stay untouched
    expect(inferMidCorridorTerminusEnds(['MAS', 'ENR', 'GDR'])).toEqual({});

    // Explicit terminusEndByCode overrides ALWAYS take precedence over neighbor-inferred flags
    const smallById: Record<string, CorridorDataset> = {
      'TVC-MAS': tvcMasRawDataset as CorridorDataset,
      'MAS-GDR': masGdrRaw as CorridorDataset,
    };
    const inferredChain = stitchOrderedCorridorChain({
      corridorId: 'TVC-MAS',
      corridorName: 'Auto Inferred MAS',
      zones: ['SR'],
      segmentSpecs: [
        { corridorId: 'TVC-MAS', fromCode: 'PGT', toCode: 'MAS' },
        { corridorId: 'MAS-GDR', fromCode: 'MAS', toCode: 'GDR' },
      ],
      datasetsById: smallById,
    })!;
    expect(inferredChain.stations.find((s) => s.code === 'MAS')?.terminusEnd).toBe('START');

    const overriddenChain = stitchOrderedCorridorChain({
      corridorId: 'TVC-MAS',
      corridorName: 'Explicit Override MAS',
      zones: ['SR'],
      segmentSpecs: [
        { corridorId: 'TVC-MAS', fromCode: 'PGT', toCode: 'MAS' },
        { corridorId: 'MAS-GDR', fromCode: 'MAS', toCode: 'GDR' },
      ],
      datasetsById: smallById,
      terminusEndByCode: { MAS: 'END' },
    })!;
    expect(overriddenChain.stations.find((s) => s.code === 'MAS')?.terminusEnd).toBe('END');
  });

  it('auto-plans multi-corridor routes via planCorridorChainForStops and resolves all 8 curated STITCH_TRAIN_PROFILES', () => {
    // Single-corridor stops should NOT auto-stitch
    expect(
      planCorridorChainForStops(['SBC', 'BWT', 'KPD', 'AJJ', 'MAS'], { baseCorridorId: 'SBC-MAS' })
    ).toBeNull();

    // Uncurated multi-corridor run (e.g. SBC -> GHY via MAS & HWH) plans ordered >= 2 segments automatically
    const autoPlan = planCorridorChainForStops(
      ['SBC', 'KPD', 'AJJ', 'MAS', 'OGL', 'BZA', 'VSKP', 'BBS', 'HWH', 'BWN', 'MLDT', 'NJP', 'GHY'],
      { trainNumber: '12509', baseCorridorId: 'HWH-MAS' }
    );
    expect(autoPlan).not.toBeNull();
    expect(autoPlan!.segmentSpecs.length).toBeGreaterThanOrEqual(2);
    expect(autoPlan!.isCurated).toBe(false);
    expect(autoPlan!.terminusEndByCode.MAS).toBe('START');

    // Every seeded profile resolves deterministically
    expect(STITCH_TRAIN_PROFILES.length).toBeGreaterThanOrEqual(7);
    for (const num of ['12511', '12512', '12759', '12760', '12515', '12516', '12625', '12626']) {
      const plan = resolveStitchPlanForTrain({ trainNumber: num, fromSearchOverlay: true });
      expect(plan, `Missing stitch plan for ${num}`).not.toBeNull();
      expect(plan!.isCurated).toBe(true);
    }

    // 12511 (reverse GKP -> MAS -> TVCN) infers & preserves MAS='END' and passes clearance audit
    const ds12511Map: Record<string, CorridorDataset> = {
      'TVCN-QLN': tvcnQlnRawDataset as CorridorDataset,
      'KYJ-QLN-TVC': kyjQlnTvcRaw as CorridorDataset,
      'ERS-ALLP-KYJ': ersAllpKyjRaw as CorridorDataset,
      'TCR-AWY-ERS': tcrAwyErsRaw as CorridorDataset,
      'PGT-SRR-TCR': pgtSrrTcrRaw as CorridorDataset,
      'WKI-OTP-PGT': wkiOtpPgtRaw as CorridorDataset,
      'TVC-MAS': tvcMasRawDataset as CorridorDataset,
      'MAS-GDR': masGdrRaw as CorridorDataset,
      'GDR-OGL': gdrOglRawDataset as CorridorDataset,
      'OGL-BZA': oglBzaRaw as CorridorDataset,
      'HYB-VSKP': hybVskpRaw as CorridorDataset,
      'KZJ-KMT-DKJ': kzjKmtDkjRaw as CorridorDataset,
      'KZJ-RDM-SKZR': kzjRdmSkzrRaw as CorridorDataset,
      'NGP-HYB': ngpHybRaw as CorridorDataset,
      'WR-CD-BPQ': wrCdBpqRaw as CorridorDataset,
      'BPL-BZU-NGP': bplBzuNgpRaw as CorridorDataset,
      'BPL-BINA-VGLJ': bplBinaVgljRaw as CorridorDataset,
      'VGLJ-ORAI-CNB': vgljOraiCnbRaw as CorridorDataset,
      'CNB-LKO-BBK-GD': cnbLkoBbkGdRaw as CorridorDataset,
      'LKO-HJP': lkoHjpRaw as CorridorDataset,
      'HWH-MAS': hwhMasRaw as CorridorDataset,
      'HWH-GHY': hwhGhyRaw as CorridorDataset,
      'RU-TPTY-KPD': ruTptyKpdRaw as CorridorDataset,
      'GDR-RU': gdrRuRaw as CorridorDataset,
      'MAS-NDLS': masNdlsRaw as CorridorDataset,
      'TBM-SPE': tbmSpeRawDataset as CorridorDataset,
      'HYB-MAS': hybMasRawDataset as CorridorDataset,
    };

    const plan12511 = resolveStitchPlanForTrain({ trainNumber: '12511', fromSearchOverlay: true })!;
    const stitched12511 = buildStitchedDatasetFromPlan({
      plan: plan12511,
      datasetsById: ds12511Map,
      baseDataset: ds12511Map['LKO-HJP'],
    })!;
    expect(stitched12511.stations[0]!.code).toBe('GKP');
    expect(stitched12511.stations[stitched12511.stations.length - 1]!.code).toBe('TVCN');
    expect(stitched12511.stations.find((s) => s.code === 'MAS')?.terminusEnd).toBe('END');
    expect(stitched12511.trains.some((t) => t.trainNumber === '12511')).toBe(true);
    expect(
      auditCorridorStationClearances(
        stitched12511.stations,
        stitched12511.corridor.totalDistanceKm
      ).filter((a) => !a.passed || a.overlapsNeighbor)
    ).toHaveLength(0);

    // 12515 (TVC -> MAS -> HWH -> GHY) and 12625 (TVC -> KPD -> RU -> GDR -> NDLS)
    const plan12515 = resolveStitchPlanForTrain({ trainNumber: '12515', fromSearchOverlay: true })!;
    const stitched12515 = buildStitchedDatasetFromPlan({
      plan: plan12515,
      datasetsById: ds12511Map,
      baseDataset: ds12511Map['TVC-MAS'],
    })!;
    expect(stitched12515.stations.length).toBeGreaterThanOrEqual(45);
    expect(stitched12515.stations.find((s) => s.code === 'MAS')?.terminusEnd).toBe('START');
    expect(stitched12515.trains.some((t) => t.trainNumber === '12515')).toBe(true);
    expect(
      auditCorridorStationClearances(
        stitched12515.stations,
        stitched12515.corridor.totalDistanceKm
      ).filter((a) => !a.passed || a.overlapsNeighbor)
    ).toHaveLength(0);

    const plan12625 = resolveStitchPlanForTrain({ trainNumber: '12625', fromSearchOverlay: true })!;
    const stitched12625 = buildStitchedDatasetFromPlan({
      plan: plan12625,
      datasetsById: ds12511Map,
      baseDataset: ds12511Map['TVC-MAS'],
    })!;
    expect(stitched12625.stations[0]!.code).toBe('TVC');
    expect(stitched12625.stations[stitched12625.stations.length - 1]!.code).toBe('NDLS');
    expect(stitched12625.stations.some((s) => s.code === 'MAS')).toBe(false);
    expect(stitched12625.trains.some((t) => t.trainNumber === '12625')).toBe(true);

    // Manual selection on unrelated corridor (SA-ED-CBE) does not hijack into TVC-MAS
    expect(
      resolveStitchPlanForTrain({
        trainNumber: '12512',
        baseCorridorId: 'SA-ED-CBE',
        fromSearchOverlay: false,
      })
    ).toBeNull();
  });

  it('resolves curated trunk stitch plans for 12507/12508 & 12509/12510, suppresses false HWH terminus flips, and auto-chains 15227/15905/13351 using new connectors', () => {
    expect(TERMINUS_THROAT_HINTS.HWH).toBeUndefined();
    expect(inferMidCorridorTerminusEnds(['KGP', 'HWH', 'BWN']).HWH).toBeUndefined();
    expect(inferMidCorridorTerminusEnds(['SRC', 'HWH', 'BHP']).HWH).toBeUndefined();

    for (const [num, expectedSegments, masEnd] of [
      ['12507', 4, 'START'],
      ['12508', 4, 'END'],
      ['12509', 3, 'START'],
      ['12510', 3, 'END'],
    ] as const) {
      const plan = resolveStitchPlanForTrain({ trainNumber: num, fromSearchOverlay: true });
      expect(plan, `Missing curated plan for ${num}`).not.toBeNull();
      expect(plan!.isCurated).toBe(true);
      expect(plan!.segmentSpecs).toHaveLength(expectedSegments);
      expect(plan!.terminusEndByCode.MAS).toBe(masEnd);
      expect(plan!.terminusEndByCode.HWH).toBeUndefined();
    }

    const sbcMas = rawDataset as CorridorDataset;
    const stitched12509 = buildStitchedDatasetFromPlan({
      plan: resolveStitchPlanForTrain({ trainNumber: '12509', fromSearchOverlay: true })!,
      datasetsById: {
        'SBC-MAS': sbcMas,
        'HWH-MAS': hwhMasRaw as CorridorDataset,
        'HWH-GHY': hwhGhyRaw as CorridorDataset,
      },
      baseDataset: sbcMas,
    })!;
    expect(stitched12509.stations[0]!.code).toBe('SBC');
    expect(stitched12509.stations[stitched12509.stations.length - 1]!.code).toBe('GHY');
    expect(stitched12509.stations.find((s) => s.code === 'MAS')?.terminusEnd).toBe('START');
    expect(stitched12509.stations.find((s) => s.code === 'HWH')?.isTerminus).toBeUndefined();

    // New connectors YPR-KJM, ADRA-ASN, and RGDA-VZM unlock full DP chains for 15227, 15905, and 13351
    const plan15227 = planCorridorChainForStops(
      ['YPR', 'KJM', 'KPD', 'MAS', 'VSKP', 'PSA', 'KUR', 'CTC', 'BLS', 'HWH', 'MLDT', 'KNE', 'KIR', 'BJU', 'MFP'],
      { trainNumber: '15227', baseCorridorId: 'SBC-MAS' }
    );
    expect(plan15227).not.toBeNull();
    expect(plan15227!.segmentSpecs[0]!.corridorId).toBe('YPR-KJM');
    expect(plan15227!.terminusEndByCode.MAS).toBe('START');
    expect(plan15227!.terminusEndByCode.HWH).toBeUndefined();

    const plan15905 = planCorridorChainForStops(
      ['CAPE', 'TVC', 'CBE', 'JTJ', 'NLR', 'VZM', 'PSA', 'KUR', 'CTC', 'BLS', 'KGP', 'MDN', 'ADRA', 'ASN', 'DGR', 'BWN', 'RPH', 'NJP', 'GHY', 'LMG', 'DBRG'],
      { trainNumber: '15905', baseCorridorId: 'TVC-NCJ-CAPE' }
    );
    expect(plan15905).not.toBeNull();
    expect(plan15905!.segmentSpecs.some((s) => s.corridorId === 'ADRA-ASN')).toBe(true);

    const plan13351 = planCorridorChainForStops(
      ['DHN', 'BKSC', 'CRP', 'ROU', 'JSG', 'SBP', 'TIG', 'RGDA', 'VZM', 'VSKP', 'RJY', 'BZA', 'OGL', 'GDR', 'MAS', 'KPD', 'SA', 'TCR', 'ERS', 'ALLP'],
      { trainNumber: '13351', baseCorridorId: 'MAS-GDR' }
    );
    expect(plan13351).not.toBeNull();
    expect(plan13351!.segmentSpecs.some((s) => s.corridorId === 'RGDA-VZM')).toBe(true);
    expect(plan13351!.terminusEndByCode.MAS).toBe('END');
  });
});
