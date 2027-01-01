import { useMemo, useState } from 'react';
import { type LiveTrainEnrichment } from '../data/liveRailwayApi';
import {
  applyTrainModelTimetableOverride,
  getExcludedOverrideStationCodes,
  getTimetableOverrideRule,
  normalizeTrainNumber,
  resolveStationDisplayName,
} from '../data/timetableOverrides';
import { computeCorridorJourneyTimeline } from '../engine/routeMath';
import { formatClockTime, type RunDayOffset, type TimeFormat } from '../engine/trainSearch';
import {
  type TrainRunLifecycleState,
  computeStopTripKm,
  computeTimelineDayDividers,
  getTrainOriginChainageKm,
  reconcileTimelineStopsWithDelay,
  resolveTimelineStatusBadge,
} from '../engine/tripMetrics';
import type { CameraMode } from '../scene/CameraRig';
import type { Station, StationEta, Train, TrainTelemetry } from '../types/railway';

export interface JourneyTimelineProps {
  train: Train | null;
  stations: Station[];
  telemetry: TrainTelemetry | undefined;
  effectiveSimMins: number;
  selectedStationCode: string | null;
  cameraStationCode?: string | null;
  cameraMode?: CameraMode;
  stationIndex?: Readonly<Record<string, { name?: string }>> | null;
  timeFormat?: TimeFormat;
  isRealTrainOverlay?: boolean;
  dynamicRouteActive?: boolean;
  boardingStationCode?: string | null;
  nearbyTrackCorridorLabel?: string | null;
  outsideCorridorNotice?: string | null;
  liveStatus?: LiveTrainEnrichment | null;
  lifecycleState?: TrainRunLifecycleState;
  nextRunLabel?: string | null;
  selectedRunDay?: RunDayOffset;
  runStartDateIso?: string | null;
  onRetryLiveStatus?: () => void;
  onSelectStation: (stationCode: string) => void;
}

/**
 * Builds the station list passed into `computeCorridorJourneyTimeline`. When rendering a
 * real or overridden train route (e.g., 12759 originating at TBM/MS instead of #4 HYB-MAS
 * terminal MAS), synthesize the timeline station list directly from `train.stops` so all
 * real origin/intermediate halts (`TBM -> MS -> MSB -> SPE ...`) appear in order without
 * substituting off-route corridor terminals like `MAS`.
 */
export function buildJourneyTimelineStations(
  train: Train | null,
  corridorStations: Station[],
  isRealTrainOverlay = false,
  stationIndex?: Readonly<Record<string, { name?: string }>> | null
): Station[] {
  if (!train) return corridorStations;
  const effectiveTrain = applyTrainModelTimetableOverride(train, corridorStations);
  const excludedCodes = getExcludedOverrideStationCodes(effectiveTrain.trainNumber);
  const hasOverride = Boolean(getTimetableOverrideRule(effectiveTrain.trainNumber));

  const filteredCorridor =
    excludedCodes.size > 0
      ? corridorStations.filter((s) => !excludedCodes.has(s.code.trim().toUpperCase()))
      : corridorStations;

  if (!isRealTrainOverlay && !hasOverride && excludedCodes.size === 0) {
    return filteredCorridor;
  }

  const corridorByCode = new Map<string, Station>();
  for (const s of filteredCorridor) {
    corridorByCode.set(s.code.trim().toUpperCase(), s);
  }

  if (isRealTrainOverlay) {
    const seen = new Set<string>();
    const uniqueStops: Station[] = [];
    for (const stop of effectiveTrain.stops) {
      const code = stop.stationCode.trim().toUpperCase();
      if (!code || excludedCodes.has(code) || seen.has(code)) continue;
      seen.add(code);
      const existing = corridorByCode.get(code);
      uniqueStops.push({
        code,
        name: resolveStationDisplayName(code, existing?.name, stationIndex),
        distanceKm: stop.distanceKm,
        isJunction: existing?.isJunction ?? false,
        platforms: existing ? (stop.platform ?? existing.platforms) : 2,
      });
    }
    return uniqueStops;
  }

  // Overridden corridor-train path: preserve genuine corridor intermediate passing stops
  // (e.g. CLX, MRGA, NDKD) while excluding replaced origin stops (MAS) and appending any
  // overridden terminal stops (TBM, MS, MSB).
  const outStations: Station[] = [...filteredCorridor];
  for (const stop of effectiveTrain.stops) {
    const code = stop.stationCode.trim().toUpperCase();
    if (!code || excludedCodes.has(code) || corridorByCode.has(code)) continue;
    corridorByCode.set(code, {
      code,
      name: resolveStationDisplayName(code, null, stationIndex),
      distanceKm: stop.distanceKm,
      isJunction: false,
      platforms: 2,
    });
    outStations.push(corridorByCode.get(code)!);
  }
  return outStations;
}

export type TimelineDotVariant =
  | 'MAIN_PASSED'
  | 'MAIN_AT_STATION'
  | 'MAIN_UPCOMING'
  | 'INTERMEDIATE_PASSED_GREEN'
  | 'INTERMEDIATE_AT_STATION'
  | 'INTERMEDIATE_UPCOMING_UNFILLED';

export function getTimelineDotVariant(
  eta: Pick<StationEta, 'isIntermediate' | 'status'>
): TimelineDotVariant {
  if (eta.isIntermediate) {
    if (eta.status === 'PASSED') return 'INTERMEDIATE_PASSED_GREEN';
    if (eta.status === 'AT_STATION') return 'INTERMEDIATE_AT_STATION';
    return 'INTERMEDIATE_UPCOMING_UNFILLED';
  }
  if (eta.status === 'PASSED') return 'MAIN_PASSED';
  if (eta.status === 'AT_STATION') return 'MAIN_AT_STATION';
  return 'MAIN_UPCOMING';
}

const DOT_CLASS_BY_VARIANT: Record<TimelineDotVariant, string> = {
  MAIN_PASSED: 'h-2.5 w-2.5 border border-emerald-400 bg-emerald-500',
  MAIN_AT_STATION:
    'h-2.5 w-2.5 animate-pulse border border-sky-300 bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.9)]',
  MAIN_UPCOMING: 'h-2.5 w-2.5 border border-slate-600 bg-slate-900',
  INTERMEDIATE_PASSED_GREEN:
    'h-1.5 w-1.5 border border-emerald-300/80 bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.65)]',
  INTERMEDIATE_AT_STATION:
    'h-2 w-2 animate-pulse border border-sky-300 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.85)]',
  INTERMEDIATE_UPCOMING_UNFILLED: 'h-1.5 w-1.5 border border-slate-600 bg-slate-950',
};

export function JourneyTimeline({
  train,
  stations,
  telemetry,
  effectiveSimMins,
  selectedStationCode,
  cameraStationCode = null,
  cameraMode,
  stationIndex = null,
  timeFormat = '12h',
  isRealTrainOverlay = false,
  dynamicRouteActive = false,
  boardingStationCode = null,
  nearbyTrackCorridorLabel = null,
  outsideCorridorNotice = null,
  liveStatus = null,
  lifecycleState,
  nextRunLabel = null,
  selectedRunDay,
  runStartDateIso = null,
  onRetryLiveStatus,
  onSelectStation,
}: JourneyTimelineProps) {
  const [collapsed, setCollapsed] = useState(false);

  const effectiveTrain = useMemo(
    () => (train ? applyTrainModelTimetableOverride(train, stations, liveStatus) : null),
    [liveStatus, stations, train]
  );

  const timelineInputStations = useMemo(
    () => buildJourneyTimelineStations(effectiveTrain, stations, isRealTrainOverlay, stationIndex),
    [effectiveTrain, isRealTrainOverlay, stationIndex, stations]
  );

  const stationByCode = useMemo(() => {
    const map: Record<string, Station> = {};
    for (const s of stations) {
      map[s.code] = s;
    }
    return map;
  }, [stations]);

  const normTrainNum = normalizeTrainNumber(effectiveTrain?.trainNumber);
  const liveMatchesTrain = Boolean(
    effectiveTrain &&
      liveStatus &&
      normalizeTrainNumber(liveStatus.trainNumber) === normTrainNum
  );
  const effectiveDelayMins =
    liveMatchesTrain && liveStatus?.source === 'live'
      ? Math.max(0, Math.round(liveStatus.delayMinutes ?? 0))
      : Math.max(0, Math.round(telemetry?.delayMins ?? 0));

  const quantizedSimMins = Math.floor(effectiveSimMins * 4) / 4;
  const quantizedCurrentKm = telemetry ? Math.round(telemetry.currentKm * 10) / 10 : null;
  const telemetryStatusKey = telemetry?.status ?? null;

  const timelineStops = useMemo(() => {
    if (!effectiveTrain || quantizedCurrentKm === null) return [];
    const excludedCodes = getExcludedOverrideStationCodes(effectiveTrain.trainNumber);
    const raw = computeCorridorJourneyTimeline(
      effectiveTrain,
      timelineInputStations,
      quantizedCurrentKm,
      effectiveDelayMins,
      quantizedSimMins
    );
    const seen = new Set<string>();
    const deduped = raw.filter((eta) => {
      const code = eta.stationCode.trim().toUpperCase();
      if (!code || excludedCodes.has(code) || seen.has(code)) return false;
      seen.add(code);
      return true;
    });
    return reconcileTimelineStopsWithDelay(
      deduped,
      effectiveTrain,
      quantizedCurrentKm,
      effectiveDelayMins,
      quantizedSimMins,
      liveStatus,
      telemetry?.status,
      lifecycleState,
      selectedRunDay
    );
  }, [
    effectiveDelayMins,
    effectiveTrain,
    lifecycleState,
    liveStatus,
    quantizedCurrentKm,
    quantizedSimMins,
    selectedRunDay,
    telemetryStatusKey,
    timelineInputStations,
  ]);

  const dayDividers = useMemo(
    () => computeTimelineDayDividers(timelineStops, runStartDateIso),
    [runStartDateIso, timelineStops]
  );

  const liveStopsByCode = useMemo(() => {
    const map = new Map<
      string,
      { platform?: string; actualArr?: string | null; actualDep?: string | null }
    >();
    if (liveMatchesTrain && liveStatus?.source === 'live') {
      for (const ls of liveStatus.stops) {
        map.set(ls.stationCode.trim().toUpperCase(), {
          platform: ls.platform,
          actualArr: ls.actualArr,
          actualDep: ls.actualDep,
        });
      }
    }
    return map;
  }, [liveMatchesTrain, liveStatus]);

  if (!effectiveTrain || !telemetry) {
    return null;
  }

  const originCode = effectiveTrain.stops[0]?.stationCode ?? '---';
  const originScheduledDep =
    effectiveTrain.stops[0]?.dep ?? effectiveTrain.stops[0]?.arr ?? null;
  const destCode = effectiveTrain.stops[effectiveTrain.stops.length - 1]?.stationCode ?? '---';
  const originChainageKm = getTrainOriginChainageKm(
    effectiveTrain,
    stations[stations.length - 1]?.distanceKm ?? 0
  );
  const delayMins = effectiveDelayMins;
  const intermediateCount = timelineStops.filter((s) => s.isIntermediate).length;

  const headerStatusBadge = resolveTimelineStatusBadge({
    liveMatchesTrain,
    liveStatus,
    delayMins,
    signalSource: telemetry.signalSource,
    lifecycleState,
    nextRunLabel,
    originCode,
    scheduledDep: originScheduledDep,
    timeFormat,
  });

  const activeLiveCurCode =
    liveMatchesTrain && liveStatus?.source === 'live'
      ? liveStatus.currentStationCode?.trim().toUpperCase()
      : undefined;

  const hasAtStationStop = timelineStops.some(
    (s) => s.status === 'AT_STATION'
  );
  const enRouteInsertBeforeIdx =
    !hasAtStationStop &&
    telemetry.status !== 'HALTED' &&
    lifecycleState !== 'NOT_RUNNING_TODAY' &&
    lifecycleState !== 'PRE_DEPARTURE'
      ? timelineStops.findIndex(
          (s, idx) =>
            s.status === 'UPCOMING' && idx > 0 && timelineStops[idx - 1]?.status === 'PASSED'
        )
      : -1;

  return (
    <aside className="pointer-events-auto flex max-h-full w-80 shrink-0 flex-col overflow-hidden rounded-xl border border-rail-border bg-rail-panel/90 shadow-2xl backdrop-blur-md xl:w-[344px]">
      <div className="flex shrink-0 items-center justify-between border-b border-rail-border px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-bold text-sky-300">
              {effectiveTrain.trainNumber}
            </span>
            <span className="truncate text-xs font-semibold text-slate-100">
              {effectiveTrain.name}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
            <span>
              Journey Timeline · {originCode} → {destCode}
            </span>
            {intermediateCount > 0 && (
              <span className="text-slate-500">· +{intermediateCount} passing</span>
            )}
            {boardingStationCode && (
              <span className="rounded bg-sky-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-300">
                Board · {boardingStationCode}
              </span>
            )}
            {nearbyTrackCorridorLabel && (
              <span className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1 py-0.5 font-mono text-[9px] text-cyan-200">
                {nearbyTrackCorridorLabel}
              </span>
            )}
            {dynamicRouteActive && (
              <span
                className="rounded border border-sky-400/40 bg-sky-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-200"
                title="Real train route stops projected dynamically onto the 3D map"
              >
                3D Polyline
              </span>
            )}
            {(() => {
              const badgeClass =
                headerStatusBadge.kind === 'legacy_not_in_live'
                  ? 'border-rose-400/50 bg-rose-500/15 text-rose-200'
                  : headerStatusBadge.kind === 'not_running'
                    ? 'border-indigo-400/45 bg-indigo-500/15 text-indigo-200'
                    : headerStatusBadge.kind === 'pre_departure'
                      ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                      : headerStatusBadge.kind === 'live'
                        ? delayMins > 0
                          ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                          : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : headerStatusBadge.kind === 'sim_delayed' || headerStatusBadge.kind === 'schedule_delayed'
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                          : headerStatusBadge.kind === 'sim_ontime'
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : 'border-slate-700 bg-slate-900/80 text-slate-400';
              return (
                <span
                  className={`rounded border px-1 py-0.5 font-mono text-[9px] font-semibold ${badgeClass}`}
                  title={headerStatusBadge.title}
                >
                  {headerStatusBadge.label}
                </span>
              );
            })()}
          </div>
          {outsideCorridorNotice && (
            <div className="mt-1.5 rounded-md border border-sky-500/35 bg-sky-950/40 px-2 py-1 text-[10px] text-sky-200">
              {outsideCorridorNotice}
            </div>
          )}
          {liveMatchesTrain && liveStatus?.notFoundInLiveFeed && (
            <div className="mt-1.5 rounded-md border border-rose-400/40 bg-rose-950/35 px-2 py-1 text-[10px] text-rose-200">
              Not found in live Indian Railways feed — this train may be renumbered or retired
              (e.g., 17230 → 20630). Showing offline timetable.
            </div>
          )}
          {liveMatchesTrain && liveStatus?.status === 'exhausted' && (
            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-amber-500/35 bg-amber-950/35 px-2 py-1 text-[10px] text-amber-200">
              <span className="min-w-0 truncate">
                {liveStatus.message ??
                  'Live status unavailable — API limit reached. Showing scheduled timetable.'}
              </span>
              {onRetryLiveStatus && (
                <button
                  type="button"
                  onClick={onRetryLiveStatus}
                  className="shrink-0 rounded border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-100 hover:bg-amber-500/35"
                >
                  Retry
                </button>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          {collapsed ? 'Expand' : 'Hide'}
        </button>
      </div>

      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-y-auto p-3 pr-2">
          <ol className="relative flex flex-col">
            {timelineStops.map((eta, idx) => {
              const meta = stationByCode[eta.stationCode];
              const displayStationName = resolveStationDisplayName(
                eta.stationCode,
                meta?.name ?? eta.stationName,
                stationIndex
              );
              const liveStop = liveStopsByCode.get(eta.stationCode);
              const livePlatformLabel =
                liveStop?.platform ??
                (activeLiveCurCode === eta.stationCode ? liveStatus?.platform : undefined);
              const corridorPlatformLabel =
                meta && eta.platform !== undefined ? String(eta.platform) : undefined;
              const effectivePlatform = livePlatformLabel ?? corridorPlatformLabel;
              const isSelected = selectedStationCode === eta.stationCode;
              const isCameraStation = Boolean(
                cameraStationCode && cameraStationCode === eta.stationCode
              );
              const isLiveAtStation =
                activeLiveCurCode === eta.stationCode && eta.status === 'AT_STATION';
              const isTrainAtStop = eta.status === 'AT_STATION';
              const isLast = idx === timelineStops.length - 1;
              const scheduledDisplay = eta.scheduledArr ?? eta.scheduledDep ?? '--:--';
              const liveDisplay =
                liveStop?.actualArr ??
                liveStop?.actualDep ??
                eta.estimatedArr ??
                eta.estimatedDep ??
                '--:--';
              const isDelayedStop = delayMins > 0 && eta.status !== 'PASSED';
              const dotVariant = getTimelineDotVariant(eta);
              const stopTripKm = computeStopTripKm(eta.distanceKm, originChainageKm);
              const dayDivider = dayDividers.get(idx);
              const dayDividerBanner = dayDivider ? (
                <li
                  key={`__day_divider_${dayDivider.dayNumber}_${eta.stationCode}`}
                  data-day-divider={dayDivider.label}
                  className="relative my-1.5 flex items-center gap-2.5"
                >
                  <div className="flex w-4 shrink-0 flex-col items-center">
                    <span className="h-4 w-0.5 bg-slate-700/70" />
                  </div>
                  <div className="flex flex-1 items-center gap-2 py-0.5">
                    <span className="h-px flex-1 bg-slate-700/70" />
                    <span className="rounded-full border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-mono text-[9px] font-semibold tracking-wide text-slate-300">
                      {dayDivider.label}
                    </span>
                    <span className="h-px flex-1 bg-slate-700/70" />
                  </div>
                </li>
              ) : null;
              const isUnstartedOrigin =
                idx === 0 &&
                !isLiveAtStation &&
                (lifecycleState === 'PRE_DEPARTURE' || lifecycleState === 'NOT_RUNNING_TODAY');
              const showEnRouteMarkerHere = idx === enRouteInsertBeforeIdx;
              const enRouteRemainingKm = showEnRouteMarkerHere
                ? Math.max(0, Math.round(Math.abs(eta.distanceKm - telemetry.currentKm) * 10) / 10)
                : null;
              const enRouteBanner = showEnRouteMarkerHere ? (
                <li key="__train_enroute__" className="relative flex items-center gap-2.5">
                  <div className="flex w-4 shrink-0 flex-col items-center">
                    <span className="h-2 w-0.5 bg-emerald-500/60" />
                    <span className="z-10 my-0.5 h-2.5 w-2.5 animate-pulse rounded-full border border-sky-200 bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.95)]" />
                    <span className="h-2 w-0.5 bg-slate-700" />
                  </div>
                  <div className="my-1 flex flex-1 items-center justify-between gap-2 rounded-md border border-sky-500/45 bg-sky-950/50 px-2.5 py-1 text-[10px] shadow-sm">
                    <span className="flex items-center gap-1.5 font-semibold text-sky-200">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      Train en route
                    </span>
                    <span className="whitespace-nowrap font-mono text-[10px] text-sky-300">
                      {enRouteRemainingKm !== null ? `${enRouteRemainingKm.toFixed(1)} km` : ''} to{' '}
                      {eta.stationCode}
                      {eta.etaMinsFromNow !== null ? ` · in ${eta.etaMinsFromNow}m` : ''}
                    </span>
                  </div>
                </li>
              ) : null;

              if (eta.isIntermediate) {
                return (
                  <li key={eta.stationCode} className="contents">
                    {dayDividerBanner}
                    {enRouteBanner}
                    <div className="relative flex gap-2.5">
                      {/* Vertical route connector with smaller green/unfilled intermediate dot */}
                      <div className="flex w-4 shrink-0 flex-col items-center">
                        <span className="mt-2 flex items-center justify-center">
                          <span
                            data-dot-variant={dotVariant}
                            className={`z-10 rounded-full ${DOT_CLASS_BY_VARIANT[dotVariant]}`}
                          />
                        </span>
                        {!isLast && (
                          <span
                            className={`mt-1 w-0.5 flex-1 ${
                              eta.status === 'PASSED' ? 'bg-emerald-500/60' : 'bg-slate-800'
                            }`}
                          />
                        )}
                      </div>

                      {/* Compact clickable passing-station row */}
                      <button
                        type="button"
                        onClick={() => onSelectStation(eta.stationCode)}
                        className={`my-0.5 flex flex-1 items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors ${
                          isSelected
                            ? 'bg-amber-950/35 ring-1 ring-amber-400/75'
                            : isCameraStation
                              ? 'bg-violet-950/30 ring-1 ring-violet-400/65'
                              : isTrainAtStop
                                ? 'bg-sky-950/30 ring-1 ring-sky-500/40'
                                : 'hover:bg-slate-900/60'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span
                            className={`shrink-0 font-mono text-[10px] font-semibold ${
                              eta.status === 'PASSED' ? 'text-emerald-300/90' : 'text-slate-400'
                            }`}
                          >
                            {eta.stationCode}
                          </span>
                          <span className="min-w-0 truncate text-[10px] text-slate-400">
                            {displayStationName}
                          </span>
                          {meta?.isJunction && (
                            <span className="shrink-0 rounded bg-amber-500/15 px-1 font-mono text-[8px] font-semibold text-amber-300/90">
                              JCN
                            </span>
                          )}
                          {isCameraStation && (
                            <span className="shrink-0 rounded bg-violet-500/20 px-1 font-mono text-[8px] font-semibold text-violet-200">
                              {cameraMode === 'STATION' ? '3D View' : 'Cam'}
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[9px]">
                          {eta.status === 'PASSED' ? (
                            <span className="text-emerald-400/80">Passed</span>
                          ) : eta.status === 'AT_STATION' ? (
                            <span className="font-semibold text-sky-300">PASSING</span>
                          ) : (
                            <span className="text-slate-500">
                              ~{formatClockTime(liveDisplay, timeFormat)}
                            </span>
                          )}
                          <span className="text-slate-600">·</span>
                          <span
                            className="text-slate-500"
                            title={`Corridor Chainage: Km ${eta.distanceKm}`}
                          >
                            {stopTripKm}k
                          </span>
                        </div>
                      </button>
                    </div>
                  </li>
                );
              }

              return (
                <li key={eta.stationCode} className="contents">
                  {dayDividerBanner}
                  {enRouteBanner}
                  <div className="relative flex gap-2.5">
                    {/* Vertical route connector */}
                    <div className="flex w-4 shrink-0 flex-col items-center pt-2">
                      <span
                        data-dot-variant={dotVariant}
                        className={`z-10 rounded-full ${DOT_CLASS_BY_VARIANT[dotVariant]}`}
                      />
                      {!isLast && (
                        <span
                          className={`mt-1 w-0.5 flex-1 ${
                            eta.status === 'PASSED' ? 'bg-emerald-500/60' : 'bg-slate-800'
                          }`}
                        />
                      )}
                    </div>

                    {/* Clickable main halt station card */}
                    <button
                      type="button"
                      onClick={() => onSelectStation(eta.stationCode)}
                      className={`my-1 flex flex-1 flex-col gap-1.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        isSelected
                          ? 'border-amber-400/80 bg-amber-950/30'
                          : isCameraStation
                            ? 'border-violet-400/70 bg-violet-950/25'
                            : isTrainAtStop
                              ? 'border-sky-500/50 bg-sky-950/35 hover:border-sky-400'
                              : 'border-slate-800/90 bg-slate-950/50 hover:border-slate-600 hover:bg-slate-900/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                          <span className="font-mono text-xs font-bold text-slate-100">
                            {eta.stationCode}
                          </span>
                          <span className="min-w-0 truncate text-[11px] text-slate-200">
                            {displayStationName}
                          </span>
                          {effectivePlatform && (
                            <span className="shrink-0 rounded bg-sky-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-300">
                              PF {effectivePlatform}
                            </span>
                          )}
                          {meta?.isJunction && (
                            <span className="shrink-0 rounded bg-amber-500/20 px-1 text-[9px] font-semibold text-amber-300">
                              JCN
                            </span>
                          )}
                          {isCameraStation && (
                            <span
                              title="Station currently focused in 3D camera view"
                              className="shrink-0 rounded border border-violet-400/45 bg-violet-500/20 px-1 py-0.5 font-mono text-[8px] font-semibold text-violet-200"
                            >
                              {cameraMode === 'STATION' ? '3D View' : '3D Yard'}
                            </span>
                          )}
                          {isSelected && !isCameraStation && (
                            <span className="shrink-0 rounded border border-amber-400/45 bg-amber-500/20 px-1 py-0.5 font-mono text-[8px] font-semibold text-amber-200">
                              Selected{cameraStationCode ? ` · Cam @ ${cameraStationCode}` : ''}
                            </span>
                          )}
                          {isTrainAtStop && !isUnstartedOrigin && (
                            <span className="shrink-0 rounded border border-emerald-400/50 bg-emerald-500/20 px-1 py-0.5 font-mono text-[8px] font-semibold text-emerald-200">
                              {isLiveAtStation ? 'LIVE HERE' : 'TRAIN HERE'}
                            </span>
                          )}
                        </div>
                        <span
                          className="shrink-0 whitespace-nowrap font-mono text-[10px] text-slate-500"
                          title={`Corridor Chainage: Km ${eta.distanceKm}`}
                        >
                          {stopTripKm} km
                        </span>
                      </div>

                      <div className="flex flex-col gap-0.5 font-mono text-[10px] leading-tight">
                        <div className="whitespace-nowrap text-slate-400">
                          Sch{' '}
                          <span className="text-slate-200">
                            {formatClockTime(scheduledDisplay, timeFormat)}
                          </span>{' '}
                          <span className="text-slate-600">→</span>{' '}
                          <span
                            className={
                              isDelayedStop ? 'font-semibold text-amber-300' : 'text-emerald-300'
                            }
                          >
                            Est {formatClockTime(liveDisplay, timeFormat)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 whitespace-nowrap text-[10px]">
                          <span className="text-slate-400">
                            {eta.haltMins > 0 ? `${eta.haltMins}m halt` : 'Origin / Term'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {eta.status === 'AT_STATION' && (
                              <span
                                className={`rounded px-1.5 py-0.5 font-semibold ${
                                  lifecycleState === 'NOT_RUNNING_TODAY' && idx === 0
                                    ? 'bg-indigo-500/20 text-indigo-200'
                                    : lifecycleState === 'PRE_DEPARTURE' &&
                                        idx === 0 &&
                                        !isLiveAtStation
                                      ? 'bg-amber-500/20 text-amber-200'
                                      : 'bg-sky-500/20 text-sky-300'
                                }`}
                              >
                                {lifecycleState === 'NOT_RUNNING_TODAY' && idx === 0
                                  ? 'Not started'
                                  : lifecycleState === 'PRE_DEPARTURE' &&
                                      idx === 0 &&
                                      !isLiveAtStation
                                    ? 'Yet to start'
                                    : 'HALTED'}
                              </span>
                            )}
                            {eta.status === 'UPCOMING' && eta.etaMinsFromNow !== null && (
                              <span className="font-semibold text-sky-300">
                                in {eta.etaMinsFromNow}m
                              </span>
                            )}
                            {eta.status === 'PASSED' && (
                              <span className="text-emerald-400/80">Passed</span>
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </aside>
  );
}
