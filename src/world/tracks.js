// Track catalog (owned by WORLD agent). Each def is generated deterministically from its seed.
// type: 'circuit' (race laps), 'arena' (derby arena; `arena`: builder key in arena.js, default the Scrapbowl), 'stunt' (stunt arenas are built by modes/stunts using environment)
// theme: 'downtown' | 'suburb' | 'industrial' | 'beach' | 'arena'   timeOfDay: 'day' | 'sunset' | 'dawn' | 'overcast' | 'night'
// USER REQUIREMENT: the game must be BRIGHT and cheerful â€” sunny days / golden hour. No dark or depressing default tracks.
//
// layout (circuits):
//   corners   [[x, z, y, radius?], ...]  closed polygon; corners are filleted with `radius`; elevation interpolated between corners
//   width     road width (m) ; sidewalk (m) ; radius default corner radius ; startFrac (start line position on edge 0)
//   jumps     [{pos:[x,z], h, up, down}]   kicker ramps built into the road profile
//   runoffs   [{pos:[x,z], len, side:'L'|'R'|'outer'|'both', depth}]   barrier pushed back -> breakable fences + junk lot
//   landmarks [{kind:'overpass'|'bridge'|'park'|'garage'|'gasstation'|'stripmall'|'construction', pos:[x,z], side}]
//   shortcuts [{from:[x,z], to:[x,z], side:'L'|'R', via:[[x,z]..], width, surface:'asphalt'|'dirt', style:'alley'|'construction'|'warehouse'|'tunnel'|'park', jump?:{at,h,up,down}}]
//             branch off the road (through a gap in the barrier) and rejoin later; checkpoints are kept outside the skipped span
//             tunnel = roofed concrete cut; park = open grassy detour; warehouse = industrial tunnel; alley / construction as before
//   barrier   'jersey' | 'hedge' | 'guardrail' | 'concrete' ; extraL/extraR extra verge width
//   water     {nx, nz, c, level} harbor where nx*x + nz*z > c
//   terrain   {hills, baseY, paved:true|false|'near', sandy}
export const TRACKS = [
  {
    id: 'downtown', name: 'Neon Downtown', type: 'circuit', theme: 'downtown', timeOfDay: 'day', laps: 3, seed: 1001,
    layout: {
      width: 18, sidewalk: 4.5, radius: 34, startFrac: 0.62, barrier: 'jersey',
      corners: [[-300, -170, 0], [280, -170, 0, 36], [300, 40, 4, 34], [140, 60, 6, 30], [130, 220, 3, 34], [-120, 230, 1, 40], [-150, 80, 0, 30], [-310, 40, 0, 36]],
      jumps: [
        { pos: [60, 224], h: 5.5, up: 36, down: 58 },
        { pos: [180, -170], h: 4.2, up: 30, down: 46 },
      ],
      runoffs: [{ pos: [-150, 80], len: 110, side: 'outer', depth: 20 }, { pos: [300, 40], len: 120, side: 'outer', depth: 18 }, { pos: [-300, -170], len: 100, side: 'outer', depth: 18 }],
      landmarks: [
        { kind: 'overpass', pos: [80, -170] },
        { kind: 'garage', pos: [292, -60], side: 'L' },
        { kind: 'park', pos: [-290, -40], side: 'L' },
        { kind: 'bridge', pos: [145, 140] },
      ],
      shortcuts: [
        { from: [-25, 226], to: [-142, 140], side: 'R', via: [[-82, 188], [-112, 162]], width: 9, surface: 'asphalt', style: 'alley' },
        { from: [292, -20], to: [220, 55], side: 'R', via: [[310, 10], [270, 40]], width: 9, surface: 'asphalt', style: 'tunnel' },
        { from: [-250, -168], to: [-305, 10], side: 'L', via: [[-340, -100], [-345, -40]], width: 10, surface: 'dirt', style: 'park' },
      ],
      terrain: { paved: true },
    },
  },
  {
    id: 'suburbs', name: 'Maple Heights', type: 'circuit', theme: 'suburb', timeOfDay: 'day', laps: 3, seed: 2002,
    layout: {
      width: 17, sidewalk: 3.5, radius: 40, startFrac: 0.55, barrier: 'hedge', extraL: 7, extraR: 7,
      corners: [[-320, -120, 0], [200, -160, 0, 45], [330, -40, 3, 40], [300, 150, 7, 40], [120, 200, 9, 36], [40, 100, 5, 30], [-100, 140, 2, 36], [-260, 220, 0, 40], [-380, 60, 0, 40]],
      jumps: [
        { pos: [-322, 140], h: 5.0, up: 34, down: 52 },
        { pos: [260, -100], h: 3.8, up: 28, down: 42 },
      ],
      shortcuts: [
        { from: [85, 157], to: [-40, 121], side: 'L', via: [[32, 152], [0, 140]], width: 10, surface: 'dirt', style: 'construction', jump: { at: 0.42, h: 2.8, up: 16, down: 24 } },
        { from: [-200, -140], to: [-350, 40], side: 'L', via: [[-280, -40], [-340, 0]], width: 10, surface: 'dirt', style: 'park', jump: { at: 0.55, h: 2.2, up: 14, down: 20 } },
      ],
      runoffs: [{ pos: [40, 100], len: 130, side: 'outer', depth: 22 }, { pos: [-380, 60], len: 120, side: 'outer', depth: 18 }],
      landmarks: [
        { kind: 'gasstation', pos: [-60, -140], side: 'R' },
        { kind: 'stripmall', pos: [318, 50], side: 'L' },
        { kind: 'construction', pos: [40, 100], side: 'L' },
        { kind: 'watertower', pos: [-150, 20], label: 'MAPLE HEIGHTS' },
        { kind: 'park', pos: [160, -140], side: 'R' },
        { kind: 'bridge', pos: [210, 175] },
      ],
      terrain: { paved: false, hills: 8 },
    },
  },
  {
    id: 'docks', name: 'Rustwater Docks', type: 'circuit', theme: 'industrial', timeOfDay: 'sunset', laps: 3, seed: 3003,
    layout: {
      width: 18, sidewalk: 3.0, radius: 36, startFrac: 0.6, barrier: 'jersey',
      corners: [[-280, -100, 0], [240, -100, 0, 40], [300, 60, 1, 36], [160, 140, 4, 30], [-40, 120, 7, 36], [-160, 200, 1, 36], [-300, 120, 0, 36]],
      jumps: [
        { pos: [-95, 158], h: 7.0, up: 40, down: 62 },
        { pos: [40, -100], h: 4.5, up: 32, down: 50 },
      ],
      runoffs: [{ pos: [300, 60], len: 130, side: 'outer', depth: 22 }, { pos: [-300, 120], len: 110, side: 'outer', depth: 20 }, { pos: [160, 140], len: 90, side: 'outer', depth: 16 }],
      water: { nx: 0, nz: -1, c: 128, level: -1.6 },
      terrain: { paved: 'all' },
      landmarks: [
        { kind: 'bridge', pos: [-200, -100] },
        { kind: 'construction', pos: [160, 140], side: 'L' },
      ],
      shortcuts: [
        { from: [276, -2], to: [225, 103], side: 'R', via: [[250, 40], [235, 64]], width: 10, surface: 'asphalt', style: 'warehouse' },
        { from: [-250, -95], to: [-290, 90], side: 'L', via: [[-320, -20], [-330, 40]], width: 9, surface: 'asphalt', style: 'tunnel' },
      ],
    },
  },
  { id: 'scrapbowl', name: 'The Scrapbowl', type: 'arena', theme: 'arena', timeOfDay: 'day', seed: 4004 },
  // FIX-DERBY2 derby arenas (`arena` picks the builder in arena.js)
  { id: 'parkinglot', name: 'Mega Mall Lot', type: 'arena', arena: 'parking', theme: 'downtown', timeOfDay: 'day', seed: 6006 },
  { id: 'figure8', name: 'Crossover Speedway', type: 'arena', arena: 'figure8', theme: 'suburb', timeOfDay: 'day', seed: 7007 },
  { id: 'skydeck', name: 'Sky Deck', type: 'arena', arena: 'sky', theme: 'sky', timeOfDay: 'day', seed: 8008 },
  {
    id: 'boardwalk', name: 'Surfside Boardwalk', type: 'circuit', theme: 'beach', timeOfDay: 'day', laps: 3, seed: 5005,
    layout: {
      width: 18, sidewalk: 4.0, radius: 38, startFrac: 0.55, barrier: 'jersey',
      corners: [[-290, -66, 0], [245, -88, 0, 40], [332, 44, 2, 36], [222, 166, 5, 34], [0, 122, 7, 30], [-133, 210, 2, 36], [-332, 110, 0, 36]],
      jumps: [
        { pos: [122, 146], h: 5.5, up: 36, down: 56 },
        { pos: [-200, -70], h: 3.6, up: 26, down: 40 },
      ],
      runoffs: [{ pos: [332, 44], len: 120, side: 'outer', depth: 20 }, { pos: [-133, 210], len: 110, side: 'outer', depth: 14 }, { pos: [0, 122], len: 90, side: 'outer', depth: 16 }],
      landmarks: [
        { kind: 'stripmall', pos: [-22, -77], side: 'L' },
        { kind: 'gasstation', pos: [277, -11], side: 'L' },
        { kind: 'park', pos: [100, -90], side: 'L' },
        { kind: 'bridge', pos: [-50, 165] },
      ],
      shortcuts: [
        { from: [280, 80], to: [80, 140], side: 'R', via: [[220, 120], [140, 150]], width: 10, surface: 'dirt', style: 'park', jump: { at: 0.4, h: 2.4, up: 14, down: 22 } },
        { from: [-300, -20], to: [-300, 90], side: 'L', via: [[-350, 20], [-345, 60]], width: 9, surface: 'asphalt', style: 'tunnel' },
      ],
      water: { nx: 0, nz: 1, c: 262, level: -1.2 },
      terrain: { sandy: true },
    },
  },
  // FIX-FOREST: forest circuits (theme 'forest', see src/world/forest.js). Extra layout keys:
  //   foliage 'pine' | 'autumn'   gravel [{from:[x,z], to:[x,z]}] loose-surface road sections (surface 'gravel')
  //   water {level, lakes:[{x,z,rx,rz,rot}], rivers:[{pts:[[x,z]..], width}]}  natural water (bridges where the road crosses)
  //   landmarks kinds: lumbermill | lakeside | campsite | rangertower | coveredbridge | waterfall | farm | entrance
  {
    id: 'pinecrest', name: 'Pinecrest Rally', type: 'circuit', theme: 'forest', timeOfDay: 'day', laps: 3, seed: 6006,
    layout: {
      width: 16, sidewalk: 3.0, radius: 38, startFrac: 0.42, barrier: 'timber', foliage: 'pine', extraL: 1.5, extraR: 1.5,
      corners: [[-250, -160, 2], [130, -178, 2, 60], [300, -110, 4, 44], [345, 40, 10, 46], [240, 150, 15, 36], [100, 92, 9, 22], [20, 200, 4, 34], [-150, 216, 2, 44], [-330, 150, 3, 40], [-385, -10, 6, 42]],
      jumps: [{ pos: [175, 122], h: 3.4, up: 24, down: 38 }, { pos: [-331, -70], h: 3.0, up: 22, down: 34 }],
      gravel: [{ from: [335, -10], to: [55, 150] }, { from: [-300, 190], to: [-386, -40] }],
      runoffs: [{ pos: [-385, -10], len: 120, side: 'outer', depth: 22 }, { pos: [300, -110], len: 110, side: 'outer', depth: 18 }, { pos: [100, 92], len: 80, side: 'outer', depth: 14 }],
      landmarks: [{ kind: 'lumbermill', pos: [-392, 60], side: 'L', label: 'PINECREST LUMBER CO.' }, { kind: 'lakeside', pos: [-120, 226] }, { kind: 'entrance', pos: [-60, -172], label: 'PINECREST RALLY' }],
      water: { level: -2.2, lakes: [{ x: -130, z: 312, rx: 190, rz: 78, rot: 0.08 }], rivers: [{ pts: [[-40, 290], [-34, 230], [-20, 170], [10, 60], [44, -40], [60, -140], [70, -240], [80, -340]], width: 18 }] },
      terrain: { paved: false, hills: 14, baseY: 3 },
    },
  },
  {
    id: 'amberwood', name: 'Amberwood Hollow', type: 'circuit', theme: 'forest', timeOfDay: 'autumn', laps: 3, seed: 7007,
    layout: {
      width: 16, sidewalk: 3.0, radius: 36, startFrac: 0.5, barrier: 'timber', foliage: 'autumn', extraL: 1.5, extraR: 1.5,
      corners: [[-300, -110, 0], [190, -150, 3, 56], [330, -30, 6, 42], [262, 128, 4, 34], [130, 86, 2, 28], [40, 186, 5, 30], [-80, 126, 9, 30], [-196, 232, 12, 40], [-350, 140, 6, 40], [-372, 0, 2, 40]],
      jumps: [{ pos: [-150, 180], h: 3.2, up: 22, down: 36 }],
      runoffs: [{ pos: [90, -140], len: 130, side: 'L', depth: 26 }, { pos: [130, 86], len: 90, side: 'outer', depth: 16 }, { pos: [-362, 60], len: 110, side: 'L', depth: 20 }],
      landmarks: [{ kind: 'campsite', pos: [90, -140], side: 'L' }, { kind: 'rangertower', pos: [-236, 300] }, { kind: 'coveredbridge', pos: [298, 52] }, { kind: 'waterfall', pos: [400, 64] }, { kind: 'farm', pos: [-362, 60], side: 'L' }, { kind: 'entrance', pos: [-80, -120], label: 'AMBERWOOD HOLLOW' }],
      water: { level: -1.4, lakes: [{ x: 150, z: -20, rx: 62, rz: 40, rot: 0.3 }, { x: 392, z: 66, rx: 22, rz: 18 }], rivers: [{ pts: [[392, 66], [350, 58], [298, 52], [240, 30], [190, 2]], width: 11 }] },
      terrain: { paved: false, hills: 10, baseY: 3 },
    },
  },
];

export const TRACK_BY_ID = Object.fromEntries(TRACKS.map((t) => [t.id, t]));
export function getTrackDef(id) { return TRACK_BY_ID[id] || TRACKS[0]; }
export const CIRCUITS = () => TRACKS.filter((t) => t.type === 'circuit');
export const ARENAS = () => TRACKS.filter((t) => t.type === 'arena');
