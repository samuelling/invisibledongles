// Runs the glass dongle's worklet in Node: plays notes on a fresh harp each time and prints the pitch
// each one sings at (the spectrum's peak) and how its level builds as the finger rubs.
import fs from 'fs'; import { createRequire } from 'module';
const sr = 48000; let Proc;
globalThis.sampleRate = sr; globalThis.currentTime = 0;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {}, onmessage: null }; } };
globalThis.registerProcessor = (n, c) => { Proc = c; };
const dir = new URL('../dongles/glass/', import.meta.url);
globalThis.GlassDSP = createRequire(import.meta.url)(new URL('glass-dsp.js', dir).pathname);
await import(new URL('glass-worklet.js', dir).href);
const table = JSON.parse(fs.readFileSync(new URL('glass-table.json', dir)));
const rms = y => Math.sqrt(y.reduce((a, v) => a + v * v, 0) / y.length);
function peak(y) {
  const N = 16384, s = y.length - N; let best = 0, bf = 0;
  for (let f = 80; f < 1500; f += 0.5) { let re = 0, im = 0; const w = 2 * Math.PI * f / sr;
    for (let i = 0; i < N; i += 2) { const a = y[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); re += a * Math.cos(w * i); im += a * Math.sin(w * i); }
    const m = re * re + im * im; if (m > best) { best = m; bf = f; } }
  return bf;
}
function play(note, set) {
  const p = new Proc(); p.port.onmessage({ data: { t: 'data', name: 'table', value: table } });
  for (const [id, v] of Object.entries(set || {})) p.port.onmessage({ data: { t: 'set', id, v } });
  p.port.onmessage({ data: { t: 'on', note, vel: 0.8 } });
  const n = Math.ceil(2.5 * sr / 128) * 128, y = new Float32Array(n);
  for (let o = 0; o < n; o += 128) { globalThis.currentTime = o / sr; const out = [[new Float32Array(128), new Float32Array(128)]]; p.process([], out); y.set(out[0][0], o); }
  return y;
}
let bad = 0;
for (const note of [50, 55, 60, 64, 69, 72, 79, 84]) {
  const y = play(note), want = 440 * 2 ** ((note - 69) / 12), got = peak(y), cents = 1200 * Math.log2(got / want);
  const env = [0, 0.5, 1, 1.5, 2].map(t => rms(y.subarray(t * sr, (t + 0.5) * sr)).toFixed(3)).join(' ');
  if (Math.abs(cents) > 30 || rms(y.subarray(1.5 * sr)) < 0.01) bad++;
  console.log(String(note).padStart(3), 'want', want.toFixed(1).padStart(6), 'sings', got.toFixed(1).padStart(6), `(${cents >= 0 ? '+' : ''}${cents.toFixed(0)} cents)`, 'level every 0.5 s', env);
}
const y = play(72, { strike: 1 });
console.log('struck C5 sings', peak(y).toFixed(1), 'level', rms(y.subarray(0, sr / 2)).toFixed(3), '->', rms(y.subarray(2 * sr)).toFixed(3));
console.log(bad ? bad + ' notes off' : 'all notes sing in tune');
process.exit(bad ? 1 : 0);
