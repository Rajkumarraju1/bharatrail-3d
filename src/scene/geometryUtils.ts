import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Validates that a BufferGeometry has finite vertex coordinates and precomputes
 * its bounding box and bounding sphere so Three.js culling and WebGL draw calls stay safe.
 */
export function finalizeGeometry(
  geo: THREE.BufferGeometry,
  label = 'BufferGeometry'
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos || pos.count === 0) {
    throw new Error(`Geometry "${label}" has no vertex positions.`);
  }

  const arr = pos.array;
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) {
      throw new Error(`Geometry "${label}" contains non-finite vertex coordinate at index ${i}.`);
    }
  }

  if (!geo.getAttribute('normal')) {
    geo.computeVertexNormals();
  }

  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  if (!geo.boundingSphere || !Number.isFinite(geo.boundingSphere.radius)) {
    throw new Error(`Geometry "${label}" failed bounding sphere computation.`);
  }

  return geo;
}

/**
 * Safely merges heterogeneous BufferGeometries (including mixed indexed BoxGeometry
 * and non-indexed ExtrudeGeometry), normalizes attributes, disposes all inputs,
 * and validates the merged geometry.
 */
export function mergeAndDispose(
  geos: THREE.BufferGeometry[],
  label = 'mergedGeometry'
): THREE.BufferGeometry {
  if (geos.length === 0) {
    const empty = new THREE.BufferGeometry();
    empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    empty.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
    empty.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
    empty.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
    return empty;
  }

  const hasNonIndexed = geos.some((g) => g.index === null);
  const allHaveUv = geos.every((g) => g.getAttribute('uv') !== undefined);
  const prepared: THREE.BufferGeometry[] = [];
  const tempGeos: THREE.BufferGeometry[] = [];

  for (const g of geos) {
    const work = hasNonIndexed && g.index !== null ? g.toNonIndexed() : g;
    if (work !== g) {
      tempGeos.push(work);
    }
    if (!work.getAttribute('normal')) {
      work.computeVertexNormals();
    }
    if (!allHaveUv && work.getAttribute('uv')) {
      work.deleteAttribute('uv');
    }
    prepared.push(work);
  }

  const merged = mergeGeometries(prepared, false);
  for (const g of tempGeos) g.dispose();
  for (const g of geos) g.dispose();

  if (!merged) {
    throw new Error(`Failed to merge geometries for "${label}".`);
  }

  return finalizeGeometry(merged, label);
}
