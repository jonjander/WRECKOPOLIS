// FIX-WEB: a browser peer has ONLY the WebRTC transport (no UDP/LAN in a browser). Mixed room: two exe peers (LAN UDP +
// WebRTC) and one web peer (WebRTC only). When one WebRTC link fails (strict NAT / CGNAT on the phone, a relay hiccup)
// the mesh must route that pair through the third peer, in both directions, and go direct again when the link heals.
// Run: node src/net/test/webrelay.test.mjs
import { NetCore } from '../mesh.js';

function makeNet() {
  let now = 1_000_000;
  const q = [], nodes = {}, blocked = new Set();
  const mk = (id, transports) => {
    const core = new NetCore({ localId: id, protocol: 1, autoFlush: false, now: () => now, log: () => {} });
    const tr = {};
    for (const name of transports) {
      tr[name] = {
        name, shareable: name === 'udp',
        send(addr, bytes) {
          const to = addr.split('@')[0];
          if (!nodes[to]?.tr[name] || blocked.has(`${name}:${id}>${to}`)) return;
          if (Math.random() < 0.03) return; // a little loss on every link
          q.push({ at: now + 20 + Math.random() * 25, to, name, from: id, bytes: bytes.slice() });
        },
      };
      core.registerTransport(tr[name]);
    }
    core.setRoom('WEBRX');
    nodes[id] = { core, tr };
    return nodes[id];
  };
  const step = (ms) => {
    for (let t = 0; t < ms; t += 5) {
      now += 5;
      for (let i = 0; i < q.length;) {
        const m = q[i];
        if (m.at > now) { i++; continue; }
        q.splice(i, 1);
        const n = nodes[m.to];
        n.core.receive(m.bytes, n.tr[m.name], m.from + '@' + m.name, m.name === 'udp' ? 'lan' : 'rtc');
      }
      if (t % 20 === 0) for (const n of Object.values(nodes)) { n.core.tick(); n.core.flush(); }
    }
  };
  const block = (name, a, b) => { blocked.add(`${name}:${a}>${b}`); blocked.add(`${name}:${b}>${a}`); };
  const heal = () => blocked.clear();
  return { mk, step, block, heal, nodes };
}

function assert(c, m) { if (!c) throw new Error('assert: ' + m); }

function scenario(name, fn) {
  try { fn(); console.log('PASS', name); return true; } catch (e) { console.log('FAIL', name, '-', e.message); return false; }
}

/** exe host A (udp+rtc), exe B (udp+rtc), web W (rtc only); everyone in the same trystero room (rtc probes all round). */
function room() {
  const net = makeNet();
  const A = net.mk('exeA', ['udp', 'rtc']), B = net.mk('exeB', ['udp', 'rtc']), W = net.mk('web', ['rtc']);
  // exe B found A on the LAN (beacon) and in the trystero room; the web peer only through trystero (onPeerJoin)
  B.core.addProbe(B.tr.udp, 'exeA@udp', 'lan');
  for (const [x, y] of [[A, 'exeB'], [B, 'exeA'], [A, 'web'], [B, 'web'], [W, 'exeA'], [W, 'exeB']]) x.core.addProbe(x.tr.rtc, y + '@rtc', 'rtc', 30000);
  return { net, A, B, W };
}

function delivery(net, from, to, toId, n = 40) {
  let got = 0;
  const off = to.core.on('t', () => got++);
  for (let i = 0; i < n; i++) from.core.send(toId, 't', { i }, { reliable: true });
  net.step(4000);
  off();
  return got;
}

const results = [
  scenario('web <-> exe B WebRTC link fails: relayed through exe A both ways, direct again after heal', () => {
    const { net, A, B, W } = room();
    net.block('rtc', 'web', 'exeB');
    net.step(8000);
    assert(W.core.isConnected('exeA') && W.core.isConnected('exeB'), 'web sees both exes');
    assert(B.core.isConnected('web'), 'exe B sees web');
    assert(W.core.peers.get('exeB').via === 'relay' && B.core.peers.get('web').via === 'relay', `via relay (web->B ${W.core.peers.get('exeB').via}, B->web ${B.core.peers.get('web').via})`);
    assert(A.core.peers.get('exeB').via === 'lan', 'exes still on LAN: ' + A.core.peers.get('exeB').via);
    const wb = delivery(net, W, B, 'exeB'), bw = delivery(net, B, W, 'web');
    assert(wb === 40 && bw === 40, `reliable via relay web->B ${wb}/40, B->web ${bw}/40`);
    net.heal();
    net.step(8000);
    assert(W.core.peers.get('exeB').via === 'rtc' && B.core.peers.get('web').via === 'rtc', `direct after heal (${W.core.peers.get('exeB').via}/${B.core.peers.get('web').via})`);
  }),
  scenario('web <-> exe HOST link fails: web reaches the host through exe B', () => {
    const { net, A, B, W } = room();
    net.block('rtc', 'web', 'exeA');
    net.step(8000);
    assert(W.core.isConnected('exeA') && A.core.isConnected('web'), 'web and host connected');
    assert(W.core.peers.get('exeA').via === 'relay', 'web->host via ' + W.core.peers.get('exeA').via);
    const wa = delivery(net, W, A, 'exeA'), aw = delivery(net, A, W, 'web');
    assert(wa === 40 && aw === 40, `reliable via relay web->host ${wa}/40, host->web ${aw}/40`);
    void B;
  }),
  scenario('web WebRTC link fails after the race started (mid-session): no peer lost', () => {
    const { net, A, B, W } = room();
    net.step(6000);
    assert(W.core.peers.get('exeB').via === 'rtc', 'direct first: ' + W.core.peers.get('exeB').via);
    let lost = 0;
    const offs = [A, B, W].map((n) => { const prev = n.core._emit; n.core._emit = (t, p) => { if (t === 'net:peer-left') lost++; prev(t, p); }; return () => { n.core._emit = prev; }; });
    net.block('rtc', 'web', 'exeB');
    net.step(8000);
    offs.forEach((f) => f());
    assert(W.core.isConnected('exeB') && B.core.isConnected('web'), 'still connected');
    assert(W.core.peers.get('exeB').via === 'relay', 'now relayed: ' + W.core.peers.get('exeB').via);
    assert(lost === 0, 'peer-left events: ' + lost);
  }),
];
const ok = results.every(Boolean);
console.log(ok ? 'ALL PASS' : 'SOME FAILED');
process.exit(ok ? 0 : 1);
