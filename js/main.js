import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

import {
  initCSGEngine,
  prepareSTLGeometry,
  geometryToManifold,
  buildBinarySTL,
} from './meshUtils.js';
import { SAMPLE_MODELS, createSampleModel } from './sampleModels.js';
import {
  getCutPlaneFrame,
  isPointInsidePolygons,
  computeAutoConnectorPoints,
} from './connectorGeometry.js';
import {
  evaluateCutPipeline,
  previewCutCrossSection,
  disposePipelineResult,
} from './sliceEngine.js';
import { createZipBlob } from './zipWriter.js';

let nextCutNum = 1;

function createDefaultCut(overrides = {}) {
  const id = `cut-${nextCutNum++}`;
  return {
    id,
    name: `Cut ${nextCutNum - 1}`,
    enabled: true,
    targetPartId: 'all',
    position: [0, 0, 15],
    rotation: [0, 0, 0], // [rx, ry, rz] degrees; normal starts as +X
    bladeThickness: 0,
    maxBladeMm: 10,
    kerfMode: 'flush', // 'flush' | 'bridge'
    connectorType: 'dovetail', // 'dovetail' | 'separate-peg' | 'integrated-peg' | 'tenon' | 'none'
    dovetailStyle: 'through', // 'through' | 'blind'
    dovetailWidth: 18,
    dovetailAngle: 15,
    dovetailBlindLength: 22,
    slideAngleDeg: 0,
    pegShape: 'cylinder', // 'cylinder' | 'hex' | 'teardrop'
    pegDiameter: 6,
    tenonWidth: 18,
    tenonThickness: 6,
    tenonSeparate: false,
    depth: 10,
    flipSide: false,
    placementMode: 'auto', // 'auto' | 'manual'
    count: 2,
    edgeMargin: 10,
    shiftOffset: 0,
    manualPoints: [],
    toleranceEnabled: true,
    clearance: 0.2,
    advancedFit: false,
    wallClearance: 0.2,
    depthClearance: 0.25,
    leadChamfer: 0.4,
    ...overrides,
  };
}

const state = {
  theme: localStorage.getItem('splitcraft-theme') || 'light',
  wasm: null,
  modelName: 'Desk_Organizer_Tray_280mm.stl',
  baseGeometry: null,
  baseManifold: null,
  modelSize: { x: 280, y: 110, z: 36 },
  modelIsManifold: true,

  cuts: [],
  activeCutId: null,
  pipelineResult: null,

  bed: { x: 220, y: 220, z: 250, show: true },
  explodeDistance: 18,
  showPartColors: true,
  showWireframe: false,
  showPlanes: true,
  showPegsPlate: false,
  gizmoMode: 'translate', // 'translate' | 'rotate' | 'off'
  exportOrientation: 'dropZ',

  hiddenPartIds: new Set(),
  soloPartId: null,

  history: [],
  historyIndex: -1,
};

const dom = {
  fileInput: document.getElementById('stl-file-input'),
  sampleSelect: document.getElementById('sample-select'),
  btnUndo: document.getElementById('btn-undo'),
  btnRedo: document.getElementById('btn-redo'),
  btnResetCuts: document.getElementById('btn-reset-cuts'),
  btnExportZip: document.getElementById('btn-export-zip'),
  engineStatus: document.getElementById('engine-status'),
  engineStatusText: document.getElementById('engine-status-text'),

  btnThemeToggle: document.getElementById('btn-theme-toggle'),
  themeIcon: document.getElementById('theme-icon'),
  themeLabel: document.getElementById('theme-label'),
  btnOpenLibraries: document.getElementById('btn-open-libraries'),
  librariesModal: document.getElementById('libraries-modal'),
  btnCloseLibraries: document.getElementById('btn-close-libraries'),
  btnDoneLibraries: document.getElementById('btn-done-libraries'),

  bedOverlayToggle: document.getElementById('bed-overlay-toggle'),
  bedPresetSelect: document.getElementById('bed-preset-select'),
  customBedInputs: document.getElementById('custom-bed-inputs'),
  bedX: document.getElementById('bed-x'),
  bedY: document.getElementById('bed-y'),
  bedZ: document.getElementById('bed-z'),
  btnAutoGrid: document.getElementById('btn-auto-grid'),

  btnAddCut: document.getElementById('btn-add-cut'),
  cutsList: document.getElementById('cuts-list'),
  activeCutControls: document.getElementById('active-cut-controls'),
  axisPresetBtns: document.querySelectorAll('.axis-preset-btn'),
  gizmoModeBtns: document.querySelectorAll('[data-gizmo-mode]'),
  cutTargetSelect: document.getElementById('cut-target-select'),
  cutPosX: document.getElementById('cut-pos-x'),
  cutPosY: document.getElementById('cut-pos-y'),
  cutPosZ: document.getElementById('cut-pos-z'),
  cutRotX: document.getElementById('cut-rot-x'),
  cutRotY: document.getElementById('cut-rot-y'),
  cutRotZ: document.getElementById('cut-rot-z'),

  partsCountBadge: document.getElementById('parts-count-badge'),
  partsList: document.getElementById('parts-list'),
  exportOrientationSelect: document.getElementById('export-orientation-select'),
  infoDimensions: document.getElementById('info-dimensions'),
  infoManifold: document.getElementById('info-manifold'),

  canvasContainer: document.getElementById('canvas-container'),
  viewportWrapper: document.getElementById('viewport-wrapper'),
  dropOverlay: document.getElementById('drop-overlay'),
  explodeSlider: document.getElementById('explode-slider'),
  explodeVal: document.getElementById('explode-val'),
  btnFitView: document.getElementById('btn-fit-view'),
  btnToggleColors: document.getElementById('btn-toggle-colors'),
  btnToggleWireframe: document.getElementById('btn-toggle-wireframe'),
  btnTogglePlanes: document.getElementById('btn-toggle-planes'),
  btnTogglePlate: document.getElementById('btn-toggle-plate'),

  bladeValPill: document.getElementById('blade-val-pill'),
  bladeInput: document.getElementById('blade-thickness-input'),
  bladeSlider: document.getElementById('blade-thickness-slider'),
  bladeMaxInput: document.getElementById('blade-max-input'),
  kerfModeBtns: document.querySelectorAll('[data-kerf-mode]'),
  kerfModeHint: document.getElementById('kerf-mode-hint'),

  connCards: document.querySelectorAll('[data-conn-type]'),
  btnConnNone: document.getElementById('btn-conn-none'),
  connectorWarningBanner: document.getElementById('connector-warning-banner'),
  connectorParamsWrap: document.getElementById('connector-params-wrap'),
  paramsDovetail: document.getElementById('params-dovetail'),
  dtStyleBtns: document.querySelectorAll('[data-dt-style]'),
  dtWidth: document.getElementById('dt-width'),
  dtWidthSlider: document.getElementById('dt-width-slider'),
  dtAngleVal: document.getElementById('dt-angle-val'),
  dtAngleSlider: document.getElementById('dt-angle-slider'),
  dtBlindLenGroup: document.getElementById('dt-blind-len-group'),
  dtBlindLen: document.getElementById('dt-blind-len'),
  dtSlideAngleVal: document.getElementById('dt-slide-angle-val'),
  dtSlideAngleSlider: document.getElementById('dt-slide-angle-slider'),

  paramsPeg: document.getElementById('params-peg'),
  pegShapeBtns: document.querySelectorAll('[data-peg-shape]'),
  pegDiameter: document.getElementById('peg-diameter'),
  pegDiameterSlider: document.getElementById('peg-diameter-slider'),

  paramsTenon: document.getElementById('params-tenon'),
  tenonModeBtns: document.querySelectorAll('[data-tenon-mode]'),
  tenonWidth: document.getElementById('tenon-width'),
  tenonThickness: document.getElementById('tenon-thickness'),

  connDepth: document.getElementById('conn-depth'),
  connDepthSlider: document.getElementById('conn-depth-slider'),
  flipSideGroup: document.getElementById('flip-side-group'),
  btnFlipSide: document.getElementById('btn-flip-side'),

  placementSection: document.getElementById('placement-section'),
  placeModeBtns: document.querySelectorAll('[data-place-mode]'),
  autoPlacementControls: document.getElementById('auto-placement-controls'),
  manualPlacementControls: document.getElementById('manual-placement-controls'),
  placeCount: document.getElementById('place-count'),
  placeMargin: document.getElementById('place-margin'),
  placeShift: document.getElementById('place-shift'),
  btnSeedManual: document.getElementById('btn-seed-manual'),
  btnClearManual: document.getElementById('btn-clear-manual'),

  toleranceSection: document.getElementById('tolerance-section'),
  toleranceToggle: document.getElementById('tolerance-toggle'),
  toleranceControls: document.getElementById('tolerance-controls'),
  clearanceInput: document.getElementById('clearance-input'),
  clearanceSlider: document.getElementById('clearance-slider'),
  tolPresetBtns: document.querySelectorAll('.tol-preset'),
  advancedFitToggle: document.getElementById('advanced-fit-toggle'),
  advancedFitFields: document.getElementById('advanced-fit-fields'),
  tolWall: document.getElementById('tol-wall'),
  tolDepth: document.getElementById('tol-depth'),
  tolChamfer: document.getElementById('tol-chamfer'),

  toastContainer: document.getElementById('toast-container'),
};

let scene, camera, renderer, orbitControls, transformControls;
let partsGroup, pegsPlateGroup, bedGroup, planesGroup, markersGroup;
let gizmoDummy = new THREE.Object3D();
let isSyncingGizmo = false;
let recomputeTimer = null;

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let pointerDownPos = { x: 0, y: 0 };
let activeCutHitPlaneMesh = null;
let activeCrossSectionPolys = [];

function getActiveCut() {
  return state.cuts.find((c) => c.id === state.activeCutId) || null;
}

async function init() {
  initThreeScene();
  applyTheme(state.theme);
  bindEvents();

  const wasm = await initCSGEngine();
  state.wasm = wasm;
  const dot = dom.engineStatus.querySelector('.status-dot');
  if (wasm) {
    dot.classList.remove('loading');
    dot.classList.add('ready');
    dom.engineStatusText.textContent = 'Manifold CSG Ready';
  } else {
    dom.engineStatusText.textContent = 'CSG Unavailable';
    showToast('Failed to load Manifold CSG engine. Check network connection.', 'error');
  }

  loadSample('long-organizer');
  animate();
}

function initThreeScene() {
  scene = new THREE.Scene();

  const width = dom.canvasContainer.clientWidth || 800;
  const height = dom.canvasContainer.clientHeight || 600;

  // Z-up coordinate convention for 3D printing
  camera = new THREE.PerspectiveCamera(42, width / height, 0.5, 6000);
  camera.up.set(0, 0, 1);
  camera.position.set(220, -240, 190);

  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(0x000000, 0);
  renderer.setSize(width, height);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  dom.canvasContainer.appendChild(renderer.domElement);

  orbitControls = new OrbitControls(camera, renderer.domElement);
  orbitControls.enableDamping = true;
  orbitControls.dampingFactor = 0.08;
  orbitControls.screenSpacePanning = true;

  // 3-Point Studio Lighting (matching EdgeCraft STL)
  const ambientLight = new THREE.AmbientLight(0xdbeafe, 0.78);
  scene.add(ambientLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
  keyLight.position.set(160, -140, 240);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.65);
  fillLight.position.set(-180, 150, 110);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xfde68a, 0.42);
  rimLight.position.set(0, 180, -120);
  scene.add(rimLight);

  // Print bed Grid rotated onto XY plane (Z=0)
  const grid = new THREE.GridHelper(360, 18, 0x94a3b8, 0xcbd5e1);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -0.05;
  scene.add(grid);

  partsGroup = new THREE.Group();
  pegsPlateGroup = new THREE.Group();
  bedGroup = new THREE.Group();
  planesGroup = new THREE.Group();
  markersGroup = new THREE.Group();

  scene.add(partsGroup);
  scene.add(pegsPlateGroup);
  scene.add(bedGroup);
  scene.add(planesGroup);
  scene.add(markersGroup);

  scene.add(gizmoDummy);
  transformControls = new TransformControls(camera, renderer.domElement);
  transformControls.setSpace('local');
  transformControls.setSize(0.85);
  transformControls.addEventListener('dragging-changed', (e) => {
    orbitControls.enabled = !e.value;
    if (!e.value) {
      pushHistory('Moved/tilted cut plane');
    }
  });
  transformControls.addEventListener('objectChange', () => {
    if (isSyncingGizmo) return;
    const cut = getActiveCut();
    if (!cut) return;
    cut.position = [
      round1(gizmoDummy.position.x),
      round1(gizmoDummy.position.y),
      round1(gizmoDummy.position.z),
    ];
    const deg = THREE.MathUtils.radToDeg;
    cut.rotation = [
      round1(deg(gizmoDummy.rotation.x)),
      round1(deg(gizmoDummy.rotation.y)),
      round1(deg(gizmoDummy.rotation.z)),
    ];
    syncCutPositionRotationInputs(cut);
    rebuildPlaneHelpers();
    scheduleRecompute(90);
  });
  rebuildBedOverlay();
  scene.add(transformControls.getHelper());
  window.addEventListener('resize', onWindowResize);
}

function onWindowResize() {
  if (!dom.canvasContainer || !renderer || !camera) return;
  const w = dom.canvasContainer.clientWidth;
  const h = dom.canvasContainer.clientHeight;
  if (w === 0 || h === 0) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}

function animate() {
  requestAnimationFrame(animate);
  if (orbitControls) orbitControls.update();
  if (renderer && scene && camera) renderer.render(scene, camera);
}

function applyTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', state.theme);
  try {
    localStorage.setItem('splitcraft-theme', state.theme);
  } catch (_) {}

  if (state.theme === 'dark') {
    dom.themeIcon.textContent = '☀️';
    dom.themeLabel.textContent = 'Light';
  } else {
    dom.themeIcon.textContent = '🌙';
    dom.themeLabel.textContent = 'Dark';
  }
  renderParts3D();
}

function loadSample(key) {
  const { geometry, name, meta } = createSampleModel(key, state.wasm);
  const cut = createDefaultCut({
    name: 'Cut 1 (X)',
    position: meta?.defaultCut?.position ? [...meta.defaultCut.position] : [0, 0, 15],
    rotation: [0, 0, 0],
  });
  setLoadedModel(geometry, name, [cut]);
}

function setLoadedModel(geometry, name, initialCuts = null) {
  if (state.baseGeometry) state.baseGeometry.dispose();
  if (state.baseManifold) {
    try {
      state.baseManifold.delete();
    } catch (_) {}
    state.baseManifold = null;
  }

  state.modelName = name;
  state.baseGeometry = geometry;
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const sz = new THREE.Vector3();
  bb.getSize(sz);
  state.modelSize = { x: sz.x, y: sz.y, z: sz.z };

  if (state.wasm) {
    try {
      const mRes = geometryToManifold(state.wasm, geometry);
      state.baseManifold = mRes.manifold;
      state.modelIsManifold = mRes.isManifold;
      dom.infoManifold.textContent = mRes.isManifold
        ? `Watertight (${mRes.triangleCount.toLocaleString()} tris)`
        : `Repaired (${mRes.triangleCount.toLocaleString()} tris)`;
    } catch (err) {
      state.modelIsManifold = false;
      dom.infoManifold.textContent = 'Non-manifold error';
      showToast(err.message, 'error');
    }
  }

  dom.infoDimensions.textContent = `${sz.x.toFixed(1)} × ${sz.y.toFixed(1)} × ${sz.z.toFixed(1)}`;
  state.hiddenPartIds.clear();
  state.soloPartId = null;

  nextCutNum = 1;
  state.cuts = initialCuts || [
    createDefaultCut({
      name: 'Cut 1 (X)',
      position: [0, 0, round1(sz.z * 0.5)],
      rotation: [0, 0, 0],
    }),
  ];
  state.activeCutId = state.cuts[0]?.id || null;

  state.history = [];
  state.historyIndex = -1;
  pushHistory(`Loaded ${name}`);

  fitCameraToModel();
  runCutPipelineNow();
  syncAllUI();
}

function fitCameraToModel() {
  const sx = state.modelSize.x || 120;
  const sy = state.modelSize.y || 120;
  const sz = state.modelSize.z || 40;
  const maxDim = Math.max(sx, sy, sz, 60);
  const dist = maxDim * 1.45;
  orbitControls.target.set(0, 0, sz * 0.45);
  camera.position.set(dist * 0.72, -dist * 0.85, dist * 0.68);
  orbitControls.update();
}

function pushHistory(label = 'Edit') {
  const snap = {
    label,
    cuts: structuredClone(state.cuts),
    activeCutId: state.activeCutId,
  };
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(snap);
  if (state.history.length > 40) state.history.shift();
  state.historyIndex = state.history.length - 1;
  updateUndoRedoButtons();
}

function undo() {
  if (state.historyIndex <= 0) return;
  state.historyIndex--;
  const snap = state.history[state.historyIndex];
  state.cuts = structuredClone(snap.cuts);
  state.activeCutId = snap.activeCutId;
  updateUndoRedoButtons();
  runCutPipelineNow();
  syncAllUI();
}

function redo() {
  if (state.historyIndex >= state.history.length - 1) return;
  state.historyIndex++;
  const snap = state.history[state.historyIndex];
  state.cuts = structuredClone(snap.cuts);
  state.activeCutId = snap.activeCutId;
  updateUndoRedoButtons();
  runCutPipelineNow();
  syncAllUI();
}

function updateUndoRedoButtons() {
  dom.btnUndo.disabled = state.historyIndex <= 0;
  dom.btnRedo.disabled = state.historyIndex >= state.history.length - 1;
}

function scheduleRecompute(delayMs = 110) {
  if (recomputeTimer) clearTimeout(recomputeTimer);
  recomputeTimer = setTimeout(() => {
    recomputeTimer = null;
    runCutPipelineNow();
  }, delayMs);
}

function runCutPipelineNow() {
  if (!state.wasm || !state.baseManifold) return;

  disposePipelineResult(state.pipelineResult);
  const baseName = state.modelName.replace(/\.stl$/i, '');

  try {
    state.pipelineResult = evaluateCutPipeline(
      state.wasm,
      state.baseManifold,
      state.cuts,
      baseName
    );
  } catch (err) {
    console.error('Cut pipeline error:', err);
    showToast(`Slicing error: ${err.message}`, 'error');
    return;
  }

  renderParts3D();
  renderPartsListUI();
  updateCutTargetDropdown();
  rebuildPlaneHelpers();
  renderConnectorWarningsUI();
}

function renderParts3D() {
  clearGroup(partsGroup);
  clearGroup(pegsPlateGroup);

  const res = state.pipelineResult;
  if (!res) return;

  const isDark = state.theme === 'dark';
  const explode = state.explodeDistance;

  for (const part of res.parts) {
    const visible =
      !state.hiddenPartIds.has(part.id) &&
      (!state.soloPartId || state.soloPartId === part.id);
    if (!visible) continue;

    const color = state.showPartColors
      ? part.colorHex
      : isDark
      ? 0x64748b
      : 0x94a3b8;

    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.42,
      metalness: 0.1,
      flatShading: true,
      polygonOffset: true,
      polygonOffsetFactor: 1.2,
      polygonOffsetUnits: 1.5,
    });

    const mesh = new THREE.Mesh(part.geometry, mat);
    mesh.position.copy(part.explodeVec).multiplyScalar(explode);
    partsGroup.add(mesh);

    if (state.showWireframe) {
      const wireGeo = new THREE.WireframeGeometry(part.geometry);
      const wireMat = new THREE.LineBasicMaterial({
        color: isDark ? 0xe2e8f0 : 0x334155,
        transparent: true,
        opacity: 0.22,
      });
      const wire = new THREE.LineSegments(wireGeo, wireMat);
      wire.position.copy(mesh.position);
      partsGroup.add(wire);
    }
  }

  // Render separate connectors floating in-place during exploded view
  if (explode > 0 && res.separateWorldItems?.length > 0) {
    const pegMat = new THREE.MeshStandardMaterial({
      color: 0x14b8a6,
      roughness: 0.35,
      metalness: 0.15,
      flatShading: true,
    });
    for (const item of res.separateWorldItems) {
      const m = new THREE.Mesh(item.geometry, pegMat);
      m.position.copy(item.explodeVec).multiplyScalar(explode);
      partsGroup.add(m);
    }
  }

  // Render laid-flat printable pegs plate offset to the front of the bed only when toggled ON
  if (state.showPegsPlate && res.printablePlatePart) {
    const plate = res.printablePlatePart;
    const plateMat = new THREE.MeshStandardMaterial({
      color: 0x14b8a6,
      roughness: 0.38,
      metalness: 0.12,
      flatShading: true,
    });
    const offsetY = -(state.modelSize.y * 0.5 + plate.size.y * 0.5 + 32);
    const plateMesh = new THREE.Mesh(plate.geometry, plateMat);
    plateMesh.position.set(0, offsetY, 0);
    pegsPlateGroup.add(plateMesh);

    // Subtle bordered tray pad so it is unmistakably a separate pegs plate
    const padW = plate.size.x + 12;
    const padH = plate.size.y + 12;
    const padGeo = new THREE.PlaneGeometry(padW, padH);
    const padMat = new THREE.MeshBasicMaterial({
      color: 0x14b8a6,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const padMesh = new THREE.Mesh(padGeo, padMat);
    padMesh.position.set(0, offsetY, 0.05);
    pegsPlateGroup.add(padMesh);

    const padEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(padGeo),
      new THREE.LineBasicMaterial({ color: 0x0d9488, transparent: true, opacity: 0.8 })
    );
    padEdges.position.set(0, offsetY, 0.06);
    pegsPlateGroup.add(padEdges);
  }
}

function rebuildPlaneHelpers() {
  clearGroup(planesGroup);
  clearGroup(markersGroup);
  activeCutHitPlaneMesh = null;
  activeCrossSectionPolys = [];

  const activeCut = getActiveCut();

  if (!activeCut || !state.showPlanes) {
    transformControls.detach();
    return;
  }

  // Sync Gizmo to activeCut
  isSyncingGizmo = true;
  gizmoDummy.position.set(activeCut.position[0], activeCut.position[1], activeCut.position[2]);
  gizmoDummy.rotation.set(
    THREE.MathUtils.degToRad(activeCut.rotation[0]),
    THREE.MathUtils.degToRad(activeCut.rotation[1]),
    THREE.MathUtils.degToRad(activeCut.rotation[2]),
    'XYZ'
  );
  gizmoDummy.updateMatrixWorld(true);
  isSyncingGizmo = false;

  if (state.gizmoMode === 'off') {
    transformControls.detach();
  } else {
    transformControls.setMode(state.gizmoMode);
    transformControls.attach(gizmoDummy);
  }

  const maxDim = Math.max(state.modelSize.x, state.modelSize.y, state.modelSize.z, 80);
  const planeSpan = maxDim * 1.15;

  for (const cut of state.cuts) {
    if (!cut.enabled) continue;
    const isActive = cut.id === activeCut.id;
    const frame = getCutPlaneFrame(cut);
    const blade = Math.max(0, cut.bladeThickness ?? 0);

    // Build plane quad in local (u, v, z=0) transformed to world
    const planeGeo = new THREE.PlaneGeometry(planeSpan, planeSpan);
    const planeMat = new THREE.MeshBasicMaterial({
      color: isActive ? 0x0ea5e9 : 0x64748b,
      transparent: true,
      opacity: isActive ? 0.16 : 0.06,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const planeMesh = new THREE.Mesh(planeGeo, planeMat);
    planeMesh.applyMatrix4(frame.localToWorld);
    planesGroup.add(planeMesh);

    if (isActive) {
      activeCutHitPlaneMesh = planeMesh;
    }

    const edgeGeo = new THREE.EdgesGeometry(planeGeo);
    const edgeMat = new THREE.LineBasicMaterial({
      color: isActive ? 0x0284c7 : 0x94a3b8,
      transparent: true,
      opacity: isActive ? 0.85 : 0.35,
    });
    const border = new THREE.LineSegments(edgeGeo, edgeMat);
    border.applyMatrix4(frame.localToWorld);
    planesGroup.add(border);

    // Show kerf slab borders when blade > 0 on active cut
    if (isActive && blade > 0.05) {
      for (const offsetZ of [-blade * 0.5, blade * 0.5]) {
        const kerfEdge = new THREE.EdgesGeometry(new THREE.PlaneGeometry(planeSpan, planeSpan));
        const kerfMat = new THREE.LineBasicMaterial({
          color: 0xf43f5e,
          transparent: true,
          opacity: 0.55,
        });
        const kerfLine = new THREE.LineSegments(kerfEdge, kerfMat);
        const shiftM = new THREE.Matrix4().makeTranslation(0, 0, offsetZ);
        kerfLine.applyMatrix4(frame.localToWorld.clone().multiply(shiftM));
        planesGroup.add(kerfLine);
      }
    }
  }

  // Draw Cross-Section Contour & Connector Markers for the active cut
  let diag = state.pipelineResult?.cutDiagnostics?.get(activeCut.id);
  if ((!diag || diag.crossSectionPolys.length === 0) && state.baseManifold) {
    diag = previewCutCrossSection(state.baseManifold, activeCut);
  }
  if (diag) {
    activeCrossSectionPolys = diag.crossSectionPolys || [];
    const frame = diag.frame || getCutPlaneFrame(activeCut);

    // Draw crisp outline of the solid cross-section
    for (const ring of activeCrossSectionPolys) {
      if (ring.length < 3) continue;
      const pts = [];
      for (const [u, v] of ring) {
        pts.push(new THREE.Vector3(u, v, 0).applyMatrix4(frame.localToWorld));
      }
      pts.push(pts[0].clone());
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x0284c7 });
      planesGroup.add(new THREE.Line(lineGeo, lineMat));
    }

    // Draw amber connector anchor spheres on the cut plane
    if (activeCut.connectorType !== 'none' && diag.placedPoints?.length) {
      const markerGeo = new THREE.SphereGeometry(2.6, 14, 14);
      const markerMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
      for (let idx = 0; idx < diag.placedPoints.length; idx++) {
        const [u, v] = diag.placedPoints[idx];
        const m = new THREE.Mesh(markerGeo, markerMat);
        m.position.set(u, v, 0).applyMatrix4(frame.localToWorld);
        m.userData.markerIndex = idx;
        markersGroup.add(m);
      }
    }
  }
}

function rebuildBedOverlay() {
  clearGroup(bedGroup);
  if (!state.bed.show) return;

  const { x, y, z } = state.bed;
  const boxGeo = new THREE.BoxGeometry(x, y, z);
  const edges = new THREE.EdgesGeometry(boxGeo);
  boxGeo.dispose();

  const mat = new THREE.LineBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0.65,
  });
  const wire = new THREE.LineSegments(edges, mat);
  wire.position.set(0, 0, z * 0.5);
  bedGroup.add(wire);
}

function renderCutsListUI() {
  dom.cutsList.innerHTML = '';
  if (state.cuts.length === 0) {
    dom.cutsList.innerHTML = `<div class="empty-state">No cuts yet. Click <strong>+ Add Cut</strong> or <strong>Auto-Grid</strong>.</div>`;
    return;
  }

  for (const cut of state.cuts) {
    const row = document.createElement('div');
    row.className = `cut-item${cut.id === state.activeCutId ? ' active' : ''}${
      cut.enabled ? '' : ' disabled-cut'
    }`;

    const connLabel =
      cut.connectorType === 'none'
        ? 'Plain'
        : cut.connectorType === 'dovetail'
        ? 'Dovetail'
        : cut.connectorType === 'separate-peg'
        ? 'Dowel Pegs'
        : cut.connectorType === 'integrated-peg'
        ? 'Int. Pins'
        : 'Tenon';

    const targetTag = cut.targetPartId && cut.targetPartId !== 'all' ? ` • ${cut.targetPartId}` : '';
    const bladeTag = cut.bladeThickness > 0 ? ` • ${cut.bladeThickness.toFixed(1)}mm kerf` : '';

    row.innerHTML = `
      <div class="item-left">
        <input type="checkbox" ${cut.enabled ? 'checked' : ''} title="Enable/disable cut" />
        <div class="item-text">
          <span class="item-title">${escapeHtml(cut.name)}</span>
          <span class="item-sub">${connLabel}${targetTag}${bladeTag}</span>
        </div>
      </div>
      <div class="item-actions">
        <button type="button" class="icon-mini-btn danger" title="Delete cut">✕</button>
      </div>
    `;

    const cb = row.querySelector('input[type="checkbox"]');
    cb.addEventListener('click', (e) => {
      e.stopPropagation();
      cut.enabled = cb.checked;
      pushHistory(`${cut.enabled ? 'Enabled' : 'Disabled'} ${cut.name}`);
      runCutPipelineNow();
      renderCutsListUI();
    });

    const delBtn = row.querySelector('.danger');
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.cuts = state.cuts.filter((c) => c.id !== cut.id);
      if (state.activeCutId === cut.id) {
        state.activeCutId = state.cuts[0]?.id || null;
      }
      pushHistory(`Deleted ${cut.name}`);
      runCutPipelineNow();
      syncAllUI();
    });

    row.addEventListener('click', () => {
      state.activeCutId = cut.id;
      syncAllUI();
      rebuildPlaneHelpers();
    });

    dom.cutsList.appendChild(row);
  }
}

function updateCutTargetDropdown() {
  const cut = getActiveCut();
  const prevVal = cut?.targetPartId || 'all';
  dom.cutTargetSelect.innerHTML = `<option value="all">Whole Model (All intersecting parts)</option>`;

  const parts = state.pipelineResult?.parts || [];
  // Estimate parts available before/at this cut by offering current parts (except if only 1 part)
  if (parts.length > 1) {
    for (const p of parts) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `Part ${p.index} only (${p.size.x.toFixed(0)}×${p.size.y.toFixed(0)}×${p.size.z.toFixed(0)} mm)`;
      dom.cutTargetSelect.appendChild(opt);
    }
  }
  dom.cutTargetSelect.value =
    [...dom.cutTargetSelect.options].some((o) => o.value === prevVal) ? prevVal : 'all';
}

function renderPartsListUI() {
  dom.partsList.innerHTML = '';
  const res = state.pipelineResult;
  const parts = res?.parts || [];
  const allItems = [...parts];
  if (res?.printablePlatePart) allItems.push(res.printablePlatePart);

  dom.partsCountBadge.textContent =
    parts.length === 1 ? '1 part' : `${parts.length} parts${res?.printablePlatePart ? ' + pegs' : ''}`;

  if (allItems.length === 0) {
    dom.partsList.innerHTML = `<div class="empty-state">Waiting for model...</div>`;
    return;
  }

  for (const part of allItems) {
    const fits =
      part.size.x <= state.bed.x + 0.05 &&
      part.size.y <= state.bed.y + 0.05 &&
      part.size.z <= state.bed.z + 0.05;

    const isHidden = state.hiddenPartIds.has(part.id);
    const isSolo = state.soloPartId === part.id;

    const row = document.createElement('div');
    row.className = 'part-item';
    const displayTitle = part.isPegsPlate
      ? `Printable Pegs (${part.pegCount})`
      : `Part ${part.index}`;

    row.innerHTML = `
      <div class="item-left">
        <span class="part-color-dot" style="background:#${part.colorHex.toString(16).padStart(6, '0')}"></span>
        <div class="item-text">
          <span class="item-title">${displayTitle}</span>
          <span class="item-sub">${part.size.x.toFixed(1)} × ${part.size.y.toFixed(1)} × ${part.size.z.toFixed(1)} mm</span>
        </div>
      </div>
      <div class="item-actions">
        <span class="bed-badge ${fits ? 'fits' : 'exceeds'}">${fits ? 'Fits ✓' : 'Exceeds ⚠'}</span>
        ${
          part.isPegsPlate
            ? ''
            : `<button type="button" class="icon-mini-btn btn-hide ${isHidden ? 'active' : ''}" title="Hide/Show part">👁</button>
               <button type="button" class="icon-mini-btn btn-solo ${isSolo ? 'active' : ''}" title="Isolate part">◎</button>`
        }
        <button type="button" class="icon-mini-btn btn-dl" title="Download ${part.name}.stl">⬇</button>
      </div>
    `;

    if (!part.isPegsPlate) {
      row.querySelector('.btn-hide').addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.hiddenPartIds.has(part.id)) state.hiddenPartIds.delete(part.id);
        else state.hiddenPartIds.add(part.id);
        renderParts3D();
        renderPartsListUI();
      });

      row.querySelector('.btn-solo').addEventListener('click', (e) => {
        e.stopPropagation();
        state.soloPartId = state.soloPartId === part.id ? null : part.id;
        renderParts3D();
        renderPartsListUI();
      });
    }

    row.querySelector('.btn-dl').addEventListener('click', (e) => {
      e.stopPropagation();
      downloadSinglePartSTL(part);
    });

    dom.partsList.appendChild(row);
  }
}

function syncCutPositionRotationInputs(cut) {
  dom.cutPosX.value = round1(cut.position[0]);
  dom.cutPosY.value = round1(cut.position[1]);
  dom.cutPosZ.value = round1(cut.position[2]);
  dom.cutRotX.value = round1(cut.rotation[0]);
  dom.cutRotY.value = round1(cut.rotation[1]);
  dom.cutRotZ.value = round1(cut.rotation[2]);
}

function syncAllUI() {
  renderCutsListUI();
  renderPartsListUI();
  updateCutTargetDropdown();

  const cut = getActiveCut();
  const hasCut = Boolean(cut);
  dom.activeCutControls.classList.toggle('hidden', !hasCut);
  if (!cut) return;

  syncCutPositionRotationInputs(cut);

  // Gizmo mode buttons
  dom.gizmoModeBtns.forEach((b) =>
    b.classList.toggle('active', b.dataset.gizmoMode === state.gizmoMode)
  );

  // Blade thickness
  const maxBlade = Math.max(1, cut.maxBladeMm ?? 10);
  dom.bladeMaxInput.value = maxBlade;
  dom.bladeSlider.max = maxBlade;
  dom.bladeInput.max = Math.max(maxBlade, 200);
  dom.bladeInput.value = cut.bladeThickness.toFixed(2);
  dom.bladeSlider.value = Math.min(maxBlade, cut.bladeThickness);
  dom.bladeValPill.textContent = `${cut.bladeThickness.toFixed(2)} mm`;

  dom.kerfModeBtns.forEach((b) =>
    b.classList.toggle('active', b.dataset.kerfMode === cut.kerfMode)
  );
  dom.kerfModeHint.textContent =
    cut.kerfMode === 'bridge'
      ? 'Connectors bridge across the kerf gap to preserve exact outer dimensions.'
      : 'Removes blade thickness centered on the plane; connectors seat flush.';

  // Connector type
  dom.connCards.forEach((c) =>
    c.classList.toggle('active', c.dataset.connType === cut.connectorType)
  );
  dom.btnConnNone.classList.toggle('active', cut.connectorType === 'none');

  const isNone = cut.connectorType === 'none';
  dom.connectorParamsWrap.classList.toggle('hidden', isNone);
  dom.placementSection.classList.toggle('hidden', isNone);
  dom.toleranceSection.classList.toggle('hidden', isNone);

  dom.paramsDovetail.classList.toggle('hidden', cut.connectorType !== 'dovetail');
  dom.paramsPeg.classList.toggle(
    'hidden',
    cut.connectorType !== 'separate-peg' && cut.connectorType !== 'integrated-peg'
  );
  dom.paramsTenon.classList.toggle('hidden', cut.connectorType !== 'tenon');

  // Dovetail controls
  dom.dtStyleBtns.forEach((b) =>
    b.classList.toggle('active', b.dataset.dtStyle === cut.dovetailStyle)
  );
  dom.dtBlindLenGroup.classList.toggle('hidden', cut.dovetailStyle !== 'blind');
  dom.dtWidth.value = cut.dovetailWidth;
  dom.dtWidthSlider.value = Math.min(60, cut.dovetailWidth);
  dom.dtAngleSlider.value = cut.dovetailAngle;
  dom.dtAngleVal.textContent = `${cut.dovetailAngle}°`;
  dom.dtBlindLen.value = cut.dovetailBlindLength;
  dom.dtSlideAngleSlider.value = cut.slideAngleDeg;
  dom.dtSlideAngleVal.textContent = `${cut.slideAngleDeg}°`;

  // Peg controls
  dom.pegShapeBtns.forEach((b) =>
    b.classList.toggle('active', b.dataset.pegShape === cut.pegShape)
  );
  dom.pegDiameter.value = cut.pegDiameter;
  dom.pegDiameterSlider.value = Math.min(24, cut.pegDiameter);

  // Tenon controls
  dom.tenonModeBtns.forEach((b) =>
    b.classList.toggle(
      'active',
      (b.dataset.tenonMode === 'separate') === Boolean(cut.tenonSeparate)
    )
  );
  dom.tenonWidth.value = cut.tenonWidth;
  dom.tenonThickness.value = cut.tenonThickness;

  // Depth & Flip Side
  dom.connDepth.value = cut.depth;
  dom.connDepthSlider.value = Math.min(30, cut.depth);
  const showFlip =
    cut.connectorType === 'dovetail' ||
    cut.connectorType === 'integrated-peg' ||
    (cut.connectorType === 'tenon' && !cut.tenonSeparate);
  dom.flipSideGroup.classList.toggle('hidden', !showFlip);

  // Placement
  dom.placeModeBtns.forEach((b) =>
    b.classList.toggle('active', b.dataset.placeMode === cut.placementMode)
  );
  dom.autoPlacementControls.classList.toggle('hidden', cut.placementMode !== 'auto');
  dom.manualPlacementControls.classList.toggle('hidden', cut.placementMode !== 'manual');
  dom.placeCount.value = cut.count;
  dom.placeMargin.value = cut.edgeMargin;
  dom.placeShift.value = cut.shiftOffset;

  // Tolerance
  dom.toleranceToggle.checked = Boolean(cut.toleranceEnabled);
  dom.toleranceControls.classList.toggle('hidden', !cut.toleranceEnabled);
  dom.clearanceInput.value = Number(cut.clearance).toFixed(2);
  dom.clearanceSlider.value = Math.min(0.6, cut.clearance);
  dom.tolPresetBtns.forEach((b) =>
    b.classList.toggle('active', Math.abs(parseFloat(b.dataset.tol) - cut.clearance) < 0.01)
  );
  dom.advancedFitToggle.checked = Boolean(cut.advancedFit);
  dom.advancedFitFields.style.opacity = cut.advancedFit ? '1' : '0.5';
  dom.tolWall.value = cut.wallClearance;
  dom.tolDepth.value = cut.depthClearance;
  dom.tolChamfer.value = cut.leadChamfer;
  renderConnectorWarningsUI();
}

function renderConnectorWarningsUI() {
  const banner = dom.connectorWarningBanner;
  if (!banner) return;

  const cut = getActiveCut();
  const diag = cut && state.pipelineResult?.cutDiagnostics?.get(cut.id);
  const warnings = diag?.warnings || [];

  if (!cut || cut.connectorType === 'none' || warnings.length === 0) {
    banner.classList.add('hidden');
    banner.classList.remove('severity-error', 'severity-warn');
    banner.innerHTML = '';
    return;
  }

  // Prioritize error over warn
  const primary = warnings.find((w) => w.severity === 'error') || warnings[0];
  banner.classList.remove('hidden', 'severity-error', 'severity-warn');
  banner.classList.add(primary.severity === 'error' ? 'severity-error' : 'severity-warn');

  const icon = primary.severity === 'error' ? '⛔' : '⚠';
  banner.innerHTML = `
    <div class="conn-warning-header">
      <span class="conn-warning-icon" aria-hidden="true">${icon}</span>
      <span>${escapeHtml(primary.message)}</span>
    </div>
    ${
      primary.suggestion
        ? `<button type="button" class="btn-autofit">Auto-Fit Size</button>`
        : ''
    }
  `;

  if (primary.suggestion) {
    banner.querySelector('.btn-autofit').addEventListener('click', () => {
      const active = getActiveCut();
      if (!active) return;
      Object.assign(active, primary.suggestion);
      pushHistory('Auto-fit connector size');
      syncAllUI();
      runCutPipelineNow();
      showToast('Connector resized to fit cut cross-section.', 'success');
    });
  }
}

function downloadSinglePartSTL(part) {
  const bytes = buildBinarySTL(part.geometry, {
    orientationMode: part.isPegsPlate ? 'dropZ' : state.exportOrientation,
    layNormal: part.layNormal,
  });
  triggerDownload(new Blob([bytes], { type: 'application/octet-stream' }), `${part.name}.stl`);
  showToast(`Downloaded ${part.name}.stl`, 'success');
}

function exportAllZIP() {
  const res = state.pipelineResult;
  if (!res || res.parts.length === 0) {
    showToast('No parts available to export.', 'warn');
    return;
  }

  const entries = [];
  for (const part of res.parts) {
    const bytes = buildBinarySTL(part.geometry, {
      orientationMode: state.exportOrientation,
      layNormal: part.layNormal,
    });
    entries.push({ name: `${part.name}.stl`, data: bytes });
  }
  if (res.printablePlatePart) {
    const pegBytes = buildBinarySTL(res.printablePlatePart.geometry, {
      orientationMode: 'dropZ',
    });
    entries.push({ name: `${res.printablePlatePart.name}.stl`, data: pegBytes });
  }

  const zipBlob = createZipBlob(entries);
  const baseName = state.modelName.replace(/\.stl$/i, '');
  triggerDownload(zipBlob, `${baseName}_split_stls.zip`);
  showToast(`Exported ${entries.length} STL file(s) in ZIP archive.`, 'success');
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function applyAutoGridCuts() {
  if (!state.baseGeometry) return;
  state.baseGeometry.computeBoundingBox();
  const bb = state.baseGeometry.boundingBox;
  const sx = bb.max.x - bb.min.x;
  const sy = bb.max.y - bb.min.y;
  const sz = bb.max.z - bb.min.z;

  const margin = 12; // safety margin inside bed
  const maxX = Math.max(40, state.bed.x - margin);
  const maxY = Math.max(40, state.bed.y - margin);
  const maxZ = Math.max(40, state.bed.z - margin);

  const countX = Math.max(1, Math.ceil(sx / maxX));
  const countY = Math.max(1, Math.ceil(sy / maxY));
  const countZ = Math.max(1, Math.ceil(sz / maxZ));

  if (countX === 1 && countY === 1 && countZ === 1) {
    showToast('Model already fits inside the selected printer bed!', 'success');
    return;
  }

  const template = getActiveCut() || createDefaultCut();
  const newCuts = [];
  nextCutNum = 1;

  for (let i = 1; i < countX; i++) {
    const posX = round1(bb.min.x + (sx * i) / countX);
    newCuts.push(
      createDefaultCut({
        ...structuredClone(template),
        id: `cut-${nextCutNum++}`,
        name: `Grid X${i}`,
        targetPartId: 'all',
        position: [posX, 0, round1((bb.min.z + bb.max.z) * 0.5)],
        rotation: [0, 0, 0],
        manualPoints: [],
      })
    );
  }

  for (let i = 1; i < countY; i++) {
    const posY = round1(bb.min.y + (sy * i) / countY);
    newCuts.push(
      createDefaultCut({
        ...structuredClone(template),
        id: `cut-${nextCutNum++}`,
        name: `Grid Y${i}`,
        targetPartId: 'all',
        position: [0, posY, round1((bb.min.z + bb.max.z) * 0.5)],
        rotation: [0, 0, 90],
        manualPoints: [],
      })
    );
  }

  for (let i = 1; i < countZ; i++) {
    const posZ = round1(bb.min.z + (sz * i) / countZ);
    newCuts.push(
      createDefaultCut({
        ...structuredClone(template),
        id: `cut-${nextCutNum++}`,
        name: `Grid Z${i}`,
        targetPartId: 'all',
        position: [0, 0, posZ],
        rotation: [0, -90, 0],
        manualPoints: [],
      })
    );
  }

  state.cuts = newCuts;
  state.activeCutId = newCuts[0].id;
  pushHistory(`Auto-Grid (${countX}×${countY}×${countZ})`);
  runCutPipelineNow();
  syncAllUI();
  showToast(
    `Generated ${newCuts.length} grid cut(s) for ${state.bed.x}×${state.bed.y}×${state.bed.z} mm bed.`,
    'success'
  );
}

function bindEvents() {
  // File upload & Drag/Drop
  dom.fileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleUploadedSTLFile(file);
    dom.fileInput.value = '';
  });

  dom.viewportWrapper.addEventListener('dragover', (e) => {
    e.preventDefault();
    dom.dropOverlay.classList.remove('hidden');
  });
  dom.viewportWrapper.addEventListener('dragleave', (e) => {
    if (!dom.viewportWrapper.contains(e.relatedTarget)) {
      dom.dropOverlay.classList.add('hidden');
    }
  });
  dom.viewportWrapper.addEventListener('drop', (e) => {
    e.preventDefault();
    dom.dropOverlay.classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleUploadedSTLFile(file);
  });

  dom.sampleSelect.addEventListener('change', () => loadSample(dom.sampleSelect.value));
  dom.btnUndo.addEventListener('click', undo);
  dom.btnRedo.addEventListener('click', redo);
  dom.btnResetCuts.addEventListener('click', () => {
    nextCutNum = 1;
    state.cuts = [
      createDefaultCut({
        name: 'Cut 1 (X)',
        position: [0, 0, round1(state.modelSize.z * 0.5)],
      }),
    ];
    state.activeCutId = state.cuts[0].id;
    pushHistory('Reset cuts');
    runCutPipelineNow();
    syncAllUI();
  });

  dom.btnExportZip.addEventListener('click', exportAllZIP);
  dom.btnThemeToggle.addEventListener('click', () =>
    applyTheme(state.theme === 'dark' ? 'light' : 'dark')
  );

  // Libraries modal
  dom.btnOpenLibraries.addEventListener('click', () =>
    dom.librariesModal.classList.remove('hidden')
  );
  dom.btnCloseLibraries.addEventListener('click', () =>
    dom.librariesModal.classList.add('hidden')
  );
  dom.btnDoneLibraries.addEventListener('click', () =>
    dom.librariesModal.classList.add('hidden')
  );
  dom.librariesModal.addEventListener('click', (e) => {
    if (e.target === dom.librariesModal) dom.librariesModal.classList.add('hidden');
  });

  // Printer Bed
  dom.bedOverlayToggle.addEventListener('change', () => {
    state.bed.show = dom.bedOverlayToggle.checked;
    rebuildBedOverlay();
  });
  dom.bedPresetSelect.addEventListener('change', () => {
    const val = dom.bedPresetSelect.value;
    dom.customBedInputs.classList.toggle('hidden', val !== 'custom');
    if (val !== 'custom') {
      const [x, y, z] = val.split('x').map(Number);
      state.bed.x = x;
      state.bed.y = y;
      state.bed.z = z;
      dom.bedX.value = x;
      dom.bedY.value = y;
      dom.bedZ.value = z;
      rebuildBedOverlay();
      renderPartsListUI();
    }
  });
  for (const [el, key] of [
    [dom.bedX, 'x'],
    [dom.bedY, 'y'],
    [dom.bedZ, 'z'],
  ]) {
    el.addEventListener('input', () => {
      state.bed[key] = Math.max(40, parseFloat(el.value) || 220);
      rebuildBedOverlay();
      renderPartsListUI();
    });
  }
  dom.btnAutoGrid.addEventListener('click', applyAutoGridCuts);

  // Cut List & Transform
  dom.btnAddCut.addEventListener('click', () => {
    const current = getActiveCut();
    const rot = current ? [0, 0, current.rotation[2] === 0 ? 90 : 0] : [0, 0, 90];
    const newCut = createDefaultCut({
      name: `Cut ${nextCutNum} (${rot[2] === 90 ? 'Y' : 'X'})`,
      position: [0, 0, round1(state.modelSize.z * 0.5)],
      rotation: rot,
    });
    state.cuts.push(newCut);
    state.activeCutId = newCut.id;
    pushHistory(`Added ${newCut.name}`);
    runCutPipelineNow();
    syncAllUI();
  });

  dom.axisPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const cut = getActiveCut();
      if (!cut) return;
      const axis = btn.dataset.axis;
      if (axis === 'X') cut.rotation = [0, 0, 0];
      if (axis === 'Y') cut.rotation = [0, 0, 90];
      if (axis === 'Z') cut.rotation = [0, -90, 0];
      cut.name = `Cut (${axis})`;
      pushHistory(`Aligned ${cut.name}`);
      runCutPipelineNow();
      syncAllUI();
    });
  });

  dom.gizmoModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.gizmoMode = btn.dataset.gizmoMode;
      dom.gizmoModeBtns.forEach((b) =>
        b.classList.toggle('active', b.dataset.gizmoMode === state.gizmoMode)
      );
      rebuildPlaneHelpers();
    });
  });

  dom.cutTargetSelect.addEventListener('change', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.targetPartId = dom.cutTargetSelect.value;
    pushHistory(`Targeted ${cut.targetPartId}`);
    runCutPipelineNow();
    renderCutsListUI();
  });

  const posInputs = [
    [dom.cutPosX, 0],
    [dom.cutPosY, 1],
    [dom.cutPosZ, 2],
  ];
  for (const [el, idx] of posInputs) {
    el.addEventListener('change', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.position[idx] = parseFloat(el.value) || 0;
      pushHistory('Updated plane position');
      rebuildPlaneHelpers();
      runCutPipelineNow();
    });
  }

  const rotInputs = [
    [dom.cutRotX, 0],
    [dom.cutRotY, 1],
    [dom.cutRotZ, 2],
  ];
  for (const [el, idx] of rotInputs) {
    el.addEventListener('change', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.rotation[idx] = parseFloat(el.value) || 0;
      pushHistory('Updated plane tilt');
      rebuildPlaneHelpers();
      runCutPipelineNow();
    });
  }

  // Export orientation
  dom.exportOrientationSelect.addEventListener('change', () => {
    state.exportOrientation = dom.exportOrientationSelect.value;
  });

  // Viewport HUD
  dom.explodeSlider.addEventListener('input', () => {
    state.explodeDistance = parseFloat(dom.explodeSlider.value) || 0;
    dom.explodeVal.textContent = `${state.explodeDistance} mm`;
    renderParts3D();
  });
  dom.btnFitView.addEventListener('click', fitCameraToModel);
  dom.btnToggleColors.addEventListener('click', () => {
    state.showPartColors = !state.showPartColors;
    dom.btnToggleColors.classList.toggle('active', state.showPartColors);
    renderParts3D();
  });
  dom.btnToggleWireframe.addEventListener('click', () => {
    state.showWireframe = !state.showWireframe;
    dom.btnToggleWireframe.classList.toggle('active', state.showWireframe);
    renderParts3D();
  });
  dom.btnTogglePlanes.addEventListener('click', () => {
    state.showPlanes = !state.showPlanes;
    dom.btnTogglePlanes.classList.toggle('active', state.showPlanes);
    rebuildPlaneHelpers();
  });
  dom.btnTogglePlate.addEventListener('click', () => {
    state.showPegsPlate = !state.showPegsPlate;
    dom.btnTogglePlate.classList.toggle('active', state.showPegsPlate);
    renderParts3D();
  });

  // Blade Thickness
  const updateBlade = (val, commit = false) => {
    const cut = getActiveCut();
    if (!cut) return;
    const clamped = Math.max(0, Math.min(cut.maxBladeMm, val));
    cut.bladeThickness = Math.round(clamped * 100) / 100;
    dom.bladeInput.value = cut.bladeThickness.toFixed(2);
    dom.bladeSlider.value = cut.bladeThickness;
    dom.bladeValPill.textContent = `${cut.bladeThickness.toFixed(2)} mm`;
    if (commit) pushHistory('Changed blade thickness');
    scheduleRecompute(90);
    renderCutsListUI();
  };
  dom.bladeSlider.addEventListener('input', () => updateBlade(parseFloat(dom.bladeSlider.value) || 0));
  dom.bladeSlider.addEventListener('change', () => pushHistory('Changed blade thickness'));
  dom.bladeInput.addEventListener('change', () =>
    updateBlade(parseFloat(dom.bladeInput.value) || 0, true)
  );
  dom.bladeMaxInput.addEventListener('change', () => {
    const cut = getActiveCut();
    if (!cut) return;
    const newMax = Math.max(1, Math.min(200, parseFloat(dom.bladeMaxInput.value) || 10));
    cut.maxBladeMm = newMax;
    dom.bladeSlider.max = newMax;
    if (cut.bladeThickness > newMax) {
      cut.bladeThickness = newMax;
      runCutPipelineNow();
    }
    syncAllUI();
  });

  dom.kerfModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.kerfMode = btn.dataset.kerfMode;
      pushHistory(`Kerf mode: ${cut.kerfMode}`);
      syncAllUI();
      runCutPipelineNow();
    });
  });

  // Connector Type
  dom.connCards.forEach((card) => {
    card.addEventListener('click', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.connectorType = card.dataset.connType;
      pushHistory(`Connector: ${cut.connectorType}`);
      syncAllUI();
      runCutPipelineNow();
      const diag = state.pipelineResult?.cutDiagnostics?.get(cut.id);
      const errWarn = diag?.warnings?.find((w) => w.severity === 'error');
      if (errWarn) {
        showToast(errWarn.message, 'warn');
      }
    });
  });
  dom.btnConnNone.addEventListener('click', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.connectorType = 'none';
    pushHistory('Plain flat cut');
    syncAllUI();
    runCutPipelineNow();
  });

  // Dovetail parameters
  dom.dtStyleBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.dovetailStyle = b.dataset.dtStyle;
      pushHistory(`Dovetail style: ${cut.dovetailStyle}`);
      syncAllUI();
      runCutPipelineNow();
    });
  });

  bindNumberSliderPair(dom.dtWidth, dom.dtWidthSlider, (v, commit) => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.dovetailWidth = Math.max(3, v);
    if (commit) pushHistory('Dovetail width');
    scheduleRecompute(90);
  });

  dom.dtAngleSlider.addEventListener('input', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.dovetailAngle = parseFloat(dom.dtAngleSlider.value);
    dom.dtAngleVal.textContent = `${cut.dovetailAngle}°`;
    scheduleRecompute(90);
  });
  dom.dtAngleSlider.addEventListener('change', () => pushHistory('Dovetail flare angle'));

  dom.dtBlindLen.addEventListener('change', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.dovetailBlindLength = Math.max(4, parseFloat(dom.dtBlindLen.value) || 20);
    pushHistory('Stopped dovetail length');
    runCutPipelineNow();
  });

  dom.dtSlideAngleSlider.addEventListener('input', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.slideAngleDeg = parseFloat(dom.dtSlideAngleSlider.value);
    dom.dtSlideAngleVal.textContent = `${cut.slideAngleDeg}°`;
    scheduleRecompute(90);
  });
  dom.dtSlideAngleSlider.addEventListener('change', () => pushHistory('Dovetail slide direction'));

  // Peg parameters
  dom.pegShapeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.pegShape = b.dataset.pegShape;
      pushHistory(`Peg shape: ${cut.pegShape}`);
      syncAllUI();
      runCutPipelineNow();
    });
  });

  bindNumberSliderPair(dom.pegDiameter, dom.pegDiameterSlider, (v, commit) => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.pegDiameter = Math.max(2, v);
    if (commit) pushHistory('Peg diameter');
    scheduleRecompute(90);
  });

  // Tenon parameters
  dom.tenonModeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.tenonSeparate = b.dataset.tenonMode === 'separate';
      pushHistory(`Tenon mode: ${b.dataset.tenonMode}`);
      syncAllUI();
      runCutPipelineNow();
    });
  });
  dom.tenonWidth.addEventListener('change', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.tenonWidth = Math.max(3, parseFloat(dom.tenonWidth.value) || 16);
    pushHistory('Tenon width');
    runCutPipelineNow();
  });
  dom.tenonThickness.addEventListener('change', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.tenonThickness = Math.max(2, parseFloat(dom.tenonThickness.value) || 6);
    pushHistory('Tenon thickness');
    runCutPipelineNow();
  });

  // Shared depth & flip
  bindNumberSliderPair(dom.connDepth, dom.connDepthSlider, (v, commit) => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.depth = Math.max(2, v);
    if (commit) pushHistory('Joint depth');
    scheduleRecompute(90);
  });

  dom.btnFlipSide.addEventListener('click', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.flipSide = !cut.flipSide;
    pushHistory('Flipped male/female sides');
    runCutPipelineNow();
  });

  // Placement
  dom.placeModeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut.placementMode = b.dataset.placeMode;
      if (cut.placementMode === 'manual' && (!cut.manualPoints || cut.manualPoints.length === 0)) {
        cut.manualPoints = computeAutoConnectorPoints(activeCrossSectionPolys, cut);
      }
      pushHistory(`Placement: ${cut.placementMode}`);
      syncAllUI();
      runCutPipelineNow();
    });
  });

  for (const [el, prop, min, max] of [
    [dom.placeCount, 'count', 1, 12],
    [dom.placeMargin, 'edgeMargin', 1, 80],
    [dom.placeShift, 'shiftOffset', -100, 100],
  ]) {
    el.addEventListener('change', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut[prop] = Math.max(min, Math.min(max, parseFloat(el.value) || 0));
      pushHistory(`Placement ${prop}`);
      runCutPipelineNow();
    });
  }

  dom.btnSeedManual.addEventListener('click', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.manualPoints = computeAutoConnectorPoints(activeCrossSectionPolys, cut);
    pushHistory('Seeded manual markers');
    runCutPipelineNow();
  });
  dom.btnClearManual.addEventListener('click', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.manualPoints = [];
    pushHistory('Cleared manual markers');
    runCutPipelineNow();
  });

  // Tolerance
  dom.toleranceToggle.addEventListener('change', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.toleranceEnabled = dom.toleranceToggle.checked;
    pushHistory('Toggled tolerance');
    syncAllUI();
    runCutPipelineNow();
  });

  const updateClearance = (val, commit = false) => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.clearance = Math.max(0, Math.min(2, Math.round(val * 100) / 100));
    if (!cut.advancedFit) {
      cut.wallClearance = cut.clearance;
      cut.depthClearance = cut.clearance;
    }
    dom.clearanceInput.value = cut.clearance.toFixed(2);
    dom.clearanceSlider.value = Math.min(0.6, cut.clearance);
    dom.tolPresetBtns.forEach((b) =>
      b.classList.toggle('active', Math.abs(parseFloat(b.dataset.tol) - cut.clearance) < 0.01)
    );
    if (commit) pushHistory('Changed clearance');
    scheduleRecompute(90);
  };
  dom.clearanceSlider.addEventListener('input', () =>
    updateClearance(parseFloat(dom.clearanceSlider.value) || 0)
  );
  dom.clearanceSlider.addEventListener('change', () => pushHistory('Changed clearance'));
  dom.clearanceInput.addEventListener('change', () =>
    updateClearance(parseFloat(dom.clearanceInput.value) || 0, true)
  );
  dom.tolPresetBtns.forEach((b) => {
    b.addEventListener('click', () => updateClearance(parseFloat(b.dataset.tol), true));
  });

  dom.advancedFitToggle.addEventListener('change', () => {
    const cut = getActiveCut();
    if (!cut) return;
    cut.advancedFit = dom.advancedFitToggle.checked;
    pushHistory('Advanced fit override');
    syncAllUI();
    runCutPipelineNow();
  });

  for (const [el, prop] of [
    [dom.tolWall, 'wallClearance'],
    [dom.tolDepth, 'depthClearance'],
    [dom.tolChamfer, 'leadChamfer'],
  ]) {
    el.addEventListener('change', () => {
      const cut = getActiveCut();
      if (!cut) return;
      cut[prop] = Math.max(0, parseFloat(el.value) || 0);
      if (cut.advancedFit) {
        pushHistory(`Updated ${prop}`);
        runCutPipelineNow();
      }
    });
  }

  // Canvas Manual Click Placement
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', (e) => {
    pointerDownPos = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointerup', (e) => {
    if (e.button !== 0) return;
    const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    if (dist > 5) return;

    const cut = getActiveCut();
    if (!cut || cut.placementMode !== 'manual' || cut.connectorType === 'none') return;

    const rect = canvas.getBoundingClientRect();
    pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);

    // First check if user clicked an existing marker to remove it
    const markerHits = raycaster.intersectObjects(markersGroup.children, false);
    if (markerHits.length > 0) {
      const idx = markerHits[0].object.userData.markerIndex;
      if (Number.isInteger(idx) && cut.manualPoints[idx]) {
        cut.manualPoints.splice(idx, 1);
        pushHistory('Removed connector marker');
        runCutPipelineNow();
      }
      return;
    }

    // Otherwise raycast onto the active cut plane
    if (!activeCutHitPlaneMesh) return;
    const planeHits = raycaster.intersectObject(activeCutHitPlaneMesh, false);
    if (planeHits.length === 0) return;

    const worldPt = planeHits[0].point.clone();
    const frame = getCutPlaneFrame(cut);
    const localPt = worldPt.applyMatrix4(frame.worldToLocal);
    const u = round1(localPt.x);
    const v = round1(localPt.y);

    if (
      activeCrossSectionPolys.length > 0 &&
      !isPointInsidePolygons(u, v, activeCrossSectionPolys)
    ) {
      showToast('Click inside the blue solid cross-section outline to place a connector.', 'warn');
      return;
    }

    cut.manualPoints.push([u, v]);
    pushHistory('Added connector marker');
    runCutPipelineNow();
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'Escape') {
      dom.librariesModal.classList.add('hidden');
    } else if (e.key.toLowerCase() === 'f') {
      fitCameraToModel();
    } else if (e.key.toLowerCase() === 'w') {
      dom.btnToggleWireframe.click();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
    }
  });
}

function bindNumberSliderPair(numEl, sliderEl, onChange) {
  sliderEl.addEventListener('input', () => {
    const v = parseFloat(sliderEl.value) || 0;
    numEl.value = v;
    onChange(v, false);
  });
  sliderEl.addEventListener('change', () => onChange(parseFloat(sliderEl.value) || 0, true));
  numEl.addEventListener('change', () => {
    const v = parseFloat(numEl.value) || 0;
    sliderEl.value = Math.min(parseFloat(sliderEl.max), Math.max(parseFloat(sliderEl.min), v));
    onChange(v, true);
  });
}

async function handleUploadedSTLFile(file) {
  if (!file.name.toLowerCase().endsWith('.stl')) {
    showToast('Please select a valid .stl file.', 'warn');
    return;
  }
  try {
    const buffer = await file.arrayBuffer();
    const loader = new STLLoader();
    const rawGeo = loader.parse(buffer);
    const cleanGeo = prepareSTLGeometry(rawGeo);
    setLoadedModel(cleanGeo, file.name);
    showToast(`Loaded ${file.name}`, 'success');
  } catch (err) {
    console.error(err);
    showToast(`Could not parse STL: ${err.message}`, 'error');
  }
}

function clearGroup(group) {
  if (!group) return;
  while (group.children.length > 0) {
    const obj = group.children[0];
    group.remove(obj);
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  }
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  dom.toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 250);
  }, 3200);
}

init();
