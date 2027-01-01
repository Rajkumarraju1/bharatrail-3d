import { Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import {
  type MutableRefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import {
  DEFAULT_BERTH_FOULING_MARGIN_KM,
  computeStationBerthLimits,
  resolveStationViewThroatExclusions,
} from '../engine/platformConflict';
import {
  DEFAULT_TRACK_HALF_SPACING,
  buildCorridorCurve,
  computeStationTrackLayout,
  computeTerminusReversingConnectors,
  computeTrainTrackOffset,
  kmToProgress,
  type TerminusReversingConnector,
} from '../engine/routeMath';
import { isLatLngInsideIndiaMainland } from './IndiaMap';
import {
  COACH_BODY_UNSCALED_LEN,
  COACH_LONGITUDINAL_SCALE,
  COACH_SCENE_HALF_LEN,
  COACH_SCENE_LENGTH_WU,
  type CabinFurnitureKind,
  type CoachClassType,
  type CoachShellVariant,
  INTERIOR_WINDOW_BAYS,
  LOCOMOTIVE_REAL_LENGTH_M,
  LOCOMOTIVE_SCENE_HALF_LEN,
  LOCOMOTIVE_TO_COACH_LENGTH_RATIO,
  type SeatSpec,
  buildSeatsForCoach,
  buildTrainConsistUnits,
  getCoachExteriorStyle,
} from '../engine/coachLayout';
import { finalizeGeometry, mergeAndDispose } from './geometryUtils';
import type {
  Corridor,
  Station,
  StationTrackLayout,
  Train,
  TrainCategory,
  TrainTelemetry,
} from '../types/railway';
import type { CameraMode } from './CameraRig';

export interface TrainPose {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  lateral: THREE.Vector3;
}

export interface SeatCameraPose {
  eyePosition: THREE.Vector3;
  lookTarget: THREE.Vector3;
  forwardTangent: THREE.Vector3;
}

export type TrainBadgeLodTier = 'FULL' | 'COMPACT' | 'SELECTED_ONLY' | 'HIDDEN';

export const TRAIN_BADGE_LOD_THRESHOLDS = {
  compactMinAltitude: 65,
  selectedOnlyMinAltitude: 260,
  hiddenMinAltitude: 2200,
} as const;

export function computeTrainBadgeLodTier(altitude: number): TrainBadgeLodTier {
  if (!Number.isFinite(altitude) || altitude < TRAIN_BADGE_LOD_THRESHOLDS.compactMinAltitude) {
    return 'FULL';
  }
  if (altitude < TRAIN_BADGE_LOD_THRESHOLDS.selectedOnlyMinAltitude) {
    return 'COMPACT';
  }
  if (altitude < TRAIN_BADGE_LOD_THRESHOLDS.hiddenMinAltitude) {
    return 'SELECTED_ONLY';
  }
  return 'HIDDEN';
}

export function shouldRenderTrainBadge(tier: TrainBadgeLodTier, isSelected: boolean): boolean {
  if (tier === 'HIDDEN') return false;
  if (tier === 'SELECTED_ONLY') return isSelected;
  return true;
}

export const MIN_BADGE_SEPARATION_WU = 2.8;
export const COMPACT_BADGE_SEPARATION_WU = 5.8;

export type DeclutteredBadgeMode = 'NORMAL' | 'COMPACT' | 'HIDDEN';

export interface DeclutteredBadgeDecision {
  hiddenMask: number;
  compactMask: number;
}

/**
 * Determines which corridor trains should visibly render in the 3D scene as an integer bitmask:
 * - Selected, non-HALTED (running/delayed), and mid-corridor trains are always visible.
 * - At corridor termini (0 or totalDistanceKm), hides completed/excess idle HALTED rakes so only
 *   at most one active/imminent rake per track side (ODD/EVEN) occupies a terminus unless selected.
 * - At mid-corridor stub termini (e.g. MAS on stitched 12512), also hides already-completed idle
 *   HALTED rakes parked at their own final destination stop unless explicitly selected.
 */
export function computeTerminalTrainVisibilityMask(
  trains: readonly Train[],
  telemetryByTrain: Record<string, TrainTelemetry | undefined>,
  stations: readonly Station[],
  assignedPlatformsByTrain: Record<string, Record<string, number>> | undefined,
  totalDistanceKm: number,
  selectedTrainNumber: string | null
): number {
  let mask = 0;
  const startTerminal = stations[0];
  const endTerminal = stations[stations.length - 1];
  const terminalToleranceKm = 0.35;

  const midTerminusByCode = new Map<string, Station>();
  for (let s = 0; s < stations.length; s++) {
    const st = stations[s]!;
    if (
      st.distanceKm > terminalToleranceKm &&
      st.distanceKm < totalDistanceKm - terminalToleranceKm &&
      (st.isTerminus || st.terminusEnd === 'START' || st.terminusEnd === 'END')
    ) {
      midTerminusByCode.set(st.code, st);
    }
  }

  // Group non-selected HALTED trains parked at START / END termini by track side (ODD vs EVEN)
  const startOdd: number[] = [];
  const startEven: number[] = [];
  const endOdd: number[] = [];
  const endEven: number[] = [];

  for (let i = 0; i < trains.length && i < 30; i++) {
    const train = trains[i]!;
    const tel = telemetryByTrain[train.trainNumber];
    const isSelected = train.trainNumber === selectedTrainNumber;
    const km = tel?.currentKm ?? train.stops[0]?.distanceKm ?? 0;
    const status = tel?.status ?? 'HALTED';

    const atStart = km <= terminalToleranceKm;
    const atEnd = km >= totalDistanceKm - terminalToleranceKm;

    if (isSelected || status !== 'HALTED') {
      mask |= 1 << i;
      continue;
    }

    if (!atStart && !atEnd) {
      const firstStop = train.stops[0];
      const lastStop = train.stops[train.stops.length - 1];
      const isCompletedAtMidTerminus =
        train.stops.length >= 2 &&
        lastStop !== undefined &&
        firstStop !== undefined &&
        lastStop.stationCode !== firstStop.stationCode &&
        midTerminusByCode.has(lastStop.stationCode) &&
        Math.abs(km - lastStop.distanceKm) <= terminalToleranceKm;
      if (isCompletedAtMidTerminus) {
        continue;
      }
      mask |= 1 << i;
      continue;
    }

    const isCompletedAtDest =
      (train.direction === 'DOWN' && atEnd) || (train.direction === 'UP' && atStart);
    // Hide already-completed rakes stabled at termini off-corridor unless explicitly selected
    if (isCompletedAtDest) {
      continue;
    }

    const termCode = atStart ? startTerminal?.code : endTerminal?.code;
    const stopPf = termCode ? train.stops.find((s) => s.stationCode === termCode)?.platform : undefined;
    const pf =
      (termCode ? assignedPlatformsByTrain?.[train.trainNumber]?.[termCode] : undefined) ??
      stopPf ??
      (train.direction === 'DOWN' ? 1 : 2);
    const isOdd = pf % 2 === 1;

    if (atStart) {
      (isOdd ? startOdd : startEven).push(i);
    } else {
      (isOdd ? endOdd : endEven).push(i);
    }
  }

  // Keep at most 1 pre-departure active rake per track side (ODD/EVEN) at each terminus,
  // avoiding slot contention if the selected train already occupies that terminus/side.
  const selIdx = selectedTrainNumber
    ? trains.findIndex((t) => t.trainNumber === selectedTrainNumber)
    : -1;
  let selStartOdd = false;
  let selStartEven = false;
  let selEndOdd = false;
  let selEndEven = false;
  if (selIdx >= 0) {
    const selTrain = trains[selIdx]!;
    const selKm = telemetryByTrain[selTrain.trainNumber]?.currentKm ?? selTrain.stops[0]?.distanceKm ?? 0;
    const selAtStart = selKm <= terminalToleranceKm;
    const selAtEnd = selKm >= totalDistanceKm - terminalToleranceKm;
    if (selAtStart || selAtEnd) {
      const termCode = selAtStart ? startTerminal?.code : endTerminal?.code;
      const stopPf = termCode
        ? selTrain.stops.find((s) => s.stationCode === termCode)?.platform
        : undefined;
      const pf =
        (termCode ? assignedPlatformsByTrain?.[selTrain.trainNumber]?.[termCode] : undefined) ??
        stopPf ??
        (selTrain.direction === 'DOWN' ? 1 : 2);
      if (selAtStart) {
        if (pf % 2 === 1) selStartOdd = true;
        else selStartEven = true;
      } else {
        if (pf % 2 === 1) selEndOdd = true;
        else selEndEven = true;
      }
    }
  }

  const pickFirst = (indices: number[], alreadyOccupiedBySelected: boolean) => {
    if (alreadyOccupiedBySelected || indices.length === 0) return;
    // Prefer higher-priority scheduled category or first listed active slot
    mask |= 1 << indices[0]!;
  };

  pickFirst(startOdd, selStartOdd);
  pickFirst(startEven, selStartEven);
  pickFirst(endOdd, selEndOdd);
  pickFirst(endEven, selEndEven);

  return mask;
}

const _declutterIndices: number[] = [];
const _acceptedX: number[] = [];
const _acceptedZ: number[] = [];

/**
 * Declutters overlapping HTML train badges at close station/turnout proximity with zero heap
 * allocations: selected and active RUNNING trains take priority, nearby parallel badges compact
 * into number-only chips, and overlapping unselected badges within MIN_BADGE_SEPARATION_WU hide.
 */
export function computeDeclutteredTrainBadges(
  trains: readonly Train[],
  poseMap: Record<string, TrainPose | undefined>,
  telemetryByTrain: Record<string, TrainTelemetry | undefined>,
  visibleTrainMask: number,
  badgeLodTier: TrainBadgeLodTier,
  selectedTrainNumber: string | null
): DeclutteredBadgeDecision {
  let hiddenMask = 0;
  let compactMask = 0;

  if (badgeLodTier === 'HIDDEN') {
    for (let i = 0; i < trains.length && i < 30; i++) {
      hiddenMask |= 1 << i;
    }
    return { hiddenMask, compactMask };
  }

  _declutterIndices.length = 0;
  _acceptedX.length = 0;
  _acceptedZ.length = 0;

  for (let i = 0; i < trains.length && i < 30; i++) {
    const train = trains[i]!;
    const isVisible = (visibleTrainMask & (1 << i)) !== 0;
    const isSelected = train.trainNumber === selectedTrainNumber;
    if (!isVisible || !shouldRenderTrainBadge(badgeLodTier, isSelected)) {
      hiddenMask |= 1 << i;
      continue;
    }
    _declutterIndices.push(i);
  }

  // Sort in-place: selected first -> RUNNING -> HALTED -> trainIdx
  _declutterIndices.sort((a, b) => {
    const ta = trains[a]!;
    const tb = trains[b]!;
    const aSel = ta.trainNumber === selectedTrainNumber ? 0 : 1;
    const bSel = tb.trainNumber === selectedTrainNumber ? 0 : 1;
    if (aSel !== bSel) return aSel - bSel;
    const aRun = telemetryByTrain[ta.trainNumber]?.status === 'RUNNING' ? 0 : 1;
    const bRun = telemetryByTrain[tb.trainNumber]?.status === 'RUNNING' ? 0 : 1;
    if (aRun !== bRun) return aRun - bRun;
    return a - b;
  });

  const minSepSq = MIN_BADGE_SEPARATION_WU * MIN_BADGE_SEPARATION_WU;
  const compactSepSq = COMPACT_BADGE_SEPARATION_WU * COMPACT_BADGE_SEPARATION_WU;

  for (let k = 0; k < _declutterIndices.length; k++) {
    const idx = _declutterIndices[k]!;
    const train = trains[idx]!;
    const isSelected = train.trainNumber === selectedTrainNumber;
    const pose = poseMap[train.trainNumber];
    const px = pose?.position.x ?? 0;
    const pz = pose?.position.z ?? 0;

    let minDistSq = Infinity;
    for (let j = 0; j < _acceptedX.length; j++) {
      const dx = px - _acceptedX[j]!;
      const dz = pz - _acceptedZ[j]!;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDistSq) minDistSq = dSq;
    }

    if (!isSelected && minDistSq < minSepSq) {
      hiddenMask |= 1 << idx;
      continue;
    }

    if (!isSelected && minDistSq < compactSepSq) {
      compactMask |= 1 << idx;
    }

    _acceptedX.push(px);
    _acceptedZ.push(pz);
  }

  return { hiddenMask, compactMask };
}

const _projVec = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _toPose = new THREE.Vector3();

/**
 * Returns a bitmask of trains whose `<Html>` badge would render off-screen, behind the camera,
 * too close to a viewport edge (clipping half the pill), or far outside a zoomed-in STATION frame.
 * Zero heap allocations per call.
 */
export function computeOffscreenTrainBadgeMask(
  trains: readonly Train[],
  poseMap: Record<string, TrainPose>,
  visibleMask: number,
  camera: THREE.Camera,
  cameraMode: CameraMode = 'OVERVIEW'
): number {
  let offscreenMask = 0;
  camera.getWorldDirection(_camFwd);
  const maxNdcX = cameraMode === 'STATION' ? 0.84 : 0.96;
  const maxNdcY = cameraMode === 'STATION' ? 0.88 : 0.96;
  const maxStationRadiusSq = 55 * 55;

  for (let i = 0; i < trains.length && i < 30; i++) {
    if ((visibleMask & (1 << i)) === 0) continue;
    const train = trains[i]!;
    const pose = poseMap[train.trainNumber];
    if (!pose) continue;

    _toPose.subVectors(pose.position, camera.position);
    if (_toPose.dot(_camFwd) <= 0.5) {
      offscreenMask |= 1 << i;
      continue;
    }

    if (cameraMode === 'STATION' && _toPose.lengthSq() > maxStationRadiusSq) {
      offscreenMask |= 1 << i;
      continue;
    }

    _projVec.copy(pose.position);
    _projVec.y += 0.6;
    _projVec.project(camera);
    if (
      !Number.isFinite(_projVec.x) ||
      !Number.isFinite(_projVec.y) ||
      Math.abs(_projVec.x) > maxNdcX ||
      Math.abs(_projVec.y) > maxNdcY ||
      _projVec.z < -1 ||
      _projVec.z > 1
    ) {
      offscreenMask |= 1 << i;
    }
  }

  return offscreenMask;
}

const _corridorBoundPt = new THREE.Vector3();

// Placeholder hook for upcoming "Are you inside?" toggle to reveal train km/h badges
const SHOW_ONBOARD_SPEED_IN_BADGES = false;

export interface TrainFleetProps {
  corridor: Corridor;
  stations: Station[];
  trains: Train[];
  telemetryByTrain: Record<string, TrainTelemetry>;
  assignedPlatformsByTrain?: Record<string, Record<string, number>>;
  cameraMode?: CameraMode;
  simSpeed?: number;
  selectedTrainNumber: string | null;
  selectedCoachUnitIdx?: number | null;
  selectedSeatNumber?: number | null;
  showTrainLabels?: boolean;
  onSelectTrain: (trainNumber: string) => void;
  trainPoseMapRef: MutableRefObject<Record<string, TrainPose>>;
  activeSeatPoseRef?: MutableRefObject<SeatCameraPose | null>;
}

/**
 * Corridor <Html> overlays do not inherit Three.js Group `visible={false}` because Drei portals them
 * into DOM; suppress them whenever horizontal rake, interior, or Seat POV mode is active.
 */
export function shouldRenderCorridorHtmlLabels(
  rakeExplorerOpen: boolean,
  rakeInteriorOpen = false,
  rakeSeatPovOpen = false
): boolean {
  return !rakeExplorerOpen && !rakeInteriorOpen && !rakeSeatPovOpen;
}

export interface TrainConsistSpec {
  totalUnits: number;
  isEmu: boolean;
  carSpacingKm: number;
  leadBodyColor: string;
  leadStripeColor: string;
  leadRoofColor: string;
  coachBodyColor: string;
  coachStripeColor: string;
  coachRoofColor: string;
  pantographUnits: number[];
}

export const CAR_SPACING_KM = 0.23;
export const LOCO_COACH_SPACING_KM = CAR_SPACING_KM * (0.5 + 0.5 * LOCOMOTIVE_TO_COACH_LENGTH_RATIO);
export const MIN_INTER_CAR_GAP_WU = 0.07;
export const MIN_COACH_WORLD_SPACING_WU = COACH_SCENE_LENGTH_WU + MIN_INTER_CAR_GAP_WU;
export const MIN_LOCO_COACH_WORLD_SPACING_WU =
  LOCOMOTIVE_SCENE_HALF_LEN + COACH_SCENE_HALF_LEN + MIN_INTER_CAR_GAP_WU;
export const BOGIE_HALF_SPAN_KM = 0.072;
export const LOCO_BOGIE_HALF_SPAN_KM = 0.050;
export const TRAIN_RAIL_ELEVATION = 0.14;
export const PANTOGRAPH_CONTACT_Y = 0.36;
export const LOCOMOTIVE_PRE_SCALE_HALF_LEN =
  COACH_BODY_UNSCALED_LEN * 0.5 * LOCOMOTIVE_TO_COACH_LENGTH_RATIO;
export { LOCOMOTIVE_REAL_LENGTH_M, LOCOMOTIVE_TO_COACH_LENGTH_RATIO };
const WORLD_UP = new THREE.Vector3(0, 1, 0);

export function getTrainConsistSpec(category: TrainCategory): TrainConsistSpec {
  switch (category) {
    case 'Mail/Express':
      return {
        totalUnits: 16,
        isEmu: false,
        carSpacingKm: CAR_SPACING_KM,
        leadBodyColor: '#be123c',
        leadStripeColor: '#fde68a',
        leadRoofColor: '#475569',
        coachBodyColor: '#b91c1c',
        coachStripeColor: '#cbd5e1',
        coachRoofColor: '#64748b',
        pantographUnits: [0],
      };
    case 'Shatabdi':
      return {
        totalUnits: 14,
        isEmu: false,
        carSpacingKm: CAR_SPACING_KM,
        leadBodyColor: '#0284c7',
        leadStripeColor: '#f8fafc',
        leadRoofColor: '#cbd5e1',
        coachBodyColor: '#f1f5f9',
        coachStripeColor: '#0284c7',
        coachRoofColor: '#cbd5e1',
        pantographUnits: [0],
      };
    case 'Vande Bharat':
      return {
        totalUnits: 16,
        isEmu: true,
        carSpacingKm: CAR_SPACING_KM,
        leadBodyColor: '#f8fafc',
        leadStripeColor: '#0284c7',
        leadRoofColor: '#e2e8f0',
        coachBodyColor: '#f8fafc',
        coachStripeColor: '#0284c7',
        coachRoofColor: '#e2e8f0',
        pantographUnits: [2, 6, 9, 13],
      };
    case 'Intercity':
    default:
      return {
        totalUnits: 13,
        isEmu: false,
        carSpacingKm: CAR_SPACING_KM,
        leadBodyColor: '#0f766e',
        leadStripeColor: '#bae6fd',
        leadRoofColor: '#475569',
        coachBodyColor: '#0d9488',
        coachStripeColor: '#e2e8f0',
        coachRoofColor: '#94a3b8',
        pantographUnits: [0],
      };
  }
}

// Scratch objects reused inside useFrame to guarantee zero per-frame allocations
const _pos = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _lat = new THREE.Vector3();
const _look = new THREE.Vector3();
const _aheadPos = new THREE.Vector3();
const _aheadTan = new THREE.Vector3();
const _aheadLat = new THREE.Vector3();
const _frontPos = new THREE.Vector3();
const _rearPos = new THREE.Vector3();
const _prevPos = new THREE.Vector3();
const _prevTan = new THREE.Vector3();
const _gPos = new THREE.Vector3();
const _gRear = new THREE.Vector3();
const _gFront = new THREE.Vector3();
const _badgePos = new THREE.Vector3();
const _badgeScale = new THREE.Vector3();
const _badgeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _badgeQuat = new THREE.Quaternion();
const _badgeLocalMat = new THREE.Matrix4();
const _badgeWorldMat = new THREE.Matrix4();
const _badgeColor = new THREE.Color();

export const MAX_SEAT_BADGES = 36;
export const SEAT_ATLAS_COLS = 6;
export const SEAT_ATLAS_ROWS = 6;

export function computeSeatBadgeUvOffset(slotIndex: number): [number, number] {
  const clamped = Math.max(0, Math.min(MAX_SEAT_BADGES - 1, slotIndex));
  const col = clamped % SEAT_ATLAS_COLS;
  const row = Math.floor(clamped / SEAT_ATLAS_COLS);
  return [col / SEAT_ATLAS_COLS, 1 - (row + 1) / SEAT_ATLAS_ROWS];
}

/**
 * Generates a crisp 6x6 CanvasTexture atlas containing numbered berth/seat plates
 * (e.g., "1 LB", "2 MB", "3 UB", "5 SL", "6 SU", "1 W") for an entire coach class.
 */
export function createSeatNumberAtlasTexture(seats: readonly SeatSpec[]): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    const empty = new THREE.DataTexture(new Uint8Array([15, 23, 42, 255]), 1, 1);
    empty.needsUpdate = true;
    return empty as unknown as THREE.CanvasTexture;
  }

  const cellSize = 128;
  const canvas = document.createElement('canvas');
  canvas.width = cellSize * SEAT_ATLAS_COLS;
  canvas.height = cellSize * SEAT_ATLAS_ROWS;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const count = Math.min(MAX_SEAT_BADGES, seats.length);
    for (let i = 0; i < count; i++) {
      const seat = seats[i]!;
      const col = i % SEAT_ATLAS_COLS;
      const row = Math.floor(i / SEAT_ATLAS_COLS);
      const x = col * cellSize;
      const y = row * cellSize;

      // Clean dark metallic plate body + subtle bevel border
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(x + 4, y + 8, cellSize - 8, cellSize - 16);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 4;
      ctx.strokeRect(x + 6, y + 10, cellSize - 12, cellSize - 20);

      // Left accent bar color-coded by berth/seat type
      const accent =
        seat.berthTypeCode === 'LB' || seat.berthTypeCode === 'SL'
          ? '#22d3ee'
          : seat.berthTypeCode === 'MB'
            ? '#fbbf24'
            : seat.berthTypeCode === 'UB' || seat.berthTypeCode === 'SU'
              ? '#c084fc'
              : seat.berthTypeCode === 'W'
                ? '#38bdf8'
                : '#94a3b8';
      ctx.fillStyle = accent;
      ctx.fillRect(x + 8, y + 12, 10, cellSize - 24);

      // Large crisp seat / berth number
      ctx.fillStyle = '#f8fafc';
      ctx.font = '900 48px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(seat.seatNumber), x + 70, y + 48);

      // Crisp berth / seat type code pill (LB, MB, UB, SL, SU, W, M, A)
      ctx.fillStyle = accent;
      ctx.font = '800 30px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(seat.berthTypeCode, x + 70, y + 92);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Updates InstancedBufferAttribute UV offsets & instance colors outside useFrame
 * when the active coach or selected seat changes (zero per-frame allocations).
 */
export function updateSeatBadgeMeshAppearance(
  geo: THREE.BufferGeometry,
  mesh: THREE.InstancedMesh | null,
  seats: readonly SeatSpec[],
  selectedSeatNumber: number | null
): void {
  const uvAttr = geo.getAttribute('aUvCell') as THREE.InstancedBufferAttribute | undefined;
  const count = Math.min(MAX_SEAT_BADGES, seats.length);
  if (uvAttr) {
    for (let i = 0; i < count; i++) {
      const [uOff, vOff] = computeSeatBadgeUvOffset(i);
      uvAttr.setXY(i, uOff, vOff);
    }
    uvAttr.needsUpdate = true;
  }
  if (mesh) {
    for (let i = 0; i < count; i++) {
      const isSelected = seats[i]?.seatNumber === selectedSeatNumber;
      _badgeColor.set(isSelected ? '#fde047' : '#ffffff');
      mesh.setColorAt(i, _badgeColor);
    }
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
  }
}
const _seatWorldPos = new THREE.Vector3();
const _eyeWorldPos = new THREE.Vector3();
const _lookWorldPos = new THREE.Vector3();
const _dummy = new THREE.Object3D();
const _hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

export interface MidTerminusStopBound {
  stationCode: string;
  terminusEnd: 'START' | 'END';
  deadEndKm: number;
  bayStartKm: number;
  bayEndKm: number;
  gapMinKm: number;
  gapMaxKm: number;
}

/**
 * Extracts mid-corridor stub-end terminus clamping bounds from precomputed station track layouts
 * and C1 reversing-throat connectors so trains never cross concourse buffer stops or straddle
 * dead-end discontinuities.
 */
export function buildMidTerminusStopBounds(
  stationLayouts: readonly StationTrackLayout[],
  reversingConnectors: readonly TerminusReversingConnector[],
  totalDistanceKm: number
): MidTerminusStopBound[] {
  if (stationLayouts.length === 0 || totalDistanceKm <= 1) return [];
  const connectorByCode = new Map<string, TerminusReversingConnector>();
  for (let i = 0; i < reversingConnectors.length; i++) {
    const conn = reversingConnectors[i]!;
    connectorByCode.set(conn.stationCode, conn);
  }

  const bounds: MidTerminusStopBound[] = [];
  for (let i = 0; i < stationLayouts.length; i++) {
    const layout = stationLayouts[i]!;
    if (layout.stationKm <= 0.5 || layout.stationKm >= totalDistanceKm - 0.5) continue;
    const isStart = layout.entryStartKm === layout.entryEndKm && layout.terminusEnd === 'START';
    const isEnd = layout.exitStartKm === layout.exitEndKm && layout.terminusEnd === 'END';
    if (!isStart && !isEnd) continue;

    const deadEndKm = isStart ? layout.entryEndKm : layout.exitStartKm;
    const conn = connectorByCode.get(layout.stationCode);
    bounds.push({
      stationCode: layout.stationCode,
      terminusEnd: isStart ? 'START' : 'END',
      deadEndKm,
      bayStartKm: layout.entryEndKm,
      bayEndKm: layout.exitStartKm,
      gapMinKm: conn ? conn.gap.minKm : deadEndKm,
      gapMaxKm: conn ? conn.gap.maxKm : deadEndKm,
    });
  }
  return bounds;
}

function findReversingConnectorForKm(
  km: number,
  reversingConnectors?: readonly TerminusReversingConnector[]
): TerminusReversingConnector | null {
  if (!reversingConnectors || reversingConnectors.length === 0) return null;
  for (let i = 0; i < reversingConnectors.length; i++) {
    const conn = reversingConnectors[i]!;
    if (km > conn.gap.minKm + 1e-4 && km < conn.gap.maxKm - 1e-4) {
      return conn;
    }
  }
  return null;
}

function computeSamplePointInto(
  curve: THREE.CatmullRomCurve3,
  train: Train,
  stations: Station[],
  km: number,
  totalDistanceKm: number,
  outPos: THREE.Vector3,
  outTan: THREE.Vector3,
  outLat: THREE.Vector3,
  platformOverridesByStation?: Record<string, number>,
  reversingConnectors?: readonly TerminusReversingConnector[]
): void {
  const conn = findReversingConnectorForKm(km, reversingConnectors);
  if (conn !== null) {
    const span = Math.max(1e-6, conn.gap.maxKm - conn.gap.minKm);
    const rawU =
      conn.terminusEnd === 'END'
        ? (km - conn.gap.minKm) / span
        : (conn.gap.maxKm - km) / span;
    const u = Math.min(1, Math.max(0, rawU));
    conn.curve.getPointAt(u, outPos);
    conn.curve.getTangentAt(u, outTan).normalize();
    if (conn.terminusEnd === 'START') {
      outTan.negate();
    }

    outLat.crossVectors(outTan, WORLD_UP);
    if (outLat.lengthSq() < 1e-6) {
      outLat.set(0, 0, 1);
    } else {
      outLat.normalize();
    }

    const offset =
      train.direction === 'DOWN' ? -DEFAULT_TRACK_HALF_SPACING : DEFAULT_TRACK_HALF_SPACING;
    outPos.addScaledVector(outLat, offset);
    outPos.y += TRAIN_RAIL_ELEVATION;

    if (train.direction === 'UP') {
      outTan.negate();
    }
    return;
  }

  const u = kmToProgress(km, totalDistanceKm);
  curve.getPointAt(u, outPos);
  curve.getTangentAt(u, outTan).normalize();

  outLat.crossVectors(outTan, WORLD_UP);
  if (outLat.lengthSq() < 1e-6) {
    outLat.set(0, 0, 1);
  } else {
    outLat.normalize();
  }

  const offset = computeTrainTrackOffset(
    train,
    stations,
    km,
    totalDistanceKm,
    platformOverridesByStation
  );
  outPos.addScaledVector(outLat, offset);
  outPos.y += TRAIN_RAIL_ELEVATION;

  if (train.direction === 'UP') {
    outTan.negate();
  }
}

/**
 * Computes articulated bogie-to-bogie car pose: samples both front and rear bogies
 * on the active track/turnout curve and aligns the car body to their midpoint and chord
 * so compartments track switches smoothly without shearing.
 */
export function computeTrackPoseInto(
  curve: THREE.CatmullRomCurve3,
  train: Train,
  stations: Station[],
  km: number,
  totalDistanceKm: number,
  outPos: THREE.Vector3,
  outTan: THREE.Vector3,
  outLat: THREE.Vector3,
  halfSpanKm: number = BOGIE_HALF_SPAN_KM,
  platformOverridesByStation?: Record<string, number>,
  reversingConnectors?: readonly TerminusReversingConnector[]
): void {
  const dirSign = train.direction === 'DOWN' ? 1 : -1;
  const clampedKm = Math.min(totalDistanceKm, Math.max(0, km));

  let minBound = 0;
  let maxBound = totalDistanceKm;
  if (reversingConnectors && reversingConnectors.length > 0) {
    const activeConn = findReversingConnectorForKm(clampedKm, reversingConnectors);
    if (activeConn !== null) {
      if (activeConn.terminusEnd === 'START') {
        maxBound = Math.min(maxBound, activeConn.gap.maxKm - 2e-4);
      } else {
        minBound = Math.max(minBound, activeConn.gap.minKm + 2e-4);
      }
    } else {
      for (let i = 0; i < reversingConnectors.length; i++) {
        const c = reversingConnectors[i]!;
        if (c.terminusEnd === 'START' && clampedKm >= c.gap.maxKm - 1e-4) {
          minBound = Math.max(minBound, c.gap.maxKm);
        } else if (c.terminusEnd === 'END' && clampedKm <= c.gap.minKm + 1e-4) {
          maxBound = Math.min(maxBound, c.gap.minKm);
        }
      }
    }
  }

  const kmFront = Math.min(maxBound, Math.max(minBound, clampedKm + dirSign * halfSpanKm));
  const kmRear = Math.min(maxBound, Math.max(minBound, clampedKm - dirSign * halfSpanKm));

  computeSamplePointInto(
    curve,
    train,
    stations,
    kmFront,
    totalDistanceKm,
    _frontPos,
    outTan,
    outLat,
    platformOverridesByStation,
    reversingConnectors
  );
  computeSamplePointInto(
    curve,
    train,
    stations,
    kmRear,
    totalDistanceKm,
    _rearPos,
    _aheadTan,
    _aheadLat,
    platformOverridesByStation,
    reversingConnectors
  );

  outPos.addVectors(_frontPos, _rearPos).multiplyScalar(0.5);
  _aheadPos.subVectors(_frontPos, _rearPos);
  if (_aheadPos.lengthSq() > 1e-8) {
    outTan.copy(_aheadPos).normalize();
    outLat.crossVectors(outTan, WORLD_UP);
    if (outLat.lengthSq() < 1e-6) {
      outLat.set(0, 0, 1);
    } else {
      outLat.normalize();
    }
  }
}

/**
 * Advances one coupled car behind `prevPos` (`prevKm`) while compensating for local
 * S-curve turnout arc-length stretching so adjacent cars stay locked at `worldCarSpacing`.
 */
export function advanceCoupledUnitKm(
  curve: THREE.CatmullRomCurve3,
  train: Train,
  stations: Station[],
  prevKm: number,
  prevPos: THREE.Vector3,
  carSpacingKm: number,
  worldCarSpacing: number,
  totalDistanceKm: number,
  platformOverridesByStation?: Record<string, number>,
  reversingConnectors?: readonly TerminusReversingConnector[],
  minClampKm: number = 0,
  maxClampKm: number = totalDistanceKm
): number {
  const dirSign = train.direction === 'DOWN' ? 1 : -1;
  let loKm = Math.max(0, minClampKm);
  let hiKm = Math.min(totalDistanceKm, maxClampKm);
  if (reversingConnectors && reversingConnectors.length > 0) {
    const activeConn = findReversingConnectorForKm(prevKm, reversingConnectors);
    if (activeConn !== null) {
      if (activeConn.terminusEnd === 'START') {
        hiKm = Math.min(hiKm, activeConn.gap.maxKm - 2e-4);
      } else {
        loKm = Math.max(loKm, activeConn.gap.minKm + 2e-4);
      }
    } else {
      for (let i = 0; i < reversingConnectors.length; i++) {
        const c = reversingConnectors[i]!;
        if (c.terminusEnd === 'START' && prevKm >= c.gap.maxKm - 1e-4) {
          loKm = Math.max(loKm, c.gap.maxKm);
        } else if (c.terminusEnd === 'END' && prevKm <= c.gap.minKm + 1e-4) {
          hiKm = Math.min(hiKm, c.gap.minKm);
        }
      }
    }
  }
  if (loKm > hiKm) {
    loKm = 0;
    hiKm = totalDistanceKm;
  }

  let kmStep = carSpacingKm;
  for (let iter = 0; iter < 2; iter++) {
    const trialKm = Math.min(hiKm, Math.max(loKm, prevKm - dirSign * kmStep));
    computeSamplePointInto(
      curve,
      train,
      stations,
      trialKm,
      totalDistanceKm,
      _aheadPos,
      _aheadTan,
      _aheadLat,
      platformOverridesByStation,
      reversingConnectors
    );
    const dist = _aheadPos.distanceTo(prevPos);
    if (dist <= 1e-4) {
      return trialKm;
    }
    const ratio = Math.min(1.45, Math.max(0.55, worldCarSpacing / dist));
    kmStep = Math.min(carSpacingKm * 1.45, Math.max(carSpacingKm * 0.55, kmStep * ratio));
  }
  return Math.min(hiKm, Math.max(loKm, prevKm - dirSign * kmStep));
}

export function clampFrameDelta(rawDelta: number, maxStep = 0.05): number {
  if (!Number.isFinite(rawDelta) || rawDelta <= 0) return 0;
  return Math.min(rawDelta, maxStep);
}

/**
 * Advances a train's sub-frame render position smoothly every 60/120Hz frame using
 * instantaneous velocity extrapolation plus frame-rate-independent exponential damping
 * toward telemetry targets, preventing backward jerks or stalls at 110–130+ km/h.
 */
export function advanceSmoothRenderKm(
  currentRenderKm: number | undefined,
  targetKm: number,
  speedKmph: number,
  direction: Train['direction'],
  simSpeed: number,
  dtSec: number,
  totalDistanceKm: number
): number {
  const clampedTarget = Math.min(totalDistanceKm, Math.max(0, targetKm));
  if (
    currentRenderKm === undefined ||
    !Number.isFinite(currentRenderKm) ||
    Math.abs(clampedTarget - currentRenderKm) > 4
  ) {
    return clampedTarget;
  }

  const dirSign = direction === 'DOWN' ? 1 : -1;
  const velStepKm =
    simSpeed > 0 && speedKmph > 0 ? dirSign * (speedKmph / 3600) * simSpeed * dtSec : 0;
  const predictedKm = currentRenderKm + velStepKm;
  const err = clampedTarget - predictedKm;

  // Allow ~45ms telemetry update window of deadband while cruising so 30Hz updates never pull backward
  const deadband = Math.max(Math.abs(velStepKm) * 2.6, 0.0004);
  const excess =
    Math.abs(err) <= deadband ? 0 : Math.sign(err) * (Math.abs(err) - deadband);
  const correctionAlpha = 1 - Math.exp(-8 * Math.max(0, dtSec));
  let correction = excess * correctionAlpha;

  // When cruising forward within normal lag, softly trim speed instead of braking into a backward jerk
  const absVel = Math.abs(velStepKm);
  if (absVel > 0 && dirSign * correction < 0 && Math.abs(err) <= Math.max(0.5, absVel * 14)) {
    const minSignedCorrection = -0.28 * absVel;
    correction = dirSign * Math.max(minSignedCorrection, dirSign * correction);
  }

  const nextKm = predictedKm + correction;
  return Math.min(totalDistanceKm, Math.max(0, nextKm));
}

export function mapConsistLeadKm(
  rawLeadKm: number,
  totalUnits: number,
  carSpacingKm: number,
  direction: Train['direction'],
  totalDistanceKm: number,
  wuPerKm?: number,
  midTerminusBounds?: readonly MidTerminusStopBound[]
): number {
  const consistLengthKm = Math.max(0, totalUnits - 1) * carSpacingKm;
  const halfConsistKm = consistLengthKm * 0.5;
  const baseEndMarginKm =
    totalDistanceKm >= 120 ? 0.28 : Math.max(0.06, Math.min(0.28, totalDistanceKm * 0.0015));
  const worldClearanceKm =
    wuPerKm !== undefined && Number.isFinite(wuPerKm) && wuPerKm > 0
      ? (Math.max(COACH_SCENE_HALF_LEN, LOCOMOTIVE_SCENE_HALF_LEN) + 0.14) / wuPerKm + 0.03
      : 0;
  const endMarginKm = Math.max(baseEndMarginKm, worldClearanceKm);
  const minCenterKm = Math.min(totalDistanceKm * 0.5, halfConsistKm + endMarginKm);
  const maxCenterKm = Math.max(
    totalDistanceKm * 0.5,
    totalDistanceKm - halfConsistKm - endMarginKm
  );
  const blendSpanKm = 10;

  const clampedRaw = Math.min(totalDistanceKm, Math.max(0, rawLeadKm));
  let centerKm = clampedRaw;
  if (totalDistanceKm > blendSpanKm * 2) {
    if (clampedRaw < blendSpanKm) {
      centerKm = minCenterKm + (clampedRaw / blendSpanKm) * (blendSpanKm - minCenterKm);
    } else if (clampedRaw > totalDistanceKm - blendSpanKm) {
      const t = (clampedRaw - (totalDistanceKm - blendSpanKm)) / blendSpanKm;
      centerKm = totalDistanceKm - blendSpanKm + t * (maxCenterKm - (totalDistanceKm - blendSpanKm));
    }
  } else {
    const ratio = totalDistanceKm > 0 ? clampedRaw / totalDistanceKm : 0;
    centerKm = minCenterKm + ratio * (maxCenterKm - minCenterKm);
  }

  // Enforce concourse buffer clearance and dead-end seam isolation at every mid-corridor stub terminus
  if (midTerminusBounds && midTerminusBounds.length > 0) {
    const deadEndTolKm = 0.05;
    for (let i = 0; i < midTerminusBounds.length; i++) {
      const b = midTerminusBounds[i]!;
      if (b.terminusEnd === 'START') {
        const bayBlendSpan = Math.max(blendSpanKm, halfConsistKm + endMarginKm + 1.0);
        const bayEndBlendKm = Math.min(totalDistanceKm, b.deadEndKm + bayBlendSpan);
        const minMidCenterKm = Math.min(bayEndBlendKm, b.deadEndKm + halfConsistKm + endMarginKm);
        if (clampedRaw >= b.deadEndKm - deadEndTolKm && clampedRaw < bayEndBlendKm) {
          const span = Math.max(1e-6, bayEndBlendKm - b.deadEndKm);
          const t = Math.min(1, Math.max(0, (clampedRaw - b.deadEndKm) / span));
          centerKm = minMidCenterKm + t * (bayEndBlendKm - minMidCenterKm);
          break;
        }
        if (
          b.deadEndKm - b.gapMinKm > 0.5 &&
          clampedRaw > b.gapMinKm &&
          clampedRaw < b.deadEndKm - deadEndTolKm
        ) {
          const gapMarginKm = Math.min(0.45, Math.max(0.15, halfConsistKm * 0.2));
          const gapBlendSpan = Math.max(blendSpanKm, halfConsistKm + gapMarginKm + 0.5);
          const gapStartBlendKm = Math.max(b.gapMinKm, b.deadEndKm - gapBlendSpan);
          const maxGapCenterKm = Math.max(
            gapStartBlendKm,
            b.deadEndKm - halfConsistKm - gapMarginKm
          );
          if (clampedRaw > gapStartBlendKm) {
            const span = Math.max(1e-6, b.deadEndKm - deadEndTolKm - gapStartBlendKm);
            const t = Math.min(1, Math.max(0, (clampedRaw - gapStartBlendKm) / span));
            centerKm = gapStartBlendKm + t * (maxGapCenterKm - gapStartBlendKm);
          }
          break;
        }
      } else {
        const bayBlendSpan = Math.max(blendSpanKm, halfConsistKm + endMarginKm + 1.0);
        const bayStartBlendKm = Math.max(0, b.deadEndKm - bayBlendSpan);
        const maxMidCenterKm = Math.max(bayStartBlendKm, b.deadEndKm - halfConsistKm - endMarginKm);
        if (clampedRaw > bayStartBlendKm && clampedRaw <= b.deadEndKm + deadEndTolKm) {
          const span = Math.max(1e-6, b.deadEndKm - bayStartBlendKm);
          const t = Math.min(1, Math.max(0, (clampedRaw - bayStartBlendKm) / span));
          centerKm = bayStartBlendKm + t * (maxMidCenterKm - bayStartBlendKm);
          break;
        }
        if (
          b.gapMaxKm - b.deadEndKm > 0.5 &&
          clampedRaw > b.deadEndKm + deadEndTolKm &&
          clampedRaw < b.gapMaxKm
        ) {
          const gapMarginKm = Math.min(0.45, Math.max(0.15, halfConsistKm * 0.2));
          const gapBlendSpan = Math.max(blendSpanKm, halfConsistKm + gapMarginKm + 0.5);
          const gapEndBlendKm = Math.min(b.gapMaxKm, b.deadEndKm + gapBlendSpan);
          const minGapCenterKm = Math.min(
            gapEndBlendKm,
            b.deadEndKm + halfConsistKm + gapMarginKm
          );
          if (clampedRaw < gapEndBlendKm) {
            const span = Math.max(1e-6, gapEndBlendKm - (b.deadEndKm + deadEndTolKm));
            const t = Math.min(1, Math.max(0, (clampedRaw - (b.deadEndKm + deadEndTolKm)) / span));
            centerKm = minGapCenterKm + t * (gapEndBlendKm - minGapCenterKm);
          }
          break;
        }
      }
    }
  }

  const dirSign = direction === 'DOWN' ? 1 : -1;
  return centerKm + dirSign * halfConsistKm;
}

/**
 * Computes minimum world-space center-to-center spacing between adjacent coupled units so
 * compressed wu/km corridors never cause coach bodies to overlap or crush gangways/doors.
 */
export function computeCoupledWorldSpacing(
  carSpacingKm: number,
  wuPerKm: number,
  isLocoToCoachGap: boolean
): number {
  const safeWuPerKm = Number.isFinite(wuPerKm) && wuPerKm > 0 ? wuPerKm : 3.5;
  const minWorldSpacing = isLocoToCoachGap
    ? MIN_LOCO_COACH_WORLD_SPACING_WU
    : MIN_COACH_WORLD_SPACING_WU;
  return Math.max(carSpacingKm * safeWuPerKm, minWorldSpacing);
}

/**
 * Computes the dynamic Z-span length needed for an inter-car gangway collar between two
 * adjacent car end-wall centers so it embeds cleanly into both walls with zero visible gap
 * across corridor projection scales and S-curves.
 */
export function computeGangwaySpanLength(
  rearWallPos: THREE.Vector3,
  frontWallPos: THREE.Vector3,
  embedMarginWu = 0.056
): number {
  return Math.max(0.068, rearWallPos.distanceTo(frontWallPos) + embedMarginWu);
}

/**
 * Computes the maximum consist units (`>= 3`, `<= spec.totalUnits`) that stay strictly inside
 * flat platform limits clear of switch throat fouling points on compressed short corridors
 * without altering protected inter-car spacing rules.
 */
export function computeStationBerthUnitLimit(
  stations: readonly Station[],
  totalDistanceKm: number,
  wuPerKm: number,
  spec: Pick<TrainConsistSpec, 'totalUnits' | 'isEmu' | 'carSpacingKm'>,
  foulingMarginKm: number = DEFAULT_BERTH_FOULING_MARGIN_KM
): number {
  const safeWuPerKm = Number.isFinite(wuPerKm) && wuPerKm > 0 ? wuPerKm : 3.5;
  let minBerthKm = Infinity;
  for (const station of stations) {
    if (station.platforms <= 2) continue;
    const berth = computeStationBerthLimits(station, totalDistanceKm, stations, foulingMarginKm);
    if (berth.berthLengthKm < minBerthKm) {
      minBerthKm = berth.berthLengthKm;
    }
  }
  if (!Number.isFinite(minBerthKm)) return spec.totalUnits;

  const minBerthWu = minBerthKm * safeWuPerKm;
  const unitWorldSpacing = Math.max(spec.carSpacingKm * safeWuPerKm, MIN_COACH_WORLD_SPACING_WU);
  const locoWorldSpacing = spec.isEmu
    ? unitWorldSpacing
    : Math.max(LOCO_COACH_SPACING_KM * safeWuPerKm, MIN_LOCO_COACH_WORLD_SPACING_WU);
  const leadHalf = spec.isEmu ? COACH_SCENE_HALF_LEN : LOCOMOTIVE_SCENE_HALF_LEN;
  const tailHalf = COACH_SCENE_HALF_LEN;
  const fullConsistSpanWu =
    leadHalf + tailHalf + locoWorldSpacing + Math.max(0, spec.totalUnits - 2) * unitWorldSpacing;

  if (fullConsistSpanWu <= minBerthWu + 0.35) {
    return spec.totalUnits;
  }

  const endReserveWu = 0.16;
  const availableCenterSpanWu = Math.max(0, minBerthWu - leadHalf - tailHalf - endReserveWu);
  if (availableCenterSpanWu < locoWorldSpacing) return Math.min(2, spec.totalUnits);
  const extraUnits = Math.floor((availableCenterSpanWu - locoWorldSpacing) / unitWorldSpacing);
  return Math.max(3, Math.min(spec.totalUnits, 2 + extraUnits));
}

/** Builds a smooth lofted Vande Bharat aerodynamic nose hull matching LHB coach section behind the cab. */
function buildLoftedEmuNoseGeometry(): {
  noseGeo: THREE.BufferGeometry;
  stripeGeo: THREE.BufferGeometry;
  windshieldGeo: THREE.BufferGeometry;
} {
  const Z_BACK = -0.202;
  const Z_CAB_START = 0.020;
  const Z_TIP = 0.228;
  const ROOF_SEGS = 8;

  // Profile cross-section parameters at normalized nose coordinate u in [0, 1]
  const evalSection = (u: number, pad = 0) => {
    const wScale = u <= 0 ? 1 : Math.pow(Math.max(0, 1 - Math.pow(u, 2.25)), 0.44);
    const floorY = 0.050 + (u <= 0 ? 0 : 0.018 * Math.pow(u, 2.4));
    const crownY = 0.270 - (u <= 0 ? 0 : 0.174 * Math.pow(u, 1.42));
    const hScale = Math.max(0.05, (crownY - floorY) / 0.220);

    const skirtBotX = 0.092 * wScale + pad;
    const wallX = 0.1035 * wScale + pad;
    const eaveX = 0.091 * wScale + pad;

    const ySkirt = floorY + 0.018 * hScale;
    const yCantrail = floorY + 0.168 * hScale;
    const yEaves = floorY + 0.194 * hScale;

    // 16 CCW XY vertices around perimeter starting at bottom-center (0, floorY)
    const pts: Array<[number, number]> = [
      [0, floorY],
      [skirtBotX, floorY],
      [wallX, ySkirt],
      [wallX, yCantrail],
      [eaveX, yEaves],
    ];
    for (let r = 1; r < ROOF_SEGS; r++) {
      const frac = 1 - (2 * r) / ROOF_SEGS; // +1 -> -1
      const rx = eaveX * frac;
      const ry = yEaves + (crownY - yEaves) * (1 - frac * frac);
      pts.push([rx, ry]);
    }
    pts.push([-eaveX, yEaves], [-wallX, yCantrail], [-wallX, ySkirt], [-skirtBotX, floorY]);
    return { pts, wScale, floorY, ySkirt, yCantrail, yEaves, crownY, wallX, eaveX };
  };

  const zValues = [
    Z_BACK,
    -0.090,
    Z_CAB_START,
    0.048,
    0.076,
    0.104,
    0.132,
    0.158,
    0.180,
    0.198,
    0.212,
    0.221,
    0.226,
  ];
  const rings = zValues.map((z) => {
    const u = z <= Z_CAB_START ? 0 : Math.min(0.99, (z - Z_CAB_START) / (Z_TIP - Z_CAB_START));
    return { z, sec: evalSection(u) };
  });

  const positions: number[] = [];
  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  };

  const ringCount = rings[0]!.sec.pts.length;
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i]!;
    const r1 = rings[i + 1]!;
    for (let k = 0; k < ringCount; k++) {
      const kNext = (k + 1) % ringCount;
      const [ax, ay] = r0.sec.pts[k]!;
      const [bx, by] = r0.sec.pts[kNext]!;
      const [cx, cy] = r1.sec.pts[kNext]!;
      const [dx, dy] = r1.sec.pts[k]!;
      pushTri(ax, ay, r0.z, bx, by, r0.z, cx, cy, r1.z);
      pushTri(ax, ay, r0.z, cx, cy, r1.z, dx, dy, r1.z);
    }
  }

  // Rear bulkhead cap at Z_BACK (facing -Z toward trailing coach)
  const backRing = rings[0]!;
  const backCenterY = (backRing.sec.floorY + backRing.sec.crownY) * 0.5;
  for (let k = 0; k < ringCount; k++) {
    const kNext = (k + 1) % ringCount;
    const [ax, ay] = backRing.sec.pts[k]!;
    const [bx, by] = backRing.sec.pts[kNext]!;
    pushTri(0, backCenterY, backRing.z, bx, by, backRing.z, ax, ay, backRing.z);
  }

  // Rounded front bullet nose cap closing smoothly at Z_TIP
  const frontRing = rings[rings.length - 1]!;
  const noseTipY = (frontRing.sec.floorY + frontRing.sec.crownY) * 0.5 + 0.002;
  for (let k = 0; k < ringCount; k++) {
    const kNext = (k + 1) % ringCount;
    const [ax, ay] = frontRing.sec.pts[k]!;
    const [bx, by] = frontRing.sec.pts[kNext]!;
    pushTri(ax, ay, frontRing.z, bx, by, frontRing.z, 0, noseTipY, Z_TIP);
  }

  const noseGeo = new THREE.BufferGeometry();
  noseGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  noseGeo.computeVertexNormals();
  finalizeGeometry(noseGeo, 'emuNoseGeo');

  // Helper to build a closed 4-corner wrap band hugging a Z slice sequence
  const buildWrapRibbon = (
    sliceZs: number[],
    evalQuad: (z: number, u: number) => Array<[number, number]>,
    label: string
  ): THREE.BufferGeometry => {
    const rPos: number[] = [];
    const quads = sliceZs.map((z) => {
      const u = z <= Z_CAB_START ? 0 : Math.min(0.99, (z - Z_CAB_START) / (Z_TIP - Z_CAB_START));
      return { z, pts: evalQuad(z, u) };
    });
    for (let i = 0; i < quads.length - 1; i++) {
      const q0 = quads[i]!;
      const q1 = quads[i + 1]!;
      for (let k = 0; k < 4; k++) {
        const kn = (k + 1) % 4;
        const [ax, ay] = q0.pts[k]!;
        const [bx, by] = q0.pts[kn]!;
        const [cx, cy] = q1.pts[kn]!;
        const [dx, dy] = q1.pts[k]!;
        rPos.push(ax, ay, q0.z, bx, by, q0.z, cx, cy, q1.z);
        rPos.push(ax, ay, q0.z, cx, cy, q1.z, dx, dy, q1.z);
      }
    }
    const qFirst = quads[0]!;
    const [f0x, f0y] = qFirst.pts[0]!;
    const [f1x, f1y] = qFirst.pts[1]!;
    const [f2x, f2y] = qFirst.pts[2]!;
    const [f3x, f3y] = qFirst.pts[3]!;
    rPos.push(f0x, f0y, qFirst.z, f2x, f2y, qFirst.z, f1x, f1y, qFirst.z);
    rPos.push(f0x, f0y, qFirst.z, f3x, f3y, qFirst.z, f2x, f2y, qFirst.z);
    const qLast = quads[quads.length - 1]!;
    const [l0x, l0y] = qLast.pts[0]!;
    const [l1x, l1y] = qLast.pts[1]!;
    const [l2x, l2y] = qLast.pts[2]!;
    const [l3x, l3y] = qLast.pts[3]!;
    rPos.push(l0x, l0y, qLast.z, l1x, l1y, qLast.z, l2x, l2y, qLast.z);
    rPos.push(l0x, l0y, qLast.z, l2x, l2y, qLast.z, l3x, l3y, qLast.z);

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    g.computeVertexNormals();
    return finalizeGeometry(g, label);
  };

  const stripeParts: THREE.BufferGeometry[] = [];
  // Royal-blue waist beltline wrapping flush around both flanks and nose V-apron
  const waistZs = [Z_BACK, -0.08, Z_CAB_START, 0.075, 0.130, 0.178, 0.212, 0.226];
  stripeParts.push(
    buildWrapRibbon(
      waistZs,
      (z, u) => {
        const s = evalSection(u, 0.0018);
        const noseSweep = u > 0.35 ? Math.pow((u - 0.35) / 0.65, 1.3) * 0.024 : 0;
        const yBot = Math.max(s.floorY + 0.003, 0.098 - noseSweep);
        const yTop = Math.min(s.crownY - 0.004, yBot + (z > 0.19 ? 0.014 : 0.016));
        return [
          [-s.wallX, yBot],
          [s.wallX, yBot],
          [s.wallX, yTop],
          [-s.wallX, yTop],
        ];
      },
      'emuWaistBandGeo'
    )
  );
  // Cantrail pinstripe matching adjacent coaches (y 0.220..0.228 along body & upper cab eaves)
  stripeParts.push(
    buildWrapRibbon(
      [Z_BACK, -0.08, Z_CAB_START, 0.055],
      (_z, u) => {
        const s = evalSection(u, 0.0015);
        const halfW = s.wallX * 0.96;
        const yBot = 0.220 - u * 0.012;
        return [
          [-halfW, yBot],
          [halfW, yBot],
          [halfW, yBot + 0.008],
          [-halfW, yBot + 0.008],
        ];
      },
      'emuCantrailPinGeo'
    )
  );
  const stripeGeo = mergeAndDispose(stripeParts, 'emuNoseStripeGeo');

  // Swept wrap-around cockpit visor + flush side saloon/cab glass ribbon matching passenger coaches
  const windParts: THREE.BufferGeometry[] = [];
  // Swept front cockpit windshield hugging the upper sloped nose rake
  windParts.push(
    buildWrapRibbon(
      [0.068, 0.092, 0.118, 0.144, 0.166],
      (_z, u) => {
        const s = evalSection(u, 0);
        const visorHalfW = s.eaveX * 0.80;
        const topSurfY = s.crownY + 0.002;
        const botSurfY = Math.max(s.floorY + 0.02, topSurfY - 0.028);
        return [
          [-visorHalfW, botSurfY],
          [visorHalfW, botSurfY],
          [visorHalfW * 0.88, topSurfY],
          [-visorHalfW * 0.88, topSurfY],
        ];
      },
      'emuVisorGlassGeo'
    )
  );
  // Side cab & passenger window ribbon matching adjacent coach window band [0.149..0.199]
  windParts.push(
    buildWrapRibbon(
      [-0.186, -0.08, Z_CAB_START, 0.048, 0.072],
      (_z, u) => {
        const s = evalSection(u, 0.0012);
        const yBot = 0.149 * (u <= 0 ? 1 : 0.99);
        const yTop = Math.min(s.yCantrail - 0.006, 0.199);
        return [
          [-s.wallX, yBot],
          [s.wallX, yBot],
          [s.wallX, yTop],
          [-s.wallX, yTop],
        ];
      },
      'emuSideGlassGeo'
    )
  );
  const windshieldGeo = mergeAndDispose(windParts, 'emuWindshieldGeo');

  return { noseGeo, stripeGeo, windshieldGeo };
}

export function createTrainFleetAssets() {
  // Broad-gauge LHB Fiat Y0270S bogie trucks (Y-frame, primary/secondary coil springs, yaw dampers, brake discs) + underframe tanks
  const bogieParts: THREE.BufferGeometry[] = [];
  for (const zBogie of [-0.132, 0.132]) {
    const bolster = new THREE.BoxGeometry(0.15, 0.014, 0.022);
    bolster.translate(0, 0.036, zBogie);
    bogieParts.push(bolster);

    for (const xSide of [-0.068, 0.068]) {
      const sideUpper = new THREE.BoxGeometry(0.013, 0.012, 0.074);
      sideUpper.translate(xSide, 0.028, zBogie);
      const sideLower = new THREE.BoxGeometry(0.011, 0.008, 0.056);
      sideLower.translate(xSide, 0.016, zBogie);
      const secondarySpring = new THREE.CylinderGeometry(0.006, 0.006, 0.016, 8);
      secondarySpring.translate(xSide * 1.03, 0.034, zBogie);
      const yawDamper = new THREE.CylinderGeometry(0.0028, 0.0028, 0.022, 6);
      yawDamper.rotateX(0.45);
      yawDamper.translate(xSide * 1.05, 0.031, zBogie + 0.012);
      bogieParts.push(sideUpper, sideLower, secondarySpring, yawDamper);

      for (const zAxle of [-0.022, 0.022]) {
        const wheel = new THREE.CylinderGeometry(0.017, 0.017, 0.011, 14);
        wheel.rotateZ(Math.PI / 2);
        wheel.translate(xSide * 0.9, 0.017, zBogie + zAxle);
        const brakeDisc = new THREE.CylinderGeometry(0.0115, 0.0115, 0.005, 10);
        brakeDisc.rotateZ(Math.PI / 2);
        brakeDisc.translate(xSide * 0.72, 0.017, zBogie + zAxle);
        const axleBox = new THREE.BoxGeometry(0.011, 0.013, 0.013);
        axleBox.translate(xSide * 1.04, 0.019, zBogie + zAxle);
        const primarySpring = new THREE.CylinderGeometry(0.004, 0.004, 0.011, 8);
        primarySpring.translate(xSide * 1.02, 0.028, zBogie + zAxle);
        bogieParts.push(wheel, brakeDisc, axleBox, primarySpring);
      }
    }
  }
  const eogPowerBox = new THREE.BoxGeometry(0.146, 0.025, 0.066);
  eogPowerBox.translate(0, 0.037, 0);
  const batteryBay = new THREE.BoxGeometry(0.142, 0.022, 0.038);
  batteryBay.translate(0, 0.038, -0.055);
  const brakeManifold = new THREE.BoxGeometry(0.14, 0.02, 0.032);
  brakeManifold.translate(0, 0.039, 0.052);
  bogieParts.push(eogPowerBox, batteryBay, brakeManifold);
  for (const zRet of [-0.082, 0.082]) {
    const bioTank = new THREE.BoxGeometry(0.132, 0.022, 0.02);
    bioTank.translate(0, 0.038, zRet);
    bogieParts.push(bioTank);
  }
  for (const xTank of [-0.064, 0.064]) {
    const airRes = new THREE.CylinderGeometry(0.009, 0.009, 0.072, 10);
    airRes.rotateX(Math.PI / 2);
    airRes.translate(xTank, 0.03, 0.01);
    bogieParts.push(airRes);
  }
  const bogieGeo = mergeAndDispose(bogieParts, 'bogieGeo');

  // Dedicated heavy Co-Co 3-axle locomotive bogies + underframe transformer & reservoir tanks
  const locoHalfLenZ = LOCOMOTIVE_PRE_SCALE_HALF_LEN;
  const locoBodyHalfZ = locoHalfLenZ - 0.014; // ~0.1619 pre-LSCALE body; couplers/buffers reach ±locoHalfLenZ (~20.5m)
  const locoBogieParts: THREE.BufferGeometry[] = [];
  for (const zBogie of [-0.088, 0.088]) {
    const bolster = new THREE.BoxGeometry(0.156, 0.018, 0.028);
    bolster.translate(0, 0.036, zBogie);
    locoBogieParts.push(bolster);

    for (const xSide of [-0.072, 0.072]) {
      const sideUpper = new THREE.BoxGeometry(0.015, 0.016, 0.094);
      sideUpper.translate(xSide, 0.032, zBogie);
      const sideLower = new THREE.BoxGeometry(0.013, 0.01, 0.082);
      sideLower.translate(xSide, 0.017, zBogie);
      locoBogieParts.push(sideUpper, sideLower);

      for (const zAxle of [-0.031, 0, 0.031]) {
        const wheel = new THREE.CylinderGeometry(0.0175, 0.0175, 0.012, 12);
        wheel.rotateZ(Math.PI / 2);
        wheel.translate(xSide * 0.88, 0.0175, zBogie + zAxle);
        const axleBox = new THREE.BoxGeometry(0.012, 0.015, 0.014);
        axleBox.translate(xSide * 1.04, 0.02, zBogie + zAxle);
        const coilSpring = new THREE.CylinderGeometry(0.0045, 0.0045, 0.014, 8);
        coilSpring.translate(xSide * 1.02, 0.031, zBogie + zAxle);
        locoBogieParts.push(wheel, axleBox, coilSpring);
      }
    }
    const sandbox = new THREE.BoxGeometry(0.146, 0.014, 0.016);
    sandbox.translate(0, 0.028, zBogie + (zBogie > 0 ? 0.046 : -0.046));
    locoBogieParts.push(sandbox);
  }
  const mainTransformer = new THREE.BoxGeometry(0.144, 0.036, 0.078);
  mainTransformer.translate(0, 0.037, 0);
  locoBogieParts.push(mainTransformer);
  for (const xTank of [-0.068, 0.068]) {
    const airTank = new THREE.CylinderGeometry(0.011, 0.011, 0.068, 10);
    airTank.rotateX(Math.PI / 2);
    airTank.translate(xTank, 0.03, 0);
    const finBox = new THREE.BoxGeometry(0.016, 0.024, 0.056);
    finBox.translate(xTank * 0.94, 0.044, 0);
    locoBogieParts.push(airTank, finBox);
  }
  const locoBogieGeo = mergeAndDispose(locoBogieParts, 'locoBogieGeo');

  // Detailed Indian Railways WAP-7 / WDG-4 twin-cab broad-gauge locomotive (exact 20.5m over buffers)
  const locoParts: THREE.BufferGeometry[] = [];
  const locoSideShape = new THREE.Shape();
  locoSideShape.moveTo(-(locoBodyHalfZ - 0.008), 0.052);
  locoSideShape.lineTo(-locoBodyHalfZ, 0.066);
  locoSideShape.lineTo(-locoBodyHalfZ, 0.142);
  locoSideShape.lineTo(-(locoBodyHalfZ - 0.022), 0.236);
  locoSideShape.lineTo(-(locoBodyHalfZ - 0.034), 0.258);
  locoSideShape.lineTo(locoBodyHalfZ - 0.034, 0.258);
  locoSideShape.lineTo(locoBodyHalfZ - 0.022, 0.236);
  locoSideShape.lineTo(locoBodyHalfZ, 0.142);
  locoSideShape.lineTo(locoBodyHalfZ, 0.066);
  locoSideShape.lineTo(locoBodyHalfZ - 0.008, 0.052);
  locoSideShape.closePath();

  const locoShell = new THREE.ExtrudeGeometry(locoSideShape, {
    depth: 0.202,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.002,
    bevelSegments: 2,
  });
  locoShell.translate(0, 0, -0.101);
  locoShell.rotateY(-Math.PI / 2);
  locoParts.push(locoShell);

  // Structural machine-room louver surrounds + side pilasters & roof cantrail fascia
  const louverFrame = new THREE.BoxGeometry(0.212, 0.052, 0.148);
  louverFrame.translate(0, 0.184, 0);
  const cantrailSkirt = new THREE.BoxGeometry(0.208, 0.016, (locoBodyHalfZ - 0.034) * 2);
  cantrailSkirt.translate(0, 0.25, 0);
  locoParts.push(louverFrame, cantrailSkirt);
  for (const zRib of [-0.088, -0.044, 0, 0.044, 0.088]) {
    const pilaster = new THREE.BoxGeometry(0.21, 0.172, 0.006);
    pilaster.translate(0, 0.15, zRib);
    locoParts.push(pilaster);
  }
  const locoGeo = mergeAndDispose(locoParts, 'locoGeo');

  // Sculpted locomotive roof fairings, dynamic-brake resistor shroud, twin cooling fan cowls & cab AC pods
  const locoRoofDeck = new THREE.BoxGeometry(0.172, 0.01, (locoBodyHalfZ - 0.036) * 2);
  locoRoofDeck.translate(0, 0.262, 0);
  const dbGridShroud = new THREE.BoxGeometry(0.126, 0.009, 0.068);
  dbGridShroud.translate(0, 0.27, 0);
  const fanFront = new THREE.CylinderGeometry(0.042, 0.048, 0.008, 14);
  fanFront.translate(0, 0.27, 0.072);
  const fanRear = new THREE.CylinderGeometry(0.042, 0.048, 0.008, 14);
  fanRear.translate(0, 0.27, -0.072);
  const cabAcFront = new THREE.BoxGeometry(0.094, 0.008, 0.032);
  cabAcFront.translate(0, 0.268, locoBodyHalfZ - 0.052);
  const cabAcRear = new THREE.BoxGeometry(0.094, 0.008, 0.032);
  cabAcRear.translate(0, 0.268, -(locoBodyHalfZ - 0.052));
  const locoRoofGeo = mergeAndDispose(
    [locoRoofDeck, dbGridShroud, fanFront, fanRear, cabAcFront, cabAcRear],
    'locoRoofGeo'
  );

  // Indian Railways livery waist band + front/rear nose V-chevron apron + numberplate backing
  const locoStripeParts: THREE.BufferGeometry[] = [];
  const sideWaistBand = new THREE.BoxGeometry(0.213, 0.024, locoBodyHalfZ * 2 + 0.004);
  sideWaistBand.translate(0, 0.114, 0);
  const cantrailPinLoco = new THREE.BoxGeometry(0.209, 0.007, (locoBodyHalfZ - 0.032) * 2);
  cantrailPinLoco.translate(0, 0.234, 0);
  locoStripeParts.push(sideWaistBand, cantrailPinLoco);
  for (const endSign of [-1, 1] as const) {
    const zFace = endSign * (locoBodyHalfZ + 0.002);
    for (const xWing of [-1, 1] as const) {
      const chevron = new THREE.BoxGeometry(0.088, 0.018, 0.006);
      chevron.rotateZ(xWing * 0.32);
      chevron.translate(xWing * 0.044, 0.096, zFace);
      locoStripeParts.push(chevron);
    }
    const numberPlate = new THREE.BoxGeometry(0.064, 0.016, 0.005);
    numberPlate.translate(0, 0.084, zFace);
    locoStripeParts.push(numberPlate);
  }
  const locoStripeGeo = mergeAndDispose(locoStripeParts, 'locoStripeGeo');

  // Dark steel locomotive hardware: cowcatcher pilot skirts, twin buffers, couplers, hoses, wipers,
  // windshield grilles, grab handles, cab boarding steps, cooling louver slats & 25kV roof insulators
  const locoHwParts: THREE.BufferGeometry[] = [];
  for (const endSign of [-1, 1] as const) {
    const zBeam = endSign * (locoBodyHalfZ + 0.002);
    const zEnd = endSign * locoHalfLenZ;

    // Buffer beam + lower pilot/cowcatcher skirt tucked cleanly behind coupler/buffer overhang
    const bufferBeam = new THREE.BoxGeometry(0.204, 0.018, 0.01);
    bufferBeam.translate(0, 0.058, zBeam - endSign * 0.002);
    const pilotPlough = new THREE.BoxGeometry(0.184, 0.034, 0.007);
    pilotPlough.rotateX(endSign * 0.28);
    pilotPlough.translate(0, 0.032, zBeam - endSign * 0.001);
    locoHwParts.push(bufferBeam, pilotPlough);

    for (const xSkirt of [-0.064, -0.032, 0, 0.032, 0.064]) {
      const pilotRib = new THREE.BoxGeometry(0.006, 0.034, 0.009);
      pilotRib.rotateX(endSign * 0.28);
      pilotRib.translate(xSkirt, 0.032, zBeam + endSign * 0.001);
      locoHwParts.push(pilotRib);
    }

    // Twin cylindrical buffers + circular impact heads extending flush to ±locoHalfLenZ (exact 20.5m)
    for (const xBuf of [-0.056, 0.056]) {
      const bufShank = new THREE.CylinderGeometry(0.0065, 0.008, 0.01, 10);
      bufShank.rotateX(Math.PI / 2);
      bufShank.translate(xBuf, 0.058, zBeam + endSign * 0.006);
      const bufHead = new THREE.CylinderGeometry(0.013, 0.013, 0.004, 12);
      bufHead.rotateX(Math.PI / 2);
      bufHead.translate(xBuf, 0.058, zEnd - endSign * 0.0025);
      locoHwParts.push(bufShank, bufHead);
    }

    // Central CBC / screw coupler knuckle + twin hanging air-brake hoses
    const couplerShank = new THREE.BoxGeometry(0.014, 0.012, 0.014);
    couplerShank.translate(0, 0.056, zBeam + endSign * 0.005);
    const couplerKnuckle = new THREE.BoxGeometry(0.022, 0.016, 0.007);
    couplerKnuckle.translate(0, 0.056, zEnd - endSign * 0.0035);
    locoHwParts.push(couplerShank, couplerKnuckle);
    for (const xHose of [-0.022, 0.022]) {
      const hose = new THREE.CylinderGeometry(0.003, 0.003, 0.024, 6);
      hose.rotateZ(xHose > 0 ? 0.25 : -0.25);
      hose.translate(xHose, 0.042, zBeam + endSign * 0.007);
      locoHwParts.push(hose);
    }

    // Headlight & marker bezels + front grab handles + dual windshield grille frames & wiper blades
    const hlBezel = new THREE.BoxGeometry(0.052, 0.022, 0.007);
    hlBezel.translate(0, 0.148, zBeam + endSign * 0.001);
    const browMarker = new THREE.BoxGeometry(0.042, 0.012, 0.007);
    browMarker.rotateX(-endSign * 0.24);
    browMarker.translate(0, 0.236, endSign * (locoBodyHalfZ - 0.019));
    const frontGrab = new THREE.BoxGeometry(0.118, 0.004, 0.006);
    frontGrab.translate(0, 0.132, zBeam + endSign * 0.004);
    locoHwParts.push(hlBezel, browMarker, frontGrab);

    for (const xPane of [-0.046, 0.046]) {
      const zGlass = endSign * (locoBodyHalfZ - 0.012);
      const wiper = new THREE.BoxGeometry(0.003, 0.036, 0.005);
      wiper.rotateZ(-0.38);
      wiper.rotateX(-endSign * 0.24);
      wiper.translate(xPane - 0.008, 0.194, zGlass + endSign * 0.004);
      const grilleTop = new THREE.BoxGeometry(0.064, 0.003, 0.005);
      grilleTop.rotateX(-endSign * 0.24);
      grilleTop.translate(xPane, 0.214, zGlass + endSign * 0.001);
      const grilleBot = new THREE.BoxGeometry(0.064, 0.003, 0.005);
      grilleBot.rotateX(-endSign * 0.24);
      grilleBot.translate(xPane, 0.178, zGlass + endSign * 0.007);
      locoHwParts.push(wiper, grilleTop, grilleBot);
    }

    // Cab boarding ladder steps + vertical cab door grab handrails on left/right sides
    const zDoor = endSign * (locoBodyHalfZ - 0.042);
    for (const xSide of [-1, 1] as const) {
      const stepLower = new THREE.BoxGeometry(0.012, 0.004, 0.022);
      stepLower.translate(xSide * 0.106, 0.03, zDoor);
      const stepUpper = new THREE.BoxGeometry(0.01, 0.004, 0.022);
      stepUpper.translate(xSide * 0.105, 0.048, zDoor);
      const railRear = new THREE.BoxGeometry(0.004, 0.092, 0.004);
      railRear.translate(xSide * 0.106, 0.142, zDoor - endSign * 0.014);
      const railFront = new THREE.BoxGeometry(0.004, 0.092, 0.004);
      railFront.translate(xSide * 0.106, 0.142, zDoor + endSign * 0.014);
      locoHwParts.push(stepLower, stepUpper, railRear, railFront);
    }
  }

  // Side machine-room slatted cooling louver panels (crisp recessed slats along both flanks)
  for (let s = 0; s < 5; s++) {
    const slatY = 0.164 + s * 0.009;
    const louverSlat = new THREE.BoxGeometry(0.215, 0.0035, 0.138);
    louverSlat.translate(0, slatY, 0);
    locoHwParts.push(louverSlat);
  }

  // 25kV roof equipment: ceramic insulator pillars, VCB switchgear box, surge arrestor & high-voltage busbar
  const roofBusbar = new THREE.BoxGeometry(0.008, 0.005, (locoBodyHalfZ - 0.042) * 2);
  roofBusbar.translate(0, 0.277, 0);
  const vcbBox = new THREE.BoxGeometry(0.044, 0.012, 0.028);
  vcbBox.translate(0.038, 0.271, 0);
  const surgeArrestor = new THREE.CylinderGeometry(0.005, 0.006, 0.014, 8);
  surgeArrestor.translate(-0.042, 0.272, 0.024);
  locoHwParts.push(roofBusbar, vcbBox, surgeArrestor);
  for (const iz of [-0.1, -0.042, 0.042, 0.1]) {
    const roofInsulator = new THREE.CylinderGeometry(0.0045, 0.0055, 0.012, 8);
    roofInsulator.translate(0, 0.271, iz);
    locoHwParts.push(roofInsulator);
  }
  const locoHardwareGeo = mergeAndDispose(locoHwParts, 'locoHardwareGeo');

  // Split raked twin front/rear cab windshields + cab side windows + door slits + engine room portholes
  const glassParts: THREE.BufferGeometry[] = [];
  for (const endSign of [-1, 1] as const) {
    for (const xPane of [-0.046, 0.046]) {
      const ws = new THREE.BoxGeometry(0.062, 0.044, 0.01);
      ws.rotateX(-endSign * 0.24);
      ws.translate(xPane, 0.194, endSign * (locoBodyHalfZ - 0.014));
      glassParts.push(ws);
    }
    const cabSideWin = new THREE.BoxGeometry(0.209, 0.04, 0.026);
    cabSideWin.translate(0, 0.194, endSign * (locoBodyHalfZ - 0.024));
    const cabDoorGlass = new THREE.BoxGeometry(0.208, 0.048, 0.01);
    cabDoorGlass.translate(0, 0.184, endSign * (locoBodyHalfZ - 0.044));
    glassParts.push(cabSideWin, cabDoorGlass);
  }
  for (const zPorthole of [-0.056, 0.056]) {
    const porthole = new THREE.BoxGeometry(0.213, 0.018, 0.018);
    porthole.translate(0, 0.216, zPorthole);
    glassParts.push(porthole);
  }
  const locoGlassGeo = mergeAndDispose(glassParts, 'locoGlassGeo');

  // Broad-gauge Vande Bharat aerodynamic driving car nose (lofted cross-section matching coach crown)
  const {
    noseGeo: emuNoseGeo,
    stripeGeo: emuNoseStripeGeo,
    windshieldGeo: emuWindshieldGeo,
  } = buildLoftedEmuNoseGeometry();

  // Helper building tier-accurate LHB shell, frosted toilet + saloon windows, dark window frames,
  // security bars (non-AC), end vestibule plug doors, grab rails, boarding steps & curtain drapes
  const buildLhbCoachVariant = (
    variantName: string,
    winCount: number,
    hasSecurityBars: boolean,
    isContinuousEmu: boolean
  ) => {
    const shellParts: THREE.BufferGeometry[] = [];
    const paneParts: THREE.BufferGeometry[] = [];
    const frameParts: THREE.BufferGeometry[] = [];
    const curtainParts: THREE.BufferGeometry[] = [];

    const lowerShellShape = new THREE.Shape();
    lowerShellShape.moveTo(-0.092, 0.05);
    lowerShellShape.lineTo(0.092, 0.05);
    lowerShellShape.lineTo(0.1035, 0.068);
    lowerShellShape.lineTo(0.1035, 0.151);
    lowerShellShape.lineTo(-0.1035, 0.151);
    lowerShellShape.lineTo(-0.1035, 0.068);
    lowerShellShape.closePath();
    const lowerShell = new THREE.ExtrudeGeometry(lowerShellShape, {
      depth: 0.4,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.0015,
      bevelSegments: 2,
    });
    lowerShell.translate(0, 0, -0.2);
    shellParts.push(lowerShell);

    const upperLintelShape = new THREE.Shape();
    upperLintelShape.moveTo(-0.1035, 0.197);
    upperLintelShape.lineTo(0.1035, 0.197);
    upperLintelShape.lineTo(0.1035, 0.218);
    upperLintelShape.lineTo(0.091, 0.244);
    upperLintelShape.lineTo(-0.091, 0.244);
    upperLintelShape.lineTo(-0.1035, 0.218);
    upperLintelShape.closePath();
    const upperLintel = new THREE.ExtrudeGeometry(upperLintelShape, {
      depth: 0.4,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.0015,
      bevelSegments: 2,
    });
    upperLintel.translate(0, 0, -0.2);
    shellParts.push(upperLintel);

    // Saloon passenger window zone spans [-0.144..+0.144] (length 0.288)
    const saloonSpan = 0.288;
    const pitch = saloonSpan / winCount;
    const pillarZ = isContinuousEmu
      ? 0.012
      : Math.max(0.009, Math.min(0.016, pitch * 0.28));
    const apertureZ = Math.max(0.012, pitch - pillarZ);

    const createExteriorGlassPane = (
      xSide: -1 | 1,
      xPos: number,
      yPos: number,
      zPos: number,
      heightY: number,
      spanZ: number
    ): THREE.BufferGeometry => {
      if (hasSecurityBars) {
        const box = new THREE.BoxGeometry(0.003, heightY, spanZ);
        box.translate(xSide * 0.099, yPos, zPos);
        return box;
      }
      // Outward-facing single-sided glass hides AC interiors from exterior views while remaining
      // backface-culled (100% unobstructed) from interior SEAT_POV angles.
      const plane = new THREE.PlaneGeometry(spanZ, heightY);
      plane.rotateY(xSide === 1 ? Math.PI / 2 : -Math.PI / 2);
      plane.translate(xSide * xPos, yPos, zPos);
      return plane;
    };

    if (isContinuousEmu) {
      // End vestibule structural mullions only so continuous EMU glass stays clean
      for (const zPillar of [-0.164, 0.164]) {
        for (const xWall of [-0.0985, 0.0985]) {
          const pillar = new THREE.BoxGeometry(0.009, 0.052, 0.016);
          pillar.translate(xWall, 0.174, zPillar);
          shellParts.push(pillar);
        }
      }
      for (const xSide of [-1, 1] as const) {
        paneParts.push(createExteriorGlassPane(xSide, 0.1022, 0.174, 0, 0.050, 0.336));
      }
    } else {
      for (let m = 0; m <= winCount; m++) {
        const zPillar = -0.144 + m * pitch;
        const wPillar = m === 0 || m === winCount ? Math.max(pillarZ, 0.014) : pillarZ;
        for (const xWall of [-0.0985, 0.0985]) {
          const pillar = new THREE.BoxGeometry(0.009, 0.052, wPillar);
          pillar.translate(xWall, 0.174, zPillar);
          shellParts.push(pillar);
        }
      }

      // Corner lavatory piers & opaque surround backing (sealing edges cleanly behind small frosted glass)
      for (const zLavPier of [-0.168, 0.168]) {
        for (const xWall of [-0.0985, 0.0985]) {
          const pier = new THREE.BoxGeometry(0.009, 0.052, 0.012);
          pier.translate(xWall, 0.174, zLavPier);
          shellParts.push(pier);
        }
      }
      for (const endSign of [-1, 1] as const) {
        for (const xWall of [-0.0985, 0.0985]) {
          const lavWall = new THREE.BoxGeometry(0.009, 0.052, 0.022);
          lavWall.translate(xWall, 0.174, endSign * 0.156);
          shellParts.push(lavWall);
        }
      }

      for (let w = 0; w < winCount; w++) {
        const zWin = -0.144 + (w + 0.5) * pitch;
        const frameSpanZ = apertureZ + 0.002;
        const paneHeight = hasSecurityBars ? 0.044 : 0.050;
        const paneSpanZ = hasSecurityBars ? apertureZ : apertureZ + 0.006;
        for (const xSide of [-1, 1] as const) {
          paneParts.push(
            createExteriorGlassPane(xSide, 0.1022, 0.174, zWin, paneHeight, paneSpanZ)
          );

          // Dark window surround bezel (top & bottom rubber gasket + vertical side trim)
          const topGasket = new THREE.BoxGeometry(0.004, 0.0035, frameSpanZ);
          topGasket.translate(xSide * 0.1035, 0.197, zWin);
          const botGasket = new THREE.BoxGeometry(0.004, 0.0035, frameSpanZ);
          botGasket.translate(xSide * 0.1035, 0.151, zWin);
          const leftTrim = new THREE.BoxGeometry(0.004, 0.046, 0.0022);
          leftTrim.translate(xSide * 0.1035, 0.174, zWin - apertureZ * 0.48);
          const rightTrim = new THREE.BoxGeometry(0.004, 0.046, 0.0022);
          rightTrim.translate(xSide * 0.1035, 0.174, zWin + apertureZ * 0.48);
          frameParts.push(topGasket, botGasket, leftTrim, rightTrim);

          if (hasSecurityBars) {
            for (const yBar of [0.167, 0.181]) {
              const bar = new THREE.BoxGeometry(0.0025, 0.0022, apertureZ);
              bar.translate(xSide * 0.1015, yBar, zWin);
              frameParts.push(bar);
            }
          } else {
            // Subtle gathered interior curtain drapes recessed cleanly behind AC glass
            for (const cSign of [-1, 1] as const) {
              const drape = new THREE.BoxGeometry(0.004, 0.04, Math.max(0.0045, apertureZ * 0.22));
              drape.translate(xSide * 0.0935, 0.174, zWin + cSign * apertureZ * 0.34);
              curtainParts.push(drape);
            }
          }
        }
      }
    }

    // End bulkhead piers + frosted corner lavatory windows + end vestibule plug doors + steps & grab handles
    for (const zEnd of [-0.194, 0.194]) {
      for (const xPier of [-0.068, 0.068]) {
        const endPier = new THREE.BoxGeometry(0.068, 0.056, 0.016);
        endPier.translate(xPier, 0.174, zEnd);
        shellParts.push(endPier);
      }
      const centerHeader = new THREE.BoxGeometry(0.072, 0.026, 0.016);
      centerHeader.translate(0, 0.214, zEnd);
      shellParts.push(centerHeader);
    }
    for (const endSign of [-1, 1] as const) {
      const zLav = endSign * 0.156;
      const zDoor = endSign * 0.181;
      for (const xSide of [-1, 1] as const) {
        if (!isContinuousEmu) {
          // Small frosted corner toilet window
          paneParts.push(createExteriorGlassPane(xSide, 0.1054, 0.179, zLav, 0.028, 0.012));
          const lavFrame = new THREE.BoxGeometry(0.004, 0.032, 0.014);
          lavFrame.translate(xSide * 0.1032, 0.179, zLav);
          frameParts.push(lavFrame);
        }

        // Solid dark plug-door panel backing + exterior vestibule door glass slit
        const doorBacking = new THREE.BoxGeometry(0.006, 0.144, 0.024);
        doorBacking.translate(xSide * 0.0995, 0.142, zDoor);
        frameParts.push(doorBacking);
        paneParts.push(createExteriorGlassPane(xSide, 0.1032, 0.166, zDoor, 0.062, 0.012));

        // Dark recessed vestibule door frame outline + handle + lower 2-step boarding ladder + grab rails
        const doorTop = new THREE.BoxGeometry(0.004, 0.003, 0.022);
        doorTop.translate(xSide * 0.104, 0.214, zDoor);
        const doorPostF = new THREE.BoxGeometry(0.004, 0.16, 0.0024);
        doorPostF.translate(xSide * 0.104, 0.135, zDoor + endSign * 0.01);
        const doorPostR = new THREE.BoxGeometry(0.004, 0.16, 0.0024);
        doorPostR.translate(xSide * 0.104, 0.135, zDoor - endSign * 0.01);
        const doorHandle = new THREE.BoxGeometry(0.005, 0.014, 0.003);
        doorHandle.translate(xSide * 0.1055, 0.128, zDoor - endSign * 0.006);

        const grabF = new THREE.BoxGeometry(0.004, 0.094, 0.003);
        grabF.translate(xSide * 0.106, 0.134, zDoor + endSign * 0.011);
        const grabR = new THREE.BoxGeometry(0.004, 0.094, 0.003);
        grabR.translate(xSide * 0.106, 0.134, zDoor - endSign * 0.011);

        const stepLow = new THREE.BoxGeometry(0.012, 0.004, 0.02);
        stepLow.translate(xSide * 0.105, 0.028, zDoor);
        const stepMid = new THREE.BoxGeometry(0.01, 0.004, 0.02);
        stepMid.translate(xSide * 0.104, 0.044, zDoor);

        // Door-adjacent coach designation board dark backing frame
        const coachBoardBezel = new THREE.BoxGeometry(0.004, 0.013, 0.024);
        coachBoardBezel.translate(xSide * 0.1045, 0.138, endSign * 0.156);

        frameParts.push(
          doorTop,
          doorPostF,
          doorPostR,
          doorHandle,
          grabF,
          grabR,
          stepLow,
          stepMid,
          coachBoardBezel
        );
      }
    }

    // Center upper destination signboard bezel frame along both flanks
    for (const xSide of [-1, 1] as const) {
      const destBezel = new THREE.BoxGeometry(0.004, 0.014, 0.06);
      destBezel.translate(xSide * 0.1045, 0.138, 0);
      frameParts.push(destBezel);
    }

    if (curtainParts.length === 0) {
      // Dummy minimal drape inside AC pillar slot if EMU curtain uses shared geometry cleanly
      curtainParts.push(new THREE.BoxGeometry(0.001, 0.001, 0.001).translate(0, 0.15, 0));
    }

    return {
      shellGeo: mergeAndDispose(shellParts, `${variantName}ShellGeo`),
      windowGeo: mergeAndDispose(paneParts, `${variantName}WindowGeo`),
      frameGeo: mergeAndDispose(frameParts, `${variantName}FrameGeo`),
      curtainGeo: mergeAndDispose(curtainParts, `${variantName}CurtainGeo`),
    };
  };

  // Tier-matched LHB coach variants:
  // - 1A / EC (6 wide panoramic coupe windows + curtains)
  // - 2A / 3A / CC (8 crisp sealed AC windows + corner lavatory glass)
  // - SL / GS / 2S (10 tighter non-AC windows with horizontal security bars)
  // - Vande Bharat EMU (continuous panoramic flush ribbon)
  const acVariant = buildLhbCoachVariant('coachAc', 8, false, false);
  const firstAcVariant = buildLhbCoachVariant('coach1a', 6, false, false);
  const slVariant = buildLhbCoachVariant('coachSl', 10, true, false);
  const emuVariant = buildLhbCoachVariant('coachEmu', 8, false, true);

  const coachGeo = acVariant.shellGeo;
  const coachWindowGeo = acVariant.windowGeo;
  const coachFrameGeo = acVariant.frameGeo;
  const coachCurtainGeo = acVariant.curtainGeo;

  const coach1aGeo = firstAcVariant.shellGeo;
  const coach1aWindowGeo = firstAcVariant.windowGeo;
  const coach1aFrameGeo = firstAcVariant.frameGeo;
  const coach1aCurtainGeo = firstAcVariant.curtainGeo;

  const coachSlGeo = slVariant.shellGeo;
  const coachSlWindowGeo = slVariant.windowGeo;
  const coachSlFrameGeo = slVariant.frameGeo;

  const emuWindowGeo = emuVariant.windowGeo;
  const emuFrameGeo = emuVariant.frameGeo;
  emuVariant.shellGeo.dispose();
  emuVariant.curtainGeo.dispose();
  slVariant.curtainGeo.dispose();

  // Brushed metallic LHB lower skirt fairing & solebar band (y 0.050..0.096, tucked clear of step-wells)
  const skirtParts: THREE.BufferGeometry[] = [];
  const mainSkirt = new THREE.BoxGeometry(0.21, 0.044, 0.334);
  mainSkirt.translate(0, 0.072, 0);
  const frontEndApron = new THREE.BoxGeometry(0.208, 0.044, 0.01);
  frontEndApron.translate(0, 0.072, 0.197);
  const rearEndApron = new THREE.BoxGeometry(0.208, 0.044, 0.01);
  rearEndApron.translate(0, 0.072, -0.197);
  const lowerSolebarTrim = new THREE.BoxGeometry(0.212, 0.008, 0.336);
  lowerSolebarTrim.translate(0, 0.054, 0);
  skirtParts.push(mainSkirt, frontEndApron, rearEndApron, lowerSolebarTrim);
  const coachSkirtGeo = mergeAndDispose(skirtParts, 'coachSkirtGeo');

  // Clean destination & coach number boards (center route signboard + twin end-door plates)
  const boardParts: THREE.BufferGeometry[] = [];
  for (const xSide of [-1, 1] as const) {
    const centerBoard = new THREE.BoxGeometry(0.0025, 0.01, 0.055);
    centerBoard.translate(xSide * 0.106, 0.138, 0);
    boardParts.push(centerBoard);
    for (const endSign of [-1, 1] as const) {
      const endBoard = new THREE.BoxGeometry(0.0025, 0.009, 0.02);
      endBoard.translate(xSide * 0.106, 0.138, endSign * 0.156);
      boardParts.push(endBoard);
    }
  }
  const coachBoardGeo = mergeAndDispose(boardParts, 'coachBoardGeo');

  // LHB waist beltline stripe (y 0.099..0.114 separating silver skirt from upper red body) + cantrail pinstripe
  const waistBand = new THREE.BoxGeometry(0.213, 0.015, 0.405);
  waistBand.translate(0, 0.106, 0);
  const cantrailPin = new THREE.BoxGeometry(0.196, 0.008, 0.402);
  cantrailPin.translate(0, 0.224, 0);
  const stripeGeo = mergeAndDispose([waistBand, cantrailPin], 'stripeGeo');

  // Arched coach roof crown (0.272) with twin sleek, contoured low-profile RMPU HVAC fairings
  const roofSection = new THREE.Shape();
  roofSection.moveTo(-0.093, 0.242);
  roofSection.quadraticCurveTo(0, 0.298, 0.093, 0.242);
  roofSection.closePath();
  const roofArch = new THREE.ExtrudeGeometry(roofSection, {
    depth: 0.396,
    bevelEnabled: true,
    bevelThickness: 0.002,
    bevelSize: 0.001,
    bevelSegments: 2,
  });
  roofArch.translate(0, 0, -0.198);

  const hvacShape = new THREE.Shape();
  hvacShape.moveTo(-0.05, 0.258);
  hvacShape.lineTo(-0.04, 0.275);
  hvacShape.lineTo(0.04, 0.275);
  hvacShape.lineTo(0.05, 0.258);
  hvacShape.closePath();
  const hvacFront = new THREE.ExtrudeGeometry(hvacShape, {
    depth: 0.056,
    bevelEnabled: true,
    bevelThickness: 0.002,
    bevelSize: 0.001,
    bevelSegments: 2,
  });
  hvacFront.translate(0, 0, 0.086);
  const hvacRear = new THREE.ExtrudeGeometry(hvacShape, {
    depth: 0.056,
    bevelEnabled: true,
    bevelThickness: 0.002,
    bevelSize: 0.001,
    bevelSegments: 2,
  });
  hvacRear.translate(0, 0, -0.142);
  const roofGeo = mergeAndDispose([roofArch, hvacFront, hvacRear], 'roofGeo');

  // Normalized Z-unit ([-0.5, +0.5] after COACH_LONGITUDINAL_SCALE) full-height arched vestibule bellows:
  // widened accordion ribs span between coupled end walls, flush with underframe (0.050) and upper roof arch.
  const gangwaySleeveShape = new THREE.Shape();
  gangwaySleeveShape.moveTo(-0.072, 0.050);
  gangwaySleeveShape.lineTo(0.072, 0.050);
  gangwaySleeveShape.lineTo(0.072, 0.244);
  gangwaySleeveShape.quadraticCurveTo(0, 0.282, -0.072, 0.244);
  gangwaySleeveShape.closePath();
  const unitDepthPreScale = 1 / COACH_LONGITUDINAL_SCALE;
  const gangwayOuter = new THREE.ExtrudeGeometry(gangwaySleeveShape, {
    depth: unitDepthPreScale,
    bevelEnabled: false,
  });
  gangwayOuter.translate(0, 0, -unitDepthPreScale * 0.5);

  const gangwayRibShape = new THREE.Shape();
  gangwayRibShape.moveTo(-0.078, 0.050);
  gangwayRibShape.lineTo(0.078, 0.050);
  gangwayRibShape.lineTo(0.078, 0.246);
  gangwayRibShape.quadraticCurveTo(0, 0.288, -0.078, 0.246);
  gangwayRibShape.closePath();
  const ribDepthPreScale = 0.07 / COACH_LONGITUDINAL_SCALE;
  const gangwayRibParts: THREE.BufferGeometry[] = [gangwayOuter];
  for (const ribZNorm of [-0.32, -0.16, 0, 0.16, 0.32]) {
    const rib = new THREE.ExtrudeGeometry(gangwayRibShape, {
      depth: ribDepthPreScale,
      bevelEnabled: false,
    });
    rib.translate(0, 0, (ribZNorm - 0.035) / COACH_LONGITUDINAL_SCALE);
    gangwayRibParts.push(rib);
  }
  const gangwayGeo = mergeAndDispose(gangwayRibParts, 'gangwayGeo');

  // Normalized Z-unit ([-0.5, +0.5] after COACH_LONGITUDINAL_SCALE) articulated CBC drawbar coupler,
  // central knuckle collar, and twin air-brake jumper hoses bridging locomotive rear to first coach.
  const locoCouplerParts: THREE.BufferGeometry[] = [];
  const drawbarBar = new THREE.BoxGeometry(0.022, 0.016, unitDepthPreScale);
  drawbarBar.translate(0, 0.056, 0);
  const knuckleCollar = new THREE.BoxGeometry(0.036, 0.022, 0.28 / COACH_LONGITUDINAL_SCALE);
  knuckleCollar.translate(0, 0.056, 0);
  locoCouplerParts.push(drawbarBar, knuckleCollar);
  for (const xHose of [-0.026, 0.026] as const) {
    const airHoseBar = new THREE.CylinderGeometry(0.004, 0.004, unitDepthPreScale, 8);
    airHoseBar.rotateX(Math.PI / 2);
    airHoseBar.translate(xHose, 0.046, 0);
    locoCouplerParts.push(airHoseBar);
  }
  for (const xBufRod of [-0.052, 0.052] as const) {
    const bufTie = new THREE.CylinderGeometry(0.0045, 0.0045, unitDepthPreScale, 8);
    bufTie.rotateX(Math.PI / 2);
    bufTie.translate(xBufRod, 0.058, 0);
    locoCouplerParts.push(bufTie);
  }
  const locoCouplerGeo = mergeAndDispose(locoCouplerParts, 'locoCouplerGeo');

  // Compact single-arm Faiveley pantograph seated on 0.270 roof crown meeting 0.50 OHE wire (0.14 + 0.36; gap ~1/3 train height)
  const pantoParts: THREE.BufferGeometry[] = [];
  const pMountPad = new THREE.BoxGeometry(0.07, 0.005, 0.042);
  pMountPad.translate(0, 0.27, 0);
  pantoParts.push(pMountPad);

  for (const [ix, iz] of [
    [-0.024, -0.013],
    [0.024, -0.013],
    [0, 0.015],
  ] as const) {
    const ins = new THREE.CylinderGeometry(0.0035, 0.0045, 0.01, 8);
    ins.translate(ix, 0.276, iz);
    pantoParts.push(ins);
  }

  const pFrame = new THREE.BoxGeometry(0.06, 0.0045, 0.036);
  pFrame.translate(0, 0.282, 0);
  pantoParts.push(pFrame);

  const pDamper = new THREE.BoxGeometry(0.018, 0.005, 0.012);
  pDamper.translate(0, 0.2845, 0.007);
  pantoParts.push(pDamper);

  const lowerAngle = Math.atan2(-0.041, 0.036);
  const lowerLen = Math.hypot(0.036, -0.041) + 0.004;
  for (const lx of [-0.012, 0.012]) {
    const lowerStrut = new THREE.BoxGeometry(0.004, lowerLen, 0.004);
    lowerStrut.rotateX(lowerAngle);
    lowerStrut.translate(lx, 0.302, -0.0135);
    pantoParts.push(lowerStrut);
  }

  const pKnee = new THREE.BoxGeometry(0.034, 0.0055, 0.009);
  pKnee.translate(0, 0.32, -0.034);
  pantoParts.push(pKnee);

  const upperAngle = Math.atan2(0.034, 0.033);
  const upperLen = Math.hypot(0.033, 0.034) + 0.004;
  for (const ux of [-0.009, 0.009]) {
    const upperStrut = new THREE.BoxGeometry(0.0034, upperLen, 0.0034);
    upperStrut.rotateX(upperAngle);
    upperStrut.translate(ux, 0.3365, -0.017);
    pantoParts.push(upperStrut);
  }

  const pHeadCradle = new THREE.BoxGeometry(0.03, 0.004, 0.009);
  pHeadCradle.translate(0, 0.353, 0);
  pantoParts.push(pHeadCradle);

  for (const px of [-0.015, 0.015]) {
    const plunger = new THREE.BoxGeometry(0.0038, 0.0055, 0.015);
    plunger.translate(px, 0.3555, 0);
    pantoParts.push(plunger);
  }

  for (const sz of [-0.0055, 0.0055]) {
    const strip = new THREE.BoxGeometry(0.084, 0.0035, 0.004);
    strip.translate(0, PANTOGRAPH_CONTACT_Y - 0.00175, sz);
    pantoParts.push(strip);
  }

  const hornL = new THREE.BoxGeometry(0.014, 0.0028, 0.014);
  hornL.rotateZ(0.42);
  hornL.translate(-0.047, 0.3555, 0);
  pantoParts.push(hornL);

  const hornR = new THREE.BoxGeometry(0.014, 0.0028, 0.014);
  hornR.rotateZ(-0.42);
  hornR.translate(0.047, 0.3555, 0);
  pantoParts.push(hornR);

  const pantographGeo = mergeAndDispose(pantoParts, 'pantographGeo');

  // WAP-7 twin central sealed-beam headlamps + upper cab brow light
  const hlParts: THREE.BufferGeometry[] = [];
  for (const endSign of [-1, 1] as const) {
    const zLamp = endSign * (locoBodyHalfZ + 0.004);
    for (const xBeam of [-0.015, 0.015]) {
      const twinLamp = new THREE.CylinderGeometry(0.007, 0.007, 0.006, 10);
      twinLamp.rotateX(Math.PI / 2);
      twinLamp.translate(xBeam, 0.148, zLamp);
      hlParts.push(twinLamp);
    }
    const browBeam = new THREE.BoxGeometry(0.036, 0.009, 0.006);
    browBeam.rotateX(-endSign * 0.24);
    browBeam.translate(0, 0.236, endSign * (locoBodyHalfZ - 0.017));
    hlParts.push(browBeam);
  }
  const headlightGeo = mergeAndDispose(hlParts, 'headlightGeo');

  // Twin lower corner marker/flasher lamps on locomotive nose aprons
  const markerParts: THREE.BufferGeometry[] = [];
  for (const endSign of [-1, 1] as const) {
    for (const xMark of [-0.072, 0.072]) {
      const mLamp = new THREE.BoxGeometry(0.016, 0.012, 0.006);
      mLamp.translate(xMark, 0.088, endSign * (locoBodyHalfZ + 0.003));
      markerParts.push(mLamp);
    }
  }
  const locoMarkerGeo = mergeAndDispose(markerParts, 'locoMarkerGeo');

  // Vande Bharat streamlined nose twin projector headlights + upper brow marker
  const emuHlLeft = new THREE.BoxGeometry(0.026, 0.013, 0.012);
  emuHlLeft.rotateY(0.42);
  emuHlLeft.rotateX(0.22);
  emuHlLeft.translate(-0.040, 0.112, 0.202);
  const emuHlRight = new THREE.BoxGeometry(0.026, 0.013, 0.012);
  emuHlRight.rotateY(-0.42);
  emuHlRight.rotateX(0.22);
  emuHlRight.translate(0.040, 0.112, 0.202);
  const emuHlTop = new THREE.BoxGeometry(0.032, 0.009, 0.01);
  emuHlTop.rotateX(0.45);
  emuHlTop.translate(0, 0.246, 0.072);
  const emuHeadlightGeo = mergeAndDispose([emuHlLeft, emuHlRight, emuHlTop], 'emuHeadlightGeo');

  const hitBoxGeo = finalizeGeometry(
    new THREE.BoxGeometry(0.34, 0.42, 0.86).translate(0, 0.21, 0),
    'hitBoxGeo'
  );
  const seatHitBoxGeo = finalizeGeometry(
    new THREE.BoxGeometry(0.068, 0.026, 0.026 * COACH_LONGITUDINAL_SCALE),
    'seatHitBoxGeo'
  );

  const selectionRingGeo = finalizeGeometry(new THREE.RingGeometry(0.19, 0.24, 24), 'selectionRingGeo');

  // Multi-tone interior helper utilities (beveled ExtrudeGeometry cushions + per-part linear RGB vertex colors)
  const _paintCol = new THREE.Color();
  const paintPart = (geo: THREE.BufferGeometry, hex: string): THREE.BufferGeometry => {
    const pos = geo.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    _paintCol.set(hex);
    for (let i = 0; i < pos.count; i++) {
      const idx = i * 3;
      colors[idx] = _paintCol.r;
      colors[idx + 1] = _paintCol.g;
      colors[idx + 2] = _paintCol.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geo;
  };
  const createBeveledBox = (
    widthX: number,
    heightY: number,
    depthZ: number,
    bevel = 0.0022
  ): THREE.ExtrudeGeometry => {
    const b = Math.min(bevel, widthX * 0.28, heightY * 0.28, depthZ * 0.28);
    const hw = Math.max(0.0008, widthX * 0.5 - b);
    const hh = Math.max(0.0008, heightY * 0.5 - b);
    const depth = Math.max(0.0008, depthZ - b * 2);
    const shape = new THREE.Shape();
    shape.moveTo(-hw, -hh);
    shape.lineTo(hw, -hh);
    shape.lineTo(hw, hh);
    shape.lineTo(-hw, hh);
    shape.closePath();
    const ext = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: b,
      bevelSize: b,
      bevelSegments: 2,
      curveSegments: 3,
    });
    ext.translate(0, 0, -depth * 0.5);
    return ext;
  };

  // Multi-tone Indian Railways interior palette
  const PAL_FLOOR_SLATE = '#334155';
  const PAL_AISLE_DARK = '#1e293b';
  const PAL_CREAM_WALL = '#e8e2d5';
  const PAL_WINDOW_LEDGE = '#64748b';
  const PAL_STEEL_BRUSHED = '#cbd5e1';
  const PAL_FRAME_GUNMETAL = '#475569';
  const PAL_NAVY_UPHOLSTERY = '#1e3a5f';
  const PAL_COBALT_ACCENT = '#1d4ed8';
  const PAL_WINE_1A_EC = '#7f1d1d';
  const PAL_REXINE_SL = '#92400e';
  const PAL_TEAK_TABLE = '#b45309';
  const PAL_LED_STRIP = '#fef9c3';
  const PAL_AC_DUCT = '#cbd5e1';
  const PAL_DOOR_LEAF = '#475569';
  const PAL_DOOR_GLASS = '#0f172a';

  // Realistic Cabin Architecture: slate-grey anti-skid floor, cream lower wainscot & window ledges,
  // overhead AC ducting with recessed warm LED strips, and closed glazed end vestibule doors
  const cabinParts: THREE.BufferGeometry[] = [];
  cabinParts.push(
    paintPart(new THREE.BoxGeometry(0.184, 0.006, 0.366).translate(0, 0.058, 0), PAL_AISLE_DARK)
  );
  cabinParts.push(
    paintPart(new THREE.BoxGeometry(0.176, 0.003, 0.362).translate(0, 0.062, 0), PAL_FLOOR_SLATE)
  );
  cabinParts.push(
    paintPart(new THREE.BoxGeometry(0.036, 0.0018, 0.354).translate(0.004, 0.064, 0), PAL_AISLE_DARK)
  );

  for (const xWall of [-0.09, 0.09]) {
    cabinParts.push(
      paintPart(new THREE.BoxGeometry(0.008, 0.084, 0.364).translate(xWall, 0.105, 0), PAL_CREAM_WALL)
    );
    cabinParts.push(
      paintPart(
        new THREE.BoxGeometry(0.011, 0.005, 0.358).translate(xWall * 0.96, 0.149, 0),
        PAL_WINDOW_LEDGE
      )
    );
  }

  // Framed interior bay windows aligned with the 4 coach bays on BOTH (-X and +X) walls:
  // - Window frames, piers, sills & translucent glazing are full 3D on both walls so both sides show bay windows cleanly
  // - Upper pelmet on +X uses an inward plane (normal -X) so cutaway view into upper berths stays open while Seat POV is fully enclosed
  for (const zEndPier of [-0.162, 0.162]) {
    cabinParts.push(
      paintPart(new THREE.BoxGeometry(0.008, 0.085, 0.032).translate(-0.09, 0.1895, zEndPier), PAL_CREAM_WALL),
      paintPart(new THREE.BoxGeometry(0.008, 0.056, 0.032).translate(0.09, 0.175, zEndPier), PAL_CREAM_WALL)
    );
    const nearEndUpperPelmet = new THREE.PlaneGeometry(0.032, 0.03);
    nearEndUpperPelmet.rotateY(-Math.PI / 2);
    nearEndUpperPelmet.translate(0.0875, 0.217, zEndPier);
    cabinParts.push(paintPart(nearEndUpperPelmet, PAL_CREAM_WALL));
  }
  for (const zMidPier of [-0.076, 0, 0.076]) {
    for (const xWall of [-0.09, 0.09]) {
      cabinParts.push(
        paintPart(new THREE.BoxGeometry(0.008, 0.056, 0.008).translate(xWall, 0.175, zMidPier), PAL_CREAM_WALL)
      );
    }
  }
  cabinParts.push(
    paintPart(new THREE.BoxGeometry(0.008, 0.03, 0.356).translate(-0.09, 0.217, 0), PAL_CREAM_WALL),
    paintPart(new THREE.BoxGeometry(0.01, 0.004, 0.352).translate(-0.0855, 0.202, 0), PAL_WINDOW_LEDGE)
  );
  const nearPelmet = new THREE.PlaneGeometry(0.356, 0.03);
  nearPelmet.rotateY(-Math.PI / 2);
  nearPelmet.translate(0.0875, 0.217, 0);
  cabinParts.push(paintPart(nearPelmet, PAL_CREAM_WALL));

  const interiorGlassParts: THREE.BufferGeometry[] = [];
  for (const bay of INTERIOR_WINDOW_BAYS) {
    const zWin = bay.centerUnscaledZ;
    const spanZ = bay.spanUnscaledZ;
    // Symmetric 3D gunmetal window bezels & brushed blind rails on BOTH (-X and +X) walls
    for (const xSign of [-1, 1] as const) {
      cabinParts.push(
        paintPart(
          new THREE.BoxGeometry(0.007, 0.0035, spanZ).translate(xSign * 0.088, 0.2, zWin),
          PAL_FRAME_GUNMETAL
        ),
        paintPart(
          new THREE.BoxGeometry(0.007, 0.003, spanZ).translate(xSign * 0.088, 0.151, zWin),
          PAL_FRAME_GUNMETAL
        ),
        paintPart(
          new THREE.BoxGeometry(0.007, 0.049, 0.0032).translate(xSign * 0.088, 0.1755, zWin - spanZ * 0.48),
          PAL_FRAME_GUNMETAL
        ),
        paintPart(
          new THREE.BoxGeometry(0.007, 0.049, 0.0032).translate(xSign * 0.088, 0.1755, zWin + spanZ * 0.48),
          PAL_FRAME_GUNMETAL
        ),
        paintPart(
          new THREE.BoxGeometry(0.004, 0.0025, spanZ - 0.005).translate(xSign * 0.0865, 0.1955, zWin),
          PAL_STEEL_BRUSHED
        )
      );
    }
    if (bay.bayIdx === 1) {
      // Emergency exit pull-handle accents inside Bay 2 window frames
      for (const xSign of [-1, 1] as const) {
        cabinParts.push(
          paintPart(
            new THREE.BoxGeometry(0.004, 0.005, 0.009).translate(
              xSign * 0.085,
              0.196,
              zWin + spanZ * 0.34
            ),
            PAL_WINE_1A_EC
          )
        );
      }
    }

    // Translucent interior glazing on BOTH (-X and +X) bay windows
    const farGlass = new THREE.PlaneGeometry(spanZ - 0.004, 0.047);
    farGlass.rotateY(Math.PI / 2);
    farGlass.translate(-0.0905, 0.1755, zWin);
    const nearGlass = new THREE.PlaneGeometry(spanZ - 0.004, 0.047);
    nearGlass.rotateY(-Math.PI / 2);
    nearGlass.translate(0.0905, 0.1755, zWin);
    interiorGlassParts.push(farGlass, nearGlass);
  }
  const interiorWindowGlassGeo = mergeAndDispose(interiorGlassParts, 'interiorWindowGlassGeo');

  // Downward-facing ceiling liner, central AC ducting & recessed warm LED strips (cull cleanly from overhead cutaway)
  const ceilingLiner = new THREE.PlaneGeometry(0.174, 0.364);
  ceilingLiner.rotateX(Math.PI / 2);
  ceilingLiner.translate(0, 0.232, 0);
  cabinParts.push(paintPart(ceilingLiner, PAL_CREAM_WALL));

  const acCenterDuct = new THREE.PlaneGeometry(0.044, 0.352);
  acCenterDuct.rotateX(Math.PI / 2);
  acCenterDuct.translate(0, 0.229, 0);
  cabinParts.push(paintPart(acCenterDuct, PAL_AC_DUCT));

  for (const xLight of [-0.032, 0.032]) {
    const ledStrip = new THREE.PlaneGeometry(0.008, 0.344);
    ledStrip.rotateX(Math.PI / 2);
    ledStrip.translate(xLight, 0.23, 0);
    cabinParts.push(paintPart(ledStrip, PAL_LED_STRIP));
  }

  // Closed end vestibule bulkheads & glazed sliding/hinged vestibule doors (zero empty black void)
  for (const zBulk of [-0.178, 0.178]) {
    for (const xBulk of [-0.058, 0.058]) {
      cabinParts.push(
        paintPart(new THREE.BoxGeometry(0.062, 0.172, 0.01).translate(xBulk, 0.148, zBulk), PAL_CREAM_WALL)
      );
    }
    cabinParts.push(
      paintPart(new THREE.BoxGeometry(0.056, 0.036, 0.01).translate(0, 0.216, zBulk), PAL_CREAM_WALL)
    );
    // Door jamb posts, lower solid leaf, side door stiles, upper header, glazed observation window & brushed handle
    for (const xJamb of [-0.026, 0.026]) {
      cabinParts.push(
        paintPart(new THREE.BoxGeometry(0.004, 0.136, 0.011).translate(xJamb, 0.13, zBulk), PAL_FRAME_GUNMETAL)
      );
    }
    cabinParts.push(
      paintPart(new THREE.BoxGeometry(0.048, 0.084, 0.007).translate(0, 0.104, zBulk), PAL_DOOR_LEAF),
      paintPart(new THREE.BoxGeometry(0.012, 0.044, 0.007).translate(-0.018, 0.168, zBulk), PAL_DOOR_LEAF),
      paintPart(new THREE.BoxGeometry(0.012, 0.044, 0.007).translate(0.018, 0.168, zBulk), PAL_DOOR_LEAF),
      paintPart(new THREE.BoxGeometry(0.048, 0.012, 0.007).translate(0, 0.194, zBulk), PAL_DOOR_LEAF),
      paintPart(new THREE.BoxGeometry(0.024, 0.04, 0.004).translate(0, 0.168, zBulk), PAL_DOOR_GLASS),
      paintPart(
        new THREE.BoxGeometry(0.003, 0.014, 0.011).translate(0.016, 0.128, zBulk),
        PAL_STEEL_BRUSHED
      )
    );
  }
  const cabinGeo = mergeAndDispose(cabinParts, 'cabinGeo');

  // Standard Chair Car (CC): 6 rows x 4 (2+2) contoured beveled cushions, armrests, headrests & overhead luggage racks
  const chairCcParts: THREE.BufferGeometry[] = [];
  for (const zRow of [-0.12, -0.072, -0.024, 0.024, 0.072, 0.12]) {
    for (const xCol of [-0.068, -0.036, 0.036, 0.068]) {
      const pedestal = paintPart(
        new THREE.BoxGeometry(0.013, 0.022, 0.016).translate(xCol, 0.074, zRow),
        PAL_FRAME_GUNMETAL
      );
      const cushion = paintPart(
        createBeveledBox(0.026, 0.01, 0.026, 0.0022).translate(xCol, 0.09, zRow),
        PAL_NAVY_UPHOLSTERY
      );
      const backrest = createBeveledBox(0.025, 0.038, 0.0085, 0.002);
      backrest.rotateX(-0.18);
      backrest.translate(xCol, 0.112, zRow - 0.011);
      paintPart(backrest, PAL_COBALT_ACCENT);
      const headrest = paintPart(
        createBeveledBox(0.021, 0.012, 0.009, 0.002).translate(xCol, 0.132, zRow - 0.0135),
        PAL_NAVY_UPHOLSTERY
      );
      chairCcParts.push(pedestal, cushion, backrest, headrest);
    }
    for (const xArm of [-0.083, -0.052, -0.021, 0.021, 0.052, 0.083]) {
      chairCcParts.push(
        paintPart(
          createBeveledBox(0.0035, 0.005, 0.022, 0.001).translate(xArm, 0.104, zRow),
          PAL_FRAME_GUNMETAL
        )
      );
    }
  }
  for (const xRackSign of [-1, 1] as const) {
    chairCcParts.push(
      paintPart(
        new THREE.BoxGeometry(0.032, 0.004, 0.308).translate(xRackSign * 0.064, 0.205, 0),
        PAL_STEEL_BRUSHED
      ),
      paintPart(
        new THREE.BoxGeometry(0.003, 0.007, 0.308).translate(xRackSign * 0.048, 0.209, 0),
        PAL_STEEL_BRUSHED
      )
    );
  }
  const chairCcInteriorGeo = mergeAndDispose(chairCcParts, 'chairCcInteriorGeo');

  // Executive Chair / High-Speed (EC / BULLET_HS): 5 spacious 2+1 plush beveled recliners, brushed armrests & racks
  const chairEcParts: THREE.BufferGeometry[] = [];
  for (const zRow of [-0.116, -0.058, 0, 0.058, 0.116]) {
    for (const xCol of [-0.066, -0.026, 0.058]) {
      const pedestal = paintPart(
        new THREE.BoxGeometry(0.016, 0.022, 0.018).translate(xCol, 0.074, zRow),
        PAL_FRAME_GUNMETAL
      );
      const cushion = paintPart(
        createBeveledBox(0.033, 0.012, 0.03, 0.0026).translate(xCol, 0.091, zRow),
        PAL_WINE_1A_EC
      );
      const backrest = createBeveledBox(0.032, 0.042, 0.0095, 0.0022);
      backrest.rotateX(-0.2);
      backrest.translate(xCol, 0.114, zRow - 0.013);
      paintPart(backrest, PAL_WINE_1A_EC);
      const headrest = paintPart(
        createBeveledBox(0.026, 0.014, 0.01, 0.0022).translate(xCol, 0.136, zRow - 0.016),
        PAL_CREAM_WALL
      );
      chairEcParts.push(pedestal, cushion, backrest, headrest);
    }
    for (const xArm of [-0.084, -0.046, -0.008, 0.039, 0.077]) {
      chairEcParts.push(
        paintPart(
          createBeveledBox(0.004, 0.0055, 0.026, 0.0012).translate(xArm, 0.105, zRow),
          PAL_STEEL_BRUSHED
        )
      );
    }
  }
  for (const xRackSign of [-1, 1] as const) {
    chairEcParts.push(
      paintPart(
        new THREE.BoxGeometry(0.032, 0.004, 0.308).translate(xRackSign * 0.064, 0.205, 0),
        PAL_STEEL_BRUSHED
      ),
      paintPart(
        new THREE.BoxGeometry(0.003, 0.007, 0.308).translate(xRackSign * 0.048, 0.209, 0),
        PAL_STEEL_BRUSHED
      )
    );
  }
  const chairEcInteriorGeo = mergeAndDispose(chairEcParts, 'chairEcInteriorGeo');

  // AC First Class (H1 / 1A): Solid cream coupe walls, proportional wine-velvet Lower+Upper berths, bolsters, teak tables & side ladder
  const berth1aParts: THREE.BufferGeometry[] = [];
  for (const zBay of [-0.114, -0.038, 0.038, 0.114]) {
    for (const zDir of [-1, 1]) {
      const lowerFrame = paintPart(
        new THREE.BoxGeometry(0.094, 0.007, 0.027).translate(-0.039, 0.068, zBay + zDir * 0.0195),
        PAL_FRAME_GUNMETAL
      );
      const plushLower = paintPart(
        createBeveledBox(0.092, 0.021, 0.0255, 0.0028).translate(-0.039, 0.081, zBay + zDir * 0.0195),
        PAL_WINE_1A_EC
      );
      const plushBack = paintPart(
        createBeveledBox(0.088, 0.038, 0.008, 0.002).translate(-0.039, 0.113, zBay + zDir * 0.0305),
        PAL_WINE_1A_EC
      );
      const bolster = paintPart(
        createBeveledBox(0.02, 0.01, 0.018, 0.002).translate(-0.072, 0.097, zBay + zDir * 0.0195),
        PAL_CREAM_WALL
      );
      // Clear, unmistakable 1A Upper Berth above Lower Berth (zero middle berth, zero side berths)
      const upperFrame = paintPart(
        new THREE.BoxGeometry(0.092, 0.0045, 0.027).translate(-0.039, 0.183, zBay + zDir * 0.0195),
        PAL_STEEL_BRUSHED
      );
      const plushUpper = paintPart(
        createBeveledBox(0.09, 0.015, 0.0255, 0.0024).translate(-0.039, 0.192, zBay + zDir * 0.0195),
        PAL_WINE_1A_EC
      );
      const upperBack = paintPart(
        createBeveledBox(0.086, 0.022, 0.0065, 0.0016).translate(-0.039, 0.21, zBay + zDir * 0.0305),
        PAL_WINE_1A_EC
      );
      const upperBolster = paintPart(
        createBeveledBox(0.018, 0.008, 0.016, 0.0018).translate(-0.07, 0.202, zBay + zDir * 0.0195),
        PAL_CREAM_WALL
      );
      const upperRail = paintPart(
        new THREE.BoxGeometry(0.082, 0.003, 0.003).translate(-0.039, 0.203, zBay + zDir * 0.0075),
        PAL_STEEL_BRUSHED
      );
      berth1aParts.push(
        lowerFrame,
        plushLower,
        plushBack,
        bolster,
        upperFrame,
        plushUpper,
        upperBack,
        upperBolster,
        upperRail
      );
    }
    // Folding teak console table + off-center coupe ladder tucked cleanly along the left (-Z) partition jamb
    const winTable = paintPart(
      createBeveledBox(0.02, 0.005, 0.024, 0.0012).translate(-0.074, 0.122, zBay),
      PAL_TEAK_TABLE
    );
    const tableBracket = paintPart(
      new THREE.BoxGeometry(0.014, 0.012, 0.005).translate(-0.079, 0.114, zBay),
      PAL_STEEL_BRUSHED
    );
    const ladderPostL = paintPart(
      new THREE.CylinderGeometry(0.0016, 0.0016, 0.136, 6).translate(0.013, 0.132, zBay - 0.0315),
      PAL_STEEL_BRUSHED
    );
    const ladderPostR = paintPart(
      new THREE.CylinderGeometry(0.0016, 0.0016, 0.136, 6).translate(0.013, 0.132, zBay - 0.0225),
      PAL_STEEL_BRUSHED
    );
    const corridorLowerWall = paintPart(
      new THREE.BoxGeometry(0.006, 0.084, 0.036).translate(0.026, 0.105, zBay),
      PAL_CREAM_WALL
    );
    const corridorHeader = paintPart(
      new THREE.BoxGeometry(0.006, 0.02, 0.074).translate(0.026, 0.222, zBay),
      PAL_CREAM_WALL
    );
    berth1aParts.push(
      winTable,
      tableBracket,
      ladderPostL,
      ladderPostR,
      corridorLowerWall,
      corridorHeader
    );
    for (const rungY of [0.098, 0.128, 0.158, 0.186]) {
      berth1aParts.push(
        paintPart(
          new THREE.BoxGeometry(0.003, 0.003, 0.009).translate(0.013, rungY, zBay - 0.027),
          PAL_STEEL_BRUSHED
        )
      );
    }
    for (const bracketY of [0.072, 0.136, 0.188]) {
      berth1aParts.push(
        paintPart(
          new THREE.BoxGeometry(0.008, 0.003, 0.005).translate(0.009, bracketY, zBay - 0.0315),
          PAL_STEEL_BRUSHED
        )
      );
    }
  }
  // Solid continuous full-height coupe partition pillars (zero half-open middle cutout)
  for (const zPart of [-0.15, -0.076, 0, 0.076, 0.15]) {
    berth1aParts.push(
      paintPart(new THREE.BoxGeometry(0.112, 0.168, 0.006).translate(-0.032, 0.147, zPart), PAL_CREAM_WALL),
      paintPart(new THREE.BoxGeometry(0.005, 0.168, 0.008).translate(0.025, 0.147, zPart), PAL_STEEL_BRUSHED)
    );
  }
  const berth1aInteriorGeo = mergeAndDispose(berth1aParts, 'berth1aInteriorGeo');

  // AC 2-Tier (A1 / A2 / 2A): Solid full-height cream bay dividers, proportional deep-navy 2-tier berths & partition-side ladder
  const berth2Parts: THREE.BufferGeometry[] = [];
  for (const zBay of [-0.114, -0.038, 0.038, 0.114]) {
    for (const zDir of [-1, 1]) {
      const lowerFrame = paintPart(
        new THREE.BoxGeometry(0.078, 0.006, 0.0265).translate(-0.048, 0.068, zBay + zDir * 0.0195),
        PAL_FRAME_GUNMETAL
      );
      const wideLower = paintPart(
        createBeveledBox(0.076, 0.021, 0.025, 0.0024).translate(-0.048, 0.081, zBay + zDir * 0.0195),
        PAL_NAVY_UPHOLSTERY
      );
      const back = paintPart(
        createBeveledBox(0.074, 0.04, 0.008, 0.002).translate(-0.048, 0.113, zBay + zDir * 0.03),
        PAL_NAVY_UPHOLSTERY
      );
      const upperFrame = paintPart(
        new THREE.BoxGeometry(0.076, 0.004, 0.026).translate(-0.048, 0.199, zBay + zDir * 0.0195),
        PAL_STEEL_BRUSHED
      );
      const wideUpper = paintPart(
        createBeveledBox(0.074, 0.01, 0.0245, 0.002).translate(-0.048, 0.205, zBay + zDir * 0.0195),
        PAL_NAVY_UPHOLSTERY
      );
      const upperGuard = paintPart(
        new THREE.BoxGeometry(0.066, 0.003, 0.003).translate(-0.048, 0.213, zBay + zDir * 0.0075),
        PAL_STEEL_BRUSHED
      );
      berth2Parts.push(lowerFrame, wideLower, back, upperFrame, wideUpper, upperGuard);
    }
    const sideLowerFrame = paintPart(
      new THREE.BoxGeometry(0.033, 0.006, 0.06).translate(0.068, 0.068, zBay),
      PAL_FRAME_GUNMETAL
    );
    const sideLower = paintPart(
      createBeveledBox(0.032, 0.021, 0.058, 0.0022).translate(0.068, 0.081, zBay),
      PAL_NAVY_UPHOLSTERY
    );
    const sideBack = paintPart(
      createBeveledBox(0.007, 0.032, 0.054, 0.0018).translate(0.082, 0.106, zBay),
      PAL_NAVY_UPHOLSTERY
    );
    const sideUpperFrame = paintPart(
      new THREE.BoxGeometry(0.032, 0.004, 0.06).translate(0.068, 0.199, zBay),
      PAL_STEEL_BRUSHED
    );
    const sideUpper = paintPart(
      createBeveledBox(0.031, 0.009, 0.058, 0.002).translate(0.068, 0.205, zBay),
      PAL_NAVY_UPHOLSTERY
    );
    const sideUpperGuard = paintPart(
      new THREE.BoxGeometry(0.003, 0.003, 0.05).translate(0.053, 0.213, zBay),
      PAL_STEEL_BRUSHED
    );
    const sideStanchion = paintPart(
      new THREE.CylinderGeometry(0.002, 0.002, 0.165, 6).translate(0.051, 0.145, zBay - 0.029),
      PAL_STEEL_BRUSHED
    );
    // Solid continuous full-height cream bay partition (no cutout) + off-center partition-edge ladder
    const solidBayDivider = paintPart(
      new THREE.BoxGeometry(0.076, 0.168, 0.005).translate(-0.048, 0.147, zBay - 0.0355),
      PAL_CREAM_WALL
    );
    const stanchion = paintPart(
      new THREE.CylinderGeometry(0.0022, 0.0022, 0.168, 6).translate(-0.009, 0.147, zBay - 0.0355),
      PAL_STEEL_BRUSHED
    );
    const ladderRailA = paintPart(
      new THREE.CylinderGeometry(0.0016, 0.0016, 0.146, 6).translate(-0.007, 0.136, zBay - 0.0315),
      PAL_STEEL_BRUSHED
    );
    const ladderRailB = paintPart(
      new THREE.CylinderGeometry(0.0016, 0.0016, 0.146, 6).translate(-0.007, 0.136, zBay - 0.0225),
      PAL_STEEL_BRUSHED
    );
    const winLedge = paintPart(
      new THREE.BoxGeometry(0.009, 0.004, 0.022).translate(-0.082, 0.147, zBay),
      PAL_WINDOW_LEDGE
    );
    berth2Parts.push(
      sideLowerFrame,
      sideLower,
      sideBack,
      sideUpperFrame,
      sideUpper,
      sideUpperGuard,
      sideStanchion,
      solidBayDivider,
      stanchion,
      ladderRailA,
      ladderRailB,
      winLedge
    );
    for (const rungY of [0.102, 0.134, 0.166, 0.196]) {
      berth2Parts.push(
        paintPart(
          new THREE.BoxGeometry(0.003, 0.003, 0.009).translate(-0.007, rungY, zBay - 0.027),
          PAL_STEEL_BRUSHED
        )
      );
    }
    for (const bracketY of [0.072, 0.14, 0.203]) {
      berth2Parts.push(
        paintPart(
          new THREE.BoxGeometry(0.006, 0.003, 0.006).translate(-0.01, bracketY, zBay - 0.0315),
          PAL_STEEL_BRUSHED
        )
      );
    }
  }
  berth2Parts.push(
    paintPart(new THREE.BoxGeometry(0.076, 0.168, 0.005).translate(-0.048, 0.147, 0.1495), PAL_CREAM_WALL),
    paintPart(new THREE.CylinderGeometry(0.0022, 0.0022, 0.168, 6).translate(-0.009, 0.147, 0.1495), PAL_STEEL_BRUSHED)
  );
  const berth2TierInteriorGeo = mergeAndDispose(berth2Parts, 'berth2TierInteriorGeo');

  // AC 3-Tier (B1..B5 / 3A): Solid full-height cream bay dividers, proportional beveled 3-tier cushions & partition-side ladder
  const berth3Parts: THREE.BufferGeometry[] = [];
  for (const zBay of [-0.114, -0.038, 0.038, 0.114]) {
    for (const zDir of [-1, 1]) {
      const lowerFrame = paintPart(
        new THREE.BoxGeometry(0.078, 0.006, 0.026).translate(-0.048, 0.068, zBay + zDir * 0.0195),
        PAL_FRAME_GUNMETAL
      );
      const bench = paintPart(
        createBeveledBox(0.076, 0.021, 0.0245, 0.0022).translate(-0.048, 0.081, zBay + zDir * 0.0195),
        PAL_NAVY_UPHOLSTERY
      );
      const back = paintPart(
        createBeveledBox(0.074, 0.038, 0.0075, 0.0018).translate(-0.048, 0.112, zBay + zDir * 0.03),
        PAL_NAVY_UPHOLSTERY
      );
      const middleFrame = paintPart(
        new THREE.BoxGeometry(0.076, 0.0035, 0.023).translate(-0.048, 0.139, zBay + zDir * 0.0205),
        PAL_STEEL_BRUSHED
      );
      const middleBunk = paintPart(
        createBeveledBox(0.074, 0.008, 0.022, 0.0018).translate(-0.048, 0.144, zBay + zDir * 0.0205),
        PAL_NAVY_UPHOLSTERY
      );
      const upperFrame = paintPart(
        new THREE.BoxGeometry(0.078, 0.004, 0.0255).translate(-0.048, 0.199, zBay + zDir * 0.0195),
        PAL_STEEL_BRUSHED
      );
      const upperBunk = paintPart(
        createBeveledBox(0.076, 0.009, 0.024, 0.002).translate(-0.048, 0.205, zBay + zDir * 0.0195),
        PAL_NAVY_UPHOLSTERY
      );
      const upperGuard = paintPart(
        new THREE.BoxGeometry(0.066, 0.003, 0.003).translate(-0.048, 0.213, zBay + zDir * 0.008),
        PAL_STEEL_BRUSHED
      );
      berth3Parts.push(
        lowerFrame,
        bench,
        back,
        middleFrame,
        middleBunk,
        upperFrame,
        upperBunk,
        upperGuard
      );
    }
    const sideLowerFrame = paintPart(
      new THREE.BoxGeometry(0.033, 0.006, 0.06).translate(0.068, 0.068, zBay),
      PAL_FRAME_GUNMETAL
    );
    const sideLower = paintPart(
      createBeveledBox(0.032, 0.021, 0.058, 0.0022).translate(0.068, 0.081, zBay),
      PAL_NAVY_UPHOLSTERY
    );
    const sideBack = paintPart(
      createBeveledBox(0.007, 0.032, 0.054, 0.0018).translate(0.082, 0.106, zBay),
      PAL_NAVY_UPHOLSTERY
    );
    const sideUpperFrame = paintPart(
      new THREE.BoxGeometry(0.032, 0.004, 0.06).translate(0.068, 0.199, zBay),
      PAL_STEEL_BRUSHED
    );
    const sideUpper = paintPart(
      createBeveledBox(0.031, 0.0085, 0.058, 0.002).translate(0.068, 0.205, zBay),
      PAL_NAVY_UPHOLSTERY
    );
    const sideUpperGuard = paintPart(
      new THREE.BoxGeometry(0.003, 0.003, 0.05).translate(0.053, 0.213, zBay),
      PAL_STEEL_BRUSHED
    );
    const sideStanchion = paintPart(
      new THREE.CylinderGeometry(0.002, 0.002, 0.165, 6).translate(0.051, 0.145, zBay - 0.029),
      PAL_STEEL_BRUSHED
    );
    const solidBayDivider = paintPart(
      new THREE.BoxGeometry(0.076, 0.168, 0.005).translate(-0.048, 0.147, zBay - 0.0355),
      PAL_CREAM_WALL
    );
    const bayStanchion = paintPart(
      new THREE.CylinderGeometry(0.0022, 0.0022, 0.168, 6).translate(-0.009, 0.147, zBay - 0.0355),
      PAL_STEEL_BRUSHED
    );
    const ladderRailA = paintPart(
      new THREE.CylinderGeometry(0.0016, 0.0016, 0.146, 6).translate(-0.007, 0.136, zBay - 0.0315),
      PAL_STEEL_BRUSHED
    );
    const ladderRailB = paintPart(
      new THREE.CylinderGeometry(0.0016, 0.0016, 0.146, 6).translate(-0.007, 0.136, zBay - 0.0225),
      PAL_STEEL_BRUSHED
    );
    const winLedge = paintPart(
      new THREE.BoxGeometry(0.009, 0.004, 0.022).translate(-0.082, 0.147, zBay),
      PAL_WINDOW_LEDGE
    );
    berth3Parts.push(
      sideLowerFrame,
      sideLower,
      sideBack,
      sideUpperFrame,
      sideUpper,
      sideUpperGuard,
      sideStanchion,
      solidBayDivider,
      bayStanchion,
      ladderRailA,
      ladderRailB,
      winLedge
    );
    for (const rungY of [0.102, 0.134, 0.166, 0.196]) {
      berth3Parts.push(
        paintPart(
          new THREE.BoxGeometry(0.003, 0.003, 0.009).translate(-0.007, rungY, zBay - 0.027),
          PAL_STEEL_BRUSHED
        )
      );
    }
    for (const bracketY of [0.072, 0.14, 0.203]) {
      berth3Parts.push(
        paintPart(
          new THREE.BoxGeometry(0.006, 0.003, 0.006).translate(-0.01, bracketY, zBay - 0.0315),
          PAL_STEEL_BRUSHED
        )
      );
    }
  }
  berth3Parts.push(
    paintPart(new THREE.BoxGeometry(0.076, 0.168, 0.005).translate(-0.048, 0.147, 0.1495), PAL_CREAM_WALL),
    paintPart(new THREE.CylinderGeometry(0.0022, 0.0022, 0.168, 6).translate(-0.009, 0.147, 0.1495), PAL_STEEL_BRUSHED)
  );
  const berth3TierInteriorGeo = mergeAndDispose(berth3Parts, 'berth3TierInteriorGeo');

  // Sleeper Class (S1..S5 / SL): Sleeker narrower rexine berths, wider aisle, solid cream bay partition blocks, off-center ladder, racks & fans
  const berthSlParts: THREE.BufferGeometry[] = [];
  for (const zBay of [-0.114, -0.038, 0.038, 0.114]) {
    for (const zDir of [-1, 1]) {
      const lowerFrame = paintPart(
        new THREE.BoxGeometry(0.066, 0.005, 0.023).translate(-0.052, 0.068, zBay + zDir * 0.02),
        PAL_FRAME_GUNMETAL
      );
      const bench = paintPart(
        createBeveledBox(0.064, 0.019, 0.0215, 0.002).translate(-0.052, 0.08, zBay + zDir * 0.02),
        PAL_REXINE_SL
      );
      const back = paintPart(
        createBeveledBox(0.062, 0.035, 0.0055, 0.0015).translate(-0.052, 0.11, zBay + zDir * 0.0295),
        PAL_REXINE_SL
      );
      const midFrame = paintPart(
        new THREE.BoxGeometry(0.064, 0.0035, 0.0205).translate(-0.052, 0.137, zBay + zDir * 0.0205),
        PAL_FRAME_GUNMETAL
      );
      const middleBunk = paintPart(
        createBeveledBox(0.062, 0.007, 0.0195, 0.0015).translate(-0.052, 0.142, zBay + zDir * 0.0205),
        PAL_REXINE_SL
      );
      const upFrame = paintPart(
        new THREE.BoxGeometry(0.066, 0.0035, 0.0225).translate(-0.052, 0.197, zBay + zDir * 0.02),
        PAL_FRAME_GUNMETAL
      );
      const upperBunk = paintPart(
        createBeveledBox(0.064, 0.007, 0.021, 0.0016).translate(-0.052, 0.202, zBay + zDir * 0.02),
        PAL_REXINE_SL
      );
      const upperGuard = paintPart(
        new THREE.BoxGeometry(0.056, 0.0028, 0.0028).translate(-0.052, 0.21, zBay + zDir * 0.0095),
        PAL_STEEL_BRUSHED
      );
      berthSlParts.push(
        lowerFrame,
        bench,
        back,
        midFrame,
        middleBunk,
        upFrame,
        upperBunk,
        upperGuard
      );
    }
    const sideLowerFrame = paintPart(
      new THREE.BoxGeometry(0.026, 0.005, 0.052).translate(0.0705, 0.068, zBay),
      PAL_FRAME_GUNMETAL
    );
    const sideLower = paintPart(
      createBeveledBox(0.025, 0.019, 0.05, 0.0018).translate(0.0705, 0.08, zBay),
      PAL_REXINE_SL
    );
    const sideUpperFrame = paintPart(
      new THREE.BoxGeometry(0.025, 0.0035, 0.052).translate(0.0705, 0.196, zBay),
      PAL_FRAME_GUNMETAL
    );
    const sideUpper = paintPart(
      createBeveledBox(0.024, 0.007, 0.05, 0.0015).translate(0.0705, 0.2, zBay),
      PAL_REXINE_SL
    );
    const sideStanchion = paintPart(
      new THREE.CylinderGeometry(0.002, 0.002, 0.16, 6).translate(0.057, 0.143, zBay - 0.026),
      PAL_STEEL_BRUSHED
    );
    // Solid cream bay partition blocks & aisle stanchions cleanly dividing Sleeper bays
    const solidSlDivider = paintPart(
      new THREE.BoxGeometry(0.064, 0.168, 0.005).translate(-0.052, 0.147, zBay - 0.0355),
      PAL_CREAM_WALL
    );
    const slDividerStanchion = paintPart(
      new THREE.CylinderGeometry(0.0022, 0.0022, 0.168, 6).translate(-0.019, 0.147, zBay - 0.0355),
      PAL_STEEL_BRUSHED
    );
    // Off-center climbing ladder anchored beside the -Z bay partition & berth frames
    const slLadderInnerRail = paintPart(
      new THREE.CylinderGeometry(0.0015, 0.0015, 0.144, 6).translate(-0.017, 0.135, zBay - 0.023),
      PAL_STEEL_BRUSHED
    );
    berthSlParts.push(solidSlDivider, slDividerStanchion, slLadderInnerRail);
    for (const rungY of [0.104, 0.138, 0.172, 0.196]) {
      berthSlParts.push(
        paintPart(
          new THREE.BoxGeometry(0.003, 0.003, 0.009).translate(-0.018, rungY, zBay - 0.0275),
          PAL_STEEL_BRUSHED
        )
      );
    }
    for (const bracketY of [0.071, 0.139, 0.198]) {
      berthSlParts.push(
        paintPart(
          new THREE.BoxGeometry(0.005, 0.003, 0.006).translate(-0.02, bracketY, zBay - 0.0315),
          PAL_STEEL_BRUSHED
        )
      );
    }
    // Classic non-AC sleeper cage ceiling fan (hub + guard ring + blades) along center aisle
    const fanRod = paintPart(
      new THREE.CylinderGeometry(0.002, 0.002, 0.01, 6).translate(0.02, 0.228, zBay),
      PAL_FRAME_GUNMETAL
    );
    const fanGuard = paintPart(
      new THREE.CylinderGeometry(0.013, 0.013, 0.0035, 10).translate(0.02, 0.221, zBay),
      PAL_STEEL_BRUSHED
    );
    const fanBladeA = paintPart(
      new THREE.BoxGeometry(0.022, 0.0015, 0.004).translate(0.02, 0.221, zBay),
      PAL_CREAM_WALL
    );
    const fanBladeB = paintPart(
      new THREE.BoxGeometry(0.004, 0.0015, 0.022).translate(0.02, 0.221, zBay),
      PAL_CREAM_WALL
    );
    berthSlParts.push(
      sideLowerFrame,
      sideLower,
      sideUpperFrame,
      sideUpper,
      sideStanchion,
      fanRod,
      fanGuard,
      fanBladeA,
      fanBladeB
    );
  }
  berthSlParts.push(
    paintPart(new THREE.BoxGeometry(0.064, 0.168, 0.005).translate(-0.052, 0.147, 0.1495), PAL_CREAM_WALL),
    paintPart(new THREE.CylinderGeometry(0.0022, 0.0022, 0.168, 6).translate(-0.019, 0.147, 0.1495), PAL_STEEL_BRUSHED),
    paintPart(new THREE.BoxGeometry(0.044, 0.004, 0.308).translate(-0.056, 0.222, 0), PAL_STEEL_BRUSHED),
    paintPart(new THREE.BoxGeometry(0.022, 0.004, 0.308).translate(0.071, 0.219, 0), PAL_STEEL_BRUSHED)
  );
  const berthSlInteriorGeo = mergeAndDispose(berthSlParts, 'berthSlInteriorGeo');

  // Second Sitting / General (D1..D5 / GS): 6 rows of 3+3 beveled ergonomic benches, armrests, central aisle & overhead luggage racks
  const commuterParts: THREE.BufferGeometry[] = [];
  for (const zRow of [-0.12, -0.072, -0.024, 0.024, 0.072, 0.12]) {
    for (const xSideSign of [-1, 1] as const) {
      const benchX = xSideSign * 0.05;
      const benchFrame = paintPart(
        new THREE.BoxGeometry(0.068, 0.005, 0.025).translate(benchX, 0.071, zRow),
        PAL_FRAME_GUNMETAL
      );
      const bench = paintPart(
        createBeveledBox(0.066, 0.017, 0.024, 0.0022).translate(benchX, 0.082, zRow),
        PAL_NAVY_UPHOLSTERY
      );
      const back = createBeveledBox(0.066, 0.039, 0.007, 0.0018);
      back.rotateX(-0.12);
      back.translate(benchX, 0.11, zRow - 0.011);
      paintPart(back, PAL_NAVY_UPHOLSTERY);
      const legOuter = paintPart(
        new THREE.BoxGeometry(0.005, 0.014, 0.015).translate(xSideSign * 0.074, 0.068, zRow),
        PAL_FRAME_GUNMETAL
      );
      const legInner = paintPart(
        new THREE.BoxGeometry(0.005, 0.014, 0.015).translate(xSideSign * 0.026, 0.068, zRow),
        PAL_FRAME_GUNMETAL
      );
      // Aisle + wall end armrests
      const armAisle = paintPart(
        createBeveledBox(0.0035, 0.005, 0.02, 0.001).translate(xSideSign * 0.017, 0.102, zRow),
        PAL_STEEL_BRUSHED
      );
      const armWall = paintPart(
        createBeveledBox(0.0035, 0.005, 0.02, 0.001).translate(xSideSign * 0.082, 0.102, zRow),
        PAL_STEEL_BRUSHED
      );
      commuterParts.push(benchFrame, bench, back, legOuter, legInner, armAisle, armWall);
      // 3-seat ergonomic armrests / dividers across each 3+3 bench flank
      for (const ribDelta of [-0.011, 0.011]) {
        commuterParts.push(
          paintPart(
            createBeveledBox(0.0028, 0.005, 0.02, 0.0008).translate(
              benchX + ribDelta,
              0.101,
              zRow + 0.001
            ),
            PAL_FRAME_GUNMETAL
          )
        );
      }
    }
  }
  for (const xRackSign of [-1, 1] as const) {
    commuterParts.push(
      paintPart(
        new THREE.BoxGeometry(0.036, 0.004, 0.308).translate(xRackSign * 0.062, 0.204, 0),
        PAL_STEEL_BRUSHED
      ),
      paintPart(
        new THREE.BoxGeometry(0.0035, 0.007, 0.308).translate(xRackSign * 0.044, 0.209, 0),
        PAL_STEEL_BRUSHED
      )
    );
    for (const zBracket of [-0.144, -0.048, 0.048, 0.144]) {
      commuterParts.push(
        paintPart(
          new THREE.BoxGeometry(0.036, 0.004, 0.005).translate(xRackSign * 0.062, 0.201, zBracket),
          PAL_FRAME_GUNMETAL
        )
      );
    }
  }
  const commuterGsInteriorGeo = mergeAndDispose(commuterParts, 'commuterGsInteriorGeo');

  // Origin-centered selected seat highlight marker (positioned dynamically on chosen seat)
  const seatHighlightCushion = new THREE.BoxGeometry(0.03, 0.016, 0.03);
  seatHighlightCushion.translate(0, 0.002, 0);
  const seatHighlightRest = new THREE.BoxGeometry(0.028, 0.038, 0.01);
  seatHighlightRest.translate(0, 0.024, -0.011);
  const seatHighlightGeo = mergeAndDispose(
    [seatHighlightCushion, seatHighlightRest],
    'seatHighlightGeo'
  );

  // Scale longitudinal Z cleanly so 0.19 km spacing (~0.341 wu) keeps coaches ~0.324 wu long
  // with tight 0.017 wu gaps bridged by dark gangways (pantograph & cross-section stay fixed)
  const LSCALE = COACH_LONGITUDINAL_SCALE;
  for (const g of [
    bogieGeo,
    locoBogieGeo,
    locoGeo,
    locoRoofGeo,
    locoStripeGeo,
    locoHardwareGeo,
    locoGlassGeo,
    locoMarkerGeo,
    emuNoseGeo,
    emuNoseStripeGeo,
    emuWindshieldGeo,
    coachGeo,
    coachWindowGeo,
    coachFrameGeo,
    coachCurtainGeo,
    coach1aGeo,
    coach1aWindowGeo,
    coach1aFrameGeo,
    coach1aCurtainGeo,
    coachSlGeo,
    coachSlWindowGeo,
    coachSlFrameGeo,
    emuWindowGeo,
    emuFrameGeo,
    coachSkirtGeo,
    coachBoardGeo,
    cabinGeo,
    interiorWindowGlassGeo,
    chairCcInteriorGeo,
    chairEcInteriorGeo,
    berth1aInteriorGeo,
    berth2TierInteriorGeo,
    berth3TierInteriorGeo,
    berthSlInteriorGeo,
    commuterGsInteriorGeo,
    seatHighlightGeo,
    stripeGeo,
    roofGeo,
    gangwayGeo,
    locoCouplerGeo,
    pantographGeo,
    headlightGeo,
    emuHeadlightGeo,
  ]) {
    g.scale(1, 1, LSCALE);
    finalizeGeometry(g, 'scaledTrainAsset');
  }

  // Tuned PBR materials (calibrated for directional + hemisphere lighting without envMap)
  const bogieMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.72,
    metalness: 0.42,
  });
  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.3,
    metalness: 0.32,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.24,
    metalness: 0.22,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.34,
    metalness: 0.48,
  });
  const windowMat = new THREE.MeshStandardMaterial({
    color: '#06101f',
    emissive: '#0c2340',
    emissiveIntensity: 0.28,
    roughness: 0.08,
    metalness: 0.55,
  });
  const cabinWindowMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    emissive: '#1e3a5f',
    emissiveIntensity: 0.18,
    roughness: 0.08,
    metalness: 0.45,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const cabinMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.12,
  });
  const interiorWindowGlassMat = new THREE.MeshStandardMaterial({
    color: '#93c5fd',
    emissive: '#0c2d48',
    emissiveIntensity: 0.32,
    roughness: 0.08,
    metalness: 0.42,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const seatBadgeGeo = finalizeGeometry(new THREE.PlaneGeometry(0.022, 0.013), 'seatBadgeGeo');
  const seatBadgeUvAttr = new THREE.InstancedBufferAttribute(
    new Float32Array(MAX_SEAT_BADGES * 2),
    2
  );
  seatBadgeGeo.setAttribute('aUvCell', seatBadgeUvAttr);

  const seatAtlasByClass = new Map<CoachClassType, THREE.CanvasTexture>();
  const getSeatAtlasTexture = (coachClass: CoachClassType): THREE.CanvasTexture => {
    const existing = seatAtlasByClass.get(coachClass);
    if (existing) return existing;
    const created = createSeatNumberAtlasTexture(buildSeatsForCoach(coachClass));
    seatAtlasByClass.set(coachClass, created);
    return created;
  };
  const defaultSeatAtlasTex = getSeatAtlasTexture('CHAIR_CAR');

  const seatBadgeMat = new THREE.MeshBasicMaterial({
    map: defaultSeatAtlasTex,
    color: '#ffffff',
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.FrontSide,
  });
  seatBadgeMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aUvCell;')
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        #ifdef USE_MAP
          vMapUv = (uv * 0.92 + 0.04) * (1.0 / ${SEAT_ATLAS_COLS}.0) + aUvCell;
        #endif`
      );
  };
  seatBadgeMat.customProgramCacheKey = () => 'bharatrail-seat-atlas-badge-v1';
  const interiorSeatMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.44,
    metalness: 0.22,
  });
  const seatHighlightMat = new THREE.MeshStandardMaterial({
    color: '#fbbf24',
    emissive: '#f59e0b',
    emissiveIntensity: 1.5,
    roughness: 0.25,
    metalness: 0.2,
  });
  const gangwayMat = new THREE.MeshStandardMaterial({
    color: '#263244',
    roughness: 0.76,
    metalness: 0.14,
  });
  const pantoMat = new THREE.MeshStandardMaterial({
    color: '#e2e8f0',
    roughness: 0.26,
    metalness: 0.68,
  });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: '#fef9c3',
    emissive: '#fde047',
    emissiveIntensity: 2.1,
  });
  const locoTrimMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.44,
    metalness: 0.62,
  });
  const markerLampMat = new THREE.MeshStandardMaterial({
    color: '#fca5a5',
    emissive: '#ef4444',
    emissiveIntensity: 1.85,
  });
  const skirtMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.36,
    metalness: 0.46,
  });
  const boardMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.42,
    metalness: 0.08,
  });
  const curtainMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.84,
    metalness: 0.02,
  });
  const acWindowMat = new THREE.MeshStandardMaterial({
    color: '#05080f',
    emissive: '#070d18',
    emissiveIntensity: 0.18,
    roughness: 0.06,
    metalness: 0.74,
    side: THREE.FrontSide,
  });
  const hitBoxMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const selectionRingMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.85,
  });

  return {
    geometries: {
      bogieGeo,
      locoBogieGeo,
      locoGeo,
      locoRoofGeo,
      locoStripeGeo,
      locoHardwareGeo,
      locoGlassGeo,
      locoMarkerGeo,
      emuNoseGeo,
      emuNoseStripeGeo,
      emuWindshieldGeo,
      coachGeo,
      coachWindowGeo,
      coachFrameGeo,
      coachCurtainGeo,
      coach1aGeo,
      coach1aWindowGeo,
      coach1aFrameGeo,
      coach1aCurtainGeo,
      coachSlGeo,
      coachSlWindowGeo,
      coachSlFrameGeo,
      emuWindowGeo,
      emuFrameGeo,
      coachSkirtGeo,
      coachBoardGeo,
      cabinGeo,
      interiorWindowGlassGeo,
      seatBadgeGeo,
      chairCcInteriorGeo,
      chairEcInteriorGeo,
      berth1aInteriorGeo,
      berth2TierInteriorGeo,
      berth3TierInteriorGeo,
      berthSlInteriorGeo,
      commuterGsInteriorGeo,
      seatHighlightGeo,
      stripeGeo,
      roofGeo,
      gangwayGeo,
      locoCouplerGeo,
      pantographGeo,
      headlightGeo,
      emuHeadlightGeo,
      hitBoxGeo,
      seatHitBoxGeo,
      selectionRingGeo,
    },
    materials: {
      bogieMat,
      bodyMat,
      stripeMat,
      roofMat,
      windowMat,
      cabinWindowMat,
      cabinMat,
      interiorWindowGlassMat,
      seatBadgeMat,
      interiorSeatMat,
      seatHighlightMat,
      gangwayMat,
      pantoMat,
      headlightMat,
      locoTrimMat,
      markerLampMat,
      skirtMat,
      boardMat,
      curtainMat,
      acWindowMat,
      hitBoxMat,
      selectionRingMat,
    },
    getSeatAtlasTexture,
    disposeAtlases: () => {
      seatAtlasByClass.forEach((tex) => tex.dispose());
      seatAtlasByClass.clear();
    },
  };
}

export interface UnitRenderSlot {
  trainIdx: number;
  unitIdx: number;
  carSpacingKm: number;
  reverseNose: boolean;
  bogieSlot: number | null;
  locoBogieSlot: number | null;
  locoSlot: number | null;
  locoRoofSlot: number | null;
  locoGlassSlot: number | null;
  locoStripeSlot: number | null;
  locoHardwareSlot: number | null;
  locoMarkerSlot: number | null;
  emuNoseSlot: number | null;
  emuNoseStripeSlot: number | null;
  emuWindshieldSlot: number | null;
  coachSlot: number | null;
  coachWindowSlot: number | null;
  coachFrameSlot: number | null;
  coachCurtainSlot: number | null;
  coach1aSlot: number | null;
  coach1aWindowSlot: number | null;
  coach1aFrameSlot: number | null;
  coach1aCurtainSlot: number | null;
  coachSlSlot: number | null;
  coachSlWindowSlot: number | null;
  coachSlFrameSlot: number | null;
  emuWindowSlot: number | null;
  emuFrameSlot: number | null;
  coachSkirtSlot: number | null;
  coachBoardSlot: number | null;
  cabinSlot: number | null;
  chairCcSlot: number | null;
  chairEcSlot: number | null;
  berth1aSlot: number | null;
  berth2Slot: number | null;
  berth3Slot: number | null;
  berthSlSlot: number | null;
  commuterGsSlot: number | null;
  furnitureKind: CabinFurnitureKind;
  seatAccentHex: string;
  stripeSlot: number | null;
  roofSlot: number | null;
  gangwaySlot: number | null;
  locoCouplerSlot: number | null;
  pantoSlot: number | null;
  headlightSlot: number | null;
  emuHeadlightSlot: number | null;
  bodyColor: string;
  skirtColor: string;
  stripeColor: string;
  roofColor: string;
  curtainColor: string;
  boardColor: string;
}

export interface ConsistRenderLayout {
  slots: UnitRenderSlot[];
  specsByTrain: TrainConsistSpec[];
  counts: {
    bogieCount: number;
    locoBogieCount: number;
    locoCount: number;
    locoRoofCount: number;
    locoGlassCount: number;
    locoStripeCount: number;
    locoHardwareCount: number;
    locoMarkerCount: number;
    emuNoseCount: number;
    emuNoseStripeCount: number;
    emuWindshieldCount: number;
    coachCount: number;
    coachWindowCount: number;
    coachFrameCount: number;
    coachCurtainCount: number;
    coach1aCount: number;
    coach1aWindowCount: number;
    coach1aFrameCount: number;
    coach1aCurtainCount: number;
    coachSlCount: number;
    coachSlWindowCount: number;
    coachSlFrameCount: number;
    emuWindowCount: number;
    emuFrameCount: number;
    coachSkirtCount: number;
    coachBoardCount: number;
    cabinCount: number;
    chairCcCount: number;
    chairEcCount: number;
    berth1aCount: number;
    berth2Count: number;
    berth3Count: number;
    berthSlCount: number;
    commuterGsCount: number;
    stripeCount: number;
    roofCount: number;
    gangwayCount: number;
    locoCouplerCount: number;
    pantoCount: number;
    headlightCount: number;
    emuHeadlightCount: number;
  };
}

export interface ConsistColorMeshRefs {
  locoMesh: THREE.InstancedMesh | null;
  locoRoofMesh: THREE.InstancedMesh | null;
  locoStripeMesh: THREE.InstancedMesh | null;
  emuMesh: THREE.InstancedMesh | null;
  emuMeshStripe: THREE.InstancedMesh | null;
  coachMesh: THREE.InstancedMesh | null;
  coachCurtainMesh: THREE.InstancedMesh | null;
  coach1aMesh: THREE.InstancedMesh | null;
  coach1aCurtainMesh: THREE.InstancedMesh | null;
  coachSlMesh: THREE.InstancedMesh | null;
  coachSkirtMesh: THREE.InstancedMesh | null;
  coachBoardMesh: THREE.InstancedMesh | null;
  stripeMesh: THREE.InstancedMesh | null;
  roofMesh: THREE.InstancedMesh | null;
  chairCcMesh: THREE.InstancedMesh | null;
  chairEcMesh: THREE.InstancedMesh | null;
  berth1aMesh: THREE.InstancedMesh | null;
  berth2Mesh: THREE.InstancedMesh | null;
  berth3Mesh: THREE.InstancedMesh | null;
  berthSlMesh: THREE.InstancedMesh | null;
  commuterGsMesh: THREE.InstancedMesh | null;
}

/**
 * Shared flat InstancedMesh slot allocator guaranteeing 100% identical 20.5m locomotive
 * and 23.54m tier-matched LHB/EMU coach parity across corridor and horizontal views.
 */
export function buildConsistRenderLayout(trains: Train[]): ConsistRenderLayout {
  const slots: UnitRenderSlot[] = [];
  const specsByTrain: TrainConsistSpec[] = [];

  let bogieCount = 0;
  let locoBogieCount = 0;
  let locoCount = 0;
  let locoRoofCount = 0;
  let locoGlassCount = 0;
  let locoStripeCount = 0;
  let locoHardwareCount = 0;
  let locoMarkerCount = 0;
  let emuNoseCount = 0;
  let emuNoseStripeCount = 0;
  let emuWindshieldCount = 0;
  let coachCount = 0;
  let coachWindowCount = 0;
  let coachFrameCount = 0;
  let coachCurtainCount = 0;
  let coach1aCount = 0;
  let coach1aWindowCount = 0;
  let coach1aFrameCount = 0;
  let coach1aCurtainCount = 0;
  let coachSlCount = 0;
  let coachSlWindowCount = 0;
  let coachSlFrameCount = 0;
  let emuWindowCount = 0;
  let emuFrameCount = 0;
  let coachSkirtCount = 0;
  let coachBoardCount = 0;
  let cabinCount = 0;
  let chairCcCount = 0;
  let chairEcCount = 0;
  let berth1aCount = 0;
  let berth2Count = 0;
  let berth3Count = 0;
  let berthSlCount = 0;
  let commuterGsCount = 0;
  let stripeCount = 0;
  let roofCount = 0;
  let gangwayCount = 0;
  let locoCouplerCount = 0;
  let pantoCount = 0;
  let headlightCount = 0;
  let emuHeadlightCount = 0;

  trains.forEach((train, trainIdx) => {
    const spec = getTrainConsistSpec(train.category);
    const unitSpecs = buildTrainConsistUnits(train);
    specsByTrain.push(spec);

    for (let u = 0; u < spec.totalUnits; u++) {
      const isFirst = u === 0;
      const isLast = u === spec.totalUnits - 1;
      const isEmuNose = spec.isEmu && (isFirst || isLast);
      const isLoco = !spec.isEmu && isFirst;
      const isCoach = !isEmuNose && !isLoco;
      const hasPanto = spec.pantographUnits.includes(u);
      const hasGangway = !isLast && !isLoco;
      const hasLocoCoupler = isLoco && spec.totalUnits > 1;
      const unitSpacingKm = u === 1 && !spec.isEmu ? LOCO_COACH_SPACING_KM : spec.carSpacingKm;
      const unitMeta = unitSpecs[u];
      const furnitureKind: CabinFurnitureKind = isCoach
        ? (unitMeta?.furnitureKind ?? 'CHAIR_CC')
        : 'NONE';
      const seatAccentHex = unitMeta?.seatAccentHex ?? '#1d4ed8';
      const coachStyle = isCoach ? getCoachExteriorStyle(train.category, unitMeta) : null;
      const shellVariant: CoachShellVariant = coachStyle?.shellVariant ?? 'COACH_AC';

      const bodyColor = isCoach ? coachStyle!.bodyColor : spec.leadBodyColor;
      const skirtColor = coachStyle?.skirtColor ?? '#94a3b8';
      const stripeColor = isCoach ? coachStyle!.stripeColor : spec.leadStripeColor;
      const roofColor = isCoach ? coachStyle!.roofColor : spec.leadRoofColor;
      const curtainColor = coachStyle?.curtainColor ?? '#fef3c7';
      const boardColor = coachStyle?.boardColor ?? '#f8fafc';
      const hasCurtain = Boolean(coachStyle?.curtainColor);

      const is1aShell = isCoach && shellVariant === 'COACH_1A';
      const isSlShell = isCoach && shellVariant === 'COACH_SL';
      const isEmuShell = isCoach && shellVariant === 'COACH_EMU';
      const isAcShell = isCoach && (shellVariant === 'COACH_AC' || isEmuShell);

      slots.push({
        trainIdx,
        unitIdx: u,
        carSpacingKm: unitSpacingKm,
        reverseNose: spec.isEmu && isLast,
        bogieSlot: !isLoco ? bogieCount++ : null,
        locoBogieSlot: isLoco ? locoBogieCount++ : null,
        locoSlot: isLoco ? locoCount++ : null,
        locoRoofSlot: isLoco ? locoRoofCount++ : null,
        locoGlassSlot: isLoco ? locoGlassCount++ : null,
        locoStripeSlot: isLoco ? locoStripeCount++ : null,
        locoHardwareSlot: isLoco ? locoHardwareCount++ : null,
        locoMarkerSlot: isLoco ? locoMarkerCount++ : null,
        emuNoseSlot: isEmuNose ? emuNoseCount++ : null,
        emuNoseStripeSlot: isEmuNose ? emuNoseStripeCount++ : null,
        emuWindshieldSlot: isEmuNose ? emuWindshieldCount++ : null,
        coachSlot: isAcShell ? coachCount++ : null,
        coachWindowSlot: isCoach && shellVariant === 'COACH_AC' ? coachWindowCount++ : null,
        coachFrameSlot: isCoach && shellVariant === 'COACH_AC' ? coachFrameCount++ : null,
        coachCurtainSlot:
          isCoach && !is1aShell && !isSlShell && hasCurtain ? coachCurtainCount++ : null,
        coach1aSlot: is1aShell ? coach1aCount++ : null,
        coach1aWindowSlot: is1aShell ? coach1aWindowCount++ : null,
        coach1aFrameSlot: is1aShell ? coach1aFrameCount++ : null,
        coach1aCurtainSlot: is1aShell && hasCurtain ? coach1aCurtainCount++ : null,
        coachSlSlot: isSlShell ? coachSlCount++ : null,
        coachSlWindowSlot: isSlShell ? coachSlWindowCount++ : null,
        coachSlFrameSlot: isSlShell ? coachSlFrameCount++ : null,
        emuWindowSlot: isEmuShell ? emuWindowCount++ : null,
        emuFrameSlot: isEmuShell ? emuFrameCount++ : null,
        coachSkirtSlot: isCoach ? coachSkirtCount++ : null,
        coachBoardSlot: isCoach ? coachBoardCount++ : null,
        cabinSlot: isCoach ? cabinCount++ : null,
        chairCcSlot: furnitureKind === 'CHAIR_CC' ? chairCcCount++ : null,
        chairEcSlot: furnitureKind === 'CHAIR_EC' ? chairEcCount++ : null,
        berth1aSlot: furnitureKind === 'BERTH_1A' ? berth1aCount++ : null,
        berth2Slot: furnitureKind === 'BERTH_2A' ? berth2Count++ : null,
        berth3Slot: furnitureKind === 'BERTH_3A' ? berth3Count++ : null,
        berthSlSlot: furnitureKind === 'BERTH_SL' ? berthSlCount++ : null,
        commuterGsSlot: furnitureKind === 'COMMUTER_GS' ? commuterGsCount++ : null,
        furnitureKind,
        seatAccentHex,
        stripeSlot: isCoach ? stripeCount++ : null,
        roofSlot: isCoach ? roofCount++ : null,
        gangwaySlot: hasGangway ? gangwayCount++ : null,
        locoCouplerSlot: hasLocoCoupler ? locoCouplerCount++ : null,
        pantoSlot: hasPanto ? pantoCount++ : null,
        headlightSlot: isLoco ? headlightCount++ : null,
        emuHeadlightSlot: spec.isEmu && isFirst ? emuHeadlightCount++ : null,
        bodyColor,
        skirtColor,
        stripeColor,
        roofColor,
        curtainColor,
        boardColor,
      });
    }
  });

  return {
    slots,
    specsByTrain,
    counts: {
      bogieCount,
      locoBogieCount,
      locoCount,
      locoRoofCount,
      locoGlassCount,
      locoStripeCount,
      locoHardwareCount,
      locoMarkerCount,
      emuNoseCount,
      emuNoseStripeCount,
      emuWindshieldCount,
      coachCount,
      coachWindowCount,
      coachFrameCount,
      coachCurtainCount,
      coach1aCount,
      coach1aWindowCount,
      coach1aFrameCount,
      coach1aCurtainCount,
      coachSlCount,
      coachSlWindowCount,
      coachSlFrameCount,
      emuWindowCount,
      emuFrameCount,
      coachSkirtCount,
      coachBoardCount,
      cabinCount,
      chairCcCount,
      chairEcCount,
      berth1aCount,
      berth2Count,
      berth3Count,
      berthSlCount,
      commuterGsCount,
      stripeCount,
      roofCount,
      gangwayCount,
      locoCouplerCount,
      pantoCount,
      headlightCount,
      emuHeadlightCount,
    },
  };
}

/**
 * Applies per-instance body, skirt, stripe, roof, board, and interior seat colors cleanly once per layout build.
 */
export function applyConsistInstanceColors(
  slots: UnitRenderSlot[],
  meshes: ConsistColorMeshRefs
): void {
  const color = new THREE.Color();
  const {
    locoMesh,
    locoRoofMesh,
    locoStripeMesh,
    emuMesh,
    emuMeshStripe,
    coachMesh,
    coachCurtainMesh,
    coach1aMesh,
    coach1aCurtainMesh,
    coachSlMesh,
    coachSkirtMesh,
    coachBoardMesh,
    stripeMesh,
    roofMesh,
    chairCcMesh,
    chairEcMesh,
    berth1aMesh,
    berth2Mesh,
    berth3Mesh,
    berthSlMesh,
    commuterGsMesh,
  } = meshes;

  for (const slot of slots) {
    if (slot.locoSlot !== null && locoMesh) {
      color.set(slot.bodyColor);
      locoMesh.setColorAt(slot.locoSlot, color);
    }
    if (slot.locoRoofSlot !== null && locoRoofMesh) {
      color.set(slot.roofColor);
      locoRoofMesh.setColorAt(slot.locoRoofSlot, color);
    }
    if (slot.locoStripeSlot !== null && locoStripeMesh) {
      color.set(slot.stripeColor);
      locoStripeMesh.setColorAt(slot.locoStripeSlot, color);
    }
    if (slot.emuNoseSlot !== null && emuMesh) {
      color.set(slot.bodyColor);
      emuMesh.setColorAt(slot.emuNoseSlot, color);
    }
    if (slot.emuNoseStripeSlot !== null && emuMeshStripe) {
      color.set(slot.stripeColor);
      emuMeshStripe.setColorAt(slot.emuNoseStripeSlot, color);
    }
    if (slot.coachSlot !== null && coachMesh) {
      color.set(slot.bodyColor);
      coachMesh.setColorAt(slot.coachSlot, color);
    }
    if (slot.coach1aSlot !== null && coach1aMesh) {
      color.set(slot.bodyColor);
      coach1aMesh.setColorAt(slot.coach1aSlot, color);
    }
    if (slot.coachSlSlot !== null && coachSlMesh) {
      color.set(slot.bodyColor);
      coachSlMesh.setColorAt(slot.coachSlSlot, color);
    }
    if (slot.coachSkirtSlot !== null && coachSkirtMesh) {
      color.set(slot.skirtColor);
      coachSkirtMesh.setColorAt(slot.coachSkirtSlot, color);
    }
    if (slot.coachBoardSlot !== null && coachBoardMesh) {
      color.set(slot.boardColor);
      coachBoardMesh.setColorAt(slot.coachBoardSlot, color);
    }
    if (slot.coachCurtainSlot !== null && coachCurtainMesh) {
      color.set(slot.curtainColor);
      coachCurtainMesh.setColorAt(slot.coachCurtainSlot, color);
    }
    if (slot.coach1aCurtainSlot !== null && coach1aCurtainMesh) {
      color.set(slot.curtainColor);
      coach1aCurtainMesh.setColorAt(slot.coach1aCurtainSlot, color);
    }
    if (slot.stripeSlot !== null && stripeMesh) {
      color.set(slot.stripeColor);
      stripeMesh.setColorAt(slot.stripeSlot, color);
    }
    if (slot.roofSlot !== null && roofMesh) {
      color.set(slot.roofColor);
      roofMesh.setColorAt(slot.roofSlot, color);
    }
    if (slot.chairCcSlot !== null && chairCcMesh) {
      color.set('#ffffff');
      chairCcMesh.setColorAt(slot.chairCcSlot, color);
    }
    if (slot.chairEcSlot !== null && chairEcMesh) {
      color.set('#ffffff');
      chairEcMesh.setColorAt(slot.chairEcSlot, color);
    }
    if (slot.berth1aSlot !== null && berth1aMesh) {
      color.set('#ffffff');
      berth1aMesh.setColorAt(slot.berth1aSlot, color);
    }
    if (slot.berth2Slot !== null && berth2Mesh) {
      color.set('#ffffff');
      berth2Mesh.setColorAt(slot.berth2Slot, color);
    }
    if (slot.berth3Slot !== null && berth3Mesh) {
      color.set('#ffffff');
      berth3Mesh.setColorAt(slot.berth3Slot, color);
    }
    if (slot.berthSlSlot !== null && berthSlMesh) {
      color.set('#ffffff');
      berthSlMesh.setColorAt(slot.berthSlSlot, color);
    }
    if (slot.commuterGsSlot !== null && commuterGsMesh) {
      color.set('#ffffff');
      commuterGsMesh.setColorAt(slot.commuterGsSlot, color);
    }
  }

  if (locoMesh?.instanceColor) locoMesh.instanceColor.needsUpdate = true;
  if (locoRoofMesh?.instanceColor) locoRoofMesh.instanceColor.needsUpdate = true;
  if (locoStripeMesh?.instanceColor) locoStripeMesh.instanceColor.needsUpdate = true;
  if (emuMesh?.instanceColor) emuMesh.instanceColor.needsUpdate = true;
  if (emuMeshStripe?.instanceColor) emuMeshStripe.instanceColor.needsUpdate = true;
  if (coachMesh?.instanceColor) coachMesh.instanceColor.needsUpdate = true;
  if (coach1aMesh?.instanceColor) coach1aMesh.instanceColor.needsUpdate = true;
  if (coachSlMesh?.instanceColor) coachSlMesh.instanceColor.needsUpdate = true;
  if (coachSkirtMesh?.instanceColor) coachSkirtMesh.instanceColor.needsUpdate = true;
  if (coachBoardMesh?.instanceColor) coachBoardMesh.instanceColor.needsUpdate = true;
  if (coachCurtainMesh?.instanceColor) coachCurtainMesh.instanceColor.needsUpdate = true;
  if (coach1aCurtainMesh?.instanceColor) coach1aCurtainMesh.instanceColor.needsUpdate = true;
  if (stripeMesh?.instanceColor) stripeMesh.instanceColor.needsUpdate = true;
  if (roofMesh?.instanceColor) roofMesh.instanceColor.needsUpdate = true;
  if (chairCcMesh?.instanceColor) chairCcMesh.instanceColor.needsUpdate = true;
  if (chairEcMesh?.instanceColor) chairEcMesh.instanceColor.needsUpdate = true;
  if (berth1aMesh?.instanceColor) berth1aMesh.instanceColor.needsUpdate = true;
  if (berth2Mesh?.instanceColor) berth2Mesh.instanceColor.needsUpdate = true;
  if (berth3Mesh?.instanceColor) berth3Mesh.instanceColor.needsUpdate = true;
  if (berthSlMesh?.instanceColor) berthSlMesh.instanceColor.needsUpdate = true;
  if (commuterGsMesh?.instanceColor) commuterGsMesh.instanceColor.needsUpdate = true;
}

export function TrainFleet({
  corridor,
  stations,
  trains,
  telemetryByTrain,
  assignedPlatformsByTrain,
  cameraMode = 'OVERVIEW',
  simSpeed = 1,
  selectedTrainNumber,
  selectedCoachUnitIdx = null,
  selectedSeatNumber = null,
  showTrainLabels = true,
  onSelectTrain,
  trainPoseMapRef,
  activeSeatPoseRef,
}: TrainFleetProps) {
  const curve = useMemo(() => buildCorridorCurve(corridor.waypoints), [corridor.waypoints]);
  const wuPerKm = useMemo(
    () => curve.getLength() / Math.max(1, corridor.totalDistanceKm),
    [corridor.totalDistanceKm, curve]
  );
  const stationLayouts = useMemo(
    () => stations.map((s) => computeStationTrackLayout(s, corridor.totalDistanceKm, stations)),
    [corridor.totalDistanceKm, stations]
  );
  const reversingConnectors = useMemo(
    () =>
      computeTerminusReversingConnectors(
        curve,
        stationLayouts,
        corridor.totalDistanceKm,
        isLatLngInsideIndiaMainland
      ),
    [corridor.totalDistanceKm, curve, stationLayouts]
  );
  const midTerminusBounds = useMemo(
    () => buildMidTerminusStopBounds(stationLayouts, reversingConnectors, corridor.totalDistanceKm),
    [corridor.totalDistanceKm, reversingConnectors, stationLayouts]
  );
  const reversingConnectorsRef = useRef(reversingConnectors);
  reversingConnectorsRef.current = reversingConnectors;
  const midTerminusBoundsRef = useRef(midTerminusBounds);
  midTerminusBoundsRef.current = midTerminusBounds;

  const leadGroupRefs = useRef<Record<string, THREE.Group | null>>({});
  const bogieMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoBogieMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoRoofMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoGlassMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoStripeMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoHardwareMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoMarkerMeshRef = useRef<THREE.InstancedMesh>(null);
  const emuNoseMeshRef = useRef<THREE.InstancedMesh>(null);
  const emuNoseStripeMeshRef = useRef<THREE.InstancedMesh>(null);
  const emuWindshieldMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachWindowMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachFrameMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachCurtainMeshRef = useRef<THREE.InstancedMesh>(null);
  const coach1aMeshRef = useRef<THREE.InstancedMesh>(null);
  const coach1aWindowMeshRef = useRef<THREE.InstancedMesh>(null);
  const coach1aFrameMeshRef = useRef<THREE.InstancedMesh>(null);
  const coach1aCurtainMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachSlMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachSlWindowMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachSlFrameMeshRef = useRef<THREE.InstancedMesh>(null);
  const emuWindowMeshRef = useRef<THREE.InstancedMesh>(null);
  const emuFrameMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachSkirtMeshRef = useRef<THREE.InstancedMesh>(null);
  const coachBoardMeshRef = useRef<THREE.InstancedMesh>(null);
  const cabinMeshRef = useRef<THREE.InstancedMesh>(null);
  const interiorWindowGlassMeshRef = useRef<THREE.InstancedMesh>(null);
  const seatBadgeMeshRef = useRef<THREE.InstancedMesh>(null);
  const chairCcMeshRef = useRef<THREE.InstancedMesh>(null);
  const chairEcMeshRef = useRef<THREE.InstancedMesh>(null);
  const berth1aMeshRef = useRef<THREE.InstancedMesh>(null);
  const berth2MeshRef = useRef<THREE.InstancedMesh>(null);
  const berth3MeshRef = useRef<THREE.InstancedMesh>(null);
  const berthSlMeshRef = useRef<THREE.InstancedMesh>(null);
  const commuterGsMeshRef = useRef<THREE.InstancedMesh>(null);
  const seatHighlightMeshRef = useRef<THREE.Mesh>(null);
  const stripeMeshRef = useRef<THREE.InstancedMesh>(null);
  const roofMeshRef = useRef<THREE.InstancedMesh>(null);
  const gangwayMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoCouplerMeshRef = useRef<THREE.InstancedMesh>(null);
  const pantoMeshRef = useRef<THREE.InstancedMesh>(null);
  const headlightMeshRef = useRef<THREE.InstancedMesh>(null);
  const emuHeadlightMeshRef = useRef<THREE.InstancedMesh>(null);

  const telemetryRef = useRef(telemetryByTrain);
  telemetryRef.current = telemetryByTrain;
  const assignedPlatformsRef = useRef(assignedPlatformsByTrain);
  assignedPlatformsRef.current = assignedPlatformsByTrain;
  const cameraModeRef = useRef(cameraMode);
  cameraModeRef.current = cameraMode;
  const simSpeedRef = useRef(simSpeed);
  simSpeedRef.current = simSpeed;
  const selectedTrainRef = useRef(selectedTrainNumber);
  selectedTrainRef.current = selectedTrainNumber;
  const selectedCoachUnitRef = useRef(selectedCoachUnitIdx);
  selectedCoachUnitRef.current = selectedCoachUnitIdx;
  const selectedSeatNumberRef = useRef(selectedSeatNumber);
  selectedSeatNumberRef.current = selectedSeatNumber;
  const smoothKmByTrainRef = useRef<Record<string, number>>({});
  const badgeLodTierRef = useRef<TrainBadgeLodTier>('SELECTED_ONLY');
  const [badgeLodTier, setBadgeLodTier] = useState<TrainBadgeLodTier>('SELECTED_ONLY');
  const badgeDeclutterRef = useRef<DeclutteredBadgeDecision>({ hiddenMask: 0, compactMask: 0 });
  const [badgeDeclutter, setBadgeDeclutter] = useState<DeclutteredBadgeDecision>({
    hiddenMask: 0,
    compactMask: 0,
  });
  const offscreenBadgeMaskRef = useRef(0);
  const [offscreenBadgeMask, setOffscreenBadgeMask] = useState(0);

  const visibleTrainMask = useMemo(
    () =>
      computeTerminalTrainVisibilityMask(
        trains,
        telemetryByTrain,
        stations,
        assignedPlatformsByTrain,
        corridor.totalDistanceKm,
        selectedTrainNumber
      ),
    [
      assignedPlatformsByTrain,
      corridor.totalDistanceKm,
      selectedTrainNumber,
      stations,
      telemetryByTrain,
      trains,
    ]
  );
  const visibleTrainMaskRef = useRef(visibleTrainMask);
  visibleTrainMaskRef.current = visibleTrainMask;

  const corridorBounds = useMemo(() => {
    const box = new THREE.Box3();
    let sumY = 0;
    for (const wp of corridor.waypoints) {
      _corridorBoundPt.set(wp.worldX, wp.worldY, wp.worldZ);
      box.expandByPoint(_corridorBoundPt);
      sumY += wp.worldY;
    }
    const midY = corridor.waypoints.length > 0 ? sumY / corridor.waypoints.length : 0;
    return { box, midY };
  }, [corridor.waypoints]);

  // Precomputed seat map per train & unitIdx so useFrame does zero heap allocations
  const seatLookupByTrain = useMemo(() => {
    const map: Record<string, Record<number, Record<number, SeatSpec>>> = {};
    const lists: Record<string, Record<number, SeatSpec[]>> = {};
    const classByUnit: Record<string, Record<number, CoachClassType>> = {};
    for (const train of trains) {
      const unitMap: Record<number, Record<number, SeatSpec>> = {};
      const unitLists: Record<number, SeatSpec[]> = {};
      const unitClasses: Record<number, CoachClassType> = {};
      for (const unit of buildTrainConsistUnits(train)) {
        if (!unit.isInteractivePassengerCoach) continue;
        const built = buildSeatsForCoach(unit.coachClass);
        const byNum: Record<number, SeatSpec> = {};
        for (const s of built) {
          byNum[s.seatNumber] = s;
        }
        unitMap[unit.unitIdx] = byNum;
        unitLists[unit.unitIdx] = built;
        unitClasses[unit.unitIdx] = unit.coachClass;
      }
      map[train.trainNumber] = unitMap;
      lists[train.trainNumber] = unitLists;
      classByUnit[train.trainNumber] = unitClasses;
    }
    return { byNum: map, lists, classByUnit };
  }, [trains]);

  const shared = useMemo(() => createTrainFleetAssets(), []);

  useEffect(() => {
    return () => {
      shared.disposeAtlases();
      Object.values(shared.geometries).forEach((g) => g.dispose());
      Object.values(shared.materials).forEach((m) => m.dispose());
    };
  }, [shared]);

  const activeCoachClass =
    selectedTrainNumber && selectedCoachUnitIdx !== null
      ? (seatLookupByTrain.classByUnit[selectedTrainNumber]?.[selectedCoachUnitIdx] ?? null)
      : null;
  const activeCoachSeats =
    selectedTrainNumber && selectedCoachUnitIdx !== null
      ? (seatLookupByTrain.lists[selectedTrainNumber]?.[selectedCoachUnitIdx] ?? null)
      : null;
  const activeCoachSeatsRef = useRef<SeatSpec[] | null>(activeCoachSeats);
  activeCoachSeatsRef.current = activeCoachSeats;

  useLayoutEffect(() => {
    if (!activeCoachClass || !activeCoachSeats) return;
    const atlasTex = shared.getSeatAtlasTexture(activeCoachClass);
    if (shared.materials.seatBadgeMat.map !== atlasTex) {
      shared.materials.seatBadgeMat.map = atlasTex;
      shared.materials.seatBadgeMat.needsUpdate = true;
    }
    updateSeatBadgeMeshAppearance(
      shared.geometries.seatBadgeGeo,
      seatBadgeMeshRef.current,
      activeCoachSeats,
      selectedSeatNumber
    );
  }, [activeCoachClass, activeCoachSeats, selectedSeatNumber, shared]);

  // Precompute flat InstancedMesh slot layout for all trains and their category consists
  const consistLayout = useMemo(() => buildConsistRenderLayout(trains), [trains]);

  const berthUnitsByTrain = useMemo(() => {
    const safeWuPerKm = Number.isFinite(wuPerKm) && wuPerKm > 0 ? wuPerKm : 3.5;
    return consistLayout.specsByTrain.map((spec) =>
      computeStationBerthUnitLimit(stations, corridor.totalDistanceKm, safeWuPerKm, spec)
    );
  }, [consistLayout.specsByTrain, corridor.totalDistanceKm, stations, wuPerKm]);
  const berthUnitsByTrainRef = useRef(berthUnitsByTrain);
  berthUnitsByTrainRef.current = berthUnitsByTrain;

  const stationThroatExclusions = useMemo(() => {
    const safeWuPerKm = Number.isFinite(wuPerKm) && wuPerKm > 0 ? wuPerKm : 3.5;
    const consistLenKmByTrain: Record<string, number> = {};
    trains.forEach((train, trainIdx) => {
      const spec = consistLayout.specsByTrain[trainIdx]!;
      const activeUnits = berthUnitsByTrain[trainIdx] ?? spec.totalUnits;
      const unitSpacingKm =
        computeCoupledWorldSpacing(spec.carSpacingKm, safeWuPerKm, false) / safeWuPerKm;
      consistLenKmByTrain[train.trainNumber] = Math.max(0, activeUnits - 1) * unitSpacingKm;
    });
    return resolveStationViewThroatExclusions(
      stations,
      trains,
      telemetryByTrain,
      assignedPlatformsByTrain,
      corridor.totalDistanceKm,
      consistLenKmByTrain
    );
  }, [
    assignedPlatformsByTrain,
    berthUnitsByTrain,
    consistLayout.specsByTrain,
    corridor.totalDistanceKm,
    stations,
    telemetryByTrain,
    trains,
    wuPerKm,
  ]);
  const stationThroatExclusionsRef = useRef(stationThroatExclusions);
  stationThroatExclusionsRef.current = stationThroatExclusions;

  // Apply per-instance livery colors once whenever fleet layout changes
  useLayoutEffect(() => {
    applyConsistInstanceColors(consistLayout.slots, {
      locoMesh: locoMeshRef.current,
      locoRoofMesh: locoRoofMeshRef.current,
      locoStripeMesh: locoStripeMeshRef.current,
      emuMesh: emuNoseMeshRef.current,
      emuMeshStripe: emuNoseStripeMeshRef.current,
      coachMesh: coachMeshRef.current,
      coachCurtainMesh: coachCurtainMeshRef.current,
      coach1aMesh: coach1aMeshRef.current,
      coach1aCurtainMesh: coach1aCurtainMeshRef.current,
      coachSlMesh: coachSlMeshRef.current,
      coachSkirtMesh: coachSkirtMeshRef.current,
      coachBoardMesh: coachBoardMeshRef.current,
      stripeMesh: stripeMeshRef.current,
      roofMesh: roofMeshRef.current,
      chairCcMesh: chairCcMeshRef.current,
      chairEcMesh: chairEcMeshRef.current,
      berth1aMesh: berth1aMeshRef.current,
      berth2Mesh: berth2MeshRef.current,
      berth3Mesh: berth3MeshRef.current,
      berthSlMesh: berthSlMeshRef.current,
      commuterGsMesh: commuterGsMeshRef.current,
    });
  }, [consistLayout]);

  // Pre-seed pose entries so CameraRig always has valid vectors even on frame 0
  useEffect(() => {
    const safeWuPerKm = Number.isFinite(wuPerKm) && wuPerKm > 0 ? wuPerKm : 3.5;
    trains.forEach((train, trainIdx) => {
      if (!trainPoseMapRef.current[train.trainNumber]) {
        trainPoseMapRef.current[train.trainNumber] = {
          position: new THREE.Vector3(),
          tangent: new THREE.Vector3(1, 0, 0),
          lateral: new THREE.Vector3(0, 0, 1),
        };
      }
      const spec = consistLayout.specsByTrain[trainIdx]!;
      const activeUnits = berthUnitsByTrain[trainIdx] ?? spec.totalUnits;
      const fallbackKm = train.stops[0]?.distanceKm ?? 0;
      const throatHold = stationThroatExclusionsRef.current.holdsByTrain[train.trainNumber];
      const rawKm = throatHold
        ? throatHold.heldRawKm
        : (telemetryRef.current[train.trainNumber]?.currentKm ?? fallbackKm);
      const leadSpacingKm =
        computeCoupledWorldSpacing(spec.carSpacingKm, safeWuPerKm, false) / safeWuPerKm;
      let leadKm = mapConsistLeadKm(
        rawKm,
        activeUnits,
        leadSpacingKm,
        train.direction,
        corridor.totalDistanceKm,
        safeWuPerKm,
        midTerminusBounds
      );
      if (throatHold?.maxLeadKm !== undefined) {
        leadKm = Math.min(leadKm, throatHold.maxLeadKm);
      }
      if (throatHold?.minLeadKm !== undefined) {
        leadKm = Math.max(leadKm, throatHold.minLeadKm);
      }
      const pose = trainPoseMapRef.current[train.trainNumber]!;
      computeTrackPoseInto(
        curve,
        train,
        stations,
        leadKm,
        corridor.totalDistanceKm,
        pose.position,
        pose.tangent,
        pose.lateral,
        spec.isEmu ? BOGIE_HALF_SPAN_KM : LOCO_BOGIE_HALF_SPAN_KM,
        stationThroatExclusionsRef.current.stickyPlatformByTrain[train.trainNumber] ??
          assignedPlatformsRef.current?.[train.trainNumber],
        reversingConnectors
      );
    });
  }, [
    berthUnitsByTrain,
    consistLayout,
    corridor.totalDistanceKm,
    curve,
    midTerminusBounds,
    reversingConnectors,
    stations,
    trainPoseMapRef,
    trains,
    wuPerKm,
  ]);

  useFrame((rootState, rawDelta) => {
    const dtSec = clampFrameDelta(rawDelta);

    // Thresholded altitude LOD update (zero per-frame heap allocations)
    const boxDist = corridorBounds.box.distanceToPoint(rootState.camera.position);
    const vertAlt = Math.max(0, rootState.camera.position.y - corridorBounds.midY);
    const nextLodTier = computeTrainBadgeLodTier(Math.max(vertAlt, boxDist));
    if (nextLodTier !== badgeLodTierRef.current) {
      badgeLodTierRef.current = nextLodTier;
      setBadgeLodTier(nextLodTier);
    }
    const visibleMask = visibleTrainMaskRef.current;
    const declutter = computeDeclutteredTrainBadges(
      trains,
      trainPoseMapRef.current,
      telemetryRef.current,
      visibleMask,
      nextLodTier,
      selectedTrainRef.current
    );
    if (
      declutter.hiddenMask !== badgeDeclutterRef.current.hiddenMask ||
      declutter.compactMask !== badgeDeclutterRef.current.compactMask
    ) {
      badgeDeclutterRef.current = declutter;
      setBadgeDeclutter(declutter);
    }
    const nextOffscreenMask = computeOffscreenTrainBadgeMask(
      trains,
      trainPoseMapRef.current,
      visibleMask,
      rootState.camera,
      cameraModeRef.current
    );
    if (nextOffscreenMask !== offscreenBadgeMaskRef.current) {
      offscreenBadgeMaskRef.current = nextOffscreenMask;
      setOffscreenBadgeMask(nextOffscreenMask);
    }
    const currentTelemetry = telemetryRef.current;
    const activeSimSpeed = simSpeedRef.current;
    const smoothKmMap = smoothKmByTrainRef.current;

    const bogieMesh = bogieMeshRef.current;
    const locoBogieMesh = locoBogieMeshRef.current;
    const locoMesh = locoMeshRef.current;
    const locoRoofMesh = locoRoofMeshRef.current;
    const locoGlassMesh = locoGlassMeshRef.current;
    const locoStripeMesh = locoStripeMeshRef.current;
    const locoHardwareMesh = locoHardwareMeshRef.current;
    const locoMarkerMesh = locoMarkerMeshRef.current;
    const emuMesh = emuNoseMeshRef.current;
    const emuStripeMesh = emuNoseStripeMeshRef.current;
    const emuWindshieldMesh = emuWindshieldMeshRef.current;
    const coachMesh = coachMeshRef.current;
    const coachWindowMesh = coachWindowMeshRef.current;
    const coachFrameMesh = coachFrameMeshRef.current;
    const coachCurtainMesh = coachCurtainMeshRef.current;
    const coach1aMesh = coach1aMeshRef.current;
    const coach1aWindowMesh = coach1aWindowMeshRef.current;
    const coach1aFrameMesh = coach1aFrameMeshRef.current;
    const coach1aCurtainMesh = coach1aCurtainMeshRef.current;
    const coachSlMesh = coachSlMeshRef.current;
    const coachSlWindowMesh = coachSlWindowMeshRef.current;
    const coachSlFrameMesh = coachSlFrameMeshRef.current;
    const emuWindowMesh = emuWindowMeshRef.current;
    const emuFrameMesh = emuFrameMeshRef.current;
    const coachSkirtMesh = coachSkirtMeshRef.current;
    const coachBoardMesh = coachBoardMeshRef.current;
    const cabinMesh = cabinMeshRef.current;
    const interiorWindowGlassMesh = interiorWindowGlassMeshRef.current;
    const seatBadgeMesh = seatBadgeMeshRef.current;
    const chairCcMesh = chairCcMeshRef.current;
    const chairEcMesh = chairEcMeshRef.current;
    const berth1aMesh = berth1aMeshRef.current;
    const berth2Mesh = berth2MeshRef.current;
    const berth3Mesh = berth3MeshRef.current;
    const berthSlMesh = berthSlMeshRef.current;
    const commuterGsMesh = commuterGsMeshRef.current;
    const seatHighlightMesh = seatHighlightMeshRef.current;
    const stripeMesh = stripeMeshRef.current;

    const selTrainNo = selectedTrainRef.current;
    const selCoachIdx = selectedCoachUnitRef.current;
    const selSeatNo = selectedSeatNumberRef.current;
    const activeSeatSpec =
      selTrainNo && selCoachIdx !== null && selSeatNo !== null
        ? (seatLookupByTrain.byNum[selTrainNo]?.[selCoachIdx]?.[selSeatNo] ?? null)
        : null;
    const activeBadgeList = activeCoachSeatsRef.current;
    let seatUpdatedThisFrame = false;
    let seatBadgesUpdatedThisFrame = false;
    const roofMesh = roofMeshRef.current;
    const gangwayMesh = gangwayMeshRef.current;
    const locoCouplerMesh = locoCouplerMeshRef.current;
    const pantoMesh = pantoMeshRef.current;
    const headlightMesh = headlightMeshRef.current;
    const emuHeadlightMesh = emuHeadlightMeshRef.current;

    const activeReversingConnectors = reversingConnectorsRef.current;
    const activeMidTerminusBounds = midTerminusBoundsRef.current;
    const safeWuPerKmFrame = Number.isFinite(wuPerKm) && wuPerKm > 0 ? wuPerKm : 3.5;
    const bodyBufferClearanceKm =
      (Math.max(COACH_SCENE_HALF_LEN, LOCOMOTIVE_SCENE_HALF_LEN) + 0.08) / safeWuPerKmFrame;

    let curUnitKm = 0;
    let trainMinClampKm = 0;
    let trainMaxClampKm = corridor.totalDistanceKm;
    let prevGangwaySlot: number | null = null;
    let prevLocoCouplerSlot: number | null = null;

    for (const slot of consistLayout.slots) {
      const train = trains[slot.trainIdx];
      const spec = consistLayout.specsByTrain[slot.trainIdx];
      if (!train || !spec) continue;

      const activeUnits = berthUnitsByTrainRef.current[slot.trainIdx] ?? spec.totalUnits;
      const isUnitWithinBerth = slot.unitIdx < activeUnits;
      const isTrainVisible =
        isUnitWithinBerth && (slot.trainIdx >= 30 || (visibleMask & (1 << slot.trainIdx)) !== 0);
      const exclusions = stationThroatExclusionsRef.current;
      const trainPlatformOverrides =
        exclusions.stickyPlatformByTrain[train.trainNumber] ??
        assignedPlatformsRef.current?.[train.trainNumber];
      const throatHold = exclusions.holdsByTrain[train.trainNumber];
      if (slot.unitIdx === 0) {
        const tel = currentTelemetry[train.trainNumber];
        const targetKm = throatHold
          ? throatHold.heldRawKm
          : (tel?.currentKm ?? train.stops[0]?.distanceKm ?? 0);
        const smoothRawKm = throatHold
          ? throatHold.heldRawKm
          : advanceSmoothRenderKm(
              smoothKmMap[train.trainNumber],
              targetKm,
              tel?.speedKmph ?? 0,
              train.direction,
              activeSimSpeed,
              dtSec,
              corridor.totalDistanceKm
            );
        smoothKmMap[train.trainNumber] = smoothRawKm;
        const leadSpacingKm =
          computeCoupledWorldSpacing(spec.carSpacingKm, safeWuPerKmFrame, false) /
          safeWuPerKmFrame;
        curUnitKm = mapConsistLeadKm(
          smoothRawKm,
          activeUnits,
          leadSpacingKm,
          train.direction,
          corridor.totalDistanceKm,
          safeWuPerKmFrame,
          activeMidTerminusBounds
        );
        if (throatHold?.maxLeadKm !== undefined) {
          curUnitKm = Math.min(curUnitKm, throatHold.maxLeadKm);
        }
        if (throatHold?.minLeadKm !== undefined) {
          curUnitKm = Math.max(curUnitKm, throatHold.minLeadKm);
        }

        trainMinClampKm = Math.min(corridor.totalDistanceKm * 0.5, bodyBufferClearanceKm);
        trainMaxClampKm = Math.max(
          corridor.totalDistanceKm * 0.5,
          corridor.totalDistanceKm - bodyBufferClearanceKm
        );
        for (let bIdx = 0; bIdx < activeMidTerminusBounds.length; bIdx++) {
          const b = activeMidTerminusBounds[bIdx]!;
          if (b.terminusEnd === 'START' && curUnitKm >= b.deadEndKm) {
            trainMinClampKm = Math.max(trainMinClampKm, b.deadEndKm + bodyBufferClearanceKm);
          } else if (b.terminusEnd === 'END' && curUnitKm <= b.deadEndKm) {
            trainMaxClampKm = Math.min(trainMaxClampKm, b.deadEndKm - bodyBufferClearanceKm);
          }
        }
      } else {
        const isLocoToCoachGap = slot.unitIdx === 1 && !spec.isEmu;
        const worldCarSpacing = computeCoupledWorldSpacing(
          slot.carSpacingKm,
          safeWuPerKmFrame,
          isLocoToCoachGap
        );
        const spacingKm = worldCarSpacing / safeWuPerKmFrame;
        curUnitKm = advanceCoupledUnitKm(
          curve,
          train,
          stations,
          curUnitKm,
          _prevPos,
          spacingKm,
          worldCarSpacing,
          corridor.totalDistanceKm,
          trainPlatformOverrides,
          activeReversingConnectors,
          trainMinClampKm,
          trainMaxClampKm
        );
      }

      computeTrackPoseInto(
        curve,
        train,
        stations,
        curUnitKm,
        corridor.totalDistanceKm,
        _pos,
        _tan,
        _lat,
        slot.locoSlot !== null ? LOCO_BOGIE_HALF_SPAN_KM : BOGIE_HALF_SPAN_KM,
        trainPlatformOverrides,
        activeReversingConnectors
      );

      if (slot.unitIdx === 0) {
        const pose = trainPoseMapRef.current[train.trainNumber];
        if (pose) {
          pose.position.copy(_pos);
          pose.tangent.copy(_tan);
          pose.lateral.copy(_lat);
        }

        const leadGroup = leadGroupRefs.current[train.trainNumber];
        if (leadGroup) {
          leadGroup.position.copy(_pos);
          _look.copy(_pos).add(_tan);
          leadGroup.lookAt(_look);
        }
      } else if (prevGangwaySlot !== null && gangwayMesh) {
        const prevHalfLen =
          slot.unitIdx === 1 && !spec.isEmu ? LOCOMOTIVE_SCENE_HALF_LEN : COACH_SCENE_HALF_LEN;
        _gRear.copy(_prevPos).addScaledVector(_prevTan, -prevHalfLen);
        _gFront.copy(_pos).addScaledVector(_tan, COACH_SCENE_HALF_LEN);
        const gangwaySpanLen = computeGangwaySpanLength(_gRear, _gFront);
        _gPos.addVectors(_gRear, _gFront).multiplyScalar(0.5);
        _dummy.position.copy(_gPos);
        _dummy.lookAt(_gRear);
        _dummy.scale.set(1, 1, gangwaySpanLen);
        _dummy.updateMatrix();
        const showGangway = isTrainVisible && slot.unitIdx < activeUnits;
        gangwayMesh.setMatrixAt(prevGangwaySlot, showGangway ? _dummy.matrix : _hiddenMatrix);
        _dummy.scale.set(1, 1, 1);
      } else if (prevLocoCouplerSlot !== null && locoCouplerMesh) {
        _gRear.copy(_prevPos).addScaledVector(_prevTan, -LOCOMOTIVE_SCENE_HALF_LEN);
        _gFront.copy(_pos).addScaledVector(_tan, COACH_SCENE_HALF_LEN);
        const couplerSpanLen = computeGangwaySpanLength(_gRear, _gFront);
        _gPos.addVectors(_gRear, _gFront).multiplyScalar(0.5);
        _dummy.position.copy(_gPos);
        _dummy.lookAt(_gRear);
        _dummy.scale.set(1, 1, couplerSpanLen);
        _dummy.updateMatrix();
        const showCoupler = isTrainVisible && slot.unitIdx < activeUnits;
        locoCouplerMesh.setMatrixAt(
          prevLocoCouplerSlot,
          showCoupler ? _dummy.matrix : _hiddenMatrix
        );
        _dummy.scale.set(1, 1, 1);
      }

      _prevPos.copy(_pos);
      _prevTan.copy(_tan);
      prevGangwaySlot = slot.gangwaySlot;
      prevLocoCouplerSlot = slot.locoCouplerSlot;

      _dummy.position.copy(_pos);
      if (slot.reverseNose) {
        _look.copy(_pos).sub(_tan);
      } else {
        _look.copy(_pos).add(_tan);
      }
      _dummy.lookAt(_look);
      _dummy.updateMatrix();

      const unitMatrix = isTrainVisible ? _dummy.matrix : _hiddenMatrix;
      if (slot.bogieSlot !== null && bogieMesh) bogieMesh.setMatrixAt(slot.bogieSlot, unitMatrix);
      if (slot.locoBogieSlot !== null && locoBogieMesh) {
        locoBogieMesh.setMatrixAt(slot.locoBogieSlot, unitMatrix);
      }
      if (slot.locoSlot !== null && locoMesh) locoMesh.setMatrixAt(slot.locoSlot, unitMatrix);
      if (slot.locoRoofSlot !== null && locoRoofMesh) {
        locoRoofMesh.setMatrixAt(slot.locoRoofSlot, unitMatrix);
      }
      if (slot.locoGlassSlot !== null && locoGlassMesh) {
        locoGlassMesh.setMatrixAt(slot.locoGlassSlot, unitMatrix);
      }
      if (slot.locoStripeSlot !== null && locoStripeMesh) {
        locoStripeMesh.setMatrixAt(slot.locoStripeSlot, unitMatrix);
      }
      if (slot.locoHardwareSlot !== null && locoHardwareMesh) {
        locoHardwareMesh.setMatrixAt(slot.locoHardwareSlot, unitMatrix);
      }
      if (slot.locoMarkerSlot !== null && locoMarkerMesh) {
        locoMarkerMesh.setMatrixAt(slot.locoMarkerSlot, unitMatrix);
      }
      if (slot.emuNoseSlot !== null && emuMesh) emuMesh.setMatrixAt(slot.emuNoseSlot, unitMatrix);
      if (slot.emuNoseStripeSlot !== null && emuStripeMesh) {
        emuStripeMesh.setMatrixAt(slot.emuNoseStripeSlot, unitMatrix);
      }
      if (slot.emuWindshieldSlot !== null && emuWindshieldMesh) {
        emuWindshieldMesh.setMatrixAt(slot.emuWindshieldSlot, unitMatrix);
      }
      if (slot.coachSlot !== null && coachMesh) coachMesh.setMatrixAt(slot.coachSlot, unitMatrix);
      if (slot.coachWindowSlot !== null && coachWindowMesh) {
        coachWindowMesh.setMatrixAt(slot.coachWindowSlot, unitMatrix);
      }
      if (slot.coachFrameSlot !== null && coachFrameMesh) {
        coachFrameMesh.setMatrixAt(slot.coachFrameSlot, unitMatrix);
      }
      const allowInterior =
        isTrainVisible &&
        (slot.coachSlSlot !== null ||
          (train.trainNumber === selTrainNo && slot.unitIdx === selCoachIdx));
      const interiorMatrix = allowInterior ? _dummy.matrix : _hiddenMatrix;

      if (slot.coachCurtainSlot !== null && coachCurtainMesh) {
        coachCurtainMesh.setMatrixAt(slot.coachCurtainSlot, interiorMatrix);
      }
      if (slot.coach1aSlot !== null && coach1aMesh) {
        coach1aMesh.setMatrixAt(slot.coach1aSlot, unitMatrix);
      }
      if (slot.coach1aWindowSlot !== null && coach1aWindowMesh) {
        coach1aWindowMesh.setMatrixAt(slot.coach1aWindowSlot, unitMatrix);
      }
      if (slot.coach1aFrameSlot !== null && coach1aFrameMesh) {
        coach1aFrameMesh.setMatrixAt(slot.coach1aFrameSlot, unitMatrix);
      }
      if (slot.coach1aCurtainSlot !== null && coach1aCurtainMesh) {
        coach1aCurtainMesh.setMatrixAt(slot.coach1aCurtainSlot, interiorMatrix);
      }
      if (slot.coachSlSlot !== null && coachSlMesh) {
        coachSlMesh.setMatrixAt(slot.coachSlSlot, unitMatrix);
      }
      if (slot.coachSlWindowSlot !== null && coachSlWindowMesh) {
        coachSlWindowMesh.setMatrixAt(slot.coachSlWindowSlot, unitMatrix);
      }
      if (slot.coachSlFrameSlot !== null && coachSlFrameMesh) {
        coachSlFrameMesh.setMatrixAt(slot.coachSlFrameSlot, unitMatrix);
      }
      if (slot.emuWindowSlot !== null && emuWindowMesh) {
        emuWindowMesh.setMatrixAt(slot.emuWindowSlot, unitMatrix);
      }
      if (slot.emuFrameSlot !== null && emuFrameMesh) {
        emuFrameMesh.setMatrixAt(slot.emuFrameSlot, unitMatrix);
      }
      if (slot.coachSkirtSlot !== null && coachSkirtMesh) {
        coachSkirtMesh.setMatrixAt(slot.coachSkirtSlot, unitMatrix);
      }
      if (slot.coachBoardSlot !== null && coachBoardMesh) {
        coachBoardMesh.setMatrixAt(slot.coachBoardSlot, unitMatrix);
      }
      if (slot.cabinSlot !== null && cabinMesh) {
        cabinMesh.setMatrixAt(slot.cabinSlot, interiorMatrix);
      }
      if (slot.cabinSlot !== null && interiorWindowGlassMesh) {
        interiorWindowGlassMesh.setMatrixAt(slot.cabinSlot, interiorMatrix);
      }
      if (slot.chairCcSlot !== null && chairCcMesh) {
        chairCcMesh.setMatrixAt(slot.chairCcSlot, interiorMatrix);
      }
      if (slot.chairEcSlot !== null && chairEcMesh) {
        chairEcMesh.setMatrixAt(slot.chairEcSlot, interiorMatrix);
      }
      if (slot.berth1aSlot !== null && berth1aMesh) {
        berth1aMesh.setMatrixAt(slot.berth1aSlot, interiorMatrix);
      }
      if (slot.berth2Slot !== null && berth2Mesh) {
        berth2Mesh.setMatrixAt(slot.berth2Slot, interiorMatrix);
      }
      if (slot.berth3Slot !== null && berth3Mesh) {
        berth3Mesh.setMatrixAt(slot.berth3Slot, interiorMatrix);
      }
      if (slot.berthSlSlot !== null && berthSlMesh) {
        berthSlMesh.setMatrixAt(slot.berthSlSlot, interiorMatrix);
      }
      if (slot.commuterGsSlot !== null && commuterGsMesh) {
        commuterGsMesh.setMatrixAt(slot.commuterGsSlot, interiorMatrix);
      }
      if (
        seatBadgeMesh &&
        activeBadgeList &&
        train.trainNumber === selTrainNo &&
        slot.unitIdx === selCoachIdx &&
        allowInterior
      ) {
        const badgeCount = Math.min(MAX_SEAT_BADGES, activeBadgeList.length);
        for (let i = 0; i < badgeCount; i++) {
          const seat = activeBadgeList[i]!;
          _badgePos.set(seat.badgeLocalX, seat.badgeLocalY, seat.badgeLocalZ);
          _badgeEuler.set(seat.badgeRotX, seat.badgeRotY, 0);
          _badgeQuat.setFromEuler(_badgeEuler);
          _badgeScale.set(1, 1, 1);
          _badgeLocalMat.compose(_badgePos, _badgeQuat, _badgeScale);
          _badgeWorldMat.multiplyMatrices(_dummy.matrix, _badgeLocalMat);
          seatBadgeMesh.setMatrixAt(i, _badgeWorldMat);
        }
        for (let i = badgeCount; i < MAX_SEAT_BADGES; i++) {
          seatBadgeMesh.setMatrixAt(i, _hiddenMatrix);
        }
        seatBadgesUpdatedThisFrame = true;
      }
      if (
        activeSeatSpec &&
        train.trainNumber === selTrainNo &&
        slot.unitIdx === selCoachIdx
      ) {
        _seatWorldPos
          .set(
            activeSeatSpec.highlightLocalX,
            activeSeatSpec.highlightLocalY,
            activeSeatSpec.localZ
          )
          .applyMatrix4(_dummy.matrix);
        if (seatHighlightMesh) {
          seatHighlightMesh.position.copy(_seatWorldPos);
          seatHighlightMesh.quaternion.copy(_dummy.quaternion);
          seatHighlightMesh.visible = true;
        }
        if (activeSeatPoseRef) {
          _eyeWorldPos
            .set(
              activeSeatSpec.eyeLocalX,
              activeSeatSpec.eyeLocalY,
              activeSeatSpec.eyeLocalZ
            )
            .applyMatrix4(_dummy.matrix);
          _lookWorldPos
            .set(
              activeSeatSpec.eyeLocalX + activeSeatSpec.lookOutSignX * 2.1,
              activeSeatSpec.eyeLocalY - 0.1,
              activeSeatSpec.eyeLocalZ + 2.4
            )
            .applyMatrix4(_dummy.matrix);

          if (!activeSeatPoseRef.current) {
            activeSeatPoseRef.current = {
              eyePosition: _eyeWorldPos.clone(),
              lookTarget: _lookWorldPos.clone(),
              forwardTangent: _tan.clone(),
            };
          } else {
            activeSeatPoseRef.current.eyePosition.copy(_eyeWorldPos);
            activeSeatPoseRef.current.lookTarget.copy(_lookWorldPos);
            activeSeatPoseRef.current.forwardTangent.copy(_tan);
          }
        }
        seatUpdatedThisFrame = true;
      }
      if (slot.stripeSlot !== null && stripeMesh) {
        stripeMesh.setMatrixAt(slot.stripeSlot, unitMatrix);
      }
      if (slot.roofSlot !== null && roofMesh) roofMesh.setMatrixAt(slot.roofSlot, unitMatrix);
      if (slot.pantoSlot !== null && pantoMesh) pantoMesh.setMatrixAt(slot.pantoSlot, unitMatrix);
      if (slot.headlightSlot !== null && headlightMesh) {
        headlightMesh.setMatrixAt(slot.headlightSlot, unitMatrix);
      }
      if (slot.emuHeadlightSlot !== null && emuHeadlightMesh) {
        emuHeadlightMesh.setMatrixAt(slot.emuHeadlightSlot, unitMatrix);
      }
    }

    if (seatHighlightMesh && !seatUpdatedThisFrame) {
      seatHighlightMesh.visible = false;
    }
    if (seatBadgeMesh && !seatBadgesUpdatedThisFrame) {
      for (let i = 0; i < MAX_SEAT_BADGES; i++) {
        seatBadgeMesh.setMatrixAt(i, _hiddenMatrix);
      }
    }
    if (activeSeatPoseRef && !seatUpdatedThisFrame) {
      activeSeatPoseRef.current = null;
    }

    if (bogieMesh) bogieMesh.instanceMatrix.needsUpdate = true;
    if (locoBogieMesh) locoBogieMesh.instanceMatrix.needsUpdate = true;
    if (locoMesh) locoMesh.instanceMatrix.needsUpdate = true;
    if (locoRoofMesh) locoRoofMesh.instanceMatrix.needsUpdate = true;
    if (locoGlassMesh) locoGlassMesh.instanceMatrix.needsUpdate = true;
    if (locoStripeMesh) locoStripeMesh.instanceMatrix.needsUpdate = true;
    if (locoHardwareMesh) locoHardwareMesh.instanceMatrix.needsUpdate = true;
    if (locoMarkerMesh) locoMarkerMesh.instanceMatrix.needsUpdate = true;
    if (emuMesh) emuMesh.instanceMatrix.needsUpdate = true;
    if (emuStripeMesh) emuStripeMesh.instanceMatrix.needsUpdate = true;
    if (emuWindshieldMesh) emuWindshieldMesh.instanceMatrix.needsUpdate = true;
    if (coachMesh) coachMesh.instanceMatrix.needsUpdate = true;
    if (coachWindowMesh) coachWindowMesh.instanceMatrix.needsUpdate = true;
    if (coachFrameMesh) coachFrameMesh.instanceMatrix.needsUpdate = true;
    if (coachCurtainMesh) coachCurtainMesh.instanceMatrix.needsUpdate = true;
    if (coach1aMesh) coach1aMesh.instanceMatrix.needsUpdate = true;
    if (coach1aWindowMesh) coach1aWindowMesh.instanceMatrix.needsUpdate = true;
    if (coach1aFrameMesh) coach1aFrameMesh.instanceMatrix.needsUpdate = true;
    if (coach1aCurtainMesh) coach1aCurtainMesh.instanceMatrix.needsUpdate = true;
    if (coachSlMesh) coachSlMesh.instanceMatrix.needsUpdate = true;
    if (coachSlWindowMesh) coachSlWindowMesh.instanceMatrix.needsUpdate = true;
    if (coachSlFrameMesh) coachSlFrameMesh.instanceMatrix.needsUpdate = true;
    if (emuWindowMesh) emuWindowMesh.instanceMatrix.needsUpdate = true;
    if (emuFrameMesh) emuFrameMesh.instanceMatrix.needsUpdate = true;
    if (coachSkirtMesh) coachSkirtMesh.instanceMatrix.needsUpdate = true;
    if (coachBoardMesh) coachBoardMesh.instanceMatrix.needsUpdate = true;
    if (cabinMesh) cabinMesh.instanceMatrix.needsUpdate = true;
    if (interiorWindowGlassMesh) interiorWindowGlassMesh.instanceMatrix.needsUpdate = true;
    if (seatBadgeMesh) seatBadgeMesh.instanceMatrix.needsUpdate = true;
    if (chairCcMesh) chairCcMesh.instanceMatrix.needsUpdate = true;
    if (chairEcMesh) chairEcMesh.instanceMatrix.needsUpdate = true;
    if (berth1aMesh) berth1aMesh.instanceMatrix.needsUpdate = true;
    if (berth2Mesh) berth2Mesh.instanceMatrix.needsUpdate = true;
    if (berth3Mesh) berth3Mesh.instanceMatrix.needsUpdate = true;
    if (berthSlMesh) berthSlMesh.instanceMatrix.needsUpdate = true;
    if (commuterGsMesh) commuterGsMesh.instanceMatrix.needsUpdate = true;
    if (stripeMesh) stripeMesh.instanceMatrix.needsUpdate = true;
    if (roofMesh) roofMesh.instanceMatrix.needsUpdate = true;
    if (gangwayMesh) gangwayMesh.instanceMatrix.needsUpdate = true;
    if (locoCouplerMesh) locoCouplerMesh.instanceMatrix.needsUpdate = true;
    if (pantoMesh) pantoMesh.instanceMatrix.needsUpdate = true;
    if (headlightMesh) headlightMesh.instanceMatrix.needsUpdate = true;
    if (emuHeadlightMesh) emuHeadlightMesh.instanceMatrix.needsUpdate = true;
  });

  const { counts } = consistLayout;

  return (
    <group name="train-fleet">
      {counts.bogieCount > 0 && (
        <instancedMesh
          key={`bogies-${counts.bogieCount}`}
          ref={bogieMeshRef}
          args={[shared.geometries.bogieGeo, shared.materials.bogieMat, counts.bogieCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoBogieCount > 0 && (
        <instancedMesh
          key={`loco-bogies-${counts.locoBogieCount}`}
          ref={locoBogieMeshRef}
          args={[shared.geometries.locoBogieGeo, shared.materials.bogieMat, counts.locoBogieCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoCount > 0 && (
        <instancedMesh
          key={`locos-${counts.locoCount}`}
          ref={locoMeshRef}
          args={[shared.geometries.locoGeo, shared.materials.bodyMat, counts.locoCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoRoofCount > 0 && (
        <instancedMesh
          key={`loco-roofs-${counts.locoRoofCount}`}
          ref={locoRoofMeshRef}
          args={[shared.geometries.locoRoofGeo, shared.materials.roofMat, counts.locoRoofCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoStripeCount > 0 && (
        <instancedMesh
          key={`loco-stripes-${counts.locoStripeCount}`}
          ref={locoStripeMeshRef}
          args={[
            shared.geometries.locoStripeGeo,
            shared.materials.stripeMat,
            counts.locoStripeCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.locoGlassCount > 0 && (
        <instancedMesh
          key={`loco-glass-${counts.locoGlassCount}`}
          ref={locoGlassMeshRef}
          args={[shared.geometries.locoGlassGeo, shared.materials.windowMat, counts.locoGlassCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoHardwareCount > 0 && (
        <instancedMesh
          key={`loco-hw-${counts.locoHardwareCount}`}
          ref={locoHardwareMeshRef}
          args={[
            shared.geometries.locoHardwareGeo,
            shared.materials.locoTrimMat,
            counts.locoHardwareCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.locoMarkerCount > 0 && (
        <instancedMesh
          key={`loco-markers-${counts.locoMarkerCount}`}
          ref={locoMarkerMeshRef}
          args={[
            shared.geometries.locoMarkerGeo,
            shared.materials.markerLampMat,
            counts.locoMarkerCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.emuNoseCount > 0 && (
        <instancedMesh
          key={`emu-noses-${counts.emuNoseCount}`}
          ref={emuNoseMeshRef}
          args={[shared.geometries.emuNoseGeo, shared.materials.bodyMat, counts.emuNoseCount]}
          frustumCulled={false}
        />
      )}
      {counts.emuNoseStripeCount > 0 && (
        <instancedMesh
          key={`emu-stripes-${counts.emuNoseStripeCount}`}
          ref={emuNoseStripeMeshRef}
          args={[
            shared.geometries.emuNoseStripeGeo,
            shared.materials.stripeMat,
            counts.emuNoseStripeCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.emuWindshieldCount > 0 && (
        <instancedMesh
          key={`emu-wind-${counts.emuWindshieldCount}`}
          ref={emuWindshieldMeshRef}
          args={[
            shared.geometries.emuWindshieldGeo,
            shared.materials.windowMat,
            counts.emuWindshieldCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coachCount > 0 && (
        <instancedMesh
          key={`coaches-${counts.coachCount}`}
          ref={coachMeshRef}
          args={[shared.geometries.coachGeo, shared.materials.bodyMat, counts.coachCount]}
          frustumCulled={false}
        />
      )}
      {counts.coachWindowCount > 0 && (
        <instancedMesh
          key={`coach-win-${counts.coachWindowCount}`}
          ref={coachWindowMeshRef}
          args={[
            shared.geometries.coachWindowGeo,
            shared.materials.acWindowMat,
            counts.coachWindowCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coachFrameCount > 0 && (
        <instancedMesh
          key={`coach-frame-${counts.coachFrameCount}`}
          ref={coachFrameMeshRef}
          args={[
            shared.geometries.coachFrameGeo,
            shared.materials.locoTrimMat,
            counts.coachFrameCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coachCurtainCount > 0 && (
        <instancedMesh
          key={`coach-curtain-${counts.coachCurtainCount}`}
          ref={coachCurtainMeshRef}
          args={[
            shared.geometries.coachCurtainGeo,
            shared.materials.curtainMat,
            counts.coachCurtainCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coach1aCount > 0 && (
        <instancedMesh
          key={`coach-1a-${counts.coach1aCount}`}
          ref={coach1aMeshRef}
          args={[shared.geometries.coach1aGeo, shared.materials.bodyMat, counts.coach1aCount]}
          frustumCulled={false}
        />
      )}
      {counts.coach1aWindowCount > 0 && (
        <instancedMesh
          key={`coach-1a-win-${counts.coach1aWindowCount}`}
          ref={coach1aWindowMeshRef}
          args={[
            shared.geometries.coach1aWindowGeo,
            shared.materials.acWindowMat,
            counts.coach1aWindowCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coach1aFrameCount > 0 && (
        <instancedMesh
          key={`coach-1a-frame-${counts.coach1aFrameCount}`}
          ref={coach1aFrameMeshRef}
          args={[
            shared.geometries.coach1aFrameGeo,
            shared.materials.locoTrimMat,
            counts.coach1aFrameCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coach1aCurtainCount > 0 && (
        <instancedMesh
          key={`coach-1a-curtain-${counts.coach1aCurtainCount}`}
          ref={coach1aCurtainMeshRef}
          args={[
            shared.geometries.coach1aCurtainGeo,
            shared.materials.curtainMat,
            counts.coach1aCurtainCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coachSlCount > 0 && (
        <instancedMesh
          key={`coach-sl-${counts.coachSlCount}`}
          ref={coachSlMeshRef}
          args={[shared.geometries.coachSlGeo, shared.materials.bodyMat, counts.coachSlCount]}
          frustumCulled={false}
        />
      )}
      {counts.coachSlWindowCount > 0 && (
        <instancedMesh
          key={`coach-sl-win-${counts.coachSlWindowCount}`}
          ref={coachSlWindowMeshRef}
          args={[
            shared.geometries.coachSlWindowGeo,
            shared.materials.cabinWindowMat,
            counts.coachSlWindowCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coachSlFrameCount > 0 && (
        <instancedMesh
          key={`coach-sl-frame-${counts.coachSlFrameCount}`}
          ref={coachSlFrameMeshRef}
          args={[
            shared.geometries.coachSlFrameGeo,
            shared.materials.locoTrimMat,
            counts.coachSlFrameCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.emuWindowCount > 0 && (
        <instancedMesh
          key={`emu-win-${counts.emuWindowCount}`}
          ref={emuWindowMeshRef}
          args={[
            shared.geometries.emuWindowGeo,
            shared.materials.acWindowMat,
            counts.emuWindowCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.emuFrameCount > 0 && (
        <instancedMesh
          key={`emu-frame-${counts.emuFrameCount}`}
          ref={emuFrameMeshRef}
          args={[
            shared.geometries.emuFrameGeo,
            shared.materials.locoTrimMat,
            counts.emuFrameCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coachSkirtCount > 0 && (
        <instancedMesh
          key={`coach-skirt-${counts.coachSkirtCount}`}
          ref={coachSkirtMeshRef}
          args={[
            shared.geometries.coachSkirtGeo,
            shared.materials.skirtMat,
            counts.coachSkirtCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.coachBoardCount > 0 && (
        <instancedMesh
          key={`coach-board-${counts.coachBoardCount}`}
          ref={coachBoardMeshRef}
          args={[
            shared.geometries.coachBoardGeo,
            shared.materials.boardMat,
            counts.coachBoardCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.cabinCount > 0 && (
        <instancedMesh
          key={`cabins-${counts.cabinCount}`}
          ref={cabinMeshRef}
          args={[shared.geometries.cabinGeo, shared.materials.cabinMat, counts.cabinCount]}
          frustumCulled={false}
        />
      )}
      {counts.cabinCount > 0 && (
        <instancedMesh
          key={`interior-glass-${counts.cabinCount}`}
          ref={interiorWindowGlassMeshRef}
          args={[
            shared.geometries.interiorWindowGlassGeo,
            shared.materials.interiorWindowGlassMat,
            counts.cabinCount,
          ]}
          frustumCulled={false}
        />
      )}
      <instancedMesh
        ref={seatBadgeMeshRef}
        args={[shared.geometries.seatBadgeGeo, shared.materials.seatBadgeMat, MAX_SEAT_BADGES]}
        frustumCulled={false}
      />
      {counts.chairCcCount > 0 && (
        <instancedMesh
          key={`chair-cc-${counts.chairCcCount}`}
          ref={chairCcMeshRef}
          args={[
            shared.geometries.chairCcInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.chairCcCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.chairEcCount > 0 && (
        <instancedMesh
          key={`chair-ec-${counts.chairEcCount}`}
          ref={chairEcMeshRef}
          args={[
            shared.geometries.chairEcInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.chairEcCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.berth1aCount > 0 && (
        <instancedMesh
          key={`berth-1a-${counts.berth1aCount}`}
          ref={berth1aMeshRef}
          args={[
            shared.geometries.berth1aInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.berth1aCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.berth2Count > 0 && (
        <instancedMesh
          key={`berth-2a-${counts.berth2Count}`}
          ref={berth2MeshRef}
          args={[
            shared.geometries.berth2TierInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.berth2Count,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.berth3Count > 0 && (
        <instancedMesh
          key={`berth-3a-${counts.berth3Count}`}
          ref={berth3MeshRef}
          args={[
            shared.geometries.berth3TierInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.berth3Count,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.berthSlCount > 0 && (
        <instancedMesh
          key={`berth-sl-${counts.berthSlCount}`}
          ref={berthSlMeshRef}
          args={[
            shared.geometries.berthSlInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.berthSlCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.commuterGsCount > 0 && (
        <instancedMesh
          key={`commuter-gs-${counts.commuterGsCount}`}
          ref={commuterGsMeshRef}
          args={[
            shared.geometries.commuterGsInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.commuterGsCount,
          ]}
          frustumCulled={false}
        />
      )}
      <mesh
        ref={seatHighlightMeshRef}
        geometry={shared.geometries.seatHighlightGeo}
        material={shared.materials.seatHighlightMat}
        visible={false}
        frustumCulled={false}
      />
      {counts.stripeCount > 0 && (
        <instancedMesh
          key={`stripes-${counts.stripeCount}`}
          ref={stripeMeshRef}
          args={[shared.geometries.stripeGeo, shared.materials.stripeMat, counts.stripeCount]}
          frustumCulled={false}
        />
      )}
      {counts.roofCount > 0 && (
        <instancedMesh
          key={`roofs-${counts.roofCount}`}
          ref={roofMeshRef}
          args={[shared.geometries.roofGeo, shared.materials.roofMat, counts.roofCount]}
          frustumCulled={false}
        />
      )}
      {counts.gangwayCount > 0 && (
        <instancedMesh
          key={`gangways-${counts.gangwayCount}`}
          ref={gangwayMeshRef}
          args={[shared.geometries.gangwayGeo, shared.materials.gangwayMat, counts.gangwayCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoCouplerCount > 0 && (
        <instancedMesh
          key={`loco-couplers-${counts.locoCouplerCount}`}
          ref={locoCouplerMeshRef}
          args={[
            shared.geometries.locoCouplerGeo,
            shared.materials.locoTrimMat,
            counts.locoCouplerCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.pantoCount > 0 && (
        <instancedMesh
          key={`pantos-${counts.pantoCount}`}
          ref={pantoMeshRef}
          args={[shared.geometries.pantographGeo, shared.materials.pantoMat, counts.pantoCount]}
          frustumCulled={false}
        />
      )}
      {counts.headlightCount > 0 && (
        <instancedMesh
          key={`headlights-${counts.headlightCount}`}
          ref={headlightMeshRef}
          args={[
            shared.geometries.headlightGeo,
            shared.materials.headlightMat,
            counts.headlightCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.emuHeadlightCount > 0 && (
        <instancedMesh
          key={`emu-headlights-${counts.emuHeadlightCount}`}
          ref={emuHeadlightMeshRef}
          args={[
            shared.geometries.emuHeadlightGeo,
            shared.materials.headlightMat,
            counts.emuHeadlightCount,
          ]}
          frustumCulled={false}
        />
      )}

      {/* Lightweight clickable hitboxes, selection rings, and decluttered train HUD badges */}
      {trains.map((train, trainIdx) => {
        const isTrainVisible = trainIdx >= 30 || (visibleTrainMask & (1 << trainIdx)) !== 0;
        const isSelected = selectedTrainNumber === train.trainNumber;
        const telemetry = telemetryByTrain[train.trainNumber];
        const isBadgeHiddenByCluster =
          trainIdx < 30 && (badgeDeclutter.hiddenMask & (1 << trainIdx)) !== 0;
        const isBadgeOffscreen =
          trainIdx < 30 && (offscreenBadgeMask & (1 << trainIdx)) !== 0;
        const isBadgeCompacted =
          trainIdx < 30 && (badgeDeclutter.compactMask & (1 << trainIdx)) !== 0;
        const effectiveCompactBadge = badgeLodTier !== 'FULL' || isBadgeCompacted;

        return (
          <group
            key={train.trainNumber}
            visible={isTrainVisible}
            ref={(el) => {
              leadGroupRefs.current[train.trainNumber] = el;
            }}
            onClick={(e) => {
              if (!isTrainVisible) return;
              e.stopPropagation();
              onSelectTrain(train.trainNumber);
            }}
          >
            {isTrainVisible && (
              <mesh geometry={shared.geometries.hitBoxGeo} material={shared.materials.hitBoxMat} />
            )}

            {isTrainVisible && isSelected && (
              <mesh
                geometry={shared.geometries.selectionRingGeo}
                material={shared.materials.selectionRingMat}
                position={[0, -0.05, 0]}
                rotation={[-Math.PI / 2, 0, 0]}
              />
            )}

            {isTrainVisible &&
              showTrainLabels &&
              !isBadgeHiddenByCluster &&
              !isBadgeOffscreen &&
              shouldRenderTrainBadge(badgeLodTier, isSelected) && (
                <Html position={[0, 0.6, 0]} center zIndexRange={isSelected ? [30, 0] : [20, 0]}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectTrain(train.trainNumber);
                    }}
                    className={`pointer-events-auto flex items-center gap-1.5 whitespace-nowrap rounded-full border shadow-md transition-colors ${
                      !effectiveCompactBadge
                        ? 'px-2 py-0.5 text-[10px] font-medium'
                        : 'px-1.5 py-0.5 text-[9px] font-semibold'
                    } ${
                      isSelected
                        ? 'border-sky-400 bg-sky-950/95 text-sky-100'
                        : 'border-slate-700 bg-slate-950/85 text-slate-200 hover:border-sky-400'
                    }`}
                  >
                    <span className="font-mono font-bold text-sky-300">{train.trainNumber}</span>
                    {!effectiveCompactBadge && (
                      <>
                        <span>{train.name}</span>
                        {SHOW_ONBOARD_SPEED_IN_BADGES && telemetry && (
                          <span className="font-mono text-[9px] text-emerald-400">
                            {Math.round(telemetry.speedKmph)} km/h
                          </span>
                        )}
                      </>
                    )}
                  </button>
                </Html>
              )}
          </group>
        );
      })}
    </group>
  );
}
