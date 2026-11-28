// Distinct default paint for human players (owned by UI).
//
// Problem: every human used to default to the same red ('#d42a1e'), so in multiplayer nobody could tell who was who.
// Rule: a player who never picked a paint in the GARAGE gets a bright colour derived from their playerId (stable on
// every launch); inside a session it is de-duplicated against the humans who joined earlier (earlier joiners keep
// theirs, later ones move to the next free bright colour). A colour the player picked is never overridden.
//
// "Picked" = settings.carColorPicked === true (set by the garage), or, for settings files from older builds that have no
// flag yet, any paint other than the old default red. (Someone who explicitly chose red before this build gets an auto
// colour once; picking red again in the garage makes it stick.)
// --color=<hex> (debug quick start) counts as picked.
import { settings } from '../core/settings.js';
import { bus } from '../core/events.js';
import { args } from '../core/env.js';

export const OLD_DEFAULT = '#d42a1e';
/** Bright, clearly different paints for automatic assignment (subset of vehicle/specs CAR_COLORS: no dark / dull ones). */
export const AUTO_COLORS = ['#1e5fd4', '#f2c41a', '#1f9e3c', '#f07a12', '#ff4fa3', '#18c4c4', '#8a1fd4', '#b8f21a', '#d42a1e', '#e8e8e8'];

const norm = (c) => String(c || '').trim().toLowerCase();

function hash(s) {
  let h = 2166136261 >>> 0;
  const str = String(s ?? '');
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12;
  return h >>> 0;
}

/** The player's own automatic colour (no session knowledge): deterministic from the playerId. */
export function autoColorFor(playerId) { return AUTO_COLORS[hash(playerId) % AUTO_COLORS.length]; }

export function isColorPicked(st = settings) {
  try { if (args().color) return true; } catch {}
  if (st.carColorPicked === true) return true;
  if (st.carColorPicked === false) return false;
  return norm(st.carColor) !== OLD_DEFAULT; // older settings file without the flag
}

/**
 * Session-aware automatic colour for `localId`: the first bright colour (starting at the id's own) that no human with
 * priority (earlier joinedAt, then id) already uses. Pure: depends only on the higher-priority players, so all peers
 * converge in at most N rounds and never oscillate.
 */
export function resolveAutoColor(players, localId) {
  const list = [];
  for (const p of Object.values(players || {})) if (p && !p.isAI && p.id) list.push(p);
  list.sort(prio);
  const taken = new Set();
  for (const p of list) { if (p.id === localId) break; taken.add(norm(p.color)); }
  const start = hash(localId) % AUTO_COLORS.length;
  for (let k = 0; k < AUTO_COLORS.length; k++) { const c = AUTO_COLORS[(start + k) % AUTO_COLORS.length]; if (!taken.has(c)) return c; }
  return AUTO_COLORS[start]; // more than 10 humans with priority: share
}

function prio(a, b) {
  const ja = Number.isFinite(a.joinedAt) ? a.joinedAt : Infinity, jb = Number.isFinite(b.joinedAt) ? b.joinedAt : Infinity;
  if (ja !== jb) return ja < jb ? -1 : 1;
  return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
}

/** The colour the local player should use in `session` right now (garage pushes this instead of settings.carColor). */
export function localSessionColor(session) {
  if (isColorPicked()) return settings.carColor;
  const st = session?.state, id = session?.localId || session?.net?.localId;
  if (!st || !st.players || !id) return settings.carColor;
  return resolveAutoColor(st.players, id);
}

/** Startup: give an un-picked player their own colour, then keep it unique inside every session. */
export function initPlayerColors(game) {
  if (!isColorPicked()) {
    const c = autoColorFor(settings.playerId);
    if (norm(settings.carColor) !== c) settings.carColor = c; // the garage / single player show it too
    if (settings.carColorPicked !== false) settings.carColorPicked = false;
    console.log(`[colors] auto paint ${c} for ${settings.playerId}`);
  }
  let busy = false, lastWant = '', lastAt = -1e9;
  return bus.on('session:changed', ({ state } = {}) => {
    if (busy) return;
    try {
      const session = game.session;
      if (!state || !session || state !== session.state || isColorPicked()) return;
      const me = state.players?.[session.localId];
      if (!me || me.isAI) return;
      const want = resolveAutoColor(state.players, session.localId);
      if (norm(me.color) === want) return;
      const now = performance.now();
      if (want === lastWant && now - lastAt < 2000) return; // already asked the leader; its state is on the way
      lastWant = want; lastAt = now;
      busy = true;
      console.log(`[colors] session paint ${me.color} -> ${want}`);
      session.setLocalPlayer({ color: want });
    } catch (e) { console.error('[colors]', e); } finally { busy = false; }
  });
}
