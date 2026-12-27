import { describe, expect, it } from 'vitest';
import {
  clearCorridorHighlight,
  formatCorridorHighlightChipLabel,
  highlightCorridorOnRouteSelect,
  highlightTrainInCorridor,
  isActiveCorridorHighlighted,
} from './corridorHighlight';

describe('corridorHighlight state derivation', () => {
  it('activates corridor highlight immediately on route selection without requiring a train selection', () => {
    const routeSelected = highlightCorridorOnRouteSelect('SBC-HYB');
    expect(routeSelected).toEqual({
      highlightedCorridorId: 'SBC-HYB',
      highlightedTrainNumber: null,
    });
    expect(isActiveCorridorHighlighted(routeSelected.highlightedCorridorId, 'SBC-HYB')).toBe(
      true
    );
    expect(isActiveCorridorHighlighted(routeSelected.highlightedCorridorId, 'SBC-MAS')).toBe(
      false
    );
    expect(
      formatCorridorHighlightChipLabel(
        routeSelected.highlightedCorridorId,
        routeSelected.highlightedTrainNumber
      )
    ).toBe('SBC-HYB');
  });

  it('locks train + corridor when double-tapping or selecting a train and supports cross-corridor switch', () => {
    const trainSelected = highlightTrainInCorridor('SBC-HYB', '12785');
    expect(trainSelected).toEqual({
      highlightedCorridorId: 'SBC-HYB',
      highlightedTrainNumber: '12785',
    });
    expect(isActiveCorridorHighlighted(trainSelected.highlightedCorridorId, 'SBC-HYB')).toBe(
      true
    );
    expect(
      formatCorridorHighlightChipLabel(
        trainSelected.highlightedCorridorId,
        trainSelected.highlightedTrainNumber
      )
    ).toBe('12785 · SBC-HYB');

    // Switching corridor afterwards clears prior train lock while immediately highlighting the new route
    const switchedRoute = highlightCorridorOnRouteSelect('NDLS-SBC');
    expect(switchedRoute).toEqual({
      highlightedCorridorId: 'NDLS-SBC',
      highlightedTrainNumber: null,
    });
    expect(isActiveCorridorHighlighted(switchedRoute.highlightedCorridorId, 'NDLS-SBC')).toBe(
      true
    );
  });

  it('clears highlight cleanly when dismissing the top-bar chip', () => {
    const cleared = clearCorridorHighlight();
    expect(cleared).toEqual({
      highlightedCorridorId: null,
      highlightedTrainNumber: null,
    });
    expect(isActiveCorridorHighlighted(cleared.highlightedCorridorId, 'SBC-HYB')).toBe(false);
    expect(
      formatCorridorHighlightChipLabel(cleared.highlightedCorridorId, cleared.highlightedTrainNumber)
    ).toBeNull();
  });
});
