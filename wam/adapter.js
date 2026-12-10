// The bridge to Web Audio Modules: any dongle, wrapped as a WAM 2.0 plugin, so WAM hosts (DAWs, pedalboards,
// sequencers on the web) can load it like any other plugin. Each wam/<id>/index.js is three lines that call this.
import { WebAudioModule } from '../vendor/wam/sdk.js';
import { CompositeAudioNode, ParamMgrFactory } from '../vendor/wam/sdk-parammgr.js';
import '../invisible-dongles.js';

class DongleNode extends CompositeAudioNode {}

export function dongleWam(dongleUrl, descriptorUrl) {
  return class DongleWam extends WebAudioModule {
    constructor(groupId, audioContext) { super(groupId, audioContext); this._descriptorUrl = descriptorUrl; }
    async initialize(state) { await this._loadDescriptor(); return super.initialize(state); }
    async createAudioNode(initialState) {
      const ctx = this.audioContext, ID = globalThis.InvisibleDongles;
      const d = await ID.load(ctx, dongleUrl);
      d.sleep(false);
      // every knob becomes a WAM parameter; the parameter manager calls onChange when a host moves it
      const internalParamsConfig = {};
      for (const p of d.params) {
        internalParamsConfig[p.id] = {
          label: p.label, type: p.kind === 'toggle' ? 'boolean' : p.choices ? 'choice' : p.step >= 1 ? 'int' : 'float',
          defaultValue: d.get(p.id), minValue: p.min, maxValue: p.max, units: p.unit || '',
          discreteStep: p.step >= 1 ? p.step : 0, choices: p.choices || [], automationRate: 30,
          onChange: v => d.set(p.id, v, 'wam')
        };
      }
      const mgr = await ParamMgrFactory.create(this, { internalParamsConfig });
      const node = new DongleNode(ctx);
      if (d.input) node.connect(d.input);        // before _output is set, connect() is the node's own input side
      node._output = d.output;
      node._wamNode = mgr;
      mgr.addEventListener('wam-midi', e => d.midi(e.detail.data.bytes));
      this._dongle = d;
      if (initialState) await node.setState(initialState);
      return node;
    }
    async createGui() {
      const ID = globalThis.InvisibleDongles, d = this._dongle, el = document.createElement('div');
      el.style.cssText = 'font:14px system-ui,sans-serif;padding:12px;min-width:300px;max-width:420px;background:#FBFAF5;color:#16181B';
      el.append(ID.panel(d));
      if (d.notes) { const k = ID.keys(d, { from: 60, octaves: 2, computerKeys: false }); k.style.marginTop = '12px'; el.append(k); }
      return el;
    }
    destroyGui(el) { el.remove(); }
  };
}
