// NTP-style clock sync to a "time master" (the session leader). Pure JS.
//
// net.time() = localNow() + offset. Samples (rtt, offset) come from ping/pong exchanges with the master
// (the master answers with ITS net.time(), so time stays continuous across leader migrations: a new master simply
// keeps its already-synchronized clock). The offset target is the mean of the lowest-RTT samples; the applied offset
// slews smoothly toward the target, snaps only for large errors, and time() never runs backwards except for the
// very first sync (when there is nothing to stay continuous with yet).
export class ClockSync {
  constructor(localNow) {
    this.localNow = localNow;
    this.offset = 0;
    this.target = 0;
    this.samples = [];
    this.synced = false;   // got at least one sample from a remote master
    this.isMaster = true;
    this.masterId = null;
    this._last = -Infinity;
    this._lastAdj = localNow();
    this.maxSlewPerSec = 40; // ms of correction per second (4%)
    this.snapThreshold = 400;
    this.onJump = null;      // optional fn(deltaMs, reason) when the offset snaps instead of slewing (diagnostics)
    this.jumps = 0;
  }

  _jump(delta, reason) {
    this.jumps++;
    if (this.onJump) { try { this.onJump(delta, reason); } catch {} }
  }

  /** Set whose clock we follow (null or our own id -> we are the master; offset is frozen). */
  setMaster(id, selfId) {
    const isMaster = !id || id === selfId;
    if (id === this.masterId && isMaster === this.isMaster) return;
    this.masterId = id; this.isMaster = isMaster;
    this.samples.length = 0;
    this.target = this.offset;
  }

  /** t0: our local send time, remoteNet: master's net.time() when it answered, t3: our local receive time. */
  addSample(t0, remoteNet, t3) {
    if (this.isMaster) return;
    const rtt = t3 - t0;
    if (!(rtt >= 0) || rtt > 5000 || !Number.isFinite(remoteNet)) return;
    const off = remoteNet + rtt / 2 - t3;
    this.samples.push({ rtt, off });
    if (this.samples.length > 16) this.samples.shift();
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, Math.max(1, Math.ceil(this.samples.length / 4)));
    this.target = best.reduce((s, x) => s + x.off, 0) / best.length;
    if (!this.synced) {
      this.synced = true;
      const d = this.target - this.offset;
      this.offset = this.target;
      this._last = -Infinity; // first sync may move time backwards: nothing to be continuous with yet
      this._jump(d, 'first-sync');
    } else if (Math.abs(this.target - this.offset) > this.snapThreshold) {
      const d = this.target - this.offset;
      if (this.target < this.offset - 1000) this._last = -Infinity; // big backward correction (partition heal etc.)
      this.offset = this.target;
      this._jump(d, 'snap');
    }
  }

  _adjust() {
    const now = this.localNow();
    const dt = Math.max(0, Math.min(1, (now - this._lastAdj) / 1000));
    this._lastAdj = now;
    if (this.isMaster) return now;
    const diff = this.target - this.offset;
    const maxStep = this.maxSlewPerSec * dt;
    this.offset += Math.max(-maxStep, Math.min(maxStep, diff));
    return now;
  }

  /** Synchronized time in ms. Monotonic. */
  now() {
    const local = this._adjust();
    const t = local + this.offset;
    if (t < this._last) return this._last;
    this._last = t;
    return t;
  }

  /** Error estimate vs target (ms). */
  get error() { return this.target - this.offset; }
}
