// Transport/reliability/relay/clock tests. Run: node src/net/test/mesh.test.mjs
import { SimNet, assert, runTests } from './sim.mjs';
import { normalizeRoomCode, makeRoomCode, parseAddress, encodePacket, decodePacket } from '../proto.js';
import { runOneWay } from './oneway.mjs';

function connect(net, nodes, room = 'ABCDE') {
  for (const n of nodes) n.core.setRoom(room);
  // seed each node with a probe to the first node (like joining via LAN beacon)
  for (const n of nodes.slice(1)) n.core.addProbe(n.transport, nodes[0].addr, 'lan');
}

function collect(node, channels) {
  const got = {};
  for (const ch of channels) { got[ch] = []; node.core.on(ch, (d, from) => got[ch].push({ d, from })); }
  return got;
}

const tests = [
  ['room codes + address parsing', () => {
    for (let i = 0; i < 200; i++) { const c = makeRoomCode(); assert(normalizeRoomCode(c) === c, 'roundtrip ' + c); }
    assert(normalizeRoomCode(' acd-ef ') === 'ACDEF', 'normalize');
    assert(normalizeRoomCode('A0C1E') === 'AQCTE', 'lookalikes');
    assert(normalizeRoomCode('ABC') === null, 'short');
    assert(parseAddress('192.168.1.5:47810').port === 47810, 'ip:port');
    assert(parseAddress('10.0.0.1', 47810).port === 47810, 'default port');
    assert(parseAddress('ACDEF') === null, 'room code is not an address');
    const pk = encodePacket({ room: 'ABCDE', from: 'me', to: 'you', epoch: 7, myLink: 1, yourLink: 2, seq: 9, lflags: 1, acks: [1, 2, 3], msgs: [{ channel: 'x', reliable: true, id: 5, cseq: 6, payload: new Uint8Array([1, 2, 3]) }] }, 1);
    const d = decodePacket(pk);
    assert(d.room === 'ABCDE' && d.from === 'me' && d.acks.length === 3 && d.msgs[0].cseq === 6 && d.seq === 9 && d.lflags === 1, 'codec');
  }],

  ['reliable ordered delivery under 20% loss + 150ms jitter (reordering)', () => {
    const net = new SimNet({ seed: 42, loss: 0.2, latency: 30, jitter: 150 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob');
    connect(net, [A, B]);
    net.run(3000);
    assert(A.core.isConnected('bob') && B.core.isConnected('alice'), 'connected');
    const got = collect(B, ['c1', 'c2', 'big']);
    const gotA = collect(A, ['back']);
    const N = 400;
    for (let i = 0; i < N; i++) {
      A.core.send('bob', i % 2 ? 'c1' : 'c2', { i }, { reliable: true });
      if (i % 50 === 0) A.core.send('bob', 'big', { i, blob: 'x'.repeat(20000 + i) }, { reliable: true });
      if (i % 3 === 0) B.core.send('alice', 'back', { i }, { reliable: true });
      net.run(10);
    }
    net.run(15000);
    const c1 = got.c1.map((x) => x.d.i), c2 = got.c2.map((x) => x.d.i);
    assert(c1.length === N / 2 && c2.length === N / 2, `all delivered c1=${c1.length} c2=${c2.length}`);
    for (let k = 1; k < c1.length; k++) assert(c1[k] > c1[k - 1], 'c1 order');
    for (let k = 1; k < c2.length; k++) assert(c2[k] > c2[k - 1], 'c2 order');
    assert(got.big.length === N / 50 && got.big.every((x, k) => x.d.blob.length === 20000 + k * 50), 'fragmented big messages intact');
    assert(gotA.back.length === Math.ceil(N / 3), 'reverse direction ' + gotA.back.length);
    assert(A.core._peers.get('bob').link.unacked.size === 0, 'nothing left unacked');
  }],

  ['unreliable channel + RTT estimate', () => {
    const net = new SimNet({ seed: 3, loss: 0.1, latency: 40, jitter: 10 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob');
    connect(net, [A, B]);
    net.run(3000);
    const got = collect(B, ['snap']);
    for (let i = 0; i < 100; i++) { A.core.broadcast('snap', new Uint8Array([i, 1, 2, 3])); net.run(40); }
    net.run(500);
    assert(got.snap.length > 70 && got.snap.length < 100, 'some loss expected, got ' + got.snap.length);
    assert(got.snap[0].d instanceof Uint8Array, 'binary payload');
    const rtt = A.core.peers.get('bob').rtt;
    assert(rtt > 70 && rtt < 130, 'rtt ~90ms, got ' + rtt);
  }],

  ['peer timeout, restart with same id, link resync', () => {
    const net = new SimNet({ seed: 5, loss: 0.05, latency: 20, jitter: 40 });
    const ev = [];
    const A = net.addNode('A', 'alice', { emit: (t, p) => ev.push(t + ':' + p.peerId) });
    let B = net.addNode('B', 'bob');
    connect(net, [A, B]);
    net.run(2000);
    const got = collect(A, ['m']);
    for (let i = 0; i < 20; i++) B.core.send('alice', 'm', { i }, { reliable: true });
    net.run(2000);
    assert(got.m.length === 20, 'first batch');
    net.removeNode('B');
    net.run(6000);
    assert(ev.includes('net:peer-left:bob'), 'timeout detected: ' + ev.join(','));
    B = net.addNode('B', 'bob');
    B.core.setRoom('ABCDE'); B.core.addProbe(B.transport, 'A', 'lan');
    net.run(2000);
    assert(A.core.isConnected('bob'), 'reconnected');
    const gotB = collect(B, ['m']);
    for (let i = 0; i < 20; i++) { B.core.send('alice', 'm', { i: 100 + i }, { reliable: true }); A.core.send('bob', 'm', { i }, { reliable: true }); }
    net.run(3000);
    assert(got.m.length === 40 && got.m[39].d.i === 119, 'after restart A got ' + got.m.length);
    assert(gotB.m.length === 20, 'after restart B got ' + gotB.m.length);
  }],

  ['short outage without timeout keeps stream (no dup, no loss)', () => {
    const net = new SimNet({ seed: 9, loss: 0, latency: 20, jitter: 0 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob');
    connect(net, [A, B]);
    net.run(1500);
    const got = collect(B, ['m']);
    net.block('A', 'B');
    for (let i = 0; i < 30; i++) A.core.send('bob', 'm', { i }, { reliable: true });
    net.run(3000);
    net.heal();
    net.run(5000);
    assert(got.m.length === 30 && got.m.every((x, k) => x.d.i === k), 'delivered after outage: ' + got.m.length);
  }],

  ['relay through common neighbour when A<->C blocked', () => {
    const net = new SimNet({ seed: 11, loss: 0.05, latency: 20, jitter: 20 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob'), C = net.addNode('C', 'carol');
    net.block('A', 'C');
    connect(net, [B, A, C]); // both A and C probe B
    net.run(6000);
    assert(A.core.isConnected('carol') && C.core.isConnected('alice'), 'A and C see each other via relay');
    assert(A.core.peers.get('carol').via === 'relay', 'via relay: ' + A.core.peers.get('carol').via);
    const got = collect(C, ['m']);
    for (let i = 0; i < 50; i++) A.core.send('carol', 'm', { i }, { reliable: true });
    net.run(4000);
    assert(got.m.length === 50, 'relayed reliable ' + got.m.length);
    net.heal();
    net.run(4000);
    assert(A.core.peers.get('carol').via === 'lan', 'direct after heal: ' + A.core.peers.get('carol').via);
  }],

  ['one-way link failure -> relay, then back to direct when it recovers', () => {
    const net = new SimNet({ seed: 23, loss: 0.02, latency: 15, jitter: 10 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob'), C = net.addNode('C', 'carol');
    connect(net, [B, A, C]);
    net.run(5000);
    assert(A.core.peers.get('carol').via === 'lan', 'direct first');
    net.block('A', 'C', false); // A's packets no longer reach C (C -> A still works)
    net.run(6000);
    assert(A.core.isConnected('carol') && C.core.isConnected('alice'), 'still connected');
    assert(A.core.peers.get('carol').via === 'relay', 'A relays to C: ' + A.core.peers.get('carol').via);
    const got = collect(C, ['m']);
    for (let i = 0; i < 20; i++) A.core.send('carol', 'm', { i }, { reliable: true });
    net.run(3000);
    assert(got.m.length === 20, 'delivered via relay ' + got.m.length);
    net.heal();
    net.run(6000);
    assert(A.core.peers.get('carol').via === 'lan', 'back to direct: ' + A.core.peers.get('carol').via);
  }],

  ['mesh completion via gossip (joiner only knows host)', () => {
    const net = new SimNet({ seed: 13, latency: 10, jitter: 10 });
    const nodes = ['H', 'P1', 'P2', 'P3', 'P4'].map((a) => net.addNode(a, 'id' + a));
    connect(net, nodes);
    net.run(5000);
    for (const n of nodes) assert(n.core.connectedPeerIds().length === 4, n.id + ' sees ' + n.core.connectedPeerIds().length);
    for (const n of nodes) for (const p of n.core.peers.values()) assert(p.via === 'lan', 'all direct');
  }],

  ['clock sync to master: offset + drift, smooth + monotonic', () => {
    const net = new SimNet({ seed: 17, loss: 0.1, latency: 30, jitter: 30 });
    const A = net.addNode('A', 'alice'), B = net.addNode('B', 'bob', { clockOffset: 123456, drift: 0.0005 });
    connect(net, [A, B]);
    B.core.setTimeMaster('alice'); A.core.setTimeMaster('alice');
    let last = -Infinity, backwards = 0, maxStep = 0;
    net.run(4000, 20, () => {
      const t = B.core.time();
      if (!B.core.clock.synced) { last = -Infinity; return; } // initial sync may jump (nothing to be continuous with)
      if (t < last) backwards++;
      if (last > 0) maxStep = Math.max(maxStep, t - last);
      last = t;
    });
    let err = 0;
    net.run(20000, 20, () => {
      const t = B.core.time(); if (t < last) backwards++; last = t;
      err = Math.abs(B.core.time() - A.core.time());
    });
    assert(err < 15, 'clock error ' + err.toFixed(1) + 'ms');
    assert(backwards === 0, 'monotonic');
    // master migration: B becomes master, keeps its synced time; A follows B without a jump
    const before = A.core.time();
    B.core.setTimeMaster('bob'); A.core.setTimeMaster('bob');
    net.run(5000);
    assert(Math.abs(B.core.time() - A.core.time()) < 20, 'still in sync after master change');
    assert(A.core.time() - before > 4900, 'time kept flowing');
  }],

  ['soak: 10 simulated minutes of traffic under loss -> bounded internal state', () => {
    const net = new SimNet({ seed: 31, loss: 0.1, latency: 30, jitter: 60 });
    const nodes = ['A', 'B', 'C'].map((a) => net.addNode(a, 'id' + a));
    connect(net, nodes);
    net.run(3000);
    let k = 0;
    net.run(600000, 20, () => {
      k++;
      for (const n of nodes) {
        n.core.broadcast('snap', new Uint8Array(60));
        if (k % 10 === 0) n.core.broadcast('ev', { k, pad: 'x'.repeat(200) }, { reliable: true });
        if (k % 500 === 0) n.core.broadcast('big', { k, pad: 'y'.repeat(9000) }, { reliable: true });
      }
    });
    net.run(10000);
    for (const n of nodes) {
      assert(n.core.connectedPeerIds().length === 2, n.id + ' connected');
      for (const p of n.core._peers.values()) {
        const L = p.link;
        assert(L.unacked.size < 50 && L.ackQueue.length < 200 && L.unrel.length === 0 && L.fragIn.size < 4, n.id + ' link bounded: unacked=' + L.unacked.size + ' frag=' + L.fragIn.size);
        for (const ch of L.chanIn.values()) assert(ch.buf.size === 0 && !ch.partial, 'no stuck reorder buffers');
        assert(p.routes.size <= 4 && p.candidates.size <= 6, 'routes bounded');
      }
      assert(n.core.probes.size === 0 && n.core._peers.size === 2, 'no leftovers');
    }
  }],

  ['LAN + WebRTC, LAN blocked one way (firewall): route confirmation finds the working transport both ways', () => {
    // FIX-NETVIS: a peer hearing us on LAN kept sending over LAN although its LAN packets never arrived (no relay with 2
    // peers) -> ~12 s one-way outage. Pings now carry 'hv' (transports the sender hears us on); unconfirmed -> spray.
    for (const [from, to] of [['B', 'A'], ['A', 'B']]) {
      const r = runOneWay({ blockLanFrom: from, blockLanTo: to });
      assert(r.AfromB > 0.95 && r.BfromA > 0.95, `LAN ${from}->${to} blocked: delivery A<-B ${(r.AfromB * 100).toFixed(0)}% B<-A ${(r.BfromA * 100).toFixed(0)}%`);
      assert(r.aSeesB && r.bSeesA && r.reliableDelivered === 1, 'both connected, reliable delivered');
    }
  }],

  ['protocol mismatch is reported', () => {
    const net = new SimNet({ seed: 19 });
    const ev = [];
    const A = net.addNode('A', 'alice', { protocol: 1 });
    const B = net.addNode('B', 'bob', { protocol: 2, emit: (t, p) => ev.push(t) });
    connect(net, [A, B]);
    net.run(1500);
    assert(ev.includes('net:version-mismatch'), 'mismatch event');
    assert(!A.core.isConnected('bob'), 'not connected');
  }],
];

runTests(tests);
