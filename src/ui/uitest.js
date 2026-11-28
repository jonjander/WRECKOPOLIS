// Scripted UI smoke test (owned by UI): electron . --uiTest [--timeout=90]
// Drives the menus with synthetic key presses through every screen and back, logging "[uitest] ..." lines,
// and fails loudly ("[uitest] FAIL") if a step lands on an unexpected screen. Quits when done.
import { quitApp } from '../core/env.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function key(code, hold = 70) {
  window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
  await wait(hold);
  window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
  await wait(110);
}

/**
 * Multiplayer UI-path test: electron . --uiMp=host|join [--instance=N --name=X]
 * host: MAIN -> MULTIPLAYER -> HOST GAME -> lobby -> READY.  join: MAIN -> MULTIPLAYER -> wait for a LAN room ->
 * JOIN LAN GAME -> lobby -> READY. When every human is ready the session auto-starts the tournament (5 s).
 * After each tournament the lobby comes back and everyone re-readies (tests the second tournament path).
 */
export async function runMpUiTest(ui, role) {
  const g = ui.game;
  const log = (m) => console.log('[mpui] ' + m);
  const goto = async (label) => {
    for (let i = 0; i < 14; i++) { if (ui.cur?.menu?.current?.label === label) return true; await key('ArrowDown'); }
    log('FAIL could not focus ' + label + ' on ' + ui.screen); return false;
  };
  try {
    await wait(1800);
    if (ui.screen !== 'main') log('WARN boot screen=' + ui.screen);
    await goto('MULTIPLAYER'); await key('Enter'); await wait(300);
    log('screen ' + ui.screen);
    if (role === 'host') {
      await goto('HOST GAME'); await key('Enter');
    } else {
      for (let i = 0; i < 60 && !(ui.cur?.rooms?.length); i++) await wait(500);
      log('lan rooms: ' + (ui.cur?.rooms || []).map((r) => r.hostName + '@' + r.address + ' ' + r.phase).join(', '));
      await goto('JOIN LAN GAME'); await key('Enter');
    }
    for (let i = 0; i < 40 && ui.screen !== 'lobby'; i++) await wait(250);
    log('in lobby? screen=' + ui.screen + ' leader=' + g.session.isLeader + ' room=' + g.net.roomCode);
    let rounds = 0;
    const readyUp = async () => {
      await wait(1500 + Math.random() * 800);
      if (ui.screen !== 'lobby') return;
      ui.cur.menu.index = 0; ui.cur.menu.refresh(); await key('Enter'); // READY toggle
      ui.cur?.sendChat?.('ready from ' + (g.session.localPlayer?.name || '?'));
      log('ready=' + !!g.session.localPlayer?.ready + ' players=' + Object.values(g.session.state?.players || {}).filter((p) => !p.isAI).length);
    };
    const { args } = await import('../core/env.js');
    if (!(args().autokick && role === 'host')) await readyUp();
    if (args().autokick && role === 'host') {
      await wait(parseFloat(args().autokick) * 1000);
      const ix = ui.cur?.menu?.items.findIndex((it) => it.label === 'KICK');
      log('kick item index=' + ix + ' screen=' + ui.screen + ' kickable=' + (ui.cur?.kickable?.() || []).map((p) => p.name).join(','));
      if (ix >= 0) { ui.cur.menu.index = ix; ui.cur.menu.refresh(); await key('Enter'); await wait(300); await key('Enter'); await wait(1500); }
      log('after kick humans=' + Object.values(g.session.state?.players || {}).filter((p) => !p.isAI).map((p) => p.name).join(','));
    }
    // back in the lobby after a tournament -> ready up again (second tournament)
    g.session.bus.on('session:lobby', () => { rounds++; log('back in lobby (round ' + rounds + ')'); setTimeout(readyUp, 1500); });
    g.session.bus.on('net:chat', (m) => log('chat ' + m.name + ': ' + m.text));
    g.session.bus.on('session:ended', (e) => log('session ended: ' + (e && e.reason) + ' -> screen ' + ui.screen));
  } catch (e) { log('FAIL exception ' + (e && e.stack || e)); }
}

export async function runUiTest(ui) {
  const g = ui.game;
  let fails = 0;
  const expect = (screen, label) => {
    const ok = ui.screen === screen;
    if (!ok) fails++;
    console.log(`[uitest] ${ok ? 'ok  ' : 'FAIL'} ${label}: screen=${ui.screen}${ok ? '' : ' expected=' + screen}`);
  };
  const press = async (code, n = 1) => { for (let i = 0; i < n; i++) await key(code); };
  const goto = async (label) => {
    for (let i = 0; i < 14; i++) { if (ui.cur?.menu?.current?.label === label) return; await key('ArrowDown'); }
    fails++; console.log(`[uitest] FAIL could not focus "${label}" on ${ui.screen}`);
  };
  try {
    await wait(1500);
    expect('main', 'boot');
    await goto('QUICK RACE'); await press('Enter');
    expect('quickrace', 'quick race setup');
    await press('ArrowUp', 5); await press('ArrowRight'); await press('ArrowRight'); await press('ArrowLeft', 2);
    await press('Escape'); expect('main', 'back from quick race');
    await goto('GARAGE'); await press('Enter'); expect('garage', 'garage');
    await wait(400); await press('ArrowRight'); await press('ArrowDown'); await press('ArrowRight'); await wait(300);
    await press('Escape'); expect('main', 'back from garage');
    await goto('OPTIONS'); await press('Enter'); expect('options', 'options');
    await press('ArrowRight'); await press('ArrowLeft');
    await press('Escape'); expect('main', 'back from options');
    await goto('MULTIPLAYER'); await press('Enter'); expect('multiplayer', 'multiplayer');
    await press('Escape'); expect('main', 'back from multiplayer');
    await goto('HOW TO PLAY'); await press('Enter'); expect('help', 'how to play');
    await press('Escape'); expect('main', 'back from how to play');
    await goto('WRECK CUP'); await press('Enter'); expect('cup', 'cup setup');
    await press('ArrowUp', 5); await press('ArrowRight'); await press('ArrowLeft');
    await press('Escape'); expect('main', 'back from cup setup');
    // double-trigger guard: Enter spam on a menu item must not stack screens
    await goto('GARAGE'); await press('Enter'); await press('Escape'); await press('Escape'); expect('main', 'garage enter/esc spam');
    await goto('QUICK RACE'); await press('Enter'); expect('quickrace', 'quick race again');
    await press('Enter');
    await wait(2500); expect('hud', 'race loaded');
    {
      const { settings } = await import('../core/settings.js');
      const lc = g.mode?.localCar;
      const ok = lc && lc.spec?.id === settings.carId && String(lc.color || '').toLowerCase() === String(settings.carColor).toLowerCase();
      if (!ok) fails++;
      console.log(`[uitest] ${ok ? 'ok  ' : 'FAIL'} garage choice applied: car=${lc?.spec?.id} color=${lc?.color} settings=${settings.carId}/${settings.carColor}`);
    }
    await wait(5000);
    await press('Escape'); expect('pause', 'pause');
    await goto('OPTIONS'); await press('Enter'); expect('options', 'options from pause');
    await press('Escape'); expect('pause', 'back to pause');
    await goto('HOW TO PLAY'); await press('Enter'); expect('help', 'help from pause');
    await press('Escape'); expect('pause', 'back to pause from help');
    await press('Escape'); expect('hud', 'resume');
    await wait(800);
    await press('Escape'); expect('pause', 'pause again');
    await goto('RESTART'); await press('Enter'); await wait(2500); expect('hud', 'restart');
    await wait(1500);
    await press('Escape'); await goto('QUIT TO MENU'); await press('Enter'); await wait(600); expect('main', 'quit to menu');
    ui.show('results'); await wait(900); await press('Enter'); await wait(400); expect('main', 'results -> menu (offline)');
    ui.show('podium'); await wait(1300); await press('Enter'); await wait(400); expect('main', 'podium -> menu (offline)');
    // offline pause freezes the countdown and the session deadlines
    {
      ui.startQuick({ kind: 'race', trackId: 'docks', laps: 1, aiCount: 3, name: 'DOCKS' });
      for (let i = 0; i < 60 && !(ui.screen === 'hud' && g.mode && !g.mode.started && g.mode.startAt); i++) await wait(50);
      await press('Escape');
      const cd1 = g.mode?.countdown?.(); const ph1 = g.session.state?.phase;
      await wait(4500);
      const cd2 = g.mode?.countdown?.(); const ph2 = g.session.state?.phase;
      const ok = ui.screen === 'pause' && Math.abs((cd1 ?? 0) - (cd2 ?? 9)) < 0.4 && !g.mode?.started && ph2 !== 'running';
      if (!ok) fails++;
      console.log(`[uitest] ${ok ? 'ok  ' : 'FAIL'} pause freezes countdown: ${cd1?.toFixed?.(2)} -> ${cd2?.toFixed?.(2)} phase ${ph1} -> ${ph2} started=${g.mode?.started}`);
      await press('Escape'); await wait(4500);
      const go = !!g.mode?.started && g.session.state?.phase === 'running';
      if (!go) fails++;
      console.log(`[uitest] ${go ? 'ok  ' : 'FAIL'} countdown resumes -> GO (phase ${g.session.state?.phase})`);
      await press('Escape'); await goto('QUIT TO MENU'); await press('Enter'); await wait(700); expect('main', 'quit after pause test');
    }
    // pause / restart / quit in the other modes
    for (const q of [{ kind: 'stunt', stuntId: 'bowling', aiCount: 0, name: 'STRIKE KING' }, { kind: 'derby', trackId: 'scrapbowl', aiCount: 5, name: 'SCRAPBOWL' }]) {
      ui.startQuick(q); await wait(3500); expect('hud', q.kind + ' loaded');
      await wait(2500);
      await press('Escape'); expect('pause', q.kind + ' pause');
      await press('Escape'); expect('hud', q.kind + ' resume');
      await wait(500);
      await press('Escape'); await goto('RESTART'); await press('Enter'); await wait(3500); expect('hud', q.kind + ' restart');
      if (g.mode?.def?.kind !== q.kind) { fails++; console.log('[uitest] FAIL restart changed mode to ' + g.mode?.def?.kind); }
      await wait(1000);
      await press('Escape'); await goto('QUIT TO MENU'); await press('Enter'); await wait(700); expect('main', q.kind + ' quit to menu');
    }
    // cup: start from the menu, pause -> quit cup (asks twice) -> main menu
    await goto('WRECK CUP'); await press('Enter'); expect('cup', 'cup setup 2');
    await goto('START THE CUP!'); await press('Enter'); await wait(3000); expect('hud', 'cup event 1 loaded');
    console.log('[uitest] cup playlist=' + (g.session.state?.playlist || []).map((e) => e.kind + ':' + (e.trackId || e.stuntId)).join(','));
    await wait(1500);
    await press('Escape'); expect('pause', 'cup pause');
    {
      const pl = (g.session.state?.playlist || []).length, seed = g.session.state?.event?.def?.seed;
      await goto('RESTART EVENT'); await press('Enter'); await wait(3500); expect('hud', 'cup restart event');
      const st = g.session.state;
      const ok = st && st.playlist.length === pl && st.eventIndex === 0 && st.event?.def?.seed === seed && g.mode?.def?.seed === seed;
      if (!ok) fails++;
      console.log(`[uitest] ${ok ? 'ok  ' : 'FAIL'} cup restart keeps playlist/event: len ${pl}->${st?.playlist?.length} idx=${st?.eventIndex} seed ${seed}->${st?.event?.def?.seed}`);
      await wait(1000);
      await press('Escape'); expect('pause', 'cup pause 2');
    }
    await goto('QUIT CUP'); await press('Enter'); await wait(300); expect('pause', 'quit cup asks first');
    await press('Enter'); await wait(600); expect('main', 'quit cup -> menu');
    if (g.session.state) { fails++; console.log('[uitest] FAIL session state not cleared after quitting the cup'); }
    await goto('MULTIPLAYER'); await press('Enter'); await press('Enter'); await wait(600);
    console.log('[uitest] after host: screen=' + ui.screen);
    if (ui.screen === 'lobby') { await press('Escape'); await press('Escape'); await wait(400); expect('main', 'leave lobby'); }
  } catch (e) { fails++; console.error('[uitest] FAIL exception', e && e.stack || e); }
  console.log(`[uitest] DONE fails=${fails}`);
  setTimeout(() => quitApp(fails ? 1 : 0), 300);
}
