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
const appearance = Object.fromEntries(JSON.parse(readFileSync(new URL('library/appearance.json', web))).map(a => [ a.type, a ]));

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
