import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import {
  COACH_LONGITUDINAL_SCALE,
  COACH_REAL_LENGTH_M,
  COACH_SCENE_LENGTH_WU,
  LOCOMOTIVE_SCENE_LENGTH_WU,
  buildSeatsForCoach,
} from '../engine/coachLayout';
import { buildCorridorCurve } from '../engine/routeMath';
import type { CorridorDataset } from '../types/railway';
import { OHE_WIRE_HEIGHT, OHE_WIRE_RADIUS } from './CorridorTrack';
import { createIndiaMapAssets } from './IndiaMap';
import {
  CAR_SPACING_KM,
  LOCO_BOGIE_HALF_SPAN_KM,
  LOCO_COACH_SPACING_KM,
  LOCOMOTIVE_REAL_LENGTH_M,
  LOCOMOTIVE_TO_COACH_LENGTH_RATIO,
  MAX_SEAT_BADGES,
  PANTOGRAPH_CONTACT_Y,
  SEAT_ATLAS_COLS,
  SEAT_ATLAS_ROWS,
  TRAIN_BADGE_LOD_THRESHOLDS,
  TRAIN_RAIL_ELEVATION,
  advanceCoupledUnitKm,
  advanceSmoothRenderKm,
  buildConsistRenderLayout,
  clampFrameDelta,
  computeSeatBadgeUvOffset,
  computeTrackPoseInto,
  computeTrainBadgeLodTier,
  createTrainFleetAssets,
  mapConsistLeadKm,
  shouldRenderCorridorHtmlLabels,
  shouldRenderTrainBadge,
  updateSeatBadgeMeshAppearance,
} from './TrainFleet';
import { mergeAndDispose } from './geometryUtils';

const dataset = rawDataset as CorridorDataset;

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
  });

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
  });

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
});
