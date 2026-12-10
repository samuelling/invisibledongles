// Node harness: run the crest worklet on a test signal, write a WAV, report pitch track + spectrum peaks.
import fs from 'fs';
const sr = 48000;
let Proc;
globalThis.sampleRate = sr;
globalThis.AudioWorkletProcessor = class {};
globalThis.registerProcessor = (n, c) => { Proc = c; };
await import(process.argv[2] || new URL('../dongles/crest/crest-worklet.js', import.meta.url).href);
const params = JSON.parse(process.argv[3] || '{}');
const kind = process.argv[4] || 'glide';
const dur = 4, n = sr * dur;
const x = new Float32Array(n);
let ph = 0;
for (let i = 0; i < n; i++) {
  const t = i / sr;
  const f = kind === 'glide' ? 100 * 2 ** (t / dur) : 150 * (1 + 0.03 * Math.sin(2 * Math.PI * 5 * t));
  ph += f / sr; ph -= Math.floor(ph);
  // a glottal-ish pulse train: sawtooth, lowpassed by a formant-ish emphasis
  x[i] = 0.3 * (2 * ph - 1);
}
const p = new Proc();
const defs = Object.fromEntries(Proc.parameterDescriptors.map(d => [d.name, new Float32Array([params[d.name] ?? d.defaultValue])]));
const y = new Float32Array(n);
for (let o = 0; o < n; o += 128) {
  const out = [[new Float32Array(128)]];
  p.process([[x.subarray(o, o + 128)]], out, defs);
  y.set(out[0][0], o);
}
// pitch track of output via autocorrelation every 0.25 s
function f0(buf, s, len) {
  let best = 0, bl = 0;
  for (let lag = Math.floor(sr / 800); lag < sr / 25; lag++) {
    let c = 0, e1 = 0, e2 = 0;
    for (let i = 0; i < len; i++) { const a = buf[s + i], b = buf[s + i + lag]; c += a * b; e1 += a * a; e2 += b * b; }
    const r = c / Math.sqrt(e1 * e2 + 1e-12);
    if (r > best) { best = r; bl = lag; }
  }
  return [sr / bl, best];
}
const track = [];
for (let t = 0.5; t < dur - 0.2; t += 0.25) { const [f, r] = f0(y, Math.floor(t * sr), 4096); track.push(`${t.toFixed(2)}s:${f.toFixed(0)}`); }
let pk = 0, rms = 0; for (const v of y) { pk = Math.max(pk, Math.abs(v)); rms += v * v; }
console.log('peak', pk.toFixed(3), 'rms', Math.sqrt(rms / n).toFixed(3), 'nan', y.some(Number.isNaN));
console.log(track.join(' '));
// WAV
const buf = Buffer.alloc(44 + n * 2);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(y[i] * 32767))), 44 + i * 2);
fs.writeFileSync(process.argv[5] || '/tmp/out.wav', buf);
