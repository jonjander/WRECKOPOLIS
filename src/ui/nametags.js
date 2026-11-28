// Floating NAME TAGS over the other HUMAN players (owned by UI). A DOM overlay layer under the HUD: zero draw calls,
// crisp text at every render quality, and no per-frame allocations (positions / scale / opacity go through reused CSS
// Typed OM values; text and colour only change when a slot gets another player).
//
// Targets: mode.nameTagTargets() -> [{id, name, color, x, y, z, alpha}] if the mode has it (stunt ghosts), otherwise
// every car in mode.cars whose session player is a human other than us (race, derby, spectating).
// Rules: hidden behind the camera / off screen; nearest MAX_TAGS only; scaled down and faded with distance (gone past
// FAR1); beyond NEAR_ALWAYS a tag that is occluded by static world geometry fades out (one ray per frame, round robin);
// close tags stay visible through walls so you can find your friend behind a building.
//
//   const tags = new NameTags(ui); tags.update(dt) (every frame, after the camera moved); tags.dispose()
//   --tagLog: log what is shown every 2 s     --tagBench: time + heap delta of 20000 update() calls once in game
import * as THREE from 'three';
import { RAPIER, G, groups } from '../physics/physics.js';
import { args } from '../core/env.js';

const MAX_TAGS = 8;
const NEAR_ALWAYS = 45;      // m: closer tags ignore occlusion
const FAR0 = 140, FAR1 = 230; // m: fade-out band
const OCC_RAY = groups(G.WHEELRAY, G.STATIC);
const STYLE = `
.wk-ntags{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:hidden;contain:strict}
.wk-ntag{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform,opacity}
.wk-ntag[hidden]{display:none}
.wk-ntag .b{position:absolute;left:0;bottom:.62em;transform:translateX(-50%);white-space:nowrap;padding:.16em .55em .1em;
  font:400 max(13px,1.32rem)/1 'Russo One','Bungee',Impact,sans-serif;letter-spacing:.05em;color:var(--tc,#fff);
  background:rgba(14,10,44,.64);border-radius:.38em;border-bottom:.2em solid var(--pc,#fff);
  text-shadow:.07em .07em 0 #000,0 0 .3em rgba(0,0,0,.85)}
.wk-ntag .b::after{content:'';position:absolute;left:50%;bottom:-.78em;margin-left:-.42em;border:.42em solid transparent;border-top-color:var(--pc,#fff)}
`;

const _v = new THREE.Vector3();
function smooth01(e0, e1, x) { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); }

const _readable = new Map();
/** Text colour for a player colour: dark paints (midnight, navy, oxblood...) are lightened so they read on the dark pill. */
export function readableColor(hex) {
  let r = _readable.get(hex);
  if (r) return r;
  const c = new THREE.Color();
  try { c.set(hex); } catch { c.set('#ffffff'); }
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; // (linear)
  if (lum < 0.12) c.lerp(new THREE.Color(1, 1, 1), 0.55 - lum * 2);
  r = '#' + c.getHexString();
  _readable.set(hex, r);
  return r;
}

export class NameTags {
  constructor(ui) {
    this.ui = ui;
    this.game = ui.game;
    if (!document.getElementById('wk-ntag-css')) { const st = document.createElement('style'); st.id = 'wk-ntag-css'; st.textContent = STYLE; document.head.appendChild(st); }
    this.el = document.createElement('div');
    this.el.className = 'wk-ntags';
    this.typed = typeof CSSTranslate === 'function' && typeof CSSScale === 'function' && typeof CSSTransformValue === 'function' && !!this.el.attributeStyleMap && typeof CSS !== 'undefined' && typeof CSS.px === 'function';
    this.pool = [];
    for (let i = 0; i < MAX_TAGS; i++) this.pool.push(this._makeSlot());
    this._cands = [];
    this._targets = [];
    this._occ = new Map();       // target id -> {occ, f, seen}
    this._rr = 0;
    this._ray = null;
    this._frame = 0;
    this._shown = 0;
    this._logT = 0;
    this._on = true;
    let a = {}; try { a = args() || {}; } catch {}
    this._log = !!a.tagLog;
    this._bench = !!a.tagBench;
    this._dbg = !!a.tagDebug; // test: a small 3D sphere at every shown tag's anchor (projection check in screenshots)
  }

  _makeSlot() {
    const el = document.createElement('div');
    el.className = 'wk-ntag';
    el.hidden = true;
    const b = document.createElement('div'); b.className = 'b';
    const txt = document.createTextNode('');
    b.appendChild(txt); el.appendChild(b);
    this.el.appendChild(el);
    const s = { el, txt, id: null, name: null, color: null, x: NaN, y: NaN, sc: NaN, op: NaN, hidden: true };
    if (this.typed) {
      s.tx = CSS.px(0); s.ty = CSS.px(0); s.sx = CSS.number(1); s.sy = CSS.number(1);
      s.tf = new CSSTransformValue([new CSSTranslate(s.tx, s.ty), new CSSScale(s.sx, s.sy)]);
      s.opv = CSS.number(1);
    }
    return s;
  }

  _hide(s) { if (!s.hidden) { s.hidden = true; s.el.hidden = true; } }

  /** Targets derived from the mode's cars: every other human's car (race / derby / spectating). */
  _carTargets(mode) {
    const out = this._targets;
    const g = this.game, players = g.session?.state?.players, me = g.net?.localId;
    let n = 0;
    if (players && mode.cars) {
      for (const car of mode.cars.values()) {
        if (!car || car === mode.localCar || car.playerId === me) continue;
        const p = players[car.playerId];
        if (!p || p.isAI || !car.object || !car.object.parent || !car.position) continue;
        let o = out[n]; if (!o) { o = { id: '', name: '', color: '#fff', x: 0, y: 0, z: 0, alpha: 1 }; out[n] = o; }
        const h = car.spec && car.spec.dims && car.spec.dims.height > 0 ? car.spec.dims.height : 1.5;
        o.id = car.id; o.name = p.name || car.name || 'Player'; o.color = p.color || car.color || '#ffffff';
        o.x = car.position.x; o.y = car.position.y + h + 0.9; o.z = car.position.z;
        o.alpha = p.connected === false ? 0.55 : 1;
        n++;
      }
    }
    out.length = n;
    return out;
  }

  update(dt) {
    this._frame++;
    const g = this.game, mode = g.mode, ui = this.ui;
    const on = !!(mode && g.ctx && !g.attract && ui.hud?.visible && (ui.screen === 'hud' || ui.screen === 'pause'));
    if (!on) { if (this._on) { this._on = false; for (const s of this.pool) this._hide(s); this._shown = 0; } return; }
    this._on = true;
    let targets;
    try { targets = typeof mode.nameTagTargets === 'function' ? mode.nameTagTargets() : this._carTargets(mode); } catch (e) { targets = null; if (!this._errOnce) { this._errOnce = true; console.error('[tags] targets', e); } }
    const cam = g.camera;
    if (!targets || !cam) { for (const s of this.pool) this._hide(s); return; }
    cam.updateMatrixWorld(); // the rig moved the camera this frame; the renderer only refreshes the matrices when drawing
    const W = window.innerWidth, H = window.innerHeight;
    const C = this._cands;
    let nc = 0;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (!t || !(t.alpha > 0.02)) continue;
      _v.set(t.x, t.y, t.z).applyMatrix4(cam.matrixWorldInverse);
      if (_v.z > -0.3) continue; // behind the camera
      const d = _v.length();
      if (d > FAR1) continue;
      _v.applyMatrix4(cam.projectionMatrix);
      if (_v.x < -1.15 || _v.x > 1.15 || _v.y < -1.2 || _v.y > 1.25) continue;
      let c = C[nc]; if (!c) { c = { t: null, d: 0, nx: 0, ny: 0 }; C[nc] = c; }
      c.t = t; c.d = d; c.nx = _v.x; c.ny = _v.y;
      nc++;
    }
    // nearest first (insertion sort: a handful of entries, no allocation)
    for (let i = 1; i < nc; i++) {
      const c = C[i]; let j = i - 1;
      while (j >= 0 && C[j].d > c.d) { C[j + 1] = C[j]; j--; }
      C[j + 1] = c;
    }
    const n = Math.min(nc, MAX_TAGS);
    // occlusion: one ray per frame, round robin over the far candidates
    if (n) {
      for (let k = 0; k < n; k++) {
        const c = C[(this._rr + k) % n];
        if (c.d > NEAR_ALWAYS) { this._occlusion(c, cam); this._rr = (this._rr + k + 1) % n; break; }
      }
    }
    let shown = 0;
    for (let i = 0; i < MAX_TAGS; i++) {
      const s = this.pool[i];
      if (i >= n) { this._hide(s); continue; }
      const c = C[i], t = c.t;
      let occF = 1;
      const st = this._occ.get(t.id);
      if (st) { st.f += ((st.occ && c.d > NEAR_ALWAYS ? 0 : 1) - st.f) * Math.min(1, dt * 6); occF = st.f; st.seen = this._frame; }
      const alpha = t.alpha * (1 - smooth01(FAR0, FAR1, c.d)) * smooth01(3, 7, c.d) * occF;
      if (alpha < 0.03) { this._hide(s); continue; }
      shown++;
      if (s.hidden) { s.hidden = false; s.el.hidden = false; }
      if (s.name !== t.name) { s.name = t.name; s.txt.data = String(t.name || '').toUpperCase().slice(0, 16); }
      if (s.color !== t.color) { s.color = t.color; s.el.style.setProperty('--pc', t.color); s.el.style.setProperty('--tc', readableColor(t.color)); }
      s.id = t.id;
      const x = Math.round((c.nx * 0.5 + 0.5) * W * 2) / 2, y = Math.round((-c.ny * 0.5 + 0.5) * H * 2) / 2;
      const sc = Math.round(Math.max(0.62, Math.min(1.1, 1.12 - (c.d - 12) / 210)) * 100) / 100;
      const op = Math.round(alpha * 40) / 40;
      if (x !== s.x || y !== s.y || sc !== s.sc) { s.x = x; s.y = y; s.sc = sc; this._setTransform(s); }
      if (op !== s.op) { s.op = op; this._setOpacity(s); }
    }
    this._shown = shown;
    if (this._dbg) this._debugMarkers(C, n);
    if (this._bench && shown > 0) { this._bench = false; this._runBench(dt); }
    // forget occlusion state of targets that disappeared a while ago
    if ((this._frame & 255) === 0) for (const [id, st] of this._occ) if (this._frame - st.seen > 600) this._occ.delete(id);
    if (this._log && (this._logT += dt) > 2) { this._logT = 0; this._logTags(targets.length, nc); }
  }

  _debugMarkers(C, n) {
    const scene = this.game.ctx?.scene;
    if (!scene) return;
    if (this._dbgScene !== scene) {
      this._dbgScene = scene;
      const g = new THREE.SphereGeometry(0.25, 8, 6), m = new THREE.MeshBasicMaterial({ color: 0xff00ff, depthTest: false });
      this._dbgM = []; for (let i = 0; i < MAX_TAGS; i++) { const me = new THREE.Mesh(g, m); me.renderOrder = 99; me.frustumCulled = false; scene.add(me); this._dbgM.push(me); }
    }
    for (let i = 0; i < MAX_TAGS; i++) { const me = this._dbgM[i]; me.visible = i < n; if (i < n) me.position.set(C[i].t.x, C[i].t.y, C[i].t.z); }
  }

  _setTransform(s) {
    if (this.typed) {
      s.tx.value = s.x; s.ty.value = s.y; s.sx.value = s.sc; s.sy.value = s.sc;
      s.el.attributeStyleMap.set('transform', s.tf);
    } else s.el.style.transform = `translate(${s.x}px,${s.y}px) scale(${s.sc})`;
  }

  _setOpacity(s) {
    if (this.typed) { s.opv.value = s.op; s.el.attributeStyleMap.set('opacity', s.opv); } else s.el.style.opacity = String(s.op);
  }

  _occlusion(c, cam) {
    const t = c.t;
    let st = this._occ.get(t.id);
    if (!st) { st = { occ: false, f: 1, seen: this._frame }; this._occ.set(t.id, st); }
    const world = this.game.ctx?.physics?.world;
    if (!world || !RAPIER) return;
    try {
      if (!this._ray) this._ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
      const r = this._ray, p = cam.position;
      const dx = t.x - p.x, dy = t.y - p.y, dz = t.z - p.z, len = Math.hypot(dx, dy, dz);
      if (!(len > 1)) { st.occ = false; return; }
      r.origin.x = p.x; r.origin.y = p.y; r.origin.z = p.z;
      r.dir.x = dx / len; r.dir.y = dy / len; r.dir.z = dz / len;
      st.occ = !!world.castRay(r, len - 1.5, true, undefined, OCC_RAY);
    } catch (e) { st.occ = false; if (!this._rayErr) { this._rayErr = true; console.error('[tags] occlusion ray', e); } }
  }

  _logTags(nTargets, nCands) {
    const parts = [];
    for (const s of this.pool) if (!s.hidden) parts.push(`${String(s.name).replace(/\s+/g, '_')}(${s.x.toFixed(0)},${s.y.toFixed(0)} x${s.sc} a${s.op})`);
    console.log(`[tags] targets=${nTargets} inView=${nCands} shown=${this._shown} typedOM=${this.typed} ${parts.join(' ')}`);
  }

  /** --tagBench: cost of update() (heap delta is a rough allocation check; GC can hide small amounts). */
  _runBench(dt) {
    const N = 20000;
    const mem = () => (performance.memory ? performance.memory.usedJSHeapSize : 0);
    const h0 = mem(), t0 = performance.now();
    for (let i = 0; i < N; i++) { this._bench = false; this.update(dt); }
    const ms = performance.now() - t0, h1 = mem();
    console.log(`[tags] bench: ${N} updates in ${ms.toFixed(1)} ms (${(ms * 1000 / N).toFixed(2)} us each), heap delta ${((h1 - h0) / 1024).toFixed(1)} KB (${((h1 - h0) / N).toFixed(2)} B/update), shown=${this._shown}`);
  }

  dispose() { try { this.el.remove(); } catch {} this.pool.length = 0; this._occ.clear(); }
}
