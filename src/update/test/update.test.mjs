// Auto-update tests (plain node): node src/update/test/update.test.mjs
// core crypto/paths/manifest validation, the on-disk store (install, bootstrap selection, crash fallback, tamper
// detection), and the peer protocol (UpdateAgent) over the NET simulator with packet loss + jitter.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { SimNet, assert, runTests } from '../../net/test/sim.mjs';
import { UpdateAgent } from '../agent.js';

const require = createRequire(import.meta.url);
const core = require('../../../electron/update-core.cjs');
const { UpdateStore } = require('../../../electron/update-store.cjs');

const ELECTRON = '45.5.0';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wreck-upd-test-'));
const testKey = core.generateKeyPair();
const otherKey = core.generateKeyPair();
const KEYS = core.keyObjects([testKey.publicPem]);

function writeApp(dir, build, { game, main = 'console.log("main")', font }) {
  const put = (rel, data) => { const p = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
  put('electron/main.cjs', main);
  put('electron/build-info.json', JSON.stringify({ build, version: '0.1.0', electron: ELECTRON, commit: 'test' }));
  put('index.html', `<!doctype html><title>Wreckopolis build ${build}</title>`);
  put('package.json', '{"name":"wreckopolis","main":"electron/main.cjs"}');
  put('dist/game.js', game);
  put('assets/fonts/Font.ttf', font);
  put('assets/empty.txt', '');
}

function signApp(dir, build, key = testKey.privatePem) {
  const files = core.filesFromDir(dir);
  return core.signManifest({ build, version: '0.1.0', electron: ELECTRON, files }, key);
}

const rnd = (n, seed = 1) => { const b = Buffer.alloc(n); let s = seed; for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) >>> 0; b[i] = s >>> 24; } return b; };
const text = (n, tag) => { let s = ''; let i = 0; while (s.length < n) s += `function ${tag}${i}(a,b){return a*${i}+b-${i++ % 97};}\n`; return s.slice(0, n); };
const FONT = rnd(120000, 7);
const OLD = path.join(TMP, 'app1'); writeApp(OLD, 1, { game: text(300000, 'old'), font: FONT });
const NEW = path.join(TMP, 'app5'); writeApp(NEW, 5, { game: text(700000, 'neu'), main: 'console.log("main v5")', font: FONT });
const SIGNED5 = signApp(NEW, 5);

/** Node equivalent of electron/updater.cjs' IPC backend (same store; serving = deflate-raw slices). */
function nodeBackend({ store, runningBuild, servingRoot = null, servingSigned = null, localRoot, evil = null, electron = ELECTRON }) {
  const running = servingSigned ? { build: runningBuild, signed: servingSigned, manifest: JSON.parse(servingSigned.manifest), root: servingRoot } : null;
  const pending = () => { const c = store.readCurrent(); return c && c.build > runningBuild && store.installedForServing(c.build) ? c.build : 0; };
  const sourceFor = (b) => (running && b === runningBuild ? running : store.installedForServing(b));
  return {
    info: () => ({ enabled: true, build: runningBuild, electron, version: '0.1.0', canServe: !!running || evil === 'forged', have: evil === 'forged' ? 999 : pending(), bad: store.badBuilds() }),
    async manifest(b) {
      if (evil === 'forged') { const s = signApp(servingRoot, 5, otherKey.privatePem); return { manifest: s.manifest.replace('"build":5', '"build":999'), sig: s.sig }; }
      const src = sourceFor(b); if (!src) return null;
      if (evil === 'badsig') return { manifest: src.signed.manifest.replace('"version":"0.1.0"', '"version":"0.1.1"'), sig: src.signed.sig };
      return { manifest: src.signed.manifest, sig: src.signed.sig };
    },
    async read(b, f, o, n) {
      const src = sourceFor(b); const file = src && src.manifest.files[f];
      if (!file || o + n > file.size) return null;
      let slice = fs.readFileSync(core.safeJoin(src.root, file.path)).subarray(o, o + n);
      if (evil === 'tamper' && file.path === 'dist/game.js' && o === 0) { slice = Buffer.from(slice); slice[10] ^= 1; }
      return new Uint8Array(zlib.deflateRawSync(slice));
    },
    begin: async (signed) => store.begin(signed, { runningBuild, localRoots: [localRoot] }),
    chunk: (b, f, o, n, data) => store.writeChunk(b, f, o, n, data),
    fileDone: async (b, f) => store.fileDone(b, f),
    finish: async (b) => store.finish(b, { runningBuild }),
  };
}

function mkStore(name, electron = ELECTRON) {
  const dir = path.join(TMP, name);
  return new UpdateStore({ dir, keys: KEYS, electron, log: () => {} });
}

/** Two (or more) simulated peers in one room, each with an UpdateAgent. */
function simWorld({ loss = 0.05, jitter = 40, seed = 3 } = {}) {
  const net = new SimNet({ seed, loss, latency: 25, jitter });
  const nodes = [];
  const add = (addr, id, backend, { phase = () => 'menu', statuses = [] } = {}) => {
    const holder = {};
    const node = net.addNode(addr, id, { emit: (t, p) => { if (!holder.agent) return; if (t === 'net:peer-joined') holder.agent.onPeerJoined(p.peerId); if (t === 'net:peer-left') holder.agent.onPeerLeft(p.peerId); } });
    node.core.setRoom('ABCDE');
    if (nodes.length) node.core.addProbe(node.transport, nodes[0].addr, 'lan');
    const logs = [];
    holder.agent = new UpdateAgent({ net: node.core, backend, now: () => net.now, phase, log: (...a) => logs.push(a.join(' ')), onStatus: (s) => statuses.push(s) });
    holder.agent.start();
    Object.assign(node, { agent: holder.agent, logs, statuses });
    nodes.push(node);
    return node;
  };
  const run = async (ms, until) => {
    for (let t = 0; t < ms; t += 20) {
      net.run(20);
      if (t % 100 === 0) for (const n of nodes) if (n.alive) n.agent.tick();
      await new Promise((r) => setImmediate(r));
      if (until && until()) return true;
    }
    return until ? until() : true;
  };
  return { net, add, run, nodes };
}

const tests = [
  ['sign / verify / tamper / wrong key', () => {
    const v = core.verifySigned(SIGNED5, KEYS);
    assert(v.ok && v.manifest.build === 5, 'valid manifest verifies: ' + v.reason);
    assert(!core.verifySigned(SIGNED5, core.trustedKeys()).ok, 'test-signed manifest is NOT trusted by the embedded release key alone');
    assert(!core.verifySigned({ ...SIGNED5, manifest: SIGNED5.manifest.replace('"build":5', '"build":6') }, KEYS).ok, 'edited manifest rejected');
    const sig = Buffer.from(SIGNED5.sig, 'base64'); sig[3] ^= 1;
    assert(!core.verifySigned({ ...SIGNED5, sig: sig.toString('base64') }, KEYS).ok, 'flipped signature bit rejected');
    assert(!core.verifySigned(signApp(NEW, 5, otherKey.privatePem), KEYS).ok, 'other key rejected');
    assert(!core.verifySigned({ manifest: 5, sig: 'x' }, KEYS).ok && !core.verifySigned(null, KEYS).ok, 'garbage rejected');
    assert(core.trustedKeys().length === 1, 'exactly one embedded release key parses');
  }],

  ['path validation + traversal', () => {
    const good = ['dist/game.js', 'assets/fonts/Teko.ttf', 'index.html', 'electron/build-info.json', 'a b/c-d_e.f+g@h'];
    const bad = ['', '../x', 'a/../b', '/abs', 'C:/x', 'c:x', 'a\\b', 'a//b', './a', 'a/.', 'a/', 'con', 'aux.js', 'dist/nul.txt', 'x.', 'x ', ' x', 'a\0b', 'é', 'a/*', 'a|b', 'x'.repeat(201)];
    for (const p of good) assert(core.validateRelPath(p), 'should accept ' + p);
    for (const p of bad) assert(!core.validateRelPath(p), 'should reject ' + JSON.stringify(p));
    let threw = false; try { core.safeJoin(TMP, '../evil'); } catch { threw = true; }
    assert(threw, 'safeJoin refuses traversal');
    // a VALIDLY signed manifest with a traversal path must still be refused (signManifest refuses to even sign it)
    const m = JSON.parse(SIGNED5.manifest); m.files.push({ path: '../../evil.js', size: 1, sha256: 'a'.repeat(64) });
    const str = JSON.stringify(m);
    const forged = { manifest: str, sig: crypto.sign(null, Buffer.from(str), crypto.createPrivateKey(testKey.privatePem)).toString('base64') };
    const v = core.verifySigned(forged, KEYS);
    assert(!v.ok && /unsafe file path/.test(v.reason), 'signed traversal rejected: ' + v.reason);
    threw = false; try { core.signManifest(m, testKey.privatePem); } catch { threw = true; }
    assert(threw, 'signManifest refuses unsafe paths');
  }],

  ['manifest validation rules', () => {
    const base = JSON.parse(SIGNED5.manifest);
    const bad = (mut, re) => { const m = JSON.parse(JSON.stringify(base)); mut(m); const r = core.validateManifest(m); assert(r && re.test(r), `expected ${re} got ${r}`); };
    bad((m) => { m.files.push({ ...m.files[0], path: m.files[0].path.toUpperCase() }); }, /duplicate/);
    bad((m) => { m.files.push({ path: 'index.html/x', size: 1, sha256: 'a'.repeat(64) }); }, /conflict/);
    bad((m) => { m.files = m.files.filter((f) => f.path !== 'electron/main.cjs'); }, /missing required/);
    bad((m) => { m.files[0].size = -1; }, /bad size/);
    bad((m) => { m.files[0].sha256 = 'zz'; }, /sha256/);
    bad((m) => { m.build = 0; }, /build/);
    bad((m) => { m.app = 'other'; }, /another app/);
    assert(core.checkInstallable(base, { runningBuild: 5, electron: ELECTRON }), 'same build is not installable');
    assert(core.checkInstallable(base, { runningBuild: 1, electron: '46.0.0' }), 'electron mismatch is not installable');
    assert(core.checkInstallable(base, { runningBuild: 1, electron: ELECTRON, bad: [5] }), 'bad build is not installable');
    assert(core.checkInstallable(base, { runningBuild: 1, electron: ELECTRON }) === null, 'newer build installable');
  }],

  ['store: install (local copy + chunks), bootstrap selection, ready, crash fallback, tamper', async () => {
    const st = mkStore('store1');
    const r = st.begin(SIGNED5, { runningBuild: 1, localRoots: [OLD] });
    assert(r.ok, 'begin ok: ' + r.reason);
    const m = JSON.parse(SIGNED5.manifest);
    const needPaths = r.need.map((x) => m.files[x.i].path).sort();
    assert(!needPaths.includes('assets/fonts/Font.ttf') && !needPaths.includes('assets/empty.txt'), 'unchanged font copied locally: ' + needPaths);
    assert(needPaths.includes('dist/game.js') && needPaths.includes('electron/main.cjs'), 'changed files needed');
    // out-of-range / bomb / garbage chunks are refused
    const gi = m.files.findIndex((f) => f.path === 'dist/game.js');
    assert(!(await st.writeChunk(5, gi, m.files[gi].size - 10, 100, zlib.deflateRawSync(Buffer.alloc(100)))).ok, 'chunk past EOF refused');
    assert(!(await st.writeChunk(5, gi, 0, 1000, zlib.deflateRawSync(Buffer.alloc(5000000)))).ok, 'decompression bomb refused');
    assert(!(await st.writeChunk(5, gi, 0, 1000, new Uint8Array([1, 2, 3, 4]))).ok, 'garbage refused');
    assert(!(await st.writeChunk(5, 999, 0, 10, zlib.deflateRawSync(Buffer.alloc(10)))).ok, 'bad file index refused');
    for (const { i } of r.need) {
      const f = m.files[i]; const buf = fs.readFileSync(path.join(NEW, ...f.path.split('/')));
      for (let o = 0; o < f.size; o += 40000) { const n = Math.min(40000, f.size - o); const w = await st.writeChunk(5, i, o, n, zlib.deflateRawSync(buf.subarray(o, o + n))); assert(w.ok, 'chunk ' + w.reason); }
      assert(st.fileDone(5, i).ok, 'file verifies ' + f.path);
    }
    const fin = st.finish(5, { runningBuild: 1 });
    assert(fin.ok, 'finish ' + fin.reason);
    assert(st.readCurrent().build === 5 && !fs.existsSync(st.partialDir(5)), 'current -> 5, partial renamed');
    // bootstrap: built-in 1 -> override 5; launches counted, ready resets
    let sel = st.selectOverride(1);
    assert(sel && sel.build === 5 && fs.existsSync(sel.main), 'override selected');
    assert(st.readCurrent().launches === 1, 'launch counted');
    st.markReady(5);
    assert(st.readCurrent().launches === 0, 'ready resets');
    assert(st.selectOverride(5) === null, 'not newer than built-in -> built-in');
    // two launches that never get ready -> third start marks bad and falls back to built-in
    st.writeCurrent({ ...st.readCurrent(), launches: 0 });
    assert(st.selectOverride(1)?.build === 5 && st.selectOverride(1)?.build === 5, 'two attempts');
    assert(st.selectOverride(1) === null, 'third start falls back');
    const cur = st.readCurrent();
    assert(cur.bad.includes(5) && cur.build === 0, 'marked bad: ' + JSON.stringify(cur));
    assert(!st.begin(SIGNED5, { runningBuild: 1, localRoots: [OLD] }).ok, 'bad build is not re-installed');
    // tampered installed file -> refused at boot, dir deleted (not marked bad: a clean re-download is fine)
    const st2 = mkStore('store2');
    fs.mkdirSync(path.join(st2.buildDir(5)), { recursive: true });
    fs.cpSync(NEW, path.join(st2.buildDir(5), 'app'), { recursive: true });
    fs.writeFileSync(path.join(st2.buildDir(5), core.MANIFEST_FILE), JSON.stringify(SIGNED5));
    st2.writeCurrent({ build: 5, prev: 0, launches: 0, bad: [] });
    assert(st2.verifyInstalled(5).ok, 'copied install verifies');
    fs.appendFileSync(path.join(st2.buildDir(5), 'app', 'dist', 'game.js'), '\n//evil');
    assert(st2.selectOverride(1) === null, 'tampered override refused');
    assert(!fs.existsSync(st2.buildDir(5)) && !st2.readCurrent().bad.includes(5), 'tampered dir removed, not marked bad');
    // signature by another key in the updates dir -> refused
    const st3 = mkStore('store3');
    fs.cpSync(NEW, path.join(st3.buildDir(5), 'app'), { recursive: true });
    fs.writeFileSync(path.join(st3.buildDir(5), core.MANIFEST_FILE), JSON.stringify(signApp(NEW, 5, otherKey.privatePem)));
    st3.writeCurrent({ build: 5, prev: 0, launches: 0, bad: [] });
    assert(st3.selectOverride(1) === null, 'foreign-key override refused');
    // electron mismatch store refuses to boot it
    const st4 = new UpdateStore({ dir: path.join(TMP, 'store4'), keys: KEYS, electron: '46.0.0' });
    fs.cpSync(NEW, path.join(st4.buildDir(5), 'app'), { recursive: true });
    fs.writeFileSync(path.join(st4.buildDir(5), core.MANIFEST_FILE), JSON.stringify(SIGNED5));
    st4.writeCurrent({ build: 5, prev: 0, launches: 0, bad: [] });
    assert(st4.selectOverride(1) === null, 'electron mismatch refused at boot');
  }],

  ['store: rollback pointer + pruning keeps current/prev/running', async () => {
    const st = mkStore('store5');
    for (const b of [2, 3, 4]) { fs.mkdirSync(st.buildDir(b), { recursive: true }); fs.writeFileSync(path.join(st.buildDir(b), 'x'), 'x'); }
    fs.mkdirSync(st.partialDir(9), { recursive: true });
    st.prune([3, 4]);
    assert(!fs.existsSync(st.buildDir(2)) && fs.existsSync(st.buildDir(3)) && fs.existsSync(st.buildDir(4)), 'pruned 2 only');
    assert(fs.existsSync(st.partialDir(9)), 'fresh partial kept');
  }],

  ['agent: B (build 1) pulls build 5 from A over a lossy mesh, then C pulls it from B (re-serve)', async () => {
    const w = simWorld({ loss: 0.08, jitter: 60 });
    const stA = mkStore('simA'), stB = mkStore('simB'), stC = mkStore('simC');
    const A = w.add('A', 'alice', nodeBackend({ store: stA, runningBuild: 5, servingRoot: NEW, servingSigned: SIGNED5, localRoot: NEW }));
    const B = w.add('B', 'bob', nodeBackend({ store: stB, runningBuild: 1, localRoot: OLD }));
    const ok = await w.run(60000, () => stB.readCurrent()?.build === 5 && B.agent.installed === 5);
    assert(ok, 'B installed build 5. logs:\n' + B.logs.join('\n'));
    assert(stB.verifyInstalled(5).ok, 'installed build verifies');
    assert(B.statuses.some((s) => s.state === 'downloading' && s.progress > 0), 'progress reported');
    const m = JSON.parse(SIGNED5.manifest);
    const total = m.files.reduce((s, f) => s + f.size, 0);
    assert(A.agent.stats.servedBytes < total * 0.8, `only changed files transferred, compressed (${A.agent.stats.servedBytes} of ${total})`);
    console.log(`       transferred ${A.agent.stats.servedBytes} B (${A.agent.stats.servedChunks} chunks) for a ${total} B build, 8% loss, sim ${(w.net.now - 1e6) / 1000}s`);
    // A leaves; C (build 1) joins and gets build 5 from B (who only has it installed, not running)
    w.net.removeNode('A'); A.alive = false;
    const C = w.add('C', 'carol', nodeBackend({ store: stC, runningBuild: 1, localRoot: OLD }));
    C.core.addProbe(C.transport, 'B', 'lan');
    const ok2 = await w.run(60000, () => stC.readCurrent()?.build === 5);
    assert(ok2, 'C installed build 5 from B. logs:\n' + C.logs.join('\n') + '\nB:\n' + B.logs.slice(-10).join('\n'));
    assert(C.logs.some((l) => /at bob/.test(l)), 'source was bob');
  }],

  ['agent: tampered chunk data -> rejected, peer ignored, nothing installed', async () => {
    const w = simWorld({ loss: 0.02 });
    const stB = mkStore('simTamperB');
    w.add('A', 'mallory', nodeBackend({ store: mkStore('simTamperA'), runningBuild: 5, servingRoot: NEW, servingSigned: SIGNED5, localRoot: NEW, evil: 'tamper' }));
    const B = w.add('B', 'bob', nodeBackend({ store: stB, runningBuild: 1, localRoot: OLD }));
    await w.run(30000, () => B.agent.ignored.size > 0);
    assert(B.agent.ignored.has('mallory'), 'tampering peer ignored. logs:\n' + B.logs.join('\n'));
    assert(B.logs.some((l) => /REJECTED|bad chunk/.test(l)), 'rejection logged');
    await w.run(5000);
    assert(!stB.readCurrent() && !fs.existsSync(stB.buildDir(5)), 'nothing installed');
  }],

  ['agent: bad signature / forged newer build -> ignored', async () => {
    for (const evil of ['badsig', 'forged']) {
      const w = simWorld({ loss: 0 });
      const stB = mkStore('simEvil-' + evil);
      w.add('A', 'mallory', nodeBackend({ store: mkStore('simEvilA-' + evil), runningBuild: 5, servingRoot: NEW, servingSigned: SIGNED5, localRoot: NEW, evil }));
      const B = w.add('B', 'bob', nodeBackend({ store: stB, runningBuild: 1, localRoot: OLD }));
      await w.run(20000, () => B.agent.ignored.size > 0);
      assert(B.agent.ignored.has('mallory') && B.logs.some((l) => /not validly signed/.test(l)), `${evil}: ignored. logs:\n` + B.logs.join('\n'));
      await w.run(3000);
      assert(!stB.readCurrent() && !fs.existsSync(stB.partialDir(5)) && !fs.existsSync(stB.partialDir(999)), evil + ': nothing written');
    }
  }],

  ['agent: newer build on a different Electron -> "needs full download", no transfer', async () => {
    const w = simWorld({ loss: 0 });
    const stB = mkStore('simElecB');
    const A = w.add('A', 'alice', nodeBackend({ store: mkStore('simElecA', '46.0.0'), runningBuild: 5, servingRoot: NEW, servingSigned: SIGNED5, localRoot: NEW, electron: '46.0.0' }));
    const B = w.add('B', 'bob', nodeBackend({ store: stB, runningBuild: 1, localRoot: OLD }));
    await w.run(8000, () => B.statuses.some((s) => s.state === 'needs-full'));
    assert(B.statuses.some((s) => s.state === 'needs-full' && s.build === 5), 'needs-full reported');
    assert(A.agent.stats.servedBytes === 0 && !stB.readCurrent(), 'nothing transferred');
  }],

  ['agent: real 12-digit build numbers (yyyyMMddHHmm) survive end to end (no 32-bit truncation)', async () => {
    const OLDB = 202611270905, NEWB = 202611281142;
    assert((NEWB | 0) !== NEWB, 'sanity: these numbers do NOT fit in 32 bits');
    const oldDir = path.join(TMP, 'big-old'), newDir = path.join(TMP, 'big-new');
    writeApp(oldDir, OLDB, { game: text(200000, 'o'), font: FONT });
    writeApp(newDir, NEWB, { game: text(250000, 'n'), font: FONT });
    const signedBig = signApp(newDir, NEWB);
    const w = simWorld({ loss: 0.03 });
    const stB = mkStore('simBig');
    w.add('A', 'alice', nodeBackend({ store: mkStore('simBigA'), runningBuild: NEWB, servingRoot: newDir, servingSigned: signedBig, localRoot: newDir }));
    const B = w.add('B', 'bob', nodeBackend({ store: stB, runningBuild: OLDB, localRoot: oldDir }));
    const ok = await w.run(30000, () => stB.readCurrent()?.build === NEWB);
    assert(ok && B.agent.installed === NEWB, 'installed the 12-digit build. logs:\n' + B.logs.join('\n'));
    assert(B.agent.peerBuild('alice').b === NEWB && B.agent.mine === NEWB, 'advertised/compared without truncation');
    const sel = stB.selectOverride(OLDB);
    assert(sel && sel.build === NEWB, 'boot selection with 12-digit builds');
  }],

  ['agent: running event throttles hard (<= ~60 KB/s), menu is fast', async () => {
    let phase = 'event';
    const w = simWorld({ loss: 0 });
    const stB = mkStore('simThrottleB');
    const A = w.add('A', 'alice', nodeBackend({ store: mkStore('simThrottleA'), runningBuild: 5, servingRoot: NEW, servingSigned: SIGNED5, localRoot: NEW }), { phase: () => phase });
    const B = w.add('B', 'bob', nodeBackend({ store: stB, runningBuild: 1, localRoot: OLD }), { phase: () => phase });
    await w.run(4000, () => B.agent.dl?.state === 'downloading');
    const b0 = B.agent.stats.recvBytes, t0 = w.net.now;
    await w.run(10000);
    const rate = (B.agent.stats.recvBytes - b0) / ((w.net.now - t0) / 1000);
    assert(rate > 2000 && rate < 60 * 1024, `event-phase rate ${Math.round(rate)} B/s`);
    phase = 'menu';
    const t1 = w.net.now;
    const ok = await w.run(20000, () => stB.readCurrent()?.build === 5);
    console.log(`       event phase: ${Math.round(rate / 1024)} KB/s on the wire; menu phase finished the rest in ${((w.net.now - t1) / 1000).toFixed(1)} s (sim)`);
    assert(ok, 'menu phase finishes quickly');
    void A;
  }],
];

await runTests(tests);
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
