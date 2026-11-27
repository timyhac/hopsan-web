// Property panel: the selected component's parameters (with Hopsan help), a connection, or the model.
import { h } from '../dom.js';
import { markdown, renderEquations } from '../markdown.js';
import { appearanceOf } from '../model.js';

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

/** onDelete(): delete the diagram selection; onOpenSubsystem(el) */
export function createProperties({ title, body, store, onDelete, onOpenSubsystem }) {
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
    title.textContent = name;

    const nameInput = h('input', {
      value: name,
      onChange: () => {
        const n = store.edit(() => m.rename(el, nameInput.value));
        nameInput.value = title.textContent = n;
      },
    });
    const nodes = [
      field('Name', nameInput),
      h('div', { class: 'type' }, `${app?.name || type} · ${type}${/^[CQS]$/.test(iface?.cqs) ? ` · ${iface.cqs}-type` : ''}`),
      el.tagName === 'system' && h('button', { onClick: () => onOpenSubsystem(el) }, 'Open subsystem'),
    ];
    if (el.tagName === 'systemport') return nodes;

    // Parameter definitions come from the core; values from the model file when stored there
    const stored = new Map(m.params(el).map(p => [ p.name, p ]));
    const defs = iface ? iface.params : [ ...stored.values() ];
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
    if (app?.help) {
      const help = h('div', { class: 'help' }, 'Loading help…');
      fetch(app.help).then(r => r.ok ? r.text() : '')
        .then(md => { help.innerHTML = markdown(md, app.help.replace(/[^/]*$/, '')); renderEquations(help); })
        .catch(() => help.remove());
      nodes.push(help);
    }
    return nodes;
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
    else if (sel.comps.size === 1) nodes = componentView([ ...sel.comps ][0]);
    else if (sel.comps.size > 1) {
      title.textContent = `${sel.comps.size} components selected`;
      nodes = [ h('p', { class: 'hint' }, 'R rotate · F flip · Del delete · Ctrl+D duplicate') ];
    } else nodes = modelView();
    body.replaceChildren(...[ nodes ].flat(Infinity).filter(Boolean));
  }

  return { render };
}
