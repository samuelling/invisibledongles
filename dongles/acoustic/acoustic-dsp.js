// Acoustic's guitar engine (samuelling/acoustic: src/space.js, src/modal.js), copied by tools/make_acoustic.cjs.
// Unchanged except that Acoustic's own processor registration is left out. Rebuild when Acoustic changes.
// Acoustic — the space around the guitar: where it sits, how it is held, the microphones, and the room.
//
// The guitar radiates from several regions (soundhole, bridge, lower bout bass/treble, tail, upper bout, back).
// For the DIRECT sound, every region reaches every mic at its own distance and angle: the worklet applies the
// per-region delays and gains computed here (spherical spreading, mic polar pattern, the proximity effect of
// pressure-gradient mics, shadowing by the body and by the player's head).
// For the ROOM, an image-source model traces wall reflections with per-band absorption, source directivity in the
// direction each ray leaves the guitar and mic directivity in the direction it arrives; a statistical late tail
// follows the Eyring decay of each band, at the energy level room acoustics predicts (energy arrival rate 4 pi c / V
// relative to a direct sound of amplitude 1/d). Both are baked into impulse responses for ConvolverNodes, one per
// source side (top / back), so the guitar's front and back radiate into the room separately.

(function (root) {
'use strict';
const C = 343;               // speed of sound, m/s
const BANDS = [125, 250, 500, 1000, 2000, 4000, 8000];

// ---------------- materials: absorption per octave band 125..8k (8k extrapolated where not tabulated) ----------------
const MATERIALS = {
  concrete:   { name: 'Painted concrete', a: [0.01, 0.01, 0.01, 0.02, 0.02, 0.02, 0.03] },
  brick:      { name: 'Brick', a: [0.03, 0.03, 0.03, 0.04, 0.05, 0.07, 0.08] },
  stone:      { name: 'Stone', a: [0.02, 0.02, 0.03, 0.04, 0.05, 0.05, 0.06] },
  plaster:    { name: 'Plaster / drywall', a: [0.29, 0.10, 0.05, 0.04, 0.07, 0.09, 0.10] },
  woodFloor:  { name: 'Wood floor', a: [0.15, 0.11, 0.10, 0.07, 0.06, 0.07, 0.07] },
  woodPanel:  { name: 'Wood paneling', a: [0.30, 0.25, 0.20, 0.17, 0.15, 0.10, 0.09] },
  plasterHard:{ name: 'Plaster on masonry', a: [0.013, 0.015, 0.02, 0.03, 0.04, 0.05, 0.06] },
  pews:       { name: 'Wooden pews', a: [0.10, 0.12, 0.14, 0.16, 0.17, 0.17, 0.17] },
  carpet:     { name: 'Carpet on concrete', a: [0.02, 0.06, 0.14, 0.37, 0.60, 0.65, 0.66] },
  carpetPad:  { name: 'Carpet on pad', a: [0.08, 0.24, 0.57, 0.69, 0.71, 0.73, 0.74] },
  curtain:    { name: 'Heavy curtains', a: [0.14, 0.35, 0.55, 0.72, 0.70, 0.65, 0.62] },
  glass:      { name: 'Window glass', a: [0.35, 0.25, 0.18, 0.12, 0.07, 0.04, 0.03] },
  tile:       { name: 'Ceramic tile', a: [0.01, 0.01, 0.01, 0.02, 0.02, 0.02, 0.03] },
  foam:       { name: 'Acoustic foam', a: [0.08, 0.25, 0.60, 0.90, 0.95, 0.98, 0.98] },
  wool:       { name: 'Mineral wool panels', a: [0.45, 0.95, 1.0, 1.0, 1.0, 1.0, 1.0] },
  sofa:       { name: 'Upholstered furniture', a: [0.70, 0.76, 0.81, 0.84, 0.84, 0.81, 0.78] },
  audience:   { name: 'Seated audience', a: [0.60, 0.74, 0.88, 0.96, 0.93, 0.85, 0.80] },
  books:      { name: 'Bookshelves', a: [0.30, 0.40, 0.40, 0.30, 0.30, 0.30, 0.30] },
  grass:      { name: 'Grass', a: [0.10, 0.25, 0.45, 0.60, 0.70, 0.75, 0.78] },
  open:       { name: 'Open air', a: [1, 1, 1, 1, 1, 1, 1] }
};
// air absorption, energy attenuation coefficient m (1/m) at 20 C, 50% RH (ISO 9613-1)
const AIR_M = [0.0001, 0.0003, 0.00063, 0.00107, 0.00227, 0.0065, 0.020]; // effective full-octave (Wenmaekers 2014)

// surfaces: floor, ceiling, x0 (left), x1 (right), y0 (front, behind the mics), y1 (back, behind the player)
const ROOMS = {
  booth:    { name: 'Vocal booth', dims: [2.0, 1.6, 2.3], walls: { floor: 'carpet', ceiling: 'plaster', x0: 'foam', x1: 'woodPanel', y0: 'foam', y1: 'woodPanel' }, extra: [], scatter: 0.4 },
  living:   { name: 'Living room', dims: [5.6, 4.4, 2.6], walls: { floor: 'woodFloor', ceiling: 'plaster', x0: 'plaster', x1: 'glass', y0: 'plaster', y1: 'books' },
              extra: [{ mat: 'carpet', area: 6, on: 'floor' }, { mat: 'sofa', area: 3, on: 'floor' }, { mat: 'curtain', area: 5, on: 'x1' }], scatter: 0.35 },
  bedroom:  { name: 'Bedroom', dims: [4.0, 3.6, 2.5], walls: { floor: 'carpetPad', ceiling: 'plaster', x0: 'plaster', x1: 'plaster', y0: 'plaster', y1: 'glass' },
              extra: [{ mat: 'sofa', area: 3.5, on: 'floor' }, { mat: 'curtain', area: 3, on: 'y1' }], scatter: 0.35 },
  bathroom: { name: 'Tiled bathroom', dims: [2.6, 2.2, 2.4], walls: { floor: 'tile', ceiling: 'plaster', x0: 'tile', x1: 'tile', y0: 'tile', y1: 'glass' },
              extra: [{ mat: 'curtain', area: 1.2, on: 'x1' }], scatter: 0.15 },
  studio:   { name: 'Studio live room', dims: [8.0, 6.0, 3.4], walls: { floor: 'woodFloor', ceiling: 'woodPanel', x0: 'woodPanel', x1: 'plaster', y0: 'curtain', y1: 'woodPanel' },
              extra: [{ mat: 'wool', area: 4, on: 'ceiling' }], scatter: 0.5 },
  recital:  { name: 'Wooden recital hall', dims: [24, 15, 9], walls: { floor: 'woodFloor', ceiling: 'plasterHard', x0: 'woodPanel', x1: 'woodPanel', y0: 'plasterHard', y1: 'woodPanel' },
              extra: [{ mat: 'audience', area: 230, on: 'floor' }], scatter: 0.5 },
  hall:     { name: 'Concert hall (Boston-like)', dims: [38, 23, 18.6], walls: { floor: 'woodFloor', ceiling: 'plasterHard', x0: 'plasterHard', x1: 'plasterHard', y0: 'woodPanel', y1: 'plasterHard' },
              extra: [{ mat: 'audience', area: 760, on: 'floor' }, { mat: 'audience', area: 160, on: 'x0' }, { mat: 'audience', area: 160, on: 'x1' }], scatter: 0.6 },
  church:   { name: 'Stone church', dims: [42, 16, 18], walls: { floor: 'stone', ceiling: 'stone', x0: 'stone', x1: 'glass', y0: 'stone', y1: 'stone' },
              extra: [{ mat: 'pews', area: 500, on: 'floor' }, { mat: 'audience', area: 110, on: 'floor' }, { mat: 'woodPanel', area: 150, on: 'y1' }], scatter: 0.45 },
  outdoors: { name: 'Outdoors on grass', dims: [200, 200, 200], walls: { floor: 'grass', ceiling: 'open', x0: 'open', x1: 'open', y0: 'open', y1: 'open' }, extra: [], scatter: 0.2, open: true }
};

// ---------------- microphones ----------------
// pattern: p(theta) = A + B cos(theta); B > 0 parts are pressure-gradient (proximity effect near the source)
const PATTERNS = {
  omni: { name: 'Omni', A: 1, B: 0, diffuse: 1 },
  cardioid: { name: 'Cardioid', A: 0.5, B: 0.5, diffuse: 1 / 3 },
  supercardioid: { name: 'Supercardioid', A: 0.37, B: 0.63, diffuse: 0.27 },
  fig8: { name: 'Figure-8', A: 0, B: 1, diffuse: 1 / 3 }
};

// Guitar-local coordinates (metres): origin at the saddle on the top, x toward the neck along the strings,
// y across the top toward the bass side, z out of the top (toward a listener in front).
// Radiation regions: points with an outward normal and an area. The 12th fret sits at x = scale/2.
const REGIONS = [
  { id: 'hole',   name: 'Soundhole',          p: [0.17, 0.0, 0.0],   n: [0, 0, 1] },
  { id: 'bridge', name: 'Bridge',             p: [0.0, 0.0, 0.0],    n: [0, 0, 1] },
  { id: 'bass',   name: 'Lower bout, bass',   p: [-0.04, 0.12, 0.0], n: [0, 0, 1] },
  { id: 'treb',   name: 'Lower bout, treble', p: [-0.04, -0.12, 0.0], n: [0, 0, 1] },
  { id: 'tail',   name: 'Below the bridge',   p: [-0.13, 0.0, 0.0],  n: [0, 0, 1] },
  { id: 'upper',  name: 'Upper bout',         p: [0.28, 0.0, 0.0],   n: [0, 0, 1] },
  { id: 'back',   name: 'Back',               p: [0.04, 0.0, -0.11], n: [0, 0, -1] }
];

// Mic setups in guitar-local coordinates (aim points too). 'ears' = the player's own head.
const MIC_SETUPS = {
  hole15:   { name: 'Soundhole, 15 cm', mics: [{ p: [0.17, 0.02, 0.15], aim: [0.17, 0, 0], pattern: 'cardioid' }] },
  fret12:   { name: '12th fret, 20 cm', mics: [{ p: [0.33, 0.02, 0.20], aim: [0.30, 0, 0], pattern: 'cardioid' }] },
  bout:     { name: 'Lower bout, 25 cm', mics: [{ p: [-0.07, 0.12, 0.25], aim: [-0.04, 0.08, 0], pattern: 'cardioid' }] },
  spaced:   { name: 'Spaced pair: 12th fret + lower bout', mics: [{ p: [0.33, 0.04, 0.22], aim: [0.30, 0, 0], pattern: 'cardioid' }, { p: [-0.08, 0.10, 0.28], aim: [-0.04, 0.06, 0], pattern: 'cardioid' }] },
  xy40:     { name: 'XY pair, 40 cm', mics: 'xy', center: [0.20, 0.0, 0.40], aim: [0.17, 0, 0], pattern: 'cardioid', spread: 45 },
  room2m:   { name: 'Room pair, 2 m', mics: [{ p: [0.10, -0.4, 2.0], aim: [0.1, 0, 0], pattern: 'omni' }, { p: [0.10, 0.4, 2.0], aim: [0.1, 0, 0], pattern: 'omni' }] },
  ears:     { name: "Player's ears", mics: 'ears', head: [0.12, 0.40, 0.06] },
  behind:   { name: 'Behind the player, 1.3 m', mics: [{ p: [0.25, -0.15, -1.3], aim: [0.1, 0, -0.05], pattern: 'omni' }, { p: [-0.05, 0.15, -1.3], aim: [0.1, 0, -0.05], pattern: 'omni' }] }
};

// ---------------- small vector helpers ----------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.sqrt(dot(a, a));
const nrm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ---------------- placement: guitar-local <-> room ----------------
// The guitar faces +Y of the room (its top normal points toward the room's front wall y0 = 0? no: toward -Y),
// its neck points toward -X (player's left for a right-handed player facing -Y), bass side up (+Z).
function placement(scene) {
  const g = scene.guitar; // { pos: [x,y,z] room coords of the saddle point, yaw: radians }
  const cy = Math.cos(g.yaw || 0), sy = Math.sin(g.yaw || 0);
  // local axes in room coords
  const ex = [-cy, sy, 0];          // toward the neck
  const ez = [-sy, -cy, 0];          // out of the top: faces the -Y side of the room
  const ey = [0, 0, 1];              // bass side up
  const toRoom = (p) => add(g.pos, add(add(scl(ex, p[0]), scl(ey, p[1])), scl(ez, p[2])));
  const dirToRoom = (d) => add(add(scl(ex, d[0]), scl(ey, d[1])), scl(ez, d[2]));
  const toLocalDir = (d) => [dot(d, ex), dot(d, ey), dot(d, ez)];
  return { ex, ey, ez, toRoom, dirToRoom, toLocalDir };
}

// Expand a mic setup into concrete mics in guitar-local coords: [{p, axis, pattern, ear?}]
function expandMics(setup, scale) {
  const s = typeof setup === 'string' ? MIC_SETUPS[setup] : setup;
  if (s.mics === 'xy') {
    const c = s.center, ax = nrm(sub(s.aim, c)), half = (s.spread || 45) * Math.PI / 180;
    // rotate the aim around the guitar's y axis (vertical in the room when held) by +-half
    const rot = (v, a) => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)];
    return [{ p: c, axis: rot(ax, half), pattern: s.pattern }, { p: c, axis: rot(ax, -half), pattern: s.pattern }];
  }
  if (s.mics === 'ears') {
    // head above the bass edge of the upper bout; ears 17.5 cm apart along the neck direction
    const h = s.head;
    return [
      { p: [h[0] + 0.0875, h[1], h[2]], axis: [1, 0, 0], pattern: 'omni', ear: 'L', head: h },
      { p: [h[0] - 0.0875, h[1], h[2]], axis: [-1, 0, 0], pattern: 'omni', ear: 'R', head: h }
    ];
  }
  return s.mics.map(m => ({ p: m.p, axis: nrm(sub(m.aim, m.p)), pattern: m.pattern }));
}

// A concrete setup from a preset with an optional pattern override and distance scaling (mics move along their
// line to the aim point; the player's head does not move).
function scaledSetup(key, dist, pattern) {
  const s = MIC_SETUPS[key] || MIC_SETUPS.fret12;
  if (s.mics === 'ears') return s;
  const d = dist || 1;
  const pat = (m) => (pattern && pattern !== 'default') ? pattern : m;
  if (s.mics === 'xy') {
    const c = add(s.aim, scl(sub(s.center, s.aim), d));
    return Object.assign({}, s, { center: c, pattern: pat(s.pattern) });
  }
  return { name: s.name, mics: s.mics.map(m => ({ p: add(m.aim, scl(sub(m.p, m.aim), d)), aim: m.aim, pattern: pat(m.pattern) })) };
}

// ---------------- measured directivity of a guitar held by a player ----------------
// Ackermann, Brinkmann, Zotter, Kob & Weinzierl (2024), "A database with directivities of musical instruments", JAES;
// data doi 10.14279/depositonce-5861.3 (CC BY-NC-SA 4.0): a classical guitar played seated in an anechoic chamber,
// 32 directions at 2.06 m. MEAS: octave-band level per direction (guitar-local unit vectors), power average over the
// sphere = 0 dB. CORR: measured minus this synth's own pattern rendered the same way (test/directivity.js), applied to
// distant mics. BACKFEED: power of the engine's back-side room feed relative to its top-side feed, per octave.
// Regenerate with: python3 -I proto/directivity.py <sofa> data/guitar_directivity_measured.json;
//                  node test/directivity.js classical seated --write
// <directivity-data>
const DIR = {"dirs":[[0.7411,0.5118,0.4345],[0.6181,-0.1006,0.7796],[0.704,-0.6361,0.3159],[-0.0629,-0.1005,0.9929],[0.0761,-0.9671,0.2426],[-0.3979,-0.6361,0.661],[0.968,-0.0565,0.2445],[0.2358,-0.6143,0.753],[0.9029,0.3547,-0.2426],[0.88,-0.3547,-0.3159],[0.3609,-0.5118,-0.7796],[-0.136,-0.8903,-0.4345],[0.529,0.8457,-0.0698],[0.6556,0.0567,-0.753],[0.4743,-0.8457,-0.2445],[-0.529,-0.8457,0.0698],[0.3979,0.6361,-0.661],[-0.0761,0.9671,-0.2426],[0.0629,0.1005,-0.9929],[-0.704,0.6361,-0.3159],[-0.6181,0.1006,-0.7796],[-0.7411,-0.5118,-0.4345],[-0.2358,0.6143,-0.753],[-0.2697,-0.4312,-0.861],[0.136,0.8903,0.4345],[-0.3609,0.5118,0.7796],[-0.88,0.3547,0.3159],[-0.9029,-0.3547,0.2426],[0.2697,0.4312,0.861],[-0.4743,0.8457,0.2445],[-0.968,0.0565,-0.2445],[-0.6556,-0.0567,0.753]],"db":[[0.17,-0.65,1.17,1.59,2.36,2.14,2.48],[1.16,1.54,1.49,2.15,2.37,2,-0.5],[0.14,-0.56,-0.59,-1.75,-1.77,-0.33,3.54],[2.21,4.24,4.39,4.53,2.46,2.24,-0.21],[-0.44,0.03,0.67,-2.22,-0.97,-3.37,-5.62],[0.93,2.38,2.57,5.43,3.22,4.19,-0.13],[1.2,-0.87,1.65,0.99,2.73,5.36,6.05],[1.1,1.89,0.31,1.28,3.34,1.3,2.29],[-1.31,-4.38,-2.4,-4.9,-1.85,-0.8,1.55],[-0.55,-3.39,-0.43,-2.85,-2.73,-1.61,-4.7],[-1.9,-4.45,-4.9,-6.45,-5.36,-4.03,-7.86],[-1.52,-3.61,-3.62,-7.89,-1.66,-6.74,-3.99],[-1.06,-2.36,-1.89,-1.2,-2.41,-3.48,-3.65],[-2.73,-6.17,-5.35,-8.11,-4.8,-7.19,-3.97],[-1.06,-2.16,-1.32,-2.96,-4.07,-3.17,-5.82],[-1.04,-1.36,-3.29,-1.6,-2.1,-0.21,-2.64],[-0.64,-3.6,-3.14,-5.05,-5.94,-7.93,-8.53],[-0.06,-0.69,-1.4,-2.25,-1.41,-4.92,-2.67],[-1.41,-3.48,-6.06,-6.63,-5.35,-9.18,-11.28],[-0.37,-0.74,-2.06,-0.42,-1.02,-3.02,-4.72],[1.82,-1.81,-5.1,-4,-4.18,-5.21,-5.04],[0.53,-3.96,-2.37,-4.5,-3.17,-3.19,-2.75],[-1.7,-3.94,-4.18,-5.58,-4.01,-5.98,-7.49],[-1.8,-5.09,-9.38,-7,-9.94,-10.93,-10.68],[1.3,2.47,3.21,2.37,2.76,0.26,2.39],[1.54,4.13,3.86,4.26,1.45,2.93,1.14],[-0.64,1.56,-0.64,2.02,1.58,3.23,7.43],[-0.83,0.53,-0.61,-2.17,-0.02,-3.08,-3.15],[0.07,1.72,3.04,0.98,1.03,0.42,-2.24],[0.02,1.73,1.09,1.62,-0.16,3.89,0.25],[0.57,-0.26,-1.68,-2.43,-1.03,-1.43,-4],[0.81,3.14,3.03,3.35,4.75,3.2,2.68]],"corr":[[0.06,-0.66,-0.66,-0.02,-0.12,0.97,-0.95],[0.86,1.06,-0.64,-1.74,-0.2,-1.34,-2.28],[0.16,-0.61,-1.34,-4.79,-4.29,-2.51,0.75],[1.55,3.02,2.26,2.28,-0.07,-1.18,-3.76],[-0.26,-0.16,1.99,-2.14,-2.41,-5.5,-8.51],[0.23,1.03,1.22,4.04,-0.03,0.46,-3.63],[1.25,-0.46,0.46,-1.29,1.75,4.07,4.81],[0.81,1.11,-0.68,0.55,-0.32,-1.29,-0.72],[-0.64,-2.82,-0.43,-0.55,5.76,8.33,12.77],[0.09,-1.97,1.55,1.04,3.74,8.77,6.7],[-1.15,-3.33,-2.37,-0.15,1.45,4.66,4.02],[-0.8,-2.71,0.25,-2.5,5.15,1.87,7.93],[-0.3,-0.91,0.49,4.3,2.17,0.73,1.6],[-2.05,-4.86,-3.62,-3.24,2.7,1.15,8.52],[-0.22,-0.87,2.27,3.26,3.38,7.5,6.26],[-1.04,-1.57,-1.48,2.08,-0.62,0.46,-1.05],[0.15,-2.18,-0.47,0.45,2.2,1.24,3.92],[0.68,0.61,1.91,1.72,5.03,3.28,8.65],[-0.78,-2.57,-3.87,-1.66,2.08,-1.44,0.02],[-0.25,-0.26,-0.28,5.15,5.23,5.48,6.6],[2,-1.47,-3.31,0.2,3.12,4.25,6.7],[0.61,-3.78,0,0.06,3.75,4.5,8.7],[-1.13,-3.01,-1.56,-0.83,3.51,2.82,4.49],[-1.29,-4.46,-6.78,-2.67,-2.51,-2.49,1.38],[1.19,2.23,2.5,-0.33,-0.73,-3.19,-0.1],[0.77,2.95,1.7,3.32,-1.2,-0.08,-3.3],[-1.89,-0.07,-3.69,-0.33,-1.28,-0.33,5.16],[-1.89,-0.97,-2.7,-4.06,-0.85,-5.32,-5.02],[-0.3,1.07,1.28,-1.23,-1.18,-1.68,-4.68],[-0.35,1.25,0.19,1.66,-2.29,2.9,-1.96],[0.25,-0.38,-0.47,1.05,5.97,8.83,7.84],[-0.34,1.42,0.09,-0.03,1.89,0.19,-0.93]],"backFeed":[0.00904,0.0629,0.209,0.174,0.283,0.282,0.123]};
// </directivity-data>

// smooth interpolation over the 32 measured directions (von Mises-Fisher kernel), in dB. The measured pattern uses a
// ~25 deg kernel; the correction a ~45 deg one, so it fixes broad trends and leaves each body's own fine lobes.
const KAPPA_CORR = 4;
function dirInterp(table, u, kappa) {
  const KAPPA = kappa || 12;
  const l = len(u) || 1, x = u[0] / l, y = u[1] / l, z = u[2] / l;
  const out = [0, 0, 0, 0, 0, 0, 0]; let ws = 0;
  for (let j = 0; j < DIR.dirs.length; j++) {
    const d = DIR.dirs[j], w = Math.exp(KAPPA * (x * d[0] + y * d[1] + z * d[2] - 1));
    ws += w; const t = table[j]; for (let b = 0; b < 7; b++) out[b] += w * t[b];
  }
  for (let b = 0; b < 7; b++) out[b] /= ws;
  return out;
}
// The measurement includes the player's body. With the guitar on a stand, directions behind the top (toward where the
// player would be) fall back to the synth's own pattern.
function playerWeight(u, held) { return held ? 1 : Math.min(1, Math.max(0, (u[2] / (len(u) || 1) + 0.25) / 0.5)); }

// ---------------- guitar source directivity (for room reflections) ----------------
// Model shape: the top side is omnidirectional at low frequency and beams forward as frequency rises; the back side is
// the mirror image. The total in each direction is then set to the measured balloon, keeping the model's split
// between the two feeds (so rays leaving backward still carry the back plate's sound) and its total radiated power.
const BEAM = [0.0, 0.1, 0.35, 0.8, 1.3, 1.8, 2.3];
function beamGain(side, u, band) {
  const facing = side === 'front' ? u[2] : -u[2];
  return Math.max(0, Math.pow((1 + facing) / 2 + 0.02, BEAM[band]));
}
const FIB = (() => { const n = 400, p = []; for (let i = 0; i < n; i++) { const z = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - z * z), t = Math.PI * (1 + Math.sqrt(5)) * i; p.push([r * Math.cos(t), r * Math.sin(t), z]); } return p; })();
const srcCache = {};
function srcNorm(held, band) {
  const key = (held ? 'h' : 's') + band;
  if (srcCache[key]) return srcCache[key];
  const rho = DIR ? DIR.backFeed[band] : 1;
  let mAvg = 0; for (const u of FIB) mAvg += beamGain('front', u, band) ** 2 + rho * beamGain('back', u, band) ** 2;
  mAvg /= FIB.length;
  // power-preserving scale for the measured-shape gains
  let p = 0; for (const u of FIB) { const t = shapeFactor(u, band, held, mAvg, rho); p += t * t * (beamGain('front', u, band) ** 2 + rho * beamGain('back', u, band) ** 2); }
  p /= FIB.length;
  return (srcCache[key] = { mAvg, rho, k: Math.sqrt(mAvg / p) });
}
function shapeFactor(u, band, held, mAvg, rho) {
  const M = beamGain('front', u, band) ** 2 + rho * beamGain('back', u, band) ** 2;
  const modelDb = 10 * Math.log10(Math.max(1e-9, M / mAvg));
  const w = playerWeight(u, held);
  const targetDb = w * dirInterp(DIR.db, u)[band] + (1 - w) * modelDb;
  return Math.pow(10, (targetDb - modelDb) / 20);
}
function sourceGain(side, uLocal, band, held, raw) {
  if (!DIR || raw) return beamGain(side, uLocal, band);
  const N = srcNorm(held, band);
  return beamGain(side, uLocal, band) * shapeFactor(uLocal, band, held, N.mAvg, N.rho) * N.k;
}

// mic sensitivity for a wave arriving from unit direction `from` (pointing from the mic toward the source)
function micGain(mic, from, band) {
  if (mic.ear) {
    // spherical head (Brown & Duda): the far side is shadowed, more so at high frequencies
    const side = mic.ear === 'L' ? 1 : -1;
    const c = from[0] * side; // cos of angle to the ear axis (local x)
    const shadow = [0.0, 0.1, 0.25, 0.45, 0.65, 0.8, 0.9][band];
    return (1 - shadow) + shadow * (0.5 + 0.5 * c) * (c > 0 ? 1.25 : 1);
  }
  const P = PATTERNS[mic.pattern] || PATTERNS.omni;
  return Math.abs(P.A + P.B * dot(mic.axis, from));
}

// ---------------- direct path coefficients for the worklet ----------------
// For each mic and region: delay (samples), gain for the pressure term, gain for the near-field gradient term
// (pressure-gradient mics: p_grad = B cos(theta) (p + (c/d) * velocity_integral)), and a shadow amount (0 = clear line
// of sight, 1 = region faces away from the mic: heard only by diffraction, low-passed).
function directCoefs(scene, sr) {
  const mics = expandMics(scene.mics, scene.scale || 0.645);
  const held = scene.hold !== 'stand';
  return mics.map(mic => REGIONS.map(r => {
    const v = sub(mic.p, r.p), d = Math.max(0.05, len(v)), u = scl(v, 1 / d);
    const facing = dot(u, r.n);                    // >0: mic in front of this region's surface
    const from = scl(u, -1);
    const P = PATTERNS[mic.pattern] || PATTERNS.omni;
    let A = P.A, B = P.B * dot(mic.axis, from);
    if (mic.ear) { A = 1; B = 0; }
    // body shadow: smooth step from facing (0) to facing away (1)
    let shadow = Math.min(1, Math.max(0, 0.5 - facing * 1.6));
    // the player's body sits behind the back: back radiation reaching the front is further absorbed
    let g = 1 / d;
    if (held && r.id === 'back') g *= 0.45;
    // head shadow for the player's ears: far ear gets the head's diffraction lowpass
    let earShadow = 0;
    if (mic.ear) {
      const side = mic.ear === 'L' ? 1 : -1;
      const toSrc = nrm(sub(r.p, mic.head));
      earShadow = Math.max(0, Math.min(1, 0.5 - toSrc[0] * side * 0.9));
      shadow = Math.max(shadow, earShadow * 0.8);
    }
    return { delay: d / C * sr, gP: g * A, gB: g * B, gNear: g * B * C / d, shadow, d };
  }));
}

// Far-field correction of the direct sound: the region model is right where geometry dominates (a mic a hand's width
// from the soundhole), the measurement is right at a distance (it includes the player's body and the real diffraction
// around the instrument). Each mic gets the measured-minus-model difference in its direction, faded in between 0.3 m
// and 1.2 m from the guitar's acoustic centre. Returns per-mic octave-band gains in dB (125 Hz .. 8 kHz).
const ACOUSTIC_CENTER = [0.10, 0, -0.05]; // between top and back, between soundhole and bridge
function directEQ(scene) {
  const mics = expandMics(scene.mics, scene.scale || 0.645), held = scene.hold !== 'stand';
  return mics.map(m => {
    if (!DIR || scene.rawRadiation) return [0, 0, 0, 0, 0, 0, 0];
    const v = sub(m.p, ACOUSTIC_CENTER), d = len(v);
    const t = Math.min(1, Math.max(0, (d - 0.3) / 0.9)), fade = t * t * (3 - 2 * t);
    const w = playerWeight(v, held) * fade;
    return dirInterp(DIR.corr, v, KAPPA_CORR).map(x => Math.max(-12, Math.min(12, x * w)));
  });
}

// Graphic EQ for those octave gains: low shelf (125), five peaking filters (250..4k, one octave wide), high shelf (8k),
// RBJ cookbook biquads. The bands overlap, so the requested gains are refined until the realized response at the
// band centres matches.
function biquad(type, f, gDb, sr) {
  const A = Math.pow(10, gDb / 40), w = 2 * Math.PI * f / sr, cs = Math.cos(w), sn = Math.sin(w);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'peak') {
    const al = sn * Math.sinh(Math.LN2 / 2 * 1.0 * w / sn);
    b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A;
  } else {
    const al = sn / 2 * Math.SQRT2, sA = 2 * Math.sqrt(A) * al, s = type === 'low' ? 1 : -1;
    b0 = A * ((A + 1) - s * (A - 1) * cs + sA); b1 = s * 2 * A * ((A - 1) - s * (A + 1) * cs); b2 = A * ((A + 1) - s * (A - 1) * cs - sA);
    a0 = (A + 1) + s * (A - 1) * cs + sA; a1 = -s * 2 * ((A - 1) + s * (A + 1) * cs); a2 = (A + 1) + s * (A - 1) * cs - sA;
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function biquadDb(c, f, sr) {
  const w = 2 * Math.PI * f / sr, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = c[0] + c[1] * c1 + c[2] * c2, ni = -(c[1] * s1 + c[2] * s2);
  const dr = 1 + c[3] * c1 + c[4] * c2, di = -(c[3] * s1 + c[4] * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}
function designEQ(gDb, sr) {
  const fc = BANDS, types = ['low', 'peak', 'peak', 'peak', 'peak', 'peak', 'high'];
  const edge = (b) => b === 0 ? 177 : b === 6 ? 5657 : fc[b];
  let req = gDb.slice(), cs = [];
  for (let it = 0; it < 6; it++) {
    cs = req.map((g, b) => biquad(types[b], edge(b), g, sr));
    for (let b = 0; b < 7; b++) {
      let got = 0; for (const c of cs) got += biquadDb(c, fc[b], sr);
      req[b] += 0.8 * (gDb[b] - got);
    }
  }
  return cs;
}

// "Preamp gain": normalize each setup by its mics' mean distance to the guitar's regions, as an engineer would
// set gain. Applied equally to direct sound and room, so the direct-to-reverberant balance stays physical.
function micNorm(scene) {
  const mics = expandMics(scene.mics);
  let s = 0, n = 0;
  for (const m of mics) for (const r of REGIONS) { if (r.id === 'back') continue; s += len(sub(m.p, r.p)); n++; }
  return (s / n) / 0.3;
}

// ---------------- impulse responses ----------------
function eyring(room) {
  const [Lx, Ly, Lz] = room.dims;
  const V = Lx * Ly * Lz;
  const areas = { floor: Lx * Ly, ceiling: Lx * Ly, x0: Ly * Lz, x1: Ly * Lz, y0: Lx * Lz, y1: Lx * Lz };
  const S = Object.values(areas).reduce((a, b) => a + b, 0);
  const alpha = {}; // per surface per band, extras blended in by area
  for (const k in areas) alpha[k] = MATERIALS[room.walls[k]].a.slice();
  for (const e of room.extra || []) {
    const f = Math.min(1, e.area / areas[e.on]);
    for (let b = 0; b < 7; b++) alpha[e.on][b] = alpha[e.on][b] * (1 - f) + MATERIALS[e.mat].a[b] * f;
  }
  const rt = [], abar = [];
  for (let b = 0; b < 7; b++) {
    let A = 0; for (const k in areas) A += areas[k] * alpha[k][b];
    const a = Math.min(0.999, A / S); abar.push(a);
    rt.push(0.161 * V / (-S * Math.log(1 - a) + 4 * AIR_M[b] * V));
  }
  return { V, S, areas, alpha, rt, abar };
}

// radix-2 complex FFT (in place)
function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const ang = (inv ? 2 : -2) * Math.PI / size, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += size) {
      let cr = 1, ci = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = i + k, b = a + size / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// interpolate 7 band gains (linear amplitude) onto FFT bin frequencies, in dB over log-frequency
function bandCurve(g, nfft, sr, out) {
  const lg = g.map(x => Math.log(Math.max(1e-6, x)));
  for (let k = 0; k <= nfft / 2; k++) {
    const f = Math.max(20, k * sr / nfft);
    const x = Math.log2(f / 125);
    let v;
    if (x <= 0) v = lg[0]; else if (x >= 6) v = lg[6];
    else { const i = Math.floor(x), t = x - i; v = lg[i] * (1 - t) + lg[i + 1] * t; }
    out[k] = Math.exp(v);
  }
  return out;
}

// A short linear-phase FIR (centered) realising 7 band gains; cached by rounded gains
const FIRN = 128;
function bandFir(g, sr, cache) {
  const key = g.map(x => Math.round(x * 400)).join(',');
  if (cache && cache.has(key)) return cache.get(key);
  const re = new Float64Array(FIRN), im = new Float64Array(FIRN), mag = new Float64Array(FIRN / 2 + 1);
  bandCurve(g, FIRN, sr, mag);
  for (let k = 0; k <= FIRN / 2; k++) { re[k] = mag[k]; if (k > 0 && k < FIRN / 2) re[FIRN - k] = mag[k]; }
  fft(re, im, true);
  const h = new Float32Array(FIRN);
  for (let i = 0; i < FIRN; i++) {
    const j = (i + FIRN / 2) % FIRN;                 // center the zero-phase response
    const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / FIRN);
    h[i] = re[j] * w;
  }
  if (cache) cache.set(key, h);
  return h;
}

function rng32(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
function gauss(r) { let u = 0; for (let i = 0; i < 6; i++) u += r(); return (u - 3) * 1.4142; }

// Build stereo IRs (reflections + late tail, no direct sound) for the top ('front') and back source sides.
// scene: { room (key or object), guitar: {pos, yaw}, mics (setup key or object), hold, scale }
function buildIRs(scene, sr) {
  const room = typeof scene.room === 'string' ? ROOMS[scene.room] : scene.room;
  const E = eyring(room);
  const [Lx, Ly, Lz] = room.dims;
  const pl = placement(scene);
  const mics = expandMics(scene.mics, scene.scale || 0.645).map(m => ({ ...m, room: pl.toRoom(m.p), roomAxis: pl.dirToRoom(m.axis) }));
  const held = scene.hold !== 'stand';
  const src = { front: pl.toRoom([0.12, 0, 0.0]), back: pl.toRoom([0.04, 0, -0.11]) };
  const rtMax = Math.max(...E.rt);
  const dur = room.open ? 0.25 : Math.min(scene.maxDur || 6, 6, Math.max(0.3, rtMax * 1.15));   // maxDur: Light CPU mode caps the tail
  const N = Math.ceil(dur * sr) + FIRN;
  const tMix = room.open ? 0.25 : Math.min(0.12, Math.max(0.035, Math.sqrt(E.V) / 1000 * 1.6));
  const scat = room.scatter ?? 0.4;
  const beta = {}; for (const k in E.alpha) beta[k] = E.alpha[k].map(a => Math.sqrt(Math.max(0, 1 - a)));
  const out = { front: [new Float32Array(N), new Float32Array(N)], back: [new Float32Array(N), new Float32Array(N)], rt: E.rt, V: E.V, tMix };
  const cache = new Map();
  const r = rng32(1234);
  const maxOrder = room.open ? 1 : 40;
  // ----- image sources (Allen & Berkley), specular part
  for (const side of ['front', 'back']) {
    const S = src[side];
    for (let mi = 0; mi < Math.min(2, mics.length); mi++) {
      const M = mics[mi], buf = out[side][mi];
      const nmax = Math.ceil(tMix * C / Math.min(Lx, Ly, Lz)) + 1;
      for (let nx = -nmax; nx <= nmax; nx++) for (let ny = -nmax; ny <= nmax; ny++) for (let nz = -nmax; nz <= nmax; nz++)
      for (let px = 0; px < 2; px++) for (let py = 0; py < 2; py++) for (let pz = 0; pz < 2; pz++) {
        if (nx === 0 && ny === 0 && nz === 0 && px === 0 && py === 0 && pz === 0) continue; // direct sound
        const cnt = {
          x0: Math.abs(nx - px), x1: Math.abs(nx), y0: Math.abs(ny - py), y1: Math.abs(ny), floor: Math.abs(nz - pz), ceiling: Math.abs(nz)
        };
        if (room.open && (cnt.x0 + cnt.x1 + cnt.y0 + cnt.y1 + cnt.ceiling > 0)) continue;
        const order = cnt.x0 + cnt.x1 + cnt.y0 + cnt.y1 + cnt.floor + cnt.ceiling;
        if (order > maxOrder) continue;
        const I = [(1 - 2 * px) * S[0] + 2 * nx * Lx, (1 - 2 * py) * S[1] + 2 * ny * Ly, (1 - 2 * pz) * S[2] + 2 * nz * Lz];
        // randomize higher-order images slightly (diffusion; avoids flutter from a perfect lattice)
        if (order > 1) for (let a = 0; a < 3; a++) I[a] += (r() - 0.5) * 0.16 * Math.min(1, order / 4); // randomized image method, <= 8 cm
        const v = sub(M.room, I), d = len(v), t = d / C;
        if (t > tMix) continue;
        const arrive = scl(v, -1 / d);                       // from mic toward the image
        // departure direction at the real source: mirror the arrival back through the same reflections
        const dep = [(px ? -1 : 1) * -arrive[0], (py ? -1 : 1) * -arrive[1], (pz ? -1 : 1) * -arrive[2]];
        const depLocal = pl.toLocalDir(dep);
        const arrLocal = pl.toLocalDir(arrive);
        const micAx = M.axis;
        const g = new Array(7);
        const spec = Math.pow(1 - scat, order / 2);
        for (let b = 0; b < 7; b++) {
          let a = spec / d * Math.exp(-AIR_M[b] * d / 2);
          for (const k in cnt) if (cnt[k]) a *= Math.pow(beta[k][b], cnt[k]);
          a *= sourceGain(side, depLocal, b, held, scene.rawRadiation);
          a *= micGain({ ...M, axis: micAx }, arrLocal, b);
          g[b] = a;
        }
        if (Math.max(...g) < 1e-5) continue;
        const h = bandFir(g.map(x => x / Math.max(1e-9, Math.max(...g))), sr, cache);
        const amp = Math.max(...g);
        const at = Math.round(t * sr);
        for (let i = 0; i < FIRN; i++) { const k = at + i - FIRN / 2; if (k >= 0 && k < N) buf[k] += h[i] * amp; }
      }
    }
  }
  if (room.open) return out;
  // ----- late tail: per-band noise with Eyring decay, energy arrival rate 4 pi c / V (relative to a 1/d direct sound),
  // ramping in as scattering turns specular energy diffuse, and fully after the mixing time
  const hop = 256, NF = 512;
  const win = new Float64Array(NF); for (let i = 0; i < NF; i++) win[i] = Math.sin(Math.PI * (i + 0.5) / NF); // sqrt-hann pair
  const nFrames = Math.ceil(N / hop);
  const meanFree = 4 * E.V / E.S;
  // inter-mic coherence of the diffuse tail: sin(kd)/(kd) for spaced omnis (spacing d); coincident directional pairs
  // keep partial coherence from their overlapping patterns
  const m0 = mics[0], m1 = mics[1] || mics[0];
  const spacing = mics.length > 1 ? len(sub(m0.p, m1.p)) : 0.3;
  const coincident = spacing < 0.05;
  const coh = new Float64Array(NF / 2 + 1);
  for (let k = 0; k <= NF / 2; k++) {
    const f = Math.max(1, k * sr / NF), kd = 2 * Math.PI * f / C * (m0.ear ? 0.22 : spacing);
    coh[k] = coincident ? 0.55 : Math.max(0, Math.sin(kd) / kd);
  }
  for (const side of ['front', 'back']) {
    // fraction of the source's power going into this side's directions (diffuse-field weighting)
    const sidePow = []; for (let b = 0; b < 7; b++) {
      let sp = 0, n = 0;
      for (const u of FIB) { sp += Math.pow(sourceGain(side, u, b, held, scene.rawRadiation), 2); n++; }
      sidePow.push(sp / n);
    }
    const nm = Math.min(2, mics.length);
    const rg = rng32(777 + (side === 'back' ? 999 : 0));
    const curves = [new Float64Array(NF / 2 + 1), new Float64Array(NF / 2 + 1)], gains = new Array(7);
    const r1 = new Float64Array(NF), i1 = new Float64Array(NF), r2 = new Float64Array(NF), i2 = new Float64Array(NF);
    const o1 = new Float64Array(NF), q1 = new Float64Array(NF);
    for (let fI = 0; fI < nFrames; fI++) {
      const t = (fI * hop + NF / 2) / sr;
      const nRef = C * t / meanFree;
      const ramp = t >= tMix ? 1 : Math.max(0, 1 - Math.pow(1 - scat, nRef)) * 0.9 + 0.1 * Math.min(1, t / tMix) ** 2;
      for (let mi = 0; mi < nm; mi++) {
        const P = mics[mi].ear ? { diffuse: 0.9 } : (PATTERNS[mics[mi].pattern] || PATTERNS.omni);
        for (let b = 0; b < 7; b++) {
          // energy per second 4 pi c / V * exp(-13.8 t / RT) (integrates to Barron's 16 pi / A); per sample / sr
          const e = 4 * Math.PI * C / E.V * Math.exp(-13.82 * t / E.rt[b]) * sidePow[b] * P.diffuse / sr;
          gains[b] = Math.sqrt(e * ramp);
        }
        bandCurve(gains, NF, sr, curves[mi]);
      }
      for (let k = 0; k < NF; k++) { r1[k] = gauss(rg) * win[k]; i1[k] = 0; r2[k] = gauss(rg) * win[k]; i2[k] = 0; }
      fft(r1, i1, false); fft(r2, i2, false);
      for (let mi = 0; mi < nm; mi++) {
        for (let k = 0; k < NF; k++) {
          const kb = k <= NF / 2 ? k : NF - k;
          let a, b2;
          if (mi === 0) { a = r1[k]; b2 = i1[k]; }
          else { const g = coh[kb], h = Math.sqrt(1 - g * g); a = g * r1[k] + h * r2[k]; b2 = g * i1[k] + h * i2[k]; }
          const c = curves[mi][kb]; o1[k] = a * c; q1[k] = b2 * c;
        }
        fft(o1, q1, true);
        const buf = out[side][mi], o = fI * hop;
        for (let i = 0; i < NF; i++) { const k = o + i; if (k < N) buf[k] += o1[i] * win[i]; }
      }
    }
  }
  if (scene.maxDur && rtMax * 1.15 > scene.maxDur) {   // a capped tail fades out over its last 0.5 s instead of stopping
    const nf = Math.min(N, Math.round(0.5 * sr));
    for (const side of ['front', 'back']) for (const ch of out[side]) for (let i = 0; i < nf; i++) ch[N - nf + i] *= 0.5 + 0.5 * Math.cos(Math.PI * i / nf);
  }
  return out;
}

function buildIRsNormalized(scene, sr) {
  const g = micNorm(scene), mics = expandMics(scene.mics);
  let sc = scene;
  // single mic: the room is rendered at the mic and at a twin 30 cm to the side (partially coherent tail), so the
  // reflections arrive in stereo while the direct sound stays centred
  if (mics.length === 1) {
    const m = mics[0];
    sc = Object.assign({}, scene, { mics: { mics: [{ p: m.p, aim: add(m.p, m.axis), pattern: m.pattern }, { p: [m.p[0] + 0.3, m.p[1], m.p[2]], aim: add([m.p[0] + 0.3, m.p[1], m.p[2]], m.axis), pattern: m.pattern }] } });
  }
  const out = buildIRs(sc, sr);
  for (const side of ['front', 'back']) for (const ch of out[side]) for (let i = 0; i < ch.length; i++) ch[i] *= g;
  out.norm = g;
  return out;
}

root.AcousticSpace = { ACOUSTIC_CENTER, DIR: () => DIR, dirInterp, sourceGain, directEQ, designEQ, biquadDb, BANDS, MATERIALS, ROOMS, PATTERNS, REGIONS, MIC_SETUPS, AIR_M, expandMics, placement, directCoefs, buildIRs: buildIRsNormalized, buildIRsRaw: buildIRs, micNorm, scaledSetup, eyring, fft };
})(typeof globalThis !== 'undefined' ? globalThis : this);

// Acoustic — coupled string/body modal guitar engine.
// Runs in an AudioWorklet, on the main thread (ScriptProcessor fallback), or in Node for offline tests.
//
// Each string is a sum of its transverse modes, two per partial (one per polarization). Nothing about a mode's
// decay or pitch is hand-tuned: both come from physics evaluated at that mode's frequency.
//
//   frequency     f_k = k f0 sqrt(1 + B k^2),   B = pi^3 E d_core^4 / (64 T L^2)       (bending stiffness)
//   intrinsic     sigma_int = pi f (Q_air^-1 + Q_ve^-1 + Q_te^-1)                       (Valette & Cuesta)
//   bridge        ds = -(T/L) Y2(w_k)  (2x2, y = along the top, z = into it)            (Gough; Woodhouse)
//                 eig(ds) -> two complex shifts per partial: their real parts are the energy the bridge drains,
//                 their imaginary parts the pitch pull; eigenvectors say how the polarizations mix.
//   body          Y2(w) = sum_k  i w / (m_k (w_k^2 - w^2 + i w w_k / Q_k)) * r_k r_k^T  over body modes.
//
// The same body modes that drain the strings also radiate: the bridge force drives each body mode as a
// resonator, and their velocities are summed with radiation weights into two mic signals.
// A pick or finger loads the string sideways before it slips off; the force the bridge carried during that
// push vanishes at release, which rings the body's air and top modes (the "thump" under every note).

(function (root) {
'use strict';
const TAU = Math.PI * 2;

// ---------------- instrument data ----------------
// strings (low E first): T newtons at standard pitch, mu kg/m, EI N m^2, wound,
//   Woodhouse damping: etaF (string friction), etaB new / used (bending loss; dirt in old windings raises it),
//   etaA (air, per rad/s), EA axial stiffness N
// Steel: D'Addario EJ16 tensions and unit weights; damping and EI from Woodhouse et al. 2012 (80/20 bronze).
// Nylon: D'Addario EJ45 normal tension; damping and inharmonicity from Woodhouse et al. 2012 (Pro Arte).
const PRESETS = {
  dreadnought: {
    name: 'Steel dreadnought', scale: 0.645,
    strings: [
      { T: 111, mu: 10.18e-3, EI: 534e-6, wound: 1, etaF: 5e-5, etaBn: 0.3e-2, etaBu: 3.8e-2, etaA: 1.7, EA: 29000 },
      { T: 129, mu: 6.554e-3, EI: 262e-6, wound: 1, etaF: 11e-5, etaBn: 0.4e-2, etaBu: 2.9e-2, etaA: 1.2, EA: 22700 },
      { T: 133, mu: 3.750e-3, EI: 204e-6, wound: 1, etaF: 9e-5, etaBn: 1.1e-2, etaBu: 4.1e-2, etaA: 1.3, EA: 17100 },
      { T: 134, mu: 2.089e-3, EI: 187e-6, wound: 1, etaF: 11e-5, etaBn: 1.8e-2, etaBu: 6.8e-2, etaA: 1.2, EA: 12300 },
      { T: 104, mu: 1.018e-3, EI: 267e-6, wound: 0, etaF: 6e-5, etaBn: 1.1e-2, etaBu: 1.1e-2, etaA: 1.0, EA: 25900 },
      { T: 104, mu: 0.572e-3, EI: 85e-6, wound: 0, etaF: 7e-5, etaBn: 0.7e-2, etaBu: 0.7e-2, etaA: 2.5, EA: 14600 }],
    damp: { fretted: 0.25 }, polDetune: 0.0016, airScale: 0.75, plainEtaF: 3.6e-4,
    body: {
      // f Hz, Q, effective mass kg normal to the top at the bridge, bridge-motion angle deg, radiation (1 monopole, small for dipoles)
      // Steel-string data: Russell (Hummingbird 103/188/203 Hz), Popp & Rossing (D-28: 102, 193-204 monopoles,
      // 376 dipole, 436 quadrupole); masses from mass-loading studies (Christensen; Iulius), Woodhouse 2004.
      // + share of the mode's motion in the back (0 top .. 1 back) + radiation pattern over the body regions
      modes: [[100, 26, 0.6, 2, 0.4, 0.3, 'A0'], [193, 32, 0.19, 6, 1.0, 0.15, 'T11a'], [204, 34, 0.24, -8, 0.9, 0.35, 'T11b'],
              [228, 40, 0.42, 14, 0.5, 0.8, 'back'], [292, 34, 0.7, 28, 0.55, 0.2, 'xdip'], [376, 36, 0.6, 32, 0.5, 0.15, 'ldip'],
              [436, 36, 0.8, -30, 0.45, 0.2, 'quad']],
      // above ~480 Hz: statistical modes (Woodhouse): Rayleigh spacing, uniform Q, log-normal masses
      hf: { f0: 480, f1: 9500, spacing: 38, qlo: 30, qhi: 80, mMed: 2.4, mSpread: 0.9, angSd: 30, seed: 3 },
      radFc: 250
    },
    radHP: 88, air: 11000, out: 9.0, lonQ: 350, lonGain: 0.05
  },
  parlor: {
    name: 'Steel parlor', scale: 0.62,
    strings: [
      { T: 103, mu: 10.18e-3, EI: 534e-6, wound: 1, etaF: 5e-5, etaBn: 0.3e-2, etaBu: 3.8e-2, etaA: 1.7, EA: 29000 },
      { T: 119, mu: 6.554e-3, EI: 262e-6, wound: 1, etaF: 11e-5, etaBn: 0.4e-2, etaBu: 2.9e-2, etaA: 1.2, EA: 22700 },
      { T: 123, mu: 3.750e-3, EI: 204e-6, wound: 1, etaF: 9e-5, etaBn: 1.1e-2, etaBu: 4.1e-2, etaA: 1.3, EA: 17100 },
      { T: 124, mu: 2.089e-3, EI: 187e-6, wound: 1, etaF: 11e-5, etaBn: 1.8e-2, etaBu: 6.8e-2, etaA: 1.2, EA: 12300 },
      { T: 96, mu: 1.018e-3, EI: 267e-6, wound: 0, etaF: 6e-5, etaBn: 1.1e-2, etaBu: 1.1e-2, etaA: 1.0, EA: 25900 },
      { T: 96, mu: 0.572e-3, EI: 85e-6, wound: 0, etaF: 7e-5, etaBn: 0.7e-2, etaBu: 0.7e-2, etaA: 2.5, EA: 14600 }],
    damp: { fretted: 0.25 }, polDetune: 0.0016, airScale: 0.75, plainEtaF: 3.6e-4,
    body: {
      modes: [[118, 22, 0.5, 2, 0.45, 0.3, 'A0'], [214, 30, 0.17, 6, 1.0, 0.15, 'T11a'], [230, 32, 0.22, -8, 0.9, 0.35, 'T11b'],
              [262, 38, 0.38, 14, 0.5, 0.8, 'back'], [330, 34, 0.6, 28, 0.55, 0.2, 'xdip'], [415, 36, 0.55, 32, 0.5, 0.15, 'ldip'],
              [480, 36, 0.7, -30, 0.45, 0.2, 'quad']],
      hf: { f0: 520, f1: 9500, spacing: 44, qlo: 30, qhi: 80, mMed: 2.2, mSpread: 0.9, angSd: 30, seed: 5 },
      radFc: 290
    },
    radHP: 108, air: 11000, out: 10.0, lonQ: 350, lonGain: 0.05
  },
  classical: {
    name: 'Nylon classical', scale: 0.65,
    strings: [
      { T: 63.1, mu: 5.50e-3, EI: 52e-6, wound: 1, etaF: 2e-5, etaBn: 2.0e-2, etaBu: 3.0e-2, etaA: 1.2, EA: 1500 },
      { T: 70.7, mu: 3.46e-3, EI: 39e-6, wound: 1, etaF: 7e-5, etaBn: 2.5e-2, etaBu: 3.5e-2, etaA: 0.9, EA: 1200 },
      { T: 69.4, mu: 1.91e-3, EI: 51e-6, wound: 1, etaF: 5e-5, etaBn: 2.0e-2, etaBu: 3.0e-2, etaA: 1.2, EA: 1000 },
      { T: 52.9, mu: 0.82e-3, EI: 280e-6, wound: 0, etaF: 14e-5, etaBn: 2.0e-2, etaBu: 2.4e-2, etaA: 1.7, EA: 9500 },
      { T: 53.5, mu: 0.52e-3, EI: 159e-6, wound: 0, etaF: 40e-5, etaBn: 2.0e-2, etaBu: 2.4e-2, etaA: 1.2, EA: 6900 },
      { T: 72.2, mu: 0.39e-3, EI: 131e-6, wound: 0, etaF: 40e-5, etaBn: 2.4e-2, etaBu: 2.8e-2, etaA: 1.5, EA: 5700 }],
    damp: { fretted: 0.25 }, polDetune: 0.002, airScale: 0.6, plainEtaF: 0,
    body: {
      // Woodhouse 2004 classical guitar fit: 91 Hz Q25, 205 Hz Q47, 225 Hz Q59; masses from his admittance peaks
      modes: [[91, 25, 0.6, 2, 0.45, 0.3, 'A0'], [205, 45, 0.13, 6, 1.0, 0.15, 'T11a'], [225, 55, 0.38, -10, 0.8, 0.7, 'back'],
              [280, 25, 0.6, 30, 0.55, 0.2, 'xdip'], [420, 40, 1.0, -28, 0.45, 0.15, 'ldip']],
      hf: { f0: 470, f1: 8500, spacing: 38, qlo: 30, qhi: 80, mMed: 2.8, mSpread: 0.9, angSd: 30, seed: 7 },
      radFc: 250
    },
    radHP: 85, air: 10000, out: 14.0, lonQ: 120, lonGain: 0.02
  }
};
const STD = [40, 45, 50, 55, 59, 64];

// ---------------- picks ----------------
// A flat pick is a short cantilever held between thumb and index finger. Per pick: Young's modulus E (Pa), density
// (kg/m3), loss factor eta, friction against the string mu, thickness t, effective width near the tip w, radius of
// the edge the string slides over (standard picks are cut square and polished, ~0.15 mm whatever their thickness;
// bevelled picks are rounder), and how much tip sticks out relative to normal.
// Values: manufacturers' thicknesses; polymer data sheets (POM/Delrin, PA6/nylon, celluloid, PEI/Ultem); bone and
// cupronickel handbooks; friction from polymer-on-steel tables. Felt bends little and instead compresses: it is given a
// soft contact (minimum release time and contact width) and no click.
const PICKS = {
  nylon46:  { name: 'Nylon .46 (thin)',            E: 2.4e9, rho: 1140, eta: 0.035, mu: 0.32, t: 0.46e-3, w: 7e-3, edge: 0.15e-3, scrape: 1.0 },
  cell71:   { name: 'Celluloid .71 (medium)',      E: 2.0e9, rho: 1350, eta: 0.030, mu: 0.35, t: 0.71e-3, w: 8e-3, edge: 0.15e-3, scrape: 1.0 },
  delrin100:{ name: 'Delrin 1.0 (Tortex-style)',   E: 2.9e9, rho: 1410, eta: 0.012, mu: 0.20, t: 1.00e-3, w: 8e-3, edge: 0.15e-3, scrape: 0.7 },
  delrin150:{ name: 'Delrin 1.5, bevelled',        E: 2.9e9, rho: 1410, eta: 0.012, mu: 0.20, t: 1.50e-3, w: 8e-3, edge: 0.30e-3, scrape: 0.6 },
  ultem150: { name: 'Ultem 1.5 (heavy)',           E: 3.3e9, rho: 1270, eta: 0.006, mu: 0.28, t: 1.50e-3, w: 8e-3, edge: 0.18e-3, scrape: 0.8 },
  jazz3:    { name: 'Nylon 1.38, small sharp tip', E: 2.4e9, rho: 1140, eta: 0.035, mu: 0.32, t: 1.38e-3, w: 5e-3, edge: 0.18e-3, scrape: 1.0, ell: 0.75 },
  bone300:  { name: 'Bone 3 mm, bevelled',         E: 15e9,  rho: 1900, eta: 0.010, mu: 0.25, t: 3.00e-3, w: 9e-3, edge: 0.50e-3, scrape: 0.6 },
  coin:     { name: 'Coin (milled edge)',          E: 110e9, rho: 8900, eta: 0.002, mu: 0.40, t: 1.40e-3, w: 9e-3, edge: 0.15e-3, scrape: 3.0 },
  leather:  { name: 'Leather 2 mm',                E: 2.5e8, rho: 900,  eta: 0.150, mu: 0.50, t: 2.00e-3, w: 9e-3, edge: 0.80e-3, scrape: 0.2, Es: 4e7 },
  rubber:   { name: 'Rubber 2.5 mm (soft)',        E: 2.0e7, rho: 1150, eta: 0.200, mu: 0.80, t: 2.50e-3, w: 9e-3, edge: 0.80e-3, scrape: 0.1, Es: 3.6e6 },
  felt:     { name: 'Felt 3 mm',                   E: 6e7,   rho: 400,  eta: 0.300, mu: 0.60, t: 3.00e-3, w: 10e-3, edge: 1.50e-3, scrape: 0, Es: 1e6 }
};
// Surface hardness: the tip's surface modulus Es (Pa; defaults to E for solid plastics, bone and metal). Shore A
// (soft) via Gent's relation, Shore D (hard plastics) from tabulated conversions; above Shore D ~90 the tip is as hard
// as the material's bulk stiffness.
const SHORE_D = [[40, 3e7], [50, 9e7], [60, 2.5e8], [70, 6e8], [80, 1.5e9], [85, 2.4e9], [90, 3.8e9]];
function shoreToEs(scale, h) {
  if (scale === 'A') return 1e6 * 0.0981 * (56 + 7.62336 * h) / (0.137505 * (254 - 2.54 * h));
  for (let i = 1; i < SHORE_D.length; i++) if (h <= SHORE_D[i][0]) {
    const [h0, e0] = SHORE_D[i - 1], [h1, e1] = SHORE_D[i], t = Math.max(0, (h - h0) / (h1 - h0));
    return Math.exp(Math.log(e0) + t * (Math.log(e1) - Math.log(e0)));
  }
  return SHORE_D[SHORE_D.length - 1][1];
}
function esToShore(Es) {
  if (Es > 4e9) return 'harder than Shore D 90';
  if (Es >= 3e7) { let lo = 40, hi = 95; for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (shoreToEs('D', m) < Es) lo = m; else hi = m; } return 'Shore D ' + Math.round(lo); }
  let lo = 0, hi = 99; for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (shoreToEs('A', m) < Es) lo = m; else hi = m; }
  return 'Shore A ' + Math.round(lo);
}
// Pitch of the outer winding (wrap-wire diameter), m, strings low E..G; plain strings have none. Steel: phosphor-bronze
// 12-53 set; nylon: silver-plated copper basses (finer wire, higher squeak).
const WIND_PITCH = { steel: [0.36e-3, 0.30e-3, 0.24e-3, 0.18e-3, 0, 0], nylon: [0.16e-3, 0.14e-3, 0.12e-3, 0, 0, 0] };
let TR_GAIN = 1;
// Finger-contact constants, fitted to 111 slides recorded in GuitarSet (Xi et al. 2018; proto/gs_squeak.py,
// test/gs_model_slides.js): with these the finger sound matches the real one within 1.7 dB rms across 4-12.5 kHz,
// at the same level (-21 dB re the note) and with the same fixed colour (centroid ~6 kHz whatever the hand speed).
// delta: contact distance from the stopping fret (m); skinHz: how fast the skin follows the corrugation;
// axSide: share of the ridges' catching force felt sideways; bump: fret-crossing knock (N); ridgeHz: ridge resonance.
const FINGER = { delta: 0.0015, skinHz: 4000, axSide: 1.5, bump: 0.004, ridgeHz: 1400 };
// the axial path (string's longitudinal modes) is kept small: below 4 kHz the recordings can't constrain it, and a
// strong one gives the boxy ~1 kHz zip that real slides don't have; the contact's own radiation carries the top octave
let FRIC_GAIN = 0.03, FRIC_AIR = 0.02, FRIC_NORMAL = 1.2, FRIC_MU = [0.56, 0.5, 0.03, 1.0];   // static, kinetic, Stribeck speed (m/s), skin damping ratio   // axial force into the string; share heard straight from the fingertip
const GRIPS = { tight: 3.5e-3, normal: 5e-3, loose: 7.5e-3 };   // exposed tip length beyond the fingers

// Quasi-static release: the string (lateral stiffness Ks = T L / (x (L - x))) pushes on the pick face; the pick bends
// (tip stiffness Kp = 3 E I / l^3, end slope 1.5 delta / l), tilting its face. With the player's attack angle psi0 and
// friction angle atan(mu), the string is pushed at alpha = psi0 + phi - atan(mu) from the stroke direction and slides
// toward the tip; it is released when it reaches the tip, which dips D0 past the string and rises along the stroke at
// the escape angle beta. Release time = edge radius / slip speed (stroke speed + the bent pick's recoil).
function pickModel(pk, T, L, xp, vel, angleDeg, grip, EsOverride) {
  const Ks = T * L / (xp * (L - xp));
  const ell = (GRIPS[grip] || GRIPS.normal) * (pk.ell || 1);
  const I = pk.w * pk.t ** 3 / 12, Kp = 3 * pk.E * I / ell ** 3;
  const D0 = (0.22 + 0.6 * vel) * 1e-3, beta = 8 * Math.PI / 180, psi0 = (angleDeg ?? 20) * Math.PI / 180, phiF = Math.atan(pk.mu);
  let d = 0.002, delta = 0, phi = 0, alpha = 0;
  for (let it = 0; it < 40; it++) {
    delta = Ks * d / Kp;
    phi = Math.min(0.75, 1.5 * delta / ell);
    alpha = Math.max(0.06, psi0 + phi - phiF);
    d = 0.5 * d + 0.5 * D0 / (Math.sin(alpha) + Math.cos(alpha) * Math.tan(beta));
  }
  const fp = 0.5596 * Math.sqrt(pk.E * pk.t * pk.t / (12 * pk.rho)) / (ell * ell);
  // recoil of the bent pick is along the stroke; only its component along the face (sin of the face tilt) speeds the slip
  const v = 0.4 + 1.8 * vel, vSnap = 0.5 * delta * 2 * Math.PI * fp * Math.sin(psi0 + phi);
  // Hertz contact between the string (radius ~0.2 mm) and the edge, crossed cylinders ~ a sphere of radius sqrt(r R):
  // the string presses a dent of depth dc = (9 F^2 / (16 R E*^2))^(1/3) into the tip. A soft tip (rubber, felt) takes
  // up part of the pick's travel in the dent (less string displacement), lets go over the time it takes the dent to
  // unload (longer, gentler release) and touches a wider stretch of string (fewer high harmonics). Hard tips: microns.
  const Es = EsOverride || pk.Es || pk.E, Estar = Es / (1 - 0.45 * 0.45);
  const R = Math.sqrt(2e-4 * pk.edge), F = Ks * d;
  const dc = Math.min(0.6 * pk.t, Math.cbrt(9 * F * F / (16 * R * Estar * Estar)));
  const aC = Math.sqrt(R * dc);
  d = Math.max(0.25 * d, d - dc);
  const tau = (pk.edge + dc) / (v + vSnap), width = 2 * pk.edge + 2 * aC + 2 * dc;
  const area = pk.w * ell, hard = Math.min(1, Math.sqrt(Es / 1e9));
  return { d, alpha, tau, width, fp, delta, Ks, Kp, dc, Es,
    click: Es < 5e8 ? 0 : delta * fp * fp * area, decay: 1 / (Math.PI * fp * pk.eta), scrape: pk.mu * pk.scrape * hard, hard, hold: d / v };
}
const PICK_REF = { type: 'cell71', angle: 20, grip: 'normal' };

function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function gaussFrom(rng) { return (rng() + rng() + rng() + rng() - 2) * 1.2247; }
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---------------- body ----------------
// ---------------- construction & contact ----------------
// Wood data (12% MC): density kg/m3, E along grain GPa, E across grain GPa, Q along grain, Q across grain.
// Wikipedia/USDA Wood Handbook moduli; damping from Bremaud et al. 2012, Yoshikawa, Haines (via Richardson),
// Stephens 2015. Reference build: Sitka spruce top, Indian rosewood back, thin nitro finish, standard X bracing.
const WOODS = {
  top: {
    sitka:      { name: 'Sitka spruce', rho: 425, E: 11.0, ER: 0.86, QL: 150, QR: 47 },
    adirondack: { name: 'Adirondack spruce', rho: 435, E: 10.8, ER: 0.86, QL: 150, QR: 47 },
    engelmann:  { name: 'Engelmann spruce', rho: 385, E: 9.4, ER: 1.20, QL: 150, QR: 47 },
    european:   { name: 'European spruce', rho: 405, E: 9.7, ER: 0.70, QL: 119, QR: 40 },
    cedar:      { name: 'Western red cedar', rho: 370, E: 7.7, ER: 0.62, QL: 139, QR: 45 },
    redwood:    { name: 'Redwood', rho: 415, E: 8.4, ER: 0.73, QL: 135, QR: 44 },
    mahogany:   { name: 'Mahogany top', rho: 590, E: 10.1, ER: 1.08, QL: 156, QR: 60 },
    koa:        { name: 'Koa top', rho: 610, E: 10.4, ER: 1.10, QL: 140, QR: 58 }
  },
  back: {
    indian:    { name: 'Indian rosewood', rho: 830, E: 11.5, ER: 2.4, QL: 137, QR: 90 },
    brazilian: { name: 'Brazilian rosewood', rho: 835, E: 13.9, ER: 2.8, QL: 170, QR: 100 },
    mahogany:  { name: 'Mahogany', rho: 590, E: 10.1, ER: 1.08, QL: 156, QR: 60 },
    sapele:    { name: 'Sapele', rho: 670, E: 12.0, ER: 1.25, QL: 120, QR: 55 },
    maple:     { name: 'Maple', rho: 705, E: 12.6, ER: 1.66, QL: 75, QR: 40 },
    koa:       { name: 'Koa', rho: 610, E: 10.4, ER: 1.10, QL: 140, QR: 58 },
    walnut:    { name: 'Walnut', rho: 610, E: 11.6, ER: 1.23, QL: 125, QR: 55 },
    cocobolo:  { name: 'Cocobolo', rho: 1095, E: 18.7, ER: 3.0, QL: 116, QR: 80 }
  }
};
// How a wood changes a plate depends on how it is thicknessed: a luthier thins each top to the same stiffness
// (h ~ E^-1/3, so mass ~ rho E^-1/3 changes, frequency barely), a factory keeps thickness (stiffness ~ E, mass ~ rho).
// In a steel-string top roughly half the low-mode stiffness is in the braces; the plate is ~3/4 of the moving mass.
function plateFactors(w, ref, style) {
  const re = w.E / ref.E, rr = w.rho / ref.rho, rER = w.ER / ref.ER;
  const h = style === 'factory' ? 1 : Math.pow(re, -1 / 3);
  const Kp = re * h * h * h, Mp = rr * h, KR = rER * h * h * h;
  return {
    low: { K: 0.5 + 0.5 * Kp, M: 0.25 + 0.75 * Mp },
    hf: { K: (0.35 + 0.65 * Kp) * Math.pow(KR / Math.max(1e-3, Kp), 0.22), M: 0.15 + 0.85 * Mp },
    lossL: 1 / w.QL - 1 / ref.QL, lossR: 1 / w.QR - 1 / ref.QR
  };
}
function constructionFactors(b) {
  const style = b.style === 'factory' ? 'factory' : 'luthier';
  const tw = WOODS.top[b.top] || WOODS.top.sitka, bw = WOODS.back[b.back] || WOODS.back.indian;
  const T = plateFactors(tw, WOODS.top.sitka, style);
  const Bk = plateFactors(bw, WOODS.back.indian, style);
  if (style === 'luthier') {
    // Carcagno et al. 2018: with the back thicknessed to compensate, back modes moved by only a few percent
    const cr = Math.sqrt(bw.E / bw.rho) / Math.sqrt(WOODS.back.indian.E / WOODS.back.indian.rho);
    const fb = 1 + Math.max(-0.02, Math.min(0.02, (cr - 1) * 0.5));
    Bk.low = { K: fb * fb, M: 1 }; Bk.hf = { K: fb * fb, M: 1 };
  }
  const hold = HOLDS[b.hold] || HOLDS.seated;
  // finish (Stephens 2015, thin nitro on Sitka): mass +7%, Q -7% low modes, -30% cross-grain modes;
  // values below are relative to the reference thin nitro. Thick poly ~2x the film: about twice the effect.
  const fin = b.finish === 'poly' ? { M: 1.07, qLow: 0.92, qHf: 0.7 } : b.finish === 'none' ? { M: 0.935, qLow: 1.07, qHf: 1.35 } : { M: 1, qLow: 1, qHf: 1 };
  // bracing (no published measurements; luthier lore, kept small): scalloping lowers stiffness of the low modes
  const br = b.bracing === 'scalloped' ? { K: 0.9, M: 0.98 } : b.bracing === 'forward' ? { K: 0.94, M: 1 } : { K: 1, M: 1 };
  return {
    hold,
    // multipliers for one mode, given its back share p, a 0..1 "high frequency / cross-grain" weight, and low/stat
    mode(p, hf, isLow) {
      const tL = isLow ? T.low : { K: T.low.K * (1 - hf) + T.hf.K * hf, M: T.low.M * (1 - hf) + T.hf.M * hf };
      const bL = isLow ? Bk.low : { K: Bk.low.K * (1 - hf) + Bk.hf.K * hf, M: Bk.low.M * (1 - hf) + Bk.hf.M * hf };
      const topK = tL.K * (isLow || hf < 0.5 ? br.K : 1), topM = tL.M * fin.M * br.M;
      const K = Math.pow(topK, 1 - p) * Math.pow(bL.K, p), M = Math.pow(topM, 1 - p) * Math.pow(bL.M, p);
      // wood loss is ~20-30% of a mode's total loss: add the change in the wood's own loss (along grain for low
      // modes, across grain as frequency rises)
      const dTop = T.lossL * (1 - hf) + T.lossR * hf, dBack = Bk.lossL * (1 - hf) + Bk.lossR * hf;
      const dq = (1 - p) * dTop * 0.3 + p * dBack * 0.3;
      const qFin = (1 - p) * (fin.qLow * (1 - hf) + fin.qHf * hf) + p;
      return { f: Math.sqrt(K / M), m: M, dq, qMul: qFin, rad: Math.pow(1 / M, isLow ? 1 : 0.5) };
    }
  };
}

// Player contact (Le Carrou, Pate & Chomette 2019: damping always rises, frequencies move < 2-5%; Woodhouse 2004:
// low-mode damping depends strongly on how the guitar is held, little above ~300 Hz). Back-dominated modes take the
// most: torso against the back roughly halves their Q; A0 and T(1,1) gain ~20-30% damping.
const HOLDS = {
  stand:  { name: 'On a stand', back: 0, top: 0, fshift: 0 },
  seated: { name: 'Held, seated', back: 0.03, top: 0.002, fshift: -0.012 },
  firm:   { name: 'Hugged close', back: 0.05, top: 0.004, fshift: -0.02 }
};

// Region patterns of the low modes over [hole, bridge, bass, treble, tail, upper, back] (volume-velocity shares)
const REGION_PATTERNS = {
  A0:   [0.55, 0.10, 0.10, 0.10, 0.05, 0.02, 0.08],   // air pumping through the soundhole, top and back breathing in phase
  T11a: [-0.25, 0.30, 0.25, 0.25, 0.15, 0.05, -0.10], // top monopole, soundhole air out of phase
  T11b: [0.15, 0.30, 0.20, 0.20, 0.12, 0.03, -0.35],  // top monopole coupled to the back
  back: [0.10, -0.08, -0.06, -0.06, -0.04, 0.0, 0.80], // back plate monopole
  xdip: [0.0, 0.0, 0.45, -0.45, 0.0, 0.0, 0.05],       // cross dipole: bass vs treble halves
  ldip: [-0.15, 0.20, 0.10, 0.10, 0.35, -0.30, 0.0],   // long dipole: below vs above the bridge
  quad: [0.0, 0.0, 0.30, -0.30, -0.20, 0.20, 0.0]
};
const NREG = 7, REG_BACK = 6;

class Body {
  constructor(spec, sr, sizeScale, eco, build) {
    const rng = makeRng(spec.hf.seed || 1);
    const K = constructionFactors(build || {});
    const f = [], Q = [], m = [], th = [], rad = [], pb = [], pat = [];
    for (const md of spec.modes) {
      f.push(md[0] * sizeScale); Q.push(md[1]); m.push(md[2]); th.push(md[3] * Math.PI / 180); rad.push(md[4]);
      pb.push(md[5] ?? 0.2); pat.push(REGION_PATTERNS[md[6]] || REGION_PATTERNS.T11a);
    }
    const nLow = f.length;
    const H = spec.hf;
    // Rayleigh-distributed spacings with mean H.spacing (Woodhouse's statistical high-frequency body)
    let fr = H.f0;
    const region = [];
    while (fr < H.f1) {
      const g1 = gaussFrom(rng), g2 = gaussFrom(rng);
      fr += H.spacing * (2 / Math.PI) * Math.sqrt(g1 * g1 + g2 * g2) * 1.0;
      f.push(fr * sizeScale);
      Q.push(H.qlo + (H.qhi - H.qlo) * rng());
      m.push(Math.min(14, Math.max(0.15, H.mMed * Math.exp(gaussFrom(rng) * H.mSpread))));
      th.push(gaussFrom(rng) * H.angSd * Math.PI / 180);
      // radiation efficiency of plate modes rises with frequency (toward coincidence)
      rad.push((rng() < 0.5 ? -1 : 1) * (0.8 + 0.4 * rng()) * Math.pow(fr / 500, H.radTilt ?? 0.35));
      // where the mode mostly lives: back plate for some, otherwise one region of the top
      const back = rng() < 0.3;
      pb.push(back ? 0.6 + 0.4 * rng() : 0.25 * rng());
      region.push(back ? REG_BACK : 1 + Math.floor(rng() * 5));
    }
    const n = f.length;
    // construction (woods, bracing, finish) and the player's contact reshape every mode by its top/back share
    for (let i = 0; i < n; i++) {
      const p = pb[i], hf = Math.min(1, Math.max(0, (f[i] - 400) / 3000));
      const F = K.mode(p, hf, i < nLow);
      f[i] *= F.f;
      m[i] *= F.m;
      // loss factors add: 1/Q = 1/Q0 (scaled by finish) + change in wood loss + the player's contact
      let invQ = 1 / (Q[i] * F.qMul) + F.dq + (K.hold.back * p + K.hold.top * (1 - p)) * (i < nLow ? 1 : 1 - 0.5 * hf);
      Q[i] = 1 / Math.max(1 / 400, invQ);
      f[i] *= 1 + K.hold.fshift * p;
      rad[i] *= F.rad;
    }
    this.n = n; this.nLow = nLow;
    this.f = Float64Array.from(f); this.Q = Float64Array.from(Q); this.m = Float64Array.from(m);
    this.cz = Float64Array.from(th.map(Math.cos)); this.sy = Float64Array.from(th.map(Math.sin));
    this.K = K;
    // radiating bank: every mode below 1.5 kHz, every 2nd to 4 kHz, every 4th above (each stands in for the skipped)
    const keep = [], stride = [];
    for (let i = 0; i < n; i++) {
      const st = this.f[i] < 1500 ? 1 : this.f[i] < 4000 ? (eco ? 3 : 2) : (eco ? 8 : 4);
      if (i < nLow || (i - nLow) % st === 0) { keep.push(i); stride.push(i < nLow ? 1 : st); }
    }
    const nr = keep.length;
    this.nr = nr;
    this.b0 = new Float64Array(nr); this.a1 = new Float64Array(nr); this.a2 = new Float64Array(nr);
    this.z1 = new Float64Array(nr); this.z2 = new Float64Array(nr);
    this.lowW = new Float64Array(nLow * NREG);      // region weights of the low modes
    this.hw = new Float64Array(nr); this.hreg = new Int32Array(nr);
    for (let q = 0; q < nr; q++) {
      const i = keep[q];
      const w = TAU * Math.min(this.f[i], sr * 0.45) / sr;
      const al = Math.sin(w) / (2 * this.Q[i]), a0 = 1 + al;
      this.b0[q] = al / a0; this.a1[q] = -2 * Math.cos(w) / a0; this.a2[q] = (1 - al) / a0;
      // normalized bandpass -> modal velocity per unit generalized force: x Q/(m w)
      const vel = this.Q[i] / (this.m[i] * TAU * this.f[i]) * Math.sqrt(stride[q]) * (stride[q] > 1 ? 1.2 : 1);
      const r = rad[i] * this.cz[i] * vel;
      if (i < nLow) for (let k = 0; k < NREG; k++) this.lowW[i * NREG + k] = r * pat[i][k] * 1.6;
      else { this.hw[q] = r; this.hreg[q] = region[i - nLow]; }
    }
    // force projection per radiating mode: generalized force = Fz cos(th) + Fy sin(th)
    this.pz = new Float64Array(nr); this.py = new Float64Array(nr);
    for (let q = 0; q < nr; q++) { this.pz[q] = this.cz[keep[q]]; this.py[q] = this.sy[keep[q]]; }
    // first-order radiation highpass (Woodhouse: R = (i w/wc)/(1 + i w/wc)), applied per region
    this.radC = Math.exp(-TAU * (spec.radFc || 250) / sr);
    this.xz1 = 0; this.xz2 = 0; this.xy1 = 0; this.xy2 = 0;
  }
  // 2x2 bridge admittance at angular frequency w. Returns [yyRe,yyIm, yzRe,yzIm, zzRe,zzIm]
  Y(w, out) {
    let yyR = 0, yyI = 0, yzR = 0, yzI = 0, zzR = 0, zzI = 0;
    const w2 = w * w;
    for (let k = 0; k < this.n; k++) {
      const wk = TAU * this.f[k];
      const re = this.m[k] * (wk * wk - w2), im = this.m[k] * w * wk / this.Q[k];
      const den = re * re + im * im;
      const yr = (w * im) / den, yi = (w * re) / den;
      const c = this.cz[k], sn = this.sy[k];
      zzR += yr * c * c; zzI += yi * c * c;
      yyR += yr * sn * sn; yyI += yi * sn * sn;
      yzR += yr * sn * c; yzI += yi * sn * c;
    }
    out[0] = yyR; out[1] = yyI; out[2] = yzR; out[3] = yzI; out[4] = zzR; out[5] = zzI;
    return out;
  }
  reset() { this.z1.fill(0); this.z2.fill(0); this.xz1 = this.xz2 = this.xy1 = this.xy2 = 0; }
}

// ---------------- string voice: a set of modal components ----------------
const MAXC = 2 * 200;
class Voice {
  constructor() {
    this.n = 0;
    this.k = new Int32Array(MAXC);          // partial number
    this.w = new Float64Array(MAXC);         // rad/s
    this.sig = new Float64Array(MAXC);       // decay rate 1/s (positive)
    this.vy = new Float64Array(MAXC); this.vz = new Float64Array(MAXC); // real eigenvector
    this.c1 = new Float64Array(MAXC); this.c2 = new Float64Array(MAXC);
    this.y1 = new Float64Array(MAXC); this.y2 = new Float64Array(MAXC);
    this.wy = new Float64Array(MAXC); this.wz = new Float64Array(MAXC); // bridge force per unit modal disp.
    this.gin = new Float64Array(MAXC);       // sympathetic input gain
    this.single = new Uint8Array(MAXC);      // 1 = one component stands for both polarizations
    this.act = new Int32Array(MAXC); this.nact = 0;
    this.L = 0.645; this.T = 100; this.EA = 1e4; this.midi = 40;
    this.extra = 0; this.extraTarget = 0; this.extraRate = 0; // added damping (mute, palm) in 1/s at 1 kHz units
    this.detune = 0; this.appliedDetune = 0; this.appliedExtra = -1;
    this.energy = 0;
    this.live = false;
  }
}

class GString {
  constructor(idx) {
    this.idx = idx;
    this.voices = [new Voice(), new Voice(), new Voice()];
    this.cur = 0;
    this.open = STD[idx]; this.midi = STD[idx]; this.fret = 0;
    this.releaseAt = -1;
    this.env = 0;
    this.out = 0;
    this.lastU = 0;
    // longitudinal modes: f_Ln = n/(2L) sqrt(EA/mu); driven by tension fluctuations
    this.lonN = 0; this.lonC1 = new Float64Array(4); this.lonC2 = new Float64Array(4);
    this.lonY1 = new Float64Array(4); this.lonY2 = new Float64Array(4); this.lonG = 0;
    this.lonIn = new Float64Array(4); this.lonT = 100; this.lonEA = 1e4;
    this.f2lp = 0;
    this.ownRing = new Float64Array(128);
  }
  get v() { return this.voices[this.cur]; }
}

class GuitarEngine {
  constructor(sr) {
    this.sr = sr;
    this.rng = makeRng(12345);
    this.strings = []; for (let i = 0; i < 6; i++) this.strings.push(new GString(i));
    this.clock = 0;
    this.queue = [];
    this.params = {
      preset: 'dreadnought', tuning: STD.slice(), capo: 0, brightness: 0.55, body: 1.0, bodySize: 1.0,
      sympathetic: 0.5, noise: 0.5, width: 1.0, gain: 1.0, override: null, quality: 'high',
      build: { top: 'sitka', back: 'indian', bracing: 'standard', finish: 'nitro', hold: 'seated', style: 'luthier' },
      scene: { mics: 'fret12', hold: 'seated' },
      pick: { type: 'cell71', angle: 20, grip: 'normal' },
      cpu: 'light',                  // 'light' | 'full' (detailed finger contact; the app also uses it for the reverb)
      fingerAmt: 1, fingerPress: 1   // finger-on-string sound: level (1 = as measured in real recordings), pressure
    };
    this.bend = 0; this.bendTarget = 0;
    this.RING = 16384; this.RMASK = this.RING - 1;
    this.bodyIn = new Float64Array(this.RING);    // extra force into the body (pick noise etc.)
    this.dirL = new Float64Array(this.RING); this.dirR = new Float64Array(this.RING);
    this.lonExt = [0, 1, 2, 3, 4, 5].map(() => new Float64Array(this.RING));  // axial friction force on each string
    this.trExt = [0, 1, 2, 3, 4, 5].map(() => new Float64Array(this.RING));   // transverse friction force at the finger
    this.trDelta = [0.004, 0.004, 0.004, 0.004, 0.004, 0.004];   // finger contact: distance from the stopping point, m
    this.trOn = [false, false, false, false, false, false]; this.W = new Float64Array(4096);
    this.staticZ = 0; this.staticY = 0;           // released pick load (decays slowly)
    this.radL = this.radR = this.radXL = this.radXR = 0;
    this.yTmp = new Float64Array(6);
    this.blockCount = 0;
    this.dcL = 0; this.dcR = 0; this.dcxL = 0; this.dcxR = 0;
    this.airL = 0; this.airR = 0;
    this.rh = new Float64Array(8);
    this.cplLP = 0; this.cplHP = 0; this.lastF = 0;
    this.cplRing = new Float64Array(128); this.U = new Float64Array(64);
    this.RL = 2048; this.regRing = new Float64Array(7 * this.RL); this.regW = 0;
    this.regS = new Float64Array(7); this.regHP = new Float64Array(7); this.regX = new Float64Array(7);
    this.mD = new Float64Array(14); this.mG = new Float64Array(14); this.mN = new Float64Array(14); this.mS = new Float64Array(14);
    this.mC = new Float64Array(14); this.mI = new Float64Array(14); this.mLP = new Float64Array(14); this.nm = 1;
    this.rhF = new Float64Array(8); this.feedF = 0; this.feedB = 0; this.sceneDirty = true;
    this.eqC = new Float64Array(2 * 7 * 5); this.eqZ = new Float64Array(2 * 7 * 2); this.eqOn = false; // far-field directivity EQ per mic
    this.FY = []; this.FZ = []; for (let j = 0; j < 6; j++) { this.FY.push(new Float64Array(64)); this.FZ.push(new Float64Array(64)); }
    this.setPreset('dreadnought');
  }

  // ---------- parameters ----------
  setParams(p) {
    let rebuild = false, retune = false;
    for (const k in p) {
      if (k === 'preset' || k === 'bodySize' || k === 'override' || k === 'quality' || k === 'build') rebuild = true;
      if (k === 'scene' || k === 'build') this.sceneDirty = true;
      if (k === 'tuning' || k === 'capo' || k === 'brightness') retune = true;
      this.params[k] = p[k];
    }
    if (rebuild) this.setPreset(this.params.preset);
    else if (retune) this.retuneAll();
  }
  setPreset(name) {
    const base = PRESETS[name] || PRESETS.dreadnought;
    this.params.preset = PRESETS[name] ? name : 'dreadnought';
    const ov = this.params.override || {};
    this.P = Object.assign({}, base, ov, { body: Object.assign({}, base.body, ov.body || {}), damp: Object.assign({}, base.damp, ov.damp || {}) });
    if (ov.body && ov.body.hf) this.P.body.hf = Object.assign({}, base.body.hf, ov.body.hf);
    this.body = new Body(this.P.body, this.sr, 1 / Math.max(0.7, Math.min(1.4, this.params.bodySize)), this.params.quality === 'eco', this.params.build);
    const sr = this.sr;
    { const w = TAU * this.P.radHP / sr, q = 0.75, al = Math.sin(w) / (2 * q), a0 = 1 + al, cw = Math.cos(w);
      this.rhb0 = (1 + cw) / 2 / a0; this.rhb1 = -(1 + cw) / a0; this.rhb2 = this.rhb0; this.rha1 = -2 * cw / a0; this.rha2 = (1 - al) / a0; }
    this.airC = Math.exp(-TAU * this.P.air / sr);
    this.Ybuf = new Float64Array(6);
    this.modeCache = new Map();
    this.retuneAll();
  }
  retuneAll() {
    const tun = this.params.tuning, capo = this.params.capo | 0;
    for (let i = 0; i < 6; i++) {
      const s = this.strings[i];
      s.open = tun[i] + capo;
      if (!s.v.live) { s.midi = s.open; s.fret = 0; this.loadModes(s.v, i, s.open); }
    }
  }

  // Physical string data for string i at its current open pitch (tension follows the tuning).
  stringPhys(i) {
    const P = this.P, sp = P.strings[i];
    const fstd = mtof(STD[i]);
    const mu = sp.mu;
    const fopen = mtof(this.params.tuning[i]);
    const Tstd = sp.T;
    const T = Tstd * Math.pow(fopen / fstd, 2) * (mu * Math.pow(2 * P.scale * fstd, 2) / Tstd); // T = mu (2 L f)^2
    return Object.assign({}, sp, { T, fopen });
  }

  // Longitudinal resonances of string i at its sounding length (stiff core, full string mass).
  setupLongitudinal(s, midi) {
    const ph = this.stringPhys(s.idx), sr = this.sr;
    const L = this.P.scale * Math.pow(2, -(midi - this.params.tuning[s.idx]) / 12);
    const cL = Math.sqrt(ph.EA / ph.mu), f1 = cL / (2 * L);
    s.lonN = 0;
    for (let n = 1; n <= 4; n++) {
      const f = n * f1; if (f > sr * 0.42) break;
      const r = Math.exp(-Math.PI * f / (this.P.lonQ || 350) / sr);
      s.lonC1[n - 1] = 2 * r * Math.cos(TAU * f / sr); s.lonC2[n - 1] = r * r; s.lonN = n;
      s.lonIn[n - 1] = (1 - r) / n; // unity-ish resonance gain, higher axial modes weaker
    }
    // wound strings couple far more (windings rub; core and wrap move differently)
    s.lonG = (this.P.lonGain || 0) * (ph.wound ? 1 : 0.35);
    s.lonT = ph.T; s.lonEA = ph.EA;
  }

  // Build the modal components of string i sounding `midi` into voice v.
  loadModes(v, i, midi) {
    const key = i + ':' + midi.toFixed(3) + ':' + this.params.tuning[i] + ':' + this.params.brightness + ':' + this.params.quality;
    let M = this.modeCache.get(key);
    if (!M) { M = this.computeModes(i, midi); if (this.modeCache.size > 400) this.modeCache.clear(); this.modeCache.set(key, M); }
    const n = M.n;
    v.n = n; v.L = M.L; v.T = M.T; v.EA = M.EA; v.midi = midi;
    v.k.set(M.k.subarray(0, n)); v.w.set(M.w.subarray(0, n)); v.sig.set(M.sig.subarray(0, n));
    v.vy.set(M.vy.subarray(0, n)); v.vz.set(M.vz.subarray(0, n));
    v.wy.set(M.wy.subarray(0, n)); v.wz.set(M.wz.subarray(0, n)); v.gin.set(M.gin.subarray(0, n)); v.single.set(M.single.subarray(0, n));
    v.y1.fill(0, 0, n); v.y2.fill(0, 0, n);
    v.shift = 0; v.extra = 0; v.extraTarget = 0; v.appliedExtra = -1; v.detune = 0; v.appliedDetune = 0;
    v.nact = 0; v.energy = 0;
    this.updateCoefs(v, true);
    this.setupLongitudinal(this.strings[i], midi);
  }

  computeModes(i, midi) {
    const P = this.P, sr = this.sr, ph = this.stringPhys(i);
    const capo = this.params.capo | 0;
    const fret = midi - this.params.tuning[i];            // from the nut, capo included
    const L = P.scale * Math.pow(2, -fret / 12);
    const f0 = mtof(midi);
    const T = ph.T;
    const B = Math.PI * Math.PI * ph.EI / (T * L * L);
    const fmax = Math.min(sr * 0.45, this.params.quality === 'eco' ? 7000 : 11000);
    const out = { n: 0, L, T, EA: ph.EA, B, f0, k: new Int32Array(MAXC), w: new Float64Array(MAXC), sig: new Float64Array(MAXC),
      vy: new Float64Array(MAXC), vz: new Float64Array(MAXC), wy: new Float64Array(MAXC), wz: new Float64Array(MAXC), gin: new Float64Array(MAXC), single: new Uint8Array(MAXC) };
    // string age: brightness 1 = new strings, 0 = old (dirt in the windings raises bending loss)
    const br = this.params.brightness, age = Math.max(0, Math.min(1, 1 - br));
    const etaB = ph.etaBn * Math.pow(ph.etaBu / ph.etaBn, age);
    const Y = this.Ybuf;
    const fretted = fret - capo > 0.5;
    const pd = P.polDetune || 0, D = P.damp;
    let c = 0;
    for (let k = 1; c < MAXC - 1; k++) {
      const f = k * f0 * Math.sqrt(1 + B * k * k);
      if (f > fmax) break;
      const w = TAU * f;
      // intrinsic damping (Woodhouse): loss factor weighted by tension vs bending energy; T60 = 13.8/(w eta)
      const kk = k * Math.PI / L, bend = ph.EI * kk * kk;
      // Woodhouse's etaA was fitted on whole guitars (it carries some body loss we now model explicitly): scale it;
      // plain strings get extra friction loss calibrated to recorded steel-string notes (P.plainEtaF)
      const etaF = ph.wound ? ph.etaF : Math.max(ph.etaF, (P.plainEtaF || 0) * (0.6 + 0.8 * age));
      const eta = (T * (etaF + (P.airScale ?? 1) * ph.etaA / w) + bend * etaB) / (T + bend);
      let sInt = w * eta / 2;
      if (fretted) sInt += D.fretted * (1 + f / 2000); // fingertip and neck losses on fretted notes
      // bridge coupling: ds = -(T/L) Y2(w), eigen-decomposed
      this.body.Y(w, Y);
      const s = -T / L;
      // the normal (z) polarization sits slightly sharp: the string's effective length differs at the saddle
      const aR = s * Y[0], aI = s * Y[1], bR = s * Y[2], bI = s * Y[3], dR = s * Y[4], dI = s * Y[5] + pd * w;
      // eigenvalues of [[a,b],[b,d]]: (a+d)/2 +- sqrt(((a-d)/2)^2 + b^2)
      const hR = (aR - dR) / 2, hI = (aI - dI) / 2;
      const qR = hR * hR - hI * hI + bR * bR - bI * bI, qI = 2 * hR * hI + 2 * bR * bI;
      const mag = Math.sqrt(Math.hypot(qR, qI)), ang = Math.atan2(qI, qR) / 2;
      const rR = mag * Math.cos(ang), rI = mag * Math.sin(ang);
      const mR = (aR + dR) / 2, mI = (aI + dI) / 2;
      const lam = [[mR + rR, mI + rI], [mR - rR, mI - rI]];
      // above ~2.5 kHz polarization beating is inaudible: keep one component (the slower-decaying one, which
      // dominates what is heard) with the excitation of both
      const single = f > 2500;
      const jOrder = single ? (lam[0][0] > lam[1][0] ? [0] : [1]) : [0, 1];
      for (const j of jOrder) {
        const lR = lam[j][0], lI = lam[j][1];
        // eigenvector from either row of (A - l I): (b, l - a) or (l - d, b); take the larger
        let e1R = bR, e1I = bI, e2R = lR - aR, e2I = lI - aI;
        const n1 = e1R * e1R + e1I * e1I + e2R * e2R + e2I * e2I;
        const f1R = lR - dR, f1I = lI - dI;
        const n2 = f1R * f1R + f1I * f1I + bR * bR + bI * bI;
        if (n2 > n1) { e1R = f1R; e1I = f1I; e2R = bR; e2I = bI; }
        if (Math.max(n1, n2) < 1e-40) { e1R = j === 0 ? 1 : 0; e2R = j === 0 ? 0 : 1; e1I = e2I = 0; }
        // rotate so the dominant entry is real, then keep real parts
        const dom = Math.hypot(e1R, e1I) >= Math.hypot(e2R, e2I) ? [e1R, e1I] : [e2R, e2I];
        const ph2 = -Math.atan2(dom[1], dom[0]), cr = Math.cos(ph2), ci = Math.sin(ph2);
        let vy = e1R * cr - e1I * ci, vz = e2R * cr - e2I * ci;
        const nn = Math.hypot(vy, vz) || 1; vy /= nn; vz /= nn;
        out.k[c] = k; out.w[c] = w + lI; out.sig[c] = Math.max(0.02, sInt - lR);
        out.vy[c] = vy; out.vz[c] = vz;
        const Fk = T * k * Math.PI / L;
        out.wy[c] = Fk * vy; out.wz[c] = Fk * vz;
        out.gin[c] = 2 * w * w / (k * Math.PI) / (sr * sr) * vz * (k % 2 ? 1 : -1); // moving bridge end drives the mode
        out.single[c] = single ? 1 : 0;
        if (single) { out.vy[c] = Math.SQRT1_2; out.vz[c] = Math.SQRT1_2; const Fk = T * k * Math.PI / L; out.wy[c] = Fk * Math.SQRT1_2; out.wz[c] = Fk * Math.SQRT1_2; }
        c++;
      }
    }
    out.n = c;
    return out;
  }

  // recompute resonator coefficients for current detune and added damping
  updateCoefs(v, force) {
    if (!force && Math.abs(v.detune - v.appliedDetune) < 2e-6 && Math.abs(v.extra - v.appliedExtra) < 0.05) return;
    const sr = this.sr, bendR = this.bend === 0 ? 1 : Math.pow(2, this.bend / 12);
    const sh = (v.shift || 0) + (v.vibShift || 0) + (v.bendShift || 0);
    const dt = (1 + v.detune) * bendR * (sh ? Math.pow(2, sh / 12) : 1);   // shift: frets slid through; vibShift: finger vibrato
    const ex = v.extra;
    for (let c = 0; c < v.n; c++) {
      const f = v.w[c] / TAU;
      const sig = v.sig[c] + ex * (0.35 + f / 1000);
      const r = v.w[c] * dt < 0.92 * Math.PI * sr ? Math.exp(-sig / sr) : 0;   // a partial pushed past Nyquist by a shorter string falls silent
      v.c1[c] = 2 * r * Math.cos(v.w[c] * dt / sr);
      v.c2[c] = r * r;
    }
    v.appliedDetune = v.detune; v.appliedExtra = ex; v.appliedBend = this.bend;
  }

  // ---------- events ----------
  post(ev) {
    ev = Object.assign({}, ev);   // the queue annotates events; never touch the caller's object
    const at = ev.t == null ? this.clock : Math.max(this.clock, Math.round(ev.t * this.sr));
    ev._at = at;
    const q = this.queue; let i = q.length;
    while (i > 0 && q[i - 1]._at > at) i--;
    q.splice(i, 0, ev);
  }
  post2(ev) { const q = this.queue; let i = q.length; while (i > 0 && q[i - 1]._at > ev._at) i--; q.splice(i, 0, ev); }
  // the pick slides along the string for a few ms before it slips off; returns that lead time in samples
  preScrape(ev) {
    const style = ev.style || 'pick';
    const vel = Math.max(0.02, Math.min(1, ev.vel == null ? 0.7 : ev.vel));
    const pre = Math.round((style === 'pick' ? 0.0025 : 0.0012) * this.sr);
    const wound = this.P.strings[ev.s] && this.P.strings[ev.s].wound;
    let scr = 1;
    if (style === 'pick') { const pc = Object.assign({}, PICK_REF, this.params.pick || {}, ev.pick || {}), pk = PICKS[pc.type] || PICKS.cell71;
      scr = (pk.mu * pk.scrape) / (PICKS.cell71.mu * PICKS.cell71.scrape); }
    const amt = this.params.noise * vel * (style === 'pick' ? 0.12 * Math.min(4, scr) : 0.04) * (wound ? 1 : 0.5);
    if (amt <= 0) return pre;
    const start = this.clock & this.RMASK;
    let p1 = 0, p2 = 0;
    for (let i = 0; i < pre; i++) {
      const r = this.rng() * 2 - 1, hp = r - 2 * p1 + p2; p2 = p1; p1 = r;
      this.bodyIn[(start + i) & this.RMASK] += hp * amt * (i / pre);
    }
    return pre;
  }
  handle(ev) {
    switch (ev.type) {
      case 'pluck':
        if (!ev._staged) { ev._staged = true; const pre = this.preScrape(ev); if (pre > 0) { ev.t = null; ev._at = this.clock + pre; this.post2(ev); break; } }
        this.pluck(ev); break;
      case 'damp': this.dampString(ev); break;
      case 'touch': this.touchString(ev); break;
      case 'untouch': { const st = this.strings[ev.s]; if (st && st.touchId === ev.id) for (const v of st.voices) { v.extraTarget = 0; v.extraRate = 0.25; } break; }
      case 'tap': this.tap(ev); break;
      // a string bend by the fretting finger: rises by `amount` semitones over `rise` s (smooth), held, optionally released
      case 'sbend': { const st = this.strings[ev.s]; if (st) st.sbend = { at: this.clock + Math.round((ev.delay || 0) * this.sr), amount: ev.amount ?? 2, rise: ev.rise || 0.12, release: ev.release }; break; }
      case 'vibrato': { const st = this.strings[ev.s]; if (st) st.vib = { at: this.clock + Math.round((ev.delay || 0) * this.sr), rate: ev.rate || 5.5, depth: ev.depth ?? 0.6, dur: ev.dur || 0.6, attack: ev.attack || 0.12, jit: (this.rng() - 0.5) * 0.6 }; break; }
      case 'palm':   // the palm lands on (or lifts from) the strings near the bridge, ringing ones included
        for (const st of this.strings) for (const v of st.voices) {
          if (ev.on) { if (v.extraTarget < 9) { v.extraTarget = 9; v.extraRate = 0.5; v.palmed = true; } }
          else if (v.palmed) { v.palmed = false; if (v.extraTarget === 9) { v.extraTarget = 0; v.extraRate = 0.3; } }
        }
        break;
      case 'friction': this.friction(ev); break;
      case 'glide': this.glide(ev); break;
      case 'hammer': this.legatoNote(ev, true); break;
      case 'pulloff': this.legatoNote(ev, false); break;
      case 'fretstep': this.fretStep(ev); break;
      case 'squeak': this.squeak(ev); break;
      case 'bend': this.bendTarget = ev.value; break;
      case 'params': this.setParams(ev.params); break;
      case 'allOff': for (const s of this.strings) this.dampString({ s: s.idx, time: 0.08 }); break;
      case 'panic': for (const s of this.strings) for (const v of s.voices) { v.y1.fill(0); v.y2.fill(0); v.nact = 0; v.live = false; } this.body.reset(); break;
    }
  }

  pluck(ev) {
    const s = this.strings[ev.s]; if (!s) return;
    const P = this.P, sr = this.sr;
    const vel = Math.max(0.02, Math.min(1, ev.vel == null ? 0.7 : ev.vel));
    const midi = ev.midi == null ? s.open : ev.midi;
    let v = s.v;
    if (Math.abs(midi - v.midi) > 0.01 || !v.n) {
      // new fret: the old vibration is stopped by the moving finger; it decays in its own voice
      const old = v;
      old.extraTarget = Math.max(old.extraTarget, 70); old.extraRate = 0.5; old.extra = Math.max(old.extra, 25);
      this.updateCoefs(old, true);
      s.cur = this.quietestVoice(s); v = s.v;
      this.loadModes(v, ev.s, midi);
    } else {
      // pick lands on a ringing string: it stops part of the motion
      // (a brief nail sweep, as in rasgueado, only skims it: ~90% of the motion survives; Laurson et al. 2010)
      const kc = ev.keep ?? (ev.style === 'pick' ? 0.62 - 0.32 * vel : 0.5 - 0.3 * vel);
      for (let c = 0; c < v.n; c++) { v.y1[c] *= kc; v.y2[c] *= kc; }
    }
    s.midi = midi; s.fret = Math.round(midi - s.open);
    s.releaseAt = -1; v.bendShift = 0; v.vibShift = 0;
    // a bend or vibrato already under way belonged to the previous note; one still pending was sent for this note
    // (it is handled before the pluck, which waits out the pick's contact time)
    if (s.sbend && s.sbend.at <= this.clock) s.sbend = null;
    if (s.vib && s.vib.at <= this.clock) s.vib = null;
    v.live = true;
    // damping state
    if (ev.dead) { v.extraTarget = 140; v.extra = 140; v.extraRate = 1; }
    else if (ev.palm) { v.extraTarget = 9; v.extra = 9; v.extraRate = 1; }
    else { v.extraTarget = 0; v.extra = Math.min(v.extra, 2); v.extraRate = 0.3; }
    this.updateCoefs(v, true);

    // ---- excitation: triangular displacement h at x_p, released over tau, contact width w, direction theta
    const style = ev.style || 'pick';
    const dir = ev.dir < 0 ? -1 : 1;
    const L = v.L;
    const pickPos = (ev.pickPos == null ? 0.2 : ev.pickPos) * P.scale * (1 + (this.rng() - 0.5) * 0.06);
    const xp = Math.max(0.02 * L, Math.min(0.5 * L, pickPos));
    let h = (0.0003 + 0.0032 * Math.pow(vel, 1.3)) * (ev.dead ? 0.5 : 1) * (style === 'thumb' ? 1.1 : 1);
    const br = this.params.brightness;
    let tau, width, theta, pm = null;
    if (style === 'pick') {
      tau = 1.6e-4 * (1.5 - vel) * (1.3 - 0.6 * br); width = 0.0015; theta = 0.18 + 0.12 * this.rng();
      // the chosen pick relative to the calibrated reference (medium celluloid, normal grip, 20 degrees)
      const pc = Object.assign({}, PICK_REF, this.params.pick || {}, ev.pick || {});
      const pk = PICKS[pc.type] || PICKS.cell71, T = v.T;
      pm = pickModel(pk, T, L, xp, vel, pc.angle, pc.grip, pc.Es || null);
      const p0 = pickModel(PICKS.cell71, T, L, xp, vel, PICK_REF.angle, PICK_REF.grip);
      pm.rel = { d: pm.d / p0.d, tau: pm.tau / p0.tau, width: pm.width / p0.width, alpha: pm.alpha - p0.alpha,
        click: pm.click / p0.click, scrape: pm.scrape / p0.scrape, hard: pm.hard / p0.hard };
      tau *= Math.min(12, Math.max(0.1, pm.rel.tau));
      width *= pm.rel.width;
      theta = Math.min(1.25, Math.max(0.04, theta + pm.rel.alpha));
    }
    else if (style === 'thumb') { tau = 1.1e-3 * (1.4 - 0.6 * vel); width = 0.012; theta = 0.5 + 0.2 * this.rng(); }
    else { tau = 6e-4 * (1.4 - 0.6 * vel); width = 0.008; theta = 0.65 + 0.25 * this.rng(); }
    if (style !== 'pick' && (ev.nail ?? this.params.preset === 'classical')) { tau *= 0.5; width = Math.min(width, 0.0025); } // nail: 1-3 mm contact
    // rest stroke (apoyando): the finger pushes the string toward the top and stops on the next string, so more of
    // the motion is perpendicular to the top (louder, shorter, rounder); a free stroke pulls it more along the top
    if (ev.rest && style !== 'pick') theta = Math.min(1.35, theta + 0.4);
    if (pm) h *= Math.min(2, Math.max(0.3, pm.rel.d));
    if (ev.bright != null) tau /= Math.max(0.2, ev.bright);
    if (ev.dead) tau *= 2;
    const ct = Math.cos(theta), st = Math.sin(theta);
    const base = 2 * h * L * L / (Math.PI * Math.PI * xp * (L - xp)) * dir;
    for (let c = 0; c < v.n;) {
      const k = v.k[c];
      let a = base * Math.sin(k * Math.PI * xp / L) / (k * k);
      const sx = k * width / (2 * L);
      a *= sx > 1e-6 ? Math.sin(Math.PI * sx) / (Math.PI * sx) : 1;
      const x = v.w[c] * tau / 2.2;
      a /= Math.sqrt(1 + x * x * x * x);
      if (v.single[c]) { this.addOsc(v, c, a); c += 1; continue; }
      // split the (y,z) push between the two eigen-components of this partial
      const y1 = v.vy[c], z1 = v.vz[c], y2 = v.vy[c + 1], z2 = v.vz[c + 1];
      const det = y1 * z2 - y2 * z1;
      let p1, p2;
      if (Math.abs(det) > 1e-6) { p1 = (ct * z2 - st * y2) / det; p2 = (st * y1 - ct * z1) / det; }
      else { p1 = ct * y1 + st * z1; p2 = 0; }
      this.addOsc(v, c, a * p1);
      this.addOsc(v, c + 1, a * p2);
      c += 2;
    }
    this.rebuildActive(v);
    // the bridge load the pick held is released: relative to the pre-loaded body this is a step of -F_static
    const Fs = v.T * h / xp * dir;
    this.staticZ -= Fs * st; this.staticY -= Fs * ct;
    // release click: pick or nail leaving the string, straight into the body
    const nAmt = this.params.noise * vel * (style === 'pick' ? 0.45 * Math.min(4, pm ? Math.sqrt(pm.rel.scrape) * pm.rel.hard : 1) : 0.15) * (ev.dead ? 2 : 1);
    if (nAmt > 0) {
      const start = this.clock & this.RMASK, nl = Math.round(0.004 * sr);
      const wound = this.P.strings[ev.s].wound;
      let p1 = 0, p2 = 0;
      for (let i = 0; i < nl; i++) {
        const r = this.rng() * 2 - 1, hp = r - 2 * p1 + p2; p2 = p1; p1 = r;
        this.bodyIn[(start + i) & this.RMASK] += hp * nAmt * Math.exp(-i / (0.0009 * sr)) * (wound ? 1 : 0.5);
      }
      // the pick's own flap as it springs back: a decaying ring at its cantilever frequency, heard through the air
      if (pm && pm.click > 0) {
        const f = Math.min(0.42 * sr, pm.fp), rel = Math.min(10, pm.rel.click);
        const amp = this.params.noise * vel * 0.012 * rel, dec = Math.max(0.0004, Math.min(0.03, pm.decay));
        const n2 = Math.min(this.RING - 64, Math.round(dec * 5 * sr)), w = TAU * f / sr, pan = (ev.s - 2.5) / 8;
        for (let i = 0; i < n2; i++) {
          const val = amp * Math.sin(w * i) * Math.exp(-i / (dec * sr)) * Math.min(1, i / 6);
          this.dirL[(start + i) & this.RMASK] += val * (1 - pan); this.dirR[(start + i) & this.RMASK] += val * (1 + pan);
        }
      }
    }
  }

  // the voice slot (other than the current one) with the least remaining vibration
  quietestVoice(s) {
    let best = -1, bestE = Infinity;
    for (let i = 0; i < s.voices.length; i++) {
      if (i === s.cur) continue;
      const v = s.voices[i];
      let e = 0;
      for (let q = 0; q < v.nact; q++) { const c = v.act[q]; e += v.y1[c] * v.y1[c] + v.y2[c] * v.y2[c]; }
      if (e < bestE) { bestE = e; best = i; }
    }
    return best;
  }

  addOsc(v, c, a) {
    if (a === 0) return;
    const r = Math.sqrt(v.c2[c]);
    const cw = v.c1[c] / (2 * r);
    v.y1[c] += a; v.y2[c] += a * cw / r;
  }

  rebuildActive(v) {
    let n = 0;
    for (let c = 0; c < v.n; c++) {
      const y1 = v.y1[c], y2 = v.y2[c];
      if (y1 * y1 + y2 * y2 > 2e-15) v.act[n++] = c;
    }
    v.nact = n;
  }

  // A finger (or palm) touching a string for a moment: planting before a pluck, a rest stroke landing on its
  // neighbour, an accidental graze. Damping for `dur` seconds, then the finger leaves; a soft contact noise.
  touchString(ev) {
    const s = this.strings[ev.s]; if (!s) return;
    const amt = ev.amt == null ? 30 : ev.amt, dur = ev.dur == null ? 0.08 : ev.dur;
    s.touchId = (s.touchId || 0) + 1;
    for (const v of s.voices) { v.extraTarget = Math.max(v.extraTarget, amt); v.extraRate = 0.6; }
    this.post2({ type: 'untouch', s: ev.s, id: s.touchId, _at: this.clock + Math.round(dur * this.sr), _staged: true });
    const na = this.params.noise * 0.02 * Math.min(1, s.env * 10 + 0.15) * (ev.nail ? 1.6 : 1);
    if (na > 1e-4) {
      const at = this.clock & this.RMASK; let p = 0;
      for (let k = 0; k < 240; k++) { const r = this.rng() * 2 - 1; this.bodyIn[(at + k) & this.RMASK] += (r - p) * na * Math.exp(-k / 50); p = r; }
    }
  }

  // ---------- the fretting hand's own sounds ----------
  // A finger pad sliding along a string, simulated as contact mechanics rather than played as a sound:
  //  - the string's surface: on a wound string, a corrugation of round wrap wires (pitch = wire diameter), with a
  //    little wire-to-wire variation and wear that stay put along the string; on any string, micro-roughness;
  //  - the pad touches the string only along its fingerprint ridges (~0.46 mm apart, Scheibert et al. 2009), which
  //    cross the string at an angle, spread over a 5-8 mm contact, loaded most in the middle (elliptical pressure);
  //  - each ridge is a small viscoelastic finger of skin: normally it presses into the corrugation but can't follow
  //    it quickly (a lowpass of the skin's own stiffness and damping); tangentially it is a spring-mass that sticks
  //    to the string until the force exceeds static friction, then slips with kinetic friction, and climbing a wire
  //    pushes back on it;
  //  - the hand moves on a minimum-jerk path (Flash & Hogan 1985) with physiological tremor (8-12 Hz) in its
  //    position and pressure.
  // The forces of all ridges are summed. Because ridges and wires are spaced differently, their contributions
  // partly cancel and partly beat, and stick-slip makes each crossing different: a rough rub whose pitch follows the
  // speed, as Pakarinen, Penttinen & Bank (2007) measured, rather than a clean buzz. The axial force drives the
  // string's longitudinal modes (and so the bridge, body, mics and room); the fluctuating pressure into the string
  // pushes on the bridge transversally. Gestures run block by block inside the render loop.
  // ev: s, x0, x1 (m from the nut), dur (s, whole movement), seg [from, to] (part rendered), p0, p1 (pressure 0..1).
  friction(ev) {
    const st = this.strings[ev.s]; if (!st) return;
    const sr = this.sr, ph = this.P.strings[ev.s], rng = () => this.rng();
    const nylon = this.params.preset === 'classical', wound = !!ph.wound;
    const seg = ev.seg || [0, 1], dur = Math.max(0.02, ev.dur || 0.15);
    const n = Math.round(dur * (seg[1] - seg[0]) * sr);
    const amt = this.params.noise * (ev.amt ?? 1);
    if (n < 8 || this.params.noise <= 0) return;
    const pw = WIND_PITCH[nylon ? 'nylon' : 'steel'][ev.s] || 0;
    // the winding's profile over one wire, as a lookup table: round wires side by side, seen through a ridge's
    // ~0.18 mm contact width (which smooths the corrugation: Fourier terms times sinc(n w / p))
    const TB = 256, prof = new Float64Array(TB + 1), slope = new Float64Array(TB + 1);
    if (wound) {
      const rw = pw / 2, wr = 0.18e-3, c = [0.42, -0.09, 0.04];
      for (let i = 0; i <= TB; i++) {
        const u = i / TB; let h = 0, d = 0;
        for (let m = 1; m <= 3; m++) {
          const z = Math.PI * m * wr / pw, sc = Math.abs(Math.sin(z) / z), b = rw * c[m - 1] * sc;
          h += b * Math.cos(TAU * m * (u - 0.5)); d += -b * TAU * m / pw * Math.sin(TAU * m * (u - 0.5));
        }
        prof[i] = h; slope[i] = d;
      }
    }
    // the pad: contact length grows with load; ridges at their spacing along the string, slightly irregular
    const pMean = Math.max(0.05, ((ev.p0 ?? 0.5) + (ev.p1 ?? 0.5)) / 2);
    const a = 0.005 + 0.003 * Math.cbrt(pMean), lamS = 0.46e-3 * (0.95 + 0.1 * rng()) / Math.sin((50 + 40 * rng()) * Math.PI / 180);
    const ridges = [];
    for (let o = -a / 2 + lamS * rng(); o < a / 2; o += lamS * (0.92 + 0.16 * rng())) {
      const w = Math.sqrt(Math.max(0, 1 - (2 * o / a) ** 2));
      const fr = FINGER.ridgeHz * (0.8 + 0.4 * rng()), kt = 160, mt = kt / (TAU * fr) ** 2;
      ridges.push({ o, w, kt, mt, ct: 2 * (FRIC_MU[3] ?? 0.8) * Math.sqrt(kt * mt), y: 0, vy: 0, stick: true, h1: 0, h2: 0 });
    }
    // Light CPU mode: at most 6 ridges, each standing for the ones it replaces (same total contact force)
    if (this.params.cpu !== 'full' && ridges.length > 6) {
      const keep = []; const step = ridges.length / 6;
      for (let q = 0; q < 6; q++) { const r = ridges[Math.floor(q * step + step / 2)]; r.w *= step; keep.push(r); }
      ridges.length = 0; ridges.push(...keep);
    }
    const wsum = ridges.reduce((t, r) => t + r.w, 0) || 1;
    for (const r of ridges) r.w /= wsum;
    if (!this.fric) this.fric = [];
    this.fric.push({ s: ev.s, n, k: 0, seg, dur, x0: ev.x0 ?? 0.03, dx: (ev.x1 ?? 0.08) - (ev.x0 ?? 0.03),
      p0: ev.p0 ?? 0.5, p1: ev.p1 ?? 0.5, amt, wound, pw, prof, slope, ridges, gam: ev.gam || 1,
      wearSeed: (ev.s + 1) * 7919, trF: 8 + 4 * rng(), trP: rng() * TAU, trA: 15e-6 + 25e-6 * rng(),
      // a corrective sub-movement near the end of the reach (Meyer et al. 1988), and the skin's grab-and-give
      subA: (rng() - 0.3) * 0.06, subC: 0.78 + 0.12 * rng(), vn: 0, vn2: 0, vnC: 1 - Math.exp(-TAU * 35 / (2 * sr)),
      scale: this.P.scale,
      fc: 1 - Math.exp(-TAU * FINGER.skinHz * (0.8 + 0.4 * rng()) / sr), hpA: 0, hpN: 0, xA: 0, xN: 0, delta: FINGER.delta * (0.7 + 0.6 * rng()),
      pan: -0.35 + (ev.s - 2.5) / 12 });
  }
  // wear and wire-to-wire variation, fixed along each string (smoothly interpolated between wraps)
  wear(seed, k) { const h = (x) => { let t = (x * 374761393 + seed * 668265263) | 0; t = (t ^ (t >>> 13)) * 1274126177 | 0; return ((t ^ (t >>> 16)) >>> 0) / 4294967296; }; return 0.82 + 0.33 * h(k); }
  runFriction(nBlock) {
    // live modulation (smoothed per block): fingerAmt scales the level; fingerPress scales how hard the finger
    // presses the string, which changes the contact itself (more ridges catch, grittier and louder)
    const P = this.params;
    this.fAmt = (this.fAmt ?? 1) + ((P.fingerAmt ?? 1) - (this.fAmt ?? 1)) * 0.25;
    this.fPress = (this.fPress ?? 1) + ((P.fingerPress ?? 1) - (this.fPress ?? 1)) * 0.25;
    const lvl = this.fAmt, prs = this.fPress;
    const sr = this.sr, OS = 1, dt = 1 / (sr * OS), t0 = this.clock;   // ridges are heavily damped: stable at the audio rate
    const muS = FRIC_MU[0], muK = FRIC_MU[1], vS = FRIC_MU[2];   // skin on metal: small static-kinetic gap, Stribeck speed
    for (let g = this.fric.length - 1; g >= 0; g--) {
      const G = this.fric[g], ext = this.lonExt[G.s];
      const cnt = Math.min(nBlock, G.n - G.k);
      for (let i = 0; i < cnt; i++, G.k++) {
        let Fax = 0, Fn = 0;
        for (let q = 0; q < OS; q++) {
          const u = (G.k + q / OS) / G.n, tau = G.seg[0] + (G.seg[1] - G.seg[0]) * u, tt = (G.k + q / OS) / sr;
          // minimum-jerk path plus tremor
          const tw = G.gam === 1 ? tau : Math.pow(tau, G.gam), dw = G.gam === 1 ? 1 : G.gam * Math.pow(Math.max(1e-6, tau), G.gam - 1);
          const sm = 10 * tw ** 3 - 15 * tw ** 4 + 6 * tw ** 5, dsm = 30 * tw * tw * (1 - tw) * (1 - tw) * dw;
          const trem = Math.sin(TAU * G.trF * tt + G.trP);
          const zb = (tau - G.subC) / 0.12, bump = Math.exp(-zb * zb), dbump = -2 * zb / 0.12 * bump;
          G.vn += ((this.rng() * 2 - 1) - G.vn) * G.vnC; G.vn2 += (G.vn - G.vn2) * G.vnC;   // slow speed wobble
          const xf = G.x0 + G.dx * (sm + G.subA * bump) + G.trA * trem;
          const vf = (G.dx * (dsm + G.subA * dbump) / G.dur) * (1 + 2.5 * G.vn2) + G.trA * TAU * G.trF * Math.cos(TAU * G.trF * tt + G.trP);
          const press = (G.p0 + (G.p1 - G.p0) * u) * (1 + 0.06 * trem) * prs;
          const N0 = 0.1 + 1.8 * Math.max(0, press);                  // total normal force, N
          const d0 = 1.5e-4 * Math.cbrt(Math.max(0.02, press));       // skin indentation, m
          // nearest fret wire to the finger (worn patches of winding sit there)
          const fn = Math.round(Math.log2(G.scale / Math.max(1e-3, G.scale - xf)) * 12);
          const fxw = fn >= 1 && fn <= 9 ? G.scale * (1 - Math.pow(2, -fn / 12)) : -1, wd = 0.75 - 0.06 * fn;
          for (const r of G.ridges) {
            const xs = xf + r.o + r.y;
            // surface height and slope under this ridge (corrugation x wear, plus micro-roughness)
            let h = 0, hp = 0;
            if (G.wound) {
              const pos = xs / G.pw, kk = Math.floor(pos), fr = pos - kk, ti = fr * 256, i0 = ti | 0, f = ti - i0;
              let wv = this.wear(G.wearSeed, kk) + (this.wear(G.wearSeed, kk + 1) - this.wear(G.wearSeed, kk)) * fr;
              // the winding is worn flat where the strings are pressed onto the frets (most on the first frets)
              if (fxw > 0) { const dfx = (xs - fxw) / 1.5e-3; if (dfx > -4 && dfx < 4) wv *= 1 - wd * Math.exp(-dfx * dfx); }
              h = (G.prof[i0] + (G.prof[i0 + 1] - G.prof[i0]) * f) * wv;
              hp = (G.slope[i0] + (G.slope[i0 + 1] - G.slope[i0]) * f) * wv;
            }
            const rk = Math.floor(xs / 4e-5), rf = xs / 4e-5 - rk, ra = this.wear(G.wearSeed + 31, rk), rb = this.wear(G.wearSeed + 31, rk + 1);
            h += 1.2e-6 * (ra + (rb - ra) * rf - 0.985); hp += 1.2e-6 * (rb - ra) / 4e-5;
            // the skin follows the surface sluggishly
            r.h1 += (h - r.h1) * G.fc; r.h2 += (r.h1 - r.h2) * G.fc;
            const Nj = N0 * r.w * Math.max(0, 1 + r.h2 / d0);
            const Fg = Nj * hp;                                         // a wire's flank pushes back on the ridge
            let Fs;                                                     // force the ridge puts on the string, axially
            if (r.stick) {
              r.vy = -vf; r.y += r.vy * dt;
              const hold = r.kt * r.y + r.ct * r.vy;                    // friction needed to keep the ridge in place
              Fs = -hold;
              if (Math.abs(hold + Fg) > muS * Nj) r.stick = false;
            }
            if (!r.stick) {
              // just broken free (relative speed 0): it moves the way the finger is going
              const vt = vf + r.vy, sg = Math.abs(vt) > 1e-7 ? (vt > 0 ? 1 : -1) : (vf >= 0 ? 1 : -1);
              const mu = muK + (muS - muK) * Math.exp(-((vt / vS) ** 2));
              const Ff = -sg * mu * Nj;
              r.vy += (-r.kt * r.y - r.ct * r.vy - Fg + Ff) / r.mt * dt;
              r.y += r.vy * dt;
              const vt2 = vf + r.vy;
              if (Math.abs(vt) > 1e-7 && vt2 * vt <= 0) { r.stick = true; r.vy = -vf; }
              Fs = Fg - Ff;
            }
            Fax += Fs; Fn += Nj;
          }
        }
        Fax /= OS; Fn /= OS;
        // remove the steady parts (constant drag, constant pressure), keep what fluctuates
        G.hpA = 0.995 * (G.hpA + Fax - G.xA); G.xA = Fax;
        G.hpN = 0.995 * (G.hpN + Fn - G.xN); G.xN = Fn;
        const env = Math.min(1, G.k / 64, (G.n - G.k) / 64);
        const idx = (t0 + i) & this.RMASK, ax = G.hpA * env * G.amt * lvl, nn = G.hpN * env * G.amt * lvl;
        ext[idx] += ax * FRIC_GAIN;
        // the pressing-force fluctuations and the sideways jerk of ridges catching on the helical wraps shake the
        // string transversally at the finger
        this.trExt[G.s][idx] += (nn + FINGER.axSide * ax) * FRIC_NORMAL;   // N
        this.dirL[idx] += ax * FRIC_AIR * (1 - G.pan); this.dirR[idx] += ax * FRIC_AIR * (1 + G.pan);
      }
      this.trOn[G.s] = true; this.trDelta[G.s] = G.delta || 0.004;
      if (G.k >= G.n) { this.fric.splice(g, 1); if (!this.fric.some(x => x.s === G.s)) this.trOn[G.s] = false; }
    }
  }

  // A fretted glide: the finger slides along the string under pressure. The string is stopped by whichever fret
  // lies just ahead of the finger, so the pitch moves in semitone steps as the finger crosses each fret wire, with a
  // little energy lost and a small bump at every crossing. ev: s, from, to (midi), dur (s), pressure.
  glide(ev) {
    const st = this.strings[ev.s]; if (!st) return;
    const v = st.v, L = this.P.scale, sr = this.sr;
    const fretOf = (m) => Math.round(m - st.open);
    const a = fretOf(ev.from ?? st.midi), b = fretOf(ev.to), dur = Math.max(0.04, ev.dur || 0.15);
    if (a === b || a < 0 || b < 0) return;
    const xf = (k) => L * (1 - Math.pow(2, -k / 12));                    // fret wire k, from the nut
    const fingerAt = (k) => k <= 0 ? 0.005 : xf(k) - 0.3 * (xf(k) - xf(k - 1));
    const x0 = fingerAt(a), x1 = fingerAt(b), up = b > a;
    // when does the finger cross each wire? invert the minimum-jerk path numerically
    // minimum-jerk path, time-warped so the hand's peak speed falls at `skew` of the move (0.5 = symmetric)
    const gam = Math.log(0.5) / Math.log(Math.min(0.67, Math.max(0.33, ev.skew ?? 0.5)));
    const pos = (t) => { const tau = Math.pow(t, gam); return x0 + (x1 - x0) * (10 * tau ** 3 - 15 * tau ** 4 + 6 * tau ** 5); };
    const base = v.shift || 0;
    for (let k = up ? a : a - 1; up ? k < b : k >= b; k += up ? 1 : -1) {
      const wire = xf(k);
      let lo = 0, hi = 1;
      for (let it = 0; it < 30; it++) { const m = (lo + hi) / 2; if ((pos(m) - wire) * (up ? 1 : -1) < 0) lo = m; else hi = m; }
      const newFret = up ? k + 1 : k;
      // the string rolls over the fret wire under a pad several mm wide: the length changes over w / speed, not at
      // once (done in six small steps; an instant jump splatters energy across the spectrum)
      const tw = Math.min(1, Math.max(1e-3, lo)) ** gam, spd = Math.abs(x1 - x0) / dur * 30 * tw * tw * (1 - tw) * (1 - tw) * gam * Math.pow(Math.max(1e-3, lo), gam - 1);
      const tCross = Math.min(0.015, Math.max(0.002, 0.003 / Math.max(0.05, spd)));
      for (let q = 1; q <= 6; q++) {
        const at = this.clock + Math.round((lo * dur + (q / 6 - 0.5) * tCross) * sr);
        this.post2({ type: 'fretstep', s: ev.s, shift: base + newFret - a - (up ? 1 : -1) * (1 - q / 6), midi: st.open + newFret,
          _at: Math.max(this.clock, at), _staged: true, p: ev.pressure ?? 0.8, final: q === 6 });
      }
    }
    // the finger presses as it slides: a touch more damping, and the winding sings under it
    for (const vv of st.voices) { vv.extraTarget = Math.max(vv.extraTarget, 2.5); vv.extraRate = 0.3; }
    this.friction({ s: ev.s, x0, x1, dur, seg: [0, 1], p0: ev.pressure ?? 0.8, p1: ev.pressure ?? 0.8, amt: 0.8, gam });
  }
  // Hammer-on / pull-off. The ringing string keeps its motion and changes length at once (that is the legato).
  //  hammer-on: the fretting finger strikes the string down onto a higher fret: a short, soft (fingertip, ~1.5 ms,
  //    ~8 mm wide) push into the top, right at the new end of the vibrating length, and a knock of the fingertip on
  //    the fretboard that reaches the body through the neck;
  //  pull-off: the finger leaves by plucking the string sideways (along the top) where it was pressing - on the
  //    now-longer string that point is close to the end: a thin, bright pluck.
  // ev: s, from, to (midi), vel
  legatoNote(ev, hammer) {
    const st = this.strings[ev.s]; if (!st) return;
    const v = st.v, vel = Math.max(0.05, Math.min(1, ev.vel ?? 0.6)), P = this.P;
    const fOld = Math.round((ev.from ?? st.midi) - st.open), fNew = Math.round(ev.to - st.open);
    if (fOld === fNew || fNew < 0) return;
    if (!v.n) { this.loadModes(v, ev.s, st.open + fOld); }
    v.shift = (v.shift || 0) + (fNew - fOld);
    st.midi = st.open + fNew; st.fret = fNew; st.releaseAt = -1; v.live = true;
    for (const vv of st.voices) if (vv === v) { vv.extraTarget = 0; vv.extraRate = 0.3; }
    this.updateCoefs(v, true);
    const Ls = P.scale * Math.pow(2, -fNew / 12);                  // the new vibrating length
    const xf = (k) => P.scale * (1 - Math.pow(2, -k / 12));       // fret wire k from the nut
    let d, h, tau, width, theta;
    if (hammer) {
      d = 0.003; h = 0.0006 * Math.pow(vel, 1.2); tau = 0.0015 * (1.3 - 0.5 * vel); width = 0.008; theta = 1.35;
      // the fingertip knocks the fretboard
      const at = this.clock & this.RMASK, n = Math.round(0.003 * this.sr), amp = 0.05 * vel;
      for (let k = 0; k < n; k++) this.bodyIn[(at + k) & this.RMASK] += amp * Math.sin(Math.PI * (k + 0.5) / n);
    } else {
      const fingerX = xf(fOld) - 0.3 * (xf(fOld) - xf(Math.max(0, fOld - 1)));
      d = Math.max(0.004, fingerX - xf(fNew)); h = 0.0021 * Math.pow(vel, 1.1); tau = 0.0005 * (1.3 - 0.5 * vel); width = 0.006; theta = 0.4;
    }
    // excite the voice's modes as a pluck at distance d from the stopping end of the new length
    const L = v.L * Math.pow(2, -(v.shift || 0) / 12), xp = Math.min(0.5 * L, Math.max(0.002, d * L / Ls));
    const ct = Math.cos(theta), sn = Math.sin(theta), dir = this.rng() < 0.5 ? 1 : -1;
    const base = 2 * h * L * L / (Math.PI * Math.PI * xp * (L - xp)) * dir, dt = Math.pow(2, (v.shift || 0) / 12);
    for (let c = 0; c < v.n;) {
      const k = v.k[c];
      let a = base * Math.sin(k * Math.PI * xp / L) / (k * k);
      const sx = k * width / (2 * L); a *= sx > 1e-6 ? Math.sin(Math.PI * sx) / (Math.PI * sx) : 1;
      const x = v.w[c] * dt * tau / 2.2; a /= Math.sqrt(1 + x * x * x * x);
      if (v.single[c]) { this.addOsc(v, c, a); c += 1; continue; }
      const y1 = v.vy[c], z1 = v.vz[c], y2 = v.vy[c + 1], z2 = v.vz[c + 1], det = y1 * z2 - y2 * z1;
      let p1, p2;
      if (Math.abs(det) > 1e-6) { p1 = (ct * z2 - sn * y2) / det; p2 = (sn * y1 - ct * z1) / det; } else { p1 = ct * y1 + sn * z1; p2 = 0; }
      this.addOsc(v, c, a * p1); this.addOsc(v, c + 1, a * p2); c += 2;
    }
    this.rebuildActive(v);
  }

  fretStep(ev) {
    const st = this.strings[ev.s]; if (!st) return;
    const v = st.v;
    v.shift = ev.shift;
    this.updateCoefs(v, true);
    if (!ev.final) return;
    st.midi = ev.midi; st.fret = Math.round(ev.midi - st.open);
    // the string settles on the next fret: a small loss, and a bump into the bridge
    for (let q = 0; q < v.nact; q++) { const c = v.act[q]; v.y1[c] *= 0.94; v.y2[c] *= 0.94; }
    const at = this.clock & this.RMASK, amp = FINGER.bump * (ev.p ?? 0.8) * Math.min(1, st.env * 6 + 0.1);
    for (let k = 0; k < 48; k++) this.bodyIn[(at + k) & this.RMASK] += amp * Math.sin(Math.PI * k / 48) * (this.rng() * 0.6 + 0.7);
  }

  // Golpe: a finger or nail tapping the top near the bridge. A half-sine force pulse into the body (flesh ~4 ms,
  // nail ~1.5 ms with a click), so the body's own modes ring.
  tap(ev) {
    const sr = this.sr, vel = Math.max(0.05, Math.min(1, ev.vel ?? 0.7));
    const dur = (ev.nail ? 0.0015 : 0.004) * (1.2 - 0.4 * vel), n = Math.max(4, Math.round(dur * sr));
    const F = (ev.amt ?? 1) * 1.2 * vel, at = this.clock & this.RMASK;
    for (let k = 0; k < n; k++) this.bodyIn[(at + k) & this.RMASK] += F * Math.sin(Math.PI * (k + 0.5) / n);
    if (ev.nail) { let p = 0; for (let k = 0; k < 120; k++) { const r = this.rng() * 2 - 1; this.bodyIn[(at + k) & this.RMASK] += (r - p) * 0.08 * vel * Math.exp(-k / 25); p = r; } }
  }

  dampString(ev) {
    const s = this.strings[ev.s]; if (!s) return;
    const time = ev.time == null ? 0.07 : ev.time;
    for (const v of s.voices) { v.extraTarget = 45; v.extraRate = Math.min(1, 128 / (Math.max(0.005, time) * this.sr)); }
    s.releaseAt = this.clock + Math.round((0.45 + time * 3) * this.sr);
    const amt = this.params.noise * 0.06 * Math.min(1, s.env * 10);
    if (amt > 1e-4) {
      const at = this.clock & this.RMASK; let p = 0;
      for (let k = 0; k < 400; k++) { const r = this.rng() * 2 - 1; this.bodyIn[(at + k) & this.RMASK] += (r - p) * amt * Math.exp(-k / 90); p = r; }
    }
  }

  squeak(ev) {
    const s = this.strings[ev.s]; if (!s) return;
    const amt = (ev.amt == null ? 0.5 : ev.amt) * this.params.noise;
    if (amt < 0.01) return;
    if (!this.P.strings[ev.s].wound) return;
    const sr = this.sr, dur = 0.06 + 0.12 * this.rng();
    const n = Math.min(this.RING - 64, Math.round(dur * sr));
    const start = (ev._at || this.clock) & this.RMASK;
    const f1 = 1800 + 2400 * this.rng(), f2 = f1 * (0.6 + 0.8 * this.rng());
    let z1 = 0, z2 = 0, ph = 0;
    const rate = 120 + 260 * this.rng();
    const pan = (s.idx - 2.5) / 6;
    const lvl = this.params.preset === 'classical' ? 0.6 : 1;
    for (let k = 0; k < n; k++) {
      const t = k / n, f = f1 + (f2 - f1) * t;
      const w = TAU * f / sr, al = Math.sin(w) / 12, a0 = 1 + al;
      const y = (al / a0) * (this.rng() * 2 - 1) + (2 * Math.cos(w) / a0) * z1 - ((1 - al) / a0) * z2;
      z2 = z1; z1 = y;
      ph += rate / sr;
      const env = Math.sin(Math.PI * t) ** 2;
      const val = y * (0.5 + 0.5 * Math.cos(TAU * ph)) * env * amt * 0.025 * lvl;
      this.dirL[(start + k) & this.RMASK] += val * (1 - pan);
      this.dirR[(start + k) & this.RMASK] += val * (1 + pan);
    }
  }

  // ---------- per-block control: tension modulation, damping ramps, culling ----------
  control() {
    this.bend += (this.bendTarget - this.bend) * 0.25;
    for (const s of this.strings) {
      // finger vibrato on this string: the fretting finger bends the string and lets it back (pitch moves up from
      // the note, not around it), with the width easing in; a wide, violin-like vibrato needs a scalloped board
      const bd = s.sbend;
      if (bd) {
        const t = (this.clock - bd.at) / this.sr, v = s.v;
        if (t >= 0) {
          const u = Math.min(1, t / bd.rise), sm = u * u * (3 - 2 * u);
          const rel = bd.release != null && t > bd.release ? Math.min(1, (t - bd.release) / bd.rise) : 0;
          v.bendShift = bd.amount * sm * (1 - rel);
          if (rel >= 1) { v.bendShift = 0; s.sbend = null; }
          this.updateCoefs(v, true);
        }
      }
      const vb = s.vib;
      if (vb) {
        const t = (this.clock - vb.at) / this.sr, v = s.v;
        if (t >= vb.dur || v.midi === undefined) { v.vibShift = 0; s.vib = null; this.updateCoefs(v, true); }
        else if (t >= 0) {
          const ramp = Math.min(1, t / vb.attack), fade = Math.min(1, (vb.dur - t) / 0.08);
          const ph = TAU * vb.rate * t + vb.jit * Math.sin(TAU * 0.7 * t);
          v.vibShift = vb.depth * ramp * fade * (0.5 - 0.5 * Math.cos(ph));
          this.updateCoefs(v, true);
        }
      }
      let envSum = 0;
      for (const v of s.voices) {
        if (!v.nact) continue;
        // amplitude of each active component from its two states; tension rises with sum of slope^2
        let slope2 = 0, n = 0;
        const sr = this.sr;
        for (let i = 0; i < v.nact; i++) {
          const c = v.act[i];
          const y1 = v.y1[c], y2 = v.y2[c];
          const r = Math.sqrt(v.c2[c]), cw = v.c1[c] / (2 * r), sw2 = Math.max(1e-6, 1 - cw * cw);
          const yp = y2 * r;
          const a2 = (y1 * y1 + yp * yp - 2 * y1 * yp * cw) / sw2;
          if (a2 > 2e-15) v.act[n++] = c;
          const kk = v.k[c] * Math.PI / v.L;
          slope2 += kk * kk * a2;
        }
        v.nact = n;
        if (!n) { if (v !== s.v) v.live = false; continue; }
        // dT = EA/8 * sum (k pi/L)^2 A^2 ; df/f = dT / 2T
        v.detune = v.EA * slope2 / 8 / (2 * v.T);
        if (v.detune > 0.02) v.detune = 0.02;
        envSum += Math.sqrt(slope2) * v.T;
        if (v.extra !== v.extraTarget) {
          v.extra += (v.extraTarget - v.extra) * v.extraRate;
          if (Math.abs(v.extra - v.extraTarget) < 0.05) v.extra = v.extraTarget;
        }
        const bendChanged = v.appliedBend !== this.bend && Math.abs(this.bend - (v.appliedBend || 0)) > 1e-4;
        this.updateCoefs(v, bendChanged);
      }
      s.env = s.env * 0.7 + 0.3 * envSum * 0.03;
      // finger lifted: string becomes a free open string again
      if (s.releaseAt >= 0 && this.clock >= s.releaseAt) {
        s.releaseAt = -1;
        const v = s.v;
        if (Math.abs(v.midi - s.open) > 0.01) { s.cur = this.quietestVoice(s); this.loadModes(s.v, s.idx, s.open); s.midi = s.open; s.fret = 0; }
        else { v.extraTarget = 0; v.extraRate = 0.2; }
        s.v.live = false;
      }
    }
  }

  // ---------- render ----------
  render(outL, outR, n, offset = 0, outF = null, outB = null) {
    if (this.sceneDirty) this.setupScene();
    let done = 0;
    while (done < n) {
      while (this.queue.length && this.queue[0]._at <= this.clock) this.handle(this.queue.shift());
      let seg = n - done;
      if (this.queue.length) seg = Math.max(1, Math.min(seg, this.queue[0]._at - this.clock));
      // control-rate work every 64 samples
      const toCtl = 64 - (this.clock & 63);
      seg = Math.min(seg, toCtl);
      if (this.isQuiet(seg)) {
        // nothing is sounding and nothing is about to: skip the body, radiation and mic work (costly even on silence)
        outL.fill(0, offset + done, offset + done + seg); outR.fill(0, offset + done, offset + done + seg);
        if (outF) outF.fill(0, offset + done, offset + done + seg); if (outB) outB.fill(0, offset + done, offset + done + seg);
        this.regW = (this.regW + seg) % this.RL; this.clock += seg;
      } else this.renderSeg(outL, outR, offset + done, seg, outF, outB);
      done += seg;
      if ((this.clock & 63) === 0) this.control();
    }
  }

  renderSeg(outL, outR, off, n, outF, outB) {
    const S = this.strings, B = this.body, nb = B.nr;
    const b0 = B.b0, a1 = B.a1, a2 = B.a2, gL = B.gL, gR = B.gR, z1 = B.z1, z2 = B.z2, pz = B.pz, py = B.py;
    const gy = 0.3, bodyAmt = this.params.body, gain = this.params.gain * this.P.out;
    const width = this.params.width;
    const symp = this.params.sympathetic * 1.2e-6; // bridge compliance, m/N
    const sr = this.sr, CD = 64, CM = 127;          // sympathetic coupling arrives through a 64-sample delay
    const stDecay = Math.exp(-1 / (0.6 * sr));
    const lpC = 1 - Math.exp(-TAU * 3000 / sr), hpC = Math.exp(-TAU * 60 / sr);
    const ring = this.cplRing, t0 = this.clock;
    if (this.fric && this.fric.length) this.runFriction(n);
    // 1) strings, oscillator-major: each component runs the whole segment from registers
    for (let j = 0; j < 6; j++) {
      const s = S[j], FY = this.FY[j], FZ = this.FZ[j], U = this.U;
      FY.fill(0, 0, n); FZ.fill(0, 0, n);
      const own = s.ownRing;
      let anyU = false;
      if (symp > 0) for (let i = 0; i < n; i++) {
        const k = (t0 + i - CD) & CM;
        const u = symp * (ring[k] - own[k]); U[i] = u; if (u !== 0) anyU = true;
      }
      // the finger rubbing the string: a transverse force a few mm from where the vibrating length ends, so mode k is
      // driven in proportion to sin(k pi delta / L) - rising with k, a natural treble tilt
      let anyW = false; const W = this.W;
      if (this.trOn[j]) { const tr = this.trExt[j]; for (let i = 0; i < n; i++) { const k = (t0 + i) & this.RMASK; W[i] = tr[k]; tr[k] = 0; if (W[i] !== 0) anyW = true; } }
      for (let vv = 0; vv < 3; vv++) {
        const v = s.voices[vv];
        if (!v.nact && !(anyW && v === s.v)) continue;
        if (anyW && v === s.v && v.nact < v.n) { for (let c = 0; c < v.n; c++) v.act[c] = c; v.nact = v.n; }   // every mode can be driven
        const act = v.act, c1a = v.c1, c2a = v.c2, y1a = v.y1, y2a = v.y2, wya = v.wy, wza = v.wz, gina = v.gin;
        const drive = anyW && v === s.v, kd = Math.PI * this.trDelta[j] / (v.L || 0.645);
        // a point force F at x adds F sin(k pi x / L) dt^2 / (modal mass mu L / 2) to mode k each sample
        const fGain = drive ? 2 / (this.sr * this.sr * this.P.strings[j].mu * (v.L || 0.645)) * TR_GAIN : 0;
        for (let q = 0; q < v.nact; q++) {
          const c = act[q];
          const c1 = c1a[c], c2 = c2a[c], wy = wya[c], wz = wza[c];
          let y1 = y1a[c], y2 = y2a[c];
          if (drive) {
            const g = gina[c], gw = Math.sin(v.k[c] * kd) * fGain;
            for (let i = 0; i < n; i++) { const y = c1 * y1 - c2 * y2 + (anyU ? g * U[i] : 0) + gw * W[i]; y2 = y1; y1 = y; FY[i] += wy * y; FZ[i] += wz * y; }
          } else if (anyU) {
            const g = gina[c];
            for (let i = 0; i < n; i++) { const y = c1 * y1 - c2 * y2 + g * U[i]; y2 = y1; y1 = y; FY[i] += wy * y; FZ[i] += wz * y; }
          } else {
            for (let i = 0; i < n; i++) { const y = c1 * y1 - c2 * y2; y2 = y1; y1 = y; FY[i] += wy * y; FZ[i] += wz * y; }
          }
          y1a[c] = y1; y2a[c] = y2;
        }
      }
    }
    // 2) per sample: longitudinal modes, coupling ring, body, radiation, output
    for (let i = 0; i < n; i++) {
      const tIdx = (t0 + i) & this.RMASK;
      let Ftot = 0, Fy = 0, Fz = 0;
      for (let j = 0; j < 6; j++) {
        const s = S[j];
        const sy = this.FY[j][i], sz = this.FZ[j][i];
        let own = sz + gy * sy, lo = 0;
        if (s.lonN && s.lonG) {
          const sl = own / s.lonT, f2 = s.lonEA * 0.5 * sl * sl;
          s.f2lp += (f2 - s.f2lp) * 0.002;
          const drive = (f2 - s.f2lp) * s.lonG + this.lonExt[j][tIdx]; this.lonExt[j][tIdx] = 0;
          for (let q = 0; q < s.lonN; q++) {
            const y = s.lonC1[q] * s.lonY1[q] - s.lonC2[q] * s.lonY2[q] + drive * s.lonIn[q];
            s.lonY2[q] = s.lonY1[q]; s.lonY1[q] = y; lo += y;
          }
          own += lo;
        }
        s.ownRing[(t0 + i) & CM] = own; s.out = own;
        Fy += sy; Fz += sz + lo; Ftot += own;
      }
      // band-limited total bridge force for the sympathetic ring
      this.cplLP += (Ftot - this.cplLP) * lpC;
      this.cplHP = hpC * this.cplHP + (1 - hpC) * this.cplLP;
      ring[(t0 + i) & CM] = this.cplLP - this.cplHP;
      // body: each mode driven by the bridge force projected on its direction of motion; the released pick
      // load appears as a step relative to the pre-loaded body
      this.staticZ *= stDecay; this.staticY *= stDecay;
      const inZ = Fz + this.staticZ + this.bodyIn[tIdx], inY = Fy + this.staticY; this.bodyIn[tIdx] = 0;
      const dz = inZ - B.xz2; B.xz2 = B.xz1; B.xz1 = inZ;
      const dy = inY - B.xy2; B.xy2 = B.xy1; B.xy1 = inY;
      // modal velocities -> volume velocity of each radiating region
      const RS = this.regS; RS.fill(0);
      const nLow = B.nLow, lowW = B.lowW, hw = B.hw, hreg = B.hreg;
      for (let q = 0; q < nb; q++) {
        const y = b0[q] * (pz[q] * dz + py[q] * dy) - a1[q] * z1[q] - a2[q] * z2[q];
        z2[q] = z1[q]; z1[q] = y;
        if (q < nLow) { const o = q * 7; for (let k = 0; k < 7; k++) RS[k] += lowW[o + k] * y; }
        else RS[hreg[q]] += hw[q] * y;
      }
      // each region radiates through Woodhouse's first-order highpass; keep its history for the mic delays
      const rc = B.radC, RL = this.RL, wpos = this.regW;
      let front = 0, back = 0;
      for (let k = 0; k < 7; k++) {
        const x = RS[k] * bodyAmt;
        const h = rc * (this.regHP[k] + x - this.regX[k]); this.regX[k] = x; this.regHP[k] = h;
        this.regRing[k * RL + wpos] = h;
        if (k === 6) back = h; else front += h;
      }
      // direct sound at each mic: every region at its own delay and gain, near-field gradient term for directional
      // mics (proximity effect), and a diffraction lowpass when the region faces away (body / head shadow)
      let L = 0, R = 0;
      const nm = this.nm, mD = this.mD, mG = this.mG, mN = this.mN, mS = this.mS, mI = this.mI, mLP = this.mLP, mC = this.mC;
      for (let m = 0; m < nm; m++) {
        let acc = 0;
        for (let k = 0; k < 7; k++) {
          const j = m * 7 + k;
          let pos = wpos - mD[j]; if (pos < 0) pos += RL;
          const i0 = pos | 0, fr = pos - i0, i1 = i0 + 1 === RL ? 0 : i0 + 1;
          const x = this.regRing[k * RL + i0] * (1 - fr) + this.regRing[k * RL + i1] * fr;
          mI[j] = mI[j] * 0.9993 + x / sr;
          const y = mG[j] * x + mN[j] * mI[j];
          mLP[j] += (y - mLP[j]) * mC[j];
          acc += y + (mLP[j] - y) * mS[j];
        }
        if (m === 0) L = acc; else R = acc;
      }
      if (nm === 1) R = L;
      this.regW = wpos + 1 === RL ? 0 : wpos + 1;
      this.feedF = front; this.feedB = back;
      { const r = this.rh;
        const yl = this.rhb0 * L + this.rhb1 * r[0] + this.rhb2 * r[1] - this.rha1 * r[2] - this.rha2 * r[3];
        r[1] = r[0]; r[0] = L; r[3] = r[2]; r[2] = yl; L = yl;
        const yr = this.rhb0 * R + this.rhb1 * r[4] + this.rhb2 * r[5] - this.rha1 * r[6] - this.rha2 * r[7];
        r[5] = r[4]; r[4] = R; r[7] = r[6]; r[6] = yr; R = yr; }
      if (this.eqOn) {
        // measured far-field directivity correction (transposed direct form II biquads)
        const c = this.eqC, z = this.eqZ;
        for (let ch = 0; ch < 2; ch++) {
          let x = ch === 0 ? L : R;
          for (let q = 0; q < 7; q++) {
            const o = (ch * 7 + q) * 5, zo = (ch * 7 + q) * 2;
            const y = c[o] * x + z[zo];
            z[zo] = c[o + 1] * x - c[o + 3] * y + z[zo + 1];
            z[zo + 1] = c[o + 2] * x - c[o + 4] * y;
            x = y;
          }
          if (ch === 0) L = x; else R = x;
        }
      }
      this.airL = this.airC * this.airL + (1 - this.airC) * L;
      this.airR = this.airC * this.airR + (1 - this.airC) * R;
      L = this.airL + this.dirL[tIdx]; R = this.airR + this.dirR[tIdx];
      this.dirL[tIdx] = 0; this.dirR[tIdx] = 0;
      const yL = L - this.dcxL + 0.9995 * this.dcL; this.dcxL = L; this.dcL = yL;
      const yR = R - this.dcxR + 0.9995 * this.dcR; this.dcxR = R; this.dcR = yR;
      let oL = yL * gain, oR = yR * gain;
      if (!(oL === oL) || !(oR === oR)) { this.panicReset(); oL = oR = 0; }
      outL[off + i] = oL; outR[off + i] = oR;
      if (outF) {
        // room feeds: top-side and back-side radiation (source strength at 1 m), same sub-A0 rolloff
        const r = this.rhF; let F = this.feedF, Bk = this.feedB;
        const yf = this.rhb0 * F + this.rhb1 * r[0] + this.rhb2 * r[1] - this.rha1 * r[2] - this.rha2 * r[3];
        r[1] = r[0]; r[0] = F; r[3] = r[2]; r[2] = yf;
        const yb = this.rhb0 * Bk + this.rhb1 * r[4] + this.rhb2 * r[5] - this.rha1 * r[6] - this.rha2 * r[7];
        r[5] = r[4]; r[4] = Bk; r[7] = r[6]; r[6] = yb;
        outF[off + i] = yf * gain; outB[off + i] = yb * gain;
      }
    }
    this.clock += n;
  }

  // True when every string is still, no finger gesture runs, the body has rung out and nothing is queued in the
  // force buffers for the next `n` samples. Checked per segment; the body's energy is checked every 64 samples.
  isQuiet(n) {
    if (this.fric && this.fric.length) return false;
    for (const s of this.strings) for (const v of s.voices) if (v.nact) return false;
    if (Math.abs(this.staticZ) + Math.abs(this.staticY) > 1e-7) return false;
    const t0 = this.clock, M = this.RMASK;
    for (let i = 0; i < n; i++) { const k = (t0 + i) & M; if (this.bodyIn[k] !== 0 || this.dirL[k] !== 0 || this.dirR[k] !== 0) return false; }
    if ((this.clock & 63) === 0 || this.bodyQuiet === undefined) {
      const B = this.body; let e = 0;
      for (let q = 0; q < B.nr; q++) e += B.z1[q] * B.z1[q] + B.z2[q] * B.z2[q];
      let r = 0; for (let k = 0; k < 7; k++) r += Math.abs(this.regHP[k]);
      this.bodyQuiet = e < 1e-16 && r < 1e-9 && Math.abs(this.dcL) + Math.abs(this.dcR) < 1e-7;
    }
    return this.bodyQuiet;
  }

  // Direct-path coefficients for the current mics, from the scene (AcousticSpace when present)
  setupScene() {
    this.sceneDirty = false;
    const sc = Object.assign({}, this.params.scene || {}, { hold: (this.params.build || {}).hold || 'seated' });
    const S = root.AcousticSpace;
    const coefs = S ? S.directCoefs(sc, this.sr)
      : [[0.17, 0.20, 0.25, 0.25, 0.3, 0.2, 0.3].map((d, k) => ({ delay: d / 343 * this.sr, gP: 1 / d, gB: 0, gNear: 0, shadow: k === 6 ? 0.8 : 0 }))];
    this.nm = Math.min(2, coefs.length);
    const ears = S && S.expandMics(sc.mics || 'fret12').some(m => m.ear);
    const norm = S ? S.micNorm(sc) : 1;
    for (let m = 0; m < this.nm; m++) for (let k = 0; k < 7; k++) {
      const c = coefs[m][k], j = m * 7 + k;
      this.mD[j] = Math.min(this.RL - 4, Math.max(1, c.delay));
      this.mG[j] = (c.gP + c.gB) * norm * 2.0;      // norm: preamp gain for this setup's distance
      this.mN[j] = c.gNear * norm * 2.0;
      this.mS[j] = c.shadow;
      this.mC[j] = 1 - Math.exp(-TAU * (ears ? 1400 : 380) / this.sr);
    }
    // far-field correction toward the measured directivity of a played guitar (AcousticSpace.directEQ)
    this.eqOn = false;
    if (S && S.directEQ) {
      const eq = S.directEQ(sc);
      for (let ch = 0; ch < 2; ch++) {
        const g = eq[Math.min(ch, eq.length - 1)];
        if (g.some(x => Math.abs(x) > 0.05)) this.eqOn = true;
        const cs = S.designEQ(g, this.sr);
        for (let q = 0; q < 7; q++) for (let k = 0; k < 5; k++) this.eqC[(ch * 7 + q) * 5 + k] = cs[q][k];
      }
    }
  }

  panicReset() {
    for (const s of this.strings) for (const v of s.voices) { v.y1.fill(0); v.y2.fill(0); v.nact = 0; }
    this.body.reset(); this.staticZ = this.staticY = 0; this.radL = this.radR = this.radXL = this.radXR = 0; this.cplLP = this.cplHP = 0; this.lastF = 0; this.rh.fill(0);
    this.regRing.fill(0); this.regHP.fill(0); this.regX.fill(0); this.mI.fill(0); this.mLP.fill(0); this.rhF.fill(0); this.eqZ.fill(0); this.fric = [];
  }

  meters() {
    return this.strings.map(s => ({ e: Math.min(1, s.env), fret: s.fret, midi: s.midi, active: s.v.live }));
  }
}

root.GuitarEngine = GuitarEngine;
root.GUITAR_PRESETS = PRESETS;
root.GUITAR_WOODS = WOODS;
root.GUITAR_HOLDS = HOLDS;
root.GUITAR_PICKS = PICKS;
root.GUITAR_GRIPS = GRIPS;
root.guitarPickModel = pickModel;
root.guitarFinger = (o) => Object.assign(FINGER, o);
root.guitarFriction = (g, a, n, mu, tr) => { FRIC_GAIN = g; FRIC_AIR = a; if (n != null) FRIC_NORMAL = n; if (mu) FRIC_MU = mu; if (tr != null) TR_GAIN = tr; };
root.guitarShore = { toEs: shoreToEs, fromEs: esToShore };


})(typeof globalThis !== 'undefined' ? globalThis : this);
