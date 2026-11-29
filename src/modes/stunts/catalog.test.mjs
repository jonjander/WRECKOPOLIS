// FIX-EJECTSTUNTS: every stunt in STUNTS reaches the lobby ONE EVENT list and WRECK CUP playlists.
//   node src/modes/stunts/catalog.test.mjs
// Uses the real EVENT_TYPES (modes/index.js) and the real SessionCore.makePlaylist / singleEventDef with a minimal state.
globalThis.window = globalThis.window || { addEventListener() {}, removeEventListener() {} };
globalThis.document = globalThis.document || { createElement: () => ({ getContext: () => null, style: {} }), addEventListener() {} };
const MODES = await import('../index.js');
const { SessionCore } = await import('../../net/SessionCore.js');
const { makeRng } = await import('../../core/rng.js');

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log('FAIL ' + msg); } };
const stunts = MODES.EVENT_TYPES.filter((e) => e.kind === 'stunt');
console.log('EVENT_TYPES stunts: ' + stunts.map((s) => `${s.stuntId}=${s.name}`).join(', '));
for (const id of ['curling', 'fieldgoal', 'ringoffire', 'skijump', 'darts']) ok(stunts.some((s) => s.stuntId === id), `${id} missing from EVENT_TYPES`);
const cat = { circuits: [{ id: 'downtown', name: 'Downtown' }, { id: 'docks', name: 'Docks' }], arenas: [{ id: 'scrapbowl' }], derbies: [{ kind: 'derby', trackId: 'scrapbowl', name: 'Derby' }], stunts };
const fake = (opts) => ({ state: { options: { tournamentLength: 12, allowedKinds: ['race', 'derby', 'stunt'], laps: 2, ...opts } }, _catalog: () => cat, deps: { makeRng } });
const counts = {};
for (let seed = 1; seed <= 200; seed++) for (const ev of SessionCore.prototype.makePlaylist.call(fake({}), seed)) if (ev.kind === 'stunt') counts[ev.stuntId] = (counts[ev.stuntId] || 0) + 1;
console.log('cup playlists (200 seeds x 12 events), stunt picks: ' + JSON.stringify(counts));
for (const s of stunts) ok((counts[s.stuntId] || 0) > 50, `${s.stuntId} (almost) never in a cup playlist`);
for (const s of stunts) {
  const d = SessionCore.prototype.singleEventDef.call(fake({ single: { kind: 'stunt', stuntId: s.stuntId } }));
  ok(d && d.stuntId === s.stuntId, `ONE EVENT stunt:${s.stuntId} resolved to ${d && d.stuntId}`);
}
console.log(`catalog.test: ${fails ? fails + ' FAILED' : 'all passed'}`);
process.exit(fails ? 1 : 0);
