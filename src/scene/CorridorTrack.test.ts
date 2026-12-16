import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import { buildCorridorCurve, computeStationTrackLayout, sampleRouteAtKm } from '../engine/routeMath';
import type { CorridorDataset } from '../types/railway';
import {
  ASPECT_CODE_DOUBLE_YELLOW,
  ASPECT_CODE_GREEN,
  ASPECT_CODE_RED,
  ASPECT_CODE_YELLOW,
} from '../engine/signaling';
import {
  BENCH_SEAT_PALETTE,
  OHE_WIRE_HEIGHT,
  SIGNAL_LENS_LOCAL_Y,
  computeBenchYawForFacing,
  computeDeckBenchSpecs,
  computeSignalFacingYaw,
  createBlockSignalGeometries,
  createPlatformBenchGeometries,
  pickBenchColorForSlot,
  writeSignalLensColors,
} from './CorridorTrack';

const dataset = rawDataset as CorridorDataset;

describe('CorridorTrack platform benches', () => {
  it('orients bench seat forward (+X) directly toward served tracks on side and island platforms', () => {
    const curve = buildCorridorCurve(dataset.corridor.waypoints);

    // Check wayside station KPN (2 PF: outer side decks at -0.62 and +0.62)
    const kpn = dataset.stations.find((s) => s.code === 'KPN')!;
    const kpnLayout = computeStationTrackLayout(kpn, 362, dataset.stations);
    expect(computeDeckBenchSpecs(kpnLayout, kpnLayout.deckOffsets[0]!)).toEqual([
      { lateralOffset: -0.62 - 0.022, faceSign: 1 },
    ]);
    expect(computeDeckBenchSpecs(kpnLayout, kpnLayout.deckOffsets[1]!)).toEqual([
      { lateralOffset: 0.62 + 0.022, faceSign: -1 },
    ]);

    // Check multi-platform station MAS (12 PF: deck -0.62 is an island between PF 1 and PF 3)
    const mas = dataset.stations.find((s) => s.code === 'MAS')!;
    const masLayout = computeStationTrackLayout(mas, 362, dataset.stations);
    const islandSpecs = computeDeckBenchSpecs(masLayout, -0.62);
    expect(islandSpecs).toHaveLength(2);
    expect(islandSpecs[0]!.faceSign).toBe(-1);
    expect(islandSpecs[1]!.faceSign).toBe(1);

    // Outermost MAS deck (-3.34, only serving PF 11 at -3.00) faces inward (+1)
    const outerLeftDeck = masLayout.deckOffsets[5]!;
    const outerSpecs = computeDeckBenchSpecs(masLayout, outerLeftDeck);
    expect(outerSpecs).toHaveLength(1);
    expect(outerSpecs[0]!.faceSign).toBe(1);

    // Verify local bench forward (+X) matches faceSign * lateral across curved corridor points
    const euler = new THREE.Euler(0, 0, 0);
    const forward = new THREE.Vector3();
    for (const km of [14, 105, 148, 232, 349]) {
      const sample = sampleRouteAtKm(curve, km, 362, 'DOWN', 0);
      for (const faceSign of [-1, 1] as const) {
        const yaw = computeBenchYawForFacing(sample.tangent, faceSign);
        euler.set(0, yaw, 0);
        forward.set(1, 0, 0).applyEuler(euler).normalize();
        const dot =
          forward.x * (sample.lateral.x * faceSign) +
          forward.z * (sample.lateral.z * faceSign);
        expect(dot).toBeGreaterThan(0.9999);
      }
    }
  });

  it('builds contoured 3-seater bench frame & seat geometries seated flush at y=0 and multi-color palette', () => {
    expect(BENCH_SEAT_PALETTE).toEqual(['#f1f5f9', '#9333ea', '#f97316', '#16a34a']);

    const { benchFrameGeo, benchSeatGeo } = createPlatformBenchGeometries();
    const frameBox = benchFrameGeo.boundingBox!;
    const seatBox = benchSeatGeo.boundingBox!;

    expect(benchFrameGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(benchSeatGeo.getAttribute('position').count).toBeGreaterThan(0);

    // Frame legs rest flush on platform surface y=0 without floating or sinking
    expect(Math.abs(frameBox.min.y)).toBeLessThan(0.002);
    // 3-seater width spans ~0.12+ along Z; backrest extends < 0 X, front seat lip > 0 X
    expect(seatBox.max.z - seatBox.min.z).toBeGreaterThan(0.11);
    expect(seatBox.min.x).toBeLessThan(-0.02);
    expect(seatBox.max.x).toBeGreaterThan(0.018);

    benchFrameGeo.dispose();
    benchSeatGeo.dispose();

    // Verify opposite benches across every track & back-to-back island faces always get distinct colors
    for (let sIdx = 0; sIdx < dataset.stations.length; sIdx++) {
      const layout = computeStationTrackLayout(dataset.stations[sIdx]!, 362, dataset.stations);
      const sortedFaces = layout.deckOffsets
        .flatMap((offset) => computeDeckBenchSpecs(layout, offset))
        .sort((a, b) => a.lateralOffset - b.lateralOffset);
      for (let rowIdx = 0; rowIdx < 4; rowIdx++) {
        for (let f = 1; f < sortedFaces.length; f++) {
          expect(pickBenchColorForSlot(sIdx, f, rowIdx)).not.toBe(
            pickBenchColorForSlot(sIdx, f - 1, rowIdx)
          );
        }
      }
    }
  });

  it('builds 4-aspect ABS signal geometries facing approaching UP and DOWN trains and lights correct lenses', () => {
    const curve = buildCorridorCurve(dataset.corridor.waypoints);
    const { signalPostGeo, signalHoodGeo, signalLensGeo } = createBlockSignalGeometries();

    expect(signalPostGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(signalHoodGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(signalLensGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(signalHoodGeo.boundingBox!.max.y).toBeLessThan(OHE_WIRE_HEIGHT);
    expect(SIGNAL_LENS_LOCAL_Y).toHaveLength(4);

    // Facing checks across curved segments: signal front (+Z) points directly toward approaching traffic
    const euler = new THREE.Euler(0, 0, 0);
    const sigForward = new THREE.Vector3();
    for (const km of [25, 110, 148, 250, 320]) {
      const downSample = sampleRouteAtKm(curve, km, 362, 'DOWN', 0);
      const downYaw = computeSignalFacingYaw(downSample.tangent, 'DOWN');
      euler.set(0, downYaw, 0);
      sigForward.set(0, 0, 1).applyEuler(euler).normalize();
      const dotDown =
        sigForward.x * downSample.tangent.x + sigForward.z * downSample.tangent.z;
      expect(dotDown).toBeLessThan(-0.999);

      const upYaw = computeSignalFacingYaw(downSample.tangent, 'UP');
      euler.set(0, upYaw, 0);
      sigForward.set(0, 0, 1).applyEuler(euler).normalize();
      const dotUp =
        sigForward.x * downSample.tangent.x + sigForward.z * downSample.tangent.z;
      expect(dotUp).toBeGreaterThan(0.999);
    }

    // Verify 4-lens instance color mapping for RED / YELLOW / DOUBLE_YELLOW / GREEN
    const lensMesh = new THREE.InstancedMesh(
      signalLensGeo,
      new THREE.MeshBasicMaterial(),
      16
    );
    const c = new THREE.Color();
    const readColor = (idx: number) => {
      lensMesh.getColorAt(idx, c);
      return c;
    };
    const isLitRed = (idx: number) => {
      const col = readColor(idx);
      return col.r > 0.7 && col.g < 0.35;
    };
    const isLitYellow = (idx: number) => {
      const col = readColor(idx);
      return col.r > 0.7 && col.g > 0.5 && col.b < 0.25;
    };
    const isLitGreen = (idx: number) => {
      const col = readColor(idx);
      return col.g > 0.7 && col.r < 0.25;
    };
    const isOff = (idx: number) => {
      const col = readColor(idx);
      return col.r < 0.15 && col.g < 0.15;
    };

    writeSignalLensColors(lensMesh, 0, ASPECT_CODE_RED);
    expect(isLitRed(3)).toBe(true);
    expect(isOff(0)).toBe(true);
    expect(isOff(1)).toBe(true);
    expect(isOff(2)).toBe(true);

    writeSignalLensColors(lensMesh, 1, ASPECT_CODE_YELLOW);
    expect(isLitYellow(4 + 2)).toBe(true);
    expect(isOff(4 + 0)).toBe(true);
    expect(isOff(4 + 1)).toBe(true);
    expect(isOff(4 + 3)).toBe(true);

    writeSignalLensColors(lensMesh, 2, ASPECT_CODE_DOUBLE_YELLOW);
    expect(isLitYellow(8 + 0)).toBe(true);
    expect(isOff(8 + 1)).toBe(true);
    expect(isLitYellow(8 + 2)).toBe(true);
    expect(isOff(8 + 3)).toBe(true);

    writeSignalLensColors(lensMesh, 3, ASPECT_CODE_GREEN);
    expect(isOff(12 + 0)).toBe(true);
    expect(isLitGreen(12 + 1)).toBe(true);
    expect(isOff(12 + 2)).toBe(true);
    expect(isOff(12 + 3)).toBe(true);

    (lensMesh.material as THREE.Material).dispose();
    signalPostGeo.dispose();
    signalHoodGeo.dispose();
    signalLensGeo.dispose();
  });
});
