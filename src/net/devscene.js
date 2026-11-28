// Dev/test scene for the NET module: live network diagnostics over a sunny backdrop.
//   npx electron . --dev=net                      LAN browser + status (no room)
//   npx electron . --dev=net --netHost            host a room            (add --instance=N for several local copies)
//   npx electron . --dev=net --netJoin=lan        join first LAN room (or --netJoin=CODE / --netJoin=1.2.3.4)
//   [--shot=scratch/net.png --shotAt=5 --exitAfter=7]
// Keys: H host, J join first LAN room, L leave, R toggle ready, T start tournament (leader), C send a chat line.
// run(ctx, args) is called with a fresh scene context ({scene, physics, fx, debris, audio, camera, cameraRig, renderer, input, net, session, replicator, game}).
import { createEnvironment } from '../world/environment.js';
import { bus } from '../core/events.js';

export async function run(ctx, args) {
  const env = createEnvironment(ctx.scene, { timeOfDay: 'day' });
  ctx.camera.position.set(0, 5, 12); ctx.camera.lookAt(0, 0, 0);
  const { net, session } = ctx;
  const log = [];
  const push = (t) => { log.push(t); if (log.length > 10) log.shift(); };
  const offs = [
    bus.on('net:status', (s) => push(`status ${s.status}: ${s.message}`)),
    bus.on('net:peer-joined', (p) => push('peer joined ' + p.peerId)),
    bus.on('net:peer-left', (p) => push(`peer left ${p.peerId} (${p.reason})`)),
    bus.on('net:chat', (c) => push(`<${c.name}> ${c.text}`)),
    bus.on('ui:message', (m) => push('» ' + m.text + (m.sub ? ' — ' + m.sub : ''))),
    bus.on('session:leader-changed', (m) => push('leader -> ' + m.leaderId)),
  ];
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:12px;top:12px;right:12px;font:13px Consolas,monospace;color:#fff;background:rgba(20,40,90,.72);padding:10px 14px;z-index:9999;white-space:pre;pointer-events:none;border-radius:6px;text-shadow:0 1px 0 #000';
  document.body.appendChild(el);

  const host = async () => { const r = await session.host(); push('host -> ' + JSON.stringify(r)); };
  const join = async (code) => { push('joining ' + code + '…'); const r = await session.join(code); push('join -> ' + JSON.stringify(r)); };
  if (args.netHost) host();
  else if (args.netJoin) {
    const code = args.netJoin === true ? 'lan' : String(args.netJoin);
    const retry = async () => { const r = await session.join(code); push('join -> ' + JSON.stringify(r)); if (!r.ok && !session.isOnline) setTimeout(retry, 2000); };
    retry();
  }
  const onKey = (e) => {
    if (e.code === 'KeyH') host();
    else if (e.code === 'KeyJ') join('lan');
    else if (e.code === 'KeyL') session.leave();
    else if (e.code === 'KeyR') session.setReady(!session.localPlayer?.ready);
    else if (e.code === 'KeyT') session.startTournament();
    else if (e.code === 'KeyC') session.sendChat('Hello from ' + (session.localPlayer?.name || net.localId));
  };
  window.addEventListener('keydown', onKey);

  let acc = 1;
  const render = () => {
    const st = net.stats();
    const s = session.state;
    const lines = [];
    lines.push(`WRECKOPOLIS NET  id=${net.localId}  status=${net.status}  ${net.statusMessage || ''}`);
    lines.push(`room=${net.roomCode || '-'}  peers=${st.peers}  up=${st.upKbps}kbps  down=${st.downKbps}kbps  rtt=${st.avgRtt}ms  relayed=${st.relayed || 0}  time=${Math.round(net.time() % 1e6)}`);
    lines.push(`internet: ${net.internetMessage || net.internetStatus}   LAN: ${net.lanStatus}`);
    for (const p of net.peers.values()) lines.push(`  peer ${p.id.padEnd(16)} ${String(p.name).padEnd(14)} ${p.connected ? 'up  ' : 'DOWN'} via=${String(p.via).padEnd(6)} rtt=${p.rtt}ms`);
    const rooms = net.getLanRooms();
    lines.push(`LAN rooms: ${rooms.length ? '' : '(none yet)'}`);
    for (const r of rooms) lines.push(`  ${r.roomCode}  ${r.hostName.padEnd(14)} ${r.players}/${r.maxPlayers} ${r.phase.padEnd(9)} ${r.address} v${r.version}${r.compatible ? '' : '  INCOMPATIBLE'}`);
    if (s) {
      const left = session.secondsLeft();
      lines.push(`session ${s.id} v${s.v} phase=${s.phase}${left !== null ? ` (${s.deadlineKind} in ${left.toFixed(1)}s)` : ''} leader=${s.leaderId}${session.isLeader ? ' (me)' : ''}`);
      for (const p of Object.values(s.players)) if (!p.isAI) lines.push(`  ${p.id === net.localId ? '*' : ' '} ${p.name.padEnd(16)} ${p.connected ? '' : '[gone] '}${p.ready ? 'READY ' : ''}${p.spectator ? 'spectating ' : ''}owner=${p.ownerId} joined=${Math.round(p.joinedAt % 1e6)}`);
      lines.push(`  AI: ${Object.values(s.players).filter((p) => p.isAI).length}   playlist: ${s.playlist.map((e) => e.kind + ':' + (e.trackId || e.stuntId)).join(', ') || '-'}`);
    }
    lines.push('', ...log, '', 'H host  J join LAN  L leave  R ready  T start tournament  C chat');
    el.textContent = lines.join('\n');
  };

  return {
    def: { kind: 'dev' }, cars: new Map(), ais: new Map(), localCar: null, localFinished: false,
    fixedUpdate(dt) {}, postPhysics(dt) {},
    update(dt, alpha) { env.update(dt, ctx.camera); acc += dt; if (acc > 0.25) { acc = 0; try { render(); } catch (e) { console.error(e); } } },
    isOver() { return false; },
    dispose() { env.dispose(); el.remove(); window.removeEventListener('keydown', onKey); for (const off of offs) off(); },
  };
}
