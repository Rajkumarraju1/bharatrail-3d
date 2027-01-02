import { useEffect, useMemo, useRef, useState } from 'react';
import { CoachSeatInspector } from './components/CoachSeatInspector';
import { JourneyTimeline } from './components/JourneyTimeline';
import { StationBoardOverlay } from './components/StationBoardOverlay';
import { TelemetryHUD } from './components/TelemetryHUD';
import { TrainSearchBar, type SearchRoutePreview } from './components/TrainSearchBar';
import { TrainSelector } from './components/TrainSelector';
import {
  CORRIDOR_REGISTRY,
  formatCorridorIdWithNumber,
  getCorridorNumber,
  DEFAULT_CORRIDOR_ID,
  getCorridorRegistryEntry,
  resolveCorridorForTrainNumber,
} from './data/corridors';
import {
  type LiveTrainEnrichment,
  clearCooldowns,
  fetchLiveTrainStatus,
  getCachedLiveTrainStatus,
  isLiveRailwayApiConfigured,
} from './data/liveRailwayApi';
import {
  type RealStationIndexEntry,
  type RealTimetableData,
  getCachedRealTimetable,
  loadRealTimetable,
} from './data/realTimetable';
import {
  applyTrainModelTimetableOverride,
  getTimetableOverrideRule,
  normalizeTrainNumber,
  resolveStationDisplayName,
} from './data/timetableOverrides';
import { getDefaultPassengerCoachIdx } from './engine/coachLayout';
import {
  clearCorridorHighlight,
  highlightCorridorOnRouteSelect,
  highlightTrainInCorridor,
  isActiveCorridorHighlighted,
} from './engine/corridorHighlight';
import { resolveDynamicRealTrainRoute } from './engine/dynamicRoute';
import { getTrainMaxSpeedKmph } from './engine/routeMath';
import {
  type DelayAdjustedProgressResult,
  type TrainRunLifecycleState,
  computeRemainingStopKm,
  filterLiveStatusForSelectedRunDay,
  getRunStartDateIsoForOffset,
  mergeCanvasTelemetryOverride,
  mergeLiveFeedResults,
  resolveActiveTelemetryLastUpdated,
  resolveDelayAdjustedTrainProgress,
  resolveLiveFeedStatusForTrain,
  resolvePreferredFleetActiveTrain,
  resolveSearchFallbackDelayMins,
} from './engine/tripMetrics';
import {
  buildCorridorSignals,
  evaluateBlockSignals,
  evaluateTrainSignalControl,
} from './engine/signaling';
import {
  resolveStationBoardOnCameraChange,
  selectStationForUnobstructedView,
  toggleStationBoardInCameraMode,
} from './engine/stationBoard';
import {
  type FleetTelemetrySnapshot,
  REAL_TIME_SIM_SPEED,
  type SimulationState,
  advanceSimulation,
  applyLiveFeedOverridesToSimulation,
  clampThrottledSimDeltaSeconds,
  computeFleetTelemetry,
  createSimulationState,
  formatIstClockAndDate,
  getCorridorClockMinutes,
  getTrainEffectiveClockMinutes,
  resolveSimulationEmitIntervalMs,
  setTrainRunDayOffset,
  summarizeFleetActivity,
  syncSimulationToRealIst,
} from './engine/telemetrySim';
import {
  alignTrainModelToStitchedCorridor,
  buildRealMatchFromFleetLiveTakeover,
  buildRealTrainCorridorModel,
  buildRealTrainFromLiveOverride,
  buildStitchedDatasetFromPlan,
  ensureActiveOverlayTrainInDataset,
  extractStationMetaFromLiveOverride,
  formatClockTime,
  getLocalTodayIsoDate,
  isLiveTrainEndpointConsistentWithLocal,
  isOverlayMatchingCorridor,
  mergeLiveMetadataIntoRealMatch,
  type PanIndiaTransferRoute,
  type RealTimetableRouteMatch,
  resolveCorridorAnchorCode,
  resolveCorridorLoadSelectedTrain,
  resolveCorridorStationFocus,
  resolveFleetTrainWithLiveOverlay,
  resolveStitchPlanForTrain,
  searchRealTrainsByQuery,
  shouldApplyLiveTakeoverHandoff,
  type RunDayOffset,
  type TimeFormat,
} from './engine/trainSearch';
import {
  type CameraMode,
  type DragInteractionMode,
  isMapOrbitMode,
  toggleDragInteractionMode,
} from './scene/CameraRig';
import { RailwayCanvas } from './scene/RailwayCanvas';
import {
  type LiveCorridorFeedResult,
  createSimulationFallbackResult,
  getCachedCorridorStatus,
  getCachedFeedForQuery,
  hasConfiguredLiveFeedProviders,
  syncLiveCorridorStatus,
  syncLiveRouteSearch,
  syncLiveSingleTrain,
  syncLiveStationBoard,
} from './services/liveRailFeed';
import type { CorridorDataset } from './types/railway';

export function App() {
  const [viewMode, setViewMode] = useState<'LANDING' | 'CORRIDOR'>('LANDING');
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const previewIntentRef = useRef(false);
  const [selectedCorridorId, setSelectedCorridorId] = useState<string>(DEFAULT_CORRIDOR_ID);
  const [corridorFetchSeq, setCorridorFetchSeq] = useState(0);
  const [corridorLoading, setCorridorLoading] = useState<boolean>(false);
  const [dataset, setDataset] = useState<CorridorDataset | null>(null);
  const datasetRef = useRef<CorridorDataset | null>(null);
  datasetRef.current = dataset;
  const [secondaryHighlightCorridorId, setSecondaryHighlightCorridorId] = useState<string | null>(
    null
  );
  const [secondaryDataset, setSecondaryDataset] = useState<CorridorDataset | null>(null);
  const [activeTransferSession, setActiveTransferSession] = useState<{
    route: PanIndiaTransferRoute;
    activeLeg: 1 | 2;
    dayOffset: RunDayOffset;
  } | null>(null);
  const [selectedRealTrainOverlay, setSelectedRealTrainOverlay] = useState<{
    corridorId: string;
    match: RealTimetableRouteMatch;
  } | null>(null);
  const [stitchedSegmentsById, setStitchedSegmentsById] = useState<
    Record<string, CorridorDataset>
  >({});
  const stitchedFetchingRef = useRef<Set<string>>(new Set());
  const stitchedSegmentCacheRef = useRef<Record<string, CorridorDataset>>({});
  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const stitchedDatasetCacheRef = useRef<{ cacheKey: string; dataset: CorridorDataset } | null>(
    null
  );
  const stitchedSimBaseCacheRef = useRef<{ key: string; state: SimulationState } | null>(null);
  const simEmitIntervalRef = useRef<number>(56);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [simState, setSimState] = useState<SimulationState | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('OVERVIEW');
  const [dragMode, setDragMode] = useState<DragInteractionMode>('PAN');
  const [cameraResetSeq, setCameraResetSeq] = useState(0);
  const [selectedTrainNumber, setSelectedTrainNumber] = useState<string | null>(null);
  const [highlightedTrainNumber, setHighlightedTrainNumber] = useState<string | null>(null);
  const [highlightedCorridorId, setHighlightedCorridorId] = useState<string | null>(null);
  const pendingTrainSwitchRef = useRef<{
    corridorId: string;
    trainNumber: string;
    dayOffset: RunDayOffset;
    nextCameraMode: CameraMode;
    targetStationCode?: string | null;
    preserveTimelineSelection?: string | null;
    highlightFullCorridor?: boolean;
    preserveRequestedTrainNumber?: boolean;
  } | null>(null);
  const corridorRequestTokenRef = useRef(0);
  const liveEnrichmentTokenRef = useRef(0);
  const lockedSearchedTrainRef = useRef<string | null>(null);
  const selectedRealTrainOverlayRef = useRef<{
    corridorId: string;
    match: RealTimetableRouteMatch;
  } | null>(null);
  const [selectedRunDay, setSelectedRunDay] = useState<RunDayOffset>(0);
  const [timeFormat, setTimeFormat] = useState<TimeFormat>(() => {
    try {
      const saved = window.localStorage.getItem('bharatrail_time_format');
      return saved === '24h' ? '24h' : '12h';
    } catch {
      return '12h';
    }
  });

  const handleTimeFormatChange = (nextFormat: TimeFormat) => {
    setTimeFormat(nextFormat);
    try {
      window.localStorage.setItem('bharatrail_time_format', nextFormat);
    } catch {
      // Ignore storage write errors in restricted browsing contexts
    }
  };
  const [selectedStationCode, setSelectedStationCode] = useState<string | null>(null);
  const [selectedStationFocusKm, setSelectedStationFocusKm] = useState<number | null>(null);
  const [timelineSelectedStationCode, setTimelineSelectedStationCode] = useState<string | null>(
    null
  );
  const [stationBoardOpen, setStationBoardOpen] = useState(false);
  const [selectedCoachUnitIdx, setSelectedCoachUnitIdx] = useState<number>(1);
  const [selectedSeatNumber, setSelectedSeatNumber] = useState<number>(1);
  const [coachExplorerOpen, setCoachExplorerOpen] = useState(false);
  const [coachInteriorOpen, setCoachInteriorOpen] = useState(false);
  const [coachSeatPovOpen, setCoachSeatPovOpen] = useState(false);
  const [liveFeedStatus, setLiveFeedStatus] = useState<LiveCorridorFeedResult>(() =>
    createSimulationFallbackResult('UNCACHED')
  );
  const [liveFeedSyncing, setLiveFeedSyncing] = useState(false);
  const hasLiveApiKey = useMemo(() => hasConfiguredLiveFeedProviders(), []);
  const liveApiConfigured = useMemo(() => isLiveRailwayApiConfigured(), []);
  const [liveTrainStatus, setLiveTrainStatus] = useState<LiveTrainEnrichment | null>(null);
  const [liveStatusByTrain, setLiveStatusByTrain] = useState<
    Readonly<Record<string, LiveTrainEnrichment>>
  >({});
  const [liveStatusChecking, setLiveStatusChecking] = useState(false);
  const [schedulePingAnchorIso] = useState<string>(() => new Date().toISOString());
  const [outsideCorridorNotice, setOutsideCorridorNotice] = useState<string | null>(null);
  const [realTimetableMeta, setRealTimetableMeta] = useState<RealTimetableData | null>(
    () => getCachedRealTimetable()
  );

  useEffect(() => {
    if (realTimetableMeta) return;
    let cancelled = false;
    void loadRealTimetable().then((data) => {
      if (!cancelled) setRealTimetableMeta(data);
    });
    return () => {
      cancelled = true;
    };
  }, [realTimetableMeta]);

  useEffect(() => {
    let cancelled = false;
    const reqToken = ++corridorRequestTokenRef.current;
    const entry = getCorridorRegistryEntry(selectedCorridorId);
    setCorridorLoading(true);
    setLoadError(null);

    fetch(entry.dataUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CorridorDataset>;
      })
      .then((data) => {
        if (cancelled || corridorRequestTokenRef.current !== reqToken) return;
        setDataset(data);
        let initialSim = createSimulationState(data);
        // Cache-first check only; never triggers automatic bulk live API calls on corridor load/switch
        const cachedFeed = getCachedCorridorStatus(data.corridor.id);
        setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, cachedFeed));
        if (cachedFeed.source === 'LIVE CACHE') {
          initialSim = applyLiveFeedOverridesToSimulation(initialSim, cachedFeed.trainOverrides);
        }
        setSimState(initialSim);
        const pendingSwitch = pendingTrainSwitchRef.current;
        if (pendingSwitch && pendingSwitch.corridorId === data.corridor.id) {
          pendingTrainSwitchRef.current = null;
          const activeNum = resolveCorridorLoadSelectedTrain({
            loadedCorridorId: data.corridor.id,
            loadedTrains: data.trains,
            fallbackInitialTrainNumber: data.trains[0]?.trainNumber ?? null,
            pendingSwitch,
            lockedSearchedTrainNumber: lockedSearchedTrainRef.current,
            activeOverlay: selectedRealTrainOverlayRef.current,
          });
          const matchedTrain =
            (activeNum
              ? data.trains.find((train) => train.trainNumber === activeNum)
              : null) ??
            data.trains[0] ??
            null;
          if (activeNum && pendingSwitch.dayOffset !== 0) {
            initialSim = setTrainRunDayOffset(initialSim, activeNum, pendingSwitch.dayOffset);
            setSimState(initialSim);
          }
          const nextHighlight = pendingSwitch.highlightFullCorridor
            ? highlightCorridorOnRouteSelect(data.corridor.id)
            : highlightTrainInCorridor(activeNum ? data.corridor.id : null, activeNum);
          setSelectedTrainNumber(activeNum);
          setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
          setHighlightedCorridorId(nextHighlight.highlightedCorridorId ?? data.corridor.id);
          setSelectedRunDay(pendingSwitch.dayOffset);
          if (matchedTrain) {
            setSelectedCoachUnitIdx(getDefaultPassengerCoachIdx(matchedTrain));
            setSelectedSeatNumber(1);
          }
          const realMatch = selectedRealTrainOverlayRef.current;
          const resolvedFocus =
            realMatch && realMatch.corridorId === data.corridor.id
              ? resolveCorridorStationFocus(
                  realMatch.match.fromCode,
                  data.stations,
                  realMatch.match.realStops.map((rs) => ({ stationCode: rs[0], distanceKm: rs[3] })),
                  { totalDistanceKm: data.corridor.totalDistanceKm }
                )
              : null;
          const stopStation =
            pendingSwitch.targetStationCode ??
            resolvedFocus?.focusStationCode ??
            matchedTrain?.stops[0]?.stationCode ??
            data.stations[0]?.code ??
            null;
          setSelectedStationCode(stopStation);
          setSelectedStationFocusKm(
            resolvedFocus?.interpolatedOnTrack && typeof resolvedFocus.focusDistanceKm === 'number'
              ? resolvedFocus.focusDistanceKm
              : null
          );
          setTimelineSelectedStationCode(
            pendingSwitch.preserveTimelineSelection ?? realMatch?.match.fromCode ?? stopStation
          );
          setStationBoardOpen(false);
          setCoachExplorerOpen(false);
          setCoachInteriorOpen(false);
          setCoachSeatPovOpen(false);
          setCameraMode(pendingSwitch.nextCameraMode);
          setCameraResetSeq((n) => n + 1);
          return;
        }

        const initialSnapshot = computeFleetTelemetry(data, initialSim);
        const firstRunningTrain = data.trains.find(
          (train) => initialSnapshot.telemetryByTrain[train.trainNumber]?.status === 'RUNNING'
        );
        const initialTrain = firstRunningTrain ?? data.trains[0] ?? null;
        const resolvedTrainNum = resolveCorridorLoadSelectedTrain({
          loadedCorridorId: data.corridor.id,
          loadedTrains: data.trains,
          fallbackInitialTrainNumber: initialTrain?.trainNumber ?? null,
          lockedSearchedTrainNumber: lockedSearchedTrainRef.current,
          activeOverlay: selectedRealTrainOverlayRef.current,
        });
        if (viewModeRef.current === 'CORRIDOR' || previewIntentRef.current) {
          const routeHighlight = highlightCorridorOnRouteSelect(data.corridor.id);
          setHighlightedTrainNumber(routeHighlight.highlightedTrainNumber);
          setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
        } else {
          const cleared = clearCorridorHighlight();
          setHighlightedTrainNumber(cleared.highlightedTrainNumber);
          setHighlightedCorridorId(cleared.highlightedCorridorId);
        }
        setSelectedTrainNumber(resolvedTrainNum);
        if (!lockedSearchedTrainRef.current) {
          setSelectedRunDay(0);
        }
        if (initialTrain) {
          setSelectedCoachUnitIdx(getDefaultPassengerCoachIdx(initialTrain));
          setSelectedSeatNumber(1);
        }
        const hubStation =
          data.stations.find((s) => s.isJunction) ?? data.stations[3] ?? data.stations[0] ?? null;
        setSelectedStationCode(hubStation?.code ?? null);
        setSelectedStationFocusKm(null);
        setTimelineSelectedStationCode(null);
        setStationBoardOpen(false);
        setCoachExplorerOpen(false);
        setCoachInteriorOpen(false);
        setCoachSeatPovOpen(false);
        setCameraMode('OVERVIEW');
        setCameraResetSeq((n) => n + 1);
      })
      .catch((err: unknown) => {
        if (cancelled || corridorRequestTokenRef.current !== reqToken) return;
        const failedPending =
          pendingTrainSwitchRef.current?.corridorId === selectedCorridorId
            ? pendingTrainSwitchRef.current
            : null;
        if (failedPending) {
          pendingTrainSwitchRef.current = null;
        }
        const errMsg = err instanceof Error ? err.message : 'Failed to load corridor dataset.';
        if (!datasetRef.current) {
          setLoadError(errMsg);
          return;
        }

        const requestedNum = failedPending?.trainNumber?.trim() || '';
        const corridorLabel = formatCorridorIdWithNumber(selectedCorridorId);
        if (requestedNum && hasLiveApiKey) {
          setOutsideCorridorNotice(
            `Corridor ${corridorLabel} failed to load (${errMsg}) — checking live schedule for train ${requestedNum}…`
          );
          void syncLiveSingleTrain({
            corridorId: datasetRef.current.corridor.id,
            trainNumber: requestedNum,
          })
            .then((feed) => {
              if (cancelled || corridorRequestTokenRef.current !== reqToken) return;
              const ov =
                feed.source === 'LIVE CACHE'
                  ? (feed.trainOverrides[requestedNum] ??
                      Object.values(feed.trainOverrides).find(
                        (item) =>
                          normalizeTrainNumber(item.trainNumber) ===
                          normalizeTrainNumber(requestedNum)
                      ))
                  : undefined;
              const liveTrain = ov ? buildRealTrainFromLiveOverride(ov) : null;
              if (liveTrain && ov) {
                const liveMatch = searchRealTrainsByQuery([liveTrain], requestedNum, {
                  activeCorridorId: datasetRef.current?.corridor.id,
                  stationIndex: {
                    ...(realTimetableMeta?.stationIndex ?? {}),
                    ...extractStationMetaFromLiveOverride(ov),
                  },
                })[0];
                if (liveMatch) {
                  setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, feed));
                  const nextOverlay = {
                    corridorId: datasetRef.current?.corridor.id ?? liveMatch.corridorId,
                    match: { ...liveMatch, isLiveTimetable: true },
                  };
                  selectedRealTrainOverlayRef.current = nextOverlay;
                  setSelectedRealTrainOverlay(nextOverlay);
                  setSelectedTrainNumber(liveMatch.trainNumber);
                  setOutsideCorridorNotice(null);
                  return;
                }
              }
              lockedSearchedTrainRef.current = null;
              setOutsideCorridorNotice(
                `Could not load ${corridorLabel} for train ${requestedNum} (${errMsg}).`
              );
            })
            .catch(() => {
              if (cancelled || corridorRequestTokenRef.current !== reqToken) return;
              lockedSearchedTrainRef.current = null;
              setOutsideCorridorNotice(
                `Could not load ${corridorLabel} for train ${requestedNum} (${errMsg}).`
              );
            });
          return;
        }

        lockedSearchedTrainRef.current = null;
        setOutsideCorridorNotice(
          `Could not load ${corridorLabel}${requestedNum ? ` for train ${requestedNum}` : ''} (${errMsg}).`
        );
      })
      .finally(() => {
        if (!cancelled && corridorRequestTokenRef.current === reqToken) {
          setCorridorLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [corridorFetchSeq, selectedCorridorId]);

  useEffect(() => {
    if (!secondaryHighlightCorridorId) {
      setSecondaryDataset(null);
      return;
    }
    let cancelled = false;
    const entry = getCorridorRegistryEntry(secondaryHighlightCorridorId);
    fetch(entry.dataUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CorridorDataset>;
      })
      .then((data) => {
        if (!cancelled) setSecondaryDataset(data);
      })
      .catch(() => {
        if (!cancelled) setSecondaryDataset(null);
      });
    return () => {
      cancelled = true;
    };
  }, [secondaryHighlightCorridorId]);

  useEffect(() => {
    if (!dataset) return;

    let lastTime = performance.now();
    let lastEmit = lastTime;
    let rafId = 0;

    const tick = (now: number) => {
      const intervalMs = simEmitIntervalRef.current;
      if (now - lastEmit >= intervalMs) {
        const dtSec = clampThrottledSimDeltaSeconds((now - lastTime) / 1000, intervalMs);
        lastTime = now;
        lastEmit = now;
        const nowIso = new Date().toISOString();
        setSimState((prev) => (prev ? advanceSimulation(prev, dtSec, nowIso) : prev));
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [dataset]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'l' && e.key !== 'L') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (coachExplorerOpen || !isMapOrbitMode(cameraMode)) return;
      setDragMode(toggleDragInteractionMode);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cameraMode, coachExplorerOpen]);

  const baseFleetActiveTrain = useMemo(() => {
    if (!dataset) return null;
    return (
      dataset.trains.find((t) => t.trainNumber === selectedTrainNumber) ??
      dataset.trains[0] ??
      null
    );
  }, [dataset, selectedTrainNumber]);

  selectedRealTrainOverlayRef.current = selectedRealTrainOverlay;

  const overlayLiveStatus = useMemo<LiveTrainEnrichment | null>(() => {
    if (!selectedRealTrainOverlay) return null;
    const trainNum = selectedRealTrainOverlay.match.trainNumber;
    const targetNorm = normalizeTrainNumber(trainNum);
    const directLiveStatus =
      liveTrainStatus &&
      liveTrainStatus.source === 'live' &&
      normalizeTrainNumber(liveTrainStatus.trainNumber) === targetNorm
        ? liveTrainStatus
        : liveStatusByTrain[trainNum] ?? liveStatusByTrain[targetNorm] ?? null;
    return resolveLiveFeedStatusForTrain({
      trainNumber: trainNum,
      directLiveStatus,
      liveFeedStatus,
    });
  }, [liveFeedStatus, liveStatusByTrain, liveTrainStatus, selectedRealTrainOverlay]);

  const effectiveStationIndex = useMemo<Readonly<Record<string, RealStationIndexEntry>> | null>(() => {
    const base = realTimetableMeta?.stationIndex ?? null;
    const liveExtras: Record<string, RealStationIndexEntry> = {};
    if (overlayLiveStatus) {
      Object.assign(liveExtras, extractStationMetaFromLiveOverride(overlayLiveStatus));
    }
    if (liveFeedStatus.source === 'LIVE CACHE') {
      for (const ov of Object.values(liveFeedStatus.trainOverrides)) {
        Object.assign(liveExtras, extractStationMetaFromLiveOverride(ov));
      }
    }
    if (Object.keys(liveExtras).length === 0) return base;
    return {
      ...(base ?? {}),
      ...liveExtras,
    };
  }, [liveFeedStatus, overlayLiveStatus, realTimetableMeta?.stationIndex]);

  const effectiveRealTrainOverlay = useMemo(() => {
    if (!selectedRealTrainOverlay) return null;
    const mergedMatch = mergeLiveMetadataIntoRealMatch(
      selectedRealTrainOverlay.match,
      overlayLiveStatus,
      effectiveStationIndex
    );
    if (mergedMatch === selectedRealTrainOverlay.match) return selectedRealTrainOverlay;
    return {
      corridorId: mergedMatch.liveFullRouteTakeover
        ? mergedMatch.corridorId
        : selectedRealTrainOverlay.corridorId,
      match: mergedMatch,
    };
  }, [effectiveStationIndex, overlayLiveStatus, selectedRealTrainOverlay]);

  const fleetBaseLiveStatus = useMemo<LiveTrainEnrichment | null>(() => {
    if (!baseFleetActiveTrain) return null;
    const trainNum = selectedTrainNumber || baseFleetActiveTrain.trainNumber;
    const targetNorm = normalizeTrainNumber(trainNum);
    const directLiveStatus =
      liveTrainStatus &&
      normalizeTrainNumber(liveTrainStatus.trainNumber) === targetNorm &&
      (liveTrainStatus.source === 'live' || liveTrainStatus.notFoundInLiveFeed)
        ? liveTrainStatus
        : liveStatusByTrain[trainNum] ?? liveStatusByTrain[targetNorm] ?? null;
    return resolveLiveFeedStatusForTrain({
      trainNumber: trainNum,
      directLiveStatus,
      liveFeedStatus,
    });
  }, [baseFleetActiveTrain, liveFeedStatus, liveStatusByTrain, liveTrainStatus, selectedTrainNumber]);

  const fleetLivePlanResolution = useMemo(() => {
    if (!dataset || !baseFleetActiveTrain) return null;
    const fleetMatch =
      (selectedTrainNumber
        ? dataset.trains.find(
            (t) => normalizeTrainNumber(t.trainNumber) === normalizeTrainNumber(selectedTrainNumber)
          )
        : undefined) ?? baseFleetActiveTrain;
    return resolveFleetTrainWithLiveOverlay(
      fleetMatch,
      fleetBaseLiveStatus,
      dataset.corridor.totalDistanceKm
    );
  }, [baseFleetActiveTrain, dataset, fleetBaseLiveStatus, selectedTrainNumber]);

  const isOverlayLiveTakeover = Boolean(effectiveRealTrainOverlay?.match.liveFullRouteTakeover);
  const isFleetLiveTakeover = Boolean(
    !selectedRealTrainOverlay && fleetLivePlanResolution?.replacedLocalStopsWithLive
  );

  const activeStitchPlan = useMemo(() => {
    if (!dataset) return null;
    const overlay =
      effectiveRealTrainOverlay &&
      isOverlayMatchingCorridor(effectiveRealTrainOverlay, dataset.corridor.id)
        ? effectiveRealTrainOverlay
        : null;
    if (overlay) {
      return resolveStitchPlanForTrain({
        trainNumber: overlay.match.trainNumber,
        baseCorridorId: isOverlayLiveTakeover
          ? overlay.match.corridorId
          : dataset.corridor.id,
        stops: overlay.match.realStops,
        overlayFromCode: overlay.match.fromCode,
        fromSearchOverlay: true,
        isLiveFullRouteTakeover: isOverlayLiveTakeover,
        allowDirectBridge: true,
      });
    }
    if (!selectedTrainNumber) return null;
    const fleetMatch =
      dataset.trains.find(
        (t) => normalizeTrainNumber(t.trainNumber) === normalizeTrainNumber(selectedTrainNumber)
      ) ?? baseFleetActiveTrain;
    // Use full live stops for corridor-fleet trains when live endpoints are consistent or
    // triggered a full-route live takeover (e.g. 12109 CSMT -> DR -> KYN -> MMR on #171),
    // while keeping local stops when a partial live mismatch is blocked.
    const stitchStops = !fleetLivePlanResolution?.liveMismatchBlocked
      ? (fleetLivePlanResolution?.stitchStops ?? fleetMatch?.stops)
      : fleetMatch?.stops;
    const corridorCodeSet = new Set(dataset.stations.map((s) => s.code.trim().toUpperCase()));
    const fleetExtendsBeyondCorridor = Boolean(
      stitchStops?.some((s) => {
        const code = ('stationCode' in s ? s.stationCode : s[0]).trim().toUpperCase();
        return code && !corridorCodeSet.has(code);
      })
    );
    return resolveStitchPlanForTrain({
      trainNumber: selectedTrainNumber,
      baseCorridorId: isFleetLiveTakeover
        ? (fleetLivePlanResolution?.mappedLiveCorridor?.corridorId ?? dataset.corridor.id)
        : dataset.corridor.id,
      stops: stitchStops,
      fromSearchOverlay: isFleetLiveTakeover,
      isLiveFullRouteTakeover: isFleetLiveTakeover,
      allowDirectBridge: isFleetLiveTakeover || fleetExtendsBeyondCorridor,
    });
  }, [
    baseFleetActiveTrain,
    dataset,
    effectiveRealTrainOverlay,
    fleetLivePlanResolution,
    isFleetLiveTakeover,
    isOverlayLiveTakeover,
    selectedTrainNumber,
  ]);

  const liveTakeoverTargetCorridorId = useMemo(() => {
    if (isOverlayLiveTakeover && effectiveRealTrainOverlay) {
      const candidate =
        activeStitchPlan?.baseCorridorId ?? effectiveRealTrainOverlay.match.corridorId;
      return candidate && !candidate.startsWith('DIRECT:') ? candidate : null;
    }
    if (isFleetLiveTakeover && fleetLivePlanResolution) {
      const candidate =
        activeStitchPlan?.baseCorridorId ??
        fleetLivePlanResolution.mappedLiveCorridor?.corridorId ??
        null;
      return candidate && !candidate.startsWith('DIRECT:') ? candidate : null;
    }
    return null;
  }, [
    activeStitchPlan?.baseCorridorId,
    effectiveRealTrainOverlay,
    fleetLivePlanResolution,
    isFleetLiveTakeover,
    isOverlayLiveTakeover,
  ]);

  useEffect(() => {
    if (!liveTakeoverTargetCorridorId) return;
    const isKnownCorridor = CORRIDOR_REGISTRY.some((c) => c.id === liveTakeoverTargetCorridorId);

    if (isOverlayLiveTakeover && effectiveRealTrainOverlay && selectedRealTrainOverlay) {
      if (
        !shouldApplyLiveTakeoverHandoff({
          datasetCorridorId: dataset?.corridor.id,
          selectedCorridorId,
          takeoverTrainNumber: effectiveRealTrainOverlay.match.trainNumber,
          pendingSwitch: pendingTrainSwitchRef.current,
          lockedSearchedTrainNumber: lockedSearchedTrainRef.current,
        })
      ) {
        return;
      }
      const needsOverlayUpdate =
        selectedRealTrainOverlay.corridorId !== liveTakeoverTargetCorridorId ||
        selectedRealTrainOverlay.match.corridorId !== liveTakeoverTargetCorridorId ||
        !selectedRealTrainOverlay.match.liveFullRouteTakeover;
      if (needsOverlayUpdate) {
        const nextOverlay = {
          corridorId: liveTakeoverTargetCorridorId,
          match: {
            ...effectiveRealTrainOverlay.match,
            corridorId: liveTakeoverTargetCorridorId,
          },
        };
        selectedRealTrainOverlayRef.current = nextOverlay;
        setSelectedRealTrainOverlay(nextOverlay);
      }
      if (isKnownCorridor && selectedCorridorId !== liveTakeoverTargetCorridorId) {
        const effectiveDayOffset = pendingTrainSwitchRef.current?.dayOffset ?? selectedRunDay;
        lockedSearchedTrainRef.current = effectiveRealTrainOverlay.match.trainNumber;
        pendingTrainSwitchRef.current = {
          corridorId: liveTakeoverTargetCorridorId,
          trainNumber: effectiveRealTrainOverlay.match.trainNumber,
          preserveRequestedTrainNumber: true,
          dayOffset: effectiveDayOffset,
          nextCameraMode: 'OVERVIEW',
          highlightFullCorridor: true,
          targetStationCode: effectiveRealTrainOverlay.match.fromCode,
          preserveTimelineSelection: effectiveRealTrainOverlay.match.fromCode,
        };
        setHighlightedTrainNumber(null);
        setHighlightedCorridorId(liveTakeoverTargetCorridorId);
        setOutsideCorridorNotice(null);
        setSelectedCorridorId(liveTakeoverTargetCorridorId);
      }
      return;
    }

    if (isFleetLiveTakeover && fleetLivePlanResolution) {
      if (
        !shouldApplyLiveTakeoverHandoff({
          datasetCorridorId: dataset?.corridor.id,
          selectedCorridorId,
          takeoverTrainNumber: fleetLivePlanResolution.train.trainNumber,
          pendingSwitch: pendingTrainSwitchRef.current,
          lockedSearchedTrainNumber: lockedSearchedTrainRef.current,
        })
      ) {
        return;
      }
      const promotedMatch = buildRealMatchFromFleetLiveTakeover(
        fleetLivePlanResolution,
        liveTakeoverTargetCorridorId,
        effectiveStationIndex
      );
      if (!promotedMatch) return;
      lockedSearchedTrainRef.current = promotedMatch.trainNumber;
      const nextOverlay = {
        corridorId: liveTakeoverTargetCorridorId,
        match: promotedMatch,
      };
      selectedRealTrainOverlayRef.current = nextOverlay;
      setSelectedRealTrainOverlay(nextOverlay);
      setOutsideCorridorNotice(null);
      if (isKnownCorridor && selectedCorridorId !== liveTakeoverTargetCorridorId) {
        const effectiveDayOffset = pendingTrainSwitchRef.current?.dayOffset ?? selectedRunDay;
        pendingTrainSwitchRef.current = {
          corridorId: liveTakeoverTargetCorridorId,
          trainNumber: promotedMatch.trainNumber,
          preserveRequestedTrainNumber: true,
          dayOffset: effectiveDayOffset,
          nextCameraMode: 'OVERVIEW',
          highlightFullCorridor: true,
          targetStationCode: promotedMatch.fromCode,
          preserveTimelineSelection: promotedMatch.fromCode,
        };
        setHighlightedTrainNumber(null);
        setHighlightedCorridorId(liveTakeoverTargetCorridorId);
        setSelectedCorridorId(liveTakeoverTargetCorridorId);
      }
    }
  }, [
    dataset?.corridor.id,
    effectiveRealTrainOverlay,
    effectiveStationIndex,
    fleetLivePlanResolution,
    isFleetLiveTakeover,
    isOverlayLiveTakeover,
    liveTakeoverTargetCorridorId,
    selectedCorridorId,
    selectedRealTrainOverlay,
    selectedRunDay,
  ]);

  useEffect(() => {
    if (!dataset || !activeStitchPlan) return;
    const cache = stitchedSegmentCacheRef.current;
    if (!cache[dataset.corridor.id]) {
      cache[dataset.corridor.id] = dataset;
    }

    const fetchIds = Array.from(
      new Set([
        ...activeStitchPlan.requiredCorridorIds,
        ...activeStitchPlan.optionalSplices.map((s) => s.corridorId),
      ])
    );

    // Hydrate React state immediately for any required segment already cached in ref
    const cachedNotInState: Record<string, CorridorDataset> = {};
    for (const id of fetchIds) {
      if (cache[id] && !stitchedSegmentsById[id]) {
        cachedNotInState[id] = cache[id]!;
      }
    }
    if (Object.keys(cachedNotInState).length > 0) {
      setStitchedSegmentsById((prev) => ({ ...prev, ...cachedNotInState }));
    }

    const missingIds = fetchIds.filter((id) => {
      if (cache[id] || stitchedSegmentsById[id]) return false;
      if (stitchedFetchingRef.current.has(id)) return false;
      return true;
    });
    if (missingIds.length === 0) return;

    for (const id of missingIds) {
      stitchedFetchingRef.current.add(id);
    }

    void Promise.all(
      missingIds.map(async (id) => {
        try {
          const entry = getCorridorRegistryEntry(id);
          const res = await fetch(entry.dataUrl);
          if (!res.ok) return null;
          const data = (await res.json()) as CorridorDataset;
          cache[id] = data;
          return [id, data] as const;
        } catch {
          return null;
        } finally {
          stitchedFetchingRef.current.delete(id);
        }
      })
    ).then((loaded) => {
      // Only guard on component unmount — never drop completed segment fetches when dataset
      // swaps mid-flight during a reassigned-number live takeover handoff.
      if (!isMountedRef.current) return;
      const updates: Record<string, CorridorDataset> = {};
      for (const item of loaded) {
        if (item) {
          cache[item[0]] = item[1];
          updates[item[0]] = item[1];
        }
      }
      if (Object.keys(updates).length > 0) {
        setStitchedSegmentsById((prev) => ({ ...prev, ...updates }));
      }
    });
  }, [activeStitchPlan, dataset, stitchedSegmentsById]);

  const stitchedSceneDataset = useMemo(() => {
    if (!dataset || !activeStitchPlan) return null;

    const mergedSegments: Record<string, CorridorDataset> = {
      ...stitchedSegmentCacheRef.current,
      ...stitchedSegmentsById,
      [dataset.corridor.id]: dataset,
    };
    const optionalKey = activeStitchPlan.optionalSplices
      .map((s) => (mergedSegments[s.corridorId] ? s.stationCode : ''))
      .join(',');
    const overlay =
      effectiveRealTrainOverlay &&
      isOverlayMatchingCorridor(effectiveRealTrainOverlay, dataset.corridor.id)
        ? effectiveRealTrainOverlay.match
        : null;
    const liveFullTakeover = Boolean(
      overlay
        ? overlay.liveFullRouteTakeover ||
            (overlayLiveStatus?.source === 'live' &&
              buildRealTrainFromLiveOverride(overlayLiveStatus))
        : fleetLivePlanResolution?.replacedLocalStopsWithLive
    );
    const liveEndpointConsistent = Boolean(
      overlay &&
        !overlay.liveEndpointMismatch &&
        isLiveTrainEndpointConsistentWithLocal(
          overlay.realStops.map((s) => s[0]),
          overlayLiveStatus
        ).consistent
    );
    const safeLiveForStitch = overlay
      ? liveFullTakeover || liveEndpointConsistent
        ? overlayLiveStatus
        : null
      : !fleetLivePlanResolution?.liveMismatchBlocked &&
          (fleetLivePlanResolution?.replacedLocalStopsWithLive ||
            Boolean(fleetLivePlanResolution?.liveRealTrain))
        ? fleetBaseLiveStatus
        : null;
    const liveStopSig = safeLiveForStitch?.stops.length
      ? `${safeLiveForStitch.trainName ?? ''}:${safeLiveForStitch.stops[0]?.stationCode ?? ''}:${safeLiveForStitch.stops[safeLiveForStitch.stops.length - 1]?.stationCode ?? ''}:${safeLiveForStitch.stops.length}`
      : '';
    const cacheKey = `${activeStitchPlan.planKey}|${dataset.corridor.id}:${dataset.stations.length}|opt:${optionalKey}|si:${effectiveStationIndex ? '1' : '0'}|ov:${overlay?.trainNumber ?? ''}:${overlay?.fromCode ?? ''}:${overlay?.toCode ?? ''}|lv:${liveStopSig}`;
    if (stitchedDatasetCacheRef.current?.cacheKey === cacheKey) {
      return stitchedDatasetCacheRef.current.dataset;
    }

    const stitched = buildStitchedDatasetFromPlan({
      plan: activeStitchPlan,
      datasetsById: mergedSegments,
      baseDataset: dataset.corridor.id === activeStitchPlan.baseCorridorId ? dataset : undefined,
      overlayMatch: overlay,
      liveOverlay: safeLiveForStitch,
      stationIndex: effectiveStationIndex,
    });
    if (stitched) {
      stitchedDatasetCacheRef.current = { cacheKey, dataset: stitched };
      return stitched;
    }
    return null;
  }, [
    activeStitchPlan,
    dataset,
    effectiveRealTrainOverlay,
    effectiveStationIndex,
    fleetBaseLiveStatus,
    fleetLivePlanResolution?.liveMismatchBlocked,
    fleetLivePlanResolution?.liveRealTrain,
    fleetLivePlanResolution?.replacedLocalStopsWithLive,
    overlayLiveStatus,
    stitchedSegmentsById,
  ]);

  const isStitchedCorridor = Boolean(stitchedSceneDataset);

  const sceneDataset = useMemo(() => {
    const base = stitchedSceneDataset ?? dataset;
    if (!base) return null;
    const overlay =
      effectiveRealTrainOverlay &&
      isOverlayMatchingCorridor(effectiveRealTrainOverlay, base.corridor.id)
        ? effectiveRealTrainOverlay.match
        : null;
    if (!overlay) return base;
    const targetNorm = normalizeTrainNumber(overlay.trainNumber);
    if (base.trains.some((t) => normalizeTrainNumber(t.trainNumber) === targetNorm)) {
      return base;
    }
    const overlayModel = buildRealTrainCorridorModel(
      overlay,
      base.corridor.totalDistanceKm,
      overlayLiveStatus?.source === 'live' ? overlayLiveStatus : null,
      base.stations
    );
    return ensureActiveOverlayTrainInDataset(base, overlayModel, overlay.realStops);
  }, [dataset, effectiveRealTrainOverlay, overlayLiveStatus, stitchedSceneDataset]);

  simEmitIntervalRef.current = resolveSimulationEmitIntervalMs(
    sceneDataset?.stations.length ?? dataset?.stations.length ?? 0,
    viewMode === 'LANDING'
  );

  const stitchedSimBase = useMemo(() => {
    if (!sceneDataset || !dataset || sceneDataset === dataset) return null;
    const cacheKey = `${sceneDataset.corridor.id}:${sceneDataset.stations.length}:${sceneDataset.corridor.totalDistanceKm}:${sceneDataset.trains[0]?.trainNumber ?? ''}`;
    if (stitchedSimBaseCacheRef.current?.key === cacheKey) {
      return stitchedSimBaseCacheRef.current.state;
    }
    const created = createSimulationState(sceneDataset);
    stitchedSimBaseCacheRef.current = { key: cacheKey, state: created };
    return created;
  }, [dataset, sceneDataset]);

  const sceneSimState = useMemo(() => {
    if (!simState) return null;
    if (!stitchedSimBase) return simState;
    return {
      ...stitchedSimBase,
      elapsedSimMins: simState.elapsedSimMins,
      baseClockMins: simState.baseClockMins,
      istSynced: simState.istSynced,
      deadZoneActive: simState.deadZoneActive,
      runDayOffsetByTrain: simState.runDayOffsetByTrain,
      holdShiftMinsByTrain: simState.holdShiftMinsByTrain,
    };
  }, [simState, stitchedSimBase]);

  useEffect(() => {
    if (!isStitchedCorridor || !sceneDataset) return;
    if (timelineSelectedStationCode) {
      const code = timelineSelectedStationCode.trim().toUpperCase();
      const focusRes = resolveCorridorStationFocus(
        code,
        sceneDataset.stations,
        effectiveRealTrainOverlay?.match.realStops.map((rs) => ({
          stationCode: rs[0],
          distanceKm: rs[3],
        })) ?? sceneDataset.trains[0]?.stops,
        {
          totalDistanceKm: sceneDataset.corridor.totalDistanceKm,
          stationIndex: effectiveStationIndex,
        }
      );
      if (!focusRes.outsideCorridorMap) {
        if (focusRes.focusStationCode && selectedStationCode !== focusRes.focusStationCode) {
          setSelectedStationCode(focusRes.focusStationCode);
        }
        const nextFocusKm =
          focusRes.interpolatedOnTrack && typeof focusRes.focusDistanceKm === 'number'
            ? focusRes.focusDistanceKm
            : null;
        setSelectedStationFocusKm((prev) => (prev === nextFocusKm ? prev : nextFocusKm));
        setOutsideCorridorNotice(null);
        return;
      }
    }
    if (
      selectedStationCode &&
      !sceneDataset.stations.some((s) => s.code.toUpperCase() === selectedStationCode.toUpperCase())
    ) {
      const fallbackCode = sceneDataset.stations[0]?.code ?? null;
      if (fallbackCode) {
        setSelectedStationCode(fallbackCode);
        setSelectedStationFocusKm(null);
        setOutsideCorridorNotice(null);
      }
    }
  }, [
    effectiveRealTrainOverlay,
    effectiveStationIndex,
    isStitchedCorridor,
    sceneDataset,
    selectedStationCode,
    timelineSelectedStationCode,
  ]);

  const realRunningDaysByTrain = useMemo<Readonly<Record<string, readonly number[]>>>(() => {
    const map: Record<string, readonly number[]> = {};
    for (const rt of realTimetableMeta?.trains ?? []) {
      if (rt.runningDays && rt.runningDays.length > 0 && rt.runningDays.length < 7) {
        map[rt.number] = rt.runningDays;
        const norm = normalizeTrainNumber(rt.number);
        if (norm) map[norm] = rt.runningDays;
      }
    }
    return map;
  }, [realTimetableMeta]);

  const fleetSnapshot = useMemo<FleetTelemetrySnapshot>(() => {
    if (!sceneDataset || !sceneSimState) {
      return { telemetryByTrain: {}, nextStationByTrain: {}, clockMinsByTrain: {} };
    }
    return computeFleetTelemetry(sceneDataset, sceneSimState, undefined, realRunningDaysByTrain);
  }, [realRunningDaysByTrain, sceneDataset, sceneSimState]);

  const fleetActiveTrain = useMemo(() => {
    if (!sceneDataset) return null;
    const overlayTrainNumber =
      effectiveRealTrainOverlay &&
      isOverlayMatchingCorridor(effectiveRealTrainOverlay, sceneDataset.corridor.id)
        ? effectiveRealTrainOverlay.match.trainNumber
        : null;
    return resolvePreferredFleetActiveTrain(
      sceneDataset.trains,
      selectedTrainNumber,
      overlayTrainNumber
    );
  }, [effectiveRealTrainOverlay, sceneDataset, selectedTrainNumber]);

  useEffect(() => {
    if (!sceneDataset || !effectiveRealTrainOverlay) return;
    if (!isOverlayMatchingCorridor(effectiveRealTrainOverlay, sceneDataset.corridor.id)) return;
    const targetNorm = normalizeTrainNumber(effectiveRealTrainOverlay.match.trainNumber);
    const matchedStitchedTrain = sceneDataset.trains.find(
      (t) => normalizeTrainNumber(t.trainNumber) === targetNorm
    );
    if (!matchedStitchedTrain) return;
    if (selectedTrainNumber !== matchedStitchedTrain.trainNumber) {
      setSelectedTrainNumber(matchedStitchedTrain.trainNumber);
      setSelectedCoachUnitIdx(getDefaultPassengerCoachIdx(matchedStitchedTrain));
      setSelectedSeatNumber(1);
      setCoachInteriorOpen(false);
      setCoachSeatPovOpen(false);
    }
    if (highlightedTrainNumber && highlightedTrainNumber !== matchedStitchedTrain.trainNumber) {
      setHighlightedTrainNumber(matchedStitchedTrain.trainNumber);
    }
  }, [
    effectiveRealTrainOverlay,
    highlightedTrainNumber,
    sceneDataset,
    selectedTrainNumber,
  ]);

  const telemetryReferenceDistanceKm = useMemo(() => {
    if (!sceneDataset) return 1;
    if (
      effectiveRealTrainOverlay &&
      isOverlayMatchingCorridor(effectiveRealTrainOverlay, sceneDataset.corridor.id)
    ) {
      return Math.max(
        sceneDataset.corridor.totalDistanceKm,
        effectiveRealTrainOverlay.match.corridorDistanceKm
      );
    }
    if (fleetLivePlanResolution?.replacedLocalStopsWithLive && fleetLivePlanResolution.liveRealTrain) {
      const liveStops = fleetLivePlanResolution.liveRealTrain.stops;
      return Math.max(
        sceneDataset.corridor.totalDistanceKm,
        liveStops[liveStops.length - 1]?.[3] ?? 1
      );
    }
    return sceneDataset.corridor.totalDistanceKm;
  }, [effectiveRealTrainOverlay, fleetLivePlanResolution, sceneDataset]);

  const activeFleetLiveResolution = useMemo(() => {
    if (!sceneDataset || !fleetActiveTrain) return null;
    const fleetNorm = normalizeTrainNumber(fleetActiveTrain.trainNumber);
    const directFleetOverlay =
      liveTrainStatus &&
      liveTrainStatus.source === 'live' &&
      normalizeTrainNumber(liveTrainStatus.trainNumber) === fleetNorm
        ? liveTrainStatus
        : liveStatusByTrain[fleetActiveTrain.trainNumber] ?? liveStatusByTrain[fleetNorm] ?? null;
    const fleetLiveOverlay = resolveLiveFeedStatusForTrain({
      trainNumber: fleetActiveTrain.trainNumber,
      directLiveStatus: directFleetOverlay,
      liveFeedStatus,
    });
    return resolveFleetTrainWithLiveOverlay(
      fleetActiveTrain,
      fleetLiveOverlay,
      telemetryReferenceDistanceKm,
      isStitchedCorridor ? sceneDataset.stations : undefined
    );
  }, [
    fleetActiveTrain,
    isStitchedCorridor,
    liveFeedStatus,
    liveStatusByTrain,
    liveTrainStatus,
    sceneDataset,
    telemetryReferenceDistanceKm,
  ]);

  const activeTrain = useMemo(() => {
    if (!sceneDataset) return fleetActiveTrain;
    if (
      effectiveRealTrainOverlay &&
      isOverlayMatchingCorridor(effectiveRealTrainOverlay, sceneDataset.corridor.id)
    ) {
      const overlayForTrain = overlayLiveStatus;
      const hasFullLiveTimetable = Boolean(
        overlayForTrain?.source === 'live' && buildRealTrainFromLiveOverride(overlayForTrain)
      );
      const endpointConsistent =
        !effectiveRealTrainOverlay.match.liveEndpointMismatch &&
        isLiveTrainEndpointConsistentWithLocal(
          effectiveRealTrainOverlay.match.realStops.map((s) => s[0]),
          overlayForTrain
        ).consistent;
      const realModel = buildRealTrainCorridorModel(
        effectiveRealTrainOverlay.match,
        telemetryReferenceDistanceKm,
        overlayForTrain
      );
      const overriddenModel = hasFullLiveTimetable
        ? realModel
        : applyTrainModelTimetableOverride(
            realModel,
            sceneDataset.stations,
            endpointConsistent ? overlayForTrain : null
          );
      return isStitchedCorridor
        ? alignTrainModelToStitchedCorridor(
            overriddenModel,
            sceneDataset.stations,
            effectiveRealTrainOverlay.match.realStops
          )
        : overriddenModel;
    }
    if (!fleetActiveTrain || !activeFleetLiveResolution) return fleetActiveTrain;
    if (
      activeFleetLiveResolution.replacedLocalStopsWithLive ||
      fleetLivePlanResolution?.replacedLocalStopsWithLive
    ) {
      const liveSourceTrain = activeFleetLiveResolution.replacedLocalStopsWithLive
        ? activeFleetLiveResolution.train
        : (fleetLivePlanResolution?.train ?? activeFleetLiveResolution.train);
      const liveRealStops =
        activeFleetLiveResolution.liveRealTrain?.stops ??
        fleetLivePlanResolution?.liveRealTrain?.stops;
      return isStitchedCorridor
        ? alignTrainModelToStitchedCorridor(
            liveSourceTrain,
            sceneDataset.stations,
            liveRealStops
          )
        : liveSourceTrain;
    }
    if (activeFleetLiveResolution.liveMismatchBlocked) {
      return applyTrainModelTimetableOverride(fleetActiveTrain, sceneDataset.stations, null);
    }
    const fleetNorm = normalizeTrainNumber(fleetActiveTrain.trainNumber);
    const directFleetOverlay =
      liveTrainStatus &&
      liveTrainStatus.source === 'live' &&
      normalizeTrainNumber(liveTrainStatus.trainNumber) === fleetNorm
        ? liveTrainStatus
        : liveStatusByTrain[fleetActiveTrain.trainNumber] ?? liveStatusByTrain[fleetNorm] ?? null;
    const fleetLiveOverlay = resolveLiveFeedStatusForTrain({
      trainNumber: fleetActiveTrain.trainNumber,
      directLiveStatus: directFleetOverlay,
      liveFeedStatus,
    });
    const overriddenBase = applyTrainModelTimetableOverride(
      activeFleetLiveResolution.train,
      sceneDataset.stations,
      fleetLiveOverlay
    );
    return isStitchedCorridor
      ? alignTrainModelToStitchedCorridor(overriddenBase, sceneDataset.stations)
      : overriddenBase;
  }, [
    activeFleetLiveResolution,
    effectiveRealTrainOverlay,
    fleetActiveTrain,
    fleetLivePlanResolution,
    isStitchedCorridor,
    liveFeedStatus,
    liveStatusByTrain,
    liveTrainStatus,
    overlayLiveStatus,
    sceneDataset,
    telemetryReferenceDistanceKm,
  ]);

  const activeEffectiveSimMins = useMemo(() => {
    if (!sceneSimState || !activeTrain) return 0;
    if (
      effectiveRealTrainOverlay &&
      isOverlayMatchingCorridor(effectiveRealTrainOverlay, sceneDataset?.corridor.id)
    ) {
      return getCorridorClockMinutes(sceneSimState);
    }
    return getTrainEffectiveClockMinutes(sceneSimState, activeTrain);
  }, [activeTrain, effectiveRealTrainOverlay, sceneDataset?.corridor.id, sceneSimState]);

  const corridorSignals = useMemo(() => {
    if (!sceneDataset) return null;
    return buildCorridorSignals(sceneDataset.stations, sceneDataset.corridor.totalDistanceKm);
  }, [sceneDataset]);

  const evaluatedSignals = useMemo(() => {
    if (!sceneDataset || !corridorSignals) return undefined;
    return evaluateBlockSignals(
      corridorSignals,
      sceneDataset.trains,
      fleetSnapshot.telemetryByTrain,
      sceneDataset.corridor.totalDistanceKm
    );
  }, [corridorSignals, fleetSnapshot.telemetryByTrain, sceneDataset]);

  const selectedStation = useMemo(() => {
    if (!sceneDataset || !selectedStationCode) return null;
    return sceneDataset.stations.find((s) => s.code === selectedStationCode) ?? null;
  }, [sceneDataset, selectedStationCode]);

  const fleetSummary = useMemo(() => {
    if (!sceneDataset || !sceneSimState) return undefined;
    return summarizeFleetActivity(
      sceneDataset.trains,
      fleetSnapshot.telemetryByTrain,
      getCorridorClockMinutes(sceneSimState)
    );
  }, [fleetSnapshot.telemetryByTrain, sceneDataset, sceneSimState]);

  const corridorHighlighted = isActiveCorridorHighlighted(
    highlightedCorridorId,
    sceneDataset?.corridor.id
  );
  const highlightedStopCodes = useMemo(() => {
    if (!corridorHighlighted || !sceneDataset || !highlightedTrainNumber) return [];
    const targetTrain = sceneDataset.trains.find((t) => t.trainNumber === highlightedTrainNumber);
    return targetTrain ? targetTrain.stops.map((s) => s.stationCode) : [];
  }, [corridorHighlighted, highlightedTrainNumber, sceneDataset]);

  const isLiveFullRouteTakeover = Boolean(
    (isOverlayLiveTakeover ||
      fleetLivePlanResolution?.replacedLocalStopsWithLive ||
      activeFleetLiveResolution?.replacedLocalStopsWithLive) &&
      activeTrain
  );

  const isRealTrainActive = Boolean(
    sceneDataset &&
      activeTrain &&
      ((effectiveRealTrainOverlay &&
        isOverlayMatchingCorridor(effectiveRealTrainOverlay, sceneDataset.corridor.id)) ||
        isLiveFullRouteTakeover)
  );

  const isPartialLiveMismatchBlocked = Boolean(
    (effectiveRealTrainOverlay?.match.liveEndpointMismatch &&
      effectiveRealTrainOverlay.corridorId === sceneDataset?.corridor.id) ||
      (!selectedRealTrainOverlay && activeFleetLiveResolution?.liveMismatchBlocked)
  );

  const partialLiveMismatchWarning =
    (effectiveRealTrainOverlay?.match.liveEndpointMismatch &&
    effectiveRealTrainOverlay.corridorId === sceneDataset?.corridor.id
      ? effectiveRealTrainOverlay.match.liveMismatchWarning
      : null) ??
    (!selectedRealTrainOverlay ? activeFleetLiveResolution?.mismatchWarning ?? null : null);

  const hasTrainTimetableOverride = Boolean(
    activeTrain && getTimetableOverrideRule(activeTrain.trainNumber)
  );

  const dynamicRouteResolution = useMemo(() => {
    if ((!isRealTrainActive && !hasTrainTimetableOverride) || !activeTrain || !sceneDataset) {
      return null;
    }
    return resolveDynamicRealTrainRoute(activeTrain.stops, {
      corridorStations: sceneDataset.stations,
      corridorWaypoints: sceneDataset.corridor.waypoints,
      stationIndex: effectiveStationIndex,
    });
  }, [
    activeTrain,
    effectiveStationIndex,
    hasTrainTimetableOverride,
    isRealTrainActive,
    sceneDataset,
  ]);

  const dynamicRouteActive = Boolean(
    dynamicRouteResolution?.extendsBeyondCorridor &&
      dynamicRouteResolution.waypoints.length >= 2
  );

  const rawActiveLiveStatus = useMemo(() => {
    if (!activeTrain || isPartialLiveMismatchBlocked) return null;
    const activeNorm = normalizeTrainNumber(activeTrain.trainNumber);
    const directLiveStatus =
      liveTrainStatus && normalizeTrainNumber(liveTrainStatus.trainNumber) === activeNorm
        ? liveTrainStatus
        : liveStatusByTrain[activeTrain.trainNumber] ?? liveStatusByTrain[activeNorm] ?? null;
    const fleetBase = fleetActiveTrain
      ? fleetSnapshot.telemetryByTrain[fleetActiveTrain.trainNumber]
      : undefined;
    return resolveLiveFeedStatusForTrain({
      trainNumber: activeTrain.trainNumber,
      directLiveStatus,
      liveFeedStatus,
      fleetTrainDelayMins: fleetBase?.delayMins,
      fleetTrainLastUpdatedIso: fleetBase?.lastUpdated ?? null,
    });
  }, [
    activeTrain,
    fleetActiveTrain,
    fleetSnapshot.telemetryByTrain,
    isPartialLiveMismatchBlocked,
    liveFeedStatus,
    liveStatusByTrain,
    liveTrainStatus,
  ]);

  const activeLiveStatus = useMemo(
    () =>
      filterLiveStatusForSelectedRunDay({
        liveStatus: rawActiveLiveStatus,
        selectedRunDay,
      }),
    [rawActiveLiveStatus, selectedRunDay]
  );

  const liveGatedOutForSelectedRunDay = Boolean(
    rawActiveLiveStatus?.source === 'live' && !activeLiveStatus
  );

  const realTrainScheduledState = useMemo<DelayAdjustedProgressResult | null>(() => {
    const needsRunDayOrRealProgress =
      isRealTrainActive ||
      hasTrainTimetableOverride ||
      selectedRunDay !== 0 ||
      liveGatedOutForSelectedRunDay;
    if (!needsRunDayOrRealProgress || !activeTrain || !sceneDataset) {
      return null;
    }
    const fleetBaseDelay = fleetActiveTrain
      ? (fleetSnapshot.telemetryByTrain[fleetActiveTrain.trainNumber]?.delayMins ?? 0)
      : 0;
    const fallbackDelay = liveGatedOutForSelectedRunDay
      ? 0
      : resolveSearchFallbackDelayMins({
          isRealTrainActive,
          fleetBaseDelayMins: fleetBaseDelay,
          liveFeedSource: liveFeedStatus.source,
        });
    const normNum = normalizeTrainNumber(activeTrain.trainNumber);
    const enrichedRunningDays =
      activeTrain.runningDays ??
      realRunningDaysByTrain[activeTrain.trainNumber] ??
      realRunningDaysByTrain[normNum];
    const effectiveTrainForProgress =
      enrichedRunningDays && !activeTrain.runningDays
        ? { ...activeTrain, runningDays: enrichedRunningDays }
        : activeTrain;
    return resolveDelayAdjustedTrainProgress(
      effectiveTrainForProgress,
      activeEffectiveSimMins,
      fallbackDelay,
      telemetryReferenceDistanceKm,
      activeLiveStatus,
      {
        corridorStations: sceneDataset.stations,
        stationIndex: effectiveStationIndex,
        selectedRunDay,
      }
    );
  }, [
    activeEffectiveSimMins,
    activeLiveStatus,
    activeTrain,
    effectiveStationIndex,
    fleetActiveTrain,
    fleetSnapshot.telemetryByTrain,
    hasTrainTimetableOverride,
    isRealTrainActive,
    liveFeedStatus.source,
    liveGatedOutForSelectedRunDay,
    realRunningDaysByTrain,
    sceneDataset,
    selectedRunDay,
    telemetryReferenceDistanceKm,
  ]);

  const activeLifecycleInfo = useMemo<{
    state?: TrainRunLifecycleState;
    nextRunLabel: string | null;
  }>(() => {
    if (realTrainScheduledState) {
      return {
        state: realTrainScheduledState.lifecycleState,
        nextRunLabel: realTrainScheduledState.nextRunLabel ?? null,
      };
    }
    if (activeTrain) {
      const fleetLife = fleetSnapshot.lifecycleByTrain?.[activeTrain.trainNumber];
      if (fleetLife) {
        return {
          state: fleetLife.state,
          nextRunLabel: fleetLife.nextRunLabel,
        };
      }
    }
    return { state: undefined, nextRunLabel: null };
  }, [activeTrain, fleetSnapshot.lifecycleByTrain, realTrainScheduledState]);

  const selectorLifecycleByTrain = useMemo(() => {
    const base = fleetSnapshot.lifecycleByTrain ?? {};
    if (!fleetActiveTrain || !activeLifecycleInfo.state) {
      return base;
    }
    return {
      ...base,
      [fleetActiveTrain.trainNumber]: {
        state: activeLifecycleInfo.state,
        nextRunLabel: activeLifecycleInfo.nextRunLabel,
      },
    };
  }, [activeLifecycleInfo, fleetActiveTrain, fleetSnapshot.lifecycleByTrain]);

  const activeTelemetry = useMemo(() => {
    const fleetBase = fleetActiveTrain
      ? fleetSnapshot.telemetryByTrain[fleetActiveTrain.trainNumber]
      : undefined;

    if (activeTrain && realTrainScheduledState) {
      const deadZoneActive = Boolean(sceneSimState?.deadZoneActive);
      const signalSource = realTrainScheduledState.hasLiveDelay
        ? ('GPS' as const)
        : deadZoneActive ||
            isRealTrainActive ||
            liveGatedOutForSelectedRunDay ||
            selectedRunDay !== 0
          ? ('SCHEDULE_INTERPOLATED' as const)
          : (fleetBase?.signalSource ?? ('GPS' as const));
      const status =
        deadZoneActive && !realTrainScheduledState.hasLiveDelay
          ? ('SIGNAL_ESTIMATED' as const)
          : realTrainScheduledState.status;
      return {
        trainNumber: activeTrain.trainNumber,
        currentKm: realTrainScheduledState.currentKm,
        speedKmph: realTrainScheduledState.speedKmph,
        delayMins: realTrainScheduledState.delayMins,
        status,
        signalSource,
        lastUpdated: resolveActiveTelemetryLastUpdated({
          signalSource,
          deadZoneActive,
          liveFetchedAtIso:
            activeLiveStatus?.source === 'live' ? activeLiveStatus.fetchedAtIso : null,
          fleetLastUpdatedIso: fleetBase?.lastUpdated ?? null,
          fallbackAnchorIso: schedulePingAnchorIso,
        }),
      };
    }

    if (!fleetBase) return undefined;
    if (activeLiveStatus && activeLiveStatus.source === 'live') {
      return {
        ...fleetBase,
        delayMins: activeLiveStatus.delayMinutes,
        lastUpdated: activeLiveStatus.fetchedAtIso || fleetBase.lastUpdated,
      };
    }
    return fleetBase;
  }, [
    activeLiveStatus,
    activeTrain,
    fleetActiveTrain,
    fleetSnapshot.telemetryByTrain,
    isRealTrainActive,
    liveGatedOutForSelectedRunDay,
    realTrainScheduledState,
    sceneSimState?.deadZoneActive,
    schedulePingAnchorIso,
    selectedRunDay,
  ]);

  const canvasTelemetryByTrain = useMemo(
    () =>
      mergeCanvasTelemetryOverride(
        fleetSnapshot.telemetryByTrain,
        fleetActiveTrain?.trainNumber,
        activeTrain,
        activeTelemetry
      ),
    [activeTelemetry, activeTrain, fleetActiveTrain?.trainNumber, fleetSnapshot.telemetryByTrain]
  );

  useEffect(() => {
    if (!activeTrain || !liveApiConfigured) {
      setLiveTrainStatus(null);
      return;
    }
    const cached = getCachedLiveTrainStatus(
      normalizeTrainNumber(activeTrain.trainNumber),
      getLocalTodayIsoDate()
    );
    setLiveTrainStatus(cached);
    if (cached && cached.source === 'live') {
      setLiveStatusByTrain((prev) => ({
        ...prev,
        [cached.trainNumber]: cached,
      }));
    }
  }, [activeTrain?.trainNumber, liveApiConfigured]);

  const triggerLiveEnrichment = (targetNumber: string, forceRefresh = false) => {
    if (!targetNumber || !liveApiConfigured) return;
    const reqToken = ++liveEnrichmentTokenRef.current;
    const journeyDate = getLocalTodayIsoDate();
    setLiveStatusChecking(true);
    void fetchLiveTrainStatus(targetNumber, journeyDate, { forceRefresh })
      .then((res) => {
        if (res.source === 'live') {
          setLiveStatusByTrain((prev) => ({
            ...prev,
            [res.trainNumber]: res,
          }));
          if (liveEnrichmentTokenRef.current === reqToken) {
            setLiveTrainStatus(res);
          }
        } else if (
          liveEnrichmentTokenRef.current === reqToken &&
          (res.status === 'exhausted' || res.status === 'error')
        ) {
          setLiveTrainStatus(res);
        }
      })
      .finally(() => {
        if (liveEnrichmentTokenRef.current === reqToken) {
          setLiveStatusChecking(false);
        }
      });
  };

  const handleCheckLiveTrainStatus = () => {
    if (!activeTrain || !liveApiConfigured || liveStatusChecking) return;
    triggerLiveEnrichment(activeTrain.trainNumber, true);
  };

  const handleRetryLiveTrainStatus = () => {
    if (!activeTrain || !liveApiConfigured || liveStatusChecking) return;
    clearCooldowns();
    triggerLiveEnrichment(activeTrain.trainNumber, true);
  };

  const boardingStationCode = useMemo(() => {
    if (!isRealTrainActive || !effectiveRealTrainOverlay) return null;
    return effectiveRealTrainOverlay.match.fromCode ?? null;
  }, [effectiveRealTrainOverlay, isRealTrainActive]);

  const nearbyTrackCorridorLabel = useMemo(() => {
    if ((!isRealTrainActive && !hasTrainTimetableOverride) || !sceneDataset || !activeTrain) {
      return null;
    }
    const trainOrigin = activeTrain.stops[0]?.stationCode?.trim().toUpperCase() ?? '';
    const trainDest =
      activeTrain.stops[activeTrain.stops.length - 1]?.stationCode?.trim().toUpperCase() ?? '';
    const corrFirst = sceneDataset.stations[0]?.code?.trim().toUpperCase() ?? '';
    const corrLast =
      sceneDataset.stations[sceneDataset.stations.length - 1]?.code?.trim().toUpperCase() ?? '';
    const matchesEndpoint = (stopCode: string, corrCode: string) =>
      Boolean(
        stopCode &&
          corrCode &&
          (stopCode === corrCode ||
            resolveCorridorAnchorCode(stopCode, (c) => c === corrCode) === corrCode)
      );
    const sameEndpoints =
      (matchesEndpoint(trainOrigin, corrFirst) && matchesEndpoint(trainDest, corrLast)) ||
      (matchesEndpoint(trainOrigin, corrLast) && matchesEndpoint(trainDest, corrFirst));
    if (sameEndpoints) return null;
    const num = getCorridorNumber(sceneDataset.corridor.id);
    const shortId = sceneDataset.corridor.id.replace('-', '–');
    return `3D track: ${num !== null ? `#${num} ` : ''}${shortId}`;
  }, [activeTrain, hasTrainTimetableOverride, isRealTrainActive, sceneDataset]);

  const activeNextStation = useMemo(() => {
    if (activeTrain && realTrainScheduledState && sceneDataset) {
      const code =
        realTrainScheduledState.currentStationCode ??
        realTrainScheduledState.nextStationCode ??
        activeTrain.stops[activeTrain.stops.length - 1]?.stationCode ??
        '---';
      const parsedLivePf = activeLiveStatus?.platform
        ? Number.parseInt(activeLiveStatus.platform, 10)
        : Number.NaN;
      const livePlatformNum =
        Number.isInteger(parsedLivePf) && parsedLivePf > 0 ? parsedLivePf : null;
      const isCorridorStation = sceneDataset.stations.some((s) => s.code === code);
      const remainingKm = computeRemainingStopKm(
        activeTrain,
        realTrainScheduledState.currentKm,
        code,
        sceneDataset.stations
      );

      return {
        code,
        name:
          (realTrainScheduledState.currentStationCode && activeLiveStatus?.currentStationName) ||
          resolveStationDisplayName(
            code,
            sceneDataset.stations.find((s) => s.code === code)?.name,
            effectiveStationIndex
          ),
        etaMins: realTrainScheduledState.nextStationEtaMins,
        remainingKm,
        platform:
          livePlatformNum ?? (isCorridorStation ? realTrainScheduledState.nextStationPlatform : null),
        currentStationCode: realTrainScheduledState.currentStationCode,
        currentPlatform:
          livePlatformNum ??
          (isCorridorStation ? realTrainScheduledState.currentPlatform : null),
      };
    }
    return fleetActiveTrain
      ? fleetSnapshot.nextStationByTrain[fleetActiveTrain.trainNumber]
      : undefined;
  }, [
    activeLiveStatus,
    activeTrain,
    fleetActiveTrain,
    fleetSnapshot.nextStationByTrain,
    realTrainScheduledState,
    effectiveStationIndex,
    sceneDataset,
  ]);

  if (loadError) {
    return (
      <main className="flex h-full w-full items-center justify-center bg-rail-bg p-6 text-rose-300">
        <div className="rounded-lg border border-rose-800 bg-rail-panel px-5 py-4 text-sm">
          Failed to load corridor dataset: {loadError}
        </div>
      </main>
    );
  }

  if (!dataset || !sceneDataset || !simState || !sceneSimState) {
    return (
      <main className="flex h-full w-full items-center justify-center bg-rail-bg text-sm text-slate-400">
        Loading #1 SBC ↔ MAS 3D telemetry corridor...
      </main>
    );
  }

  const syncDefaultCoachForTrain = (trainNumber: string) => {
    const found = sceneDataset.trains.find((t) => t.trainNumber === trainNumber);
    if (found) {
      setSelectedCoachUnitIdx(getDefaultPassengerCoachIdx(found));
      setSelectedSeatNumber(1);
      setCoachInteriorOpen(false);
      setCoachSeatPovOpen(false);
    }
  };

  const handleClearTrainHighlight = () => {
    previewIntentRef.current = false;
    const cleared = clearCorridorHighlight();
    setHighlightedTrainNumber(cleared.highlightedTrainNumber);
    setHighlightedCorridorId(cleared.highlightedCorridorId);
    setSecondaryHighlightCorridorId(null);
  };

  const resetPriorTrainOverlayState = (nextTrainNumber: string | null) => {
    liveEnrichmentTokenRef.current += 1;
    selectedRealTrainOverlayRef.current = null;
    stitchedDatasetCacheRef.current = null;
    stitchedSimBaseCacheRef.current = null;
    lockedSearchedTrainRef.current = nextTrainNumber;
    setSelectedRealTrainOverlay(null);
    setOutsideCorridorNotice(null);
    setSelectedStationFocusKm(null);
    setTimelineSelectedStationCode(null);
    if (nextTrainNumber !== null) {
      setSelectedTrainNumber(nextTrainNumber);
    }
  };

  const handleBackToSearch = () => {
    previewIntentRef.current = false;
    pendingTrainSwitchRef.current = null;
    resetPriorTrainOverlayState(null);
    setViewMode('LANDING');
    setCameraMode('OVERVIEW');
    const cleared = clearCorridorHighlight();
    setHighlightedTrainNumber(cleared.highlightedTrainNumber);
    setHighlightedCorridorId(cleared.highlightedCorridorId);
    setSecondaryHighlightCorridorId(null);
    setActiveTransferSession(null);
    setStationBoardOpen(false);
    setCoachExplorerOpen(false);
    setCoachInteriorOpen(false);
    setCoachSeatPovOpen(false);
    setCameraResetSeq((n) => n + 1);
  };

  const handleLiveSearchPendingChange = (trainNumber: string | null) => {
    lockedSearchedTrainRef.current = trainNumber;
    if (trainNumber) {
      setSelectedTrainNumber(trainNumber);
    }
  };

  const handlePreviewSearchRoute = (preview: SearchRoutePreview | null) => {
    if (!preview) {
      lockedSearchedTrainRef.current = null;
      handleClearTrainHighlight();
      return;
    }
    previewIntentRef.current = true;
    setHighlightedTrainNumber(null);
    setHighlightedCorridorId(preview.primaryCorridorId);
    setSecondaryHighlightCorridorId(preview.secondaryCorridorId ?? null);
    // Only pre-load the preview corridor in LANDING overview mode; in CORRIDOR mode, keep the
    // active corridor untouched until the user clicks a result card so preview never races selection.
    if (viewModeRef.current === 'LANDING') {
      if (preview.trainNumber) {
        lockedSearchedTrainRef.current = preview.trainNumber;
        setSelectedTrainNumber(preview.trainNumber);
      }
      if (preview.primaryCorridorId !== selectedCorridorId) {
        setSelectedCorridorId(preview.primaryCorridorId);
      }
    }
  };

  const handleSelectManualCorridor = (nextCorridorId: string) => {
    pendingTrainSwitchRef.current = null;
    previewIntentRef.current = false;
    resetPriorTrainOverlayState(null);
    setActiveTransferSession(null);
    setSecondaryHighlightCorridorId(null);
    setViewMode('CORRIDOR');
    setLiveFeedStatus(createSimulationFallbackResult('UNCACHED'));
    const routeHighlight = highlightCorridorOnRouteSelect(nextCorridorId);
    setHighlightedTrainNumber(routeHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
    if (nextCorridorId === selectedCorridorId && nextCorridorId !== dataset.corridor.id) {
      setCorridorFetchSeq((n) => n + 1);
    } else {
      setSelectedCorridorId(nextCorridorId);
    }
  };

  const focusCorridorAndTrain = (
    corridorId: string,
    trainNumber: string,
    dayOffset: RunDayOffset = 0
  ) => {
    previewIntentRef.current = false;
    setViewMode('CORRIDOR');
    lockedSearchedTrainRef.current = trainNumber || null;
    if (trainNumber) {
      setSelectedTrainNumber(trainNumber);
      triggerLiveEnrichment(trainNumber, false);
    }
    if (hasLiveApiKey && trainNumber) {
      const cachedTrainFeed = getCachedFeedForQuery({
        scope: 'train',
        corridorId,
        trainNumber,
      });
      if (cachedTrainFeed.source === 'LIVE CACHE') {
        setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, cachedTrainFeed));
      } else {
        setLiveFeedSyncing(true);
        void syncLiveSingleTrain({ corridorId, trainNumber })
          .then((result) => {
            setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, result));
          })
          .finally(() => {
            setLiveFeedSyncing(false);
          });
      }
    }
    if (corridorId === dataset.corridor.id) {
      pendingTrainSwitchRef.current = null;
      const nextHighlight = highlightTrainInCorridor(dataset.corridor.id, trainNumber);
      setSelectedTrainNumber(trainNumber);
      setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
      setHighlightedCorridorId(nextHighlight.highlightedCorridorId);
      setSelectedRunDay(dayOffset);
      syncDefaultCoachForTrain(trainNumber);
      setSimState((prev) => (prev ? setTrainRunDayOffset(prev, trainNumber, dayOffset) : prev));
      setCameraMode('OVERVIEW');
      setStationBoardOpen((prev) => resolveStationBoardOnCameraChange('OVERVIEW', prev));
      setCameraResetSeq((n) => n + 1);
      return;
    }
    pendingTrainSwitchRef.current = {
      corridorId,
      trainNumber,
      preserveRequestedTrainNumber: Boolean(trainNumber),
      dayOffset,
      nextCameraMode: 'OVERVIEW',
    };
    setSelectedRunDay(dayOffset);
    const nextHighlight = highlightTrainInCorridor(corridorId, trainNumber);
    setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(nextHighlight.highlightedCorridorId);
    if (corridorId === selectedCorridorId) {
      setCorridorFetchSeq((n) => n + 1);
    } else {
      setSelectedCorridorId(corridorId);
    }
  };

  const handleSelectCrossCorridorTrain = (
    trainNumber: string,
    corridorId: string,
    dayOffset: RunDayOffset = 0
  ) => {
    setActiveTransferSession(null);
    setSecondaryHighlightCorridorId(null);
    resetPriorTrainOverlayState(trainNumber);
    focusCorridorAndTrain(corridorId, trainNumber, dayOffset);
  };

  const handleSelectRealTrain = (
    match: RealTimetableRouteMatch,
    dayOffset: RunDayOffset = 0
  ) => {
    const stitchPlan = resolveStitchPlanForTrain({
      trainNumber: match.trainNumber,
      baseCorridorId: match.corridorId,
      stops: match.realStops,
      overlayFromCode: match.fromCode,
      fromSearchOverlay: true,
    });
    const resolvedCorridorId = stitchPlan?.baseCorridorId ?? match.corridorId;
    const resolvedMatch: RealTimetableRouteMatch =
      resolvedCorridorId !== match.corridorId
        ? { ...match, corridorId: resolvedCorridorId }
        : match;

    setActiveTransferSession(null);
    setSecondaryHighlightCorridorId(null);
    stitchedDatasetCacheRef.current = null;
    stitchedSimBaseCacheRef.current = null;
    lockedSearchedTrainRef.current = resolvedMatch.trainNumber;
    const nextOverlay = { corridorId: resolvedMatch.corridorId, match: resolvedMatch };
    selectedRealTrainOverlayRef.current = nextOverlay;
    setSelectedRunDay(dayOffset);
    setSelectedRealTrainOverlay(nextOverlay);
    setOutsideCorridorNotice(null);
    setSelectedStationFocusKm(null);
    triggerLiveEnrichment(resolvedMatch.trainNumber, false);
    if (hasLiveApiKey) {
      const cachedTrainFeed = getCachedFeedForQuery({
        scope: 'train',
        corridorId: resolvedMatch.corridorId,
        trainNumber: resolvedMatch.trainNumber,
      });
      if (cachedTrainFeed.source === 'LIVE CACHE') {
        setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, cachedTrainFeed));
        setSimState((prev) =>
          prev ? applyLiveFeedOverridesToSimulation(prev, cachedTrainFeed.trainOverrides) : prev
        );
      } else {
        setLiveFeedSyncing(true);
        void syncLiveSingleTrain({
          corridorId: resolvedMatch.corridorId,
          trainNumber: resolvedMatch.trainNumber,
        })
          .then((result) => {
            setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, result));
            if (result.source === 'LIVE CACHE') {
              setSimState((prev) =>
                prev ? applyLiveFeedOverridesToSimulation(prev, result.trainOverrides) : prev
              );
            }
          })
          .finally(() => {
            setLiveFeedSyncing(false);
          });
      }
    }
    previewIntentRef.current = false;
    setViewMode('CORRIDOR');
    const mergedSegments: Record<string, CorridorDataset> = {
      ...stitchedSegmentCacheRef.current,
      ...stitchedSegmentsById,
      [dataset.corridor.id]: dataset,
    };
    const syncStitchedTarget =
      resolvedMatch.corridorId === dataset.corridor.id && stitchPlan
        ? buildStitchedDatasetFromPlan({
            plan: stitchPlan,
            datasetsById: mergedSegments,
            baseDataset: dataset,
            overlayMatch: resolvedMatch,
            stationIndex: effectiveStationIndex,
          })
        : null;
    const activeTargetDataset = syncStitchedTarget ?? sceneDataset;
    const proxyTrain =
      resolvedMatch.corridorId === dataset.corridor.id
        ? (activeTargetDataset.trains.find(
            (t) =>
              normalizeTrainNumber(t.trainNumber) === normalizeTrainNumber(resolvedMatch.trainNumber)
          ) ??
          activeTargetDataset.trains.find((t) => t.direction === resolvedMatch.direction) ??
          activeTargetDataset.trains[0])
        : undefined;
    const proxyNum = proxyTrain?.trainNumber ?? '';
    const targetTrainNum = resolvedMatch.trainNumber || proxyNum;

    if (resolvedMatch.corridorId === dataset.corridor.id) {
      setSelectedTrainNumber(targetTrainNum || null);
      const routeHighlight = highlightCorridorOnRouteSelect(resolvedMatch.corridorId);
      setHighlightedTrainNumber(null);
      setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
      setSelectedRunDay(dayOffset);
      if (targetTrainNum) {
        syncDefaultCoachForTrain(targetTrainNum);
        setSimState((prev) => (prev ? setTrainRunDayOffset(prev, targetTrainNum, dayOffset) : prev));
      }
      const focusRes = resolveCorridorStationFocus(
        resolvedMatch.fromCode,
        activeTargetDataset.stations,
        resolvedMatch.realStops.map((rs) => ({ stationCode: rs[0], distanceKm: rs[3] })),
        {
          totalDistanceKm: activeTargetDataset.corridor.totalDistanceKm,
          stationIndex: effectiveStationIndex,
        }
      );
      setSelectedStationCode(focusRes.focusStationCode);
      setSelectedStationFocusKm(
        focusRes.interpolatedOnTrack && typeof focusRes.focusDistanceKm === 'number'
          ? focusRes.focusDistanceKm
          : null
      );
      setTimelineSelectedStationCode(resolvedMatch.fromCode);
      setCameraMode('OVERVIEW');
      setStationBoardOpen((prev) => resolveStationBoardOnCameraChange('OVERVIEW', prev));
      setCameraResetSeq((n) => n + 1);
      return;
    }

    setSelectedTrainNumber(targetTrainNum || null);
    pendingTrainSwitchRef.current = {
      corridorId: resolvedMatch.corridorId,
      trainNumber: targetTrainNum,
      preserveRequestedTrainNumber: true,
      dayOffset,
      nextCameraMode: 'OVERVIEW',
    };
    const routeHighlight = highlightCorridorOnRouteSelect(resolvedMatch.corridorId);
    setHighlightedTrainNumber(null);
    setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
    if (resolvedMatch.corridorId === selectedCorridorId) {
      setCorridorFetchSeq((n) => n + 1);
    } else {
      setSelectedCorridorId(resolvedMatch.corridorId);
    }
  };

  const handleSelectTransferJourney = (
    route: PanIndiaTransferRoute,
    legToFocus: 1 | 2,
    dayOffset: RunDayOffset = 0
  ) => {
    const targetLeg = legToFocus === 1 ? route.leg1 : route.leg2;
    const otherLeg = legToFocus === 1 ? route.leg2 : route.leg1;
    resetPriorTrainOverlayState(targetLeg.trainNumber);
    setActiveTransferSession({ route, activeLeg: legToFocus, dayOffset });
    setSecondaryHighlightCorridorId(otherLeg.corridorId);
    focusCorridorAndTrain(targetLeg.corridorId, targetLeg.trainNumber, dayOffset);
  };

  const handleSelectTrain = (trainNumber: string) => {
    const isAlreadyActiveOverlay = Boolean(
      effectiveRealTrainOverlay &&
        normalizeTrainNumber(effectiveRealTrainOverlay.match.trainNumber) ===
          normalizeTrainNumber(trainNumber)
    );
    if (!isAlreadyActiveOverlay) {
      lockedSearchedTrainRef.current = null;
      setSelectedRealTrainOverlay(null);
    }
    setOutsideCorridorNotice(null);
    setSelectedStationFocusKm(null);
    triggerLiveEnrichment(trainNumber, false);
    const inActiveSceneTrains = sceneDataset.trains.some(
      (t) =>
        t.trainNumber === trainNumber ||
        normalizeTrainNumber(t.trainNumber) === normalizeTrainNumber(trainNumber)
    );
    const resolved = resolveCorridorForTrainNumber(trainNumber, dataset.corridor.id);
    if (
      resolved &&
      resolved.corridorId !== dataset.corridor.id &&
      !inActiveSceneTrains
    ) {
      handleSelectCrossCorridorTrain(resolved.trainNumber, resolved.corridorId, 0);
      return;
    }
    const nextHighlight = highlightTrainInCorridor(dataset.corridor.id, trainNumber);
    setSelectedTrainNumber(trainNumber);
    setTimelineSelectedStationCode(null);
    setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(nextHighlight.highlightedCorridorId);
    if (!isAlreadyActiveOverlay) {
      setSelectedRunDay(simState.runDayOffsetByTrain?.[trainNumber] ?? 0);
    }
    syncDefaultCoachForTrain(trainNumber);
    if (cameraMode === 'OVERVIEW' || cameraMode === 'STATION') {
      setCameraMode('FOLLOW');
      setStationBoardOpen((prev) => resolveStationBoardOnCameraChange('FOLLOW', prev));
      setCameraResetSeq((n) => n + 1);
    }
  };

  const runOnDemandFeedSync = async (syncFn: (corridorId: string) => Promise<LiveCorridorFeedResult>) => {
    if (!dataset || !hasLiveApiKey || liveFeedSyncing) return;
    setLiveFeedSyncing(true);
    try {
      const result = await syncFn(dataset.corridor.id);
      setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, result));
      if (result.source === 'LIVE CACHE') {
        setSimState((prev) =>
          prev ? applyLiveFeedOverridesToSimulation(prev, result.trainOverrides) : prev
        );
      }
    } finally {
      setLiveFeedSyncing(false);
    }
  };

  const handleSelectTrainRun = (trainNumber: string, dayOffset: RunDayOffset) => {
    lockedSearchedTrainRef.current = null;
    setSelectedRealTrainOverlay(null);
    setOutsideCorridorNotice(null);
    setSelectedStationFocusKm(null);
    triggerLiveEnrichment(trainNumber, false);
    const inActiveSceneTrains = sceneDataset.trains.some(
      (t) =>
        t.trainNumber === trainNumber ||
        normalizeTrainNumber(t.trainNumber) === normalizeTrainNumber(trainNumber)
    );
    const resolved = resolveCorridorForTrainNumber(trainNumber, dataset.corridor.id);
    if (
      resolved &&
      resolved.corridorId !== dataset.corridor.id &&
      !inActiveSceneTrains
    ) {
      handleSelectCrossCorridorTrain(resolved.trainNumber, resolved.corridorId, dayOffset);
      return;
    }
    setViewMode('CORRIDOR');
    const nextHighlight = highlightTrainInCorridor(dataset.corridor.id, trainNumber);
    setSelectedTrainNumber(trainNumber);
    setTimelineSelectedStationCode(null);
    setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(nextHighlight.highlightedCorridorId);
    setSelectedRunDay(dayOffset);
    syncDefaultCoachForTrain(trainNumber);
    setSimState((prev) => (prev ? setTrainRunDayOffset(prev, trainNumber, dayOffset) : prev));
    setCameraMode('FOLLOW');
    setStationBoardOpen((prev) => resolveStationBoardOnCameraChange('FOLLOW', prev));
    setCameraResetSeq((n) => n + 1);
    void runOnDemandFeedSync((corridorId) =>
      syncLiveSingleTrain({ corridorId, trainNumber })
    );
  };

  const handleSearchBetweenStations = (fromCode: string, toCode: string) => {
    void runOnDemandFeedSync((corridorId) =>
      syncLiveRouteSearch({ corridorId, fromCode, toCode })
    );
  };

  const handleSyncStationBoard = (stationCode: string) => {
    void runOnDemandFeedSync((corridorId) =>
      syncLiveStationBoard({ corridorId, stationCode })
    );
  };

  const handleSelectStation = (stationCode: string) => {
    setTimelineSelectedStationCode(stationCode);
    const focusRes = resolveCorridorStationFocus(
      stationCode,
      sceneDataset.stations,
      activeTrain?.stops,
      {
        totalDistanceKm: sceneDataset.corridor.totalDistanceKm,
        stationIndex: effectiveStationIndex,
      }
    );
    if (focusRes.outsideCorridorMap) {
      const shortTrack = nearbyTrackCorridorLabel
        ? nearbyTrackCorridorLabel.replace(/^3D track:\s*/i, '')
        : formatCorridorIdWithNumber(sceneDataset.corridor.id);
      const displayName = resolveStationDisplayName(
        stationCode,
        null,
        effectiveStationIndex
      );
      const label = displayName !== stationCode ? `${stationCode} (${displayName})` : stationCode;
      setOutsideCorridorNotice(
        `${label} is outside the ${shortTrack} 3D yard map${
          focusRes.focusStationCode ? ` · 3D camera anchored at ${focusRes.focusStationCode}` : ''
        }`
      );
      setSelectedStationFocusKm(null);
    } else {
      setOutsideCorridorNotice(null);
      setSelectedStationFocusKm(
        focusRes.interpolatedOnTrack && typeof focusRes.focusDistanceKm === 'number'
          ? focusRes.focusDistanceKm
          : null
      );
    }

    const focusCode = focusRes.focusStationCode ?? stationCode;
    const next = selectStationForUnobstructedView(focusCode);
    setSelectedStationCode(next.selectedStationCode);
    setStationBoardOpen(next.stationBoardOpen);
    setCameraMode(next.cameraMode);
    setCameraResetSeq((n) => n + 1);
  };

  const handleSwitchStationFromBoard = (stationCode: string) => {
    setTimelineSelectedStationCode(stationCode);
    setOutsideCorridorNotice(null);
    setSelectedStationFocusKm(null);
    setSelectedStationCode(stationCode);
    setCameraMode('STATION');
    setCameraResetSeq((n) => n + 1);
  };

  const handleFocusTrainFromBoard = (trainNumber: string) => {
    lockedSearchedTrainRef.current = null;
    setSelectedRealTrainOverlay(null);
    setSelectedStationFocusKm(null);
    const nextHighlight = highlightTrainInCorridor(sceneDataset.corridor.id, trainNumber);
    setSelectedTrainNumber(trainNumber);
    setTimelineSelectedStationCode(null);
    setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(nextHighlight.highlightedCorridorId);
    setSelectedRunDay(simState.runDayOffsetByTrain?.[trainNumber] ?? 0);
    syncDefaultCoachForTrain(trainNumber);
    setStationBoardOpen(false);
    setCameraMode('FOLLOW');
    setCameraResetSeq((n) => n + 1);
  };

  const handleOpenRakeFromBoard = (trainNumber: string) => {
    setSelectedRealTrainOverlay(null);
    setSelectedTrainNumber(trainNumber);
    setSelectedRunDay(simState.runDayOffsetByTrain?.[trainNumber] ?? 0);
    syncDefaultCoachForTrain(trainNumber);
    setStationBoardOpen(false);
    setCoachSeatPovOpen(false);
    setCoachInteriorOpen(false);
    setCoachExplorerOpen(true);
  };

  const handleChangeCameraMode = (mode: CameraMode) => {
    setCameraMode(mode);
    setStationBoardOpen((prev) => resolveStationBoardOnCameraChange(mode, prev));
    setCameraResetSeq((n) => n + 1);
  };

  const handleResyncIst = () => {
    setSimState((prev) => (prev ? syncSimulationToRealIst(prev, new Date()) : prev));
  };

  const handleSyncLiveFeed = async () => {
    if (!dataset || !hasLiveApiKey || liveFeedSyncing) return;
    setLiveFeedSyncing(true);
    try {
      let result = await syncLiveCorridorStatus({ corridorId: dataset.corridor.id });
      const activeTrainNum = activeTrain?.trainNumber ?? selectedTrainNumber;
      if (result.source !== 'LIVE CACHE' && activeTrainNum) {
        const trainResult = await syncLiveSingleTrain({
          corridorId: dataset.corridor.id,
          trainNumber: activeTrainNum,
        });
        if (trainResult.source === 'LIVE CACHE') {
          result = trainResult;
        }
      }
      setLiveFeedStatus((prev) => mergeLiveFeedResults(prev, result));
      if (result.source === 'LIVE CACHE') {
        setSimState((prev) =>
          prev ? applyLiveFeedOverridesToSimulation(prev, result.trainOverrides) : prev
        );
      }
    } finally {
      setLiveFeedSyncing(false);
    }
  };

  const handleToggleDeadZone = () => {
    setSimState((prev) => (prev ? { ...prev, deadZoneActive: !prev.deadZoneActive } : prev));
  };

  const handleChangeRunDay = (dayOffset: RunDayOffset) => {
    setSelectedRunDay(dayOffset);
    const targetNums = Array.from(
      new Set(
        [fleetActiveTrain?.trainNumber, activeTrain?.trainNumber, selectedTrainNumber].filter(
          (n): n is string => Boolean(n)
        )
      )
    );
    if (targetNums.length > 0) {
      setSimState((prev) => {
        if (!prev) return prev;
        let next = prev;
        for (const num of targetNums) {
          next = setTrainRunDayOffset(next, num, dayOffset);
        }
        return next;
      });
    }
  };

  const corridorClockMins = getCorridorClockMinutes(sceneSimState);
  const nowIstDate = new Date();
  const istSnapshotInfo = formatIstClockAndDate(nowIstDate);
  const selectedRunStartDateIso = getRunStartDateIsoForOffset(nowIstDate, selectedRunDay);

  const activeSignalAspect =
    fleetActiveTrain && canvasTelemetryByTrain[fleetActiveTrain.trainNumber] && evaluatedSignals
      ? evaluateTrainSignalControl(
          fleetActiveTrain,
          canvasTelemetryByTrain[fleetActiveTrain.trainNumber]!.currentKm,
          getTrainMaxSpeedKmph(fleetActiveTrain),
          evaluatedSignals
        ).nextSignal?.aspect ?? null
      : null;

  return (
    <div className="relative h-full w-full overflow-hidden bg-rail-bg text-slate-100">
      <RailwayCanvas
        dataset={sceneDataset}
        telemetryByTrain={canvasTelemetryByTrain}
        assignedPlatformsByTrain={fleetSnapshot.assignedPlatformsByTrain}
        simSpeed={REAL_TIME_SIM_SPEED}
        cameraMode={cameraMode}
        dragMode={dragMode}
        cameraResetSeq={cameraResetSeq}
        selectedTrainNumber={fleetActiveTrain?.trainNumber ?? null}
        selectedStationCode={selectedStationCode}
        selectedStationFocusKm={selectedStationFocusKm}
        corridorHighlighted={corridorHighlighted}
        highlightedStopCodes={highlightedStopCodes}
        panIndiaOverview={viewMode === 'LANDING'}
        secondaryHighlightWaypoints={secondaryDataset?.corridor.waypoints}
        dynamicRouteWaypoints={
          dynamicRouteActive ? dynamicRouteResolution?.waypoints : undefined
        }
        selectedCoachUnitIdx={coachExplorerOpen || cameraMode === 'SEAT_POV' ? selectedCoachUnitIdx : null}
        selectedSeatNumber={coachExplorerOpen || cameraMode === 'SEAT_POV' ? selectedSeatNumber : null}
        rakeExplorerOpen={coachExplorerOpen}
        rakeInteriorOpen={coachExplorerOpen && coachInteriorOpen}
        rakeSeatPovOpen={coachExplorerOpen && coachInteriorOpen && coachSeatPovOpen}
        onSelectTrain={handleSelectTrain}
        onSelectStation={handleSelectStation}
        onSelectCoach={(unitIdx) => {
          setSelectedCoachUnitIdx(unitIdx);
          setSelectedSeatNumber(1);
          setCoachInteriorOpen(false);
          setCoachSeatPovOpen(false);
        }}
        onEnterCoachInterior={(unitIdx) => {
          setSelectedCoachUnitIdx(unitIdx);
          setSelectedSeatNumber(1);
          setCoachInteriorOpen(true);
          setCoachSeatPovOpen(false);
        }}
        onSelectSeat={(seatNumber) => {
          setSelectedSeatNumber(seatNumber);
        }}
        onEnterSeatPov={(seatNumber) => {
          setSelectedSeatNumber(seatNumber);
          setCoachSeatPovOpen(true);
        }}
      />

      {/* Non-blocking HUD Layer */}
      <TelemetryHUD
        corridor={sceneDataset.corridor}
        selectedCorridorId={selectedCorridorId}
        corridorLoading={corridorLoading}
        onSelectCorridor={handleSelectManualCorridor}
        landingMode={viewMode === 'LANDING'}
        activeTransferBanner={
          activeTransferSession
            ? {
                transferCode: activeTransferSession.route.transferCode,
                transferName: activeTransferSession.route.transferName,
                activeLeg: activeTransferSession.activeLeg,
                otherCorridorLabel: formatCorridorIdWithNumber(
                  activeTransferSession.activeLeg === 1
                    ? activeTransferSession.route.leg2.corridorId
                    : activeTransferSession.route.leg1.corridorId
                ),
                onSwitchLeg: () =>
                  handleSelectTransferJourney(
                    activeTransferSession.route,
                    activeTransferSession.activeLeg === 1 ? 2 : 1,
                    activeTransferSession.dayOffset
                  ),
              }
            : null
        }
        onBackToSearch={handleBackToSearch}
        simClock={formatClockTime(corridorClockMins, timeFormat)}
        timeFormat={timeFormat}
        onTimeFormatChange={handleTimeFormatChange}
        istDateLabel={istSnapshotInfo.dateString}
        deadZoneActive={simState.deadZoneActive}
        feedSource={liveFeedStatus.source}
        feedProvider={liveFeedStatus.provider}
        feedSyncedAtIso={liveFeedStatus.syncedAtIso}
        feedSyncing={liveFeedSyncing}
        hasLiveApiKey={hasLiveApiKey}
        liveApiConfigured={liveApiConfigured}
        liveTrainStatus={activeLiveStatus}
        liveStatusChecking={liveStatusChecking}
        onCheckLiveTrainStatus={handleCheckLiveTrainStatus}
        fleetSummary={fleetSummary}
        cameraMode={cameraMode}
        dragMode={dragMode}
        activeTrain={activeTrain}
        activeTelemetry={activeTelemetry}
        activeLifecycleState={activeLifecycleInfo.state}
        activeNextRunLabel={activeLifecycleInfo.nextRunLabel}
        activeSignalAspect={activeSignalAspect}
        nextStation={activeNextStation}
        selectedStationCode={selectedStationCode}
        boardingStationCode={boardingStationCode}
        nearbyTrackCorridorLabel={nearbyTrackCorridorLabel}
        highlightedTrainNumber={highlightedTrainNumber}
        highlightedCorridorId={highlightedCorridorId}
        stationBoardOpen={stationBoardOpen}
        onResyncIst={handleResyncIst}
        onSyncLiveFeed={() => void handleSyncLiveFeed()}
        onToggleDeadZone={handleToggleDeadZone}
        onChangeCameraMode={handleChangeCameraMode}
        onToggleDragMode={() => setDragMode(toggleDragInteractionMode)}
        onClearTrainHighlight={handleClearTrainHighlight}
        onToggleStationBoard={() => {
          const nextOpen = toggleStationBoardInCameraMode(cameraMode, stationBoardOpen);
          setStationBoardOpen(nextOpen);
          if (nextOpen && selectedStationCode) {
            handleSyncStationBoard(selectedStationCode);
          }
        }}
        hideTelemetryOverlays={coachExplorerOpen && Boolean(activeTrain)}
        searchBar={
          coachExplorerOpen && activeTrain ? (
            <CoachSeatInspector
              train={activeTrain}
              selectedCoachUnitIdx={selectedCoachUnitIdx}
              selectedSeatNumber={selectedSeatNumber}
              isInteriorOpen={coachInteriorOpen}
              isSeatPovOpen={coachSeatPovOpen}
              onSelectCoach={(unitIdx) => {
                setSelectedCoachUnitIdx(unitIdx);
                setSelectedSeatNumber(1);
                setCoachInteriorOpen(false);
                setCoachSeatPovOpen(false);
              }}
              onSelectSeat={(seatNumber) => {
                setSelectedSeatNumber(seatNumber);
              }}
              onEnterInterior={() => {
                setCoachSeatPovOpen(false);
                setCoachInteriorOpen(true);
              }}
              onExitInterior={() => {
                setCoachSeatPovOpen(false);
                setCoachInteriorOpen(false);
              }}
              onEnterSeatPov={(seatNumber) => {
                setSelectedSeatNumber(seatNumber);
                setCoachSeatPovOpen(true);
              }}
              onExitSeatPov={() => {
                setCoachSeatPovOpen(false);
              }}
              onClose={() => {
                setCoachSeatPovOpen(false);
                setCoachInteriorOpen(false);
                setCoachExplorerOpen(false);
                setCameraResetSeq((n) => n + 1);
              }}
            />
          ) : (
            <TrainSearchBar
              key="pan-india-search-bar"
              corridorId={sceneDataset.corridor.id}
              stations={sceneDataset.stations}
              trains={sceneDataset.trains}
              activeTrain={activeTrain}
              activeTelemetry={activeTelemetry}
              activeNextStation={activeNextStation}
              highlightedTrainNumber={highlightedTrainNumber}
              highlightedCorridorId={highlightedCorridorId}
              selectedRunDay={selectedRunDay}
              activeLifecycleState={activeLifecycleInfo.state}
              onChangeRunDay={handleChangeRunDay}
              elapsedSimMins={sceneSimState.elapsedSimMins}
              corridorClockMins={corridorClockMins}
              currentTimeMinutes={corridorClockMins}
              timeFormat={timeFormat}
              onTimeFormatChange={handleTimeFormatChange}
              liveApiConfigured={liveApiConfigured}
              liveTrainStatus={activeLiveStatus}
              liveStatusByTrain={liveStatusByTrain}
              liveStatusChecking={liveStatusChecking}
              onCheckLiveTrainStatus={handleCheckLiveTrainStatus}
              onRetryLiveStatus={handleRetryLiveTrainStatus}
              coachExplorerOpen={coachExplorerOpen}
              landingMode={viewMode === 'LANDING'}
              onSelectTrainRun={handleSelectTrainRun}
              onSelectCrossCorridorTrain={handleSelectCrossCorridorTrain}
              onSelectRealTrain={handleSelectRealTrain}
              onSelectTransferJourney={handleSelectTransferJourney}
              onPreviewSearchRoute={handlePreviewSearchRoute}
              onLiveSearchPendingChange={handleLiveSearchPendingChange}
              onSelectCorridor={handleSelectManualCorridor}
              onBackToSearch={handleBackToSearch}
              onClearHighlight={handleClearTrainHighlight}
              onSearchBetweenStations={handleSearchBetweenStations}
              onToggleCoachExplorer={() => {
                setStationBoardOpen(false);
                setCoachSeatPovOpen(false);
                setCoachInteriorOpen(false);
                setCoachExplorerOpen((prev) => !prev);
              }}
              onSearchExpandChange={(open) => {
                if (open) {
                  setCoachSeatPovOpen(false);
                  setCoachInteriorOpen(false);
                  setCoachExplorerOpen(false);
                }
              }}
            />
          )
        }
      >
        <TrainSelector
          key={`fleet-${sceneDataset.corridor.id}`}
          corridorId={sceneDataset.corridor.id}
          trains={sceneDataset.trains}
          telemetryByTrain={canvasTelemetryByTrain}
          lifecycleByTrain={selectorLifecycleByTrain}
          selectedTrainNumber={fleetActiveTrain?.trainNumber ?? null}
          highlightedTrainNumber={highlightedTrainNumber}
          onSelectTrain={handleSelectTrain}
          onSelectCrossCorridorTrain={(trainNumber, corridorId) =>
            handleSelectCrossCorridorTrain(trainNumber, corridorId, 0)
          }
          onSelectCorridor={handleSelectManualCorridor}
          onClearHighlight={handleClearTrainHighlight}
        />

        {cameraMode === 'STATION' &&
          stationBoardOpen &&
          selectedStation &&
          !coachExplorerOpen &&
          !coachInteriorOpen &&
          !coachSeatPovOpen && (
            <div className="flex max-h-full min-h-0 flex-1 justify-center">
              <StationBoardOverlay
                station={selectedStation}
                stations={sceneDataset.stations}
                trains={sceneDataset.trains}
                telemetryByTrain={fleetSnapshot.telemetryByTrain}
                nextStationByTrain={fleetSnapshot.nextStationByTrain}
                clockMinsByTrain={fleetSnapshot.clockMinsByTrain}
                evaluatedSignals={evaluatedSignals}
                selectedTrainNumber={fleetActiveTrain?.trainNumber ?? null}
                hasLiveApiKey={hasLiveApiKey}
                feedSyncing={liveFeedSyncing}
                onSelectStation={handleSwitchStationFromBoard}
                onSyncStation={handleSyncStationBoard}
                onFocusTrain={handleFocusTrainFromBoard}
                onOpenRakeExplorer={handleOpenRakeFromBoard}
                onClose={() => setStationBoardOpen(false)}
              />
            </div>
          )}

        <JourneyTimeline
          key={`timeline-${activeTrain?.trainNumber ?? sceneDataset.corridor.id}`}
          train={activeTrain}
          stations={sceneDataset.stations}
          telemetry={activeTelemetry}
          effectiveSimMins={activeEffectiveSimMins}
          selectedStationCode={timelineSelectedStationCode ?? selectedStationCode}
          cameraStationCode={selectedStationCode}
          cameraMode={cameraMode}
          stationIndex={effectiveStationIndex ?? undefined}
          timeFormat={timeFormat}
          isRealTrainOverlay={isRealTrainActive}
          dynamicRouteActive={dynamicRouteActive}
          boardingStationCode={boardingStationCode}
          nearbyTrackCorridorLabel={nearbyTrackCorridorLabel}
          outsideCorridorNotice={outsideCorridorNotice ?? partialLiveMismatchWarning}
          liveStatus={activeLiveStatus}
          lifecycleState={activeLifecycleInfo.state}
          nextRunLabel={activeLifecycleInfo.nextRunLabel}
          selectedRunDay={selectedRunDay}
          runStartDateIso={selectedRunStartDateIso}
          onRetryLiveStatus={handleRetryLiveTrainStatus}
          onSelectStation={handleSelectStation}
        />
      </TelemetryHUD>
    </div>
  );
}

export default App;
