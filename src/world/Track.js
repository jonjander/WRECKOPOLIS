// STUB (owned by WORLD agent): builds a playable track from a TrackDef. Defines the Track contract.
//
// Contract:
//   const track = await buildTrack(def, ctx)   // ctx: {scene, physics, renderer, quality, debris}
//   track.def
//   track.environment          (from createEnvironment)
//   track.spawnPoints          [{position: Vector3, quaternion: Quaternion}] >= 24 grid slots, slot 0 = pole
//   track.checkpoints          [{position, quaternion, width, index}] ordered along the lap; index 0 = start/finish line
//   track.path                 TrackPath (centerline) — see class below. For arenas: a loop around the arena (AI wander path)
//   track.isArena              bool
//   track.bounds               {min: Vector3, max: Vector3}  (respawn if a car leaves these / falls below min.y)
//   track.getRespawn(t)        {position, quaternion} on the centerline at lap fraction t (0..1), safely above road
//   track.fixedUpdate(dt)      (props physics bookkeeping)
//   track.update(dt, camera)   (sync visual props, animate signs, environment.update)
//   track.dispose()
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { createEnvironment } from './environment.js';
import { makeRng } from '../core/rng.js';

/** Closed centerline path with arc-length parameterization. */
export class TrackPath {
  /** @param {THREE.Vector3[]} points closed loop control points @param {number|number[]} width road width (m) */
  constructor(points, width = 14) {
    this.curve = new THREE.CatmullRomCurve3(points, true, 'centripetal');
    this.length = this.curve.getLength();
    this.samples = [];
    const n = Math.max(200, Math.ceil(this.length / 2));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const p = this.curve.getPointAt(t);
      const tan = this.curve.getTangentAt(t);
      this.samples.push({ t, position: p, tangent: tan, width: Array.isArray(width) ? width[i % width.length] : width });
    }
  }
  /** {position, tangent, width, right} at lap fraction t (wraps). right = horizontal right-hand vector. */
  sample(t) {
    t = ((t % 1) + 1) % 1;
    const p = this.curve.getPointAt(t), tan = this.curve.getTangentAt(t);
    const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize(); // forward x up = right (+X = left convention)
    const i = Math.floor(t * this.samples.length) % this.samples.length;
    return { position: p, tangent: tan, width: this.samples[i].width, right };
  }
  /** Closest point on the centerline. hintT speeds up the search (local window). Returns {t, distance, position, tangent, lateral (signed, + = right of centerline)} */
  getClosest(pos, hintT = null) {
    const S = this.samples, n = S.length;
    let best = -1, bestD = Infinity;
    const scan = (i0, i1) => {
      for (let k = i0; k <= i1; k++) {
        const i = ((k % n) + n) % n;
        const p = S[i].position;
        const dx = p.x - pos.x, dy = p.y - pos.y, dz = p.z - pos.z;
        const d = dx * dx + dy * dy * 0.25 + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
    };
    if (hintT !== null) { const c = Math.floor(hintT * n); scan(c - 30, c + 30); }
    if (hintT === null || bestD > 900) scan(0, n - 1);
    // refine between neighbors
    const a = S[best], b = S[(best + 1) % n];
    const ab = new THREE.Vector3().subVectors(b.position, a.position);
    const ap = new THREE.Vector3().subVectors(pos, a.position);
    const f = THREE.MathUtils.clamp(ap.dot(ab) / Math.max(1e-6, ab.lengthSq()), 0, 1);
    const position = a.position.clone().addScaledVector(ab, f);
    const t = (a.t + f / n) % 1;
    const tangent = a.tangent;
    const right = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
    const off = new THREE.Vector3().subVectors(pos, position);
    return { t, distance: Math.sqrt(off.x * off.x + off.z * off.z), position, tangent, lateral: off.dot(right), width: a.width };
  }
}

export async function buildTrack(def, ctx) {
  const t = new Track(def, ctx);
  await t.build();
  return t;
}

class Track {
  constructor(def, ctx) {
    this.def = def; this.ctx = ctx;
    this.group = new THREE.Group();
    this.isArena = def.type === 'arena';
    this.props = [];
    this.checkpoints = [];
    this.spawnPoints = [];
  }

  async build() {
    const { scene, physics } = this.ctx;
    const rng = makeRng(this.def.seed || 1);
    this.environment = createEnvironment(scene, { theme: this.def.theme, timeOfDay: this.def.timeOfDay, quality: this.ctx.quality });
    scene.add(this.group);

    // centerline
    const pts = [];
    const N = 12;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const r = (this.isArena ? 45 : 160) + (this.isArena ? 0 : rng.range(-40, 40));
      pts.push(new THREE.Vector3(Math.cos(a) * r * 1.3, 0, Math.sin(a) * r));
    }
    const width = this.isArena ? 20 : 16;
    this.path = new TrackPath(pts, width);

    // ground
    const groundMat = new THREE.MeshStandardMaterial({ color: 0x4a5a3a, roughness: 1 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200), groundMat);
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
    this.group.add(ground);
    const gb = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const gc = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(600, 0.5, 600).setTranslation(0, -0.5, 0).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static), gb);
    physics.register(gc, { kind: 'static', material: 'concrete', surface: 'grass' });

    // road ribbon
    const S = this.path.samples, n = S.length;
    const verts = [], idx = [];
    for (let i = 0; i < n; i++) {
      const s = this.path.sample(i / n);
      const l = s.position.clone().addScaledVector(s.right, -width / 2);
      const r = s.position.clone().addScaledVector(s.right, width / 2);
      verts.push(l.x, 0.02, l.z, r.x, 0.02, r.z);
      const a = i * 2, b = ((i + 1) % n) * 2;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    rg.setIndex(idx); rg.computeVertexNormals();
    const road = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ color: 0x333338, roughness: 0.9, side: THREE.DoubleSide }));
    road.receiveShadow = true;
    this.group.add(road);

    // walls (fixed cuboids along both edges)
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x999999, roughness: 0.8 });
    const wb = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const step = 4;
    for (let i = 0; i < n; i += step) {
      const s0 = this.path.sample(i / n), s1 = this.path.sample((i + step) / n);
      for (const side of [-1, 1]) {
        const a = s0.position.clone().addScaledVector(s0.right, side * (width / 2 + 1));
        const b = s1.position.clone().addScaledVector(s1.right, side * (width / 2 + 1));
        const mid = a.clone().add(b).multiplyScalar(0.5);
        const len = a.distanceTo(b);
        const yaw = Math.atan2(b.x - a.x, b.z - a.z);
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        const c = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 1, len / 2 + 0.3).setTranslation(mid.x, 1, mid.z).setRotation(q).setFriction(0.3).setCollisionGroups(DEFAULT_GROUPS.static), wb);
        physics.register(c, { kind: 'static', material: 'concrete' });
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 2, len + 0.6), wallMat);
        m.position.set(mid.x, 1, mid.z); m.quaternion.copy(q); m.castShadow = true; m.receiveShadow = true;
        this.group.add(m);
      }
    }

    // checkpoints (every ~1/16 of the lap)
    const CP = this.isArena ? 4 : 16;
    for (let i = 0; i < CP; i++) {
      const s = this.path.sample(i / CP);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.tangent.clone().setY(0).normalize());
      this.checkpoints.push({ position: s.position.clone(), quaternion: q, width: width + 4, index: i, t: i / CP });
    }

    // grid: 2 columns, staggered, behind the line
    for (let i = 0; i < 24; i++) {
      const back = 8 + i * 5;
      const tt = 1 - back / this.path.length;
      const s = this.path.sample(tt);
      const lateral = (i % 2 === 0 ? -1 : 1) * width * 0.22;
      const pos = s.position.clone().addScaledVector(s.right, lateral); pos.y = 1.0;
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.tangent.clone().setY(0).normalize());
      this.spawnPoints.push({ position: pos, quaternion: q });
    }

    // a few dynamic boxes as placeholder props
    const boxMat = new THREE.MeshStandardMaterial({ color: 0xc08040 });
    for (let i = 0; i < 40; i++) {
      const s = this.path.sample(rng.next());
      const pos = s.position.clone().addScaledVector(s.right, rng.sign() * rng.range(2, width / 2 - 1));
      const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, 0.5, pos.z).setCanSleep(true));
      const col = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5).setMass(30).setCollisionGroups(DEFAULT_GROUPS.prop), body);
      body.sleep();
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), boxMat);
      mesh.castShadow = true;
      this.group.add(mesh);
      const prop = { body, mesh, kind: 'crate' };
      physics.register(col, { kind: 'prop', ref: prop, material: 'wood' });
      this.props.push(prop);
    }

    this.bounds = { min: new THREE.Vector3(-600, -20, -600), max: new THREE.Vector3(600, 300, 600) };
  }

  getRespawn(t) {
    const s = this.path.sample(t);
    const pos = s.position.clone(); pos.y += 1.2;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.tangent.clone().setY(0).normalize());
    return { position: pos, quaternion: q };
  }

  fixedUpdate(dt) {}

  update(dt, camera) {
    for (const p of this.props) {
      if (p.body.isSleeping()) continue;
      const t = p.body.translation(), r = p.body.rotation();
      p.mesh.position.set(t.x, t.y, t.z); p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
    // first frame: place sleeping props
    if (!this._placed) {
      this._placed = true;
      for (const p of this.props) { const t = p.body.translation(); p.mesh.position.set(t.x, t.y, t.z); }
    }
    this.environment.update(dt, camera);
  }

  dispose() {
    this.ctx.scene.remove(this.group);
    this.environment.dispose();
    this.group.traverse((o) => { o.geometry?.dispose?.(); });
  }
}
