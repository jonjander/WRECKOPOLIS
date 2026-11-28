// STUB (owned by NET agent): replicates car states between peers during an event.
//
// Contract:
//   const rep = new Replicator(net, session)
//   rep.addCar(car, ownerId)          ownerId === net.localId -> car simulated locally (car.setAuthority(true))
//   rep.removeCar(carId)
//   rep.setOwner(carId, ownerId)      (on leader migration / player disconnect AI takeover)
//   rep.fixedUpdate(dt)               sends local car snapshots (~25Hz) and feeds remote cars car.applyNetTarget(interpolatedState)
//   rep.sendEvent(type, data)         reliable gameplay events to all peers (e.g. 'hit', 'stunt-attempt', 'checkpoint')
//   rep.onEvent(type, fn(data, fromId)) -> off
//   rep.dispose()
export class Replicator {
  constructor(net, session) {
    this.net = net; this.session = session;
    this.cars = new Map();
    this.handlers = new Map();
  }
  addCar(car, ownerId) { this.cars.set(car.id, { car, ownerId }); car.setAuthority(ownerId === this.net.localId); }
  removeCar(carId) { this.cars.delete(carId); }
  setOwner(carId, ownerId) { const e = this.cars.get(carId); if (!e) return; e.ownerId = ownerId; e.car.setAuthority(ownerId === this.net.localId); }
  isLocal(carId) { return this.cars.get(carId)?.ownerId === this.net.localId; }
  fixedUpdate(dt) {}
  sendEvent(type, data) {}
  onEvent(type, fn) {
    let s = this.handlers.get(type); if (!s) { s = new Set(); this.handlers.set(type, s); }
    s.add(fn); return () => s.delete(fn);
  }
  dispose() { this.cars.clear(); this.handlers.clear(); }
}
