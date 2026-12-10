// Glass harp: eight simulated wine glasses you play from a keyboard. Each key pours water into a glass
// that can reach the note and rubs its rim with a wet fingertip, so it swells and sings like a glass
// armonica, or strikes it. The glasses, the water and the finger are GlassHouse's physical model
// (https://linglab.org/glasshouse/), pre-solved at every note into glass-table.json.

export default {
  dongles: 1,
  id: 'glass',
  name: 'Glass harp',
  by: 'Sam Ling',
  about: 'Eight simulated wine glasses. A key pours one to pitch and a wet fingertip rubs its rim until it sings; nothing is sampled. Two and a half octaves, from D3 to C6. Play it from the keys, a MIDI keyboard, or another app.',
  link: 'https://linglab.org/glasshouse/',
  kind: 'source',
  notes: true,
  worklet: ['./glass-dsp.js', './glass-worklet.js'],
  params: [
    { id: 'pressure', label: 'Finger pressure', min: 0.3, max: 3, value: 1, unit: 'N', curve: 'log', step: 0.01 },
    { id: 'speed', label: 'Rub speed', min: 0.3, max: 3, value: 1, unit: 'rev/s', curve: 'log', step: 0.01 },
    { id: 'wet', label: 'Wet finger', min: 0, max: 1, value: 1, kind: 'toggle', step: 1 },
    { id: 'strike', label: 'Strike instead', min: 0, max: 1, value: 0, kind: 'toggle', step: 1 },
    { id: 'room', label: 'Room', min: 0, max: 1, value: 0.3, step: 0.01 },
    { id: 'level', label: 'Level', min: 0, max: 1.5, value: 0.9, step: 0.01 }
  ],
  presets: [
    { name: 'Armonica', values: { pressure: 1, speed: 1, wet: 1, strike: 0, room: 0.3 } },
    { name: 'Heavy and slow', values: { pressure: 2.2, speed: 0.5, wet: 1, strike: 0, room: 0.45 } },
    { name: 'Dry finger', values: { pressure: 1.2, speed: 1.2, wet: 0, strike: 0, room: 0.25 } },
    { name: 'Struck', values: { strike: 1, room: 0.35 } }
  ],

  async create(ctx, { base }) {
    const table = await (await fetch(new URL('glass-table.json', base))).json();
    const node = new AudioWorkletNode(ctx, 'invisible-dongle-glass', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    node.port.postMessage({ t: 'table', table });
    // a little room, and a gentle limiter for chords
    const dry = ctx.createGain(), wet = ctx.createGain(), conv = ctx.createConvolver(), comp = ctx.createDynamicsCompressor(), out = ctx.createGain();
    comp.threshold.value = -8; comp.knee.value = 6; comp.ratio.value = 10; comp.attack.value = 0.002; comp.release.value = 0.2;
    const sr = ctx.sampleRate, len = Math.floor(sr * 2.4), ir = ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c); let lp = 0, seed = 7 + c;
      for (let i = 0; i < len; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const t = i / sr, k = Math.min(0.92, 0.2 + t * 0.9);
        lp = lp * k + (seed / 2147483648 - 1) * (1 - k);
        d[i] = lp * Math.exp(-6.9 * t / 2.4) * (t < 0.012 ? 0 : 1) * 2.2;
      }
    }
    conv.buffer = ir;
    node.connect(dry).connect(comp); node.connect(conv).connect(wet).connect(comp); comp.connect(out);
    const level = { room: 0.3, level: 0.9 };
    const mix = () => {
      const t = ctx.currentTime;
      dry.gain.setTargetAtTime(1 - 0.55 * level.room, t, 0.03);
      wet.gain.setTargetAtTime(0.9 * level.room, t, 0.03);
      out.gain.setTargetAtTime(level.level * level.level * 1.4, t, 0.03);
    };
    mix();
    return {
      output: out,
      set(id, v) { if (id === 'room' || id === 'level') { level[id] = v; mix(); } else node.port.postMessage({ t: 'set', id, v }); },
      noteOn(note, velocity) { node.port.postMessage({ t: 'on', note, vel: velocity }); },
      noteOff(note) { node.port.postMessage({ t: 'off', note }); },
      allNotesOff() { node.port.postMessage({ t: 'alloff' }); },
      dispose() { node.disconnect(); out.disconnect(); }
    };
  }
};
