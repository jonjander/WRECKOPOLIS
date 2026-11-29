// UPDATE: game-side wiring of the peer-to-peer auto-updater (see docs/handoff/FIX-AUTOUPDATE.md).
//
//   const updater = new Updater(game)    created once by Game.init (after net/session/ui exist); never throws
//   updater.lobbyTag(playerId)           '' | 'OLD' | 'NEW' | 'UPD 45%' — short version tag for the lobby list
//   updater.status                       last agent status {state, build, name, progress}
//
// - Runs the UpdateAgent (src/update/agent.js) over the game mesh, with the main process (electron/updater.cjs) as the
//   disk/crypto backend over IPC. Ticks on its own 100 ms timer (independent of rendering).
// - Phase: 'event' while an event loads/runs (HUD/loading/pause screens, or an online session in loading/countdown/running)
//   -> downloads/serving are throttled hard; everything else ('menu') goes fast.
// - When a verified build is installed and the player is in a menu/lobby/results (never mid-event, not while typing):
//   toast "NY VERSION från <name> — startar om…" and relaunch; the relaunched game rejoins the room automatically
//   (--updRejoin=<code>, appended by the main process).
// - Tells the main process "game ready" a few seconds after boot (resets the crash-fallback counter of an installed build).
// - Browser/PWA build (FIX-WEB): no P2P self-update (the PWA updates through its service worker, src/platform/web.js).
//   The agent still runs with a passive backend so the web client ADVERTISES its build (electron 'web', serves nothing):
//   lobby rows show OLD/NEW both ways, an exe never tries to download from a browser, and a browser never downloads exe
//   files (electron mismatch). A peer with a newer build makes the browser ask its host for a new version; an installed
//   new version is applied with the same restart policy as the exe (menus/lobby/results only, rejoins the room).
import { nodeRequire, args, IS_WEB, WEB_BUILD, GAME_VERSION } from '../core/env.js';
import { bus } from '../core/events.js';
import { UpdateAgent } from './agent.js';
import { sw } from '../platform/web.js';

const RESTART_DELAY_MS = 2600;
const READY_AFTER_MS = 4000;
const REJOIN_FOR_MS = 60000;

export class Updater {
  constructor(game) {
    this.game = game;
    this.status = { state: 'idle' };
    this.agent = null;
    try { this._init(); } catch (e) { console.error('[upd] init failed', e && e.stack || e); }
  }

  _init() {
    if (IS_WEB) { this._initWeb(); return; }
    const ipc = nodeRequire ? nodeRequire('electron').ipcRenderer : null;
    if (!ipc) return;
    this.ipc = ipc;
    // "game ready" (crash safety for installed builds): the game booted into its menus and kept running a moment
    setTimeout(() => { try { ipc.send('upd:ready'); } catch {} }, READY_AFTER_MS);
    const backend = {
      info: () => ipc.sendSync('upd:info'),
      manifest: (b) => ipc.invoke('upd:manifest', b),
      read: (b, f, o, n) => ipc.invoke('upd:read', { b, f, o, n }),
      begin: (signed) => ipc.invoke('upd:begin', { signed }),
      chunk: (b, f, o, n, data) => ipc.invoke('upd:chunk', { b, f, o, n, data }),
      fileDone: (b, f) => ipc.invoke('upd:file-done', { b, f }),
      finish: (b) => ipc.invoke('upd:finish', { b }),
    };
    const net = this.game.net;
    this.agent = new UpdateAgent({
      net,
      backend,
      phase: () => this._phase(),
      log: (...a) => this._log(a.map((x) => (x && x.stack) || String(x)).join(' ')),
      onStatus: (s) => this._onStatus(s),
      nameOf: (id) => this.game.session?.state?.players?.[id]?.name || net.peers?.get?.(id)?.name || String(id).slice(0, 12),
      routeOf: (id) => net.peers?.get?.(id)?.via || 'rtc',
    });
    const info = this.agent.info;
    if (!info.enabled) return; // dev run without --updTest: completely inert
    this._log(`renderer up: build ${info.build}${info.override ? ' (installed update)' : ''}, electron ${info.electron}${info.have > info.build ? `, build ${info.have} installed (restart pending)` : ''}`);
    this.agent.start();
    bus.on('net:peer-joined', ({ peerId } = {}) => this.agent.onPeerJoined(peerId));
    bus.on('net:peer-reset', ({ peerId } = {}) => this.agent.onPeerJoined(peerId));
    bus.on('net:peer-left', ({ peerId } = {}) => this.agent.onPeerLeft(peerId));
    this._timer = setInterval(() => this._tick(), 100);
    // an update installed in an earlier run whose restart never happened (game closed first) boots next launch anyway;
    // one installed but not booted yet in THIS process (e.g. the copy next to us downloaded it) -> restart when possible
    if (info.have > info.build) {
      this.agent.installed = info.have;
      if (args().updRelaunched) this._log(`build ${info.have} is installed but this restart still runs ${info.build}: not restarting again`);
      else this.status = { state: 'installed', build: info.have, name: '' };
    }
    const code = args().updRejoin;
    if (code && !args().host && !args().join) setTimeout(() => this._rejoin(String(code)), 1200);
  }

  /** Browser build: advertise our build (lobby OLD/NEW tags), never download or serve; apply service-worker updates. */
  _initWeb() {
    const a = args();
    const build = WEB_BUILD || (a.updTest ? parseInt(a.fakeBuild, 10) || 0 : 0);
    const no = async () => null, refuse = async () => ({ ok: false, reason: 'browser build: updates come from the website' });
    const backend = {
      info: () => ({ enabled: build > 0, build, have: 0, electron: 'web', version: GAME_VERSION, canServe: false, bad: [] }),
      manifest: no, read: no, begin: refuse, chunk: refuse, fileDone: refuse, finish: refuse,
    };
    const net = this.game.net;
    this.agent = new UpdateAgent({
      net, backend,
      phase: () => this._phase(),
      log: (...x) => this._log(x.map((v) => (v && v.stack) || String(v)).join(' ')),
      onStatus: (s) => {
        // a peer runs a newer build (it can't be downloaded from an exe): ask our website whether it has it too
        if (s.state === 'needs-full') { this._log(`${s.name} runs newer build ${s.build}: checking the website for a new version`); sw.check(true); return; }
        this.status = s;
      },
      nameOf: (id) => this.game.session?.state?.players?.[id]?.name || net.peers?.get?.(id)?.name || String(id).slice(0, 12),
      routeOf: (id) => net.peers?.get?.(id)?.via || 'rtc',
    });
    if (this.agent.info.enabled) {
      this._log(`browser build ${build} (advertised to peers; updates via the service worker)`);
      this.agent.start();
      bus.on('net:peer-joined', ({ peerId } = {}) => this.agent.onPeerJoined(peerId));
      bus.on('net:peer-reset', ({ peerId } = {}) => this.agent.onPeerJoined(peerId));
      bus.on('net:peer-left', ({ peerId } = {}) => this.agent.onPeerLeft(peerId));
    }
    sw.onReady(() => { if (this.status.state !== 'installed') this.status = { state: 'installed', build: 0, name: '' }; });
    this._timer = setInterval(() => this._tick(), 100);
    const code = a.updRejoin;
    if (code) {
      try { const u = new URL(location.href); u.searchParams.delete('updRejoin'); history.replaceState(null, '', u.href); } catch {}
      if (!a.host && !a.join) setTimeout(() => this._rejoin(String(code)), 1200);
    }
  }

  _log(text) {
    console.log('[upd] ' + text);
    try { this.ipc?.send('upd:log', text); } catch {}
  }

  _phase() {
    const g = this.game;
    const scr = g.ui?.screen;
    if (scr === 'hud' || scr === 'loading' || scr === 'pause') return 'event';
    const ph = g.session?.state?.phase;
    if (g.session?.isOnline && (ph === 'loading' || ph === 'countdown' || ph === 'running')) return 'event';
    return 'menu';
  }

  _canRestart() {
    if (this._phase() === 'event') return false;
    const g = this.game;
    const scr = g.ui?.screen;
    if (scr === 'garage') return false; // typing a name / picking paint
    try { if (document.activeElement && document.activeElement.tagName === 'INPUT') return false; } catch {}
    if (g.session?.isOnline && (scr === 'results' || scr === 'podium')) {
      const st = g.session.state;
      const left = st?.deadline ? (st.deadline - g.net.time()) / 1000 : 99;
      if (left < 8) return false; // the next event is about to load: restart in the lobby / next results instead
    }
    return true;
  }

  _onStatus(s) {
    this.status = s;
    const ui = this.game.ui;
    if (s.state === 'needs-full') ui?.toast?.(`${s.name} har en nyare version — Ny version kräver ny nedladdning av spelet`, { type: 'warn', ms: 6000 });
    if (s.state === 'failed' || s.state === 'installed') this._hideProgress();
  }

  _tick() {
    try { this.agent.tick(); } catch (e) { console.error('[upd] tick', e); }
    const s = this.status;
    if (s.state === 'downloading' || s.state === 'verifying' || s.state === 'finishing') {
      if (this._phase() === 'menu') this._showProgress(Math.floor((s.progress || 0) * 100)); else this._hideProgress();
    }
    if (s.state === 'installed' && !this._restarting && this._canRestart()) this._restart();
  }

  _restart() {
    this._restarting = true;
    if (IS_WEB) { this._restartWeb(); return; }
    let ok = false;
    try { ok = this.ipc.sendSync('upd:can-relaunch') === true; } catch {}
    if (!ok) { this._log(`build ${this.status.build} is not bootable here (main process says no): not restarting`); return; }
    const s = this.status;
    const from = s.name || this.agent.installedFrom?.name || '';
    this.game.ui?.toast?.(from ? `NY VERSION från ${from} — startar om…` : 'NY VERSION — startar om…', { type: 'good', ms: RESTART_DELAY_MS + 2000 });
    this._log(`restarting into build ${s.build}`);
    setTimeout(() => {
      if (!this._canRestart()) { this._restarting = false; return; } // an event started meanwhile: try again later
      // only leave the room if the main process really will boot a newer build (else we'd drop out for nothing)
      let ok = false;
      try { ok = this.ipc.sendSync('upd:can-relaunch') === true; } catch {}
      if (!ok) { this._log('restart cancelled: the main process has no verified newer build to boot'); return; } // _restarting stays set: no retry loop
      const net = this.game.net;
      const rejoin = this.game.session?.isOnline && net?.roomCode && net.roomCode !== '*' ? net.roomCode : null;
      try { this.agent.dispose(); } catch {}
      try { net?.leaveRoom?.(); } catch {} // say bye: peers drop us instantly; our playerId reclaims the slot on rejoin
      try { this.ipc.send('upd:relaunch', { rejoin }); } catch (e) { console.error('[upd] relaunch', e); }
    }, RESTART_DELAY_MS);
  }

  /** Browser build: a new version (service worker) is installed -> reload into it at a safe moment, rejoining the room. */
  _restartWeb() {
    this.game.ui?.toast?.('NY VERSION — startar om…', { type: 'good', ms: RESTART_DELAY_MS + 2000 });
    this._log('new website version installed: reloading');
    setTimeout(() => {
      if (!this._canRestart()) { this._restarting = false; return; } // an event started meanwhile: try again later
      const net = this.game.net;
      const rejoin = this.game.session?.isOnline && net?.roomCode && net.roomCode !== '*' ? net.roomCode : null;
      try { this.agent?.dispose(); } catch {}
      try { net?.leaveRoom?.(); } catch {}
      if (!sw.apply(rejoin)) this._restarting = false;
    }, RESTART_DELAY_MS);
  }

  async _rejoin(code) {
    const g = this.game;
    const until = Date.now() + REJOIN_FOR_MS;
    g.ui?.toast?.(`Uppdaterad! Återansluter till ${code}…`, { type: 'good', ms: 4000 });
    this._log(`rejoining room ${code} after the update restart`);
    while (Date.now() < until) {
      if (g.session?.isOnline) return; // the player joined/hosted something else meanwhile
      let r = null;
      try { r = await g.joinGame(code); } catch (e) { r = { ok: false, error: String(e) }; }
      if (r && r.ok) {
        this._log(`rejoined room ${code}`);
        if (g.ui?.screen !== 'lobby' && g.session?.state?.phase === 'lobby') g.ui.show('lobby');
        else if (g.ui?.screen === 'main' || g.ui?.screen === 'multiplayer') g.ui.show('lobby');
        return;
      }
      await new Promise((res) => setTimeout(res, 2500));
    }
    this._log(`could not rejoin room ${code}`);
    g.ui?.toast?.(`Kunde inte återansluta till ${code}`, { type: 'warn', ms: 4000 });
  }

  _showProgress(pct) {
    try {
      if (!this._prog) {
        const el = document.createElement('div');
        el.className = 'wk-toast good';
        el.innerHTML = '<span></span><div style="height:.25rem;margin-top:.25rem;background:rgba(255,255,255,.25)"><div style="height:100%;width:0;background:#9cf21a"></div></div>';
        this.game.ui.toastLayer.appendChild(el);
        this._prog = el;
      }
      if (this._progPct !== pct) {
        this._progPct = pct;
        this._prog.firstChild.textContent = `Uppdaterar ${pct}%`;
        this._prog.lastChild.firstChild.style.width = pct + '%';
      }
    } catch {}
  }

  _hideProgress() { try { this._prog?.remove(); } catch {} this._prog = null; this._progPct = -1; }

  /** Short lobby tag for a player: '' (same build / unknown), 'OLD', 'NEW', or our own download progress. */
  lobbyTag(playerId) {
    try {
      const a = this.agent;
      if (!a || !a.info.enabled) return '';
      if (playerId === this.game.net?.localId) {
        const s = this.status;
        if (s.state === 'downloading') return `UPD ${Math.floor((s.progress || 0) * 100)}%`;
        if (s.state === 'installed') return 'RESTART';
        return '';
      }
      const p = a.peerBuild(playerId);
      if (!p || !p.b || !a.info.build) return '';
      return p.b > a.info.build ? 'NEW' : p.b < a.info.build ? 'OLD' : '';
    } catch { return ''; }
  }

  dispose() { clearInterval(this._timer); try { this.agent?.dispose(); } catch {} this._hideProgress(); }
}
