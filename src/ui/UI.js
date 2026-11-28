// STUB (owned by UI agent): all DOM UI — menus, lobby, HUD, results, pause, toasts, THPS-style trick text.
//
// Contract:
//   const ui = new UI(game)                 renders into #ui-root (DOM overlay over the canvas)
//   ui.show(screen, data)                   'main' | 'garage' | 'multiplayer' | 'lobby' | 'loading' | 'hud' | 'results' | 'pause' | 'options' | 'none'
//   ui.screen                               current screen name
//   ui.update(dt)                           per frame (HUD polls game.mode.getHudState(); menus poll input for navigation)
//   ui.toast(text, {type:'info'|'warn'|'error'|'good', ms})
//   ui.wantsGameInput                       false while a menu with navigation is open (Game then ignores drive input)
// UI calls Game actions: game.quickRace(opts), game.startStunt(stuntId), game.hostGame(), game.joinGame(code),
//   game.startTournament(), game.leaveSession(), game.setPaused(bool), game.quit(), game.applySettings()
// UI listens to bus: 'session:changed', 'session:results', 'score:trick', 'ui:message', 'race:lap', 'race:finish', 'car:wrecked', 'audio:track' ...
import { bus } from '../core/events.js';

export class UI {
  constructor(game) {
    this.game = game;
    this.root = document.getElementById('ui-root');
    this.screen = 'none';
    this.wantsGameInput = true;
    this.el = document.createElement('div');
    this.el.style.cssText = 'position:absolute;inset:0;';
    this.root.appendChild(this.el);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:absolute;right:30px;bottom:24px;font-size:42px;font-style:italic;text-shadow:3px 3px 0 #000;';
    this.root.appendChild(this.hud);
    this.center = document.createElement('div');
    this.center.style.cssText = 'position:absolute;left:0;right:0;top:35%;text-align:center;font-size:90px;font-style:italic;color:#ffcc00;text-shadow:5px 5px 0 #c0102a;';
    this.root.appendChild(this.center);
  }

  show(screen, data = {}) {
    this.screen = screen;
    this.el.innerHTML = '';
    this.wantsGameInput = screen === 'hud' || screen === 'none';
    if (screen === 'main') {
      this.el.innerHTML = `<div class="interactive" style="position:absolute;left:80px;top:30%;">
        <div style="font-size:84px;font-style:italic;color:#ffcc00;text-shadow:6px 6px 0 #c0102a">WRECKOPOLIS</div>
        <div id="m-quick" style="font-size:36px;margin-top:30px;cursor:pointer">&gt; QUICK RACE (Enter)</div></div>`;
      this.el.querySelector('#m-quick').onclick = () => this.game.quickRace();
    } else if (screen === 'loading') {
      this.el.innerHTML = `<div style="position:absolute;inset:0;background:#000;display:flex;align-items:center;justify-content:center;font-size:48px;font-style:italic;color:#ffcc00">LOADING ${data.name || ''}...</div>`;
    } else if (screen === 'results') {
      const rows = (data.results || []).sort((a, b) => a.rank - b.rank).map((r) => `<div>${r.rank}. ${this.game.session.state?.players[r.playerId]?.name || r.playerId} ${r.time ? r.time.toFixed(2) + 's' : ''}</div>`).join('');
      this.el.innerHTML = `<div style="position:absolute;left:30%;top:20%;font-size:32px;background:rgba(0,0,0,.6);padding:30px"><div style="color:#ffcc00;font-size:48px">RESULTS</div>${rows}<div style="margin-top:20px">Enter = continue</div></div>`;
    }
  }

  toast(text, opts = {}) { console.log('[toast]', text); }

  update(dt) {
    const g = this.game;
    if (this.screen === 'main' && g.input.pressed('confirm')) g.quickRace();
    if (this.screen === 'results' && g.input.pressed('confirm')) g.returnToMenu();
    const hs = g.mode && this.screen === 'hud' ? g.mode.getHudState() : null;
    if (hs) {
      this.hud.style.display = '';
      this.hud.innerHTML = `${Math.round(hs.speedKmh)} km/h<br>${hs.position ? `POS ${hs.position}/${hs.total} LAP ${hs.lap}/${hs.laps}` : ''}<br>NITRO ${Math.round(hs.nitro * 100)}% HP ${Math.round(hs.health * 100)}%`;
      const cd = hs.countdown;
      this.center.textContent = !hs.started && cd < 3.5 ? (cd > 0 ? Math.ceil(cd) : '') : (hs.started && g.mode.elapsed < 1 ? 'GO!' : '');
    } else { this.hud.style.display = 'none'; this.center.textContent = ''; }
  }
}
