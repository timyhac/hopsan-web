// Sensitivity analysis (HopsanGUI SensitivityAnalysisDialog): simulate the model many times with
// parameters drawn from a uniform or normal distribution and collect, per output variable, the
// min / max envelope (and mean) over all runs.

/** Normal distribution sample (Box-Muller) */
function gauss(mean, sigma, rand) {
  const u = 1 - rand(), v = rand();
  return mean + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * Parameter sets for the runs. params: [{comp, name, min, max} | {comp, name, mean, sigma}]
 * Returns [[[comp, name, value], ...], ...] (one entry per run)
 */
export function sampleParameters(params, runs, distribution = 'uniform', rand = Math.random) {
  return Array.from({ length: runs }, () => params.map(p => [ p.comp, p.name,
    distribution === 'normal' ? gauss(+p.mean, +p.sigma, rand) : +p.min + (+p.max - +p.min) * rand() ]));
}

/** Accumulates min/max/mean envelopes of output variables over runs (all runs share the time grid) */
export class Envelope {
  constructor(outputs) { this.outputs = outputs; this.stats = new Map(); this.count = 0; this.time = null; }
  add(result) {
    if (!result?.ok || !result.time?.length) return false;
    this.time ||= result.time;
    for (const path of this.outputs) {
      const v = result.vars.find(x => x.path === path);
      if (!v || v.data.length !== this.time.length) continue;
      let s = this.stats.get(path);
      if (!s) {
        s = { v, min: Float64Array.from(v.data), max: Float64Array.from(v.data), sum: new Float64Array(v.data.length) };
        this.stats.set(path, s);
      }
      for (let i = 0; i < v.data.length; i++) {
        const x = v.data[i];
        if (x < s.min[i]) s.min[i] = x;
        if (x > s.max[i]) s.max[i] = x;
        s.sum[i] += x;
      }
    }
    this.count++;
    return true;
  }
  /** As an imported data set to plot: variables "<label>: <path> (min|max|mean)" */
  dataSet(label) {
    const vars = [];
    for (const [ path, s ] of this.stats) {
      const mk = (what, data) => ({ path: `${label}: ${path} (${what})`, quantity: s.v.quantity, unit: s.v.unit, alias: '', data });
      vars.push(mk('min', s.min), mk('max', s.max), mk('mean', s.sum.map(x => x / this.count)));
    }
    return { label, time: this.time, vars, byPath: new Map(vars.map(v => [ v.path, v ])) };
  }
}
