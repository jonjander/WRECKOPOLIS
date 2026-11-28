// Dev/test scene for the CARS module (owned by that module's agent). Run with:
//   npx electron . --dev=cars [--shot=scratch/x.png --shotAt=5 --exitAfter=7]
//   --ragdolltest  runs the ragdoll test scene (src/ragdoll/devtest.js) instead of the showroom
// run(ctx, args) is called with a fresh scene context ({scene, physics, fx, debris, audio, camera, cameraRig, renderer, input, net, session, replicator, game}).
// Return a mode-like object: { def, cars?: Map, localCar?, ais?: Map, fixedUpdate(dt), postPhysics(dt), update(dt, alpha), getHudState?(), isOver(){return false}, localFinished:false, dispose() }
import { createEnvironment } from '../world/environment.js';
import * as ragdollTest from '../ragdoll/devtest.js';
export async function run(ctx, args) {
  if (args.ragdolltest) return ragdollTest.run(ctx, args);
  const env = createEnvironment(ctx.scene, { timeOfDay: 'day' });
  ctx.camera.position.set(0, 5, 12); ctx.camera.lookAt(0, 0, 0);
  return {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false,
    fixedUpdate(dt) {}, postPhysics(dt) {}, update(dt, alpha) { env.update(dt, ctx.camera); },
    isOver() { return false; }, dispose() { env.dispose(); },
  };
}
