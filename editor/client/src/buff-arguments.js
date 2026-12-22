import { codeCalls, maskNonCode } from './code-syntax.js';

export const BUFF_MERGE_OP_VALUES = Object.freeze(['set', 'add', 'nlt']);
export const BUFF_NAMED_OPTIONS = {
  attachBuff: ['round', 'count', 'point', 'value', 'roundOp', 'countOp', 'pointOp', 'valueOp'],
  consumeBuff: ['count', 'point'],
};
export const CHANGE_ATTR_NAMED_OPTIONS = Object.freeze(['value', 'lazy', 'preview', 'condition', 'description']);
export const DEAL_HURT_NAMED_OPTIONS = Object.freeze(['category', 'critical', 'ignoreShield']);
const hasValue = raw => Boolean(raw?.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '').trim());

function namedBuffMethod(call, mask) {
  const key = call.name.split('.').at(-1);
  if (Object.hasOwn(BUFF_NAMED_OPTIONS, key) && (call.name !== key || /\.\s*$/.test(mask.slice(0, call.index)))) return key;
}

export function readBuffOption(arg) {
  const match = /^\s*([A-Za-z_$][\w$]*)\s*=(?!=|>)/.exec(arg.visible);
  if (!match) return null;
  return {
    name: match[1],
    index: arg.start + match[0].indexOf(match[1]),
    equals: arg.start + match[0].length - 1,
    value: arg.raw.slice(match[0].length).trim(),
    valueStart: arg.start + match[0].length,
    valueVisible: arg.visible.slice(match[0].length),
    valueRaw: arg.raw.slice(match[0].length),
  };
}

export function buffMethodArguments(call, method) {
  const [id, ...args] = call.args;
  const options = [];
  const issues = [];
  const seen = new Set();
  const names = BUFF_NAMED_OPTIONS[method];
  if (!hasValue(id?.raw) || readBuffOption(id)) {
    issues.push({ index: id?.start ?? call.open, length: id?.raw.length || 1, message: `${method} 的第一个参数必须是印记 ID` });
  }
  for (const arg of args) {
    const option = readBuffOption(arg);
    let message;
    if (!option) message = `${method} 的可选参数须写成 ${names.map(name => name + ' = 表达式').join(' 或 ')}`;
    else if (!names.includes(option.name)) message = `${method} 不支持命名参数「${option.name}」`;
    else if (seen.has(option.name)) message = `${method} 的命名参数「${option.name}」重复`;
    else if (!hasValue(option.value)) message = `${method} 的命名参数「${option.name}」缺少值`;
    else if (option.name.endsWith('Op')) {
      const opVal = option.value.replace(/^['"]|['"]$/g, '').trim();
      if (!BUFF_MERGE_OP_VALUES.includes(opVal)) {
        message = `${method} 的合并方式「${option.name}」仅支持 ${BUFF_MERGE_OP_VALUES.join(' / ')}`;
      }
    }
    if (message) issues.push({ index: option?.index ?? arg.start, length: option?.name.length || arg.raw.length || 1, message });
    if (option) {
      options.push(option);
      seen.add(option.name);
    }
  }
  return { options, issues };
}

export function buffOptionLabelOffsets(code, mask = maskNonCode(code)) {
  const offsets = new Set();
  if (!/\b(?:attachBuff|consumeBuff|changeAttr|dealHurt)\b/.test(mask)) return offsets;
  for (const call of codeCalls(code, mask)) {
    if (!call.args) continue;
    const isDealHurt = call.name === 'dealHurt';
    if (!namedBuffMethod(call, mask) && call.name !== 'changeAttr' && !isDealHurt) continue;
    for (const arg of call.args.slice(isDealHurt ? 4 : 1)) {
      const option = readBuffOption(arg);
      if (option) offsets.add(option.index);
    }
  }
  return offsets;
}

/** Translate DSL named options (buff methods and changeAttr) into object arguments, preserving order and comments. */
export function lowerBuffMethodCalls(code) {
  const mask = maskNonCode(code);
  const edits = [];
  for (const call of codeCalls(code, mask)) {
    if (!call.args) continue;
    const method = namedBuffMethod(call, mask);
    if (method) {
      const { options, issues } = buffMethodArguments(call, method);
      if (issues.length) throw new SyntaxError(issues[0].message);
      if (!options.length) continue;
      edits.push([options[0].index, 0, '{ '], [call.end, 0, ' }']);
      for (const option of options) edits.push([option.equals, 1, ':']);
      continue;
    }
    if (call.name === 'changeAttr' || call.name === 'dealHurt') {
      const options = [];
      for (const arg of call.args.slice(call.name === 'dealHurt' ? 4 : 1)) {
        const option = readBuffOption(arg);
        if (option) options.push(option);
      }
      if (!options.length) continue;
      edits.push([options[0].index, 0, '{ '], [call.end, 0, ' }']);
      for (const option of options) edits.push([option.equals, 1, ':']);
    }
  }
  for (const [index, length, replacement] of edits.sort((a, b) => b[0] - a[0])) {
    code = code.slice(0, index) + replacement + code.slice(index + length);
  }
  return code;
}
