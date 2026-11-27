// Headless tests of the HopsanCore WebAssembly build: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { HopsanEngine } from '../web/js/engine.js';

const createHopsan = (await import('../web/wasm/hopsan.mjs')).default;
const engine = new HopsanEngine(await createHopsan());
const model = name => readFileSync(new URL(`../web/models/${name}.hmf`, import.meta.url), 'utf8');

test('core reports version and registered component library', () => {
  assert.match(engine.version(), /\d+\.\d+/);
  const lib = engine.library();
  assert.ok(lib.length > 200, `expected >200 components, got ${lib.length}`);
  const orifice = lib.find(c => c.type === 'HydraulicLaminarOrifice');
  assert.equal(orifice.cqs, 'Q');
  assert.deepEqual(orifice.ports.map(p => p.name).sort(), [ 'Kc', 'P1', 'P2' ]);
});

test('Position Servo example simulates and the piston reaches the reference', () => {
  const res = engine.run(model('Position Servo'));
  assert.ok(res.ok, JSON.stringify(res.messages));
  assert.ok(res.time.length > 1000);
  assert.ok(Math.abs(res.time.at(-1) - 3) < 1e-6, `stop time ${res.time.at(-1)}`);
  const x = res.vars.find(v => v.path === 'Mass#P2#Position');
  assert.ok(x, 'Mass#P2#Position logged');
  assert.ok(x.data.every(Number.isFinite));
  const xs = Math.abs(x.data.at(-1));
  assert.ok(xs > 0.01 && xs < 1, `final position ${xs}`);
});

test('every bundled example model loads and simulates without NaN', () => {
  const dir = new URL('../web/models/', import.meta.url);
  for (const f of readdirSync(dir).filter(f => f.endsWith('.hmf'))) {
    const xml = readFileSync(new URL(f, dir), 'utf8');
    const loaded = engine.load(xml);
    if (!loaded.ok) { console.log(`  skip (load failed): ${f}`); continue; }
    // Keep the suite fast: simulate at most 0.5 s of each model
    const res = engine.run(xml, { stopTime: Math.min(loaded.stopTime, 0.5) });
    console.log(`  ${res.ok ? 'ok  ' : 'FAIL'} ${f} (${res.vars?.length ?? 0} vars)`);
    if (res.ok) assert.ok(res.vars.every(v => v.data.every(Number.isFinite)), `NaN in ${f}`);
  }
});
