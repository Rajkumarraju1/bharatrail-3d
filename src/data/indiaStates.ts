import { projectLatLngToWorld } from '../engine/routeMath';
import type { CameraMode } from '../scene/CameraRig';

export type IndiaStateTier = 1 | 2;

export interface IndiaStateCapital {
  id: string;
  name: string;
  capital: string;
  kind: 'STATE' | 'UT';
  lat: number;
  lon: number;
  tier: IndiaStateTier;
}

export interface ProjectedIndiaStateCapital extends IndiaStateCapital {
  worldX: number;
  worldZ: number;
}

export type StateLabelVisibilityTier = 'HIDDEN' | 'ALL_STATES' | 'MAJOR_STATES';

export const STATE_LABEL_ALTITUDE_THRESHOLDS = {
  midMapMinAltitude: 720,
  panIndiaMinAltitude: 2800,
} as const;

export const STATE_LABEL_ALTITUDE_HYSTERESIS = {
  midMapExitOffset: 80,
  panIndiaExitOffset: 220,
} as const;

export const INDIA_STATES_AND_UTS: readonly IndiaStateCapital[] = [
  // Tier 1: Major & geographically well-spaced states visible across pan-India zoom
  {
    id: 'KA',
    name: 'Karnataka',
    capital: 'Bengaluru',
    kind: 'STATE',
    lat: 12.9716,
    lon: 77.5946,
    tier: 1,
  },
  {
    id: 'TN',
    name: 'Tamil Nadu',
    capital: 'Chennai',
    kind: 'STATE',
    lat: 13.0827,
    lon: 80.2707,
    tier: 1,
  },
  {
    id: 'TS',
    name: 'Telangana',
    capital: 'Hyderabad',
    kind: 'STATE',
    lat: 17.385,
    lon: 78.4867,
    tier: 1,
  },
  {
    id: 'KL',
    name: 'Kerala',
    capital: 'Thiruvananthapuram',
    kind: 'STATE',
    lat: 8.5241,
    lon: 76.9366,
    tier: 1,
  },
  {
    id: 'MH',
    name: 'Maharashtra',
    capital: 'Mumbai',
    kind: 'STATE',
    lat: 19.076,
    lon: 72.8777,
    tier: 1,
  },
  {
    id: 'GJ',
    name: 'Gujarat',
    capital: 'Gandhinagar',
    kind: 'STATE',
    lat: 23.2156,
    lon: 72.6369,
    tier: 1,
  },
  {
    id: 'RJ',
    name: 'Rajasthan',
    capital: 'Jaipur',
    kind: 'STATE',
    lat: 26.9124,
    lon: 75.7873,
    tier: 1,
  },
  {
    id: 'MP',
    name: 'Madhya Pradesh',
    capital: 'Bhopal',
    kind: 'STATE',
    lat: 23.2599,
    lon: 77.4126,
    tier: 1,
  },
  {
    id: 'UP',
    name: 'Uttar Pradesh',
    capital: 'Lucknow',
    kind: 'STATE',
    lat: 26.8467,
    lon: 80.9462,
    tier: 1,
  },
  {
    id: 'DL',
    name: 'Delhi',
    capital: 'New Delhi',
    kind: 'UT',
    lat: 28.6139,
    lon: 77.209,
    tier: 1,
  },
  {
    id: 'WB',
    name: 'West Bengal',
    capital: 'Kolkata',
    kind: 'STATE',
    lat: 22.5726,
    lon: 88.3639,
    tier: 1,
  },
  {
    id: 'OD',
    name: 'Odisha',
    capital: 'Bhubaneswar',
    kind: 'STATE',
    lat: 20.2961,
    lon: 85.8245,
    tier: 1,
  },
  {
    id: 'BR',
    name: 'Bihar',
    capital: 'Patna',
    kind: 'STATE',
    lat: 25.5941,
    lon: 85.1376,
    tier: 1,
  },
  {
    id: 'CG',
    name: 'Chhattisgarh',
    capital: 'Raipur',
    kind: 'STATE',
    lat: 21.2514,
    lon: 81.6296,
    tier: 1,
  },
  {
    id: 'PB_HR',
    name: 'Punjab / Haryana',
    capital: 'Chandigarh',
    kind: 'STATE',
    lat: 30.7333,
    lon: 76.7794,
    tier: 1,
  },
  {
    id: 'AS',
    name: 'Assam',
    capital: 'Dispur',
    kind: 'STATE',
    lat: 26.1433,
    lon: 91.7898,
    tier: 1,
  },
  {
    id: 'JK',
    name: 'Jammu & Kashmir',
    capital: 'Srinagar',
    kind: 'UT',
    lat: 34.0837,
    lon: 74.7973,
    tier: 1,
  },

  // Tier 2: Regional states & Union Territories shown at mid-map zoom
  {
    id: 'AP',
    name: 'Andhra Pradesh',
    capital: 'Amaravati',
    kind: 'STATE',
    lat: 16.5062,
    lon: 80.648,
    tier: 2,
  },
  {
    id: 'GA',
    name: 'Goa',
    capital: 'Panaji',
    kind: 'STATE',
    lat: 15.4909,
    lon: 73.8278,
    tier: 2,
  },
  {
    id: 'JH',
    name: 'Jharkhand',
    capital: 'Ranchi',
    kind: 'STATE',
    lat: 23.3441,
    lon: 85.3096,
    tier: 2,
  },
  {
    id: 'HP',
    name: 'Himachal Pradesh',
    capital: 'Shimla',
    kind: 'STATE',
    lat: 31.1048,
    lon: 77.1734,
    tier: 2,
  },
  {
    id: 'UK',
    name: 'Uttarakhand',
    capital: 'Dehradun',
    kind: 'STATE',
    lat: 30.3165,
    lon: 78.0322,
    tier: 2,
  },
  {
    id: 'LA',
    name: 'Ladakh',
    capital: 'Leh',
    kind: 'UT',
    lat: 34.1526,
    lon: 77.5771,
    tier: 2,
  },
  {
    id: 'SK',
    name: 'Sikkim',
    capital: 'Gangtok',
    kind: 'STATE',
    lat: 27.3314,
    lon: 88.6138,
    tier: 2,
  },
  {
    id: 'AR',
    name: 'Arunachal Pradesh',
    capital: 'Itanagar',
    kind: 'STATE',
    lat: 27.0844,
    lon: 93.6053,
    tier: 2,
  },
  {
    id: 'ML',
    name: 'Meghalaya',
    capital: 'Shillong',
    kind: 'STATE',
    lat: 25.5788,
    lon: 91.8933,
    tier: 2,
  },
  {
    id: 'NL',
    name: 'Nagaland',
    capital: 'Kohima',
    kind: 'STATE',
    lat: 25.6751,
    lon: 94.1086,
    tier: 2,
  },
  {
    id: 'MN',
    name: 'Manipur',
    capital: 'Imphal',
    kind: 'STATE',
    lat: 24.817,
    lon: 93.9368,
    tier: 2,
  },
  {
    id: 'MZ',
    name: 'Mizoram',
    capital: 'Aizawl',
    kind: 'STATE',
    lat: 23.7271,
    lon: 92.7176,
    tier: 2,
  },
  {
    id: 'TR',
    name: 'Tripura',
    capital: 'Agartala',
    kind: 'STATE',
    lat: 23.8315,
    lon: 91.2868,
    tier: 2,
  },
  {
    id: 'PY',
    name: 'Puducherry',
    capital: 'Puducherry',
    kind: 'UT',
    lat: 11.9416,
    lon: 79.8083,
    tier: 2,
  },
  {
    id: 'DD',
    name: 'DNH & Daman and Diu',
    capital: 'Daman',
    kind: 'UT',
    lat: 20.3974,
    lon: 72.8328,
    tier: 2,
  },
  {
    id: 'LD',
    name: 'Lakshadweep',
    capital: 'Kavaratti',
    kind: 'UT',
    lat: 10.5593,
    lon: 72.6358,
    tier: 2,
  },
  {
    id: 'AN',
    name: 'Andaman & Nicobar',
    capital: 'Sri Vijaya Puram',
    kind: 'UT',
    lat: 11.6234,
    lon: 92.7265,
    tier: 2,
  },
];

/**
 * Projects all Indian States & Union Territories through the corridor's `projectLatLngToWorld`
 * mapping so capitals align cleanly with the extruded India map outline.
 */
export function getProjectedIndiaStates(): ProjectedIndiaStateCapital[] {
  return INDIA_STATES_AND_UTS.map((entry) => {
    const projected = projectLatLngToWorld(entry.lat, entry.lon, 0);
    return {
      ...entry,
      worldX: projected.worldX,
      worldZ: projected.worldZ,
    };
  });
}

/**
 * Gates State & Capital label density strictly by active camera mode and camera altitude:
 * - Hidden whenever corridor labels are suppressed (Rake/Interior/Seat POV), inside close-in
 *   first-person modes (CAB / SEAT_POV), or zoomed down to track/corridor level (< midMapMinAltitude).
 * - Unlocks in OVERVIEW, STATION, and FOLLOW modes when the user zooms out past midMapMinAltitude
 *   (all States & UTs) and trims to Tier 1 major/regional capitals at panIndiaMinAltitude.
 */
export function computeStateLabelVisibilityTier(
  cameraMode: CameraMode,
  altitude: number,
  showCorridorLabels = true
): StateLabelVisibilityTier {
  const supportsAltitudeStateLabels =
    cameraMode === 'OVERVIEW' || cameraMode === 'STATION' || cameraMode === 'FOLLOW';
  if (!showCorridorLabels || !supportsAltitudeStateLabels) {
    return 'HIDDEN';
  }
  if (!Number.isFinite(altitude) || altitude < STATE_LABEL_ALTITUDE_THRESHOLDS.midMapMinAltitude) {
    return 'HIDDEN';
  }
  if (altitude < STATE_LABEL_ALTITUDE_THRESHOLDS.panIndiaMinAltitude) {
    return 'ALL_STATES';
  }
  return 'MAJOR_STATES';
}

/**
 * Hysteresis-stabilized version of `computeStateLabelVisibilityTier` so panning/zooming
 * around tier altitude boundaries (`midMapMinAltitude` / `panIndiaMinAltitude`) cannot
 * rapidly flip between `HIDDEN`, `ALL_STATES`, and `MAJOR_STATES`.
 */
export function computeStateLabelVisibilityTierWithHysteresis(
  cameraMode: CameraMode,
  altitude: number,
  previousTier: StateLabelVisibilityTier,
  showCorridorLabels = true
): StateLabelVisibilityTier {
  const supportsAltitudeStateLabels =
    cameraMode === 'OVERVIEW' || cameraMode === 'STATION' || cameraMode === 'FOLLOW';
  if (!showCorridorLabels || !supportsAltitudeStateLabels || !Number.isFinite(altitude)) {
    return 'HIDDEN';
  }
  const midEnter = STATE_LABEL_ALTITUDE_THRESHOLDS.midMapMinAltitude;
  const panEnter = STATE_LABEL_ALTITUDE_THRESHOLDS.panIndiaMinAltitude;
  const midExit = midEnter - STATE_LABEL_ALTITUDE_HYSTERESIS.midMapExitOffset;
  const panExit = panEnter - STATE_LABEL_ALTITUDE_HYSTERESIS.panIndiaExitOffset;

  if (previousTier === 'MAJOR_STATES') {
    if (altitude >= panExit) return 'MAJOR_STATES';
    if (altitude >= midExit) return 'ALL_STATES';
    return 'HIDDEN';
  }
  if (previousTier === 'ALL_STATES') {
    if (altitude >= panEnter) return 'MAJOR_STATES';
    if (altitude >= midExit) return 'ALL_STATES';
    return 'HIDDEN';
  }
  if (altitude >= panEnter) return 'MAJOR_STATES';
  if (altitude >= midEnter) return 'ALL_STATES';
  return 'HIDDEN';
}

export function isStateCapitalVisibleForTier(
  entry: Pick<IndiaStateCapital, 'tier'>,
  visibilityTier: StateLabelVisibilityTier
): boolean {
  if (visibilityTier === 'HIDDEN') return false;
  if (visibilityTier === 'MAJOR_STATES') return entry.tier === 1;
  return true;
}

/**
 * Prevents State & Capital map labels (e.g. "Karnataka · Bengaluru", "Telangana · Hyderabad")
 * from overlapping nearby corridor station markers/labels in close/mid views.
 */
export function isStateCapitalClearOfStations(
  entry: Pick<ProjectedIndiaStateCapital, 'worldX' | 'worldZ'>,
  stationPositions: readonly (readonly [number, number, number])[],
  minClearanceWorld = 65
): boolean {
  const minDistSq = minClearanceWorld * minClearanceWorld;
  for (const pos of stationPositions) {
    const dx = entry.worldX - pos[0];
    const dz = entry.worldZ - pos[2];
    if (dx * dx + dz * dz < minDistSq) {
      return false;
    }
  }
  return true;
}

/**
 * Tier-aware state label visibility check:
 * - In mid-map views (ALL_STATES), hides capitals within `minClearanceWorld` of corridor stations.
 * - In pan-India zoom (MAJOR_STATES), unlocks Tier-1 terminus home states (Bengaluru, Chennai,
 *   Hyderabad, Thiruvananthapuram, Mumbai) cleanly while CorridorTrack hides overlapping station pills.
 */
export function shouldRenderStateLabelAtZoom(
  entry: Pick<ProjectedIndiaStateCapital, 'worldX' | 'worldZ' | 'tier'>,
  stationPositions: readonly (readonly [number, number, number])[],
  stateLabelTier: StateLabelVisibilityTier,
  showStationLabels: boolean,
  minClearanceWorld = 65
): boolean {
  if (!isStateCapitalVisibleForTier(entry, stateLabelTier)) {
    return false;
  }
  if (stateLabelTier === 'MAJOR_STATES' || !showStationLabels) {
    return true;
  }
  return isStateCapitalClearOfStations(entry, stationPositions, minClearanceWorld);
}
