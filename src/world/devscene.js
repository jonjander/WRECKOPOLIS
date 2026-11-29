// Dev/test scene for the WORLD module (owned by that module's agent). Run with:
//   npx electron . --dev=world [--track=downtown|suburbs|docks|scrapbowl|stadium|stadium-water|textures] [--view=chase|top|orbit]
//                  (views: chase|top|orbit|shortcut|shortcut-top)  [--tod=day|sunset|dawn|overcast|night] [--t0=0.3] [--speed=22] [--boomAt=3] [--shots=2,5,8 --shotPrefix=scratch/w --exitAfter=10]
// Slow cinematic flyover along the track path; after --boomAt seconds the nearest explosive prop ahead of the camera
// detonates (chain reaction + shockwave test). Logs prop / debris counts.
// run(ctx, args) is called with a fresh scene context ({scene, physics, fx, debris, audio, camera, cameraRig, renderer, input, net, session, replicator, game}).
// Return a mode-like object: { def, cars?: Map, localCar?, ais?: Map, fixedUpdate(dt), postPhysics(dt), update(dt, alpha), getHudState?(), isOver(){return false}, localFinished:false, dispose() }
import * as THREE from 'three';
import { buildTrack } from './Track.js';
import { getTrackDef } from './tracks.js';
import { buildStuntStadium } from './stadium.js';
import { bus, Subscriptions } from '../core/events.js';

export async function run(ctx, args) {
  if (args.track === 'textures') {
    const { runTextureViewer } = await import('./texviewer.js');
    return runTextureViewer(ctx, args);
  }
  if (args.eventLoop) {
    // full-event leak test: chain real quickRace loads (cars, AI, FX, props, life ...) and log GPU memory / heap / bodies
    // between them.  --eventLoop=6 --eventSecs=10   (exit with --exitAfter or after the loop)
    const seq = [['race', 'downtown'], ['race', 'suburbs'], ['race', 'docks'], ['derby', 'scrapbowl'], ['race', 'boardwalk'], ['race', 'downtown'], ['race', 'docks'], ['derby', 'scrapbowl']];
    const N = parseInt(args.eventLoop, 10) || 6, secs = parseFloat(args.eventSecs || 10);
    // track GPU-uploaded geometries (three registers a 'dispose' listener on first upload) to find survivors
    const live = new Map(); let evIdx = -1;
    const origAdd = THREE.EventDispatcher.prototype.addEventListener;
    THREE.BufferGeometry.prototype.addEventListener = function (type, fn) {
      if (type === 'dispose' && fn && fn.name === 'onGeometryDispose' && !live.has(this)) {
        live.set(this, { ev: evIdx, sig: (this.name || '') + '[' + Object.keys(this.attributes).join(',') + ']v' + (this.attributes.position?.count ?? 0) + (this.isInstancedBufferGeometry ? 'I' : ''), stack: (new Error().stack || '').split(String.fromCharCode(10)).slice(3, 9).map((s) => s.trim().replace(/\(.*[\\/]/, '(')).join(' < ') });
        origAdd.call(this, 'dispose', () => live.delete(this));
      }
      return origAdd.call(this, type, fn);
    };
    const dump = (tag) => {
      const hist = new Map();
      for (const [, v] of live) { if (v.ev < 0) continue; const k = v.sig + ' @ ' + v.stack.slice(0, 260); hist.set(k, (hist.get(k) || 0) + 1); }
      const top = [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
      console.log('[eventloop] survivors ' + tag + ': ' + [...live.values()].filter((v) => v.ev >= 0).length);
      for (const [k, n] of top) console.log('[eventloop]   ' + n + 'x ' + k);
    };
    const g = ctx.game, glr = ctx.renderer.renderer || ctx.renderer;
    const log = (tag) => { const m = glr.info.memory; console.log(`[eventloop] ${tag}: geometries=${m.geometries} textures=${m.textures} programs=${glr.info.programs?.length ?? '?'} bodies=${g.ctx?.physics?.world?.bodies?.len?.() ?? '-'} heap=${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)}MB`); };
    for (let k = 0; k < N; k++) {
      setTimeout(() => { log('live ' + k); g.unloadEvent?.(); }, 500 + k * secs * 1000 - 1200);
      setTimeout(() => { log('idle before ' + k); if (k >= 3) dump('idle ' + k); evIdx = k; const [kind, trackId] = seq[k % seq.length]; g.quickRace({ kind, trackId, aiCount: 19, laps: 3, name: 'loop ' + k }); }, 500 + k * secs * 1000);
    }
    setTimeout(() => { log('end'); g.unloadEvent?.(); setTimeout(() => { log('after unload'); }, 1500); }, 500 + N * secs * 1000);
    return { def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false, fixedUpdate() {}, postPhysics() {}, update() {}, isOver() { return false; }, getHudState() { return { kind: 'dev' }; }, dispose() {} };
  }
  if (args.reload) {
    // leak test: build + render + dispose every track N times, log GPU memory + physics bodies
    const ids = ['downtown', 'suburbs', 'docks', 'scrapbowl', 'boardwalk', 'pinecrest', 'amberwood'];
    const glr = ctx.renderer.renderer || ctx.renderer;
    for (let k = 0; k < parseInt(args.reload, 10) * ids.length; k++) {
      const tr = await buildTrack(getTrackDef(ids[k % ids.length]), ctx);
      if (k < ids.length) console.log(`[world-dev] ${ids[k]} crossings=${tr.crossings.length} (${tr.crossings.map((c) => c.kind[0] + c.t.toFixed(2) + '@' + c.position.x.toFixed(0) + ',' + c.position.z.toFixed(0) + ' w' + c.width).join(' ')}) sidewalks=${tr.sidewalks.map((s) => s.side + s.points.length).join(',')}`);
      tr.update(0.016, ctx.camera);
      glr.render(ctx.scene, ctx.camera);
      tr.dispose();
      glr.render(ctx.scene, ctx.camera);
      const m = glr.info.memory;
      console.log(`[world-dev] reload ${k} ${ids[k % ids.length]}: geometries=${m.geometries} textures=${m.textures} bodies=${ctx.physics.world.bodies.len()} colliders=${ctx.physics.world.colliders.len()} sceneChildren=${ctx.scene.children.length} heap=${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)}MB`);
    }
  }
  const view = args.view || 'chase';
  const speed = parseFloat(args.speed || (view === 'top' ? 40 : 22));
  const boomAt = parseFloat(args.boomAt || 3);
  const subs = new Subscriptions();
  let broken = 0, explosions = 0;
  subs.on('prop:broken', () => { broken++; });
  subs.on('explosion', (e) => { explosions++; try { ctx.fx?.explosion?.(e.position, 1); } catch {} });
  const cam = ctx.camera;
  const _look = new THREE.Vector3();
  let time = 0;
  let stadium = null, track = null;
  const t0 = parseFloat(args.t0 || 0);
  let t = t0;

  if (args.track === 'stadium' || args.track === 'stadium-water') {
    stadium = await buildStuntStadium(ctx, { seed: 1, timeOfDay: args.tod ? String(args.tod) : 'day', variant: args.track === 'stadium-water' ? 'water' : undefined });
    console.log('[world-dev] stadium built, ramp lip at z=' + stadium.rampTop.position.z.toFixed(1));
  } else {
    const def0 = getTrackDef(args.track || 'downtown');
    const def = args.tod ? { ...def0, timeOfDay: String(args.tod) } : def0;
    const t1 = performance.now();
    track = await buildTrack(def, ctx);
    console.log(`[world-dev] track ${def.id} built in ${(performance.now() - t1).toFixed(0)} ms: length=${track.path.length.toFixed(0)}m jumps=${track.jumps.map((j) => j.t0.toFixed(3) + "-" + j.tTop.toFixed(3) + "-" + j.t1.toFixed(3)).join(" ")} props=${track.props.props.length} propTypes=${track.props.drawCalls} spawns=${track.spawnPoints.length} cps=${track.checkpoints.length}`);
  }

  // find an explosive prop to detonate
  let target = null;
  if (track) {
    const S = track.path;
    const booms = track.props.props.filter((p) => p.type.explosive);
    if (booms.length && args.boomTarget === 'densest') {
      // the explosive with the most explosive neighbours within 4 m (barrel walls / pyramids)
      let best = -1;
      for (const b of booms) { let c = 0; for (const o of booms) if ((o.x - b.x) ** 2 + (o.z - b.z) ** 2 < 16) c++; if (c > best) { best = c; target = b; } }
      console.log(`[world-dev] densest explosive cluster: ${best} at ${target.x.toFixed(0)},${target.z.toFixed(0)}`);
    } else if (booms.length && args.t0 === undefined) {
      // start the camera ~45 m before the first explosive cluster
      const b = booms[Math.floor(booms.length / 3)];
      const cl = S.getClosest(new THREE.Vector3(b.x, b.y, b.z));
      t = ((cl.t - 45 / S.length) + 1) % 1;
      target = b;
    } else if (booms.length) {
      const p0 = S.sample(t).position;
      target = booms.reduce((a, b) => ((b.x - p0.x) ** 2 + (b.z - p0.z) ** 2 < (a.x - p0.x) ** 2 + (a.z - p0.z) ** 2 ? b : a));
    }
  }
  let boomed = false;
  ctx.cameraRig.setOverride((camera, dt) => {
    if (track) {
      const P = track.path;
      const named = view.startsWith('look:') ? track.group.getObjectByName(view.slice(5)) : null;
      if (view === 'boom' && target) {
        // frame the detonation target from ~22 m, slightly above, slow drift
        const a = 0.6 + time * 0.05;
        camera.position.set(target.x + Math.cos(a) * 22, target.y + 7, target.z + Math.sin(a) * 22); camera.lookAt(target.x, target.y + 1.5, target.z);
      } else if (named) {
        // --lookDist / --lookH / --lookAng (rad) / --lookSpin (rad/s) frame a named marker (forest landmarks: bridge0, lumberMill ...)
        const c = named.position; const a = parseFloat(args.lookAng || 0) + time * parseFloat(args.lookSpin ?? 0.2), R = parseFloat(args.lookDist || 55);
        camera.position.set(c.x + Math.cos(a) * R, c.y + parseFloat(args.lookH || 6), c.z + Math.sin(a) * R); camera.lookAt(c.x, c.y, c.z);
      } else       if ((view === 'shortcut' || view === 'shortcut-top') && track.shortcuts && track.shortcuts.length) {
        const sc = track.shortcuts[0], pts = sc.pts;
        const f = Math.min(pts.length - 2, Math.floor(time * speed / 2) % (pts.length - 1));
        const p = pts[f], q = pts[Math.min(pts.length - 1, f + 8)];
        if (view === 'shortcut') { camera.position.set(p.x, p.y + 3.2, p.z); camera.lookAt(q.x, q.y + 1.5, q.z); }
        else { const m = pts[Math.floor(pts.length / 2)]; camera.position.set(m.x + 60, m.y + 90, m.z + 60); camera.lookAt(m.x, m.y, m.z); }
      } else if (view === 'top') {
        const s = P.sample(t);
        const c = s.position;
        camera.position.set(c.x - s.tangent.x * 90, c.y + 110, c.z - s.tangent.z * 90);
        camera.lookAt(c.x + s.tangent.x * 40, c.y, c.z + s.tangent.z * 40);
      } else if (view === 'orbit') {
        const c = P.sample(t0).position;
        const a = time * 0.15;
        camera.position.set(c.x + Math.cos(a) * 60, c.y + 25, c.z + Math.sin(a) * 60);
        camera.lookAt(c.x, c.y + 2, c.z);
      } else {
        const s = P.sample(t), ahead = P.sample(t + 25 / P.length);
        camera.position.set(s.position.x, s.position.y + 3.6, s.position.z);
        _look.copy(ahead.position); _look.y += 1.5;
        camera.lookAt(_look);
      }
    } else if (stadium) {
      const z = Math.min(600, -10 + time * speed * 1.5);
      const y = Math.max(stadium.groundHeightAt(0, z), 0) + (view === 'top' ? 90 : 5);
      camera.position.set(view === 'top' ? -120 : 0, y, z);
      camera.lookAt(0, view === 'top' ? 0 : y - 2, z + 40);
    }
    return true;
  });

  return {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false, track: track || null,
    fixedUpdate(dt) { track?.fixedUpdate(dt); stadium?.fixedUpdate(dt); },
    postPhysics(dt) {},
    update(dt) {
      time += dt;
      if (track && view !== 'orbit') t = (t + (dt * speed) / track.path.length) % 1;
      if (!boomed && time > boomAt && track) {
        boomed = true;
        if (target && !target.broken) {
          console.log(`[world-dev] detonating ${target.kind} at ${target.x.toFixed(1)},${target.z.toFixed(1)}`);
          track.props.detonate(target);
        } else {
          const p = track.path.sample(t + 30 / track.path.length).position;
          bus.emit('explosion', { position: p.clone().setY(p.y + 0.5), radius: 10, force: 14, source: 'dev' });
        }
        setTimeout(() => console.log(`[world-dev] after boom: broken=${broken} explosions=${explosions} debris=${ctx.debris.count} activeProps=${track.props.active.length}`), 2000);
      }
      track?.update(dt, cam);
      stadium?.update(dt, cam);
    },
    isOver() { return false; },
    getHudState() { return { kind: 'dev' }; },
    dispose() { subs.dispose(); ctx.cameraRig.setOverride(null); track?.dispose(); stadium?.dispose(); },
  };
}
