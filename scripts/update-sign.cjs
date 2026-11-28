'use strict';
// Release-time signing for the peer-to-peer auto-updater (see docs/handoff/FIX-AUTOUPDATE.md).
//
//   node scripts/update-sign.cjs keygen   [--key <pem>]                 create the Ed25519 signing key if missing
//   node scripts/update-sign.cjs check    [--key <pem>]                 key exists + its public half is embedded in
//                                                                       electron/update-core.cjs (exit 1 otherwise)
//   node scripts/update-sign.cjs sign-asar --asar <app.asar> --out <update-manifest.json> [--key <pem>]
//   node scripts/update-sign.cjs sign-dir  --dir <appRoot>   --out <update-manifest.json> --key <pem> [--test]
//   node scripts/update-sign.cjs verify    --manifest <file> (--asar <app.asar> | --dir <appRoot>) [--pub <pem>]
//
// Default key: %APPDATA%\Wreckopolis-dev\update-signing-key.pem (OUTSIDE the repo; *.pem is git-ignored anyway).
// The manifest is computed from the PACKED app.asar (electron-builder rewrites package.json, so hashing the source
// tree would not match what peers serve at runtime). scripts/afterpack-sign.cjs calls signAsar() from electron-builder.
const fs = require('fs');
const path = require('path');
const core = require('../electron/update-core.cjs');

function defaultKeyPath() {
  const appData = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Wreckopolis-dev', 'update-signing-key.pem');
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[a.slice(2)] = argv[++i];
      else out[a.slice(2)] = true;
    } else out._.push(a);
  }
  return out;
}

function banner(lines) {
  const w = Math.max(...lines.map((l) => l.length)) + 4;
  const bar = '#'.repeat(w);
  console.log('\n' + bar);
  for (const l of lines) console.log('# ' + l.padEnd(w - 4) + ' #');
  console.log(bar + '\n');
}

function keygen(keyPath) {
  if (fs.existsSync(keyPath)) {
    const pub = core.publicPemOf(fs.readFileSync(keyPath, 'utf8'));
    console.log('signing key already exists: ' + keyPath);
    console.log(pub);
    return { created: false, publicPem: pub };
  }
  const { privatePem, publicPem } = core.generateKeyPair();
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  fs.writeFileSync(keyPath, privatePem, { mode: 0o600, flag: 'wx' });
  banner([
    'NEW UPDATE SIGNING KEY CREATED',
    keyPath,
    '',
    'BACK THIS FILE UP NOW (USB stick / password manager)!',
    'Without it no future build can auto-update existing installs;',
    'everyone would need to download the full zip again.',
    'Never commit it, never share it: whoever has it can push code to every player.',
  ]);
  console.log('public key (embed in electron/update-core.cjs PUBLIC_KEYS_PEM):\n' + publicPem);
  return { created: true, publicPem };
}

function isEmbedded(publicPem) {
  const want = core.keyObjects([publicPem])[0];
  if (!want) return false;
  const raw = want.export({ type: 'spki', format: 'der' }).toString('hex');
  return core.trustedKeys().some((k) => k.export({ type: 'spki', format: 'der' }).toString('hex') === raw);
}

function check(keyPath) {
  if (!fs.existsSync(keyPath)) {
    console.error(`update signing key not found: ${keyPath}\n` +
      '  -> restore it from your backup, or (only if it is really lost) run "node scripts/update-sign.cjs keygen" and embed the\n' +
      '     new public key in electron/update-core.cjs. Existing installs will then need the full zip once.');
    return false;
  }
  const pub = core.publicPemOf(fs.readFileSync(keyPath, 'utf8'));
  if (!isEmbedded(pub)) {
    console.error('the signing key at ' + keyPath + ' does NOT match the public key embedded in electron/update-core.cjs.\n' +
      'Builds signed with it would be rejected by every client. Embed this public key (and commit) or use the right key:\n' + pub);
    return false;
  }
  console.log('update signing key OK (' + keyPath + ')');
  return true;
}

function readInfoFromFiles(get) {
  const raw = get(core.BUILD_INFO);
  if (!raw) throw new Error(core.BUILD_INFO + ' missing from the app (release.ps1 stamps it before packaging)');
  const info = JSON.parse(raw.toString('utf8'));
  if (!Number.isSafeInteger(info.build) || info.build <= 0) throw new Error('build-info.json has no valid build number');
  if (!info.electron) throw new Error('build-info.json has no electron version');
  return info;
}

function makeManifest(files, info) {
  return {
    build: info.build, version: String(info.version || ''), electron: String(info.electron), commit: String(info.commit || ''),
    created: new Date().toISOString(), files,
  };
}

/** Sign the files inside a packed app.asar. Returns the signed object (also written to outPath). */
function signAsar({ asarPath, outPath, keyPath, requireEmbedded = true }) {
  const entries = core.readAsar(asarPath);
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const info = readInfoFromFiles((p) => byPath.get(p)?.read());
  const files = entries.map((e) => { const b = e.read(); return { path: e.path, size: b.length, sha256: core.sha256(b) }; });
  return finishSign(makeManifest(files, info), { outPath, keyPath, requireEmbedded });
}

/** Sign a plain app directory (test fixtures). Only app files are included (same set as package.json build.files). */
function signDir({ dir, outPath, keyPath, requireEmbedded = true }) {
  const include = (p) => /^(electron|dist|assets)\//.test(p) || p === 'index.html' || p === 'package.json';
  const files = core.filesFromDir(dir, include).filter((f) => !f.path.endsWith('.map'));
  const info = readInfoFromFiles((p) => { try { return fs.readFileSync(path.join(dir, ...p.split('/'))); } catch { return null; } });
  return finishSign(makeManifest(files, info), { outPath, keyPath, requireEmbedded });
}

function finishSign(manifestObj, { outPath, keyPath, requireEmbedded }) {
  const pem = fs.readFileSync(keyPath, 'utf8');
  if (requireEmbedded && !isEmbedded(core.publicPemOf(pem))) throw new Error('signing key does not match the embedded public key (run: node scripts/update-sign.cjs check)');
  const signed = core.signManifest(manifestObj, pem);
  // self-check with the key's own public half before writing anything
  const v = core.verifySigned(signed, core.keyObjects([core.publicPemOf(pem)]));
  if (!v.ok) throw new Error('self-verification failed: ' + v.reason);
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(signed));
  }
  const total = v.manifest.files.reduce((s, f) => s + f.size, 0);
  console.log(`[update-sign] signed build ${v.manifest.build} (electron ${v.manifest.electron}): ${v.manifest.files.length} files, ${(total / 1048576).toFixed(1)} MB -> ${outPath || '(memory)'}`);
  return signed;
}

function verifyCmd(a) {
  const signed = JSON.parse(fs.readFileSync(a.manifest, 'utf8'));
  const keys = a.pub ? core.keyObjects([fs.readFileSync(a.pub, 'utf8')]) : core.trustedKeys();
  const v = core.verifySigned(signed, keys);
  if (!v.ok) { console.error('INVALID: ' + v.reason); return false; }
  if (a.asar) {
    const byPath = new Map(core.readAsar(a.asar).map((e) => [e.path, e]));
    for (const f of v.manifest.files) {
      const e = byPath.get(f.path);
      const b = e && e.read();
      if (!b || b.length !== f.size || core.sha256(b) !== f.sha256) { console.error('MISMATCH: ' + f.path); return false; }
    }
  } else if (a.dir) {
    const why = core.verifyAppDir(a.dir, v.manifest);
    if (why) { console.error('MISMATCH: ' + why); return false; }
  }
  console.log(`OK: build ${v.manifest.build}, ${v.manifest.files.length} files`);
  return true;
}

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  const cmd = a._[0];
  const keyPath = a.key ? path.resolve(String(a.key)) : defaultKeyPath();
  try {
    if (cmd === 'keygen') keygen(keyPath);
    else if (cmd === 'check') process.exitCode = check(keyPath) ? 0 : 1;
    else if (cmd === 'sign-asar') signAsar({ asarPath: path.resolve(a.asar), outPath: path.resolve(a.out), keyPath });
    else if (cmd === 'sign-dir') signDir({ dir: path.resolve(a.dir), outPath: path.resolve(a.out), keyPath, requireEmbedded: !a.test });
    else if (cmd === 'verify') process.exitCode = verifyCmd(a) ? 0 : 1;
    else { console.log('usage: see header of scripts/update-sign.cjs'); process.exitCode = 2; }
  } catch (e) { console.error('[update-sign] ' + (e && e.message || e)); process.exitCode = 1; }
}

module.exports = { defaultKeyPath, keygen, check, signAsar, signDir, isEmbedded };
