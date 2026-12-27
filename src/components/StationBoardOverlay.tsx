import { useMemo, useState } from 'react';
import type { EvaluatedSignalsByDirection, SignalAspect } from '../engine/signaling';
import {
  type StationBoardEntry,
  type StationBoardFilter,
  computeStationBoardEntries,
  countAtStationEntries,
  filterStationBoardEntries,
  isMajorCorridorHub,
} from '../engine/stationBoard';
import type { NextStationInfo } from '../engine/telemetrySim';
import type { Station, Train, TrainTelemetry } from '../types/railway';

export interface StationBoardOverlayProps {
  station: Station;
  stations: Station[];
  trains: Train[];
  telemetryByTrain: Record<string, TrainTelemetry>;
  nextStationByTrain?: Record<string, NextStationInfo>;
  clockMinsByTrain?: Record<string, number>;
  evaluatedSignals?: EvaluatedSignalsByDirection;
  selectedTrainNumber: string | null;
  hasLiveApiKey?: boolean;
  feedSyncing?: boolean;
  onSelectStation: (stationCode: string) => void;
  onSyncStation?: (stationCode: string) => void;
  onFocusTrain: (trainNumber: string) => void;
  onOpenRakeExplorer: (trainNumber: string) => void;
  onClose: () => void;
}

function renderSignalAspectChip(aspect: SignalAspect | null) {
  if (!aspect) return null;

  if (aspect === 'RED') {
    return (
      <span
        title="Next Signal: RED (Danger / Stop)"
        className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-rose-300"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.9)]" />
        R
      </span>
    );
  }

  if (aspect === 'YELLOW') {
    return (
      <span
        title="Next Signal: YELLOW (Caution)"
        className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-300"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]" />
        Y
      </span>
    );
  }

  if (aspect === 'DOUBLE_YELLOW') {
    return (
      <span
        title="Next Signal: DOUBLE YELLOW (Attention)"
        className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-300"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]" />
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]" />
        YY
      </span>
    );
  }

  return (
    <span
      title="Next Signal: GREEN (Clear)"
      className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.9)]" />
      G
    </span>
  );
}

export function StationBoardOverlay({
  station,
  stations,
  trains,
  telemetryByTrain,
  nextStationByTrain,
  clockMinsByTrain,
  evaluatedSignals,
  selectedTrainNumber,
  hasLiveApiKey = false,
  feedSyncing = false,
  onSelectStation,
  onSyncStation,
  onFocusTrain,
  onOpenRakeExplorer,
  onClose,
}: StationBoardOverlayProps) {
  const [boardFilter, setBoardFilter] = useState<StationBoardFilter>('ALL');
  const [showDeparted, setShowDeparted] = useState(false);

  const majorHubs = useMemo(
    () => stations.filter((s) => isMajorCorridorHub(s)),
    [stations]
  );
  const originCode = stations[0]?.code ?? 'START';
  const destCode = stations[stations.length - 1]?.code ?? 'END';

  const allEntries = useMemo(
    () =>
      computeStationBoardEntries(station, trains, telemetryByTrain, evaluatedSignals, {
        nextStationByTrain,
        clockMinsByTrain,
      }),
    [clockMinsByTrain, evaluatedSignals, nextStationByTrain, station, telemetryByTrain, trains]
  );

  const atStationCount = useMemo(() => countAtStationEntries(allEntries), [allEntries]);

  const filteredEntries = useMemo(
    () => filterStationBoardEntries(allEntries, boardFilter, showDeparted),
    [allEntries, boardFilter, showDeparted]
  );

  const departedCount = useMemo(() => {
    if (boardFilter === 'AT') return 0;
    return allEntries.filter(
      (e) => e.status === 'DEPARTED' && (boardFilter === 'ALL' || e.direction === boardFilter)
    ).length;
  }, [allEntries, boardFilter]);

  return (
    <section
      aria-label="Live Station Telemetry Board"
      className="pointer-events-auto flex max-h-full w-full max-w-[495px] flex-col overflow-hidden rounded-xl border border-amber-500/40 bg-rail-panel/95 shadow-2xl backdrop-blur-md"
    >
      {/* Station Header Strip */}
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-rail-border bg-slate-950/80 px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-amber-400/50 bg-amber-400/15 px-1.5 py-0.5 font-mono text-xs font-bold tracking-wider text-amber-300">
              {station.code}
            </span>
            <h2 className="truncate text-sm font-semibold text-slate-100">{station.name}</h2>
            {station.isJunction && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-300">
                JCN
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-400">
            <span>
              Km {station.distanceKm} from {originCode}
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-sky-300">{station.platforms} Platforms</span>
            <span className="text-slate-600">·</span>
            <span className="text-emerald-300">Live Telemetry Board</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {hasLiveApiKey && onSyncStation && (
            <button
              type="button"
              onClick={() => onSyncStation(station.code)}
              disabled={feedSyncing}
              title={`On-demand live sync for ${station.code} (15-min cache)`}
              className="rounded-lg border border-sky-500/45 bg-sky-500/15 px-2 py-1 font-mono text-[10px] font-semibold text-sky-200 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
            >
              {feedSyncing ? 'Syncing…' : 'Sync'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Station Board"
            className="rounded-lg border border-slate-700 bg-slate-900/90 px-2 py-1 font-mono text-xs text-slate-300 transition-colors hover:border-slate-500 hover:text-white"
          >
            ×
          </button>
        </div>
      </div>

      {/* Quick Major Junction Switcher + Direction Filter */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-rail-border/80 bg-slate-900/55 px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {majorHubs.map((hub) => (
            <button
              key={hub.code}
              type="button"
              onClick={() => onSelectStation(hub.code)}
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                hub.code === station.code
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white'
              }`}
            >
              {hub.code}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 p-0.5">
          <button
            type="button"
            onClick={() => setBoardFilter('ALL')}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
              boardFilter === 'ALL'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            ALL
          </button>
          <button
            type="button"
            onClick={() => setBoardFilter('AT')}
            title="Trains currently at this station"
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
              boardFilter === 'AT'
                ? 'bg-emerald-400 text-slate-950'
                : atStationCount > 0
                  ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>AT</span>
            <span
              className={`rounded px-1 text-[9px] font-bold ${
                boardFilter === 'AT'
                  ? 'bg-slate-950/20 text-slate-950'
                  : atStationCount > 0
                    ? 'bg-emerald-500/25 text-emerald-200'
                    : 'bg-slate-800 text-slate-400'
              }`}
            >
              {atStationCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setBoardFilter('DOWN')}
            title={`DOWN corridor trains toward ${destCode}`}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
              boardFilter === 'DOWN'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            DOWN · → {destCode}
          </button>
          <button
            type="button"
            onClick={() => setBoardFilter('UP')}
            title={`UP corridor trains toward ${originCode}`}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
              boardFilter === 'UP'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            UP · → {originCode}
          </button>
        </div>
      </div>

      {/* Live Train Approach & Platform Rows */}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2.5">
        {filteredEntries.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
            {boardFilter === 'AT'
              ? `No trains currently halted or originating at ${station.code}.`
              : 'No live trains currently approaching or halted for this filter.'}
          </div>
        ) : (
          filteredEntries.map((entry: StationBoardEntry) => {
            const isSelected = selectedTrainNumber === entry.train.trainNumber;
            const isAtStation = entry.status === 'AT_PLATFORM' || entry.status === 'PASSING';

            return (
              <div
                key={entry.train.trainNumber}
                onClick={() => onFocusTrain(entry.train.trainNumber)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onFocusTrain(entry.train.trainNumber);
                  }
                }}
                className={`flex cursor-pointer flex-col gap-1.5 rounded-lg border px-2.5 py-2 transition-all ${
                  isSelected
                    ? 'border-sky-400 bg-sky-950/45 shadow-md'
                    : 'border-slate-800/90 bg-slate-950/65 hover:border-slate-600 hover:bg-slate-900/80'
                }`}
              >
                {/* Row Top: Train Identity, Direction, Platform & ETA */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-sky-300">
                      {entry.train.trainNumber}
                    </span>
                    <span className="truncate text-xs font-semibold text-slate-100">
                      {entry.train.name}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-semibold ${
                        entry.direction === 'DOWN'
                          ? 'bg-sky-500/15 text-sky-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {entry.direction}
                    </span>
                    {renderSignalAspectChip(entry.signalAspect)}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        entry.platform !== null
                          ? 'border border-sky-500/40 bg-sky-500/15 text-sky-200'
                          : 'border border-slate-700 bg-slate-800/70 text-slate-400'
                      }`}
                    >
                      {entry.platform !== null ? `PF ${entry.platform}` : 'NON-STOP'}
                    </span>

                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        isAtStation
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : entry.status === 'DEPARTED'
                            ? 'bg-slate-800 text-slate-400'
                            : 'bg-amber-500/20 text-amber-200'
                      }`}
                    >
                      {entry.etaLabel}
                    </span>
                  </div>
                </div>

                {/* Row Middle: Distance / Departure Countdown, Speed & Quick Actions */}
                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono">
                    {entry.departureNote ? (
                      <span className="font-semibold text-emerald-300">{entry.departureNote}</span>
                    ) : (
                      <span>
                        {isAtStation
                          ? 'At station yard'
                          : entry.status === 'DEPARTED'
                            ? `${entry.distanceAwayKm.toFixed(1)} km past`
                            : `${entry.distanceAwayKm.toFixed(1)} km away`}
                      </span>
                    )}
                    {entry.dwellRole && (
                      <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold text-emerald-300">
                        {entry.dwellRole}
                      </span>
                    )}
                    {/* Speed hidden until upcoming "Are you inside?" on-board telemetry toggle */}
                    {false && (
                      <>
                        <span className="text-slate-600">·</span>
                        <span className="text-slate-200">{entry.speedKmph} km/h</span>
                      </>
                    )}
                    <span className="text-slate-600">·</span>
                    <span>{entry.train.category}</span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusTrain(entry.train.trainNumber);
                      }}
                      className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-sky-300 hover:bg-sky-500/25"
                    >
                      Follow
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenRakeExplorer(entry.train.trainNumber);
                      }}
                      className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-200 hover:bg-amber-500/25"
                    >
                      Rake ({entry.totalUnits})
                    </button>
                  </div>
                </div>

                {/* Row Bottom: Compact Consist Formation Preview */}
                <div className="truncate rounded border border-slate-800/80 bg-slate-900/75 px-2 py-0.5 font-mono text-[9px] text-slate-300">
                  {entry.consistPreview}
                </div>
              </div>
            );
          })
        )}

        {departedCount > 0 && (
          <button
            type="button"
            onClick={() => setShowDeparted((prev) => !prev)}
            className="mt-0.5 self-center rounded border border-slate-800 bg-slate-950/60 px-2.5 py-1 font-mono text-[10px] text-slate-400 hover:border-slate-600 hover:text-slate-200"
          >
            {showDeparted ? 'Hide Departed' : `Show ${departedCount} Departed`}
          </button>
        )}
      </div>
    </section>
  );
}
