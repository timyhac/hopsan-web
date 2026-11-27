// Web Worker hosting the HopsanCore WebAssembly module, so simulations never block the UI.
import createHopsan from '../wasm/hopsan.mjs';
import { HopsanEngine } from './engine.js';

let engine;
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
        const transfer = [ res.time?.buffer, ...(res.vars || []).map(v => v.data.buffer) ].filter(Boolean);
        reply({ result: res }, transfer);
        break;
      }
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
