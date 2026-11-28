// Node smoke test for the THPS scoring (no electron): node src/modes/scoring.test.mjs   (owned by MODES agent)
import * as THREE from 'three';
import { bus } from '../core/events.js';
import { ScoreKeeper } from './scoring.js';
const log = [];
for (const ev of ['score:trick', 'score:combo-end', 'ui:message', 'car:nearmiss']) bus.on(ev, (p) => log.push([ev, p.name || p.text || '', p.points ?? p.total ?? '', p.multiplier ?? '']));
function mkCar(id, x, z) {
  return { id, name: id, isLocal: true, position: new THREE.Vector3(x, 0, z), velocity: new THREE.Vector3(), forward: new THREE.Vector3(0, 0, 1), quaternion: new THREE.Quaternion(),
    airborne: false, wrecked: false, driverEjected: false, nitro: 0, addNitro(a) { this.nitro += a; }, _w: { x: 0, y: 0, z: 0 }, body: { angvel() { return this.car._w; } } };
}
const A = mkCar('A', 0, 0), B = mkCar('B', 10, 0), Cc = mkCar('C', -30, 0);
A.body.car = A; B.body.car = B; Cc.body.car = Cc;
const mode = { cars: new Map([[A.id, A], [B.id, B], [Cc.id, Cc]]), localCar: A, isAttract: false };
const sk = new ScoreKeeper(mode);
const dt = 1 / 60;
const step = (n, f) => { for (let i = 0; i < n; i++) { f && f(i); sk.fixedUpdate(dt); } };
// 1) jump with barrel roll
A.airborne = true; A._w = { x: 0, y: 0, z: Math.PI * 2 / 1.2 };
step(72); A.airborne = false; A._w = { x: 0, y: 0, z: 0 }; step(20);
console.log('after jump', sk.getCombo(A));
// 2) drift 2s: velocity at 30deg to forward
A.velocity.set(Math.sin(0.5) * 20, 0, Math.cos(0.5) * 20);
step(120); A.velocity.set(0, 0, 20); step(30);
console.log('after drift', sk.getCombo(A));
// 3) near miss: B passes 3m beside A fast
A.velocity.set(0, 0, 20); B.velocity.set(0, 0, -20);
B.position.set(3, 0, 12);
step(60, () => { B.position.z -= 40 * dt; });
console.log('after nearmiss', sk.getCombo(A));
// 4) slam B, then B wrecks -> takedown
B.position.set(0, 0, 3); A.velocity.set(0, 0, 18); B.velocity.set(0, 0, 0);
bus.emit('car:impact', { car: A, other: B, otherKind: 'car', relSpeed: 18, impulse: 5000 });
bus.emit('car:damage', { car: B, amount: 0.4 });
step(30); B.wrecked = true; sk.onWrecked(B); step(10);
console.log('after takedown', sk.getCombo(A), 'dmg', sk.get(A).damageDealt, 'td', sk.get(A).takedowns);
// 5) props
const prop = {}; bus.emit('prop:hit', { prop, car: A }); bus.emit('prop:broken', { prop, car: A, kind: 'mailbox', value: 80, position: new THREE.Vector3() });
for (let i = 0; i < 6; i++) { step(20); bus.emit('prop:broken', { prop: {}, car: A, kind: 'fence', value: 30, position: new THREE.Vector3() }); }
// explosion caused by A via barrel prop -> blast radius on C wreck
const barrel = {}; bus.emit('prop:hit', { prop: barrel, car: A });
bus.emit('explosion', { position: new THREE.Vector3(-30, 0, 0), radius: 8, source: barrel });
Cc.wrecked = true; sk.onWrecked(Cc);
// 6) pinball
for (let i = 0; i < 3; i++) { step(30); bus.emit('car:impact', { car: A, otherKind: 'static', relSpeed: 9 }); }
console.log('pending', sk.getCombo(A));
step(200);
console.log('banked score', sk.get(A).score, 'nitro', A.nitro.toFixed(3));
// 7) bail: start combo then land upside down
A.airborne = true; step(70); A.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI); A.airborne = false; step(20);
for (const l of log) console.log(l.join(' | '));
sk.dispose();
