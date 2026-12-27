import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { buildCorridorCurve, projectLatLngToWorld, WORLD_UNITS_PER_DEG_LAT } from '../engine/routeMath';
import type { Corridor } from '../types/railway';
import { finalizeGeometry } from './geometryUtils';

export interface IndiaMapProps {
  corridor: Corridor;
}

type LatLng = readonly [number, number];

// Simplified accurate coastal & international boundary polygon of mainland India [lat, lng]
const INDIA_MAINLAND_COAST: readonly LatLng[] = [
  [8.08, 77.55], // Kanyakumari
  [8.46, 76.91], // Thiruvananthapuram coast
  [8.85, 76.54], // Kollam coast
  [9.15, 76.45], // Kayamkulam coast
  [9.93, 76.27], // Kochi
  [11.25, 75.78], // Kozhikode
  [11.87, 75.35], // Kannur
  [12.5, 74.98], // Kasaragod
  [12.76, 74.85], // Talapady / KA-KL coast
  [12.86, 74.815], // Mangaluru coast
  [13.09, 74.76], // Mulki coast
  [13.35, 74.7], // Udupi / Malpe coast
  [13.63, 74.66], // Kundapura coast
  [13.98, 74.53], // Bhatkal coast
  [14.8, 74.11], // Karwar
  [15.01, 74.0], // Canacona coast
  [15.27, 73.91], // Colva / Madgaon coast
  [15.49, 73.79], // Goa
  [16.99, 73.31], // Ratnagiri
  [18.9, 72.78], // Mumbai / Colaba
  [19.4, 72.76], // Vasai coast
  [19.72, 72.7], // Palghar coast
  [20.95, 72.83], // Surat coast
  [21.75, 72.15], // Gulf of Khambhat
  [20.71, 70.98], // Diu
  [21.64, 69.62], // Porbandar
  [22.47, 69.07], // Okha
  [22.85, 70.05], // Gulf of Kutch
  [23.25, 68.62], // Kutch west
  [23.82, 68.52], // Kori Creek
  [24.3, 69.5],
  [24.75, 71.1], // Rajasthan border
  [26.2, 70.2],
  [27.5, 70.35],
  [29.1, 72.8],
  [30.9, 74.55], // Punjab border
  [32.45, 74.65],
  [33.75, 74.05],
  [34.65, 73.8],
  [35.85, 74.5],
  [37.05, 74.95], // Northern crown
  [36.25, 76.6],
  [35.4, 77.95], // Karakoram
  [34.15, 79.25], // Ladakh
  [32.75, 78.75],
  [31.45, 78.95], // Himachal
  [30.25, 80.65], // Uttarakhand
  [28.85, 80.1],
  [27.75, 82.05], // UP-Nepal
  [27.25, 84.5], // Bihar-Nepal
  [26.55, 87.95],
  [27.85, 88.15], // Sikkim west
  [27.95, 88.85], // Sikkim east
  [26.9, 88.95],
  [26.85, 91.6], // Assam-Bhutan
  [27.45, 92.6],
  [28.95, 94.6], // Arunachal
  [28.25, 97.35], // Kibithu eastern tip
  [26.85, 95.35], // Nagaland
  [25.1, 94.75], // Manipur
  [23.6, 93.35], // Mizoram
  [22.1, 92.9], // Mizoram south
  [23.8, 91.25], // Tripura
  [25.15, 92.45], // Meghalaya
  [25.55, 89.85],
  [26.3, 89.45],
  [25.25, 88.85], // West Bengal
  [23.2, 88.85],
  [21.65, 88.25], // Sundarbans
  [21.55, 87.1], // Balasore
  [20.25, 86.7], // Paradip
  [19.35, 85.05], // Chilika
  [17.7, 83.33], // Visakhapatnam
  [16.6, 82.25], // Kakinada
  [15.85, 80.85], // Machilipatnam
  [14.45, 80.15], // Nellore
  [13.55, 80.28], // Pulicat
  [13.22, 80.33], // Ennore coast
  [13.1, 80.305], // Chennai Harbour / Royapuram
  [13.04, 80.29], // Marina / Santhome
  [12.96, 80.27], // Thiruvanmiyur coast
  [12.62, 80.2], // Mahabalipuram coast
  [11.93, 79.83], // Puducherry
  [10.3, 79.85], // Point Calimere
  [9.28, 79.31], // Rameswaram
  [8.78, 78.15], // Thoothukudi
];

const SRI_LANKA_COAST: readonly LatLng[] = [
  [9.82, 80.22],
  [8.58, 81.23],
  [7.45, 81.83],
  [6.12, 81.12],
  [5.92, 80.55],
  [6.93, 79.84],
  [8.95, 79.88],
  [9.65, 80.02],
];

// India state border polylines using exact shared tri-junction coordinates (no parallel double lines)
const STATE_BORDER_PATHS: readonly (readonly LatLng[])[] = [
  // Karnataka interior border (with GA, MH, TS, AP, TN, KL)
  [
    [14.8, 74.11],
    [15.75, 74.35],
    [16.65, 74.45],
    [17.35, 75.7],
    [18.15, 76.9],
    [17.85, 77.65],
    [16.5, 77.55],
    [15.2, 77.05],
    [14.1, 77.35],
    [13.25, 77.95],
    [12.75, 78.32],
    [12.15, 77.75],
    [11.65, 76.65],
    [12.1, 75.85],
    [12.76, 74.85],
  ],
  // Tamil Nadu / Kerala-AP boundary
  [
    [8.08, 77.55],
    [9.45, 77.28],
    [10.8, 76.78],
    [11.65, 76.65],
    [12.15, 77.75],
    [12.75, 78.32],
    [12.6, 78.7],
    [13.12, 79.12],
    [13.38, 79.68],
    [13.55, 80.28],
  ],
  // Andhra Pradesh / Telangana-Odisha boundary
  [
    [13.55, 80.28],
    [13.38, 79.68],
    [13.12, 79.12],
    [12.6, 78.7],
    [12.75, 78.32],
    [13.25, 77.95],
    [14.1, 77.35],
    [15.2, 77.05],
    [15.9, 77.9],
    [16.4, 79.5],
    [17.55, 80.95],
    [18.3, 82.65],
    [19.05, 84.75],
  ],
  // Maharashtra boundary (single GJ-MH border from coast to tri-junction [21.45, 74.35], then east & south to KA/TS)
  [
    [20.22, 72.76],
    [21.45, 74.35],
    [21.45, 77.75],
    [21.15, 80.35],
    [19.65, 80.25],
    [18.75, 79.95],
    [19.25, 77.85],
    [18.15, 76.9],
  ],
  // Telangana-Chhattisgarh-Odisha northern leg from shared tri-junction [18.75, 79.95] & [17.55, 80.95]
  [
    [17.55, 80.95],
    [18.75, 79.95],
  ],
  // Gujarat-MP-Rajasthan boundary branching from [21.45, 74.35]
  [
    [21.45, 74.35],
    [23.15, 74.35],
    [24.55, 72.85],
    [24.3, 71.1],
  ],
  // Rajasthan-MP-UP-Haryana border
  [
    [23.15, 74.35],
    [24.65, 75.85],
    [25.35, 76.85],
    [26.85, 77.85],
    [28.45, 76.15],
    [29.1, 72.8],
  ],
  // Madhya Pradesh-UP-Chhattisgarh border
  [
    [26.85, 77.85],
    [25.25, 78.65],
    [24.65, 80.65],
    [24.25, 82.65],
    [22.15, 84.05],
    [21.15, 80.35],
  ],
  // Chhattisgarh-Odisha-Jharkhand border
  [
    [19.65, 80.25],
    [19.35, 82.35],
    [21.45, 83.75],
    [22.15, 84.05],
    [22.45, 86.75],
    [21.55, 87.1],
  ],
  // UP-Delhi-Uttarakhand-Haryana-Punjab borders
  [
    [26.85, 77.85],
    [28.65, 77.35],
    [29.85, 77.45],
    [30.25, 80.65],
  ],
  [
    [28.45, 76.15],
    [29.85, 77.45],
    [31.45, 78.95],
  ],
  [
    [30.9, 74.55],
    [30.45, 76.45],
    [29.85, 77.45],
  ],
  [
    [32.45, 74.65],
    [32.35, 76.85],
    [31.45, 78.95],
  ],
  // UP-Bihar-Jharkhand-West Bengal borders
  [
    [27.25, 84.5],
    [25.25, 83.85],
    [24.25, 82.65],
  ],
  [
    [25.25, 88.85],
    [24.65, 86.85],
    [23.85, 85.25],
    [22.15, 84.05],
  ],
  [
    [24.65, 86.85],
    [23.2, 86.95],
    [22.45, 86.75],
  ],
];

/**
 * Returns whether a WGS84 point falls strictly inside the extruded India mainland coast polygon.
 */
export function isLatLngInsideIndiaMainland(lat: number, lng: number): boolean {
  const coastPoly = INDIA_MAINLAND_COAST.map(([cLat, cLng]) =>
    projectLatLngToWorld(cLat, cLng, 0)
  );
  const p = projectLatLngToWorld(lat, lng, 0);
  return pointInPolygon(p.worldX, p.worldZ, coastPoly);
}

/**
 * Returns the minimum XZ planar distance (in world units) from a WGS84 point
 * to the nearest India mainland coastline segment.
 */
export function computeDistanceToIndiaCoastlineWu(lat: number, lng: number): number {
  const coastPoly = INDIA_MAINLAND_COAST.map(([cLat, cLng]) =>
    projectLatLngToWorld(cLat, cLng, 0)
  );
  const p = projectLatLngToWorld(lat, lng, 0);
  let minSq = Infinity;
  for (let i = 0; i < coastPoly.length; i++) {
    const a = coastPoly[i]!;
    const b = coastPoly[(i + 1) % coastPoly.length]!;
    const vx = b.worldX - a.worldX;
    const vz = b.worldZ - a.worldZ;
    const lenSq = vx * vx + vz * vz;
    const t =
      lenSq > 1e-12
        ? Math.max(0, Math.min(1, ((p.worldX - a.worldX) * vx + (p.worldZ - a.worldZ) * vz) / lenSq))
        : 0;
    const dx = p.worldX - (a.worldX + t * vx);
    const dz = p.worldZ - (a.worldZ + t * vz);
    const sq = dx * dx + dz * dz;
    if (sq < minSq) minSq = sq;
  }
  return Math.sqrt(minSq);
}

function pointInPolygon(x: number, z: number, poly: readonly { worldX: number; worldZ: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]!.worldX;
    const zi = poly[i]!.worldZ;
    const xj = poly[j]!.worldX;
    const zj = poly[j]!.worldZ;

    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Evaluates smooth South Indian / Deccan Plateau terrain elevation in worldY
 * descending from Bengaluru (~920m -> ~6.4 worldY) toward coastal Chennai (~6m -> 0.0 worldY).
 */
export function computeDeccanTerrainY(worldX: number, worldZ: number): number {
  const s = WORLD_UNITS_PER_DEG_LAT / 212;
  // Plateau center around Karnataka/Mysuru-Bengaluru highlands scaled cleanly with WORLD_UNITS_PER_DEG_LAT
  const dx = (worldX + 350 * s) / (215 * s);
  const dz = (worldZ - 15 * s) / (260 * s);
  const radial = Math.exp(-(dx * dx + dz * dz) * 0.72);

  // Smooth Eastern Ghats coastal drop eastward past lng ~78.5E
  const coastalDrop = 1 / (1 + Math.exp((worldX + 75 * s) / (68 * s)));
  // Taper cleanly near west coast (Mangaluru)
  const westTaper = 1 / (1 + Math.exp(-(worldX + 495 * s) / (48 * s)));

  return Math.max(0, 6.55 * radial * coastalDrop * westTaper);
}

function createOceanGridTexture(): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    const fallback = new THREE.DataTexture(new Uint8Array([4, 8, 18, 255]), 1, 1);
    fallback.needsUpdate = true;
    return fallback as unknown as THREE.CanvasTexture;
  }

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#040812';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.05)';
    ctx.lineWidth = 1;
    const step = 64;
    for (let i = 0; i <= size; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(size, i);
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(36, 36);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function buildExtrudedLandmass(
  coords: readonly LatLng[],
  thickness: number,
  topY: number,
  label: string
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  coords.forEach(([lat, lng], idx) => {
    const p = projectLatLngToWorld(lat, lng, 0);
    // rotateX(-Math.PI / 2) maps shape (x, -worldZ) -> world (x, z_extrude, worldZ)
    if (idx === 0) shape.moveTo(p.worldX, -p.worldZ);
    else shape.lineTo(p.worldX, -p.worldZ);
  });
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, topY - thickness, 0);
  return finalizeGeometry(geo, label);
}

function buildCoastOutline(coords: readonly LatLng[], yOffset: number, label: string): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = coords.map(([lat, lng]) => {
    const p = projectLatLngToWorld(lat, lng, 0);
    return new THREE.Vector3(p.worldX, yOffset, p.worldZ);
  });
  if (pts.length > 0) {
    pts.push(pts[0]!.clone());
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  if (!geo.boundingSphere || !Number.isFinite(geo.boundingSphere.radius)) {
    throw new Error(`Coast outline "${label}" failed bounding sphere computation.`);
  }
  return geo;
}

function buildDeccanReliefGeometry(corridor: Corridor): THREE.BufferGeometry {
  const coastPoly = INDIA_MAINLAND_COAST.map(([lat, lng]) => projectLatLngToWorld(lat, lng, 0));
  const curve = buildCorridorCurve(corridor.waypoints);
  const corridorPts: { x: number; y: number; z: number }[] = [];
  const tmpPt = new THREE.Vector3();
  const splineSamples = 180;
  for (let i = 0; i <= splineSamples; i++) {
    curve.getPointAt(i / splineSamples, tmpPt);
    corridorPts.push({ x: tmpPt.x, y: tmpPt.y, z: tmpPt.z });
  }

  const latMin = 8.05;
  const latMax = 18.2;
  const lngMin = 73.6;
  const lngMax = 81.4;
  const rows = 84;
  const cols = 92;

  const gridPts: { x: number; y: number; z: number; inside: boolean }[][] = [];
  for (let r = 0; r <= rows; r++) {
    const rowPts: { x: number; y: number; z: number; inside: boolean }[] = [];
    const lat = latMin + (r / rows) * (latMax - latMin);
    for (let c = 0; c <= cols; c++) {
      const lng = lngMin + (c / cols) * (lngMax - lngMin);
      const p = projectLatLngToWorld(lat, lng, 0);
      const inside = pointInPolygon(p.worldX, p.worldZ, coastPoly);

      let y = inside ? computeDeccanTerrainY(p.worldX, p.worldZ) : -0.05;

      // Guarantee terrain stays cleanly below the entire SBC-MAS spline corridor & station yards
      if (inside && corridorPts.length > 0) {
        let minDistSq = Infinity;
        let nearestTrackY = y;
        for (const wp of corridorPts) {
          const d2 = (p.worldX - wp.x) ** 2 + (p.worldZ - wp.z) ** 2;
          if (d2 < minDistSq) {
            minDistSq = d2;
            nearestTrackY = wp.y;
          }
        }
        if (minDistSq < 32 * 32) {
          y = Math.min(y, Math.max(-0.04, nearestTrackY - 0.35));
        }
      }

      rowPts.push({ x: p.worldX, y, z: p.worldZ, inside });
    }
    gridPts.push(rowPts);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const lowColor = new THREE.Color('#0c1526');
  const midColor = new THREE.Color('#13223b');
  const highColor = new THREE.Color('#1a2e4d');
  const tmpColor = new THREE.Color();

  const pushTri = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number },
    cPt: { x: number; y: number; z: number }
  ) => {
    for (const v of [a, b, cPt]) {
      positions.push(v.x, v.y, v.z);
      const t = Math.min(1, Math.max(0, v.y / 6.6));
      if (t < 0.45) {
        tmpColor.copy(lowColor).lerp(midColor, t / 0.45);
      } else {
        tmpColor.copy(midColor).lerp(highColor, (t - 0.45) / 0.55);
      }
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = gridPts[r]![c]!;
      const b = gridPts[r]![c + 1]!;
      const d = gridPts[r + 1]![c]!;
      const e = gridPts[r + 1]![c + 1]!;

      if (a.inside && b.inside && e.inside) pushTri(a, b, e);
      if (a.inside && e.inside && d.inside) pushTri(a, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return finalizeGeometry(geo, 'deccanReliefGeo');
}

function buildStateBordersGeometry(corridor: Corridor): THREE.BufferGeometry {
  const pts: number[] = [];
  const corridorPts = corridor.waypoints.map((w) => ({
    x: w.worldX,
    y: w.worldY,
    z: w.worldZ,
  }));

  const evalHeight = (wx: number, wz: number) => {
    let y = computeDeccanTerrainY(wx, wz);
    let minDistSq = Infinity;
    let nearestTrackY = y;
    for (const wp of corridorPts) {
      const d2 = (wx - wp.x) ** 2 + (wz - wp.z) ** 2;
      if (d2 < minDistSq) {
        minDistSq = d2;
        nearestTrackY = wp.y;
      }
    }
    if (minDistSq < 18 * 18) {
      y = Math.min(y, Math.max(-0.04, nearestTrackY - 0.24));
    }
    return Math.max(0.02, y) + 0.14;
  };

  for (const path of STATE_BORDER_PATHS) {
    for (let i = 0; i < path.length - 1; i++) {
      const [latA, lngA] = path[i]!;
      const [latB, lngB] = path[i + 1]!;
      const pA = projectLatLngToWorld(latA, lngA, 0);
      const pB = projectLatLngToWorld(latB, lngB, 0);

      // Subdivide each border leg so lines drape smoothly over Deccan Plateau slope
      const segs = 6;
      for (let s = 0; s < segs; s++) {
        const t0 = s / segs;
        const t1 = (s + 1) / segs;
        const x0 = pA.worldX + (pB.worldX - pA.worldX) * t0;
        const z0 = pA.worldZ + (pB.worldZ - pA.worldZ) * t0;
        const x1 = pA.worldX + (pB.worldX - pA.worldX) * t1;
        const z1 = pA.worldZ + (pB.worldZ - pA.worldZ) * t1;
        pts.push(x0, evalHeight(x0, z0), z0, x1, evalHeight(x1, z1), z1);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return finalizeGeometry(geo, 'stateBordersGeo');
}

export function createIndiaMapAssets(corridor: Corridor) {
  const oceanTex = createOceanGridTexture();
  const oceanGeo = finalizeGeometry(new THREE.PlaneGeometry(18000, 18000), 'oceanPlaneGeo');
  const oceanMat = new THREE.MeshStandardMaterial({
    color: '#08101f',
    map: oceanTex,
    roughness: 0.96,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: 4,
    polygonOffsetUnits: 4,
  });

  const indiaLandGeo = buildExtrudedLandmass(INDIA_MAINLAND_COAST, 0.28, -0.04, 'indiaMainlandGeo');
  const sriLankaGeo = buildExtrudedLandmass(SRI_LANKA_COAST, 0.28, -0.04, 'sriLankaGeo');
  const landMat = new THREE.MeshStandardMaterial({
    color: '#111e36',
    roughness: 0.92,
    metalness: 0.06,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });

  const indiaCoastGeo = buildCoastOutline(INDIA_MAINLAND_COAST, 0.14, 'indiaCoastOutlineGeo');
  const sriLankaCoastGeo = buildCoastOutline(SRI_LANKA_COAST, 0.14, 'sriLankaCoastOutlineGeo');
  const coastMat = new THREE.LineBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.92,
    fog: false,
    depthWrite: false,
  });

  const deccanReliefGeo = buildDeccanReliefGeometry(corridor);
  const deccanReliefMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.04,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

  const stateBordersGeo = buildStateBordersGeometry(corridor);
  const stateBordersMat = new THREE.LineBasicMaterial({
    color: '#cbd5e1',
    transparent: true,
    opacity: 0.62,
    fog: false,
    depthWrite: false,
  });

  return {
    geometries: {
      oceanGeo,
      indiaLandGeo,
      sriLankaGeo,
      indiaCoastGeo,
      sriLankaCoastGeo,
      deccanReliefGeo,
      stateBordersGeo,
    },
    materials: {
      oceanMat,
      landMat,
      coastMat,
      deccanReliefMat,
      stateBordersMat,
    },
    textures: {
      oceanTex,
    },
  };
}

export function IndiaMap({ corridor }: IndiaMapProps) {
  const assets = useMemo(() => createIndiaMapAssets(corridor), [corridor]);
  const indiaCoastLine = useMemo(() => {
    const line = new THREE.Line(assets.geometries.indiaCoastGeo, assets.materials.coastMat);
    line.renderOrder = 4;
    line.frustumCulled = false;
    return line;
  }, [assets]);
  const sriLankaCoastLine = useMemo(() => {
    const line = new THREE.Line(assets.geometries.sriLankaCoastGeo, assets.materials.coastMat);
    line.renderOrder = 4;
    line.frustumCulled = false;
    return line;
  }, [assets]);

  useEffect(() => {
    return () => {
      Object.values(assets.geometries).forEach((g) => g.dispose());
      Object.values(assets.materials).forEach((m) => m.dispose());
      Object.values(assets.textures).forEach((t) => t.dispose());
    };
  }, [assets]);

  return (
    <group name="india-map">
      <mesh
        geometry={assets.geometries.oceanGeo}
        material={assets.materials.oceanMat}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, -0.32, -2600]}
        renderOrder={0}
      />
      <mesh
        geometry={assets.geometries.indiaLandGeo}
        material={assets.materials.landMat}
        renderOrder={1}
      />
      <mesh
        geometry={assets.geometries.sriLankaGeo}
        material={assets.materials.landMat}
        renderOrder={1}
      />
      <mesh
        geometry={assets.geometries.deccanReliefGeo}
        material={assets.materials.deccanReliefMat}
        renderOrder={2}
      />
      <primitive object={indiaCoastLine} />
      <primitive object={sriLankaCoastLine} />
      <lineSegments
        geometry={assets.geometries.stateBordersGeo}
        material={assets.materials.stateBordersMat}
        renderOrder={3}
        frustumCulled={false}
      />
    </group>
  );
}
