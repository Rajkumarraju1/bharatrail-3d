import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import {
  COACH_LONGITUDINAL_SCALE,
  HORIZONTAL_PROFILE_STRETCH,
  HORIZONTAL_SELECTED_SCALE,
  LOCOMOTIVE_SCENE_HALF_LEN,
  buildSeatsForCoach,
} from '../engine/coachLayout';
import { buildCorridorCurve } from '../engine/routeMath';
import type { CorridorDataset } from '../types/railway';
import {
  CAMERA_CLIP_PLANES,
  CAMERA_FLOOR_CLEARANCE,
  CAMERA_ZOOM_BOUNDS,
  DOUBLE_TAP_ROTATE_CONFIG,
  HORIZONTAL_INTERIOR_CAMERA,
  HORIZONTAL_INTERIOR_ZOOM_BOUNDS,
  HORIZONTAL_RAKE_CAMERA,
  HORIZONTAL_SEAT_POV_ZOOM_BOUNDS,
  LOOK_AROUND_MOUSE_BUTTONS,
  LOOK_AROUND_TOUCHES,
  MAP_ORBIT_MOUSE_BUTTONS,
  MAP_ORBIT_TOUCHES,
  PAN_INDIA_OVERVIEW_ANCHORS,
  SEAT_POV_MOUSE_BUTTONS,
  SEAT_POV_TOUCHES,
  applyFollowDisplacement,
  buildCorridorFloorSamples,
  clampCameraAboveFloor,
  clampHorizontalSeatPovInsideCabin,
  computeAdaptiveCameraNear,
  computeDoubleClickFocusState,
  computeFollowCameraPose,
  computeHorizontalRakeCameraPose,
  computeHorizontalSeatPovPose,
  computeOverviewCameraAnchors,
  computeSeatPovTargets,
  computeStationCameraAnchors,
  createDoubleTapRotateState,
  getHorizontalCabinClearanceBounds,
  getOrbitControlsInteractionConfig,
  handleDoubleTapRotatePointerDown,
  handleDoubleTapRotatePointerEnd,
  handleDoubleTapRotatePointerMove,
  isMapOrbitMode,
  sampleLocalFloorY,
  toggleDragInteractionMode,
} from './CameraRig';

const dataset = rawDataset as CorridorDataset;

describe('CameraRig zoom bounds, non-fighting follow delta, and double-click focus', () => {
  it('configures safe external close-up zoom bounds, polar cap, and full-map range', () => {
    expect(CAMERA_ZOOM_BOUNDS.minDistance).toBeCloseTo(0.72, 4);
    expect(CAMERA_ZOOM_BOUNDS.maxDistance).toBeGreaterThanOrEqual(14000);
    expect(CAMERA_ZOOM_BOUNDS.maxPolarAngle).toBeCloseTo(Math.PI * 0.485, 5);
    expect(CAMERA_ZOOM_BOUNDS.maxPolarAngle).toBeLessThan(Math.PI * 0.5);
    expect(LOCOMOTIVE_SCENE_HALF_LEN + 0.16).toBeGreaterThan(LOCOMOTIVE_SCENE_HALF_LEN);
  });

  it('prevents camera and target from clipping below local terrain or track embankments', () => {
    const curve = buildCorridorCurve(dataset.corridor.waypoints);
    const floorSamples = buildCorridorFloorSamples(curve, 128);

    // SBC (elevation ~6.88) vs MAS (elevation ~0.04)
    const sbcWp = dataset.corridor.waypoints[0]!;
    const masWp = dataset.corridor.waypoints[dataset.corridor.waypoints.length - 1]!;
    const sbcFloor = sampleLocalFloorY(sbcWp.worldX, sbcWp.worldZ, floorSamples);
    const masFloor = sampleLocalFloorY(masWp.worldX, masWp.worldZ, floorSamples);
    expect(sbcFloor).toBeGreaterThan(6.0);
    expect(masFloor).toBeGreaterThanOrEqual(0.0);
    expect(masFloor).toBeLessThan(0.5);

    const lowCam = new THREE.Vector3(sbcWp.worldX, 2.0, sbcWp.worldZ);
    const lowTarget = new THREE.Vector3(sbcWp.worldX, 1.5, sbcWp.worldZ);
    const didClamp = clampCameraAboveFloor(
      lowCam,
      lowTarget,
      sbcFloor + CAMERA_FLOOR_CLEARANCE.targetOffset,
      sbcFloor + CAMERA_FLOOR_CLEARANCE.cameraOffset
    );
    expect(didClamp).toBe(true);
    expect(lowTarget.y).toBeGreaterThanOrEqual(sbcFloor + CAMERA_FLOOR_CLEARANCE.targetOffset);
    expect(lowCam.y).toBeGreaterThanOrEqual(sbcFloor + CAMERA_FLOOR_CLEARANCE.cameraOffset);
    expect(lowCam.y).toBeGreaterThan(lowTarget.y);

    // Already above ground -> untouched
    expect(
      clampCameraAboveFloor(
        lowCam,
        lowTarget,
        sbcFloor + CAMERA_FLOOR_CLEARANCE.targetOffset,
        sbcFloor + CAMERA_FLOOR_CLEARANCE.cameraOffset
      )
    ).toBe(false);
  });

  it('tracks moving train delta without overwriting user zoom, orbit angle, or pan offset', () => {
    // User orbited closely onto middle coach with pan offset (0, 0.2, -1.8) and zoom offset (1.2, 0.9, -0.8)
    const target = new THREE.Vector3(10, 1.2, -4.8);
    const camera = new THREE.Vector3(11.2, 2.1, -5.6);
    const initialOffset = camera.clone().sub(target);

    const prevTrain = new THREE.Vector3(10, 1.0, -3.0);
    const nextTrain = new THREE.Vector3(14.5, 1.05, -2.4);
    const delta = new THREE.Vector3();

    const applied = applyFollowDisplacement(camera, target, nextTrain, prevTrain, delta);
    expect(applied).toBe(true);
    expect(target.x).toBeCloseTo(14.5, 5);
    expect(target.y).toBeCloseTo(1.25, 5);
    expect(target.z).toBeCloseTo(-4.2, 5);

    const afterOffset = camera.clone().sub(target);
    expect(afterOffset.distanceTo(initialOffset)).toBeLessThan(1e-6);

    // Rejects huge teleports (e.g. cycle wrap) so camera can cleanly re-frame
    const teleportTrain = new THREE.Vector3(-250, 6.8, 4.0);
    expect(applyFollowDisplacement(camera, target, teleportTrain, nextTrain, delta)).toBe(false);
  });

  it('computes smooth double-click focus preserving close offset and pulling closer from far overview', () => {
    const camGoal = new THREE.Vector3();
    const targetGoal = new THREE.Vector3();

    // Close-up pan: keeps exact viewing offset relative to clicked point
    const closeCam = new THREE.Vector3(5, 3, 8);
    const closeTarget = new THREE.Vector3(2, 1, 4);
    const clickedClose = new THREE.Vector3(8, 1.5, 2);
    computeDoubleClickFocusState(closeCam, closeTarget, clickedClose, camGoal, targetGoal);
    expect(targetGoal.distanceTo(clickedClose)).toBeLessThan(1e-6);
    expect(camGoal.clone().sub(targetGoal).distanceTo(closeCam.clone().sub(closeTarget))).toBeLessThan(
      1e-6
    );

    // Far overview double-click: focuses on clicked point and pulls closer along same viewing ray
    const farCam = new THREE.Vector3(0, 220, 320);
    const farTarget = new THREE.Vector3(0, 2, 0);
    const clickedStation = new THREE.Vector3(-120, 4, 25);
    computeDoubleClickFocusState(farCam, farTarget, clickedStation, camGoal, targetGoal);
    expect(targetGoal.distanceTo(clickedStation)).toBeLessThan(1e-6);
    const newDist = camGoal.distanceTo(targetGoal);
    expect(newDist).toBeGreaterThanOrEqual(8);
    expect(newDist).toBeLessThanOrEqual(24.001);

    // Map/terrain double-click with preserveDistance=true: re-centers without lunging forward
    computeDoubleClickFocusState(farCam, farTarget, clickedStation, camGoal, targetGoal, true);
    expect(targetGoal.distanceTo(clickedStation)).toBeLessThan(1e-6);
    expect(camGoal.clone().sub(targetGoal).distanceTo(farCam.clone().sub(farTarget))).toBeLessThan(
      1e-6
    );
  });

  it('computes passenger eye-level Seat POV camera and target safely above local floor clearance', () => {
    const camGoal = new THREE.Vector3();
    const targetGoal = new THREE.Vector3();

    // Seated eye height ~0.314 above MAS floor (0.04), looking out window & gently downward (-0.10)
    const eye = new THREE.Vector3(260, 0.314, -17.5);
    const look = new THREE.Vector3(257.9, 0.214, -15.1);
    computeSeatPovTargets(eye, look, 0.04, camGoal, targetGoal);
    expect(camGoal.distanceTo(eye)).toBeLessThan(1e-6);
    expect(targetGoal.distanceTo(look)).toBeLessThan(1e-6);
    expect(camGoal.y).toBeGreaterThan(targetGoal.y);

    // Artificially low input gets safely clamped above track/ground floor
    computeSeatPovTargets(
      new THREE.Vector3(0, 1.0, 0),
      new THREE.Vector3(2, 0.5, 0),
      3.0,
      camGoal,
      targetGoal
    );
    expect(camGoal.y).toBeGreaterThanOrEqual(3.0 + CAMERA_FLOOR_CLEARANCE.cameraOffset);
    expect(targetGoal.y).toBeGreaterThanOrEqual(3.0 + CAMERA_FLOOR_CLEARANCE.targetOffset);
  });

  it('frames horizontal rake mode in a lengthwise 3/4 side profile and zooms into cutaway interior when opened', () => {
    const camPos = new THREE.Vector3();
    const target = new THREE.Vector3();
    computeHorizontalRakeCameraPose(4.2, 1000, camPos, target);

    const viewDir = target.clone().sub(camPos).normalize();
    // Side distance (-Z) dominates lengthwise X so train runs clearly across screen in 3/4 view
    expect(Math.abs(viewDir.z)).toBeGreaterThan(Math.abs(viewDir.x) * 2);
    expect(camPos.x).toBeLessThan(target.x);
    expect(camPos.y).toBeGreaterThan(target.y);
    expect(target.x).toBeCloseTo(4.2, 5);
    expect(target.y).toBeGreaterThan(1000);

    const interiorCam = new THREE.Vector3();
    const interiorTarget = new THREE.Vector3();
    computeHorizontalRakeCameraPose(4.2, 1000, interiorCam, interiorTarget, true);
    expect(interiorCam.z).toBeCloseTo(HORIZONTAL_INTERIOR_CAMERA.sideDistanceZ, 5);
    expect(interiorCam.z).toBeLessThan(HORIZONTAL_RAKE_CAMERA.sideDistanceZ);
    // Sightline at front cabin edge (z = +0.13) enters cleanly above wainscot (~1000.2056) and below ceiling (~1000.320)
    const frontEdgeY =
      interiorTarget.y + (interiorCam.y - interiorTarget.y) * (0.13 / interiorCam.z);
    expect(frontEdgeY).toBeGreaterThan(1000.206);
    expect(frontEdgeY).toBeLessThan(1000.32);

    // Free zoom, orbit & pan bounds permit close inspection of individual berths/seats across the full coach
    expect(HORIZONTAL_INTERIOR_ZOOM_BOUNDS.minDistance).toBeLessThanOrEqual(0.2);
    expect(HORIZONTAL_INTERIOR_ZOOM_BOUNDS.maxDistance).toBeGreaterThanOrEqual(3.0);
    expect(HORIZONTAL_INTERIOR_ZOOM_BOUNDS.panHalfX).toBeGreaterThanOrEqual(0.9);

    // In-compartment Seat POV places the eye & gaze inside the isolated stage coach (walls/ceiling intact)
    const povCam = new THREE.Vector3();
    const povTarget = new THREE.Vector3();
    const berth1 = buildSeatsForCoach('AC_3_TIER')[0]!;
    const zStretch = HORIZONTAL_SELECTED_SCALE * HORIZONTAL_PROFILE_STRETCH;
    computeHorizontalSeatPovPose(
      4.2,
      1000,
      HORIZONTAL_SELECTED_SCALE,
      zStretch,
      false,
      berth1,
      povCam,
      povTarget
    );
    expect(Math.abs(povCam.x - 4.2)).toBeLessThan(0.18 * COACH_LONGITUDINAL_SCALE * zStretch);
    expect(povCam.y).toBeGreaterThan(1000 + 0.14);
    expect(povCam.y).toBeLessThan(1000 + 0.232 * HORIZONTAL_SELECTED_SCALE);
    expect(Math.abs(povCam.z)).toBeLessThan(0.09 * HORIZONTAL_SELECTED_SCALE);
    expect(povCam.distanceTo(povTarget)).toBeGreaterThan(0.04);
    expect(povCam.distanceTo(povTarget)).toBeLessThan(HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.maxDistance);
    expect(HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.minDistance).toBeLessThanOrEqual(0.05);

    // Verify EVERY single berth/seat (including #7 LB in H1) stays strictly within interior cabin bounds & zoom limits
    for (const cls of [
      'CHAIR_CAR',
      'EXEC_CHAIR',
      'FIRST_AC',
      'AC_2_TIER',
      'AC_3_TIER',
      'SLEEPER_SL',
      'PASSENGER_GS',
      'BULLET_HS',
    ] as const) {
      for (const sampleSeat of buildSeatsForCoach(cls)) {
        computeHorizontalSeatPovPose(
          4.2,
          1000,
          HORIZONTAL_SELECTED_SCALE,
          zStretch,
          false,
          sampleSeat,
          povCam,
          povTarget
        );
        const bounds = getHorizontalCabinClearanceBounds(cls, sampleSeat);
        const preCam = povCam.clone();
        const preTarget = povTarget.clone();
        clampHorizontalSeatPovInsideCabin(
          4.2,
          1000,
          HORIZONTAL_SELECTED_SCALE,
          zStretch,
          false,
          bounds,
          povCam,
          povTarget
        );
        // Initial poses never clip any cabin wall, partition, floor, or ceiling
        expect(povCam.distanceTo(preCam)).toBeLessThan(1e-6);
        expect(povTarget.distanceTo(preTarget)).toBeLessThan(1e-6);
        const dist = povCam.distanceTo(povTarget);
        expect(dist).toBeGreaterThanOrEqual(HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.minDistance);
        expect(dist).toBeLessThanOrEqual(HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.maxDistance);

        // Full 360° left & right azimuth look-around stays 100% clear of left (-X) and right (+X) walls
        for (let step = 0; step < 16; step++) {
          const theta = (step / 16) * Math.PI * 2;
          const orbitedCam = new THREE.Vector3(
            povTarget.x + Math.cos(theta) * dist,
            povCam.y,
            povTarget.z + Math.sin(theta) * dist
          );
          const beforeOrbited = orbitedCam.clone();
          const testTarget = povTarget.clone();
          clampHorizontalSeatPovInsideCabin(
            4.2,
            1000,
            HORIZONTAL_SELECTED_SCALE,
            zStretch,
            false,
            bounds,
            orbitedCam,
            testTarget
          );
          expect(orbitedCam.distanceTo(beforeOrbited)).toBeLessThan(1e-6);
        }
      }
    }

    // Extreme zoom/orbit probes on #7 LB (H1) get clamped back cleanly inside its enclosed coupe walls & ceiling
    const h1Berth7 = buildSeatsForCoach('FIRST_AC').find((s) => s.seatNumber === 7)!;
    expect(h1Berth7.shortLabel).toBe('7LB');
    const h1Bounds = getHorizontalCabinClearanceBounds('FIRST_AC', h1Berth7);
    const outCam = new THREE.Vector3(4.2 + 2.0, 1000 + 0.5, -0.4);
    const outTarget = new THREE.Vector3(4.2 - 2.0, 1000 + 0.02, 0.35);
    clampHorizontalSeatPovInsideCabin(
      4.2,
      1000,
      HORIZONTAL_SELECTED_SCALE,
      zStretch,
      false,
      h1Bounds,
      outCam,
      outTarget
    );
    expect(outCam.y).toBeLessThanOrEqual(1000 + h1Bounds.maxLocalY * HORIZONTAL_SELECTED_SCALE + 1e-6);
    expect(outTarget.y).toBeGreaterThanOrEqual(1000 + h1Bounds.minLocalY * HORIZONTAL_SELECTED_SCALE - 1e-6);
    expect(outCam.z).toBeGreaterThanOrEqual(h1Bounds.minLocalX * HORIZONTAL_SELECTED_SCALE - 1e-6);
    expect(outCam.z).toBeLessThanOrEqual(h1Bounds.maxLocalX * HORIZONTAL_SELECTED_SCALE + 1e-6);
    expect(outCam.distanceTo(outTarget)).toBeGreaterThanOrEqual(
      HORIZONTAL_SEAT_POV_ZOOM_BOUNDS.minDistance - 1e-5
    );

    // SL (#22 UB) stays strictly clear of solid SL bay partition blocks even under extreme zoom/pan
    const slBerth22 = buildSeatsForCoach('SLEEPER_SL').find((s) => s.seatNumber === 22)!;
    expect(slBerth22.shortLabel).toBe('22UB');
    const slBounds = getHorizontalCabinClearanceBounds('SLEEPER_SL', slBerth22);
    const outSlCam = new THREE.Vector3(4.2 - 1.5, 1000 + 0.45, -0.3);
    const outSlTarget = new THREE.Vector3(4.2 + 1.5, 1000 + 0.01, 0.3);
    clampHorizontalSeatPovInsideCabin(
      4.2,
      1000,
      HORIZONTAL_SELECTED_SCALE,
      zStretch,
      false,
      slBounds,
      outSlCam,
      outSlTarget
    );
    expect(outSlCam.x).toBeGreaterThanOrEqual(4.2 - slBounds.maxLocalZ * zStretch - 1e-6);
    expect(outSlCam.x).toBeLessThanOrEqual(4.2 - slBounds.minLocalZ * zStretch + 1e-6);
    expect(outSlCam.y).toBeLessThanOrEqual(1000 + slBounds.maxLocalY * HORIZONTAL_SELECTED_SCALE + 1e-6);
  });

  it('maps OVERVIEW, STATION, and FOLLOW to Google Maps left-drag ground pan while keeping SEAT_POV rotate and CAB disabled', () => {
    for (const mapMode of ['OVERVIEW', 'STATION', 'FOLLOW'] as const) {
      const cfg = getOrbitControlsInteractionConfig(mapMode);
      expect(cfg.enabled).toBe(true);
      expect(cfg.screenSpacePanning).toBe(false);
      expect(cfg.mouseButtons).toBe(MAP_ORBIT_MOUSE_BUTTONS);
      expect(cfg.touches).toBe(MAP_ORBIT_TOUCHES);
      expect(cfg.mouseButtons.LEFT).toBe(THREE.MOUSE.PAN);
      expect(cfg.mouseButtons.MIDDLE).toBe(THREE.MOUSE.DOLLY);
      expect(cfg.mouseButtons.RIGHT).toBe(THREE.MOUSE.ROTATE);
      expect(cfg.touches.ONE).toBe(THREE.TOUCH.PAN);
      expect(cfg.touches.TWO).toBe(THREE.TOUCH.DOLLY_ROTATE);
    }

    const seatCfg = getOrbitControlsInteractionConfig('SEAT_POV');
    expect(seatCfg.enabled).toBe(true);
    expect(seatCfg.screenSpacePanning).toBe(true);
    expect(seatCfg.mouseButtons).toBe(SEAT_POV_MOUSE_BUTTONS);
    expect(seatCfg.touches).toBe(SEAT_POV_TOUCHES);
    expect(seatCfg.mouseButtons.LEFT).toBe(THREE.MOUSE.ROTATE);
    expect(seatCfg.mouseButtons.RIGHT).toBe(THREE.MOUSE.PAN);
    expect(seatCfg.touches.ONE).toBe(THREE.TOUCH.ROTATE);
    expect(seatCfg.touches.TWO).toBe(THREE.TOUCH.DOLLY_PAN);

    const cabCfg = getOrbitControlsInteractionConfig('CAB');
    expect(cabCfg.enabled).toBe(false);
  });

  it('switches OVERVIEW, STATION, and FOLLOW between Pan and Look Around without affecting SEAT_POV or CAB', () => {
    expect(toggleDragInteractionMode('PAN')).toBe('LOOK_AROUND');
    expect(toggleDragInteractionMode('LOOK_AROUND')).toBe('PAN');

    for (const mapMode of ['OVERVIEW', 'STATION', 'FOLLOW'] as const) {
      expect(isMapOrbitMode(mapMode)).toBe(true);
      const lookCfg = getOrbitControlsInteractionConfig(mapMode, 'LOOK_AROUND');
      expect(lookCfg.enabled).toBe(true);
      expect(lookCfg.screenSpacePanning).toBe(true);
      expect(lookCfg.mouseButtons).toBe(LOOK_AROUND_MOUSE_BUTTONS);
      expect(lookCfg.touches).toBe(LOOK_AROUND_TOUCHES);
      expect(lookCfg.mouseButtons.LEFT).toBe(THREE.MOUSE.ROTATE);
      expect(lookCfg.mouseButtons.RIGHT).toBe(THREE.MOUSE.PAN);
      expect(lookCfg.mouseButtons.MIDDLE).toBe(THREE.MOUSE.DOLLY);
      expect(lookCfg.touches.ONE).toBe(THREE.TOUCH.ROTATE);
      expect(lookCfg.touches.TWO).toBe(THREE.TOUCH.DOLLY_PAN);
    }

    expect(isMapOrbitMode('SEAT_POV')).toBe(false);
    expect(isMapOrbitMode('CAB')).toBe(false);

    // SEAT_POV remains unaffected regardless of dragMode
    const seatPanCfg = getOrbitControlsInteractionConfig('SEAT_POV', 'PAN');
    const seatLookCfg = getOrbitControlsInteractionConfig('SEAT_POV', 'LOOK_AROUND');
    expect(seatPanCfg.mouseButtons).toBe(SEAT_POV_MOUSE_BUTTONS);
    expect(seatLookCfg.mouseButtons).toBe(SEAT_POV_MOUSE_BUTTONS);
    expect(seatPanCfg.screenSpacePanning).toBe(true);

    // CAB remains disabled regardless of dragMode
    expect(getOrbitControlsInteractionConfig('CAB', 'PAN').enabled).toBe(false);
    expect(getOrbitControlsInteractionConfig('CAB', 'LOOK_AROUND').enabled).toBe(false);
  });

  it('activates temporary Rotate on double-tap + hold-and-drag across OVERVIEW / STATION / FOLLOW and restores prior mode on release', () => {
    const state = createDoubleTapRotateState();

    // Tap 1 down & quick release -> AWAITING_SECOND (no temp rotate yet)
    expect(
      handleDoubleTapRotatePointerDown(state, 'STATION', 1, 0, true, 240, 300, 1000).activateTempRotate
    ).toBe(false);
    expect(state.phase).toBe('FIRST_DOWN');
    expect(
      handleDoubleTapRotatePointerEnd(state, 1, 241, 301, 1060).restorePriorMode
    ).toBe(false);
    expect(state.phase).toBe('AWAITING_SECOND');

    // Tap 2 press within window -> arms temp rotate synchronously before OrbitControls latches
    expect(
      handleDoubleTapRotatePointerDown(state, 'STATION', 1, 0, true, 246, 305, 1180).activateTempRotate
    ).toBe(true);
    expect(state.phase).toBe('HOLD_SECOND');

    // Hold + drag > threshold -> transitions into ROTATING and suppresses stray dblclick on release
    expect(
      handleDoubleTapRotatePointerMove(state, 1, 270, 315).transitionedToRotating
    ).toBe(true);
    expect(state.phase).toBe('ROTATING');
    expect(
      handleDoubleTapRotatePointerEnd(state, 1, 270, 315, 1450).restorePriorMode
    ).toBe(true);
    expect(state.phase).toBe('IDLE');
    expect(state.suppressFocusUntilMs).toBe(
      1450 + DOUBLE_TAP_ROTATE_CONFIG.suppressPostDragFocusMs
    );

    // Quick double-tap without drag -> restores prior mode AND allows focus/re-center immediately
    const quickState = createDoubleTapRotateState();
    handleDoubleTapRotatePointerDown(quickState, 'OVERVIEW', 2, 0, true, 100, 100, 2000);
    handleDoubleTapRotatePointerEnd(quickState, 2, 101, 100, 2050);
    expect(
      handleDoubleTapRotatePointerDown(quickState, 'OVERVIEW', 2, 0, true, 102, 101, 2170).activateTempRotate
    ).toBe(true);
    expect(
      handleDoubleTapRotatePointerMove(quickState, 2, 103, 102).transitionedToRotating
    ).toBe(false);
    expect(
      handleDoubleTapRotatePointerEnd(quickState, 2, 103, 102, 2220).restorePriorMode
    ).toBe(true);
    expect(quickState.suppressFocusUntilMs).toBe(0);

    // Normal single pan drag -> never arms AWAITING_SECOND or temp rotate
    const panState = createDoubleTapRotateState();
    handleDoubleTapRotatePointerDown(panState, 'FOLLOW', 3, 0, true, 50, 50, 3000);
    handleDoubleTapRotatePointerMove(panState, 3, 95, 55);
    handleDoubleTapRotatePointerEnd(panState, 3, 95, 55, 3120);
    expect(panState.phase).toBe('IDLE');
    expect(
      handleDoubleTapRotatePointerDown(panState, 'FOLLOW', 3, 0, true, 96, 56, 3200).activateTempRotate
    ).toBe(false);

    // SEAT_POV & CAB remain excluded from tap-tap-rotate state transitions
    const excludedState = createDoubleTapRotateState();
    expect(
      handleDoubleTapRotatePointerDown(excludedState, 'SEAT_POV', 4, 0, true, 200, 200, 4000).activateTempRotate
    ).toBe(false);
    expect(excludedState.phase).toBe('IDLE');
    expect(
      handleDoubleTapRotatePointerDown(excludedState, 'CAB', 4, 0, true, 200, 200, 4020).activateTempRotate
    ).toBe(false);
  });

  it('scales camera near plane smoothly for high-altitude depth stability while preserving close-up near clip', () => {
    expect(computeAdaptiveCameraNear('CAB', 1000, false)).toBe(CAMERA_CLIP_PLANES.closeNear);
    expect(computeAdaptiveCameraNear('SEAT_POV', 1000, false)).toBe(CAMERA_CLIP_PLANES.closeNear);
    expect(computeAdaptiveCameraNear('OVERVIEW', 5000, true)).toBe(CAMERA_CLIP_PLANES.closeNear);

    expect(computeAdaptiveCameraNear('STATION', 1.5, false)).toBe(CAMERA_CLIP_PLANES.minMapNear);
    const panIndiaNear = computeAdaptiveCameraNear('OVERVIEW', 9000, false);
    expect(panIndiaNear).toBe(CAMERA_CLIP_PLANES.maxMapNear);
    expect(CAMERA_CLIP_PLANES.far / panIndiaNear).toBeLessThan(2000);
  });

  it('computes calm pan-India overview anchors on landing and frames both legs for 1-transfer corridors', () => {
    const landingAnchors = computeOverviewCameraAnchors(dataset.corridor.waypoints, true);
    expect(landingAnchors.target.toArray()).toEqual([...PAN_INDIA_OVERVIEW_ANCHORS.target]);
    expect(landingAnchors.position.toArray()).toEqual([...PAN_INDIA_OVERVIEW_ANCHORS.position]);
    expect(
      landingAnchors.position.distanceTo(landingAnchors.target)
    ).toBeLessThan(CAMERA_ZOOM_BOUNDS.maxDistance);

    const singleCorridor = computeOverviewCameraAnchors(dataset.corridor.waypoints, false);
    const farSecondaryWaypoints = [
      { lat: 15.2683, lng: 73.9693, elevationM: 12, worldX: -2200, worldY: 0.2, worldZ: -1000 },
      { lat: 15.3982, lng: 73.87, elevationM: 10, worldX: -2250, worldY: 0.2, worldZ: -1060 },
    ];
    const dualCorridor = computeOverviewCameraAnchors(
      dataset.corridor.waypoints,
      false,
      farSecondaryWaypoints
    );
    expect(dualCorridor.position.y).toBeGreaterThan(singleCorridor.position.y);
    expect(dualCorridor.target.x).toBeLessThan(singleCorridor.target.x);
  });

  it('frames FOLLOW mode at close-medium tracking scale and scales STATION framing cleanly by platform count', () => {
    const camPos = new THREE.Vector3();
    const lookTarget = new THREE.Vector3();
    computeFollowCameraPose(
      {
        position: new THREE.Vector3(100, 1.0, -50),
        tangent: new THREE.Vector3(1, 0, 0),
        lateral: new THREE.Vector3(0, 0, 1),
      },
      camPos,
      lookTarget
    );
    const followDist = camPos.distanceTo(lookTarget);
    // Close-medium railfan framing (~3.9 wu) so consists on long stitched corridors stay readable
    expect(followDist).toBeGreaterThanOrEqual(3.2);
    expect(followDist).toBeLessThanOrEqual(4.8);
    expect(camPos.y).toBeGreaterThan(lookTarget.y);
    // Aim centered slightly behind locomotive nose onto lead coaches
    expect(lookTarget.x).toBeLessThan(100);

    // Wayside 2-PF station (e.g. BAU / MKP) frames closer than a large 12-PF terminus (MAS)
    const wayside = computeStationCameraAnchors(
      new THREE.Vector3(20, 0.5, -10),
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 0, 1),
      2
    );
    const terminus = computeStationCameraAnchors(
      new THREE.Vector3(20, 0.5, -10),
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 0, 1),
      12
    );
    const waysideDist = wayside.position.distanceTo(wayside.target);
    const terminusDist = terminus.position.distanceTo(terminus.target);
    expect(waysideDist).toBeGreaterThanOrEqual(5.0);
    expect(waysideDist).toBeLessThan(6.5);
    expect(terminusDist).toBeGreaterThan(waysideDist + 3.0);
    expect(terminusDist).toBeLessThanOrEqual(10.5);
  });
});
