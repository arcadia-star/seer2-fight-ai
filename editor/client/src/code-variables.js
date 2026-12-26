import { maskNonCode, readCall } from './code-syntax.js';
import { buffOptionLabelOffsets } from './buff-arguments.js';
import { isBuffVarsType, variableFields } from './battle-types.js';
import { BUILTIN_FUNCTIONS } from './builtin-functions.js';
import { EVENT_GLOBALS } from './event-types.js';

/** 识别内置结构体、成员、局部别名与 for...of 变量，并保留块级作用域。 */
export function variableContext(code, mask = maskNonCode(code), sharedCode = '') {
  const optionLabels = buffOptionLabelOffsets(code, mask);
  const tokens = [...mask.matchAll(/[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*|[^\s]/g)]
    .map(match => ({ value: match[0], start: match.index, end: match.index + match[0].length }));
  const pairs = new Map(), openings = new Map(), stack = [], scopes = [];
  const closers = { ')': '(', ']': '[', '}': '{' };
  for (const [i, token] of tokens.entries()) {
    if (['(', '[', '{'].includes(token.value)) stack.push(i);
    else if (closers[token.value] && tokens[stack.at(-1)]?.value === closers[token.value]) {
      const open = stack.pop();
      pairs.set(open, i);
      openings.set(i, open);
    }
  }
  for (const [i, token] of tokens.entries()) {
    if (token.value === '{') scopes.push({ start: token.end, end: tokens[pairs.get(i)]?.start ?? code.length + 1 });
  }

  const bindings = new Map(Object.entries({ self: 'Pet', oppo: 'Pet', arena: 'Arena', config: 'Config', skill: 'SkillContext',
    ...Object.fromEntries(EVENT_GLOBALS.map(def => [def.key, def.type])) })
    .map(([name, type]) => [name, [{ name, type, builtin: true, start: 0, end: code.length + 1 }]]));
  if (sharedCode.trim()) {
    for (const binding of variableContext(sharedCode).variablesAt()) {
      if (binding.builtin) continue;
      bindings.set(binding.name, [{ ...binding, shared: true, start: 0, end: code.length + 1 }]);
    }
  }
  const bindingAt = (name, index) => bindings.get(name)?.findLast(binding => binding.start <= index && index <= binding.end);
  const typeOf = (name, index = code.length) => bindingAt(name, index)?.type;
  const identifier = /^[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*/;
  const expressionType = (source, index = code.length) => {
    source = source.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(source) || /^(?:skill|buff|emblem|item|weather|system|petSex|petType|petCharacter|skillCategory|hurtCategory|itemCategory|hurtType):\d+$/.test(source)) return 'number';
    if (/^(?:true|false)$/.test(source)) return 'boolean';
    let offset = 0, type;
    if (source[0] === '(') {
      const group = readCall(source, source, 0);
      if (!group) return undefined;
      type = expressionType(source.slice(1, group.end), index);
      offset = group.end + 1;
    } else {
      const root = source.match(identifier);
      if (!root) return undefined;
      type = typeOf(root[0], index);
      offset = root[0].length;
      while (/\s/.test(source[offset] || '') && offset < source.length) offset++;
      const fn = !bindingAt(root[0], index) && BUILTIN_FUNCTIONS.find(fn => fn.key === root[0]);
      if (fn && source[offset] === '(') {
        const call = readCall(source, source, offset);
        if (!call) return undefined;
        type = fn.returns;
        offset = call.end + 1;
      }
    }
    while (offset < source.length) {
      while (/\s/.test(source[offset] || '') && offset < source.length) offset++;
      if (offset === source.length) break;
      if (source[offset] === '.') {
        offset++;
        while (/\s/.test(source[offset] || '') && offset < source.length) offset++;
        const key = source.slice(offset).match(identifier)?.[0];
        const field = variableFields(type).find(field => field.key === key) || (isBuffVarsType(type) ? { type: 'number' } : undefined);
        if (!field) return undefined;
        offset += key.length;
        if (field.params) {
          while (/\s/.test(source[offset] || '') && offset < source.length) offset++;
          if (source[offset] !== '(') return undefined;
          const call = readCall(source, source, offset);
          if (!call) return undefined;
          offset = call.end + 1;
        }
        type = field.type;
      } else if (source[offset] === '[' && (type?.endsWith('[]') || isBuffVarsType(type))) {
        const subscript = readCall(source, source, offset);
        if (!subscript) return undefined;
        type = isBuffVarsType(type) ? 'number' : type.slice(0, -2);
        offset = subscript.end + 1;
      } else return undefined;
    }
    if (type === 'i32') return 'number';
    if (type === 'i32[]') return 'number[]';
    if (type?.includes('|') && /\bany\b/.test(type)) return type.endsWith('[]') ? 'any[]' : 'any';
    return type;
  };
  // 返回语句之后的位置；即使循环体没有花括号，也不会把变量泄漏到下一句。
  const statementEnd = (index) => {
    const token = tokens[index];
    if (!token) return code.length + 1;
    if (token.value === '{') return tokens[pairs.get(index)]?.end ?? code.length + 1;
    if (['if', 'for', 'while'].includes(token.value) && tokens[index + 1]?.value === '(') {
      const close = pairs.get(index + 1);
      if (close === undefined) return code.length + 1;
      let end = statementEnd(close + 1);
      if (token.value === 'if') {
        const next = tokens.findIndex(item => item.start >= end);
        if (tokens[next]?.value === 'else') end = statementEnd(next + 1);
      }
      return end;
    }
    for (let i = index; i < tokens.length; i++) {
      if (tokens[i].value === ';') return tokens[i].end;
      if (tokens[i].value === '}') return tokens[i].start;
      if (i > index && /[\r\n]/.test(mask.slice(tokens[i - 1].end, tokens[i].start))) return tokens[i - 1].end;
      if (pairs.has(i)) i = pairs.get(i);
    }
    return code.length + 1;
  };
  const declarationOffsets = new Set();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value === '=' && tokens[i + 1]?.value === '>' && tokens[i + 1].start === tokens[i].end) {
      let param = null;
      if (tokens[i - 1]?.value === ')') {
        const open = openings.get(i - 1);
        if (open !== undefined && i - 1 - open === 2 && identifier.test(tokens[open + 1].value)) param = tokens[open + 1];
      } else if (i > 0 && identifier.test(tokens[i - 1].value) && tokens[i - 2]?.value !== '.') {
        param = tokens[i - 1];
      }
      if (param) {
        declarationOffsets.add(param.start);
        let bodyEnd = code.length + 1;
        const bodyStart = tokens[i + 1].end;
        if (tokens[i + 2]?.value === '{') {
          bodyEnd = tokens[pairs.get(i + 2)]?.end ?? code.length + 1;
        } else {
          for (let k = i + 2; k < tokens.length; k++) {
            if ([',', ')', ';', '}'].includes(tokens[k].value)) { bodyEnd = tokens[k].start; break; }
            if (pairs.has(k)) k = pairs.get(k);
          }
        }
        if (!bindings.has(param.value)) bindings.set(param.value, []);
        bindings.get(param.value).push({ name: param.value, type: 'number', kind: 'const', readonly: true, start: bodyStart, end: bodyEnd });
      }
    }
    if (!['const', 'let', 'var'].includes(tokens[i].value) || tokens[i - 1]?.value === '.') continue;
    let nameIndex = i + 1;
    while (nameIndex < tokens.length) {
      const name = tokens[nameIndex];
      if (!name || !identifier.test(name.value)) break;
      declarationOffsets.add(name.start);
      let start = name.end, end = code.length + 1, type, last = nameIndex + 1;
      const scope = scopes.findLast(scope => scope.start <= start && start <= scope.end);
      if (scope) end = scope.end;
      if (tokens[i - 2]?.value === 'for' && tokens[i - 1]?.value === '(' && tokens[nameIndex + 1]?.value === 'of') {
        const close = pairs.get(i - 1);
        if (close === undefined) break;
        const iterableType = expressionType(mask.slice(tokens[nameIndex + 1].end, tokens[close].start), name.start);
        type = iterableType?.endsWith('[]') ? iterableType.slice(0, -2) : undefined;
        start = tokens[close].end;
        end = statementEnd(close + 1) - 1;
      } else if (tokens[nameIndex + 1]?.value === '=') {
        last = nameIndex + 2;
        while (last < tokens.length && ![';', ',', '}'].includes(tokens[last].value)) {
          if (last > nameIndex + 2 && /[\r\n]/.test(mask.slice(tokens[last - 1].end, tokens[last].start))) break;
          if (pairs.has(last)) last = pairs.get(last);
          last++;
        }
        type = expressionType(mask.slice(tokens[nameIndex + 1].end, tokens[last]?.start ?? code.length), name.start);
      }
      if (!bindings.has(name.value)) bindings.set(name.value, []);
      bindings.get(name.value).push({ name: name.value, type, kind: tokens[i].value, start, end });
      if (tokens[last]?.value !== ',') break;
      nameIndex = last + 1;
    }
  }
  const expressionStart = end => {
    if (end < 0) return undefined;
    const token = tokens[end];
    if (identifier.test(token.value)) {
      return tokens[end - 1]?.value === '.' ? expressionStart(end - 2) : end;
    }
    const open = openings.get(end);
    if (open === undefined) return undefined;
    if (token.value === ']') return expressionStart(open - 1);
    if (token.value === ')') return identifier.test(tokens[open - 1]?.value || '') ? expressionStart(open - 1) : open;
    return undefined;
  };
  const member = dot => {
    const start = expressionStart(dot - 1);
    if (start === undefined) return null;
    const owner = mask.slice(tokens[start].start, tokens[dot].start).trim();
    return { owner, type: expressionType(owner, tokens[dot].start), referenceStart: tokens[start].start };
  };
  return {
    typeOf,
    expressionType,
    *writes() {
      const operators = /^(?:>>>=|>>=|<<=|\*\*=|&&=|\|\|=|\?\?=|[+\-*/%&|^]=|\+\+|--|=(?!=|>))/;
      for (const [i, token] of tokens.entries()) {
        if (optionLabels.has(token.start)) continue;
        if (!identifier.test(token.value) && ![']', ')'].includes(token.value)) continue;
        const start = expressionStart(i);
        if (start === undefined) continue;
        const prefix = mask.slice(0, tokens[start].start).trimEnd().slice(-2);
        const after = mask.slice(token.end).trimStart();
        if (!operators.test(after) && !/^[+]{2}$|^--$/.test(prefix)) continue;
        const binding = bindingAt(token.value, token.start);
        const external = start !== i || (!declarationOffsets.has(token.start) && (!binding || binding.builtin || binding.shared || binding.readonly));
        yield { index: token.start, length: token.value.length, external, readonly: Boolean(binding?.readonly), bindingStart: binding?.start };
      }
    },
    memberAt(index) {
      const dot = tokens.findLastIndex(token => token.end <= index);
      return tokens[dot]?.value === '.' ? member(dot) : null;
    },
    *members() {
      for (let dot = 0; dot < tokens.length; dot++) {
        if (tokens[dot].value !== '.' || !identifier.test(tokens[dot + 1]?.value || '')) continue;
        const reference = member(dot);
        if (reference?.type) yield { ...reference, key: tokens[dot + 1].value, index: tokens[dot + 1].start };
      }
    },
    *subscripts() {
      for (const [index, token] of tokens.entries()) {
        if (token.value !== '[' || !pairs.has(index)) continue;
        const start = expressionStart(index - 1);
        if (start === undefined) continue;
        const owner = mask.slice(tokens[start].start, token.start).trim();
        yield { owner, type: expressionType(owner, token.start), index: token.start,
          end: tokens[pairs.get(index)].end, referenceStart: tokens[start].start };
      }
    },
    variablesAt(index = code.length) {
      return [...bindings.keys()].map(name => bindingAt(name, index)).filter(Boolean);
    },
    *sharedReferences() {
      for (const [index, token] of tokens.entries()) {
        const binding = bindingAt(token.value, token.start);
        if (!binding?.shared || tokens[index - 1]?.value === '.' || tokens[index + 1]?.value === ':') continue;
        if (declarationOffsets.has(token.start) || optionLabels.has(token.start)) continue;
        yield { ...token, binding };
      }
    },
    *references() {
      for (const [index, token] of tokens.entries()) {
        const binding = bindingAt(token.value, token.start);
        if (!binding || tokens[index - 1]?.value === '.' || tokens[index + 1]?.value === ':') continue;
        if (declarationOffsets.has(token.start) || optionLabels.has(token.start)) continue;
        yield { ...token, binding };
      }
    },
    *globalReferences(name, { includeUnbound = false } = {}) {
      for (const [index, token] of tokens.entries()) {
        if (token.value !== name || optionLabels.has(token.start)) continue;
        const binding = bindingAt(name, token.start);
        if (binding ? !binding.builtin : !includeUnbound) continue;
        if (tokens[index - 1]?.value === '.' || tokens[index + 1]?.value === ':') continue;
        if (['let', 'const', 'var'].includes(tokens[index - 1]?.value)) continue;
        yield token;
      }
    },
  };
}
