import type { ReactNode } from 'react';
import type { SignalAspect } from '../engine/signaling';
import { type NextStationInfo, SIM_SPEED_OPTIONS, type SimSpeed } from '../engine/telemetrySim';
import type { CameraMode } from '../scene/CameraRig';
import type { CorridorFeedSource } from '../services/liveRailFeed';
import type {
  Corridor,
  SignalSource,
  TelemetryStatus,
  Train,
  TrainTelemetry,
} from '../types/railway';

export interface TelemetryHUDProps {
  corridor: Corridor;
  simClock: string;
  istSynced?: boolean;
  istDateLabel?: string;
  simSpeed: SimSpeed;
  deadZoneActive: boolean;
  feedSource?: CorridorFeedSource;
  feedSyncedAtIso?: string | null;
  feedSyncing?: boolean;
  hasLiveApiKey?: boolean;
  cameraMode: CameraMode;
  activeTrain: Train | null;
  activeTelemetry: TrainTelemetry | undefined;
  activeSignalAspect?: SignalAspect | null;
  nextStation: NextStationInfo | undefined;
  selectedStationCode?: string | null;
  stationBoardOpen?: boolean;
  onChangeSimSpeed: (speed: SimSpeed) => void;
  onToggleRealIst?: () => void;
  onSyncLiveFeed?: () => void;
  onToggleDeadZone: () => void;
  onChangeCameraMode: (mode: CameraMode) => void;
  onToggleStationBoard?: () => void;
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

function formatLastPing(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function TelemetryHUD({
  corridor,
  simClock,
  istSynced = false,
  istDateLabel,
  simSpeed,
  deadZoneActive,
  feedSource = 'SIMULATION',
  feedSyncedAtIso = null,
  feedSyncing = false,
  hasLiveApiKey = false,
  cameraMode,
  activeTrain,
  activeTelemetry,
  activeSignalAspect = null,
  nextStation,
  selectedStationCode = null,
  stationBoardOpen = false,
  onChangeSimSpeed,
  onToggleRealIst,
  onSyncLiveFeed,
  onToggleDeadZone,
  onChangeCameraMode,
  onToggleStationBoard,
  hideTelemetryOverlays = false,
  searchBar,
  children,
}: TelemetryHUDProps) {
  const signalMeta = activeTelemetry ? SIGNAL_META[activeTelemetry.signalSource] : SIGNAL_META.GPS;
  const delayMins = activeTelemetry?.delayMins ?? 0;
  const progressPct = activeTelemetry
    ? Math.min(100, Math.max(0, (activeTelemetry.currentKm / corridor.totalDistanceKm) * 100))
    : 0;

  if (hideTelemetryOverlays) {
    return (
      <div className="pointer-events-none absolute inset-0 z-30 flex flex-col justify-between p-4">
        {searchBar && <div className="flex min-h-0 flex-1 flex-col">{searchBar}</div>}
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex flex-col justify-between p-4">
      {/* Top Bar: Corridor Identity, Camera Modes, Sim Speed & Dead Zone Toggle */}
      <header className="pointer-events-none flex flex-wrap items-center justify-between gap-2.5">
        <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-rail-border bg-rail-panel/90 px-3.5 py-2 shadow-2xl backdrop-blur-md">
          <div className="flex items-center gap-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                deadZoneActive ? 'animate-pulse bg-rail-rose' : 'bg-rail-emerald'
              }`}
            />
            <span className="text-sm font-semibold tracking-tight text-slate-100">
              BharatRail 3D
            </span>
          </div>
          <span className="h-4 w-px bg-slate-800" />
          <div className="flex items-center gap-1.5 text-xs">
            <span className="font-medium text-slate-200">{corridor.name}</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-rail-accent">
              {corridor.totalDistanceKm} km
            </span>
            <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              {corridor.zones.join(' / ')}
            </span>
          </div>
          <span className="h-4 w-px bg-slate-800" />
          <div className="flex items-center gap-1.5">
            <span
              className="font-mono text-xs font-semibold text-slate-200"
              title={
                istSynced
                  ? `Real IST (UTC+05:30)${istDateLabel ? ` · ${istDateLabel}` : ''}`
                  : 'Custom corridor simulation clock'
              }
            >
              {simClock}
              {istSynced ? ' IST' : ''}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                istSynced
                  ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border border-slate-700 bg-slate-800/80 text-slate-400'
              }`}
            >
              {istSynced ? 'REAL IST' : simSpeed === 0 ? 'PAUSED' : `CUSTOM ${simSpeed}x`}
            </span>
            {onToggleRealIst && (
              <button
                type="button"
                onClick={onToggleRealIst}
                aria-pressed={istSynced}
                title="Sync clock to real India Standard Time (UTC+05:30) at 1x"
                className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                  istSynced
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-400/60 hover:text-emerald-200'
                }`}
              >
                Real IST
              </button>
            )}
            <span
              title={
                feedSource === 'LIVE CACHE' && feedSyncedAtIso
                  ? `Cached live feed synced at ${formatLastPing(feedSyncedAtIso)}`
                  : 'Offline timetable & spline telemetry simulation'
              }
              className={`rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                feedSource === 'LIVE CACHE'
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                  : 'border-sky-500/35 bg-sky-500/10 text-sky-300'
              }`}
            >
              {feedSource === 'LIVE CACHE' ? 'LIVE CACHE' : 'IST SIM'}
            </span>
            {hasLiveApiKey && onSyncLiveFeed && (
              <button
                type="button"
                onClick={onSyncLiveFeed}
                disabled={feedSyncing}
                title="On-demand corridor live sync (15-min quota-safe cache)"
                className="rounded-md border border-sky-500/45 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-200 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
              >
                {feedSyncing ? 'Syncing…' : 'Sync Live'}
              </button>
            )}
          </div>
        </div>

        {/* Camera Mode Switcher */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-xl border border-rail-border bg-rail-panel/90 p-1 shadow-2xl backdrop-blur-md">
          {CAMERA_MODES.map(({ mode, label }) => (
            <button
              key={mode}
              type="button"
              onClick={() => onChangeCameraMode(mode)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                cameraMode === mode
                  ? 'bg-sky-500 text-slate-950 shadow'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
          {cameraMode === 'STATION' && selectedStationCode && onToggleStationBoard && (
            <>
              <span className="h-4 w-px bg-slate-800" />
              <button
                type="button"
                onClick={onToggleStationBoard}
                aria-pressed={stationBoardOpen}
                title={`Toggle ${selectedStationCode} Live Station Board`}
                className={`rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors ${
                  stationBoardOpen
                    ? 'border-amber-300 bg-amber-400 text-slate-950 shadow'
                    : 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 hover:text-amber-100'
                }`}
              >
                Board · {selectedStationCode}
              </button>
            </>
          )}
        </div>

        {/* Sim Speed & Dead Zone Controls */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-rail-border bg-rail-panel/90 p-1.5 shadow-2xl backdrop-blur-md">
          <div className="flex items-center gap-1">
            {SIM_SPEED_OPTIONS.map(({ speed, label }) => (
              <button
                key={speed}
                type="button"
                onClick={() => onChangeSimSpeed(speed)}
                className={`rounded-lg px-2 py-1 font-mono text-[11px] font-semibold transition-colors ${
                  simSpeed === speed
                    ? speed === 0
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-emerald-500 text-slate-950'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="h-4 w-px bg-slate-800" />

          <button
            type="button"
            onClick={onToggleDeadZone}
            aria-pressed={deadZoneActive}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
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
      </header>

      {/* Expandable Train Search & Selected-Train Inspector Bar */}
      {searchBar && <div className="mt-2">{searchBar}</div>}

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
                <div className="mt-0.5 text-[11px] text-slate-400">
                  {activeTrain.direction} Line · Km {activeTelemetry.currentKm.toFixed(1)} /{' '}
                  {corridor.totalDistanceKm} km
                </div>
              </div>
            </div>

            {/* Key Telemetry Metrics */}
            <div className="flex flex-wrap items-center gap-3">
              {/* Speed */}
              <div className="flex items-baseline gap-1 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5">
                <span className="font-mono text-xl font-bold tabular-nums text-slate-50">
                  {Math.round(activeTelemetry.speedKmph)}
                </span>
                <span className="font-mono text-[11px] text-slate-400">km/h</span>
              </div>

              {/* Delay Badge */}
              <span
                className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold ${
                  delayMins > 0
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                    : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {delayMins > 0 ? `+${delayMins} min` : 'On Time'}
              </span>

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
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${signalMeta.badgeClass}`}
              >
                <span className={`h-2 w-2 rounded-full ${signalMeta.dotClass}`} />
                <span>{signalMeta.label}</span>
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
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1 text-right">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  {nextStation?.currentStationCode ? 'At Platform' : 'Next Station'}
                </div>
                <div className="flex items-center justify-end gap-1.5 font-mono text-xs font-semibold text-slate-100">
                  {nextStation?.currentStationCode ? (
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
                      <span className="text-slate-400">
                        · {nextStation.etaMins !== null ? `${Math.round(nextStation.etaMins)}m` : '--'}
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
              Last ping: {formatLastPing(activeTelemetry.lastUpdated)}
            </span>
          </div>
        </section>
      )}
    </div>
  );
}
