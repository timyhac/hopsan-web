// JS wrapper around the HopsanCore WebAssembly module (web/wasm/hopsan.mjs).
// Used by the browser Web Worker and by the Node tests.

export class HopsanEngine {
  constructor(module) {
    this.m = module;
    const fn = (name, ret, args) => module.cwrap(name, ret, args);
    this._version = fn('hw_core_version', 'string', []);
    this._library = fn('hw_library_json', 'string', []);
    this._load = fn('hw_load_model', 'string', [ 'string' ]);
    this._setParam = fn('hw_set_parameter', 'number', [ 'string', 'string', 'string' ]);
    this._init = fn('hw_initialize', 'string', [ 'number', 'number', 'number', 'number' ]);
    this._simTo = fn('hw_simulate_to', 'number', [ 'number' ]);
    this._finalize = fn('hw_finalize', 'string', []);
    this._time = fn('hw_time_data', 'number', []);
    this._var = fn('hw_var_data', 'number', [ 'number' ]);
    this._now = fn('hw_current_time', 'number', []);
    this._nodesClear = fn('hw_nodes_clear', null, []);
    this._node = fn('hw_node', 'number', [ 'string', 'string', 'string' ]);
    this._nodeValues = fn('hw_node_values', 'number', []);
    this._setNode = fn('hw_set_node', null, [ 'number', 'number' ]);
    this._loadParams = fn('hw_load_parameter_file', 'number', [ 'string' ]);
    this._measure = fn('hw_measure_times', 'string', [ 'number' ]);
  }

  /** Live access to node variables during a simulation (after initialize): [[path, port, name]] -> ids (-1 if not found) */
  registerNodes(list) {
    this._nodesClear();
    this.nodeCount = list.length;
    return list.map(([ path, port, name ]) => this._node(path, port, name));
  }
  /** Current values of all registered nodes (in registration order; unknown nodes read as NaN-free 0) */
  nodeValues(ids) {
    const n = ids.filter(i => i >= 0).length;
    const raw = n ? new Float64Array(this.m.HEAPF64.buffer, this._nodeValues(), n) : [];
    let j = 0;
    return Float64Array.from(ids, i => (i >= 0 ? raw[j++] : 0));
  }
  setNode(id, value) { if (id >= 0) this._setNode(id, value); }

  /**
   * Per-component simulation time of the loaded model (HopsanGUI "Measure Simulation Times").
   * Browsers' timers are coarse (0.1-1 ms), so the step count is chosen to run about targetMs in total.
   * Returns {ok, nSteps, components: [{name, type, cqs, ms}], messages}
   */
  measureTimes(targetMs = 1000) {
    let n = 1000, res;
    for (let i = 0; i < 4; i++) {
      res = JSON.parse(this._measure(n));
      if (!res.ok) return { ...res, nSteps: n };
      const total = res.components.reduce((s, c) => s + c.ms, 0);
      if (total >= targetMs * 0.5) break;
      n = Math.min(5e6, Math.ceil(n * targetMs / Math.max(total, 1)));
    }
    return { ...res, nSteps: n };
  }

  /** Apply a Hopsan parameter file (HPF text) to the loaded model with HopsanCore's reader; returns the number updated */
  loadParameterFile(text) {
    this.m.FS.writeFile('/parameters.hpf', text);
    return this._loadParams('/parameters.hpf');
  }

  version() { return this._version(); }
  library() { return JSON.parse(this._library()); }

  /** Load .hmf XML. Returns {ok, name, startTime, stopTime, timestep, messages} */
  load(xml) { return JSON.parse(this._load(xml)); }

  /**
   * Put a file in the core's file system: a data file (CSV table) the model references by name, or a
   * library file under its folder path (e.g. "Modules/LVS08_DA.hmf", which external_path refers to).
   * Models load from the root, so relative paths resolve from there.
   */
  writeFile(name, data) {
    const parts = name.replace(/\\/g, '/').split('/').filter(p => p && p !== '.' && p !== '..');
    if (parts.length > 1) this.m.FS.mkdirTree('/' + parts.slice(0, -1).join('/'));
    this.m.FS.writeFile('/' + parts.join('/'), data);
  }

  setParameter(component, name, value) { return this._setParam(component || '', name, String(value)) === 1; }

  /** Initialize the loaded model. Returns {ok, messages} */
  initialize({ startTime, stopTime, timestep = 0, logSamples = 2048 }) {
    this.startTime = startTime;
    this.stopTime = stopTime;
    return JSON.parse(this._init(startTime, stopTime, timestep, logSamples));
  }

  /** Advance to time t. Returns false if the model aborted the simulation. */
  simulateTo(t) { return this._simTo(t) === 1; }
  currentTime() { return this._now(); }

  /** Finalize and collect logged data: {ok, messages, time: Float64Array, vars: [{path, quantity, unit, alias, data}]} */
  finalize() {
    const info = JSON.parse(this._finalize());
    const n = info.samples || 0;
    const copy = ptr => ptr ? new Float64Array(this.m.HEAPF64.buffer, ptr, n).slice() : new Float64Array(n);
    info.time = copy(this._time());
    info.vars = (info.vars || []).map((v, i) => ({ ...v, data: copy(this._var(i)) }));
    return info;
  }

  /**
   * Load + initialize + simulate + finalize in one go.
   * opts: {startTime, stopTime, timestep, logSamples, chunks, onProgress(fraction) -> false to abort}
   */
  run(xml, opts = {}) {
    const loaded = this.load(xml);
    const messages = [ ...loaded.messages ];
    if (!loaded.ok) return { ok: false, stage: 'load', messages };
    // Parameter overrides [[component, name, value]] (e.g. sensitivity analysis samples)
    for (const [ comp, name, value ] of opts.params || []) {
      if (!this.setParameter(comp, name, value)) messages.push({ type: 'warning', text: `Could not set ${comp}.${name}` });
    }
    const startTime = opts.startTime ?? loaded.startTime;
    const stopTime = opts.stopTime ?? loaded.stopTime;
    const init = this.initialize({ startTime, stopTime, timestep: opts.timestep ?? loaded.timestep, logSamples: opts.logSamples ?? 2048 });
    messages.push(...init.messages);
    if (!init.ok) return { ok: false, stage: 'initialize', messages };
    const chunks = opts.chunks ?? 1;
    let aborted = false;
    for (let i = 1; i <= chunks; i++) {
      const t = startTime + (stopTime - startTime) * i / chunks;
      if (!this.simulateTo(t)) { aborted = true; break; }
      if (opts.onProgress && opts.onProgress(i / chunks) === false) { aborted = true; break; }
    }
    const res = this.finalize();
    res.messages = [ ...messages, ...res.messages ];
    res.ok = res.ok && !aborted;
    res.aborted = aborted;
    return res;
  }
}
