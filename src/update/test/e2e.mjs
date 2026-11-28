// End-to-end auto-update test with two REAL Electron instances (LAN path). Run from the repo root after `node build.mjs`:
//   node src/update/test/e2e.mjs [happy|tamper|badsig|forged|all]      (default: all)
//
// Fixture (scratch/upd-test, git-ignored): a TEST Ed25519 key (never the release key), and "build 2" = a copy of this
// checkout's app files with a changed dist/game.js + index.html, stamped build 2 and signed with the test key.
//   A = `electron scratch/upd-test/srv/app` (runs build 2 from its own files, hosts a room, serves the update)
//   B = `electron .` with --fakeBuild=1 (joins A's room code over LAN, downloads, verifies, installs into its own test updates dir,
//       relaunches itself, boots build 2 from the updates dir and rejoins the room by code)
// Both: --updTest (enable the updater in a dev run), --updPubKey (trust the test key; dev only), --updatesDir (scratch),
// muted + off-screen + unfocusable (test flags), low quality, small window, hard --timeout. Max 2 instances at a time.
// Rejection modes run A with --updEvil=tamper|badsig|forged and assert that B installs nothing and never restarts.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const core = require('../../../electron/update-core.cjs');
const { signDir } = require('../../../scripts/update-sign.cjs');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..');
const T = path.join(ROOT, 'scratch', 'upd-test');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const KEY = path.join(T, 'test-key.pem'), PUB = path.join(T, 'test-key.pub.pem');
const SRV = path.join(T, 'srv'), SRV_APP = path.join(SRV, 'app');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeFixture() {
  fs.mkdirSync(T, { recursive: true });
  if (!fs.existsSync(KEY)) {
    const k = core.generateKeyPair();
    fs.writeFileSync(KEY, k.privatePem); fs.writeFileSync(PUB, k.publicPem);
  }
  fs.rmSync(SRV, { recursive: true, force: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const rel of ['electron', 'dist', 'assets', 'index.html', 'package.json']) {
    fs.cpSync(path.join(ROOT, rel), path.join(SRV_APP, rel), { recursive: true, filter: (s) => !s.endsWith('.map') && !s.endsWith('build-info.json') });
  }
  fs.writeFileSync(path.join(SRV_APP, 'electron', 'build-info.json'), JSON.stringify({ build: 2, version: pkg.version, electron: pkg.build.electronVersion, commit: 'e2e' }));
  fs.appendFileSync(path.join(SRV_APP, 'dist', 'game.js'), '\n// e2e fixture: build 2\n');
  fs.writeFileSync(path.join(SRV_APP, 'index.html'), fs.readFileSync(path.join(SRV_APP, 'index.html'), 'utf8').replace('</body>', '<!-- e2e build 2 --></body>'));
  signDir({ dir: SRV_APP, outPath: path.join(SRV, core.MANIFEST_FILE), keyPath: KEY, requireEmbedded: false });
}

function launch(name, appDir, extra, logDir) {
  const out = fs.openSync(path.join(logDir, name + '.out.txt'), 'w');
  const args = [appDir, '--updTest', '--updPubKey=' + PUB, '--quality=low', '--width=960', '--height=540', '--noAttract', ...extra];
  const p = spawn(ELECTRON, args, { cwd: ROOT, stdio: ['ignore', out, out], windowsHide: true });
  p.on('exit', (code) => { p.exited = true; p.code = code; });
  return p;
}

const readLog = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const roomOf = (txt) => (/\[net\] ROOM ([A-Z0-9]{5})/.exec(txt) || [])[1];

async function scenario(mode) {
  const dir = path.join(T, 'run-' + mode);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const updA = path.join(dir, 'updates-A'), updB = path.join(dir, 'updates-B');
  const evil = mode === 'happy' ? [] : ['--updEvil=' + mode];
  const A = launch('A', SRV_APP, ['--instance=updA', '--name=Alice', '--host', '--updatesDir=' + updA, '--timeout=110', ...evil], dir);
  // wait for A's room code
  let room = null;
  for (let i = 0; i < 60 && !room; i++) { await sleep(1000); room = roomOf(readLog(path.join(dir, 'A.out.txt'))); }
  if (!room) { A.kill(); return { mode, pass: false, why: 'A never hosted a room' }; }
  // join A's room by its exact code ('lan' would pick whatever LAN room is found first, e.g. another test session)
  const B = launch('B', '.', ['--instance=updB', '--name=Bob', '--join=' + room, '--fakeBuild=1', '--updatesDir=' + updB, '--timeout=' + (mode === 'happy' ? 80 : 45)], dir);
  const bLog = path.join(updB, 'updater.log');
  const t0 = Date.now();
  let res = null;
  while (Date.now() - t0 < 100000) {
    await sleep(1000);
    const log = readLog(bLog);
    if (mode === 'happy') {
      if (/game ready: build 2 \(installed override/.test(log) && /rejoined room/.test(log)) { res = { pass: true }; break; }
      if (B.exited && !/relaunching into build 2/.test(log)) { res = { pass: false, why: 'B exited without relaunching (code ' + B.code + ')' }; break; }
    } else {
      const rejected = mode === 'tamper' ? /REJECTED data from Alice/.test(log) : /IGNORING Alice: its update is not validly signed/.test(log);
      if (rejected && Date.now() - t0 > 20000) { res = { pass: !/installed build|relaunching/.test(log), why: 'rejected' }; break; }
      if (B.exited) { res = { pass: false, why: 'B exited before rejecting (code ' + B.code + ')' }; break; }
    }
  }
  if (!res) res = { pass: false, why: 'timeout waiting for B' };
  try { A.kill(); } catch {}
  try { if (!B.exited) B.kill(); } catch {}
  // the relaunched B is detached from us: it ends on its own --timeout; wait for its pid to go away
  const pids = [...new Set([...readLog(bLog).matchAll(/pid(\d+)/g)].map((m) => +m[1]))];
  for (let i = 0; i < 90; i++) {
    const alive = pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    if (!alive.length) break;
    if (i === 60) for (const pid of alive) { try { process.kill(pid); } catch {} }
    await sleep(1000);
  }
  const log = readLog(bLog);
  console.log(`\n===== ${mode}: ${res.pass ? 'PASS' : 'FAIL'} ${res.why || ''}  (room ${room})`);
  console.log(log.split('\n').filter((l) => /boot:|started:|self-check|install|download|REJECTED|IGNORING|verified|relaunch|ready|rejoin|renderer up|refused|newer build/.test(l)).map((l) => '  ' + l.replace(/^\S+ /, '')).join('\n'));
  if (mode === 'happy' && res.pass) {
    const cur = JSON.parse(readLog(path.join(updB, 'current.json')));
    const why = core.verifyAppDir(path.join(updB, '2', 'app'), JSON.parse(JSON.parse(readLog(path.join(updB, '2', core.MANIFEST_FILE))).manifest));
    console.log(`  current.json: ${JSON.stringify(cur)}; installed files re-verified: ${why || 'OK'}`);
    if (why || cur.build !== 2 || cur.launches !== 0) res.pass = false;
  }
  return { mode, ...res };
}

const which = process.argv[2] || 'all';
const modes = which === 'all' ? ['happy', 'tamper', 'badsig', 'forged'] : [which];
makeFixture();
const results = [];
for (const m of modes) results.push(await scenario(m));
console.log('\n' + results.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${r.mode}  ${r.why || ''}`).join('\n'));
process.exitCode = results.every((r) => r.pass) ? 0 : 1;
