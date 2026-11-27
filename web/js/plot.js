// Canvas plotting of logged Hopsan variables.
//  - time plots: stacked subplots sharing a time axis; the current run is drawn solid, other runs
//    chosen in the Runs tab dashed (HopsanGUI "generations"), imported data solid
//  - frequency analysis as in HopsanGUI (createBodeVariables): Bode diagram (gain dB, phase deg)
//    and Nyquist plot of FFT(output)/FFT(input)
//  - display units from Hopsan's unit table (units.js), PNG export
import { displayOf, unitsFor, setUnit, onUnitsChanged } from './units.js';
export { displayOf };

const COLORS = [ '#2463c9', '#d1452f', '#2f8a3f', '#8a4fc0', '#d08a12', '#138a8a', '#c2417a', '#5a6270' ];
const M = { l: 62, r: 14, t: 8, b: 24 };

export class PlotArea {
  constructor(container, { onChange } = {}) {
    this.el = container;
    this.onChange = onChange || (() => {});
    this.subplots = [ { kind: 'time', curves: [] } ];
    this.active = 0;
    this.runs = [];            // [{id, label, time, byPath, imported}]
    this.current = null;       // the latest simulation run
    this.overlay = new Set();  // ids of other runs to draw dashed
    this.xRange = null;        // shared time-axis zoom
    this.hover = null;         // {sp, x}
    new ResizeObserver(() => this.draw()).observe(container);
    onUnitsChanged(() => this.build());
    this.build();
  }

  /** runs: all result sets; currentId: latest simulation; overlay: ids drawn dashed */
  setRuns(runs, currentId, overlay = this.overlay) {
    this.runs = runs;
    this.current = runs.find(r => r.id === currentId) || null;
    this.overlay = overlay;
    this.xRange = null;
    this.build();
  }
  /** Back-compat: a single result set */
  setResults(res) { this.setRuns(res?.time?.length ? [ { id: 0, label: 'Run', ...res } ] : [], 0); }
  get results() { return this.current; }

  state() { return this.subplots.map(s => ({ ...s })); }
  setState(st) {
    // Older saved state: an array of curve lists
    const list = (st?.length ? st : [ { kind: 'time', curves: [] } ]).map(s => (Array.isArray(s) ? { kind: 'time', curves: s } : { ...s }));
    this.subplots = list.map(s => (s.kind === 'time' ? { ...s, curves: [ ...(s.curves || []) ] } : s));
    this.active = 0;
    this.build();
  }

  add(path, index = this.active) {
    let sp = this.subplots[index];
    if (!sp || sp.kind !== 'time') { sp = this.subplots.find(s => s.kind === 'time') || this.addSubplot(false); }
    if (!sp.curves.includes(path)) sp.curves.push(path);
    this.changed();
  }
  remove(index, path) {
    const sp = this.subplots[index];
    if (sp.kind === 'time') sp.curves = sp.curves.filter(p => p !== path);
    if (sp.kind !== 'time' || (!sp.curves.length && this.subplots.length > 1)) {
      this.subplots.splice(index, 1);
      if (!this.subplots.length) this.subplots.push({ kind: 'time', curves: [] });
      this.active = Math.min(this.active, this.subplots.length - 1);
    }
    this.changed();
  }
  addSubplot(notify = true) {
    const sp = { kind: 'time', curves: [] };
    this.subplots.push(sp);
    this.active = this.subplots.length - 1;
    if (notify) this.changed();
    return sp;
  }
  /** Frequency analysis of output relative to input: kind 'bode' or 'nyquist' */
  addFrequencyPlot(kind, input, output, fmax = 0) {
    this.subplots.push({ kind, input, output, fmax });
    this.active = this.subplots.length - 1;
    this.changed();
  }
  clear() {
    this.subplots = [ { kind: 'time', curves: [] } ];
    this.active = 0;
    this.changed();
  }
  changed() { this.build(); this.onChange(); }

  /** Variables of a path in the runs: current run solid, overlaid runs dashed, imported data solid */
  traces(path) {
    const out = [];
    if (this.current?.byPath.has(path)) out.push({ run: this.current, v: this.current.byPath.get(path), dashed: false });
    for (const r of this.runs) {
      if (r === this.current || !r.byPath.has(path)) continue;
      if (r.imported) out.push({ run: r, v: r.byPath.get(path), dashed: false });
      else if (this.overlay.has(r.id)) out.push({ run: r, v: r.byPath.get(path), dashed: true });
    }
    return out;
  }
  variable(path) { return this.traces(path)[0]?.v || null; }

  csv() {
    if (!this.current) return null;
    const paths = [ ...new Set(this.subplots.filter(s => s.kind === 'time').flatMap(s => s.curves)) ];
    const vars = paths.map(p => this.current.byPath.get(p)).filter(Boolean);
    const rows = [ [ 'time [s]', ...vars.map(v => `${v.path} [${displayOf(v).unit}]`) ].join(',') ];
    const t = this.current.time;
    for (let i = 0; i < t.length; i++) rows.push([ t[i], ...vars.map(v => displayOf(v).f(v.data[i])) ].join(','));
    return rows.join('\n');
  }

  // ---------- panels: what each canvas shows ----------
  panels(sp) {
    if (sp.kind === 'time') {
      return [ {
        time: true, xLabel: 't [s]',
        series: sp.curves.flatMap((path, k) => this.traces(path).map(tr => {
          const d = displayOf(tr.v);
          return { x: tr.run.time, y: Array.from(tr.v.data, d.f), color: COLORS[k % COLORS.length], dashed: tr.dashed, unit: d.unit };
        })),
      } ];
    }
    const fr = frequencyResponse(this.variable(sp.input), this.variable(sp.output), this.current?.time, sp.fmax);
    if (!fr) return [ { xLabel: '', series: [], message: 'Input and output variables are needed (simulate first).' } ];
    if (sp.kind === 'nyquist') {
      return [ { xLabel: 'Re', series: [
        { x: fr.re, y: fr.im, color: COLORS[0], unit: 'Im' },
        { x: fr.re, y: fr.im.map(v => -v), color: COLORS[0], dashed: true, unit: 'Im' } ] } ];
    }
    return [
      { xLabel: 'f [Hz]', xlog: true, series: [ { x: fr.freq, y: fr.gain.map(g => 20 * Math.log10(g)), color: COLORS[0], unit: 'dB' } ] },
      { xLabel: 'f [Hz]', xlog: true, series: [ { x: fr.freq, y: fr.phase, color: COLORS[1], unit: 'deg' } ] },
    ];
  }

  // ---------- DOM ----------
  build() {
    this.el.replaceChildren();
    this.views = [];
    this.subplots.forEach((sp, i) => {
      const box = document.createElement('div');
      box.className = 'subplot' + (i === this.active ? ' active' : '');
      box.addEventListener('pointerdown', () => {
        if (this.active === i) return;
        this.active = i;
        this.el.querySelectorAll('.subplot').forEach((b, j) => b.classList.toggle('active', j === i));
      });
      box.append(this.legend(sp, i));
      const panels = this.panels(sp);
      for (const panel of panels) {
        const wrap = document.createElement('div');
        wrap.className = 'canvas-wrap';
        const cv = document.createElement('canvas');
        wrap.appendChild(cv);
        box.appendChild(wrap);
        const view = { cv, sp, panel };
        this.views.push(view);
        this.bindCanvas(view);
      }
      this.el.appendChild(box);
    });
    requestAnimationFrame(() => this.draw());
  }

  legend(sp, i) {
    const legend = document.createElement('div');
    legend.className = 'legend';
    const close = () => {
      const x = document.createElement('span');
      x.className = 'x';
      x.textContent = '×';
      x.title = 'Remove';
      return x;
    };
    if (sp.kind !== 'time') {
      const e = document.createElement('span');
      e.className = 'entry';
      const name = p => (this.variable(p)?.alias || p.replaceAll('#', '.'));
      e.append(`${sp.kind === 'bode' ? 'Bode diagram' : 'Nyquist plot'}: ${name(sp.output)} / ${name(sp.input)}`);
      const x = close();
      x.onclick = () => this.remove(i);
      e.appendChild(x);
      legend.appendChild(e);
      return legend;
    }
    if (!sp.curves.length) {
      legend.innerHTML = '<span class="empty">Click a variable in the list (or a port in the diagram after simulating) to plot it here.</span>';
    }
    sp.curves.forEach((path, k) => {
      const v = this.variable(path);
      const e = document.createElement('span');
      e.className = 'entry';
      e.innerHTML = `<span class="swatch" style="background:${COLORS[k % COLORS.length]}"></span>`;
      e.append(`${v?.alias || path.replaceAll('#', '.')} `);
      const units = v ? unitsFor(v.quantity) : [];
      if (units.length > 1) {
        // Unit choice applies to every variable of this quantity (as HopsanGUI's unit settings)
        const sel = document.createElement('select');
        sel.className = 'unit-select';
        sel.title = `Display unit for ${v.quantity}`;
        for (const u of units) {
          const o = document.createElement('option');
          o.value = o.textContent = u;
          o.selected = u === displayOf(v).unit;
          sel.appendChild(o);
        }
        sel.onchange = () => setUnit(v.quantity, sel.value);
        e.append('[', sel, ']');
      } else {
        e.append(`[${v ? displayOf(v).unit : ''}]`);
      }
      const x = close();
      x.onclick = () => this.remove(i, path);
      e.appendChild(x);
      legend.appendChild(e);
    });
    return legend;
  }

  range(view) {
    if (view.panel.time) {
      if (this.xRange) return this.xRange;
      const t = this.current?.time || view.panel.series[0]?.x;
      return t?.length ? [ t[0], t.at(-1) || 1 ] : [ 0, 1 ];
    }
    if (view.sp.xRange) return view.sp.xRange;
    let lo = Infinity, hi = -Infinity;
    for (const s of view.panel.series) for (const x of s.x) { if ((!view.panel.xlog || x > 0) && x < lo) lo = x; if (x > hi) hi = x; }
    return Number.isFinite(lo) ? [ lo, hi > lo ? hi : lo + 1 ] : [ 0, 1 ];
  }

  bindCanvas(view) {
    const { cv } = view;
    let sel = null;
    const toX = px => {
      const [ a, b ] = this.range(view), w = cv.clientWidth - M.l - M.r, f = (px - M.l) / w;
      return view.panel.xlog ? 10 ** (Math.log10(a) + f * (Math.log10(b) - Math.log10(a))) : a + f * (b - a);
    };
    cv.addEventListener('pointerdown', ev => { cv.setPointerCapture(ev.pointerId); sel = { x0: ev.offsetX, x1: ev.offsetX }; });
    cv.addEventListener('pointermove', ev => {
      this.hover = { view, x: toX(ev.offsetX) };
      if (sel) sel.x1 = ev.offsetX;
      this.selection = sel && { view, ...sel };
      this.draw();
    });
    cv.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    cv.addEventListener('pointerup', () => {
      if (sel && Math.abs(sel.x1 - sel.x0) > 5) {
        const range = [ toX(Math.min(sel.x0, sel.x1)), toX(Math.max(sel.x0, sel.x1)) ];
        if (view.panel.time) this.xRange = range; else view.sp.xRange = range;
      }
      sel = null;
      this.selection = null;
      this.draw();
    });
    cv.addEventListener('dblclick', () => { if (view.panel.time) this.xRange = null; else view.sp.xRange = null; this.draw(); });
  }

  draw() {
    for (const view of this.views || []) drawPanel(view.cv, view.panel, this.range(view),
      this.hover && (this.hover.view.panel.time && view.panel.time ? this.hover.x : this.hover.view === view ? this.hover.x : null),
      this.selection?.view === view ? this.selection : null);
  }

  /** All subplots (with legends) as one PNG image */
  async png() {
    const dpr = window.devicePixelRatio || 1;
    const boxes = [ ...this.el.querySelectorAll('.subplot') ];
    const W = Math.max(...boxes.map(b => b.clientWidth)), H = boxes.reduce((h, b) => h + b.clientHeight + 4, 0);
    const out = document.createElement('canvas');
    out.width = W * dpr; out.height = H * dpr;
    const g = out.getContext('2d');
    g.scale(dpr, dpr);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, W, H);
    let y = 0;
    for (const box of boxes) {
      const top = box.getBoundingClientRect().top;
      g.font = '12px system-ui, sans-serif';
      g.textBaseline = 'middle';
      for (const entry of box.querySelectorAll('.legend .entry')) {
        const r = entry.getBoundingClientRect(), x0 = r.left - box.getBoundingClientRect().left;
        const sw = entry.querySelector('.swatch');
        if (sw) { g.fillStyle = sw.style.background; g.fillRect(x0, y + r.top - top + r.height / 2 - 1.5, 14, 3); }
        // Text as shown: a unit <select> contributes only its chosen unit, the remove button nothing
        const text = [ ...entry.childNodes ].map(n => (n.tagName === 'SELECT' ? n.value : n.classList?.contains('x') ? '' : n.textContent)).join('');
        g.fillStyle = '#1d2430';
        g.fillText(text.replace(/\s+/g, ' ').trim(), x0 + (sw ? 18 : 0), y + r.top - top + r.height / 2);
      }
      for (const cv of box.querySelectorAll('canvas')) {
        const r = cv.getBoundingClientRect();
        g.drawImage(cv, r.left - box.getBoundingClientRect().left, y + r.top - top, r.width, r.height);
      }
      y += box.clientHeight + 4;
    }
    return new Promise(resolve => out.toBlob(resolve, 'image/png'));
  }
}

// ---------- drawing ----------
function drawPanel(cv, panel, [ x0, x1 ], hoverX, selection) {
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  if (pw < 20 || ph < 20) return;
  const lx = v => (panel.xlog ? Math.log10(Math.max(v, 1e-300)) : v);
  const X = v => M.l + (lx(v) - lx(x0)) / (lx(x1) - lx(x0) || 1) * pw;
  const inX = v => v >= x0 && v <= x1;

  // y range over the visible x window
  let y0 = Infinity, y1 = -Infinity;
  for (const s of panel.series) for (let i = 0; i < s.x.length; i++) {
    if (!inX(s.x[i])) continue;
    const y = s.y[i];
    if (Number.isFinite(y)) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (!Number.isFinite(y0)) { y0 = 0; y1 = 1; }
  if (y1 - y0 < 1e-12 * Math.max(1, Math.abs(y0))) { const d = Math.abs(y0) * 0.1 || 1; y0 -= d; y1 += d; }
  const pad = (y1 - y0) * 0.06;
  y0 -= pad; y1 += pad;
  const Y = y => M.t + (1 - (y - y0) / (y1 - y0)) * ph;

  // grid and axes
  g.font = '11px system-ui, sans-serif';
  g.lineWidth = 1;
  g.strokeStyle = '#eceef1';
  g.fillStyle = '#6b7380';
  g.textAlign = 'right';
  g.textBaseline = 'middle';
  for (const y of ticks(y0, y1, Math.max(2, Math.floor(ph / 32)))) {
    const py = Math.round(Y(y)) + .5;
    g.beginPath(); g.moveTo(M.l, py); g.lineTo(M.l + pw, py); g.stroke();
    g.fillText(fmt(y), M.l - 6, py);
  }
  g.textAlign = 'center';
  g.textBaseline = 'top';
  const xt = panel.xlog ? logTicks(x0, x1) : ticks(x0, x1, Math.max(2, Math.floor(pw / 80)));
  for (const t of xt) {
    const px = Math.round(X(t)) + .5;
    g.beginPath(); g.moveTo(px, M.t); g.lineTo(px, M.t + ph); g.stroke();
    if (px < M.l + pw - 32) g.fillText(fmt(t), px, M.t + ph + 5);   // leave room for the axis label
  }
  g.strokeStyle = '#b9c0ca';
  g.strokeRect(M.l + .5, M.t + .5, pw, ph);
  g.textAlign = 'right';
  g.fillText(panel.xLabel, M.l + pw, M.t + ph + 5);
  const units = [ ...new Set(panel.series.map(s => s.unit).filter(Boolean)) ];
  if (units.length) { g.save(); g.translate(11, M.t + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText(units.join(', '), 0, 0); g.restore(); }
  if (panel.message) { g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(panel.message, M.l + pw / 2, M.t + ph / 2); }

  // curves, decimated to ~2 points (min/max) per pixel column for long series
  g.save();
  g.beginPath(); g.rect(M.l, M.t, pw, ph); g.clip();
  for (const s of [ ...panel.series.filter(s => s.dashed), ...panel.series.filter(s => !s.dashed) ]) {
    g.strokeStyle = s.color;
    g.lineWidth = s.dashed ? 1.2 : 1.6;
    g.setLineDash(s.dashed ? [ 5, 4 ] : []);
    g.globalAlpha = s.dashed ? 0.55 : 1;
    g.beginPath();
    const n = s.x.length, monotone = panel.time || panel.xlog;
    const step = monotone ? Math.max(1, Math.floor(n / (pw * 2))) : 1;
    let first = true;
    for (let i = 0; i < n; i += step) {
      if (monotone) {
        if (s.x[i] < x0 && i + step < n && s.x[i + step] < x0) continue;
        if (s.x[i] > x1 && i > 0 && s.x[i - step] > x1) break;
      }
      let lo = s.y[i], hi = s.y[i];
      for (let j = i + 1; j < Math.min(n, i + step); j++) { if (s.y[j] < lo) lo = s.y[j]; if (s.y[j] > hi) hi = s.y[j]; }
      if (!Number.isFinite(lo)) { first = true; continue; }
      const px = X(s.x[i]);
      first ? g.moveTo(px, Y(lo)) : g.lineTo(px, Y(lo));
      if (hi !== lo) g.lineTo(px, Y(hi));
      first = false;
    }
    g.stroke();
  }
  g.setLineDash([]);
  g.globalAlpha = 1;
  if (selection) {
    g.fillStyle = 'rgba(36,99,201,.12)';
    const a = Math.min(selection.x0, selection.x1), b = Math.max(selection.x0, selection.x1);
    g.fillRect(a, M.t, b - a, ph);
  }
  // hover readout (nearest sample of each solid curve)
  const solid = panel.series.filter(s => !s.dashed && s.x.length);
  if (hoverX != null && solid.length && inX(hoverX)) {
    const hits = solid.map(s => { const i = nearestIndex(s.x, hoverX, panel.time || panel.xlog); return { s, i, x: s.x[i], y: s.y[i] }; });
    const px = X(hits[0].x);
    g.strokeStyle = 'rgba(0,0,0,.35)';
    g.beginPath(); g.moveTo(px, M.t); g.lineTo(px, M.t + ph); g.stroke();
    const lines = [ `${panel.xLabel.split(' ')[0]} = ${fmt(hits[0].x, 6)}`, ...hits.map(h => `${fmt(h.y, 6)} ${h.s.unit || ''}`) ];
    g.font = '11px ui-monospace, Consolas, monospace';
    const bw = Math.max(...lines.map(l => g.measureText(l).width)) + 18, bh = lines.length * 15 + 6;
    let bx = px + 10;
    if (bx + bw > M.l + pw) bx = px - 10 - bw;
    g.fillStyle = 'rgba(255,255,255,.93)';
    g.strokeStyle = '#ccd2da';
    g.fillRect(bx, M.t + 4, bw, bh);
    g.strokeRect(bx + .5, M.t + 4.5, bw, bh);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    lines.forEach((l, k) => {
      g.fillStyle = k ? hits[k - 1].s.color : '#333';
      g.fillText(l, bx + 8, M.t + 8 + k * 15);
      if (k && Number.isFinite(hits[k - 1].y)) { g.beginPath(); g.arc(X(hits[k - 1].x), Y(hits[k - 1].y), 3, 0, 7); g.fill(); }
    });
  }
  g.restore();
}

function nearestIndex(arr, x, sorted) {
  if (!sorted) {
    let best = 0;
    for (let i = 1; i < arr.length; i++) if (Math.abs(arr[i] - x) < Math.abs(arr[best] - x)) best = i;
    return best;
  }
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; arr[mid] < x ? lo = mid : hi = mid; }
  return Math.abs(arr[lo] - x) <= Math.abs(arr[hi] - x) ? lo : hi;
}

function ticks(a, b, n) {
  const span = b - a;
  if (!(span > 0)) return [ a ];
  const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag;
  const step = (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}
function logTicks(a, b) {
  const out = [];
  for (let e = Math.floor(Math.log10(Math.max(a, 1e-300))); e <= Math.ceil(Math.log10(b)); e++) if (10 ** e >= a && 10 ** e <= b) out.push(10 ** e);
  return out.length ? out : [ a, b ];
}

export function fmt(v, digits = 4) {
  if (v === 0) return '0';
  if (!Number.isFinite(v)) return String(v);
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) return v.toExponential(Math.max(1, digits - 2)).replace(/\.?0+e/, 'e');
  return String(+v.toPrecision(digits));
}

// ---------- frequency analysis (HopsanGUI createBodeVariables) ----------
/** Resample to n points by linear interpolation over the index range (HopsanGUI resampleVector) */
function resample(v, n) {
  if (v.length === n) return Float64Array.from(v);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * (v.length - 1) / (n - 1), j = Math.floor(p), f = p - j;
    out[i] = j + 1 < v.length ? v[j] * (1 - f) + v[j + 1] * f : v[j];
  }
  return out;
}
/** In-place iterative radix-2 FFT of (re, im) */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [ re[i], re[j] ] = [ re[j], re[i] ]; [ im[i], im[j] ] = [ im[j], im[i] ]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        [ cr, ci ] = [ cr * wr - ci * wi, cr * wi + ci * wr ];
      }
    }
  }
}
/** G(f) = FFT(output)/FFT(input), frequencies i/stopTime up to fmax (0: all) */
export function frequencyResponse(input, output, time, fmax = 0) {
  if (!input || !output || !time?.length || input.data.length !== output.data.length || input.data.length < 4) return null;
  const n = 2 ** Math.floor(Math.log2(input.data.length));
  const xr = resample(input.data, n), yr = resample(output.data, n);
  const xi = new Float64Array(n), yi = new Float64Array(n);
  fft(xr, xi);
  fft(yr, yi);
  const stop = time.at(-1);
  const freq = [], re = [], im = [], gain = [], phase = [];
  let gPrev = [ 0, 0 ], correction = 0, prevDeg = null;
  for (let i = 0; i < n / 2; i++) {
    const d = xr[i] * xr[i] + xi[i] * xi[i];
    const G = d === 0 ? gPrev : [ (yr[i] * xr[i] + yi[i] * xi[i]) / d, (yi[i] * xr[i] - yr[i] * xi[i]) / d ];
    gPrev = G;
    if (i === 0) continue;
    const f = i / stop;
    if (fmax > 0 && f >= fmax) break;
    const deg = Math.atan2(G[1], G[0]) * 180 / Math.PI;
    if (prevDeg != null) {
      if (deg > 170 && prevDeg < -170) correction -= 360;
      else if (deg < -170 && prevDeg > 170) correction += 360;
    }
    prevDeg = deg;
    freq.push(f); re.push(G[0]); im.push(G[1]); gain.push(Math.hypot(G[0], G[1])); phase.push(deg + correction);
  }
  return { freq, re, im, gain, phase };
}
