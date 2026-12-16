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
  CAMERA_FLOOR_CLEARANCE,
  CAMERA_ZOOM_BOUNDS,
  HORIZONTAL_INTERIOR_CAMERA,
  HORIZONTAL_INTERIOR_ZOOM_BOUNDS,
  HORIZONTAL_RAKE_CAMERA,
  HORIZONTAL_SEAT_POV_ZOOM_BOUNDS,
  applyFollowDisplacement,
  buildCorridorFloorSamples,
  clampCameraAboveFloor,
  clampHorizontalSeatPovInsideCabin,
  computeDoubleClickFocusState,
  computeHorizontalRakeCameraPose,
  computeHorizontalSeatPovPose,
  computeSeatPovTargets,
  getHorizontalCabinClearanceBounds,
  sampleLocalFloorY,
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
});
