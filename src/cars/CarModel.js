// STUB (owned by CARS agent) — procedural low-poly car model. Defines the CarModel contract.
// COORDINATE CONVENTION (whole project): car local +Z = forward, +Y = up, +X = car's LEFT, -X = car's RIGHT
//   (this matches Object3D.lookAt, which points +Z at the target). Wheel order: 0 FL (+x,+z), 1 FR (-x,+z), 2 RL (+x,-z), 3 RR (-x,-z).
//   Model origin = wheel-center height at rest, centered between the axles. Ground is at y = -wheelRadius at rest.
import * as THREE from 'three';

export function createCarModel(spec, opts = {}) { return new CarModel(spec, opts); }

export class CarModel {
  constructor(spec, { color = '#d42a1e' } = {}) {
    this.spec = spec;
    const d = spec.dims;
    this.root = new THREE.Group();
    this.root.name = 'car:' + spec.id;
    this.paint = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.4 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.8 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.1, metalness: 0.8 });
    const bodyH = (d.height - d.rideHeight) * 0.55;
    const body = new THREE.Mesh(new THREE.BoxGeometry(d.width, bodyH, d.length), this.paint);
    body.position.y = d.rideHeight - d.wheelRadius + bodyH / 2;
    body.castShadow = true; body.receiveShadow = true;
    this.root.add(body);
    const cabH = d.height - d.rideHeight - bodyH;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(d.width * 0.85, cabH, d.length * 0.45), glass);
    cab.position.set(0, body.position.y + bodyH / 2 + cabH / 2, -d.length * 0.05);
    cab.castShadow = true;
    this.root.add(cab);
    this.body = body;
    this.wheels = [];
    const wg = new THREE.CylinderGeometry(d.wheelRadius, d.wheelRadius, 0.25, 12);
    wg.rotateZ(Math.PI / 2);
    const hw = d.track / 2, hl = d.wheelbase / 2;
    const mounts = [[hw, hl], [-hw, hl], [hw, -hl], [-hw, -hl]];
    for (const [x, z] of mounts) {
      const pivot = new THREE.Group(); pivot.position.set(x, 0, z);
      const wheel = new THREE.Mesh(wg, dark); wheel.castShadow = true;
      pivot.add(wheel); this.root.add(pivot);
      this.wheels.push({ pivot, wheel, baseY: 0 });
    }
    this.lights = { brake: false, reverse: false, head: true };
    // dimensions other modules may use (e.g. ragdoll seat position, camera offsets)
    this.seatOffset = new THREE.Vector3(d.track * 0.22, d.rideHeight - d.wheelRadius + bodyH + 0.1, -d.length * 0.02);
    this.windshieldOffset = new THREE.Vector3(0, d.rideHeight - d.wheelRadius + bodyH + cabH * 0.5, d.length * 0.18);
    this.exhaustOffsets = [new THREE.Vector3(-d.track * 0.3, d.rideHeight - d.wheelRadius + 0.1, -d.length / 2)];
    this.detachedParts = new Set();
  }

  /** i: 0 FL, 1 FR, 2 RL, 3 RR. steer (rad), spin (rad accumulated), compression 0..1, suspOffset (m, local y of wheel center relative to mount) */
  setWheelState(i, { steer = 0, spin = 0, compression = 0, suspOffset = 0 } = {}) {
    const w = this.wheels[i]; if (!w) return;
    w.pivot.rotation.y = steer;
    w.wheel.rotation.x = spin;
    w.pivot.position.y = suspOffset + 0.35 * 0.0; // stub: ignore suspension visuals
  }

  /** Dent the body. localPoint/localDir in car-local space, strength 0..1+ */
  applyDeformation(localPoint, localDir, strength) {}

  /** Detach a named part ('hood','trunk','bumperF','bumperR','doorL','doorR','wheelFL'...). Returns {object: THREE.Object3D (world-space detached), halfExtents} or null. */
  detachPart(name) { return null; }

  /** 0..1 visual wear (dirt, scratches); smoke/fire are FX module's job. */
  setDamageLevel(level) {}

  setLights({ brake = false, reverse = false, head } = {}) { this.lights.brake = brake; this.lights.reverse = reverse; if (head !== undefined) this.lights.head = head; }

  /** Show/hide the driver mesh (hidden after ejection). */
  setDriverVisible(v) {}

  setColor(color) { this.paint.color.set(color); }

  dispose() {
    this.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
}
