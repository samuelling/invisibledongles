// MEGAjam library bridge: an instrument dongle on the shelf as a MEGAjam instrument.
// megajam.json lists each dongle with "file": "bridge.js" and "arg": its folder name. MEGAjam loads this module
// from the pinned commit, so every jammer runs the same code; see MEGAjam's README, "Writing a library".
//
// MEGAjam's rules, and how they're kept:
//   - create() returns at once. MEGAjam awaits init(ctx) first, which builds one ready copy for that AudioContext,
//     so create() hands it over; another is then built in the background for the next create().
//   - every call has an AudioContext time, usually ahead. The shelf's instruments are "timed": their worklets hold
//     each note until the audio block it falls in, so it lands at the same moment in every browser (and offline).
//   - determinism: no Math.random in the dongles; any dice they have (Orbitakt's pan) start from the same seed.
//     Knob moves ahead of now wait for their time.
// MEGAjam imports this file from a blob, so addresses are built from the library's base, which it passes in.
const SEED = 20261210;
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'preset';

export default async function (arg, { base, sha } = {}) {
  const root = new URL('../', base).href;
  if (!globalThis.InvisibleDongles) await import(root + 'invisible-dongles.js');
  const ID = globalThis.InvisibleDongles;
  const id = String(arg).replace(/[^a-z0-9-]/g, '');
  const url = `${root}dongles/${id}/dongle.json`;
  const proto = await ID.load(null, url, { sealedOnly: true });
  const manifest = await (await fetch(url, { cache: 'no-cache' })).text();
  if (!proto.notes) throw new Error(`${id} takes no notes, so it can't be a MEGAjam instrument`);

  const params = proto.params.filter((p) => p.kind !== 'trig').map((p) => {
    const P = { id: p.id, name: p.label, min: p.min, max: p.max, def: p.value };
    if (p.unit) P.unit = p.unit;
    if (p.choices) { P.options = p.choices.slice(0, p.max - p.min + 1); P.step = 1; }
    else if (p.kind === 'toggle') { P.options = ['Off', 'On']; P.step = 1; }
    else { if (p.curve === 'log') P.curve = 'exp'; if (p.step) P.step = p.step; }
    return P;
  });
  const presets = {}, presetNames = {};
  for (const pr of proto.presets) { const k = slug(pr.name); presets[k] = { ...pr.values }; presetNames[k] = pr.name; }
  if (!Object.keys(presets).length) { presets.default = {}; presetNames.default = proto.name; }

  // ready copies, per AudioContext
  const pools = new WeakMap();
  const make = async (ctx) => { const d = await ID.load(ctx, url, { sealedOnly: true }); d.seed(SEED); return d; };
  const refill = (ctx) => {
    const pool = pools.get(ctx) || { ready: [], building: null };
    pools.set(ctx, pool);
    if (!pool.building && !pool.ready.length) pool.building = make(ctx).then((d) => { pool.ready.push(d); }).finally(() => { pool.building = null; });
    return pool.building || Promise.resolve();
  };
  const offline = (ctx) => typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;

  return {
    name: proto.name, family: proto.kind === 'source' ? 'Invisible Dongles' : 'Effect',
    blurb: (proto.about || '').split('. ')[0].slice(0, 140),
    params, presets, presetNames, accent: '#5B3FB0',
    contentHash: `${id}@${ID.version}:` + (sha ? await sha(manifest) : manifest.length),   // a changed dongle is a new version
    async init(ctx) { if (ctx) await refill(ctx); },
    create(ctx, out, init = {}) {
      const pool = pools.get(ctx);
      let d = pool && pool.ready.length ? pool.ready.shift() : null;
      const waiting = [];      // calls made before a copy was ready (only when init wasn't awaited)
      const trim = ctx.createGain(); trim.gain.value = 0.8; trim.connect(out);
      const start = (x) => {
        d = x;
        for (const P of params) if (init[P.id] != null) d.set(P.id, init[P.id]);
        d.output.connect(trim);
        for (const [fn, a] of waiting.splice(0)) fn(...a);
      };
      if (d) start(d); else make(ctx).then(start, (e) => console.warn('dongle', id, e));
      if (!offline(ctx)) refill(ctx);
      const timers = new Set();
      const at = (t, fn) => {
        const wait = offline(ctx) || t == null ? 0 : (t - ctx.currentTime) * 1000;
        if (wait < 4) return fn();
        const h = setTimeout(() => { timers.delete(h); fn(); }, wait); timers.add(h);
      };
      const call = (fn, ...a) => (d ? fn(...a) : waiting.push([fn, a]));
      return {
        noteOn(note, vel, t) { call((n, v, tt) => d.noteOn(n, Math.max(1, v) / 127, tt), note, vel, t); },
        noteOff(note, t) { call((n, tt) => d.noteOff(n, tt), note, t); },
        set(pid, v, t) { at(t, () => call((p, x) => d.set(p, x), pid, v)); },
        allOff() { for (const h of timers) clearTimeout(h); timers.clear(); call(() => d.allNotesOff()); },
        dispose() { for (const h of timers) clearTimeout(h); waiting.length = 0; if (d) { d.allNotesOff(); try { d.output.disconnect(); } catch (_) { /* gone */ } d.dispose(); } trim.disconnect(); },
      };
    },
  };
}
