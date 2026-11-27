// Frequency analysis dialog (HopsanGUI plot window: Bode diagram / Nyquist plot of output vs input).
import { h } from '../dom.js';

export function createFrequencyDialog({ el, store, plots, messages }) {
  function open() {
    const res = store.results;
    if (!res) { messages.error('Simulate first: the frequency analysis uses the current results.'); return; }
    const paths = res.vars.map(v => v.path).sort();
    const active = plots.subplots[plots.active];
    const curves = active?.kind === 'time' ? active.curves.filter(p => res.byPath.has(p)) : [];
    const select = def => {
      const s = h('select', null, paths.map(p => h('option', { value: p, selected: p === def }, (res.byPath.get(p).alias || p).replaceAll('#', '.'))));
      return s;
    };
    const input = select(curves[0] ?? paths[0]), output = select(curves[1] ?? curves[0] ?? paths[0]);
    const fmax = h('input', { class: 'num', value: '0', title: '0: all frequencies' });
    const go = kind => {
      plots.addFrequencyPlot(kind, input.value, output.value, Math.max(0, parseFloat(fmax.value) || 0));
      el.hidden = true;
    };
    el.replaceChildren(
      h('div', { class: 'title' }, 'Frequency analysis: FFT(output) / FFT(input)'),
      h('label', { class: 'frow' }, h('span', null, 'Input'), input),
      h('label', { class: 'frow' }, h('span', null, 'Output'), output),
      h('label', { class: 'frow' }, h('span', null, 'Max frequency [Hz]'), fmax),
      h('div', { class: 'frow buttons' },
        h('button', { class: 'primary', onClick: () => go('bode') }, 'Bode diagram'),
        h('button', { onClick: () => go('nyquist') }, 'Nyquist plot'),
        h('button', { onClick: () => { el.hidden = true; } }, 'Cancel')));
    el.hidden = false;
  }
  return { open };
}
