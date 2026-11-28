// Node tests for stunt ghosts + distinct player colours (no electron): node src/modes/stunts/ghosts.test.mjs
import * as THREE from 'three';
import {
  makePose, encodePose, decodePose, makeScratch, packQuat, unpackQuat, ghostRate, makeTimeline, timelineArrive, timelineDelay,
  MAX_BYTES, HEADER_BYTES, CAR_BYTES, RAG_N, PACKET_OVERHEAD, GHOST_BUDGET_KBPS, MIN_HZ, MAX_HZ,
} from './ghostcodec.js';
import { resolveAutoColor, autoColorFor, AUTO_COLORS } from '../../ui/playerColors.js';

let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL ' + msg); } };

// ------------------------------------------------------------------ quaternion packing
{
  let worst = 0;
  const q = new THREE.Quaternion(), r = new Float64Array(4), a = new Float64Array(4);
  for (let i = 0; i < 20000; i++) {
    q.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
    a[0] = q.x; a[1] = q.y; a[2] = q.z; a[3] = q.w;
    unpackQuat(packQuat(a, 0), r, 0);
    const dot = Math.abs(q.x * r[0] + q.y * r[1] + q.z * r[2] + q.w * r[3]);
    worst = Math.max(worst, 2 * Math.acos(Math.min(1, dot)) * 180 / Math.PI);
  }
  console.log(`quat 32-bit smallest-three: worst error ${worst.toFixed(3)} deg`);
  ok(worst < 0.25, 'quat error < 0.25 deg');
  a[0] = 0; a[1] = 0; a[2] = 0; a[3] = 0; unpackQuat(packQuat(a, 0), r, 0); ok(Math.abs(r[3] - 1) < 1e-3, 'degenerate quat -> identity');
}

// ------------------------------------------------------------------ pose round trip
{
  const P = makePose(), D = makePose(), buf = new Uint8Array(MAX_BYTES), dv = new DataView(buf.buffer), sc = makeScratch();
  P.phase = 1; P.attempt = 2; P.hz = 12; P.t = 123456.7; P.seated = true; P.rag = false;
  P.cp.set([101.25, 3.5, -2210.125]); P.cq.set([0, 0.7071068, 0, 0.7071068]); P.cv.set([31.234, -2.5, 0.004]);
  let n = encodePose(P, buf, dv);
  ok(n === HEADER_BYTES + CAR_BYTES && n === 30, 'car-only message is 30 bytes (got ' + n + ')');
  ok(decodePose(buf.slice(0, n), D, sc), 'decode car-only');
  ok(D.phase === 1 && D.attempt === 2 && D.hz === 12 && D.t === 123456 && D.seated && !D.rag, 'header fields');
  ok(Math.abs(D.cp[0] - 101.25) < 1e-3 && Math.abs(D.cp[2] + 2210.125) < 1e-3, 'car position');
  ok(Math.abs(D.cv[0] - 31.23) < 0.006 && Math.abs(D.cv[1] + 2.5) < 0.006, 'car velocity cm/s');
  ok(Math.abs(Math.abs(D.cq[1]) - 0.7071) < 0.002, 'car quat');
  P.phase = 2; P.rag = true; P.seated = false;
  P.rp.set([110, 9.75, -2200]); P.rv.set([20, 15, -1]);
  for (let k = 0; k < RAG_N; k++) { const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(k * 0.3, k * 0.2, -k * 0.1)); P.rq.set([q.x, q.y, q.z, q.w], k * 4); }
  n = encodePose(P, buf, dv);
  ok(n === MAX_BYTES && n === 92, 'car+ragdoll message is 92 bytes (got ' + n + ')');
  ok(decodePose(buf.slice(0, n), D, sc), 'decode car+ragdoll');
  ok(D.rag && !D.seated && D.phase === 2 && Math.abs(D.rp[1] - 9.75) < 1e-4 && Math.abs(D.rv[1] - 15) < 0.006, 'ragdoll block');
  let qe = 0; for (let k = 0; k < RAG_N * 4; k += 4) qe = Math.max(qe, 1 - Math.abs(D.rq[k] * P.rq[k] + D.rq[k + 1] * P.rq[k + 1] + D.rq[k + 2] * P.rq[k + 2] + D.rq[k + 3] * P.rq[k + 3]));
  ok(qe < 1e-5, 'ragdoll quats');
  // robustness
  const bad = buf.slice(0, n); bad[0] = 9; ok(!decodePose(bad, D, sc), 'unknown version ignored');
  ok(!decodePose(buf.slice(0, 50), D, sc), 'truncated ragdoll message ignored');
  ok(!decodePose(new Uint8Array(3), D, sc), 'tiny message ignored');
  ok(!decodePose(null, D, sc), 'null ignored');
  const nan = buf.slice(0, n); new DataView(nan.buffer).setFloat32(8, NaN, true); ok(!decodePose(nan, D, sc), 'NaN position ignored');
}

// ------------------------------------------------------------------ send-rate policy (bandwidth)
{
  const rows = [];
  for (const peers of [1, 2, 3, 5, 9, 19]) {
    const car = ghostRate(30, peers), rag = ghostRate(92, peers);
    const kCar = (30 + PACKET_OVERHEAD) * 8 * peers * car / 1000, kRag = (92 + PACKET_OVERHEAD) * 8 * peers * rag / 1000;
    rows.push(`peers=${peers}: car ${car} Hz ${kCar.toFixed(1)} kbps | car+rag ${rag} Hz ${kRag.toFixed(1)} kbps`);
    ok(car >= MIN_HZ && car <= MAX_HZ && rag >= MIN_HZ && rag <= MAX_HZ, 'rate within bounds');
    if (rag > MIN_HZ) ok(kRag <= GHOST_BUDGET_KBPS + 1e-9, `budget kept at ${peers} peers`);
  }
  console.log('ghost upload per sender (incl. ' + PACKET_OVERHEAD + ' B packet overhead):\n  ' + rows.join('\n  '));
  ok(ghostRate(92, 1) === MAX_HZ, '2 players: full 15 Hz');
  ok(ghostRate(92, 0) === 0, 'no peers: no rate');
}

// ------------------------------------------------------------------ receiver timeline
{
  const tl = makeTimeline();
  let t = 1000, worst = 0;
  const lat = 40, skew = 5e12; // receiver clock is 5e12 ms "ahead" (different machine / epoch): only differences matter
  for (let i = 0; i < 200; i++) {
    t += 100; // 10 Hz
    const jitter = Math.random() * 30;
    const tlv = timelineArrive(tl, t, t + skew + lat + jitter);
    worst = Math.max(worst, Math.abs(tlv - (t + skew + lat)));
  }
  const d = timelineDelay(tl);
  console.log(`timeline: interval=${tl.interval.toFixed(0)} jit=${tl.jit.toFixed(1)} delay=${d.toFixed(0)} ms, worst playout error ${worst.toFixed(1)} ms`);
  ok(Math.abs(tl.interval - 100) < 5, 'interval learned');
  ok(d >= 150 && d <= 400, 'delay covers 10 Hz + jitter');
  ok(worst < 40, 'timeline tracks min offset');
  // sender restarted (stamps jump back by 20 s): re-based instead of dropping 20 s of poses
  const before = timelineArrive(tl, t + 100, t + 100 + skew + lat);
  const after = timelineArrive(tl, 50, t + 200 + skew + lat);
  ok(Math.abs(after - before - 100) < 50, 'sender restart re-bases the timeline');
}

// ------------------------------------------------------------------ interpolation through the real receiver (no visuals in node)
{
  globalThis.performance ??= { now: () => Date.now() };
  let ghostsMod = null;
  try { ghostsMod = await import('./ghosts.js'); } catch (e) { console.log('(ghosts.js not importable in node: ' + (e.message || e) + ')'); }
  if (ghostsMod) {
    let clock = 10000;
    const handlers = {};
    const net = { localId: 'me', inRoom: true, localTime: () => clock, on: (ch, fn) => { handlers[ch] = fn; return () => {}; }, connectedPeerIds: () => ['bob'], broadcast: () => 1 };
    const scene = { add() {}, remove() {} };
    const session = { isOnline: true, state: { players: { me: { id: 'me', name: 'Me' }, bob: { id: 'bob', name: 'Bob', color: '#1e5fd4', carId: 'brute' }, ai0: { id: 'ai0', isAI: true } } } };
    const mode = { ctx: { net, scene, session, camera: null }, localId: 'me', phase: 'runup', started: true, localCar: null, attempt: 1 };
    const origErr = console.error; console.error = () => {};
    const G = new ghostsMod.StuntGhosts(mode);
    console.error = origErr;
    const P = makePose(), buf = new Uint8Array(MAX_BYTES), dv = new DataView(buf.buffer);
    const send = (tSend, x, vx, attempt = 1, rag = false) => {
      P.t = tSend; P.attempt = attempt; P.phase = rag ? 2 : 0; P.rag = rag; P.hz = 10;
      P.cp.set([x, 1, 0]); P.cv.set([vx, 0, 0]); P.cq.set([0, 0, 0, 1]);
      if (rag) { P.rp.set([x, 5, 0]); P.rv.set([vx, 0, 0]); for (let k = 0; k < RAG_N; k++) P.rq.set([0, 0, 0, 1], k * 4); }
      const n = encodePose(P, buf, dv);
      handlers.gst(buf.slice(0, n), 'bob');
    };
    // 10 Hz, constant 20 m/s along x, 50 ms latency
    for (let i = 0; i < 30; i++) { clock = 10000 + i * 100 + 50; send(i * 100, i * 2, 20); }
    const tr = G.tracks.get('bob');
    ok(!!tr && tr.rx === 30, 'track receives poses');
    ok(!G.tracks.has('ai0'), 'no ghost for AI');
    let maxErr = 0;
    for (let f = 0; f < 30; f++) {
      clock = 10000 + 2950 + f * 7; // frames between packets: playout must be smooth (straight line)
      G._sample(tr, clock);
      const rt = clock - timelineDelay(tr.tl) - (10000 + 50); // sender time being shown
      maxErr = Math.max(maxErr, Math.abs(tr.cp.x - rt / 1000 * 20));
    }
    console.log(`interpolation: max error vs. true path ${maxErr.toFixed(3)} m (delay ${timelineDelay(tr.tl).toFixed(0)} ms)`);
    ok(maxErr < 0.05, 'Hermite interpolation follows the path');
    // a late packet from attempt 1 after attempt 2 started is dropped; attempt 2 resets the buffer
    clock += 100; send(3100, 0, 0, 2);
    ok(tr.attempt === 2 && tr.buf.length === 1, 'new attempt resets the timeline');
    send(2900, 58, 20, 1);
    ok(tr.buf.length === 1 && tr.attempt === 2, 'late packet of the previous attempt dropped');
    // ragdoll samples
    for (let i = 0; i < 10; i++) { clock += 100; send(3200 + i * 100, i, 10, 2, true); }
    G._sample(tr, clock);
    ok(tr.hasRag && tr.rp.y === 5, 'ragdoll pose sampled');
    // the sender restarted (attempt counter back to 1 for > 1.5 s): the ghost follows instead of ignoring it forever
    for (let i = 0; i < 25; i++) { clock += 100; send(100 + i * 100, i, 10, 1); }
    ok(tr.attempt === 1 && tr.buf.length > 3, 'sender restart (lower attempt for 1.5 s) is followed');
    G.dispose();
  }
}

// ------------------------------------------------------------------ distinct player colours
{
  ok(autoColorFor('abc') === autoColorFor('abc'), 'auto colour deterministic');
  const ids = ['k3j2h1', 'zz9a', 'p0q1r2', 'host-1', 'join-2', 'x', 'y', 'z'];
  const seen = new Set(ids.map(autoColorFor));
  console.log(`auto colours for ${ids.length} ids: ${seen.size} distinct before de-dup`);
  // a room where every human starts with the same red: everyone converges to distinct colours
  const players = {};
  ids.forEach((id, i) => { players[id] = { id, joinedAt: 100 + i, color: '#d42a1e' }; });
  players.ai0 = { id: 'ai0', isAI: true, color: '#1e5fd4', joinedAt: 0 };
  for (let round = 0; round < ids.length + 1; round++) for (const id of ids) players[id].color = resolveAutoColor(players, id);
  const final = ids.map((id) => players[id].color);
  ok(new Set(final).size === ids.length, 'all humans distinct after convergence: ' + final.join(','));
  ok(final.every((c) => AUTO_COLORS.includes(c)), 'only bright auto colours');
  // stable: another round changes nothing
  ok(ids.every((id) => resolveAutoColor(players, id) === players[id].color), 'converged state is stable');
  // earlier joiner keeps its colour, the later one moves
  const two = { a: { id: 'a', joinedAt: 1, color: autoColorFor('b') }, b: { id: 'b', joinedAt: 2, color: '' } };
  ok(resolveAutoColor(two, 'b') !== autoColorFor('b'), 'later joiner yields a taken colour');
  ok(resolveAutoColor({ a: { id: 'a', joinedAt: 1 }, b: { id: 'b', joinedAt: 2, color: autoColorFor('a') } }, 'a') === autoColorFor('a'), 'earlier joiner keeps its colour');
}

// ------------------------------------------------------------------ CPU cars never wear a human's paint (SessionCore._fillAI)
{
  const { SessionCore } = await import('../../net/SessionCore.js');
  const { EventBus } = await import('../../core/events.js');
  const { makeRng } = await import('../../core/rng.js');
  const palette = ['#d42a1e', '#1e5fd4', '#f2c41a', '#1f9e3c', '#f07a12', '#e8e8e8', '#202020', '#8a1fd4'];
  const net = { localId: 'me', inRoom: false, time: () => Date.now(), localTime: () => Date.now(), broadcast() { return 0; }, send() { return false; }, on() { return () => {}; }, isConnected: () => true, connectedPeerIds: () => [] };
  let bad = 0, total = 0;
  for (let k = 0; k < 20; k++) {
    const human = palette[k % palette.length];
    const s = new SessionCore(net, { bus: new EventBus(), settings: { playerName: 'Me', carId: 'brute', carColor: human }, makeRng, carSpecs: [{ id: 'brute' }], carColors: palette, aiNames: ['A', 'B', 'C'], catalog: () => ({ circuits: [], arenas: [], derbies: [], stunts: [] }), protocol: 1, version: 't', randomId: () => 'sid' + k });
    s.startOffline({ aiCount: 19 });
    for (const p of Object.values(s.state.players)) if (p.isAI) { total++; if (p.color === human) bad++; }
    s.dispose?.();
  }
  ok(total > 300 && bad === 0, `no AI car wears the human's paint (${bad}/${total})`);
}

console.log(`\nghosts.test: ${passes} passed, ${fails} failed`);
if (fails) process.exit(1);
