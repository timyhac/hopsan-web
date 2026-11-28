// Copies Hopsan's own component appearance data (icons, port placement, help) and example
// models from hopsan-src/ into web/, and writes JSON indexes the browser app loads.
//
//   node tools/sync-assets.mjs
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hs = join(root, 'hopsan-src');
const libSrc = join(hs, 'componentLibraries', 'defaultLibrary');
// Libraries compiled into the wasm module (wasm/build.mjs). Extra libraries get their own top-level
// group in the library panel, named as in HopsanGUI's library widget.
const libraries = [
  { dir: libSrc, out: '', group: '' },
  { dir: join(hs, 'componentLibraries', 'extensionLibrary'), out: 'extension', group: 'Extension Library' },
  { dir: join(hs, 'componentLibraries', 'exampleComponentLib'), out: 'example', group: 'Example Library' },
];
const libOut = join(root, 'web', 'library');
const modelsOut = join(root, 'web', 'models');

const walk = dir => readdirSync(dir, { withFileTypes: true })
  .flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [ join(dir, e.name) ]);
const attrs = s => Object.fromEntries([ ...s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g) ].map(m => [ m[1], m[2] ]));
const posix = p => p.split('\\').join('/');

function svgSize(file) {
  if (!existsSync(file)) return null;
  const head = readFileSync(file, 'utf8').match(/<svg[\s\S]*?>/);
  if (!head) return null;
  const a = attrs(head[0]);
  const num = v => {
    const m = v && v.match(/^([\d.]+)\s*(px|pt|mm)?$/);
    if (!m) return NaN;
    return parseFloat(m[1]) * ({ pt: 1.25, mm: 3.543307 }[m[2]] || 1);
  };
  let w = num(a.width), h = num(a.height);
  if ((!w || !h) && a.viewBox) [ , , w, h ] = a.viewBox.split(/[\s,]+/).map(Number);
  return w && h ? { w, h } : null;
}

function parseAppearance(file, outBase, lib = libraries[0]) {
  const xml = readFileSync(file, 'utf8');
  const mo = xml.match(/<modelobject\b([^>]*)>/);
  if (!mo || !xml.includes('<hopsanobjectappearance')) return null;
  const a = attrs(mo[1]);
  const dir = dirname(file);
  const category = posix(relative(lib.dir, dir));
  const relDir = posix(join(lib.out, category));
  const icons = {};
  for (const m of xml.matchAll(/<icon\b([^>]*)\/?>/g)) {
    const ia = attrs(m[1]);
    if (!ia.path || !ia.type || icons[ia.type]) continue;
    const src = join(dir, ia.path);
    const size = svgSize(src);
    if (!size) continue;
    icons[ia.type] = { path: posix(join(outBase, relDir, ia.path)), w: size.w, h: size.h,
      rotate: (ia.iconrotation || 'ON') === 'ON', scale: parseFloat(ia.scale || '1') };
    copy(src, join(libOut, relDir, ia.path));
  }
  const portsXml = (xml.match(/<ports>([\s\S]*?)<\/ports>/) || [ , '' ])[1];
  const ports = {};
  for (const m of portsXml.matchAll(/<port\b([^>]*)\/?>/g)) {
    const pa = attrs(m[1]);
    ports[pa.name] = { x: +pa.x, y: +pa.y, a: +(pa.a || 0), ...(pa.autoplaced ? { auto: pa.autoplaced === 'true' } : {}) };
  }
  const md = xml.match(/<md>([^<]+)<\/md>/);
  let help = null;
  if (md && existsSync(join(dir, md[1]))) {
    copy(join(dir, md[1]), join(libOut, relDir, md[1]));
    help = posix(join(outBase, relDir, md[1]));
  }
  // Images referenced from help pages
  if (help) for (const m of readFileSync(join(dir, md[1]), 'utf8').matchAll(/\]\(([^)\s]+\.(?:svg|png|jpg|gif))\)/g)) {
    if (existsSync(join(dir, m[1]))) copy(join(dir, m[1]), join(libOut, relDir, m[1]));
  }
  // Animation: keep Hopsan's <animation> XML as-is (the browser parses it like HopsanGUI does),
  // copy the base/movable icons it refers to and record their sizes.
  let animation = null;
  const anim = xml.match(/<animation\b[\s\S]*?<\/animation>/);
  if (anim && /<movable\b/.test(anim[0])) {
    const sizes = {};
    for (const m of anim[0].matchAll(/userpath="([^"]+)"/g)) {
      const size = svgSize(join(dir, m[1]));
      if (!size) continue;
      sizes[m[1]] = size;
      copy(join(dir, m[1]), join(libOut, relDir, m[1]));
    }
    animation = { xml: anim[0], base: posix(join(outBase, relDir)) + '/', sizes };
  }
  return { type: a.typename, ...(a.subtypename ? { subtype: a.subtypename } : {}), name: a.displayname || a.typename,
    category: lib.group ? posix(join(lib.group, category)) : category, icons, ports, help, ...(animation ? { animation } : {}) };
}

function copy(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}

// ---- Component library appearance ----
rmSync(libOut, { recursive: true, force: true });
const components = [];
for (const lib of libraries) {
  for (const f of walk(lib.dir).filter(f => f.endsWith('.xml'))) {
    // Library subsystems stored as separate .hmf files (Grafcet) need external subsystem loading,
    // which the web version lacks
    if (lib.group && /<modelobject\s[^>]*typename="Subsystem"/.test(readFileSync(f, 'utf8'))) continue;
    const c = parseAppearance(f, 'library', lib);
    // The core keeps the first registration of a type name; so does this index
    if (c && c.type && !components.some(o => o.type === c.type && o.subtype === c.subtype)) components.push(c);
  }
}
// Built-in GUI objects (subsystem, missing component). HopsanGUI's own graphics are GPL-licensed,
// so these are original drawings rather than copies.
const builtinIcons = {
  'subsystem.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="60" viewBox="0 0 60 40">
  <rect x="1.5" y="1.5" width="57" height="37" rx="4" fill="#f3f6fb" stroke="#3a4656" stroke-width="2"/>
  <rect x="9" y="11" width="14" height="9" fill="none" stroke="#3a4656" stroke-width="1.5"/>
  <rect x="37" y="20" width="14" height="9" fill="none" stroke="#3a4656" stroke-width="1.5"/>
  <path d="M23 15.5h7v9h7" fill="none" stroke="#3a4656" stroke-width="1.5"/></svg>`,
  'missing.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="64.125" height="39.90625" viewBox="0 0 64 40" preserveAspectRatio="none">
  <rect x="1.5" y="1.5" width="61" height="37" rx="3" fill="#fff4f2" stroke="#c23b30" stroke-width="2" stroke-dasharray="4 3"/>
  <text x="32" y="27" font-family="sans-serif" font-size="20" font-weight="700" text-anchor="middle" fill="#c23b30">?</text></svg>`,
};
mkdirSync(join(libOut, 'builtin'), { recursive: true });
for (const [ file, svg ] of Object.entries(builtinIcons)) writeFileSync(join(libOut, 'builtin', file), svg);
for (const [ type, file, w, h ] of [ [ 'Subsystem', 'subsystem.svg', 90, 60 ], [ 'MissingComponent', 'missing.svg', 64.125, 39.90625 ] ]) {
  components.push({ type, name: type, category: 'builtin', icons: { user: { path: `library/builtin/${file}`, w, h, rotate: true, scale: 1 } }, ports: {}, help: null });
}
components.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
writeFileSync(join(libOut, 'appearance.json'), JSON.stringify(components));

// ---- Units: Hopsan's quantity/unit table (hopsan-default-configuration.xml). SI = display·scale + offset ----
{
  const cfg = readFileSync(join(hs, 'hopsan-default-configuration.xml'), 'utf8');
  // Scales are small arithmetic expressions such as "1/60*1e-3" or "2*pi"
  const evaluate = expr => {
    if (!expr) return 0;
    if (!/^[\d.eE+\-*/()^ pi]+$/.test(expr)) throw new Error(`Unexpected unit expression: ${expr}`);
    return Function(`"use strict"; const pi = Math.PI; return (${expr.replaceAll('^', '**')});`)();   // ^ is power
  };
  const units = {};
  for (const q of cfg.matchAll(/<quantity\b([^>]*)>([\s\S]*?)<\/quantity>|<quantity\b([^>]*)\/>/g)) {
    const qa = attrs(q[1] || q[3]);
    // SI base-unit exponents (used when exporting SSV parameter files)
    const exponents = Object.fromEntries([ 'kg', 'm', 's', 'A', 'K', 'mol', 'cd', 'rad' ].map(k => [ k, +(qa[k] || 0) ]));
    const entry = { base: qa.baseunit, exponents, units: { [qa.baseunit]: { scale: 1, offset: 0 } } };
    for (const u of (q[2] || '').matchAll(/<unit\b([^>]*)\/>/g)) {
      const ua = attrs(u[1]);
      entry.units[ua.name] = { scale: evaluate(ua.scale), offset: evaluate(ua.offset) };
    }
    units[qa.name] = entry;
  }
  writeFileSync(join(libOut, 'units.json'), JSON.stringify(units));
}

// ---- Licences of everything redistributed in web/ (wasm binary, icons, help, example models) ----
const licOut = join(root, 'web', 'licenses');
rmSync(licOut, { recursive: true, force: true });
const deps = join(hs, 'HopsanCore', 'dependencies');
for (const [ src, dst ] of [
  [ join(hs, 'HopsanCore', 'LICENSE'), 'HopsanCore-LICENSE.txt' ],
  [ join(libSrc, 'LICENSE'), 'HopsanDefaultComponentLibrary-LICENSE.txt' ],
  [ join(libraries[1].dir, 'LICENSE'), 'HopsanExtensionLibrary-LICENSE.txt' ],
  [ join(hs, 'Ops', 'LICENSE'), 'Ops-LICENSE.txt' ],
  [ join(hs, 'HOPSANGROUP'), 'HOPSANGROUP.txt' ],
  [ join(hs, 'AUTHORS'), 'HopsanAUTHORS.txt' ],
  [ join(deps, 'sundials', 'LICENSE'), 'SUNDIALS-LICENSE.txt' ],
  [ join(deps, 'sundials', 'NOTICE'), 'SUNDIALS-NOTICE.txt' ],
  [ join(deps, 'libnumhop', 'LICENSE'), 'libNumHop-LICENSE.txt' ],
  [ join(deps, 'indexingcsvparser', 'LICENSE'), 'IndexingCSVParser-LICENSE.txt' ],
  [ join(deps, 'rapidxml', 'license.txt'), 'RapidXml-LICENSE.txt' ],
  [ join(root, 'tools', 'NOTICE.txt'), 'NOTICE.txt' ],   // this project's overview of the above
]) copy(src, join(licOut, dst));

// ---- Example models ----
rmSync(modelsOut, { recursive: true, force: true });
const models = [];
const exampleDir = join(hs, 'Models', 'Example Models');
for (const f of walk(exampleDir)) {
  const rel = relative(exampleDir, f);
  copy(f, join(modelsOut, rel));
  if (!f.endsWith('.hmf')) continue;
  const xml = readFileSync(f, 'utf8');
  const desc = (xml.match(/<description>([\s\S]*?)<\/description>/) || [ , '' ])[1].trim();
  models.push({ name: basename(f, '.hmf'), file: posix(join('models', rel)), description: desc });
}
writeFileSync(join(modelsOut, 'index.json'), JSON.stringify(models, null, 1));
console.log(`Synced ${components.length} component appearances and ${models.length} example models.`);
