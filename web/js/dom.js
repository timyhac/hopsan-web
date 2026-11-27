// Minimal DOM helpers (no framework).

export const $ = id => document.getElementById(id);

/**
 * Create an element. props: `class`, `style` (object), `on<Event>` listeners, element properties
 * (value, hidden, open, title, ...) or attributes. Children: nodes, strings, arrays; null/false skipped.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [ k, v ] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter(c => c != null && c !== false));
  return el;
}

/** Offer content to the user as a file download. */
export function download(name, content, type) {
  const a = h('a', { href: URL.createObjectURL(new Blob([ content ], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Collapsible tree section. */
export const section = (label, open, ...children) => h('details', { open }, h('summary', null, label), ...children);
