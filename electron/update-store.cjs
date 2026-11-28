'use strict';
// Update store (pure Node, no Electron): the SHARED on-disk updates dir, install sessions, boot selection, crash safety.
//
// Layout v1 — the built-in bootstrap of every shipped exe reads this, so NEVER change it incompatibly:
//   <dir>/current.json                    {format:1, build, prev, launches, bad:[builds], at}
//   <dir>/<build>/update-manifest.json    the signed manifest {format, manifest:"<signed json string>", sig}
//   <dir>/<build>/app/...                 the app files (electron/**, dist/**, index.html, assets/**, package.json)
//   <dir>/<build>.partial/...             a download in progress (same layout); renamed to <build> once fully verified
//   <dir>/updater.log                     diagnostics (all processes append)
// Real game: %APPDATA%\Wreckopolis\updates (shared by every instance/copy). Tests: --updatesDir / scratch dir.
//
// Crash safety: selectOverride() bumps current.launches before booting an override; the renderer reports "game ready"
// (markReady) which resets it. MAX_FAILED_LAUNCHES launches that never got ready -> the build is marked bad and the
// previous override (or the built-in app) is used instead. A build that fails verification is deleted (not marked
// bad: a clean re-download of it is fine).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const core = require('./update-core.cjs');

const MAX_FAILED_LAUNCHES = 2;
const PARTIAL_MAX_AGE_MS = 6 * 3600 * 1000;

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); return true; } catch { return false; } }

class UpdateStore {
  /**
   * @param {{dir:string, keys:any[], electron:string, log?:(s:string)=>void, fsImpl?:any}} o
   *   fsImpl: fs used to read LOCAL app roots (Electron's asar-aware fs in the main process; plain fs in tests)
   */
  constructor(o) {
    this.dir = path.resolve(o.dir);
    this.keys = o.keys || [];
    this.electron = o.electron || '';
    this.log = o.log || (() => {});
    this.fsApp = o.fsImpl || fs;
    this.sessions = new Map();     // build -> install session
    this._verified = new Map();    // build -> {signed, manifest} (signature-checked installed builds, for serving)
  }

  buildDir(build) { return path.join(this.dir, String(build)); }
  partialDir(build) { return path.join(this.dir, build + '.partial'); }
  currentPath() { return path.join(this.dir, 'current.json'); }

  // ----------------------------------------------------------------------------------------------- current.json
  readCurrent() {
    try {
      const j = JSON.parse(fs.readFileSync(this.currentPath(), 'utf8'));
      if (!j || typeof j !== 'object') return null;
      const int = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
      return {
        format: 1, build: int(j.build), prev: int(j.prev), launches: Number.isSafeInteger(j.launches) && j.launches > 0 ? j.launches : 0,
        bad: Array.isArray(j.bad) ? j.bad.filter((b) => Number.isSafeInteger(b) && b > 0).slice(-50) : [], at: String(j.at || ''),
      };
    } catch { return null; }
  }

  writeCurrent(c) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.currentPath() + '.tmp-' + process.pid;
    const out = { format: 1, build: c.build || 0, prev: c.prev || 0, launches: c.launches || 0, bad: c.bad || [], at: new Date().toISOString() };
    fs.writeFileSync(tmp, JSON.stringify(out, null, 1));
    fs.renameSync(tmp, this.currentPath());
    return out;
  }

  // ----------------------------------------------------------------------------------------------- installed builds
  /** Signature (+ optionally every file hash) of an installed build. {ok, signed, manifest, reason} */
  verifyInstalled(build, { hashes = true } = {}) {
    const dir = this.buildDir(build);
    let signed;
    try { signed = JSON.parse(fs.readFileSync(path.join(dir, core.MANIFEST_FILE), 'utf8')); } catch { return { ok: false, reason: 'no manifest' }; }
    const v = core.verifySigned(signed, this.keys);
    if (!v.ok) return { ok: false, reason: v.reason };
    if (v.manifest.build !== build) return { ok: false, reason: `manifest build ${v.manifest.build} in dir ${build}` };
    if (this.electron && v.manifest.electron !== this.electron) return { ok: false, reason: `needs Electron ${v.manifest.electron}` };
    if (hashes) {
      const why = core.verifyAppDir(path.join(dir, 'app'), v.manifest);
      if (why) return { ok: false, reason: why };
    }
    return { ok: true, signed, manifest: v.manifest };
  }

  installedBuilds() {
    try { return fs.readdirSync(this.dir).filter((n) => /^\d+$/.test(n)).map(Number).filter(Number.isSafeInteger).sort((a, b) => b - a); } catch { return []; }
  }

  /**
   * Boot-time choice (called by the built-in bootstrap, synchronously, before anything else runs).
   * @returns {{build, dir, appRoot, main}|null}  null = run the built-in app
   */
  selectOverride(builtinBuild) {
    const cur = this.readCurrent();
    if (!cur || !cur.build) return null;
    for (let i = 0; i < 3 && cur.build; i++) {
      const b = cur.build;
      if (b <= builtinBuild) { this.log(`boot: installed build ${b} is not newer than the built-in ${builtinBuild} -> built-in`); return null; }
      let reason = null, markBad = false;
      if (cur.bad.includes(b)) { reason = 'marked bad earlier'; markBad = true; }
      else if (cur.launches >= MAX_FAILED_LAUNCHES) { reason = `${cur.launches} launches in a row never reached "game ready"`; markBad = true; }
      else { const v = this.verifyInstalled(b); if (!v.ok) reason = 'verification failed: ' + v.reason; }
      if (!reason) {
        cur.launches = (cur.launches | 0) + 1;
        this.writeCurrent(cur);
        const dir = this.buildDir(b);
        return { build: b, dir, appRoot: path.join(dir, 'app'), main: path.join(dir, 'app', 'electron', 'main.cjs') };
      }
      this.log(`boot: override ${b} rejected (${reason}) -> falling back to ${cur.prev || 'the built-in app'}`);
      if (markBad && !cur.bad.includes(b)) cur.bad.push(b);
      if (!markBad) rmrf(this.buildDir(b));
      cur.build = cur.prev && cur.prev !== b ? cur.prev : 0;
      cur.prev = 0; cur.launches = 0;
      try { this.writeCurrent(cur); } catch (e) { this.log('boot: could not write current.json: ' + e.message); return null; }
    }
    return null;
  }

  /** The running override reached "game ready": reset its failed-launch counter. */
  markReady(build) {
    const cur = this.readCurrent();
    if (cur && cur.build === build && cur.launches) { cur.launches = 0; this.writeCurrent(cur); }
  }

  /** Mark a build bad (e.g. its main.cjs threw while loading) and point current.json at the fallback. */
  markBad(build, why) {
    const cur = this.readCurrent() || { build: 0, prev: 0, launches: 0, bad: [] };
    if (!cur.bad.includes(build)) cur.bad.push(build);
    if (cur.build === build) { cur.build = cur.prev && cur.prev !== build ? cur.prev : 0; cur.prev = 0; cur.launches = 0; }
    this.writeCurrent(cur);
    this.log(`build ${build} marked bad: ${why}`);
  }

  badBuilds() { return this.readCurrent()?.bad || []; }

  // ----------------------------------------------------------------------------------------------- install session
  /**
   * Start (or resume) installing a signed build received from a peer.
   * @param signed {format, manifest, sig}
   * @param o {runningBuild, localRoots:[appRoot...]}  local roots: unchanged files are copied from there, not downloaded
   * @returns {ok, reason?, signatureBad?, already?, build, need:[{i,size}], needBytes, totalBytes, name?}
   */
  begin(signed, { runningBuild = 0, localRoots = [] } = {}) {
    const v = core.verifySigned(signed, this.keys);
    if (!v.ok) return { ok: false, reason: v.reason, signatureBad: true };
    const m = v.manifest;
    const bad = this.badBuilds();
    const why = core.checkInstallable(m, { runningBuild, electron: this.electron, bad });
    if (why) return { ok: false, reason: why, build: m.build };
    const cur = this.readCurrent();
    if (cur && cur.build === m.build && this.verifyInstalled(m.build, { hashes: false }).ok) return { ok: true, already: true, build: m.build, need: [], needBytes: 0, totalBytes: 0 };
    const existing = this.sessions.get(m.build);
    if (existing && existing.manifestStr === signed.manifest) return this._needSummary(existing);
    // two copies of the game on one PC share the updates dir: only one downloads, the other waits and finds it installed
    if (!this._lock(m.build)) return { ok: false, busy: true, build: m.build, reason: `another copy of the game is downloading build ${m.build}` };
    const pdir = this.partialDir(m.build);
    const appDir = path.join(pdir, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(pdir, core.MANIFEST_FILE), JSON.stringify({ format: core.FORMAT, manifest: signed.manifest, sig: signed.sig }));
    const s = { build: m.build, m, manifestStr: signed.manifest, pdir, appDir, done: new Set(), startedAt: Date.now(), copied: 0 };
    m.files.forEach((f, i) => {
      const target = core.safeJoin(appDir, f.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // resumed download: keep files that are already complete
      try { const b = fs.readFileSync(target); if (b.length === f.size && core.sha256(b) === f.sha256) { s.done.add(i); return; } } catch { /* not there */ }
      // unchanged since a build we already have: copy locally instead of downloading
      for (const root of localRoots) {
        let b;
        try { b = this.fsApp.readFileSync(core.safeJoin(root, f.path)); } catch { continue; }
        if (b.length === f.size && core.sha256(b) === f.sha256) { fs.writeFileSync(target, b); s.done.add(i); s.copied++; return; }
      }
      fs.writeFileSync(target, Buffer.alloc(0));
      if (f.size === 0) s.done.add(i);
    });
    this.sessions.set(m.build, s);
    this.log(`install ${m.build}: ${m.files.length} files, ${s.copied} copied locally, ${m.files.length - s.done.size} to download`);
    return this._needSummary(s);
  }

  _lockPath(build) { return this.partialDir(build) + '.lock'; }

  _lock(build) {
    const lp = this._lockPath(build);
    try {
      const pid = parseInt(fs.readFileSync(lp, 'utf8'), 10);
      if (pid && pid !== process.pid) { try { process.kill(pid, 0); return false; } catch { /* owner is gone */ } }
    } catch { /* no lock */ }
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(lp, String(process.pid));
    return true;
  }

  _unlock(build) {
    const lp = this._lockPath(build);
    try { if (parseInt(fs.readFileSync(lp, 'utf8'), 10) === process.pid) fs.unlinkSync(lp); } catch {}
  }

  /** Give up an install session (keeps verified files in .partial for a later resume). */
  abort(build) { if (this.sessions.delete(build)) this._unlock(build); }

  _needSummary(s) {
    const need = [];
    let needBytes = 0, totalBytes = 0;
    s.m.files.forEach((f, i) => { totalBytes += f.size; if (!s.done.has(i)) { need.push({ i, size: f.size }); needBytes += f.size; } });
    return { ok: true, build: s.build, need, needBytes, totalBytes, version: s.m.version };
  }

  /** Write one compressed chunk (deflate-raw) at offset. Bounded: rawLen <= MAX_CHUNK and inside the file. */
  async writeChunk(build, i, offset, rawLen, data) {
    const s = this.sessions.get(build);
    if (!s) return { ok: false, reason: 'no install session' };
    const f = s.m.files[i];
    if (!f) return { ok: false, reason: 'bad file index' };
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(rawLen) || offset < 0 || rawLen <= 0 || rawLen > core.MAX_CHUNK || offset + rawLen > f.size) {
      return { ok: false, reason: 'chunk out of range' };
    }
    let raw;
    try {
      raw = await new Promise((res, rej) => zlib.inflateRaw(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { maxOutputLength: rawLen }, (e, out) => (e ? rej(e) : res(out))));
    } catch (e) { return { ok: false, reason: 'bad compressed data' }; }
    if (raw.length !== rawLen) return { ok: false, reason: 'chunk length mismatch' };
    const target = core.safeJoin(s.appDir, f.path);
    const fd = fs.openSync(target, 'r+');
    try { fs.writeSync(fd, raw, 0, raw.length, offset); } finally { fs.closeSync(fd); }
    return { ok: true };
  }

  /** All chunks of file i written: check size + sha256 (deletes the content on mismatch). */
  fileDone(build, i) {
    const s = this.sessions.get(build);
    if (!s) return { ok: false, reason: 'no install session' };
    const f = s.m.files[i];
    if (!f) return { ok: false, reason: 'bad file index' };
    const target = core.safeJoin(s.appDir, f.path);
    let b;
    try { b = fs.readFileSync(target); } catch { return { ok: false, reason: 'file missing' }; }
    if (b.length !== f.size || core.sha256(b) !== f.sha256) {
      try { fs.writeFileSync(target, Buffer.alloc(0)); } catch {}
      return { ok: false, reason: 'hash mismatch for ' + f.path };
    }
    s.done.add(i);
    return { ok: true };
  }

  /**
   * Every file verified -> atomically rename <build>.partial -> <build>, point current.json at it, prune old builds.
   * @param o {runningBuild, runningOverride:boolean}
   */
  finish(build, { runningBuild = 0, runningOverride = false } = {}) {
    const s = this.sessions.get(build);
    if (!s) return { ok: false, reason: 'no install session' };
    const why = core.verifyAppDir(s.appDir, s.m);
    if (why) return { ok: false, reason: 'final verification failed: ' + why };
    const final = this.buildDir(build);
    if (fs.existsSync(final)) {
      const trash = path.join(this.dir, `${build}.old-${Date.now()}`);
      try { fs.renameSync(final, trash); } catch { /* in use? */ }
      rmrf(trash);
      if (fs.existsSync(final)) rmrf(final);
    }
    try { fs.renameSync(s.pdir, final); } catch (e) { return { ok: false, reason: 'rename failed: ' + e.message }; }
    this.sessions.delete(build);
    this._unlock(build);
    const cur = this.readCurrent() || { build: 0, prev: 0, launches: 0, bad: [] };
    // rollback target: the override we run now (known good), else whatever current pointed at if it booted fine
    let prev = 0;
    if (runningOverride && runningBuild && runningBuild !== build) prev = runningBuild;
    else if (cur.build && cur.build !== build && !cur.launches && !cur.bad.includes(cur.build)) prev = cur.build;
    this.writeCurrent({ build, prev, launches: 0, bad: cur.bad.filter((b) => b !== build) });
    this._verified.delete(build);
    this.prune([build, prev, runningBuild]);
    this.log(`installed build ${build} (rollback -> ${prev || 'built-in'})`);
    return { ok: true, build };
  }

  /** Delete installed builds/partials that are not in keep (and not being downloaded). Never throws. */
  prune(keep = []) {
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    const now = Date.now();
    for (const n of names) {
      const full = path.join(this.dir, n);
      let m;
      if ((m = /^(\d+)$/.exec(n))) {
        if (!keep.includes(Number(m[1]))) rmrf(full);
      } else if ((m = /^(\d+)\.partial$/.exec(n))) {
        if (this.sessions.has(Number(m[1]))) continue;
        try { if (now - fs.statSync(full).mtimeMs > PARTIAL_MAX_AGE_MS || keep.includes(Number(m[1]))) rmrf(full); } catch {}
      } else if ((m = /^(\d+)\.partial\.lock$/.exec(n))) {
        if (this.sessions.has(Number(m[1]))) continue;
        try { const pid = parseInt(fs.readFileSync(full, 'utf8'), 10); process.kill(pid, 0); } catch { rmrf(full); }
      } else if (/^\d+\.old-\d+$/.test(n) || /^current\.json\.tmp-/.test(n)) {
        rmrf(full);
      }
    }
  }

  // ----------------------------------------------------------------------------------------------- serving
  /** Signed manifest + root of an installed build we can re-serve (signature checked once, cached). */
  installedForServing(build) {
    const c = this._verified.get(build);
    if (c) return c;
    const v = this.verifyInstalled(build, { hashes: false });
    if (!v.ok) return null;
    const out = { build, signed: v.signed, manifest: v.manifest, root: path.join(this.buildDir(build), 'app') };
    this._verified.set(build, out);
    return out;
  }
}

module.exports = { UpdateStore, MAX_FAILED_LAUNCHES };
