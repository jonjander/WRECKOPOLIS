// Pure-browser test launcher for the web build (FIX-WEB). An Electron BrowserWindow WITHOUT any Node/Electron access
// (nodeIntegration off, contextIsolation on, sandbox on, no preload) = a plain Chromium tab; off-screen, unfocusable,
// muted, own storage per --instance (service worker + localStorage persist between runs of the same instance).
//
//   npx electron scripts/web-test/browser.cjs --url=http://localhost:8080/?quick=race --timeout=60
//     [--emulate=iphone]          932x430 CSS px landscape, DPR 3, touch, iPhone Safari UA (+ --standalone: navigator.standalone)
//     [--width=W --height=H --dpr=N]
//     [--instance=name]           storage slot (scratch/webtest/<name>); --fresh wipes it first (first-visit test)
//     [--shots=3,8 --shotPrefix=scratch/w]   screenshots N s after the page loaded (CSS-pixel size PNGs)
//                                 + every "[debug] screenshot due: <path>" the game logs (its ?shot=&shotAt= flags)
//     [--exitOn=<regex>]          quit (code 0) when a console line matches, e.g. "exitAfter reached"
//     [--script=steps.json]       [{"at":s,"eval":"js"}|{"at":s,"shot":"p.png"}|{"at":s,"tap":[x,y]}|{"at":s,"key":"Enter"}]
//     [--audible]                 don't mute (default: muted)
// Console lines are forwarded to stdout as "[w<instance>] ...". Exit codes: 0 ok/exitOn, 2 renderer crashed, 3 timeout.
const { app, BrowserWindow, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const args = {};
for (const a of process.argv.slice(1)) { if (!a.startsWith('--')) continue; const i = a.indexOf('='); if (i < 0) args[a.slice(2)] = true; else args[a.slice(2, i)] = a.slice(i + 1); }
const ROOT = path.resolve(__dirname, '..', '..');
const inst = String(args.instance || 'w1').replace(/[^\w-]/g, '');
const tag = `[w${inst}]`;
const ud = path.join(ROOT, 'scratch', 'webtest', inst);
if (args.fresh) { try { fs.rmSync(ud, { recursive: true, force: true }); } catch {} }
fs.mkdirSync(ud, { recursive: true });
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
if (!args.audible) app.commandLine.appendSwitch('mute-audio');
// behave like a real browser tab: audio/media need a user gesture (the game must unlock audio on the first tap)
app.commandLine.appendSwitch('autoplay-policy', args.autoplay ? 'no-user-gesture-required' : 'user-gesture-required');

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const iphone = args.emulate === 'iphone';
const W = parseInt(args.width || (iphone ? 932 : 1280), 10), H = parseInt(args.height || (iphone ? 430 : 720), 10);
const DPR = parseFloat(args.dpr || (iphone ? 3 : 1));
const t0 = Date.now();
const since = () => ((Date.now() - t0) / 1000).toFixed(1);
const out = (s) => process.stdout.write(`${tag} ${s}\n`);

if (args.timeout) setTimeout(() => { out('timeout reached, exiting'); app.exit(3); }, parseFloat(args.timeout) * 1000);

app.whenReady().then(async () => {
  const offX = -(W + 400) - (parseInt(args.x || 0, 10) % 2000);
  const win = new BrowserWindow({
    width: W, height: H, x: offX, y: 0, show: false, focusable: false, skipTaskbar: true, useContentSize: true,
    backgroundColor: '#000000', title: 'Wreckopolis web test',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, partition: 'persist:web' },
  });
  win.once('ready-to-show', () => { try { win.showInactive(); win.setPosition(offX, 0); } catch {} });
  const wc = win.webContents;
  if (!args.audible) wc.setAudioMuted(true);
  await wc.loadURL('about:blank'); // a live renderer first: CDP emulation commands sent before that never return
  const dbg = wc.debugger;
  dbg.attach('1.3');
  const cdp = (m, p = {}) => dbg.sendCommand(m, p);
  if (iphone || args.dpr || args.touch) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: !!iphone, screenWidth: W, screenHeight: H, screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  }
  if (iphone || args.touch) {
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
  }
  if (iphone) await cdp('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
  if (args.standalone) await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator, 'standalone', { get: () => true });" });
  await cdp('Page.enable');

  const shoot = async (file) => {
    try {
      const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      let img = nativeImage.createFromBuffer(Buffer.from(r.data, 'base64'));
      const sz = img.getSize();
      if (sz.width > W * 1.5) img = img.resize({ width: Math.round(W * 1.5), quality: 'best' }); // keep PNGs readable/small
      const abs = path.resolve(ROOT, file);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, img.toPNG());
      out(`screenshot ${abs} (${sz.width}x${sz.height} -> ${img.getSize().width}x${img.getSize().height}) at ${since()} s`);
    } catch (e) { out('screenshot failed ' + e); }
  };
  const tap = async (x, y) => {
    await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await new Promise((r) => setTimeout(r, 60));
    await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const exitRe = args.exitOn ? new RegExp(args.exitOn) : null;
  wc.on('console-message', (e, ...rest) => {
    let level, message;
    if (rest.length === 0 && e && typeof e === 'object' && 'message' in e) ({ level, message } = e); else [level, message] = rest;
    const lv = typeof level === 'string' ? level : ['log', 'log', 'warn', 'error'][level] || 'log';
    const text = `[${lv}] ${message}`;
    if (lv === 'error') process.stderr.write(`${tag} ${text}\n`); else out(text);
    const m = /\[debug\] screenshot due: (.+)$/.exec(String(message));
    if (m) shoot(m[1].trim());
    if (exitRe && exitRe.test(String(message))) { out('exitOn matched, quitting'); setTimeout(() => app.exit(0), 300); }
  });
  wc.on('render-process-gone', (_e, d) => { process.stderr.write(`${tag} renderer gone: ${JSON.stringify(d)}\n`); app.exit(2); });
  wc.on('did-fail-load', (_e, code, desc, url) => out(`load failed ${code} ${desc} ${url}`));
  wc.on('did-finish-load', () => {
    out(`loaded ${wc.getURL()} at ${since()} s`);
    for (const s of String(args.shots || '').split(',').filter(Boolean)) setTimeout(() => shoot(`${args.shotPrefix || 'scratch/web'}_${s}.png`), parseFloat(s) * 1000);
    if (args.script) {
      let steps = [];
      try { steps = JSON.parse(fs.readFileSync(path.resolve(ROOT, args.script), 'utf8')); } catch (e) { out('bad --script ' + e); }
      for (const st of steps) setTimeout(async () => {
        try {
          if (st.eval) { const r = await wc.executeJavaScript(st.eval, true); out(`eval -> ${typeof r === 'string' ? r : JSON.stringify(r)}`); }
          if (st.shot) await shoot(st.shot);
          if (st.tap) await tap(st.tap[0], st.tap[1]);
          if (st.key) { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: st.key, code: st.key }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: st.key, code: st.key }); }
        } catch (e) { out('step failed ' + e); }
      }, (st.at || 0) * 1000);
    }
  });
  out(`opening ${args.url} (${W}x${H} @${DPR}${iphone ? ' iPhone' : ''}, storage ${ud})`);
  wc.loadURL(String(args.url || 'http://localhost:8080/'));
});
app.on('window-all-closed', () => app.quit());
