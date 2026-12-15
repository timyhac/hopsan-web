// Property panel: the selected component's parameters (with Hopsan help), a connection, or the model.
import { h } from '../dom.js';
import { markdown, renderEquations } from '../markdown.js';
import { appearanceOf } from '../model.js';
import * as editing from '../editing.js';
import { linkedComponent } from '../userlib.js';

const SHORTCUTS = [
  [ 'Add', 'drag from the library (or double-click it)' ], [ 'Connect', 'drag from a port to another port' ],
  [ 'Pan / zoom', 'drag background · mouse wheel' ], [ 'Select box', 'Shift + drag' ],
  [ 'R / Shift+R', 'rotate' ], [ 'F', 'flip' ], [ 'Del', 'delete' ], [ 'Ctrl+D', 'duplicate' ],
  [ 'Ctrl+Z / Y', 'undo / redo' ], [ 'Home', 'zoom to fit' ], [ 'Ctrl+Enter', 'simulate' ],
  [ 'Port click', 'plot its variables (after simulating)' ],
];
const PARAM_GROUPS = [ 'Parameters', 'Input variables', 'Start values' ];
const groupOf = name => !name.includes('#') ? 0 : name.endsWith('#Value') ? 1 : 2;
const validValue = (type, v) => type !== 'double' || v === '' || isFinite(Number(v)) || /^[A-Za-z_][\w.]*$/.test(v);

/** onDelete(): delete the diagram selection; onOpenSubsystem(el); onMakeCopy(el): editable copy of a library subsystem */
export function createProperties({ title, body, store, onDelete, onOpenSubsystem, onMakeCopy }) {
  let current = { comps: new Set(), conn: null };

  const field = (label, control) => h('div', { class: 'field' }, h('span', null, label), control);

  /** Parameter row: label, value input (committed on change), unit */
  function paramRow({ label, value, unit, desc, type, connected, commit }) {
    const input = h('input', {
      value: connected ? 'connected' : value, disabled: connected,
      title: connected ? 'Driven by the connected signal' : null,
      onKeyDown: ev => { if (ev.key === 'Enter') input.blur(); },
      onChange: () => {
        const v = input.value.trim();
        const ok = validValue(type, v);
        input.classList.toggle('invalid', !ok);
        input.title = ok ? '' : 'Enter a number or a system parameter name';
        if (ok) store.edit(() => commit(v));
      },
    });
    return h('div', { class: 'prow' + (connected ? ' connected' : '') },
      h('label', { title: desc || label }, label), input, h('span', { class: 'unit', title: unit }, unit));
  }

  function connectionView(conn) {
    const { a, b } = store.model.connEnds(conn);
    title.textContent = 'Connection';
    return [
      h('p', null, `${a.comp}.`, h('b', null, a.port), ' ↔ ', `${b.comp}.`, h('b', null, b.port)),
      h('button', { onClick: onDelete }, 'Delete connection'),
    ];
  }

  function componentView(el) {
    const m = store.model;
    const name = el.getAttribute('name');
    const type = el.tagName === 'system' ? 'Subsystem' : el.getAttribute('typename');
    const iface = store.ifaces[type], app = appearanceOf(store.appearance, el);
    const lib = linkedComponent(store.appearance, el), external = el.getAttribute('external_path');
    title.textContent = name;

    const nameInput = h('input', {
      value: name,
      onChange: () => {
        const n = store.edit(() => (el.tagName === 'systemport' ? editing.renameSystemPort(m, el, nameInput.value) : m.rename(el, nameInput.value)), 'Rename');
        nameInput.value = title.textContent = n;
      },
    });
    const nodes = [
      field('Name', nameInput),
      h('div', { class: 'type' }, `${app?.name || type} · ${type}${/^[CQS]$/.test(iface?.cqs) ? ` · ${iface.cqs}-type` : ''}`),
      el.tagName === 'system' && (lib || !external) && h('button', { 'data-keep': '', onClick: () => onOpenSubsystem(el) }, lib ? 'Open (read-only)' : 'Open subsystem'),
      lib && !m.libraryView && h('button', { 'data-keep': '', title: 'Copy its contents into this model, to edit them. The copy no longer follows the library.', onClick: () => onMakeCopy(el) }, 'Make editable copy'),
      // Linked subsystems (HopsanGUI library subsystems): contents come from the library, parameters from here
      lib && h('p', { class: 'hint' }, `From the library "${lib.library}" (${lib.hmf}). Its contents are read from the library; set its parameters here.`),
      !lib && external && h('p', { class: 'hint warn' }, `Linked to ${external}${el.getAttribute('subtypename') ? ` (${el.getAttribute('subtypename')})` : ''}. Load the library it comes from to simulate it.`),
    ];
    if (el.tagName === 'systemport') return nodes;

    // Parameter definitions come from the core; values from the model file when stored there
    const stored = new Map(m.params(el).map(p => [ p.name, p ]));
    const defs = lib ? lib.params : iface ? iface.params : [ ...stored.values() ];
    PARAM_GROUPS.forEach((group, g) => {
      const list = defs.filter(d => groupOf(d.name) === g);
      if (!list.length) return;
      nodes.push(h('h4', null, group), list.map(d => paramRow({
        label: g === 0 ? d.name : d.name.replace('#Value', '').replace('#', ' · '),
        value: stored.get(d.name)?.value ?? d.value, unit: d.unit, desc: d.description, type: d.type,
        connected: g === 1 && m.isConnected(name, d.name.replace('#Value', '')),
        commit: v => m.setParam(el, d.name, v, { unit: d.unit, type: d.type }),
      })));
    });
    if (el.tagName === 'component') nodes.push(portPositions(el, app, iface));
    if (app?.help) {
      const help = h('div', { class: 'help' }, 'Loading help…');
      fetch(app.help).then(r => r.ok ? r.text() : '')
        .then(md => { help.innerHTML = markdown(md, app.help.replace(/[^/]*$/, '')); renderEquations(help); })
        .catch(() => help.remove());
      nodes.push(help);
    }
    return nodes;
  }

  /** Port positions on the icon (HopsanGUI's Move Ports): x, y as fractions of the icon, angle in degrees */
  function portPositions(el, app, iface) {
    const own = editing.portOverrides(el);
    const names = iface ? iface.ports.map(p => p.name) : Object.keys(app?.ports || {});
    const box = h('details', { class: 'ports-section' }, h('summary', null, 'Port positions'),
      h('div', { class: 'prow head' }, h('span', null, 'port'), h('span', null, 'x · y · angle'), h('span')),
      names.map(name => {
        const p = own[name] || app?.ports?.[name] || { x: 0.5, y: 0, a: 270 };
        const inputs = [ p.x, p.y, p.a ].map(v => h('input', { value: String(+(+v).toFixed(4)), class: 'port-num' }));
        const commit = () => {
          const [ x, y, a ] = inputs.map(i => parseFloat(i.value));
          if (![ x, y, a ].every(Number.isFinite)) return;
          store.edit(() => editing.setPortOverride(store.model, el, name, { x, y, a }), 'Move port');
        };
        for (const i of inputs) i.addEventListener('change', commit);
        return h('div', { class: 'prow port-row' + (own[name] ? ' moved' : '') }, h('label', null, name), h('span', { class: 'port-inputs' }, inputs), h('span'));
      }));
    return box;
  }

  function textBoxView(el) {
    const t = editing.textBox(el);
    title.textContent = 'Text box';
    const update = (props, label = 'Edit text box') => store.edit(() => editing.setTextBox(el, props), label);
    return [
      field('Text', h('textarea', { rows: 5, value: t.text, onChange: ev => update({ text: ev.target.value }) })),
      field('Text colour', h('input', { type: 'color', value: t.color.length === 7 ? t.color : '#333333', onChange: ev => update({ color: ev.target.value }) })),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: t.border, onChange: ev => update({ border: ev.target.checked }) }), ' Border'),
    ];
  }

  function modelView() {
    const m = store.model;
    title.textContent = m.path.length > 1 ? m.system.getAttribute('name') : 'Model';
    const addParam = () => {
      const name = prompt('Parameter name (letters, digits, _):');
      if (!name || !/^[A-Za-z_]\w*$/.test(name)) return;
      store.edit(() => m.setParam(m.system, name, '0'));
      render();
    };
    const params = m.systemParams();
    return [
      field('Model name', h('input', { value: m.name, onChange: ev => store.edit(() => { m.name = ev.target.value.trim() || 'Untitled'; }) })),
      field('Description', h('textarea', { rows: 4, value: m.description, onChange: ev => store.edit(() => { m.description = ev.target.value; }) })),
      h('h4', null, 'System parameters'),
      !params.length && h('p', { class: 'hint' }, 'None. Component parameters can refer to system parameters by name.'),
      params.map(p => paramRow({ label: p.name, value: p.value, unit: p.unit, desc: p.name, type: p.type, commit: v => m.setParam(m.system, p.name, v) })),
      h('button', { style: { marginTop: '6px' }, onClick: addParam }, '+ Add system parameter'),
      h('h4', null, 'Editing'),
      h('div', { class: 'kbd' }, SHORTCUTS.map(([ k, v ]) => h('div', null, h('b', null, k), v))),
    ];
  }

  function render(sel = current) {
    current = sel;
    let nodes;
    if (sel.conn) nodes = connectionView(sel.conn);
    else if (sel.comps.size === 1) {
      const el = [ ...sel.comps ][0];
      nodes = el.tagName === 'textboxwidget' ? textBoxView(el) : componentView(el);
    }
    else if (sel.comps.size > 1) {
      title.textContent = `${sel.comps.size} components selected`;
      nodes = [ h('p', { class: 'hint' }, 'R rotate · F flip · Del delete · Ctrl+D duplicate') ];
    } else nodes = modelView();
    body.replaceChildren(...[ nodes ].flat(Infinity).filter(Boolean));
    // Inside a library subsystem everything is read-only, except opening subsystems further in
    const view = store.model.libraryView;
    if (view) {
      for (const c of body.querySelectorAll('input, textarea, select, button:not([data-keep])')) c.disabled = true;
      body.prepend(h('p', { class: 'hint' }, `Read-only: part of the library subsystem "${view.getAttribute('name')}" (${view.__library.library}).`));
    }
  }

  return { render };
}
