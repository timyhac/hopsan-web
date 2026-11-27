import { HopsanModel } from './model.js';
import { Diagram } from './diagram.js';
import { PlotArea, displayOf, fmt } from './plot.js';

const $ = id => document.getElementById(id);
const STORE_KEY = 'hopsan-web:model';
const PLOT_KEY = 'hopsan-web:plots';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = {
  model: null, ifaces: {}, appearance: {}, results: null, undo: [], redo: [],
  running: false, fileName: 'model.hmf', modelDir: null,
};

// ---------------- worker ----------------
let worker, reqId = 0;
const pending = new Map();
function startWorker() {
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    if (data.progress != null) { p.progress?.(data.progress); return; }
    pending.delete(data.id);
    data.error ? p.reject(new Error(data.error)) : p.resolve(data);
  };
  worker.onerror = e => { for (const p of pending.values()) p.reject(new Error(e.message || 'Worker error')); pending.clear(); };
}
function call(cmd, payload = {}, progress, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject, progress });
    worker.postMessage({ id, cmd, ...payload }, transfer);
  });
}

// ---------------- boot ----------------
const plots = new PlotArea($('plots'), { onChange: () => store.set(PLOT_KEY, JSON.stringify(plots.state())) });
let diagram;

async function boot() {
  startWorker();
  const [ appearance, examples, boot ] = await Promise.all([
    fetch('library/appearance.json').then(r => r.json()),
    fetch('models/index.json').then(r => r.json()),
    call('boot'),
  ]);
  for (const a of appearance) state.appearance[a.type] = a;
  for (const i of boot.library) state.ifaces[i.type] = i;
  HopsanModel.coreVersion = boot.version;
  diagram = new Diagram($('diagram'), {
    appearance: state.appearance, ifaces: state.ifaces,
    hooks: {
      before: pushUndo, after: modelChanged, select: renderProps,
      enter: el => { state.model.enter(el); refreshAll({ fit: true }); },
      portClick: showPortMenu, hidePopup: () => { $('port-menu').hidden = true; },
      message: (type, text) => addMessages([ { type, text } ], true),
    },
  });
  buildLibrary();
  for (const ex of examples) {
    const o = document.createElement('option');
    o.value = ex.file;
    o.textContent = ex.name;
    o.title = ex.description;
    $('sel-example').appendChild(o);
  }
  setStatus(`HopsanCore ${boot.version} (WebAssembly) · ${boot.library.length} components`);

  const saved = store.get(STORE_KEY);
  let loaded = false;
  if (saved) {
    try { setModel(new HopsanModel(saved), { keepPlots: true }); loaded = true; } catch { /* corrupt autosave */ }
  }
  if (!loaded) await loadExample('models/Position Servo.hmf');
  try { plots.setState(JSON.parse(store.get(PLOT_KEY) || '[]')); } catch { /* ignore */ }
}

function setStatus(text) { $('status').textContent = text; $('status').title = text; }

// ---------------- model lifecycle ----------------
function setModel(model, { keepPlots = false, fileName } = {}) {
  state.model = model;
  state.undo = [];
  state.redo = [];
  state.results = null;
  if (fileName) state.fileName = fileName;
  if (!keepPlots) { plots.clear(); }
  plots.setResults(emptyResults());
  renderVarTree();
  refreshAll({ fit: true });
  persist();
}

function emptyResults() { return { time: new Float64Array(0), vars: [], byPath: new Map() }; }

function refreshAll({ fit = false } = {}) {
  diagram.setModel(state.model, { fit });
  renderSimSettings();
  renderBreadcrumb();
  if (!$('view-source').hidden) $('source').value = state.model.serialize();
}

function persist() { store.set(STORE_KEY, state.model.serialize()); }

function pushUndo() {
  state.undo.push({ xml: state.model.serialize(), path: state.model.path.map(e => e.getAttribute('name')) });
  if (state.undo.length > 100) state.undo.shift();
  state.redo = [];
}
function modelChanged() {
  persist();
  if (!$('view-source').hidden) $('source').value = state.model.serialize();
}
function restore(snapshot) {
  const m = new HopsanModel(snapshot.xml);
  for (const name of snapshot.path.slice(1)) {
    const sub = m.find(name);
    if (sub) m.enter(sub); else break;
  }
  state.model = m;
  refreshAll();
  persist();
}
function undo() {
  const s = state.undo.pop();
  if (!s) return;
  state.redo.push({ xml: state.model.serialize(), path: state.model.path.map(e => e.getAttribute('name')) });
  restore(s);
}
function redo() {
  const s = state.redo.pop();
  if (!s) return;
  state.undo.push({ xml: state.model.serialize(), path: state.model.path.map(e => e.getAttribute('name')) });
  restore(s);
}

async function loadExample(file) {
  const xml = await fetch(file).then(r => r.text());
  const model = new HopsanModel(xml);
  await sendSidecarFiles(model, file.replace(/[^/]*$/, ''));
  setModel(model, { fileName: file.split('/').pop() });
  addMessages([ { type: 'info', text: `Opened example "${model.name}"` } ], true);
}

/** Models may reference data files (CSV tables, scripts) by parameter value; provide them to the core. */
async function sendSidecarFiles(model, baseUrl) {
  const names = new Set();
  for (const p of model.doc.querySelectorAll('parameter')) {
    const v = p.getAttribute('value') || '';
    if (/^[\w .&-]+\.(csv|txt|dat|tsv)$/i.test(v)) names.add(v);
  }
  const files = [];
  for (const n of names) {
    const r = await fetch(baseUrl + encodeURIComponent(n)).catch(() => null);
    if (r?.ok) files.push({ name: n, data: await r.arrayBuffer() });
  }
  if (files.length) await call('files', { files }, null, files.map(f => f.data));
}

// ---------------- library ----------------
function buildLibrary() {
  const tree = $('lib-tree');
  const filter = $('lib-search').value.trim().toLowerCase();
  tree.replaceChildren();
  const groups = new Map();
  for (const a of Object.values(state.appearance)) {
    if (!state.ifaces[a.type] || a.category === 'builtin') continue;
    if (filter && !(`${a.name} ${a.type} ${a.category}`.toLowerCase().includes(filter))) continue;
    const [ top, ...rest ] = a.category.split('/');
    const sub = rest.join(' / ') || '';
    if (!groups.has(top)) groups.set(top, new Map());
    const g = groups.get(top);
    if (!g.has(sub)) g.set(sub, []);
    g.get(sub).push(a);
  }
  const order = [ 'Hydraulic', 'Mechanic', 'Signal', 'Electric', 'Pneumatic', 'Connectivity', 'Special', 'Experimental', 'Obsolete' ];
  const tops = [ ...groups.keys() ].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  for (const top of tops) {
    const d = document.createElement('details');
    d.open = !!filter || top === 'Hydraulic';
    d.innerHTML = `<summary>${esc(top)}</summary>`;
    const subs = [ ...groups.get(top).entries() ].sort(([ a ], [ b ]) => a.localeCompare(b));
    for (const [ sub, items ] of subs) {
      let parent = d;
      if (sub) {
        const sd = document.createElement('details');
        sd.open = !!filter;
        sd.innerHTML = `<summary>${esc(sub)}</summary>`;
        d.appendChild(sd);
        parent = sd;
      }
      for (const a of items.sort((x, y) => x.name.localeCompare(y.name))) {
        const it = document.createElement('div');
        it.className = 'lib-item';
        it.draggable = true;
        it.title = `${a.type}\nDrag onto the diagram`;
        const icon = a.icons.user || a.icons.iso;
        it.innerHTML = `${icon ? `<img src="${esc(icon.path)}" alt="" loading="lazy">` : ''}<span>${esc(a.name)}</span>`;
        it.addEventListener('dragstart', ev => {
          ev.dataTransfer.setData('application/x-hopsan-component', JSON.stringify({ type: a.type, name: a.name }));
          ev.dataTransfer.effectAllowed = 'copy';
        });
        it.addEventListener('dblclick', () => {
          const r = $('diagram').getBoundingClientRect();
          diagram.addComponent(a.type, a.name, r.left + r.width / 2, r.top + r.height / 2);
        });
        parent.appendChild(it);
      }
    }
    tree.appendChild(d);
  }
}

// ---------------- properties ----------------
function renderProps(sel) {
  const body = $('props');
  body.replaceChildren();
  const m = state.model;
  if (sel.conn) {
    const { a, b } = m.connEnds(sel.conn);
    $('props-title').textContent = 'Connection';
    body.innerHTML = `<p>${esc(a.comp)}.<b>${esc(a.port)}</b> &harr; ${esc(b.comp)}.<b>${esc(b.port)}</b></p>`;
    const del = document.createElement('button');
    del.textContent = 'Delete connection';
    del.onclick = () => diagram.deleteSelection();
    body.appendChild(del);
    return;
  }
  if (sel.comps.size === 1) return renderComponentProps([ ...sel.comps ][0]);
  if (sel.comps.size > 1) {
    $('props-title').textContent = `${sel.comps.size} components selected`;
    body.innerHTML = '<p class="hint">R rotate · F flip · Del delete · Ctrl+D duplicate</p>';
    return;
  }
  renderModelProps();
}

function paramRow(label, value, unit, desc, onCommit, { connected = false } = {}) {
  const row = document.createElement('div');
  row.className = 'prow' + (connected ? ' connected' : '');
  row.innerHTML = `<label title="${esc(desc || label)}">${esc(label)}</label><input value="${esc(value)}"><span class="unit" title="${esc(unit)}">${esc(unit)}</span>`;
  const input = row.querySelector('input');
  if (connected) { input.disabled = true; input.value = 'connected'; input.title = 'Driven by the connected signal'; }
  input.addEventListener('change', () => onCommit(input.value.trim(), input));
  input.addEventListener('keydown', ev => { if (ev.key === 'Enter') input.blur(); });
  return row;
}

function renderComponentProps(compEl) {
  const m = state.model, body = $('props');
  const tag = compEl.tagName;
  const name = compEl.getAttribute('name');
  const type = tag === 'system' ? 'Subsystem' : compEl.getAttribute('typename');
  const iface = state.ifaces[type];
  const app = state.appearance[type];
  $('props-title').textContent = name;

  const nameField = document.createElement('div');
  nameField.className = 'field';
  nameField.innerHTML = `<span>Name</span><input value="${esc(name)}">`;
  const nameInput = nameField.querySelector('input');
  nameInput.addEventListener('change', () => {
    pushUndo();
    const n = m.rename(compEl, nameInput.value);
    nameInput.value = n;
    modelChanged();
    diagram.render();
    $('props-title').textContent = n;
  });
  body.appendChild(nameField);
  const typeLine = document.createElement('div');
  typeLine.className = 'type';
  typeLine.textContent = `${app?.name || type} · ${type}${iface ? ` · ${iface.cqs}-type` : ''}`;
  body.appendChild(typeLine);

  if (tag === 'system') {
    const open = document.createElement('button');
    open.textContent = 'Open subsystem';
    open.onclick = () => { m.enter(compEl); refreshAll({ fit: true }); };
    body.appendChild(open);
  }
  if (tag === 'systemport') return;

  const stored = new Map(m.params(compEl).map(p => [ p.name, p ]));
  const defs = iface ? iface.params : [ ...stored.values() ].map(p => ({ ...p, description: '' }));
  const groups = { Parameters: [], 'Input variables': [], 'Start values': [] };
  for (const d of defs) {
    const g = !d.name.includes('#') ? 'Parameters' : d.name.endsWith('#Value') ? 'Input variables' : 'Start values';
    groups[g].push(d);
  }
  for (const [ title, list ] of Object.entries(groups)) {
    if (!list.length) continue;
    const h = document.createElement('h4');
    h.textContent = title;
    body.appendChild(h);
    for (const d of list) {
      const cur = stored.get(d.name)?.value ?? d.value;
      const label = title === 'Parameters' ? d.name : d.name.replace('#Value', '').replace('#', ' · ');
      const connected = title === 'Input variables' && m.isConnected(name, d.name.replace('#Value', ''));
      body.appendChild(paramRow(label, cur, d.unit, d.description, (val, input) => {
        if (d.type === 'double' && val !== '' && !isFinite(Number(val)) && !/^[A-Za-z_][\w.]*$/.test(val)) {
          input.classList.add('invalid');
          input.title = 'Enter a number or a system parameter name';
          return;
        }
        input.classList.remove('invalid');
        pushUndo();
        m.setParam(compEl, d.name, val, { unit: d.unit, type: d.type });
        modelChanged();
      }, { connected }));
    }
  }
  if (app?.help) {
    const help = document.createElement('div');
    help.className = 'help';
    help.textContent = 'Loading help…';
    body.appendChild(help);
    fetch(app.help).then(r => r.ok ? r.text() : '').then(md => {
      help.innerHTML = markdown(md, app.help.replace(/[^/]*$/, ''));
    }).catch(() => help.remove());
  }
}

function renderModelProps() {
  const m = state.model, body = $('props');
  const inSub = m.path.length > 1;
  $('props-title').textContent = inSub ? m.system.getAttribute('name') : 'Model';
  const f = document.createElement('div');
  f.className = 'field';
  f.innerHTML = `<span>Model name</span><input value="${esc(m.name)}">`;
  f.querySelector('input').addEventListener('change', ev => { pushUndo(); m.name = ev.target.value.trim() || 'Untitled'; modelChanged(); renderBreadcrumb(); });
  body.appendChild(f);
  const d = document.createElement('div');
  d.className = 'field';
  d.innerHTML = `<span>Description</span><textarea rows="4">${esc(m.description)}</textarea>`;
  d.querySelector('textarea').addEventListener('change', ev => { pushUndo(); m.description = ev.target.value; modelChanged(); });
  body.appendChild(d);

  const sp = m.systemParams();
  const h = document.createElement('h4');
  h.textContent = 'System parameters';
  body.appendChild(h);
  if (!sp.length) body.insertAdjacentHTML('beforeend', '<p class="hint">None. Component parameters can refer to system parameters by name.</p>');
  for (const p of sp) {
    body.appendChild(paramRow(p.name, p.value, p.unit, p.name, val => { pushUndo(); m.setParam(m.system, p.name, val); modelChanged(); }));
  }
  const add = document.createElement('button');
  add.textContent = '+ Add system parameter';
  add.style.marginTop = '6px';
  add.onclick = () => {
    const name = prompt('Parameter name (letters, digits, _):');
    if (!name || !/^[A-Za-z_]\w*$/.test(name)) return;
    pushUndo();
    m.setParam(m.system, name, '0');
    modelChanged();
    renderModelProps2();
  };
  body.appendChild(add);
  body.insertAdjacentHTML('beforeend', `<h4>Editing</h4><div class="kbd">
    <div><b>Add</b>drag from the library (or double-click it)</div>
    <div><b>Connect</b>drag from a port to another port</div>
    <div><b>Pan / zoom</b>drag background · mouse wheel</div>
    <div><b>Select box</b>Shift + drag</div>
    <div><b>R / Shift+R</b>rotate</div><div><b>F</b>flip</div>
    <div><b>Del</b>delete</div><div><b>Ctrl+D</b>duplicate</div>
    <div><b>Ctrl+Z / Y</b>undo / redo</div><div><b>Home</b>zoom to fit</div>
    <div><b>Ctrl+Enter</b>simulate</div>
    <div><b>Port click</b>plot its variables (after simulating)</div></div>`);
}
function renderModelProps2() { $('props').replaceChildren(); renderModelProps(); }

function renderBreadcrumb() {
  const bc = $('breadcrumb');
  bc.replaceChildren();
  const path = state.model.path;
  if (path.length < 2) return;
  path.forEach((sys, i) => {
    if (i) bc.append(' › ');
    const a = document.createElement(i === path.length - 1 ? 'span' : 'a');
    a.textContent = sys.getAttribute('name');
    if (i < path.length - 1) a.onclick = () => { state.model.goUp(i); refreshAll({ fit: true }); };
    bc.appendChild(a);
  });
}

// ---------------- simulation ----------------
function renderSimSettings() {
  const s = state.model.simTime;
  $('in-start').value = s.start;
  $('in-stop').value = s.stop;
  $('in-step').value = s.timestep;
  $('in-samples').value = s.samples;
}
for (const [ id, key ] of [ [ 'in-start', 'start' ], [ 'in-stop', 'stop' ], [ 'in-step', 'timestep' ], [ 'in-samples', 'samples' ] ]) {
  $(id).addEventListener('change', ev => {
    const v = ev.target.value.trim();
    const ok = isFinite(Number(v)) && v !== '' && (key === 'start' || Number(v) > 0);
    ev.target.classList.toggle('invalid', !ok);
    if (!ok) return;
    pushUndo();
    state.model.setSimTime({ [key]: v });
    modelChanged();
  });
}

async function simulate() {
  if (state.running) return;
  const s = state.model.simTime;
  const opts = { startTime: +s.start, stopTime: +s.stop, timestep: +s.timestep, logSamples: Math.round(+s.samples) };
  if (!(opts.stopTime > opts.startTime) || !(opts.timestep > 0)) {
    addMessages([ { type: 'error', text: 'Stop time must be greater than start time, and the time step must be positive.' } ], true);
    return;
  }
  state.running = true;
  $('btn-sim').disabled = true;
  $('btn-abort').hidden = false;
  document.querySelector('.progress').hidden = false;
  $('progress-bar').style.width = '0';
  setStatus('Simulating…');
  try {
    const { result } = await call('simulate', { xml: state.model.serialize(), opts }, p => { $('progress-bar').style.width = (p * 100).toFixed(1) + '%'; });
    addMessages([ { type: 'sep', text: `Simulation of "${state.model.name}" — ${new Date().toLocaleTimeString()}` }, ...result.messages ],
      !result.ok || result.messages.some(m => m.type === 'error' || m.type === 'fatal'));
    if (result.vars?.length && result.time.length) {
      result.byPath = new Map(result.vars.map(v => [ v.path, v ]));
      state.results = result;
      plots.hold = $('chk-hold').checked;
      plots.setResults(result);
      if (!plots.state().flat().length) autoPlot(result);
      renderVarTree();
    }
    setStatus(result.ok
      ? `Simulated ${fmt(opts.stopTime - opts.startTime)} s in ${result.elapsed.toFixed(2)} s · ${result.vars.length} variables`
      : `Simulation ${result.aborted ? 'aborted' : 'failed'} (${result.stage || 'simulate'}) — see Messages`);
  } catch (e) {
    if (!String(e.message).includes('aborted')) addMessages([ { type: 'error', text: e.message } ], true);
    setStatus('Simulation stopped');
  } finally {
    state.running = false;
    $('btn-sim').disabled = false;
    $('btn-abort').hidden = true;
    document.querySelector('.progress').hidden = true;
  }
}

function abort() {
  worker.terminate();
  for (const p of pending.values()) p.reject(new Error('aborted'));
  pending.clear();
  startWorker();
  call('boot').catch(() => {});
  sendSidecarFiles(state.model, 'models/').catch(() => {});
  addMessages([ { type: 'warning', text: 'Simulation aborted by user.' } ], true);
}

/** First simulation of a model: plot aliased variables, or a sensible default. */
function autoPlot(res) {
  let pick = res.vars.filter(v => v.alias);
  if (!pick.length) {
    const prefer = [ 'Position', 'Pressure', 'Angle', 'Velocity', 'Value' ];
    for (const q of prefer) { pick = res.vars.filter(v => v.path.endsWith('#' + q) && !v.path.includes('|')); if (pick.length) break; }
  }
  pick.slice(0, 4).forEach(v => plots.add(v.path, 0));
}

function renderVarTree() {
  const tree = $('var-tree');
  const res = state.results;
  tree.replaceChildren();
  if (!res) { tree.innerHTML = '<p class="hint">Simulate to see variables.</p>'; return; }
  const filter = $('var-search').value.trim().toLowerCase();
  const groups = new Map();
  for (const v of res.vars) {
    if (filter && !(v.path + ' ' + v.alias).toLowerCase().includes(filter)) continue;
    const i = v.path.indexOf('#');
    const comp = v.path.slice(0, i);
    if (!groups.has(comp)) groups.set(comp, []);
    groups.get(comp).push(v);
  }
  const aliases = res.vars.filter(v => v.alias && (!filter || (v.path + v.alias).toLowerCase().includes(filter)));
  const item = (v, label) => {
    const d = document.createElement('div');
    d.className = 'var-item' + (v.alias ? ' alias' : '');
    d.innerHTML = `<span>${esc(label)}</span><span class="unit">${esc(displayOf(v).unit)}</span>`;
    d.title = `${v.path}  (${v.quantity || 'value'})\nClick: add to active plot · Shift+click: new subplot`;
    d.onclick = ev => { if (ev.shiftKey) plots.addSubplot(); plots.add(v.path); };
    return d;
  };
  if (aliases.length) {
    const d = document.createElement('details');
    d.open = true;
    d.innerHTML = '<summary>Aliases</summary>';
    aliases.forEach(v => d.appendChild(item(v, v.alias)));
    tree.appendChild(d);
  }
  for (const [ comp, vars ] of [ ...groups.entries() ].sort(([ a ], [ b ]) => a.localeCompare(b))) {
    const d = document.createElement('details');
    d.open = !!filter;
    d.innerHTML = `<summary>${esc(comp.replaceAll('|', ' › '))}</summary>`;
    vars.forEach(v => d.appendChild(item(v, v.path.slice(comp.length + 1).replace('#', '.'))));
    tree.appendChild(d);
  }
  if (!tree.children.length) tree.innerHTML = '<p class="hint">No matching variables.</p>';
}

function showPortMenu(comp, port, ev) {
  const menu = $('port-menu');
  const res = state.results;
  const prefix = state.model.path.slice(1).map(s => s.getAttribute('name') + '|').join('') + `${comp}#${port}#`;
  const vars = res ? res.vars.filter(v => v.path.startsWith(prefix)) : [];
  const r = $('view-diagram').getBoundingClientRect();
  menu.innerHTML = `<div class="title">${esc(comp)}.${esc(port)}</div>`;
  if (!vars.length) menu.insertAdjacentHTML('beforeend', `<div class="hint">${res ? 'No logged variables' : 'Simulate first to plot port variables'}</div>`);
  for (const v of vars) {
    const it = document.createElement('div');
    it.className = 'item';
    const last = v.data[v.data.length - 1];
    it.innerHTML = `<span>Plot ${esc(v.path.slice(prefix.length))}</span><span class="unit">${fmt(displayOf(v).f(last))} ${esc(displayOf(v).unit)}</span>`;
    it.onclick = e => { if (e.shiftKey) plots.addSubplot(); plots.add(v.path); menu.hidden = true; };
    menu.appendChild(it);
  }
  menu.style.left = Math.min(ev.clientX - r.left + 8, r.width - 220) + 'px';
  menu.style.top = Math.min(ev.clientY - r.top + 8, r.height - 40 - vars.length * 26) + 'px';
  menu.hidden = false;
}

// ---------------- messages ----------------
let msgErrors = 0;
function addMessages(list, reveal) {
  const box = $('messages');
  for (const m of list) {
    const d = document.createElement('div');
    d.className = 'msg ' + (m.type || 'info');
    d.textContent = m.type === 'sep' ? m.text : `${m.type === 'info' ? '' : m.type.toUpperCase() + ': '}${m.text}`;
    box.appendChild(d);
    if (m.type === 'error' || m.type === 'fatal') msgErrors++;
  }
  box.scrollTop = box.scrollHeight;
  const badge = $('msg-count');
  badge.hidden = !msgErrors;
  badge.textContent = msgErrors;
  if (reveal && list.some(m => m.type === 'error' || m.type === 'fatal' || m.type === 'warning')) showBottomTab('messages');
}

// ---------------- markdown (component help pages) ----------------
function markdown(md, base) {
  const inline = s => esc(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => `<img alt="${alt}" src="${/^https?:/.test(src) ? src : base + src}">`)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<i>$2</i>');
  const out = [];
  let list = null, para = [];
  const flush = () => {
    if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; }
    if (list) { out.push(`<ul>${list.map(li => `<li>${inline(li)}</li>`).join('')}</ul>`); list = null; }
  };
  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const li = line.match(/^\s*[-*]\s+(.*)/);
    if (h) { flush(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); }
    else if (li) { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } (list ||= []).push(li[1]); }
    else if (!line.trim()) flush();
    else { if (list) flush(); para.push(line.trim()); }
  }
  flush();
  return out.join('');
}

// ---------------- UI wiring ----------------
function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $('view-diagram').hidden = name !== 'diagram';
  $('view-source').hidden = name !== 'source';
  if (name === 'source') $('source').value = state.model.serialize();
  if (name === 'diagram') diagram.applyView();
}
function showBottomTab(name) {
  document.querySelectorAll('[data-btab]').forEach(b => b.classList.toggle('active', b.dataset.btab === name));
  $('bview-plot').hidden = name !== 'plot';
  $('bview-messages').hidden = name !== 'messages';
  if (name === 'messages') { msgErrors = 0; $('msg-count').hidden = true; }
  if (name === 'plot') plots.draw();
}
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => showTab(b.dataset.tab));
document.querySelectorAll('[data-btab]').forEach(b => b.onclick = () => showBottomTab(b.dataset.btab));

$('btn-apply-source').onclick = () => {
  try {
    const m = new HopsanModel($('source').value);
    pushUndo();
    state.model = m;
    refreshAll({ fit: true });
    persist();
    addMessages([ { type: 'info', text: 'Applied edited model source.' } ]);
    showTab('diagram');
  } catch (e) {
    addMessages([ { type: 'error', text: e.message } ], true);
  }
};

$('btn-new').onclick = () => {
  if (!confirm('Start a new empty model? Unsaved changes are kept only in the undo history of this page.')) return;
  setModel(HopsanModel.empty(), { fileName: 'model.hmf' });
};
$('btn-open').onclick = () => $('file-open').click();
$('file-open').multiple = true;
$('file-open').onchange = async ev => {
  const files = [ ...ev.target.files ];
  ev.target.value = '';
  const hmf = files.find(f => /\.(hmf|xml)$/i.test(f.name));
  const others = files.filter(f => f !== hmf);
  if (others.length) {
    const data = await Promise.all(others.map(async f => ({ name: f.name, data: await f.arrayBuffer() })));
    await call('files', { files: data }, null, data.map(d => d.data));
    addMessages([ { type: 'info', text: `Made ${others.map(f => f.name).join(', ')} available to the model.` } ]);
  }
  if (!hmf) return;
  try {
    setModel(new HopsanModel(await hmf.text()), { fileName: hmf.name });
    addMessages([ { type: 'info', text: `Opened ${hmf.name}` } ]);
  } catch (e) {
    addMessages([ { type: 'error', text: `${hmf.name}: ${e.message}` } ], true);
  }
};
$('btn-save').onclick = () => {
  const blob = new Blob([ state.model.serialize() ], { type: 'application/xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (state.fileName.endsWith('.hmf') ? state.fileName : `${state.model.name}.hmf`);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('sel-example').onchange = async ev => {
  const file = ev.target.value;
  ev.target.value = '';
  if (file) await loadExample(file).catch(e => addMessages([ { type: 'error', text: e.message } ], true));
};
$('btn-sim').onclick = simulate;
$('btn-abort').onclick = abort;
$('btn-undo').onclick = undo;
$('btn-redo').onclick = redo;
$('btn-rotate').onclick = () => diagram.rotateSelection(90);
$('btn-flip').onclick = () => diagram.flipSelection();
$('btn-delete').onclick = () => diagram.deleteSelection();
$('btn-fit').onclick = () => diagram.fit();
$('btn-add-subplot').onclick = () => plots.addSubplot();
$('btn-clear-plot').onclick = () => plots.clear();
$('btn-csv').onclick = () => {
  const csv = plots.csv();
  if (!csv) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ csv ], { type: 'text/csv' }));
  a.download = `${state.model.name}.csv`;
  a.click();
};
$('chk-hold').onchange = ev => { plots.hold = ev.target.checked; };
$('lib-search').oninput = buildLibrary;
$('var-search').oninput = renderVarTree;

document.addEventListener('keydown', ev => {
  const inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); simulate(); }
  else if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); $('btn-save').click(); }
  else if (inField) return;
  else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); }
  else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'y') { ev.preventDefault(); redo(); }
});
document.addEventListener('pointerdown', ev => {
  if (!ev.target.closest('#port-menu') && !ev.target.closest('#diagram')) $('port-menu').hidden = true;
});

// Resizable plot area
$('splitter').addEventListener('pointerdown', ev => {
  const bottom = $('bottom'), center = bottom.parentElement;
  const startY = ev.clientY, startH = bottom.offsetHeight;
  const move = e => { bottom.style.height = Math.max(120, Math.min(center.offsetHeight - 160, startH - (e.clientY - startY))) + 'px'; };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); plots.draw(); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
});

boot().catch(e => {
  setStatus('Failed to start: ' + e.message);
  addMessages([ { type: 'error', text: 'Failed to start HopsanCore: ' + e.message + '\nRun "node wasm/build.mjs" and serve the web/ folder over HTTP.' } ], true);
});
