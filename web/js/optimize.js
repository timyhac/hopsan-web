// Optimization (HopsanGUI's optimization dialog): Hopsan's Ops library (in the wasm module) runs the
// algorithm; each candidate is simulated with HopsanCore here and scored with HopsanGUI's objective
// function templates (Scripts/HCOM/objFuncTemplates), combined as HopsanGUI's script wizard does:
//   total = Σ ± weight·norm·exp(exponent)·obj_i   (+ to minimise, − to maximise)
// Runs inside the simulation Web Worker.

/**
 * Algorithms (HCOM names) with HopsanGUI's script wizard defaults. Ops leaves these factors
 * uninitialised, so they must always be set (as HopsanGUI's generated scripts do).
 */
export const ALGORITHMS = {
  neldermead: { label: 'Simplex (Nelder-Mead)', settings: { alpha: 1.0, gamma: 2.0, rho: -0.5, sigma: 0.5 } },
  complexrf: { label: 'Complex-RF', settings: { alpha: 1.3, beta: 0.3, gamma: 0.3 } },
  particleswarm: { label: 'Particle Swarm', settings: { omega1: 1, omega2: 0.5, c1: 2, c2: 2, vmax: 2 } },
  differentialevolution: { label: 'Differential Evolution', settings: { F: 1.0, CR: 0.5 } },
  genetic: { label: 'Genetic Algorithm', settings: { CP: 0.2, MP: 0.1, elites: 4 } },
  parametersweep: { label: 'Parameter Sweep', settings: {} },
};
export const GENERAL_DEFAULTS = { maxevals: 100, npoints: 20, partol: 0.0001, sampling: 'latinhypercube' };

const aver = v => v.reduce((s, x) => s + x, 0) / v.length;

/** HopsanGUI objective function templates. vars: data arrays; arg: the template argument */
export const OBJECTIVES = {
  absAverDiff: { label: 'Absolute Average Difference', vars: 2, fn: ([ a, b ]) => aver(a.map((x, i) => Math.abs(x - b[i]))) },
  averValue: { label: 'Absolute Average Value', vars: 1, fn: ([ a ]) => aver(a) },
  maxValue: { label: 'Highest Value', vars: 1, fn: ([ a ]) => Math.max(...a) },
  minValue: { label: 'Lowest Value', vars: 1, fn: ([ a ]) => Math.min(...a) },
  overshoot: { label: 'Overshoot', vars: 1, arg: 'Limit', fn: ([ a ], arg) => { const m = Math.max(...a); return m > arg ? m - arg : 0; } },
};

export function totalObjective(objectives, data) {
  let total = 0;
  for (const o of objectives) {
    const def = OBJECTIVES[o.fn];
    const value = def.fn(o.vars.map(p => data.get(p)), Number(o.arg) || 0);
    total += (o.goal === 'max' ? -1 : 1) * (Number(o.weight ?? 1) * Number(o.norm ?? 1) * Math.exp(Number(o.exp ?? 1))) * value;
  }
  return total;
}

/**
 * spec: {algorithm, settings: {npoints, maxevals, partol, ...HCOM names}, parameters: [{comp, name, min, max}],
 *        objectives: [{fn, vars: [path...], arg, weight, norm, exp, goal}], sim: {startTime, stopTime, timestep, logSamples}}
 * onStep(step, best) -> false to abort. Returns {ok, best: [values], bestObjective, evaluations: [{params, objective}], log}
 */
export function runOptimization(engine, xml, spec, onStep = () => true) {
  const m = engine.m;
  const loaded = engine.load(xml);
  if (!loaded.ok) return { ok: false, error: 'The model could not be loaded', messages: loaded.messages };
  const needed = [ ...new Set(spec.objectives.flatMap(o => o.vars)) ];
  const evaluations = [];
  let failure = null;

  m.onOptEvaluate = idx => {
    const params = spec.parameters.map((p, k) => m.ccall('hw_opt_candidate', 'number', [ 'number', 'number' ], [ idx, k ]));
    spec.parameters.forEach((p, k) => engine.setParameter(p.comp, p.name, String(params[k])));
    const init = engine.initialize(spec.sim);
    if (!init.ok) { failure ||= init.messages; evaluations.push({ params, objective: Infinity }); return 1e300; }
    engine.simulateTo(spec.sim.stopTime);
    const res = engine.finalize();
    const data = new Map(res.vars.filter(v => needed.includes(v.path)).map(v => [ v.path, Array.from(v.data) ]));
    const missing = needed.find(p => !data.has(p));
    if (missing) { failure ||= [ { type: 'error', text: `Objective variable ${missing} is not logged` } ]; return 1e300; }
    const objective = totalObjective(spec.objectives, data);
    evaluations.push({ params, objective });
    return Number.isFinite(objective) ? objective : 1e300;
  };
  let best = Infinity;
  m.onOptStep = step => {
    for (const e of evaluations) best = Math.min(best, e.objective);
    return onStep(step, best, evaluations.length) !== false;
  };

  if (!m.ccall('hw_opt_create', 'number', [ 'string' ], [ spec.algorithm ])) return { ok: false, error: `Unknown algorithm ${spec.algorithm}` };
  // Population-based algorithms evaluate all points each iteration (HopsanGUI's templates: nmodels = npoints)
  const population = [ 'particleswarm', 'differentialevolution', 'genetic', 'parametersweep' ].includes(spec.algorithm);
  const given = { ...GENERAL_DEFAULTS, ...ALGORITHMS[spec.algorithm]?.settings, ...spec.settings };
  const settings = { ...(population ? { nmodels: given.npoints } : {}), ...given, nparams: spec.parameters.length };
  for (const [ k, v ] of Object.entries(settings)) m.ccall('hw_opt_set', 'number', [ 'string', 'string' ], [ k, String(v) ]);
  spec.parameters.forEach((p, k) => m.ccall('hw_opt_limits', null, [ 'number', 'number', 'number' ], [ k, +p.min, +p.max ]));
  const result = JSON.parse(m.ccall('hw_opt_run', 'string', [], []));
  delete m.onOptEvaluate;
  delete m.onOptStep;
  if (failure && !evaluations.some(e => Number.isFinite(e.objective))) return { ok: false, error: 'Simulations failed', messages: failure, evaluations };
  return { ...result, evaluations };
}
