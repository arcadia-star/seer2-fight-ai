import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const EDITOR_DATA = path.resolve(ENGINE_ROOT, '../editor/client/data');

const portArg = process.argv.find(a => a.startsWith('--port='));
const PORT = portArg ? Number(portArg.split('=')[1]) : 5179;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Not Found: ${path.basename(filePath)}`);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/data/demo.json') {
    return sendFile(res, path.join(EDITOR_DATA, 'demo.json'));
  }
  if (pathname === '/data/static-config.json') {
    return sendFile(res, path.join(EDITOR_DATA, 'static-config.json'));
  }

  let rel = pathname === '/' ? '/client/index.html' : pathname;
  if (!rel.startsWith('/client/') && !rel.startsWith('/src/')) {
    rel = `/client${rel}`;
  }
  const fullPath = path.resolve(ENGINE_ROOT, '.' + rel);
  if (!fullPath.startsWith(ENGINE_ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  sendFile(res, fullPath);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Seer2 DSL Battle Engine listening at http://127.0.0.1:${PORT}/`);
});
