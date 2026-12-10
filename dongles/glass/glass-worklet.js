// Glass harp: eight simulated glasses (GlassHouse's physics). A note pours one of them to pitch and a
// fingertip rubs its rim (or a stick strikes it). Needs glass-dsp.js loaded first, in the same worklet scope.
// A sealed dongle (dongle.json): this and glass-dsp.js are all its code, and both run only on the audio
// thread. The note table (glass-table.json) arrives as a 'data' message; the room is a small reverb in here.
const TAU = Math.PI * 2;

// a small stereo room: four combs and two allpasses per side (tunings scaled from 44.1 kHz)
class Room {
  constructor(sr) {
    const k = sr / 44100, mk = n => ({ b: new Float32Array(Math.max(8, Math.round(n * k))), i: 0, f: 0 });
    this.c = [[1116, 1188, 1277, 1356], [1139, 1211, 1300, 1379]].map(side => side.map(mk));
    this.a = [[556, 441], [579, 464]].map(side => side.map(mk));
  }
  run(x, side) {
    let y = 0;
    for (const c of this.c[side]) { const o = c.b[c.i]; c.f = o * 0.7 + c.f * 0.3; c.b[c.i] = x + c.f * 0.84; c.i = (c.i + 1) % c.b.length; y += o; }
    for (const a of this.a[side]) { const o = a.b[a.i]; a.b[a.i] = y + o * 0.5; a.i = (a.i + 1) % a.b.length; y = o - y; }
    return y;
  }
}

class GlassHarp extends AudioWorkletProcessor {
  constructor() {
    super();
    this.table = null; this.voices = []; this.held = []; this.used = []; this.k = 0;
    this.P = { pressure: 1, speed: 1, wet: 1, strike: 0, room: 0.3, level: 0.9 };
    this.room = new Room(sampleRate); this.asleep = false;
    this.tL = new Float32Array(128); this.tR = new Float32Array(128); this.tail = 0;
    this.wait = []; this.port.onmessage = e => this.timed(e.data);
  }
  msg(m) {
    if (m.t === 'sleep') { this.asleep = !!m.v; if (this.asleep) this.msg({ t: 'alloff' }); return; }
    if (m.t === 'data' && m.name === 'table') {
      this.table = m.value;
      this.voices = this.table.glasses.map(() => { const v = new globalThis.GlassDSP.GlassVoice(sampleRate, { os: 2 }); v.gain = 1 / 1.2; return v; });
      this.held = this.voices.map(() => null); this.used = this.voices.map(() => 0);
      return;
    }
    if (m.t === 'set') {
      this.P[m.id] = m.v;
      const cond = this.P.wet >= 0.5 ? 'wet' : 'dry';
      this.voices.forEach((v, i) => { const h = this.held[i]; if (h && h.rub) v.setFinger({ FN: this.fn(h.vel, h.note), omega: this.om(h.note), cond }); });
      return;
    }
    if (!this.table) return;
    if (m.t === 'on') this.on(m.note, m.vel);
    else if (m.t === 'off') this.off(m.note);
    else if (m.t === 'alloff') this.voices.forEach((v, i) => { v.setFinger({ down: false }); this.held[i] = null; });
  }
  // Big, full glasses (the low notes) only sing under a slower, heavier finger, as real ones do, and
  // they're quieter: scale the finger and the level across the harp so every key speaks the same way.
  low(note) { return Math.min(1, Math.max(0, (64 - note) / 16)); }          // 1 at 48 and below, 0 from 64 up
  fn(vel, note) { return this.P.pressure * (0.5 + 1.6 * vel) / 1.62 * (1 + 2 * this.low(note)); }
  om(note) { return TAU * this.P.speed * (1 - 0.4 * this.low(note)); }
  on(note, vel) {
    const G = this.table.glasses;
    let n = Math.round(note);
    const lo = Math.max(50, G[0].lo), hi = G[G.length - 1].hi;   // below D3 the biggest glass jumps to a higher ring
    while (n < lo) n += 12; while (n > hi) n -= 12;
    this.off(n);
    // glasses that can reach it: a free one if possible, the one used longest ago otherwise
    let best = -1, bestScore = Infinity;
    G.forEach((g, i) => {
      if (!g.notes[n]) return;
      const score = (this.held[i] ? 1e12 : 0) + this.used[i];
      if (score < bestScore) { bestScore = score; best = i; }
    });
    if (best < 0) return;
    const v = this.voices[best], g = G[best];
    v.setModes(g.notes[n].modes, { split: 3e-4, alpha: 0.37, Rrim: g.rimR });
    this.used[best] = ++this.k;
    v.gain = (1 / 1.2) * (1 + 3 * this.low(n));
    const rub = this.P.strike < 0.5;
    this.held[best] = { note: n, vel, rub };
    if (rub) v.setFinger({ down: true, theta: -Math.PI / 2, omega: this.om(n), FN: this.fn(vel, n), cond: this.P.wet >= 0.5 ? 'wet' : 'dry' });
    else v.tap(Math.PI / 2, 2 + 10 * vel);
  }
  off(note) {
    const n = Math.round(note);
    this.held.forEach((h, i) => { if (h && h.note === n) { if (h.rub) this.voices[i].setFinger({ down: false }); this.held[i] = null; } });
  }
  // notes with a time ahead wait here for the block they fall in (same timing in every browser; the manifest says timed)
  timed(m) {
    if ((m.t === 'on' || m.t === 'off') && m.time > currentTime) { let i = this.wait.length; while (i && this.wait[i - 1].time > m.time) i--; this.wait.splice(i, 0, m); return; }
    if (m.t === 'alloff' || (m.t === 'sleep' && m.v)) this.wait.length = 0;
    this.msg(m);
  }
  due(n) { const end = currentTime + n / sampleRate; while (this.wait.length && this.wait[0].time < end) this.msg(this.wait.shift()); }
  process(inp, out) {
    this.due(out[0][0].length);
    const o = out[0], L = o[0], R = o[1] || o[0], n = L.length;
    L.fill(0); if (R !== L) R.fill(0);
    if (this.tL.length !== n) { this.tL = new Float32Array(n); this.tR = new Float32Array(n); }
    let any = false;
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i]; if (v.quiet()) continue;
      any = true;
      v.process(this.tL, this.tR, n);
      for (let k = 0; k < n; k++) { L[k] += this.tL[k]; R[k] += this.tR[k]; }
    }
    if (!any && this.tail-- <= 0) return true;                 // silent and the room has died away
    if (any) this.tail = Math.ceil(3 * sampleRate / n);
    const rm = this.P.room, dry = 1 - 0.55 * rm, wet = 0.9 * rm * 0.06, g = this.P.level * this.P.level * 1.4;
    for (let k = 0; k < n; k++) {
      const x = (L[k] + R[k]) * 0.5;
      const l = dry * L[k] + wet * this.room.run(x, 0), r = dry * R[k] + wet * this.room.run(x, 1);
      L[k] = Math.tanh(l * g * 1.1) / 1.1; if (R !== L) R[k] = Math.tanh(r * g * 1.1) / 1.1;
    }
    return true;
  }
}
registerProcessor('invisible-dongle-glass', GlassHarp);
