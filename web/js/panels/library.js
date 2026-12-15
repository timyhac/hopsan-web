// Component library tree: Hopsan's library categories, searchable, drag (or double-click) to add.
import { h, section } from '../dom.js';

const ORDER = [ 'Hydraulic', 'Mechanic', 'Signal', 'Electric', 'Pneumatic', 'Connectivity', 'Special', 'Experimental', 'Obsolete' ];
const rank = top => (ORDER.indexOf(top) + 1) || 99;
const byKey = ([ a ], [ b ]) => a.localeCompare(b);
const tapToAdd = ev => ev.pointerType === 'touch' || !!window.matchMedia?.('(max-width: 900px)').matches;

/** onAdd(type, displayName): add at the centre of the diagram */
export function createLibrary({ tree, search, store, onAdd }) {
  const item = a => {
    const icon = a.icons.user || a.icons.iso;
    return h('div', {
      class: 'lib-item', draggable: true,
      title: `${a.linked ? `${a.subtype} · library subsystem from ${a.linked.library}` : a.type}\nDrag onto the diagram`,
      onDragStart: ev => {
        ev.dataTransfer.setData('application/x-hopsan-component', JSON.stringify({ type: a.type, name: a.name, subtype: a.subtype }));
        ev.dataTransfer.effectAllowed = 'copy';
      },
      // Touch / narrow screens: a tap adds (drag-and-drop does not work with touch); otherwise double-click
      onClick: ev => { if (tapToAdd(ev)) onAdd(a.type, a.name, a.subtype); },
      onDblClick: ev => { if (!tapToAdd(ev)) onAdd(a.type, a.name, a.subtype); },
    }, icon && h('img', { src: icon.path, alt: '', loading: 'lazy' }), h('span', null, a.name));
  };

  function render() {
    const filter = search.value.trim().toLowerCase();
    const groups = new Map();   // top category -> sub category -> [appearance]
    const userLibs = new Set();   // categories of loaded user libraries: listed first, open
    for (const a of Object.values(store.appearance)) {
      if (a.linked) userLibs.add(a.category.split('/')[0]);
      else if (!store.ifaces[a.type] || a.category === 'builtin') continue;
      if (filter && !`${a.name} ${a.type} ${a.category}`.toLowerCase().includes(filter)) continue;
      const [ top, ...rest ] = a.category.split('/');
      const subs = groups.get(top) || groups.set(top, new Map()).get(top);
      const sub = rest.join(' / ');
      (subs.get(sub) || subs.set(sub, []).get(sub)).push(a);
    }
    const order = top => (userLibs.has(top) ? -1 : rank(top));
    const tops = [ ...groups ].sort(([ a ], [ b ]) => order(a) - order(b) || a.localeCompare(b));
    tree.replaceChildren(...tops.map(([ top, subs ]) =>
      section(top, !!filter || top === 'Hydraulic' || userLibs.has(top), [ ...subs ].sort(byKey).map(([ sub, items ]) => {
        const nodes = items.sort((x, y) => x.name.localeCompare(y.name)).map(item);
        return sub ? section(sub, !!filter, nodes) : nodes;
      }))));
  }

  search.addEventListener('input', render);
  return { render };
}
