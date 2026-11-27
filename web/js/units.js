// Display units from Hopsan's own unit table (hopsan-default-configuration.xml, synced into
// library/units.json). HopsanCore logs SI; SI = display·scale + offset. The chosen unit per quantity
// is remembered in the browser.
import { storage } from './store.js';

const KEY = 'hopsan-web:units';
// Starting choices where SI is unwieldy for hydraulics; everything else starts in its SI unit
const DEFAULTS = { Pressure: 'bar', Flow: 'l/min' };

let table = {};
let chosen = { ...DEFAULTS };
try { Object.assign(chosen, JSON.parse(storage.get(KEY) || '{}')); } catch { /* ignore */ }
const listeners = [];

export async function loadUnits(url = 'library/units.json') {
  table = await fetch(url).then(r => r.json());
}
export function setUnitTable(t) { table = t; }

/** Units available for a quantity: [name, ...] (SI first) */
export const unitsFor = quantity => Object.keys(table[quantity]?.units || {});

/** Current display unit of a variable {quantity, unit}: {unit, f: SI -> display, inv: display -> SI} */
export function displayOf(v) {
  const q = table[v.quantity];
  const name = q && chosen[v.quantity] in q.units ? chosen[v.quantity] : (q?.base ?? v.unit);
  const u = q?.units[name];
  if (!u) return { unit: v.unit || '', f: x => x, inv: x => x };
  return { unit: name, f: x => (x - u.offset) / u.scale, inv: x => x * u.scale + u.offset };
}

export function setUnit(quantity, unit) {
  chosen[quantity] = unit;
  storage.set(KEY, JSON.stringify(chosen));
  for (const fn of listeners) fn();
}
export const onUnitsChanged = fn => listeners.push(fn);

/** Unit details for parameter files: {quantity, scale, offset, exponents} (quantity guessed from the unit if not given) */
export function unitInfo(unit, quantity) {
  const q = (quantity && table[quantity]?.units[unit]) ? quantity : Object.keys(table).find(k => unit in table[k].units);
  if (!q) return null;
  const u = table[q].units[unit];
  return { quantity: q, scale: u.scale, offset: u.offset, exponents: table[q].exponents || {} };
}

/** For a unit name (e.g. from an imported file's header): its quantity, SI unit and converter to SI */
export function siOf(unit) {
  for (const [ quantity, def ] of Object.entries(table)) {
    const u = def.units[unit];
    if (u) return { quantity, unit: def.base, toSI: x => x * u.scale + u.offset };
  }
  return { quantity: '', unit: unit || '', toSI: x => x };
}
