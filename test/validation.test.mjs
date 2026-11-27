// Hopsan's own validation suite (reference results recorded with desktop HopsanCLI, in
// hopsan-src/Models/*Validations) run through the WebAssembly build, using HopsanCLI's rule:
// a sample fails when |1 - sim/ref| > tolerance, ignoring samples where |ref| < 1e-10.
// Skipped when the hopsan-src submodule is not checked out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const models = join(root, 'hopsan-src', 'Models');
const suites = [ 'Example Models Validations', 'Component Test Validations' ].map(d => join(models, d));
const available = suites.every(existsSync);

const { HopsanEngine } = await import('../web/js/engine.js');
const engine = new HopsanEngine(await (await import('../web/wasm/hopsan.mjs')).default());

const tag = (xml, name) => xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.replaceAll('&amp;', '&');
const table = file => readFileSync(file, 'utf8').trim().split(/\r?\n/)
  .filter(l => /^\s*[-\d.]/.test(l)).map(l => l.split(/[,;\s]+/).filter(Boolean).map(Number));

/** Linear interpolation, clamped at the ends (as Hopsan's LookupTable1D). */
function interpolate(t, ts, ys) {
  if (t <= ts[0]) return ys[0];
  if (t >= ts.at(-1)) return ys.at(-1);
  let lo = 0, hi = ts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; ts[m] <= t ? lo = m : hi = m; }
  return ys[lo] + (ys[hi] - ys[lo]) * (t - ts[lo]) / (ts[hi] - ts[lo]);
}

/** Variables to check: {path, file, timeColumn, column, tolerance}. Handles hvc versions 0.1 and 0.2. */
function validationVariables(hvc, dir) {
  const vars = [];
  const hvd = tag(hvc, 'hvdfile');
  if (hvd) {
    for (const [ , name, body ] of hvc.matchAll(/<variable name="([^"]+)">([\s\S]*?)<\/variable>/g)) {
      // "Root$Sub$Comp#Port#Var" -> "Sub|Comp#Port#Var" (the core's naming)
      const path = name.includes('$') ? name.split('$').slice(1).join('|') : name;
      vars.push({ path, file: join(dir, hvd), timeColumn: +tag(body, 'timecolumn'), column: +tag(body, 'column'), tolerance: +(tag(body, 'tolerance') ?? 0.01) });
    }
  }
  for (const [ , comp, compBody ] of hvc.matchAll(/<component name="([^"]+)">([\s\S]*?)<\/component>/g)) {
    for (const [ , port, portBody ] of compBody.matchAll(/<port name="([^"]+)">([\s\S]*?)<\/port>/g)) {
      for (const [ , v, body ] of portBody.matchAll(/<variable name="([^"]+)">([\s\S]*?)<\/variable>/g)) {
        vars.push({ path: `${comp}#${port}#${v}`, file: join(dir, tag(body, 'csvfile')), timeColumn: 0, column: +tag(body, 'column'), tolerance: +(tag(body, 'tolerance') ?? 0.01) });
      }
    }
  }
  return vars;
}

for (const dir of suites) {
  const files = available ? readdirSync(dir).filter(f => f.endsWith('.hvc')).sort() : [];
  for (const file of files) {
    test(`matches desktop HopsanCLI reference: ${file.replace('.hvc', '')}`, { skip: !available && 'hopsan-src not checked out' }, () => {
      const hvc = readFileSync(join(dir, file), 'utf8');
      const modelPath = resolve(dir, tag(hvc, 'modelfile') || file.replace('.hvc', '.hmf'));
      const xml = readFileSync(modelPath, 'utf8');
      for (const f of readdirSync(dirname(modelPath)).filter(f => /\.(csv|txt)$/i.test(f))) engine.writeFile(f, readFileSync(join(dirname(modelPath), f)));
      const samples = +(xml.match(/<simulationlogsettings[^>]*numsamples="([0-9]+)"/)?.[1] ?? 2048);
      const res = engine.run(xml, { logSamples: samples });
      assert.ok(res.ok, `simulation failed: ${res.messages.filter(m => m.type === 'error').map(m => m.text).join('; ')}`);

      const report = [];
      for (const v of validationVariables(hvc, dir)) {
        const sim = res.vars.find(x => x.path === v.path);
        assert.ok(sim, `variable ${v.path} not logged`);
        const rows = table(v.file).sort((a, b) => a[v.timeColumn] - b[v.timeColumn]);
        const ts = rows.map(r => r[v.timeColumn]), ys = rows.map(r => r[v.column]);
        // Same time grid as the reference: compare sample by sample, else interpolate (as HopsanCLI does)
        const sameGrid = ts.length === res.time.length && ts.every((t, i) => Math.abs(t - res.time[i]) < 1e-6);
        let worst = 0, worstT = 0;
        for (let i = 0; i < res.time.length; i++) {
          const ref = sameGrid ? ys[i] : interpolate(res.time[i], ts, ys), s = sim.data[i];
          if (Math.abs(ref) < 1e-10 || Math.abs(s) < 1e-100) continue;
          const err = Math.abs(1 - s / ref);
          if (err > worst) { worst = err; worstT = res.time[i]; }
        }
        report.push(`${v.path}: ${(worst * 100).toFixed(3)}%`);
        assert.ok(worst <= v.tolerance, `${v.path} deviates ${(worst * 100).toFixed(3)}% at t=${worstT} (tolerance ${v.tolerance * 100}%)`);
      }
      return report;
    });
  }
}
