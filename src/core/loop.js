// Fixed-timestep game loop with render interpolation.
import { args } from './env.js';

export const FIXED_DT = 1 / 60;
const MAX_STEPS_PER_FRAME = 5;
// FIX-HITCH experiment (--maxSteps=N, default 5 = unchanged behaviour): cap the physics steps run in ONE frame and carry
// the rest of the backlog (up to MAX_STEPS_PER_FRAME steps) into the next frames instead of running it all at once.
// A slow crash frame then no longer triggers a 3-5 step catch-up frame that is slow itself (the spiral that turned one
// 30 ms frame into a 0.3 s stutter); the simulation briefly runs a little fast-forward instead.
const STEP_CAP = (() => { try { const v = parseInt(args().maxSteps, 10); return v > 0 && v < MAX_STEPS_PER_FRAME ? v : MAX_STEPS_PER_FRAME; } catch { return MAX_STEPS_PER_FRAME; } })();

export class GameLoop {
  /**
   * @param {{fixedUpdate:(dt:number)=>void, update:(dt:number)=>void, render:(alpha:number, dt:number)=>void}} handlers
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.running = false;
    this.accumulator = 0;
    this.lastTime = 0;
    this.timeScale = 1;       // slow-mo support (e.g. big crash cams)
    this.frame = 0;
    this.fps = 60;
    this._fpsAcc = 0; this._fpsFrames = 0;
    this._raf = this._raf.bind(this);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    requestAnimationFrame(this._raf);
    // Watchdog: if the window is minimized/occluded and rAF stops, keep simulating on a timer so a
    // multiplayer leader (who simulates AI cars and runs session timeouts) never freezes the game for everyone.
    this._watchdog = setInterval(() => {
      if (!this.running) return;
      const now = performance.now();
      if (now - this.lastTime > 120) this._tick(now);
    }, 33);
  }

  stop() { this.running = false; clearInterval(this._watchdog); }

  _raf(now) {
    if (!this.running) return;
    requestAnimationFrame(this._raf);
    this._tick(performance.now());
  }

  _tick(now) {
    if (now <= this.lastTime) return;
    let frameDt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    if (frameDt > 0.25) frameDt = 0.25; // tab was stalled
    this._fpsAcc += frameDt; this._fpsFrames++;
    if (this._fpsAcc >= 0.5) { this.fps = this._fpsFrames / this._fpsAcc; this._fpsAcc = 0; this._fpsFrames = 0; }

    const scaled = frameDt * this.timeScale;
    this.accumulator += scaled;
    let steps = 0;
    try {
      while (this.accumulator >= FIXED_DT && steps < STEP_CAP) {
        this.handlers.fixedUpdate(FIXED_DT);
        this.accumulator -= FIXED_DT;
        steps++;
      }
      if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0; // spiral-of-death guard
      else if (steps === STEP_CAP) this.accumulator = Math.min(this.accumulator, (MAX_STEPS_PER_FRAME - STEP_CAP) * FIXED_DT);
      this.handlers.update(frameDt, scaled);
      this.handlers.render(this.accumulator / FIXED_DT, frameDt);
    } catch (e) {
      console.error('[loop] frame error:', e && e.stack || e);
      this.handlers.onError?.(e);
    }
    this.frame++;
  }
}
