// Analysis tools against the wasm core: optimization (Ops), energy losses, sensitivity sampling, timing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('');
Object.assign(globalThis, { DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer, document: dom.window.document });
const { HopsanModel } = await import('../web/js/model.js');
const { HopsanEngine } = await import('../web/js/engine.js');
const { runOptimization, totalObjective } = await import('../web/js/optimize.js');
const { calculateLosses } = await import('../web/js/losses.js');
const { sampleParameters, Envelope } = await import('../web/js/sensitivity.js');
const engine = new HopsanEngine(await (await import('../web/wasm/hopsan.mjs')).default());
const ifaces = Object.fromEntries(engine.library().map(i => [ i.type, i ]));
const example = name => readFileSync(new URL(`../web/models/${name}.hmf`, import.meta.url), 'utf8');

/** Constants A, B (to optimize) and targets TA = 3, TB = -2: |A - TA| + |B - TB| is smallest at (3, -2) */
function constantsModel() {
  const m = HopsanModel.empty();
  for (const [ name, y ] of [ [ 'A' ], [ 'B' ], [ 'TA', 3 ], [ 'TB', -2 ] ]) {
    const c = m.addComponent(ifaces.SignalConstant, name, 2400, 2500 + 100 * m.components().length);
    if (y != null) m.setParam(c, 'y#Value', String(y));
  }
  m.setSimTime({ start: 0, stop: 0.1, timestep: 0.001, samples: 10 });
  return m.serialize();
}
const sim = { startTime: 0, stopTime: 0.1, timestep: 0.001, logSamples: 10 };
const distance = [ { fn: 'absAverDiff', vars: [ 'A#y#Value', 'TA#y#Value' ], weight: 1, norm: 1, exp: 0, goal: 'min' },
  { fn: 'absAverDiff', vars: [ 'B#y#Value', 'TB#y#Value' ], weight: 1, norm: 1, exp: 0, goal: 'min' } ];
const twoParams = [ { comp: 'A', name: 'y#Value', min: 0, max: 10 }, { comp: 'B', name: 'y#Value', min: -10, max: 10 } ];

// The algorithms are stochastic (random start points): check they approach the optimum, not exact convergence
for (const algorithm of [ 'complexrf', 'neldermead', 'parametersweep' ]) {
  test(`optimization (${algorithm}) approaches the known optimum`, () => {
    const r = runOptimization(engine, constantsModel(), {
      algorithm, sim, objectives: distance,
      settings: { maxevals: algorithm === 'parametersweep' ? 2000 : 400, npoints: 20, partol: 1e-4, sampling: 'latinhypercube' },
      parameters: twoParams,
    });
    assert.ok(r.ok, r.error);
    assert.ok(Math.abs(r.best[0] - 3) < 0.5 && Math.abs(r.best[1] + 2) < 0.5, `best (A, B) = ${r.best}`);
    assert.ok(r.evaluations.length > 4);
  });
}

test('population algorithms (particle swarm, differential evolution, genetic) run and stay within the limits', () => {
  for (const algorithm of [ 'particleswarm', 'differentialevolution', 'genetic' ]) {
    const r = runOptimization(engine, constantsModel(), { algorithm, sim, objectives: distance, settings: { maxevals: 30 }, parameters: twoParams });
    assert.ok(r.ok, `${algorithm}: ${r.error}`);
    assert.ok(r.best[0] >= 0 && r.best[0] <= 10 && r.best[1] >= -10 && r.best[1] <= 10, `${algorithm}: ${r.best}`);
    assert.ok(r.evaluations.length >= 20, `${algorithm}: ${r.evaluations.length} evaluations`);
    assert.ok(r.bestObjective < Math.max(...r.evaluations.map(e => e.objective)), `${algorithm} improves on the worst point`);
  }
});

test('objective weighting follows HopsanGUI: ±weight·norm·exp(exponent)·value', () => {
  const data = new Map([ [ 'a', [ 1, 3 ] ] ]);
  assert.equal(totalObjective([ { fn: 'averValue', vars: [ 'a' ], weight: 2, norm: 1, exp: 0, goal: 'min' } ], data), 4);
  assert.equal(totalObjective([ { fn: 'maxValue', vars: [ 'a' ], weight: 1, norm: 1, exp: 0, goal: 'max' } ], data), -3);
  assert.equal(totalObjective([ { fn: 'overshoot', vars: [ 'a' ], arg: 2.5, weight: 1, norm: 1, exp: 0 } ], data), 0.5);
});

test('optimization with an unknown objective variable fails cleanly', () => {
  const r = runOptimization(engine, constantsModel(), {
    algorithm: 'complexrf', sim, settings: { maxevals: 10, npoints: 4 },
    objectives: [ { ...distance[0], vars: [ 'Nope#y#Value', 'TA#y#Value' ] } ],
    parameters: twoParams,
  });
  assert.equal(r.ok, false);
});

test('energy losses (Position Servo): relief valve dissipates, pump adds, the balance closes', () => {
  const xml = example('Position Servo');
  const r = engine.run(xml);
  r.byPath = new Map(r.vars.map(v => [ v.path, v ]));
  const { components, timeSpan } = calculateLosses(new HopsanModel(xml), r, ifaces);
  const by = Object.fromEntries(components.map(c => [ c.name, c ]));
  assert.ok(timeSpan > 2.9);
  assert.ok(by.Pressure_Relief_Valve.total > 1e5, 'relief valve losses');
  assert.ok(by.Q_type_Fixed_Displacement_Pump_1.total < -1e5, 'pump adds energy');
  assert.ok(by['4_3_Servo_Valve'].total > 0, 'throttling losses in the servo valve');
  assert.deepEqual(Object.keys(by.Mass.domains), [ 'Mechanic' ]);
  // Added energy ends up as losses (apart from energy stored in volumes, springs and masses)
  const sum = components.reduce((s, c) => s + c.total, 0);
  const pump = -by.Q_type_Fixed_Displacement_Pump_1.total;
  assert.ok(Math.abs(sum) < 0.005 * pump, `imbalance ${sum} J of ${pump} J`);
});

test('sensitivity: samples stay in range, the envelope bounds every run', () => {
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const samples = sampleParameters([ { comp: 'GainP', name: 'k#Value', min: 0.002, max: 0.02 } ], 8, 'uniform', rand);
  assert.equal(samples.length, 8);
  for (const [ [ comp, name, v ] ] of samples) assert.ok(comp === 'GainP' && name === 'k#Value' && v >= 0.002 && v <= 0.02);
  const normal = sampleParameters([ { comp: '', name: 'x', mean: 5, sigma: 1 } ], 2000, 'normal', rand).map(s => s[0][2]);
  const mean = normal.reduce((a, b) => a + b) / normal.length;
  const sd = Math.sqrt(normal.reduce((a, b) => a + (b - mean) ** 2, 0) / normal.length);
  assert.ok(Math.abs(mean - 5) < 0.1 && Math.abs(sd - 1) < 0.1, `mean ${mean} sd ${sd}`);

  const out = 'Position_Sensor#out#Value';
  const env = new Envelope([ out ]);
  const runs = samples.slice(0, 4).map(params => engine.run(example('Position Servo'), { params }));
  for (const r of runs) assert.ok(env.add(r));
  const set = env.dataSet('S');
  const min = set.byPath.get(`S: ${out} (min)`).data, max = set.byPath.get(`S: ${out} (max)`).data;
  for (const r of runs) {
    const d = r.vars.find(v => v.path === out).data;
    for (let i = 0; i < d.length; i++) assert.ok(d[i] >= min[i] && d[i] <= max[i]);
  }
  assert.ok(max.some((x, i) => x - min[i] > 1e-4), 'different gains give different responses');
});

test('measure simulation times reports every component', () => {
  engine.load(example('Position Servo'));
  const r = engine.measureTimes(200);
  assert.ok(r.ok);
  assert.ok(r.components.length > 5);
  assert.ok(r.components.some(c => c.ms > 0));
  assert.ok(r.components.every(c => /^[CQS]$/.test(c.cqs) && c.type));
});
