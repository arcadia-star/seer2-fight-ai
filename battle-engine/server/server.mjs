import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCachedDataPayload, sendCompressedBuffer } from '../../editor/shared/data-loader.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const EDITOR_DATA = path.resolve(ENGINE_ROOT, '../editor/client/data');
const FIGHT_UI_PUBLIC = process.env.FIGHT_UI_PUBLIC
  ? path.resolve(process.env.FIGHT_UI_PUBLIC)
  : path.resolve(ENGINE_ROOT, '../../ruffle-porject/seer2-fight-ui/public');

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
  '.swf': 'application/x-shockwave-flash',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.map': 'application/json; charset=utf-8',
};

const s2ResCache = new Map();
const S2_CACHE_MAX = 256;

function sendFile(req, res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Not Found: ${path.basename(filePath)}`);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    sendCompressedBuffer(req, res, MIME[ext] || 'application/octet-stream', content, 'no-cache');
  });
}

function proxySeer2Resource(res, relPath) {
  const cleanRel = relPath.replace(/^\/+/, '').replace(/\.\./g, '');
  if (!cleanRel) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  const cached = s2ResCache.get(cleanRel);
  if (cached) {
    res.writeHead(cached.status, {
      'Content-Type': cached.contentType,
      'Cache-Control': 'public, max-age=86400',
    });
    res.end(cached.body);
    return;
  }

  const upstreamUrl = `http://seer2.61.com/res/${cleanRel}`;
  const reqUp = http.get(upstreamUrl, { timeout: 8000 }, (upRes) => {
    const chunks = [];
    upRes.on('data', (c) => chunks.push(c));
    upRes.on('end', () => {
      const body = Buffer.concat(chunks);
      const status = upRes.statusCode || 502;
      const ext = path.extname(cleanRel).toLowerCase();
      const contentType = MIME[ext] || upRes.headers['content-type'] || 'application/octet-stream';
      if (status === 200 || status === 404) {
        if (s2ResCache.size >= S2_CACHE_MAX) {
          const firstKey = s2ResCache.keys().next().value;
          s2ResCache.delete(firstKey);
        }
        s2ResCache.set(cleanRel, { status, contentType, body });
      }
      res.writeHead(status, {
        'Content-Type': contentType,
        'Cache-Control': status === 200 ? 'public, max-age=86400' : 'no-cache',
      });
      res.end(body);
    });
  });
  reqUp.on('timeout', () => {
    reqUp.destroy();
    if (!res.headersSent) {
      res.writeHead(504, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Upstream timeout');
    }
  });
  reqUp.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Upstream error: ${err.message}`);
    }
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/data/demo.json') {
    const payload = getCachedDataPayload(EDITOR_DATA, 'workspace');
    return sendCompressedBuffer(req, res, 'application/json; charset=utf-8', payload.jsonBuf, 'no-cache', payload.gzipBuf);
  }
  if (pathname === '/data/static-config.json') {
    const payload = getCachedDataPayload(EDITOR_DATA, 'static-config');
    return sendCompressedBuffer(req, res, 'application/json; charset=utf-8', payload.jsonBuf, 'no-cache', payload.gzipBuf);
  }

  if (pathname.startsWith('/fight-ui/')) {
    const sub = pathname.slice('/fight-ui/'.length);
    const fullPath = path.resolve(FIGHT_UI_PUBLIC, sub);
    if (!fullPath.startsWith(FIGHT_UI_PUBLIC)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    return sendFile(req, res, fullPath);
  }

  if (pathname.startsWith('/s2res/')) {
    const sub = pathname.slice('/s2res/'.length);
    return proxySeer2Resource(res, sub);
  }

  let rel = pathname === '/' ? '/client/index.html' : pathname;
  if (!rel.startsWith('/client/') && !rel.startsWith('/src/') && !rel.startsWith('/wasm/')) {
    rel = `/client${rel}`;
  }
  const fullPath = path.resolve(ENGINE_ROOT, '.' + rel);
  if (!fullPath.startsWith(ENGINE_ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  sendFile(req, res, fullPath);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Seer2 DSL Battle Engine listening at http://127.0.0.1:${PORT}/`);
  console.log(`FightUI assets mounted from ${FIGHT_UI_PUBLIC}`);
});
