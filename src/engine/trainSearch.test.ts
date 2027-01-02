import { describe, expect, it, vi } from 'vitest';
import msVmRaw from '../../public/data/corridors/ms-vm.json';
import csmtKynPuneRaw from '../../public/data/corridors/csmt-kyn-pune.json';
import csmtPuneRaw from '../../public/data/corridors/csmt-pune.json';
import pnqSurRaw from '../../public/data/corridors/pnq-sur.json';
import puneDdSurRaw from '../../public/data/corridors/pune-dd-sur.json';
import surGtlRaw from '../../public/data/corridors/sur-gtl.json';
import ruHxGtlRaw from '../../public/data/corridors/ru-hx-gtl.json';
import masCsmtRaw from '../../public/data/corridors/mas-csmt.json';
import {
  clearInFlightLiveTrainLookups,
  formatTrainNotFoundMessage,
  lookupLiveTrainByFiveDigitNumber,
  resolveTrainTabFallbackMatches,
} from '../components/TrainSearchBar';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import hybMasRawDataset from '../../public/data/corridors/hyb-mas.json';
import tbmSpeRawDataset from '../../public/data/corridors/tbm-spe.json';
import gdrOglRawDataset from '../../public/data/corridors/gdr-ogl.json';
import bzaGntNdkdRaw from '../../public/data/corridors/bza-gnt-ndkd.json';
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
import kynNkMmrBslRaw from '../../public/data/corridors/kyn-nk-mmr-bsl.json';
import kkdeJhlRaw from '../../public/data/corridors/kkde-jhl.json';
import ldhDuiJhlRaw from '../../public/data/corridors/ldh-dui-jhl.json';
import ndlsJatRaw from '../../public/data/corridors/ndls-jat.json';
import ptkKthuJatRaw from '../../public/data/corridors/ptk-kthu-jat.json';
import ptkcKthuJatSvdkRaw from '../../public/data/corridors/ptkc-kthu-jat-svdk.json';
import rokJindNrwRaw from '../../public/data/corridors/rok-jind-nrw.json';
import puneNdlsRaw from '../../public/data/corridors/pune-ndls.json';
import etPpiJbpRaw from '../../public/data/corridors/et-ppi-jbp.json';
import jbpKteSgrlRaw from '../../public/data/corridors/jbp-kte-sgrl.json';
import kteStaRewaRaw from '../../public/data/corridors/kte-sta-rewa.json';
import dduMzpPryjRaw from '../../public/data/corridors/ddu-mzp-pryj.json';
import dduBsbLkoRaw from '../../public/data/corridors/ddu-bsb-lko.json';
import njpNbqGhyRaw from '../../public/data/corridors/njp-nbq-ghy.json';
import { buildJourneyTimelineStations } from '../components/JourneyTimeline';
import {
  buildCorridorCurve,
  computeCorridorJourneyTimeline,
  computeStationTrackLayout,
  auditCorridorStationClearances,
  sampleRouteAtKm,
} from './routeMath';
import { computeStationBerthUnitLimit, getTrainConsistSpec } from '../scene/TrainFleet';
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
import type { CorridorDataset, Station } from '../types/railway';
import {
  computeFleetTelemetry,
  createSimulationState,
  setTrainRunDayOffset,
} from './telemetrySim';
import {
  alignTrainModelToStitchedCorridor,
  buildRealMatchFromFleetLiveTakeover,
  buildRealTrainCorridorModel,
  buildRealTrainFromLiveOverride,
  buildStitchedDatasetFromPlan,
  CITY_STATE_STATION_ALIASES,
  ensureActiveOverlayTrainInDataset,
  extractStationMetaFromLiveOverride,
  formatClockTime,
  formatDurationMinutes,
  formatJourneyDateDisplay,
  formatRunningDaysBadge,
  getLegDepartureStatus,
  inferMidCorridorTerminusEnds,
  isLiveTrainEndpointConsistentWithLocal,
  isOverlayMatchingCorridor,
  mergeLiveMetadataIntoRealMatch,
  parseIsoDateToWeekday,
  parseOriginDestinationQuery,
  planCorridorChainForStops,
  RAPTI_SAGAR_12512_REQUIRED_CORRIDOR_IDS,
  resolveCorridorJunctionHandoff,
  resolveCorridorLoadSelectedTrain,
  resolveCorridorStationFocus,
  resolveFleetTrainWithLiveOverlay,
  resolveStationQueryCodes,
  resolveStitchPlanForTrain,
  resolveTrainRunMetadata,
  searchPanIndiaRoutes,
  searchRealTimetableRoutes,
  searchRealTrainsByQuery,
  searchTrainsBetweenStations,
  searchTrainsByQuery,
  shouldApplyLiveTakeoverHandoff,
  STITCH_TRAIN_PROFILES,
  stitchFull12512CorridorDataset,
  stitchOrderedCorridorChain,
  stitchTbmSpeWithHybMasDataset,
  stitchTvcnQlnWithTvcMasDataset,
  TERMINUS_THROAT_HINTS,
} from './trainSearch';
import {
  mergeCanvasTelemetryOverride,
  resolveDelayAdjustedTrainProgress,
  resolveLiveFeedStatusForTrain,
  resolvePreferredFleetActiveTrain,
} from './tripMetrics';
import type { LiveCorridorFeedResult } from '../services/liveRailFeed';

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

    // Intermediate on-route stop KVZ (bracketed between NLR and HYB in modelWithKvz) interpolates
    // directly onto the 3D track polyline with outsideCorridorMap: false (never snaps to HYB 0 km).
    const kvzFocus = resolveCorridorStationFocus('KVZ', hybMasCorridor.stations, modelWithKvz.stops);
    expect(kvzFocus.outsideCorridorMap).toBe(false);
    expect(kvzFocus.interpolatedOnTrack).toBe(true);
    expect(kvzFocus.focusDistanceKm).toBeGreaterThan(0);
    expect(kvzFocus.focusDistanceKm).toBeLessThan(
      hybMasCorridor.stations.find((s) => s.code === 'NLR')!.distanceKm
    );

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

    // Un-modeled intermediate stop (KVZ) swaps back to HYB-MAS and interpolates on-track (outsideCorridorMap: false)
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
      outsideCorridorMap: false,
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

    // Un-modeled intermediate stops along the stitched route span interpolate directly onto the 3D track
    const nypFocus = resolveCorridorStationFocus('NYP', stitched.stations, aligned.stops);
    expect(nypFocus.outsideCorridorMap).toBe(false);
    expect(nypFocus.interpolatedOnTrack).toBe(true);
    expect(nypFocus.focusDistanceKm).toBeGreaterThan(85.2);
    expect(nypFocus.focusDistanceKm).toBeLessThan(139.2);
    const kvzFocus = resolveCorridorStationFocus('KVZ', stitched.stations, aligned.stops);
    expect(kvzFocus.outsideCorridorMap).toBe(false);
    expect(kvzFocus.interpolatedOnTrack).toBe(true);
    expect(kvzFocus.focusDistanceKm).toBeGreaterThan(
      stitched.stations.find((s) => s.code === 'NLR')!.distanceKm
    );
    expect(kvzFocus.focusDistanceKm).toBeLessThan(
      stitched.stations.find((s) => s.code === 'OGL')!.distanceKm
    );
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

    // Clicking KVZ focuses KVZ directly; NYP interpolates smoothly on-track between SPE (85.2) and GDR (139.2)
    const kvzFocus = resolveCorridorStationFocus('KVZ', stitched.stations, aligned.stops);
    expect(kvzFocus).toEqual({
      focusStationCode: 'KVZ',
      outsideCorridorMap: false,
      requestedCode: 'KVZ',
    });
    const nypFocus = resolveCorridorStationFocus('NYP', stitched.stations, aligned.stops);
    expect(nypFocus.outsideCorridorMap).toBe(false);
    expect(nypFocus.interpolatedOnTrack).toBe(true);
    expect(nypFocus.focusDistanceKm).toBeGreaterThan(85.2);
    expect(nypFocus.focusDistanceKm).toBeLessThan(139.2);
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
    // Wayside HAD interpolates directly onto the 3D track between KYJ and AMPA (outsideCorridorMap: false)
    const hadFocus = resolveCorridorStationFocus('HAD', stitched.stations, full12512.stops);
    expect(hadFocus.outsideCorridorMap).toBe(false);
    expect(hadFocus.interpolatedOnTrack).toBe(true);
    expect(hadFocus.focusDistanceKm).toBeGreaterThan(
      stitched.stations.find((s) => s.code === 'KYJ')!.distanceKm
    );
    expect(hadFocus.focusDistanceKm).toBeLessThan(
      stitched.stations.find((s) => s.code === 'AMPA')!.distanceKm
    );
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
      ['DHN', 'CRP', 'BKSC', 'ROU', 'JSG', 'SBP', 'TIG', 'RGDA', 'VZM', 'VSKP', 'RJY', 'BZA', 'OGL', 'GDR', 'MAS', 'KPD', 'SA', 'TCR', 'ERS', 'ALLP'],
      { trainNumber: '13351', baseCorridorId: 'MAS-GDR' }
    );
    expect(plan13351).not.toBeNull();
    expect(plan13351!.segmentSpecs.some((s) => s.corridorId === 'RGDA-VZM')).toBe(true);
    expect(plan13351!.terminusEndByCode.MAS).toBe('END');
  });

  it('falls back to CORRIDOR_TRAIN_INDEX when realTrains.json has no match (22646 -> #341 TVCN-QLN) and formats train-specific empty state for 17238/22826/18042', () => {
    const sbcMas = rawDataset as CorridorDataset;
    const tvcnQln = tvcnQlnRawDataset as CorridorDataset;

    // 1) 22646 absent from realTrains.json -> falls back cleanly to #341 TVCN-QLN when viewing another corridor
    const fallback22646 = resolveTrainTabFallbackMatches({
      query: '22646',
      isRealTimetableActive: true,
      realDirectMatchCount: 0,
      trains: sbcMas.trains,
      corridorId: 'SBC-MAS',
    });
    expect(fallback22646.directMatches).toHaveLength(0);
    expect(fallback22646.crossCorridorMatches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          trainNumber: '22646',
          corridorId: 'TVCN-QLN',
        }),
      ])
    );

    // When already on TVCN-QLN, 22646 appears once in directMatches without duplicating in crossCorridorMatches
    const direct22646 = resolveTrainTabFallbackMatches({
      query: '22646',
      isRealTimetableActive: true,
      realDirectMatchCount: 0,
      trains: tvcnQln.trains,
      corridorId: 'TVCN-QLN',
    });
    expect(direct22646.directMatches.map((t) => t.trainNumber)).toEqual(['22646']);
    expect(direct22646.crossCorridorMatches).toHaveLength(0);

    // 2) When realDirectTrainMatches already has results, corridor fallback returns empty to avoid duplicates
    const suppressedWhenRealFound = resolveTrainTabFallbackMatches({
      query: '12623',
      isRealTimetableActive: true,
      realDirectMatchCount: 1,
      trains: (tvcMasRawDataset as CorridorDataset).trains,
      corridorId: 'TVC-MAS',
    });
    expect(suppressedWhenRealFound.directMatches).toHaveLength(0);
    expect(suppressedWhenRealFound.crossCorridorMatches).toHaveLength(0);

    // 3) Missing trains (17238, 22826, 18042) produce empty fallback matches and train-specific empty-state text
    for (const missingNum of ['17238', '22826', '18042']) {
      const res = resolveTrainTabFallbackMatches({
        query: missingNum,
        isRealTimetableActive: true,
        realDirectMatchCount: 0,
        trains: sbcMas.trains,
        corridorId: 'SBC-MAS',
      });
      expect(res.directMatches).toHaveLength(0);
      expect(res.crossCorridorMatches).toHaveLength(0);
      expect(formatTrainNotFoundMessage(missingNum)).toBe(
        `Train "${missingNum}" isn't in the offline timetable yet.`
      );
    }
  });

  it('stitches 12603 (MAS -> HYB) and 12604 (HYB -> MAS) monotonically without U-turns, hub detours, or interleaved timelines', () => {
    const train12603: RealTrain = {
      number: '12603',
      name: 'Chennai - Hyderabad Express',
      type: 'SF',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      stops: [
        ['MAS', null, '16:45', 0, 0],
        ['SPE', '17:59', '18:00', 68, 0],
        ['NYP', '18:24', '18:25', 91, 0],
        ['GDR', '19:15', '19:18', 138, 0],
        ['NLR', '19:44', '19:45', 164, 0],
        ['BTTR', '20:14', '20:15', 192, 0],
        ['KVZ', '20:29', '20:30', 205, 0],
        ['SKM', '20:54', '20:55', 228, 0],
        ['OGL', '21:26', '21:27', 258, 0],
        ['CLX', '22:02', '22:03', 291, 0],
        ['BPP', '22:14', '22:15', 302, 0],
        ['NDO', '22:32', '22:33', 318, 0],
        ['TEL', '23:20', '23:22', 362, 0],
        ['GNT', '23:50', '00:10', 390, 0],
        ['SAP', '00:50', '00:51', 445, 1],
        ['PGRL', '01:16', '01:17', 468, 1],
        ['NDKD', '01:40', '01:41', 490, 1],
        ['VNUP', '01:57', '01:58', 506, 1],
        ['MRGA', '02:20', '02:21', 527, 1],
        ['NLDA', '02:50', '02:51', 555, 1],
        ['SC', '05:15', '05:20', 688, 1],
        ['HYB', '05:45', null, 715, 1],
      ],
    };
    const train12604: RealTrain = {
      number: '12604',
      name: 'Hyderabad - Chennai Express',
      type: 'SF',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      stops: [
        ['HYB', null, '16:55', 0, 0],
        ['SC', '17:15', '17:20', 18, 0],
        ['NLDA', '18:59', '19:00', 114, 0],
        ['MRGA', '19:30', '19:31', 142, 0],
        ['NDKD', '20:10', '20:11', 179, 0],
        ['PGRL', '20:35', '20:36', 202, 0],
        ['SAP', '21:05', '21:06', 229, 0],
        ['GNT', '22:00', '22:10', 280, 0],
        ['TEL', '22:45', '22:47', 321, 0],
        ['NDO', '23:12', '23:13', 346, 0],
        ['BPP', '23:31', '23:32', 363, 0],
        ['CLX', '23:44', '23:45', 375, 0],
        ['OGL', '00:20', '00:22', 408, 1],
        ['SKM', '00:50', '00:51', 436, 1],
        ['KVZ', '01:15', '01:16', 459, 1],
        ['BTTR', '01:30', '01:31', 473, 1],
        ['NLR', '02:04', '02:05', 504, 1],
        ['GDR', '03:00', '03:05', 555, 1],
        ['NYP', '03:39', '03:40', 591, 1],
        ['SPE', '04:04', '04:05', 614, 1],
        ['MAS', '05:55', null, 715, 1],
      ],
    };

    const expectedOrder = ['MAS', 'SPE', 'GDR', 'NLR', 'OGL', 'TEL', 'GNT', 'HYB'];

    // 1) Auto-stitching 12603 and 12604 produces clean revisit-free chains (no Vikarabad / coastal U-turns)
    const plan12603 = planCorridorChainForStops(train12603.stops, {
      trainNumber: '12603',
      baseCorridorId: 'HYB-MAS',
    });
    expect(plan12603).not.toBeNull();
    expect(plan12603!.segmentSpecs[0]!.fromCode).toBe('MAS');
    expect(plan12603!.segmentSpecs[plan12603!.segmentSpecs.length - 1]!.toCode).toBe('HYB');

    const plan12604 = planCorridorChainForStops(train12604.stops, {
      trainNumber: '12604',
      baseCorridorId: 'HYB-MAS',
    });
    expect(plan12604).not.toBeNull();
    expect(plan12604!.segmentSpecs[0]!.fromCode).toBe('HYB');
    expect(plan12604!.segmentSpecs[plan12604!.segmentSpecs.length - 1]!.toCode).toBe('MAS');
    // Must not take the 144 km HYB -> VKB -> SC hub-bridge detour
    expect(plan12604!.segmentSpecs.some((s) => s.toCode === 'VKB' || s.fromCode === 'VKB')).toBe(
      false
    );

    const ds12603Map: Record<string, CorridorDataset> = {
      'MAS-GDR': masGdrRaw as CorridorDataset,
      'GDR-OGL': gdrOglRawDataset as CorridorDataset,
      'OGL-BZA': oglBzaRaw as CorridorDataset,
      'HYB-MAS': hybMasRawDataset as CorridorDataset,
      'BZA-GNT-NDKD': bzaGntNdkdRaw as CorridorDataset,
    };
    const match12603 = searchRealTimetableRoutes([train12603], 'MAS', 'HYB').directMatches[0]!;
    expect(match12603).toBeDefined();
    const stitched12603 = buildStitchedDatasetFromPlan({
      plan: plan12603!,
      datasetsById: ds12603Map,
      baseDataset: ds12603Map['HYB-MAS'],
      overlayMatch: match12603,
    });
    expect(stitched12603).not.toBeNull();
    expect(stitched12603!.stations[0]!.code).toBe('MAS');
    expect(stitched12603!.stations[stitched12603!.stations.length - 1]!.code).toBe('HYB');
    // Zero duplicate station codes and strictly increasing station distances
    const uniqueStitchedCodes = new Set(stitched12603!.stations.map((s) => s.code));
    expect(uniqueStitchedCodes.size).toBe(stitched12603!.stations.length);
    for (let i = 1; i < stitched12603!.stations.length; i++) {
      expect(stitched12603!.stations[i]!.distanceKm).toBeGreaterThan(
        stitched12603!.stations[i - 1]!.distanceKm
      );
    }

    // Aligned train model & JourneyTimeline stay strictly ordered MAS -> SPE -> GDR -> NLR -> OGL -> TEL -> GNT -> HYB
    const aligned12603 = stitched12603!.trains.find((t) => t.trainNumber === '12603')!;
    expect(aligned12603).toBeDefined();
    for (let i = 1; i < aligned12603.stops.length; i++) {
      expect(aligned12603.stops[i]!.distanceKm).toBeGreaterThanOrEqual(
        aligned12603.stops[i - 1]!.distanceKm
      );
    }
    const timelineStations = buildJourneyTimelineStations(
      aligned12603,
      stitched12603!.stations,
      true
    );
    const timeline = computeCorridorJourneyTimeline(
      aligned12603,
      timelineStations,
      150,
      0,
      20 * 60
    );
    const timelineCodes = timeline.map((row) => row.stationCode);
    const tlIndices = expectedOrder.map((code) => timelineCodes.indexOf(code));
    for (let i = 0; i < tlIndices.length; i++) {
      expect(tlIndices[i], `Missing ${expectedOrder[i]} in 12603 timeline`).toBeGreaterThanOrEqual(
        0
      );
      if (i > 0) {
        expect(tlIndices[i]!).toBeGreaterThan(tlIndices[i - 1]!);
      }
    }
  });

  it('rejects DP U-turn chains, hub-bridge backtracking loops, revisiting stitch specs, and non-monotonic anchor jumps', () => {
    // 1) Corrupted 12603-style anchor order (GNT ahead of SPE -> GDR -> NLR -> OGL -> TEL -> HYB) must NEVER produce the coastal U-turn loop
    const corruptedPlan = planCorridorChainForStops(
      ['GNT', 'SPE', 'NYP', 'GDR', 'NLR', 'BTTR', 'KVZ', 'SKM', 'OGL', 'CLX', 'BPP', 'NDO', 'TEL', 'NDKD', 'MRGA', 'NLDA', 'HYB'],
      { trainNumber: '12603', baseCorridorId: 'HYB-MAS' }
    );
    if (corruptedPlan) {
      // Must not backtrack south to SPE and U-turn back north through GDR/NLR/OGL/TEL
      expect(
        corruptedPlan.segmentSpecs.some((s) =>
          ['SPE', 'GDR', 'NLR', 'OGL', 'TEL'].includes(s.fromCode) ||
          ['SPE', 'GDR', 'NLR', 'OGL', 'TEL'].includes(s.toCode)
        )
      ).toBe(false);
    }

    // Pure backtracking coastal U-turn with no direct shortcut (GNT -> SPE -> GDR -> NLR -> OGL -> TEL) returns null
    const pureUturnPlan = planCorridorChainForStops(
      ['GNT', 'SPE', 'NYP', 'GDR', 'NLR', 'BTTR', 'KVZ', 'SKM', 'OGL', 'CLX', 'BPP', 'NDO', 'TEL'],
      { trainNumber: '12603', baseCorridorId: 'HYB-MAS' }
    );
    expect(pureUturnPlan).toBeNull();

    // 2) Hub-bridge backtracking via phantom stub-end terminus (e.g., 11058 ending at DR via TNA -> phantom CSMT -> DR) must be rejected
    const phantomCsmtBridgePlan = planCorridorChainForStops(
      [
        ['BSL', null, '18:00', 0, 0],
        ['KYN', '22:00', '22:05', 390, 0],
        ['TNA', '22:25', '22:27', 410, 0],
        ['DR', '22:55', null, 434, 0],
      ],
      { trainNumber: '11058' }
    );
    expect(phantomCsmtBridgePlan).toBeNull();

    // 3) stitchOrderedCorridorChain directly rejects segment specs that fold back onto already-visited stations
    const foldedChain = stitchOrderedCorridorChain({
      corridorId: 'HYB-MAS',
      corridorName: 'Folded Coastal U-turn',
      zones: ['SCR', 'SR'],
      segmentSpecs: [
        { corridorId: 'HYB-MAS', fromCode: 'GNT', toCode: 'SPE' },
        { corridorId: 'MAS-GDR', fromCode: 'SPE', toCode: 'GDR' },
        { corridorId: 'GDR-OGL', fromCode: 'GDR', toCode: 'OGL' },
      ],
      datasetsById: {
        'HYB-MAS': hybMasRawDataset as CorridorDataset,
        'MAS-GDR': masGdrRaw as CorridorDataset,
        'GDR-OGL': gdrOglRawDataset as CorridorDataset,
      },
    });
    expect(foldedChain).toBeNull();

    // 4) alignTrainModelToStitchedCorridor ignores a backwards out-of-order anchor instead of interleaving distances
    const ds12603Map: Record<string, CorridorDataset> = {
      'MAS-GDR': masGdrRaw as CorridorDataset,
      'GDR-OGL': gdrOglRawDataset as CorridorDataset,
      'OGL-BZA': oglBzaRaw as CorridorDataset,
      'HYB-MAS': hybMasRawDataset as CorridorDataset,
      'BZA-GNT-NDKD': bzaGntNdkdRaw as CorridorDataset,
    };
    const cleanStitched = stitchOrderedCorridorChain({
      corridorId: 'HYB-MAS',
      corridorName: 'MAS - HYB Clean',
      zones: ['SR', 'SCR'],
      segmentSpecs: [
        { corridorId: 'MAS-GDR', fromCode: 'MAS', toCode: 'GDR' },
        { corridorId: 'GDR-OGL', fromCode: 'GDR', toCode: 'OGL' },
        { corridorId: 'OGL-BZA', fromCode: 'OGL', toCode: 'TEL' },
        { corridorId: 'HYB-MAS', fromCode: 'TEL', toCode: 'GNT' },
        { corridorId: 'BZA-GNT-NDKD', fromCode: 'GNT', toCode: 'NDKD' },
        { corridorId: 'HYB-MAS', fromCode: 'NDKD', toCode: 'HYB' },
      ],
      datasetsById: ds12603Map,
    })!;
    expect(cleanStitched).not.toBeNull();

    const trainWithOutlier = {
      trainNumber: '99603',
      name: 'Synthetic Outlier Express',
      category: 'Mail/Express' as const,
      direction: 'DOWN' as const,
      stops: [
        { stationCode: 'MAS', distanceKm: 0, arr: null, dep: '16:45', haltMins: 0 },
        { stationCode: 'SPE', distanceKm: 68, arr: '17:59', dep: '18:00', haltMins: 1 },
        { stationCode: 'GDR', distanceKm: 138, arr: '19:15', dep: '19:18', haltMins: 3 },
        // Deliberately inject a backwards mid-route anchor (SPE at 86 km) after GDR (136 km)
        { stationCode: 'SPE', distanceKm: 200, arr: '20:00', dep: '20:01', haltMins: 1 },
        { stationCode: 'OGL', distanceKm: 258, arr: '21:26', dep: '21:27', haltMins: 1 },
        { stationCode: 'GNT', distanceKm: 390, arr: '23:50', dep: '00:10', haltMins: 20 },
        { stationCode: 'HYB', distanceKm: 715, arr: '05:45', dep: null, haltMins: 0 },
      ],
    };
    const alignedOutlier = alignTrainModelToStitchedCorridor(
      trainWithOutlier,
      cleanStitched.stations
    );
    // Distance must remain strictly non-decreasing across every stop (no backward jump from GDR@136 to SPE@86)
    for (let i = 1; i < alignedOutlier.stops.length; i++) {
      expect(alignedOutlier.stops[i]!.distanceKm).toBeGreaterThanOrEqual(
        alignedOutlier.stops[i - 1]!.distanceKm
      );
    }
  });

  it('overrides 12603 static metadata to live Charlapalli SF Express (MAS -> CHZ) and falls back cleanly when live stops are partial/offline', () => {
    const static12603: RealTrain = {
      number: '12603',
      name: 'Chennai - Hyderabad Express',
      type: 'SF',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      stops: [
        ['MAS', null, '16:45', 0, 0],
        ['SPE', '17:59', '18:00', 68, 0],
        ['GDR', '19:15', '19:18', 138, 0],
        ['NLR', '19:44', '19:45', 164, 0],
        ['OGL', '21:26', '21:27', 258, 0],
        ['TEL', '23:20', '23:22', 362, 0],
        ['GNT', '23:50', '00:10', 390, 0],
        ['NDKD', '01:40', '01:41', 490, 1],
        ['NLDA', '02:50', '02:51', 555, 1],
        ['HYB', '05:45', null, 715, 1],
      ],
    };
    const staticMatch = searchRealTrainsByQuery([static12603], '12603', {
      activeCorridorId: 'HYB-MAS',
    })[0]!;
    expect(staticMatch.name).toBe('Chennai - Hyderabad Express');
    expect(staticMatch.toCode).toBe('HYB');

    const liveFeed12603: LiveCorridorFeedResult = {
      source: 'LIVE CACHE',
      provider: 'RAILRADAR',
      syncedAtIso: '2027-01-01T23:00:00+05:30',
      cacheExpiresAtMs: Date.now() + 60_000,
      fromCache: false,
      trainOverrides: {
        '12603': {
          trainNumber: '12603',
          trainName: 'Charlapalli SF Express',
          trainType: 'Superfast Express',
          sourceCode: 'MAS',
          sourceName: 'MGR Chennai Central',
          destinationCode: 'CHZ',
          destinationName: 'Charlapalli',
          runningDays: [0, 1, 2, 3, 4, 5, 6],
          totalDistanceKm: 694.7,
          delayMins: 29,
          currentStationCode: 'GNT',
          stops: [
            { stationCode: 'MAS', stationName: 'MGR Chennai Central', scheduledDep: '16:45', distanceKm: 0, dayOffset: 0, platform: '3', lat: 13.083847, lng: 80.275512 },
            { stationCode: 'SPE', stationName: 'Sullurupeta', scheduledArr: '17:59', scheduledDep: '18:00', distanceKm: 83.2, dayOffset: 0 },
            { stationCode: 'GDR', stationName: 'Gudur Junction', scheduledArr: '19:15', scheduledDep: '19:18', distanceKm: 137.4, dayOffset: 0 },
            { stationCode: 'NLR', stationName: 'Nellore', scheduledArr: '19:44', scheduledDep: '19:45', distanceKm: 175.8, dayOffset: 0 },
            { stationCode: 'OGL', stationName: 'Ongole', scheduledArr: '21:26', scheduledDep: '21:27', distanceKm: 292.0, dayOffset: 0 },
            { stationCode: 'TEL', stationName: 'Tenali Junction', scheduledArr: '23:20', scheduledDep: '23:22', distanceKm: 396.3, dayOffset: 0 },
            { stationCode: 'GNT', stationName: 'Guntur Junction', scheduledArr: '23:50', scheduledDep: '00:10', distanceKm: 421.8, dayOffset: 0, platform: '1' },
            { stationCode: 'NDKD', stationName: 'Nadikude Junction', scheduledArr: '01:40', scheduledDep: '01:41', distanceKm: 517.2, dayOffset: 1 },
            { stationCode: 'NLDA', stationName: 'Nalgonda', scheduledArr: '02:50', scheduledDep: '02:51', distanceKm: 583.5, dayOffset: 1 },
            { stationCode: 'CHZ', stationName: 'Charlapalli', scheduledArr: '05:05', distanceKm: 694.7, dayOffset: 1, platform: '1', lat: 17.4577, lng: 78.6062 },
          ],
        },
      },
    };

    const resolvedLive = resolveLiveFeedStatusForTrain({
      trainNumber: '12603',
      liveFeedStatus: liveFeed12603,
    })!;
    expect(resolvedLive).not.toBeNull();
    expect(resolvedLive.trainName).toBe('Charlapalli SF Express');
    expect(resolvedLive.destinationCode).toBe('CHZ');
    expect(resolvedLive.destinationName).toBe('Charlapalli');
    expect(resolvedLive.runningDays).toEqual([0, 1, 2, 3, 4, 5, 6]);

    // buildRealTrainFromLiveOverride validates monotonic km & dayOffset
    const liveRealTrain = buildRealTrainFromLiveOverride(resolvedLive)!;
    expect(liveRealTrain).not.toBeNull();
    expect(liveRealTrain.name).toBe('Charlapalli SF Express');
    expect(liveRealTrain.stops[0]![0]).toBe('MAS');
    expect(liveRealTrain.stops[liveRealTrain.stops.length - 1]).toEqual([
      'CHZ',
      '05:05',
      null,
      694.7,
      1,
    ]);

    const liveStations = extractStationMetaFromLiveOverride(resolvedLive);
    expect(liveStations['CHZ']).toMatchObject({
      code: 'CHZ',
      name: 'Charlapalli',
      lat: 17.4577,
      lng: 78.6062,
    });

    // mergeLiveMetadataIntoRealMatch & buildRealTrainCorridorModel override name & destination to CHZ
    const mergedMatch = mergeLiveMetadataIntoRealMatch(staticMatch, resolvedLive, liveStations);
    expect(mergedMatch.name).toBe('Charlapalli SF Express');
    expect(mergedMatch.fromCode).toBe('MAS');
    expect(mergedMatch.toCode).toBe('CHZ');
    expect(mergedMatch.toName).toBe('Charlapalli');
    expect(mergedMatch.distanceKm).toBe(695);
    expect(mergedMatch.isLiveTimetable).toBe(true);

    const liveCorridorModel = buildRealTrainCorridorModel(mergedMatch, 704, resolvedLive);
    expect(liveCorridorModel.name).toBe('Charlapalli SF Express');
    expect(liveCorridorModel.stops[0]!.stationCode).toBe('MAS');
    expect(liveCorridorModel.stops[liveCorridorModel.stops.length - 1]!.stationCode).toBe('CHZ');
    expect(liveCorridorModel.stops[liveCorridorModel.stops.length - 1]!.platform).toBe(1);

    // Partial live payload (< 2 timed halts or no positive distance span) falls back cleanly to static realTrains stops
    expect(
      buildRealTrainFromLiveOverride({
        trainNumber: '12603',
        stops: [{ stationCode: 'GNT', delayMinutes: 29 }],
      })
    ).toBeNull();
    const fallbackModel = buildRealTrainCorridorModel(staticMatch, 704, {
      ...resolvedLive,
      stops: [{ stationCode: 'GNT', delayMinutes: 29 }],
      totalDistanceKm: undefined,
    });
    expect(fallbackModel.name).toBe('Charlapalli SF Express');
    expect(fallbackModel.stops[fallbackModel.stops.length - 1]!.stationCode).toBe('HYB');
  });

  it('fetches live timetables for missing 5-digit trains (17238, 22826, 18042) with deduplication and falls back cleanly on miss', async () => {
    clearInFlightLiveTrainLookups();

    const mockFeedsByTrain: Record<string, LiveCorridorFeedResult> = {
      '17238': {
        source: 'LIVE CACHE',
        provider: 'RAILRADAR',
        syncedAtIso: '2027-01-01T23:00:00+05:30',
        cacheExpiresAtMs: Date.now() + 60_000,
        fromCache: false,
        trainOverrides: {
          '17238': {
            trainNumber: '17238',
            trainName: 'Bitragunta MEMU Express',
            trainType: 'MEMU',
            sourceCode: 'MASS',
            sourceName: 'Chennai Central Suburban',
            destinationCode: 'BTTR',
            destinationName: 'Bitragunta',
            runningDays: [1, 2, 3, 4, 5],
            totalDistanceKm: 210.6,
            stops: [
              { stationCode: 'MASS', stationName: 'Chennai Central Suburban', scheduledDep: '16:30', distanceKm: 0, dayOffset: 0 },
              { stationCode: 'GPD', stationName: 'Gummidipundi', scheduledArr: '17:28', scheduledDep: '17:30', distanceKm: 47.4, dayOffset: 0 },
              { stationCode: 'SPE', stationName: 'Sullurupeta', scheduledArr: '18:09', scheduledDep: '18:10', distanceKm: 83.2, dayOffset: 0 },
              { stationCode: 'GDR', stationName: 'Gudur Junction', scheduledArr: '19:18', scheduledDep: '19:20', distanceKm: 137.4, dayOffset: 0 },
              { stationCode: 'NLR', stationName: 'Nellore', scheduledArr: '19:59', scheduledDep: '20:00', distanceKm: 175.8, dayOffset: 0 },
              { stationCode: 'BTTR', stationName: 'Bitragunta', scheduledArr: '20:55', distanceKm: 210.6, dayOffset: 0 },
            ],
          },
        },
      },
      '22826': {
        source: 'LIVE CACHE',
        provider: 'RAILRADAR',
        syncedAtIso: '2027-01-01T23:00:00+05:30',
        cacheExpiresAtMs: Date.now() + 60_000,
        fromCache: false,
        trainOverrides: {
          '22826': {
            trainNumber: '22826',
            trainName: 'Shalimar Weekly SF Express',
            trainType: 'Superfast Express',
            sourceCode: 'MAS',
            sourceName: 'MGR Chennai Central',
            destinationCode: 'SHM',
            destinationName: 'Shalimar',
            runningDays: [3],
            totalDistanceKm: 1660.4,
            stops: [
              { stationCode: 'MAS', stationName: 'MGR Chennai Central', scheduledDep: '19:50', distanceKm: 0, dayOffset: 0 },
              { stationCode: 'GDR', stationName: 'Gudur Junction', scheduledArr: '21:58', scheduledDep: '22:00', distanceKm: 137.4, dayOffset: 0 },
              { stationCode: 'BZA', stationName: 'Vijayawada Junction', scheduledArr: '02:00', scheduledDep: '02:10', distanceKm: 430.5, dayOffset: 1 },
              { stationCode: 'VSKP', stationName: 'Visakhapatnam', scheduledArr: '07:50', scheduledDep: '08:10', distanceKm: 780.4, dayOffset: 1 },
              { stationCode: 'BBS', stationName: 'Bhubaneswar', scheduledArr: '14:40', scheduledDep: '14:45', distanceKm: 1223.2, dayOffset: 1 },
              { stationCode: 'SHM', stationName: 'Shalimar', scheduledArr: '00:05', distanceKm: 1660.4, dayOffset: 2 },
            ],
          },
        },
      },
      '18042': {
        source: 'LIVE CACHE',
        provider: 'RAILRADAR',
        syncedAtIso: '2027-01-01T23:00:00+05:30',
        cacheExpiresAtMs: Date.now() + 60_000,
        fromCache: false,
        trainOverrides: {
          '18042': {
            trainNumber: '18042',
            trainName: 'Shalimar Express',
            trainType: 'Mail/Express',
            sourceCode: 'MAS',
            sourceName: 'MGR Chennai Central',
            destinationCode: 'SHM',
            destinationName: 'Shalimar',
            runningDays: [2],
            totalDistanceKm: 1645.2,
            stops: [
              { stationCode: 'MAS', stationName: 'MGR Chennai Central', scheduledDep: '18:45', distanceKm: 0, dayOffset: 0 },
              { stationCode: 'GDR', stationName: 'Gudur Junction', scheduledArr: '21:18', scheduledDep: '21:20', distanceKm: 137.4, dayOffset: 0 },
              { stationCode: 'BZA', stationName: 'Vijayawada Junction', scheduledArr: '02:20', scheduledDep: '02:30', distanceKm: 430.5, dayOffset: 1 },
              { stationCode: 'BBS', stationName: 'Bhubaneswar', scheduledArr: '17:00', scheduledDep: '17:05', distanceKm: 1210.0, dayOffset: 1 },
              { stationCode: 'SHM', stationName: 'Shalimar', scheduledArr: '04:00', distanceKm: 1645.2, dayOffset: 2 },
            ],
          },
        },
      },
    };

    const syncSpy = vi.fn(async ({ trainNumber }: { trainNumber: string }) => {
      await Promise.resolve();
      return (
        mockFeedsByTrain[trainNumber] ?? {
          source: 'SIMULATION' as const,
          provider: null,
          syncedAtIso: null,
          cacheExpiresAtMs: null,
          fromCache: false,
          reason: 'NO_MATCHING_DATA' as const,
          trainOverrides: {},
        }
      );
    });

    // Deduplication check: two concurrent lookups for 17238 fire only ONE sync call
    const [m17238a, m17238b] = await Promise.all([
      lookupLiveTrainByFiveDigitNumber({
        trainNumber: '17238',
        corridorId: 'SBC-MAS',
        syncTrainFn: syncSpy as unknown as Parameters<typeof lookupLiveTrainByFiveDigitNumber>[0]['syncTrainFn'],
        hasProvidersFn: () => true,
      }),
      lookupLiveTrainByFiveDigitNumber({
        trainNumber: '17238',
        corridorId: 'SBC-MAS',
        syncTrainFn: syncSpy as unknown as Parameters<typeof lookupLiveTrainByFiveDigitNumber>[0]['syncTrainFn'],
        hasProvidersFn: () => true,
      }),
    ]);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(m17238a).toHaveLength(1);
    expect(m17238b).toHaveLength(1);
    expect(m17238a[0]).toMatchObject({
      trainNumber: '17238',
      name: 'Bitragunta MEMU Express',
      fromCode: 'MASS',
      toCode: 'BTTR',
      runningDays: [1, 2, 3, 4, 5],
      isLiveTimetable: true,
    });

    const m22826 = await lookupLiveTrainByFiveDigitNumber({
      trainNumber: '22826',
      corridorId: 'SBC-MAS',
      syncTrainFn: syncSpy as unknown as Parameters<typeof lookupLiveTrainByFiveDigitNumber>[0]['syncTrainFn'],
      hasProvidersFn: () => true,
    });
    expect(m22826).toHaveLength(1);
    expect(m22826[0]).toMatchObject({
      trainNumber: '22826',
      name: 'Shalimar Weekly SF Express',
      fromCode: 'MAS',
      toCode: 'SHM',
      runningDays: [3],
      isLiveTimetable: true,
    });

    const m18042 = await lookupLiveTrainByFiveDigitNumber({
      trainNumber: '18042',
      corridorId: 'SBC-MAS',
      syncTrainFn: syncSpy as unknown as Parameters<typeof lookupLiveTrainByFiveDigitNumber>[0]['syncTrainFn'],
      hasProvidersFn: () => true,
    });
    expect(m18042).toHaveLength(1);
    expect(m18042[0]).toMatchObject({
      trainNumber: '18042',
      name: 'Shalimar Express',
      fromCode: 'MAS',
      toCode: 'SHM',
      runningDays: [2],
      isLiveTimetable: true,
    });

    // Live miss or non-5-digit query or unconfigured providers returns [] cleanly
    expect(
      await lookupLiveTrainByFiveDigitNumber({
        trainNumber: '99999',
        corridorId: 'SBC-MAS',
        syncTrainFn: syncSpy as unknown as Parameters<typeof lookupLiveTrainByFiveDigitNumber>[0]['syncTrainFn'],
        hasProvidersFn: () => true,
      })
    ).toEqual([]);
    expect(
      await lookupLiveTrainByFiveDigitNumber({
        trainNumber: 'Charminar',
        corridorId: 'SBC-MAS',
        syncTrainFn: syncSpy as unknown as Parameters<typeof lookupLiveTrainByFiveDigitNumber>[0]['syncTrainFn'],
        hasProvidersFn: () => true,
      })
    ).toEqual([]);
    expect(
      await lookupLiveTrainByFiveDigitNumber({
        trainNumber: '17238',
        corridorId: 'SBC-MAS',
        syncTrainFn: syncSpy as unknown as Parameters<typeof lookupLiveTrainByFiveDigitNumber>[0]['syncTrainFn'],
        hasProvidersFn: () => false,
      })
    ).toEqual([]);
  });

  it('aliases suburban/terminal stop codes (MASS -> MAS) for corridor distance anchoring while keeping MASS as the displayed station code', () => {
    const live17238: RealTrain = {
      number: '17238',
      name: 'Bitragunta MEMU Express',
      type: 'MEMU',
      runningDays: [1, 2, 3, 4, 5],
      stops: [
        ['MASS', null, '16:30', 0, 0],
        ['WCN', '16:49', '16:50', 11.6, 0],
        ['PON', '17:13', '17:15', 34.9, 0],
        ['GPD', '17:33', '17:35', 47.5, 0],
        ['SPE', '18:13', '18:15', 82.7, 0],
        ['NYP', '18:38', '18:40', 109.9, 0],
        ['GDR', '19:08', '19:10', 137.8, 0],
        ['VKT', '19:29', '19:30', 159.8, 0],
        ['NLR', '19:44', '19:45', 176.2, 0],
        ['BTTR', '20:55', null, 210.6, 0],
      ],
    };

    // 1) planCorridorChainForStops anchors MASS -> MAS so the stitched corridor starts at MAS (0 km), not PON
    const plan17238 = planCorridorChainForStops(live17238.stops, {
      trainNumber: '17238',
      baseCorridorId: 'MAS-GDR',
    });
    expect(plan17238).not.toBeNull();
    expect(plan17238!.segmentSpecs[0]).toEqual({
      corridorId: 'MAS-GDR',
      fromCode: 'MAS',
      toCode: 'GDR',
    });

    const masGdr = masGdrRaw as CorridorDataset;
    const gdrOgl = gdrOglRawDataset as CorridorDataset;
    const match17238 = searchRealTrainsByQuery([live17238], '17238', {
      activeCorridorId: 'MAS-GDR',
    })[0]!;
    expect(match17238.fromCode).toBe('MASS');

    // 2) Single-corridor alignment on MAS-GDR: MASS anchors to MAS (0 km), WCN interpolates strictly > 0 and < PON, PON at 41 km
    const singleAligned = buildRealTrainCorridorModel(
      match17238,
      masGdr.corridor.totalDistanceKm,
      null,
      masGdr.stations
    );
    expect(singleAligned.stops[0]!.stationCode).toBe('MASS');
    expect(singleAligned.stops[0]!.distanceKm).toBe(0);
    const wcnSingle = singleAligned.stops.find((s) => s.stationCode === 'WCN')!;
    const ponSingle = singleAligned.stops.find((s) => s.stationCode === 'PON')!;
    expect(wcnSingle.distanceKm).toBeGreaterThan(0);
    expect(wcnSingle.distanceKm).toBeLessThan(ponSingle.distanceKm);
    expect(ponSingle.distanceKm).toBe(41);

    // 3) Stitched MAS-GDR + GDR-OGL alignment preserves MASS code and strictly increasing distances across WCN, PON .. BTTR
    const stitched17238 = buildStitchedDatasetFromPlan({
      plan: plan17238!,
      datasetsById: { 'MAS-GDR': masGdr, 'GDR-OGL': gdrOgl },
      baseDataset: masGdr,
      overlayMatch: match17238,
    })!;
    expect(stitched17238).not.toBeNull();
    const alignedStitched = alignTrainModelToStitchedCorridor(
      buildRealTrainCorridorModel(match17238, stitched17238.corridor.totalDistanceKm),
      stitched17238.stations,
      live17238.stops
    );
    expect(alignedStitched.stops[0]!.stationCode).toBe('MASS');
    expect(alignedStitched.stops[0]!.distanceKm).toBe(0);
    const wcnStitched = alignedStitched.stops.find((s) => s.stationCode === 'WCN')!;
    const ponStitched = alignedStitched.stops.find((s) => s.stationCode === 'PON')!;
    expect(wcnStitched.distanceKm).toBeGreaterThan(0);
    expect(ponStitched.distanceKm).toBeGreaterThan(wcnStitched.distanceKm);
    for (let i = 1; i < alignedStitched.stops.length; i++) {
      expect(alignedStitched.stops[i]!.distanceKm).toBeGreaterThan(
        alignedStitched.stops[i - 1]!.distanceKm
      );
    }

    // Clicking MASS resolves directly to MAS on the 3D corridor while preserving requestedCode 'MASS'
    expect(resolveCorridorStationFocus('MASS', masGdr.stations, singleAligned.stops)).toEqual({
      focusStationCode: 'MAS',
      outsideCorridorMap: false,
      requestedCode: 'MASS',
    });
  });

  it('guards against reassigned train numbers (16325/20976) without blocking legitimate terminal shifts (12603/14708)', () => {
    // 1) Legitimate terminal shift & extension remain consistent
    expect(
      isLiveTrainEndpointConsistentWithLocal(
        ['MAS', 'SPE', 'GDR', 'NLR', 'OGL', 'GNT', 'NLDA', 'HYB'],
        {
          trainNumber: '12603',
          sourceCode: 'MAS',
          destinationCode: 'CHZ',
          stops: [
            { stationCode: 'MAS' },
            { stationCode: 'GDR' },
            { stationCode: 'NLR' },
            { stationCode: 'GNT' },
            { stationCode: 'CHZ' },
          ],
        }
      ).consistent
    ).toBe(true);
    expect(
      isLiveTrainEndpointConsistentWithLocal(
        ['BDTS', 'ST', 'BRC', 'ADI', 'ABR', 'JU', 'BKN'],
        {
          trainNumber: '14708',
          sourceCode: 'DDR',
          destinationCode: 'HMH',
          stops: [
            { stationCode: 'DDR' },
            { stationCode: 'ST' },
            { stationCode: 'BRC' },
            { stationCode: 'ADI' },
            { stationCode: 'ABR' },
            { stationCode: 'JU' },
            { stationCode: 'BKN' },
            { stationCode: 'HMH' },
          ],
        }
      ).consistent
    ).toBe(true);

    // 2) Reassigned number 16325 (static INDB->TVC Ahilyanagari vs live NIL->KTYM Kottayam Express)
    const static16325: RealTrain = {
      number: '16325',
      name: 'Ahilyanagari Express',
      type: 'Exp',
      runningDays: [0],
      stops: [
        ['INDB', null, '16:40', 0, 0],
        ['BPL', '21:30', '21:40', 260, 0],
        ['NGP', '04:05', '04:15', 650, 1],
        ['BZA', '15:10', '15:20', 1310, 1],
        ['MAS', '22:30', '22:50', 1740, 1],
        ['CBE', '06:30', '06:35', 2235, 2],
        ['TCR', '09:10', '09:13', 2380, 2],
        ['ERS', '10:55', '11:00', 2454, 2],
        ['TVC', '15:00', null, 2675, 2],
      ],
    };
    const static16325Match = searchRealTrainsByQuery([static16325], '16325', {
      activeCorridorId: 'TCR-AWY-ERS',
    })[0]!;

    const reassignedLive16325 = {
      trainNumber: '16325',
      trainName: 'Kottayam Express',
      trainType: 'Mail/Express',
      sourceCode: 'NIL',
      sourceName: 'Nilambur Road',
      destinationCode: 'KTYM',
      destinationName: 'Kottayam',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      totalDistanceKm: 235,
      journeyDate: '2027-01-02',
      delayMinutes: 0,
      delayMins: 0,
      fetchedAtIso: '2027-01-02T00:20:00+05:30',
      status: 'live' as const,
      source: 'live' as const,
      stops: [
        { stationCode: 'NIL', stationName: 'Nilambur Road', scheduledDep: '15:10', distanceKm: 0, dayOffset: 0 },
        { stationCode: 'SRR', stationName: 'Shoranur Jn', scheduledArr: '16:50', scheduledDep: '16:55', distanceKm: 66, dayOffset: 0 },
        { stationCode: 'TCR', stationName: 'Thrissur', scheduledArr: '17:35', scheduledDep: '17:38', distanceKm: 99, dayOffset: 0 },
        { stationCode: 'AWY', stationName: 'Aluva', scheduledArr: '18:25', scheduledDep: '18:27', distanceKm: 154, dayOffset: 0 },
        { stationCode: 'ERN', stationName: 'Ernakulam Town', scheduledArr: '18:55', scheduledDep: '19:00', distanceKm: 173, dayOffset: 0 },
        { stationCode: 'KTYM', stationName: 'Kottayam', scheduledArr: '20:20', distanceKm: 235, dayOffset: 0 },
      ],
    };

    expect(
      isLiveTrainEndpointConsistentWithLocal(
        static16325.stops.map((s) => s[0]),
        reassignedLive16325
      ).consistent
    ).toBe(false);

    // Full live stop list takes over reassigned 16325 cleanly (discarding stale INDB -> TVC stops)
    const merged16325Full = mergeLiveMetadataIntoRealMatch(static16325Match, reassignedLive16325);
    expect(merged16325Full.name).toBe('Kottayam Express');
    expect(merged16325Full.liveEndpointMismatch).toBe(false);
    expect(merged16325Full.fromCode).toBe('NIL');
    expect(merged16325Full.toCode).toBe('KTYM');

    const model16325Full = buildRealTrainCorridorModel(merged16325Full, 235, reassignedLive16325);
    expect(model16325Full.name).toBe('Kottayam Express');
    expect(model16325Full.stops[0]!.stationCode).toBe('NIL');
    expect(model16325Full.stops[model16325Full.stops.length - 1]!.stationCode).toBe('KTYM');

    // Partial live payload (missing full stop list) does NOT overwrite local name or INDB -> TVC stops
    const partialLive16325 = {
      ...reassignedLive16325,
      stops: [],
      totalDistanceKm: undefined,
    };
    const merged16325Partial = mergeLiveMetadataIntoRealMatch(static16325Match, partialLive16325);
    expect(merged16325Partial.name).toBe('Ahilyanagari Express');
    expect(merged16325Partial.liveEndpointMismatch).toBe(true);
    expect(merged16325Partial.liveReassignedRoute).toBe('NIL → KTYM');
    expect(merged16325Partial.liveMismatchWarning).toContain('16325');
    expect(merged16325Partial.fromCode).toBe('INDB');
    expect(merged16325Partial.toCode).toBe('TVC');

    const model16325Partial = buildRealTrainCorridorModel(
      merged16325Partial,
      923,
      partialLive16325
    );
    expect(model16325Partial.name).toBe('Ahilyanagari Express');
    expect(model16325Partial.stops[0]!.stationCode).toBe('INDB');
    expect(model16325Partial.stops[model16325Partial.stops.length - 1]!.stationCode).toBe('TVC');
  });

  it('replaces #341 local 2-station 20630 shuttle with full live Sabari SF Express (TVC -> SC incl. RU) when stops exist, and blocks partial live overlay when stops are missing', () => {
    const tvcnQln = tvcnQlnRawDataset as CorridorDataset;
    const local20630 = tvcnQln.trains.find((t) => t.trainNumber === '20630')!;
    expect(local20630).toBeDefined();
    expect(local20630.stops).toHaveLength(2);

    const live20630Full = {
      trainNumber: '20630',
      trainName: 'Sabari Superfast Express',
      trainType: 'Superfast Express',
      sourceCode: 'TVC',
      sourceName: 'Thiruvananthapuram Central',
      destinationCode: 'SC',
      destinationName: 'Secunderabad Jn',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      totalDistanceKm: 1560,
      journeyDate: '2027-01-01',
      delayMinutes: 35,
      delayMins: 35,
      currentStationCode: 'RU',
      currentStationName: 'Renigunta Jn',
      statusText: 'At RU · Delayed by 35 min',
      fetchedAtIso: '2027-01-02T00:45:00+05:30',
      status: 'live' as const,
      source: 'live' as const,
      stops: [
        { stationCode: 'TVC', stationName: 'Thiruvananthapuram Central', scheduledDep: '06:45', distanceKm: 0, dayOffset: 0 },
        { stationCode: 'QLN', stationName: 'Kollam Jn', scheduledArr: '07:45', scheduledDep: '07:48', distanceKm: 64, dayOffset: 0 },
        { stationCode: 'KYJ', stationName: 'Kayamkulam Jn', scheduledArr: '08:23', scheduledDep: '08:25', distanceKm: 105, dayOffset: 0 },
        { stationCode: 'ERS', stationName: 'Ernakulam Jn', scheduledArr: '10:40', scheduledDep: '10:45', distanceKm: 206, dayOffset: 0 },
        { stationCode: 'TCR', stationName: 'Thrissur', scheduledArr: '12:07', scheduledDep: '12:10', distanceKm: 280, dayOffset: 0 },
        { stationCode: 'PGT', stationName: 'Palakkad Jn', scheduledArr: '13:37', scheduledDep: '13:40', distanceKm: 357, dayOffset: 0 },
        { stationCode: 'CBE', stationName: 'Coimbatore Jn', scheduledArr: '15:02', scheduledDep: '15:05', distanceKm: 412, dayOffset: 0 },
        { stationCode: 'SA', stationName: 'Salem Jn', scheduledArr: '17:27', scheduledDep: '17:30', distanceKm: 576, dayOffset: 0 },
        { stationCode: 'KPD', stationName: 'Katpadi Jn', scheduledArr: '20:45', scheduledDep: '20:50', distanceKm: 790, dayOffset: 0 },
        { stationCode: 'TPTY', stationName: 'Tirupati', scheduledArr: '22:55', scheduledDep: '23:00', distanceKm: 894, dayOffset: 0 },
        { stationCode: 'RU', stationName: 'Renigunta Jn', scheduledArr: '23:20', scheduledDep: '23:25', distanceKm: 904, dayOffset: 0 },
        { stationCode: 'GDR', stationName: 'Gudur Jn', scheduledArr: '00:58', scheduledDep: '01:00', distanceKm: 988, dayOffset: 1 },
        { stationCode: 'NLR', stationName: 'Nellore', scheduledArr: '01:29', scheduledDep: '01:30', distanceKm: 1026, dayOffset: 1 },
        { stationCode: 'OGL', stationName: 'Ongole', scheduledArr: '03:09', scheduledDep: '03:10', distanceKm: 1143, dayOffset: 1 },
        { stationCode: 'GNT', stationName: 'Guntur Jn', scheduledArr: '05:35', scheduledDep: '05:45', distanceKm: 1270, dayOffset: 1 },
        { stationCode: 'NDKD', stationName: 'Nadikude Jn', scheduledArr: '07:15', scheduledDep: '07:16', distanceKm: 1365, dayOffset: 1 },
        { stationCode: 'SC', stationName: 'Secunderabad Jn', scheduledArr: '11:30', distanceKm: 1560, dayOffset: 1 },
      ],
    };

    // 1) With full live stop list: discards #341 2-station shuttle & Vande Bharat type, builds full TVC -> SC route including RU
    const fullRes = resolveFleetTrainWithLiveOverlay(
      local20630,
      live20630Full,
      tvcnQln.corridor.totalDistanceKm
    );
    expect(fullRes.replacedLocalStopsWithLive).toBe(true);
    expect(fullRes.liveMismatchBlocked).toBe(false);
    expect(fullRes.train.name).toBe('Sabari Superfast Express');
    expect(fullRes.train.category).toBe('Mail/Express');
    expect(fullRes.train.stops.length).toBe(live20630Full.stops.length);
    expect(fullRes.train.stops[0]!.stationCode).toBe('TVC');
    expect(fullRes.train.stops[fullRes.train.stops.length - 1]!.stationCode).toBe('SC');
    expect(fullRes.train.stops.some((s) => s.stationCode === 'RU')).toBe(true);

    // Corridor stitch resolves directly from full live stops (covering RU via RU-TPTY-KPD / GDR-RU)
    const stitch20630 = resolveStitchPlanForTrain({
      trainNumber: '20630',
      baseCorridorId: fullRes.mappedLiveCorridor?.corridorId ?? 'TVC-MAS',
      stops: fullRes.stitchStops,
      fromSearchOverlay: true,
    });
    expect(stitch20630).not.toBeNull();
    expect(
      stitch20630!.segmentSpecs.some((s) => s.fromCode === 'RU' || s.toCode === 'RU')
    ).toBe(true);

    // 2) With partial live payload missing stops: does NOT overlay Sabari name/delay onto #341's 2-station list
    const live20630Partial = {
      ...live20630Full,
      stops: [],
      totalDistanceKm: undefined,
    };
    const partialRes = resolveFleetTrainWithLiveOverlay(
      local20630,
      live20630Partial,
      tvcnQln.corridor.totalDistanceKm
    );
    expect(partialRes.replacedLocalStopsWithLive).toBe(false);
    expect(partialRes.liveMismatchBlocked).toBe(true);
    expect(partialRes.mismatchWarning).toContain('20630');
    expect(partialRes.train.name).toBe(local20630.name);
    expect(partialRes.train.category).toBe(local20630.category);
    expect(partialRes.train.stops).toEqual(local20630.stops);
  });

  it('re-stitches reassigned 11063 (live CSMT -> MS) off stale #116 MS-VM with direct coordinate polyline bridge and zero outside-#116 mismatch', () => {
    const msVmDataset = msVmRaw as CorridorDataset;

    // 1) Stale offline realTrains.json entry for 11063: Chennai Egmore -> Mettur Dam Slip (MS -> SA), mapped to #116 MS-VM
    const staleLocal11063: RealTrain = {
      number: '11063',
      name: 'CHENNAI EGMORE - METTUR DAM SLIP EXP',
      type: 'Exp',
      stops: [
        ['MS', null, '23:00', 0, 0],
        ['TBM', '23:24', '23:25', 18, 0],
        ['CGL', '23:53', '23:55', 40, 0],
        ['MLMR', '00:24', '00:25', 63, 1],
        ['TMV', '00:54', '00:55', 86, 1],
        ['VM', '01:30', '01:35', 113, 1],
        ['SA', '06:50', null, 353, 1],
      ],
    };

    const localMatch = searchRealTrainsByQuery([staleLocal11063], '11063')[0]!;
    expect(localMatch).toBeDefined();
    expect(localMatch.corridorId).toBe('MS-VM');

    // 2) Live RailRadar full stop list for 11063: Mumbai CSMT -> Chennai Egmore (CSMT -> DR -> KYN -> ... -> PER -> MS)
    const live11063Full = {
      trainNumber: '11063',
      trainName: 'Mumbai CSMT - Chennai Egmore Express',
      trainType: 'Mail/Express',
      sourceCode: 'CSMT',
      sourceName: 'Mumbai CSMT',
      destinationCode: 'MS',
      destinationName: 'Chennai Egmore',
      runningDays: [0, 1, 2, 3, 4, 5, 6],
      totalDistanceKm: 1284,
      journeyDate: '2027-01-01',
      delayMinutes: 12,
      delayMins: 12,
      currentStationCode: 'GTL',
      currentStationName: 'Guntakal Jn',
      statusText: 'At GTL · Delayed by 12 min',
      fetchedAtIso: '2027-01-02T01:45:00+05:30',
      status: 'live' as const,
      source: 'live' as const,
      stops: [
        { stationCode: 'CSMT', stationName: 'Mumbai CSMT', scheduledDep: '14:00', distanceKm: 0, dayOffset: 0, lat: 18.9398, lng: 72.8355 },
        { stationCode: 'DR', stationName: 'Dadar', scheduledArr: '14:12', scheduledDep: '14:15', distanceKm: 9, dayOffset: 0, lat: 19.0172, lng: 72.843 },
        { stationCode: 'KYN', stationName: 'Kalyan Jn', scheduledArr: '14:52', scheduledDep: '14:55', distanceKm: 54, dayOffset: 0, lat: 19.2347, lng: 73.1297 },
        { stationCode: 'LNL', stationName: 'Lonavala', scheduledArr: '16:28', scheduledDep: '16:30', distanceKm: 128, dayOffset: 0 },
        { stationCode: 'PUNE', stationName: 'Pune Jn', scheduledArr: '17:45', scheduledDep: '17:50', distanceKm: 192, dayOffset: 0 },
        { stationCode: 'DD', stationName: 'Daund Jn', scheduledArr: '19:03', scheduledDep: '19:05', distanceKm: 267, dayOffset: 0 },
        { stationCode: 'SUR', stationName: 'Solapur', scheduledArr: '21:55', scheduledDep: '22:00', distanceKm: 455, dayOffset: 0 },
        { stationCode: 'KLBG', stationName: 'Kalaburagi', scheduledArr: '23:32', scheduledDep: '23:35', distanceKm: 568, dayOffset: 0 },
        { stationCode: 'WADI', stationName: 'Wadi', scheduledArr: '00:25', scheduledDep: '00:30', distanceKm: 605, dayOffset: 1 },
        { stationCode: 'YG', stationName: 'Yadgir', scheduledArr: '01:08', scheduledDep: '01:10', distanceKm: 644, dayOffset: 1 },
        { stationCode: 'RC', stationName: 'Raichur', scheduledArr: '02:08', scheduledDep: '02:10', distanceKm: 713, dayOffset: 1 },
        { stationCode: 'AD', stationName: 'Adoni', scheduledArr: '03:18', scheduledDep: '03:20', distanceKm: 783, dayOffset: 1 },
        { stationCode: 'GTL', stationName: 'Guntakal Jn', scheduledArr: '04:20', scheduledDep: '04:25', distanceKm: 835, dayOffset: 1 },
        { stationCode: 'GY', stationName: 'Gooty', scheduledArr: '04:54', scheduledDep: '04:55', distanceKm: 864, dayOffset: 1 },
        { stationCode: 'TU', stationName: 'Tadipatri', scheduledArr: '05:24', scheduledDep: '05:25', distanceKm: 906, dayOffset: 1 },
        { stationCode: 'HX', stationName: 'Cuddapah', scheduledArr: '06:43', scheduledDep: '06:45', distanceKm: 980, dayOffset: 1 },
        { stationCode: 'RU', stationName: 'Renigunta Jn', scheduledArr: '09:05', scheduledDep: '09:10', distanceKm: 1143, dayOffset: 1 },
        { stationCode: 'AJJ', stationName: 'Arakkonam', scheduledArr: '10:18', scheduledDep: '10:20', distanceKm: 1210, dayOffset: 1 },
        { stationCode: 'PER', stationName: 'Perambur', scheduledArr: '11:08', scheduledDep: '11:10', distanceKm: 1273, dayOffset: 1, lat: 13.107, lng: 80.2445 },
        { stationCode: 'MS', stationName: 'Chennai Egmore', scheduledArr: '11:55', distanceKm: 1284, dayOffset: 1, lat: 13.0777, lng: 80.2602 },
      ],
    };

    // 3) Search-overlay takeover discards #116 MS-VM and flags liveFullRouteTakeover = true
    const merged11063 = mergeLiveMetadataIntoRealMatch(localMatch, live11063Full);
    expect(merged11063.liveFullRouteTakeover).toBe(true);
    expect(merged11063.corridorId).not.toBe('MS-VM');
    expect(merged11063.fromCode).toBe('CSMT');
    expect(merged11063.toCode).toBe('MS');
    expect(
      isOverlayMatchingCorridor({ corridorId: 'MS-VM', match: merged11063 }, merged11063.corridorId)
    ).toBe(true);

    // 4) Fleet-train takeover path ALSO discards stale #116 MS-VM (MS -> SA slip) completely
    const localFleet11063 = buildRealTrainCorridorModel(localMatch, msVmDataset.corridor.totalDistanceKm);
    const fleetRes = resolveFleetTrainWithLiveOverlay(
      localFleet11063,
      live11063Full,
      msVmDataset.corridor.totalDistanceKm
    );
    expect(fleetRes.replacedLocalStopsWithLive).toBe(true);
    expect(fleetRes.mappedLiveCorridor?.corridorId).not.toBe('MS-VM');
    const promotedOverlay = buildRealMatchFromFleetLiveTakeover(
      fleetRes,
      fleetRes.mappedLiveCorridor?.corridorId
    );
    expect(promotedOverlay?.liveFullRouteTakeover).toBe(true);
    expect(promotedOverlay?.corridorId).not.toBe('MS-VM');
    expect(promotedOverlay?.fromCode).toBe('CSMT');
    expect(promotedOverlay?.toCode).toBe('MS');

    // 5) Multi-corridor stitch plan discards stale #116 MS-VM, chains real CSMT -> ... -> PER corridors,
    //    and bridges the un-modeled PER -> MS leg with a direct coordinate polyline fallback
    const plan11063 = resolveStitchPlanForTrain({
      trainNumber: '11063',
      baseCorridorId: 'MS-VM', // even if stale baseCorridorId is passed, live takeover discards it
      stops: merged11063.realStops,
      overlayFromCode: merged11063.fromCode,
      fromSearchOverlay: true,
      isLiveFullRouteTakeover: true,
    });
    expect(plan11063).not.toBeNull();
    expect(plan11063!.baseCorridorId).not.toBe('MS-VM');
    expect(plan11063!.requiredCorridorIds).not.toContain('MS-VM');
    expect(plan11063!.segmentSpecs[0]?.fromCode).toBe('CSMT');
    expect(plan11063!.segmentSpecs[plan11063!.segmentSpecs.length - 1]?.toCode).toBe('MS');
    expect(
      plan11063!.segmentSpecs.some((s) => s.isDirectBridge && s.toCode === 'MS')
    ).toBe(true);

    // 6) Provide the real corridor datasets and build the stitched 3D dataset (passing stale msVmDataset as baseDataset to verify it is ignored)
    const datasetsById: Record<string, CorridorDataset> = {
      'CSMT-KYN-PUNE': csmtKynPuneRaw as CorridorDataset,
      'CSMT-PUNE': csmtPuneRaw as CorridorDataset,
      'PNQ-SUR': pnqSurRaw as CorridorDataset,
      'PUNE-DD-SUR': puneDdSurRaw as CorridorDataset,
      'SUR-GTL': surGtlRaw as CorridorDataset,
      'RU-HX-GTL': ruHxGtlRaw as CorridorDataset,
      'MAS-CSMT': masCsmtRaw as CorridorDataset,
      'SBC-MAS': rawDataset as CorridorDataset,
    };

    expect(plan11063!.requiredCorridorIds.filter((id) => !datasetsById[id])).toEqual([]);
    const stitched11063 = buildStitchedDatasetFromPlan({
      plan: plan11063!,
      datasetsById,
      baseDataset: msVmDataset,
      overlayMatch: merged11063,
      liveOverlay: live11063Full,
    });
    expect(stitched11063).not.toBeNull();
    expect(stitched11063!.corridor.id).not.toBe('MS-VM');
    expect(stitched11063!.corridor.id).toBe(plan11063!.baseCorridorId);
    expect(stitched11063!.stations[0]?.code).toBe('CSMT');
    expect(stitched11063!.stations[stitched11063!.stations.length - 1]?.code).toBe('MS');
    expect(stitched11063!.trains.some((t) => t.trainNumber === '12605')).toBe(false);
    expect(stitched11063!.trains[0]?.trainNumber).toBe('11063');

    // Strictly monotonic station distances & finite elevated waypoints all the way from CSMT to MS
    for (let i = 1; i < stitched11063!.stations.length; i++) {
      expect(stitched11063!.stations[i]!.distanceKm).toBeGreaterThan(
        stitched11063!.stations[i - 1]!.distanceKm
      );
    }
    expect(stitched11063!.corridor.waypoints.length).toBeGreaterThan(20);
    for (const wp of stitched11063!.corridor.waypoints) {
      expect(Number.isFinite(wp.worldX)).toBe(true);
      expect(Number.isFinite(wp.worldY)).toBe(true);
      expect(Number.isFinite(wp.worldZ)).toBe(true);
      expect(wp.worldY).toBeGreaterThanOrEqual(0.04);
    }

    // Both CSMT and MS (plus major intermediate hubs like PUNE, SUR, GTL, RU, AJJ) focus directly in 3D with ZERO outside-corridor mismatch
    for (const code of ['CSMT', 'KYN', 'PUNE', 'SUR', 'WADI', 'GTL', 'RU', 'AJJ', 'PER', 'MS']) {
      const focus = resolveCorridorStationFocus(
        code,
        stitched11063!.stations,
        stitched11063!.trains[0]!.stops
      );
      expect(focus.outsideCorridorMap, `${code} should be on the stitched 11063 3D map`).toBe(false);
      expect(focus.focusStationCode).toBe(code);
    }

    // 7) Post-handoff idempotency (Render 2): re-running mergeLiveMetadataIntoRealMatch on the handed-off
    //    overlay MUST preserve liveFullRouteTakeover=true so activeStitchPlan never collapses back to raw #109 RU-HX-GTL
    const mergedAfterHandoff = mergeLiveMetadataIntoRealMatch(
      { ...merged11063, corridorId: plan11063!.baseCorridorId },
      live11063Full
    );
    expect(mergedAfterHandoff.liveFullRouteTakeover).toBe(true);
    const planAfterHandoff = resolveStitchPlanForTrain({
      trainNumber: '11063',
      baseCorridorId: mergedAfterHandoff.corridorId,
      stops: mergedAfterHandoff.realStops,
      overlayFromCode: mergedAfterHandoff.fromCode,
      fromSearchOverlay: true,
      isLiveFullRouteTakeover: mergedAfterHandoff.liveFullRouteTakeover,
    });
    expect(planAfterHandoff).not.toBeNull();
    expect(planAfterHandoff!.segmentSpecs[0]?.fromCode).toBe('CSMT');
    expect(planAfterHandoff!.segmentSpecs[planAfterHandoff!.segmentSpecs.length - 1]?.toCode).toBe('MS');

    // 8) Spawn & Follow Train target: 11063 is promoted over local #109 trains (12793/12794) at CSMT (0.0 km) when PRE_DEPARTURE
    const preferredOnStitched = resolvePreferredFleetActiveTrain(
      stitched11063!.trains,
      '12793',
      '11063'
    );
    expect(preferredOnStitched?.trainNumber).toBe('11063');

    const satJan2PreDep = new Date('2027-01-01T19:45:00.000Z'); // 01:15 AM IST (before 14:00 CSMT dep)
    const preDepProg = resolveDelayAdjustedTrainProgress(
      stitched11063!.trains[0]!,
      75,
      0,
      stitched11063!.corridor.totalDistanceKm,
      live11063Full,
      { nowDate: satJan2PreDep, selectedRunDay: 0 }
    );
    expect(preDepProg.lifecycleState).toBe('PRE_DEPARTURE');
    expect(preDepProg.currentStationCode).toBe('CSMT');
    expect(preDepProg.currentKm).toBe(0);
    expect(preDepProg.status).toBe('HALTED');

    const canvasTel = mergeCanvasTelemetryOverride(
      {},
      preferredOnStitched?.trainNumber,
      stitched11063!.trains[0]!,
      {
        trainNumber: '11063',
        currentKm: preDepProg.currentKm,
        speedKmph: preDepProg.speedKmph,
        delayMins: preDepProg.delayMins,
        status: preDepProg.status,
        signalSource: 'SCHEDULE_INTERPOLATED',
        lastUpdated: '2026-01-01T00:00:00.000Z',
      }
    );
    expect(canvasTel['11063']?.currentKm).toBe(0);
    expect(canvasTel['11063']?.status).toBe('HALTED');

    // Even before stitched segments finish loading on raw #109 RU-HX-GTL, ensureActiveOverlayTrainInDataset
    // spawns 11063 at trains[0] so Follow Train targets 11063 instead of 12793 / 12794
    const ruHxGtl = ruHxGtlRaw as CorridorDataset;
    expect(ruHxGtl.trains.some((t) => t.trainNumber === '11063')).toBe(false);
    const ruWith11063 = ensureActiveOverlayTrainInDataset(
      ruHxGtl,
      stitched11063!.trains[0]!,
      mergedAfterHandoff.realStops
    );
    expect(ruWith11063.trains[0]?.trainNumber).toBe('11063');
    expect(resolvePreferredFleetActiveTrain(ruWith11063.trains, '12793', '11063')?.trainNumber).toBe(
      '11063'
    );
  });

  it('deduplicates -Slip variant rows (11063-Slip) when searching a base 5-digit train number (11063)', () => {
    const base11063: RealTrain = {
      number: '11063',
      name: 'CHENNAI EGMORE - METTUR DAM SLIP EXP',
      type: 'Exp',
      stops: [
        ['MS', null, '23:00', 0, 0],
        ['VM', '01:30', '01:35', 113, 1],
        ['SA', '06:50', null, 353, 1],
      ],
    };
    const slip11063: RealTrain = {
      number: '11063-Slip',
      name: 'Chennai Salem Express Slip',
      type: 'Exp',
      stops: [
        ['MS', null, '23:00', 0, 0],
        ['VM', '01:30', '01:35', 113, 1],
        ['MTDM', '08:05', null, 393, 1],
      ],
    };

    const hits = searchRealTrainsByQuery([base11063, slip11063], '11063');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.trainNumber).toBe('11063');
    expect(hits.some((m) => m.trainNumber.toLowerCase().includes('slip'))).toBe(false);

    // Explicit slip query still finds the slip variant if intentionally searched
    const explicitSlipHits = searchRealTrainsByQuery([base11063, slip11063], '11063-Slip');
    expect(explicitSlipHits.some((m) => m.trainNumber === '11063-Slip')).toBe(true);
  });

  it('auto-stitches and bridges regular selected trains beyond their base corridor (11067 LTT->KYN->...->BNRS on #171 and 16317 CAPE->...->AHH->LDH->...->SVDK on #20)', () => {
    // 1) 11067 LTT -> KYN -> ... -> BNRS (NOT a reassigned liveFullRouteTakeover train)
    const train11067Stops: [string, string | null, string | null, number, number][] = [
      ['LTT', null, '05:23', 0, 0],
      ['KYN', '06:00', '06:03', 40, 0],
      ['IGP', '07:50', '07:55', 137, 0],
      ['NK', '08:40', '08:45', 181, 0],
      ['MMR', '09:30', '09:35', 232, 0],
      ['BSL', '12:00', '12:05', 375, 0],
      ['ET', '16:15', '16:25', 625, 0],
      ['JBP', '20:00', '20:10', 844, 0],
      ['BSB', '04:30', '04:40', 1430, 1],
      ['BNRS', '05:10', null, 1438, 1],
    ];
    const plan11067 = resolveStitchPlanForTrain({
      trainNumber: '11067',
      baseCorridorId: 'KYN-NK-MMR-BSL',
      stops: train11067Stops,
      overlayFromCode: 'LTT',
      fromSearchOverlay: true,
    });
    expect(plan11067).not.toBeNull();
    expect(plan11067!.segmentSpecs[0]?.fromCode).toBe('LTT');
    expect(plan11067!.segmentSpecs[plan11067!.segmentSpecs.length - 1]?.toCode).toBe('BNRS');
    // LTT -> KYN bridged automatically with a direct coordinate polyline segment
    expect(plan11067!.segmentSpecs.some((s) => s.isDirectBridge && s.fromCode === 'LTT')).toBe(true);
    // KYN-NK-MMR-BSL included in the chain
    expect(plan11067!.requiredCorridorIds).toContain('KYN-NK-MMR-BSL');

    // Verify LTT -> KYN -> BSL builds cleanly and focuses directly on LTT without outside-#171 warning
    const kynSegment = plan11067!.segmentSpecs.find((s) => s.corridorId === 'KYN-NK-MMR-BSL');
    expect(kynSegment).toBeDefined();
    const stitchedLttHead = stitchOrderedCorridorChain({
      corridorId: 'KYN-NK-MMR-BSL',
      corridorName: 'LTT – BSL Test Stitch',
      zones: ['CR'],
      segmentSpecs: plan11067!.segmentSpecs.slice(0, 2),
      datasetsById: { 'KYN-NK-MMR-BSL': kynNkMmrBslRaw as CorridorDataset },
    });
    expect(stitchedLttHead).not.toBeNull();
    expect(stitchedLttHead!.stations[0]?.code).toBe('LTT');
    const lttFocus = resolveCorridorStationFocus('LTT', stitchedLttHead!.stations);
    expect(lttFocus.outsideCorridorMap).toBe(false);
    expect(lttFocus.focusStationCode).toBe('LTT');

    // 2) 16317 Himsagar Express (CAPE -> ... -> AHH -> LDH -> ... -> SVDK) on #20 MAS-NDLS
    const train16317Stops: [string, string | null, string | null, number, number][] = [
      ['CAPE', null, '14:15', 0, 0],
      ['TVC', '16:00', '16:05', 100, 0],
      ['GDR', '09:00', '09:05', 1116, 1],
      ['BZA', '13:30', '13:40', 1357, 1],
      ['WL', '16:30', '16:35', 1549, 1],
      ['BPQ', '20:30', '20:35', 1749, 1],
      ['NGP', '23:45', '23:55', 1918, 1],
      ['BPL', '06:00', '06:10', 2266, 2],
      ['GWL', '11:30', '11:35', 2584, 2],
      ['AGC', '13:20', '13:25', 2684, 2],
      ['NDLS', '17:00', '17:30', 2906, 2],
      ['ROK', '19:15', '19:17', 3110, 2],
      ['JIND', '20:05', '20:07', 3163, 2],
      ['JHL', '21:10', '21:12', 3241, 2],
      ['DUI', '22:15', '22:18', 3302, 2],
      ['AHH', '22:55', '22:57', 3350, 2],
      ['LDH', '23:50', '00:00', 3389, 2],
      ['JRC', '01:05', '01:10', 3450, 3],
      ['JAT', '06:00', '06:10', 3715, 3],
      ['SVDK', '07:55', null, 3793, 3],
    ];
    const plan16317 = resolveStitchPlanForTrain({
      trainNumber: '16317',
      baseCorridorId: 'MAS-NDLS',
      stops: train16317Stops,
      overlayFromCode: 'CAPE',
      fromSearchOverlay: true,
    });
    expect(plan16317).not.toBeNull();
    expect(plan16317!.segmentSpecs[0]?.fromCode).toBe('CAPE');
    expect(plan16317!.segmentSpecs[plan16317!.segmentSpecs.length - 1]?.toCode).toBe('SVDK');
    // AHH is connected via the real #LDH-DUI-JHL corridor instead of being left outside #20 MAS-NDLS
    expect(plan16317!.requiredCorridorIds).toContain('LDH-DUI-JHL');

    const northSpecs = plan16317!.segmentSpecs.filter((s) =>
      ['ROK-JIND-NRW', 'KKDE-JHL', 'LDH-DUI-JHL', 'NDLS-JAT', 'PTK-KTHU-JAT', 'PTKC-KTHU-JAT-SVDK'].includes(s.corridorId) ||
      s.fromCode === 'AHH' ||
      s.toCode === 'AHH' ||
      s.fromCode === 'SVDK' ||
      s.toCode === 'SVDK'
    );
    const stitchedNorth16317 = stitchOrderedCorridorChain({
      corridorId: 'MAS-NDLS',
      corridorName: '16317 Northern Span Test',
      zones: ['NR'],
      segmentSpecs: northSpecs,
      datasetsById: {
        'ROK-JIND-NRW': rokJindNrwRaw as CorridorDataset,
        'KKDE-JHL': kkdeJhlRaw as CorridorDataset,
        'LDH-DUI-JHL': ldhDuiJhlRaw as CorridorDataset,
        'NDLS-JAT': ndlsJatRaw as CorridorDataset,
        'PTK-KTHU-JAT': ptkKthuJatRaw as CorridorDataset,
        'PTKC-KTHU-JAT-SVDK': ptkcKthuJatSvdkRaw as CorridorDataset,
      },
    });
    expect(stitchedNorth16317).not.toBeNull();
    expect(stitchedNorth16317!.stations.some((s) => s.code === 'AHH')).toBe(true);
    const ahhFocus = resolveCorridorStationFocus('AHH', stitchedNorth16317!.stations);
    expect(ahhFocus.outsideCorridorMap).toBe(false);
    expect(ahhFocus.focusStationCode).toBe('AHH');
  });

  it('registers stitched intermediate stops (BAU, MKP), preserves BSB/BNRS terminal fan proportions, and prevents rake truncation on stitched 11067', () => {
    const train11067Stops: [string, string | null, string | null, number, number][] = [
      ['LTT', null, '05:23', 0, 0],
      ['TNA', '05:38', '05:40', 16, 0],
      ['KYN', '06:00', '06:03', 40, 0],
      ['IGP', '07:50', '07:55', 137, 0],
      ['NK', '08:40', '08:45', 181, 0],
      ['MMR', '09:30', '09:35', 232, 0],
      ['BSL', '12:00', '12:05', 375, 0],
      ['BAU', '13:18', '13:20', 427, 0],
      ['KNW', '14:30', '14:35', 491, 0],
      ['ET', '16:15', '16:25', 625, 0],
      ['PPI', '18:05', '18:07', 683, 0],
      ['NU', '19:20', '19:22', 750, 0],
      ['JBP', '20:00', '20:10', 844, 0],
      ['KTE', '22:25', '22:30', 916, 0],
      ['STA', '00:01', '00:10', 1001, 1],
      ['MKP', '01:50', '01:55', 1099, 1],
      ['PRYJ', '03:50', '04:15', 1206, 1],
      ['BSB', '08:15', '08:25', 1430, 1],
      ['BNRS', '08:55', null, 1438, 1],
    ];

    const plan11067 = resolveStitchPlanForTrain({
      trainNumber: '11067',
      baseCorridorId: 'KYN-NK-MMR-BSL',
      stops: train11067Stops,
      overlayFromCode: 'LTT',
      fromSearchOverlay: true,
      allowDirectBridge: true,
    });
    expect(plan11067).not.toBeNull();

    const datasetsById: Record<string, CorridorDataset> = {
      'CSMT-KYN-PUNE': csmtKynPuneRaw as CorridorDataset,
      'CSMT-PUNE': csmtPuneRaw as CorridorDataset,
      'KYN-NK-MMR-BSL': kynNkMmrBslRaw as CorridorDataset,
      'PUNE-NDLS': puneNdlsRaw as CorridorDataset,
      'ET-PPI-JBP': etPpiJbpRaw as CorridorDataset,
      'JBP-KTE-SGRL': jbpKteSgrlRaw as CorridorDataset,
      'KTE-STA-REWA': kteStaRewaRaw as CorridorDataset,
      'DDU-MZP-PRYJ': dduMzpPryjRaw as CorridorDataset,
      'DDU-BSB-LKO': dduBsbLkoRaw as CorridorDataset,
    };
    expect(plan11067!.requiredCorridorIds.filter((id) => !datasetsById[id])).toEqual([]);

    const realTrain11067: RealTrain = {
      number: '11067',
      name: 'LTT - BANARAS Express',
      type: 'Exp',
      runningDays: [3, 6],
      stops: train11067Stops,
    };
    const match11067 = searchRealTrainsByQuery([realTrain11067], '11067')[0]!;
    expect(match11067).toBeDefined();

    const stitched = buildStitchedDatasetFromPlan({
      plan: plan11067!,
      datasetsById,
      baseDataset: kynNkMmrBslRaw as CorridorDataset,
      overlayMatch: match11067,
    });
    expect(stitched).not.toBeNull();

    // 1. Intermediate stops BAU (between BSL & KNW) and MKP (between STA & PRYJ) are registered
    //    on the stitched 3D map and focus directly with outsideCorridorMap: false (no anchoring to BSL/STA).
    const stationOrder = stitched!.stations.map((s) => s.code);
    expect(stationOrder).toContain('BAU');
    expect(stationOrder).toContain('MKP');
    expect(stationOrder.indexOf('BSL')).toBeLessThan(stationOrder.indexOf('BAU'));
    expect(stationOrder.indexOf('BAU')).toBeLessThan(stationOrder.indexOf('KNW'));
    expect(stationOrder.indexOf('STA')).toBeLessThan(stationOrder.indexOf('MKP'));
    expect(stationOrder.indexOf('MKP')).toBeLessThan(stationOrder.indexOf('PRYJ'));

    for (const code of ['LTT', 'BSL', 'BAU', 'KNW', 'STA', 'MKP', 'PRYJ', 'ALD', 'BSB', 'BNRS']) {
      const focus = resolveCorridorStationFocus(
        code,
        stitched!.stations,
        stitched!.trains[0]?.stops
      );
      expect(focus.outsideCorridorMap, `${code} must focus directly on stitched 11067`).toBe(false);
    }

    // Strictly monotonic distances across the entire LTT -> BNRS stitched corridor
    for (let i = 1; i < stitched!.stations.length; i++) {
      expect(stitched!.stations[i]!.distanceKm).toBeGreaterThan(
        stitched!.stations[i - 1]!.distanceKm
      );
    }

    // 2. BSB (9 PF) and BNRS (8 PF) terminal fan proportions: unclamped aprons, gentle turnout throats,
    //    and healthy 3D world-space platform length along the curve (no collapsed narrow/short strips).
    const bsb = stitched!.stations.find((s) => s.code === 'BSB')!;
    const bnrs = stitched!.stations.find((s) => s.code === 'BNRS')!;
    expect(bsb).toBeDefined();
    expect(bnrs).toBeDefined();

    const totalKm = stitched!.corridor.totalDistanceKm;
    const bsbLayout = computeStationTrackLayout(bsb, totalKm, stitched!.stations);
    const bnrsLayout = computeStationTrackLayout(bnrs, totalKm, stitched!.stations);

    expect(bsbLayout.exitStartKm - bsbLayout.entryEndKm).toBeGreaterThanOrEqual(4.8);
    expect(bsbLayout.exitEndKm - bsbLayout.exitStartKm).toBeGreaterThanOrEqual(7.0);
    expect(bnrsLayout.exitStartKm - bnrsLayout.entryEndKm).toBeGreaterThanOrEqual(3.8);
    expect(bnrsLayout.entryEndKm - bnrsLayout.entryStartKm).toBeGreaterThanOrEqual(6.0);

    const curve = buildCorridorCurve(stitched!.corridor.waypoints);
    const bnrsStartPt = sampleRouteAtKm(curve, bnrsLayout.entryEndKm, totalKm).position;
    const bnrsEndPt = sampleRouteAtKm(curve, bnrsLayout.exitStartKm, totalKm).position;
    const bnrsApronWorldLen = Math.hypot(
      bnrsEndPt.x - bnrsStartPt.x,
      bnrsEndPt.z - bnrsStartPt.z
    );
    expect(bnrsApronWorldLen).toBeGreaterThanOrEqual(12.0);

    // 3. Preserves full 16-coach rake size across the stitched corridor (no tiny-rake shrinkage for 11067 or 12109)
    const wuPerKm = curve.getLength() / Math.max(1, totalKm);
    const mailSpec = getTrainConsistSpec('Mail/Express');
    const unitLimit = computeStationBerthUnitLimit(
      stitched!.stations,
      totalKm,
      wuPerKm,
      mailSpec
    );
    expect(unitLimit).toBe(mailSpec.totalUnits);
  });

  it('smooths the BSB -> BNRS stitched bridge with zero V-bend or hairpin reversal even on the 123° PCOI -> BSB -> BNRS live alignment', () => {
    // Live RailRadar 11067 alignment: ... -> STA -> MKP -> PCOI -> BSB -> BNRS
    // (PCOI -> BSB approaches ESE while raw BSB -> BNRS points SW — a 123.6° geographic turn)
    const livePcoi11067Stops: [string, string | null, string | null, number, number][] = [
      ['LTT', null, '05:23', 0, 0],
      ['TNA', '05:38', '05:40', 16, 0],
      ['KYN', '06:00', '06:03', 40, 0],
      ['IGP', '07:50', '07:55', 137, 0],
      ['NK', '08:40', '08:45', 181, 0],
      ['MMR', '09:30', '09:35', 232, 0],
      ['BSL', '12:00', '12:05', 375, 0],
      ['BAU', '13:18', '13:20', 427, 0],
      ['KNW', '14:30', '14:35', 491, 0],
      ['ET', '16:15', '16:25', 625, 0],
      ['PPI', '18:05', '18:07', 683, 0],
      ['NU', '19:20', '19:22', 750, 0],
      ['JBP', '20:00', '20:10', 844, 0],
      ['KTE', '22:25', '22:30', 916, 0],
      ['STA', '00:01', '00:10', 1001, 1],
      ['MKP', '01:50', '01:55', 1099, 1],
      ['PCOI', '03:50', '04:00', 1196, 1],
      ['BSB', '07:25', '07:35', 1335, 1],
      ['BNRS', '07:55', null, 1339, 1],
    ];

    const plan = resolveStitchPlanForTrain({
      trainNumber: '11067',
      baseCorridorId: 'KYN-NK-MMR-BSL',
      stops: livePcoi11067Stops,
      overlayFromCode: 'LTT',
      fromSearchOverlay: true,
      allowDirectBridge: true,
    });
    expect(plan).not.toBeNull();

    const datasetsById: Record<string, CorridorDataset> = {
      'CSMT-KYN-PUNE': csmtKynPuneRaw as CorridorDataset,
      'CSMT-PUNE': csmtPuneRaw as CorridorDataset,
      'KYN-NK-MMR-BSL': kynNkMmrBslRaw as CorridorDataset,
      'PUNE-NDLS': puneNdlsRaw as CorridorDataset,
      'ET-PPI-JBP': etPpiJbpRaw as CorridorDataset,
      'JBP-KTE-SGRL': jbpKteSgrlRaw as CorridorDataset,
      'KTE-STA-REWA': kteStaRewaRaw as CorridorDataset,
      'DDU-MZP-PRYJ': dduMzpPryjRaw as CorridorDataset,
      'DDU-BSB-LKO': dduBsbLkoRaw as CorridorDataset,
    };
    const match11067 = searchRealTrainsByQuery(
      [
        {
          number: '11067',
          name: 'Banaras LTT - BNRS EXP',
          type: 'Exp',
          stops: livePcoi11067Stops,
        },
      ],
      '11067'
    )[0]!;

    const stitched = buildStitchedDatasetFromPlan({
      plan: plan!,
      datasetsById,
      baseDataset: kynNkMmrBslRaw as CorridorDataset,
      overlayMatch: match11067,
    });
    expect(stitched).not.toBeNull();

    const bsb = stitched!.stations.find((s) => s.code === 'BSB')!;
    const bnrs = stitched!.stations.find((s) => s.code === 'BNRS')!;
    expect(bsb).toBeDefined();
    expect(bnrs).toBeDefined();
    expect(stitched!.stations.some((s) => s.code === 'PCOI')).toBe(true);
    expect(stitched!.stations.some((s) => s.code === 'MKP')).toBe(true);

    // Measure every consecutive waypoint segment turn angle across the BSB -> BNRS approach & curve
    const wps = stitched!.corridor.waypoints;
    let bsbWpIdx = 0;
    let bestBsbDist = Infinity;
    for (let i = 0; i < wps.length; i++) {
      const d = Math.hypot(wps[i]!.lat - bsb.lat!, wps[i]!.lng - bsb.lng!);
      if (d < bestBsbDist) {
        bestBsbDist = d;
        bsbWpIdx = i;
      }
    }

    let maxSegmentTurnDeg = 0;
    for (let i = Math.max(1, bsbWpIdx - 2); i < wps.length - 1; i++) {
      const prev = wps[i - 1]!;
      const curr = wps[i]!;
      const next = wps[i + 1]!;
      const v1x = curr.worldX - prev.worldX;
      const v1z = curr.worldZ - prev.worldZ;
      const v2x = next.worldX - curr.worldX;
      const v2z = next.worldZ - curr.worldZ;
      const l1 = Math.hypot(v1x, v1z);
      const l2 = Math.hypot(v2x, v2z);
      if (l1 > 1e-4 && l2 > 1e-4) {
        const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (l1 * l2)));
        const deg = (Math.acos(cosA) * 180) / Math.PI;
        if (deg > maxSegmentTurnDeg) maxSegmentTurnDeg = deg;
      }
    }
    // Smooth wide-radius circular arc keeps every step <= 10° (no 123° V-bend or sleeper overlap)
    expect(maxSegmentTurnDeg).toBeLessThanOrEqual(10);

    // Verify BSB and BNRS yards themselves sit on nearly straight tangents (<= 2° across their aprons)
    const curve = buildCorridorCurve(wps);
    const totalKm = stitched!.corridor.totalDistanceKm;
    for (const st of [bsb, bnrs]) {
      const lay = computeStationTrackLayout(st, totalKm, stitched!.stations);
      const tStart = sampleRouteAtKm(curve, lay.entryEndKm, totalKm).tangent;
      const tEnd = sampleRouteAtKm(curve, lay.exitStartKm, totalKm).tangent;
      const dot = Math.max(-1, Math.min(1, tStart.x * tEnd.x + tStart.z * tEnd.z));
      const yardBendDeg = (Math.acos(dot) * 180) / Math.PI;
      expect(yardBendDeg, `${st.code} platform apron must stay straight without pinching`).toBeLessThanOrEqual(3);
    }
  });

  it('splices close-in major junction DR (Dadar, 9.1 km from CSMT) on stitched 12109 Panchavati Express so DR focuses directly with outsideCorridorMap: false', () => {
    const train12109Stops: [string, string | null, string | null, number, number][] = [
      ['CSMT', null, '18:15', 0, 0],
      ['DR', '18:27', '18:29', 9.1, 0],
      ['KYN', '19:12', '19:15', 54, 0],
      ['KSRA', '20:13', '20:15', 112, 0],
      ['IGP', '20:48', '20:50', 145, 0],
      ['DVL', '21:23', '21:25', 178, 0],
      ['NK', '21:38', '21:40', 193, 0],
      ['NR', '22:08', '22:10', 221, 0],
      ['LS', '22:23', '22:25', 235, 0],
      ['MMR', '22:50', null, 261, 0],
    ];

    const plan12109 = resolveStitchPlanForTrain({
      trainNumber: '12109',
      baseCorridorId: 'KYN-NK-MMR-BSL',
      stops: train12109Stops,
      overlayFromCode: 'CSMT',
      fromSearchOverlay: true,
      allowDirectBridge: true,
    });
    expect(plan12109).not.toBeNull();

    const datasetsById: Record<string, CorridorDataset> = {
      'CSMT-KYN-PUNE': csmtKynPuneRaw as CorridorDataset,
      'CSMT-PUNE': csmtPuneRaw as CorridorDataset,
      'KYN-NK-MMR-BSL': kynNkMmrBslRaw as CorridorDataset,
    };
    const match12109 = searchRealTrainsByQuery(
      [
        {
          number: '12109',
          name: 'Panchavati Express',
          type: 'SF',
          stops: train12109Stops,
        },
      ],
      '12109'
    )[0]!;

    const stitched12109 = buildStitchedDatasetFromPlan({
      plan: plan12109!,
      datasetsById,
      baseDataset: kynNkMmrBslRaw as CorridorDataset,
      overlayMatch: match12109,
    });
    expect(stitched12109).not.toBeNull();

    const codes = stitched12109!.stations.map((s) => s.code);
    expect(codes[0]).toBe('CSMT');
    expect(codes).toContain('DR');
    expect(codes.indexOf('CSMT')).toBeLessThan(codes.indexOf('DR'));
    expect(codes.indexOf('DR')).toBeLessThan(codes.indexOf('KYN'));

    const drFocus = resolveCorridorStationFocus(
      'DR',
      stitched12109!.stations,
      stitched12109!.trains[0]?.stops
    );
    expect(drFocus.outsideCorridorMap).toBe(false);
    expect(drFocus.focusStationCode).toBe('DR');

    // Clearances remain clean (no overlap between CSMT 12 PF and spliced DR 2 PF)
    const clearances = auditCorridorStationClearances(
      stitched12109!.stations,
      stitched12109!.corridor.totalDistanceKm
    );
    expect(clearances.filter((c) => !c.passed || c.overlapsNeighbor)).toHaveLength(0);

    // CSMT 12-PF exit throat keeps full unstaggered/unpinched taper length (>= 10 km) and
    // straight departure heading (no sharp pinch or outer sleeper crowding right after CSMT apron)
    const totalKm12109 = stitched12109!.corridor.totalDistanceKm;
    const csmtStation = stitched12109!.stations[0]!;
    const drStation = stitched12109!.stations.find((s) => s.code === 'DR')!;
    const csmtLayout = computeStationTrackLayout(csmtStation, totalKm12109, stitched12109!.stations);
    expect(csmtLayout.exitEndKm - csmtLayout.exitStartKm).toBeGreaterThanOrEqual(10.0);

    const curve12109 = buildCorridorCurve(stitched12109!.corridor.waypoints);
    const sampleStepKm = 1.0;
    const checkEndKm = Math.min(totalKm12109, Math.max(csmtLayout.exitEndKm, drStation.distanceKm));
    let maxExitStepTurnDeg = 0;
    let prevTan = sampleRouteAtKm(curve12109, 0, totalKm12109).tangent;
    for (let km = sampleStepKm; km <= checkEndKm + 1e-4; km += sampleStepKm) {
      const curTan = sampleRouteAtKm(curve12109, Math.min(km, checkEndKm), totalKm12109).tangent;
      const dot = Math.max(-1, Math.min(1, prevTan.x * curTan.x + prevTan.z * curTan.z));
      const deg = (Math.acos(dot) * 180) / Math.PI;
      if (deg > maxExitStepTurnDeg) maxExitStepTurnDeg = deg;
      prevTan = curTan;
    }
    expect(maxExitStepTurnDeg).toBeLessThanOrEqual(3.0);

    // Total cumulative bend across CSMT's entire 12-PF apron + exit fan stays straight (<= 3°)
    const tanAtApron = sampleRouteAtKm(curve12109, csmtLayout.entryEndKm, totalKm12109).tangent;
    const tanAtThroatEnd = sampleRouteAtKm(curve12109, csmtLayout.exitEndKm, totalKm12109).tangent;
    const throatDot = Math.max(
      -1,
      Math.min(1, tanAtApron.x * tanAtThroatEnd.x + tanAtApron.z * tanAtThroatEnd.z)
    );
    expect((Math.acos(throatDot) * 180) / Math.PI).toBeLessThanOrEqual(3.0);
  });

  it('interpolates track focus globally with outsideCorridorMap: false for close-in stops (BNC 3.7 km on 12627) and un-modeled chords (DDCC 75.3 km on 11437) while reserving outsideCorridorMap: true for off-span stops', () => {
    // 1) Close-in stop BNC (3.7 km from SBC) on 12627 Karnataka Express without BNC in corridorStations
    const sbcGtlCorridorStations: Station[] = [
      { code: 'SBC', name: 'KSR Bengaluru', distanceKm: 0, isJunction: true, platforms: 10, lat: 12.9781, lng: 77.5713 },
      { code: 'YNK', name: 'Yelahanka Jn', distanceKm: 20, isJunction: true, platforms: 4, lat: 13.1007, lng: 77.5963 },
      { code: 'DMM', name: 'Dharmavaram Jn', distanceKm: 180, isJunction: true, platforms: 4, lat: 14.4139, lng: 77.7212 },
      { code: 'GTL', name: 'Guntakal Jn', distanceKm: 280, isJunction: true, platforms: 7, lat: 15.1756, lng: 77.3666 },
    ];
    const stops12627 = [
      { stationCode: 'SBC', distanceKm: 0 },
      { stationCode: 'BNC', distanceKm: 3.7 },
      { stationCode: 'YNK', distanceKm: 20 },
      { stationCode: 'DMM', distanceKm: 180 },
      { stationCode: 'GTL', distanceKm: 280 },
    ];
    const bncFocus = resolveCorridorStationFocus('BNC', sbcGtlCorridorStations, stops12627, {
      totalDistanceKm: 280,
    });
    expect(bncFocus.outsideCorridorMap).toBe(false);
    expect(bncFocus.interpolatedOnTrack).toBe(true);
    expect(bncFocus.focusDistanceKm).toBeCloseTo(3.7, 1);

    // 2) Un-modeled intermediate chord DDCC (75.3 km from PUNE) on 11437 without DDCC in corridorStations
    const puneNdls = puneNdlsRaw as CorridorDataset;
    const stops11437 = [
      { stationCode: 'PUNE', distanceKm: 0 },
      { stationCode: 'DDCC', distanceKm: 75.3 },
      { stationCode: 'ANG', distanceKm: 160 },
      { stationCode: 'MMR', distanceKm: 314 },
    ];
    const ddccFocus = resolveCorridorStationFocus('DDCC', puneNdls.stations, stops11437, {
      totalDistanceKm: puneNdls.corridor.totalDistanceKm,
    });
    expect(ddccFocus.outsideCorridorMap).toBe(false);
    expect(ddccFocus.interpolatedOnTrack).toBe(true);
    expect(ddccFocus.focusDistanceKm).toBeCloseTo(75.3, 1);

    // 3) Truly off-corridor stop with no matching route span or km coordinate still returns outsideCorridorMap: true
    const offSpanFocus = resolveCorridorStationFocus('ZZZZ', puneNdls.stations, stops11437, {
      totalDistanceKm: puneNdls.corridor.totalDistanceKm,
    });
    expect(offSpanFocus.outsideCorridorMap).toBe(true);
    expect(offSpanFocus.interpolatedOnTrack).toBeUndefined();
  });

  it('keeps searched train number locked (11437) against stale corridor defaults (20825 on #27 HWH-PUNE) during async live-search loads', () => {
    const hwhPuneTrains = [{ trainNumber: '20825' }, { trainNumber: '12129' }];

    // Case A: Corridor JSON finishes loading while user is searching / previewing 11437
    expect(
      resolveCorridorLoadSelectedTrain({
        loadedCorridorId: 'HWH-PUNE',
        loadedTrains: hwhPuneTrains,
        fallbackInitialTrainNumber: '20825',
        lockedSearchedTrainNumber: '11437',
      })
    ).toBe('11437');

    // Case B: User clicks live-resolved 11437 and switches to HWH-PUNE (not baked into hwh-pune.json)
    expect(
      resolveCorridorLoadSelectedTrain({
        loadedCorridorId: 'HWH-PUNE',
        loadedTrains: hwhPuneTrains,
        fallbackInitialTrainNumber: '20825',
        pendingSwitch: {
          corridorId: 'HWH-PUNE',
          trainNumber: '11437',
          preserveRequestedTrainNumber: true,
        },
        lockedSearchedTrainNumber: '11437',
      })
    ).toBe('11437');

    // Case C: Once unlocked (manual corridor switch or failed search), default corridor train applies normally
    expect(
      resolveCorridorLoadSelectedTrain({
        loadedCorridorId: 'HWH-PUNE',
        loadedTrains: hwhPuneTrains,
        fallbackInitialTrainNumber: '20825',
        lockedSearchedTrainNumber: null,
      })
    ).toBe('20825');
  });

  it('switches cleanly from an active stitched train (12109 on #171 KYN-NK-MMR-BSL) to a cross-corridor search result (22503 on #330 NJP-NBQ-GHY) without bouncing back to 12109', () => {
    const njpNbqGhy = njpNbqGhyRaw as CorridorDataset;
    // Confirm #330 NJP-NBQ-GHY exists, contains 22503, and surfaces in CORRIDOR_TRAIN_INDEX search from #171
    expect(njpNbqGhy.corridor.id).toBe('NJP-NBQ-GHY');
    expect(njpNbqGhy.trains.some((t) => t.trainNumber === '22503')).toBe(true);
    const crossHits = searchAllCorridorTrains('22503', 'KYN-NK-MMR-BSL');
    expect(crossHits.some((e) => e.trainNumber === '22503' && e.corridorId === 'NJP-NBQ-GHY')).toBe(
      true
    );

    // 1) While #330 NJP-NBQ-GHY is loading (dataset is still #171 KYN-NK-MMR-BSL and cached live
    //    12109 tries to trigger a fleet/overlay live takeover), the takeover handoff is suppressed.
    expect(
      shouldApplyLiveTakeoverHandoff({
        datasetCorridorId: 'KYN-NK-MMR-BSL',
        selectedCorridorId: 'NJP-NBQ-GHY',
        takeoverTrainNumber: '12109',
        pendingSwitch: { corridorId: 'NJP-NBQ-GHY', trainNumber: '22503' },
        lockedSearchedTrainNumber: '22503',
      })
    ).toBe(false);

    // Even if datasetCorridorId momentarily matches, a different pending/locked train blocks 12109 takeover
    expect(
      shouldApplyLiveTakeoverHandoff({
        datasetCorridorId: 'KYN-NK-MMR-BSL',
        selectedCorridorId: 'KYN-NK-MMR-BSL',
        takeoverTrainNumber: '12109',
        pendingSwitch: { corridorId: 'NJP-NBQ-GHY', trainNumber: '22503' },
        lockedSearchedTrainNumber: '22503',
      })
    ).toBe(false);

    // Legitimate live takeover on the active corridor with no conflicting switch still applies
    expect(
      shouldApplyLiveTakeoverHandoff({
        datasetCorridorId: 'MS-VM',
        selectedCorridorId: 'MS-VM',
        takeoverTrainNumber: '11063',
        pendingSwitch: null,
        lockedSearchedTrainNumber: '11063',
      })
    ).toBe(true);

    // 2) Once #330 NJP-NBQ-GHY finishes loading, selected train resolves cleanly to 22503 (never 12109)
    expect(
      resolveCorridorLoadSelectedTrain({
        loadedCorridorId: njpNbqGhy.corridor.id,
        loadedTrains: njpNbqGhy.trains,
        fallbackInitialTrainNumber: njpNbqGhy.trains[0]?.trainNumber ?? null,
        pendingSwitch: {
          corridorId: 'NJP-NBQ-GHY',
          trainNumber: '22503',
          preserveRequestedTrainNumber: true,
        },
        lockedSearchedTrainNumber: '22503',
        activeOverlay: null,
      })
    ).toBe('22503');
  });
});
