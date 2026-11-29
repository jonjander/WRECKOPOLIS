// Core renderer: owns the WebGLRenderer, the active scene + camera, and the post pipeline.
// The post-processing pipeline itself lives in src/fx/post.js (FX module).
import * as THREE from 'three';
import { createPostPipeline } from '../fx/post.js';
import { settings } from '../core/settings.js';
import { args, IS_WEB, platform } from '../core/env.js';
import { scanSceneForNaN, probePixels } from './nanprobe.js';

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,          // MSAA handled by the post pipeline's render target
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false; // multi-pass post: reset once per frame in render()
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 2500);
    this.camera.position.set(0, 5, 10);
    this.post = null;
    this.quality = (typeof args().quality === 'string' && args().quality) || settings.quality || 'high';
    this.pixelRatio = 1;
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.applyQuality(this.quality);
    this.resize();
  }

  applyQuality(q) {
    this.quality = q;
    const dpr = window.devicePixelRatio || 1;
    this.pixelRatio = q === 'low' ? Math.min(dpr, 1) * 0.75 : q === 'medium' ? Math.min(dpr, 1.25) : Math.min(dpr, 2);
    // phones/tablets (browser build): small CSS viewports (iPhone Pro Max landscape 932x430 @3x) -> low renders 1:1 CSS px,
    // medium caps at 1.5x, high at 2x (never the full 3x backing store: fill-rate + memory)
    if (IS_WEB && platform.isMobile) this.pixelRatio = q === 'low' ? 1 : q === 'medium' ? Math.min(dpr, 1.5) : Math.min(dpr, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.shadowMap.enabled = q !== 'low';
    this.rebuildPost();
    this.resize();
  }

  rebuildPost() {
    try { this.post?.dispose?.(); } catch {}
    // browser build: the post pipeline renders into half-float targets; a GPU/browser that can't render to float colour
    // buffers would show a black screen -> draw directly instead (no bloom/grade, but playable)
    if (IS_WEB && this._floatRT === undefined) {
      try { const ex = this.renderer.extensions; this._floatRT = !!(ex.has('EXT_color_buffer_float') || ex.has('EXT_color_buffer_half_float')); } catch { this._floatRT = true; }
      if (!this._floatRT) console.warn('[render] no float render targets: post-processing disabled');
    }
    if (IS_WEB && this._floatRT === false) { this.post = null; return; }
    try {
      this.post = createPostPipeline(this.renderer, this.scene, this.camera, { quality: this.quality });
    } catch (e) {
      console.error('post pipeline failed, falling back to direct render', e);
      this.post = null;
    }
  }

  /** Swap the active scene/camera (post pipeline is rebuilt to point at them). */
  setScene(scene, camera = this.camera) {
    this.scene = scene;
    this.camera = camera;
    if (this.post?.setScene) this.post.setScene(scene, camera);
    else this.rebuildPost();
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post?.setSize?.(w, h, this.pixelRatio);
  }

  render(dt) {
    this.renderer.info.reset();
    if (this._nanDebug === undefined) this._nanDebug = !!args().nanDebug;
    if (this._nanDebug) {
      this._nanFrame = (this._nanFrame || 0) + 1;
      if (this._nanFrame % 90 === 0) { try { scanSceneForNaN(this.scene); } catch (e) { console.error('[nanprobe] failed', e); } }
      if (this._nanFrame % 20 === 0) { try { probePixels(this.renderer, this.scene, this.camera); } catch (e) { console.error('[pixelprobe] failed', e); } }
    }
    if (this.post) this.post.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  /** Grab the current frame as a PNG data URL (call right after render()). */
  screenshotDataURL() {
    return this.canvas.toDataURL('image/png');
  }

  get info() { return this.renderer.info; }
}
