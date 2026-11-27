// Pure analysis logic: frequency response (HopsanGUI's Bode/Nyquist method), data import, units.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { setUnitTable, displayOf, siOf } = await import('../web/js/units.js');
setUnitTable(JSON.parse(readFileSync(new URL('../web/library/units.json', import.meta.url), 'utf8')));
const { frequencyResponse } = await import('../web/js/plot.js');
const { parseData } = await import('../web/js/importdata.js');

const N = 1000, time = Float64Array.from({ length: N }, (_, i) => i * 0.01);
// Broadband input (no zero bins) so the transfer function is defined everywhere
const noise = Float64Array.from({ length: N }, (_, i) => Math.sin(i * 1.7) + 0.5 * Math.sin(i * 0.37) + 0.3 * Math.cos(i * 2.9) + ((i * 7919) % 13) / 13);

test('frequency response: output = 2 x input gives +6.02 dB and 0 deg at every frequency', () => {
  const fr = frequencyResponse({ data: noise }, { data: noise.map(v => 2 * v) }, time);
  assert.equal(fr.freq.length, 255);                       // 1000 samples -> 512 (largest power of two) / 2, minus DC
  assert.ok(Math.abs(fr.freq[0] - 1 / time.at(-1)) < 1e-12);  // f_i = i / stop time, as HopsanGUI
  for (const g of fr.gain) assert.ok(Math.abs(20 * Math.log10(g) - 6.0206) < 1e-6);
  for (const p of fr.phase) assert.ok(Math.abs(p) < 1e-6);
});

test('frequency response: inverted output gives 0 dB and ±180 deg; fmax limits the range', () => {
  const fr = frequencyResponse({ data: noise }, { data: noise.map(v => -v) }, time, 20);
  assert.ok(fr.freq.at(-1) < 20);
  for (const g of fr.gain) assert.ok(Math.abs(g - 1) < 1e-9);
  for (const p of fr.phase) assert.ok(Math.abs(Math.abs(p) - 180) < 1e-6);
});

test('units: Hopsan unit table conversions (bar, l/min, degrees C)', () => {
  const p = displayOf({ quantity: 'Pressure', unit: 'Pa' });
  assert.equal(p.unit, 'bar');
  assert.equal(p.f(1e7), 100);
  assert.ok(Math.abs(displayOf({ quantity: 'Flow', unit: 'm^3/s' }).f(1e-3) - 60) < 1e-9);
  assert.ok(Math.abs(siOf('C').toSI(20) - 293.15) < 1e-9);
  assert.deepEqual([ siOf('mm').quantity, siOf('mm').unit ], [ 'Position', 'm' ]);
});

test('import: Hopsan row format (HopsanCLI / HopsanGUI export)', () => {
  const csv = 'Mass#P2#Position,x,m,0,0.1,0.2\nTime,,s,0,0.5,1\nTank#P1#Pressure,,Pa,1e5,1e5,2e5\n';
  const d = parseData(csv, 'meas');
  assert.deepEqual([ ...d.time ], [ 0, 0.5, 1 ]);
  const x = d.byPath.get('meas: Mass#P2#Position');
  assert.deepEqual([ ...x.data ], [ 0, 0.1, 0.2 ]);
  assert.equal(x.alias, 'x');
  assert.equal(d.byPath.get('meas: Tank#P1#Pressure').quantity, 'Pressure');
});

test('import: column format with units in brackets is converted to SI', () => {
  const csv = 'time [s],Pump#P2#Pressure [bar],Valve#PA#Flow [l/min],Raw\n0,1,60,5\n1,2,120,6\n';
  const d = parseData(csv, 'rig');
  assert.deepEqual([ ...d.byPath.get('rig: Pump#P2#Pressure').data ], [ 1e5, 2e5 ]);
  const q = d.byPath.get('rig: Valve#PA#Flow');
  assert.ok(Math.abs(q.data[0] - 1e-3) < 1e-12 && q.quantity === 'Flow');
  assert.deepEqual([ ...d.byPath.get('rig: Raw').data ], [ 5, 6 ]);
  assert.throws(() => parseData('a,b\nx,y\n', 'bad'), /numeric/);
});

test('import: the app\'s own CSV export round-trips to the same SI values', async () => {
  const { PlotArea } = await import('../web/js/plot.js');
  const run = { id: 1, time: Float64Array.from([ 0, 0.5, 1 ]), vars: [], byPath: new Map() };
  const v = { path: 'Tank#P1#Pressure', quantity: 'Pressure', unit: 'Pa', data: Float64Array.from([ 1e5, 1.5e5, 2e5 ]) };
  run.vars.push(v); run.byPath.set(v.path, v);
  // csv() only needs the data model, not the DOM
  const csv = PlotArea.prototype.csv.call({ current: run, subplots: [ { kind: 'time', curves: [ v.path ] } ] });
  const back = parseData(csv, 'export');
  assert.deepEqual([ ...back.byPath.get('export: Tank#P1#Pressure').data ], [ ...v.data ]);
});
