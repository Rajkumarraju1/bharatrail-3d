import * as THREE from 'three';
import type {
  PlatformTrackSlot,
  RouteSample,
  ScheduledTrainState,
  Station,
  StationEta,
  StationTrackLayout,
  StopProgressStatus,
  Train,
  TrainCategory,
  TrainDirection,
  TrainStop,
  Waypoint,
} from '../types/railway';

export type TerminusEnd = 'START' | 'END';

declare module '../types/railway' {
  interface Station {
    /** Marks a station (including mid-corridor reversing hubs like MAS) as a dead-end terminus */
    isTerminus?: boolean;
    /** Dead-end orientation: 'START' = concourse cap at entryEndKm + single exit throat; 'END' = single entry throat + concourse cap at exitStartKm */
    terminusEnd?: TerminusEnd;
  }

  interface StationTrackLayout {
    /** Resolved concourse dead-end side when the station behaves as a single-throat terminus */
    terminusEnd?: TerminusEnd;
  }
}

export function resolveStationTerminusEnd(
  station: Pick<Station, 'distanceKm' | 'isTerminus' | 'terminusEnd'>,
  totalDistanceKm: number
): TerminusEnd | undefined {
  if (station.terminusEnd === 'START' || station.terminusEnd === 'END') {
    return station.terminusEnd;
  }
  if (station.distanceKm <= 0.5) return 'START';
  if (station.distanceKm >= totalDistanceKm - 0.5) return 'END';
  if (station.isTerminus) return 'START';
  return undefined;
}

export interface KmInterval {
  minKm: number;
  maxKm: number;
}

export interface TerminusDeadEndGap extends KmInterval {
  stationCode: string;
  deadEndKm: number;
  terminusEnd: TerminusEnd;
}

/**
 * Computes mainline exclusion intervals behind mid-corridor stub-end reversing termini
 * (`0.5 < stationKm < totalDistanceKm - 0.5`, e.g. MAS on stitched 12511 / 12512) so no
 * continuous track spine, ballast, sleepers, OHE, or signals exit past the concourse buffer stops.
 */
export function computeTerminusDeadEndGapsKm(
  stationLayouts: readonly Pick<
    StationTrackLayout,
    'stationCode' | 'stationKm' | 'entryStartKm' | 'entryEndKm' | 'exitStartKm' | 'exitEndKm' | 'terminusEnd'
  >[],
  totalDistanceKm: number
): TerminusDeadEndGap[] {
  if (stationLayouts.length === 0 || totalDistanceKm <= 1) return [];
  const sorted = [...stationLayouts].sort((a, b) => a.stationKm - b.stationKm);
  const rawGaps: TerminusDeadEndGap[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const layout = sorted[i]!;
    if (layout.stationKm <= 0.5 || layout.stationKm >= totalDistanceKm - 0.5) continue;

    if (layout.entryStartKm === layout.entryEndKm && layout.terminusEnd === 'START') {
      const deadEndKm = layout.entryEndKm;
      const prevExitEndKm = i > 0 ? sorted[i - 1]!.exitEndKm : 0;
      const availKm = Math.max(0, deadEndKm - prevExitEndKm);
      if (availKm <= 0.5) continue;
      const approachMarginKm = i > 0 ? Math.min(availKm * 0.35, 12.0) : 0;
      const gapSpanKm = Math.min(38.0, Math.max(0, availKm - approachMarginKm));
      if (gapSpanKm > 0.25) {
        rawGaps.push({
          stationCode: layout.stationCode,
          deadEndKm,
          terminusEnd: 'START',
          minKm: deadEndKm - gapSpanKm,
          maxKm: deadEndKm,
        });
      }
    } else if (layout.exitStartKm === layout.exitEndKm && layout.terminusEnd === 'END') {
      const deadEndKm = layout.exitStartKm;
      const nextEntryStartKm = i < sorted.length - 1 ? sorted[i + 1]!.entryStartKm : totalDistanceKm;
      const availKm = Math.max(0, nextEntryStartKm - deadEndKm);
      if (availKm <= 0.5) continue;
      const approachMarginKm = i < sorted.length - 1 ? Math.min(availKm * 0.35, 12.0) : 0;
      const gapSpanKm = Math.min(38.0, Math.max(0, availKm - approachMarginKm));
      if (gapSpanKm > 0.25) {
        rawGaps.push({
          stationCode: layout.stationCode,
          deadEndKm,
          terminusEnd: 'END',
          minKm: deadEndKm,
          maxKm: deadEndKm + gapSpanKm,
        });
      }
    }
  }

  return rawGaps.sort((a, b) => a.minKm - b.minKm);
}

export function subtractKmIntervals(
  totalDistanceKm: number,
  gaps: readonly KmInterval[]
): KmInterval[] {
  const safeTotal = Math.max(0.01, totalDistanceKm);
  if (gaps.length === 0) {
    return [{ minKm: 0, maxKm: safeTotal }];
  }

  const sortedGaps = [...gaps].sort((a, b) => a.minKm - b.minKm);
  const mergedGaps: KmInterval[] = [];
  for (const gap of sortedGaps) {
    const gMin = Math.max(0, Math.min(safeTotal, gap.minKm));
    const gMax = Math.max(0, Math.min(safeTotal, gap.maxKm));
    if (gMax - gMin <= 1e-4) continue;
    const prev = mergedGaps[mergedGaps.length - 1];
    if (prev && gMin <= prev.maxKm + 1e-4) {
      prev.maxKm = Math.max(prev.maxKm, gMax);
    } else {
      mergedGaps.push({ minKm: gMin, maxKm: gMax });
    }
  }

  const spans: KmInterval[] = [];
  let cursor = 0;
  for (const gap of mergedGaps) {
    if (gap.minKm - cursor > 1e-3) {
      spans.push({ minKm: cursor, maxKm: gap.minKm });
    }
    cursor = Math.max(cursor, gap.maxKm);
  }
  if (safeTotal - cursor > 1e-3) {
    spans.push({ minKm: cursor, maxKm: safeTotal });
  }
  return spans;
}

/**
 * Splits `[0, totalDistanceKm]` into continuous open mainline intervals excluding
 * all mid-corridor terminus dead-end concourse gaps.
 */
export function computeOpenMainlineSpansKm(
  stationLayouts: readonly Pick<
    StationTrackLayout,
    'stationCode' | 'stationKm' | 'entryStartKm' | 'entryEndKm' | 'exitStartKm' | 'exitEndKm' | 'terminusEnd'
  >[],
  totalDistanceKm: number
): KmInterval[] {
  const safeTotal = Math.max(0.01, totalDistanceKm);
  const gaps = computeTerminusDeadEndGapsKm(stationLayouts, safeTotal);
  return subtractKmIntervals(safeTotal, gaps);
}

export interface TerminusReversingConnector {
  stationCode: string;
  terminusEnd: TerminusEnd;
  throatKm: number;
  deadEndKm: number;
  resumeKm: number;
  gap: TerminusDeadEndGap;
  curve: THREE.CatmullRomCurve3;
}

function evaluateConnectorCurveQuality(
  curve: THREE.Curve<THREE.Vector3>,
  pBay: THREE.Vector3,
  pDead: THREE.Vector3,
  isInsideLand?: (lat: number, lng: number) => boolean
): { minDead: number; minBay: number; maxStepDeg: number; outsideLandCount: number; length: number } {
  const samples = 64;
  const pts = curve.getSpacedPoints(samples);
  let minDead = Number.POSITIVE_INFINITY;
  let minBay = Number.POSITIVE_INFINITY;
  let maxStepDeg = 0;
  let outsideLandCount = 0;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const dd = Math.hypot(p.x - pDead.x, p.z - pDead.z);
    const db = Math.hypot(p.x - pBay.x, p.z - pBay.z);
    if (dd < minDead) minDead = dd;
    if (db < minBay) minBay = db;
    if (isInsideLand) {
      const lat = GEO_ORIGIN_LAT - p.z / WORLD_UNITS_PER_DEG_LAT;
      const lng = GEO_ORIGIN_LNG + p.x / WORLD_UNITS_PER_DEG_LNG;
      if (!isInsideLand(lat, lng)) outsideLandCount++;
    }
    if (i > 0 && i < pts.length - 1) {
      const prev = pts[i - 1]!;
      const next = pts[i + 1]!;
      const v1x = p.x - prev.x;
      const v1z = p.z - prev.z;
      const v2x = next.x - p.x;
      const v2z = next.z - p.z;
      const l1 = Math.hypot(v1x, v1z);
      const l2 = Math.hypot(v2x, v2z);
      if (l1 > 1e-5 && l2 > 1e-5) {
        const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (l1 * l2)));
        const deg = (Math.acos(dot) * 180) / Math.PI;
        if (deg > maxStepDeg) maxStepDeg = deg;
      }
    }
  }

  return {
    minDead,
    minBay,
    maxStepDeg,
    outsideLandCount,
    length: curve.getLength(),
  };
}

function buildBestReversingCurveForEndpoints(
  p0: THREE.Vector3,
  t0: THREE.Vector3,
  p1: THREE.Vector3,
  t1: THREE.Vector3,
  pBay: THREE.Vector3,
  pDead: THREE.Vector3,
  maxDeckAbs: number,
  isInsideLand?: (lat: number, lng: number) => boolean
): { curve: THREE.CatmullRomCurve3; score: number } {
  const minClear = Math.max(14, maxDeckAbs + 10);
  const scoreQuality = (q: ReturnType<typeof evaluateConnectorCurveQuality>) =>
    q.outsideLandCount * 500 +
    Math.max(0, minClear - q.minDead) * 60 +
    Math.max(0, minClear - q.minBay) * 60 +
    q.maxStepDeg * 8 +
    q.length * 0.04;

  const chord = p0.distanceTo(p1);
  let bestCurve: THREE.Curve<THREE.Vector3> | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const h0Frac of [0.2, 0.34, 0.5, 0.65]) {
    for (const h1Frac of [0.2, 0.34, 0.5, 0.65]) {
      const h0 = Math.max(8, Math.min(chord * h0Frac, 95));
      const h1 = Math.max(8, Math.min(chord * h1Frac, 95));
      const direct = new THREE.CubicBezierCurve3(
        p0.clone(),
        p0.clone().addScaledVector(t0, h0),
        p1.clone().addScaledVector(t1, -h1),
        p1.clone()
      );
      const s = scoreQuality(evaluateConnectorCurveQuality(direct, pBay, pDead, isInsideLand));
      if (s < bestScore) {
        bestScore = s;
        bestCurve = direct;
      }
    }
  }

  const chordDir = p1.clone().sub(p0).setY(0);
  if (chordDir.lengthSq() > 1e-4) {
    chordDir.normalize();
    const perpA = new THREE.Vector3(-chordDir.z, 0, chordDir.x).normalize();
    const perpB = perpA.clone().negate();

    for (const side of [perpA, perpB]) {
      for (const sideOffset of [0, 18, 36, 56, 76]) {
        const pMid = p0.clone().lerp(p1, 0.5).addScaledVector(side, sideOffset);
        pMid.y = (p0.y + p1.y) * 0.5;
        const d0 = p0.distanceTo(pMid);
        const d1 = pMid.distanceTo(p1);
        const h0 = Math.min(d0 * 0.44, 52);
        const h1 = Math.min(d1 * 0.44, 52);
        const cStart = p0.clone().addScaledVector(t0, h0);
        const cEnd = p1.clone().addScaledVector(t1, -h1);
        const tMid = cEnd.clone().sub(cStart).setY(0);
        if (tMid.lengthSq() > 1e-4) tMid.normalize();
        else tMid.copy(chordDir);

        for (const hEndScale of [0.35, 0.55]) {
          const hEnd = Math.min(d1 * hEndScale, 58);
          const path = new THREE.CurvePath<THREE.Vector3>();
          path.add(
            new THREE.CubicBezierCurve3(
              p0.clone(),
              cStart,
              pMid.clone().addScaledVector(tMid, -h0),
              pMid.clone()
            )
          );
          path.add(
            new THREE.CubicBezierCurve3(
              pMid.clone(),
              pMid.clone().addScaledVector(tMid, h1),
              p1.clone().addScaledVector(t1, -hEnd),
              p1.clone()
            )
          );

          const q = evaluateConnectorCurveQuality(path, pBay, pDead, isInsideLand);
          const s = scoreQuality(q);
          if (s < bestScore) {
            bestScore = s;
            bestCurve = path;
          }
        }
      }
    }
  }

  const chosenCurve = bestCurve!;
  // Resample smoothly along arc length into a single C2 CatmullRomCurve3 pinning exact p0 & p1
  const sampleCount = 72;
  const sampledPts: THREE.Vector3[] = [];
  for (let i = 0; i <= sampleCount; i++) {
    const pt =
      i === 0
        ? p0.clone()
        : i === sampleCount
          ? p1.clone()
          : chosenCurve.getPointAt(i / sampleCount);
    pt.y = Math.max(0.04, pt.y);
    sampledPts.push(pt);
  }
  return {
    curve: new THREE.CatmullRomCurve3(sampledPts, false, 'centripetal', 0.5),
    score: bestScore,
  };
}

/**
 * For every mid-corridor stub-end reversing terminus (e.g. MAS on stitched 12511/12512,
 * VSKP on 12507-12510), computes both the concourse dead-end clip interval and a continuous,
 * tangent-matched double-track reversing-throat connector curve from the station's single
 * open throat back onto the resumed outgoing mainline — eliminating both through-tracks past
 * the buffer stops and disconnected track gaps.
 */
export function computeTerminusReversingConnectors(
  baseCurve: THREE.CatmullRomCurve3,
  stationLayouts: readonly StationTrackLayout[],
  totalDistanceKm: number,
  isInsideLand?: (lat: number, lng: number) => boolean
): TerminusReversingConnector[] {
  const safeTotal = Math.max(0.01, totalDistanceKm);
  if (stationLayouts.length === 0 || safeTotal <= 1) return [];
  const sorted = [...stationLayouts].sort((a, b) => a.stationKm - b.stationKm);
  const connectors: TerminusReversingConnector[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const layout = sorted[i]!;
    if (layout.stationKm <= 0.5 || layout.stationKm >= safeTotal - 0.5) continue;

    const isStart = layout.entryStartKm === layout.entryEndKm && layout.terminusEnd === 'START';
    const isEnd = layout.exitStartKm === layout.exitEndKm && layout.terminusEnd === 'END';
    if (!isStart && !isEnd) continue;

    const deadEndKm = isStart ? layout.entryEndKm : layout.exitStartKm;
    const neighborBoundKm = isStart
      ? i > 0
        ? sorted[i - 1]!.exitEndKm
        : 0
      : i < sorted.length - 1
        ? sorted[i + 1]!.entryStartKm
        : safeTotal;
    const availKm = Math.max(0, Math.abs(neighborBoundKm - deadEndKm));
    if (availKm <= 0.5) continue;

    const throatKm = isStart
      ? Math.min(safeTotal, layout.exitEndKm + 0.8)
      : Math.max(0, layout.entryStartKm - 0.8);
    const approachMarginKm = (isStart ? i > 0 : i < sorted.length - 1)
      ? Math.min(availKm * 0.15, 6.0)
      : 0;
    const maxGapKm = Math.min(56.0, Math.max(0, availKm - approachMarginKm));
    if (maxGapKm <= 0.25) continue;
    const minGapKm = Math.min(maxGapKm, Math.max(8.0, availKm * 0.35));

    const s0 = sampleRouteAtKm(baseCurve, throatKm, safeTotal, 'DOWN', 0);
    const sDead = sampleRouteAtKm(baseCurve, deadEndKm, safeTotal, 'DOWN', 0);
    const sBay = sampleRouteAtKm(
      baseCurve,
      (layout.entryEndKm + layout.exitStartKm) * 0.5,
      safeTotal,
      'DOWN',
      0
    );
    const p0 = new THREE.Vector3(s0.position.x, s0.position.y, s0.position.z);
    const pDead = new THREE.Vector3(sDead.position.x, sDead.position.y, sDead.position.z);
    const pBay = new THREE.Vector3(sBay.position.x, sBay.position.y, sBay.position.z);
    const t0 = new THREE.Vector3(s0.tangent.x, 0, s0.tangent.z).normalize();
    if (isEnd) t0.negate();
    const maxDeckAbs = layout.deckOffsets.reduce((m, d) => Math.max(m, Math.abs(d)), 1);

    let best: { gapKm: number; resumeKm: number; curve: THREE.CatmullRomCurve3; score: number } | null =
      null;
    for (const frac of [0.35, 0.55, 0.75, 0.9, 1.0]) {
      const gapKm = minGapKm + (maxGapKm - minGapKm) * frac;
      const resumeKm = isEnd ? deadEndKm + gapKm : deadEndKm - gapKm;
      const s1 = sampleRouteAtKm(baseCurve, resumeKm, safeTotal, 'DOWN', 0);
      const p1 = new THREE.Vector3(s1.position.x, s1.position.y, s1.position.z);
      const t1 = new THREE.Vector3(s1.tangent.x, 0, s1.tangent.z).normalize();
      if (isStart) t1.negate();
      const cand = buildBestReversingCurveForEndpoints(
        p0,
        t0,
        p1,
        t1,
        pBay,
        pDead,
        maxDeckAbs,
        isInsideLand
      );
      if (!best || cand.score < best.score) {
        best = { gapKm, resumeKm, curve: cand.curve, score: cand.score };
      }
    }

    if (!best) continue;
    const gap: TerminusDeadEndGap = {
      stationCode: layout.stationCode,
      deadEndKm,
      terminusEnd: isStart ? 'START' : 'END',
      minKm: isStart ? best.resumeKm : deadEndKm,
      maxKm: isStart ? deadEndKm : best.resumeKm,
    };
    connectors.push({
      stationCode: layout.stationCode,
      terminusEnd: isStart ? 'START' : 'END',
      throatKm,
      deadEndKm,
      resumeKm: best.resumeKm,
      gap,
      curve: best.curve,
    });
  }

  return connectors.sort((a, b) => a.gap.minKm - b.gap.minKm);
}

export function isKmInIntervals(km: number, intervals: readonly KmInterval[]): boolean {
  for (let i = 0; i < intervals.length; i++) {
    const span = intervals[i]!;
    if (km >= span.minKm && km <= span.maxKm) {
      return true;
    }
  }
  return false;
}

export const MINUTES_PER_DAY = 1440;
export const DEFAULT_TRACK_HALF_SPACING = 0.28;
export const PLATFORM_BAY_STEP = 0.68;
export const PLATFORM_DECK_WIDTH = 0.22;
export const PLATFORM_CANOPY_WIDTH = 0.17;
export const PLATFORM_DECK_CLEARANCE_OFFSET = 0.62;
export const TRAIN_ENVELOPE_HALF_WIDTH = 0.112;
export const THROAT_LENGTH_KM = 5.8;
export const KM_PER_WORLD_UNIT = 0.27;

export const GEO_ORIGIN_LAT = 13.0;
export const GEO_ORIGIN_LNG = 79.0;
export const WORLD_UNITS_PER_DEG_LAT = 440;
export const WORLD_UNITS_PER_DEG_LNG =
  WORLD_UNITS_PER_DEG_LAT * Math.cos((GEO_ORIGIN_LAT * Math.PI) / 180);
export const ELEVATION_EXAGGERATION = 0.0075;
export const CORRIDOR_ARC_LENGTH_DIVISIONS = 6400;

export const CATEGORY_MAX_SPEED_KMPH: Record<TrainCategory, number> = {
  'Vande Bharat': 130,
  Shatabdi: 120,
  Intercity: 110,
  'Mail/Express': 105,
};

export function getTrainMaxSpeedKmph(train: Train): number {
  return train.maxSpeedKmph ?? CATEGORY_MAX_SPEED_KMPH[train.category];
}

/**
 * Sectional corridor speed multiplier in (0, 1] at kilometer `km`:
 * tapers speed smoothly through the KPN-JTJ Eastern Ghats curves/gradient (~92-148 km)
 * and Bengaluru/Chennai suburban terminal approaches while permitting full speed on open flat lines.
 */
export function computeSectionalTrackFactor(km: number, totalDistanceKm = 362): number {
  const clampedKm = Math.min(totalDistanceKm, Math.max(0, km));
  let factor = 1;

  // Eastern Ghats / Kuppam-Jolarpettai curve & grade zone
  const ghatIn = smootherstep01((clampedKm - 92) / 10);
  const ghatOut = 1 - smootherstep01((clampedKm - 140) / 10);
  const ghatMask = Math.min(ghatIn, ghatOut);
  factor *= 1 - 0.36 * ghatMask;

  // Bengaluru suburban / KJM-WFD terminal approach
  const sbcOut = 1 - smootherstep01((clampedKm - 4) / 18);
  factor *= 1 - 0.42 * sbcOut;

  // Chennai suburban / AVD-PER-MAS terminal throat
  const masIn = smootherstep01((clampedKm - (totalDistanceKm - 22)) / 18);
  factor *= 1 - 0.42 * masIn;

  return factor;
}

/**
 * Projects geographic WGS84 (lat, lng, elevationMeters) into 3D world coordinates
 * centered near the SBC-MAS corridor origin (+X east, +Y up, +Z south).
 */
export function projectLatLngToWorld(
  lat: number,
  lng: number,
  elevationMeters = 0
): { worldX: number; worldY: number; worldZ: number } {
  return {
    worldX: Number(((lng - GEO_ORIGIN_LNG) * WORLD_UNITS_PER_DEG_LNG).toFixed(2)),
    worldY: Number((Math.max(0, elevationMeters) * ELEVATION_EXAGGERATION).toFixed(2)),
    worldZ: Number((-(lat - GEO_ORIGIN_LAT) * WORLD_UNITS_PER_DEG_LAT).toFixed(2)),
  };
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const FALLBACK_LATERAL = new THREE.Vector3(0, 0, 1);

export interface ResolvedStop {
  stationCode: string;
  distanceKm: number;
  platform?: number;
  arrMinutes: number;
  depMinutes: number;
  haltMins: number;
}

export function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Inserts gradual tangent-eased corner transitions at tight waypoint bends so full-length
 * 20.5 m locomotive + 23.54 m multi-coach rakes and wide multi-platform yards traverse curves
 * smoothly without sharp hairpins or inner-track rail/platform pinching.
 */
export function buildSmoothedCurvePoints(waypoints: Waypoint[]): THREE.Vector3[] {
  const raw = waypoints.map((wp) => new THREE.Vector3(wp.worldX, wp.worldY, wp.worldZ));
  if (raw.length < 3) return raw;

  const eased: THREE.Vector3[] = [raw[0]!.clone()];
  const vIn = new THREE.Vector3();
  const vOut = new THREE.Vector3();

  for (let i = 1; i < raw.length - 1; i++) {
    const prev = raw[i - 1]!;
    const curr = raw[i]!;
    const next = raw[i + 1]!;

    vIn.subVectors(curr, prev).setY(0);
    vOut.subVectors(next, curr).setY(0);
    const lenIn = vIn.length();
    const lenOut = vOut.length();

    if (lenIn > 1e-4 && lenOut > 1e-4) {
      vIn.divideScalar(lenIn);
      vOut.divideScalar(lenOut);
      const cosTurn = vIn.dot(vOut);

      if (cosTurn < 0.88) {
        const legEase = 0.24;
        const pA = prev.clone().lerp(curr, 1 - legEase);
        const pB = curr.clone().lerp(next, legEase);
        const pMid = pA.clone().lerp(pB, 0.5).lerp(curr, 0.54);
        eased.push(pA, pMid, pB);
        continue;
      }
    }

    eased.push(curr.clone());
  }

  eased.push(raw[raw.length - 1]!.clone());
  return eased;
}

/**
 * Computes Fritsch-Carlson monotone cubic Hermite (PCHIP) slopes so steep elevation
 * changes (e.g. NHLG 680m -> BPB 21m) transition smoothly without cubic Y undershoot
 * dipping tracks/sleepers/ballast underneath the extruded mainland landmass (-0.04).
 */
function computeMonotoneCubicSlopes(values: readonly number[]): number[] {
  const n = values.length;
  const slopes = new Array<number>(n).fill(0);
  if (n < 2) return slopes;

  const deltas: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    deltas.push(values[i + 1]! - values[i]!);
  }
  if (n === 2) {
    slopes[0] = deltas[0]!;
    slopes[1] = deltas[0]!;
    return slopes;
  }

  for (let i = 1; i < n - 1; i++) {
    const prevD = deltas[i - 1]!;
    const nextD = deltas[i]!;
    slopes[i] = prevD * nextD <= 0 ? 0 : (2 * prevD * nextD) / (prevD + nextD);
  }

  const d0 = deltas[0]!;
  slopes[0] = d0;
  if (slopes[0]! * d0 <= 0) {
    slopes[0] = 0;
  } else if (Math.abs(slopes[0]!) > 3 * Math.abs(d0)) {
    slopes[0] = 3 * d0;
  }

  const dLast = deltas[n - 2]!;
  slopes[n - 1] = dLast;
  if (slopes[n - 1]! * dLast <= 0) {
    slopes[n - 1] = 0;
  } else if (Math.abs(slopes[n - 1]!) > 3 * Math.abs(dLast)) {
    slopes[n - 1] = 3 * dLast;
  }

  return slopes;
}

function evalMonotoneCubicAt(values: readonly number[], slopes: readonly number[], t: number): number {
  const n = values.length;
  if (n === 0) return 0;
  if (n === 1) return values[0]!;
  const scaled = clamp01(t) * (n - 1);
  let i = Math.floor(scaled);
  if (i >= n - 1) i = n - 2;
  const w = scaled - i;
  const w2 = w * w;
  const w3 = w2 * w;
  const h00 = 2 * w3 - 3 * w2 + 1;
  const h10 = w3 - 2 * w2 + w;
  const h01 = -2 * w3 + 3 * w2;
  const h11 = w3 - w2;
  return h00 * values[i]! + h10 * slopes[i]! + h01 * values[i + 1]! + h11 * slopes[i + 1]!;
}

/**
 * Builds an arc-length-parameterizable 3D spline from ordered corridor waypoints:
 * uses centripetal Catmull-Rom in (X, Z) and overshoot-free monotone cubic Hermite in Y.
 */
export function buildCorridorCurve(waypoints: Waypoint[]): THREE.CatmullRomCurve3 {
  if (waypoints.length < 2) {
    throw new Error('At least 2 waypoints are required to build a corridor spline.');
  }

  const points = buildSmoothedCurvePoints(waypoints);
  const ys = points.map((p) => p.y);
  const ySlopes = computeMonotoneCubicSlopes(ys);
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
  const origGetPoint = curve.getPoint.bind(curve);
  curve.getPoint = (t: number, optionalTarget?: THREE.Vector3) => {
    const out = origGetPoint(t, optionalTarget);
    out.y = evalMonotoneCubicAt(ys, ySlopes, t);
    return out;
  };
  curve.arcLengthDivisions = CORRIDOR_ARC_LENGTH_DIVISIONS;
  curve.updateArcLengths();
  return curve;
}

/**
 * Maps a corridor kilometer marker [0, totalDistanceKm] to normalized spline progress [0, 1].
 */
export function kmToProgress(km: number, totalDistanceKm: number): number {
  if (totalDistanceKm <= 0) return 0;
  return clamp01(km / totalDistanceKm);
}

/**
 * Maps normalized spline progress [0, 1] back to corridor kilometers.
 */
export function progressToKm(progress: number, totalDistanceKm: number): number {
  if (totalDistanceKm <= 0) return 0;
  return clamp01(progress) * totalDistanceKm;
}

/**
 * Samples world position, travel-aligned forward tangent, and lateral track normal at a normalized
 * spline progress [0, 1].
 *
 * Indian Railways follows left-hand running:
 * - Facing DOWN (corridor forward tangent), the left track sits along `-lateral` (`tangent × up` points right).
 * - Facing UP (corridor reverse tangent), its left track sits along `+lateral`.
 */
export function sampleRouteAtProgress(
  curve: THREE.CatmullRomCurve3,
  progress: number,
  totalDistanceKm: number,
  direction: TrainDirection = 'DOWN',
  trackHalfSpacing: number = DEFAULT_TRACK_HALF_SPACING
): RouteSample {
  const u = clamp01(progress);
  const centerPoint = curve.getPointAt(u);
  const corridorTangent = curve.getTangentAt(u).normalize();

  const lateralVec = new THREE.Vector3().crossVectors(corridorTangent, WORLD_UP);
  if (lateralVec.lengthSq() < 1e-6) {
    lateralVec.copy(FALLBACK_LATERAL);
  } else {
    lateralVec.normalize();
  }

  const lateralSign = direction === 'DOWN' ? -1 : 1;
  const worldPos = centerPoint.clone().addScaledVector(lateralVec, lateralSign * trackHalfSpacing);

  const forwardTangent =
    direction === 'DOWN' ? corridorTangent : corridorTangent.clone().negate();

  return {
    progress: u,
    distanceKm: progressToKm(u, totalDistanceKm),
    position: { x: worldPos.x, y: worldPos.y, z: worldPos.z },
    tangent: { x: forwardTangent.x, y: forwardTangent.y, z: forwardTangent.z },
    lateral: { x: lateralVec.x, y: lateralVec.y, z: lateralVec.z },
  };
}

/**
 * Convenience wrapper to sample 3D position and orientation at a corridor kilometer marker.
 */
export function sampleRouteAtKm(
  curve: THREE.CatmullRomCurve3,
  km: number,
  totalDistanceKm: number,
  direction: TrainDirection = 'DOWN',
  trackHalfSpacing: number = DEFAULT_TRACK_HALF_SPACING
): RouteSample {
  return sampleRouteAtProgress(
    curve,
    kmToProgress(km, totalDistanceKm),
    totalDistanceKm,
    direction,
    trackHalfSpacing
  );
}

/**
 * Deterministic lateral track offset for platform number PF 1..N.
 * Odd platforms sit on the DOWN (-) side; even platforms sit on the UP (+) side.
 */
export function getPlatformTrackOffset(platformNumber: number): number {
  const pf = Math.max(1, Math.round(platformNumber));
  const side = pf % 2 === 1 ? -1 : 1;
  const tier = Math.floor((pf - 1) / 2);
  return side * (DEFAULT_TRACK_HALF_SPACING + tier * PLATFORM_BAY_STEP);
}

function computeBasePlatformHalfKm(station: Station): {
  platformLengthWorld: number;
  platformHalfKm: number;
  isMultiPlatform: boolean;
  maxTier: number;
} {
  const count = Math.max(1, Math.round(station.platforms));
  const isMultiPlatform = count > 2;
  // Sized so full-length 13-16 unit corridor rakes (CAR_SPACING_KM = 0.23 -> ~3.45 km consist)
  // sit comfortably inside every flat platform apron clear of slopes and buffer stops
  const platformLengthWorld = isMultiPlatform
    ? Math.min(20.0, 17.5 + (count - 3) * 0.22)
    : 17.0;
  const platformHalfKm = platformLengthWorld * 0.5 * KM_PER_WORLD_UNIT;
  const maxTier = Math.floor((count - 1) / 2);
  return { platformLengthWorld, platformHalfKm, isMultiPlatform, maxTier };
}

interface RawPlatformBounds {
  entryEndKm: number;
  exitStartKm: number;
  platformLengthWorld: number;
  platformHalfKm: number;
  isMultiPlatform: boolean;
  maxTier: number;
  terminusEnd?: TerminusEnd;
}

function computePlatformBoundsKm(
  station: Station,
  totalDistanceKm: number
): RawPlatformBounds {
  const base = computeBasePlatformHalfKm(station);
  const terminalLengthKm = Math.max(
    base.platformHalfKm,
    base.platformLengthWorld * 0.78 * KM_PER_WORLD_UNIT
  );
  const terminusEnd = resolveStationTerminusEnd(station, totalDistanceKm);

  if (terminusEnd === 'START') {
    const anchorKm =
      station.distanceKm <= 0.5
        ? 0
        : Math.max(0, Math.min(totalDistanceKm, station.distanceKm));
    return {
      ...base,
      entryEndKm: anchorKm,
      exitStartKm: Math.min(totalDistanceKm, anchorKm + terminalLengthKm),
      terminusEnd,
    };
  }
  if (terminusEnd === 'END') {
    const anchorKm =
      station.distanceKm >= totalDistanceKm - 0.5
        ? totalDistanceKm
        : Math.max(0, Math.min(totalDistanceKm, station.distanceKm));
    return {
      ...base,
      entryEndKm: Math.max(0, anchorKm - terminalLengthKm),
      exitStartKm: anchorKm,
      terminusEnd,
    };
  }
  return {
    ...base,
    entryEndKm: Math.max(0, station.distanceKm - base.platformHalfKm),
    exitStartKm: Math.min(totalDistanceKm, station.distanceKm + base.platformHalfKm),
    terminusEnd: undefined,
  };
}

function computeDesiredThroatKm(isMultiPlatform: boolean, maxTier: number): number {
  return isMultiPlatform ? Math.max(THROAT_LENGTH_KM, 3.2 + maxTier * 1.55) : 0;
}

/**
 * Ensures neighboring stations never overlap platform aprons and always preserve a valid
 * turnout throat zone whenever multi-platform stations are closely spaced (e.g. MAS ↔ PER).
 */
function resolveNeighborClampedBounds(
  sorted: Station[],
  totalDistanceKm: number
): Map<string, RawPlatformBounds> {
  const map = new Map<string, RawPlatformBounds>();
  for (const s of sorted) {
    map.set(s.code, computePlatformBoundsKm(s, totalDistanceKm));
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    const boundsA = map.get(a.code)!;
    const boundsB = map.get(b.code)!;

    const minThroatReserve =
      boundsA.isMultiPlatform || boundsB.isMultiPlatform ? 1.6 : 0.25;
    const stationSpan = Math.max(0.2, b.distanceKm - a.distanceKm);
    const neededExitA = boundsA.exitStartKm;
    const neededEntryB = boundsB.entryEndKm;

    if (neededEntryB - neededExitA >= minThroatReserve) {
      continue;
    }

    const availableApronBudget = Math.max(0.4, stationSpan - Math.min(minThroatReserve, stationSpan * 0.45));
    const desiredLenA =
      boundsA.terminusEnd === 'END' ? 0 : Math.max(0.15, boundsA.exitStartKm - a.distanceKm);
    const desiredLenB =
      boundsB.terminusEnd === 'START' ? 0 : Math.max(0.15, b.distanceKm - boundsB.entryEndKm);
    const totalDesired = desiredLenA + desiredLenB;
    const weightA = totalDesired > 0 ? desiredLenA / totalDesired : 0.5;
    const clampedLenA = Math.min(desiredLenA, availableApronBudget * weightA);
    const clampedLenB = Math.min(desiredLenB, availableApronBudget * (1 - weightA));

    map.set(a.code, {
      ...boundsA,
      exitStartKm: Math.min(boundsA.exitStartKm, a.distanceKm + clampedLenA),
    });
    map.set(b.code, {
      ...boundsB,
      entryEndKm: Math.max(boundsB.entryEndKm, b.distanceKm - clampedLenB),
    });
  }

  return map;
}

/**
 * Computes rule-based station track and platform geometry from `station.platforms` and `isJunction`.
 * - Wayside stations (`platforms <= 2`): straight UP/DOWN mainlines between PF 1 & PF 2.
 * - Multi-platform stations (`platforms > 2`): staggered cascading S-curve turnouts fanning into PF 1..N,
 *   proportionally clamped against neighboring stations when `allStations` is provided.
 */
export function computeStationTrackLayout(
  station: Station,
  totalDistanceKm: number,
  allStations?: Station[]
): StationTrackLayout {
  const count = Math.max(1, Math.round(station.platforms));
  const sorted =
    allStations && allStations.length > 1
      ? [...allStations].sort((a, b) => a.distanceKm - b.distanceKm)
      : [station];
  const clampedMap = resolveNeighborClampedBounds(sorted, totalDistanceKm);
  const {
    entryEndKm,
    exitStartKm,
    platformLengthWorld,
    platformHalfKm,
    isMultiPlatform,
    maxTier,
    terminusEnd,
  } = clampedMap.get(station.code) ?? computePlatformBoundsKm(station, totalDistanceKm);

  const desiredThroatKm = computeDesiredThroatKm(isMultiPlatform, maxTier);
  const entryDesiredThroatKm = terminusEnd === 'START' ? 0 : desiredThroatKm;
  const exitDesiredThroatKm = terminusEnd === 'END' ? 0 : desiredThroatKm;

  let minEntryStartKm = 0;
  let maxExitEndKm = totalDistanceKm;

  if (sorted.length > 1) {
    const idx = sorted.findIndex((s) => s.code === station.code);
    const minBufferKm = 0.25;
    if (idx > 0 && entryDesiredThroatKm > 0) {
      const prev = sorted[idx - 1]!;
      const prevBounds = clampedMap.get(prev.code)!;
      const prevDesired =
        prevBounds.terminusEnd === 'END'
          ? 0
          : computeDesiredThroatKm(prevBounds.isMultiPlatform, prevBounds.maxTier);
      const totalGap = Math.max(0, entryEndKm - prevBounds.exitStartKm);
      const share =
        prevDesired + entryDesiredThroatKm > 0
          ? entryDesiredThroatKm / (prevDesired + entryDesiredThroatKm)
          : 0.5;
      const alloc = totalGap > minBufferKm ? (totalGap - minBufferKm) * share : totalGap * 0.5;
      minEntryStartKm = Math.max(prevBounds.exitStartKm, entryEndKm - alloc);
    }
    if (idx >= 0 && idx < sorted.length - 1 && exitDesiredThroatKm > 0) {
      const next = sorted[idx + 1]!;
      const nextBounds = clampedMap.get(next.code)!;
      const nextDesired =
        nextBounds.terminusEnd === 'START'
          ? 0
          : computeDesiredThroatKm(nextBounds.isMultiPlatform, nextBounds.maxTier);
      const totalGap = Math.max(0, nextBounds.entryEndKm - exitStartKm);
      const share =
        nextDesired + exitDesiredThroatKm > 0
          ? exitDesiredThroatKm / (nextDesired + exitDesiredThroatKm)
          : 0.5;
      const alloc = totalGap > minBufferKm ? (totalGap - minBufferKm) * share : totalGap * 0.5;
      maxExitEndKm = Math.min(nextBounds.entryEndKm, exitStartKm + alloc);
    }
  }

  const entryStartKm =
    terminusEnd === 'START'
      ? entryEndKm
      : Math.max(minEntryStartKm, entryEndKm - desiredThroatKm);
  const exitEndKm =
    terminusEnd === 'END'
      ? exitStartKm
      : Math.min(maxExitEndKm, exitStartKm + desiredThroatKm);
  const throatKm = Math.max(entryEndKm - entryStartKm, exitEndKm - exitStartKm);

  const platformTracks: PlatformTrackSlot[] = [];
  for (let pf = 1; pf <= count; pf++) {
    const side: -1 | 1 = pf % 2 === 1 ? -1 : 1;
    platformTracks.push({
      platformNumber: pf,
      trackOffset: getPlatformTrackOffset(pf),
      side,
      isMainline: pf <= 2,
    });
  }

  const leftDeckCount = Math.max(1, Math.ceil(count / 2));
  const rightDeckCount = count >= 2 ? Math.floor(count / 2) : 0;
  const deckOffsets: number[] = [];
  for (let d = 0; d < leftDeckCount; d++) {
    deckOffsets.push(-(PLATFORM_DECK_CLEARANCE_OFFSET + d * PLATFORM_BAY_STEP));
  }
  for (let d = 0; d < rightDeckCount; d++) {
    deckOffsets.push(PLATFORM_DECK_CLEARANCE_OFFSET + d * PLATFORM_BAY_STEP);
  }

  return {
    stationCode: station.code,
    stationKm: station.distanceKm,
    isMultiPlatform,
    isJunction: station.isJunction,
    platformLengthWorld,
    platformHalfKm,
    throatKm,
    entryStartKm,
    entryEndKm,
    exitStartKm,
    exitEndKm,
    platformTracks,
    deckOffsets,
    terminusEnd,
  };
}

/**
 * C2-continuous quintic smootherstep easing (zero 1st and 2nd derivatives at endpoints)
 * so turnout and crossover curves match parent rail tangents without kinks.
 */
export function smootherstep01(t: number): number {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export interface LadderSwitchWindow {
  entrySwitchStartKm: number;
  entrySwitchEndKm: number;
  exitSwitchStartKm: number;
  exitSwitchEndKm: number;
  entryCrossoverEndKm: number;
  exitCrossoverStartKm: number;
}

/**
 * Computes staggered overlapping cascading switch windows `[tier - 1 -> tier]`
 * across the full station throat so every platform tier (including outermost PF 1..N)
 * peels smoothly off its parent rail without compressed elbows.
 */
export function getLadderSwitchWindow(
  layout: StationTrackLayout,
  tier: number
): LadderSwitchWindow {
  const maxTier = Math.max(
    1,
    ...layout.platformTracks.map((t) => Math.floor((t.platformNumber - 1) / 2))
  );
  const clampedTier = Math.min(maxTier, Math.max(1, tier));

  const entrySpan = Math.max(0, layout.entryEndKm - layout.entryStartKm);
  const entryCrossoverEndKm = layout.entryStartKm + entrySpan * 0.24;
  const entryLadderSpan = layout.entryEndKm - entryCrossoverEndKm;

  const exitSpan = Math.max(0, layout.exitEndKm - layout.exitStartKm);
  const exitCrossoverStartKm = layout.exitEndKm - exitSpan * 0.24;
  const exitLadderSpan = exitCrossoverStartKm - layout.exitStartKm;

  if (maxTier <= 1) {
    return {
      entrySwitchStartKm: entryCrossoverEndKm,
      entrySwitchEndKm: layout.entryEndKm,
      exitSwitchStartKm: layout.exitStartKm,
      exitSwitchEndKm: exitCrossoverStartKm,
      entryCrossoverEndKm,
      exitCrossoverStartKm,
    };
  }

  const switchFrac = Math.max(1 / maxTier, 0.52);
  const staggerSpan = 1 - switchFrac;
  const entryStartFrac = ((clampedTier - 1) / (maxTier - 1)) * staggerSpan;
  const exitOrder = maxTier - clampedTier;
  const exitStartFrac = (exitOrder / (maxTier - 1)) * staggerSpan;

  return {
    entrySwitchStartKm: entryCrossoverEndKm + entryStartFrac * entryLadderSpan,
    entrySwitchEndKm: entryCrossoverEndKm + (entryStartFrac + switchFrac) * entryLadderSpan,
    exitSwitchStartKm: layout.exitStartKm + exitStartFrac * exitLadderSpan,
    exitSwitchEndKm: layout.exitStartKm + (exitStartFrac + switchFrac) * exitLadderSpan,
    entryCrossoverEndKm,
    exitCrossoverStartKm,
  };
}

/**
 * Evaluates the exact lateral track offset along a cascading overlapping railway ladder throat
 * (`0 -> 1 -> 2 -> ... -> targetTier`, plus mouth diamond crossover when switching sides).
 */
export function evaluateTurnoutLateralAtKm(
  layout: StationTrackLayout,
  platformNumber: number,
  km: number,
  startOffset: number,
  targetOffset: number
): number {
  if (!layout.isMultiPlatform || Math.abs(targetOffset - startOffset) < 1e-5) {
    return startOffset;
  }

  const pf = Math.max(1, Math.round(platformNumber));
  const targetSide: -1 | 1 = pf % 2 === 1 ? -1 : 1;
  const targetTier = Math.floor((pf - 1) / 2);
  const entrySideMain = targetSide * DEFAULT_TRACK_HALF_SPACING;

  if (km >= layout.entryEndKm && km <= layout.exitStartKm) {
    return targetOffset;
  }

  // Entry throat: mouth crossover (if needed) followed by staggered cascading ladder switches
  if (km < layout.entryEndKm && layout.entryEndKm > layout.entryStartKm) {
    const firstWin = getLadderSwitchWindow(layout, 1);

    if (km <= firstWin.entryCrossoverEndKm) {
      if (Math.sign(startOffset) === targetSide) {
        return startOffset;
      }
      const span = firstWin.entryCrossoverEndKm - layout.entryStartKm;
      const alpha = span > 1e-5 ? smootherstep01((km - layout.entryStartKm) / span) : 1;
      return startOffset + (entrySideMain - startOffset) * alpha;
    }

    if (targetTier === 0) {
      return entrySideMain;
    }

    let lateral = entrySideMain;
    for (let t = 1; t <= targetTier; t++) {
      const win = getLadderSwitchWindow(layout, t);
      const span = win.entrySwitchEndKm - win.entrySwitchStartKm;
      const alpha =
        km <= win.entrySwitchStartKm
          ? 0
          : km >= win.entrySwitchEndKm || span <= 1e-5
            ? 1
            : smootherstep01((km - win.entrySwitchStartKm) / span);
      lateral += targetSide * PLATFORM_BAY_STEP * alpha;
    }
    return lateral;
  }

  // Exit throat: reverse cascading ladder merges followed by trailing crossover
  if (km > layout.exitStartKm && layout.exitEndKm > layout.exitStartKm) {
    const firstWin = getLadderSwitchWindow(layout, 1);

    if (km >= firstWin.exitCrossoverStartKm) {
      if (Math.sign(startOffset) === targetSide) {
        return startOffset;
      }
      const span = layout.exitEndKm - firstWin.exitCrossoverStartKm;
      const alpha = span > 1e-5 ? smootherstep01((km - firstWin.exitCrossoverStartKm) / span) : 1;
      return entrySideMain + (startOffset - entrySideMain) * alpha;
    }

    if (targetTier === 0) {
      return entrySideMain;
    }

    let lateral = entrySideMain;
    for (let t = 1; t <= targetTier; t++) {
      const win = getLadderSwitchWindow(layout, t);
      const span = win.exitSwitchEndKm - win.exitSwitchStartKm;
      const alpha =
        km <= win.exitSwitchStartKm
          ? 1
          : km >= win.exitSwitchEndKm || span <= 1e-5
            ? 0
            : 1 - smootherstep01((km - win.exitSwitchStartKm) / span);
      lateral += targetSide * PLATFORM_BAY_STEP * alpha;
    }
    return lateral;
  }

  return targetOffset;
}

/**
 * Computes a train's signed lateral centerline offset at `km`, smoothly routing through
 * station staggered S-curve throat switches onto its assigned `TrainStop.platform` track.
 */
export function computeTrainTrackOffset(
  train: Train,
  stations: Station[],
  km: number,
  totalDistanceKm: number,
  platformOverridesByStation?: Record<string, number>
): number {
  const mainlineOffset =
    train.direction === 'DOWN' ? -DEFAULT_TRACK_HALF_SPACING : DEFAULT_TRACK_HALF_SPACING;
  const clampedKm = Math.min(totalDistanceKm, Math.max(0, km));

  const stationByCode = new Map<string, Station>();
  for (const s of stations) {
    stationByCode.set(s.code, s);
  }

  for (const stop of train.stops) {
    const station = stationByCode.get(stop.stationCode);
    if (!station) continue;

    const layout = computeStationTrackLayout(station, totalDistanceKm, stations);
    if (!layout.isMultiPlatform) continue;
    if (clampedKm < layout.entryStartKm || clampedKm > layout.exitEndKm) continue;

    const rawPf =
      platformOverridesByStation?.[stop.stationCode] ??
      stop.platform ??
      (train.direction === 'DOWN' ? 1 : 2);
    const assignedPf = Math.min(Math.max(1, station.platforms), Math.max(1, rawPf));
    const targetOffset = getPlatformTrackOffset(assignedPf);
    return evaluateTurnoutLateralAtKm(layout, assignedPf, clampedKm, mainlineOffset, targetOffset);
  }

  return mainlineOffset;
}

/**
 * Parses a 24-hour "HH:MM" string into minutes since midnight [0, 1439].
 */
export function parseTimeToMinutes(hhmm: string): number {
  const parts = hhmm.trim().split(':');
  if (parts.length !== 2) {
    throw new Error(`Invalid time format "${hhmm}". Expected "HH:MM".`);
  }
  const hours = Number(parts[0]);
  const mins = Number(parts[1]);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(mins) ||
    hours < 0 ||
    hours > 23 ||
    mins < 0 ||
    mins > 59
  ) {
    throw new Error(`Out-of-range time "${hhmm}".`);
  }
  return hours * 60 + mins;
}

/**
 * Formats a minute value into a 24-hour "HH:MM" clock string (wrapping across midnight).
 */
export function formatMinutesToTime(totalMinutes: number): string {
  const rounded = Math.round(totalMinutes);
  const normalized = ((rounded % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(normalized / 60);
  const mins = normalized % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

/**
 * Resolves a train's stop list into a monotonically increasing minute timeline,
 * automatically wrapping across midnight for overnight services (e.g., 12658 Chennai Mail).
 */
export function resolveScheduleTimeline(stops: TrainStop[]): ResolvedStop[] {
  const resolved: ResolvedStop[] = [];
  let dayOffset = 0;
  let lastMinutes = -1;

  for (const stop of stops) {
    const rawArr = stop.arr ? parseTimeToMinutes(stop.arr) : null;
    const rawDep = stop.dep ? parseTimeToMinutes(stop.dep) : null;

    if (rawArr === null && rawDep === null) {
      throw new Error(`Stop ${stop.stationCode} must have at least an arrival or departure time.`);
    }

    let arrMinutes: number;
    if (rawArr !== null) {
      if (lastMinutes >= 0 && rawArr + dayOffset < lastMinutes) {
        dayOffset += MINUTES_PER_DAY;
      }
      arrMinutes = rawArr + dayOffset;
      lastMinutes = arrMinutes;
    } else {
      // Origin station with arr: null
      if (lastMinutes >= 0 && (rawDep as number) + dayOffset < lastMinutes) {
        dayOffset += MINUTES_PER_DAY;
      }
      arrMinutes = (rawDep as number) + dayOffset;
      lastMinutes = arrMinutes;
    }

    let depMinutes: number;
    if (rawDep !== null) {
      if (rawDep + dayOffset < lastMinutes) {
        dayOffset += MINUTES_PER_DAY;
      }
      depMinutes = rawDep + dayOffset;
      lastMinutes = depMinutes;
    } else {
      // Terminus station with dep: null
      depMinutes = arrMinutes;
    }

    resolved.push({
      stationCode: stop.stationCode,
      distanceKm: stop.distanceKm,
      platform: stop.platform,
      arrMinutes,
      depMinutes,
      haltMins: stop.haltMins,
    });
  }

  return resolved;
}

/**
 * Maps a time-of-day in minutes [0, 1440) onto the train's active schedule day
 * so overnight runs (spanning midnight) evaluate continuously.
 */
export function normalizeSimMinutesForTimeline(
  resolved: ResolvedStop[],
  simMinutes: number
): number {
  const first = resolved[0];
  const last = resolved[resolved.length - 1];
  if (!first || !last) return simMinutes;

  const baseClock = ((simMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const candidates = [baseClock - MINUTES_PER_DAY, baseClock, baseClock + MINUTES_PER_DAY];

  for (const candidate of candidates) {
    if (candidate >= first.depMinutes && candidate <= last.arrMinutes) {
      return candidate;
    }
  }

  // Pick whichever representation is closest to the scheduled window
  let bestCandidate = baseClock;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const dist =
      candidate < first.depMinutes
        ? first.depMinutes - candidate
        : candidate - last.arrMinutes;
    if (dist < bestDistance) {
      bestDistance = dist;
      bestCandidate = candidate;
    }
  }

  return bestCandidate;
}

interface LegSpeedProfile {
  samples: number;
  distanceRatios: Float64Array;
  speedsKmph: Float64Array;
}

const legProfileCache = new WeakMap<Train, Map<string, LegSpeedProfile>>();

function buildLegSpeedProfile(
  stopKm: number,
  nextStopKm: number,
  legDurationMins: number,
  avgSpeedKmph: number,
  maxSpeedKmph: number,
  totalDistanceKm: number
): LegSpeedProfile {
  const samples = 64;
  const weights = new Float64Array(samples + 1);
  const localCaps = new Float64Array(samples + 1);
  const speedsKmph = new Float64Array(samples + 1);
  const distanceRatios = new Float64Array(samples + 1);

  if (legDurationMins <= 0 || avgSpeedKmph <= 0) {
    return { samples, distanceRatios, speedsKmph };
  }

  const rampFraction = Math.min(0.22, Math.max(0.06, 4.2 / legDurationMins));
  const useApproachShaping = Math.abs(nextStopKm - stopKm) >= 18;
  const baseCap = Math.max(avgSpeedKmph * 1.04, maxSpeedKmph);

  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const endEnv =
      u < rampFraction
        ? Math.sin((u / rampFraction) * (Math.PI * 0.5))
        : u > 1 - rampFraction
          ? Math.sin(((1 - u) / rampFraction) * (Math.PI * 0.5))
          : 1;

    const approxKm = stopKm + (nextStopKm - stopKm) * u;
    const trackFactor = computeSectionalTrackFactor(approxKm, totalDistanceKm);
    const openPlateau =
      smootherstep01(Math.min(1, u / 0.28)) *
      smootherstep01(Math.min(1, (1 - u) / 0.3));
    const approachEnvelope = useApproachShaping
      ? 0.14 + 0.86 * Math.pow(openPlateau, 1.25)
      : 0.4 + 0.6 * openPlateau;

    weights[i] = endEnv * trackFactor * approachEnvelope;
    localCaps[i] = baseCap * Math.max(0.68, trackFactor);
  }

  // Ensure localCaps can always integrate >= avgSpeedKmph for tightly padded fast schedules
  let capMean = 0;
  for (let i = 0; i < samples; i++) {
    capMean += 0.5 * (localCaps[i]! + localCaps[i + 1]!) * (1 / samples);
  }
  const capLift = capMean > 1e-6 && capMean < avgSpeedKmph * 1.03 ? (avgSpeedKmph * 1.03) / capMean : 1;

  // Water-fill scale so mean speed matches avgSpeedKmph while respecting sectional ceilings
  let lo = 0;
  let hi = baseCap * 8;
  for (let iter = 0; iter < 30; iter++) {
    const mid = 0.5 * (lo + hi);
    let integral = 0;
    for (let i = 0; i < samples; i++) {
      const v0 = Math.min(localCaps[i]! * capLift, mid * weights[i]!);
      const v1 = Math.min(localCaps[i + 1]! * capLift, mid * weights[i + 1]!);
      integral += 0.5 * (v0 + v1) * (1 / samples);
    }
    if (integral < avgSpeedKmph) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const bestScale = 0.5 * (lo + hi);
  let totalArea = 0;
  for (let i = 0; i <= samples; i++) {
    speedsKmph[i] = Math.min(localCaps[i]! * capLift, bestScale * weights[i]!);
  }
  for (let i = 0; i < samples; i++) {
    totalArea += 0.5 * (speedsKmph[i]! + speedsKmph[i + 1]!) * (1 / samples);
  }

  distanceRatios[0] = 0;
  let cumArea = 0;
  for (let i = 0; i < samples; i++) {
    cumArea += 0.5 * (speedsKmph[i]! + speedsKmph[i + 1]!) * (1 / samples);
    distanceRatios[i + 1] = totalArea > 1e-9 ? cumArea / totalArea : (i + 1) / samples;
  }
  distanceRatios[samples] = 1;

  return { samples, distanceRatios, speedsKmph };
}

/**
 * Evaluates a cached sectional velocity profile over normalized segment time u in [0, 1].
 * Preserves exact leg average speed while letting open stretches cruise up to `maxSpeedKmph`
 * and easing smoothly through station approaches and ghat sections.
 */
function evaluateSectionalLeg(
  train: Train,
  legIndex: number,
  u: number,
  stopKm: number,
  nextStopKm: number,
  legDurationMins: number,
  totalDistanceKm: number
): { distanceRatio: number; speedKmph: number } {
  const clampedU = clamp01(u);
  const avgSpeedKmph =
    legDurationMins > 0 ? Math.abs(nextStopKm - stopKm) / (legDurationMins / 60) : 0;
  const maxSpeedKmph = getTrainMaxSpeedKmph(train);
  const key = `${legIndex}:${stopKm}:${nextStopKm}:${legDurationMins}:${maxSpeedKmph}:${totalDistanceKm}`;

  let trainCache = legProfileCache.get(train);
  if (!trainCache) {
    trainCache = new Map<string, LegSpeedProfile>();
    legProfileCache.set(train, trainCache);
  }

  let profile = trainCache.get(key);
  if (!profile) {
    profile = buildLegSpeedProfile(
      stopKm,
      nextStopKm,
      legDurationMins,
      avgSpeedKmph,
      maxSpeedKmph,
      totalDistanceKm
    );
    trainCache.set(key, profile);
  }

  const pos = clampedU * profile.samples;
  const idx = Math.min(profile.samples - 1, Math.floor(pos));
  const frac = pos - idx;
  const d0 = profile.distanceRatios[idx]!;
  const d1 = profile.distanceRatios[idx + 1]!;
  const v0 = profile.speedsKmph[idx]!;
  const v1 = profile.speedsKmph[idx + 1]!;

  return {
    distanceRatio: d0 + (d1 - d0) * frac,
    speedKmph: v0 + (v1 - v0) * frac,
  };
}

/**
 * Computes a train's scheduled position, instantaneous speed (with smooth station
 * acceleration/deceleration ramps), halt state, and next station ETA at `simMinutes`.
 */
export function interpolateScheduledState(
  train: Train,
  simMinutes: number,
  totalDistanceKm: number
): ScheduledTrainState {
  const resolved = resolveScheduleTimeline(train.stops);
  const first = resolved[0];
  const last = resolved[resolved.length - 1];

  if (!first || !last) {
    return {
      currentKm: 0,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: null,
      currentPlatform: null,
      nextStationCode: null,
      nextStationPlatform: null,
      nextStationEtaMins: null,
      progressRatio: 0,
    };
  }

  const t = normalizeSimMinutesForTimeline(resolved, simMinutes);

  // Before origin departure
  if (t < first.depMinutes) {
    const next = resolved[1] ?? null;
    return {
      currentKm: first.distanceKm,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: first.stationCode,
      currentPlatform: first.platform ?? null,
      nextStationCode: next ? next.stationCode : null,
      nextStationPlatform: next?.platform ?? null,
      nextStationEtaMins: next ? Math.max(0, next.arrMinutes - t) : null,
      progressRatio: kmToProgress(first.distanceKm, totalDistanceKm),
    };
  }

  // At or after terminus arrival
  if (t >= last.arrMinutes) {
    return {
      currentKm: last.distanceKm,
      speedKmph: 0,
      status: 'HALTED',
      currentStationCode: last.stationCode,
      currentPlatform: last.platform ?? null,
      nextStationCode: null,
      nextStationPlatform: null,
      nextStationEtaMins: null,
      progressRatio: kmToProgress(last.distanceKm, totalDistanceKm),
    };
  }

  for (let i = 0; i < resolved.length; i++) {
    const stop = resolved[i];
    if (!stop) continue;

    // Halted at intermediate station platform
    if (t >= stop.arrMinutes && t <= stop.depMinutes) {
      const next = resolved[i + 1] ?? null;
      return {
        currentKm: stop.distanceKm,
        speedKmph: 0,
        status: 'HALTED',
        currentStationCode: stop.stationCode,
        currentPlatform: stop.platform ?? null,
        nextStationCode: next ? next.stationCode : null,
        nextStationPlatform: next?.platform ?? null,
        nextStationEtaMins: next ? Math.max(0, next.arrMinutes - t) : null,
        progressRatio: kmToProgress(stop.distanceKm, totalDistanceKm),
      };
    }

    const nextStop = resolved[i + 1];
    if (!nextStop) continue;

    // Running on leg between stop[i] and stop[i + 1]
    if (t > stop.depMinutes && t < nextStop.arrMinutes) {
      const legDurationMins = nextStop.arrMinutes - stop.depMinutes;
      const legDistanceKm = nextStop.distanceKm - stop.distanceKm;
      const u = legDurationMins > 0 ? (t - stop.depMinutes) / legDurationMins : 1;

      const { distanceRatio, speedKmph: rawSpeedKmph } = evaluateSectionalLeg(
        train,
        i,
        u,
        stop.distanceKm,
        nextStop.distanceKm,
        legDurationMins,
        totalDistanceKm
      );

      const currentKm = stop.distanceKm + legDistanceKm * distanceRatio;
      const speedKmph = Math.round(rawSpeedKmph * 10) / 10;

      return {
        currentKm,
        speedKmph,
        status: 'RUNNING',
        currentStationCode: null,
        currentPlatform: null,
        nextStationCode: nextStop.stationCode,
        nextStationPlatform: nextStop.platform ?? null,
        nextStationEtaMins: Math.max(0, Math.round((nextStop.arrMinutes - t) * 10) / 10),
        progressRatio: kmToProgress(currentKm, totalDistanceKm),
      };
    }
  }

  return {
    currentKm: last.distanceKm,
    speedKmph: 0,
    status: 'HALTED',
    currentStationCode: last.stationCode,
    currentPlatform: last.platform ?? null,
    nextStationCode: null,
    nextStationPlatform: null,
    nextStationEtaMins: null,
    progressRatio: kmToProgress(last.distanceKm, totalDistanceKm),
  };
}

/**
 * Finds the scheduled monotonic minute at which `train` is expected to reach `targetKm`.
 */
export function getExpectedTimeAtKm(train: Train, targetKm: number): number | null {
  const resolved = resolveScheduleTimeline(train.stops);
  const first = resolved[0];
  const last = resolved[resolved.length - 1];
  if (!first || !last) return null;

  const isDescending = train.direction === 'UP' || last.distanceKm < first.distanceKm;

  if ((!isDescending && targetKm <= first.distanceKm) || (isDescending && targetKm >= first.distanceKm)) {
    return first.depMinutes;
  }
  if ((!isDescending && targetKm >= last.distanceKm) || (isDescending && targetKm <= last.distanceKm)) {
    return last.arrMinutes;
  }

  for (let i = 0; i < resolved.length - 1; i++) {
    const a = resolved[i];
    const b = resolved[i + 1];
    if (!a || !b) continue;

    const minKm = Math.min(a.distanceKm, b.distanceKm);
    const maxKm = Math.max(a.distanceKm, b.distanceKm);

    if (targetKm >= minKm && targetKm <= maxKm) {
      const span = b.distanceKm - a.distanceKm;
      const frac = Math.abs(span) > 1e-6 ? (targetKm - a.distanceKm) / span : 0;
      return a.depMinutes + frac * (b.arrMinutes - a.depMinutes);
    }
  }

  return null;
}

/**
 * Computes schedule deviation in minutes by comparing actual simulation clock time against
 * the scheduled pass time at `actualKm`. Positive values indicate delay (+X min).
 */
export function computeDelayMinutes(
  train: Train,
  actualKm: number,
  simMinutes: number
): number {
  const resolved = resolveScheduleTimeline(train.stops);
  const expectedMins = getExpectedTimeAtKm(train, actualKm);
  if (expectedMins === null) return 0;

  const normalizedSim = normalizeSimMinutesForTimeline(resolved, simMinutes);
  return Math.round(normalizedSim - expectedMins);
}

/**
 * Generates station-by-station progress and live ETA projections for JourneyTimeline & HUD.
 */
export function computeStationETAs(
  train: Train,
  currentKm: number,
  delayMins: number,
  simMinutes: number
): StationEta[] {
  const resolved = resolveScheduleTimeline(train.stops);
  const first = resolved[0];
  const last = resolved[resolved.length - 1];
  if (!first || !last) return [];

  const isDescending = train.direction === 'UP' || last.distanceKm < first.distanceKm;
  const normalizedSim = normalizeSimMinutesForTimeline(resolved, simMinutes);
  const stationToleranceKm = 0.25;

  return train.stops.map((stop, idx): StationEta => {
    const res = resolved[idx];
    const distDiff = Math.abs(currentKm - stop.distanceKm);

    let status: StopProgressStatus;
    if (distDiff <= stationToleranceKm) {
      status = 'AT_STATION';
    } else if (
      (!isDescending && currentKm > stop.distanceKm + stationToleranceKm) ||
      (isDescending && currentKm < stop.distanceKm - stationToleranceKm)
    ) {
      status = 'PASSED';
    } else {
      status = 'UPCOMING';
    }

    const appliedDelay = status === 'PASSED' ? 0 : delayMins;
    const estimatedArr =
      stop.arr && res ? formatMinutesToTime(res.arrMinutes + appliedDelay) : null;
    const estimatedDep =
      stop.dep && res ? formatMinutesToTime(res.depMinutes + appliedDelay) : null;

    let etaMinsFromNow: number | null = null;
    if (status === 'AT_STATION') {
      etaMinsFromNow = 0;
    } else if (status === 'UPCOMING' && res) {
      const targetMinutes = (stop.arr !== null ? res.arrMinutes : res.depMinutes) + delayMins;
      etaMinsFromNow = Math.max(0, Math.round(targetMinutes - normalizedSim));
    }

    return {
      stationCode: stop.stationCode,
      distanceKm: stop.distanceKm,
      platform: stop.platform,
      isIntermediate: false,
      scheduledArr: stop.arr,
      scheduledDep: stop.dep,
      estimatedArr,
      estimatedDep,
      haltMins: stop.haltMins,
      status,
      etaMinsFromNow,
    };
  });
}

/**
 * Builds the full corridor-ordered Journey Timeline for `train`, combining main scheduled halt
 * stations with all intermediate passing stations between them from `corridorStations`.
 */
export function computeCorridorJourneyTimeline(
  train: Train,
  corridorStations: Station[],
  currentKm: number,
  delayMins: number,
  simMinutes: number
): StationEta[] {
  const mainEtas = computeStationETAs(train, currentKm, delayMins, simMinutes);
  if (mainEtas.length === 0 || corridorStations.length === 0) {
    return mainEtas;
  }

  const resolved = resolveScheduleTimeline(train.stops);
  const first = resolved[0];
  const last = resolved[resolved.length - 1];
  if (!first || !last) return mainEtas;

  const isDescending = train.direction === 'UP' || last.distanceKm < first.distanceKm;
  const minKm = Math.min(first.distanceKm, last.distanceKm);
  const maxKm = Math.max(first.distanceKm, last.distanceKm);
  const normalizedSim = normalizeSimMinutesForTimeline(resolved, simMinutes);
  const stationToleranceKm = 0.25;

  const mainEtaByCode = new Map<string, StationEta>();
  for (const eta of mainEtas) {
    mainEtaByCode.set(eta.stationCode, eta);
  }

  const orderedRouteStations = corridorStations
    .filter((s) => s.distanceKm >= minKm - 0.01 && s.distanceKm <= maxKm + 0.01)
    .sort((a, b) => (isDescending ? b.distanceKm - a.distanceKm : a.distanceKm - b.distanceKm));

  const timeline: StationEta[] = [];

  for (const station of orderedRouteStations) {
    const mainMatch = mainEtaByCode.get(station.code);
    if (mainMatch) {
      timeline.push({
        ...mainMatch,
        stationName: station.name,
        isIntermediate: false,
      });
      continue;
    }

    // Find bracketing scheduled stops along travel direction to interpolate pass ETA
    let prevStopIdx = 0;
    for (let i = 0; i < resolved.length - 1; i++) {
      const aKm = resolved[i]!.distanceKm;
      const bKm = resolved[i + 1]!.distanceKm;
      const inBracket = isDescending
        ? station.distanceKm <= aKm && station.distanceKm >= bKm
        : station.distanceKm >= aKm && station.distanceKm <= bKm;
      if (inBracket) {
        prevStopIdx = i;
        break;
      }
    }

    const prevRes = resolved[prevStopIdx]!;
    const nextRes = resolved[Math.min(resolved.length - 1, prevStopIdx + 1)]!;
    const legKmSpan = nextRes.distanceKm - prevRes.distanceKm;
    const frac =
      Math.abs(legKmSpan) > 1e-4 ? (station.distanceKm - prevRes.distanceKm) / legKmSpan : 0;
    const scheduledPassMins =
      prevRes.depMinutes + frac * (nextRes.arrMinutes - prevRes.depMinutes);

    const distDiff = Math.abs(currentKm - station.distanceKm);
    let status: StopProgressStatus;
    if (distDiff <= stationToleranceKm) {
      status = 'AT_STATION';
    } else if (
      (!isDescending && currentKm > station.distanceKm + stationToleranceKm) ||
      (isDescending && currentKm < station.distanceKm - stationToleranceKm)
    ) {
      status = 'PASSED';
    } else {
      status = 'UPCOMING';
    }

    const appliedDelay = status === 'PASSED' ? 0 : delayMins;
    const estimatedPass = formatMinutesToTime(scheduledPassMins + appliedDelay);
    const etaMinsFromNow =
      status === 'AT_STATION'
        ? 0
        : status === 'UPCOMING'
          ? Math.max(0, Math.round(scheduledPassMins + delayMins - normalizedSim))
          : null;

    timeline.push({
      stationCode: station.code,
      stationName: station.name,
      distanceKm: station.distanceKm,
      isIntermediate: true,
      scheduledArr: formatMinutesToTime(scheduledPassMins),
      scheduledDep: null,
      estimatedArr: estimatedPass,
      estimatedDep: null,
      haltMins: 0,
      status,
      etaMinsFromNow,
    });
  }

  return timeline;
}

export interface StationClearanceAudit {
  stationCode: string;
  minTrackToDeckEdgeClearance: number;
  minTrainEnvelopeClearance: number;
  hasValidThroat: boolean;
  overlapsNeighbor: boolean;
  passed: boolean;
}

/**
 * Audits every station across any corridor dataset to guarantee tracks & train envelopes stay
 * strictly outside platform deck bounds and neighbor station aprons/throats never collide.
 */
export function auditCorridorStationClearances(
  stations: Station[],
  totalDistanceKm: number,
  trainEnvelopeHalfWidth: number = TRAIN_ENVELOPE_HALF_WIDTH,
  deckWidth: number = PLATFORM_DECK_WIDTH
): StationClearanceAudit[] {
  const sorted = [...stations].sort((a, b) => a.distanceKm - b.distanceKm);
  const layouts = sorted.map((s) => computeStationTrackLayout(s, totalDistanceKm, sorted));
  const deckHalfWidth = deckWidth * 0.5;

  return layouts.map((layout, idx) => {
    let minTrackToDeckEdgeClearance = Infinity;
    for (const slot of layout.platformTracks) {
      for (const deckOffset of layout.deckOffsets) {
        const edgeGap = Math.abs(slot.trackOffset - deckOffset) - deckHalfWidth;
        if (edgeGap < minTrackToDeckEdgeClearance) {
          minTrackToDeckEdgeClearance = edgeGap;
        }
      }
    }

    const minTrainEnvelopeClearance = minTrackToDeckEdgeClearance - trainEnvelopeHalfWidth;
    const isStartTerminus = layout.terminusEnd === 'START' || layout.stationKm <= 0.5;
    const isEndTerminus = layout.terminusEnd === 'END' || layout.stationKm >= totalDistanceKm - 0.5;
    const hasOrderedBounds =
      layout.entryStartKm <= layout.entryEndKm &&
      layout.entryEndKm < layout.exitStartKm &&
      layout.exitStartKm <= layout.exitEndKm;
    const hasValidThroat = !layout.isMultiPlatform
      ? hasOrderedBounds
      : hasOrderedBounds &&
        (isStartTerminus || layout.entryEndKm - layout.entryStartKm > 0.25) &&
        (isEndTerminus || layout.exitEndKm - layout.exitStartKm > 0.25);

    const prevLayout = idx > 0 ? layouts[idx - 1]! : null;
    const nextLayout = idx < layouts.length - 1 ? layouts[idx + 1]! : null;
    const overlapsNeighbor =
      (prevLayout !== null && prevLayout.exitEndKm > layout.entryStartKm + 1e-4) ||
      (nextLayout !== null && layout.exitEndKm > nextLayout.entryStartKm + 1e-4);

    return {
      stationCode: layout.stationCode,
      minTrackToDeckEdgeClearance,
      minTrainEnvelopeClearance,
      hasValidThroat,
      overlapsNeighbor,
      passed:
        hasValidThroat &&
        !overlapsNeighbor &&
        minTrainEnvelopeClearance > 0.05,
    };
  });
}

export interface StationThroatSmoothness {
  stationCode: string;
  entryThroatKm: number;
  exitThroatKm: number;
  maxLadderAngleDeg: number;
  maxCrossoverAngleDeg: number;
}

/**
 * Computes turnout throat lengths and maximum lateral flare angles (in degrees, world units)
 * across every multi-platform station in a corridor.
 */
export function auditStationThroatSmoothness(
  stations: Station[],
  totalDistanceKm: number
): StationThroatSmoothness[] {
  const sorted = [...stations].sort((a, b) => a.distanceKm - b.distanceKm);
  const results: StationThroatSmoothness[] = [];
  const stepKm = 0.05;
  const stepWorld = stepKm / KM_PER_WORLD_UNIT;

  for (const s of sorted) {
    const layout = computeStationTrackLayout(s, totalDistanceKm, sorted);
    if (!layout.isMultiPlatform) continue;

    let maxLadderSlope = 0;
    let maxCrossSlope = 0;
    const firstWin = getLadderSwitchWindow(layout, 1);

    for (const slot of layout.platformTracks) {
      const startOff = slot.side * DEFAULT_TRACK_HALF_SPACING;
      if (layout.entryEndKm > layout.entryStartKm) {
        let prev = evaluateTurnoutLateralAtKm(layout, slot.platformNumber, layout.entryStartKm, startOff, slot.trackOffset);
        for (let km = layout.entryStartKm + stepKm; km <= layout.entryEndKm + 1e-6; km += stepKm) {
          const cur = evaluateTurnoutLateralAtKm(layout, slot.platformNumber, Math.min(km, layout.entryEndKm), startOff, slot.trackOffset);
          const slope = Math.abs(cur - prev) / stepWorld;
          if (km <= firstWin.entryCrossoverEndKm) {
            maxCrossSlope = Math.max(maxCrossSlope, slope);
          } else {
            maxLadderSlope = Math.max(maxLadderSlope, slope);
          }
          prev = cur;
        }
      }
      if (layout.exitEndKm > layout.exitStartKm) {
        let prev = evaluateTurnoutLateralAtKm(layout, slot.platformNumber, layout.exitStartKm, startOff, slot.trackOffset);
        for (let km = layout.exitStartKm + stepKm; km <= layout.exitEndKm + 1e-6; km += stepKm) {
          const cur = evaluateTurnoutLateralAtKm(layout, slot.platformNumber, Math.min(km, layout.exitEndKm), startOff, slot.trackOffset);
          const slope = Math.abs(cur - prev) / stepWorld;
          if (km >= firstWin.exitCrossoverStartKm) {
            maxCrossSlope = Math.max(maxCrossSlope, slope);
          } else {
            maxLadderSlope = Math.max(maxLadderSlope, slope);
          }
          prev = cur;
        }
      }
    }

    results.push({
      stationCode: layout.stationCode,
      entryThroatKm: Number((layout.entryEndKm - layout.entryStartKm).toFixed(3)),
      exitThroatKm: Number((layout.exitEndKm - layout.exitStartKm).toFixed(3)),
      maxLadderAngleDeg: Number(((Math.atan(maxLadderSlope) * 180) / Math.PI).toFixed(2)),
      maxCrossoverAngleDeg: Number(((Math.atan(maxCrossSlope) * 180) / Math.PI).toFixed(2)),
    });
  }

  return results;
}
