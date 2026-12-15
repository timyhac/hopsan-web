// Hopsan model (.hmf) document wrapper. The XML DOM is the single source of truth: the diagram,
// property panel and source view all read and edit it, and it is sent verbatim to HopsanCore.
// Unknown elements (plot setups, optimization settings, animation, ...) are preserved untouched.

const EMPTY_MODEL = `<?xml version="1.0" encoding="UTF-8"?>
<hopsanmodelfile hmfversion="0.4" hopsanguiversion="web" hopsancoreversion="">
  <requirements>
    <componentlibrary>HopsanDefaultComponentLibrary</componentlibrary>
  </requirements>
  <info/>
  <system typename="Subsystem" name="Untitled" cqstype="UndefinedCQSType" subtypename="" disabled="false" locked="false">
    <simulationtime start="0" stop="10" timestep="0.001" inherit_timestep="true"/>
    <simulationlogsettings numsamples="2048" starttime="0"/>
    <parameters/>
    <aliases/>
    <hopsangui>
      <pose x="0" y="0" flipped="false" a="0"/>
      <nametext position="0" visible="0"/>
      <viewport x="2500" y="2500" zoom="1"/>
    </hopsangui>
    <objects/>
    <connections/>
  </system>
</hopsanmodelfile>`;

const kids = (el, tag) => el ? [ ...el.children ].filter(c => c.tagName === tag) : [];
const kid = (el, tag) => kids(el, tag)[0] || null;
const DEFAULT_CORE_VERSION = '2.0.0';
// Names HopsanCore reserves in every system (ComponentSystem.cpp)
const RESERVED_NAMES = [ 'self', 'Time', 'time', 'Frequency', 'frequency' ];

export class HopsanModel {
  static coreVersion = DEFAULT_CORE_VERSION;

  constructor(xmlText = EMPTY_MODEL) {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const err = doc.querySelector('parsererror');
    if (err) throw new Error('Invalid XML: ' + err.textContent.trim().split('\n')[0]);
    const root = doc.documentElement;
    if (root.tagName !== 'hopsanmodelfile') throw new Error('Not a Hopsan model file (expected <hopsanmodelfile>)');
    this.doc = doc;
    this.root = kid(root, 'system');
    if (!this.root) throw new Error('Model file has no <system>');
    this.path = [ this.root ];          // subsystem navigation stack
  }

  /** coreVersion: HopsanCore version string (the hmf loader rejects models without one) */
  static empty(coreVersion = HopsanModel.coreVersion) {
    return new HopsanModel(EMPTY_MODEL.replace('hopsancoreversion=""', `hopsancoreversion="${coreVersion}"`));
  }

  serialize() {
    let s = new XMLSerializer().serializeToString(this.doc);
    if (!s.startsWith('<?xml')) s = '<?xml version="1.0" encoding="UTF-8"?>\n' + s;
    return s;
  }

  get system() { return this.path.at(-1); }
  get name() { return this.root.getAttribute('name'); }
  set name(v) { this.root.setAttribute('name', v); }

  enter(subsystemEl) { this.path.push(subsystemEl); }
  /** The library subsystem being looked at (userlib.libraryView), when the view is inside one: read-only */
  get libraryView() { return this.path.find(e => e.__library) || null; }
  goUp(level) { this.path.length = Math.max(1, level + 1); }

  // ---------- simulation settings (top-level system) ----------
  get simTime() {
    const st = kid(this.root, 'simulationtime');
    const log = kid(this.root, 'simulationlogsettings');
    return {
      start: st?.getAttribute('start') ?? '0', stop: st?.getAttribute('stop') ?? '10',
      timestep: st?.getAttribute('timestep') ?? '0.001', samples: log?.getAttribute('numsamples') ?? '2048',
    };
  }
  setSimTime({ start, stop, timestep, samples }) {
    const st = this.ensure(this.root, 'simulationtime', true);
    if (start != null) st.setAttribute('start', start);
    if (stop != null) st.setAttribute('stop', stop);
    if (timestep != null) st.setAttribute('timestep', timestep);
    if (samples != null) this.ensure(this.root, 'simulationlogsettings', true).setAttribute('numsamples', samples);
  }

  get description() { return kid(kid(this.doc.documentElement, 'info'), 'description')?.textContent ?? ''; }
  set description(v) {
    const info = this.ensure(this.doc.documentElement, 'info');
    this.ensure(info, 'description').textContent = v;
  }

  // ---------- objects ----------
  objects(sys = this.system) { return [ ...(kid(sys, 'objects')?.children || []) ]; }
  components(sys = this.system) {
    return this.objects(sys).filter(e => [ 'component', 'system', 'systemport' ].includes(e.tagName));
  }
  find(name, sys = this.system) { return this.components(sys).find(e => e.getAttribute('name') === name) || null; }

  pose(el) {
    const p = kid(kid(el, 'hopsangui'), 'pose');
    return { x: +(p?.getAttribute('x') ?? 0), y: +(p?.getAttribute('y') ?? 0),
      a: +(p?.getAttribute('a') ?? 0), flipped: p?.getAttribute('flipped') === 'true' };
  }
  setPose(el, { x, y, a, flipped }) {
    const p = this.ensure(this.ensure(el, 'hopsangui', true), 'pose', true);
    if (x != null) p.setAttribute('x', round(x));
    if (y != null) p.setAttribute('y', round(y));
    if (a != null) p.setAttribute('a', String(((a % 360) + 360) % 360));
    if (flipped != null) p.setAttribute('flipped', String(flipped));
  }

  /** Parameters stored in the file for this element: [{name, value, unit, type}] */
  params(el) {
    return kids(kid(el, 'parameters'), 'parameter').map(p => ({
      name: p.getAttribute('name'), value: p.getAttribute('value'),
      unit: p.getAttribute('unit') || '', type: p.getAttribute('type') || 'double',
    }));
  }
  setParam(el, name, value, meta = {}) {
    const ps = this.ensure(el, 'parameters', true);
    let p = kids(ps, 'parameter').find(p => p.getAttribute('name') === name);
    if (!p) {
      p = this.doc.createElement('parameter');
      p.setAttribute('name', name);
      p.setAttribute('type', meta.type || 'double');
      if (meta.unit) p.setAttribute('unit', meta.unit);
      ps.appendChild(p);
    }
    p.setAttribute('value', value);
  }

  uniqueName(base, sys = this.system) {
    const clean = (base || 'Component').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'Component';
    const taken = new Set([ ...RESERVED_NAMES, ...this.components(sys).map(e => e.getAttribute('name')) ]);
    if (!taken.has(clean)) return clean;
    for (let i = 1; ; i++) if (!taken.has(`${clean}_${i}`)) return `${clean}_${i}`;
  }

  /** Add a component from the core library interface (ports/params with defaults). */
  addComponent(iface, displayName, x, y, subtype = '') {
    const el = this.doc.createElement('component');
    el.setAttribute('typename', iface.type);
    el.setAttribute('subtypename', subtype);
    el.setAttribute('name', this.uniqueName(displayName || iface.type));
    el.setAttribute('cqstype', iface.cqs);
    el.setAttribute('disabled', 'false');
    el.setAttribute('locked', 'false');
    const ps = this.doc.createElement('parameters');
    for (const p of iface.params) {
      const pe = this.doc.createElement('parameter');
      pe.setAttribute('name', p.name);
      pe.setAttribute('value', p.value);
      pe.setAttribute('type', p.type || 'double');
      if (p.unit) pe.setAttribute('unit', p.unit);
      ps.appendChild(pe);
    }
    el.appendChild(ps);
    const ports = this.doc.createElement('ports');
    for (const p of iface.ports) {
      const pe = this.doc.createElement('port');
      pe.setAttribute('name', p.name);
      pe.setAttribute('nodetype', p.nodeType);
      ports.appendChild(pe);
    }
    el.appendChild(ports);
    this.ensure(this.system, 'objects', true).appendChild(el);
    this.setPose(el, { x, y, a: 0, flipped: false });
    return el;
  }

  /**
   * Add a library subsystem (userlib.js), linked as HopsanGUI does: the model keeps its subtype, the
   * path of the library's .hmf and its parameter values; the contents stay in the library.
   */
  addLinkedSubsystem(lib, displayName, x, y) {
    const el = this.doc.createElement('system');
    el.setAttribute('typename', 'Subsystem');
    el.setAttribute('subtypename', lib.subtype);
    el.setAttribute('name', this.uniqueName(displayName || lib.subtype));
    el.setAttribute('cqstype', lib.cqs);
    el.setAttribute('disabled', 'false');
    el.setAttribute('locked', 'false');
    el.setAttribute('external_path', lib.hmf);
    el.appendChild(this.doc.createElement('parameters'));
    for (const p of lib.params) this.setParam(el, p.name, p.value, p);
    this.ensure(this.system, 'objects', true).appendChild(el);
    this.setPose(el, { x, y, a: 0, flipped: false });
    return el;
  }

  rename(el, newName, sys = this.system) {
    const old = el.getAttribute('name');
    const name = this.uniqueName(newName, sys);
    if (name === old) return old;
    el.setAttribute('name', name);
    for (const c of this.connections(sys)) {
      for (const end of [ 'start', 'end' ]) if (c.getAttribute(end + 'component') === old) c.setAttribute(end + 'component', name);
    }
    return name;
  }

  /**
   * HopsanCore reserves some names (e.g. "Time") and silently renames clashing components on load,
   * which breaks their connections. Older models use them, so rename here (connections included).
   * Returns [{from, to}] for each rename.
   */
  fixReservedNames() {
    const renamed = [];
    for (const sys of [ this.root, ...this.root.querySelectorAll('system') ]) {
      for (const el of this.components(sys)) {
        const name = el.getAttribute('name');
        if (RESERVED_NAMES.includes(name)) renamed.push({ from: name, to: this.rename(el, name, sys) });
      }
    }
    return renamed;
  }

  remove(el) {
    const name = el.getAttribute('name');
    for (const c of this.connections()) {
      if (c.getAttribute('startcomponent') === name || c.getAttribute('endcomponent') === name) c.remove();
    }
    el.remove();
  }

  /** Deep-copy an element into the current system under a fresh name, offset by (dx, dy). */
  duplicate(el, dx = 30, dy = 30) {
    const copy = el.cloneNode(true);
    copy.setAttribute('name', this.uniqueName(el.getAttribute('name')));
    kid(this.system, 'objects').appendChild(copy);
    const p = this.pose(el);
    this.setPose(copy, { x: p.x + dx, y: p.y + dy });
    return copy;
  }

  // ---------- connections ----------
  connections(sys = this.system) { return kids(kid(sys, 'connections'), 'connect'); }
  connEnds(c) {
    return { a: { comp: c.getAttribute('startcomponent'), port: c.getAttribute('startport') },
      b: { comp: c.getAttribute('endcomponent'), port: c.getAttribute('endport') } };
  }
  connCoords(c) {
    return kids(kid(kid(c, 'hopsangui'), 'coordinates'), 'coordinate').map(e => ({ x: +e.getAttribute('x'), y: +e.getAttribute('y') }));
  }
  clearConnCoords(c) {
    const g = kid(c, 'hopsangui');
    if (g) { kid(g, 'coordinates')?.remove(); kid(g, 'geometries')?.remove(); }
  }
  addConnection(a, b) {
    const c = this.doc.createElement('connect');
    c.setAttribute('startcomponent', a.comp);
    c.setAttribute('startport', a.port);
    c.setAttribute('endcomponent', b.comp);
    c.setAttribute('endport', b.port);
    this.ensure(this.system, 'connections', true).appendChild(c);
    return c;
  }
  isConnected(comp, port) {
    return this.connections().some(c => {
      const { a, b } = this.connEnds(c);
      return (a.comp === comp && a.port === port) || (b.comp === comp && b.port === port);
    });
  }

  // ---------- system parameters ----------
  systemParams(sys = this.system) { return this.params(sys); }

  // ---------- helpers ----------
  ensure(parent, tag, first = false) {
    let e = kid(parent, tag);
    if (!e) {
      e = this.doc.createElement(tag);
      if (first && parent.firstElementChild && tag !== 'objects' && tag !== 'connections') parent.insertBefore(e, parent.firstElementChild);
      else parent.appendChild(e);
    }
    return e;
  }
}

/** Library appearances are keyed by type, plus subtype for variants (e.g. a momentary switch) */
export const appearanceKey = (type, subtype) => (subtype ? `${type}|${subtype}` : type);
/** Appearance of a model element: its subtype variant if there is one, else its type */
export function appearanceOf(appearance, el) {
  const type = el.tagName === 'system' ? 'Subsystem' : el.getAttribute('typename');
  return appearance[appearanceKey(type, el.getAttribute('subtypename'))] || appearance[type];
}

/** Subsystem appearance stored inside the model (<hopsangui><hopsanobjectappearance>) */
export function embeddedAppearance(el) {
  const mo = kid(kid(kid(el, 'hopsangui'), 'hopsanobjectappearance'), 'modelobject');
  if (!mo) return null;
  const ports = {};
  for (const p of kids(kid(mo, 'ports'), 'port')) {
    ports[p.getAttribute('name')] = { x: +p.getAttribute('x'), y: +p.getAttribute('y'), a: +(p.getAttribute('a') || 0) };
  }
  return { ports };
}

export function textWidgets(model) {
  return model.objects().filter(e => e.tagName === 'textboxwidget').map(e => {
    const g = kid(e, 'hopsangui');
    const pose = kid(g, 'pose'), t = kid(g, 'textobject'), size = kid(g, 'size'), line = kid(g, 'line');
    return {
      x: +(pose?.getAttribute('x') ?? 0), y: +(pose?.getAttribute('y') ?? 0),
      text: t?.getAttribute('text') ?? '', color: t?.getAttribute('fontcolor') || '#333',
      w: +(size?.getAttribute('width') ?? 0), h: +(size?.getAttribute('height') ?? 0),
      border: line?.getAttribute('visible') === '1' ? (line.getAttribute('color') || '#333') : null,
    };
  });
}

const round = v => String(Math.round(v * 100) / 100);
