// Two peers with TWO transports (LAN UDP + WebRTC); LAN blocked in ONE direction (Windows firewall blocking
// inbound UDP on one PC). Does the mesh find the working path both ways?
import { NetCore } from '../mesh.js';

export function runOneWay({ blockLanFrom = 'B', blockLanTo = 'A', ms = 20000, log = false } = {}) {
  let now = 1_000_000;
  const q = [];
  const nodes = {};
  const blocked = new Set([`udp:${blockLanFrom}>${blockLanTo}`]);
  const mk = (id) => {
    const core = new NetCore({ localId: id, protocol: 1, autoFlush: false, now: () => now, log: () => {} });
    const tr = {};
    for (const [name, via, shareable] of [['udp', 'lan', true], ['rtc', 'rtc', false]]) {
      tr[name] = {
        name, shareable,
        send(addr, bytes) { const to = addr.split('@')[0]; if (blocked.has(`${name}:${id}>${to}`)) return; q.push({ at: now + 15, to, name, from: id, bytes: bytes.slice() }); },
      };
      core.registerTransport(tr[name]);
    }
    core.setRoom('ROOMX');
    nodes[id] = { core, tr };
    return nodes[id];
  };
  const A = mk('A'), B = mk('B');
  const deliver = () => {
    for (let i = 0; i < q.length;) {
      const m = q[i];
      if (m.at > now) { i++; continue; }
      q.splice(i, 1);
      const n = nodes[m.to];
      n.core.receive(m.bytes, n.tr[m.name], m.from + '@' + m.name, m.name === 'udp' ? 'lan' : 'rtc');
    }
  };
  // B joins: probes A over LAN (beacon address) and over WebRTC (trystero onPeerJoin), like Net.joinRoom
  B.core.addProbe(B.tr.udp, 'A@udp', 'lan');
  B.core.addProbe(B.tr.rtc, 'A@rtc', 'rtc', 30000);
  A.core.addProbe(A.tr.rtc, 'B@rtc', 'rtc', 30000);
  let gotAB = 0, gotBA = 0, relGot = 0;
  A.core.on('x', () => gotBA++); B.core.on('x', () => gotAB++);
  A.core.on('rel', () => relGot++);
  const samples = [];
  for (let t = 0; t < ms; t += 5) {
    now += 5; deliver();
    if (t % 20 === 0) { A.core.tick(); B.core.tick(); }
    if (t % 40 === 0 && t > 3000) { A.core.broadcast('x', new Uint8Array([1]), {}); B.core.broadcast('x', new Uint8Array([2]), {}); A.core.flush(); B.core.flush(); }
    if (t === 4000) { B.core.send('A', 'rel', { hello: 1 }, { reliable: true }); B.core.flush(); }
    if (t % 1000 === 0) samples.push(`${t / 1000}s A sees B:${A.core.isConnected('B') ? 'Y' : 'n'}(${A.core.peers.get('B')?.via}) B sees A:${B.core.isConnected('A') ? 'Y' : 'n'}(${B.core.peers.get('A')?.via})`);
  }
  if (log) console.log(samples.join('\n'));
  const exp = (ms - 3000) / 40;
  return { AfromB: gotBA / exp, BfromA: gotAB / exp, reliableDelivered: relGot, aSeesB: A.core.isConnected('B'), bSeesA: B.core.isConnected('A') };
}

