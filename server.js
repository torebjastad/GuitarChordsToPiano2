// Zero-dependency dev/home server: serves the app and the /api/ug import endpoint.
//   node server.js            -> http://localhost:5173
//   PORT=8080 node server.js
// Open the "Network" address it prints on your phone (same Wi-Fi) to use it there.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchUG, searchUG } from './lib/ug-fetch.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 5173;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
};
const PUBLIC = ['index.html', 'manifest.webmanifest', 'sw.js', 'css/', 'js/', 'icons/', 'art/', 'samples/'];

const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
  res.writeHead(status, { 'Content-Type': type, ...extra });
  res.end(body);
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/ug') {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain', { ...cors, 'Access-Control-Allow-Methods': 'GET' });
    try {
      const data = url.searchParams.has('q') ? await searchUG(url.searchParams.get('q'), url.searchParams.get('page')) : await fetchUG(url.searchParams.get('url'));
      return send(res, 200, JSON.stringify(data), undefined, cors);
    } catch (e) {
      return send(res, e.status || 500, JSON.stringify({ error: e.message }), undefined, cors);
    }
  }

  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  if (!rel) rel = 'index.html';
  if (!PUBLIC.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p))) rel = 'index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) return send(res, 403, 'Forbidden', 'text/plain');
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error('not a file');
    const body = await readFile(file);
    send(res, 200, body, TYPES[path.extname(file)] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
  } catch {
    send(res, 404, 'Not found', 'text/plain');
  }
});

server.listen(PORT, () => {
  console.log(`Legato running:\n  Local:   http://localhost:${PORT}`);
  for (const list of Object.values(networkInterfaces())) {
    for (const n of list || []) if (n.family === 'IPv4' && !n.internal) console.log(`  Network: http://${n.address}:${PORT}`);
  }
});
