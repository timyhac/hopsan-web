// Editor model layer (hmf DOM) + diagram geometry, verified against the wasm HopsanCore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<svg id="d"></svg>');
Object.assign(globalThis, { window: dom.window, document: dom.window.document,
  DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer });

const { HopsanModel } = await import('../web/js/model.js');
const { Diagram } = await import('../web/js/diagram.js');
const { HopsanEngine } = await import('../web/js/engine.js');
const engine = new HopsanEngine(await (await import('../web/wasm/hopsan.mjs')).default());
const ifaces = Object.fromEntries(engine.library().map(i => [ i.type, i ]));
const web = new URL('../web/', import.meta.url);
const appearanceList = JSON.parse(readFileSync(new URL('library/appearance.json', web)));
const appearance = Object.fromEntries(appearanceList.map(a => [ a.type, a ]));

test('model built through the editor API simulates with the analytic laminar-orifice flow', () => {
  const m = HopsanModel.empty();
  const src = m.addComponent(ifaces.HydraulicPressureSourceC, 'Source', 2400, 2500);
  const orifice = m.addComponent(ifaces.HydraulicLaminarOrifice, 'Orifice', 2480, 2500);
  const tank = m.addComponent(ifaces.HydraulicTankC, 'Tank', 2560, 2500);
  m.setParam(src, 'p#Value', '1e7');
  m.setParam(orifice, 'Kc#Value', '1e-11');
  m.addConnection({ comp: 'Source', port: 'P1' }, { comp: 'Orifice', port: 'P1' });
  m.addConnection({ comp: 'Orifice', port: 'P2' }, { comp: 'Tank', port: 'P1' });
  m.setSimTime({ stop: '0.1', timestep: '1e-4' });
  assert.equal(tank.getAttribute('name'), 'Tank');

  const res = engine.run(m.serialize());
  assert.ok(res.ok, JSON.stringify(res.messages.filter(x => x.type !== 'info')));
  const q = res.vars.find(v => v.path === 'Orifice#P2#Flow').data.at(-1);
  const expected = 1e-11 * (1e7 - 1e5);   // Kc * (p_source - p_tank)
  assert.ok(Math.abs(q - expected) / expected < 1e-6, `q=${q}, expected ${expected}`);
});

test('extension and example component libraries are compiled in, with appearance data', () => {
  const extra = appearanceList.filter(a => /^(Extension|Example) Library\//.test(a.category));
  assert.equal(extra.length, 17);
  for (const a of extra) assert.ok(ifaces[a.type], `${a.type} is registered in the core`);
  // The example library's orifice is laminar, like the default one: q = Kc * (p1 - p2)
  const m = HopsanModel.empty();
  m.addComponent(ifaces.HydraulicPressureSourceC, 'Source', 2400, 2500);
  m.addComponent(ifaces.MyExampleOrifice, 'Orifice', 2480, 2500);
  m.addComponent(ifaces.HydraulicTankC, 'Tank', 2560, 2500);
  m.setParam(m.find('Source'), 'p#Value', '1e7');
  m.addConnection({ comp: 'Source', port: 'P1' }, { comp: 'Orifice', port: 'P1' });
  m.addConnection({ comp: 'Orifice', port: 'P2' }, { comp: 'Tank', port: 'P1' });
  m.setSimTime({ stop: '0.1', timestep: '1e-4' });
  const res = engine.run(m.serialize());
  assert.ok(res.ok, JSON.stringify(res.messages.filter(x => x.type !== 'info')));
  const q = res.vars.find(v => v.path === 'Orifice#P2#Flow').data.at(-1);
  assert.ok(Math.abs(q - 1e-11 * (1e7 - 1e5)) / q < 1e-6, `q=${q}`);
});

test('rename keeps connections; remove deletes attached connections', () => {
  const m = HopsanModel.empty();
  const a = m.addComponent(ifaces.HydraulicTankC, 'Tank', 0, 0);
  m.addComponent(ifaces.HydraulicLaminarOrifice, 'Orifice', 50, 0);
  m.addConnection({ comp: 'Tank', port: 'P1' }, { comp: 'Orifice', port: 'P1' });
  assert.equal(m.rename(a, 'Reservoir'), 'Reservoir');
  assert.ok(m.isConnected('Reservoir', 'P1'));
  m.remove(m.find('Orifice'));
  assert.equal(m.connections().length, 0);
  assert.equal(m.uniqueName('Reservoir'), 'Reservoir_1');
});

test('examples round-trip through the editor model without changing simulation results', () => {
  const xml = readFileSync(new URL('models/Position Servo.hmf', web), 'utf8');
  const a = engine.run(xml);
  const b = engine.run(new HopsanModel(xml).serialize());
  assert.ok(a.ok && b.ok);
  const pa = a.vars.find(v => v.path === 'Mass#P2#Position').data, pb = b.vars.find(v => v.path === 'Mass#P2#Position').data;
  assert.deepEqual([ ...pb ], [ ...pa ]);
});

test('diagram port positions match the connector end points Hopsan saved in the example models', () => {
  const noop = () => {};
  const d = new Diagram(document.getElementById('d'), { appearance, ifaces, hooks: { before: noop, after: noop, select: noop, enter: noop, portClick: noop } });
  let total = 0, good = 0;
  for (const f of readdirSync(new URL('models/', web)).filter(f => f.endsWith('.hmf'))) {
    const m = new HopsanModel(readFileSync(new URL('models/' + f, web), 'utf8'));
    for (const sys of [ m.root, ...m.root.querySelectorAll('system') ]) {
      m.path = [ sys ];
      d.setModel(m, { fit: false });
      for (const c of m.connections()) {
        const co = m.connCoords(c);
        if (co.length < 2) continue;
        const { a, b } = m.connEnds(c);
        for (const [ end, pt ] of [ [ a, co[0] ], [ b, co.at(-1) ] ]) {
          const p = d.findPort(end.comp, end.port);
          if (!p) continue;
          total++;
          if (Math.hypot(p.pos.x - pt.x, p.pos.y - pt.y) < 3) good++;
        }
      }
    }
  }
  // Remaining misses are ports Hopsan auto-places (not listed in the appearance files)
  assert.ok(good / total > 0.98, `${good}/${total} port positions match`);
});

// ---------------- editing operations (web/js/editing.js) ----------------
const editing = await import('../web/js/editing.js');
const servo = () => new HopsanModel(readFileSync(new URL('models/Position Servo.hmf', web), 'utf8'));
const series = (res, path) => res.vars.find(v => v.path === path)?.data;

test('grouping components into a subsystem keeps the simulation the same', () => {
  const ref = engine.run(servo().serialize());
  const m = servo();
  // Mixing C-type (cylinder) and Q-type (mass) ports at the boundary is refused, as HopsanCore would
  assert.match(editing.groupingProblem(m, [ m.find('Cylinder_C'), m.find('Mass') ], ifaces), /C-type and Q-type/);
  assert.equal(editing.groupingProblem(m, [ m.find('Mass') ], ifaces), null);
  const sys = editing.groupIntoSubsystem(m, [ m.find('Mass') ]);
  const name = sys.getAttribute('name');
  // Every connection that crossed the boundary now goes through a system port (one per inside port)
  const ports = m.components(sys).filter(e => e.tagName === 'systemport').map(e => e.getAttribute('name'));
  const crossing = m.connections().filter(c => { const { a, b } = m.connEnds(c); return a.comp === name || b.comp === name; });
  const used = new Set(crossing.map(c => { const { a, b } = m.connEnds(c); return a.comp === name ? a.port : b.port; }));
  assert.deepEqual([ ...used ].sort(), [ ...ports ].sort());
  assert.ok(crossing.length > ports.length, 'Mass P2 has two outside connections sharing one system port');
  assert.equal(engine.load(m.serialize()).ok, true);
  const res = engine.run(m.serialize());
  assert.ok(res.ok, JSON.stringify(res.messages.filter(x => x.type === 'error')));
  const a = series(ref, 'Position_Sensor#out#Value'), b = series(res, 'Position_Sensor#out#Value');
  assert.ok(a && b && a.length === b.length);
  const worst = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  assert.ok(worst < 1e-9, `position differs by ${worst}`);
  assert.ok(series(res, `${name}|Mass#P2#Position`), 'subsystem variables are logged under the subsystem');
});

test('copy and paste duplicates components with the connections between them', () => {
  const m = servo();
  const xml = editing.copy(m, [ m.find('Cylinder_C'), m.find('Mass') ]);
  const before = m.connections().length;
  const added = editing.paste(m, xml);
  assert.deepEqual(added.map(e => e.getAttribute('name')).sort(), [ 'Cylinder_C_1', 'Mass_1' ]);
  assert.equal(m.connections().length, before + 1);   // only the Cylinder_C-Mass connection is internal to the copy
  assert.ok(m.isConnected('Mass_1', 'P1') && m.isConnected('Cylinder_C_1', 'P3'));
});

test('system ports: add, rename and remove keep the subsystem icon and outside connections consistent', () => {
  const m = servo();
  const sys = editing.groupIntoSubsystem(m, [ m.find('Mass') ]);
  const sysName = sys.getAttribute('name');
  m.enter(sys);
  const iconPorts = () => [ ...sys.querySelectorAll(':scope > hopsangui > hopsanobjectappearance > modelobject > ports > port') ].map(p => p.getAttribute('name'));
  const added = editing.addSystemPort(m, 2500, 2500);
  assert.ok(iconPorts().includes(added.getAttribute('name')));
  const first = m.components().find(e => e.tagName === 'systemport' && m.isConnected(e.getAttribute('name'), e.getAttribute('name')));
  const old = first.getAttribute('name');
  editing.renameSystemPort(m, first, 'Load');
  assert.ok(iconPorts().includes('Load') && !iconPorts().includes(old));
  m.goUp(0);
  assert.ok(m.connections().some(c => { const { a, b } = m.connEnds(c); return [ a, b ].some(e => e.comp === sysName && e.port === 'Load'); }));
  m.enter(sys);
  editing.removeSystemPort(m, m.find('Load'));
  m.remove(m.find('Load'));
  m.goUp(0);
  assert.ok(!m.connections().some(c => { const { a, b } = m.connEnds(c); return [ a, b ].some(e => e.comp === sysName && e.port === 'Load'); }));
  assert.ok(engine.load(m.serialize()).ok, 'the edited model still loads in HopsanCore');
});

test('text boxes and moved ports are saved in the model file', () => {
  const m = HopsanModel.empty();
  const tb = editing.addTextBox(m, 100, 200, 'Hello\nHopsan');
  const orifice = m.addComponent(ifaces.HydraulicLaminarOrifice, 'Orifice', 0, 0);
  editing.setPortOverride(m, orifice, 'P1', { x: 0.5, y: 1, a: 90 });
  const back = new HopsanModel(m.serialize());
  const t = editing.textBox(back.objects().find(e => e.tagName === 'textboxwidget'));
  assert.equal(t.text, 'Hello\nHopsan');
  assert.deepEqual(editing.portOverrides(back.find('Orifice')).P1, { x: 0.5, y: 1, a: 90 });
  assert.ok(tb);
});

// ---------------- parameter sets (web/js/params.js) ----------------
const params = await import('../web/js/params.js');
const { setUnitTable } = await import('../web/js/units.js');
setUnitTable(JSON.parse(readFileSync(new URL('library/units.json', web), 'utf8')));
const paramOf = (m, comp, name) => m.params(m.find(comp)).find(p => p.name === name)?.value;

test('HPF: export, edit, import updates exactly the changed parameter; type mismatches are reported', () => {
  const m = servo();
  const hpf = params.exportHpf(m, ifaces);
  assert.match(hpf, /^<\?xml[\s\S]*<hopsanparameterfile[\s\S]*<component typename="MechanicTranslationalMass"[^>]*name="Mass"/);
  const edited = hpf.replace(/(<component [^>]*name="Mass">[\s\S]*?<parameter name="m" value=")[^"]*"/, '$1250"');
  const res = params.importHpf(m, edited, ifaces);
  assert.deepEqual(res, { updated: 1, warnings: [] });
  assert.equal(paramOf(m, 'Mass', 'm'), '250');
  const wrongType = edited.replace('typename="MechanicTranslationalMass"', 'typename="HydraulicTankC"');
  assert.match(params.importHpf(m, wrongType, ifaces).warnings.join(), /Mass: type mismatch/);
});

test('SSV: export lists every parameter with units; import converts units (bar -> Pa)', () => {
  const m = servo();
  const ssv = params.exportSsv(m, ifaces);
  assert.match(ssv, /<ssv:Parameter name="Mass\.m">\s*<ssv:Real value="100" unit="kg"\/>/);
  assert.match(ssv, /<ssv:Unit name="Pa">\s*<ssv:BaseUnit factor="1" offset="0" kg="1" m="-1" s="-2"/);
  // A pressure parameter given in bar is converted to the model's Pa
  const pParam = ifaces[m.find('Tank_C').getAttribute('typename')].params.find(p => p.unit === 'Pa');
  const doc = `<?xml version="1.0"?><ssv:ParameterSet version="1.0" name="x" xmlns:ssv="http://ssp-standard.org/SSP1/SystemStructureParameterValues">
    <ssv:Parameters><ssv:Parameter name="Tank_C.${pParam.name}"><ssv:Real value="3" unit="bar"/></ssv:Parameter>
    <ssv:Parameter name="Nope.x"><ssv:Real value="1"/></ssv:Parameter></ssv:Parameters></ssv:ParameterSet>`;
  const res = params.importSsv(m, doc, ifaces);
  assert.equal(res.updated, 1);
  assert.equal(Number(paramOf(m, 'Tank_C', pParam.name)), 3e5);
  assert.match(res.warnings.join(), /Nope not found/);
});

test('HPF files exported by the web app are read by HopsanCore\'s own parameter-file loader (as HopsanGUI)', () => {
  const edited = servo();
  edited.setParam(edited.find('Mass'), 'm', '250');
  const hpf = params.exportHpf(edited, ifaces);
  // The core's loader (hopsan::loadHopsanParameterFile) applied to the unmodified model
  engine.load(servo().serialize());
  assert.equal(engine.loadParameterFile(hpf), 1, 'exactly the changed parameter is updated');
  assert.ok(engine.initialize({ startTime: 0, stopTime: 3, timestep: 1e-4, logSamples: 2048 }).ok);
  engine.simulateTo(3);
  const viaCore = engine.finalize().vars.find(v => v.path === 'Position_Sensor#out#Value').data;
  // The web app applying the same file to its model
  const m = servo();
  params.importHpf(m, hpf, ifaces);
  const viaWeb = series(engine.run(m.serialize(), { logSamples: 2048 }), 'Position_Sensor#out#Value');
  assert.deepEqual([ ...viaWeb ], [ ...viaCore ]);
  const viaOriginal = series(engine.run(servo().serialize(), { logSamples: 2048 }), 'Position_Sensor#out#Value');
  assert.notDeepEqual([ ...viaCore ], [ ...viaOriginal ], 'the heavier mass changes the response');
});
