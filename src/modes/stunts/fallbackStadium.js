// Fallback stunt stadium (owned by MODES agent). Same return shape as WORLD's src/world/stadium.js:
//   buildStuntStadium(ctx, {seed, timeOfDay, variant}) -> {group, environment, start:{position, quaternion}, runwayLength,
//     rampTop:{position, direction}, landing:{origin, direction, width, length}, update(dt, camera), dispose()}
// Extras used by the stunt modes when present: water {level, s0, s1, halfWidth} | null, isInWater(pos), groundY.
// Layout (local = world here): runway along +Z from z=-12 to z=RUNWAY, kicker ramp RUNWAY..RUNWAY+RAMP_LEN rising to RAMP_H,
// landing field beyond the lip at ground level y=0. variant 'water' puts a lake in the landing zone.
import * as THREE from 'three';
import { RAPIER, DEFAULT_GROUPS } from '../../physics/physics.js';
import { createEnvironment } from '../../world/environment.js';
import { makeRng } from '../../core/rng.js';
import { Disposer, canvasTexture, drawSignText, mergeColored, mat } from './art.js';

const RUNWAY = 190, RAMP_LEN = 24, RAMP_H = 5.5, RUN_W = 18, FIELD_LEN = 230, FIELD_W = 120;

export async function buildFallbackStadium(ctx, { seed = 1, timeOfDay = 'day', variant = 'field' } = {}) {
  const { scene, physics } = ctx;
  const D = new Disposer();
  const rng = makeRng(seed);
  const group = new THREE.Group(); group.name = 'stunt-stadium';
  scene.add(group);
  const environment = createEnvironment(scene, { theme: 'stadium', timeOfDay, quality: ctx.quality, renderer: ctx.renderer });
  const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const lipZ = RUNWAY + RAMP_LEN;
  const water = variant === 'water' ? { level: 0, s0: 9, s1: FIELD_LEN + 20, halfWidth: FIELD_W * 0.55 } : null;

  const addBox = (hx, hy, hz, x, y, z, { q = null, surface = 'asphalt', material = 'concrete', friction = 0.9 } = {}) => {
    const cd = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(friction).setCollisionGroups(DEFAULT_GROUPS.static);
    if (q) cd.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    const c = physics.world.createCollider(cd, body);
    physics.register(c, { kind: 'static', material, surface });
    return c;
  };

  // ---------------------------------------------------------------- ground (mowed stadium grass)
  const grassTex = canvasTexture(256, 256, (g, w, h) => {
    for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#5fbf3f' : '#6fd14a'; g.fillRect(0, i * h / 8, w, h / 8); }
    for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${30 + rng.int(0, 40)},${120 + rng.int(0, 60)},${20 + rng.int(0, 30)},0.25)`; g.fillRect(rng.int(0, w), rng.int(0, h), 2, 2); }
  }, { repeat: [60, 60], disposer: D });
  const grassMat = D.add(new THREE.MeshStandardMaterial({ map: grassTex, roughness: 0.95, color: 0xffffff }));
  const groundGeo = D.add(new THREE.PlaneGeometry(1600, 1600)); groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(groundGeo, grassMat); ground.receiveShadow = true; ground.position.y = -0.02;
  group.add(ground);
  if (!water) {
    addBox(800, 1, 800, 0, -1, 0, { surface: 'grass' });
  } else {
    // ground colliders around the lake, lake bed below
    const z0 = lipZ + water.s0, z1 = lipZ + water.s1, hw = water.halfWidth;
    addBox(800, 1, (z0 + 800) / 2, 0, -1, (z0 - 800) / 2, { surface: 'grass' });
    addBox(800, 1, (800 - z1) / 2, 0, -1, (z1 + 800) / 2, { surface: 'grass' });
    addBox((800 - hw) / 2, 1, (z1 - z0) / 2, (hw + 800) / 2, -1, (z0 + z1) / 2, { surface: 'grass' });
    addBox((800 - hw) / 2, 1, (z1 - z0) / 2, -(hw + 800) / 2, -1, (z0 + z1) / 2, { surface: 'grass' });
    addBox(hw, 1, (z1 - z0) / 2, 0, -6, (z0 + z1) / 2, { surface: 'sand', material: 'concrete' });
    // water surface + sandy shore
    const wTex = canvasTexture(128, 128, (g, w, h) => {
      g.fillStyle = '#1e9be8'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 70; i++) { g.strokeStyle = `rgba(255,255,255,${0.15 + rng.next() * 0.3})`; g.lineWidth = 2; const x = rng.int(0, w), y = rng.int(0, h); g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 6, y - 3, x + 12, y); g.stroke(); }
    }, { repeat: [hw / 6, (z1 - z0) / 6], disposer: D });
    const wMat = D.add(new THREE.MeshStandardMaterial({ map: wTex, color: 0xbfe8ff, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.88 }));
    const wGeo = D.add(new THREE.PlaneGeometry(hw * 2, z1 - z0)); wGeo.rotateX(-Math.PI / 2);
    const wm = new THREE.Mesh(wGeo, wMat); wm.position.set(0, water.level + 0.02, (z0 + z1) / 2); wm.receiveShadow = true;
    group.add(wm);
    water.mesh = wm; water.tex = wTex;
    const bedGeo = D.add(new THREE.PlaneGeometry(hw * 2, z1 - z0)); bedGeo.rotateX(-Math.PI / 2);
    const bed = new THREE.Mesh(bedGeo, D.add(new THREE.MeshStandardMaterial({ color: 0x1a6aa0, roughness: 1 }))); bed.position.set(0, -4.98, (z0 + z1) / 2);
    group.add(bed);
    const shoreParts = [];
    shoreParts.push({ geometry: new THREE.BoxGeometry(hw * 2 + 6, 0.3, 3), matrix: mat(0, 0, z0 - 1.5), color: 0xf2d28a });
    shoreParts.push({ geometry: new THREE.BoxGeometry(hw * 2 + 6, 0.3, 3), matrix: mat(0, 0, z1 + 1.5), color: 0xf2d28a });
    shoreParts.push({ geometry: new THREE.BoxGeometry(3, 0.3, z1 - z0), matrix: mat(hw + 1.5, 0, (z0 + z1) / 2), color: 0xf2d28a });
    shoreParts.push({ geometry: new THREE.BoxGeometry(3, 0.3, z1 - z0), matrix: mat(-hw - 1.5, 0, (z0 + z1) / 2), color: 0xf2d28a });
    // buoys with distance numbers every 20 m
    for (let s = 20; s <= water.s1 - 10; s += 20) {
      for (const side of [-1, 1]) shoreParts.push({ geometry: new THREE.SphereGeometry(0.9, 10, 8), matrix: mat(side * (hw - 6), 0.2, lipZ + s), color: (s / 20) % 2 ? 0xff5a1f : 0xffffff });
    }
    const shore = new THREE.Mesh(mergeColored(shoreParts), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 })));
    D.add(shore.geometry); shore.receiveShadow = true; shore.castShadow = true; group.add(shore);
  }

  // ---------------------------------------------------------------- runway
  const runTex = canvasTexture(128, 512, (g, w, h) => {
    g.fillStyle = '#3b3d45'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 1400; i++) { const v = 50 + rng.int(0, 30); g.fillStyle = `rgb(${v},${v},${v + 6})`; g.fillRect(rng.int(0, w), rng.int(0, h), 1, 1); }
    g.fillStyle = '#ffffff'; g.fillRect(4, 0, 5, h); g.fillRect(w - 9, 0, 5, h);
    g.fillStyle = '#ffd21a'; for (let y = 0; y < h; y += 64) g.fillRect(w / 2 - 3, y, 6, 36);
  }, { disposer: D });
  runTex.wrapT = THREE.RepeatWrapping; runTex.repeat.set(1, (RUNWAY + 12) / 40);
  const runGeo = D.add(new THREE.PlaneGeometry(RUN_W, RUNWAY + 12)); runGeo.rotateX(-Math.PI / 2);
  const run = new THREE.Mesh(runGeo, D.add(new THREE.MeshStandardMaterial({ map: runTex, roughness: 0.85 })));
  run.position.set(0, 0.01, (RUNWAY - 12) / 2); run.receiveShadow = true; group.add(run);
  // start line (checkered) + chevrons toward the ramp
  const checkTex = canvasTexture(128, 32, (g, w, h) => { for (let x = 0; x < 16; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? '#111' : '#fff'; g.fillRect(x * 8, y * 8, 8, 8); } }, { nearest: true, disposer: D });
  const startGeo = D.add(new THREE.PlaneGeometry(RUN_W, 4)); startGeo.rotateX(-Math.PI / 2);
  const startLine = new THREE.Mesh(startGeo, D.add(new THREE.MeshStandardMaterial({ map: checkTex, roughness: 0.8 })));
  startLine.position.set(0, 0.02, 10); group.add(startLine);
  const chevTex = canvasTexture(256, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.fillStyle = '#ff3b30';
    g.beginPath(); g.moveTo(20, h - 10); g.lineTo(w / 2, 20); g.lineTo(w - 20, h - 10); g.lineTo(w - 70, h - 10); g.lineTo(w / 2, 60); g.lineTo(70, h - 10); g.closePath(); g.fill();
  }, { disposer: D });
  const chevMat = D.add(new THREE.MeshStandardMaterial({ map: chevTex, transparent: true, roughness: 0.8, depthWrite: false }));
  const chevGeo = D.add(new THREE.PlaneGeometry(9, 4.5)); chevGeo.rotateX(-Math.PI / 2);
  const chev = new THREE.InstancedMesh(chevGeo, chevMat, 6);
  for (let i = 0; i < 6; i++) chev.setMatrixAt(i, mat(0, 0.03, RUNWAY - 80 + i * 13));
  group.add(chev); D.add(chev);

  // side barriers along the runway (red/white blocks) + tire stacks; colliders keep the car honest
  const barrierParts = [];
  for (let z = -10; z < RUNWAY; z += 4) {
    for (const side of [-1, 1]) barrierParts.push({ geometry: new THREE.BoxGeometry(0.8, 1.1, 3.9), matrix: mat(side * (RUN_W / 2 + 1.2), 0.55, z + 2), color: ((z / 4) | 0) % 2 ? 0xffffff : 0xff3b30 });
  }
  // ramp side rails (yellow)
  const rampAng = Math.atan2(RAMP_H, RAMP_LEN), rampLen = Math.hypot(RAMP_LEN, RAMP_H);
  const rampQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -rampAng);
  for (const side of [-1, 1]) barrierParts.push({ geometry: new THREE.BoxGeometry(0.7, 1.2, rampLen), matrix: mat(side * (RUN_W / 2 + 0.35 - 2), RAMP_H / 2 + 0.6, RUNWAY + RAMP_LEN / 2, 0, -rampAng), color: 0xffcc00 });
  const barriers = new THREE.Mesh(mergeColored(barrierParts), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 })));
  D.add(barriers.geometry); barriers.castShadow = true; barriers.receiveShadow = true; group.add(barriers);
  for (const side of [-1, 1]) {
    addBox(0.4, 0.8, (RUNWAY + 10) / 2, side * (RUN_W / 2 + 1.2), 0.8, (RUNWAY - 10) / 2, { material: 'concrete', friction: 0.3 });
    const c = rampQ;
    addBox(0.35, 0.9, rampLen / 2, side * (RUN_W / 2 + 0.35 - 2), RAMP_H / 2 + 0.6, RUNWAY + RAMP_LEN / 2, { q: c, material: 'metal', friction: 0.2 });
  }

  // ---------------------------------------------------------------- kicker ramp (proper collider + solid wedge visual)
  const rampW = RUN_W - 4;
  {
    const n = new THREE.Vector3(0, Math.cos(rampAng), -Math.sin(rampAng));
    const mid = new THREE.Vector3(0, RAMP_H / 2, RUNWAY + RAMP_LEN / 2).addScaledVector(n, -0.5);
    addBox(rampW / 2, 0.5, rampLen / 2, mid.x, mid.y, mid.z, { q: rampQ, surface: 'metal', material: 'metal', friction: 0.8 });
    // block under the lip so a short car can't wedge under it
    addBox(rampW / 2, RAMP_H / 2, 1, 0, RAMP_H / 2 - 0.3, lipZ - 1.2, { material: 'metal' });
    const wedge = new THREE.BufferGeometry();
    const hw = rampW / 2, z0 = RUNWAY, z1 = lipZ, H = RAMP_H;
    const v = [
      // top (incline)
      -hw, 0, z0, hw, 0, z0, hw, H, z1, -hw, 0, z0, hw, H, z1, -hw, H, z1,
      // left side
      hw, 0, z0, hw, 0, z1, hw, H, z1,
      // right side
      -hw, 0, z0, -hw, H, z1, -hw, 0, z1,
      // back (lip face)
      -hw, 0, z1, -hw, H, z1, hw, H, z1, -hw, 0, z1, hw, H, z1, hw, 0, z1,
    ];
    // fix winding (outward normals): swap the 2nd/3rd vertex of every triangle
    for (let t = 0; t < v.length; t += 9) for (let k = 0; k < 3; k++) { const a = v[t + 3 + k]; v[t + 3 + k] = v[t + 6 + k]; v[t + 6 + k] = a; }
    wedge.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    const R = [0.5, 0.985]; // red header strip of the texture for sides/back
    const uv = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R];
    for (let t = 0; t < uv.length; t += 6) for (let k = 0; k < 2; k++) { const a = uv[t + 2 + k]; uv[t + 2 + k] = uv[t + 4 + k]; uv[t + 4 + k] = a; }
    wedge.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    wedge.computeVertexNormals();
    D.add(wedge);
    const rampTex = canvasTexture(256, 512, (g, w, h) => {
      g.fillStyle = '#ffcc00'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#16163a';
      for (let y = -w; y < h + w; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y - w * 0.5); g.lineTo(w, y - w * 0.5 + 30); g.lineTo(0, y + 30); g.fill(); }
      g.fillStyle = '#ff3b30'; g.fillRect(0, 0, w, 26);
      g.save(); g.translate(w / 2, h / 2); g.rotate(-Math.PI / 2); drawSignText(g, 'LAUNCH!', 0, 0, 92, { fill: '#ffffff', stroke: '#16163a', shadow: '#ff3b30' }); g.restore();
    }, { disposer: D });
    const rampMesh = new THREE.Mesh(wedge, D.add(new THREE.MeshStandardMaterial({ map: rampTex, roughness: 0.55, metalness: 0.15 })));
    rampMesh.castShadow = true; rampMesh.receiveShadow = true; group.add(rampMesh);
  }

  // ---------------------------------------------------------------- landing field: distance lines + big number boards
  const fieldParts = [];
  const lineEvery = 10;
  for (let s = 10; s <= FIELD_LEN; s += lineEvery) {
    const z = lipZ + s;
    if (water && s > water.s0 && s < water.s1) continue;
    fieldParts.push({ geometry: new THREE.BoxGeometry(FIELD_W * 0.8, 0.04, s % 50 === 0 ? 0.9 : 0.45), matrix: mat(0, 0.02, z), color: s % 50 === 0 ? 0xffe14a : 0xffffff });
  }
  if (fieldParts.length) {
    const lines = new THREE.Mesh(mergeColored(fieldParts), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })));
    D.add(lines.geometry); lines.receiveShadow = true; group.add(lines);
  }
  // number boards (one atlas texture, instanced quads with per-instance uv via separate meshes for simplicity: shared texture)
  const boardTex = canvasTexture(1024, 1024, (g, w, h) => {
    // 4x4 atlas: 20,40,...,320
    for (let i = 0; i < 16; i++) {
      const cx = (i % 4) * 256, cy = Math.floor(i / 4) * 256;
      g.fillStyle = ['#ff3b30', '#007aff', '#34c759', '#ff9500'][i % 4]; g.fillRect(cx + 6, cy + 30, 244, 196);
      g.strokeStyle = '#ffffff'; g.lineWidth = 10; g.strokeRect(cx + 14, cy + 38, 228, 180);
      drawSignText(g, `${(i + 1) * 20}`, cx + 128, cy + 118, 120, { fill: '#ffffff', stroke: '#111133', shadow: null });
      drawSignText(g, 'METERS', cx + 128, cy + 196, 30, { fill: '#ffe14a', stroke: '#111133', shadow: null, italic: false });
    }
  }, { disposer: D });
  const boardMat = D.add(new THREE.MeshStandardMaterial({ map: boardTex, roughness: 0.6, side: THREE.DoubleSide }));
  const boards = [];
  for (let s = 20; s <= Math.min(FIELD_LEN, 320); s += 20) {
    const i = s / 20 - 1;
    for (const side of [-1, 1]) {
      const g = new THREE.PlaneGeometry(8, 6.5);
      const u0 = (i % 4) / 4, v0 = 1 - (Math.floor(i / 4) + 1) / 4;
      const uvs = g.attributes.uv;
      for (let k = 0; k < uvs.count; k++) uvs.setXY(k, u0 + uvs.getX(k) * 0.25, v0 + uvs.getY(k) * 0.25 * 0.9 + 0.012);
      g.applyMatrix4(mat(side * (FIELD_W / 2 + 4), 5.2, lipZ + s, side > 0 ? -Math.PI / 2 + 0.35 : Math.PI / 2 - 0.35));
      boards.push({ geometry: g, color: 0xffffff });
    }
  }
  const boardMesh = new THREE.Mesh(mergeColored(boards), boardMat); D.add(boardMesh.geometry); boardMesh.castShadow = true; group.add(boardMesh);
  boards.forEach((b) => b.geometry.dispose());
  // board posts
  const postParts = [];
  for (let s = 20; s <= Math.min(FIELD_LEN, 320); s += 20) for (const side of [-1, 1]) postParts.push({ geometry: new THREE.BoxGeometry(0.4, 2.2, 0.4), matrix: mat(side * (FIELD_W / 2 + 4), 1.1, lipZ + s), color: 0xdddddd });

  // ---------------------------------------------------------------- grandstands + crowd + banners
  const crowdTex = canvasTexture(256, 128, (g, w, h) => {
    g.fillStyle = '#2b2f55'; g.fillRect(0, 0, w, h);
    const cols = ['#ff3b30', '#ffcc00', '#34c759', '#007aff', '#ff9500', '#ffffff', '#ff2d92', '#00c7be', '#f5c49a', '#8d5524'];
    for (let y = 4; y < h; y += 10) for (let x = 2 + ((y / 10) % 2) * 4; x < w; x += 8) {
      g.fillStyle = cols[rng.int(0, cols.length - 1)]; g.fillRect(x, y + 3, 6, 6);
      g.fillStyle = rng.chance(0.5) ? '#f5c49a' : '#8d5524'; g.fillRect(x + 1, y - 1, 4, 4);
    }
  }, { repeat: [8, 2], disposer: D });
  const crowdMat = D.add(new THREE.MeshStandardMaterial({ map: crowdTex, roughness: 0.9 }));
  const standParts = [];
  const crowdParts = [];
  const standLen = 110;
  const standCenters = [lipZ + 40, lipZ + 160, RUNWAY - 70];
  for (const zc of standCenters) {
    for (const side of [-1, 1]) {
      const x0 = side * (zc > lipZ ? FIELD_W / 2 + 14 : RUN_W / 2 + 14);
      for (let r = 0; r < 6; r++) {
        const x = x0 + side * r * 2.4, y = 0.8 + r * 1.6;
        standParts.push({ geometry: new THREE.BoxGeometry(2.4, 1.6 + r * 1.6, standLen), matrix: mat(x, (1.6 + r * 1.6) / 2, zc), color: r % 2 ? 0xe8e8f0 : 0xd0d4e8 });
        const cg = new THREE.PlaneGeometry(standLen, 1.6);
        cg.applyMatrix4(mat(x - side * 1.21, y + 0.8, zc, side > 0 ? -Math.PI / 2 : Math.PI / 2, 0.5 * 0));
        crowdParts.push({ geometry: cg, color: 0xffffff });
      }
      // roof
      standParts.push({ geometry: new THREE.BoxGeometry(17, 0.5, standLen + 4), matrix: mat(x0 + side * 6, 13.5, zc, 0, 0, side * 0.12), color: side > 0 ? 0xff3b30 : 0x007aff });
      for (let k = -2; k <= 2; k++) standParts.push({ geometry: new THREE.BoxGeometry(0.5, 13.5, 0.5), matrix: mat(x0 + side * 14, 6.75, zc + k * standLen / 4.2), color: 0xffffff });
    }
  }
  const stands = new THREE.Mesh(mergeColored([...standParts, ...postParts]), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 })));
  D.add(stands.geometry); stands.castShadow = true; stands.receiveShadow = true; group.add(stands);
  const crowd = new THREE.Mesh(mergeColored(crowdParts), crowdMat); D.add(crowd.geometry); group.add(crowd);
  crowdParts.forEach((p) => p.geometry.dispose());
  // banners
  const bannerTex = canvasTexture(1024, 512, (g, w, h) => {
    const items = [
      ['WRECKOPOLIS', '#ffcc00', '#c0102a'], ['STUNT-O-RAMA', '#ffffff', '#007aff'], ['KABOOM COLA', '#ffffff', '#ff3b30'], ["RUSTY'S MUFFLERS", '#16163a', '#ffcc00'],
      ['TURBO TACO', '#ffcc00', '#34c759'], ['CRASH-O-MATIC', '#ffffff', '#af52de'], ['BIG AIR INSURANCE', '#16163a', '#00c7be'], ['DENT-B-GONE', '#ffffff', '#ff9500'],
    ];
    items.forEach(([t, fg, bg], i) => {
      const y = i * 64;
      g.fillStyle = bg; g.fillRect(0, y, w, 64);
      g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(0, y, w, 6);
      drawSignText(g, t, w / 2, y + 34, 48, { fill: fg, stroke: '#000', shadow: null });
    });
  }, { disposer: D });
  const bannerMat = D.add(new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: bannerTex, emissiveIntensity: 0.25, side: THREE.DoubleSide }));
  const bannerParts = [];
  let bi = 0;
  for (const zc of standCenters) {
    for (const side of [-1, 1]) {
      for (let k = -1; k <= 1; k++) {
        const g = new THREE.PlaneGeometry(34, 2.6);
        const row = bi++ % 8;
        const uvs = g.attributes.uv;
        for (let q = 0; q < uvs.count; q++) uvs.setXY(q, uvs.getX(q), 1 - (row + 1) / 8 + uvs.getY(q) / 8);
        const x0 = side * ((zc > lipZ ? FIELD_W / 2 : RUN_W / 2) + 12.6);
        g.applyMatrix4(mat(x0, 1.3, zc + k * 36, side > 0 ? -Math.PI / 2 : Math.PI / 2));
        bannerParts.push({ geometry: g, color: 0xffffff });
      }
    }
  }
  // big arch banner over the runway start
  {
    const g = new THREE.PlaneGeometry(RUN_W + 6, 4);
    const uvs = g.attributes.uv; for (let q = 0; q < uvs.count; q++) uvs.setXY(q, uvs.getX(q), 1 - 1 / 8 + uvs.getY(q) / 8);
    g.applyMatrix4(mat(0, 9, 14, Math.PI)); bannerParts.push({ geometry: g, color: 0xffffff });
    const g2 = new THREE.PlaneGeometry(RUN_W + 6, 4);
    const uv2 = g2.attributes.uv; for (let q = 0; q < uv2.count; q++) uv2.setXY(q, uv2.getX(q), 1 - 2 / 8 + uv2.getY(q) / 8);
    g2.applyMatrix4(mat(0, 9, 14.05)); bannerParts.push({ geometry: g2, color: 0xffffff });
  }
  const banners = new THREE.Mesh(mergeColored(bannerParts), bannerMat); D.add(banners.geometry); group.add(banners);
  bannerParts.forEach((p) => p.geometry.dispose());
  const archParts = [
    { geometry: new THREE.BoxGeometry(1, 11, 1), matrix: mat(RUN_W / 2 + 3.5, 5.5, 14), color: 0xffcc00 },
    { geometry: new THREE.BoxGeometry(1, 11, 1), matrix: mat(-RUN_W / 2 - 3.5, 5.5, 14), color: 0xffcc00 },
  ];
  // pennant flags on poles along the field
  for (let s = -150; s <= FIELD_LEN; s += 30) {
    for (const side of [-1, 1]) {
      const x = side * ((s > 0 ? FIELD_W / 2 : RUN_W / 2) + 8), z = lipZ + s;
      archParts.push({ geometry: new THREE.CylinderGeometry(0.12, 0.12, 9, 6), matrix: mat(x, 4.5, z), color: 0xffffff });
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, -1.6, 0, 0, -0.8, 2.6], 3));
      fg.computeVertexNormals();
      archParts.push({ geometry: fg, matrix: mat(x, 9, z), color: new THREE.Color(['#ff3b30', '#ffcc00', '#007aff', '#34c759', '#ff2d92'][(Math.abs(s / 30) | 0) % 5]).getHex() });
    }
  }
  const arch = new THREE.Mesh(mergeColored(archParts), D.add(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide })));
  D.add(arch.geometry); arch.castShadow = true; group.add(arch);

  // ---------------------------------------------------------------- result
  const dir = new THREE.Vector3(0, 0, 1);
  const stadium = {
    group, environment,
    start: { position: new THREE.Vector3(0, 0.9, 4), quaternion: new THREE.Quaternion() },
    runwayLength: RUNWAY,
    rampTop: { position: new THREE.Vector3(0, RAMP_H, lipZ), direction: new THREE.Vector3(0, Math.sin(rampAng), Math.cos(rampAng)) },
    landing: { origin: new THREE.Vector3(0, 0, lipZ), direction: dir.clone(), width: FIELD_W, length: FIELD_LEN },
    water,
    groundY: 0,
    isFallback: true,
    isInWater(p) {
      if (!water) return false;
      const s = p.z - lipZ;
      return s > water.s0 && s < water.s1 && Math.abs(p.x) < water.halfWidth && p.y < water.level + 1.2;
    },
    update(dt, camera) {
      environment.update(dt, camera);
      if (water && water.tex) { water.tex.offset.x += dt * 0.01; water.tex.offset.y += dt * 0.02; }
    },
    dispose() {
      scene.remove(group);
      try { environment.dispose(); } catch (e) { console.error(e); }
      try { physics.removeBody(body); } catch {}
      D.dispose();
    },
  };
  return stadium;
}
