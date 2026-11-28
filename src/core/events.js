// Global event bus. Systems communicate via events so modules stay decoupled.
// See docs/ARCHITECTURE.md "Event catalog" for the event names and payloads.
export class EventBus {
  constructor() { this.handlers = new Map(); }

  /** Subscribe. Returns an unsubscribe function. */
  on(type, fn) {
    let set = this.handlers.get(type);
    if (!set) { set = new Set(); this.handlers.set(type, set); }
    set.add(fn);
    return () => set.delete(fn);
  }

  once(type, fn) {
    const off = this.on(type, (p) => { off(); fn(p); });
    return off;
  }

  off(type, fn) { this.handlers.get(type)?.delete(fn); }

  emit(type, payload) {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch (e) { console.error(`[bus] handler for "${type}" threw:`, e && e.stack || e); }
    }
  }

  clear() { this.handlers.clear(); }
}

/** The single global game bus. */
export const bus = new EventBus();

/**
 * Helper for systems that subscribe for the lifetime of a scene/mode:
 * const subs = new Subscriptions(); subs.on('car:impact', fn); ... subs.dispose();
 */
export class Subscriptions {
  constructor(target = bus) { this.target = target; this.offs = []; }
  on(type, fn) { this.offs.push(this.target.on(type, fn)); return this; }
  dispose() { for (const off of this.offs) off(); this.offs.length = 0; }
}
