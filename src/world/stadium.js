// WORLD: stunt stadium for MODES (long jump, ragdoll toss, bowling, stone skipping...).
//
//   const st = await buildStuntStadium(ctx, { seed, timeOfDay = 'day', variant })   // variant: undefined | 'water'
//   st.group, st.environment, st.start {position, quaternion}, st.runwayLength,
//   st.rampTop {position, direction}, st.landing {origin: Vector3, direction: Vector3, width, length},
//   st.isInWater(pos) (variant 'water'), st.waterLevel, st.lake {center, radiusX, radiusZ}|null, st.groundY (0),
//   st.water {level, s0, s1, halfWidth}|null (s0/s1 along landing.direction from landing.origin),
//   st.groundHeightAt(x, z), st.props (PropSystem — empty, MODES may add props before calling st.props.finalize? no: already finalized),
//   st.update(dt, camera), st.fixedUpdate(dt), st.dispose()
// Layout (world space): runway along +Z starting on an elevated start tower at z≈0 (y=22), descends to ground, kicker ramp lip at
// z = rampTop.position.z (≈330), landing field from there on (+Z), 260 m long x 130 m wide with distance lines every 10 m.
// Water variant: a lake (sensor collider userData {kind:'trigger', water:true, surface:'water'}) covers most of the landing field;
// its surface is at st.waterLevel; the lake bed is solid sand 2.5 m below.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../physics/physics.js';
import { createEnvironment } from './environment.js';
import { getTex } from './textures.js';
import { MeshBuilder, BuilderSet, col, shade } from './geom.js';
import { addBillboard } from './buildings.js';
import { atlasCount } from './textures.js';
import { makeRng } from '../core/rng.js';
import { PropSystem } from './props.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

function numbersTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 1024, 512);
  for (let i = 0; i < 32; i++) {
    const x = (i % 4) * 256, y = Math.floor(i / 4) * 64;
    const txt = String((i + 1) * 10);
    g.font = 'bold 58px Impact, Arial Black, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 8; g.strokeStyle = 'rgba(30,30,40,0.9)';
    g.strokeText(txt + 'm', x + 128, y + 34);
    g.fillStyle = i % 5 === 4 ? '#ffd21a' : '#ffffff';
    g.fillText(txt + 'm', x + 128, y + 34);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export async function buildStuntStadium(ctx, { seed = 1, timeOfDay = 'day', variant } = {}) {
  const { scene, physics } = ctx;
  const rng = makeRng((seed | 0) + 5150);
  const group = new THREE.Group(); group.name = 'stuntStadium';
  scene.add(group);
  const environment = createEnvironment(scene, { theme: 'stadium', timeOfDay, renderer: ctx.renderer, quality: ctx.quality, seed });
  const sets = new BuilderSet();
  const staticBody = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const host = {
    sets, ctx,
    _staticBox(x, y, z, hx, hy, hz, yaw = 0, material = 'concrete', surface) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      const cd = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.4).setCollisionGroups(DEFAULT_GROUPS.static);
      const c = physics.world.createCollider(cd, staticBody);
      physics.register(c, { kind: 'static', material, surface });
      return c;
    },
  };
  const trimesh = (b, surface, friction = 1.0, material = 'concrete') => {
    const cd = RAPIER.ColliderDesc.trimesh(new Float32Array(b.pos), new Uint32Array(b.idx)).setFriction(friction).setCollisionGroups(DEFAULT_GROUPS.static);
    physics.register(physics.world.createCollider(cd, staticBody), { kind: 'static', material, surface });
  };
  const std = (o) => new THREE.MeshStandardMaterial({ roughness: 0.85, ...o });
  const numTex = numbersTexture();
  const materials = {
    road: std({ map: getTex('road') }), flat: std({ vertexColors: true, roughness: 0.7 }), metal: std({ vertexColors: true, roughness: 0.4, metalness: 0.5 }),
    terrain: std({ map: getTex('terrain_detail'), vertexColors: true, roughness: 1 }), sponsors: std({ map: getTex('sponsors'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('sponsors'), emissiveIntensity: 0.15 }),
    hazard: std({ map: getTex('hazard'), vertexColors: true, side: THREE.DoubleSide }), wood: std({ map: getTex('wood'), vertexColors: true, side: THREE.DoubleSide }),
    crowd: std({ map: getTex('crowd'), vertexColors: true, alphaTest: 0.3, side: THREE.DoubleSide }),
    billboard: std({ map: getTex('billboards'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('billboards'), emissiveIntensity: 0.18 }),
    banner: std({ map: getTex('banner'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('banner'), emissiveIntensity: 0.25, side: THREE.DoubleSide }),
    numbers: std({ map: numTex, transparent: true, alphaTest: 0.2, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    lines: std({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    water: std({ map: getTex('water'), vertexColors: true, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.88 }),
    neon: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    leaves: std({ vertexColors: true }),
  };
  const fl = sets.get('flat'), met = sets.get('metal');
  // ---------------------------------------------------------------- runway profile
  const RW = 16, hw = RW / 2;
  const TOWER_Y = 22, Z_TOWER_END = 70, Z_GROUND = 220, Z_RAMP0 = 312, RAMP_LEN = 20, RAMP_H = 6.0;
  const Z_LIP = Z_RAMP0 + RAMP_LEN;
  const profile = (z) => {
    if (z <= Z_TOWER_END) return TOWER_Y;
    if (z <= Z_GROUND) { const f = (z - Z_TOWER_END) / (Z_GROUND - Z_TOWER_END); return 0.06 + (TOWER_Y - 0.06) * (0.5 + 0.5 * Math.cos(Math.PI * f)); }
    if (z <= Z_RAMP0) return 0.06;
    if (z <= Z_LIP) { const f = (z - Z_RAMP0) / RAMP_LEN; return 0.06 + RAMP_H * (f * f * 0.35 + f * 0.65); }
    return 0;
  };
  const road = sets.get('road');
  const phys = new MeshBuilder();
  const zs = [];
  for (let z = -6; z <= Z_LIP; z += 2) zs.push(z);
  if (zs[zs.length - 1] !== Z_LIP) zs.push(Z_LIP);
  for (let k = 0; k < zs.length - 1; k++) {
    const za = zs[k], zb = zs[k + 1], ya = profile(za), yb = profile(zb);
    const onRamp = za >= Z_RAMP0;
    const tgt = onRamp ? sets.get('wood') : road;
    tgt.quad(V(hw, ya, za), V(-hw, ya, za), V(-hw, yb, zb), V(hw, yb, zb), onRamp ? [0, za / 2, RW / 2, zb / 2] : [0, za / 16, 1, zb / 16], onRamp ? col(0xf0d8b0) : [1, 1, 1]);
    if (!onRamp) { const u = road.uv.length - 8; road.uv[u] = 1; road.uv[u + 1] = za / 16; road.uv[u + 2] = 0; road.uv[u + 3] = za / 16; road.uv[u + 4] = 0; road.uv[u + 5] = zb / 16; road.uv[u + 6] = 1; road.uv[u + 7] = zb / 16; }
    // side skirts / ramp sides
    const sk = onRamp ? sets.get('hazard') : fl;
    const scol = onRamp ? [1, 1, 1] : col(0xd8d4cc);
    sk.quad(V(hw, -1, za), V(hw, -1, zb), V(hw, yb, zb), V(hw, ya, za), [za / 2, 0, zb / 2, 1], scol);
    sk.quad(V(-hw, -1, zb), V(-hw, -1, za), V(-hw, ya, za), V(-hw, yb, zb), [za / 2, 0, zb / 2, 1], scol);
    const b = phys.pos.length / 3;
    phys.pos.push(hw, ya, za, -hw, ya, za, -hw, yb, zb, hw, yb, zb);
    phys.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
    // guard walls along the runway (not on the ramp)
    if (!onRamp && za < Z_RAMP0 - 4) {
      for (const sg of [-1, 1]) {
        const x = sg * (hw + 0.4);
        const sp = sets.get('sponsors');
        const q = sg < 0 ? [V(x, ya, za), V(x, yb, zb), V(x, yb + 1.1, zb), V(x, ya + 1.1, za)] : [V(x, yb, zb), V(x, ya, za), V(x, ya + 1.1, za), V(x, yb + 1.1, zb)];
        sp.quad(q[0], q[1], q[2], q[3], [za / 16, 0, zb / 16, 1], [1, 1, 1]);
        fl.quad(V(x - sg * 0.0, ya + 1.1, za), V(x, yb + 1.1, zb), V(x + sg * 0.5, yb + 1.1, zb), V(x + sg * 0.5, ya + 1.1, za), null, col(0xe8e4dc));
      }
    }
  }
  // ramp front face at the lip
  sets.get('hazard').quad(V(-hw, -1, Z_LIP), V(hw, -1, Z_LIP), V(hw, RAMP_H, Z_LIP), V(-hw, RAMP_H, Z_LIP), [0, 0, RW / 2, 3], [1, 1, 1]);
  { const b = phys.pos.length / 3; phys.pos.push(-hw, -1, Z_LIP, hw, -1, Z_LIP, hw, RAMP_H, Z_LIP, -hw, RAMP_H, Z_LIP); phys.idx.push(b, b + 1, b + 2, b, b + 2, b + 3); }
  trimesh(phys, 'asphalt', 1.0);
  for (const sg of [-1, 1]) {
    for (let z = 0; z < Z_RAMP0 - 4; z += 8) {
      const y = (profile(z) + profile(z + 8)) / 2;
      const ang = Math.atan2(profile(z + 8) - profile(z), 8);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-ang, 0, 0));
      const cd = RAPIER.ColliderDesc.cuboid(0.4, 1.5, 4.3).setTranslation(sg * (hw + 0.4), y + 1, z + 4).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCollisionGroups(DEFAULT_GROUPS.static).setFriction(0.3);
      physics.register(physics.world.createCollider(cd, staticBody), { kind: 'static', material: 'concrete' });
    }
  }
  // tower structure under the elevated part + back wall
  for (let z = 0; z < Z_GROUND - 10; z += 12) {
    const y = profile(z);
    if (y < 2) continue;
    for (const sg of [-1, 1]) met.box(sg * (hw - 1), y / 2 - 0.5, z, 1.0, y, 1.0, 0, { color: col(0xe8e8ec) });
    met.box(0, y - 1.2, z, RW, 0.6, 0.6, 0, { color: col(0xc8ccd2) });
  }
  fl.box(0, TOWER_Y + 2, -7, RW + 2, 4, 1, 0, { color: col(0xe0281e) });
  host._staticBox(0, TOWER_Y + 2, -7, hw + 1, 2.5, 0.5);
  sets.get('banner').quad(V(-hw, TOWER_Y + 7, 6), V(hw, TOWER_Y + 7, 6), V(hw, TOWER_Y + 9.2, 6), V(-hw, TOWER_Y + 9.2, 6), [0, 0, 1, 1], [1, 1, 1]);
  for (const sg of [-1, 1]) met.box(sg * (hw + 0.6), TOWER_Y + 4.6, 6, 0.5, 9.2, 0.5, 0, { color: col(0xe8e8ec) });
  // ---------------------------------------------------------------- landing field
  const FIELD_W = 130, FIELD_L = 270;
  const lakeOn = variant === 'water';
  const lake = lakeOn ? { center: V(0, 0, Z_LIP + 120), radiusX: 46, radiusZ: 105 } : null;
  const waterLevel = lakeOn ? -0.25 : null;
  const inLake = (x, z) => lake && ((x - lake.center.x) / lake.radiusX) ** 2 + ((z - lake.center.z) / lake.radiusZ) ** 2 < 1;
  const terrain = sets.get('terrain');
  const G = 700;

  // field stripes (mowed grass look)
  for (let k = 0; k < FIELD_L / 10; k++) {
    const z0 = Z_LIP + k * 10, z1 = z0 + 10;
    const sc = k % 2 ? col(0x6cc04a) : col(0x84d05a);
    const strip = (xa, xb) => sets.get('lines').quad(V(xa, 0.01, z0), V(xa, 0.01, z1), V(xb, 0.01, z1), V(xb, 0.01, z0), null, sc, V(0, 1, 0));
    if (lake && z1 > lake.center.z - lake.radiusZ - 6 && z0 < lake.center.z + lake.radiusZ + 6) { strip(-FIELD_W / 2, lake.center.x - lake.radiusX - 6); strip(lake.center.x + lake.radiusX + 6, FIELD_W / 2); } else strip(-FIELD_W / 2, FIELD_W / 2);
  }
  // distance lines every 10 m + numbers
  const lines = sets.get('lines'), nums = sets.get('numbers');
  for (let k = 1; k <= 26; k++) {
    const z = Z_LIP + k * 10;
    const w = k % 5 === 0 ? 0.9 : 0.45;
    const lc = k % 5 === 0 ? col(0xffd21a) : col(0xffffff);
    if (!lakeOn || !inLake(0, z)) lines.quad(V(-FIELD_W / 2, 0.02, z - w / 2), V(-FIELD_W / 2, 0.02, z + w / 2), V(FIELD_W / 2, 0.02, z + w / 2), V(FIELD_W / 2, 0.02, z - w / 2), null, lc, V(0, 1, 0));
    else for (const sg of [-1, 1]) lines.quad(V(sg < 0 ? -FIELD_W / 2 : lake.radiusX + 2, 0.02, z - w / 2), V(sg < 0 ? -FIELD_W / 2 : lake.radiusX + 2, 0.02, z + w / 2), V(sg < 0 ? -lake.radiusX - 2 : FIELD_W / 2, 0.02, z + w / 2), V(sg < 0 ? -lake.radiusX - 2 : FIELD_W / 2, 0.02, z - w / 2), null, lc, V(0, 1, 0));
    // numbers on both sides of the field, reading from the runway
    const i = k - 1;
    const u0 = (i % 4) * 0.25, v1 = 1 - Math.floor(i / 4) * 0.125, v0 = v1 - 0.125;
    for (const x of lakeOn ? [-FIELD_W / 2 + 6, FIELD_W / 2 - 6] : [-FIELD_W / 2 + 10, FIELD_W / 2 - 10]) {
      const W2 = lakeOn ? 5 : 7, H2 = lakeOn ? 2.5 : 3.5;
      nums.quad(V(x + W2, 0.03, z + 0.8), V(x - W2, 0.03, z + 0.8), V(x - W2, 0.03, z + 0.8 + H2), V(x + W2, 0.03, z + 0.8 + H2), [u0, v0, u0 + 0.25, v1], [1, 1, 1], V(0, 1, 0));
    }
  }
  // field boundary: tire walls (static) + sponsor boards
  const sp = sets.get('sponsors');
  for (const sg of [-1, 1]) {
    const x = sg * (FIELD_W / 2 + 2);
    const q = sg < 0 ? [V(x, 0, Z_LIP - 20), V(x, 0, Z_LIP + FIELD_L), V(x, 1.4, Z_LIP + FIELD_L), V(x, 1.4, Z_LIP - 20)] : [V(x, 0, Z_LIP + FIELD_L), V(x, 0, Z_LIP - 20), V(x, 1.4, Z_LIP - 20), V(x, 1.4, Z_LIP + FIELD_L)];
    sp.quad(q[0], q[1], q[2], q[3], [0, 0, (FIELD_L + 20) / 16, 1], [1, 1, 1]);
    host._staticBox(x + sg * 0.3, 1, Z_LIP + FIELD_L / 2 - 10, 0.3, 1.5, FIELD_L / 2 + 10);
  }
  { const z = Z_LIP + FIELD_L + 2; sp.quad(V(FIELD_W / 2, 0, z), V(-FIELD_W / 2, 0, z), V(-FIELD_W / 2, 1.4, z), V(FIELD_W / 2, 1.4, z), [0, 0, FIELD_W / 16, 1], [1, 1, 1]); host._staticBox(0, 1, z + 0.3, FIELD_W / 2 + 2, 1.5, 0.3); }
  // ground collider
  {
    const gcol = col(0x74c050);
    const groundBox = (x0, z0, x1, z1) => {
      terrain.quad(V(x0, 0, z0), V(x0, 0, z1), V(x1, 0, z1), V(x1, 0, z0), [x0 / 3, z0 / 3, x1 / 3, z1 / 3], gcol, V(0, 1, 0));
      const cd = RAPIER.ColliderDesc.cuboid((x1 - x0) / 2, 0.5, (z1 - z0) / 2).setTranslation((x0 + x1) / 2, -0.5, (z0 + z1) / 2).setFriction(0.9).setCollisionGroups(DEFAULT_GROUPS.static);
      physics.register(physics.world.createCollider(cd, staticBody), { kind: 'static', material: 'concrete', surface: 'grass' });
    };
    const Z0 = -G + 200, Z1 = G + 200;
    if (!lakeOn) groundBox(-G, Z0, G, Z1);
    else {
      const c0 = lake.center, rx = lake.radiusX + 6, rz = lake.radiusZ + 6;
      const lx0 = c0.x - rx, lx1 = c0.x + rx, lz0 = c0.z - rz, lz1 = c0.z + rz;
      groundBox(-G, Z0, lx0, Z1); groundBox(lx1, Z0, G, Z1); groundBox(lx0, Z0, lx1, lz0); groundBox(lx0, lz1, lx1, Z1);
      // sunken lake bowl grid (visual + collider)
      const step = 3, nxg = Math.ceil((lx1 - lx0) / step), nzg = Math.ceil((lz1 - lz0) / step);
      const hAt = (x, z) => { const e = Math.sqrt(((x - c0.x) / lake.radiusX) ** 2 + ((z - c0.z) / lake.radiusZ) ** 2); return e < 0.88 ? -2.5 : e < 1.02 ? -2.5 * (1 - (e - 0.88) / 0.14) : 0; };
      const bowl = new MeshBuilder();
      for (let gz = 0; gz < nzg; gz++) for (let gx = 0; gx < nxg; gx++) {
        const xa = lx0 + gx * step, xb = Math.min(lx1, xa + step), za = lz0 + gz * step, zb = Math.min(lz1, za + step);
        const pa = V(xa, hAt(xa, za), za), pb = V(xa, hAt(xa, zb), zb), pc = V(xb, hAt(xb, zb), zb), pd = V(xb, hAt(xb, za), za);
        const wet = pa.y < -0.05 || pc.y < -0.05;
        terrain.quad(pa, pb, pc, pd, [xa / 3, za / 3, xb / 3, zb / 3], wet ? col(0xc0a870) : gcol);
        const k = bowl.pos.length / 3;
        bowl.pos.push(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z, pc.x, pc.y, pc.z, pd.x, pd.y, pd.z);
        bowl.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
      }
      trimesh(bowl, 'sand', 0.8);
    }
  }
  // lake
  let waterSensor = null;
  if (lakeOn) {
    const wb = sets.get('water');
    const seg = 40;
    const c0 = lake.center;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const p0 = V(c0.x + Math.cos(a0) * lake.radiusX, waterLevel, c0.z + Math.sin(a0) * lake.radiusZ), p1 = V(c0.x + Math.cos(a1) * lake.radiusX, waterLevel, c0.z + Math.sin(a1) * lake.radiusZ);
      wb.quad(V(c0.x, waterLevel, c0.z), V(c0.x, waterLevel, c0.z), p1, p0, [c0.x / 10, c0.z / 10, p1.x / 10, p1.z / 10], [1, 1, 1], V(0, 1, 0));
      // sandy shore ring
      const s0 = V(c0.x + Math.cos(a0) * (lake.radiusX + 3), 0.015, c0.z + Math.sin(a0) * (lake.radiusZ + 3)), s1 = V(c0.x + Math.cos(a1) * (lake.radiusX + 3), 0.015, c0.z + Math.sin(a1) * (lake.radiusZ + 3));
      lines.quad(V(p0.x, 0.016, p0.z), V(p1.x, 0.016, p1.z), s1, s0, null, col(0xc8a868), V(0, 1, 0));
    }
    // fix water uvs planar
    for (let k = 0; k < wb.pos.length / 3; k++) { wb.uv[k * 2] = wb.pos[k * 3] / 12; wb.uv[k * 2 + 1] = wb.pos[k * 3 + 2] / 12; }
    // sensor volume (cuboid approx of the ellipse interior)
    const cd = RAPIER.ColliderDesc.cuboid(lake.radiusX * 0.92, 1.5, lake.radiusZ * 0.92).setTranslation(c0.x, waterLevel - 1.4, c0.z).setSensor(true).setCollisionGroups(DEFAULT_GROUPS.trigger)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    waterSensor = physics.world.createCollider(cd, staticBody);
    physics.register(waterSensor, { kind: 'trigger', water: true, surface: 'water', material: 'water' });
  }
  // ---------------------------------------------------------------- grandstands, flags, floodlights, billboards
  const crowd = sets.get('crowd');
  for (const sg of [-1, 1]) {
    const x0 = sg * (FIELD_W / 2 + 8);
    for (let seg = 0; seg < 6; seg++) {
      const z0 = Z_LIP - 30 + seg * 44, z1 = z0 + 38;
      for (let tier = 0; tier < 8; tier++) {
        const x = x0 + sg * tier * 1.6, y = tier * 1.2;
        const tq = sg < 0 ? [V(x, y + 1.2, z0), V(x, y + 1.2, z1), V(x - 1.6, y + 1.2, z1), V(x - 1.6, y + 1.2, z0)] : [V(x, y + 1.2, z1), V(x, y + 1.2, z0), V(x + 1.6, y + 1.2, z0), V(x + 1.6, y + 1.2, z1)];
        fl.quad(tq[3], tq[2], tq[1], tq[0], null, col(tier % 2 ? 0x3a6ad8 : 0xe0281e));
        crowd.quad(V(x, y, z0), V(x, y, z1), V(x, y + 1.25, z1), V(x, y + 1.25, z0), [0, 0, 38 / 6, 1], [1, 1, 1]);
      }
      const xb = x0 + sg * 8 * 1.6;
      fl.box(xb + sg * 0.3, 5.5, (z0 + z1) / 2, 0.6, 11, 38, 0, { color: col(0xd8d4cc) });
      // roof
      fl.box(x0 + sg * 6.5, 13, (z0 + z1) / 2, 15, 0.5, 39, sg * 0.0, { color: col(seg % 2 ? 0xf4f4f4 : 0xffd21a) });
      for (const z of [z0 + 1, z1 - 1]) met.box(xb, 6.5, z, 0.4, 13, 0.4, 0, { color: col(0xe0e0e0) });
      // flags
      for (let f = 0; f < 3; f++) {
        const z = z0 + 6 + f * 13;
        met.box(x0 + sg * 6.5, 15, z, 0.1, 4, 0.1, 0, { color: col(0xe8e8e8) });
        fl.box(x0 + sg * 6.5, 16.4, z + 0.8, 0.05, 1.0, 1.6, 0, { color: col(rng.pick([0xff2a2a, 0xffd21a, 0x2a8aff, 0x2ad06a, 0xff7a1a, 0xc02ad0])) });
      }
    }
    // floodlights
    for (let k = 0; k < 4; k++) {
      const z = Z_LIP - 40 + k * 90, x = sg * (FIELD_W / 2 + 30);
      met.box(x, 17, z, 1.0, 34, 1.0, 0, { color: col(0xb8bec6) });
      met.box(x, 34.5, z, 1, 3, 7, 0, { color: col(0x50565e) });
      sets.get('neon').box(x - sg * 0.55, 34.5, z, 0.1, 2.6, 6.6, 0, { color: col(0xfffbe8) });
    }
  }
  // billboards along the runway and at the far end
  const nb = atlasCount('billboards');
  for (let k = 0; k < 6; k++) {
    const sg = k % 2 ? 1 : -1;
    const z = 40 + k * 45;
    addBillboard(host, V(sg * 22, 0, z), sg < 0 ? Math.PI / 2 : -Math.PI / 2, k % nb, 14, Math.max(4, profile(z) + 2));
  }
  for (let k = 0; k < 3; k++) addBillboard(host, V(-40 + k * 40, 0, Z_LIP + FIELD_L + 20), Math.PI, (k + 3) % nb, 18, 4);
  // trees around
  const lv = sets.get('leaves');
  for (let k = 0; k < 120; k++) {
    const x = rng.range(-300, 300), z = rng.range(-150, 700);
    if (Math.abs(x) < FIELD_W / 2 + 45 && z > -20 && z < Z_LIP + FIELD_L + 40) continue;
    const h = rng.range(2.5, 4);
    fl.cylinder(x, 0, z, 0.2, 0.3, h, 6, col(0x7a5030));
    lv.sphere(x, h + 1.8, z, rng.range(2, 3.2), col(rng.pick([0x48b83c, 0x5ac848, 0x3aa83a])), 7, 5);
  }
  sets.buildInto(group, materials, { shadowless: ['terrain', 'lines', 'numbers', 'water', 'road'] });
  const props = new PropSystem(ctx);
  props.finalize(group);
  group.updateMatrixWorld(true);

  const rampDir = V(0, Math.sin(Math.atan2(RAMP_H * (0.35 * 2 + 0.65), RAMP_LEN)), Math.cos(Math.atan2(RAMP_H * (0.35 * 2 + 0.65), RAMP_LEN))).normalize();
  let animT = 0;
  const st = {
    group, environment, props,
    start: { position: V(0, TOWER_Y + 0.9, 8), quaternion: new THREE.Quaternion() },
    runwayLength: Z_LIP - 8,
    rampTop: { position: V(0, RAMP_H, Z_LIP), direction: rampDir },
    landing: { origin: V(0, 0, Z_LIP), direction: V(0, 0, 1), width: FIELD_W, length: FIELD_L },
    lake, waterLevel, groundY: 0,
    // MODES-compatible lake description: s0/s1 = distance range along landing.direction from landing.origin, halfWidth = lateral half extent
    water: lake ? { level: waterLevel, s0: lake.center.z - lake.radiusZ - Z_LIP, s1: lake.center.z + lake.radiusZ - Z_LIP, halfWidth: lake.radiusX } : null,
    isInWater(pos) { return !!(lake && pos && pos.y < waterLevel + 0.2 && inLake(pos.x, pos.z)); },
    groundHeightAt(x, z) { if (Math.abs(x) <= hw && z >= -6 && z <= Z_LIP) return profile(z); if (inLake(x, z)) return -2.5; return 0; },
    bounds: { min: V(-400, -30, -200), max: V(400, 300, 900) },
    fixedUpdate(dt) { try { props.fixedUpdate(dt); } catch (e) { console.error(e); } },
    update(dt, camera) {
      try {
        animT += dt;
        const w = materials.water.map; if (w) { w.offset.x = (animT * 0.012) % 1; w.offset.y = (animT * 0.007) % 1; }
        const c = materials.crowd.map; if (c) c.offset.y = (Math.floor(animT * 5) % 2) * 0.012;
        props.update(dt, camera); environment.update(dt, camera);
      } catch (e) { console.error('[stadium] update', e); }
    },
    dispose() {
      try { props.dispose(); } catch (e) { console.error(e); }
      try { physics.removeBody(staticBody); } catch {}
      scene.remove(group);
      group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      for (const m of Object.values(materials)) m.dispose();
      numTex.dispose();
      environment.dispose();
    },
  };
  return st;
}
