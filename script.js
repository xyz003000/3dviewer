import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';


/* 示例模型配置来自 index.html 的 window.SAMPLE_MODELS（在那里修改即可）；
 * 若配置缺失则退回内置示例，保证页面仍可用。 */
const SAMPLE_MODELS = Array.isArray(window.SAMPLE_MODELS) && window.SAMPLE_MODELS.length
  ? window.SAMPLE_MODELS
  : [{ name: '环面纽结（内置）', builtin: true }];

/* ================= 基础工具 ================= */
const $ = (id) => document.getElementById(id);
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ISODIR = new THREE.Vector3(1, .82, 1).normalize();
const AXVEC = { x: new THREE.Vector3(1,0,0), y: new THREE.Vector3(0,1,0), z: new THREE.Vector3(0,0,1) };
const VIEW_DIRS = { front:[0,0,1], back:[0,0,-1], left:[-1,0,0], right:[1,0,0], top:[0,1,0], bottom:[0,-1,0], iso:[1,.82,1] };

function toast(msg, type='info'){
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, 3200);
}
const fmtCount = n => n >= 1e6 ? (n/1e6).toFixed(2)+'M' : n >= 1e4 ? (n/1e3).toFixed(1)+'k' : String(n);
const fmtLen = v => v === 0 ? '0' : Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 100 ? v.toFixed(1) : Math.abs(v) >= 1 ? v.toFixed(2) : Math.abs(v) >= .01 ? v.toFixed(3) : v.toExponential(1);
const easeInOut = k => k < .5 ? 4*k*k*k : 1 - Math.pow(-2*k + 2, 3) / 2;

const BG_DIM   = new THREE.Color(0x05070b);
const BG_DARK  = new THREE.Color(0x0f1319);
const BG_LIGHT = new THREE.Color(0xf0f3f8);

/* ================= 渲染器 / 场景 ================= */
const vp = $('viewport');
let W = vp.clientWidth || 1, H = vp.clientHeight || 1;
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
} catch (e) {
  document.body.innerHTML = '<div style="display:grid;place-items:center;height:100vh;color:#e6ebf4">无法创建 WebGL 上下文，请检查浏览器显卡加速设置</div>';
  throw e;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(W, H);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.autoClear = false;
vp.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color().copy(BG_DARK);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), .04).texture;
pmrem.dispose();

scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x1c1a17, .55));
const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(4, 7, 5); scene.add(key);
const rim = new THREE.DirectionalLight(0x9db8ff, .8); rim.position.set(-6, 3, -5); scene.add(rim);

/* ================= 相机 ================= */
const persp = new THREE.PerspectiveCamera(45, W/H, .1, 2000);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, .001, 5000);
let camera = ortho;
let orthoHalf = 1.6;
let camMode = 'ortho';

function updateOrtho(){
  const a = W / H;
  ortho.left = -orthoHalf * a; ortho.right = orthoHalf * a;
  ortho.top = orthoHalf; ortho.bottom = -orthoHalf;
  ortho.updateProjectionMatrix();
}
ortho.position.set(3, 2.6, 3); ortho.zoom = 1;
persp.position.copy(ortho.position);
updateOrtho();

/* ================= 状态 ================= */
let model = null, modelRadius = 1, currentName = '—';
const modelCenter = new THREE.Vector3();
const modelBox = new THREE.Box3();
const modelPos0 = new THREE.Vector3(), modelQuat0 = new THREE.Quaternion();
let mixer = null, animPlaying = true;
let animClips = [], animActions = [];
let animSel = 'all';        /* 'all' = 全部动画同时播放（原有行为）；数字 = 只播该下标的动画 */
let animScrubbing = false;  /* 正在拖动进度条时，主循环不回写滑杆位置 */
let shadeMode = 'shaded';
let gridOn = true, axesOn = true, outlineOn = false;
/* 剖面（剖切）状态：默认关闭 */
let clipOn = false, clipAxis = 'x', clipFlip = false, clipPos = 50;
let clipCoord = 0;   /* 剖切面在 clipAxis 上的世界坐标，示意平面与裁剪平面共用 */
const clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
const clipPlanes = [clipPlane]; /* 材质引用的固定数组，拖动滑块时自动生效 */
let bboxOn = false;  /* 包围盒默认关闭 */
let bboxTargets = []; /* 当前模型中参与包围盒计算的对象（不含线框/轮廓覆盖层） */

let rotAxis = null, rotSpeed = 30;   // deg/s
let modelBrightness = 1;             // 模型本身亮度（1 = 原始）

let controls;
let freeRotate = false;

function applyControlLimits(c){
  c.minDistance = modelRadius * .03;
  c.maxDistance = modelRadius * 60;
}

function wireControls(c){
  applyControlLimits(c);
  c.addEventListener('start', () => cancelCamAnim());
  return c;
}

function createOrbitControls(cam, target){
  const c = new OrbitControls(cam, renderer.domElement);
  c.enableDamping = true;
  c.dampingFactor = .08;
  c.zoomToCursor = true;
  c.screenSpacePanning = true;
  if (target) c.target.copy(target);
  return wireControls(c);
}

function createTrackballControls(cam, target){
  const c = new TrackballControls(cam, renderer.domElement);
  c.staticMoving = false;
  c.dynamicDampingFactor = .08;
  c.rotateSpeed = 1.6;
  c.zoomSpeed = 1.2;
  c.panSpeed = .6;
  c.keys = ['', '', ''];
  if (target) c.target.copy(target);
  c.handleResize();
  return wireControls(c);
}

function setFreeRotate(on){
  on = !!on;
  if (on === freeRotate && controls) return;
  const target = controls ? controls.target.clone() : new THREE.Vector3();
  if (controls) controls.dispose();
  freeRotate = on;
  if (on){
    controls = createTrackballControls(camera, target);
  } else {
    camera.up.set(0, 1, 0);
    camera.lookAt(target);
    controls = createOrbitControls(camera, target);
  }
  controls.update();
  const chk = $('chk-free-rot');
  if (chk) chk.checked = on;
}

setFreeRotate(false);

/* ================= 共享材质 / 着色模式 ================= */
const wireMat = new THREE.MeshBasicMaterial({ wireframe: true, color: 0x9db8e8 });
wireMat.userData.isShared = true;
const normalMat = new THREE.MeshNormalMaterial();
normalMat.userData.isShared = true;
const outlineMat = new THREE.LineBasicMaterial({ color: 0x000000 });
outlineMat.userData.isShared = true;


function setPolyOffset(mats, on){
  const arr = Array.isArray(mats) ? mats : [mats];
  arr.forEach(m => {
    if (!m) return;
    m.polygonOffset = on; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1;
    m.needsUpdate = true;
  });
}
function applyShading(mode){
  shadeMode = mode;
  if (!model) return;
  model.traverse(o => {
    if (!o.isMesh || o.userData.isOverlay) return;
    const base = o.userData.origMaterial;
    const ov = o.userData.overlay;
    if (mode === 'wire'){ o.material = wireMat; if (ov) ov.visible = false; setPolyOffset(base, false); }
    else if (mode === 'normal'){ o.material = normalMat; if (ov) ov.visible = false; setPolyOffset(base, false); }
    else if (mode === 'hybrid'){ o.material = base; if (ov) ov.visible = true; setPolyOffset(base, true); }
    else { o.material = base; if (ov) ov.visible = false; setPolyOffset(base, false); }
  });
}
function setOutline(on){
  outlineOn = on;
  if (model) model.traverse(o => { if (o.userData && o.userData.outline) o.userData.outline.visible = on; });
  $('btn-outline').classList.toggle('active', on);
}
function setAxesOn(v){
  axesOn = v; axesGroup.visible = v;
  $('btn-axes').classList.toggle('active', v);
}
function setGridOn(v){
  gridOn = v;
  if (grid) grid.visible = v;
  $('btn-grid').classList.toggle('active', v);
}

/* ================= 网格与坐标轴 ================= */
const helpers = new THREE.Group(); scene.add(helpers);
const axesGroup = new THREE.Group(); helpers.add(axesGroup);
let grid = null;

function buildGrid(R, center, minY){
  if (grid){ helpers.remove(grid); grid.geometry.dispose(); grid.material.dispose(); grid = null; }
  grid = new THREE.GridHelper(R * 4, 40, 0x3d495e, 0x252d3c);
  grid.material.transparent = true; grid.material.opacity = .33;
  grid.position.set(center.x, minY, center.z);
  grid.visible = gridOn;
  helpers.add(grid);
}
/* 新增：坐标轴字母标签（Canvas 贴图 Sprite，始终面向相机，颜色与轴一致） */
function makeAxisLabel(t, colorCss, R){
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.font = '700 44px "Segoe UI", system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = colorCss;
  g.fillText(t, 32, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  s.scale.setScalar(R * .14);
  s.renderOrder = 2;
  return s;
}

function buildAxes(R, origin){
  axesGroup.traverse(o => {
    if (o.isSprite){
      /* Sprite 在 three.js 中共用模块级 geometry，不能 dispose，
       * 只清理自己的贴图与材质，避免影响右下角罗盘的字母 */
      if (o.material && o.material.map) o.material.map.dispose();
      if (o.material) o.material.dispose();
      return;
    }
    if (o.geometry) o.geometry.dispose();
    if (o.material) o.material.dispose();
  });
  axesGroup.clear();
  axesGroup.add(new THREE.Mesh(
    new THREE.SphereGeometry(R * .02, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0x8b98ab })
  ));
  const cols = { x: 0xff5c5c, y: 0x4fd07a, z: 0x4f8cff };
  const labelCols = { x: '#ff5c5c', y: '#4fd07a', z: '#4f8cff' };
  for (const name of ['x', 'y', 'z']){
    const grp = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: cols[name] });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(R*.008, R*.008, R*.8, 8), mat);
    shaft.position.y = R * .4;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(R*.03, R*.1, 12), mat);
    cone.position.y = R * .95;
    grp.add(shaft, cone);
    /* 新增：箭头前方的字母，位于箭尖（R*1.0）再往外一点 */
    const label = makeAxisLabel(name.toUpperCase(), labelCols[name], R);
    label.position.y = R * 1.16;
    grp.add(label);
    if (name === 'x') grp.rotation.z = -Math.PI / 2;
    if (name === 'z') grp.rotation.x = Math.PI / 2;
    axesGroup.add(grp);
  }
  axesGroup.position.copy(origin);
  axesGroup.visible = axesOn;
}


/* ================= 包围盒 / 剖切面示意 ================= */
/* 两者都挂在 helpers 下、不在 model 子树里，因此不会被算进模型包围盒；
 * 材质也不设 clippingPlanes，剖切时仍显示模型的完整范围。
 * 深度测试保持开启：位于模型后面的部分会被模型挡住。 */
const bboxHelper = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
  new THREE.LineBasicMaterial({ color: 0x7aa8ff, transparent: true, opacity: .85 })
);
bboxHelper.visible = false;
bboxHelper.renderOrder = 19;
bboxHelper.raycast = () => {};
helpers.add(bboxHelper);

const clipHelper = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({
    color: 0xdbe7ff, transparent: true, opacity: .14,
    side: THREE.DoubleSide, depthWrite: false
  })
);
clipHelper.visible = false;
clipHelper.renderOrder = 20;
clipHelper.raycast = () => {};
{ /* 示意平面的边框：单位方框，随平面一起缩放/旋转 */
  const pts = [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]]
    .map(([x, y]) => new THREE.Vector3(x, y, 0));
  const border = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color: 0xa9c6ff, transparent: true, opacity: .6 })
  );
  border.renderOrder = 21;
  border.raycast = () => {};
  clipHelper.add(border);
}
helpers.add(clipHelper);

const _curBox = new THREE.Box3(), _tmpBox = new THREE.Box3();
const _boxSize = new THREE.Vector3(), _boxCenter = new THREE.Vector3();
/* 按模型当前姿态的轴对齐包围盒更新两个示意对象（模型旋转/动画时跟随）。
 * 只用各几何体缓存的 boundingBox 做矩阵变换，不逐顶点扫描，大模型也便宜。 */
function updateHelpers(){
  const showBox = bboxOn && !!model;
  const showClip = clipOn && !!model;
  bboxHelper.visible = showBox;
  clipHelper.visible = showClip;
  if (!showBox && !showClip) return;
  model.updateMatrixWorld();
  _curBox.makeEmpty();
  for (const o of bboxTargets){
    const geo = o.geometry;
    if (!geo) continue;
    if (!geo.boundingBox) geo.computeBoundingBox();
    if (geo.boundingBox.isEmpty()) continue;
    _tmpBox.copy(geo.boundingBox).applyMatrix4(o.matrixWorld);
    _curBox.union(_tmpBox);
  }
  if (_curBox.isEmpty()){ bboxHelper.visible = false; clipHelper.visible = false; return; }
  _curBox.getSize(_boxSize);
  _curBox.getCenter(_boxCenter);
  const eps = Math.max(modelRadius * 1e-4, 1e-9);
  if (showBox){
    bboxHelper.position.copy(_boxCenter);
    bboxHelper.scale.set(
      Math.max(_boxSize.x, eps), Math.max(_boxSize.y, eps), Math.max(_boxSize.z, eps));
  }
  if (showClip){
    /* 矩形范围 = 当前包围盒在另外两轴上的尺寸，位置与裁剪平面重合 */
    clipHelper.position.copy(_boxCenter);
    clipHelper.position[clipAxis] = clipCoord;
    clipHelper.rotation.set(0, 0, 0);
    if (clipAxis === 'x'){ clipHelper.rotation.y = Math.PI / 2; clipHelper.scale.set(_boxSize.z, _boxSize.y, 1); }
    else if (clipAxis === 'y'){ clipHelper.rotation.x = -Math.PI / 2; clipHelper.scale.set(_boxSize.x, _boxSize.z, 1); }
    else clipHelper.scale.set(_boxSize.x, _boxSize.y, 1);
    /* 某一维为 0（平面模型）时给最小边长，避免示意面缩成一条线看不见 */
    const minSide = Math.max(modelRadius * .005, eps);
    clipHelper.scale.x = Math.max(clipHelper.scale.x, minSide);
    clipHelper.scale.y = Math.max(clipHelper.scale.y, minSide);
  }
}
function setBBoxOn(v){
  bboxOn = !!v;
  $('btn-bbox').classList.toggle('active', bboxOn);
  updateHelpers();
}

/* ================= 模型载入 / 替换 ================= */
function clearModel(){
  if (mixer){ mixer.stopAllAction(); mixer = null; }
  animClips = []; animActions = []; animSel = 'all';
  $('row-anim').classList.add('hide');
  $('anim-ctrl').classList.add('hide');
  if (!model) return;
  scene.remove(model);
  /* 覆盖层与本体共用同一 geometry，先去重再释放；
   * 线框/法线模式下 origMaterial 不在 o.material 上，也要一并释放，否则贴图泄漏 */
  const geos = new Set(), mats = new Set();
  model.traverse(o => {
    if (o.geometry) geos.add(o.geometry);
    for (const m of [o.material, o.userData && o.userData.origMaterial]){
      if (Array.isArray(m)) m.forEach(x => mats.add(x));
      else if (m) mats.add(m);
    }
  });
  geos.forEach(g => g.dispose());
  for (const m of mats){
    if (!m || (m.userData && m.userData.isShared)) continue;
    for (const v of Object.values(m)) if (v && v.isTexture) v.dispose();
    m.dispose();
  }
  model = null;
  bboxTargets = [];
  updateHelpers();
}

function setModel(object, name){
  cancelCamAnim();
  clearModel();
  rotAxis = null; syncRotUI();
  let verts = 0, tris = 0;
  object.traverse(o => {
    if (o.userData && o.userData.isOverlay) return;
    if (o.isMesh){
      const geo = o.geometry;
      if (geo && !geo.attributes.normal) geo.computeVertexNormals();
      if (geo){
        verts += geo.attributes.position.count;
        tris += Math.round((geo.index ? geo.index.count : geo.attributes.position.count) / 3);
      }
      o.userData.origMaterial = o.material;
      o.userData.overlay = null;
      o.userData.outline = null;
      /* 为「模型亮度」记录原始 color / emissive（支持 emissive 的材质才记录） */
      const mats0 = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats0){
        if (m && m.emissive !== undefined && !m.userData._baseEmissive){
          m.userData._baseEmissive = m.emissive.clone();
          m.userData._baseColor   = m.color.clone();
        }
      }
      if (!o.isSkinnedMesh && geo){
        const ov = new THREE.Mesh(geo, wireMat);
        ov.userData.isOverlay = true;
        ov.visible = false;
        ov.raycast = () => {};
        o.add(ov);
        o.userData.overlay = ov;
      }
      if (o.isSkinnedMesh) o.frustumCulled = false;
    } else if (o.isPoints && o.geometry && o.geometry.attributes.position){
      verts += o.geometry.attributes.position.count;
    }
  });
  model = object;
  scene.add(object);
  modelPos0.copy(object.position);
  modelQuat0.copy(object.quaternion);
  modelBox.setFromObject(object);
  const size = modelBox.getSize(new THREE.Vector3());
  modelRadius = Math.max(size.length() / 2, 1e-6);
  modelBox.getCenter(modelCenter);

  /* 轮廓线：EdgesGeometry 特征边线框（相邻面夹角小于阈值的光滑边不显示） */
  const EDGE_THRESHOLD = 30;   // 单位：度。1 ≈ 几乎所有边都显示；45 ≈ 只保留明显折角
  model.traverse(o => {
    if (o.userData && o.userData.isOverlay) return;
    if (o.isMesh && !o.isSkinnedMesh && o.geometry){
      const g2 = new THREE.EdgesGeometry(o.geometry, EDGE_THRESHOLD);
      if (!g2.attributes.position || g2.attributes.position.count === 0){ g2.dispose(); return; }
      const line = new THREE.LineSegments(g2, outlineMat);
      line.userData.isOverlay = true;
      line.visible = outlineOn;
      line.raycast = () => {};
      o.add(line);
      o.userData.outline = line;
    }
  });

  /* 包围盒计算对象：模型本体（排除线框覆盖层与轮廓线，它们与本体同范围） */
  bboxTargets = [];
  model.traverse(o => {
    if (o.geometry && !(o.userData && o.userData.isOverlay)) bboxTargets.push(o);
  });

  buildGrid(modelRadius, modelCenter, modelBox.min.y);
  buildAxes(modelRadius, new THREE.Vector3(modelCenter.x, modelBox.min.y, modelCenter.z));
  applyControlLimits(controls);
  setupAnimations(object);
  applyShading(shadeMode);
  applyDoubleSide(object);   /* 按当前按钮状态投影到新模型（作用于 base 材质 origMaterial） */
  applyModelBrightness(modelBrightness);   /* 模型切换后沿用当前亮度滑块值 */
  syncClipPlane();   /* 含示意平面/包围盒的更新 */
  applyClipping();

  currentName = name;
  $('chip-file').textContent = name;
  $('chip-stats').innerHTML =
    `<b>${fmtCount(verts)}</b> 顶点 · <b>${fmtCount(tris)}</b> 面片 · <b>${fmtLen(size.x)}×${fmtLen(size.y)}×${fmtLen(size.z)}</b>`;
  fitView(false);
}
/* ================= 动画选择 / 进度 ================= */
function setupAnimations(object){
  animClips = object.animations || [];
  animActions = [];
  /* 多个动画默认全部播放（保持原有行为），可在下拉框改选单个；
   * 只有一个动画时直接选中它，下拉框只显示它的名字与时长 */
  animSel = animClips.length > 1 ? 'all' : 0;
  if (animClips.length){
    mixer = new THREE.AnimationMixer(object);
    animActions = animClips.map(c => { const a = mixer.clipAction(c); a.play(); return a; });
  }
  animPlaying = $('chk-anim').checked;
  const sel = $('sel-anim');
  sel.innerHTML = '';
  if (animClips.length > 1){
    const o = document.createElement('option');
    o.value = 'all';
    o.textContent = `全部动画（${animClips.length}个）`;
    sel.appendChild(o);
  }
  const names = animClips.map((c, i) => (c.name || '').trim() || `动画${i + 1}`);
  animClips.forEach((c, i) => {
    const o = document.createElement('option');
    o.value = String(i);
    const dup = names.filter(n => n === names[i]).length > 1;
    o.textContent = `${names[i]}${dup ? `（${i + 1}）` : ''} · ${c.duration.toFixed(1)}s`;
    sel.appendChild(o);
  });
  sel.value = String(animSel);
  $('row-anim').classList.toggle('hide', animClips.length === 0);
  $('anim-ctrl').classList.toggle('hide', animClips.length === 0);
  applyAnimSelection();
  updateAnimProgress();
}
function applyAnimSelection(){
  /* enabled=false 的动画时间不推进：切走的动画冻结，切回时从原位置继续 */
  animActions.forEach((a, i) => { a.enabled = animSel === 'all' || i === animSel; });
  if (mixer && !animPlaying) mixer.update(0);   /* 暂停时切换也要立刻换姿态 */
}
/* 进度条的参照动画：单选时是该动画；全部播放时取时长最长的一个 */
function animRef(){
  if (!animActions.length) return null;
  if (animSel !== 'all') return animActions[animSel];
  return animActions.reduce((best, a) =>
    a.getClip().duration > best.getClip().duration ? a : best, animActions[0]);
}
function updateAnimProgress(){
  const ref = animRef();
  if (!ref) return;
  const dur = ref.getClip().duration || 0;
  const t = dur > 0 ? Math.min(ref.time, dur) : 0;
  if (!animScrubbing) $('rng-anim').value = dur > 0 ? Math.round(t / dur * 1000) : 0;
  const txt = `${t.toFixed(1)}/${dur.toFixed(1)}s`;
  if ($('anim-time').textContent !== txt) $('anim-time').textContent = txt;
}
/* 按比例定位：全部动画（含未选中的）同步到同一进度比例，切换时不跳变 */
function seekAnim(frac){
  if (!mixer || !animActions.length) return;
  frac = Math.min(1, Math.max(0, frac));
  for (const a of animActions) a.time = frac * (a.getClip().duration || 0);
  mixer.update(0);   /* 暂停状态下拖动也要更新姿态；播放中则从新位置继续 */
  updateAnimProgress();
}

/* ================= 模型本身亮度（不影响背景亮度） ================= */
function applyModelBrightness(mult){
  if (!model) return;
  const extra = Math.max(0, mult - 1) * .55;
  model.traverse(o => {
    if (!o.isMesh || (o.userData && o.userData.isOverlay)) return;
    const mats = Array.isArray(o.userData.origMaterial)
      ? o.userData.origMaterial
      : (o.userData.origMaterial ? [o.userData.origMaterial] : []);
    for (const m of mats){
      if (!m || m.emissive === undefined || !m.userData._baseEmissive) continue;
      if (mult <= 1){
        m.color.copy(m.userData._baseColor).multiplyScalar(mult);
        m.emissive.copy(m.userData._baseEmissive).multiplyScalar(mult);
      } else {
        m.color.copy(m.userData._baseColor);
        m.emissive.copy(m.userData._baseEmissive).addScalar(extra);
      }
    }
  });
}

/* ===== 双面渲染：接入 setModel 链路 ===== */

/* 针对 GLB 内可能混入的 0 厚度平面：
 * - 开关开启：正反两面均渲染（DoubleSide），薄片从背面也可见；
 * - 开关关闭：回到该材质在 GLB 里的原始 side。
 * 只作用在 base 材质(origMaterial)上，不受线框/法线模式的共享材质干扰；
 * 每次加载都是全新材质实例，__origSide 首次记录即 GLB 真实原始值，无需清理。 */
function applyDoubleSide(root){
  if (!root) return;
  const on = $('chk-double-side').checked;   // 状态源就是按钮本身，无中间变量

  root.traverse(o => {
    if (!o.isMesh || (o.userData && o.userData.isOverlay)) return;

    const base = o.userData.origMaterial;
    const mats = Array.isArray(base) ? base : (base ? [base] : []);
    for (const m of mats){
      if (!m || (m.userData && m.userData.isShared)) continue;

      // 全新材质首次进入时记录 GLB 的真实原始 side（之后不再被覆盖）
      if (m.userData.__origSide === undefined){
        m.userData.__origSide = (m.side != null) ? m.side : THREE.FrontSide;
      }

      const next = on ? THREE.DoubleSide : m.userData.__origSide;
      if (m.side !== next){
        m.side = next;
        m.needsUpdate = true;
      }
    }
  });
}

/* ================= 剖面（剖切） ================= */
/* 根据轴/反向/滑块百分比，把裁剪平面摆到模型包围盒的对应位置（世界坐标） */
function syncClipPlane(){
  if (!model){ updateHelpers(); return; }
  const min = modelBox.min[clipAxis];
  const size = (modelBox.max[clipAxis] - min) || 1;
  const pos = min + (clipPos / 100) * size;
  clipCoord = pos;
  clipPlane.normal.set(
    clipAxis === 'x' ? 1 : 0,
    clipAxis === 'y' ? 1 : 0,
    clipAxis === 'z' ? 1 : 0
  );
  if (clipFlip) clipPlane.normal.negate();
  clipPlane.constant = clipFlip ? pos : -pos;
  updateHelpers();   /* 示意平面跟到同一位置 */
}
/* 把裁剪平面应用到 / 从所有相关材质上移除 */
function applyClipping(){
  renderer.localClippingEnabled = clipOn; /* 关闭时完全恢复原有渲染路径 */
  if (!model) return;
  const planes = clipOn ? clipPlanes : null;
  const setOn = m => {
    if (!m || m.clippingPlanes === planes) return;
    m.clippingPlanes = planes;
    m.clipShadows = clipOn;
    m.needsUpdate = true; /* 裁剪面数量 0↔1 变化需要重编译着色器 */
  };
  model.traverse(o => {
    const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
    mats.forEach(setOn);
    /* 当前未显示的原始材质也要同步，否则在线框/法线模式下开关剖切、
       再切回实体时，实体材质没有裁剪面、剖切会失效 */
    const orig = o.userData && o.userData.origMaterial;
    if (orig && orig !== o.material) (Array.isArray(orig) ? orig : [orig]).forEach(setOn);
  });
  /* 线框覆盖层、轮廓线、法线/线框模式用的共享材质也要跟随剖切，
     否则实体被剖了、线框和轮廓线还是完整的一圈 */
  [wireMat, normalMat, outlineMat].forEach(setOn);
}


/* ================= 模型旋转（绕世界 X/Y/Z 轴） ================= */
const _rq = new THREE.Quaternion(), _raxis = new THREE.Vector3();
function stepModelRotation(dt){
  if (!rotAxis || !model) return;
  _raxis.set(rotAxis === 'x' ? 1 : 0, rotAxis === 'y' ? 1 : 0, rotAxis === 'z' ? 1 : 0);
  _rq.setFromAxisAngle(_raxis, THREE.MathUtils.degToRad(rotSpeed) * dt);
  const pivot = modelCenter;
  model.position.sub(pivot).applyQuaternion(_rq).add(pivot);
  model.quaternion.premultiply(_rq);
}
function setRotAxis(ax){
  rotAxis = (rotAxis === ax) ? null : ax;
  syncRotUI();
}
function stopRotation(){
  rotAxis = null; syncRotUI();
}
function syncRotUI(){
  document.querySelectorAll('.rotbtn[data-ax]').forEach(b =>
    b.classList.toggle('active', b.dataset.ax === rotAxis));
  $('btn-rot-stop').classList.toggle('active', rotAxis === null);
}
function resetModelTransform(){
  if (!model) return;
  rotAxis = null; syncRotUI();
  model.position.copy(modelPos0);
  model.quaternion.copy(modelQuat0);
}

/* ================= 相机动画 / 取景 ================= */
let camAnim = null;
function cancelCamAnim(){ camAnim = null; }
function animateCam(pos, tgt, opts = {}, dur = 450, done = null){
  camAnim = {
    p0: camera.position.clone(), t0: controls.target.clone(),
    p1: pos.clone(), t1: tgt.clone(),
    u0: camera.up.clone(), u1: (opts.up ? opts.up.clone() : camera.up.clone()).normalize(),
    syncUp: !!(opts.up || freeRotate),
    z0: ortho.zoom, z1: opts.zoom ?? ortho.zoom,
    h0: orthoHalf, h1: opts.half ?? orthoHalf,
    start: performance.now(), dur, done
  };
}
function stepAnim(now){
  if (!camAnim) return;
  let k = (now - camAnim.start) / camAnim.dur;
  if (k >= 1) k = 1;
  const e = easeInOut(k);
  camera.position.lerpVectors(camAnim.p0, camAnim.p1, e);
  controls.target.lerpVectors(camAnim.t0, camAnim.t1, e);
  if (camAnim.syncUp){
    camera.up.lerpVectors(camAnim.u0, camAnim.u1, e).normalize();
    camera.lookAt(controls.target);
  }
  if (camera === ortho){
    orthoHalf = camAnim.h0 + (camAnim.h1 - camAnim.h0) * e;
    ortho.zoom = camAnim.z0 + (camAnim.z1 - camAnim.z0) * e;
    updateOrtho();
  }
  if (k === 1){ const d = camAnim.done; camAnim = null; if (d) d(); }
}
function updateClipPlanes(){
  const R = modelRadius;
  persp.near = Math.max(R * .01, 1e-3); persp.far = R * 160; persp.updateProjectionMatrix();
  ortho.near = Math.max(R * .001, 1e-4); ortho.far = R * 160; ortho.updateProjectionMatrix();
}
function fitView(animate = true, dir){
  if (!model) return;
  const R = modelRadius, C = modelCenter;
  let d = dir ? dir.clone() : camera.position.clone().sub(controls.target);
  if (d.lengthSq() < 1e-10) d.copy(ISODIR);
  d.normalize();
  const pos = C.clone().addScaledVector(d, R * 3);
  const opts = { half: R * 1.15, zoom: 1 };
  if (freeRotate && dir) opts.up = new THREE.Vector3(0, 1, 0);
  if (animate) animateCam(pos, C, opts, 460, updateClipPlanes);
  else {
    camera.position.copy(pos); controls.target.copy(C);
    if (opts.up){ camera.up.copy(opts.up); camera.lookAt(C); }
    orthoHalf = opts.half; ortho.zoom = 1; updateOrtho();
    updateClipPlanes();
  }
}
function upForView(name){
  if (name === 'top') return new THREE.Vector3(0, 0, -1);
  if (name === 'bottom') return new THREE.Vector3(0, 0, 1);
  return new THREE.Vector3(0, 1, 0);
}
function snapView(name){
  if (!model) return;
  const v = new THREE.Vector3(...VIEW_DIRS[name]).normalize();
  const C = controls.target.clone();
  const dist = Math.max(camera.position.distanceTo(C), modelRadius * .5);
  const opts = freeRotate ? { up: upForView(name) } : {};
  animateCam(C.clone().addScaledVector(v, dist), C, opts);
}
function syncCamSeg(){
  document.querySelectorAll('#cam-seg button').forEach(b =>
    b.classList.toggle('active', b.dataset.cam === camMode));
}
function setCameraMode(mode){
  if (mode === camMode) return;
  const target = controls.target.clone();
  const dist = camera.position.distanceTo(target);
  if (mode === 'ortho'){
    const vh = 2 * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)) * dist;
    orthoHalf = Math.max(vh / 2, 1e-4); ortho.zoom = 1; updateOrtho();
    ortho.position.copy(persp.position);
    camera = ortho;
  } else {
    const vh = (ortho.top - ortho.bottom) / ortho.zoom;
    const d = vh / (2 * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)));
    const dir = persp.position.clone().sub(target).normalize();
    persp.position.copy(target).addScaledVector(dir, d);
    updateClipPlanes();
    camera = persp;
  }
  camMode = mode;
  controls.object = camera;
  if (controls.handleResize) controls.handleResize();
  controls.update();
  syncCamSeg();
}

/* ================= 方向罗盘（右下角） ================= */
const gizmoScene = new THREE.Scene();
const gizmoCam = new THREE.OrthographicCamera(-1.7, 1.7, 1.7, -1.7, .1, 10);
const gizmoPick = [];
let gizmoRect = { x: 0, y: 12, w: 92, h: 92 };
function makeLetter(t, color){
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.font = '700 42px "Segoe UI", system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = color; g.fillText(t, 32, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.setScalar(.5);
  return s;
}
{
  const mkMat = (c, o = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: o < 1, opacity: o, depthTest: false });
  const axes = [['x', 0xff5c5c, '#ff7a7a'], ['y', 0x4fd07a, '#5fe08a'], ['z', 0x4f8cff, '#7aa8ff']];
  for (const [name, col, lcol] of axes){
    const grp = new THREE.Group();
    if (name === 'x') grp.rotation.z = -Math.PI / 2;
    if (name === 'z') grp.rotation.x = Math.PI / 2;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(.03, .03, .78, 10), mkMat(col, .9));
    shaft.position.y = .39;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(.075, .22, 14), mkMat(col));
    cone.position.y = .89;
    const negLine = new THREE.Mesh(new THREE.CylinderGeometry(.013, .013, 1, 6), mkMat(0x5a6474));
    negLine.position.y = -.5;
    const negDot = new THREE.Mesh(new THREE.SphereGeometry(.06, 10, 8), mkMat(0x5a6474));
    negDot.position.y = -1;
    shaft.userData = { dir: name, sign: 1 };
    cone.userData = { dir: name, sign: 1 };
    negDot.userData = { dir: name, sign: -1 };
    negLine.userData = { dir: name, sign: -1 };
    for (const m of [shaft, cone, negLine, negDot]){ m.renderOrder = 1; grp.add(m); }
    const label = makeLetter(name.toUpperCase(), lcol);
    label.position.copy(AXVEC[name]).multiplyScalar(1.24);
    label.userData = { dir: name, sign: 1 };
    label.renderOrder = 3;
    gizmoScene.add(grp, label);
    gizmoPick.push(shaft, cone, negLine, negDot, label);
  }
  const center = new THREE.Mesh(new THREE.SphereGeometry(.13, 16, 12), mkMat(0xdfe6f2));
  center.userData = { view: 'iso' };
  center.renderOrder = 2;
  gizmoScene.add(center);
  gizmoPick.push(center);
}
function updateGizmoCam(){
  const v = camera.position.clone().sub(controls.target);
  if (v.lengthSq() < 1e-12) v.set(0, 0, 1);
  gizmoCam.position.copy(v.normalize()).multiplyScalar(3);
  gizmoCam.up.copy(camera.up);
  gizmoCam.lookAt(0, 0, 0);
}
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function gizmoNDC(e){
  const r = $('gizmo').getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  return ndc;
}
$('gizmo').addEventListener('pointerdown', e => {
  raycaster.setFromCamera(gizmoNDC(e), gizmoCam);
  const hit = raycaster.intersectObjects(gizmoPick, false)[0];
  if (!hit) return;
  const u = hit.object.userData;
  if (u.view === 'iso') fitView(true, ISODIR);
  else if (u.dir){
    const v = AXVEC[u.dir].clone().multiplyScalar(u.sign);
    const dist = Math.max(camera.position.distanceTo(controls.target), modelRadius * .5);
    animateCam(controls.target.clone().addScaledVector(v, dist), controls.target.clone());
  }
});
$('gizmo').addEventListener('pointermove', e => {
  raycaster.setFromCamera(gizmoNDC(e), gizmoCam);
  $('gizmo').style.cursor = raycaster.intersectObjects(gizmoPick, false).length ? 'pointer' : 'grab';
});

/* ================= 模型加载（本地文件与 URL 共用） ================= */
// 从 importmap 解析出 three/addons/ 对应的实际 URL，
// 再拼上 Draco 解码器在 npm 包内的固定相对路径，
// 之后升级 three 版本只需改 index.html 的 importmap，这里自动跟随。
const addonsBase = import.meta.resolve('three/addons/loaders/DRACOLoader.js')
  .slice(0, -'loaders/DRACOLoader.js'.length);
const dracoLoader = new DRACOLoader()
  .setDecoderPath(addonsBase + 'libs/draco/gltf/');

const loadEl = $('load'), bar = $('load-bar'), barI = bar.querySelector('i');
function showLoading(name){ $('load-name').textContent = name; bar.classList.add('indet'); barI.style.width = ''; loadEl.classList.add('on'); }
function hideLoading(){ loadEl.classList.remove('on'); }

/* HEAD 预取文件总大小（作为进度分母的兜底；失败静默返回 0） */
async function probeSize(url){
  let abs;
  try { abs = new URL(url, location.href); } catch (e) { return 0; }
  if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return 0;
  try {
    const r = await fetch(abs.href, { method: 'HEAD' });
    if (r.ok){
      const n = parseInt(r.headers.get('Content-Length') || '0', 10);
      if (n > 0) return n;
    }
  } catch (e) {}
  return 0;
}

/* 自控 XHR 下载，进度事件必定触发（XHR 会随进度回调，且至少触发一次） */
function downloadWithProgress(url, onP){
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'arraybuffer';
    xhr.onprogress = e => { if (onP) onP(e); };
    xhr.onload = () => {
      if (xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) resolve(xhr.response);
      else reject(new Error('HTTP ' + xhr.status));
    };
    xhr.onerror = () => reject(new Error('网络错误，无法访问 ' + url));
    xhr.onabort = () => reject(new Error('下载已中断'));
    xhr.send();
  });
}

async function loadModelByExt(ext, url, manager, opts = {}){
  const name = opts.progressName || '';
  /* 总大小兜底：事件自带 total → 已知大小（File.size 或 HEAD 预取） */
  let known = opts.knownSize || 0;
  if (!known) known = await probeSize(url);

  let lastPct = -1;
  const onP = e => {
    if (!name || !e) return;
    const total = e.total > 0 ? e.total : known;
    if (total > 0){
      const pct = Math.min(100, Math.round(e.loaded / total * 100));
      if (pct !== lastPct){
        lastPct = pct;
        bar.classList.remove('indet');
        barI.style.width = pct + '%';
        $('load-name').textContent = name + ' · ' + pct + '%';
      }
    } else if (e.loaded > 0){
      /* 完全拿不到总大小时至少显示已下载字节数 */
      $('load-name').textContent = name + ' · 已下载 ' + (e.loaded / 1048576).toFixed(1) + ' MB';
    }
  };

  /* FBX 的内部纹理路径解析依赖加载器自身逻辑，保留原有 loadAsync 通道（同样接进度回调） */
  if (ext === 'fbx') return await new FBXLoader(manager).loadAsync(url, onP);

  /* 其余格式：先自控下载（可靠进度），再交给各加载器的 parse() 解析 */
  const data = await downloadWithProgress(url, onP);
  if (!data || !data.byteLength) throw new Error('文件内容为空');
  if (name) $('load-name').textContent = name + ' · 解析中…';
  const asText = () => new TextDecoder('utf-8').decode(data);
  const base = THREE.LoaderUtils.extractUrlBase(url);

  if (ext === 'glb' || ext === 'gltf'){
    const loader = new GLTFLoader(manager);
    loader.setDRACOLoader(dracoLoader);
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await new Promise((resolve, reject) =>
      loader.parse(ext === 'glb' ? data : asText(), base, resolve, reject));
    const s = gltf.scene;
    s.animations = gltf.animations || [];
    return s;
  }
  if (ext === 'obj'){
    const loader = new OBJLoader(manager);
    if (opts.mtl){
      const mats = await new MTLLoader(manager).loadAsync(opts.mtl);
      mats.preload();
      loader.setMaterials(mats);
    }
    return loader.parse(asText());
  }
  if (ext === 'stl'){
    const geo = new STLLoader(manager).parse(data);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      color: 0xb9c2cf, metalness: .2, roughness: .55, side: THREE.DoubleSide
    }));
  }
  if (ext === 'ply'){
    const geo = new PLYLoader(manager).parse(data);
    if (!geo.attributes.normal && geo.index) geo.computeVertexNormals();
    const hasCol = !!geo.attributes.color;
    geo.computeBoundingSphere();
    if (!geo.index){
      return new THREE.Points(geo, new THREE.PointsMaterial({
        size: Math.max(geo.boundingSphere.radius * .004, 1e-4),
        vertexColors: hasCol, color: hasCol ? 0xffffff : 0xb9c2cf
      }));
    }
    return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      color: hasCol ? 0xffffff : 0xb9c2cf, vertexColors: hasCol,
      metalness: .15, roughness: .6, side: THREE.DoubleSide
    }));
  }
  throw new Error('不支持的格式 .' + ext);
}

async function handleFiles(list){
  const files = [...list];
  if (!files.length) return;
  const byExt = t => files.find(f => f.name.toLowerCase().endsWith('.' + t));
  let main = null;
  for (const t of ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply']){
    const f = byExt(t);
    if (f){ main = f; break; }
  }
  if (!main){ toast('未找到支持的模型格式（GLB / GLTF / OBJ / FBX / STL / PLY）', 'error'); return; }

  const map = new Map(files.map(f => [f.name.toLowerCase(), URL.createObjectURL(f)]));
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => {
    const base = decodeURIComponent(url).split(/[\\/]/).pop().toLowerCase();
    return map.get(base) || url;
  });
  const url = map.get(main.name.toLowerCase());
  const type = main.name.toLowerCase().split('.').pop();
  const mtl = byExt('mtl');
  showLoading(main.name);
  try {
    const obj = await loadModelByExt(type, url, manager, {
      mtl: mtl ? map.get(mtl.name.toLowerCase()) : null,
      progressName: main.name,
      knownSize: main.size        /* 本地文件总大小已知，直接作为进度分母 */
    });
    setModel(obj, main.name);
    $('hint').classList.add('hide');
    toast('已载入 ' + main.name, 'success');
  } catch (err){
    console.error(err);
    window.__lastErr = err && err.stack ? err.stack : String(err);
    toast('加载失败：' + (err && err.message ? err.message : '未知错误'), 'error');
  } finally {
    for (const [, u] of map) URL.revokeObjectURL(u);
    hideLoading();
  }
}

/* ================= 示例模型（内置 + 本地下拉） ================= */
let curSample = 0;
function loadBuiltinSample(){
  const geo = new THREE.TorusKnotGeometry(1, .32, 240, 40);
  const mat = new THREE.MeshStandardMaterial({ color: 0xcfd6e4, metalness: .85, roughness: .28 });
  const mesh = new THREE.Mesh(geo, mat);
  const grp = new THREE.Group();
  grp.add(mesh);
  setModel(grp, '示例模型 · 环面纽结');
}
async function loadUrlSample(item){
  showLoading(item.name);
  try {
    const ext = (item.url.split('?')[0].split('#')[0].split('.').pop() || '').toLowerCase();
    const obj = await loadModelByExt(ext, item.url, new THREE.LoadingManager(), { progressName: item.name });
    setModel(obj, item.name);
    $('hint').classList.add('hide');
    toast('已载入 ' + item.name, 'success');
    return true;
  } catch (err){
    console.error(err);
    toast('加载失败（请检查路径 ' + item.url + '）：' + (err && err.message ? err.message : '未知错误'), 'error');
    return false;
  } finally {
    hideLoading();
  }
}
function selectSample(i){
  const s = SAMPLE_MODELS[i];
  if (!s) return;
  curSample = i;
  buildSampleMenu();
  if (s.builtin){ loadBuiltinSample(); toast('已载入内置示例'); }
  else loadUrlSample(s);
}
function buildSampleMenu(){
  const menu = $('sample-menu');
  menu.innerHTML = '';
  SAMPLE_MODELS.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = i === curSample ? 'cur' : '';
    b.innerHTML = '<span class="dot"></span>' + escapeHtml(s.name);
    b.onclick = () => { $('sample-dd').classList.remove('open'); selectSample(i); };
    menu.appendChild(b);
  });
}

/* ================= 背景亮度（50% = 默认深色主题，向左更暗，向右更亮） ================= */
const _bgTmp = new THREE.Color();
function applyBrightness(t){
  t = Math.min(1, Math.max(0, t));
  if (t <= .5){
    renderer.toneMappingExposure = .45 + (t / .5) * .55;
    _bgTmp.lerpColors(BG_DIM, BG_DARK, t * 2);
  } else {
    renderer.toneMappingExposure = 1 + ((t - .5) / .5) * .9;
    _bgTmp.lerpColors(BG_DARK, BG_LIGHT, (t - .5) * 2);
  }
  scene.background.copy(_bgTmp);
  $('vig').style.opacity = String(Math.max(0, 1 - t * 1.1));
}

/* ================= UI 事件绑定 ================= */
$('btn-open').onclick = () => $('file-input').click();
$('file-input').addEventListener('change', e => { handleFiles(e.target.files); e.target.value = ''; });

const sampleDD = $('sample-dd');
$('btn-sample').onclick = () => sampleDD.classList.toggle('open');
document.addEventListener('pointerdown', e => { if (!sampleDD.contains(e.target)) sampleDD.classList.remove('open'); });

document.querySelectorAll('#shade-seg button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#shade-seg button').forEach(x => x.classList.toggle('active', x === b));
  applyShading(b.dataset.shade);
});
document.querySelectorAll('#cam-seg button').forEach(b => b.onclick = () => setCameraMode(b.dataset.cam));

$('btn-outline').onclick = () => setOutline(!outlineOn);
$('btn-bbox').onclick = () => setBBoxOn(!bboxOn);
$('btn-axes').onclick = () => setAxesOn(!axesOn);
$('btn-grid').onclick = () => setGridOn(!gridOn);

document.querySelectorAll('.rotbtn[data-ax]').forEach(b => b.onclick = () => setRotAxis(b.dataset.ax));
$('btn-rot-stop').onclick = stopRotation;
$('rng-rot').oninput = e => {
  rotSpeed = parseFloat(e.target.value);
  $('spd-val').textContent = rotSpeed + '°/s';
};
$('rng-bri').oninput = e => {
  const t = e.target.value / 100;
  $('bri-val').textContent = e.target.value + '%';
  applyBrightness(t);
};
/* 模型亮度滑块（0.00×–2.00×，默认 1.00×） */
$('rng-mdl-bri').oninput = e => {
  modelBrightness = e.target.value / 100;
  $('mdl-bri-val').textContent = modelBrightness.toFixed(2) + '×';
  applyModelBrightness(modelBrightness);
};
$('chk-anim').onchange = e => { animPlaying = e.target.checked; };
$('sel-anim').onchange = e => {
  animSel = e.target.value === 'all' ? 'all' : parseInt(e.target.value, 10);
  applyAnimSelection();
  updateAnimProgress();
};
$('rng-anim').addEventListener('pointerdown', () => { animScrubbing = true; });
addEventListener('pointerup', () => { animScrubbing = false; });
$('rng-anim').oninput = e => seekAnim(e.target.value / 1000);
$('rng-anim').onchange = e => { animScrubbing = false; seekAnim(e.target.value / 1000); };

/* 剖面（剖切）控件 */
$('chk-clip').onchange = e => {
  clipOn = e.target.checked;
  $('clip-ctrl').classList.toggle('hide', !clipOn);
  syncClipPlane();
  applyClipping();
};
document.querySelectorAll('#clip-axis-seg button').forEach(b => b.onclick = () => {
  clipAxis = b.dataset.ax;
  document.querySelectorAll('#clip-axis-seg button').forEach(x => x.classList.toggle('active', x === b));
  syncClipPlane();
});
$('btn-clip-flip').onclick = () => {
  clipFlip = !clipFlip;
  $('btn-clip-flip').classList.toggle('active', clipFlip);
  syncClipPlane();
};
$('rng-clip').oninput = e => {
  clipPos = parseInt(e.target.value, 10);
  $('clip-val').textContent = clipPos + '%';
  syncClipPlane(); /* 只改平面数值，无需重编译材质，拖动流畅 */
};

/* 双面渲染开关拨动 → 立即作用于当前模型的 base 材质 */
$('chk-double-side').addEventListener('change', () => {
  if (model) applyDoubleSide(model);
});

/* 默认状态硬归位（剖切关、包围盒关、双面关），不依赖浏览器表单恢复的结果；
 * 必须在下方启动载入之前执行，内置示例是同步载入的 */
$('chk-clip').checked = false;
$('chk-double-side').checked = false;

/* 剖切与包围盒回到默认状态（F5 表单恢复后调用，含轴/反向/滑杆一并复位） */
function resetClipAndBBox(){
  clipOn = false; clipAxis = 'x'; clipFlip = false; clipPos = 50;
  $('chk-clip').checked = false;
  $('clip-ctrl').classList.add('hide');
  document.querySelectorAll('#clip-axis-seg button').forEach(x =>
    x.classList.toggle('active', x.dataset.ax === 'x'));
  $('btn-clip-flip').classList.remove('active');
  $('rng-clip').value = 50;
  $('clip-val').textContent = '50%';
  setBBoxOn(false);
  syncClipPlane();
  applyClipping();
}

$('chk-free-rot').onchange = e => setFreeRotate(e.target.checked);

$('btn-fit').onclick = () => fitView(true);
$('btn-reset').onclick = () => fitView(true, ISODIR);
$('btn-model-reset').onclick = () => { resetModelTransform(); toast('模型已复位'); };
document.querySelectorAll('#viewgrid button').forEach(b => b.onclick = () => snapView(b.dataset.view));

$('btn-panel').onclick = () => document.body.classList.toggle('panel-off');
$('btn-fs').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen();
};
$('btn-shot').onclick = () => {
  renderer.clear();
  renderer.setViewport(0, 0, W, H);
  renderer.setScissorTest(false);
  renderer.render(scene, camera);
  renderer.domElement.toBlob(b => {
    if (!b){ toast('截图失败', 'error'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = ((currentName || 'scene').replace(/\.[^.]+$/, '') || 'scene') + '.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('截图已保存', 'success');
  });
};

/* 拖放载入 */
let dragDepth = 0;
addEventListener('dragenter', e => {
  e.preventDefault();
  if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')){
    dragDepth++;
    $('drop').classList.add('on');
  }
});
addEventListener('dragover', e => e.preventDefault());
addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('drop').classList.remove('on');
});
addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').classList.remove('on');
  if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
});

/* 双击聚焦 */
renderer.domElement.addEventListener('dblclick', e => {
  if (!model) return;
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObject(model, true);
  if (!hits.length) return;
  const p = hits[0].point.clone();
  const delta = p.clone().sub(controls.target);
  animateCam(camera.position.clone().add(delta), p, {}, 380);
});

/* 快捷键 */
const KEY_VIEWS = { '1':'front', '2':'back', '3':'left', '4':'right', '5':'top', '6':'bottom', '7':'iso' };
addEventListener('keydown', e => {
  if (/input|textarea|select/i.test(e.target.tagName)) return;
  const k = e.key;
  if (k === ' '){
    e.preventDefault();
    setRotAxis('y');
  }
  else if (k === 'f' || k === 'F') fitView(true);
  else if (k === 'r' || k === 'R') fitView(true, ISODIR);
  else if (k === 'g' || k === 'G') setGridOn(!gridOn);
  else if (k === 'x' || k === 'X') setAxesOn(!axesOn);
  else if (k === 'o' || k === 'O') setOutline(!outlineOn);
  else if (k === 'b' || k === 'B') setBBoxOn(!bboxOn);
  else if (k === 'c' || k === 'C') setCameraMode(camMode === 'ortho' ? 'persp' : 'ortho');
  else if (k === 'Escape') sampleDD.classList.remove('open');
  else if (KEY_VIEWS[k]) snapView(KEY_VIEWS[k]);
});

/* ================= 自适应尺寸 ================= */
function resize(){
  W = vp.clientWidth || 1;
  H = vp.clientHeight || 1;
  renderer.setSize(W, H);
  persp.aspect = W / H;
  persp.updateProjectionMatrix();
  updateOrtho();
  const r = $('gizmo').getBoundingClientRect();
  const v = vp.getBoundingClientRect();
  gizmoRect = { x: r.left - v.left, y: H - (r.bottom - v.top), w: r.width, h: r.height };
  if (controls && controls.handleResize) controls.handleResize();
}
function syncTopbarH(){
  document.documentElement.style.setProperty('--tbh', $('topbar').offsetHeight + 'px');
}
new ResizeObserver(resize).observe(vp);
new ResizeObserver(syncTopbarH).observe($('topbar'));
addEventListener('resize', () => { resize(); syncTopbarH(); });

/* ================= 主循环 ================= */
const clock = new THREE.Clock();
function loop(){
  requestAnimationFrame(loop);
  const dt = clock.getDelta();
  if (mixer && animPlaying){ mixer.update(dt); updateAnimProgress(); }
  controls.update();
  stepAnim(performance.now());
  stepModelRotation(dt);
  if (bboxOn || clipOn) updateHelpers();   /* 包围盒/剖切面跟随模型旋转与动画 */

  renderer.clear();
  renderer.setViewport(0, 0, W, H);
  renderer.setScissorTest(false);
  renderer.render(scene, camera);

  renderer.clearDepth();
  const g = gizmoRect || { x: W - 104, y: 12, w: 92, h: 92 };
  renderer.setViewport(g.x, g.y, g.w, g.h);
  renderer.setScissor(g.x, g.y, g.w, g.h);
  renderer.setScissorTest(true);
  updateGizmoCam();
  renderer.render(gizmoScene, gizmoCam);
  renderer.setScissorTest(false);
}

/* ================= 启动 ================= */

resize();
syncTopbarH();
applyBrightness(parseInt($('rng-bri').value, 10) / 100);   /* 背景亮度以 HTML 滑块的 value 为唯一数据源 */
setOutline(true);          /* 轮廓线默认开启 */
buildSampleMenu();
/* 不再同步 loadBuiltinSample()，统一交给下方 initLoad 决定初始模型，避免内置示例被连开两遍 */
if (innerWidth < 760) document.body.classList.add('panel-off');
loop();


/* 初始载入：优先级 URL ?model= → index.html window.INITIAL_MODEL → 内置三叶结；
 * 未配置或载入失败（路径错误/文件缺失）时自动回退内置示例，页面不会空白。 */
(async function initLoad(){

  /* ===== 新增：支持 ?model= 参数打开 .glb 等模型 ===== */
  const modelParam = new URLSearchParams(location.search).get('model');
  if (modelParam){
    let url;
    try {
      /* 关键：第二个参数传 location.href，让相对路径按"当前页面"解析
       *  1.glb          → https://xyz003000.github.io/3dviewer/1.glb
       *  ../123/1.glb   → https://xyz003000.github.io/123/1.glb
       *  https://…      → 原样返回（绝对 URL 时 base 参数被忽略） */
      url = new URL(modelParam, location.href).href;
    } catch (e) {
      url = modelParam;   /* 极端情况下兜底，原样传给加载器 */
    }
    /* 文件名作为显示名（去掉查询串与哈希） */
    const name = decodeURIComponent((url.split('?')[0].split('#')[0].split('/').pop()) || 'URL 模型');
    if (await loadUrlSample({ name, url })) return;   /* 成功即结束，不再走后续分支 */
    /* 失败时 loadUrlSample 已弹过 toast，这里继续向下回退到内置模型，页面不会空白 */
  }
  /* ===== 新增结束 ===== */

  const cfg = window.INITIAL_MODEL;
  if (cfg && cfg.url){
    curSample = SAMPLE_MODELS.findIndex(s => s.url === cfg.url);
    buildSampleMenu();
    const name = cfg.name || cfg.url.split('/').pop() || cfg.url;
    if (await loadUrlSample({ name, url: cfg.url })) return;
  }
  curSample = SAMPLE_MODELS.findIndex(s => s.builtin);
  if (curSample < 0) curSample = 0;
  buildSampleMenu();
  loadBuiltinSample();
})();


/* 防 F5 表单状态恢复造成的不一致（bfcache 前进/返回时状态本就一致，跳过） */
addEventListener('pageshow', e => {
  if (e.persisted) return;
  $('chk-double-side').checked = false;
  if (model) applyDoubleSide(model);
  resetClipAndBBox();
});
