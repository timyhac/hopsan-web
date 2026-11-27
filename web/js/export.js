// Diagram export (HopsanGUI "Export To PNG/PDF", "Print Model"): a standalone SVG with the icons
// inlined, rasterised to PNG, or printed (the browser's print dialog also saves PDF).

const STYLE = `
.wire { fill: none; stroke-width: 2; stroke-linejoin: round; }
.wire.sig { stroke-dasharray: 6 4; stroke-width: 1.5; }
.wire-hit, .sel, .port.hidden, .temp-wire, .rubber { display: none; }
.port { stroke: #fff; stroke-width: 1; }
.name { font: 11px system-ui, sans-serif; fill: #2c3440; text-anchor: middle; paint-order: stroke; stroke: #fff; stroke-width: 3px; }
.textbox-text { font: 12px system-ui, sans-serif; }`;

const dataUrls = new Map();
async function inline(href) {
  if (href.startsWith('data:')) return href;
  if (!dataUrls.has(href)) {
    dataUrls.set(href, fetch(href).then(r => r.text()).then(svg => `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`));
  }
  return dataUrls.get(href);
}

/** The diagram as a standalone SVG string, cropped to its contents */
export async function diagramSvg(diagram, margin = 20) {
  const root = diagram.root;
  const box = root.getBBox();
  const clone = root.cloneNode(true);
  clone.removeAttribute('transform');
  for (const img of clone.querySelectorAll('image')) img.setAttribute('href', await inline(img.getAttribute('href')));
  // Live styles set from script (animation colours) are kept; class-based styles come from STYLE
  const w = Math.ceil(box.width + 2 * margin), h = Math.ceil(box.height + 2 * margin);
  const xml = new XMLSerializer().serializeToString(clone);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" ` +
    `viewBox="${box.x - margin} ${box.y - margin} ${w} ${h}"><style>${STYLE}</style>` +
    `<rect x="${box.x - margin}" y="${box.y - margin}" width="${w}" height="${h}" fill="#fff"/>${xml}</svg>`;
}

export async function diagramPng(diagram, scale = 2) {
  const svg = await diagramSvg(diagram);
  const img = new Image();
  img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.width * scale;
  canvas.height = img.height * scale;
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  g.drawImage(img, 0, 0);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

/** Print the diagram (fitted to the page) from a hidden frame */
export async function printDiagram(diagram, title) {
  const svg = await diagramSvg(diagram);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  document.body.appendChild(frame);
  frame.srcdoc = `<!doctype html><title>${title.replace(/[<&]/g, '')}</title>` +
    `<style>@page{margin:12mm}html,body{margin:0;height:100%}svg{width:100%;height:100%}</style>${svg.replace('<svg ', '<svg preserveAspectRatio="xMidYMid meet" ')}`;
  await new Promise(r => { frame.onload = r; });
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.remove(), 60000);
}
