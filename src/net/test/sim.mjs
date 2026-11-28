// In-memory network simulator for NET unit tests (plain node). Deterministic when given a seed.
import { NetCore } from '../mesh.js';

export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class SimNet {
  constructor({ seed = 1, loss = 0, latency = 20, jitter = 0 } = {}) {
    this.now = 1_000_000;
    this.rand = rng(seed);
    this.loss = loss; this.latency = latency; this.jitter = jitter;
    this.nodes = new Map();      // addr -> {core, transport}
    this.queue = [];             // {at, from, to, bytes}
    this.blocked = new Set();    // 'a|b' pairs (directional)
    this.sent = 0; this.dropped = 0; this.bytes = 0;
  }

  block(a, b, both = true) { this.blocked.add(a + '|' + b); if (both) this.blocked.add(b + '|' + a); }
  unblock(a, b) { this.blocked.delete(a + '|' + b); this.blocked.delete(b + '|' + a); }
  isolate(a) { for (const b of this.nodes.keys()) if (b !== a) this.block(a, b); }
  heal() { this.blocked.clear(); }

  /** Create a NetCore attached to this network at address `addr`. extra: {clockOffset, drift, emit} */
  addNode(addr, id, { clockOffset = 0, drift = 0, emit, protocol = 1, name } = {}) {
    const self = this;
    const start = this.now;
    const transport = {
      name: 'lan', shareable: true,
      send(to, bytes) { self.send(addr, to, bytes); },
    };
    const core = new NetCore({
      localId: id, name: name || id, protocol, autoFlush: false,
      now: () => self.now + clockOffset + (self.now - start) * drift,
      emit: emit || (() => {}),
      log: () => {},
    });
    core.registerTransport(transport);
    const node = { addr, id, core, transport, alive: true };
    this.nodes.set(addr, node);
    return node;
  }

  removeNode(addr) { const n = this.nodes.get(addr); if (n) n.alive = false; this.nodes.delete(addr); }

  send(from, to, bytes) {
    this.sent++; this.bytes += bytes.length;
    if (this.blocked.has(from + '|' + to)) { this.dropped++; return; }
    if (this.rand() < this.loss) { this.dropped++; return; }
    const at = this.now + this.latency + this.rand() * this.jitter;
    this.queue.push({ at, from, to, bytes: bytes.slice() });
  }

  /** Advance simulated time, delivering packets and ticking cores every `tickMs`. */
  run(ms, tickMs = 20, onStep) {
    const end = this.now + ms;
    let nextTick = this.now;
    while (this.now < end) {
      this.now += 5;
      if (this.queue.length) {
        const due = [];
        const keep = [];
        for (const q of this.queue) (q.at <= this.now ? due : keep).push(q);
        this.queue = keep;
        due.sort((a, b) => a.at - b.at);
        for (const q of due) {
          const n = this.nodes.get(q.to);
          if (n && n.alive) n.core.receive(q.bytes, n.transport, q.from, 'lan');
        }
      }
      if (this.now >= nextTick) {
        nextTick += tickMs;
        for (const n of [...this.nodes.values()]) if (n.alive) n.core.tick();
        if (onStep) onStep(this.now);
      }
    }
  }
}

export function assert(cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); }

export async function runTests(tests) {
  let fail = 0;
  for (const [name, fn] of tests) {
    const t0 = Date.now();
    try { await fn(); console.log(`  ok   ${name} (${Date.now() - t0} ms)`); } catch (e) { fail++; console.log(`  FAIL ${name}: ${e && e.stack || e}`); }
  }
  console.log(fail ? `${fail} test(s) FAILED` : 'all tests passed');
  if (fail) process.exitCode = 1;
}
