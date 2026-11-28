// --uiSweep [--sweepOut=scratch/sweep/1280] [--sweepOnly=main,lobby]: walks every screen / HUD state with worst-case text
// (24-char names, 20-player lobby, long combos, every tip / car / menu description), logs DOM overflow and saves a screenshot
// per step. Run with --noAttract (lighter) and --width/--height. Owned by UI; only active with --uiSweep.
//   "[overflow] <step> <kind> <selector> "<text>"" lines = something to fix; "[sweep] DONE issues=N" at the end.
import { bus } from '../core/events.js';
import { args, ipcSendSync, nodeRequire, quitApp } from '../core/env.js';
import { TIPS, KIND_TIPS } from './data.js';
import { setFakeNames } from './fakeData.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function key(code, hold = 60) {
  window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
  await sleep(hold);
  window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
  await sleep(90);
}

export const LONG_NAMES = ['WWWWWWWWWWWWWWWWWWWWWWWW', 'Bartholomew Thunderbolt', 'Maximiliana Crashwell', 'Dirk Dynamo', 'Vicky Vroom', 'Big Earl',
  'Sir Wrecks-A-Lot III', 'Rita Rampage', 'Moe Mangle', 'Lars Lugnut', 'Candy Crash', 'Hank Hubcap', 'Wanda Wreck', 'Bjorn Burnout',
  'Gustav Grillbumper', 'Tex Torque', 'MMMMMMMMMMMMMMMM', 'Cornelius Carburetor', 'Ann', 'Zed'];

// intentional overflow (scrollers, decorative ghost text, confetti, animated bars)
const IGNORE = ['.wk-bottom-bar .scroll', '.wk-load-ghost', '.wk-confetti', '.wk-load-band', '.wk-load-bar', '.wk-flash', '.wk-bgfill', '.shine', '.wk-hurt', '.wk-tire', '.wk-garage-bg .word',
  '.wk-chat .log']; // chat log: old lines scroll off the top by design

function sel(el) {
  const parts = [];
  for (let e = el; e && e.id !== 'ui-root' && parts.length < 4; e = e.parentElement) {
    const c = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).filter((x) => !/^(in|out|on|wk-i|new|bump)$/.test(x)).slice(0, 2).join('.') : '';
    parts.unshift(e.tagName.toLowerCase() + c);
  }
  return parts.join('>');
}

/** Walk visible UI DOM; return overflow / clipping / off-screen problems. */
export function findOverflow(root = document.getElementById('ui-root')) {
  const out = [];
  const W = window.innerWidth, H = window.innerHeight;
  for (const el of root.querySelectorAll('*')) {
    if (el instanceof SVGElement || el.tagName === 'CANVAS' || el.tagName === 'INPUT' || el.tagName === 'BR') continue;
    if (IGNORE.some((s) => el.closest(s))) continue;
    if (el.closest('.wk-hide') || el.closest('.out')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ');
    if (!txt) continue;
    const clipX = cs.overflowX !== 'visible', clipY = cs.overflowY !== 'visible';
    const ell = cs.textOverflow === 'ellipsis';
    const ovX = el.scrollWidth - el.clientWidth, ovY = el.scrollHeight - el.clientHeight;
    const lineClamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    if (ovX > 2 && clipX) out.push({ kind: ell ? 'ellipsis' : 'clipX', el, txt, d: ovX });
    else if (ovY > 2 && clipY && cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') out.push({ kind: lineClamp ? 'clamped' : 'clipY', el, txt, d: ovY });
    else if (ownText && ovX > 3 && el.clientWidth > 0 && cs.display !== 'inline') out.push({ kind: 'spillX', el, txt, d: ovX });
    if (ownText && (r.right > W + 1 || r.left < -1 || r.bottom > H + 1 || r.top < -1)) out.push({ kind: 'offscreen', el, txt, d: Math.round(Math.max(r.right - W, -r.left, r.bottom - H, -r.top)) });
  }
  // text that pokes out of a clipping ancestor (e.g. skewed panels with overflow:hidden), or out of the nearest
  // visible box (panel / pill / row with a background) even when nothing clips it
  for (const el of root.querySelectorAll('*')) {
    if (el instanceof SVGElement || el.closest('.wk-hide') || el.closest('.out') || IGNORE.some((s) => el.closest(s))) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const r = el.getBoundingClientRect(); if (r.width < 1) continue;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      const pc = getComputedStyle(p);
      const boxed = (pc.backgroundColor !== 'rgba(0, 0, 0, 0)' && pc.backgroundColor !== 'transparent') || pc.backgroundImage !== 'none';
      if (!boxed) continue;
      const pr = p.getBoundingClientRect();
      if (pr.width < 1) break;
      const d = Math.max(pr.left - r.left, r.right - pr.right, pr.top - r.top, r.bottom - pr.bottom);
      if (d > 4 && !p.classList.contains('wk-screen') && !p.classList.contains('wk-layer')) out.push({ kind: 'outsideBox', el, txt: el.textContent.trim().replace(/\s+/g, ' '), d: Math.round(d), by: sel(p) });
      break;
    }
  }
  for (const el of root.querySelectorAll('*')) {
    if (el instanceof SVGElement || el.closest('.wk-hide') || IGNORE.some((s) => el.closest(s))) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const r = el.getBoundingClientRect(); if (r.width < 1) continue;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      const pc = getComputedStyle(p);
      if (pc.overflowX === 'visible' && pc.overflowY === 'visible') continue;
      if (pc.overflowY === 'auto' || pc.overflowY === 'scroll') break;
      const pr = p.getBoundingClientRect();
      const d = Math.max(pr.left - r.left, r.right - pr.right, pr.top - r.top, r.bottom - pr.bottom);
      if (d > 3) out.push({ kind: 'cutByParent', el, txt: el.textContent.trim().replace(/\s+/g, ' '), d: Math.round(d), by: sel(p) });
      break;
    }
  }
  return out;
}

/** Overlap between HUD essentials (and toasts / messages / tricks on top of them). */
export function findHudOverlap() {
  const names = ['.wk-leftcol', '.wk-mini', '.wk-speedo', '.wk-nitro', '.wk-dmg', '.wk-derby', '.wk-stunt', '.wk-tricks', '.wk-msgs', '.wk-spec', '.wk-toasts', '.wk-count', '.wk-dnf', '.wk-aim'];
  const boxes = [];
  for (const n of names) {
    const e = document.querySelector('#ui-root ' + n);
    if (!e || e.closest('.wk-hide') || getComputedStyle(e).display === 'none') continue;
    // use the union of visible children with text/canvas (containers may be full-width)
    const rs = [...e.querySelectorAll('*')].filter((c) => !c.closest('.wk-hide') && !c.closest('.out') && (c.tagName === 'CANVAS' || [...c.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim()))).map((c) => c.getBoundingClientRect()).filter((r) => r.width > 1 && r.height > 1);
    if (e.tagName === 'CANVAS' || !rs.length) { const r = e.getBoundingClientRect(); if (r.width > 1 && r.height > 1 && !rs.length && !e.children.length) rs.push(r); }
    if (!rs.length) continue;
    const u = rs.reduce((a, r) => ({ left: Math.min(a.left, r.left), top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom) }), { left: 1e9, top: 1e9, right: -1e9, bottom: -1e9 });
    boxes.push({ n, ...u });
  }
  const out = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), hh = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > 4 && hh > 4) out.push(`${a.n} x ${b.n} (${Math.round(w)}x${Math.round(hh)}px)`);
  }
  return out;
}

function fakeHud(variant, t0 = performance.now()) {
  const standings = LONG_NAMES.slice(0, 20).map((name, i) => ({ id: i === 2 ? 'me' : 'p' + i, name: i === 2 ? 'Maximiliana Crashwell' : name, color: ['#d42a1e', '#1e5fd4', '#ff2fa0', '#1f9e3c', '#f07a12'][i % 5], position: i + 1, gap: i * 13.37 + (i > 6 ? 70 : 0), points: 12450 - i * 900,
    finished: i === 0, wrecked: i === 9, isLocal: i === 2, disconnected: i === 11 }));
  return {
    def: { kind: variant === 'derby' ? 'derby' : variant === 'stunt' ? 'stunt' : 'race', trackId: 'boardwalk', stuntId: 'skipping' }, cars: new Map(), localCar: { id: 'me', name: 'Maximiliana Crashwell' },
    update() {}, fixedUpdate() {}, postPhysics() {}, isOver() { return false; }, dispose() {},
    getHudState() {
      const t = (performance.now() - t0) / 1000;
      const hs = { kind: variant === 'derby' ? 'derby' : variant === 'stunt' ? 'stunt' : 'race', countdown: 0, started: true, speedKmh: 288, rpm: 6800, maxRpm: 7000, gear: 6, nitro: 1, nitroActive: false, health: 0.18,
        damage: { front: 0.9, rear: 0.5, left: 0.4, right: 0.8 }, position: 12, total: 20, lap: 3, laps: 12, raceTime: 3599.99 + t, lapTime: 599.9, bestLap: 599.99, lastLap: 612.31, dnfTimer: 0,
        standings, spectating: variant === 'spectate', spectateName: 'Bartholomew Thunderbolt', score: 9999999, message: null, minimap: null };
      if (variant === 'derby') { hs.derby = { alive: 19, total: 20, timeLeft: 599, points: 9999999 }; hs.laps = 0; }
      if (variant === 'stunt') hs.stunt = { name: 'Stone Cold Skip', attempt: 3, attempts: 3, phase: 'aim', aimAngle: 30, aimMin: 20, aimMax: 45, lastScore: 1234.5, best: 1234.5, unit: 'm',
        leaderboard: LONG_NAMES.slice(0, 6).map((name, i) => ({ name, best: 999.9 - i * 50, isLocal: i === 1 })) };
      return hs;
    },
  };
}

export async function runUiSweep(ui) {
  const a = args();
  const g = ui.game;
  const outDir = String(a.sweepOut || `scratch/sweep/${window.innerWidth}x${window.innerHeight}`);
  const only = a.sweepOnly ? new Set(String(a.sweepOnly).split(',')) : null;
  let issues = 0, shotN = 0;
  const seen = new Set();
  const path = nodeRequire('path'), fs = nodeRequire('fs');
  fs.mkdirSync(path.resolve(outDir), { recursive: true });
  setFakeNames(LONG_NAMES, 20);
  const check = (step, { overlap = false } = {}) => {
    const probs = findOverflow();
    for (const p of probs) {
      const k = `${step}|${p.kind}|${sel(p.el)}|${p.txt.slice(0, 40)}`;
      if (seen.has(k)) continue; seen.add(k);
      if (p.kind !== 'ellipsis' && p.kind !== 'clamped') issues++;
      console.log(`[overflow] ${step} ${p.kind}${p.by ? '(' + p.by + ')' : ''} +${Math.round(p.d)}px ${sel(p.el)} "${p.txt.slice(0, 90)}"`);
    }
    if (overlap) for (const o of findHudOverlap()) { const k = step + o; if (!seen.has(k)) { seen.add(k); issues++; console.log(`[overlap] ${step} ${o}`); } }
  };
  const shot = (step) => {
    try { const out = path.resolve(outDir, `${String(++shotN).padStart(2, '0')}_${step.replace(/[^\w-]/g, '_')}.png`); ipcSendSync('capture', out); } catch (e) { console.error(e); }
  };
  const step = async (name, fn, { wait = 900, overlap = false, snap = true } = {}) => {
    if (only && !only.has(name.split(':')[0])) return;
    try { await fn(); } catch (e) { console.error('[sweep] step failed', name, e && e.stack || e); }
    await sleep(wait);
    check(name, { overlap });
    if (snap) shot(name);
  };
  await sleep(1500);
  const realSession = g.session;

  await step('main', async () => { ui.show('main'); }, { wait: 4600 });
  await step('main:l3', async () => {
    ui.cur.lowerThird({ name: 'Bartholomew Thunderbolt', color: '#ff2fa0', spec: { name: 'THE GREAT DESTROYER' } });
    ui.musicToast('The Extremely Long Band Name Collective - An Unreasonably Long Song Title (Extended Demolition Remix)');
    ui.toast('Cornelius Carburetor joined the game — the lobby is getting crowded', { ms: 8000 });
    ui.toast('Could not connect to room WRK7Q2: the host did not answer in time (timeout after 12 s)', { type: 'error', ms: 8000 });
  }, { wait: 1200 });
  for (let i = 0; i < 8; i++) await step('main:desc' + i, async () => { ui.cur.menu.index = i; ui.cur.menu.refresh(); }, { wait: 450, snap: i === 5 });
  await step('cup', async () => ui.show('cup'));
  await step('help', async () => { ui.show('help', { from: 'main' }); ui.musicToast('The Extremely Long Band Name Collective - An Unreasonably Long Song Title (Extended Demolition Remix)'); }, { wait: 1200 });
  for (const kind of ['race', 'derby', 'stunt']) {
    await step('quickrace:' + kind, async () => ui.show('quickrace', { kind }));
    // cycle the TRACK / STUNT row so every preview description is checked
    if (only && !only.has('quickrace')) continue;
    await key('ArrowDown');
    for (let i = 0; i < 6; i++) { await key('ArrowRight'); await sleep(200); check('quickrace:' + kind + ':opt' + i); }
    if (kind === 'stunt') { await key('ArrowDown'); for (let i = 0; i < 6; i++) { await key('ArrowRight'); await sleep(200); check('quickrace:stunt:s' + i); } }
  }
  await step('garage', async () => ui.show('garage'), { wait: 1500 });
  if (!only || only.has('garage')) for (let i = 0; i < 9; i++) { await key('ArrowRight'); await sleep(350); check('garage:car' + i); if (i === 3) shot('garage_car' + i); }
  const net = g.net, realRooms = net?.getLanRooms;
  await step('multiplayer', async () => {
    if (net) net.getLanRooms = () => [{ roomCode: 'WRK7Q2', hostName: 'WWWWWWWWWWWWWWWWWWWWWWWW', players: 19, maxPlayers: 20, phase: 'results' }, { roomCode: 'ABC123', hostName: 'Bartholomew Thunderbolt', players: 3, maxPlayers: 20, phase: 'lobby' }];
    const { settings } = await import('../core/settings.js'); settings.lastRoom = 'ABCDEFGHIJKL';
    ui.show('multiplayer');
    setTimeout(() => bus.emit('net:status', { message: 'Connecting to signalling relay 3 of 5 (internet path) — LAN discovery still running' }), 300);
  }, { wait: 1600 });
  await step('multiplayer:lan', async () => { ui.cur.menu.index = 2; ui.cur.menu.refresh(); }, { wait: 400 });
  if (net) net.getLanRooms = realRooms;
  await step('lobby', async () => ui.show('lobby'), { wait: 1400 });
  for (const kind of ['race', 'derby', 'stunt']) {
    await step('loading:' + kind, async () => ui.show('loading', { def: { kind, trackId: kind === 'derby' ? 'scrapbowl' : 'downtown', stuntId: 'skipping', laps: 12 }, name: 'x' }), { wait: 900 });
  }
  if (!only || only.has('loading')) {
    const all = [...TIPS, ...Object.values(KIND_TIPS).flat()];
    let longest = '';
    for (let i = 0; i < all.length; i++) { const el = ui.cur?.tipEl; if (!el) break; el.textContent = all[i]; if (all[i].length > longest.length) longest = all[i]; await sleep(30); check('loading:tip' + i); }
    await step('loading:esc', async () => { ui.cur.t = 9; ui.cur.tipEl.textContent = longest; }, { wait: 400 });
  }
  await step('results', async () => ui.show('results'), { wait: 1800 });
  // cup results: fake session with a playlist so the CUP STANDINGS + NEXT UP card render
  await step('results:cup', async () => {
    const f = (await import('./fakeData.js')).fakeResults();
    const ids = Object.keys(f.players);
    g.session = { isOnline: false, localId: 'me', state: { phase: 'results', players: f.players, standings: f.standings, eventIndex: 1,
      playlist: [{ kind: 'race', trackId: 'downtown', laps: 3 }, { kind: 'derby', trackId: 'scrapbowl' }, { kind: 'stunt', stuntId: 'skipping' }, { kind: 'race', trackId: 'boardwalk', laps: 3 }, { kind: 'race', trackId: 'docks', laps: 3 }],
      event: { def: { kind: 'derby', trackId: 'scrapbowl' } } }, update() {}, secondsLeft: () => 12 };
    void ids;
    ui.show('results', { results: f.results, standings: f.standings, final: true });
  }, { wait: 1800 });
  await step('results:esc', async () => { ui.cur.escArmed = 2.5; }, { wait: 300 });
  await step('pause:cup', async () => { g.mode = fakeHud('stunt'); ui.show('pause'); await sleep(200); ui.cur.menu.index = 5; ui.cur.menu.refresh(); ui.cur._quitArm = true; ui.cur.menu.refresh(); }, { wait: 500 });
  g.session = realSession;
  await step('podium', async () => ui.show('podium'), { wait: 2400 });
  // pause (fake mode for the summary line), options from pause
  await step('pause', async () => { g.mode = fakeHud('race'); ui.show('pause'); }, { wait: 900 });
  await step('options', async () => ui.show('options', { from: 'main' }));
  // HUD states
  for (const v of ['race', 'derby', 'stunt', 'spectate', 'board']) {
    await step('hud:' + v, async () => {
      g.mode = fakeHud(v === 'board' ? 'race' : v);
      ui.show('hud');
      ui.hud.forceBoard = v === 'board';
      if (v === 'race' || v === 'derby') {
        for (const n of ['HYDRANT HAVOC', 'HYDRANT HAVOC', 'HYDRANT HAVOC', 'BENCH PRESS', 'MAILBOX MASSACRE', 'TRASHCAN TORNADO', 'PHONE BOOTH PHONE-IN', 'NEWSSTAND NOSEDIVE', 'BILLBOARD BUSTER'])
          bus.emit('score:trick', { car: null, name: n, points: 1250, multiplier: 12 });
        ui.hud.message('NEW BEST LAP', { style: 'good', sub: 'BARTHOLOMEW THUNDERBOLT IS WRECKED — 2ND PLACE' });
        ui.hud.message('BARTHOLOMEW THUNDERBOLT WRECKED MAXIMILIANA CRASHWELL!', { style: 'small' });
        ui.toast('Cornelius Carburetor joined the game', { ms: 5000 });
      }
    }, { wait: 1300, overlap: true });
  }
  await step('hud:comboend', async () => { bus.emit('score:combo-end', { car: null, total: 9999999 }); }, { wait: 500, overlap: true });
  await step('hud:countdown', async () => { ui.hud.forceBoard = false; const m = fakeHud('race'); const gs = m.getHudState; m.getHudState = () => ({ ...gs(), countdown: 3, started: false }); g.mode = m; ui.hud.clearTransient(); }, { wait: 500, overlap: true });
  g.mode = null; ui.hud.forceBoard = false;
  ui.show('main');
  console.log(`[sweep] DONE issues=${issues} shots=${shotN} -> ${path.resolve(outDir)}`);
  if (a.exitAfterSweep !== false) setTimeout(() => quitApp(0), 300);
}
