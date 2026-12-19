import { maskNonCode, readCall } from './code-syntax.js';
import { BUILTIN_FUNCTIONS } from './builtin-functions.js';
import { variableContext } from './code-variables.js';

const reserved = new Set(['self', 'oppo', 'arena', 'skill', 'undefined',
  ...('await break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof '
    + 'let new null return super switch this throw true try typeof var void while with yield implements interface package private protected public static').split(' '),
  ...BUILTIN_FUNCTIONS.map(fn => fn.key)]);

/** 共享区只声明变量；初始化表达式可包含调用、数组和配置参数。 */
export function sharedVariableDeclarations(code = '') {
  const mask = maskNonCode(code), declarations = [], diagnostics = [];
  let cursor = 0;
  const error = (index, message) => diagnostics.push({ severity: 'error', scope: 'code', index, length: 1, message });
  const skipSpace = () => { while (cursor < mask.length && /\s/.test(mask[cursor])) cursor++; };
  while (cursor < mask.length) {
    skipSpace();
    if (cursor === mask.length) break;
    const statement = cursor;
    const keyword = mask.slice(cursor).match(/^(let|const)\b/);
    if (!keyword) { error(cursor, '共享变量区只支持 let、const 声明'); break; }
    cursor += keyword[0].length;
    let more = true;
    while (more) {
      skipSpace();
      const name = mask.slice(cursor).match(/^[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*/)?.[0];
      if (!name) { error(cursor, '请填写共享变量名，例如 let v = 0;'); return { declarations, diagnostics }; }
      const index = cursor;
      if (reserved.has(name)) error(index, `共享变量名 ${name} 与内置名称或关键字冲突`);
      if (declarations.some(item => item.name === name)) error(index, `共享变量 ${name} 重复声明`);
      cursor += name.length;
      const afterName = cursor;
      skipSpace();
      const initialized = mask[cursor] === '=';
      if (initialized) {
        const start = ++cursor;
        while (cursor < mask.length) {
          const ch = mask[cursor];
          if ('([{'.includes(ch)) {
            const group = readCall(code, mask, cursor);
            if (!group) { error(cursor, '共享变量初始化表达式的括号未闭合'); return { declarations, diagnostics }; }
            cursor = group.end + 1;
            continue;
          }
          if (ch === ';' || ch === ',') break;
          if (ch === '\n' && code.slice(start, cursor).trim()
            && !/[=+\-*/%&|?:.]\s*$/.test(code.slice(start, cursor))
            && !/^\s*[.+\-*/%&|?:]/.test(mask.slice(cursor + 1))) break;
          cursor++;
        }
        if (!code.slice(start, cursor).trim()) error(start, `共享变量 ${name} 缺少初始值`);
      } else {
        cursor = afterName;
        while (cursor < mask.length && /[^\S\n]/.test(mask[cursor])) cursor++;
        if (keyword[0] === 'const') error(index, `共享常量 ${name} 必须有初始值`);
      }
      declarations.push({ name, kind: keyword[0], index });
      more = mask[cursor] === ',';
      if (more) cursor++;
    }
    if (mask[cursor] === ';') cursor++;
    else if (cursor < mask.length && mask[cursor] !== '\n') {
      error(cursor, '共享变量声明后需要换行或分号'); break;
    }
    if (cursor <= statement) break;
  }
  return { declarations, diagnostics };
}

/** 导入旧配置时将共享声明迁移为生命周期字段，避免浏览器旧配置丢失跨事件状态。 */
export function migrateEffectVariables(effect) {
  const variables = effect.variables || '';
  if (!variables.trim()) return effect;
  const parsed = sharedVariableDeclarations(variables);
  if (parsed.diagnostics.length) throw new Error(`词条 ${effect.key || effect.name} 的旧共享变量无法迁移：${parsed.diagnostics[0].message}`);
  const life = effect.key === 'special_trick' ? 'roundLife'
    : ['special_heart_marks', 'special_fantasy', 'special_drunk'].includes(effect.key) ? 'turnLife' : 'globalLife';
  const apply = (source, edits) => {
    for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    return source;
  };
  const starts = new Set(parsed.declarations.map(declaration => declaration.index + declaration.name.length));
  const initializerEdits = parsed.declarations.map(declaration => ({ start: declaration.index,
    end: declaration.index + declaration.name.length, text: `${life}.${declaration.name}` }));
  for (const match of maskNonCode(variables).matchAll(/\b(let|const)\b/g)) {
    if (parsed.declarations.some(declaration => declaration.index === match.index + match[0].length + variables.slice(match.index + match[0].length).match(/^\s*/)[0].length)) {
      initializerEdits.push({ start: match.index, end: match.index + match[0].length, text: '' });
    }
  }
  for (const reference of variableContext(variables).references()) if (starts.has(reference.binding.start)) {
    initializerEdits.push({ start: reference.start, end: reference.end, text: `${life}.${reference.value}` });
  }
  const initialization = apply(variables, initializerEdits).trim();
  const zeroOnly = /^(?:(?:let|const)\s+[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*\s*=\s*0\s*;?\s*)*$/.test(maskNonCode(variables));
  let flag = '__legacyInitialized';
  while (parsed.declarations.some(declaration => declaration.name === flag)) flag += '_';
  return { ...effect, blocks: (effect.blocks || []).map(block => {
    const code = block.code || '';
    const rewritten = apply(code, [...variableContext(code, undefined, variables).sharedReferences()]
      .map(reference => ({ start: reference.start, end: reference.end, text: `${life}.${reference.value}` })));
    return { ...block, code: zeroOnly ? rewritten
      : `if (${life}.${flag} == 0) {\n${initialization}\n${life}.${flag} = 1;\n}\n${rewritten}` };
  }) };
}
