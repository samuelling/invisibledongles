# Invisible Dongles: notes for Claude working on this repo

This repo is the source of Invisible Dongles and its website. (To plug a dongle into some other app, or make one, read `INVISIBLE_DONGLES.md` instead.)

- **The website is this repo on GitHub Pages**, from `main`, root: https://linglab.org/invisibledongles/. `index.html` is the landing page and the test bench. People and apps load `invisible-dongles.js` and `dongles/*/` straight from it, so `main` must always work.
- The bench is a patch bay (source → effect chain → out, `?src=&fx=` in the address). Witness keeps copies of the sealed effects it offers in its `vendor/dongles/` (crest, scratch): update them when those change.
- Keep `invisible-dongles.js` and `INVISIBLE_DONGLES.md` in step. Format changes that old dongles or hosts couldn't ignore raise `VERSION` (and the `dongles:` field). Avoid them.
- Apps that ship a dongle vendor a copy (Witness keeps one in its `vendor/`). After changing a dongle here, update their copies too, or say which ones are behind.
- Rightmare and Nematone load the library and dongles live from `/invisibledongles/` on linglab.org (no copies), so a broken `main` breaks them too.
- MEGAjam loads `megajam/` pinned to a commit (`FEATURED` in its `src/main.js`). After changing an instrument dongle or the library, push, move that pin to the new commit (MEGAjam takes changes by pull request), and run its `tests/dongles.test.cjs`.
- Instrument dongles must stay deterministic for MEGAjam: `timed`, seeded dice, no `Math.random`.
- Dongles on the shelf are **sealed** (`dongle.json` + worklets only); keep them that way. After adding or changing one, run `node tools/make_wam.mjs` (its Web Audio Module wrapper) and `python3 tools/test_browser.py` with the repo served on port 8812.
- `node tools/test_crest.mjs` runs the crest worklet in Node: the default (narrow adult) should step between 34 and 101 Hz on a gliding buzz.
- `node tools/test_glass.mjs` plays the glass harp in Node: every note should sing within about 20 cents. The glass dongle's `glass-dsp.js` is a copy of GlassHouse's `src/dsp.js`; `glass-table.json` comes from `node tools/make_glass_table.cjs <glasshouse checkout>` (GlassHouse's `src/physics.js`). Rebuild both when GlassHouse's physics changes.
- Dongles copied from Sam's apps are rebuilt from a checkout of the app: `tools/make_acoustic.cjs`, `make_frisky.mjs`, `make_scratch.cjs`, `make_orbitakt.cjs`, `make_glass_table.cjs`; `dongles/pitch` and `dongles/vocoder` are Witness's worklets with the processor renamed. `node tools/run_sealed.mjs <folder> [notes] [knobs]` checks one in Node.
- The crest model is Jan Brascamp's (https://janbrascamp.github.io/windpipes-and-crests/). Credit him wherever it appears.
- Sibling of Invisible Hands (repo samuelling/InvisibleHands). Same voice: plain, short, present tense. Other people's names, brands and products stay off the page, as on megaZINE.
