// User component libraries, as HopsanGUI's "Load Library": a library is a folder (here usually a .zip)
// with a <hopsancomponentlibrary> file listing appearance files. The web version supports libraries
// of subsystems: each component is an .hmf model plus its appearance (.xml: icon, port positions).
// Compiled (C++) components need a native compiler and are reported as unsupported.
//
// As in HopsanGUI (SystemObject::addModelObject, loadFunctions.cpp), a library subsystem placed in a
// model is linked, not copied: the model stores <system subtypename="..." external_path="..."> and its
// parameter values, and the contents are read from the library's .hmf. Any subsystem whose subtypename
// matches a loaded library component is taken from the library. HopsanCore resolves external_path
// itself, relative to the model, so the library's files are written into the engine's file system
// with their folder layout and the model is loaded from its root.
import { appearanceKey } from './model.js';

const kids = (el, tag) => el ? [ ...el.children ].filter(c => c.tagName === tag) : [];
const kid = (el, tag) => kids(el, tag)[0] || null;
const xmlRoot = text => {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.querySelector('parsererror') ? null : doc.documentElement;
};
const dirOf = path => path.replace(/[^/]*$/, '');
/** Join a relative path onto a folder ('a/b/' + '../c.svg' -> 'a/c.svg') */
export function joinPath(dir, rel) {
  const out = [];
  for (const part of (dir + rel.replace(/\\/g, '/')).split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

// ---------------- zip ----------------
/** Read a .zip (stored or deflated entries) into Map(path -> Uint8Array). Folders are skipped. */
export async function unzip(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  if (p === 0xffffffff) throw new Error('ZIP64 archives are not supported');
  const utf8 = new TextDecoder();
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt zip file');
    const method = view.getUint16(p + 10, true), size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true), extraLen = view.getUint16(p + 30, true), commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    if (method === 0) files.set(name, raw.slice());
    else if (method === 8) files.set(name, await inflate(raw));
    else throw new Error(`${name}: unsupported zip compression (method ${method})`);
  }
  return files;
}
async function inflate(data) {
  const stream = new Blob([ data ]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------------- library files ----------------
const text = bytes => new TextDecoder().decode(bytes);
function dataUrl(path, bytes) {
  const mime = /\.svg$/i.test(path) ? 'image/svg+xml' : /\.png$/i.test(path) ? 'image/png' : /\.jpe?g$/i.test(path) ? 'image/jpeg' : 'application/octet-stream';
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(s)}`;
}
/** Icon size in scene units: an SVG's width/height (else its viewBox) */
function iconSize(path, bytes) {
  if (/\.svg$/i.test(path)) {
    const svg = text(bytes.subarray(0, 4096)).match(/<svg\b[^>]*>/i)?.[0] || '';
    const attr = n => parseFloat(svg.match(new RegExp(`\\s${n}\\s*=\\s*["']([^"']+)`, 'i'))?.[1]);
    const vb = svg.match(/viewBox\s*=\s*["']([^"']+)/i)?.[1].trim().split(/[\s,]+/).map(Number);
    const w = attr('width') || vb?.[2], h = attr('height') || vb?.[3];
    if (w > 0 && h > 0) return { w, h };
  }
  return { w: 60, h: 40 };
}
const portsOf = modelobject => Object.fromEntries(kids(kid(modelobject, 'ports'), 'port').map(p =>
  [ p.getAttribute('name'), { x: +p.getAttribute('x'), y: +p.getAttribute('y'), a: +(p.getAttribute('a') || 0) } ]));

/**
 * Find the libraries among a set of files (a zip's contents or picked files): Map(path -> bytes).
 * Returns {libraries: [{name, id, components}], warnings}. A component:
 * {subtype, name, library, hmf (path of its model), icon {path (data URL), w, h, scale, rotate}, ports, params, cqs,
 *  system (the model's <system> element)}
 */
export function parseLibraries(files) {
  const warnings = [];
  const xmlFiles = [ ...files.keys() ].filter(p => /\.xml$/i.test(p));
  const roots = new Map(xmlFiles.map(p => [ p, xmlRoot(text(files.get(p))) ]));
  const libs = xmlFiles.filter(p => roots.get(p)?.tagName === 'hopsancomponentlibrary').map(p => {
    const root = roots.get(p);
    if (kids(root, 'lib').length || kids(root, 'source').length) {
      warnings.push(`${p}: compiled (C++) components need a native compiler and can't be loaded in the browser.`);
    }
    return { path: p, name: kid(root, 'name')?.textContent.trim() || p.replace(/^.*\/|\.xml$/gi, ''),
      id: kid(root, 'id')?.textContent.trim() || p,
      xmls: kids(root, 'componentxml').map(c => joinPath(dirOf(p), c.textContent.trim())) };
  });
  // Without a library file, every appearance file that points to an .hmf is a component
  if (!libs.length) {
    const xmls = xmlFiles.filter(p => roots.get(p)?.tagName === 'hopsanobjectappearance');
    if (xmls.length) libs.push({ path: '', name: 'User library', id: 'user-library', xmls });
  }
  const libraries = libs.map(lib => ({
    name: lib.name, id: lib.id,
    components: lib.xmls.map(x => component(x, lib.name)).filter(Boolean),
  }));
  return { libraries, warnings };

  function component(xmlPath, libName) {
    if (!files.has(xmlPath)) { warnings.push(`${xmlPath}: listed in the library but not found.`); return null; }
    const mo = kid(roots.get(xmlPath) || xmlRoot(text(files.get(xmlPath))), 'modelobject');
    if (!mo) { warnings.push(`${xmlPath}: not a component appearance file.`); return null; }
    const subtype = mo.getAttribute('subtypename') || '', type = mo.getAttribute('typename');
    const display = mo.getAttribute('displayname') || subtype || type;
    if (type !== 'Subsystem' || !mo.getAttribute('hmffile')) {
      warnings.push(`${display}: compiled (C++) components need a native compiler and can't be loaded in the browser.`);
      return null;
    }
    if (!subtype) { warnings.push(`${display}: has no subtypename, which a library subsystem needs.`); return null; }
    const dir = dirOf(xmlPath), hmf = joinPath(dir, mo.getAttribute('hmffile'));
    const sys = files.has(hmf) ? kid(xmlRoot(text(files.get(hmf))), 'system') : null;
    if (!sys) { warnings.push(`${display}: model file ${hmf} is missing or invalid.`); return null; }
    const iconEl = kids(kid(mo, 'icons'), 'icon');
    const ic = iconEl.find(i => i.getAttribute('type') === 'user') || iconEl[0];
    const iconPath = ic && joinPath(dir, ic.getAttribute('path'));
    let icon = null;
    if (iconPath && files.has(iconPath)) {
      icon = { path: dataUrl(iconPath, files.get(iconPath)), ...iconSize(iconPath, files.get(iconPath)),
        scale: +(ic.getAttribute('scale') || 1), rotate: ic.getAttribute('iconrotation') !== 'OFF' };
    } else if (iconPath) warnings.push(`${display}: icon ${iconPath} not found.`);
    // Port positions: the appearance file's, else those saved in the model
    let ports = portsOf(mo);
    if (!Object.keys(ports).length) ports = portsOf(kid(kid(kid(sys, 'hopsangui'), 'hopsanobjectappearance'), 'modelobject'));
    const names = kids(kid(sys, 'objects'), 'systemport').map(s => s.getAttribute('name'));
    const unplaced = names.filter(n => !ports[n]);
    unplaced.forEach((n, i) => { ports[n] = { x: (i + 1) / (unplaced.length + 1), y: 0, a: 270 }; });
    const params = kids(kid(sys, 'parameters'), 'parameter').map(p => ({
      name: p.getAttribute('name'), value: p.getAttribute('value') ?? '', unit: p.getAttribute('unit') || '',
      type: p.getAttribute('type') || 'double', description: p.getAttribute('description') || '',
    }));
    return { subtype, name: display, library: libName, hmf, icon, ports, params, cqs: sys.getAttribute('cqstype') || 'UndefinedCQSType', system: sys };
  }
}

/** Library-panel appearance for a library component (keyed Subsystem|subtype, as appearanceOf looks it up) */
export function appearanceFor(c) {
  return {
    type: 'Subsystem', subtype: c.subtype, name: c.name, category: c.library,
    icons: c.icon ? { user: c.icon } : {}, ports: c.ports, help: null, linked: c,
  };
}

// ---------------- linked subsystems in models ----------------
/** The library component a model subsystem is taken from, if its library is loaded */
export function linkedComponent(appearance, el) {
  if (el.tagName !== 'system' || !el.getAttribute('subtypename')) return null;
  return appearance[appearanceKey('Subsystem', el.getAttribute('subtypename'))]?.linked || null;
}
/** A subsystem read from another file (a loaded library, or an external .hmf) rather than the model */
export const isLinked = (appearance, el) => el.tagName === 'system' && (el.hasAttribute('external_path') || !!linkedComponent(appearance, el));

/**
 * A library subsystem's contents, to look at: a copy of the library's <system>, named as the model's
 * subsystem and with its parameter values, that is not part of the model (HopsanGUI shows library
 * subsystems read-only). model.libraryView finds it on the navigation path.
 */
export function libraryView(model, lib, instance) {
  const view = librarySystem(model, lib, instance);
  view.__library = lib;
  view.__instance = instance;
  return view;
}

/**
 * HopsanGUI's "Load As Internal System": an editable copy of a library subsystem to put in place of
 * the model's linked one. It keeps the model's name, position and parameter values, and the library's
 * icon and port positions; its subtype is cleared so it is no longer taken from the library.
 * Library subsystems inside it stay linked.
 */
export function embeddedCopy(model, lib, instance) {
  const copy = librarySystem(model, lib, instance);
  copy.removeAttribute('external_path');
  copy.setAttribute('subtypename', '');
  for (const a of [ 'disabled', 'locked' ]) if (instance.hasAttribute(a)) copy.setAttribute(a, instance.getAttribute(a));
  const gui = model.ensure(copy, 'hopsangui');
  for (const tag of [ 'pose', 'nametext' ]) {
    kid(gui, tag)?.remove();
    const own = kid(kid(instance, 'hopsangui'), tag);
    if (own) gui.insertBefore(own.cloneNode(true), gui.firstChild);
  }
  kid(gui, 'hopsanobjectappearance')?.remove();
  const x = (tag, attrs, parent) => {
    const e = model.doc.createElement(tag);
    for (const [ k, v ] of Object.entries(attrs)) e.setAttribute(k, v);
    parent.appendChild(e);
    return e;
  };
  const appearance = x('hopsanobjectappearance', { version: '0.3' }, gui);
  const mo = x('modelobject', { typename: 'Subsystem', subtypename: '', displayname: lib.name }, appearance);
  if (lib.icon) x('icon', { type: 'user', path: lib.icon.path, scale: lib.icon.scale, iconrotation: lib.icon.rotate ? 'ON' : 'OFF' }, x('icons', {}, mo));
  const ports = x('ports', {}, mo);
  for (const [ name, p ] of Object.entries(lib.ports)) x('port', { name, x: p.x, y: p.y, a: p.a }, ports);
  return copy;
}

function librarySystem(model, lib, instance) {
  const sys = model.doc.importNode(lib.system, true);
  sys.setAttribute('name', instance.getAttribute('name'));
  for (const p of model.params(instance)) model.setParam(sys, p.name, p.value);
  return sys;
}

/** The icon saved in a subsystem's own appearance when it is a data URL (an editable copy's), sized from the image */
const iconSizes = new Map();
export function embeddedIcon(el) {
  const ic = kid(kid(kid(kid(kid(el, 'hopsangui'), 'hopsanobjectappearance'), 'modelobject'), 'icons'), 'icon');
  const path = ic?.getAttribute('path') || '';
  if (!path.startsWith('data:')) return null;
  if (!iconSizes.has(path)) {
    let size = { w: 60, h: 40 };
    const m = path.match(/^data:image\/svg\+xml;base64,(.*)$/);
    if (m) try { size = iconSize('icon.svg', Uint8Array.from(atob(m[1].slice(0, 5460)), c => c.charCodeAt(0))); } catch { /* default size */ }
    iconSizes.set(path, size);
  }
  return { path, ...iconSizes.get(path), scale: +(ic.getAttribute('scale') || 1), rotate: ic.getAttribute('iconrotation') !== 'OFF' };
}

/**
 * The model as the engine should load it: every subsystem whose library is loaded points at the
 * library's .hmf (in the engine's file system), as HopsanGUI loads library subsystems from the library.
 */
export function engineXml(model, appearance) {
  const systems = [ ...model.root.querySelectorAll('system') ];
  const targets = systems.map(s => linkedComponent(appearance, s)?.hmf);
  if (!targets.some((hmf, i) => hmf && systems[i].getAttribute('external_path') !== hmf)) return model.serialize();
  const copy = model.doc.cloneNode(true);
  const copied = [ ...copy.documentElement.querySelector('system').querySelectorAll('system') ];
  copied.forEach((s, i) => { if (targets[i]) s.setAttribute('external_path', targets[i]); });
  let xml = new XMLSerializer().serializeToString(copy);
  if (!xml.startsWith('<?xml')) xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;
  return xml;
}

/** Linked subsystems in a model whose library isn't loaded: [{name, subtype, path}] */
export function missingLinks(model, appearance) {
  return [ ...model.root.querySelectorAll('system[external_path]') ]
    .filter(s => !linkedComponent(appearance, s))
    .map(s => ({ name: s.getAttribute('name'), subtype: s.getAttribute('subtypename') || '', path: s.getAttribute('external_path') }));
}

// ---------------- persistence (IndexedDB; libraries are too big for localStorage) ----------------
const DB = 'hopsan-web', STORE = 'libraries';
function db() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'name' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { d.close(); resolve(req?.result); };
    t.onerror = () => { d.close(); reject(t.error); };
  });
}
/** Saved library packages: [{name, files: Map(path -> Uint8Array)}] */
export const librarySaves = {
  async all() { try { return (await tx('readonly', s => s.getAll())) || []; } catch { return []; } },
  async put(pkg) { try { await tx('readwrite', s => s.put(pkg)); return true; } catch { return false; } },
  async remove(name) { try { await tx('readwrite', s => s.delete(name)); } catch { /* storage unavailable */ } },
};
