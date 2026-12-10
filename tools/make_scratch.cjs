// Builds the scratch dongle's worklet: LiveSkratch's scratch engine (samuelling/scratcher, src/dsp.js), unchanged,
// followed by the dongle's processor below, in one file (a worklet module has its own scope).
//   node tools/make_scratch.cjs /path/to/scratcher
const fs = require('fs'), path = require('path');
const src = path.resolve(process.argv[2] || '../scratcher');
const dsp = fs.readFileSync(path.join(src, 'src/dsp.js'), 'utf8');
const proc = `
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
`;
fs.writeFileSync(path.join(__dirname, '../dongles/scratch/scratch-worklet.js'),
  "// LiveSkratch's scratch engine (samuelling/scratcher, src/dsp.js), copied by tools/make_scratch.cjs, then the dongle.\n" + dsp + proc);
console.log('wrote dongles/scratch/scratch-worklet.js');
