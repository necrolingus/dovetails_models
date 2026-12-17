import * as THREE from 'three';

let manifoldModule = null;
let manifoldInitPromise = null;

/**
 * Initializes the manifold-3d WASM boolean CSG engine once and caches it.
 */
export async function initCSGEngine() {
  if (manifoldModule) return manifoldModule;
  if (manifoldInitPromise) return manifoldInitPromise;

  manifoldInitPromise = (async () => {
    try {
      const modFactory = (await import('manifold-3d')).default;
      const wasm = await modFactory({
        locateFile: () => 'https://cdn.jsdelivr.net/npm/manifold-3d@3.0.0/manifold.wasm',
      });
      if (typeof wasm.setup === 'function') {
        wasm.setup();
      }
      manifoldModule = wasm;
      return wasm;
    } catch (err) {
      console.error('Manifold WASM failed to load:', err);
      return null;
    }
  })();

  return manifoldInitPromise;
}

/**
 * Normalizes an uploaded/created Three.js BufferGeometry into Z-up print bed space:
 * X/Y centered at 0, min Z resting at 0, flat normals computed.
 */
export function prepareSTLGeometry(rawGeometry) {
  const geo = rawGeometry.index ? rawGeometry.toNonIndexed() : rawGeometry.clone();
  const posAttr = geo.getAttribute('position');
  if (!posAttr || posAttr.count < 3) {
    throw new Error('STL geometry contains no valid triangles.');
  }

  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const cx = (bb.min.x + bb.max.x) * 0.5;
  const cy = (bb.min.y + bb.max.y) * 0.5;
  const minZ = bb.min.z;

  geo.translate(-cx, -cy, -minZ);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  geo.computeVertexNormals();
  return geo;
}

/**
 * Welds unindexed triangle vertices via quantized spatial hashing and builds a Manifold.
 * Returns `{ manifold, vertexCount, triangleCount, isManifold }`.
 */
export function geometryToManifold(wasm, geometry) {
  if (!wasm) throw new Error('Manifold CSG engine is not ready.');

  const { Manifold, Mesh } = wasm;
  const posAttr = geometry.getAttribute('position');
  const indexAttr = geometry.getIndex();

  const invSnap = 1e4; // 0.0001 mm vertex weld precision
  const vertMap = new Map();
  const uniqueCoords = [];
  const triIndices = [];

  const getVertCoord = (idx, out) => {
    out[0] = posAttr.getX(idx);
    out[1] = posAttr.getY(idx);
    out[2] = posAttr.getZ(idx);
  };

  const getOrAddVertex = (x, y, z) => {
    const qx = Math.round(x * invSnap);
    const qy = Math.round(y * invSnap);
    const qz = Math.round(z * invSnap);
    const key = `${qx},${qy},${qz}`;
    const existing = vertMap.get(key);
    if (existing !== undefined) return existing;
    const newIdx = uniqueCoords.length / 3;
    uniqueCoords.push(x, y, z);
    vertMap.set(key, newIdx);
    return newIdx;
  };

  const totalVerts = indexAttr ? indexAttr.count : posAttr.count;
  const triCount = Math.floor(totalVerts / 3);
  const p0 = [0, 0, 0];
  const p1 = [0, 0, 0];
  const p2 = [0, 0, 0];

  for (let t = 0; t < triCount; t++) {
    const raw0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const raw1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const raw2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

    getVertCoord(raw0, p0);
    getVertCoord(raw1, p1);
    getVertCoord(raw2, p2);

    const i0 = getOrAddVertex(p0[0], p0[1], p0[2]);
    const i1 = getOrAddVertex(p1[0], p1[1], p1[2]);
    const i2 = getOrAddVertex(p2[0], p2[1], p2[2]);

    if (i0 === i1 || i1 === i2 || i2 === i0) continue;

    // Skip zero-area degenerate triangles
    const ax = p1[0] - p0[0];
    const ay = p1[1] - p0[1];
    const az = p1[2] - p0[2];
    const bx = p2[0] - p0[0];
    const by = p2[1] - p0[1];
    const bz = p2[2] - p0[2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    if (cx * cx + cy * cy + cz * cz < 1e-14) continue;

    triIndices.push(i0, i1, i2);
  }

  if (triIndices.length < 12) {
    throw new Error('Mesh does not contain enough valid triangles for a 3D solid.');
  }

  const mesh = new Mesh({
    numProp: 3,
    vertProperties: new Float32Array(uniqueCoords),
    triVerts: new Uint32Array(triIndices),
  });
  if (typeof mesh.merge === 'function') {
    mesh.merge();
  }

  const manifold = new Manifold(mesh);
  const status = typeof manifold.status === 'function' ? manifold.status() : null;
  const isEmpty = manifold.isEmpty();

  if (isEmpty) {
    manifold.delete();
    throw new Error(
      'Uploaded STL is not a closed watertight manifold (check for open holes or inverted faces).'
    );
  }

  return {
    manifold,
    vertexCount: uniqueCoords.length / 3,
    triangleCount: triIndices.length / 3,
    isManifold:
      status === null ||
      status === 0 ||
      status?.value === 0 ||
      String(status).includes('NoError'),
  };
}

/**
 * Converts a Manifold solid to a clean unindexed THREE.BufferGeometry with flat normals.
 */
export function manifoldToGeometry(manifold) {
  const mesh = manifold.getMesh();
  const outVerts = mesh.vertProperties;
  const outTris = mesh.triVerts;
  const numProp = mesh.numProp || 3;
  const triCount = outTris.length / 3;

  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const norm = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = outTris[t * 3] * numProp;
    const i1 = outTris[t * 3 + 1] * numProp;
    const i2 = outTris[t * 3 + 2] * numProp;

    vA.set(outVerts[i0], outVerts[i0 + 1], outVerts[i0 + 2]);
    vB.set(outVerts[i1], outVerts[i1 + 1], outVerts[i1 + 2]);
    vC.set(outVerts[i2], outVerts[i2 + 1], outVerts[i2 + 2]);

    ab.subVectors(vB, vA);
    ac.subVectors(vC, vA);
    norm.crossVectors(ab, ac);
    if (norm.lengthSq() > 1e-18) norm.normalize();

    const base = t * 9;
    positions[base] = vA.x;
    positions[base + 1] = vA.y;
    positions[base + 2] = vA.z;
    positions[base + 3] = vB.x;
    positions[base + 4] = vB.y;
    positions[base + 5] = vB.z;
    positions[base + 6] = vC.x;
    positions[base + 7] = vC.y;
    positions[base + 8] = vC.z;

    normals[base] = norm.x;
    normals[base + 1] = norm.y;
    normals[base + 2] = norm.z;
    normals[base + 3] = norm.x;
    normals[base + 4] = norm.y;
    normals[base + 5] = norm.z;
    normals[base + 6] = norm.x;
    normals[base + 7] = norm.y;
    normals[base + 8] = norm.z;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Generates a guaranteed watertight, outward-wound Manifold from a closed 2D polygon
 * extruded along Z from `z0` to `z1` (`z1 > z0`), with optional tip/base chamfer bevels.
 *
 * The 2D profile must be star-shaped around its centroid (true for dovetails, circles, hex,
 * teardrop, and chamfered rectangles) so centroid-fan caps are clean and non-self-intersecting.
 */
export function createPrismManifold(
  wasm,
  profile2D,
  z0,
  z1,
  { chamferStart = 0, chamferEnd = 0 } = {}
) {
  const { Manifold, Mesh } = wasm;
  if (z1 <= z0 + 1e-4) {
    throw new Error('Prism height must be positive.');
  }

  // Ensure CCW 2D winding
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  const n = profile2D.length;
  for (let i = 0; i < n; i++) {
    const a = profile2D[i];
    const b = profile2D[(i + 1) % n];
    area2 += a[0] * b[1] - b[0] * a[1];
    cx += a[0];
    cy += a[1];
  }
  cx /= n;
  cy /= n;

  const ring = area2 >= 0 ? profile2D.map((p) => [p[0], p[1]]) : [...profile2D].reverse().map((p) => [p[0], p[1]]);

  const insetRing = (inset) => {
    if (inset <= 1e-5) return ring;
    // Offset each edge inward by `inset` along its inward normal and intersect adjacent edges
    const lines = [];
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      // For CCW ring, inward normal is (-dy/len, dx/len)
      const nx = -dy / len;
      const ny = dx / len;
      lines.push({
        px: a[0] + nx * inset,
        py: a[1] + ny * inset,
        dx: dx / len,
        dy: dy / len,
      });
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      const l1 = lines[(i - 1 + n) % n];
      const l2 = lines[i];
      const det = l1.dx * l2.dy - l1.dy * l2.dx;
      if (Math.abs(det) < 1e-5) {
        out.push([l2.px, l2.py]);
      } else {
        const rx = l2.px - l1.px;
        const ry = l2.py - l1.py;
        const t = (rx * l2.dy - ry * l2.dx) / det;
        out.push([l1.px + t * l1.dx, l1.py + t * l1.dy]);
      }
    }
    // Check that inset ring didn't invert around centroid
    let newArea = 0;
    for (let i = 0; i < n; i++) {
      const a = out[i];
      const b = out[(i + 1) % n];
      newArea += a[0] * b[1] - b[0] * a[1];
    }
    if (newArea <= 1e-4) {
      // Fallback: uniform scale toward centroid to 25%
      return ring.map((p) => [cx + (p[0] - cx) * 0.25, cy + (p[1] - cy) * 0.25]);
    }
    return out;
  };

  const height = z1 - z0;
  const maxTotalChamfer = height * 0.48;
  const cStart = Math.max(0, Math.min(chamferStart, maxTotalChamfer));
  const cEnd = Math.max(0, Math.min(chamferEnd, maxTotalChamfer));

  // Build stacked Z rings
  const rings = [];
  if (cStart > 0.02) {
    rings.push({ z: z0, pts: insetRing(cStart) });
    rings.push({ z: z0 + cStart, pts: ring });
  } else {
    rings.push({ z: z0, pts: ring });
  }

  if (cEnd > 0.02) {
    rings.push({ z: z1 - cEnd, pts: ring });
    rings.push({ z: z1, pts: insetRing(cEnd) });
  } else {
    rings.push({ z: z1, pts: ring });
  }

  const verts = [];
  const tris = [];

  for (const r of rings) {
    for (let i = 0; i < n; i++) {
      verts.push(r.pts[i][0], r.pts[i][1], r.z);
    }
  }

  // Bottom center & top center vertices for clean fan caps
  const bottomCenterIdx = verts.length / 3;
  verts.push(cx, cy, rings[0].z);
  const topCenterIdx = verts.length / 3;
  verts.push(cx, cy, rings[rings.length - 1].z);

  // Bottom cap (normal pointing -Z)
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    tris.push(bottomCenterIdx, next, i);
  }

  // Side bands
  for (let rIdx = 0; rIdx < rings.length - 1; rIdx++) {
    const base0 = rIdx * n;
    const base1 = (rIdx + 1) * n;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const a = base0 + i;
      const b = base0 + next;
      const c = base1 + next;
      const d = base1 + i;
      tris.push(a, b, c);
      tris.push(a, c, d);
    }
  }

  // Top cap (normal pointing +Z)
  const topBase = (rings.length - 1) * n;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    tris.push(topCenterIdx, topBase + i, topBase + next);
  }

  const mesh = new Mesh({
    numProp: 3,
    vertProperties: new Float32Array(verts),
    triVerts: new Uint32Array(tris),
  });
  return new Manifold(mesh);
}

/**
 * Generates a standard 3D-printing Binary STL byte buffer from a THREE.BufferGeometry.
 * Supports `orientationMode`:
 *   - 'original': exports exact coordinates
 *   - 'dropZ': translates part so minZ = 0
 *   - 'layFlat': rotates part so `layNormal` points toward -Z (rests on cut face), then drops to Z = 0
 */
export function buildBinarySTL(
  geometry,
  { orientationMode = 'dropZ', layNormal = null } = {}
) {
  const geo = geometry.index ? geometry.toNonIndexed() : geometry.clone();

  if (orientationMode === 'layFlat' && layNormal && layNormal.lengthSq() > 1e-6) {
    const from = layNormal.clone().normalize();
    const to = new THREE.Vector3(0, 0, -1);
    const quat = new THREE.Quaternion().setFromUnitVectors(from, to);
    geo.applyQuaternion(quat);
  }

  if (orientationMode === 'dropZ' || orientationMode === 'layFlat') {
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    if (bb) {
      geo.translate(0, 0, -bb.min.z);
    }
  }

  const posAttr = geo.getAttribute('position');
  const triCount = Math.floor(posAttr.count / 3);
  const bufferLength = 84 + triCount * 50;
  const arrayBuffer = new ArrayBuffer(bufferLength);
  const view = new DataView(arrayBuffer);

  const headerText = 'SplitCraft STL Binary Export (mm, Z-up)';
  for (let i = 0; i < 80; i++) {
    view.setUint8(i, i < headerText.length ? headerText.charCodeAt(i) : 0);
  }
  view.setUint32(80, triCount, true);

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const norm = new THREE.Vector3();

  let offset = 84;
  for (let t = 0; t < triCount; t++) {
    const i = t * 3;
    vA.fromBufferAttribute(posAttr, i);
    vB.fromBufferAttribute(posAttr, i + 1);
    vC.fromBufferAttribute(posAttr, i + 2);

    ab.subVectors(vB, vA);
    ac.subVectors(vC, vA);
    norm.crossVectors(ab, ac);
    if (norm.lengthSq() > 1e-18) norm.normalize();

    view.setFloat32(offset, norm.x, true);
    view.setFloat32(offset + 4, norm.y, true);
    view.setFloat32(offset + 8, norm.z, true);

    view.setFloat32(offset + 12, vA.x, true);
    view.setFloat32(offset + 16, vA.y, true);
    view.setFloat32(offset + 20, vA.z, true);

    view.setFloat32(offset + 24, vB.x, true);
    view.setFloat32(offset + 28, vB.y, true);
    view.setFloat32(offset + 32, vB.z, true);

    view.setFloat32(offset + 36, vC.x, true);
    view.setFloat32(offset + 40, vC.y, true);
    view.setFloat32(offset + 44, vC.z, true);

    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  geo.dispose();
  return new Uint8Array(arrayBuffer);
}
