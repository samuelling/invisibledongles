# Invisible Dongles: instructions for Claude

> **For the person reading this:** put this file in your project and tell your Claude one of:
> *"Read INVISIBLE_DONGLES.md and plug the crest dongle into this app."* or
> *"Read INVISIBLE_DONGLES.md and make this app's sound engine a dongle."*
> Website: https://linglab.org/invisibledongles/ · Source: https://github.com/samuelling/invisibledongles

---

Claude, this file tells you how to use **Invisible Dongles**, format 1. Follow it as written; don't invent fields.

## What it is

A **dongle** is a sound engine packaged so another web app can plug it into its own audio. It is one ES module at a URL (plus, usually, an AudioWorklet file beside it). The host page loads it, gets Web Audio nodes back, and wires its own sound through them. Nothing is streamed: the sound stays in the host page, and the dongle's code runs there.

It is a sibling of **Invisible Hands** (https://linglab.org/invisiblehands/), which moves other apps' knobs over the internet but carries only numbers. A dongle's knobs can be handed to Invisible Hands, so someone elsewhere can turn them.

Two kinds:

- `effect`: sound in, sound out (a crest, a tape, a room).
- `source`: sound out only (an instrument, a drone, a voice).

Either kind can also take **notes** (`notes: true`): then it is played, like an instrument (the glass harp).

## Part A. Plug a dongle into an app (a host)

1. **Vendor** the library and the dongle: copy `invisible-dongles.js` into the app, and the dongle's folder (its `dongle.js` and worklet files) into e.g. `vendor/dongles/<id>/`. Loading from a URL also works, but a dongle is code that runs with the page's microphone and camera access: a vendored copy can't change under you, works offline, and is the only acceptable way inside an iPhone/iPad app (App Review rejects apps that download code that changes what they do). Never let people type in a dongle URL in an app that handles private audio.
2. Load the script, then the dongle, once the app has an `AudioContext`:

```js
// <script src="vendor/invisible-dongles.js"></script>
const crest = await InvisibleDongles.load(ctx, 'vendor/dongles/crest/dongle.js', { preset: 'Adult, narrow' });
source.connect(crest.input);           // effects only; a source dongle has no input
crest.output.connect(whereverItGoes);
```

   If the app only makes its `AudioContext` later (on the first tap, say), load the dongle without one: `const crest = await InvisibleDongles.load(null, url)` gives its knobs, presets, panel and `handsParams()` straight away; `await crest.attach(ctx)` builds the sound when the context exists, keeping any knob moves made in between. `crest.ready` says whether it is attached.
3. Controls:
   - `crest.set(id, value)` in the knob's own units; `crest.get(id)`.
   - `crest.setNorm(id, 0..1)` / `crest.getNorm(id)` on the knob's curve (log knobs are log).
   - `crest.preset(name)`; `crest.presets` lists them; `crest.params` lists the knobs: `{id, label, min, max, value, unit, curve, step, kind}`.
   - `crest.on((id, value, why) => …)` fires on every change; `why` is `'hand'`, `'hands'`, `'preset'` or `'set'`.
   - `crest.sleep(true)` when the app isn't using it (saves the phone's battery); `crest.sleep(false)` to wake it.
   - Notes, for a dongle with `crest.notes === true`: `d.noteOn(note, velocity, time)`, `d.noteOff(note, time)`, `d.allNotesOff()`. `note` is a MIDI number (fractions allowed; a dongle may round), `velocity` 0..1 (default 0.8; 0 means off), `time` an optional AudioContext time that a dongle may ignore. `d.midi(data)` takes raw MIDI bytes (a Web MIDI message's `data`): note on, note off, and controllers 120/123 (all off). Sleeping or disposing a dongle releases its notes.
4. UI: `InvisibleDongles.panel(crest)` returns a plain element (name, maker with a link, preset chips, one slider per knob) that takes the host page's font and colour. Put it where the app keeps its sound settings. **Always show the maker's credit** (`crest.by`, linked to `crest.link`); the panel does. Pass `{ head: false }` to drop its header if you show the credit yourself, `{ only: ['length', 'capture'] }` to show some knobs.
   For a dongle with notes, `InvisibleDongles.keys(d, { from: 60, octaves: 2 })` returns a keyboard: on-screen keys (mouse and multi-touch), the computer's keys (A W S E D F T G Y H U J K O L P ;, with Z and X to shift octaves; ignored while typing in a text field) and a "Use a MIDI keyboard" button where the browser has Web MIDI. Call `.destroy()` on it when you take it away.
5. Swapping dongles: `const s = InvisibleDongles.socket(ctx, { empty: 'mute' })` gives a fixed `s.input`/`s.output` in the chain; `await s.plug(urlOrDongle)`, `s.unplug()`, `s.dongle`. `empty: 'pass'` lets sound through while nothing is plugged in; `'mute'` doesn't. **Use `'mute'` in anything that disguises or hides sound**: the raw input must never reach the output.
6. Invisible Hands (optional): add the knobs to the app's Hands controls, and give the panel `hands` so each knob wears the mark:

```js
const hands = InvisibleHands.create({ app: 'my-app', name: 'My App', params: [...myParams, ...crest.handsParams()] });
box.append(InvisibleDongles.panel(crest, { hands }));
```

   `handsParams({ prefix, label, only })` names them `<prefix><id>` (default prefix `crest-`). Ids are part of Invisible Hands patches: never rename them once shipped. Never hand a microphone or camera switch to Invisible Hands.

## Part B. Make a dongle

A folder with `dongle.js` and any worklet files. `dongle.js` exports a default object:

```js
export default {
  dongles: 1,                  // required: the format
  id: 'crest',                 // a-z 0-9 -, stable forever
  name: 'Crest',               // what people see
  by: 'Jan Brascamp',          // the maker, credited by every host
  about: 'One or two plain sentences.',
  link: 'https://…',           // optional: where the idea or the full piece lives
  kind: 'effect',              // 'effect' or 'source'
  notes: false,                // optional: true if it can be played
  worklet: './crest-worklet.js',          // optional: string or array, relative to this file; added before create()
  params: [
    { id: 'length', label: 'Airway length', min: 0.25, max: 3.2, value: 2.6, unit: 'm', curve: 'log', step: 0.01 }
  ],
  presets: [ { name: 'Juvenile', values: { length: 0.4 } } ],
  create(ctx, { url, base }) {            // may be async
    const node = new AudioWorkletNode(ctx, 'invisible-dongle-crest');
    return {
      input: node,                        // effects only
      output: node,
      set(id, value) { /* value is in the knob's units, already clamped */ },
      sleep(asleep) { /* optional: stop computing */ },
      noteOn(note, velocity, time) { /* with notes: true */ },
      noteOff(note, time) { /* with notes: true */ },
      allNotesOff() { /* optional: the library calls noteOff for each held note otherwise */ },
      dispose() { /* optional */ }
    };
  }
};
```

Rules for makers:

1. **Self-contained.** No network calls, no `fetch` of anything but your own files next to `dongle.js`, no storage, no DOM. A dongle only builds audio nodes. Hosts rely on this to put dongles in private apps.
2. **Name worklet processors** `invisible-dongle-<id>` (or `invisible-dongle-<id>-<part>`) so two dongles never collide in one `AudioContext`.
3. **Knobs**: 2 to 10, `min < max`, a sensible `value`. `curve: 'log'` for anything heard in ratios (Hz, metres, time); `min` must then be above 0. Units are short: `m`, `cm`, `Hz`, `ms`, `st` (semitones), `×`, `dB`, or none. `kind: 'toggle'` (off below the middle) and `'trig'` (fires on the way up) are allowed.
4. **Smooth every change**: `setTargetAtTime(…, 0.02–0.05)` or smoothing in the worklet. Hands can move a knob 25 times a second.
5. **Level**: an effect should come out about as loud as it went in, and never above 0 dBFS. Soft-limit resonant peaks.
6. **Mono in, mono out** unless you need stereo; hosts expect a voice in and a voice out.
7. **Credit**: `by` is the person whose idea or model it is. If the dongle ports someone's published work, say so in `about` and `link` to it.
8. **Notes**: with `notes: true`, implement `noteOn` and `noteOff`. Out-of-range notes fold into range or are ignored; never throw. A held note keeps sounding until `noteOff`; overlapping notes are allowed (steal the oldest voice if you run out).
9. Add it to `dongles.json` on the site (id, name, by, kind, url, about) so it shows on the shelf.

## Files

- `invisible-dongles.js`: the library. No dependencies. Loads as a classic script (sets `window.InvisibleDongles`) or as a side-effect import.
- `dongles/<id>/`: each dongle on the shelf.
- `dongles.json`: the shelf: dongles, and apps that take them.
