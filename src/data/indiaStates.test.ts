import { describe, expect, it } from 'vitest';
import { projectLatLngToWorld } from '../engine/routeMath';
import {
  INDIA_STATES_AND_UTS,
  STATE_LABEL_ALTITUDE_THRESHOLDS,
  computeStateLabelVisibilityTier,
  getProjectedIndiaStates,
  isStateCapitalVisibleForTier,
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

    // All non-OVERVIEW camera modes and suppressed corridor label states (Rake/Interior/Seat POV) stay HIDDEN
    for (const mode of ['STATION', 'FOLLOW', 'CAB', 'SEAT_POV'] as const) {
      expect(computeStateLabelVisibilityTier(mode, 2500, true)).toBe('HIDDEN');
      expect(computeStateLabelVisibilityTier(mode, 6000, true)).toBe('HIDDEN');
    }
    expect(computeStateLabelVisibilityTier('OVERVIEW', 3500, false)).toBe('HIDDEN');

    const tier1State = { tier: 1 as const };
    const tier2State = { tier: 2 as const };
    expect(isStateCapitalVisibleForTier(tier1State, 'HIDDEN')).toBe(false);
    expect(isStateCapitalVisibleForTier(tier2State, 'HIDDEN')).toBe(false);
    expect(isStateCapitalVisibleForTier(tier1State, 'ALL_STATES')).toBe(true);
    expect(isStateCapitalVisibleForTier(tier2State, 'ALL_STATES')).toBe(true);
    expect(isStateCapitalVisibleForTier(tier1State, 'MAJOR_STATES')).toBe(true);
    expect(isStateCapitalVisibleForTier(tier2State, 'MAJOR_STATES')).toBe(false);
  });
});
