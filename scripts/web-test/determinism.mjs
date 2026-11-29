// Cross-play determinism test (FIX-WEB): the same event (track + seed) must produce the SAME gameplay set on every
// device whatever its quality preset / platform: prop list (indices drive break sync), crowd roster (ids drive kill
// sync), crossings, track path, stunt layout. Runs the exe at --quality=low and --quality=high (and, with --web, the
// browser build in iPhone emulation, which defaults to medium on a phone) and compares the "[det]" fingerprints
// (src/game/debug.js detDump). At most 2 game instances run at once.
//   node scripts/web-test/determinism.mjs [--web] [--tracks=downtown,suburbs,docks,boardwalk,scrapbowl,derby:skydeck,stunt:longjump] [--seed=4242]
// Needs `node build.mjs` (and `node build.mjs --web` for --web).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x === '--' + k || x.startsWith('--' + k + '=')); if (!a) return d; const i = a.indexOf('='); return i < 0 ? true : a.slice(i + 1); };
const seed = String(opt('seed', '4242'));
const tracks = String(opt('tracks', 'downtown,suburbs,docks,boardwalk,scrapbowl,stunt:longjump')).split(',');
const withWeb = !!opt('web', false);
const OUT = path.join(ROOT, 'scratch', 'det');
fs.mkdirSync(OUT, { recursive: true });
const PARTS = ['props', 'roster', 'crossings', 'path', 'stunt'];

function quick(t) {
  if (t.startsWith('stunt:')) return { kind: 'stunt', q: `quick=stunt&stunt=${t.slice(6)}`, a: ['--quick=stunt', `--stunt=${t.slice(6)}`] };
  if (t === 'scrapbowl' || t.startsWith('derby:')) { const id = t.replace(/^derby:/, ''); return { kind: 'derby', q: `quick=derby&track=${id}`, a: ['--quick=derby', `--track=${id}`] }; }
  return { kind: 'race', q: `quick=race&track=${t}`, a: ['--quick=race', `--track=${t}`] };
}

function runProc(cmd, args, file) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let txt = '';
    p.stdout.on('data', (d) => { txt += d; }); p.stderr.on('data', (d) => { txt += d; });
    p.on('exit', () => { fs.writeFileSync(file, txt); resolve(txt); });
  });
}

function parseDet(txt) {
  const line = txt.split(/\r?\n/).find((l) => l.includes('[det] all='));
  if (!line) return null;
  const r = { line: line.replace(/^.*\[det\] /, '') };
  for (const m of line.matchAll(/(\w+)=([^\s]+)/g)) r[m[1]] = m[2];
  return r;
}

async function exeRun(t, quality) {
  const qk = quick(t);
  const file = path.join(OUT, `exe-${t.replace(':', '_')}-${quality}.log`);
  const txt = await runProc(ELECTRON, ['.', ...qk.a, `--seed=${seed}`, `--quality=${quality}`, '--ai=3', '--name=DetTest', '--detDump', '--noAttract', '--exitAfter=3', '--width=640', '--height=360', '--timeout=90'], file);
  return parseDet(txt);
}

async function webRun(t, port) {
  const qk = quick(t);
  const file = path.join(OUT, `web-${t.replace(':', '_')}.log`);
  const url = `http://localhost:${port}/?${qk.q}&seed=${seed}&ai=3&name=DetTest&detDump&noAttract&exitAfter=3`;
  const txt = await runProc(ELECTRON, [path.join(ROOT, 'scripts', 'web-test', 'browser.cjs'), `--url=${url}`, '--emulate=iphone', '--instance=det', '--timeout=90', '--exitOn=exitAfter reached'], file);
  return parseDet(txt);
}

const fmt = (d) => (d ? PARTS.map((k) => `${k}=${d[k] || '-'}`).join(' ') + ` q=${d.quality} web=${d.web}` : 'NO [det] LINE');

async function main() {
  let srv = null, port = 0;
  if (withWeb) {
    port = 18000 + Math.floor(Math.random() * 900);
    srv = spawn(process.execPath, [path.join(ROOT, 'scripts', 'serve-web.mjs'), `--port=${port}`], { cwd: ROOT, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 800));
  }
  let fails = 0;
  for (const t of tracks) {
    const [lo, hi] = await Promise.all([exeRun(t, 'low'), exeRun(t, 'high')]); // 2 instances at once
    const web = withWeb ? await webRun(t, port) : null;
    const runs = [['exe low', lo], ['exe high', hi], ...(withWeb ? [['web phone', web]] : [])];
    const ref = lo;
    let ok = !!ref && runs.every(([, d]) => d && PARTS.every((k) => d[k] === ref[k]));
    if (!ok) fails++;
    console.log(`[det] ${t} seed=${seed}: ${ok ? 'IDENTICAL' : 'DIFFERENT'}`);
    for (const [name, d] of runs) console.log(`        ${name.padEnd(9)} ${fmt(d)}`);
  }
  srv?.kill();
  console.log(fails ? `[det] FAIL: ${fails} track(s) differ between quality presets/platforms` : '[det] PASS: identical gameplay sets on every quality preset' + (withWeb ? ' and in the browser build' : ''));
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
