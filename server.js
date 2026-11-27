// Minimal zero-dependency static file server: `node server.js [port]`
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('./web', import.meta.url)));
const port = Number(process.argv[2] ?? process.env.PORT ?? 8080);   // 0: any free port
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.mjs': 'text/javascript; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.hmf': 'application/xml',
};

const server = http.createServer(async (req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(root, path));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use (Hopsan Web may already be running: open http://localhost:${port}).\n` +
      `To use another port: node server.js ${port + 1}`);
    process.exit(1);
  }
  throw err;
}).listen(port, () => console.log(`Hopsan Web running at http://localhost:${server.address().port}`));
