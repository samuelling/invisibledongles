// Pre-solves the glass dongle's harp with GlassHouse's physics (samuelling/glasshouse, src/physics.js):
// eight lead-crystal Bordeaux glasses, sized four semitones apart, and the wet modes of each at every
// MIDI note its water can reach. Writes dongles/glass/glass-table.json.
//   node tools/make_glass_table.cjs /path/to/glasshouse
const path = require('path'), fs = require('fs');
const P = require(path.resolve(process.argv[2] || '../glasshouse', 'src/physics.js'));
const S = P.makeService();
const mtof = m => 440 * 2 ** ((m - 69) / 12), ftom = f => 69 + 12 * Math.log2(f / 440);
const r5 = x => +x.toPrecision(6);
const keep = m => ({ key: m.key, n: m.n, omega: r5(m.omega), zeta: r5(m.zeta), rimV: r5(m.rimV), rimR: r5(m.rimR), rimA: r5(m.rimA), G: r5(m.G) });
const cfg = { shape: 'bordeaux', material: 'leadCrystal', tRim: 1.2e-3 };
const glasses = [];
for (let i = 0; i < 8; i++) {
  const T = 54 + 4 * i;
  const r = S.handle({ cmd: 'fit', id: i, hz: mtof(T), cfg });
  const hi = Math.floor(ftom(r.info.fDry) + 1e-6), lo = Math.ceil(ftom(r.info.fFull) - 1e-6);
  const notes = {};
  for (let m = lo; m <= hi; m++) {
    const w = S.handle({ cmd: 'tune', id: i, hz: mtof(m) });
    if (!w.inRange) continue;
    notes[m] = { fill: r5(w.wet.fill), modes: w.wet.modes.map(keep) };
  }
  glasses.push({ rimR: r5(r.info.rimR), scale: r5(r.info.scale), lo, hi, notes });
  console.log('glass', i, 'notes', lo, '..', hi, Object.keys(notes).length);
}
const out = path.join(__dirname, '../dongles/glass/glass-table.json');
fs.writeFileSync(out, JSON.stringify({ made: 'GlassHouse physics, lead-crystal Bordeaux glasses', glasses }));
console.log('wrote', out, fs.statSync(out).size, 'bytes');
