import { codeCalls, maskNonCode, readCall } from './code-syntax.js';
import { readBuffOption } from './buff-arguments.js';
import { variableContext } from './code-variables.js';
import { PET_BUFF_MUTATIONS } from './battle-types.js';

const legacyCalls = {
  attachPetBuff: 'attach',
  attachPetBuff2: 'attach',
  attachPetBuff3: 'attach',
  attachPetBuffExt: 'attachWith',
  attachPetBuffExt2: 'attachWith',
  clearPetBuffCount: 'clear',
  clearPetBuffValue: 'clear',
  consumePetBuffCount: 'consume',
  consumePetBuffValue: 'consume',
};

export const isLegacyBuffFunction = key => Object.hasOwn(legacyCalls, key);

const legacyPetMethods = {
  attachWithCountBuff: ['attachBuff', 'count'],
  attachWithRoundBuff: ['attachBuff', 'round'],
  attachWithRoundCountBuff: ['attachBuff', 'round', 'count'],
  clearBuff: ['consumeBuff'],
  consumeBuff: ['consumeBuff', 'count'],
};

function replaceFields(code) {
  if (!/\b(?:beforeValue|value)\b/.test(code)) return code;
  const context = variableContext(code);
  const edits = [];
  for (const field of context.members()) {
    if (field.key === 'value' && ['Buff', 'BuffContext', 'BuffEvent'].includes(field.type)) {
      edits.push({ start: field.index, end: field.index + 5, text: 'count' });
    } else if (field.key === 'beforeValue' && field.type === 'BuffEvent') {
      edits.push({ start: field.index, end: field.index + 11, text: 'beforeCount' });
    }
  }
  for (const { index, end, type } of context.subscripts()) {
    if (!['Buff', 'BuffContext', 'BuffEvent'].includes(type)) continue;
    const field = /^\[\s*(["'])(value|beforeValue)\1\s*\]$/.exec(code.slice(index, end));
    if (!field || (field[2] === 'beforeValue' && type !== 'BuffEvent')) continue;
    const start = index + field[0].indexOf(field[2]);
    edits.push({ start, end: start + field[2].length, text: field[2] === 'value' ? 'count' : 'beforeCount' });
  }
  return applyEdits(code, edits);
}

function applyEdits(code, edits) {
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    code = code.slice(0, start) + text + code.slice(end);
  }
  return code;
}

function migrateAction(name, args) {
  const [target, id, ...rest] = args;
  const method = legacyCalls[name];
  const operands = ['both', "'both'", '"both"'].includes(target) ? ['self', 'oppo'] : [target];
  const receiver = pet => /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(pet) ? pet : `(${pet})`;
  const call = (pet, buffId, method, params = []) => `${receiver(pet)}.${method}Buff(${[buffId, ...params].join(', ')})`;
  if (method === 'attach') {
    return operands.flatMap(pet => [id, ...rest].map(buffId => call(pet, buffId, 'attach')));
  }
  if (method !== 'attachWith') return operands.map(pet => call(pet, id, method, rest));

  const attrs = {};
  for (let index = 0; index < rest.length; index += 2) {
    const type = rest[index].replace(/^['"]|['"]$/g, '');
    if (!['round', 'count', 'value'].includes(type) || !rest[index + 1]) return null;
    const key = type === 'value' ? 'count' : type;
    const amount = rest[index + 1];
    attrs[key] = attrs[key] ? `(${attrs[key]}) + (${amount})` : amount;
  }
  const options = Object.entries(attrs).map(([key, amount]) => `${key} = ${amount}`);
  return options.length ? operands.map(pet => call(pet, id, 'attach', options)) : null;
}

function replaceCalls(code) {
  const mask = maskNonCode(code);
  const edits = [];
  for (const call of codeCalls(code, mask)) {
    if (!isLegacyBuffFunction(call.name) || !call.args || call.args.length < 2
      || (edits.length && call.index < edits.at(-1).end)) continue;
    const args = call.args.map(arg => replaceCalls(arg.raw.trim()));
    const actions = migrateAction(call.name, args);
    if (!actions) continue;
    const lineStart = code.lastIndexOf('\n', call.index - 1) + 1;
    const indent = code.slice(lineStart, call.index);
    const rest = mask.slice(call.end + 1);
    const standalone = !indent.trim() && /^(?:[ \t]*;)?[ \t]*(?:\r?\n|$)/.test(rest);
    const text = actions.length === 1 ? actions[0]
      : standalone ? actions.join(`;\n${indent}`)
      : `(${actions.join(', ')})`;
    edits.push({ start: call.index, end: call.end + 1, text });
  }
  return applyEdits(code, edits);
}

const oldBuffMethods = new Map([...PET_BUFF_MUTATIONS.map(({ key }) => key), ...Object.keys(legacyPetMethods)]
  .map(key => [key.slice(0, -4), key]));

function replaceBuffMemberCalls(code) {
  if (!/\bbuff\s*\(/.test(code)) return code;
  const mask = maskNonCode(code);
  const edits = [];
  for (const lookup of codeCalls(code, mask)) {
    if (lookup.args?.length !== 1 || !lookup.args[0].raw.trim()) continue;
    const member = /\.\s*(buff)\s*$/.exec(mask.slice(0, lookup.open));
    if (!member) continue;
    const start = member.index + member[0].indexOf('buff');
    if (edits.length && start < edits.at(-1).end) continue;
    const suffix = /^\s*\.\s*([A-Za-z]\w*)\s*\(/.exec(mask.slice(lookup.end + 1));
    const method = oldBuffMethods.get(suffix?.[1]);
    if (!method) continue;
    const call = readCall(code, mask, lookup.end + suffix[0].length);
    if (!call) continue;
    const args = [...lookup.args, ...call.args].map(({ raw }) => replaceBuffMemberCalls(raw.trim()));
    edits.push({ start, end: call.end + 1, text: `${method}(${args.join(', ')})` });
  }
  return applyEdits(code, edits);
}

export function migratePetBuffCalls(code) {
  if (!/\b(?:attachWith\w*Buff|clearBuff|consumeBuff)\b/.test(code)) return code;
  const mask = maskNonCode(code);
  const edits = [];
  for (const call of codeCalls(code, mask)) {
    const method = call.name.split('.').at(-1);
    if (!Object.hasOwn(legacyPetMethods, method) || !call.args) continue;
    const [replacement, ...names] = legacyPetMethods[method];
    const methodStart = mask.lastIndexOf(method, call.open);
    if (!/\.\s*$/.test(mask.slice(0, methodStart))) continue;
    if (call.args.length !== names.length + 1 || call.args.some(arg => !arg.raw.trim())) continue;
    if (method === 'consumeBuff' && readBuffOption(call.args[1])) continue;
    if (method !== replacement) edits.push({ start: methodStart, end: methodStart + method.length, text: replacement });
    for (const [index, name] of names.entries()) {
      const arg = call.args[index + 1];
      const start = arg.start + arg.raw.search(/\S/);
      edits.push({ start, end: start, text: `${name} = ` });
    }
  }
  return applyEdits(code, edits);
}

export function migrateBuffCode(code) {
  return migratePetBuffCalls(replaceBuffMemberCalls(replaceCalls(replaceFields(code))));
}
