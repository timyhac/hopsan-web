// Editing operations on a HopsanModel (.hmf DOM), mirroring HopsanGUI: copy/paste, align and
// distribute, grouping into a subsystem with system ports, text boxes, moving ports.

const kid = (el, tag) => el ? [ ...el.children ].find(c => c.tagName === tag) || null : null;
const kids = (el, tag) => el ? [ ...el.children ].filter(c => c.tagName === tag) : [];
const round = v => String(Math.round(v * 100) / 100);
const parse = xml => new DOMParser().parseFromString(xml, 'application/xml').documentElement;

// ---------- copy / paste ----------
/** Selected elements and the connections among them, as XML (works across models and tabs) */
export function copy(model, elements) {
  const names = new Set(elements.map(e => e.getAttribute('name')));
  const conns = model.connections().filter(c => {
    const { a, b } = model.connEnds(c);
    return names.has(a.comp) && names.has(b.comp);
  });
  const s = new XMLSerializer();
  return `<hopsanclipboard><objects>${elements.map(e => s.serializeToString(e)).join('')}</objects>` +
    `<connections>${conns.map(c => s.serializeToString(c)).join('')}</connections></hopsanclipboard>`;
}

/** Paste clipboard XML into the current system with fresh names, offset by (dx, dy). Returns the new elements. */
export function paste(model, xml, dx = 30, dy = 30) {
  const clip = parse(xml);
  if (clip.tagName !== 'hopsanclipboard') return [];
  const objects = model.ensure(model.system, 'objects', true);
  const renamed = new Map(), added = [];
  for (const src of [ ...(kid(clip, 'objects')?.children || []) ]) {
    const el = model.doc.importNode(src, true);
    const name = model.uniqueName(el.getAttribute('name'));
    renamed.set(el.getAttribute('name'), name);
    el.setAttribute('name', name);
    objects.appendChild(el);
    const p = model.pose(el);
    model.setPose(el, { x: p.x + dx, y: p.y + dy });
    added.push(el);
  }
  for (const src of [ ...(kid(clip, 'connections')?.children || []) ]) {
    const c = model.doc.importNode(src, true);
    for (const end of [ 'start', 'end' ]) c.setAttribute(end + 'component', renamed.get(c.getAttribute(end + 'component')));
    model.clearConnCoords(c);
    model.ensure(model.system, 'connections', true).appendChild(c);
  }
  return added;
}

// ---------- align / distribute (relative to the last selected, as HopsanGUI) ----------
export function align(model, elements, axis) {
  const ref = model.pose(elements.at(-1));
  for (const el of elements) model.setPose(el, axis === 'x' ? { x: ref.x } : { y: ref.y });
}
export function distribute(model, elements, axis) {
  if (elements.length < 3) return;
  const sorted = [ ...elements ].sort((a, b) => model.pose(a)[axis] - model.pose(b)[axis]);
  const first = model.pose(sorted[0])[axis], last = model.pose(sorted.at(-1))[axis];
  sorted.forEach((el, i) => model.setPose(el, { [axis]: first + (last - first) * i / (sorted.length - 1) }));
}

// ---------- subsystems ----------
const SUBSYSTEM = name => `<system typename="Subsystem" subtypename="" name="${name}" cqstype="UndefinedCQSType" disabled="false" locked="false">
  <simulationtime inherit_timestep="true"/>
  <simulationlogsettings numsamples="2048" starttime="0"/>
  <parameters/><aliases/>
  <hopsangui>
    <pose x="0" y="0" flipped="false" a="0"/>
    <nametext position="0" visible="1"/>
    <hopsanobjectappearance version="0.3"><modelobject typename="Subsystem" displayname="${name}"><ports/></modelobject></hopsanobjectappearance>
  </hopsangui>
  <objects/><connections/>
</system>`;
const SYSTEMPORT = name => `<systemport typename="HopsanGUIContainerPort" subtypename="" name="${name}" cqstype="hasNoCqsType" disabled="false" locked="false"><hopsangui><pose x="0" y="0" flipped="false" a="0"/></hopsangui></systemport>`;

function appearancePorts(sysEl) {
  const mo = kid(kid(kid(sysEl, 'hopsangui'), 'hopsanobjectappearance'), 'modelobject');
  let ports = kid(mo, 'ports');
  if (!ports) { ports = sysEl.ownerDocument.createElement('ports'); mo.appendChild(ports); }
  return ports;
}
/** Spread auto-placed ports evenly along the side they face (as HopsanGUI's autoplaced ports);
 *  ports the user placed by hand (not autoplaced) keep their positions. */
function placePorts(sysEl) {
  const ports = kids(appearancePorts(sysEl), 'port').filter(p => p.hasAttribute('side') || p.getAttribute('autoplaced') === 'true');
  const sides = { left: [], right: [], top: [], bottom: [] };
  const sideOf = p => p.getAttribute('side') || (+p.getAttribute('y') <= 0 ? 'top' : +p.getAttribute('y') >= 1 ? 'bottom' : +p.getAttribute('x') <= 0 ? 'left' : 'right');
  for (const p of ports) sides[sideOf(p)].push(p);
  for (const [ side, list ] of Object.entries(sides)) {
    list.forEach((p, i) => {
      const f = round((i + 1) / (list.length + 1));
      const [ x, y, a ] = { left: [ 0, f, 180 ], right: [ 1, f, 0 ], top: [ f, 0, 270 ], bottom: [ f, 1, 90 ] }[side];
      p.setAttribute('x', x); p.setAttribute('y', y); p.setAttribute('a', a);
      p.setAttribute('autoplaced', 'true');
      p.setAttribute('enabled', 'true');
      p.removeAttribute('side');
    });
  }
}

/**
 * Would these elements make a valid subsystem? HopsanCore (ComponentSystem::determineCQSType) needs the
 * ports at the boundary to be all C-type or all Q-type (signal ports don't count). Returns null if OK,
 * else a message.
 */
export function groupingProblem(model, elements, ifaces) {
  const names = new Set(elements.map(e => e.getAttribute('name')));
  const kinds = new Set();
  for (const c of model.connections()) {
    const { a, b } = model.connEnds(c);
    if (names.has(a.comp) === names.has(b.comp)) continue;
    const inside = names.has(a.comp) ? a : b;
    const el = model.find(inside.comp);
    const iface = ifaces[el.getAttribute('typename')];
    const port = iface?.ports.find(p => p.name === inside.port);
    if (!port || /Read|Write/.test(port.portType)) continue;
    const cqs = el.tagName === 'system' ? el.getAttribute('cqstype') : iface.cqs;
    if (cqs === 'C' || cqs === 'Q') kinds.add(cqs);
  }
  return kinds.size > 1
    ? 'These components would give the subsystem both C-type and Q-type ports at its boundary, which Hopsan does not allow (a subsystem must act as one C- or Q-type component). Include or leave out components so the boundary is all C or all Q.'
    : null;
}

/** Move the selected elements into a new subsystem; connections crossing the boundary go through system ports. */
export function groupIntoSubsystem(model, elements) {
  const names = new Set(elements.map(e => e.getAttribute('name')));
  const parent = model.system;
  const sysEl = model.doc.importNode(parse(SUBSYSTEM(model.uniqueName('Subsystem'))), true);
  const poses = elements.map(e => model.pose(e));
  const cx = poses.reduce((s, p) => s + p.x, 0) / poses.length, cy = poses.reduce((s, p) => s + p.y, 0) / poses.length;
  model.ensure(parent, 'objects', true).appendChild(sysEl);
  model.setPose(sysEl, { x: cx, y: cy });
  const objects = kid(sysEl, 'objects'), conns = kid(sysEl, 'connections');
  for (const el of elements) objects.appendChild(el);
  const pose = name => model.pose([ ...objects.children ].find(e => e.getAttribute('name') === name));
  const outer = name => model.find(name, parent);
  // One system port per inside port: several outside connections to the same port share it
  // (HopsanCore does not allow one power port connected to two system ports)
  const portFor = new Map();
  for (const c of model.connections(parent)) {
    const { a, b } = model.connEnds(c);
    const inA = names.has(a.comp), inB = names.has(b.comp);
    if (inA && inB) { conns.appendChild(c); continue; }
    if (!inA && !inB) continue;
    // Crossing connection: inside end -> system port; outside end -> the subsystem's port
    const [ inside, end ] = inA ? [ a, 'start' ] : [ b, 'end' ];
    const key = inside.comp + '\u0000' + inside.port;
    let portName = portFor.get(key);
    if (!portName) {
      portName = model.uniqueName('Port', sysEl);
      portFor.set(key, portName);
      const outsideEl = outer(inA ? b.comp : a.comp);
      const side = (outsideEl ? model.pose(outsideEl).x : cx) < cx ? 'left' : 'right';
      const sp = model.doc.importNode(parse(SYSTEMPORT(portName)), true);
      const ip = pose(inside.comp);
      objects.appendChild(sp);
      model.setPose(sp, { x: ip.x + (side === 'left' ? -90 : 90), y: ip.y });
      const inner = model.doc.createElement('connect');
      inner.setAttribute('startcomponent', portName);
      inner.setAttribute('startport', portName);
      inner.setAttribute('endcomponent', inside.comp);
      inner.setAttribute('endport', inside.port);
      conns.appendChild(inner);
      const ap = model.doc.createElement('port');
      ap.setAttribute('name', portName);
      ap.setAttribute('side', side);
      appearancePorts(sysEl).appendChild(ap);
    }
    c.setAttribute(end + 'component', sysEl.getAttribute('name'));
    c.setAttribute(end + 'port', portName);
    model.clearConnCoords(c);
  }
  placePorts(sysEl);
  return sysEl;
}

/** Add a system port to the subsystem currently shown (it appears on the subsystem's icon one level up). */
export function addSystemPort(model, x, y) {
  const sysEl = model.system;
  if (sysEl === model.root) return null;
  const name = model.uniqueName('Port', sysEl);
  const sp = model.doc.importNode(parse(SYSTEMPORT(name)), true);
  model.ensure(sysEl, 'objects', true).appendChild(sp);
  model.setPose(sp, { x, y });
  const ap = model.doc.createElement('port');
  ap.setAttribute('name', name);
  ap.setAttribute('side', 'right');
  appearancePorts(sysEl).appendChild(ap);
  placePorts(sysEl);
  return sp;
}
/** Rename a system port: inside connections, the subsystem's icon port and connections one level up */
export function renameSystemPort(model, spEl, newName) {
  const sysEl = model.system, old = spEl.getAttribute('name');
  const name = model.rename(spEl, newName, sysEl);
  if (name === old) return old;
  for (const c of model.connections(sysEl)) {
    for (const end of [ 'start', 'end' ]) if (c.getAttribute(end + 'component') === name && c.getAttribute(end + 'port') === old) c.setAttribute(end + 'port', name);
  }
  for (const p of kids(appearancePorts(sysEl), 'port')) if (p.getAttribute('name') === old) p.setAttribute('name', name);
  const parent = model.path.at(-2), sysName = sysEl.getAttribute('name');
  if (parent) {
    for (const c of model.connections(parent)) {
      for (const end of [ 'start', 'end' ]) if (c.getAttribute(end + 'component') === sysName && c.getAttribute(end + 'port') === old) c.setAttribute(end + 'port', name);
    }
  }
  return name;
}

/** When a system port is removed, drop it from its subsystem's icon (and connections to it outside). */
export function removeSystemPort(model, spEl) {
  const sysEl = model.system, name = spEl.getAttribute('name');
  for (const p of kids(appearancePorts(sysEl), 'port')) if (p.getAttribute('name') === name) p.remove();
  const parent = model.path.at(-2);
  if (parent) {
    for (const c of model.connections(parent)) {
      const { a, b } = model.connEnds(c);
      if ((a.comp === sysEl.getAttribute('name') && a.port === name) || (b.comp === sysEl.getAttribute('name') && b.port === name)) c.remove();
    }
  }
}

// ---------- text boxes ----------
export function addTextBox(model, x, y, text = 'Text') {
  const el = parse(`<textboxwidget><hopsangui><pose x="${round(x)}" y="${round(y)}"/>` +
    `<textobject text="" fontcolor="#2c3440" font="Sans,10" reflow="0"/><size width="160" height="40"/>` +
    `<line visible="1" color="#556b2f" style="solidline" width="1"/></hopsangui></textboxwidget>`);
  const imported = model.doc.importNode(el, true);
  model.ensure(model.system, 'objects', true).appendChild(imported);
  setTextBox(imported, { text });
  return imported;
}
export function textBox(el) {
  const g = kid(el, 'hopsangui');
  const t = kid(g, 'textobject'), size = kid(g, 'size'), line = kid(g, 'line'), pose = kid(g, 'pose');
  return { x: +(pose?.getAttribute('x') ?? 0), y: +(pose?.getAttribute('y') ?? 0),
    text: t?.getAttribute('text') ?? '', color: t?.getAttribute('fontcolor') || '#333',
    w: +(size?.getAttribute('width') ?? 0), h: +(size?.getAttribute('height') ?? 0),
    border: line?.getAttribute('visible') === '1', borderColor: line?.getAttribute('color') || '#333' };
}
export function setTextBox(el, { text, color, border, w, h, x, y }) {
  const g = kid(el, 'hopsangui');
  const t = kid(g, 'textobject'), size = kid(g, 'size'), line = kid(g, 'line'), pose = kid(g, 'pose');
  if (text != null) {
    t.setAttribute('text', text);
    // Grow the box to fit the text, as HopsanGUI does for unwrapped text
    const lines = text.split('\n');
    size.setAttribute('width', round(Math.max(+size.getAttribute('width') || 0, 7 * Math.max(...lines.map(l => l.length)) + 16)));
    size.setAttribute('height', round(Math.max(24, lines.length * 15 + 12)));
  }
  if (color != null) t.setAttribute('fontcolor', color);
  if (border != null && line) line.setAttribute('visible', border ? '1' : '0');
  if (w != null) size.setAttribute('width', round(w));
  if (h != null) size.setAttribute('height', round(h));
  if (x != null) pose.setAttribute('x', round(x));
  if (y != null) pose.setAttribute('y', round(y));
}

// ---------- moving ports (per-component appearance override, as HopsanGUI's Move Ports dialog) ----------
/** Port positions saved in the model for this component: {name: {x, y, a}} (fractions of the icon) */
export function portOverrides(el) {
  const out = {};
  for (const p of kids(kid(kid(kid(kid(el, 'hopsangui'), 'hopsanobjectappearance'), 'modelobject'), 'ports'), 'port')) {
    out[p.getAttribute('name')] = { x: +p.getAttribute('x'), y: +p.getAttribute('y'), a: +(p.getAttribute('a') || 0) };
  }
  return out;
}
export function setPortOverride(model, el, name, { x, y, a }) {
  const g = model.ensure(el, 'hopsangui');
  const app = model.ensure(g, 'hopsanobjectappearance');
  app.setAttribute('version', '0.3');
  const mo = model.ensure(app, 'modelobject');
  mo.setAttribute('typename', el.getAttribute('typename'));
  mo.setAttribute('displayname', el.getAttribute('name'));
  const ports = model.ensure(mo, 'ports');
  let p = kids(ports, 'port').find(p => p.getAttribute('name') === name);
  if (!p) { p = model.doc.createElement('port'); p.setAttribute('name', name); ports.appendChild(p); }
  p.setAttribute('x', round4(x)); p.setAttribute('y', round4(y)); p.setAttribute('a', String(a));
}
const round4 = v => String(Math.round(v * 1e4) / 1e4);
