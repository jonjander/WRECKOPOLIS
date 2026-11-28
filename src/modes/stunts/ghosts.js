// Stunt GHOSTS (owned by MODES): the other human players' runs, live, in our own parallel stunt instance.
//
// Stunt events run in parallel (every peer plays the same seeded layout alone), so other humans used to show up only
// as flags + leaderboard rows. Now each peer streams a compact pose of its car + ejected ragdoll (ghostcodec.js) while
// it is in runup / aim / flight / the first seconds of the scored hold, and every other peer draws it as a GHOST:
//   - car: one baked, translucent mesh tinted in the player's colour (+ the seated driver while not ejected)
//   - ragdoll: the 11 character parts posed by forward kinematics from the streamed world rotations + pelvis position
//   - name tag (src/ui/nametags.js reads StuntMode.nameTagTargets())
// Ghosts are visual only: no physics bodies, no colliders, no influence on our score, physics or camera (the stunt mode
// may glance at one while the local player waits, see StuntMode._updateGlance).
//
// Bandwidth (ghostcodec.ghostRate): 30 B (car) / 92 B (car + ragdoll) per message, 4..15 Hz so that one sender's ghost
// upload stays <= 128 kbps whatever the room size; nothing is sent during the countdown / after the last attempt.
// Receiver: arrival-based jitter buffer (90..400 ms) on net.localTime(), Hermite positions (streamed velocities),
// nlerp rotations, bounded extrapolation; at most MAX_VISIBLE ghosts drawn (nearest to the camera), limbs culled far
// away, ghosts fade out near the camera / over our own car. No per-frame allocations.
//
// Diagnostics: '[ghost] ...' every 2 s with --netStats / --stats / --ghostLog (tx rate + kbps, per-sender rx rate).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { args } from '../../core/env.js';
import { createCarModel } from '../../cars/CarModel.js';
import { getSpec } from '../../vehicle/specs.js';
import { createCharacterParts, restJointOffsets, pickVariant } from '../../ragdoll/character.js';
import {
  GHOST_CHANNEL, RAG_PARTS, RAG_N, HEADER_BYTES, CAR_BYTES, MAX_BYTES, PACKET_OVERHEAD,
  makePose, encodePose, decodePose, makeScratch, ghostRate, makeTimeline, timelineArrive, timelineDelay,
} from './ghostcodec.js';

const BUF = 12;               // samples kept per ghost
const STALE_MS = 1400;        // nothing new for this long -> the ghost fades out (remote is between attempts / done / gone)
const EXTRAP_MS = 220;        // max extrapolation past the newest sample
const MAX_VISIBLE = 12;       // ghosts drawn at once (nearest to the camera)
const LIMB_LOD = 140;         // m from the camera: beyond this the ghost ragdoll keeps only pelvis / torso / head
const CAR_OPACITY = 0.5;
const RAG_OPACITY = 0.85;
const SCORED_STREAM = 2.6;    // s of the scored hold that are still streamed (landing + slide)

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const _offs = restJointOffsets();
// parent-relative joint offsets in stream order (child joint position in the parent's frame)
const REL = RAG_PARTS.map(([name, parent]) => (parent ? _offs[name].clone().sub(_offs[parent]) : new THREE.Vector3()));
const PARENT = RAG_PARTS.map(([, parent]) => (parent ? RAG_PARTS.findIndex(([n]) => n === parent) : -1));
const CORE_PART = RAG_PARTS.map(([name]) => name === 'pelvis' || name === 'torso' || name === 'head');
const HEAD = RAG_PARTS.findIndex(([n]) => n === 'head');

function smooth01(e0, e1, x) { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); }

export class StuntGhosts {
  /** mode: the StuntMode (ctx, localId, phase, localCar, ragdoll, attempt, started, phaseT). */
  constructor(mode) {
    this.mode = mode;
    this.ctx = mode.ctx;
    this.net = mode.ctx.net;
    this.tracks = new Map();           // playerId -> track
    this._geo = new Map();             // carId -> {car, driver} baked geometries (disposed with us)
    this._list = [];                   // reused: tracks sorted by camera distance
    this._tags = [];                   // reused: name tag targets
    this._rx = makePose();
    this._scratch = makeScratch();
    this._tx = { pose: makePose(), buf: new Uint8Array(MAX_BYTES), nextAt: 0, peers: 0, peersAt: -1e9 };
    this._tx.dv = new DataView(this._tx.buf.buffer);
    this._t0 = this._now();
    const a = (() => { try { return args() || {}; } catch { return {}; } })();
    this._logOn = !!(a.netStats || a.stats || a.ghostLog);
    this._posLog = !!a.ghostLog;
    this._st = { t0: this._now(), txMsgs: 0, txBytes: 0, logs: 0 };
    this.disposed = false;
    this._off = null;
    try { this._off = this.net.on?.(GHOST_CHANNEL, (data, from) => { try { this._onPose(data, from); } catch (e) { this._err('rx', e); } }) || null; } catch (e) { console.error('[ghost] subscribe failed', e); }
    // build the other humans' ghosts now (load is a blocking phase anyway): no hitch when their first pose arrives
    try {
      const players = this.ctx.session?.state?.players || {};
      if (this.ctx.session?.isOnline) for (const p of Object.values(players)) if (p && !p.isAI && p.id !== mode.localId) this._track(p.id);
    } catch (e) { console.error('[ghost] precreate', e); }
  }

  _now() { try { return this.net.localTime ? this.net.localTime() : performance.now(); } catch { return performance.now(); } }
  _err(where, e) { this._errs = (this._errs || 0) + 1; if (this._errs <= 3) console.error(`[ghost] ${where}`, e && e.stack || e); }

  // ================================================================== sender
  /** Once per render frame, after the mode updated cars + ragdoll: stream our pose at the budgeted rate. */
  sendStep() {
    const m = this.mode, sess = this.ctx.session, net = this.net;
    if (this.disposed || !sess?.isOnline || !net?.inRoom || !m.started || !m.localCar) return;
    let ph;
    switch (m.phase) {
      case 'runup': ph = 0; break;
      case 'aim': ph = 1; break;
      case 'flight': ph = 2; break;
      case 'scored': if (m.phaseT > SCORED_STREAM) return; ph = 3; break;
      default: return;
    }
    const now = this._now(), T = this._tx;
    if (now - T.peersAt > 1000) { T.peersAt = now; try { T.peers = net.connectedPeerIds ? net.connectedPeerIds().length : 1; } catch { T.peers = 0; } }
    if (!T.peers) return;
    const rag = ph >= 2 ? m.ragdoll : null;
    const bytes = rag ? MAX_BYTES : HEADER_BYTES + CAR_BYTES;
    const hz = ghostRate(bytes, T.peers);
    if (now < T.nextAt) return;
    const iv = 1000 / hz;
    T.nextAt = (T.nextAt > now - iv ? T.nextAt : now) + iv;
    const P = T.pose, car = m.localCar;
    P.phase = ph; P.attempt = m.attempt | 0; P.hz = hz; P.t = now - this._t0;
    P.seated = ph < 2 && !car.driverEjected;
    P.cp[0] = car.position.x; P.cp[1] = car.position.y; P.cp[2] = car.position.z;
    P.cq[0] = car.quaternion.x; P.cq[1] = car.quaternion.y; P.cq[2] = car.quaternion.z; P.cq[3] = car.quaternion.w;
    const cv = car.velocity; P.cv[0] = cv ? cv.x : 0; P.cv[1] = cv ? cv.y : 0; P.cv[2] = cv ? cv.z : 0;
    P.rag = false;
    if (rag) P.rag = this._readRagdoll(rag, P);
    const n = encodePose(P, T.buf, T.dv);
    const sent = net.broadcast(GHOST_CHANNEL, T.buf.slice(0, n), { reliable: false }) || 0;
    this._st.txMsgs++; this._st.txBytes += (n + PACKET_OVERHEAD) * sent;
  }

  _readRagdoll(rag, P) {
    const by = rag.byName;
    if (by && by.pelvis && by.pelvis.mesh) {
      const pm = by.pelvis.mesh.position;
      P.rp[0] = pm.x; P.rp[1] = pm.y; P.rp[2] = pm.z;
      for (let k = 0; k < RAG_N; k++) {
        const part = by[RAG_PARTS[k][0]], o = k * 4;
        const q = part && part.mesh ? part.mesh.quaternion : null;
        if (q) { P.rq[o] = q.x; P.rq[o + 1] = q.y; P.rq[o + 2] = q.z; P.rq[o + 3] = q.w; } else { P.rq[o] = 0; P.rq[o + 1] = 0; P.rq[o + 2] = 0; P.rq[o + 3] = 1; }
      }
    } else {
      // stub ragdoll (no parts): a standing figure on its position
      const p = rag.position || (rag.getPosition && rag.getPosition());
      if (!p) return false;
      P.rp[0] = p.x; P.rp[1] = p.y; P.rp[2] = p.z;
      for (let k = 0; k < RAG_N; k++) { const o = k * 4; P.rq[o] = 0; P.rq[o + 1] = 0; P.rq[o + 2] = 0; P.rq[o + 3] = 1; }
    }
    const v = rag.velocity;
    P.rv[0] = v ? v.x : 0; P.rv[1] = v ? v.y : 0; P.rv[2] = v ? v.z : 0;
    return true;
  }

  // ================================================================== receiver
  _onPose(data, from) {
    if (this.disposed || !(data instanceof Uint8Array) || !from || from === this.mode.localId) return;
    const pose = this._rx;
    if (!decodePose(data, pose, this._scratch)) return;
    const players = this.ctx.session?.state?.players;
    const p = players && players[from];
    if (p && p.isAI) return;
    const tr = this._track(from);
    if (!tr) return;
    const arr = this._now();
    // late packet from the previous attempt (unreliable channel: reordering) -> drop; a newer attempt -> new timeline.
    // Only lower attempts for 1.5 s = the sender restarted its event (rejoin): follow it.
    if (pose.attempt < tr.attempt) {
      if (!tr.lowAt) tr.lowAt = arr;
      if (arr - tr.lowAt < 1500) return;
    }
    tr.lowAt = 0;
    if (pose.attempt !== tr.attempt) { tr.attempt = pose.attempt; this._clear(tr); }
    const tl = timelineArrive(tr.tl, pose.t, arr);
    // the sender's rate hint: a slower rate (ragdoll phase in a big room) must widen the buffer at once, not after ~1 s
    if (pose.hz > 0) { const hi = 1000 / pose.hz; if (tr.tl.interval < hi) tr.tl.interval = hi; }
    tr.rx++; tr.rxBytes += data.length;
    tr.lastArr = arr;
    if (!tr.firstArr) tr.firstArr = arr;
    this._push(tr, tl, pose);
  }

  _clear(tr) { while (tr.buf.length) tr.free.push(tr.buf.pop()); }

  _push(tr, tl, pose) {
    const b = tr.buf;
    if (b.length && tl <= b[b.length - 1].tl) {
      if (tl < b[0].tl) return; // older than everything we still keep
      for (let i = 0; i < b.length; i++) if (b[i].tl === tl) return; // dupe
    }
    const s = tr.free.pop() || (b.length ? b.shift() : null);
    if (!s) return;
    s.tl = tl; copyPose(s.pose, pose);
    let i = b.length;
    while (i > 0 && b[i - 1].tl > tl) i--;
    b.splice(i, 0, s);
  }

  /** Ghost for a player (created on first use). */
  _track(id) {
    let tr = this.tracks.get(id);
    if (tr) return tr;
    if (this.tracks.size >= 24) return null;
    const p = this.ctx.session?.state?.players?.[id] || null;
    tr = {
      id, name: String(p?.name || 'Player').slice(0, 16), color: p?.color || '#ffffff', carId: p?.carId || 'brute',
      tl: makeTimeline(), buf: [], free: [], attempt: 0, lowAt: 0, lastArr: 0, firstArr: 0, rx: 0, rxBytes: 0, rxWin: 0,
      alpha: 0, dist: 1e9, shown: false, phase: 0, hasRag: false, seated: true,
      cp: new THREE.Vector3(), cq: new THREE.Quaternion(), cv: new THREE.Vector3(),
      rp: new THREE.Vector3(), rv: new THREE.Vector3(), rq: new Float64Array(RAG_N * 4),
      anchor: new THREE.Vector3(), watchPos: new THREE.Vector3(), watchVel: new THREE.Vector3(),
      vis: null, refreshAt: 0,
    };
    for (let i = 0; i < BUF; i++) tr.free.push({ tl: 0, pose: makePose() });
    const t0 = performance.now();
    try { tr.vis = this._makeVisual(tr); } catch (e) { this._err('visual', e); }
    this.tracks.set(id, tr);
    console.log(`[ghost] track ${tr.name} (${id}) car=${tr.carId} color=${tr.color} built in ${(performance.now() - t0).toFixed(1)} ms`);
    return tr;
  }

  // ------------------------------------------------------------------ visuals
  _bake(carId) {
    let g = this._geo.get(carId);
    if (g) return g;
    const model = createCarModel(getSpec(carId), { color: '#ffffff', quality: 'low' });
    const root = model.root;
    root.position.set(0, 0, 0); root.quaternion.identity(); root.updateMatrixWorld(true);
    const drv = model.driver && model.driver.root;
    const inDriver = (o) => { for (let n = o; n; n = n.parent) if (n === drv) return true; return false; };
    const shown = (o) => { for (let n = o; n && n !== root; n = n.parent) if (!n.visible) return false; return true; };
    const carGeos = [], drvGeos = [];
    root.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !o.geometry || !shown(o)) return;
      const mat = Array.isArray(o.material) ? o.material[0] : o.material;
      let shade = 0.75;
      if (mat === model.paint) shade = 1;
      else if (mat && mat.transparent) shade = 0.32;           // glass
      else if (mat && mat.color && !mat.map && !mat.vertexColors) { const c = mat.color; shade = 0.3 + 0.7 * Math.min(1, 0.3 * c.r + 0.59 * c.g + 0.11 * c.b + 0.15); }
      const src = o.geometry;
      const geo = src.index ? src.toNonIndexed() : src.clone();
      for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal') geo.deleteAttribute(k);
      if (!geo.attributes.normal) geo.computeVertexNormals();
      geo.applyMatrix4(o.matrixWorld);
      const n = geo.attributes.position.count, col = new Float32Array(n * 3).fill(shade);
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      (drv && inDriver(o) ? drvGeos : carGeos).push(geo);
    });
    const merge = (list) => { if (!list.length) return null; const m = mergeGeometries(list, false); for (const x of list) x.dispose(); if (m) m.computeBoundingSphere(); return m; };
    g = { car: merge(carGeos), driver: merge(drvGeos) };
    try { model.dispose(); } catch {}
    this._geo.set(carId, g);
    return g;
  }

  _makeVisual(tr) {
    const scene = this.ctx.scene;
    const g = this._bake(tr.carId);
    const col = new THREE.Color(tr.color);
    const carMat = new THREE.MeshStandardMaterial({ color: col, vertexColors: true, emissive: col, emissiveIntensity: 0.28, roughness: 0.45, metalness: 0.15, transparent: true, opacity: CAR_OPACITY, depthWrite: false });
    const group = new THREE.Group(); group.name = 'ghost:' + tr.id; group.visible = false;
    let carMesh = null, drvMesh = null;
    if (g.car) { carMesh = new THREE.Mesh(g.car, carMat); carMesh.renderOrder = 3; group.add(carMesh); }
    if (g.driver) { drvMesh = new THREE.Mesh(g.driver, carMat); drvMesh.renderOrder = 3; group.add(drvMesh); }
    scene.add(group);
    // ragdoll: the real character parts (shared cached geometries) with one translucent material per ghost
    const ragMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.02, flatShading: true, transparent: true, opacity: RAG_OPACITY, emissive: col, emissiveIntensity: 0.12 });
    // same face / hair as the remote's real driver (CarModel seeds it from 'carId|color|'), shirt in the player's colour
    const { parts } = createCharacterParts({ shirtColor: tr.color, variant: pickVariant(`${tr.carId}|${tr.color}|`) });
    const rag = new THREE.Group(); rag.name = 'ghostRag:' + tr.id; rag.visible = false;
    const meshes = [];
    for (let k = 0; k < RAG_N; k++) { const mesh = parts[RAG_PARTS[k][0]]; mesh.material = ragMat; mesh.castShadow = false; mesh.renderOrder = 3; rag.add(mesh); meshes.push(mesh); }
    scene.add(rag);
    return { group, carMesh, drvMesh, carMat, rag, meshes, ragMat, col };
  }

  _disposeVisual(tr) {
    const v = tr.vis; if (!v) return;
    try { this.ctx.scene.remove(v.group); this.ctx.scene.remove(v.rag); } catch {}
    try { v.carMat.dispose(); v.ragMat.dispose(); } catch {}
    v.rag.clear(); // part geometries are character.js's shared cache
    tr.vis = null;
  }

  /** Name / colour / car from the session state (players may rename or repaint between events). */
  _refresh(tr, now) {
    if (now < tr.refreshAt) return;
    tr.refreshAt = now + 2000;
    const p = this.ctx.session?.state?.players?.[tr.id];
    if (!p) return;
    if (p.name && p.name !== tr.name) tr.name = String(p.name).slice(0, 16);
    if (p.color && p.color !== tr.color && tr.vis) { tr.color = p.color; tr.vis.col.set(p.color); tr.vis.carMat.color.copy(tr.vis.col); tr.vis.carMat.emissive.copy(tr.vis.col); tr.vis.ragMat.emissive.copy(tr.vis.col); }
  }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    if (this.disposed || !this.tracks.size) { if (this._logOn) this._logStep(); return; }
    const now = this._now();
    const cam = this.ctx.camera;
    const lc = this.mode.localCar;
    const list = this._list; list.length = 0;
    for (const tr of this.tracks.values()) {
      try { this._refresh(tr, now); this._sample(tr, now); } catch (e) { this._err('sample', e); tr.shown = false; }
      const fresh = tr.buf.length > 0 && now - tr.lastArr < STALE_MS;
      tr.alpha += ((fresh ? 1 : 0) - tr.alpha) * Math.min(1, dt * (fresh ? 6 : 3));
      if (!fresh && tr.alpha < 0.02) tr.alpha = 0;
      tr.dist = cam ? cam.position.distanceTo(tr.hasRag ? tr.rp : tr.cp) : 0;
      if (tr.alpha > 0 && tr.vis) list.push(tr); else if (tr.vis) { tr.vis.group.visible = false; tr.vis.rag.visible = false; tr.shown = false; }
    }
    if (list.length > MAX_VISIBLE) list.sort(byDist);
    for (let i = 0; i < list.length; i++) {
      const tr = list[i], v = tr.vis;
      if (i >= MAX_VISIBLE) { v.group.visible = false; v.rag.visible = false; tr.shown = false; continue; }
      // fade near the camera (never a ghost in our face) and over our own car (start line: everyone starts there)
      const dc = cam ? cam.position.distanceTo(tr.cp) : 99;
      let f = tr.alpha * smooth01(2.5, 9, dc);
      if (lc && lc.position.distanceTo(tr.cp) < 4) f *= 0.45;
      v.carMat.opacity = CAR_OPACITY * f;
      v.group.visible = f > 0.02;
      if (v.group.visible) {
        v.group.position.copy(tr.cp); v.group.quaternion.copy(tr.cq);
        if (v.drvMesh) v.drvMesh.visible = tr.seated;
      }
      const showRag = tr.hasRag && tr.alpha > 0.02;
      v.rag.visible = showRag;
      if (showRag) {
        const dr = cam ? cam.position.distanceTo(tr.rp) : 0;
        v.ragMat.opacity = RAG_OPACITY * tr.alpha * smooth01(1.2, 4, dr);
        this._poseRagdoll(tr, dr > LIMB_LOD);
      }
      tr.shown = v.group.visible || showRag;
      // name tag anchor + spectator watch point
      if (showRag) { const h = v.meshes[HEAD].position; tr.anchor.set(h.x, h.y + 0.95, h.z); tr.watchPos.copy(tr.rp); tr.watchVel.copy(tr.rv); }
      else { tr.anchor.set(tr.cp.x, tr.cp.y + 2.4, tr.cp.z); tr.watchPos.copy(tr.cp); tr.watchVel.copy(tr.cv); }
    }
    if (this._logOn) this._logStep();
  }

  /** Interpolate the buffered poses at (now - jitter delay) into tr.cp/cq/cv (+ ragdoll). */
  _sample(tr, now) {
    const b = tr.buf;
    if (!b.length) return;
    const rt = now - timelineDelay(tr.tl);
    while (b.length > 2 && b[1].tl <= rt) tr.free.push(b.shift());
    const a = b[0];
    if (b.length === 1 || rt <= a.tl) { this._hold(tr, a.pose, Math.max(0, rt - a.tl)); return; }
    const c = b[1];
    if (rt >= c.tl) { this._hold(tr, c.pose, rt - c.tl); return; }
    const A = a.pose, C = c.pose;
    const span = Math.max(1, c.tl - a.tl), k = (rt - a.tl) / span, ds = span / 1000;
    const near = k < 0.5 ? A : C;
    tr.phase = near.phase; tr.seated = near.seated;
    // new attempt / teleport between the two samples: cut instead of sweeping across the stadium
    const jx = C.cp[0] - A.cp[0], jy = C.cp[1] - A.cp[1], jz = C.cp[2] - A.cp[2];
    const sp = Math.hypot(A.cv[0], A.cv[1], A.cv[2]) + Math.hypot(C.cv[0], C.cv[1], C.cv[2]);
    if (A.attempt !== C.attempt || jx * jx + jy * jy + jz * jz > (8 + sp * ds) ** 2) { this._hold(tr, k < 0.5 ? A : C, 0); return; }
    hermite(tr.cp, A.cp, A.cv, C.cp, C.cv, k, ds);
    tr.cv.set(A.cv[0] + (C.cv[0] - A.cv[0]) * k, A.cv[1] + (C.cv[1] - A.cv[1]) * k, A.cv[2] + (C.cv[2] - A.cv[2]) * k);
    nlerpInto(tr.cq, A.cq, 0, C.cq, 0, k);
    if (A.rag && C.rag) {
      const rj = Math.hypot(C.rp[0] - A.rp[0], C.rp[1] - A.rp[1], C.rp[2] - A.rp[2]);
      const rs = Math.hypot(A.rv[0], A.rv[1], A.rv[2]) + Math.hypot(C.rv[0], C.rv[1], C.rv[2]);
      const kk = rj > 6 + rs * ds ? (k < 0.5 ? 0 : 1) : k;
      hermite(tr.rp, A.rp, A.rv, C.rp, C.rv, kk, ds);
      tr.rv.set(A.rv[0] + (C.rv[0] - A.rv[0]) * kk, A.rv[1] + (C.rv[1] - A.rv[1]) * kk, A.rv[2] + (C.rv[2] - A.rv[2]) * kk);
      for (let i = 0; i < RAG_N; i++) nlerpArr(tr.rq, i * 4, A.rq, C.rq, kk);
      tr.hasRag = true;
    } else if (near.rag || C.rag) {
      const R = C.rag ? C : A;
      tr.rp.set(R.rp[0], R.rp[1], R.rp[2]); tr.rv.set(R.rv[0], R.rv[1], R.rv[2]);
      for (let i = 0; i < RAG_N * 4; i++) tr.rq[i] = R.rq[i];
      tr.hasRag = true;
    } else tr.hasRag = false;
  }

  /** Hold (or briefly extrapolate) one sample. */
  _hold(tr, P, ms) {
    const dt = Math.min(EXTRAP_MS, ms) / 1000;
    tr.phase = P.phase; tr.seated = P.seated;
    tr.cp.set(P.cp[0] + P.cv[0] * dt, P.cp[1] + P.cv[1] * dt, P.cp[2] + P.cv[2] * dt);
    tr.cv.set(P.cv[0], P.cv[1], P.cv[2]);
    tr.cq.set(P.cq[0], P.cq[1], P.cq[2], P.cq[3]);
    tr.hasRag = P.rag;
    if (P.rag) {
      tr.rp.set(P.rp[0] + P.rv[0] * dt, P.rp[1] + P.rv[1] * dt, P.rp[2] + P.rv[2] * dt);
      tr.rv.set(P.rv[0], P.rv[1], P.rv[2]);
      for (let i = 0; i < RAG_N * 4; i++) tr.rq[i] = P.rq[i];
    }
  }

  /** Forward kinematics: pelvis position + per-part world rotations -> part meshes. */
  _poseRagdoll(tr, coreOnly) {
    const M = tr.vis.meshes, q = tr.rq;
    for (let k = 0; k < RAG_N; k++) {
      const mesh = M[k];
      if (coreOnly && !CORE_PART[k]) { mesh.visible = false; continue; }
      mesh.visible = true;
      const o = k * 4;
      mesh.quaternion.set(q[o], q[o + 1], q[o + 2], q[o + 3]);
      const pk = PARENT[k];
      if (pk < 0) mesh.position.copy(tr.rp);
      else { const pm = M[pk]; mesh.position.copy(REL[k]).applyQuaternion(pm.quaternion).add(pm.position); }
    }
  }

  // ------------------------------------------------------------------ queries
  /** Name tag targets for src/ui/nametags.js: [{id, name, color, x, y, z, alpha}] (reused objects). */
  nameTagTargets() {
    const out = this._tags;
    let n = 0;
    for (const tr of this.tracks.values()) {
      if (!tr.shown || tr.alpha < 0.05) continue;
      let o = out[n]; if (!o) { o = { id: '', name: '', color: '#fff', x: 0, y: 0, z: 0, alpha: 1 }; out[n] = o; }
      o.id = tr.id; o.name = tr.name; o.color = tr.color; o.x = tr.anchor.x; o.y = tr.anchor.y; o.z = tr.anchor.z; o.alpha = tr.alpha;
      n++;
    }
    out.length = n;
    return out;
  }

  /** The most interesting live ghost to watch (flight > aim > runup), or null. */
  pickWatch(prefer = null) {
    let best = null, bestS = -1;
    const now = this._now();
    for (const tr of this.tracks.values()) {
      if (!tr.buf.length || now - tr.lastArr > STALE_MS || tr.alpha < 0.3) continue;
      let s = tr.phase === 2 ? 3 : tr.phase === 3 ? 2.2 : tr.phase === 1 ? 2.5 : 1;
      if (tr === prefer) s += 0.6; // stickiness: don't flip between two equally interesting ghosts
      if (s > bestS) { bestS = s; best = tr; }
    }
    return best;
  }

  /** Per-sender receive stats (tests / --netStats). */
  _logStep() {
    const st = this._st, now = this._now();
    const secs = (now - st.t0) / 1000;
    if (secs < 2) return;
    const parts = [];
    let vis = 0;
    for (const tr of this.tracks.values()) {
      if (tr.shown) vis++;
      const hz = (tr.rx - tr.rxWin) / secs;
      tr.rxWin = tr.rx;
      if (!tr.rx) { parts.push(`${tr.name.replace(/\s+/g, '_')}=never`); continue; }
      parts.push(`${tr.name.replace(/\s+/g, '_')}=${hz.toFixed(1)}Hz(age${Math.round(now - tr.lastArr)},buf${tr.buf.length},delay${Math.round(timelineDelay(tr.tl))},${['runup', 'aim', 'flight', 'scored'][tr.phase]}${tr.hasRag ? '+rag' : ''},att${tr.attempt}${tr.shown ? ',shown' : ''}${this._posLog ? `,car${fmtV(tr.cp)}${tr.hasRag ? ',rag' + fmtV(tr.rp) : ''},cam${Math.round(tr.dist)}m` : ''})`);
    }
    const kbps = st.txBytes * 8 / 1000 / secs, txHz = st.txMsgs / secs;
    let me = '';
    if (this._posLog) { const lc = this.mode.localCar, r = this.mode.R; me = ` me=car${lc ? fmtV(lc.position) : '-'}${this.mode.ragdoll && r ? ',rag' + fmtV(r.pos) : ''}`; }
    if (st.txMsgs || this.tracks.size) console.log(`[ghost] tx=${txHz.toFixed(1)}Hz ${kbps.toFixed(1)}kbps peers=${this._tx.peers} phase=${this.mode.phase}${me} rx: ${parts.join(' ') || '-'} visible=${vis}/${this.tracks.size}`);
    st.t0 = now; st.txMsgs = 0; st.txBytes = 0;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    try { this._off?.(); } catch {}
    for (const tr of this.tracks.values()) this._disposeVisual(tr);
    this.tracks.clear();
    for (const g of this._geo.values()) { try { g.car?.dispose(); g.driver?.dispose(); } catch {} }
    this._geo.clear();
  }
}

function byDist(a, b) { return a.dist - b.dist; }
function fmtV(v) { return `(${v.x.toFixed(0)},${v.y.toFixed(1)},${v.z.toFixed(0)})`; }

function copyPose(d, s) {
  d.phase = s.phase; d.rag = s.rag; d.seated = s.seated; d.attempt = s.attempt; d.hz = s.hz; d.t = s.t;
  d.cp.set(s.cp); d.cq.set(s.cq); d.cv.set(s.cv);
  if (s.rag) { d.rp.set(s.rp); d.rv.set(s.rv); d.rq.set(s.rq); }
}

/** Cubic Hermite between (p0, v0) and (p1, v1) over ds seconds at k in [0,1] -> out (Vector3). */
function hermite(out, p0, v0, p1, v1, k, ds) {
  const k2 = k * k, k3 = k2 * k;
  const h00 = 2 * k3 - 3 * k2 + 1, h10 = k3 - 2 * k2 + k, h01 = -2 * k3 + 3 * k2, h11 = k3 - k2;
  out.set(
    h00 * p0[0] + h10 * ds * v0[0] + h01 * p1[0] + h11 * ds * v1[0],
    h00 * p0[1] + h10 * ds * v0[1] + h01 * p1[1] + h11 * ds * v1[1],
    h00 * p0[2] + h10 * ds * v0[2] + h01 * p1[2] + h11 * ds * v1[2],
  );
}

function nlerpInto(q, a, ao, c, co, k) {
  const d = a[ao] * c[co] + a[ao + 1] * c[co + 1] + a[ao + 2] * c[co + 2] + a[ao + 3] * c[co + 3];
  const s = d < 0 ? -1 : 1;
  let x = a[ao] + (c[co] * s - a[ao]) * k, y = a[ao + 1] + (c[co + 1] * s - a[ao + 1]) * k;
  let z = a[ao + 2] + (c[co + 2] * s - a[ao + 2]) * k, w = a[ao + 3] + (c[co + 3] * s - a[ao + 3]) * k;
  const l = Math.hypot(x, y, z, w) || 1;
  q.set(x / l, y / l, z / l, w / l);
}

function nlerpArr(out, o, a, c, k) {
  const d = a[o] * c[o] + a[o + 1] * c[o + 1] + a[o + 2] * c[o + 2] + a[o + 3] * c[o + 3];
  const s = d < 0 ? -1 : 1;
  const x = a[o] + (c[o] * s - a[o]) * k, y = a[o + 1] + (c[o + 1] * s - a[o + 1]) * k;
  const z = a[o + 2] + (c[o + 2] * s - a[o + 2]) * k, w = a[o + 3] + (c[o + 3] * s - a[o + 3]) * k;
  const l = Math.hypot(x, y, z, w) || 1;
  out[o] = x / l; out[o + 1] = y / l; out[o + 2] = z / l; out[o + 3] = w / l;
}

export { hermite as _hermite, nlerpArr as _nlerpArr };
