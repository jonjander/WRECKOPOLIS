// Snapshot codec + Replicator interpolation tests (no three/rapier: fake cars). Run: node src/net/test/replicator.test.mjs
import { SimNet, assert, runTests } from './sim.mjs';
import { encodeSnapshots, decodeSnapshots, extrasOf, KNOWN2, SNAP_VERSION } from '../snapcodec.js';
import { Replicator } from '../Replicator.js';

class FakeCar {
  constructor(id, x = 0) { this.id = id; this.isLocal = true; this.position = { x, y: 0, z: 0 }; this.vel = [10, 0, 0]; this.target = null; this.extraField = 0; }
  setAuthority(l) { this.isLocal = l; }
  step(dt) { if (this.isLocal) this.position.x += this.vel[0] * dt; else if (this.target) { this.position.x = this.target.p[0]; } }
  getNetState() { return { p: [this.position.x, 0, 0], q: [0, 0, 0, 1], v: this.vel, w: [0, 0.5, 0], c: [1, 0, -0.5, 0, 1], h: 0.8, n: 0.3, rpm: 4000, wr: 0, dm: this.extraField }; }
  applyNetTarget(t) { this.target = t; }
}

function netApi(node) {
  const core = node.core;
  return {
    localId: node.id, inRoom: true, time: () => core.time(), localTime: () => core.localNow(), broadcast: (c, d, o) => core.broadcast(c, d, o), send: (p, c, d, o) => core.send(p, c, d, o),
    on: (c, f) => core.on(c, f), connectedPeerIds: () => core.connectedPeerIds(), isConnected: (x) => core.isConnected(x),
    peerCaps: (x) => core.peerCaps(x),
  };
}

const quatAngle = (a, b) => { const la = Math.hypot(...a), lb = Math.hypot(...b); const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) / (la * lb); return 2 * Math.acos(Math.min(1, d)); };

/** Two replicators over a lossy SimNet; caps per node ({sv:2} = new build, null = older build). Returns the remote-follow quality. */
function replicate({ capsA, capsB, seconds = 5 }) {
  const net = new SimNet({ seed: 7, loss: 0.05, latency: 30, jitter: 30 });
  const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob');
  A.core.caps = capsA; B.core.caps = capsB;
  for (const n of [A, B]) n.core.setRoom('ROOMV');
  B.core.addProbe(B.transport, 'A', 'lan');
  net.run(2000);
  const sess = { state: { players: { car1: { ownerId: 'alice' } } } };
  const ra = new Replicator(netApi(A), sess), rb = new Replicator(netApi(B), sess);
  const ca = new FakeCar('player-with-a-long-id-1'), cb = new FakeCar('player-with-a-long-id-1');
  ra.addCar(ca, 'alice'); rb.addCar(cb, 'alice');
  let maxErr = 0, steps = 0, bytes = 0, v2msgs = 0, msgs = 0;
  A.core.on('rep', () => {}); // (alice only sends)
  const origBroadcast = A.core.broadcast.bind(A.core);
  A.core.broadcast = (ch, d, o) => { if (ch === 'rep') { bytes += d.length; msgs++; if (d[0] === 2) v2msgs++; } return origBroadcast(ch, d, o); };
  net.run(seconds * 1000, 1000 / 60, () => {
    ca.step(1 / 60); ra.fixedUpdate(1 / 60); rb.fixedUpdate(1 / 60); cb.step(1 / 60);
    if (++steps > 120 && cb.target) maxErr = Math.max(maxErr, Math.abs(ca.position.x - cb.position.x));
  });
  ra.dispose(); rb.dispose();
  return { maxErr, bytesPerMsg: bytes / Math.max(1, msgs), v2share: v2msgs / Math.max(1, msgs), target: cb.target };
}

const tests = [
  ['snapshot codec roundtrip + size', () => {
    const s = { p: [123.456, 7.89, -1000.5], q: [0.1, 0.7, -0.1, 0.7], v: [33.3, -1, 5], w: [0.5, -2, 1], c: [0.75, 0, -0.3, 1, 0], h: 0.66, n: 0.25, rpm: 5123, wr: 1, dm: 0.4, parts: ['hood'] };
    const ex = extrasOf(s);
    assert(ex === '{"dm":0.4,"parts":["hood"]}', 'extras ' + ex);
    const b = encodeSnapshots(1234567.5, [{ id: 'player-abc-1', s, extras: '' }]);
    assert(b.length < 70, 'compact: ' + b.length + ' bytes');
    const d = decodeSnapshots(b);
    const o = d.cars[0].s;
    assert(d.t === 1234567.5 && d.cars[0].id === 'player-abc-1', 'header');
    assert(Math.abs(o.p[0] - 123.456) < 1e-3 && Math.abs(o.v[0] - 33.3) < 0.01 && Math.abs(o.c[0] - 0.75) < 0.01 && o.wr === 1 && o.c[3] === 1, 'values');
    const ql = Math.hypot(...s.q);
    assert(Math.abs(o.q[1] - 0.7 / ql) < 1e-3, 'quat');
    const b2 = encodeSnapshots(1, [{ id: 'x', s, extras: ex }]);
    assert(decodeSnapshots(b2).cars[0].extras.parts[0] === 'hood', 'extras roundtrip');
    // bandwidth budget: 20 cars at 25 Hz to 19 peers worst case (leader owning 11 cars, 10 humans)
    const big = encodeSnapshots(1, Array.from({ length: 12 }, (_, i) => ({ id: 'ai' + i, s, extras: '' })));
    const perCar = big.length / 12;
    assert(perCar < 55, 'per car ' + perCar.toFixed(1));
    const kbpsTypical = (perCar + 50) * 25 * 19 * 8 / 1000; // one car to 19 peers incl. header
    assert(kbpsTypical < 600, 'typical upload ' + kbpsTypical.toFixed(0) + ' kbps');
  }],

  ['snapshot codec: quaternion / heading precision (random rotations, all headings, both signs)', () => {
    let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    const r4 = (x) => Math.round(x * 10000) / 10000; // Car.getNetState() rounding
    const angle = (a, b) => { const la = Math.hypot(...a), lb = Math.hypot(...b); const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) / (la * lb); return 2 * Math.acos(Math.min(1, d)); };
    const yaw = (q) => { const [x, y, z, w] = q; return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)); }; // heading of local +Z
    let maxA = 0, maxYaw = 0;
    const qs = [];
    for (let i = 0; i < 4000; i++) { // uniform random rotations (Shoemake)
      const u1 = rnd(), u2 = rnd() * 2 * Math.PI, u3 = rnd() * 2 * Math.PI;
      qs.push([Math.sqrt(1 - u1) * Math.sin(u2), Math.sqrt(1 - u1) * Math.cos(u2), Math.sqrt(u1) * Math.sin(u3), Math.sqrt(u1) * Math.cos(u3)]);
    }
    for (let h = -360; h <= 360; h += 0.5) { const a = h * Math.PI / 360; qs.push([0, Math.sin(a), 0, Math.cos(a)], [0, -Math.sin(a), 0, -Math.cos(a)]); }
    for (let i = 0; i < qs.length; i += 12) {
      const batch = qs.slice(i, i + 12).map((q, k) => ({ id: 'c' + k, s: { p: [1, 2, 3], q: q.map(r4), v: [0, 0, 0], w: [0, 0, 0], c: [] }, extras: '' }));
      const d = decodeSnapshots(encodeSnapshots(0, batch));
      for (let k = 0; k < batch.length; k++) {
        const q = qs[i + k], o = d.cars[k].s.q;
        maxA = Math.max(maxA, angle(q, o));
        const dy = Math.abs(Math.atan2(Math.sin(yaw(o) - yaw(q)), Math.cos(yaw(o) - yaw(q))));
        if (Math.abs(1 - 2 * (q[0] * q[0] + q[2] * q[2])) > 0.05) maxYaw = Math.max(maxYaw, dy); // heading undefined when nose points straight up/down
      }
    }
    console.log(`       codec: max rotation error ${(maxA * 180 / Math.PI).toFixed(4)} deg, max heading error ${(maxYaw * 180 / Math.PI).toFixed(4)} deg over ${qs.length} quats`);
    assert(maxA * 180 / Math.PI < 0.05, 'quat precision ' + (maxA * 180 / Math.PI) + ' deg');
    assert(maxYaw * 180 / Math.PI < 1, 'heading precision ' + (maxYaw * 180 / Math.PI) + ' deg');
  }],

  ['interpolation: heading through +-180 deg wrap and quaternion sign flips stays on the shortest arc', () => {
    const net = { localId: 'me', inRoom: true, time: () => 0, broadcast() {}, on() { return () => {}; }, connectedPeerIds: () => [] };
    const rep = new Replicator(net, { isOnline: true, state: null });
    const car = new FakeCar('car1'); rep.addCar(car, 'other');
    const e = rep.cars.get('car1');
    const yawRate = 2.5; // rad/s, snapshots every 40 ms, Rapier may hand out either quaternion sign: alternate it
    for (let i = 0; i < 60; i++) {
      const a = (2.6 + yawRate * i * 0.04) / 2, sg = i % 2 ? -1 : 1;
      e.buf.push({ tl: i * 40, t: i * 40, s: { p: [0, 0, 0], q: [0, Math.sin(a) * sg, 0, Math.cos(a) * sg], v: [0, 0, 0], w: [0, yawRate, 0], c: [0, 0, 0, 0, 0], h: 1, n: 0, rpm: 0, wr: 0 } });
    }
    let maxErr = 0;
    for (let rt = 5; rt < 2300; rt += 7) {
      const T = rep._sample(e, rt);
      const want = 2.6 + yawRate * rt / 1000;
      const got = 2 * Math.atan2(T.q[1], T.q[3]);
      maxErr = Math.max(maxErr, Math.abs(Math.atan2(Math.sin(got - want), Math.cos(got - want))));
      assert(Math.abs(Math.hypot(...T.q) - 1) < 1e-9, 'normalized');
    }
    console.log(`       interpolated heading max error ${(maxErr * 180 / Math.PI).toFixed(3)} deg`);
    assert(maxErr * 180 / Math.PI < 0.5, 'interpolated heading error ' + (maxErr * 180 / Math.PI).toFixed(2) + ' deg');
    // late snapshots (underrun): heading is extrapolated with the angular velocity (<= 120 ms), position with velocity (<= 250 ms)
    let maxExt = 0;
    for (const late of [30, 80, 120, 240]) {
      const rt = 59 * 40 + late;
      const T = rep._sample(e, rt);
      const want = 2.6 + yawRate * (59 * 40 + Math.min(120, late)) / 1000, got = 2 * Math.atan2(T.q[1], T.q[3]);
      maxExt = Math.max(maxExt, Math.abs(Math.atan2(Math.sin(got - want), Math.cos(got - want))));
      assert(T.w[1] === yawRate, 'angular velocity kept while extrapolating');
    }
    console.log(`       extrapolated heading (30..240 ms late) max error ${(maxExt * 180 / Math.PI).toFixed(3)} deg`);
    assert(maxExt * 180 / Math.PI < 0.5, 'extrapolated heading error ' + (maxExt * 180 / Math.PI).toFixed(2) + ' deg (rotation held instead of extrapolated?)');
    // owner silent > 250 ms (crash / disconnect before the AI takeover): the target is held still, without velocities
    const H = rep._sample(e, 59 * 40 + 1500);
    assert(H.w[1] === 0 && H.v[0] === 0 && H.v[1] === 0 && H.v[2] === 0, 'held target has zero velocities');
  }],

  ['snapshot codec v2: precision, slow block, id keyframes, size, far-position fallback', () => {
    let seed = 99; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    let maxQ = 0, maxP = 0;
    for (let i = 0; i < 3000; i++) {
      const u1 = rnd(), u2 = rnd() * 2 * Math.PI, u3 = rnd() * 2 * Math.PI;
      const q = [Math.sqrt(1 - u1) * Math.sin(u2), Math.sqrt(1 - u1) * Math.cos(u2), Math.sqrt(u1) * Math.sin(u3), Math.sqrt(u1) * Math.cos(u3)].map((x) => (rnd() < 0.5 ? -x : x));
      const p = [(rnd() - 0.5) * 30000, rnd() * 300 - 50, (rnd() - 0.5) * 30000];
      const s = { p, q, v: [1, 2, 3], w: [0, 1, 0], c: [0.5, 0, 0.2, 0, 1], h: 0.5, n: 0.5, rpm: 3000, wr: 0, sc: 0.4 };
      const d = decodeSnapshots(encodeSnapshots(0, [{ id: 'x', s, extras: '', handle: 3, sendId: false, slow: false }], { v: 2, gen: 9 }));
      const o = d.cars[0].s;
      maxQ = Math.max(maxQ, quatAngle(q, o.q));
      maxP = Math.max(maxP, Math.abs(o.p[0] - p[0]), Math.abs(o.p[1] - p[1]), Math.abs(o.p[2] - p[2]));
      assert(d.v === 2 && d.gen === 9 && d.cars[0].handle === 3 && d.cars[0].id === null, 'v2 header/handle');
      assert(Math.abs(Math.hypot(...o.q) - 1) < 1e-4, 'unit quaternion');
    }
    console.log(`       v2: max rotation error ${(maxQ * 180 / Math.PI).toFixed(4)} deg, max position error ${(maxP * 1000).toFixed(2)} mm (incl. f32 fallback beyond 16 km)`);
    assert(maxQ * 180 / Math.PI < 0.01, 'v2 quaternion precision');
    assert(maxP < 0.002, 'v2 position precision ' + maxP);
    // slow block + id keyframe + unknown extras
    const s = { p: [10, 1, -20], q: [0, 0.7071, 0, 0.7071], v: [5, 0, 0], w: [0, 0, 0], c: [1, 0, 0, 1, 0], h: 0.9, n: 0.1, rpm: 6000, wr: 1, sc: 1, g: -1, ex: 1, de: 1, dm: 0x1abc, eh: 0.35, dz: [0.1, 0.9, 0, 1], future: [1, 2] };
    const ex = extrasOf(s, KNOWN2);
    assert(ex === '{"future":[1,2]}', 'only unknown fields as JSON: ' + ex);
    const d = decodeSnapshots(encodeSnapshots(5, [{ id: 'player-abc-1', s, extras: ex, handle: 7, sendId: true, slow: true }], { v: 2, gen: 1 }));
    const c = d.cars[0];
    assert(c.id === 'player-abc-1' && c.handle === 7 && c.s.wr === 1 && Math.abs(c.s.sc - 1) < 0.01, 'id + flags');
    assert(c.slow.g === -1 && c.slow.ex === 1 && c.slow.de === 1 && c.slow.dm === 0x1abc && Math.abs(c.slow.eh - 0.35) < 0.01 && Math.abs(c.slow.dz[1] - 0.9) < 0.01, 'slow block ' + JSON.stringify(c.slow));
    assert(c.extras.future[1] === 2, 'extras');
    // size: steady-state per car (no id, no slow block) vs v1
    const base = { p: [123.4, 7.8, -1000.5], q: [0.1, 0.7, -0.1, 0.7], v: [33, -1, 5], w: [0.5, -2, 1], c: [0.75, 0, -0.3, 1, 0], h: 0.66, n: 0.25, rpm: 5123, wr: 0, sc: 0 };
    const cars = Array.from({ length: 12 }, (_, i) => ({ id: 'ai' + i, s: base, extras: '', handle: i, sendId: false, slow: false }));
    const v2 = encodeSnapshots(1, cars, { v: 2, gen: 0 }).length, v1 = encodeSnapshots(1, cars).length;
    console.log(`       12 cars: v1 ${v1} B (${(v1 / 12).toFixed(1)}/car), v2 ${v2} B (${(v2 / 12).toFixed(1)}/car)`);
    assert(v2 / 12 < 40, 'v2 per car ' + (v2 / 12).toFixed(1));
    assert(SNAP_VERSION === 2, 'version');
  }],

  ['replication over v2 (all peers new) and v1 fallback (a peer on an older build)', () => {
    const both = replicate({ capsA: { sv: 2 }, capsB: { sv: 2 } });
    const mixed = replicate({ capsA: { sv: 2 }, capsB: null });
    console.log(`       v2: ${both.bytesPerMsg.toFixed(1)} B/msg (v2 share ${(both.v2share * 100).toFixed(0)}%), follow err ${both.maxErr.toFixed(2)} m; mixed room: v1 share ${((1 - mixed.v2share) * 100).toFixed(0)}%, ${mixed.bytesPerMsg.toFixed(1)} B/msg, err ${mixed.maxErr.toFixed(2)} m`);
    assert(both.v2share > 0.9 && both.maxErr < 4 && both.target && both.target.dm === 0, 'v2 replication');
    assert(mixed.v2share === 0 && mixed.maxErr < 4, 'older peer present -> v1 only');
    assert(both.bytesPerMsg < mixed.bytesPerMsg * 0.8, 'v2 smaller');
  }],

  ['sender hitches: catch-up steps are stamped with step time, the remote car stays smooth', () => {
    const net = new SimNet({ seed: 3, loss: 0, latency: 30, jitter: 5 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob');
    A.core.caps = { sv: 2 }; B.core.caps = { sv: 2 };
    for (const n of [A, B]) n.core.setRoom('ROOMH');
    B.core.addProbe(B.transport, 'A', 'lan');
    net.run(2000);
    const sess = { state: { players: { c: { ownerId: 'alice' } } } };
    const ra = new Replicator(netApi(A), sess), rb = new Replicator(netApi(B), sess);
    const ca = new FakeCar('c'), cb = new FakeCar('c');
    ra.addCar(ca, 'alice'); rb.addCar(cb, 'alice');
    let step = 0, owed = 0, maxJump = 0, last = null;
    net.run(9000, 1000 / 60, () => {
      step++;
      // owner: a 120 ms hitch every 1.5 s, then the loop catches up (7 steps in one frame)
      if (step % 90 < 7) owed++;
      else { for (let i = 0; i <= owed; i++) { ca.step(1 / 60); ra.fixedUpdate(1 / 60); } owed = 0; }
      rb.fixedUpdate(1 / 60); cb.step(1 / 60);
      if (step > 240 && cb.target) { if (last !== null) maxJump = Math.max(maxJump, Math.abs(cb.position.x - last)); last = cb.position.x; }
    });
    ra.dispose(); rb.dispose();
    console.log(`       owner hitches 120 ms every 1.5 s: remote max per-step move ${maxJump.toFixed(3)} m (smooth = ${(10 / 60).toFixed(3)} m)`);
    assert(maxJump < 10 / 60 * 2.5, 'remote judders after owner hitches: ' + maxJump.toFixed(3) + ' m/step');
  }],

  ['timelines survive clock jumps (first sync after a late load / big correction / sender restart)', () => {
    // FIX-NETVIS root cause #1: the timeline used net.time(), which jumps by the PCs' clock difference at the first sync.
    // A receiver whose clock jumped back 20 s dropped every snapshot and froze all remote cars for ~19 s.
    const probe = ({ rxJumpAt = -1, rxJump = 0, txJumpAt = -1, txJump = 0 }) => {
      let wall = 1e6, rxOff = 0, txOff = 0, h = null;
      const net = { localId: 'rx', inRoom: true, time: () => wall + rxOff, localTime: () => wall, broadcast() {}, on(c, f) { if (c === 'rep') h = f; return () => {}; }, connectedPeerIds: () => ['tx'] };
      const rep = new Replicator(net, { isOnline: true, state: null });
      const car = { id: 'c', isLocal: false, position: { x: 0, y: 0, z: 0 }, setAuthority() {}, applyNetTarget(t) { this.t = t; }, getNetState() {} };
      rep.addCar(car, 'tx');
      let x = 0, worst = 0;
      for (let step = 0; step < 60 * 30; step++) {
        wall += 1000 / 60; x += 20 / 60;
        if (step === rxJumpAt) rxOff += rxJump;
        if (step === txJumpAt) txOff += txJump; // sender stamping a jumping clock (old build / restart)
        if (step % 2 === 0) h(encodeSnapshots(wall + txOff, [{ id: 'c', s: { p: [x, 0, 0], q: [0, 0, 0, 1], v: [20, 0, 0], w: [0, 0, 0], c: [] }, extras: '' }]), 'tx');
        rep.fixedUpdate(1 / 60);
        if (step > 120) worst = Math.max(worst, x - (car.t ? car.t.p[0] : 0));
      }
      rep.dispose();
      return worst;
    };
    const cases = [['none', {}], ['receiver -20 s', { rxJumpAt: 600, rxJump: -20000 }], ['receiver +20 s', { rxJumpAt: 600, rxJump: 20000 }],
      ['receiver -3 s', { rxJumpAt: 600, rxJump: -3000 }], ['sender -20 s', { txJumpAt: 600, txJump: -20000 }], ['sender +20 s', { txJumpAt: 600, txJump: 20000 }]];
    const out = [];
    for (const [name, c] of cases) { const w = probe(c); out.push(`${name}: ${w.toFixed(1)} m`); assert(w < 8, `${name}: remote car fell ${w.toFixed(1)} m behind (frozen timeline)`); }
    console.log('       worst lag behind the owner: ' + out.join(', '));
  }],

  ['replication: remote car follows smoothly under loss/jitter; ownership hand-over', () => {
    const net = new SimNet({ seed: 21, loss: 0.1, latency: 40, jitter: 40 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob');
    for (const n of [A, B]) n.core.setRoom('ROOMZ');
    B.core.addProbe(B.transport, 'A', 'lan');
    net.run(2000);
    const sessA = { state: { players: { car1: { ownerId: 'alice' } } } };
    const sessB = { state: { players: { car1: { ownerId: 'alice' } } } };
    const ra = new Replicator(netApi(A), sessA), rb = new Replicator(netApi(B), sessB);
    const ca = new FakeCar('car1'), cb = new FakeCar('car1');
    ra.addCar(ca, 'alice'); rb.addCar(cb, 'alice');
    assert(ca.isLocal && !cb.isLocal, 'authority');
    let maxErr = 0, steps = 0, maxJump = 0, lastX = null;
    net.run(6000, 1000 / 60, () => {
      ca.step(1 / 60); ra.fixedUpdate(1 / 60); rb.fixedUpdate(1 / 60); cb.step(1 / 60);
      steps++;
      if (steps > 120 && cb.target) {
        const behind = ca.position.x - cb.position.x; // remote lags by latency + buffer
        maxErr = Math.max(maxErr, Math.abs(behind));
        if (lastX !== null) maxJump = Math.max(maxJump, Math.abs(cb.position.x - lastX));
        lastX = cb.position.x;
      }
    });
    assert(cb.target && cb.target.dm === 0, 'target incl. extras');
    assert(maxErr < 10 * 0.4, 'remote within 0.4 s of motion: ' + maxErr.toFixed(2) + ' m');
    assert(maxJump < 10 / 60 * 3, 'smooth (max per-step jump ' + maxJump.toFixed(3) + ' m)');
    // teleport (respawn): remote must cut, never sweep through intermediate positions
    ca.position.x += 500;
    let swept = false; const x0 = cb.position.x;
    net.run(1000, 1000 / 60, () => {
      ca.step(1 / 60); ra.fixedUpdate(1 / 60); rb.fixedUpdate(1 / 60); cb.step(1 / 60);
      if (cb.position.x > x0 + 30 && cb.position.x < x0 + 450) swept = true;
    });
    assert(!swept && cb.position.x > x0 + 450, 'teleport is a cut: ' + (cb.position.x - x0).toFixed(1));
    // hand over to bob (e.g. leader migration)
    rb.setOwner('car1', 'bob'); ra.setOwner('car1', 'bob');
    assert(cb.isLocal && !ca.isLocal, 'ownership swapped');
    const xHand = cb.position.x;
    net.run(2000, 1000 / 60, () => { cb.step(1 / 60); rb.fixedUpdate(1 / 60); ra.fixedUpdate(1 / 60); ca.step(1 / 60); });
    assert(cb.position.x > xHand + 15, 'new owner simulates');
    assert(Math.abs(ca.position.x - cb.position.x) < 4, 'old owner now follows: ' + (cb.position.x - ca.position.x).toFixed(2));
    // reliable gameplay events
    const got = [];
    rb.onEvent('hit', (d, from) => got.push([d, from]));
    ra.sendEvent('hit', { power: 3 });
    net.run(500);
    assert(got.length === 1 && got[0][0].power === 3 && got[0][1] === 'alice', 'event');
    ra.dispose(); rb.dispose();
  }],
];

runTests(tests);
