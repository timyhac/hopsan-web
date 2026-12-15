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

// ---- user libraries: the test library, and an in-memory IndexedDB holding one saved in an "earlier visit" ----
const sysport = (name, x) => `<systemport name="${name}" typename="HopsanGUIContainerPort" cqstype="hasNoCqsType"><hopsangui><pose x="${x}" y="0" a="0" flipped="false"/></hopsangui></systemport>`;
// One subsystem: a laminar orifice whose Kc is the subsystem's parameter "Kc"
const LIBRARY = {
  'TestLib/TestLib.xml': `<hopsancomponentlibrary version="0.2"><id>test-lib</id><name>Test Library</name><componentxml>parts/Restrictor.xml</componentxml></hopsancomponentlibrary>`,
  'TestLib/parts/Restrictor.xml': `<hopsanobjectappearance version="0.3"><modelobject typename="Subsystem" displayname="Restrictor" subtypename="TestRestrictor" hmffile="Restrictor.hmf">
    <icons><icon path="Restrictor.svg" type="user" scale="1" iconrotation="ON"/></icons>
    <ports><port name="In" x="0" y="0.5" a="180"/><port name="Out" x="1" y="0.5" a="0"/></ports></modelobject></hopsanobjectappearance>`,
  'TestLib/parts/Restrictor.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#ddd"/></svg>',
  'TestLib/parts/Restrictor.hmf': `<?xml version="1.0"?><hopsanmodelfile hmfversion="0.4" hopsanguiversion="2.23.1" hopsancoreversion="2.23.1">
    <requirements><componentlibrary>HopsanDefaultComponentLibrary</componentlibrary></requirements>
    <system name="Restrictor" typename="Subsystem" cqstype="Q" subtypename="">
      <simulationtime start="0" stop="1" timestep="0.001" inherit_timestep="true"/>
      <parameters><parameter name="Kc" value="1e-11" type="double" unit="m^5/Ns"/></parameters>
      <objects>${sysport('In', 0)}${sysport('Out', 200)}
        <component name="Orifice" typename="HydraulicLaminarOrifice"><parameters><parameter name="Kc#Value" value="Kc" type="double"/></parameters></component>
      </objects>
      <connections><connect startcomponent="In" startport="In" endcomponent="Orifice" endport="P1"/><connect startcomponent="Orifice" startport="P2" endcomponent="Out" endport="Out"/></connections>
    </system></hopsanmodelfile>`,
};
const savedDb = new Map([ [ 'Saved.zip', { name: 'Saved.zip', files: new Map(Object.entries(LIBRARY).map(([ p, t ]) => [
  p.replace('TestLib/', 'Saved/'), new TextEncoder().encode(t.replace('TestRestrictor', 'SavedRestrictor').replace('displayname="Restrictor"', 'displayname="Saved restrictor"')) ])) } ] ]);
const later = (req, result) => { req.result = result; setTimeout(() => req.onsuccess?.()); return req; };
const indexedDB = {
  open: () => later({}, {
    close() {}, createObjectStore() {},
    transaction() {
      const t = {}, objects = {
        getAll: () => later({}, [ ...savedDb.values() ]),
        put: pkg => { savedDb.set(pkg.name, pkg); return later({}, pkg.name); },
        ['del' + 'ete']: name => { savedDb['del' + 'ete'](name); return later({}); },
      };
      t.objectStore = () => objects;
      setTimeout(() => setTimeout(() => t.oncomplete?.()));
      return t;
    },
  }),
};

const noopCtx = new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 10 }) : () => {}, set: () => true });
w.HTMLCanvasElement.prototype.getContext = () => noopCtx;
w.SVGElement.prototype.getBBox = () => ({ x: 2400, y: 2400, width: 50, height: 50 });
w.Element.prototype.setPointerCapture = () => {};
Object.assign(globalThis, {
  window: w, document: w.document, DOMParser: w.DOMParser, XMLSerializer: w.XMLSerializer, Node: w.Node,
  localStorage: w.localStorage, innerWidth: w.innerWidth, Worker: FakeWorker, requestAnimationFrame: f => setTimeout(f, 0),
  ResizeObserver: class { observe() {} }, indexedDB, confirm: () => true, prompt: () => null,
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

// ---- user libraries of subsystems (HopsanGUI "Load Library"), linked as HopsanGUI links them ----
const { deflateRawSync, crc32 } = await import('node:zlib');
const { store } = await import('../web/js/store.js');

/** A .zip of {path: text}; entries alternate between deflated and stored */
function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  Object.entries(entries).forEach(([ name, text ], i) => {
    const data = Buffer.from(text), packed = i % 2 ? data : deflateRawSync(data), nameBuf = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(i % 2 ? 0 : 8, 8);
    head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(i % 2 ? 0 : 8, 10);
    dir.writeUInt32LE(crc32(data), 16); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42);
    local.push(head, nameBuf, packed);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  });
  const size = central.reduce((s, b) => s + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([ ...local, ...central, end ]);
}
test('libraries saved in an earlier visit load at boot', () => {
  const item = $$('.lib-item').find(i => i.textContent === 'Saved restrictor');
  assert.ok(item, 'saved library listed');
  assert.equal(item.closest('details').querySelector('summary').textContent, 'Test Library');
});

test('a library of subsystems loads from a .zip, links into models and simulates', async () => {
  click($('btn-new'));
  const libFile = new File([ zip(LIBRARY) ], 'TestLib.zip');
  Object.defineProperty($('file-open'), 'files', { value: [ libFile ], configurable: true });
  $('file-open').dispatchEvent(new w.Event('change'));
  await until(() => $$('.lib-item').some(i => i.textContent === 'Restrictor'));
  assert.ok(savedDb.has('TestLib.zip'), 'saved for the next visit');
  const item = $$('.lib-item').find(i => i.textContent === 'Restrictor');
  assert.match(item.querySelector('img').src, /^data:image\/svg\+xml;base64,/);
  assert.equal(item.closest('details').querySelector('summary').textContent, 'Test Library');

  item.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  const el = comp('Restrictor').__comp;
  assert.equal(el.tagName, 'system');
  assert.equal(el.getAttribute('subtypename'), 'TestRestrictor');
  assert.equal(el.getAttribute('external_path'), 'TestLib/parts/Restrictor.hmf');
  assert.equal(el.querySelector('objects'), null, 'contents stay in the library');
  assert.deepEqual($$('.port').filter(p => p.closest('.comp') === comp('Restrictor')).map(p => p.__port.name), [ 'In', 'Out' ]);

  // The library's parameter, overridden in the model through the properties panel
  select(comp('Restrictor'));
  assert.ok($('props').textContent.includes('From the library "Test Library"'));
  assert.ok(!$$('#props button').some(b => b.textContent === 'Open subsystem'));
  const kc = $$('.prow').find(r => r.querySelector('label')?.textContent === 'Kc').querySelector('input');
  assert.equal(kc.value, '1e-11');
  kc.value = '2e-11';
  kc.dispatchEvent(new w.Event('change'));

  store.edit(m => {
    const { ifaces } = store;
    m.setParam(m.addComponent(ifaces.HydraulicPressureSourceC, 'Source', 2400, 2500), 'p#Value', '1e7');
    m.addComponent(ifaces.HydraulicTankC, 'Tank', 2600, 2500);
    m.addConnection({ comp: 'Source', port: 'P1' }, { comp: 'Restrictor', port: 'In' });
    m.addConnection({ comp: 'Restrictor', port: 'Out' }, { comp: 'Tank', port: 'P1' });
    m.setSimTime({ stop: '0.1', timestep: '1e-4' });
  });
  comp('Restrictor').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  assert.equal($('breadcrumb').textContent, 'Untitled › Restrictor', 'opened read-only, from the library');
  click($$('#breadcrumb a').find(a => a.textContent === 'Untitled'));

  await simulate();
  assert.match($('status').textContent, /^Simulated/, $$('.msg.error').map(m => m.textContent).join('\n'));
  const q = store.results.byPath.get('Tank#P1#Flow').data.at(-1);
  const expected = 2e-11 * (1e7 - 1e5);   // into the tank, with the model's Kc (not the library default)
  assert.ok(Math.abs(q - expected) / Math.abs(expected) < 1e-6, `q=${q}, expected ${expected}`);
  assert.ok(store.results.vars.some(v => v.path === 'Restrictor|Orifice#P1#Flow'), 'library contents are simulated');
});

test('a model whose library is unloaded warns, and simulates again once it is reloaded', async () => {
  const xml = store.model.serialize();
  click($('btn-libraries'));
  click($$('.popup.menu .item').find(i => i.textContent.includes('Unload TestLib.zip')));
  assert.ok(!$$('.lib-item').some(i => i.textContent === 'Restrictor'));
  await until(() => !savedDb.has('TestLib.zip'));   // forgotten for the next visit
  assert.ok(comp('Restrictor').querySelectorAll('.port').length >= 2, 'ports of connections still drawn');

  store.open(new (await import('../web/js/model.js')).HopsanModel(xml));
  assert.ok($$('.msg.warning').some(m => m.textContent.includes("library subsystems that aren't loaded: Restrictor (TestRestrictor)")));

  const libFile = new File([ zip(LIBRARY) ], 'TestLib.zip');
  Object.defineProperty($('lib-open'), 'files', { value: [ libFile ], configurable: true });
  $('lib-open').dispatchEvent(new w.Event('change'));
  await until(() => $$('.lib-item').some(i => i.textContent === 'Restrictor'));
  await simulate();
  assert.match($('status').textContent, /^Simulated/);
});

test('a library subsystem opens read-only, and an editable copy can be changed, saved and undone', async () => {
  const kcInside = () => comp('Orifice').__comp.querySelector('parameter[name="Kc#Value"]').getAttribute('value');
  comp('Restrictor').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  assert.equal($('breadcrumb').textContent, 'Untitled › Restrictor');
  assert.ok(!$('library-banner').hidden);
  assert.match($('library-banner').textContent, /Library subsystem "Restrictor" from "Test Library" \(read-only\)/);
  assert.ok(comp('Orifice'), 'the library\'s contents are shown');
  assert.equal(store.model.serialize().includes('HydraulicLaminarOrifice'), false, 'and are not copied into the model');

  // Read-only: no deleting, and the panel's fields are disabled
  const before = store.history().length;
  select(comp('Orifice'));
  $('diagram').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  assert.ok(comp('Orifice'), 'not deleted');
  assert.equal(store.history().length, before, 'no edit recorded');
  assert.ok($$('#props input').length && $$('#props input').every(i => i.disabled));
  assert.ok($('props').textContent.includes('Read-only: part of the library subsystem "Restrictor"'));

  // Make an editable copy from the banner: still looking at it, now editable
  click($$('#library-banner button').find(b => b.textContent === 'Make editable copy'));
  assert.ok($('library-banner').hidden);
  assert.equal($('breadcrumb').textContent, 'Untitled › Restrictor');
  const sys = store.model.root.querySelector('system[name="Restrictor"]');
  assert.equal(sys.hasAttribute('external_path'), false);
  assert.equal(sys.getAttribute('subtypename'), '');
  assert.ok(sys.querySelector('objects > component[name="Orifice"]'), 'contents copied into the model');
  assert.equal(sys.querySelector(':scope > parameters > parameter[name="Kc"]').getAttribute('value'), '2e-11', 'the model\'s parameter value kept');
  assert.equal(kcInside(), 'Kc');

  select(comp('Orifice'));
  const input = $$('.prow').find(r => r.querySelector('label')?.textContent === 'Kc').querySelector('input');
  assert.equal(input.disabled, false);
  input.value = '4e-11';
  input.dispatchEvent(new w.Event('change'));
  click($$('#breadcrumb a').find(a => a.textContent === 'Untitled'));
  assert.match(comp('Restrictor').querySelector('image').getAttribute('href'), /^data:image\/svg\+xml;base64,/, 'library icon kept');
  assert.deepEqual($$('.port').filter(p => p.closest('.comp') === comp('Restrictor')).map(p => p.__port.name), [ 'In', 'Out' ]);
  await simulate();
  const flow = () => store.results.byPath.get('Tank#P1#Flow').data.at(-1);
  assert.ok(Math.abs(flow() - 4e-11 * (1e7 - 1e5)) < 1e-12, `q=${flow()}`);

  // Saved and opened again: still the edited copy, and it needs no library
  const xml = store.model.serialize();
  click($('btn-libraries'));
  click($$('.popup.menu .item').find(i => i.textContent.includes('Unload TestLib.zip')));
  const warnings = $$('.msg.warning').length;
  store.open(new (await import('../web/js/model.js')).HopsanModel(xml));
  assert.equal($$('.msg.warning').length, warnings, 'no missing-library warning');
  await simulate();
  assert.ok(Math.abs(flow() - 4e-11 * (1e7 - 1e5)) < 1e-12, `q=${flow()}`);

  // From the properties panel, on a newly added library subsystem; undo links it again
  const libFile = new File([ zip(LIBRARY) ], 'TestLib.zip');
  Object.defineProperty($('lib-open'), 'files', { value: [ libFile ], configurable: true });
  $('lib-open').dispatchEvent(new w.Event('change'));
  await until(() => $$('.lib-item').some(i => i.textContent === 'Restrictor'));
  $$('.lib-item').find(i => i.textContent === 'Restrictor').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  const added = () => store.model.root.querySelector('system[name="Restrictor_1"]');
  assert.equal(added().getAttribute('subtypename'), 'TestRestrictor');
  select(comp('Restrictor_1'));
  click($$('#props button').find(b => b.textContent === 'Make editable copy'));
  assert.equal($('breadcrumb').textContent, '');
  assert.equal(added().getAttribute('subtypename'), '');
  select(comp('Restrictor_1'));
  click($$('#props button').find(b => b.textContent === 'Open subsystem'));
  assert.equal($('breadcrumb').textContent, 'Untitled › Restrictor_1');
  store.undo();
  assert.equal($('breadcrumb').textContent, '', 'undo does not open the linked subsystem in the model');
  assert.equal(added().getAttribute('subtypename'), 'TestRestrictor');
  assert.ok(added().hasAttribute('external_path'));
});

test('no uncaught errors', () => {
  assert.deepEqual(errors, []);
});
