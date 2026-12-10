// Runs a sealed dongle in Node the way a browser would: its worklet files in one shared scope, its data files
// posted in, knobs and notes as port messages. Prints each played note's pitch (spectrum peak) and level.
//   node tools/run_sealed.mjs <dongle folder> [notes,comma,separated] [{"knob": value}] [seconds]
import fs from 'fs'; import vm from 'vm'; import path from 'path';
const dir = path.resolve(process.argv[2]);
const notes = (process.argv[3] || '60').split(',').map(Number);
const knobs = JSON.parse(process.argv[4] || '{}');
const secs = +(process.argv[5] || 2);
const m = JSON.parse(fs.readFileSync(path.join(dir, 'dongle.json')));
const sr = 48000;
function fresh() {
  let Proc = null;
  const ctx = { sampleRate: sr, currentTime: 0, console, Math, Date, Float32Array, Float64Array, Int32Array, Uint8Array, Uint32Array, Array, Map, Set, Object, JSON, Number, String, Boolean, Error, isFinite, isNaN, parseInt, parseFloat };
  ctx.globalThis = ctx;
  ctx.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {}, onmessage: null }; } };
  ctx.registerProcessor = (n, c) => { if (n === m.processor) Proc = c; };
  vm.createContext(ctx);
  // ES-module worklets: inline their static imports (from the same folder) as plain scripts
  const load = f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/^import\s*\{[^}]*\}\s*from\s*['"]\.\/([^'"]+)['"];?/gm, (_, g) => load(g).replace(/^export\s+/gm, ''));
  for (const f of [].concat(m.worklet)) vm.runInContext('{\n' + load(f) + '\n}', ctx, { filename: f });   // each module its own scope
  const p = new Proc({});
  const descs = Proc.parameterDescriptors || [];
  const P = Object.fromEntries(descs.map(d => [d.name, new Float32Array([d.defaultValue])]));
  const send = msg => p.port.onmessage && p.port.onmessage({ data: msg });
  for (const k of Object.keys(m.data || {})) send({ t: 'data', name: k, value: JSON.parse(fs.readFileSync(path.join(dir, m.data[k]))) });
  const all = Object.assign(Object.fromEntries(m.params.map(q => [q.id, q.value])), knobs);
  for (const [id, v] of Object.entries(all)) { if (P[id]) P[id][0] = v; else send({ t: 'set', id, v }); }
  return { p, P, ctx, send };
}
function render(d, s, input) {
  const n = Math.ceil(s * sr / 128) * 128, y = new Float32Array(n);
  for (let o = 0; o < n; o += 128) {
    d.ctx.currentTime = o / sr;
    const out = [[new Float32Array(128), new Float32Array(128)]];
    d.p.process(input ? [[input(o)]] : [], out, d.P); y.set(out[0][0], o);
  }
  return y;
}
const rms = y => Math.sqrt(y.reduce((a, v) => a + v * v, 0) / Math.max(1, y.length));
function peak(y) { const N = 16384, s = Math.max(0, y.length - N - sr / 4); let best = 0, bf = 0;
  for (let f = 60; f < 2500; f += 0.5) { let re = 0, im = 0; const w = 2 * Math.PI * f / sr;
    for (let i = 0; i < N; i += 2) { const a = y[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); re += a * Math.cos(w * i); im += a * Math.sin(w * i); }
    const mm = re * re + im * im; if (mm > best) { best = mm; bf = f; } } return bf; }
const t0 = Date.now();
if (m.notes) {
  for (const note of notes) {
    const d = fresh(); d.send({ t: 'on', note, vel: 0.8 }); const y = render(d, secs);
    const want = 440 * 2 ** ((note - 69) / 12), got = peak(y);
    const env = [0, 0.25, 0.5, 1, 1.5].filter(t => t < secs).map(t => rms(y.subarray(t * sr, (t + 0.25) * sr)).toFixed(3)).join(' ');
    console.log(`note ${note}: want ${want.toFixed(1)} Hz, loudest ${got.toFixed(1)} Hz, level ${env}, nan ${y.some(Number.isNaN)}`);
  }
  if (notes.length > 1) { const d = fresh(); for (const note of notes) d.send({ t: 'on', note, vel: 0.8 }); const y = render(d, secs); console.log('all together: level', rms(y).toFixed(3), 'max', Math.max(...y.map(Math.abs)).toFixed(3)); }
} else {
  const d = fresh(); let ph = 0;
  const y = render(d, secs, o => { const b = new Float32Array(128); for (let i = 0; i < 128; i++) { ph += 140 / sr; ph -= Math.floor(ph); b[i] = 0.3 * (2 * ph - 1); } return b; });
  console.log(`effect on a 140 Hz buzz: level ${rms(y.subarray(sr / 2)).toFixed(3)}, loudest ${peak(y).toFixed(1)} Hz, nan ${y.some(Number.isNaN)}`);
}
console.log(`(${((Date.now() - t0) / 1000).toFixed(1)} s to compute)`);
