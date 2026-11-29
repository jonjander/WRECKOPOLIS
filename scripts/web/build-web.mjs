// Browser / PWA build (FIX-WEB, docs/handoff/FIX-WEB.md). Called by `node build.mjs --web [options]`.
//
//   node build.mjs --web [--prod] [--out=dist-web] [--build=N] [--musicDir=music] [--noMusic]
//
// Output = a static site (host it over HTTPS; every path is relative, so a sub-folder like GitHub Pages works):
//   index.html               web/index.html template (iOS meta tags, viewport-fit=cover, safe-area CSS vars)
//   game.js                  the same sources as the exe bundle, with __WEB__=true and Node/Electron builtins aliased
//                            to an empty shim (src/platform/node-shim.js)
//   sw.js                    service worker (web/sw.js): versioned app-shell cache
//   manifest.webmanifest     name WRECKOPOLIS, display fullscreen/standalone, landscape, colours, icons
//   icons/                   generated from assets/icon.png (apple-touch-icon 180, 192, 512, maskable 512, favicon,
//                            iPhone Pro Max launch images)
//   assets/fonts/            the UI fonts (precached)
//   music/                   the release's soundtrack + playlist.json (streamed, NOT precached)
//   _headers, .nojekyll      cache headers for Netlify / Cloudflare Pages, GitHub Pages marker
//   LAS_MIG_WEBB.txt         deploy + "Lägg till på hemskärmen" guide (Swedish)
// Build number: --build=N, else electron/build-info.json (stamped by scripts/release.ps1), else 0 (dev build).
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { decodePng, encodePng, resize, canvas, drawOver } from '../lib/png.mjs';

const MUSIC_EXT = /\.(mp3|m4a|aac|ogg|opus|wav|flac|webm)$/i;
const BUILTINS = /^(node:)?(fs|path|os|dgram|net|crypto|child_process|url|util|events|stream|electron|zlib|http|https|worker_threads)$/;

function opt(argv, name, def) {
  const a = argv.find((x) => x === '--' + name || x.startsWith('--' + name + '='));
  if (!a) return def;
  const i = a.indexOf('=');
  return i < 0 ? true : a.slice(i + 1);
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
const mix = (a, b, t) => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));

/** Icon art: the game's badge (assets/icon.png) on an opaque sunny-sky gradient (iOS fills transparency with black). */
function makeIcons(root, outDir) {
  const src = decodePng(fs.readFileSync(path.join(root, 'assets', 'icon.png')));
  const dir = path.join(outDir, 'icons');
  fs.mkdirSync(dir, { recursive: true });
  const sky = (W, H) => { const top = hex('#4fd0ff'), bot = hex('#1b6fd6'); return canvas(W, H, (x, y) => [...mix(top, bot, y / Math.max(1, H - 1)), 255]); };
  const badgeOn = (bg, scale) => { const s = Math.round(Math.min(bg.width, bg.height) * scale); const b = resize(src, s, s); return drawOver(bg, b, Math.round((bg.width - s) / 2), Math.round((bg.height - s) / 2)); };
  const files = {};
  const put = (name, img) => { const buf = encodePng(img); fs.writeFileSync(path.join(dir, name), buf); files['icons/' + name] = buf; };
  put('apple-touch-icon.png', badgeOn(sky(180, 180), 0.9));
  put('icon-192.png', badgeOn(sky(192, 192), 0.9));
  put('icon-512.png', badgeOn(sky(512, 512), 0.9));
  put('maskable-512.png', badgeOn(sky(512, 512), 0.66)); // maskable safe zone = centre 80 % circle
  put('favicon-32.png', resize(src, 32, 32));
  // iOS launch images (home-screen start): iPhone 14/15 Pro Max (430x932 @3x) and 16 Pro Max (440x956 @3x)
  const launch = [];
  for (const [w, h] of [[430, 932], [440, 956]]) {
    for (const land of [true, false]) {
      const W = (land ? h : w) * 3, H = (land ? w : h) * 3;
      const bg = sky(W, H); // bright like the game (owner requirement); vertical gradient compresses to almost nothing
      const name = `launch-${land ? h : w}x${land ? w : h}.png`;
      const buf = encodePng(badgeOn(bg, 0.34));
      fs.writeFileSync(path.join(dir, name), buf);
      launch.push(`<link rel="apple-touch-startup-image" media="screen and (device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: 3) and (orientation: ${land ? 'landscape' : 'portrait'})" href="icons/${name}">`);
    }
  }
  return { files, launch };
}

function copyMusic(musicDir, outDir) {
  const out = path.join(outDir, 'music');
  fs.mkdirSync(out, { recursive: true });
  let tracks = [];
  try { tracks = fs.readdirSync(musicDir).filter((f) => MUSIC_EXT.test(f) && fs.statSync(path.join(musicDir, f)).isFile()).sort(); } catch {}
  let bytes = 0;
  for (const f of tracks) { fs.copyFileSync(path.join(musicDir, f), path.join(out, f)); bytes += fs.statSync(path.join(out, f)).size; }
  fs.writeFileSync(path.join(out, 'playlist.json'), JSON.stringify({ tracks }, null, 1));
  return { count: tracks.length, bytes };
}

function safeOutDir(root, out) {
  const abs = path.resolve(root, out);
  const rel = path.relative(root, abs);
  const bad = !rel || rel.startsWith('..') || path.isAbsolute(rel) || /^(src|scripts|electron|assets|web|docs|build|node_modules|music|dist)([\\/]|$)/i.test(rel);
  if (bad) throw new Error(`refusing to build the web version into ${abs} (use a fresh folder inside the repo, e.g. dist-web or release/web)`);
  return abs;
}

export async function buildWeb({ argv = process.argv, root = process.cwd() } = {}) {
  const t0 = Date.now();
  const prod = argv.includes('--prod');
  const outDir = safeOutDir(root, String(opt(argv, 'out', 'dist-web')));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  let build = parseInt(opt(argv, 'build', '0'), 10) || 0;
  if (!build) { try { build = Number(JSON.parse(fs.readFileSync(path.join(root, 'electron', 'build-info.json'), 'utf8')).build) || 0; } catch {} }
  const musicDir = path.resolve(root, String(opt(argv, 'musicDir', 'music')));

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // ---- bundle
  const shim = path.join(root, 'src', 'platform', 'node-shim.js');
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'main.js')],
    bundle: true,
    outfile: path.join(outDir, 'game.js'),
    format: 'iife',
    platform: 'browser',
    // iOS 15+ Safari (WebGL2, BigInt64, class fields) and current Chrome/Edge/Firefox
    target: ['safari15', 'chrome110', 'edge110', 'firefox110'],
    sourcemap: prod ? false : 'linked',
    minify: prod,
    legalComments: 'none',
    define: {
      __GAME_VERSION__: JSON.stringify(pkg.version),
      __PROD__: JSON.stringify(prod),
      __WEB__: 'true',
      __WEB_BUILD__: JSON.stringify(build),
    },
    plugins: [{ name: 'node-builtins-shim', setup(b) { b.onResolve({ filter: BUILTINS }, () => ({ path: shim })); } }],
    logLevel: 'warning',
    loader: { '.wasm': 'binary', '.glsl': 'text', '.ttf': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl' },
  });
  const gameJs = fs.readFileSync(path.join(outDir, 'game.js'));
  const gameHash = sha(gameJs).slice(0, 10);

  // ---- static assets
  const shellFiles = { ['game.js?v=' + gameHash]: gameJs };
  const fontDir = path.join(root, 'assets', 'fonts');
  fs.mkdirSync(path.join(outDir, 'assets', 'fonts'), { recursive: true });
  for (const f of fs.readdirSync(fontDir)) {
    fs.copyFileSync(path.join(fontDir, f), path.join(outDir, 'assets', 'fonts', f));
    if (/\.(ttf|woff2?)$/i.test(f)) shellFiles['assets/fonts/' + f] = fs.readFileSync(path.join(fontDir, f));
  }
  const icons = makeIcons(root, outDir);
  Object.assign(shellFiles, icons.files);
  const music = opt(argv, 'noMusic', false) ? (fs.mkdirSync(path.join(outDir, 'music'), { recursive: true }), fs.writeFileSync(path.join(outDir, 'music', 'playlist.json'), '{"tracks":[]}'), { count: 0, bytes: 0 }) : copyMusic(musicDir, outDir);

  const manifest = {
    id: './',
    name: 'WRECKOPOLIS',
    short_name: 'WRECKOPOLIS',
    description: 'Low-poly 90s demolition racing: nitro, ragdolls, up to 20-player multiplayer.',
    start_url: './',
    scope: './',
    display: 'fullscreen',
    display_override: ['fullscreen', 'standalone'],
    orientation: 'landscape',
    background_color: '#000000',
    theme_color: '#c0102a',
    categories: ['games'],
    icons: [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: 'icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(outDir, 'manifest.webmanifest'), manifestBuf);
  shellFiles['manifest.webmanifest'] = manifestBuf;

  const label = build ? `BUILD ${build}` : 'DEV BUILD';
  let html = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8')
    .replace('%GAME_JS%', 'game.js?v=' + gameHash)
    .replace('%BUILD_LABEL%', label)
    .replace('<!--STARTUP_IMAGES-->', icons.launch.join('\n  '));
  const htmlBuf = Buffer.from(html);
  fs.writeFileSync(path.join(outDir, 'index.html'), htmlBuf);
  shellFiles['index.html'] = htmlBuf;

  // ---- service worker: version = build + hash of everything it precaches
  const h = crypto.createHash('sha256');
  for (const k of Object.keys(shellFiles).sort()) { h.update(k); h.update(shellFiles[k]); }
  const version = `${build || 'dev'}-${h.digest('hex').slice(0, 12)}`;
  const shell = ['./', ...Object.keys(shellFiles).sort()];
  const swSrc = fs.readFileSync(path.join(root, 'web', 'sw.js'), 'utf8')
    .replace('%VERSION%', version)
    .replace('%SHELL%', JSON.stringify(shell, null, 1).replace(/\n/g, '\n  '));
  fs.writeFileSync(path.join(outDir, 'sw.js'), swSrc);

  // ---- host config + docs
  fs.writeFileSync(path.join(outDir, '_headers'), [
    '# Netlify / Cloudflare Pages: always revalidate the entry points (the service worker caches the rest per release)',
    '/*', '  X-Content-Type-Options: nosniff',
    '/', '  Cache-Control: no-cache',
    '/index.html', '  Cache-Control: no-cache',
    '/sw.js', '  Cache-Control: no-cache',
    '/manifest.webmanifest', '  Content-Type: application/manifest+json', '  Cache-Control: no-cache',
    '/music/playlist.json', '  Cache-Control: no-cache',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  const shellBytes = Object.values(shellFiles).reduce((s, b) => s + b.length, 0);
  const guide = fs.readFileSync(path.join(root, 'web', 'LAS_MIG_WEBB.txt'), 'utf8')
    .replace('%BUILD%', build ? String(build) : 'dev')
    .replace('%SIZE_MB%', (shellBytes / 1048576).toFixed(0));
  fs.writeFileSync(path.join(outDir, 'LAS_MIG_WEBB.txt'), guide.replace(/\r?\n/g, '\r\n'));

  const mb = (b) => (b / 1048576).toFixed(2) + ' MB';
  console.log(`[web] ${path.relative(root, outDir) || '.'}: build ${build || 'dev'} (${prod ? 'prod' : 'dev'}), sw ${version}`);
  console.log(`[web]   app shell ${shell.length} files ${mb(shellBytes)} (game.js ${mb(gameJs.length)}), music ${music.count} tracks ${mb(music.bytes)} (streamed), ${Date.now() - t0} ms`);
  return { outDir, build, version, shell, shellBytes, music };
}
