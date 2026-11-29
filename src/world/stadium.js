// WORLD: stunt stadium for MODES (long jump, ragdoll toss, bowling, stone skipping...).
//
//   const st = await buildStuntStadium(ctx, { seed, timeOfDay = 'day', variant, runway })   // variant: undefined | 'water'
//                     runway: null | {kind:'scurve', amp (6..18 m), dir (+1|-1)}  (FIX-STUNTFLOW; anything else = straight)
//   st.runway {kind, halfWidth, amp, sStart, curve, center(s), height(s)} — the run-up as built, in the landing frame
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

export async function buildStuntStadium(ctx, { seed = 1, timeOfDay = 'day', variant, runway = null } = {}) {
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
  // FIX-STUNTFLOW runway variants: runway {kind:'scurve', amp, dir} bends the run-up between Z_S0 and Z_S1 (centreline
  // x = cx(z): a left lobe then a right lobe, zero slope at both ends). The last ~95 m (eject zone + kicker) always stay
  // straight. Road, skirts, guard walls (+ colliders), tower supports, bunting and billboards all follow cx(z).
  const S_ON = !!(runway && runway.kind === 'scurve');
  const Z_S0 = 44, Z_S1 = 236;
  const S_AMP = S_ON ? Math.max(6, Math.min(18, +runway.amp || 14)) * (runway.dir < 0 ? -1 : 1) : 0;
  const sShape = (u) => 2 * Math.sin(Math.PI * u) ** 2 * Math.cos(Math.PI * u) / 0.7698;
  const cx = (z) => (S_ON && z > Z_S0 && z < Z_S1 ? S_AMP * sShape((z - Z_S0) / (Z_S1 - Z_S0)) : 0);
  const cxd = (z) => cx(z + 0.5) - cx(z - 0.5);
  const edge = (z, off, y) => { const d = cxd(z), l = Math.hypot(1, d); return V(cx(z) + off / l, y, z - off * d / l); }; // off > 0 = +x side
  const road = sets.get('road');
  const phys = new MeshBuilder();
  const zs = [];
  for (let z = -6; z <= Z_LIP; z += 2) zs.push(z);
  if (zs[zs.length - 1] !== Z_LIP) zs.push(Z_LIP);
  for (let k = 0; k < zs.length - 1; k++) {
    const za = zs[k], zb = zs[k + 1], ya = profile(za), yb = profile(zb);
    const onRamp = za >= Z_RAMP0;
    const tgt = onRamp ? sets.get('wood') : road;
    const La = edge(za, hw, ya), Ra = edge(za, -hw, ya), Lb = edge(zb, hw, yb), Rb = edge(zb, -hw, yb);
    tgt.quad(La, Ra, Rb, Lb, onRamp ? [0, za / 2, RW / 2, zb / 2] : [0, za / 16, 1, zb / 16], onRamp ? col(0xf0d8b0) : [1, 1, 1]);
    if (!onRamp) { const u = road.uv.length - 8; road.uv[u] = 1; road.uv[u + 1] = za / 16; road.uv[u + 2] = 0; road.uv[u + 3] = za / 16; road.uv[u + 4] = 0; road.uv[u + 5] = zb / 16; road.uv[u + 6] = 1; road.uv[u + 7] = zb / 16; }
    // side skirts / ramp sides
    const sk = onRamp ? sets.get('hazard') : fl;
    const scol = onRamp ? [1, 1, 1] : col(0xd8d4cc);
    sk.quad(edge(za, hw, -1), edge(zb, hw, -1), Lb, La, [za / 2, 0, zb / 2, 1], scol);
    sk.quad(edge(zb, -hw, -1), edge(za, -hw, -1), Ra, Rb, [za / 2, 0, zb / 2, 1], scol);
    const b = phys.pos.length / 3;
    phys.pos.push(La.x, La.y, La.z, Ra.x, Ra.y, Ra.z, Rb.x, Rb.y, Rb.z, Lb.x, Lb.y, Lb.z);
    phys.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
    // guard walls along the runway (not on the ramp)
    if (!onRamp && za < Z_RAMP0 - 4) {
      for (const sg of [-1, 1]) {
        const off = sg * (hw + 0.4);
        const sp = sets.get('sponsors');
        const A = edge(za, off, ya), B = edge(zb, off, yb), A1 = edge(za, off, ya + 1.1), B1 = edge(zb, off, yb + 1.1);
        const q = sg < 0 ? [A, B, B1, A1] : [B, A, A1, B1];
        sp.quad(q[0], q[1], q[2], q[3], [za / 16, 0, zb / 16, 1], [1, 1, 1]);
        fl.quad(A1, B1, edge(zb, off + sg * 0.5, yb + 1.1), edge(za, off + sg * 0.5, ya + 1.1), null, col(0xe8e4dc));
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
      const ang = Math.atan2(profile(z + 8) - profile(z), 8), d = cxd(z + 4);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-ang, Math.atan(d), 0, 'YXZ'));
      const wp = edge(z + 4, sg * (hw + 0.4), y + 1);
      const cd = RAPIER.ColliderDesc.cuboid(0.4, 1.5, 4.3 * Math.hypot(1, d)).setTranslation(wp.x, wp.y, wp.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCollisionGroups(DEFAULT_GROUPS.static).setFriction(0.3);
      physics.register(physics.world.createCollider(cd, staticBody), { kind: 'static', material: 'concrete' });
    }
  }
  // tower structure under the elevated part + back wall
  for (let z = 0; z < Z_GROUND - 10; z += 12) {
    const y = profile(z);
    if (y < 2) continue;
    for (const sg of [-1, 1]) { const p = edge(z, sg * (hw - 1), 0); met.box(p.x, y / 2 - 0.5, p.z, 1.0, y, 1.0, 0, { color: col(0xe8e8ec) }); }
    met.box(cx(z), y - 1.2, z, RW, 0.6, 0.6, Math.atan(cxd(z)), { color: col(0xc8ccd2) });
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
    addBillboard(host, V(sg * 22 + cx(z), 0, z), sg < 0 ? Math.PI / 2 : -Math.PI / 2, k % nb, 14, Math.max(4, profile(z) + 2));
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
  // ---------------------------------------------------------------- the SHOW: distance boards, bunting, jumbotron, blimp, live crowd
  const show = buildShow(ctx, group, sets, materials, rng, { FIELD_W, FIELD_L, Z_LIP, Z_RAMP0, RW, profile, lakeOn, edge });
  sets.buildInto(group, materials, { shadowless: ['terrain', 'lines', 'numbers', 'water', 'road', 'boards', 'bunting'] });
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
    /** FIX-STUNTFLOW: the run-up as built, in the LANDING frame (s = distance from the lip, s < 0 on the runway; lat =
     *  along landing right = -x here). center(s) = lateral offset of the runway centreline. */
    runway: { kind: S_ON ? 'scurve' : 'straight', halfWidth: hw, amp: S_AMP, sStart: 8 - Z_LIP, curve: S_ON ? [Z_S0 - Z_LIP, Z_S1 - Z_LIP] : null, center(s) { return -cx(Z_LIP + s); }, height(s) { return profile(Z_LIP + s); } },
    groundHeightAt(x, z) { if (Math.abs(x - cx(z)) <= hw && z >= -6 && z <= Z_LIP) return profile(z); if (inLake(x, z)) return -2.5; return 0; },
    bounds: { min: V(-400, -30, -200), max: V(400, 300, 900) },
    fixedUpdate(dt) { try { props.fixedUpdate(dt); } catch (e) { console.error(e); } },
    update(dt, camera) {
      try {
        animT += dt;
        const w = materials.water.map; if (w) { w.offset.x = (animT * 0.012) % 1; w.offset.y = (animT * 0.007) % 1; }
        const c = materials.crowd.map; if (c) c.offset.y = 0; // seats only (the bouncing 2D crowd was removed)
        props.update(dt, camera); environment.update(dt, camera);
        show.update(dt);
      } catch (e) { console.error('[stadium] update', e); }
    },
    /** Stunt-show hooks for MODES: show.cheer(0..1) (crowd jumps, cannons), show.setScreen(lines[]) (jumbotron text). */
    show,
    dispose() {
      try { show.dispose(); } catch (e) { console.error(e); }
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

// ------------------------------------------------------------------------------------------------ stunt-show dressing
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  t.userData.canvas = c;
  return t;
}
function signText(g, txt, x, y, size, fill, stroke = '#16163a') {
  g.font = `italic 900 ${size}px Impact, "Arial Black", sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineJoin = 'round'; g.lineWidth = Math.max(4, size * 0.14); g.strokeStyle = stroke; g.strokeText(txt, x, y);
  g.fillStyle = fill; g.fillText(txt, x, y);
}

/**
 * Adds the stunt-show dressing to the stadium. Static parts go into `sets` (merged); dynamic parts (blimp, crowd,
 * jumbotron screen) are own meshes. Returns {update(dt), cheer(k), setScreen(lines), dispose()}.
 */
function buildShow(ctx, group, sets, materials, rng, L) {
  const { FIELD_W, FIELD_L, Z_LIP, Z_RAMP0, RW, profile } = L;
  const edge = L.edge || ((z, off, y) => new THREE.Vector3(off, y, z));
  const disp = [];
  const own = (x) => { disp.push(x); return x; };
  const met = sets.get('metal'), fl = sets.get('flat');
  const COLORS = [0xff2d55, 0xffcc00, 0x00c7ff, 0x34c759, 0xff9500, 0xaf52de, 0xff3bd0, 0x00e0b0];
  // ---- distance boards every 20 m on both sides, angled toward the runway so the flight cam can read them
  const BG = ['#ffd21a', '#ff3b8a', '#22c8ff', '#7be35a'];
  const boardTex = own(canvasTex(1024, 512, (g) => {
    for (let i = 0; i < 16; i++) {
      const cx = (i % 4) * 256, cy = Math.floor(i / 4) * 128;
      g.fillStyle = '#16163a'; g.fillRect(cx, cy, 256, 128);
      g.fillStyle = BG[i % 4]; g.fillRect(cx + 7, cy + 7, 242, 114);
      g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(cx + 7, cy + 7, 242, 20);
      signText(g, `${(i + 1) * 20}M`, cx + 128, cy + 68, 86, '#ffffff');
    }
  }));
  materials.boards = new THREE.MeshStandardMaterial({ map: boardTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: boardTex, emissiveIntensity: 0.22 });
  const bd = sets.get('boards');
  const up = new THREE.Vector3(0, 1, 0), n = new THREE.Vector3(), r = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < 13; i++) {
    const d = (i + 1) * 20, z = Z_LIP + d;
    for (const sg of [-1, 1]) {
      const x = sg * (FIELD_W / 2 - 4);
      n.set(-sg * 0.55, 0, -0.84).normalize();
      r.crossVectors(n.clone().negate(), up).normalize();
      const W = 7.2, H = 3.6, y0 = 1.2;
      c.set(x, y0, z);
      const u0 = (i % 4) * 0.25, v1 = 1 - Math.floor(i / 4) * 0.25, v0 = v1 - 0.25;
      const p0 = c.clone().addScaledVector(r, -W / 2), p1 = c.clone().addScaledVector(r, W / 2);
      bd.quad(p0, p1, p1.clone().setY(y0 + H), p0.clone().setY(y0 + H), [u0, v0, u0 + 0.25, v1], [1, 1, 1], n);
      // back panel + legs
      const yaw = Math.atan2(n.x, n.z);
      fl.box(x - n.x * 0.12, y0 + H / 2, z - n.z * 0.12, W + 0.3, H + 0.3, 0.2, yaw, { color: col(0x16163a) });
      for (const s of [-1, 1]) met.box(x + r.x * s * W * 0.35 - n.x * 0.3, y0 / 2 + 0.6, z + r.z * s * W * 0.35 - n.z * 0.3, 0.25, y0 + 1.2, 0.25, yaw, { color: col(0xd0d4da) });
    }
  }
  // ---- bunting: pennant strings across the runway + along the field sides
  materials.bunting = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide, emissive: 0x222222 });
  const bn = sets.get('bunting');
  const string = (ax, ay, az, bx, by, bz, sag, count) => {
    for (let k = 0; k < count; k++) {
      const t0 = k / count, t1 = (k + 0.7) / count;
      const P = (tt) => new THREE.Vector3(ax + (bx - ax) * tt, ay + (by - ay) * tt - Math.sin(Math.PI * tt) * sag, az + (bz - az) * tt);
      const a = P(t0), b = P(t1), m = P((t0 + t1) / 2); m.y -= 1.1;
      bn.quad(a, b, m, m.clone(), null, col(COLORS[k % COLORS.length]), new THREE.Vector3(0, 0, -1));
    }
  };
  const hw = RW / 2 + 1.2;
  for (const z of [30, 90, 150, 200, 250, 290]) {
    const gy = profile(z), y = gy + 8.5;
    const ea = edge(z, -hw, y), eb = edge(z, hw, y);
    string(ea.x, y, ea.z, eb.x, y, eb.z, 1.2, 14);
    for (const sg of [-1, 1]) { const p = edge(z, sg * hw, 0); met.box(p.x, (gy + y) / 2, p.z, 0.3, y - gy + 0.6, 0.3, 0, { color: col(0xe8e8ec) }); }
  }
  for (const sg of [-1, 1]) for (let k = 0; k < 9; k++) {
    const z0 = Z_LIP - 10 + k * 30, z1 = z0 + 30, x = sg * (FIELD_W / 2 + 2.5);
    string(x, 6, z0, x, 6, z1, 1.4, 18);
    met.box(x, 3, z0, 0.3, 6, 0.3, 0, { color: col(0xe8e8ec) });
  }
  // ---- launch arch over the run-up just before the kicker
  const archZ = Z_RAMP0 - 6, archY = profile(archZ) + 14;
  for (const sg of [-1, 1]) met.box(sg * (hw + 1.2), archY / 2, archZ, 1.2, archY, 1.2, 0, { color: col(0xff2d55) });
  fl.box(0, archY, archZ, hw * 2 + 3.6, 2.6, 1.0, 0, { color: col(0xffcc00) });
  sets.get('neon').box(0, archY - 1.5, archZ - 0.55, hw * 2 + 2, 0.25, 0.1, 0, { color: col(0xff3bd0) });
  sets.get('neon').box(0, archY + 1.5, archZ - 0.55, hw * 2 + 2, 0.25, 0.1, 0, { color: col(0x00e0ff) });
  const archTex = own(canvasTex(1024, 128, (g, w, h) => {
    g.fillStyle = '#ffcc00'; g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 64) { g.fillStyle = '#16163a'; if ((x / 64) % 2) { g.fillRect(x, h - 14, 64, 14); g.fillRect(x + 32, 0, 32, 10); } }
    signText(g, '★ LAUNCH ZONE ★ EJECT! EJECT! ★', w / 2, h / 2 + 2, 70, '#ff2d55', '#16163a');
  }));
  {
    const W = hw * 2 + 3.4;
    const am = own(new THREE.MeshBasicMaterial({ map: archTex, toneMapped: false }));
    const ag = own(new THREE.PlaneGeometry(W, 2.4));
    const m = new THREE.Mesh(ag, am); m.position.set(0, archY, archZ - 0.52); m.rotation.y = Math.PI; group.add(m);
    const m2 = new THREE.Mesh(ag, am); m2.position.set(0, archY, archZ + 0.52); group.add(m2);
  }
  // ---- jumbotron at the far end
  const scr = own(canvasTex(512, 256, () => {}));
  const scrMat = own(new THREE.MeshBasicMaterial({ map: scr, toneMapped: false }));
  const JZ = Z_LIP + FIELD_L + 36, JY = 24, JW = 40, JH = 20;
  for (const sg of [-1, 1]) met.box(sg * (JW / 2 - 4), JY / 2 - 2, JZ + 1.5, 2.2, JY + 2, 2.2, 0, { color: col(0x50565e) });
  fl.box(0, JY, JZ + 1.2, JW + 3, JH + 3, 1.6, 0, { color: col(0x16163a) });
  fl.box(0, JY + JH / 2 + 2.6, JZ + 1.2, JW + 3, 2.2, 1.8, 0, { color: col(0xff2d55) });
  sets.get('neon').box(0, JY - JH / 2 - 1.7, JZ + 0.3, JW + 2, 0.4, 0.2, 0, { color: col(0x00e0ff) });
  const screen = new THREE.Mesh(own(new THREE.PlaneGeometry(JW, JH)), scrMat);
  screen.position.set(0, JY, JZ + 0.3); screen.rotation.y = Math.PI; group.add(screen);
  let scrLines = ['WRECKOPOLIS', 'STUNT SHOW', 'SEND IT!'], scrFlash = 0, scrT = 0;
  const drawScreen = () => {
    const g = scr.userData.canvas.getContext('2d'), w = 512, h = 256;
    const hot = scrFlash > 0 && Math.floor(scrFlash * 4) % 2 === 0;
    const grd = g.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, hot ? '#ff2d92' : '#1a1aa8'); grd.addColorStop(1, hot ? '#ffcc00' : '#0a0a40');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.06)'; for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 2);
    signText(g, String(scrLines[0] || '').slice(0, 18), w / 2, 62, 60, '#ffd21a');
    signText(g, String(scrLines[1] || '').slice(0, 20), w / 2, 140, 56, '#ffffff');
    signText(g, String(scrLines[2] || '').slice(0, 26), w / 2, 210, 36, '#7be3ff');
    scr.needsUpdate = true;
  };
  drawScreen();
  // ---- blimp circling the stadium
  const blimp = new THREE.Group();
  const hull = new THREE.Mesh(own(new THREE.SphereGeometry(1, 28, 14)), own(new THREE.MeshStandardMaterial({ color: 0xf4f4f8, roughness: 0.45, metalness: 0.1 })));
  hull.scale.set(7, 7, 24); blimp.add(hull);
  const finMat = own(new THREE.MeshStandardMaterial({ color: 0xff2d55, roughness: 0.5 }));
  const finGeo = own(new THREE.BoxGeometry(0.5, 7, 5));
  for (let k = 0; k < 4; k++) { const f = new THREE.Mesh(finGeo, finMat); f.rotation.z = k * Math.PI / 2; f.position.z = -19; f.translateY(4.2); blimp.add(f); }
  const gond = new THREE.Mesh(own(new THREE.BoxGeometry(2.4, 1.8, 6)), finMat); gond.position.set(0, -7.4, 2); blimp.add(gond);
  const blimpTex = own(canvasTex(1024, 256, (g, w, h) => {
    g.fillStyle = '#ffcc00'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#ff2d55'; g.fillRect(0, h - 26, w, 26); g.fillRect(0, 0, w, 14);
    signText(g, 'WRECKOPOLIS', w / 2, h / 2 - 6, 150, '#16163a', '#ffffff');
  }));
  const bannerMat = own(new THREE.MeshBasicMaterial({ map: blimpTex, toneMapped: false }));
  const bannerGeo = own(new THREE.PlaneGeometry(26, 6.5));
  for (const sg of [-1, 1]) {
    const b = new THREE.Mesh(bannerGeo, bannerMat);
    b.position.set(sg * 7.05, 0, 0); b.rotation.y = sg * Math.PI / 2; blimp.add(b);
  }
  blimp.traverse((o) => { if (o.isMesh) o.castShadow = false; });
  group.add(blimp);
  let blimpA = rng.next() * Math.PI * 2;
  const BC = new THREE.Vector3(0, 78, Z_LIP + 110);
  // ---- live crowd: instanced fans on the grandstand tiers (bob in the vertex shader; zero CPU per frame)
  const fans = [];
  for (const sg of [-1, 1]) {
    const x0 = sg * (FIELD_W / 2 + 8);
    for (let seg = 0; seg < 6; seg++) {
      const z0 = Z_LIP - 30 + seg * 44, z1 = z0 + 38;
      for (let tier = 0; tier < 8; tier++) {
        for (let z = z0 + 0.7; z < z1 - 0.5; z += 0.78 + rng.next() * 0.25) {
          if (rng.next() < 0.22) continue;
          fans.push([x0 + sg * (tier * 1.6 + 0.75 + rng.next() * 0.2), tier * 1.2 + 1.2, z]);
        }
      }
    }
  }
  const uni = { uTime: { value: 0 }, uAmp: { value: 0.06 } };
  const bob = (m) => {
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = uni.uTime; sh.uniforms.uAmp = uni.uAmp;
      sh.vertexShader = 'uniform float uTime;\nuniform float uAmp;\n' + sh.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n  float phs = float(gl_InstanceID) * 2.39996;\n  float hop = 0.5 + 0.5 * sin(uTime * (6.0 + fract(phs) * 3.0) + phs);\n  transformed.y += hop * uAmp * (0.55 + 0.45 * fract(phs * 7.13));');
    };
    m.customProgramCacheKey = () => 'stadiumFanBob';
    return m;
  };
  const bodyGeo = own(new THREE.BoxGeometry(0.56, 0.78, 0.36)); bodyGeo.translate(0, 0.39, 0);
  const headGeo = own(new THREE.BoxGeometry(0.34, 0.36, 0.34)); headGeo.translate(0, 0.98, 0);
  const bodyMat = own(bob(new THREE.MeshStandardMaterial({ roughness: 0.8 })));
  const headMat = own(bob(new THREE.MeshStandardMaterial({ roughness: 0.8 })));
  const bodies = new THREE.InstancedMesh(bodyGeo, bodyMat, fans.length);
  const heads = new THREE.InstancedMesh(headGeo, headMat, fans.length);
  const m4 = new THREE.Matrix4(), cl = new THREE.Color();
  const SKIN = [0xf2c9a0, 0xe0a878, 0xb87a50, 0x8a5a3a, 0xffd8b8];
  const SHIRT = [0xff2d55, 0xffcc00, 0x00b8ff, 0x34c759, 0xff9500, 0xaf52de, 0xffffff, 0xff3bd0, 0x1e5fd4, 0xe0281e];
  fans.forEach(([x, y, z], i) => {
    m4.makeTranslation(x, y, z);
    bodies.setMatrixAt(i, m4); heads.setMatrixAt(i, m4);
    bodies.setColorAt(i, cl.setHex(SHIRT[(rng.next() * SHIRT.length) | 0]));
    heads.setColorAt(i, cl.setHex(SKIN[(rng.next() * SKIN.length) | 0]));
  });
  for (const im of [bodies, heads]) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; im.castShadow = false; im.receiveShadow = true; im.frustumCulled = false; group.add(im); }
  let t = 0, excite = 0;
  return {
    fanCount: fans.length,
    update(dt) {
      t += dt;
      excite = Math.max(0, excite - dt * 0.35);
      uni.uTime.value = t;
      uni.uAmp.value = 0.06 + excite * 0.55;
      blimpA += dt * 0.035;
      blimp.position.set(BC.x + Math.cos(blimpA) * 150, BC.y + Math.sin(t * 0.3) * 2, BC.z + Math.sin(blimpA) * 120);
      blimp.rotation.y = Math.atan2(-Math.sin(blimpA) * 150, Math.cos(blimpA) * 120);
      if (scrFlash > 0) { scrFlash -= dt; scrT += dt; if (scrT > 0.25) { scrT = 0; drawScreen(); } if (scrFlash <= 0) drawScreen(); }
    },
    cheer(k = 1) { excite = Math.min(1, Math.max(excite, k)); if (k >= 0.8) { scrFlash = 2.5; drawScreen(); } },
    setScreen(lines) { scrLines = Array.isArray(lines) ? lines : [String(lines)]; drawScreen(); },
    dispose() {
      for (const im of [bodies, heads]) { group.remove(im); im.dispose?.(); }
      for (const d of disp) { try { d.dispose(); } catch {} }
      try { materials.boards?.dispose(); materials.bunting?.dispose(); } catch {}
    },
  };
}
