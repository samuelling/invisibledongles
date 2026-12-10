// LiveSkratch's scratch engine (samuelling/scratcher, src/dsp.js), copied by tools/make_scratch.cjs, then the dongle.
// FLUTTER DSP core — shared by the AudioWorklet and the Node test harness.
// Control tone: s(θ) = cos θ + A3·cos(3θ + π/2), θ advancing at 2π·F0 per second at 1x.
//  • zero crossings (2 per cycle) give |speed|
//  • E[x·d³] (d = derivative) flips sign with direction, is invariant to gain, speed and polarity

const F0 = 1500;
const A3 = 0;
const TONE_PEAK = 0.89; // linear peak used when rendering the tone file
// Loudness envelope = lopsided triangle in log-amplitude: rises over 80% of 60 cycles (32 ms of file),
// falls over 20% (8 ms). The WOW plays reverse with forward-running fine structure, so direction
// is read from the loudness trend (slow vs fast, rising vs falling), never from waveform shape.
const AM_CYCLES = 60, AM_LN = Math.log(0.35), AM_RISE = 0.8;
const AM_SLOPE = -AM_LN / (AM_RISE * AM_CYCLES / F0);   // ln-units per second of file during the rise

function toneLogAmp(theta) {
  let u = theta / (2 * Math.PI * AM_CYCLES); u -= Math.floor(u);
  return u < AM_RISE ? AM_LN * (1 - u / AM_RISE) : AM_LN * (u - AM_RISE) / (1 - AM_RISE);
}
function toneSample(theta) {
  return Math.exp(toneLogAmp(theta)) * Math.sin(theta);
}

class ToneDecoder {
  // Speed: median zero-crossing interval. Direction: loudness trend vs. the expected rise slope.
  constructor(sr) {
    this.sr = sr; this.calib = 1; this.flip = false; this.gate = 0.0015;
    this.hpA = Math.exp(-2 * Math.PI * 8 / sr); this.hpX = 0; this.hpY = 0;
    this.prev = 0; this.env = 0; this.n = 0;
    this.state = 0; this.pendingZC = -1; this.lastTc = -1;
    this.halves = [Infinity, Infinity, Infinity, Infinity, Infinity]; this.halfT = Infinity;
    this.dir = 1; this.cand = 1; this.candN = 0; this.lastStat = 0; this.active = false;
    this.RING = 16384; this.Q = new Float64Array(this.RING); this.Lr = new Float32Array(this.RING); this.qAcc = 0;
    this.posInt = 0; this.v = 0; this.rawSpeed = 0;
    this.gainLn = null; this.gainCorr = 0; // optional: ln|H(f)| of any known filter ahead of the decoder
  }
  get H1() { return this.sr / (2 * F0 * this.calib); }
  process(xin) {
    const n = this.n++, M = this.RING - 1;
    const y = this.hpA * (this.hpY + xin - this.hpX); this.hpX = xin; this.hpY = y;
    const prev = this.prev; this.prev = y;
    const relT = Math.max(0.0015 * this.sr, 2.5 * Math.min(this.halfT, 0.04 * this.sr));
    this.env = Math.max(Math.abs(y), this.env * Math.exp(-1 / relT));
    if (this.qAcc > 1e6) { for (let i = 0; i < this.RING; i++) this.Q[i] -= this.qAcc; this.qAcc = 0; }
    this.qAcc += y * y; this.Q[n & M] = this.qAcc;
    this.active = this.env > this.gate;
    if (!this.active) {
      this.state = 0; this.lastTc = -1; this.halves.fill(Infinity); this.halfT = Infinity;
      this.v = 0; this.rawSpeed = 0; this.Lr[n & M] = -30; return 0;
    }
    if ((prev <= 0 && y > 0) || (prev >= 0 && y < 0)) { const den = prev - y; this.pendingZC = (n - 1) + (den !== 0 ? prev / den : 0); }
    const thr = 0.2 * this.env;
    let confirmed = false;
    if (this.state !== 1 && y > thr) { this.state = 1; confirmed = true; }
    else if (this.state !== -1 && y < -thr) { this.state = -1; confirmed = true; }
    if (confirmed && this.pendingZC >= 0) {
      if (this.lastTc >= 0) {
        const half = this.pendingZC - this.lastTc;
        if (half > 0.25) {
          this.halves.shift(); this.halves.push(half);
          const h = this.halves.filter(isFinite).sort((a, b) => a - b);
          this.halfT = h[h.length >> 1];
          this.rawSpeed = (this.sr / (2 * F0)) / this.halfT;
        }
      }
      this.lastTc = this.pendingZC;
    }
    let vmag = 0;
    if (this.lastTc >= 0 && this.halfT !== Infinity) {
      const tau = n - this.lastTc;
      vmag = this.H1 / Math.max(this.halfT, tau);
      if (tau > 0.12 * this.sr) vmag = 0;
    }
    // loudness over exactly one carrier period (ripple-free), in log units
    const W = Math.max(8, Math.min(4096, Math.round(this.halfT === Infinity ? 64 : 2 * this.halfT)));
    const E = n >= W ? (this.qAcc - this.Q[(n - W) & M]) / W : y * y;
    if (this.gainLn && (n & 15) === 0) this.gainCorr = vmag > 0 ? this.gainLn(F0 * this.calib * vmag) : 0;
    const L = 0.5 * Math.log(E + 1e-14) - this.gainCorr; this.Lr[n & M] = L;
    // trend over D samples, compared with the slope a forward rise would have at this speed
    const D = Math.min(8192, Math.max(2 * W, Math.round(0.001 * this.sr)));
    if (n >= D + W && vmag > 0.06) {
      const diff = L - this.Lr[(n - D) & M];
      const expct = AM_SLOPE * vmag * D / this.sr;
      let r = diff / expct; if (this.flip) r = -r;
      this.lastStat = r;
      let verdict = 0;
      if (r > 0.35 && r < 2.0) verdict = 1;        // slow rise  → forward
      else if (r < -0.35 && r > -2.0) verdict = -1; // slow fall  → backward
      else if (r < -2.6) verdict = 1;               // fast fall  → forward
      else if (r > 2.6) verdict = -1;               // fast rise  → backward
      if (verdict !== 0) {
        if (verdict === this.cand) this.candN++; else { this.cand = verdict; this.candN = 1; }
        if (this.candN >= Math.round(1.0 * D)) this.dir = this.cand;  // outlast a window straddling a rise/fall switch
      }
    }
    this.v = this.dir * vmag;
    this.posInt += this.v;
    return this.v;
  }
}

// The tape: live audio is recorded round a ring of `len` samples (16-bit, so 5 minutes of stereo is ~58 MB).
// The needle (play) can sit anywhere on what has been recorded, never ahead of now.
const SLOW_SPEED = 0.1;   // below this speed (1 = normal) the sound fades out towards a stop

class ScratchEngine {
  constructor(sr, seconds = 45) {
    this.sr = sr;
    this.setTape(seconds);
    this.w = 0;                  // absolute write count
    this.play = 0;               // absolute play position
    this.minLag = Math.round(0.0025 * sr);
    this.rate = 0;
    this.vs = 0;                 // smoothed velocity
    this.smoothMs = 2;
    this.lockEnabled = true;
    this.held = false;           // a hand is on the (virtual) record: follow it exactly, no 1x lock and no snap back
    this.locked = false;
    this.steadyCount = 0;
    this.mode = 'snap';          // 'snap' (Live: back to now after a scratch) | 'stay' (Record: the needle stays where you leave it)
    this.loopWhole = false;      // Loop over everything recorded, not just loopLen
    this.loopStop = false;       // Loop ends stop the needle (a run-out groove) instead of wrapping round
    this.snapDelay = Math.round(0.18 * sr);
    this.xfade = 0; this.xfadeLen = Math.round(0.025 * sr); this.xfadePos = 0;
    this.frozen = false; this.freezeW = 0; this.loopLen = Math.round(4 * sr);
    this.gain = 0; this.outGain = 1; this.slowG = 1;
    this.started = false;
    this.dcA = Math.exp(-2 * Math.PI * 6 / sr);
    this.dxL = 0; this.dyL = 0; this.dxR = 0; this.dyR = 0;
  }

  setSmooth(ms) { this.smoothMs = ms; }

  // a fresh, empty tape of `seconds`
  setTape(seconds) {
    this.len = Math.max(Math.round(2 * this.sr), Math.round(seconds * this.sr));
    this.L = new Int16Array(this.len); this.R = new Int16Array(this.len);
    this.w = 0; this.play = 0; this.started = false; this.frozen = false; this.xfade = 0;
    if (this.loopLen > this.len - 8) this.loopLen = this.len - 8;
  }
  ix(i) { const m = i % this.len; return m < 0 ? m + this.len : m; }

  readCh(buf, pos) {
    const i = Math.floor(pos), f = pos - i, S = 1 / 32767;
    const y0 = buf[this.ix(i - 1)] * S, y1 = buf[this.ix(i)] * S, y2 = buf[this.ix(i + 1)] * S, y3 = buf[this.ix(i + 2)] * S;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * f + c2) * f + c1) * f + y1;
  }

  jumpToLive() {
    if (this.frozen) return;
    this.xfadePos = this.w - this.minLag;
    this.xfade = 1;
  }

  // the loop actually in use: what was asked for, but never more than has been recorded
  get loopUsed() {
    const avail = Math.min(this.frozen ? this.freezeW : this.w, this.len) - 8;
    return Math.max(64, Math.min(this.loopWhole ? this.len - 8 : this.loopLen, avail));
  }

  setFrozen(on, loopSec) {
    if (loopSec) this.loopLen = Math.min(Math.round(loopSec * this.sr), this.len - 8);
    if (on && !this.frozen) { this.frozen = true; this.freezeW = this.w; }
    else if (!on && this.frozen) { this.frozen = false; this.jumpToLive(); }
  }

  get lag() { return (this.frozen ? this.freezeW : this.w) - this.play; }

  // v = decoder rate, fader = target gain (0..1), returns [l, r]
  step(inL, inR, v, fader, out) {
    if (!this.frozen) {
      const j = this.w % this.len;
      this.L[j] = Math.max(-1, Math.min(1, inL)) * 32767; this.R[j] = Math.max(-1, Math.min(1, inR)) * 32767;
      this.w++;
    }
    if (!this.started) { this.play = this.w - this.minLag; this.started = true; }

    const k = 1 - Math.exp(-1 / (Math.max(0.05, this.smoothMs) * 0.001 * this.sr));
    this.vs += (v - this.vs) * k;
    let rate = this.vs;

    // steady 1x lock (motor running, hands off)
    if (this.lockEnabled && !this.held) {   // steady time only counts once the hand is off
      const dev = Math.abs(this.vs - 1);
      if (dev < 0.03) this.steadyCount++; else this.steadyCount = 0;
      if (this.locked && dev > 0.06) this.locked = false;
      if (!this.locked && this.steadyCount > 0.2 * this.sr) this.locked = true;
      if (this.locked) rate = 1;
    } else { this.locked = false; this.steadyCount = 0; }
    this.rate = rate;
    // A pickup hears how fast the groove moves. Under a tenth of normal speed the sound fades with the square of the speed,
    // so a held record that trembles a little is a faint murmur, not the audio at full level in ultra slow motion.
    const slow = Math.abs(rate);
    this.slowG = slow >= SLOW_SPEED ? 1 : (slow / SLOW_SPEED) * (slow / SLOW_SPEED);

    this.play += rate;
    const top = (this.frozen ? this.freezeW : this.w);
    if (this.frozen) {
      const L = this.loopUsed, lo = top - L, hi = top - 2;
      if (this.loopStop) { if (this.play > hi) this.play = hi; if (this.play < lo) this.play = lo; }   // run-out: the needle stops at the ends
      else { while (this.play >= hi) this.play -= L; while (this.play < lo) this.play += L; }
    } else {
      const back = Math.min(this.w, this.len) - 4;           // only what has been recorded…
      if (this.play < top - back) this.play = top - back;
      if (this.play > top - this.minLag) this.play = top - this.minLag;   // …and never ahead of now (wins at start-up)
    }

    // snap back to live after a scratch, once the platter is steady again
    if (!this.frozen && this.mode === 'snap' && this.locked && this.xfade === 0 &&
        this.steadyCount > this.snapDelay && this.lag > this.minLag + 48) {
      this.jumpToLive();
    }

    let l = this.readCh(this.L, this.play), r = this.readCh(this.R, this.play);
    if (this.xfade > 0) {
      this.xfadePos += rate;
      if (this.xfadePos > this.w - this.minLag) this.xfadePos = this.w - this.minLag;
      const g = this.xfade / this.xfadeLen;
      const e = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, g));
      const l2 = this.readCh(this.L, this.xfadePos), r2 = this.readCh(this.R, this.xfadePos);
      l = l * (1 - e) + l2 * e; r = r * (1 - e) + r2 * e;
      this.xfade++;
      if (this.xfade > this.xfadeLen) { this.play = this.xfadePos; this.xfade = 0; }
    }

    // fader smoothing (~0.7 ms) keeps cuts crisp but click-free
    this.gain += (fader - this.gain) * 0.03;
    // DC blocker: a stopped record is silence, not a held sample
    this.dyL = this.dcA * (this.dyL + l - this.dxL); this.dxL = l;
    this.dyR = this.dcA * (this.dyR + r - this.dxR); this.dxR = r;
    const g = this.gain * this.outGain * this.slowG;
    out[0] = this.dyL * g; out[1] = this.dyR * g;
  }
}

function faderCurve(level, lo, hi) {
  const t = Math.max(0, Math.min(1, (level - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

if (typeof module !== 'undefined') module.exports = { F0, A3, AM_CYCLES, toneLogAmp, TONE_PEAK, toneSample, ToneDecoder, ScratchEngine, faderCurve };

// ---- Pilot-tone fader reader --------------------------------------------------
// The WOW's fader is set to cut the BEAT only; the beat is a steady pilot tone
// (~18 kHz). Its amplitude = fader position. The control tone (sample) is never cut.
const PILOT_HZ = 18000;

class Biquad {
  constructor() { this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = 0; this.z2 = 0; }
  notch(sr, f, q) {
    const w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
    this.b0 = 1 / a0; this.b1 = -2 * c / a0; this.b2 = 1 / a0; this.a1 = -2 * c / a0; this.a2 = (1 - al) / a0; return this;
  }
  lowpass(sr, f, q) {
    const w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
    this.b0 = (1 - c) / 2 / a0; this.b1 = (1 - c) / a0; this.b2 = (1 - c) / 2 / a0; this.a1 = -2 * c / a0; this.a2 = (1 - al) / a0; return this;
  }
  highpass(sr, f, q) {
    const w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
    this.b0 = (1 + c) / 2 / a0; this.b1 = -(1 + c) / a0; this.b2 = (1 + c) / 2 / a0; this.a1 = -2 * c / a0; this.a2 = (1 - al) / a0; return this;
  }
  // natural-log magnitude response at f Hz
  lnMag(sr, f) {
    const w = 2 * Math.PI * f / sr, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = this.b0 + this.b1 * c1 + this.b2 * c2, ni = -(this.b1 * s1 + this.b2 * s2);
    const dr = 1 + this.a1 * c1 + this.a2 * c2, di = -(this.a1 * s1 + this.a2 * s2);
    return 0.5 * Math.log((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-20);
  }
  process(x) { // transposed direct form II
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

class PilotReader {
  constructor(sr) {
    this.sr = sr;
    this.n1 = new Biquad(); this.n2 = new Biquad();
    this.mode = 'notch'; // a low-pass would rotate the 3rd harmonic's phase and flip direction above ~2x
    this.lp = [0, 1, 2].map(() => new Biquad());
    this.hp1 = new Biquad().highpass(sr, 12000, 0.54); this.hp2 = new Biquad().highpass(sr, 12000, 1.31);
    this.c = 1; this.s = 0; this.i1 = 0; this.q1 = 0; this.i2 = 0; this.q2 = 0;
    this.k = 1 - Math.exp(-2 * Math.PI * 700 / sr); // ~0.5 ms demod smoothing
    this.amp = 0;
    this.setFreq(PILOT_HZ);
    // calibration helpers
    this.hpPrev = 0; this.zc = 0; this.hpN = 0; this.hpSq = 0;
  }
  setFreq(f) {
    this.f = Math.min(f, this.sr * 0.45);
    const q = 0.8; // two wide notches: robust to the fader's on/off splatter
    this.n1.notch(this.sr, this.f, q); this.n2.notch(this.sr, this.f, q);
    // 6th-order Butterworth low-pass well below the pilot (kills it and most of its gating splatter)
    const fc = Math.min(10000, this.f * 0.55), qs = [0.5176, 0.7071, 1.9319];
    this.lp.forEach((b, i) => b.lowpass(this.sr, fc, qs[i]));
    const w = 2 * Math.PI * this.f / this.sr; this.cw = Math.cos(w); this.sw = Math.sin(w);
  }
  // returns the control signal with the pilot notched out; updates this.amp
  process(x) {
    // rotating phasor local oscillator
    const c = this.c * this.cw - this.s * this.sw, s = this.s * this.cw + this.c * this.sw;
    const g = 1.5 - 0.5 * (c * c + s * s); this.c = c * g; this.s = s * g;
    const k = this.k;
    this.i1 += (x * c - this.i1) * k; this.q1 += (x * s - this.q1) * k;
    this.i2 += (this.i1 - this.i2) * k; this.q2 += (this.q1 - this.q2) * k;
    this.amp = 2 * Math.sqrt(this.i2 * this.i2 + this.q2 * this.q2);
    // calibration: frequency + level of whatever lives above 12 kHz
    const h = this.hp2.process(this.hp1.process(x));
    if ((this.hpPrev <= 0 && h > 0)) this.zc++;
    this.hpPrev = h; this.hpN++; this.hpSq += h * h;
    if (this.mode === 'notch') return this.n2.process(this.n1.process(x));
    return this.lp[2].process(this.lp[1].process(this.lp[0].process(x)));
  }
  lnGain(f) { return this.n1.lnMag(this.sr, f) + this.n2.lnMag(this.sr, f); }
  resetMeasure() { this.zc = 0; this.hpN = 0; this.hpSq = 0; }
  measured() { return { hz: this.hpN ? this.zc * this.sr / this.hpN : 0, amp: this.hpN ? Math.sqrt(2 * this.hpSq / this.hpN) : 0 }; }
}

if (typeof module !== 'undefined') Object.assign(module.exports, { PILOT_HZ, Biquad, PilotReader });

// ---------- stereo timecode (Serato / Traktor / LiveSkratch stereo): relative-mode quadrature decoder ----------
// Same carrier on both channels a quarter-cycle apart: the pair traces a circle whose angle is the position within
// a carrier cycle and whose turning direction is the platter's. Only speed and direction are needed here.
class QuadDecoder {
  constructor(sr) {
    this.sr = sr; this.carrierHz = 1000; this.flip = false; this.gate = 0.0015; this.balance = 1;
    this.hpA = 0; this.hpFor = -1;
    this.xL = 0; this.yL = 0; this.xR = 0; this.yR = 0;
    this.env = 0; this.active = false; this.prevPhase = 0; this.havePrev = false; this.phi = 0;
    this.RING = 8192; this.ring = new Float64Array(this.RING); this.n = 0; this.filled = 0;
    this.v = 0; this.dir = 1; this.rawSpeed = 0; this.posInt = 0; this.levelL = 0; this.levelR = 0;
  }
  process(l, r) {
    const sr = this.sr, M = this.RING - 1;
    if (this.carrierHz !== this.hpFor) { this.hpFor = this.carrierHz; this.hpA = Math.exp(-2 * Math.PI * Math.max(5, 0.02 * this.carrierHz) / sr); }
    const a = this.hpA * (this.yL + l - this.xL); this.xL = l; this.yL = a;
    const b0 = this.hpA * (this.yR + r - this.xR); this.xR = r; this.yR = b0;
    const b = b0 * this.balance;
    this.levelL += (a * a - this.levelL) * 0.0005; this.levelR += (b0 * b0 - this.levelR) * 0.0005;
    const mag = Math.sqrt(a * a + b * b);
    const relT = Math.max(0.002 * sr, 3 * sr / Math.max(50, this.carrierHz));
    this.env = Math.max(mag, this.env * Math.exp(-1 / relT));
    this.active = this.active ? this.env > this.gate : this.env > 2 * this.gate;  // hysteresis
    if (!this.active) {
      this.havePrev = false; this.v = 0; this.rawSpeed = 0;
      this.ring[this.n & M] = this.phi; this.n++; this.filled = 0;
      return 0;
    }
    if (mag < 0.5 * this.gate) { this.ring[this.n & M] = this.phi; this.n++; this.posInt += this.v; return this.v; }
    const p = Math.atan2(a, b);   // Serato / Traktor convention: forward = right channel leads left by a quarter cycle
    if (this.havePrev) {
      let d = p - this.prevPhase;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      this.phi += d;
    }
    this.prevPhase = p; this.havePrev = true;
    this.ring[this.n & M] = this.phi;
    const W = Math.max(4, Math.min(4096, Math.round(sr / this.carrierHz)));
    if (++this.filled > W) {
      let s = (this.phi - this.ring[(this.n - W) & M]) / (2 * Math.PI * W * this.carrierHz / sr);
      if (this.flip) s = -s;
      this.v = s; this.rawSpeed = Math.abs(s);
      if (Math.abs(s) > 0.02) this.dir = s > 0 ? 1 : -1;
    }
    this.n++;
    this.posInt += this.v;
    return this.v;
  }
}
if (typeof module !== 'undefined') module.exports.QuadDecoder = QuadDecoder;

// ---- the dongle (Invisible Dongles) ----
// Whatever comes in is recorded onto a 20-second virtual tape and played back from a virtual platter.
// Hands off, a motor holds the platter at normal speed and the needle snaps back to now after a scratch.
// "Hand on the record" holds it at "Platter speed" (0 stops it, negative runs backwards): hand that knob
// to Invisible Hands or an LFO to scratch. "Auto scratch" moves a hand back and forth by itself
// ("Reach" is how far), and "Transformer" chops the fader in time with it.
class ScratchDongle extends AudioWorkletProcessor {
  constructor() {
    super();
    this.eng = new ScratchEngine(sampleRate, 20); this.eng.setSmooth(3);
    this.K = { hand: 0, speed: 0, auto: 0, reach: 1.5, transform: 0, fader: 1 };
    this.ph = 0; this.v = 1; this.tmp = [0, 0]; this.asleep = false;
    this.port.onmessage = e => { const m = e.data; if (m.t === 'set') this.K[m.id] = m.v; else if (m.t === 'sleep') this.asleep = !!m.v; };
  }
  process(inputs, outputs) {
    const inp = inputs[0] || [], out = outputs[0], oL = out[0], oR = out[1] || out[0], n = oL.length, sr = sampleRate;
    if (this.asleep) { oL.fill(0); if (oR !== oL) oR.fill(0); return true; }
    const iL = inp[0], iR = inp[1] || inp[0], K = this.K, e = this.eng, tmp = this.tmp;
    const auto = K.auto > 0.05, held = auto || K.hand >= 0.5;
    const k = 1 - Math.exp(-1 / ((held ? 0.002 : 0.09) * sr));     // a hand grips at once; the motor takes a moment
    e.held = held;
    for (let i = 0; i < n; i++) {
      let target = 1, fader = K.fader;
      if (auto) {
        this.ph += K.auto / sr; if (this.ph >= 1) this.ph -= 1;
        target = K.reach * Math.sin(2 * Math.PI * this.ph) * Math.PI;   // a hand pushing the record back and forth
        if (K.transform >= 0.5) fader *= (Math.floor(this.ph * 8) & 1) ? 0 : 1;
      } else if (K.hand >= 0.5) target = K.speed;
      this.v += (target - this.v) * k;
      e.step(iL ? iL[i] : 0, iR ? iR[i] : 0, this.v, fader, tmp);
      oL[i] = tmp[0]; if (oR !== oL) oR[i] = tmp[1];
    }
    return true;
  }
}
registerProcessor('invisible-dongle-scratch', ScratchDongle);
