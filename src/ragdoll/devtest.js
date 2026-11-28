// Ragdoll test scene (owned by CARS). Run with: electron . --dev=cars --ragdolltest [--shot=...]
import { createEnvironment } from '../world/environment.js';
export async function run(ctx, args) {
  const env = createEnvironment(ctx.scene, { timeOfDay: 'day' });
  ctx.camera.position.set(0, 5, 12); ctx.camera.lookAt(0, 0, 0);
  return {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false,
    fixedUpdate(dt) {}, postPhysics(dt) {}, update(dt, alpha) { env.update(dt, ctx.camera); },
    isOver() { return false; }, dispose() { env.dispose(); },
  };
}
