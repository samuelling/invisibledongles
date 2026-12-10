// Acoustic as a sealed dongle: Acoustic's guitar engine (acoustic-dsp.js, loaded first) plus a small left hand.
// Notes that arrive within 25 ms of each other are one chord: they're laid onto strings the way a guitarist
// would finger them (low notes on low strings, each string once, frets kept low) and strummed low to high,
// or picked all at once with fingers. Releasing a key damps its string unless "Let ring" is on.
// Acoustic's own strumming patterns and room run in its page, so they stay in the app; here a small room
// stands in. Runs only on the audio thread.
const OPEN = [40, 45, 50, 55, 59, 64];
const BODIES = ['dreadnought', 'parlor', 'classical'];
const MICS = ['fret12', 'hole15', 'xy40', 'ears', 'behind'];

class Room {
  constructor(sr) {
    const k = sr / 44100, mk = n => ({ b: new Float32Array(Math.max(8, Math.round(n * k))), i: 0, f: 0 });
    this.c = [[1116, 1188, 1277, 1356], [1139, 1211, 1300, 1379]].map(side => side.map(mk));
    this.a = [[556, 441], [579, 464]].map(side => side.map(mk));
  }
  run(x, side) {
    let y = 0;
    for (const c of this.c[side]) { const o = c.b[c.i]; c.f = o * 0.6 + c.f * 0.4; c.b[c.i] = x + c.f * 0.82; c.i = (c.i + 1) % c.b.length; y += o; }
    for (const a of this.a[side]) { const o = a.b[a.i]; a.b[a.i] = y + o * 0.5; a.i = (a.i + 1) % a.b.length; y = o - y; }
    return y;
  }
}

class AcousticDongle extends AudioWorkletProcessor {
  constructor() {
    super();
    this.eng = new globalThis.GuitarEngine(sampleRate);
    this.P = { body: 0, hand: 0, speed: 0.035, bright: 0.55, mic: 0, room: 0.25, level: 0.8, ring: 0 };
    this.held = [null, null, null, null, null, null];     // the note each string is holding
    this.pending = []; this.gather = 0; this.asleep = false;
    this.room = new Room(sampleRate);
    this.wait = []; this.port.onmessage = e => this.timed(e.data);
  }
  msg(m) {
    if (m.t === 'set') {
      this.P[m.id] = m.v;
      if (m.id === 'body') this.eng.post({ type: 'params', params: { preset: BODIES[Math.round(m.v)] || 'dreadnought' } });
      if (m.id === 'bright') this.eng.post({ type: 'params', params: { brightness: m.v } });
      if (m.id === 'mic') this.eng.post({ type: 'params', params: { scene: { mics: MICS[Math.round(m.v)] || 'fret12', hold: 'seated' } } });
    } else if (m.t === 'on') {
      if (!this.pending.length) this.gather = currentTime + 0.025;
      this.pending.push({ note: Math.round(m.note), vel: m.vel == null ? 0.8 : m.vel });
    } else if (m.t === 'off') {
      const n = Math.round(m.note);
      this.pending = this.pending.filter(p => p.note !== n);
      this.held.forEach((h, s) => { if (h === n) { if (this.P.ring < 0.5) this.eng.post({ type: 'damp', s, time: 0.08 }); this.held[s] = null; } });
    } else if (m.t === 'alloff') {
      this.pending = []; this.held.fill(null); this.eng.post({ type: 'allOff' });
    } else if (m.t === 'sleep') { this.asleep = !!m.v; if (this.asleep) this.msg({ t: 'alloff' }); }
  }
  // lay a chord onto strings: ascending notes onto ascending strings, each string once, lowest fret that fits
  finger(notes) {
    const out = [], used = new Set();
    let lastS = -1;
    for (const { note, vel } of notes.sort((a, b) => a.note - b.note)) {
      let n = note; while (n < OPEN[0]) n += 12; while (n > OPEN[5] + 15) n -= 12;
      let best = -1, bestFret = 99;
      for (let s = 0; s < 6; s++) {
        if (used.has(s)) continue;
        const f = n - OPEN[s]; if (f < 0 || f > 15) continue;
        const score = f + (s <= lastS ? 30 : 0);         // keep the chord's order across the strings if possible
        if (score < bestFret) { bestFret = score; best = s; }
      }
      if (best < 0) continue;
      used.add(best); lastS = Math.max(lastS, best);
      out.push({ s: best, midi: n, vel });
    }
    return out.sort((a, b) => a.s - b.s);
  }
  strum() {
    const chord = this.finger(this.pending.splice(0));
    const finger = this.P.hand >= 0.5, now = currentTime;
    chord.forEach((c, k) => {
      this.held[c.s] = c.midi;
      this.eng.post({ type: 'pluck', s: c.s, midi: c.midi, vel: Math.max(0.05, Math.min(1, c.vel)), dir: 1,
        style: finger ? 'finger' : 'pick', t: now + 0.003 + (finger ? 0.004 * k : this.P.speed * k / Math.max(1, chord.length - 1) * (chord.length > 1 ? 1 : 0)) });
    });
  }
  // notes with a time ahead wait here for the block they fall in (same timing in every browser; the manifest says timed)
  timed(m) {
    if ((m.t === 'on' || m.t === 'off') && m.time > currentTime) { let i = this.wait.length; while (i && this.wait[i - 1].time > m.time) i--; this.wait.splice(i, 0, m); return; }
    if (m.t === 'alloff' || (m.t === 'sleep' && m.v)) this.wait.length = 0;
    this.msg(m);
  }
  due(n) { const end = currentTime + n / sampleRate; while (this.wait.length && this.wait[0].time < end) this.msg(this.wait.shift()); }
  process(_, outputs) {
    this.due(outputs[0][0].length);
    const o = outputs[0], L = o[0], R = o[1] || o[0], n = L.length;
    if (this.pending.length && currentTime >= this.gather) this.strum();
    if (this.eng.clock === 0) this.eng.clock = Math.round(currentTime * sampleRate);
    this.eng.render(L, R, n, 0, null, null);
    const rm = this.P.room, dry = 1 - 0.5 * rm, wet = 0.05 * rm, g = this.P.level * this.P.level * 1.5;
    for (let k = 0; k < n; k++) {
      const x = (L[k] + R[k]) * 0.5, l = dry * L[k] + wet * this.room.run(x, 0), r = dry * R[k] + wet * this.room.run(x, 1);
      L[k] = Math.tanh(l * g); if (R !== L) R[k] = Math.tanh(r * g);
    }
    return true;
  }
}
registerProcessor('invisible-dongle-acoustic', AcousticDongle);
