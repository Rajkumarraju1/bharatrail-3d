import { useMemo, useState } from 'react';
import {
  formatCorridorIdWithNumber,
  parseCorridorNumberQuery,
  searchAllCorridorTrains,
  searchCorridors,
} from '../data/corridors';
import { applyTrainModelTimetableOverride } from '../data/timetableOverrides';
import type { TrainRunLifecycleState } from '../engine/tripMetrics';
import type {
  TelemetryStatus,
  Train,
  TrainCategory,
  TrainDirection,
  TrainTelemetry,
} from '../types/railway';

export interface TrainSelectorProps {
  corridorId?: string;
  trains: Train[];
  telemetryByTrain: Record<string, TrainTelemetry>;
  lifecycleByTrain?: Readonly<
    Record<string, { state: TrainRunLifecycleState; nextRunLabel: string | null }>
  >;
  selectedTrainNumber: string | null;
  highlightedTrainNumber?: string | null;
  onSelectTrain: (trainNumber: string) => void;
  onSelectCrossCorridorTrain?: (trainNumber: string, corridorId: string) => void;
  onSelectCorridor?: (corridorId: string) => void;
  onClearHighlight?: () => void;
}

const DIRECTION_FILTERS: { value: 'ALL' | TrainDirection; label: string }[] = [
  { value: 'ALL', label: 'All Dir' },
  { value: 'DOWN', label: 'DOWN' },
  { value: 'UP', label: 'UP' },
];

const CATEGORY_FILTERS: { value: 'ALL' | TrainCategory; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'Vande Bharat', label: 'Vande Bharat' },
  { value: 'Shatabdi', label: 'Shatabdi' },
  { value: 'Mail/Express', label: 'Mail/Exp' },
  { value: 'Intercity', label: 'Intercity' },
];

const STATUS_DOT_CLASS: Record<TelemetryStatus, string> = {
  RUNNING: 'bg-rail-emerald shadow-[0_0_8px_rgba(16,185,129,0.8)]',
  HALTED: 'bg-rail-amber shadow-[0_0_8px_rgba(245,158,11,0.75)]',
  SIGNAL_ESTIMATED: 'bg-rail-rose shadow-[0_0_8px_rgba(244,63,94,0.8)]',
};

export function TrainSelector({
  corridorId,
  trains,
  telemetryByTrain,
  lifecycleByTrain,
  selectedTrainNumber,
  highlightedTrainNumber = null,
  onSelectTrain,
  onSelectCrossCorridorTrain,
  onSelectCorridor,
  onClearHighlight,
}: TrainSelectorProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | TrainDirection>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TrainCategory>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'HALTED'>('ALL');
  const [collapsed, setCollapsed] = useState(false);

  const fleetCounts = useMemo(() => {
    let running = 0;
    let halted = 0;
    for (const train of trains) {
      const status = telemetryByTrain[train.trainNumber]?.status ?? 'HALTED';
      if (status === 'HALTED') {
        halted += 1;
      } else {
        running += 1;
      }
    }
    return { running, halted };
  }, [telemetryByTrain, trains]);

  const filteredTrains = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return trains.filter((train) => {
      if (directionFilter !== 'ALL' && train.direction !== directionFilter) return false;
      if (categoryFilter !== 'ALL' && train.category !== categoryFilter) return false;
      const status = telemetryByTrain[train.trainNumber]?.status ?? 'HALTED';
      if (statusFilter === 'ACTIVE' && status === 'HALTED') return false;
      if (statusFilter === 'HALTED' && status !== 'HALTED') return false;
      if (!q) return true;
      return (
        train.trainNumber.toLowerCase().includes(q) ||
        train.name.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, directionFilter, searchQuery, statusFilter, telemetryByTrain, trains]);

  const crossCorridorMatches = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    return searchAllCorridorTrains(q, corridorId).filter((m) => m.corridorId !== corridorId);
  }, [corridorId, searchQuery]);

  const matchingCorridors = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    return searchCorridors(q).slice(0, 6);
  }, [searchQuery]);

  return (
    <aside className="pointer-events-auto flex max-h-full w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-rail-border bg-rail-panel/90 shadow-2xl backdrop-blur-md xl:w-[300px]">
      <div className="flex shrink-0 items-center justify-between border-b border-rail-border px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Corridor Fleet
          </span>
          <span
            title={`${fleetCounts.running} active in current IST window · ${fleetCounts.halted} halted at terminals · ${trains.length} corridor trains total`}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
              fleetCounts.running > 0
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-amber-500/20 text-amber-300'
            }`}
          >
            {fleetCounts.running}/{trains.length} Running
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          {collapsed ? 'Expand' : 'Hide'}
        </button>
      </div>

      {!collapsed && (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
          {/* Search input */}
          <div className="relative flex items-center gap-1.5">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                const nextVal = e.target.value;
                setSearchQuery(nextVal);
                if (!nextVal.trim() && highlightedTrainNumber) {
                  onClearHighlight?.();
                }
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                if (filteredTrains[0]) {
                  onSelectTrain(filteredTrains[0].trainNumber);
                } else if (
                  parseCorridorNumberQuery(searchQuery) !== null &&
                  matchingCorridors[0] &&
                  onSelectCorridor
                ) {
                  onSelectCorridor(matchingCorridors[0].id);
                } else if (crossCorridorMatches[0] && onSelectCrossCorridorTrain) {
                  onSelectCrossCorridorTrain(
                    crossCorridorMatches[0].trainNumber,
                    crossCorridorMatches[0].corridorId
                  );
                } else if (matchingCorridors[0] && onSelectCorridor) {
                  onSelectCorridor(matchingCorridors[0].id);
                }
              }}
              placeholder="Search train no., name, or #route..."
              aria-label="Search trains"
              className="w-full rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition-colors focus:border-rail-accent"
            />
            {(searchQuery || highlightedTrainNumber) && onClearHighlight && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  onClearHighlight();
                }}
                title="Clear search & map highlight"
                className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[10px] font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                ✕
              </button>
            )}
          </div>

          {/* Direction & Category filter chips */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1">
              {DIRECTION_FILTERS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setDirectionFilter(value)}
                  className={`flex-1 rounded-md px-2 py-1 text-[10px] font-semibold transition-colors ${
                    directionFilter === value
                      ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/70'
                      : 'bg-slate-900/80 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              {(
                [
                  { value: 'ALL', label: `All (${trains.length})` },
                  { value: 'ACTIVE', label: `Running (${fleetCounts.running})` },
                  { value: 'HALTED', label: `Terminal (${fleetCounts.halted})` },
                ] as const
              ).map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setStatusFilter(value)}
                  className={`flex-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    statusFilter === value
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/70'
                      : 'bg-slate-900/80 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {CATEGORY_FILTERS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setCategoryFilter(value)}
                  className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    categoryFilter === value
                      ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/70'
                      : 'bg-slate-900/80 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Train list */}
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-2">
            {filteredTrains.length === 0 ? (
              (matchingCorridors.length > 0 && onSelectCorridor) ||
              (crossCorridorMatches.length > 0 && onSelectCrossCorridorTrain) ? (
                <>
                  {onSelectCorridor &&
                    matchingCorridors.map((entry) => (
                      <button
                        key={`corridor-${entry.id}`}
                        type="button"
                        onClick={() => onSelectCorridor(entry.id)}
                        className="flex items-center justify-between gap-2 rounded-lg border border-sky-500/35 bg-sky-950/25 p-2.5 text-left transition-all hover:border-sky-400 hover:bg-sky-950/45"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-sky-300">
                              #{entry.corridorNumber}
                            </span>
                            <span className="truncate text-xs font-medium text-slate-100">
                              {entry.shortLabel}
                            </span>
                          </div>
                          <span className="mt-0.5 block truncate text-[10px] text-sky-200/80">
                            {entry.name}
                          </span>
                        </div>
                        <span className="shrink-0 rounded border border-sky-400/45 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-200">
                          #{entry.corridorNumber} {entry.id}
                        </span>
                      </button>
                    ))}
                  {onSelectCrossCorridorTrain &&
                    crossCorridorMatches.map((entry) => (
                      <button
                        key={`${entry.corridorId}-${entry.trainNumber}`}
                        type="button"
                        onClick={() =>
                          onSelectCrossCorridorTrain(entry.trainNumber, entry.corridorId)
                        }
                        className="flex items-center justify-between gap-2 rounded-lg border border-cyan-500/35 bg-cyan-950/30 p-2.5 text-left transition-all hover:border-cyan-400 hover:bg-cyan-950/50"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-cyan-300">
                              {entry.trainNumber}
                            </span>
                            <span className="truncate text-xs font-medium text-slate-100">
                              {entry.name}
                            </span>
                          </div>
                          <span className="mt-0.5 block text-[10px] text-cyan-200/80">
                            Jump to corridor map highlight
                          </span>
                        </div>
                        <span className="shrink-0 rounded border border-cyan-400/45 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                          {formatCorridorIdWithNumber(entry.corridorId)}
                        </span>
                      </button>
                    ))}
                </>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-800 py-5 text-center text-xs text-slate-500">
                  {statusFilter === 'ACTIVE'
                    ? 'No trains running in this IST window.'
                    : 'No matching trains on corridor.'}
                </div>
              )
            ) : (
              filteredTrains.map((rawTrain) => {
                const train = applyTrainModelTimetableOverride(rawTrain);
                const telemetry = telemetryByTrain[rawTrain.trainNumber];
                const isSelected = selectedTrainNumber === rawTrain.trainNumber;
                const firstStop = train.stops[0];
                const lastStop = train.stops[train.stops.length - 1];
                const origin = firstStop?.stationCode ?? '---';
                const dest = lastStop?.stationCode ?? '---';
                const depTime = firstStop?.dep ?? '';
                const arrTime = lastStop?.arr ?? '';
                const status = telemetry?.status ?? 'HALTED';
                const delayMins = telemetry?.delayMins ?? 0;
                const lifecycle = lifecycleByTrain?.[rawTrain.trainNumber];
                const isNotRunningToday = lifecycle?.state === 'NOT_RUNNING_TODAY';

                return (
                  <button
                    key={train.trainNumber}
                    type="button"
                    onClick={() => onSelectTrain(train.trainNumber)}
                    className={`flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-all ${
                      isSelected
                        ? 'border-sky-400 bg-sky-950/50 shadow-md'
                        : 'border-slate-800 bg-slate-950/60 hover:border-slate-600 hover:bg-slate-900/80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_CLASS[status]}`}
                        />
                        <span className="shrink-0 font-mono text-xs font-bold text-sky-300">
                          {train.trainNumber}
                        </span>
                        <span className="min-w-0 truncate text-xs font-medium text-slate-100">
                          {train.name}
                        </span>
                      </div>
                      <span className="shrink-0 whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {train.direction}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span className="min-w-0 flex-1 truncate font-mono text-[10px]">
                        {origin} {depTime} → {dest} {arrTime}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono">
                        {/* Speed readout hidden until upcoming "Are you inside?" toggle */}
                        {false && (
                          <span className="text-slate-200">
                            {Math.round(telemetry?.speedKmph ?? 0)} km/h
                          </span>
                        )}
                        {isNotRunningToday ? (
                          <span
                            title={
                              lifecycle?.nextRunLabel
                                ? `Next scheduled departure: ${lifecycle.nextRunLabel}`
                                : 'Does not operate today'
                            }
                            className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-200"
                          >
                            Not running today
                          </span>
                        ) : status === 'HALTED' ? (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            Scheduled
                          </span>
                        ) : (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              delayMins > 0
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                            }`}
                          >
                            {delayMins > 0 ? `Delayed by ${delayMins} min` : 'On Time'}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
