// Remote-car proxy tracking tests with the REAL Car.js + Rapier (node; CarModel/Ragdoll stubbed: they need a DOM canvas).
// The owner's state goes through the real wire path: getNetState() -> snapcodec encode/decode -> Replicator
// interpolation -> applyNetTarget() -> Car._remoteStep() -> Rapier step -> postPhysics() -> update() (rendered quaternion).
// Run: node src/net/test/carnet.test.mjs
import { registerHooks } from 'node:module';
import { assert, runTests } from './sim.mjs';

const STUB_MODEL = `
const v = () => ({ copy() { return this; }, set() { return this; } });
export function createCarModel() {
  return { root: { position: v(), quaternion: v() }, setWheelState() {}, setLights() {}, setDamageLevel() {}, update() {}, dispose() {},
    setDriverVisible() {}, repair() {}, applyDeformation() {}, shatterGlass() {}, detachPart() { return null; }, windshieldOffset: null };
}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('/cars/CarModel.js')) return { url: 'data:text/javascript,' + encodeURIComponent(STUB_MODEL), shortCircuit: true };
    if (specifier.endsWith('/ragdoll/Ragdoll.js')) return { url: 'data:text/javascript,' + encodeURIComponent('export class Ragdoll {}'), shortCircuit: true };
    return next(specifier, context);
  },
});

const THREE = await import('three');
const { initPhysics, PhysicsWorld, RAPIER } = await import('../../physics/physics.js');
const { Car } = await import('../../vehicle/Car.js');
const { CAR_SPECS } = await import('../../vehicle/specs.js');
const { encodeSnapshots, decodeSnapshots } = await import('../snapcodec.js');
const { Replicator } = await import('../Replicator.js');
await initPhysics();

const DT = 1 / 60;
const DEG = 180 / Math.PI;
const yawOf = (q) => { const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q); return Math.atan2(f.x, f.z); };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const qAngle = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w)));

function makeCtx() {
  const physics = new PhysicsWorld();
  return { physics, scene: { add() {}, remove() {} }, fx: null, debris: null, allowEjection: false };
}
function makeCar(ctx, id, pos, quat, isLocal) {
  return new Car({ ctx, spec: CAR_SPECS[0], id, playerId: id, name: id, color: '#ff0000', position: pos, quaternion: quat, isLocal });
}
function stepCar(car, ctx) { car.fixedUpdate(DT); ctx.physics.step(DT); car.postPhysics(DT); car.update(DT, 1); }

/**
 * Drive a remote proxy with an analytic owner trajectory (fn(t) -> {pos, quat, vel, angVel}), sent at 25 Hz through the codec
 * and a Replicator (no network loss here; Replicator interpolation is tested in replicator.test.mjs). Returns error stats of the
 * RENDERED proxy vs the target the Replicator handed to the car that step.
 */
function runProxy(traj, seconds, { warm = 0.5, wall = null } = {}) {
  const ctx = makeCtx();
  const s0 = traj(0);
  const car = makeCar(ctx, 'remote1', s0.pos, s0.quat, false);
  let now = 0;
  const net = { localId: 'me', inRoom: true, time: () => now, broadcast() {}, on() { return () => {}; }, connectedPeerIds: () => ['owner'] };
  const rep = new Replicator(net, { isOnline: true, state: null });
  rep.addCar(car, 'owner');
  // Metric: the pose rendered after step k (alpha = 1) represents the Replicator's sample time + one step (the position
  // controller leads the same way), so it is compared with the target sampled for step k+1 ("time-aligned"). `lead` is the
  // same-step comparison (= aligned error + angular speed * dt), reported for information.
  let maxYaw = 0, maxAng = 0, sumYaw = 0, n = 0, maxLead = 0, bad = 0, sendAcc = 1;
  const tq = new THREE.Quaternion(), rendered = new THREE.Quaternion();
  for (let i = 0; i < seconds * 60; i++) {
    const t = i * DT; now = wall ? wall(i) : t * 1000; // wall(i): wall-clock ms seen by fixed step i (render-frame batching)
    sendAcc += DT;
    if (sendAcc >= 0.04) {
      sendAcc = 0;
      const s = traj(t);
      const st = { p: [s.pos.x, s.pos.y, s.pos.z], q: [s.quat.x, s.quat.y, s.quat.z, s.quat.w], v: [s.vel.x, s.vel.y, s.vel.z], w: [s.angVel.x, s.angVel.y, s.angVel.z], c: [0.8, 0, 0, 0, 0], h: 1, n: 0, rpm: 3000, wr: 0 };
      rep._onSnap(encodeSnapshots(t * 1000, [{ id: 'remote1', s: st, extras: '' }]), 'owner'); // owner's own clock; arrival = our (batched) clock
    }
    rep.fixedUpdate(DT);
    const target = car._netTarget;
    if (target) tq.set(target.q[0], target.q[1], target.q[2], target.q[3]).normalize();
    // with render-frame batching only the pose after a frame's LAST step is ever drawn: measure those
    const visible = !wall || i === 0 || wall(i) !== wall(i - 1);
    if (t >= warm && target && visible) {
      const ye = Math.abs(wrap(yawOf(rendered) - yawOf(tq))) * DEG;
      const ae = qAngle(rendered, tq) * DEG;
      maxYaw = Math.max(maxYaw, ye); maxAng = Math.max(maxAng, ae); sumYaw += ye; n++;
      if (ye > 3) bad++;
    }
    stepCar(car, ctx);
    rendered.copy(car.quaternion);
    if (t >= warm && target) maxLead = Math.max(maxLead, Math.abs(wrap(yawOf(rendered) - yawOf(tq))) * DEG);
  }
  car.dispose();
  return { maxYaw, maxAng, meanYaw: sumYaw / Math.max(1, n), maxLead, bad, car };
}

const UP = new THREE.Vector3(0, 1, 0);
function yawTraj({ yaw0 = 0, yawRate = 0, speed = 0, slip = 0, pitchAmp = 0, rollAmp = 0, y = 5 }) {
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), vel = new THREE.Vector3(), angVel = new THREE.Vector3();
  const e = new THREE.Euler(0, 0, 0, 'YXZ');
  return (t) => {
    const yaw = yaw0 + yawRate * t;
    const pitch = pitchAmp * Math.sin(t * 3), roll = rollAmp * Math.sin(t * 2.3);
    e.set(pitch, yaw, roll, 'YXZ'); quat.setFromEuler(e);
    // travel direction = heading rotated by the slip (drift) angle; integrate position analytically for constant yaw rate
    const dir = yaw + slip;
    if (Math.abs(yawRate) < 1e-6) pos.set(Math.sin(dir) * speed * t, y, Math.cos(dir) * speed * t);
    else pos.set((-Math.cos(dir) + Math.cos(yaw0 + slip)) * speed / yawRate, y, (Math.sin(dir) - Math.sin(yaw0 + slip)) * speed / yawRate);
    vel.set(Math.sin(dir) * speed, 0, Math.cos(dir) * speed);
    // world angular velocity for YXZ euler: yawRate about world Y + pitch/roll rates about the rotated axes
    const dp = pitchAmp * 3 * Math.cos(t * 3), dr = rollAmp * 2.3 * Math.cos(t * 2.3);
    const xAxis = new THREE.Vector3(1, 0, 0).applyAxisAngle(UP, yaw);
    const zAxis = new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    angVel.copy(UP).multiplyScalar(yawRate).addScaledVector(xAxis, dp).addScaledVector(zAxis, dr);
    return { pos, quat, vel, angVel };
  };
}

const tests = [
  ['proxy holds every constant heading (0..345 deg), parked and driving straight', () => {
    let worst = 0, worstAt = 0;
    for (let h = 0; h < 360; h += 15) {
      for (const speed of [0, 25]) {
        const r = runProxy(yawTraj({ yaw0: h / DEG, speed }), 2);
        if (r.maxYaw > worst) { worst = r.maxYaw; worstAt = h; }
      }
    }
    console.log(`       constant heading: worst rendered yaw error ${worst.toFixed(2)} deg (at ${worstAt} deg)`);
    assert(worst < 1, `rendered heading off by ${worst.toFixed(1)} deg at heading ${worstAt} deg`);
  }],

  ['proxy follows turning, drifting (heading != travel), and pitch/roll (jumps/tumbles)', () => {
    const cases = [
      ['turn 1.2 rad/s @20 m/s', { yaw0: 0.3, yawRate: 1.2, speed: 20 }],
      ['turn -2 rad/s @15 m/s', { yaw0: -2.5, yawRate: -2, speed: 15 }],
      ['drift 35 deg slip, 1.5 rad/s', { yaw0: 1, yawRate: 1.5, speed: 22, slip: 0.6 }],
      ['donut 4 rad/s', { yaw0: 0, yawRate: 4, speed: 6, slip: -1.2 }],
      ['jump pitch/roll + yaw', { yaw0: 0.1, yawRate: 0.8, speed: 25, pitchAmp: 0.5, rollAmp: 0.4 }],
    ];
    for (const [name, o] of cases) {
      const r = runProxy(yawTraj(o), 4);
      console.log(`       ${name}: yaw max ${r.maxYaw.toFixed(2)} / mean ${r.meanYaw.toFixed(2)} deg, full-rotation max ${r.maxAng.toFixed(2)} deg (same-step lead ${r.maxLead.toFixed(2)})`);
      assert(r.maxYaw < 3, `${name}: rendered heading off by ${r.maxYaw.toFixed(1)} deg`);
      assert(r.maxAng < 5, `${name}: rendered rotation off by ${r.maxAng.toFixed(1)} deg`);
    }
  }],

  ['low fps (2 steps per render frame) and hitches: catch-up steps sample consecutive times', () => {
    // the GameLoop runs several fixed steps per render frame; they all see the same wall clock
    const fps30 = (i) => (Math.floor(i / 2) + 1) * 2 * DT * 1000;
    // 60 fps with a 100 ms hitch every 1.5 s (the loop then runs 5-6 steps back to back)
    const hitch = (i) => { const k = i % 90; return (i - k + (k < 6 ? 6 : k + 1)) * DT * 1000; };
    for (const [name, wall] of [['30 fps', fps30], ['hitches', hitch]]) {
      const r = runProxy(yawTraj({ yaw0: 0.5, yawRate: 2.5, speed: 18, slip: 0.3 }), 4, { wall });
      console.log(`       ${name}, turning 2.5 rad/s: yaw max ${r.maxYaw.toFixed(2)} / mean ${r.meanYaw.toFixed(2)} deg, steps > 3 deg: ${r.bad}`);
      // (before the playout clock + delay slew: 30 fps 1.4 deg, hitches 9 deg)
      assert(r.maxYaw < (name === '30 fps' ? 1.2 : 2), `${name}: heading off by ${r.maxYaw.toFixed(2)} deg`);
    }
  }],

  ['proxy snaps on respawn (teleport + 180 deg turn) and then tracks', () => {
    const a = yawTraj({ yaw0: 0.2, speed: 20 }), b = yawTraj({ yaw0: 0.2 + Math.PI, speed: 10 });
    const r = runProxy((t) => { if (t < 1.5) return a(t); const s = b(t - 1.5); s.pos.x += 80; return s; }, 3, { warm: 0.5 });
    console.log(`       respawn: ${r.bad} step(s) with yaw error > 3 deg (the cut itself), mean ${r.meanYaw.toFixed(2)} deg`);
    // only the cut step itself may be off (the time-aligned metric compares the pre-cut pose with the post-cut target)
    assert(r.bad <= 1, `respawn: heading wrong for ${r.bad} steps`);
    const r2 = runProxy((t) => { if (t < 1.5) return a(t); const s = b(t - 1.5); s.pos.x += 80; return s; }, 3, { warm: 2.0 });
    assert(r2.maxYaw < 1, `after respawn heading off by ${r2.maxYaw.toFixed(1)} deg`);
  }],

  ['owner -> proxy end to end: real local Car simulated, replicated through the codec', () => {
    const ctxA = makeCtx(), ctxB = makeCtx();
    for (const c of [ctxA, ctxB]) groundFor(c); // ground in both worlds (the owner needs it to drive)
    const q0 = new THREE.Quaternion().setFromAxisAngle(UP, 0.25);
    const owner = makeCar(ctxA, 'car1', new THREE.Vector3(0, 1.2, 0), q0, true);
    const proxy = makeCar(ctxB, 'car1', new THREE.Vector3(0, 1.2, 0), q0, false);
    let now = 0, sendAcc = 1;
    const net = { localId: 'me', inRoom: true, time: () => now, broadcast() {}, on() { return () => {}; }, connectedPeerIds: () => ['owner'] };
    const rep = new Replicator(net, { isOnline: true, state: null });
    rep.addCar(proxy, 'owner');
    // owner yaw history (ms -> yaw), to compare the proxy with the owner's actual yaw at the time the Replicator sampled
    const hist = new Map();
    let maxYaw = 0, sum = 0, n = 0, maxOwner = 0, sumOwner = 0, nOwner = 0, minYaw = 9, maxYawSeen = -9;
    const tq = new THREE.Quaternion(), rendered = new THREE.Quaternion().copy(q0);
    for (let i = 0; i < 60 * 10; i++) {
      const t = i * DT; now = t * 1000;
      owner.controls.throttle = 0.75; owner.controls.steer = Math.sin(t * 0.9) * 0.9; owner.controls.handbrake = (t % 3) > 2.3;
      stepCar(owner, ctxA);
      const oy = yawOf(owner.quaternion); hist.set(i, oy); minYaw = Math.min(minYaw, oy); maxYawSeen = Math.max(maxYawSeen, oy);
      sendAcc += DT;
      if (sendAcc >= 0.04) { sendAcc = 0; rep._onSnap(encodeSnapshots(now, [{ id: 'car1', s: owner.getNetState(), extras: '' }]), 'owner'); }
      rep.fixedUpdate(DT);
      const target = proxy._netTarget;
      if (t > 1 && target) {
        tq.set(target.q[0], target.q[1], target.q[2], target.q[3]).normalize();
        const e = Math.abs(wrap(yawOf(rendered) - yawOf(tq))) * DEG;
        maxYaw = Math.max(maxYaw, e); sum += e; n++;
        // vs the owner's own yaw at the sampled time (delay = now - sample time; integer steps here: no clock offset, no latency)
        const lag = Math.round(rep._delayFor('owner') / 1000 / DT);
        if (hist.has(i - lag)) { const eo = Math.abs(wrap(yawOf(rendered) - hist.get(i - lag))) * DEG; maxOwner = Math.max(maxOwner, eo); sumOwner += eo; nOwner++; }
      }
      stepCar(proxy, ctxB);
      rendered.copy(proxy.quaternion);
    }
    console.log(`       end to end (owner slaloms + handbrake slides, yaw ${(minYaw * DEG).toFixed(0)}..${(maxYawSeen * DEG).toFixed(0)} deg): rendered vs interpolated target max ${maxYaw.toFixed(2)} / mean ${(sum / n).toFixed(2)} deg; vs owner's yaw at sample time max ${maxOwner.toFixed(2)} / mean ${(sumOwner / nOwner).toFixed(2)} deg`);
    assert(maxYaw < 3, `end to end heading off by ${maxYaw.toFixed(1)} deg`);
    assert(maxOwner < 4, `end to end heading vs owner off by ${maxOwner.toFixed(1)} deg`);
    owner.dispose(); proxy.dispose();
  }],
];

function groundFor(ctx) {
  const c = ctx.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000).setTranslation(0, -0.5, 0));
  ctx.physics.register(c, { kind: 'static', material: 'asphalt', surface: 'asphalt' });
}

runTests(tests);
