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
    await press('ArrowDown'); await press('ArrowUp'); await press('Enter');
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
    await goto('QUICK RACE'); await press('Enter'); expect('quickrace', 'quick race again');
    await press('Enter');
    await wait(2500); expect('hud', 'race loaded');
    await wait(5000);
    await press('Escape'); expect('pause', 'pause');
    await press('ArrowDown'); await press('Enter'); expect('options', 'options from pause');
    await press('Escape'); expect('pause', 'back to pause');
    await press('Escape'); expect('hud', 'resume');
    await wait(800);
    await press('Escape'); expect('pause', 'pause again');
    await goto('RESTART'); await press('Enter'); await wait(2500); expect('hud', 'restart');
    await wait(1500);
    await press('Escape'); await goto('QUIT TO MENU'); await press('Enter'); await wait(600); expect('main', 'quit to menu');
    ui.show('results'); await wait(900); await press('Enter'); await wait(400); expect('main', 'results -> menu (offline)');
    ui.show('podium'); await wait(1300); await press('Enter'); await wait(400); expect('main', 'podium -> menu (offline)');
    await goto('MULTIPLAYER'); await press('Enter'); await press('Enter'); await wait(600);
    console.log('[uitest] after host: screen=' + ui.screen);
    if (ui.screen === 'lobby') { await press('Escape'); await press('Escape'); await wait(400); expect('main', 'leave lobby'); }
  } catch (e) { fails++; console.error('[uitest] FAIL exception', e && e.stack || e); }
  console.log(`[uitest] DONE fails=${fails}`);
  setTimeout(() => quitApp(fails ? 1 : 0), 300);
}
