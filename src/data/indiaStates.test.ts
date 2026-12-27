import { describe, expect, it } from 'vitest';
import { projectLatLngToWorld } from '../engine/routeMath';
import {
  INDIA_STATES_AND_UTS,
  STATE_LABEL_ALTITUDE_HYSTERESIS,
  STATE_LABEL_ALTITUDE_THRESHOLDS,
  computeStateLabelVisibilityTier,
  computeStateLabelVisibilityTierWithHysteresis,
  getProjectedIndiaStates,
  isStateCapitalClearOfStations,
  isStateCapitalVisibleForTier,
  shouldRenderStateLabelAtZoom,
} from './indiaStates';

describe('India States & Capitals map layer', () => {
  it('includes all required Indian States & Union Territories projected with projectLatLngToWorld', () => {
    const projected = getProjectedIndiaStates();
    expect(projected.length).toBe(INDIA_STATES_AND_UTS.length);
    expect(projected.length).toBeGreaterThanOrEqual(34);

    const byCapital = new Map(projected.map((s) => [s.capital, s]));
    for (const requiredCapital of [
      'Bengaluru',
      'Chennai',
      'Amaravati',
      'Hyderabad',
      'Thiruvananthapuram',
      'Mumbai',
      'Gandhinagar',
      'Jaipur',
      'Bhopal',
      'Lucknow',
      'New Delhi',
      'Kolkata',
      'Bhubaneswar',
      'Patna',
      'Ranchi',
      'Raipur',
      'Chandigarh',
      'Shimla',
      'Dehradun',
      'Dispur',
      'Itanagar',
      'Shillong',
      'Kohima',
      'Imphal',
      'Aizawl',
      'Agartala',
      'Gangtok',
      'Panaji',
      'Srinagar',
      'Leh',
      'Puducherry',
      'Kavaratti',
      'Sri Vijaya Puram',
    ]) {
      expect(byCapital.has(requiredCapital)).toBe(true);
    }

    // Verify exact parity with projectLatLngToWorld used by IndiaMap outline
    for (const entry of projected) {
      const expected = projectLatLngToWorld(entry.lat, entry.lon, 0);
      expect(entry.worldX).toBe(expected.worldX);
      expect(entry.worldZ).toBe(expected.worldZ);
      expect(Number.isFinite(entry.worldX)).toBe(true);
      expect(Number.isFinite(entry.worldZ)).toBe(true);
    }

    // Geographic sanity: Srinagar (north) has much smaller worldZ than Thiruvananthapuram (south)
    expect(byCapital.get('Srinagar')!.worldZ).toBeLessThan(
      byCapital.get('Thiruvananthapuram')!.worldZ
    );
    // Dispur (east) has much larger worldX than Gandhinagar (west)
    expect(byCapital.get('Dispur')!.worldX).toBeGreaterThan(
      byCapital.get('Gandhinagar')!.worldX
    );
  });

  it('gates State & Capital label visibility strictly by OVERVIEW mode and altitude tiers', () => {
    // Low/default track altitude in OVERVIEW keeps state labels hidden so SBC/MAS stay unobstructed
    expect(computeStateLabelVisibilityTier('OVERVIEW', 20, true)).toBe('HIDDEN');
    expect(computeStateLabelVisibilityTier('OVERVIEW', 480, true)).toBe('HIDDEN');
    expect(
      computeStateLabelVisibilityTier('OVERVIEW', STATE_LABEL_ALTITUDE_THRESHOLDS.midMapMinAltitude - 1, true)
    ).toBe('HIDDEN');

    // Mid-map OVERVIEW altitude reveals ALL states & UTs
    expect(
      computeStateLabelVisibilityTier('OVERVIEW', STATE_LABEL_ALTITUDE_THRESHOLDS.midMapMinAltitude, true)
    ).toBe('ALL_STATES');
    expect(computeStateLabelVisibilityTier('OVERVIEW', 1800, true)).toBe('ALL_STATES');

    // High pan-India OVERVIEW altitude trims to Tier 1 major/regional capitals to prevent clutter
    expect(
      computeStateLabelVisibilityTier('OVERVIEW', STATE_LABEL_ALTITUDE_THRESHOLDS.panIndiaMinAltitude, true)
    ).toBe('MAJOR_STATES');
    expect(computeStateLabelVisibilityTier('OVERVIEW', 6000, true)).toBe('MAJOR_STATES');

    // Zooming out in STATION or FOLLOW unlocks state labels identically to OVERVIEW once past midMapMinAltitude
    for (const mode of ['STATION', 'FOLLOW'] as const) {
      expect(computeStateLabelVisibilityTier(mode, 20, true)).toBe('HIDDEN');
      expect(
        computeStateLabelVisibilityTier(mode, STATE_LABEL_ALTITUDE_THRESHOLDS.midMapMinAltitude - 1, true)
      ).toBe('HIDDEN');
      expect(
        computeStateLabelVisibilityTier(mode, STATE_LABEL_ALTITUDE_THRESHOLDS.midMapMinAltitude, true)
      ).toBe('ALL_STATES');
      expect(computeStateLabelVisibilityTier(mode, 2500, true)).toBe('ALL_STATES');
      expect(computeStateLabelVisibilityTier(mode, 6000, true)).toBe('MAJOR_STATES');
    }

    // Close-in first-person camera modes (CAB, SEAT_POV) and suppressed labels always stay HIDDEN
    for (const mode of ['CAB', 'SEAT_POV'] as const) {
      expect(computeStateLabelVisibilityTier(mode, 2500, true)).toBe('HIDDEN');
      expect(computeStateLabelVisibilityTier(mode, 6000, true)).toBe('HIDDEN');
    }
    expect(computeStateLabelVisibilityTier('OVERVIEW', 3500, false)).toBe('HIDDEN');
    expect(computeStateLabelVisibilityTier('STATION', 3500, false)).toBe('HIDDEN');

    const tier1State = { tier: 1 as const };
    const tier2State = { tier: 2 as const };
    expect(isStateCapitalVisibleForTier(tier1State, 'HIDDEN')).toBe(false);
    expect(isStateCapitalVisibleForTier(tier2State, 'HIDDEN')).toBe(false);
    expect(isStateCapitalVisibleForTier(tier1State, 'ALL_STATES')).toBe(true);
    expect(isStateCapitalVisibleForTier(tier2State, 'ALL_STATES')).toBe(true);
    expect(isStateCapitalVisibleForTier(tier1State, 'MAJOR_STATES')).toBe(true);
    expect(isStateCapitalVisibleForTier(tier2State, 'MAJOR_STATES')).toBe(false);

    // Close/mid-range views suppress capitals near corridor stations, while pan-India MAJOR_STATES shows terminus home states cleanly
    const projected = getProjectedIndiaStates();
    const bengaluru = projected.find((s) => s.capital === 'Bengaluru')!;
    const chennai = projected.find((s) => s.capital === 'Chennai')!;
    const hyderabad = projected.find((s) => s.capital === 'Hyderabad')!;
    const thiruvananthapuram = projected.find((s) => s.capital === 'Thiruvananthapuram')!;
    const mumbai = projected.find((s) => s.capital === 'Mumbai')!;
    const terminusPositions: [number, number, number][] = [
      [-613.2, 6.88, 9.64], // SBC
      [546.84, 0.04, -36.39], // MAS
      [-228.38, 3.86, -1932.48], // HYB
      [-877.81, 0.19, 1985.5], // TVC
      [-2642.86, 0.1, -2613.51], // CSMT
    ];
    expect(isStateCapitalClearOfStations(bengaluru, terminusPositions)).toBe(false);
    expect(isStateCapitalClearOfStations(chennai, terminusPositions)).toBe(false);
    expect(isStateCapitalClearOfStations(hyderabad, terminusPositions)).toBe(false);
    expect(isStateCapitalClearOfStations(thiruvananthapuram, terminusPositions)).toBe(false);
    expect(isStateCapitalClearOfStations(mumbai, terminusPositions)).toBe(false);

    for (const homeState of [bengaluru, chennai, hyderabad, thiruvananthapuram, mumbai]) {
      expect(shouldRenderStateLabelAtZoom(homeState, terminusPositions, 'ALL_STATES', true)).toBe(
        false
      );
      expect(
        shouldRenderStateLabelAtZoom(homeState, terminusPositions, 'MAJOR_STATES', true)
      ).toBe(true);
    }
  });

  it('prevents label tier oscillation near boundaries using hysteresis deadbands', () => {
    const midEnter = STATE_LABEL_ALTITUDE_THRESHOLDS.midMapMinAltitude;
    const midExit = midEnter - STATE_LABEL_ALTITUDE_HYSTERESIS.midMapExitOffset;
    const panEnter = STATE_LABEL_ALTITUDE_THRESHOLDS.panIndiaMinAltitude;
    const panExit = panEnter - STATE_LABEL_ALTITUDE_HYSTERESIS.panIndiaExitOffset;

    // Hovering inside deadband below midEnter stays ALL_STATES if already entered, HIDDEN if not
    expect(
      computeStateLabelVisibilityTierWithHysteresis('OVERVIEW', midEnter - 25, 'ALL_STATES', true)
    ).toBe('ALL_STATES');
    expect(
      computeStateLabelVisibilityTierWithHysteresis('OVERVIEW', midEnter - 25, 'HIDDEN', true)
    ).toBe('HIDDEN');
    expect(
      computeStateLabelVisibilityTierWithHysteresis('OVERVIEW', midExit - 1, 'ALL_STATES', true)
    ).toBe('HIDDEN');

    // Hovering inside deadband below panEnter stays MAJOR_STATES without flipping to ALL_STATES
    expect(
      computeStateLabelVisibilityTierWithHysteresis('OVERVIEW', panEnter - 60, 'MAJOR_STATES', true)
    ).toBe('MAJOR_STATES');
    expect(
      computeStateLabelVisibilityTierWithHysteresis('OVERVIEW', panEnter - 60, 'ALL_STATES', true)
    ).toBe('ALL_STATES');
    expect(
      computeStateLabelVisibilityTierWithHysteresis('OVERVIEW', panExit - 1, 'MAJOR_STATES', true)
    ).toBe('ALL_STATES');

    // Switching to CAB or hiding corridor labels exits immediately
    expect(
      computeStateLabelVisibilityTierWithHysteresis('CAB', panEnter + 1000, 'MAJOR_STATES', true)
    ).toBe('HIDDEN');
    expect(
      computeStateLabelVisibilityTierWithHysteresis('OVERVIEW', panEnter + 1000, 'MAJOR_STATES', false)
    ).toBe('HIDDEN');
  });
});
