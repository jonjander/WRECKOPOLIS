// In-race HUD (owned by UI). Driven every frame by game.mode.getHudState(); every field is optional.
// All DOM is built once; per-frame updates only touch text nodes / styles when values change.
import { h, setText, setHtml, toggleCls } from './menu.js';
import { ordinal, fmtTime, fmtGap, fmtNum, escapeHtml, clamp01 } from './data.js';

const TAU = Math.PI * 2;
const SPEEDO_MAX = 280;

function dmgColor(d) {
  d = clamp01(d);
  const hue = 110 - d * 110; // green -> yellow -> red
  return `hsl(${hue.toFixed(0)}, 95%, ${(55 - d * 5).toFixed(0)}%)`;
}

export class Hud {
  constructor(ui) {
    this.ui = ui;
    this.game = ui.game;
    this.el = h('div', 'wk-hud wk-hide');
    this.visible = false;
    this.prev = {};
    this.msgs = [];
    this.trickNames = [];
    this.trickHideAt = 0;
    this.t = 0;
    this._miniAcc = 0;
    this._speedoDisp = 0;
    this._build();
  }

  _build() {
    const el = this.el;
    // position
    this.pos = h('div', 'wk-pos');
    this.posP = h('span', 'p'); this.posS = h('span', 's'); this.posT = h('span', 't');
    this.pos.append(this.posP, this.posS, this.posT);
    // lap + times
    this.lapBox = h('div', 'wk-lapbox');
    this.lap = h('div', 'wk-lap'); this.lapTxt = h('span'); this.lap.appendChild(this.lapTxt);
    this.times = h('div', 'wk-times');
    this.tRace = h('div'); this.tLast = h('div'); this.tBest = h('div', 'best'); this.tScore = h('div', 'score');
    this.times.append(this.tRace, this.tLast, this.tBest, this.tScore);
    this.lapBox.append(this.lap, this.times);
    // standings
    this.stand = h('div', 'wk-stand');
    this.sRows = [];
    for (let i = 0; i < 9; i++) {
      const r = h('div', 'wk-srow');
      const ps = h('span', 'ps'), ch = h('span', 'ch'), nm = h('span', 'nm'), gp = h('span', 'gp');
      r.append(ps, ch, nm, gp); this.stand.appendChild(r);
      this.sRows.push({ r, ps, ch, nm, gp, key: '' });
    }
    // tv bug (spectating)
    this.tv = h('div', 'wk-tv wk-hide', '<div class="dot"><span><i></i> LIVE</span></div><div class="lbl"><span></span></div>');
    this.tvLbl = this.tv.querySelector('.lbl span');
    // minimap
    this.mini = h('div', 'wk-mini');
    this.miniCv = h('canvas'); this.mini.appendChild(this.miniCv);
    this.miniCtx = this.miniCv.getContext('2d');
    // speedo
    this.speedo = h('div', 'wk-speedo');
    this.speedoCv = h('canvas'); this.speedo.appendChild(this.speedoCv);
    this.speedoCtx = this.speedoCv.getContext('2d');
    // nitro
    this.nitro = h('div', 'wk-nitro', '<div class="lb"><span>NITRO</span><span class="pc"></span></div>');
    this.nitroPc = this.nitro.querySelector('.pc');
    const bar = h('div', 'bar'); this.nitroSegs = [];
    for (let i = 0; i < 14; i++) { const s = h('i'); bar.appendChild(s); this.nitroSegs.push(s); }
    this.nitro.appendChild(bar);
    // damage
    this.dmg = h('div', 'wk-dmg');
    this.dmg.innerHTML = `<svg viewBox="0 0 60 108">
      <path d="M14 6 Q30 0 46 6 L52 24 L52 92 Q52 104 40 106 L20 106 Q8 104 8 92 L8 24 Z" fill="#15121f" stroke="#fff" stroke-width="2.5"/>
      <path class="zf" d="M15 9 Q30 4 45 9 L49 24 L11 24 Z" fill="#5dea3a"/>
      <path class="zl" d="M11 27 L19 27 L19 81 L11 81 Z" fill="#5dea3a"/>
      <path class="zr" d="M41 27 L49 27 L49 81 L41 81 Z" fill="#5dea3a"/>
      <path class="zb" d="M11 84 L49 84 L49 92 Q49 101 39 103 L21 103 Q11 101 11 92 Z" fill="#5dea3a"/>
      <path d="M21 30 L39 30 L37 42 L23 42 Z" fill="#19d3ff" opacity=".9"/>
      <rect x="22" y="44" width="16" height="22" fill="#2a2450"/>
      <path d="M23 68 L37 68 L38 76 L22 76 Z" fill="#19d3ff" opacity=".7"/>
    </svg><div class="hp"><div class="lb">HEALTH</div><div class="bar"><i></i></div></div>`;
    this.dmgZ = { front: this.dmg.querySelector('.zf'), left: this.dmg.querySelector('.zl'), right: this.dmg.querySelector('.zr'), rear: this.dmg.querySelector('.zb') };
    this.hpBar = this.dmg.querySelector('.hp .bar > i');
    // derby
    this.derby = h('div', 'wk-derby wk-hide', '<div><span class="k">ALIVE</span><span class="v a"></span></div><div><span class="k">TIME</span><span class="v t"></span></div><div><span class="k">POINTS</span><span class="v p"></span></div>');
    this.dA = this.derby.querySelector('.a'); this.dT = this.derby.querySelector('.t'); this.dP = this.derby.querySelector('.p');
    // stunt
    this.stunt = h('div', 'wk-stunt wk-hide', '<div class="ttl"></div><div class="att"></div><div class="ph"></div><div class="sc"></div><div class="lb"></div>');
    this.stNm = this.stunt.querySelector('.ttl');
    this.stPrompt = h('div', 'wk-stunt-prompt wk-hide'); this.stAtt = this.stunt.querySelector('.att'); this.stPh = this.stunt.querySelector('.ph');
    this.stSc = this.stunt.querySelector('.sc'); this.stLb = this.stunt.querySelector('.lb');
    this.aim = h('div', 'wk-aim wk-hide');
    this.aim.style.width = '18rem'; this.aim.style.height = '21rem'; // bigger: the meter is the whole game during the aim
    // launch-angle gauge drawn "side view": 0deg = forward (right), 90deg = straight up. The needle ping-pongs between
    // the zone ends; RELEASE (or TAP during an automatic aim) launches at the angle shown.
    this.aim.innerHTML = `<svg viewBox="-24 -126 156 206">
      <path class="arc" fill="none" stroke="rgba(21,18,31,.7)" stroke-width="26"/>
      <path class="zone" fill="none" stroke="#9cf21a" stroke-width="18"/>
      <g class="ticks" stroke="#fff" stroke-width="3"></g>
      <line class="ndl" x1="0" y1="0" x2="110" y2="0" stroke="#ff2d3c" stroke-width="9" stroke-linecap="round"/>
      <circle r="12" fill="#ffd21a" stroke="#15121f" stroke-width="4"/>
      <text class="deg" x="64" y="42" text-anchor="middle" font-family="Teko" font-size="50" fill="#fff" stroke="#15121f" stroke-width="2.5" paint-order="stroke"></text>
      <text class="cap" x="56" y="62" text-anchor="middle" font-family="Bungee" font-size="13" fill="#ffd21a" stroke="#15121f" stroke-width="3" paint-order="stroke"></text>
      <text class="sub" x="56" y="78" text-anchor="middle" font-family="Bungee" font-size="11" fill="#5dff3a" stroke="#15121f" stroke-width="3" paint-order="stroke"></text></svg>`;
    this.aimArc = this.aim.querySelector('.arc'); this.aimZone = this.aim.querySelector('.zone'); this.aimNdl = this.aim.querySelector('.ndl'); this.aimDeg = this.aim.querySelector('.deg');
    this.aimCap = this.aim.querySelector('.cap'); this.aimSub = this.aim.querySelector('.sub');
    // eject prompt: wraps inside 80vw (never runs off-screen at 1280x720), sits low so the car stays in view
    Object.assign(this.stPrompt.style, { maxWidth: '80vw', width: 'max-content', whiteSpace: 'normal', textAlign: 'center', lineHeight: '1.05', bottom: '10%' });
    // spectate bar
    this.spec = h('div', 'wk-spec wk-hide', '<div class="a"><span>SPECTATING</span></div><div class="n"><span class="chip"></span><span class="nm"></span></div><div class="k wk-i"><span>◀ ▶</span></div>');
    this.specChip = this.spec.querySelector('.chip'); this.specNm = this.spec.querySelector('.nm');
    // late joiners watch the running event: say clearly that they're in from the next one
    this.specNote = h('div', 'wk-spec-note wk-hide', '<span>JOINED MID-EVENT · YOU RACE FROM THE NEXT EVENT</span>');
    this.spec.appendChild(this.specNote);
    this.spec.querySelector('.k').onclick = (e) => { const r = this.game.cameraRig; const x = e.offsetX / e.currentTarget.offsetWidth; if (x < 0.5) r?.spectatePrev?.(); else r?.spectateNext?.(); };
    // center stuff
    this.msgBox = h('div', 'wk-msgs');
    this.count = h('div', 'wk-count wk-hide');
    this.wrong = h('div', 'wk-wrong wk-hide', '<div class="wk-msg warn">WRONG WAY!</div>');
    this.dnf = h('div', 'wk-dnf wk-hide');
    this.tricks = h('div', 'wk-tricks wk-hide', '<div class="names"></div><div class="pts"></div><div class="tl"><i></i></div>');
    this.trNames = this.tricks.querySelector('.names'); this.trPts = this.tricks.querySelector('.pts'); this.trTl = this.tricks.querySelector('.tl'); this.trTlBar = this.trTl.firstChild;
    this.stPop = null;
    // scoreboard
    this.board = h('div', 'wk-board wk-panel wk-hide');
    // damage edge flash
    this.hurtEl = h('div', 'wk-hurt');

    this.leftCol = h('div', 'wk-leftcol');
    this.leftCol.append(this.tv, this.pos, this.lapBox, this.stand);
    el.append(this.stPrompt, this.hurtEl, this.mini, this.leftCol, this.derby, this.stunt, this.aim, this.speedo, this.nitro, this.dmg,
      this.spec, this.count, this.wrong, this.dnf, this.tricks, this.msgBox, this.board);
    this.resize();
  }

  resize() {
    const rem = this.ui.rem || 16, dpr = Math.min(2, window.devicePixelRatio || 1);
    const s = Math.round(19 * rem * dpr), m = Math.round(13 * rem * dpr);
    if (this.speedoCv.width !== s) { this.speedoCv.width = s; this.speedoCv.height = s; this.prev.speedoKey = null; }
    if (this.miniCv.width !== m) { this.miniCv.width = m; this.miniCv.height = m; }
  }

  setVisible(v) {
    if (this.visible === v) return;
    this.visible = v; toggleCls(this.el, 'wk-hide', !v);
    if (!v) { this.clearTransient(); }
  }

  clearTransient() {
    for (const m of this.msgs) m.el.remove();
    this.msgs.length = 0;
    toggleCls(this.count, 'wk-hide', true);
    toggleCls(this.tricks, 'wk-hide', true);
    this.trickNames.length = 0;
    this.prev = {};
  }

  // ------------------------------------------------------------------ messages
  message(text, { sub = '', style = 'big', ms = 1800 } = {}) {
    if (!text) return;
    // dedupe identical message already showing
    const ex = this.msgs.find((m) => m.text === text);
    if (ex) { ex.until = this.t + ms / 1000; return; }
    const cls = style === 'warn' ? 'warn' : style === 'good' ? 'good' : style === 'small' ? 'small' : '';
    const el = h('div', 'wk-msg ' + cls, escapeHtml(text) + (sub ? `<span class="sub">${escapeHtml(sub)}</span>` : ''));
    this.msgBox.appendChild(el);
    this.msgs.push({ el, text, until: this.t + ms / 1000 });
    while (this.msgs.length > 3) { const m = this.msgs.shift(); m.el.remove(); }
  }

  hurt(k = 0.5) {
    const now = this.t;
    if (this._hurtT && now - this._hurtT < 0.12) return;
    this._hurtT = now;
    this.hurtEl.style.setProperty('--k', Math.max(0.25, Math.min(1, k)).toFixed(2));
    this._restartAnim(this.hurtEl, 'on');
  }

  /** FIX-HITCH2: restart a CSS animation class WITHOUT a forced reflow. The old `remove; void el.offsetWidth; add` forced
   *  a synchronous style + layout of the whole document in exactly the crash frames (damage flash, position / score
   *  bumps, often right after the trick popup or a message changed the DOM). Now the class comes off this frame and goes
   *  back on in the next one (the browser renders one frame without it, which restarts the animation): ~16 ms later. */
  _restartAnim(el, cls) {
    el.classList.remove(cls);
    const q = this._reAnim || (this._reAnim = []);
    for (const r of q) if (r.el === el && r.cls === cls) { r.frame = this._frameN || 0; return; }
    q.push({ el, cls, frame: this._frameN || 0 });
  }

  _flushAnims() {
    const q = this._reAnim;
    if (!q || !q.length) return;
    const f = this._frameN || 0;
    for (let i = q.length - 1; i >= 0; i--) { const r = q[i]; if (r.frame < f) { r.el.classList.add(r.cls); q.splice(i, 1); } }
  }

  /** Long combos stay readable: consecutive repeats collapse to "NAME ×3", only the last 5 groups are shown. */
  _trickGroups(names) {
    const groups = [];
    for (const n of names) { const nm = String(n || '').trim(); if (!nm) continue; const g = groups[groups.length - 1]; if (g && g.name === nm) g.n++; else groups.push({ name: nm, n: 1 }); }
    // newest groups first, within ~2 lines of text (so the latest trick is never the one clipped away)
    const shown = [];
    let chars = 0;
    for (let i = groups.length - 1; i >= 0 && shown.length < 5; i--) {
      const len = groups[i].name.length + (groups[i].n > 1 ? 4 : 0) + 3;
      if (shown.length && chars + len > 72) break;
      chars += len; shown.unshift(groups[i]);
    }
    return { shown, more: groups.length > shown.length };
  }

  _trickHtml(names, newLast) {
    const { shown, more } = this._trickGroups(names);
    const last = shown.length - 1;
    const parts = shown.map((g, i) => `<span class="${i === last && newLast ? 'new' : ''}">${escapeHtml(g.name)}${g.n > 1 ? ` <em>×${g.n}</em>` : ''}</span>`);
    return (more ? '<span class="more">…</span> + ' : '') + parts.join(' + ');
  }

  /** FIX-HITCH2: same DOM as _trickHtml, built from re-used span / text nodes (no HTML parsing per trick). Re-inserting
   *  the spans restarts their slide-in animation exactly like the old innerHTML rebuild did. */
  _setTrickNames(names, newLast) {
    const { shown, more } = this._trickGroups(names);
    const P = this._trP || (this._trP = { spans: [], seps: [], more: null });
    if (!P.more) { P.more = document.createElement('span'); P.more.className = 'more'; P.more.textContent = '…'; }
    const nodes = this._trNodes || (this._trNodes = []);
    nodes.length = 0;
    let si = 0;
    const sep = () => { let t = P.seps[si]; if (!t) { t = P.seps[si] = document.createTextNode(' + '); } si++; return t; };
    if (more) { nodes.push(P.more, sep()); }
    for (let i = 0; i < shown.length; i++) {
      if (i) nodes.push(sep());
      let s = P.spans[i];
      if (!s) {
        s = P.spans[i] = { el: document.createElement('span'), txt: document.createTextNode(''), gap: document.createTextNode(' '), em: document.createElement('em') };
        s.el.appendChild(s.txt);
      }
      const g = shown[i];
      if (s.txt.data !== g.name) s.txt.data = g.name;
      const cls = i === shown.length - 1 && newLast ? 'new' : '';
      if (s.el.className !== cls) s.el.className = cls;
      if (g.n > 1) { const t = '×' + g.n; if (s.em.textContent !== t) s.em.textContent = t; if (s.em.parentNode !== s.el) s.el.append(s.gap, s.em); }
      else if (s.em.parentNode === s.el) { s.gap.remove(); s.em.remove(); }
      nodes.push(s.el);
    }
    this.trNames.replaceChildren(...nodes);
    this.trNames._h = null; // (setHtml cache no longer matches the DOM)
  }

  /** "<sum><em>× mult</em>" without innerHTML (text nodes re-used). */
  _setTrickPts(sum, mult) {
    let P = this._ptsN;
    if (!P) {
      P = this._ptsN = { num: document.createTextNode(''), em: document.createElement('em') };
      P.emTxt = document.createTextNode(''); P.em.appendChild(P.emTxt);
    }
    if (P.num.parentNode !== this.trPts || P.em.parentNode !== this.trPts) { this.trPts.replaceChildren(P.num, P.em); this.trPts._h = null; }
    const a = fmtNum(sum), b = '× ' + mult;
    if (P.num.data !== a) P.num.data = a;
    if (P.emTxt.data !== b) P.emTxt.data = b;
  }

  trick({ name, points, multiplier } = {}) {
    if (!name) return;
    this.trickNames.push({ name: String(name), points: points || 0, t: this.t });
    if (this.trickNames.length > 40) this.trickNames.shift();
    this._trickMult = multiplier || this._trickMult || 1;
    this._trickSum = (this._trickSum || 0) + (points || 0);
    this._renderTricks(true);
    this.trickHideAt = this.t + 3.2;
  }

  comboEnd({ total, bailed } = {}) {
    if (!total || bailed) {
      if (bailed && this.trickNames.length) { setHtml(this.trPts, '<span class="bail">BAILED!</span>'); }
      this.trickNames.length = 0; this._trickSum = 0; this.trickHideAt = this.t + (bailed ? 1.1 : 0.8); return;
    }
    toggleCls(this.tricks, 'wk-hide', false); this.tricks.classList.remove('fade');
    setHtml(this.trNames, this._trickHtml(this.trickNames.map((t) => t.name), false));
    setHtml(this.trPts, `<span class="total">+${fmtNum(total)}</span>`);
    this.trickNames.length = 0; this._trickSum = 0; this._trickMult = 1;
    this.trickHideAt = this.t + 2.2;
    this.ui.sfx('score');
  }

  _renderTricks(fresh) {
    toggleCls(this.tricks, 'wk-hide', false); this.tricks.classList.remove('fade');
    this._setTrickNames(this.trickNames.map((t) => t.name), fresh);
    this._setTrickPts(this._trickSum, this._trickMult);
  }

  // ------------------------------------------------------------------ per frame
  update(dt, hs) {
    this.t += dt;
    this._flushAnims(); // re-add animation classes removed in earlier frames (see _restartAnim)
    try { this._update(dt, hs || {}); } catch (e) {
      if (!this._errLogged) { this._errLogged = true; console.error('[ui] hud update failed', e && e.stack || e); }
    }
    this._frameN = (this._frameN || 0) + 1;
  }

  _update(dt, hs) {
    const p = this.prev, g = this.game;
    const rig = g.cameraRig;
    const spectating = !!(hs.spectating || (rig && rig.spectator));
    const kind = hs.kind || 'race';

    // --- spectator
    toggleCls(this.spec, 'wk-hide', !spectating);
    toggleCls(this.specNote, 'wk-hide', !(spectating && g.session?.isOnline && g.session?.localPlayer?.spectator));
    toggleCls(this.tv, 'wk-hide', !spectating || kind === 'stunt');
    if (spectating) {
      const tgt = rig && rig.spectateTarget;
      setText(this.specNm, (hs.spectateName || tgt?.name || '—').toUpperCase());
      const col = tgt?.color || '#fff'; if (p.specCol !== col) { p.specCol = col; this.specChip.style.background = col; }
      setText(this.tvLbl, String(rig?.shotLabel || 'LIVE CAM').replace(/^WRECK-TV LIVE$/, 'WRECK-TV'));
    }
    const driving = !spectating;

    // --- position
    const showPos = driving && hs.position > 0 && hs.total > 0 && kind !== 'stunt';
    toggleCls(this.pos, 'wk-hide', !showPos);
    if (showPos) {
      setText(this.posP, hs.position); setText(this.posS, ordinal(hs.position)); setText(this.posT, '/' + hs.total);
      if (p.position && p.position !== hs.position) { this._restartAnim(this.pos, 'bump'); }
      p.position = hs.position;
    }
    // --- lap + times
    const showLap = driving && hs.laps > 0 && kind === 'race';
    toggleCls(this.lapBox, 'wk-hide', !(driving && (showLap || hs.raceTime > 0) && kind === 'race'));
    toggleCls(this.lap, 'wk-hide', !showLap);
    if (showLap) {
      const lap = Math.max(1, Math.min(hs.laps, hs.lap || 1));
      setText(this.lapTxt, `LAP ${lap}/${hs.laps}`);
      const final = lap === hs.laps && hs.laps > 1;
      toggleCls(this.lap, 'final', final);
      if (p.lap && lap > p.lap && hs.started) { this._restartAnim(this.lap, 'bump'); }
      p.lap = lap;
    }
    if (hs.raceTime !== undefined) setHtml(this.tRace, `<span class="k">TIME</span>${fmtTime(hs.raceTime)}`);
    toggleCls(this.tRace, 'wk-hide', hs.raceTime === undefined);
    toggleCls(this.tLast, 'wk-hide', !hs.lastLap);
    if (hs.lastLap) setHtml(this.tLast, `<span class="k">LAST</span>${fmtTime(hs.lastLap)}`);
    toggleCls(this.tBest, 'wk-hide', !hs.bestLap);
    if (hs.bestLap) {
      setHtml(this.tBest, `<span class="k">BEST</span>${fmtTime(hs.bestLap)}`);
      if (p.bestLap && hs.bestLap < p.bestLap - 0.001) { this._restartAnim(this.tBest, 'bump'); }
      p.bestLap = hs.bestLap;
    }

    const showScore = driving && kind === 'race' && hs.score > 0;
    toggleCls(this.tScore, 'wk-hide', !showScore);
    if (showScore) {
      setHtml(this.tScore, `<span class="k">CARNAGE</span>${fmtNum(hs.score)}`);
      if (p.score !== undefined && hs.score > p.score) { this._restartAnim(this.tScore, 'bump'); }
      p.score = hs.score;
    }

    // --- standings ticker
    const st = Array.isArray(hs.standings) ? hs.standings : null;
    const showSt = !!(st && st.length > 1 && kind !== 'stunt');
    toggleCls(this.stand, 'wk-hide', !showSt);
    if (showSt) this._standings(st, hs);

    // --- driving widgets
    const hasCar = driving && hs.speedKmh !== undefined && kind !== 'stunt' || (kind === 'stunt' && driving && hs.stunt && hs.stunt.phase === 'runup');
    toggleCls(this.speedo, 'wk-hide', !hasCar);
    toggleCls(this.nitro, 'wk-hide', !hasCar || hs.nitro === undefined);
    toggleCls(this.dmg, 'wk-hide', !(driving && hs.health !== undefined && kind !== 'stunt'));
    if (hasCar) this._speedo(dt, hs);
    if (hasCar && hs.nitro !== undefined) {
      const n = clamp01(hs.nitro), segs = Math.round(n * this.nitroSegs.length);
      if (p.nitroSegs !== segs) { p.nitroSegs = segs; this.nitroSegs.forEach((s, i) => toggleCls(s, 'on', i < segs)); }
      setText(this.nitroPc, Math.round(n * 100) + '%');
      toggleCls(this.nitro, 'full', n >= 0.995 && !hs.nitroActive);
      toggleCls(this.nitro, 'active', !!hs.nitroActive);
    }
    if (driving && hs.health !== undefined) {
      const hp = clamp01(hs.health);
      const hk = Math.round(hp * 200);
      if (p.hp !== hk) {
        p.hp = hk; this.hpBar.style.width = (hp * 100).toFixed(1) + '%';
        this.hpBar.style.background = hp > 0.5 ? 'var(--g)' : hp > 0.25 ? 'var(--y)' : 'var(--r)';
        toggleCls(this.dmg, 'crit', hp < 0.22);
      }
      const d = hs.damage || {};
      for (const z of ['front', 'rear', 'left', 'right']) {
        const v = Math.round(clamp01(d[z]) * 20);
        if (p['dz' + z] !== v) { p['dz' + z] = v; this.dmgZ[z].setAttribute('fill', dmgColor(v / 20)); }
      }
    }

    // --- minimap
    this._miniAcc += dt;
    const showMini = kind !== 'stunt';
    toggleCls(this.mini, 'wk-hide', !showMini);
    if (showMini && this._miniAcc >= 1 / 30) { this._miniAcc = 0; this._minimap(hs); }

    // --- countdown / GO
    this._countdown(hs);

    // --- wrong way / dnf
    toggleCls(this.wrong, 'wk-hide', !(driving && hs.wrongWay && hs.started));
    const meDone = Array.isArray(hs.standings) && hs.standings.some((x) => x.isLocal && x.finished);
    const dnf = hs.dnfTimer > 0 && driving && !meDone;
    toggleCls(this.dnf, 'wk-hide', !dnf);
    if (dnf) setText(this.dnf, `DNF IN ${Math.ceil(hs.dnfTimer)}`);

    // --- mode message
    if (hs.message && hs.message !== p.message) this.message(String(hs.message), { style: 'small', ms: 2200 });
    p.message = hs.message;

    // --- combo (polled)
    if (hs.combo && hs.combo.name) {
      const key = hs.combo.name + '|' + hs.combo.points + '|' + hs.combo.multiplier;
      if (p.combo !== key) {
        p.combo = key;
        toggleCls(this.tricks, 'wk-hide', false); this.tricks.classList.remove('fade');
        this._setTrickNames(String(hs.combo.name).split(/\s*\+\s*/), false);
        this._setTrickPts(hs.combo.points, hs.combo.multiplier || 1);
        this.trickHideAt = this.t + 3;
      }
      const tl = hs.combo.timeLeft;
      toggleCls(this.trTl, 'wk-hide', !(tl > 0));
      // FIX-HITCH2: scaleX (compositor) instead of width (layout) for the combo timer bar
      if (tl > 0) { const w = Math.round(Math.min(1, tl / 2.5) * 100); if (p.comboTl !== w) { p.comboTl = w; if (!this._tlInit) { this._tlInit = true; this.trTlBar.style.transformOrigin = '0 50%'; } this.trTlBar.style.transform = `scaleX(${w / 100})`; } this.trickHideAt = Math.max(this.trickHideAt, this.t + 0.4); }
    } else if (p.combo) { p.combo = null; toggleCls(this.trTl, 'wk-hide', true); }
    if (this.trickHideAt && this.t > this.trickHideAt) { this.trickHideAt = 0; this.tricks.classList.add('fade'); this._trickSum = 0; this.trickNames.length = 0; }

    // --- derby
    const dby = hs.derby;
    toggleCls(this.derby, 'wk-hide', !dby || spectating && kind !== 'derby');
    if (dby) {
      setText(this.dA, dby.total ? `${dby.alive ?? '-'}/${dby.total}` : (dby.alive ?? '-'));
      const tl = dby.timeLeft;
      setText(this.dT, tl !== undefined && tl !== null ? fmtTime(tl, 0).replace(/\.$/, '') : '--');
      toggleCls(this.dT, 'low', tl !== undefined && tl < 15);
      setText(this.dP, fmtNum(dby.points ?? hs.score ?? 0));
    }

    // --- stunt
    this._stunt(hs);

    // --- message expiry
    for (let i = this.msgs.length - 1; i >= 0; i--) {
      const m = this.msgs[i];
      if (this.t > m.until && !m.out) { m.out = true; m.el.classList.add('out'); m.until = this.t + 0.3; }
      else if (m.out && this.t > m.until) { m.el.remove(); this.msgs.splice(i, 1); }
    }

    // --- scoreboard (Tab held)
    const showBoard = this.forceBoard || g.input.held('scoreboard');
    toggleCls(this.board, 'wk-hide', !showBoard);
    toggleCls(this.el, 'board', showBoard);
    if (showBoard) this._board(hs);

  }

  _standings(st, hs) {
    const n = st.length;
    const me = Math.max(0, st.findIndex((s) => s.isLocal));
    // which indices to show: top 3 + window around local (max 8)
    const maxRows = 8;
    let idx = [];
    if (n <= maxRows) idx = st.map((_, i) => i);
    else {
      idx = [0, 1, 2];
      let a = Math.max(3, me - 2), b = Math.min(n - 1, a + 4);
      a = Math.max(3, b - 4);
      if (a > 3) idx.push(-1);
      for (let i = a; i <= b; i++) idx.push(i);
    }
    const rig = this.game.cameraRig;
    const specId = rig?.spectator ? rig.spectateTarget?.id : null;
    for (let r = 0; r < this.sRows.length; r++) {
      const row = this.sRows[r];
      const i = idx[r];
      if (i === undefined) { if (row.key !== 'none') { row.key = 'none'; row.r.style.display = 'none'; } continue; }
      if (i === -1) {
        if (row.key !== 'gap') { row.key = 'gap'; row.r.style.display = ''; row.r.className = 'wk-srow gap'; row.ps.textContent = ''; row.nm.textContent = '· · ·'; row.gp.textContent = ''; row.ch.style.background = 'transparent'; }
        continue;
      }
      const s = st[i];
      const pos = s.position || i + 1;
      let gap = '';
      if (s.finished) gap = 'FIN'; else if (s.wrecked) gap = 'WRECK'; else if (s.disconnected) gap = 'DC';
      else if (hs.kind === 'derby') gap = fmtNum(s.points ?? s.gap ?? 0);
      else if (i > 0 && s.gap !== undefined) gap = fmtGap(s.gap);
      const color = s.color || this._colorFor(s.id) || '#fff';
      const watched = specId && s.id === specId;
      const key = `${pos}|${s.name}|${gap}|${s.isLocal ? 1 : 0}|${s.wrecked ? 1 : 0}|${s.finished ? 1 : 0}|${color}|${watched ? 1 : 0}`;
      if (row.key === key) continue;
      row.key = key; row.r.style.display = '';
      row.r.className = 'wk-srow' + (watched ? ' watch' : '') + (s.isLocal ? ' me' : '') + (s.wrecked || s.disconnected ? ' dead' : '') + (s.finished ? ' fin' : '');
      row.ps.textContent = pos; row.nm.textContent = String(s.name || '?').toUpperCase(); row.gp.textContent = gap; row.ch.style.background = color;
    }
  }

  _colorFor(id) {
    if (!id) return null;
    const p = this.game.session?.state?.players?.[id];
    if (p?.color) return p.color;
    const car = this.game.mode?.cars?.get?.(id);
    return car?.color || null;
  }

  _speedo(dt, hs) {
    const target = Math.max(0, Math.abs(hs.speedKmh || 0));
    this._speedoDisp += (target - this._speedoDisp) * Math.min(1, dt * 14);
    const sp = this._speedoDisp;
    const rpmF = hs.maxRpm ? clamp01((hs.rpm || 0) / hs.maxRpm) : clamp01(sp / SPEEDO_MAX);
    const gear = hs.gear === undefined || hs.gear === null ? '' : !hs.started && hs.countdown > 0 ? 'N' : hs.gear < 0 ? 'R' : hs.gear === 0 ? 'N' : String(hs.gear);
    const key = `${sp.toFixed(1)}|${rpmF.toFixed(3)}|${gear}|${hs.nitroActive ? 1 : 0}`;
    if (this.prev.speedoKey === key) return;
    this.prev.speedoKey = key;
    const c = this.speedoCtx, W = this.speedoCv.width, R = W / 2;
    c.clearRect(0, 0, W, W);
    c.save(); c.translate(R, R);
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, span = a1 - a0;
    const u = W / 300; // design units
    // drop shadow disc
    c.fillStyle = 'rgba(21,18,31,.75)'; c.beginPath(); c.arc(7 * u, 7 * u, 138 * u, 0, TAU); c.fill();
    // face
    const grd = c.createRadialGradient(-30 * u, -40 * u, 10 * u, 0, 0, 140 * u);
    grd.addColorStop(0, '#3b2f8f'); grd.addColorStop(1, '#16113f');
    c.fillStyle = grd; c.beginPath(); c.arc(0, 0, 138 * u, 0, TAU); c.fill();
    c.lineWidth = 6 * u; c.strokeStyle = '#fff'; c.stroke();
    // halftone-ish inner ring
    c.lineWidth = 2 * u; c.strokeStyle = 'rgba(255,255,255,.2)'; c.beginPath(); c.arc(0, 0, 100 * u, a0, a1); c.stroke();
    // tach band
    const tachR = 120 * u;
    c.lineWidth = 14 * u; c.lineCap = 'butt';
    c.strokeStyle = 'rgba(255,255,255,.12)'; c.beginPath(); c.arc(0, 0, tachR, a0, a1); c.stroke();
    c.strokeStyle = 'rgba(255,45,60,.45)'; c.beginPath(); c.arc(0, 0, tachR, a0 + span * 0.85, a1); c.stroke();
    const tg = c.createLinearGradient(-120 * u, 0, 120 * u, 0);
    tg.addColorStop(0, '#19d3ff'); tg.addColorStop(0.6, '#ffd21a'); tg.addColorStop(1, '#ff2d3c');
    c.strokeStyle = tg; c.beginPath(); c.arc(0, 0, tachR, a0, a0 + span * rpmF); c.stroke();
    // speed ticks
    c.lineCap = 'round';
    for (let v = 0; v <= SPEEDO_MAX; v += 10) {
      const a = a0 + span * (v / SPEEDO_MAX), major = v % 40 === 0;
      const r0 = (major ? 88 : 95) * u, r1 = 106 * u;
      c.strokeStyle = major ? '#fff' : 'rgba(255,255,255,.55)'; c.lineWidth = (major ? 4 : 2) * u;
      c.beginPath(); c.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); c.lineTo(Math.cos(a) * r1, Math.sin(a) * r1); c.stroke();
      if (major) {
        c.fillStyle = '#ffd21a'; c.font = `${22 * u}px Teko, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText(String(v), Math.cos(a) * 72 * u, Math.sin(a) * 72 * u + 2 * u);
      }
    }
    // needle
    const na = a0 + span * Math.min(1.04, sp / SPEEDO_MAX);
    c.save(); c.rotate(na);
    c.fillStyle = '#15121f'; c.beginPath(); c.moveTo(-18 * u, -7 * u); c.lineTo(112 * u, -2.5 * u); c.lineTo(112 * u, 2.5 * u); c.lineTo(-18 * u, 7 * u); c.closePath(); c.fill();
    c.fillStyle = hs.nitroActive ? '#19d3ff' : '#ff2d3c'; c.beginPath(); c.moveTo(-14 * u, -4.5 * u); c.lineTo(108 * u, -1.2 * u); c.lineTo(108 * u, 1.2 * u); c.lineTo(-14 * u, 4.5 * u); c.closePath(); c.fill();
    c.restore();
    c.fillStyle = '#ffd21a'; c.strokeStyle = '#15121f'; c.lineWidth = 4 * u; c.beginPath(); c.arc(0, 0, 13 * u, 0, TAU); c.fill(); c.stroke();
    // digital speed (bottom gap of the dial)
    c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round';
    c.font = `${70 * u}px Teko, sans-serif`;
    c.lineWidth = 9 * u; c.strokeStyle = '#15121f';
    const txt = String(Math.round(sp));
    c.strokeText(txt, 0, 96 * u); c.fillStyle = hs.nitroActive ? '#b8f6ff' : '#fff'; c.fillText(txt, 0, 96 * u);
    c.font = `${13 * u}px Bungee, sans-serif`; c.fillStyle = '#19d3ff';
    c.fillText('KM/H', 0, 116 * u);
    // gear badge (sticker on the bottom-left of the dial, outside the needle sweep)
    if (gear) {
      c.save(); c.translate(-104 * u, 100 * u); c.transform(1, 0, -0.22, 1, 0, 0);
      c.fillStyle = '#15121f'; c.fillRect(-18 * u, -21 * u, 42 * u, 46 * u);
      c.fillStyle = gear === 'R' ? '#ff2d3c' : '#ffd21a'; c.fillRect(-22 * u, -25 * u, 42 * u, 46 * u);
      c.lineWidth = 3 * u; c.strokeStyle = '#fff'; c.strokeRect(-22 * u, -25 * u, 42 * u, 46 * u);
      c.fillStyle = '#15121f'; c.font = `${32 * u}px Bungee, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(gear, -1 * u, -1 * u);
      c.restore();
    }
    c.restore();
  }

  _minimap(hs) {
    const g = this.game;
    let mm = hs.minimap;
    // fallback: derive from the mode's track path + cars
    if (!mm || !mm.points) mm = this._fallbackMinimap();
    const c = this.miniCtx, W = this.miniCv.width, R = W / 2;
    c.clearRect(0, 0, W, W);
    if (!mm || !mm.points || mm.points.length < 2) return;
    const pts = mm.points;
    const px = (p) => (Array.isArray(p) ? p[0] : p.x), pz = (p) => (Array.isArray(p) ? p[1] : p.z);
    // bounds -> scale
    let b = mm.bounds;
    if (!b || b.minX === undefined) {
      if (b && b.min) b = { minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z };
      else {
        if (!this._mmB || this._mmB.src !== pts) {
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (const p of pts) { const x = px(p), z = pz(p); if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
          this._mmB = { src: pts, minX, maxX, minZ, maxZ };
        }
        b = this._mmB;
      }
    }
    const cars = mm.cars || [];
    const ext = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 1);
    // focus: the spectated car while spectating, else the local car. Heading-up + zoomed on it; whole track north-up if none.
    const rig = g.cameraRig;
    const spec = rig?.spectator && rig.spectateTarget?.position ? rig.spectateTarget : null;
    const focusCar = spec || g.mode?.localCar || null;
    const local = spec ? null : cars.find((x) => x.isLocal);
    let cx, cz, fx = 0, fz = -1, scale;
    const fpos = spec ? spec.position : local;
    if (fpos && focusCar) {
      cx = fpos.x; cz = fpos.z;
      const f = focusCar.forward; if (f) { const l = Math.hypot(f.x, f.z) || 1; fx = f.x / l; fz = f.z / l; }
      scale = (R * 0.92) / Math.min(ext * 0.55, 260);
    } else {
      cx = (b.minX + b.maxX) / 2; cz = (b.minZ + b.maxZ) / 2;
      scale = (R * 0.86) / (ext / 2);
    }
    const centered = !!(fpos && focusCar);
    // FIX-PERF3: one scratch pair instead of a new [x, y] array per track point / car per frame (~160 per frame)
    const T = this._mmT || (this._mmT = [0, 0]);
    const tx = (x, z) => { const dx = x - cx, dz = z - cz; const a = dx * fx + dz * fz, bb = dx * -fz + dz * fx; T[0] = R + bb * scale; T[1] = R - a * scale; return T; };
    // track ribbon
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.beginPath();
    for (let i = 0; i <= pts.length; i++) { const p = pts[i % pts.length]; const [x, y] = tx(px(p), pz(p)); if (i === 0) c.moveTo(x, y); else c.lineTo(x, y); }
    c.strokeStyle = 'rgba(21,18,31,.85)'; c.lineWidth = W * 0.075; c.stroke();
    c.strokeStyle = '#fff'; c.lineWidth = W * 0.045; c.stroke();
    // start line
    { const [x, y] = tx(px(pts[0]), pz(pts[0])); c.fillStyle = '#ff2d3c'; c.fillRect(x - W * 0.025, y - W * 0.025, W * 0.05, W * 0.05); }
    // cars
    for (const car of cars) {
      if (car.isLocal && !spec) continue;
      const [x, y] = tx(car.x, car.z);
      c.beginPath(); c.arc(x, y, W * 0.032, 0, TAU); c.fillStyle = car.color || '#ffd21a'; c.fill();
      c.lineWidth = W * 0.012; c.strokeStyle = '#15121f'; c.stroke();
    }
    if (local || spec) {
      const [x, y] = centered ? [R, R] : tx(local.x, local.z);
      c.save(); c.translate(x, y);
      c.beginPath(); c.moveTo(0, -W * 0.07); c.lineTo(W * 0.045, W * 0.045); c.lineTo(0, W * 0.02); c.lineTo(-W * 0.045, W * 0.045); c.closePath();
      c.fillStyle = '#ffd21a'; c.fill(); c.lineWidth = W * 0.015; c.strokeStyle = '#15121f'; c.stroke();
      c.restore();
    }
  }

  _fallbackMinimap() {
    const mode = this.game.mode;
    const path = mode?.track?.path;
    if (!path || !path.samples) return null;
    if (this._fbPath !== path) {
      this._fbPath = path;
      const step = Math.max(1, Math.floor(path.samples.length / 160));
      this._fbPts = [];
      for (let i = 0; i < path.samples.length; i += step) this._fbPts.push({ x: path.samples[i].position.x, z: path.samples[i].position.z });
      this._fbCars = [];
    }
    const cars = this._fbCars; let n = 0;
    if (mode.cars) for (const car of mode.cars.values()) {
      if (!car.position) continue;
      const o = cars[n] || (cars[n] = {});
      o.x = car.position.x; o.z = car.position.z; o.color = car.color; o.isLocal = car === mode.localCar; n++;
    }
    cars.length = n;
    return { points: this._fbPts, cars };
  }

  _countdown(hs) {
    const p = this.prev;
    const cd = hs.countdown;
    let show = null;
    if (!hs.started && cd !== undefined && cd > 0 && cd <= 4.5) show = cd > 3 ? 'READY' : String(Math.ceil(cd));
    if (hs.started && p.wasCounting) { p.goUntil = this.t + 1.4; p.wasCounting = false; show = 'GO'; }
    if (!hs.started && show) p.wasCounting = true;
    if (!show && p.goUntil && this.t < p.goUntil) show = 'GO';
    if (show !== p.countShown) {
      p.countShown = show;
      if (!show) { toggleCls(this.count, 'wk-hide', true); return; }
      toggleCls(this.count, 'wk-hide', false);
      toggleCls(this.count, 'go', show === 'GO');
      toggleCls(this.count, 'ready', show === 'READY');
      this.count.innerHTML = show === 'READY' ? '<span>GET READY…</span>' : (show === 'GO' ? "<span>WRECK 'EM!</span>" : `<span>${show}</span>`) + '<i class="burst"></i>';
    }
  }

  _stunt(hs) {
    const s = hs.stunt;
    const on = !!(s && hs.kind === 'stunt');
    toggleCls(this.stunt, 'wk-hide', !on);
    const p = this.prev;
    if (!on) { toggleCls(this.aim, 'wk-hide', true); toggleCls(this.stPrompt, 'wk-hide', true); return; }
    setText(this.stNm, String(s.name || 'STUNT').toUpperCase());
    const att = s.attempts || 3, cur = Math.max(1, s.attempt || 1);
    // FIX-STUNTFLOW: round label from the mode ("FRAME 2/3 · BALL 1", "DART 2/3", "TIE-BREAK 1 · SUDDEN DEATH"...)
    const rl = s.roundLabel || `ATTEMPT ${Math.min(cur, att)}/${att}`;
    const ak = att + '|' + cur + '|' + s.phase + '|' + rl;
    if (p.stAtt !== ak) {
      p.stAtt = ak;
      let html = '';
      for (let i = 1; i <= att; i++) html += `<i class="${i < cur || (i === cur && s.phase === 'done') ? 'used' : i === cur ? 'cur' : ''}"></i>`;
      this.stAtt.innerHTML = html + `<span>${escapeHtml(String(rl).toUpperCase())}</span>`;
    }
    const PH = { runup: 'BUILD SPEED!', aim: 'AIM & LAUNCH!', flight: 'AIRBORNE!', scored: 'SCORED!', done: s.tie ? 'TIE-BREAK!' : 'FINISHED' };
    let ph = s.label || PH[s.phase] || String(s.phase || '').toUpperCase();
    if (s.phase === 'runup' && s.obstacleHits > 0) ph += ` · HITS ${s.obstacleHits}`;
    if (s.phase === 'runup' && s.distanceToRamp > 0) ph += ` · RAMP ${Math.round(s.distanceToRamp)} M`;
    if (s.attemptTimeLeft > 0 && s.phase === 'runup') ph += ` · ${Math.ceil(s.attemptTimeLeft)}s`;
    setText(this.stPh, String(ph).toUpperCase());
    // eject prompt: HOLD the nitro key (CTRL / pad A) in the zone = slow-mo + ping-pong meter, RELEASE = launch
    const key = this.game.input?.usingTouch ? 'EJECT' : String(s.ejectKey || 'CTRL'); // FIX-TOUCH: the on-screen EJECT button
    let prompt = '', sub = '', hot = false;
    const wall = s.barrier ? ' BEFORE THE WALL' : '';
    if (s.phase === 'runup' && s.canEject) { prompt = `HOLD ${key} TO EJECT!`; sub = `SLOW-MO AIM · RELEASE${wall}`; hot = true; }
    else if (s.phase === 'runup' && s.holdingEarly) { prompt = `KEEP HOLDING ${key}…`; sub = `EJECT ZONE IN ${Math.max(0, Math.round((s.distanceToRamp || 0) - (s.ejectZone || 90)))} M`; }
    else if (s.phase === 'runup' && hs.started) { prompt = 'FLOOR IT! BUILD SPEED!'; sub = s.runwayHint && (s.distanceToRamp || 0) > (s.ejectZone || 90) + 20 ? s.runwayHint : `NEAR THE RAMP: HOLD ${key} = AIM · RELEASE = LAUNCH`; }
    else if (s.phase === 'runup') { prompt = `HOLD ${key} NEAR THE RAMP`; sub = s.runwayHint ? `${s.runwayHint} · RELEASE${wall}` : `RELEASE = LAUNCH${s.hint ? ' · ' + String(s.hint) : ''}`; }
    else if (s.phase === 'aim' && s.aimHeld) { prompt = `RELEASE ${key} TO LAUNCH!`; sub = s.perfectNow ? 'PERFECT ZONE · +SPEED!' : `AT THE ANGLE ON THE METER${wall ? ' ·' + wall : ''}`; hot = true; }
    else if (s.phase === 'aim') { prompt = `TAP ${key} TO LAUNCH!`; sub = 'AT THE ANGLE ON THE METER'; hot = true; }
    else if (s.phase === 'flight' && s.canNudge) { prompt = `TAP ${key} TO HOP!`; sub = `HOPS LEFT ${'●'.repeat(s.nudges || 0)}${'○'.repeat(Math.max(0, (s.nudgeMax || 2) - (s.nudges || 0)))}`; }
    else if (s.phase === 'done' && s.tie) {
      const nm = s.tie.names.slice(0, 3).join(' vs ') + (s.tie.names.length > 3 ? ` +${s.tie.names.length - 3}` : '');
      if (s.tie.mine) { prompt = s.tie.round > 1 ? `STILL TIED! TIE-BREAK ${s.tie.round}` : 'TIE-BREAK! GET READY'; sub = `SUDDEN DEATH · ONE SHOT · ${nm}`; hot = true; }
      else { prompt = `TIE-BREAK ${s.tie.round}`; sub = nm; }
    }
    toggleCls(this.stPrompt, 'wk-hide', !prompt);
    toggleCls(this.stPrompt, 'hot', hot);
    if (prompt) setHtml(this.stPrompt, escapeHtml(prompt.replace('EJECT TO EJECT', 'EJECT')) + (sub ? `<small style="display:block;font-size:.42em;line-height:1.2;white-space:normal;letter-spacing:.03em;margin:.05em 0 .15em">${escapeHtml(String(sub).toUpperCase())}</small>` : ''));
    const unit = s.unit ? ' ' + s.unit : '';
    const fmt = (v) => (v === undefined || v === null ? '—' : (typeof v === 'number' ? (Math.abs(v) < 100 && v % 1 ? v.toFixed(1) : fmtNum(v)) : v) + unit);
    // LAST shot + the series score (BEST / TOTAL / PINS) + the bowling scorecard (marks, running total)
    const sl = s.scoreLabel || 'BEST', sv = s.format && s.format !== 'best' ? s.total : s.best;
    // (the mode keeps the same card array until a ball is added: identity check, no per-frame strings)
    if (p.stScCard !== s.card || p.stScLast !== s.lastScore || p.stScV !== sv || p.stScL !== sl) {
      p.stScCard = s.card; p.stScLast = s.lastScore; p.stScV = sv; p.stScL = sl;
      let card = '';
      if (s.card && s.card.length) {
        card = '<div style="display:flex;gap:.25rem;margin-top:.35rem">' + s.card.map((c, i) => `<div style="min-width:2.6rem;text-align:center;background:rgba(21,18,31,.55);border:2px solid ${c.m ? '#ffd21a' : 'rgba(255,255,255,.25)'};border-radius:.3rem;padding:.05rem .2rem;line-height:1.05"><div style="font-size:.62em;opacity:.75">F${i + 1}</div><div style="color:#ffd21a">${escapeHtml(c.m || '·')}</div><div style="font-size:.8em">${c.t === null || c.t === undefined ? '' : c.t}</div></div>`).join('') + '</div>';
      }
      setHtml(this.stSc, `<b>LAST</b> ${escapeHtml(fmt(s.lastScore))}<br><b>${escapeHtml(sl)}</b> ${escapeHtml(fmt(sv))}${card}`);
    }
    // leaderboard (value = best shot, or the series total; TB = played a tie-break)
    const lb = Array.isArray(s.leaderboard) ? s.leaderboard.slice(0, 6) : [];
    const lk = lb.map((r) => r.name + r.best + (r.tb || '')).join('|') + sl;
    if (p.stLb !== lk) {
      p.stLb = lk;
      this.stLb.innerHTML = `<div class="wk-srow" style="opacity:.7;font-size:.8em"><span class="ps"></span><span class="nm"></span><span class="gp">${escapeHtml(sl)}</span></div>` + lb.map((r, i) => `<div class="wk-srow${r.isLocal ? ' me' : ''}"><span class="ps">${i + 1}</span><span class="nm">${escapeHtml(String(r.name || '?').toUpperCase())}${r.tb ? ' <b style="color:#ff2d92;font-size:.8em">TB</b>' : ''}</span><span class="gp">${escapeHtml(fmt(r.best))}</span></div>`).join('');
    }
    p.stLast = s.lastScore;
    // aim meter
    const aiming = s.phase === 'aim' && s.aimAngle !== undefined;
    toggleCls(this.aim, 'wk-hide', !aiming);
    if (aiming) {
      const mn = Math.max(0, s.aimMin ?? 0), mx = Math.min(90, s.aimMax ?? 90);
      const R = 92, P = (deg, r) => { const a = deg * Math.PI / 180; return `${(Math.cos(a) * r).toFixed(1)} ${(-Math.sin(a) * r).toFixed(1)}`; };
      const arc = (d0, d1) => `M ${P(d0, R)} A ${R} ${R} 0 0 0 ${P(d1, R)}`;
      if (p.aimRange !== mn + '|' + mx) {
        p.aimRange = mn + '|' + mx;
        this.aimArc.setAttribute('d', arc(0, 90)); this.aimZone.setAttribute('d', arc(mn, mx));
        let t = ''; for (let d = 0; d <= 90; d += 15) t += `<line x1="${P(d, R - 16).split(' ')[0]}" y1="${P(d, R - 16).split(' ')[1]}" x2="${P(d, R + 14).split(' ')[0]}" y2="${P(d, R + 14).split(' ')[1]}"/>`;
        this.aim.querySelector('.ticks').innerHTML = t;
      }
      const deg = Math.max(0, Math.min(90, s.aimAngle));
      this.aimNdl.setAttribute('transform', `rotate(${(-deg).toFixed(1)})`);
      setText(this.aimDeg, Math.round(s.aimAngle) + '°');
      setText(this.aimCap, s.aimHeld ? `RELEASE ${key} = GO!` : `TAP ${key} = GO!`);
      setText(this.aimSub, s.perfectNow ? '+SPEED ZONE!' : (s.distanceToRamp > 0 ? `RAMP ${Math.round(s.distanceToRamp)} M` : ''));
      const nc = s.perfectNow ? '#5dff3a' : '#ff2d3c';
      if (p.aimNdlC !== nc) { p.aimNdlC = nc; this.aimNdl.setAttribute('stroke', nc); }
    }
  }

  _board(hs) {
    const st = Array.isArray(hs.standings) ? hs.standings : [];
    const sess = this.game.session?.state;
    const kind = hs.kind || 'race';
    const key = st.map((s) => `${s.id}${s.position}${s.gap?.toFixed?.(1)}${s.finished}${s.wrecked}`).join('|') + kind;
    if (this.prev.board === key) return;
    this.prev.board = key;
    let html = `<div class="wk-h2" style="margin-bottom:.6rem">${kind === 'derby' ? 'DERBY' : kind === 'stunt' ? 'STUNT SHOW' : 'RACE'} STANDINGS</div>`;
    html += `<div class="row hdr"><span>POS</span><span></span><span>DRIVER</span><span style="text-align:right">GAP</span><span style="text-align:right">PING</span><span style="text-align:right">PTS</span></div>`;
    const rows = st.length ? st : Object.values(sess?.players || {}).map((p, i) => ({ id: p.id, name: p.name, position: i + 1, isLocal: p.id === this.game.session?.localId, isAI: p.isAI }));
    for (const s of rows.slice(0, 20)) {
      const pl = sess?.players?.[s.id];
      let rtt;
      try { const ps = this.game.session?.peerStats?.(s.id); rtt = ps?.ping ?? this.game.net?.peers?.get?.(s.id)?.rtt; } catch {}
      const ping = s.isLocal ? '—' : s.isAI || pl?.isAI ? 'CPU' : rtt !== undefined && rtt !== null ? Math.round(rtt) + 'ms' : '';
      const pts = sess?.standings?.[s.id];
      const gap = s.finished ? 'FIN' : s.wrecked ? 'WRECKED' : s.disconnected ? 'DC' : fmtGap(s.gap);
      html += `<div class="row${s.isLocal ? ' me' : ''}"><span class="rk">${s.position || ''}</span><span class="chip" style="background:${escapeHtml(s.color || this._colorFor(s.id) || '#fff')}"></span><span class="nm">${escapeHtml(String(s.name || '?').toUpperCase())}</span><span class="num">${gap}</span><span class="num">${ping}</span><span class="num">${pts ?? ''}</span></div>`;
    }
    this.board.innerHTML = `<div class="wk-unskew">${html}</div>`;
  }

  dispose() { this.el.remove(); }
}
