// WORLD SYNC: people, props and debris stay the same on every peer without every machine simulating all of it.
//
// Cars stay owner-authoritative (Replicator). Everything else uses one simulator per object:
//   - The peer whose car is closest owns the bubble (sticky by 16 m, so four players standing together
//     do not trade the master every frame). That peer runs the real physics. The others display it.
//   - Your own car takes an object over when you are clearly closer than the current owner, so a hit
//     you make is immediate. The previous owner stops when it sees your higher generation.
//   - Off-screen (no other player within ~70 m) the owner still simulates, but only sends a few keyframes
//     a second, and one settle pose once the body sleeps. Nobody else spends solver time on it.
//   - Walkers on their shared schedule need no packets (the clock already matches). Dodges and flees are
//     predicted locally and pulled onto the master's pose, because that motion is cheap.
//   - Remote ragdolls are not simulated. The owner streams the torso; receivers move a frozen pose and
//     bake the corpse when it settles.
//   - Debris does not collide with cars. Receivers show the owner's pieces as scripted flyers and keep
//     the rubble pose, instead of running a second solver.
//
// AI cars are spread across connected humans (SessionCore), so the crashes they cause are spread too:
// each peer simulates the props its own cars actually touch. Remote cars do not collide with props.
import { RAPIER, groups, G, DEFAULT_GROUPS } from '../physics/physics.js';

const REMOTE_PROP = groups(G.PROP, G.STATIC | G.CAR | G.RAGDOLL);
const qn = (v, s) => Math.round(v * s) / s;

export class WorldSync {
  constructor(ctx) {
    this.ctx = ctx;
    this.propIn = new Map();   // gi -> sample
    this.ragIn = new Map();    // roster id -> sample
    this.walkIn = new Map();   // roster id -> sample
    this._sticky = new Map();
    this._yield = new Map();
    this._holds = [];          // debris settle repeats
    this._hbuf = [];
    this._n = 0;
    this._pc = 0;
    this._off = null;
    try { this._off = ctx.net?.on?.('wld', (d, from) => this._on(d, from)); } catch (e) { console.error('[wld] init', e); }
  }

  get localId() { return this.ctx.net?.localId; }

  get online() {
    const s = this.ctx.session, g = this.ctx.game, m = g?.mode;
    return !!(s && s.isOnline && this.ctx.net?.inRoom && m && !m.isAttract && !g.attract);
  }

  now() {
    try { return this.ctx.net.localTime ? this.ctx.net.localTime() : performance.now(); } catch { return performance.now(); }
  }

  dispose() { try { this._off?.(); } catch {} this._off = null; this.propIn.clear(); this.ragIn.clear(); this.walkIn.clear(); }

  _props() { return this.ctx.game?.mode?.track?.props || null; }

  _humans() {
    const mode = this.ctx.game?.mode;
    const out = this._hbuf; out.length = 0;
    const players = this.ctx.session?.state?.players;
    if (!mode?.cars || !players) return out;
    for (const car of mode.cars.values()) {
      const p = players[car.playerId];
      if (!p || p.isAI || p.spectator || !p.connected) continue;
      const pos = car.position;
      if (!pos) continue;
      out.push({ id: car.playerId, x: pos.x, z: pos.z });
    }
    return out;
  }

  _human(id) {
    const H = this._humans();
    for (let i = 0; i < H.length; i++) if (H[i].id === id) return H[i];
    return null;
  }

  /** Squared distance from (x,z) to the nearest OTHER human. Infinity when we are alone. */
  _nearOther(x, z) {
    const H = this._humans();
    const me = this.localId;
    let best = Infinity;
    for (let i = 0; i < H.length; i++) {
      if (H[i].id === me) continue;
      const d = (H[i].x - x) ** 2 + (H[i].z - z) ** 2;
      if (d < best) best = d;
    }
    return best;
  }

  /** Bubble master: closest connected human, sticky by 16 m. */
  masterOf(x, z, key) {
    const H = this._humans();
    const me = this.localId;
    if (!H.length) return me;
    let best = H[0], bd = (H[0].x - x) ** 2 + (H[0].z - z) ** 2;
    for (let i = 1; i < H.length; i++) {
      const d = (H[i].x - x) ** 2 + (H[i].z - z) ** 2;
      if (d < bd - 0.01 || (Math.abs(d - bd) <= 0.01 && H[i].id < best.id)) { best = H[i]; bd = d; }
    }
    const prev = this._sticky.get(key);
    if (prev) {
      for (let i = 0; i < H.length; i++) if (H[i].id === prev) {
        const cd = (H[i].x - x) ** 2 + (H[i].z - z) ** 2;
        if (cd < bd + 256) return prev;
        break;
      }
    }
    this._sticky.set(key, best.id);
    return best.id;
  }

  // ------------------------------------------------------------------ receive
  _on(d, from) {
    if (!d || !this.online || from === this.localId) return;
    const now = this.now();
    const owner = from;
    if (Array.isArray(d.p)) {
      for (const a of d.p) this._takeProp(a, owner, now);
    }
    if (Array.isArray(d.d)) {
      for (const a of d.d) this._takeDebris(a, owner);
    }
    if (Array.isArray(d.k)) {
      for (const a of d.k) this._takeWalker(a, owner, now);
    }
    if (Array.isArray(d.r)) {
      for (const a of d.r) this._takeRag(a, owner, now);
    }
  }

  _takeProp(a, owner, now) {
    if (!a || a.length < 12) return;
    const gi = a[0] | 0, g = a[11] | 0;
    const prev = this.propIn.get(gi);
    if (prev && (g < prev.g || (g === prev.g && owner > prev.owner && now - prev.at < 250))) return;
    this.propIn.set(gi, {
      owner, g, at: now, settle: !!a[12],
      x: +a[1], y: +a[2], z: +a[3], qx: +a[4], qy: +a[5], qz: +a[6], qw: +a[7] || 1,
      vx: +a[8] || 0, vy: +a[9] || 0, vz: +a[10] || 0,
    });
  }

  _takeDebris(a, owner) {
    if (!a || a.length < 12) return;
    const debris = this.ctx.debris;
    if (!debris?.spawnProxy) return;
    const key = owner + ':' + (a[0] | 0);
    debris.spawnProxy(key, {
      x: +a[1], y: +a[2], z: +a[3], qx: +a[4], qy: +a[5], qz: +a[6], qw: +a[7] || 1,
      hx: +a[8] || 0.1, hy: +a[9] || 0.1, hz: +a[10] || 0.1, color: a[11] | 0, settle: !!a[12],
    });
  }

  _takeWalker(a, owner, now) {
    if (!a || a.length < 5) return;
    const id = a[0] | 0;
    if (owner < this.localId) this._yield.set(id, now + 600);
    const prev = this.walkIn.get(id);
    if (prev && owner > prev.owner && now - prev.at < 300 && owner > this.localId) return;
    if ((a[4] | 0) === 0 && !(a[6] | 0)) { this.walkIn.delete(id); return; }
    this.walkIn.set(id, { owner, at: now, x: +a[1], z: +a[2], yaw: +a[3], state: a[4] | 0, free: !!(a[5] | 0) });
  }

  _takeRag(a, owner, now) {
    if (!a || a.length < 8) return;
    const id = a[0] | 0;
    if (id < 0) return;
    const prev = this.ragIn.get(id);
    if (prev && owner > prev.owner && now - prev.at < 300) return;
    this.ragIn.set(id, {
      owner, at: now, settle: !!(a[8] | 0),
      x: +a[1], y: +a[2], z: +a[3], qx: +a[4], qy: +a[5], qz: +a[6], qw: +a[7] || 1,
    });
  }

  ragPose(id) { return this.ragIn.get(id) || null; }

  // ------------------------------------------------------------------ simulate / display
  preStep() {
    if (!this.online) return;
    const props = this._props();
    if (!props) return;
    const now = this.now();
    const car = this.ctx.game.mode.localCar;
    for (const [gi, s] of this.propIn) {
      if (now - s.at > 500) { this.propIn.delete(gi); continue; }
      const p = props.props[gi];
      if (!p || p.broken || !p.body) continue;
      if ((p.netG | 0) > s.g) continue;
      if ((p.netG | 0) === s.g && p.netOwner && s.owner > p.netOwner) continue;
      let grab = false;
      if (car && car.isLocal && car.position) {
        let tx, tz;
        try { const t = p.body.translation(); tx = t.x; tz = t.z; } catch { tx = s.x; tz = s.z; }
        const dx = car.position.x - tx, dz = car.position.z - tz, d = dx * dx + dz * dz;
        if (d < 49) {
          const owner = this._human(s.owner);
          const od = owner ? (owner.x - tx) ** 2 + (owner.z - tz) ** 2 : 1e12;
          if (d + 4 < od) grab = true;
        }
      }
      if (grab) {
        p.netG = s.g + 1; p.netOwner = this.localId;
        this._asLocal(p);
        if (!p.awake) props._activate(p, false);
        try { p.body.setLinvel({ x: s.vx, y: s.vy, z: s.vz }, true); p.body.wakeUp(); } catch {}
        continue;
      }
      p.netG = s.g; p.netOwner = s.owner;
      if (s.settle) {
        this._asLocal(p);
        try {
          p.body.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
          p.body.setRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw }, true);
          p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
          p.body.sleep();
        } catch {}
        this.propIn.delete(gi);
        continue;
      }
      const age = Math.min(0.2, Math.max(0, (now - s.at) / 1000));
      const x = s.x + s.vx * age, y = s.y + s.vy * age, z = s.z + s.vz * age;
      if (!p.awake) props._activate(p, false);
      this._asRemote(p);
      try {
        const cur = p.body.translation();
        const ex = x - cur.x, ey = y - cur.y, ez = z - cur.z;
        if (ex * ex + ey * ey + ez * ez > 4) {
          p.body.setTranslation({ x, y, z }, true);
          p.body.setRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw }, true);
        }
        p.body.setNextKinematicTranslation({ x, y, z });
        p.body.setNextKinematicRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw });
        p.body.wakeUp();
      } catch {}
    }
  }

  _asRemote(p) {
    if (p.remote) return;
    p.remote = true;
    try {
      p.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      p.body.setGravityScale(0, true);
      p.collider?.setCollisionGroups(REMOTE_PROP);
    } catch (e) { if (!this._typeErr) { this._typeErr = true; console.error('[wld] kinematic prop', e); } }
  }

  _asLocal(p) {
    if (!p.remote) return;
    p.remote = false;
    try {
      p.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      p.body.setGravityScale(1, true);
      p.collider?.setCollisionGroups(DEFAULT_GROUPS.prop);
      p.body.wakeUp();
    } catch (e) { if (!this._typeErr) { this._typeErr = true; console.error('[wld] dynamic prop', e); } }
  }

  postStep() {
    if (!this.online) return;
    this._n++;
    const me = this.localId;
    const P = [], D = [], K = [], R = [];
    try { this._sendProps(P); } catch (e) { console.error('[wld] props', e); }
    try { this._sendDebris(D); } catch (e) { console.error('[wld] debris', e); }
    try { this._sendWalkers(K); } catch (e) { console.error('[wld] walkers', e); }
    try { this._sendRags(R); } catch (e) { console.error('[wld] rags', e); }
    if (!P.length && !D.length && !K.length && !R.length) return;
    try { this.ctx.net.broadcast('wld', { o: me, p: P, d: D, k: K, r: R }, { reliable: false }); } catch {}
  }

  _sendProps(out) {
    const props = this._props();
    const A = props?.active;
    if (!A?.length) return;
    const me = this.localId;
    const n = A.length;
    let sent = 0;
    for (let k = 0; k < n && sent < 18; k++) {
      const p = A[(this._pc + k) % n];
      if (!p || p.remote || p.broken || !p.body) continue;
      let t, r, v, sleep = false;
      try { t = p.body.translation(); r = p.body.rotation(); v = p.body.linvel(); sleep = p.body.isSleeping(); } catch { continue; }
      const far = this._nearOther(t.x, t.z);
      if (far > 1e16) continue;
      const stride = far > 4900 ? 15 : far > 1225 ? 8 : 3;
      if ((this._n % stride) !== ((p.gi | 0) % stride)) continue;
      if (!p.netG) { p.netG = 1; p.netOwner = me; }
      out.push([
        p.gi | 0, qn(t.x, 50), qn(t.y, 50), qn(t.z, 50),
        qn(r.x, 1000), qn(r.y, 1000), qn(r.z, 1000), qn(r.w, 1000),
        qn(v.x, 50), qn(v.y, 50), qn(v.z, 50), p.netG | 0, sleep ? 1 : 0,
      ]);
      sent++;
    }
    this._pc = (this._pc + 18) % n;
  }

  _sendDebris(out) {
    const debris = this.ctx.debris;
    if (!debris) return;
    const now = this.now();
    const Q = debris.netOut;
    if (Q?.length) {
      for (const s of Q) this._holds.push({ s, until: now + 1600 });
      Q.length = 0;
    }
    if (this._holds.length > 48) this._holds.splice(0, this._holds.length - 48);
    for (let i = this._holds.length - 1; i >= 0 && out.length < 10; i--) {
      const h = this._holds[i];
      if (h.until < now) { this._holds.splice(i, 1); continue; }
      if ((this._n % 8) !== (i % 8)) continue;
      out.push(h.s);
    }
    const live = debris.live;
    let sent = out.length;
    if (live) {
      for (let i = live.length - 1; i >= 0 && sent < 16; i--) {
        const b = debris.boxes[live[i]];
        if (!b || !b.netId || b.driven || !b.body) continue;
        let t, r;
        try { t = b.body.translation(); r = b.body.rotation(); } catch { continue; }
        const far = this._nearOther(t.x, t.z);
        if (far > 6400) continue; // off-screen: the settle pose (netOut) is enough
        const stride = far > 1600 ? 10 : 4;
        if ((this._n % stride) !== (b.netId % stride)) continue;
        out.push([
          b.netId, qn(t.x, 50), qn(t.y, 50), qn(t.z, 50),
          qn(r.x, 1000), qn(r.y, 1000), qn(r.z, 1000), qn(r.w, 1000),
          qn(b.hx, 100), qn(b.hy, 100), qn(b.hz, 100), b.color | 0, 0,
        ]);
        sent++;
      }
    }
    const F = debris.flyers;
    if (F) {
      for (let i = F.length - 1; i >= 0 && sent < 16; i--) {
        const f = F[i];
        if (!f || !f.netId || f.driven) continue;
        const far = this._nearOther(f.x, f.z);
        if (far > 6400) continue;
        const stride = far > 1600 ? 10 : 4;
        if ((this._n % stride) !== (f.netId % stride)) continue;
        out.push([
          f.netId, qn(f.x, 50), qn(f.y, 50), qn(f.z, 50),
          qn(f.qx, 1000), qn(f.qy, 1000), qn(f.qz, 1000), qn(f.qw, 1000),
          qn(f.hx, 100), qn(f.hy, 100), qn(f.hz, 100), f.color | 0, 0,
        ]);
        sent++;
      }
    }
  }

  _sendWalkers(out) {
    const crowd = this.ctx.game?.mode?.blood?.crowd;
    if (!crowd) return;
    const now = this.now();
    const ws = crowd.walkers;
    for (let i = 0; i < crowd.count && out.length < 16; i++) {
      const w = ws[i];
      if (!w || w.id < 0) continue;
      if ((this._yield.get(w.id) || 0) > now) continue;
      const off = !!(w.free || w.panic > 0.4 || w.state !== 0);
      if (!off && !w._netAnnounced) continue;
      if (this.masterOf(w.x, w.z, 'w' + w.id) !== this.localId) continue;
      const far = this._nearOther(w.x, w.z);
      if (far > 1e16) continue;
      const stride = !off ? 1 : far > 4900 ? 12 : 4;
      if (stride !== 1 && (this._n % stride) !== (Math.abs(w.id) % stride)) continue;
      out.push([w.id | 0, qn(w.x, 50), qn(w.z, 50), qn(w.yaw || 0, 200), w.state | 0, off && w.free ? 1 : 0, off ? 1 : 0]);
      w._netAnnounced = off ? 1 : 0;
    }
  }

  /** Local prediction pulled onto the bubble master's pose. Schedule motion is already identical. */
  correctWalkers(crowd, dt) {
    if (!this.online || !crowd) return;
    const now = this.now();
    const ws = crowd.walkers;
    for (let i = 0; i < crowd.count; i++) {
      const w = ws[i];
      const s = w ? this.walkIn.get(w.id) : null;
      if (!s) continue;
      if (now - s.at > 700) { this.walkIn.delete(w.id); continue; }
      if ((this._yield.get(w.id) || 0) <= now && this.masterOf(w.x, w.z, 'w' + w.id) === this.localId) continue;
      const dx = s.x - w.x, dz = s.z - w.z;
      if (dx * dx + dz * dz > 16) { w.x = s.x; w.z = s.z; }
      else {
        const k = Math.min(1, dt * 8);
        w.x += dx * k; w.z += dz * k;
      }
      w.state = s.state;
      w.free = s.free;
      if (s.state === 2) w.panic = Math.max(w.panic, 1);
      if (Number.isFinite(s.yaw)) w.yaw = s.yaw;
      try { crowd._ground(w); } catch {}
    }
  }

  _sendRags(out) {
    const rags = this.ctx.game?.mode?.blood?.rags;
    if (!rags?.length) return;
    for (let i = 0; i < rags.length && out.length < 8; i++) {
      const rag = rags[i];
      if (!rag || rag.remote || rag._netDone || (rag.id | 0) < 0) continue;
      const rd = rag.rd;
      const body = rd?.torso || rd?.pelvis;
      if (!body?.translation) continue;
      let t, rot, rest = false;
      try { t = body.translation(); rot = body.rotation?.() || { x: 0, y: 0, z: 0, w: 1 }; rest = !!rd.isResting; } catch { continue; }
      const far = this._nearOther(t.x, t.z);
      if (far > 1e16) continue;
      const stride = rest || far > 4900 ? 12 : 4;
      if ((this._n % stride) !== (i % stride)) continue;
      out.push([
        rag.id | 0, qn(t.x, 50), qn(t.y, 50), qn(t.z, 50),
        qn(rot.x, 1000), qn(rot.y, 1000), qn(rot.z, 1000), qn(rot.w, 1000), rest ? 1 : 0,
      ]);
      if (rest) rag._netDone = true;
    }
  }
}
