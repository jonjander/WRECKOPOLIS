// Entry point (renderer process).
import { loadSettings } from './core/settings.js';
import { getEnv } from './core/env.js';
import { Game } from './game/Game.js';

function fatal(err) {
  const el = document.getElementById('fatal');
  const msg = (err && (err.stack || err.message)) || String(err);
  console.error('[fatal]', msg);
  if (el) { el.style.display = 'block'; el.textContent = 'Wreckopolis crashed :(\n\n' + msg + '\n\nPress F5 to restart. (Ctrl+Shift+I for devtools)'; }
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
    getEnv();
    loadSettings();
    const game = new Game(document.getElementById('game-canvas'));
    window.__game = game; // debugging handle
    await game.init();
    document.getElementById('boot')?.remove();
  } catch (e) { fatal(e); }
})();
