// Glass harp: eight simulated glasses (GlassHouse's physics). A note pours one of them to pitch and a
// fingertip rubs its rim (or a stick strikes it). Needs glass-dsp.js loaded first, in the same worklet scope.
const TAU = Math.PI * 2;

class GlassHarp extends AudioWorkletProcessor {
  constructor() {
    super();
    this.table = null; this.voices = []; this.held = []; this.used = []; this.k = 0;
    this.P = { pressure: 1, speed: 1, wet: 1, strike: 0 };
    this.tL = new Float32Array(128); this.tR = new Float32Array(128);
    this.port.onmessage = e => this.msg(e.data);
  }
  msg(m) {
    if (m.t === 'table') {
      this.table = m.table;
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
  process(inp, out) {
    const o = out[0], L = o[0], R = o[1] || o[0], n = L.length;
    L.fill(0); if (R !== L) R.fill(0);
    if (this.tL.length !== n) { this.tL = new Float32Array(n); this.tR = new Float32Array(n); }
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i]; if (v.quiet()) continue;
      v.process(this.tL, this.tR, n);
      for (let k = 0; k < n; k++) { L[k] += this.tL[k]; R[k] += this.tR[k]; }
    }
    return true;
  }
}
registerProcessor('invisible-dongle-glass', GlassHarp);
