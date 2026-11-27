// Import measured or exported data (CSV) as a data set to plot against simulation results.
// Formats:
//  - Hopsan row format (HopsanCLI --resultsFullCSV, HopsanGUI "sapl"): one variable per row,
//    "name,alias,unit,v0,v1,...", with a "Time" row
//  - column format (spreadsheets, this app's CSV export): header row, first column is time,
//    units optionally in brackets: "time [s],Mass#P2#Position [m]"
// Values are converted to SI using Hopsan's unit table, like logged simulation data.
import { siOf } from './units.js';

const isNum = s => s.trim() !== '' && Number.isFinite(Number(s));

/** Returns {label, time: Float64Array, byPath: Map(path -> {path, quantity, unit, alias, data})} */
export function parseData(text, label) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) throw new Error('No data found');
  const sep = [ ',', ';', '\t' ].find(s => lines[0].includes(s)) || ',';
  const rows = lines.map(l => l.split(sep).map(c => c.trim().replace(/^"(.*)"$/, '$1')));
  const vars = [];
  let time;
  const add = (name, unit, values, alias = '') => {
    const si = siOf(unit);
    vars.push({ path: `${label}: ${name}`, quantity: si.quantity, unit: si.unit, alias, data: Float64Array.from(values, v => si.toSI(Number(v))) });
  };

  const rowFormat = !isNum(rows[0][0]) && rows.every(r => r.length > 3 && isNum(r[3])) && rows.some(r => /^time$/i.test(r[0]));
  if (rowFormat) {
    for (const [ name, alias, unit, ...values ] of rows) {
      if (/^time$/i.test(name)) time = Float64Array.from(values, v => siOf(unit || 's').toSI(Number(v)));
      else add(name, unit, values, alias);
    }
  } else {
    const header = isNum(rows[0][0]) ? null : rows.shift();
    const cols = rows[0].length;
    if (cols < 2 || !rows.every(r => r.length >= cols && r.slice(0, cols).every(isNum))) {
      throw new Error('Expected a header row and numeric columns (first column: time)');
    }
    const parsed = (header || Array.from({ length: cols }, (_, i) => (i ? `column ${i + 1}` : 'time'))).map(h => {
      const m = /^(.*?)\s*\[(.*)\]\s*$/.exec(h);
      return m ? { name: m[1], unit: m[2] } : { name: h, unit: '' };
    });
    time = Float64Array.from(rows, r => siOf(parsed[0].unit || 's').toSI(Number(r[0])));
    for (let c = 1; c < cols; c++) add(parsed[c].name, parsed[c].unit, rows.map(r => r[c]));
  }
  if (!time?.length) throw new Error('No time data found');
  for (const v of vars) if (v.data.length !== time.length) throw new Error(`${v.path}: ${v.data.length} values but ${time.length} time samples`);
  return { label, time, vars, byPath: new Map(vars.map(v => [ v.path, v ])) };
}
