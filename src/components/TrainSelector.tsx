import { useMemo, useState } from 'react';
import type {
  TelemetryStatus,
  Train,
  TrainCategory,
  TrainDirection,
  TrainTelemetry,
} from '../types/railway';

export interface TrainSelectorProps {
  trains: Train[];
  telemetryByTrain: Record<string, TrainTelemetry>;
  selectedTrainNumber: string | null;
  onSelectTrain: (trainNumber: string) => void;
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
  trains,
  telemetryByTrain,
  selectedTrainNumber,
  onSelectTrain,
}: TrainSelectorProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | TrainDirection>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TrainCategory>('ALL');
  const [collapsed, setCollapsed] = useState(false);

  const filteredTrains = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return trains.filter((train) => {
      if (directionFilter !== 'ALL' && train.direction !== directionFilter) return false;
      if (categoryFilter !== 'ALL' && train.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        train.trainNumber.toLowerCase().includes(q) ||
        train.name.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, directionFilter, searchQuery, trains]);

  return (
    <aside className="pointer-events-auto flex max-h-full w-72 flex-col overflow-hidden rounded-xl border border-rail-border bg-rail-panel/90 shadow-2xl backdrop-blur-md">
      <div className="flex shrink-0 items-center justify-between border-b border-rail-border px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Active Fleet
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-rail-accent">
            {filteredTrains.length}/{trains.length}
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
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search train no. or name..."
            aria-label="Search trains"
            className="w-full rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition-colors focus:border-rail-accent"
          />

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
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
            {filteredTrains.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 py-5 text-center text-xs text-slate-500">
                No matching trains on corridor.
              </div>
            ) : (
              filteredTrains.map((train) => {
                const telemetry = telemetryByTrain[train.trainNumber];
                const isSelected = selectedTrainNumber === train.trainNumber;
                const origin = train.stops[0]?.stationCode ?? '---';
                const dest = train.stops[train.stops.length - 1]?.stationCode ?? '---';
                const status = telemetry?.status ?? 'HALTED';
                const delayMins = telemetry?.delayMins ?? 0;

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
                      <div className="flex items-center gap-1.5">
                        <span className={`h-2 w-2 rounded-full ${STATUS_DOT_CLASS[status]}`} />
                        <span className="font-mono text-xs font-bold text-sky-300">
                          {train.trainNumber}
                        </span>
                        <span className="truncate text-xs font-medium text-slate-100">
                          {train.name}
                        </span>
                      </div>
                      <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {train.direction}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        {origin} → {dest} · {train.category}
                      </span>
                      <div className="flex items-center gap-1.5 font-mono">
                        <span className="text-slate-200">
                          {Math.round(telemetry?.speedKmph ?? 0)} km/h
                        </span>
                        <span
                          className={`rounded px-1 text-[10px] ${
                            delayMins > 0
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {delayMins > 0 ? `+${delayMins}m` : 'On Time'}
                        </span>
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
