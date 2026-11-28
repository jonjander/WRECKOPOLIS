'use strict';
// Auto-update core (pure Node, no Electron imports): signed manifests, verification, safe paths, asar reading.
// Shared by electron/updater.cjs (main process), electron/update-store.cjs, scripts/update-sign.cjs and node tests.
//
// SECURITY MODEL (see docs/handoff/FIX-AUTOUPDATE.md):
//   Code downloaded from peers is remote code execution unless verified. A release is described by a manifest
//   {format, app, build, version, electron, commit, created, files:[{path,size,sha256}]} that the release script signs
//   with an Ed25519 PRIVATE key kept OUTSIDE the repo. Only the PUBLIC key below ships. A client installs/boots a patch
//   ONLY if: the signature verifies against a trusted key, the build is newer than what it runs, the Electron version
//   equals process.versions.electron, every file path is a safe relative path and every file's size + sha256 match.
//   The signed manifest is stored/transferred as the exact signed string, so no JSON canonicalization is involved.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FORMAT = 1;
const APP_ID = 'wreckopolis';
const MANIFEST_FILE = 'update-manifest.json';        // sibling of the app root: resources/ (packaged) or <updates>/<build>/
const BUILD_INFO = 'electron/build-info.json';        // stamped by scripts/release.ps1; absent in dev = build 0
const REQUIRED_FILES = ['electron/main.cjs', BUILD_INFO, 'index.html', 'package.json'];
const LIMITS = {
  files: 4000,
  fileBytes: 128 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
  manifestChars: 2 * 1024 * 1024,
  pathChars: 200,
};
/** Biggest raw chunk a peer may send in one message (receiver rejects bigger ones). */
const MAX_CHUNK = 256 * 1024;

// Ed25519 public key(s) trusted for update manifests. The matching private key lives OUTSIDE the repo
// (%APPDATA%\Wreckopolis-dev\update-signing-key.pem — back it up!). Rotating it means every existing install needs a
// full re-download (their built-in bootstrap only trusts the keys they shipped with).
const PUBLIC_KEYS_PEM = [
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA2p1/XgSjZLGcLUcJjhD/pJg8SImpmJdMU0uHb2VlR4U=\n-----END PUBLIC KEY-----\n', // release key (2026-11-28)
];

function keyObjects(pems) {
  const out = [];
  for (const pem of pems) {
    try {
      const k = crypto.createPublicKey(pem);
      if (k.asymmetricKeyType === 'ed25519') out.push(k);
    } catch { /* malformed key: skip */ }
  }
  return out;
}

/** Trusted public keys: the embedded release key(s) + optional extra PEMs (tests only — callers decide when). */
function trustedKeys(extraPems = []) { return keyObjects([...PUBLIC_KEYS_PEM, ...extraPems]); }

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

// ------------------------------------------------------------------------------------------------- paths
const SEG_RE = /^[A-Za-z0-9._@+\- ]+$/;
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** A manifest path: forward slashes, relative, no '.'/'..'/empty segments, conservative charset, no Windows aliases. */
function validateRelPath(p) {
  if (typeof p !== 'string' || !p || p.length > LIMITS.pathChars) return false;
  if (p.includes('\\') || p.includes('\0') || p.includes(':') || p.startsWith('/')) return false;
  for (const s of p.split('/')) {
    if (!s || s === '.' || s === '..') return false;
    if (!SEG_RE.test(s) || WIN_RESERVED.test(s)) return false;
    if (s.endsWith('.') || s.endsWith(' ') || s.startsWith(' ')) return false; // Windows strips these -> aliasing
  }
  return true;
}

/** root + validated relative path, guaranteed to stay inside root (throws otherwise). */
function safeJoin(root, rel) {
  if (!validateRelPath(rel)) throw new Error('unsafe path: ' + JSON.stringify(rel));
  const base = path.resolve(root);
  const full = path.resolve(base, ...rel.split('/'));
  if (!full.startsWith(base + path.sep)) throw new Error('path escapes root: ' + rel);
  return full;
}

// ------------------------------------------------------------------------------------------------- manifest
/** Returns null when the manifest object is structurally valid, else a reason string. */
function validateManifest(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'manifest is not an object';
  if (m.format !== FORMAT) return 'unsupported manifest format ' + m.format;
  if (m.app !== APP_ID) return 'manifest is for another app';
  if (!Number.isSafeInteger(m.build) || m.build <= 0) return 'bad build number';
  if (typeof m.electron !== 'string' || !/^\d+\.\d+\.\d+/.test(m.electron)) return 'bad electron version';
  if (m.version !== undefined && (typeof m.version !== 'string' || m.version.length > 40)) return 'bad version';
  if (!Array.isArray(m.files) || !m.files.length || m.files.length > LIMITS.files) return 'bad file list';
  const seen = new Set();
  let total = 0;
  for (const f of m.files) {
    if (!f || typeof f !== 'object') return 'bad file entry';
    if (!validateRelPath(f.path)) return 'unsafe file path ' + JSON.stringify(f.path);
    if (!Number.isSafeInteger(f.size) || f.size < 0 || f.size > LIMITS.fileBytes) return 'bad size for ' + f.path;
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) return 'bad sha256 for ' + f.path;
    const key = f.path.toLowerCase();
    if (seen.has(key)) return 'duplicate path ' + f.path;
    seen.add(key);
    total += f.size;
  }
  if (total > LIMITS.totalBytes) return 'update too big';
  // a file must not also be a directory of another file ("a" + "a/b")
  for (const key of seen) {
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join('/'))) return 'file/dir conflict at ' + key;
  }
  for (const r of REQUIRED_FILES) if (!seen.has(r)) return 'missing required file ' + r;
  return null;
}

/** {manifest string, sig} -> {ok:true, manifest} | {ok:false, reason}. Never throws. */
function verifySigned(signed, keys) {
  try {
    if (!signed || typeof signed !== 'object') return { ok: false, reason: 'no manifest' };
    const { manifest, sig } = signed;
    if (typeof manifest !== 'string' || typeof sig !== 'string') return { ok: false, reason: 'malformed signed manifest' };
    if (manifest.length > LIMITS.manifestChars || sig.length > 200) return { ok: false, reason: 'signed manifest too big' };
    const sigBuf = Buffer.from(sig, 'base64');
    if (sigBuf.length !== 64) return { ok: false, reason: 'bad signature encoding' };
    const data = Buffer.from(manifest, 'utf8');
    const good = (keys || []).some((k) => { try { return crypto.verify(null, data, k, sigBuf); } catch { return false; } });
    if (!good) return { ok: false, reason: 'signature does not verify' };
    let m;
    try { m = JSON.parse(manifest); } catch { return { ok: false, reason: 'manifest is not JSON' }; }
    const why = validateManifest(m);
    if (why) return { ok: false, reason: why };
    return { ok: true, manifest: m };
  } catch (e) { return { ok: false, reason: 'verify error: ' + (e && e.message) }; }
}

/** May this (verified) manifest be installed/booted here? null = yes, else reason. */
function checkInstallable(m, { runningBuild = 0, electron, bad = [] } = {}) {
  if (!(m.build > runningBuild)) return `build ${m.build} is not newer than ${runningBuild}`;
  if (electron && m.electron !== electron) return `needs Electron ${m.electron}, this game runs ${electron}`;
  if (bad.includes(m.build)) return `build ${m.build} was marked bad (crashed on start)`;
  return null;
}

/** Sign a manifest object. Files are sorted; returns the exact signed string + base64 signature. */
function signManifest(obj, privateKey) {
  const m = { ...obj, format: FORMAT, app: APP_ID, files: [...obj.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) };
  const why = validateManifest(m);
  if (why) throw new Error('refusing to sign invalid manifest: ' + why);
  const manifest = JSON.stringify(m);
  const key = typeof privateKey === 'string' || Buffer.isBuffer(privateKey) ? crypto.createPrivateKey(privateKey) : privateKey;
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('signing key is not Ed25519');
  const sig = crypto.sign(null, Buffer.from(manifest, 'utf8'), key).toString('base64');
  return { format: FORMAT, manifest, sig };
}

function publicPemOf(privateKey) {
  const key = typeof privateKey === 'string' || Buffer.isBuffer(privateKey) ? crypto.createPrivateKey(privateKey) : privateKey;
  return crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString();
}

function generateKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

// ------------------------------------------------------------------------------------------------- build info
/** electron/build-info.json of an app root ({build:0} when absent/invalid = dev build). */
function readBuildInfo(appRoot, fsImpl = fs) {
  try {
    const j = JSON.parse(fsImpl.readFileSync(path.join(appRoot, 'electron', 'build-info.json'), 'utf8'));
    if (j && Number.isSafeInteger(j.build) && j.build >= 0) return { build: j.build, version: String(j.version || ''), electron: String(j.electron || ''), commit: String(j.commit || '') };
  } catch { /* dev build */ }
  return { build: 0, version: '', electron: '', commit: '' };
}

/** Verify app files under root against a manifest (size + sha256). null = all good, else reason. */
function verifyAppDir(root, m, fsImpl = fs) {
  for (const f of m.files) {
    let buf;
    try { buf = fsImpl.readFileSync(safeJoin(root, f.path)); } catch { return 'missing file ' + f.path; }
    if (buf.length !== f.size) return 'size mismatch ' + f.path;
    if (sha256(buf) !== f.sha256) return 'hash mismatch ' + f.path;
  }
  const info = readBuildInfo(root, fsImpl);
  if (info.build !== m.build) return `build-info says ${info.build}, manifest says ${m.build}`;
  return null;
}

// ------------------------------------------------------------------------------------------------- listing
function listDirFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(root, '');
  return out.sort();
}

/** Manifest file entries for a plain directory (tests / fixtures). */
function filesFromDir(root, include = null) {
  return listDirFiles(root).filter((p) => !include || include(p)).map((p) => {
    const buf = fs.readFileSync(path.join(root, ...p.split('/')));
    return { path: p, size: buf.length, sha256: sha256(buf) };
  });
}

/**
 * Minimal asar reader (format: u32 4, u32 headerPickleSize, pickle{u32 payload, u32 strLen, JSON header}, file data).
 * Pass Electron's 'original-fs' when running inside Electron (its patched fs treats *.asar as a directory).
 * Returns [{path, size, read(): Buffer}] for every regular file (symlinks are rejected, unpacked files read from
 * <asar>.unpacked/).
 */
function readAsar(asarPath, fsImpl = fs) {
  const fd = fsImpl.openSync(asarPath, 'r');
  try {
    const head = Buffer.alloc(8);
    fsImpl.readSync(fd, head, 0, 8, 0);
    const pickleSize = head.readUInt32LE(4);
    if (pickleSize < 8 || pickleSize > 64 * 1024 * 1024) throw new Error('bad asar header size');
    const hdr = Buffer.alloc(pickleSize);
    fsImpl.readSync(fd, hdr, 0, pickleSize, 8);
    const strLen = hdr.readUInt32LE(4);
    const header = JSON.parse(hdr.toString('utf8', 8, 8 + strLen));
    const base = 8 + pickleSize;
    const out = [];
    const walk = (node, rel) => {
      for (const [name, e] of Object.entries(node.files || {})) {
        const r = rel ? rel + '/' + name : name;
        if (e.files) { walk(e, r); continue; }
        if (e.link) throw new Error('asar contains a symlink: ' + r);
        const size = Number(e.size) || 0;
        if (e.unpacked) {
          const p = path.join(asarPath + '.unpacked', ...r.split('/'));
          out.push({ path: r, size, read: () => fsImpl.readFileSync(p) });
        } else {
          const off = base + Number(e.offset);
          out.push({
            path: r, size,
            read: () => {
              const b = Buffer.alloc(size);
              const fd2 = fsImpl.openSync(asarPath, 'r');
              try { if (size) fsImpl.readSync(fd2, b, 0, size, off); } finally { fsImpl.closeSync(fd2); }
              return b;
            },
          });
        }
      }
    };
    walk(header, '');
    return out.sort((a, b) => (a.path < b.path ? -1 : 1));
  } finally { fsImpl.closeSync(fd); }
}

function filesFromAsar(asarPath, fsImpl = fs) {
  return readAsar(asarPath, fsImpl).map((e) => { const buf = e.read(); return { path: e.path, size: buf.length, sha256: sha256(buf) }; });
}

module.exports = {
  FORMAT, APP_ID, MANIFEST_FILE, BUILD_INFO, REQUIRED_FILES, LIMITS, MAX_CHUNK, PUBLIC_KEYS_PEM,
  trustedKeys, keyObjects, sha256, validateRelPath, safeJoin, validateManifest, verifySigned, checkInstallable,
  signManifest, publicPemOf, generateKeyPair, readBuildInfo, verifyAppDir, listDirFiles, filesFromDir, readAsar,
  filesFromAsar,
};
