import { useMemo, useState } from 'react';
import { computeStationETAs } from '../engine/routeMath';
import type { Station, Train, TrainTelemetry } from '../types/railway';

export interface JourneyTimelineProps {
  train: Train | null;
  stations: Station[];
  telemetry: TrainTelemetry | undefined;
  effectiveSimMins: number;
  selectedStationCode: string | null;
  onSelectStation: (stationCode: string) => void;
}

export function JourneyTimeline({
  train,
  stations,
  telemetry,
  effectiveSimMins,
  selectedStationCode,
  onSelectStation,
}: JourneyTimelineProps) {
  const [collapsed, setCollapsed] = useState(false);

  const stationByCode = useMemo(() => {
    const map: Record<string, Station> = {};
    for (const s of stations) {
      map[s.code] = s;
    }
    return map;
  }, [stations]);

  const etas = useMemo(() => {
    if (!train || !telemetry) return [];
    return computeStationETAs(train, telemetry.currentKm, telemetry.delayMins, effectiveSimMins);
  }, [effectiveSimMins, telemetry, train]);

  if (!train || !telemetry) {
    return null;
  }

  const originCode = train.stops[0]?.stationCode ?? '---';
  const destCode = train.stops[train.stops.length - 1]?.stationCode ?? '---';
  const delayMins = telemetry.delayMins;

  return (
    <aside className="pointer-events-auto flex max-h-full w-80 flex-col overflow-hidden rounded-xl border border-rail-border bg-rail-panel/90 shadow-2xl backdrop-blur-md">
      <div className="flex shrink-0 items-center justify-between border-b border-rail-border px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-bold text-sky-300">{train.trainNumber}</span>
            <span className="truncate text-xs font-semibold text-slate-100">{train.name}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            Journey Timeline · {originCode} → {destCode}
          </div>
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
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <ol className="relative flex flex-col gap-1">
            {etas.map((eta, idx) => {
              const meta = stationByCode[eta.stationCode];
              const isSelected = selectedStationCode === eta.stationCode;
              const isLast = idx === etas.length - 1;
              const scheduledDisplay = eta.scheduledArr ?? eta.scheduledDep ?? '--:--';
              const liveDisplay = eta.estimatedArr ?? eta.estimatedDep ?? '--:--';
              const isDelayedStop = delayMins > 0 && eta.status !== 'PASSED';

              return (
                <li key={eta.stationCode} className="relative flex gap-2.5">
                  {/* Vertical route connector */}
                  <div className="flex w-4 shrink-0 flex-col items-center pt-2">
                    <span
                      className={`z-10 h-2.5 w-2.5 rounded-full border ${
                        eta.status === 'PASSED'
                          ? 'border-emerald-400 bg-emerald-500'
                          : eta.status === 'AT_STATION'
                            ? 'animate-pulse border-sky-300 bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.9)]'
                            : 'border-slate-600 bg-slate-900'
                      }`}
                    />
                    {!isLast && (
                      <span
                        className={`mt-1 w-0.5 flex-1 ${
                          eta.status === 'PASSED' ? 'bg-emerald-500/60' : 'bg-slate-800'
                        }`}
                      />
                    )}
                  </div>

                  {/* Clickable station row */}
                  <button
                    type="button"
                    onClick={() => onSelectStation(eta.stationCode)}
                    className={`mb-1.5 flex flex-1 flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      isSelected
                        ? 'border-amber-400/80 bg-amber-950/30'
                        : eta.status === 'AT_STATION'
                          ? 'border-sky-500/50 bg-sky-950/35 hover:border-sky-400'
                          : 'border-slate-800/90 bg-slate-950/50 hover:border-slate-600 hover:bg-slate-900/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-slate-100">
                          {eta.stationCode}
                        </span>
                        <span className="truncate text-[11px] text-slate-300">
                          {meta?.name ?? eta.stationCode}
                        </span>
                        {eta.platform !== undefined && (
                          <span className="shrink-0 rounded bg-sky-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-300">
                            PF {eta.platform}
                          </span>
                        )}
                        {meta?.isJunction && (
                          <span className="rounded bg-amber-500/20 px-1 text-[9px] font-semibold text-amber-300">
                            JCN
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">
                        {eta.distanceKm} km
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[10px]">
                      <div className="flex items-center gap-2 font-mono">
                        <span className="text-slate-400">
                          Sch <span className="text-slate-200">{scheduledDisplay}</span>
                        </span>
                        <span className="text-slate-600">→</span>
                        <span
                          className={
                            isDelayedStop ? 'font-semibold text-amber-300' : 'text-emerald-300'
                          }
                        >
                          Est {liveDisplay}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {eta.haltMins > 0 && (
                          <span className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-slate-300">
                            {eta.haltMins}m halt
                          </span>
                        )}
                        {eta.status === 'AT_STATION' && (
                          <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-semibold text-sky-300">
                            HALTED
                          </span>
                        )}
                        {eta.status === 'UPCOMING' && eta.etaMinsFromNow !== null && (
                          <span className="font-mono text-sky-300">in {eta.etaMinsFromNow}m</span>
                        )}
                        {eta.status === 'PASSED' && (
                          <span className="text-emerald-400/80">Passed</span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </aside>
  );
}
