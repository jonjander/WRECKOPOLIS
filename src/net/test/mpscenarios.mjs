// Multiplayer scenario harness: node src/net/test/mpscenarios.mjs ui|kills|stuntkill|kick   (logs: scratch/mp_<i>.txt)
// Spawns local Electron instances, watches their logs, kills/restarts them at log-driven moments.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..', '..');
const EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const T0 = Date.now();
const ts = () => ((Date.now() - T0) / 1000).toFixed(1).padStart(6);
const inst = {};
const say = (m) => console.log(`[${ts()}] ${m}`);

function launch(i, extra = [], { w = 560, h = 315 } = {}) {
  const x = ((i - 1) % 3) * (w + 10), y = Math.floor((i - 1) / 3) * (h + 40);
  const args = ['.', `--instance=${i}`, `--name=P${i}`, '--autodrive', `--width=${w}`, `--height=${h}`, `--x=${x}`, `--y=${y}`, '--timeout=600', ...extra];
  const out = fs.createWriteStream(path.join(ROOT, 'scratch', `mp_${i}.txt`), { flags: inst[i] ? 'a' : 'w' });
  const p = spawn(EXE, args, { cwd: ROOT });
  const rec = inst[i] = { i, p, lines: inst[i]?.lines || [], alive: true, out };
  const onData = (d) => { for (const l of String(d).split(/\r?\n/)) { if (!l) continue; rec.lines.push({ t: Date.now(), l }); out.write(`[${ts()}] ${l}\n`); } };
  p.stdout.on('data', onData); p.stderr.on('data', onData);
  p.on('exit', (c) => { rec.alive = false; say(`P${i} exited code=${c}`); });
  say(`launched P${i} ${extra.join(' ')}`);
  return rec;
}
function kill(i) { const r = inst[i]; if (r && r.alive) { say(`KILL P${i} (hard)`); try { process.kill(r.p.pid, 'SIGKILL'); } catch {} r.alive = false; } }
async function waitFor(i, re, ms = 60000, since = 0) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = inst[i];
    if (r) { const hit = r.lines.find((x) => x.t >= since && re.test(x.l)); if (hit) return hit; }
    await new Promise((res) => setTimeout(res, 200));
  }
  say(`TIMEOUT waiting P${i} for ${re}`); return null;
}
async function waitAny(ids, re, ms = 60000, since = 0) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    for (const i of ids) { const r = inst[i]; if (!r) continue; const hit = r.lines.find((x) => x.t >= since && re.test(x.l)); if (hit) return { i, hit }; }
    await new Promise((res) => setTimeout(res, 200));
  }
  say(`TIMEOUT waiting any of ${ids} for ${re}`); return null;
}
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
function grepAll(re) { const out = {}; for (const [i, r] of Object.entries(inst)) out[i] = r.lines.filter((x) => re.test(x.l)).length; return out; }
function errors() {
  for (const [i, r] of Object.entries(inst)) {
    const errs = r.lines.filter((x) => /\[error\]|uncaught|unhandled|FAIL|threw/i.test(x.l) && !/persistent_cache|cache|GPU|gpu_|DevTools|Autofill/i.test(x.l));
    if (errs.length) { say(`P${i} errors (${errs.length}):`); for (const e of errs.slice(0, 8)) console.log('    ' + e.l.slice(0, 260)); }
  }
}
function summary(re = /\[session\] (load-event|results|podium|lobby|leader)|\[mpui\]|\[toast\]/) {
  for (const [i, r] of Object.entries(inst)) {
    console.log(`--- P${i}`);
    for (const x of r.lines.filter((x) => re.test(x.l)).slice(-40)) console.log(`  ${((x.t - T0) / 1000).toFixed(1).padStart(6)} ${x.l.slice(0, 200)}`);
  }
}
function done(code = 0) { for (const i of Object.keys(inst)) kill(i); setTimeout(() => process.exit(code), 800); }

const scen = process.argv[2] || 'ui';
const FAST = ['--eventSecs=14', '--noAttract'];

if (scen === 'ui') {
  // UI path: host + 2 joiners through the menus, all ready -> auto tournament (3 events) -> podium -> lobby -> second tournament
  launch(1, ['--uiMp=host', ...FAST]);
  await sleep(4);
  launch(2, ['--uiMp=join', ...FAST]); launch(3, ['--uiMp=join', ...FAST]);
  const t = await waitFor(1, /\[session\] load-event #0/, 90000);
  say('tournament 1 started: ' + (t && t.l));
  await waitFor(1, /\[session\] podium/, 300000);
  say('podium 1');
  await waitFor(1, /\[session\] lobby/, 60000);
  say('lobby after tournament 1');
  const t2 = await waitFor(1, /\[session\] load-event #0/, 90000, Date.now());
  say('tournament 2 started: ' + !!t2);
  await waitFor(2, /\[session\] load-event #1/, 90000, Date.now());
  summary(); errors(); done();
} else if (scen === 'kills') {
  // leader kills in lobby / loading / countdown / running / results; non-leader kill + reclaim; late join; last man standing
  launch(1, ['--uiMp=host', ...FAST]);
  await sleep(4);
  for (const i of [2, 3, 4, 5]) launch(i, ['--uiMp=join', ...FAST]);
  await waitFor(5, /\[mpui\] ready=true/, 60000);
  await sleep(1.0);
  kill(1); // leader dies in the lobby (autostart countdown may be running)
  const l2 = await waitAny([2, 3, 4, 5], /\[session\] load-event #0/, 60000);
  say('after lobby leader kill, tournament started on P' + (l2 && l2.i));
  // kill new leader (P2) during loading
  kill(2);
  const cd = await waitAny([3, 4, 5], /\[session\] start-event/, 60000, Date.now() - 3000);
  say('countdown reached after loading-kill on P' + (cd && cd.i));
  kill(3); // leader P3 dies in countdown
  const run = await waitAny([4, 5], /\[mode\] \w+: GO/, 30000, Date.now() - 4000);
  say('GO after countdown-kill on P' + (run && run.i));
  await sleep(3);
  launch(2, ['--join=lan', ...FAST]); // P2 restarts (same instance -> same playerId), reclaims its slot mid-event
  await waitFor(2, /\[session\] load-event/, 40000, Date.now());
  say('P2 rejoined and loads the running event');
  launch(6, ['--join=lan', ...FAST]); // late joiner mid-event -> spectator
  await waitFor(6, /\[session\] load-event/, 40000, Date.now());
  say('P6 late join loaded the running event (spectator)');
  const res = await waitAny([4, 5], /\[session\] results/, 120000, Date.now());
  say('results reached: ' + !!res);
  kill(4); // leader P4 dies on the results screen
  const nxt = await waitAny([5, 2, 6], /\[session\] load-event #1/, 60000, Date.now());
  say('next event after results-kill on P' + (nxt && nxt.i));
  await sleep(6);
  kill(5); kill(2); // everyone but P6 leaves mid-event
  const res2 = await waitFor(6, /\[session\] (results|load-event #2)/, 120000, Date.now());
  say('P6 alone continues: ' + (res2 && res2.l));
  await sleep(3);
  summary(); errors(); done();
} else if (scen === 'kick') {
  launch(1, ['--uiMp=host', '--autokick=9', '--noAttract']);
  await sleep(3);
  launch(2, ['--uiMp=join', '--noAttract']);
  await waitFor(2, /session ended/, 40000);
  await sleep(4);
  summary(/mpui|toast/); errors(); done();
} else if (scen === 'stuntkill') {
  launch(1, ['--host', '--autostart=8', '--autoevent=stunt:longjump', '--noAttract']);
  await sleep(3);
  launch(2, ['--join=lan', '--noAttract']); launch(3, ['--join=lan', '--noAttract']);
  await waitAny([2, 3], /\[mode\] stunt: GO/, 60000);
  await sleep(6);
  kill(1);
  const r = await waitAny([2, 3], /\[session\] results/, 300000, Date.now());
  say('stunt results after leader kill: ' + !!r);
  summary(); errors(); done();
}

if (scen === 'loadsync') {
  // followers must receive the first event at the same time as the leader (state flushed before the blocking load)
  launch(1, ['--host', '--autostart=7', '--autoevent=tournament', '--noAttract']);
  await sleep(3);
  launch(2, ['--join=lan', '--noAttract']);
  const a = await waitFor(1, /\[session\] load-event #0/, 40000);
  const b = await waitFor(2, /\[session\] load-event #0/, 40000);
  say(`load-event #0: leader ${a ? ((a.t - T0) / 1000).toFixed(1) : '?'}s, follower ${b ? ((b.t - T0) / 1000).toFixed(1) : '?'}s, lag ${a && b ? ((b.t - a.t) / 1000).toFixed(2) : '?'}s`);
  errors(); done();
}
