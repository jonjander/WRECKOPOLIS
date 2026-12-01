// Shared venue kit for the DRIVING challenges (owned by MODES / FIX-DRIVESTUNTS): bright sky + sun (WORLD's
// createEnvironment), merged vertex-coloured static geometry (WORLD's BuilderSet, one draw call per material), static
// colliders, grass/asphalt/mud/water ground pieces with the right physics surface, grandstands with crowds, flag rows,
// billboards, arches with painted banners, trees. Everything created here is disposed by venue.dispose().
//
//   const V = createVenue(ctx, { seed, theme })
//   V.box(x, y, z, hx, hy, hz, { yaw, material, surface, friction, body })      static cuboid collider (centre + half sizes)
//   V.trimesh({pos, idx}, { surface, friction, material, body })                 static trimesh collider
//   V.groundRect(x0, z0, x1, z1, surface, color?, visual = true)               ground collider top at y = 0 (+ visual quad)
//   V.grandstand(x, z0, z1, side) / V.flagRow(x, z0, z1, step) / V.arch(z, halfW, text, colors) / V.billboard(x, z, yaw, i, w, h)
//   V.trees(rng, n, avoid(x, z) -> bool)
//   V.finish()  builds the merged meshes (call once, after everything was added)
//   V.update(dt, camera), V.dispose()
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../../../physics/physics.js';
import { createEnvironment } from '../../../world/environment.js';
import { getTex, atlasCount } from '../../../world/textures.js';
import { MeshBuilder, BuilderSet, col } from '../../../world/geom.js';
import { addBillboard } from '../../../world/buildings.js';
import { canvasTexture, drawSignText } from '../art.js';

export const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const _q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0);
const FLAG_COLORS = [0xff2a2a, 0xffd21a, 0x2a8aff, 0x2ad06a, 0xff7a1a, 0xc02ad0, 0xff2d92, 0x00c7be];

export function createVenue(ctx, { seed = 1, theme = 'suburb', timeOfDay = 'day' } = {}) {
  const { scene, physics } = ctx;
  const group = new THREE.Group(); group.name = 'driveVenue';
  scene.add(group);
  const environment = createEnvironment(scene, { theme, timeOfDay: timeOfDay === 'night' ? 'day' : timeOfDay, renderer: ctx.renderer, quality: ctx.quality, seed });
  const sets = new BuilderSet();
  const staticBody = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const extraBodies = [];
  const ownTex = [];
  const std = (o) => new THREE.MeshStandardMaterial({ roughness: 0.85, ...o });
  const materials = {
    road: std({ map: getTex('road_plain'), vertexColors: true, roughness: 0.8 }),
    flat: std({ vertexColors: true, roughness: 0.7 }),
    metal: std({ vertexColors: true, roughness: 0.4, metalness: 0.5 }),
    // DoubleSide + polygonOffset: hill flanks are viewed from both sides; offset hides seam z-fighting holes
    terrain: std({ map: getTex('terrain_detail'), vertexColors: true, roughness: 1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    sponsors: std({ map: getTex('sponsors'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('sponsors'), emissiveIntensity: 0.15 }),
    hazard: std({ map: getTex('hazard'), vertexColors: true, side: THREE.DoubleSide }),
    wood: std({ map: getTex('wood'), vertexColors: true, side: THREE.DoubleSide }),
    crowd: std({ map: getTex('crowd'), vertexColors: true, alphaTest: 0.3, side: THREE.DoubleSide }),
    billboard: std({ map: getTex('billboards'), vertexColors: true, emissive: 0xffffff, emissiveMap: getTex('billboards'), emissiveIntensity: 0.18 }),
    checker: std({ map: getTex('checker'), vertexColors: true, side: THREE.DoubleSide }),
    lines: std({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    water: std({ map: getTex('water'), vertexColors: true, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.86, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    mud: std({ map: getTex('road_dirt'), vertexColors: true, roughness: 0.25, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    leaves: std({ vertexColors: true }),
    neon: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
  };
  const host = {
    sets, ctx,
    _staticBox(x, y, z, hx, hy, hz, yaw = 0, material = 'concrete', surface) { return V.box(x, y, z, hx, hy, hz, { yaw, material, surface }); },
  };
  let banners = 0;

  const V = {
    group, environment, sets, materials, staticBody, physics,
    fl: sets.get('flat'), met: sets.get('metal'),

    box(x, y, z, hx, hy, hz, { yaw = 0, pitch = 0, material = 'concrete', surface, friction = 0.6, restitution = 0.1, body = staticBody } = {}) {
      const e = new THREE.Euler(pitch, yaw, 0, 'YXZ'); _q.setFromEuler(e);
      const cd = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w })
        .setFriction(friction).setRestitution(restitution).setCollisionGroups(DEFAULT_GROUPS.static);
      const c = physics.world.createCollider(cd, body);
      physics.register(c, { kind: 'static', material, surface });
      return c;
    },

    trimesh(b, { surface = 'asphalt', friction = 1.0, material = 'concrete', body = staticBody } = {}) {
      if (!b.idx.length) return null;
      const cd = RAPIER.ColliderDesc.trimesh(new Float32Array(b.pos), new Uint32Array(b.idx)).setFriction(friction).setCollisionGroups(DEFAULT_GROUPS.static);
      const c = physics.world.createCollider(cd, body);
      physics.register(c, { kind: 'static', material, surface });
      return c;
    },

    /** A fixed or kinematic body of our own (removed in dispose). */
    body(kinematic = false) {
      const b = physics.world.createRigidBody(kinematic ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.fixed());
      extraBodies.push(b);
      return b;
    },

    /** Ground piece: collider slab (top at y=0) + optional visual quad in the given material/colour. */
    groundRect(x0, z0, x1, z1, surface = 'grass', { mat = 'terrain', color = 0x74c050, visual = true, uvScale = 3, y = 0 } = {}) {
      if (visual) {
        const b = sets.get(mat);
        b.quad(V3(x0, y, z0), V3(x0, y, z1), V3(x1, y, z1), V3(x1, y, z0), [x0 / uvScale, z0 / uvScale, x1 / uvScale, z1 / uvScale], col(color), V3(0, 1, 0));
      }
      return V.box((x0 + x1) / 2, -0.5, (z0 + z1) / 2, Math.abs(x1 - x0) / 2, 0.5, Math.abs(z1 - z0) / 2, { material: surface === 'water' ? 'water' : 'concrete', surface, friction: 0.9 });
    },

    /** Grandstand facing the course: `side` = +1 stands on the +x side looking toward -x, -1 the opposite. */
    grandstand(x0, z0, z1, side, rng) {
      const fl = V.fl, met = V.met, crowd = sets.get('crowd');
      const sg = side;
      for (let tier = 0; tier < 7; tier++) {
        const x = x0 + sg * tier * 1.6, y = tier * 1.2;
        const tq = sg < 0 ? [V3(x, y + 1.2, z0), V3(x, y + 1.2, z1), V3(x - 1.6, y + 1.2, z1), V3(x - 1.6, y + 1.2, z0)] : [V3(x, y + 1.2, z1), V3(x, y + 1.2, z0), V3(x + 1.6, y + 1.2, z0), V3(x + 1.6, y + 1.2, z1)];
        fl.quad(tq[3], tq[2], tq[1], tq[0], null, col(tier % 2 ? 0x3a6ad8 : 0xe0281e));
        if (sg < 0) crowd.quad(V3(x, y, z0), V3(x, y, z1), V3(x, y + 1.25, z1), V3(x, y + 1.25, z0), [0, 0, (z1 - z0) / 6, 1], [1, 1, 1]);
        else crowd.quad(V3(x, y, z1), V3(x, y, z0), V3(x, y + 1.25, z0), V3(x, y + 1.25, z1), [0, 0, (z1 - z0) / 6, 1], [1, 1, 1]);
      }
      const xb = x0 + sg * 7 * 1.6;
      fl.box(xb + sg * 0.3, 5, (z0 + z1) / 2, 0.6, 10, z1 - z0, 0, { color: col(0xd8d4cc) });
      fl.box(x0 + sg * 5.6, 11.6, (z0 + z1) / 2, 13, 0.5, z1 - z0 + 1, 0, { color: col(rng && rng.next() < 0.5 ? 0xf4f4f4 : 0xffd21a) });
      for (const z of [z0 + 1, z1 - 1]) met.box(xb, 5.8, z, 0.4, 11.6, 0.4, 0, { color: col(0xe0e0e0) });
      const n = Math.max(2, Math.floor((z1 - z0) / 12));
      for (let f = 0; f < n; f++) {
        const z = z0 + 5 + f * ((z1 - z0 - 10) / Math.max(1, n - 1));
        met.box(x0 + sg * 5.6, 13.6, z, 0.1, 4, 0.1, 0, { color: col(0xe8e8e8) });
        fl.box(x0 + sg * 5.6, 15, z + 0.8, 0.05, 1.0, 1.6, 0, { color: col(FLAG_COLORS[(f + (rng ? rng.int(0, 7) : 0)) % FLAG_COLORS.length]) });
      }
      V.box(x0 + sg * 6, 4, (z0 + z1) / 2, 6.5, 4, (z1 - z0) / 2); // solid block so nothing drives under the seats
    },

    /** Row of tall pennant poles along x between z0 and z1. */
    flagRow(x, z0, z1, step = 14, rng = null, yAt = null) {
      let i = 0;
      for (let z = z0; z <= z1; z += step, i++) {
        const y = yAt ? yAt(z) : 0;
        V.met.box(x, y + 3, z, 0.14, 6, 0.14, 0, { color: col(0xf0f0f0) });
        const c = FLAG_COLORS[(i + (rng ? rng.int(0, 7) : 0)) % FLAG_COLORS.length];
        V.fl.quad(V3(x, y + 6, z), V3(x, y + 6, z + 1.8), V3(x, y + 4.8, z + 1.8), V3(x, y + 4.8, z), null, col(c), V3(1, 0, 0));
        V.fl.quad(V3(x, y + 4.8, z), V3(x, y + 4.8, z + 1.8), V3(x, y + 6, z + 1.8), V3(x, y + 6, z), null, col(c), V3(-1, 0, 0));
      }
    },

    /** Painted banner material (canvas text). */
    bannerMaterial(text, { bg = '#ff2d92', fg = '#ffd21a', stroke = '#16163a', w = 1024, h = 128, sub = null } = {}) {
      const tex = canvasTexture(w, h, (g, W, H) => {
        g.fillStyle = bg; g.fillRect(0, 0, W, H);
        g.fillStyle = 'rgba(255,255,255,0.18)'; for (let x = -H; x < W; x += 64) { g.beginPath(); g.moveTo(x, H); g.lineTo(x + 28, H); g.lineTo(x + 28 + H, 0); g.lineTo(x + H, 0); g.fill(); }
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, 8); g.fillRect(0, H - 8, W, 8);
        drawSignText(g, text, W / 2, sub ? H * 0.42 : H / 2 + 4, sub ? H * 0.5 : H * 0.62, { fill: fg, stroke, shadow: '#16163a' });
        if (sub) drawSignText(g, sub, W / 2, H * 0.8, H * 0.24, { fill: '#ffffff', stroke, shadow: null, italic: false });
      });
      ownTex.push(tex);
      const key = 'banner' + (banners++);
      materials[key] = std({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.22, side: THREE.DoubleSide, roughness: 0.6 });
      return key;
    },

    /** Arch across the course at z (posts at ±halfW), banner facing -z (toward the driver) and +z.
     *  Matches the circuit start gantry: red seat plinth at grade, pole from below grade through the plinth
     *  so posts read as seated in the side barriers (never floating above them). */
    arch(z, halfW, text, { y = 0, h = 6.5, bg, fg, sub, yR = null, seatH = 1.15 } = {}) {
      const key = V.bannerMaterial(text, { bg, fg, sub });
      const yl = y, yr = yR === null ? y : yR;
      for (const [x, yy] of [[-halfW, yr], [halfW, yl]]) {
        const seat = Math.max(0.85, seatH);
        // plinth sunk slightly below grade so it never reads as hovering over asphalt/grass
        V.fl.box(x, yy + seat * 0.32, z, 1.6, seat * 1.05, 1.6, 0, { color: col(0xe0281e) });
        V.fl.box(x, yy + seat * 0.72, z, 1.2, seat * 0.32, 1.2, 0, { color: col(0xf4f4f4) });
        const poleBot = yy - 0.65;
        const poleTop = yy + h + 0.9;
        const poleH = poleTop - poleBot;
        const poleMid = (poleBot + poleTop) / 2;
        // wider pole through the plinth (Track start-gantry style)
        V.met.box(x, poleMid, z, 0.78, poleH, 0.78, 0, { color: col(0xf2f2f2) });
        V.box(x, poleMid, z, 0.4, poleH / 2, 0.4, { material: 'metal' });
      }
      const top = Math.max(yl, yr) + h, bh = 2.2, b = sets.get(key);
      b.quad(V3(halfW, top, z - 0.32), V3(-halfW, top, z - 0.32), V3(-halfW, top + bh, z - 0.32), V3(halfW, top + bh, z - 0.32), [0, 0, 1, 1], [1, 1, 1], V3(0, 0, -1));
      b.quad(V3(-halfW, top, z + 0.32), V3(halfW, top, z + 0.32), V3(halfW, top + bh, z + 0.32), V3(-halfW, top + bh, z + 0.32), [0, 0, 1, 1], [1, 1, 1], V3(0, 0, 1));
      V.fl.box(0, top + bh / 2, z, halfW * 2 + 0.85, bh + 0.5, 0.55, 0, { color: col(0xffffff), faces: 4 | 8 | 1 | 2 });
      return key;
    },

    billboard(x, z, yaw, index, width = 14, postH = 4, y = 0) { addBillboard(host, V3(x, y, z), yaw, index % Math.max(1, atlasCount('billboards')), width, postH); },

    trees(rng, n, avoid, range = { x0: -300, x1: 300, z0: -150, z1: 800 }, yAt = null) {
      const fl = V.fl, lv = sets.get('leaves');
      for (let k = 0; k < n; k++) {
        const x = rng.range(range.x0, range.x1), z = rng.range(range.z0, range.z1);
        if (avoid && avoid(x, z)) continue;
        const y = yAt ? yAt(x, z) : 0;
        const h = rng.range(2.5, 4.2);
        fl.cylinder(x, y, z, 0.2, 0.3, h, 6, col(0x7a5030));
        lv.sphere(x, y + h + 1.8, z, rng.range(2, 3.4), col(rng.pick([0x48b83c, 0x5ac848, 0x3aa83a, 0x6ad050])), 7, 5);
      }
    },

    /** Tyre stack column (visual) at x, z. */
    tyres(x, z, n = 3, y = 0, color = 0x1c1c20) {
      for (let i = 0; i < n; i++) V.fl.cylinder(x, y + i * 0.3, z, 0.42, 0.42, 0.28, 10, col(i % 2 ? 0xf4f4f4 : color), { capTop: i === n - 1 });
    },

    finish({ shadowless = [] } = {}) {
      sets.buildInto(group, materials, { shadowless: ['terrain', 'lines', 'road', 'water', 'mud', ...shadowless] });
      group.updateMatrixWorld(true);
    },

    update(dt, camera) {
      try { environment.update(dt, camera); } catch (e) { console.error('[drive] env', e); }
      const w = materials.water.map; if (w) { V._t = (V._t || 0) + dt; w.offset.x = (V._t * 0.02) % 1; w.offset.y = (V._t * 0.011) % 1; }
    },

    dispose() {
      try { scene.remove(group); group.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); } catch {}
      for (const m of Object.values(materials)) { try { m.dispose(); } catch {} }
      for (const t of ownTex) { try { t.dispose(); } catch {} }
      try { physics.removeBody(staticBody); } catch {}
      for (const b of extraBodies) { try { physics.removeBody(b); } catch {} }
      try { environment.dispose(); } catch (e) { console.error(e); }
    },
  };
  return V;
}
