// Application state: the open model, undo/redo history, autosave and change events.
//
// Events:
//   'model'   the model was replaced or the view moved to another subsystem  {fit, opened, keepPlots}
//   'edited'  the model content changed in place
//   'results' new simulation results (or null)
//   'runs'    runs imported, removed or overlay changed
import { HopsanModel } from './model.js';
import { engineXml, isLinked } from './userlib.js';

export const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};
const MODEL_KEY = 'hopsan-web:model';
const HISTORY_LIMIT = 100;
const MAX_RUNS = 8;   // simulation runs kept for comparison

const snapshot = m => ({ xml: m.serialize(), path: m.path.map(e => e.getAttribute('name')) });

class Store {
  model = null;
  ifaces = {};        // type -> core interface (ports, params)  from the wasm core
  appearance = {};    // type -> icons/port placement/help        from Hopsan's appearance files
  results = null;     // latest simulation run
  runs = [];          // simulation runs (newest last) and imported data sets ({imported: true})
  overlay = new Set();  // ids of runs drawn dashed in plots, for comparison
  keepPrevious = false; // automatically overlay the previous run after each simulation
  #runCounter = 0;
  fileName = 'model.hmf';
  #undo = [];
  #redo = [];
  #listeners = {};

  on(event, fn) { (this.#listeners[event] ||= []).push(fn); }
  emit(event, data) { for (const fn of this.#listeners[event] || []) fn(data); }

  /** Open a model with a fresh history. */
  open(model, { fileName, keepPlots = false } = {}) {
    this.model = model;
    this.#undo = [];
    this.#redo = [];
    if (fileName) this.fileName = fileName;
    this.#persist();
    this.emit('model', { fit: true, opened: true, keepPlots });
    this.setResults(null);
  }

  /** Replace the model as an undoable edit (e.g. applying edited source). */
  replace(model) {
    this.checkpoint();
    this.model = model;
    this.#persist();
    this.emit('model', { fit: true });
  }

  /** Move to another subsystem level. */
  navigate(fn) {
    fn(this.model);
    this.emit('model', { fit: true });
  }

  /** Record the current state for undo; call before mutating the model. */
  checkpoint(label = 'Edit') {
    this.#undo.push({ ...snapshot(this.model), label });
    if (this.#undo.length > HISTORY_LIMIT) this.#undo.shift();
    this.#redo = [];
  }
  /** Announce a finished mutation. */
  committed() {
    this.#persist();
    this.emit('edited');
  }
  /** Undoable edit: edit(m => m.setParam(...)) */
  edit(fn, label = 'Edit') {
    this.checkpoint(label);
    const result = fn(this.model);
    this.committed();
    return result;
  }

  /** Undoable steps, most recent first: [label] */
  history() { return this.#undo.map(s => s.label).reverse(); }
  undo(steps = 1) { for (let i = 0; i < steps; i++) this.#step(this.#undo, this.#redo); }
  redo() { this.#step(this.#redo, this.#undo); }
  #step(from, to) {
    const s = from.pop();
    if (!s) return;
    to.push({ ...snapshot(this.model), label: s.label });   // the same step, in the other direction
    const m = new HopsanModel(s.xml);
    for (const name of s.path.slice(1)) {
      const sub = m.find(name);
      if (!sub || isLinked(this.appearance, sub)) break;   // library subsystems are opened from their library
      m.enter(sub);
    }
    this.model = m;
    this.#persist();
    this.emit('model', { fit: false });
  }

  /** New simulation results (null clears all runs, e.g. when another model is opened) */
  setResults(results) {
    if (results) {
      results.id = ++this.#runCounter;
      results.label = `Run ${results.id}`;
      results.when = new Date();
      if (this.keepPrevious && this.results) this.overlay = new Set([ this.results.id ]);
      this.runs.push(results);
      // Keep memory bounded: large models log tens of MB per run
      const sims = this.runs.filter(r => !r.imported);
      for (const old of sims.slice(0, Math.max(0, sims.length - MAX_RUNS))) this.removeRun(old.id, false);
    } else {
      this.runs = this.runs.filter(r => r.imported);
      this.overlay = new Set();
    }
    this.results = results;
    this.emit('results', results);
  }

  /** Imported data set {label, time, byPath, imported: true} */
  addImported(run) {
    run.id = ++this.#runCounter;
    run.imported = true;
    run.when = new Date();
    this.runs.push(run);
    this.emit('runs');
  }
  removeRun(id, notify = true) {
    this.runs = this.runs.filter(r => r.id !== id);
    this.overlay.delete(id);
    if (notify) this.emit('runs');
  }
  setOverlay(id, on) {
    on ? this.overlay.add(id) : this.overlay.delete(id);
    this.emit('runs');
  }

  /** The model as the engine loads it, with library subsystems taken from their libraries (userlib.js) */
  engineXml() { return engineXml(this.model, this.appearance); }

  /** The autosaved model, if any. */
  saved() {
    const xml = storage.get(MODEL_KEY);
    try { return xml ? new HopsanModel(xml) : null; } catch { return null; }
  }
  #persist() { storage.set(MODEL_KEY, this.model.serialize()); }
}

export const store = new Store();
