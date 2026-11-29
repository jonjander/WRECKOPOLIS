// Service-worker test for the browser build (FIX-WEB):
//  1. first visit (fresh storage): the service worker installs and precaches the app shell
//  2. the server is STOPPED, second visit: the game must still boot and run a race (offline start)
//  3. release update: a new build is published to the same folder; a returning player gets it in the background and
//     the game reloads into it from the main menu ("NY VERSION - startar om"), without a manual refresh
// Uses its own build folder (scratch/offline-site) so dist-web is untouched. Needs nothing else running.
//   node scripts/web-test/offline.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const SITE = 'scratch/offline-site';
const OUT = path.join(ROOT, 'scratch', 'offline');
fs.mkdirSync(OUT, { recursive: true });
const port = 18000 + Math.floor(Math.random() * 900);
const BASE = `http://localhost:${port}/`;

function build(n) {
  const r = spawnSync(process.execPath, ['build.mjs', '--web', '--prod', `--out=${SITE}`, `--build=${n}`, '--noMusic'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('web build failed: ' + r.stderr + r.stdout);
  return r.stdout.trim().split('\n').pop();
}
function serve() { return spawn(process.execPath, [path.join(ROOT, 'scripts', 'serve-web.mjs'), `--dir=${SITE}`, `--port=${port}`], { cwd: ROOT, stdio: 'ignore' }); }
function browse(name, url, extra = []) {
  return new Promise((resolve) => {
    const p = spawn(ELECTRON, [path.join(ROOT, 'scripts', 'web-test', 'browser.cjs'), `--url=${url}`, '--emulate=iphone', '--instance=offline', '--timeout=90', ...extra], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let txt = '';
    p.stdout.on('data', (d) => { txt += d; }); p.stderr.on('data', (d) => { txt += d; });
    p.on('exit', (code) => { fs.writeFileSync(path.join(OUT, name + '.log'), txt); resolve({ code, txt }); });
  });
}
const step = (file, steps) => { fs.writeFileSync(path.join(OUT, file), JSON.stringify(steps)); return path.relative(ROOT, path.join(OUT, file)); };
const CACHE_PROBE = "(async () => { const k = await caches.keys(); let n = 0; for (const x of k) n += (await (await caches.open(x)).keys()).length; console.log('SWCHECK caches=' + k.join(',') + ' entries=' + n + ' controlled=' + !!navigator.serviceWorker.controller); return n; })()";

async function main() {
  const results = [];
  console.log('[sw] ' + build(1001));
  let srv = serve();
  await new Promise((r) => setTimeout(r, 700));
  // 1. first visit
  const a = await browse('1-first-visit', BASE + '?swLog', ['--fresh', `--script=${step('s1.json', [{ at: 12, eval: CACHE_PROBE }])}`, '--exitOn=SWCHECK']);
  const m1 = /SWCHECK caches=(\S*) entries=(\d+) controlled=(\w+)/.exec(a.txt);
  const ok1 = !!m1 && +m1[2] >= 10 && /wreck-shell-1001-/.test(m1[1]);
  results.push(['first visit precaches the shell', ok1, m1 ? m1[0] : 'no SWCHECK line']);
  // 2. offline
  srv.kill();
  await new Promise((r) => setTimeout(r, 500));
  const b = await browse('2-offline', BASE + '?quick=race&track=downtown&autodrive&noAttract&exitAfter=6&shot=scratch/offline/offline-race.png&shotAt=5', ['--exitOn=exitAfter reached']);
  const ok2 = b.code === 0 && /\[web\] build 1001/.test(b.txt) && /race: GO/.test(b.txt) && !/load failed/.test(b.txt);
  results.push(['server down: game boots from the cache and races', ok2, (b.txt.match(/\[web\] build[^\n]*/) || ['no boot line'])[0]]);
  // 3. update to a new release
  console.log('[sw] ' + build(1002));
  srv = serve();
  await new Promise((r) => setTimeout(r, 700));
  const c = await browse('3-update', BASE + '?swLog', ['--exitOn=\\[web\\] build 1002']);
  const ok3 = c.code === 0 && /new version installed and waiting/.test(c.txt) && /NY VERSION|new website version installed: reloading/.test(c.txt) && /\[web\] build 1002/.test(c.txt);
  results.push(['new release: installed in the background, applied from the menu, reloads into build 1002', ok3, ok3 ? 'build 1001 -> waiting -> reload -> build 1002' : 'see ' + path.join(OUT, '3-update.log')]);
  srv.kill();
  let pass = true;
  for (const [n, ok, info] of results) { console.log(`[sw] ${ok ? 'PASS' : 'FAIL'} ${n}  (${info})`); pass = pass && ok; }
  console.log(pass ? '[sw] PASS' : '[sw] FAIL');
  process.exit(pass ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
