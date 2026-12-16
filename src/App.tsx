import { useEffect, useMemo, useState } from 'react';
import { CoachSeatInspector } from './components/CoachSeatInspector';
import { JourneyTimeline } from './components/JourneyTimeline';
import { StationBoardOverlay } from './components/StationBoardOverlay';
import { TelemetryHUD } from './components/TelemetryHUD';
import { TrainSearchBar } from './components/TrainSearchBar';
import { TrainSelector } from './components/TrainSelector';
import { getDefaultPassengerCoachIdx } from './engine/coachLayout';
import { getTrainMaxSpeedKmph } from './engine/routeMath';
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
  type SimSpeed,
  type SimulationState,
  advanceSimulation,
  applyLiveFeedOverridesToSimulation,
  clampSimDeltaSeconds,
  computeFleetTelemetry,
  createSimulationState,
  formatIstClockAndDate,
  formatSimulationClock,
  getCorridorClockMinutes,
  getTrainEffectiveClockMinutes,
  setSimulationSpeedWithClockMode,
  setTrainRunDayOffset,
  syncSimulationToRealIst,
} from './engine/telemetrySim';
import type { RunDayOffset } from './engine/trainSearch';
import type { CameraMode } from './scene/CameraRig';
import { RailwayCanvas } from './scene/RailwayCanvas';
import {
  type LiveCorridorFeedResult,
  createSimulationFallbackResult,
  getCachedCorridorStatus,
  getConfiguredRailApiKey,
  syncLiveCorridorStatus,
} from './services/liveRailFeed';
import type { CorridorDataset } from './types/railway';

export function App() {
  const [dataset, setDataset] = useState<CorridorDataset | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [simState, setSimState] = useState<SimulationState | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('OVERVIEW');
  const [cameraResetSeq, setCameraResetSeq] = useState(0);
  const [selectedTrainNumber, setSelectedTrainNumber] = useState<string | null>(null);
  const [selectedRunDay, setSelectedRunDay] = useState<RunDayOffset>(0);
  const [selectedStationCode, setSelectedStationCode] = useState<string | null>(null);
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
  const hasLiveApiKey = useMemo(() => getConfiguredRailApiKey() !== null, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/data/corridors/sbc-mas.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CorridorDataset>;
      })
      .then((data) => {
        if (cancelled) return;
        setDataset(data);
        let initialSim = createSimulationState(data, 10);
        const cachedFeed = getCachedCorridorStatus(data.corridor.id);
        setLiveFeedStatus(cachedFeed);
        if (cachedFeed.source === 'LIVE CACHE') {
          initialSim = applyLiveFeedOverridesToSimulation(initialSim, cachedFeed.trainOverrides);
        }
        setSimState(initialSim);
        setSelectedTrainNumber(data.trains[0]?.trainNumber ?? null);
        setSelectedStationCode(data.stations[3]?.code ?? data.stations[0]?.code ?? null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load corridor dataset.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!dataset || !simState || simState.simSpeed === 0) return;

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
  }, [dataset, simState?.simSpeed]);

  const fleetSnapshot = useMemo<FleetTelemetrySnapshot>(() => {
    if (!dataset || !simState) {
      return { telemetryByTrain: {}, nextStationByTrain: {}, clockMinsByTrain: {} };
    }
    return computeFleetTelemetry(dataset, simState);
  }, [dataset, simState]);

  const activeTrain = useMemo(() => {
    if (!dataset) return null;
    return (
      dataset.trains.find((t) => t.trainNumber === selectedTrainNumber) ??
      dataset.trains[0] ??
      null
    );
  }, [dataset, selectedTrainNumber]);

  const activeEffectiveSimMins = useMemo(() => {
    if (!simState || !activeTrain) return 0;
    return getTrainEffectiveClockMinutes(simState, activeTrain);
  }, [activeTrain, simState]);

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
        Loading SBC ↔ MAS 3D telemetry corridor...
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

  const handleSelectTrain = (trainNumber: string) => {
    setSelectedTrainNumber(trainNumber);
    setSelectedRunDay(simState.runDayOffsetByTrain?.[trainNumber] ?? 0);
    syncDefaultCoachForTrain(trainNumber);
    if (cameraMode === 'OVERVIEW' || cameraMode === 'STATION') {
      setCameraMode('FOLLOW');
      setStationBoardOpen((prev) => resolveStationBoardOnCameraChange('FOLLOW', prev));
      setCameraResetSeq((n) => n + 1);
    }
  };

  const handleSelectTrainRun = (trainNumber: string, dayOffset: RunDayOffset) => {
    setSelectedTrainNumber(trainNumber);
    setSelectedRunDay(dayOffset);
    syncDefaultCoachForTrain(trainNumber);
    setSimState((prev) => (prev ? setTrainRunDayOffset(prev, trainNumber, dayOffset) : prev));
    setCameraMode('FOLLOW');
    setStationBoardOpen((prev) => resolveStationBoardOnCameraChange('FOLLOW', prev));
    setCameraResetSeq((n) => n + 1);
  };

  const handleSelectStation = (stationCode: string) => {
    const next = selectStationForUnobstructedView(stationCode);
    setSelectedStationCode(next.selectedStationCode);
    setStationBoardOpen(next.stationBoardOpen);
    setCameraMode(next.cameraMode);
    setCameraResetSeq((n) => n + 1);
  };

  const handleSwitchStationFromBoard = (stationCode: string) => {
    setSelectedStationCode(stationCode);
    setCameraMode('STATION');
    setCameraResetSeq((n) => n + 1);
  };

  const handleFocusTrainFromBoard = (trainNumber: string) => {
    setSelectedTrainNumber(trainNumber);
    setSelectedRunDay(simState.runDayOffsetByTrain?.[trainNumber] ?? 0);
    syncDefaultCoachForTrain(trainNumber);
    setStationBoardOpen(false);
    setCameraMode('FOLLOW');
    setCameraResetSeq((n) => n + 1);
  };

  const handleOpenRakeFromBoard = (trainNumber: string) => {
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

  const handleChangeSimSpeed = (speed: SimSpeed) => {
    setSimState((prev) => (prev ? setSimulationSpeedWithClockMode(prev, speed) : prev));
  };

  const handleToggleRealIst = () => {
    setSimState((prev) => {
      if (!prev) return prev;
      if (prev.istSynced) {
        return setSimulationSpeedWithClockMode(prev, 10);
      }
      return syncSimulationToRealIst(prev, new Date());
    });
  };

  const handleSyncLiveFeed = async () => {
    if (!dataset || liveFeedSyncing) return;
    setLiveFeedSyncing(true);
    try {
      const result = await syncLiveCorridorStatus({
        corridorId: dataset.corridor.id,
      });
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

  const handleToggleDeadZone = () => {
    setSimState((prev) => (prev ? { ...prev, deadZoneActive: !prev.deadZoneActive } : prev));
  };

  const corridorClockMins = getCorridorClockMinutes(simState);
  const istSnapshotInfo = formatIstClockAndDate(new Date());

  const activeTelemetry = activeTrain
    ? fleetSnapshot.telemetryByTrain[activeTrain.trainNumber]
    : undefined;
  const activeNextStation = activeTrain
    ? fleetSnapshot.nextStationByTrain[activeTrain.trainNumber]
    : undefined;
  const activeSignalAspect =
    activeTrain && activeTelemetry && evaluatedSignals
      ? evaluateTrainSignalControl(
          activeTrain,
          activeTelemetry.currentKm,
          getTrainMaxSpeedKmph(activeTrain),
          evaluatedSignals
        ).nextSignal?.aspect ?? null
      : null;

  return (
    <div className="relative h-full w-full overflow-hidden bg-rail-bg text-slate-100">
      <RailwayCanvas
        dataset={dataset}
        telemetryByTrain={fleetSnapshot.telemetryByTrain}
        simSpeed={simState.simSpeed}
        cameraMode={cameraMode}
        cameraResetSeq={cameraResetSeq}
        selectedTrainNumber={activeTrain?.trainNumber ?? null}
        selectedStationCode={selectedStationCode}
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
        simClock={formatSimulationClock(simState.elapsedSimMins, simState.baseClockMins)}
        istSynced={Boolean(simState.istSynced)}
        istDateLabel={istSnapshotInfo.dateString}
        simSpeed={simState.simSpeed}
        deadZoneActive={simState.deadZoneActive}
        feedSource={liveFeedStatus.source}
        feedSyncedAtIso={liveFeedStatus.syncedAtIso}
        feedSyncing={liveFeedSyncing}
        hasLiveApiKey={hasLiveApiKey}
        cameraMode={cameraMode}
        activeTrain={activeTrain}
        activeTelemetry={activeTelemetry}
        activeSignalAspect={activeSignalAspect}
        nextStation={activeNextStation}
        selectedStationCode={selectedStationCode}
        stationBoardOpen={stationBoardOpen}
        onChangeSimSpeed={handleChangeSimSpeed}
        onToggleRealIst={handleToggleRealIst}
        onSyncLiveFeed={() => void handleSyncLiveFeed()}
        onToggleDeadZone={handleToggleDeadZone}
        onChangeCameraMode={handleChangeCameraMode}
        onToggleStationBoard={() =>
          setStationBoardOpen((prev) => toggleStationBoardInCameraMode(cameraMode, prev))
        }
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
              stations={dataset.stations}
              trains={dataset.trains}
              activeTrain={activeTrain}
              activeTelemetry={activeTelemetry}
              activeNextStation={activeNextStation}
              selectedRunDay={selectedRunDay}
              elapsedSimMins={simState.elapsedSimMins}
              corridorClockMins={corridorClockMins}
              coachExplorerOpen={coachExplorerOpen}
              onSelectTrainRun={handleSelectTrainRun}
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
          trains={dataset.trains}
          telemetryByTrain={fleetSnapshot.telemetryByTrain}
          selectedTrainNumber={activeTrain?.trainNumber ?? null}
          onSelectTrain={handleSelectTrain}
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
                selectedTrainNumber={activeTrain?.trainNumber ?? null}
                onSelectStation={handleSwitchStationFromBoard}
                onFocusTrain={handleFocusTrainFromBoard}
                onOpenRakeExplorer={handleOpenRakeFromBoard}
                onClose={() => setStationBoardOpen(false)}
              />
            </div>
          )}

        <JourneyTimeline
          train={activeTrain}
          stations={dataset.stations}
          telemetry={activeTelemetry}
          effectiveSimMins={activeEffectiveSimMins}
          selectedStationCode={selectedStationCode}
          onSelectStation={handleSelectStation}
        />
      </TelemetryHUD>
    </div>
  );
}

export default App;
