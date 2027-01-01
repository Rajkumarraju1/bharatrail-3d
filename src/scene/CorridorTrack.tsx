import { Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  type StateLabelVisibilityTier,
  computeStateLabelVisibilityTierWithHysteresis,
  getProjectedIndiaStates,
  isStateCapitalVisibleForTier,
  shouldRenderStateLabelAtZoom,
} from '../data/indiaStates';
import {
  DEFAULT_TRACK_HALF_SPACING,
  PLATFORM_CANOPY_WIDTH,
  PLATFORM_DECK_WIDTH,
  buildCorridorCurve,
  computeStationTrackLayout,
  computeTerminusReversingConnectors,
  evaluateTurnoutLateralAtKm,
  getLadderSwitchWindow,
  isKmInIntervals,
  kmToProgress,
  sampleRouteAtKm,
  smootherstep01,
  subtractKmIntervals,
  type KmInterval,
  type TerminusDeadEndGap,
  type TerminusReversingConnector,
} from '../engine/routeMath';
import {
  ASPECT_CODE_DOUBLE_YELLOW,
  ASPECT_CODE_GREEN,
  ASPECT_CODE_RED,
  ASPECT_CODE_YELLOW,
  buildCorridorSignals,
  evaluateDirectionAspectsInto,
} from '../engine/signaling';
import { isMajorCorridorHub } from '../engine/stationBoard';
import { type CameraMode, isMapOrbitMode } from './CameraRig';
import { computeDeccanTerrainY, isLatLngInsideIndiaMainland } from './IndiaMap';
import type {
  Corridor,
  PlatformTrackSlot,
  Station,
  StationTrackLayout,
  Train,
  TrainDirection,
  TrainTelemetry,
} from '../types/railway';
import { finalizeGeometry, mergeAndDispose } from './geometryUtils';

export interface CorridorTrackProps {
  corridor: Corridor;
  stations: Station[];
  trains?: Train[];
  telemetryByTrain?: Record<string, TrainTelemetry>;
  cameraMode?: CameraMode;
  selectedStationCode: string | null;
  corridorHighlighted?: boolean;
  highlightedStopCodes?: readonly string[];
  compactStationLabels?: boolean;
  showStationLabels?: boolean;
  onSelectStation: (stationCode: string) => void;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const _corridorBoundPt = new THREE.Vector3();
const _hiddenStatePinMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
const RAIL_HALF_GAUGE = 0.068;
const SLEEPER_COUNT = 3800;
const GANTRY_COUNT = 260;
const TURNOUT_SLEEPER_SPACING = 0.25;
export const OHE_WIRE_HEIGHT = 0.5;
export const OHE_WIRE_RADIUS = 0.0032;
export const TRACK_SURFACE_SPEC = {
  embankmentBottomY: -0.06,
  embankmentTopY: 0.072,
  ballastCenterY: -0.03,
  ballastCrownY: 0.08,
  sleeperCenterY: 0.095,
  railCenterY: 0.12,
  railMetalness: 0.58,
  railRoughness: 0.32,
  ballastColor: '#788596',
  sleeperColor: '#cbd5e1',
} as const;

export interface TrackRenderBudgets {
  isBaselineSbcMas: boolean;
  mainlineSleeperCount: number;
  mainlineGantryCount: number;
  bedSegs: number;
  railCurveSamples: number;
  embankmentSamples: number;
  turnoutBallastRadius: number;
  turnoutBallastRadialSegs: number;
  includeCrossoverBallast: boolean;
}

/**
 * Preserves Route #1 (SBC-MAS) fixed track budgets untouched while scaling sleeper density,
 * ballast/rail curve tessellation, embankment sampling, and crossover ballast for Routes #2-#17.
 */
export const MACRO_MAP_ZOOM_ALTITUDE = 75;
export const MACRO_MAP_ZOOM_HYSTERESIS = 18;
export const HIGHLIGHT_RIBBON_CONFIG = {
  haloYOffset: 0.78,
  coreYOffset: 1.04,
  haloOpacity: 0.62,
  coreOpacity: 0.96,
  haloPolygonOffsetFactor: -2,
  haloPolygonOffsetUnits: -2,
  corePolygonOffsetFactor: -4,
  corePolygonOffsetUnits: -4,
} as const;

export function createHighlightRibbonMaterials(): {
  highlightHaloMat: THREE.MeshBasicMaterial;
  highlightCoreMat: THREE.MeshBasicMaterial;
} {
  return {
    highlightHaloMat: new THREE.MeshBasicMaterial({
      color: '#22d3ee',
      transparent: true,
      opacity: HIGHLIGHT_RIBBON_CONFIG.haloOpacity,
      fog: false,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: HIGHLIGHT_RIBBON_CONFIG.haloPolygonOffsetFactor,
      polygonOffsetUnits: HIGHLIGHT_RIBBON_CONFIG.haloPolygonOffsetUnits,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
    highlightCoreMat: new THREE.MeshBasicMaterial({
      color: '#fde047',
      transparent: true,
      opacity: HIGHLIGHT_RIBBON_CONFIG.coreOpacity,
      fog: false,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: HIGHLIGHT_RIBBON_CONFIG.corePolygonOffsetFactor,
      polygonOffsetUnits: HIGHLIGHT_RIBBON_CONFIG.corePolygonOffsetUnits,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  };
}

/**
 * Hysteresis-stabilized toggle for macro-zoom station beacon scaling so zooming
 * or panning near `MACRO_MAP_ZOOM_ALTITUDE` never pops beacon sizes back and forth.
 */
export function computeNextMacroZoomState(
  wasMacroZoom: boolean,
  cameraMode: CameraMode,
  altitude: number
): boolean {
  if (!isMapOrbitMode(cameraMode) || !Number.isFinite(altitude)) {
    return false;
  }
  if (wasMacroZoom) {
    return altitude >= MACRO_MAP_ZOOM_ALTITUDE - MACRO_MAP_ZOOM_HYSTERESIS;
  }
  return altitude >= MACRO_MAP_ZOOM_ALTITUDE;
}

/**
 * Smoothly crossfades the highlighted corridor ribbon between close-up and
 * macro map altitude so there is no abrupt pop-on/pop-off at a fixed threshold.
 */
export function computeMacroHighlightFade(
  corridorHighlighted: boolean,
  cameraMode: CameraMode,
  altitude: number
): number {
  if (
    !corridorHighlighted ||
    !isMapOrbitMode(cameraMode) ||
    cameraMode === 'STATION' ||
    !Number.isFinite(altitude)
  ) {
    return 0;
  }
  const t = (altitude - 55) / 80;
  return Math.min(1, Math.max(0, t));
}

export interface CorridorOverlayState {
  highlightFade: number;
  guideFade: number;
  showHighlightRibbon: boolean;
  showGuideLines: boolean;
  haloOpacity: number;
  coreOpacity: number;
  guideOpacity: number;
  guideEmissiveIntensity: number;
  railEmissiveIntensity: number;
  stationPinEmissiveIntensity: number;
  stationJunctionPinEmissiveIntensity: number;
  junctionRingEmissiveIntensity: number;
}

/**
 * Pure derivation of every corridor-level highlight/guide overlay layer.
 * In STATION view (and at close zoom in OVERVIEW/FOLLOW), highlight ribbons,
 * guide tubes, and rail highlight tints fade cleanly to 0 while leaving shared
 * station deck, canopy, and OHE wire materials untouched.
 */
export function computeCorridorOverlayState(
  corridorHighlighted: boolean,
  cameraMode: CameraMode,
  altitude: number,
  overrideHighlightFade?: number,
  overrideGuideFade?: number
): CorridorOverlayState {
  const isCloseOrStation =
    !isMapOrbitMode(cameraMode) || cameraMode === 'STATION' || !Number.isFinite(altitude);
  const rawMacroFade = isCloseOrStation ? 0 : Math.min(1, Math.max(0, (altitude - 55) / 80));
  const highlightFade =
    overrideHighlightFade !== undefined
      ? Math.min(1, Math.max(0, overrideHighlightFade))
      : computeMacroHighlightFade(corridorHighlighted, cameraMode, altitude);
  const guideFade =
    overrideGuideFade !== undefined
      ? Math.min(1, Math.max(0, overrideGuideFade))
      : rawMacroFade;

  const showHighlightRibbon = highlightFade > 0.01;
  const showGuideLines = guideFade > 0.01;

  return {
    highlightFade,
    guideFade,
    showHighlightRibbon,
    showGuideLines,
    haloOpacity: HIGHLIGHT_RIBBON_CONFIG.haloOpacity * highlightFade,
    coreOpacity: HIGHLIGHT_RIBBON_CONFIG.coreOpacity * highlightFade,
    guideOpacity: (corridorHighlighted ? 0.94 : 0.5) * guideFade,
    guideEmissiveIntensity: (corridorHighlighted ? 1.9 : 0.65) * guideFade,
    railEmissiveIntensity: 0.3 * highlightFade,
    stationPinEmissiveIntensity: 0.7 + 0.75 * highlightFade,
    stationJunctionPinEmissiveIntensity: 0.85 + 0.7 * highlightFade,
    junctionRingEmissiveIntensity: 0.85 + 0.8 * highlightFade,
  };
}

/**
 * Computes zoomed-out vs close-up 3D beacon scale for corridor station markers so
 * highlighted train stops stay cleanly legible at pan-India altitude without bloating close-up platforms.
 */
export function computeHighlightedBeaconScale(
  isTrainHighlightedStop: boolean,
  corridorHighlighted: boolean,
  isMacroZoom: boolean,
  stateLabelTier: StateLabelVisibilityTier
): number {
  if (!isMacroZoom) {
    return isTrainHighlightedStop ? 1.4 : corridorHighlighted ? 1.2 : 1;
  }
  if (!corridorHighlighted) {
    return 1;
  }
  if (isTrainHighlightedStop) {
    if (stateLabelTier === 'MAJOR_STATES') return 185;
    if (stateLabelTier === 'ALL_STATES') return 42;
    return 10;
  }
  if (stateLabelTier === 'MAJOR_STATES') return 75;
  if (stateLabelTier === 'ALL_STATES') return 18;
  return 4;
}

/**
 * Selects up to `maxLabels` well-spaced highlighted train stops (always including origin & destination)
 * for screen-space national-zoom `<Html>` station pills without overlapping clutter.
 */
export function selectMacroStopCodesForLabels(
  stations: readonly Station[],
  highlightedStopCodes: readonly string[],
  maxLabels = 5
): string[] {
  const stopSet = new Set(highlightedStopCodes);
  const stopsInOrder = stations.filter((s) => stopSet.has(s.code)).map((s) => s.code);
  if (stopsInOrder.length <= maxLabels) {
    return stopsInOrder;
  }
  const picked: string[] = [];
  const count = Math.max(2, maxLabels);
  for (let i = 0; i < count; i++) {
    const idx = Math.round((i * (stopsInOrder.length - 1)) / (count - 1));
    const code = stopsInOrder[idx];
    if (code && !picked.includes(code)) {
      picked.push(code);
    }
  }
  return picked;
}

export function computeTrackRenderBudgets(
  corridorId: string,
  totalDistanceKm: number,
  curveLength: number
): TrackRenderBudgets {
  if (corridorId === 'SBC-MAS') {
    return {
      isBaselineSbcMas: true,
      mainlineSleeperCount: SLEEPER_COUNT,
      mainlineGantryCount: GANTRY_COUNT,
      bedSegs: Math.min(1800, Math.max(1024, Math.round(totalDistanceKm * 2.8))),
      railCurveSamples: Math.min(2400, Math.max(1280, Math.round(totalDistanceKm * 3.8))),
      embankmentSamples: Math.min(3000, Math.max(1900, Math.round(totalDistanceKm * 4.5))),
      turnoutBallastRadius: 0.105,
      turnoutBallastRadialSegs: 5,
      includeCrossoverBallast: false,
    };
  }

  const safeLen =
    Number.isFinite(curveLength) && curveLength > 0 ? curveLength : totalDistanceKm / 0.27;
  const bedSegs = Math.max(1024, Math.min(6400, Math.round(safeLen / 1.25)));
  const railCurveSamples = Math.max(1280, Math.min(8200, Math.round(safeLen / 0.95)));

  return {
    isBaselineSbcMas: false,
    mainlineSleeperCount: Math.max(1400, Math.min(16000, Math.round(safeLen / 0.35))),
    mainlineGantryCount: Math.max(48, Math.min(480, Math.round(safeLen / 5.13))),
    bedSegs,
    railCurveSamples,
    embankmentSamples: Math.max(bedSegs, railCurveSamples),
    turnoutBallastRadius: 0.11,
    turnoutBallastRadialSegs: 6,
    includeCrossoverBallast: true,
  };
}

export const BENCH_SEAT_PALETTE = ['#f1f5f9', '#9333ea', '#f97316', '#16a34a'] as const;

export interface BenchPlacementSpec {
  lateralOffset: number;
  faceSign: -1 | 1;
}

/**
 * Computes bench lateral placement(s) and facing sign (-1 = toward -lateral, +1 = toward +lateral)
 * for a platform deck:
 * - Outer side platforms get a single bench row facing inward toward their active track.
 * - Island platforms (tracks on both sides) get two outward-facing bench rows facing each track edge.
 */
export function computeDeckBenchSpecs(
  layout: StationTrackLayout,
  deckOffset: number
): BenchPlacementSpec[] {
  const hasNegTrack = layout.platformTracks.some(
    (slot) => slot.trackOffset < deckOffset && deckOffset - slot.trackOffset >= 0.2 && deckOffset - slot.trackOffset <= 0.48
  );
  const hasPosTrack = layout.platformTracks.some(
    (slot) => slot.trackOffset > deckOffset && slot.trackOffset - deckOffset >= 0.2 && slot.trackOffset - deckOffset <= 0.48
  );

  if (hasNegTrack && hasPosTrack) {
    return [
      { lateralOffset: deckOffset - 0.038, faceSign: -1 },
      { lateralOffset: deckOffset + 0.038, faceSign: 1 },
    ];
  }

  const faceSign: -1 | 1 = hasNegTrack ? -1 : hasPosTrack ? 1 : deckOffset < 0 ? 1 : -1;
  return [{ lateralOffset: deckOffset - faceSign * 0.022, faceSign }];
}

/**
 * Computes Y-axis yaw so local bench forward (+X) aligns strictly with `faceSign * lateral`
 * (where `lateral = tangent × WORLD_UP`).
 */
export function computeBenchYawForFacing(
  tangent: { x: number; z: number },
  faceSign: -1 | 1
): number {
  return faceSign === 1
    ? Math.atan2(-tangent.x, -tangent.z)
    : Math.atan2(tangent.x, tangent.z);
}

/**
 * Picks a distinct bench color from `BENCH_SEAT_PALETTE` ordered by left-to-right platform face index
 * (`faceIdx`) and longitudinal row (`rowIdx`), ensuring opposite benches across tracks and back-to-back
 * island benches never share the same color.
 */
export function pickBenchColorForSlot(
  stationIdx: number,
  faceIdx: number,
  rowIdx: number
): string {
  return BENCH_SEAT_PALETTE[
    (stationIdx + faceIdx + rowIdx) % BENCH_SEAT_PALETTE.length
  ]!;
}

/**
 * Creates realistic 3-seater contoured Indian Railways station bench frame & seat shell geometries:
 * dark slender tubular legs/crossbars + 4 armrests seated flush at y = 0, and curved ergonomic
 * 3-bay seat shells with reclined backrest and front lip facing +X.
 */
export function createPlatformBenchGeometries(): {
  benchFrameGeo: THREE.BufferGeometry;
  benchSeatGeo: THREE.BufferGeometry;
} {
  const frameParts: THREE.BufferGeometry[] = [];

  // Under-seat longitudinal main crossbar & lower rear stabilizer tie-bar
  const mainBeam = new THREE.BoxGeometry(0.008, 0.006, 0.136);
  mainBeam.translate(-0.002, 0.025, 0);
  frameParts.push(mainBeam);

  const lowerTie = new THREE.BoxGeometry(0.005, 0.004, 0.128);
  lowerTie.translate(-0.012, 0.012, 0);
  frameParts.push(lowerTie);

  // Slender splayed front & rear tubular legs (resting flush at y = 0) at left, center, right
  for (const zLeg of [-0.06, 0, 0.06]) {
    const frontLeg = new THREE.BoxGeometry(0.0045, 0.026, 0.0045);
    frontLeg.rotateZ(-0.18);
    frontLeg.translate(0.011, 0.013, zLeg);
    frameParts.push(frontLeg);

    const rearLeg = new THREE.BoxGeometry(0.0045, 0.026, 0.0045);
    rearLeg.rotateZ(0.18);
    rearLeg.translate(-0.012, 0.013, zLeg);
    frameParts.push(rearLeg);

    const topCradle = new THREE.BoxGeometry(0.028, 0.004, 0.0045);
    topCradle.translate(0, 0.024, zLeg);
    frameParts.push(topCradle);
  }

  // Four contoured metallic armrests dividing and framing the 3 seats
  for (const zArm of [-0.066, -0.022, 0.022, 0.066]) {
    const postRear = new THREE.BoxGeometry(0.004, 0.022, 0.004);
    postRear.translate(-0.01, 0.036, zArm);
    frameParts.push(postRear);

    const postFront = new THREE.BoxGeometry(0.004, 0.018, 0.004);
    postFront.translate(0.012, 0.035, zArm);
    frameParts.push(postFront);

    const armRest = new THREE.BoxGeometry(0.028, 0.004, 0.0045);
    armRest.translate(0.001, 0.045, zArm);
    frameParts.push(armRest);
  }

  const benchFrameGeo = finalizeGeometry(mergeAndDispose(frameParts, 'benchFrameGeo'), 'benchFrameGeo');

  // Contoured ergonomic 3-bay seat & reclined backrest profile (+X forward lip, -X reclined back)
  const seatProfile = new THREE.Shape();
  seatProfile.moveTo(0.019, 0.025);
  seatProfile.lineTo(0.021, 0.03);
  seatProfile.lineTo(0.004, 0.029);
  seatProfile.lineTo(-0.011, 0.031);
  seatProfile.lineTo(-0.021, 0.066);
  seatProfile.lineTo(-0.025, 0.066);
  seatProfile.lineTo(-0.015, 0.027);
  seatProfile.lineTo(0.004, 0.025);
  seatProfile.closePath();

  const seatParts: THREE.BufferGeometry[] = [];
  for (const zBay of [-0.044, 0, 0.044]) {
    const bay = new THREE.ExtrudeGeometry(seatProfile, {
      depth: 0.033,
      bevelEnabled: true,
      bevelThickness: 0.0012,
      bevelSize: 0.0008,
      bevelSegments: 2,
    });
    bay.translate(0, 0, zBay - 0.0165);
    seatParts.push(bay);
  }

  const benchSeatGeo = finalizeGeometry(mergeAndDispose(seatParts, 'benchSeatGeo'), 'benchSeatGeo');
  return { benchFrameGeo, benchSeatGeo };
}

// 4-aspect Indian Railways signal lens Y positions from top to bottom:
// [0 = Upper Yellow (HH), 1 = Green, 2 = Lower Yellow, 3 = Red]
export const SIGNAL_LENS_LOCAL_Y = [0.448, 0.394, 0.34, 0.286] as const;

const SIGNAL_COLOR_RED = new THREE.Color('#ff2b2b');
const SIGNAL_COLOR_YELLOW = new THREE.Color('#ffbe0b');
const SIGNAL_COLOR_GREEN = new THREE.Color('#10ff74');
const SIGNAL_COLOR_OFF = new THREE.Color('#090d16');

export function computeSignalFacingYaw(
  tangent: { x: number; z: number },
  direction: TrainDirection
): number {
  const fx = direction === 'DOWN' ? -tangent.x : tangent.x;
  const fz = direction === 'DOWN' ? -tangent.z : tangent.z;
  return Math.atan2(fx, fz);
}

export function writeSignalLensColors(
  lensMesh: THREE.InstancedMesh,
  signalIndex: number,
  aspectCode: number
): void {
  const baseIdx = signalIndex * 4;
  // Lens 0: Upper Yellow (on for DOUBLE_YELLOW)
  lensMesh.setColorAt(
    baseIdx,
    aspectCode === ASPECT_CODE_DOUBLE_YELLOW ? SIGNAL_COLOR_YELLOW : SIGNAL_COLOR_OFF
  );
  // Lens 1: Green (on for GREEN)
  lensMesh.setColorAt(
    baseIdx + 1,
    aspectCode === ASPECT_CODE_GREEN ? SIGNAL_COLOR_GREEN : SIGNAL_COLOR_OFF
  );
  // Lens 2: Lower Yellow (on for YELLOW or DOUBLE_YELLOW)
  lensMesh.setColorAt(
    baseIdx + 2,
    aspectCode === ASPECT_CODE_YELLOW || aspectCode === ASPECT_CODE_DOUBLE_YELLOW
      ? SIGNAL_COLOR_YELLOW
      : SIGNAL_COLOR_OFF
  );
  // Lens 3: Red (on for RED)
  lensMesh.setColorAt(
    baseIdx + 3,
    aspectCode <= ASPECT_CODE_RED ? SIGNAL_COLOR_RED : SIGNAL_COLOR_OFF
  );
}

export function createBlockSignalGeometries(): {
  signalPostGeo: THREE.BufferGeometry;
  signalHoodGeo: THREE.BufferGeometry;
  signalLensGeo: THREE.BufferGeometry;
} {
  const postParts: THREE.BufferGeometry[] = [];
  const footing = new THREE.BoxGeometry(0.064, 0.055, 0.064);
  footing.translate(0, 0.0275, 0);
  postParts.push(footing);

  const mast = new THREE.CylinderGeometry(0.013, 0.015, 0.43, 8);
  mast.translate(0, 0.24, 0);
  postParts.push(mast);

  for (const xSign of [-1, 1] as const) {
    const rail = new THREE.BoxGeometry(0.004, 0.36, 0.004);
    rail.translate(xSign * 0.016, 0.23, -0.022);
    postParts.push(rail);
  }
  for (let r = 0; r < 6; r++) {
    const rung = new THREE.BoxGeometry(0.034, 0.004, 0.004);
    rung.translate(0, 0.08 + r * 0.058, -0.022);
    postParts.push(rung);
  }

  const hoodParts: THREE.BufferGeometry[] = [];
  const headHousing = new THREE.BoxGeometry(0.078, 0.245, 0.032);
  headHousing.translate(0, 0.365, 0.014);
  hoodParts.push(headHousing);

  const markerBoard = new THREE.BoxGeometry(0.048, 0.05, 0.012);
  markerBoard.translate(0, 0.195, 0.014);
  hoodParts.push(markerBoard);

  for (const lensY of SIGNAL_LENS_LOCAL_Y) {
    const topVisor = new THREE.BoxGeometry(0.044, 0.006, 0.032);
    topVisor.translate(0, lensY + 0.02, 0.044);
    hoodParts.push(topVisor);
    for (const xSign of [-1, 1] as const) {
      const cheek = new THREE.BoxGeometry(0.005, 0.024, 0.026);
      cheek.translate(xSign * 0.02, lensY + 0.007, 0.041);
      hoodParts.push(cheek);
    }
  }

  const lensGeoRaw = new THREE.CylinderGeometry(0.0165, 0.0165, 0.014, 12);
  lensGeoRaw.rotateX(Math.PI / 2);

  return {
    signalPostGeo: finalizeGeometry(mergeAndDispose(postParts, 'signalPostGeo'), 'signalPostGeo'),
    signalHoodGeo: finalizeGeometry(mergeAndDispose(hoodParts, 'signalHoodGeo'), 'signalHoodGeo'),
    signalLensGeo: finalizeGeometry(lensGeoRaw, 'signalLensGeo'),
  };
}

function buildParallelRailCurveSpan(
  baseCurve: THREE.CatmullRomCurve3,
  minKm: number,
  maxKm: number,
  totalDistanceKm: number,
  lateralOffset: number,
  verticalOffset = 0,
  samples = 1280
): THREE.CatmullRomCurve3 {
  const safeTotal = Math.max(0.01, totalDistanceKm);
  const uMin = kmToProgress(minKm, safeTotal);
  const uMax = kmToProgress(maxKm, safeTotal);
  const pts: THREE.Vector3[] = [];
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  for (let i = 0; i <= samples; i++) {
    const u = uMin + (i / samples) * (uMax - uMin);
    const center = baseCurve.getPointAt(u);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) {
      lateral.set(0, 0, 1);
    } else {
      lateral.normalize();
    }
    center.addScaledVector(lateral, lateralOffset);
    center.y += verticalOffset;
    pts.push(center);
  }

  return new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
}

function buildParallelRailCurveFromCurve(
  curve: THREE.CatmullRomCurve3,
  lateralOffset: number,
  verticalOffset = 0,
  samples = 96
): THREE.CatmullRomCurve3 {
  const pts: THREE.Vector3[] = [];
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const center = curve.getPointAt(u);
    curve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) {
      lateral.set(0, 0, 1);
    } else {
      lateral.normalize();
    }
    center.addScaledVector(lateral, lateralOffset);
    center.y += verticalOffset;
    pts.push(center);
  }

  return new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
}

function buildMultiSpanRailTubeGeometry(
  baseCurve: THREE.CatmullRomCurve3,
  openSpans: readonly KmInterval[],
  totalDistanceKm: number,
  lateralOffset: number,
  verticalOffset: number,
  radius: number,
  radialSegs: number,
  totalSamples: number,
  label: string,
  extraCurves: readonly THREE.CatmullRomCurve3[] = []
): THREE.BufferGeometry {
  const safeTotal = Math.max(0.01, totalDistanceKm);
  const parts: THREE.BufferGeometry[] = [];

  for (const span of openSpans) {
    const spanKm = span.maxKm - span.minKm;
    if (spanKm <= 1e-3) continue;
    const isFullCorridorSpan =
      openSpans.length === 1 &&
      extraCurves.length === 0 &&
      span.minKm <= 1e-3 &&
      span.maxKm >= safeTotal - 1e-3;
    const spanSamples = isFullCorridorSpan
      ? totalSamples
      : Math.max(24, Math.round(totalSamples * (spanKm / safeTotal)));
    const curve = buildParallelRailCurveSpan(
      baseCurve,
      span.minKm,
      span.maxKm,
      safeTotal,
      lateralOffset,
      verticalOffset,
      spanSamples
    );
    parts.push(new THREE.TubeGeometry(curve, spanSamples, radius, radialSegs, false));
  }

  for (const extraCurve of extraCurves) {
    const len = extraCurve.getLength();
    if (len <= 0.2) continue;
    const curveSamples = Math.max(48, Math.min(240, Math.round(len / 0.85)));
    const offsetCurve = buildParallelRailCurveFromCurve(
      extraCurve,
      lateralOffset,
      verticalOffset,
      curveSamples
    );
    parts.push(new THREE.TubeGeometry(offsetCurve, curveSamples, radius, radialSegs, false));
  }

  return parts.length === 1
    ? finalizeGeometry(parts[0]!, label)
    : finalizeGeometry(mergeAndDispose(parts, label), label);
}

/**
 * Builds a uniform, tangent-matched turnout curve for `slot` (`tier >= 1`):
 * evaluates `evaluateTurnoutLateralAtKm` directly along evenly spaced km samples so
 * rails, ballast, sleepers, and OHE contact wires cascade smoothly off their parent tier
 * with zero kinks or dead-end elbows at outer platforms.
 */
function buildTierBranchCurve(
  baseCurve: THREE.CatmullRomCurve3,
  layout: StationTrackLayout,
  slot: PlatformTrackSlot,
  totalDistanceKm: number,
  railDeltaOffset: number,
  verticalOffset: number
): THREE.CatmullRomCurve3 {
  const tier = Math.floor((slot.platformNumber - 1) / 2);
  const win = getLadderSwitchWindow(layout, tier);
  const sideMainOffset = slot.side * DEFAULT_TRACK_HALF_SPACING;

  const hasEntry = layout.entryEndKm > layout.entryStartKm;
  const hasExit = layout.exitEndKm > layout.exitStartKm;

  const startKm = hasEntry ? Math.max(0, win.entrySwitchStartKm - 0.18) : layout.entryEndKm;
  const endKm = hasExit ? Math.min(totalDistanceKm, win.exitSwitchEndKm + 0.18) : layout.exitStartKm;
  const spanKm = Math.max(0.1, endKm - startKm);
  const samples = Math.max(84, Math.min(280, Math.round(spanKm / 0.09)));

  const pts: THREE.Vector3[] = [];
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  for (let i = 0; i <= samples; i++) {
    const km = startKm + (i / samples) * spanKm;
    const u = kmToProgress(km, totalDistanceKm);
    const center = baseCurve.getPointAt(u);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
    else lateral.normalize();

    const offset = evaluateTurnoutLateralAtKm(
      layout,
      slot.platformNumber,
      km,
      sideMainOffset,
      slot.trackOffset
    );

    center.addScaledVector(lateral, offset + railDeltaOffset);
    center.y += verticalOffset;
    pts.push(center);
  }

  return new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
}

function buildCrossoverRailCurves(
  baseCurve: THREE.CatmullRomCurve3,
  totalDistanceKm: number,
  startKm: number,
  endKm: number,
  fromOffset: number,
  toOffset: number,
  verticalOffset: number
): {
  center: THREE.CatmullRomCurve3;
  left: THREE.CatmullRomCurve3;
  right: THREE.CatmullRomCurve3;
} {
  const ptsC: THREE.Vector3[] = [];
  const ptsL: THREE.Vector3[] = [];
  const ptsR: THREE.Vector3[] = [];
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();
  const samples = 48;
  const spanKm = endKm - startKm;
  const leadKm = Math.min(0.14, spanKm * 0.08);
  const switchStartKm = startKm + leadKm;
  const switchEndKm = endKm - leadKm;
  const switchSpan = Math.max(1e-5, switchEndKm - switchStartKm);

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const km = startKm + t * spanKm;
    const smooth =
      km <= switchStartKm
        ? 0
        : km >= switchEndKm
          ? 1
          : smootherstep01((km - switchStartKm) / switchSpan);

    const u = kmToProgress(km, totalDistanceKm);
    const center = baseCurve.getPointAt(u);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
    else lateral.normalize();

    const offset = fromOffset + (toOffset - fromOffset) * smooth;
    const pC = center.clone().addScaledVector(lateral, offset);
    pC.y += verticalOffset;
    const pL = center.clone().addScaledVector(lateral, offset - RAIL_HALF_GAUGE);
    pL.y += verticalOffset;
    const pR = center.clone().addScaledVector(lateral, offset + RAIL_HALF_GAUGE);
    pR.y += verticalOffset;

    ptsC.push(pC);
    ptsL.push(pL);
    ptsR.push(pR);
  }

  return {
    center: new THREE.CatmullRomCurve3(ptsC, false, 'centripetal', 0.5),
    left: new THREE.CatmullRomCurve3(ptsL, false, 'centripetal', 0.5),
    right: new THREE.CatmullRomCurve3(ptsR, false, 'centripetal', 0.5),
  };
}

function buildBufferStopMatrix(
  railCenterPos: THREE.Vector3,
  faceDirection: THREE.Vector3
): THREE.Matrix4 {
  const dummy = new THREE.Object3D();
  dummy.position.set(railCenterPos.x, railCenterPos.y + 0.12, railCenterPos.z);
  dummy.rotation.set(0, Math.atan2(faceDirection.x, faceDirection.z), 0);
  dummy.updateMatrix();
  return dummy.matrix.clone();
}

function createStationNameboardTexture(stationName: string, stationCode: string): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    const empty = new THREE.DataTexture(new Uint8Array([250, 204, 21, 255]), 1, 1);
    empty.needsUpdate = true;
    return empty as unknown as THREE.CanvasTexture;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Classic Indian Railways golden-yellow background (#facc15)
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Dark inset frame border
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);

    // Top subtle station code badge
    ctx.fillStyle = '#1e293b';
    ctx.font = 'bold 28px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(stationCode.toUpperCase(), canvas.width / 2, 46);

    // Main station name (auto-fit width)
    const label = stationName.toUpperCase();
    let fontSize = 48;
    ctx.font = `900 ${fontSize}px system-ui, -apple-system, sans-serif`;
    while (ctx.measureText(label).width > canvas.width - 56 && fontSize > 24) {
      fontSize -= 2;
      ctx.font = `900 ${fontSize}px system-ui, -apple-system, sans-serif`;
    }
    ctx.fillStyle = '#0f172a';
    ctx.fillText(label, canvas.width / 2, 118);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function buildJunctionSpurData(
  baseCurve: THREE.CatmullRomCurve3,
  layout: StationTrackLayout,
  totalDistanceKm: number,
  side: -1 | 1
): {
  sleeperCurve: THREE.CatmullRomCurve3;
  railLCurve: THREE.CatmullRomCurve3;
  railRCurve: THREE.CatmullRomCurve3;
  oheWireCurve: THREE.CatmullRomCurve3;
  oheCantileverPortals: { mastMatrix: THREE.Matrix4; beamMatrix: THREE.Matrix4 }[];
  ballastGeo: THREE.BufferGeometry;
  bufferStopMatrix: THREE.Matrix4;
} {
  const isEndTerminus = layout.stationKm >= totalDistanceKm - 0.5 && layout.exitStartKm >= totalDistanceKm - 0.5;
  const anchorKm = isEndTerminus
    ? Math.max(0, layout.entryEndKm)
    : Math.min(totalDistanceKm, layout.exitStartKm);
  const sample = sampleRouteAtKm(baseCurve, anchorKm, totalDistanceKm, 'DOWN', 0);
  const origin = new THREE.Vector3(sample.position.x, sample.position.y, sample.position.z);
  const forward = new THREE.Vector3(sample.tangent.x, 0, sample.tangent.z).normalize();
  if (isEndTerminus) {
    forward.negate();
  }
  const lateral = new THREE.Vector3(sample.lateral.x, 0, sample.lateral.z).normalize();

  const outerOffset =
    layout.platformTracks
      .filter((t) => t.side === side)
      .reduce((max, t) => Math.max(max, Math.abs(t.trackOffset)), DEFAULT_TRACK_HALF_SPACING) *
    side;

  const samples = 28;
  const totalForward = 10.6;
  const totalLateral = side * 2.6;
  const leadFrac = 0.16;

  const centerPts: THREE.Vector3[] = [];
  const leftRailPts: THREE.Vector3[] = [];
  const rightRailPts: THREE.Vector3[] = [];
  const ohePts: THREE.Vector3[] = [];
  const oheCantileverPortals: { mastMatrix: THREE.Matrix4; beamMatrix: THREE.Matrix4 }[] = [];
  const ballastPositions: number[] = [];
  const ballastIndices: number[] = [];

  const tangentDir = new THREE.Vector3();
  const localLat = new THREE.Vector3();

  // First pass: compute centerline points along a collinear-start gentle ~14 deg curve
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const latFrac =
      t <= leadFrac ? 0 : smootherstep01((t - leadFrac) / (1 - leadFrac));
    const pt = origin
      .clone()
      .addScaledVector(lateral, outerOffset + totalLateral * latFrac)
      .addScaledVector(forward, totalForward * t);
    centerPts.push(pt);
  }

  // Second pass: build local frames for twin rails (0..0.92) and tapered trapezoidal ballast bed (0..1.0)
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const p = centerPts[i]!;
    const pPrev = centerPts[Math.max(0, i - 1)]!;
    const pNext = centerPts[Math.min(samples, i + 1)]!;
    tangentDir.subVectors(pNext, pPrev).normalize();
    localLat.crossVectors(tangentDir, WORLD_UP);
    if (localLat.lengthSq() < 1e-6) localLat.copy(lateral);
    else localLat.normalize();

    if (t <= 0.92) {
      const leftRailPt = p.clone().addScaledVector(localLat, -RAIL_HALF_GAUGE);
      leftRailPt.y += 0.12;
      const rightRailPt = p.clone().addScaledVector(localLat, RAIL_HALF_GAUGE);
      rightRailPt.y += 0.12;
      leftRailPts.push(leftRailPt);
      rightRailPts.push(rightRailPt);

      const ohePt = p.clone();
      ohePt.y += OHE_WIRE_HEIGHT;
      ohePts.push(ohePt);
    }

    // Taper ballast cleanly to ground level after the rail end (last 8%)
    const endTaper = t > 0.92 ? 1 - (t - 0.92) / 0.08 : 1;
    const topHalf = 0.14 + 0.1 * endTaper;
    const botHalf = 0.22 + 0.16 * endTaper;
    const bottomY = -0.06;
    const topY = -0.04 + 0.112 * endTaper;

    const blx = p.x - localLat.x * botHalf;
    const blz = p.z - localLat.z * botHalf;
    const tlx = p.x - localLat.x * topHalf;
    const tlz = p.z - localLat.z * topHalf;
    const trx = p.x + localLat.x * topHalf;
    const trz = p.z + localLat.z * topHalf;
    const brx = p.x + localLat.x * botHalf;
    const brz = p.z + localLat.z * botHalf;

    ballastPositions.push(
      blx, p.y + bottomY, blz,
      tlx, p.y + topY, tlz,
      trx, p.y + topY, trz,
      brx, p.y + bottomY, brz
    );

    if (i < samples) {
      const a = i * 4;
      const b = (i + 1) * 4;
      ballastIndices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
      ballastIndices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
      ballastIndices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
    }
  }

  const last = samples * 4;
  ballastIndices.push(0, 3, 2, 0, 2, 1);
  ballastIndices.push(last + 0, last + 1, last + 2, last + 0, last + 2, last + 3);

  const ballastGeo = new THREE.BufferGeometry();
  ballastGeo.setAttribute('position', new THREE.Float32BufferAttribute(ballastPositions, 3));
  ballastGeo.setIndex(ballastIndices);
  ballastGeo.computeVertexNormals();

  const sleeperPts = centerPts
    .filter((_, idx) => idx / samples <= 0.92)
    .map((pt) => {
      const s = pt.clone();
      s.y += 0.095;
      return s;
    });

  // Place buffer stop at the rail termination (last rail point ~t = 0.92), facing back into the spur
  const railEndIdx = Math.min(samples - 1, Math.floor(samples * 0.92));
  const endPos = centerPts[railEndIdx]!;
  const prevEndPos = centerPts[Math.max(0, railEndIdx - 1)]!;
  const backDir = new THREE.Vector3().subVectors(prevEndPos, endPos).setY(0).normalize();
  const bufferStopMatrix = buildBufferStopMatrix(endPos, backDir);

  // Cantilever OHE masts & arms along the junction spur (outside curve shoulder)
  const oheDummy = new THREE.Object3D();
  for (const idx of [8, 15, 20]) {
    const p = centerPts[idx];
    const pPrev = centerPts[Math.max(0, idx - 1)];
    const pNext = centerPts[Math.min(samples, idx + 1)];
    if (!p || !pPrev || !pNext) continue;

    tangentDir.subVectors(pNext, pPrev).normalize();
    localLat.crossVectors(tangentDir, WORLD_UP);
    if (localLat.lengthSq() < 1e-6) localLat.copy(lateral);
    else localLat.normalize();

    const yaw = Math.atan2(tangentDir.x, tangentDir.z);
    const mastSideOffset = side * 0.34;
    oheDummy.position.set(
      p.x + localLat.x * mastSideOffset,
      p.y + 0.275,
      p.z + localLat.z * mastSideOffset
    );
    oheDummy.rotation.set(0, yaw, 0);
    oheDummy.scale.set(1, 1, 1);
    oheDummy.updateMatrix();
    const mastMatrix = oheDummy.matrix.clone();

    const armCenterOffset = side * 0.15;
    oheDummy.position.set(
      p.x + localLat.x * armCenterOffset,
      p.y + 0.55,
      p.z + localLat.z * armCenterOffset
    );
    oheDummy.rotation.set(0, yaw, 0);
    oheDummy.scale.set(0.46, 1, 1);
    oheDummy.updateMatrix();
    const beamMatrix = oheDummy.matrix.clone();

    oheCantileverPortals.push({ mastMatrix, beamMatrix });
  }

  return {
    sleeperCurve: new THREE.CatmullRomCurve3(sleeperPts, false, 'centripetal', 0.5),
    railLCurve: new THREE.CatmullRomCurve3(leftRailPts, false, 'centripetal', 0.5),
    railRCurve: new THREE.CatmullRomCurve3(rightRailPts, false, 'centripetal', 0.5),
    oheWireCurve: new THREE.CatmullRomCurve3(ohePts, false, 'centripetal', 0.5),
    oheCantileverPortals,
    ballastGeo,
    bufferStopMatrix,
  };
}

function appendCurveSleeperMatrices(
  curve: THREE.CatmullRomCurve3,
  spacingWorld: number,
  outMatrices: THREE.Matrix4[],
  shouldSkipU?: (u: number) => boolean
): void {
  const length = curve.getLength();
  if (length < spacingWorld * 0.5) return;

  const count = Math.max(2, Math.floor(length / spacingWorld));
  const dummy = new THREE.Object3D();
  const pos = new THREE.Vector3();
  const tangent = new THREE.Vector3();

  for (let i = 0; i <= count; i++) {
    const u = i / count;
    if (shouldSkipU && shouldSkipU(u)) continue;

    curve.getPointAt(u, pos);
    curve.getTangentAt(u, tangent).normalize();
    dummy.position.copy(pos);
    // Keep sleepers strictly horizontal around Y aligned to local track heading
    dummy.rotation.set(0, Math.atan2(tangent.x, tangent.z), 0);
    dummy.updateMatrix();
    outMatrices.push(dummy.matrix.clone());
  }
}

function buildCurvedRibbonGeometry(
  baseCurve: THREE.CatmullRomCurve3,
  startKm: number,
  endKm: number,
  totalDistanceKm: number,
  centerOffset: number,
  width: number,
  bottomY: number,
  topY: number,
  samples = 18,
  startRampRatio = 0,
  endRampRatio = startRampRatio
): THREE.BufferGeometry {
  const halfW = width * 0.5;
  const positions: number[] = [];
  const indices: number[] = [];
  const center = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  // Build fraction array with exact vertices at ramp break points (startRampRatio and 1 - endRampRatio)
  const fracs: number[] = [];
  const sRamp = startRampRatio > 0 && startRampRatio < 0.45 ? startRampRatio : 0;
  const eRamp = endRampRatio > 0 && endRampRatio < 0.45 ? endRampRatio : 0;
  if (sRamp > 0 || eRamp > 0) {
    const rampSteps = 3;
    if (sRamp > 0) {
      for (let i = 0; i <= rampSteps; i++) {
        fracs.push((i / rampSteps) * sRamp);
      }
    } else {
      fracs.push(0);
    }
    const midSteps = Math.max(
      4,
      samples,
      Math.min(120, Math.ceil(Math.abs(endKm - startKm) / 0.075))
    );
    const midStart = sRamp;
    const midEnd = 1 - eRamp;
    for (let i = 1; i < midSteps; i++) {
      fracs.push(midStart + (i / midSteps) * (midEnd - midStart));
    }
    if (eRamp > 0) {
      for (let i = 0; i <= rampSteps; i++) {
        fracs.push(midEnd + (i / rampSteps) * eRamp);
      }
    } else {
      fracs.push(1);
    }
  } else {
    const denseSamples = Math.max(
      samples,
      Math.min(120, Math.ceil(Math.abs(endKm - startKm) / 0.075))
    );
    for (let i = 0; i <= denseSamples; i++) {
      fracs.push(i / denseSamples);
    }
  }

  for (let i = 0; i < fracs.length; i++) {
    const frac = fracs[i]!;
    const km = startKm + frac * (endKm - startKm);
    const u = kmToProgress(km, totalDistanceKm);
    baseCurve.getPointAt(u, center);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
    else lateral.normalize();

    let ramp = 1;
    if (sRamp > 0 && frac < sRamp) {
      ramp = frac / sRamp;
    } else if (eRamp > 0 && frac > 1 - eRamp) {
      ramp = (1 - frac) / eRamp;
    }

    // Taper height smoothly down to ballast level (bottomY + 0.02) and chamfer end width
    const hasRamp = sRamp > 0 || eRamp > 0;
    const localTopY = hasRamp ? bottomY + 0.02 + (topY - (bottomY + 0.02)) * ramp : topY;
    const localHalfW = hasRamp ? halfW * (0.72 + 0.28 * ramp) : halfW;

    const leftOff = centerOffset - localHalfW;
    const rightOff = centerOffset + localHalfW;

    const blx = center.x + lateral.x * leftOff;
    const blz = center.z + lateral.z * leftOff;
    const trx = center.x + lateral.x * rightOff;
    const trz = center.z + lateral.z * rightOff;

    positions.push(
      blx, center.y + bottomY, blz,
      blx, center.y + localTopY, blz,
      trx, center.y + localTopY, trz,
      trx, center.y + bottomY, trz
    );

    if (i < fracs.length - 1) {
      const a = i * 4;
      const b = (i + 1) * 4;
      indices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
      indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
      indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
    }
  }

  const last = (fracs.length - 1) * 4;
  indices.push(0, 3, 2, 0, 2, 1);
  indices.push(last + 0, last + 1, last + 2, last + 0, last + 2, last + 3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return finalizeGeometry(geo, 'curvedRibbon');
}

function buildHighlightRibbonGeometry(
  baseCurve: THREE.CatmullRomCurve3,
  samples: number,
  halfWidth: number,
  yOffset: number,
  label: string
): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const center = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    baseCurve.getPointAt(u, center);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
    else lateral.normalize();

    const y = center.y + yOffset;
    positions.push(
      center.x - lateral.x * halfWidth,
      y,
      center.z - lateral.z * halfWidth,
      center.x + lateral.x * halfWidth,
      y,
      center.z + lateral.z * halfWidth
    );

    if (i < samples) {
      const a = i * 2;
      const b = (i + 1) * 2;
      indices.push(a, a + 1, b + 1, a, b + 1, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return finalizeGeometry(geo, label);
}

function buildEmbankmentGeometry(
  baseCurve: THREE.CatmullRomCurve3,
  stationLayouts: StationTrackLayout[],
  totalDistanceKm: number,
  samples = Math.min(3000, Math.max(1900, Math.round(totalDistanceKm * 4.5))),
  openSpans: readonly KmInterval[] = [{ minKm: 0, maxKm: Math.max(0.01, totalDistanceKm) }],
  extraCurves: readonly THREE.CatmullRomCurve3[] = []
): THREE.BufferGeometry {
  const baseTopHalf = 0.48;
  const bottomY = TRACK_SURFACE_SPEC.embankmentBottomY;
  const topY = TRACK_SURFACE_SPEC.embankmentTopY;

  const safeTotal = Math.max(0.01, totalDistanceKm);
  const parts: THREE.BufferGeometry[] = [];
  const center = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  for (const span of openSpans) {
    const spanKm = span.maxKm - span.minKm;
    if (spanKm <= 1e-3) continue;
    const isFullCorridorSpan =
      openSpans.length === 1 && span.minKm <= 1e-3 && span.maxKm >= safeTotal - 1e-3;
    const spanSamples = isFullCorridorSpan
      ? samples
      : Math.max(24, Math.round(samples * (spanKm / safeTotal)));

    const positions: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= spanSamples; i++) {
      const km = span.minKm + (i / spanSamples) * spanKm;
      const u = kmToProgress(km, safeTotal);
      baseCurve.getPointAt(u, center);
      baseCurve.getTangentAt(u, tangent).normalize();
      lateral.crossVectors(tangent, WORLD_UP);
      if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
      else lateral.normalize();

      let leftTopHalf = baseTopHalf;
      let rightTopHalf = baseTopHalf;

      for (const layout of stationLayouts) {
        if (!layout.isMultiPlatform) continue;
        const taperKm = 0.65;
        if (km < layout.entryStartKm - taperKm || km > layout.exitEndKm + taperKm) continue;

        let taperWeight = 1;
        if (km < layout.entryStartKm) {
          taperWeight = smootherstep01((km - (layout.entryStartKm - taperKm)) / taperKm);
        } else if (km > layout.exitEndKm) {
          taperWeight = smootherstep01(((layout.exitEndKm + taperKm) - km) / taperKm);
        }
        const clampedLayoutKm = Math.min(layout.exitEndKm, Math.max(layout.entryStartKm, km));

        const oddTracks = layout.platformTracks.filter((t) => t.side === -1);
        const evenTracks = layout.platformTracks.filter((t) => t.side === 1);
        const maxOdd = oddTracks[oddTracks.length - 1];
        const maxEven = evenTracks[evenTracks.length - 1];

        if (maxOdd) {
          const curLeft = Math.abs(
            evaluateTurnoutLateralAtKm(
              layout,
              maxOdd.platformNumber,
              clampedLayoutKm,
              -DEFAULT_TRACK_HALF_SPACING,
              maxOdd.trackOffset
            )
          );
          const targetLeft = Math.max(baseTopHalf, curLeft + 0.42);
          leftTopHalf = Math.max(leftTopHalf, baseTopHalf + (targetLeft - baseTopHalf) * taperWeight);
        }

        if (maxEven) {
          const curRight = Math.abs(
            evaluateTurnoutLateralAtKm(
              layout,
              maxEven.platformNumber,
              clampedLayoutKm,
              DEFAULT_TRACK_HALF_SPACING,
              maxEven.trackOffset
            )
          );
          const targetRight = Math.max(baseTopHalf, curRight + 0.42);
          rightTopHalf = Math.max(rightTopHalf, baseTopHalf + (targetRight - baseTopHalf) * taperWeight);
        }
      }

      const leftBottomHalf = leftTopHalf + 0.22;
      const rightBottomHalf = rightTopHalf + 0.22;

      const blx = center.x - lateral.x * leftBottomHalf;
      const blz = center.z - lateral.z * leftBottomHalf;
      const tlx = center.x - lateral.x * leftTopHalf;
      const tlz = center.z - lateral.z * leftTopHalf;
      const trx = center.x + lateral.x * rightTopHalf;
      const trz = center.z + lateral.z * rightTopHalf;
      const brx = center.x + lateral.x * rightBottomHalf;
      const brz = center.z + lateral.z * rightBottomHalf;

      positions.push(
        blx, center.y + bottomY, blz,
        tlx, center.y + topY, tlz,
        trx, center.y + topY, trz,
        brx, center.y + bottomY, brz
      );

      if (i < spanSamples) {
        const a = i * 4;
        const b = (i + 1) * 4;
        indices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
        indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
        indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
      }
    }

    if (!isFullCorridorSpan && spanSamples > 0) {
      const last = spanSamples * 4;
      indices.push(0, 3, 2, 0, 2, 1);
      indices.push(last + 0, last + 1, last + 2, last + 0, last + 2, last + 3);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    parts.push(geo);
  }

  for (const extraCurve of extraCurves) {
    const len = extraCurve.getLength();
    if (len <= 0.2) continue;
    const curveSamples = Math.max(48, Math.min(240, Math.round(len / 0.85)));
    const positions: number[] = [];
    const indices: number[] = [];
    const botHalf = baseTopHalf + 0.22;

    for (let i = 0; i <= curveSamples; i++) {
      const u = i / curveSamples;
      extraCurve.getPointAt(u, center);
      extraCurve.getTangentAt(u, tangent).normalize();
      lateral.crossVectors(tangent, WORLD_UP);
      if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
      else lateral.normalize();

      positions.push(
        center.x - lateral.x * botHalf, center.y + bottomY, center.z - lateral.z * botHalf,
        center.x - lateral.x * baseTopHalf, center.y + topY, center.z - lateral.z * baseTopHalf,
        center.x + lateral.x * baseTopHalf, center.y + topY, center.z + lateral.z * baseTopHalf,
        center.x + lateral.x * botHalf, center.y + bottomY, center.z + lateral.z * botHalf
      );
      if (i < curveSamples) {
        const a = i * 4;
        const b = (i + 1) * 4;
        indices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
        indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
        indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    parts.push(geo);
  }

  return parts.length === 1 ? parts[0]! : mergeAndDispose(parts, 'embankment');
}

/**
 * Deduplicates corridor stations by uppercase station code so overlapping/repeated
 * records never render duplicate 3D station markers, platforms, or BOARD badges.
 */
export function dedupeStationsByCode(stations: readonly Station[]): Station[] {
  const seen = new Set<string>();
  const unique: Station[] = [];
  for (const s of stations) {
    const code = s.code.trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    unique.push(s);
  }
  return unique;
}

export const FOB_STAIR_SPEC = (() => {
  const fobCenterY = 0.96;
  const topAnchorY = 0.96;
  const bottomAnchorY = 0.165;
  const topEdgeZ = 0.1;
  const bottomLandingZ = 0.98;
  const runZ = bottomLandingZ - topEdgeZ;
  const dropY = topAnchorY - bottomAnchorY;
  return {
    fobCenterY,
    topAnchorY,
    bottomAnchorY,
    topEdgeZ,
    bottomLandingZ,
    length: Math.hypot(runZ, dropY),
    pitchRad: Math.atan2(dropY, runZ),
    localY: (topAnchorY + bottomAnchorY) * 0.5 - fobCenterY,
    localZ: (topEdgeZ + bottomLandingZ) * 0.5,
  };
})();

export function computeStationFobPlacement(
  deckOffsets: readonly number[],
  _pinSide: -1 | 1 = 1
): {
  maxLeftDeckAbs: number;
  maxRightDeckAbs: number;
  fobSpan: number;
  fobCenterOffset: number;
  leftStairLocalX: number;
  rightStairLocalX: number;
  pinOffset: number;
} {
  const maxLeftDeckAbs = deckOffsets
    .filter((d) => d < 0)
    .reduce((max, offset) => Math.max(max, Math.abs(offset)), 0.44);
  const maxRightDeckAbs = deckOffsets
    .filter((d) => d > 0)
    .reduce((max, offset) => Math.max(max, Math.abs(offset)), 0.44);
  const fobSpan = maxLeftDeckAbs + maxRightDeckAbs + PLATFORM_DECK_WIDTH + 0.08;
  // Group local +X aligns with -sample.lateral (d < 0 decks), local -X aligns with +sample.lateral (d > 0 decks)
  const fobCenterOffset = (maxLeftDeckAbs - maxRightDeckAbs) * 0.5;
  const leftStairLocalX = maxLeftDeckAbs - fobCenterOffset;
  const rightStairLocalX = -maxRightDeckAbs - fobCenterOffset;
  const pinOffset = fobCenterOffset;

  return {
    maxLeftDeckAbs,
    maxRightDeckAbs,
    fobSpan,
    fobCenterOffset,
    leftStairLocalX,
    rightStairLocalX,
    pinOffset,
  };
}

function buildSleeperBlockedSpansKm(
  gaps: readonly TerminusDeadEndGap[],
  totalDistanceKm: number
): KmInterval[] {
  const safeTotal = Math.max(0.01, totalDistanceKm);
  return gaps.map((gap) => ({
    minKm: gap.terminusEnd === 'END' ? Math.max(0, gap.minKm - 0.03) : gap.minKm,
    maxKm: gap.terminusEnd === 'START' ? Math.min(safeTotal, gap.maxKm + 0.03) : gap.maxKm,
  }));
}

export function forEachMainlineSleeperMatrix(
  baseCurve: THREE.CatmullRomCurve3,
  sleeperCount: number,
  onMatrix: (instanceIndex: number, matrix: THREE.Matrix4) => void,
  uRange?: { minU: number; maxU: number } | null,
  blockedSpansKm?: readonly KmInterval[],
  totalDistanceKm?: number
): number {
  const dummy = new THREE.Object3D();
  const pos = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();
  // Prevent short branches (where budget floor 1400 yields pitch < 0.075m sleeper depth)
  // from overlapping adjacent ties into a flat solid grey ribbon inside station yards.
  const avgPitch = baseCurve.getLength() / Math.max(1, sleeperCount - 1);
  const stride = avgPitch < 0.22 ? Math.ceil(0.22 / Math.max(0.01, avgPitch)) : 1;
  const hasBlockedSpans =
    blockedSpansKm !== undefined && blockedSpansKm.length > 0 && totalDistanceKm !== undefined;

  let instanceIdx = 0;
  for (let i = 0; i < sleeperCount; i++) {
    const u = i / Math.max(1, sleeperCount - 1);
    if (uRange && (u < uRange.minU || u > uRange.maxU)) {
      continue;
    }
    const isBlocked =
      hasBlockedSpans && isKmInIntervals(u * totalDistanceKm!, blockedSpansKm!);
    if ((stride > 1 && i % stride !== 0) || isBlocked) {
      if (!uRange) {
        onMatrix(instanceIdx++, _hiddenStatePinMatrix);
        onMatrix(instanceIdx++, _hiddenStatePinMatrix);
      }
      continue;
    }

    baseCurve.getPointAt(u, pos);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
    else lateral.normalize();

    const yaw = Math.atan2(tangent.x, tangent.z);
    for (const sign of [-1, 1]) {
      dummy.position.copy(pos).addScaledVector(lateral, sign * DEFAULT_TRACK_HALF_SPACING);
      dummy.position.y += TRACK_SURFACE_SPEC.sleeperCenterY;
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      onMatrix(instanceIdx++, dummy.matrix);
    }
  }
  return instanceIdx;
}

export interface SpurOhePortalEntry {
  mastMatrix: THREE.Matrix4;
  beamMatrix: THREE.Matrix4;
}

export interface CrossoverSegmentSpec {
  startKm: number;
  endKm: number;
  fromOffset: number;
  toOffset: number;
}

/**
 * Computes bidirectional crossover switch segments at entry/exit throats of multi-platform junctions.
 * 4+ PF hubs receive complementary double-diamond diagonals so both ODD and EVEN platforms route
 * onto either mainline track cleanly.
 */
export function computeMultiPlatformCrossoverSegments(
  layout: StationTrackLayout
): CrossoverSegmentSpec[] {
  if (!layout.isMultiPlatform) return [];
  const firstWin = getLadderSwitchWindow(layout, 1);
  const isFourPlusPlatforms = layout.platformTracks.length >= 4;
  const segments: CrossoverSegmentSpec[] = [];

  const entrySpanKm = layout.entryEndKm - layout.entryStartKm;
  if (entrySpanKm > 0.35) {
    segments.push({
      startKm: layout.entryStartKm,
      endKm: firstWin.entryCrossoverEndKm,
      fromOffset: DEFAULT_TRACK_HALF_SPACING,
      toOffset: -DEFAULT_TRACK_HALF_SPACING,
    });
    if (isFourPlusPlatforms) {
      segments.push({
        startKm: layout.entryStartKm,
        endKm: firstWin.entryCrossoverEndKm,
        fromOffset: -DEFAULT_TRACK_HALF_SPACING,
        toOffset: DEFAULT_TRACK_HALF_SPACING,
      });
    }
  }

  const exitSpanKm = layout.exitEndKm - layout.exitStartKm;
  if (exitSpanKm > 0.35) {
    segments.push({
      startKm: firstWin.exitCrossoverStartKm,
      endKm: layout.exitEndKm,
      fromOffset: -DEFAULT_TRACK_HALF_SPACING,
      toOffset: DEFAULT_TRACK_HALF_SPACING,
    });
    if (isFourPlusPlatforms) {
      segments.push({
        startKm: firstWin.exitCrossoverStartKm,
        endKm: layout.exitEndKm,
        fromOffset: DEFAULT_TRACK_HALF_SPACING,
        toOffset: -DEFAULT_TRACK_HALF_SPACING,
      });
    }
  }

  return segments;
}

export function buildOhePortalMatrices(
  baseCurve: THREE.CatmullRomCurve3,
  corridor: Corridor,
  stationLayouts: readonly StationTrackLayout[],
  mainlineGantryCount: number,
  spurOhePortals: readonly SpurOhePortalEntry[] = [],
  deadEndGapsKm: readonly KmInterval[] = [],
  reversingConnectors: readonly TerminusReversingConnector[] = []
): { mastMatrices: THREE.Matrix4[]; beamMatrices: THREE.Matrix4[]; portalKms: number[] } {
  const mastMatrices: THREE.Matrix4[] = [];
  const beamMatrices: THREE.Matrix4[] = [];
  const portalKms: number[] = [];

  const dummy = new THREE.Object3D();
  const pos = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  const baseLen = Math.max(1, baseCurve.getLength());
  const wuPerKm = Math.max(0.5, baseLen / Math.max(1, corridor.totalDistanceKm));
  // Enforce >= ~4.95 wu world-space portal separation on short corridors hitting the 48-gantry budget floor
  // while leaving SBC-MAS (~5.13 wu) and standard corridors untouched.
  const minMainlineGapKm = 4.95 / wuPerKm;
  const minYardTurnoutGapKm = 5.0 / wuPerKm;

  const isTooCloseToExistingPortal = (km: number, minGapKm: number): boolean => {
    for (let i = 0; i < portalKms.length; i++) {
      if (Math.abs(km - portalKms[i]!) < minGapKm) {
        return true;
      }
    }
    return false;
  };

  const addPortalAtKm = (km: number, leftSpan: number, rightSpan: number) => {
    portalKms.push(km);
    const u = kmToProgress(km, corridor.totalDistanceKm);
    baseCurve.getPointAt(u, pos);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
    else lateral.normalize();

    const yaw = Math.atan2(tangent.x, tangent.z);

    // Left mast
    dummy.position.copy(pos).addScaledVector(lateral, -leftSpan);
    dummy.position.y += 0.275;
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    mastMatrices.push(dummy.matrix.clone());

    // Right mast
    dummy.position.copy(pos).addScaledVector(lateral, rightSpan);
    dummy.position.y += 0.275;
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    mastMatrices.push(dummy.matrix.clone());

    // Crossbeam spanning from -leftSpan to +rightSpan
    const centerOffset = (rightSpan - leftSpan) * 0.5;
    const beamWidth = leftSpan + rightSpan + 0.1;
    dummy.position.copy(pos).addScaledVector(lateral, centerOffset);
    dummy.position.y += 0.55;
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(beamWidth, 1, 1);
    dummy.updateMatrix();
    beamMatrices.push(dummy.matrix.clone());
  };

  // 1) Open mainline portals
  let lastMainlineKm = -Infinity;
  for (let i = 0; i < mainlineGantryCount; i++) {
    const u = (i + 0.5) / mainlineGantryCount;
    const km = u * corridor.totalDistanceKm;
    const insideStationOrThroat = stationLayouts.some(
      (layout) => km >= layout.entryStartKm - 0.5 && km <= layout.exitEndKm + 0.5
    );
    const insideDeadEndGap = isKmInIntervals(km, deadEndGapsKm);
    if (!insideStationOrThroat && !insideDeadEndGap && km - lastMainlineKm >= minMainlineGapKm) {
      addPortalAtKm(km, 0.5, 0.5);
      lastMainlineKm = km;
    }
  }

  // 2) Wide portals across station throats and yards (world-space spaced & clear of FOB/canopies)
  const targetYardPortalWorldGap = 6.6;
  const portalStepKm = Math.max(3.2, targetYardPortalWorldGap / wuPerKm);
  const fobClearKm = Math.max(1.2, 2.6 / wuPerKm);

  for (const layout of stationLayouts) {
    const startKm = Math.max(0.4, layout.entryStartKm + 0.5);
    const endKm = Math.min(corridor.totalDistanceKm - 0.4, layout.exitEndKm - 0.5);
    if (endKm <= startKm) continue;

    const oddTracks = layout.platformTracks.filter((t) => t.side === -1);
    const evenTracks = layout.platformTracks.filter((t) => t.side === 1);
    const maxOdd = oddTracks[oddTracks.length - 1];
    const maxEven = evenTracks[evenTracks.length - 1];

    const maxLeftDeckAbs = layout.deckOffsets
      .filter((d) => d < 0)
      .reduce((m, d) => Math.max(m, Math.abs(d)), 0.62);
    const maxRightDeckAbs = layout.deckOffsets
      .filter((d) => d > 0)
      .reduce((m, d) => Math.max(m, Math.abs(d)), 0.62);

    const steps = Math.max(1, Math.round((endKm - startKm) / portalStepKm));
    for (let s = 0; s <= steps; s++) {
      const km = startKm + (s / steps) * (endKm - startKm);
      // Keep clear of central Foot-Over-Bridge (FOB) and canopy roofs
      if (layout.isMultiPlatform && Math.abs(km - layout.stationKm) < fobClearKm) {
        continue;
      }
      if (isTooCloseToExistingPortal(km, minYardTurnoutGapKm)) {
        continue;
      }

      const inPlatformYard = km >= layout.entryEndKm - 0.25 && km <= layout.exitStartKm + 0.25;
      let leftSpan = 0.52;
      let rightSpan = 0.52;

      if (inPlatformYard) {
        leftSpan = Math.max(0.56, maxLeftDeckAbs + 0.18);
        rightSpan = Math.max(0.56, maxRightDeckAbs + 0.18);
      } else {
        if (maxOdd) {
          const curLeft = Math.abs(
            evaluateTurnoutLateralAtKm(
              layout,
              maxOdd.platformNumber,
              km,
              -DEFAULT_TRACK_HALF_SPACING,
              maxOdd.trackOffset
            )
          );
          leftSpan = Math.max(0.52, curLeft + 0.3);
        }
        if (maxEven) {
          const curRight = Math.abs(
            evaluateTurnoutLateralAtKm(
              layout,
              maxEven.platformNumber,
              km,
              DEFAULT_TRACK_HALF_SPACING,
              maxEven.trackOffset
            )
          );
          rightSpan = Math.max(0.52, curRight + 0.3);
        }
      }

      addPortalAtKm(km, leftSpan, rightSpan);
    }
  }

  // 3) Single-track cantilever masts & arms along junction branch spurs
  for (const spurPortal of spurOhePortals) {
    mastMatrices.push(spurPortal.mastMatrix);
    beamMatrices.push(spurPortal.beamMatrix);
  }

  // 4) Standard double-track OHE portals along reversing-throat connector branches
  for (const connector of reversingConnectors) {
    const len = connector.curve.getLength();
    if (len < 10) continue;
    const stepWorld = 5.13;
    const count = Math.max(1, Math.floor((len - 7.0) / stepWorld));
    for (let i = 0; i <= count; i++) {
      const dist = 3.5 + (i / Math.max(1, count)) * Math.max(0.1, len - 7.0);
      const u = Math.min(0.98, Math.max(0.02, dist / len));
      connector.curve.getPointAt(u, pos);
      connector.curve.getTangentAt(u, tangent).normalize();
      lateral.crossVectors(tangent, WORLD_UP);
      if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
      else lateral.normalize();

      const yaw = Math.atan2(tangent.x, tangent.z);
      const span = 0.5;

      dummy.position.copy(pos).addScaledVector(lateral, -span);
      dummy.position.y += 0.275;
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mastMatrices.push(dummy.matrix.clone());

      dummy.position.copy(pos).addScaledVector(lateral, span);
      dummy.position.y += 0.275;
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mastMatrices.push(dummy.matrix.clone());

      dummy.position.copy(pos);
      dummy.position.y += 0.55;
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(span * 2 + 0.1, 1, 1);
      dummy.updateMatrix();
      beamMatrices.push(dummy.matrix.clone());
    }
  }

  return { mastMatrices, beamMatrices, portalKms };
}

export const LONG_CORRIDOR_LOD_STATION_THRESHOLD = 40;

/**
 * Selects active nearby station codes for detailed 3D yard/fixture generation on
 * long stitched corridors (`>= 40` stations) around the selected focus station and
 * current camera cluster, keeping distant stops as lightweight corridor spine pins.
 */
export function selectActiveLodStationCodes(
  stations: readonly Pick<Station, 'code'>[],
  primaryAnchorCode: string | null | undefined,
  cameraAnchorCode?: string | null,
  selectedRadius = 2,
  cameraRadius = 2
): Set<string> {
  if (stations.length < LONG_CORRIDOR_LOD_STATION_THRESHOLD) {
    return new Set(stations.map((s) => s.code));
  }
  const active = new Set<string>();
  const addWindow = (code: string | null | undefined, radius: number, fallbackIdx: number) => {
    const clean = code?.trim().toUpperCase();
    const foundIdx = clean
      ? stations.findIndex((s) => s.code.trim().toUpperCase() === clean)
      : -1;
    const centerIdx = foundIdx >= 0 ? foundIdx : fallbackIdx;
    const lo = Math.max(0, centerIdx - radius);
    const hi = Math.min(stations.length - 1, centerIdx + radius);
    for (let i = lo; i <= hi; i++) {
      active.add(stations[i]!.code);
    }
  };
  addWindow(primaryAnchorCode, selectedRadius, 0);
  if (cameraAnchorCode) {
    addWindow(cameraAnchorCode, cameraRadius, 0);
  }
  return active;
}

export function computeMainlineSleeperActiveSpanKm(
  stations: readonly Pick<Station, 'code' | 'distanceKm'>[],
  activeCodes: ReadonlySet<string> | null | undefined,
  totalDistanceKm: number,
  marginKm = 120
): { minKm: number; maxKm: number } {
  const safeTotalKm = Math.max(0.01, totalDistanceKm);
  if (!activeCodes || activeCodes.size === 0 || stations.length === 0) {
    return { minKm: 0, maxKm: safeTotalKm };
  }
  let minKm = Number.POSITIVE_INFINITY;
  let maxKm = Number.NEGATIVE_INFINITY;
  for (const s of stations) {
    if (!activeCodes.has(s.code)) continue;
    if (s.distanceKm < minKm) minKm = s.distanceKm;
    if (s.distanceKm > maxKm) maxKm = s.distanceKm;
  }
  if (!Number.isFinite(minKm) || !Number.isFinite(maxKm)) {
    return { minKm: 0, maxKm: safeTotalKm };
  }
  return {
    minKm: Math.max(0, minKm - marginKm),
    maxKm: Math.min(safeTotalKm, maxKm + marginKm),
  };
}

export function buildCorridorMainlineData(
  corridor: Corridor,
  stations: readonly Station[]
) {
  const uniqueStations = dedupeStationsByCode(stations);
  const baseCurve = buildCorridorCurve(corridor.waypoints);
  const trackBudgets = computeTrackRenderBudgets(
    corridor.id,
    corridor.totalDistanceKm,
    baseCurve.getLength()
  );
  const stationLayouts = uniqueStations.map((s) =>
    computeStationTrackLayout(s, corridor.totalDistanceKm, uniqueStations)
  );

  const reversingConnectors = computeTerminusReversingConnectors(
    baseCurve,
    stationLayouts,
    corridor.totalDistanceKm,
    isLatLngInsideIndiaMainland
  );
  const deadEndGapsKm = reversingConnectors.map((c) => c.gap);
  const openSpansKm = subtractKmIntervals(corridor.totalDistanceKm, deadEndGapsKm);
  const connectorCurves = reversingConnectors.map((c) => c.curve);
  const sleeperBlockedSpansKm = buildSleeperBlockedSpansKm(
    deadEndGapsKm,
    corridor.totalDistanceKm
  );

  const embankment = buildEmbankmentGeometry(
    baseCurve,
    stationLayouts,
    corridor.totalDistanceKm,
    trackBudgets.embankmentSamples,
    openSpansKm,
    connectorCurves
  );

  const railCurveSamples = trackBudgets.railCurveSamples;
  const bedSegs = trackBudgets.bedSegs;

  const highlightSegs = Math.min(640, Math.max(220, Math.round(corridor.totalDistanceKm * 0.3)));
  const highlightHaloHalfWidth = Math.max(10, corridor.totalDistanceKm * 0.015);
  const highlightCoreHalfWidth = Math.max(4.5, corridor.totalDistanceKm * 0.0072);

  // Pre-seed mainline sleeper spatial hash once so window shifts skip rescanning all mainline sleepers
  const sleeperCellSize = 0.22;
  const mainlineSleeperGrid = new Map<string, Array<[number, number, number]>>();
  forEachMainlineSleeperMatrix(
    baseCurve,
    trackBudgets.mainlineSleeperCount,
    (_idx, m) => {
      const e = m.elements;
      if (e[0] === 0 && e[5] === 0 && e[10] === 0) return;
      const x = e[12]!;
      const y = e[13]!;
      const z = e[14]!;
      if (y > -50) {
        const key = `${Math.floor(x / sleeperCellSize)},${Math.floor(z / sleeperCellSize)}`;
        let bucket = mainlineSleeperGrid.get(key);
        if (!bucket) {
          bucket = [];
          mainlineSleeperGrid.set(key, bucket);
        }
        bucket.push([x, y, z]);
      }
    },
    null,
    sleeperBlockedSpansKm,
    corridor.totalDistanceKm
  );

  return {
    uniqueStations,
    baseCurve,
    trackBudgets,
    stationLayouts,
    reversingConnectors,
    deadEndGapsKm,
    openSpansKm,
    sleeperBlockedSpansKm,
    mainlineSleeperGrid,
    mainlineGeometries: {
      embankment: finalizeGeometry(embankment, 'embankment'),
      // Seat ballast crown cleanly below sleepers (bottom 0.074, center 0.095) and rail heads (y=0.144)
      downBed: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        -DEFAULT_TRACK_HALF_SPACING,
        TRACK_SURFACE_SPEC.ballastCenterY,
        0.11,
        6,
        bedSegs,
        'downBed',
        connectorCurves
      ),
      upBed: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        DEFAULT_TRACK_HALF_SPACING,
        TRACK_SURFACE_SPEC.ballastCenterY,
        0.11,
        6,
        bedSegs,
        'upBed',
        connectorCurves
      ),
      guideLeft: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        -0.54,
        0.04,
        0.024,
        5,
        bedSegs,
        'guideLeft',
        connectorCurves
      ),
      guideRight: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        0.54,
        0.04,
        0.024,
        5,
        bedSegs,
        'guideRight',
        connectorCurves
      ),
      highlightHalo: buildHighlightRibbonGeometry(
        baseCurve,
        highlightSegs,
        highlightHaloHalfWidth,
        HIGHLIGHT_RIBBON_CONFIG.haloYOffset,
        'highlightHalo'
      ),
      highlightCore: buildHighlightRibbonGeometry(
        baseCurve,
        highlightSegs,
        highlightCoreHalfWidth,
        HIGHLIGHT_RIBBON_CONFIG.coreYOffset,
        'highlightCore'
      ),
      downRailL: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        -DEFAULT_TRACK_HALF_SPACING - RAIL_HALF_GAUGE,
        0.12,
        0.024,
        6,
        railCurveSamples,
        'downRailL',
        connectorCurves
      ),
      downRailR: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        -DEFAULT_TRACK_HALF_SPACING + RAIL_HALF_GAUGE,
        0.12,
        0.024,
        6,
        railCurveSamples,
        'downRailR',
        connectorCurves
      ),
      upRailL: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        DEFAULT_TRACK_HALF_SPACING - RAIL_HALF_GAUGE,
        0.12,
        0.024,
        6,
        railCurveSamples,
        'upRailL',
        connectorCurves
      ),
      upRailR: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        DEFAULT_TRACK_HALF_SPACING + RAIL_HALF_GAUGE,
        0.12,
        0.024,
        6,
        railCurveSamples,
        'upRailR',
        connectorCurves
      ),
      oheWireDown: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        -DEFAULT_TRACK_HALF_SPACING,
        OHE_WIRE_HEIGHT,
        OHE_WIRE_RADIUS,
        5,
        railCurveSamples,
        'oheWireDown',
        connectorCurves
      ),
      oheWireUp: buildMultiSpanRailTubeGeometry(
        baseCurve,
        openSpansKm,
        corridor.totalDistanceKm,
        DEFAULT_TRACK_HALF_SPACING,
        OHE_WIRE_HEIGHT,
        OHE_WIRE_RADIUS,
        5,
        railCurveSamples,
        'oheWireUp',
        connectorCurves
      ),
    },
  };
}

export function buildCorridorStationWindowData(
  mainline: ReturnType<typeof buildCorridorMainlineData>,
  corridor: Corridor,
  activeStationCodes?: ReadonlySet<string>
) {
  const { baseCurve, trackBudgets, stationLayouts, mainlineSleeperGrid } = mainline;

  const turnoutBallastParts: THREE.BufferGeometry[] = [];
  const turnoutRailParts: THREE.BufferGeometry[] = [];
  const oheWireExtraParts: THREE.BufferGeometry[] = [];
  const junctionSpurBallastParts: THREE.BufferGeometry[] = [];
  const junctionSpurRailParts: THREE.BufferGeometry[] = [];
  const sleeperMatrices: THREE.Matrix4[] = [];
  const bumperMatrices: THREE.Matrix4[] = [];
  const seatBenchMatrices: THREE.Matrix4[] = [];
  const seatBenchColors: THREE.Color[] = [];
  const boardPostMatrices: THREE.Matrix4[] = [];
  const boardBackingMatrices: THREE.Matrix4[] = [];
  const spurPortals: { mastMatrix: THREE.Matrix4; beamMatrix: THREE.Matrix4 }[] = [];
  const boardFaces: {
    stationCode: string;
    position: [number, number, number];
    yaw: number;
  }[] = [];

  const stationTactileParts: THREE.BufferGeometry[] = [];
  const stationCanopyParts: THREE.BufferGeometry[] = [];
  const stationWarmLightParts: THREE.BufferGeometry[] = [];
  const stationDeckByCode: Record<string, THREE.BufferGeometry> = {};

  for (const layout of stationLayouts) {
    if (activeStationCodes && !activeStationCodes.has(layout.stationCode)) {
      continue;
    }
    if (layout.isMultiPlatform && layout.exitEndKm > layout.entryStartKm) {
      for (const slot of layout.platformTracks) {
        if (slot.isMainline) continue;

        const bedCurve = buildTierBranchCurve(
          baseCurve,
          layout,
          slot,
          corridor.totalDistanceKm,
          0,
          TRACK_SURFACE_SPEC.ballastCenterY
        );
        const sleeperCurve = buildTierBranchCurve(
          baseCurve,
          layout,
          slot,
          corridor.totalDistanceKm,
          0,
          0.095
        );
        const railLCurve = buildTierBranchCurve(
          baseCurve,
          layout,
          slot,
          corridor.totalDistanceKm,
          -RAIL_HALF_GAUGE,
          0.12
        );
        const railRCurve = buildTierBranchCurve(
          baseCurve,
          layout,
          slot,
          corridor.totalDistanceKm,
          RAIL_HALF_GAUGE,
          0.12
        );

        const tier = Math.floor((slot.platformNumber - 1) / 2);
        const win = getLadderSwitchWindow(layout, tier);
        const hasEntry = layout.entryEndKm > layout.entryStartKm;
        const hasExit = layout.exitEndKm > layout.exitStartKm;
        const totalSpanKm = Math.max(
          0.1,
          (hasExit ? win.exitSwitchEndKm : layout.exitStartKm) -
            (hasEntry ? win.entrySwitchStartKm : layout.entryEndKm)
        );
        const entryRootSkipFrac = hasEntry
          ? (0.28 * (win.entrySwitchEndKm - win.entrySwitchStartKm)) / totalSpanKm
          : 0;
        const exitRootSkipFrac = hasExit
          ? (0.28 * (win.exitSwitchEndKm - win.exitSwitchStartKm)) / totalSpanKm
          : 0;
        const tubeSegs = Math.max(96, Math.min(280, Math.round(totalSpanKm / 0.08)));

        appendCurveSleeperMatrices(
          sleeperCurve,
          TURNOUT_SLEEPER_SPACING,
          sleeperMatrices,
          (u) =>
            (entryRootSkipFrac > 0 && u < entryRootSkipFrac) ||
            (exitRootSkipFrac > 0 && u > 1 - exitRootSkipFrac)
        );

        turnoutBallastParts.push(
          new THREE.TubeGeometry(
            bedCurve,
            tubeSegs,
            trackBudgets.turnoutBallastRadius,
            trackBudgets.turnoutBallastRadialSegs,
            false
          )
        );
        turnoutRailParts.push(
          new THREE.TubeGeometry(railLCurve, tubeSegs, 0.022, 5, false),
          new THREE.TubeGeometry(railRCurve, tubeSegs, 0.022, 5, false)
        );

        const oheBranchCurve = buildTierBranchCurve(
          baseCurve,
          layout,
          slot,
          corridor.totalDistanceKm,
          0,
          OHE_WIRE_HEIGHT
        );
        oheWireExtraParts.push(
          new THREE.TubeGeometry(oheBranchCurve, Math.max(72, tubeSegs), OHE_WIRE_RADIUS, 5, false)
        );
      }

      const appendCrossover = (
        startKm: number,
        endKm: number,
        fromOffset: number,
        toOffset: number
      ) => {
        const xRails = buildCrossoverRailCurves(
          baseCurve,
          corridor.totalDistanceKm,
          startKm,
          endKm,
          fromOffset,
          toOffset,
          0.12
        );
        const xSleepers = buildCrossoverRailCurves(
          baseCurve,
          corridor.totalDistanceKm,
          startKm,
          endKm,
          fromOffset,
          toOffset,
          0.095
        );
        appendCurveSleeperMatrices(
          xSleepers.center,
          TURNOUT_SLEEPER_SPACING,
          sleeperMatrices,
          (u) => u < 0.2 || u > 0.8
        );
        if (trackBudgets.includeCrossoverBallast) {
          const xBed = buildCrossoverRailCurves(
            baseCurve,
            corridor.totalDistanceKm,
            startKm,
            endKm,
            fromOffset,
            toOffset,
            TRACK_SURFACE_SPEC.ballastCenterY
          );
          turnoutBallastParts.push(new THREE.TubeGeometry(xBed.center, 56, 0.11, 6, false));
        }
        turnoutRailParts.push(
          new THREE.TubeGeometry(xRails.left, 56, 0.021, 5, false),
          new THREE.TubeGeometry(xRails.right, 56, 0.021, 5, false)
        );
        const xOhe = buildCrossoverRailCurves(
          baseCurve,
          corridor.totalDistanceKm,
          startKm,
          endKm,
          fromOffset,
          toOffset,
          OHE_WIRE_HEIGHT
        );
        oheWireExtraParts.push(
          new THREE.TubeGeometry(xOhe.center, 56, OHE_WIRE_RADIUS, 5, false)
        );
      };

      const crossoverSegments = computeMultiPlatformCrossoverSegments(layout);
      for (const seg of crossoverSegments) {
        appendCrossover(seg.startKm, seg.endKm, seg.fromOffset, seg.toOffset);
      }
    }

    const isStartTerminus =
      layout.entryStartKm === layout.entryEndKm &&
      (layout.terminusEnd === 'START' || layout.stationKm <= 0.5);
    const isEndTerminus =
      layout.exitStartKm === layout.exitEndKm &&
      (layout.terminusEnd === 'END' || layout.stationKm >= corridor.totalDistanceKm - 0.5);

    if (layout.isJunction && !isStartTerminus && !isEndTerminus) {
      const stationIdx = stationLayouts.indexOf(layout);
      const branchSide: -1 | 1 = stationIdx % 2 === 0 ? 1 : -1;
      const spur = buildJunctionSpurData(
        baseCurve,
        layout,
        corridor.totalDistanceKm,
        branchSide
      );

      appendCurveSleeperMatrices(
        spur.sleeperCurve,
        TURNOUT_SLEEPER_SPACING,
        sleeperMatrices,
        (u) => u < 0.16 || u > 0.94
      );

      junctionSpurBallastParts.push(spur.ballastGeo);
      junctionSpurRailParts.push(
        new THREE.TubeGeometry(spur.railLCurve, 28, 0.021, 5, false),
        new THREE.TubeGeometry(spur.railRCurve, 28, 0.021, 5, false)
      );
      oheWireExtraParts.push(
        new THREE.TubeGeometry(spur.oheWireCurve, 36, OHE_WIRE_RADIUS, 5, false)
      );
      spurPortals.push(...spur.oheCantileverPortals);
      bumperMatrices.push(spur.bufferStopMatrix);
    }

    if (isStartTerminus || isEndTerminus) {
      const termKm = isStartTerminus ? layout.entryEndKm : layout.exitStartKm;
      const termSample = sampleRouteAtKm(baseCurve, termKm, corridor.totalDistanceKm, 'DOWN', 0);
      const termOrigin = new THREE.Vector3(
        termSample.position.x,
        termSample.position.y,
        termSample.position.z
      );
      const termTan = new THREE.Vector3(termSample.tangent.x, 0, termSample.tangent.z).normalize();
      const termLat = new THREE.Vector3(termSample.lateral.x, 0, termSample.lateral.z).normalize();
      const faceDir = isStartTerminus ? termTan : termTan.clone().negate();

      for (const slot of layout.platformTracks) {
        const railPos = termOrigin.clone().addScaledVector(termLat, slot.trackOffset);
        bumperMatrices.push(buildBufferStopMatrix(railPos, faceDir));
      }
    }

    const deckParts: THREE.BufferGeometry[] = [];
    const platLenKm = Math.max(0.2, layout.exitStartKm - layout.entryEndKm);
    const startRampRatio = isStartTerminus ? 0 : 0.11;
    const endRampRatio = isEndTerminus ? 0 : 0.11;
    const flatStartKm =
      layout.entryEndKm + (startRampRatio > 0 ? platLenKm * startRampRatio : 0.18);
    const flatEndKm =
      layout.exitStartKm - (endRampRatio > 0 ? platLenKm * endRampRatio : 0.18);
    const canopyStartKm =
      layout.entryEndKm + platLenKm * (startRampRatio > 0 ? 0.13 : 0.08);
    const canopyEndKm =
      layout.exitStartKm - platLenKm * (endRampRatio > 0 ? 0.13 : 0.08);

    const sortedStationSpecs = layout.deckOffsets
      .flatMap((offset) => computeDeckBenchSpecs(layout, offset))
      .sort((a, b) => a.lateralOffset - b.lateralOffset);

    for (const xOffset of layout.deckOffsets) {
      deckParts.push(
        buildCurvedRibbonGeometry(
          baseCurve,
          layout.entryEndKm,
          layout.exitStartKm,
          corridor.totalDistanceKm,
          xOffset,
          PLATFORM_DECK_WIDTH,
          0.06,
          0.17,
          24,
          startRampRatio,
          endRampRatio
        )
      );

      const edgeShift = PLATFORM_DECK_WIDTH * 0.5 - 0.014;
      stationTactileParts.push(
        buildCurvedRibbonGeometry(
          baseCurve,
          flatStartKm,
          flatEndKm,
          corridor.totalDistanceKm,
          xOffset + (xOffset < 0 ? edgeShift : -edgeShift),
          0.024,
          0.17,
          0.184,
          24
        )
      );
      if (layout.isMultiPlatform) {
        stationTactileParts.push(
          buildCurvedRibbonGeometry(
            baseCurve,
            flatStartKm,
            flatEndKm,
            corridor.totalDistanceKm,
            xOffset + (xOffset < 0 ? -edgeShift : edgeShift),
            0.024,
            0.17,
            0.184,
            24
          )
        );
      }

      if (canopyEndKm > canopyStartKm) {
        stationCanopyParts.push(
          buildCurvedRibbonGeometry(
            baseCurve,
            canopyStartKm,
            canopyEndKm,
            corridor.totalDistanceKm,
            xOffset,
            PLATFORM_CANOPY_WIDTH,
            0.465,
            0.49,
            24
          )
        );
        stationWarmLightParts.push(
          buildCurvedRibbonGeometry(
            baseCurve,
            canopyStartKm,
            canopyEndKm,
            corridor.totalDistanceKm,
            xOffset,
            0.06,
            0.45,
            0.465,
            14
          )
        );

        const benchDummy = new THREE.Object3D();
        const deckBenchSpecs = computeDeckBenchSpecs(layout, xOffset);
        const stationIdx = stationLayouts.indexOf(layout);
        const benchFracList = [0.12, 0.28, 0.72, 0.88];
        benchFracList.forEach((bf, rowIdx) => {
          const bKm = canopyStartKm + (canopyEndKm - canopyStartKm) * bf;
          const bSample = sampleRouteAtKm(baseCurve, bKm, corridor.totalDistanceKm, 'DOWN', 0);
          deckBenchSpecs.forEach((spec) => {
            benchDummy.position.set(
              bSample.position.x + bSample.lateral.x * spec.lateralOffset,
              bSample.position.y + 0.17,
              bSample.position.z + bSample.lateral.z * spec.lateralOffset
            );
            benchDummy.rotation.set(
              0,
              computeBenchYawForFacing(bSample.tangent, spec.faceSign),
              0
            );
            benchDummy.updateMatrix();
            seatBenchMatrices.push(benchDummy.matrix.clone());

            const faceIdx = sortedStationSpecs.findIndex(
              (s) => Math.abs(s.lateralOffset - spec.lateralOffset) < 1e-6 && s.faceSign === spec.faceSign
            );
            const paletteHex = pickBenchColorForSlot(stationIdx, Math.max(0, faceIdx), rowIdx);
            seatBenchColors.push(new THREE.Color(paletteHex));
          });
        });
      }
    }

    if (layout.deckOffsets.length > 0) {
      const minDeck = layout.deckOffsets[0]!;
      const maxDeck = layout.deckOffsets[layout.deckOffsets.length - 1]!;
      const outerDecks = minDeck === maxDeck ? [minDeck] : [minDeck, maxDeck];

      const apronFrac = 0.055;
      const startSurfaceY =
        startRampRatio > 0 ? 0.08 + (0.17 - 0.08) * (apronFrac / startRampRatio) : 0.17;
      const endSurfaceY =
        endRampRatio > 0 ? 0.08 + (0.17 - 0.08) * (apronFrac / endRampRatio) : 0.17;
      const endSpecs = [
        { km: layout.entryEndKm + platLenKm * apronFrac, surfaceY: startSurfaceY },
        { km: layout.exitStartKm - platLenKm * apronFrac, surfaceY: endSurfaceY },
      ];

      const boardDummy = new THREE.Object3D();
      const postDummy = new THREE.Object3D();

      for (const deckOffset of outerDecks) {
        const outwardSide = deckOffset < 0 ? -1 : 1;
        const boardCenterOffset = deckOffset + outwardSide * 0.02;

        for (const { km: endKm, surfaceY: apronSurfaceY } of endSpecs) {
          const nSample = sampleRouteAtKm(baseCurve, endKm, corridor.totalDistanceKm, 'DOWN', 0);
          const yaw = Math.atan2(nSample.tangent.x, nSample.tangent.z);
          const bx = nSample.position.x + nSample.lateral.x * boardCenterOffset;
          const by = nSample.position.y + apronSurfaceY;
          const bz = nSample.position.z + nSample.lateral.z * boardCenterOffset;

          boardDummy.position.set(bx, by + 0.21, bz);
          boardDummy.rotation.set(0, yaw, 0);
          boardDummy.updateMatrix();
          boardBackingMatrices.push(boardDummy.matrix.clone());

          boardFaces.push({
            stationCode: layout.stationCode,
            position: [bx, by + 0.21, bz],
            yaw,
          });

          for (const pSign of [-1, 1]) {
            const pOffset = boardCenterOffset + pSign * 0.058;
            postDummy.position.set(
              nSample.position.x + nSample.lateral.x * pOffset,
              by + 0.1,
              nSample.position.z + nSample.lateral.z * pOffset
            );
            postDummy.rotation.set(0, yaw, 0);
            postDummy.updateMatrix();
            boardPostMatrices.push(postDummy.matrix.clone());
          }
        }
      }
    }

    stationDeckByCode[layout.stationCode] = mergeAndDispose(deckParts);
  }

  // Place double-track concrete sleepers along reversing-throat connector curves
  const connDummy = new THREE.Object3D();
  const connPos = new THREE.Vector3();
  const connTan = new THREE.Vector3();
  const connLat = new THREE.Vector3();
  for (const connector of mainline.reversingConnectors) {
    const len = connector.curve.getLength();
    if (len < 1.5) continue;
    const count = Math.max(2, Math.floor((len - 1.2) / 0.36));
    for (let i = 0; i <= count; i++) {
      const dist = 0.6 + (i / count) * Math.max(0.1, len - 1.2);
      const u = Math.min(0.995, Math.max(0.005, dist / len));
      connector.curve.getPointAt(u, connPos);
      connector.curve.getTangentAt(u, connTan).normalize();
      connLat.crossVectors(connTan, WORLD_UP);
      if (connLat.lengthSq() < 1e-6) connLat.set(0, 0, 1);
      else connLat.normalize();
      const yaw = Math.atan2(connTan.x, connTan.z);
      for (const sign of [-1, 1]) {
        connDummy.position.copy(connPos).addScaledVector(connLat, sign * DEFAULT_TRACK_HALF_SPACING);
        connDummy.position.y += TRACK_SURFACE_SPEC.sleeperCenterY;
        connDummy.rotation.set(0, yaw, 0);
        connDummy.updateMatrix();
        sleeperMatrices.push(connDummy.matrix.clone());
      }
    }
  }

  // Deduplicate turnout/crossover sleepers against mainline grid + converging frog branches
  const sleeperCellSize = 0.22;
  const sleeperMinDistSq = 0.16 * 0.16;
  const sleeperGrid = new Map<string, Array<[number, number, number]>>();
  for (const [key, bucket] of mainlineSleeperGrid.entries()) {
    sleeperGrid.set(key, [...bucket]);
  }
  const sleeperGridAdd = (x: number, y: number, z: number) => {
    const key = `${Math.floor(x / sleeperCellSize)},${Math.floor(z / sleeperCellSize)}`;
    let bucket = sleeperGrid.get(key);
    if (!bucket) {
      bucket = [];
      sleeperGrid.set(key, bucket);
    }
    bucket.push([x, y, z]);
  };
  const sleeperGridHasClose = (x: number, y: number, z: number): boolean => {
    const cx = Math.floor(x / sleeperCellSize);
    const cz = Math.floor(z / sleeperCellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = sleeperGrid.get(`${cx + dx},${cz + dz}`);
        if (!bucket) continue;
        for (const [bx, by, bz] of bucket) {
          const ddx = x - bx;
          const ddy = y - by;
          const ddz = z - bz;
          if (ddx * ddx + ddy * ddy + ddz * ddz < sleeperMinDistSq) {
            return true;
          }
        }
      }
    }
    return false;
  };
  const dedupedTurnoutSleepers: THREE.Matrix4[] = [];
  for (const m of sleeperMatrices) {
    const e = m.elements;
    const x = e[12]!;
    const y = e[13]!;
    const z = e[14]!;
    if (!sleeperGridHasClose(x, y, z)) {
      sleeperGridAdd(x, y, z);
      dedupedTurnoutSleepers.push(m);
    }
  }

  return {
    turnoutSleeperMatrices: dedupedTurnoutSleepers,
    bufferStopMatrices: bumperMatrices,
    benchMatrices: seatBenchMatrices,
    benchColors: seatBenchColors,
    spurOhePortals: spurPortals,
    nameboardData: {
      postMatrices: boardPostMatrices,
      backingMatrices: boardBackingMatrices,
      faces: boardFaces,
    },
    windowGeometries: {
      oheWireExtra: mergeAndDispose(oheWireExtraParts, 'oheWireExtra'),
      turnoutBallast: mergeAndDispose(turnoutBallastParts, 'turnoutBallast'),
      turnoutRails: mergeAndDispose(turnoutRailParts, 'turnoutRails'),
      junctionSpurBallast: mergeAndDispose(junctionSpurBallastParts, 'junctionSpurBallast'),
      junctionSpurRails: mergeAndDispose(junctionSpurRailParts, 'junctionSpurRails'),
      stationTactile: mergeAndDispose(stationTactileParts, 'stationTactile'),
      stationCanopies: mergeAndDispose(stationCanopyParts, 'stationCanopies'),
      stationWarmLights: mergeAndDispose(stationWarmLightParts, 'stationWarmLights'),
      stationDeckByCode,
    },
  };
}

export function buildCorridorTrackSceneData(
  corridor: Corridor,
  stations: readonly Station[],
  activeStationCodes?: ReadonlySet<string>
) {
  const mainline = buildCorridorMainlineData(corridor, stations);
  const windowData = buildCorridorStationWindowData(mainline, corridor, activeStationCodes);

  return {
    uniqueStations: mainline.uniqueStations,
    baseCurve: mainline.baseCurve,
    trackBudgets: mainline.trackBudgets,
    stationLayouts: mainline.stationLayouts,
    reversingConnectors: mainline.reversingConnectors,
    deadEndGapsKm: mainline.deadEndGapsKm,
    openSpansKm: mainline.openSpansKm,
    turnoutSleeperMatrices: windowData.turnoutSleeperMatrices,
    bufferStopMatrices: windowData.bufferStopMatrices,
    benchMatrices: windowData.benchMatrices,
    benchColors: windowData.benchColors,
    spurOhePortals: windowData.spurOhePortals,
    nameboardData: windowData.nameboardData,
    trackGeometries: {
      ...mainline.mainlineGeometries,
      ...windowData.windowGeometries,
    },
  };
}

export function CorridorTrack({
  corridor,
  stations,
  trains = [],
  telemetryByTrain = {},
  cameraMode = 'OVERVIEW',
  selectedStationCode,
  corridorHighlighted = false,
  highlightedStopCodes = [],
  compactStationLabels = false,
  showStationLabels = true,
  onSelectStation,
}: CorridorTrackProps) {
  const sleepersRef = useRef<THREE.InstancedMesh>(null);
  const turnoutSleepersRef = useRef<THREE.InstancedMesh>(null);
  const gantryMastsRef = useRef<THREE.InstancedMesh>(null);
  const gantryBeamsRef = useRef<THREE.InstancedMesh>(null);
  const bufferFramesRef = useRef<THREE.InstancedMesh>(null);
  const bufferBeamsRef = useRef<THREE.InstancedMesh>(null);
  const bufferDiscsRef = useRef<THREE.InstancedMesh>(null);
  const bufferStripesRef = useRef<THREE.InstancedMesh>(null);
  const benchFramesRef = useRef<THREE.InstancedMesh>(null);
  const benchSeatsRef = useRef<THREE.InstancedMesh>(null);
  const nameboardPostsRef = useRef<THREE.InstancedMesh>(null);
  const nameboardBackingsRef = useRef<THREE.InstancedMesh>(null);
  const signalPostsRef = useRef<THREE.InstancedMesh>(null);
  const signalHoodsRef = useRef<THREE.InstancedMesh>(null);
  const signalLensesRef = useRef<THREE.InstancedMesh>(null);
  const statePinsRef = useRef<THREE.InstancedMesh>(null);

  const trainsRef = useRef(trains);
  trainsRef.current = trains;
  const telemetryRef = useRef(telemetryByTrain);
  telemetryRef.current = telemetryByTrain;
  const cameraModeRef = useRef(cameraMode);
  cameraModeRef.current = cameraMode;
  const showStationLabelsRef = useRef(showStationLabels);
  showStationLabelsRef.current = showStationLabels;
  const corridorHighlightedRef = useRef(corridorHighlighted);
  corridorHighlightedRef.current = corridorHighlighted;
  const guideLeftRef = useRef<THREE.Mesh>(null);
  const guideRightRef = useRef<THREE.Mesh>(null);
  const highlightHaloRef = useRef<THREE.Mesh>(null);
  const highlightCoreRef = useRef<THREE.Mesh>(null);
  const highlightFadeRef = useRef<number>(0);
  const guideFadeRef = useRef<number>(0);
  const lastStateTierSwitchTimeRef = useRef(-Infinity);

  const highlightedStopSet = useMemo(() => new Set(highlightedStopCodes), [highlightedStopCodes]);
  const macroStopLabelSet = useMemo(
    () => new Set(selectMacroStopCodesForLabels(stations, highlightedStopCodes, 5)),
    [highlightedStopCodes, stations]
  );

  const stateLabelTierRef = useRef<StateLabelVisibilityTier>('HIDDEN');
  const [stateLabelTier, setStateLabelTier] = useState<StateLabelVisibilityTier>('HIDDEN');
  const isMacroZoomRef = useRef(false);
  const [isMacroZoom, setIsMacroZoom] = useState(false);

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

  const projectedStates = useMemo(
    () =>
      getProjectedIndiaStates().map((s) => ({
        ...s,
        worldY: Math.max(0.18, computeDeccanTerrainY(s.worldX, s.worldZ) + 0.16),
      })),
    []
  );
  telemetryRef.current = telemetryByTrain;

  const mainlineScene = useMemo(
    () => buildCorridorMainlineData(corridor, stations),
    [corridor, stations]
  );
  const {
    uniqueStations,
    baseCurve,
    trackBudgets,
    stationLayouts,
    reversingConnectors,
    deadEndGapsKm,
    sleeperBlockedSpansKm,
    mainlineGeometries,
  } = mainlineScene;

  const isLongCorridorLod = uniqueStations.length >= LONG_CORRIDOR_LOD_STATION_THRESHOLD;
  const resolveAnchorStation = (code: string | null | undefined) => {
    if (!isLongCorridorLod || uniqueStations.length === 0) {
      return { idx: -1, code: null as string | null };
    }
    const clean = code?.trim().toUpperCase();
    const foundIdx = clean
      ? uniqueStations.findIndex((s) => s.code.trim().toUpperCase() === clean)
      : -1;
    const idx = foundIdx >= 0 ? foundIdx : 0;
    return { idx, code: uniqueStations[idx]?.code ?? null };
  };
  const [camAnchorCode, setCamAnchorCode] = useState<string | null>(
    () => resolveAnchorStation(selectedStationCode).code
  );
  const camAnchorIdxRef = useRef<number>(resolveAnchorStation(selectedStationCode).idx);
  const lastCamAnchorCheckRef = useRef<number>(-Infinity);

  useEffect(() => {
    const seeded = resolveAnchorStation(selectedStationCode);
    camAnchorIdxRef.current = seeded.idx;
    setCamAnchorCode((prev) => (prev === seeded.code ? prev : seeded.code));
  }, [corridor.id, isLongCorridorLod, selectedStationCode, uniqueStations]);

  const activeLodCodes = useMemo(() => {
    if (!isLongCorridorLod) return null;
    return selectActiveLodStationCodes(uniqueStations, selectedStationCode, camAnchorCode);
  }, [camAnchorCode, isLongCorridorLod, selectedStationCode, uniqueStations]);

  const windowScene = useMemo(
    () => buildCorridorStationWindowData(mainlineScene, corridor, activeLodCodes ?? undefined),
    [activeLodCodes, corridor, mainlineScene]
  );
  const {
    turnoutSleeperMatrices,
    bufferStopMatrices,
    benchMatrices,
    benchColors,
    spurOhePortals,
    nameboardData,
    windowGeometries,
  } = windowScene;

  const trackGeometries = useMemo(
    () => ({
      ...mainlineGeometries,
      ...windowGeometries,
    }),
    [mainlineGeometries, windowGeometries]
  );

  // Dispose replaced mainline & station-window GPU geometries cleanly without leaks
  useEffect(() => {
    return () => {
      Object.values(mainlineGeometries).forEach((g) => g.dispose());
    };
  }, [mainlineGeometries]);

  useEffect(() => {
    return () => {
      windowGeometries.oheWireExtra.dispose();
      windowGeometries.turnoutBallast.dispose();
      windowGeometries.turnoutRails.dispose();
      windowGeometries.junctionSpurBallast.dispose();
      windowGeometries.junctionSpurRails.dispose();
      windowGeometries.stationTactile.dispose();
      windowGeometries.stationCanopies.dispose();
      windowGeometries.stationWarmLights.dispose();
      Object.values(windowGeometries.stationDeckByCode).forEach((g) => g.dispose());
    };
  }, [windowGeometries]);

  // Cached per-station CanvasTexture + Material for Indian Railways yellow nameboards
  const stationNameboardAssets = useMemo(() => {
    const assets: Record<
      string,
      { texture: THREE.CanvasTexture; material: THREE.MeshStandardMaterial }
    > = {};
    for (const station of uniqueStations) {
      if (activeLodCodes && !activeLodCodes.has(station.code)) continue;
      const texture = createStationNameboardTexture(station.name, station.code);
      const material = new THREE.MeshStandardMaterial({
        map: texture,
        roughness: 0.45,
        metalness: 0.05,
      });
      assets[station.code] = { texture, material };
    }
    return assets;
  }, [activeLodCodes, uniqueStations]);

  const sharedAssets = useMemo(() => {
    return {
      embankmentMat: new THREE.MeshStandardMaterial({
        color: '#475569',
        roughness: 0.92,
        metalness: 0.08,
        side: THREE.DoubleSide,
      }),
      ballastBedMat: new THREE.MeshStandardMaterial({
        color: TRACK_SURFACE_SPEC.ballastColor,
        roughness: 0.88,
        metalness: 0.05,
      }),
      guideGlowMat: new THREE.MeshStandardMaterial({
        color: '#0ea5e9',
        emissive: '#0284c7',
        emissiveIntensity: 0,
        transparent: true,
        opacity: 0,
      }),
      railMat: new THREE.MeshStandardMaterial({
        color: '#e2e8f0',
        roughness: TRACK_SURFACE_SPEC.railRoughness,
        metalness: TRACK_SURFACE_SPEC.railMetalness,
      }),
      oheWireMat: new THREE.MeshStandardMaterial({
        color: '#cbd5e1',
        emissive: '#38bdf8',
        emissiveIntensity: 0.14,
        metalness: 0.85,
        roughness: 0.28,
      }),
      sleeperGeo: new THREE.BoxGeometry(0.26, 0.042, 0.075),
      sleeperMat: new THREE.MeshStandardMaterial({
        color: TRACK_SURFACE_SPEC.sleeperColor,
        roughness: 0.82,
        metalness: 0.06,
      }),
      mastGeo: new THREE.BoxGeometry(0.05, 0.59, 0.05),
      beamGeo: new THREE.BoxGeometry(1, 0.045, 0.045),
      gantryMat: new THREE.MeshStandardMaterial({
        color: '#cbd5e1',
        metalness: 0.75,
        roughness: 0.3,
      }),
      platformMat: new THREE.MeshStandardMaterial({
        color: '#64748b',
        roughness: 0.75,
        metalness: 0.1,
        side: THREE.DoubleSide,
      }),
      platformActiveMat: new THREE.MeshStandardMaterial({
        color: '#0e4a6b',
        emissive: '#0284c7',
        emissiveIntensity: 0.4,
        roughness: 0.55,
        side: THREE.DoubleSide,
      }),
      tactileStripMat: new THREE.MeshStandardMaterial({
        color: '#fbbf24',
        emissive: '#d97706',
        emissiveIntensity: 0.35,
        roughness: 0.5,
        side: THREE.DoubleSide,
      }),
      canopyMat: new THREE.MeshStandardMaterial({
        color: '#1e3a5f',
        emissive: '#0369a1',
        emissiveIntensity: 0.25,
        roughness: 0.4,
        side: THREE.DoubleSide,
      }),
      warmLightMat: new THREE.MeshStandardMaterial({
        color: '#fde68a',
        emissive: '#f59e0b',
        emissiveIntensity: 1.15,
        side: THREE.DoubleSide,
      }),
      canopyPillarGeo: new THREE.CylinderGeometry(0.011, 0.011, 0.305, 6),
      fobDeckGeo: new THREE.BoxGeometry(1, 0.06, 0.22),
      fobRailGeo: new THREE.BoxGeometry(1, 0.07, 0.02),
      fobStairGeo: new THREE.BoxGeometry(0.11, 0.045, FOB_STAIR_SPEC.length),
      fobMat: new THREE.MeshStandardMaterial({
        color: '#cbd5e1',
        metalness: 0.65,
        roughness: 0.35,
      }),
      junctionRingGeo: new THREE.TorusGeometry(1.15, 0.055, 10, 36),
      junctionRingMat: new THREE.MeshStandardMaterial({
        color: '#f59e0b',
        emissive: '#f59e0b',
        emissiveIntensity: 0.85,
        roughness: 0.25,
      }),
      stationPinGeo: new THREE.CylinderGeometry(0.045, 0.045, 1, 10),
      stationPinMat: new THREE.MeshStandardMaterial({
        color: '#38bdf8',
        emissive: '#38bdf8',
        emissiveIntensity: 0.7,
      }),
      stationJunctionPinMat: new THREE.MeshStandardMaterial({
        color: '#f59e0b',
        emissive: '#f59e0b',
        emissiveIntensity: 0.85,
      }),
      stationHighlightPinMat: new THREE.MeshBasicMaterial({
        color: '#fde047',
        fog: false,
        toneMapped: false,
      }),
      ...createHighlightRibbonMaterials(),
      stationOrbGeo: new THREE.SphereGeometry(0.1, 12, 12),
      bufferFrameGeo: (() => {
        const legL = new THREE.BoxGeometry(0.024, 0.16, 0.03);
        legL.translate(-RAIL_HALF_GAUGE, 0.08, 0);
        const legR = new THREE.BoxGeometry(0.024, 0.16, 0.03);
        legR.translate(RAIL_HALF_GAUGE, 0.08, 0);
        const braceL = new THREE.BoxGeometry(0.02, 0.19, 0.024);
        braceL.rotateX(0.58);
        braceL.translate(-RAIL_HALF_GAUGE, 0.075, -0.055);
        const braceR = new THREE.BoxGeometry(0.02, 0.19, 0.024);
        braceR.rotateX(0.58);
        braceR.translate(RAIL_HALF_GAUGE, 0.075, -0.055);
        return mergeAndDispose([legL, legR, braceL, braceR]);
      })(),
      bufferBeamsGeo: (() => {
        const beamLow = new THREE.BoxGeometry(0.2, 0.032, 0.036);
        beamLow.translate(0, 0.065, 0.018);
        const beamHigh = new THREE.BoxGeometry(0.2, 0.032, 0.036);
        beamHigh.translate(0, 0.13, 0.018);
        const post = new THREE.BoxGeometry(0.018, 0.09, 0.018);
        post.translate(0, 0.185, 0.012);
        return mergeAndDispose([beamLow, beamHigh, post]);
      })(),
      bufferSignDiscGeo: (() => {
        const disc = new THREE.CylinderGeometry(0.068, 0.068, 0.016, 20);
        disc.rotateX(Math.PI / 2);
        disc.translate(0, 0.245, 0.018);
        return disc;
      })(),
      bufferSignStripeGeo: (() => {
        const stripe = new THREE.BoxGeometry(0.115, 0.022, 0.02);
        stripe.rotateZ(Math.PI / 4);
        stripe.translate(0, 0.245, 0.018);
        return stripe;
      })(),
      bufferSteelMat: new THREE.MeshStandardMaterial({
        color: '#1e293b',
        metalness: 0.78,
        roughness: 0.34,
      }),
      bufferBeamMat: new THREE.MeshStandardMaterial({
        color: '#334155',
        metalness: 0.65,
        roughness: 0.4,
      }),
      bufferSignRedMat: new THREE.MeshStandardMaterial({
        color: '#dc2626',
        emissive: '#991b1b',
        emissiveIntensity: 0.45,
        roughness: 0.35,
      }),
      bufferSignWhiteMat: new THREE.MeshStandardMaterial({
        color: '#f8fafc',
        emissive: '#e2e8f0',
        emissiveIntensity: 0.25,
        roughness: 0.3,
      }),
      ...createPlatformBenchGeometries(),
      benchSeatMat: new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: 0.34,
        metalness: 0.22,
      }),
      nameboardPostGeo: new THREE.CylinderGeometry(0.009, 0.009, 0.22, 6),
      nameboardBackingGeo: new THREE.BoxGeometry(0.22, 0.095, 0.014),
      nameboardYellowMat: new THREE.MeshStandardMaterial({
        color: '#facc15',
        roughness: 0.45,
        metalness: 0.05,
      }),
      nameboardFaceFrontGeo: (() => {
        const g = new THREE.PlaneGeometry(0.205, 0.084);
        g.translate(0, 0, 0.0085);
        return g;
      })(),
      nameboardFaceBackGeo: (() => {
        const g = new THREE.PlaneGeometry(0.205, 0.084);
        g.rotateY(Math.PI);
        g.translate(0, 0, -0.0085);
        return g;
      })(),
      ...createBlockSignalGeometries(),
      signalPostMat: new THREE.MeshStandardMaterial({
        color: '#94a3b8',
        metalness: 0.72,
        roughness: 0.34,
      }),
      signalHoodMat: new THREE.MeshStandardMaterial({
        color: '#0f172a',
        metalness: 0.35,
        roughness: 0.55,
      }),
      signalLensMat: new THREE.MeshBasicMaterial({
        color: '#ffffff',
        toneMapped: false,
      }),
      statePinGeo: finalizeGeometry(
        new THREE.CylinderGeometry(3.2, 3.2, 0.24, 12),
        'statePinGeo'
      ),
      statePinMat: new THREE.MeshBasicMaterial({
        color: '#38bdf8',
        transparent: true,
        opacity: 0.78,
      }),
    };
  }, []);

  // Dispose all procedural track, turnout, and curved station geometries on corridor switch or unmount
  useEffect(() => {
    return () => {
      trackGeometries.embankment.dispose();
      trackGeometries.downBed.dispose();
      trackGeometries.upBed.dispose();
      trackGeometries.guideLeft.dispose();
      trackGeometries.guideRight.dispose();
      trackGeometries.highlightHalo.dispose();
      trackGeometries.highlightCore.dispose();
      trackGeometries.downRailL.dispose();
      trackGeometries.downRailR.dispose();
      trackGeometries.upRailL.dispose();
      trackGeometries.upRailR.dispose();
      trackGeometries.oheWireDown.dispose();
      trackGeometries.oheWireUp.dispose();
      trackGeometries.oheWireExtra.dispose();
      trackGeometries.turnoutBallast.dispose();
      trackGeometries.turnoutRails.dispose();
      trackGeometries.junctionSpurBallast.dispose();
      trackGeometries.junctionSpurRails.dispose();
      trackGeometries.stationTactile.dispose();
      trackGeometries.stationCanopies.dispose();
      trackGeometries.stationWarmLights.dispose();
      Object.values(trackGeometries.stationDeckByCode).forEach((geo) => geo.dispose());
    };
  }, [trackGeometries]);

  // Dispose shared geometries & materials on unmount
  useEffect(() => {
    return () => {
      sharedAssets.embankmentMat.dispose();
      sharedAssets.ballastBedMat.dispose();
      sharedAssets.guideGlowMat.dispose();
      sharedAssets.railMat.dispose();
      sharedAssets.oheWireMat.dispose();
      sharedAssets.sleeperGeo.dispose();
      sharedAssets.sleeperMat.dispose();
      sharedAssets.mastGeo.dispose();
      sharedAssets.beamGeo.dispose();
      sharedAssets.gantryMat.dispose();
      sharedAssets.platformMat.dispose();
      sharedAssets.platformActiveMat.dispose();
      sharedAssets.tactileStripMat.dispose();
      sharedAssets.canopyMat.dispose();
      sharedAssets.warmLightMat.dispose();
      sharedAssets.canopyPillarGeo.dispose();
      sharedAssets.fobDeckGeo.dispose();
      sharedAssets.fobRailGeo.dispose();
      sharedAssets.fobStairGeo.dispose();
      sharedAssets.fobMat.dispose();
      sharedAssets.junctionRingGeo.dispose();
      sharedAssets.junctionRingMat.dispose();
      sharedAssets.stationPinGeo.dispose();
      sharedAssets.stationPinMat.dispose();
      sharedAssets.stationJunctionPinMat.dispose();
      sharedAssets.stationHighlightPinMat.dispose();
      sharedAssets.highlightHaloMat.dispose();
      sharedAssets.highlightCoreMat.dispose();
      sharedAssets.stationOrbGeo.dispose();
      sharedAssets.bufferFrameGeo.dispose();
      sharedAssets.bufferBeamsGeo.dispose();
      sharedAssets.bufferSignDiscGeo.dispose();
      sharedAssets.bufferSignStripeGeo.dispose();
      sharedAssets.bufferSteelMat.dispose();
      sharedAssets.bufferBeamMat.dispose();
      sharedAssets.bufferSignRedMat.dispose();
      sharedAssets.bufferSignWhiteMat.dispose();
      sharedAssets.benchFrameGeo.dispose();
      sharedAssets.benchSeatGeo.dispose();
      sharedAssets.benchSeatMat.dispose();
      sharedAssets.nameboardPostGeo.dispose();
      sharedAssets.nameboardBackingGeo.dispose();
      sharedAssets.nameboardYellowMat.dispose();
      sharedAssets.nameboardFaceFrontGeo.dispose();
      sharedAssets.nameboardFaceBackGeo.dispose();
      sharedAssets.signalPostGeo.dispose();
      sharedAssets.signalHoodGeo.dispose();
      sharedAssets.signalLensGeo.dispose();
      sharedAssets.signalPostMat.dispose();
      sharedAssets.signalHoodMat.dispose();
      sharedAssets.signalLensMat.dispose();
      sharedAssets.statePinGeo.dispose();
      sharedAssets.statePinMat.dispose();
    };
  }, [sharedAssets]);

  // Sync corridor highlight/guide colors only; useFrame smoothly drives opacity, emissive intensity, and visibility
  useEffect(() => {
    if (corridorHighlighted) {
      sharedAssets.guideGlowMat.color.set('#38bdf8');
      sharedAssets.guideGlowMat.emissive.set('#22d3ee');
      sharedAssets.railMat.emissive.set('#38bdf8');
    } else {
      sharedAssets.guideGlowMat.color.set('#0ea5e9');
      sharedAssets.guideGlowMat.emissive.set('#0284c7');
      sharedAssets.railMat.emissive.set('#000000');
    }
  }, [corridorHighlighted, sharedAssets]);

  // Dispose cached station nameboard CanvasTextures & materials on stations change or unmount
  useEffect(() => {
    return () => {
      Object.values(stationNameboardAssets).forEach(({ texture, material }) => {
        texture.dispose();
        material.dispose();
      });
    };
  }, [stationNameboardAssets]);

  // Populate InstancedMesh sleepers for both DOWN and UP mainlines
  useLayoutEffect(() => {
    const mesh = sleepersRef.current;
    if (!mesh) return;

    if (!isLongCorridorLod) {
      mesh.count = trackBudgets.mainlineSleeperCount * 2;
      forEachMainlineSleeperMatrix(
        baseCurve,
        trackBudgets.mainlineSleeperCount,
        (idx, matrix) => {
          mesh.setMatrixAt(idx, matrix);
        },
        null,
        sleeperBlockedSpansKm,
        corridor.totalDistanceKm
      );
      mesh.instanceMatrix.needsUpdate = true;
      return;
    }

    const { minKm, maxKm } = computeMainlineSleeperActiveSpanKm(
      uniqueStations,
      activeLodCodes,
      corridor.totalDistanceKm,
      120
    );
    const safeTotalKm = Math.max(0.01, corridor.totalDistanceKm);
    const activeCount = forEachMainlineSleeperMatrix(
      baseCurve,
      trackBudgets.mainlineSleeperCount,
      (idx, matrix) => {
        mesh.setMatrixAt(idx, matrix);
      },
      {
        minU: THREE.MathUtils.clamp(minKm / safeTotalKm, 0, 1),
        maxU: THREE.MathUtils.clamp(maxKm / safeTotalKm, 0, 1),
      },
      sleeperBlockedSpansKm,
      corridor.totalDistanceKm
    );
    mesh.count = activeCount;
    mesh.instanceMatrix.needsUpdate = true;
    if (activeCount > 0) {
      mesh.computeBoundingSphere();
    }
  }, [
    activeLodCodes,
    baseCurve,
    corridor.totalDistanceKm,
    isLongCorridorLod,
    sleeperBlockedSpansKm,
    trackBudgets.mainlineSleeperCount,
    uniqueStations,
  ]);

  // Populate InstancedMesh sleepers along all turnout, crossover, and junction spur legs
  useLayoutEffect(() => {
    const mesh = turnoutSleepersRef.current;
    if (!mesh || turnoutSleeperMatrices.length === 0) return;

    for (let i = 0; i < turnoutSleeperMatrices.length; i++) {
      const mat = turnoutSleeperMatrices[i];
      if (mat) {
        mesh.setMatrixAt(i, mat);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (isLongCorridorLod) {
      mesh.computeBoundingSphere();
    }
  }, [isLongCorridorLod, turnoutSleeperMatrices]);

  // Populate InstancedMesh 3D railway buffer stops at junction spur ends and dead-end terminals
  useLayoutEffect(() => {
    const frames = bufferFramesRef.current;
    const beams = bufferBeamsRef.current;
    const discs = bufferDiscsRef.current;
    const stripes = bufferStripesRef.current;
    if (!frames || !beams || !discs || !stripes || bufferStopMatrices.length === 0) return;

    for (let i = 0; i < bufferStopMatrices.length; i++) {
      const mat = bufferStopMatrices[i];
      if (!mat) continue;
      frames.setMatrixAt(i, mat);
      beams.setMatrixAt(i, mat);
      discs.setMatrixAt(i, mat);
      stripes.setMatrixAt(i, mat);
    }

    frames.instanceMatrix.needsUpdate = true;
    beams.instanceMatrix.needsUpdate = true;
    discs.instanceMatrix.needsUpdate = true;
    stripes.instanceMatrix.needsUpdate = true;
    if (isLongCorridorLod) {
      frames.computeBoundingSphere();
      beams.computeBoundingSphere();
      discs.computeBoundingSphere();
      stripes.computeBoundingSphere();
    }
  }, [bufferStopMatrices, isLongCorridorLod]);

  // Populate InstancedMesh 3-seater platform benches & multi-color FRP/steel seats
  useLayoutEffect(() => {
    const frames = benchFramesRef.current;
    const seats = benchSeatsRef.current;
    if (!frames || !seats || benchMatrices.length === 0) return;

    for (let i = 0; i < benchMatrices.length; i++) {
      const mat = benchMatrices[i];
      if (!mat) continue;
      frames.setMatrixAt(i, mat);
      seats.setMatrixAt(i, mat);
      const col = benchColors[i];
      if (col) {
        seats.setColorAt(i, col);
      }
    }

    frames.instanceMatrix.needsUpdate = true;
    seats.instanceMatrix.needsUpdate = true;
    if (seats.instanceColor) {
      seats.instanceColor.needsUpdate = true;
    }
    if (isLongCorridorLod) {
      frames.computeBoundingSphere();
      seats.computeBoundingSphere();
    }
  }, [benchColors, benchMatrices, isLongCorridorLod]);

  // Populate InstancedMesh twin posts & yellow backing boards for station nameboards
  useLayoutEffect(() => {
    const posts = nameboardPostsRef.current;
    const backings = nameboardBackingsRef.current;
    if (!posts || !backings) return;

    for (let i = 0; i < nameboardData.postMatrices.length; i++) {
      const mat = nameboardData.postMatrices[i];
      if (mat) posts.setMatrixAt(i, mat);
    }
    for (let i = 0; i < nameboardData.backingMatrices.length; i++) {
      const mat = nameboardData.backingMatrices[i];
      if (mat) backings.setMatrixAt(i, mat);
    }

    posts.instanceMatrix.needsUpdate = true;
    backings.instanceMatrix.needsUpdate = true;
    if (isLongCorridorLod && nameboardData.backingMatrices.length > 0) {
      posts.computeBoundingSphere();
      backings.computeBoundingSphere();
    }
  }, [isLongCorridorLod, nameboardData]);

  // Compute OHE portal matrices: standard mainline portals + wide yard/throat portals + spur cantilevers
  const ohePortalMatrices = useMemo(
    () =>
      buildOhePortalMatrices(
        baseCurve,
        corridor,
        stationLayouts,
        trackBudgets.mainlineGantryCount,
        spurOhePortals,
        deadEndGapsKm,
        reversingConnectors
      ),
    [
      baseCurve,
      corridor,
      deadEndGapsKm,
      reversingConnectors,
      spurOhePortals,
      stationLayouts,
      trackBudgets.mainlineGantryCount,
    ]
  );

  // Populate InstancedMesh OHE catenary portals (mainlines + wide yard portals + spur cantilevers)
  useLayoutEffect(() => {
    const masts = gantryMastsRef.current;
    const beams = gantryBeamsRef.current;
    if (!masts || !beams) return;

    for (let i = 0; i < ohePortalMatrices.mastMatrices.length; i++) {
      const mat = ohePortalMatrices.mastMatrices[i];
      if (mat) masts.setMatrixAt(i, mat);
    }
    for (let i = 0; i < ohePortalMatrices.beamMatrices.length; i++) {
      const mat = ohePortalMatrices.beamMatrices[i];
      if (mat) beams.setMatrixAt(i, mat);
    }

    masts.instanceMatrix.needsUpdate = true;
    beams.instanceMatrix.needsUpdate = true;
  }, [ohePortalMatrices]);

  const corridorSignals = useMemo(
    () => buildCorridorSignals(uniqueStations, corridor.totalDistanceKm, undefined, deadEndGapsKm),
    [corridor.totalDistanceKm, deadEndGapsKm, uniqueStations]
  );

  // Precompute transform matrices & zero-allocation aspect evaluation scratch buffers
  const signalPlacementData = useMemo(() => {
    const allSignals = corridorSignals.all;
    const postMatrices: THREE.Matrix4[] = [];
    const lensMatrices: THREE.Matrix4[] = [];

    const dummy = new THREE.Object3D();
    const lensDummy = new THREE.Object3D();
    const pos = new THREE.Vector3();
    const tangent = new THREE.Vector3();
    const lateral = new THREE.Vector3();
    const lensWorldOffset = new THREE.Vector3();

    for (const sig of allSignals) {
      const u = kmToProgress(sig.km, corridor.totalDistanceKm);
      baseCurve.getPointAt(u, pos);
      baseCurve.getTangentAt(u, tangent).normalize();
      lateral.crossVectors(tangent, WORLD_UP);
      if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
      else lateral.normalize();

      const yaw = computeSignalFacingYaw(tangent, sig.direction);
      dummy.position.copy(pos).addScaledVector(lateral, sig.lateralOffset);
      dummy.position.y += 0.02;
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      postMatrices.push(dummy.matrix.clone());

      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);
      for (const localY of SIGNAL_LENS_LOCAL_Y) {
        lensWorldOffset.set(sinY * 0.032, localY, cosY * 0.032);
        lensDummy.position.copy(dummy.position).add(lensWorldOffset);
        lensDummy.rotation.set(0, yaw, 0);
        lensDummy.scale.set(1, 1, 1);
        lensDummy.updateMatrix();
        lensMatrices.push(lensDummy.matrix.clone());
      }
    }

    return {
      postMatrices,
      lensMatrices,
      downCount: corridorSignals.DOWN.length,
      upCount: corridorSignals.UP.length,
      downOccupied: new Uint8Array(corridorSignals.DOWN.length),
      upOccupied: new Uint8Array(corridorSignals.UP.length),
      downAspects: new Uint8Array(corridorSignals.DOWN.length),
      upAspects: new Uint8Array(corridorSignals.UP.length),
      prevAspects: new Int16Array(allSignals.length).fill(-1),
    };
  }, [baseCurve, corridor.totalDistanceKm, corridorSignals]);

  // Populate InstancedMesh signal posts, hoods, and initial lens aspect matrices/colors
  useLayoutEffect(() => {
    const posts = signalPostsRef.current;
    const hoods = signalHoodsRef.current;
    const lenses = signalLensesRef.current;
    if (!posts || !hoods || !lenses || signalPlacementData.postMatrices.length === 0) return;

    for (let i = 0; i < signalPlacementData.postMatrices.length; i++) {
      const mat = signalPlacementData.postMatrices[i]!;
      posts.setMatrixAt(i, mat);
      hoods.setMatrixAt(i, mat);
    }

    for (let i = 0; i < signalPlacementData.lensMatrices.length; i++) {
      lenses.setMatrixAt(i, signalPlacementData.lensMatrices[i]!);
    }

    evaluateDirectionAspectsInto(
      corridorSignals.DOWN,
      trainsRef.current,
      telemetryRef.current,
      corridor.totalDistanceKm,
      signalPlacementData.downOccupied,
      signalPlacementData.downAspects
    );
    evaluateDirectionAspectsInto(
      corridorSignals.UP,
      trainsRef.current,
      telemetryRef.current,
      corridor.totalDistanceKm,
      signalPlacementData.upOccupied,
      signalPlacementData.upAspects
    );

    const { downCount, upCount, downAspects, upAspects, prevAspects } = signalPlacementData;
    for (let i = 0; i < downCount; i++) {
      const code = downAspects[i]!;
      prevAspects[i] = code;
      writeSignalLensColors(lenses, i, code);
    }
    for (let i = 0; i < upCount; i++) {
      const code = upAspects[i]!;
      const globalIdx = downCount + i;
      prevAspects[globalIdx] = code;
      writeSignalLensColors(lenses, globalIdx, code);
    }

    posts.instanceMatrix.needsUpdate = true;
    hoods.instanceMatrix.needsUpdate = true;
    lenses.instanceMatrix.needsUpdate = true;
    if (lenses.instanceColor) {
      lenses.instanceColor.needsUpdate = true;
    }
  }, [corridor.totalDistanceKm, corridorSignals, signalPlacementData]);

  // Update InstancedMesh State & Capital map pins whenever visibility tier changes
  useLayoutEffect(() => {
    const mesh = statePinsRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < projectedStates.length; i++) {
      const s = projectedStates[i]!;
      if (!isStateCapitalVisibleForTier(s, stateLabelTier)) {
        mesh.setMatrixAt(i, _hiddenStatePinMatrix);
        continue;
      }
      dummy.position.set(s.worldX, s.worldY, s.worldZ);
      dummy.rotation.set(0, 0, 0);
      const pinScale = stateLabelTier === 'MAJOR_STATES' ? 1.85 : 1.0;
      dummy.scale.set(pinScale, 1, pinScale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }, [projectedStates, stateLabelTier]);

  // Zero-allocation live 4-aspect signal color update & map state-label altitude gating loop
  useLayoutEffect(() => {
    if (!corridorHighlighted || cameraMode === 'STATION') {
      highlightFadeRef.current = 0;
      sharedAssets.highlightHaloMat.opacity = 0;
      sharedAssets.highlightCoreMat.opacity = 0;
      sharedAssets.railMat.emissiveIntensity = 0;
      sharedAssets.stationPinMat.emissiveIntensity = 0.7;
      sharedAssets.stationJunctionPinMat.emissiveIntensity = 0.85;
      sharedAssets.junctionRingMat.emissiveIntensity = 0.85;
      if (highlightHaloRef.current) highlightHaloRef.current.visible = false;
      if (highlightCoreRef.current) highlightCoreRef.current.visible = false;
    }
    if (cameraMode === 'STATION') {
      guideFadeRef.current = 0;
      sharedAssets.guideGlowMat.opacity = 0;
      sharedAssets.guideGlowMat.emissiveIntensity = 0;
      if (guideLeftRef.current) guideLeftRef.current.visible = false;
      if (guideRightRef.current) guideRightRef.current.visible = false;
    }
  }, [cameraMode, corridorHighlighted, sharedAssets]);

  useFrame((rootState, delta) => {
    const boxDist = corridorBounds.box.distanceToPoint(rootState.camera.position);
    const vertAlt = Math.max(0, rootState.camera.position.y - corridorBounds.midY);
    const altOrDist = Math.max(vertAlt, boxDist);
    const elapsed = rootState.clock.elapsedTime;
    const nextStateTier = computeStateLabelVisibilityTierWithHysteresis(
      cameraModeRef.current,
      altOrDist,
      stateLabelTierRef.current,
      showStationLabelsRef.current
    );
    if (nextStateTier !== stateLabelTierRef.current) {
      const canSwitchImmediately = nextStateTier === 'HIDDEN';
      if (canSwitchImmediately || elapsed - lastStateTierSwitchTimeRef.current >= 0.18) {
        stateLabelTierRef.current = nextStateTier;
        lastStateTierSwitchTimeRef.current = elapsed;
        setStateLabelTier(nextStateTier);
      }
    }
    const nextMacroZoom = computeNextMacroZoomState(
      isMacroZoomRef.current,
      cameraModeRef.current,
      altOrDist
    );
    if (nextMacroZoom !== isMacroZoomRef.current) {
      isMacroZoomRef.current = nextMacroZoom;
      setIsMacroZoom(nextMacroZoom);
    }

    const isHighlighted = corridorHighlightedRef.current;
    const mode = cameraModeRef.current;
    const targetHighlightFade = computeMacroHighlightFade(isHighlighted, mode, altOrDist);
    const targetGuideFade =
      !isMapOrbitMode(mode) || mode === 'STATION' || !Number.isFinite(altOrDist)
        ? 0
        : Math.min(1, Math.max(0, (altOrDist - 55) / 80));

    const fadeLerp = Math.min(1, Math.max(0, delta) * 9);
    const nextHighlightFade =
      highlightFadeRef.current + (targetHighlightFade - highlightFadeRef.current) * fadeLerp;
    highlightFadeRef.current =
      Math.abs(targetHighlightFade - nextHighlightFade) < 0.004
        ? targetHighlightFade
        : nextHighlightFade;

    const nextGuideFade = guideFadeRef.current + (targetGuideFade - guideFadeRef.current) * fadeLerp;
    guideFadeRef.current =
      Math.abs(targetGuideFade - nextGuideFade) < 0.004 ? targetGuideFade : nextGuideFade;

    const hFade = highlightFadeRef.current;
    const gFade = guideFadeRef.current;
    const showRibbon = hFade > 0.01;
    const showGuides = gFade > 0.01;

    sharedAssets.highlightHaloMat.opacity = HIGHLIGHT_RIBBON_CONFIG.haloOpacity * hFade;
    sharedAssets.highlightCoreMat.opacity = HIGHLIGHT_RIBBON_CONFIG.coreOpacity * hFade;
    if (highlightHaloRef.current) highlightHaloRef.current.visible = showRibbon;
    if (highlightCoreRef.current) highlightCoreRef.current.visible = showRibbon;

    sharedAssets.guideGlowMat.opacity = (isHighlighted ? 0.94 : 0.5) * gFade;
    sharedAssets.guideGlowMat.emissiveIntensity = (isHighlighted ? 1.9 : 0.65) * gFade;
    if (guideLeftRef.current) guideLeftRef.current.visible = showGuides;
    if (guideRightRef.current) guideRightRef.current.visible = showGuides;

    sharedAssets.railMat.emissiveIntensity = 0.3 * hFade;
    sharedAssets.stationPinMat.emissiveIntensity = 0.7 + 0.75 * hFade;
    sharedAssets.stationJunctionPinMat.emissiveIntensity = 0.85 + 0.7 * hFade;
    sharedAssets.junctionRingMat.emissiveIntensity = 0.85 + 0.8 * hFade;

    const lenses = signalLensesRef.current;
    if (!lenses || signalPlacementData.postMatrices.length === 0) return;

    const currentTrains = trainsRef.current;
    const currentTelemetry = telemetryRef.current;
    const {
      downCount,
      upCount,
      downOccupied,
      upOccupied,
      downAspects,
      upAspects,
      prevAspects,
    } = signalPlacementData;

    evaluateDirectionAspectsInto(
      corridorSignals.DOWN,
      currentTrains,
      currentTelemetry,
      corridor.totalDistanceKm,
      downOccupied,
      downAspects
    );
    evaluateDirectionAspectsInto(
      corridorSignals.UP,
      currentTrains,
      currentTelemetry,
      corridor.totalDistanceKm,
      upOccupied,
      upAspects
    );

    let anyChanged = false;
    for (let i = 0; i < downCount; i++) {
      const code = downAspects[i]!;
      if (prevAspects[i] !== code) {
        prevAspects[i] = code;
        writeSignalLensColors(lenses, i, code);
        anyChanged = true;
      }
    }
    for (let i = 0; i < upCount; i++) {
      const code = upAspects[i]!;
      const globalIdx = downCount + i;
      if (prevAspects[globalIdx] !== code) {
        prevAspects[globalIdx] = code;
        writeSignalLensColors(lenses, globalIdx, code);
        anyChanged = true;
      }
    }

    if (anyChanged && lenses.instanceColor) {
      lenses.instanceColor.needsUpdate = true;
    }
  });

  const stationPlacements = useMemo(() => {
    return uniqueStations.map((station, idx) => {
      const layout = stationLayouts[idx]!;
      const sample = sampleRouteAtKm(
        baseCurve,
        station.distanceKm,
        corridor.totalDistanceKm,
        'DOWN',
        0
      );
      const yaw = Math.atan2(sample.tangent.x, sample.tangent.z);

      const pinSide: -1 | 1 = idx % 2 === 0 ? 1 : -1;
      const {
        maxLeftDeckAbs,
        maxRightDeckAbs,
        fobSpan,
        fobCenterOffset,
        pinOffset,
      } = computeStationFobPlacement(layout.deckOffsets, pinSide);
      const pinHeight = idx % 3 === 0 ? 1.95 : idx % 3 === 1 ? 1.45 : 1.7;

      const isDetailActive = !activeLodCodes || activeLodCodes.has(station.code);
      const pillarPositions: [number, number, number][] = [];
      if (isDetailActive) {
        const span = layout.exitStartKm - layout.entryEndKm;
        for (const t of [0.25, 0.5, 0.75]) {
          const pSample = sampleRouteAtKm(
            baseCurve,
            layout.entryEndKm + span * t,
            corridor.totalDistanceKm,
            'DOWN',
            0
          );
          for (const xOffset of layout.deckOffsets) {
            pillarPositions.push([
              pSample.position.x + pSample.lateral.x * xOffset,
              pSample.position.y + 0.315,
              pSample.position.z + pSample.lateral.z * xOffset,
            ]);
          }
        }
      }

      return {
        station,
        layout,
        isDetailActive,
        position: [sample.position.x, sample.position.y, sample.position.z] as [
          number,
          number,
          number,
        ],
        yaw,
        fobSpan,
        fobCenterOffset,
        maxLeftDeckAbs,
        maxRightDeckAbs,
        pinOffset,
        pinHeight,
        pillarPositions,
      };
    });
  }, [activeLodCodes, baseCurve, corridor.totalDistanceKm, stationLayouts, uniqueStations]);

  const stationWorldPositions = useMemo(
    () => stationPlacements.map((p) => p.position),
    [stationPlacements]
  );

  // Sync camera cluster anchor inside useFrame with 4-station hysteresis for long routes
  useFrame((rootState) => {
    if (!isLongCorridorLod || stationWorldPositions.length === 0) return;
    const elapsed = rootState.clock.elapsedTime;
    if (elapsed - lastCamAnchorCheckRef.current < 0.25) return;
    lastCamAnchorCheckRef.current = elapsed;

    const camPos = rootState.camera.position;
    if (camPos.y - corridorBounds.midY > 240) return;
    let nearestIdx = 0;
    let nearestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < stationWorldPositions.length; i++) {
      const p = stationWorldPositions[i]!;
      const dx = p[0] - camPos.x;
      const dz = p[2] - camPos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearestIdx = i;
      }
    }
    if (camAnchorIdxRef.current < 0 || Math.abs(nearestIdx - camAnchorIdxRef.current) >= 4) {
      camAnchorIdxRef.current = nearestIdx;
      setCamAnchorCode(uniqueStations[nearestIdx]?.code ?? null);
    }
  });

  return (
    <group name="corridor-track">
      {/* Continuous flared ballast embankment + macro corridor shoulder glow */}
      <mesh geometry={trackGeometries.embankment} material={sharedAssets.embankmentMat} />
      <mesh geometry={trackGeometries.downBed} material={sharedAssets.ballastBedMat} />
      <mesh geometry={trackGeometries.upBed} material={sharedAssets.ballastBedMat} />
      <mesh
        ref={guideLeftRef}
        geometry={trackGeometries.guideLeft}
        material={sharedAssets.guideGlowMat}
        visible={false}
      />
      <mesh
        ref={guideRightRef}
        geometry={trackGeometries.guideRight}
        material={sharedAssets.guideGlowMat}
        visible={false}
      />
      <mesh
        ref={highlightHaloRef}
        geometry={trackGeometries.highlightHalo}
        material={sharedAssets.highlightHaloMat}
        renderOrder={5}
        frustumCulled={false}
        visible={false}
      />
      <mesh
        ref={highlightCoreRef}
        geometry={trackGeometries.highlightCore}
        material={sharedAssets.highlightCoreMat}
        renderOrder={6}
        frustumCulled={false}
        visible={false}
      />

      {/* Twin steel rails for DOWN and UP mainlines */}
      <mesh geometry={trackGeometries.downRailL} material={sharedAssets.railMat} />
      <mesh geometry={trackGeometries.downRailR} material={sharedAssets.railMat} />
      <mesh geometry={trackGeometries.upRailL} material={sharedAssets.railMat} />
      <mesh geometry={trackGeometries.upRailR} material={sharedAssets.railMat} />

      {/* Merged step-by-step ladder turnouts, crossovers & diverging junction branch spurs */}
      <mesh geometry={trackGeometries.turnoutBallast} material={sharedAssets.ballastBedMat} />
      <mesh geometry={trackGeometries.turnoutRails} material={sharedAssets.railMat} />
      <mesh geometry={trackGeometries.junctionSpurBallast} material={sharedAssets.embankmentMat} />
      <mesh geometry={trackGeometries.junctionSpurRails} material={sharedAssets.railMat} />

      {/* Merged spline-aligned tactile edge strips, canopies & warm under-canopy lighting */}
      <mesh geometry={trackGeometries.stationTactile} material={sharedAssets.tactileStripMat} />
      <mesh geometry={trackGeometries.stationCanopies} material={sharedAssets.canopyMat} />
      <mesh geometry={trackGeometries.stationWarmLights} material={sharedAssets.warmLightMat} />

      {/* Continuous OHE overhead contact wires (mainlines + fanned yards + crossovers + spurs) */}
      <mesh geometry={trackGeometries.oheWireDown} material={sharedAssets.oheWireMat} />
      <mesh geometry={trackGeometries.oheWireUp} material={sharedAssets.oheWireMat} />
      <mesh geometry={trackGeometries.oheWireExtra} material={sharedAssets.oheWireMat} />

      {/* Instanced concrete sleepers (mainlines + turnout/crossover/spur legs) & OHE portals */}
      <instancedMesh
        key={`main-sleepers-${trackBudgets.mainlineSleeperCount}`}
        ref={sleepersRef}
        args={[sharedAssets.sleeperGeo, sharedAssets.sleeperMat, trackBudgets.mainlineSleeperCount * 2]}
        frustumCulled={isLongCorridorLod}
      />
      {turnoutSleeperMatrices.length > 0 && (
        <instancedMesh
          key={turnoutSleeperMatrices.length}
          ref={turnoutSleepersRef}
          args={[sharedAssets.sleeperGeo, sharedAssets.sleeperMat, turnoutSleeperMatrices.length]}
          frustumCulled={isLongCorridorLod}
        />
      )}
      {ohePortalMatrices.beamMatrices.length > 0 && (
        <>
          <instancedMesh
            key={`masts-${ohePortalMatrices.mastMatrices.length}`}
            ref={gantryMastsRef}
            args={[sharedAssets.mastGeo, sharedAssets.gantryMat, ohePortalMatrices.mastMatrices.length]}
            frustumCulled={false}
          />
          <instancedMesh
            key={`beams-${ohePortalMatrices.beamMatrices.length}`}
            ref={gantryBeamsRef}
            args={[sharedAssets.beamGeo, sharedAssets.gantryMat, ohePortalMatrices.beamMatrices.length]}
            frustumCulled={false}
          />
        </>
      )}

      {/* Instanced 3D buffer stops on junction branch spurs and dead-end terminal tracks */}
      {bufferStopMatrices.length > 0 && (
        <>
          <instancedMesh
            key={`buf-frame-${bufferStopMatrices.length}`}
            ref={bufferFramesRef}
            args={[sharedAssets.bufferFrameGeo, sharedAssets.bufferSteelMat, bufferStopMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
          <instancedMesh
            key={`buf-beams-${bufferStopMatrices.length}`}
            ref={bufferBeamsRef}
            args={[sharedAssets.bufferBeamsGeo, sharedAssets.bufferBeamMat, bufferStopMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
          <instancedMesh
            key={`buf-disc-${bufferStopMatrices.length}`}
            ref={bufferDiscsRef}
            args={[sharedAssets.bufferSignDiscGeo, sharedAssets.bufferSignRedMat, bufferStopMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
          <instancedMesh
            key={`buf-stripe-${bufferStopMatrices.length}`}
            ref={bufferStripesRef}
            args={[sharedAssets.bufferSignStripeGeo, sharedAssets.bufferSignWhiteMat, bufferStopMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
        </>
      )}

      {/* Instanced 3-seater platform benches under canopies */}
      {benchMatrices.length > 0 && (
        <>
          <instancedMesh
            key={`bench-frame-${benchMatrices.length}`}
            ref={benchFramesRef}
            args={[sharedAssets.benchFrameGeo, sharedAssets.bufferSteelMat, benchMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
          <instancedMesh
            key={`bench-seat-${benchMatrices.length}`}
            ref={benchSeatsRef}
            args={[sharedAssets.benchSeatGeo, sharedAssets.benchSeatMat, benchMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
        </>
      )}

      {/* Twin-post yellow Indian Railways station nameboards at entry & exit ends of outer platforms */}
      {nameboardData.backingMatrices.length > 0 && (
        <>
          <instancedMesh
            key={`nb-posts-${nameboardData.postMatrices.length}`}
            ref={nameboardPostsRef}
            args={[sharedAssets.nameboardPostGeo, sharedAssets.bufferSteelMat, nameboardData.postMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
          <instancedMesh
            key={`nb-backs-${nameboardData.backingMatrices.length}`}
            ref={nameboardBackingsRef}
            args={[sharedAssets.nameboardBackingGeo, sharedAssets.nameboardYellowMat, nameboardData.backingMatrices.length]}
            frustumCulled={isLongCorridorLod}
          />
          {nameboardData.faces.map((face, idx) => {
            const nbAsset = stationNameboardAssets[face.stationCode];
            if (!nbAsset) return null;
            return (
              <group
                key={`nb-face-${face.stationCode}-${idx}`}
                position={face.position}
                rotation={[0, face.yaw, 0]}
              >
                <mesh geometry={sharedAssets.nameboardFaceFrontGeo} material={nbAsset.material} />
                <mesh geometry={sharedAssets.nameboardFaceBackGeo} material={nbAsset.material} />
              </group>
            );
          })}
        </>
      )}

      {/* Instanced 4-aspect Indian Railways ABS / Home / Starter signals along left side of both tracks */}
      {signalPlacementData.postMatrices.length > 0 && (
        <>
          <instancedMesh
            key={`sig-posts-${signalPlacementData.postMatrices.length}`}
            ref={signalPostsRef}
            args={[
              sharedAssets.signalPostGeo,
              sharedAssets.signalPostMat,
              signalPlacementData.postMatrices.length,
            ]}
            frustumCulled={false}
          />
          <instancedMesh
            key={`sig-hoods-${signalPlacementData.postMatrices.length}`}
            ref={signalHoodsRef}
            args={[
              sharedAssets.signalHoodGeo,
              sharedAssets.signalHoodMat,
              signalPlacementData.postMatrices.length,
            ]}
            frustumCulled={false}
          />
          <instancedMesh
            key={`sig-lenses-${signalPlacementData.lensMatrices.length}`}
            ref={signalLensesRef}
            args={[
              sharedAssets.signalLensGeo,
              sharedAssets.signalLensMat,
              signalPlacementData.lensMatrices.length,
            ]}
            frustumCulled={false}
          />
        </>
      )}

      {/* Instanced India State & Capital pins + non-interactive OVERVIEW map labels */}
      <instancedMesh
        ref={statePinsRef}
        args={[sharedAssets.statePinGeo, sharedAssets.statePinMat, projectedStates.length]}
        frustumCulled={false}
      />
      {stateLabelTier !== 'HIDDEN' &&
        projectedStates.map((s) =>
          shouldRenderStateLabelAtZoom(
            s,
            stationWorldPositions,
            stateLabelTier,
            showStationLabels
          ) ? (
            <Html
              key={`state-${s.id}`}
              position={[s.worldX, s.worldY + 1.2, s.worldZ]}
              center
              zIndexRange={[4, 0]}
              style={{ pointerEvents: 'none' }}
            >
              <div className="pointer-events-none flex select-none flex-col items-center whitespace-nowrap">
                <span className="rounded border border-slate-700/75 bg-slate-950/75 px-1.5 py-0.5 text-center leading-tight shadow-sm backdrop-blur-[1px]">
                  <span className="block text-[9px] font-semibold uppercase tracking-wider text-slate-300">
                    {s.name}
                  </span>
                  <span
                    className={`block font-mono text-[8px] ${
                      s.kind === 'UT' ? 'text-amber-300/90' : 'text-sky-300/90'
                    }`}
                  >
                    {s.capital}
                  </span>
                </span>
              </div>
            </Html>
          ) : null
        )}

      {/* Station curved decks, FOBs, junction rings, and compact Station View banners */}
      {stationPlacements.map(
        ({
          station,
          layout,
          isDetailActive,
          position,
          yaw,
          fobSpan,
          fobCenterOffset,
          maxLeftDeckAbs,
          maxRightDeckAbs,
          pinOffset,
          pinHeight,
          pillarPositions,
        }) => {
          const isSelected = selectedStationCode === station.code;
          const isTrainHighlightedStop = corridorHighlighted && highlightedStopSet.has(station.code);
          const pMat =
            isSelected && cameraMode !== 'STATION'
              ? sharedAssets.platformActiveMat
              : sharedAssets.platformMat;
          const pinMat = station.isJunction
            ? sharedAssets.stationJunctionPinMat
            : sharedAssets.stationPinMat;
          const effectivePinMat = isTrainHighlightedStop ? sharedAssets.stationHighlightPinMat : pinMat;
          const orbScale = computeHighlightedBeaconScale(
            isTrainHighlightedStop,
            corridorHighlighted,
            isMacroZoom,
            stateLabelTier
          );
          const pinRadiusScale = isMacroZoom && corridorHighlighted ? Math.max(1.55, orbScale * 0.35) : isTrainHighlightedStop ? 1.55 : corridorHighlighted ? 1.25 : 1;
          const showMacroStopPill =
            showStationLabels &&
            stateLabelTier === 'MAJOR_STATES' &&
            corridorHighlighted &&
            macroStopLabelSet.has(station.code);
          const deckGeo = isDetailActive ? trackGeometries.stationDeckByCode[station.code] : undefined;

          return (
            <group key={station.code}>
              {deckGeo && (
                <mesh
                  geometry={deckGeo}
                  material={pMat}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectStation(station.code);
                  }}
                />
              )}

              {isDetailActive &&
                pillarPositions.map((pPos, pIdx) => (
                  <mesh
                    key={`pil-${station.code}-${pIdx}`}
                    geometry={sharedAssets.canopyPillarGeo}
                    material={sharedAssets.gantryMat}
                    position={pPos}
                  />
                ))}

              <group
                position={position}
                rotation={[0, yaw, 0]}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectStation(station.code);
                }}
              >
                {isSelected && (
                  <pointLight
                    position={[0, 1.35, 0]}
                    color="#fbbf24"
                    intensity={2.4}
                    distance={10}
                    decay={2}
                  />
                )}

                {isDetailActive && layout.isMultiPlatform && (
                  <group position={[fobCenterOffset, 0.96, 0]}>
                    <mesh
                      geometry={sharedAssets.fobDeckGeo}
                      material={sharedAssets.fobMat}
                      scale={[fobSpan, 1, 1]}
                    />
                    <mesh
                      geometry={sharedAssets.fobRailGeo}
                      material={sharedAssets.fobMat}
                      position={[0, 0.065, 0.1]}
                      scale={[fobSpan, 1, 1]}
                    />
                    <mesh
                      geometry={sharedAssets.fobRailGeo}
                      material={sharedAssets.fobMat}
                      position={[0, 0.065, -0.1]}
                      scale={[fobSpan, 1, 1]}
                    />
                    <mesh
                      geometry={sharedAssets.fobStairGeo}
                      material={sharedAssets.fobMat}
                      position={[maxLeftDeckAbs - fobCenterOffset, FOB_STAIR_SPEC.localY, FOB_STAIR_SPEC.localZ]}
                      rotation={[FOB_STAIR_SPEC.pitchRad, 0, 0]}
                    />
                    <mesh
                      geometry={sharedAssets.fobStairGeo}
                      material={sharedAssets.fobMat}
                      position={[-maxRightDeckAbs - fobCenterOffset, FOB_STAIR_SPEC.localY, -FOB_STAIR_SPEC.localZ]}
                      rotation={[-FOB_STAIR_SPEC.pitchRad, 0, 0]}
                    />
                  </group>
                )}

                {station.isJunction && (
                  <mesh
                    geometry={sharedAssets.junctionRingGeo}
                    material={sharedAssets.junctionRingMat}
                    position={[0, 0.06, 0]}
                    rotation={[Math.PI / 2, 0, 0]}
                  />
                )}

                <mesh
                  geometry={sharedAssets.stationPinGeo}
                  material={effectivePinMat}
                  position={[
                    pinOffset,
                    layout.isMultiPlatform ? (0.99 + pinHeight) * 0.5 : pinHeight * 0.5,
                    0,
                  ]}
                  scale={[
                    pinRadiusScale,
                    layout.isMultiPlatform ? Math.max(0.45, pinHeight - 0.99) : pinHeight,
                    pinRadiusScale,
                  ]}
                />
                <mesh
                  geometry={sharedAssets.stationOrbGeo}
                  material={effectivePinMat}
                  position={[pinOffset, pinHeight + 0.06, 0]}
                  scale={orbScale}
                />

                {showMacroStopPill && (
                  <Html position={[pinOffset, pinHeight + 1.8, 0]} center zIndexRange={[14, 0]}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectStation(station.code);
                      }}
                      title={`Inspect ${station.name}`}
                      className="pointer-events-auto flex -translate-y-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-amber-300/90 bg-slate-950/95 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-200 shadow-lg hover:border-cyan-300 hover:text-cyan-100"
                    >
                      <span>{station.code}</span>
                    </button>
                  </Html>
                )}

                {showStationLabels && stateLabelTier !== 'MAJOR_STATES' && isDetailActive && (
                  <Html
                    position={[
                      pinOffset,
                      compactStationLabels ? pinHeight + 0.55 : pinHeight + 0.35,
                      0,
                    ]}
                    center
                    distanceFactor={compactStationLabels ? 22 : 30}
                    zIndexRange={[10, 0]}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectStation(station.code);
                      }}
                      title={`Open ${station.name} Live Station Board`}
                      className={`pointer-events-auto flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border transition-colors shadow-lg ${
                        compactStationLabels
                          ? 'px-1.5 py-0.5 text-[10px] font-semibold'
                          : 'px-2 py-0.5 text-[11px] font-medium'
                      } ${
                        isSelected
                          ? 'border-sky-400 bg-sky-950/95 text-sky-100'
                          : station.isJunction
                            ? 'border-amber-400/80 bg-slate-950/90 text-amber-100 hover:border-amber-300'
                            : isMajorCorridorHub(station)
                              ? 'border-emerald-400/65 bg-slate-950/90 text-slate-100 hover:border-emerald-300'
                              : 'border-slate-600 bg-slate-950/90 text-slate-200 hover:border-sky-400'
                      }`}
                    >
                      <span className="font-mono font-bold tracking-wider">{station.code}</span>
                      {!compactStationLabels && (
                        <span className="text-[10px] text-slate-400">{station.name}</span>
                      )}
                      {compactStationLabels && (
                        <span className="font-mono text-[9px] text-sky-300">
                          {station.platforms} PF
                        </span>
                      )}
                      {station.isJunction ? (
                        <span className="rounded bg-amber-500/20 px-1 text-[9px] font-semibold text-amber-300">
                          JCN
                        </span>
                      ) : isMajorCorridorHub(station) ? (
                        <span className="rounded bg-emerald-500/15 px-1 font-mono text-[8px] font-semibold text-emerald-300">
                          BOARD
                        </span>
                      ) : null}
                    </button>
                  </Html>
                )}
              </group>
            </group>
          );
        }
      )}
    </group>
  );
}
