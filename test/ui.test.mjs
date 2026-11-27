// Drives the real web UI (index.html + web/js) in jsdom. The Web Worker is replaced by an
// in-process stand-in that runs the same wasm engine, so simulations are real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const web = new URL('../web/', import.meta.url);
const html = readFileSync(new URL('index.html', web), 'utf8').replace(/<script[^>]*app\.js[^>]*><\/script>/, '');
const dom = new JSDOM(html, { url: 'http://localhost/', pretendToBeVisual: true });
const w = dom.window;
const { HopsanEngine } = await import('../web/js/engine.js');
const engine = new HopsanEngine(await (await import('../web/wasm/hopsan.mjs')).default());

/** Stand-in for web/js/worker.js speaking the same message protocol. */
class FakeWorker {
  static instances = [];
  static holdSimulations = false;   // when true, simulate requests never answer (to test abort)
  received = [];
  constructor() { FakeWorker.instances.push(this); }
  terminate() { this.terminated = true; }
  postMessage(msg) {
    this.received.push(msg);
    setTimeout(() => {
      if (this.terminated) return;
      const reply = p => this.onmessage({ data: { id: msg.id, ...p } });
      if (msg.cmd === 'boot') reply({ ok: true, version: engine.version(), library: engine.library() });
      else if (msg.cmd === 'files') { msg.files.forEach(f => engine.writeFile(f.name, new Uint8Array(f.data))); reply({ ok: true }); }
      else if (msg.cmd === 'simulate' && !FakeWorker.holdSimulations) {
        const res = engine.run(msg.xml, msg.opts);
        reply({ result: { ...res, elapsed: 0 } });
      }
    });
  }
}

const noopCtx = new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 10 }) : () => {}, set: () => true });
w.HTMLCanvasElement.prototype.getContext = () => noopCtx;
w.SVGElement.prototype.getBBox = () => ({ x: 2400, y: 2400, width: 50, height: 50 });
w.Element.prototype.setPointerCapture = () => {};
Object.assign(globalThis, {
  window: w, document: w.document, DOMParser: w.DOMParser, XMLSerializer: w.XMLSerializer, Node: w.Node,
  localStorage: w.localStorage, Worker: FakeWorker, requestAnimationFrame: f => setTimeout(f, 0),
  ResizeObserver: class { observe() {} }, confirm: () => true, prompt: () => null,
  fetch: async url => {
    const file = new URL(decodeURIComponent(new URL(url, 'http://localhost/').pathname.slice(1)), web);
    const body = readFileSync(file);
    return { ok: true, text: async () => body.toString('utf8'), json: async () => JSON.parse(body),
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  },
});
const errors = [];
w.addEventListener('error', e => errors.push(e.message));
process.on('unhandledRejection', e => errors.push(String(e?.stack || e)));

const $ = id => w.document.getElementById(id);
const $$ = sel => [ ...w.document.querySelectorAll(sel) ];
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
const until = async (cond, ms = 10000) => {
  for (const t0 = Date.now(); !cond(); await tick()) if (Date.now() - t0 > ms) throw new Error('timed out');
};
const pointer = (el, type) => el.dispatchEvent(new w.MouseEvent(type, { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
const click = el => pointer(el, 'click');
const select = compEl => { pointer(compEl.querySelector('[data-comp]'), 'pointerdown'); pointer($('diagram'), 'pointerup'); };
const comp = name => $$('#diagram .comp').find(g => g.__comp.getAttribute('name') === name);
const simulate = async () => { click($('btn-sim')); await until(() => !$('btn-sim').disabled && $('status').textContent.startsWith('Sim')); };

await import('../web/js/app.js');
await until(() => $('sel-example').options.length > 1 && $$('#diagram .comp').length > 0);

test('boots with the wasm core, Hopsan library and the default example', () => {
  assert.match($('status').textContent, /HopsanCore .* \(WebAssembly\) · \d+ components/);
  assert.ok($$('.lib-item').length > 300);
  assert.equal($('sel-example').options.length - 1, 22);
  assert.equal($$('#diagram .comp:not(.textbox)').length, 20);
  assert.equal($$('#diagram .comp.textbox').length, 2);   // the example's text boxes are editable items
  assert.equal($('in-stop').value, '3');
});

test('simulating lists variables and auto-plots the model\'s sensor output', async () => {
  await simulate();
  assert.match($('status').textContent, /^Simulated 3 s .* 168 variables/);
  assert.ok($$('#var-tree details').length > 5);
  const legend = $$('.legend .entry').map(e => e.textContent);
  assert.ok(legend.some(t => t.includes('Position_Sensor.out.Value')), legend.join(' | '));
  assert.ok(!legend.some(t => t.includes('Mass.P1.Position')), 'mirrored duplicate positions are not auto-plotted');
});

test('parameter edits and renames are undoable', () => {
  select(comp('Mass'));
  assert.equal($('props-title').textContent, 'Mass');
  const mInput = $$('.prow').find(r => r.querySelector('label').textContent === 'm').querySelector('input');
  mInput.value = '250';
  mInput.dispatchEvent(new w.Event('change'));
  const massValue = () => [ ...comp('Mass').__comp.querySelectorAll('parameter') ].find(p => p.getAttribute('name') === 'm').getAttribute('value');
  assert.equal(massValue(), '250');

  const nameInput = $('props').querySelector('.field input');
  nameInput.value = 'Load mass';
  nameInput.dispatchEvent(new w.Event('change'));
  assert.ok(comp('Load_mass'), 'renamed (sanitised) in the diagram');

  click($('btn-undo'));
  assert.ok(comp('Mass') && !comp('Load_mass'), 'rename undone');
  assert.equal(massValue(), '250');
  click($('btn-undo'));
  assert.equal(massValue(), '100', 'parameter edit undone');
  click($('btn-redo'));
  assert.equal(massValue(), '250');
});

test('library double-click adds a component; port click lists its variables', () => {
  const before = $$('#diagram .comp').length;
  $$('.lib-item')[0].dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  assert.equal($$('#diagram .comp').length, before + 1);
  click($('btn-undo'));
  assert.equal($$('#diagram .comp').length, before);

  const port = comp('Mass').querySelector('.port:not(.hidden)');
  pointer(port, 'pointerdown');
  pointer($('diagram'), 'pointerup');
  assert.equal($('port-menu').hidden, false);
  assert.ok($$('#port-menu .item').length >= 4);
});

test('subsystems open from the diagram and the breadcrumb navigates back', async () => {
  $('sel-example').value = 'models/Sub System Example.hmf';
  $('sel-example').dispatchEvent(new w.Event('change'));
  await until(() => comp('Servo1'));
  comp('Servo1').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  assert.equal($('breadcrumb').textContent, 'Sub_System_Example › Servo1');
  click($('breadcrumb').querySelector('a'));
  assert.equal($('breadcrumb').textContent, '');
  assert.ok(comp('Servo1'));
});

test('edited HMF source is applied to the diagram', () => {
  click($$('[data-tab]').find(b => b.dataset.tab === 'source'));
  $('source').value = $('source').value.replace('name="Pulse"', 'name="Pulse_renamed"');
  click($('btn-apply-source'));
  assert.ok(comp('Pulse_renamed'));
  assert.equal($('view-diagram').hidden, false);
});

test('aborting a simulation restarts the worker and re-sends uploaded data files', async () => {
  const csv = new TextEncoder().encode('0,0\n1,1\n').buffer;
  const fileList = [ new File([ csv ], 'table.csv') ];   // Node's File: jsdom's lacks arrayBuffer()
  Object.defineProperty($('file-open'), 'files', { value: fileList, configurable: true });
  $('file-open').dispatchEvent(new w.Event('change'));
  await until(() => $$('.msg').some(m => m.textContent.includes('table.csv')));

  FakeWorker.holdSimulations = true;
  click($('btn-sim'));
  await tick(50);
  click($('btn-abort'));
  await until(() => !$('btn-sim').disabled);
  FakeWorker.holdSimulations = false;
  await tick(50);
  const fresh = FakeWorker.instances.at(-1);
  assert.ok(FakeWorker.instances.at(-2).terminated, 'old worker terminated');
  assert.ok(fresh.received.some(m => m.cmd === 'files' && m.files.some(f => f.name === 'table.csv')), 'uploaded file re-sent');
  assert.ok($$('.msg.warning').some(m => m.textContent.includes('aborted')));
});

test('no uncaught errors', () => {
  assert.deepEqual(errors, []);
});
