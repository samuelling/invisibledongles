// Builds the Orbitakt dongle's worklet: Orbitakt's drum and dub engine (samuelling/orbitakt, web/src/dsp.js),
// unchanged, followed by the dongle's processor below. Orbitakt's sky reading needs the live satellite
// catalog, which a sealed dongle can't fetch, so here the kit is played from keys.
//   node tools/make_orbitakt.cjs /path/to/orbitakt
const fs = require('fs'), path = require('path');
const src = path.resolve(process.argv[2] || '../orbitakt');
const dsp = fs.readFileSync(path.join(src, 'web/src/dsp.js'), 'utf8');
const proc = `
// ---- the dongle (Invisible Dongles) ----
// Every octave is the whole kit; going up an octave retunes it. In each octave:
//   C kick · C# kick, short · D rimshot · D# rimshot, high · E hat · F hat, bright
//   F# gated hat · G gated hat, high · G# glass ping · A ping · A# ping, high · B gong
// The dub echo is Orbitakt's own; a small plate stands in for its convolution plate.
const KIT = [['kick', 1, 1], ['kick', 1.5, 0.7], ['rim', 4, 1], ['rim', 6, 1], ['hat', 8, 1], ['hat', 12, 1],
  ['gatedHat', 8, 1], ['gatedHat', 12, 1], ['ping', 16, 1], ['ping', 20, 1], ['ping', 24, 1], ['gong', 2, 1]];
class Plate {
  constructor(sr) {
    const k = sr / 44100, mk = n => ({ b: new Float32Array(Math.max(8, Math.round(n * k))), i: 0, f: 0 });
    this.c = [[1557, 1617, 1491, 1422], [1580, 1640, 1514, 1445]].map(s => s.map(mk));
    this.a = [[225, 556], [248, 579]].map(s => s.map(mk));
  }
  run(x, s) {
    let y = 0;
    for (const c of this.c[s]) { const o = c.b[c.i]; c.f = o * 0.55 + c.f * 0.45; c.b[c.i] = x + c.f * 0.86; c.i = (c.i + 1) % c.b.length; y += o; }
    for (const a of this.a[s]) { const o = a.b[a.i]; a.b[a.i] = y + o * 0.5; a.i = (a.i + 1) % a.b.length; y = o - y; }
    return y;
  }
}
class OrbitaktDongle extends AudioWorkletProcessor {
  constructor() {
    super();
    this.d = new OrbitDSP(sampleRate);
    this.d.setParam('master', 1); this.d.setParam('run', 0);
    this.K = { dub: 0.55, bpm: 86, plate: 0.5, dust: 0, bright: 0.5, level: 0.9 };
    this.apply(); this.q = []; this.pan = 0; this.asleep = false;
    this.plate = new Plate(sampleRate); this.vl = new Float32Array(128); this.vr = new Float32Array(128);
    this.seed = 0x9e3779b9;                     // its own dice, seeded, so every copy pans the same hits the same way
    this.wait = []; this.port.onmessage = e => this.timed(e.data);
  }
  msg(m) {
    if (m.t === 'set') { this.K[m.id] = m.v; this.apply(); }
    else if (m.t === 'on') this.q.push([m.note, m.vel == null ? 0.8 : m.vel]);
    else if (m.t === 'sleep') this.asleep = !!m.v;
    else if (m.t === 'seed') this.seed = (m.v >>> 0) || 1;
  }
  rnd() { let x = this.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.seed = x >>> 0; return this.seed / 4294967296; }
  // notes with a time ahead wait here for the block they fall in (same timing in every browser; the manifest says timed)
  timed(m) {
    if ((m.t === 'on' || m.t === 'off') && m.time > currentTime) { let i = this.wait.length; while (i && this.wait[i - 1].time > m.time) i--; this.wait.splice(i, 0, m); return; }
    if (m.t === 'alloff' || (m.t === 'sleep' && m.v)) this.wait.length = 0;
    this.msg(m);
  }
  due(n) { const end = currentTime + n / sampleRate; while (this.wait.length && this.wait[0].time < end) this.msg(this.wait.shift()); }
  apply() {
    const d = this.d, K = this.K;
    d.setParam('dub', K.dub); d.setParam('bpm', K.bpm); d.setParam('dust', K.dust); d.setParam('master', K.level * 1.4);
    for (let t = 0; t < 4; t++) d.setBright(t, K.bright);
  }
  process(_, outputs) {
    const o = outputs[0], L = o[0], R = o[1] || o[0], n = L.length;
    this.due(n);
    if (this.asleep) { L.fill(0); if (R !== L) R.fill(0); return true; }
    const d = this.d;
    while (this.q.length) {
      const [note, vel] = this.q.shift();
      const nn = Math.round(note), pc = ((nn % 12) + 12) % 12, oct = Math.floor(nn / 12) - 1;
      const [kind, mul, vm] = KIT[pc];
      const f = 65.4 * Math.pow(2, oct - 4) * mul;   // the C4 octave: kick on 65 Hz, rimshot 262, hats 523, pings from 1047
      this.pan = -this.pan * 0.9 + (this.rnd() - 0.5) * 0.3;                  // hits wander a little across the stereo field
      d.chunkOffset = 0;
      d.trigger(kind, f, vel * vm, kind === 'kick' ? 0 : this.pan, this.K.bright);
    }
    if (this.vl.length !== n) { this.vl = new Float32Array(n); this.vr = new Float32Array(n); }
    d.render(n, L, R, this.vl, this.vr);
    const pg = this.K.plate * 0.06;
    for (let i = 0; i < n; i++) {
      const x = (this.vl[i] + this.vr[i]) * 0.5;
      L[i] = Math.tanh(L[i] + pg * this.plate.run(x, 0)); if (R !== L) R[i] = Math.tanh(R[i] + pg * this.plate.run(x, 1));
    }
    return true;
  }
}
registerProcessor('invisible-dongle-orbitakt', OrbitaktDongle);
`;
fs.writeFileSync(path.join(__dirname, '../dongles/orbitakt/orbitakt-worklet.js'),
  "// Orbitakt's drum and dub engine (samuelling/orbitakt, web/src/dsp.js), copied by tools/make_orbitakt.cjs, then the dongle.\n" + dsp + proc);
console.log('wrote dongles/orbitakt/orbitakt-worklet.js');
