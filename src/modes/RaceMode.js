// STUB (owned by MODES agent): circuit race with laps, checkpoints, positions.
import * as THREE from 'three';
import { Mode } from './Mode.js';
import { buildTrack } from '../world/Track.js';
import { getTrackDef } from '../world/tracks.js';
import { bus } from '../core/events.js';

export class RaceMode extends Mode {
  async load() {
    this.trackDef = getTrackDef(this.def.trackId);
    this.track = await buildTrack(this.trackDef, this.ctx);
    this.laps = this.def.laps || this.trackDef.laps || 3;
    this.spawnCars(this.track.spawnPoints);
    this.progress = new Map(); // carId -> {lap, cp, t, total, finished, finishTime}
    for (const car of this.cars.values()) this.progress.set(car.id, { lap: 0, nextCp: 1, t: 0, total: 0, finished: false, finishTime: null });
    this.ctx.cameraRig.setTarget(this.localCar);
  }

  fixedUpdate(dt) {
    super.fixedUpdate(dt);
    const cps = this.track.checkpoints;
    for (const car of this.cars.values()) {
      const pr = this.progress.get(car.id);
      if (pr.finished) continue;
      const cl = this.track.path.getClosest(car.position, pr.t);
      pr.t = cl.t;
      const cp = cps[pr.nextCp % cps.length];
      if (car.position.distanceTo(cp.position) < cp.width * 0.75) {
        if (pr.nextCp % cps.length === 0) {
          pr.lap++;
          bus.emit('race:lap', { car, lap: pr.lap });
          if (pr.lap >= this.laps) { pr.finished = true; pr.finishTime = this.elapsed; bus.emit('race:finish', { car, time: this.elapsed }); if (car === this.localCar) this.localFinished = true; }
        }
        pr.nextCp++;
      }
      let segT = pr.t; if (pr.nextCp % cps.length === 1 && segT > 0.5) segT -= 1; // before crossing start line
      pr.total = pr.lap + Math.max(0, segT);
    }
  }

  standings() {
    return [...this.cars.values()].map((c) => ({ car: c, pr: this.progress.get(c.id) }))
      .sort((a, b) => (b.pr.finished - a.pr.finished) || (a.pr.finished ? a.pr.finishTime - b.pr.finishTime : b.pr.total - a.pr.total));
  }

  getLocalResult() {
    const st = this.standings();
    const idx = st.findIndex((s) => s.car === this.localCar);
    const pr = this.progress.get(this.localCar.id);
    return { playerId: this.localCar.playerId, rank: idx + 1, time: pr.finishTime, dnf: !pr.finished };
  }

  isOver() { return [...this.progress.values()].every((p) => p.finished); }

  getHudState() {
    const h = super.getHudState();
    if (!this.localCar) return h;
    const pr = this.progress.get(this.localCar.id);
    const st = this.standings();
    h.lap = Math.min(this.laps, pr.lap + 1); h.laps = this.laps;
    h.position = st.findIndex((s) => s.car === this.localCar) + 1; h.total = st.length;
    h.raceTime = this.elapsed;
    h.standings = st.map((s) => ({ name: s.car.name, id: s.car.id, finished: s.pr.finished }));
    return h;
  }
}
