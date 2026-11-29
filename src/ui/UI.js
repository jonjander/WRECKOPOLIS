// All DOM UI (owned by UI agent): menus, lobby, HUD, results, pause, toasts, THPS-style trick text.
//
// Contract:
//   const ui = new UI(game)                 renders into #ui-root (DOM overlay over the canvas)
//   ui.show(screen, data)                   'main' | 'quickrace' | 'stunts' | 'garage' | 'multiplayer' | 'lobby' | 'loading' | 'hud' |
//                                           'results' | 'podium' | 'pause' | 'options' | 'none'
//   ui.screen                               current screen name
//   ui.update(dt)                           per frame (HUD polls game.mode.getHudState(); menus poll input for navigation)
//   ui.toast(text, {type:'info'|'warn'|'error'|'good', ms})
//   ui.wantsGameInput                       false while a menu with navigation is open (Game then ignores drive input)
// UI calls Game actions: game.quickRace(opts), game.hostGame(), game.joinGame(code), game.startTournament(),
//   game.leaveSession(), game.returnToMenu(), game.setPaused(bool), game.quit(), game.applySettings()
// UI listens to bus: 'session:changed', 'session:leader-changed', 'score:trick', 'score:combo-end', 'ui:message', 'race:finish',
//   'car:wrecked', 'audio:track', 'camera:mode'
// Files: styles.js (CSS), menu.js (Menu component + DOM helpers), screens.js (menu screens), hud.js (HUD),
//   garagePreview.js (3D turntable), fakeData.js (screenshot data), devscene.js (--dev=ui rich HUD test), data.js (copy/format)
//   nametags.js (floating name tags over other humans / stunt ghosts), playerColors.js (distinct default paints; FIX-GHOSTS.md)
//   touch.js / touchControls.js / touchStyles.js / touchtest.js (phones + touch screens: drive overlay, BACK button,
//   compact layout, safe areas, tilt; FIX-TOUCH.md)
import { bus, Subscriptions } from '../core/events.js';
import { injectStyles } from './styles.js';
import { injectTouchStyles } from './touchStyles.js';
import { touchEnv, initTouchEnv, updateTouchEnv, touchKeyText } from './touch.js';
import { TouchControls } from './touchControls.js';
import { h } from './menu.js';
import { Hud } from './hud.js';
import { SCREENS } from './screens.js';
import { TAGLINES, pick, ordinal, escapeHtml } from './data.js';
import { args } from '../core/env.js';
import { settings } from '../core/settings.js';
import { runUiTest, runMpUiTest } from './uitest.js';
import { NameTags } from './nametags.js';
import { initPlayerColors } from './playerColors.js';

const GAME_SCREENS = new Set(['hud', 'none']);
const FOCUS_MEMORY = new Set(['main', 'options', 'multiplayer']); // menus that restore the last focused item
const BACK_SCREENS = new Set(['quickrace', 'stunts', 'cup', 'help', 'garage', 'multiplayer', 'lobby', 'options', 'pause', 'results', 'podium']); // touch BACK button

export class UI {
  constructor(game) {
    this.game = game;
    injectStyles();
    injectTouchStyles();
    this.root = document.getElementById('ui-root');
    // "pseudo-generated" look: every boot picks a panel palette + accent (the yellow/red highlight language stays fixed)
    const PALETTES = [
      { pa: '40,26,110', pb: '28,20,84', c: '#19d3ff' }, { pa: '14,58,128', pb: '10,34,88', c: '#9cf21a' },
      { pa: '104,20,96', pb: '66,14,70', c: '#19d3ff' }, { pa: '26,40,150', pb: '18,24,100', c: '#ff8a1a' },
      { pa: '12,84,104', pb: '10,52,74', c: '#ff2fa0' },
    ];
    const pal = PALETTES[Math.floor(Math.random() * PALETTES.length)];
    this.root.style.setProperty('--pa', pal.pa); this.root.style.setProperty('--pb', pal.pb); this.root.style.setProperty('--c', pal.c);
    this.screen = 'none';
    this.wantsGameInput = true;
    this.tagline = pick(TAGLINES);
    this.cur = null;
    this.lastQuick = null;
    this.frame = 0;
    this._shownFrame = -1;
    this._focusMem = {};

    // bright fallback backdrop for menus when no 3D scene is running (e.g. attract disabled/failed) — never a black screen
    this.bgFill = h('div', 'wk-bgfill wk-hide', '<div class="sun"></div><div class="grid"></div>');
    this.hud = new Hud(this);
    this.screensLayer = h('div', 'wk-layer');
    this.toastLayer = h('div', 'wk-toasts');
    this.musicLayer = h('div', 'wk-layer');
    this.fpsEl = h('div', 'wk-fps wk-hide');
    this.nameTags = new NameTags(this); // floating name tags over the other humans' cars / stunt ghosts (under the HUD)
    // FIX-TOUCH: HUD / menus / toasts sit in a safe-area box (notch, rounded corners, home bar; inset 0 on desktop);
    // the on-screen drive controls go between the HUD and the menu screens, the touch BACK button above the screens
    this.safe = h('div', 'wk-safe');
    this.touch = new TouchControls(this);
    this.backBtn = h('div', 'wk-tback', '<span>◀ BACK</span>');
    this.backBtn.addEventListener('click', () => {
      try { if (document.activeElement && document.activeElement.tagName === 'INPUT') document.activeElement.blur(); } catch {}
      this.game.input.touchTap('back');
    });
    this.backBtn.addEventListener('touchstart', () => { this.backBtn.classList.add('press'); }, { passive: true });
    this.backBtn.addEventListener('touchend', () => { this.backBtn.classList.remove('press'); }, { passive: true });
    this.safe.append(this.hud.el, this.touch.el, this.screensLayer, this.musicLayer, this.toastLayer, this.backBtn, this.fpsEl);
    this.root.append(this.bgFill, this.nameTags.el, this.safe);
    this.toasts = [];
    try { initTouchEnv(this); } catch (e) { console.error('[touch] init failed', e); }

    this._onResize = () => this._resize();
    window.addEventListener('resize', this._onResize);
    this._resize();
    try { document.fonts?.load?.('20px Bungee'); document.fonts?.load?.('20px Teko'); document.fonts?.load?.('20px "Russo One"'); } catch {}

    // give the camera rig access to the game (slow-mo, physics raycasts, session)
    try { game.cameraRig?.attachGame?.(game); } catch (e) { console.error(e); }
    // humans who never picked a paint get a distinct bright colour (deterministic from playerId, de-duplicated per session)
    try { initPlayerColors(game); } catch (e) { console.error('[ui] player colors', e); }

    const subs = this.subs = new Subscriptions();
    subs.on('ui:message', (m = {}) => this._uiMessage(m));
    subs.on('score:trick', (e = {}) => { if (this._isLocal(e.car)) this.hud.trick(e); });
    subs.on('score:combo-end', (e = {}) => { if (this._isLocal(e.car)) this.hud.comboEnd(e); });
    subs.on('race:finish', (e = {}) => {
      if (!this._isLocal(e.car) || this.screen !== 'hud') return;
      const pos = e.position || this.game.mode?.getHudState?.()?.position;
      this.hud.message('FINISHED!', { style: 'good', sub: pos ? `${pos}${ordinal(pos)} PLACE` : '', ms: 3500 });
      this.sfx('finish');
    });
    subs.on('car:damage', (e = {}) => { if (this.screen === 'hud' && e.car && this._isLocal(e.car) && e.amount > 0.03) this.hud.hurt(Math.min(1, e.amount * 4)); });
    subs.on('audio:track', (e = {}) => this.musicToast(e.title));
    subs.on('camera:mode', (e = {}) => { if (this.screen === 'hud' && e.name) this.hud.message(e.name, { style: 'small', ms: 900 }); });
    subs.on('session:leader-changed', ({ leaderId } = {}) => {
      if (!this.game.session?.isOnline) return;
      const name = this.game.session?.state?.players?.[leaderId]?.name;
      // the session already announces "<name> is the host now" (ui:message) -> only add the crown for ourselves, once
      if (leaderId === this.game.session?.localId) this.hud?.message?.('YOU ARE THE HOST ♛', { style: 'small', ms: 1800 });
      void name;
    });
    subs.on('session:podium', (e = {}) => { if (this.screen !== 'podium') this.show('podium', { standings: e.standings, players: e.players, deadline: e.deadline }); });
    subs.on('session:changed', ({ state } = {}) => {
      if (state?.phase === 'podium' && (this.screen === 'results' || this.screen === 'hud')) this.show('podium', { standings: state.standings });
    });
    try { if (args().uiTest) runUiTest(this); else if (args().uiMp) runMpUiTest(this, String(args().uiMp)); } catch (e) { console.error(e); }
    if (args().uiSweep) import('./uisweep.js').then((m) => m.runUiSweep(this)).catch((e) => console.error('[sweep]', e));
    if (args().touchTest) import('./touchtest.js').then((m) => m.runTouchTest(this)).catch((e) => console.error('[touchtest]', e));
  }

  get rem() { return this._rem || 16; }

  _resize() {
    // the phone's on-screen keyboard shrinks the window on some browsers: keep the layout while a text field has focus
    if (touchEnv.active && this._rem && document.activeElement && document.activeElement.tagName === 'INPUT') return;
    const s = Math.min(window.innerHeight / 1080, window.innerWidth / 1920);
    let rem = Math.max(8, Math.min(30, 16 * s));
    // FIX-TOUCH compact (phone landscape): the layouts are built for >= ~54 rem of height -> 8 px at 430 px tall, scaled
    // with the screen (smaller phones go below the desktop floor of 8 px)
    if (touchEnv.compact) rem = Math.max(6.5, Math.min(10, 8 * window.innerHeight / 430));
    this._rem = rem;
    document.documentElement.style.fontSize = rem.toFixed(2) + 'px';
    this.hud?.resize();
  }

  _isLocal(car) {
    if (!car) return true;
    const lc = this.game.mode?.localCar;
    return lc ? car === lc || car.id === lc.id : false;
  }

  _uiMessage({ text, sub, style = 'small', ms, source } = {}) {
    if (!text) return;
    if (touchEnv.active) { text = touchKeyText(text); sub = touchKeyText(sub); } // "HOLD CTRL!" -> "HOLD EJECT!"
    // gameplay callouts from the event still running behind results/podium/loading/lobby are noise there
    // (e.g. "AIM! — UP / DOWN…" over the podium); session notices (joins/leaves/host) always get through
    if (source !== 'session' && !GAME_SCREENS.has(this.screen) && this.screen !== 'pause') return;
    // Convention: SHOUTED (all-caps) callouts are gameplay -> big HUD text ('WRECKED!', 'LAP 2/3');
    // sentence-case notices (joins/leaves/host changes from the session) -> toasts, so they never cover the action.
    // "mostly caps" counts as shouted too ("SKIP x3!", "120 M BULLSEYE!") so gameplay callouts never spam the toast stack
    const letters = String(text).replace(/[^A-Za-z]/g, '');
    const upper = letters.replace(/[^A-Z]/g, '').length;
    const shouted = style === 'big' || !letters.length || upper / letters.length >= 0.75;
    if (this.hud.visible && shouted) this.hud.message(text, { sub, style, ms: ms || 2000 });
    else this.toast(sub ? `${text} — ${sub}` : text, { type: style === 'warn' ? 'warn' : style === 'good' ? 'good' : 'info', ms: ms || 3000 });
  }

  sfx(name) {
    const map = { move: 'ui_move', select: 'ui_select', back: 'ui_back' };
    try { this.game.audio?.play?.(map[name] || name); } catch {}
  }

  // ------------------------------------------------------------------ screens
  show(screen, data = {}) {
    try { this._show(screen, data || {}); } catch (e) {
      console.error('[ui] show failed', screen, e && e.stack || e);
      this.toast(`UI error on ${screen}: ${e.message || e}`, { type: 'error' });
      if (screen !== 'main' && screen !== 'hud') { try { this._show('main', {}); } catch {} }
    }
  }

  _show(screen, data) {
    const g = this.game;
    const prev = this.screen;
    // leaving the pause flow -> unpause
    if (g.paused && screen !== 'pause' && !(screen === 'options' && data.from === 'pause')) { try { g.setPaused(false); } catch {} }
    if (screen === 'stunts') data = { ...data, kind: 'stunt' };
    if (this.cur) {
      const old = this.cur; this.cur = null;
      if (old.menu && FOCUS_MEMORY.has(prev)) this._focusMem[prev] = old.menu.index;
      try { old.dispose(); } catch (e) { console.error('[ui] screen dispose failed', e); }
      old.el.classList.add('out');
      setTimeout(() => old.el.remove(), 170);
    }
    this.screen = screen;
    this.wantsGameInput = GAME_SCREENS.has(screen);
    this._shownFrame = this.frame;
    try { if (document.activeElement && document.activeElement.tagName === 'INPUT') document.activeElement.blur(); } catch {}
    const Cls = SCREENS[screen];
    if (Cls) {
      this.cur = new Cls(this, data);
      const mem = this._focusMem[screen];
      if (mem !== undefined && this.cur.menu && FOCUS_MEMORY.has(screen) && this.cur.menu._enabled(mem)) { this.cur.menu.index = mem; this.cur.menu.refresh(); }
      this.screensLayer.appendChild(this.cur.el);
    }
    if (screen === 'pause') { try { g.setPaused(true); } catch {} }
    const hudOn = screen === 'hud' || screen === 'pause' || (screen === 'options' && data.from === 'pause');
    this.hud.setVisible(hudOn);
    // menus keep their right-side cards readable: toasts go top-center there, top-right (below the minimap) in game
    this.toastLayer.classList.toggle('menu', !hudOn);
    this.musicLayer.classList.toggle('menu', !hudOn);
    this.hud.el.classList.toggle('dim', screen !== 'hud');
    if (screen === 'hud' && prev !== 'pause' && prev !== 'options') this.hud.clearTransient();
    // touch: BACK button (= Esc) on every menu screen that has a way back
    const back = BACK_SCREENS.has(screen);
    this.backBtn.classList.toggle('on', back);
    document.documentElement.classList.toggle('wk-tb', back);
    if (screen !== 'hud') this.touch.releaseAll();
    // director framing: keep the attract action clear of the left-side menu on the main screen
    try { if (g.cameraRig) g.cameraRig.frameBias = screen === 'main' ? null : 0; } catch {}
  }

  startQuick(opts) {
    this.lastQuick = { ...opts };
    try { this.game.quickRace(opts); } catch (e) { console.error(e); this.toast('Could not start: ' + (e.message || e), { type: 'error' }); }
  }

  restart() {
    const g = this.game;
    g.setPaused(false);
    let opts = this.lastQuick;
    if (!opts) {
      const def = g.session?.state?.event?.def || g.mode?.def;
      if (def) {
        const ai = Object.values(g.session?.state?.players || {}).filter((p) => p.isAI).length;
        opts = { kind: def.kind, trackId: def.trackId, stuntId: def.stuntId, laps: def.laps, name: def.name, aiCount: ai };
      }
    }
    if (opts) this.startQuick(opts); else g.returnToMenu();
  }

  resume() {
    try { this.game.setPaused(false); } catch {}
    this.sfx('back');
    this.show('hud');
  }

  // ------------------------------------------------------------------ toasts
  toast(text, { type = 'info', ms = 2800 } = {}) {
    if (!text) return;
    if (touchEnv.active) text = touchKeyText(text);
    console.log('[toast]', text);
    try {
      const el = h('div', 'wk-toast ' + type, `<span>${escapeHtml(text)}</span>`);
      this.toastLayer.appendChild(el);
      const t = { el, until: performance.now() + ms };
      this.toasts.push(t);
      while (this.toasts.length > 5) { const o = this.toasts.shift(); o.el.remove(); }
    } catch (e) { console.error(e); }
  }

  musicToast(title) {
    if (!title) return;
    // the main menu has its own now-playing chip (bottom-left, over the ticker) -> no duplicate slide-in there
    if (this.screen === 'main' && this.game.audio?.music?.nowPlaying) return;
    try {
      this._music?.remove();
      const parts = String(title).split(/\s+[-–]\s+/);
      const txt = parts.length > 1 ? `${parts[0]} – ${parts.slice(1).join(' - ')}` : String(title);
      const el = h('div', 'wk-music', `<div class="n"><span>♪</span></div><div class="t"><span>${escapeHtml(txt)}</span></div>`);
      this.musicLayer.appendChild(el);
      this._music = el;
      clearTimeout(this._musicT);
      this._musicT = setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 260); }, 4800);
    } catch (e) { console.error(e); }
  }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    this.frame++;
    const g = this.game;
    try { updateTouchEnv(); } catch (e) { if (!this._teErr) { this._teErr = true; console.error('[touch] env', e); } }
    try {
      const fresh = this.frame === this._shownFrame + 1 || this.frame === this._shownFrame;
      const scr = this.screen;
      if (this.cur && !fresh) this.cur.update(dt);
      if (this.screen === 'hud' && scr === 'hud' && !fresh) {
        if (g.input.pressed('pause')) { this.sfx('select'); this.show('pause'); }
        else {
          const rig = g.cameraRig;
          if (rig?.spectator) {
            if (g.input.pressed('menuRight')) rig.spectateNext?.();
            else if (g.input.pressed('menuLeft')) rig.spectatePrev?.();
          }
        }
      }
    } catch (e) {
      if (!this._errOnce) { this._errOnce = true; console.error('[ui] update failed', e && e.stack || e); }
    }
    // HUD
    let hs = null;
    if (this.hud.visible) {
      try { hs = g.mode?.getHudState?.() || null; } catch (e) { if (!this._hsErr) { this._hsErr = true; console.error('[ui] getHudState threw', e); } }
      this.hud.update(dt, hs);
    }
    // touch drive controls (FIX-TOUCH): hidden unless the touch UI is on and an event is running
    try { this.touch.update(dt, hs); } catch (e) { if (!this._tcErr) { this._tcErr = true; console.error('[touch] controls failed', e && e.stack || e); } }
    try { this.nameTags.update(dt); } catch (e) { if (!this._tagErr) { this._tagErr = true; console.error('[ui] name tags failed', e && e.stack || e); } }
    // fallback backdrop when there is no scene behind a menu
    const needBg = !g.mode && !GAME_SCREENS.has(this.screen) && this.screen !== 'loading' && this.screen !== 'garage';
    if (this.bgFill._on !== needBg) { this.bgFill._on = needBg; this.bgFill.classList.toggle('wk-hide', !needBg); }
    // fps counter (any screen)
    const showFps = !!settings.showFps;
    if (this.fpsEl._on !== showFps) { this.fpsEl._on = showFps; this.fpsEl.classList.toggle('wk-hide', !showFps); }
    if (showFps) { this._fpsAcc = (this._fpsAcc || 0) + dt; if (this._fpsAcc > 0.5) { this._fpsAcc = 0; this.fpsEl.textContent = Math.round(g.loop?.fps || 0) + ' FPS'; } }
    // toast expiry
    if (this.toasts.length) {
      const now = performance.now();
      for (let i = this.toasts.length - 1; i >= 0; i--) {
        const t = this.toasts[i];
        if (now > t.until && !t.out) { t.out = true; t.el.classList.add('out'); t.until = now + 220; }
        else if (t.out && now > t.until) { t.el.remove(); this.toasts.splice(i, 1); }
      }
    }
  }

  dispose() {
    this.subs.dispose();
    try { this.nameTags?.dispose(); } catch {}
    window.removeEventListener('resize', this._onResize);
    try { this.cur?.dispose(); } catch {}
    this.root.innerHTML = '';
  }
}
