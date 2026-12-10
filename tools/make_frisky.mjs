// Builds the Frisky dongle from a checkout of samuelling/musicbox:
//  - solves two boxes with Frisky's own model builder (every tine FEM-tuned, the box, table and room) into
//    frisky-boxes.json, with no tune pinned on the cylinder
//  - copies Frisky's real-time engine (js/audio/musicbox-worklet.js) as frisky-engine.js with three changes:
//    the hamster import points next door, a 'motor' drive mode turns the cylinder steadily, and the engine
//    is left on globalThis instead of registered (frisky-dongle.js registers the dongle's processor)
//  - copies js/physics/hamster.js (the engine imports it; he stays out of his wheel here)
//   node tools/make_frisky.mjs /path/to/musicbox
import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url';
const src = path.resolve(process.argv[2] || '../musicbox');
const out = new URL('../dongles/frisky/', import.meta.url);
const imp = f => import(pathToFileURL(path.join(src, f)).href);
const { buildAll } = await imp('js/physics/build-worker.js');
const { DEFAULT_CONFIG } = await imp('js/physics/model.js');
const { BOX_PRESETS, COMBS } = await imp('js/physics/constants.js');

const boxes = {};
for (const key of ['swiss', 'keepsake']) {
  const cfg = { ...DEFAULT_CONFIG, ...BOX_PRESETS[key].set, sr: 48000 };
  const res = buildAll(cfg, { notes: [], bpm: 100 }, COMBS[cfg.comb].notes);
  const p = res.patch;
  for (const k in p.drive) if (typeof p.drive[k] === 'number' && !isFinite(p.drive[k])) p.drive[k] = 1;   // no tune: no nominal speed
  boxes[key] = { name: BOX_PRESETS[key].name, notes: res.combNotes, patch: p };
  console.log(key, res.combNotes.length, 'tines');
}
// typed arrays survive JSON as {"$f64": [...]}, revived on the audio thread
const tag = v => v instanceof Float64Array ? '$f64' : v instanceof Float32Array ? '$f32' : v instanceof Int32Array ? '$i32' : v instanceof Uint8Array ? '$u8' : v instanceof Int16Array ? '$i16' : v instanceof Uint32Array ? '$u32' : '$f64';
const json = JSON.stringify(boxes, (k, v) => ArrayBuffer.isView(v) ? { [tag(v)]: Array.from(v, x => +x.toPrecision(9)) } : v);
fs.writeFileSync(new URL('frisky-boxes.json', out), json);
console.log('frisky-boxes.json', json.length, 'bytes');

let eng = fs.readFileSync(path.join(src, 'js/audio/musicbox-worklet.js'), 'utf8');
const swap = (a, b) => { if (!eng.includes(a)) throw new Error('make_frisky: anchor not found: ' + a.slice(0, 60)); eng = eng.replace(a, b); };
swap("import { Hamster } from '../physics/hamster.js';", "import { Hamster } from './hamster.js';");
swap("  stepDrive() {\n    const d = this.drv, P = this.p.drive, dt = this.dt;", "  stepDrive() {\n    const d = this.drv, P = this.p.drive, dt = this.dt;\n" +
  "    if (d.mode === 'motor') {   // dongle: a quiet motor turns the cylinder at a steady speed\n" +
  "      d.omega = d.motorOmega || 3; const dm = d.omega * dt; d.theta += dm; d.thetaMod += dm; if (d.thetaMod >= TWO_PI) d.thetaMod -= TWO_PI; return;\n    }");
swap("(d.mode !== 'spring' && d.omega > 1e-4)", "(d.mode !== 'spring' && d.mode !== 'motor' && d.omega > 1e-4)");
swap("registerProcessor('musicbox', MusicBoxProcessor);", "globalThis.FriskyEngine = MusicBoxProcessor;   // dongle: frisky-dongle.js registers the processor");
fs.writeFileSync(new URL('frisky-engine.js', out), "// Frisky's music box engine (samuelling/musicbox, js/audio/musicbox-worklet.js), copied by tools/make_frisky.mjs\n// with a motor drive added and its registration left to frisky-dongle.js. Rebuild when Frisky changes.\n" + eng);
fs.copyFileSync(path.join(src, 'js/physics/hamster.js'), new URL('hamster.js', out));
console.log('frisky-engine.js, hamster.js');
