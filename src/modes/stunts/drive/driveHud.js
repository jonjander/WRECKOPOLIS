// Small DOM overlay for the DRIVING challenges (owned by MODES / FIX-DRIVESTUNTS). The shared stunt panel in src/ui/hud.js
// (title, attempt pips, LAST/BEST, leaderboard) keeps working through getHudState().stunt; this adds what a driving
// challenge needs on top: a big counter (GATE 7/18, HEIGHT 23.4 M), a sub line, a progress bar with best/leader marks,
// a timer, a speed readout and the 3-2-1 between attempts. Lives inside the HUD element (inherits its fonts/colours,
// hides with it); only touches the DOM when a value changes (text) and uses transforms for the bars (no layout).
const CSS = `
.wk-drv { position:absolute; left:50%; top:1.2rem; transform:translateX(-50%); text-align:center; pointer-events:none; min-width: 22rem; }
.wk-drv .big { display:inline-block; transform: skewX(-10deg); background: rgba(var(--pb),.82); padding:.1rem 1.4rem .05rem; border-bottom:.32rem solid var(--y);
  box-shadow:.3rem .3rem 0 rgba(21,18,31,.6); white-space:nowrap; }
.wk-drv .big .k { font-family: var(--ft); font-size: 1.05rem; color: var(--y); margin-right:.6rem; vertical-align: middle; }
.wk-drv .big .v { font-family: var(--fn); font-size: 3.2rem; line-height: 1; color:#fff; vertical-align: middle; }
.wk-drv .sub { margin-top:.35rem; font-family: var(--ft); font-size: 1.05rem; color:#fff; text-shadow:.08em .08em 0 var(--ink); white-space:nowrap; }
.wk-drv .sub b { color: var(--c); font-weight: normal; }
.wk-drv .bar { position:relative; margin:.45rem auto 0; width: 24rem; height: .7rem; background: rgba(21,18,31,.55); border:.12rem solid #fff; transform: skewX(-14deg); overflow: visible; }
.wk-drv .bar .fill { position:absolute; left:0; top:0; bottom:0; width:100%; transform-origin: 0 50%; transform: scaleX(0); background: linear-gradient(90deg, var(--g), var(--y)); }
.wk-drv .bar .mk { position:absolute; top:-.45rem; width:.3rem; height:1.6rem; margin-left:-.15rem; left:0; background:#fff; box-shadow: 0 0 0 .1rem var(--ink); display:none; }
.wk-drv .bar .mk.best { background: var(--c); } .wk-drv .bar .mk.lead { background: var(--m); }
.wk-drv .tm { margin-top:.3rem; font-family: var(--fn); font-size: 1.7rem; color:#fff; text-shadow:.08em .08em 0 var(--ink); }
.wk-drv .tm.low { color: var(--r); }
.wk-drv-spd { position:absolute; right: 2.2rem; bottom: 2rem; text-align:right; font-family: var(--fn); font-size: 4.2rem; line-height:.9; color:#fff;
  text-shadow:.06em .06em 0 var(--ink); pointer-events:none; }
.wk-drv-spd small { display:block; font-family: var(--ft); font-size: 1rem; color: var(--y); }
.wk-drv-spd.lock small { color: var(--c); }
.wk-drv-cd { position:absolute; left:0; right:0; top: 34%; text-align:center; font-family: var(--ft); font-size: 7rem; color: var(--y);
  text-shadow: .05em .05em 0 var(--r), .1em .1em 0 var(--ink); pointer-events:none; }
.wk-drv-cd small { display:block; font-size: 1.5rem; color:#fff; text-shadow:.08em .08em 0 var(--ink); }
.wk-drv-hide { display:none !important; }
`;

function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; }

export class DriveHud {
  constructor(ui) {
    this.ui = ui;
    this.ok = false;
    try {
      if (!document.getElementById('wk-drv-css')) { const st = document.createElement('style'); st.id = 'wk-drv-css'; st.textContent = CSS; document.head.appendChild(st); }
      const host = ui?.hud?.el || document.getElementById('ui-root') || document.body;
      this.root = el('div', 'wk-drv wk-drv-hide', '<div class="big"><span class="k"></span><span class="v"></span></div><div class="sub"></div><div class="bar"><i class="fill"></i><i class="mk best"></i><i class="mk lead"></i></div><div class="tm"></div>');
      this.spd = el('div', 'wk-drv-spd wk-drv-hide', '<span class="n"></span><small></small>');
      this.cd = el('div', 'wk-drv-cd wk-drv-hide', '<span class="n"></span><small></small>');
      host.append(this.root, this.spd, this.cd);
      const q = (r, s) => r.querySelector(s);
      this.k = q(this.root, '.k'); this.v = q(this.root, '.v'); this.sub = q(this.root, '.sub'); this.bar = q(this.root, '.bar');
      this.fill = q(this.root, '.fill'); this.mkBest = q(this.root, '.mk.best'); this.mkLead = q(this.root, '.mk.lead'); this.tm = q(this.root, '.tm');
      this.spdN = q(this.spd, '.n'); this.spdU = q(this.spd, 'small'); this.cdN = q(this.cd, '.n'); this.cdS = q(this.cd, 'small');
      this.prev = {};
      this.ok = true;
    } catch (e) { console.error('[drive] hud init', e); }
  }

  _text(node, key, s) { if (this.prev[key] !== s) { this.prev[key] = s; node.textContent = s; } }
  _html(node, key, s) { if (this.prev[key] !== s) { this.prev[key] = s; node.innerHTML = s; } }
  _show(node, key, on) { if (this.prev[key] !== on) { this.prev[key] = on; node.classList.toggle('wk-drv-hide', !on); } }

  /** d = {show, key, value, sub(html), progress 0..1|null, best 0..1|null, lead 0..1|null, time string|null, timeLow,
   *       speed number|null, speedUnit, locked, countdown string|null, countdownSub} */
  update(d) {
    if (!this.ok) return;
    try {
      const scr = this.ui?.screen;
      const on = !!d.show && (scr === 'hud' || scr === undefined);
      this._show(this.root, 'on', on);
      this._show(this.spd, 'spdOn', on && d.speed !== null && d.speed !== undefined);
      this._show(this.cd, 'cdOn', on && !!d.countdown);
      if (!on) return;
      this._text(this.k, 'k', d.key || '');
      this._text(this.v, 'v', d.value || '');
      this._html(this.sub, 'sub', d.sub || '');
      const hasBar = d.progress !== null && d.progress !== undefined;
      this._show(this.bar, 'barOn', hasBar);
      if (hasBar) {
        const p = Math.round(Math.max(0, Math.min(1, d.progress)) * 400) / 400;
        if (this.prev.p !== p) { this.prev.p = p; this.fill.style.transform = `scaleX(${p})`; }
        this._mark(this.mkBest, 'best', d.best);
        this._mark(this.mkLead, 'lead', d.lead);
      }
      this._show(this.tm, 'tmOn', !!d.time);
      if (d.time) { this._text(this.tm, 'tm', d.time); if (this.prev.tmLow !== !!d.timeLow) { this.prev.tmLow = !!d.timeLow; this.tm.classList.toggle('low', !!d.timeLow); } }
      if (d.speed !== null && d.speed !== undefined) {
        this._text(this.spdN, 'spd', String(Math.round(d.speed)));
        this._text(this.spdU, 'spdU', d.speedUnit || 'KM/H');
        if (this.prev.lock !== !!d.locked) { this.prev.lock = !!d.locked; this.spd.classList.toggle('lock', !!d.locked); }
      }
      if (d.countdown) { this._text(this.cdN, 'cd', d.countdown); this._text(this.cdS, 'cdS', d.countdownSub || ''); }
    } catch (e) { if (!this._err) { this._err = true; console.error('[drive] hud', e); } }
  }

  _mark(node, key, v) {
    const on = v !== null && v !== undefined && v > 0;
    this._show(node, key + 'On', on);
    if (on) { const x = Math.round(Math.max(0, Math.min(1, v)) * 1000) / 10; if (this.prev[key] !== x) { this.prev[key] = x; node.style.left = x + '%'; } }
  }

  dispose() {
    try { this.root?.remove(); this.spd?.remove(); this.cd?.remove(); } catch {}
    this.ok = false;
  }
}
