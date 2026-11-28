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
window.addEventListener('unhandledrejection', (e) => console.error('[unhandled rejection]', e.reason?.stack || e.reason));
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
