// Replay animation of simulation results on the diagram, following HopsanGUI's AnimatedComponent /
// AnimatedConnector: movable icon parts move, rotate, resize and change colour with logged variables,
// and hydraulic connectors are coloured by pressure with dashes moving along with the flow.
// Animation definitions are Hopsan's own <animation> XML (component appearance files, optionally
// overridden per component in the model file), read with the same rules as HopsanGUI.

const SVGNS = 'http://www.w3.org/2000/svg';
const kid = (el, tag) => el ? [ ...el.children ].find(c => c.tagName === tag) || null : null;
const kids = (el, tag) => el ? [ ...el.children ].filter(c => c.tagName === tag) : [];
const num = (el, name, def = 0) => { const v = parseFloat(el?.getAttribute(name)); return Number.isFinite(v) ? v : def; };
const svg = (tag, attrs, parent) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [ k, v ] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};

const newMovable = () => ({
  idx: -1, icon: '', dataPorts: [], dataNames: [], movement: [], start: { x: 0, y: 0, a: 0 }, initScale: { x: 1, y: 1 },
  resize: [], color: null, origin: { x: 0, y: 0 }, indicator: null, movingPorts: [], relative: -1, adjustable: null, switchable: null,
});

/** ModelObjectAnimationMovableData::readFromDomElement */
function readMovable(el, m) {
  if (el.hasAttribute('idx')) m.idx = parseInt(el.getAttribute('idx'));
  if (!m.icon) m.icon = kid(el, 'icon')?.getAttribute('userpath') || '';
  const data = kids(el, 'data');
  if (data.length) {
    m.dataPorts = []; m.dataNames = [];
    for (const d of data) {
      const i = parseInt(d.getAttribute('idx')) || 0;
      while (m.dataPorts.length < i + 1) { m.dataPorts.push(''); m.dataNames.push(''); }
      m.dataPorts[i] = d.getAttribute('port');
      m.dataNames[i] = d.getAttribute('dataname');
    }
  }
  const moves = kids(el, 'movement');
  if (moves.length) {
    m.movement = moves.map(e => ({ idx: num(e, 'idx'), x: num(e, 'x'), y: num(e, 'y'), a: num(e, 'a'),
      multiplier: e.getAttribute('multiplier') || '', divisor: e.getAttribute('divisor') || '' }));
  }
  const start = kid(el, 'start');
  if (start) m.start = { x: num(start, 'x'), y: num(start, 'y'), a: num(start, 'a') };
  const init = kid(el, 'initscale');
  m.initScale = init ? { x: num(init, 'x'), y: num(init, 'y') } : { x: 1, y: 1 };
  m.resize = kids(el, 'resize').map(e => ({ x: num(e, 'x'), y: num(e, 'y'),
    idx1: e.hasAttribute('idx1') ? num(e, 'idx1', -1) : num(e, 'idx', 0), idx2: num(e, 'idx2', -1),
    multiplier: e.getAttribute('multiplier') || '', divisor: e.getAttribute('divisor') || '' }));
  const ic = kid(el, 'initcolor'), c = kid(el, 'color');
  if (ic && c) {
    m.color = { init: { r: num(ic, 'r'), g: num(ic, 'g'), b: num(ic, 'b'), a: num(ic, 'a') },
      r: num(c, 'r'), g: num(c, 'g'), b: num(c, 'b'), a: num(c, 'a'), idx: num(c, 'idx'),
      multiplier: c.getAttribute('multiplier') || '', divisor: c.getAttribute('divisor') || '' };
  }
  const origin = kid(el, 'transformorigin');
  if (origin) m.origin = { x: num(origin, 'x'), y: num(origin, 'y') };
  const ind = kid(el, 'indicator');
  m.indicator = ind ? { port: ind.getAttribute('port'), name: ind.getAttribute('dataname') } : null;
  const mp = kids(el, 'movingport');
  if (mp.length) m.movingPorts = mp.map(e => ({ port: e.getAttribute('portname'), x: num(e, 'startx'), y: num(e, 'starty') }));
  const rel = kid(el, 'relative');
  m.relative = rel ? num(rel, 'idx', -1) : -1;
  const adj = kid(el, 'adjustable');
  if (adj) m.adjustable = { xmin: num(adj, 'xmin'), xmax: num(adj, 'xmax'), ymin: num(adj, 'ymin'), ymax: num(adj, 'ymax'),
    port: adj.getAttribute('port'), name: adj.getAttribute('dataname'), xgain: num(adj, 'xgain'), ygain: num(adj, 'ygain') };
  const sw = kid(el, 'switchable');
  if (sw) m.switchable = { port: sw.getAttribute('port'), name: sw.getAttribute('dataname'),
    on: num(sw, 'onvalue', 1), off: num(sw, 'offvalue', 0), momentary: sw.getAttribute('momentary') === 'true',
    hideIcon: sw.getAttribute('hideicon') === 'true' };
}

/** ModelObjectAnimationData::readFromDomElement: element order maps onto existing movables, then sorted by idx */
export function readAnimation(el, data = { baseIcon: '', flowSpeed: 100, pMin: 0, pMax: 2e7, movables: [] }) {
  if (!el) return data;
  const icon = kid(el, 'icon')?.getAttribute('userpath');
  if (icon) data.baseIcon = icon;
  data.flowSpeed = num(el, 'flowspeed', 100);
  data.pMin = num(el, 'hydraulicminpressure', 0);
  data.pMax = num(el, 'hydraulicmaxpressure', 2e7);
  kids(el, 'movable').forEach((mel, i) => {
    while (data.movables.length < i + 1) data.movables.push(newMovable());
    readMovable(mel, data.movables[i]);
  });
  data.movables.sort((a, b) => a.idx - b.idx);
  return data;
}

/** Values of 2D affine matrices [a b c d e f] (as SVG), composed left to right */
const mul = (m, n) => [ m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5] ];
const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

export class Animator {
  /** diagram: Diagram, model: HopsanModel, results: {time, byPath}, appearance: type -> appearance */
  constructor({ diagram, model, results, appearance, ifaces }) {
    Object.assign(this, { diagram, model, results, appearance, ifaces });
    this.index = 0;
    this.prefix = model.path.slice(1).map(s => s.getAttribute('name') + '|').join('');
    const sysAnim = readAnimation(kid(kid(model.root, 'hopsangui'), 'animation'));
    this.system = sysAnim;
    this.comps = [];
    this.wires = [];
    this.build();
  }

  series(comp, port, name) {
    // Multiports carry no data of their own: use the first port connected to them (as HopsanGUI)
    const ip = this.ifaces[this.model.find(comp)?.getAttribute('typename')]?.ports.find(p => p.name === port);
    if (ip?.portType?.includes('Multiport')) {
      const c = this.model.connections().find(c => {
        const { a, b } = this.model.connEnds(c);
        return (a.comp === comp && a.port === port) || (b.comp === comp && b.port === port);
      });
      if (c) {
        const { a, b } = this.model.connEnds(c);
        ({ comp, port } = a.comp === comp && a.port === port ? b : a);
      }
    }
    return this.results.byPath.get(`${this.prefix}${comp}#${port}#${name}`)?.data || null;
  }

  /** Parameter value used as multiplier/divisor (component parameter, else system parameter) */
  paramValue(compEl, name) {
    if (!name) return 1;
    const type = compEl.getAttribute('typename');
    const stored = new Map(this.model.params(compEl).map(p => [ p.name, p.value ]));
    const defaults = new Map((this.ifaces[type]?.params || []).map(p => [ p.name, p.value ]));
    let v = stored.get(name) ?? defaults.get(name) ?? stored.get(name + '#Value') ?? defaults.get(name + '#Value') ?? '';
    if (/^[A-Za-z_]/.test(v)) v = this.model.systemParams().find(p => p.name === v)?.value ?? '';
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  }

  build() {
    for (const [ compEl, it ] of this.diagram.items) {
      if (compEl.tagName !== 'component') continue;
      const app = this.appearance[it.info.type];
      if (!app?.animation) continue;
      const lib = new DOMParser().parseFromString(app.animation.xml, 'application/xml').documentElement;
      const data = readAnimation(lib);
      readAnimation(kid(kid(compEl, 'hopsangui'), 'animation'), data);
      const size = p => app.animation.sizes[p];
      const base = size(data.baseIcon) || { w: it.info.w, h: it.info.h };
      const layer = svg('g', { class: 'anim', transform: `translate(${-base.w / 2} ${-base.h / 2})` }, it.body);
      if (data.baseIcon) {
        it.body.querySelector('image.icon')?.setAttribute('visibility', 'hidden');
        svg('image', { href: app.animation.base + data.baseIcon, width: base.w, height: base.h, preserveAspectRatio: 'none' }, layer);
      }
      const name = it.info.name;
      const movs = data.movables.map(m => {
        const values = m.dataPorts.map((p, i) => p ? this.series(name, p, m.dataNames[i]) : null);
        for (const mv of m.movement) { mv.mul = this.paramValue(compEl, mv.multiplier); mv.div = this.paramValue(compEl, mv.divisor) || 1; }
        for (const r of m.resize) { r.mul = this.paramValue(compEl, r.multiplier); r.div = this.paramValue(compEl, r.divisor) || 1; }
        if (m.color) { m.color.mul = this.paramValue(compEl, m.color.multiplier); m.color.div = this.paramValue(compEl, m.color.divisor) || 1; }
        return { m, values, indicator: m.indicator && this.series(name, m.indicator.port, m.indicator.name) };
      });
      // Movables may be placed relative to another movable (nested groups)
      for (const mv of movs) {
        const parent = mv.m.relative > -1 ? movs.find(o => o.m.idx === mv.m.relative)?.g : null;
        mv.g = svg('g', {}, parent || layer);
        const s = size(mv.m.icon);
        if (s) mv.img = svg('image', { href: app.animation.base + mv.m.icon, width: s.w, height: s.h, preserveAspectRatio: 'none' }, mv.g);
        if (mv.m.color && mv.img) {
          mv.filter = svg('filter', { id: `anim-${this.comps.length}-${mv.m.idx}`, 'color-interpolation-filters': 'sRGB' }, mv.g);
          mv.matrix = svg('feColorMatrix', { type: 'matrix' }, mv.filter);
          mv.img.setAttribute('filter', `url(#${mv.filter.id})`);
        }
      }
      this.comps.push({ compEl, it, base, movs });
    }
    // Hydraulic connectors: pressure colour and moving dashes (start port data, or end if start is a multiport)
    for (const c of this.model.connections()) {
      let { a, b } = this.model.connEnds(c);
      const startEl = this.model.find(a.comp);
      const ip = this.ifaces[startEl?.getAttribute('typename')]?.ports.find(p => p.name === a.port);
      const other = this.ifaces[this.model.find(b.comp)?.getAttribute('typename')]?.ports.find(p => p.name === b.port);
      if ((ip?.nodeType || other?.nodeType) !== 'NodeHydraulic' || ip?.portType === 'ReadPortType' || other?.portType === 'ReadPortType') continue;
      const src = ip?.portType === 'PowerMultiportType' ? b : a;
      const pressure = this.series(src.comp, src.port, 'Pressure'), flow = this.series(src.comp, src.port, 'Flow');
      if (!pressure || !flow) continue;
      const cqs = startEl?.getAttribute('cqstype') || this.ifaces[startEl?.getAttribute('typename')]?.cqs;
      this.wires.push({ conn: c, pressure, flow, dir: cqs === 'C' ? 1 : -1, offset: 0 });
    }
    this.diagram.svg.classList.add('animating');
  }

  get length() { return this.results.time.length; }
  timeAt(i) { return this.results.time[i]; }

  /** Show sample i (HopsanGUI AnimatedComponent::updateAnimation) */
  show(i) {
    this.index = Math.max(0, Math.min(this.length - 1, i));
    const k = this.index;
    const portOverride = new Map();
    for (const { compEl, it, base, movs } of this.comps) {
      const matrices = new Map();
      for (const mv of movs) {
        const { m, values } = mv;
        if (!values.length) continue;
        const d = values.map(v => v ? v[k] : 0);
        d.push(0);
        let x = m.start.x, y = m.start.y, rot = m.start.a;
        for (const mo of m.movement) {
          const v = d[mo.idx] ?? 0;
          x -= v * mo.x * mo.mul / mo.div;
          y -= v * mo.y * mo.mul / mo.div;
          rot -= v * mo.a * mo.mul / mo.div;
        }
        let sx = 1, sy = 1;
        if (m.resize.length) {
          let tx = 1, ty = 1, cx = false, cy = false;
          for (const r of m.resize) {
            const v = (r.idx1 !== r.idx2 && r.idx2 > 0) ? (d[r.idx1] ?? 0) + (d[r.idx2] ?? 0) : (d[r.idx1] ?? 0);
            if (r.x) { tx *= r.x * v * r.mul / r.div; cx = true; }
            if (r.y) { ty *= r.y * v * r.mul / r.div; cy = true; }
          }
          sx = m.initScale.x - (cx ? tx : 0);
          sy = m.initScale.y - (cy ? ty : 0);
        }
        // Qt: transform() (scale), then rotation about the origin point, then pos
        const ox = m.origin.x, oy = m.origin.y, r = rot * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
        const local = mul(mul([ 1, 0, 0, 1, x + ox, y + oy ], [ cos, sin, -sin, cos, 0, 0 ]), mul([ 1, 0, 0, 1, -ox, -oy ], [ sx, 0, 0, sy, 0, 0 ]));
        mv.g.setAttribute('transform', `matrix(${local.join(' ')})`);
        const parentM = m.relative > -1 ? matrices.get(m.relative) : null;
        matrices.set(m.idx, parentM ? mul(parentM, local) : local);
        if (m.color && mv.matrix) {
          const c = m.color, v = d[c.idx] ?? 0, f = v * c.mul / c.div;
          const ch = (init, rate) => rate ? Math.max(0, Math.min(255, init - Math.trunc(rate * f))) : init;
          const rr = ch(c.init.r, c.r) / 255, gg = ch(c.init.g, c.g) / 255, bb = ch(c.init.b, c.b) / 255;
          const a = ch(c.init.a || 255, c.a) / 255;
          // QGraphicsColorizeEffect: greyscale, then screen-blended with the colour
          const row = cc => `${0.299 * (1 - cc)} ${0.587 * (1 - cc)} ${0.114 * (1 - cc)} 0 ${cc}`;
          mv.matrix.setAttribute('values', `${row(rr)} ${row(gg)} ${row(bb)} 0 0 0 1 0`);
          mv.g.setAttribute('opacity', a);
        }
        if (mv.indicator) mv.g.setAttribute('visibility', mv.indicator[k] > 0.5 ? 'visible' : 'hidden');
        for (const p of m.movingPorts) {
          const q = apply(matrices.get(m.idx), p.x, p.y);
          portOverride.set(it.info.name + '\u0000' + p.port, { lx: q.x - base.w / 2, ly: q.y - base.h / 2 });
        }
      }
    }
    if (portOverride.size || this.diagram.portOverride?.size) {
      this.diagram.portOverride = portOverride;
      this.diagram.renderWires();
    }
    this.styleWires(k);
  }

  /** AnimatedConnector::updateAnimation */
  styleWires(k) {
    const paths = new Map([ ...this.diagram.gWires.querySelectorAll('path.wire') ].map(p => [ p.__conn, p ]));
    const { pMin, pMax, flowSpeed } = this.system;
    for (const w of this.wires) {
      const path = paths.get(w.conn);
      if (!path) continue;
      const red = Math.max(0, Math.min(255, Math.round(255 * (w.pressure[k] - pMin) / (0.8 * pMax - pMin))));
      w.offset += w.dir * flowSpeed * w.flow[k];
      path.style.stroke = `rgb(${red},0,${255 - red})`;
      path.style.strokeDasharray = '3 7';            // Qt dash pattern 1.5/3.5 in units of the 2px pen width
      path.style.strokeDashoffset = String(2 * w.offset);  // Qt and SVG dash offsets run the same way
    }
  }

  stop() {
    for (const { it } of this.comps) {
      it.body.querySelector('g.anim')?.remove();
      it.body.querySelector('image.icon')?.removeAttribute('visibility');
    }
    this.diagram.portOverride = null;
    this.diagram.svg.classList.remove('animating');
    this.diagram.render();
  }
}
