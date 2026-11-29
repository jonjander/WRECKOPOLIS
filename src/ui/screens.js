// Menu screens (owned by UI). Each screen: { el, update(dt), back(), dispose() }; created by UI.show().
import { Menu, h, setText, setHtml, toggleCls } from './menu.js';
import {
  TAGLINES, TIPS, KIND_TIPS, CONTROLS, BASICS, HEADLINES, LOADING_TAGS, FALLBACK_STUNTS, EVENT_KINDS, pick, ordinal, fmtTime, fmtNum, escapeHtml,
} from './data.js';
import { SessionCore, CPU_SKILLS } from '../net/SessionCore.js';
import { settings } from '../core/settings.js';
import { nodeRequire, GAME_VERSION, IS_WEB, canFullscreen, platform } from '../core/env.js';
import { bus, Subscriptions } from '../core/events.js';
import { CAR_SPECS, CAR_COLORS, getSpec } from '../vehicle/specs.js';
import { localSessionColor } from './playerColors.js';
import { TRACKS } from '../world/tracks.js';
import * as MODES from '../modes/index.js';
import { GaragePreview } from './garagePreview.js';
import { fakeLobbyState, fakeResults, fakeStandings } from './fakeData.js';
import { touchEnv } from './touch.js';
import { tilt } from './touchControls.js';

// FIX-TOUCH: what the touch player reads instead of key names, and the touch controls card / help table
const tKey = (key, touch = 'TAP') => (touchEnv.active ? touch : `<span class="wk-key">${key}</span>`);
const TOUCH_CONTROLS = [
  ['STEER', 'LEFT THUMB: SLIDE ◀ ▶ (OR TILT THE PHONE)'],
  ['GAS  ·  BRAKE + REVERSE', 'RIGHT PEDALS (SLIDE BETWEEN THEM)'],
  ['NITRO', 'BLUE BUTTON ABOVE GAS (KEEPS THE GAS ON)'],
  ['HANDBRAKE', 'YELLOW BUTTON ABOVE BRAKE'],
  ['LAUNCH DRIVER (STUNTS)', 'HOLD EJECT · LET GO = LAUNCH · TAP IN THE AIR = HOP'],
  ['LOOK BACK  ·  RESPAWN  ·  CAMERA', 'TOP RIGHT: LOOK · RESET · CAM'],
  ['SCOREBOARD  ·  PAUSE', 'TOP RIGHT: TABLE · PAUSE'],
  ['MENUS', 'TAP TO PICK · TAP ◀ / ▶ HALF TO CHANGE · BACK TOP LEFT'],
];
const isEnterKey = (e) => e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter'; // iOS keyboards send code ''

// ------------------------------------------------------------------ catalogs (defensive)
export function stuntList() {
  try {
    const ev = MODES.EVENT_TYPES;
    const s = Array.isArray(ev) ? ev.filter((e) => e && e.kind === 'stunt' && (e.stuntId || e.id)) : [];
    if (s.length) return s.map((e) => ({ stuntId: e.stuntId || e.id, name: String(e.name || e.stuntId).toUpperCase(), desc: e.desc || '', flow: e.flow || null, sub: e.sub || '' }));
  } catch {}
  return FALLBACK_STUNTS;
}
export function trackList(kind) {
  const t = TRACKS.filter((x) => (kind === 'derby' ? x.type === 'arena' : x.type === 'circuit'));
  return t.length ? t : TRACKS;
}
export function trackName(id) { return (TRACKS.find((t) => t.id === id) || {}).name || id || ''; }
export function stuntName(id) { return (stuntList().find((s) => s.stuntId === id) || {}).name || id || ''; }
// CPU driver level (FIX-AIGHOST): offline from settings.cpuSkill (QUICK RACE / WRECK CUP), online the host's options.cpuSkill
const CPU_LABEL = { easy: 'EASY', normal: 'NORMAL', hard: 'HARD', adaptive: 'ADAPTIVE' };
const CPU_OPTS = CPU_SKILLS.map((v) => ({ value: v, label: CPU_LABEL[v] || v.toUpperCase() }));
const cpuSkillOf = (v) => (CPU_SKILLS.includes(v) ? v : 'adaptive');
const cpuPref = () => cpuSkillOf(settings.cpuSkill);
function playerName(game, id) { return game.session?.state?.players?.[id]?.name || (String(id).startsWith('ai') ? 'CPU' : String(id || '?')); }

const PAINT_NAMES = ['RACING RED', 'COBALT BLUE', 'TAXI YELLOW', 'GREEN MACHINE', 'SUNSET ORANGE', 'ARCTIC WHITE', 'MIDNIGHT', 'GRAPE SODA',
  'MIAMI TEAL', 'HOT PINK', 'ROOT BEER', 'GUNMETAL', 'TOXIC LIME', 'OXBLOOD', 'NAVY NIGHTS', 'DESERT TAN'];

class Screen {
  constructor(ui, data = {}) { this.ui = ui; this.game = ui.game; this.data = data || {}; this.el = h('div', 'wk-screen'); this.subs = new Subscriptions(); }
  update(dt) { this.menu?.update(dt); }
  back() {}
  dispose() { this.subs.dispose(); }
  title(text, tag) {
    const t = h('div', 'wk-title-bar');
    t.innerHTML = `<div class="wk-h1">${escapeHtml(text)}</div>${tag ? `<div class="wk-tag">${escapeHtml(tag)}</div>` : ''}`;
    this.el.appendChild(t);
    return t;
  }
  foot(hints) {
    const f = h('div', 'wk-foot');
    f.innerHTML = hints.map((x) => `<span class="wk-hint">${x}</span>`).join('');
    this.el.appendChild(f); return f;
  }
  card(cls = '') {
    const c = h('div', 'wk-card ' + cls); const p = h('div', 'wk-panel'); p.style.padding = '1.4rem 1.6rem'; const u = h('div', 'wk-unskew');
    p.appendChild(u); c.appendChild(p); this.el.appendChild(c); return u;
  }
}

// phones/tablets (browser build) default to fewer CPU cars (each one is physics + AI on the device's CPU)
const DEFAULT_AI = IS_WEB && platform.isMobile ? 5 : 7;

// ================================================================== MAIN
export class MainScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const el = this.el;
    el.appendChild(h('div', 'wk-main-left'));
    const logo = h('div', 'wk-logo-wrap');
    logo.innerHTML = `<div class="wk-logo">WRECKOPOLIS<div class="shine" aria-hidden="true">WRECKOPOLIS</div></div>
      <div class="wk-logo-sub"><span class="wk-tag">DEMOLITION DERBY RACING</span><span class="ver">v${escapeHtml(GAME_VERSION)}</span></div>`;
    el.appendChild(logo);
    const tl = h('div', 'wk-tagline'); tl.textContent = ui.tagline; el.appendChild(tl);
    // first boot: TV-broadcast style intro (logo slam + flash + "ON AIR" lower third)
    this.intro = !ui._introShown; ui._introShown = true;
    if (this.intro) { el.classList.add('intro'); el.appendChild(h('div', 'wk-flash')); }
    const m = h('div', 'wk-main-menu');
    const items = [
      { label: 'WRECK CUP', cls: 'big', desc: 'Five mixed events vs the CPU. Points, podium, trophy. Glory awaits.', action: () => ui.show('cup') },
      { label: 'QUICK RACE', desc: 'One event. Zero mercy. Pick a track and go.', action: () => ui.show('quickrace', { kind: ui.lastQuick?.kind && ui.lastQuick.kind !== 'stunt' ? ui.lastQuick.kind : 'race' }) },
      { label: 'STUNT SHOW', desc: 'Fling your driver for distance, height and glory.', action: () => ui.show('quickrace', { kind: 'stunt' }) },
      { label: 'MULTIPLAYER', desc: 'Up to 20 maniacs. LAN or internet. No servers, no setup, no mercy.', action: () => ui.show('multiplayer') },
      { label: 'GARAGE', desc: 'Pick your ride, paint it loud, sign your name.', action: () => ui.show('garage') },
      { label: 'HOW TO PLAY', desc: 'Controls for keyboard and gamepad, plus the rules of the road (there are none).', action: () => ui.show('help', { from: 'main' }) },
      { label: 'OPTIONS', desc: 'Volume, video, cameras and other boring stuff.', action: () => ui.show('options', { from: 'main' }) },
      // browser/PWA build: a web page can't quit itself (swipe the app away / close the tab instead)
      ...(IS_WEB ? [] : [{ label: 'QUIT', cls: 'danger', desc: 'Back to the real world. It has speed limits.', labelFn: () => (this._quitArm ? 'REALLY QUIT?' : 'QUIT'),
        action: () => { if (this._quitArm) { this.game.quit(); return; } this._quitArm = true; clearTimeout(this._quitT); this._quitT = setTimeout(() => { this._quitArm = false; this.menu.refresh(); }, 2500); } }]),
    ];
    this.menu = new Menu(ui, items, { onBack: () => { this.menu.index = items.length - 1; this.menu.refresh(); } });
    this.desc = h('div', 'wk-menu-desc');
    m.appendChild(this.menu.el); m.appendChild(this.desc); el.appendChild(m);
    // TV lower third: featured driver on each director cut
    this.l3 = h('div', 'wk-l3 wk-hide', '<div class="ps"></div><div class="tx"><div class="nm"></div><div class="cr"></div></div>');
    this.l3Ps = this.l3.querySelector('.ps'); this.l3Nm = this.l3.querySelector('.nm'); this.l3Cr = this.l3.querySelector('.cr');
    el.appendChild(this.l3);
    this.subs.on('camera:shot', (e = {}) => { if (!this._introUntil || performance.now() > this._introUntil) this.lowerThird(e.target); });
    if (this.intro) {
      this._introUntil = performance.now() + 4200;
      setText(this.l3Ps, 'ON AIR'); setText(this.l3Nm, 'WRECK-TV PRESENTS'); setText(this.l3Cr, 'LIVE FROM DOWNTOWN WRECKOPOLIS');
      this.l3.classList.remove('wk-hide'); this.l3.classList.add('in');
      this._l3t = setTimeout(() => { this.l3.classList.add('wk-hide'); }, 4000);
    }
    // live bug (director shot label)
    this.live = h('div', 'wk-live', '<div class="dot"><span><i></i>LIVE</span></div><div class="lbl"><span>LIVE</span></div>');
    this.liveLbl = this.live.querySelector('.lbl'); this.liveTxt = this.live.querySelector('.lbl span');
    el.appendChild(this.live);
    // now playing + ticker
    this.np = h('div', 'wk-np'); el.appendChild(this.np);
    const bar = h('div', 'wk-bottom-bar');
    const heads = [...HEADLINES].sort(() => Math.random() - 0.5);
    const line = heads.map((x) => `${escapeHtml(x)}<b>✦</b>`).join('');
    bar.innerHTML = `<div class="lab">WRECK NEWS</div><div class="scroll"><div>${line}${line}</div></div>`;
    el.appendChild(bar);
    this.foot([]).remove();
    this._np = null;
  }
  lowerThird(car) {
    if (!car || !car.name || this._l3car === car) return;
    this._l3car = car;
    let pos = '';
    try { const st = this.game.mode?.standings?.(); const i = st ? st.findIndex((x) => (x.car || x) === car) : -1; if (i >= 0) pos = 'P' + (i + 1); } catch {}
    setText(this.l3Ps, pos || '★');
    setText(this.l3Nm, String(car.name).toUpperCase());
    setText(this.l3Cr, String(car.spec?.name || '').toUpperCase());
    this.l3.style.setProperty('--cc', car.color || '#ffd21a');
    this.l3.classList.remove('wk-hide'); this.l3.classList.remove('in'); void this.l3.offsetWidth; this.l3.classList.add('in');
    clearTimeout(this._l3t); this._l3t = setTimeout(() => { this.l3.classList.add('wk-hide'); this._l3car = null; }, 4200);
  }
  dispose() { super.dispose(); clearTimeout(this._l3t); clearTimeout(this._quitT); }
  update(dt) {
    super.update(dt);
    if (this._descIx !== this.menu.index) { this._descIx = this.menu.index; this.desc.innerHTML = `<span>${escapeHtml(this.menu.current?.desc || '')}</span>`; this.desc.classList.remove('in'); void this.desc.offsetWidth; this.desc.classList.add('in'); }
    const rig = this.game.cameraRig;
    if (rig?.spectateTarget && rig.spectateTarget !== this._lastTgt && (!this._introUntil || performance.now() > this._introUntil)) { this._lastTgt = rig.spectateTarget; this.lowerThird(rig.spectateTarget); }
    const lbl = rig?.shotLabel || 'LIVE';
    if (this._serial !== rig?.shotSerial) { this._serial = rig?.shotSerial; this.liveLbl.classList.remove('flash'); void this.liveLbl.offsetWidth; this.liveLbl.classList.add('flash'); }
    setText(this.liveTxt, lbl.replace(/^WRECK-TV\s*/, '').replace(/^LIVE$/, 'LIVE FEED') + (rig?.spectateTarget?.name ? ' · ' + String(rig.spectateTarget.name).toUpperCase() : ''));
    const np = this.game.audio?.music?.nowPlaying || null;
    if (np !== this._np) {
      this._np = np;
      this.np.innerHTML = np ? `<div class="wk-music" style="position:relative;left:0;bottom:0"><div class="n"><span>♪</span></div><div class="t"><span>${escapeHtml(np)}</span></div></div>` : '';
    }
  }
}

// ================================================================== QUICK RACE / STUNT SHOW setup
export class QuickRaceScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const last = ui.lastQuick || {};
    const kind = data.kind || last.kind || 'race';
    this.online = !!data.online;
    this.s = {
      kind,
      trackId: last.trackId && trackList(kind).some((t) => t.id === last.trackId) ? last.trackId : trackList(kind)[0]?.id,
      stuntId: last.stuntId || stuntList()[0]?.stuntId,
      laps: last.laps || 3,
      aiCount: last.aiCount ?? DEFAULT_AI,
    };
    this.title(kind === 'stunt' && !this.online ? 'STUNT SHOW' : this.online ? 'QUICK EVENT' : 'QUICK RACE', this.online ? 'ONLINE' : 'SINGLE PLAYER');
    const col = h('div', 'wk-col-left'); col.style.width = '40rem';
    const s = this.s;
    const kinds = EVENT_KINDS.map((k) => ({ value: k.kind, label: k.name }));
    this.menu = new Menu(ui, [
      { label: 'EVENT', type: 'select', options: kinds, get: () => s.kind, set: (v) => { s.kind = v; if (!trackList(v).some((t) => t.id === s.trackId)) s.trackId = trackList(v)[0]?.id; this.refreshCard(); } },
      { label: 'TRACK', type: 'select', hidden: () => s.kind === 'stunt', options: () => trackList(s.kind).map((t) => ({ value: t.id, label: t.name.toUpperCase() })), get: () => s.trackId, set: (v) => { s.trackId = v; this.refreshCard(); } },
      { label: 'STUNT', type: 'select', hidden: () => s.kind !== 'stunt', options: () => stuntList().map((t) => ({ value: t.stuntId, label: t.name })), get: () => s.stuntId, set: (v) => { s.stuntId = v; this.refreshCard(); } },
      { label: 'LAPS', type: 'select', hidden: () => s.kind !== 'race', options: [1, 2, 3, 4, 5, 6, 8, 10].map((n) => ({ value: n, label: String(n) })), get: () => s.laps, set: (v) => { s.laps = v; this.refreshCard(); } },
      { label: 'OPPONENTS', type: 'select', hidden: () => s.kind === 'stunt' || this.online, options: Array.from({ length: 20 }, (_, i) => ({ value: i, label: i === 0 ? 'NONE (PRACTICE)' : String(i) })), get: () => s.aiCount, set: (v) => { s.aiCount = v; this.refreshCard(); } },
      { label: 'CPU SKILL', type: 'select', hidden: () => this.online, options: CPU_OPTS, get: () => cpuPref(), set: (v) => { settings.cpuSkill = v; this.refreshCard(); } },
      { label: "LET'S WRECK!", cls: 'go big', action: () => this.go() },
      { label: 'SURPRISE ME', sub: '?!', action: () => this.surprise() },
      { label: 'BACK', cls: 'small', action: () => this.back() },
    ], { onBack: () => this.back() });
    this.menu.index = 6; this.menu.refresh();
    col.appendChild(this.menu.el); this.el.appendChild(col);
    this.cardEl = this.card();
    this.refreshCard();
    this.foot(['<span class="wk-key">↑↓</span> SELECT', '<span class="wk-key">◀ ▶</span> CHANGE', '<span class="wk-key">ENTER</span> GO', '<span class="wk-key">ESC</span> BACK']);
  }
  refreshCard() {
    const s = this.s;
    const cpu = this.online ? null : `${CPU_LABEL[cpuPref()]} CPU`;
    const k = EVENT_KINDS.find((x) => x.kind === s.kind) || EVENT_KINDS[0];
    let big, desc, chips = [];
    if (s.kind === 'stunt') {
      const st = stuntList().find((x) => x.stuntId === s.stuntId) || stuntList()[0];
      big = st?.name || 'STUNT'; desc = st?.desc || k.desc; chips = ['3 ATTEMPTS', st?.flow === 'drive' ? 'DRIVING CHALLENGE' : 'DRIVER LAUNCH', cpu].filter(Boolean);
    } else {
      const t = TRACKS.find((x) => x.id === s.trackId) || {};
      big = (t.name || s.trackId || '').toUpperCase(); desc = k.desc;
      chips = [k.name, s.kind === 'race' ? `${s.laps} LAP${s.laps > 1 ? 'S' : ''}` : 'LAST MAN STANDING', `${(this.online ? 0 : s.aiCount) + 1}+ CARS`, (t.timeOfDay || 'day').toUpperCase(), s.aiCount > 0 ? cpu : null].filter(Boolean);
    }
    setHtml(this.cardEl, `<div class="wk-tag" style="background:var(--c);color:var(--ink)">${escapeHtml(k.name)}</div><div class="icon">${k.icon}</div><div class="big">${escapeHtml(big)}</div><div class="desc">${escapeHtml(desc)}</div><div class="meta">${chips.map((c) => `<span class="chip">${escapeHtml(c)}</span>`).join('')}</div>`);
    this.menu?.refresh();
  }
  surprise() {
    if (this._spinning) return;
    const s = this.s;
    const roll = () => {
      s.kind = pick(EVENT_KINDS).kind;
      s.trackId = pick(trackList(s.kind)).id;
      s.stuntId = pick(stuntList()).stuntId;
      s.laps = pick([2, 3, 3, 4, 5]);
      s.aiCount = this.online ? s.aiCount : pick(IS_WEB && platform.isMobile ? [3, 5, 5, 7, 9] : [5, 7, 9, 11, 15, 19]);
      this.refreshCard();
    };
    // slot-machine spin: fast rolls that slow down, then lock in and go
    this._spinning = true;
    const delays = [60, 60, 60, 70, 80, 95, 115, 140, 175, 220];
    let i = 0;
    const step = () => {
      if (this.disposed) return;
      roll(); this.ui.sfx('move');
      if (i < delays.length) { this._t = setTimeout(step, delays[i++]); return; }
      this.ui.toast('THE WHEEL OF MAYHEM HAS SPOKEN!', { type: 'good', ms: 1500 });
      this.cardEl.parentElement?.classList.add('locked');
      this._t = setTimeout(() => { this._spinning = false; this.go(); }, 700);
    };
    step();
  }
  go() {
    // double-trigger guard (Enter + click, key repeat): one start per screen visit; online retry allowed after 2 s
    const now = performance.now();
    if (this._wentAt && now - this._wentAt < (this.online ? 2000 : 1e9)) return;
    this._wentAt = now;
    const s = this.s;
    const name = s.kind === 'stunt' ? stuntName(s.stuntId) : trackName(s.trackId);
    const opts = { kind: s.kind, trackId: s.kind === 'stunt' ? undefined : s.trackId, stuntId: s.kind === 'stunt' ? s.stuntId : undefined, laps: s.kind === 'race' ? s.laps : undefined, aiCount: s.kind === 'stunt' ? 0 : s.aiCount, name };
    if (this.online) {
      const sess = this.game.session;
      if (!sess?.isLeader) { this.ui.toast('Only the room leader can start events', { type: 'warn' }); return; }
      try { sess.startEvent({ kind: opts.kind, trackId: opts.trackId, stuntId: opts.stuntId, laps: opts.laps, name }); } catch (e) { this.ui.toast('Could not start: ' + e.message, { type: 'error' }); }
      return;
    }
    this.ui.startQuick(opts);
  }
  back() { clearTimeout(this._t); this._spinning = false; this.ui.show(this.online ? 'lobby' : 'main'); }
  dispose() { super.dispose(); this.disposed = true; clearTimeout(this._t); }
}

// ================================================================== WRECK CUP (single-player tournament setup)
const CUP_MIX = [
  { value: 'all', label: 'THE FULL MONTY', kinds: ['race', 'derby', 'stunt'] },
  { value: 'race,derby', label: 'NO STUNTS', kinds: ['race', 'derby'] },
  { value: 'race', label: 'RACES ONLY', kinds: ['race'] },
  { value: 'race,stunt', label: 'NO DERBY', kinds: ['race', 'stunt'] },
];
export function eventLabel(ev) {
  if (!ev) return '';
  if (ev.kind === 'stunt') return stuntName(ev.stuntId) || 'STUNT';
  if (ev.kind === 'derby') return trackName(ev.trackId) || 'DERBY';
  return trackName(ev.trackId) || ev.name || 'RACE';
}
export function eventSub(ev) {
  if (!ev) return '';
  if (ev.kind === 'race') return `RACE · ${ev.laps || 3} LAP${(ev.laps || 3) > 1 ? 'S' : ''}`;
  if (ev.kind === 'derby') return 'DERBY · LAST CAR RUNNING';
  return 'STUNT · BEST OF 3';
}
export class CupScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const last = ui.lastCup || {};
    this.s = { events: last.events || 5, aiCount: last.aiCount ?? DEFAULT_AI, laps: last.laps || 2, mix: last.mix || 'all', seed: Math.floor(Math.random() * 1e9) };
    const s = this.s;
    this.title('WRECK CUP', 'SINGLE PLAYER TOURNAMENT');
    const col = h('div', 'wk-col-left'); col.style.width = '40rem';
    this.menu = new Menu(ui, [
      { label: 'EVENTS', type: 'select', options: [3, 4, 5, 6, 8].map((n) => ({ value: n, label: String(n) })), get: () => s.events, set: (v) => { s.events = v; this.refreshCard(); } },
      { label: 'OPPONENTS', type: 'select', options: [3, 5, 7, 9, 11, 15].map((n) => ({ value: n, label: String(n) })), get: () => s.aiCount, set: (v) => { s.aiCount = v; this.refreshCard(); } },
      { label: 'CPU SKILL', type: 'select', options: CPU_OPTS, get: () => cpuPref(), set: (v) => { settings.cpuSkill = v; this.refreshCard(); } },
      { label: 'LAPS PER RACE', type: 'select', options: [1, 2, 3, 4].map((n) => ({ value: n, label: String(n) })), get: () => s.laps, set: (v) => { s.laps = v; this.refreshCard(); } },
      { label: 'EVENT MIX', type: 'select', options: CUP_MIX.map((m) => ({ value: m.value, label: m.label })), get: () => s.mix, set: (v) => { s.mix = v; this.refreshCard(); } },
      { label: 'RESHUFFLE EVENTS', sub: '↻', action: () => { s.seed = Math.floor(Math.random() * 1e9); this.refreshCard(true); } },
      { label: 'START THE CUP!', cls: 'go big', action: () => this.go() },
      { label: 'BACK', cls: 'small', action: () => this.back() },
    ], { onBack: () => this.back() });
    this.menu.index = 6; this.menu.refresh();
    col.appendChild(this.menu.el); this.el.appendChild(col);
    this.cardEl = this.card();
    this.refreshCard();
    this.foot(['<span class="wk-key">↑↓</span> SELECT', '<span class="wk-key">◀ ▶</span> CHANGE', '<span class="wk-key">ENTER</span> GO', '<span class="wk-key">ESC</span> BACK']);
  }
  kinds() { return (CUP_MIX.find((m) => m.value === this.s.mix) || CUP_MIX[0]).kinds; }
  /** Same deterministic generator the session uses -> the preview is exactly what will be played. */
  playlist() {
    const sess = this.game.session, s = this.s;
    try {
      const fake = { state: { options: { tournamentLength: s.events, laps: s.laps, allowedKinds: this.kinds() } }, deps: sess.deps, _catalog: () => sess._catalog(), _err: () => {} };
      return SessionCore.prototype.makePlaylist.call(fake, 'cup:' + s.seed);
    } catch (e) { console.error('[ui] cup preview failed', e); return []; }
  }
  refreshCard(flash) {
    const pl = this.playlist();
    this.preview = pl;
    const rows = pl.map((ev, i) => {
      const k = EVENT_KINDS.find((x) => x.kind === ev.kind) || EVENT_KINDS[0];
      return `<div class="wk-prow" style="--i:${i}"><span class="sm" style="min-width:1.6rem">${i + 1}</span><span class="chip" style="background:${ev.kind === 'race' ? 'var(--c)' : ev.kind === 'derby' ? 'var(--r)' : 'var(--y)'}"></span><span class="nm">${escapeHtml(String(eventLabel(ev)).toUpperCase())}</span><span class="sm">${escapeHtml(k.name)}${ev.kind === 'race' ? ' · ' + (ev.laps || 3) + 'L' : ''}</span></div>`;
    }).join('');
    setHtml(this.cardEl, `<div class="wk-tag" style="background:var(--y);color:var(--ink)">THE ROAD TO GLORY</div>
      <div class="wk-list" style="margin-top:.8rem">${rows}</div>
      <div class="desc" style="font-size:1.45rem;margin-top:1rem">${this.s.aiCount + 1} DRIVERS. POINTS FOR EVERY FINISH, PODIUM BONUS FOR THE TOP 3. MOST POINTS AFTER ${pl.length} EVENTS LIFTS THE TROPHY. ${CPU_LABEL[cpuPref()]} CPU DRIVERS.</div>`);
    if (flash) { const p = this.cardEl.parentElement; p?.classList.remove('locked'); void p?.offsetWidth; p?.classList.add('locked'); }
    this.menu?.refresh();
  }
  go() {
    if (this._went) return; // double-trigger guard
    this._went = true;
    const s = this.s;
    this.ui.lastCup = { events: s.events, aiCount: s.aiCount, laps: s.laps, mix: s.mix };
    this.ui.lastQuick = null;
    try { this.game.startCup({ events: s.events, aiCount: s.aiCount, laps: s.laps, allowedKinds: this.kinds(), seed: 'cup:' + s.seed }); }
    catch (e) { console.error(e); this.ui.toast('Could not start the cup: ' + (e.message || e), { type: 'error' }); }
  }
  back() { this.ui.show('main'); }
}

// ================================================================== HOW TO PLAY
export class HelpScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    this.from = data.from || 'main';
    if (this.from === 'pause') this.el.appendChild(h('div', 'wk-dim'));
    const touch = touchEnv.active;
    this.title('HOW TO PLAY', touch ? 'TOUCH CONTROLS' : 'KEYBOARD · GAMEPAD');
    const wrap = h('div', 'wk-help');
    const ctl = touch
      ? TOUCH_CONTROLS.map(([a, k], i) => `<div class="r t" style="--i:${i};grid-template-columns:1fr 1.5fr"><span class="a">${escapeHtml(a)}</span><span class="k">${escapeHtml(k)}</span></div>`).join('')
      : CONTROLS.map(([a, k, p], i) => `<div class="r" style="--i:${i}"><span class="a">${escapeHtml(a)}</span><span class="k">${escapeHtml(k)}</span><span class="k p">${escapeHtml(p)}</span></div>`).join('');
    const basics = BASICS.map(([t, d], i) => `<div class="b" style="--i:${i + 4}"><span class="wk-tag">${escapeHtml(t)}</span><span>${escapeHtml(touch ? d.replace(/HOLD CTRL/g, 'HOLD EJECT') : d)}</span></div>`).join('');
    const hd = touch ? '<div class="r hd" style="grid-template-columns:1fr 1.5fr"><span class="a">ACTION</span><span class="k">TOUCH</span></div>'
      : '<div class="r hd"><span class="a">ACTION</span><span class="k">KEYBOARD</span><span class="k p">GAMEPAD</span></div>';
    wrap.innerHTML = `<div class="wk-panel c1"><div class="wk-unskew">${hd}${ctl}</div></div>
      <div class="wk-panel c2"><div class="wk-unskew"><div class="wk-tag" style="background:var(--y);color:var(--ink)">THE BASICS</div>${basics}</div></div>`;
    this.el.appendChild(wrap);
    this.menu = new Menu(ui, [{ label: 'GOT IT!', cls: 'go', action: () => this.back() }], { onBack: () => this.back() });
    const mw = h('div', 'wk-help-btn'); mw.appendChild(this.menu.el); this.el.appendChild(mw);
    this.foot(['<span class="wk-key">ENTER</span> / <span class="wk-key">ESC</span> BACK']);
  }
  back() { this.ui.show(this.from === 'pause' ? 'pause' : this.from, this.from === 'options' ? { from: 'main' } : {}); }
}

// ================================================================== GARAGE
export class GarageScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const bg = h('div', 'wk-garage-bg', '<div class="sun"></div><div class="word">GARAGE</div>');
    this.el.appendChild(bg);
    this.canvas = h('canvas', 'wk-garage-canvas'); this.el.appendChild(this.canvas);
    this.title('GARAGE', 'PICK YOUR RIDE');
    const col = h('div', 'wk-col-left'); col.style.width = '36rem';
    const specs = CAR_SPECS;
    this.menu = new Menu(ui, [
      { label: 'CAR', type: 'select', options: specs.map((s, i) => ({ value: s.id, label: `${s.name.toUpperCase()}  ${i + 1}/${specs.length}` })), get: () => settings.carId, set: (v) => { settings.carId = v; this.changed(); } },
      { label: 'PAINT', type: 'select', options: CAR_COLORS.map((c, i) => ({ value: c, label: PAINT_NAMES[i] || `CUSTOM #${i + 1}` })), get: () => settings.carColor, set: (v) => { settings.carColorPicked = true; settings.carColor = v; this.changed(); } },
      { label: 'NAME', type: 'input', maxLength: 16, placeholder: 'YOUR NAME', get: () => settings.playerName, set: (v) => { const n = String(v).trim().slice(0, 16); if (n) { settings.playerName = n; this.pushSession(); } } },
      { label: 'DONE', cls: 'go', action: () => this.back() },
    ], { onBack: () => this.back() });
    col.appendChild(this.menu.el);
    const info = h('div', 'wk-panel wk-garage-info'); info.style.cssText = 'margin-top:1.4rem;padding:1rem 1.4rem;width:34rem';
    this.info = h('div', 'wk-unskew'); info.appendChild(this.info);
    col.appendChild(info);
    this.sw = h('div', 'wk-swatches wk-i');
    CAR_COLORS.forEach((c) => { const s = h('div', 'wk-sw'); s.style.background = c; s.onclick = () => { settings.carColorPicked = true; settings.carColor = c; ui.sfx('move'); this.changed(); }; s._c = c; this.sw.appendChild(s); });
    col.appendChild(this.sw);
    this.el.appendChild(col);
    this.foot(['<span class="wk-key">◀ ▶</span> CHANGE', '<span class="wk-key">DRAG</span> SPIN', '<span class="wk-key">ESC</span> DONE']);
    this.preview = null;
    // create the WebGL preview after the screen is in the DOM (needs layout size)
    requestAnimationFrame(() => { if (!this.disposed) { this.preview = new GaragePreview(this.canvas); this.changed(true); } });
    this.changed(true);
  }
  changed(silent) {
    const spec = getSpec(settings.carId);
    const st = spec.stats || {};
    const bar = (v) => { let s = '<div class="wk-bar">'; for (let i = 1; i <= 10; i++) s += `<i class="${i <= v ? 'on' + (v >= 9 && i >= 9 ? ' hi' : '') : ''}"></i>`; return s + '</div>'; };
    setHtml(this.info, `<div class="wk-h2" style="color:var(--y)">${escapeHtml(spec.name.toUpperCase())}</div>
      <div class="wk-hint" style="margin-top:.3rem;line-height:1.05">${escapeHtml(spec.desc || '')}</div>
      <div class="wk-stats"><span class="k">SPEED</span>${bar(st.speed || 0)}<span class="k">ACCEL</span>${bar(st.accel || 0)}<span class="k">HANDLING</span>${bar(st.handling || 0)}<span class="k">STRENGTH</span>${bar(st.strength || 0)}</div>
      <div class="wk-hint" style="margin-top:.6rem;opacity:.8">${spec.mass ? fmtNum(spec.mass) + ' KG · ' : ''}${spec.engine ? (spec.engine.character || '').toUpperCase() + ' · ' + spec.engine.gears + '-SPEED' : ''}</div>`);
    for (const s of this.sw.children) toggleCls(s, 'sel', s._c === settings.carColor);
    this.preview?.setCar(spec, settings.carColor);
    if (!silent) this.pushSession();
  }
  pushSession() {
    try { if (this.game.session?.state) this.game.session.setLocalPlayer?.({ name: settings.playerName, carId: settings.carId, color: localSessionColor(this.game.session) }); } catch (e) { console.error(e); }
  }
  update(dt) { super.update(dt); this.preview?.update(dt); }
  back() { this.ui.show(this.data.from || (this.game.session?.isOnline ? 'lobby' : 'main')); }
  dispose() { super.dispose(); this.disposed = true; this.preview?.dispose(); this.preview = null; }
}

// ================================================================== MULTIPLAYER
export class MultiplayerScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    this.title('MULTIPLAYER', 'UP TO 20 MANIACS');
    this.code = settings.lastRoom || '';
    this.ip = '';
    this.rooms = [];
    this.roomSel = null;
    this.busy = false;
    const col = h('div', 'wk-col-left'); col.style.width = '42rem';
    this.menu = new Menu(ui, [
      { label: 'HOST GAME', cls: 'go big', action: () => this.host() },
      { label: 'REJOIN LAST GAME', hidden: () => !settings.lastRoom || settings.lastRoom === '*', sub: () => String(settings.lastRoom || '').toUpperCase(), action: () => this.join(settings.lastRoom) },
      // browser/PWA build: no UDP in a browser -> no LAN browser / direct IP; everything goes through the room code
      ...(IS_WEB ? [] : [{ label: 'LAN GAME', type: 'select', options: () => (this.rooms.length ? this.rooms.map((r, i) => ({ value: i, label: `${r.players ?? '?'}/${r.maxPlayers ?? 20} · ${String(r.hostName || 'ROOM').toUpperCase()}` })) /* count first: a long host name gets the ellipsis, not the count */ : [{ value: -1, label: 'SEARCHING…' }]),
        get: () => (this.rooms.length ? Math.min(this.roomSel ?? 0, this.rooms.length - 1) : -1), set: (v) => { this.roomSel = v; } },
      { label: 'JOIN LAN GAME', disabled: () => !this.rooms.length, action: () => { const r = this.rooms[this.roomSel ?? 0]; if (r) this.join(r.address || r.roomCode); } }]),
      { label: 'ROOM CODE', type: 'input', maxLength: 12, placeholder: 'ABCD12', get: () => this.code, set: (v) => { this.code = v.trim().toUpperCase(); }, submit: () => this.join(this.code) },
      { label: 'JOIN BY CODE', action: () => this.join(this.code) },
      ...(IS_WEB ? [] : [{ label: 'DIRECT IP', type: 'input', maxLength: 40, placeholder: '192.168.1.20:41234', get: () => this.ip, set: (v) => { this.ip = v.trim(); }, submit: () => this.join(this.ip) },
      { label: 'CONNECT TO IP', action: () => this.join(this.ip) }]),
      { label: 'GARAGE', cls: 'small', action: () => ui.show('garage', { from: 'multiplayer' }) },
      { label: 'BACK', cls: 'small', action: () => this.back() },
    ], { onBack: () => this.back() });
    col.appendChild(this.menu.el); this.el.appendChild(col);
    this.cardEl = this.card();
    this.cardEl.innerHTML = (IS_WEB
      ? `<div class="wk-tag" style="background:var(--c);color:var(--ink)">ROOM CODE</div><div class="desc" style="margin-top:.8rem;min-height:8rem;font-size:1.45rem;line-height:1.3">HOST A GAME AND SHARE THE 5-LETTER CODE FROM THE LOBBY, OR TYPE A FRIEND'S CODE ABOVE. WORKS WITH THE PC VERSION TOO.</div>`
      : `<div class="wk-tag" style="background:var(--c);color:var(--ink)">LAN ROOMS</div><div class="wk-list" style="margin-top:.8rem;min-height:8rem"></div>`) + `
      <div class="wk-hint" style="margin-top:1rem">PLAYING AS <b style="color:var(--y);font-weight:normal">${escapeHtml(String(settings.playerName).toUpperCase())}</b></div><div class="wk-hint st" style="margin-top:.4rem;color:var(--c)"></div>`;
    this.list = this.cardEl.querySelector('.wk-list'); this.status = this.cardEl.querySelector('.st');
    this.subs.on('net:status', ({ status, message } = {}) => { setText(this.status, String(message || status || '').toUpperCase()); });
    this.foot(['<span class="wk-key">ENTER</span> SELECT', '<span class="wk-key">ESC</span> BACK']);
    this._acc = 99;
  }
  update(dt) {
    super.update(dt);
    this._acc += dt;
    if (this._acc > 1 && this.list) {
      this._acc = 0;
      let rooms = [];
      try { rooms = this.game.net?.getLanRooms?.() || []; } catch {}
      const key = rooms.map((r) => r.roomCode + r.players + r.phase).join('|');
      if (key !== this._key) {
        this._key = key; this.rooms = rooms;
        this.list.innerHTML = rooms.length ? '' : '<div class="wk-hint" style="opacity:.7">Scanning the neighborhood for maniacs…</div>';
        rooms.forEach((r, i) => {
          const row = h('div', 'wk-prow wk-i');
          row.style.setProperty('--i', i); row.style.cursor = 'pointer';
          row.innerHTML = `<span class="nm">${escapeHtml(String(r.hostName || 'ROOM').toUpperCase())}</span><span class="sm">${escapeHtml(String(r.phase || 'lobby').toUpperCase())}</span><span class="sm">${r.players ?? '?'}/${r.maxPlayers ?? 20}</span>`;
          row.onclick = () => this.join(r.address || r.roomCode);
          this.list.appendChild(row);
        });
        this.menu.refresh();
      }
    }
  }
  async host() {
    if (this.busy) return; this.busy = true;
    setText(this.status, 'OPENING THE GARAGE DOORS…');
    try {
      const r = await this.game.hostGame();
      if (r && r.ok === false) { this.ui.toast(r.error || 'Could not host', { type: 'error' }); setText(this.status, ''); }
      else if (this.disposed || this.ui.screen !== 'multiplayer') { this.game.leaveSession(); } // player backed out meanwhile
      else { if (r?.roomCode) settings.lastRoom = r.roomCode; this.ui.show('lobby'); }
    } catch (e) { this.ui.toast('Host failed: ' + (e.message || e), { type: 'error' }); }
    this.busy = false;
  }
  async join(code) {
    code = String(code || '').trim();
    if (!code) { this.ui.toast('Enter a room code or IP first', { type: 'warn' }); return; }
    if (this.busy) return; this.busy = true;
    setText(this.status, `JOINING ${code.toUpperCase()}…`);
    try {
      const r = await this.game.joinGame(code);
      if (r && r.ok) {
        // remember the room CODE (stable, works over LAN + internet), not the LAN address (port changes per run)
        settings.lastRoom = r.roomCode && r.roomCode !== '*' ? r.roomCode : code;
        // backed out of the screen while the join was pending -> don't leave a hidden session running behind the menu
        if (this.disposed || this.ui.screen !== 'multiplayer') { if (this.ui.screen !== 'lobby' && this.ui.screen !== 'loading' && this.ui.screen !== 'hud') this.game.leaveSession(); }
        else this.ui.show('lobby');
      }
      else { this.ui.toast((r && r.error) || 'Could not join that room', { type: 'error' }); setText(this.status, ''); }
    } catch (e) { this.ui.toast('Join failed: ' + (e.message || e), { type: 'error' }); setText(this.status, ''); }
    this.busy = false;
  }
  back() { this.ui.show('main'); }
  dispose() { super.dispose(); this.disposed = true; }
}

// ================================================================== LOBBY
export class LobbyScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const sess = this.game.session;
    this.fake = !sess?.state;
    this.state = () => (this.fake ? (this._fs || (this._fs = fakeLobbyState(this.game))) : sess.state);
    const st = this.state();
    const isLeader = () => (this.fake ? true : !!sess.isLeader);
    const opts = () => this.state()?.options || {};
    const code = this.fake ? 'WRK7Q2' : (this.game.net?.roomCode || st?.id?.slice(0, 6) || '—');
    const head = h('div', 'wk-title-bar');
    head.innerHTML = `<div><div class="wk-h1" style="font-size:2.6rem">LOBBY</div></div><div style="margin-left:1.5rem"><div class="wk-tag" style="background:var(--c);color:var(--ink)">ROOM CODE</div><div class="wk-code">${escapeHtml(String(code))}</div></div>`;
    this.el.appendChild(head);
    this.code = String(code);
    const codeEl = head.querySelector('.wk-code'); codeEl.classList.add('wk-i'); codeEl.style.cursor = 'pointer'; codeEl.title = 'Click to copy'; codeEl.onclick = () => this.copyCode();
    const col = h('div', 'wk-col-left wk-lobby-col'); col.style.top = '10.5rem'; col.style.width = '33rem';
    const kindsOpts = [{ value: 'all', label: 'EVERYTHING' }, { value: 'race', label: 'RACES ONLY' }, { value: 'derby,race', label: 'NO STUNTS' }, { value: 'derby,stunt', label: 'CARNAGE ONLY' }, { value: 'race,stunt', label: 'NO DERBY' }];
    this.kindsOpts = kindsOpts;
    // PLAY: WRECK CUP (mixed playlist) or ONE EVENT (host picks the exact type + track/arena/stunt; replicated in
    // options.format / options.single so every player sees what's next)
    const one = () => opts().format === 'single';
    const lead1 = () => isLeader() && one(), leadCup = () => isLeader() && !one();
    const setSingle = (patch) => {
      const g = { ...this.singleSel(), ...patch };
      if (g.kind !== 'stunt' && !trackList(g.kind).some((t) => t.id === g.trackId)) g.trackId = trackList(g.kind)[0]?.id;
      this.setOpt({ single: g });
    };
    this.menu = new Menu(ui, [
      { label: 'READY', type: 'toggle', on: 'READY!', off: 'NOT READY', hidden: () => isLeader() && false, get: () => !!this.state()?.players?.[sess?.localId]?.ready, set: (v) => { try { sess?.setReady?.(v); } catch (e) { console.error(e); } } },
      { label: 'START CUP', cls: 'go', hidden: () => !isLeader(), labelFn: () => (one() ? 'START EVENT' : 'START CUP'), action: () => { if (this.fake) return; this.game.startTournament(); } },
      { label: 'PLAY', type: 'select', hidden: () => !isLeader(), options: [{ value: 'cup', label: 'WRECK CUP' }, { value: 'single', label: 'ONE EVENT' }], get: () => (one() ? 'single' : 'cup'),
        set: (v) => this.setOpt(v === 'single' ? { format: 'single', single: this.singleSel() } : { format: 'cup' }) },
      { label: 'EVENT', type: 'select', hidden: () => !lead1(), options: EVENT_KINDS.map((k) => ({ value: k.kind, label: k.name })), get: () => this.singleSel().kind, set: (v) => setSingle({ kind: v }) },
      { label: 'TRACK', type: 'select', hidden: () => !lead1() || this.singleSel().kind === 'stunt', labelFn: () => (this.singleSel().kind === 'derby' ? 'ARENA' : 'TRACK'),
        options: () => trackList(this.singleSel().kind).map((t) => ({ value: t.id, label: t.name.toUpperCase() })), get: () => this.singleSel().trackId, set: (v) => setSingle({ trackId: v }) },
      { label: 'STUNT', type: 'select', hidden: () => !lead1() || this.singleSel().kind !== 'stunt', options: () => stuntList().map((t) => ({ value: t.stuntId, label: t.name })), get: () => this.singleSel().stuntId, set: (v) => setSingle({ stuntId: v }) },
      { label: 'EVENTS', type: 'select', hidden: () => !leadCup(), options: [3, 4, 5, 6, 8, 10].map((n) => ({ value: n, label: String(n) })), get: () => opts().tournamentLength ?? 5, set: (v) => this.setOpt({ tournamentLength: v }) },
      { label: 'CPU FILL', type: 'select', hidden: () => !isLeader(), options: Array.from({ length: 20 }, (_, i) => ({ value: i, label: i ? String(i) : 'NONE' })), get: () => opts().aiCount ?? 0, set: (v) => this.setOpt({ aiCount: v }) },
      { label: 'CPU SKILL', type: 'select', hidden: () => !isLeader(), options: CPU_OPTS, get: () => cpuSkillOf(opts().cpuSkill), set: (v) => { settings.cpuSkill = v; this.setOpt({ cpuSkill: v }); } },
      { label: 'LAPS', type: 'select', hidden: () => !isLeader() || (one() && this.singleSel().kind !== 'race'), options: [1, 2, 3, 4, 5, 6, 8, 10].map((n) => ({ value: n, label: String(n) })),
        get: () => (one() ? this.singleSel().laps : (opts().laps ?? 3)), set: (v) => (one() ? setSingle({ laps: v }) : this.setOpt({ laps: v })) },
      { label: 'EVENT MIX', type: 'select', hidden: () => !leadCup(), options: kindsOpts, get: () => { const k = opts().allowedKinds; if (!Array.isArray(k) || k.length >= 3) return 'all'; const j = [...k].sort().join(','); return kindsOpts.some((o) => o.value === j) ? j : 'all'; },
        set: (v) => this.setOpt({ allowedKinds: v === 'all' ? ['race', 'derby', 'stunt'] : v.split(',') }) },
      // keyboard/gamepad kick: pick a driver with ◀ ▶, ENTER twice (mouse: click their row twice)
      { label: 'KICK', type: 'select', cls: 'small', hidden: () => !isLeader() || this.fake || !this.kickable().length,
        labelFn: () => (this._kickArm && this._kickArm === this._kickSel ? 'KICK? ENTER AGAIN' : 'KICK'),
        options: () => this.kickable().map((p) => ({ value: p.id, label: String(p.name || p.id).toUpperCase() })),
        get: () => { const k = this.kickable(); return k.some((p) => p.id === this._kickSel) ? this._kickSel : k[0]?.id; },
        set: (v) => { this._kickSel = v; this._kickArm = null; },
        confirm: () => {
          const k = this.kickable(); const id = k.some((p) => p.id === this._kickSel) ? this._kickSel : k[0]?.id; if (!id) return;
          if (this._kickArm === id) { this._kickArm = null; try { this.game.session.kick?.(id); } catch (err) { console.error(err); } this._dirty = true; return; }
          this._kickArm = id; this._kickSel = id; clearTimeout(this._kickT); this._kickT = setTimeout(() => { this._kickArm = null; this.menu.refresh(); }, 2500);
        } },
      { label: 'COPY ROOM CODE', cls: 'small', sub: () => (this._copied ? 'COPIED!' : ''), action: () => this.copyCode() },
      { label: 'GARAGE', cls: 'small', action: () => ui.show('garage', { from: 'lobby' }) },
      { label: 'CHAT', cls: 'small', sub: 'T', action: () => this.chatIn.focus() },
      { label: 'LEAVE', cls: 'small danger', action: () => this.leave() },
    ], { onBack: () => this.back() });
    col.appendChild(this.menu.el); this.el.appendChild(col);
    // players
    const pl = h('div', 'wk-card wk-lobby-drivers'); pl.style.cssText = 'left:39rem;right:auto;top:10.5rem;width:44rem';
    const pp = h('div', 'wk-panel'); pp.style.padding = '1rem 1.4rem';
    const pu = h('div', 'wk-unskew'); pp.appendChild(pu); pl.appendChild(pp); this.el.appendChild(pl);
    pu.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><div class="wk-tag" style="background:var(--y);color:var(--ink)">DRIVERS</div><div class="wk-hint cnt"></div></div><div class="wk-hint next" style="margin-top:.5rem;color:var(--c);white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div><div class="wk-list" style="margin-top:.5rem"></div><div class="wk-hint auto" style="margin-top:.6rem;color:var(--y)"></div>';
    this.plist = pu.querySelector('.wk-list'); this.cnt = pu.querySelector('.cnt'); this.auto = pu.querySelector('.auto'); this.nextEl = pu.querySelector('.next');
    // leader: click a human player twice to kick them
    this.plist.classList.add('wk-i');
    this.plist.addEventListener('click', (e) => {
      const row = e.target.closest?.('.wk-prow'); const id = row?.dataset?.id;
      const sess2 = this.game.session; const st2 = this.state();
      if (!id || this.fake || !sess2?.isLeader || !sess2.isOnline || id === sess2.localId || st2?.players?.[id]?.isAI) return;
      const name = st2?.players?.[id]?.name || id;
      if (this._kickArm === id) { this._kickArm = null; try { sess2.kick?.(id); } catch (err) { console.error(err); } this._dirty = true; return; }
      this._kickArm = id; this.ui.toast(`Click ${name} again to kick them`, { type: 'warn', ms: 2000 });
      clearTimeout(this._kickT); this._kickT = setTimeout(() => { this._kickArm = null; }, 2500);
    });
    // chat
    const chat = h('div', 'wk-chat wk-panel wk-i');
    // (touch: a SEND button next to the field + the phone keyboard's "send" key; the panel jumps above the keyboard, touchStyles)
    chat.innerHTML = `<div class="wk-unskew" style="display:flex;flex-direction:column;height:100%"><div class="wk-tag" style="align-self:flex-start">TRASH TALK</div><div class="log"></div><div class="row"><input class="wk-input" maxlength="120" placeholder="${touchEnv.active ? 'Tap here to talk trash…' : 'Press T to talk trash…'}" enterkeyhint="send" autocomplete="off" autocorrect="on"><span class="send">SEND</span></div></div>`;
    this.chatLog = chat.querySelector('.log'); this.chatIn = chat.querySelector('input');
    const sendNow = (keepOpen) => { const t = this.chatIn.value.trim(); if (t) this.sendChat(t); this.chatIn.value = ''; if (!keepOpen) this.chatIn.blur(); };
    this.chatIn.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (isEnterKey(e)) { sendNow(false); e.preventDefault(); }
      else if (e.code === 'Escape') { this.chatIn.blur(); e.preventDefault(); }
    });
    const sendBtn = chat.querySelector('.send');
    sendBtn.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the keyboard up while tapping SEND
    sendBtn.addEventListener('click', () => { sendNow(true); });
    this.el.appendChild(chat);
    this.chatLines = [];
    this.subs.on('net:chat', (m = {}) => this.addChat(m.name || playerName(this.game, m.from || m.playerId), m.text));
    this.subs.on('session:changed', () => { this._dirty = true; });
    this.subs.on('net:peer-joined', () => { this._dirty = true; });
    this.subs.on('net:peer-left', () => { this._dirty = true; });
    if (this.fake) { this.addChat('Big Earl', 'my van is gonna eat your hatchback'); this.addChat('Vicky Vroom', 'lol ok grandpa'); this.addChat(null, 'Rita Rampage joined the lobby'); }
    else this.addChat(null, 'Welcome! Share the room code with your friends.');
    this.foot(['<span class="wk-key">↑↓</span> SELECT', '<span class="wk-key">T</span> CHAT', '<span class="wk-key">ESC</span> LEAVE']);
    this._dirty = true; this._acc = 0;
    this.menu.index = isLeader() ? 1 : 0; this.menu.refresh();
  }
  /** The lobby's ONE EVENT selection with defaults filled in (options.single may be missing or partial). */
  singleSel() {
    const op = this.state()?.options || {};
    const g = { kind: 'race', trackId: null, stuntId: null, laps: op.laps ?? 3, ...(op.single || {}) };
    if (!['race', 'derby', 'stunt'].includes(g.kind)) g.kind = 'race';
    if (g.kind !== 'stunt' && !trackList(g.kind).some((t) => t.id === g.trackId)) g.trackId = trackList(g.kind)[0]?.id;
    if (!stuntList().some((t) => t.stuntId === g.stuntId)) g.stuntId = stuntList()[0]?.stuntId;
    return g;
  }
  /** "NEXT UP" line shown to every player (leader picks it, followers see it via the replicated options). */
  nextText() {
    const op = this.state()?.options || {};
    const cpuLine = () => ((op.aiCount ?? 0) > 0 || op.fillTo > 0 ? ` · ${CPU_LABEL[cpuSkillOf(op.cpuSkill)]} CPU` : '');
    if (op.format === 'single') {
      const g = this.singleSel();
      if (g.kind === 'stunt') return `NEXT UP · STUNT · ${stuntName(g.stuntId)}${cpuLine()}`;
      if (g.kind === 'derby') return `NEXT UP · DERBY · ${String(trackName(g.trackId)).toUpperCase()}${cpuLine()}`;
      return `NEXT UP · RACE · ${String(trackName(g.trackId)).toUpperCase()} · ${g.laps} LAP${g.laps > 1 ? 'S' : ''}${cpuLine()}`;
    }
    const k = op.allowedKinds; const j = Array.isArray(k) && k.length < 3 ? [...k].sort().join(',') : 'all';
    const mix = (this.kindsOpts || []).find((o) => o.value === j)?.label || 'EVERYTHING';
    return `NEXT UP · WRECK CUP · ${op.tournamentLength ?? 5} EVENTS · ${mix}${cpuLine()}`;
  }
  kickable() {
    const st = this.state(); const me = this.game.session?.localId;
    return Object.values(st?.players || {}).filter((p) => !p.isAI && p.id !== me);
  }
  copyCode() {
    let ok = false;
    try { nodeRequire('electron').clipboard.writeText(this.code); ok = true; } catch {}
    if (!ok) { try { navigator.clipboard?.writeText(this.code); ok = true; } catch {} }
    this.ui.toast(ok ? `Room code ${this.code} copied — paste it to your friends!` : 'Could not access the clipboard', { type: ok ? 'good' : 'warn' });
    this._copied = ok; clearTimeout(this._copyT); this._copyT = setTimeout(() => { this._copied = false; this.menu.refresh(); }, 2500);
    this.menu.refresh();
  }
  dispose() { super.dispose(); clearTimeout(this._copyT); clearTimeout(this._kickT); }
  setOpt(patch) {
    if (this.fake) { Object.assign(this._fs.options, patch); return; }
    const s = this.game.session;
    if (!s?.isLeader) return;
    try {
      if (typeof s.setOptions === 'function') s.setOptions(patch);
      else if (s.state) { Object.assign(s.state.options, patch); if ('aiCount' in patch) s._fillAI?.(); s._changed?.(); }
    } catch (e) { console.error('[ui] setOptions failed', e); }
    this._dirty = true;
  }
  sendChat(text) {
    if (this.fake) { this.addChat(settings.playerName, text); return; }
    const s = this.game.session;
    try {
      if (typeof s?.sendChat === 'function') s.sendChat(text);
      else { this.game.net?.broadcast?.('chat', { text, name: settings.playerName }, { reliable: true }); this.addChat(settings.playerName, text); }
    } catch (e) { console.error(e); }
  }
  addChat(name, text) {
    if (!text) return;
    const d = h('div', name ? '' : 'sys');
    d.innerHTML = name ? `<b>${escapeHtml(String(name).toUpperCase())}:</b> ${escapeHtml(text)}` : escapeHtml(text);
    this.chatLog.appendChild(d); this.chatLines.push(d);
    while (this.chatLines.length > 9) this.chatLines.shift().remove();
  }
  renderPlayers() {
    const st = this.state(); if (!st) return;
    const players = Object.values(st.players || {}).sort((a, b) => (a.isAI - b.isAI) || ((a.joinedAt || 0) - (b.joinedAt || 0)));
    const localId = this.fake ? 'me' : this.game.session.localId;
    const peers = this.game.net?.peers;
    const humans = players.filter((p) => !p.isAI).length;
    setText(this.cnt, `${humans} HUMAN${humans === 1 ? '' : 'S'} · ${players.length - humans} CPU · MAX ${st.options?.maxPlayers ?? 20}`);
    const html = players.slice(0, 20).map((p, i) => {
      let peer = p._peer || null;
      try { if (!peer && this.game.session?.peerStats) { const ps = this.game.session.peerStats(p.id); if (ps && ps.ping !== null && ps.ping !== undefined) peer = { rtt: ps.ping, via: ps.via }; } } catch {}
      if (!peer) { const np = peers?.get?.(p.id); if (np) peer = np; }
      let ping = p.id === localId ? 'YOU' : p.isAI ? 'CPU' : p.connected === false ? 'LOST' : peer ? `${Math.round(peer.rtt ?? 0)}MS · ${String(peer.via || '').toUpperCase()}` : '…';
      const ver = !p.isAI && this.game.updater?.lobbyTag?.(p.id); // auto-update: OLD / NEW build, own download progress
      if (ver) ping += ' · ' + ver;
      const car = getSpec(p.carId)?.name || '';
      const cls = (p.id === localId ? ' local' : '') + (p.isAI ? ' cpu' : '') + (p.connected === false ? ' gone' : '');
      return `<div class="wk-prow${cls}" data-id="${escapeHtml(p.id)}" style="--i:${i}"><span class="chip" style="background:${escapeHtml(p.color || '#fff')}"></span>${p.id === st.leaderId ? '<span class="crown">♛</span>' : ''}<span class="nm">${escapeHtml(String(p.name || '?').toUpperCase())}</span><span class="sm">${escapeHtml(car.toUpperCase())}</span><span class="sm" style="min-width:6.5rem;text-align:right">${escapeHtml(ping)}</span>${p.isAI ? '' : `<span class="rdy${p.ready ? ' on' : ''}">${p.ready ? 'READY' : 'WAIT'}</span>`}</div>`;
    }).join('');
    // only animate rows on first render; afterwards replace without animation
    // big lobbies (up to 20) switch to compact rows so the list + status line stay on screen
    toggleCls(this.plist, 'dense', players.length > 12);
    this.plist.innerHTML = html;
    if (this._rendered) for (const r of this.plist.children) r.style.animation = 'none';
    this._rendered = true;
  }
  update(dt) {
    if (this.game.input.pressed('chat') && document.activeElement !== this.chatIn) { this.chatIn.focus(); return; }
    super.update(dt);
    this._acc += dt;
    if (this._dirty && this._acc > 0.25) { this._dirty = false; this._acc = 0; this.renderPlayers(); this.menu.refresh(); }
    if (!this.fake && !this.game.session?.state) { this.ui.show('main'); return; }
    // auto-start countdown (if the session exposes one)
    const st = this.state();
    const at = st?.autoStartAt ?? null;
    let txt = '';
    if (!this.fake && st && st.phase && st.phase !== 'lobby') {
      const left = this.game.session.secondsLeft?.();
      txt = `EVENT IN PROGRESS (${String(st.phase).toUpperCase()}) — YOU'RE IN FROM THE NEXT ONE${left ? ` · ${Math.ceil(left)}S` : ''}`;
    } else if (at && this.game.net?.time) {
      const s = Math.ceil((at - this.game.net.time()) / 1000);
      if (s > 0) txt = st.autoStartKind === 'others' ? (this.game.session.isLeader ? `EVERYONE ELSE IS READY — AUTO-START IN ${s}… (OR HIT START)` : `WAITING FOR THE LEADER — AUTO-START IN ${s}…`) : `EVERYONE IS READY! AUTO-START IN ${s}…`;
    }
    else if (this.fake || this.game.session.isLeader) {
      const hum = Object.values(st?.players || {}).filter((p) => !p.isAI && p.connected !== false);
      const rdy = hum.filter((p) => p.ready).length;
      txt = hum.length > 1 ? `${rdy}/${hum.length} READY · YOU'RE THE LEADER: START WHENEVER YOU LIKE` : 'SHARE THE ROOM CODE — OR START RIGHT AWAY WITH CPU DRIVERS';
    } else txt = 'WAITING FOR THE LEADER TO START… (READY UP TO SPEED THINGS UP)';
    setText(this.auto, txt);
    try { setText(this.nextEl, this.nextText()); } catch {}
    // periodic ping refresh
    this._pingAcc = (this._pingAcc || 0) + dt; if (this._pingAcc > 2) { this._pingAcc = 0; this._dirty = true; }
  }
  leave() {
    if (this.fake) { this.ui.show('main'); return; }
    try { this.game.leaveSession(); } catch (e) { console.error(e); }
    if (this.ui.screen === 'lobby') this.ui.show('main');
  }
  back() {
    const leaveIx = this.menu.items.length - 1;
    if (this.menu.index !== leaveIx) { this.menu.index = leaveIx; this.menu.refresh(); this.ui.toast('Press ESC again to leave the lobby', { ms: 1500 }); }
    else this.leave();
  }
}

// ================================================================== LOADING
export class LoadingScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const def = data.def || {};
    const kind = def.kind || 'race';
    const k = EVENT_KINDS.find((x) => x.kind === kind) || { name: String(kind).toUpperCase() };
    const sess = this.game.session?.state;
    const cupName = !this.game.session?.isOnline && sess?.playlist?.length > 1 ? (this.game.cup?.name || 'WRECK CUP') + ' · ' : '';
    const idx = sess?.playlist?.length > 1 ? `${cupName}EVENT ${(sess.eventIndex ?? 0) + 1} OF ${sess.playlist.length}` : (this.game.session?.isOnline ? 'ONLINE EVENT' : 'QUICK EVENT');
    const name = kind === 'stunt' ? (stuntName(def.stuntId) || data.name) : (def.name && !/^(race|derby|stunt)\b/i.test(def.name) ? def.name : trackName(def.trackId) || data.name || 'WRECKOPOLIS');
    const tn = trackName(def.trackId);
    const sub = kind === 'stunt' ? `STUNT SHOW · ${(stuntList().find((s) => s.stuntId === def.stuntId) || {}).sub || '3 ATTEMPTS'}` : kind === 'derby' ? `${tn || 'THE BOWL'} · LAST CAR RUNNING WINS` : [tn && tn.toUpperCase() !== String(name).toUpperCase() ? tn : '', `${def.laps || 3} LAPS`, `${Object.keys(sess?.players || {}).length || 8} CARS`].filter(Boolean).join(' · ');
    const el = h('div', 'wk-loading');
    let pips = '';
    if (sess?.playlist?.length > 1) { const cur = sess.eventIndex ?? 0; pips = '<div class="wk-load-pips">' + sess.playlist.map((_, i) => `<i class="${i < cur ? 'done' : i === cur ? 'cur' : ''}"></i>`).join('') + '</div>'; }
    el.innerHTML = `<div class="wk-load-top">${escapeHtml(idx)} · ${escapeHtml(pick(LOADING_TAGS))}…${pips}</div><div class="wk-load-bar"><i></i></div><div class="wk-load-band"></div><div class="wk-load-ghost">${escapeHtml(k.name)}</div>
      <div class="wk-load-in"><div class="kind"><span class="wk-tag" style="font-size:1.6rem;background:var(--y);color:var(--ink)">${escapeHtml(k.name)}</span></div>
      <div class="name">${escapeHtml(String(name).toUpperCase())}</div><div class="sub">${escapeHtml(sub.toUpperCase())}</div></div>
      <div class="wk-load-tip"><b>PRO TIP</b><span class="tx"></span></div><div class="wk-tire"></div><div class="wk-load-esc wk-hide"></div>`;
    this.el.appendChild(el);
    this.escEl = el.querySelector('.wk-load-esc');
    this.tipEl = el.querySelector('.wk-load-tip .tx');
    // rotating tips: event-specific first, then the general pool (shuffled, no repeats)
    const pool = [...TIPS].sort(() => Math.random() - 0.5);
    this.tips = [...(KIND_TIPS[kind] ? [pick(KIND_TIPS[kind])] : []), ...pool];
    this.tipIx = -1; this.tipT = 0; this.nextTip();
    this.t = 0;
  }
  nextTip() {
    this.tipIx = (this.tipIx + 1) % this.tips.length;
    const el = this.tipEl; if (!el) return;
    el.textContent = this.tips[this.tipIx];
    el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
  }
  update(dt) {
    // escape hatch: if loading takes suspiciously long, let the player bail out (never trap the user)
    this.t += dt;
    this.tipT += dt;
    if (this.tipT > 4.5) { this.tipT = 0; this.nextTip(); }
    if (this.t > 8) {
      if (this.escEl.classList.contains('wk-hide')) {
        this.escEl.classList.remove('wk-hide'); this.escEl.classList.add('wk-i'); this.escEl.style.cursor = 'pointer';
        this.escEl.innerHTML = `TAKING A WHILE… ${tKey('ESC', 'TAP HERE:')} ${this.game.session?.isOnline ? 'LEAVE SESSION' : 'BACK TO MENU'}`;
        this.escEl.onclick = () => this.back();
      }
      if (this.game.input.pressed('back')) this.back();
    }
  }
  back() {
    const g = this.game;
    this.ui.sfx('back');
    try { if (g.session?.isOnline) g.leaveSession(); else g.returnToMenu(); } catch (e) { console.error(e); this.ui.show('main'); }
  }
}

// ================================================================== RESULTS
export class ResultsScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const g = this.game;
    let { results, standings, final } = data;
    if (!results) { const f = fakeResults(g); results = f.results; standings = f.standings; final = true; this.fakePlayers = f.players; }
    this.final = final !== false;
    const sess = g.session?.state;
    this.tournament = !!(sess?.playlist?.length > 1);
    this.lastEvent = !this.tournament || (sess && sess.eventIndex >= sess.playlist.length - 1);
    const def = sess?.event?.def || {};
    const kind = def.kind || (results.some((r) => r.score !== undefined) && !results.some((r) => r.time) ? 'derby' : 'race');
    const evName = kind === 'stunt' ? stuntName(def.stuntId) : (trackName(def.trackId) || 'RESULTS');
    this.title('RESULTS', `${String(evName).toUpperCase()}${this.tournament ? ` · EVENT ${(sess.eventIndex ?? 0) + 1}/${sess.playlist.length}` : ''}`);
    const rows = [...results].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
    // up to 20 drivers: compact rows past 12 so the table never runs into the footer / off-screen
    const wrap = h('div', 'wk-res' + (rows.length > 12 ? ' dense' : ''));
    const localId = this.fakePlayers ? 'me' : g.session?.localId;
    const byId = Object.fromEntries(results.map((r) => [r.playerId, r]));
    const nameOf = (id) => this.fakePlayers?.[id]?.name || sess?.players?.[id]?.name || byId[id]?.name || playerName(g, id);
    const colorOf = (id) => this.fakePlayers?.[id]?.color || sess?.players?.[id]?.color || '#fff';
    const carOf = (id) => getSpec(this.fakePlayers?.[id]?.carId || sess?.players?.[id]?.carId)?.name || '';
    // stunts: BEST (best of N) / TOTAL (rounds add up) / PINS (bowling frames) from the mode's result detail
    const valHdr = kind === 'race' ? 'TIME' : kind === 'stunt' ? (results.find((r) => r.detail?.scoreLabel)?.detail.scoreLabel || 'BEST') : 'SCORE';
    let html = `<div class="hdr"><span>POS</span><span></span><span>DRIVER</span><span style="text-align:right">${valHdr}</span><span style="text-align:right">PTS</span><span style="text-align:right">TOTAL</span></div>`;
    rows.slice(0, 20).forEach((r, i) => {
      const rank = r.rank ?? i + 1;
      const unit = r.detail?.unit;
      const sc = r.score ?? r.detail?.score ?? 0;
      let val = r.dnf ? 'DNF' : kind === 'race' ? fmtTime(r.time) : unit === 'm' ? `${Number(sc).toFixed(1)} M` : fmtNum(sc);
      if (r.dnf && r.wrecks) val = 'WRECKED';
      if (!r.dnf && r.detail?.tbWon) val += ' <small style="font-size:.55em;color:#ff2d92" title="won the sudden-death tie-break">TB</small>';
      const pts = r.points ?? r.pointsGained;
      const tot = standings?.[r.playerId];
      html += `<div class="row${r.playerId === localId ? ' local' : ''}${rank <= 3 ? ' p' + rank : ''}" style="--i:${i}"><span class="rk">${rank}<small style="font-size:.6em">${ordinal(rank)}</small></span><span class="chip" style="background:${escapeHtml(colorOf(r.playerId))}"></span><span class="nm"><b>${escapeHtml(String(nameOf(r.playerId)).toUpperCase())}</b><small>${escapeHtml(carOf(r.playerId).toUpperCase())}</small></span><span class="num">${val}</span><span class="pts">${pts !== undefined ? '+' + pts : ''}</span><span class="num">${tot ?? ''}</span></div>`;
    });
    wrap.innerHTML = html;
    this.el.appendChild(wrap);
    // tournament: standings panel + what's next
    if (this.tournament && standings && Object.keys(standings).length) {
      wrap.classList.add('side');
      const order = Object.entries(standings).sort((a, b) => b[1] - a[1]);
      const myIx = order.findIndex((e) => e[0] === localId);
      const shown = order.slice(0, 8);
      if (myIx >= 8) shown.push(order[myIx]);
      const panel = h('div', 'wk-card wk-standings');
      const next = !this.lastEvent ? sess.playlist[(sess.eventIndex ?? 0) + 1] : null;
      panel.innerHTML = `<div class="wk-panel" style="padding:1rem 1.3rem"><div class="wk-unskew"><div class="wk-tag" style="background:var(--y);color:var(--ink)">${this.lastEvent ? 'FINAL STANDINGS' : 'CUP STANDINGS'}</div>
        <div class="wk-list" style="margin-top:.7rem">${shown.map(([id, pts]) => { const ix = order.findIndex((e) => e[0] === id); return `<div class="wk-prow${id === localId ? ' local' : ''}" style="--i:${ix + 3}"><span class="sm" style="min-width:2.4rem">${ix + 1}${ordinal(ix + 1)}</span><span class="chip" style="background:${escapeHtml(colorOf(id))}"></span><span class="nm">${escapeHtml(String(nameOf(id)).toUpperCase())}</span><span class="sm">${pts} PTS</span></div>`; }).join('')}</div>
        ${next ? `<div class="wk-hint" style="margin-top:.9rem">NEXT UP · EVENT ${(sess.eventIndex ?? 0) + 2}/${sess.playlist.length}</div><div class="big" style="font-size:2rem">${escapeHtml(String(eventLabel(next)).toUpperCase())}</div><div class="wk-hint" style="color:var(--c)">${escapeHtml(eventSub(next))}</div>` : ''}</div></div>`;
      this.el.appendChild(panel);
    }
    const me = rows.find((r) => r.playerId === localId);
    if (me && !me.dnf) {
      const quip = me.rank === 1 ? 'TOTAL DOMINATION!' : me.rank <= 3 ? 'ON THE BOX, BABY!' : me.rank <= 6 ? 'RESPECTABLE CARNAGE.' : 'AT LEAST YOU FINISHED.';
      this.quip = h('div', 'wk-tagline', escapeHtml(quip)); this.quip.style.cssText = 'left:auto;right:4rem;top:3rem';
      this.el.appendChild(this.quip);
    }
    this.hint = h('div', 'wk-foot'); this.hintTxt = h('span', 'wk-hint wk-i'); this.hintTxt.style.cursor = 'pointer'; this.hintTxt.onclick = () => this.confirm();
    this.hint.appendChild(this.hintTxt); this.el.appendChild(this.hint);
    // touch: tap anywhere = ENTER; RACE AGAIN (R) gets its own button
    const tap = h('div', 'wk-tapcatch'); tap.onclick = () => this.confirm(); this.el.prepend(tap);
    this.againBtn = h('span', 'wk-hint wk-i alt wk-hide', '↻ RACE AGAIN'); this.againBtn.style.cursor = 'pointer';
    this.againBtn.onclick = (e) => { e.stopPropagation(); if (this.t >= 0.6) { this.ui.sfx('select'); this.ui.restart(); } };
    this.hint.appendChild(this.againBtn);
    this.t = 0; this.escArmed = 0;
  }
  update(dt) {
    this.t += dt;
    const g = this.game, sess = g.session;
    const online = !!sess?.isOnline;
    const st = sess?.state;
    const canAdvance = !online || !!sess.isLeader;
    let left = null;
    try { left = st?.deadline ? sess.secondsLeft?.() ?? Math.max(0, (st.deadline - g.net.time()) / 1000) : null; } catch {}
    const nextWhat = this.tournament && !this.lastEvent ? 'NEXT EVENT' : this.tournament ? 'PODIUM' : 'LOBBY';
    const T = touchEnv.active; // touch: "TAP TO …" (the whole screen is the button), RACE AGAIN is its own button
    let txt;
    if (left !== null && left !== undefined) txt = `${nextWhat} IN ${Math.ceil(left)}…` + (canAdvance ? (T ? '  TAP TO SKIP' : '  <span class="wk-key">ENTER</span> SKIP') : '');
    else if (this.tournament && !this.lastEvent) txt = canAdvance ? (T ? 'TAP: NEXT EVENT' : '<span class="wk-key">ENTER</span> NEXT EVENT') : 'NEXT EVENT COMING UP…';
    else if (this.tournament) txt = canAdvance ? (T ? 'TAP: TO THE PODIUM' : '<span class="wk-key">ENTER</span> TO THE PODIUM') : 'WAITING FOR THE LEADER…';
    else txt = canAdvance ? (T ? 'TAP TO CONTINUE' : '<span class="wk-key">ENTER</span> CONTINUE' + (!online ? '  ·  <span class="wk-key">R</span> RACE AGAIN' : '')) : 'WAITING FOR THE LEADER…';
    if (this.escArmed > 0) { this.escArmed -= dt; txt = T ? (online ? 'TAP BACK AGAIN TO LEAVE THE SESSION' : 'TAP BACK AGAIN TO QUIT THE CUP') : online ? 'PRESS <span class="wk-key">ESC</span> AGAIN TO LEAVE THE SESSION' : 'PRESS <span class="wk-key">ESC</span> AGAIN TO QUIT THE CUP'; }
    setHtml(this.hintTxt, txt);
    toggleCls(this.againBtn, 'wk-hide', !(T && !online && !this.tournament && canAdvance));
    if (this.t < 0.6) return;
    const inp = g.input;
    if (inp.pressed('confirm')) this.confirm();
    else if (inp.pressed('back')) this.back();
    else if (inp.pressed('reset') && !online && !this.tournament) { this.ui.sfx('select'); this.ui.restart(); }
  }
  confirm() {
    if (this.t < 0.6) return;
    const g = this.game, sess = g.session, online = !!sess?.isOnline;
    this.ui.sfx('select');
    if (online && !sess.isLeader) return; // the session moves on by itself
    if (!online && !this.tournament) { g.returnToMenu(); return; }
    try {
      if (typeof sess?.advance === 'function') { sess.advance(); return; }
      // stub sessions without advance()
      if (this.tournament && this.lastEvent) { this.ui.show('podium', { standings: sess?.state?.standings }); return; }
      if (!online) { g.returnToMenu(); return; }
      sess.returnToLobby?.();
    } catch (e) { console.error(e); if (!online) g.returnToMenu(); }
  }
  back() {
    const g = this.game;
    if (!g.session?.isOnline && !this.tournament) { g.returnToMenu(); return; }
    if (this.escArmed > 0) { this.escArmed = 0; this.ui.sfx('back'); if (g.session?.isOnline) g.leaveSession(); else g.returnToMenu(); return; }
    this.escArmed = 2.5;
  }
}

// ================================================================== PODIUM
export class PodiumScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const g = this.game;
    let standings = data.standings || g.session?.state?.standings;
    let players = data.players || g.session?.state?.players || {};
    if (!standings || !Object.keys(standings).length) { const f = fakeStandings(); standings = f.standings; players = f.players; }
    const order = Object.entries(standings).sort((a, b) => b[1] - a[1]);
    const champ = order[0] ? (players[order[0][0]]?.name || order[0][0]) : '';
    this.title(!g.session?.isOnline && g.cup ? g.cup.name : 'CHAMPIONS', champ ? `CHAMPION: ${String(champ).toUpperCase()}` : 'TOURNAMENT OVER');
    const conf = h('div', 'wk-confetti');
    const cols = ['#ffd21a', '#ff2d3c', '#19d3ff', '#ff2fa0', '#9cf21a', '#fff'];
    let ch = '';
    for (let i = 0; i < 70; i++) ch += `<i style="left:${(Math.random() * 100).toFixed(1)}%;background:${cols[i % cols.length]};animation-duration:${(2.5 + Math.random() * 3).toFixed(2)}s;animation-delay:${(-Math.random() * 5).toFixed(2)}s;transform:rotate(${Math.random() * 360}deg)"></i>`;
    conf.innerHTML = ch; this.el.appendChild(conf);
    const pod = h('div', 'wk-podium');
    const slot = (i) => {
      const e = order[i]; if (!e) return '<div class="wk-pod" style="visibility:hidden"></div>';
      const p = players[e[0]] || {};
      const delay = [0.5, 0.25, 0.75][i];
      return `<div class="wk-pod p${i + 1}" style="animation-delay:${delay}s"><span class="chip" style="background:${escapeHtml(p.color || '#fff')}"></span><div class="nm">${escapeHtml(String(p.name || e[0]).toUpperCase())}</div><div class="pt">${e[1]} PTS</div><div class="blk">${i + 1}</div></div>`;
    };
    pod.innerHTML = slot(1) + slot(0) + slot(2);
    this.el.appendChild(pod);
    const rest = order.slice(3, 10);
    if (rest.length) {
      const l = h('div', 'wk-list'); l.style.cssText = 'position:absolute;right:3rem;top:9rem;width:28rem';
      l.innerHTML = rest.map((e, i) => `<div class="wk-prow" style="--i:${i + 6}"><span class="sm" style="min-width:2.6rem">${i + 4}${ordinal(i + 4)}</span><span class="chip" style="background:${escapeHtml(players[e[0]]?.color || '#fff')}"></span><span class="nm">${escapeHtml(String(players[e[0]]?.name || e[0]).toUpperCase())}</span><span class="sm">${e[1]}</span></div>`).join('');
      this.el.appendChild(l);
    }
    const localId = g.session?.localId;
    const myIx = order.findIndex((e) => e[0] === localId);
    if (myIx >= 0) {
      const q = h('div', 'wk-tagline', escapeHtml(myIx === 0 ? 'KING OF WRECKOPOLIS!' : myIx < 3 ? `${myIx + 1}${ordinal(myIx + 1)} OVERALL — NOT BAD!` : `${myIx + 1}${ordinal(myIx + 1)} OVERALL. THERE'S ALWAYS NEXT TIME.`));
      q.style.cssText = 'left:3.5rem;top:8.5rem'; this.el.appendChild(q);
    }
    this.hint = h('div', 'wk-foot'); this.hintTxt = h('span', 'wk-hint wk-i'); this.hintTxt.style.cursor = 'pointer'; this.hintTxt.onclick = () => this.confirm();
    this.hint.appendChild(this.hintTxt); this.el.appendChild(this.hint);
    const tap = h('div', 'wk-tapcatch'); tap.onclick = () => this.confirm(); this.el.prepend(tap); // touch: tap anywhere = ENTER
    this.t = 0;
    this.ui.sfx('crowd_cheer');
  }
  update(dt) {
    this.t += dt;
    const g = this.game, sess = g.session, online = !!sess?.isOnline;
    let left = null;
    try { left = sess?.state?.deadline ? sess.secondsLeft?.() : null; } catch {}
    const lead = !online || sess.isLeader;
    const T = touchEnv.active;
    setHtml(this.hintTxt, left !== null && left !== undefined ? `BACK TO THE LOBBY IN ${Math.ceil(left)}…${lead ? (T ? '  TAP TO SKIP' : '  <span class="wk-key">ENTER</span> SKIP') : ''}` : lead ? (T ? 'TAP TO CONTINUE' : '<span class="wk-key">ENTER</span> CONTINUE') : 'WAITING FOR THE LEADER…');
    if (this.t < 1) return;
    if (g.input.pressed('confirm')) this.confirm();
    else if (g.input.pressed('back')) this.back();
  }
  confirm() {
    if (this.t < 1) return;
    const g = this.game, sess = g.session;
    this.ui.sfx('select');
    if (!sess?.isOnline) g.returnToMenu();
    else if (sess.isLeader) { try { if (typeof sess.advance === 'function') sess.advance(); else sess.returnToLobby?.(); } catch (e) { console.error(e); } }
  }
  back() { const g = this.game; if (!g.session?.isOnline) g.returnToMenu(); else g.leaveSession(); }
}

// ================================================================== PAUSE
export class PauseScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const g = this.game;
    const online = !!g.session?.isOnline;
    this.el.appendChild(h('div', 'wk-dim'));
    const wrap = h('div', 'wk-pause'); const p = h('div', 'wk-panel'); p.style.padding = '1.6rem 2rem 1.8rem'; const u = h('div', 'wk-unskew');
    // event summary line: track/stunt · lap · position
    let info = '';
    try {
      const def = g.mode?.def || {};
      const hs = g.mode?.getHudState?.() || {};
      const bits = [def.kind === 'stunt' ? stuntName(def.stuntId) : trackName(def.trackId)];
      if (hs.laps > 0 && def.kind === 'race') bits.push(`LAP ${Math.max(1, Math.min(hs.laps, hs.lap || 1))}/${hs.laps}`);
      if (hs.position > 0 && hs.total > 0) bits.push(`${hs.position}${ordinal(hs.position)} OF ${hs.total}`);
      if (hs.stunt) bits.push(hs.stunt.roundLabel || `ATTEMPT ${hs.stunt.attempt || 1}/${hs.stunt.attempts || 3}`);
      // wrap only between the bits ("SURFSIDE BOARDWALK · LAP 3/12 · / 12TH OF 20"), never inside one ("12TH OF / 20")
      info = bits.filter(Boolean).map((b) => escapeHtml(String(b).toUpperCase()).replace(/ /g, '&nbsp;')).join('&nbsp;· ');
    } catch {}
    u.innerHTML = `<div class="wk-h1" style="font-size:3rem;margin-bottom:.3rem">PAUSED</div>${info ? `<div class="wk-tag" style="background:var(--c);color:var(--ink);margin:.1rem 0 .5rem">${info}</div>` : ''}<div class="wk-hint" style="margin-bottom:1rem">${online ? 'THE RACE GOES ON WITHOUT YOU!' : pick(['TAKE A BREATH.', 'THE WALL WILL WAIT.', 'HYDRATE. THEN DESTROY.'])}</div>`;
    const cup = !online && (g.session?.state?.playlist?.length || 0) > 1;
    const quitLabel = online ? 'LEAVE SESSION' : cup ? 'QUIT CUP' : 'QUIT TO MENU';
    this.menu = new Menu(ui, [
      { label: 'RESUME', cls: 'go', action: () => this.back() },
      { label: cup ? 'RESTART EVENT' : 'RESTART', hidden: () => online, action: () => this.restart(cup) },
      { label: 'HOW TO PLAY', action: () => ui.show('help', { from: 'pause' }) },
      { label: 'OPTIONS', action: () => ui.show('options', { from: 'pause' }) },
      { label: quitLabel, cls: 'danger', labelFn: () => (this._quitArm ? (online ? 'REALLY LEAVE?' : cup ? 'REALLY QUIT CUP?' : 'REALLY QUIT?') : quitLabel),
        action: () => {
          // online leaving and quitting a cup lose progress -> ask twice; a quick race quits right away
          // (the armed label must fit the 30rem pause panel; the "progress is lost" detail goes to a toast)
          if ((online || cup) && !this._quitArm) {
            this._quitArm = true; clearTimeout(this._qt); this._qt = setTimeout(() => { this._quitArm = false; this.menu.refresh(); }, 2500);
            if (cup) ui.toast('Quitting ends the cup — progress is lost', { type: 'warn', ms: 2500 });
            return;
          }
          g.setPaused(false); if (online) g.leaveSession(); else g.returnToMenu();
        } },
    ], { onBack: () => this.back() });
    u.appendChild(this.menu.el); p.appendChild(u); wrap.appendChild(p); this.el.appendChild(wrap);
  }
  update(dt) {
    if (this.game.input.pressed('pause') && !this.game.input.pressed('back')) { this.back(); return; }
    super.update(dt);
  }
  restart(cup) {
    const g = this.game;
    if (!cup) { this.ui.restart(); return; }
    // cup: replay the current event (same track/seed); standings only change when an event finishes
    const def = g.session?.state?.event?.def;
    g.setPaused(false);
    if (def && g.session.startEvent(def)) return;
    this.ui.resume();
  }
  dispose() { super.dispose(); clearTimeout(this._qt); }
  back() { this.ui.resume(); }
}

// ================================================================== OPTIONS
export class OptionsScreen extends Screen {
  constructor(ui, data) {
    super(ui, data);
    const g = this.game;
    this.from = data.from || 'main';
    if (this.from === 'pause') this.el.appendChild(h('div', 'wk-dim'));
    this.title('OPTIONS', 'TWEAK THE MAYHEM');
    const apply = () => { try { g.applySettings(); } catch (e) { console.error(e); } };
    const vol = (label, key) => ({ label, type: 'slider', step: 0.05, get: () => settings[key] ?? 0.8, set: (v) => { settings[key] = v; apply(); } });
    const tog = (label, key, cb) => ({ label, type: 'toggle', get: () => !!settings[key], set: (v) => { settings[key] = v; cb ? cb(v) : apply(); } });
    const camNames = ['CHASE NEAR', 'CHASE FAR', 'HOOD', 'BUMPER'];
    const col = h('div', 'wk-col-left'); col.style.width = '44rem';
    this.menu = new Menu(ui, [
      vol('MASTER VOLUME', 'masterVolume'), vol('SFX VOLUME', 'sfxVolume'), vol('MUSIC VOLUME', 'musicVolume'), vol('ENGINE VOLUME', 'engineVolume'),
      { label: 'QUALITY', type: 'select', options: [{ value: 'low', label: 'LOW' }, { value: 'medium', label: 'MEDIUM' }, { value: 'high', label: 'HIGH' }], get: () => settings.quality, set: (v) => { settings.quality = v; apply(); } },
      { ...tog('FULLSCREEN', 'fullscreen'), hidden: () => !canFullscreen() }, // iPhone: no Fullscreen API (home-screen app is fullscreen)
      { label: 'CAMERA', type: 'select', options: camNames.map((n, i) => ({ value: i, label: n })), get: () => settings.cameraMode | 0, set: (v) => { settings.cameraMode = v; } },
      tog('BLOOD MODE', 'bloodMode', () => {}), tog('GORE', 'gore', () => {}), tog('SHOW FPS', 'showFps', () => {}), tog('INVERT STEERING', 'invertSteer', () => {}),
      // FIX-TOUCH: only on phones / touch screens (the desktop list is unchanged)
      ...this.touchItems(),
      { label: 'BACK', cls: 'small', action: () => this.back() },
    ], { onBack: () => this.back() });
    col.appendChild(this.menu.el); this.el.appendChild(col);
    const c = this.card();
    c.innerHTML = touchEnv.active
      ? `<div class="wk-tag" style="background:var(--c);color:var(--ink)">TOUCH CONTROLS</div><div class="desc" style="font-size:1.45rem;line-height:1.25">
      LEFT THUMB: SLIDE TO STEER (OR STEERING: TILT)<br>RIGHT THUMB: GAS · BRAKE · NITRO · HANDBRAKE<br>SLIDE BETWEEN THEM WITHOUT LIFTING<br>
      STUNTS: HOLD EJECT, LET GO = LAUNCH<br>TOP RIGHT: LOOK · RESET · CAM · TABLE · PAUSE<br><span style="opacity:.8">TILT: HOLD THE PHONE LEVEL, THEN CALIBRATE</span></div>`
      : `<div class="wk-tag" style="background:var(--c);color:var(--ink)">CONTROLS</div><div class="desc" style="font-size:1.45rem;line-height:1.25">
      <span class="wk-key">W/S</span> GAS / BRAKE · <span class="wk-key">A/D</span> STEER<br><span class="wk-key">CTRL</span> NITRO · <span class="wk-key">SPACE</span> HANDBRAKE<br>
      <span class="wk-key">R</span> RESPAWN · <span class="wk-key">C</span> CAMERA · <span class="wk-key">B</span> LOOK BACK<br><span class="wk-key">E</span> LAUNCH DRIVER · <span class="wk-key">TAB</span> SCORES<br>
      <span class="wk-key">F11</span> FULLSCREEN · GAMEPADS WELCOME<br><span style="opacity:.8">FULL LIST: MAIN MENU → HOW TO PLAY</span></div>`;
    this.foot(['<span class="wk-key">◀ ▶</span> ADJUST', '<span class="wk-key">ESC</span> BACK']);
  }
  /** Touch settings (FIX-TOUCH): STEERING touch/tilt (+ sensitivity, calibrate), on-screen controls size + opacity. */
  touchItems() {
    const ui = this.ui;
    const touchUi = () => touchEnv.active || touchEnv.device;
    const tiltOn = () => touchUi() && settings.touchSteer === 'tilt';
    return [
      { label: 'STEERING', type: 'select', hidden: () => !touchUi(), options: [{ value: 'touch', label: 'TOUCH SLIDER' }, { value: 'tilt', label: 'TILT PHONE' }],
        get: () => (settings.touchSteer === 'tilt' ? 'tilt' : 'touch'),
        set: (v) => {
          if (v !== 'tilt') { settings.touchSteer = 'touch'; return; }
          settings.touchSteer = 'tilt';
          // iOS asks for motion access: must happen inside this tap
          tilt.request().then((ok) => {
            if (!ok) { settings.touchSteer = 'touch'; ui.toast('Tilt needs motion access — allow it for this site in Settings, then try again', { type: 'warn', ms: 4000 }); }
            else ui.toast('TILT ON — hold the phone like a wheel, then CALIBRATE', { type: 'good', ms: 3000 });
            this.menu?.refresh();
          });
        } },
      { label: 'TILT SENSITIVITY', type: 'select', hidden: () => !tiltOn(), options: [{ value: 'low', label: 'LOW' }, { value: 'normal', label: 'NORMAL' }, { value: 'high', label: 'HIGH' }],
        get: () => settings.tiltSens || 'normal', set: (v) => { settings.tiltSens = v; } },
      { label: 'CALIBRATE TILT', hidden: () => !tiltOn(), sub: () => (tilt.rel === null ? 'NO SENSOR YET' : `${Math.round(tilt.rel - (Number(settings.tiltCalib) || 0))}°`),
        action: () => {
          if (tilt.needsGesture()) { tilt.request(); return; }
          tilt.start();
          ui.toast(tilt.calibrate() ? 'Straight ahead = how you hold it now' : 'No tilt sensor data yet — move the phone a bit and try again', { type: tilt.rel === null ? 'warn' : 'good' });
        } },
      { label: 'CONTROLS SIZE', type: 'select', hidden: () => !touchUi(), options: [{ value: 's', label: 'SMALL' }, { value: 'm', label: 'MEDIUM' }, { value: 'l', label: 'LARGE' }],
        get: () => settings.touchSize || 'm', set: (v) => { settings.touchSize = v; } },
      { label: 'CONTROLS OPACITY', type: 'slider', step: 0.05, hidden: () => !touchUi(), get: () => settings.touchAlpha ?? 0.8, set: (v) => { settings.touchAlpha = Math.max(0.25, v); } },
    ];
  }
  update(dt) {
    super.update(dt);
    // live tilt angle on the CALIBRATE row
    if (settings.touchSteer === 'tilt' && touchEnv.active) { this._tAcc = (this._tAcc || 0) + dt; if (this._tAcc > 0.25) { this._tAcc = 0; this.menu.refresh(); } }
  }
  back() { this.ui.show(this.from === 'pause' ? 'pause' : this.from); }
}

export const SCREENS = {
  main: MainScreen, cup: CupScreen, help: HelpScreen, quickrace: QuickRaceScreen, stunts: QuickRaceScreen, garage: GarageScreen, multiplayer: MultiplayerScreen, lobby: LobbyScreen,
  loading: LoadingScreen, results: ResultsScreen, podium: PodiumScreen, pause: PauseScreen, options: OptionsScreen,
};
