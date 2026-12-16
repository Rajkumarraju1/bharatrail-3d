import { useMemo } from 'react';
import {
  buildSeatsForCoach,
  buildTrainConsistUnits,
  resolveHorizontalSeatTap,
  resolveHorizontalUnitTap,
} from '../engine/coachLayout';
import type { Train } from '../types/railway';

export interface CoachSeatInspectorProps {
  train: Train;
  selectedCoachUnitIdx: number;
  selectedSeatNumber?: number | null;
  isInteriorOpen: boolean;
  isSeatPovOpen?: boolean;
  onSelectCoach: (unitIdx: number) => void;
  onSelectSeat?: (seatNumber: number) => void;
  onEnterInterior: () => void;
  onExitInterior: () => void;
  onEnterSeatPov?: (seatNumber: number) => void;
  onExitSeatPov?: () => void;
  onClose: () => void;
}

/**
 * Dedicated HUD overlay for the horizontal engine-to-end 3D rake explorer.
 * Supports two-step tap flow (tap to center/select, tap selected coach again to enter interior),
 * prev/next stepping, swipe/pan guidance, Exit Interior, and Back to Corridor controls.
 */
export function CoachSeatInspector({
  train,
  selectedCoachUnitIdx,
  selectedSeatNumber = 1,
  isInteriorOpen,
  isSeatPovOpen = false,
  onSelectCoach,
  onSelectSeat,
  onEnterInterior,
  onExitInterior,
  onEnterSeatPov,
  onExitSeatPov,
  onClose,
}: CoachSeatInspectorProps) {
  const units = useMemo(() => buildTrainConsistUnits(train), [train]);
  const clampedIdx = Math.max(0, Math.min(units.length - 1, selectedCoachUnitIdx));
  const activeUnit = units[clampedIdx] ?? units[0];
  const seats = useMemo(
    () => (activeUnit?.isInteractivePassengerCoach ? buildSeatsForCoach(activeUnit.coachClass) : []),
    [activeUnit]
  );
  const activeSeat = useMemo(
    () => seats.find((s) => s.seatNumber === selectedSeatNumber) ?? seats[0] ?? null,
    [seats, selectedSeatNumber]
  );

  if (!activeUnit) return null;

  const hasPrev = clampedIdx > 0;
  const hasNext = clampedIdx < units.length - 1;
  const showingInterior = isInteriorOpen && activeUnit.isInteractivePassengerCoach;

  if (showingInterior) {
    const handleSeatPillClick = (seatNumber: number) => {
      const res = resolveHorizontalSeatTap(
        seatNumber,
        activeSeat?.seatNumber ?? null,
        isSeatPovOpen,
        false
      );
      if (res.action === 'ENTER_SEAT_POV') {
        onEnterSeatPov?.(res.nextSelectedSeatNumber);
      } else if (res.action === 'SELECT_SEAT') {
        onSelectSeat?.(res.nextSelectedSeatNumber);
      }
    };

    return (
      <div className="pointer-events-none flex h-full w-full flex-col justify-between gap-2 py-1">
        <div className="flex w-full items-start justify-between">
          <div
            className={`pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border bg-slate-950/88 px-3.5 py-2 shadow-2xl backdrop-blur-md ${
              isSeatPovOpen ? 'border-amber-400/60' : 'border-emerald-400/50'
            }`}
          >
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950 ${
                isSeatPovOpen ? 'bg-amber-400' : 'bg-emerald-400'
              }`}
            >
              {isSeatPovOpen ? 'SEAT POV' : 'INSIDE'}
            </span>
            <span
              className={`font-mono text-sm font-bold ${
                isSeatPovOpen ? 'text-amber-200' : 'text-emerald-200'
              }`}
            >
              {activeUnit.code}
            </span>
            <span className="rounded bg-cyan-400/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
              {activeUnit.tierCode}
            </span>
            <span className="text-xs font-medium text-slate-200">{activeUnit.tierLabel}</span>
            {activeSeat && (
              <span className="rounded-md border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-300">
                #{activeSeat.seatNumber} {activeSeat.berthTypeCode} · {activeSeat.detailLabel}
              </span>
            )}
            <span className="hidden text-[11px] text-slate-400 lg:inline">
              {isSeatPovOpen
                ? '· Drag to look around cabin · Scroll to zoom'
                : '· Tap berth/seat to highlight · Tap again for Seat POV · Drag to orbit'}
            </span>
            {isSeatPovOpen ? (
              <button
                type="button"
                onClick={onExitSeatPov}
                className="ml-1 rounded-lg bg-amber-400 px-3 py-1 text-xs font-bold text-slate-950 shadow transition hover:bg-amber-300"
              >
                ← Back to Compartment
              </button>
            ) : (
              <button
                type="button"
                onClick={onExitInterior}
                className="ml-1 rounded-lg bg-emerald-400 px-3 py-1 text-xs font-bold text-slate-950 shadow transition hover:bg-emerald-300"
              >
                ← Exit Interior
              </button>
            )}
          </div>
        </div>

        {!isSeatPovOpen && seats.length > 0 && (
          <div className="pointer-events-auto mx-auto max-w-full overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-950/88 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
            <div className="flex items-center gap-1">
              {seats.map((seat) => {
                const isSelected = activeSeat?.seatNumber === seat.seatNumber;
                return (
                  <button
                    key={seat.seatNumber}
                    type="button"
                    onClick={() => handleSeatPillClick(seat.seatNumber)}
                    title={
                      isSelected
                        ? `${seat.detailLabel} · Tap again for Seat POV`
                        : seat.detailLabel
                    }
                    className={`flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-mono text-[10px] font-bold transition ${
                      isSelected
                        ? 'bg-amber-400 text-slate-950 shadow ring-2 ring-amber-200'
                        : 'bg-slate-900 text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800 hover:ring-cyan-400/60'
                    }`}
                  >
                    <span>{seat.seatNumber}</span>
                    <span
                      className={`rounded px-1 text-[9px] ${
                        isSelected
                          ? 'bg-slate-950/15 text-slate-950'
                          : seat.berthTypeCode === 'LB' || seat.berthTypeCode === 'SL'
                            ? 'bg-cyan-500/20 text-cyan-300'
                            : seat.berthTypeCode === 'MB'
                              ? 'bg-amber-500/20 text-amber-300'
                              : seat.berthTypeCode === 'UB' || seat.berthTypeCode === 'SU'
                                ? 'bg-violet-500/20 text-violet-300'
                                : 'bg-sky-500/20 text-sky-300'
                      }`}
                    >
                      {seat.berthTypeCode}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }

  const handleStripUnitClick = (unitIdx: number, canEnter: boolean) => {
    const res = resolveHorizontalUnitTap(
      unitIdx,
      clampedIdx,
      isInteriorOpen,
      canEnter,
      false
    );
    if (res.action === 'ENTER_INTERIOR') {
      onEnterInterior();
    } else if (res.action === 'SELECT_UNIT') {
      onSelectCoach(res.nextSelectedUnitIdx);
    }
  };

  return (
    <div className="pointer-events-none flex h-full w-full flex-col justify-between gap-3 py-1">
      {/* Top Bar: Train Identity, Focused Compartment / Inside Readout & Exit */}
      <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700/80 bg-slate-950/90 px-3.5 py-2.5 shadow-2xl backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="rounded-md bg-cyan-500/20 px-2 py-0.5 font-mono text-xs font-bold text-cyan-300 ring-1 ring-cyan-400/40">
            {train.trainNumber}
          </span>
          <span className="text-sm font-semibold text-slate-100">{train.name}</span>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
            {units.length}-Unit Rake
          </span>
          <span className="hidden text-xs text-slate-400 md:inline">
            {showingInterior
              ? '· Drag or scroll to pan inside coach · Click Exit Interior for full rake'
              : '· Drag or scroll horizontally · Tap coach to center · Tap selected coach again to look inside'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 ${
              showingInterior
                ? 'border-emerald-400/50 bg-emerald-950/50'
                : 'border-cyan-500/40 bg-cyan-950/50'
            }`}
          >
            {showingInterior && (
              <span className="rounded bg-emerald-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                INSIDE
              </span>
            )}
            <span
              className={`font-mono text-xs font-bold ${
                showingInterior ? 'text-emerald-200' : 'text-cyan-200'
              }`}
            >
              {activeUnit.code}
            </span>
            <span className="rounded bg-cyan-400/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
              {activeUnit.tierCode}
            </span>
            <span className="hidden text-xs text-slate-200 sm:inline">{activeUnit.tierLabel}</span>
            <span className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300 ring-1 ring-amber-400/40">
              {activeUnit.lengthMeters.toFixed(1)} m
            </span>
          </div>

          {showingInterior ? (
            <button
              type="button"
              onClick={onExitInterior}
              className="rounded-lg bg-emerald-400 px-3 py-1 text-xs font-bold text-slate-950 shadow transition hover:bg-emerald-300"
            >
              ← Exit Interior
            </button>
          ) : (
            activeUnit.isInteractivePassengerCoach && (
              <button
                type="button"
                onClick={onEnterInterior}
                className="rounded-lg border border-emerald-400/50 bg-emerald-950/70 px-2.5 py-1 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-900"
              >
                Look Inside
              </button>
            )
          )}

          <button
            type="button"
            disabled={!hasPrev}
            onClick={() => hasPrev && onSelectCoach(clampedIdx - 1)}
            aria-label="Previous compartment"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            ◀ Prev
          </button>
          <button
            type="button"
            disabled={!hasNext}
            onClick={() => hasNext && onSelectCoach(clampedIdx + 1)}
            aria-label="Next compartment"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next ▶
          </button>

          <button
            type="button"
            onClick={onClose}
            className="ml-1 rounded-lg bg-amber-500 px-3 py-1 text-xs font-bold text-slate-950 shadow transition hover:bg-amber-400"
          >
            Back to Corridor
          </button>
        </div>
      </div>

      {/* Bottom Strip: Compact Engine-to-End Compartment Selector Pills (Tap twice to enter interior) */}
      <div className="pointer-events-auto mx-auto max-w-full overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-950/90 px-2.5 py-2 shadow-2xl backdrop-blur-md">
        <div className="flex items-center gap-1.5">
          {units.map((unit) => {
            const isSelected = unit.unitIdx === clampedIdx;
            const isEntered = isSelected && showingInterior;
            const isLoco = unit.coachClass === 'LOCO' || !unit.isInteractivePassengerCoach;
            return (
              <button
                key={unit.unitIdx}
                type="button"
                onClick={() =>
                  handleStripUnitClick(unit.unitIdx, unit.isInteractivePassengerCoach)
                }
                className={`flex shrink-0 flex-col items-center rounded-lg px-2.5 py-1 text-left transition ${
                  isEntered
                    ? 'bg-emerald-400 text-slate-950 shadow-lg ring-2 ring-emerald-200'
                    : isSelected
                      ? 'bg-cyan-500 text-slate-950 shadow-lg ring-2 ring-cyan-300'
                      : isLoco
                        ? 'bg-slate-800/90 text-amber-300 ring-1 ring-amber-500/40 hover:bg-slate-700'
                        : 'bg-slate-900 text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800 hover:ring-cyan-500/50'
                }`}
              >
                <span className="font-mono text-[11px] font-bold leading-tight">{unit.code}</span>
                <span
                  className={`font-mono text-[10px] font-semibold leading-tight ${
                    isSelected ? 'text-slate-900' : 'text-cyan-300/90'
                  }`}
                >
                  {isEntered
                    ? `${unit.tierCode} · Inside`
                    : `${unit.tierCode} · ${unit.lengthMeters.toFixed(1)}m`}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
