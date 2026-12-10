// Crest: a voice through a long airway, after Jan Brascamp's crane and Parasaurolophus model
// (https://janbrascamp.github.io/windpipes-and-crests/).
//
// The airway is one uniform tube, closed at the voice and open at the far end, as on Jan's page:
// resonances at odd multiples of c / 4L. It is a digital waveguide: the voice goes in at the closed end,
// a wave runs to the open end, part of it leaves (that is what you hear), the rest reflects back
// inverted and a little duller, and loses a bit to the walls on the way.
//
// Before the tube, the voice is pitch-shifted ("pitch", the size of the source) and, with "capture",
// pulled onto the tube's resonances: 0 leaves the voice's own melody (the tube only colours it, like a
// human voice), 1 locks it to the nearest resonance, so glides turn into steps (like a trumpet).
// On Jan's page, narrow passages capture and wide ones only pull a little.
//
// A sealed dongle (dongle.json): this file is all the code it has, and it runs only on the audio thread.
// AudioParams (k-rate): length (m), width (cm), loss (x a smooth tube), capture (0..1), pitch (semitones),
// mouth (0 open: the voice skips the crest, 1 shut: all through it), on (0 sleeps, 1 runs).

const C = 350;                       // speed of sound in warm, wet airway air, m/s (Jan's 2.6 m gives 34 Hz)

class Crest extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'length',  defaultValue: 2.6, minValue: 0.25, maxValue: 3.2, automationRate: 'k-rate' },
      { name: 'width',   defaultValue: 2.4, minValue: 0.6,  maxValue: 6,   automationRate: 'k-rate' },
      { name: 'loss',    defaultValue: 3,   minValue: 1,    maxValue: 10,  automationRate: 'k-rate' },
      { name: 'capture', defaultValue: 0.9, minValue: 0,    maxValue: 1,   automationRate: 'k-rate' },
      { name: 'pitch',   defaultValue: -10, minValue: -24,  maxValue: 12,  automationRate: 'k-rate' },
      { name: 'mouth',   defaultValue: 1,   minValue: 0,    maxValue: 1,   automationRate: 'k-rate' },
      { name: 'on',      defaultValue: 1,   minValue: 0,    maxValue: 1,   automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    const sr = sampleRate;
    this.sr = sr;
    // pitch shifter: a ring of the input, read by two heads that sweep and crossfade
    this.ring = new Float32Array(1 << 15); this.rmask = this.ring.length - 1; this.w = 0;
    this.win = Math.round(0.045 * sr);         // 45 ms grains
    this.minD = Math.round(0.002 * sr);
    this.phase = 0;
    this.ratio = 2 ** (-10 / 12);              // current shift, smoothed
    // pitch detector: YIN on the input, decimated to about 12 kHz
    this.dec = Math.max(1, Math.round(sr / 12000)); this.dsr = sr / this.dec;
    this.dbuf = new Float32Array(1024); this.dn = 0; this.dacc = 0; this.dk = 0; this.sinceYin = 0;
    this.lp1 = 0; this.lp2 = 0;
    this.f0 = 0; this.voiced = 0; this.k = -1;  // detected pitch, confidence, resonance we're locked to
    this.diff = new Float32Array(300);
    // the tube: one ring holding the pressure wave at the closed end
    this.tube = new Float32Array(1 << 13); this.tmask = this.tube.length - 1; this.tw = 0;
    this.N = 2 * 2.6 / C * sr;                 // round-trip delay in samples, smoothed
    this.refl = 0;                             // one-pole state of the open end's reflection
    this.dc1 = 0; this.dc2 = 0;                // DC blocker
    // level: keep the output about as loud as the voice going in (resonances can add 20 dB)
    this.inPow = 1e-6; this.outPow = 1e-6; this.gain = 1;
  }

  // YIN pitch estimate on the decimated buffer; returns [f0, confidence 0..1]
  yin() {
    const b = this.dbuf, n = b.length, half = 512, d = this.diff;
    const tMin = Math.floor(this.dsr / 600), tMax = Math.min(d.length - 1, Math.floor(this.dsr / 55));
    const start = (this.dn) % n;              // oldest sample
    let e = 0;
    for (let i = 0; i < half; i++) { const v = b[(start + i) % n]; e += v * v; }
    if (e < 1e-7 * half) return [0, 0];
    let run = 0, best = -1, bestV = 1;
    d[0] = 1;
    for (let t = 1; t <= tMax; t++) {
      let s = 0;
      for (let i = 0; i < half; i++) { const x = b[(start + i) % n] - b[(start + i + t) % n]; s += x * x; }
      run += s;
      d[t] = run > 0 ? s * t / run : 1;
      if (t >= tMin && t > 2 && d[t - 1] < 0.18 && d[t - 1] <= d[t - 2] && d[t - 1] <= d[t]) { best = t - 1; bestV = d[t - 1]; break; }
    }
    if (best < 0) {                            // no dip under the threshold: take the deepest, at low confidence
      for (let t = tMin; t <= tMax; t++) if (d[t] < bestV) { bestV = d[t]; best = t; }
      if (best < 0 || bestV > 0.45) return [0, 0];
    }
    // parabolic refinement
    const a = d[best - 1] ?? d[best], c = d[best + 1] ?? d[best], den = a - 2 * d[best] + c;
    const tt = best + (Math.abs(den) > 1e-9 ? 0.5 * (a - c) / den : 0);
    return [this.dsr / tt, Math.max(0, 1 - bestV * 2.5)];
  }

  process(inputs, outputs, P) {
    const out = outputs[0], ch = out[0];
    if (!ch) return true;
    const inp = inputs[0] && inputs[0][0];
    const on = P.on[0] >= 0.5;
    if (!on || !inp) {                         // asleep or nothing plugged in: silence, keep the tube quiet
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      if (!on) { this.tube.fill(0); this.refl = 0; }
      return true;
    }
    const sr = this.sr, L = P.length[0], width = P.width[0], loss = P.loss[0];
    const capture = P.capture[0], semis = P.pitch[0], mouth = P.mouth[0];
    const base = 2 ** (semis / 12);
    const F1 = C / (4 * L);

    // --- where should the pitch go? -------------------------------------------------------------
    // decimate the input into the detector's buffer, and run YIN every ~10 ms
    for (let i = 0; i < inp.length; i++) {
      // two one-pole lowpasses at ~3 kHz, then keep every dec-th sample
      const a = 1 - Math.exp(-2 * Math.PI * 3000 / sr);
      this.lp1 += a * (inp[i] - this.lp1); this.lp2 += a * (this.lp1 - this.lp2);
      if (++this.dk >= this.dec) { this.dk = 0; this.dbuf[this.dn % this.dbuf.length] = this.lp2; this.dn++; this.sinceYin++; }
    }
    if (this.sinceYin >= this.dsr * 0.01 && this.dn >= this.dbuf.length) {
      this.sinceYin = 0;
      const [f, conf] = this.yin();
      if (conf > 0.35 && f > 55 && f < 600) {
        // ignore octave flips: a new pitch an octave from the old one needs two votes in a row
        this.f0 = this.f0 > 0 ? this.f0 * 0.5 + f * 0.5 : f;
        if (Math.abs(Math.log2(f / this.f0)) > 0.4) this.f0 = f;
        this.voiced = Math.min(1, this.voiced + 0.35);
      } else this.voiced = Math.max(0, this.voiced - 0.25);
    }
    let target = base;
    if (capture > 0 && this.voiced > 0.3 && this.f0 > 0) {
      const f = this.f0 * base;                // where the shifted voice would sit
      // nearest odd resonance (2k+1) F1, with a little hysteresis so it doesn't flutter between two
      let k = Math.max(0, Math.round((f / F1 - 1) / 2));
      if (this.k >= 0 && this.k !== k) {
        const cur = (2 * this.k + 1) * F1, nxt = (2 * k + 1) * F1;
        if (Math.abs(Math.log(f / cur)) < 0.62 * Math.abs(Math.log(nxt / cur))) k = this.k;
      }
      this.k = k;
      const fk = (2 * k + 1) * F1;
      target = base * (fk / f) ** capture;
    } else if (this.voiced <= 0.3) this.k = -1;
    target = Math.min(4, Math.max(0.0625, target));
    // captured pitch moves in steps (fast), a free voice glides (slower)
    const glide = 1 - Math.exp(-inp.length / (sr * (0.004 + 0.03 * (1 - capture))));
    this.ratio *= (target / this.ratio) ** glide;

    // --- the tube's constants for this block ------------------------------------------------------
    const Nt = 2 * L / C * sr;
    const a = width / 200;                     // passage radius in metres
    // the open end lets high frequencies out and reflects the lows: a lowpass on the reflection,
    // with its corner near ka = 1
    const fc = Math.min(0.45 * sr, C / (2 * Math.PI * a));
    const ra = 1 - Math.exp(-2 * Math.PI * fc / sr);
    // walls: narrower and rougher passages lose more per round trip
    const g = Math.exp(-0.022 * loss * L / Math.max(0.4, width));
    const smoothN = 1 - Math.exp(-1 / (0.03 * sr));

    const W = this.win, minD = this.minD, ring = this.ring, rm = this.rmask, tube = this.tube, tm = this.tmask;
    const dPhase = (1 - this.ratio) / W;
    for (let i = 0; i < ch.length; i++) {
      // --- shift ---
      ring[this.w & rm] = inp[i];
      let ph = this.phase + dPhase; ph -= Math.floor(ph); this.phase = ph;
      let v = 0;
      for (let h = 0; h < 2; h++) {
        const p = h ? (ph + 0.5) % 1 : ph;
        const dly = minD + p * W, pos = this.w - dly, i0 = Math.floor(pos), fr = pos - i0;
        const s = ring[i0 & rm] * (1 - fr) + ring[(i0 + 1) & rm] * fr;
        const wgt = Math.sin(Math.PI * p);
        v += s * wgt * wgt;
      }
      this.w++;
      // --- tube ---
      this.N += (Nt - this.N) * smoothN;
      const N = this.N;
      // the wave arriving at the open end left the closed end N/2 ago; its reflection arrives back N ago
      let pos = this.tw - N, i0 = Math.floor(pos), fr = pos - i0;
      const back = tube[i0 & tm] * (1 - fr) + tube[(i0 + 1) & tm] * fr;   // what left N samples ago, now back at the voice
      this.refl += ra * (back - this.refl);    // the open end reflects lows, inverted
      const s = v - g * this.refl;             // closed end: reflects fully, adds the new voice
      tube[this.tw & tm] = s; this.tw++;
      pos = this.tw - 1 - N / 2; i0 = Math.floor(pos); fr = pos - i0;
      const atEnd = tube[i0 & tm] * (1 - fr) + tube[(i0 + 1) & tm] * fr;   // the wave reaching the open end now
      let y = atEnd - this.lpEnd(atEnd, ra);   // what leaves: the highs pass, part of the lows too
      y = mouth * y + (1 - mouth) * v;         // mouth open: the voice goes out without the crest
      // DC block
      const yy = y - this.dc1 + 0.995 * this.dc2; this.dc1 = y; this.dc2 = yy;
      // level match, slowly
      this.inPow += 0.0005 * (inp[i] * inp[i] - this.inPow);
      this.outPow += 0.0005 * (yy * yy - this.outPow);
      ch[i] = yy;
    }
    const want = Math.min(8, Math.max(0.05, Math.sqrt((this.inPow + 1e-9) / (this.outPow + 1e-9))));
    const gStep = this.gain * (want / this.gain) ** 0.05;
    for (let i = 0; i < ch.length; i++) {
      const gg = this.gain + (gStep - this.gain) * (i / ch.length);
      const x = ch[i] * gg;
      ch[i] = Math.tanh(x * 0.9) / 0.9;        // soft ceiling for the resonant peaks
    }
    this.gain = gStep;
    for (let c = 1; c < out.length; c++) out[c].set(ch);
    return true;
  }

  // a second one-pole matched to the reflection filter, on the arriving wave, so "leaves = arrives - reflected lows"
  lpEnd(x, ra) { this.endLp = (this.endLp || 0) + ra * (x - (this.endLp || 0)); return this.endLp * 0.7; }
}

registerProcessor('invisible-dongle-crest', Crest);
