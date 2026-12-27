import type { RealStationIndexEntry, RealTrainStopTuple } from '../data/realTimetable';
import type { Station, Waypoint } from '../types/railway';
import { buildCorridorCurve, kmToProgress, projectLatLngToWorld } from './routeMath';

export interface ResolveDynamicRouteOptions {
  corridorStations?: readonly Station[];
  corridorWaypoints?: readonly Waypoint[];
  stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null;
  extraCoordsByCode?: Readonly<Record<string, { lat: number; lng: number }>>;
}

export interface DynamicRouteResolution {
  /**
   * Projected 3D waypoints ONLY for the off-corridor extension segment connecting
   * onto the first/last shared corridor station (e.g. `TBM -> MS -> MSB -> SPE`),
   * with the shared corridor anchor snapped directly onto the 3D corridor curve.
   */
  waypoints: Waypoint[];
  /** Ordered unique station codes forming the resolved extension polyline */
  resolvedStationCodes: string[];
  /** Unique stops from `stops` absent from `corridorStations` */
  extensionStationCodes: string[];
  /** True when at least one stop extends outside `corridorStations` */
  extendsBeyondCorridor: boolean;
}

const MIN_EXTENSION_WORLD_Y = 0.08;

function extractStopCode(stop: { stationCode: string } | RealTrainStopTuple): string {
  const raw = Array.isArray(stop) ? stop[0] : (stop as { stationCode: string }).stationCode;
  return String(raw ?? '').trim().toUpperCase();
}

/**
 * Resolves a lightweight 3D extension polyline ONLY for stops outside the active mapped
 * corridor (e.g. `12759` `TBM -> MS -> MSB -> SPE` on `#4 HYB-MAS`), snapping the
 * shared junction anchor directly onto the active 3D corridor centerline so the extension
 * connects seamlessly onto the real track without drawing parallel to existing 3D rails.
 */
export function resolveDynamicRealTrainRoute(
  stops: readonly ({ stationCode: string } | RealTrainStopTuple)[],
  options: ResolveDynamicRouteOptions = {}
): DynamicRouteResolution {
  const corridorStations = options.corridorStations ?? [];
  const corridorWaypoints = options.corridorWaypoints ?? [];
  const stationIndex = options.stationIndex ?? null;
  const extraCoords = options.extraCoordsByCode ?? null;

  const corridorByCode = new Map<string, Station>();
  for (const s of corridorStations) {
    const code = s.code.trim().toUpperCase();
    if (code && !corridorByCode.has(code)) {
      corridorByCode.set(code, s);
    }
  }

  const totalDistKm = Math.max(
    1,
    corridorStations[corridorStations.length - 1]?.distanceKm ?? 1
  );
  const corridorCurve =
    corridorWaypoints.length >= 2 ? buildCorridorCurve([...corridorWaypoints]) : null;

  const coordsByCode = new Map<string, { lat: number; lng: number }>();

  for (const s of corridorStations) {
    const code = s.code.trim().toUpperCase();
    if (!code) continue;
    if (
      typeof s.lat === 'number' &&
      Number.isFinite(s.lat) &&
      typeof s.lng === 'number' &&
      Number.isFinite(s.lng)
    ) {
      coordsByCode.set(code, { lat: s.lat, lng: s.lng });
    } else if (corridorWaypoints.length >= 2) {
      const u = Math.max(0, Math.min(1, s.distanceKm / totalDistKm));
      const idx = Math.min(corridorWaypoints.length - 1, Math.round(u * (corridorWaypoints.length - 1)));
      const wp = corridorWaypoints[idx];
      if (wp && Number.isFinite(wp.lat) && Number.isFinite(wp.lng)) {
        coordsByCode.set(code, { lat: wp.lat, lng: wp.lng });
      }
    }
  }

  if (stationIndex) {
    for (const [rawCode, entry] of Object.entries(stationIndex)) {
      const code = (entry.code || rawCode).trim().toUpperCase();
      if (
        code &&
        typeof entry.lat === 'number' &&
        Number.isFinite(entry.lat) &&
        typeof entry.lng === 'number' &&
        Number.isFinite(entry.lng)
      ) {
        coordsByCode.set(code, { lat: entry.lat, lng: entry.lng });
      }
    }
  }

  if (extraCoords) {
    for (const [rawCode, coord] of Object.entries(extraCoords)) {
      const code = rawCode.trim().toUpperCase();
      if (code && Number.isFinite(coord.lat) && Number.isFinite(coord.lng)) {
        coordsByCode.set(code, { lat: coord.lat, lng: coord.lng });
      }
    }
  }

  const orderedCodes: string[] = [];
  const seenCodes = new Set<string>();
  const extensionStationCodes: string[] = [];

  for (const stop of stops) {
    const code = extractStopCode(stop);
    if (!code || seenCodes.has(code)) continue;
    seenCodes.add(code);
    orderedCodes.push(code);
    if (!corridorByCode.has(code)) {
      extensionStationCodes.push(code);
    }
  }

  if (extensionStationCodes.length === 0) {
    return {
      waypoints: [],
      resolvedStationCodes: [],
      extensionStationCodes: [],
      extendsBeyondCorridor: false,
    };
  }

  // Extract ONLY the extension segment connecting outside stops onto the nearest shared corridor anchor.
  const firstSharedIdx = orderedCodes.findIndex((c) => corridorByCode.has(c));
  let lastSharedIdx = -1;
  for (let i = orderedCodes.length - 1; i >= 0; i--) {
    if (corridorByCode.has(orderedCodes[i]!)) {
      lastSharedIdx = i;
      break;
    }
  }

  let targetSegmentCodes: string[] = [];
  if (firstSharedIdx === -1) {
    targetSegmentCodes = orderedCodes;
  } else if (firstSharedIdx > 0) {
    // Leading extension (e.g. TBM -> MS -> MSB -> SPE)
    targetSegmentCodes = orderedCodes.slice(0, firstSharedIdx + 1);
  } else if (lastSharedIdx >= 0 && lastSharedIdx < orderedCodes.length - 1) {
    // Trailing extension past the far corridor terminal
    targetSegmentCodes = orderedCodes.slice(lastSharedIdx);
  } else {
    return {
      waypoints: [],
      resolvedStationCodes: [],
      extensionStationCodes,
      extendsBeyondCorridor: false,
    };
  }

  const resolvedStationCodes: string[] = [];
  const waypoints: Waypoint[] = [];

  for (const code of targetSegmentCodes) {
    const corridorMatch = corridorByCode.get(code);
    const coord = coordsByCode.get(code);

    let wp: Waypoint | null = null;
    if (corridorMatch && corridorCurve) {
      const u = kmToProgress(corridorMatch.distanceKm, totalDistKm);
      const pt = corridorCurve.getPointAt(u);
      wp = {
        lat: coord?.lat ?? corridorMatch.lat ?? 0,
        lng: coord?.lng ?? corridorMatch.lng ?? 0,
        worldX: pt.x,
        worldY: pt.y,
        worldZ: pt.z,
      };
    } else if (coord) {
      const projected = projectLatLngToWorld(coord.lat, coord.lng, 0);
      wp = {
        lat: coord.lat,
        lng: coord.lng,
        worldX: projected.worldX,
        worldY: Math.max(MIN_EXTENSION_WORLD_Y, projected.worldY),
        worldZ: projected.worldZ,
      };
    }

    if (!wp) continue;

    const prevWp = waypoints[waypoints.length - 1];
    if (prevWp) {
      const dx = wp.worldX - prevWp.worldX;
      const dz = wp.worldZ - prevWp.worldZ;
      if (Math.hypot(dx, dz) < 0.05) continue;
    }

    resolvedStationCodes.push(code);
    waypoints.push(wp);
  }

  return {
    waypoints: waypoints.length >= 2 ? waypoints : [],
    resolvedStationCodes: waypoints.length >= 2 ? resolvedStationCodes : [],
    extensionStationCodes,
    extendsBeyondCorridor: waypoints.length >= 2,
  };
}
