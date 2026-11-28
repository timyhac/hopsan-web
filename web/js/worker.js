// Web Worker hosting the HopsanCore WebAssembly module, so simulations never block the UI.
import createHopsan from '../wasm/hopsan.mjs';
import { HopsanEngine } from './engine.js';
import { runOptimization } from './optimize.js';

let engine;
let rt = null;   // real-time session: {ids}
const ready = createHopsan().then(m => (engine = new HopsanEngine(m)));

self.onmessage = async ({ data: msg }) => {
  const reply = (payload, transfer = []) => self.postMessage({ id: msg.id, ...payload }, transfer);
  try {
    await ready;
    switch (msg.cmd) {
      case 'boot':
        reply({ ok: true, version: engine.version(), library: engine.library() });
        break;
      case 'files':
        for (const f of msg.files) engine.writeFile(f.name, new Uint8Array(f.data));
        reply({ ok: true });
        break;
      case 'simulate': {
        const t0 = performance.now();
        let last = 0;
        const res = engine.run(msg.xml, {
          ...msg.opts, chunks: 200,
          onProgress: p => {
            const now = performance.now();
            if (now - last > 50) { last = now; self.postMessage({ id: msg.id, progress: p }); }
          },
        });
        res.elapsed = (performance.now() - t0) / 1000;
        if (msg.opts.only) res.vars = (res.vars || []).filter(v => msg.opts.only.includes(v.path));
        const transfer = [ res.time?.buffer, ...(res.vars || []).map(v => v.data.buffer) ].filter(Boolean);
        reply({ result: res }, transfer);
        break;
      }
      case 'optimize': {
        let last = 0;
        const res = runOptimization(engine, msg.xml, msg.spec, (step, best, evaluations) => {
          const now = performance.now();
          if (now - last > 100) { last = now; self.postMessage({ id: msg.id, progress: { step, best, evaluations } }); }
          return true;
        });
        reply({ result: res });
        break;
      }
      case 'measure': {
        const loaded = engine.load(msg.xml);
        reply({ result: loaded.ok ? engine.measureTimes(msg.targetMs) : { ok: false, messages: loaded.messages } });
        break;
      }
      // Real-time simulation: initialize once, then advance step by step reading/writing node values
      case 'rt-start': {
        const loaded = engine.load(msg.xml);
        if (!loaded.ok) { reply({ ok: false, messages: loaded.messages }); break; }
        const init = engine.initialize({ startTime: msg.opts.startTime, stopTime: msg.opts.stopTime, timestep: msg.opts.timestep, logSamples: 2 });
        if (!init.ok) { reply({ ok: false, messages: [ ...loaded.messages, ...init.messages ] }); break; }
        rt = { ids: engine.registerNodes(msg.nodes) };
        reply({ ok: true, ids: rt.ids, messages: [ ...loaded.messages, ...init.messages ] });
        break;
      }
      case 'rt-step': {
        if (!rt) { reply({ error: 'Real-time simulation not started' }); break; }
        for (const [ slot, value ] of msg.sets) engine.setNode(rt.ids[slot], value);
        const ok = engine.simulateTo(msg.t);
        const values = engine.nodeValues(rt.ids);
        reply({ ok, time: engine.currentTime(), values }, [ values.buffer ]);
        break;
      }
      case 'rt-stop':
        rt = null;
        reply({ ok: true });
        break;
      case 'check': {
        const res = engine.load(msg.xml);
        reply({ result: res });
        break;
      }
      default:
        reply({ error: `Unknown command ${msg.cmd}` });
    }
  } catch (e) {
    reply({ error: String(e?.message || e) });
  }
};
