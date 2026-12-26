import { createBlock, createInstance, renderInstance, validateBlock, validateInstance, paramOptions, allFunctions, effectsForObject, effectDescription, findEffect } from './model.js';
import { variablesForContext } from './battle-variables.js';
import { CONFIG_TS } from './config-types.js';

const OUTPUT_RULES = `只返回一个 JSON 对象，不要 Markdown 或解释。格式：
{"suggestions":[{"effect":"现有词条key","args":{"参数key":"值"},"reason":"简短理由"},{"hook":"现有事件key","args":{"事件参数key":"值"},"code":"调用现有函数的代码","reason":"简短理由"}]}
suggestions 只包含需要新增的效果；两种项可以交错排列。所有 key 必须来自给定目录，参数值均为字符串。没有建议时返回 {"suggestions":[]}。`;

export function buildAiPrompt(settings, ws, object) {
  const variablesTs = `${variablesForContext({ skillContext: object.kind === 'skill', includeBuiltins: true })}\n\n${CONFIG_TS}`;
  const promptParam = (param) => ({
    ...(param.key !== undefined ? { key: param.key } : {}),
    type: param.type,
    options: param.type === 'petGender' || param.type === 'petType' || param.type === 'petCharacter' ? paramOptions(ws, param) : param.options || [],
    ...(param.required === false ? { required: false } : {}),
    ...(param.defaultValue ? { defaultValue: param.defaultValue } : {}),
  });
  const values = {
    object: { key: object.key, kind: object.kind, name: object.name, tips: object.tips || '' },
    existingEffects: (object.effects || []).map((item) => item.effect !== undefined
      ? { effect: item.effect, name: effectDescription(findEffect(ws, item.effect)), args: item.args || {} }
      : { hook: item.hookCode || item.hook || '', args: item.hookArgs || item.args || {}, code: item.code || '' }),
    effectsCatalog: effectsForObject(ws, object).map((effect) => ({
      key: effect.key, name: effectDescription(effect), ...(effect.group !== undefined ? { group: effect.group || '' } : {}),
      params: (effect.params || []).map(promptParam),
      blocks: (effect.blocks || []).map((block) => ({ hook: block.hookCode, args: block.hookArgs, code: block.code })),
    })),
    hooks: (ws.hooks || []).map((hook) => ({ key: hook.code, params: (hook.params || []).map(promptParam) })),
    functions: allFunctions(ws).map((fn) => ({
      key: fn.code, params: (fn.params || []).map(promptParam),
      ...(fn.builtin ? { builtin: true, returns: fn.returns, description: fn.description } : {}),
      ...(fn.allowedHooks?.length ? { allowed: fn.allowedHooks } : {}),
      ...(fn.blockedHooks?.length ? { blocked: fn.blockedHooks } : {}),
    })),
    objectCatalog: (ws.objects || [])
      .filter((item) => ['skill', 'buff', 'emblem', 'weather', 'item', 'system'].includes(item.kind))
      .map((item) => ({ key: item.key, name: item.name, kind: item.kind })),
    variables: variablesTs,
  };
  const template = settings.promptTemplate || '';
  const filled = template.replace(/\{\{(object|existingEffects|effectsCatalog|hooks|functions|objectCatalog|variables)\}\}/g,
    (_match, key) => key === 'variables' ? values[key] : JSON.stringify(values[key], null, 2));
  // 旧的本地提示词模板也必须收到新的读取语法。
  const variables = template.includes('{{variables}}') ? '' : `\n\n内置变量：\n${variablesTs}`;
  return `${filled}\n\n${OUTPUT_RULES}${variables}`;
}

function responseText(result, mode) {
  if (mode === 'responses') {
    return typeof result.output_text === 'string' ? result.output_text
      : (result.output || []).flatMap((item) => item.content || []).map((item) => item.text || '').join('');
  }
  const content = result.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content : (content || []).map((item) => item.text || '').join('');
}

function reasoningSummary(result) {
  return (result.output || []).filter((item) => item.type === 'reasoning')
    .flatMap((item) => item.summary || []).map((item) => item.text || '').join('\n');
}

async function readAiStream(response, mode, onProgress) {
  if (!response.body) throw new Error('接口没有返回流式内容');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let reasoning = '';
  let completed;
  const publish = () => onProgress?.({ text, reasoning });
  const readEvent = (frame) => {
    const lines = frame.split('\n');
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    const eventType = event.type || lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
    if (eventType === 'error' || eventType === 'response.failed' || event.error) {
      throw new Error(event.error?.message || event.response?.error?.message || event.message || '生成失败');
    }
    if (eventType === 'response.output_text.delta' && typeof event.delta === 'string') {
      text += event.delta;
      publish();
    } else if (eventType === 'response.reasoning_summary_text.delta' && typeof event.delta === 'string') {
      reasoning += event.delta;
      publish();
    } else if (eventType === 'response.completed') {
      completed = event.response;
    } else if (mode === 'chat') {
      for (const choice of event.choices || []) {
        if (typeof choice.delta?.content === 'string') text += choice.delta.content;
      }
      publish();
    }
  };
  const consume = () => {
    buffer = buffer.replace(/\r\n/g, '\n');
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      readEvent(frame);
    }
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    consume();
  }
  buffer += decoder.decode();
  consume();
  if (buffer.trim()) readEvent(buffer);
  if (!text && completed) text = responseText(completed, mode);
  if (!reasoning && completed) reasoning = reasoningSummary(completed);
  publish();
  if (!text) throw new Error('接口没有返回文本');
  return text;
}

export async function requestAi(settings, prompt, signal, onProgress) {
  if (!settings.url || !settings.key || !settings.model) throw new Error('请先在网页设置中填写 Base URL、Key 和模型名');
  const path = new URL(settings.url).pathname.replace(/\/+$/, '');
  const mode = path.endsWith('/responses') ? 'responses'
    : path.endsWith('/chat/completions') ? 'chat'
      : settings.mode === 'auto' ? (path.includes('/backend-api/codex') ? 'responses' : 'chat') : settings.mode;
  const stream = settings.stream !== false;
  const body = mode === 'responses'
    ? {
      model: settings.model, input: prompt, stream,
      ...(['auto', 'concise', 'detailed'].includes(settings.reasoningSummary)
        ? { reasoning: { summary: settings.reasoningSummary } } : {}),
    }
    : { model: settings.model, messages: [{ role: 'user', content: prompt }], stream };
  const response = await fetch(`/api/openai/v1/${mode === 'responses' ? 'responses' : 'chat/completions'}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${settings.key}`, 'X-Upstream-Base-URL': settings.url, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error?.message || result.message || `请求失败（HTTP ${response.status}）`);
  }
  if (response.headers?.get('content-type')?.includes('text/event-stream')) {
    return readAiStream(response, mode, onProgress);
  }
  const result = await response.json().catch(() => ({}));
  const text = responseText(result, mode);
  onProgress?.({ text, reasoning: reasoningSummary(result) });
  if (!text) throw new Error('接口没有返回文本');
  return text;
}

export function parseEffectKeySuggestion(reply) {
  const firstLine = String(reply || '')
    .trim()
    .replace(/^```[^\n]*\n?/i, '')
    .replace(/\n?```$/, '')
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, ''))
    .find(Boolean) || '';
  const candidate = firstLine
    .replace(/^(?:建议名称|词条名|key)\s*[:：=]\s*/i, '')
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim();
  if (!/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(candidate)) {
    throw new Error('AI 返回的名称格式不正确，请重试');
  }
  return candidate;
}

export async function suggestEffectKey(settings, effect, existingKeys, signal, onProgress) {
  const prompt = `请根据词条描述，为这个词条生成一个简短、清晰、见名知意的英文 key。\n` +
    `只输出一个全小写 snake_case 标识符，不要解释、不要代码块。建议包含 2 到 5 个简短单词。\n` +
    `不得与已使用的 key 重复。\n` +
    (effect.group !== undefined ? `分组：${effect.group || '未分组'}\n` : '') +
    `词条描述：${effectDescription(effect) || '（空）'}\n` +
    `参数：${(effect.params || []).map((param) => param.key).filter(Boolean).join(', ') || '无'}\n` +
    `已使用 key：${JSON.stringify(existingKeys || [])}`;
  const reply = await requestAi(settings, prompt, signal, onProgress);
  return parseEffectKeySuggestion(reply);
}

export async function detectAiModels(settings, signal) {
  if (!settings.url || !settings.key) throw new Error('请先填写 Base URL 和 Key');
  const response = await fetch('/api/openai/v1/models', {
    method: 'GET',
    headers: { Authorization: `Bearer ${settings.key}`, 'X-Upstream-Base-URL': settings.url },
    signal,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || result.message || `检测失败（HTTP ${response.status}）`);
  const items = Array.isArray(result.data) ? result.data : Array.isArray(result.models) ? result.models : [];
  const models = [...new Set(items.map((item) => typeof item === 'string' ? item : item?.id)
    .filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))]
    .sort((a, b) => a.localeCompare(b));
  if (!models.length) throw new Error('接口没有返回模型列表');
  return models;
}

function parseJsonReply(text) {
  const clean = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(clean); } catch { /* 尝试从带说明的回复中提取对象 */ }
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1));
  throw new Error('AI 没有返回可解析的 JSON');
}

function stringArgs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, value == null ? '' : Array.isArray(value) ? JSON.stringify(value) : String(value)]));
}

export function parseAiSuggestions(text, ws, object) {
  const data = parseJsonReply(text);
  const raw = Array.isArray(data?.suggestions) ? data.suggestions : Array.isArray(data?.effects) ? data.effects : null;
  if (!raw) throw new Error('AI 返回的 JSON 缺少 suggestions 数组');
  if (raw.length > 30) throw new Error('建议超过 30 条，请缩小任务范围后重试');
  const existing = new Set((object.effects || []).map((item) => JSON.stringify(item.effect !== undefined
    ? { effect: item.effect, args: item.args || {} }
    : { hook: item.hookCode || item.hook || '', args: item.hookArgs || item.args || {}, code: item.code || '' })));
  return raw.map((item, index) => {
    const reason = typeof item?.reason === 'string' ? item.reason : '';
    let value;
    let title;
    let preview;
    let problems = [];
    if (typeof item?.effect === 'string') {
      value = createInstance({ effect: item.effect, args: stringArgs(item.args) });
      const def = findEffect(ws, value.effect);
      title = def ? def.name : value.effect;
      preview = def ? renderInstance(ws, object, value).text : value.effect;
      problems = validateInstance(ws, value, object);
      if (def) {
        const keys = new Set((def.params || []).map((param) => param.key));
        for (const key of Object.keys(value.args)) if (!keys.has(key)) problems.push({ message: `词条没有参数「${key}」` });
      }
    } else if (typeof item?.hook === 'string') {
      value = createBlock({ hook: item.hook, args: stringArgs(item.args), code: String(item.code || '') });
      title = `#${value.hookCode}`;
      preview = value.code;
      problems = validateBlock(ws, null, value, { object });
      if (!value.code.trim()) problems.push({ message: '自定义效果代码为空' });
      const hook = (ws.hooks || []).find((entry) => entry.code === value.hookCode);
      if (hook) {
        const keys = new Set((hook.params || []).map((param) => param.key));
        for (const key of Object.keys(value.hookArgs)) if (!keys.has(key)) problems.push({ message: `事件没有参数「${key}」` });
      }
    } else {
      problems = [{ message: '既不是词条引用，也不是自定义效果' }];
      title = `建议 ${index + 1}`;
      preview = JSON.stringify(item);
    }
    const signature = value && JSON.stringify(value.effect !== undefined
      ? { effect: value.effect, args: value.args }
      : { hook: value.hookCode, args: value.hookArgs, code: value.code });
    if (signature && existing.has(signature)) problems.push({ message: '与现有配置重复' });
    if (signature) existing.add(signature);
    return { value, title, preview, reason, problems, valid: !!value && problems.length === 0 };
  });
}
