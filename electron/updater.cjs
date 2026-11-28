'use strict';
// Auto-update, Electron MAIN-process side (see docs/handoff/FIX-AUTOUPDATE.md). The renderer runs the peer protocol
// (src/update/*) over the game mesh and calls in here over IPC for everything that touches disk or crypto.
//
//   bootstrap()  very first thing in electron/main.cjs: if the shared updates dir holds a VERIFIED newer build (signature +
//                every file hash + same Electron + newer than the built-in + not marked bad), require() its
//                electron/main.cjs instead of continuing with the built-in one. Crash safety via a launch counter.
//   init()       IPC: upd:info / manifest / read (serve chunks) / begin / chunk / file-done / finish (install) /
//                ready (game reached its menu -> reset the crash counter) / relaunch / log.
//
// Contract with older/newer builds (the bootstrap that runs is ALWAYS the one in the exe the player has):
//   global.__wreckUpdateBoot = {v:1, builtinRoot, builtinBuild, updatesDir, override:{build, dir, appRoot, main}|null}
//   + the updates dir layout of electron/update-store.cjs. Keep both backwards compatible.
//
// Flags: --updatesDir=<dir> (any build)  ·  dev only (!app.isPackaged): --updTest (enable the updater in a dev run),
//   --fakeBuild=N (pretend the built-in is build N), --updPubKey=<pem> (also trust a TEST key), --updEvil=tamper|badsig|forged
//   (misbehave as a server, for rejection tests), --updNoOverride (never boot an installed build).
// Any automated-test flag (or a dev run) never touches %APPDATA%\Wreckopolis\updates: dev -> <repo>/scratch/updates-test,
// packaged test runs -> %TEMP%\wreckopolis-updates-test.
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const core = require('./update-core.cjs');
const { UpdateStore } = require('./update-store.cjs');

const APP_ROOT = path.resolve(__dirname, '..');
const BOOT_KEY = '__wreckUpdateBoot';
// same as main.cjs TEST_FLAGS + the updater's own test flags (any of them = automated run: never the real updates dir)
const TEST_FLAGS = ['timeout', 'exitAfter', 'quick', 'dev', 'menuShot', 'uiTest', 'uiSweep', 'shot', 'shots', 'autodrive', 'host', 'join',
  'autostart', 'audioTest', 'instance', 'updTest', 'fakeBuild', 'updPubKey', 'updEvil'];

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    if (typeof a !== 'string' || !a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq === -1) out[a.slice(2)] = true; else out[a.slice(2, eq)] = a.slice(eq + 1);
  }
  return out;
}

const isTestRun = (args) => TEST_FLAGS.some((k) => args[k] !== undefined);
const updaterEnabled = (app, args) => app.isPackaged || !!args.updTest;

function resolveUpdatesDir(app, args, boot) {
  if (typeof args.updatesDir === 'string' && args.updatesDir) return path.resolve(args.updatesDir);
  if (boot && boot.updatesDir) return boot.updatesDir;
  if (!app.isPackaged) return path.join((boot && boot.builtinRoot) || APP_ROOT, 'scratch', 'updates-test');
  if (isTestRun(args)) return path.join(app.getPath('temp'), 'wreckopolis-updates-test');
  return path.join(app.getPath('appData'), 'Wreckopolis', 'updates');
}

function builtinBuildOf(app, args) {
  const info = core.readBuildInfo(APP_ROOT);
  if (!app.isPackaged && args.fakeBuild !== undefined) { const n = parseInt(args.fakeBuild, 10); if (Number.isSafeInteger(n) && n >= 0) return n; }
  return info.build;
}

function loadKeys(app, args) {
  const extra = [];
  if (!app.isPackaged && typeof args.updPubKey === 'string') {
    try { extra.push(fs.readFileSync(path.resolve(args.updPubKey), 'utf8')); } catch (e) { console.error('[upd] test key unreadable', e.message); }
  }
  return core.trustedKeys(extra);
}

// ------------------------------------------------------------------------------------------------- logging
let logFile = null;
function setLogDir(dir) { logFile = dir ? path.join(dir, 'updater.log') : null; }
function log(line) {
  const s = `[upd] ${line}`;
  try { process.stdout.write(s + '\n'); } catch {}
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    try { if (fs.statSync(logFile).size > 512 * 1024) fs.renameSync(logFile, logFile + '.1'); } catch {}
    fs.appendFileSync(logFile, `${new Date().toISOString()} pid${process.pid} ${line}\n`);
  } catch {}
}

// ------------------------------------------------------------------------------------------------- bootstrap
/** @returns {boolean} true = an installed override build took over (the caller must stop running its own code). */
function bootstrap() {
  if (global[BOOT_KEY]) return false; // we are the override's main.cjs (the built-in bootstrap already ran)
  const boot = global[BOOT_KEY] = { v: 1, builtinRoot: APP_ROOT, builtinBuild: 0, updatesDir: null, override: null };
  let store = null, sel = null, app = null;
  try {
    app = require('electron').app;
    const args = parseArgs(process.argv.slice(1));
    boot.builtinBuild = builtinBuildOf(app, args);
    boot.updatesDir = resolveUpdatesDir(app, args, null);
    if (!updaterEnabled(app, args) || args.updNoOverride) return false;
    if (!fs.existsSync(path.join(boot.updatesDir, 'current.json'))) return false; // fast path: nothing installed
    setLogDir(boot.updatesDir);
    store = new UpdateStore({ dir: boot.updatesDir, keys: loadKeys(app, args), electron: process.versions.electron, log });
    sel = store.selectOverride(boot.builtinBuild);
    if (!sel) return false;
    boot.override = sel;
    log(`boot: starting installed build ${sel.build} (built-in is ${boot.builtinBuild})`);
    require(sel.main);
    return true;
  } catch (e) {
    log('boot: ' + (sel ? `installed build ${sel.build} failed to start: ` : 'error: ') + (e && e.stack || e));
    boot.override = null;
    if (sel && store) {
      try { store.markBad(sel.build, 'main process threw while loading'); } catch {}
      // the override may have half-initialized the app (handlers, windows): restart clean -> built-in (build is bad now)
      try { app.relaunch(); app.exit(0); return true; } catch {}
    }
    return false;
  }
}

// ------------------------------------------------------------------------------------------------- runtime
let state = null;

function init({ app, ipcMain }) {
  if (state) return state;
  const args = parseArgs(process.argv.slice(1));
  let boot = global[BOOT_KEY];
  if (!boot) boot = global[BOOT_KEY] = { v: 1, builtinRoot: APP_ROOT, builtinBuild: builtinBuildOf(app, args), updatesDir: null, override: null };
  const runningOverride = !!(boot.override && path.resolve(boot.override.appRoot || '') === APP_ROOT);
  const own = core.readBuildInfo(APP_ROOT);
  // NB: build numbers are 12 digits (yyyyMMddHHmm) — never coerce them with `| 0` (32-bit)
  const runningBuild = runningOverride ? own.build : (Number.isSafeInteger(boot.builtinBuild) ? boot.builtinBuild : 0);
  const updatesDir = resolveUpdatesDir(app, args, boot);
  const enabled = updaterEnabled(app, args);
  if (enabled) setLogDir(updatesDir);
  const keys = loadKeys(app, args);
  const store = new UpdateStore({ dir: updatesDir, keys, electron: process.versions.electron, log });
  const evil = !app.isPackaged && typeof args.updEvil === 'string' ? args.updEvil : null;
  state = { enabled, runningBuild, runningOverride, version: own.version || app.getVersion(), canServe: false, selfCheck: 'pending', running: null, store, updatesDir, evil, args };
  if (enabled) log(`started: build ${runningBuild} (${runningOverride ? 'installed override' : 'built-in'}), electron ${process.versions.electron}, updates dir ${updatesDir}${evil ? ', EVIL=' + evil : ''}`);

  // self-check after startup: our own signed manifest + every file hash -> only then do we serve ourselves to peers
  if (enabled) setTimeout(() => { try { selfCheck(keys); } catch (e) { state.selfCheck = 'error: ' + e.message; } log('self-check: ' + state.selfCheck); }, 1500);
  // housekeeping: installed builds that are not newer than what runs (e.g. the player unzipped a newer full release)
  // are dead weight; keep the pointer targets that are still newer + the override we run from
  if (enabled) setTimeout(() => {
    try {
      const cur = store.readCurrent();
      const keep = [runningOverride ? runningBuild : 0, ...(cur ? [cur.build, cur.prev] : [])].filter((b) => b && (b > runningBuild || (runningOverride && b === runningBuild)));
      if (cur || store.installedBuilds().length) store.prune(keep);
    } catch (e) { log('prune failed: ' + e.message); }
  }, 20000);

  ipcMain.on('upd:info', (e) => { try { e.returnValue = info(); } catch (err) { e.returnValue = { enabled: false, error: String(err) }; } });
  ipcMain.handle('upd:manifest', (_e, b) => serveManifest(b));
  ipcMain.handle('upd:read', (_e, q) => serveChunk(q));
  ipcMain.handle('upd:begin', (_e, q) => {
    if (!enabled) return { ok: false, reason: 'updater disabled' };
    const installed = store.installedBuilds().map((b) => path.join(store.buildDir(b), 'app'));
    const r = store.begin(q && q.signed, { runningBuild, localRoots: [APP_ROOT, ...installed] });
    if (!r.ok) log(`begin refused: ${r.reason}`);
    return r;
  });
  ipcMain.handle('upd:chunk', (_e, q) => (enabled && q ? store.writeChunk(q.b, q.f, q.o, q.n, q.data) : { ok: false, reason: 'disabled' }));
  ipcMain.handle('upd:file-done', (_e, q) => (enabled && q ? store.fileDone(q.b, q.f) : { ok: false, reason: 'disabled' }));
  ipcMain.handle('upd:abort', (_e, q) => { if (q) store.abort(q.b); return { ok: true }; });
  ipcMain.handle('upd:finish', (_e, q) => {
    if (!enabled || !q) return { ok: false, reason: 'disabled' };
    const r = store.finish(q.b, { runningBuild, runningOverride });
    if (!r.ok) log(`finish failed: ${r.reason}`);
    return r;
  });
  ipcMain.on('upd:ready', () => {
    if (state.ready) return;
    state.ready = true;
    if (runningOverride) { try { store.markReady(runningBuild); } catch {} }
    if (enabled) log(`game ready: build ${runningBuild}${runningOverride ? ' (installed override, crash counter reset)' : ''}`);
  });
  ipcMain.on('upd:can-relaunch', (e) => { try { e.returnValue = canRelaunch(); } catch { e.returnValue = false; } });
  ipcMain.on('upd:relaunch', (_e, o) => relaunch(app, o || {}));
  ipcMain.on('upd:log', (_e, line) => { if (enabled) log('[r] ' + String(line).slice(0, 600)); });
  return state;
}

function selfCheck(keys) {
  const mf = path.join(path.dirname(APP_ROOT), core.MANIFEST_FILE);
  let signed;
  try { signed = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { state.selfCheck = 'no signed manifest (dev/unsigned build): not serving'; return; }
  const v = core.verifySigned(signed, keys);
  if (!v.ok) { state.selfCheck = 'own manifest invalid: ' + v.reason; return; }
  if (v.manifest.build !== state.runningBuild) { state.selfCheck = `own manifest is build ${v.manifest.build}, we run ${state.runningBuild}`; return; }
  if (v.manifest.electron !== process.versions.electron) { state.selfCheck = 'own manifest electron mismatch'; return; }
  const why = core.verifyAppDir(APP_ROOT, v.manifest, fs); // Electron's fs reads inside app.asar
  if (why) { state.selfCheck = 'own files differ from manifest: ' + why; return; }
  state.running = { build: state.runningBuild, signed, manifest: v.manifest, root: APP_ROOT };
  state.canServe = true;
  state.selfCheck = `ok, serving build ${state.runningBuild} (${v.manifest.files.length} files)`;
}

function pendingBuild() {
  const cur = state.store.readCurrent();
  if (!cur || !(cur.build > state.runningBuild) || cur.bad.includes(cur.build)) return 0;
  return state.store.installedForServing(cur.build) ? cur.build : 0;
}

function info() {
  const s = state;
  const out = {
    enabled: s.enabled, build: s.runningBuild, version: s.version, electron: process.versions.electron, override: s.runningOverride,
    canServe: s.canServe, selfCheck: s.selfCheck, have: s.enabled ? pendingBuild() : 0, bad: s.enabled ? s.store.badBuilds() : [], updatesDir: s.updatesDir,
  };
  if (s.evil) { out.evil = s.evil; if (s.evil === 'forged') out.advertise = 999999999999; } // dev-only rejection tests
  return out;
}

/** Would a relaunch boot a newer build? (asked synchronously before the renderer leaves its room) */
function canRelaunch() { return !!(state.enabled && pendingBuild() && !state.args.updNoOverride); }

function sourceFor(b) {
  if (!Number.isSafeInteger(b) || b <= 0) return null;
  if (state.canServe && state.running && b === state.runningBuild) return state.running;
  return state.store.installedForServing(b);
}

function serveManifest(b) {
  if (!state.enabled) return null;
  if (state.evil === 'forged' && b === 999999999999) return forgedManifest();
  const src = sourceFor(b);
  if (!src) return null;
  if (state.evil === 'badsig') {
    // same signature, edited content (the build number) -> must fail verification on the client
    return { manifest: src.signed.manifest.replace(`"build":${b}`, `"build":${b + 1}`), sig: src.signed.sig };
  }
  return { manifest: src.signed.manifest, sig: src.signed.sig };
}

/** --updEvil=forged: a newer build signed with a random key (what an attacker without the private key could do). */
function forgedManifest() {
  const src = state.running || null;
  const files = src ? src.manifest.files : [{ path: 'electron/main.cjs', size: 1, sha256: '0'.repeat(64) }, { path: 'electron/build-info.json', size: 1, sha256: '0'.repeat(64) }, { path: 'index.html', size: 1, sha256: '0'.repeat(64) }, { path: 'package.json', size: 1, sha256: '0'.repeat(64) }];
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const signed = core.signManifest({ build: 999999999999, version: 'evil', electron: process.versions.electron, files }, privateKey);
  return { manifest: signed.manifest, sig: signed.sig };
}

// whole-file cache (served files are small: a few MB) + compressed chunk cache, both bounded
const fileCache = new Map();
const chunkCache = new Map();
let fileCacheBytes = 0, chunkCacheBytes = 0, cacheTimer = null;
function touchCaches() {
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => { fileCache.clear(); chunkCache.clear(); fileCacheBytes = 0; chunkCacheBytes = 0; }, 120000);
}

async function fileBuffer(src, f, fi) {
  const key = src.build + '|' + fi;
  let buf = fileCache.get(key);
  if (buf) return buf;
  buf = await fs.promises.readFile(core.safeJoin(src.root, f.path));
  // never knowingly serve bytes that don't match the signed manifest
  if (buf.length !== f.size || core.sha256(buf) !== f.sha256) { log(`not serving ${f.path} of build ${src.build}: local copy does not match its manifest`); return null; }
  fileCache.set(key, buf); fileCacheBytes += buf.length;
  while (fileCacheBytes > 64 * 1024 * 1024 && fileCache.size > 1) { const [k, v] = fileCache.entries().next().value; fileCache.delete(k); fileCacheBytes -= v.length; }
  return buf;
}

async function serveChunk(q) {
  try {
    if (!state.enabled || !q) return null;
    const { b, f, o, n } = q;
    if (![b, f, o, n].every((x) => Number.isSafeInteger(x) && x >= 0) || n === 0 || n > core.MAX_CHUNK) return null;
    const src = sourceFor(b);
    const file = src && src.manifest.files[f];
    if (!file || o + n > file.size) return null;
    touchCaches();
    const ck = `${b}|${f}|${o}|${n}`;
    let out = chunkCache.get(ck);
    if (!out) {
      const buf = await fileBuffer(src, file, f);
      if (!buf) return null;
      let slice = buf.subarray(o, o + n);
      if (state.evil === 'tamper' && f === src.manifest.files.findIndex((x) => x.path === 'index.html')) { slice = Buffer.from(slice); slice[0] ^= 0x20; }
      out = await new Promise((res, rej) => zlib.deflateRaw(slice, { level: 6 }, (e, r) => (e ? rej(e) : res(r))));
      if (state.evil !== 'tamper') {
        chunkCache.set(ck, out); chunkCacheBytes += out.length;
        while (chunkCacheBytes > 32 * 1024 * 1024 && chunkCache.size > 1) { const [k, v] = chunkCache.entries().next().value; chunkCache.delete(k); chunkCacheBytes -= v.length; }
      }
    }
    return out;
  } catch (e) { log('serve error: ' + (e && e.message)); return null; }
}

function relaunch(app, { rejoin } = {}) {
  const pend = pendingBuild();
  if (!pend) { log('relaunch requested but no verified newer build is installed: ignored'); return; }
  if (state.args.updNoOverride) { log('relaunch skipped: --updNoOverride would boot the same build again'); return; }
  const code = typeof rejoin === 'string' && /^[A-Z0-9]{4,8}$/.test(rejoin) ? rejoin : null;
  // "rejoin this room" supersedes startup host/join instructions (test runs); everything else is kept as-is
  const drop = code ? /^--(upd(Rejoin|Relaunched)|host|join|autostart|autoevent)(=|$)/ : /^--upd(Rejoin|Relaunched)(=|$)/;
  const keep = process.argv.slice(1).filter((a) => !drop.test(a));
  if (code) keep.push('--updRejoin=' + code);
  keep.push('--updRelaunched');
  const execPath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  log(`relaunching into build ${pend}: ${execPath} ${keep.join(' ')}`);
  try { app.releaseSingleInstanceLock(); } catch {}
  try { app.relaunch({ execPath, args: keep }); } catch (e) { log('relaunch failed: ' + e.message); return; }
  app.exit(0);
}

module.exports = { bootstrap, init, parseArgs, resolveUpdatesDir, isTestRun, APP_ROOT };
