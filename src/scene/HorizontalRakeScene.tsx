import { Html, OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { type ComponentRef, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import {
  COACH_LONGITUDINAL_SCALE,
  HORIZONTAL_EXHIBITION_CAR_HALF_LEN,
  HORIZONTAL_EXHIBITION_GAP,
  HORIZONTAL_PROFILE_STRETCH,
  type SeatSpec,
  buildSeatsForCoach,
  buildTrainConsistUnits,
  clampHorizontalPanX,
  computeHorizontalRakePositions,
  didHorizontalDragExceedThreshold,
  getHorizontalTargetScale,
  resolveHorizontalSeatTap,
  resolveHorizontalUnitTap,
  shouldRenderHorizontalUnit,
} from '../engine/coachLayout';
import type { Train } from '../types/railway';
import {
  HORIZONTAL_INTERIOR_ZOOM_BOUNDS,
  HORIZONTAL_SEAT_POV_ZOOM_BOUNDS,
  type HorizontalCabinClearanceBounds,
  clampHorizontalSeatPovInsideCabin,
  computeHorizontalRakeCameraPose,
  computeHorizontalSeatPovPose,
  getHorizontalCabinClearanceBounds,
} from './CameraRig';
import {
  MAX_SEAT_BADGES,
  applyConsistInstanceColors,
  buildConsistRenderLayout,
  createTrainFleetAssets,
  updateSeatBadgeMeshAppearance,
} from './TrainFleet';
import { mergeAndDispose } from './geometryUtils';

export const HORIZONTAL_RAKE_STAGE_Y = 1000;

export interface HorizontalRakeSceneProps {
  train: Train;
  selectedUnitIdx: number;
  selectedSeatNumber?: number | null;
  interiorOpen?: boolean;
  seatPovOpen?: boolean;
  onSelectUnit: (unitIdx: number) => void;
  onEnterInterior?: (unitIdx: number) => void;
  onSelectSeat?: (seatNumber: number) => void;
  onEnterSeatPov?: (seatNumber: number) => void;
}

const MAX_UNITS = 24;
const _scales = new Float32Array(MAX_UNITS);
const _lengthRatios = new Float32Array(MAX_UNITS);
const _posX = new Float32Array(MAX_UNITS);
const _dummy = new THREE.Object3D();
const _hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
const _lookAt = new THREE.Vector3();
const _desiredCamPos = new THREE.Vector3();
const _desiredLookAt = new THREE.Vector3();
const _badgePos = new THREE.Vector3();
const _badgeScale = new THREE.Vector3();
const _badgeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _badgeQuat = new THREE.Quaternion();
const _badgeLocalMat = new THREE.Matrix4();
const _badgeWorldMat = new THREE.Matrix4();
const _hlPos = new THREE.Vector3();

export function HorizontalRakeScene({
  train,
  selectedUnitIdx,
  selectedSeatNumber = null,
  interiorOpen = false,
  seatPovOpen = false,
  onSelectUnit,
  onEnterInterior,
  onSelectSeat,
  onEnterSeatPov,
}: HorizontalRakeSceneProps) {
  const { camera, gl } = useThree();

  const unitGroupRefs = useRef<(THREE.Group | null)[]>([]);
  const hitMeshRefs = useRef<(THREE.Mesh | null)[]>([]);
  const focusPlinthRef = useRef<THREE.Mesh>(null);

  const bogieMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoBogieMeshRef = useRef<THREE.InstancedMesh>(null);
  const underframeMeshRef = useRef<THREE.InstancedMesh>(null);
  const locoUnderframeMeshRef = useRef<THREE.InstancedMesh>(null);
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
  const seatHitMeshRef = useRef<THREE.InstancedMesh>(null);
  const seatHighlightMeshRef = useRef<THREE.Mesh>(null);
  const chairCcMeshRef = useRef<THREE.InstancedMesh>(null);
  const chairEcMeshRef = useRef<THREE.InstancedMesh>(null);
  const berth1aMeshRef = useRef<THREE.InstancedMesh>(null);
  const berth2MeshRef = useRef<THREE.InstancedMesh>(null);
  const berth3MeshRef = useRef<THREE.InstancedMesh>(null);
  const berthSlMeshRef = useRef<THREE.InstancedMesh>(null);
  const commuterGsMeshRef = useRef<THREE.InstancedMesh>(null);
  const stripeMeshRef = useRef<THREE.InstancedMesh>(null);
  const roofMeshRef = useRef<THREE.InstancedMesh>(null);
  const pantoMeshRef = useRef<THREE.InstancedMesh>(null);
  const headlightMeshRef = useRef<THREE.InstancedMesh>(null);
  const emuHeadlightMeshRef = useRef<THREE.InstancedMesh>(null);

  const shared = useMemo(() => createTrainFleetAssets(), []);

  const stageAssets = useMemo(() => {
    const deckGeo = new THREE.BoxGeometry(56, 0.04, 1.5);
    const railGeo = new THREE.BoxGeometry(56, 0.014, 0.016);
    const focusRingGeo = new THREE.BoxGeometry(1.42, 0.01, 0.36);
    const backdropGeo = new THREE.PlaneGeometry(80, 18);

    // Single unstretched Fiat Y0270S LHB bogie truck (circular wheels + brake discs + coil springs + yaw dampers)
    const cParts: THREE.BufferGeometry[] = [];
    const cBolster = new THREE.BoxGeometry(0.15, 0.014, 0.022);
    cBolster.translate(0, 0.036, 0);
    cParts.push(cBolster);
    for (const xSide of [-0.068, 0.068]) {
      const sideUpper = new THREE.BoxGeometry(0.013, 0.012, 0.074);
      sideUpper.translate(xSide, 0.028, 0);
      const sideLower = new THREE.BoxGeometry(0.011, 0.008, 0.056);
      sideLower.translate(xSide, 0.016, 0);
      const secondarySpring = new THREE.CylinderGeometry(0.006, 0.006, 0.016, 8);
      secondarySpring.translate(xSide * 1.03, 0.034, 0);
      const yawDamper = new THREE.CylinderGeometry(0.0028, 0.0028, 0.022, 6);
      yawDamper.rotateX(0.45);
      yawDamper.translate(xSide * 1.05, 0.031, 0.012);
      cParts.push(sideUpper, sideLower, secondarySpring, yawDamper);
      for (const zAxle of [-0.022, 0.022]) {
        const wheel = new THREE.CylinderGeometry(0.017, 0.017, 0.011, 14);
        wheel.rotateZ(Math.PI / 2);
        wheel.translate(xSide * 0.9, 0.017, zAxle);
        const brakeDisc = new THREE.CylinderGeometry(0.0115, 0.0115, 0.005, 10);
        brakeDisc.rotateZ(Math.PI / 2);
        brakeDisc.translate(xSide * 0.72, 0.017, zAxle);
        const axleBox = new THREE.BoxGeometry(0.011, 0.013, 0.013);
        axleBox.translate(xSide * 1.04, 0.019, zAxle);
        const primarySpring = new THREE.CylinderGeometry(0.004, 0.004, 0.011, 8);
        primarySpring.translate(xSide * 1.02, 0.028, zAxle);
        cParts.push(wheel, brakeDisc, axleBox, primarySpring);
      }
    }
    const singleCoachBogieGeo = mergeAndDispose(cParts, 'hrSingleCoachBogieGeo');

    // Single unstretched 3-axle Co-Co locomotive bogie truck (circular wheels flush on rail y = 0)
    const lParts: THREE.BufferGeometry[] = [];
    const lBolster = new THREE.BoxGeometry(0.156, 0.018, 0.028);
    lBolster.translate(0, 0.036, 0);
    lParts.push(lBolster);
    for (const xSide of [-0.072, 0.072]) {
      const sideUpper = new THREE.BoxGeometry(0.015, 0.016, 0.094);
      sideUpper.translate(xSide, 0.032, 0);
      const sideLower = new THREE.BoxGeometry(0.013, 0.01, 0.082);
      sideLower.translate(xSide, 0.017, 0);
      lParts.push(sideUpper, sideLower);
      for (const zAxle of [-0.031, 0, 0.031]) {
        const wheel = new THREE.CylinderGeometry(0.0175, 0.0175, 0.012, 14);
        wheel.rotateZ(Math.PI / 2);
        wheel.translate(xSide * 0.88, 0.0175, zAxle);
        const axleBox = new THREE.BoxGeometry(0.012, 0.015, 0.014);
        axleBox.translate(xSide * 1.04, 0.02, zAxle);
        const coilSpring = new THREE.CylinderGeometry(0.0045, 0.0045, 0.014, 8);
        coilSpring.translate(xSide * 1.02, 0.031, zAxle);
        lParts.push(wheel, axleBox, coilSpring);
      }
    }
    const singleLocoBogieGeo = mergeAndDispose(lParts, 'hrSingleLocoBogieGeo');

    // Stretched multi-tank LHB underframe modules & loco transformer/reservoirs between bogie trucks
    const cuParts: THREE.BufferGeometry[] = [];
    cuParts.push(new THREE.BoxGeometry(0.146, 0.025, 0.066).translate(0, 0.037, 0));
    cuParts.push(new THREE.BoxGeometry(0.142, 0.022, 0.036).translate(0, 0.038, -0.055));
    cuParts.push(new THREE.BoxGeometry(0.14, 0.02, 0.032).translate(0, 0.039, 0.052));
    for (const zRet of [-0.082, 0.082]) {
      cuParts.push(new THREE.BoxGeometry(0.132, 0.022, 0.018).translate(0, 0.038, zRet));
    }
    for (const xTank of [-0.064, 0.064]) {
      const airRes = new THREE.CylinderGeometry(0.009, 0.009, 0.072, 10);
      airRes.rotateX(Math.PI / 2);
      airRes.translate(xTank, 0.03, 0.01);
      cuParts.push(airRes);
    }
    const coachUnderframeGeo = mergeAndDispose(cuParts, 'hrCoachUnderframeGeo');
    const luParts: THREE.BufferGeometry[] = [];
    luParts.push(new THREE.BoxGeometry(0.144, 0.036, 0.076).translate(0, 0.037, 0));
    for (const xTank of [-0.068, 0.068]) {
      const airTank = new THREE.CylinderGeometry(0.011, 0.011, 0.066, 10);
      airTank.rotateX(Math.PI / 2);
      airTank.translate(xTank, 0.03, 0);
      luParts.push(airTank);
    }
    const locoUnderframeGeo = mergeAndDispose(luParts, 'hrLocoUnderframeGeo');

    const deckMat = new THREE.MeshStandardMaterial({
      color: '#0f172a',
      roughness: 0.85,
      metalness: 0.15,
    });
    const railMat = new THREE.MeshStandardMaterial({
      color: '#94a3b8',
      roughness: 0.25,
      metalness: 0.88,
    });
    const focusRingMat = new THREE.MeshStandardMaterial({
      color: '#0ea5e9',
      emissive: '#38bdf8',
      emissiveIntensity: 1.15,
      transparent: true,
      opacity: 0.45,
    });
    const backdropMat = new THREE.MeshBasicMaterial({ color: '#050b18' });

    return {
      geometries: {
        deckGeo,
        railGeo,
        focusRingGeo,
        backdropGeo,
        singleCoachBogieGeo,
        singleLocoBogieGeo,
        coachUnderframeGeo,
        locoUnderframeGeo,
      },
      materials: { deckMat, railMat, focusRingMat, backdropMat },
    };
  }, []);

  useEffect(() => {
    return () => {
      shared.disposeAtlases();
      Object.values(shared.geometries).forEach((g) => g.dispose());
      Object.values(shared.materials).forEach((m) => m.dispose());
      Object.values(stageAssets.geometries).forEach((g) => g.dispose());
      Object.values(stageAssets.materials).forEach((m) => m.dispose());
    };
  }, [shared, stageAssets]);

  const unitsMeta = useMemo(() => buildTrainConsistUnits(train), [train]);

  const layout = useMemo(() => buildConsistRenderLayout([train]), [train]);

  const activeUnit = unitsMeta[selectedUnitIdx];
  const activeSeats = useMemo<SeatSpec[]>(() => {
    if (!activeUnit || !activeUnit.isInteractivePassengerCoach) return [];
    return buildSeatsForCoach(activeUnit.coachClass);
  }, [activeUnit]);
  const activeSeatsRef = useRef<SeatSpec[]>(activeSeats);
  activeSeatsRef.current = activeSeats;
  const selectedSeatNumberRef = useRef(selectedSeatNumber);
  selectedSeatNumberRef.current = selectedSeatNumber;

  const activeCabinBounds = useMemo<HorizontalCabinClearanceBounds | null>(() => {
    if (!activeUnit || !activeUnit.isInteractivePassengerCoach) return null;
    const matchedSeat =
      activeSeats.find((s) => s.seatNumber === selectedSeatNumber) ?? activeSeats[0] ?? null;
    return getHorizontalCabinClearanceBounds(activeUnit.coachClass, matchedSeat);
  }, [activeSeats, activeUnit, selectedSeatNumber]);
  const activeCabinBoundsRef = useRef<HorizontalCabinClearanceBounds | null>(activeCabinBounds);
  activeCabinBoundsRef.current = activeCabinBounds;

  useLayoutEffect(() => {
    if (!activeUnit || !activeUnit.isInteractivePassengerCoach) return;
    const atlasTex = shared.getSeatAtlasTexture(activeUnit.coachClass);
    if (shared.materials.seatBadgeMat.map !== atlasTex) {
      shared.materials.seatBadgeMat.map = atlasTex;
      shared.materials.seatBadgeMat.needsUpdate = true;
    }
    updateSeatBadgeMeshAppearance(
      shared.geometries.seatBadgeGeo,
      seatBadgeMeshRef.current,
      activeSeats,
      selectedSeatNumber
    );
  }, [activeSeats, activeUnit, interiorOpen, selectedSeatNumber, shared]);

  const selectedUnitRef = useRef(selectedUnitIdx);
  selectedUnitRef.current = selectedUnitIdx;
  const interiorOpenRef = useRef(interiorOpen);
  interiorOpenRef.current = interiorOpen;
  const seatPovOpenRef = useRef(seatPovOpen);
  seatPovOpenRef.current = seatPovOpen;
  const orbitControlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const isTransitioningInteriorRef = useRef(false);
  const prevInteriorOpenRef = useRef(interiorOpen);
  const prevSeatPovOpenRef = useRef(seatPovOpen);
  const prevSelectedUnitRef = useRef(selectedUnitIdx);
  const autoCenterRef = useRef(true);
  const currentPanXRef = useRef(0);
  const targetPanXRef = useRef(0);
  const maxRakeXRef = useRef(3.0);
  const dragDidMoveRef = useRef(false);
  const lastDragEndAtRef = useRef(0);
  const dragResetTimerRef = useRef<number | null>(null);

  // Seed scales, real-world length ratios & initial centered position cleanly when train mounts or unit changes
  useEffect(() => {
    const count = Math.min(MAX_UNITS, layout.slots.length);
    for (let u = 0; u < count; u++) {
      _scales[u] = getHorizontalTargetScale(u, selectedUnitIdx);
      _lengthRatios[u] = unitsMeta[u]?.lengthRatioToCoach ?? 1;
    }
    const maxLen = computeHorizontalRakePositions(
      _scales,
      count,
      _posX,
      _lengthRatios,
      HORIZONTAL_EXHIBITION_CAR_HALF_LEN,
      HORIZONTAL_EXHIBITION_GAP
    );
    maxRakeXRef.current = maxLen;
    const targetX = _posX[Math.min(count - 1, Math.max(0, selectedUnitIdx))] ?? 0;
    targetPanXRef.current = targetX;
    currentPanXRef.current = targetX;
    computeHorizontalRakeCameraPose(
      targetX,
      HORIZONTAL_RAKE_STAGE_Y,
      camera.position,
      _lookAt,
      interiorOpenRef.current
    );
    if (camera instanceof THREE.PerspectiveCamera && Math.abs(camera.near - 0.025) > 1e-4) {
      camera.near = 0.025;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(_lookAt);
  }, [camera, layout.slots.length, train.trainNumber, unitsMeta]);

  // Re-trigger smooth centering when entering/exiting interior, changing unit, toggling Seat POV, or switching seat while in Seat POV
  useEffect(() => {
    const unitChanged = prevSelectedUnitRef.current !== selectedUnitIdx;
    const interiorChanged = prevInteriorOpenRef.current !== interiorOpen;
    const seatPovChanged = prevSeatPovOpenRef.current !== seatPovOpen;
    prevSelectedUnitRef.current = selectedUnitIdx;
    prevInteriorOpenRef.current = interiorOpen;
    prevSeatPovOpenRef.current = seatPovOpen;

    autoCenterRef.current = true;
    const shouldTransitionCamera =
      interiorOpen && (unitChanged || interiorChanged || seatPovChanged || seatPovOpen);
    isTransitioningInteriorRef.current = shouldTransitionCamera;

    if (interiorOpen && (unitChanged || interiorChanged || seatPovChanged)) {
      const targetX = _posX[selectedUnitIdx] ?? 0;
      targetPanXRef.current = targetX;
      currentPanXRef.current = targetX;
      const controls = orbitControlsRef.current;
      if (controls) {
        if (seatPovChanged) {
          controls.enabled = false;
        } else if (!seatPovOpen) {
          controls.target.set(
            targetX,
            HORIZONTAL_RAKE_STAGE_Y + HORIZONTAL_INTERIOR_ZOOM_BOUNDS.minTargetOffsetY + 0.125,
            0
          );
          controls.update();
        }
      }
    }
  }, [selectedUnitIdx, interiorOpen, seatPovOpen, selectedSeatNumber]);

  // Pointer swipe/drag & wheel horizontal panning on canvas element (tracks drag threshold in both rake & interior)
  useEffect(() => {
    const dom = gl.domElement;
    let dragging = false;
    let startClientX = 0;
    let startClientY = 0;
    let startPanX = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (dragResetTimerRef.current !== null) {
        window.clearTimeout(dragResetTimerRef.current);
        dragResetTimerRef.current = null;
      }
      dragging = true;
      startClientX = e.clientX;
      startClientY = e.clientY;
      startPanX = targetPanXRef.current;
      dragDidMoveRef.current = false;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      if (didHorizontalDragExceedThreshold(startClientX, startClientY, e.clientX, e.clientY)) {
        dragDidMoveRef.current = true;
        if (interiorOpenRef.current) {
          isTransitioningInteriorRef.current = false;
          if (orbitControlsRef.current) {
            orbitControlsRef.current.enabled = true;
          }
        } else {
          autoCenterRef.current = false;
        }
      }
      if (interiorOpenRef.current) return;
      const dx = e.clientX - startClientX;
      targetPanXRef.current = clampHorizontalPanX(
        startPanX - dx * 0.0085,
        0,
        maxRakeXRef.current
      );
    };

    const onPointerUp = () => {
      dragging = false;
      if (dragDidMoveRef.current) {
        lastDragEndAtRef.current = performance.now();
        dragResetTimerRef.current = window.setTimeout(() => {
          dragDidMoveRef.current = false;
          dragResetTimerRef.current = null;
        }, 120);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (interiorOpenRef.current) return;
      e.preventDefault();
      autoCenterRef.current = false;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      targetPanXRef.current = clampHorizontalPanX(
        targetPanXRef.current + delta * 0.0042,
        0,
        maxRakeXRef.current
      );
    };

    dom.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      if (dragResetTimerRef.current !== null) {
        window.clearTimeout(dragResetTimerRef.current);
        dragResetTimerRef.current = null;
      }
      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
    };
  }, [gl]);

  // Apply per-instance livery & interior accent colors once using shared Fleet color applicator
  useLayoutEffect(() => {
    applyConsistInstanceColors(layout.slots, {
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
  }, [layout]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(Math.max(rawDelta, 0), 0.05);
    const count = Math.min(MAX_UNITS, layout.slots.length);
    const selIdx = Math.min(count - 1, Math.max(0, selectedUnitRef.current));

    for (let u = 0; u < count; u++) {
      const targetScale = getHorizontalTargetScale(u, selIdx);
      _scales[u] = THREE.MathUtils.damp(_scales[u] ?? 1, targetScale, 8.5, dt);
      _lengthRatios[u] = unitsMeta[u]?.lengthRatioToCoach ?? 1;
    }

    const totalLen = computeHorizontalRakePositions(
      _scales,
      count,
      _posX,
      _lengthRatios,
      HORIZONTAL_EXHIBITION_CAR_HALF_LEN,
      HORIZONTAL_EXHIBITION_GAP
    );
    maxRakeXRef.current = totalLen;

    if (autoCenterRef.current) {
      targetPanXRef.current = _posX[selIdx] ?? 0;
    }

    currentPanXRef.current = THREE.MathUtils.damp(
      currentPanXRef.current,
      targetPanXRef.current,
      8.5,
      dt
    );

    if (interiorOpenRef.current) {
      const selX = _posX[selIdx] ?? 0;
      const selUs = _scales[selIdx] ?? 1;
      const selZStretch = selUs * HORIZONTAL_PROFILE_STRETCH;
      const selSlot = layout.slots[selIdx];
      const controls = orbitControlsRef.current;
      const seatsList = activeSeatsRef.current;
      const selSeatNo = selectedSeatNumberRef.current;
      let activeSeatSpec: SeatSpec | null = seatsList[0] ?? null;
      if (selSeatNo !== null) {
        for (let b = 0; b < seatsList.length; b++) {
          if (seatsList[b]!.seatNumber === selSeatNo) {
            activeSeatSpec = seatsList[b]!;
            break;
          }
        }
      }

      if (isTransitioningInteriorRef.current) {
        if (controls) {
          controls.enabled = false;
        }
        if (seatPovOpenRef.current && activeSeatSpec) {
          computeHorizontalSeatPovPose(
            selX,
            HORIZONTAL_RAKE_STAGE_Y,
            selUs,
            selZStretch,
            Boolean(selSlot?.reverseNose),
            activeSeatSpec,
            _desiredCamPos,
            _desiredLookAt
          );
          if (activeCabinBoundsRef.current) {
            clampHorizontalSeatPovInsideCabin(
              selX,
              HORIZONTAL_RAKE_STAGE_Y,
              selUs,
              selZStretch,
              Boolean(selSlot?.reverseNose),
              activeCabinBoundsRef.current,
              _desiredCamPos,
              _desiredLookAt
            );
          }
        } else {
          computeHorizontalRakeCameraPose(
            selX,
            HORIZONTAL_RAKE_STAGE_Y,
            _desiredCamPos,
            _desiredLookAt,
            true
          );
        }
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredCamPos.x, 9.5, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredCamPos.y, 9.5, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredCamPos.z, 9.5, dt);
        if (controls) {
          controls.target.x = THREE.MathUtils.damp(controls.target.x, _desiredLookAt.x, 10.5, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, _desiredLookAt.y, 10.5, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, _desiredLookAt.z, 10.5, dt);
          camera.lookAt(controls.target);
          if (
            camera.position.distanceToSquared(_desiredCamPos) < 0.00025 &&
            controls.target.distanceToSquared(_desiredLookAt) < 0.00025
          ) {
            camera.position.copy(_desiredCamPos);
            controls.target.copy(_desiredLookAt);
            camera.lookAt(controls.target);
            controls.enabled = true;
            controls.update();
            isTransitioningInteriorRef.current = false;
          }
        }
      } else if (controls) {
        controls.enabled = true;
        if (seatPovOpenRef.current) {
          controls.update();
          if (activeCabinBoundsRef.current) {
            clampHorizontalSeatPovInsideCabin(
              selX,
              HORIZONTAL_RAKE_STAGE_Y,
              selUs,
              selZStretch,
              Boolean(selSlot?.reverseNose),
              activeCabinBoundsRef.current,
              camera.position,
              controls.target
            );
          }
        } else {
          // Clamp free pan/zoom target within the isolated compartment bounds
          controls.target.x = Math.min(
            selX + HORIZONTAL_INTERIOR_ZOOM_BOUNDS.panHalfX,
            Math.max(selX - HORIZONTAL_INTERIOR_ZOOM_BOUNDS.panHalfX, controls.target.x)
          );
          controls.target.y = Math.min(
            HORIZONTAL_RAKE_STAGE_Y + HORIZONTAL_INTERIOR_ZOOM_BOUNDS.maxTargetOffsetY,
            Math.max(
              HORIZONTAL_RAKE_STAGE_Y + HORIZONTAL_INTERIOR_ZOOM_BOUNDS.minTargetOffsetY,
              controls.target.y
            )
          );
          controls.target.z = Math.min(
            HORIZONTAL_INTERIOR_ZOOM_BOUNDS.panHalfZ,
            Math.max(-HORIZONTAL_INTERIOR_ZOOM_BOUNDS.panHalfZ, controls.target.z)
          );
          controls.update();
        }
      }
    } else {
      const panX = currentPanXRef.current;
      computeHorizontalRakeCameraPose(
        panX,
        HORIZONTAL_RAKE_STAGE_Y,
        _desiredCamPos,
        _desiredLookAt,
        false
      );
      camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredCamPos.x, 8.5, dt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredCamPos.y, 8.5, dt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredCamPos.z, 8.5, dt);
      _lookAt.x = THREE.MathUtils.damp(_lookAt.x, _desiredLookAt.x, 9.5, dt);
      _lookAt.y = THREE.MathUtils.damp(_lookAt.y, _desiredLookAt.y, 9.5, dt);
      _lookAt.z = THREE.MathUtils.damp(_lookAt.z, _desiredLookAt.z, 9.5, dt);
      camera.lookAt(_lookAt);
    }

    if (focusPlinthRef.current) {
      const selX = _posX[selIdx] ?? 0;
      const selS = (_scales[selIdx] ?? 1) * (_lengthRatios[selIdx] ?? 1);
      focusPlinthRef.current.position.set(selX, -0.014, 0);
      focusPlinthRef.current.scale.set(selS, 1, _scales[selIdx] ?? 1);
    }

    const bogieMesh = bogieMeshRef.current;
    const locoBogieMesh = locoBogieMeshRef.current;
    const underframeMesh = underframeMeshRef.current;
    const locoUnderframeMesh = locoUnderframeMeshRef.current;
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
    const seatHitMesh = seatHitMeshRef.current;
    const seatHighlightMesh = seatHighlightMeshRef.current;
    const chairCcMesh = chairCcMeshRef.current;
    const chairEcMesh = chairEcMeshRef.current;
    const berth1aMesh = berth1aMeshRef.current;
    const berth2Mesh = berth2MeshRef.current;
    const berth3Mesh = berth3MeshRef.current;
    const berthSlMesh = berthSlMeshRef.current;
    const commuterGsMesh = commuterGsMeshRef.current;
    const stripeMesh = stripeMeshRef.current;
    const roofMesh = roofMeshRef.current;
    const pantoMesh = pantoMeshRef.current;
    const headlightMesh = headlightMeshRef.current;
    const emuHeadlightMesh = emuHeadlightMeshRef.current;

    for (let u = 0; u < count; u++) {
      const slot = layout.slots[u]!;
      const ux = _posX[u] ?? 0;
      const us = _scales[u] ?? 1;

      const hitGroup = unitGroupRefs.current[u];
      if (hitGroup) {
        hitGroup.position.set(ux, 0, 0);
      }
      const hitMesh = hitMeshRefs.current[u];
      if (hitMesh) {
        hitMesh.scale.set(us, us, us * HORIZONTAL_PROFILE_STRETCH * 0.55);
      }

      // Apply lengthwise exhibition stretch on carbody/hardware/interiors; keep wheels & pantograph 1:1 round
      const zStretch = us * HORIZONTAL_PROFILE_STRETCH;
      _dummy.position.set(ux, HORIZONTAL_RAKE_STAGE_Y, 0);
      _dummy.rotation.set(0, slot.reverseNose ? Math.PI / 2 : -Math.PI / 2, 0);
      _dummy.scale.set(us, us, zStretch);
      _dummy.updateMatrix();

      const unitVisible = shouldRenderHorizontalUnit(
        slot.unitIdx,
        selIdx,
        interiorOpenRef.current
      );
      const isEnteredCoach = interiorOpenRef.current && unitVisible;
      const exteriorMatrix = unitVisible && !isEnteredCoach ? _dummy.matrix : _hiddenMatrix;
      const allowInterior = unitVisible && (slot.coachSlSlot !== null || isEnteredCoach);
      const interiorMatrix = allowInterior ? _dummy.matrix : _hiddenMatrix;

      if (slot.bogieSlot !== null && underframeMesh) {
        underframeMesh.setMatrixAt(slot.bogieSlot, exteriorMatrix);
      }
      if (slot.locoBogieSlot !== null && locoUnderframeMesh) {
        locoUnderframeMesh.setMatrixAt(slot.locoBogieSlot, exteriorMatrix);
      }
      if (slot.locoSlot !== null && locoMesh) locoMesh.setMatrixAt(slot.locoSlot, exteriorMatrix);
      if (slot.locoRoofSlot !== null && locoRoofMesh) {
        locoRoofMesh.setMatrixAt(slot.locoRoofSlot, exteriorMatrix);
      }
      if (slot.locoGlassSlot !== null && locoGlassMesh) {
        locoGlassMesh.setMatrixAt(slot.locoGlassSlot, exteriorMatrix);
      }
      if (slot.locoStripeSlot !== null && locoStripeMesh) {
        locoStripeMesh.setMatrixAt(slot.locoStripeSlot, exteriorMatrix);
      }
      if (slot.locoHardwareSlot !== null && locoHardwareMesh) {
        locoHardwareMesh.setMatrixAt(slot.locoHardwareSlot, exteriorMatrix);
      }
      if (slot.locoMarkerSlot !== null && locoMarkerMesh) {
        locoMarkerMesh.setMatrixAt(slot.locoMarkerSlot, exteriorMatrix);
      }
      if (slot.emuNoseSlot !== null && emuMesh) {
        emuMesh.setMatrixAt(slot.emuNoseSlot, exteriorMatrix);
      }
      if (slot.emuNoseStripeSlot !== null && emuStripeMesh) {
        emuStripeMesh.setMatrixAt(slot.emuNoseStripeSlot, exteriorMatrix);
      }
      if (slot.emuWindshieldSlot !== null && emuWindshieldMesh) {
        emuWindshieldMesh.setMatrixAt(slot.emuWindshieldSlot, exteriorMatrix);
      }

      if (slot.coachSlot !== null && coachMesh) coachMesh.setMatrixAt(slot.coachSlot, exteriorMatrix);
      if (slot.coachWindowSlot !== null && coachWindowMesh) {
        coachWindowMesh.setMatrixAt(slot.coachWindowSlot, exteriorMatrix);
      }
      if (slot.coachFrameSlot !== null && coachFrameMesh) {
        coachFrameMesh.setMatrixAt(slot.coachFrameSlot, exteriorMatrix);
      }

      if (slot.coachCurtainSlot !== null && coachCurtainMesh) {
        coachCurtainMesh.setMatrixAt(
          slot.coachCurtainSlot,
          isEnteredCoach ? _hiddenMatrix : interiorMatrix
        );
      }
      if (slot.coach1aSlot !== null && coach1aMesh) {
        coach1aMesh.setMatrixAt(slot.coach1aSlot, exteriorMatrix);
      }
      if (slot.coach1aWindowSlot !== null && coach1aWindowMesh) {
        coach1aWindowMesh.setMatrixAt(slot.coach1aWindowSlot, exteriorMatrix);
      }
      if (slot.coach1aFrameSlot !== null && coach1aFrameMesh) {
        coach1aFrameMesh.setMatrixAt(slot.coach1aFrameSlot, exteriorMatrix);
      }
      if (slot.coach1aCurtainSlot !== null && coach1aCurtainMesh) {
        coach1aCurtainMesh.setMatrixAt(
          slot.coach1aCurtainSlot,
          isEnteredCoach ? _hiddenMatrix : interiorMatrix
        );
      }
      if (slot.coachSlSlot !== null && coachSlMesh) {
        coachSlMesh.setMatrixAt(slot.coachSlSlot, exteriorMatrix);
      }
      if (slot.coachSlWindowSlot !== null && coachSlWindowMesh) {
        coachSlWindowMesh.setMatrixAt(slot.coachSlWindowSlot, exteriorMatrix);
      }
      if (slot.coachSlFrameSlot !== null && coachSlFrameMesh) {
        coachSlFrameMesh.setMatrixAt(slot.coachSlFrameSlot, exteriorMatrix);
      }
      if (slot.emuWindowSlot !== null && emuWindowMesh) {
        emuWindowMesh.setMatrixAt(slot.emuWindowSlot, exteriorMatrix);
      }
      if (slot.emuFrameSlot !== null && emuFrameMesh) {
        emuFrameMesh.setMatrixAt(slot.emuFrameSlot, exteriorMatrix);
      }
      if (slot.coachSkirtSlot !== null && coachSkirtMesh) {
        coachSkirtMesh.setMatrixAt(slot.coachSkirtSlot, exteriorMatrix);
      }
      if (slot.coachBoardSlot !== null && coachBoardMesh) {
        coachBoardMesh.setMatrixAt(slot.coachBoardSlot, exteriorMatrix);
      }
      if (slot.cabinSlot !== null && cabinMesh) {
        cabinMesh.setMatrixAt(slot.cabinSlot, interiorMatrix);
      }
      if (slot.cabinSlot !== null && interiorWindowGlassMesh) {
        interiorWindowGlassMesh.setMatrixAt(slot.cabinSlot, interiorMatrix);
      }
      if (isEnteredCoach && (seatBadgeMesh || seatHitMesh)) {
        const seatsList = activeSeatsRef.current;
        const badgeCount = Math.min(MAX_SEAT_BADGES, seatsList.length);
        const showHitboxes = !seatPovOpenRef.current;
        for (let b = 0; b < badgeCount; b++) {
          const seat = seatsList[b]!;
          if (seatBadgeMesh) {
            const xAspectComp =
              1 /
              Math.hypot(
                Math.cos(seat.badgeRotY),
                Math.sin(seat.badgeRotY) * HORIZONTAL_PROFILE_STRETCH
              );
            _badgePos.set(seat.badgeLocalX, seat.badgeLocalY, seat.badgeLocalZ);
            _badgeEuler.set(seat.badgeRotX, seat.badgeRotY, 0);
            _badgeQuat.setFromEuler(_badgeEuler);
            _badgeScale.set(xAspectComp, 1, 1);
            _badgeLocalMat.compose(_badgePos, _badgeQuat, _badgeScale);
            _badgeWorldMat.multiplyMatrices(_dummy.matrix, _badgeLocalMat);
            seatBadgeMesh.setMatrixAt(b, _badgeWorldMat);
          }
          if (seatHitMesh) {
            if (showHitboxes) {
              _badgePos.set(seat.highlightLocalX, seat.highlightLocalY, seat.localZ);
              _badgeQuat.identity();
              _badgeScale.set(1, 1, 1);
              _badgeLocalMat.compose(_badgePos, _badgeQuat, _badgeScale);
              _badgeWorldMat.multiplyMatrices(_dummy.matrix, _badgeLocalMat);
              seatHitMesh.setMatrixAt(b, _badgeWorldMat);
            } else {
              seatHitMesh.setMatrixAt(b, _hiddenMatrix);
            }
          }
        }
        for (let b = badgeCount; b < MAX_SEAT_BADGES; b++) {
          if (seatBadgeMesh) seatBadgeMesh.setMatrixAt(b, _hiddenMatrix);
          if (seatHitMesh) seatHitMesh.setMatrixAt(b, _hiddenMatrix);
        }
        // Keep InstancedMesh raycast boundingSphere centered on the active stage compartment (Y = 1000)
        if (seatBadgeMesh) {
          if (!seatBadgeMesh.boundingSphere) seatBadgeMesh.boundingSphere = new THREE.Sphere();
          seatBadgeMesh.boundingSphere.center.set(ux, HORIZONTAL_RAKE_STAGE_Y + 0.16, 0);
          seatBadgeMesh.boundingSphere.radius = 2.5;
        }
        if (seatHitMesh) {
          if (!seatHitMesh.boundingSphere) seatHitMesh.boundingSphere = new THREE.Sphere();
          seatHitMesh.boundingSphere.center.set(ux, HORIZONTAL_RAKE_STAGE_Y + 0.16, 0);
          seatHitMesh.boundingSphere.radius = 2.5;
        }
      }
      if (isEnteredCoach && seatHighlightMesh) {
        const selSeatNo = selectedSeatNumberRef.current;
        const seatsList = activeSeatsRef.current;
        let matchedSeat: SeatSpec | null = null;
        if (selSeatNo !== null && !seatPovOpenRef.current) {
          for (let b = 0; b < seatsList.length; b++) {
            if (seatsList[b]!.seatNumber === selSeatNo) {
              matchedSeat = seatsList[b]!;
              break;
            }
          }
        }
        if (matchedSeat) {
          _hlPos
            .set(matchedSeat.highlightLocalX, matchedSeat.highlightLocalY, matchedSeat.localZ)
            .applyMatrix4(_dummy.matrix);
          seatHighlightMesh.position.copy(_hlPos);
          seatHighlightMesh.rotation.copy(_dummy.rotation);
          seatHighlightMesh.scale.set(us, us, zStretch);
          seatHighlightMesh.visible = true;
        } else {
          seatHighlightMesh.visible = false;
        }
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
      if (slot.stripeSlot !== null && stripeMesh) {
        stripeMesh.setMatrixAt(slot.stripeSlot, exteriorMatrix);
      }
      if (slot.roofSlot !== null && roofMesh) {
        roofMesh.setMatrixAt(slot.roofSlot, exteriorMatrix);
      }

      // Unstretched 1:1 matrices for pantographs and circular front/rear bogie trucks
      _dummy.scale.setScalar(us);
      const wheelAndPantoMatrix = (rawMat: THREE.Matrix4) =>
        unitVisible && !isEnteredCoach ? rawMat : _hiddenMatrix;
      if (slot.pantoSlot !== null && pantoMesh) {
        _dummy.position.set(ux, HORIZONTAL_RAKE_STAGE_Y, 0);
        _dummy.updateMatrix();
        pantoMesh.setMatrixAt(slot.pantoSlot, wheelAndPantoMatrix(_dummy.matrix));
      }
      if (slot.bogieSlot !== null && bogieMesh) {
        const bogieOffsetX = 0.132 * COACH_LONGITUDINAL_SCALE * zStretch;
        _dummy.position.set(ux - bogieOffsetX, HORIZONTAL_RAKE_STAGE_Y, 0);
        _dummy.updateMatrix();
        bogieMesh.setMatrixAt(slot.bogieSlot * 2, wheelAndPantoMatrix(_dummy.matrix));
        _dummy.position.set(ux + bogieOffsetX, HORIZONTAL_RAKE_STAGE_Y, 0);
        _dummy.updateMatrix();
        bogieMesh.setMatrixAt(slot.bogieSlot * 2 + 1, wheelAndPantoMatrix(_dummy.matrix));
      }
      if (slot.locoBogieSlot !== null && locoBogieMesh) {
        const locoBogieOffsetX = 0.088 * COACH_LONGITUDINAL_SCALE * zStretch;
        _dummy.position.set(ux - locoBogieOffsetX, HORIZONTAL_RAKE_STAGE_Y, 0);
        _dummy.updateMatrix();
        locoBogieMesh.setMatrixAt(slot.locoBogieSlot * 2, wheelAndPantoMatrix(_dummy.matrix));
        _dummy.position.set(ux + locoBogieOffsetX, HORIZONTAL_RAKE_STAGE_Y, 0);
        _dummy.updateMatrix();
        locoBogieMesh.setMatrixAt(slot.locoBogieSlot * 2 + 1, wheelAndPantoMatrix(_dummy.matrix));
      }

      // Restore stretched matrix for headlights & markers mounted on front/rear aprons
      _dummy.position.set(ux, HORIZONTAL_RAKE_STAGE_Y, 0);
      _dummy.scale.set(us, us, zStretch);
      _dummy.updateMatrix();
      if (slot.headlightSlot !== null && headlightMesh) {
        headlightMesh.setMatrixAt(slot.headlightSlot, exteriorMatrix);
      }
      if (slot.emuHeadlightSlot !== null && emuHeadlightMesh) {
        emuHeadlightMesh.setMatrixAt(slot.emuHeadlightSlot, exteriorMatrix);
      }
    }

    if ((!interiorOpenRef.current || activeSeatsRef.current.length === 0) && seatBadgeMesh) {
      for (let b = 0; b < MAX_SEAT_BADGES; b++) {
        seatBadgeMesh.setMatrixAt(b, _hiddenMatrix);
      }
    }
    if ((!interiorOpenRef.current || seatPovOpenRef.current || activeSeatsRef.current.length === 0) && seatHitMesh) {
      for (let b = 0; b < MAX_SEAT_BADGES; b++) {
        seatHitMesh.setMatrixAt(b, _hiddenMatrix);
      }
    }
    if ((!interiorOpenRef.current || activeSeatsRef.current.length === 0) && seatHighlightMesh) {
      seatHighlightMesh.visible = false;
    }

    if (bogieMesh) bogieMesh.instanceMatrix.needsUpdate = true;
    if (locoBogieMesh) locoBogieMesh.instanceMatrix.needsUpdate = true;
    if (underframeMesh) underframeMesh.instanceMatrix.needsUpdate = true;
    if (locoUnderframeMesh) locoUnderframeMesh.instanceMatrix.needsUpdate = true;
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
    if (seatHitMesh) seatHitMesh.instanceMatrix.needsUpdate = true;
    if (chairCcMesh) chairCcMesh.instanceMatrix.needsUpdate = true;
    if (chairEcMesh) chairEcMesh.instanceMatrix.needsUpdate = true;
    if (berth1aMesh) berth1aMesh.instanceMatrix.needsUpdate = true;
    if (berth2Mesh) berth2Mesh.instanceMatrix.needsUpdate = true;
    if (berth3Mesh) berth3Mesh.instanceMatrix.needsUpdate = true;
    if (berthSlMesh) berthSlMesh.instanceMatrix.needsUpdate = true;
    if (commuterGsMesh) commuterGsMesh.instanceMatrix.needsUpdate = true;
    if (stripeMesh) stripeMesh.instanceMatrix.needsUpdate = true;
    if (roofMesh) roofMesh.instanceMatrix.needsUpdate = true;
    if (pantoMesh) pantoMesh.instanceMatrix.needsUpdate = true;
    if (headlightMesh) headlightMesh.instanceMatrix.needsUpdate = true;
    if (emuHeadlightMesh) emuHeadlightMesh.instanceMatrix.needsUpdate = true;
  });

  const { counts } = layout;

  return (
    <group name="horizontal-rake-explorer">
      {/* Studio Backdrop & Exhibition Plinth at stage Y = 1000 */}
      <group position={[0, HORIZONTAL_RAKE_STAGE_Y, 0]}>
        <ambientLight intensity={interiorOpen ? 0.85 : 0.7} />
        <hemisphereLight args={['#e2e8f0', '#0f172a', interiorOpen ? 0.65 : 0.25]} />
        <directionalLight position={[4, 6, 8]} intensity={1.45} color="#f8fafc" />
        <directionalLight position={[-6, 3, 4]} intensity={0.55} color="#38bdf8" />
        {interiorOpen && (
          <directionalLight position={[-4, 5, -6]} intensity={0.75} color="#e2e8f0" />
        )}

        {interiorOpen && (
          <OrbitControls
            ref={orbitControlsRef}
            makeDefault
            enableRotate
            enableZoom
            enablePan={!seatPovOpen}
            screenSpacePanning
            zoomToCursor={!seatPovOpen}
            enableDamping
            dampingFactor={0.08}
            rotateSpeed={seatPovOpen ? 0.65 : 1}
            zoomSpeed={seatPovOpen ? 0.65 : 1.15}
            panSpeed={0.95}
            minAzimuthAngle={-Infinity}
            maxAzimuthAngle={Infinity}
            minDistance={
              seatPovOpen
                ? HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.minDistance
                : HORIZONTAL_INTERIOR_ZOOM_BOUNDS.minDistance
            }
            maxDistance={
              seatPovOpen
                ? HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.maxDistance
                : HORIZONTAL_INTERIOR_ZOOM_BOUNDS.maxDistance
            }
            minPolarAngle={
              seatPovOpen
                ? HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.minPolarAngle
                : HORIZONTAL_INTERIOR_ZOOM_BOUNDS.minPolarAngle
            }
            maxPolarAngle={
              seatPovOpen
                ? HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.maxPolarAngle
                : HORIZONTAL_INTERIOR_ZOOM_BOUNDS.maxPolarAngle
            }
          />
        )}

        {!interiorOpen && (
          <>
            <mesh
              geometry={stageAssets.geometries.backdropGeo}
              material={stageAssets.materials.backdropMat}
              position={[16, 1.5, -2.4]}
            />
            <mesh
              geometry={stageAssets.geometries.deckGeo}
              material={stageAssets.materials.deckMat}
              position={[16, -0.025, 0]}
            />
            <mesh
              geometry={stageAssets.geometries.railGeo}
              material={stageAssets.materials.railMat}
              position={[16, 0.002, -0.068]}
            />
            <mesh
              geometry={stageAssets.geometries.railGeo}
              material={stageAssets.materials.railMat}
              position={[16, 0.002, 0.068]}
            />
            <mesh
              ref={focusPlinthRef}
              geometry={stageAssets.geometries.focusRingGeo}
              material={stageAssets.materials.focusRingMat}
              position={[0, -0.014, 0]}
            />
          </>
        )}

        {/* Clickable Hitboxes & Compartment Tier Badges (hidden while inside an isolated coach interior) */}
        {!interiorOpen &&
          layout.slots.map((slot) => {
          const meta = unitsMeta[slot.unitIdx];
          const isSelected = slot.unitIdx === selectedUnitIdx;
          const isEntered = isSelected && interiorOpen && Boolean(meta?.isInteractivePassengerCoach);
          const handleUnitClick = () => {
            const wasDrag =
              dragDidMoveRef.current || performance.now() - lastDragEndAtRef.current < 150;
            const res = resolveHorizontalUnitTap(
              slot.unitIdx,
              selectedUnitIdx,
              interiorOpen,
              Boolean(meta?.isInteractivePassengerCoach),
              wasDrag
            );
            if (res.action === 'ENTER_INTERIOR') {
              onEnterInterior?.(res.nextSelectedUnitIdx);
            } else if (res.action === 'SELECT_UNIT') {
              onSelectUnit(res.nextSelectedUnitIdx);
            }
          };

          return (
            <group
              key={`hr-hit-${slot.unitIdx}`}
              ref={(el) => {
                unitGroupRefs.current[slot.unitIdx] = el;
              }}
              onClick={(e) => {
                e.stopPropagation();
                handleUnitClick();
              }}
            >
              <mesh
                ref={(el) => {
                  hitMeshRefs.current[slot.unitIdx] = el;
                }}
                geometry={shared.geometries.hitBoxGeo}
                material={shared.materials.hitBoxMat}
                rotation={[0, -Math.PI / 2, 0]}
              />
              <Html position={[0, -0.095, 0]} center zIndexRange={[20, 0]}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleUnitClick();
                  }}
                  className={`pointer-events-auto flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold shadow-lg transition-all ${
                    isEntered
                      ? 'border-emerald-300 bg-emerald-400 text-slate-950 scale-110'
                      : isSelected
                        ? 'border-amber-300 bg-amber-400 text-slate-950 scale-110'
                        : 'border-slate-700 bg-slate-950/90 text-slate-200 hover:border-sky-400'
                  }`}
                >
                  <span>{meta?.code ?? `U${slot.unitIdx}`}</span>
                  {isEntered ? (
                    <span className="rounded bg-slate-950/20 px-1 text-[9px] text-slate-950">
                      Inside
                    </span>
                  ) : (
                    isSelected &&
                    meta?.isInteractivePassengerCoach && (
                      <span className="rounded bg-slate-950/15 px-1 text-[9px] text-slate-900">
                        Tap inside
                      </span>
                    )
                  )}
                  {meta?.isInteractivePassengerCoach && (
                    <span
                      className={`rounded px-1 text-[9px] ${
                        isSelected
                          ? 'bg-slate-950/20 text-slate-950'
                          : 'bg-slate-800 text-sky-300'
                      }`}
                    >
                      {meta.tierCode}
                    </span>
                  )}
                  {meta && (
                    <span
                      className={`rounded px-1 text-[9px] ${
                        isSelected
                          ? 'bg-slate-950/15 text-slate-900'
                          : 'text-slate-400'
                      }`}
                    >
                      {meta.lengthMeters.toFixed(1)}m
                    </span>
                  )}
                </button>
              </Html>
            </group>
          );
        })}
      </group>

      {/* World-space InstancedMeshes for Full Train Consist */}
      {counts.bogieCount > 0 && (
        <instancedMesh
          key={`hr-bogies-${counts.bogieCount}`}
          ref={bogieMeshRef}
          args={[
            stageAssets.geometries.singleCoachBogieGeo,
            shared.materials.bogieMat,
            counts.bogieCount * 2,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.bogieCount > 0 && (
        <instancedMesh
          key={`hr-underframes-${counts.bogieCount}`}
          ref={underframeMeshRef}
          args={[
            stageAssets.geometries.coachUnderframeGeo,
            shared.materials.bogieMat,
            counts.bogieCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.locoBogieCount > 0 && (
        <instancedMesh
          key={`hr-loco-bogies-${counts.locoBogieCount}`}
          ref={locoBogieMeshRef}
          args={[
            stageAssets.geometries.singleLocoBogieGeo,
            shared.materials.bogieMat,
            counts.locoBogieCount * 2,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.locoBogieCount > 0 && (
        <instancedMesh
          key={`hr-loco-underframes-${counts.locoBogieCount}`}
          ref={locoUnderframeMeshRef}
          args={[
            stageAssets.geometries.locoUnderframeGeo,
            shared.materials.bogieMat,
            counts.locoBogieCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.locoCount > 0 && (
        <instancedMesh
          key={`hr-locos-${counts.locoCount}`}
          ref={locoMeshRef}
          args={[shared.geometries.locoGeo, shared.materials.bodyMat, counts.locoCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoRoofCount > 0 && (
        <instancedMesh
          key={`hr-loco-roofs-${counts.locoRoofCount}`}
          ref={locoRoofMeshRef}
          args={[shared.geometries.locoRoofGeo, shared.materials.roofMat, counts.locoRoofCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoStripeCount > 0 && (
        <instancedMesh
          key={`hr-loco-stripes-${counts.locoStripeCount}`}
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
          key={`hr-loco-glass-${counts.locoGlassCount}`}
          ref={locoGlassMeshRef}
          args={[shared.geometries.locoGlassGeo, shared.materials.windowMat, counts.locoGlassCount]}
          frustumCulled={false}
        />
      )}
      {counts.locoHardwareCount > 0 && (
        <instancedMesh
          key={`hr-loco-hw-${counts.locoHardwareCount}`}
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
          key={`hr-loco-markers-${counts.locoMarkerCount}`}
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
          key={`hr-emu-noses-${counts.emuNoseCount}`}
          ref={emuNoseMeshRef}
          args={[shared.geometries.emuNoseGeo, shared.materials.bodyMat, counts.emuNoseCount]}
          frustumCulled={false}
        />
      )}
      {counts.emuNoseStripeCount > 0 && (
        <instancedMesh
          key={`hr-emu-stripes-${counts.emuNoseStripeCount}`}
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
          key={`hr-emu-wind-${counts.emuWindshieldCount}`}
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
          key={`hr-coaches-${counts.coachCount}`}
          ref={coachMeshRef}
          args={[shared.geometries.coachGeo, shared.materials.bodyMat, counts.coachCount]}
          frustumCulled={false}
        />
      )}
      {counts.coachWindowCount > 0 && (
        <instancedMesh
          key={`hr-coach-win-${counts.coachWindowCount}`}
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
          key={`hr-coach-frame-${counts.coachFrameCount}`}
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
          key={`hr-coach-curtain-${counts.coachCurtainCount}`}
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
          key={`hr-coach-1a-${counts.coach1aCount}`}
          ref={coach1aMeshRef}
          args={[shared.geometries.coach1aGeo, shared.materials.bodyMat, counts.coach1aCount]}
          frustumCulled={false}
        />
      )}
      {counts.coach1aWindowCount > 0 && (
        <instancedMesh
          key={`hr-coach-1a-win-${counts.coach1aWindowCount}`}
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
          key={`hr-coach-1a-frame-${counts.coach1aFrameCount}`}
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
          key={`hr-coach-1a-curtain-${counts.coach1aCurtainCount}`}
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
          key={`hr-coach-sl-${counts.coachSlCount}`}
          ref={coachSlMeshRef}
          args={[shared.geometries.coachSlGeo, shared.materials.bodyMat, counts.coachSlCount]}
          frustumCulled={false}
        />
      )}
      {counts.coachSlWindowCount > 0 && (
        <instancedMesh
          key={`hr-coach-sl-win-${counts.coachSlWindowCount}`}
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
          key={`hr-coach-sl-frame-${counts.coachSlFrameCount}`}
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
          key={`hr-emu-win-${counts.emuWindowCount}`}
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
          key={`hr-emu-frame-${counts.emuFrameCount}`}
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
          key={`hr-coach-skirt-${counts.coachSkirtCount}`}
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
          key={`hr-coach-board-${counts.coachBoardCount}`}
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
          key={`hr-cabins-${counts.cabinCount}`}
          ref={cabinMeshRef}
          args={[shared.geometries.cabinGeo, shared.materials.cabinMat, counts.cabinCount]}
          frustumCulled={false}
        />
      )}
      {counts.cabinCount > 0 && (
        <instancedMesh
          key={`hr-interior-glass-${counts.cabinCount}`}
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
        onClick={(e) => {
          if (!interiorOpenRef.current || e.instanceId === undefined) return;
          e.stopPropagation();
          const wasDrag =
            dragDidMoveRef.current || performance.now() - lastDragEndAtRef.current < 150;
          const seat = activeSeatsRef.current[e.instanceId];
          if (!seat) return;
          const res = resolveHorizontalSeatTap(
            seat.seatNumber,
            selectedSeatNumberRef.current,
            seatPovOpenRef.current,
            wasDrag
          );
          if (res.action === 'ENTER_SEAT_POV') {
            onEnterSeatPov?.(res.nextSelectedSeatNumber);
          } else if (res.action === 'SELECT_SEAT') {
            onSelectSeat?.(res.nextSelectedSeatNumber);
          }
        }}
      />
      <instancedMesh
        ref={seatHitMeshRef}
        args={[shared.geometries.seatHitBoxGeo, shared.materials.hitBoxMat, MAX_SEAT_BADGES]}
        frustumCulled={false}
        onClick={(e) => {
          if (!interiorOpenRef.current || seatPovOpenRef.current || e.instanceId === undefined) {
            return;
          }
          e.stopPropagation();
          const wasDrag =
            dragDidMoveRef.current || performance.now() - lastDragEndAtRef.current < 150;
          const seat = activeSeatsRef.current[e.instanceId];
          if (!seat) return;
          const res = resolveHorizontalSeatTap(
            seat.seatNumber,
            selectedSeatNumberRef.current,
            seatPovOpenRef.current,
            wasDrag
          );
          if (res.action === 'ENTER_SEAT_POV') {
            onEnterSeatPov?.(res.nextSelectedSeatNumber);
          } else if (res.action === 'SELECT_SEAT') {
            onSelectSeat?.(res.nextSelectedSeatNumber);
          }
        }}
      />
      <mesh
        ref={seatHighlightMeshRef}
        geometry={shared.geometries.seatHighlightGeo}
        material={shared.materials.seatHighlightMat}
        visible={false}
        frustumCulled={false}
      />
      {counts.chairCcCount > 0 && (
        <instancedMesh
          key={`hr-chair-cc-${counts.chairCcCount}`}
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
          key={`hr-chair-ec-${counts.chairEcCount}`}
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
          key={`hr-berth-1a-${counts.berth1aCount}`}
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
          key={`hr-berth-2a-${counts.berth2Count}`}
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
          key={`hr-berth-3a-${counts.berth3Count}`}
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
          key={`hr-berth-sl-${counts.berthSlCount}`}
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
          key={`hr-commuter-gs-${counts.commuterGsCount}`}
          ref={commuterGsMeshRef}
          args={[
            shared.geometries.commuterGsInteriorGeo,
            shared.materials.interiorSeatMat,
            counts.commuterGsCount,
          ]}
          frustumCulled={false}
        />
      )}
      {counts.stripeCount > 0 && (
        <instancedMesh
          key={`hr-stripes-${counts.stripeCount}`}
          ref={stripeMeshRef}
          args={[shared.geometries.stripeGeo, shared.materials.stripeMat, counts.stripeCount]}
          frustumCulled={false}
        />
      )}
      {counts.roofCount > 0 && (
        <instancedMesh
          key={`hr-roofs-${counts.roofCount}`}
          ref={roofMeshRef}
          args={[shared.geometries.roofGeo, shared.materials.roofMat, counts.roofCount]}
          frustumCulled={false}
        />
      )}
      {counts.pantoCount > 0 && (
        <instancedMesh
          key={`hr-pantos-${counts.pantoCount}`}
          ref={pantoMeshRef}
          args={[shared.geometries.pantographGeo, shared.materials.pantoMat, counts.pantoCount]}
          frustumCulled={false}
        />
      )}
      {counts.headlightCount > 0 && (
        <instancedMesh
          key={`hr-headlights-${counts.headlightCount}`}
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
          key={`hr-emu-headlights-${counts.emuHeadlightCount}`}
          ref={emuHeadlightMeshRef}
          args={[
            shared.geometries.emuHeadlightGeo,
            shared.materials.headlightMat,
            counts.emuHeadlightCount,
          ]}
          frustumCulled={false}
        />
      )}
    </group>
  );
}
