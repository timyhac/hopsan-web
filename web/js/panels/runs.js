// Runs tab (like HopsanGUI's data explorer): simulation runs and imported data sets. Overlay runs
// to compare them with the current one in plots, delete runs, import data files.
import { h } from '../dom.js';
import { parseData } from '../importdata.js';

export function createRuns({ el, store, messages }) {
  const fileInput = h('input', { type: 'file', accept: '.csv,.txt,.tsv', multiple: true, hidden: true, onChange: importFiles });

  async function importFiles() {
    const files = [ ...fileInput.files ];
    fileInput.value = '';
    for (const f of files) {
      try {
        const run = parseData(await f.text(), f.name.replace(/\.[^.]*$/, ''));
        store.addImported(run);
        messages.info(`Imported ${run.vars.length} variables (${run.time.length} samples) from ${f.name}.`);
      } catch (e) {
        messages.error(`${f.name}: ${e.message}`);
      }
    }
  }

  function render() {
    const runs = [ ...store.runs ].reverse();
    const row = r => {
      const current = r === store.results;
      const kind = r.imported ? 'imported data' : current ? 'current run' : 'previous run';
      return h('div', { class: 'run' + (current ? ' current' : '') },
        r.imported || current
          ? h('span', { class: 'run-check', title: r.imported ? 'Imported variables are plotted when added from the variable list' : 'Always plotted' }, current ? '●' : '◆')
          : h('input', { type: 'checkbox', checked: store.overlay.has(r.id), title: 'Overlay this run (dashed) in the plots',
            onChange: ev => store.setOverlay(r.id, ev.target.checked) }),
        h('span', { class: 'run-label' }, r.label),
        h('span', { class: 'run-info' }, `${kind} · ${r.vars.length} variables · ${r.time.length} samples · ${r.when.toLocaleTimeString()}`),
        h('button', { class: 'run-x', title: 'Delete', onClick: () => store.removeRun(r.id) }, '×'));
    };
    el.replaceChildren(
      h('div', { class: 'runs-bar' },
        h('button', { onClick: () => fileInput.click() }, 'Import data…'),
        h('span', { class: 'hint' }, 'CSV: Hopsan exports (one variable per row) or columns with time first.'),
        fileInput),
      ...(runs.length ? runs.map(row) : [ h('p', { class: 'hint' }, 'No runs yet. Simulate, or import a data file to compare with.') ]));
  }

  store.on('results', render);
  store.on('runs', render);
  render();
  return { render };
}
