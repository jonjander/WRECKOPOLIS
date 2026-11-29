// Procedural low-poly 90s car model (owned by CARS). Defines the CarModel contract.
// COORDINATE CONVENTION (whole project): car local +Z = forward, +Y = up, +X = car's LEFT, -X = car's RIGHT
//   (this matches Object3D.lookAt, which points +Z at the target). Wheel order: 0 FL (+x,+z), 1 FR (-x,+z), 2 RL (+x,-z), 3 RR (-x,-z).
//   Model origin = wheel-center height at rest, centered between the axles. Ground is at y = -wheelRadius at rest.
//
// API (contract):
//   createCarModel(spec, {color, number?, decal?, driverSeed?, shirtColor?, quality?}) -> CarModel
//   model.root (THREE.Group) ; model.spec ; model.wheels[i] {pivot, steerGroup, spinGroup}   (bones of the car skeleton)
//   model.setWheelState(i, {steer, spin, compression, suspOffset})   suspOffset = wheel center y offset from rest (negative = droop)
//   model.applyDeformation(localPoint, localDir, strength)            dent body + attached parts; returns array of world positions of glass
//                                                                   panes / lamps that broke from this hit (or null)
//   model.detachPart(name) -> {object, halfExtents, mass} | null    names: hood trunk doorL doorR bumperF bumperR mirrorL mirrorR spoiler
//                                                                   wheelFL wheelFR wheelRL wheelRR. object is world-space, NOT in the car.
//   model.takePendingDetach() -> part name | null                   parts that took enough damage to fall off (VEHICLE may poll + detach)
//   model.partState(name) -> {damage, loose, detached} | null
//   model.shatterGlass(which='windshield'|'rear'|'left'|'right'|'all') -> Vector3[] world positions of panes that broke now
//   model.setDamageLevel(0..1)   grime / rust / cracked windshield ; model.repair()
//   model.setLights({brake, reverse, head}) ; model.setHeadlightReal(bool)
//   model.setDriverVisible(bool) ; model.driverVariant ; model.driverShirt (use these for the ejected Ragdoll)
//   model.ejectDriver(ctx, velocity, {shatter=true}) -> {ragdoll, glass:Vector3[]} | null   (spawns the matching seated Ragdoll)
//   model.update(dt, car?)       loose-part hinges, pop-ups, driver head sway, zone dents for remote cars, budgeted normals
//   model.setGhost(alpha)        translucent respawn-ghost look (1 = normal); see materials.js setCarMaterialGhost
//   model.setLodLevel(0|1)       force a LOD (normally automatic from the camera distance); model.lodLevel
//   model.setColor(color) ; model.dispose()
//   Offsets (car-local): seatOffset (driver hip), windshieldOffset, exhaustOffsets[], headlightOffsets[], taillightOffsets[]
//
// FIX-CARS design (see docs/handoff/FIX-CARS.md): the whole car is ONE skinned mesh (one material, one draw call, one
// shadow draw) + one glass skinned mesh, sharing one skeleton whose bones are the movable parts (hood, trunk, doors,
// bumpers, mirrors, spoiler, pop-ups, glass panes, wheel pivot/steer/spin). Bones live outside the scene graph in
// car-local space, so the bone texture only re-uploads when a part actually moves. Hiding a part = scaling its bone to 0.
// LOD = drawRange over one index buffer ([near-only | shared | far-only]). Dents displace vertices (deform.js).
import * as THREE from 'three';
import { getCarTemplate, BONE, BONE_NAMES } from './template.js';
import { DeformTarget } from './deform.js';
import { makeCarMaterial, carGlassMaterial, setCarMaterialGhost, carPrewarmObjects } from './materials.js';
import { getLiveryTexture, releaseLiveryTexture, flareTexture, seededRand } from './textures.js';
import { createSeatedDriver, pickVariant } from '../ragdoll/character.js';
import { Ragdoll } from '../ragdoll/Ragdoll.js';
import { settings } from '../core/settings.js';
import { args } from '../core/env.js';

// default quality = the active render preset (Car.js does not pass one): low -> cheaper Standard paint (no clearcoat)
const CAR_PROF = (() => { try { return !!args().carProf; } catch { return false; } })(); // --carProf: log dents > 0.8 ms
function defaultQuality() { try { const a = args().quality; return (typeof a === 'string' && a) || settings.quality || 'high'; } catch { return 'high'; } }

export function createCarModel(spec, opts = {}) { return new CarModel(spec, opts); }
/**
 * Game._prewarm hook (FIX-HITCH). Nothing to add any more: detached pieces are skinned meshes on a shared identity
 * skeleton (same programs as the cars), cracked glass is a vertex attribute. Lazily used variants (ghost) come from
 * prewarmCarObjects() via src/render/prewarm.js.
 */
export function prewarmCarMaterials() { return []; }
/** Extra prewarm objects (skinned ghost variant etc.), used by src/render/prewarm.js. */
export function prewarmCarObjects() { return carPrewarmObjects(defaultQuality()); }

const GRAVITY = -9.81 * 1.25;
const LIVERIES = ['stripes', 'flames', 'sidestripe', 'checker', 'twotone'];
const SHIRTS = ['#e8402a', '#2a7ae8', '#f2c41a', '#27b24a', '#ff6fb5', '#8a3ad4', '#ff8a1a', '#18c4c4', '#ffffff', '#222222'];
const ZONES = ['front', 'rear', 'left', 'right'];
// LOD switch distances (m, normalised to a 60° vertical FOV) with hysteresis
const LOD_FAR = { high: 72, medium: 60, low: 45 }, LOD_NEAR_K = 0.84;
const NORMAL_BUDGET = 3500; // vertex normals recomputed per car per frame (a big dent is ~600-1800)

// part dynamics presets (angle >= 0 = open; sign maps it onto the hinge axis)
const PART_DYN = {
  hood: { axis: 'x', sign: -1, max: 1.05, rest: 0.1, open: [0, 1, 0], lever: 1.1, wind: 0.022, mass: 18, radius: 0.9 },
  trunk: { axis: 'x', sign: 1, max: 1.15, rest: 0.15, open: [0, 1, 0], lever: 1.1, wind: 0.0, mass: 15, radius: 0.7 },
  tailgate: { axis: 'x', sign: -1, max: 1.55, rest: 0.35, open: [0, -0.5, -1], lever: 1.3, wind: 0.0, mass: 20, radius: 0.8 },
  hatch: { axis: 'x', sign: 1, max: 1.3, rest: 0.2, open: [0, 1, -0.3], lever: 1.0, wind: 0.0, mass: 16, radius: 0.7 },
  doorL: { axis: 'y', sign: -1, max: 1.2, rest: 0.3, open: [1, 0, 0], lever: 1.2, wind: -0.012, mass: 22, radius: 0.8 },
  doorR: { axis: 'y', sign: 1, max: 1.2, rest: 0.3, open: [-1, 0, 0], lever: 1.2, wind: -0.012, mass: 22, radius: 0.8 },
  bumperF: { axis: 'z', sign: 1, max: 0.55, rest: 0.3, open: [0, -1, 0], lever: 1.0, wind: 0.0, mass: 12, radius: 0.7 },
  bumperR: { axis: 'z', sign: -1, max: 0.55, rest: 0.3, open: [0, -1, 0], lever: 1.0, wind: 0.0, mass: 12, radius: 0.7 },
  mirrorL: { mass: 2, radius: 0.25 }, mirrorR: { mass: 2, radius: 0.25 }, spoiler: { mass: 8, radius: 0.6 },
};
const LAMP_KIND_BREAK = { head: 1, tail: 1, rev: 1, amber: 1, fog: 1, bar: 1 };

// ------------------------------------------------------------------ temps (no per-frame allocations)
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _q1 = new THREE.Quaternion();
const _f = new THREE.Vector3(), _P = new THREE.Vector3(), _D = new THREE.Vector3(), _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _n3 = new THREE.Matrix3();
const ID = new THREE.Matrix4();
const DEG = Math.PI / 180;

let _warmed = false;
let _identSkel = null;
/** One 1-bone identity skeleton shared by every detached piece (updated once per frame by three, never changes). */
function identitySkeleton() {
  if (!_identSkel) { const b = new THREE.Bone(); b.updateMatrixWorld(true); _identSkel = new THREE.Skeleton([b]); }
  return _identSkel;
}

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

// ------------------------------------------------------------------ CarModel
export class CarModel {
  constructor(spec, { color = '#d42a1e', number, decal, driverSeed, shirtColor, quality = defaultQuality() } = {}) {
    this.spec = spec;
    const T = getCarTemplate(spec), S = T.S;
    this.T = T; this.S = S;
    this.root = new THREE.Group();
    this.root.name = 'car:' + spec.id;
    this.root.userData.carModel = this;
    this.color = color;
    const seedStr = spec.id + '|' + color + '|' + (number ?? '');
    this._seedStr = seedStr;
    const rnd = seededRand(seedStr);
    this.number = number ?? (1 + Math.floor(rnd() * 98));
    this.livery = decal || S.livery[Math.floor(rnd() * S.livery.length)] || LIVERIES[0];
    this.sponsorSeed = Math.floor(rnd() * 100000);
    this.quality = quality;
    this.damageLevel = 0;
    this.detachedParts = new Set();
    this.lights = { brake: false, reverse: false, head: true };
    this._pendingDetach = [];
    this._frame = 0;
    this.lodLevel = 0;
    this._lodFar = LOD_FAR[quality] || LOD_FAR.high;
    this._driverWanted = true;
    this._ghost = false;

    // ---- material (per car: livery atlas + lamp/grime uniforms)
    this.paintMap = getLiveryTexture(T.layout, { color, livery: this.livery, number: this.number, sponsorSeed: this.sponsorSeed });
    this.paint = makeCarMaterial(this.paintMap, quality);
    this.flareMat = new THREE.SpriteMaterial({ map: flareTexture(), color: 0xfff0cc, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0.0, fog: false });

    // ---- skeleton (detached from the scene graph: bone matrices are car-local)
    this.bones = T.bones.map((b) => { const bone = new THREE.Bone(); bone.name = b.name; bone.position.copy(b.local); return bone; });
    T.bones.forEach((b, i) => { if (b.parent >= 0) this.bones[b.parent].add(this.bones[i]); });
    this._boneRoot = this.bones[0];
    this._boneRoot.updateMatrixWorld(true);
    const skel = new THREE.Skeleton(this.bones);
    this._bonesDirty = true;
    skel.update = () => {
      if (!this._bonesDirty) return;
      this._bonesDirty = false;
      this._boneRoot.updateMatrixWorld(true);
      THREE.Skeleton.prototype.update.call(skel);
    };
    this.skeleton = skel;

    // ---- opaque mesh
    const O = T.opaque;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(O.position.slice(), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(O.normal.slice(), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(O.uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(O.color.slice(), 3));
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(O.skinIndex, 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(O.skinWeight, 4, true));
    geo.setAttribute('aMat', new THREE.BufferAttribute(O.aMat.slice(), 4, true));
    geo.setAttribute('aDmg', new THREE.BufferAttribute(new Float32Array(O.nV), 1));
    // index = [near-only | shared]; the far-only triangles (coarse wheels, cabin block) live in a second geometry that
    // shares these vertex buffers and is only visible at far LOD (so bakes of the visible meshes, e.g. stunt ghosts,
    // never contain both wheel versions)
    const farStart = O.lod.far[0], farEnd = O.lod.far[1];
    geo.setIndex(new THREE.BufferAttribute(O.index.subarray(0, farStart), 1));
    geo.boundingSphere = T.sphere.clone();
    this.geo = geo;
    const fgeo = new THREE.BufferGeometry();
    for (const k in geo.attributes) fgeo.setAttribute(k, geo.attributes[k]);
    fgeo.setIndex(new THREE.BufferAttribute(O.index.subarray(farStart, farEnd), 1));
    fgeo.boundingSphere = T.sphere.clone();
    this.fgeo = fgeo;
    const mesh = new THREE.SkinnedMesh(geo, this.paint);
    mesh.name = 'carBody';
    mesh.bindMode = THREE.DetachedBindMode;
    mesh.bind(skel, ID);
    mesh.boundingSphere = T.sphere.clone();
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.onBeforeRender = (renderer, scene, camera) => this._onBeforeRender(camera);
    this.mesh = mesh;
    this.root.add(mesh);
    const fmesh = new THREE.SkinnedMesh(fgeo, this.paint);
    fmesh.name = 'carBodyFar';
    fmesh.bindMode = THREE.DetachedBindMode;
    fmesh.bind(skel, ID);
    fmesh.boundingSphere = T.sphere.clone();
    fmesh.castShadow = true; fmesh.receiveShadow = true; fmesh.visible = false;
    this.farMesh = fmesh;
    this.root.add(fmesh);

    // ---- glass mesh (same skeleton)
    const Gl = T.glass;
    const ggeo = new THREE.BufferGeometry();
    ggeo.setAttribute('position', new THREE.BufferAttribute(Gl.position.slice(), 3));
    ggeo.setAttribute('normal', new THREE.BufferAttribute(Gl.normal.slice(), 3));
    ggeo.setAttribute('uv', new THREE.BufferAttribute(Gl.uv, 2));
    ggeo.setAttribute('color', new THREE.BufferAttribute(Gl.color.slice(), 3));
    ggeo.setAttribute('skinIndex', new THREE.BufferAttribute(Gl.skinIndex, 4));
    ggeo.setAttribute('skinWeight', new THREE.BufferAttribute(Gl.skinWeight, 4, true));
    ggeo.setAttribute('aCrack', new THREE.BufferAttribute(T.aCrack.slice(), 3));
    ggeo.setIndex(new THREE.BufferAttribute(Gl.index, 1));
    ggeo.boundingSphere = T.sphere.clone();
    this.ggeo = ggeo;
    const gmesh = new THREE.SkinnedMesh(ggeo, carGlassMaterial());
    gmesh.name = 'carGlass';
    gmesh.bindMode = THREE.DetachedBindMode;
    gmesh.bind(skel, ID);
    gmesh.boundingSphere = T.sphere.clone();
    gmesh.renderOrder = 2;
    this.glassMesh = gmesh;
    this.root.add(gmesh);

    // ---- deformation targets
    const d = spec.dims;
    const shape = { hx: d.width / 2, hy: d.height / 2, hz: d.length / 2, yc: -d.wheelRadius + d.height * 0.45 };
    this.deformO = new DeformTarget(geo, T.deform, { position: O.position, normal: O.normal, index: O.index }, shape);
    this.deformG = new DeformTarget(ggeo, T.gdeform, { position: Gl.position, normal: Gl.normal, index: Gl.index }, shape);

    // ---- parts / wheels / panes / lamps state
    this.parts = {};
    for (const name in T.parts) {
      const tp = T.parts[name];
      const dyn = PART_DYN[tp.dynKey || name] || { mass: 10, radius: 0.5 };
      this.parts[name] = { name, bone: this.bones[tp.bone], tp, dyn, damage: 0, loose: false, detached: false, angle: 0, vel: 0, center: tp.center, requested: false };
    }
    this.wheels = [0, 1, 2, 3].map((i) => {
      const k = ['FL', 'FR', 'RL', 'RR'][i];
      const pivot = this.bones[BONE['w' + k]], steerGroup = this.bones[BONE['s' + k]], spinGroup = this.bones[BONE['r' + k]];
      return { pivot, steerGroup, spinGroup, wheel: spinGroup, baseY: pivot.position.y, detached: false, key: k };
    });
    this._wheelR = d.wheelRadius; this._wheelW = S.tireW;
    this.panes = T.panes.map((p) => ({ ...p, broken: false, crack: 0, boneObj: this.bones[p.bone] }));
    this.glass = {}; for (const p of this.panes) (this.glass[p.which] ||= []).push(p);
    this.lamps = T.lamps.map((l) => ({ ...l, broken: false }));

    // ---- flares (one per side)
    this.flares = [];
    const out = T.out;
    this.headlightOffsets = out.headlightOffsets.map((v) => v.clone());
    this.taillightOffsets = out.taillightOffsets.map((v) => v.clone());
    this.exhaustOffsets = out.exhaustOffsets.map((v) => v.clone());
    this.windshieldOffset = out.windshieldOffset.clone();
    this.seatOffset = out.seatOffset.clone();
    for (const sx of [1, -1]) {
      const o = this.headlightOffsets.find((h) => Math.sign(h.x) === sx); if (!o) continue;
      const sp = new THREE.Sprite(this.flareMat);
      sp.position.copy(o); sp.position.z += 0.06; sp.scale.setScalar(S.lamps.type === 'slit' ? 0.7 : 0.85);
      sp.renderOrder = 5; sp.visible = false; sp.userData.side = sx;
      this.root.add(sp); this.flares.push(sp);
    }
    this.popups = out.popups ? out.popups.map((p) => ({ ...p, boneObj: this.bones[p.bone] })) : null;
    this._popT = 1;

    // ---- driver (character module: own material, hidden at far LOD)
    this.driverVariant = pickVariant(driverSeed ?? seedStr);
    const ds = driverSeed ?? seedStr;
    this.driverShirt = shirtColor || SHIRTS[Math.floor(seededRand(ds + 'shirt')() * SHIRTS.length) % SHIRTS.length];
    try {
      this.driver = createSeatedDriver({ shirtColor: this.driverShirt, variant: this.driverVariant });
      this.driver.root.position.copy(this.seatOffset);
      this.driver.root.scale.setScalar(out.driverScale);
      this.root.add(this.driver.root);
      this._driverHeadBase = this.driver.head ? this.driver.head.rotation.clone() : null;
    } catch (e) { console.error('[cars] driver build failed', e); this.driver = null; }
    this._driverScale = out.driverScale;

    // zone tracking (remote cars + damage without a contact point)
    this._zoneSeen = { front: 0, rear: 0, left: 0, right: 0 };
    this._zoneCredit = { front: 0, rear: 0, left: 0, right: 0 };
    this._zoneCount = { front: 0, rear: 0, left: 0, right: 0 };
    this.setLights({ brake: false, reverse: false, head: true });
    this.setLodLevel(0, true);
    if (!_warmed) { _warmed = true; this._warmup(); }
  }

  /**
   * Once per session (first car built, i.e. behind a loading screen): run the dent / normal flush / detach / repair code
   * a few times so V8 has compiled it before the first real crash (the first calls cost 3-5 ms otherwise).
   */
  _warmup() {
    try {
      const d = this.spec.dims, t0 = performance.now();
      // enough big hits that V8 optimises the vertex loops (a handful of calls leaves them in the slow tiers: 2-3 ms per
      // big dent in the first crashes instead of ~0.2 ms); ~30-60 ms once per session, behind the loading screen
      for (let i = 0; i < 28; i++) {
        this._deform(_v2.set(((i % 5) - 2) * d.width * 0.2, 0.1 + (i % 3) * 0.15, d.length * (i % 2 ? 0.5 : -0.5)), _v3.set(0, 0, i % 2 ? -1 : 1), 1.0 + (i % 4) * 0.15, true);
        this.deformO.flush(1e9); this.deformG.flush(1e9);
        if (i % 7 === 6) { this._shapeDirty = true; this.repair(); }
      }
      if (CAR_PROF) console.log(`[carProf] warm-up ${(performance.now() - t0).toFixed(1)} ms`);
      for (const name of ['mirrorL', 'wheelFL']) { const r = this._detach(name); r?.object?.userData?.dispose?.(); }
      this.repair();
    } catch (e) { console.error('[cars] warmup failed', e); }
  }

  // ---------------------------------------------------------------- LOD + flares (main-camera render callback)
  _onBeforeRender(camera) {
    if (!camera || !camera.isPerspectiveCamera) return;
    const e = this.root.matrixWorld.elements, c = camera.matrixWorld.elements;
    const dx = e[12] - c[12], dy = e[13] - c[13], dz = e[14] - c[14];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!this._lodLocked) {
      const eff = dist * Math.tan((camera.fov || 60) * 0.5 * DEG) / 0.57735 / (camera.zoom || 1);
      if (this.lodLevel === 0 && eff > this._lodFar) this.setLodLevel(1);
      else if (this.lodLevel === 1 && eff < this._lodFar * LOD_NEAR_K) this.setLodLevel(0);
    }
    // headlight flares: fade with the view angle (applied next frame: this runs during the opaque pass)
    if (this.flares.length) {
      _v1.set(e[8], e[9], e[10]).normalize();
      const inv = 1 / (dist || 1);
      const dot = -(dx * _v1.x + dy * _v1.y + dz * _v1.z) * inv;
      const vis = this.lights.head && dot > 0 && !this._ghost ? dot * dot : 0;
      const op = vis * (this.popups ? Math.max(0, this._popT ?? 1) : 1) * 0.8;
      this.flareMat.opacity = op;
      for (const sp of this.flares) sp.visible = op > 0.01 && !sp.userData.broken;
    }
  }

  /** 0 = full detail, 1 = far (no interior/driver/small details, coarse wheels). force: apply even if unchanged. */
  setLodLevel(level, force = false) {
    level = level ? 1 : 0;
    if (level === this.lodLevel && !force) return;
    this.lodLevel = level;
    const O = this.T.opaque;
    if (level) this.geo.setDrawRange(O.lod.shared[0], O.lod.shared[1] - O.lod.shared[0]);
    else this.geo.setDrawRange(0, O.lod.shared[1]);
    this.farMesh.visible = !!level;
    this._applyDriverVis();
  }

  /** Lock the LOD (tests / showroom). null unlocks. */
  lockLod(level) { if (level === null || level === undefined) { this._lodLocked = false; return; } this._lodLocked = true; this.setLodLevel(level, true); }

  _applyDriverVis() { if (this.driver) this.driver.root.visible = this._driverWanted && this.lodLevel === 0 && !this._ghost; }

  // ---------------------------------------------------------------- runtime API
  /** i: 0 FL, 1 FR, 2 RL, 3 RR. steer (rad, + = toward car's left), spin (rad accumulated, + = rolling forward), compression 0..1, suspOffset (m) */
  setWheelState(i, { steer = 0, spin = 0, compression = 0, suspOffset = 0 } = {}) {
    const w = this.wheels[i]; if (!w) return;
    const st = Number.isFinite(steer) ? steer : 0;
    const sp = Number.isFinite(spin) ? spin % (Math.PI * 2) : 0;
    let o = suspOffset; if (!(o > -0.45)) o = -0.45; if (o > 0.32) o = 0.32;
    const y = w.baseY + o;
    if (w.steerGroup.rotation.y !== st || w.spinGroup.rotation.x !== sp || w.pivot.position.y !== y) {
      w.steerGroup.rotation.y = st; w.spinGroup.rotation.x = sp; w.pivot.position.y = y;
      this._bonesDirty = true;
    }
  }

  /** Dent the body. localPoint/localDir in car-local space (dir = push direction into the car; flipped if it points outward), strength 0..1+ */
  applyDeformation(localPoint, localDir, strength) {
    try {
      if (!CAR_PROF) return this._deform(localPoint, localDir, strength);
      const t0 = performance.now(), r = this._deform(localPoint, localDir, strength), ms = performance.now() - t0;
      if (ms > 0.8) console.log(`[carProf] dent ${this.spec.id} s=${(+strength).toFixed(2)} ${ms.toFixed(2)} ms (opaque ${this._profO.toFixed(2)} ms / ${this._profN} verts, glass ${this._profG.toFixed(2)}, rest ${(ms - this._profO - this._profG).toFixed(2)}), broken ${r ? r.length : 0}`);
      return r;
    } catch (e) { console.error('[cars] deform failed', e); return null; }
  }

  _deform(localPoint, localDir, strength, synthetic = false) {
    if (!(strength > 0.01) || !localPoint || !Number.isFinite(localPoint.x + localPoint.y + localPoint.z)) return null;
    const s = Math.min(strength, 2.5);
    const d = this.spec.dims;
    _P.copy(localPoint);
    _D.copy(localDir || _v1.set(0, 0, 0)); if (_D.lengthSq() < 1e-8) _D.set(-_P.x, 0, -_P.z);
    _D.normalize();
    if (!Number.isFinite(_D.x + _D.y + _D.z)) _D.set(-Math.sign(_P.x) || 0, 0, -Math.sign(_P.z) || -1).normalize();
    _v1.set(_P.x, _P.y - 0.2, _P.z);
    if (_D.dot(_v1) > 0) _D.negate();
    const cx = Math.abs(_P.x) / (d.width / 2), cz = Math.abs(_P.z) / (d.length / 2);
    const corner = 1 + 0.6 * Math.min(1, Math.max(0, (cx - 0.45) * 2.2)) * Math.min(1, Math.max(0, (cz - 0.55) * 2.6));
    const ends = Math.min(1, Math.max(0, (cz - 0.45) * 2.5)); // crumple zones front/rear take more
    const R = 0.3 + 0.36 * Math.min(s, 1.6);
    const amount = 0.135 * s * corner;
    const maxD = (0.2 + 0.1 * ends) * (1 + (corner - 1) * 0.5);
    this._shapeDirty = true;
    if (CAR_PROF) {
      const a = performance.now(); this._profN = this.deformO.dent(_P, _D, R, amount, maxD, s);
      const b = performance.now(); this.deformG.dent(_P, _D, R, amount, maxD, s);
      this._profO = b - a; this._profG = performance.now() - b;
    } else {
      this.deformO.dent(_P, _D, R, amount, maxD, s);
      this.deformG.dent(_P, _D, R, amount, maxD, s);
    }
    // zone credit (so update() knows the damage got a dent already)
    if (!synthetic) { const zn = cz >= cx * 0.85 ? (_P.z > 0 ? 'front' : 'rear') : (_P.x > 0 ? 'left' : 'right'); this._zoneCredit[zn] += s; }
    // part damage -> loose / pending detach
    for (const name in this.parts) {
      const p = this.parts[name];
      if (p.detached) continue;
      const dist = p.center.distanceTo(_P);
      const k = Math.max(0, 1 - dist / (p.dyn.radius + R));
      if (k <= 0) continue;
      p.damage += s * k * 0.75;
      if (!p.loose && p.damage > 0.35 && p.dyn.axis) { p.loose = true; p.vel += 2.5 * s; }
      if (p.damage > 1.1 && !p.requested) { p.requested = true; this._pendingDetach.push(name); }
    }
    let broken = null;
    // popped lamps (lens goes dark + tinkle FX position)
    if (s > 0.36) {
      let nb = 0, lb = 0; _v3.set(0, 0, 0);
      for (const l of this.lamps) {
        if (l.broken || !LAMP_KIND_BREAK[l.kind]) continue;
        if (l.center.distanceTo(_P) < R * 0.95) { this._breakLamp(l); _v3.add(l.center); nb++; lb = l.bone; }
      }
      // one glass-tinkle position per hit for all lamps it popped (FX bursts are not free)
      if (nb) (broken ||= []).push(this._worldOf(_v3.multiplyScalar(1 / nb), lb));
    }
    // glass: hard hits shatter nearby panes, medium hits crack them
    if (s > 0.25) {
      for (const p of this.panes) {
        if (p.broken || this._boneHidden(p.bone)) continue;
        const dist = p.center.distanceTo(_P);
        if (s > 0.55 && dist < p.radius * 0.55 + R * 0.6) { this._hidePane(p); (broken ||= []).push(this._worldOf(p.center, p.bone)); }
        else if (dist < p.radius + R * 0.8) this._crackPane(p, Math.min(1, p.crack + s * 0.6));
      }
    }
    return broken;
  }

  _breakLamp(l) {
    l.broken = true; this._attrDirty = true;
    const am = this.geo.attributes.aMat, col = this.geo.attributes.color;
    for (let v = l.v0; v < l.v1; v++) { am.array[v * 4 + 3] = 0; am.array[v * 4] = 90; col.array[v * 3] *= 0.25; col.array[v * 3 + 1] *= 0.25; col.array[v * 3 + 2] *= 0.25; }
    am.addUpdateRange(l.v0 * 4, (l.v1 - l.v0) * 4); am.needsUpdate = true;
    col.addUpdateRange(l.v0 * 3, (l.v1 - l.v0) * 3); col.needsUpdate = true;
    if (l.kind === 'head') for (const sp of this.flares) if (Math.sign(l.center.x) === sp.userData.side) sp.userData.broken = true;
  }

  _crackPane(p, amount) {
    if (amount <= p.crack + 0.05) return;
    p.crack = amount; this._attrDirty = true;
    const a = this.ggeo.attributes.aCrack, col = this.ggeo.attributes.color;
    for (let v = p.v0; v < p.v1; v++) { a.array[v * 3] = amount; const c = 1 - amount * 0.25; col.array[v * 3] = c; col.array[v * 3 + 1] = c; col.array[v * 3 + 2] = c; }
    a.addUpdateRange(p.v0 * 3, (p.v1 - p.v0) * 3); a.needsUpdate = true;
    col.addUpdateRange(p.v0 * 3, (p.v1 - p.v0) * 3); col.needsUpdate = true;
  }

  _hidePane(p) { p.broken = true; p.boneObj.scale.setScalar(0); this._bonesDirty = true; }

  _boneHidden(b) { for (let o = this.bones[b]; o; o = o.parent) if (o.scale.x === 0) return true; return false; }

  /** World position of a car-local point carried by bone b (current pose). */
  _worldOf(p, b) {
    this._boneRoot.updateMatrixWorld(true);
    const bone = this.bones[b];
    _m1.multiplyMatrices(bone.matrixWorld, this.skeleton.boneInverses[b]);
    this.root.updateWorldMatrix(true, false);
    return p.clone().applyMatrix4(_m1).applyMatrix4(this.root.matrixWorld);
  }

  /** Detach a named part. Returns {object (world-space, removed from the car root), halfExtents, mass} or null if already gone. */
  detachPart(name) {
    try { return this._detach(name); } catch (e) { console.error('[cars] detach failed', e); return null; }
  }

  _detach(name) {
    if (name && name.startsWith('wheel')) {
      const i = { wheelFL: 0, wheelFR: 1, wheelRL: 2, wheelRR: 3 }[name];
      const w = this.wheels[i]; if (!w || w.detached) return null;
      const res = this._extractPiece([BONE['s' + w.key], BONE['r' + w.key]], [], 'wheel:' + name);
      w.detached = true; w.pivot.scale.setScalar(0); this._bonesDirty = true;
      this.detachedParts.add(name);
      if (!res) return null;
      return { object: res.object, halfExtents: { x: this._wheelW / 2, y: this._wheelR, z: this._wheelR }, mass: 20 };
    }
    const p = this.parts[name];
    if (!p || p.detached) return null;
    const glassBones = p.tp.glassBones.filter((b) => !this._paneBrokenBone(b));
    const res = this._extractPiece([p.tp.bone], glassBones, 'part:' + name);
    p.detached = true; p.loose = false;
    p.bone.scale.setScalar(0); this._bonesDirty = true;
    this.detachedParts.add(name);
    if (!res) return null;
    return { object: res.object, halfExtents: res.half, mass: p.dyn.mass || 10 };
  }

  _paneBrokenBone(b) { const p = this.panes.find((x) => x.bone === b); return !p || p.broken; }

  /**
   * Copy the current (deformed, posed) triangles of some bones into a standalone world-space object (non-skinned meshes
   * with the car's material + glass). Cost: a copy of the part's vertex range (~0.05-0.2 ms).
   */
  _extractPiece(bones, glassBones, label) {
    this._boneRoot.updateMatrixWorld(true);
    this.root.updateWorldMatrix(true, false);
    const box = new THREE.Box3();
    const build = (src, tmpl, bonesList, isGlass) => {
      const T = this.T, G = isGlass ? T.glass : T.opaque;
      let v0 = Infinity, v1 = -1;
      for (const b of bonesList) { const r = G.boneRanges.get(b); if (r) { v0 = Math.min(v0, r[0]); v1 = Math.max(v1, r[1]); } }
      if (v1 < 0) return null;
      // triangles of these bones, near + shared sets (full detail)
      const tri = [];
      for (const b of bonesList) for (const [a, e, set] of (G.boneTris.get(b) || [])) if (set !== 'far') tri.push([a, e]);
      let ni = 0; for (const [a, e] of tri) ni += e - a;
      if (!ni) return null;
      const nv = v1 - v0;
      const A = src.attributes;
      const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3);
      const skin = G.skinIndex;
      for (let v = 0; v < nv; v++) {
        const sv = v0 + v, b = skin[sv * 4];
        _m1.multiplyMatrices(this.bones[b].matrixWorld, this.skeleton.boneInverses[b]);
        _v1.fromArray(A.position.array, sv * 3).applyMatrix4(_m1); _v1.toArray(pos, v * 3);
        _n3.getNormalMatrix(_m1);
        _v2.fromArray(A.normal.array, sv * 3).applyMatrix3(_n3).normalize(); _v2.toArray(nrm, v * 3);
        box.expandByPoint(_v1);
      }
      const idxSrc = src.index.array, idx = new (nv > 65535 ? Uint32Array : Uint16Array)(ni);
      let k = 0; for (const [a, e] of tri) for (let i = a; i < e; i++) idx[k++] = idxSrc[i] - v0;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(A.uv.array.slice(v0 * 2, v1 * 2), 2));
      g.setAttribute('color', new THREE.BufferAttribute(A.color.array.slice(v0 * 3, v1 * 3), 3));
      if (isGlass) g.setAttribute('aCrack', new THREE.BufferAttribute(A.aCrack.array.slice(v0 * 3, v1 * 3), 3));
      else {
        g.setAttribute('aMat', new THREE.BufferAttribute(A.aMat.array.slice(v0 * 4, v1 * 4), 4, true));
        g.setAttribute('aDmg', new THREE.BufferAttribute(A.aDmg.array.slice(v0, v1), 1));
      }
      // rigid skinning on the shared identity skeleton: the piece uses the exact programs the cars already compiled
      g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array(nv * 4), 4));
      const sw = new Uint8Array(nv * 4); for (let v = 0; v < nv; v++) sw[v * 4] = 255;
      g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4, true));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      return g;
    };
    const gO = build(this.geo, null, bones, false);
    const gG = glassBones.length ? build(this.ggeo, null, glassBones, true) : null;
    if (!gO && !gG) return null;
    const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const obj = new THREE.Group(); obj.name = label;
    const geos = [];
    for (const [g, mat, glass] of [[gO, this.paint, false], [gG, carGlassMaterial(), true]]) {
      if (!g) continue;
      g.translate(-center.x, -center.y, -center.z);
      g.computeBoundingSphere();
      const m = new THREE.SkinnedMesh(g, mat);
      m.bindMode = THREE.DetachedBindMode; m.bind(identitySkeleton(), ID);
      m.boundingSphere = g.boundingSphere.clone();
      m.castShadow = !glass; m.receiveShadow = !glass; if (glass) m.renderOrder = 2;
      obj.add(m); geos.push(g);
    }
    // world placement: car-local centre -> world, car orientation
    obj.position.copy(center).applyMatrix4(this.root.matrixWorld);
    this.root.matrixWorld.decompose(_v2, obj.quaternion, _v3);
    obj.userData.ownedGeometries = geos;
    obj.userData.dispose = () => { for (const g of geos) g.dispose(); };
    const half = { x: Math.max(0.03, size.x / 2), y: Math.max(0.03, size.y / 2), z: Math.max(0.03, size.z / 2) };
    return { object: obj, half };
  }

  /** Parts that took enough damage to fall off since the last call (VEHICLE may poll this and call detachPart). */
  takePendingDetach() { return this._pendingDetach.length ? this._pendingDetach.shift() : null; }

  partState(name) { const p = this.parts[name]; return p ? { damage: p.damage, loose: p.loose, detached: p.detached } : null; }

  /** Shatter glass. which = 'windshield'|'rear'|'left'|'right'|'all'. Returns world positions of panes broken now. */
  shatterGlass(which = 'all') {
    const out = [];
    try {
      for (const p of this.panes) {
        if (p.broken || (which !== 'all' && p.which !== which) || this._boneHidden(p.bone)) continue;
        out.push(this._worldOf(p.center, p.bone));
        this._hidePane(p);
      }
    } catch (e) { console.error('[cars] shatter failed', e); }
    return out;
  }

  /** 0..1 visual wear (dirt, scratches, rust, cracked windshield); smoke/fire are FX module's job. */
  setDamageLevel(level) {
    const l = Math.max(0, Math.min(1, level || 0));
    this.damageLevel = l;
    this.paint.userData.uGrime.value = l;
    if (l >= 0.45) for (const p of this.panes) if (p.which === 'windshield') this._crackPane(p, Math.max(p.crack, 0.85));
  }

  setLights({ brake = false, reverse = false, head } = {}) {
    if (head !== undefined) this.lights.head = head;
    this.lights.brake = brake; this.lights.reverse = reverse;
    const u = this.paint.userData.uLamp.value;
    u.set(this.lights.head ? 1.9 : 0.12, brake ? 4.5 : 0.9, reverse ? 2.8 : 0.0, this.lights.head ? 0.55 : 0.3);
  }

  /** Real SpotLights for the local car's headlights (expensive, off by default). */
  setHeadlightReal(on) {
    if (on && !this._spots) {
      this._spots = [];
      for (const sx of [1, -1]) {
        const o = this.headlightOffsets.find((h) => Math.sign(h.x) === sx) || new THREE.Vector3(sx * 0.6, 0, this.T.T.zF);
        const sl = new THREE.SpotLight(0xfff0d0, 40, 45, 0.5, 0.6, 1.4);
        sl.position.copy(o); sl.target.position.set(o.x * 0.6, o.y - 1.2, o.z + 20);
        this.root.add(sl, sl.target); this._spots.push(sl);
      }
    } else if (!on && this._spots) {
      for (const sl of this._spots) { this.root.remove(sl, sl.target); sl.dispose?.(); }
      this._spots = null;
    }
  }

  /**
   * Convenience for Car.ejectDriver: spawns the matching ragdoll at the seat (same character/shirt, seated pose,
   * car-collision grace period), optionally smashes the windshield, hides the seated driver.
   * Returns {ragdoll, glass: Vector3[]} or null. The caller owns the ragdoll (fixedUpdate/update/dispose).
   */
  ejectDriver(ctx, velocity = null, { shatter = true, angularVelocity = null } = {}) {
    try {
      if (!this._driverWanted) return null;
      this.root.updateMatrixWorld(true);
      const glass = shatter ? this.shatterGlass('windshield') : [];
      const p = this.root.localToWorld(this.seatOffset.clone());
      const q = this.root.getWorldQuaternion(new THREE.Quaternion());
      const ragdoll = new Ragdoll(ctx, { position: p, quaternion: q, velocity: velocity || new THREE.Vector3(), angularVelocity, variant: this.driverVariant, shirtColor: this.driverShirt, pose: 'seated', ignoreCarsFor: 0.6 });
      this.setDriverVisible(false);
      return { ragdoll, glass };
    } catch (e) { console.error('[cars] ejectDriver failed', e); return null; }
  }

  /** Show/hide the driver mesh (hidden after ejection). */
  setDriverVisible(v) { this._driverWanted = !!v; this._applyDriverVis(); }

  /** Translucent respawn-ghost look: alpha < 1 = ghost (no shadow, glass + driver hidden), 1 = normal. */
  setGhost(alpha = 1) {
    const on = alpha < 0.999;
    setCarMaterialGhost(this.paint, alpha);
    if (on !== this._ghost) {
      this._ghost = on;
      this.mesh.castShadow = !on; this.farMesh.castShadow = !on;
      this.glassMesh.visible = !on;
      this._applyDriverVis();
    }
  }

  setColor(color) {
    if (color === this.color) return;
    this.color = color;
    const t = getLiveryTexture(this.T.layout, { color, livery: this.livery, number: this.number, sponsorSeed: this.sponsorSeed });
    releaseLiveryTexture(this.paintMap);
    this.paintMap = t; this.paint.map = t; this.paint.needsUpdate = true;
  }

  /** Per-frame: loose part hinge physics, pop-ups, driver sway, zone dents, budgeted normals. car = public Car state (optional). */
  update(dt, car) {
    try { this._update(dt, car); } catch (e) { if (!this._warned) { this._warned = true; console.error('[cars] model update failed', e); } }
  }

  _update(dt, car) {
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > 0.05) dt = 0.05;
    this._frame++;
    this.deformO.frame = this.deformG.frame = this._frame;
    const q = car && car.quaternion ? car.quaternion : this.root.quaternion;
    if (!this._prevVel) { this._prevVel = new THREE.Vector3(); this._acc = new THREE.Vector3(); this._lastPos = new THREE.Vector3().copy(this.root.position); this._vel = new THREE.Vector3(); }
    if (car && car.velocity) this._vel.copy(car.velocity);
    else { this._vel.copy(this.root.position).sub(this._lastPos).divideScalar(dt); this._lastPos.copy(this.root.position); }
    _v1.copy(this._vel).sub(this._prevVel).divideScalar(dt);
    if (_v1.lengthSq() > 400 * 400) _v1.setLength(400);
    this._acc.lerp(_v1, Math.min(1, dt * 12));
    this._prevVel.copy(this._vel);
    _q1.copy(q).invert();
    _f.set(0, GRAVITY, 0).sub(this._acc).applyQuaternion(_q1);
    const speed = this._vel.length();

    for (const name in this.parts) {
      const p = this.parts[name];
      if (!p.loose || p.detached || !p.dyn.axis) continue;
      const dy = p.dyn;
      const tq = (_f.x * dy.open[0] + _f.y * dy.open[1] + _f.z * dy.open[2]) * dy.lever
        + dy.wind * speed * speed + (Math.random() - 0.5) * speed * 1.8;
      const acc = tq - 9 * (p.angle - dy.rest) - 3.2 * p.vel;
      p.vel += acc * dt;
      p.angle += p.vel * dt;
      if (p.angle < 0) { p.angle = 0; if (p.vel < 0) p.vel = -p.vel * 0.3; }
      if (p.angle > dy.max) { p.angle = dy.max; if (p.vel > 0) p.vel = -p.vel * 0.3; }
      const a = p.angle * dy.sign;
      p.bone.rotation.set(dy.axis === 'x' ? a : 0, dy.axis === 'y' ? a : 0, dy.axis === 'z' ? a : 0);
      this._bonesDirty = true;
    }
    if (this.popups) {
      const target = this.lights.head ? 1 : 0;
      const t0 = this._popT;
      this._popT += Math.sign(target - this._popT) * Math.min(Math.abs(target - this._popT), dt * 3);
      if (t0 !== this._popT || !this._popInit) {
        this._popInit = true;
        const e = this._popT * this._popT * (3 - 2 * this._popT);
        for (const pp of this.popups) pp.boneObj.position.y = this.T.bones[pp.bone].local.y + (pp.downY - pp.upY) * (1 - e);
        this._bonesDirty = true;
      }
    }
    if (this.driver && this.driver.head && this._driverHeadBase && this.driver.root.visible) {
      const h = this.driver.head, b = this._driverHeadBase;
      const lat = Math.max(-1, Math.min(1, _f.x / 12)), lon = Math.max(-1, Math.min(1, _f.z / 12));
      h.rotation.z += ((b.z - lat * 0.35) - h.rotation.z) * Math.min(1, dt * 8);
      h.rotation.x += ((b.x - lon * 0.25) - h.rotation.x) * Math.min(1, dt * 8);
    }
    if (car && car.damage) this._zoneDents(car);
    if (this.deformO.pending || this.deformO.pMax >= 0 || this.deformO.dMax >= 0) this.deformO.flush(NORMAL_BUDGET);
    if (this.deformG.pending || this.deformG.pMax >= 0) this.deformG.flush(800);
  }

  /**
   * Dents derived from the replicated zone damage: remote cars (multiplayer) never run the local impact code, and some
   * local damage has no contact point (hard landings). When a zone's damage grows by more than the dents applied in
   * that zone account for, add a deterministic dent there (position hashed from the car seed + zone + count).
   */
  _zoneDents(car) {
    const remote = car.isLocal === false;
    let budget = 1;
    for (const zn of ZONES) {
      const v = +car.damage[zn] || 0, seen = this._zoneSeen[zn];
      if (v < seen - 0.05) { this._zoneSeen[zn] = v; this._zoneCredit[zn] = 0; continue; } // repaired
      const delta = v - seen;
      if (delta < 0.035) continue;
      const credit = this._zoneCredit[zn];
      this._zoneSeen[zn] = v; this._zoneCredit[zn] = 0;
      const want = Math.min(1.5, delta * 3.2);
      const strength = remote ? want : want - credit * 1.25;
      if (strength < 0.22 || budget <= 0) continue;
      budget--;
      this._syntheticDent(zn, Math.max(0.3, strength));
    }
  }

  _syntheticDent(zn, strength) {
    const d = this.spec.dims, T = this.T.T, n = this._zoneCount[zn]++;
    const h = hashStr(this._seedStr + '|' + zn + '|' + n);
    const r1 = (h & 1023) / 1023, r2 = ((h >>> 10) & 1023) / 1023;
    const yLow = -d.wheelRadius + d.rideHeight + 0.1, yHigh = this.S.belt + 0.02;
    const y = yLow + (yHigh - yLow) * (0.25 + 0.6 * r2);
    if (zn === 'front') { _v2.set((r1 - 0.5) * d.width * 0.75, y, T.zF + 0.05); _v3.set(-(r1 - 0.5) * 0.6, -0.15, -1); }
    else if (zn === 'rear') { _v2.set((r1 - 0.5) * d.width * 0.75, y, T.zR - 0.05); _v3.set(-(r1 - 0.5) * 0.6, -0.1, 1); }
    else { const sx = zn === 'left' ? 1 : -1; _v2.set(sx * (d.width / 2 + 0.05), y, (r1 - 0.5) * d.length * 0.7); _v3.set(-sx, -0.08, (r2 - 0.5) * 0.4); }
    this._deform(_v2.clone(), _v3.clone(), strength, true);
  }

  /** Restore deformation, parts, glass, lamps, driver (array copies + one upload; no rebuild). */
  repair() {
    const T = this.T;
    // buffers are only restored (and re-uploaded) when something actually changed them: stunt attempts repair often
    if (this._shapeDirty) { this._shapeDirty = false; this.deformO.reset(); this.deformG.reset(); }
    if (this._attrDirty) {
      this._attrDirty = false;
      const A = this.geo.attributes, GA = this.ggeo.attributes;
      A.color.array.set(T.opaque.color); A.color.clearUpdateRanges(); A.color.needsUpdate = true;
      A.aMat.array.set(T.opaque.aMat); A.aMat.clearUpdateRanges(); A.aMat.needsUpdate = true;
      GA.aCrack.array.set(T.aCrack); GA.aCrack.clearUpdateRanges(); GA.aCrack.needsUpdate = true;
      GA.color.array.set(T.glass.color); GA.color.clearUpdateRanges(); GA.color.needsUpdate = true;
    }
    for (let i = 0; i < this.bones.length; i++) { const b = this.bones[i]; b.position.copy(T.bones[i].local); b.rotation.set(0, 0, 0); b.scale.set(1, 1, 1); }
    this._bonesDirty = true;
    for (const name in this.parts) {
      const p = this.parts[name];
      p.detached = false; p.loose = false; p.damage = 0; p.angle = 0; p.vel = 0; p.requested = false;
    }
    for (const w of this.wheels) { w.detached = false; }
    for (const p of this.panes) { p.broken = false; p.crack = 0; }
    for (const l of this.lamps) l.broken = false;
    for (const sp of this.flares) sp.userData.broken = false;
    this._pendingDetach.length = 0;
    this.detachedParts.clear();
    for (const zn of ZONES) { this._zoneSeen[zn] = 0; this._zoneCredit[zn] = 0; }
    this.setDamageLevel(0);
    this.setDriverVisible(true);
    if (this.popups) this._popInit = false;
  }

  dispose() {
    this.setHeadlightReal(false);
    this.fgeo.dispose(); this.geo.dispose(); this.ggeo.dispose();
    this.paint.dispose(); this.flareMat.dispose();
    try { this.skeleton.dispose(); } catch {}
    releaseLiveryTexture(this.paintMap); this.paintMap = null;
    try { this.driver?.dispose?.(); } catch {}
    this.root.removeFromParent();
  }
}
export { getCarTemplate as _getCarTemplate, BONE_NAMES };
