// Entry point (renderer process).
import { loadSettings } from './core/settings.js';
import { getEnv, IS_WEB } from './core/env.js';
import { Game } from './game/Game.js';
import { initWebPlatform, attachWebGame } from './platform/web.js';

function fatal(err) {
  const el = document.getElementById('fatal');
  const msg = (err && (err.stack || err.message)) || String(err);
  console.error('[fatal]', msg);
  if (el) { el.style.display = 'block'; el.textContent = 'Wreckopolis crashed :(\n\n' + msg + (IS_WEB ? '\n\nReload the page to restart.' : '\n\nPress F5 to restart. (Ctrl+Shift+I for devtools)'); }
}

/** The physics engine (Rapier) is WebAssembly. Some browsers switch it off entirely — on iPhone/iPad almost always
 *  Lockdown Mode ("Låst läge"), on Windows Edge's strict "enhanced security" — so explain instead of crashing. */
function noWebAssembly() {
  const el = document.getElementById('fatal');
  const txt = 'WRECKOPOLIS behöver WebAssembly, men det är avstängt i den här webbläsaren.\n\n'
    + 'iPhone / iPad: det beror nästan alltid på LÅST LÄGE (Lockdown Mode).\n'
    + '  • I Safari: tryck på aA i adressfältet → Webbplatsinställningar → stäng av Låst läge för den här sidan och ladda om.\n'
    + '  • Eller: Inställningar → Integritet och säkerhet → Låst läge → Konfigurera webbsurfning → lägg till sidan som undantag.\n'
    + '  • Startar du från hemskärmen: öppna sidan i Safari först, gör undantaget, och lägg sedan till den på hemskärmen igen.\n\n'
    + 'PC (Microsoft Edge): Inställningar → Sekretess → "Förbättra din säkerhet på webben" → lägg till sidan som undantag (eller välj Balanserad).\n\n'
    + 'This game needs WebAssembly, which is disabled in this browser (on iPhone usually Lockdown Mode). Exclude this site from Lockdown Mode / strict security and reload.';
  console.error('[fatal] WebAssembly is not available');
  if (el) { el.style.display = 'block'; el.style.whiteSpace = 'pre-wrap'; el.textContent = txt; }
  document.getElementById('boot')?.remove();
}

window.addEventListener('error', (e) => console.error('[uncaught]', e.error?.stack || e.message));
// WebRTC/trystero (internet matchmaking) rejects promises from deep inside the library when a relay socket or an ICE
// negotiation fails ("NetworkError", "OperationError"...). Those are expected on flaky networks and already handled by
// the mesh (timeouts, LAN/relay fallback) -> swallow them quietly instead of spamming "Uncaught (in promise)".
const BENIGN_NET = /NetworkError|OperationError|InvalidStateError|ICE|RTCError|RTCPeerConnection|DataChannel|WebSocket|relay|signal/i;
let benignCount = 0;
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  const txt = String((r && (r.name + ': ' + r.message)) || r);
  if (r && (r.name === 'NetworkError' || r.name === 'OperationError' || BENIGN_NET.test(txt))) {
    e.preventDefault();
    if (benignCount++ < 3) console.warn('[net] ignored background network error:', txt);
    return;
  }
  console.error('[unhandled rejection]', r?.stack || r);
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'F5') location.reload();
  if (e.code === 'KeyI' && e.ctrlKey && e.shiftKey) { try { window.require('electron').ipcRenderer.send('devtools'); } catch {} }
});

(async () => {
  try {
    if (typeof WebAssembly === 'undefined') { noWebAssembly(); return; }
    getEnv();
    if (IS_WEB) await initWebPlatform(); // browser/PWA build: service worker, soundtrack playlist, iOS glue (FIX-WEB)
    loadSettings();
    const game = new Game(document.getElementById('game-canvas'));
    window.__game = game; // debugging handle
    await game.init();
    if (IS_WEB) attachWebGame(game);
    document.getElementById('boot')?.remove();
  } catch (e) { fatal(e); }
})();
