import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createWorkspace } from '../client/src/model.js';
import { DEFAULT_AI_SETTINGS, loadAiSettings, saveAiSettings } from '../client/src/ai-settings.js';
import { buildAiPrompt, detectAiModels, parseAiSuggestions, requestAi } from '../client/src/ai.js';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:5178/' });
globalThis.localStorage = dom.window.localStorage;

const ws = createWorkspace({
  hooks: [{ key: 'onTest', params: [{ key: 'phase', type: 'enum', options: ['modify'], required: false, defaultValue: 'modify' }] }],
  functions: [{ key: 'doThing' }],
  effects: [{ key: 'sure_hit', name: '必中', params: [], blocks: [] }],
  skills: [{ key: 'skill:1', name: '测试技能', tips: '必中', effects: [] }],
  weathers: [{ key: 'weather:20001', name: '晴天', tips: '', effects: [] }],
  systemEffects: [{ key: 'system:301', name: '扣血', tips: '', effects: [] }],
});
const object = ws.objects[0];

assert.equal(loadAiSettings().model, 'gpt-5.6-luna');
assert.equal(loadAiSettings().stream, true);
saveAiSettings({ ...DEFAULT_AI_SETTINGS, url: 'http://example.invalid/v1', key: 'test-only-key' });
assert.equal(loadAiSettings().key, 'test-only-key');
const prompt = buildAiPrompt(loadAiSettings(), ws, object);
assert.match(prompt, /测试技能/);
assert.match(prompt, /sure_hit/);
assert.match(prompt, /interface MonsterConfig/);
assert.match(prompt, /weather:20001/);
assert.match(prompt, /system:301/);
assert.match(prompt, /"defaultValue": "modify"/);
assert.match(prompt, /只返回一个 JSON 对象/);
assert.ok(!prompt.includes('test-only-key'), '提示词不应包含 API Key');

const reply = '```json\n{"suggestions":[{"effect":"sure_hit","args":{},"reason":"对应描述"},{"hook":"onTest","args":{},"code":"doThing()"}]}\n```';
const suggestions = parseAiSuggestions(reply, ws, object);
assert.equal(suggestions.length, 2);
assert.ok(suggestions.every((item) => item.valid));
assert.equal(suggestions[0].value.effect, 'sure_hit');
assert.equal(suggestions[1].value.hookCode, 'onTest');
assert.deepEqual(object.effects, [], '解析建议不能修改原对象');

const bad = parseAiSuggestions('{"suggestions":[{"effect":"missing","args":{}},{"effect":"sure_hit","args":{"bad":"1"}}]}', ws, object);
assert.ok(bad.every((item) => !item.valid), '未知词条和未知参数不能直接应用');
assert.throws(() => parseAiSuggestions('不是 JSON', ws, object));

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test-only-key');
    assert.equal(options.headers['X-Upstream-Base-URL'], 'https://example.invalid/v1');
    if (url === '/api/openai/v1/models') {
      assert.equal(options.method, 'GET');
      return new Response(JSON.stringify({ object: 'list', data: [{ id: 'model-b' }, { id: 'model-a' }] }));
    }
    assert.equal(url, '/api/openai/v1/chat/completions');
    assert.deepEqual(JSON.parse(options.body), {
      model: 'model-a', messages: [{ role: 'user', content: '测试提示词' }], stream: true,
    });
    return new Response(JSON.stringify({ choices: [{ message: { content: '测试回复' } }] }));
  };
  assert.deepEqual(await detectAiModels({ url: 'https://example.invalid/v1', key: 'test-only-key' }), ['model-a', 'model-b']);
  assert.equal(await requestAi({ url: 'https://example.invalid/v1', key: 'test-only-key', model: 'model-a', mode: 'chat' }, '测试提示词'), '测试回复');
  const events = [
    'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"先检查"}\n\n',
    'data: {"type":"response.output_text.delta","delta":"测试"}\n\n',
    'data: {"type":"response.output_text.delta","delta":"结果"}\n\n',
    'data: {"type":"response.completed","response":{"output":[]}}\n\n',
  ];
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/openai/v1/responses');
    assert.equal(JSON.parse(options.body).stream, true);
    const bytes = new TextEncoder().encode(events.join(''));
    const body = new ReadableStream({ start(controller) {
      controller.enqueue(bytes.slice(0, 17));
      controller.enqueue(bytes.slice(17, 83));
      controller.enqueue(bytes.slice(83));
      controller.close();
    } });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const progress = [];
  assert.equal(await requestAi({ url: 'https://example.invalid/v1/responses', key: 'test-only-key', model: 'model-a', mode: 'responses' }, '测试提示词', undefined, (value) => progress.push(value)), '测试结果');
  assert.ok(progress.some((value) => value.reasoning === '先检查'));
  assert.ok(progress.some((value) => value.text === '测试'));
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/openai/v1/responses');
    assert.deepEqual(JSON.parse(options.body), {
      model: 'model-a', input: '测试提示词', stream: false, reasoning: { summary: 'auto' },
    });
    return new Response(JSON.stringify({
      output_text: '普通回复', output: [{ type: 'reasoning', summary: [{ text: '思考摘要' }] }],
    }));
  };
  assert.equal(await requestAi({
    url: 'https://example.invalid/v1', key: 'test-only-key', model: 'model-a', mode: 'responses',
    stream: false, reasoningSummary: 'auto',
  }, '测试提示词'), '普通回复');
  saveAiSettings({ ...DEFAULT_AI_SETTINGS, stream: false, reasoningSummary: 'auto' });
  assert.equal(loadAiSettings().stream, false);
  assert.equal(loadAiSettings().reasoningSummary, 'auto');
} finally {
  globalThis.fetch = originalFetch;
}

dom.window.close();
console.log('AI 设置、提示词与建议校验通过');
