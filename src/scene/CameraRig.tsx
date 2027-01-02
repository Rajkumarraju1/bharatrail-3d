import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import {
  type ComponentRef,
  type MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import {
  BERTH_BAY_CENTERS_4,
  COACH_LONGITUDINAL_SCALE,
  type CoachClassType,
  LOCOMOTIVE_SCENE_HALF_LEN,
  type SeatSpec,
} from '../engine/coachLayout';
import { buildCorridorCurve, sampleRouteAtKm } from '../engine/routeMath';
import type { Corridor, Station, Waypoint } from '../types/railway';
import { computeDeccanTerrainY } from './IndiaMap';
import type { SeatCameraPose, TrainPose } from './TrainFleet';

export type CameraMode = 'OVERVIEW' | 'FOLLOW' | 'CAB' | 'SEAT_POV' | 'STATION';

export type DragInteractionMode = 'PAN' | 'LOOK_AROUND';

export function isMapOrbitMode(cameraMode: CameraMode): boolean {
  return cameraMode === 'OVERVIEW' || cameraMode === 'STATION' || cameraMode === 'FOLLOW';
}

export function toggleDragInteractionMode(mode: DragInteractionMode): DragInteractionMode {
  return mode === 'PAN' ? 'LOOK_AROUND' : 'PAN';
}

export const DOUBLE_TAP_ROTATE_CONFIG = {
  maxTapGapMs: 320,
  maxTapSlopPx: 28,
  dragActivatePx: 5,
  suppressPostDragFocusMs: 180,
} as const;

export interface DoubleTapRotateState {
  phase: 'IDLE' | 'FIRST_DOWN' | 'AWAITING_SECOND' | 'HOLD_SECOND' | 'ROTATING';
  pointerId: number | null;
  downX: number;
  downY: number;
  firstTapMoved: boolean;
  lastTapUpMs: number;
  lastTapX: number;
  lastTapY: number;
  draggedBeyondThreshold: boolean;
  suppressFocusUntilMs: number;
}

export function createDoubleTapRotateState(): DoubleTapRotateState {
  return {
    phase: 'IDLE',
    pointerId: null,
    downX: 0,
    downY: 0,
    firstTapMoved: false,
    lastTapUpMs: -Infinity,
    lastTapX: 0,
    lastTapY: 0,
    draggedBeyondThreshold: false,
    suppressFocusUntilMs: 0,
  };
}

/**
 * Capture-phase pointerdown handler for double-tap + hold-and-drag temporary Orbit rotation:
 * arms temporary Rotate bindings on the second quick press in OVERVIEW / STATION / FOLLOW
 * so OrbitControls enters Rotate synchronously on pointerdown.
 */
export function handleDoubleTapRotatePointerDown(
  state: DoubleTapRotateState,
  cameraMode: CameraMode,
  pointerId: number,
  button: number,
  isPrimary: boolean,
  clientX: number,
  clientY: number,
  nowMs: number
): { activateTempRotate: boolean } {
  if (!isMapOrbitMode(cameraMode) || !isPrimary || (button !== 0 && button !== -1)) {
    return { activateTempRotate: false };
  }

  if (state.phase === 'AWAITING_SECOND') {
    const dt = nowMs - state.lastTapUpMs;
    const dx = clientX - state.lastTapX;
    const dy = clientY - state.lastTapY;
    const maxSlopSq = DOUBLE_TAP_ROTATE_CONFIG.maxTapSlopPx * DOUBLE_TAP_ROTATE_CONFIG.maxTapSlopPx;
    if (dt >= 0 && dt <= DOUBLE_TAP_ROTATE_CONFIG.maxTapGapMs && dx * dx + dy * dy <= maxSlopSq) {
      state.phase = 'HOLD_SECOND';
      state.pointerId = pointerId;
      state.downX = clientX;
      state.downY = clientY;
      state.draggedBeyondThreshold = false;
      return { activateTempRotate: true };
    }
  }

  state.phase = 'FIRST_DOWN';
  state.pointerId = pointerId;
  state.downX = clientX;
  state.downY = clientY;
  state.firstTapMoved = false;
  return { activateTempRotate: false };
}

export function handleDoubleTapRotatePointerMove(
  state: DoubleTapRotateState,
  pointerId: number,
  clientX: number,
  clientY: number
): { transitionedToRotating: boolean } {
  if (state.pointerId !== pointerId) {
    return { transitionedToRotating: false };
  }

  const dx = clientX - state.downX;
  const dy = clientY - state.downY;
  const thresholdSq =
    DOUBLE_TAP_ROTATE_CONFIG.dragActivatePx * DOUBLE_TAP_ROTATE_CONFIG.dragActivatePx;

  if (state.phase === 'FIRST_DOWN') {
    if (dx * dx + dy * dy > thresholdSq) {
      state.firstTapMoved = true;
    }
    return { transitionedToRotating: false };
  }

  if (
    (state.phase === 'HOLD_SECOND' || state.phase === 'ROTATING') &&
    !state.draggedBeyondThreshold &&
    dx * dx + dy * dy > thresholdSq
  ) {
    state.draggedBeyondThreshold = true;
    state.phase = 'ROTATING';
    return { transitionedToRotating: true };
  }

  return { transitionedToRotating: false };
}

export function handleDoubleTapRotatePointerEnd(
  state: DoubleTapRotateState,
  pointerId: number,
  clientX: number,
  clientY: number,
  nowMs: number,
  cancelled = false
): { restorePriorMode: boolean } {
  if (state.pointerId !== pointerId) {
    return { restorePriorMode: false };
  }

  state.pointerId = null;

  if (state.phase === 'FIRST_DOWN') {
    const dx = clientX - state.downX;
    const dy = clientY - state.downY;
    const maxSlopSq = DOUBLE_TAP_ROTATE_CONFIG.maxTapSlopPx * DOUBLE_TAP_ROTATE_CONFIG.maxTapSlopPx;
    if (!cancelled && !state.firstTapMoved && dx * dx + dy * dy <= maxSlopSq) {
      state.phase = 'AWAITING_SECOND';
      state.lastTapUpMs = nowMs;
      state.lastTapX = clientX;
      state.lastTapY = clientY;
    } else {
      state.phase = 'IDLE';
      state.lastTapUpMs = -Infinity;
    }
    return { restorePriorMode: false };
  }

  if (state.phase === 'HOLD_SECOND' || state.phase === 'ROTATING') {
    if (state.draggedBeyondThreshold) {
      state.suppressFocusUntilMs = nowMs + DOUBLE_TAP_ROTATE_CONFIG.suppressPostDragFocusMs;
    }
    state.phase = 'IDLE';
    state.lastTapUpMs = -Infinity;
    state.draggedBeyondThreshold = false;
    return { restorePriorMode: true };
  }

  state.phase = 'IDLE';
  return { restorePriorMode: false };
}

function applyOrbitConfigToControls(
  controls: ComponentRef<typeof OrbitControls> | null,
  cfg: ReturnType<typeof getOrbitControlsInteractionConfig>
): void {
  if (!controls) return;
  controls.mouseButtons = cfg.mouseButtons;
  controls.touches = cfg.touches;
  controls.screenSpacePanning = cfg.screenSpacePanning;
}

export interface CameraFocusRequest {
  point: [number, number, number];
  seq: number;
  preserveDistance?: boolean;
}

export interface CameraRigProps {
  corridor: Corridor;
  stations: Station[];
  cameraMode: CameraMode;
  dragMode?: DragInteractionMode;
  panIndiaOverview?: boolean;
  secondaryHighlightWaypoints?: readonly Waypoint[];
  selectedTrainNumber: string | null;
  selectedStationCode: string | null;
  /** Optional interpolated corridor km for focusing an un-modeled / wayside stop directly along the 3D track */
  selectedStationFocusKm?: number | null;
  selectedCoachUnitIdx?: number | null;
  selectedSeatNumber?: number | null;
  cameraResetSeq?: number;
  focusRequest?: CameraFocusRequest | null;
  trainPoseMapRef: MutableRefObject<Record<string, TrainPose>>;
  activeSeatPoseRef?: MutableRefObject<SeatCameraPose | null>;
}

export const PAN_INDIA_OVERVIEW_ANCHORS = {
  target: [0, 0, -3960] as const,
  position: [200, 10800, 4600] as const,
} as const;

export function computeOverviewCameraAnchors(
  waypoints: readonly Waypoint[],
  panIndiaOverview = false,
  secondaryHighlightWaypoints?: readonly Waypoint[]
): { target: THREE.Vector3; position: THREE.Vector3 } {
  if (panIndiaOverview) {
    return {
      target: new THREE.Vector3(...PAN_INDIA_OVERVIEW_ANCHORS.target),
      position: new THREE.Vector3(...PAN_INDIA_OVERVIEW_ANCHORS.position),
    };
  }
  const box = new THREE.Box3();
  for (const wp of waypoints) {
    box.expandByPoint(new THREE.Vector3(wp.worldX, wp.worldY, wp.worldZ));
  }
  if (secondaryHighlightWaypoints) {
    for (const wp of secondaryHighlightWaypoints) {
      box.expandByPoint(new THREE.Vector3(wp.worldX, wp.worldY, wp.worldZ));
    }
  }
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const spanX = Math.max(60, size.x);
  const spanZ = Math.max(60, size.z);
  return {
    target: center,
    position: new THREE.Vector3(
      center.x,
      center.y + Math.max(spanX * 0.38, spanZ * 1.04),
      center.z + Math.max(spanX * 0.56, spanZ * 0.95)
    ),
  };
}

export const CAMERA_ZOOM_BOUNDS = {
  minDistance: 0.72,
  maxDistance: 24000,
  maxPolarAngle: Math.PI * 0.485,
} as const;

export const CAMERA_CLIP_PLANES = {
  closeNear: 0.025,
  minMapNear: 0.05,
  maxMapNear: 36,
  far: 48000,
} as const;

/**
 * Scales `camera.near` smoothly with map viewing distance/altitude while keeping
 * tight close-up near planes in CAB, SEAT_POV, and Rake Explorer so 24-bit depth
 * precision remains high across both platform close-ups and full-India overview.
 */
export function computeAdaptiveCameraNear(
  cameraMode: CameraMode,
  clearanceDistance: number,
  rakeExplorerOpen = false
): number {
  if (rakeExplorerOpen || cameraMode === 'CAB' || cameraMode === 'SEAT_POV') {
    return CAMERA_CLIP_PLANES.closeNear;
  }
  if (!Number.isFinite(clearanceDistance) || clearanceDistance <= 4) {
    return CAMERA_CLIP_PLANES.minMapNear;
  }
  const scaled = clearanceDistance * 0.018;
  return Math.min(
    CAMERA_CLIP_PLANES.maxMapNear,
    Math.max(CAMERA_CLIP_PLANES.minMapNear, scaled)
  );
}

export const CAMERA_FLOOR_CLEARANCE = {
  targetOffset: 0.08,
  cameraOffset: 0.25,
} as const;

export const MAP_ORBIT_MOUSE_BUTTONS: {
  LEFT: THREE.MOUSE;
  MIDDLE: THREE.MOUSE;
  RIGHT: THREE.MOUSE;
} = {
  LEFT: THREE.MOUSE.PAN,
  MIDDLE: THREE.MOUSE.DOLLY,
  RIGHT: THREE.MOUSE.ROTATE,
};

export const MAP_ORBIT_TOUCHES: {
  ONE: THREE.TOUCH;
  TWO: THREE.TOUCH;
} = {
  ONE: THREE.TOUCH.PAN,
  TWO: THREE.TOUCH.DOLLY_ROTATE,
};

export const SEAT_POV_MOUSE_BUTTONS: {
  LEFT: THREE.MOUSE;
  MIDDLE: THREE.MOUSE;
  RIGHT: THREE.MOUSE;
} = {
  LEFT: THREE.MOUSE.ROTATE,
  MIDDLE: THREE.MOUSE.DOLLY,
  RIGHT: THREE.MOUSE.PAN,
};

export const SEAT_POV_TOUCHES: {
  ONE: THREE.TOUCH;
  TWO: THREE.TOUCH;
} = {
  ONE: THREE.TOUCH.ROTATE,
  TWO: THREE.TOUCH.DOLLY_PAN,
};

export const LOOK_AROUND_MOUSE_BUTTONS = SEAT_POV_MOUSE_BUTTONS;

export const LOOK_AROUND_TOUCHES = SEAT_POV_TOUCHES;

/**
 * Returns zero-allocation OrbitControls interaction bindings per camera mode & drag toggle:
 * - OVERVIEW / STATION / FOLLOW + 'PAN': Google Maps-style left-drag & 1-finger ground-plane pan
 * - OVERVIEW / STATION / FOLLOW + 'LOOK_AROUND': left-drag & 1-finger orbit/look-around with screen-space right/2-finger pan
 * - SEAT_POV: left-drag & 1-finger cabin look-around with screen-space pan (unaffected by dragMode)
 * - CAB: OrbitControls disabled
 */
export function getOrbitControlsInteractionConfig(
  cameraMode: CameraMode,
  dragMode: DragInteractionMode = 'PAN'
) {
  if (cameraMode === 'SEAT_POV') {
    return {
      enabled: true,
      mouseButtons: SEAT_POV_MOUSE_BUTTONS,
      touches: SEAT_POV_TOUCHES,
      screenSpacePanning: true,
    };
  }
  if (cameraMode === 'CAB') {
    return {
      enabled: false,
      mouseButtons: MAP_ORBIT_MOUSE_BUTTONS,
      touches: MAP_ORBIT_TOUCHES,
      screenSpacePanning: false,
    };
  }
  if (dragMode === 'LOOK_AROUND') {
    return {
      enabled: true,
      mouseButtons: LOOK_AROUND_MOUSE_BUTTONS,
      touches: LOOK_AROUND_TOUCHES,
      screenSpacePanning: true,
    };
  }
  return {
    enabled: true,
    mouseButtons: MAP_ORBIT_MOUSE_BUTTONS,
    touches: MAP_ORBIT_TOUCHES,
    screenSpacePanning: false,
  };
}

export const HORIZONTAL_RAKE_CAMERA = {
  sideDistanceZ: 1.56,
  obliqueOffsetX: -0.58,
  camHeightY: 0.34,
  targetHeightY: 0.145,
} as const;

export const HORIZONTAL_INTERIOR_CAMERA = {
  sideDistanceZ: 0.56,
  obliqueOffsetX: -0.44,
  camHeightY: 0.32,
  targetHeightY: 0.185,
} as const;

export const HORIZONTAL_INTERIOR_ZOOM_BOUNDS = {
  minDistance: 0.14,
  maxDistance: 3.8,
  minPolarAngle: 0.08,
  maxPolarAngle: Math.PI * 0.72,
  panHalfX: 1.05,
  minTargetOffsetY: 0.06,
  maxTargetOffsetY: 0.34,
  panHalfZ: 0.24,
} as const;

export const HORIZONTAL_SEAT_POV_ZOOM_BOUNDS = {
  minDistance: 0.012,
  maxDistance: 0.058,
  minPolarAngle: 0.24,
  maxPolarAngle: Math.PI * 0.8,
  minOffsetY: 0.098,
  maxOffsetY: 0.22,
  panHalfX: 0.68,
  panHalfZ: 0.1,
} as const;

export interface HorizontalCabinClearanceBounds {
  minLocalX: number;
  maxLocalX: number;
  minLocalY: number;
  maxLocalY: number;
  minLocalZ: number;
  maxLocalZ: number;
}

/**
 * Returns physical interior cabin clearance bounds (in post-LSCALE coach-local coordinates)
 * inset safely from walls, windows, bay partitions, floor/cushions, and ceiling/AC ducts.
 */
export function getHorizontalCabinClearanceBounds(
  coachClass: CoachClassType,
  seat: SeatSpec | null
): HorizontalCabinClearanceBounds {
  if (coachClass === 'FIRST_AC' && seat) {
    const bayIdx = Math.max(
      0,
      Math.min(BERTH_BAY_CENTERS_4.length - 1, BERTH_BAY_CENTERS_4.length - 1 - seat.rowIdx)
    );
    const bayCenter = BERTH_BAY_CENTERS_4[bayIdx]!;
    return {
      minLocalX: -0.072,
      maxLocalX: 0.015,
      minLocalY: 0.098,
      maxLocalY: 0.218,
      minLocalZ: (bayCenter - 0.025) * COACH_LONGITUDINAL_SCALE,
      maxLocalZ: (bayCenter + 0.025) * COACH_LONGITUDINAL_SCALE,
    };
  }

  if (
    seat &&
    (coachClass === 'AC_2_TIER' || coachClass === 'AC_3_TIER' || coachClass === 'SLEEPER_SL')
  ) {
    const bayIdx = Math.max(
      0,
      Math.min(BERTH_BAY_CENTERS_4.length - 1, BERTH_BAY_CENTERS_4.length - 1 - seat.rowIdx)
    );
    const bayCenter = BERTH_BAY_CENTERS_4[bayIdx]!;
    if (seat.side === 'LEFT') {
      // Main bay berths stay bounded inside their solid bay partition blocks while permitting wide aisle gaze
      return {
        minLocalX: -0.072,
        maxLocalX: 0.056,
        minLocalY: 0.098,
        maxLocalY: 0.22,
        minLocalZ: (bayCenter - 0.025) * COACH_LONGITUDINAL_SCALE,
        maxLocalZ: (bayCenter + 0.025) * COACH_LONGITUDINAL_SCALE,
      };
    }
    // Side berths keep clear of main-bay partition edges along the -X side while seeing down the aisle & +X window
    return {
      minLocalX: -0.016,
      maxLocalX: 0.072,
      minLocalY: 0.098,
      maxLocalY: 0.22,
      minLocalZ: -0.158 * COACH_LONGITUDINAL_SCALE,
      maxLocalZ: 0.158 * COACH_LONGITUDINAL_SCALE,
    };
  }

  return {
    minLocalX: -0.072,
    maxLocalX: 0.072,
    minLocalY: 0.098,
    maxLocalY: 0.22,
    minLocalZ: -0.158 * COACH_LONGITUDINAL_SCALE,
    maxLocalZ: 0.158 * COACH_LONGITUDINAL_SCALE,
  };
}

/**
 * Clamps both `cameraPos` and `targetPos` strictly inside physical cabin walls, ceiling, floor,
 * and coupe partitions (using zero heap allocations) while keeping valid eye-to-target separation.
 */
export function clampHorizontalSeatPovInsideCabin(
  coachWorldX: number,
  stageY: number,
  scaleUniform: number,
  scaleLongitudinal: number,
  reverseNose: boolean,
  bounds: HorizontalCabinClearanceBounds,
  cameraPos: THREE.Vector3,
  targetPos: THREE.Vector3,
  minEyeTargetDist = HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.minDistance
): void {
  const safeCoachX = Number.isFinite(coachWorldX) ? coachWorldX : 0;
  const rotSign = reverseNose ? 1 : -1;

  const xA = safeCoachX + rotSign * bounds.minLocalZ * scaleLongitudinal;
  const xB = safeCoachX + rotSign * bounds.maxLocalZ * scaleLongitudinal;
  const minWX = Math.min(xA, xB);
  const maxWX = Math.max(xA, xB);

  const minWY = stageY + bounds.minLocalY * scaleUniform;
  const maxWY = stageY + bounds.maxLocalY * scaleUniform;

  const zA = -rotSign * bounds.minLocalX * scaleUniform;
  const zB = -rotSign * bounds.maxLocalX * scaleUniform;
  const minWZ = Math.min(zA, zB);
  const maxWZ = Math.max(zA, zB);

  targetPos.x = Math.min(maxWX, Math.max(minWX, targetPos.x));
  targetPos.y = Math.min(maxWY, Math.max(minWY, targetPos.y));
  targetPos.z = Math.min(maxWZ, Math.max(minWZ, targetPos.z));

  cameraPos.x = Math.min(maxWX, Math.max(minWX, cameraPos.x));
  cameraPos.y = Math.min(maxWY, Math.max(minWY, cameraPos.y));
  cameraPos.z = Math.min(maxWZ, Math.max(minWZ, cameraPos.z));

  const dx = cameraPos.x - targetPos.x;
  const dy = cameraPos.y - targetPos.y;
  const dz = cameraPos.z - targetPos.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq < minEyeTargetDist * minEyeTargetDist) {
    // Nudge target inward toward cabin center rather than pushing camera outside a wall
    const midWX = (minWX + maxWX) * 0.5;
    const midWZ = (minWZ + maxWZ) * 0.5;
    const dirX = midWX - cameraPos.x;
    const dirZ = midWZ - cameraPos.z;
    const horizLen = Math.hypot(dirX, dirZ);
    if (horizLen > 1e-5) {
      targetPos.x = Math.min(maxWX, Math.max(minWX, cameraPos.x + (dirX / horizLen) * minEyeTargetDist));
      targetPos.z = Math.min(maxWZ, Math.max(minWZ, cameraPos.z + (dirZ / horizLen) * minEyeTargetDist));
    } else {
      targetPos.x = Math.min(maxWX, Math.max(minWX, midWX));
    }
  }
}

/**
 * Computes zero-allocation 3/4 side-oblique camera framing for the horizontal engine-to-end
 * rake explorer, zooming smoothly into a large cutaway framing when `interiorOpen` is true.
 */
export function computeHorizontalRakeCameraPose(
  panX: number,
  stageY: number,
  outCameraPos: THREE.Vector3,
  outLookTarget: THREE.Vector3,
  interiorOpen = false
): void {
  const safePanX = Number.isFinite(panX) ? panX : 0;
  const preset = interiorOpen ? HORIZONTAL_INTERIOR_CAMERA : HORIZONTAL_RAKE_CAMERA;
  outCameraPos.set(
    safePanX + preset.obliqueOffsetX,
    stageY + preset.camHeightY,
    preset.sideDistanceZ
  );
  outLookTarget.set(safePanX, stageY + preset.targetHeightY, 0);
}

/**
 * Computes zero-allocation passenger Seat POV eye position and gaze target directly
 * inside the isolated HorizontalRakeScene compartment so walls, ceiling, and bay windows
 * surround the viewer without leaving the compartment.
 */
export function computeHorizontalSeatPovPose(
  coachWorldX: number,
  stageY: number,
  scaleUniform: number,
  scaleLongitudinal: number,
  reverseNose: boolean,
  seat: SeatSpec,
  outCameraPos: THREE.Vector3,
  outLookTarget: THREE.Vector3
): void {
  const safeCoachX = Number.isFinite(coachWorldX) ? coachWorldX : 0;
  const rotSign = reverseNose ? 1 : -1;
  outCameraPos.set(
    safeCoachX + rotSign * seat.povEyeLocalZ * scaleLongitudinal,
    stageY + seat.povEyeLocalY * scaleUniform,
    -rotSign * seat.povEyeLocalX * scaleUniform
  );
  outLookTarget.set(
    safeCoachX + rotSign * seat.povLookLocalZ * scaleLongitudinal,
    stageY + seat.povLookLocalY * scaleUniform,
    -rotSign * seat.povLookLocalX * scaleUniform
  );
}

const MAX_FOLLOW_TELEPORT_DIST_SQ = 400;

/**
 * Packs uniform xyz samples along `curve` into a flat Float32Array for zero-allocation floor lookups.
 */
export function buildCorridorFloorSamples(
  curve: THREE.CatmullRomCurve3,
  sampleCount = 128
): Float32Array {
  const count = Math.max(2, sampleCount);
  const packed = new Float32Array(count * 3);
  const tmp = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    curve.getPointAt(i / (count - 1), tmp);
    const base = i * 3;
    packed[base] = tmp.x;
    packed[base + 1] = tmp.y;
    packed[base + 2] = tmp.z;
  }
  return packed;
}

/**
 * Returns local terrain / track-embankment surface Y at `(x, z)` using zero per-frame allocations.
 */
export function sampleLocalFloorY(
  x: number,
  z: number,
  corridorSamples?: Float32Array
): number {
  const terrainY = Math.max(-0.25, computeDeccanTerrainY(x, z));
  if (!corridorSamples || corridorSamples.length < 3) {
    return terrainY;
  }

  let bestDistSq = Infinity;
  let bestTrackY = terrainY;
  for (let i = 0; i < corridorSamples.length; i += 3) {
    const dx = x - corridorSamples[i]!;
    const dz = z - corridorSamples[i + 2]!;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestTrackY = corridorSamples[i + 1]!;
    }
  }

  const blendRadius = 26;
  if (bestDistSq >= blendRadius * blendRadius) {
    return terrainY;
  }

  const dist = Math.sqrt(bestDistSq);
  const weight = dist <= 10 ? 1 : 1 - (dist - 10) / (blendRadius - 10);
  return Math.max(terrainY, terrainY + (bestTrackY - terrainY) * weight);
}

/**
 * Clamps OrbitControls target and camera position strictly above ground/embankment floor.
 * Returns `true` when either vector was adjusted.
 */
export function clampCameraAboveFloor(
  cameraPos: THREE.Vector3,
  targetPos: THREE.Vector3,
  minTargetY: number,
  minCameraY: number
): boolean {
  let clamped = false;
  if (Number.isFinite(minTargetY) && targetPos.y < minTargetY) {
    targetPos.y = minTargetY;
    clamped = true;
  }
  const effectiveCamFloor = Math.max(minCameraY, targetPos.y + 0.02);
  if (Number.isFinite(effectiveCamFloor) && cameraPos.y < effectiveCamFloor) {
    cameraPos.y = effectiveCamFloor;
    clamped = true;
  }
  return clamped;
}

const _desiredPos = new THREE.Vector3();
const _desiredTarget = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _prevFollowTrainPos = new THREE.Vector3();
const _prevSeatEyePos = new THREE.Vector3();
const _followDelta = new THREE.Vector3();
const _focusCamGoal = new THREE.Vector3();
const _focusTargetGoal = new THREE.Vector3();
const _focusClicked = new THREE.Vector3();

function isFiniteVec3(v: THREE.Vector3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function dampVector(
  current: THREE.Vector3,
  target: THREE.Vector3,
  lambda: number,
  delta: number
): void {
  if (!isFiniteVec3(target) || !Number.isFinite(delta) || delta < 0) return;
  if (!isFiniteVec3(current)) {
    current.copy(target);
    return;
  }
  current.x = THREE.MathUtils.damp(current.x, target.x, lambda, delta);
  current.y = THREE.MathUtils.damp(current.y, target.y, lambda, delta);
  current.z = THREE.MathUtils.damp(current.z, target.z, lambda, delta);
}

/**
 * Translates both camera and OrbitControls target by the train's frame-to-frame
 * displacement (`currentTrainPos - prevTrainPos`) so manual zoom distance, orbit angle,
 * and pan offset remain completely intact while following a moving train.
 * Returns `false` if a large teleport occurred (e.g. schedule cycle wrap) so callers can re-frame.
 */
export function applyFollowDisplacement(
  cameraPos: THREE.Vector3,
  targetPos: THREE.Vector3,
  currentTrainPos: THREE.Vector3,
  prevTrainPos: THREE.Vector3,
  outDelta: THREE.Vector3
): boolean {
  if (
    !isFiniteVec3(cameraPos) ||
    !isFiniteVec3(targetPos) ||
    !isFiniteVec3(currentTrainPos) ||
    !isFiniteVec3(prevTrainPos)
  ) {
    return false;
  }

  outDelta.subVectors(currentTrainPos, prevTrainPos);
  if (outDelta.lengthSq() > MAX_FOLLOW_TELEPORT_DIST_SQ) {
    return false;
  }

  cameraPos.add(outDelta);
  targetPos.add(outDelta);
  return true;
}

/**
 * Computes target focus goals when double-clicking a 3D point:
 * preserves current viewing offset when already inspecting up close, or pulls smoothly closer
 * along the existing viewing ray when zoomed far out.
 */
export function computeDoubleClickFocusState(
  currentCameraPos: THREE.Vector3,
  currentTargetPos: THREE.Vector3,
  clickedPoint: THREE.Vector3,
  outCameraGoal: THREE.Vector3,
  outTargetGoal: THREE.Vector3,
  preserveDistance = false
): void {
  outTargetGoal.copy(clickedPoint);
  outCameraGoal.subVectors(currentCameraPos, currentTargetPos);
  const dist = outCameraGoal.length();

  if (dist < 1e-4) {
    outCameraGoal.copy(clickedPoint).add(new THREE.Vector3(0, 2.5, 4.5));
    return;
  }

  if (!preserveDistance && dist > 28) {
    const pulledDist = Math.min(11, Math.max(8, dist * 0.22));
    outCameraGoal.multiplyScalar(pulledDist / dist);
  }
  outCameraGoal.add(clickedPoint);
}

export const FOLLOW_CAMERA_FRAMING = {
  behindTangent: -3.5,
  lateralSide: 2.15,
  heightOffset: 1.48,
  targetAlongTangent: -0.45,
  targetHeightOffset: 0.22,
} as const;

/**
 * Computes zero-allocation 3/4 tracking camera position and look target for `FOLLOW` mode,
 * keeping the locomotive and lead coaches framed at readable close-medium scale across both
 * standard and long stitched corridors.
 */
export function computeFollowCameraPose(
  pose: Pick<TrainPose, 'position' | 'tangent' | 'lateral'>,
  outCameraPos: THREE.Vector3,
  outLookTarget: THREE.Vector3
): void {
  outCameraPos
    .copy(pose.position)
    .addScaledVector(pose.tangent, FOLLOW_CAMERA_FRAMING.behindTangent)
    .addScaledVector(pose.lateral, FOLLOW_CAMERA_FRAMING.lateralSide);
  outCameraPos.y += FOLLOW_CAMERA_FRAMING.heightOffset;

  outLookTarget
    .copy(pose.position)
    .addScaledVector(pose.tangent, FOLLOW_CAMERA_FRAMING.targetAlongTangent);
  outLookTarget.y += FOLLOW_CAMERA_FRAMING.targetHeightOffset;
}

/**
 * Computes Station View camera anchor scaled smoothly by station platform count so wayside
 * halts (2 PF) frame trains and platforms closely while large multi-platform junctions/termini
 * (8–12+ PF) keep the full yard fan comfortably in view.
 */
export function computeStationCameraAnchors(
  stationPos: THREE.Vector3,
  tangent: THREE.Vector3,
  lateral: THREE.Vector3,
  platforms: number
): { target: THREE.Vector3; position: THREE.Vector3 } {
  const safePf = Number.isFinite(platforms) ? Math.max(2, platforms) : 2;
  const pfScale = Math.min(1, Math.max(0, (safePf - 2) / 10));
  const backOffset = 3.6 + pfScale * 2.4;
  const sideOffset = 3.8 + pfScale * 2.8;
  const heightOffset = 2.45 + pfScale * 1.95;

  const target = stationPos.clone().add(new THREE.Vector3(0, 0.28, 0));
  const position = stationPos
    .clone()
    .addScaledVector(tangent, -backOffset)
    .addScaledVector(lateral, sideOffset)
    .add(new THREE.Vector3(0, heightOffset, 0));

  return { target, position };
}

/**
 * Computes passenger eye-level Seat POV camera and target goals clamped safely above local ground/track floor.
 */
export function computeSeatPovTargets(
  seatEye: THREE.Vector3,
  seatLook: THREE.Vector3,
  minFloorY: number,
  outCamGoal: THREE.Vector3,
  outTargetGoal: THREE.Vector3
): void {
  outCamGoal.copy(seatEye);
  outTargetGoal.copy(seatLook);
  const minTargetY = minFloorY + CAMERA_FLOOR_CLEARANCE.targetOffset;
  const minCamY = minFloorY + CAMERA_FLOOR_CLEARANCE.cameraOffset;
  if (outCamGoal.y < minCamY) outCamGoal.y = minCamY;
  if (outTargetGoal.y < minTargetY) outTargetGoal.y = minTargetY;
}

export function CameraRig({
  corridor,
  stations,
  cameraMode,
  dragMode = 'PAN',
  panIndiaOverview = false,
  secondaryHighlightWaypoints,
  selectedTrainNumber,
  selectedStationCode,
  selectedStationFocusKm = null,
  selectedCoachUnitIdx = null,
  selectedSeatNumber = null,
  cameraResetSeq = 0,
  focusRequest = null,
  trainPoseMapRef,
  activeSeatPoseRef,
}: CameraRigProps) {
  const { camera, gl } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const isTransitioningRef = useRef(true);
  const isFocusingRef = useRef(false);
  const hasPrevFollowPosRef = useRef(false);
  const hasPrevSeatPosRef = useRef(false);
  const lastHandledFocusSeqRef = useRef(-1);
  const [doubleTapRotateActive, setDoubleTapRotateActive] = useState(false);
  const doubleTapStateRef = useRef<DoubleTapRotateState>(createDoubleTapRotateState());
  const cameraModeRef = useRef(cameraMode);
  cameraModeRef.current = cameraMode;
  const dragModeRef = useRef(dragMode);
  dragModeRef.current = dragMode;

  const hasMountedOverviewRef = useRef(false);

  const curve = useMemo(() => buildCorridorCurve(corridor.waypoints), [corridor.waypoints]);
  const corridorFloorSamples = useMemo(() => buildCorridorFloorSamples(curve, 256), [curve]);

  const overviewAnchors = useMemo(
    () =>
      computeOverviewCameraAnchors(
        corridor.waypoints,
        panIndiaOverview,
        secondaryHighlightWaypoints
      ),
    [corridor.waypoints, panIndiaOverview, secondaryHighlightWaypoints]
  );

  const stationAnchors = useMemo(() => {
    const hasInterpolatedKm =
      typeof selectedStationFocusKm === 'number' && Number.isFinite(selectedStationFocusKm);
    const targetStation =
      stations.find((s) => s.code === selectedStationCode) ?? stations[0];
    if (!hasInterpolatedKm && !targetStation) {
      return {
        target: overviewAnchors.target.clone(),
        position: overviewAnchors.position.clone(),
      };
    }

    const focusKm = hasInterpolatedKm
      ? Math.max(0, Math.min(corridor.totalDistanceKm, selectedStationFocusKm))
      : targetStation!.distanceKm;
    const focusPlatforms = hasInterpolatedKm ? 2 : targetStation!.platforms;
    const sample = sampleRouteAtKm(
      curve,
      focusKm,
      corridor.totalDistanceKm,
      'DOWN',
      0
    );
    const pos = new THREE.Vector3(sample.position.x, sample.position.y, sample.position.z);
    const tan = new THREE.Vector3(sample.tangent.x, sample.tangent.y, sample.tangent.z).normalize();
    const lat = new THREE.Vector3(sample.lateral.x, sample.lateral.y, sample.lateral.z).normalize();

    return computeStationCameraAnchors(pos, tan, lat, focusPlatforms);
  }, [
    corridor.totalDistanceKm,
    curve,
    overviewAnchors,
    selectedStationCode,
    selectedStationFocusKm,
    stations,
  ]);

  // Trigger smooth framing whenever mode, target station, selected train/coach/seat, or reset sequence changes
  useEffect(() => {
    isTransitioningRef.current = true;
    isFocusingRef.current = false;
    hasPrevFollowPosRef.current = false;
    hasPrevSeatPosRef.current = false;
    if (!isMapOrbitMode(cameraMode)) {
      doubleTapStateRef.current.phase = 'IDLE';
      doubleTapStateRef.current.pointerId = null;
      doubleTapStateRef.current.draggedBeyondThreshold = false;
      setDoubleTapRotateActive(false);
    }
  }, [
    cameraMode,
    selectedStationCode,
    selectedStationFocusKm,
    selectedTrainNumber,
    selectedCoachUnitIdx,
    selectedSeatNumber,
    cameraResetSeq,
    corridor.id,
    corridor.totalDistanceKm,
  ]);

  // Capture-phase listener for double-tap + hold-and-drag temporary Rotate anywhere on canvas
  useEffect(() => {
    const domElement = gl.domElement;
    if (!domElement) return;
    const doc = domElement.ownerDocument;

    const onPointerDownCapture = (e: PointerEvent) => {
      const mode = cameraModeRef.current;
      const res = handleDoubleTapRotatePointerDown(
        doubleTapStateRef.current,
        mode,
        e.pointerId,
        e.button,
        e.isPrimary,
        e.clientX,
        e.clientY,
        performance.now()
      );
      if (res.activateTempRotate) {
        isTransitioningRef.current = false;
        isFocusingRef.current = false;
        applyOrbitConfigToControls(
          controlsRef.current,
          getOrbitControlsInteractionConfig(mode, 'LOOK_AROUND')
        );
        setDoubleTapRotateActive(true);
      }
    };

    const onPointerMoveCapture = (e: PointerEvent) => {
      const res = handleDoubleTapRotatePointerMove(
        doubleTapStateRef.current,
        e.pointerId,
        e.clientX,
        e.clientY
      );
      if (res.transitionedToRotating) {
        isTransitioningRef.current = false;
        isFocusingRef.current = false;
      }
    };

    const finishDrag = (e: PointerEvent, cancelled: boolean) => {
      const res = handleDoubleTapRotatePointerEnd(
        doubleTapStateRef.current,
        e.pointerId,
        e.clientX,
        e.clientY,
        performance.now(),
        cancelled
      );
      if (res.restorePriorMode) {
        applyOrbitConfigToControls(
          controlsRef.current,
          getOrbitControlsInteractionConfig(cameraModeRef.current, dragModeRef.current)
        );
        setDoubleTapRotateActive(false);
      }
    };

    const onPointerUpCapture = (e: PointerEvent) => finishDrag(e, false);
    const onPointerCancelCapture = (e: PointerEvent) => finishDrag(e, true);

    domElement.addEventListener('pointerdown', onPointerDownCapture, { capture: true });
    doc.addEventListener('pointermove', onPointerMoveCapture, { capture: true });
    doc.addEventListener('pointerup', onPointerUpCapture, { capture: true });
    doc.addEventListener('pointercancel', onPointerCancelCapture, { capture: true });

    return () => {
      domElement.removeEventListener('pointerdown', onPointerDownCapture, { capture: true });
      doc.removeEventListener('pointermove', onPointerMoveCapture, { capture: true });
      doc.removeEventListener('pointerup', onPointerUpCapture, { capture: true });
      doc.removeEventListener('pointercancel', onPointerCancelCapture, { capture: true });
    };
  }, [gl]);

  // Trigger smooth one-shot focus onto a double-clicked 3D point (preserving user freedom immediately after)
  useEffect(() => {
    if (!focusRequest || focusRequest.seq === lastHandledFocusSeqRef.current) return;
    if (cameraMode === 'CAB') return;

    lastHandledFocusSeqRef.current = focusRequest.seq;
    if (performance.now() < doubleTapStateRef.current.suppressFocusUntilMs) {
      return;
    }
    const controls = controlsRef.current;
    _focusClicked.set(focusRequest.point[0], focusRequest.point[1], focusRequest.point[2]);

    const currentTarget = controls ? controls.target : _lookTarget;
    computeDoubleClickFocusState(
      camera.position,
      currentTarget,
      _focusClicked,
      _focusCamGoal,
      _focusTargetGoal,
      Boolean(focusRequest.preserveDistance)
    );

    isTransitioningRef.current = false;
    isFocusingRef.current = true;
  }, [camera, cameraMode, focusRequest]);

  // Initialize look target on mount, and smoothly glide on subsequent overview target changes
  useEffect(() => {
    if (!hasMountedOverviewRef.current) {
      hasMountedOverviewRef.current = true;
      const pose = selectedTrainNumber ? trainPoseMapRef.current[selectedTrainNumber] : undefined;
      if ((cameraMode === 'FOLLOW' || cameraMode === 'CAB') && pose) {
        computeFollowCameraPose(pose, camera.position, _lookTarget);
      } else {
        _lookTarget.copy(overviewAnchors.target);
        camera.position.copy(overviewAnchors.position);
      }
      isTransitioningRef.current = false;
      if (controlsRef.current) {
        controlsRef.current.target.copy(_lookTarget);
        controlsRef.current.update();
      }
    } else if (cameraModeRef.current === 'OVERVIEW') {
      isTransitioningRef.current = true;
    } else {
      _lookTarget.copy(overviewAnchors.target);
    }
  }, [overviewAnchors]);

  useFrame((_, rawDelta) => {
    const delta = Math.min(rawDelta, 0.05);
    const controls = controlsRef.current;

    if (camera instanceof THREE.PerspectiveCamera) {
      let clearance = Math.max(
        0,
        camera.position.y -
          sampleLocalFloorY(camera.position.x, camera.position.z, corridorFloorSamples)
      );
      if (controls) {
        const targetDist = camera.position.distanceTo(controls.target);
        if (targetDist < clearance) {
          clearance = targetDist;
        }
      }
      const desiredNear = computeAdaptiveCameraNear(cameraMode, clearance, false);
      if (Math.abs(desiredNear - camera.near) / Math.max(1e-4, camera.near) > 0.12) {
        camera.near = desiredNear;
        camera.updateProjectionMatrix();
      }
    }

    const applyFocusAndFloorBounds = (lambdaCam: number, lambdaTarget: number) => {
      if (!controls) return;
      if (isFocusingRef.current) {
        // Equal damping keeps camera and target moving in lockstep so double-tap focus
        // does not pitch forward and then snap back mid-transition.
        const focusLambda = Math.min(lambdaCam, lambdaTarget);
        dampVector(camera.position, _focusCamGoal, focusLambda, delta);
        dampVector(controls.target, _focusTargetGoal, focusLambda, delta);
        controls.update();
        if (
          controls.target.distanceToSquared(_focusTargetGoal) < 0.005 &&
          camera.position.distanceToSquared(_focusCamGoal) < 0.02
        ) {
          isFocusingRef.current = false;
        }
      }
      const floorTarget =
        sampleLocalFloorY(controls.target.x, controls.target.z, corridorFloorSamples) +
        CAMERA_FLOOR_CLEARANCE.targetOffset;
      const floorCam =
        sampleLocalFloorY(camera.position.x, camera.position.z, corridorFloorSamples) +
        CAMERA_FLOOR_CLEARANCE.cameraOffset;
      if (clampCameraAboveFloor(camera.position, controls.target, floorTarget, floorCam)) {
        // Keep aim aligned without firing a duplicate controls.update() against drei's priority -1 tick
        camera.lookAt(controls.target);
      }
    };

    if (cameraMode === 'OVERVIEW') {
      if (isTransitioningRef.current) {
        dampVector(camera.position, overviewAnchors.position, 4.5, delta);
        if (controls) {
          dampVector(controls.target, overviewAnchors.target, 5.0, delta);
          controls.update();
        }
        if (camera.position.distanceToSquared(overviewAnchors.position) < 0.04) {
          isTransitioningRef.current = false;
        }
      } else {
        applyFocusAndFloorBounds(6.0, 7.0);
      }
      return;
    }

    if (cameraMode === 'STATION') {
      if (isTransitioningRef.current) {
        dampVector(camera.position, stationAnchors.position, 5.5, delta);
        if (controls) {
          dampVector(controls.target, stationAnchors.target, 6.0, delta);
          controls.update();
        }
        if (camera.position.distanceToSquared(stationAnchors.position) < 0.02) {
          isTransitioningRef.current = false;
        }
      } else {
        applyFocusAndFloorBounds(6.5, 7.5);
      }
      return;
    }

    // Active train pose for FOLLOW and CAB modes
    const poseMap = trainPoseMapRef.current;
    const activePose =
      (selectedTrainNumber ? poseMap[selectedTrainNumber] : undefined) ??
      Object.values(poseMap)[0];
    if (
      !activePose ||
      !isFiniteVec3(activePose.position) ||
      !isFiniteVec3(activePose.tangent) ||
      !isFiniteVec3(activePose.lateral)
    ) {
      return;
    }

    if (cameraMode === 'SEAT_POV') {
      const seatPose = activeSeatPoseRef?.current;
      const targetObj = controls ? controls.target : _lookTarget;

      if (
        seatPose &&
        isFiniteVec3(seatPose.eyePosition) &&
        isFiniteVec3(seatPose.lookTarget)
      ) {
        if (hasPrevSeatPosRef.current) {
          const validStep = applyFollowDisplacement(
            camera.position,
            targetObj,
            seatPose.eyePosition,
            _prevSeatEyePos,
            _followDelta
          );
          if (!validStep) {
            isTransitioningRef.current = true;
            isFocusingRef.current = false;
          } else if (isFocusingRef.current) {
            _focusCamGoal.add(_followDelta);
            _focusTargetGoal.add(_followDelta);
          }
        }
        _prevSeatEyePos.copy(seatPose.eyePosition);
        hasPrevSeatPosRef.current = true;

        const floorBase = sampleLocalFloorY(
          seatPose.eyePosition.x,
          seatPose.eyePosition.z,
          corridorFloorSamples
        );
        computeSeatPovTargets(
          seatPose.eyePosition,
          seatPose.lookTarget,
          floorBase,
          _desiredPos,
          _desiredTarget
        );

        if (isTransitioningRef.current) {
          dampVector(camera.position, _desiredPos, 8.5, delta);
          dampVector(targetObj, _desiredTarget, 9.0, delta);
          if (controls) controls.update();
          if (
            camera.position.distanceToSquared(_desiredPos) < 0.0025 &&
            targetObj.distanceToSquared(_desiredTarget) < 0.01
          ) {
            isTransitioningRef.current = false;
          }
        } else {
          applyFocusAndFloorBounds(8.0, 9.0);
        }
        return;
      }
      // Safe fallback to FOLLOW if seat pose is not yet seeded on frame 0
    }

    if (cameraMode === 'FOLLOW' || cameraMode === 'SEAT_POV') {
      const targetObj = controls ? controls.target : _lookTarget;

      // Apply exact frame-to-frame train displacement first so both transitions & manual views stay locked onto the moving train
      if (hasPrevFollowPosRef.current) {
        const validStep = applyFollowDisplacement(
          camera.position,
          targetObj,
          activePose.position,
          _prevFollowTrainPos,
          _followDelta
        );
        if (!validStep) {
          isTransitioningRef.current = true;
          isFocusingRef.current = false;
        } else if (isFocusingRef.current) {
          _focusCamGoal.add(_followDelta);
          _focusTargetGoal.add(_followDelta);
        }
      }
      _prevFollowTrainPos.copy(activePose.position);
      hasPrevFollowPosRef.current = true;

      if (isTransitioningRef.current) {
        computeFollowCameraPose(activePose, _desiredPos, _desiredTarget);

        dampVector(camera.position, _desiredPos, 6.0, delta);
        dampVector(targetObj, _desiredTarget, 7.0, delta);
        if (controls) controls.update();

        if (
          camera.position.distanceToSquared(_desiredPos) < 0.03 &&
          targetObj.distanceToSquared(_desiredTarget) < 0.015
        ) {
          isTransitioningRef.current = false;
        }
      } else {
        applyFocusAndFloorBounds(6.5, 7.5);
      }
      return;
    }

    if (cameraMode === 'CAB') {
      _desiredPos
        .copy(activePose.position)
        .addScaledVector(activePose.tangent, LOCOMOTIVE_SCENE_HALF_LEN + 0.16);
      _desiredPos.y += 0.28;

      _desiredTarget
        .copy(activePose.position)
        .addScaledVector(activePose.tangent, 14.0);
      _desiredTarget.y += 0.22;

      dampVector(camera.position, _desiredPos, 12.0, delta);
      dampVector(_lookTarget, _desiredTarget, 12.0, delta);
      camera.lookAt(_lookTarget);
      if (controls) controls.target.copy(_lookTarget);
    }
  });

  const handleOrbitStart = useCallback(() => {
    isTransitioningRef.current = false;
    isFocusingRef.current = false;
  }, []);

  const effectiveDragMode: DragInteractionMode =
    doubleTapRotateActive && isMapOrbitMode(cameraMode) ? 'LOOK_AROUND' : dragMode;
  const controlsInteraction = getOrbitControlsInteractionConfig(cameraMode, effectiveDragMode);

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enabled={controlsInteraction.enabled}
      enableDamping
      dampingFactor={0.08}
      enableRotate
      enableZoom
      enablePan
      screenSpacePanning={controlsInteraction.screenSpacePanning}
      mouseButtons={controlsInteraction.mouseButtons}
      touches={controlsInteraction.touches}
      zoomToCursor
      zoomSpeed={1.15}
      panSpeed={0.95}
      minDistance={cameraMode === 'SEAT_POV' ? 0.25 : CAMERA_ZOOM_BOUNDS.minDistance}
      maxDistance={CAMERA_ZOOM_BOUNDS.maxDistance}
      maxPolarAngle={cameraMode === 'SEAT_POV' ? Math.PI * 0.56 : CAMERA_ZOOM_BOUNDS.maxPolarAngle}
      onStart={handleOrbitStart}
    />
  );
}
