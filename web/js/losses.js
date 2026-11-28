// Energy losses per component (HopsanGUI "Calculate Losses", ModelObject::showLosses):
// for every power port, integrate intensity·flow over the logged time (left Riemann sum, as HopsanGUI).
// Intensity/flow are the variables HopsanCore marks as such (pressure·flow, force·velocity, ...).
// Positive = energy lost in the component; negative = energy added (e.g. pumps, sources).

/** Returns {components: [{name, total, domains: {Hydraulic: J, ...}}], timeSpan} for the current system */
export function calculateLosses(model, results, ifaces) {
  const prefix = model.path.slice(1).map(s => s.getAttribute('name') + '|').join('');
  const series = (comp, port, name) => results.byPath.get(`${prefix}${comp}#${port}#${name}`)?.data;
  const t = results.time;
  const components = [];
  for (const el of model.components()) {
    if (el.tagName !== 'component') continue;
    const name = el.getAttribute('name');
    const iface = ifaces[el.getAttribute('typename')];
    if (!iface || iface.cqs === 'S') continue;
    const result = { name, type: iface.type, total: 0, domains: {} };
    for (const port of iface.ports) {
      if (port.portType === 'ReadPortType' || port.nodeType === 'NodeSignal') continue;
      const intensity = port.vars.find(v => v.varType === 'Intensity')?.name;
      const flow = port.vars.find(v => v.varType === 'Flow')?.name;
      if (!intensity || !flow) continue;
      // Multiports hold no data: use the ports connected to them (excluding read ports)
      const ends = port.portType === 'PowerMultiportType'
        ? model.connections().map(c => model.connEnds(c)).flatMap(({ a, b }) => (a.comp === name && a.port === port.name ? [ b ] : b.comp === name && b.port === port.name ? [ a ] : []))
        : [ { comp: name, port: port.name } ];
      const domain = port.nodeType.replace(/^Node/, '');
      for (const end of ends) {
        const e = series(end.comp, end.port, intensity), f = series(end.comp, end.port, flow);
        if (!e || !f) continue;
        let energy = 0;
        for (let s = 0; s < e.length - 1; s++) energy += e[s] * f[s] * (t[s + 1] - t[s]);
        result.total += energy;
        result.domains[domain] = (result.domains[domain] || 0) + energy;
      }
    }
    if (result.total === 0) continue;
    // Positive direction is outwards for Q components and inwards for C (as HopsanGUI)
    if (iface.cqs === 'Q') {
      result.total = -result.total;
      for (const k in result.domains) result.domains[k] = -result.domains[k];
    }
    components.push(result);
  }
  return { components, timeSpan: t.at(-1) - t[0] };
}
