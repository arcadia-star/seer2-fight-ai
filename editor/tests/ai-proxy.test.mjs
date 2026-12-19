import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const seen = [];
const upstream = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  seen.push({ path: req.url, method: req.method, authorization: req.headers.authorization, body: body ? JSON.parse(body) : null });
  res.setHeader('Content-Type', 'application/json');
  if (body && JSON.parse(body).model === 'invalid') {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: { message: 'Invalid API key', type: 'authentication_error' } }));
    return;
  }
  if (body && JSON.parse(body).stream === true) {
    res.setHeader('Content-Type', 'text/event-stream');
    const event = req.url.endsWith('/responses')
      ? { type: 'response.output_text.delta', delta: '{"suggestions":[]}' }
      : { choices: [{ delta: { content: '{"suggestions":[]}' } }] };
    res.write(`data: ${JSON.stringify(event)}\n\n`);
    res.end('data: [DONE]\n\n');
    return;
  }
  res.end(JSON.stringify(req.url.endsWith('/models')
    ? { object: 'list', data: [{ id: 'model-b', object: 'model' }, { id: 'model-a', object: 'model' }] }
    : req.url.endsWith('/responses')
      ? { id: 'resp_test', object: 'response', output: [{ content: [{ type: 'output_text', text: '{"suggestions":[]}' }] }] }
      : { id: 'chatcmpl_test', object: 'chat.completion', choices: [{ message: { content: '{"suggestions":[]}' } }] }));
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const upstreamPort = upstream.address().port;
const editor = spawn(process.execPath, ['server/server.mjs', '--port=0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });

try {
  const editorPort = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error('本地服务启动超时')), 5000);
    editor.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /127\.0\.0\.1:(\d+)\//.exec(output);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    });
    editor.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`本地服务提前退出：${code}`)); });
  });
  const baseUrl = `http://127.0.0.1:${editorPort}`;
  for (const [asset, contentType] of [
    ['/', 'text/html'],
    ['/src/styles.css', 'text/css'],
    ['/src/ui/app.js', 'text/javascript'],
    ['/data/demo.json', 'application/json'],
  ]) {
    const response = await fetch(`${baseUrl}${asset}`);
    assert.equal(response.status, 200, `${asset} 应由 client 目录提供`);
    assert.match(response.headers.get('content-type'), new RegExp(contentType));
  }
  const headers = (url) => ({
    Authorization: 'Bearer test-proxy-key', 'X-Upstream-Base-URL': url, 'Content-Type': 'application/json',
  });
  const chat = await fetch(`http://127.0.0.1:${editorPort}/api/openai/v1/chat/completions`, {
    method: 'POST', headers: headers(`http://127.0.0.1:${upstreamPort}/v1`),
    body: JSON.stringify({ model: 'gpt-5.6-luna', messages: [{ role: 'user', content: '返回空建议' }], stream: true }),
  });
  assert.equal(chat.status, 200);
  assert.match(chat.headers.get('content-type'), /text\/event-stream/);
  assert.match(await chat.text(), /suggestions/);
  const responses = await fetch(`http://127.0.0.1:${editorPort}/api/openai/v1/responses`, {
    method: 'POST', headers: headers(`http://127.0.0.1:${upstreamPort}/backend-api/codex`),
    body: JSON.stringify({ model: 'gpt-5.6-luna', input: '返回空建议', stream: true }),
  });
  assert.equal(responses.status, 200);
  assert.match(responses.headers.get('content-type'), /text\/event-stream/);
  assert.match(await responses.text(), /response.output_text.delta/);
  const detect = async (url) => {
    const response = await fetch(`http://127.0.0.1:${editorPort}/api/openai/v1/models`, {
      method: 'GET', headers: headers(url),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.map((item) => item.id), ['model-b', 'model-a']);
  };
  await detect(`http://127.0.0.1:${upstreamPort}/v1/chat/completions`);
  await detect(`http://127.0.0.1:${upstreamPort}/backend-api/codex/responses`);
  assert.deepEqual(seen.map((item) => item.path), [
    '/v1/chat/completions', '/backend-api/codex/responses', '/v1/models', '/backend-api/codex/models',
  ]);
  assert.deepEqual(seen.map((item) => item.method), ['POST', 'POST', 'GET', 'GET']);
  assert.ok(seen.every((item) => item.authorization === 'Bearer test-proxy-key'));
  assert.equal(seen[0].body.messages[0].content, '返回空建议');
  assert.equal(seen[1].body.input, '返回空建议');
  const denied = await fetch(`http://127.0.0.1:${editorPort}/api/openai/v1/responses`, {
    method: 'POST', headers: headers(`http://127.0.0.1:${upstreamPort}/v1`),
    body: JSON.stringify({ model: 'invalid', input: 'test' }),
  });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error.type, 'authentication_error');
  console.log('本地 AI 转发兼容 Chat Completions、Responses 和模型检测');
} finally {
  editor.kill();
  await new Promise((resolve) => upstream.close(resolve));
}
