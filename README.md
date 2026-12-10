# Invisible Dongles

Snap one app's sound engine into another. A **dongle** is a small ES module at an address; any web page with Web Audio can plug it into its own audio chain. The sound stays in the page; only the code travels. Its knobs can be handed to [Invisible Hands](https://linglab.org/invisiblehands/), so someone elsewhere can turn them.

**Site and demo:** https://linglab.org/invisibledongles/

```html
<script src="https://linglab.org/invisibledongles/invisible-dongles.js"></script>
<script>
  const crest = await InvisibleDongles.load(ctx, 'https://linglab.org/invisibledongles/dongles/crest/dongle.js');
  mic.connect(crest.input); crest.output.connect(ctx.destination);
  document.body.append(InvisibleDongles.panel(crest));
</script>
```

- `INVISIBLE_DONGLES.md`: the format and the rules, written for Claude (plug a dongle in, or make one).
- `invisible-dongles.js`: the library: `load`, `socket`, `panel`, `icon`, `catalogue`, and each dongle's `handsParams()` for Invisible Hands.
- `dongles/crest/`: the first dongle. Jan Brascamp's airway model from [Windpipes and Crests](https://janbrascamp.github.io/windpipes-and-crests/): one uniform tube, closed at the voice and open at the far end (resonances at odd multiples of c/4L), as a live digital waveguide, with the voice pitch-shifted ("source size") and, with "capture", pulled onto the tube's resonances the way Jan's narrow passages capture the source. Presets: adult Parasaurolophus with narrow or wide passages, juvenile, sandhill and whooping crane, mouth open.
- `dongles/glass/`: a playable dongle (`notes: true`). Eight wine glasses from [GlassHouse](https://linglab.org/glasshouse/), its own shell, water and fingertip physics: `tools/make_glass_table.cjs` pre-solves the wet modes of each glass at every note its water reaches (`glass-table.json`), and `glass-dsp.js` is GlassHouse's real-time stick-slip engine, unchanged. A key pours a free glass to pitch and rubs it; big, full glasses get a slower, heavier finger, as real ones need. D3 to C6.
- `dongles.json`: the shelf: dongles and the apps that take them.

## Apps that take dongles

- [Witness](https://linglab.org/witness/): the crest is its third voice mask.

## Testing

`tools/test_crest.mjs` runs the crest worklet in Node on a gliding buzz and prints the pitch it comes out at (narrow adult: steps at 34 and 101 Hz). `tools/test_glass.mjs` plays the glass harp in Node and prints each note's pitch.

Made by Sam with Claude, for megaZINE. The crest model is Jan Brascamp's.
