// Diagram menus (HopsanGUI's Edit and View menus), the Find component popup and the undo history.
import { h, $, download } from '../dom.js';
import { storage } from '../store.js';
import { exportHpf, exportSsv } from '../params.js';
import { diagramSvg, diagramPng, printDiagram } from '../export.js';

const VIEW_KEY = 'hopsan-web:view';

/** A popup menu under a button. items(): [{label, key?, checked?, action} | '-'] */
export function menu(button, items) {
  const pop = h('div', { class: 'popup menu', hidden: true });
  document.body.appendChild(pop);
  const close = () => { pop.hidden = true; };
  button.addEventListener('click', ev => {
    ev.stopPropagation();
    if (!pop.hidden) { close(); return; }
    pop.replaceChildren(...items().map(it => (it === '-' ? h('div', { class: 'sep' })
      : h('div', { class: 'item' + (it.disabled ? ' disabled' : ''), onClick: () => { if (it.disabled) return; close(); it.action(); } },
        h('span', null, it.checked != null ? (it.checked ? '✓ ' : ' ') : '', it.label), h('span', { class: 'key' }, it.key || '')))));
    const r = button.getBoundingClientRect();
    Object.assign(pop.style, { left: Math.min(r.left, innerWidth - 260) + 'px', top: r.bottom + 4 + 'px', position: 'fixed' });
    pop.hidden = false;
  });
  document.addEventListener('pointerdown', ev => { if (!pop.contains(ev.target) && ev.target !== button) close(); });
  return { close };
}

export function createMenus({ store, getDiagram, messages, analysis }) {
  const d = () => getDiagram();

  // View options persist in the browser
  try { Object.assign(d().options, JSON.parse(storage.get(VIEW_KEY) || '{}')); } catch { /* ignore */ }
  const setOption = (key, value) => {
    d().options[key] = value;
    storage.set(VIEW_KEY, JSON.stringify(d().options));
    d().render();
  };

  menu($('btn-edit-menu'), () => {
    const n = d().sel.comps.size, inSub = store.model.path.length > 1;
    return [
      { label: 'Copy', key: 'Ctrl+C', disabled: !n, action: () => d().copySelection() },
      { label: 'Cut', key: 'Ctrl+X', disabled: !n, action: () => d().cutSelection() },
      { label: 'Paste', key: 'Ctrl+V', action: () => d().paste() },
      { label: 'Duplicate', key: 'Ctrl+D', disabled: !n, action: () => d().duplicateSelection() },
      '-',
      { label: 'Group into subsystem', key: 'Ctrl+G', disabled: !n, action: () => d().groupSelection() },
      { label: 'Add system port', disabled: !inSub, action: () => d().addSystemPort() },
      { label: 'Add text box', action: () => d().addTextBox() },
      '-',
      { label: 'Align horizontally (to last selected)', disabled: n < 2, action: () => d().align('y') },
      { label: 'Align vertically (to last selected)', disabled: n < 2, action: () => d().align('x') },
      { label: 'Distribute horizontally', disabled: n < 3, action: () => d().distribute('x') },
      { label: 'Distribute vertically', disabled: n < 3, action: () => d().distribute('y') },
      '-',
      { label: 'Find component…', key: 'Ctrl+F', action: find },
      { label: 'Undo history…', action: history },
    ];
  });
  menu($('btn-view-menu'), () => {
    const o = d().options;
    return [
      { label: 'Component names as saved in the model', checked: o.names == null, action: () => setOption('names', null) },
      { label: 'Show all component names', checked: o.names === true, action: () => setOption('names', true) },
      { label: 'Hide all component names', checked: o.names === false, action: () => setOption('names', false) },
      '-',
      { label: 'Signal components', checked: o.signals, action: () => setOption('signals', !o.signals) },
      { label: 'Mark unconnected ports', checked: o.unconnected, action: () => setOption('unconnected', !o.unconnected) },
    ];
  });

  // Export menu (HopsanGUI: Export Model Parameters to HPF/SSV, Export To PNG/PDF, Print Model)
  const name = () => store.model.name || 'model';
  const exporting = async (what, fn) => {
    try { await fn(); } catch (e) { messages.error(`Export ${what} failed: ${e.message}`); }
  };
  menu($('btn-export-menu'), () => [
    { label: 'Parameters as HPF (Hopsan)…', action: () => download(`${name()}.hpf`, exportHpf(store.model, store.ifaces), 'application/xml') },
    { label: 'Parameters as SSV (SSP standard)…', action: () => download(`${name()}.ssv`, exportSsv(store.model, store.ifaces), 'application/xml') },
    '-',
    { label: 'Diagram as PNG image', action: () => exporting('PNG', async () => download(`${name()}.png`, await diagramPng(d()), 'image/png')) },
    { label: 'Diagram as SVG (vector)', action: () => exporting('SVG', async () => download(`${name()}.svg`, await diagramSvg(d()), 'image/svg+xml')) },
    { label: 'Print diagram (or save as PDF)…', action: () => exporting('print', () => printDiagram(d(), name())) },
  ]);

  // Analysis menu (HopsanGUI: Sensitivity Analysis, Optimization, Calculate Losses, Measure Simulation Times)
  menu($('btn-analysis-menu'), () => [
    { label: 'Sensitivity analysis…', action: () => analysis().sensitivity() },
    { label: 'Optimization…', action: () => analysis().optimization() },
    '-',
    { label: 'Energy losses (last simulation)…', disabled: !store.results, action: () => analysis().losses() },
    { label: 'Measure simulation times…', action: () => analysis().measure() },
  ]);

  // ---- Find component (current system level) ----
  const popup = $('find-popup');
  function find() {
    const input = h('input', { class: 'search', placeholder: 'Component name or type…' });
    const list = h('div', { class: 'find-list' });
    const show = () => {
      const q = input.value.trim().toLowerCase();
      const hits = store.model.components().filter(el => !q || `${el.getAttribute('name')} ${el.getAttribute('typename') || ''}`.toLowerCase().includes(q));
      list.replaceChildren(...hits.slice(0, 50).map(el => h('div', { class: 'item', onClick: () => { popup.hidden = true; d().focusOn(el); } },
        h('span', null, el.getAttribute('name')), h('span', { class: 'key' }, el.getAttribute('typename') || el.tagName))));
      if (!hits.length) list.replaceChildren(h('div', { class: 'hint' }, 'No matching components.'));
    };
    input.addEventListener('input', show);
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') list.querySelector('.item')?.click();
      if (ev.key === 'Escape') popup.hidden = true;
    });
    popup.replaceChildren(h('div', { class: 'title' }, 'Find component'), input, list);
    popup.hidden = false;
    show();
    input.focus();
  }

  // ---- Undo history: jump back several steps at once ----
  function history() {
    const steps = store.history();
    popup.replaceChildren(h('div', { class: 'title' }, 'Undo history (most recent first)'),
      ...(steps.length ? steps.slice(0, 30).map((label, i) => h('div', { class: 'item', title: `Undo ${i + 1} step(s)`, onClick: () => { popup.hidden = true; store.undo(i + 1); } },
        h('span', null, label), h('span', { class: 'key' }, `${i + 1}`)))
        : [ h('div', { class: 'hint' }, 'Nothing to undo.') ]));
    popup.hidden = false;
  }
  document.addEventListener('pointerdown', ev => { if (!popup.contains(ev.target)) popup.hidden = true; });

  return { find, history };
}
