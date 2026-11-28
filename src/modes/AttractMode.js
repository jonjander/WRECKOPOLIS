// Main-menu background: AI-only endless race with the spectator director (camera set by Game). Owned by MODES agent.
// Tuned to look lively: aggressive AI, tight pack (rubber banding via raceState), quick respawns, no HUD/messages/sounds.
import { RaceMode } from './RaceMode.js';
import { AIDriver } from '../ai/AIDriver.js';
import { makeRng } from '../core/rng.js';

export class AttractMode extends RaceMode {
  constructor(def, ctx) {
    super({ ...def, kind: 'attract', attract: true, laps: 999 }, ctx);
  }

  createAI(car, player) {
    const r = makeRng(String(this.def.seed || 777) + ':attract:' + car.id);
    const ai = new AIDriver(car, { track: this.track, mode: this, skill: 0.6 + r.next() * 0.35, aggression: 0.65 + r.next() * 0.35, rng: r });
    ai.behavior = 'race';
    return ai;
  }

  /** Keep the pack together for the cameras: everyone sees the leader very close. */
  getRaceState() {
    const rs = super.getRaceState();
    rs.attract = true;
    return rs;
  }

  onCarWrecked(car) {
    const cs = this._cs(car);
    cs.wrecks++;
    if (car.isLocal) cs.wreckRespawnAt = this.time + 2.2;
  }

  onDriverEjected(car) {
    const cs = this._cs(car);
    if (car.isLocal) cs.ejectRespawnAt = this.time + 3;
  }

  isOver() { return false; }
  getHudState() { const h = super.getHudState(); h.kind = 'attract'; h.attract = true; return h; }
}
