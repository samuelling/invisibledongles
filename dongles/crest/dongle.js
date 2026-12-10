// Crest: your voice through a crane's windpipe or a Parasaurolophus crest.
// The model is Jan Brascamp's (https://janbrascamp.github.io/windpipes-and-crests/): one uniform tube,
// closed at the voice, open at the far end, tuned on a sandhill crane and checked on a whooping crane.
// This dongle runs it live on whatever sound you plug in. Format: see INVISIBLE_DONGLES.md.

export default {
  dongles: 1,
  id: 'crest',
  name: 'Crest',
  by: 'Jan Brascamp',
  about: 'Your voice through a long airway: a crane\'s coiled windpipe or the hollow crest of Parasaurolophus. Narrow passages pull the voice onto the tube\'s notes; wide ones only colour it.',
  link: 'https://janbrascamp.github.io/windpipes-and-crests/',
  kind: 'effect',
  worklet: './crest-worklet.js',
  params: [
    { id: 'length',  label: 'Airway length', min: 0.25, max: 3.2, value: 2.6, unit: 'm', curve: 'log', step: 0.01 },
    { id: 'width',   label: 'Passage width', min: 0.6, max: 6, value: 2.4, unit: 'cm', curve: 'log', step: 0.1 },
    { id: 'loss',    label: 'Wall loss', min: 1, max: 10, value: 3, unit: '×', curve: 'log', step: 0.1 },
    { id: 'capture', label: 'Capture', min: 0, max: 1, value: 0.9, step: 0.01 },
    { id: 'pitch',   label: 'Source size', min: -24, max: 12, value: -10, unit: 'st', step: 0.5 },
    { id: 'mouth',   label: 'Mouth shut', min: 0, max: 1, value: 1, step: 0.01 }
  ],
  // Lengths and passages from Jan's page; capture follows what he found for each.
  presets: [
    { name: 'Adult, narrow', values: { length: 2.6, width: 2.4, loss: 3, capture: 0.9, pitch: -10, mouth: 1 } },
    { name: 'Adult, wide',   values: { length: 2.6, width: 5, loss: 3, capture: 0.35, pitch: -10, mouth: 1 } },
    { name: 'Juvenile',      values: { length: 0.4, width: 1.4, loss: 3, capture: 0.5, pitch: 3, mouth: 1 } },
    { name: 'Sandhill crane', values: { length: 1.0, width: 1.0, loss: 3, capture: 0.1, pitch: 8, mouth: 1 } },
    { name: 'Whooping crane', values: { length: 1.5, width: 1.2, loss: 3, capture: 0.1, pitch: 12, mouth: 1 } },
    { name: 'Mouth open',    values: { length: 2.6, width: 2.4, loss: 3, capture: 0, pitch: -10, mouth: 0 } }
  ],

  create(ctx) {
    const node = new AudioWorkletNode(ctx, 'invisible-dongle-crest', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers'
    });
    return {
      input: node,
      output: node,
      set(id, value) { const p = node.parameters.get(id); if (p) p.setTargetAtTime(value, ctx.currentTime, 0.03); },
      sleep(asleep) { node.parameters.get('on').setValueAtTime(asleep ? 0 : 1, ctx.currentTime); },
      dispose() { node.disconnect(); }
    };
  }
};
