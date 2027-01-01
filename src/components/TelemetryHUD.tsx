import type { ReactNode } from 'react';
import { formatCorridorIdWithNumber, getCorridorNumber } from '../data/corridors';
import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import { formatCorridorHighlightChipLabel } from '../engine/corridorHighlight';
import type { SignalAspect } from '../engine/signaling';
import type { FleetActivitySummary, NextStationInfo } from '../engine/telemetrySim';
import { formatClockTime, type TimeFormat } from '../engine/trainSearch';
import {
  type TrainRunLifecycleState,
  computeRemainingStopKm,
  computeTripKmProgress,
  resolveActiveTelemetryLastUpdated,
} from '../engine/tripMetrics';
import { type CameraMode, type DragInteractionMode, isMapOrbitMode } from '../scene/CameraRig';
import type { CorridorFeedSource, RailProviderId } from '../services/liveRailFeed';
import type {
  Corridor,
  SignalSource,
  TelemetryStatus,
  Train,
  TrainTelemetry,
} from '../types/railway';

// Hook for upcoming "Are you inside?" toggle to reveal live on-board speed (km/h)
const SHOW_ONBOARD_SPEED = false;

export interface ActiveTransferHudBanner {
  transferCode: string;
  transferName: string;
  activeLeg: 1 | 2;
  otherCorridorLabel: string;
  onSwitchLeg: () => void;
}

export interface TelemetryHUDProps {
  corridor: Corridor;
  selectedCorridorId?: string;
  corridorLoading?: boolean;
  onSelectCorridor?: (corridorId: string) => void;
  landingMode?: boolean;
  activeTransferBanner?: ActiveTransferHudBanner | null;
  onBackToSearch?: () => void;
  simClock: string;
  timeFormat?: TimeFormat;
  onTimeFormatChange?: (nextFormat: TimeFormat) => void;
  istDateLabel?: string;
  deadZoneActive: boolean;
  feedSource?: CorridorFeedSource;
  feedProvider?: RailProviderId | null;
  feedSyncedAtIso?: string | null;
  feedSyncing?: boolean;
  hasLiveApiKey?: boolean;
  liveApiConfigured?: boolean;
  liveTrainStatus?: LiveTrainEnrichment | null;
  liveStatusChecking?: boolean;
  onCheckLiveTrainStatus?: () => void;
  fleetSummary?: FleetActivitySummary;
  cameraMode: CameraMode;
  dragMode?: DragInteractionMode;
  activeTrain: Train | null;
  activeTelemetry: TrainTelemetry | undefined;
  activeLifecycleState?: TrainRunLifecycleState;
  activeNextRunLabel?: string | null;
  activeSignalAspect?: SignalAspect | null;
  nextStation: NextStationInfo | undefined;
  selectedStationCode?: string | null;
  boardingStationCode?: string | null;
  nearbyTrackCorridorLabel?: string | null;
  highlightedTrainNumber?: string | null;
  highlightedCorridorId?: string | null;
  stationBoardOpen?: boolean;
  onResyncIst?: () => void;
  onSyncLiveFeed?: () => void;
  onToggleDeadZone: () => void;
  onChangeCameraMode: (mode: CameraMode) => void;
  onToggleDragMode?: () => void;
  onToggleStationBoard?: () => void;
  onClearTrainHighlight?: () => void;
  hideTelemetryOverlays?: boolean;
  searchBar?: ReactNode;
  children?: ReactNode;
}

const CAMERA_MODES: { mode: CameraMode; label: string }[] = [
  { mode: 'OVERVIEW', label: 'Overview' },
  { mode: 'FOLLOW', label: 'Follow Train' },
  { mode: 'CAB', label: 'Cab POV' },
  { mode: 'STATION', label: 'Station View' },
];

const SIGNAL_META: Record<
  SignalSource,
  { label: string; badgeClass: string; dotClass: string }
> = {
  GPS: {
    label: 'GPS Lock',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    dotClass: 'bg-emerald-400',
  },
  CELL_TOWER: {
    label: 'Cell Tower',
    badgeClass: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    dotClass: 'bg-sky-400',
  },
  SCHEDULE_INTERPOLATED: {
    label: 'Schedule Estimated',
    badgeClass: 'border-rose-500/50 bg-rose-500/20 text-rose-200',
    dotClass: 'bg-rose-400 animate-pulse',
  },
};

const STATUS_BADGE: Record<TelemetryStatus, string> = {
  RUNNING: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  HALTED: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  SIGNAL_ESTIMATED: 'border-rose-500/50 bg-rose-500/20 text-rose-200',
};

const ASPECT_BADGE: Record<SignalAspect, { label: string; badgeClass: string }> = {
  GREEN: {
    label: 'ABS: GREEN',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  DOUBLE_YELLOW: {
    label: 'ABS: DBL YELLOW',
    badgeClass: 'border-amber-500/45 bg-amber-500/15 text-amber-200',
  },
  YELLOW: {
    label: 'ABS: YELLOW',
    badgeClass: 'border-amber-500/55 bg-amber-500/20 text-amber-300',
  },
  RED: {
    label: 'ABS: RED HOLD',
    badgeClass: 'border-rose-500/55 bg-rose-500/20 text-rose-200',
  },
};

function formatLastPing(iso: string, timeFormat: TimeFormat): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString([], {
    hour: timeFormat === '12h' ? 'numeric' : '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: timeFormat === '12h',
  });
}

function TimeFormatToggle({
  timeFormat,
  onChange,
}: {
  timeFormat: TimeFormat;
  onChange?: (nextFormat: TimeFormat) => void;
}) {
  if (!onChange) return null;
  return (
    <div
      role="group"
      aria-label="Time format"
      className="flex items-center rounded-md border border-slate-700/80 bg-slate-900 p-0.5 font-mono text-[10px]"
    >
      {(['12h', '24h'] as const).map((fmt) => (
        <button
          key={fmt}
          type="button"
          onClick={() => onChange(fmt)}
          aria-pressed={timeFormat === fmt}
          className={`rounded px-1.5 py-0.5 font-semibold transition-colors ${
            timeFormat === fmt
              ? 'bg-sky-500 text-slate-950'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          {fmt}
        </button>
      ))}
    </div>
  );
}

export function TelemetryHUD({
  corridor,
  corridorLoading = false,
  landingMode = false,
  activeTransferBanner = null,
  onBackToSearch,
  simClock,
  timeFormat = '12h',
  onTimeFormatChange,
  istDateLabel,
  deadZoneActive,
  feedSource = 'SIMULATION',
  feedProvider = null,
  feedSyncedAtIso = null,
  feedSyncing = false,
  hasLiveApiKey = false,
  liveApiConfigured = false,
  liveTrainStatus = null,
  liveStatusChecking = false,
  onCheckLiveTrainStatus,
  fleetSummary,
  cameraMode,
  dragMode = 'PAN',
  activeTrain,
  activeTelemetry,
  activeLifecycleState,
  activeNextRunLabel = null,
  activeSignalAspect = null,
  nextStation,
  selectedStationCode = null,
  boardingStationCode = null,
  nearbyTrackCorridorLabel = null,
  highlightedTrainNumber = null,
  highlightedCorridorId = null,
  stationBoardOpen = false,
  onResyncIst,
  onSyncLiveFeed,
  onToggleDeadZone,
  onChangeCameraMode,
  onToggleDragMode,
  onToggleStationBoard,
  onClearTrainHighlight,
  hideTelemetryOverlays = false,
  searchBar,
  children,
}: TelemetryHUDProps) {
  const signalMeta = activeTelemetry ? SIGNAL_META[activeTelemetry.signalSource] : SIGNAL_META.GPS;
  const delayMins = activeTelemetry?.delayMins ?? 0;
  const tripProgress =
    activeTrain && activeTelemetry
      ? computeTripKmProgress(activeTrain, activeTelemetry.currentKm, corridor.totalDistanceKm)
      : null;
  const progressPct = tripProgress?.progressPct ?? 0;
  const nextRemainingKm =
    nextStation?.code &&
    !nextStation.currentStationCode &&
    activeTrain &&
    activeTelemetry
      ? computeRemainingStopKm(activeTrain, activeTelemetry.currentKm, nextStation.code)
      : null;

  const activeCorridorNum = getCorridorNumber(corridor.id);
  const highlightChipLabel = highlightedCorridorId
    ? formatCorridorHighlightChipLabel(
        formatCorridorIdWithNumber(highlightedCorridorId),
        highlightedTrainNumber
      )
    : null;

  if (hideTelemetryOverlays) {
    return (
      <div className="pointer-events-none absolute inset-0 z-30 flex flex-col justify-between p-4">
        {searchBar && <div className="flex min-h-0 flex-1 flex-col">{searchBar}</div>}
      </div>
    );
  }

  if (landingMode) {
    return (
      <div className="pointer-events-none absolute inset-0 z-30 flex flex-col p-4">
        <header className="pointer-events-none flex items-center justify-between gap-2">
          <div className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-rail-border bg-rail-panel/90 px-3.5 py-2 shadow-2xl backdrop-blur-md">
            <span className="h-2.5 w-2.5 rounded-full bg-rail-emerald" />
            <span className="text-sm font-semibold tracking-tight text-slate-100">
              BharatRail 3D
            </span>
            <span className="h-4 w-px bg-slate-800" />
            <span
              className="font-mono text-xs font-semibold text-slate-200"
              title={`Real-time 1x IST (UTC+05:30)${istDateLabel ? ` · ${istDateLabel}` : ''}`}
            >
              {simClock} IST
            </span>
            <TimeFormatToggle timeFormat={timeFormat} onChange={onTimeFormatChange} />
            <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300">
              REAL-TIME 1x
            </span>
            {highlightChipLabel && (
              <span className="inline-flex items-center gap-1 rounded-md border border-cyan-400/50 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                <span>{highlightChipLabel}</span>
                {onClearTrainHighlight && (
                  <button
                    type="button"
                    onClick={onClearTrainHighlight}
                    title="Clear highlighted corridor"
                    aria-label="Clear highlighted corridor"
                    className="ml-0.5 rounded px-1 text-cyan-100 hover:bg-cyan-400/25"
                  >
                    ✕
                  </button>
                )}
              </span>
            )}
          </div>
        </header>

        <div className="flex min-h-0 flex-1 items-start justify-center pt-6 sm:pt-10">
          {searchBar}
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex flex-col justify-between p-4">
      {/* Top Bar: Compact Active Corridor Identity, Reset, Camera Modes & Dead Zone */}
      <header className="pointer-events-none flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex max-w-full flex-col gap-1 rounded-xl border border-rail-border bg-rail-panel/90 px-3 py-1.5 shadow-2xl backdrop-blur-md">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {onBackToSearch && (
              <>
                <button
                  type="button"
                  onClick={onBackToSearch}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900/95 px-2 py-1 text-xs font-semibold text-slate-200 transition-colors hover:border-sky-400/70 hover:text-sky-200"
                >
                  ← Search
                </button>
                <span className="h-4 w-px bg-slate-800" />
              </>
            )}
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  deadZoneActive ? 'animate-pulse bg-rail-rose' : 'bg-rail-emerald'
                }`}
              />
              <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-slate-100">
                BharatRail 3D
              </span>
            </div>
            <span className="h-4 w-px bg-slate-800" />
            <span
              title={`${activeCorridorNum !== null ? `#${activeCorridorNum} ` : ''}${corridor.name}`}
              className="max-w-[220px] truncate text-xs font-medium text-slate-100 xl:max-w-[300px]"
            >
              {activeCorridorNum !== null ? `#${activeCorridorNum} ` : ''}
              {corridor.name}
            </span>
            {corridorLoading && (
              <span className="font-mono text-[10px] text-sky-300">Loading…</span>
            )}
            <span className="h-4 w-px bg-slate-800" />
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="whitespace-nowrap font-mono text-xs font-semibold text-slate-200"
                title={`Real-time 1x IST (UTC+05:30)${istDateLabel ? ` · ${istDateLabel}` : ''}`}
              >
                {simClock} IST
              </span>
              <TimeFormatToggle timeFormat={timeFormat} onChange={onTimeFormatChange} />
              {onResyncIst && (
                <button
                  type="button"
                  onClick={onResyncIst}
                  title="Re-sync clock to current India Standard Time (UTC+05:30)"
                  className="whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300 transition-colors hover:border-emerald-400/60 hover:text-emerald-200"
                >
                  Sync IST
                </button>
              )}
              <span
                title={
                  feedSource === 'LIVE CACHE' && feedSyncedAtIso
                    ? `Cached live feed (${feedProvider ?? 'LIVE'}) synced at ${formatLastPing(feedSyncedAtIso, timeFormat)}`
                    : 'Offline timetable & spline telemetry simulation'
                }
                className={`whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                  feedSource === 'LIVE CACHE'
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                    : 'border-sky-500/35 bg-sky-500/10 text-sky-300'
                }`}
              >
                {feedSource === 'LIVE CACHE'
                  ? feedProvider
                    ? `LIVE CACHE · ${feedProvider}`
                    : 'LIVE CACHE'
                  : 'IST SIM'}
              </span>
              {hasLiveApiKey && onSyncLiveFeed && (
                <button
                  type="button"
                  onClick={onSyncLiveFeed}
                  disabled={feedSyncing}
                  title="On-demand corridor live sync (15-min quota-safe cache)"
                  className="whitespace-nowrap rounded-md border border-sky-500/45 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-200 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
                >
                  {feedSyncing ? 'Syncing…' : 'Sync Live'}
                </button>
              )}
              {fleetSummary && (
                <span
                  title={
                    deadZoneActive && fleetSummary.estimatedCount > 0
                      ? `${fleetSummary.estimatedCount} corridor trains estimated (Dead Zone fallback) · ${fleetSummary.haltedCount} halted at terminals`
                      : `${fleetSummary.runningCount} of ${fleetSummary.totalTrains} trains active in current IST window (${fleetSummary.activeTrainNumbers.join(', ') || 'None'}) · ${fleetSummary.haltedCount} parked/scheduled at terminals${
                          fleetSummary.nextDepartureTrainNumber && fleetSummary.nextDepartureTime
                            ? ` · Next departure: ${fleetSummary.nextDepartureTrainNumber} at ${formatClockTime(fleetSummary.nextDepartureTime, timeFormat)} IST`
                            : ''
                        } · Source: ${feedSource}`
                  }
                  className={`whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                    deadZoneActive && fleetSummary.estimatedCount > 0
                      ? 'border-rose-500/45 bg-rose-500/15 text-rose-200'
                      : fleetSummary.runningCount > 0
                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                        : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                  }`}
                >
                  {deadZoneActive && fleetSummary.estimatedCount > 0
                    ? `${fleetSummary.estimatedCount}/${fleetSummary.totalTrains} Est.`
                    : `${fleetSummary.runningCount}/${fleetSummary.totalTrains} Running`}
                </span>
              )}
              {highlightChipLabel && (
                <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-cyan-400/50 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                  <span>{highlightChipLabel}</span>
                  {onClearTrainHighlight && (
                    <button
                      type="button"
                      onClick={onClearTrainHighlight}
                      title="Clear highlighted corridor"
                      aria-label="Clear highlighted corridor"
                      className="ml-0.5 rounded px-1 text-cyan-100 hover:bg-cyan-400/25"
                    >
                      ✕
                    </button>
                  )}
                </span>
              )}
            </div>
          </div>

          {/* Secondary corridor metadata row */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400">
            <span className="font-mono text-rail-accent">{corridor.totalDistanceKm} km</span>
            <span>·</span>
            <span className="font-mono">{corridor.zones.join(' / ')}</span>
            <span>·</span>
            <span className="font-mono text-emerald-300/90">REAL-TIME 1x</span>
            {nearbyTrackCorridorLabel && (
              <>
                <span>·</span>
                <span
                  className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0 font-mono text-[9px] font-semibold text-cyan-200"
                  title="Active 3D track corridor used to visualize this real-world train route"
                >
                  {nearbyTrackCorridorLabel}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Camera Mode Switcher & Dead Zone Control */}
        <div className="pointer-events-none flex flex-wrap items-center gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-xl border border-rail-border bg-rail-panel/90 p-1 shadow-2xl backdrop-blur-md">
            {CAMERA_MODES.map(({ mode, label }) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeCameraMode(mode)}
                className={`whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  cameraMode === mode
                    ? 'bg-sky-500 text-slate-950 shadow'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
            {isMapOrbitMode(cameraMode) && onToggleDragMode && (
              <>
                <span className="h-4 w-px bg-slate-800" />
                <button
                  type="button"
                  onClick={onToggleDragMode}
                  aria-pressed={dragMode === 'LOOK_AROUND'}
                  title={
                    dragMode === 'LOOK_AROUND'
                      ? 'Look Around mode (L): Left-drag rotates · Right-drag pans · 1-finger rotates'
                      : 'Pan mode (L): Left-drag pans · Right-drag rotates · 1-finger pans'
                  }
                  className={`whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    dragMode === 'LOOK_AROUND'
                      ? 'border-cyan-300 bg-cyan-400 text-slate-950 shadow'
                      : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  {dragMode === 'LOOK_AROUND' ? 'Look Around' : 'Pan'}{' '}
                  <span className="ml-0.5 font-mono text-[10px] opacity-70">L</span>
                </button>
              </>
            )}
            {cameraMode === 'STATION' &&
              (selectedStationCode || boardingStationCode) &&
              onToggleStationBoard && (
                <>
                  <span className="h-4 w-px bg-slate-800" />
                  <button
                    type="button"
                    onClick={onToggleStationBoard}
                    aria-pressed={stationBoardOpen}
                    title={
                      boardingStationCode &&
                      selectedStationCode &&
                      boardingStationCode !== selectedStationCode
                        ? `3D station board anchored at ${selectedStationCode} (boarding at ${boardingStationCode})`
                        : `Toggle ${selectedStationCode ?? boardingStationCode} Live Station Board`
                    }
                    className={`whitespace-nowrap rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors ${
                      stationBoardOpen
                        ? 'border-amber-300 bg-amber-400 text-slate-950 shadow'
                        : 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 hover:text-amber-100'
                    }`}
                  >
                    Board · {boardingStationCode ?? selectedStationCode}
                  </button>
                </>
              )}
          </div>

          {/* Dead Zone Control */}
          <div className="pointer-events-auto flex items-center rounded-xl border border-rail-border bg-rail-panel/90 p-1 shadow-2xl backdrop-blur-md">
            <button
              type="button"
              onClick={onToggleDeadZone}
              aria-pressed={deadZoneActive}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                deadZoneActive
                  ? 'border-rose-400 bg-rose-500/25 text-rose-100 shadow-[0_0_12px_rgba(244,63,94,0.35)]'
                  : 'border-slate-700 bg-slate-900/90 text-slate-300 hover:border-amber-500/60 hover:text-amber-200'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  deadZoneActive ? 'animate-ping bg-rose-400' : 'bg-slate-500'
                }`}
              />
              {deadZoneActive ? 'Dead Zone Active' : 'Simulate Dead Zone'}
            </button>
          </div>
        </div>
      </header>

      {/* Expandable Train Search & Selected-Train Inspector Bar */}
      {searchBar && <div className="mt-2">{searchBar}</div>}

      {/* 1-Transfer Active Leg Switcher Banner */}
      {activeTransferBanner && (
        <div className="pointer-events-auto mx-auto mt-2 flex flex-wrap items-center gap-2.5 rounded-xl border border-amber-500/45 bg-amber-950/80 px-3 py-1.5 text-xs shadow-xl backdrop-blur-md">
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-200">
            Leg {activeTransferBanner.activeLeg} of 2 · Transfer via {activeTransferBanner.transferCode}
          </span>
          <span className="text-amber-100/90">{activeTransferBanner.transferName}</span>
          <button
            type="button"
            onClick={activeTransferBanner.onSwitchLeg}
            className="rounded-lg border border-cyan-400/50 bg-cyan-500/20 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/35"
          >
            Jump to Leg {activeTransferBanner.activeLeg === 1 ? '2' : '1'} ({activeTransferBanner.otherCorridorLabel})
          </button>
        </div>
      )}

      {/* Middle Side Panels Slot (TrainSelector & JourneyTimeline) */}
      <div className="flex min-h-0 flex-1 items-start justify-between gap-4 py-3">{children}</div>

      {/* Bottom Telemetry Readout for Selected Train */}
      {activeTrain && activeTelemetry && (
        <section className="pointer-events-auto mx-auto flex w-full max-w-4xl flex-col gap-2.5 rounded-xl border border-rail-border bg-rail-panel/90 px-4 py-3 shadow-2xl backdrop-blur-md">
          {deadZoneActive && (
            <div className="flex items-center justify-between rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-1.5 text-[11px] text-rose-200">
              <span>
                Signal Dead Zone simulated: live GPS/Cell pings dropped — interpolating position from
                timetable.
              </span>
              <span className="font-mono text-[10px] text-rose-300">FALLBACK ACTIVE</span>
            </div>
          )}

          {liveTrainStatus?.notFoundInLiveFeed && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-400/45 bg-rose-950/40 px-3 py-1.5 text-[11px] text-rose-200">
              <span>
                {liveTrainStatus.message ??
                  'Not found in live Indian Railways feed — this train may be renumbered or retired (e.g., 17230 → 20630).'}
              </span>
              <span className="shrink-0 font-mono text-[10px] font-semibold text-rose-300">
                OFFLINE TIMETABLE
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4">
            {/* Train Identity */}
            <div className="flex items-center gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold text-sky-300">
                    {activeTrain.trainNumber}
                  </span>
                  <span className="text-sm font-semibold text-slate-100">{activeTrain.name}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    {activeTrain.category}
                  </span>
                </div>
                <div
                  className="mt-0.5 text-[11px] text-slate-400"
                  title={
                    tripProgress
                      ? `Trip Km ${tripProgress.tripElapsedKm.toFixed(1)} / ${tripProgress.tripTotalKm} km · Corridor Chainage: Km ${tripProgress.rawChainageKm.toFixed(1)} / ${corridor.totalDistanceKm} km`
                      : undefined
                  }
                >
                  {activeTrain.direction} Line · Km{' '}
                  {(tripProgress?.tripElapsedKm ?? activeTelemetry.currentKm).toFixed(1)} /{' '}
                  {tripProgress?.tripTotalKm ?? corridor.totalDistanceKm} km
                </div>
              </div>
            </div>

            {/* Key Telemetry Metrics */}
            <div className="flex flex-wrap items-center gap-3">
              {/* Speed readout intentionally hidden until upcoming "Are you inside?" toggle */}
              {SHOW_ONBOARD_SPEED && (
                <div className="flex items-baseline gap-1 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5">
                  <span className="font-mono text-xl font-bold tabular-nums text-slate-50">
                    {Math.round(activeTelemetry.speedKmph)}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">km/h</span>
                </div>
              )}

              {/* Delay / Calendar Status Badge */}
              {(() => {
                if (liveTrainStatus?.notFoundInLiveFeed) {
                  return (
                    <span
                      title={
                        liveTrainStatus.message ??
                        'Not found in live Indian Railways feed — this train may be renumbered or retired (e.g., 17230 → 20630).'
                      }
                      className="rounded-lg border border-rose-400/50 bg-rose-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-rose-200"
                    >
                      Legacy / Not in Live Feed
                    </span>
                  );
                }
                if (activeLifecycleState === 'NOT_RUNNING_TODAY') {
                  return (
                    <span
                      title={
                        activeNextRunLabel
                          ? `This train does not operate today. Next scheduled departure: ${activeNextRunLabel}.`
                          : 'This train does not operate today.'
                      }
                      className="rounded-lg border border-indigo-400/45 bg-indigo-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-indigo-200"
                    >
                      {activeNextRunLabel
                        ? `Not running today · Next ${activeNextRunLabel}`
                        : 'Not running today'}
                    </span>
                  );
                }
                const isPreDepartureUnstarted =
                  activeLifecycleState === 'PRE_DEPARTURE' &&
                  (liveTrainStatus?.source !== 'live' || Boolean(liveTrainStatus.notStarted));
                if (isPreDepartureUnstarted) {
                  const originCode = activeTrain.stops[0]?.stationCode ?? '';
                  const firstDep =
                    activeTrain.stops[0]?.dep ?? activeTrain.stops[0]?.arr ?? null;
                  const depFormatted = firstDep ? formatClockTime(firstDep, timeFormat) : null;
                  return (
                    <span
                      title={
                        originCode && depFormatted
                          ? `Scheduled to depart ${originCode} at ${depFormatted}`
                          : 'This run has not started yet'
                      }
                      className="rounded-lg border border-amber-400/45 bg-amber-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-amber-200"
                    >
                      {originCode && depFormatted
                        ? `Yet to start · Departs ${originCode} at ${depFormatted}`
                        : 'Yet to start'}
                    </span>
                  );
                }
                const isScheduleFallback =
                  delayMins === 0 &&
                  liveTrainStatus?.source !== 'live' &&
                  feedSource !== 'LIVE CACHE' &&
                  activeTelemetry.signalSource === 'SCHEDULE_INTERPOLATED';
                return (
                  <span
                    title={
                      isScheduleFallback
                        ? 'Live delay/position feed not connected; using static timetable schedule'
                        : undefined
                    }
                    className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold ${
                      delayMins > 0
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                        : isScheduleFallback
                          ? 'border-slate-700 bg-slate-900/90 text-slate-300'
                          : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {delayMins > 0
                      ? `Delayed by ${delayMins} min`
                      : isScheduleFallback
                        ? 'Schedule Est (no live delay)'
                        : 'On Time'}
                  </span>
                );
              })()}

              {liveApiConfigured && onCheckLiveTrainStatus && (
                <button
                  type="button"
                  onClick={onCheckLiveTrainStatus}
                  disabled={liveStatusChecking}
                  title={
                    liveTrainStatus?.source === 'live'
                      ? liveTrainStatus.statusText ??
                        `Live status synced${liveTrainStatus.currentStationCode ? ` near ${liveTrainStatus.currentStationCode}` : ''}`
                      : 'Fetch optional live train status & delay'
                  }
                  className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold transition-colors disabled:opacity-50 ${
                    liveTrainStatus?.source === 'live'
                      ? liveTrainStatus.delayMinutes > 0
                        ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                        : 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                      : 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                  }`}
                >
                  {liveStatusChecking
                    ? 'Refreshing…'
                    : liveTrainStatus?.source === 'live'
                      ? liveTrainStatus.delayMinutes > 0
                        ? `Live · Delayed by ${liveTrainStatus.delayMinutes} min · Refresh`
                        : 'Live On Time · Refresh'
                      : 'Refresh Live'}
                </button>
              )}

              {/* Running / Halted / Estimated Status */}
              <span
                className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold ${
                  STATUS_BADGE[activeTelemetry.status]
                }`}
              >
                {activeTelemetry.status}
              </span>

              {/* Signal Source Indicator */}
              <div
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                  liveTrainStatus?.notFoundInLiveFeed &&
                  activeTelemetry.signalSource === 'SCHEDULE_INTERPOLATED'
                    ? 'border-rose-400/40 bg-rose-950/40 text-rose-200'
                    : signalMeta.badgeClass
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    liveTrainStatus?.notFoundInLiveFeed &&
                    activeTelemetry.signalSource === 'SCHEDULE_INTERPOLATED'
                      ? 'bg-rose-400'
                      : signalMeta.dotClass
                  }`}
                />
                <span>
                  {liveTrainStatus?.notFoundInLiveFeed &&
                  activeTelemetry.signalSource === 'SCHEDULE_INTERPOLATED'
                    ? 'Offline Timetable'
                    : signalMeta.label}
                </span>
              </div>

              {/* Governing ABS 4-Aspect Signal Indicator */}
              {activeSignalAspect && (
                <span
                  className={`rounded-lg border px-2 py-1 font-mono text-[10px] font-semibold ${
                    ASPECT_BADGE[activeSignalAspect].badgeClass
                  }`}
                >
                  {ASPECT_BADGE[activeSignalAspect].label}
                </span>
              )}

              {/* Next / Current Station, Platform & ETA */}
              <div
                className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1 text-right"
                title={
                  nextStation?.code
                    ? `${nextStation.code}${
                        nextRemainingKm !== null ? ` · ${nextRemainingKm.toFixed(1)} km ahead` : ''
                      }${
                        nextStation.etaMins !== null
                          ? ` · Est in ${Math.round(nextStation.etaMins)}m`
                          : ''
                      }`
                    : undefined
                }
              >
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  {activeLifecycleState === 'NOT_RUNNING_TODAY'
                    ? 'Next Run'
                    : activeLifecycleState === 'PRE_DEPARTURE' &&
                        (liveTrainStatus?.source !== 'live' || Boolean(liveTrainStatus.notStarted))
                      ? 'Scheduled Departure'
                      : nextStation?.currentStationCode
                        ? 'At Platform'
                        : 'Next Station'}
                </div>
                <div className="flex items-center justify-end gap-1.5 whitespace-nowrap font-mono text-xs font-semibold text-slate-100">
                  {activeLifecycleState === 'NOT_RUNNING_TODAY' ? (
                    <>
                      <span>{nextStation?.currentStationCode ?? activeTrain.stops[0]?.stationCode ?? '---'}</span>
                      <span className="text-indigo-300">
                        · {activeNextRunLabel ?? 'Not running today'}
                      </span>
                    </>
                  ) : activeLifecycleState === 'PRE_DEPARTURE' &&
                    (liveTrainStatus?.source !== 'live' || Boolean(liveTrainStatus.notStarted)) ? (
                    <>
                      <span>{activeTrain.stops[0]?.stationCode ?? '---'}</span>
                      <span className="text-amber-300">
                        ·{' '}
                        {activeTrain.stops[0]?.dep || activeTrain.stops[0]?.arr
                          ? `Departs ${formatClockTime(
                              (activeTrain.stops[0]?.dep ?? activeTrain.stops[0]?.arr)!,
                              timeFormat
                            )}`
                          : 'Yet to start'}
                      </span>
                    </>
                  ) : nextStation?.currentStationCode ? (
                    <>
                      <span>{nextStation.currentStationCode}</span>
                      {nextStation.currentPlatform !== null && (
                        <span className="rounded bg-sky-500/20 px-1 py-0.5 text-[10px] text-sky-300">
                          PF {nextStation.currentPlatform}
                        </span>
                      )}
                    </>
                  ) : nextStation?.code ? (
                    <>
                      <span>{nextStation.code}</span>
                      {nextStation.platform !== null && (
                        <span className="rounded bg-sky-500/20 px-1 py-0.5 text-[10px] text-sky-300">
                          PF {nextStation.platform}
                        </span>
                      )}
                      {nextRemainingKm !== null && (
                        <span className="text-slate-300">· {nextRemainingKm.toFixed(1)} km</span>
                      )}
                      <span className="text-sky-300">
                        · {nextStation.etaMins !== null ? `in ${Math.round(nextStation.etaMins)}m` : '--'}
                      </span>
                    </>
                  ) : (
                    <span>Terminus</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Corridor Position Bar & Last Ping Timestamp */}
          <div className="flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full rounded-full transition-all duration-150 ${
                  deadZoneActive ? 'bg-rose-400' : 'bg-sky-400'
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span className="shrink-0 font-mono text-[10px] text-slate-400">
              Last ping:{' '}
              {formatLastPing(
                resolveActiveTelemetryLastUpdated({
                  signalSource: activeTelemetry.signalSource,
                  deadZoneActive,
                  liveFetchedAtIso:
                    liveTrainStatus?.source === 'live' ? liveTrainStatus.fetchedAtIso : null,
                  fleetLastUpdatedIso: activeTelemetry.lastUpdated,
                  fallbackAnchorIso: activeTelemetry.lastUpdated,
                }),
                timeFormat
              )}
            </span>
          </div>
        </section>
      )}
    </div>
  );
}
