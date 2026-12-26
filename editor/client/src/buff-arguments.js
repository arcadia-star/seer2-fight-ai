import { codeCalls, maskNonCode } from './code-syntax.js';
import { STATE_ATTR_OPTIONS, STATE_CHANGE_OPTIONS } from './event-types.js';

export const BUFF_MERGE_OP_VALUES = Object.freeze(['set', 'add', 'nlt']);
export const BUFF_NAMED_OPTIONS = {
  attachBuff: ['round', 'count', 'point', 'value', 'roundOp', 'countOp', 'pointOp', 'valueOp', 'sideEffect'],
  consumeBuff: ['count', 'point'],
};
export const CHANGE_STATE_NAMED_OPTIONS = Object.freeze(['sideEffect', 'transferred']);
export const TRANSFORM_NAMED_OPTIONS = Object.freeze(['keepSkills', 'keepFeature', 'keepEmblems', 'keepHpMode', 'keepStages', 'keepBuffs', 'keepTransform']);
export const CHANGE_ATTR_NAMED_OPTIONS = Object.freeze(['value', 'lazy', 'preview', 'condition', 'description', 'sideEffect']);
export const DEAL_HURT_NAMED_OPTIONS = Object.freeze(['category', 'critical', 'ignoreShield', 'sideEffect', 'nonLethal', 'split', 'typeRate']);
const hasValue = raw => Boolean(raw?.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '').trim());

function namedBuffMethod(call, mask) {
  const key = call.name.split('.').at(-1);
  if (Object.hasOwn(BUFF_NAMED_OPTIONS, key) && (call.name !== key || /\.\s*$/.test(mask.slice(0, call.index)))) return key;
}

function isChangeStateMethod(call, mask) {
  const key = call.name.split('.').at(-1);
  return key === 'changeState' && (call.name !== key || /\.\s*$/.test(mask.slice(0, call.index)));
}

function isTransformMethod(call, mask) {
  const key = call.name.split('.').at(-1);
  return key === 'transform' && (call.name !== key || /\.\s*$/.test(mask.slice(0, call.index)));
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

export function changeStateMethodArguments(call) {
  const [attrArg, opArg, amountArg, ...rest] = call.args || [];
  const options = [];
  const issues = [];
  const seen = new Set();
  const names = CHANGE_STATE_NAMED_OPTIONS;
  const checkPos = (arg, label) => {
    if (!hasValue(arg?.raw) || readBuffOption(arg)) {
      issues.push({ index: arg?.start ?? call.open, length: arg?.raw.length || 1, message: `changeState 缺少${label}参数` });
      return null;
    }
    return arg.raw.trim().replace(/^['"]|['"]$/g, '');
  };
  const attrLit = checkPos(attrArg, '第 1 个状态属性');
  const opLit = checkPos(opArg, '第 2 个操作类型');
  checkPos(amountArg, '第 3 个数值');

  if (attrLit && !/^\$|\{\{/.test(attrLit) && /^[A-Za-z_]\w*$/.test(attrLit) && !STATE_ATTR_OPTIONS.includes(attrLit)) {
    issues.push({ index: attrArg.start, length: attrArg.raw.length || 1,
      message: `changeState 不支持状态属性「${attrLit}」，仅支持 ${STATE_ATTR_OPTIONS.join(' / ')}` });
  }
  if (opLit && !/^\$|\{\{/.test(opLit) && /^[A-Za-z_]\w*$/.test(opLit) && !STATE_CHANGE_OPTIONS.op.includes(opLit)) {
    issues.push({ index: opArg.start, length: opArg.raw.length || 1,
      message: `changeState 不支持操作「${opLit}」，仅支持 ${STATE_CHANGE_OPTIONS.op.join(' / ')}` });
  } else if (attrLit === 'alive' && opLit && opLit !== 'set' && !/^\$|\{\{/.test(opLit)) {
    issues.push({ index: opArg.start, length: opArg.raw.length || 1,
      message: 'changeState 修改 alive 时仅支持 set 操作' });
  }

  for (const arg of rest) {
    const option = readBuffOption(arg);
    let message;
    if (!option) message = `changeState 的可选参数须写成 ${names.map(name => name + ' = 表达式').join(' 或 ')}`;
    else if (!names.includes(option.name)) message = `changeState 不支持命名参数「${option.name}」`;
    else if (seen.has(option.name)) message = `changeState 的命名参数「${option.name}」重复`;
    else if (!hasValue(option.value)) message = `changeState 的命名参数「${option.name}」缺少值`;
    if (message) issues.push({ index: option?.index ?? arg.start, length: option?.name.length || arg.raw.length || 1, message });
    if (option) {
      options.push(option);
      seen.add(option.name);
    }
  }
  return { options, issues };
}

export function transformMethodArguments(call) {
  const [monsterArg, ...rest] = call.args || [];
  const options = [];
  const issues = [];
  const seen = new Set();
  const names = TRANSFORM_NAMED_OPTIONS;
  if (!hasValue(monsterArg?.raw) || readBuffOption(monsterArg)) {
    issues.push({ index: monsterArg?.start ?? call.open, length: monsterArg?.raw.length || 1, message: 'transform 的第一个参数必须是目标形态 ID' });
  }
  for (const arg of rest) {
    const option = readBuffOption(arg);
    let message;
    if (!option) message = `transform 的可选参数须写成 ${names.map(name => name + ' = 表达式').join(' 或 ')}`;
    else if (!names.includes(option.name)) message = `transform 不支持命名参数「${option.name}」`;
    else if (seen.has(option.name)) message = `transform 的命名参数「${option.name}」重复`;
    else if (!hasValue(option.value)) message = `transform 的命名参数「${option.name}」缺少值`;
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
  if (!/\b(?:attachBuff|consumeBuff|changeState|transform|changeAttr|dealHurt)\b/.test(mask)) return offsets;
  for (const call of codeCalls(code, mask)) {
    if (!call.args) continue;
    const isDealHurt = call.name === 'dealHurt';
    const isChangeState = isChangeStateMethod(call, mask);
    const isTransform = isTransformMethod(call, mask);
    if (!namedBuffMethod(call, mask) && !isChangeState && !isTransform && call.name !== 'changeAttr' && !isDealHurt) continue;
    const startIdx = isDealHurt ? 4 : isChangeState ? 3 : 1;
    for (const arg of call.args.slice(startIdx)) {
      const option = readBuffOption(arg);
      if (option) offsets.add(option.index);
    }
  }
  return offsets;
}

/** Translate DSL named options (buff methods, changeState, transform, changeAttr and dealHurt) into object arguments, preserving order and comments. */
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
    if (isChangeStateMethod(call, mask)) {
      const { options, issues } = changeStateMethodArguments(call);
      if (issues.length) throw new SyntaxError(issues[0].message);
      if (!options.length) continue;
      edits.push([options[0].index, 0, '{ '], [call.end, 0, ' }']);
      for (const option of options) edits.push([option.equals, 1, ':']);
      continue;
    }
    if (isTransformMethod(call, mask)) {
      const { options, issues } = transformMethodArguments(call);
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
