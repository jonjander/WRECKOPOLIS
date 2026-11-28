// Garage 3D turntable (owned by UI): its own small WebGLRenderer on a DOM canvas.
// new GaragePreview(canvas); preview.setCar(spec, color); preview.update(dt); preview.dispose()
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createCarModel } from '../cars/CarModel.js';

export class GaragePreview {
  constructor(canvas) {
    this.canvas = canvas;
    this.ok = false;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
      this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.15;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.setClearColor(0x000000, 0);
      this.scene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
      pmrem.dispose();
      this.scene.environment = this.envRT.texture;
      this.camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
      this.camera.position.set(6.4, 2.3, 7.4);
      this.camera.lookAt(0, 0.35, 0);
      const hemi = new THREE.HemisphereLight(0xfff4d6, 0x6a4a9a, 1.1);
      const sun = new THREE.DirectionalLight(0xffffff, 2.6);
      sun.position.set(4, 8, 5); sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 20 });
      const rim = new THREE.DirectionalLight(0xff6ad5, 1.4); rim.position.set(-5, 3, -6);
      this.scene.add(hemi, sun, rim);
      // turntable
      this.table = new THREE.Group();
      this.scene.add(this.table);
      const discGeo = new THREE.CylinderGeometry(3.6, 3.75, 0.22, 48);
      const discMat = new THREE.MeshStandardMaterial({ color: 0x2b2470, roughness: 0.45, metalness: 0.3 });
      const disc = new THREE.Mesh(discGeo, discMat); disc.receiveShadow = true;
      const ringGeo = new THREE.TorusGeometry(3.68, 0.06, 8, 64);
      const ringMat = new THREE.MeshStandardMaterial({ color: 0xffd21a, emissive: 0xffaa00, emissiveIntensity: 0.6, roughness: 0.3 });
      const ring = new THREE.Mesh(ringGeo, ringMat); ring.rotation.x = Math.PI / 2; ring.position.y = 0.11;
      this.table.add(disc, ring);
      this._own = [discGeo, discMat, ringGeo, ringMat];
      this.carHolder = new THREE.Group();
      this.table.add(this.carHolder);
      this.model = null;
      this.angle = -0.6;
      this.spin = 0;
      this._drag = null;
      canvas.addEventListener('pointerdown', this._pd = (e) => { this._drag = { x: e.clientX }; canvas.setPointerCapture?.(e.pointerId); });
      canvas.addEventListener('pointermove', this._pm = (e) => { if (this._drag) { this.spin = (e.clientX - this._drag.x) * 0.01; this.angle += this.spin; this._drag.x = e.clientX; } });
      canvas.addEventListener('pointerup', this._pu = () => { this._drag = null; });
      this.ok = true;
      this.resize();
    } catch (e) {
      console.error('[ui] garage preview init failed', e);
    }
  }

  setCar(spec, color) {
    if (!this.ok || !spec) return;
    try {
      if (this.model && this.model.spec === spec) { this.model.setColor?.(color); this.color = color; return; }
      if (this.model) { this.carHolder.remove(this.model.root); try { this.model.dispose(); } catch {} this.model = null; }
      this.model = createCarModel(spec, { color });
      this.color = color;
      const root = this.model.root;
      root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      const wr = spec.dims?.wheelRadius ?? 0.35;
      root.position.y = 0.11 + wr;
      this.carHolder.add(root);
      // fit camera distance to car size
      const len = spec.dims?.length ?? 4.6;
      const d = 9.6 + (len - 4.5) * 1.4;
      this.camera.position.set(d * 0.78, 2.9 + (spec.dims?.height ?? 1.4) * 0.3, d);
      this.camera.lookAt(0, 0.45, 0);
      this.pop = 0;
    } catch (e) { console.error('[ui] garage preview setCar failed', e); }
  }

  resize() {
    if (!this.ok) return;
    const w = this.canvas.clientWidth || 800, h = this.canvas.clientHeight || 600;
    if (this._w === w && this._h === h) return;
    this._w = w; this._h = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  update(dt) {
    if (!this.ok) return;
    try {
      this.resize();
      if (!this._drag) { this.spin += (0.45 * dt - this.spin) * Math.min(1, dt * 3); this.angle += this.spin; }
      this.table.rotation.y = this.angle;
      if (this.pop !== undefined && this.pop < 1) { this.pop = Math.min(1, this.pop + dt * 4); const s = 0.85 + 0.15 * Math.sin(this.pop * Math.PI * 0.5) + Math.sin(this.pop * Math.PI) * 0.06; this.carHolder.scale.setScalar(s); this.carHolder.position.y = (1 - this.pop) * 0.6; }
      this.renderer.render(this.scene, this.camera);
    } catch (e) { if (!this._err) { this._err = true; console.error('[ui] garage preview render failed', e); } }
  }

  dispose() {
    if (!this.ok) return;
    this.ok = false;
    try {
      this.canvas.removeEventListener('pointerdown', this._pd);
      this.canvas.removeEventListener('pointermove', this._pm);
      this.canvas.removeEventListener('pointerup', this._pu);
      if (this.model) { try { this.model.dispose(); } catch {} }
      this.scene.traverse((o) => { if (o.isMesh && o.material && !this._own.includes(o.material)) { /* model materials disposed by model */ } });
      for (const x of this._own) x.dispose();
      this.envRT.dispose();
      this.renderer.dispose();
      this.renderer.forceContextLoss?.();
    } catch (e) { console.error('[ui] garage preview dispose failed', e); }
  }
}
