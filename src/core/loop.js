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
  }

  stop() { this.running = false; }

  _raf(now) {
    if (!this.running) return;
    requestAnimationFrame(this._raf);
    let frameDt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    if (frameDt > 0.25) frameDt = 0.25; // tab was stalled
    this._fpsAcc += frameDt; this._fpsFrames++;
    if (this._fpsAcc >= 0.5) { this.fps = this._fpsFrames / this._fpsAcc; this._fpsAcc = 0; this._fpsFrames = 0; }

    const scaled = frameDt * this.timeScale;
    this.accumulator += scaled;
    let steps = 0;
    try {
      while (this.accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
        this.handlers.fixedUpdate(FIXED_DT);
        this.accumulator -= FIXED_DT;
        steps++;
      }
      if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0; // spiral-of-death guard
      this.handlers.update(frameDt, scaled);
      this.handlers.render(this.accumulator / FIXED_DT, frameDt);
    } catch (e) {
      console.error('[loop] frame error:', e && e.stack || e);
      this.handlers.onError?.(e);
    }
    this.frame++;
  }
}
