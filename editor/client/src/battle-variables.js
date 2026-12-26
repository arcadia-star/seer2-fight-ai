import { maskNonCode, codeCalls } from './code-syntax.js';
import { buffMethodArguments, changeStateMethodArguments, transformMethodArguments } from './buff-arguments.js';
import { BUILTIN_FUNCTIONS_TS } from './builtin-functions.js';
import { variableContext } from './code-variables.js';
import { PET_FIELDS, PET_STAT_FIELDS, PET_INIT_FIELDS, PET_ENTRY_FIELDS, ARENA_FIELDS, SKILL_FIELDS, BUFF_FIELDS, ITEM_FIELDS, PET_BUFF_MUTATIONS, CHANGE_STATE_METHOD, TRANSFORM_METHOD, HURT_EVENT_FIELDS, APPEARED_RECORD_FIELDS, TURN_RECORD_FIELDS, MOVE_RECORD_FIELDS, EFFECT_SOURCE_TYPES, isBuffVarsType, variableFields } from './battle-types.js';
import { EVENT_GLOBALS, EXTRA_EVENT_TYPES, STATE_ATTR_OPTIONS, STATE_CHANGE_OPTIONS, eventGlobalAvailable } from './event-types.js';
export { PET_FIELDS, PET_STAT_FIELDS, PET_INIT_FIELDS, PET_ENTRY_FIELDS, PET_STATE_FIELDS, ARENA_FIELDS, SKILL_FIELDS, SKILL_METHOD, BUFF_FIELDS, BUFF_METHOD, ITEM_FIELDS, ITEM_METHOD, HURT_EVENT_FIELDS } from './battle-types.js';
export function variableFunction(name, context, index) {
  const dot = name.lastIndexOf('.');
  const method = name.slice(dot + 1);
  const type = dot >= 0 ? context?.expressionType(name.slice(0, dot), index) : context?.memberAt(index)?.type;
  const definition = variableFields(type).find(field => field.key === method && field.params);
  return definition ? { ...definition, code: name } : null;
}

const operationNames = [['=', 'set'], ['+=', 'add'], ['-=', 'sub'], ['*=', 'mul']];
const formatField = ({ key, description, type, operators, optional, nullable, params, signature }) => {
  if (params && signature) return `    readonly ${signature}; // ${description}`;
  const names = operationNames.filter(([operator]) => operators?.includes(operator)).map(([, name]) => name);
  const annotation = names.length ? `    #[op(${names.join(', ')})]\n` : '';
  return `${annotation}    ${names.length ? '' : 'readonly '}${key}${optional ? '?' : ''}: ${type.replace(/\bnumber\b/g, 'i32')}${nullable ? ' | null' : ''}; // ${description}`;
};
const fieldDefinitions = fields => {
  const readonlyFields = fields.filter(field => !field.operators?.length);
  const writableFields = fields.filter(field => field.operators?.length);
  return [readonlyFields, writableFields]
    .filter(group => group.length)
    .map(group => group.map(formatField).join('\n'))
    .join('\n\n');
};

export function variablesForContext({ skillContext = false, includeBuiltins = false } = {}) {
  const afterSkillList = PET_FIELDS.findIndex(field => field.key === 'skills') + 1;
  const afterBuffList = PET_FIELDS.findIndex(field => field.key === 'buffs') + 1;
  const afterItemList = PET_FIELDS.findIndex(field => field.key === 'items') + 1;
  const afterEmblemList = PET_FIELDS.findIndex(field => field.key === 'emblems') + 1;
  return `// i32 表示 32 位有符号整数

export interface BuffVars {
    #[op(set, add, sub)]
    [key: string]: i32; // 自定义变量，支持 +=、-=、= 赋值；未写入字段默认 0
}

export interface SkillVars {
    #[op(set, add, sub)]
    [key: string]: i32; // 技能自定义变量，支持 +=、-=、= 赋值；未写入字段默认 0
}

export interface PetVars {
    #[op(set, add, sub)]
    [key: string]: i32; // 精灵自定义变量，支持 +=、-=、= 赋值；未写入字段默认 0
}

export interface Skill {
${fieldDefinitions(SKILL_FIELDS)}
}

export interface Buff {
${fieldDefinitions(BUFF_FIELDS)}
}

export interface Item {
${fieldDefinitions(ITEM_FIELDS)}
}

export interface PetStat {
${fieldDefinitions(PET_STAT_FIELDS)}
}

export interface PetInit {
${fieldDefinitions(PET_INIT_FIELDS)}
}

export interface PetEntry {
${fieldDefinitions(PET_ENTRY_FIELDS)}
}

export type StateAttr = ${STATE_ATTR_OPTIONS.map(v => `'${v}'`).join(' | ')};
export type StateOp = ${STATE_CHANGE_OPTIONS.op.map(v => `'${v}'`).join(' | ')};

export interface Pet {
${fieldDefinitions(PET_FIELDS.slice(0, afterSkillList))}
    readonly skill(skillId: i32): Skill; // 查询技能
${fieldDefinitions(PET_FIELDS.slice(afterSkillList, afterBuffList))}
    readonly buff(buffId: i32): Buff; // 查询印记
    readonly hasBuff(buffId: i32): boolean; // 是否持有指定印记
${fieldDefinitions(PET_FIELDS.slice(afterBuffList, afterItemList))}
    readonly item(itemId: i32): Item; // 查询道具
    readonly bagItemCount(itemId: i32): i32; // 查询所属队伍战斗背包中指定道具的剩余数量
${fieldDefinitions(PET_FIELDS.slice(afterItemList, afterEmblemList))}
    readonly hasEmblem(emblemId: i32): boolean; // 是否佩戴指定纹章

${fieldDefinitions(PET_FIELDS.slice(afterEmblemList))}

${PET_BUFF_MUTATIONS.map(method => `    ${method.signature}; // ${method.description}`).join('\n')}
    ${CHANGE_STATE_METHOD.signature}; // ${CHANGE_STATE_METHOD.description}
    ${TRANSFORM_METHOD.signature}; // ${TRANSFORM_METHOD.description}
}

export interface Arena {
${fieldDefinitions(ARENA_FIELDS)}
}

export interface AppearedRecord {
${fieldDefinitions(APPEARED_RECORD_FIELDS)}
}

export interface CurrentTurnRecord {
${fieldDefinitions(variableFields('CurrentTurnRecord'))}
}

export interface TurnRecord {
${fieldDefinitions(TURN_RECORD_FIELDS)}
}

export interface CurrentMoveRecord {
${fieldDefinitions(variableFields('CurrentMoveRecord'))}
}

export interface MoveRecord {
${fieldDefinitions(MOVE_RECORD_FIELDS)}
}

${Object.entries(EFFECT_SOURCE_TYPES).map(([type, fields]) => `export interface ${type} {\n${fieldDefinitions(fields)}\n}`).join('\n\n')}

export type EffectSource = ${Object.keys(EFFECT_SOURCE_TYPES).join(' | ')};

// #[op(...)] 指定可用操作：set 对应 =，add 对应 +=，sub 对应 -=，mul 对应 *=；无注解的字段只读
declare const self: Pet; // 自身精灵
declare const oppo: Pet; // 对手精灵
declare const arena: Arena; // 当前战场

export type DamageChannel = 'attack' | 'fixed' | 'percent' | 'pure' | 'buff' | 'recoil' | 'reflect';
export type BuffMergeOp = 'set' | 'add' | 'nlt';
export type BuffReason = 'attach' | 'refresh' | 'consume' | 'round' | 'count' | 'point' | 'remove';
export type PetChangeReason = 'switch' | 'faint' | 'transform';

export interface HurtEvent {
${fieldDefinitions(HURT_EVENT_FIELDS)}
}

export interface BuffContext {
${fieldDefinitions(variableFields('BuffContext'))}
}

export interface SkillContext {
${fieldDefinitions(variableFields('SkillContext'))}
}

export interface EventSkillContext {
${fieldDefinitions(variableFields('EventSkillContext'))}
}

${Object.entries(EXTRA_EVENT_TYPES).map(([type, fields]) => `export interface ${type} {\n${fieldDefinitions(variableFields(type).length ? variableFields(type) : fields)}\n}`).join('\n\n')}

${EVENT_GLOBALS.map(def => `declare const ${def.key}: ${def.type}; // ${def.description}`).join('\n')}
${skillContext ? `
declare const skill: SkillContext; // 当前效果的技能来源；仅技能效果可用
` : ''}

// ok 为 true 时 value 可为 0；失败时跳过该修改
export type AttrResult =
    | { ok: true; value: i32 }
    | { ok: false; reason?: string };

// 仅用于只读预览：支持确定值、区间预测 [min, max]、可选概率 chance (0~100) 或当前未触发 { ok: false }
export type AttrPreviewResult =
    | { ok: true; value: i32; chance?: i32 }
    | { ok: true; min: i32; max: i32; chance?: i32 }
    | { ok: false };

// 技能、伤害、精灵、状态变更和印记属性共用唯一登记函数 changeAttr
export type AttrOp = 'add' | 'sub' | 'set' | 'mul' | 'nlt' | 'ngt' | 'final' | 'addPct' | 'subPct';
export type AttrValueFn = (() => i32) | ((cur: i32) => i32);
export type AttrLazyFn = (() => AttrResult) | ((cur: i32) => AttrResult);
export type AttrPreviewFn = (() => AttrPreviewResult) | ((cur: i32) => AttrPreviewResult);
export type AttrCondition = (() => boolean) | ((cur: i32) => boolean);

// amount / value / lazy 三选一；preview 仅可与 lazy 搭配且只读；命名参数使用 =，顺序任意；#onPetAttr 禁止使用 lazy
declare function changeAttr(
    op: AttrOp,
    amount?: i32,
    *,
    value?: AttrValueFn,
    lazy?: AttrLazyFn,
    preview?: AttrPreviewFn,
    condition?: AttrCondition,
    description?: string,
    sideEffect: i32 = 0,
): void;${includeBuiltins ? `\n\n${BUILTIN_FUNCTIONS_TS}` : ''}`;
}

export const VARIABLES_TS = variablesForContext({ skillContext: true });

/** 内置变量和已推断类型的局部变量共用字段、只读和可用事件校验。 */
export function validateVariableAccess(code, { hookCode = '', hookless = false, skillContext = false, effectKind, object, enumOffsets = new Set(), variables = '', lazyAt = () => false } = {}) {
  const mask = maskNonCode(code), out = [];
  const context = variableContext(code, mask, variables);
  if (!skillContext) {
    for (const reference of context.globalReferences('skill')) {
      if (enumOffsets.has(reference.start)) continue;
      out.push({ severity: 'error', scope: 'code', index: reference.start, length: reference.value.length,
        message: 'skill 仅支持在技能词条或技能自定义效果中使用' });
    }
  }
  const checkWrite = (field, index, end, path, referenceStart) => {
    const after = mask.slice(end);
    const operator = after.match(/^\s*(?:\)\s*)*(>>>=|>>=|<<=|\*\*=|&&=|\|\|=|\?\?=|[+\-*/%&|^]=|\+\+|--|=(?!=|>))/)?.[1]
      || mask.slice(0, referenceStart).match(/(\+\+|--)\s*(?:\(\s*)*$/)?.[1];
    if (!operator) return;
    const error = (message) => out.push({ severity: 'error', scope: 'code', index, length: end - index, message });
    if (!field.operators) error(`${path} 是只读字段`);
    else if (!field.operators.includes(operator)) error(`${path} 只支持 ${field.operators.join('、')} 赋值，不支持 ${operator}`);
    else if (!hookless && hookCode && field.allowed && !field.allowed.includes(hookCode)
      && !(lazyAt(index) && field.allowed.includes('onTurnStart'))) {
      error(`${path} 赋值只能用于事件 ${field.allowed.map(key => '#' + key).join(' / ')}`);
    } else if (!hookless && field.blocked?.includes(hookCode)) {
      error(`${path} 在事件 #${hookCode} 中禁止赋值`);
    }
  };
  for (const def of EVENT_GLOBALS) for (const reference of context.globalReferences(def.key)) {
    if (enumOffsets.has(reference.start)) continue;
    if (!eventGlobalAvailable(def, { hookCode, hookless, effectKind, object })) out.push({ severity: 'error', scope: 'code',
      index: reference.start, length: reference.value.length, message: def.key + ' 仅支持在' + (def.buffOnly ? '印记上下文' : def.hooks.map(hook => '#' + hook).join(' / ')) + '中使用' });
    checkWrite({}, reference.start, reference.end, def.key, reference.start);
  }
  for (const member of context.members()) {
    if (isBuffVarsType(member.type)) {
      checkWrite({ operators: ['+=', '-=', '='], blocked: ['onPetAttr'] }, member.index, member.index + member.key.length, `${member.owner}.${member.key}`, member.referenceStart);
      continue;
    }
    const fields = variableFields(member.type);
    if (!fields.length) continue;
    const field = fields.find(field => field.key === member.key);
    if (!field) {
      out.push({ severity: 'warning', scope: 'code', index: member.index, length: member.key.length,
        message: `${member.owner} 没有属性：${member.key}` });
    } else checkWrite(field, member.index, member.index + member.key.length, `${member.owner}.${member.key}`, member.referenceStart);
  }
  for (const member of context.subscripts()) {
    if (isBuffVarsType(member.type)) {
      checkWrite({ operators: ['+=', '-=', '='], blocked: ['onPetAttr'] }, member.index, member.end, `${member.owner}[...]`, member.referenceStart);
    } else if (variableFields(member.type).length) {
      const key = code.slice(member.index + 1, member.end - 1).match(/^\s*(['"])([A-Za-z_$][\w$]*)\1\s*$/)?.[2];
      const field = variableFields(member.type).find(field => field.key === key);
      checkWrite(field || {}, member.index, member.end, `${member.owner}[${key || '...'}]`, member.referenceStart);
    }
  }
  for (const reference of context.sharedReferences()) {
    if (reference.binding.kind === 'const') checkWrite({}, reference.start, reference.end, reference.value, reference.start);
  }
  for (const call of codeCalls(code, mask)) {
    const method = variableFunction(call.name, context, call.index);
    if (!method || call.end === undefined) continue;
    if (!hookless && method.blocked?.includes(hookCode)) out.push({
      severity: 'error', scope: 'code', index: call.index, length: call.name.length,
      message: `${call.name} 在事件 #${hookCode} 中禁止修改${method.key === 'changeState' ? '状态' : method.key === 'transform' ? '形态' : '印记'}`,
    });
    if (method.key === 'changeState') {
      out.push(...changeStateMethodArguments(call).issues.map(issue => ({ severity: 'error', scope: 'code', ...issue })));
    } else if (method.key === 'transform') {
      out.push(...transformMethodArguments(call).issues.map(issue => ({ severity: 'error', scope: 'code', ...issue })));
    } else if (method.namedParams) {
      out.push(...buffMethodArguments(call, method.key).issues.map(issue => ({ severity: 'error', scope: 'code', ...issue })));
    } else if (call.args.length !== method.params.length || call.args.some(arg => !arg.raw.trim())) {
      out.push({ severity: 'warning', scope: 'code', index: call.index, length: call.name.length,
        message: `${call.name} 需要 ${method.params.length} 个${method.key === 'buff' ? '印记' : ''}参数` });
    }
  }
  return out;
}
