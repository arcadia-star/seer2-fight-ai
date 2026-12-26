/**
 * server.mjs —— 零依赖静态文件服务器（只用 node: 内置模块）
 * 用法：node server/server.mjs [--port=5178]
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCachedDataPayload, sendCompressedBuffer } from '../shared/data-loader.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client');
const DATA_DIR = path.join(ROOT, 'data');
const BATTLE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../battle-engine');
const FIGHT_UI_PUBLIC = process.env.FIGHT_UI_PUBLIC
  ? path.resolve(process.env.FIGHT_UI_PUBLIC)
  : path.resolve(BATTLE_ROOT, '../../ruffle-porject/seer2-fight-ui/public');
const portArg = process.argv.find((a) => a.startsWith('--port='));
const PORT = Number(process.env.PORT ?? (portArg ? portArg.slice('--port='.length) : 5178));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.swf': 'application/x-shockwave-flash',
  '.mp3': 'audio/mpeg',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

const s2ResCache = new Map();
const S2_CACHE_MAX = 256;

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

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error('请求内容过大');
  }
  return body;
}

function upstreamEndpointFor(rawUrl, suffix) {
  let url;
  try { url = new URL(rawUrl); } catch { throw new SyntaxError('Base URL 无效'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Base URL 只能使用 http 或 https');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|models)$/, '');
  url.pathname = `${path}/${suffix}`;
  url.search = '';
  return url;
}

function sendProxyError(res, status, message) {
  sendJson(res, status, { error: { message, type: 'invalid_request_error' } });
}

async function proxyOpenAi(req, res, suffix) {
  try {
    const rawUrl = req.headers['x-upstream-base-url'];
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return sendProxyError(res, 400, '缺少 X-Upstream-Base-URL 请求头');
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string' || !/^Bearer \S+$/i.test(authorization)) {
      return sendProxyError(res, 401, '缺少 Authorization: Bearer API_KEY 请求头');
    }
    const headers = { Authorization: authorization, Accept: req.headers.accept || 'application/json' };
    if (req.method === 'POST') headers['Content-Type'] = req.headers['content-type'] || 'application/json';
    for (const name of ['openai-organization', 'openai-project', 'openai-beta']) {
      if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
    }
    const response = await fetch(upstreamEndpointFor(rawUrl, suffix), {
      method: req.method,
      headers,
      ...(req.method === 'POST' ? { body: await readBody(req) } : {}),
      signal: AbortSignal.timeout(suffix === 'models' ? 15_000 : 90_000),
    });
    res.writeHead(response.status, {
      'Content-Type': response.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    if (response.body) await pipeline(Readable.fromWeb(response.body), res);
    else res.end();
  } catch (error) {
    if (res.headersSent) res.destroy(error);
    else sendProxyError(res, error instanceof SyntaxError ? 400 : 502, error?.message || '上游请求失败');
  }
}

const server = http.createServer(async (req, res) => {
  let rel = '/index.html';
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const openAiRoutes = {
      '/api/openai/v1/models': ['GET', 'models'],
      '/api/openai/v1/responses': ['POST', 'responses'],
      '/api/openai/v1/chat/completions': ['POST', 'chat/completions'],
    };
    const route = openAiRoutes[url.pathname];
    if (route) {
      if (req.method !== route[0]) return sendProxyError(res, 405, `只支持 ${route[0]}`);
      await proxyOpenAi(req, res, route[1]);
      return;
    }
    rel = decodeURIComponent(url.pathname);
    if (rel === '/battle') {
      res.writeHead(302, { Location: '/battle/' });
      res.end();
      return;
    }
    if (rel.startsWith('/fight-ui/')) {
      const sub = rel.slice('/fight-ui/'.length);
      const fightUiPath = path.resolve(FIGHT_UI_PUBLIC, sub);
      if (!fightUiPath.startsWith(FIGHT_UI_PUBLIC + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('403 越权访问');
        return;
      }
      const buf = await readFile(fightUiPath);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(fightUiPath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(buf);
      return;
    }
    if (rel.startsWith('/s2res/')) {
      const sub = rel.slice('/s2res/'.length);
      proxySeer2Resource(res, sub);
      return;
    }
    if (rel === '/data/demo.json') {
      const payload = getCachedDataPayload(DATA_DIR, 'workspace');
      sendCompressedBuffer(req, res, 'application/json; charset=utf-8', payload.jsonBuf, 'no-store', payload.gzipBuf);
      return;
    }
    if (rel === '/data/static-config.json') {
      const payload = getCachedDataPayload(DATA_DIR, 'static-config');
      sendCompressedBuffer(req, res, 'application/json; charset=utf-8', payload.jsonBuf, 'no-store', payload.gzipBuf);
      return;
    }
    if (rel.startsWith('/battle/')) {
      const sub = rel === '/battle/' ? '/client/index.html' : rel.slice('/battle'.length);
      const battlePath = path.resolve(BATTLE_ROOT, '.' + sub);
      if (!battlePath.startsWith(BATTLE_ROOT + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('403 越权访问');
        return;
      }
      const buf = await readFile(battlePath);
      const ext = path.extname(battlePath).toLowerCase();
      sendCompressedBuffer(req, res, MIME[ext] || 'application/octet-stream', buf, 'no-store');
      return;
    }
    if (rel.endsWith('/')) rel += 'index.html';
    const filePath = path.resolve(ROOT, '.' + rel);
    if (!filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 越权访问');
      return;
    }
    const buf = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    sendCompressedBuffer(req, res, MIME[ext] || 'application/octet-stream', buf, 'no-store');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'EISDIR')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 ' + rel);
      return;
    }
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 ' + String(err));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`效果编辑器已启动：http://127.0.0.1:${server.address().port}/`);
  console.log('按 Ctrl+C 停止。');
});
