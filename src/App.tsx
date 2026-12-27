import { useEffect, useMemo, useRef, useState } from 'react';
import { CoachSeatInspector } from './components/CoachSeatInspector';
import { JourneyTimeline } from './components/JourneyTimeline';
import { StationBoardOverlay } from './components/StationBoardOverlay';
import { TelemetryHUD } from './components/TelemetryHUD';
import { TrainSearchBar, type SearchRoutePreview } from './components/TrainSearchBar';
import { TrainSelector } from './components/TrainSelector';
import {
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
  computeRemainingStopKm,
  resolveDelayAdjustedTrainProgress,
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
  clampSimDeltaSeconds,
  computeFleetTelemetry,
  createSimulationState,
  formatIstClockAndDate,
  getCorridorClockMinutes,
  getTrainEffectiveClockMinutes,
  setTrainRunDayOffset,
  summarizeFleetActivity,
  syncSimulationToRealIst,
} from './engine/telemetrySim';
import {
  buildRealTrainCorridorModel,
  formatClockTime,
  getLocalTodayIsoDate,
  type PanIndiaTransferRoute,
  type RealTimetableRouteMatch,
  resolveCorridorStationFocus,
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
  const [corridorLoading, setCorridorLoading] = useState<boolean>(false);
  const [dataset, setDataset] = useState<CorridorDataset | null>(null);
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
    const entry = getCorridorRegistryEntry(selectedCorridorId);
    setCorridorLoading(true);
    setLoadError(null);

    fetch(entry.dataUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CorridorDataset>;
      })
      .then((data) => {
        if (cancelled) return;
        setDataset(data);
        let initialSim = createSimulationState(data);
        // Cache-first check only; never triggers automatic bulk live API calls on corridor load/switch
        const cachedFeed = getCachedCorridorStatus(data.corridor.id);
        setLiveFeedStatus(cachedFeed);
        if (cachedFeed.source === 'LIVE CACHE') {
          initialSim = applyLiveFeedOverridesToSimulation(initialSim, cachedFeed.trainOverrides);
        }
        setSimState(initialSim);
        const pendingSwitch = pendingTrainSwitchRef.current;
        if (pendingSwitch && pendingSwitch.corridorId === data.corridor.id) {
          pendingTrainSwitchRef.current = null;
          const matchedTrain =
            data.trains.find((train) => train.trainNumber === pendingSwitch.trainNumber) ??
            data.trains[0] ??
            null;
          const activeNum = matchedTrain?.trainNumber ?? null;
          if (activeNum && pendingSwitch.dayOffset !== 0) {
            initialSim = setTrainRunDayOffset(initialSim, activeNum, pendingSwitch.dayOffset);
            setSimState(initialSim);
          }
          const nextHighlight = highlightTrainInCorridor(
            activeNum ? data.corridor.id : null,
            activeNum
          );
          setSelectedTrainNumber(activeNum);
          setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
          setHighlightedCorridorId(nextHighlight.highlightedCorridorId ?? data.corridor.id);
          setSelectedRunDay(pendingSwitch.dayOffset);
          if (matchedTrain) {
            setSelectedCoachUnitIdx(getDefaultPassengerCoachIdx(matchedTrain));
            setSelectedSeatNumber(1);
          }
          const realMatch = selectedRealTrainOverlay;
          const resolvedFocus =
            realMatch && realMatch.corridorId === data.corridor.id
              ? resolveCorridorStationFocus(
                  realMatch.match.fromCode,
                  data.stations,
                  realMatch.match.realStops.map((rs) => ({ stationCode: rs[0] }))
                )
              : null;
          const stopStation =
            resolvedFocus?.focusStationCode ??
            matchedTrain?.stops[0]?.stationCode ??
            data.stations[0]?.code ??
            null;
          setSelectedStationCode(stopStation);
          setTimelineSelectedStationCode(realMatch?.match.fromCode ?? stopStation);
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
        if (viewModeRef.current === 'CORRIDOR' || previewIntentRef.current) {
          const routeHighlight = highlightCorridorOnRouteSelect(data.corridor.id);
          setHighlightedTrainNumber(routeHighlight.highlightedTrainNumber);
          setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
        } else {
          const cleared = clearCorridorHighlight();
          setHighlightedTrainNumber(cleared.highlightedTrainNumber);
          setHighlightedCorridorId(cleared.highlightedCorridorId);
        }
        setSelectedTrainNumber(initialTrain?.trainNumber ?? null);
        setSelectedRunDay(0);
        if (initialTrain) {
          setSelectedCoachUnitIdx(getDefaultPassengerCoachIdx(initialTrain));
          setSelectedSeatNumber(1);
        }
        const hubStation =
          data.stations.find((s) => s.isJunction) ?? data.stations[3] ?? data.stations[0] ?? null;
        setSelectedStationCode(hubStation?.code ?? null);
        setTimelineSelectedStationCode(null);
        setStationBoardOpen(false);
        setCoachExplorerOpen(false);
        setCoachInteriorOpen(false);
        setCoachSeatPovOpen(false);
        setCameraMode('OVERVIEW');
        setCameraResetSeq((n) => n + 1);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load corridor dataset.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCorridorLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedCorridorId]);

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
      if (now - lastEmit >= 28) {
        const dtSec = clampSimDeltaSeconds((now - lastTime) / 1000);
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

  const fleetSnapshot = useMemo<FleetTelemetrySnapshot>(() => {
    if (!dataset || !simState) {
      return { telemetryByTrain: {}, nextStationByTrain: {}, clockMinsByTrain: {} };
    }
    return computeFleetTelemetry(dataset, simState);
  }, [dataset, simState]);

  const fleetActiveTrain = useMemo(() => {
    if (!dataset) return null;
    return (
      dataset.trains.find((t) => t.trainNumber === selectedTrainNumber) ??
      dataset.trains[0] ??
      null
    );
  }, [dataset, selectedTrainNumber]);

  const activeTrain = useMemo(() => {
    if (!dataset) return fleetActiveTrain;
    if (selectedRealTrainOverlay && selectedRealTrainOverlay.corridorId === dataset.corridor.id) {
      const targetNorm = normalizeTrainNumber(selectedRealTrainOverlay.match.trainNumber);
      const overlayForTrain =
        liveTrainStatus &&
        liveTrainStatus.source === 'live' &&
        normalizeTrainNumber(liveTrainStatus.trainNumber) === targetNorm
          ? liveTrainStatus
          : liveStatusByTrain[selectedRealTrainOverlay.match.trainNumber] ??
            liveStatusByTrain[targetNorm];
      const realModel = buildRealTrainCorridorModel(
        selectedRealTrainOverlay.match,
        dataset.corridor.totalDistanceKm,
        overlayForTrain
      );
      return applyTrainModelTimetableOverride(realModel, dataset.stations, overlayForTrain);
    }
    if (!fleetActiveTrain) return null;
    const fleetNorm = normalizeTrainNumber(fleetActiveTrain.trainNumber);
    const fleetLiveOverlay =
      liveTrainStatus &&
      liveTrainStatus.source === 'live' &&
      normalizeTrainNumber(liveTrainStatus.trainNumber) === fleetNorm
        ? liveTrainStatus
        : liveStatusByTrain[fleetActiveTrain.trainNumber] ?? liveStatusByTrain[fleetNorm];
    return applyTrainModelTimetableOverride(fleetActiveTrain, dataset.stations, fleetLiveOverlay);
  }, [
    dataset,
    fleetActiveTrain,
    liveStatusByTrain,
    liveTrainStatus,
    selectedRealTrainOverlay,
  ]);

  const activeEffectiveSimMins = useMemo(() => {
    if (!simState || !activeTrain) return 0;
    if (selectedRealTrainOverlay && selectedRealTrainOverlay.corridorId === dataset?.corridor.id) {
      return getCorridorClockMinutes(simState);
    }
    return getTrainEffectiveClockMinutes(simState, activeTrain);
  }, [activeTrain, dataset?.corridor.id, selectedRealTrainOverlay, simState]);

  const corridorSignals = useMemo(() => {
    if (!dataset) return null;
    return buildCorridorSignals(dataset.stations, dataset.corridor.totalDistanceKm);
  }, [dataset]);

  const evaluatedSignals = useMemo(() => {
    if (!dataset || !corridorSignals) return undefined;
    return evaluateBlockSignals(
      corridorSignals,
      dataset.trains,
      fleetSnapshot.telemetryByTrain,
      dataset.corridor.totalDistanceKm
    );
  }, [corridorSignals, dataset, fleetSnapshot.telemetryByTrain]);

  const selectedStation = useMemo(() => {
    if (!dataset || !selectedStationCode) return null;
    return dataset.stations.find((s) => s.code === selectedStationCode) ?? null;
  }, [dataset, selectedStationCode]);

  const fleetSummary = useMemo(() => {
    if (!dataset || !simState) return undefined;
    return summarizeFleetActivity(
      dataset.trains,
      fleetSnapshot.telemetryByTrain,
      getCorridorClockMinutes(simState)
    );
  }, [dataset, fleetSnapshot.telemetryByTrain, simState]);

  const corridorHighlighted = isActiveCorridorHighlighted(
    highlightedCorridorId,
    dataset?.corridor.id
  );
  const highlightedStopCodes = useMemo(() => {
    if (!corridorHighlighted || !dataset || !highlightedTrainNumber) return [];
    const targetTrain = dataset.trains.find((t) => t.trainNumber === highlightedTrainNumber);
    return targetTrain ? targetTrain.stops.map((s) => s.stationCode) : [];
  }, [corridorHighlighted, dataset, highlightedTrainNumber]);

  const isRealTrainActive = Boolean(
    dataset &&
      selectedRealTrainOverlay &&
      selectedRealTrainOverlay.corridorId === dataset.corridor.id &&
      activeTrain
  );

  const hasTrainTimetableOverride = Boolean(
    activeTrain && getTimetableOverrideRule(activeTrain.trainNumber)
  );

  const dynamicRouteResolution = useMemo(() => {
    if ((!isRealTrainActive && !hasTrainTimetableOverride) || !activeTrain || !dataset) {
      return null;
    }
    return resolveDynamicRealTrainRoute(activeTrain.stops, {
      corridorStations: dataset.stations,
      corridorWaypoints: dataset.corridor.waypoints,
      stationIndex: realTimetableMeta?.stationIndex ?? null,
    });
  }, [
    activeTrain,
    dataset,
    hasTrainTimetableOverride,
    isRealTrainActive,
    realTimetableMeta?.stationIndex,
  ]);

  const dynamicRouteActive = Boolean(
    dynamicRouteResolution?.extendsBeyondCorridor &&
      dynamicRouteResolution.waypoints.length >= 2
  );

  const activeLiveStatus = useMemo(() => {
    if (!activeTrain) return null;
    const activeNorm = normalizeTrainNumber(activeTrain.trainNumber);
    if (liveTrainStatus && normalizeTrainNumber(liveTrainStatus.trainNumber) === activeNorm) {
      return liveTrainStatus;
    }
    const fromMap = liveStatusByTrain[activeTrain.trainNumber] ?? liveStatusByTrain[activeNorm];
    return fromMap?.source === 'live' ? fromMap : null;
  }, [activeTrain, liveStatusByTrain, liveTrainStatus]);

  const realTrainScheduledState = useMemo<DelayAdjustedProgressResult | null>(() => {
    if ((!isRealTrainActive && !hasTrainTimetableOverride) || !activeTrain || !dataset) {
      return null;
    }
    const fleetBaseDelay = fleetActiveTrain
      ? (fleetSnapshot.telemetryByTrain[fleetActiveTrain.trainNumber]?.delayMins ?? 0)
      : 0;
    const fallbackDelay = isRealTrainActive ? 0 : fleetBaseDelay;
    return resolveDelayAdjustedTrainProgress(
      activeTrain,
      activeEffectiveSimMins,
      fallbackDelay,
      dataset.corridor.totalDistanceKm,
      activeLiveStatus
    );
  }, [
    activeEffectiveSimMins,
    activeLiveStatus,
    activeTrain,
    dataset,
    fleetActiveTrain,
    fleetSnapshot.telemetryByTrain,
    hasTrainTimetableOverride,
    isRealTrainActive,
  ]);

  const activeTelemetry = useMemo(() => {
    const fleetBase = fleetActiveTrain
      ? fleetSnapshot.telemetryByTrain[fleetActiveTrain.trainNumber]
      : undefined;

    if ((isRealTrainActive || hasTrainTimetableOverride) && activeTrain && realTrainScheduledState) {
      return {
        trainNumber: activeTrain.trainNumber,
        currentKm: realTrainScheduledState.currentKm,
        speedKmph: realTrainScheduledState.speedKmph,
        delayMins: realTrainScheduledState.delayMins,
        status: realTrainScheduledState.status,
        signalSource:
          realTrainScheduledState.hasLiveDelay
            ? ('GPS' as const)
            : isRealTrainActive
              ? ('SCHEDULE_INTERPOLATED' as const)
              : (fleetBase?.signalSource ?? ('GPS' as const)),
        lastUpdated: new Date().toISOString(),
      };
    }

    if (!fleetBase) return undefined;
    if (activeLiveStatus && activeLiveStatus.source === 'live') {
      return {
        ...fleetBase,
        delayMins: activeLiveStatus.delayMinutes,
      };
    }
    return fleetBase;
  }, [
    activeLiveStatus,
    activeTrain,
    fleetActiveTrain,
    fleetSnapshot.telemetryByTrain,
    hasTrainTimetableOverride,
    isRealTrainActive,
    realTrainScheduledState,
  ]);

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
    const journeyDate = getLocalTodayIsoDate();
    setLiveStatusChecking(true);
    void fetchLiveTrainStatus(targetNumber, journeyDate, { forceRefresh })
      .then((res) => {
        if (res.source === 'live') {
          setLiveTrainStatus(res);
          setLiveStatusByTrain((prev) => ({
            ...prev,
            [res.trainNumber]: res,
          }));
        } else if (res.status === 'exhausted' || res.status === 'error') {
          setLiveTrainStatus(res);
        }
      })
      .finally(() => {
        setLiveStatusChecking(false);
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
    if (!isRealTrainActive || !selectedRealTrainOverlay) return null;
    return selectedRealTrainOverlay.match.fromCode ?? null;
  }, [isRealTrainActive, selectedRealTrainOverlay]);

  const nearbyTrackCorridorLabel = useMemo(() => {
    if ((!isRealTrainActive && !hasTrainTimetableOverride) || !dataset || !activeTrain) {
      return null;
    }
    const trainOrigin = activeTrain.stops[0]?.stationCode;
    const trainDest = activeTrain.stops[activeTrain.stops.length - 1]?.stationCode;
    const corrFirst = dataset.stations[0]?.code;
    const corrLast = dataset.stations[dataset.stations.length - 1]?.code;
    const sameEndpoints =
      (trainOrigin === corrFirst && trainDest === corrLast) ||
      (trainOrigin === corrLast && trainDest === corrFirst);
    if (sameEndpoints) return null;
    const num = getCorridorNumber(dataset.corridor.id);
    const shortId = dataset.corridor.id.replace('-', '–');
    return `3D track: ${num !== null ? `#${num} ` : ''}${shortId}`;
  }, [activeTrain, dataset, hasTrainTimetableOverride, isRealTrainActive]);

  const activeNextStation = useMemo(() => {
    if ((isRealTrainActive || hasTrainTimetableOverride) && activeTrain && realTrainScheduledState && dataset) {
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
      const isCorridorStation = dataset.stations.some((s) => s.code === code);
      const remainingKm = computeRemainingStopKm(
        activeTrain,
        realTrainScheduledState.currentKm,
        code,
        dataset.stations
      );

      return {
        code,
        name:
          (realTrainScheduledState.currentStationCode && activeLiveStatus?.currentStationName) ||
          resolveStationDisplayName(
            code,
            dataset.stations.find((s) => s.code === code)?.name,
            realTimetableMeta?.stationIndex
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
    dataset,
    fleetActiveTrain,
    fleetSnapshot.nextStationByTrain,
    hasTrainTimetableOverride,
    isRealTrainActive,
    realTrainScheduledState,
    realTimetableMeta?.stationIndex,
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

  if (!dataset || !simState) {
    return (
      <main className="flex h-full w-full items-center justify-center bg-rail-bg text-sm text-slate-400">
        Loading #1 SBC ↔ MAS 3D telemetry corridor...
      </main>
    );
  }

  const syncDefaultCoachForTrain = (trainNumber: string) => {
    const found = dataset?.trains.find((t) => t.trainNumber === trainNumber);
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

  const handleBackToSearch = () => {
    previewIntentRef.current = false;
    setViewMode('LANDING');
    setCameraMode('OVERVIEW');
    const cleared = clearCorridorHighlight();
    setHighlightedTrainNumber(cleared.highlightedTrainNumber);
    setHighlightedCorridorId(cleared.highlightedCorridorId);
    setSecondaryHighlightCorridorId(null);
    setActiveTransferSession(null);
    setSelectedRealTrainOverlay(null);
    setOutsideCorridorNotice(null);
    setTimelineSelectedStationCode(null);
    setStationBoardOpen(false);
    setCoachExplorerOpen(false);
    setCoachInteriorOpen(false);
    setCoachSeatPovOpen(false);
    setCameraResetSeq((n) => n + 1);
  };

  const handlePreviewSearchRoute = (preview: SearchRoutePreview | null) => {
    if (!preview) {
      handleClearTrainHighlight();
      return;
    }
    previewIntentRef.current = true;
    setHighlightedTrainNumber(null);
    setHighlightedCorridorId(preview.primaryCorridorId);
    setSecondaryHighlightCorridorId(preview.secondaryCorridorId ?? null);
    if (preview.primaryCorridorId !== selectedCorridorId) {
      setSelectedCorridorId(preview.primaryCorridorId);
    }
  };

  const handleSelectManualCorridor = (nextCorridorId: string) => {
    pendingTrainSwitchRef.current = null;
    previewIntentRef.current = false;
    setActiveTransferSession(null);
    setSelectedRealTrainOverlay(null);
    setOutsideCorridorNotice(null);
    setTimelineSelectedStationCode(null);
    setSecondaryHighlightCorridorId(null);
    setViewMode('CORRIDOR');
    const routeHighlight = highlightCorridorOnRouteSelect(nextCorridorId);
    setHighlightedTrainNumber(routeHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
    setSelectedCorridorId(nextCorridorId);
  };

  const focusCorridorAndTrain = (
    corridorId: string,
    trainNumber: string,
    dayOffset: RunDayOffset = 0
  ) => {
    previewIntentRef.current = false;
    setViewMode('CORRIDOR');
    if (corridorId === dataset.corridor.id) {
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
      dayOffset,
      nextCameraMode: 'OVERVIEW',
    };
    const nextHighlight = highlightTrainInCorridor(corridorId, trainNumber);
    setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(nextHighlight.highlightedCorridorId);
    setSelectedCorridorId(corridorId);
  };

  const handleSelectCrossCorridorTrain = (
    trainNumber: string,
    corridorId: string,
    dayOffset: RunDayOffset = 0
  ) => {
    setActiveTransferSession(null);
    setSelectedRealTrainOverlay(null);
    setOutsideCorridorNotice(null);
    setTimelineSelectedStationCode(null);
    setSecondaryHighlightCorridorId(null);
    focusCorridorAndTrain(corridorId, trainNumber, dayOffset);
  };

  const handleSelectRealTrain = (
    match: RealTimetableRouteMatch,
    dayOffset: RunDayOffset = 0
  ) => {
    setActiveTransferSession(null);
    setSecondaryHighlightCorridorId(null);
    setSelectedRealTrainOverlay({ corridorId: match.corridorId, match });
    setOutsideCorridorNotice(null);
    triggerLiveEnrichment(match.trainNumber, false);
    previewIntentRef.current = false;
    setViewMode('CORRIDOR');
    const proxyTrain =
      match.corridorId === dataset.corridor.id
        ? (dataset.trains.find((t) => t.direction === match.direction) ?? dataset.trains[0])
        : undefined;
    const proxyNum = proxyTrain?.trainNumber ?? '';

    if (match.corridorId === dataset.corridor.id) {
      setSelectedTrainNumber(proxyNum || null);
      const routeHighlight = highlightCorridorOnRouteSelect(match.corridorId);
      setHighlightedTrainNumber(null);
      setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
      setSelectedRunDay(dayOffset);
      if (proxyNum) syncDefaultCoachForTrain(proxyNum);
      const focusRes = resolveCorridorStationFocus(
        match.fromCode,
        dataset.stations,
        match.realStops.map((rs) => ({ stationCode: rs[0] }))
      );
      setSelectedStationCode(focusRes.focusStationCode);
      setTimelineSelectedStationCode(match.fromCode);
      setCameraMode('OVERVIEW');
      setStationBoardOpen((prev) => resolveStationBoardOnCameraChange('OVERVIEW', prev));
      setCameraResetSeq((n) => n + 1);
      return;
    }

    pendingTrainSwitchRef.current = {
      corridorId: match.corridorId,
      trainNumber: proxyNum,
      dayOffset,
      nextCameraMode: 'OVERVIEW',
    };
    const routeHighlight = highlightCorridorOnRouteSelect(match.corridorId);
    setHighlightedTrainNumber(null);
    setHighlightedCorridorId(routeHighlight.highlightedCorridorId);
    setSelectedCorridorId(match.corridorId);
  };

  const handleSelectTransferJourney = (
    route: PanIndiaTransferRoute,
    legToFocus: 1 | 2,
    dayOffset: RunDayOffset = 0
  ) => {
    setSelectedRealTrainOverlay(null);
    setActiveTransferSession({ route, activeLeg: legToFocus, dayOffset });
    const targetLeg = legToFocus === 1 ? route.leg1 : route.leg2;
    const otherLeg = legToFocus === 1 ? route.leg2 : route.leg1;
    setSecondaryHighlightCorridorId(otherLeg.corridorId);
    focusCorridorAndTrain(targetLeg.corridorId, targetLeg.trainNumber, dayOffset);
  };

  const handleSelectTrain = (trainNumber: string) => {
    setSelectedRealTrainOverlay(null);
    setOutsideCorridorNotice(null);
    triggerLiveEnrichment(trainNumber, false);
    const resolved = resolveCorridorForTrainNumber(trainNumber, dataset.corridor.id);
    if (
      resolved &&
      resolved.corridorId !== dataset.corridor.id &&
      !dataset.trains.some((t) => t.trainNumber === trainNumber)
    ) {
      handleSelectCrossCorridorTrain(resolved.trainNumber, resolved.corridorId, 0);
      return;
    }
    const nextHighlight = highlightTrainInCorridor(dataset.corridor.id, trainNumber);
    setSelectedTrainNumber(trainNumber);
    setTimelineSelectedStationCode(null);
    setHighlightedTrainNumber(nextHighlight.highlightedTrainNumber);
    setHighlightedCorridorId(nextHighlight.highlightedCorridorId);
    setSelectedRunDay(simState.runDayOffsetByTrain?.[trainNumber] ?? 0);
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
      setLiveFeedStatus(result);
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
    setSelectedRealTrainOverlay(null);
    setOutsideCorridorNotice(null);
    triggerLiveEnrichment(trainNumber, false);
    const resolved = resolveCorridorForTrainNumber(trainNumber, dataset.corridor.id);
    if (
      resolved &&
      resolved.corridorId !== dataset.corridor.id &&
      !dataset.trains.some((t) => t.trainNumber === trainNumber)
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
      dataset.stations,
      activeTrain?.stops
    );
    if (focusRes.outsideCorridorMap) {
      const shortTrack =
        nearbyTrackCorridorLabel?.replace(/^3D track:\s*/i, '') ??
        formatCorridorIdWithNumber(dataset.corridor.id);
      const displayName = resolveStationDisplayName(
        stationCode,
        null,
        realTimetableMeta?.stationIndex
      );
      const label = displayName !== stationCode ? `${stationCode} (${displayName})` : stationCode;
      setOutsideCorridorNotice(
        `${label} is outside the ${shortTrack} 3D yard map${
          focusRes.focusStationCode ? ` · 3D camera anchored at ${focusRes.focusStationCode}` : ''
        }`
      );
      if (focusRes.focusStationCode) {
        const next = selectStationForUnobstructedView(focusRes.focusStationCode);
        setSelectedStationCode(next.selectedStationCode);
        setStationBoardOpen(next.stationBoardOpen);
        setCameraMode(next.cameraMode);
        setCameraResetSeq((n) => n + 1);
      }
      return;
    }

    setOutsideCorridorNotice(null);
    const next = selectStationForUnobstructedView(stationCode);
    setSelectedStationCode(next.selectedStationCode);
    setStationBoardOpen(next.stationBoardOpen);
    setCameraMode(next.cameraMode);
    setCameraResetSeq((n) => n + 1);
  };

  const handleSwitchStationFromBoard = (stationCode: string) => {
    setTimelineSelectedStationCode(stationCode);
    setOutsideCorridorNotice(null);
    setSelectedStationCode(stationCode);
    setCameraMode('STATION');
    setCameraResetSeq((n) => n + 1);
  };

  const handleFocusTrainFromBoard = (trainNumber: string) => {
    setSelectedRealTrainOverlay(null);
    const nextHighlight = highlightTrainInCorridor(dataset.corridor.id, trainNumber);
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
    await runOnDemandFeedSync((corridorId) => syncLiveCorridorStatus({ corridorId }));
  };

  const handleToggleDeadZone = () => {
    setSimState((prev) => (prev ? { ...prev, deadZoneActive: !prev.deadZoneActive } : prev));
  };

  const corridorClockMins = getCorridorClockMinutes(simState);
  const istSnapshotInfo = formatIstClockAndDate(new Date());

  const activeSignalAspect =
    fleetActiveTrain && fleetSnapshot.telemetryByTrain[fleetActiveTrain.trainNumber] && evaluatedSignals
      ? evaluateTrainSignalControl(
          fleetActiveTrain,
          fleetSnapshot.telemetryByTrain[fleetActiveTrain.trainNumber]!.currentKm,
          getTrainMaxSpeedKmph(fleetActiveTrain),
          evaluatedSignals
        ).nextSignal?.aspect ?? null
      : null;

  return (
    <div className="relative h-full w-full overflow-hidden bg-rail-bg text-slate-100">
      <RailwayCanvas
        dataset={dataset}
        telemetryByTrain={fleetSnapshot.telemetryByTrain}
        assignedPlatformsByTrain={fleetSnapshot.assignedPlatformsByTrain}
        simSpeed={REAL_TIME_SIM_SPEED}
        cameraMode={cameraMode}
        dragMode={dragMode}
        cameraResetSeq={cameraResetSeq}
        selectedTrainNumber={fleetActiveTrain?.trainNumber ?? null}
        selectedStationCode={selectedStationCode}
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
        corridor={dataset.corridor}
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
              corridorId={dataset.corridor.id}
              stations={dataset.stations}
              trains={dataset.trains}
              activeTrain={activeTrain}
              activeTelemetry={activeTelemetry}
              activeNextStation={activeNextStation}
              highlightedTrainNumber={highlightedTrainNumber}
              highlightedCorridorId={highlightedCorridorId}
              selectedRunDay={selectedRunDay}
              elapsedSimMins={simState.elapsedSimMins}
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
          key={`fleet-${dataset.corridor.id}`}
          corridorId={dataset.corridor.id}
          trains={dataset.trains}
          telemetryByTrain={fleetSnapshot.telemetryByTrain}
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
                stations={dataset.stations}
                trains={dataset.trains}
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
          key={`timeline-${dataset.corridor.id}`}
          train={activeTrain}
          stations={dataset.stations}
          telemetry={activeTelemetry}
          effectiveSimMins={activeEffectiveSimMins}
          selectedStationCode={timelineSelectedStationCode ?? selectedStationCode}
          cameraStationCode={selectedStationCode}
          cameraMode={cameraMode}
          stationIndex={realTimetableMeta?.stationIndex}
          timeFormat={timeFormat}
          isRealTrainOverlay={isRealTrainActive}
          dynamicRouteActive={dynamicRouteActive}
          boardingStationCode={boardingStationCode}
          nearbyTrackCorridorLabel={nearbyTrackCorridorLabel}
          outsideCorridorNotice={outsideCorridorNotice}
          liveStatus={activeLiveStatus}
          onRetryLiveStatus={handleRetryLiveTrainStatus}
          onSelectStation={handleSelectStation}
        />
      </TelemetryHUD>
    </div>
  );
}

export default App;
