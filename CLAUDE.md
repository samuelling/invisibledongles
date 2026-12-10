# Invisible Dongles: notes for Claude working on this repo

This repo is the source of Invisible Dongles and its website. (To plug a dongle into some other app, or make one, read `INVISIBLE_DONGLES.md` instead.)

- **The website is this repo on GitHub Pages**, from `main`, root: https://linglab.org/invisibledongles/. `index.html` is the landing page and the test bench. People and apps load `invisible-dongles.js` and `dongles/*/` straight from it, so `main` must always work.
- Keep `invisible-dongles.js` and `INVISIBLE_DONGLES.md` in step. Format changes that old dongles or hosts couldn't ignore raise `VERSION` (and the `dongles:` field). Avoid them.
- Apps that ship a dongle vendor a copy (Witness keeps one in its `vendor/`). After changing a dongle here, update their copies too, or say which ones are behind.
- `node tools/test_crest.mjs` runs the crest worklet in Node: the default (narrow adult) should step between 34 and 101 Hz on a gliding buzz.
- The crest model is Jan Brascamp's (https://janbrascamp.github.io/windpipes-and-crests/). Credit him wherever it appears.
- Sibling of Invisible Hands (repo samuelling/InvisibleHands). Same voice: plain, short, present tense. Other people's names, brands and products stay off the page, as on megaZINE.
