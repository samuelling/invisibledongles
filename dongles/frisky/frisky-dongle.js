// Frisky as a sealed dongle. frisky-engine.js (Frisky's own physical model) is loaded first and left on
// globalThis; this adds notes. The cylinder turns steadily on a quiet motor, and each note puts a pin on it
// just ahead of a tine tuned to that note (the least recently used one, where the comb has two), so the
// pin plucks the tine exactly as in the box: lift, slide, release. The pin is pulled out once it has passed.
// "Touch" sets how fast the cylinder turns: slow is softer and later, fast is snappier.
// The solved boxes arrive as data (frisky-boxes.json). Runs only on the audio thread.
const TWO_PI = Math.PI * 2;
const wrapPi = x => { x = x % TWO_PI; if (x > Math.PI) x -= TWO_PI; else if (x <= -Math.PI) x += TWO_PI; return x; };
const BOXES = ['swiss', 'keepsake'];
const LISTEN = ['inear', 'speakers'];
function revive(o) {
  if (Array.isArray(o)) return o.map(revive);
  if (!o || typeof o !== 'object') return o;
  const k = Object.keys(o);
  if (k.length === 1 && k[0][0] === '$') {
    const a = o[k[0]];
    return k[0] === '$i32' ? Int32Array.from(a) : k[0] === '$u8' ? Uint8Array.from(a) : k[0] === '$f32' ? Float32Array.from(a)
      : k[0] === '$i16' ? Int16Array.from(a) : k[0] === '$u32' ? Uint32Array.from(a) : Float64Array.from(a);
  }
  const r = {}; for (const x of k) r[x] = revive(o[x]); return r;
}

class FriskyDongle extends globalThis.FriskyEngine {
  constructor() {
    super();
    this.boxes = null; this.box = null; this.used = null; this.k = 0; this.sleeping = false;
    this.K = { box: 0, touch: 0.5, listen: 0, noise: 0.3, level: 0.9 };
    this.wait = []; this.port.onmessage = e => this.timed(e.data);
  }
  dmsg(m) {
    if (m.t === 'data' && m.name === 'boxes') { this.boxes = m.value; this.useBox(); return; }
    if (m.t === 'set') {
      this.K[m.id] = m.v;
      if (m.id === 'box') this.useBox();
      else this.apply();
      return;
    }
    if (m.t === 'sleep') { this.sleeping = !!m.v; return; }
    if (m.t === 'on') this.pluck(m.note);
    // a music box lets its tines ring: note off does nothing
  }
  useBox() {
    if (!this.boxes) return;
    const key = BOXES[Math.round(this.K.box)] || 'swiss';
    if (this.box && this.box.key === key) return;
    const b = this.boxes[key]; if (!b) return;
    if (!b.revived) { b.patch = revive(b.patch); b.revived = true; }
    this.box = { key, notes: b.notes };
    this.onMessage({ type: 'patch', patch: b.patch });
    this.used = new Float64Array(b.notes.length);
    this.drv.mode = 'motor'; this.drv.brake = false;
    this.onMessage({ type: 'hamster', inWheel: false, silent: true, stopWheel: true });
    this.apply();
  }
  apply() {
    // touch 0..1: the pin takes 80 ms (soft) down to 15 ms (snappy) to reach release
    const g = this.p && this.p.geom;
    if (g) this.drv.motorOmega = Math.abs(g.winStart) / (0.08 * Math.pow(15 / 80, this.K.touch));
    this.onMessage({ type: 'binaural', bin: { mode: LISTEN[Math.round(this.K.listen)] || 'inear' } });
    this.onMessage({ type: 'noise', value: this.K.noise });
    this.onMessage({ type: 'gain', value: 8 * this.K.level });     // tines are quiet: Level 1 is about 18 dB over Frisky's own
  }
  pluck(note) {
    if (!this.box || !this.p) return;
    const N = this.box.notes, lo = Math.min(...N), hi = Math.max(...N);
    let n = Math.round(note); while (n < lo) n += 12; while (n > hi) n -= 12;
    let best = -1;
    for (let i = 0; i < N.length; i++) if (N[i] === n && (best < 0 || this.used[i] < this.used[best])) best = i;
    if (best < 0) {                                     // a diatonic comb may lack the note: take the nearest tine
      let d = 99; for (let i = 0; i < N.length; i++) if (Math.abs(N[i] - n) < d) { d = Math.abs(N[i] - n); best = i; }
    }
    this.used[best] = ++this.k;
    const g = this.p.geom, th = this.drv.thetaMod;
    let a = th - g.winStart + 0.004; a = ((a % TWO_PI) + TWO_PI) % TWO_PI;   // just ahead of first contact
    this.p.tines.pins[best] = Float64Array.of(a);
    this.ptr[best] = 0; this.asleep[best] = 0;
  }
  // notes with a time ahead wait here for the block they fall in (same timing in every browser; the manifest says timed)
  timed(m) {
    if ((m.t === 'on' || m.t === 'off') && m.time > currentTime) { let i = this.wait.length; while (i && this.wait[i - 1].time > m.time) i--; this.wait.splice(i, 0, m); return; }
    if (m.t === 'alloff' || (m.t === 'sleep' && m.v)) this.wait.length = 0;
    this.dmsg(m);
  }
  due(n) { const end = currentTime + n / sampleRate; while (this.wait.length && this.wait[0].time < end) this.dmsg(this.wait.shift()); }
  process(inputs, outputs) {
    this.due(outputs[0][0].length);
    if (this.sleeping || !this.p) { for (const ch of outputs[0]) ch.fill(0); return true; }
    // pull out pins that have passed their tine, so the cylinder doesn't come round and pluck again
    const pins = this.p.tines.pins, th = this.drv.thetaMod, end = this.p.geom.winEnd + 0.05;
    for (let i = 0; i < pins.length; i++) {
      if (pins[i].length) { const d = wrapPi(th - pins[i][0]); if (d > end && d < Math.PI) pins[i] = new Float64Array(0); }
    }
    return super.process(inputs, outputs);
  }
}
registerProcessor('invisible-dongle-frisky', FriskyDongle);
