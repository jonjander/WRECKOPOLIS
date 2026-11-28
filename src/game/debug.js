// Debug + automated test tooling. Agents use these CLI flags to verify work without a human:
//
//   npx electron . --quick=race --track=downtown --car=brute --ai=7 --laps=3   jump straight into an offline event
//   --quick=stunt --stunt=longjump        (stunt modes)    --quick=derby --track=scrapbowl
//   --autodrive                           the local car is driven by an AIDriver (for unattended tests)
//   --shot=out.png --shotAt=6             capture a screenshot N seconds after the event loads (or after boot if no --quick)
//   --shots=3,6,9 --shotPrefix=shots/run  multiple screenshots -> shots/run_3.png ...
//   --exitAfter=12                        quit N seconds after load (exit code 0), prints a perf summary
//   --stats                               log fps / draw calls / triangles / heap every 2s
//   --spectate                            spectator camera instead of chase cam
//   --menuShot=main                       screenshot a UI screen (main|garage|multiplayer|lobby|options) at --shotAt
//   --timeout=60                          (main process) hard kill after N seconds
import { args, ipcSendSync, quitApp, nodeRequire } from '../core/env.js';
import { bus } from '../core/events.js';
import { AIDriver } from '../ai/AIDriver.js';

export class DebugTools {
  constructor(game) {
    this.game = game;
    this.a = args();
    this.t = 0;
    this.loadedAt = null;
    this.pendingShots = [];
    this.overlay = null;
    this.statsAcc = 0;
    this.frameTimes = [];
    bus.on('game:event-loaded', ({ mode }) => {
      this.loadedAt = this.t;
      if (this.a.autodrive && mode.localCar) {
        this.autoAI = new AIDriver(mode.localCar, { track: mode.track, mode, skill: 0.9 });
        mode.ais.set(mode.localCar.id, this.autoAI);
      }
      if (this.a.spectate) game.cameraRig.setSpectator(true, { cars: mode.cars, track: mode.track, mode });
      this._scheduleShots();
    });
  }

  _scheduleShots() {
    const a = this.a;
    const base = this.loadedAt ?? this.t;
    if (a.shot) this.pendingShots.push({ at: base + parseFloat(a.shotAt || 5), path: a.shot });
    if (a.shots) {
      const prefix = a.shotPrefix || 'shot';
      for (const s of String(a.shots).split(',')) this.pendingShots.push({ at: base + parseFloat(s), path: `${prefix}_${s}.png` });
    }
    if (a.exitAfter) this.exitAt = base + parseFloat(a.exitAfter);
  }

  /** Returns true if startup args took over (skip main menu). */
  handleStartupArgs() {
    const a = this.a, g = this.game;
    if (a.stats) this.stats = true;
    if (a.quick) {
      const kind = a.quick === true ? 'race' : a.quick;
      if (a.car) g.session.net && (this._car = a.car);
      import('../core/settings.js').then(({ settings }) => { if (a.car) settings.carId = a.car; if (a.color) settings.carColor = '#' + a.color; });
      setTimeout(() => {
        g.quickRace({ kind, trackId: a.track, laps: a.laps ? parseInt(a.laps, 10) : undefined, aiCount: a.ai !== undefined ? parseInt(a.ai, 10) : (kind === 'stunt' ? 0 : 7), stuntId: a.stunt, name: `${kind} ${a.track || a.stunt || ''}` });
      }, 50);
      return true;
    }
    if (a.menuShot) {
      g.ui.show(a.menuShot === true ? 'main' : a.menuShot);
      g.startAttract();
      this._scheduleShots();
      return true;
    }
    if (a.shot || a.shots || a.exitAfter) this._scheduleShots();
    return false;
  }

  toggleOverlay() {
    if (this.overlay) { this.overlay.remove(); this.overlay = null; return; }
    this.overlay = document.createElement('div');
    this.overlay.style.cssText = 'position:fixed;left:8px;top:8px;font:12px Consolas,monospace;color:#0f0;background:rgba(0,0,0,.6);padding:6px;z-index:9999;white-space:pre;pointer-events:none';
    document.body.appendChild(this.overlay);
  }

  update(dt) {
    this.t += dt;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 600) this.frameTimes.shift();
    const g = this.game;
    if (this.overlay) {
      const info = g.renderer.info;
      const net = g.net.stats ? g.net.stats() : {};
      this.overlay.textContent = `FPS ${g.loop.fps.toFixed(0)}  draws ${info.render.calls}  tris ${(info.render.triangles / 1000).toFixed(0)}k\n` +
        `bodies ${g.ctx?.physics.world.bodies.len?.() ?? '-'}  peers ${net.peers ?? 0}  rtt ${net.avgRtt ?? 0}ms\n` +
        `mode ${g.mode?.def.kind ?? '-'}  car ${g.mode?.localCar ? g.mode.localCar.speedKmh.toFixed(0) + 'km/h' : '-'}`;
    }
    if (this.stats) {
      this.statsAcc += dt;
      if (this.statsAcc > 2) {
        this.statsAcc = 0;
        const info = g.renderer.info;
        const mem = performance.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(0) + 'MB' : '?';
        console.log(`[stats] fps=${g.loop.fps.toFixed(1)} draws=${info.render.calls} tris=${info.render.triangles} geo=${info.memory.geometries} tex=${info.memory.textures} heap=${mem} bodies=${g.ctx?.physics.world.bodies.len?.() ?? '-'}`);
      }
    }
    if (this.exitAt !== undefined && this.t >= this.exitAt) {
      this.exitAt = undefined;
      const ft = [...this.frameTimes].sort((x, y) => x - y);
      const avg = ft.reduce((s, x) => s + x, 0) / Math.max(1, ft.length);
      const p99 = ft[Math.floor(ft.length * 0.99)] || 0;
      console.log(`[perf] avgFps=${(1 / avg).toFixed(1)} p99FrameMs=${(p99 * 1000).toFixed(1)}`);
      console.log('[debug] exitAfter reached, quitting');
      setTimeout(() => quitApp(0), 100);
    }
  }

  afterRender() {
    if (!this.pendingShots.length) return;
    const due = this.pendingShots.filter((s) => this.t >= s.at);
    if (!due.length) return;
    this.pendingShots = this.pendingShots.filter((s) => this.t < s.at);
    for (const s of due) {
      try {
        const path = nodeRequire('path');
        const fs = nodeRequire('fs');
        const out = path.resolve(s.path);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        // capturePage grabs the composited window including the DOM UI overlay
        const ok = ipcSendSync('capture', out);
        console.log(`[debug] screenshot ${ok === true ? 'saved' : 'FAILED ' + ok}: ${out}`);
      } catch (e) { console.error('screenshot failed', e); }
    }
  }
}
