// Electron main process for Wreckopolis.
// - Creates the game window (renderer has nodeIntegration so game code can use fs/dgram directly).
// - Resolves the user-facing music folder next to the exe (or project root in dev).
// - Forwards renderer console output to stdout (so automated test runs can read logs).
// - CLI flags are passed through to the renderer via the 'env' IPC call (see src/core/env.js).
// - Peer-to-peer auto-update: electron/updater.cjs (bootstrap below MUST stay the very first thing that runs).

// Auto-update bootstrap: if a verified newer build was downloaded from a peer, hand over to its main.cjs and stop here.
if (require('./updater.cjs').bootstrap()) return;

const { app, BrowserWindow, ipcMain, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
// keep simulating/networking when the window is minimized or covered (multiplayer leader must never freeze)
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
if (process.argv.includes('--no-vsync')) {
  app.commandLine.appendSwitch('disable-frame-rate-limit');
  app.commandLine.appendSwitch('disable-gpu-vsync');
}

// Parse --key=value / --flag style args into an object.
function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq === -1) out[a.slice(2)] = true;
    else out[a.slice(2, eq)] = a.slice(eq + 1);
  }
  return out;
}
const args = parseArgs(process.argv.slice(1));

// Automated test/debug runs (any test flag) are MUTED, OFF-SCREEN, never steal focus and never take the player's own
// settings slot — the owner plays other things (or the game itself) while agents test. --visible opts out.
const TEST_FLAGS = ['timeout', 'exitAfter', 'quick', 'dev', 'menuShot', 'uiTest', 'shot', 'shots', 'autodrive', 'host', 'join', 'autostart', 'audioTest', 'updTest', 'fakeBuild', 'touchSim', 'touchTest'];
const testMode = !args.visible && TEST_FLAGS.some((k) => args[k] !== undefined);
if (testMode) {
  app.commandLine.appendSwitch('mute-audio');
  if (!args.instance) {
    // own userData slot per concurrent test process (pid file of a dead process = free slot, so dirs get reused)
    try {
      for (let n = 1; n <= 24; n++) {
        const dir = path.join(app.getPath('appData'), 'Wreckopolis', 'instance-test' + n), pidFile = path.join(dir, 'running.pid');
        let alive = false;
        try { const pid = parseInt(fs.readFileSync(pidFile, 'utf8'), 10); if (pid && pid !== process.pid) { process.kill(pid, 0); alive = true; } } catch {}
        if (alive) continue;
        fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(pidFile, String(process.pid));
        args.instance = 'test' + n; break;
      }
      if (!args.instance) args.instance = 'test' + (process.pid % 10000);
    } catch { args.instance = 'test' + (process.pid % 10000); }
  }
}

// A second copy of the game started without --instance (double-click twice, LAN party on one PC) must not share the
// first copy's userData: same playerId = same network identity (they'd fight over one slot) + locked caches.
// -> it silently becomes its own instance with its own settings/identity.
if (!args.instance && !args.noAutoInstance) {
  try {
    let locked = app.requestSingleInstanceLock();
    // just restarted by the auto-updater: the previous process may still be exiting -> wait for its lock instead of
    // becoming a "copyN" (a different identity would lose the player's slot when rejoining the room)
    for (let i = 0; !locked && args.updRelaunched && i < 30; i++) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); locked = app.requestSingleInstanceLock(); }
    if (!locked) {
      // claim the first free "copyN" slot (pid file of a dead process = free) so identities/settings are reused
      args.instance = 'auto' + (process.pid % 10000);
      for (let n = 2; n <= 9; n++) {
        const dir = path.join(app.getPath('appData'), 'Wreckopolis', 'instance-copy' + n), pidFile = path.join(dir, 'running.pid');
        let alive = false;
        try { const pid = parseInt(fs.readFileSync(pidFile, 'utf8'), 10); if (pid && pid !== process.pid) { process.kill(pid, 0); alive = true; } } catch {}
        if (alive) continue;
        fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(pidFile, String(process.pid));
        args.instance = 'copy' + n; break;
      }
    }
  } catch {}
}
// Separate userData + Chromium caches per local instance (multi-instance tests on one PC). Must happen before
// 'ready', otherwise Chromium has already locked the shared GPU/disk cache ("Unable to move the cache: Access is denied").
if (args.instance) {
  try {
    const inst = String(args.instance).replace(/[^\w-]/g, '').slice(0, 16) || '1';
    const ud = path.join(app.getPath('appData'), 'Wreckopolis', 'instance-' + inst);
    fs.mkdirSync(ud, { recursive: true });
    app.setPath('userData', ud);
    try { app.setPath('sessionData', path.join(ud, 'session')); } catch {}
    app.commandLine.appendSwitch('disk-cache-dir', path.join(ud, 'cache'));
  } catch (e) { console.error('instance dir error', e); }
}
// Second copies / test instances skip Chromium's shader disk cache (no sharing/locking fights with the main copy).
// The main copy keeps it: compiled shaders are reused across launches (~0.7 s faster event loads, FIX-HITCH).
if (args.instance) app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

function baseDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (app.isPackaged) return path.dirname(process.execPath);
  return path.resolve(__dirname, '..');
}

function ensureMusicDir() {
  const dir = args.musicDir ? path.resolve(args.musicDir) : path.join(baseDir(), 'music');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const readme = path.join(dir, 'LAGG_MP3_HAR.txt');
    if (!fs.existsSync(readme)) {
      fs.writeFileSync(readme,
        'Dump your .mp3 / .ogg / .wav / .m4a / .flac files in this folder.\r\n' +
        'Wreckopolis shuffles them as the soundtrack (menus + in game).\r\n' +
        'Lagg dina mp3-filer i den har mappen sa spelas de slumpvis i spelet.\r\n');
    }
  } catch (e) { console.error('music dir error', e); }
  // The official soundtrack is bundled inside the app (resources/music). If the user's music folder next to the exe
  // has no tracks (e.g. the exe was copied on its own), play the bundled soundtrack instead.
  if (!args.musicDir && !hasAudio(dir)) {
    const bundled = path.join(process.resourcesPath || '', 'music');
    if (app.isPackaged && hasAudio(bundled)) return bundled;
  }
  return dir;
}

function hasAudio(dir) {
  try { return fs.readdirSync(dir).some((f) => /\.(mp3|ogg|wav|m4a|flac|aac)$/i.test(f)); } catch { return false; }
}

let win = null;
const env = {
  version: app.getVersion(),
  isPackaged: app.isPackaged,
  args,
  musicDir: null,
  userDataDir: null,
  baseDir: null,
  pid: process.pid,
};

function createWindow() {
  env.userDataDir = app.getPath('userData');
  env.musicDir = ensureMusicDir();
  env.baseDir = baseDir();

  const display = screen.getPrimaryDisplay();
  const w = args.width ? parseInt(args.width, 10) : Math.min(1600, display.workAreaSize.width);
  const h = args.height ? parseInt(args.height, 10) : Math.min(900, display.workAreaSize.height);

  // test runs: park the window off-screen (left of all monitors), shown without activation, no taskbar entry
  const offX = -(w + 400) - (args.x !== undefined ? Math.abs(parseInt(args.x, 10)) % 2000 : 0);
  win = new BrowserWindow({
    width: w,
    height: h,
    x: testMode ? offX : (args.x !== undefined ? parseInt(args.x, 10) : undefined),
    y: testMode ? 0 : (args.y !== undefined ? parseInt(args.y, 10) : undefined),
    backgroundColor: '#000000',
    title: testMode ? 'Wreckopolis (test)' : 'Wreckopolis',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    show: testMode ? false : !args.hidden,
    focusable: !testMode,
    skipTaskbar: testMode,
    fullscreen: testMode ? false : !!args.fullscreen,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
      webSecurity: false,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);
  if (testMode && !args.hidden) win.once('ready-to-show', () => { try { win.showInactive(); win.setPosition(offX, 0); } catch {} });
  const load = () => win.loadFile(path.join(__dirname, '..', 'index.html'));
  if (args.touchSim) setupTouchSim(win).then(load, load); else load();

  win.webContents.on('console-message', (event, ...rest) => {
    // Electron >= 35 passes a details object; older passes (level, message, line, sourceId)
    let level, message, line, sourceId;
    if (rest.length === 0 && event && typeof event === 'object' && 'message' in event) {
      ({ level, message, lineNumber: line, sourceId } = event);
    } else {
      [level, message, line, sourceId] = rest;
    }
    // numeric levels: 0 verbose, 1 info, 2 warning, 3 error ; newer Electron passes strings
    const lv = typeof level === 'string' ? (level === 'warning' ? 'warn' : level === 'info' ? 'log' : level) : (['log', 'log', 'warn', 'error'][level] || 'log');
    const tag = args.instance ? `[r${args.instance}]` : '[r]';
    const src = sourceId ? ` (${path.basename(String(sourceId))}:${line})` : '';
    const text = `${tag}[${lv}] ${message}${lv === 'error' ? src : ''}`;
    if (lv === 'error') process.stderr.write(text + '\n'); else process.stdout.write(text + '\n');
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    process.stderr.write(`[main] renderer gone: ${JSON.stringify(details)}\n`);
    if (args.autotest || args.quitOnCrash) app.exit(2);
  });
  win.on('closed', () => { win = null; });

  if (args.devtools) win.webContents.openDevTools({ mode: 'detach' });
}

ipcMain.on('env', (e) => { e.returnValue = env; });
ipcMain.on('quit', (_e, code) => { app.exit(typeof code === 'number' ? code : 0); });
ipcMain.on('set-fullscreen', (_e, on) => { if (win) win.setFullScreen(!!on); });
ipcMain.on('toggle-fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); });
ipcMain.on('set-title', (_e, t) => { if (win) win.setTitle(String(t)); });
ipcMain.on('focus', () => { if (win) win.focus(); });
ipcMain.on('devtools', () => { if (win) win.webContents.openDevTools({ mode: 'detach' }); });
ipcMain.on('capture', async (e, outPath) => {
  try {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(outPath, img.toPNG());
    e.returnValue = true;
  } catch (err) { e.returnValue = String(err); }
});

// FIX-TOUCH test hook (test runs only): --touchSim[=932x430@3] emulates a phone through the DevTools protocol (mobile
// viewport, DPR, touch screen, optional --safeArea=top,right,bottom,left insets) and lets the renderer dispatch real
// multi-touch input + take emulated-viewport screenshots (src/ui/touchtest.js, docs/handoff/FIX-TOUCH.md).
let touchDbg = null, touchVp = { width: 932, height: 430 };
async function setupTouchSim(w) {
  const m = /^(\d+)x(\d+)(?:@([\d.]+))?$/.exec(typeof args.touchSim === 'string' ? args.touchSim : '') || [];
  const width = parseInt(m[1] || 932, 10), height = parseInt(m[2] || 430, 10), dpr = parseFloat(m[3] || 3);
  touchVp = { width, height };
  const dbg = w.webContents.debugger;
  try { await w.loadURL('about:blank'); } catch {} // the protocol needs a live page target before the overrides apply
  try { dbg.attach('1.3'); } catch (err) { process.stderr.write('[touchsim] attach failed ' + err + '\n'); return; }
  touchDbg = dbg;
  const send = (cmd, p) => dbg.sendCommand(cmd, p).catch((err) => process.stdout.write(`[touchsim] ${cmd} failed: ${err.message || err}\n`));
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: true, screenWidth: width, screenHeight: height, screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
  if (args.safeArea) {
    const [top, right, bottom, left] = String(args.safeArea).split(',').map((v) => parseInt(v, 10) || 0);
    await send('Emulation.setSafeAreaInsetsOverride', { insets: { top, right, bottom, left } });
  }
  process.stdout.write(`[touchsim] phone emulation ${width}x${height} @${dpr}x\n`);
}
ipcMain.handle('touch-sim', async (_e, type, points) => {
  if (!touchDbg) return 'no touchSim';
  try { await touchDbg.sendCommand('Input.dispatchTouchEvent', { type, touchPoints: points || [] }); return true; } catch (err) { return String(err.message || err); }
});
ipcMain.handle('touch-cdp', async (_e, cmd, params) => { // tilt tests: DeviceOrientation.setDeviceOrientationOverride
  if (!touchDbg || !/^(DeviceOrientation|Emulation)\./.test(String(cmd))) return 'no touchSim';
  try { await touchDbg.sendCommand(cmd, params || {}); return true; } catch (err) { return String(err.message || err); }
});
ipcMain.handle('touch-shot', async (_e, outPath, scale = 0.5) => {
  if (!touchDbg) return 'no touchSim';
  try {
    const clip = { x: 0, y: 0, width: touchVp.width, height: touchVp.height, scale };
    const r = await touchDbg.sendCommand('Page.captureScreenshot', { format: 'png', clip });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, Buffer.from(r.data, 'base64'));
    return true;
  } catch (err) { return String(err.message || err); }
});

// peer-to-peer auto-update: IPC for serving/installing builds, crash counter, relaunch (electron/updater.cjs)
try { require('./updater.cjs').init({ app, ipcMain }); } catch (e) { console.error('[upd] init failed', e); }

// never let a stray main-process exception show a crash dialog / kill the game window
process.on('uncaughtException', (e) => { try { process.stderr.write('[main] uncaught: ' + (e && e.stack || e) + '\n'); } catch {} });
process.on('unhandledRejection', (e) => { try { process.stderr.write('[main] unhandled rejection: ' + (e && e.stack || e) + '\n'); } catch {} });

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());

// Safety net for automated runs: hard timeout.
if (args.timeout) {
  setTimeout(() => { process.stderr.write('[main] timeout reached, exiting\n'); app.exit(3); }, parseInt(args.timeout, 10) * 1000);
}
