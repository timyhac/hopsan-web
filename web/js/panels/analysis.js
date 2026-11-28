// Analysis menu (HopsanGUI's Simulation/Tools menu): sensitivity analysis, optimization,
// energy losses and per-component simulation times.
import { h, $ } from '../dom.js';
import { SimClient, SimPool } from '../simclient.js';
import { sampleParameters, Envelope } from '../sensitivity.js';
import { OBJECTIVES, ALGORITHMS, GENERAL_DEFAULTS } from '../optimize.js';
import { calculateLosses } from '../losses.js';

const SETTING_LABELS = {
  alpha: 'Reflection factor', beta: 'Randomization factor', gamma: 'Forgetting / expansion factor', rho: 'Contraction factor',
  sigma: 'Reduction factor', omega1: 'Inertia weight (start)', omega2: 'Inertia weight (end)', c1: 'Learning factor 1',
  c2: 'Learning factor 2', vmax: 'Max velocity', F: 'Differential weight', CR: 'Crossover probability',
  CP: 'Crossover probability', MP: 'Mutation probability', elites: 'Elites',
};

const num = (value, title) => h('input', { class: 'num', value: String(value), title });
const fmt = (x, digits = 4) => (Math.abs(x) >= 1e5 || (x && Math.abs(x) < 1e-3) ? x.toExponential(digits - 1) : (+x.toPrecision(digits)).toString());
const label = p => (p.comp ? `${p.comp}.${p.name}` : `${p.name} (system)`);
const varLabel = (res, path) => (res.byPath.get(path)?.alias || path).replaceAll('#', '.');

export function createAnalysis({ el, store, sim, plots, messages, getDiagram, setStatus }) {
  let busy = null;   // running job: {stop()}
  const close = () => { busy?.stop(); busy = null; el.hidden = true; };

  function show(title, ...body) {
    el.replaceChildren(h('div', { class: 'title' }, title, h('button', { class: 'close', title: 'Close', onClick: close }, '✕')), ...body);
    el.hidden = false;
  }

  /** Numeric parameters of the top-level system and its components (HopsanCore sets only these by name) */
  function parameterChoices() {
    const m = store.model, out = [];
    for (const p of m.params(m.root)) if (Number.isFinite(+p.value)) out.push({ comp: '', name: p.name, value: +p.value, unit: p.unit });
    for (const el of m.components(m.root)) {
      const iface = store.ifaces[el.getAttribute('typename')];
      const stored = new Map(m.params(el).map(p => [ p.name, p.value ]));
      for (const d of iface?.params || []) {
        const v = +(stored.get(d.name) ?? d.value);
        if (d.type !== 'string' && d.type !== 'conditional' && Number.isFinite(v)) out.push({ comp: el.getAttribute('name'), name: d.name, value: v, unit: d.unit, type: d.type });
      }
    }
    return out;
  }
  const paramSelect = (choices, i = 0) => h('select', null, choices.map((p, k) => h('option', { value: k, selected: k === i }, label(p))));
  const varSelect = (res, def) => h('select', null, [ ...res.byPath.keys() ].sort().map(p => h('option', { value: p, selected: p === def }, varLabel(res, p))));
  /** Curves of the active time plot, the default outputs */
  const plotted = res => {
    const sp = plots.subplots[plots.active];
    const curves = sp?.kind === 'time' ? sp.curves.filter(p => res.byPath.has(p)) : [];
    return curves.length ? curves : [ res.vars[0].path ];
  };
  const needResults = what => {
    if (store.results?.vars?.length) return false;
    messages.error(`Simulate first: ${what} uses the variables of the last simulation.`);
    return true;
  };
  const simOpts = () => {
    const s = store.model.simTime;
    return { startTime: +s.start, stopTime: +s.stop, timestep: +s.timestep, logSamples: Math.round(+s.samples) };
  };

  /** Editable list of rows; make() returns {row: [cells], value()} */
  function rows(make, initial) {
    const list = h('div', { class: 'arows' });
    const items = [];
    const add = (...args) => {
      const item = make(...args);
      const row = h('div', { class: 'arow' }, item.row, h('button', { class: 'icon', title: 'Remove', onClick: () => { row.remove(); items.splice(items.indexOf(item), 1); } }, '✕'));
      items.push(item);
      list.appendChild(row);
    };
    initial.forEach(args => add(...args));
    return { list, add, values: () => items.map(i => i.value()) };
  }
  const paramRows = (choices, mode) => rows((k = 0) => {
    const sel = paramSelect(choices, k);
    const a = num(''), b = num('');
    const fill = () => {
      const v = choices[sel.value].value;
      const normal = mode() === 'normal';
      a.value = fmt(normal ? v : v * 0.9 || -1); b.value = fmt(normal ? Math.abs(v) * 0.05 || 0.1 : v * 1.1 || 1);
      if (!normal && +a.value > +b.value) [ a.value, b.value ] = [ b.value, a.value ];
    };
    sel.addEventListener('change', fill);
    fill();
    return { row: [ sel, a, b ], refill: fill, value: () => ({ ...choices[sel.value], a: +a.value, b: +b.value }) };
  }, choices.length ? [ [ 0 ] ] : []);

  // ---------------- Sensitivity analysis ----------------
  function sensitivity() {
    if (needResults('the sensitivity analysis')) return;
    const res = store.results, choices = parameterChoices();
    const dist = h('select', null, h('option', { value: 'uniform' }, 'Uniform (min – max)'), h('option', { value: 'normal' }, 'Normal (mean, σ)'));
    const runs = num(100, 'Number of simulations');
    const params = paramRows(choices, () => dist.value);
    const heads = h('div', { class: 'arow head' }, h('span', null, 'Parameter'), h('span', null, 'Min'), h('span', null, 'Max'), h('span'));
    dist.addEventListener('change', () => {
      heads.children[1].textContent = dist.value === 'normal' ? 'Mean' : 'Min';
      heads.children[2].textContent = dist.value === 'normal' ? 'σ' : 'Max';
      params.list.querySelectorAll('select').forEach(s => s.dispatchEvent(new Event('change')));
    });
    const outputs = rows(p => { const s = varSelect(res, p); return { row: [ s ], value: () => s.value }; }, plotted(res).map(p => [ p ]));
    const status = h('div', { class: 'astatus' });
    const runBtn = h('button', { class: 'primary', onClick: run }, 'Run');
    show('Sensitivity analysis',
      h('p', { class: 'hint' }, 'Simulates the model many times with randomly drawn parameter values and plots the min / max / mean envelope of the outputs. Runs in parallel workers.'),
      h('label', { class: 'frow' }, h('span', null, 'Distribution'), dist),
      h('label', { class: 'frow' }, h('span', null, 'Simulations'), runs),
      h('h4', null, 'Parameters'), heads, params.list, h('button', { onClick: () => params.add(0) }, '+ Parameter'),
      h('h4', null, 'Output variables'), outputs.list, h('button', { onClick: () => outputs.add(plotted(res)[0]) }, '+ Output'),
      status, h('div', { class: 'frow buttons' }, runBtn, h('button', { onClick: close }, 'Close')));

    async function run() {
      const ps = params.values(), outs = [ ...new Set(outputs.values()) ], n = Math.max(1, Math.round(+runs.value));
      if (!ps.length || !outs.length) { status.textContent = 'Choose at least one parameter and one output.'; return; }
      const spec = ps.map(p => (dist.value === 'normal' ? { ...p, mean: p.a, sigma: p.b } : { ...p, min: p.a, max: p.b }));
      const samples = sampleParameters(spec, n, dist.value);
      const xml = store.model.serialize(), opts = { ...simOpts(), only: outs };
      const pool = new SimPool(sim.files);
      const env = new Envelope(outs);
      let done = 0, failed = 0, stopped = false;
      busy = { stop: () => { stopped = true; pool.close(); } };
      runBtn.disabled = true;
      const t0 = performance.now();
      status.textContent = `Running ${n} simulations on ${pool.clients.length} workers…`;
      try {
        await pool.map(samples, async (c, params) => {
          const r = await c.simulate(xml, { ...opts, params });
          if (!env.add(r)) failed++;
          status.textContent = `${++done} / ${n} simulations${failed ? ` (${failed} failed)` : ''}`;
        });
      } catch (e) {
        if (!stopped) messages.error(`Sensitivity analysis: ${e.message}`);
      } finally {
        pool.close();
        busy = null;
        runBtn.disabled = false;
      }
      if (stopped || !env.count) { if (!stopped) status.textContent = 'All simulations failed — see Messages.'; return; }
      const name = `Sensitivity ${new Date().toLocaleTimeString()}`;
      store.addImported(env.dataSet(name));
      for (const path of outs) {
        if (!env.stats.has(path)) continue;
        const sp = plots.addSubplot(false);
        sp.curves.push(path, ...[ 'min', 'max', 'mean' ].map(w => `${name}: ${path} (${w})`));
      }
      plots.changed();
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      status.textContent = `Done: ${env.count} simulations in ${secs} s${failed ? `, ${failed} failed` : ''}. The envelopes are plotted (data set "${name}" in Runs).`;
      setStatus(`Sensitivity analysis: ${env.count} simulations in ${secs} s`);
    }
  }

  // ---------------- Optimization ----------------
  function optimization() {
    if (needResults('the optimization')) return;
    const res = store.results, choices = parameterChoices();
    const algorithm = h('select', null, Object.entries(ALGORITHMS).map(([ k, a ]) => h('option', { value: k, selected: k === 'complexrf' }, a.label)));
    const g = GENERAL_DEFAULTS;
    const general = { maxevals: num(g.maxevals, 'Maximum number of iterations'), npoints: num(g.npoints, 'Number of points / particles'), partol: num(g.partol, 'Parameter convergence tolerance') };
    const specific = h('div');
    const specificInputs = {};
    const fillSpecific = () => {
      for (const k in specificInputs) delete specificInputs[k];
      specific.replaceChildren(...Object.entries(ALGORITHMS[algorithm.value].settings).map(([ k, v ]) =>
        h('label', { class: 'frow' }, h('span', null, SETTING_LABELS[k] || k), (specificInputs[k] = num(v)))));
    };
    algorithm.addEventListener('change', fillSpecific);
    fillSpecific();
    const params = paramRows(choices, () => 'uniform');
    const defaults = plotted(res);
    const objectives = rows((fn = 'averValue') => {
      const f = h('select', null, Object.entries(OBJECTIVES).map(([ k, o ]) => h('option', { value: k, selected: k === fn }, o.label)));
      const vars = h('span', { class: 'avars' });
      const arg = num(0, 'Argument (limit)');
      const goal = h('select', null, h('option', { value: 'min' }, 'Minimize'), h('option', { value: 'max' }, 'Maximize'));
      const weight = num(1, 'Weight'), norm = num(1, 'Normalization factor'), exp = num(1, 'Exponent');
      const fill = () => {
        const def = OBJECTIVES[f.value];
        vars.replaceChildren(...Array.from({ length: def.vars }, (_, i) => varSelect(res, defaults[i] ?? defaults[0])));
        arg.hidden = !def.arg;
      };
      f.addEventListener('change', fill);
      fill();
      return {
        row: [ h('div', { class: 'aobj' }, goal, f, vars, arg, h('span', { class: 'hint' }, 'w'), weight, h('span', { class: 'hint' }, 'n'), norm, h('span', { class: 'hint' }, 'e'), exp) ],
        value: () => ({ fn: f.value, vars: [ ...vars.children ].map(s => s.value), arg: +arg.value, weight: +weight.value, norm: +norm.value, exp: +exp.value, goal: goal.value }),
      };
    }, [ [] ]);
    const status = h('div', { class: 'astatus' });
    const result = h('div');
    const runBtn = h('button', { class: 'primary', onClick: run }, 'Start optimization');
    show('Optimization',
      h('p', { class: 'hint' }, 'Hopsan\'s optimization algorithms (Ops library) search the parameter ranges for the lowest total objective Σ ±w·n·eᵉˣᵖ·f.'),
      h('label', { class: 'frow' }, h('span', null, 'Algorithm'), algorithm),
      h('label', { class: 'frow' }, h('span', null, 'Max evaluations'), general.maxevals),
      h('label', { class: 'frow' }, h('span', null, 'Points / particles'), general.npoints),
      h('label', { class: 'frow' }, h('span', null, 'Parameter tolerance'), general.partol),
      specific,
      h('h4', null, 'Parameters'), h('div', { class: 'arow head' }, h('span', null, 'Parameter'), h('span', null, 'Min'), h('span', null, 'Max'), h('span')),
      params.list, h('button', { onClick: () => params.add(0) }, '+ Parameter'),
      h('h4', null, 'Objective functions'), objectives.list, h('button', { onClick: () => objectives.add() }, '+ Objective'),
      status, result, h('div', { class: 'frow buttons' }, runBtn, h('button', { onClick: close }, 'Close')));

    async function run() {
      const ps = params.values(), objs = objectives.values();
      if (!ps.length || !objs.length) { status.textContent = 'Choose at least one parameter and one objective.'; return; }
      if (ps.some(p => !(p.b > p.a))) { status.textContent = 'Each parameter needs max > min.'; return; }
      const settings = { ...Object.fromEntries(Object.entries({ ...general, ...specificInputs }).map(([ k, i ]) => [ k, +i.value ])) };
      const spec = { algorithm: algorithm.value, settings, parameters: ps.map(p => ({ comp: p.comp, name: p.name, min: p.a, max: p.b })), objectives: objs, sim: simOpts() };
      const client = new SimClient();
      let stopped = false;
      busy = { stop: () => { stopped = true; client.close(); } };
      runBtn.textContent = 'Stop';
      runBtn.onclick = () => { busy?.stop(); status.textContent = 'Stopped.'; };
      runBtn.removeEventListener('click', run);
      result.replaceChildren();
      status.textContent = 'Starting…';
      const t0 = performance.now();
      try {
        await client.addFiles(sim.files);
        const r = await client.optimize(store.model.serialize(), spec, p => {
          status.textContent = `Iteration ${p.step} · ${p.evaluations} evaluations · best objective ${fmt(p.best)}`;
        });
        messages.add([ { type: 'sep', text: `Optimization of "${store.model.name}" — ${new Date().toLocaleTimeString()}` },
          ...(r.log || '').split('\n').filter(Boolean).map(text => ({ type: 'info', text })), ...(r.messages || []) ], !r.ok);
        if (!r.ok) { status.textContent = r.error || 'Optimization failed — see Messages.'; return; }
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        status.textContent = `Finished: ${r.evaluations.length} evaluations in ${secs} s, best objective ${fmt(r.bestObjective)}.`;
        result.replaceChildren(h('table', { class: 'atable' },
          h('tr', null, h('th', null, 'Parameter'), h('th', null, 'Best value')),
          ps.map((p, k) => h('tr', null, h('td', null, label(p)), h('td', { class: 'n' }, fmt(r.best[k], 6))))),
        h('button', { onClick: () => apply(ps, r.best) }, 'Apply to model'));
      } catch (e) {
        if (!stopped) status.textContent = e.message;
      } finally {
        client.close();
        busy = null;
        runBtn.textContent = 'Start optimization';
        runBtn.onclick = null;
        runBtn.addEventListener('click', run);
      }
    }
    function apply(ps, values) {
      store.edit(m => ps.forEach((p, k) => {
        const target = p.comp ? m.find(p.comp, m.root) : m.root;
        if (target) m.setParam(target, p.name, String(+values[k].toPrecision(8)), { unit: p.unit, type: p.type });
      }), 'Apply optimized parameters');
      messages.info(`Applied ${ps.length} optimized parameter value(s) to the model.`);
    }
  }

  // ---------------- Energy losses ----------------
  function losses() {
    if (needResults('the loss calculation')) return;
    const { components, timeSpan } = calculateLosses(store.model, store.results, store.ifaces);
    const mode = h('select', null, h('option', { value: 'J' }, 'Energy [J]'), h('option', { value: 'W' }, 'Average power [W]'));
    const table = h('div');
    const render = () => {
      const div = mode.value === 'W' ? timeSpan : 1;
      const sorted = [ ...components ].sort((a, b) => b.total - a.total);
      const lost = components.reduce((s, c) => s + Math.max(0, c.total), 0), added = components.reduce((s, c) => s + Math.min(0, c.total), 0);
      table.replaceChildren(h('table', { class: 'atable' },
        h('tr', null, h('th', null, 'Component'), h('th', null, `Losses [${mode.value}]`), h('th', null, 'Domains')),
        sorted.map(c => h('tr', { class: c.total < 0 ? 'added' : 'lost', title: 'Show on the diagram', onClick: () => { const e = store.model.find(c.name); if (e) getDiagram().focusOn(e); } },
          h('td', null, c.name), h('td', { class: 'n' }, fmt(c.total / div)),
          h('td', { class: 'hint' }, Object.keys(c.domains).length > 1 ? Object.entries(c.domains).map(([ k, v ]) => `${k} ${fmt(v / div)}`).join(', ') : Object.keys(c.domains)[0]))),
        h('tr', { class: 'sum' }, h('td', null, 'Total losses'), h('td', { class: 'n' }, fmt(lost / div)), h('td')),
        h('tr', { class: 'sum' }, h('td', null, 'Total added'), h('td', { class: 'n' }, fmt(-added / div)), h('td'))));
    };
    mode.addEventListener('change', render);
    render();
    show(`Energy losses — ${store.model.path.at(-1).getAttribute('name')}`,
      h('p', { class: 'hint' }, `∫ intensity·flow dt over all power ports of each component (last simulation, ${fmt(timeSpan)} s). Negative values (green) are energy added to the system, e.g. by pumps.`),
      h('label', { class: 'frow' }, h('span', null, 'Show'), mode),
      components.length ? table : h('p', null, 'No power ports with logged data in this system.'));
  }

  // ---------------- Simulation times ----------------
  async function measure() {
    const status = h('div', { class: 'astatus' }, 'Measuring (about 1 s of simulation)…');
    show('Simulation time per component', status);
    try {
      const r = await sim.measure(store.model.serialize(), 1000);
      if (!r.ok) { status.textContent = 'The model could not be simulated — see Messages.'; messages.add(r.messages || [], true); return; }
      const total = r.components.reduce((s, c) => s + c.ms, 0) || 1;
      const byType = new Map();
      for (const c of r.components) { const t = byType.get(c.type) || { n: 0, ms: 0 }; t.n++; t.ms += c.ms; byType.set(c.type, t); }
      const per = ms => fmt(ms / r.nSteps * 1e3, 3);
      status.textContent = `${r.nSteps} time steps. Times per step in µs, measured in this browser (WebAssembly).`;
      el.append(
        h('table', { class: 'atable' }, h('tr', null, h('th', null, 'Component'), h('th', null, 'µs/step'), h('th', null, '%')),
          [ ...r.components ].sort((a, b) => b.ms - a.ms).map(c => h('tr', null, h('td', null, c.name, h('span', { class: 'hint' }, ` ${c.cqs}`)), h('td', { class: 'n' }, per(c.ms)), h('td', { class: 'n' }, (c.ms / total * 100).toFixed(1))))),
        h('h4', null, 'Average per component type'),
        h('table', { class: 'atable' }, h('tr', null, h('th', null, 'Type'), h('th', null, 'Count'), h('th', null, 'µs/step')),
          [ ...byType ].sort((a, b) => b[1].ms / b[1].n - a[1].ms / a[1].n).map(([ t, v ]) => h('tr', null, h('td', null, t), h('td', { class: 'n' }, v.n), h('td', { class: 'n' }, per(v.ms / v.n))))));
    } catch (e) {
      status.textContent = e.message;
    }
  }

  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !el.hidden && !busy) close(); });
  return { sensitivity, optimization, losses, measure };
}
