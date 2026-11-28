// STUB (owned by FX agent): particles, skidmarks, sparks, smoke, fire, explosions, decals, screen effects.
// One FX instance per loaded scene/event (created by Game in the mode context).
//
// Contract:
//   const fx = new FX({scene, camera, renderer, quality})
//   fx.attachCar(car) / fx.detachCar(car)   tire smoke, skidmarks, exhaust, nitro flames, damage smoke/fire — driven from public Car state
//   fx.update(dt, camera)                   per frame
//   fx.sparks(position, normal, intensity)
//   fx.explosion(position, scale)           fireball + smoke + debris sparks + light flash (also emits 'camera:shake')
//   fx.dust(position, intensity, color?)
//   fx.splash(position, intensity)          water
//   fx.glass(position, velocity)            glass shards
//   fx.blood(position, normal, amount)      cartoony splat (respect settings.gore)
//   fx.confetti(position)                   stunt success
//   fx.debrisBurst(position, color, count)  small sprite debris (paper, leaves, wood chips)
//   fx.dispose()
// FX also listens to bus events itself: 'car:impact' (sparks), 'car:explode', 'prop:broken', 'explosion', 'driver:ejected', 'car:land'.
export class FX {
  constructor({ scene, camera, renderer, quality = 'high' } = {}) { this.scene = scene; }
  attachCar(car) {}
  detachCar(car) {}
  update(dt, camera) {}
  sparks() {} explosion() {} dust() {} splash() {} glass() {} blood() {} confetti() {} debrisBurst() {}
  dispose() {}
}
