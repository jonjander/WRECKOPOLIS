// Touch smoke test (FIX-TOUCH, owned by UI):
//   electron . --touchSim --touchTest[=scratch/touch] [--safeArea=0,59,21,59] --timeout=200
// --touchSim (electron/main.cjs) emulates a phone (932x430 CSS px, DPR 3, touch screen) through the DevTools protocol;
// this script dispatches REAL multi-touch events (Input.dispatchTouchEvent) at on-screen elements and checks the game
// reacts: main menu -> QUICK RACE -> setup rows (◀ / ▶ halves) -> LET'S WRECK by taps; drive with steer + gas + nitro
// at once, slide GAS -> BRAKE; PAUSE / RESUME / QUIT; a stunt eject (slide GAS -> EJECT = hold, release = launch, tap in
// the air = hop); options (touch rows), results / podium tap-to-continue, host -> lobby chat (iOS-style Enter + SEND),
// BACK button. Screenshots of every step go to the --touchTest folder. Ends with "[touchtest] DONE fails=N".
import { quitApp, nodeRequire, args } from '../core/env.js';
import { settings } from '../core/settings.js';
import { touchEnv } from './touch.js';
import { tilt as tiltState } from './touchControls.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ipc = () => nodeRequire('electron').ipcRenderer;

export async function runTouchTest(ui) {
  const g = ui.game;
  const dir = typeof args().touchTest === 'string' ? args().touchTest : 'scratch/touch';
  let fails = 0, shotN = 0;
  const log = (m) => console.log('[touchtest] ' + m);
  const check = (ok, label) => { if (!ok) fails++; log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); return ok; };
  const touchEv = async (type, pts) => {
    const r = await ipc().invoke('touch-sim', type, pts.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y), id: p.id, radiusX: 9, radiusY: 9, force: 1 })));
    if (r !== true) log('WARN touch-sim ' + type + ': ' + r);
  };
  const shot = async (name) => {
    const f = `${dir}/${String(++shotN).padStart(2, '0')}_${name}.png`;
    const r = await ipc().invoke('touch-shot', f, 1 / 3 * 2);
    log(`shot ${f} ${r === true ? '' : 'FAILED ' + r}`);
  };
  const center = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, r }; };
  const tapAt = async (x, y, hold = 70) => { await touchEv('touchStart', [{ x, y, id: 1 }]); await wait(hold); await touchEv('touchEnd', []); await wait(160); };
  const tapEl = async (el, fx = 0.5) => { if (!el) { fails++; log('FAIL tap: no element'); return; } const r = el.getBoundingClientRect(); await tapAt(r.left + r.width * fx, r.top + r.height / 2); };
  // wait until a menu row's slide-in / select-pop animations are over (slow frames under GPU load fooled a position check)
  const settle = async (r) => { for (let k = 0; k < 40; k++) { const run = [r.wrap, r.row].some((e) => e.getAnimations().some((a) => a.playState === 'running' && a.effect?.getTiming?.().iterations !== Infinity)); if (!run) break; await wait(50); } await wait(60); };
  const row = (label) => ui.cur?.menu?.rows.find((r) => r.it.label === label || r.lab.textContent === label);
  // rows below the fold of a compact (scrolling) menu column get scrolled into view first (a thumb would swipe)
  const tapRow = async (label, fx = 0.3) => {
    const r = row(label); if (!check(!!r, `row "${label}" on ${ui.screen}`)) return;
    // rows slide in with a staggered animation: wait until this one has stopped moving (a thumb would too)
    await settle(r);
    const col = r.wrap.closest('.wk-col-left');
    if (col && col.scrollHeight > col.clientHeight + 2) { const a = r.wrap.getBoundingClientRect(), b = col.getBoundingClientRect(); if (a.top < b.top || a.bottom > b.bottom) { r.wrap.scrollIntoView({ block: 'center' }); await wait(150); } }
    if (args().touchDebug) { const b = r.row.getBoundingClientRect(), x = b.left + b.width * fx, y = b.top + b.height / 2, e = document.elementFromPoint(x, y); log('tapRow ' + label + ' @' + x.toFixed(0) + ',' + y.toFixed(0) + ' hits ' + (e && (e.className || e.tagName))); }
    await tapEl(r.row, fx);
  };
  const tapHalf = async (label, side) => {
    const r = row(label); if (!check(!!r, `row "${label}" on ${ui.screen}`)) return;
    await settle(r);
    const col = r.wrap.closest('.wk-col-left');
    if (col && col.scrollHeight > col.clientHeight + 2) { r.wrap.scrollIntoView({ block: 'center' }); await wait(150); }
    const v = r.row.querySelector('.wk-val').getBoundingClientRect();
    const x = side < 0 ? v.left + v.width * 0.3 : v.right - v.width * 0.3, y = v.top + v.height / 2;
    if (args().touchDebug) { const e = document.elementFromPoint(x, y); log('tapHalf ' + label + ' ' + side + ' @' + x.toFixed(0) + ',' + y.toFixed(0) + ' val ' + v.left.toFixed(0) + '..' + v.right.toFixed(0) + ' hits ' + (e && (e.className || e.tagName))); }
    await tapAt(x, y);
  };
  // CDP touch semantics (per point, like Puppeteer's touch handles): touchStart adds the listed fingers, touchMove moves
  // the listed ones, touchEnd lifts the listed ones (an empty touchEnd lifts every finger)
  const fingers = (pts) => touchEv('touchMove', pts);
  const waitFor = async (fn, ms = 8000) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { try { if (fn()) return true; } catch {} await wait(50); } return false; };
  const hs = () => g.mode?.getHudState?.() || {};
  const tc = ui.touch;

  try {
    await waitFor(() => ui.screen === 'main' && g.mode, 15000);
    await wait(2200); // intro
    log(`viewport ${innerWidth}x${innerHeight}@${devicePixelRatio} touch=${touchEnv.active} compact=${touchEnv.compact} device=${touchEnv.device} rem=${ui.rem.toFixed(2)}`);
    check(touchEnv.active && touchEnv.compact, 'phone emulation -> touch UI + compact layout');
    await shot('main');
    const only = String(args().touchOnly || ''); const want = (k) => !only || only.split(',').includes(k); // --touchOnly=race,stunt,options,results,lobby

    if (want('race')) {
    // ---------------------------------------------------------------- menus by taps
    await tapRow('QUICK RACE');
    check(await waitFor(() => ui.screen === 'quickrace', 2000), 'tap QUICK RACE -> quick race setup');
    check(document.querySelector('.wk-tback.on') !== null, 'BACK button visible');
    await wait(400);
    const qs = ui.cur.s;
    const k0 = qs.kind;
    await tapHalf('EVENT', 1); // right half of the value = ▶
    check(qs.kind !== k0, `EVENT ▶ half: ${k0} -> ${qs.kind}`);
    await tapHalf('EVENT', -1); // left half of the value = ◀
    check(qs.kind === k0, `EVENT ◀ half: back to ${qs.kind}`);
    const ai0 = qs.aiCount;
    for (let i = 0; i < 4; i++) await tapHalf('OPPONENTS', -1);
    check(qs.aiCount === ai0 - 4, `OPPONENTS ◀ x4: ${ai0} -> ${qs.aiCount}`);
    await shot('quickrace');
    await tapEl(document.querySelector('.wk-tback'));
    check(await waitFor(() => ui.screen === 'main', 1500), 'BACK button -> main');
    await wait(300);
    await tapRow('QUICK RACE');
    await waitFor(() => ui.screen === 'quickrace', 2000); await wait(400);
    await tapRow("LET'S WRECK!");
    check(await waitFor(() => ui.screen === 'hud' && g.mode && !g.attract, 15000), "tap LET'S WRECK -> race loaded");
    await waitFor(() => tc.visible, 3000);
    check(tc.visible && document.querySelector('.wk-tc.on') !== null, 'touch drive controls visible');
    await wait(500);
    await shot('race_countdown');

    // ---------------------------------------------------------------- drive: steer + gas + nitro at once
    await waitFor(() => g.mode?.started, 9000);
    const car = g.mode.localCar;
    const gas = center(tc.b.gas), brake = center(tc.b.brake), nitro = center(tc.b.nitro);
    const sz = tc.b.steer.getBoundingClientRect();
    const sx = sz.left + sz.width * 0.45, sy = sz.bottom - 60;
    await touchEv('touchStart', [{ x: gas.x, y: gas.y, id: 2 }]);
    await wait(1500);
    await touchEv('touchStart', [{ x: gas.x, y: gas.y, id: 2 }, { x: sx, y: sy, id: 1 }]);
    for (let i = 1; i <= 6; i++) { await touchEv('touchMove', [{ x: gas.x, y: gas.y, id: 2 }, { x: sx + i * 9, y: sy, id: 1 }]); await wait(30); }
    await wait(500);
    const c1 = { ...car.controls };
    check(c1.throttle === 1 && c1.steer > 0.5, `gas + steer right: throttle=${c1.throttle} steer=${c1.steer.toFixed(2)} speed=${car.speedKmh.toFixed(0)}km/h`);
    car.nitro = Math.max(car.nitro || 0, 0.8); // give it a tank so the boost is visible
    await touchEv('touchStart', [{ x: gas.x, y: gas.y, id: 2 }, { x: sx + 54, y: sy, id: 1 }, { x: nitro.x, y: nitro.y, id: 3 }]);
    await wait(400);
    check(car.controls.nitro === true && car.controls.throttle === 1 && car.controls.steer > 0.5, `3 thumbs: nitro=${car.controls.nitro} active=${car.nitroActive} throttle=${car.controls.throttle} steer=${car.controls.steer.toFixed(2)}`);
    await shot('race_drive_multitouch');
    // steer left past full lock (the centre follows), then lift the steer thumb -> wheel recentres
    for (let i = 1; i <= 8; i++) { await touchEv('touchMove', [{ x: gas.x, y: gas.y, id: 2 }, { x: sx + 54 - i * 22, y: sy, id: 1 }, { x: nitro.x, y: nitro.y, id: 3 }]); await wait(25); }
    await wait(300);
    check(car.controls.steer < -0.9, `steer full left: ${car.controls.steer.toFixed(2)}`);
    await touchEv('touchEnd', [{ x: sx + 54 - 8 * 22, y: sy, id: 1 }]); // lift the steering thumb only
    await wait(500);
    check(Math.abs(car.controls.steer) < 0.15 && car.controls.nitro === true, `steer thumb lifted -> centre (${car.controls.steer.toFixed(2)}), nitro still held`);
    await touchEv('touchEnd', [{ x: nitro.x, y: nitro.y, id: 3 }]); // lift NITRO, keep GAS
    // right thumb slides GAS -> BRAKE without lifting
    await wait(200);
    for (let i = 0; i <= 6; i++) { await touchEv('touchMove', [{ x: gas.x + (brake.x - gas.x) * i / 6, y: gas.y + (brake.y - gas.y) * i / 6, id: 2 }]); await wait(25); }
    await wait(250);
    check(car.controls.brake === 1 && car.controls.throttle === 0, `slide GAS -> BRAKE: brake=${car.controls.brake} throttle=${car.controls.throttle}`);
    await touchEv('touchEnd', []);
    await wait(300);
    check(car.controls.brake === 0 && car.controls.throttle === 0 && !input().touch.held.size, 'all thumbs up -> no input left');
    // camera + look back + scoreboard
    const cm0 = g.cameraRig.mode ?? g.cameraRig.modeIndex;
    await tapEl(tc.b.cam); await wait(200);
    check((g.cameraRig.mode ?? g.cameraRig.modeIndex) !== cm0 || settings.cameraMode !== undefined, `CAM tap (camera mode ${cm0} -> ${g.cameraRig.mode ?? g.cameraRig.modeIndex})`);
    await tapEl(tc.b.cam); await tapEl(tc.b.cam); await tapEl(tc.b.cam); // back to where it was (4 modes)
    await tapEl(tc.b.board); await wait(300);
    check(ui.hud.forceBoard === true, 'TABLE tap shows the scoreboard');
    await shot('race_table');
    await tapEl(tc.b.board);

    // ---------------------------------------------------------------- tilt steering (DeviceOrientation override)
    {
      const cdp = (cmd, p) => ipc().invoke('touch-cdp', cmd, p);
      // landscape (screen angle 90), screen tilted back 30 deg: beta 0 / gamma -60 = level; turned 10 deg clockwise
      // (right) = beta 8.6 / gamma -59.6 (derivation in docs/handoff/FIX-TOUCH.md)
      const prevSteer = settings.touchSteer, prevCal = settings.tiltCalib;
      settings.touchSteer = 'tilt'; settings.tiltCalib = 0;
      await tapAt(sx, sy); // first tap in tilt mode asks for motion access (iOS-style permission, needs a gesture)
      await waitFor(() => tilt().listening, 1500);
      log('orientation override: ' + await cdp('DeviceOrientation.setDeviceOrientationOverride', { alpha: 0, beta: 0, gamma: -60 }) + ' listening=' + tilt().listening);
      await wait(500);
      const s0 = car.controls.steer;
      await cdp('DeviceOrientation.setDeviceOrientationOverride', { alpha: 0, beta: 8.6, gamma: -59.6 });
      await wait(500);
      const s1 = car.controls.steer;
      await cdp('DeviceOrientation.setDeviceOrientationOverride', { alpha: 0, beta: -8.6, gamma: -59.6 });
      await wait(500);
      const s2 = car.controls.steer;
      check(Math.abs(s0) < 0.05 && s1 > 0.25 && s1 < 0.5 && s2 < -0.25 && s2 > -0.5, `TILT: level ${s0.toFixed(2)}, 10° right ${s1.toFixed(2)}, 10° left ${s2.toFixed(2)} (rel ${tilt().rel?.toFixed?.(1)}°)`);
      await shot('race_tilt');
      // calibrate on the left-tilted pose -> that is straight ahead now
      tilt().calibrate(); await wait(400);
      check(Math.abs(car.controls.steer) < 0.05, `TILT calibrate: steer ${car.controls.steer.toFixed(2)} at the new neutral (${settings.tiltCalib}°)`);
      // thumb on the steering zone overrides the tilt
      await touchEv('touchStart', [{ x: sx, y: sy, id: 1 }]);
      for (let i = 1; i <= 5; i++) { await fingers([{ x: sx + i * 14, y: sy, id: 1 }]); await wait(25); }
      await wait(300);
      check(car.controls.steer > 0.8, `TILT + thumb: thumb wins (${car.controls.steer.toFixed(2)})`);
      await touchEv('touchEnd', []);
      settings.touchSteer = prevSteer || 'touch'; settings.tiltCalib = prevCal ?? 0;
      await wait(300);
    }

    // ---------------------------------------------------------------- pause / resume / quit
    await tapEl(tc.b.pause);
    check(await waitFor(() => ui.screen === 'pause', 1500), 'PAUSE button -> pause menu');
    check(!tc.visible, 'drive controls hidden while paused');
    await wait(300);
    await shot('pause');
    await tapRow('RESUME');
    check(await waitFor(() => ui.screen === 'hud', 1500), 'tap RESUME -> race');
    await wait(300);
    await tapEl(tc.b.pause); await waitFor(() => ui.screen === 'pause', 1500); await wait(250);
    await tapEl(document.querySelector('.wk-tback'));
    check(await waitFor(() => ui.screen === 'hud', 1500), 'BACK on pause -> race');
    await wait(300);
    await tapEl(tc.b.pause); await waitFor(() => ui.screen === 'pause', 1500); await wait(250);
    await tapRow('QUIT TO MENU');
    check(await waitFor(() => ui.screen === 'main', 3000), 'QUIT TO MENU -> main');
    await wait(800);

    }
    if (want('stunt')) {
    // ---------------------------------------------------------------- stunt: hold EJECT (slide up from GAS), release, tap mid-air
    ui.startQuick({ kind: 'stunt', stuntId: 'longjump', aiCount: 0, name: 'AIR MAIL' });
    check(await waitFor(() => ui.screen === 'hud' && g.mode?.def?.kind === 'stunt', 15000), 'stunt loaded');
    await waitFor(() => tc.visible && g.mode.started, 12000);
    check(tc.el.classList.contains('eject') && /EJECT/.test(tc.nitroLb.textContent), `NITRO button is EJECT in stunts ("${tc.nitroLb.textContent}")`);
    const sg = center(tc.b.gas), ej = center(tc.b.nitro);
    await touchEv('touchStart', [{ x: sg.x, y: sg.y, id: 2 }]);
    await shot('stunt_runup');
    const inZone = await waitFor(() => (hs().stunt?.distanceToRamp ?? 999) < 70, 20000);
    log(`runup: distanceToRamp=${hs().stunt?.distanceToRamp?.toFixed?.(0)} speed=${g.mode.localCar?.speedKmh?.toFixed(0)}km/h inZone=${inZone}`);
    for (let i = 0; i <= 5; i++) { await touchEv('touchMove', [{ x: sg.x + (ej.x - sg.x) * i / 5, y: sg.y + (ej.y - sg.y) * i / 5, id: 2 }]); await wait(20); }
    const aimed = await waitFor(() => hs().stunt?.phase === 'aim', 1500);
    check(aimed && g.loop.timeScale < 0.5, `slide GAS -> EJECT = hold: phase=${hs().stunt?.phase} timeScale=${g.loop.timeScale} throttle=${g.mode.localCar?.controls?.throttle}`);
    await wait(700);
    await shot('stunt_aim');
    await wait(500);
    const angShown = hs().stunt?.aimAngle;
    await touchEv('touchEnd', []);
    const flew = await waitFor(() => hs().stunt?.phase === 'flight', 1500);
    check(flew, `release EJECT -> launch (meter showed ${angShown?.toFixed?.(1)}°) phase=${hs().stunt?.phase}`);
    await wait(500);
    const lbl = tc.nitroLb.textContent, n0 = hs().stunt?.nudges;
    await tapEl(tc.b.nitro, 0.5);
    await wait(250);
    log(`mid-air tap on the "${lbl}" button: canNudge=${hs().stunt?.canNudge} nudges ${n0} -> ${hs().stunt?.nudges} (hops exist once FIX-STUNTFLOW is merged)`);
    if (n0 !== undefined) check(hs().stunt?.nudges < n0, 'mid-air tap = hop');
    await shot('stunt_flight');
    await waitFor(() => hs().stunt?.phase === 'scored', 12000);
    await wait(400);
    await tapEl(tc.b.pause); await waitFor(() => ui.screen === 'pause', 1500); await wait(200);
    await tapRow('QUIT TO MENU');
    check(await waitFor(() => ui.screen === 'main', 3000), 'stunt: QUIT TO MENU -> main');
    await wait(600);

    }
    if (want('options')) {
    // ---------------------------------------------------------------- options, help, garage
    await tapRow('OPTIONS');
    check(await waitFor(() => ui.screen === 'options', 1500), 'tap OPTIONS');
    check(!!row('STEERING') && row('STEERING').wrap.style.display !== 'none', 'touch rows (STEERING, CONTROLS SIZE...) shown');
    const s0 = settings.touchSize || 'm';
    await tapHalf('CONTROLS SIZE', 1);
    check((settings.touchSize || 'm') !== s0, `CONTROLS SIZE ▶ half: ${s0} -> ${settings.touchSize}`);
    await tapHalf('CONTROLS SIZE', -1);
    check((settings.touchSize || 'm') === s0, `CONTROLS SIZE ◀ half: back to ${settings.touchSize}`);
    const a0 = settings.touchAlpha ?? 0.8;
    const ar = row('CONTROLS OPACITY');
    if (ar) {
      ar.wrap.scrollIntoView({ block: 'center' }); await wait(150);
      const bar = ar.row.querySelector('.wk-slider').getBoundingClientRect();
      await touchEv('touchStart', [{ x: bar.left + bar.width * 0.8, y: bar.top + bar.height / 2, id: 1 }]);
      for (let i = 1; i <= 5; i++) { await fingers([{ x: bar.left + bar.width * (0.8 - i * 0.08), y: bar.top + bar.height / 2, id: 1 }]); await wait(30); }
      await touchEv('touchEnd', []); await wait(150);
      check(Math.abs((settings.touchAlpha ?? 0.8) - 0.4) < 0.08, `CONTROLS OPACITY drag: ${a0} -> ${settings.touchAlpha}`);
      settings.touchAlpha = a0;
    }
    await shot('options');
    await tapEl(document.querySelector('.wk-tback'));
    await waitFor(() => ui.screen === 'main', 1500); await wait(300);
    await tapRow('HOW TO PLAY'); await waitFor(() => ui.screen === 'help', 1500); await wait(500);
    await shot('help');
    await tapEl(document.querySelector('.wk-tback')); await waitFor(() => ui.screen === 'main', 1500); await wait(300);
    await tapRow('GARAGE'); await waitFor(() => ui.screen === 'garage', 1500); await wait(1200);
    await shot('garage');
    await tapEl(document.querySelector('.wk-tback'));
    check(await waitFor(() => ui.screen === 'main', 1500), 'garage BACK -> main');
    await wait(300);

    }
    if (want('results')) {
    // ---------------------------------------------------------------- results / podium: tap anywhere
    ui.show('results'); await wait(1000);
    await shot('results');
    await tapAt(innerWidth * 0.5, innerHeight * 0.45);
    check(await waitFor(() => ui.screen === 'main', 1500), 'results: tap anywhere -> continue');
    ui.show('podium'); await wait(1400);
    await shot('podium');
    await tapAt(innerWidth * 0.4, innerHeight * 0.3);
    check(await waitFor(() => ui.screen === 'main', 1500), 'podium: tap anywhere -> continue');
    await wait(300);

    }
    if (want('lobby')) {
    // ---------------------------------------------------------------- multiplayer -> host -> lobby chat
    await tapRow('MULTIPLAYER'); await waitFor(() => ui.screen === 'multiplayer', 1500); await wait(400);
    await shot('multiplayer');
    await tapRow('HOST GAME');
    const inLobby = await waitFor(() => ui.screen === 'lobby', 12000);
    check(inLobby, 'tap HOST GAME -> lobby');
    if (inLobby) {
      await wait(800);
      await shot('lobby');
      await tapRow('CHAT');
      const lob = ui.cur;
      check(document.activeElement === lob.chatIn, 'tap CHAT -> chat field focused (phone keyboard opens)');
      // the phone keyboard: emulate the visible strip above it, type, press its "send" key (iOS: key 'Enter', code '')
      document.documentElement.style.setProperty('--vvh', '232px');
      document.documentElement.classList.add('wk-kbd');
      lob.chatIn.value = 'gg from my phone';
      await wait(300);
      await shot('lobby_keyboard');
      lob.chatIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: '', bubbles: true }));
      await wait(300);
      check(/gg from my phone/.test(lob.chatLog.textContent), 'chat sent with the iOS-style Enter key');
      lob.chatIn.focus(); lob.chatIn.value = 'second line via SEND';
      await wait(100);
      const sendEl = lob.chatIn.parentElement.querySelector('.send'), sc = center(sendEl);
      const hit = document.elementFromPoint(sc.x, sc.y);
      await tapEl(sendEl);
      await wait(300);
      check(/second line via SEND/.test(lob.chatLog.textContent), `chat sent with the SEND button (hit ${hit?.className || hit?.tagName} at ${sc.x.toFixed(0)},${sc.y.toFixed(0)})`);
      document.documentElement.classList.remove('wk-kbd');
      lob.chatIn.blur(); await wait(200);
      await tapEl(document.querySelector('.wk-tback')); await wait(300);
      check(ui.screen === 'lobby', 'lobby: first BACK only arms LEAVE');
      await tapEl(document.querySelector('.wk-tback'));
      check(await waitFor(() => ui.screen === 'main', 3000), 'lobby: second BACK leaves');
    }
    }
  } catch (e) { fails++; console.error('[touchtest] FAIL exception', e && e.stack || e); }
  log(`DONE fails=${fails}`);
  setTimeout(() => quitApp(fails ? 1 : 0), 400);
}

function input() { return window.__game?.input || { touch: { held: new Set() } }; }
function tilt() { return tiltState; }
