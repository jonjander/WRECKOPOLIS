// Fixed-timestep game loop with render interpolation.
export const FIXED_DT = 1 / 60;
const MAX_STEPS_PER_FRAME = 5;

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
      // A hitch used to schedule up to 5 physics steps in the NEXT frame, which made the hitch worse
      // (the spiral that shows up in multiplayer when a lot of cars and debris are awake).
      // Pay the debt a step at a time, and stop once this frame has already spent its budget.
      // Steady 30 fps still fits two steps; a spike does one and sheds the rest down to two frames of debt.
      const tPhysics = performance.now();
      const budget = frameDt > 0.04 ? 8 : 14;
      while (this.accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
        if (steps > 0 && performance.now() - tPhysics > budget) break;
        this.handlers.fixedUpdate(FIXED_DT);
        this.accumulator -= FIXED_DT;
        steps++;
      }
      if (this.accumulator > FIXED_DT * 2) this.accumulator = FIXED_DT * 2;
      this.handlers.update(frameDt, scaled);
      this.handlers.render(this.accumulator / FIXED_DT, frameDt);
    } catch (e) {
      console.error('[loop] frame error:', e && e.stack || e);
      this.handlers.onError?.(e);
    }
    this.frame++;
  }
}
