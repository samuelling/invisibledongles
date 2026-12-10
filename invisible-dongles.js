/* Invisible Dongles 1: snap one app's sound engine into another.
 *
 * A dongle is a small ES module at a URL. Any web page with Web Audio can load it and put it in its
 * audio chain: your sound goes in, comes out changed, inside your own page. Nothing is streamed
 * anywhere; the dongle's code runs in your page. Its knobs can be handed to Invisible Hands, so
 * someone else, somewhere else, can turn them.
 *
 *   const crest = await InvisibleDongles.load(ctx, 'https://linglab.org/invisibledongles/dongles/crest/dongle.js');
 *   mic.connect(crest.input); crest.output.connect(ctx.destination);
 *   crest.set('length', 1.5);
 *   settings.append(InvisibleDongles.panel(crest));
 *
 * Before there is any audio: load(null, url) gives the knobs and the panel; crest.attach(ctx) builds the sound later.
 *
 * Format and rules: INVISIBLE_DONGLES.md. Site: https://linglab.org/invisibledongles/
 */
(function (root) {
  'use strict';
  var VERSION = 1;
  var loadedWorklets = typeof WeakMap === 'function' ? new WeakMap() : null;
  // where this file was loaded from, to find the Web Audio Modules SDK next to it
  var HOME = (function () { try { var c = root.document && root.document.currentScript; if (c && c.src) return new URL('.', c.src).href; } catch (e) {} return 'https://linglab.org/invisibledongles/'; })();

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function txt(s, n) { return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n || 200); }

  // ---- the definition a dongle module exports -------------------------------------------------
  function check(def, url) {
    if (!def || typeof def !== 'object') throw new Error('Not a dongle: ' + url);
    if (def.dongles !== VERSION) throw new Error('Dongle format ' + def.dongles + ' (this library reads format ' + VERSION + '): ' + url);
    if (typeof def.create !== 'function') throw new Error('Dongle has no create(): ' + url);
    var params = (def.params || []).map(function (p) {
      var lo = +p.min, hi = +p.max;
      if (!p.id || !isFinite(lo) || !isFinite(hi) || hi <= lo) throw new Error('Bad knob ' + JSON.stringify(p.id) + ' in ' + url);
      var log = p.curve === 'log' && lo > 0;
      return { id: txt(p.id, 48), label: txt(p.label || p.id, 64), min: lo, max: hi, unit: txt(p.unit, 8),
        curve: log ? 'log' : 'lin', step: +p.step || 0, value: clamp(isFinite(+p.value) ? +p.value : lo, lo, hi),
        kind: p.kind === 'toggle' || p.kind === 'trig' ? p.kind : 'cont',
        choices: Array.isArray(p.choices) ? p.choices.map(function (c) { return txt(c, 40); }) : null };
    });
    return {
      id: txt(def.id || 'dongle', 48), name: txt(def.name || def.id || 'Dongle', 64), by: txt(def.by, 80),
      about: txt(def.about, 400), link: /^https?:\/\//.test(def.link || '') ? def.link : '',
      kind: def.kind === 'source' ? 'source' : 'effect', notes: !!def.notes, timed: !!def.timed, sealed: false, params: params,
      presets: (def.presets || []).map(function (p) { return { name: txt(p.name, 40), values: p.values || {} }; }),
      worklet: def.worklet ? [].concat(def.worklet) : [], create: def.create
    };
  }

  function toNorm(p, x) {
    x = clamp(x, p.min, p.max);
    return p.curve === 'log' ? Math.log(x / p.min) / Math.log(p.max / p.min) : (x - p.min) / (p.max - p.min);
  }
  function fromNorm(p, v) {
    v = clamp(+v || 0, 0, 1);
    var x = p.curve === 'log' ? p.min * Math.pow(p.max / p.min, v) : p.min + v * (p.max - p.min);
    if (p.step) x = Math.round(x / p.step) * p.step;
    return clamp(x, p.min, p.max);
  }

  // ---- load ----------------------------------------------------------------------------------
  // A dongle's address is one of three things:
  //   a .json manifest  -> a SEALED dongle: its code runs only on the audio thread; this library builds the rest
  //   an ES module      -> an OPEN dongle: its create() runs in the page, with the page's powers
  //   a Web Audio Module (a WAM plugin's index.js) -> loaded through the WAM bridge; open, like any page code
  // load(null, src) gives the knobs, presets and panel with no sound yet; d.attach(ctx) builds it later.
  // opts: { preset, sealedOnly: refuse anything but sealed dongles, isolate: run a sealed dongle in its own
  //         audio thread (see INVISIBLE_DONGLES.md) }
  async function load(ctx, src, opts) {
    opts = opts || {};
    var base = (root.location && root.location.href) || undefined;
    var url = new URL(src, base).href, def;
    if (/\.json([?#]|$)/i.test(url)) {
      var r = await fetch(url, { credentials: 'omit' });
      if (!r.ok) throw new Error('Dongle not found (' + r.status + '): ' + url);
      def = sealedDef(await r.json(), url, opts);
    } else {
      if (opts.sealedOnly) throw new Error('Only sealed dongles (a .json manifest) are allowed here: ' + url);
      var mod = await import(/* webpackIgnore: true */ url);
      var exp = mod.default || mod.dongle;
      if (exp && exp.isWebAudioModuleConstructor) {
        if (!ctx) throw new Error('A Web Audio Module needs an AudioContext to load: load(ctx, url)');
        def = await wamDef(ctx, exp, url);
      } else def = check(exp, url);
    }
    var d = wrap(def, url, opts);
    if (ctx) await d.attach(ctx);
    return d;
  }

  // ---- the bridge from Web Audio Modules: a WAM plugin, used as a dongle ---------------------------
  var wamGroups = typeof WeakMap === 'function' ? new WeakMap() : new Map();
  function wamHost(ctx) {
    if (!wamGroups.has(ctx)) wamGroups.set(ctx, import(/* webpackIgnore: true */ api.wamSdk || new URL('vendor/wam/sdk.js', HOME).href)
      .then(function (sdk) { return sdk.initializeWamHost(ctx); }).then(function (g) { return g[0]; }));
    return wamGroups.get(ctx);
  }
  async function wamDef(ctx, WAM, url) {
    var group = await wamHost(ctx);
    var wam = await WAM.createInstance(group, ctx), node = wam.audioNode, ds = wam.descriptor || {};
    var info = await node.getParameterInfo(), now = await node.getParameterValues(false);
    var params = Object.keys(info).slice(0, 64).map(function (k) {
      var p = info[k], t = p.type;
      return { id: k, label: p.label || k, min: p.minValue, max: p.maxValue > p.minValue ? p.maxValue : p.minValue + 1,
        value: now[k] ? now[k].value : p.defaultValue, unit: p.units || '', step: t === 'int' || t === 'choice' ? (p.discreteStep || 1) : 0,
        kind: t === 'boolean' ? 'toggle' : 'cont', choices: t === 'choice' ? p.choices : null };
    });
    var source = ds.isInstrument || ds.hasAudioInput === false;
    var def = check({ dongles: VERSION, id: String(ds.identifier || ds.name || 'wam').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48),
      name: ds.name || 'Web Audio Module', by: ds.vendor || '', about: ds.description || '', link: ds.website || '',
      kind: source ? 'source' : 'effect', notes: !!(ds.hasMidiInput || ds.isInstrument), params: params,
      create: function () {
        var midi = function (bytes, time) { node.scheduleEvents({ type: 'wam-midi', time: time == null ? ctx.currentTime : time, data: { bytes: bytes } }); };
        return {
          input: node, output: node,
          set: function (id, v) { var o = {}; o[id] = { id: id, value: v, normalized: false }; node.setParameterValues(o); },
          noteOn: function (n, v, time) { midi([0x90, Math.round(n) & 127, Math.max(1, Math.round(v * 127))], time); },
          noteOff: function (n, time) { midi([0x80, Math.round(n) & 127, 0], time); },
          allNotesOff: function () { midi([0xb0, 123, 0]); },
          dispose: function () { try { node.disconnect(); node.destroy(); } catch (e) {} }
        };
      } }, url);
    def.wam = wam;
    return def;
  }

  // ---- sealed dongles ------------------------------------------------------------------------------
  // Everything a sealed dongle's own code can do happens inside its AudioWorkletProcessor: no page, no DOM,
  // no network, no storage. This library makes its node, sends it knob values, notes and its data files
  // (JSON from its own folder, fetched here), and ignores anything it says back. Its output goes through
  // a limiter so it can't blast anyone.
  function inside(folder, rel, what) {
    var u = new URL(rel, folder);
    if (u.origin !== new URL(folder).origin || u.pathname.indexOf(new URL(folder).pathname) !== 0) throw new Error('A sealed dongle\'s ' + what + ' must sit in its own folder: ' + rel);
    return u.href;
  }
  function sealedDef(m, url, opts) {
    if (!m || m.sealed !== true) throw new Error('Not a sealed dongle (no "sealed": true): ' + url);
    var folder = new URL('.', url).href;
    var id = txt(m.id, 48);
    if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Bad dongle id: ' + url);
    var proc = String(m.processor || 'invisible-dongle-' + id);
    if (proc.indexOf('invisible-dongle-' + id) !== 0) throw new Error('A sealed dongle\'s processor must be named invisible-dongle-' + id + ': ' + url);
    var files = [].concat(m.worklet || []).map(function (w) { return inside(folder, w, 'worklet'); });
    if (!files.length) throw new Error('A sealed dongle needs a worklet: ' + url);
    var data = {};
    Object.keys(m.data || {}).forEach(function (k) { data[k] = inside(folder, m.data[k], 'data'); });
    var def = check(Object.assign({}, m, { worklet: [] , create: function () {} }), url);
    def.sealed = true;
    def.create = function (ctx) { return sealedCreate(ctx, def, files, proc, data, m, opts); };
    return def;
  }
  function limiter(ctx) {
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -3; comp.knee.value = 0; comp.ratio.value = 20; comp.attack.value = 0.001; comp.release.value = 0.1;
    var clip = ctx.createWaveShaper(), n = 1024, c = new Float32Array(n);
    for (var i = 0; i < n; i++) { var x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(1.2 * x) / Math.tanh(1.2); }
    clip.curve = c; comp.connect(clip);
    return { input: comp, output: clip };
  }
  async function addWorklets(ctx, files) {
    var done = loadedWorklets ? loadedWorklets.get(ctx) : null;
    if (loadedWorklets && !done) { done = new Set(); loadedWorklets.set(ctx, done); }
    for (var i = 0; i < files.length; i++) {
      if (done && done.has(files[i])) continue;
      await ctx.audioWorklet.addModule(files[i]);
      if (done) done.add(files[i]);
    }
  }
  async function sealedCreate(hostCtx, def, files, proc, data, m, opts) {
    var ctx = hostCtx, iso = null;
    if (opts.isolate) {
      // its own AudioContext, so its own audio-thread scope: it can't see or touch the host's worklets.
      // Sound crosses over as MediaStreams, which costs some latency.
      var AC = root.AudioContext || root.webkitAudioContext;
      iso = ctx = new AC({ sampleRate: hostCtx.sampleRate, latencyHint: 'interactive' });
    }
    await addWorklets(ctx, files);
    var ins = def.kind === 'effect' ? 1 : 0, ch = m.channels === 2 ? 2 : 1;
    var node = new AudioWorkletNode(ctx, proc, { numberOfInputs: ins, numberOfOutputs: 1, outputChannelCount: [ch],
      channelCount: Math.max(1, ch), channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    node.port.onmessage = null;                                  // nothing it says is listened to
    for (var k in data) {
      var r = await fetch(data[k], { credentials: 'omit' });
      if (!r.ok) throw new Error('Dongle data missing: ' + data[k]);
      node.port.postMessage({ t: 'data', name: k, value: await r.json() });
    }
    var lim = limiter(ctx); node.connect(lim.input);
    var input = null, output;
    if (iso) {
      if (ins) {
        input = hostCtx.createGain();
        var toIso = hostCtx.createMediaStreamDestination(); input.connect(toIso);
        iso.createMediaStreamSource(toIso.stream).connect(node);
      }
      var back = iso.createMediaStreamDestination(); lim.output.connect(back);
      output = hostCtx.createGain(); hostCtx.createMediaStreamSource(back.stream).connect(output);
      var follow = function () { if (hostCtx.state === 'running') iso.resume(); else if (hostCtx.state === 'suspended') iso.suspend(); };
      hostCtx.addEventListener('statechange', follow); follow();
    } else { input = ins ? node : null; output = lim.output; }
    var post = function (msg) { node.port.postMessage(msg); };
    return {
      input: input, output: output,
      set: function (id, v) { var p = node.parameters.get(id); if (p) p.setTargetAtTime(v, ctx.currentTime, 0.03); else post({ t: 'set', id: id, v: v }); },
      noteOn: function (note, vel, time) { post({ t: 'on', note: note, vel: vel, time: time }); },
      noteOff: function (note, time) { post({ t: 'off', note: note, time: time }); },
      allNotesOff: function () { post({ t: 'alloff' }); },
      seed: function (v) { post({ t: 'seed', v: v >>> 0 }); },
      sleep: function (b) { var p = node.parameters.get('on'); if (p) p.setValueAtTime(b ? 0 : 1, ctx.currentTime); post({ t: 'sleep', v: b }); },
      dispose: function () { try { node.disconnect(); lim.output.disconnect(); } catch (e) {} if (iso) iso.close(); }
    };
  }

  async function build(ctx, def, url) {
    if (!ctx || !ctx.audioWorklet) throw new Error('Invisible Dongles needs an AudioContext with audioWorklet');
    var done = loadedWorklets ? loadedWorklets.get(ctx) : null;
    if (loadedWorklets && !done) { done = new Set(); loadedWorklets.set(ctx, done); }
    for (var i = 0; i < def.worklet.length; i++) {
      var w = new URL(def.worklet[i], url).href;
      if (done && done.has(w)) continue;
      await ctx.audioWorklet.addModule(w);
      if (done) done.add(w);
    }
    var inst = await def.create(ctx, { url: url, base: new URL('.', url).href });
    if (!inst || !inst.output || (def.kind === 'effect' && !inst.input)) throw new Error('Dongle create() gave no input/output: ' + url);
    return inst;
  }

  function wrap(def, url, opts) {
    var values = {}, listeners = [], asleep = false, inst = null, attaching = null, down = new Set(), actx = null, timers = new Set();
    // a note with a time ahead of now waits for it here, so every dongle plays in time without having to
    // schedule (dongles may ignore time; most do)
    function later(time, fn) {
      var wait = actx && !def.timed && time != null && isFinite(time) ? (time - actx.currentTime) * 1000 : 0;
      if (wait < 4) return fn();
      var h = setTimeout(function () { timers.delete(h); fn(); }, wait); timers.add(h);
    }
    function call(fn, a, b, c) { if (inst && typeof inst[fn] === 'function') { try { inst[fn](a, b, c); } catch (e) { if (root.console) root.console.error(e); } } }
    def.params.forEach(function (p) { values[p.id] = p.value; });
    function param(id) { for (var i = 0; i < def.params.length; i++) if (def.params[i].id === id) return def.params[i]; return null; }
    function emit(id, why) { listeners.slice().forEach(function (fn) { try { fn(id, values[id], why); } catch (e) { if (root.console) root.console.error(e); } }); }
    function push(id) { if (inst && inst.set) { try { inst.set(id, values[id]); } catch (e) { if (root.console) root.console.error(e); } } }
    function set(id, x, why) {
      var p = param(id); if (!p) return;
      x = clamp(+x, p.min, p.max); if (!isFinite(x)) return;
      values[id] = x; push(id); emit(id, why || 'set');
    }
    var d = {
      format: VERSION, url: url, id: def.id, name: def.name, by: def.by, about: def.about, link: def.link, kind: def.kind, notes: def.notes, timed: def.timed,
      sealed: !!def.sealed, wam: !!def.wam,
      // a Web Audio Module's own controls, if it came through the bridge
      gui: def.wam ? function () { return def.wam.createGui(); } : null,
      params: def.params, presets: def.presets,
      get input() { return inst ? inst.input || null : null; },
      get output() { return inst ? inst.output : null; },
      get ready() { return !!inst; },
      // build the sound engine in this AudioContext (once); knob values set before now carry over
      attach: function (ctx) {
        if (inst) return Promise.resolve(d);
        actx = ctx;
        if (!attaching) attaching = build(ctx, def, url).then(function (x) {
          inst = x; def.params.forEach(function (p) { push(p.id); });
          if (asleep) { try { inst.sleep && inst.sleep(true); } catch (e) {} }
          return d;
        }, function (e) { attaching = null; throw e; });
        return attaching;
      },
      get: function (id) { return values[id]; },
      set: set,
      getNorm: function (id) { var p = param(id); return p ? toNorm(p, values[id]) : 0; },
      setNorm: function (id, v, why) { var p = param(id); if (p) set(id, fromNorm(p, v), why); },
      preset: function (name) {
        var pr = def.presets.filter(function (q) { return q.name === name; })[0]; if (!pr) return false;
        Object.keys(pr.values).forEach(function (k) { set(k, pr.values[k], 'preset'); }); return true;
      },
      values: function () { var o = {}; Object.keys(values).forEach(function (k) { o[k] = values[k]; }); return o; },
      on: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
      // notes, for dongles with notes: true. note is a MIDI number (fractions allowed), velocity 0..1,
      // time an optional AudioContext time (a hint; a dongle may play it at once)
      noteOn: function (note, velocity, time) {
        note = +note; if (!isFinite(note)) return;
        velocity = velocity == null ? 0.8 : clamp(+velocity || 0, 0, 1);
        if (velocity === 0) return d.noteOff(note, time);
        later(time, function () { down.add(note); call('noteOn', note, velocity, time); });
      },
      noteOff: function (note, time) { note = +note; later(time, function () { down.delete(note); call('noteOff', note, time); }); },
      // start the dongle's own dice from n, so copies in different browsers play alike (dongles without dice ignore it)
      seed: function (n) { call('seed', (+n || 0) >>> 0); },
      // a note with a length: on at time (or now), off dur seconds later
      note: function (note, velocity, dur, time) {
        var t0 = time != null && isFinite(time) ? time : actx ? actx.currentTime : 0;
        d.noteOn(note, velocity, t0); d.noteOff(note, t0 + Math.max(0.02, +dur || 0.25));
      },
      allNotesOff: function () {
        timers.forEach(function (h) { clearTimeout(h); }); timers.clear();
        var held = Array.from(down); down.clear();
        if (inst && inst.allNotesOff) call('allNotesOff'); else held.forEach(function (n) { call('noteOff', n); });
      },
      // raw MIDI bytes (a Web MIDI message's data): note on/off, all notes off
      midi: function (data) {
        var st = data[0] & 0xf0, a = data[1], b = data[2];
        if (st === 0x90 && b > 0) d.noteOn(a, b / 127);
        else if (st === 0x80 || (st === 0x90 && b === 0)) d.noteOff(a);
        else if (st === 0xb0 && (a === 123 || a === 120)) d.allNotesOff();
      },
      get asleep() { return asleep; },
      sleep: function (b) { asleep = !!b; if (asleep) d.allNotesOff(); if (inst) { try { inst.sleep && inst.sleep(asleep); } catch (e) {} } },
      dispose: function () { d.allNotesOff(); listeners = []; if (inst) { try { inst.dispose && inst.dispose(); } catch (e) {} } inst = null; attaching = null; },
      // knobs as Invisible Hands controls: InvisibleHands.create({ params: [...mine, ...crest.handsParams()] })
      handsParams: function (o) {
        o = o || {}; var pre = o.prefix == null ? def.id + '-' : o.prefix, lab = o.label == null ? def.name + ' ' : o.label;
        return def.params.filter(function (p) { return !o.only || o.only.indexOf(p.id) >= 0; }).map(function (p) {
          return { id: pre + p.id, label: txt(lab + p.label.charAt(0).toLowerCase() + p.label.slice(1), 64), kind: p.kind,
            get: function () { return toNorm(p, values[p.id]); },
            set: function (v) { set(p.id, fromNorm(p, v), 'hands'); } };
        });
      }
    };
    if (opts.preset) d.preset(opts.preset);
    return d;
  }

  // ---- a socket: a fixed place in a chain that dongles plug into and out of ---------------------
  // empty: 'pass' lets sound through unchanged, 'mute' lets nothing through (use 'mute' where the raw
  // input must never reach the output, as in a voice disguise).
  function socket(ctx, opts) {
    opts = opts || {};
    var input = ctx.createGain(), output = ctx.createGain(), through = ctx.createGain();
    var current = null, emptyMode = opts.empty === 'mute' ? 'mute' : 'pass';
    input.connect(through).connect(output);
    through.gain.value = emptyMode === 'pass' ? 1 : 0;
    var s = {
      input: input, output: output,
      get dongle() { return current; },
      plug: async function (src, o) {
        var dg = typeof src === 'string' ? await load(ctx, src, o) : await src.attach(ctx);
        s.unplug(true);
        current = dg;
        if (dg.input) input.connect(dg.input);
        dg.output.connect(output);
        through.gain.setTargetAtTime(0, ctx.currentTime, 0.01);
        return dg;
      },
      unplug: function (keepMuted) {
        if (!current) return;
        try { if (current.input) input.disconnect(current.input); } catch (e) {}
        try { current.output.disconnect(output); } catch (e) {}
        current = null;
        if (!keepMuted && emptyMode === 'pass') through.gain.setTargetAtTime(1, ctx.currentTime, 0.01);
      }
    };
    return s;
  }

  // ---- look ------------------------------------------------------------------------------------
  // the mark: a plug in two inks, a hair out of register
  function icon(o) {
    o = o || {}; var size = o.size || 24;
    var ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 32 32'); svg.setAttribute('width', size); svg.setAttribute('height', size);
    svg.setAttribute('class', 'idg-icon'); svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML =
      '<g transform="translate(1.4 1.4)" fill="var(--idg-yellow,#FFB000)"><rect x="9" y="11" width="14" height="13" rx="3"/><rect x="11.5" y="4" width="2.6" height="8" rx="1"/><rect x="17.9" y="4" width="2.6" height="8" rx="1"/></g>' +
      '<g fill="var(--idg-violet,#5B3FB0)"><rect x="9" y="11" width="14" height="13" rx="3"/><rect x="11.5" y="4" width="2.6" height="8" rx="1"/><rect x="17.9" y="4" width="2.6" height="8" rx="1"/></g>' +
      '<path d="M16 24v2.6c0 2.2-1.6 3.2-3.6 3.2H6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="0.1 3.4"/>' +
      '<circle cx="16" cy="17.5" r="2.1" fill="var(--idg-cut,#F2EFE6)"/>';
    return svg;
  }

  var styled = false;
  function style() {
    if (styled || typeof document === 'undefined') return; styled = true;
    var css = document.createElement('style');
    css.textContent =
      '.idg-panel{font:inherit;color:inherit;display:grid;gap:10px}' +
      '.idg-head{display:flex;align-items:center;gap:10px}.idg-head b{font-weight:700}.idg-head .idg-icon{flex:none}' +
      '.idg-by{opacity:.7;font-size:.86em}.idg-by a{color:inherit}' +
      '.idg-presets{display:flex;flex-wrap:wrap;gap:6px}' +
      '.idg-presets button{font:inherit;font-size:.86em;padding:4px 10px;border-radius:999px;border:1.5px solid currentColor;background:transparent;color:inherit;cursor:pointer}' +
      '.idg-presets button[aria-pressed=true]{background:var(--idg-violet,#5B3FB0);border-color:var(--idg-violet,#5B3FB0);color:#fff}' +
      '.idg-knob{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;align-items:center}' +
      '.idg-knob span{display:inline-flex;align-items:center;gap:6px}.idg-knob output{font-variant-numeric:tabular-nums;opacity:.8;font-size:.9em}' +
      '.idg-knob input{grid-column:1/-1;width:100%;accent-color:var(--idg-violet,#5B3FB0)}' +
      '.idg-toggle{grid-template-columns:auto minmax(0,1fr);cursor:pointer}.idg-toggle input{grid-column:auto;width:18px;height:18px;margin:0}' +
      '.idg-keys{display:grid;gap:8px}.idg-kb{position:relative;height:120px;user-select:none;-webkit-user-select:none;touch-action:none}' +
      '.idg-kb i{position:absolute;top:0;box-sizing:border-box;border:1.5px solid currentColor;border-radius:0 0 5px 5px}' +
      '.idg-kb i.w{height:100%;background:var(--idg-cut,#fff)}.idg-kb i.b{height:62%;background:currentColor;z-index:1}' +
      '.idg-kb i.on{background:var(--idg-violet,#5B3FB0)!important;border-color:var(--idg-violet,#5B3FB0)}' +
      '.idg-kb i span{position:absolute;bottom:4px;left:0;right:0;text-align:center;font-size:10px;opacity:.55;pointer-events:none}' +
      '.idg-krow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:.86em}' +
      '.idg-krow button{font:inherit;padding:4px 10px;border-radius:999px;border:1.5px solid currentColor;background:transparent;color:inherit;cursor:pointer}' +
      '.idg-chain{display:grid;gap:10px}.idg-stages,.idg-add{display:flex;flex-wrap:wrap;gap:6px;align-items:center}' +
      '.idg-stage{display:inline-flex;align-items:center;gap:2px;padding:3px 4px 3px 10px;border-radius:999px;background:var(--idg-violet,#5B3FB0);color:#fff}.idg-stage b{font-weight:600;margin-right:4px}' +
      '.idg-stage button{font:inherit;width:26px;height:26px;border:0;border-radius:50%;background:transparent;color:inherit;cursor:pointer}.idg-stage button:hover{background:rgba(255,255,255,.2)}' +
      '.idg-stages>i{font-style:normal;opacity:.6}.idg-empty{opacity:.7;font-size:.9em}' +
      '.idg-add button{font:inherit;font-size:.9em;padding:4px 10px;border-radius:999px;border:1.5px dashed currentColor;background:transparent;color:inherit;cursor:pointer}' +
      '.idg-knobs{display:grid;gap:8px}.idg-knobs summary{cursor:pointer;font-weight:600}.idg-knobs .idg-panel{padding:8px 0 4px}';
    document.head.appendChild(css);
  }

  function fmt(p, x) {
    if (p.kind === 'toggle') return x >= (p.min + p.max) / 2 ? 'on' : 'off';
    if (p.choices && p.choices[Math.round(x - p.min)] != null) return p.choices[Math.round(x - p.min)];
    var d = p.step >= 1 ? 0 : p.step >= 0.1 ? 1 : 2;
    if (p.unit === 'st') return (x > 0 ? '+' : '') + x.toFixed(d) + ' st';
    return x.toFixed(d) + (p.unit ? (p.unit === '×' ? '×' : ' ' + p.unit) : '');
  }

  // A plain panel: name, maker, presets, one slider per knob. Takes the host page's font and colour.
  // With { hands }, each knob gets the Invisible Hands mark and hand moves recentre modulation.
  function panel(d, o) {
    o = o || {}; style();
    var box = document.createElement('div'); box.className = 'idg-panel';
    if (o.head !== false) {
      var head = document.createElement('div'); head.className = 'idg-head';
      head.appendChild(icon({ size: 22 }));
      var t = document.createElement('div');
      var b = document.createElement('b'); b.textContent = d.name; t.appendChild(b);
      if (d.by) {
        var by = document.createElement('div'); by.className = 'idg-by';
        if (d.link) { var a = document.createElement('a'); a.href = d.link; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'by ' + d.by; by.appendChild(a); }
        else by.textContent = 'by ' + d.by;
        t.appendChild(by);
      }
      head.appendChild(t); box.appendChild(head);
    }
    var chips = [];
    if (d.presets.length && o.presets !== false) {
      var pr = document.createElement('div'); pr.className = 'idg-presets'; pr.setAttribute('role', 'group'); pr.setAttribute('aria-label', d.name + ' presets');
      d.presets.forEach(function (p) {
        var btn = document.createElement('button'); btn.type = 'button'; btn.textContent = p.name; btn.setAttribute('aria-pressed', 'false');
        btn.addEventListener('click', function () { d.preset(p.name); chips.forEach(function (c) { c.setAttribute('aria-pressed', String(c === btn)); }); recentre(); });
        chips.push(btn); pr.appendChild(btn);
      });
      box.appendChild(pr);
    }
    var rows = {};
    var prefix = o.prefix == null ? d.id + '-' : o.prefix;
    function recentre() { if (o.hands) d.params.forEach(function (p) { o.hands.recenter(prefix + p.id); }); }
    d.params.forEach(function (p) {
      if (o.only && o.only.indexOf(p.id) < 0) return;
      var row = document.createElement('label'); row.className = 'idg-knob';
      var name = document.createElement('span'); name.textContent = p.label;
      if (o.hands) name.appendChild(o.hands.tag(prefix + p.id));
      var out = document.createElement('output'), r = document.createElement('input');
      var hand = function () { chips.forEach(function (c) { c.setAttribute('aria-pressed', 'false'); }); if (o.hands) o.hands.recenter(prefix + p.id); };
      if (p.kind === 'toggle') {
        row.className = 'idg-knob idg-toggle';
        r.type = 'checkbox'; r.checked = d.getNorm(p.id) >= 0.5;
        r.addEventListener('change', function () { d.setNorm(p.id, r.checked ? 1 : 0, 'hand'); hand(); });
        row.appendChild(r); row.appendChild(name);
      } else {
        r.type = 'range'; r.min = 0; r.max = 1; r.step = 0.001; r.value = d.getNorm(p.id); out.textContent = fmt(p, d.get(p.id));
        r.addEventListener('input', function () { d.setNorm(p.id, +r.value, 'hand'); hand(); });
        row.appendChild(name); row.appendChild(out); row.appendChild(r);
      }
      box.appendChild(row);
      rows[p.id] = { r: r, out: out, p: p };
    });
    d.on(function (id, x, why) {
      var row = rows[id]; if (!row) return;
      if (row.p.kind === 'toggle') { row.r.checked = d.getNorm(id) >= 0.5; return; }
      if (why !== 'hand') row.r.value = d.getNorm(id);
      row.out.textContent = fmt(row.p, x);
    });
    return box;
  }

  // A keyboard for dongles with notes: on-screen keys (mouse and multi-touch), the computer's keys
  // (A W S E D F T G Y H U J K O L P ; , Z and X shift octaves), and any MIDI keyboard the browser can see.
  function keys(d, o) {
    o = o || {}; style();
    var box = document.createElement('div'); box.className = 'idg-keys';
    var base = o.from == null ? 60 : o.from, octaves = o.octaves || 2, vel = o.velocity || 0.8;
    var kb = document.createElement('div'); kb.className = 'idg-kb'; kb.setAttribute('aria-label', d.name + ' keyboard');
    var els = {}, whites = [], W = 0;
    var BL = { 1: 1, 3: 1, 6: 1, 8: 1, 10: 1 };
    function build() {
      kb.textContent = ''; els = {}; whites = [];
      for (var m = base; m <= base + 12 * octaves; m++) if (!BL[m % 12]) whites.push(m);
      W = 100 / whites.length;
      whites.forEach(function (m, i) { var k = document.createElement('i'); k.className = 'w'; k.style.left = i * W + '%'; k.style.width = W + '%'; if (m % 12 === 0) { var t = document.createElement('span'); t.textContent = 'C' + (m / 12 - 1); k.appendChild(t); } els[m] = k; kb.appendChild(k); });
      whites.forEach(function (m, i) { if (BL[(m + 1) % 12] && m + 1 <= base + 12 * octaves) { var k = document.createElement('i'); k.className = 'b'; k.style.left = (i + 0.68) * W + '%'; k.style.width = W * 0.64 + '%'; els[m + 1] = k; kb.appendChild(k); } });
    }
    build();
    var lit = function (m, on) { if (els[m]) els[m].classList.toggle('on', on); };
    var on = function (m, v) { d.noteOn(m, v == null ? vel : v); lit(m, true); };
    var off = function (m) { d.noteOff(m); lit(m, false); };
    var ptrs = new Map();
    function at(e) { var el = document.elementFromPoint(e.clientX, e.clientY); for (var m in els) if (els[m] === el) return +m; return null; }
    kb.addEventListener('pointerdown', function (e) { e.preventDefault(); var m = at(e); if (m == null) return; try { kb.setPointerCapture(e.pointerId); } catch (x) {} ptrs.set(e.pointerId, m); on(m); });
    kb.addEventListener('pointermove', function (e) { if (!ptrs.has(e.pointerId)) return; var m = at(e), old = ptrs.get(e.pointerId); if (m != null && m !== old) { off(old); ptrs.set(e.pointerId, m); on(m); } });
    var up = function (e) { if (!ptrs.has(e.pointerId)) return; off(ptrs.get(e.pointerId)); ptrs.delete(e.pointerId); };
    kb.addEventListener('pointerup', up); kb.addEventListener('pointercancel', up);
    // computer keys
    var MAP = 'awsedftgyhujkolp;'.split(''), shift = 0, held = {};
    function typing(e) { var t = e.target; return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && t.type !== 'range' && t.type !== 'checkbox'); }
    function kd(e) {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e) || e.repeat) return;
      var k = e.key.toLowerCase();
      if (k === 'z' || k === 'x') { shift = Math.max(-3, Math.min(3, shift + (k === 'z' ? -1 : 1))); oct.textContent = octName(); return; }
      var i = MAP.indexOf(k); if (i < 0 || held[k] != null) return;
      var m = base + 12 * shift + i; held[k] = m; on(m); e.preventDefault();
    }
    function ku(e) { var k = e.key.toLowerCase(); if (held[k] == null) return; off(held[k]); delete held[k]; }
    if (o.computerKeys !== false) { root.addEventListener('keydown', kd); root.addEventListener('keyup', ku); root.addEventListener('blur', function () { for (var k in held) off(held[k]); held = {}; }); }
    var row = document.createElement('div'); row.className = 'idg-krow';
    var oct = document.createElement('span');
    function octName() { return 'Keys A–; play from C' + (Math.floor(base / 12) - 1 + shift) + ' · Z/X shift'; }
    oct.textContent = octName();
    row.appendChild(oct);
    if (o.midi !== false && typeof navigator !== 'undefined' && navigator.requestMIDIAccess) {
      var mb = document.createElement('button'); mb.type = 'button'; mb.textContent = 'Use a MIDI keyboard';
      mb.addEventListener('click', function () {
        navigator.requestMIDIAccess().then(function (acc) {
          var names = [];
          var hook = function () { names = []; acc.inputs.forEach(function (inp) { inp.onmidimessage = function (ev) { d.midi(ev.data); var st = ev.data[0] & 0xf0; if (st === 0x90 || st === 0x80) lit(ev.data[1], st === 0x90 && ev.data[2] > 0); }; names.push(inp.name); }); mb.textContent = names.length ? 'MIDI: ' + names.join(', ') : 'No MIDI keyboard found'; };
          hook(); acc.onstatechange = hook;
        }, function () { mb.textContent = 'MIDI not allowed'; });
      });
      row.appendChild(mb);
    }
    box.appendChild(kb); box.appendChild(row);
    box.destroy = function () { root.removeEventListener('keydown', kd); root.removeEventListener('keyup', ku); d.allNotesOff(); };
    return box;
  }

  // ---- a chain: dongles in an order the listener chooses, with its own controls -----------------
  // chain({ dongles: [d, …], order: ['crest'], empty: 'pass'|'mute', hands, onchange })
  //   c.el                      the controls: the chain as stages (← → ×), + buttons, a knob panel per stage
  //   c.connect(ctx, from, to)  wires from → each dongle in order → to (call again to move it)
  //   c.order, c.set([...ids])  read or set the order; ids not offered are ignored
  // Only links that change are touched; dongles out of the chain sleep. With nothing in it, 'pass'
  // joins from to to, 'mute' leaves them apart.
  function chain(o) {
    o = o || {}; style();
    var list = Array.isArray(o.dongles) ? o.dongles : Object.keys(o.dongles || {}).map(function (k) { return o.dongles[k]; });
    var by = {}; list.forEach(function (d) { by[d.id] = d; });
    var order = (o.order || []).filter(function (id) { return by[id]; });
    var ctx = null, from = null, to = null, links = [], route = '', q = Promise.resolve(), panels = {}, subs = [];
    if (o.onchange) subs.push(o.onchange);
    var el = document.createElement('div'); el.className = 'idg-chain';
    var stages = document.createElement('div'); stages.className = 'idg-stages'; stages.setAttribute('role', 'list'); stages.setAttribute('aria-label', o.label || 'Dongle chain');
    var add = document.createElement('div'); add.className = 'idg-add'; add.setAttribute('role', 'group'); add.setAttribute('aria-label', 'Add a dongle');
    var knobs = document.createElement('div'); knobs.className = 'idg-knobs';
    el.appendChild(stages); el.appendChild(add); el.appendChild(knobs);
    function btn(t, label, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.setAttribute('aria-label', label); b.title = label; b.addEventListener('click', fn); return b; }
    function changed() { draw(); wire(); subs.forEach(function (f) { try { f(order.slice()); } catch (e) {} }); }
    function draw() {
      stages.textContent = ''; add.textContent = ''; knobs.textContent = '';
      if (!order.length) { var e = document.createElement('span'); e.className = 'idg-empty'; e.textContent = o.empty === 'mute' ? 'Nothing plugged in: silent' : 'Nothing plugged in: straight through'; stages.appendChild(e); }
      order.forEach(function (id, i) {
        var d = by[id], s = document.createElement('span'); s.className = 'idg-stage'; s.setAttribute('role', 'listitem');
        if (i) { var ar = document.createElement('i'); ar.textContent = '→'; ar.setAttribute('aria-hidden', 'true'); stages.appendChild(ar); }
        var n = document.createElement('b'); n.textContent = d.name; s.appendChild(n);
        s.appendChild(btn('←', 'Move earlier: ' + d.name, function () { if (i > 0) { order.splice(i, 1); order.splice(i - 1, 0, id); changed(); } }));
        s.appendChild(btn('→', 'Move later: ' + d.name, function () { if (i < order.length - 1) { order.splice(i, 1); order.splice(i + 1, 0, id); changed(); } }));
        s.appendChild(btn('×', 'Take out: ' + d.name, function () { order.splice(i, 1); changed(); }));
        stages.appendChild(s);
        var det = document.createElement('details'); det.open = i === order.length - 1;
        var sum = document.createElement('summary'); sum.textContent = d.name; det.appendChild(sum);
        if (!panels[id]) panels[id] = panel(d, { hands: o.hands, head: false });
        det.appendChild(panels[id]); knobs.appendChild(det);
      });
      list.forEach(function (d) { if (order.indexOf(d.id) < 0) add.appendChild(btn('+ ' + d.name, 'Add ' + d.name, function () { order.push(d.id); changed(); })); });
    }
    function wire() {
      q = q.then(async function () {
        if (!ctx) return;
        var r = order.join(','); if (r === route) return; route = r;
        links.forEach(function (l) { try { l[0].disconnect(l[1]); } catch (e) {} }); links = [];
        var cur = from;
        for (var i = 0; i < order.length; i++) {
          var d = by[order[i]]; await d.attach(ctx);
          if (d.input) { cur.connect(d.input); links.push([cur, d.input]); }
          cur = d.output;
        }
        if (order.length || o.empty !== 'mute') { cur.connect(to); links.push([cur, to]); }
        list.forEach(function (d) { if (d.sleep) d.sleep(order.indexOf(d.id) < 0); });
      }).catch(function (e) { if (typeof console !== 'undefined') console.warn('dongle chain', e); });
      return q;
    }
    draw();
    return {
      el: el,
      get order() { return order.slice(); },
      get dongles() { return by; },
      set: function (ids) { order = (ids || []).filter(function (id, i, a) { return by[id] && a.indexOf(id) === i; }); changed(); return q; },
      connect: function (c, a, b) { links.forEach(function (l) { try { l[0].disconnect(l[1]); } catch (e) {} }); links = []; route = '\u0000'; ctx = c; from = a; to = b; return wire(); },
      onchange: function (f) { subs.push(f); },
      ready: function () { return q; }
    };
  }

  // The list of known dongles, kept on the site.
  function catalogue(url) {
    return fetch(url || 'https://linglab.org/invisibledongles/dongles.json').then(function (r) { return r.json(); });
  }

  var api = { version: VERSION, load: load, socket: socket, chain: chain, panel: panel, keys: keys, icon: function (o) { return icon(o); },
    catalogue: catalogue, toNorm: toNorm, fromNorm: fromNorm, wamSdk: null };
  root.InvisibleDongles = api;
})(typeof window !== 'undefined' ? window : globalThis);
