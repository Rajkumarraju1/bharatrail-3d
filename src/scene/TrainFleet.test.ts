import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import csmtSbcRaw from '../../public/data/corridors/csmt-sbc.json';
import masCbeRaw from '../../public/data/corridors/mas-cbe.json';
import mrjPuneRaw from '../../public/data/corridors/mrj-pune.json';
import pnvlCsmtRaw from '../../public/data/corridors/pnvl-csmt.json';
import sbcTkAskRaw from '../../public/data/corridors/sbc-tk-ask.json';
import tvcnQlnRaw from '../../public/data/corridors/tvcn-qln.json';
import ublBgmRaw from '../../public/data/corridors/ubl-bgm.json';
import {
  COACH_LONGITUDINAL_SCALE,
  COACH_REAL_LENGTH_M,
  COACH_SCENE_HALF_LEN,
  COACH_SCENE_LENGTH_WU,
  LOCOMOTIVE_SCENE_HALF_LEN,
  LOCOMOTIVE_SCENE_LENGTH_WU,
  buildSeatsForCoach,
} from '../engine/coachLayout';
import {
  DEFAULT_TRACK_HALF_SPACING,
  buildCorridorCurve,
  computeStationTrackLayout,
  computeTerminusReversingConnectors,
  computeTrainTrackOffset,
  getPlatformTrackOffset,
  kmToProgress,
  projectLatLngToWorld,
} from '../engine/routeMath';
import {
  DEFAULT_BERTH_FOULING_MARGIN_KM,
  computeStationBerthLimits,
  resolveStationViewThroatExclusions,
} from '../engine/platformConflict';
import { computeFleetTelemetry, createSimulationState } from '../engine/telemetrySim';
import type { CorridorDataset, Station, Train, TrainTelemetry } from '../types/railway';
import { OHE_WIRE_HEIGHT, OHE_WIRE_RADIUS } from './CorridorTrack';
import {
  computeDistanceToIndiaCoastlineWu,
  createIndiaMapAssets,
  isLatLngInsideIndiaMainland,
} from './IndiaMap';
import {
  CAR_SPACING_KM,
  LOCO_BOGIE_HALF_SPAN_KM,
  LOCO_COACH_SPACING_KM,
  LOCOMOTIVE_REAL_LENGTH_M,
  LOCOMOTIVE_TO_COACH_LENGTH_RATIO,
  MAX_SEAT_BADGES,
  MIN_COACH_WORLD_SPACING_WU,
  MIN_INTER_CAR_GAP_WU,
  MIN_LOCO_COACH_WORLD_SPACING_WU,
  PANTOGRAPH_CONTACT_Y,
  SEAT_ATLAS_COLS,
  SEAT_ATLAS_ROWS,
  TRAIN_BADGE_LOD_THRESHOLDS,
  TRAIN_RAIL_ELEVATION,
  advanceCoupledUnitKm,
  advanceSmoothRenderKm,
  buildConsistRenderLayout,
  buildMidTerminusStopBounds,
  clampFrameDelta,
  computeCoupledWorldSpacing,
  computeDeclutteredTrainBadges,
  computeGangwaySpanLength,
  computeOffscreenTrainBadgeMask,
  computeSeatBadgeUvOffset,
  computeStationBerthUnitLimit,
  computeTerminalTrainVisibilityMask,
  computeTrackPoseInto,
  computeTrainBadgeLodTier,
  createTrainFleetAssets,
  getTrainConsistSpec,
  mapConsistLeadKm,
  shouldRenderCorridorHtmlLabels,
  shouldRenderTrainBadge,
  updateSeatBadgeMeshAppearance,
} from './TrainFleet';
import { mergeAndDispose } from './geometryUtils';

const dataset = rawDataset as CorridorDataset;
const csmtSbcDataset = csmtSbcRaw as CorridorDataset;
const masCbeDataset = masCbeRaw as CorridorDataset;
const mrjPuneDataset = mrjPuneRaw as CorridorDataset;
const pnvlCsmtDataset = pnvlCsmtRaw as CorridorDataset;
const sbcTkAskDataset = sbcTkAskRaw as CorridorDataset;
const tvcnQlnDataset = tvcnQlnRaw as CorridorDataset;
const ublBgmDataset = ublBgmRaw as CorridorDataset;

describe('TrainFleet 3D geometries and mergeAndDispose', () => {
  it('merges mixed indexed BoxGeometry and non-indexed ExtrudeGeometry safely', () => {
    const shape = new THREE.Shape();
    shape.moveTo(-0.05, 0);
    shape.lineTo(0.05, 0);
    shape.lineTo(0.04, 0.08);
    shape.lineTo(-0.04, 0.08);
    shape.closePath();

    const extruded = new THREE.ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: false });
    const box = new THREE.BoxGeometry(0.04, 0.04, 0.04);

    const merged = mergeAndDispose([extruded, box], 'mixedTest');
    const pos = merged.getAttribute('position');

    expect(merged).toBeInstanceOf(THREE.BufferGeometry);
    expect(pos.count).toBeGreaterThan(0);
    expect(merged.boundingBox).not.toBeNull();
    expect(merged.boundingSphere).not.toBeNull();
    expect(Number.isFinite(merged.boundingSphere!.radius)).toBe(true);

    merged.dispose();
  });

  it('builds valid, non-empty, finite geometries and bounding spheres for all train parts', () => {
    const assets = createTrainFleetAssets();
    const entries = Object.entries(assets.geometries);
    expect(entries.length).toBeGreaterThanOrEqual(18);

    for (const [name, geo] of entries) {
      expect(geo, `${name} should be BufferGeometry`).toBeInstanceOf(THREE.BufferGeometry);
      const pos = geo.getAttribute('position');
      expect(pos, `${name} should have position attribute`).toBeDefined();
      expect(pos.count, `${name} should have vertices`).toBeGreaterThan(0);

      for (let i = 0; i < pos.array.length; i++) {
        expect(Number.isFinite(pos.array[i]), `${name} coordinate ${i} finite`).toBe(true);
      }

      expect(geo.boundingBox, `${name} boundingBox`).not.toBeNull();
      expect(geo.boundingSphere, `${name} boundingSphere`).not.toBeNull();
      expect(Number.isFinite(geo.boundingSphere!.radius), `${name} boundingSphere radius`).toBe(
        true
      );
      expect(geo.boundingSphere!.radius, `${name} boundingSphere > 0`).toBeGreaterThan(0);
    }

    Object.values(assets.geometries).forEach((g) => g.dispose());
    Object.values(assets.materials).forEach((m) => m.dispose());
  }, 15_000);

  it('matches broad-gauge 3.24m x 4.15m cross-section and 5.55m OHE wire ratio cleanly', () => {
    const assets = createTrainFleetAssets();
    const pantoBox = assets.geometries.pantographGeo.boundingBox!;
    const coachBox = assets.geometries.coachGeo.boundingBox!;
    const roofBox = assets.geometries.roofGeo.boundingBox!;
    const locoBox = assets.geometries.locoGeo.boundingBox!;
    const locoRoofBox = assets.geometries.locoRoofGeo.boundingBox!;
    const coachWidth = coachBox.max.x - coachBox.min.x;
    const locoWidth = locoBox.max.x - locoBox.min.x;
    const contactWorldY = TRAIN_RAIL_ELEVATION + pantoBox.max.y;
    const roofToWireGap = PANTOGRAPH_CONTACT_Y - roofBox.max.y;

    expect(OHE_WIRE_HEIGHT).toBeCloseTo(0.5, 4);
    expect(OHE_WIRE_RADIUS).toBeLessThanOrEqual(0.005);

    // Broad-gauge cross-section width : height ≈ 1.00 : 1.28 (without stretched/narrow silhouette)
    expect(coachWidth).toBeGreaterThanOrEqual(0.2);
    expect(locoWidth).toBeGreaterThanOrEqual(0.2);
    expect(roofBox.max.y / coachWidth).toBeGreaterThan(1.22);
    expect(roofBox.max.y / coachWidth).toBeLessThan(1.36);
    expect(locoRoofBox.max.y / locoWidth).toBeGreaterThan(1.22);
    expect(locoRoofBox.max.y / locoWidth).toBeLessThan(1.36);

    // Gap between roof and lowered contact wire stays ~1/3 of train roof height
    expect(roofToWireGap / roofBox.max.y).toBeGreaterThan(0.26);
    expect(roofToWireGap / roofBox.max.y).toBeLessThan(0.38);

    // Pantograph mounts flush onto 0.27 roof and meets lowered 0.50 OHE wire cleanly
    expect(pantoBox.min.y).toBeGreaterThanOrEqual(0.265);
    expect(pantoBox.min.y).toBeLessThanOrEqual(0.274);
    expect(PANTOGRAPH_CONTACT_Y).toBeCloseTo(0.36, 4);
    expect(contactWorldY).toBeCloseTo(OHE_WIRE_HEIGHT, 3);

    // Real-world single-unit locomotive length (~20.5m within 18-23m range) and scene ratio vs 23.54m coach
    expect(LOCOMOTIVE_REAL_LENGTH_M).toBeGreaterThanOrEqual(18);
    expect(LOCOMOTIVE_REAL_LENGTH_M).toBeLessThanOrEqual(23);
    expect(LOCOMOTIVE_TO_COACH_LENGTH_RATIO).toBeCloseTo(
      LOCOMOTIVE_REAL_LENGTH_M / COACH_REAL_LENGTH_M,
      5
    );

    const locoHwBox = assets.geometries.locoHardwareGeo.boundingBox!;
    const locoBogieBox = assets.geometries.locoBogieGeo.boundingBox!;
    const locoOverBuffersLen = locoHwBox.max.z - locoHwBox.min.z;
    const coachBodyLen = coachBox.max.z - coachBox.min.z;
    expect(COACH_LONGITUDINAL_SCALE).toBeGreaterThanOrEqual(1.9);
    expect(locoOverBuffersLen).toBeCloseTo(LOCOMOTIVE_SCENE_LENGTH_WU, 2);
    expect(coachBodyLen).toBeCloseTo(COACH_SCENE_LENGTH_WU, 2);
    expect(COACH_SCENE_LENGTH_WU).toBeGreaterThan(0.75);
    expect(LOCOMOTIVE_SCENE_LENGTH_WU).toBeGreaterThan(0.65);
    expect(locoOverBuffersLen).toBeLessThan(coachBodyLen);
    expect(Math.abs(locoBogieBox.min.y)).toBeLessThan(0.002);

    // Tier-specific LHB coach variants (1A coupe vs AC vs Sleeper) & Fiat bogie rail seating
    const bogieBox = assets.geometries.bogieGeo.boundingBox!;
    const coach1aBox = assets.geometries.coach1aGeo.boundingBox!;
    const coachSlBox = assets.geometries.coachSlGeo.boundingBox!;
    const skirtBox = assets.geometries.coachSkirtGeo.boundingBox!;
    const boardBox = assets.geometries.coachBoardGeo.boundingBox!;
    expect(Math.abs(bogieBox.min.y)).toBeLessThan(0.002);
    expect(coach1aBox.max.z - coach1aBox.min.z).toBeCloseTo(COACH_SCENE_LENGTH_WU, 2);
    expect(coachSlBox.max.z - coachSlBox.min.z).toBeCloseTo(COACH_SCENE_LENGTH_WU, 2);
    expect(skirtBox.max.y).toBeLessThan(0.11);
    expect(boardBox.max.y).toBeGreaterThan(0.125);
    expect(assets.geometries.coach1aCurtainGeo.boundingBox).not.toBeNull();
    expect(assets.geometries.coachFrameGeo.boundingBox).not.toBeNull();

    // AC exterior glass: dark opaque FrontSide with outward-only normals so exterior views stay dark
    // while interior SEAT_POV backfaces cull cleanly; Sleeper (SL) retains transparent glass
    expect(assets.materials.acWindowMat.transparent).toBe(false);
    expect(assets.materials.acWindowMat.side).toBe(THREE.FrontSide);
    expect(assets.materials.acWindowMat.metalness).toBeGreaterThan(0.5);
    expect(assets.materials.acWindowMat.color.getHexString()).toBe('05080f');
    expect(assets.materials.cabinWindowMat.transparent).toBe(true);
    expect(assets.materials.cabinWindowMat.opacity).toBeLessThan(0.5);
    expect(assets.materials.cabinWindowMat.depthWrite).toBe(false);

    for (const acWinGeo of [
      assets.geometries.coachWindowGeo,
      assets.geometries.coach1aWindowGeo,
      assets.geometries.emuWindowGeo,
    ]) {
      const box = acWinGeo.boundingBox!;
      expect(box.min.y).toBeLessThanOrEqual(0.15);
      expect(box.max.y).toBeGreaterThanOrEqual(0.198);
      const posAttr = acWinGeo.getAttribute('position');
      const normAttr = acWinGeo.getAttribute('normal');
      for (let i = 0; i < posAttr.count; i++) {
        const px = posAttr.getX(i);
        const nx = normAttr.getX(i);
        expect(Math.sign(nx)).toBe(Math.sign(px));
        expect(Math.abs(nx)).toBeGreaterThan(0.99);
      }
    }

    // Intermediate station centers 16-unit consist around stationKm; terminals stay inside buffer stops
    const mailSpanKm = 15 * CAR_SPACING_KM;
    const kpdLeadDown = mapConsistLeadKm(232, 16, CAR_SPACING_KM, 'DOWN', 362);
    expect(kpdLeadDown - mailSpanKm * 0.5).toBeCloseTo(232, 4);

    const sbcLeadDown = mapConsistLeadKm(0, 16, CAR_SPACING_KM, 'DOWN', 362);
    expect(sbcLeadDown - mailSpanKm).toBeGreaterThan(0.2);

    const masLeadUp = mapConsistLeadKm(362, 16, CAR_SPACING_KM, 'UP', 362);
    expect(masLeadUp + mailSpanKm).toBeLessThan(361.8);

    Object.values(assets.geometries).forEach((g) => g.dispose());
    Object.values(assets.materials).forEach((m) => m.dispose());
  }, 15_000);

  it('builds finite, bounded 3D geometries for IndiaMap landmass, relief, and borders', () => {
    const mapAssets = createIndiaMapAssets(dataset.corridor);
    const entries = Object.entries(mapAssets.geometries);
    expect(entries.length).toBeGreaterThanOrEqual(7);

    for (const [name, geo] of entries) {
      expect(geo, `${name} should be BufferGeometry`).toBeInstanceOf(THREE.BufferGeometry);
      const pos = geo.getAttribute('position');
      expect(pos.count, `${name} should have vertices`).toBeGreaterThan(0);
      for (let i = 0; i < pos.array.length; i++) {
        expect(Number.isFinite(pos.array[i]), `${name} coord ${i}`).toBe(true);
      }
      expect(geo.boundingBox, `${name} boundingBox`).not.toBeNull();
      expect(geo.boundingSphere, `${name} boundingSphere`).not.toBeNull();
      expect(geo.boundingSphere!.radius).toBeGreaterThan(0);
    }

    expect(mapAssets.materials.landMat.polygonOffset).toBe(true);
    expect(mapAssets.materials.oceanMat.polygonOffset).toBe(true);
    expect(mapAssets.materials.deccanReliefMat.polygonOffset).toBe(true);
    expect(mapAssets.materials.coastMat.fog).toBe(false);
    expect(mapAssets.materials.stateBordersMat.fog).toBe(false);

    // MGR Chennai Central (MAS, 12 platforms -> ~4.41 wu outer deck half-width) stays comfortably inland of Coromandel shoreline
    expect(isLatLngInsideIndiaMainland(13.0827, 80.2755)).toBe(true);
    expect(computeDistanceToIndiaCoastlineWu(13.0827, 80.2755)).toBeGreaterThan(8.0);

    Object.values(mapAssets.geometries).forEach((g) => g.dispose());
    Object.values(mapAssets.materials).forEach((m) => m.dispose());
    Object.values(mapAssets.textures).forEach((t) => t.dispose());
  });

  it('keeps consecutive cars tightly coupled along turnouts via bogie-to-bogie articulation', () => {
    const curve = buildCorridorCurve(dataset.corridor.waypoints);
    const wuPerKm = curve.getLength() / dataset.corridor.totalDistanceKm;
    const worldCarSpacing = CAR_SPACING_KM * wuPerKm;
    const vbTrain = dataset.trains.find((t) => t.trainNumber === '20608')!;

    // Place lead driving cab right in the middle of the KPD PF 4 entry S-curve throat (~228.5 km)
    let curKm = 228.5;
    const prevPos = new THREE.Vector3();
    const curPos = new THREE.Vector3();
    const tan = new THREE.Vector3();
    const lat = new THREE.Vector3();

    computeTrackPoseInto(curve, vbTrain, dataset.stations, curKm, 362, prevPos, tan, lat);

    for (let u = 1; u < 16; u++) {
      curKm = advanceCoupledUnitKm(
        curve,
        vbTrain,
        dataset.stations,
        curKm,
        prevPos,
        CAR_SPACING_KM,
        worldCarSpacing,
        362
      );
      computeTrackPoseInto(curve, vbTrain, dataset.stations, curKm, 362, curPos, tan, lat);
      const centerDist = curPos.distanceTo(prevPos);
      expect(Math.abs(centerDist - worldCarSpacing)).toBeLessThan(0.015);
      prevPos.copy(curPos);
    }
  });

  it('produces smooth sub-frame progression and pose continuity at 80+ km/h across curves', () => {
    expect(clampFrameDelta(0.5)).toBe(0.05);
    expect(clampFrameDelta(-0.1)).toBe(0);

    // Simulate 110 km/h cruising at 10x with 30Hz telemetry updates (one target tick every 2 60Hz frames)
    const speedKmph = 110;
    const simSpeed = 10;
    const dtFrame = 1 / 60;
    let targetKm = 130;
    let renderKm = 130;
    const steps: number[] = [];

    for (let f = 0; f < 10; f++) {
      // Telemetry updates every even frame; odd frames keep the same targetKm
      if (f % 2 === 0 && f > 0) {
        targetKm += (speedKmph / 3600) * simSpeed * (dtFrame * 2);
      }
      const nextKm = advanceSmoothRenderKm(renderKm, targetKm, speedKmph, 'DOWN', simSpeed, dtFrame, 362);
      steps.push(nextKm - renderKm);
      expect(nextKm).toBeGreaterThan(renderKm);
      renderKm = nextKm;
    }

    // Sub-frame delta stays uniform without stalling to 0 or jumping > 2x mean step
    const minStep = Math.min(...steps);
    const maxStep = Math.max(...steps);
    expect(minStep).toBeGreaterThan(0);
    expect(maxStep / minStep).toBeLessThan(1.35);

    // Verify low-jerk progression at 130 km/h across 1x, 10x, and 60x multipliers (plus decel)
    for (const mult of [1, 10, 60] as const) {
      let kmTarget = 240;
      let kmRender = 240;
      const hiSteps: number[] = [];
      for (let f = 0; f < 16; f++) {
        const curSpeed = f < 10 ? 130 : 130 - (f - 9) * 6;
        if (f % 2 === 0 && f > 0) {
          kmTarget += (curSpeed / 3600) * mult * (dtFrame * 2);
        }
        const next = advanceSmoothRenderKm(kmRender, kmTarget, curSpeed, 'DOWN', mult, dtFrame, 362);
        hiSteps.push(next - kmRender);
        expect(next).toBeGreaterThan(kmRender);
        kmRender = next;
      }
      const cruiseMin = Math.min(...hiSteps.slice(0, 10));
      const cruiseMax = Math.max(...hiSteps.slice(0, 10));
      expect(cruiseMax / cruiseMin).toBeLessThan(1.15);
    }

    // Verify smooth bogie-to-bogie heading continuity across curved KPN -> JTJ ghat section
    const curve = buildCorridorCurve(dataset.corridor.waypoints);
    const mailTrain = dataset.trains.find((t) => t.trainNumber === '12658')!;
    const pos = new THREE.Vector3();
    const tan = new THREE.Vector3();
    const lat = new THREE.Vector3();
    const prevTan = new THREE.Vector3();

    computeTrackPoseInto(
      curve,
      mailTrain,
      dataset.stations,
      120,
      362,
      pos,
      prevTan,
      lat,
      LOCO_BOGIE_HALF_SPAN_KM
    );
    for (let km = 120.015; km <= 146; km += 0.015) {
      computeTrackPoseInto(
        curve,
        mailTrain,
        dataset.stations,
        km,
        362,
        pos,
        tan,
        lat,
        LOCO_BOGIE_HALF_SPAN_KM
      );
      expect(tan.dot(prevTan)).toBeGreaterThan(0.999);
      prevTan.copy(tan);
    }
  });

  it('gives every train across all categories and UP/DOWN directions full 20.5m loco and LHB tier parity', () => {
    const fleetLayout = buildConsistRenderLayout(dataset.trains);
    const { counts, slots } = fleetLayout;

    // 5 loco-hauled trains (12658, 12008, 12610, 12007, 12609) + 1 Vande Bharat EMU (2 end cabs)
    expect(counts.locoCount).toBe(5);
    expect(counts.locoBogieCount).toBe(5);
    expect(counts.locoHardwareCount).toBe(5);
    expect(counts.locoMarkerCount).toBe(5);
    expect(counts.emuNoseCount).toBe(2);

    // Every single passenger coach gets lower silver skirt, destination boards, and valid shell variant
    const totalCoaches = counts.coachCount + counts.coach1aCount + counts.coachSlCount;
    expect(counts.coachSkirtCount).toBe(totalCoaches);
    expect(counts.coachBoardCount).toBe(totalCoaches);
    expect(counts.locoCount + counts.emuNoseCount + totalCoaches).toBe(slots.length);
    expect(counts.coach1aCount).toBeGreaterThan(0);
    expect(counts.coachSlCount).toBeGreaterThan(0);

    // Distinct interior furniture archetypes cover every H1 (1A), A1/A2 (2A), B (3A), SL, D/GS, EC, and CC coach
    expect(counts.berth1aCount).toBeGreaterThan(0);
    expect(counts.berth2Count).toBeGreaterThan(0);
    expect(counts.berth3Count).toBeGreaterThan(0);
    expect(counts.berthSlCount).toBeGreaterThan(0);
    expect(counts.commuterGsCount).toBeGreaterThan(0);
    expect(
      counts.chairCcCount +
        counts.chairEcCount +
        counts.berth1aCount +
        counts.berth2Count +
        counts.berth3Count +
        counts.berthSlCount +
        counts.commuterGsCount
    ).toBe(totalCoaches);

    const assets = createTrainFleetAssets();
    const g = assets.geometries;
    const interiorVerts = new Set([
      g.berth1aInteriorGeo.getAttribute('position').count,
      g.berth2TierInteriorGeo.getAttribute('position').count,
      g.berth3TierInteriorGeo.getAttribute('position').count,
      g.berthSlInteriorGeo.getAttribute('position').count,
      g.commuterGsInteriorGeo.getAttribute('position').count,
    ]);
    // All 5 requested coach interior archetypes (1A, 2A, 3A, SL, D/GS) have unique beveled silhouettes
    expect(interiorVerts.size).toBe(5);
    expect(g.berth1aInteriorGeo.boundingBox!.max.y).toBeGreaterThan(0.22);
    expect(g.berthSlInteriorGeo.boundingBox!.max.y).toBeGreaterThan(0.22);
    expect(g.commuterGsInteriorGeo.boundingBox!.max.y).toBeLessThan(0.22);

    expect(assets.materials.cabinMat.vertexColors).toBe(true);
    expect(assets.materials.interiorSeatMat.vertexColors).toBe(true);

    for (const geo of [
      g.cabinGeo,
      g.chairCcInteriorGeo,
      g.chairEcInteriorGeo,
      g.berth1aInteriorGeo,
      g.berth2TierInteriorGeo,
      g.berth3TierInteriorGeo,
      g.berthSlInteriorGeo,
      g.commuterGsInteriorGeo,
    ]) {
      const posAttr = geo.getAttribute('position');
      const colAttr = geo.getAttribute('color');
      expect(colAttr).toBeDefined();
      expect(colAttr.count).toBe(posAttr.count);
      const distinctColors = new Set<string>();
      for (let i = 0; i < colAttr.count; i++) {
        const r = colAttr.getX(i);
        const gVal = colAttr.getY(i);
        const b = colAttr.getZ(i);
        expect(Number.isFinite(r) && Number.isFinite(gVal) && Number.isFinite(b)).toBe(true);
        distinctColors.add(`${r.toFixed(2)},${gVal.toFixed(2)},${b.toFixed(2)}`);
      }
      expect(distinctColors.size).toBeGreaterThanOrEqual(3);
    }

    // Beveled ExtrudeGeometry cushions produce high-resolution contoured surfaces instead of raw cubes
    expect(g.berth3TierInteriorGeo.getAttribute('position').count).toBeGreaterThan(3000);
    expect(g.commuterGsInteriorGeo.getAttribute('position').count).toBeGreaterThan(3000);

    // Balanced berth proportions span main + side bays cleanly without crowding the central aisle
    for (const berthGeo of [
      g.berth2TierInteriorGeo,
      g.berth3TierInteriorGeo,
      g.berthSlInteriorGeo,
    ]) {
      const bb = berthGeo.boundingBox!;
      expect(bb.max.x - bb.min.x).toBeGreaterThanOrEqual(0.165);
      expect(bb.min.x).toBeLessThanOrEqual(-0.084);
      expect(bb.max.x).toBeGreaterThanOrEqual(0.08);
    }

    // SL (Sleeper) berths stay slimmer (wider aisle clearance around x = -0.014..+0.010 at berth height)
    // and include solid cream bay partition blocks at z = +/-0.0355 * LSCALE bay boundaries
    const slPos = g.berthSlInteriorGeo.getAttribute('position');
    let hasSlBayPartitionVertex = false;
    let hasBulkyAisleEncroachment = false;
    const partitionZTarget = 0.0025 * COACH_LONGITUDINAL_SCALE;
    for (let i = 0; i < slPos.count; i++) {
      const vx = slPos.getX(i);
      const vy = slPos.getY(i);
      const vz = slPos.getZ(i);
      if (vy > 0.072 && vy < 0.214 && vx > -0.015 && vx < 0.01) {
        hasBulkyAisleEncroachment = true;
      }
      if (vy > 0.226 && vx < -0.025 && Math.abs(vz - partitionZTarget) < 0.008) {
        hasSlBayPartitionVertex = true;
      }
    }
    expect(hasBulkyAisleEncroachment).toBe(false);
    expect(hasSlBayPartitionVertex).toBe(true);

    // H1 (1A) keeps coupes & upper/lower berths cleanly on the -X cabin side with clear upper berth height
    expect(g.berth1aInteriorGeo.boundingBox!.max.x).toBeLessThan(0.035);
    expect(g.berth1aInteriorGeo.boundingBox!.max.y).toBeGreaterThan(0.22);

    // Interior bay windows on BOTH -X and +X walls & seat/berth number badge atlas geometry & UV slot mapping
    expect(g.interiorWindowGlassGeo.boundingBox!.min.y).toBeGreaterThan(0.148);
    expect(g.interiorWindowGlassGeo.boundingBox!.max.y).toBeLessThan(0.205);
    expect(g.interiorWindowGlassGeo.boundingBox!.min.x).toBeLessThan(-0.088);
    expect(g.interiorWindowGlassGeo.boundingBox!.max.x).toBeGreaterThan(0.088);
    expect(assets.materials.interiorWindowGlassMat.transparent).toBe(true);
    expect(assets.materials.interiorWindowGlassMat.depthWrite).toBe(false);
    expect(assets.materials.interiorWindowGlassMat.side).toBe(THREE.DoubleSide);

    // Verify cabinGeo has 3D window frame vertices on both -X and +X sides at window height (0.151..0.202)
    const cabinPos = g.cabinGeo.getAttribute('position');
    let hasLeftWinFrame = false;
    let hasRightWinFrame = false;
    for (let i = 0; i < cabinPos.count; i++) {
      const vx = cabinPos.getX(i);
      const vy = cabinPos.getY(i);
      if (vy > 0.155 && vy < 0.201) {
        if (vx < -0.086) hasLeftWinFrame = true;
        if (vx > 0.086) hasRightWinFrame = true;
      }
    }
    expect(hasLeftWinFrame).toBe(true);
    expect(hasRightWinFrame).toBe(true);

    expect(g.seatHitBoxGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(MAX_SEAT_BADGES).toBe(36);
    expect(computeSeatBadgeUvOffset(0)).toEqual([0, 1 - 1 / SEAT_ATLAS_ROWS]);
    expect(computeSeatBadgeUvOffset(7)).toEqual([1 / SEAT_ATLAS_COLS, 1 - 2 / SEAT_ATLAS_ROWS]);

    const ac3Seats = buildSeatsForCoach('AC_3_TIER');
    updateSeatBadgeMeshAppearance(g.seatBadgeGeo, null, ac3Seats, 3);
    const uvAttr = g.seatBadgeGeo.getAttribute('aUvCell') as THREE.InstancedBufferAttribute;
    expect(uvAttr).toBeDefined();
    expect(uvAttr.count).toBe(MAX_SEAT_BADGES);
    expect(uvAttr.getX(5)).toBeCloseTo(5 / SEAT_ATLAS_COLS, 5);
    expect(assets.getSeatAtlasTexture('AC_3_TIER')).toBe(assets.getSeatAtlasTexture('AC_3_TIER'));
    expect(assets.getSeatAtlasTexture('FIRST_AC')).not.toBe(assets.getSeatAtlasTexture('AC_3_TIER'));

    assets.disposeAtlases();
    Object.values(assets.geometries).forEach((geo) => geo.dispose());
    Object.values(assets.materials).forEach((mat) => mat.dispose());

    // Verify per-train consist parity for every single train in dataset
    for (let tIdx = 0; tIdx < dataset.trains.length; tIdx++) {
      const train = dataset.trains[tIdx]!;
      const trainSlots = slots.filter((s) => s.trainIdx === tIdx);
      const lead = trainSlots[0]!;
      const unit1 = trainSlots[1]!;

      if (train.category === 'Vande Bharat') {
        expect(lead.emuNoseSlot).not.toBeNull();
        expect(unit1.emuWindowSlot).not.toBeNull();
      } else {
        expect(lead.locoSlot).not.toBeNull();
        expect(lead.locoHardwareSlot).not.toBeNull();
        expect(unit1.carSpacingKm).toBeCloseTo(LOCO_COACH_SPACING_KM, 5);
      }
    }

    // Corridor <Html> train & station pills stay hidden during horizontal rake, interior, and Seat POV views
    expect(shouldRenderCorridorHtmlLabels(false, false, false)).toBe(true);
    expect(shouldRenderCorridorHtmlLabels(true, false, false)).toBe(false);
    expect(shouldRenderCorridorHtmlLabels(true, true, false)).toBe(false);
    expect(shouldRenderCorridorHtmlLabels(true, true, true)).toBe(false);
    expect(shouldRenderCorridorHtmlLabels(false, true, false)).toBe(false);
  });

  it('scales train <Html> badge LOD cleanly across close, regional, and high-altitude overview tiers', () => {
    expect(computeTrainBadgeLodTier(8)).toBe('FULL');
    expect(computeTrainBadgeLodTier(TRAIN_BADGE_LOD_THRESHOLDS.compactMinAltitude - 1)).toBe('FULL');
    expect(computeTrainBadgeLodTier(TRAIN_BADGE_LOD_THRESHOLDS.compactMinAltitude)).toBe('COMPACT');
    expect(computeTrainBadgeLodTier(180)).toBe('COMPACT');
    expect(computeTrainBadgeLodTier(TRAIN_BADGE_LOD_THRESHOLDS.selectedOnlyMinAltitude)).toBe(
      'SELECTED_ONLY'
    );
    expect(computeTrainBadgeLodTier(480)).toBe('SELECTED_ONLY');
    expect(computeTrainBadgeLodTier(TRAIN_BADGE_LOD_THRESHOLDS.hiddenMinAltitude)).toBe('HIDDEN');

    // FULL and COMPACT show all trains; SELECTED_ONLY shows only selected; HIDDEN suppresses all
    expect(shouldRenderTrainBadge('FULL', false)).toBe(true);
    expect(shouldRenderTrainBadge('FULL', true)).toBe(true);
    expect(shouldRenderTrainBadge('COMPACT', false)).toBe(true);
    expect(shouldRenderTrainBadge('COMPACT', true)).toBe(true);
    expect(shouldRenderTrainBadge('SELECTED_ONLY', false)).toBe(false);
    expect(shouldRenderTrainBadge('SELECTED_ONLY', true)).toBe(true);
    expect(shouldRenderTrainBadge('HIDDEN', false)).toBe(false);
    expect(shouldRenderTrainBadge('HIDDEN', true)).toBe(false);
  });

  it('embeds inter-car gangways cleanly across wide gaps and sculpts curved aerodynamic Vande Bharat nose cars', () => {
    const assets = createTrainFleetAssets();
    const { gangwayGeo, emuNoseGeo, coachGeo, roofGeo } = assets.geometries;

    // 1. Inter-car gangway sits flush with coach underframe (0.050) and arches smoothly up toward roof crown
    const gwBox = gangwayGeo.boundingBox!;
    expect(gwBox.min.y).toBeCloseTo(0.05, 3);
    expect(gwBox.max.y).toBeGreaterThanOrEqual(0.258);
    expect(gwBox.max.y).toBeLessThanOrEqual(0.27);
    expect(gwBox.max.z - gwBox.min.z).toBeCloseTo(1.0, 2);

    // Dynamic gangway span strictly exceeds measured end-wall gap (even on long-spacing corridors like JP-JU)
    const rearWall = new THREE.Vector3(0, 0.14, 0.171);
    const frontWall = new THREE.Vector3(0, 0.14, 0);
    const wideSpan = computeGangwaySpanLength(rearWall, frontWall);
    expect(wideSpan).toBeGreaterThan(0.171 + 0.045);

    const touchingWall = new THREE.Vector3(0, 0.14, 0);
    expect(computeGangwaySpanLength(touchingWall, touchingWall)).toBeGreaterThanOrEqual(0.068);

    // 2. Lofted Vande Bharat driving nose matches rear coach cross-section & curved roof crown and tapers aerodynamically
    const noseBox = emuNoseGeo.boundingBox!;
    const coachBox = coachGeo.boundingBox!;
    const roofBox = roofGeo.boundingBox!;
    expect(noseBox.min.y).toBeCloseTo(coachBox.min.y, 2);
    expect(noseBox.max.y).toBeGreaterThanOrEqual(0.268);
    expect(noseBox.max.y).toBeLessThanOrEqual(roofBox.max.y);
    expect(noseBox.min.z).toBeCloseTo(coachBox.min.z, 2);
    expect(noseBox.max.x - noseBox.min.x).toBeCloseTo(coachBox.max.x - coachBox.min.x, 2);

    const posAttr = emuNoseGeo.getAttribute('position');
    let rearCenterMaxY = -Infinity;
    let rearEaveMaxY = -Infinity;
    let frontTipMaxX = 0;
    const zScale = COACH_LONGITUDINAL_SCALE;
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      if (vz <= 0) {
        if (Math.abs(vx) < 0.015 && vy > rearCenterMaxY) rearCenterMaxY = vy;
        if (Math.abs(vx) > 0.085 && vy > rearEaveMaxY) rearEaveMaxY = vy;
      }
      if (vz >= 0.19 * zScale) {
        frontTipMaxX = Math.max(frontTipMaxX, Math.abs(vx));
      }
    }
    // Roof crown arches smoothly above side eaves instead of a flat top slab
    expect(rearCenterMaxY - rearEaveMaxY).toBeGreaterThan(0.02);
    // Front nose tapers smoothly narrower than the full carbody half-width (0.1035)
    expect(frontTipMaxX).toBeGreaterThan(0.01);
    expect(frontTipMaxX).toBeLessThan(0.072);

    // Widened charcoal-rubber accordion gangway stays clearly readable without emissive washout
    expect(gwBox.max.x - gwBox.min.x).toBeGreaterThanOrEqual(0.15);
    expect(assets.materials.gangwayMat.color.getHexString()).toBe('263244');
    expect(assets.materials.gangwayMat.emissive.getHexString()).toBe('000000');

    assets.disposeAtlases();
    Object.values(assets.geometries).forEach((g) => g.dispose());
    Object.values(assets.materials).forEach((m) => m.dispose());
  });

  it('prevents coach collisions and keeps visible gangway & door gaps across both negative-gap and positive-gap corridors', () => {
    expect(MIN_INTER_CAR_GAP_WU).toBeCloseTo(0.07, 4);
    expect(MIN_COACH_WORLD_SPACING_WU).toBeCloseTo(COACH_SCENE_LENGTH_WU + 0.07, 4);
    expect(MIN_LOCO_COACH_WORLD_SPACING_WU).toBeCloseTo(
      LOCOMOTIVE_SCENE_HALF_LEN + COACH_SCENE_HALF_LEN + 0.07,
      4
    );

    const testCases: readonly CorridorDataset[] = [
      csmtSbcDataset,
      ublBgmDataset,
      mrjPuneDataset,
      dataset,
      masCbeDataset,
    ];

    for (const corridorData of testCases) {
      const curve = buildCorridorCurve(corridorData.corridor.waypoints);
      const totalKm = corridorData.corridor.totalDistanceKm;
      const wuPerKm = curve.getLength() / totalKm;
      const station = corridorData.stations[1]!;

      for (const train of corridorData.trains.slice(0, 3)) {
        const spec = getTrainConsistSpec(train.category);
        const leadSpacingKm =
          computeCoupledWorldSpacing(spec.carSpacingKm, wuPerKm, false) / wuPerKm;
        let curKm = mapConsistLeadKm(
          station.distanceKm,
          spec.totalUnits,
          leadSpacingKm,
          train.direction,
          totalKm
        );
        const prevPos = new THREE.Vector3();
        const prevTan = new THREE.Vector3();
        const prevLat = new THREE.Vector3();
        const curPos = new THREE.Vector3();
        const curTan = new THREE.Vector3();
        const curLat = new THREE.Vector3();
        const gRear = new THREE.Vector3();
        const gFront = new THREE.Vector3();

        computeTrackPoseInto(
          curve,
          train,
          corridorData.stations,
          curKm,
          totalKm,
          prevPos,
          prevTan,
          prevLat,
          spec.isEmu ? undefined : LOCO_BOGIE_HALF_SPAN_KM
        );

        for (let u = 1; u < spec.totalUnits; u++) {
          const isLocoGap = u === 1 && !spec.isEmu;
          const baseSpacingKm = isLocoGap ? LOCO_COACH_SPACING_KM : spec.carSpacingKm;
          const worldSpacing = computeCoupledWorldSpacing(baseSpacingKm, wuPerKm, isLocoGap);
          const spacingKm = worldSpacing / wuPerKm;
          curKm = advanceCoupledUnitKm(
            curve,
            train,
            corridorData.stations,
            curKm,
            prevPos,
            spacingKm,
            worldSpacing,
            totalKm
          );
          computeTrackPoseInto(curve, train, corridorData.stations, curKm, totalKm, curPos, curTan, curLat);

          const prevHalfLen = isLocoGap ? LOCOMOTIVE_SCENE_HALF_LEN : COACH_SCENE_HALF_LEN;
          gRear.copy(prevPos).addScaledVector(prevTan, -prevHalfLen);
          gFront.copy(curPos).addScaledVector(curTan, COACH_SCENE_HALF_LEN);
          const signedGap = gRear.clone().sub(gFront).dot(prevTan);

          expect(
            signedGap,
            `${corridorData.corridor.id} ${train.trainNumber} unit ${u - 1}->${u} gap`
          ).toBeGreaterThanOrEqual(0.065);
          expect(computeGangwaySpanLength(gRear, gFront)).toBeGreaterThan(signedGap + 0.045);

          prevPos.copy(curPos);
          prevTan.copy(curTan);
        }
      }
    }
  });

  it('prevents terminal train stacking, switch-throat fouling, and overlapping badges', () => {
    // Completed terminal HALTED rakes hide off-corridor unless selected; RUNNING rakes remain visible
    const nightIso = '2026-12-20T19:15:00.000Z';
    const nightSim = createSimulationState(dataset, nightIso);
    const nightSnap = computeFleetTelemetry(dataset, nightSim, nightIso);
    const nightMask = computeTerminalTrainVisibilityMask(
      dataset.trains,
      nightSnap.telemetryByTrain,
      dataset.stations,
      nightSnap.assignedPlatformsByTrain,
      dataset.corridor.totalDistanceKm,
      null
    );
    dataset.trains.forEach((t, i) => {
      if (nightSnap.telemetryByTrain[t.trainNumber]?.status === 'RUNNING') {
        expect((nightMask & (1 << i)) !== 0).toBe(true);
      }
    });

    // Label decluttering hides overlapping badges (< 2.8 wu) and compacts parallel ones (2.8..5.8 wu)
    const t0 = dataset.trains[0]!.trainNumber;
    const t1 = dataset.trains[1]!.trainNumber;
    const t2 = dataset.trains[2]!.trainNumber;
    const poses: Record<string, { position: THREE.Vector3; tangent: THREE.Vector3; lateral: THREE.Vector3 }> = {
      [t0]: { position: new THREE.Vector3(10, 0.2, 10), tangent: new THREE.Vector3(0, 0, 1), lateral: new THREE.Vector3(1, 0, 0) },
      [t1]: { position: new THREE.Vector3(10.8, 0.2, 10.6), tangent: new THREE.Vector3(0, 0, 1), lateral: new THREE.Vector3(1, 0, 0) },
      [t2]: { position: new THREE.Vector3(13.8, 0.2, 10), tangent: new THREE.Vector3(0, 0, 1), lateral: new THREE.Vector3(1, 0, 0) },
    };
    const fakeTel: Record<string, TrainTelemetry> = {
      [t0]: { trainNumber: t0, currentKm: 362, speedKmph: 0, delayMins: 0, status: 'HALTED', signalSource: 'SCHEDULE_INTERPOLATED', lastUpdated: nightIso },
      [t1]: { trainNumber: t1, currentKm: 362, speedKmph: 0, delayMins: 0, status: 'HALTED', signalSource: 'SCHEDULE_INTERPOLATED', lastUpdated: nightIso },
      [t2]: { trainNumber: t2, currentKm: 362, speedKmph: 0, delayMins: 0, status: 'HALTED', signalSource: 'SCHEDULE_INTERPOLATED', lastUpdated: nightIso },
    };
    const subset = dataset.trains.slice(0, 3);
    const declutter = computeDeclutteredTrainBadges(subset, poses, fakeTel, 0b111, 'FULL', t0);
    expect((declutter.hiddenMask & 0b001) !== 0).toBe(false);
    expect((declutter.hiddenMask & 0b010) !== 0).toBe(true);
    expect((declutter.hiddenMask & 0b100) !== 0).toBe(false);
    expect((declutter.compactMask & 0b100) !== 0).toBe(true);

    // Full 16-unit consist length stays untouched on standard mainline corridors (SBC-MAS)
    const mailSpec = getTrainConsistSpec('Mail/Express');
    const sbcCurve = buildCorridorCurve(dataset.corridor.waypoints);
    const sbcWuPerKm = sbcCurve.getLength() / dataset.corridor.totalDistanceKm;
    expect(
      computeStationBerthUnitLimit(dataset.stations, dataset.corridor.totalDistanceKm, sbcWuPerKm, mailSpec)
    ).toBe(mailSpec.totalUnits);

    // Compressed short branches cap active consist units cleanly inside switch-throat berth limits
    const sbcStation = dataset.stations[0]!;
    const tightBerth = computeStationBerthLimits(
      sbcStation,
      dataset.corridor.totalDistanceKm,
      dataset.stations,
      DEFAULT_BERTH_FOULING_MARGIN_KM
    );
    expect(sbcBerthCheck(tightBerth.berthEndKm)).toBeGreaterThan(0);
    function sbcBerthCheck(v: number) {
      return v;
    }
    expect(
      computeStationBerthUnitLimit(dataset.stations, dataset.corridor.totalDistanceKm, 1.2, mailSpec)
    ).toBeLessThan(mailSpec.totalUnits);

    // SBC-TK-ASK Station View coach-to-rail projection holds 12629 inside its reserved PF 3 berth spline while 16579 clears SBC ladder
    const sbcTkCurve = buildCorridorCurve(sbcTkAskDataset.corridor.waypoints);
    const sbcTkWuPerKm = sbcTkCurve.getLength() / sbcTkAskDataset.corridor.totalDistanceKm;
    const t16579 = sbcTkAskDataset.trains.find((t) => t.trainNumber === '16579')!;
    const t12629 = sbcTkAskDataset.trains.find((t) => t.trainNumber === '12629')!;
    const sbcStationTk = sbcTkAskDataset.stations[0]!;
    const sbcBerthTk = computeStationBerthLimits(
      sbcStationTk,
      sbcTkAskDataset.corridor.totalDistanceKm,
      sbcTkAskDataset.stations
    );
    const overlapTel: Record<string, TrainTelemetry> = {
      '16579': {
        trainNumber: '16579',
        currentKm: 8.2,
        speedKmph: 52,
        delayMins: 0,
        status: 'RUNNING',
        signalSource: 'CELL_TOWER',
        lastUpdated: nightIso,
      },
      '12629': {
        trainNumber: '12629',
        currentKm: 5.4,
        speedKmph: 35,
        delayMins: 0,
        status: 'RUNNING',
        signalSource: 'CELL_TOWER',
        lastUpdated: nightIso,
      },
    };
    const spec12629 = getTrainConsistSpec(t12629.category);
    const unitSpacing12629 =
      computeCoupledWorldSpacing(spec12629.carSpacingKm, sbcTkWuPerKm, false) / sbcTkWuPerKm;
    const exclusions = resolveStationViewThroatExclusions(
      sbcTkAskDataset.stations,
      sbcTkAskDataset.trains,
      overlapTel,
      undefined,
      sbcTkAskDataset.corridor.totalDistanceKm,
      {
        '16579': (getTrainConsistSpec(t16579.category).totalUnits - 1) * unitSpacing12629,
        '12629': (spec12629.totalUnits - 1) * unitSpacing12629,
      }
    );
    const hold12629 = exclusions.holdsByTrain['12629']!;
    expect(hold12629).toBeDefined();
    expect(hold12629.reason).toBe('STARTER_BERTH_HOLD');
    let heldLeadKm = mapConsistLeadKm(
      hold12629.heldRawKm,
      spec12629.totalUnits,
      unitSpacing12629,
      t12629.direction,
      sbcTkAskDataset.corridor.totalDistanceKm
    );
    if (hold12629.maxLeadKm !== undefined) heldLeadKm = Math.min(heldLeadKm, hold12629.maxLeadKm);
    expect(heldLeadKm).toBeLessThanOrEqual(sbcBerthTk.berthEndKm);

    const pOut = new THREE.Vector3();
    const tOut = new THREE.Vector3();
    const lOut = new THREE.Vector3();
    const pf3Overrides = exclusions.stickyPlatformByTrain['12629'];
    computeTrackPoseInto(
      sbcTkCurve,
      t12629,
      sbcTkAskDataset.stations,
      heldLeadKm,
      sbcTkAskDataset.corridor.totalDistanceKm,
      pOut,
      tOut,
      lOut,
      LOCO_BOGIE_HALF_SPAN_KM,
      pf3Overrides
    );
    const centerPt = sbcTkCurve.getPointAt(
      kmToProgress(heldLeadKm, sbcTkAskDataset.corridor.totalDistanceKm)
    );
    const lateralSigned = pOut.clone().sub(centerPt).dot(lOut);
    expect(lateralSigned).toBeCloseTo(getPlatformTrackOffset(3), 2);
    expect(
      computeTrainTrackOffset(
        t12629,
        sbcTkAskDataset.stations,
        heldLeadKm,
        sbcTkAskDataset.corridor.totalDistanceKm,
        pf3Overrides
      )
    ).toBeCloseTo(getPlatformTrackOffset(3), 4);

    // Off-screen / far-horizon `<Html>` train badges (like 16579 at Km 55.7 when viewing SBC) are masked cleanly
    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
    cam.position.set(10, 5, 10);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    const mask = computeOffscreenTrainBadgeMask(
      [t16579, t12629],
      {
        '16579': {
          position: new THREE.Vector3(-210, 0.2, 0),
          tangent: new THREE.Vector3(-1, 0, 0),
          lateral: new THREE.Vector3(0, 0, 1),
        },
        '12629': {
          position: new THREE.Vector3(0, 0.2, 0),
          tangent: new THREE.Vector3(1, 0, 0),
          lateral: new THREE.Vector3(0, 0, 1),
        },
      },
      0b11,
      cam,
      'STATION'
    );
    expect((mask & 0b01) !== 0).toBe(true);
    expect((mask & 0b10) !== 0).toBe(false);
  });

  it('allocates articulated loco-to-first-coach CBC coupler bridges for every loco-hauled train while preserving coach gangways', () => {
    const assets = createTrainFleetAssets();
    const { locoCouplerGeo, gangwayGeo } = assets.geometries;
    expect(locoCouplerGeo).toBeDefined();
    expect(locoCouplerGeo.attributes.position!.count).toBeGreaterThan(0);

    locoCouplerGeo.computeBoundingBox();
    const lcBox = locoCouplerGeo.boundingBox!;
    expect(lcBox.max.z - lcBox.min.z).toBeCloseTo(1, 2);
    expect(lcBox.min.y).toBeGreaterThanOrEqual(0.04);
    expect(lcBox.max.y).toBeLessThanOrEqual(0.08);
    // Leaves shared coach-to-coach gangway geometry untouched
    gangwayGeo.computeBoundingBox();
    expect(gangwayGeo.boundingBox!.max.y).toBeGreaterThanOrEqual(0.258);
    expect(gangwayGeo.boundingBox!.max.y).toBeLessThanOrEqual(0.27);

    // Every loco-hauled train (Mail/Express, Shatabdi, Intercity) gets 1 locoCouplerSlot on unit 0 and null gangwaySlot on unit 0,
    // while EMU trainsets (Vande Bharat) get 0 locoCouplerSlots and retain EMU gangway parity.
    const sampleTrains = dataset.trains;
    const layout = buildConsistRenderLayout(sampleTrains);
    const locoTrainsCount = sampleTrains.filter(
      (t) => !getTrainConsistSpec(t.category).isEmu
    ).length;
    expect(layout.counts.locoCount).toBe(locoTrainsCount);
    expect(layout.counts.locoCouplerCount).toBe(locoTrainsCount);

    sampleTrains.forEach((train, trainIdx) => {
      const spec = getTrainConsistSpec(train.category);
      const trainSlots = layout.slots.filter((s) => s.trainIdx === trainIdx);
      const unit0 = trainSlots[0]!;
      const unit1 = trainSlots[1]!;
      if (spec.isEmu) {
        expect(unit0.locoCouplerSlot).toBeNull();
        expect(unit0.gangwaySlot).not.toBeNull();
      } else {
        expect(unit0.locoCouplerSlot).not.toBeNull();
        expect(unit0.gangwaySlot).toBeNull();
      }
      expect(unit1.gangwaySlot).not.toBeNull();
    });

    // Articulated span at minimum loco-to-coach spacing (0.80693 wu -> 0.0700 wu wall gap) embeds cleanly into both ends
    const locoRearTip = new THREE.Vector3(0, 0, -LOCOMOTIVE_SCENE_HALF_LEN);
    const coachFrontWall = new THREE.Vector3(0, 0, -MIN_LOCO_COACH_WORLD_SPACING_WU + COACH_SCENE_HALF_LEN);
    const bridgeSpan = computeGangwaySpanLength(locoRearTip, coachFrontWall);
    expect(bridgeSpan).toBeGreaterThan(locoRearTip.distanceTo(coachFrontWall) + 0.05);

    assets.disposeAtlases();
    Object.values(assets.geometries).forEach((g) => g.dispose());
    Object.values(assets.materials).forEach((m) => m.dispose());
  });

  it('clamps consists strictly clear of mid-corridor stub termini (START & END), eliminates 12623 platform kink, and enforces short-corridor endpoint buffer clearance', () => {
    // 1) Stitched 12512-style mid-corridor START terminus at MAS (901.7 km) with realistic ~3.7 wu/km scale
    const totalKm12512 = 1200;
    const wp12512 = [
      { lat: 8.5241, lng: 76.9244, elevationMeters: 12 }, // TVCN (0)
      { lat: 9.9816, lng: 76.2999, elevationMeters: 5 }, // ERS (~220)
      { lat: 11.0018, lng: 76.9628, elevationMeters: 411 }, // CBE (~420)
      { lat: 12.9718, lng: 79.1382, elevationMeters: 216 }, // KPD (771.7)
      { lat: 13.0827, lng: 80.275, elevationMeters: 7 }, // MAS (901.7)
      { lat: 14.1489, lng: 79.8505, elevationMeters: 18 }, // GDR (1037.7)
      { lat: 15.5057, lng: 80.0499, elevationMeters: 10 }, // OGL (1200)
    ].map((p) => ({ ...p, ...projectLatLngToWorld(p.lat, p.lng, p.elevationMeters) }));
    const curve12512 = buildCorridorCurve(wp12512);
    const wuPerKm12512 = curve12512.getLength() / totalKm12512;
    const stations12512: Station[] = [
      {
        code: 'TVCN',
        name: 'Thiruvananthapuram North',
        distanceKm: 0,
        platforms: 6,
        isJunction: false,
        isTerminus: true,
        terminusEnd: 'START',
        lat: 8.52,
        lng: 76.92,
      },
      {
        code: 'KPD',
        name: 'Katpadi Jn',
        distanceKm: 771.7,
        platforms: 5,
        isJunction: true,
        lat: 12.97,
        lng: 79.13,
      },
      {
        code: 'MAS',
        name: 'MGR Chennai Central',
        distanceKm: 901.7,
        platforms: 12,
        isJunction: true,
        isTerminus: true,
        terminusEnd: 'START',
        lat: 13.0827,
        lng: 80.275,
      },
      {
        code: 'GDR',
        name: 'Gudur Jn',
        distanceKm: 1037.7,
        platforms: 5,
        isJunction: true,
        lat: 14.1489,
        lng: 79.8505,
      },
      {
        code: 'GKP',
        name: 'Gorakhpur Jn',
        distanceKm: totalKm12512,
        platforms: 10,
        isJunction: true,
        isTerminus: true,
        terminusEnd: 'END',
        lat: 14.4426,
        lng: 79.9865,
      },
    ];
    const layouts12512 = stations12512.map((s) =>
      computeStationTrackLayout(s, totalKm12512, stations12512)
    );
    const connectors12512 = computeTerminusReversingConnectors(
      curve12512,
      layouts12512,
      totalKm12512,
      isLatLngInsideIndiaMainland
    );
    const bounds12512 = buildMidTerminusStopBounds(layouts12512, connectors12512, totalKm12512);
    expect(bounds12512).toHaveLength(1);
    expect(bounds12512[0]?.stationCode).toBe('MAS');
    expect(bounds12512[0]?.terminusEnd).toBe('START');
    expect(bounds12512[0]?.deadEndKm).toBeCloseTo(901.7, 3);

    // computeStationBerthLimits must recognize mid-corridor START terminus
    const masStartStation = stations12512.find((s) => s.code === 'MAS')!;
    const masStartBerth = computeStationBerthLimits(masStartStation, totalKm12512, stations12512);
    expect(masStartBerth.isStartTerminus).toBe(true);
    expect(masStartBerth.isEndTerminus).toBe(false);
    expect(masStartBerth.berthStartKm).toBeCloseTo(901.7, 3);
    expect(masStartBerth.berthEndKm).toBeLessThan(bounds12512[0]!.bayEndKm);

    const train20633: Train = {
      trainNumber: '20633',
      name: 'Thiruvananthapuram-Chennai Vande Bharat',
      category: 'Vande Bharat',
      direction: 'DOWN',
      stops: [
        { stationCode: 'TVCN', distanceKm: 0, arr: null, dep: '06:20', haltMins: 0, platform: 1 },
        { stationCode: 'KPD', distanceKm: 771.7, arr: '15:40', dep: '15:42', haltMins: 2, platform: 2 },
        { stationCode: 'MAS', distanceKm: 901.7, arr: '17:45', dep: null, haltMins: 0, platform: 3 },
      ],
    };
    const train12623: Train = {
      trainNumber: '12623',
      name: 'Chennai-Thiruvananthapuram Mail',
      category: 'Mail/Express',
      direction: 'UP',
      stops: [
        { stationCode: 'MAS', distanceKm: 901.7, arr: null, dep: '19:45', haltMins: 0, platform: 4 },
        { stationCode: 'KPD', distanceKm: 771.7, arr: '21:30', dep: '21:35', haltMins: 5, platform: 2 },
        { stationCode: 'TVCN', distanceKm: 0, arr: '09:00', dep: null, haltMins: 0, platform: 2 },
      ],
    };

    const bodyClearKm =
      (Math.max(COACH_SCENE_HALF_LEN, LOCOMOTIVE_SCENE_HALF_LEN) + 0.08) / wuPerKm12512;
    const masPf4Offset = getPlatformTrackOffset(4);
    for (const tr of [train20633, train12623]) {
      const spec = getTrainConsistSpec(tr.category);
      const activeUnits = computeStationBerthUnitLimit(
        stations12512,
        totalKm12512,
        wuPerKm12512,
        spec
      );
      const leadSpacingKm =
        computeCoupledWorldSpacing(spec.carSpacingKm, wuPerKm12512, false) / wuPerKm12512;
      let curKm = mapConsistLeadKm(
        901.7,
        activeUnits,
        leadSpacingKm,
        tr.direction,
        totalKm12512,
        wuPerKm12512,
        bounds12512
      );
      const prevPos = new THREE.Vector3();
      const prevTan = new THREE.Vector3();
      const prevLat = new THREE.Vector3();
      const minClamp = 901.7 + bodyClearKm;

      for (let u = 0; u < activeUnits; u++) {
        if (u > 0) {
          const isLocoGap = u === 1 && !spec.isEmu;
          const baseSpacingKm = isLocoGap ? LOCO_COACH_SPACING_KM : spec.carSpacingKm;
          const worldSpacing = computeCoupledWorldSpacing(baseSpacingKm, wuPerKm12512, isLocoGap);
          curKm = advanceCoupledUnitKm(
            curve12512,
            tr,
            stations12512,
            curKm,
            prevPos,
            worldSpacing / wuPerKm12512,
            worldSpacing,
            totalKm12512,
            undefined,
            connectors12512,
            minClamp,
            totalKm12512 - bodyClearKm
          );
        }
        const halfLenKm =
          (u === 0 && !spec.isEmu ? LOCOMOTIVE_SCENE_HALF_LEN : COACH_SCENE_HALF_LEN) /
          wuPerKm12512;
        // Zero coach/loco end-wall may ever cross MAS concourse buffer stops (901.7)
        expect(curKm - halfLenKm).toBeGreaterThan(901.7);
        // Every unit sits inside MAS flat platform bay (no mainline lateral snap kink on 12623)
        expect(curKm).toBeLessThanOrEqual(bounds12512[0]!.bayEndKm + 0.02);
        if (tr.trainNumber === '12623') {
          expect(computeTrainTrackOffset(tr, stations12512, curKm, totalKm12512)).toBeCloseTo(
            masPf4Offset,
            4
          );
        }
        computeTrackPoseInto(
          curve12512,
          tr,
          stations12512,
          curKm,
          totalKm12512,
          prevPos,
          prevTan,
          prevLat,
          u === 0 && !spec.isEmu ? LOCO_BOGIE_HALF_SPAN_KM : undefined,
          undefined,
          connectors12512
        );
      }
    }

    // 2) Stitched 12511-style mid-corridor END terminus at MAS (2357.0 km)
    const totalKm12511 = 3258.7;
    const stations12511: Station[] = [
      {
        code: 'GKP',
        name: 'Gorakhpur Jn',
        distanceKm: 0,
        platforms: 10,
        isJunction: true,
        isTerminus: true,
        terminusEnd: 'START',
        lat: 14.4426,
        lng: 79.9865,
      },
      {
        code: 'GDR',
        name: 'Gudur Jn',
        distanceKm: 2221.0,
        platforms: 5,
        isJunction: true,
        lat: 14.1489,
        lng: 79.8505,
      },
      {
        code: 'MAS',
        name: 'MGR Chennai Central',
        distanceKm: 2357.0,
        platforms: 12,
        isJunction: true,
        isTerminus: true,
        terminusEnd: 'END',
        lat: 13.0827,
        lng: 80.275,
      },
      {
        code: 'KPD',
        name: 'Katpadi Jn',
        distanceKm: 2487.0,
        platforms: 5,
        isJunction: true,
        lat: 12.97,
        lng: 79.13,
      },
      {
        code: 'TVCN',
        name: 'Thiruvananthapuram North',
        distanceKm: totalKm12511,
        platforms: 6,
        isJunction: false,
        isTerminus: true,
        terminusEnd: 'END',
        lat: 8.52,
        lng: 76.92,
      },
    ];
    const masEndStation = stations12511.find((s) => s.code === 'MAS')!;
    const masEndBerth = computeStationBerthLimits(masEndStation, totalKm12511, stations12511);
    expect(masEndBerth.isStartTerminus).toBe(false);
    expect(masEndBerth.isEndTerminus).toBe(true);
    expect(masEndBerth.berthEndKm).toBeCloseTo(2357.0, 3);
    expect(masEndBerth.berthStartKm).toBeGreaterThan(2352.5);

    const layouts12511 = stations12511.map((s) =>
      computeStationTrackLayout(s, totalKm12511, stations12511)
    );
    const wp12511 = [...wp12512].reverse();
    const curve12511 = buildCorridorCurve(wp12511);
    const wuPerKm12511 = Math.max(3.5, curve12511.getLength() / totalKm12511);
    const connectors12511 = computeTerminusReversingConnectors(
      curve12511,
      layouts12511,
      totalKm12511,
      isLatLngInsideIndiaMainland
    );
    const bounds12511 = buildMidTerminusStopBounds(layouts12511, connectors12511, totalKm12511);
    expect(bounds12511).toHaveLength(1);
    expect(bounds12511[0]?.terminusEnd).toBe('END');

    const mailSpec = getTrainConsistSpec('Mail/Express');
    const leadSpacing12511 =
      computeCoupledWorldSpacing(mailSpec.carSpacingKm, wuPerKm12511, false) / wuPerKm12511;
    const leadKm12511 = mapConsistLeadKm(
      2357.0,
      mailSpec.totalUnits,
      leadSpacing12511,
      'DOWN',
      totalKm12511,
      wuPerKm12511,
      bounds12511
    );
    const tailKm12511 = leadKm12511 - (mailSpec.totalUnits - 1) * leadSpacing12511;
    expect(leadKm12511 + LOCOMOTIVE_SCENE_HALF_LEN / wuPerKm12511).toBeLessThan(2357.0);
    expect(tailKm12511).toBeGreaterThanOrEqual(bounds12511[0]!.bayStartKm);

    // 3) Short-corridor endpoint world-space buffer clearance (PNVL-CSMT 49 km & TVCN-QLN 57.7 km)
    for (const shortDs of [pnvlCsmtDataset, tvcnQlnDataset]) {
      const sCurve = buildCorridorCurve(shortDs.corridor.waypoints);
      const sTotal = shortDs.corridor.totalDistanceKm;
      const sWuPerKm = sCurve.getLength() / sTotal;
      for (const tr of shortDs.trains.slice(0, 2)) {
        const spec = getTrainConsistSpec(tr.category);
        const activeUnits = computeStationBerthUnitLimit(shortDs.stations, sTotal, sWuPerKm, spec);
        const leadSpacingKm =
          computeCoupledWorldSpacing(spec.carSpacingKm, sWuPerKm, false) / sWuPerKm;
        const startLeadKm = mapConsistLeadKm(
          0,
          activeUnits,
          leadSpacingKm,
          'DOWN',
          sTotal,
          sWuPerKm
        );
        const startTailKm = startLeadKm - (activeUnits - 1) * leadSpacingKm;
        expect(startTailKm * sWuPerKm - COACH_SCENE_HALF_LEN).toBeGreaterThan(0.05);

        const endLeadKm = mapConsistLeadKm(
          sTotal,
          activeUnits,
          leadSpacingKm,
          'UP',
          sTotal,
          sWuPerKm
        );
        const endTailKm = endLeadKm + (activeUnits - 1) * leadSpacingKm;
        expect((sTotal - endTailKm) * sWuPerKm - COACH_SCENE_HALF_LEN).toBeGreaterThan(0.05);
      }
    }
  });

  it('routes RUNNING trains inside a clipped stub-terminus gap along the C1 reversing-throat connector curve without dead-end straddling', () => {
    const totalKm = 300;
    const waypoints = [
      { lat: 12.97, lng: 79.13, elevationMeters: 216 }, // KPD (0)
      { lat: 13.0827, lng: 80.275, elevationMeters: 7 }, // MAS (150, START stub terminus)
      { lat: 14.1489, lng: 79.8505, elevationMeters: 18 }, // GDR (300)
    ].map((p) => ({ ...p, ...projectLatLngToWorld(p.lat, p.lng, p.elevationMeters) }));
    const curve = buildCorridorCurve(waypoints);
    const wuPerKm = curve.getLength() / totalKm;
    const stations: Station[] = [
      {
        code: 'KPD',
        name: 'Katpadi Jn',
        distanceKm: 0,
        platforms: 5,
        isJunction: true,
        isTerminus: true,
        terminusEnd: 'START',
        lat: 12.97,
        lng: 79.13,
      },
      {
        code: 'MAS',
        name: 'MGR Chennai Central',
        distanceKm: 150,
        platforms: 12,
        isJunction: true,
        isTerminus: true,
        terminusEnd: 'START',
        lat: 13.0827,
        lng: 80.275,
      },
      {
        code: 'GDR',
        name: 'Gudur Jn',
        distanceKm: totalKm,
        platforms: 5,
        isJunction: true,
        isTerminus: true,
        terminusEnd: 'END',
        lat: 14.1489,
        lng: 79.8505,
      },
    ];
    const layouts = stations.map((s) => computeStationTrackLayout(s, totalKm, stations));
    const connectors = computeTerminusReversingConnectors(
      curve,
      layouts,
      totalKm,
      isLatLngInsideIndiaMainland
    );
    expect(connectors).toHaveLength(1);
    const conn = connectors[0]!;
    const bounds = buildMidTerminusStopBounds(layouts, connectors, totalKm);

    const train12512: Train = {
      trainNumber: '12512',
      name: 'Gorakhpur Rapti Sagar SF Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      stops: [
        { stationCode: 'KPD', distanceKm: 0, arr: null, dep: '20:50', haltMins: 0, platform: 2 },
        { stationCode: 'MAS', distanceKm: 150, arr: '23:05', dep: '23:35', haltMins: 30, platform: 5 },
        { stationCode: 'GDR', distanceKm: totalKm, arr: '01:40', dep: null, haltMins: 0, platform: 2 },
      ],
    };
    const spec = getTrainConsistSpec(train12512.category);
    const leadSpacingKm = computeCoupledWorldSpacing(spec.carSpacingKm, wuPerKm, false) / wuPerKm;

    // Sample both midpoint of the clipped gap AND near the deadEndKm boundary
    const midGapKm = (conn.gap.minKm + conn.gap.maxKm) * 0.5;
    for (const rawKm of [midGapKm, conn.gap.maxKm - 0.5]) {
      let curKm = mapConsistLeadKm(
        rawKm,
        spec.totalUnits,
        leadSpacingKm,
        train12512.direction,
        totalKm,
        wuPerKm,
        bounds
      );
      expect(curKm).toBeLessThan(conn.gap.maxKm);

      const prevPos = new THREE.Vector3();
      const prevTan = new THREE.Vector3();
      const prevLat = new THREE.Vector3();
      const curPos = new THREE.Vector3();
      const curTan = new THREE.Vector3();
      const curLat = new THREE.Vector3();
      const gRear = new THREE.Vector3();
      const gFront = new THREE.Vector3();

      computeTrackPoseInto(
        curve,
        train12512,
        stations,
        curKm,
        totalKm,
        prevPos,
        prevTan,
        prevLat,
        LOCO_BOGIE_HALF_SPAN_KM,
        undefined,
        connectors
      );

      // Lead unit sits right on connector.curve (offset by DEFAULT_TRACK_HALF_SPACING), NOT on the clipped baseCurve
      const expectedU = (conn.gap.maxKm - curKm) / (conn.gap.maxKm - conn.gap.minKm);
      const connCenter = conn.curve.getPointAt(Math.min(1, Math.max(0, expectedU)));
      const baseCenter = curve.getPointAt(kmToProgress(curKm, totalKm));
      const horizDistToConn = Math.hypot(prevPos.x - connCenter.x, prevPos.z - connCenter.z);
      const horizDistToBase = Math.hypot(prevPos.x - baseCenter.x, prevPos.z - baseCenter.z);
      expect(horizDistToConn).toBeCloseTo(DEFAULT_TRACK_HALF_SPACING, 1);
      expect(horizDistToBase).toBeGreaterThan(2.0);

      for (let u = 1; u < spec.totalUnits; u++) {
        const isLocoGap = u === 1;
        const baseSpacingKm = isLocoGap ? LOCO_COACH_SPACING_KM : spec.carSpacingKm;
        const worldSpacing = computeCoupledWorldSpacing(baseSpacingKm, wuPerKm, isLocoGap);
        curKm = advanceCoupledUnitKm(
          curve,
          train12512,
          stations,
          curKm,
          prevPos,
          worldSpacing / wuPerKm,
          worldSpacing,
          totalKm,
          undefined,
          connectors
        );
        expect(curKm).toBeLessThan(conn.gap.maxKm);
        computeTrackPoseInto(
          curve,
          train12512,
          stations,
          curKm,
          totalKm,
          curPos,
          curTan,
          curLat,
          undefined,
          undefined,
          connectors
        );

        const prevHalfLen = isLocoGap ? LOCOMOTIVE_SCENE_HALF_LEN : COACH_SCENE_HALF_LEN;
        gRear.copy(prevPos).addScaledVector(prevTan, -prevHalfLen);
        gFront.copy(curPos).addScaledVector(curTan, COACH_SCENE_HALF_LEN);
        const signedGap = gRear.clone().sub(gFront).dot(prevTan);
        expect(signedGap).toBeGreaterThanOrEqual(0.06);

        prevPos.copy(curPos);
        prevTan.copy(curTan);
      }
    }
  });

  it('hides completed idle HALTED rakes at mid-corridor stub termini unless explicitly selected, while keeping pre-departure and mid-journey rakes visible', () => {
    const totalKm = 3258.7;
    const stations: Station[] = [
      { code: 'TVCN', name: 'Thiruvananthapuram North', distanceKm: 0, platforms: 6, isJunction: false, isTerminus: true, terminusEnd: 'START' },
      { code: 'MAS', name: 'MGR Chennai Central', distanceKm: 901.7, platforms: 12, isJunction: true, isTerminus: true, terminusEnd: 'START' },
      { code: 'GKP', name: 'Gorakhpur Jn', distanceKm: totalKm, platforms: 10, isJunction: true, isTerminus: true, terminusEnd: 'END' },
    ];
    const t20633: Train = {
      trainNumber: '20633',
      name: 'Thiruvananthapuram-Chennai Vande Bharat',
      category: 'Vande Bharat',
      direction: 'DOWN',
      stops: [
        { stationCode: 'TVCN', distanceKm: 0, arr: null, dep: '06:20', haltMins: 0, platform: 1 },
        { stationCode: 'MAS', distanceKm: 901.7, arr: '17:45', dep: null, haltMins: 0, platform: 3 },
      ],
    };
    const t12623: Train = {
      trainNumber: '12623',
      name: 'Chennai-Thiruvananthapuram Mail',
      category: 'Mail/Express',
      direction: 'UP',
      stops: [
        { stationCode: 'MAS', distanceKm: 901.7, arr: null, dep: '19:45', haltMins: 0, platform: 4 },
        { stationCode: 'TVCN', distanceKm: 0, arr: '09:00', dep: null, haltMins: 0, platform: 2 },
      ],
    };
    const t12512: Train = {
      trainNumber: '12512',
      name: 'Gorakhpur Rapti Sagar SF Express',
      category: 'Mail/Express',
      direction: 'DOWN',
      stops: [
        { stationCode: 'TVCN', distanceKm: 0, arr: null, dep: '06:35', haltMins: 0, platform: 1 },
        { stationCode: 'MAS', distanceKm: 901.7, arr: '23:05', dep: '23:35', haltMins: 30, platform: 5 },
        { stationCode: 'GKP', distanceKm: totalKm, arr: '15:15', dep: null, haltMins: 0, platform: 8 },
      ],
    };
    const trains = [t20633, t12623, t12512];
    const nowIso = '2027-01-01T12:58:00.000Z';
    const telemetry: Record<string, TrainTelemetry> = {
      '20633': {
        trainNumber: '20633',
        currentKm: 901.7,
        speedKmph: 0,
        delayMins: 0,
        status: 'HALTED',
        signalSource: 'SCHEDULE_INTERPOLATED',
        lastUpdated: nowIso,
      },
      '12623': {
        trainNumber: '12623',
        currentKm: 901.7,
        speedKmph: 0,
        delayMins: 0,
        status: 'HALTED',
        signalSource: 'SCHEDULE_INTERPOLATED',
        lastUpdated: nowIso,
      },
      '12512': {
        trainNumber: '12512',
        currentKm: 901.7,
        speedKmph: 0,
        delayMins: 0,
        status: 'HALTED',
        signalSource: 'SCHEDULE_INTERPOLATED',
        lastUpdated: nowIso,
      },
    };

    // Unselected completed 20633 at MAS hides; pre-departure 12623 and mid-journey 12512 stay visible
    const maskWith12512 = computeTerminalTrainVisibilityMask(
      trains,
      telemetry,
      stations,
      undefined,
      totalKm,
      '12512'
    );
    expect((maskWith12512 & (1 << 0)) !== 0).toBe(false);
    expect((maskWith12512 & (1 << 1)) !== 0).toBe(true);
    expect((maskWith12512 & (1 << 2)) !== 0).toBe(true);

    // Explicitly selecting 20633 restores its visibility
    const maskWith20633 = computeTerminalTrainVisibilityMask(
      trains,
      telemetry,
      stations,
      undefined,
      totalKm,
      '20633'
    );
    expect((maskWith20633 & (1 << 0)) !== 0).toBe(true);
    expect((maskWith20633 & (1 << 1)) !== 0).toBe(true);
    expect((maskWith20633 & (1 << 2)) !== 0).toBe(true);
  });
});
