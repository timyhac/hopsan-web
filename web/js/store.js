// Application state: the open model, undo/redo history, autosave and change events.
//
// Events:
//   'model'   the model was replaced or the view moved to another subsystem  {fit, opened, keepPlots}
//   'edited'  the model content changed in place
//   'results' new simulation results (or null)
import { HopsanModel } from './model.js';

export const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};
const MODEL_KEY = 'hopsan-web:model';
const HISTORY_LIMIT = 100;

const snapshot = m => ({ xml: m.serialize(), path: m.path.map(e => e.getAttribute('name')) });

class Store {
  model = null;
  ifaces = {};        // type -> core interface (ports, params)  from the wasm core
  appearance = {};    // type -> icons/port placement/help        from Hopsan's appearance files
  results = null;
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
  checkpoint() {
    this.#undo.push(snapshot(this.model));
    if (this.#undo.length > HISTORY_LIMIT) this.#undo.shift();
    this.#redo = [];
  }
  /** Announce a finished mutation. */
  committed() {
    this.#persist();
    this.emit('edited');
  }
  /** Undoable edit: edit(m => m.setParam(...)) */
  edit(fn) {
    this.checkpoint();
    const result = fn(this.model);
    this.committed();
    return result;
  }

  undo() { this.#step(this.#undo, this.#redo); }
  redo() { this.#step(this.#redo, this.#undo); }
  #step(from, to) {
    const s = from.pop();
    if (!s) return;
    to.push(snapshot(this.model));
    const m = new HopsanModel(s.xml);
    for (const name of s.path.slice(1)) {
      const sub = m.find(name);
      if (!sub) break;
      m.enter(sub);
    }
    this.model = m;
    this.#persist();
    this.emit('model', { fit: false });
  }

  setResults(results) {
    this.results = results;
    this.emit('results', results);
  }

  /** The autosaved model, if any. */
  saved() {
    const xml = storage.get(MODEL_KEY);
    try { return xml ? new HopsanModel(xml) : null; } catch { return null; }
  }
  #persist() { storage.set(MODEL_KEY, this.model.serialize()); }
}

export const store = new Store();
