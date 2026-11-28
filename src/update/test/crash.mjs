// Crash-safety test with real Electron (one instance at a time). Run from the repo root after `node build.mjs`:
//   node src/update/test/crash.mjs
// (a) mainthrow: an installed, validly signed build 3 whose electron/main.cjs throws while loading
//     -> the built-in bootstrap marks it bad and relaunches clean -> the built-in (build 1) runs.
// (b) renderer: an installed build 3 whose renderer never reaches "game ready" (dist/game.js throws)
//     -> launches 1 and 2 boot it, launch 3 marks it bad and runs the built-in.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const core = require('../../../electron/update-core.cjs');
const { signDir } = require('../../../scripts/update-sign.cjs');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..');
const T = path.join(ROOT, 'scratch', 'upd-test');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const KEY = path.join(T, 'test-key.pem'), PUB = path.join(T, 'test-key.pub.pem');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readLog = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

function installBroken(updDir, kind) {
  fs.rmSync(updDir, { recursive: true, force: true });
  const app = path.join(updDir, '3', 'app');
  for (const rel of ['electron', 'dist', 'assets', 'index.html', 'package.json']) {
    fs.cpSync(path.join(ROOT, rel), path.join(app, rel), { recursive: true, filter: (s) => !s.endsWith('.map') && !s.endsWith('build-info.json') });
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(app, 'electron', 'build-info.json'), JSON.stringify({ build: 3, version: pkg.version, electron: pkg.build.electronVersion, commit: 'crash-' + kind }));
  if (kind === 'mainthrow') fs.writeFileSync(path.join(app, 'electron', 'main.cjs'), "throw new Error('deliberately broken main.cjs (crash test)');\n");
  else fs.writeFileSync(path.join(app, 'dist', 'game.js'), "throw new Error('deliberately broken renderer (crash test)');\n");
  signDir({ dir: app, outPath: path.join(updDir, '3', core.MANIFEST_FILE), keyPath: KEY, requireEmbedded: false });
  fs.writeFileSync(path.join(updDir, 'current.json'), JSON.stringify({ format: 1, build: 3, prev: 0, launches: 0, bad: [] }));
}

async function run(updDir, secs) {
  const p = spawn(ELECTRON, ['.', '--updTest', '--updPubKey=' + PUB, '--fakeBuild=1', '--updatesDir=' + updDir, '--instance=updC',
    '--noAttract', '--quality=low', '--width=960', '--height=540', '--timeout=' + secs], { cwd: ROOT, stdio: 'ignore', windowsHide: true });
  await new Promise((r) => p.on('exit', r));
}

async function waitPidsGone(log) {
  const pids = [...new Set([...readLog(log).matchAll(/pid(\d+)/g)].map((m) => +m[1]))];
  for (let i = 0; i < 60; i++) {
    if (!pids.some((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } })) return;
    await sleep(1000);
  }
}

if (!fs.existsSync(KEY)) { console.error('run src/update/test/e2e.mjs first (creates the test key)'); process.exit(2); }
const results = [];

{ // (a) main.cjs throws
  const upd = path.join(T, 'crash-main');
  installBroken(upd, 'mainthrow');
  await run(upd, 15);       // first process: bootstrap fails -> marks bad -> app.relaunch()
  await sleep(2000);
  const log = path.join(upd, 'updater.log');
  await waitPidsGone(log);  // the relaunched (built-in) process ends on its own --timeout
  const txt = readLog(log);
  const cur = JSON.parse(readLog(path.join(upd, 'current.json')) || '{}');
  const pass = /installed build 3 failed to start/.test(txt) && /started: build 1 \(built-in\)/.test(txt) && /game ready: build 1/.test(txt) && (cur.bad || []).includes(3) && cur.build === 0;
  results.push(['mainthrow', pass]);
  console.log(`\n== mainthrow: ${pass ? 'PASS' : 'FAIL'}  current.json=${JSON.stringify(cur)}`);
  console.log(txt.split('\n').filter((l) => /boot|started|marked bad|ready|failed/.test(l)).map((l) => '  ' + l.replace(/^\S+ /, '').slice(0, 160)).join('\n'));
}

{ // (b) renderer never gets ready
  const upd = path.join(T, 'crash-renderer');
  installBroken(upd, 'renderer');
  const launches = [];
  for (let i = 1; i <= 3; i++) {
    await run(upd, 12);
    launches.push(JSON.parse(readLog(path.join(upd, 'current.json'))));
  }
  const txt = readLog(path.join(upd, 'updater.log'));
  const boots = (txt.match(/boot: starting installed build 3/g) || []).length;
  const last = launches[2];
  const pass = boots === 2 && /2 launches in a row never reached "game ready"/.test(txt) && /game ready: build 1/.test(txt) && last.bad.includes(3) && last.build === 0;
  results.push(['renderer', pass]);
  console.log(`\n== renderer: ${pass ? 'PASS' : 'FAIL'}  boots of build 3: ${boots}; current.json after each launch: ${launches.map((c) => `{build:${c.build},launches:${c.launches},bad:[${c.bad}]}`).join(' ')}`);
  console.log(txt.split('\n').filter((l) => /boot|started|marked bad|ready|rejected/.test(l)).map((l) => '  ' + l.replace(/^\S+ /, '').slice(0, 160)).join('\n'));
}

console.log('\n' + results.map(([n, p]) => `${p ? 'PASS' : 'FAIL'}  ${n}`).join('\n'));
process.exitCode = results.every(([, p]) => p) ? 0 : 1;
