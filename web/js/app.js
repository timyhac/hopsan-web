// Application bootstrap and wiring: toolbar, tabs, simulation, and the panels.
import { $, h, download } from './dom.js';
import { HopsanModel, appearanceKey } from './model.js';
import { Diagram } from './diagram.js';
import { PlotArea, fmt } from './plot.js';
import { store, storage } from './store.js';
import { SimClient } from './simclient.js';
import { createLibrary } from './panels/library.js';
import { createMessages } from './panels/messages.js';
import { createProperties } from './panels/properties.js';
import { createVariables } from './panels/variables.js';
import { createAnimationBar } from './panels/animationbar.js';
import { createRuns } from './panels/runs.js';
import { createFrequencyDialog } from './panels/frequency.js';
import { loadUnits } from './units.js';
import { createMenus, menu } from './panels/menus.js';
import { createAnalysis } from './panels/analysis.js';
import { importHpf, importSsv } from './params.js';
import { unzip, parseLibraries, appearanceFor, missingLinks, librarySaves, linkedComponent, libraryView, embeddedCopy } from './userlib.js';

const PLOT_KEY = 'hopsan-web:plots';
const DEFAULT_EXAMPLE = 'models/Position Servo.hmf';

const sim = new SimClient();
const plots = new PlotArea($('plots'), { onChange: () => storage.set(PLOT_KEY, JSON.stringify(plots.state())) });
const messages = createMessages({ box: $('messages'), badge: $('msg-count'), reveal: () => showBottomTab('messages') });
const variables = createVariables({ tree: $('var-tree'), search: $('var-search'), menu: $('port-menu'), view: $('view-diagram'), store, plots });
let diagram, properties, menus, library;
const animation = createAnimationBar({ store, sim, getDiagram: () => diagram, messages });

const setStatus = text => { $('status').textContent = $('status').title = text; };
const sourceVisible = () => !$('view-source').hidden;

// ---------------- boot ----------------
async function boot() {
  const [ appearance, examples, core ] = await Promise.all([
    fetch('library/appearance.json').then(r => r.json()),
    fetch('models/index.json').then(r => r.json()),
    sim.boot(),
    loadUnits(),
  ]);
  plots.build();   // redraw legends now that the unit table is loaded
  for (const a of appearance) store.appearance[appearanceKey(a.type, a.subtype)] = a;
  for (const i of core.library) store.ifaces[i.type] = i;
  HopsanModel.coreVersion = core.version;

  diagram = new Diagram($('diagram'), {
    appearance: store.appearance, ifaces: store.ifaces,
    hooks: {
      before: label => store.checkpoint(label), after: () => store.committed(),
      select: sel => properties.render(sel),
      enter: openSubsystem,
      portClick: variables.showPortMenu, hidePopup: variables.hideMenu,
      message: (type, text) => messages.add([ { type, text } ], true),
    },
  });
  properties = createProperties({
    title: $('props-title'), body: $('props'), store,
    onDelete: () => diagram.deleteSelection(),
    onOpenSubsystem: openSubsystem,
    onMakeCopy: makeEditableCopy,
  });
  menus = createMenus({ store, getDiagram: () => diagram, messages, analysis: () => analysis });
  library = createLibrary({
    tree: $('lib-tree'), search: $('lib-search'), store,
    onAdd: (type, name, subtype) => {
      const r = $('diagram').getBoundingClientRect();
      diagram.addComponent(type, name, r.left + r.width / 2, r.top + r.height / 2, subtype);
      document.body.classList.remove('show-library');
    },
  });
  // User libraries loaded in earlier visits, before the autosaved model so its library subsystems resolve
  for (const pkg of await librarySaves.all()) await addLibrary(pkg.name, pkg.files, { save: false, quiet: true });
  library.render();
  $('sel-example').append(...examples.map(ex => h('option', { value: ex.file, title: ex.description }, ex.name)));
  setStatus(`HopsanCore ${core.version} (WebAssembly) · ${core.library.length} components`);

  const saved = store.saved();
  if (saved) store.open(withReservedNamesFixed(saved), { keepPlots: true });
  else await loadExample(DEFAULT_EXAMPLE);
  try { plots.setState(JSON.parse(storage.get(PLOT_KEY) || '[]')); } catch { /* ignore corrupt plot state */ }
}

// ---------------- reacting to model changes ----------------
store.on('model', ({ fit, opened, keepPlots }) => {
  if (opened && !keepPlots) plots.clear();
  if (opened) warnMissingLibraries();
  renderLibraryBanner();   // before fitting: it takes room from the diagram
  diagram.setModel(store.model, { fit });
  renderSimSettings();
  renderBreadcrumb();
  if (sourceVisible()) $('source').value = store.model.serialize();
});
store.on('edited', () => {
  diagram.render();
  renderBreadcrumb();
  if (sourceVisible()) $('source').value = store.model.serialize();
});
// Plots show the current run plus any runs overlaid from the Runs tab
const showRuns = () => plots.setRuns(store.runs, store.results?.id, store.overlay);
store.on('results', showRuns);
store.on('runs', showRuns);
createRuns({ el: $('runs'), store, messages });
const frequency = createFrequencyDialog({ el: $('freq-popup'), store, plots, messages });
const analysis = createAnalysis({ el: $('analysis-dialog'), store, sim, plots, messages, getDiagram: () => diagram, setStatus });

function renderBreadcrumb() {
  const path = store.model.path;
  const last = path.length - 1;
  $('breadcrumb').replaceChildren(...(last < 1 ? [] : path.flatMap((sys, i) => [
    i ? ' › ' : '',
    i === last ? h('span', null, sys.getAttribute('name'))
      : h('a', { onClick: () => store.navigate(m => m.goUp(i)) }, sys.getAttribute('name')),
  ])));
}

// ---------------- opening models ----------------
/** Parse .hmf text, renaming components that use names HopsanCore reserves (e.g. "Time"). */
const parseModel = xml => withReservedNamesFixed(new HopsanModel(xml));
function withReservedNamesFixed(model) {
  const renamed = model.fixReservedNames();
  if (renamed.length) {
    const list = renamed.map(r => `"${r.from}" to "${r.to}"`).join(', ');
    messages.add([ { type: 'warning', text: `Renamed ${list}: HopsanCore reserves these names, so they would break the model's connections.` } ]);
  }
  return model;
}

async function loadExample(file) {
  const model = parseModel(await fetch(file).then(r => r.text()));
  await sim.addFiles(await sidecarFiles(model, file.replace(/[^/]*$/, '')));
  store.open(model, { fileName: file.split('/').pop() });
  messages.add([ { type: 'info', text: `Opened example "${model.name}"` } ], true);
}

/** Data files (CSV tables, scripts) that a model references by parameter value, fetched from baseUrl. */
async function sidecarFiles(model, baseUrl) {
  const names = new Set([ ...model.doc.querySelectorAll('parameter') ]
    .map(p => p.getAttribute('value') || '').filter(v => /^[\w .&-]+\.(csv|txt|dat|tsv)$/i.test(v)));
  const files = await Promise.all([ ...names ].map(async name => {
    const r = await fetch(baseUrl + encodeURIComponent(name)).catch(() => null);
    return r?.ok ? { name, data: await r.arrayBuffer() } : null;
  }));
  return files.filter(Boolean);
}

async function openFiles(files) {
  // Libraries first, so a model opened with them finds its library subsystems
  for (const f of files.filter(f => /\.zip$/i.test(f.name))) await loadLibraryZip(f);
  files = files.filter(f => !/\.zip$/i.test(f.name));
  const hmf = files.find(f => /\.(hmf|xml)$/i.test(f.name));
  const paramFiles = files.filter(f => /\.(hpf|ssv)$/i.test(f.name));
  const data = files.filter(f => f !== hmf && !paramFiles.includes(f));
  if (hmf) await openModelFile(hmf);
  // Parameter sets (HPF/SSV) apply to the open model, as one undoable step each
  for (const f of paramFiles) {
    try {
      const text = await f.text();
      const { updated, warnings } = store.edit(m => (/\.hpf$/i.test(f.name) ? importHpf(m, text, store.ifaces) : importSsv(m, text, store.ifaces)), `Load parameters from ${f.name}`);
      messages.add([ { type: 'info', text: `${f.name}: updated ${updated} parameter${updated === 1 ? '' : 's'}.` },
        ...warnings.map(w => ({ type: 'warning', text: `${f.name}: ${w}` })) ], warnings.length > 0);
      properties.render();
    } catch (e) {
      messages.error(`${f.name}: ${e.message}`);
    }
  }
  if (data.length) {
    await sim.addFiles(await Promise.all(data.map(async f => ({ name: f.name, data: await f.arrayBuffer() }))));
    messages.info(`Made ${data.map(f => f.name).join(', ')} available to the model.`);
  }
}
async function openModelFile(hmf) {
  try {
    store.open(parseModel(await hmf.text()), { fileName: hmf.name });
    messages.info(`Opened ${hmf.name}`);
  } catch (e) {
    messages.error(`${hmf.name}: ${e.message}`);
  }
}

// ---------------- user libraries (HopsanGUI "Load Library"; see userlib.js) ----------------
const libraries = new Map();   // package name (zip or folder) -> {libraries, files}

/** Load a library package: files is Map(path -> Uint8Array). Replaces a package of the same name. */
async function addLibrary(name, files, { save = true, quiet = false } = {}) {
  const { libraries: libs, warnings } = parseLibraries(files);
  const comps = libs.flatMap(l => l.components);
  const notes = warnings.map(text => ({ type: 'warning', text: `${name}: ${text}` }));
  if (!comps.length) {
    messages.add([ { type: 'error', text: `${name}: no library subsystems found. A library has a <hopsancomponentlibrary> file listing subsystem appearance files (.xml with an hmffile).` }, ...notes ], true);
    return false;
  }
  if (libraries.has(name)) removeLibrary(name, { quiet: true });
  for (const c of comps) {
    const key = appearanceKey('Subsystem', c.subtype);
    if (store.appearance[key]?.linked) notes.push({ type: 'warning', text: `${c.subtype} is also in "${store.appearance[key].linked.library}"; using the one from "${c.library}".` });
    store.appearance[key] = appearanceFor(c);
  }
  // The engine reads the library's models from its file system, with the package's folder layout
  await sim.addFiles([ ...files ].filter(([ p ]) => /\.hmf$/i.test(p)).map(([ p, d ]) => ({ name: p, data: d.slice().buffer })));
  libraries.set(name, { libraries: libs, files });
  const saved = save ? await librarySaves.put({ name, files }) : true;
  if (!quiet || notes.length) {
    messages.add([
      !quiet && { type: 'info', text: `Loaded ${libs.map(l => `"${l.name}" (${l.components.length})`).join(', ')} from ${name}.` },
      !saved && { type: 'warning', text: `${name}: couldn't save the library in this browser; load it again next visit.` },
      ...notes,
    ].filter(Boolean), notes.length > 0);
  }
  refreshLibraries();
  return true;
}
function removeLibrary(name, { quiet = false } = {}) {
  const pkg = libraries.get(name);
  if (!pkg) return;
  for (const c of pkg.libraries.flatMap(l => l.components)) {
    const key = appearanceKey('Subsystem', c.subtype);
    if (store.appearance[key]?.linked === c) delete store.appearance[key];
  }
  sim.removeFiles([ ...pkg.files.keys() ]);
  // Looking inside one of its subsystems: back out to the model
  const at = store.model?.path.findIndex(e => pkg.libraries.some(l => l.components.includes(e.__library))) ?? -1;
  if (at > 0) store.navigate(m => m.goUp(at - 1));
  libraries.delete(name);
  librarySaves.remove(name);
  if (!quiet) { messages.info(`Unloaded ${name}.`); refreshLibraries(); }
}
function refreshLibraries() {
  if (!diagram || !store.model) return;   // boot loads saved libraries before a model is open
  library.render();
  diagram.render();
  properties.render();
}
async function loadLibraryZip(file) {
  try {
    await addLibrary(file.name, await unzip(await file.arrayBuffer()));
  } catch (e) {
    messages.error(`${file.name}: ${e.message}`);
  }
}
/** A library picked as a folder: paths from the folder (webkitRelativePath) */
async function loadLibraryFolder(files) {
  if (!files.length) return;
  const name = (files[0].webkitRelativePath || files[0].name).split('/')[0];
  const map = new Map(await Promise.all(files.map(async f => [ f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer()) ])));
  await addLibrary(name, map);
}
/** Open a subsystem; a library subsystem opens read-only, from its library (as HopsanGUI) */
function openSubsystem(el) {
  const lib = linkedComponent(store.appearance, el);
  if (lib) store.navigate(m => m.enter(libraryView(m, lib, el)));
  else if (el.hasAttribute('external_path')) messages.add([ { type: 'warning', text: `${el.getAttribute('name')} is linked to ${el.getAttribute('external_path')}. Load the library it comes from to open it.` } ], true);
  else store.navigate(m => m.enter(el));
}
/** HopsanGUI's "Load As Internal System": put an editable copy of a library subsystem in the model */
function makeEditableCopy(instance) {
  const lib = linkedComponent(store.appearance, instance);
  if (!lib) return;
  let copy;
  store.edit(m => {
    copy = embeddedCopy(m, lib, instance);
    instance.replaceWith(copy);
    // Looking at it: keep looking, now at the editable copy
    const at = m.path.findIndex(e => e.__instance === instance);
    if (at > 0) { m.path.length = at; m.enter(copy); }
  }, 'Make editable copy');
  store.emit('model', { fit: false });
  const nested = [ ...copy.querySelectorAll('system') ].filter(s => linkedComponent(store.appearance, s)).length;
  messages.info(`${copy.getAttribute('name')} is now an editable copy in this model. It no longer follows "${lib.library}"${nested ? `; the ${nested} library subsystem${nested > 1 ? 's' : ''} inside it still do` : ''}.`);
}
function renderLibraryBanner() {
  const view = store.model.libraryView;
  $('library-banner').hidden = !view;
  if (view) {
    $('library-banner').replaceChildren(
      h('span', null, `Library subsystem "${view.getAttribute('name')}" from "${view.__library.library}" (read-only)`),
      h('button', { onClick: () => makeEditableCopy(view.__instance) }, 'Make editable copy'));
  }
}
function warnMissingLibraries() {
  const missing = missingLinks(store.model, store.appearance);
  if (!missing.length) return;
  messages.add([ { type: 'warning', text: `This model uses library subsystems that aren't loaded: ${missing.map(m => `${m.name} (${m.subtype || m.path})`).join(', ')}. Load their library (Libraries ▾ in the component library) to see and simulate them.` } ], true);
}

// ---------------- simulation ----------------
const SIM_FIELDS = { 'in-start': 'start', 'in-stop': 'stop', 'in-step': 'timestep', 'in-samples': 'samples' };

function renderSimSettings() {
  const s = store.model.simTime;
  for (const [ id, key ] of Object.entries(SIM_FIELDS)) $(id).value = s[key];
}
for (const [ id, key ] of Object.entries(SIM_FIELDS)) {
  $(id).addEventListener('change', ev => {
    const v = ev.target.value.trim();
    const ok = v !== '' && isFinite(Number(v)) && (key === 'start' || Number(v) > 0);
    ev.target.classList.toggle('invalid', !ok);
    if (ok) store.edit(m => m.setSimTime({ [key]: v }));
  });
}

function setRunning(running) {
  $('btn-sim').disabled = running;
  $('btn-abort').hidden = !running;
  document.querySelector('.progress').hidden = !running;
  $('progress-bar').style.width = '0';
}

async function simulate() {
  if ($('btn-sim').disabled) return;
  const s = store.model.simTime;
  const opts = { startTime: +s.start, stopTime: +s.stop, timestep: +s.timestep, logSamples: Math.round(+s.samples) };
  if (!(opts.stopTime > opts.startTime) || !(opts.timestep > 0)) {
    messages.error('Stop time must be greater than start time, and the time step must be positive.');
    return;
  }
  setRunning(true);
  setStatus('Simulating…');
  try {
    const result = await sim.simulate(store.engineXml(), opts, p => { $('progress-bar').style.width = (p * 100).toFixed(1) + '%'; });
    messages.add([ { type: 'sep', text: `Simulation of "${store.model.name}" — ${new Date().toLocaleTimeString()}` }, ...result.messages ],
      !result.ok || result.messages.some(m => m.type === 'error' || m.type === 'fatal'));
    if (result.vars?.length && result.time.length) {
      result.byPath = new Map(result.vars.map(v => [ v.path, v ]));
      store.setResults(result);
      if (plots.subplots.every(s => s.kind === 'time' && !s.curves.length)) autoPlot(result);
    }
    setStatus(result.ok
      ? `Simulated ${fmt(opts.stopTime - opts.startTime)} s in ${result.elapsed.toFixed(2)} s · ${result.vars.length} variables`
      : `Simulation ${result.aborted ? 'aborted' : 'failed'} (${result.stage || 'simulate'}) — see Messages`);
  } catch (e) {
    if (e.aborted) messages.add([ { type: 'warning', text: 'Simulation aborted by user.' } ], true);
    else messages.error(e.message);
    setStatus('Simulation stopped');
  } finally {
    setRunning(false);
  }
}

/** First simulation of a model: plot its aliases, else its top-level sensor outputs, else a common quantity. */
function autoPlot(res) {
  const sensors = new Set(store.model.components(store.model.root)
    .filter(el => /Sensor|Transducer/.test(el.getAttribute('typename'))).map(el => el.getAttribute('name')));
  let pick = res.vars.filter(v => v.alias);
  if (!pick.length) pick = res.vars.filter(v => sensors.has(v.path.split('#')[0]) && v.path.endsWith('#out#Value'));
  for (const q of [ 'Position', 'Pressure', 'Angle', 'Velocity', 'Value' ]) {
    if (pick.length) break;
    pick = res.vars.filter(v => v.path.endsWith('#' + q) && !v.path.includes('|'));
  }
  pick.slice(0, 4).forEach(v => plots.add(v.path, 0));
}

// ---------------- tabs ----------------
function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $('view-diagram').hidden = name !== 'diagram';
  $('view-source').hidden = name !== 'source';
  if (name === 'source') $('source').value = store.model.serialize();
  if (name === 'diagram') diagram.applyView();
}
function showBottomTab(name) {
  document.querySelectorAll('[data-btab]').forEach(b => b.classList.toggle('active', b.dataset.btab === name));
  for (const view of [ 'plot', 'runs', 'messages' ]) $('bview-' + view).hidden = name !== view;
  if (name === 'messages') messages.markRead();
  if (name === 'plot') plots.draw();
}
document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.querySelectorAll('[data-btab]').forEach(b => b.addEventListener('click', () => showBottomTab(b.dataset.btab)));

// ---------------- toolbar & buttons ----------------
const save = () => download(store.fileName.endsWith('.hmf') ? store.fileName : `${store.model.name}.hmf`, store.model.serialize(), 'application/xml');
const actions = {
  'btn-new': () => { if (confirm('Start a new empty model? The current model will be replaced. Save it first if you want to keep it.')) store.open(HopsanModel.empty(), { fileName: 'model.hmf' }); },
  'btn-open': () => $('file-open').click(),
  'btn-save': save,
  'btn-sim': simulate,
  'btn-abort': () => sim.abort(),
  'btn-undo': () => store.undo(),
  'btn-redo': () => store.redo(),
  'btn-rotate': () => diagram.rotateSelection(90),
  'btn-flip': () => diagram.flipSelection(),
  'btn-delete': () => diagram.deleteSelection(),
  'btn-fit': () => diagram.fit(),
  'btn-animate': () => (animation.active ? animation.stop() : animation.start()),
  'btn-add-subplot': () => plots.addSubplot(),
  'btn-clear-plot': () => plots.clear(),
  'btn-freq': () => frequency.open(),
  'btn-png': async () => download(`${store.model.name}-plots.png`, await plots.png(), 'image/png'),
  'btn-csv': () => { const csv = plots.csv(); if (csv) download(`${store.model.name}.csv`, csv, 'text/csv'); },
  'btn-apply-source': () => {
    try {
      store.replace(parseModel($('source').value));
      messages.info('Applied edited model source.');
      showTab('diagram');
    } catch (e) {
      messages.error(e.message);
    }
  },
};
for (const [ id, fn ] of Object.entries(actions)) $(id).addEventListener('click', fn);

// Narrow screens: the library and properties panels are slide-out drawers
const toggleDrawer = (show, hide) => () => {
  document.body.classList.toggle(show);
  document.body.classList.remove(hide);
};
$('btn-show-library').addEventListener('click', toggleDrawer('show-library', 'show-props'));
$('btn-show-props').addEventListener('click', toggleDrawer('show-props', 'show-library'));
$('drawer-backdrop').addEventListener('click', () => document.body.classList.remove('show-library', 'show-props'));

menu($('btn-libraries'), () => [
  { label: 'Load library (.zip)…', action: () => $('lib-open').click() },
  { label: 'Load library folder…', action: () => $('lib-open-folder').click() },
  ...(libraries.size ? [ '-', ...[ ...libraries.keys() ].map(name => ({ label: `Unload ${name}`, action: () => removeLibrary(name) })) ] : []),
]);
$('lib-open').addEventListener('change', ev => {
  const files = [ ...ev.target.files ];
  ev.target.value = '';
  (async () => { for (const f of files) await loadLibraryZip(f); })();
});
$('lib-open-folder').addEventListener('change', ev => {
  const files = [ ...ev.target.files ];
  ev.target.value = '';
  loadLibraryFolder(files).catch(e => messages.error(e.message));
});

$('file-open').multiple = true;
$('file-open').addEventListener('change', ev => {
  const files = [ ...ev.target.files ];
  ev.target.value = '';
  openFiles(files);
});
$('sel-example').addEventListener('change', ev => {
  const file = ev.target.value;
  ev.target.value = '';
  if (file) loadExample(file).catch(e => messages.error(e.message));
});
$('chk-hold').addEventListener('change', ev => { store.keepPrevious = ev.target.checked; });

document.addEventListener('keydown', ev => {
  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key === 'Enter') { ev.preventDefault(); simulate(); }
  else if (mod && ev.key === 'f' && menus) { ev.preventDefault(); menus.find(); }
  else if (mod && ev.key === 's') { ev.preventDefault(); save(); }
  else if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
  else if (mod && ev.key === 'z') { ev.preventDefault(); ev.shiftKey ? store.redo() : store.undo(); }
  else if (mod && ev.key === 'y') { ev.preventDefault(); store.redo(); }
});
document.addEventListener('pointerdown', ev => {
  if (!ev.target.closest('#port-menu') && !ev.target.closest('#diagram')) variables.hideMenu();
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
  messages.error(`Failed to start HopsanCore: ${e.message}\nRun "node wasm/build.mjs" and serve the web/ folder over HTTP.`);
});
