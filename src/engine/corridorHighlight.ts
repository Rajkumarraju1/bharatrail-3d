export interface CorridorHighlightState {
  highlightedCorridorId: string | null;
  highlightedTrainNumber: string | null;
}

/**
 * Activates corridor highlighting immediately when selecting or loading a corridor route,
 * clearing any stale train-specific stop highlight until a train is explicitly selected.
 */
export function highlightCorridorOnRouteSelect(
  corridorId: string | null | undefined
): CorridorHighlightState {
  const cleanId = corridorId?.trim() || null;
  return {
    highlightedCorridorId: cleanId,
    highlightedTrainNumber: null,
  };
}

/**
 * Focuses/locks a specific train and its parent corridor without resetting manual highlight intent.
 */
export function highlightTrainInCorridor(
  corridorId: string | null | undefined,
  trainNumber: string | null | undefined
): CorridorHighlightState {
  const cleanCorridor = corridorId?.trim() || null;
  const cleanTrain = trainNumber?.trim() || null;
  if (!cleanCorridor) {
    return clearCorridorHighlight();
  }
  return {
    highlightedCorridorId: cleanCorridor,
    highlightedTrainNumber: cleanTrain,
  };
}

/**
 * Clears both corridor and train highlight state when dismissing the top-bar highlight chip.
 */
export function clearCorridorHighlight(): CorridorHighlightState {
  return {
    highlightedCorridorId: null,
    highlightedTrainNumber: null,
  };
}

/**
 * Returns true when the currently loaded 3D corridor matches the active highlighted corridor ID.
 */
export function isActiveCorridorHighlighted(
  highlightedCorridorId: string | null | undefined,
  activeCorridorId: string | null | undefined
): boolean {
  return Boolean(
    highlightedCorridorId && activeCorridorId && highlightedCorridorId === activeCorridorId
  );
}

/**
 * Formats the dismissible top-bar highlight chip label for either corridor-only selection
 * (`SBC-HYB`) or train-locked corridor selection (`12785 · SBC-HYB`).
 */
export function formatCorridorHighlightChipLabel(
  highlightedCorridorId: string | null | undefined,
  highlightedTrainNumber: string | null | undefined
): string | null {
  const cleanCorridor = highlightedCorridorId?.trim();
  if (!cleanCorridor) return null;
  const cleanTrain = highlightedTrainNumber?.trim();
  return cleanTrain ? `${cleanTrain} · ${cleanCorridor}` : cleanCorridor;
}
