// Texture viewer dev scene for the WORLD module: shows every procedural texture from textures.js on flat,
// unlit planes. Run: electron . --dev=world --track=textures [--zoom=<name>] [--shot=scratch/tex.png --shotAt=3]
import * as THREE from 'three';
import { getTex, TEXTURE_NAMES, makeLabelTexture } from './textures.js';

const FACADE = /^facade_|^garage_door$/;
const TRANSPARENT = new Set(['graffiti', 'crosswalk', 'cloud']);
const TINTS = [0xffffff, 0xffb3c6, 0xa8f0d0, 0xffd29e, 0x9fd4ff];

export async function runTextureViewer(ctx, args = {}) {
  const { scene, camera } = ctx;
  const group = new THREE.Group();
  const owned = []; // geometries / materials / label textures we created
  const prevBg = scene.background, prevFog = scene.fog;
  scene.background = new THREE.Color(0xd8dadf);
  scene.fog = null;
  const amb = new THREE.AmbientLight(0xffffff, 3);
  scene.add(amb);
  scene.add(group);

  const addPlane = (name, x, y, w, h, { tint = 0xffffff, repeat = 1, label = true } = {}) => {
    const tex = getTex(name);
    const geo = new THREE.PlaneGeometry(w, h);
    if (repeat !== 1) { const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * repeat, uv.getY(i) * repeat); uv.needsUpdate = true; }
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: tint, toneMapped: false, transparent: TRANSPARENT.has(name), side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat); mesh.position.set(x, y, 0); group.add(mesh);
    owned.push(geo, mat);
    if (TRANSPARENT.has(name)) { // dark backing so white/alpha textures read
      const bg = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: name === 'cloud' ? 0x6fb6ff : 0x55585f, toneMapped: false }));
      bg.position.set(x, y, -0.01); group.add(bg); owned.push(bg.geometry, bg.material);
    }
    if (label) {
      const lt = makeLabelTexture(name, { w: 256, h: 32, fg: '#222', font: 'bold 22px Arial' });
      const lg = new THREE.PlaneGeometry(1.6, 0.2), lm = new THREE.MeshBasicMaterial({ map: lt, transparent: true, toneMapped: false });
      const lmesh = new THREE.Mesh(lg, lm); lmesh.position.set(x, y - h / 2 - 0.14, 0); group.add(lmesh);
      owned.push(lg, lm, lt);
    }
  };

  const aspectOf = (name) => { const img = getTex(name).image; return img.width / img.height; };
  const zoom = args.zoom && args.zoom !== true ? String(args.zoom) : null;
  let viewW, viewH, cx = 0, cy = 0;
  if (zoom && FACADE.test(zoom)) {
    const n = 3, s = 3.2;
    for (let i = 0; i < n; i++) addPlane(zoom, (i - (n - 1) / 2) * (s + 0.25), 0, s, s, { tint: TINTS[i], repeat: 2, label: i === 0 });
    viewW = n * (s + 0.25); viewH = s + 0.6;
  } else if (zoom) {
    const a = aspectOf(zoom); let w = 10, h = w / a; if (h > 5.6) { h = 5.6; w = h * a; }
    addPlane(zoom, 0, 0, w, h); viewW = w + 0.4; viewH = h + 0.6;
  } else {
    const cols = 7, cw = 2.0, ch = 1.85;
    TEXTURE_NAMES.forEach((name, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      const fac = FACADE.test(name);
      const a = fac ? 1 : aspectOf(name);
      let w = 1.8, h = w / a; if (h > 1.5) { h = 1.5; w = h * a; }
      addPlane(name, col * cw, -row * ch, w, h, { repeat: fac ? 2 : 1 });
    });
    const rows = Math.ceil(TEXTURE_NAMES.length / cols);
    cx = ((cols - 1) * cw) / 2; cy = (-(rows - 1) * ch) / 2;
    viewW = cols * cw; viewH = rows * ch + 0.2;
  }
  // fit the camera
  const vfov = THREE.MathUtils.degToRad(camera.fov || 70), aspect = camera.aspect || 16 / 9;
  const distH = viewH / 2 / Math.tan(vfov / 2), distW = viewW / 2 / (Math.tan(vfov / 2) * aspect);
  camera.position.set(cx, cy, Math.max(distH, distW) * 1.02);
  camera.lookAt(cx, cy, 0);
  camera.updateProjectionMatrix?.();

  return {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false,
    fixedUpdate() {}, postPhysics() {}, update() {}, isOver() { return false; },
    dispose() {
      scene.remove(group); scene.remove(amb);
      for (const o of owned) o.dispose?.();
      scene.background = prevBg; scene.fog = prevFog;
    },
  };
}
