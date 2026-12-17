import * as THREE from 'three';
import { manifoldToGeometry } from './meshUtils.js';
import {
  getCutPlaneFrame,
  extractCrossSection2D,
  computeAutoConnectorPoints,
  splitPartWithCut,
} from './connectorGeometry.js';

export const PART_PALETTE = [
  0x38bdf8, // sky
  0xfb923c, // orange
  0x34d399, // emerald
  0xa78bfa, // violet
  0xf472b6, // pink
  0xfacc15, // amber
  0x2dd4bf, // teal
  0x60a5fa, // blue
  0xf87171, // rose
  0x4ade80, // green
];

/**
 * Evaluates all enabled cuts sequentially against `baseManifold`.
 * Supports per-cut `targetPartId` ('all' or a specific part's ID, e.g. 'P1').
 *
 * Returns:
 *  - parts: Array<{ id, name, manifold, geometry, size, bounds, explodeOffset, layNormal, colorHex }>
 *  - separateWorldItems: Array<{ geometry, worldCenter, explodeOffset }>
 *  - printablePlatePart: null | { id, name, manifold, geometry, size, bounds, explodeOffset, layNormal, colorHex }
 *  - cutDiagnostics: Map<cutId, { crossSectionPolys, placedPoints, frame, didSplit }>
 */
export function evaluateCutPipeline(wasm, baseManifold, cuts, modelBaseName = 'Model') {
  const modelCenter = getManifoldCenter(baseManifold);
  let activeParts = [
    {
      id: 'P1',
      labelIndex: 1,
      manifold: baseManifold.translate([0, 0, 0]),
      explodeOffset: new THREE.Vector3(0, 0, 0),
      layNormal: new THREE.Vector3(0, 0, -1),
      splitDepth: 0,
    },
  ];

  const separateRaw = [];
  const cutDiagnostics = new Map();

  for (const cut of cuts) {
    if (!cut.enabled) continue;

    const frame = getCutPlaneFrame(cut);
    const nextParts = [];
    let cutMergedPolys = [];
    let cutMergedPoints = [];
    const cutWarnings = [];
    let anySplit = false;

    for (const part of activeParts) {
      const shouldTarget =
        !cut.targetPartId || cut.targetPartId === 'all' || cut.targetPartId === part.id;

      if (!shouldTarget) {
        nextParts.push(part);
        continue;
      }

      const res = splitPartWithCut(wasm, part.manifold, cut);
      if (!res.didSplit) {
        nextParts.push(part);
        continue;
      }

      anySplit = true;
      if (cutMergedPolys.length === 0) {
        cutMergedPolys = res.crossSectionPolys;
        cutMergedPoints = res.placedPoints;
      }
      if (Array.isArray(res.warnings)) {
        for (const w of res.warnings) {
          if (!cutWarnings.some((existing) => existing.message === w.message)) {
            cutWarnings.push(w);
          }
        }
      }

      // Free the parent manifold since it has been split into partA & partB
      part.manifold.delete();

      const normal = res.cutNormal.clone().normalize();
      nextParts.push({
        id: `${part.id}a`,
        manifold: res.partA,
        explodeOffset: part.explodeOffset.clone().addScaledVector(normal, -1),
        layNormal: normal.clone(), // Cut face of A points toward +normal; layFlat puts it at -Z
        splitDepth: part.splitDepth + 1,
      });
      nextParts.push({
        id: `${part.id}b`,
        manifold: res.partB,
        explodeOffset: part.explodeOffset.clone().addScaledVector(normal, 1),
        layNormal: normal.clone().negate(), // Cut face of B points toward -normal
        splitDepth: part.splitDepth + 1,
      });

      for (const sep of res.separateConnectors) {
        separateRaw.push({
          manifold: sep.manifold,
          worldCenter: sep.worldCenter,
          explodeOffset: part.explodeOffset.clone(),
        });
      }
    }

    // Even if a cut was disabled or didn't split, still compute preview cross-section for active selection
    if (!anySplit && activeParts.length > 0) {
      const localPreview = activeParts[0].manifold.transform(frame.worldToLocal.elements);
      cutMergedPolys = extractCrossSection2D(localPreview);
      localPreview.delete();
      cutMergedPoints =
        cut.placementMode === 'manual'
          ? cut.manualPoints || []
          : computeAutoConnectorPoints(cutMergedPolys, cut);
    }

    cutDiagnostics.set(cut.id, {
      didSplit: anySplit,
      frame,
      crossSectionPolys: cutMergedPolys,
      placedPoints: cutMergedPoints,
      warnings: cutWarnings,
    });

    // Re-assign clean sequential IDs (P1, P2, ...) while preserving order
    activeParts = nextParts.map((p, idx) => ({
      ...p,
      id: `P${idx + 1}`,
      labelIndex: idx + 1,
    }));
  }

  // Convert all main parts to Three.js geometries and compute metadata
  const parts = activeParts.map((p, idx) => {
    const geometry = manifoldToGeometry(p.manifold);
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox;
    const size = new THREE.Vector3();
    bb.getSize(size);
    const center = new THREE.Vector3();
    bb.getCenter(center);

    // Compute radial explode vector from model center if splitDepth > 0
    const radial = center.clone().sub(modelCenter);
    if (radial.lengthSq() > 1e-4) radial.normalize();
    const explodeDir = p.explodeOffset.lengthSq() > 1e-4 ? p.explodeOffset.clone().normalize() : radial;
    // Scale slightly by depth so nested cuts fan out evenly
    const explodeVec = explodeDir.multiplyScalar(activeParts.length > 1 ? 1.0 : 0);

    return {
      id: p.id,
      index: idx + 1,
      name: activeParts.length === 1 ? `${modelBaseName}` : `${modelBaseName}_part_${idx + 1}`,
      manifold: p.manifold,
      geometry,
      size: { x: size.x, y: size.y, z: size.z },
      bounds: bb.clone(),
      center,
      explodeVec,
      layNormal: p.layNormal,
      colorHex: PART_PALETTE[idx % PART_PALETTE.length],
    };
  });

  // Build separate connectors (both in-place exploded preview meshes AND a laid-flat printable plate)
  const separateWorldItems = [];
  let printablePlatePart = null;

  if (separateRaw.length > 0) {
    const plateManifolds = [];
    let cursorX = 0;
    const spacing = 6;

    for (const item of separateRaw) {
      const geo = manifoldToGeometry(item.manifold);
      separateWorldItems.push({
        geometry: geo,
        worldCenter: item.worldCenter,
        explodeVec: item.explodeOffset,
      });

      // Lay each peg flat on Z = 0, centered in Y, arranged neatly along +X
      const mbb = item.manifold.boundingBox();
      const sx = mbb.max[0] - mbb.min[0];
      const sy = mbb.max[1] - mbb.min[1];
      const sz = mbb.max[2] - mbb.min[2];

      // Rotate so longest axis lies along Y and shortest axis is Z (flattest print orientation)
      let flat = item.manifold.translate([
        -(mbb.min[0] + mbb.max[0]) * 0.5,
        -(mbb.min[1] + mbb.max[1]) * 0.5,
        -(mbb.min[2] + mbb.max[2]) * 0.5,
      ]);

      // If Z is the longest dimension, lay it onto X/Y by rotating 90 deg around X
      if (sz > sy && sz >= sx) {
        const rotX = flat.rotate([90, 0, 0]);
        flat.delete();
        flat = rotX;
      }

      const fbb = flat.boundingBox();
      const fw = fbb.max[0] - fbb.min[0];
      const placed = flat.translate([
        cursorX + fw * 0.5 - (fbb.min[0] + fbb.max[0]) * 0.5,
        -(fbb.min[1] + fbb.max[1]) * 0.5,
        -fbb.min[2],
      ]);
      flat.delete();
      cursorX += fw + spacing;
      plateManifolds.push(placed);
    }

    // Combine plate manifolds into one printable plate STL
    let combinedPlate = plateManifolds[0];
    for (let i = 1; i < plateManifolds.length; i++) {
      const next = combinedPlate.add(plateManifolds[i]);
      combinedPlate.delete();
      plateManifolds[i].delete();
      combinedPlate = next;
    }

    // Center plate in X/Y
    const pbb = combinedPlate.boundingBox();
    const centeredPlate = combinedPlate.translate([
      -(pbb.min[0] + pbb.max[0]) * 0.5,
      -(pbb.min[1] + pbb.max[1]) * 0.5,
      -pbb.min[2],
    ]);
    combinedPlate.delete();

    const plateGeo = manifoldToGeometry(centeredPlate);
    plateGeo.computeBoundingBox();
    const plateSize = new THREE.Vector3();
    plateGeo.boundingBox.getSize(plateSize);

    printablePlatePart = {
      id: 'PEGS',
      index: parts.length + 1,
      name: `${modelBaseName}_pegs`,
      isPegsPlate: true,
      pegCount: separateRaw.length,
      manifold: centeredPlate,
      geometry: plateGeo,
      size: { x: plateSize.x, y: plateSize.y, z: plateSize.z },
      bounds: plateGeo.boundingBox.clone(),
      layNormal: new THREE.Vector3(0, 0, -1),
      colorHex: 0x0ea5e9,
    };

    for (const item of separateRaw) {
      item.manifold.delete();
    }
  }

  return {
    parts,
    separateWorldItems,
    printablePlatePart,
    cutDiagnostics,
  };
}

/**
 * Computes diagnostics (cross-section & auto-layout) for a single cut against a Manifold
 * without needing to run a full split.
 */
export function previewCutCrossSection(manifold, cut) {
  const frame = getCutPlaneFrame(cut);
  const local = manifold.transform(frame.worldToLocal.elements);
  const crossSectionPolys = extractCrossSection2D(local);
  local.delete();
  const placedPoints =
    cut.connectorType === 'none'
      ? []
      : cut.placementMode === 'manual'
      ? cut.manualPoints || []
      : computeAutoConnectorPoints(crossSectionPolys, cut);
  return { frame, crossSectionPolys, placedPoints };
}

function getManifoldCenter(manifold) {
  const bb = manifold.boundingBox();
  return new THREE.Vector3(
    (bb.min[0] + bb.max[0]) * 0.5,
    (bb.min[1] + bb.max[1]) * 0.5,
    (bb.min[2] + bb.max[2]) * 0.5
  );
}

/**
 * Frees all WASM Manifold objects and Three.js BufferGeometries from a pipeline result.
 */
export function disposePipelineResult(result) {
  if (!result) return;
  for (const p of result.parts || []) {
    try {
      p.manifold?.delete();
      p.geometry?.dispose();
    } catch (_) {}
  }
  for (const s of result.separateWorldItems || []) {
    try {
      s.geometry?.dispose();
    } catch (_) {}
  }
  if (result.printablePlatePart) {
    try {
      result.printablePlatePart.manifold?.delete();
      result.printablePlatePart.geometry?.dispose();
    } catch (_) {}
  }
}
