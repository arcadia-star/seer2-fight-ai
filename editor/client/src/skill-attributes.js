import { codeCalls, maskNonCode } from './code-syntax.js';
import { validAttrResult } from './attr-results.js';
import { CHANGE_ATTR_NAMED_OPTIONS, readBuffOption } from './buff-arguments.js';
import { variableContext } from './code-variables.js';
import { variableFunction } from './battle-variables.js';
import { isBuiltinFunction, isRandomFunction } from './builtin-functions.js';
import { BUFF_CHANGE_HOOK, DAMAGE_ATTR_HOOK, ITEM_ATTR_HOOK, STATE_CHANGE_HOOK } from './event-types.js';

export const SKILL_ATTR_HOOK = 'onSkillAttr';
export const CHANGE_ATTR_FUNCTION = 'changeAttr';
export const ATTRIBUTE_REGISTRATIONS = {
  changeAttr: { lazy: false, conditional: false },
};
export const LEGACY_ATTRIBUTE_REGISTRATIONS = {
  changeAttr: { lazy: false, conditional: false },
  changeAttrWith: { lazy: false, conditional: true },
  changeAttrLazy: { lazy: true, conditional: false },
  changeAttrLazyWith: { lazy: true, conditional: true },
};
export const isAttributeRegistrationHook = hook =>
  [SKILL_ATTR_HOOK, ITEM_ATTR_HOOK, DAMAGE_ATTR_HOOK, STATE_CHANGE_HOOK, BUFF_CHANGE_HOOK].includes(hook);

const legacyQueries = new Set(['ctxReadAttr', 'readTurnValue', 'skillLastMissed', 'skillUseCount', 'isHurtAngerChange']);
const lazyOnlyFunctions = new Set(['clearPetBuffCount', 'clearPetBuffValue', 'consumePetBuffCount', 'consumePetBuffValue', 'dealHurt']);
const arrowPattern = /^\s*(?:([A-Za-z_$][\w$]*)|\(([^()]*)\))\s*=>\s*(?=\S)/;
const hasValue = raw => Boolean(raw?.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '').trim());

function parseArrow(visible) {
  const match = visible.match(arrowPattern);
  if (!match) return null;
  if (match[1]) return { match, params: [match[1]], invalidParams: false };
  const rawParams = match[2].trim();
  if (!rawParams) return { match, params: [], invalidParams: false };
  if (/^[A-Za-z_$][\w$]*$/.test(rawParams)) return { match, params: [rawParams], invalidParams: false };
  return { match, params: [], invalidParams: true };
}

export function* randomValueReferences(mask) {
  for (const match of mask.matchAll(/(?<![\w$.])rand[\w$]*/g)) {
    if (/^\s*[:(]/.test(mask.slice(match.index + match[0].length))) continue;
    yield { index: match.index, name: match[0] };
  }
}

export function skillAttrFunctionAllowed(def, lazy, definitions, visited = new Set()) {
  const key = def.code || def.key;
  if (isRandomFunction(key) || lazyOnlyFunctions.has(key)) return lazy;
  if (typeof def.implementation !== 'string') {
    return isBuiltinFunction(key) || legacyQueries.has(key) || (def.key === 'buff' && def.type === 'Buff');
  }
  if (visited.has(key)) return false;
  const context = variableContext(def.implementation);
  if (!lazy && ([...context.writes()].some(write => write.external)
    || [...randomValueReferences(maskNonCode(def.implementation))].some(reference => definitions.has(reference.name)))) return false;
  const path = new Set([...visited, key]);
  for (const call of codeCalls(def.implementation)) {
    if (isControlCall(call.name)) continue;
    const member = variableFunction(call.name, context, call.index);
    if (member) {
      if (member.mutates && !lazy) return false;
      continue;
    }
    const called = definitions.get(call.name);
    if (!called || !skillAttrFunctionAllowed(called, lazy, definitions, path)) return false;
  }
  return true;
}

const isControlCall = name => ['if', 'else', 'for', 'while', 'switch', 'return', 'function'].includes(name);

export function skillAttrScopes(code, calls = [...codeCalls(code)], { addOnly = false, allowLazy = true, allowedOps = null } = {}) {
  const callbacks = [], diagnostics = [];
  const report = (index, length, message) => diagnostics.push({ severity: 'error', scope: 'code', index, length, message });
  const reportCall = (call, message) => report(call.index, call.name.length, message);
  for (const call of calls) {
    if (call.name !== CHANGE_ATTR_FUNCTION) continue;
    if (calls.some(parent => parent.name === CHANGE_ATTR_FUNCTION && parent.open < call.index && call.index < parent.end)) {
      reportCall(call, '属性修改只能在事件中登记');
      continue;
    }
    if (!call.args) continue;
    const [operation, ...rest] = call.args;
    if (!operation || !hasValue(operation.raw) || readBuffOption(operation)) {
      reportCall(call, 'changeAttr 的第一个参数必须是操作类型');
      continue;
    }
    if (addOnly && !/^\s*(?:add|"add"|'add')\s*$/.test(operation.raw)) {
      reportCall(call, '必中和必暴的修改项使用 add 累加');
    }
    if (allowedOps?.length) {
      const opKey = operation.raw.trim().replace(/^(['"])(.*)\1$/, '$2');
      if (opKey && !/^\$|\{\{/.test(opKey) && !allowedOps.includes(opKey)) {
        report(operation.start, operation.raw.length, `当前阶段仅允许使用 ${allowedOps.join(' / ')} 操作`);
      }
    }

    let positionalAmount = null;
    let seenNamed = false;
    const named = new Map();

    for (let idx = 0; idx < rest.length; idx += 1) {
      const arg = rest[idx];
      const option = readBuffOption(arg);
      if (!option) {
        if (!hasValue(arg.raw)) {
          report(arg.start, arg.raw.length || 1, 'changeAttr 存在空参数');
          continue;
        }
        if (idx > 0 || seenNamed) {
          report(arg.start, arg.raw.length || 1, 'changeAttr 的可选参数须写成 value / lazy / preview / condition / description / sideEffect = 表达式');
          continue;
        }
        const arrow = parseArrow(arg.visible);
        if (arrow) {
          report(arg.start, arg.raw.length || 1, '只读回调请使用命名参数 value = (…) => …');
          callbacks.push({ start: arg.start, end: arg.end, lazy: false, param: arrow.params[0] || null });
          positionalAmount = arg;
          continue;
        }
        positionalAmount = arg;
        continue;
      }

      seenNamed = true;
      if (!CHANGE_ATTR_NAMED_OPTIONS.includes(option.name)) {
        report(option.index, option.name.length, `changeAttr 不支持命名参数「${option.name}」`);
        continue;
      }
      if (named.has(option.name)) {
        report(option.index, option.name.length, `changeAttr 的命名参数「${option.name}」重复`);
        continue;
      }
      if (!hasValue(option.value)) {
        report(option.index, option.name.length, `changeAttr 的命名参数「${option.name}」缺少值`);
        continue;
      }
      named.set(option.name, { arg, option });

      if (option.name === 'value' || option.name === 'lazy' || option.name === 'preview' || option.name === 'condition') {
        const arrow = parseArrow(option.valueVisible);
        if (!arrow) {
          const message = option.name === 'lazy'
            ? 'lazy 命名参数需要返回 { ok, value } 的箭头函数'
            : option.name === 'preview'
              ? 'preview 命名参数需要返回 { ok, value } 或 { ok, min, max } 的只读箭头函数'
              : option.name === 'condition'
                ? 'condition 命名参数需要使用只读箭头函数'
                : 'value 命名参数需要使用只读箭头函数';
          report(option.index, option.name.length, message);
          continue;
        }
        if (arrow.invalidParams) {
          report(option.valueStart, arg.end - option.valueStart, '属性计算回调最多接收 1 个只读参数，例如 () => … 或 (cur) => …');
        }
        if (option.name === 'lazy' && !allowLazy) report(option.index, option.name.length, '当前事件禁止使用 lazy 写回调');
        if (option.name === 'preview' && !allowLazy) report(option.index, option.name.length, '当前事件禁止使用 preview 预览回调');
        const body = option.valueRaw.slice(arrow.match[0].length);
        const expected = { lazy: 'result', preview: 'previewResult', value: 'number', condition: 'boolean' }[option.name];
        if (!validAttrResult(body, expected, arrow.params[0])) {
          const type = {
            result: '{ ok: true, value } 或 { ok: false }',
            previewResult: '{ ok: true, value }、{ ok: true, min, max } 或 { ok: false }',
            number: 'i32',
            boolean: 'boolean',
          }[expected];
          report(option.index, option.name.length, `${option.name} 回调必须返回 ${type}`);
        }
        callbacks.push({
          start: option.valueStart,
          end: arg.end,
          lazy: option.name === 'lazy',
          param: arrow.params[0] || null,
        });
      } else if (option.name === 'description') {
        if (!/^\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*$/.test(option.valueRaw)) {
          report(option.index, option.name.length, 'description 须为字符串');
        }
      }
    }

    const valueSources = (positionalAmount ? 1 : 0) + (named.has('value') ? 1 : 0) + (named.has('lazy') ? 1 : 0);
    if (valueSources === 0) {
      reportCall(call, 'changeAttr 缺少数值或回调（位置数值、value 或 lazy 三选一）');
    } else if (valueSources > 1) {
      reportCall(call, 'changeAttr 的位置数值、value 和 lazy 只能三选一');
    }
    if (named.has('preview') && !named.has('lazy')) {
      const { option } = named.get('preview');
      report(option.index, option.name.length, 'preview 命名参数仅可与 lazy 搭配使用');
    }
  }
  return { callbacks, diagnostics, lazyAt: index => callbacks.some(scope => scope.lazy && index >= scope.start && index < scope.end) };
}

export function skillAttrLazyAtCursor(code, cursor) {
  // Completion also runs while the call is still being typed.
  const padded = code.slice(0, cursor);
  const close = [];
  for (const call of codeCalls(code)) {
    if (call.name !== CHANGE_ATTR_FUNCTION || call.open > cursor || call.end < cursor) continue;
    if (call.args) return skillAttrScopes(code).lazyAt(cursor);
    break;
  }
  const mask = maskNonCode(padded);
  const pairs = { '(': ')', '[': ']', '{': '}' };
  for (const ch of mask) {
    if (pairs[ch]) close.push(pairs[ch]);
    else if (close.at(-1) === ch) close.pop();
  }
  return skillAttrScopes(padded + ' x' + close.reverse().join('')).lazyAt(cursor);
}

/** Migrate legacy changeAttrWith / changeAttrLazy / changeAttrLazyWith and positional arrows to unified changeAttr. */
export function migrateChangeAttrCode(code) {
  if (typeof code !== 'string' || !/\bchange(?:Attr|Damge)/.test(code)) return code;
  const mask = maskNonCode(code);
  const edits = [];
  const legacyPrefix = /^changeDamge/;
  const trimStartOffset = arg => {
    const lead = arg.raw.match(/^\s*/)?.[0].length || 0;
    return arg.start + lead;
  };
  for (const call of codeCalls(code, mask)) {
    const normalizedName = call.name.replace(legacyPrefix, 'changeAttr');
    if (!Object.hasOwn(LEGACY_ATTRIBUTE_REGISTRATIONS, normalizedName) || !call.args) continue;
    const def = LEGACY_ATTRIBUTE_REGISTRATIONS[normalizedName];
    if (call.name !== CHANGE_ATTR_FUNCTION) {
      edits.push({ start: call.index, end: call.index + call.name.length, text: CHANGE_ATTR_FUNCTION });
    }
    const [, valueArg, predicateArg, descriptionArg] = call.args;
    if (valueArg && !readBuffOption(valueArg)) {
      if (def.lazy) {
        edits.push({ start: trimStartOffset(valueArg), end: trimStartOffset(valueArg), text: 'lazy = ' });
      } else if (parseArrow(valueArg.visible)) {
        edits.push({ start: trimStartOffset(valueArg), end: trimStartOffset(valueArg), text: 'value = ' });
      }
    }
    if (def.conditional && predicateArg && !readBuffOption(predicateArg)) {
      edits.push({ start: trimStartOffset(predicateArg), end: trimStartOffset(predicateArg), text: 'condition = ' });
    }
    if (def.conditional && descriptionArg && !readBuffOption(descriptionArg)) {
      edits.push({ start: trimStartOffset(descriptionArg), end: trimStartOffset(descriptionArg), text: 'description = ' });
    }
  }
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    code = code.slice(0, edit.start) + edit.text + code.slice(edit.end);
  }
  return code;
}
