// Tiny static server for the browser/PWA build (FIX-WEB). Pure Node, no dependencies.
//
//   node scripts/serve-web.mjs [--dir=dist-web] [--port=8080] [--lan] [--log]
//       http://localhost:8080 (localhost is a secure context: service worker + WebCrypto/WebRTC work)
//   node scripts/serve-web.mjs --https [--port=8443] [--dir=release/web]
//       https on every interface with a self-signed certificate (scratch/web-cert/, regenerated when the PC's IPs
//       change) for testing from other devices on the LAN. Browsers warn until the cert is trusted; iOS will not install
//       a service worker / home-screen app from an untrusted cert -> test the iPhone on a real HTTPS host (LAS_MIG_WEBB.txt).
//
// Serves Range requests (Safari needs 206 responses for audio), ETag/304, correct MIME types, no-cache headers
// (the service worker does the caching), and never anything outside --dir.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { makeSelfSigned } from './lib/selfsigned.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x === '--' + k || x.startsWith('--' + k + '=')); if (!a) return d; const i = a.indexOf('='); return i < 0 ? true : a.slice(i + 1); };
const useHttps = !!opt('https', false);
const dir = path.resolve(ROOT, String(opt('dir', 'dist-web')));
const port = parseInt(opt('port', useHttps ? '8443' : '8080'), 10);
const host = useHttps || opt('lan', false) ? '0.0.0.0' : '127.0.0.1';
const log = !!opt('log', false);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.map': 'application/json', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.webm': 'audio/webm',
};

if (!fs.existsSync(path.join(dir, 'index.html'))) {
  console.error(`[serve] ${dir} has no index.html - build it first: node build.mjs --web`);
  process.exit(1);
}

function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

function handler(req, res) {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(dir, '.' + rel);
  if (file !== dir && !file.startsWith(dir + path.sep)) { res.writeHead(403).end(); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { if (log) console.log(`[serve] 404 ${req.method} ${req.url}`); res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found'); return; }
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache', ETag: etag, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers).end(); if (log) console.log(`[serve] 304 ${req.url}`); return; }
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      let start = m[1] ? parseInt(m[1], 10) : Math.max(0, st.size - parseInt(m[2], 10));
      let end = m[1] && m[2] ? Math.min(parseInt(m[2], 10), st.size - 1) : st.size - 1;
      if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file, { start, end }).pipe(res);
      if (log) console.log(`[serve] 206 ${req.url} ${start}-${end}`);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
    if (log) console.log(`[serve] 200 ${req.url} (${st.size} B)`);
  });
}

let server;
if (useHttps) {
  const certDir = path.join(ROOT, 'scratch', 'web-cert');
  const ips = ['127.0.0.1', ...lanIps()];
  const meta = path.join(certDir, 'ips.json');
  let pair = null;
  try { if (JSON.parse(fs.readFileSync(meta, 'utf8')).join() === ips.join()) pair = { cert: fs.readFileSync(path.join(certDir, 'cert.pem')), key: fs.readFileSync(path.join(certDir, 'key.pem')) }; } catch {}
  if (!pair) {
    pair = makeSelfSigned({ dns: ['localhost', os.hostname()], ips });
    fs.mkdirSync(certDir, { recursive: true });
    fs.writeFileSync(path.join(certDir, 'cert.pem'), pair.cert); fs.writeFileSync(path.join(certDir, 'key.pem'), pair.key); fs.writeFileSync(meta, JSON.stringify(ips));
    console.log(`[serve] new self-signed certificate for ${ips.join(', ')} -> ${certDir}`);
  }
  server = https.createServer({ cert: pair.cert, key: pair.key }, handler);
} else server = http.createServer(handler);

server.on('error', (e) => { console.error('[serve] ' + (e.code === 'EADDRINUSE' ? `port ${port} is busy (use --port=N)` : e.message)); process.exit(1); });
server.listen(port, host, () => {
  const scheme = useHttps ? 'https' : 'http';
  console.log(`[serve] ${path.relative(ROOT, dir) || dir} on ${scheme}://localhost:${port}/`);
  if (host === '0.0.0.0') for (const ip of lanIps()) console.log(`[serve]   LAN: ${scheme}://${ip}:${port}/${useHttps ? '' : '   (not a secure context on other devices: no multiplayer/offline there, use --https)'}`);
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { server.close(); process.exit(0); });
