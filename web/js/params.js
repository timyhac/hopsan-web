// Parameter sets, interchangeable with desktop Hopsan:
//  - HPF  (Hopsan parameter file): the model's system tree with parameter values only
//          (HopsanGUI "Export Model Parameters to HPF"; loaded like HopsanCore's loadHopsanParameterFile)
//  - SSV  (SSP System Structure Parameter Values, ssp-standard.org): flat names
//          "Sub1|Sub2|Component.parameter" / "Sub|parameter" (HopsanGUI exportModelParametersToSsv)
import { unitInfo } from './units.js';

const kid = (el, tag) => el ? [ ...el.children ].find(c => c.tagName === tag) || null : null;
const kids = (el, tag) => el ? [ ...el.children ].filter(c => c.tagName === tag) : [];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SSV_TYPES = { double: 'ssv:Real', integer: 'ssv:Integer', bool: 'ssv:Boolean', string: 'ssv:String',
  textblock: 'ssv:String', filepath: 'ssv:String', conditional: 'ssv:Integer' };

/** All parameters of an element: stored values over the core's defaults ({name, value, unit, type, quantity}) */
function allParams(model, el, ifaces) {
  const stored = new Map(model.params(el).map(p => [ p.name, p ]));
  const defs = el.tagName === 'system' ? [] : (ifaces[el.getAttribute('typename')]?.params || []);
  const out = defs.map(d => ({ ...d, ...(stored.get(d.name) ? { value: stored.get(d.name).value } : {}) }));
  for (const p of stored.values()) if (!defs.some(d => d.name === p.name)) out.push(p);
  return out;
}

// ---------------- HPF ----------------
export function exportHpf(model, ifaces) {
  const paramsXml = (el, indent) => `${indent}<parameters>\n${allParams(model, el, ifaces).map(p =>
    `${indent}  <parameter name="${esc(p.name)}" value="${esc(p.value)}" type="${esc(p.type || 'double')}"${p.unit ? ` unit="${esc(p.unit)}"` : ''}/>`).join('\n')}\n${indent}</parameters>\n`;
  const node = (el, indent) => {
    const tag = el.tagName === 'system' ? 'system' : 'component';
    const attrs = `typename="${esc(el.getAttribute('typename') || 'Subsystem')}" subtypename="${esc(el.getAttribute('subtypename') || '')}" name="${esc(el.getAttribute('name'))}"`;
    let xml = `${indent}<${tag} ${attrs}>\n${paramsXml(el, indent + '  ')}`;
    if (tag === 'system') {
      xml += `${indent}  <objects>\n${model.components(el).filter(e => e.tagName !== 'systemport').map(e => node(e, indent + '    ')).join('')}${indent}  </objects>\n`;
    }
    return xml + `${indent}</${tag}>\n`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<hopsanparameterfile version="1.0">\n${node(model.root, '  ')}</hopsanparameterfile>\n`;
}

/** Apply an HPF to the model. Returns {updated, warnings} (as HopsanCore: match by name, type must match). */
export function importHpf(model, xml, ifaces) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.tagName !== 'hopsanparameterfile') throw new Error(`Not a Hopsan parameter file (root element <${root.tagName}>)`);
  let updated = 0;
  const warnings = [];
  const apply = (fileEl, modelEl, path) => {
    const type = el => el.getAttribute('typename') || (el.tagName === 'system' ? 'Subsystem' : '');
    if (type(fileEl) !== type(modelEl) || (fileEl.getAttribute('subtypename') || '') !== (modelEl.getAttribute('subtypename') || '')) {
      warnings.push(`${path}: type mismatch (${type(fileEl)} in the file, ${type(modelEl)} in the model), skipped`);
      return;
    }
    // Compare with current values, defaults included (as HopsanCore's getParameterValue)
    const current = new Map(allParams(model, modelEl, ifaces).map(p => [ p.name, p.value ]));
    for (const p of kids(kid(fileEl, 'parameters'), 'parameter')) {
      const name = p.getAttribute('name'), value = p.getAttribute('value');
      if (current.get(name) === value) continue;
      model.setParam(modelEl, name, value, { unit: p.getAttribute('unit') || '', type: p.getAttribute('type') || 'double' });
      updated++;
    }
    if (fileEl.tagName === 'system') {
      for (const child of [ ...(kid(fileEl, 'objects')?.children || []) ]) {
        if (child.tagName !== 'component' && child.tagName !== 'system') continue;
        const name = child.getAttribute('name');
        const target = model.find(name, modelEl);
        if (target) apply(child, target, `${path}|${name}`);
        else warnings.push(`${path}: ${child.tagName === 'system' ? 'subsystem' : 'component'} ${name} not found`);
      }
    }
  };
  const sys = kid(root, 'system');
  if (!sys) throw new Error('The parameter file has no <system> element');
  apply(sys, model.root, model.name);
  return { updated, warnings };
}

// ---------------- SSV ----------------
export function exportSsv(model, ifaces) {
  const rows = [];
  const walk = (sysEl, prefix) => {
    for (const p of model.params(sysEl)) rows.push({ name: prefix + p.name, ...p });
    for (const el of model.components(sysEl)) {
      if (el.tagName === 'system') walk(el, `${prefix}${el.getAttribute('name')}|`);
      else if (el.tagName === 'component') for (const p of allParams(model, el, ifaces)) rows.push({ ...p, name: `${prefix}${el.getAttribute('name')}.${p.name}` });
    }
  };
  walk(model.root, '');
  const units = new Map();
  for (const r of rows) if (r.unit && !units.has(r.unit)) units.set(r.unit, unitInfo(r.unit, r.quantity));
  const params = rows.map(r => {
    const t = SSV_TYPES[r.type] || 'ssv:Real';
    return `    <ssv:Parameter name="${esc(r.name)}">\n      <${t} value="${esc(r.value)}"${r.unit && t === 'ssv:Real' ? ` unit="${esc(r.unit)}"` : ''}/>\n    </ssv:Parameter>`;
  });
  const unitXml = [ ...units ].filter(([ , u ]) => u).map(([ name, u ]) =>
    `    <ssv:Unit name="${esc(name)}">\n      <ssv:BaseUnit factor="${u.scale}" offset="${u.offset}"${Object.entries(u.exponents).map(([ k, v ]) => ` ${k}="${v}"`).join('')}/>\n    </ssv:Unit>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ssv:ParameterSet version="1.0" name="${esc(model.name)}" xmlns:ssv="http://ssp-standard.org/SSP1/SystemStructureParameterValues">\n` +
    `  <ssv:Parameters>\n${params.join('\n')}\n  </ssv:Parameters>\n  <ssv:Units>\n${unitXml.join('\n')}\n  </ssv:Units>\n</ssv:ParameterSet>\n`;
}

/** Apply an SSV file. Returns {updated, warnings} (as HopsanGUI: unit conversion for Real parameters). */
export function importSsv(model, xml, ifaces) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.localName !== 'ParameterSet') throw new Error(`Not an SSV parameter file (root element <${root.tagName}>)`);
  let updated = 0;
  const warnings = [];
  const parameters = [ ...root.children ].find(e => e.localName === 'Parameters');
  for (const pe of [ ...(parameters?.children || []) ].filter(e => e.localName === 'Parameter')) {
    const full = pe.getAttribute('name');
    const data = pe.firstElementChild;
    if (!data) continue;
    const parts = full.split('|');
    const last = parts.pop();
    const [ compName, paramName ] = last.includes('.') ? [ last.slice(0, last.indexOf('.')), last.slice(last.indexOf('.') + 1) ] : [ '', last ];
    let sys = model.root;
    for (const s of parts) sys = sys && model.find(s, sys)?.tagName === 'system' ? model.find(s, sys) : null;
    if (!sys) { warnings.push(`${full}: subsystem not found`); continue; }
    const target = compName ? model.find(compName, sys) : sys;
    if (!target) { warnings.push(`${full}: component ${compName} not found`); continue; }
    const def = allParams(model, target, ifaces).find(p => p.name === paramName);
    if (!def) { warnings.push(`${full}: no such parameter`); continue; }
    const expected = SSV_TYPES[def.type || 'double'] || 'ssv:Real';
    if (`ssv:${data.localName}` !== expected) { warnings.push(`${full}: data type ${data.localName} does not match ${expected.slice(4)}, ignored`); continue; }
    let value = data.getAttribute('value');
    const unit = data.getAttribute('unit') || '';
    if (data.localName === 'Real' && unit && def.unit && unit !== def.unit) {
      const from = unitInfo(unit), to = unitInfo(def.unit, from?.quantity);
      if (from && to && from.quantity === to.quantity && Number.isFinite(Number(value))) {
        value = String(((Number(value) * from.scale + from.offset) - to.offset) / to.scale);
      } else {
        warnings.push(`${full}: unit ${unit} cannot be converted to ${def.unit}; value set without conversion`);
      }
    }
    if (def.value === value) continue;
    model.setParam(target, paramName, value, { unit: def.unit, type: def.type });
    updated++;
  }
  return { updated, warnings };
}
