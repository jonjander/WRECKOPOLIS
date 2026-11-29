// Cross-play test exe <-> browser build (FIX-WEB): one real exe instance (Electron, test mode) and one pure-browser
// instance (scripts/web-test/browser.cjs, iPhone emulation) play a race together over the internet path (trystero
// WebRTC via nostr relays; the browser has no LAN). Both directions:
//   node scripts/web-test/crossplay.mjs exe-hosts      exe hosts, browser joins with the room code
//   node scripts/web-test/crossplay.mjs web-hosts      browser hosts, exe joins with the room code
// Needs: `node build.mjs` (exe bundle) + `node build.mjs --web` (dist-web) + internet. Starts its own static server.
// Verdict = both see each other in the race: --netStats lines in phase=running with peers=1, remoteCars>=1, and the
// remote human "=ok" (no BAD/MISSING) on both sides; screenshots of each side's view of the other car in scratch/.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const dirn = process.argv[2] || 'exe-hosts';
const port = 18000 + Math.floor(Math.random() * 900);
const tagRun = `cp-${dirn}`;
const OUT = path.join(ROOT, 'scratch', tagRun);
fs.mkdirSync(OUT, { recursive: true });
const AUTOSTART = 40, EXIT_AFTER = 45, TIMEOUT = 150;
const procs = [];

function run(name, cmd, argv, onLine) {
  const p = spawn(cmd, argv, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = fs.createWriteStream(path.join(OUT, name + '.log'));
  let buf = '';
  const feed = (d) => { log.write(d); buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { onLine?.(line); } catch {} } };
  p.stdout.on('data', feed); p.stderr.on('data', feed);
  const done = new Promise((r) => p.on('exit', (code) => { log.end(); r(code); }));
  procs.push(p);
  return { p, done };
}

function exeArgs(role, code) {
  const common = ['.', `--instance=cpx${role}`, '--autodrive', '--netStats', '--detDump', '--netFollow=4', '--quality=low', '--width=960', '--height=540', '--noAttract',
    `--exitAfter=${EXIT_AFTER}`, `--timeout=${TIMEOUT}`, `--shot=${path.join(OUT, 'exe-view.png')}`, '--shotAt=22'];
  return role === 'host'
    ? [...common, '--name=ExeHost', '--host', '--ai=3', `--autostart=${AUTOSTART}`, '--autoevent=race:downtown', '--laps=3']
    : [...common, '--name=ExeJoiner', `--join=${code}`];
}
function webArgs(role, code) {
  const q = role === 'host'
    ? `host&ai=3&autostart=${AUTOSTART}&autoevent=race:downtown&laps=3&name=WebHost`
    : `join=${code}&name=WebJoiner`;
  const url = `http://localhost:${port}/?${q}&autodrive&netStats&detDump&netFollow=4&noAttract&exitAfter=${EXIT_AFTER}&shot=${encodeURIComponent(path.relative(ROOT, path.join(OUT, 'web-view.png')).replace(/\\/g, '/'))}&shotAt=22`;
  return [path.join(ROOT, 'scripts', 'web-test', 'browser.cjs'), `--url=${url}`, '--emulate=iphone', `--instance=cp${role}`, '--fresh', `--timeout=${TIMEOUT}`, '--exitOn=exitAfter reached'];
}

function analyze(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const stats = lines.filter((l) => l.includes('[net] peers=') && l.includes('phase=running'));
  const good = stats.filter((l) => /peers=1\b/.test(l) && /remoteCars=[1-9]/.test(l) && /humans: .*=ok/.test(l) && !/BAD|MISSING/.test(l));
  const join = lines.find((l) => l.includes('join result')) || '';
  const status = lines.filter((l) => l.includes('[net] status')).slice(-1)[0] || '';
  const room = (lines.find((l) => l.includes('[net] ROOM')) || '').replace(/.*ROOM /, '');
  const sample = good[Math.floor(good.length / 2)] || stats[0] || '';
  const det = (lines.find((l) => l.includes('[det] all=')) || '').replace(/^.*\[det\] /, '');
  return { running: stats.length, ok: good.length, join: join.replace(/.*join result /, ''), status: status.replace(/.*\[net\] status /, ''), room, det, sample: sample.replace(/^.*\[net\] /, '').slice(0, 400) };
}

async function main() {
  console.log(`[cp] ${dirn}: static server on ${port}, logs in ${OUT}`);
  const srv = run('server', process.execPath, [path.join(ROOT, 'scripts', 'serve-web.mjs'), `--port=${port}`]);
  await new Promise((r) => setTimeout(r, 800));
  const hostIsExe = dirn === 'exe-hosts';
  let code = null, joiner = null;
  const host = hostIsExe
    ? run('exe-host', ELECTRON, exeArgs('host'), (l) => { const m = /\[net\] ROOM (\w+)/.exec(l); if (m && !code) code = m[1]; })
    : run('web-host', ELECTRON, webArgs('host'), (l) => { const m = /\[net\] ROOM (\w+)/.exec(l); if (m && !code) code = m[1]; });
  const t0 = Date.now();
  while (!code && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 200));
  if (!code) { console.log('[cp] FAIL: host never printed a room code'); for (const p of procs) p.kill(); process.exit(1); }
  console.log(`[cp] room ${code} (host up after ${((Date.now() - t0) / 1000).toFixed(1)} s), starting the joiner`);
  joiner = hostIsExe ? run('web-join', ELECTRON, webArgs('join', code)) : run('exe-join', ELECTRON, exeArgs('join', code));
  await Promise.all([host.done, joiner.done]);
  srv.p.kill();
  const h = analyze(path.join(OUT, (hostIsExe ? 'exe-host' : 'web-host') + '.log'));
  const j = analyze(path.join(OUT, (hostIsExe ? 'web-join' : 'exe-join') + '.log'));
  console.log(`[cp] host   (${hostIsExe ? 'exe' : 'web'}): running windows ${h.running}, ok ${h.ok} | ${h.status}`);
  console.log(`[cp]          ${h.sample}`);
  console.log(`[cp] joiner (${hostIsExe ? 'web' : 'exe'}): join ${j.join} | running windows ${j.running}, ok ${j.ok} | ${j.status}`);
  console.log(`[cp]          ${j.sample}`);
  // same online event: every gameplay fingerprint (props, crowd roster, crossings, path, players/AI) must be identical
  const strip = (d) => d.replace(/ quality=\S+| web=\S+/g, '');
  const detOk = !!h.det && strip(h.det) === strip(j.det);
  console.log(`[cp] det host   ${h.det}`);
  console.log(`[cp] det joiner ${j.det}`);
  console.log(`[cp] gameplay fingerprints ${detOk ? 'IDENTICAL' : 'DIFFER'} on both peers`);
  const pass = detOk && h.running >= 5 && j.running >= 5 && h.ok >= h.running - 2 && j.ok >= j.running - 2;
  console.log(`[cp] ${pass ? 'PASS' : 'FAIL'} ${dirn}  screenshots: ${path.join(OUT, 'exe-view.png')} / ${path.join(OUT, 'web-view.png')}`);
  process.exit(pass ? 0 : 1);
}
process.on('SIGINT', () => { for (const p of procs) try { p.kill(); } catch {} process.exit(130); });
main().catch((e) => { console.error(e); for (const p of procs) try { p.kill(); } catch {} process.exit(1); });
