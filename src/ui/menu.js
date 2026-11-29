// Keyboard/gamepad/mouse navigable menu component + tiny DOM helpers (owned by UI).
//
// const menu = new Menu(ui, items, { onBack })
//   item = { id, label, type: 'button'|'select'|'slider'|'toggle'|'input',
//            action(),                 // button / confirm
//            options: [{value,label}] | () => [...], get(), set(v),   // select / slider / toggle / input
//            sub: string | () => string,    // small right-side text for buttons
//            cls: 'go'|'danger'|'big'|'small', disabled: () => bool, hidden: () => bool,
//            step (slider, default .1), placeholder, maxLength (input) }
//   menu.el            DOM element to mount
//   menu.update(dt)    poll input (call from screen.update)
//   menu.refresh()     re-read values (cheap, diffed)
import { escapeHtml } from './data.js';
import { touchEnv, touchRecently } from './touch.js';
// Touch (FIX-TOUCH): tap a row = focus + activate; select rows: tap the left / right half of the value = ◀ / ▶; sliders
// drag; the emulated hover that follows a tap is ignored (iOS would otherwise swallow the click after a hover change).
const isEnter = (e) => e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter'; // iOS keyboards: code ''

export function h(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined && html !== null) e.innerHTML = html;
  return e;
}
export function setText(el, txt) { txt = String(txt); if (el._t !== txt) { el._t = txt; el.textContent = txt; } }
export function setHtml(el, html) { if (el._h !== html) { el._h = html; el.innerHTML = html; } }
export function toggleCls(el, cls, on) { on = !!on; if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on); }

const REPEAT_DELAY = 0.34, REPEAT_RATE = 0.075;

export class Menu {
  constructor(ui, items, { onBack = null, className = '' } = {}) {
    this.ui = ui;
    this.items = items;
    this.onBack = onBack;
    this.index = 0;
    this.el = h('div', 'wk-menu wk-i ' + className);
    this.rows = [];
    this._hold = { dir: null, t: 0 };
    items.forEach((it, i) => this._build(it, i));
    this.index = this._firstEnabled(0, 1);
    this.refresh();
  }

  _build(it, i) {
    const wrap = h('div', 'wk-row-wrap');
    wrap.style.setProperty('--i', i);
    const row = h('div', 'wk-item ' + (it.cls || '') + ' t-' + (it.type || 'button'));
    const lab = h('span', 'wk-lab'); lab.textContent = it.label;
    row.appendChild(lab);
    const r = { it, wrap, row, lab, val: null };
    if (it.type === 'select') {
      const val = h('span', 'wk-val');
      const l = h('span', 'wk-arrow', '◀'), txt = h('span', 'wk-vtxt'), rr = h('span', 'wk-arrow', '▶');
      l.onclick = (e) => { e.stopPropagation(); this._focus(i); this._change(-1); };
      rr.onclick = (e) => { e.stopPropagation(); this._focus(i); this._change(1); };
      // touch: the whole value area is two big halves (◀ | ▶), not just the small arrow glyphs
      val.onclick = (e) => {
        if (!touchEnv.active) return;
        e.stopPropagation(); this._focus(i, true);
        const rc = val.getBoundingClientRect();
        this._change(e.clientX < rc.left + rc.width / 2 ? -1 : 1);
      };
      val.append(l, txt, rr); row.appendChild(val); r.val = txt;
    } else if (it.type === 'slider') {
      const val = h('span', 'wk-val');
      const bar = h('span', 'wk-slider'), fill = h('i'); bar.appendChild(fill);
      const pct = h('span', 'wk-sub'); pct.style.minWidth = '3.2rem'; pct.style.textAlign = 'right';
      const setFrom = (x) => {
        const rc = bar.getBoundingClientRect();
        const v = Math.round(Math.max(0, Math.min(1, (x - rc.left) / rc.width)) * 20) / 20;
        if (v !== it.get()) { it.set(v); this.ui.sfx('move'); this.refresh(); }
      };
      bar.onclick = (e) => {
        e.stopPropagation(); this._focus(i);
        setFrom(e.clientX);
      };
      // touch: drag the bar (pointer events; touch-action:none on the bar in the touch stylesheet)
      bar.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'touch') return;
        this._focus(i, true); this._slideId = e.pointerId; try { bar.setPointerCapture(e.pointerId); } catch {}
        setFrom(e.clientX);
      });
      bar.addEventListener('pointermove', (e) => { if (this._slideId === e.pointerId) setFrom(e.clientX); });
      const endSlide = (e) => { if (this._slideId === e.pointerId) this._slideId = null; };
      bar.addEventListener('pointerup', endSlide); bar.addEventListener('pointercancel', endSlide);
      val.append(bar, pct); row.appendChild(val); r.fill = fill; r.val = pct;
    } else if (it.type === 'toggle') {
      const val = h('span', 'wk-val'); const ck = h('span', 'wk-check'); val.appendChild(ck); row.appendChild(val); r.val = ck;
    } else if (it.type === 'input') {
      const val = h('span', 'wk-val');
      const inp = h('input', 'wk-input wk-i');
      inp.type = 'text'; inp.maxLength = it.maxLength || 20; inp.placeholder = it.placeholder || ''; inp.spellcheck = false;
      // phone keyboards: no autocorrect / auto-capitals fighting the upper-case names and codes, "Done"/"Go" key
      inp.setAttribute('autocomplete', 'off'); inp.setAttribute('autocorrect', 'off'); inp.setAttribute('autocapitalize', 'characters');
      inp.setAttribute('enterkeyhint', it.submit ? 'go' : 'done');
      inp.value = it.get ? String(it.get() ?? '') : '';
      inp.addEventListener('keydown', (e) => {
        if (isEnter(e) || e.code === 'Escape' || e.code === 'Tab') {
          e.preventDefault(); inp.blur();
          if (isEnter(e) && it.submit) it.submit(inp.value);
        }
        e.stopPropagation();
      });
      inp.addEventListener('input', () => { if (it.set) it.set(inp.value); });
      inp.addEventListener('focus', () => this._focus(i, true));
      val.appendChild(inp); row.appendChild(val); r.input = inp;
    } else if (it.sub !== undefined) {
      const sub = h('span', 'wk-val wk-sub'); row.appendChild(sub); r.val = sub;
    }
    row.addEventListener('mouseenter', () => { if (!touchRecently()) this._focus(i); });
    row.addEventListener('touchstart', () => this._focus(i), { passive: true }); // instant highlight under the thumb
    row.addEventListener('click', () => { this._focus(i, true); this._activate(); });
    wrap.appendChild(row);
    this.el.appendChild(wrap);
    this.rows.push(r);
  }

  _enabled(i) {
    const it = this.items[i];
    if (!it) return false;
    if (it.hidden && it.hidden()) return false;
    if (it.disabled && it.disabled()) return false;
    return true;
  }
  _firstEnabled(from, dir) {
    const n = this.items.length;
    for (let k = 0; k < n; k++) { const i = ((from + k * dir) % n + n) % n; if (this._enabled(i)) return i; }
    return 0;
  }
  _focus(i, silent = false) {
    if (i === this.index || !this._enabled(i)) return;
    this.index = i; if (!silent) this.ui.sfx('move'); this.refresh();
  }
  _move(dir) {
    const n = this.items.length;
    for (let k = 1; k <= n; k++) {
      const i = ((this.index + k * dir) % n + n) % n;
      if (this._enabled(i)) {
        this.index = i; this.ui.sfx('move'); this.refresh();
        // compact (phone) menu columns scroll: keep the keyboard / gamepad focus in view
        if (touchEnv.compact) { try { this.rows[i].wrap.scrollIntoView({ block: 'nearest' }); } catch {} }
        return;
      }
    }
  }
  _opts(it) { return typeof it.options === 'function' ? it.options() : (it.options || []); }
  _change(dir) {
    const it = this.items[this.index]; if (!it || !this._enabled(this.index)) return;
    try {
      if (it.type === 'select') {
        const opts = this._opts(it); if (!opts.length) return;
        const cur = it.get(); let ix = opts.findIndex((o) => o.value === cur); if (ix < 0) ix = 0;
        ix = (ix + dir + opts.length) % opts.length;
        it.set(opts[ix].value); this.ui.sfx('move');
      } else if (it.type === 'slider') {
        const step = it.step || 0.05;
        const v = Math.max(0, Math.min(1, Math.round(((it.get() || 0) + dir * step) * 100) / 100));
        it.set(v); this.ui.sfx('move');
      } else if (it.type === 'toggle') { it.set(!it.get()); this.ui.sfx('move'); }
      else return;
    } catch (e) { console.error('[ui] menu change failed', e); }
    this.refresh();
  }
  _activate() {
    const it = this.items[this.index]; const r = this.rows[this.index];
    if (!it || !this._enabled(this.index)) return;
    try {
      if (it.type === 'select' && it.confirm) { this.ui.sfx('select'); it.confirm(); }
      else if (it.type === 'select') this._change(1);
      else if (it.type === 'toggle') this._change(1);
      else if (it.type === 'slider') this._change(1);
      else if (it.type === 'input') { r.input.focus(); r.input.select(); }
      else if (it.action) { this.ui.sfx('select'); it.action(); }
    } catch (e) { console.error('[ui] menu action failed', e); this.ui.toast('Oops: ' + (e.message || e), { type: 'error' }); }
    this.refresh();
  }

  /** Repeat-on-hold helper for directional input. */
  _dirInput(inp, dt) {
    const dirs = ['up', 'down', 'menuLeft', 'menuRight'];
    for (const d of dirs) if (inp.pressed(d)) { this._hold = { dir: d, t: 0 }; return d; }
    const hd = this._hold.dir;
    if (hd && inp.held(hd)) {
      this._hold.t += dt;
      if (this._hold.t > REPEAT_DELAY) { this._hold.t -= REPEAT_RATE; return hd; }
    } else this._hold.dir = null;
    return null;
  }

  update(dt) {
    const inp = this.ui.game.input;
    if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
    const d = this._dirInput(inp, dt);
    if (d === 'up') this._move(-1);
    else if (d === 'down') this._move(1);
    else if (d === 'menuLeft') this._change(-1);
    else if (d === 'menuRight') this._change(1);
    if (inp.pressed('confirm')) this._activate();
    else if (inp.pressed('back') && this.onBack) { this.ui.sfx('back'); this.onBack(); }
  }

  refresh() {
    // focused item got hidden/disabled (e.g. leadership changed in the lobby) -> move focus to a usable item
    if (!this._enabled(this.index)) { const j = this._firstEnabled(this.index, 1); if (this._enabled(j)) this.index = j; }
    for (let i = 0; i < this.rows.length; i++) {
      const r = this.rows[i], it = r.it;
      const hidden = it.hidden ? !!it.hidden() : false;
      r.wrap.style.display = hidden ? 'none' : '';
      r.row.classList.toggle('sel', i === this.index);
      r.row.classList.toggle('dis', !!(it.disabled && it.disabled()));
      if (it.labelFn) { const t = it.labelFn(); if (r.lab._t !== t) { r.lab._t = t; r.lab.textContent = t; } }
      try {
        if (it.type === 'select') {
          const opts = this._opts(it); const cur = it.get();
          const o = opts.find((x) => x.value === cur) || opts[0];
          setText(r.val, o ? o.label : '-');
        } else if (it.type === 'slider') {
          const v = Math.max(0, Math.min(1, it.get() || 0));
          r.fill.style.width = (v * 100).toFixed(0) + '%'; setText(r.val, Math.round(v * 100) + '%');
        } else if (it.type === 'toggle') {
          const on = !!it.get(); setText(r.val, on ? (it.on || 'ON') : (it.off || 'OFF')); r.val.classList.toggle('on', on);
        } else if (it.type === 'input') {
          if (document.activeElement !== r.input && it.get) { const v = String(it.get() ?? ''); if (r.input.value !== v) r.input.value = v; }
        } else if (r.val && it.sub !== undefined) {
          setText(r.val, typeof it.sub === 'function' ? it.sub() : it.sub);
        }
      } catch (e) { /* value getter failed: leave as is */ }
    }
  }

  get current() { return this.items[this.index]; }
}

export { escapeHtml };
