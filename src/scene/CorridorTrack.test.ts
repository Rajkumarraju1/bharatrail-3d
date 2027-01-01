import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { isLatLngInsideIndiaMainland } from './IndiaMap';
import {
  buildStitchedDatasetFromPlan,
  resolveStitchPlanForTrain,
} from '../engine/trainSearch';
import tvcnQlnRaw from '../../public/data/corridors/tvcn-qln.json';
import kyjQlnTvcRaw from '../../public/data/corridors/kyj-qln-tvc.json';
import ersAllpKyjRaw from '../../public/data/corridors/ers-allp-kyj.json';
import tcrAwyErsRaw from '../../public/data/corridors/tcr-awy-ers.json';
import pgtSrrTcrRaw from '../../public/data/corridors/pgt-srr-tcr.json';
import wkiOtpPgtRaw from '../../public/data/corridors/wki-otp-pgt.json';
import tvcMasRaw from '../../public/data/corridors/tvc-mas.json';
import masGdrRaw from '../../public/data/corridors/mas-gdr.json';
import gdrOglRaw from '../../public/data/corridors/gdr-ogl.json';
import oglBzaRaw from '../../public/data/corridors/ogl-bza.json';
import hybVskpRaw from '../../public/data/corridors/hyb-vskp.json';
import kzjKmtDkjRaw from '../../public/data/corridors/kzj-kmt-dkj.json';
import kzjRdmSkzrRaw from '../../public/data/corridors/kzj-rdm-skzr.json';
import ngpHybRaw from '../../public/data/corridors/ngp-hyb.json';
import wrCdBpqRaw from '../../public/data/corridors/wr-cd-bpq.json';
import bplBzuNgpRaw from '../../public/data/corridors/bpl-bzu-ngp.json';
import bplBinaVgljRaw from '../../public/data/corridors/bpl-bina-vglj.json';
import vgljOraiCnbRaw from '../../public/data/corridors/vglj-orai-cnb.json';
import cnbLkoBbkGdRaw from '../../public/data/corridors/cnb-lko-bbk-gd.json';
import lkoHjpRaw from '../../public/data/corridors/lko-hjp.json';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import ghyAgtlRaw from '../../public/data/corridors/ghy-agtl.json';
import masCbeRaw from '../../public/data/corridors/mas-cbe.json';
import sbcTkAskRaw from '../../public/data/corridors/sbc-tk-ask.json';
import ublBgmRaw from '../../public/data/corridors/ubl-bgm.json';
import {
  GEO_ORIGIN_LAT,
  GEO_ORIGIN_LNG,
  KM_PER_WORLD_UNIT,
  PLATFORM_DECK_WIDTH,
  WORLD_UNITS_PER_DEG_LAT,
  WORLD_UNITS_PER_DEG_LNG,
  buildCorridorCurve,
  computeStationTrackLayout,
  isKmInIntervals,
  sampleRouteAtKm,
} from '../engine/routeMath';
import type { CorridorDataset, Station } from '../types/railway';
import {
  ASPECT_CODE_DOUBLE_YELLOW,
  ASPECT_CODE_GREEN,
  ASPECT_CODE_RED,
  ASPECT_CODE_YELLOW,
} from '../engine/signaling';
import {
  BENCH_SEAT_PALETTE,
  FOB_STAIR_SPEC,
  HIGHLIGHT_RIBBON_CONFIG,
  MACRO_MAP_ZOOM_ALTITUDE,
  MACRO_MAP_ZOOM_HYSTERESIS,
  OHE_WIRE_HEIGHT,
  SIGNAL_LENS_LOCAL_Y,
  TRACK_SURFACE_SPEC,
  buildCorridorTrackSceneData,
  buildOhePortalMatrices,
  computeBenchYawForFacing,
  computeCorridorOverlayState,
  computeDeckBenchSpecs,
  computeHighlightedBeaconScale,
  computeMacroHighlightFade,
  computeMainlineSleeperActiveSpanKm,
  computeMultiPlatformCrossoverSegments,
  computeNextMacroZoomState,
  computeSignalFacingYaw,
  computeStationFobPlacement,
  computeTrackRenderBudgets,
  createBlockSignalGeometries,
  createHighlightRibbonMaterials,
  createPlatformBenchGeometries,
  dedupeStationsByCode,
  forEachMainlineSleeperMatrix,
  pickBenchColorForSlot,
  selectActiveLodStationCodes,
  selectMacroStopCodesForLabels,
  writeSignalLensColors,
  LONG_CORRIDOR_LOD_STATION_THRESHOLD,
} from './CorridorTrack';
import { computeAdaptiveCameraNear } from './CameraRig';

const dataset = rawDataset as CorridorDataset;
const ghyAgtlDataset = ghyAgtlRaw as CorridorDataset;
const masCbeDataset = masCbeRaw as CorridorDataset;
const sbcTkAskDataset = sbcTkAskRaw as CorridorDataset;
const ublBgmDataset = ublBgmRaw as CorridorDataset;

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

  it('centers station FOBs and staircases accurately over asymmetric multi-platform outer decks', () => {
    const curve = buildCorridorCurve(dataset.corridor.waypoints);
    const kpd = dataset.stations.find((s) => s.code === 'KPD')!; // 5 PF: left decks [-0.62, -1.30, -1.98], right [+0.62, +1.30]
    const kpdLayout = computeStationTrackLayout(kpd, 362, dataset.stations);
    const sample = sampleRouteAtKm(curve, kpd.distanceKm, 362, 'DOWN', 0);
    const yaw = Math.atan2(sample.tangent.x, sample.tangent.z);

    // Verify local bench / FOB stair alignment and centered pin anchoring across KPD (5 PF) and BPB (6 PF)
    const fob = computeStationFobPlacement(kpdLayout.deckOffsets, 1);
    expect(fob.maxLeftDeckAbs).toBeCloseTo(1.98, 4);
    expect(fob.maxRightDeckAbs).toBeCloseTo(1.3, 4);
    expect(fob.fobCenterOffset).toBeCloseTo((1.98 - 1.3) * 0.5, 5);
    expect(fob.pinOffset).toBeCloseTo(fob.fobCenterOffset, 5);
    expect(fob.fobSpan).toBeGreaterThanOrEqual(
      fob.maxLeftDeckAbs + fob.maxRightDeckAbs + PLATFORM_DECK_WIDTH
    );

    const bpb = ghyAgtlDataset.stations.find((s) => s.code === 'BPB')!;
    const bpbLayout = computeStationTrackLayout(
      bpb,
      ghyAgtlDataset.corridor.totalDistanceKm,
      ghyAgtlDataset.stations
    );
    const bpbFob = computeStationFobPlacement(bpbLayout.deckOffsets, 1);
    expect(bpbFob.maxLeftDeckAbs).toBeCloseTo(1.98, 4);
    expect(bpbFob.maxRightDeckAbs).toBeCloseTo(1.98, 4);
    expect(bpbFob.fobCenterOffset).toBeCloseTo(0, 5);
    expect(bpbFob.pinOffset).toBeCloseTo(0, 5);
    expect(bpbFob.fobSpan).toBeGreaterThanOrEqual(
      bpbFob.maxLeftDeckAbs + bpbFob.maxRightDeckAbs + PLATFORM_DECK_WIDTH
    );

    // Verify both FOB stair endpoints meet the FOB deck edge and outer platform top surface (y=0.17) cleanly
    const halfStair = FOB_STAIR_SPEC.length * 0.5;
    const leftTopEnd = new THREE.Vector3(0, 0, -halfStair)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), FOB_STAIR_SPEC.pitchRad)
      .add(new THREE.Vector3(0, FOB_STAIR_SPEC.fobCenterY + FOB_STAIR_SPEC.localY, FOB_STAIR_SPEC.localZ));
    const leftBotEnd = new THREE.Vector3(0, 0, halfStair)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), FOB_STAIR_SPEC.pitchRad)
      .add(new THREE.Vector3(0, FOB_STAIR_SPEC.fobCenterY + FOB_STAIR_SPEC.localY, FOB_STAIR_SPEC.localZ));
    expect(leftTopEnd.y).toBeCloseTo(0.96, 4);
    expect(leftTopEnd.z).toBeCloseTo(0.1, 4);
    expect(leftBotEnd.y).toBeCloseTo(0.165, 4);
    expect(leftBotEnd.z).toBeCloseTo(0.98, 4);

    const rightTopEnd = new THREE.Vector3(0, 0, halfStair)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), -FOB_STAIR_SPEC.pitchRad)
      .add(new THREE.Vector3(0, FOB_STAIR_SPEC.fobCenterY + FOB_STAIR_SPEC.localY, -FOB_STAIR_SPEC.localZ));
    const rightBotEnd = new THREE.Vector3(0, 0, -halfStair)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), -FOB_STAIR_SPEC.pitchRad)
      .add(new THREE.Vector3(0, FOB_STAIR_SPEC.fobCenterY + FOB_STAIR_SPEC.localY, -FOB_STAIR_SPEC.localZ));
    expect(rightTopEnd.y).toBeCloseTo(0.96, 4);
    expect(rightTopEnd.z).toBeCloseTo(-0.1, 4);
    expect(rightBotEnd.y).toBeCloseTo(0.165, 4);
    expect(rightBotEnd.z).toBeCloseTo(-0.98, 4);

    // Check BPB (GHY-AGTL 347 km) world-space transform & landing onto curved outer platform decks
    const bpbCurve = buildCorridorCurve(ghyAgtlDataset.corridor.waypoints);
    const bpbSample = sampleRouteAtKm(
      bpbCurve,
      bpb.distanceKm,
      ghyAgtlDataset.corridor.totalDistanceKm,
      'DOWN',
      0
    );
    const bpbYaw = Math.atan2(bpbSample.tangent.x, bpbSample.tangent.z);
    const bpbStationOrigin = new THREE.Vector3(
      bpbSample.position.x,
      bpbSample.position.y,
      bpbSample.position.z
    );
    const leftBotWorld = new THREE.Vector3(
      bpbFob.fobCenterOffset + bpbFob.leftStairLocalX,
      FOB_STAIR_SPEC.bottomAnchorY,
      FOB_STAIR_SPEC.bottomLandingZ
    )
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), bpbYaw)
      .add(bpbStationOrigin);
    const rightBotWorld = new THREE.Vector3(
      bpbFob.fobCenterOffset + bpbFob.rightStairLocalX,
      FOB_STAIR_SPEC.bottomAnchorY,
      -FOB_STAIR_SPEC.bottomLandingZ
    )
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), bpbYaw)
      .add(bpbStationOrigin);

    const bpbLeftDeckSample = sampleRouteAtKm(
      bpbCurve,
      bpb.distanceKm + FOB_STAIR_SPEC.bottomLandingZ * KM_PER_WORLD_UNIT,
      ghyAgtlDataset.corridor.totalDistanceKm,
      'DOWN',
      bpbFob.maxLeftDeckAbs
    );
    const bpbRightDeckSample = sampleRouteAtKm(
      bpbCurve,
      bpb.distanceKm - FOB_STAIR_SPEC.bottomLandingZ * KM_PER_WORLD_UNIT,
      ghyAgtlDataset.corridor.totalDistanceKm,
      'DOWN',
      -bpbFob.maxRightDeckAbs
    );

    const leftDeckTopY = bpbLeftDeckSample.position.y + 0.17;
    const rightDeckTopY = bpbRightDeckSample.position.y + 0.17;
    expect(Math.hypot(leftBotWorld.x - bpbLeftDeckSample.position.x, leftBotWorld.z - bpbLeftDeckSample.position.z)).toBeLessThan(
      PLATFORM_DECK_WIDTH * 0.5
    );
    expect(Math.hypot(rightBotWorld.x - bpbRightDeckSample.position.x, rightBotWorld.z - bpbRightDeckSample.position.z)).toBeLessThan(
      PLATFORM_DECK_WIDTH * 0.5
    );
    expect(Math.abs(leftBotWorld.y - leftDeckTopY)).toBeLessThan(0.03);
    expect(Math.abs(rightBotWorld.y - rightDeckTopY)).toBeLessThan(0.03);

    // Local +X in group with rotationY(yaw) maps along -sample.lateral -> verify left stair lands on d=-1.98, right stair on d=+1.30
    const leftStairWorldX = new THREE.Vector3(fob.fobCenterOffset + fob.leftStairLocalX, 0, 0).applyAxisAngle(
      new THREE.Vector3(0, 1, 0),
      yaw
    );
    const rightStairWorldX = new THREE.Vector3(fob.fobCenterOffset + fob.rightStairLocalX, 0, 0).applyAxisAngle(
      new THREE.Vector3(0, 1, 0),
      yaw
    );
    const latVec = new THREE.Vector3(sample.lateral.x, 0, sample.lateral.z);
    expect(leftStairWorldX.dot(latVec)).toBeCloseTo(-1.98, 4);
    expect(rightStairWorldX.dot(latVec)).toBeCloseTo(1.3, 4);

    // Deduplicates repeated station codes cleanly so duplicate markers/BOARD badges cannot render
    const dupes = dedupeStationsByCode([
      dataset.stations[0]!,
      { ...dataset.stations[0]!, name: 'Duplicate SBC' },
      dataset.stations[1]!,
    ]);
    expect(dupes).toHaveLength(2);
    expect(dupes.map((s) => s.code)).toEqual(['SBC', dataset.stations[1]!.code]);
  });

  it('leaves Route #1 (SBC-MAS) budgets untouched while scaling middle-track parity and crossover ballast for Routes #2-#17', () => {
    const sbcMas = computeTrackRenderBudgets('SBC-MAS', 362, 1334);
    expect(sbcMas.isBaselineSbcMas).toBe(true);
    expect(sbcMas.mainlineSleeperCount).toBe(3800);
    expect(sbcMas.mainlineGantryCount).toBe(260);
    expect(sbcMas.bedSegs).toBe(1024);
    expect(sbcMas.railCurveSamples).toBe(1376);
    expect(sbcMas.embankmentSamples).toBe(1900);
    expect(sbcMas.turnoutBallastRadius).toBe(0.105);
    expect(sbcMas.turnoutBallastRadialSegs).toBe(5);
    expect(sbcMas.includeCrossoverBallast).toBe(false);

    const sbcVskp = computeTrackRenderBudgets('SBC-VSKP', 1075, 3779);
    expect(sbcVskp.isBaselineSbcMas).toBe(false);
    expect(sbcVskp.mainlineSleeperCount).toBe(Math.round(3779 / 0.35));
    expect(sbcVskp.bedSegs).toBe(Math.round(3779 / 1.25));
    expect(sbcVskp.railCurveSamples).toBe(Math.round(3779 / 0.95));
    expect(sbcVskp.embankmentSamples).toBe(sbcVskp.railCurveSamples);
    expect(sbcVskp.turnoutBallastRadius).toBe(0.11);
    expect(sbcVskp.turnoutBallastRadialSegs).toBe(6);
    expect(sbcVskp.includeCrossoverBallast).toBe(true);

    const csmtHwh = computeTrackRenderBudgets('CSMT-HWH', 1968, 7255);
    expect(csmtHwh.mainlineSleeperCount).toBe(16000);
    expect(csmtHwh.bedSegs).toBe(Math.round(7255 / 1.25));
    expect(csmtHwh.railCurveSamples).toBe(Math.round(7255 / 0.95));
    expect(csmtHwh.embankmentSamples).toBe(csmtHwh.railCurveSamples);
    expect(csmtHwh.includeCrossoverBallast).toBe(true);

    const sbcMys = computeTrackRenderBudgets('SBC-MYS', 139, 512);
    expect(sbcMys.mainlineSleeperCount).toBe(Math.round(512 / 0.35));
    expect(sbcMys.bedSegs).toBe(1024);
    expect(sbcMys.railCurveSamples).toBe(1280);
    expect(sbcMys.includeCrossoverBallast).toBe(true);
  });

  it('scales highlighted station beacons at pan-India altitude and selects uncluttered macro stop labels', () => {
    // Close-up keeps compact platform beacons
    expect(computeHighlightedBeaconScale(true, true, false, 'HIDDEN')).toBeCloseTo(1.4, 4);
    expect(computeHighlightedBeaconScale(false, true, false, 'HIDDEN')).toBeCloseTo(1.2, 4);
    expect(computeHighlightedBeaconScale(false, false, false, 'HIDDEN')).toBe(1);

    // Macro pan-India altitude boosts highlighted train stops while keeping unhighlighted unobtrusive
    expect(computeHighlightedBeaconScale(true, true, true, 'MAJOR_STATES')).toBe(185);
    expect(computeHighlightedBeaconScale(true, true, true, 'ALL_STATES')).toBe(42);
    expect(computeHighlightedBeaconScale(false, false, true, 'MAJOR_STATES')).toBe(1);

    // Macro stop selection picks at most 5 evenly spaced stops always including origin & destination
    const stopCodes = dataset.stations.map((s) => s.code);
    const picked = selectMacroStopCodesForLabels(dataset.stations, stopCodes, 5);
    expect(picked.length).toBeLessThanOrEqual(5);
    expect(picked[0]).toBe(dataset.stations[0]!.code);
    expect(picked[picked.length - 1]).toBe(dataset.stations[dataset.stations.length - 1]!.code);
  });

  it('stabilizes macro-zoom toggle with hysteresis and crossfades highlight ribbon opacity smoothly', () => {
    expect(computeNextMacroZoomState(false, 'OVERVIEW', MACRO_MAP_ZOOM_ALTITUDE - 5)).toBe(false);
    expect(computeNextMacroZoomState(false, 'OVERVIEW', MACRO_MAP_ZOOM_ALTITUDE)).toBe(true);
    // Inside hysteresis deadband stays active when already engaged
    expect(
      computeNextMacroZoomState(true, 'OVERVIEW', MACRO_MAP_ZOOM_ALTITUDE - MACRO_MAP_ZOOM_HYSTERESIS + 1)
    ).toBe(true);
    expect(
      computeNextMacroZoomState(true, 'OVERVIEW', MACRO_MAP_ZOOM_ALTITUDE - MACRO_MAP_ZOOM_HYSTERESIS - 1)
    ).toBe(false);
    expect(computeNextMacroZoomState(true, 'CAB', 500)).toBe(false);

    // Smooth opacity crossfade from 0 -> 1 over altitude without hard pop, always 0 in STATION view
    expect(computeMacroHighlightFade(false, 'OVERVIEW', 500)).toBe(0);
    expect(computeMacroHighlightFade(true, 'OVERVIEW', 50)).toBe(0);
    expect(computeMacroHighlightFade(true, 'STATION', 12)).toBe(0);
    expect(computeMacroHighlightFade(true, 'STATION', 200)).toBe(0);
    const midFade = computeMacroHighlightFade(true, 'OVERVIEW', 95);
    expect(midFade).toBeGreaterThan(0);
    expect(midFade).toBeLessThan(1);
    expect(computeMacroHighlightFade(true, 'OVERVIEW', 200)).toBe(1);

    // Highlight ribbon materials carry depth-safe polygonOffset, fog={false}, and vertical clearance above OHE wires
    const { highlightHaloMat, highlightCoreMat } = createHighlightRibbonMaterials();
    expect(highlightHaloMat.polygonOffset).toBe(true);
    expect(highlightCoreMat.polygonOffset).toBe(true);
    expect(highlightCoreMat.polygonOffsetFactor).toBeLessThan(highlightHaloMat.polygonOffsetFactor);
    expect(highlightHaloMat.depthWrite).toBe(false);
    expect(highlightCoreMat.depthWrite).toBe(false);
    expect(highlightHaloMat.fog).toBe(false);
    expect(highlightCoreMat.fog).toBe(false);
    expect(HIGHLIGHT_RIBBON_CONFIG.haloYOffset).toBeGreaterThan(OHE_WIRE_HEIGHT);
    expect(HIGHLIGHT_RIBBON_CONFIG.coreYOffset).toBeGreaterThan(HIGHLIGHT_RIBBON_CONFIG.haloYOffset);

    // Verify adaptive camera near plane stays well below crossfade & macro camera clearance distances
    const closeNear = computeAdaptiveCameraNear('OVERVIEW', 60);
    expect(closeNear).toBeLessThan(60 - HIGHLIGHT_RIBBON_CONFIG.coreYOffset);
    const sbcHybMacroNear = computeAdaptiveCameraNear('OVERVIEW', 2020);
    expect(sbcHybMacroNear).toBeLessThanOrEqual(36);
    expect(sbcHybMacroNear).toBeLessThan(2020 - HIGHLIGHT_RIBBON_CONFIG.coreYOffset);

    highlightHaloMat.dispose();
    highlightCoreMat.dispose();
  });

  it('zeros all corridor highlight ribbons, cyan guide tubes, and rail emissive tints in STATION mode and close zoom', () => {
    // STATION mode zeroes every ribbon, guide tube, and cyan rail tint regardless of altitude
    for (const alt of [8, 45, 95, 250, 2000]) {
      const highlightedStation = computeCorridorOverlayState(true, 'STATION', alt);
      expect(highlightedStation.showHighlightRibbon).toBe(false);
      expect(highlightedStation.showGuideLines).toBe(false);
      expect(highlightedStation.haloOpacity).toBe(0);
      expect(highlightedStation.coreOpacity).toBe(0);
      expect(highlightedStation.guideOpacity).toBe(0);
      expect(highlightedStation.guideEmissiveIntensity).toBe(0);
      expect(highlightedStation.railEmissiveIntensity).toBe(0);
      expect(highlightedStation.stationPinEmissiveIntensity).toBeCloseTo(0.7, 5);
      expect(highlightedStation.stationJunctionPinEmissiveIntensity).toBeCloseTo(0.85, 5);
      expect(highlightedStation.junctionRingEmissiveIntensity).toBeCloseTo(0.85, 5);

      const plainStation = computeCorridorOverlayState(false, 'STATION', alt);
      expect(plainStation.showGuideLines).toBe(false);
      expect(plainStation.guideOpacity).toBe(0);
      expect(plainStation.guideEmissiveIntensity).toBe(0);
    }

    // Close-up OVERVIEW (<= 55) also hides guide tubes and highlight ribbons cleanly
    const closeOverview = computeCorridorOverlayState(true, 'OVERVIEW', 40);
    expect(closeOverview.showHighlightRibbon).toBe(false);
    expect(closeOverview.showGuideLines).toBe(false);
    expect(closeOverview.guideOpacity).toBe(0);
    expect(closeOverview.railEmissiveIntensity).toBe(0);

    // Mid-zoom OVERVIEW crossfades every overlay smoothly between 0 and max
    const midOverview = computeCorridorOverlayState(true, 'OVERVIEW', 95);
    expect(midOverview.showHighlightRibbon).toBe(true);
    expect(midOverview.showGuideLines).toBe(true);
    expect(midOverview.guideOpacity).toBeGreaterThan(0);
    expect(midOverview.guideOpacity).toBeLessThan(0.94);
    expect(midOverview.railEmissiveIntensity).toBeGreaterThan(0);
    expect(midOverview.railEmissiveIntensity).toBeLessThan(0.3);

    // Macro OVERVIEW restores full highlight ribbon + guide tube accents
    const macroHighlighted = computeCorridorOverlayState(true, 'OVERVIEW', 300);
    expect(macroHighlighted.haloOpacity).toBeCloseTo(HIGHLIGHT_RIBBON_CONFIG.haloOpacity, 5);
    expect(macroHighlighted.coreOpacity).toBeCloseTo(HIGHLIGHT_RIBBON_CONFIG.coreOpacity, 5);
    expect(macroHighlighted.guideOpacity).toBeCloseTo(0.94, 5);
    expect(macroHighlighted.guideEmissiveIntensity).toBeCloseTo(1.9, 5);
    expect(macroHighlighted.railEmissiveIntensity).toBeCloseTo(0.3, 5);

    const macroPlain = computeCorridorOverlayState(false, 'OVERVIEW', 300);
    expect(macroPlain.showHighlightRibbon).toBe(false);
    expect(macroPlain.showGuideLines).toBe(true);
    expect(macroPlain.guideOpacity).toBeCloseTo(0.5, 5);
    expect(macroPlain.railEmissiveIntensity).toBe(0);
  });

  it('keeps ballast crown, sleepers, and rails cleanly layered above the embankment with readable diffuse steel contrast', () => {
    expect(TRACK_SURFACE_SPEC.embankmentTopY).toBeLessThan(TRACK_SURFACE_SPEC.ballastCrownY);
    expect(TRACK_SURFACE_SPEC.ballastCrownY).toBeLessThan(TRACK_SURFACE_SPEC.sleeperCenterY);
    expect(TRACK_SURFACE_SPEC.sleeperCenterY).toBeLessThan(TRACK_SURFACE_SPEC.railCenterY);
    expect(TRACK_SURFACE_SPEC.railMetalness).toBeLessThanOrEqual(0.65);
    expect(TRACK_SURFACE_SPEC.railRoughness).toBeGreaterThanOrEqual(0.25);

    // Verify short synthetic branches thin redundant sleeper matrices so adjacent ties never overlap into a flat grey ribbon
    const shortCurve = buildCorridorCurve([
      { lat: 17.0537, lng: 82.1691, worldX: 0, worldY: 0.12, worldZ: 0 },
      { lat: 16.952, lng: 82.256, worldX: 40, worldY: 0.12, worldZ: 40 },
    ]);
    const shortBudgets = computeTrackRenderBudgets('SHORT-BRANCH', 48, shortCurve.getLength());
    const visiblePositions: THREE.Vector3[] = [];
    forEachMainlineSleeperMatrix(shortCurve, shortBudgets.mainlineSleeperCount, (idx, mat) => {
      if (idx % 2 !== 0) return;
      const sx = Math.hypot(mat.elements[0], mat.elements[1], mat.elements[2]);
      if (sx > 0.1) {
        visiblePositions.push(new THREE.Vector3(mat.elements[12], mat.elements[13], mat.elements[14]));
      }
    });
    expect(visiblePositions.length).toBeGreaterThan(100);
    for (let i = 1; i < Math.min(20, visiblePositions.length); i++) {
      expect(visiblePositions[i]!.distanceTo(visiblePositions[i - 1]!)).toBeGreaterThan(0.18);
    }
  });

  it('proves BPB (347 km, GHY-AGTL) InstancedMesh counts, frustumCulled, boundingSpheres, and local rail/sleeper/ballast/deck/canopy placement', () => {
    const sceneData = buildCorridorTrackSceneData(
      ghyAgtlDataset.corridor,
      ghyAgtlDataset.stations
    );
    const sleeperGeo = new THREE.BoxGeometry(0.26, 0.042, 0.075);
    const sleeperMat = new THREE.MeshStandardMaterial();

    const mainSleeperMesh = new THREE.InstancedMesh(
      sleeperGeo,
      sleeperMat,
      sceneData.trackBudgets.mainlineSleeperCount * 2
    );
    mainSleeperMesh.frustumCulled = false;
    forEachMainlineSleeperMatrix(
      sceneData.baseCurve,
      sceneData.trackBudgets.mainlineSleeperCount,
      (idx, mat) => mainSleeperMesh.setMatrixAt(idx, mat)
    );
    mainSleeperMesh.instanceMatrix.needsUpdate = true;

    const turnoutSleeperMesh = new THREE.InstancedMesh(
      sleeperGeo,
      sleeperMat,
      sceneData.turnoutSleeperMatrices.length
    );
    turnoutSleeperMesh.frustumCulled = false;
    sceneData.turnoutSleeperMatrices.forEach((m, i) => turnoutSleeperMesh.setMatrixAt(i, m));
    turnoutSleeperMesh.instanceMatrix.needsUpdate = true;

    const bpb = ghyAgtlDataset.stations.find((s) => s.code === 'BPB')!;
    const bpbSample = sampleRouteAtKm(
      sceneData.baseCurve,
      bpb.distanceKm,
      ghyAgtlDataset.corridor.totalDistanceKm,
      'DOWN',
      0
    );
    const bpbOrigin = new THREE.Vector3(
      bpbSample.position.x,
      bpbSample.position.y,
      bpbSample.position.z
    );

    const countNearBpb = (geo: THREE.BufferGeometry) => {
      const pos = geo.getAttribute('position');
      let count = 0;
      let minRelY = Infinity;
      let maxRelY = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - bpbOrigin.x;
        const dz = pos.getZ(i) - bpbOrigin.z;
        if (dx * dx + dz * dz <= 64) {
          count++;
          const relY = pos.getY(i) - bpbOrigin.y;
          if (relY < minRelY) minRelY = relY;
          if (relY > maxRelY) maxRelY = relY;
        }
      }
      return { count, minRelY, maxRelY };
    };

    const countSleepersNearBpb = (mesh: THREE.InstancedMesh) => {
      const m = new THREE.Matrix4();
      const p = new THREE.Vector3();
      let count = 0;
      let minRelY = Infinity;
      let maxRelY = -Infinity;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m);
        p.setFromMatrixPosition(m);
        const dx = p.x - bpbOrigin.x;
        const dz = p.z - bpbOrigin.z;
        if (dx * dx + dz * dz <= 64) {
          count++;
          const relY = p.y - bpbOrigin.y;
          if (relY < minRelY) minRelY = relY;
          if (relY > maxRelY) maxRelY = relY;
        }
      }
      return { count, minRelY, maxRelY };
    };

    const mainSleeperNear = countSleepersNearBpb(mainSleeperMesh);
    const turnoutSleeperNear = countSleepersNearBpb(turnoutSleeperMesh);
    const downRailNear = countNearBpb(sceneData.trackGeometries.downRailL);
    const upRailNear = countNearBpb(sceneData.trackGeometries.upRailR);
    const turnoutRailNear = countNearBpb(sceneData.trackGeometries.turnoutRails);
    const downBedNear = countNearBpb(sceneData.trackGeometries.downBed);
    const turnoutBedNear = countNearBpb(sceneData.trackGeometries.turnoutBallast);
    const bpbDeckNear = countNearBpb(sceneData.trackGeometries.stationDeckByCode['BPB']!);
    const canopyNear = countNearBpb(sceneData.trackGeometries.stationCanopies);

    expect(mainSleeperMesh.count).toBe(sceneData.trackBudgets.mainlineSleeperCount * 2);
    expect(mainSleeperMesh.frustumCulled).toBe(false);
    expect(turnoutSleeperMesh.count).toBeGreaterThan(0);
    expect(turnoutSleeperMesh.frustumCulled).toBe(false);
    expect(mainSleeperNear.count).toBeGreaterThan(50);
    expect(turnoutSleeperNear.count).toBeGreaterThan(50);
    expect(downRailNear.count).toBeGreaterThan(50);
    expect(upRailNear.count).toBeGreaterThan(50);
    expect(turnoutRailNear.count).toBeGreaterThan(100);
    expect(downBedNear.count).toBeGreaterThan(50);
    expect(turnoutBedNear.count).toBeGreaterThan(100);
    expect(bpbDeckNear.count).toBeGreaterThan(100);
    expect(canopyNear.count).toBeGreaterThan(100);

    // Check spheres enclose BPB yard, spline stays strictly above India landmass (-0.04), and no deck/canopy overlaps rail Y band
    expect(bpbOrigin.y).toBeGreaterThanOrEqual(0.14);
    expect(downRailNear.minRelY + bpbOrigin.y).toBeGreaterThan(0.18);
    expect(mainSleeperNear.minRelY + bpbOrigin.y).toBeGreaterThan(0.18);
    expect(
      sceneData.trackGeometries.downRailL.boundingSphere!.distanceToPoint(bpbOrigin)
    ).toBeLessThanOrEqual(0.5);
    expect(
      sceneData.trackGeometries.turnoutRails.boundingSphere!.distanceToPoint(bpbOrigin)
    ).toBeLessThanOrEqual(0.5);
    expect(canopyNear.minRelY).toBeGreaterThan(0.45);
    expect(bpbDeckNear.minRelY).toBeGreaterThanOrEqual(0.059);

    sleeperGeo.dispose();
    sleeperMat.dispose();
    Object.values(sceneData.trackGeometries).forEach((g) => {
      if (g instanceof THREE.BufferGeometry) g.dispose();
      else Object.values(g).forEach((dg) => dg.dispose());
    });
  });

  it('keeps SBC-MAS OHE gantry budget at 260 while scaling MAS-CBE and UBL-BGM to uniform ~5.13 wu world-space portal spacing', () => {
    const measureMainlineSpacing = (corridorData: CorridorDataset) => {
      const sceneData = buildCorridorTrackSceneData(
        corridorData.corridor,
        corridorData.stations
      );
      const arcLen = sceneData.baseCurve.getLength();
      const count = sceneData.trackBudgets.mainlineGantryCount;
      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      const gaps: number[] = [];
      for (let i = 0; i < count - 1; i++) {
        sceneData.baseCurve.getPointAt((i + 0.5) / count, p0);
        sceneData.baseCurve.getPointAt((i + 1.5) / count, p1);
        gaps.push(p0.distanceTo(p1));
      }
      Object.values(sceneData.trackGeometries).forEach((g) => {
        if (g instanceof THREE.BufferGeometry) g.dispose();
        else Object.values(g).forEach((dg) => dg.dispose());
      });
      return {
        isBaseline: sceneData.trackBudgets.isBaselineSbcMas,
        count,
        arcLen,
        avgWu: gaps.reduce((sum, v) => sum + v, 0) / gaps.length,
        minWu: Math.min(...gaps),
        maxWu: Math.max(...gaps),
      };
    };

    const sbcMasStats = measureMainlineSpacing(dataset);
    expect(sbcMasStats.isBaseline).toBe(true);
    expect(sbcMasStats.count).toBe(260);
    expect(sbcMasStats.avgWu).toBeGreaterThanOrEqual(5.0);
    expect(sbcMasStats.avgWu).toBeLessThanOrEqual(5.25);

    const masCbeStats = measureMainlineSpacing(masCbeDataset);
    expect(masCbeStats.isBaseline).toBe(false);
    expect(masCbeStats.count).toBe(Math.round(masCbeStats.arcLen / 5.13));
    expect(masCbeStats.minWu).toBeGreaterThanOrEqual(5.0);
    expect(masCbeStats.maxWu).toBeLessThanOrEqual(5.25);
    expect(masCbeStats.avgWu).toBeCloseTo(5.13, 1);

    const ublBgmStats = measureMainlineSpacing(ublBgmDataset);
    expect(ublBgmStats.isBaseline).toBe(false);
    expect(ublBgmStats.count).toBe(Math.round(ublBgmStats.arcLen / 5.13));
    expect(ublBgmStats.minWu).toBeGreaterThanOrEqual(5.0);
    expect(ublBgmStats.maxWu).toBeLessThanOrEqual(5.25);
    expect(ublBgmStats.avgWu).toBeCloseTo(5.13, 1);
  }, 15_000);

  it('keeps short-branch OHE portals uncrowded and renders 4-PF junction bidirectional diamond crossovers', () => {
    const shortCurve = buildCorridorCurve([
      { lat: 17.0537, lng: 82.1691, worldX: 0, worldY: 0.12, worldZ: 0 },
      { lat: 16.952, lng: 82.256, worldX: 40, worldY: 0.12, worldZ: 40 },
    ]);
    const shortBudgets = computeTrackRenderBudgets('SHORT-BRANCH', 48, shortCurve.getLength());
    const bwtStation = dataset.stations.find((s) => s.code === 'BWT')!; // 4 PF JCN
    const bwtLayout = computeStationTrackLayout(bwtStation, dataset.corridor.totalDistanceKm, dataset.stations);
    const shortPortals = buildOhePortalMatrices(
      shortCurve,
      { id: 'SHORT-BRANCH', name: 'Short Branch', zones: ['SCR'], totalDistanceKm: 48, waypoints: [] },
      [bwtLayout],
      shortBudgets.mainlineGantryCount
    );
    const wuPerKm = shortCurve.getLength() / 48;
    const sortedKms = [...shortPortals.portalKms].sort((a, b) => a - b);
    expect(sortedKms.length).toBeLessThanOrEqual(16);
    for (let i = 1; i < sortedKms.length; i++) {
      expect((sortedKms[i]! - sortedKms[i - 1]!) * wuPerKm).toBeGreaterThanOrEqual(4.8);
    }

    // Verify 4-PF junctions (BWT) render full bidirectional diamond crossover diagonals
    const bwtCrossovers = computeMultiPlatformCrossoverSegments(bwtLayout);
    expect(bwtCrossovers).toHaveLength(4);
    expect(bwtCrossovers.some((s) => s.fromOffset < 0 && s.toOffset > 0)).toBe(true);
    expect(bwtCrossovers.some((s) => s.fromOffset > 0 && s.toOffset < 0)).toBe(true);
  });

  it('keeps SBC-TK-ASK SBC throat free of diagonal reversals, stacked sleepers, and terminal stub cutoffs', () => {
    const wps = sbcTkAskDataset.corridor.waypoints;
    for (let i = 1; i < wps.length - 1; i++) {
      const a = wps[i - 1]!;
      const b = wps[i]!;
      const c = wps[i + 1]!;
      const v1x = b.worldX - a.worldX;
      const v1z = b.worldZ - a.worldZ;
      const v2x = c.worldX - b.worldX;
      const v2z = c.worldZ - b.worldZ;
      const dot = (v1x * v2x + v1z * v2z) / (Math.hypot(v1x, v1z) * Math.hypot(v2x, v2z));
      expect(dot).toBeGreaterThan(0.5);
    }

    const sceneData = buildCorridorTrackSceneData(
      sbcTkAskDataset.corridor,
      sbcTkAskDataset.stations
    );
    expect(sceneData.trackGeometries.junctionSpurBallast.attributes.position?.count ?? 0).toBe(0);

    const sbcOrigin = new THREE.Vector3(wps[0]!.worldX, wps[0]!.worldY, wps[0]!.worldZ);
    const mainNear: THREE.Vector3[] = [];
    forEachMainlineSleeperMatrix(
      sceneData.baseCurve,
      sceneData.trackBudgets.mainlineSleeperCount,
      (_idx, m) => {
        const pos = new THREE.Vector3().setFromMatrixPosition(m);
        if (pos.y > -50 && pos.distanceTo(sbcOrigin) < 55) {
          mainNear.push(pos);
        }
      }
    );
    const turnNear: THREE.Vector3[] = [];
    for (const m of sceneData.turnoutSleeperMatrices) {
      const pos = new THREE.Vector3().setFromMatrixPosition(m);
      if (pos.distanceTo(sbcOrigin) < 55) {
        turnNear.push(pos);
      }
    }

    expect(turnNear.length).toBeGreaterThan(100);
    const cellSize = 0.2;
    const grid = new Map<string, THREE.Vector3[]>();
    const addToGrid = (pt: THREE.Vector3) => {
      const k = `${Math.floor(pt.x / cellSize)},${Math.floor(pt.z / cellSize)}`;
      const bucket = grid.get(k);
      if (bucket) bucket.push(pt);
      else grid.set(k, [pt]);
    };
    let minPairDistSq = Infinity;
    const checkAgainstGrid = (pt: THREE.Vector3) => {
      const cx = Math.floor(pt.x / cellSize);
      const cz = Math.floor(pt.z / cellSize);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(`${cx + dx},${cz + dz}`);
          if (!bucket) continue;
          for (const other of bucket) {
            const dSq = pt.distanceToSquared(other);
            if (dSq < minPairDistSq) minPairDistSq = dSq;
          }
        }
      }
    };
    for (const a of mainNear) addToGrid(a);
    for (const b of turnNear) {
      checkAgainstGrid(b);
      addToGrid(b);
    }
    expect(minPairDistSq).toBeGreaterThanOrEqual(0.14 * 0.14);
    for (const g of Object.values(sceneData.trackGeometries)) {
      if (g instanceof THREE.BufferGeometry) g.dispose();
    }
    for (const g of Object.values(sceneData.trackGeometries.stationDeckByCode)) {
      g.dispose();
    }
  }, 25_000);

  it('applies active-window station LOD cleanly on >= 40-station corridors while leaving < 40-station corridors un-culled', () => {
    expect(LONG_CORRIDOR_LOD_STATION_THRESHOLD).toBe(40);
    // Standard 15-station corridor keeps all stations active
    expect(selectActiveLodStationCodes(dataset.stations, 'KPD').size).toBe(dataset.stations.length);

    // 105-station synthetic corridor centered at MAS limits detailed yards to a local +/-2 (5-station) window
    const syntheticStations = Array.from({ length: 105 }, (_, i) => ({
      code: i === 50 ? 'MAS' : `ST${i}`,
      name: `Station ${i}`,
      distanceKm: i * 30,
      isJunction: i % 5 === 0,
      platforms: i === 50 ? 12 : 4,
      lat: 10 + i * 0.1,
      lng: 76 + i * 0.05,
      elevationM: 20,
    }));
    const masWindow = selectActiveLodStationCodes(syntheticStations, 'MAS', 'MAS');
    expect(masWindow.size).toBe(5);
    expect(masWindow.has('MAS')).toBe(true);
    expect(masWindow.has('ST48')).toBe(true);
    expect(masWindow.has('ST52')).toBe(true);
    expect(masWindow.has('ST45')).toBe(false);
    expect(masWindow.has('ST0')).toBe(false);
    expect(masWindow.has('ST104')).toBe(false);

    // Shifting camera anchor further away activates a second nearby cluster without disturbing MAS
    const dualWindow = selectActiveLodStationCodes(syntheticStations, 'MAS', 'ST90');
    expect(dualWindow.has('MAS')).toBe(true);
    expect(dualWindow.has('ST90')).toBe(true);
    expect(dualWindow.size).toBe(10);

    // Active mainline sleeper span filters strictly around the active window +/-120 km
    const totalKm = syntheticStations[syntheticStations.length - 1]!.distanceKm;
    const span = computeMainlineSleeperActiveSpanKm(syntheticStations, masWindow, totalKm, 120);
    expect(span.minKm).toBe(48 * 30 - 120);
    expect(span.maxKm).toBe(52 * 30 + 120);

    const longCurve = buildCorridorCurve(
      syntheticStations.map((s, idx) => ({
        lat: s.lat,
        lng: s.lng,
        elevationM: s.elevationM,
        worldX: idx * 45,
        worldY: 0.2,
        worldZ: -idx * 45,
      }))
    );
    const sleeperCount = computeTrackRenderBudgets('12512-TEST', totalKm, longCurve.getLength()).mainlineSleeperCount;
    const activeCount = forEachMainlineSleeperMatrix(
      longCurve,
      sleeperCount,
      () => {},
      { minU: span.minKm / totalKm, maxU: span.maxKm / totalKm }
    );
    expect(sleeperCount * 2).toBe(32000);
    expect(activeCount).toBeGreaterThan(0);
    expect(activeCount).toBeLessThan(sleeperCount * 2 * 0.25);

    // Full un-filtered pass on < 40 stations emits every sleeper slot cleanly
    const sbcCurve = buildCorridorCurve(dataset.corridor.waypoints);
    const sbcBudget = computeTrackRenderBudgets(dataset.corridor.id, dataset.corridor.totalDistanceKm, sbcCurve.getLength());
    expect(forEachMainlineSleeperMatrix(sbcCurve, sbcBudget.mainlineSleeperCount, () => {})).toBe(
      sbcBudget.mainlineSleeperCount * 2
    );
  });

  it('renders a mid-corridor flagged terminus (MAS at 901.7 km) with 12 concourse buffer stops and only the single Basin Bridge throat', () => {
    const waypoints = Array.from({ length: 12 }, (_, i) => {
      const lat = 10 + i * 0.6;
      const lng = 78 + i * 0.25;
      return {
        lat,
        lng,
        worldX: (lng - 79) * 428,
        worldY: 0.1,
        worldZ: -(lat - 13) * 440,
      };
    });
    const corridor = {
      id: 'TEST-12512',
      name: 'Mid Terminus Test',
      zones: ['SR', 'SCR'],
      totalDistanceKm: 3300,
      waypoints,
    };
    const stubStations: Station[] = [
      { code: 'AJJ', name: 'Arakkonam Jn', distanceKm: 832.7, isJunction: true, platforms: 6 },
      {
        code: 'MAS',
        name: 'MGR Chennai Central',
        distanceKm: 901.7,
        isJunction: true,
        platforms: 12,
        isTerminus: true,
        terminusEnd: 'START',
      },
      { code: 'ENR', name: 'Ennore', distanceKm: 921.7, isJunction: false, platforms: 2 },
    ];

    const stubScene = buildCorridorTrackSceneData(corridor, stubStations, new Set(['MAS']));
    const masLayout = stubScene.stationLayouts.find((l) => l.stationCode === 'MAS')!;
    expect(masLayout.entryStartKm).toBe(901.7);
    expect(masLayout.entryEndKm).toBe(901.7);
    expect(masLayout.exitEndKm).toBeGreaterThan(masLayout.exitStartKm);

    // Places 12 buffer stops across PF 1..12 right at the 901.7 km concourse dead end (never at km=0)
    expect(stubScene.bufferStopMatrices).toHaveLength(12);
    const concourseSample = sampleRouteAtKm(stubScene.baseCurve, 901.7, 3300, 'DOWN', 0);
    const concourseOrigin = new THREE.Vector3(
      concourseSample.position.x,
      concourseSample.position.y,
      concourseSample.position.z
    );
    const concourseTan = new THREE.Vector3(
      concourseSample.tangent.x,
      0,
      concourseSample.tangent.z
    ).normalize();
    for (const mat of stubScene.bufferStopMatrices) {
      const p = new THREE.Vector3().setFromMatrixPosition(mat);
      expect(p.distanceTo(concourseOrigin)).toBeLessThan(6.0);
    }

    // Single Basin Bridge exit throat: only 2 exit crossover diagonals, zero entry crossovers
    const crossovers = computeMultiPlatformCrossoverSegments(masLayout);
    expect(crossovers).toHaveLength(2);
    expect(crossovers.every((c) => c.startKm >= masLayout.exitStartKm)).toBe(true);

    // Every turnout rail vertex & mainline spine vertex near 901.7 km stops cleanly at the concourse dead end
    const startGaps = stubScene.deadEndGapsKm;
    expect(startGaps).toHaveLength(1);
    expect(stubScene.reversingConnectors).toHaveLength(1);
    const startConn = stubScene.reversingConnectors[0]!;
    const startThroatSample = sampleRouteAtKm(stubScene.baseCurve, startConn.throatKm, 3300, 'DOWN', 0);
    const startResumeSample = sampleRouteAtKm(stubScene.baseCurve, startConn.resumeKm, 3300, 'DOWN', 0);
    expect(
      startConn.curve
        .getPointAt(0)
        .distanceTo(
          new THREE.Vector3(
            startThroatSample.position.x,
            startThroatSample.position.y,
            startThroatSample.position.z
          )
        )
    ).toBeLessThan(0.05);
    expect(
      startConn.curve
        .getPointAt(1)
        .distanceTo(
          new THREE.Vector3(
            startResumeSample.position.x,
            startResumeSample.position.y,
            startResumeSample.position.z
          )
        )
    ).toBeLessThan(0.05);

    const startGapFarSample = sampleRouteAtKm(stubScene.baseCurve, startGaps[0]!.minKm, 3300, 'DOWN', 0);
    const startGapMaxCheckDist =
      concourseOrigin.distanceTo(
        new THREE.Vector3(startGapFarSample.position.x, startGapFarSample.position.y, startGapFarSample.position.z)
      ) - 4.5;
    expect(startGapMaxCheckDist).toBeGreaterThan(20);
    const concourseLat = new THREE.Vector3(
      concourseSample.lateral.x,
      0,
      concourseSample.lateral.z
    ).normalize();
    const startConcourseApronCheckDist = Math.min(16, startGapMaxCheckDist * 0.45);
    const checkNoVertexBehindStartTerminus = (geo: THREE.BufferGeometry, name: string) => {
      const pos = geo.getAttribute('position');
      const v = new THREE.Vector3();
      const rel = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        if (v.distanceTo(concourseOrigin) > startConcourseApronCheckDist) continue;
        rel.copy(v).sub(concourseOrigin);
        // Only reject vertices directly exiting behind the concourse bay corridor (bypass wye runs >= 20 wu to the side)
        if (Math.abs(rel.dot(concourseLat)) > 6.5) continue;
        expect(rel.dot(concourseTan), `${name} leaked behind START concourse`).toBeGreaterThan(-0.35);
      }
    };
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.turnoutRails, 'turnoutRails');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.downRailL, 'downRailL');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.downRailR, 'downRailR');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.upRailL, 'upRailL');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.upRailR, 'upRailR');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.downBed, 'downBed');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.upBed, 'upBed');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.embankment, 'embankment');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.oheWireDown, 'oheWireDown');
    checkNoVertexBehindStartTerminus(stubScene.trackGeometries.oheWireUp, 'oheWireUp');

    for (const g of Object.values(stubScene.trackGeometries)) {
      if (g instanceof THREE.BufferGeometry) g.dispose();
    }
    for (const g of Object.values(stubScene.trackGeometries.stationDeckByCode)) {
      g.dispose();
    }

    // 12511-style mid-corridor END terminus (MAS at 2357 km): clips mainline spine/ballast/sleepers/OHE past concourse buffer stops
    // and connects the single open Basin Bridge throat continuously to the outgoing AJJ mainline via a smooth reversing wye
    const endStations: Station[] = [
      { code: 'ENR', name: 'Ennore', distanceKm: 2337, isJunction: false, platforms: 2 },
      {
        code: 'MAS',
        name: 'MGR Chennai Central',
        distanceKm: 2357,
        isJunction: true,
        platforms: 12,
        isTerminus: true,
        terminusEnd: 'END',
      },
      { code: 'AJJ', name: 'Arakkonam Jn', distanceKm: 2426, isJunction: true, platforms: 6 },
    ];
    const endCorridor = { ...corridor, id: 'TEST-12511' };
    const endScene = buildCorridorTrackSceneData(endCorridor, endStations, new Set(['MAS']));
    const endMasLayout = endScene.stationLayouts.find((l) => l.stationCode === 'MAS')!;
    expect(endMasLayout.entryStartKm).toBeGreaterThan(2337);
    expect(endMasLayout.entryEndKm).toBeGreaterThan(endMasLayout.entryStartKm);
    expect(endMasLayout.exitStartKm).toBe(2357);
    expect(endMasLayout.exitEndKm).toBe(2357);

    expect(endScene.bufferStopMatrices).toHaveLength(12);
    const endConcourseSample = sampleRouteAtKm(endScene.baseCurve, 2357, 3300, 'DOWN', 0);
    const endConcourseOrigin = new THREE.Vector3(
      endConcourseSample.position.x,
      endConcourseSample.position.y,
      endConcourseSample.position.z
    );
    const endConcourseTan = new THREE.Vector3(
      endConcourseSample.tangent.x,
      0,
      endConcourseSample.tangent.z
    ).normalize();
    const endConcourseLat = new THREE.Vector3(
      endConcourseSample.lateral.x,
      0,
      endConcourseSample.lateral.z
    ).normalize();
    for (const mat of endScene.bufferStopMatrices) {
      const p = new THREE.Vector3().setFromMatrixPosition(mat);
      expect(p.distanceTo(endConcourseOrigin)).toBeLessThan(6.0);
    }

    const endCrossovers = computeMultiPlatformCrossoverSegments(endMasLayout);
    expect(endCrossovers).toHaveLength(2);
    expect(endCrossovers.every((c) => c.endKm <= endMasLayout.entryEndKm)).toBe(true);

    const endGaps = endScene.deadEndGapsKm;
    expect(endGaps).toHaveLength(1);
    expect(endScene.reversingConnectors).toHaveLength(1);
    const endConn = endScene.reversingConnectors[0]!;
    const endThroatSample = sampleRouteAtKm(endScene.baseCurve, endConn.throatKm, 3300, 'DOWN', 0);
    const endResumeSample = sampleRouteAtKm(endScene.baseCurve, endConn.resumeKm, 3300, 'DOWN', 0);
    expect(
      endConn.curve
        .getPointAt(0)
        .distanceTo(
          new THREE.Vector3(
            endThroatSample.position.x,
            endThroatSample.position.y,
            endThroatSample.position.z
          )
        )
    ).toBeLessThan(0.05);
    expect(
      endConn.curve
        .getPointAt(1)
        .distanceTo(
          new THREE.Vector3(
            endResumeSample.position.x,
            endResumeSample.position.y,
            endResumeSample.position.z
          )
        )
    ).toBeLessThan(0.05);

    const endGapFarSample = sampleRouteAtKm(endScene.baseCurve, endGaps[0]!.maxKm, 3300, 'DOWN', 0);
    const endGapMaxCheckDist =
      endConcourseOrigin.distanceTo(
        new THREE.Vector3(endGapFarSample.position.x, endGapFarSample.position.y, endGapFarSample.position.z)
      ) - 4.5;
    expect(endGapMaxCheckDist).toBeGreaterThan(20);

    const endConcourseApronCheckDist = Math.min(16, endGapMaxCheckDist * 0.45);
    const checkNoVertexBeyondEndTerminus = (geo: THREE.BufferGeometry, name: string) => {
      const pos = geo.getAttribute('position');
      const v = new THREE.Vector3();
      const rel = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        if (v.distanceTo(endConcourseOrigin) > endConcourseApronCheckDist) continue;
        rel.copy(v).sub(endConcourseOrigin);
        if (Math.abs(rel.dot(endConcourseLat)) > 6.5) continue;
        expect(rel.dot(endConcourseTan), `${name} exited past END concourse`).toBeLessThan(0.35);
      }
    };
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.turnoutRails, 'turnoutRails');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.downRailL, 'downRailL');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.downRailR, 'downRailR');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.upRailL, 'upRailL');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.upRailR, 'upRailR');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.downBed, 'downBed');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.upBed, 'upBed');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.embankment, 'embankment');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.oheWireDown, 'oheWireDown');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.oheWireUp, 'oheWireUp');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.guideLeft, 'guideLeft');
    checkNoVertexBeyondEndTerminus(endScene.trackGeometries.guideRight, 'guideRight');

    const sleeperCount = endScene.trackBudgets.mainlineSleeperCount;
    const leakedSleepers: number[] = [];
    forEachMainlineSleeperMatrix(
      endScene.baseCurve,
      sleeperCount,
      (_idx, mat) => {
        const e = mat.elements;
        if (e[0] === 0 && e[5] === 0 && e[10] === 0) return;
        const p = new THREE.Vector3().setFromMatrixPosition(mat);
        if (p.distanceTo(endConcourseOrigin) <= endGapMaxCheckDist) {
          const forward = p.clone().sub(endConcourseOrigin).dot(endConcourseTan);
          if (forward > 0.25) leakedSleepers.push(forward);
        }
      },
      null,
      endGaps,
      3300
    );
    expect(leakedSleepers).toEqual([]);

    const ohePortals = buildOhePortalMatrices(
      endScene.baseCurve,
      endCorridor,
      endScene.stationLayouts,
      endScene.trackBudgets.mainlineGantryCount,
      endScene.spurOhePortals,
      endGaps,
      endScene.reversingConnectors
    );
    expect(ohePortals.portalKms.some((km) => isKmInIntervals(km, endGaps))).toBe(false);

    for (const g of Object.values(endScene.trackGeometries)) {
      if (g instanceof THREE.BufferGeometry) g.dispose();
    }
    for (const g of Object.values(endScene.trackGeometries.stationDeckByCode)) {
      g.dispose();
    }

    // Compare unflagged through-station at same 901.7 km: retains both throats (4 crossovers, 1 spur buffer stop)
    const throughStations: Station[] = [
      stubStations[0]!,
      { code: 'MAS', name: 'MGR Chennai Central', distanceKm: 901.7, isJunction: true, platforms: 12 },
      stubStations[2]!,
    ];
    const throughScene = buildCorridorTrackSceneData(corridor, throughStations, new Set(['MAS']));
    const throughLayout = throughScene.stationLayouts.find((l) => l.stationCode === 'MAS')!;
    expect(computeMultiPlatformCrossoverSegments(throughLayout)).toHaveLength(4);
    expect(throughScene.bufferStopMatrices).toHaveLength(1);
    for (const g of Object.values(throughScene.trackGeometries)) {
      if (g instanceof THREE.BufferGeometry) g.dispose();
    }
    for (const g of Object.values(throughScene.trackGeometries.stationDeckByCode)) {
      g.dispose();
    }
  });

  it('keeps stitched 12511 continuous across all 21 segments (GKP through TVCN) with a smooth MAS Basin Bridge reversing connector and zero disconnected track gaps', () => {
    const plan = resolveStitchPlanForTrain({ trainNumber: '12511', fromSearchOverlay: true })!;
    expect(plan).not.toBeNull();
    const datasetsById: Record<string, CorridorDataset> = {
      'TVCN-QLN': tvcnQlnRaw as CorridorDataset,
      'KYJ-QLN-TVC': kyjQlnTvcRaw as CorridorDataset,
      'ERS-ALLP-KYJ': ersAllpKyjRaw as CorridorDataset,
      'TCR-AWY-ERS': tcrAwyErsRaw as CorridorDataset,
      'PGT-SRR-TCR': pgtSrrTcrRaw as CorridorDataset,
      'WKI-OTP-PGT': wkiOtpPgtRaw as CorridorDataset,
      'TVC-MAS': tvcMasRaw as CorridorDataset,
      'MAS-GDR': masGdrRaw as CorridorDataset,
      'GDR-OGL': gdrOglRaw as CorridorDataset,
      'OGL-BZA': oglBzaRaw as CorridorDataset,
      'HYB-VSKP': hybVskpRaw as CorridorDataset,
      'KZJ-KMT-DKJ': kzjKmtDkjRaw as CorridorDataset,
      'KZJ-RDM-SKZR': kzjRdmSkzrRaw as CorridorDataset,
      'NGP-HYB': ngpHybRaw as CorridorDataset,
      'WR-CD-BPQ': wrCdBpqRaw as CorridorDataset,
      'BPL-BZU-NGP': bplBzuNgpRaw as CorridorDataset,
      'BPL-BINA-VGLJ': bplBinaVgljRaw as CorridorDataset,
      'VGLJ-ORAI-CNB': vgljOraiCnbRaw as CorridorDataset,
      'CNB-LKO-BBK-GD': cnbLkoBbkGdRaw as CorridorDataset,
      'LKO-HJP': lkoHjpRaw as CorridorDataset,
    };

    const stitched = buildStitchedDatasetFromPlan({
      plan,
      datasetsById,
      baseDataset: datasetsById[plan.baseCorridorId],
    })!;
    expect(stitched).not.toBeNull();

    const scene = buildCorridorTrackSceneData(
      stitched.corridor,
      stitched.stations,
      new Set(['GKP', 'MAS'])
    );
    const totalKm = stitched.corridor.totalDistanceKm;

    // Only MAS triggers a mid-corridor reversing gap; GKP and all other 102 intermediate stations remain continuous
    expect(scene.reversingConnectors).toHaveLength(1);
    expect(scene.reversingConnectors[0]!.stationCode).toBe('MAS');
    expect(scene.openSpansKm).toEqual([
      { minKm: 0, maxKm: 2357 },
      { minKm: scene.reversingConnectors[0]!.resumeKm, maxKm: totalKm },
    ]);

    // The single reversing connector bridges MAS Basin Bridge throat cleanly to the resumed AJJ mainline with 0.00 wu gap
    const conn = scene.reversingConnectors[0]!;
    const throatSample = sampleRouteAtKm(scene.baseCurve, conn.throatKm, totalKm, 'DOWN', 0);
    const resumeSample = sampleRouteAtKm(scene.baseCurve, conn.resumeKm, totalKm, 'DOWN', 0);
    const concourseSample = sampleRouteAtKm(scene.baseCurve, conn.deadEndKm, totalKm, 'DOWN', 0);
    const concourseOrigin = new THREE.Vector3(
      concourseSample.position.x,
      concourseSample.position.y,
      concourseSample.position.z
    );
    expect(
      conn.curve
        .getPointAt(0)
        .distanceTo(new THREE.Vector3(throatSample.position.x, throatSample.position.y, throatSample.position.z))
    ).toBeLessThan(0.05);
    expect(
      conn.curve
        .getPointAt(1)
        .distanceTo(new THREE.Vector3(resumeSample.position.x, resumeSample.position.y, resumeSample.position.z))
    ).toBeLessThan(0.05);

    // Connector curve stays inside India mainland, clear of MAS concourse, and smooth (< 18 deg per step)
    const connPts = conn.curve.getSpacedPoints(80);
    for (let i = 0; i < connPts.length; i++) {
      const p = connPts[i]!;
      expect(p.distanceTo(concourseOrigin)).toBeGreaterThan(35);
      const lat = GEO_ORIGIN_LAT - p.z / WORLD_UNITS_PER_DEG_LAT;
      const lng = GEO_ORIGIN_LNG + p.x / WORLD_UNITS_PER_DEG_LNG;
      expect(isLatLngInsideIndiaMainland(lat, lng)).toBe(true);
      if (i > 0 && i < connPts.length - 1) {
        const v1 = p.clone().sub(connPts[i - 1]!).setY(0).normalize();
        const v2 = connPts[i + 1]!.clone().sub(p).setY(0).normalize();
        const deg = (Math.acos(Math.max(-1, Math.min(1, v1.dot(v2)))) * 180) / Math.PI;
        expect(deg).toBeLessThan(18);
      }
    }

    // Zero track vertices exiting out the MAS concourse dead end (within 40 wu of MAS concourse)
    const concourseTan = new THREE.Vector3(
      concourseSample.tangent.x,
      0,
      concourseSample.tangent.z
    ).normalize();
    for (const [name, geo] of [
      ['downRailL', scene.trackGeometries.downRailL],
      ['upRailR', scene.trackGeometries.upRailR],
      ['embankment', scene.trackGeometries.embankment],
      ['oheWireDown', scene.trackGeometries.oheWireDown],
    ] as const) {
      const pos = geo.getAttribute('position');
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        if (v.distanceTo(concourseOrigin) > 40) continue;
        expect(v.sub(concourseOrigin).dot(concourseTan), `${name} exited MAS concourse`).toBeLessThan(
          0.35
        );
      }
    }

    // GKP (10 PF) + MAS (12 PF) = 22 terminal buffer stops in the active {GKP, MAS} window
    expect(scene.bufferStopMatrices).toHaveLength(22);

    for (const g of Object.values(scene.trackGeometries)) {
      if (g instanceof THREE.BufferGeometry) g.dispose();
    }
    for (const g of Object.values(scene.trackGeometries.stationDeckByCode)) {
      g.dispose();
    }
  });
});
