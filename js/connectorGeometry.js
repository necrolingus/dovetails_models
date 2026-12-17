import * as THREE from 'three';
import { createPrismManifold } from './meshUtils.js';

/**
 * Computes the plane-local orthonormal basis for a cut definition.
 * Local coordinates:
 *   +z = plane normal (Side B is z > 0, Side A is z < 0)
 *   +v = slide / vertical-aligned axis in the cut plane (rotated by cut.slideAngleDeg)
 *   +u = v x normal (horizontal seam axis in the cut plane)
 */
export function getCutPlaneFrame(cut) {
  const origin = new THREE.Vector3(
    cut.position?.[0] ?? 0,
    cut.position?.[1] ?? 0,
    cut.position?.[2] ?? 0
  );

  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(cut.rotation?.[0] ?? 0),
    THREE.MathUtils.degToRad(cut.rotation?.[1] ?? 0),
    THREE.MathUtils.degToRad(cut.rotation?.[2] ?? 0),
    'XYZ'
  );
  const quat = new THREE.Quaternion().setFromEuler(euler);

  // Default plane normal is +X so an unrotated cut slices along X
  const normal = new THREE.Vector3(1, 0, 0).applyQuaternion(quat).normalize();

  // Align vAxis as close to World +Z (vertical print direction) as possible
  const worldZ = new THREE.Vector3(0, 0, 1);
  let baseV = worldZ.clone().addScaledVector(normal, -worldZ.dot(normal));
  if (baseV.lengthSq() < 1e-5) {
    // Horizontal cut (normal ~ +/- Z): align baseV to World +Y
    const worldY = new THREE.Vector3(0, 1, 0);
    baseV = worldY.clone().addScaledVector(normal, -worldY.dot(normal));
  }
  baseV.normalize();
  const baseU = new THREE.Vector3().crossVectors(baseV, normal).normalize();

  // Apply user's in-plane slide angle rotation around `normal`
  const slideRad = THREE.MathUtils.degToRad(cut.slideAngleDeg ?? 0);
  const cosA = Math.cos(slideRad);
  const sinA = Math.sin(slideRad);
  const uAxis = new THREE.Vector3()
    .addScaledVector(baseU, cosA)
    .addScaledVector(baseV, sinA)
    .normalize();
  const vAxis = new THREE.Vector3()
    .addScaledVector(baseV, cosA)
    .addScaledVector(baseU, -sinA)
    .normalize();

  // localToWorld maps (u, v, z) -> world (x, y, z)
  const localToWorld = new THREE.Matrix4().makeBasis(uAxis, vAxis, normal);
  localToWorld.setPosition(origin);
  const worldToLocal = localToWorld.clone().invert();

  return { origin, normal, uAxis, vAxis, localToWorld, worldToLocal };
}

/**
 * Extracts 2D polygon contours at z = 0 of a plane-local Manifold.
 */
export function extractCrossSection2D(localManifold) {
  let cs = null;
  try {
    cs = localManifold.slice(0);
    const polys = cs.toPolygons();
    if (!polys || polys.length === 0) return [];
    return polys.map((ring) => ring.map((pt) => [pt[0], pt[1]]));
  } catch (err) {
    console.warn('CrossSection slice fallback:', err);
    return [];
  } finally {
    if (cs && typeof cs.delete === 'function') cs.delete();
  }
}

/**
 * Even-odd point-in-polygon check across multiple 2D rings (handles holes properly).
 */
export function isPointInsidePolygons(u, v, polygons) {
  let inside = false;
  for (const ring of polygons) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0];
      const yi = ring[i][1];
      const xj = ring[j][0];
      const yj = ring[j][1];
      const intersect =
        yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi + 1e-18) + xi;
      if (intersect) inside = !inside;
    }
  }
  return inside;
}

/**
 * Minimum distance from (u, v) to any polygon boundary segment.
 */
export function distanceToPolygonsBoundary(u, v, polygons) {
  let minSq = Infinity;
  for (const ring of polygons) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const lenSq = dx * dx + dy * dy;
      let t = 0;
      if (lenSq > 1e-12) {
        t = Math.max(0, Math.min(1, ((u - a[0]) * dx + (v - a[1]) * dy) / lenSq));
      }
      const px = a[0] + t * dx;
      const py = a[1] + t * dy;
      const dSq = (u - px) * (u - px) + (v - py) * (v - py);
      if (dSq < minSq) minSq = dSq;
    }
  }
  return Math.sqrt(minSq);
}

/**
 * Computes 2D bounding box of extracted cross-section polygons.
 */
export function getPolygonsBounds(polygons) {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const ring of polygons) {
    for (const [u, v] of ring) {
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }
  if (!Number.isFinite(minU)) {
    return { minU: 0, maxU: 0, minV: 0, maxV: 0, spanU: 0, spanV: 0, centerU: 0, centerV: 0 };
  }
  return {
    minU,
    maxU,
    minV,
    maxV,
    spanU: maxU - minU,
    spanV: maxV - minV,
    centerU: (minU + maxU) * 0.5,
    centerV: (minV + maxV) * 0.5,
  };
}

/**
 * Collects sorted intersection intervals along a scanline (`v = const` or `u = const`).
 */
function scanlineIntervals(polygons, fixedCoord, scanAlongU = true) {
  const hits = [];
  for (const ring of polygons) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const p1 = scanAlongU ? a[1] : a[0];
      const p2 = scanAlongU ? b[1] : b[0];
      const q1 = scanAlongU ? a[0] : a[1];
      const q2 = scanAlongU ? b[0] : b[1];

      if ((p1 <= fixedCoord && p2 > fixedCoord) || (p2 <= fixedCoord && p1 > fixedCoord)) {
        const t = (fixedCoord - p1) / (p2 - p1);
        hits.push(q1 + t * (q2 - q1));
      }
    }
  }
  hits.sort((a, b) => a - b);
  const intervals = [];
  for (let i = 0; i + 1 < hits.length; i += 2) {
    intervals.push([hits[i], hits[i + 1]]);
  }
  return intervals;
}

/**
 * Measures the solid interval around `(u, v)` along both `u` and `v` axes,
 * plus minimum distance to any polygon boundary.
 */
export function measureLocalSolidSpan(u, v, polygons) {
  const uIntervals = scanlineIntervals(polygons, v, true);
  let uMin = u;
  let uMax = u;
  for (const [a, b] of uIntervals) {
    if (u >= a - 1e-4 && u <= b + 1e-4) {
      uMin = a;
      uMax = b;
      break;
    }
  }

  const vIntervals = scanlineIntervals(polygons, u, false);
  let vMin = v;
  let vMax = v;
  for (const [a, b] of vIntervals) {
    if (v >= a - 1e-4 && v <= b + 1e-4) {
      vMin = a;
      vMax = b;
      break;
    }
  }

  const boundaryDist = distanceToPolygonsBoundary(u, v, polygons);
  return {
    uMin,
    uMax,
    spanU: Math.max(0, uMax - uMin),
    leftRoom: Math.max(0, u - uMin),
    rightRoom: Math.max(0, uMax - u),
    vMin,
    vMax,
    spanV: Math.max(0, vMax - vMin),
    bottomRoom: Math.max(0, v - vMin),
    topRoom: Math.max(0, vMax - v),
    boundaryDist,
  };
}

/**
 * Smart Auto-Layout: calculates safe, well-spaced `[u, v]` positions inside the solid cross-section.
 */
export function computeAutoConnectorPoints(polygons, cut) {
  if (!polygons || polygons.length === 0) return [];
  if (cut.connectorType === 'none') return [];

  const bounds = getPolygonsBounds(polygons);
  const count = Math.max(1, Math.min(12, Math.round(cut.count ?? 2)));
  const margin = Math.max(1, cut.edgeMargin ?? 10);
  const shift = cut.shiftOffset ?? 0;

  // Dovetails always slide along `v` and distribute along `u`.
  // Other connectors distribute along whichever axis is wider (`u` or `v`).
  const distributeAlongU =
    cut.connectorType === 'dovetail' ? true : bounds.spanU >= bounds.spanV;

  // Pick the solid band on the perpendicular axis that gives the widest solid span
  let bestFixed = distributeAlongU ? bounds.centerV : bounds.centerU;
  let bestIntervals = [];
  let bestLength = -1;

  const sampleSteps = 15;
  const fixedMin = distributeAlongU ? bounds.minV : bounds.minU;
  const fixedMax = distributeAlongU ? bounds.maxV : bounds.maxU;
  const fixedSpan = fixedMax - fixedMin;

  for (let s = 1; s < sampleSteps; s++) {
    const f = fixedMin + (fixedSpan * s) / sampleSteps;
    const ivs = scanlineIntervals(polygons, f, distributeAlongU);
    let totalLen = 0;
    for (const [a, b] of ivs) totalLen += b - a;
    // Slight preference for staying near center when spans tie
    const centerBias = 1 - Math.abs(s / sampleSteps - 0.5) * 0.15;
    if (totalLen * centerBias > bestLength) {
      bestLength = totalLen * centerBias;
      bestFixed = f;
      bestIntervals = ivs;
    }
  }

  if (bestIntervals.length === 0) {
    return isPointInsidePolygons(bounds.centerU, bounds.centerV, polygons)
      ? [[bounds.centerU, bounds.centerV]]
      : [];
  }

  // Merge usable intervals shrunk by edge margin (or fall back to raw intervals if thin)
  const usable = [];
  for (const [a, b] of bestIntervals) {
    const sa = a + margin;
    const sb = b - margin;
    if (sb > sa + 1) {
      usable.push([sa, sb]);
    } else if (b - a > 2) {
      const mid = (a + b) * 0.5;
      usable.push([mid - 0.25, mid + 0.25]);
    }
  }
  if (usable.length === 0) return [];

  const totalUsable = usable.reduce((acc, [a, b]) => acc + (b - a), 0);
  const points = [];

  for (let k = 0; k < count; k++) {
    const frac = count === 1 ? 0.5 : (k + 0.5) / count;
    let targetDist = frac * totalUsable;
    let chosenCoord = usable[0][0];

    for (const [a, b] of usable) {
      const len = b - a;
      if (targetDist <= len || b === usable[usable.length - 1][1]) {
        chosenCoord = a + Math.min(len, Math.max(0, targetDist));
        break;
      }
      targetDist -= len;
    }

    let u = distributeAlongU ? chosenCoord + shift : bestFixed;
    let v = distributeAlongU ? bestFixed : chosenCoord + shift;

    if (isPointInsidePolygons(u, v, polygons)) {
      // Recenter along the perpendicular axis inside the local solid interval
      // so connectors stay centered in thin walls, arches, or frame rails.
      const span = measureLocalSolidSpan(u, v, polygons);
      if (distributeAlongU && span.spanV > 0.5) {
        v = (span.vMin + span.vMax) * 0.5;
      } else if (!distributeAlongU && span.spanU > 0.5) {
        u = (span.uMin + span.uMax) * 0.5;
      }
      points.push([u, v]);
    }
  }

  // If shift moved everything outside, try unshifted center fallback
  if (points.length === 0 && isPointInsidePolygons(bounds.centerU, bounds.centerV, polygons)) {
    points.push([bounds.centerU, bounds.centerV]);
  }

  return points;
}

/**
 * Resolves effective tolerances (wall XY, depth Z, lead-in chamfer) from cut settings.
 */
function getEffectiveTolerance(cut) {
  if (!cut.toleranceEnabled) {
    return { wall: 0, depth: 0, chamfer: 0 };
  }
  const base = Math.max(0, cut.clearance ?? 0.2);
  if (cut.advancedFit) {
    return {
      wall: Math.max(0, cut.wallClearance ?? base),
      depth: Math.max(0, cut.depthClearance ?? base),
      chamfer: Math.max(0, cut.leadChamfer ?? 0.4),
    };
  }
  return {
    wall: base,
    depth: base,
    chamfer: base > 0 ? Math.min(0.4, base * 1.5) : 0,
  };
}

/**
 * Builds a 2D peg/pin profile (circle, hexagon, or 45-deg teardrop).
 * `teardrop` points toward +v (vertical up in cut plane) for support-free horizontal printing.
 */
function buildPegProfile2D(shape, radius) {
  const r = Math.max(0.4, radius);
  const pts = [];

  if (shape === 'hex') {
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 + Math.PI / 6;
      pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    return pts;
  }

  if (shape === 'teardrop') {
    // 45-degree teardrop top peak at (0, r * sqrt(2))
    const segs = 20;
    const startAngle = Math.PI * 0.75; // 135 deg
    const endAngle = Math.PI * 2.25; // 405 deg (45 deg)
    for (let i = 0; i <= segs; i++) {
      const a = startAngle + ((endAngle - startAngle) * i) / segs;
      pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    pts.push([0, r * Math.SQRT2]);
    return pts;
  }

  // Default cylinder
  const segs = 24;
  for (let i = 0; i < segs; i++) {
    const a = (i * 2 * Math.PI) / segs;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}

/**
 * Builds a 2D chamfered rectangle profile centered at (0, 0).
 */
function buildChamferedRectProfile2D(width, thickness, cornerChamfer = 0.6) {
  const hw = Math.max(0.8, width * 0.5);
  const ht = Math.max(0.6, thickness * 0.5);
  const c = Math.max(0.1, Math.min(cornerChamfer, hw * 0.4, ht * 0.4));
  return [
    [-hw + c, -ht],
    [hw - c, -ht],
    [hw, -ht + c],
    [hw, ht - c],
    [hw - c, ht],
    [-hw + c, ht],
    [-hw, ht - c],
    [-hw, -ht + c],
  ];
}

/**
 * Builds a trapezoidal dovetail 2D profile in the (u, z) plane,
 * where `u = 0` is centered, `z` runs from `zStart` (at cut face) to `zEnd` (socket tip).
 * Socket flares WIDER toward `zEnd` so the joint locks mechanically!
 *
 * `wallShrink` performs an exact parallel inward offset on the two angled side flanks
 * (shrinking perpendicular wall distance by `wallShrink`, not just horizontal width).
 */
function buildDovetailUZProfile(neckWidth, flareDeg, zStart, zEnd, wallShrink = 0) {
  const dir = zEnd >= zStart ? 1 : -1;
  const height = Math.abs(zEnd - zStart);
  const theta = THREE.MathUtils.degToRad(Math.max(4, Math.min(35, flareDeg)));
  const tanT = Math.tan(theta);
  const cosT = Math.cos(theta);

  // Horizontal offset corresponding to perpendicular `wallShrink` on angled flank
  const horizShrink = wallShrink / Math.max(0.3, cosT);
  const hwBase = Math.max(0.4, neckWidth * 0.5 - horizShrink);
  const hwTip = Math.max(0.5, hwBase + height * tanT);

  // Returns CCW ring in (u, z)
  if (dir > 0) {
    return [
      [-hwBase, zStart],
      [hwBase, zStart],
      [hwTip, zEnd],
      [-hwTip, zEnd],
    ];
  }
  return [
    [-hwTip, zEnd],
    [hwTip, zEnd],
    [hwBase, zStart],
    [-hwBase, zStart],
  ];
}

/**
 * Creates a Manifold dovetail prism along the `v` axis (`vMin` .. `vMax`),
 * centered at `uCenter`, using (u, z) profile extruded along `v` and rotated into local (u, v, z).
 */
function createDovetailSolid(
  wasm,
  uCenter,
  vMin,
  vMax,
  neckWidth,
  flareDeg,
  zStart,
  zEnd,
  wallShrink = 0,
  tipChamfer = 0
) {
  const profileUZ = buildDovetailUZProfile(neckWidth, flareDeg, zStart, zEnd, wallShrink);

  // Extrude along temporary Z axis (which represents `v`), then rotate to map (x, y, z) -> (u, v, z):
  // Let prism X = u, prism Y = -z, prism Z = v. Then rotating +90 deg around X maps:
  // (X, Y, Z) -> (X, -Z, Y) -> wait: Rx(+90): y' = -z, z' = y => to get (u, v, z):
  // Rx(-90): y' = z, z' = -y. So if prism (x, y, z) = (u, z, v) and we rotate +90 around X:
  // Rx(+90) maps (x, y, z) -> (x, -z, y) => if prism has (u, z, -v), Rx(+90) -> (u, v, z)!
  // Let's use explicit Matrix4 on the Manifold for crystal clarity:
  // We construct prism in (x = u, y = z, z_extrude = v), then apply basis:
  // local_u = 1*x, local_v = 1*z_extrude, local_z = 1*y
  // Wait: det([1,0,0; 0,0,1; 0,1,0]) = -1 (reflection flips winding!).
  // To keep det = +1 (preserve outward winding):
  // prism (x = u, y = -z, z_extrude = v) with basis: X_col=(1,0,0), Y_col=(0,0,-1), Z_col=(0,1,0) => det = +1!
  const profileXY = profileUZ.map(([u, z]) => [u, -z]);
  const cEnd = tipChamfer > 0.02 ? tipChamfer : 0;

  // For blind dovetails, bevel the ends slightly along v if tipChamfer > 0
  const raw = createPrismManifold(wasm, profileXY, vMin, vMax, {
    chamferStart: 0,
    chamferEnd: 0,
  });

  // Transform: (x, y, z_prism) -> (uCenter + x, z_prism, -y)
  // Column-major 4x4:
  // col0 = (1, 0, 0, 0)
  // col1 = (0, 0, -1, 0)
  // col2 = (0, 1, 0, 0)
  // col3 = (uCenter, 0, 0, 1)
  const mat = [
    1, 0, 0, 0,
    0, 0, -1, 0,
    0, 1, 0, 0,
    uCenter, 0, 0, 1,
  ];
  let oriented = raw.transform(mat);
  raw.delete();

  // Optional tip bevel on the dovetail front tip face (`zEnd`) if `cEnd > 0`:
  // Achieved cleanly by scaling/clipping or leaving slight depth clearance;
  // for dovetails, a 45-deg tip chamfer prism could be intersected, or we keep clean flat tip with depth clearance.
  // Actually, let's keep dovetail ends clean & crisp; if cEnd > 0 on blind dovetail we can taper slightly or leave crisp.
  void cEnd;
  return oriented;
}

/**
 * Translates a Manifold in (u, v, z).
 */
function translateManifold(m, dx, dy, dz) {
  const out = m.translate([dx, dy, dz]);
  m.delete();
  return out;
}

/**
 * Splits a single Manifold part along `cut` with blade kerf and interlocking connectors.
 * Returns:
 *   - didSplit: boolean
 *   - partA: Manifold (z <= -halfBlade side, or flipped)
 *   - partB: Manifold (z >= +halfBlade side, or flipped)
 *   - separateConnectors: Array<{ manifold: Manifold, localCenter: [u, v, z], worldOrigin: THREE.Vector3 }>
 *   - crossSectionPolys: Array of 2D rings
 *   - placedPoints: Array of [u, v]
 *   - cutNormal: THREE.Vector3 (world normal pointing A -> B)
 */
export function splitPartWithCut(wasm, partManifold, cut) {
  const frame = getCutPlaneFrame(cut);
  const localToWorldColMajor = frame.localToWorld.elements;
  const worldToLocalColMajor = frame.worldToLocal.elements;

  const localPart = partManifold.transform(worldToLocalColMajor);
  const bb = localPart.boundingBox();
  const minZ = bb.min[2];
  const maxZ = bb.max[2];

  const blade = Math.max(0, cut.bladeThickness ?? 0);
  const halfBlade = blade * 0.5;

  // Check if the cut plane (and kerf slab) actually intersects the part with meaningful material on both sides
  if (minZ >= -halfBlade - 0.1 || maxZ <= halfBlade + 0.1) {
    localPart.delete();
    return {
      didSplit: false,
      partA: partManifold,
      partB: null,
      separateConnectors: [],
      crossSectionPolys: [],
      placedPoints: [],
      cutNormal: frame.normal,
    };
  }

  const crossSectionPolys = extractCrossSection2D(localPart);
  if (crossSectionPolys.length === 0) {
    localPart.delete();
    return {
      didSplit: false,
      partA: partManifold,
      partB: null,
      separateConnectors: [],
      crossSectionPolys: [],
      placedPoints: [],
      cutNormal: frame.normal,
    };
  }

  const pad = 20;
  const spanU = Math.max(100, bb.max[0] - bb.min[0] + pad * 2);
  const spanV = Math.max(100, bb.max[1] - bb.min[1] + pad * 2);
  const cx = (bb.min[0] + bb.max[0]) * 0.5;
  const cy = (bb.min[1] + bb.max[1]) * 0.5;
  const halfH = Math.max(50, Math.abs(maxZ), Math.abs(minZ)) + pad;

  // Half-space boxes for Side A (z <= -halfBlade) and Side B (z >= +halfBlade)
  const boxA = wasm.Manifold.cube([spanU, spanV, halfH], true);
  const boxAPlaced = translateManifold(boxA, cx, cy, -halfBlade - halfH * 0.5);

  const boxB = wasm.Manifold.cube([spanU, spanV, halfH], true);
  const boxBPlaced = translateManifold(boxB, cx, cy, halfBlade + halfH * 0.5);

  let rawA = localPart.intersect(boxAPlaced);
  let rawB = localPart.intersect(boxBPlaced);
  boxAPlaced.delete();
  boxBPlaced.delete();

  if (rawA.isEmpty() || rawB.isEmpty()) {
    rawA.delete();
    rawB.delete();
    localPart.delete();
    return {
      didSplit: false,
      partA: partManifold,
      partB: null,
      separateConnectors: [],
      crossSectionPolys,
      placedPoints: [],
      cutNormal: frame.normal,
    };
  }

  // Determine connector positions
  let placedPoints = [];
  if (cut.connectorType !== 'none') {
    if (cut.placementMode === 'manual' && Array.isArray(cut.manualPoints) && cut.manualPoints.length > 0) {
      placedPoints = cut.manualPoints.filter(([u, v]) =>
        isPointInsidePolygons(u, v, crossSectionPolys)
      );
    } else {
      placedPoints = computeAutoConnectorPoints(crossSectionPolys, cut);
    }
  }

  const tol = getEffectiveTolerance(cut);
  const bridgeGap = blade > 0 && cut.kerfMode === 'bridge';
  const flipSide = Boolean(cut.flipSide);
  const depth = Math.max(1.5, cut.depth ?? 10);
  const embed = 1.6; // overlap into parent solid for 100% watertight boolean union

  // Decide which side is male (adds tab) and which is female (subtracts socket) for single-sided joints
  const maleIsA = !flipSide;
  const maleFaceZ = maleIsA ? -halfBlade : halfBlade;
  const femaleFaceZ = maleIsA ? halfBlade : -halfBlade;
  const intoFemaleDir = maleIsA ? 1 : -1;
  const intoMaleDir = -intoFemaleDir;

  // For Flush Seat when blade > 0, male plugs start at `maleFaceZ` and extend `depth` into empty space
  // so when halves meet flush, the plug fills the female socket (`depth` deep).
  // For Bridge Gap when blade > 0, male plugs bridge across the `blade` gap plus `depth` into female.
  const bridgeExtra = bridgeGap ? blade : 0;

  const maleAdditions = [];
  const femaleCutsA = [];
  const femaleCutsB = [];
  const separateConnectors = [];
  const warnings = [];

  const addWarning = (w) => {
    if (!warnings.some((existing) => existing.message === w.message)) {
      warnings.push(w);
    }
  };

  const availDepthA = Math.max(0, -halfBlade - minZ);
  const availDepthB = Math.max(0, maxZ - halfBlade);
  const minAvailDepth = Math.min(availDepthA, availDepthB);

  if (cut.connectorType !== 'none' && placedPoints.length === 0) {
    addWarning({
      severity: 'error',
      skipped: true,
      message:
        'No connector fit inside the solid cross-section at this cut location. Move the cut plane or switch to Manual placement.',
      suggestion: null,
    });
  }

  if (placedPoints.length > 0 && cut.connectorType !== 'none') {
    if (depth >= minAvailDepth - 0.5 && minAvailDepth > 0.5) {
      addWarning({
        severity: 'warn',
        skipped: false,
        message: `Joint depth (${depth.toFixed(1)} mm) approaches or exceeds part thickness (${minAvailDepth.toFixed(1)} mm) on one side.`,
        suggestion:
          minAvailDepth >= 2.5
            ? { depth: Math.max(2, Math.floor((minAvailDepth - 0.8) * 2) / 2) }
            : null,
      });
    }

    if (cut.connectorType === 'dovetail') {
      const dtWidth = Math.max(3, cut.dovetailWidth ?? 16);
      const dtAngle = Math.max(5, Math.min(30, cut.dovetailAngle ?? 15));
      const dtStyle = cut.dovetailStyle || 'through';
      const blindLen = Math.max(4, cut.dovetailBlindLength ?? 20);
      const tanT = Math.tan(THREE.MathUtils.degToRad(dtAngle));
      const flareTipWidth = dtWidth + 2 * depth * tanT;

      // Build reference solid to clip through-dovetail so it never pokes outside curved/sloped model bounds
      // In Flush Seat mode, translate localPart toward male side by `blade` so the outer silhouette matches the female side at the joint
      let clipEnvelope = null;
      if (dtStyle === 'through') {
        if (bridgeGap || blade <= 1e-5) {
          clipEnvelope = localPart.translate([0, 0, 0]);
        } else {
          clipEnvelope = localPart.translate([0, 0, intoMaleDir * blade]);
        }
      }

      for (const [pu, pv] of placedPoints) {
        const span = measureLocalSolidSpan(pu, pv, crossSectionPolys);
        const fitsWidth =
          span.spanU >= flareTipWidth + 1.2 &&
          Math.min(span.leftRoom, span.rightRoom) >= flareTipWidth * 0.5 + 0.4;

        if (!fitsWidth) {
          if (span.spanU >= 5.5) {
            const safeMaxFlare = Math.max(3.5, Math.min(span.spanU - 1.6, Math.min(span.leftRoom, span.rightRoom) * 2 - 1.0));
            let fitDepth = Math.min(depth, Math.max(2.5, Math.floor(safeMaxFlare * 0.5 * 2) / 2));
            let fitWidth = Math.floor((safeMaxFlare - 2 * fitDepth * tanT) * 2) / 2;
            if (fitWidth < 3) {
              fitWidth = 3;
              fitDepth = Math.max(2, Math.floor(((safeMaxFlare - fitWidth) / (2 * tanT)) * 2) / 2);
            }
            addWarning({
              severity: 'error',
              skipped: true,
              message: `Dovetail is too wide for this cut face (flares to ${flareTipWidth.toFixed(1)} mm on a ${span.spanU.toFixed(1)} mm solid width). Reduce Neck Width/Depth or click Auto-Fit Size.`,
              suggestion: {
                dovetailWidth: Math.max(3, fitWidth),
                depth: Math.max(2, fitDepth),
              },
            });
          } else {
            addWarning({
              severity: 'error',
              skipped: true,
              message: `Cut cross-section is too thin for a Dovetail (solid width ${span.spanU.toFixed(1)} mm; needs at least 5.5 mm). Try smaller Dowel Pegs or a Plain Cut.`,
              suggestion: null,
            });
          }
          continue;
        }

        if (dtStyle === 'blind' && blindLen >= span.spanV - 0.6) {
          addWarning({
            severity: 'warn',
            skipped: false,
            message: `Stopped dovetail length (${blindLen.toFixed(1)} mm) reaches the edge of the ${span.spanV.toFixed(1)} mm wall; consider Through style or shorter length.`,
            suggestion: null,
          });
        }

        const vMin = dtStyle === 'through' ? bb.min[1] - 5 : pv - blindLen * 0.5;
        const vMax = dtStyle === 'through' ? bb.max[1] + 5 : pv + blindLen * 0.5;

        // Female socket cutter on female side
        const fStart = femaleFaceZ - intoFemaleDir * embed;
        const fEnd = femaleFaceZ + intoFemaleDir * depth;
        const fCutter = createDovetailSolid(
          wasm,
          pu,
          vMin,
          vMax,
          dtWidth,
          dtAngle,
          fStart,
          fEnd,
          0,
          0
        );
        if (maleIsA) femaleCutsB.push(fCutter);
        else femaleCutsA.push(fCutter);

        // Male dovetail plug on male side (with clearance!)
        const mStart = maleFaceZ + intoMaleDir * embed;
        const mLen = Math.max(0.8, depth + bridgeExtra - tol.depth);
        const mEnd = maleFaceZ + intoFemaleDir * mLen;
        let mPlug = createDovetailSolid(
          wasm,
          pu,
          vMin,
          vMax,
          dtWidth,
          dtAngle,
          mStart,
          mEnd,
          tol.wall,
          tol.chamfer
        );

        if (clipEnvelope) {
          const clipped = mPlug.intersect(clipEnvelope);
          mPlug.delete();
          mPlug = clipped;
        }
        if (!mPlug.isEmpty()) {
          maleAdditions.push(mPlug);
        } else {
          mPlug.delete();
        }
      }

      if (clipEnvelope) clipEnvelope.delete();
    } else if (cut.connectorType === 'separate-peg' || cut.connectorType === 'integrated-peg') {
      const pegShape = cut.pegShape || 'cylinder';
      const pegDiameter = Math.max(2.0, cut.pegDiameter ?? 6);
      const pegRadius = pegDiameter * 0.5;

      const socketProf = buildPegProfile2D(pegShape, pegRadius);
      const maleRadius = Math.max(0.5, pegRadius - tol.wall);
      const maleProf = buildPegProfile2D(pegShape, maleRadius);

      for (const [pu, pv] of placedPoints) {
        const span = measureLocalSolidSpan(pu, pv, crossSectionPolys);
        const minSpan = Math.min(span.spanU, span.spanV);
        if (pegDiameter >= minSpan - 0.4) {
          if (minSpan >= 3.0) {
            const fitDiam = Math.max(2, Math.floor((minSpan - 1.2) * 2) / 2);
            addWarning({
              severity: 'error',
              skipped: true,
              message: `Peg diameter (${pegDiameter.toFixed(1)} mm) exceeds the ${minSpan.toFixed(1)} mm solid thickness at this cut face.`,
              suggestion: { pegDiameter: fitDiam },
            });
          } else {
            addWarning({
              severity: 'error',
              skipped: true,
              message: `Cut cross-section (${minSpan.toFixed(1)} mm) is too thin for a ${pegDiameter.toFixed(1)} mm peg.`,
              suggestion: null,
            });
          }
          continue;
        }

        if (pegRadius + 0.5 > span.boundaryDist) {
          const fitDiam = Math.max(2, Math.floor(Math.max(2, (span.boundaryDist - 0.6) * 2) * 2) / 2);
          addWarning({
            severity: 'warn',
            skipped: false,
            message: `Peg leaves thin outer wall (< 0.5 mm) at this cut face.`,
            suggestion: minSpan >= 3.5 ? { pegDiameter: fitDiam } : null,
          });
        }

        if (cut.connectorType === 'separate-peg') {
          // Cut nominal sockets into BOTH sides
          const zA0 = -halfBlade - depth;
          const zA1 = -halfBlade + embed;
          const cutA = translateManifold(
            createPrismManifold(wasm, socketProf, zA0, zA1),
            pu,
            pv,
            0
          );
          femaleCutsA.push(cutA);

          const zB0 = halfBlade - embed;
          const zB1 = halfBlade + depth;
          const cutB = translateManifold(
            createPrismManifold(wasm, socketProf, zB0, zB1),
            pu,
            pv,
            0
          );
          femaleCutsB.push(cutB);

          // Separate printable peg centered in Z
          const halfPegLen = Math.max(0.8, depth - tol.depth) + (bridgeGap ? halfBlade : 0);
          const pegLocal = translateManifold(
            createPrismManifold(wasm, maleProf, -halfPegLen, halfPegLen, {
              chamferStart: tol.chamfer,
              chamferEnd: tol.chamfer,
            }),
            pu,
            pv,
            0
          );
          const pegWorld = pegLocal.transform(localToWorldColMajor);
          pegLocal.delete();

          const worldCenter = new THREE.Vector3(pu, pv, 0).applyMatrix4(frame.localToWorld);
          separateConnectors.push({
            manifold: pegWorld,
            worldCenter,
            shape: pegShape,
          });
        } else {
          // Integrated peg: male on one side, socket on the other
          const fStart = femaleFaceZ - intoFemaleDir * embed;
          const fEnd = femaleFaceZ + intoFemaleDir * depth;
          const fMin = Math.min(fStart, fEnd);
          const fMax = Math.max(fStart, fEnd);
          const fCutter = translateManifold(
            createPrismManifold(wasm, socketProf, fMin, fMax),
            pu,
            pv,
            0
          );
          if (maleIsA) femaleCutsB.push(fCutter);
          else femaleCutsA.push(fCutter);

          const mStart = maleFaceZ + intoMaleDir * embed;
          const mLen = Math.max(0.8, depth + bridgeExtra - tol.depth);
          const mEnd = maleFaceZ + intoFemaleDir * mLen;
          const mMin = Math.min(mStart, mEnd);
          const mMax = Math.max(mStart, mEnd);
          const mPlug = translateManifold(
            createPrismManifold(wasm, maleProf, mMin, mMax, {
              chamferStart: intoFemaleDir < 0 ? tol.chamfer : 0,
              chamferEnd: intoFemaleDir > 0 ? tol.chamfer : 0,
            }),
            pu,
            pv,
            0
          );
          maleAdditions.push(mPlug);
        }
      }
    } else if (cut.connectorType === 'tenon') {
      const tWidth = Math.max(3, cut.tenonWidth ?? 16);
      const tThick = Math.max(2, cut.tenonThickness ?? 6);
      const tSeparate = Boolean(cut.tenonSeparate);
      const cCorner = Math.min(0.8, tThick * 0.25);

      const socketProf = buildChamferedRectProfile2D(tWidth, tThick, cCorner);
      const maleProf = buildChamferedRectProfile2D(
        Math.max(1.5, tWidth - 2 * tol.wall),
        Math.max(1.0, tThick - 2 * tol.wall),
        cCorner
      );

      for (const [pu, pv] of placedPoints) {
        const span = measureLocalSolidSpan(pu, pv, crossSectionPolys);
        if (tWidth >= span.spanU - 0.6 || tThick >= span.spanV - 0.6) {
          if (span.spanU >= 4.0 && span.spanV >= 3.0) {
            addWarning({
              severity: 'error',
              skipped: true,
              message: `Tenon (${tWidth.toFixed(1)}×${tThick.toFixed(1)} mm) exceeds the solid cross-section (${span.spanU.toFixed(1)}×${span.spanV.toFixed(1)} mm) at this cut face.`,
              suggestion: {
                tenonWidth: Math.max(3, Math.floor(span.spanU - 1.5)),
                tenonThickness: Math.max(2, Math.floor((span.spanV - 1.2) * 2) / 2),
              },
            });
          } else {
            addWarning({
              severity: 'error',
              skipped: true,
              message: `Cut cross-section (${span.spanU.toFixed(1)}×${span.spanV.toFixed(1)} mm) is too thin for this Tenon/Biscuit.`,
              suggestion: null,
            });
          }
          continue;
        }

        if (tSeparate) {
          const cutA = translateManifold(
            createPrismManifold(wasm, socketProf, -halfBlade - depth, -halfBlade + embed),
            pu,
            pv,
            0
          );
          const cutB = translateManifold(
            createPrismManifold(wasm, socketProf, halfBlade - embed, halfBlade + depth),
            pu,
            pv,
            0
          );
          femaleCutsA.push(cutA);
          femaleCutsB.push(cutB);

          const halfLen = Math.max(0.8, depth - tol.depth) + (bridgeGap ? halfBlade : 0);
          const biscuitLocal = translateManifold(
            createPrismManifold(wasm, maleProf, -halfLen, halfLen, {
              chamferStart: tol.chamfer,
              chamferEnd: tol.chamfer,
            }),
            pu,
            pv,
            0
          );
          const biscuitWorld = biscuitLocal.transform(localToWorldColMajor);
          biscuitLocal.delete();

          const worldCenter = new THREE.Vector3(pu, pv, 0).applyMatrix4(frame.localToWorld);
          separateConnectors.push({
            manifold: biscuitWorld,
            worldCenter,
            shape: 'tenon',
          });
        } else {
          const fStart = femaleFaceZ - intoFemaleDir * embed;
          const fEnd = femaleFaceZ + intoFemaleDir * depth;
          const fCutter = translateManifold(
            createPrismManifold(
              wasm,
              socketProf,
              Math.min(fStart, fEnd),
              Math.max(fStart, fEnd)
            ),
            pu,
            pv,
            0
          );
          if (maleIsA) femaleCutsB.push(fCutter);
          else femaleCutsA.push(fCutter);

          const mStart = maleFaceZ + intoMaleDir * embed;
          const mLen = Math.max(0.8, depth + bridgeExtra - tol.depth);
          const mEnd = maleFaceZ + intoFemaleDir * mLen;
          const mPlug = translateManifold(
            createPrismManifold(wasm, maleProf, Math.min(mStart, mEnd), Math.max(mStart, mEnd), {
              chamferStart: intoFemaleDir < 0 ? tol.chamfer : 0,
              chamferEnd: intoFemaleDir > 0 ? tol.chamfer : 0,
            }),
            pu,
            pv,
            0
          );
          maleAdditions.push(mPlug);
        }
      }
    }
  }

  // Apply male additions to the male side
  for (const addSolid of maleAdditions) {
    if (maleIsA) {
      const next = rawA.add(addSolid);
      rawA.delete();
      rawA = next;
    } else {
      const next = rawB.add(addSolid);
      rawB.delete();
      rawB = next;
    }
    addSolid.delete();
  }

  // Apply female socket subtractions
  for (const cutSolid of femaleCutsA) {
    const next = rawA.subtract(cutSolid);
    rawA.delete();
    rawA = next;
    cutSolid.delete();
  }
  for (const cutSolid of femaleCutsB) {
    const next = rawB.subtract(cutSolid);
    rawB.delete();
    rawB = next;
    cutSolid.delete();
  }

  localPart.delete();

  // Transform back to world coordinates
  const partAWorld = rawA.transform(localToWorldColMajor);
  const partBWorld = rawB.transform(localToWorldColMajor);
  rawA.delete();
  rawB.delete();

  return {
    didSplit: true,
    partA: partAWorld,
    partB: partBWorld,
    separateConnectors,
    crossSectionPolys,
    placedPoints,
    cutNormal: frame.normal,
    warnings,
  };
}
