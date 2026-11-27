// Canvas plotting of logged Hopsan variables: stacked subplots sharing a time axis.

const COLORS = [ '#2463c9', '#d1452f', '#2f8a3f', '#8a4fc0', '#d08a12', '#138a8a', '#c2417a', '#5a6270' ];
// Display conversions for common quantities (HopsanCore logs SI)
const DISPLAY = {
  Pressure: { unit: 'bar', f: v => v * 1e-5 },
  Flow: { unit: 'L/min', f: v => v * 60000 },
};

export function displayOf(v) {
  const d = DISPLAY[v.quantity];
  return d ? d : { unit: v.unit, f: x => x };
}

export class PlotArea {
  constructor(container, { onChange } = {}) {
    this.el = container;
    this.onChange = onChange || (() => {});
    this.subplots = [ { curves: [] } ];
    this.active = 0;
    this.results = null;
    this.prev = null;
    this.hold = false;
    this.xRange = null;
    this.hoverX = null;
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(container);
    this.build();
  }

  setResults(res) {
    if (this.hold && this.results) this.prev = this.results;
    else this.prev = null;
    this.results = res;
    this.xRange = null;
    // Drop curves whose variables no longer exist
    for (const sp of this.subplots) sp.curves = sp.curves.filter(p => res.byPath.has(p));
    this.build();
  }

  state() { return this.subplots.map(s => s.curves.slice()); }
  setState(st) {
    this.subplots = (st?.length ? st : [ [] ]).map(c => ({ curves: c.slice() }));
    this.active = 0;
    this.build();
  }

  add(path, index = this.active) {
    if (!this.subplots[index]) index = this.subplots.length - 1;
    const sp = this.subplots[index];
    if (!sp.curves.includes(path)) sp.curves.push(path);
    this.build();
    this.onChange();
  }
  remove(index, path) {
    this.subplots[index].curves = this.subplots[index].curves.filter(p => p !== path);
    if (!this.subplots[index].curves.length && this.subplots.length > 1) {
      this.subplots.splice(index, 1);
      this.active = Math.min(this.active, this.subplots.length - 1);
    }
    this.build();
    this.onChange();
  }
  addSubplot() {
    this.subplots.push({ curves: [] });
    this.active = this.subplots.length - 1;
    this.build();
    this.onChange();
  }
  clear() {
    this.subplots = [ { curves: [] } ];
    this.active = 0;
    this.build();
    this.onChange();
  }

  csv() {
    if (!this.results) return null;
    const paths = [ ...new Set(this.subplots.flatMap(s => s.curves)) ];
    const vars = paths.map(p => this.results.byPath.get(p)).filter(Boolean);
    const head = [ 'time [s]', ...vars.map(v => `${v.path} [${displayOf(v).unit}]`) ];
    const rows = [ head.join(',') ];
    const t = this.results.time;
    for (let i = 0; i < t.length; i++) rows.push([ t[i], ...vars.map(v => displayOf(v).f(v.data[i])) ].join(','));
    return rows.join('\n');
  }

  // ---------- DOM ----------
  build() {
    this.el.replaceChildren();
    this.canvases = [];
    this.subplots.forEach((sp, i) => {
      const box = document.createElement('div');
      box.className = 'subplot' + (i === this.active ? ' active' : '');
      box.addEventListener('pointerdown', () => {
        if (this.active !== i) { this.active = i; this.el.querySelectorAll('.subplot').forEach((b, j) => b.classList.toggle('active', j === i)); }
      });
      const legend = document.createElement('div');
      legend.className = 'legend';
      if (!sp.curves.length) {
        legend.innerHTML = '<span class="empty">Click a variable in the list (or a port in the diagram after simulating) to plot it here.</span>';
      }
      sp.curves.forEach((path, k) => {
        const v = this.results?.byPath.get(path);
        const e = document.createElement('span');
        e.className = 'entry';
        e.innerHTML = `<span class="swatch" style="background:${COLORS[k % COLORS.length]}"></span>`;
        e.append(`${v?.alias || path.replaceAll('#', '.')} [${v ? displayOf(v).unit : ''}]`);
        const x = document.createElement('span');
        x.className = 'x';
        x.textContent = '×';
        x.title = 'Remove curve';
        x.onclick = () => this.remove(i, path);
        e.appendChild(x);
        legend.appendChild(e);
      });
      const wrap = document.createElement('div');
      wrap.className = 'canvas-wrap';
      const cv = document.createElement('canvas');
      wrap.appendChild(cv);
      box.append(legend, wrap);
      this.el.appendChild(box);
      this.canvases.push(cv);
      this.bindCanvas(cv);
    });
    requestAnimationFrame(() => this.draw());
  }

  bindCanvas(cv) {
    let sel = null;
    cv.addEventListener('pointerdown', ev => {
      if (!this.results) return;
      cv.setPointerCapture(ev.pointerId);
      sel = { x0: ev.offsetX, x1: ev.offsetX };
    });
    cv.addEventListener('pointermove', ev => {
      if (!this.results) return;
      const m = this.margins;
      const [ t0, t1 ] = this.range();
      this.hoverX = t0 + (ev.offsetX - m.l) / (cv.clientWidth - m.l - m.r) * (t1 - t0);
      if (sel) sel.x1 = ev.offsetX;
      this.selection = sel;
      this.selCanvas = cv;
      this.draw();
    });
    cv.addEventListener('pointerleave', () => { this.hoverX = null; this.draw(); });
    cv.addEventListener('pointerup', () => {
      if (sel && Math.abs(sel.x1 - sel.x0) > 5) {
        const m = this.margins, w = cv.clientWidth - m.l - m.r;
        const [ t0, t1 ] = this.range();
        const a = t0 + (Math.min(sel.x0, sel.x1) - m.l) / w * (t1 - t0);
        const b = t0 + (Math.max(sel.x0, sel.x1) - m.l) / w * (t1 - t0);
        this.xRange = [ Math.max(a, this.results.time[0]), Math.min(b, this.results.time.at(-1)) ];
      }
      sel = null;
      this.selection = null;
      this.draw();
    });
    cv.addEventListener('dblclick', () => { this.xRange = null; this.draw(); });
  }

  range() {
    if (this.xRange) return this.xRange;
    const t = this.results?.time;
    return t?.length ? [ t[0], t.at(-1) || 1 ] : [ 0, 1 ];
  }

  get margins() { return { l: 62, r: 14, t: 8, b: 24 }; }

  draw() {
    if (!this.canvases) return;
    this.canvases.forEach((cv, i) => this.drawOne(cv, this.subplots[i]));
  }

  drawOne(cv, sp) {
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const m = this.margins, pw = W - m.l - m.r, ph = H - m.t - m.b;
    if (pw < 20 || ph < 20) return;
    const res = this.results;
    const [ t0, t1 ] = this.range();
    const curves = res ? sp.curves.map((p, k) => ({ v: res.byPath.get(p), prev: this.prev?.byPath.get(p), color: COLORS[k % COLORS.length] })).filter(c => c.v) : [];

    // y range over visible window
    let y0 = Infinity, y1 = -Infinity;
    const scan = (time, v) => {
      const f = displayOf(v).f;
      for (let i = 0; i < time.length; i++) {
        if (time[i] < t0 || time[i] > t1) continue;
        const y = f(v.data[i]);
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    };
    for (const c of curves) { scan(res.time, c.v); if (c.prev) scan(this.prev.time, c.prev); }
    if (!isFinite(y0)) { y0 = 0; y1 = 1; }
    if (y1 - y0 < 1e-12 * Math.max(1, Math.abs(y0))) { const d = Math.abs(y0) * 0.1 || 1; y0 -= d; y1 += d; }
    const pad = (y1 - y0) * 0.06;
    y0 -= pad; y1 += pad;
    const X = t => m.l + (t - t0) / (t1 - t0) * pw;
    const Y = y => m.t + (1 - (y - y0) / (y1 - y0)) * ph;

    // grid + axes
    g.font = '11px system-ui, sans-serif';
    g.strokeStyle = '#eceef1';
    g.fillStyle = '#6b7380';
    g.lineWidth = 1;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (const y of ticks(y0, y1, Math.max(2, Math.floor(ph / 32)))) {
      const py = Math.round(Y(y)) + .5;
      g.beginPath(); g.moveTo(m.l, py); g.lineTo(m.l + pw, py); g.stroke();
      g.fillText(fmt(y), m.l - 6, py);
    }
    g.textAlign = 'center';
    g.textBaseline = 'top';
    for (const t of ticks(t0, t1, Math.max(2, Math.floor(pw / 80)))) {
      const px = Math.round(X(t)) + .5;
      g.beginPath(); g.moveTo(px, m.t); g.lineTo(px, m.t + ph); g.stroke();
      if (px < m.l + pw - 32) g.fillText(fmt(t), px, m.t + ph + 5);   // leave room for the "t [s]" label
    }
    g.strokeStyle = '#b9c0ca';
    g.strokeRect(m.l + .5, m.t + .5, pw, ph);
    g.textAlign = 'right';
    g.fillText('t [s]', m.l + pw, m.t + ph + 5 > H - 12 ? H - 12 : m.t + ph + 5);

    // curves
    g.save();
    g.beginPath(); g.rect(m.l, m.t, pw, ph); g.clip();
    const line = (time, v, color, dashed) => {
      const f = displayOf(v).f;
      g.strokeStyle = color;
      g.lineWidth = dashed ? 1.2 : 1.6;
      g.setLineDash(dashed ? [ 5, 4 ] : []);
      g.globalAlpha = dashed ? 0.55 : 1;
      g.beginPath();
      // Decimate to ~2 points per pixel column (min/max) for long series
      const n = time.length;
      const step = Math.max(1, Math.floor(n / (pw * 2)));
      let first = true;
      for (let i = 0; i < n; i += step) {
        if (time[i] < t0 && i + step < n && time[i + step] < t0) continue;
        if (time[i] > t1 && i > 0 && time[i - step] > t1) break;
        if (step === 1) {
          const px = X(time[i]), py = Y(f(v.data[i]));
          first ? g.moveTo(px, py) : g.lineTo(px, py);
          first = false;
        } else {
          let lo = Infinity, hi = -Infinity;
          for (let j = i; j < Math.min(n, i + step); j++) { const y = f(v.data[j]); if (y < lo) lo = y; if (y > hi) hi = y; }
          const px = X(time[i]);
          first ? g.moveTo(px, Y(lo)) : g.lineTo(px, Y(lo));
          g.lineTo(px, Y(hi));
          first = false;
        }
      }
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;
    };
    for (const c of curves) if (c.prev) line(this.prev.time, c.prev, c.color, true);
    for (const c of curves) line(res.time, c.v, c.color, false);

    // zoom selection
    if (this.selection && this.selCanvas === cv) {
      g.fillStyle = 'rgba(36,99,201,.12)';
      const a = Math.min(this.selection.x0, this.selection.x1), b = Math.max(this.selection.x0, this.selection.x1);
      g.fillRect(a, m.t, b - a, ph);
    }

    // hover readout
    if (this.hoverX != null && res && curves.length && this.hoverX >= t0 && this.hoverX <= t1) {
      const i = nearestIndex(res.time, this.hoverX);
      const px = X(res.time[i]);
      g.strokeStyle = 'rgba(0,0,0,.35)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(px, m.t); g.lineTo(px, m.t + ph); g.stroke();
      const lines = [ `t = ${fmt(res.time[i], 6)} s`, ...curves.map(c => `${fmt(displayOf(c.v).f(c.v.data[i]), 6)} ${displayOf(c.v).unit}`) ];
      g.font = '11px ui-monospace, Consolas, monospace';
      const bw = Math.max(...lines.map(l => g.measureText(l).width)) + 18, bh = lines.length * 15 + 6;
      let bx = px + 10;
      if (bx + bw > m.l + pw) bx = px - 10 - bw;
      g.fillStyle = 'rgba(255,255,255,.93)';
      g.strokeStyle = '#ccd2da';
      g.fillRect(bx, m.t + 4, bw, bh);
      g.strokeRect(bx + .5, m.t + 4.5, bw, bh);
      g.textAlign = 'left';
      g.textBaseline = 'top';
      lines.forEach((l, k) => {
        g.fillStyle = k ? curves[k - 1].color : '#333';
        g.fillText(l, bx + 8, m.t + 8 + k * 15);
        if (k) { g.beginPath(); g.arc(px, Y(displayOf(curves[k - 1].v).f(curves[k - 1].v.data[i])), 3, 0, 7); g.fill(); }
      });
    }
    g.restore();
  }
}

function nearestIndex(arr, x) {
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

export function fmt(v, digits = 4) {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) return v.toExponential(Math.max(1, digits - 2)).replace(/\.?0+e/, 'e');
  return String(+v.toPrecision(digits));
}
