// Packaged-flow test (after scripts/release.ps1 in THIS checkout): the real portable release/Wreckopolis.exe (build N,
// real key) boots an installed update, updates itself again from a peer, and relaunches THROUGH THE PORTABLE LAUNCHER.
//   node src/update/test/packaged.mjs
// Fixture builds N+1 and N+2 = the packed app.asar's files with THIS checkout's electron/*.cjs and a fresh prod bundle
// (so a release built before a code fix can still exercise the fixed code), stamped N+1 / N+2 and signed with the REAL
// key (%APPDATA%\Wreckopolis-dev\update-signing-key.pem) — a packaged exe trusts nothing else.
//   B = release/Wreckopolis.exe (portable) with N+1 pre-installed in its scratch updates dir
//       -> built-in bootstrap boots N+1 -> sees N+2 at A -> downloads, verifies, installs -> relaunches via
//          PORTABLE_EXECUTABLE_FILE -> the portable exe's bootstrap boots N+2 -> rejoins the room.
//   A = dev Electron run of the N+2 directory (serves it; dev runs trust the embedded release key by default).
// Everything real-signed is deleted at the end. Never touches the real updates dir. Max 2 instances.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const core = require('../../../electron/update-core.cjs');
const { signDir, defaultKeyPath } = require('../../../scripts/update-sign.cjs');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..');
const T = path.join(ROOT, 'scratch', 'upd-test', 'packaged');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const EXE = path.join(ROOT, 'release', 'Wreckopolis.exe');
const RES = path.join(ROOT, 'release', 'win-unpacked', 'resources');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readLog = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

const signed = JSON.parse(fs.readFileSync(path.join(RES, core.MANIFEST_FILE), 'utf8'));
const v = core.verifySigned(signed, core.trustedKeys());
if (!v.ok) { console.error('release manifest invalid: ' + v.reason); process.exit(1); }
const N = v.manifest.build;
console.log(`release build ${N}: ${v.manifest.files.length} files, manifest verifies with the embedded key`);

fs.rmSync(T, { recursive: true, force: true });
fs.mkdirSync(T, { recursive: true });
// fresh prod bundle of this checkout, then restore the dev bundle
execFileSync(process.execPath, ['build.mjs', '--prod'], { cwd: ROOT, stdio: 'ignore' });
const prodGame = fs.readFileSync(path.join(ROOT, 'dist', 'game.js'));
execFileSync(process.execPath, ['build.mjs'], { cwd: ROOT, stdio: 'ignore' });
const asarFiles = core.readAsar(path.join(RES, 'app.asar'));

function makeBuild(build, dir) {
  const app = path.join(dir, 'app');
  for (const e of asarFiles) {
    const out = path.join(app, ...e.path.split('/'));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, e.read());
  }
  for (const f of fs.readdirSync(path.join(ROOT, 'electron'))) if (f.endsWith('.cjs')) fs.copyFileSync(path.join(ROOT, 'electron', f), path.join(app, 'electron', f));
  fs.writeFileSync(path.join(app, 'dist', 'game.js'), Buffer.concat([prodGame, Buffer.from(`\n// packaged-flow test build ${build}\n`)]));
  const bi = JSON.parse(fs.readFileSync(path.join(app, 'electron', 'build-info.json'), 'utf8'));
  fs.writeFileSync(path.join(app, 'electron', 'build-info.json'), JSON.stringify({ ...bi, build, commit: bi.commit + '-pkgtest' }));
  signDir({ dir: app, outPath: path.join(dir, core.MANIFEST_FILE), keyPath: defaultKeyPath(), requireEmbedded: true });
  return app;
}

const updA = path.join(T, 'updates-A'), updB = path.join(T, 'updates-B');
const SRV = path.join(T, 'srv');
const APP2 = makeBuild(N + 2, SRV);
makeBuild(N + 1, path.join(updB, String(N + 1)));
fs.writeFileSync(path.join(updB, 'current.json'), JSON.stringify({ format: 1, build: N + 1, prev: 0, launches: 0, bad: [] }));

const common = ['--quality=low', '--width=960', '--height=540', '--noAttract'];
const outA = fs.openSync(path.join(T, 'A.out.txt'), 'w');
const A = spawn(ELECTRON, [APP2, '--updTest', '--instance=updA', '--name=Alice', '--host', '--updatesDir=' + updA, '--timeout=170', ...common], { cwd: ROOT, stdio: ['ignore', outA, outA], windowsHide: true });
let room = null;
for (let i = 0; i < 60 && !room; i++) { await sleep(1000); room = (/\[net\] ROOM ([A-Z0-9]{5})/.exec(readLog(path.join(T, 'A.out.txt'))) || [])[1]; }
if (!room) { A.kill(); console.error('A never hosted'); process.exit(1); }
console.log(`A (dev, build ${N + 2}) hosts room ${room}; starting the portable exe (built-in ${N}, ${N + 1} installed)`);
spawn(EXE, ['--instance=updP', '--name=Porty', '--join=' + room, '--updatesDir=' + updB, '--timeout=120', ...common], { cwd: path.dirname(EXE), stdio: 'ignore', windowsHide: true });
const bLog = path.join(updB, 'updater.log');
let pass = false;
const t0 = Date.now();
while (Date.now() - t0 < 170000) {
  await sleep(1500);
  const log = readLog(bLog);
  if (new RegExp(`game ready: build ${N + 2} \\(installed override`).test(log) && /rejoined room/.test(log)) { pass = true; break; }
}
const log = readLog(bLog);
const relaunchViaPortable = new RegExp(`relaunching into build ${N + 2}: ${EXE.replace(/[\\.]/g, '\\$&')}`, 'i').test(log);
pass = pass && relaunchViaPortable;
console.log(`\n== packaged: ${pass ? 'PASS' : 'FAIL'} (relaunch via portable exe: ${relaunchViaPortable})`);
console.log(log.split('\n').filter((l) => /boot:|started:|self-check|install|download|verified|relaunch|ready|rejoin|newer build|refused|failed/.test(l)).map((l) => '  ' + l.replace(/^\S+ /, '').slice(0, 230)).join('\n'));
try { A.kill(); } catch {}
const pids = [...new Set([...log.matchAll(/pid(\d+)/g)].map((m) => +m[1]))];
for (let i = 0; i < 40; i++) {
  const alive = pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
  if (!alive.length) break;
  if (i === 5) for (const pid of alive) { try { process.kill(pid); } catch {} }
  await sleep(1000);
}
await sleep(3000);
// real-key-signed test artifacts must not linger
fs.rmSync(SRV, { recursive: true, force: true });
for (const d of [updA, updB]) for (const n of fs.existsSync(d) ? fs.readdirSync(d) : []) if (n !== 'updater.log') fs.rmSync(path.join(d, n), { recursive: true, force: true });
console.log('cleaned up real-signed test artifacts (logs kept in ' + T + ')');
process.exitCode = pass ? 0 : 1;
