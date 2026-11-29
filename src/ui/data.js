// UI copy, catalogs and formatting helpers (owned by UI). All original text.

export const TAGLINES = [
  'Insurance not included.',
  'Now with 40% more crumple zones!',
  'Seatbelts are for quitters.',
  'Your mechanic hates this game.',
  'Parallel parking is for cowards.',
  'Rated "Probably Fine" by mom.',
  'Ages 8 to 80. Bring a helmet.',
  'Collect all four hubcaps!',
  'Driving school dropouts welcome.',
  'Contains real fake explosions.',
  'The windshield is optional.',
  'Brakes sold separately.',
  'Totally radical vehicular mayhem!',
  'No pedestrians. Just pedestals.',
  'Physics degree not required.',
  'Grandma\'s station wagon has seen things.',
  'Now in glorious 3D polygons!',
  'Blow it up. Then blow it up again.',
];

export const TIPS = [
  'NITRO refills when you smash props, wreck rivals, catch air and drift. Being polite refills nothing.',
  'Nitro keeps you planted: line it up, light it up, hang on.',
  'Stuck, flipped or lost? Press R (pad: Y) to respawn back on track. We won\'t tell anyone.',
  'Explosive barrels are red for a reason. Shove a rival into one and enjoy the shockwave.',
  'Big air = big nitro. Bigger air = bigger hospital bills.',
  'Heavy cars hit harder. Light cars run away faster. Pick your therapy in the GARAGE.',
  'Derby: last car running wins. Protect your front end, that\'s where the engine lives.',
  'Stunts: build speed, HOLD CTRL (pad: A) near the ramp for slow-mo aim, RELEASE to fling your driver. TAP in the air to hop.',
  'Press C (pad: VIEW) to swap cameras. Hold B to see who you just ruined.',
  'Handbrake (SPACE / X) throws the tail out. Drifting fills nitro too.',
  'Press TAB for the scoreboard. Admire your crimes.',
  'Water slows you down. So does a brick wall, but faster.',
  'Cup points scale with the field: win, podium bonus, and even last place scores. DNF scores zero.',
  'Every dent counts: a WRECKED car is out until it respawns. Keep an eye on the damage diagram.',
  'Trading paint is legal. Trading paint at 200 km/h is encouraged.',
];

/** Per-event-kind tips shown first on the loading screen. */
export const KIND_TIPS = {
  race: ['Race: shortcuts exist. So do walls. Learn which is which.', 'Race: draft behind a rival, then boost past on the straight.'],
  derby: ['Derby: speed is armour. In a crash the FASTER car takes less and dishes out more. Never get caught parked.', 'Derby: walls bite now. Bounce off a rival, not the concrete.'],
  stunt: ['Stunts: TAP CTRL (pad: A) in mid-air for a little hop. Two per flight. Timing is everything.', 'Stunts: no auto-launch. Release before the crash wall on the ramp, or the wall throws you out the hard way.', 'Stunts: bowling, darts and hoops add up every round. A tie at the top goes to sudden death.', 'Stunts: no nitro here. Your car\'s own speed is your launch speed.'],
};

/** How-to-play controls table: [action, keyboard, gamepad]. */
export const CONTROLS = [
  ['GAS / BRAKE + REVERSE', 'W / S  ·  ↑ / ↓', 'RT / LT'],
  ['STEER', 'A / D  ·  ← / →', 'LEFT STICK'],
  ['NITRO', 'CTRL  ·  N', 'A'],
  ['HANDBRAKE', 'SPACE', 'X'],
  ['RESPAWN', 'R', 'Y'],
  ['LAUNCH DRIVER (STUNTS)', 'HOLD CTRL · E', 'HOLD A · RB'],
  ['CAMERA  ·  LOOK BACK', 'C  ·  B', 'VIEW  ·  B'],
  ['SCOREBOARD (HOLD)', 'TAB', 'R-STICK CLICK'],
  ['PAUSE', 'ESC  ·  P', 'START'],
  ['CHAT (LOBBY)  ·  FULLSCREEN', 'T  ·  F11', '—'],
];

export const BASICS = [
  ['NITRO', 'Fills from smashing props, wrecking rivals, big air and drifts. Boost keeps you planted.'],
  ['DAMAGE', 'Crumple zones are real. At zero health you are WRECKED and respawn after a moment.'],
  ['RACE', 'First across the line wins. Shortcuts, ramps and barrels are fair game.'],
  ['DERBY', 'Last car running wins. If the clock runs out, most carnage points wins.'],
  ['STUNTS', 'Build speed, HOLD CTRL near the ramp, RELEASE at the angle you want. No nitro. Best of 3.'],
  ['CUP', 'Mixed events in a row. Points for every finish, the most points takes the trophy.'],
];


export const HEADLINES = [
  'LOCAL MAN WINS RACE, LOSES DOORS',
  'CITY COUNCIL BANS BRAKES — "TOO SLOW"',
  'STATION WAGON SPOTTED 40 FEET IN THE AIR, WITNESSES CHEER',
  'HUBCAP PRICES SKYROCKET AFTER WEEKEND DERBY',
  'SCIENTISTS CONFIRM: NITRO MAKES CARS GO FAST',
  'DRIVER EJECTED THROUGH BILLBOARD, CALLS IT "A GREAT LOOK"',
  'TIRE SHOP OWNER BUYS SECOND YACHT',
  'WEATHER: SUNNY WITH A CHANCE OF FLYING BUMPERS',
  'BOWLING ALLEY FILES COMPLAINT AFTER "STRIKE KING" EVENT',
  'MAYOR ANNOUNCES NEW SPEED LIMIT: YES',
  'INSURANCE COMPANIES REFUSE TO COMMENT, START CRYING',
  'VAN DELIVERS PACKAGE AND THREE RIVALS INTO A FOUNTAIN',
];

export const LOADING_TAGS = ['WARMING UP THE TIRES', 'HIDING THE BRAKES', 'POLISHING THE BUMPERS', 'FUELING THE NITRO', 'BRIBING THE MARSHALS', 'INFLATING THE AIRBAGS (JUST KIDDING)'];

/** Fallback stunt catalog (until MODES' EVENT_TYPES lists stunts). */
export const FALLBACK_STUNTS = [
  { kind: 'stunt', stuntId: 'longjump', name: 'AIR MAIL', desc: 'Long jump. Launch the driver as far as physics allows. Then a bit further.' },
  { kind: 'stunt', stuntId: 'highjump', name: 'SKY SCRAPER', desc: 'High jump. Clear the bar. The bar is very high. You are very brave.' },
  { kind: 'stunt', stuntId: 'bowling', name: 'STRIKE KING', desc: 'Human bowling. Ten giant pins. One driver. Zero regrets.' },
  { kind: 'stunt', stuntId: 'darts', name: 'BULLSEYE BLAST', desc: 'Hit the giant dartboard. Bullseye pays the most. Missing pays in pain.' },
  { kind: 'stunt', stuntId: 'hoops', name: 'SLAM DUNK', desc: 'Fling yourself through the hoop. Nothing but net. Hopefully.' },
  { kind: 'stunt', stuntId: 'skipping', name: 'STONE COLD SKIP', desc: 'Skip the driver across the lake like a stone. Count the bounces.' },
];

export const EVENT_KINDS = [
  { kind: 'race', name: 'RACE', icon: '🏁', desc: 'Laps around the city. First across the line wins. Trading paint is encouraged.' },
  { kind: 'derby', name: 'DERBY', icon: '💥', desc: 'Last car running wins. Enter the bowl, wreck everything, try not to cry.' },
  { kind: 'stunt', name: 'STUNT', icon: '★', desc: 'Launch your driver through the windshield for glory, points and a mild concussion.' },
];

export function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

export function ordinal(n) {
  n = n | 0;
  const s = ['TH', 'ST', 'ND', 'RD'], v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

/** 83.456 -> "1:23.45" */
export function fmtTime(sec, digits = 2) {
  if (sec === null || sec === undefined || !isFinite(sec)) return '--:--.--';
  sec = Math.max(0, sec);
  const m = Math.floor(sec / 60), s = sec - m * 60;
  const ss = s.toFixed(digits).padStart(digits ? digits + 3 : 2, '0');
  return `${m}:${ss}`;
}

export function fmtGap(g) {
  if (g === null || g === undefined || !isFinite(g)) return '';
  if (Math.abs(g) < 0.005) return '';
  return (g > 0 ? '+' : '-') + Math.abs(g).toFixed(1);
}

export function fmtNum(n) {
  n = Math.round(n || 0);
  return n.toLocaleString('en-US');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const clamp01 = (v) => Math.max(0, Math.min(1, v || 0));
