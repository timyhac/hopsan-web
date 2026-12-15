// Main-thread client for the simulation Web Worker (worker.js).

export class AbortedError extends Error {
  constructor() { super('Simulation aborted'); this.aborted = true; }
}

export class SimClient {
  #worker;
  #pending = new Map();
  #nextId = 0;
  #files = new Map();   // data files given to the core; re-sent if the worker restarts

  constructor() { this.#start(); }

  #start() {
    this.#worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.#worker.onmessage = ({ data }) => {
      const p = this.#pending.get(data.id);
      if (!p) return;
      if (data.progress != null) { p.progress?.(data.progress); return; }
      this.#pending.delete(data.id);
      data.error ? p.reject(new Error(data.error)) : p.resolve(data);
    };
    this.#worker.onerror = e => this.#rejectAll(new Error(e.message || 'Worker error'));
  }

  #rejectAll(err) {
    for (const p of this.#pending.values()) p.reject(err);
    this.#pending.clear();
  }

  #call(cmd, payload = {}, progress, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = ++this.#nextId;
      this.#pending.set(id, { resolve, reject, progress });
      this.#worker.postMessage({ id, cmd, ...payload }, transfer);
    });
  }

  /** {version, library} */
  boot() { return this.#call('boot'); }

  /** Make data files (CSV tables, scripts) available to models: [{name, data: ArrayBuffer}] */
  addFiles(files) {
    for (const f of files) this.#files.set(f.name, f.data.slice(0));
    return this.#sendFiles(files);
  }
  /** Stop giving files to new or restarted workers (an unloaded library) */
  removeFiles(names) { for (const n of names) this.#files.delete(n); }
  #sendFiles(files) {
    if (!files.length) return Promise.resolve();
    const copies = files.map(f => ({ name: f.name, data: f.data.slice(0) }));
    return this.#call('files', { files: copies }, null, copies.map(c => c.data));
  }

  async simulate(xml, opts, onProgress) {
    return (await this.#call('simulate', { xml, opts }, onProgress)).result;
  }

  /** Optimization with Hopsan's Ops library (optimize.js); onProgress({step, best, evaluations}) */
  async optimize(xml, spec, onProgress) {
    return (await this.#call('optimize', { xml, spec }, onProgress)).result;
  }

  /** Per-component simulation times (HopsanGUI "Measure Simulation Times") */
  async measure(xml, targetMs = 1000) {
    return (await this.#call('measure', { xml, targetMs })).result;
  }

  /** Data files given to the core (for starting more workers) */
  get files() { return [ ...this.#files ].map(([ name, data ]) => ({ name, data })); }

  /** Stop the worker for good */
  close() { this.#worker.terminate(); this.#rejectAll(new AbortedError()); }

  /** Real-time simulation (animation): start with node variables to watch [[path, port, name]], then step. */
  rtStart(xml, opts, nodes) { return this.#call('rt-start', { xml, opts, nodes }); }
  /** Apply input values [[slot, value]], advance to time t; resolves {ok, time, values} */
  rtStep(t, sets) { return this.#call('rt-step', { t, sets }); }
  rtStop() { return this.#call('rt-stop'); }

  /** Stop a running simulation by restarting the worker (wasm cannot be interrupted mid-call). */
  abort() {
    this.#worker.terminate();
    this.#rejectAll(new AbortedError());
    this.#start();
    this.boot().catch(() => {});
    this.#sendFiles([ ...this.#files ].map(([ name, data ]) => ({ name, data }))).catch(() => {});
  }
}

/**
 * Several simulation workers for independent runs (sensitivity analysis), one per CPU core.
 * map(tasks, run(client, task, index)) resolves to the results in task order.
 */
export class SimPool {
  constructor(files = [], size = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1))) {
    this.clients = Array.from({ length: size }, () => new SimClient());
    this.ready = Promise.all(this.clients.map(c => c.addFiles(files)));
  }
  async map(tasks, run) {
    await this.ready;
    const out = new Array(tasks.length);
    let next = 0;
    await Promise.all(this.clients.map(async c => {
      while (next < tasks.length) { const i = next++; out[i] = await run(c, tasks[i], i); }
    }));
    return out;
  }
  close() { for (const c of this.clients) c.close(); }
}
