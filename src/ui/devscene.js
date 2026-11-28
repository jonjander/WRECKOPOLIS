// Dev/test scene for the UI module. Feeds a fake, fully populated HUD state so every HUD panel can be screenshotted.
//   electron . --dev=ui [--hud=race|derby|stunt|spectate] [--shot=scratch/x.png --shotAt=5 --exitAfter=7]
// The camera glides along the real downtown track as a backdrop; trick callouts / messages / music toast fire on a timer.
import * as THREE from 'three';
import { bus } from '../core/events.js';
import { buildTrack } from '../world/Track.js';
import { getTrackDef } from '../world/tracks.js';
import { createEnvironment } from '../world/environment.js';

const NAMES = ['Dirk Dynamo', 'Vicky Vroom', 'Big Earl', 'Tex Torque', 'Rita Rampage', 'Moe Mangle', 'Lars Lugnut', 'Candy Crash', 'Hank Hubcap', 'Wanda Wreck', 'Bjorn Burnout'];
const COLORS = ['#d42a1e', '#1e5fd4', '#f2c41a', '#1f9e3c', '#f07a12', '#e8e8e8', '#8a1fd4', '#18c4c4', '#ff4fa3', '#b8f21a', '#9aa4ad'];
const TRICKS = [['BIG AIR', 450], ['BARREL ROLL', 800], ['T-BONE', 600], ['NEAR MISS', 150], ['SIDESWIPE', 300], ['WRECKED HIM!', 1200], ['DRIFT KING', 500]];

export async function run(ctx, args) {
  const variant = String(args.hud || 'race');
  let track = null, env = null;
  try { track = await buildTrack(getTrackDef('downtown'), ctx); } catch (e) { console.error('[ui dev] track failed, using bare environment', e); env = createEnvironment(ctx.scene, { timeOfDay: 'day' }); }
  const path = track?.path;
  const pts = path ? path.samples.filter((_, i) => i % 3 === 0).map((s) => ({ x: s.position.x, z: s.position.z })) : [];
  const local = { id: 'me', name: 'You', color: '#ff2fa0', position: new THREE.Vector3(), forward: new THREE.Vector3(0, 0, 1), nitroActive: false, isLocal: true };
  let t = 0, camT = 0.02, trickT = 0.5, trickN = 0;
  const look = new THREE.Vector3();
  const standings = [];
  const total = 12;
  for (let i = 0; i < total; i++) {
    const isMe = i === 2;
    standings.push({ id: isMe ? 'me' : 'p' + i, name: isMe ? 'YOU' : NAMES[i % NAMES.length], color: isMe ? '#ff2fa0' : COLORS[i % COLORS.length], position: i + 1, gap: i * 1.37 + (i > 6 ? i * 0.4 : 0),
      finished: false, wrecked: i === 9, isLocal: isMe, isAI: i > 5, disconnected: i === 11 });
  }
  const mm = { points: pts, cars: standings.map((s, i) => ({ x: 0, z: 0, color: s.color, isLocal: s.isLocal, _i: i })) };

  setTimeout(() => {
    ctx.game.ui.show('hud');
    setTimeout(() => bus.emit('audio:track', { title: 'The Hubcaps - Totally Wrecked (Demo Tape)' }), 600);
    setTimeout(() => bus.emit('ui:message', { text: 'Big Earl joined the game', style: 'small' }), 900);
    setTimeout(() => bus.emit('ui:message', { text: 'FINAL LAP!', style: 'warn', ms: 2500 }), 1500);
    if (variant === 'board') ctx.game.ui.hud.forceBoard = true;
  }, 80);

  const scene = {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: local, localFinished: false, track,
    fixedUpdate() {}, postPhysics() {},
    update(dt) {
      t += dt;
      try {
        if (path) {
          camT = (camT + dt * 0.006) % 1;
          const s = path.sample(camT), a = path.sample(camT + 0.012);
          local.position.copy(a.position); local.forward.copy(a.tangent);
          ctx.camera.position.copy(s.position); ctx.camera.position.y += 3.2;
          look.copy(a.position); look.y += 1.2; ctx.camera.lookAt(look);
          ctx.camera.fov = 70; ctx.camera.updateProjectionMatrix();
          for (const c of mm.cars) { const p = path.sample(camT + 0.012 + (2 - c._i) * 0.006); c.x = p.position.x; c.z = p.position.z; }
        }
        track?.update(dt, ctx.camera); env?.update(dt, ctx.camera);
        trickT -= dt;
        if (variant !== 'stunt' && variant !== 'spectate' && trickT <= 0) {
          trickN++;
          if (trickN % 5 === 0) { bus.emit('score:combo-end', { car: local, total: 4850 + trickN * 10 }); trickT = 2.6; }
          else { const [name, points] = TRICKS[trickN % TRICKS.length]; bus.emit('score:trick', { car: local, name, points, combo: trickN % 5, multiplier: trickN % 5 }); trickT = 0.9; }
        }
      } catch (e) { if (!scene._e) { scene._e = true; console.error('[ui dev] update', e); } }
    },
    getHudState() {
      const sp = 142 + Math.sin(t * 0.7) * 38;
      const hs = {
        kind: variant === 'derby' ? 'derby' : variant === 'stunt' ? 'stunt' : 'race',
        countdown: 0, started: true, speedKmh: sp, rpm: 3200 + ((t * 1800) % 3600), maxRpm: 7000, gear: 1 + Math.floor((t * 0.4) % 5),
        nitro: (Math.sin(t * 0.5) * 0.5 + 0.5), nitroActive: Math.sin(t * 0.5) < -0.3, health: 0.62, damage: { front: 0.7, rear: 0.15, left: 0.4, right: 0.05 },
        position: 3, total, lap: 2, laps: 3, raceTime: 61.2 + t, lapTime: 21.4 + t, bestLap: 38.27, lastLap: 39.85, dnfTimer: 0, wrongWay: false,
        standings, spectating: variant === 'spectate', spectateName: 'Vicky Vroom', combo: null, score: 12450 + Math.floor(t * 3) * 150, message: null, minimap: mm,
      };
      if (variant === 'derby') { hs.derby = { alive: 7, timeLeft: Math.max(0, 94 - t), points: 2350 }; hs.laps = 0; hs.lap = 0; }
      if (variant === 'stunt') {
        const phase = ['runup', 'aim', 'flight', 'scored'][Math.floor(t / 2.5) % 4];
        hs.stunt = { name: 'Air Mail', attempt: 2, attempts: 3, phase, aimAngle: 30 + Math.sin(t * 2.2) * 18, aimMin: 20, aimMax: 45, lastScore: phase === 'scored' ? 87.4 : 64.2, best: 87.4, unit: 'm',
          leaderboard: [{ name: 'Big Earl', best: 92.1 }, { name: 'You', best: 87.4, isLocal: true }, { name: 'Vicky Vroom', best: 71.9 }, { name: 'Tex Torque', best: 55.0 }] };
      }
      return hs;
    },
    isOver() { return false; },
    dispose() { try { track?.dispose(); env?.dispose(); } catch (e) { console.error(e); } },
  };
  return scene;
}
