// Logged-variable browser and the port popup in the diagram; both add curves to the plots.
import { h, section } from '../dom.js';
import { displayOf, fmt } from '../plot.js';

export function createVariables({ tree, search, menu, view, store, plots }) {
  const plot = (path, ev) => { if (ev.shiftKey) plots.addSubplot(); plots.add(path); };
  const hint = text => h('p', { class: 'hint' }, text);

  const item = (v, label) => h('div', {
    class: 'var-item' + (v.alias ? ' alias' : ''),
    title: `${v.path}  (${v.quantity || 'value'})\nClick: add to active plot · Shift+click: new subplot`,
    onClick: ev => plot(v.path, ev),
  }, h('span', null, label), h('span', { class: 'unit' }, displayOf(v).unit));

  function render() {
    const res = store.results;
    const imported = store.runs.filter(r => r.imported);
    if (!res && !imported.length) { tree.replaceChildren(hint('Simulate to see variables.')); return; }
    const filter = search.value.trim().toLowerCase();
    const matches = v => !filter || `${v.path} ${v.alias}`.toLowerCase().includes(filter);
    const importedSections = imported.map(r => {
      const vars = r.vars.filter(matches);
      return vars.length && section(`Imported: ${r.label}`, true, vars.map(v => item(v, v.path.slice(r.label.length + 2))));
    });
    if (!res) {
      const nodes = importedSections.filter(Boolean);
      tree.replaceChildren(...(nodes.length ? nodes : [ hint('No matching variables.') ]));
      return;
    }
    const groups = new Map();   // component path -> vars
    for (const v of res.vars.filter(matches)) {
      const comp = v.path.slice(0, v.path.indexOf('#'));
      (groups.get(comp) || groups.set(comp, []).get(comp)).push(v);
    }
    const aliases = res.vars.filter(v => v.alias && matches(v));
    const nodes = [
      aliases.length && section('Aliases', true, aliases.map(v => item(v, v.alias))),
      ...[ ...groups ].sort(([ a ], [ b ]) => a.localeCompare(b)).map(([ comp, vars ]) =>
        section(comp.replaceAll('|', ' › '), !!filter, vars.map(v => item(v, v.path.slice(comp.length + 1).replace('#', '.'))))),
      ...importedSections,
    ].filter(Boolean);
    tree.replaceChildren(...(nodes.length ? nodes : [ hint('No matching variables.') ]));
  }

  /** Popup listing a port's logged variables (with final values). */
  function showPortMenu(comp, port, ev) {
    const res = store.results;
    const prefix = store.model.path.slice(1).map(s => s.getAttribute('name') + '|').join('') + `${comp}#${port}#`;
    const vars = res ? res.vars.filter(v => v.path.startsWith(prefix)) : [];
    const r = view.getBoundingClientRect();
    menu.replaceChildren(
      h('div', { class: 'title' }, `${comp}.${port}`),
      !vars.length && h('div', { class: 'hint' }, res ? 'No logged variables' : 'Simulate first to plot port variables'),
      ...vars.map(v => h('div', { class: 'item', onClick: e => { plot(v.path, e); menu.hidden = true; } },
        h('span', null, 'Plot ' + v.path.slice(prefix.length)),
        h('span', { class: 'unit' }, `${fmt(displayOf(v).f(v.data.at(-1)))} ${displayOf(v).unit}`))),
    );
    menu.style.left = Math.min(ev.clientX - r.left + 8, r.width - 220) + 'px';
    menu.style.top = Math.min(ev.clientY - r.top + 8, r.height - 40 - vars.length * 26) + 'px';
    menu.hidden = false;
  }

  search.addEventListener('input', render);
  store.on('results', render);
  store.on('runs', render);
  return { render, showPortMenu, hideMenu: () => { menu.hidden = true; } };
}
