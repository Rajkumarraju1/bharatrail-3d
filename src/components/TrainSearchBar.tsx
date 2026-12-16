import { type FormEvent, type ReactNode, useMemo, useState } from 'react';
import type { NextStationInfo } from '../engine/telemetrySim';
import {
  RUN_DAY_OPTIONS,
  type RunDayOffset,
  getRunDayLabel,
  resolveTrainRunMetadata,
  searchTrainsBetweenStations,
  searchTrainsByQuery,
} from '../engine/trainSearch';
import type { Station, Train, TrainTelemetry } from '../types/railway';

export interface TrainSearchBarProps {
  stations: Station[];
  trains: Train[];
  activeTrain: Train | null;
  activeTelemetry: TrainTelemetry | undefined;
  activeNextStation: NextStationInfo | undefined;
  selectedRunDay: RunDayOffset;
  elapsedSimMins: number;
  corridorClockMins?: number;
  coachExplorerOpen: boolean;
  coachInspector?: ReactNode;
  onSelectTrainRun: (trainNumber: string, dayOffset: RunDayOffset) => void;
  onToggleCoachExplorer: () => void;
  onSearchExpandChange?: (open: boolean) => void;
}

type SearchModeTab = 'ROUTE' | 'TRAIN';

export function TrainSearchBar({
  stations,
  trains,
  activeTrain,
  activeTelemetry,
  activeNextStation,
  selectedRunDay,
  elapsedSimMins,
  corridorClockMins,
  coachExplorerOpen,
  coachInspector,
  onSelectTrainRun,
  onToggleCoachExplorer,
  onSearchExpandChange,
}: TrainSearchBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [modeTab, setModeTab] = useState<SearchModeTab>('ROUTE');

  // Mode A: Station-to-Station state
  const [fromCode, setFromCode] = useState<string>(() => stations[0]?.code ?? 'SBC');
  const [toCode, setToCode] = useState<string>(
    () => stations[stations.length - 1]?.code ?? 'MAS'
  );

  // Mode B: Direct Train # / Name + Run-Day state
  const [trainQuery, setTrainQuery] = useState('');
  const [draftDayOffset, setDraftDayOffset] = useState<RunDayOffset>(selectedRunDay);

  const routeMatches = useMemo(
    () => searchTrainsBetweenStations(trains, fromCode, toCode),
    [fromCode, toCode, trains]
  );

  const directMatches = useMemo(
    () => searchTrainsByQuery(trains, trainQuery),
    [trainQuery, trains]
  );

  const effectiveCorridorClockMins = corridorClockMins ?? 9 * 60 + elapsedSimMins;

  const activeRunMeta = useMemo(() => {
    if (!activeTrain) return null;
    return resolveTrainRunMetadata(activeTrain, selectedRunDay, effectiveCorridorClockMins);
  }, [activeTrain, effectiveCorridorClockMins, selectedRunDay]);

  const handleSwapStations = () => {
    setFromCode(toCode);
    setToCode(fromCode);
  };

  const handleOpenSearch = () => {
    setDraftDayOffset(selectedRunDay);
    setExpanded((prev) => {
      const next = !prev;
      onSearchExpandChange?.(next);
      return next;
    });
  };

  const handlePickRouteTrain = (trainNumber: string) => {
    onSelectTrainRun(trainNumber, 0);
    setExpanded(false);
    onSearchExpandChange?.(false);
  };

  const handleDirectFindSubmit = (e: FormEvent) => {
    e.preventDefault();
    const match = directMatches[0] ?? activeTrain ?? trains[0];
    if (!match) return;
    onSelectTrainRun(match.trainNumber, draftDayOffset);
    setExpanded(false);
    onSearchExpandChange?.(false);
  };

  const handlePickDirectTrain = (trainNumber: string) => {
    onSelectTrainRun(trainNumber, draftDayOffset);
    setExpanded(false);
    onSearchExpandChange?.(false);
  };

  const statusColor =
    activeTelemetry?.status === 'RUNNING'
      ? 'bg-emerald-400'
      : activeTelemetry?.status === 'SIGNAL_ESTIMATED'
        ? 'bg-rose-400'
        : 'bg-amber-400';

  const stationSummary = activeNextStation?.currentStationCode
    ? `At ${activeNextStation.currentStationCode}${
        activeNextStation.currentPlatform !== null ? ` PF ${activeNextStation.currentPlatform}` : ''
      }`
    : activeNextStation?.code
      ? `→ ${activeNextStation.code}${
          activeNextStation.platform !== null ? ` PF ${activeNextStation.platform}` : ''
        }`
      : activeRunMeta?.destinationCode
        ? `At ${activeRunMeta.destinationCode}`
        : '--';

  return (
    <div className="pointer-events-none flex flex-col items-center">
      {/* Compact Search Button + Selected-Train Inspector Bar */}
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-rail-border bg-rail-panel/92 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
        <button
          type="button"
          onClick={handleOpenSearch}
          aria-expanded={expanded}
          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
            expanded
              ? 'border-sky-400 bg-sky-500/20 text-sky-200'
              : 'border-slate-700 bg-slate-900/90 text-slate-200 hover:border-sky-500/70 hover:text-sky-200'
          }`}
        >
          <svg
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            className="h-3.5 w-3.5"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.5" />
            <path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" />
          </svg>
          <span>Search</span>
        </button>

        {activeTrain && (
          <>
            <span className="h-4 w-px bg-slate-800" />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={`h-2 w-2 rounded-full ${statusColor}`} />
              <span className="font-mono font-bold text-sky-300">{activeTrain.trainNumber}</span>
              <span className="max-w-[170px] truncate font-medium text-slate-100">
                {activeTrain.name}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                {getRunDayLabel(selectedRunDay)}
              </span>
              <span className="text-[11px] text-slate-300">{stationSummary}</span>
              <span className="rounded bg-slate-950/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                {Math.round(activeTelemetry?.speedKmph ?? 0)} km/h
              </span>
            </div>

            <span className="h-4 w-px bg-slate-800" />

            <button
              type="button"
              onClick={() => {
                if (expanded) {
                  setExpanded(false);
                  onSearchExpandChange?.(false);
                }
                onToggleCoachExplorer();
              }}
              aria-pressed={coachExplorerOpen}
              title="Inspect train consist, coaches & seats"
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                coachExplorerOpen
                  ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                  : 'border-sky-500/50 bg-sky-500/15 text-sky-200 hover:border-sky-400 hover:bg-sky-500/25'
              }`}
            >
              Coach
            </button>
          </>
        )}
      </div>

      {/* Consist & Seat Inspector Panel */}
      {coachExplorerOpen && !expanded && coachInspector}

      {/* Expandable Train Search Panel */}
      {expanded && (
        <div className="pointer-events-auto mt-2 w-[min(92vw,34rem)] rounded-xl border border-rail-border bg-slate-950/95 p-3.5 shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
            <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setModeTab('ROUTE')}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  modeTab === 'ROUTE'
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Station to Station
              </button>
              <button
                type="button"
                onClick={() => setModeTab('TRAIN')}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  modeTab === 'TRAIN'
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Train # / Name
              </button>
            </div>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              Close
            </button>
          </div>

          {modeTab === 'ROUTE' ? (
            <div className="mt-3 flex flex-col gap-3">
              {/* From / Swap / To Station Selectors */}
              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
                <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  From Station
                  <select
                    value={fromCode}
                    onChange={(e) => setFromCode(e.target.value)}
                    aria-label="From Station"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-100 outline-none focus:border-sky-400"
                  >
                    {stations.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  onClick={handleSwapStations}
                  title="Swap From & To stations"
                  aria-label="Swap stations"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-sky-300 hover:border-sky-400 hover:bg-slate-800"
                >
                  ⇄
                </button>

                <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  To Station
                  <select
                    value={toCode}
                    onChange={(e) => setToCode(e.target.value)}
                    aria-label="To Station"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-100 outline-none focus:border-sky-400"
                  >
                    {stations.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Matching trains list */}
              <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto pr-0.5">
                {fromCode === toCode ? (
                  <div className="rounded-lg border border-dashed border-slate-800 py-5 text-center text-xs text-slate-400">
                    Choose two distinct stations to list corridor trains.
                  </div>
                ) : routeMatches.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-800 py-5 text-center text-xs text-slate-400">
                    No corridor trains stop directly at both {fromCode} and {toCode}.
                  </div>
                ) : (
                  routeMatches.map((m) => (
                    <button
                      key={m.trainNumber}
                      type="button"
                      onClick={() => handlePickRouteTrain(m.trainNumber)}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/75 px-3 py-2 text-left transition-colors hover:border-sky-400/70 hover:bg-slate-900"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-sky-300">
                            {m.trainNumber}
                          </span>
                          <span className="truncate text-xs font-semibold text-slate-100">
                            {m.name}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-slate-300">
                            {m.category}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-400">
                          {m.fromCode}
                          {m.fromPlatform !== undefined ? ` (PF ${m.fromPlatform})` : ''} →{' '}
                          {m.toCode}
                          {m.toPlatform !== undefined ? ` (PF ${m.toPlatform})` : ''} ·{' '}
                          {m.haltsInBetween} {m.haltsInBetween === 1 ? 'halt' : 'halts'}
                        </div>
                      </div>

                      <div className="shrink-0 text-right">
                        <div className="font-mono text-xs font-semibold text-slate-100">
                          {m.departureTime} → {m.arrivalTime}
                          {m.dayShift > 0 && (
                            <span className="ml-1 text-[10px] text-amber-300">
                              +{m.dayShift}d
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-emerald-300">
                          {m.durationFormatted}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <form onSubmit={handleDirectFindSubmit} className="mt-3 flex flex-col gap-3">
              {/* Train Number / Name Input + Find Action */}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={trainQuery}
                  onChange={(e) => setTrainQuery(e.target.value)}
                  placeholder="Enter train # or name (e.g. 20608, 12658, Shatabdi)..."
                  aria-label="Train Number or Name"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-400"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400"
                >
                  Find
                </button>
              </div>

              {/* Run-Day Selector: Yesterday / Today / Tomorrow */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Run Start Day
                </span>
                <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5">
                  {RUN_DAY_OPTIONS.map(({ dayOffset, label }) => (
                    <button
                      key={dayOffset}
                      type="button"
                      onClick={() => setDraftDayOffset(dayOffset)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                        draftDayOffset === dayOffset
                          ? 'bg-amber-400 text-slate-950'
                          : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Matching direct train runs */}
              <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pr-0.5">
                {directMatches.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-800 py-5 text-center text-xs text-slate-400">
                    No train matching &ldquo;{trainQuery}&rdquo;.
                  </div>
                ) : (
                  directMatches.map((train) => {
                    const meta = resolveTrainRunMetadata(
                      train,
                      draftDayOffset,
                      effectiveCorridorClockMins
                    );
                    const badgeClass =
                      meta.runStatus === 'LIVE'
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : meta.runStatus === 'COMPLETED'
                          ? 'border-slate-600 bg-slate-800 text-slate-300'
                          : 'border-amber-500/40 bg-amber-500/15 text-amber-300';

                    return (
                      <button
                        key={train.trainNumber}
                        type="button"
                        onClick={() => handlePickDirectTrain(train.trainNumber)}
                        className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/75 px-3 py-2 text-left transition-colors hover:border-sky-400/70 hover:bg-slate-900"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-sky-300">
                              {train.trainNumber}
                            </span>
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {train.name}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[10px] text-slate-400">
                            {meta.originCode} {meta.scheduledDep} → {meta.destinationCode}{' '}
                            {meta.scheduledArr}
                            {meta.spansMidnight ? ' (+1d overnight)' : ''}
                          </div>
                        </div>

                        <span
                          className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${badgeClass}`}
                        >
                          {meta.runDayLabel} · {meta.runStatus}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
