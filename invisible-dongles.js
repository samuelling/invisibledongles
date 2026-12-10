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
        kind: p.kind === 'toggle' || p.kind === 'trig' ? p.kind : 'cont' };
    });
    return {
      id: txt(def.id || 'dongle', 48), name: txt(def.name || def.id || 'Dongle', 64), by: txt(def.by, 80),
      about: txt(def.about, 400), link: /^https?:\/\//.test(def.link || '') ? def.link : '',
      kind: def.kind === 'source' ? 'source' : 'effect', params: params,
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

  // ---- load: fetch the module, then (with an AudioContext) add its worklets and build it ----------
  // load(null, src) gives the knobs, presets and panel with no sound yet; d.attach(ctx) builds it later.
  async function load(ctx, src, opts) {
    opts = opts || {};
    var base = (root.location && root.location.href) || undefined;
    var url = new URL(src, base).href;
    var mod = await import(/* webpackIgnore: true */ url);
    var d = wrap(check(mod.default || mod.dongle, url), url, opts);
    if (ctx) await d.attach(ctx);
    return d;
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
    var values = {}, listeners = [], asleep = false, inst = null, attaching = null;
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
      format: VERSION, url: url, id: def.id, name: def.name, by: def.by, about: def.about, link: def.link, kind: def.kind,
      params: def.params, presets: def.presets,
      get input() { return inst ? inst.input || null : null; },
      get output() { return inst ? inst.output : null; },
      get ready() { return !!inst; },
      // build the sound engine in this AudioContext (once); knob values set before now carry over
      attach: function (ctx) {
        if (inst) return Promise.resolve(d);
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
      get asleep() { return asleep; },
      sleep: function (b) { asleep = !!b; if (inst) { try { inst.sleep && inst.sleep(asleep); } catch (e) {} } },
      dispose: function () { listeners = []; if (inst) { try { inst.dispose && inst.dispose(); } catch (e) {} } inst = null; attaching = null; },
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
      '.idg-knob input{grid-column:1/-1;width:100%;accent-color:var(--idg-violet,#5B3FB0)}';
    document.head.appendChild(css);
  }

  function fmt(p, x) {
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
      var out = document.createElement('output');
      var r = document.createElement('input'); r.type = 'range'; r.min = 0; r.max = 1; r.step = 0.001;
      r.value = d.getNorm(p.id); out.textContent = fmt(p, d.get(p.id));
      r.addEventListener('input', function () {
        d.setNorm(p.id, +r.value, 'hand'); chips.forEach(function (c) { c.setAttribute('aria-pressed', 'false'); });
        if (o.hands) o.hands.recenter(prefix + p.id);
      });
      row.appendChild(name); row.appendChild(out); row.appendChild(r); box.appendChild(row);
      rows[p.id] = { r: r, out: out, p: p };
    });
    d.on(function (id, x, why) {
      var row = rows[id]; if (!row) return;
      if (why !== 'hand') row.r.value = d.getNorm(id);
      row.out.textContent = fmt(row.p, x);
    });
    return box;
  }

  // The list of known dongles, kept on the site.
  function catalogue(url) {
    return fetch(url || 'https://linglab.org/invisibledongles/dongles.json').then(function (r) { return r.json(); });
  }

  root.InvisibleDongles = { version: VERSION, load: load, socket: socket, panel: panel, icon: function (o) { return icon(o); },
    catalogue: catalogue, toNorm: toNorm, fromNorm: fromNorm };
})(typeof window !== 'undefined' ? window : globalThis);
