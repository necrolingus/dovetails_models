import * as THREE from 'three';
import { manifoldToGeometry, prepareSTLGeometry, createPrismManifold } from './meshUtils.js';

export const SAMPLE_MODELS = {
  'long-organizer': {
    label: 'Sample: Desk Organizer Tray (280mm)',
    filename: 'Desk_Organizer_Tray_280mm.stl',
    defaultCut: { axis: 'X', position: [0, 0, 17.5] },
  },
  'sword-blade': {
    label: 'Sample: Prop Blade & Hilt (320mm)',
    filename: 'Prop_Blade_320mm.stl',
    defaultCut: { axis: 'X', position: [0, 0, 7] },
  },
  'wall-shelf': {
    label: 'Sample: Wall Mount Bracket (260mm)',
    filename: 'Wall_Mount_Bracket_260mm.stl',
    defaultCut: { axis: 'X', position: [0, 0, 30] },
  },
  'large-panel': {
    label: 'Sample: Modular Cover Plate (260×260mm)',
    filename: 'Modular_Cover_Plate_260x260.stl',
    defaultCut: { axis: 'X', position: [0, 0, 9] },
  },
};

function makeBox(wasm, sx, sy, sz, cx = 0, cy = 0, cz = 0) {
  const m = wasm.Manifold.cube([sx, sy, sz], true);
  if (cx !== 0 || cy !== 0 || cz !== 0) {
    const moved = m.translate([cx, cy, cz]);
    m.delete();
    return moved;
  }
  return m;
}

function makeCyl(wasm, r, h, cx = 0, cy = 0, cz = 0, segs = 28) {
  const m = wasm.Manifold.cylinder(h, r, r, segs, true);
  if (cx !== 0 || cy !== 0 || cz !== 0) {
    const moved = m.translate([cx, cy, cz]);
    m.delete();
    return moved;
  }
  return m;
}

function buildOrganizerTray(wasm) {
  const outer = makeBox(wasm, 280, 110, 36, 0, 0, 18);
  const pocketLeft = makeBox(wasm, 128, 96, 30, -67, 0, 22);
  const pocketRight = makeBox(wasm, 128, 96, 30, 67, 0, 22);
  const lip = makeBox(wasm, 286, 116, 5, 0, 0, 33.5);
  const lipHole = makeBox(wasm, 270, 100, 10, 0, 0, 33.5);

  const rim = lip.subtract(lipHole);
  lip.delete();
  lipHole.delete();

  const body = outer.subtract(pocketLeft).subtract(pocketRight).add(rim);
  outer.delete();
  pocketLeft.delete();
  pocketRight.delete();
  rim.delete();
  return body;
}

function buildPropBlade(wasm) {
  // Beveled blade body along X (length 230mm, width 44mm, height 14mm)
  const bladeProfile = [
    [-105, -22],
    [70, -22],
    [135, 0],
    [70, 22],
    [-105, 22],
  ];
  const blade = createPrismManifold(wasm, bladeProfile, 2, 12, {
    chamferStart: 3,
    chamferEnd: 3,
  });

  const guard = makeBox(wasm, 16, 76, 18, -110, 0, 7);
  const grip = makeBox(wasm, 72, 24, 14, -152, 0, 7);
  const pommel = makeBox(wasm, 20, 34, 16, -194, 0, 7);

  const full = blade.add(guard).add(grip).add(pommel);
  blade.delete();
  guard.delete();
  grip.delete();
  pommel.delete();
  return full;
}

function buildWallBracket(wasm) {
  const basePlate = makeBox(wasm, 260, 90, 12, 0, 0, 6);
  const backWall = makeBox(wasm, 260, 14, 60, 0, -38, 30);
  const gussetL = makeBox(wasm, 14, 66, 36, -90, -4, 24);
  const gussetR = makeBox(wasm, 14, 66, 36, 90, -4, 24);

  let model = basePlate.add(backWall).add(gussetL).add(gussetR);
  basePlate.delete();
  backWall.delete();
  gussetL.delete();
  gussetR.delete();

  // Mounting screw holes along X
  const holeXs = [-110, -45, 45, 110];
  for (const hx of holeXs) {
    const hole = makeCyl(wasm, 4.2, 30, hx, 20, 6, 24);
    const next = model.subtract(hole);
    model.delete();
    hole.delete();
    model = next;
  }
  return model;
}

function buildModularPlate(wasm) {
  const base = makeBox(wasm, 260, 260, 14, 0, 0, 7);
  const raisedFrame = makeBox(wasm, 220, 220, 8, 0, 0, 15);
  const centerCut = makeBox(wasm, 90, 90, 40, 0, 0, 10);

  let model = base.add(raisedFrame).subtract(centerCut);
  base.delete();
  raisedFrame.delete();
  centerCut.delete();

  const corners = [
    [-115, -115],
    [115, -115],
    [115, 115],
    [-115, 115],
  ];
  for (const [cx, cy] of corners) {
    const hole = makeCyl(wasm, 4, 30, cx, cy, 8, 24);
    const next = model.subtract(hole);
    model.delete();
    hole.delete();
    model = next;
  }
  return model;
}

/**
 * Generates one of the built-in oversized TinkerCAD-style sample models using Manifold CSG.
 * Guarantees 100% watertight manifold geometry.
 */
export function createSampleModel(key, wasm) {
  const meta = SAMPLE_MODELS[key] || SAMPLE_MODELS['long-organizer'];
  if (!wasm) {
    // Minimal fallback BoxGeometry before WASM initializes
    const box = new THREE.BoxGeometry(280, 110, 35);
    return {
      geometry: prepareSTLGeometry(box),
      name: meta.filename,
      meta,
    };
  }

  let manifold;
  switch (key) {
    case 'sword-blade':
      manifold = buildPropBlade(wasm);
      break;
    case 'wall-shelf':
      manifold = buildWallBracket(wasm);
      break;
    case 'large-panel':
      manifold = buildModularPlate(wasm);
      break;
    case 'long-organizer':
    default:
      manifold = buildOrganizerTray(wasm);
      break;
  }

  const rawGeo = manifoldToGeometry(manifold);
  manifold.delete();

  return {
    geometry: prepareSTLGeometry(rawGeo),
    name: meta.filename,
    meta,
  };
}
