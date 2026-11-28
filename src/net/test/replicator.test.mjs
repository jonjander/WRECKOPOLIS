// Snapshot codec + Replicator interpolation tests (no three/rapier: fake cars). Run: node src/net/test/replicator.test.mjs
import { SimNet, assert, runTests } from './sim.mjs';
import { encodeSnapshots, decodeSnapshots, extrasOf } from '../snapcodec.js';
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
    localId: node.id, inRoom: true, time: () => core.time(), broadcast: (c, d, o) => core.broadcast(c, d, o), send: (p, c, d, o) => core.send(p, c, d, o),
    on: (c, f) => core.on(c, f), connectedPeerIds: () => core.connectedPeerIds(), isConnected: (x) => core.isConnected(x),
  };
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
