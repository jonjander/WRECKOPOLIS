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
//   --dev=<module>                        run src/<module>/devscene.js (vehicle|cars|world|audio|fx|ai|ui|net|modes)
//   --host                                host a multiplayer room on start (room code is logged: "[net] ROOM <code>")
//   --join=<code|ip[:port]|lan>           join a room on start ('lan' = first LAN room found, retried until found)
//   --autostart=<sec>                     (host) start after N seconds:  --autoevent=race:downtown | derby:scrapbowl | stunt:longjump | tournament
//   --lobbyEvent=kind:id[:laps]           (host) lobby PLAY = ONE EVENT (e.g. derby:scrapbowl); --autoevent=tournament starts it
//   --quick=cup [--events=5 --ai=7 --laps=2]   single-player WRECK CUP (offline tournament) straight away  [--cupKinds=stunt,derby --cupSeed=<str>]
//   --eventSecs=N                         flow testing: the leader ends every event N s after GO (missing results = DNF)
//   --autoflow                            flow testing: confirm results/podium screens after ~4 s (drives the real UI path)
//   --uiTest                              scripted menu smoke test (src/ui/uitest.js)
//   --shotScreen=podium:scratch/p.png     screenshot 1.5 s after a UI screen opens (first time only; comma-separate several)
//   --spikeProf [--crashTest]             frame-spike profiler + scripted crash/explosion scenario (src/game/spikeprof.js)
//   --noPrewarm / --noPhysWarm            skip the event-load GPU prewarm / physics settle (A/B tests, see FIX-HITCH.md)
//   stunts (FIX-STUNTFLOW.md): --runway=straight|scurve|obstacles  --autoCrash[=never]  --stuntScore=N --cpuScore=N
//                              --cpuTbScore=N (force ties / tie-breaks)  --stuntShots=<prefix>  --keyDebug  --stuntKeyTest
import { args, ipcSendSync, quitApp, nodeRequire } from '../core/env.js';
import { bus } from '../core/events.js';
import { AIDriver } from '../ai/AIDriver.js';
import { DEV_SCENES } from './devscenes.js';
import { Replicator } from '../net/Replicator.js';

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
      if (this.a.autodrive && mode.localCar && mode.ais && mode.track) {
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
    if (a.quick === 'cup') {
      setTimeout(() => g.startCup({ events: a.events ? parseInt(a.events, 10) : 5, aiCount: a.ai !== undefined ? parseInt(a.ai, 10) : 7, laps: a.laps ? parseInt(a.laps, 10) : 2, allowedKinds: a.cupKinds ? String(a.cupKinds).split(',') : undefined, seed: a.cupSeed }), 50);
      return true;
    }
    if (a.quick) {
      const kind = a.quick === true ? 'race' : a.quick;
      if (a.car) g.session.net && (this._car = a.car);
      import('../core/settings.js').then(({ settings }) => { if (a.car) settings.carId = a.car; if (a.color) settings.carColor = '#' + a.color; });
      setTimeout(() => {
        g.quickRace({ kind, trackId: a.track, laps: a.laps ? parseInt(a.laps, 10) : undefined, aiCount: a.ai !== undefined ? parseInt(a.ai, 10) : (kind === 'stunt' ? 0 : 7), stuntId: a.stunt, name: `${kind} ${a.track || a.stunt || ''}` });
      }, 50);
      return true;
    }
    if (a.dev) {
      setTimeout(() => this.runDevScene(String(a.dev)), 50);
      return true;
    }
    if (a.host || a.join) {
      setTimeout(() => this.runNetAutotest(), 200);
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

  async runDevScene(name) {
    const g = this.game;
    const mod = DEV_SCENES[name];
    if (!mod) { console.error('[debug] unknown dev scene', name); return; }
    g.unloadEvent();
    g.session.startOffline({ aiCount: 0 });
    const ctx = g._makeScene();
    ctx.def = { kind: 'dev', seed: 1 };
    ctx.replicator = new Replicator(g.net, g.session);
    try {
      const scene = await mod.run(ctx, this.a);
      g.ctx = ctx; g.mode = scene; g.attract = true; // attract=true: no session result reporting
      g.ui.show('none');
      g.audio.setListener(g.camera);
      bus.emit('game:event-loaded', { mode: scene, def: ctx.def });
    } catch (e) { console.error('[debug] dev scene failed', e && e.stack || e); }
  }

  async runNetAutotest() {
    const g = this.game, a = this.a;
    try {
      if (a.host) {
        const r = await g.hostGame();
        console.log('[net] ROOM ' + (r && r.roomCode));
        g.ui.show('lobby');
        // --lobbyEvent=kind:id[:laps]  lobby set to ONE EVENT (then --autostart --autoevent=tournament starts it like the START button)
        if (a.lobbyEvent) {
          const [kind, id, laps] = String(a.lobbyEvent).split(':');
          g.session.setOptions({ format: 'single', single: { kind, trackId: kind === 'stunt' ? undefined : id, stuntId: kind === 'stunt' ? id : undefined, laps: laps ? parseInt(laps, 10) : 3 } });
        }
        if (a.autoloop) bus.on('session:lobby', () => { if (g.session.isLeader) setTimeout(() => { if (g.session.isLeader && g.session.state?.phase === 'lobby') g.startTournament(); }, parseFloat(a.autostart || 5) * 1000); });
        if (a.autostart) {
          setTimeout(() => {
            const ev = String(a.autoevent || 'race:downtown');
            if (ev === 'tournament') { g.startTournament(); return; }
            const [kind, id] = ev.split(':');
            g.session.startEvent({ kind, trackId: kind === 'stunt' ? undefined : id, stuntId: kind === 'stunt' ? id : undefined, laps: a.laps ? parseInt(a.laps, 10) : 2, name: ev });
          }, parseFloat(a.autostart) * 1000);
        }
      } else if (a.join) {
        const tryJoin = async () => {
          const r = await g.joinGame(a.join === true ? 'lan' : String(a.join));
          console.log('[net] join result ' + JSON.stringify(r));
          if (r && r.ok) g.ui.show('lobby'); else setTimeout(tryJoin, 2000);
        };
        tryJoin();
      }
    } catch (e) { console.error('[debug] net autotest failed', e && e.stack || e); }
    this._scheduleShots();
  }

  toggleOverlay() {
    if (this.overlay) { this.overlay.remove(); this.overlay = null; return; }
    this.overlay = document.createElement('div');
    this.overlay.style.cssText = 'position:fixed;left:8px;top:8px;font:12px Consolas,monospace;color:#0f0;background:rgba(0,0,0,.6);padding:6px;z-index:9999;white-space:pre;pointer-events:none';
    document.body.appendChild(this.overlay);
  }

  _flowTest(dt) {
    const g = this.game, a = this.a;
    if (a.eventSecs && g.mode && !g.attract && g.mode.started && g.session.isLeader && g.session.state?.phase === 'running') {
      if (g.mode.elapsed > parseFloat(a.eventSecs) && this._endedKey !== g.session.state.event?.loadAt) {
        this._endedKey = g.session.state.event?.loadAt;
        console.log('[debug] eventSecs reached -> reportFinished');
        try { if (!g.reportedLocalResult) { g.reportedLocalResult = true; g.session.reportResult(g.mode.getLocalResult()); } } catch (e) { console.error(e); }
        g.session.reportFinished();
      }
    }
    if (a.shotScreen) {
      const scr = g.ui.screen;
      if (scr !== this._shotScr) { this._shotScr = scr; this._shotScrT = 0; }
      this._shotScrT += dt;
      this._shotDone = this._shotDone || new Set();
      for (const spec of String(a.shotScreen).split(',')) {
        const [name, file] = spec.split(':');
        if (name === scr && file && !this._shotDone.has(name) && this._shotScrT > 1.5) { this._shotDone.add(name); this.pendingShots.push({ at: this.t, path: file }); }
      }
    }
    if (a.autoflow) {
      const scr = g.ui.screen;
      if (scr !== this._flowScr) { this._flowScr = scr; this._flowT = 0; console.log('[flow] screen ' + scr + (g.session.state ? ' phase=' + g.session.state.phase + ' ev=' + g.session.state.eventIndex + '/' + (g.session.state.playlist?.length || 0) : '')); }
      this._flowT += dt;
      if ((scr === 'results' || scr === 'podium') && this._flowT > 4 && this._flowT - dt <= 4) { console.log('[flow] confirm ' + scr); try { g.ui.cur?.confirm?.(); } catch (e) { console.error(e); } }
    }
  }

  update(dt) {
    this.t += dt;
    try { this._flowTest(dt); } catch (e) { console.error('[debug] flow test', e); }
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
