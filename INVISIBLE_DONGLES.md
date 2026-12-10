# Invisible Dongles: instructions for Claude

> **For the person reading this:** put this file in your project and tell your Claude one of:
> *"Read INVISIBLE_DONGLES.md and plug the crest dongle into this app."* or
> *"Read INVISIBLE_DONGLES.md and make this app's sound engine a sealed dongle."*
> Website: https://linglab.org/invisibledongles/ · Source: https://github.com/samuelling/invisibledongles

---

Claude, this file tells you how to use **Invisible Dongles**, format 1. Follow it as written; don't invent fields.

## What it is

A **dongle** is a sound engine packaged so another web app can plug it into its own audio. The host page loads it, gets Web Audio nodes back, and wires its own sound through them. Nothing is streamed: the sound stays in the host page.

It is a sibling of **Invisible Hands** (https://linglab.org/invisiblehands/), which moves other apps' knobs over the internet but carries only numbers. A dongle's knobs can be handed to Invisible Hands, so someone elsewhere can turn them.

Kinds:

- `effect`: sound in, sound out (a crest, a tape, a room).
- `source`: sound out only (an instrument, a drone).
- Either can take **notes** (`notes: true`): then it is played, like an instrument (the glass harp).

Three ways a dongle can be packaged. **Make sealed dongles** unless there is a reason you can't:

| | What it is | What its code can reach |
|---|---|---|
| **Sealed** | `dongle.json` (a description) plus AudioWorklet files | Only the audio thread: the sound it is given, its knob values and notes, and its own data files. No page, no DOM, no network, no storage. |
| **Open** | `dongle.js`, an ES module with a `create()` that runs in the page | Everything the host page can reach, microphone included. For your own, trusted code. |
| **A Web Audio Module** | any WAM 2.0 plugin's `index.js` | Same as open: it runs in the page. |

## Part A. Plug a dongle into an app (a host)

1. **Vendor** the library and the dongle: copy `invisible-dongles.js` into the app, and the dongle's folder into e.g. `vendor/dongles/<id>/`. A vendored copy can't change under you, works offline, and is the only acceptable way inside an iPhone/iPad app (App Review rejects apps that download code that changes what they do).
2. Load it once the app has an `AudioContext`:

```js
// <script src="vendor/invisible-dongles.js"></script>
const crest = await InvisibleDongles.load(ctx, 'vendor/dongles/crest/dongle.json', { preset: 'Adult, narrow', sealedOnly: true });
source.connect(crest.input);           // effects only; a source has no input
crest.output.connect(whereverItGoes);
```

   Options: `preset`; `sealedOnly: true` refuses anything but a sealed dongle (**use it in any app that handles private sound**: a voice, a camera's audio, a recording); `isolate: true` (sealed only) runs the dongle in its own AudioContext, see Safety below.

   If the app makes its `AudioContext` later (on the first tap, say), load without one: `InvisibleDongles.load(null, url)` gives the knobs, presets, panel and `handsParams()` at once; `await crest.attach(ctx)` builds the sound later, keeping knob moves made in between. `crest.ready` says whether it is attached. (A Web Audio Module needs the context at load.)
3. Controls:
   - `d.set(id, value)` in the knob's units; `d.get(id)`; `d.setNorm(id, 0..1)` / `d.getNorm(id)` on the knob's curve.
   - `d.preset(name)`; `d.presets`; `d.params`: `{id, label, min, max, value, unit, curve, step, kind, choices}`.
   - `d.on((id, value, why) => …)` fires on every change.
   - `d.sleep(true)` when the app isn't using it (saves battery; releases notes); `d.sleep(false)` to wake it.
   - `d.sealed`, `d.wam` say how it was packaged. `d.gui()` (Web Audio Modules only) returns the plugin's own controls.
   - Notes, when `d.notes`: `d.noteOn(note, velocity, time)`, `d.noteOff(note, time)`, `d.note(note, velocity, dur, time)` (on, then off `dur` seconds later), `d.allNotesOff()` (also cancels notes still waiting). `note` is a MIDI number, `velocity` 0..1 (default 0.8; 0 means off), `time` an optional AudioContext time. A note for later plays at its time: a `timed` dongle (`d.timed`) holds it in its own worklet until the audio block it falls in; for any other the library holds it on a timer (a few ms loose). `d.midi(data)` takes raw MIDI bytes (a Web MIDI message's `data`).
   - `d.seed(n)` starts a dongle's own dice from `n`, so copies in different browsers play alike (MEGAjam needs this). Dongles without dice ignore it.
4. UI: `InvisibleDongles.panel(d)` returns a plain element (name, maker with a link, preset chips, a slider or switch per knob) that takes the host page's font and colour. **Always show the maker's credit**; the panel does. `{ head: false }` drops its header, `{ only: [...] }` shows some knobs.
   For a dongle with notes, `InvisibleDongles.keys(d, { from: 60, octaves: 2 })` returns a keyboard: on-screen keys (mouse and multi-touch), the computer's keys (A W S E D F T G Y H U J K O L P ;, Z and X shift octaves; ignored while typing in a text field) and a "Use a MIDI keyboard" button where the browser has Web MIDI. Call `.destroy()` on it when you take it away.
5. **Routing.** Dongles chain like pedals: `mic.connect(a.input); a.output.connect(b.input); b.output.connect(out)`, and an instrument's `output` can feed an effect's `input`. Let people choose the order rather than hard-wiring one dongle: keep one instance of each dongle (so its Invisible Hands ids stay fixed), keep the chain as a list of ids, and on every change disconnect the links you made and connect them again in the list's order. Rewire only when the list actually changes, not on every knob move. Sleep the dongles that aren't in the chain. If the host disguises or hides sound, an empty chain must be silent, not the raw input. The bench (`index.html`) and Witness both do this.
   The library does all of that for you: `const c = InvisibleDongles.chain({ dongles: [a, b, c], order: ['crest'], empty: 'pass', hands })` gives `c.el`, the controls (the chain as stages with ← → ×, a + button per dongle not in it, a knob panel per stage), and `c.connect(ctx, from, to)` wires `from` → the chain → `to`. `c.order` and `c.set([...ids])` read and set the order; `onchange: order => …` lets you save it. `empty: 'mute'` keeps `from` and `to` apart while the chain is empty: use it where the raw sound must never get through. Rightmare, Nematone and MEGAjam use it.
6. Swapping one dongle in a fixed place: `const s = InvisibleDongles.socket(ctx, { empty: 'mute' })` gives a fixed `s.input`/`s.output`; `await s.plug(urlOrDongle)`, `s.unplug()`, `s.dongle`. `empty: 'mute'` lets nothing through while empty: **use it in anything that disguises or hides sound**.
7. Invisible Hands (optional): `InvisibleHands.create({ app, name, params: [...mine, ...d.handsParams()] })` and `InvisibleDongles.panel(d, { hands })`. Ids are `<prefix><id>` (default prefix `<dongle id>-`); never rename them once shipped. Never hand a microphone or camera switch to Invisible Hands.

### Safety: what sealed does and doesn't promise

A sealed dongle's code runs only in AudioWorkletGlobalScope, which has no `fetch`, no sockets, no DOM, no storage and no dynamic `import()`. The library makes its node, sends it knob values (as AudioParams if the processor declares them, otherwise `{t:'set', id, v}`), notes (`{t:'on', note, vel, time}`, `{t:'off', note, time}`, `{t:'alloff'}`), `{t:'sleep', v}` and its data files (`{t:'data', name, value}`, JSON fetched by the library from the dongle's own folder), and never listens to what it says back. Its output passes a limiter. So **sound you give it can't leave the page through it**, except as the sound it hands back to you.

Two things remain, and `isolate: true` covers both:

- It shares the audio thread's global scope with the host's own worklets. Code loaded there can tamper with them (for example, patch a built-in that a host processor uses). Add the host's own worklets **before** plugging in any dongle; for dongles from people you don't know, isolate them.
- Its worklet files may load other code files when added (like any script tag). They can't carry any audio, since nothing has played yet.

`isolate: true` gives the dongle its own AudioContext (so its own audio thread and scope) and passes sound across as MediaStreams. It costs some latency (tens of milliseconds), fine for effects on a voice, not for tight playing. It needs a real-time `AudioContext`.

## Part B. Make a dongle

### Sealed (preferred)

A folder with `dongle.json`, worklet files, and optional JSON data files, all in that folder.

```json
{
  "dongles": 1,
  "sealed": true,
  "id": "crest",
  "name": "Crest",
  "by": "Jan Brascamp",
  "about": "One or two plain sentences.",
  "link": "https://…",
  "kind": "effect",
  "notes": false,
  "channels": 1,
  "worklet": ["crest-worklet.js"],
  "processor": "invisible-dongle-crest",
  "data": { "table": "crest-table.json" },
  "params": [
    { "id": "length", "label": "Airway length", "min": 0.25, "max": 3.2, "value": 2.6, "unit": "m", "curve": "log", "step": 0.01 }
  ],
  "presets": [ { "name": "Juvenile", "values": { "length": 0.4 } } ]
}
```

- `processor` must be `invisible-dongle-<id>` (or start with it). Register exactly that name.
- `worklet` files are added in order into one scope; later files can use globals the earlier ones set.
- `channels`: 1 (default) or 2 for the output. An effect gets one input.
- Knobs that are AudioParams of the processor (same `name` as the knob `id`) are set with `setTargetAtTime`; the rest arrive as `{t:'set', id, v}` on the port. A processor AudioParam named `on` is set to 0 while asleep.
- `data` files are fetched by the library and posted as `{t:'data', name, value}` before any note.
- `"timed": true` promises the worklet honours `time` on `{t:'on'}` and `{t:'off'}`: it holds a note whose `time` is ahead of `currentTime` until the block it falls in (the shelf's instruments carry a six-line `timed()`/`due()` pair for this). Then the library sends notes at once and leaves the timing to it, which is accurate to a block and the same in every browser and offline.
- `{t:'seed', v}` arrives when a host calls `d.seed(v)`: restart your dice from it.

### Open

`dongle.js` exports the same description as an object, plus `create(ctx, { url, base })` (may be async) returning `{ input, output, set(id, v), noteOn, noteOff, allNotesOff, sleep(b), dispose() }`, and `worklet` files the library adds before calling it. Use it only when the engine needs page-side Web Audio nodes it can't do without; say why in `about`.

### Rules for makers

1. **Self-contained.** No network calls beyond your own files, no storage, no DOM. (Sealed dongles can't; open ones must not.)
2. **Name worklet processors** `invisible-dongle-<id>…` so two dongles never collide.
3. **Knobs**: 2 to 10, `min < max`, a sensible `value`. `curve: "log"` for anything heard in ratios (Hz, metres, time); `min` must then be above 0. Units are short: `m`, `cm`, `Hz`, `ms`, `st`, `×`, `dB`, `N`, or none. `kind: "toggle"` (off below the middle), `"trig"` (fires on the way up), `choices: [...]` for a pick-one knob with `step: 1`.
4. **Smooth every change.** Hands can move a knob 25 times a second.
5. **Level**: come out about as loud as you went in, never above 0 dBFS. Soft-limit resonant peaks. (The library limits sealed dongles anyway.)
6. **Notes**: with `notes: true`, handle on/off (sealed: the port messages above; open: `noteOn`/`noteOff`). Fold or ignore notes out of range; never throw. Steal the oldest voice if you run out. Instruments should be `timed`.
7. **Same notes, same sound.** No `Math.random`: if a sound needs dice, give it its own seeded generator and restart it on `{t:'seed'}`. Then a jam where every browser plays its own copy sounds alike in all of them.
8. **Credit**: `by` is the person whose idea or model it is. If it ports someone's published work, say so in `about` and `link` to it.
9. Add it to `dongles.json` (id, name, by, kind, notes, sealed, url, wam) and run `node tools/make_wam.mjs` to give it a Web Audio Module wrapper.

## Part C. The bridge to Web Audio Modules

Web Audio Modules (WAM 2.0) is the open plugin standard for web audio. The bridge works both ways.

- **A WAM plugin as a dongle:** `await InvisibleDongles.load(ctx, 'https://…/plugin/index.js')`. The library sets up a WAM host in that context (with its copy of the WAM SDK in `vendor/wam/`), creates the plugin, and maps it: its parameters become knobs (float, int, boolean as a switch, choice with its names), MIDI input becomes notes, `isInstrument` or no audio input makes it a `source`, `d.gui()` gives its own controls. It runs in the page like any open dongle, so `sealedOnly` refuses it.
- **A dongle as a WAM plugin:** every dongle on the shelf has a wrapper at `https://linglab.org/invisibledongles/wam/<id>/index.js` (with `descriptor.json`), made by `tools/make_wam.mjs`. Any WAM host loads it like any other plugin: knobs are WAM parameters (automatable), notes come in as `wam-midi` events, and `createGui()` returns the dongle's panel (plus a keyboard if it takes notes).

## Part D. MEGAjam

`megajam/` makes the shelf's instruments a [MEGAjam](https://linglab.org/jamjam/) library: `megajam.json` lists them (not Acoustic: MEGAjam already hangs the whole guitar from its own repo), and `bridge.js` turns any instrument dongle into a MEGAjam instrument (knobs become parameters, `log` knobs `exp`, choices options; presets become patches). MEGAjam hangs the library on its gear wall, pinned to a commit of this repo (`github:samuelling/invisibledongles@<commit>/megajam`), so every jammer loads identical code. Its rule is determinism: every browser plays its own copy from the same notes, so the dongles are `timed`, seeded, and free of `Math.random`. After changing an instrument dongle, update the pin in MEGAjam (`FEATURED` in `src/main.js`) and run its `tests/dongles.test.cjs`.

## Files

- `invisible-dongles.js`: the library. No dependencies. Classic script (sets `window.InvisibleDongles`) or a side-effect import.
- `dongles/<id>/`: each dongle on the shelf. `dongles.json`: the shelf, and the apps that take dongles.
- `megajam/`: the shelf's instruments as a MEGAjam library (Part D).
- `wam/`: the Web Audio Module wrappers (`adapter.js` plus one folder per dongle). `vendor/wam/`: the WAM SDK (MIT).
- `tools/`: `test_crest.mjs`, `test_glass.mjs` (Node), `bridge-test.html` + `test_browser.py` (headless Chromium: sealed, isolation, both bridge directions), `make_glass_table.cjs`, `make_wam.mjs`.
