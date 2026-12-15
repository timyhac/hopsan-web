// SVG schematic editor for a HopsanModel, drawing components with Hopsan's own icons and
// port placement (from the component appearance XML files).
import { embeddedAppearance, appearanceOf, appearanceKey } from './model.js';
import { embeddedIcon } from './userlib.js';
import * as editing from './editing.js';

const CLIP_KEY = 'hopsan-web:clipboard';
const clipboard = {
  get() { try { return localStorage.getItem(CLIP_KEY) ?? this.mem; } catch { return this.mem; } },
  set(v) { this.mem = v; try { localStorage.setItem(CLIP_KEY, v); } catch { /* memory only */ } },
};

const SVGNS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [ k, v ] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const NODE_CLASS = {
  NodeHydraulic: 'hyd', NodeMechanic: 'mech', NodeMechanicRotational: 'mech', NodeSignal: 'sig',
  NodeElectric: 'elec', NodePneumatic: 'pneu', NodeEmpty: 'other',
};
const NODE_COLOR = { hyd: '#1f63c6', mech: '#2f8a3f', sig: '#6b7380', elec: '#b8642a', pneu: '#7d4fb5', other: '#8a8f98' };

export class Diagram {
  constructor(svg, { appearance, ifaces, hooks }) {
    this.svg = svg;
    this.appearance = appearance;   // type -> appearance (icons, ports)
    this.ifaces = ifaces;           // type -> core interface (ports, params)
    this.hooks = hooks;             // {before(label), after(label), select(sel), enter(el), portClick(comp, port, ev)}
    this.view = { x: 0, y: 0, k: 1 };
    this.sel = { comps: new Set(), conn: null };
    // View options (HopsanGUI's View menu): names: null = as saved in the model, true/false = all
    this.options = { names: null, signals: true, unconnected: false };
    this.items = new Map();         // component element -> {g, info}
    this.root = el('g', {}, svg);
    this.gText = el('g', {}, this.root);
    this.gWires = el('g', {}, this.root);
    this.gComps = el('g', {}, this.root);
    this.gOverlay = el('g', {}, this.root);
    this.tooltip = Object.assign(document.createElement('div'), { className: 'tooltip' });
    document.body.appendChild(this.tooltip);
    this.bindEvents();
    // Re-fit when the diagram area is resized (window resize, phone rotation), unless the user
    // has zoomed or panned since the last fit.
    this.userView = false;
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => { if (this.model && !this.userView) this.fit(); }).observe(svg);
    }
  }

  setModel(model, { fit = true } = {}) {
    this.model = model;
    this.sel = { comps: new Set(), conn: null };
    this.render();
    if (fit) this.fit();
    this.hooks.select(this.sel);
  }

  // ---------------- geometry ----------------
  info(compEl) {
    const tag = compEl.tagName;
    const type = tag === 'system' ? 'Subsystem' : compEl.getAttribute('typename');
    const name = compEl.getAttribute('name');
    if (tag === 'systemport') {
      return { name, type, tag, w: 20, h: 20, icon: null, ports: [ { name, x: 0, y: 0, a: 0, nodeClass: 'other', hidden: false } ] };
    }
    const app = (tag === 'systemport' ? null : appearanceOf(this.appearance, compEl)) || this.appearance.MissingComponent;
    const pick = a => a.icons.user || a.icons.iso || Object.values(a.icons)[0];
    // An editable copy of a library subsystem carries its library icon in the model
    const icon = (tag === 'system' && !app.linked && embeddedIcon(compEl)) || pick(app) || pick(this.appearance.MissingComponent);
    const w = icon.w * (icon.scale || 1), h = icon.h * (icon.scale || 1);
    const iface = this.ifaces[type];
    let ports;
    if (tag === 'system') {
      // A library subsystem has its library's ports; an external one whose library isn't loaded
      // gets ports for its connections, so they still show
      const placed = app.linked ? app.ports : embeddedAppearance(compEl)?.ports || {};
      ports = Object.entries(placed).map(([ n, p ]) => ({ name: n, ...p }));
      if (compEl.hasAttribute('external_path') && !app.linked) {
        const used = [ ...new Set(this.model.connections().flatMap(c => Object.values(this.model.connEnds(c)))
          .filter(e => e.comp === name && !placed[e.port]).map(e => e.port)) ];
        ports.push(...used.map((n, i) => ({ name: n, x: (i + 1) / (used.length + 1), y: 0, a: 270 })));
      }
    } else {
      const names = iface ? iface.ports.map(p => p.name) : Object.keys(app.ports);
      // Port positions: moved in this model (saved in the .hmf), else the library's
      const placed = { ...app.ports, ...editing.portOverrides(compEl) };
      // Ports the core has but the appearance file does not place: spread along the top edge
      const unplaced = names.filter(n => !placed[n]);
      ports = names.map(n => placed[n] ? { name: n, ...placed[n] }
        : { name: n, x: (unplaced.indexOf(n) + 1) / (unplaced.length + 1), y: 0, a: 270 });
    }
    const paramNames = new Set(iface?.params.map(p => p.name) || []);
    for (const p of ports) {
      const ip = iface?.ports.find(q => q.name === p.name);
      p.nodeType = ip?.nodeType;
      p.portType = ip?.portType;
      p.nodeClass = NODE_CLASS[ip?.nodeType] || 'other';
      p.lx = p.x * w - w / 2;
      p.ly = p.y * h - h / 2;
      // Input-variable ports (with a "<port>#Value" default parameter) are hidden until connected, as in Hopsan
      p.inputVariable = paramNames.has(p.name + '#Value');
    }
    return { name, type, tag, w, h, icon, ports, iface, app };
  }

  /** Scene position + outward direction of a port */
  portScene(compEl, info, port) {
    const pose = this.model.pose(compEl);
    // Hopsan rotates the icon first, then mirrors it horizontally in scene space
    const lx = port.lx ?? 0, ly = port.ly ?? 0;
    const r = pose.a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const ar = ((port.a ?? 0) + pose.a) * Math.PI / 180;
    const f = pose.flipped ? -1 : 1;
    return { x: pose.x + f * (lx * c - ly * s), y: pose.y + lx * s + ly * c, dx: f * Math.cos(ar), dy: Math.sin(ar) };
  }

  findPort(compName, portName) {
    for (const [ compEl, it ] of this.items) {
      if (it.info.name !== compName) continue;
      const port = it.info.ports.find(p => p.name === portName);
      // During animation, ports on moving parts follow them (Animator sets portOverride)
      const moved = this.portOverride?.get(compName + '\u0000' + portName);
      if (port) return { compEl, info: it.info, port, pos: this.portScene(compEl, it.info, moved ? { ...port, ...moved } : port) };
    }
    return null;
  }

  // ---------------- rendering ----------------
  render() {
    const m = this.model;
    this.items.clear();
    this.gComps.replaceChildren();
    this.gText.replaceChildren();
    const connected = new Set();
    for (const c of m.connections()) {
      const { a, b } = m.connEnds(c);
      connected.add(a.comp + '\u0000' + a.port);
      connected.add(b.comp + '\u0000' + b.port);
    }
    const opt = this.options;
    // Text boxes: selectable, movable, editable items (pose is their top-left corner)
    for (const tbEl of m.objects().filter(e => e.tagName === 'textboxwidget')) {
      const t = editing.textBox(tbEl);
      const g = el('g', { class: 'comp textbox' }, this.gText);
      const body = el('g', {}, g);
      el('rect', { x: 0, y: 0, width: t.w, height: t.h, rx: 2, fill: 'transparent', stroke: t.border ? t.borderColor : 'none',
        'stroke-width': 1.5, 'data-comp': '1', class: 'icon' }, body);
      const tx = el('text', { x: 6, y: 16, class: 'textbox-text', fill: t.color }, body);
      t.text.split('\n').forEach((line, i) => { el('tspan', { x: 6, dy: i ? 15 : 0 }, tx).textContent = line; });
      el('rect', { class: 'sel', x: -4, y: -4, width: t.w + 8, height: t.h + 8, rx: 3 }, body);
      g.__comp = tbEl;
      this.items.set(tbEl, { g, body, info: { name: '', type: 'TextBox', tag: 'textboxwidget', w: t.w, h: t.h, ports: [] } });
      this.placeComp(tbEl);
    }
    for (const compEl of m.components()) {
      const info = this.info(compEl);
      if (!opt.signals && info.tag === 'component' && info.iface?.cqs === 'S') continue;   // View: hide signal components
      const g = el('g', { class: 'comp' }, this.gComps);
      const body = el('g', {}, g);
      if (info.icon) {
        el('image', { href: info.icon.path, x: -info.w / 2, y: -info.h / 2, width: info.w, height: info.h,
          preserveAspectRatio: 'none', class: 'icon', 'data-comp': '1' }, body);
      } else {
        el('circle', { r: 7, fill: '#fff', stroke: '#555', 'stroke-width': 1.5, class: 'icon', 'data-comp': '1' }, body);
      }
      el('rect', { class: 'sel', x: -info.w / 2 - 4, y: -info.h / 2 - 4, width: info.w + 8, height: info.h + 8, rx: 3 }, body);
      for (const p of info.ports) {
        const isConn = connected.has(info.name + '\u0000' + p.name);
        const hidden = p.inputVariable && !isConn;
        const unconnected = opt.unconnected && !isConn && !p.inputVariable && info.tag !== 'systemport';
        const circ = el('circle', { cx: p.lx, cy: p.ly, r: unconnected ? 4.5 : 3.5, fill: NODE_COLOR[p.nodeClass],
          class: 'port' + (hidden ? ' hidden' : '') + (unconnected ? ' unconnected' : ''), 'data-port': p.name }, body);
        circ.__port = p;
      }
      const nt = compEl.querySelector(':scope > hopsangui > nametext');
      // The View option, when set, overrides the model's per-component name visibility
      if (opt.names ?? (!nt || nt.getAttribute('visible') !== '0')) {
        el('text', { class: 'name', x: 0, y: 0 }, g).textContent = info.name;
      }
      g.__comp = compEl;
      this.items.set(compEl, { g, body, info });
      this.placeComp(compEl);
    }
    this.renderWires();
    this.applySelection();
  }

  placeComp(compEl) {
    const it = this.items.get(compEl);
    const p = this.model.pose(compEl);
    if (it.info.tag === 'textboxwidget') { it.body.setAttribute('transform', `translate(${p.x} ${p.y})`); return; }
    it.body.setAttribute('transform', `translate(${p.x} ${p.y}) scale(${p.flipped ? -1 : 1} 1) rotate(${p.a})`);
    const label = it.g.querySelector('text.name');
    if (label) {
      const r = p.a * Math.PI / 180;
      const halfH = Math.abs(it.info.h * Math.cos(r)) / 2 + Math.abs(it.info.w * Math.sin(r)) / 2;
      label.setAttribute('x', p.x);
      label.setAttribute('y', p.y + halfH + 13);
    }
  }

  renderWires() {
    this.gWires.replaceChildren();
    for (const c of this.model.connections()) {
      const { a, b } = this.model.connEnds(c);
      const pa = this.findPort(a.comp, a.port), pb = this.findPort(b.comp, b.port);
      if (!pa || !pb) continue;
      const pts = this.wirePoints(c, pa.pos, pb.pos);
      const d = 'M' + pts.map(p => `${p.x},${p.y}`).join(' L');
      const cls = pa.port.nodeClass !== 'other' ? pa.port.nodeClass : pb.port.nodeClass;
      const path = el('path', { d, class: `wire ${cls}`, stroke: NODE_COLOR[cls] }, this.gWires);
      const hit = el('path', { d, class: 'wire-hit' }, this.gWires);
      hit.__conn = c;
      path.__conn = c;
      if (c === this.sel.conn) path.classList.add('selected');
    }
  }

  wirePoints(c, a, b) {
    const saved = this.model.connCoords(c);
    if (saved.length >= 2) {
      // Use Hopsan's stored route, snapping the ends to the current port positions
      const pts = saved.map(p => ({ ...p }));
      pts[0] = { x: a.x, y: a.y };
      pts[pts.length - 1] = { x: b.x, y: b.y };
      return pts;
    }
    return route(a, b);
  }

  applySelection() {
    for (const [ compEl, it ] of this.items) it.g.classList.toggle('selected', this.sel.comps.has(compEl));
    for (const p of this.gWires.querySelectorAll('path.wire')) p.classList.toggle('selected', p.__conn === this.sel.conn);
  }

  select(comps = [], conn = null) {
    this.sel = { comps: new Set(comps), conn };
    this.applySelection();
    this.hooks.select(this.sel);
  }

  // ---------------- view ----------------
  applyView() {
    const { x, y, k } = this.view;
    this.root.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
    this.svg.style.backgroundSize = `${20 * k}px ${20 * k}px`;
    this.svg.style.backgroundPosition = `${x}px ${y}px`;
  }

  fit() {
    const rect = this.svg.getBoundingClientRect();
    const boxes = [ ...this.items.values() ].map(it => it.g.getBBox());
    for (const t of this.gText.children) boxes.push(t.getBBox());
    if (!boxes.length || !rect.width) { this.view = { x: rect.width / 2 - 2500, y: rect.height / 2 - 2500, k: 1 }; this.applyView(); return; }
    const x0 = Math.min(...boxes.map(b => b.x)), y0 = Math.min(...boxes.map(b => b.y));
    const x1 = Math.max(...boxes.map(b => b.x + b.width)), y1 = Math.max(...boxes.map(b => b.y + b.height));
    const k = Math.min(2, Math.max(0.1, Math.min((rect.width - 60) / (x1 - x0 || 1), (rect.height - 60) / (y1 - y0 || 1))));
    this.view = { k, x: rect.width / 2 - k * (x0 + x1) / 2, y: rect.height / 2 - k * (y0 + y1) / 2 };
    this.userView = false;
    this.applyView();
  }

  toScene(ev) {
    const r = this.svg.getBoundingClientRect();
    return { x: (ev.clientX - r.left - this.view.x) / this.view.k, y: (ev.clientY - r.top - this.view.y) / this.view.k };
  }

  nearestPort(pt, exclude) {
    let best = null, bestD = 12 / this.view.k;
    for (const [ compEl, it ] of this.items) {
      for (const port of it.info.ports) {
        if (exclude && exclude.compEl === compEl && exclude.port === port) continue;
        const pos = this.portScene(compEl, it.info, port);
        const d = Math.hypot(pos.x - pt.x, pos.y - pt.y);
        if (d < bestD) { bestD = d; best = { compEl, info: it.info, port, pos }; }
      }
    }
    return best;
  }

  // ---------------- editing ----------------
  /** Editing is off inside a library subsystem (HopsanGUI: "External Subsystem (editing disabled)") */
  editable() {
    if (!this.model.libraryView) return true;
    this.hooks.message?.('info', 'This library subsystem is read-only. Make an editable copy to change it.');
    return false;
  }

  change(label, fn) {
    this.hooks.before(label);
    fn();
    this.hooks.after(label);
  }

  addComponent(type, displayName, clientX, clientY, subtype) {
    if (!this.editable()) return;
    const iface = this.ifaces[type];
    const linked = this.appearance[appearanceKey(type, subtype)]?.linked;   // a library subsystem
    if (!iface && !linked) return;
    const p = this.toScene({ clientX, clientY });
    // Step aside from components already at this spot (e.g. repeated double-click adds)
    while (this.model.components().some(c => { const q = this.model.pose(c); return Math.abs(q.x - p.x) < 15 && Math.abs(q.y - p.y) < 15; })) {
      p.x += 40;
      p.y += 30;
    }
    let compEl;
    this.change('Add ' + displayName, () => {
      compEl = linked ? this.model.addLinkedSubsystem(linked, displayName, p.x, p.y) : this.model.addComponent(iface, displayName, p.x, p.y, subtype);
    });
    this.render();
    this.select([ compEl ]);
  }

  deleteSelection() {
    if (!this.editable()) return;
    if (!this.sel.comps.size && !this.sel.conn) return;
    this.change('Delete', () => {
      for (const c of this.sel.comps) {
        if (c.tagName === 'systemport') editing.removeSystemPort(this.model, c);
        this.model.remove(c);
      }
      if (this.sel.conn) this.sel.conn.remove();
    });
    this.render();
    this.select();
  }

  transformSelection(label, fn) {
    if (!this.editable()) return;
    if (!this.sel.comps.size) return;
    this.change(label, () => {
      for (const c of this.sel.comps) { fn(c, this.model.pose(c)); this.detachWires(c); }
    });
    this.render();
  }
  rotateSelection(deg = 90) { this.transformSelection('Rotate', (c, p) => this.model.setPose(c, { a: p.a + deg })); }
  flipSelection() { this.transformSelection('Flip', (c, p) => this.model.setPose(c, { flipped: !p.flipped })); }

  // ---- clipboard (components with the connections among them; shared across tabs and models) ----
  copySelection() {
    if (this.sel.comps.size) clipboard.set(editing.copy(this.model, [ ...this.sel.comps ]));
  }
  cutSelection() {
    if (!this.sel.comps.size) return;
    this.copySelection();
    this.deleteSelection();
  }
  paste(dx = 30, dy = 30) {
    if (!this.editable()) return;
    const xml = clipboard.get();
    if (!xml) return;
    let added = [];
    this.change('Paste', () => { added = editing.paste(this.model, xml, dx, dy); });
    this.render();
    this.select(added);
  }
  duplicateSelection() {
    if (!this.sel.comps.size) return;
    this.copySelection();
    this.paste();
  }

  // ---- arranging ----
  /** Run an editing operation on the selection as one undoable step */
  editSelection(label, fn, min = 1) {
    if (!this.editable()) return;
    const sel = [ ...this.sel.comps ];
    if (sel.length < min) { this.hooks.message?.('info', `${label}: select at least ${min} components.`); return; }
    this.change(label, () => {
      fn(sel);
      for (const c of sel) this.detachWires(c);
    });
    this.render();
  }
  align(axis) { this.editSelection(axis === 'x' ? 'Align vertically' : 'Align horizontally', s => editing.align(this.model, s, axis), 2); }
  distribute(axis) { this.editSelection(`Distribute ${axis === 'x' ? 'horizontally' : 'vertically'}`, s => editing.distribute(this.model, s, axis), 3); }
  groupSelection() {
    if (!this.editable()) return;
    const comps = [ ...this.sel.comps ].filter(c => c.tagName !== 'textboxwidget' && c.tagName !== 'systemport');
    if (!comps.length) { this.hooks.message?.('info', 'Group into subsystem: select the components to group.'); return; }
    const problem = editing.groupingProblem(this.model, comps, this.ifaces);
    if (problem) { this.hooks.message?.('warning', problem); return; }
    let sys;
    this.change('Group into subsystem', () => { sys = editing.groupIntoSubsystem(this.model, comps); });
    this.render();
    this.select([ sys ]);
  }

  // ---- adding at the centre of the view ----
  viewCenter() {
    const r = this.svg.getBoundingClientRect();
    return this.toScene({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
  }
  addTextBox() {
    if (!this.editable()) return;
    const p = this.viewCenter();
    let tb;
    this.change('Add text box', () => { tb = editing.addTextBox(this.model, p.x - 60, p.y - 15, 'Text'); });
    this.render();
    this.select([ tb ]);
  }
  addSystemPort() {
    if (!this.editable()) return;
    if (this.model.system === this.model.root) {
      this.hooks.message?.('info', 'System ports belong to subsystems: open a subsystem first (or group components into one).');
      return;
    }
    const p = this.viewCenter();
    let sp;
    this.change('Add system port', () => { sp = editing.addSystemPort(this.model, p.x, p.y); });
    this.render();
    this.select([ sp ]);
  }
  /** Select an element and centre the view on it (Find) */
  focusOn(compEl) {
    const r = this.svg.getBoundingClientRect(), p = this.model.pose(compEl);
    this.view.x = r.width / 2 - p.x * this.view.k;
    this.view.y = r.height / 2 - p.y * this.view.k;
    this.userView = true;
    this.applyView();
    this.select([ compEl ]);
  }

  /** Drop stored routes of wires attached to a component so they are re-routed. */
  detachWires(compEl) {
    const name = compEl.getAttribute('name');
    for (const c of this.model.connections()) {
      const { a, b } = this.model.connEnds(c);
      if (a.comp === name || b.comp === name) this.model.clearConnCoords(c);
    }
  }

  connect(from, to) {
    if (!this.editable()) return;
    if (from.compEl === to.compEl && from.port === to.port) return;
    const na = from.port.nodeType, nb = to.port.nodeType;
    if (na && nb && na !== nb) {
      this.hooks.message?.('warning', `Cannot connect ${from.info.name}.${from.port.name} (${na}) to ${to.info.name}.${to.port.name} (${nb}): different node types.`);
      return;
    }
    this.change('Connect', () => this.model.addConnection(
      { comp: from.info.name, port: from.port.name }, { comp: to.info.name, port: to.port.name }));
    this.render();
  }

  // ---------------- events ----------------
  bindEvents() {
    const svg = this.svg;
    let drag = null;
    // Two-finger pinch zoom (touch screens)
    const touches = new Map();
    let pinch = null;
    const pinchGeometry = () => {
      const [ a, b ] = touches.values(), r = svg.getBoundingClientRect();
      return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top } };
    };

    svg.addEventListener('pointerdown', ev => {
      svg.focus();
      this.hidePopup();
      if (ev.pointerType === 'touch') {
        touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        if (touches.size === 2) {   // second finger: abandon any one-finger drag and start pinching
          drag?.line?.remove();
          drag?.rect?.remove();
          if (drag?.kind === 'move' && drag.moved) this.hooks.after('Move');
          drag = null;
          svg.classList.remove('panning', 'wiring');
          pinch = { ...pinchGeometry(), ...this.view };
          return;
        }
      }
      const pt = this.toScene(ev);
      const t = ev.target;
      svg.setPointerCapture(ev.pointerId);
      // While animating the model is read-only: any drag pans
      if (ev.button === 1 || (ev.button === 0 && (ev.altKey || this.animating))) {
        drag = { kind: 'pan', sx: ev.clientX, sy: ev.clientY, vx: this.view.x, vy: this.view.y };
        svg.classList.add('panning');
        return;
      }
      if (ev.button !== 0) return;
      const compG = t.closest('.comp');
      if (t.dataset?.port && compG) {
        const compEl = compG.__comp;
        const it = this.items.get(compEl);
        const port = t.__port;
        drag = { kind: 'wire', from: { compEl, info: it.info, port, pos: this.portScene(compEl, it.info, port) }, moved: false, ev };
        drag.line = el('path', { class: 'temp-wire' }, this.gOverlay);
        svg.classList.add('wiring');
        return;
      }
      if (compG) {
        const compEl = compG.__comp;
        if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
          const s = new Set(this.sel.comps);
          s.has(compEl) ? s.delete(compEl) : s.add(compEl);
          this.select([ ...s ]);
        } else if (!this.sel.comps.has(compEl)) {
          this.select([ compEl ]);
        }
        // A plain click (no drag) on one item of a multi-selection narrows the selection to it
        const collapseTo = !(ev.ctrlKey || ev.metaKey || ev.shiftKey) && this.sel.comps.size > 1 ? compEl : null;
        drag = { kind: 'move', start: pt, moved: false, collapseTo, orig: [ ...this.sel.comps ].map(c => [ c, this.model.pose(c) ]) };
        return;
      }
      if (t.__conn) {
        this.select([], t.__conn);
        return;
      }
      if (ev.shiftKey) {
        drag = { kind: 'rubber', start: pt, rect: el('rect', { class: 'rubber' }, this.gOverlay) };
      } else {
        drag = { kind: 'pan', sx: ev.clientX, sy: ev.clientY, vx: this.view.x, vy: this.view.y, clickClear: true };
        svg.classList.add('panning');
      }
    });

    svg.addEventListener('pointermove', ev => {
      if (touches.has(ev.pointerId)) touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pinch && touches.size === 2) {
        const g = pinchGeometry();
        const k = Math.min(5, Math.max(0.05, pinch.k * g.dist / pinch.dist));
        // keep the scene point that was under the fingers' midpoint under the new midpoint
        const sx = (pinch.mid.x - pinch.x) / pinch.k, sy = (pinch.mid.y - pinch.y) / pinch.k;
        this.view = { k, x: g.mid.x - sx * k, y: g.mid.y - sy * k };
        this.userView = true;
        this.applyView();
        return;
      }
      if (!drag) { this.hover(ev); return; }
      const pt = this.toScene(ev);
      if (drag.kind === 'pan') {
        if (Math.abs(ev.clientX - drag.sx) + Math.abs(ev.clientY - drag.sy) > 3) drag.clickClear = false;
        this.view.x = drag.vx + ev.clientX - drag.sx;
        this.userView = true;
        this.view.y = drag.vy + ev.clientY - drag.sy;
        this.applyView();
      } else if (drag.kind === 'move') {
        const dx = pt.x - drag.start.x, dy = pt.y - drag.start.y;
        if (this.model.libraryView || (!drag.moved && Math.hypot(dx, dy) * this.view.k < 3)) return;
        if (!drag.moved) { this.hooks.before('Move'); drag.moved = true; for (const [ c ] of drag.orig) this.detachWires(c); }
        for (const [ c, p ] of drag.orig) {
          this.model.setPose(c, { x: p.x + dx, y: p.y + dy });
          this.placeComp(c);
        }
        this.renderWires();
      } else if (drag.kind === 'wire') {
        if (this.model.libraryView) return;   // read-only: a port click still lists its variables
        drag.moved = true;
        const target = this.nearestPort(pt, drag.from);
        const end = target ? target.pos : { ...pt, dx: 0, dy: 0 };
        const pts = route(drag.from.pos, target ? end : { ...pt, dx: -drag.from.pos.dx, dy: -drag.from.pos.dy });
        drag.line.setAttribute('d', 'M' + pts.map(p => `${p.x},${p.y}`).join(' L'));
      } else if (drag.kind === 'rubber') {
        const x = Math.min(pt.x, drag.start.x), y = Math.min(pt.y, drag.start.y);
        Object.entries({ x, y, width: Math.abs(pt.x - drag.start.x), height: Math.abs(pt.y - drag.start.y) })
          .forEach(([ k, v ]) => drag.rect.setAttribute(k, v));
        drag.end = pt;
      }
    });

    const finish = ev => {
      touches.delete(ev.pointerId);
      if (touches.size < 2) pinch = null;
      if (!drag) return;
      const d = drag;
      drag = null;
      svg.classList.remove('panning', 'wiring');
      if (d.kind === 'pan' && d.clickClear) this.select();
      if (d.kind === 'move' && d.moved) { this.hooks.after('Move'); this.render(); }
      if (d.kind === 'move' && !d.moved && d.collapseTo) this.select([ d.collapseTo ]);
      if (d.kind === 'wire') {
        d.line.remove();
        const target = d.moved ? this.nearestPort(this.toScene(ev), d.from) : null;
        if (target) this.connect(d.from, target);
        else if (!d.moved) this.hooks.portClick(d.from.info.name, d.from.port.name, ev);
      }
      if (d.kind === 'rubber') {
        d.rect.remove();
        if (d.end) {
          const x0 = Math.min(d.start.x, d.end.x), x1 = Math.max(d.start.x, d.end.x);
          const y0 = Math.min(d.start.y, d.end.y), y1 = Math.max(d.start.y, d.end.y);
          this.select([ ...this.items.keys() ].filter(c => {
            const p = this.model.pose(c);
            return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
          }));
        }
      }
    };
    svg.addEventListener('pointerup', finish);
    svg.addEventListener('pointercancel', finish);

    svg.addEventListener('dblclick', ev => {
      if (this.animating) return;
      // Pointer capture retargets dblclick to the <svg>, so look up what is under the pointer
      const hit = document.elementFromPoint?.(ev.clientX, ev.clientY) || ev.target;
      const compG = hit.closest?.('.comp');
      // (library subsystems open read-only, from their library: see app.js openSubsystem)
      if (compG && compG.__comp.tagName === 'system') this.hooks.enter(compG.__comp);
    });

    svg.addEventListener('wheel', ev => {
      ev.preventDefault();
      const r = svg.getBoundingClientRect();
      const mx = ev.clientX - r.left, my = ev.clientY - r.top;
      const k = Math.min(5, Math.max(0.05, this.view.k * Math.exp(-ev.deltaY * 0.0015)));
      this.view.x = mx - (mx - this.view.x) * k / this.view.k;
      this.view.y = my - (my - this.view.y) * k / this.view.k;
      this.view.k = k;
      this.userView = true;
      this.applyView();
    }, { passive: false });

    svg.addEventListener('pointerleave', () => { this.tooltip.style.display = 'none'; });

    svg.addEventListener('dragover', ev => { ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; });
    svg.addEventListener('drop', ev => {
      ev.preventDefault();
      if (this.animating) return;
      const data = ev.dataTransfer.getData('application/x-hopsan-component');
      if (!data) return;
      const { type, name, subtype } = JSON.parse(data);
      this.addComponent(type, name, ev.clientX, ev.clientY, subtype);
    });

    svg.addEventListener('keydown', ev => {
      if (this.animating) { if (ev.key === 'Home') this.fit(); return; }
      if (ev.key === 'Delete' || ev.key === 'Backspace') { this.deleteSelection(); ev.preventDefault(); }
      else if (ev.key === 'r' || ev.key === 'R') this.rotateSelection(ev.shiftKey ? -90 : 90);
      else if (ev.key === 'f' || ev.key === 'F') this.flipSelection();
      else if (ev.key === 'Home') this.fit();
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'd') { ev.preventDefault(); this.duplicateSelection(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'c') { ev.preventDefault(); this.copySelection(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'x') { ev.preventDefault(); this.cutSelection(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'v') { ev.preventDefault(); this.paste(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'g') { ev.preventDefault(); this.groupSelection(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'a') { ev.preventDefault(); this.select([ ...this.items.keys() ]); }
      else if (ev.key === 'Escape') this.select();
    });
  }

  hover(ev) {
    const t = ev.target;
    let text = null;
    if (t.dataset?.port) {
      const p = t.__port;
      const it = this.items.get(t.closest('.comp').__comp);
      const ip = it.info.iface?.ports.find(q => q.name === p.name);
      text = `${it.info.name}.${p.name}\n${ip?.nodeType ?? ''} ${ip?.portType ?? ''}${ip?.description ? '\n' + ip.description : ''}`;
    } else if (t.closest?.('.comp')) {
      const it = this.items.get(t.closest('.comp').__comp);
      const cqs = it.info.iface?.cqs;
      text = `${it.info.name}\n${it.info.type}${/^[CQS]$/.test(cqs) ? ` (${cqs}-type)` : ''}`;
    }
    if (!text) { this.tooltip.style.display = 'none'; return; }
    this.tooltip.textContent = text;
    Object.assign(this.tooltip.style, { display: 'block', left: ev.clientX + 14 + 'px', top: ev.clientY + 14 + 'px' });
  }

  hidePopup() { this.hooks.hidePopup?.(); }
}

/** Orthogonal route between two ports given their outward directions. */
export function route(a, b) {
  const s = 15;
  const a1 = { x: a.x + Math.round(a.dx) * s, y: a.y + Math.round(a.dy) * s };
  const b1 = { x: b.x + Math.round(b.dx) * s, y: b.y + Math.round(b.dy) * s };
  const ah = Math.abs(a.dx) >= Math.abs(a.dy), bh = Math.abs(b.dx) >= Math.abs(b.dy);
  let mid;
  if (ah && bh) { const mx = (a1.x + b1.x) / 2; mid = [ { x: mx, y: a1.y }, { x: mx, y: b1.y } ]; }
  else if (!ah && !bh) { const my = (a1.y + b1.y) / 2; mid = [ { x: a1.x, y: my }, { x: b1.x, y: my } ]; }
  else if (ah) mid = [ { x: b1.x, y: a1.y } ];
  else mid = [ { x: a1.x, y: b1.y } ];
  return [ { x: a.x, y: a.y }, a1, ...mid, b1, { x: b.x, y: b.y } ];
}
