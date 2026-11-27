// Small Markdown renderer for Hopsan component help pages (headings, paragraphs, lists, images,
// links, code, bold/italic), with HopsanGUI's equation conventions:
//   <!---EQUATION [LABEL=name] latex --->   numbered display equation (rendered with KaTeX)
//   EQREF{name}                             reference "(n)" to a labelled equation
//   any other <!-- comment -->              hidden

export const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const KATEX = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/';

/** base: URL prefix for relative image paths */
export function markdown(md, base) {
  // Number the equations first so EQREF can refer forwards as well as backwards
  const labels = new Map();
  let count = 0;
  // As HopsanGUI: a line starting with <!---EQUATION is an equation up to the last --->
  md = md.replace(/^[ \t]*<!---EQUATION(?:\s+LABEL=(\S+))?\s+(.*)--->.*$/gm, (_, label, tex) => {
    count++;
    if (label) labels.set(label, count);
    return `\u0000EQ${count}\u0000${tex.trim()}`;
  }).replace(/<!--[\s\S]*?-->/g, '');

  const inline = s => esc(s)
    .replace(/EQREF\{([^}\s]+)\}/g, (_, l) => labels.has(l) ? `(${labels.get(l)})` : l)   // unknown label: show it, as HopsanGUI
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => `<img alt="${alt}" src="${/^https?:/.test(src) ? src : base + src}">`)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<i>$2</i>');
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<ul>${list.map(li => `<li>${inline(li)}</li>`).join('')}</ul>`); list = null; } };
  for (const line of md.split(/\r?\n/)) {
    const eq = line.match(/^\u0000EQ(\d+)\u0000(.*)$/);
    const heading = line.match(/^(#{1,4})\s+(.*)/);
    const item = line.match(/^\s*[-*]\s+(.*)/);
    if (eq) { flushPara(); flushList(); out.push(`<div class="equation" data-tex="${esc(`\\tag{${eq[1]}} ${eq[2]}`)}"><code>${esc(eq[2])}</code></div>`); }
    else if (heading) { flushPara(); flushList(); out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`); }
    else if (item) { flushPara(); (list ||= []).push(item[1]); }
    else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
  }
  flushPara();
  flushList();
  return out.join('');
}

let katexReady;
/** Typeset .equation elements with KaTeX (loaded on first use); without it the LaTeX source stays visible. */
export function renderEquations(container) {
  const eqs = container.querySelectorAll('.equation[data-tex]');
  if (!eqs.length) return;
  katexReady ||= new Promise((resolve, reject) => {
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: KATEX + 'katex.min.css' }));
    document.head.append(Object.assign(document.createElement('script'), { src: KATEX + 'katex.min.js', onload: resolve, onerror: reject }));
  });
  katexReady.then(() => {
    for (const el of eqs) window.katex.render(el.dataset.tex, el, { displayMode: true, throwOnError: false });
  }).catch(() => { /* offline: keep showing the LaTeX source */ });
}
