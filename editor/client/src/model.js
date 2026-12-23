/**
 * model.js —— 数据模型与纯函数层（冻结接口，其他模块只依赖本文件导出的东西）
 *
 * 四个集合 + 两个实例集合：
 *   hooks[]      事件定义（Part 1）：名称 + N 个参数
 *   functions[]  函数定义（Part 2）：动作与数值函数合并；名称 + N 个参数 + allowedHooks 限定可用事件
 *   skillEffects[], buffEffects[], emblemEffects[], featureEffects[], weatherEffects[]  技能、印记、纹章、特性、天气词条
 *   objects[]    技能/印记（Part 4）：由通用词条实例和自定义效果组成
 *
 * 自定义枚举由参数自己持有 options；技能、印记、天气从工作区生成，属性、性别从常量表读取。
 * 代码里写 `$参数键` 引用词条参数；补全用的裸标识符从各参数的 options 里推导（见 derivedVars）。
 */

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

import { PET_TYPES, PET_GENDERS } from './pet-constants.js';
import { HURT_CATEGORIES, LEGACY_HURT_CATEGORIES } from './hurt-constants.js';
import { SKILL_CATEGORIES } from './skill-constants.js';
import { codeCalls, maskNonCode, readCall } from './code-syntax.js';
import { DEAL_HURT_NAMED_OPTIONS, readBuffOption } from './buff-arguments.js';
import { variableFunction, validateVariableAccess } from './battle-variables.js';
import { variableContext } from './code-variables.js';
import { hasSkillContext, variableFields } from './battle-types.js';
import { BUILTIN_FUNCTIONS, isBuiltinFunction } from './builtin-functions.js';
import { migrateEffectVariables } from './effect-variables.js';
import { buffKey, migrateReferences, upgradeWorkspace, WORKSPACE_VERSION } from './workspace-migration.js';
import { isLegacyBuffFunction, migrateBuffCode } from './buff-migration.js';

import {
  attributePolicy,
  BUFF_CHANGE_DEFAULTS, BUFF_CHANGE_HOOK,
  DAMAGE_ATTR_DEFAULTS, DAMAGE_ATTR_HOOK,
  HOOK_PARAM_DEFAULTS, HOOK_OPTIONS, PET_ATTR_HOOK, PET_CHANGE_HOOK, buffChangeOptions, resolveHookArgs,
  SKILL_DAMAGE_CALC_CHANNELS, SKILL_DAMAGE_STAGES,
  SKILL_DEFAULT_HOOK, SKILL_DEFAULT_PARAMS, STATE_CHANGE_HOOK,
  TURN_END_HOOK, TURN_START_HOOK, MOVE_START_HOOK, MOVE_END_HOOK, hasBuffContext,
  isThisBuffTarget, skillEventTargets,
} from './event-types.js';
import { pruneEffectCode, hasExecutableCode } from './code-prune.js';
import { SKILL_ATTR_HOOK, CHANGE_ATTR_FUNCTION, ATTRIBUTE_REGISTRATIONS, LEGACY_ATTRIBUTE_REGISTRATIONS, isAttributeRegistrationHook, migrateChangeAttrCode, randomValueReferences, skillAttrFunctionAllowed, skillAttrScopes } from './skill-attributes.js';

/** @typedef {'default'|'enum'|'skill'|'buff'|'emblem'|'item'|'weather'|'system'|'petGender'|'petType'} ParamType */
const KNOWN_HURT_CATEGORIES = [...HURT_CATEGORIES, ...LEGACY_HURT_CATEGORIES];

/** 参数值类型 */
export const PARAM_TYPES = [
  { value: 'default', label: '默认', hint: '自由填写参数值' },
  { value: 'enum', label: '枚举', hint: '手动维护可选值，编辑器中下拉选择' },
  { value: 'skill', label: '技能', hint: '从工作区技能列表中选择' },
  { value: 'buff', label: '印记', hint: '从工作区印记列表中选择' },
  { value: 'emblem', label: '纹章', hint: '从工作区纹章列表中选择' },
  { value: 'item', label: '道具', hint: '从工作区道具列表中选择' },
  { value: 'weather', label: '天气', hint: '从工作区天气列表中选择' },
  { value: 'system', label: '系统效果', hint: '从工作区系统效果列表中选择' },
  { value: 'petGender', label: '精灵性别', hint: '从精灵性别常量表中选择' },
  { value: 'petType', label: '精灵属性', hint: '从精灵属性常量表中选择' },
];

export const EFFECT_KINDS = [
  { value: 'skill', collection: 'skillEffects', label: '技能词条' },
  { value: 'buff', collection: 'buffEffects', label: '印记词条' },
  { value: 'emblem', collection: 'emblemEffects', label: '纹章词条' },
  { value: 'feature', collection: 'featureEffects', label: '特性词条' },
  { value: 'weather', collection: 'weatherEffects', label: '天气词条' },
];

const EFFECT_GROUPS = {
  skill: [
    { value: 'skill-attribute-this', label: '技能属性（this）', hook: SKILL_ATTR_HOOK },
    { value: 'skill-default-this', label: '默认时机（this）', hook: SKILL_DEFAULT_HOOK },
    { value: 'damage-attribute-this', label: '伤害属性（this）', hook: DAMAGE_ATTR_HOOK },
    { value: 'pet-attribute-this', label: '精灵属性（this）', hook: PET_ATTR_HOOK },
    { value: 'turn-start-this', label: '轮次开始（this）', hook: TURN_START_HOOK },
    { value: 'skill-empty-effect', label: '空效果' },
  ],
  buff: [
    { value: 'buff-attribute-this', label: '印记变更（this）' },
    { value: 'buff-disappear-this', label: '印记亡语（this）', hook: BUFF_CHANGE_HOOK },
    { value: 'buff-attribute-target', label: '印记变更' },
    { value: 'pet-change', label: '精灵换场' },
    { value: 'turn-start', label: '轮次开始' },
    { value: 'skill-attribute', label: '技能属性' },
    { value: 'skill-default', label: '技能默认' },
    { value: 'damage-attribute', label: '伤害属性' },
    { value: 'state-change-attribute', label: '状态变更' },
    { value: 'pet-attribute', label: '精灵属性' },
    { value: 'shield', label: '护盾与拦截' },
    { value: 'round-end', label: '回合结束' },
    { value: 'buff-empty-effect', label: '空效果' },
  ],
  emblem: [
    { value: 'buff-attribute-target', label: '印记变更' },
    { value: 'pet-change', label: '精灵换场' },
    { value: 'skill-attribute', label: '技能属性' },
    { value: 'skill-default', label: '技能默认' },
    { value: 'damage-attribute', label: '伤害属性' },
    { value: 'state-change-attribute', label: '状态变更' },
    { value: 'pet-attribute', label: '精灵属性' },
    { value: 'round-start', label: '回合开始' },
    { value: 'round-end', label: '回合结束' },
    { value: 'emblem-empty-effect', label: '空效果' },
  ],
  feature: [
    { value: 'buff-attribute-target', label: '印记变更' },
    { value: 'pet-change', label: '精灵换场' },
    { value: 'skill-attribute', label: '技能属性' },
    { value: 'skill-default', label: '技能默认' },
    { value: 'damage-attribute', label: '伤害属性' },
    { value: 'state-change-attribute', label: '状态变更' },
    { value: 'pet-attribute', label: '精灵属性' },
    { value: 'round-end', label: '回合结束' },
    { value: 'feature-empty-effect', label: '空效果' },
  ],
  weather: [
    { value: 'damage-attribute', label: '伤害属性' },
    { value: 'pet-attribute', label: '精灵属性' },
    { value: 'round-end', label: '回合结束' },
    { value: 'weather-empty-effect', label: '空效果' },
  ],
};

export const effectGroups = kind => EFFECT_GROUPS[kind] || [];
export const effectGroup = (effect, kind) => effectGroups(kind).find(group => group.value === effect?.group);
export const migrateBuffEffectGroup = group => group === 'buff-attribute' || group === 'buff-disappear'
  ? `${group}-this` : group;

export function effectGroupIssue(effect, kind, blocks = effect.blocks || []) {
  const group = effectGroup(effect, kind);
  if (!group?.hook) return '';
  if (blocks.length && blocks.every(block => block.hookCode === group.hook && block.hookArgs?.target === 'this')) return '';
  return `「${group.label}」至少需要一段代码，每段都必须使用 #${group.hook}，target 为 this。`;
}

export const EFFECT_ACTION_KEYS = Object.freeze(['N', 'M', 'L', 'K', 'J']);
export const EFFECT_CONDITION_REF_KEYS = Object.freeze(['X', 'Y', 'Z', 'W', 'V', 'U']);
export const EFFECT_CONDITION_NUMBER_KEYS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F']);
const actionSlotPattern = `[${EFFECT_ACTION_KEYS.join('')}]`;
const damageOutcomePattern = new RegExp(`^(附加|造成)(${actionSlotPattern})点(固伤|伤害)$`);
const powerOutcomePattern = new RegExp(`^威力增加(${actionSlotPattern})点$`);
const comboOutcomePattern = new RegExp(`^连击(${actionSlotPattern})次$`);
const referenceChoicePattern = new RegExp(`^([${EFFECT_CONDITION_REF_KEYS.join('')}])\\s*[,，]\\s*[RS]%概率\\s*[,，]\\s*否则([${EFFECT_CONDITION_REF_KEYS.join('')}])$`);
const legacyEffectKind = effect => EFFECT_KINDS.some(item => item.value === effect?.kind) ? effect.kind : 'skill';
export const effectsOfKind = (ws, kind) => ws[EFFECT_KINDS.find(item => item.value === kind)?.collection] || [];
export const allEffects = ws => EFFECT_KINDS.flatMap(({ collection }) => ws[collection] || []);
export function findEffect(ws, key) {
  for (const { collection } of EFFECT_KINDS) {
    const effect = ws[collection]?.find(item => item.key === key);
    if (effect) return effect;
  }
}
export function effectKind(ws, effect) {
  if (!effect) return 'skill';
  return EFFECT_KINDS.find(({ collection }) => ws[collection]?.some(item => item.key === effect.key))?.value
    || legacyEffectKind(effect);
}
export function effectKindForObject(object) {
  const kind = object?.kind;
  if (kind === 'skill' || kind === 'emblem' || kind === 'feature' || kind === 'weather') return kind;
  return 'buff';
}
export function effectsForObject(ws, object) { return effectsOfKind(ws, effectKindForObject(object)); }

function mapEffectCollections(ws, transform) {
  const legacy = ws.effects || ws.entries || [];
  return Object.fromEntries(EFFECT_KINDS.map(({ value, collection }) => {
    const effects = ws[collection] || legacy.filter(effect => legacyEffectKind(effect) === value);
    return [collection, effects.filter(Boolean).map(effect => transform(effect, value))];
  }));
}

/** 可配置效果的对象类型 */
export const OBJECT_KINDS = [
  { value: 'skill', label: '技能' },
  { value: 'buff', label: '印记' },
  { value: 'emblem', label: '纹章' },
  { value: 'feature', label: '特性' },
  { value: 'item', label: '道具' },
  { value: 'weather', label: '天气' },
  { value: 'system', label: '系统效果' },
];

/** 代码中可用但不需要补全收录的 JS 关键字 */
export const CODE_KEYWORDS = ['if', 'else', 'for', 'of', 'true', 'false', 'return', 'function', 'var', 'let', 'const'];

/** 模板文本 / 代码里的占位符：{{key}} 或 $key */
export const PLACEHOLDER_TEXT_RE = /\{\{\s*([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*\}\}/g;
export const PLACEHOLDER_CODE_RE = /\{\{\s*([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*\}\}|\$([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)/g;

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

let __seq = 0;
/** 生成稳定且唯一的 id */
export function makeId(prefix = 'id') {
  __seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${__seq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 深拷贝（结构化克隆，模型里全是纯数据） */
export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeCodeIndentation(code) {
  return String(code ?? '').replace(/\t/g, '    ');
}

/** 参数键 -> 显示名，找不到就回退成键本身 */
export function paramLabel(params, key) {
  const found = (params || []).find((p) => p.key === key);
  return found ? found.label || found.key : key;
}

/* ------------------------------------------------------------------ *
 * 工厂
 * ------------------------------------------------------------------ */

/**
 * 枚举值统一形态：{ key, label }。label 是「可选名称」，可以留空。
 * 兼容老数据（纯字符串数组）与解析器的字符串数组：都会在这里归一化。
 * @param {Array<string|{key?:string,value?:string,label?:string}>} list
 * @returns {Array<{key:string,label:string}>}
 */
export function normalizeOptionList(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const rawKey = typeof item === 'string' ? item : item?.key ?? item?.value ?? '';
    const key = String(rawKey ?? '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: String((typeof item === 'object' && item?.label) || '').trim() });
  }
  return out;
}

/** 类型是否代表一个枚举参数 */
export function isEnumType(type) {
  return type === 'enum' || type === 'skill' || type === 'buff' || type === 'emblem' || type === 'item' || type === 'weather' || type === 'system'
    || type === 'petGender' || type === 'petType';
}

/** 归一化参数类型与枚举选项。 */
export function createParamType(partial = {}) {
  const options = normalizeOptionList(partial.options);
  const type = PARAM_TYPES.some(item => item.value === partial.type) ? partial.type
    : (!partial.type && options.length ? 'enum' : 'default');
  return { type, options: type === 'enum' ? options : [] };
}

export function paramTypeLabel(param) {
  return PARAM_TYPES.find(item => item.value === param?.type)?.label || '默认';
}

export function paramDefaultValue(ws, param) {
  return isEnumType(param.type) ? paramOptions(ws, param)[0]?.key || '' : param.defaultValue || '';
}

export function paramDisplayValue(ws, param, value) {
  return paramOptions(ws, param).find(option => option.key === String(value) || option.key === `${param.type}:${value}`)?.label || String(value);
}

/** 动态枚举项：用对象 key 引用，名称只用于展示。 */
function objectOptions(ws, kind) {
  const out = [];
  const seen = new Set();
  for (const obj of ws?.objects || []) {
    if (obj.kind !== kind) continue;
    const key = String(obj.key || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: obj.name || '' });
  }
  return out;
}

/** 取得参数当前可用的枚举项；动态枚举不把对象复制到参数自身 */
export function paramOptions(ws, param) {
  if (!param || param.type === 'default') return [];
  if (param.type === 'skill') return objectOptions(ws, 'skill');
  if (param.type === 'buff') return objectOptions(ws, 'buff');
  if (param.type === 'item') return objectOptions(ws, 'item');
  if (param.type === 'feature') return objectOptions(ws, 'feature');
  if (param.type === 'emblem') return objectOptions(ws, 'emblem');
  if (param.type === 'weather') return objectOptions(ws, 'weather');
  if (param.type === 'system') return objectOptions(ws, 'system');
  if (param.type === 'petGender') return PET_GENDERS.map(({ key, name }) => ({ key, label: name }));
  if (param.type === 'petType') return PET_TYPES.map(({ key, name }) => ({ key, label: name }));
  return normalizeOptionList(param.options);
}

/** 只取枚举值的 key 列表；第二个参数用于技能 / 印记动态枚举 */
export function optionKeys(param, ws = null) {
  return paramOptions(ws, param).map((o) => (typeof o === 'string' ? o : o?.key)).filter(Boolean);
}

/** 枚举值的显示文案：有名称就「名称（key）」，否则就是 key */
export function optionLabel(option) {
  const key = typeof option === 'string' ? option : option?.key || '';
  const label = typeof option === 'object' ? option?.label || '' : '';
  return label ? `${label}（${key}）` : key;
}

/**
 * @param {object} [partial]
 * @returns {{id:string,key:string,label:string,type:ParamType,options:Array<{key:string,label:string}>,unit:string,required:boolean,defaultValue:string,description:string}}
 */
export function createParam(partial = {}) {
  return {
    id: partial.id || makeId('param'),
    key: partial.key || '',
    label: partial.label || '',
    ...createParamType(partial),
    unit: partial.unit || '',
    required: partial.required !== false,
    defaultValue: partial.defaultValue ?? '',
    description: partial.description || '',
  };
}

export function createHook(partial = {}) {
  const code = partial.code || partial.key || partial.id || '';
  const defaults = HOOK_PARAM_DEFAULTS[code] || {};
  const syncedOptions = HOOK_OPTIONS[code];
  return {
    id: partial.id || makeId('hook'),
    code,
    label: partial.label || '',
    description: partial.description || '',
    params: (partial.params || []).map(param => {
      const next = syncedOptions && Object.hasOwn(syncedOptions, param.key) && !param.options?.length
        ? { ...param, type: 'enum', options: syncedOptions[param.key] } : { ...param, type: 'enum' };
      if (Object.hasOwn(defaults, next.key) && next.required === undefined) {
        next.required = false;
        if (!next.defaultValue) next.defaultValue = defaults[next.key];
      }
      return createParam(next);
    }),
    reviewed: partial.reviewed === true,
  };
}

/** 函数：动作与数值函数合并后的统一形态 */
export function createFunction(partial = {}) {
  return {
    id: partial.id || partial.key || makeId('fn'),
    code: partial.code || partial.key || '',
    label: partial.label || partial.key || '',
    description: partial.description || '',
    params: (partial.params || []).map(createParam),
    /** 限定可用事件（事件 code 数组）；空数组 = 不限制 */
    allowedHooks: Array.isArray(partial.allowedHooks || partial.allowed) ? [...(partial.allowedHooks || partial.allowed)] : [],
    blockedHooks: Array.isArray(partial.blockedHooks || partial.blocked) ? (partial.blockedHooks || partial.blocked).filter((code) => !(partial.allowedHooks || partial.allowed || []).includes(code)) : [],
    hookFilterMode: partial.hookFilterMode || ((partial.blockedHooks || partial.blocked)?.length ? 'blacklist' : (partial.allowedHooks || partial.allowed)?.length ? 'whitelist' : 'none'),
    returns: partial.returns || '',
    reviewed: partial.reviewed === true,
  };
}

/** 扩展函数保留普通函数的签名与事件名单，并提供独立的实现代码。 */
export function createExtendedFunction(partial = {}) {
  return {
    ...createFunction(partial),
    implementation: normalizeCodeIndentation(partial.implementation ?? (partial.blocks || []).map((block) => block.code || '').filter(Boolean).join('\n\n')),
  };
}

const builtinDefinitions = BUILTIN_FUNCTIONS.map(def => ({ ...createFunction(def), builtin: true }));

export function allFunctions(ws) {
  return [...builtinDefinitions, ...(ws.functions || []).filter(fn => !isBuiltinFunction(fn.code || fn.key)), ...(ws.extendedFunctions || [])];
}

export function functionAllowedInHook(def, hookCode) {
  const mode = def.hookFilterMode || (def.blockedHooks?.length ? 'blacklist' : 'whitelist');
  if (mode === 'none') return true;
  return mode === 'blacklist'
    ? !(def.blockedHooks || []).includes(hookCode)
    : (!(def.allowedHooks || []).length || def.allowedHooks.includes(hookCode));
}

/**
 * 代码补全用的「裸标识符」集合：直接从所有参数的枚举值里推导出来
 * （不需要单独维护一份上下文变量表）
 * @returns {Array<{code:string, kind:'enum', label:string, description:string}>}
 */
export function derivedVars(ws) {
  const seen = new Map();
  const push = (code, kind) => {
    if (code && !seen.has(code)) seen.set(code, { code, kind, label: '', description: '' });
  };
  const scan = (params) => {
    for (const p of params || []) for (const opt of optionKeys(p, ws)) push(opt, 'enum');
  };
  for (const h of ws.hooks || []) scan(h.params);
  for (const f of allFunctions(ws)) scan(f.params);
  for (const e of allEffects(ws)) scan(e.params);
  return [...seen.values()];
}

/** 词条：模板文本 + 参数 + 实现用的事件代码块 */
function effectKeyFromName(name = '') {
  const rules = [
    ['强化自身双防', 'self_defense_up'], ['强化自身双攻', 'self_attack_up'], ['强化自身速度', 'self_speed_up'],
    ['强化自身特防', 'self_special_defense_up'], ['强化自身特攻', 'self_special_attack_up'],
    ['强化自身物防', 'self_physical_defense_up'], ['强化自身物攻', 'self_physical_attack_up'],
    ['弱化对手双防', 'opponent_defense_down'], ['弱化对手双攻', 'opponent_attack_down'],
    ['弱化对手双特', 'opponent_special_stats_down'], ['弱化对手双物', 'opponent_physical_stats_down'],
    ['弱化对手速度', 'opponent_speed_down'], ['弱化对手特防', 'opponent_special_defense_down'],
    ['弱化对手特攻', 'opponent_special_attack_down'], ['弱化对手物防', 'opponent_physical_defense_down'],
    ['弱化对手物攻', 'opponent_physical_attack_down'], ['暴击率增加', 'critical_rate_up'], ['必中', 'sure_hit'],
    ['连击X到Y次', 'multi_hit_range'], ['连击', 'multi_hit'], ['后制-', 'priority_down'], ['先制+', 'priority_up'],
    ['减少对手怒气', 'opponent_rage_down'], ['恢复自身体力', 'self_hp_restore'],
  ];
  const rule = rules.find(([prefix]) => String(name).includes(prefix));
  if (!rule) return '';
  return String(name).startsWith('Y%概率') ? `chance_${rule[1]}` : rule[1];
}

function effectTextFromName(name = '', params = []) {
  let text = String(name || '');
  for (const param of [...params].sort((a, b) => String(b.key || '').length - String(a.key || '').length)) {
    if (param.key) text = text.replaceAll(param.key, `{{${param.key}}}`);
  }
  return text;
}

export function effectConditions(effect) {
  return (Array.isArray(effect?.conditions) ? effect.conditions : [])
    .filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean);
}

/** Display-only sources for outcome slots; these never become executable parameters. */
export function effectValues(effect) {
  return Object.fromEntries(EFFECT_ACTION_KEYS.flatMap(key => {
    const value = effect?.values?.[key];
    return typeof value === 'string' && value.trim() ? [[key, value.trim()]] : [];
  }));
}

export function effectVariantLabels(effect) {
  return [...effectConditions(effect), ...Object.entries(effectValues(effect)).map(([key, value]) => key + '＝' + value)];
}

function effectValueDescription(effect) {
  const values = effectValues(effect), name = effect?.name || '';
  const describe = key => /[,，]/.test(values[key]) ? '「' + values[key] + '」' : values[key];
  const damage = name.match(damageOutcomePattern);
  if (damage && values[damage[2]]) return damage[1] + describe(damage[2]) + '的' + damage[3];
  const power = name.match(powerOutcomePattern);
  if (power && values[power[1]]) return '附加' + describe(power[1]) + '的威力';
  const combo = name.match(comboOutcomePattern);
  if (combo && values[combo[1]]) return '连击数为' + describe(combo[1]);
  const action = values.N?.startsWith('对手当前体力')
    ? name.replace(/^每回合吸收对手N点体力/, '每回合吸收N')
    : name;
  return action.replace(new RegExp(actionSlotPattern, 'g'), key => values[key] ? describe(key) : key);
}

/** Conditions and sources describe the entry; its existing blocks alone determine execution. */
export function effectDescription(effect) {
  const conditions = effectConditions(effect);
  const action = effectValueDescription(effect);
  const periodic = conditions.some(condition => /^每[A-F]回合$/.test(condition));
  const description = periodic && action.startsWith('每回合') ? action.slice('每回合'.length) : action;
  return [...conditions, description].filter(Boolean).join('，');
}

function effectTemplate(effect) {
  return effectVariantLabels(effect).length ? effectTextFromName(effectDescription(effect), effect.params || [])
    : effect.text || effectTextFromName(effect.name, effect.params || []);
}

/** Group outcomes by parameter structure, independent of parameter names. */
export function effectOutcomeKey(effect, kind = 'skill') {
  if (!effect) return null;
  const positions = new Map();
  const slots = [...(effect.params || [])];
  for (const [key, value] of Object.entries(effectValues(effect))) if (!slots.some(param => param.key === key)) {
    // A display-only choice of two references has their type; this never evaluates the choice.
    // Numeric sources such as “自身X印记回合A倍” must still group with numeric actions.
    const choice = value.match(referenceChoicePattern);
    const first = choice && slots.find(param => param.key === choice[1]);
    const second = choice && slots.find(param => param.key === choice[2]);
    const type = first && second && first.type === second.type && isEnumType(first.type) ? first.type : 'default';
    slots.push({ key, type });
  }
  const signature = effectTextFromName(effect.name, slots).replace(PLACEHOLDER_TEXT_RE, (_, key) => {
    if (!positions.has(key)) positions.set(key, positions.size);
    const type = slots.find(param => param.key === key)?.type || 'default';
    return `{{${type}:${positions.get(key)}}}`;
  });
  const group = effectGroup(effect, kind);
  return signature ? `outcome:${kind}:${group ? `${group.value}:` : ''}${signature}` : `effect:${effect.key}`;
}

export function createEffect(partial = {}, kind = legacyEffectKind(partial)) {
  partial = migrateEffectVariables(partial);
  const group = kind === 'buff' ? migrateBuffEffectGroup(partial.group) : partial.group;
  const fallbackKey = effectKeyFromName(partial.name)
    || `effect_${String(partial.id || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'new'}`;
  return {
    key: partial.key || fallbackKey,
    name: partial.name || '',
    ...(effectConditions(partial).length ? { conditions: effectConditions(partial) } : {}),
    ...(Object.keys(effectValues(partial)).length ? { values: effectValues(partial) } : {}),
    ...(effectGroup({ group }, kind) ? { group } : {}),
    ...(partial.stability === 'stable' ? { stability: 'stable' } : {}),
    text: partial.text || effectTextFromName(effectDescription(partial), partial.params || []),
    params: (partial.params || []).map(createParam),
    blocks: (partial.blocks || []).map(createBlock),
    reviewed: partial.reviewed === true,
  };
}

/** 事件代码块：选一个事件 + 填事件参数 + 写一段类 JS 代码 */
export function createBlock(partial = {}) {
  return {
    id: partial.id || makeId('block'),
    hookCode: partial.hookCode || partial.hook || '',
    hookArgs: { ...(partial.hookArgs || partial.args || {}) },
    code: normalizeCodeIndentation(partial.code),
    note: partial.note || '',
  };
}

/** 词条实例：引用词条定义 + 填自己的参数值 */
export function createInstance(partial = {}) {
  return {
    effect: partial.effect || partial.effectKey || partial.effectId || partial.entryKey || partial.entryId || '',
    args: { ...(partial.args || partial.values || {}) },
  };
}

/** 技能 / 印记上的自定义效果：不引用通用词条，直接选事件并写代码。 */
/** 技能 / 印记 */
function prefixedObjectId(kind, value) {
  const id = String(value || '').replace(new RegExp(`^${kind}:`), '');
  return id ? `${kind}:${id}` : '';
}

export function createObject(partial = {}) {
  const kind = OBJECT_KINDS.some((item) => item.value === partial.kind) ? partial.kind : 'skill';
  const legacyKey = partial.key || partial.sourceId || (kind === 'emblem' ? partial.emblemId || partial.id : kind === 'feature' ? partial.featureId || partial.id : kind === 'weather' ? partial.id : '');
  const key = prefixedObjectId(kind, legacyKey);
  return {
    key: (kind === 'buff' ? buffKey(key) : key) || `${kind}:temp:${makeId('obj')}`,
    kind,
    name: partial.name || '',
    reviewed: partial.reviewed === true,
    flavor: partial.flavor || '',
    tips: partial.tips || partial.description || partial.features || '',
    effects: (partial.effects || [
      ...(partial.instances || []).map((instance) => ({ ...instance, effect: instance.effect || instance.effectKey || instance.effectId || instance.entryKey || instance.entryId, args: instance.args || instance.values })),
      ...(partial.customEffects || []),
    ]).map((item) => item?.effect !== undefined
      ? createInstance(item)
      : createBlock(item)),
  };
}

export function createWorkspace(partial = {}) {
  return {
    version: WORKSPACE_VERSION,
    name: partial.name || '未命名工程',
    hooks: (partial.hooks || []).map(createHook),
    functions: (partial.functions || []).filter(fn => !isBuiltinFunction(fn.code || fn.key)).map(createFunction),
    extendedFunctions: (partial.extendedFunctions || []).map(createExtendedFunction),
    ...mapEffectCollections(partial, createEffect),
    objects: (Array.isArray(partial.objects) ? partial.objects : [
      ...(partial.skills || []).map((object) => ({ ...object, kind: 'skill' })),
      ...(partial.buffs || []).map((object) => ({ ...object, kind: 'buff' })),
      ...(partial.emblems || []).map((object) => ({ ...object, kind: 'emblem' })),
      ...(partial.features || []).map((object) => ({ ...object, name: object.name || `特性 ${String(object.key || object.id || object.featureId || '').replace(/^feature:/, '')}`, tips: object.tips || object.features || object.description || '', kind: 'feature' })),
      ...(partial.items || []).map((object) => ({ ...object, tips: object.tips || object.description || '', kind: 'item' })),
      ...(partial.weathers || []).map((object) => ({ ...object, tips: object.tips || object.description || '', kind: 'weather' })),
      ...(partial.systemEffects || []).map((object) => ({ ...object, kind: 'system' })),
    ]).map(createObject),
    monsters: Array.isArray(partial.monsters) ? partial.monsters.map((monster) => ({ ...monster, moveIds: [...(monster.moveIds || [])] })) : [],
    meta: { ...(partial.meta || {}) },
  };
}

const legacyAttrFunctionNames = new Set([
  ...Object.keys(LEGACY_ATTRIBUTE_REGISTRATIONS).filter(name => name !== CHANGE_ATTR_FUNCTION),
  ...Object.keys(LEGACY_ATTRIBUTE_REGISTRATIONS).map(name => name.replace(/^changeAttr/, 'changeDamge')),
]);

function mergeLegacyDamageAttrFunctions(functions) {
  const byCode = new Map(functions.map(fn => [fn.code, fn]));
  let unified = byCode.get(CHANGE_ATTR_FUNCTION) || null;
  const out = [];
  for (const fn of functions) {
    if (!legacyAttrFunctionNames.has(fn.code)) {
      out.push(fn);
      continue;
    }
    if (!unified) {
      if (fn.id === fn.code) fn.id = CHANGE_ATTR_FUNCTION;
      if (fn.label === fn.code) fn.label = CHANGE_ATTR_FUNCTION;
      fn.code = CHANGE_ATTR_FUNCTION;
      unified = fn;
      out.push(fn);
      continue;
    }
    const operation = unified.params.find(param => param.key === 'operation' && param.type === 'enum');
    const legacyOps = fn.params.find(param => param.key === 'operation' && param.type === 'enum')?.options || [];
    if (operation) {
      const options = new Set(operation.options.map(option => option.key));
      operation.options.push(...legacyOps.filter(option => !options.has(option.key)));
    }
    for (const hook of fn.allowedHooks || []) {
      if (!functionAllowedInHook(unified, hook)) {
        if (unified.hookFilterMode === 'blacklist') unified.blockedHooks = unified.blockedHooks.filter(item => item !== hook);
        else unified.allowedHooks.push(hook);
      }
    }
  }
  if (unified) {
    const existingKeys = new Set(unified.params.map(param => param.key));
    for (const key of ['value', 'lazy', 'preview', 'condition', 'description']) {
      if (!existingKeys.has(key)) unified.params.push(createParam({ key, type: 'default', options: [] }));
    }
  }
  return out;
}

function migrateSkillDefault(ws) {
  const defaultHook = ws.hooks.find(hook => hook.code === SKILL_DEFAULT_HOOK);
  if (defaultHook?.params.length && !SKILL_DEFAULT_PARAMS.every(param => defaultHook.params.some(item => item.key === param.key))) return;

  const oldHooks = new Map([['onSkillLoose', 'any'], ['onSkillHit', 'hit']].filter(([code]) => {
    const hook = ws.hooks.find(item => item.code === code);
    return hook && !hook.params.length;
  }));
  if (!defaultHook && !oldHooks.size) return;
  if (!defaultHook) ws.hooks.push(createHook({ key: SKILL_DEFAULT_HOOK, params: SKILL_DEFAULT_PARAMS }));
  else if (!defaultHook.params.length) defaultHook.params = SKILL_DEFAULT_PARAMS.map(createParam);
  ws.hooks = ws.hooks.filter(hook => !oldHooks.has(hook.code));

  if (oldHooks.size) {
    const migrateList = hooks => [...new Set(hooks.map(code => oldHooks.has(code) ? SKILL_DEFAULT_HOOK : code))];
    for (const fn of [...ws.functions, ...ws.extendedFunctions]) {
      fn.allowedHooks = migrateList(fn.allowedHooks);
      fn.blockedHooks = migrateList(fn.blockedHooks);
    }
  }

  const migrateBlock = (block, kind) => {
    const when = oldHooks.get(block.hookCode);
    if (!when && block.hookCode !== SKILL_DEFAULT_HOOK) return;
    if (!when && block.hookArgs.when && block.hookArgs.target) return;
    const mask = maskNonCode(block.code);
    const critical = /^\s*if\s*\(\s*currentTurnCritical\(\)\s*>=\s*1\s*\)\s*\{/.exec(mask);
    const body = critical && readCall(block.code, mask, critical[0].length - 1);
    const isCritical = body && !mask.slice(body.end + 1).trim();
    block.hookCode = SKILL_DEFAULT_HOOK;
    block.hookArgs = {
      ...block.hookArgs,
      target: block.hookArgs.target || (kind === 'buff' ? 'self' : 'this'),
      when: block.hookArgs.when || when || (isCritical ? 'critical' : 'hit'),
    };
  };
  for (const { value, collection } of EFFECT_KINDS) {
    for (const effect of ws[collection]) for (const block of effect.blocks) migrateBlock(block, value);
  }
  for (const object of ws.objects) {
    for (const block of object.effects) if (block.code !== undefined) migrateBlock(block, object.kind);
  }
}

/**
 * 把任意来源的工作区补齐 / 迁移成当前形态。
 * 处理的历史数据：
 *   - `actions` + `values` 两个数组 → 合并成 `functions`
 *   - `ctxVars`（旧的上下文变量/公共枚举池）→ 直接丢掉：枚举值现在由各参数自己持有，
 *     补全用的裸标识符改成从参数枚举里推导（见 derivedVars）
 * @returns {object} 同一个对象（原地修改）
 */
export function normalizeWorkspace(ws) {
  if (!ws || typeof ws !== 'object') return ws;
  ws.hooks ||= [];
  const legacyVersion = upgradeWorkspace(ws);
  const migrateArgs = args => {
    for (const key of Object.keys(args)) args[key] = buffKey(args[key]);
  };
  const migrateStateCode = (code) => typeof code === 'string'
    ? code.replace(/(\b(?:changePetState\s*\(\s*[^,()]+,\s*[^,()]+|clearPetState\s*\(\s*[^,()]+)\s*,\s*)([^,()]*)/g,
      (_, prefix, state) => prefix + state.replace(/\bspa\b/g, 'spk'))
    : code;
  const legacyPowerCap = /^(\s*)changeAttr\s*\(\s*set\s*,\s*(?:ctx|\(\s*ctx\s*\))\s*=>\s*min\s*\(\s*ctx\s*\.\s*current\s*,\s*(\$\w+|[+-]?\d+)\s*\)\s*\)(;?\s*)$/;
  const migrateAttrCode = code => {
    if (typeof code !== 'string') return code;
    code = migrateChangeAttrCode(code);
    if (!code.includes('ngl')) return code;
    const edits = [];
    for (const { name, args } of codeCalls(code)) {
      const operation = args?.[0];
      if (name !== CHANGE_ATTR_FUNCTION || !operation) continue;
      const bare = /^\s*(ngl)\s*$/.exec(operation.visible);
      const quoted = /^\s*(["'])ngl\1\s*$/.exec(operation.raw);
      if (bare || quoted) edits.push({ index: operation.start + (bare ? operation.visible : operation.raw).indexOf('ngl'), from: 'ngl', to: 'ngt' });
    }
    for (const { index, from, to } of edits.sort((a, b) => b.index - a.index)) {
      code = code.slice(0, index) + to + code.slice(index + from.length);
    }
    return code;
  };
  const migrateBlockCode = block => {
    migrateArgs(block.hookArgs);
    let code = migrateReferences(migrateStateCode(block.code), legacyVersion);
    if (block.hookCode === SKILL_ATTR_HOOK) {
      code = code.replace(legacyPowerCap, '$1changeAttr(ngt, $2)$3');
    }
    block.code = migrateBuffCode(migrateAttrCode(code));
    if (block.hookCode === 'onBuffDisappear') {
      const reason = block.hookArgs.reason === 'value' ? 'count' : (block.hookArgs.reason || 'any');
      block.hookCode = BUFF_CHANGE_HOOK;
      block.hookArgs = { target: block.hookArgs.target || 'this', when: 'end', phase: 'after', attr: 'none', reason };
    } else if (block.hookCode === 'onBuff' || block.hookCode === 'onBuffStart') {
      block.hookCode = BUFF_CHANGE_HOOK;
      block.hookArgs = { target: block.hookArgs.target || 'this', when: block.hookArgs.when || 'start', phase: 'after', attr: 'none', reason: block.hookArgs.reason || 'any' };
    } else if (block.hookCode === 'onBuffChangeAttr') {
      block.hookCode = BUFF_CHANGE_HOOK;
      block.hookArgs = { target: block.hookArgs.target || 'self', when: block.hookArgs.when || 'attach', phase: 'before', attr: block.hookArgs.attr || 'round', reason: 'any' };
    } else if (block.hookCode === 'onStateChangeAttr') {
      block.hookCode = STATE_CHANGE_HOOK;
      block.hookArgs = { target: block.hookArgs.target || 'self', attr: block.hookArgs.attr === 'maxHp' ? 'mhp' : block.hookArgs.attr || 'hp', op: block.hookArgs.op || 'add', phase: 'before' };
    } else if (block.hookCode === 'onBuffAttr') {
      if (block.hookArgs.attr === 'changeDisappear') {
        block.hookCode = PET_CHANGE_HOOK;
        block.hookArgs = { target: 'self', when: 'out', reason: 'any' };
        block.code = 'self.removeBuff(buff.id);';
      } else {
        block.hookCode = BUFF_CHANGE_HOOK;
        block.hookArgs = { target: block.hookArgs.target || 'this', when: 'attach', phase: 'before', attr: 'count', reason: 'any' };
      }
    }
    if (block.hookCode === DAMAGE_ATTR_HOOK) {
      const { target, type, direction, channel, stage } = block.hookArgs;
      const legacyTargetMap = {
        selfDealt: ['self', 'dealt'],
        oppoDealt: ['oppo', 'dealt'],
        selfTaken: ['self', 'taken'],
        oppoTaken: ['oppo', 'taken'],
      };
      // Only materialize defaults for old signatures. A current block may
      // intentionally omit an argument to inherit the editable hook default.
      if (!legacyTargetMap[target] && !type) return;
      if (legacyTargetMap[target]) {
        const [nextTarget, nextDirection] = legacyTargetMap[target];
        block.hookArgs.target = nextTarget;
        if (!direction) block.hookArgs.direction = nextDirection;
      }
      if (type && !channel) {
        block.hookArgs.channel = type === 'attachFix' ? 'fixed' : type;
        delete block.hookArgs.type;
      }
      if (!block.hookArgs.direction) block.hookArgs.direction = DAMAGE_ATTR_DEFAULTS.direction;
      if (!block.hookArgs.channel) block.hookArgs.channel = DAMAGE_ATTR_DEFAULTS.channel;
      if (!stage) block.hookArgs.stage = DAMAGE_ATTR_DEFAULTS.stage;
    }
  };
  const splitObjects = [
    ...(ws.skills || []).map((object) => ({ ...object, kind: 'skill' })),
    ...(ws.buffs || []).map((object) => ({ ...object, kind: 'buff' })),
    ...(ws.emblems || []).map((object) => ({ ...object, kind: 'emblem' })),
    ...(ws.features || []).map((object) => ({ ...object, name: object.name || `特性 ${String(object.key || object.id || object.featureId || '').replace(/^feature:/, '')}`, tips: object.tips || object.features || object.description || '', kind: 'feature' })),
    ...(ws.items || []).map((object) => ({ ...object, tips: object.tips || object.description || '', kind: 'item' })),
    ...(ws.weathers || []).map((object) => ({ ...object, tips: object.tips || object.description || '', kind: 'weather' })),
    ...(ws.systemEffects || []).map((object) => ({ ...object, kind: 'system' })),
  ];
  ws.objects = Array.isArray(ws.objects) && ws.objects.length ? ws.objects : splitObjects;
  delete ws.skills;
  delete ws.buffs;
  delete ws.emblems;
  delete ws.features;
  delete ws.items;
  delete ws.weathers;
  delete ws.systemEffects;
  ws.monsters = ws.monsters || [];
  ws.meta = ws.meta || {};

  const legacy = [...(ws.actions || []), ...(ws.values || [])];
  if (!Array.isArray(ws.functions)) ws.functions = [];
  if (!Array.isArray(ws.extendedFunctions)) ws.extendedFunctions = [];
  if (legacy.length) {
    const seen = new Set(ws.functions.map((f) => f.code));
    for (const def of legacy) {
      if (!def || seen.has(def.code)) continue;
      seen.add(def.code);
      ws.functions.push(createFunction(def));
    }
  }
  delete ws.actions;
  delete ws.values;
  delete ws.ctxVars;
  // 全部过一遍工厂：既补齐字段，也把老的「字符串枚举值」升级成 { key, label }
  ws.hooks = ws.hooks.filter(Boolean).map(createHook);
  const buffDisappearReason = ws.hooks.find(hook => hook.code === 'onBuffDisappear')?.params.find(param => param.key === 'reason');
  if (buffDisappearReason?.options.some(option => option.key === 'value')) {
    buffDisappearReason.options = buffDisappearReason.options.filter(option => option.key !== 'value');
    if (!buffDisappearReason.options.some(option => option.key === 'count')) buffDisappearReason.options.push({ key: 'count', label: '' });
    if (!buffDisappearReason.options.some(option => option.key === 'remove')) buffDisappearReason.options.push({ key: 'remove', label: '' });
  }
  ws.functions = mergeLegacyDamageAttrFunctions(ws.functions.filter(Boolean).filter(fn => !isBuiltinFunction(fn.code || fn.key)).map(createFunction));
  ws.extendedFunctions = ws.extendedFunctions.filter(Boolean).map(createExtendedFunction);
  for (const fn of [...ws.functions, ...ws.extendedFunctions]) {
    const operation = fn.params[0];
    if (Object.hasOwn(ATTRIBUTE_REGISTRATIONS, fn.code) && operation?.key === 'operation' && operation.type === 'enum') {
      const hasUpperLimit = operation.options.some(option => option.key === 'ngt');
      const legacy = operation.options.find(option => option.key === 'ngl');
      if (legacy && hasUpperLimit) operation.options = operation.options.filter(option => option.key !== 'ngl');
      else if (legacy) {
        legacy.key = 'ngt';
        if (legacy.label === 'ngl') legacy.label = 'ngt';
      } else if (!hasUpperLimit && operation.options.some(option => option.key === 'nlt')) {
        operation.options.push({ key: 'ngt', label: '' });
      }
    }
    if (fn.code === 'changePetState' || fn.code === 'clearPetState') {
      const state = fn.params.find((param) => param.key === 'state');
      if (state) state.options = state.options.map((option) => option.key === 'spa' ? { ...option, key: 'spk' } : option);
    }
  }
  for (const fn of ws.extendedFunctions) fn.implementation = migrateReferences(migrateBuffCode(migrateAttrCode(migrateStateCode(fn.implementation))), legacyVersion);
  const migrateBuffSource = block => {
    const context = variableContext(block.code);
    const edits = [...context.globalReferences('currentBuff', { includeUnbound: true })]
      .filter(ref => !context.variablesAt(ref.start).some(binding => binding.name === 'buff' && !binding.builtin))
      .map(ref => ({ ...ref, name: 'buff' }));
    if (block.hookCode === SKILL_ATTR_HOOK) {
      for (const ref of context.globalReferences('skill')) {
        if (/^\s*\./.test(block.code.slice(ref.end))) edits.push({ ...ref, name: 'eventSkill' });
      }
    }
    for (const { start, end, name } of edits.sort((a, b) => b.start - a.start)) {
      block.code = block.code.slice(0, start) + name + block.code.slice(end);
    }
  };
  const effectKeyByLegacyId = new Map();
  Object.assign(ws, mapEffectCollections(ws, (effect, kind) => {
    const normalized = createEffect(effect, kind);
    if (effect.id) effectKeyByLegacyId.set(effect.id, normalized.key);
    effectKeyByLegacyId.set(normalized.key, normalized.key);
    for (const block of normalized.blocks) {
      if (kind === 'buff' && !normalized.reviewed) migrateBuffSource(block);
      migrateBlockCode(block);
    }
    return normalized;
  }));
  delete ws.effects;
  delete ws.entries;
  ws.objects = ws.objects.filter(Boolean).map((object) => {
    const items = object.effects || [
      ...(object.instances || []).map((instance) => ({ ...instance,
        effect: instance.effect || instance.effectKey || instance.effectId || instance.entryKey || instance.entryId,
        args: instance.args || instance.values,
      })),
      ...(object.customEffects || []),
    ];
    for (const item of items) {
      if (item?.effect && effectKeyByLegacyId.has(item.effect)) item.effect = effectKeyByLegacyId.get(item.effect);
    }
    const normalized = createObject({ ...object, effects: items });
    for (const item of normalized.effects) {
      if (item.effect !== undefined) {
        migrateArgs(item.args);
        continue;
      }
      if (normalized.kind === 'buff' && !normalized.reviewed) migrateBuffSource(item);
      migrateBlockCode(item);
    }
    return normalized;
  });
  if (ws.functions.some(fn => isLegacyBuffFunction(fn.code))) {
    const used = new Set();
    const remember = code => {
      for (const call of codeCalls(code)) if (isLegacyBuffFunction(call.name)) used.add(call.name);
    };
    for (const effect of allEffects(ws)) for (const block of effect.blocks) remember(block.code);
    for (const object of ws.objects) for (const item of object.effects) if (item.code !== undefined) remember(item.code);
    for (const fn of ws.extendedFunctions) remember(fn.implementation);
    ws.functions = ws.functions.filter(fn => !isLegacyBuffFunction(fn.code) || used.has(fn.code));
  }
  if (legacyVersion) migrateSkillDefault(ws);
  return ws;
}

/** Detect duplicate identifiers across every keyed configuration collection. */
export function workspaceKeyIssues(ws) {
  const issues = [];
  const checkDuplicates = (items, getKey, describe) => {
    const seen = new Set();
    for (const item of items || []) {
      const key = String(getKey(item) || '').trim();
      if (!key) continue;
      if (seen.has(key)) issues.push(`${describe} key「${key}」重复`);
      seen.add(key);
    }
  };
  const checkParams = (items, describe) => {
    for (const item of items || []) {
      const owner = item.code || item.key || item.name || '未命名配置';
      const params = item.params || [];
      checkDuplicates(params, (param) => param.key, `${describe}「${owner}」参数`);
      for (const param of params) {
        if (param.type === 'enum') {
          checkDuplicates(param.options || [], (option) => option.key, `${describe}「${owner}」参数「${param.key || '未命名'}」枚举`);
        }
      }
    }
  };

  checkDuplicates(ws.hooks, (item) => item.code || item.key, '事件');
  checkDuplicates([...builtinDefinitions, ...(ws.functions || []), ...(ws.extendedFunctions || [])], (item) => item.code || item.key, '函数');
  const effects = allEffects(ws);
  checkDuplicates(effects, (item) => item.key, '词条');
  checkDuplicates(ws.objects, (item) => item.key, '对象配置');
  checkParams(ws.hooks, '事件');
  checkParams([...(ws.functions || []), ...(ws.extendedFunctions || [])], '函数');
  checkParams(effects, '词条');
  return issues;
}

/* ------------------------------------------------------------------ *
 * 带自动补全的上下文：把定义集合拍平成 {code, kind, label, detail, ...}
 * ------------------------------------------------------------------ */

/**
 * @param {object} ws 工作区
 * @param {string} [hookCode] 当前代码块所在事件，用于过滤 allowedHooks
 */
export function completionCatalog(ws, hookCode = '') {
  const definitions = allFunctions(ws);
  const byCode = new Map(definitions.map(def => [def.code, def]));
  const allow = (def) => {
    return functionAllowedInHook(def, hookCode) && (!isAttributeRegistrationHook(hookCode)
      || Object.hasOwn(ATTRIBUTE_REGISTRATIONS, def.code) || skillAttrFunctionAllowed(def, false, byCode));
  };
  const shape = (def, kind) => ({
    code: def.code,
    kind,
    label: def.label || def.code,
    description: def.description || '',
    params: def.params || [],
    allowedHooks: def.allowedHooks || [],
    blockedHooks: def.blockedHooks || [],
    blockedHere: !allow(def),
  });
  return {
    functions: definitions.map((d) => shape(d, 'function')),
    vars: derivedVars(ws),
    hooks: (ws.hooks || []).map((h) => ({ code: h.code, kind: 'hook', label: h.label || h.code, params: h.params || [] })),
    keywords: CODE_KEYWORDS,
  };
}

/* ------------------------------------------------------------------ *
 * 渲染 / 取值
 * ------------------------------------------------------------------ */

/** 用 values 替换文本里的 {{key}}；没有值就回退成 key 的默认值或 [key] */
export function renderText(template, params = [], values = {}) {
  return String(template || '').replace(PLACEHOLDER_TEXT_RE, (_m, key) => {
    const raw = values[key];
    if (raw !== undefined && raw !== null && String(raw) !== '') return String(raw);
    const def = params.find((p) => p.key === key);
    if (def && def.defaultValue !== undefined && String(def.defaultValue) !== '') return String(def.defaultValue);
    return `[${key}]`;
  });
}

/** 用 values 替换代码里的 $key / {{key}}；代码里没有值就保留占位符，跑起来能一眼看出没填 */
export function renderCode(code, params = [], values = {}) {
  return String(code || '')
    .replace(/\{\{\s*([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*\}\}/g, (_m, key) => {
      const raw = values[key];
      if (raw !== undefined && raw !== null && String(raw) !== '') return String(raw);
      const def = params.find((p) => p.key === key);
      if (def && def.defaultValue !== undefined && String(def.defaultValue) !== '') return String(def.defaultValue);
      return `[${key}]`;
    })
    .replace(/\$([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)/g, (_m, key) => {
      const raw = values[key];
      if (raw !== undefined && raw !== null && String(raw) !== '') return String(raw);
      const def = params.find((p) => p.key === key);
      if (def && def.defaultValue !== undefined && String(def.defaultValue) !== '') return String(def.defaultValue);
      return `[${key}]`;
    });
}

/** 词条定义预览（用参数默认值） */
export function previewEffect(effect) {
  const values = {};
  for (const p of effect.params || []) if (p.defaultValue !== '') values[p.key] = p.defaultValue;
  return renderText(effectTemplate(effect), effect.params, values);
}

/** 词条实例渲染：文本 + 每个代码块渲染后的代码 */
export function renderInstance(ws, obj, instance) {
  const effect = findEffect(ws, instance.effect);
  if (!effect) return { effect: null, text: '[词条已删除]', blocks: [] };
  return {
    effect,
    text: renderText(effectTemplate(effect), effect.params, instance.args),
    blocks: (effect.blocks || []).map((b) => ({
      block: b,
      hook: (ws.hooks || []).find((h) => h.code === b.hookCode) || null,
      hookArgs: { ...b.hookArgs },
      code: renderCode(b.code, effect.params, instance.args),
    })),
  };
}

/** 代码中的配置标记及实时名称；字符串和注释不参与识别。 */
export function codeReferenceHints(ws, code) {
  const objects = new Map([...(ws.objects || []), ...PET_GENDERS, ...PET_TYPES, ...SKILL_CATEGORIES, ...KNOWN_HURT_CATEGORIES].map(item => [item.key, item]));
  const hints = [];
  for (const match of maskNonCode(code).matchAll(/(?<![\w$.:])(?:skill|buff|item|weather|system|petSex|petType|skillCategory|hurtCategory):\d+(?![\w:])/g)) {
    const object = objects.get(match[0]);
    if (object?.name) hints.push({ start: match.index, end: match.index + match[0].length, label: `${object.key} ${object.name}` });
  }
  return hints;
}

/** 共用名称标注逻辑，避免词条预览和生成结果的展示不同。 */
function codePreviewRenderer(ws) {
  const objectsByKey = new Map((ws.objects || []).map((item) => [item.key, item]));
  const functionsByCode = new Map(allFunctions(ws).map((item) => [item.code, item]));
  const objectNote = (type, raw) => {
    const key = String(raw ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
    const constants = { petGender: PET_GENDERS, petType: PET_TYPES, skillCategory: SKILL_CATEGORIES, hurtCategory: KNOWN_HURT_CATEGORIES }[type];
    if (constants) {
      const constant = constants.find(item => item.key === key);
      return constant ? `${key} ${constant.name}` : '';
    }
    if (type !== 'skill' && type !== 'buff' && type !== 'emblem' && type !== 'item' && type !== 'weather' && type !== 'system') return '';
    const match = objectsByKey.get(key);
    return match?.kind === type && match.name ? `${key} ${match.name}` : '';
  };
  const withNotes = (line, notes) => {
    const unique = [...new Set(notes.filter(Boolean))];
    return unique.length ? `${line}//${unique.join(';')}` : line;
  };
  const renderCodeLines = (code, variables = '') => {
    const notesByLine = new Map();
    const mask = maskNonCode(code);
    const namedLiteral = /(?<![\w$.:])(?:skill|buff|emblem|item|system|petSex|petType|skillCategory|hurtCategory):\d+(?![\w:])/g;
    const annotatedLiterals = new Set();
    const literalNote = key => objectNote(key.startsWith('petSex:') ? 'petGender' : key.split(':')[0], key);
    const context = variableContext(code, undefined, variables);
    for (const call of codeCalls(code, mask)) {
      const def = variableFunction(call.name, context, call.index) || functionsByCode.get(call.name);
      if (!def || call.end === undefined) continue;
      const line = code.slice(0, call.end).split('\n').length - 1;
      const notes = notesByLine.get(line) || [];
      let offset = call.open + 1;
      for (const [index, param] of (def.params || []).entries()) {
        const arg = call.args[index];
        const argNotes = [objectNote(param.type, arg?.raw ?? arg?.visible)];
        notes.push(...argNotes);
        if (arg) {
          for (const match of arg.visible.matchAll(namedLiteral)) {
            if (argNotes.includes(literalNote(match[0]))) annotatedLiterals.add(offset + match.index);
          }
        }
        offset += (arg?.raw.length || 0) + 1;
      }
      notesByLine.set(line, notes);
    }
    for (const match of mask.matchAll(/(?<![\w$.])arena\s*\.\s*weatherId\s*(?:===?|!==?|=(?!=|>))\s*(weather:\d+)\b/g)) {
      const line = code.slice(0, match.index + match[0].lastIndexOf(match[1])).split('\n').length - 1;
      const notes = notesByLine.get(line) || [];
      notes.push(objectNote('weather', match[1]));
      notesByLine.set(line, notes);
    }
    for (const match of mask.matchAll(namedLiteral)) {
      if (annotatedLiterals.has(match.index)) continue;
      const line = code.slice(0, match.index).split('\n').length - 1;
      const notes = notesByLine.get(line) || [];
      notes.push(literalNote(match[0]));
      notesByLine.set(line, notes);
    }
    return code.split('\n').map((line, index) => withNotes(line, notesByLine.get(index) || []));
  };
  return { objectNote, withNotes, renderCodeLines };
}

/** 只用于展示，不把自动添加的名称注释写回代码配置。 */
export function renderCodePreview(ws, code, variables = '') {
  return codePreviewRenderer(ws).renderCodeLines(String(code || ''), variables).join('\n');
}

export function formatHookArgs(hook, hookArgs = {}) {
  if (!hook?.params?.some(p => p.required === false)) {
    return (hook?.params || []).map((param) => String(hookArgs[param.key] ?? '')).filter(Boolean).join(',');
  }
  const parts = [];
  for (const param of hook?.params || []) {
    const value = String(hookArgs[param.key] ?? '');
    if (param.required === false) {
      if (value && value !== param.defaultValue) parts.push(`${param.key} = ${value}`);
    } else if (value) {
      parts.push(value);
    }
  }
  return parts.join(', ');
}

/** 技能/印记的完整输出（文本版），供导出与预览 */
export function renderObject(ws, obj) {
  const sections = [];
  const { objectNote, withNotes, renderCodeLines } = codePreviewRenderer(ws);
  const renderBlock = (block, hookArgs = block.hookArgs || {}, variables = '', scoped = false) => {
    const hook = (ws.hooks || []).find((item) => item.code === block.hookCode) || null;
    const args = formatHookArgs(hook, hookArgs);
    const hookNotes = (hook?.params || []).map((param) => objectNote(param.type, hookArgs[param.key]));
    return [withNotes(`#${block.hookCode || '(no hook)'}(${args})${scoped ? ' {' : ''}`, hookNotes),
      ...renderCodeLines(String(block.code || ''), variables)].join('\n');
  };

  for (const item of obj.effects || []) {
    if (item.effect !== undefined) {
      const rendered = renderInstance(ws, obj, item);
      const pruned = pruneEffectCode('', rendered.blocks.map(block => block.code), obj);
      const blocks = rendered.blocks.map((block, index) => ({ ...block, code: pruned.codes[index] }))
        .filter(block => !pruned.changed || hasExecutableCode(block.code));
      if (pruned.changed && !blocks.length) continue;
      const section = [`//${rendered.text}`];
      for (const block of blocks) {
        section.push(renderBlock({ ...block.block, code: block.code }, block.hookArgs, '', false));
      }
      sections.push(section.join('\n'));
    } else {
      const pruned = pruneEffectCode('', [item.code || ''], obj);
      if (!pruned.changed || hasExecutableCode(pruned.codes[0])) sections.push(renderBlock({ ...item, code: pruned.codes[0] }));
    }
  }

  return sections.join('\n\n');
}
/* ------------------------------------------------------------------ *
 * 校验
 * ------------------------------------------------------------------ */

/** @typedef {{severity:'error'|'warning', scope:string, message:string, index?:number, length?:number}} Diagnostic */

const IDENT_RE = /[A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*/g;

function sourceEnumOffset(ws, param, arg) {
  const value = arg.raw.trim();
  if ((value === 'skill' || value === 'buff') && param?.type === 'enum' && optionKeys(param, ws).includes(value)) {
    return arg.start + arg.raw.indexOf(value);
  }
}

/**
 * 校验一个事件代码块：动作是否允许在该事件里使用、函数是否存在、事件参数是否填齐。
 * @returns {Diagnostic[]}
 */
export function validateBlock(ws, effect, block, { hookless = false, object = null,
  effectKind: sourceKind = Array.isArray(effect?.blocks) ? effectKind(ws, effect) : undefined } = {}) {
  /** @type {Diagnostic[]} */
  const out = [];
  const hook = (ws.hooks || []).find((h) => h.code === block.hookCode);
  block = { ...block, hookArgs: resolveHookArgs(hook, block.hookArgs) };
  if (!hookless && !hook) {
    out.push({ severity: 'error', scope: 'hook', message: `事件 ${block.hookCode || '(空)'} 不存在` });
  } else if (!hookless) {
    for (const p of hook.params || []) {
      const v = block.hookArgs[p.key];
      if (p.required !== false && (v === undefined || String(v) === '')) {
        out.push({ severity: 'warning', scope: 'hookArgs', message: `事件参数「${p.label || p.key}」未填写` });
      }
      if (isEnumType(p.type) && v && paramOptions(ws, p).length && !optionKeys(p, ws).includes(String(v))) {
        out.push({ severity: 'error', scope: 'hookArgs', message: `事件参数「${p.label || p.key}」的值 ${v} 不在枚举 ${optionKeys(p, ws).join('/')} 内` });
      }
    }
  }

  const kind = object?.kind || sourceKind;
  if (!hookless && isThisBuffTarget(block.hookCode, block.hookArgs.target) && kind && kind !== 'buff') {
    out.push({ severity: 'error', scope: 'hookArgs', message: `${block.hookCode} 的 this 目标需要印记来源` });
  }
  const checksSkillTarget = !hookless && block.hookCode !== BUFF_CHANGE_HOOK && (isAttributeRegistrationHook(block.hookCode)
    || ((block.hookCode === SKILL_DEFAULT_HOOK || block.hookCode === TURN_START_HOOK || block.hookCode === TURN_END_HOOK || block.hookCode === MOVE_START_HOOK || block.hookCode === MOVE_END_HOOK || block.hookCode === PET_CHANGE_HOOK) && hook?.params.some(param => param.key === 'target')));
  const eventTargets = checksSkillTarget ? skillEventTargets(kind, block.hookCode) : [];
  if (checksSkillTarget && block.hookArgs.target && !eventTargets.includes(block.hookArgs.target)) {
    out.push({ severity: 'error', scope: 'hookArgs', message: kind === 'skill' && eventTargets[0] === 'this'
      ? `技能效果的 ${block.hookCode} 目标必须是 this`
      : `${block.hookCode} 的目标必须是 ${eventTargets.join('、')}` });
  }
  const policy = attributePolicy(block.hookCode, block.hookArgs, hook);
  const { damageStage } = policy;
  if (!hookless && block.hookCode === DAMAGE_ATTR_HOOK) {
    const direction = block.hookArgs.direction || DAMAGE_ATTR_DEFAULTS.direction;
    const channel = block.hookArgs.channel || DAMAGE_ATTR_DEFAULTS.channel;
    if (block.hookArgs.target === 'this') {
      if (direction !== 'dealt') {
        out.push({ severity: 'error', scope: 'hookArgs', message: 'onDamageAttr 的 this 目标方向必须是 dealt' });
      }
      if (!SKILL_DAMAGE_STAGES.includes(damageStage)) {
        out.push({ severity: 'error', scope: 'hookArgs', message: `onDamageAttr 的 this 目标阶段仅允许 ${SKILL_DAMAGE_STAGES.join('、')}` });
      }
      if (damageStage === 'calculate' && !SKILL_DAMAGE_CALC_CHANNELS.includes(channel)) {
        out.push({ severity: 'error', scope: 'hookArgs', message: `onDamageAttr(this, stage = calculate) 必须明确指定通道：${SKILL_DAMAGE_CALC_CHANNELS.join('、')}` });
      }
    }
  }
  const functions = new Map(allFunctions(ws).map((f) => [f.code, f]));
  const code = block.code || '';
  const mask = maskNonCode(code);
  const calls = [...codeCalls(code, mask)];
  const buffChangePhase = block.hookCode === BUFF_CHANGE_HOOK ? (block.hookArgs.phase || BUFF_CHANGE_DEFAULTS.phase) : '';
  if (!hookless && block.hookCode === BUFF_CHANGE_HOOK) {
    const attr = block.hookArgs.attr || BUFF_CHANGE_DEFAULTS.attr;
    const whens = buffChangeOptions(buffChangePhase, 'when');
    if (block.hookArgs.when && !whens.includes(block.hookArgs.when)) {
      out.push({ severity: 'error', scope: 'hookArgs', message: `onBuffChange(phase = ${buffChangePhase}) 的 when 仅允许 ${whens.join(' / ')}` });
    }
    const beforeAttrs = buffChangeOptions('before', 'attr');
    if (buffChangePhase === 'before' && !beforeAttrs.includes(attr)) {
      out.push({ severity: 'error', scope: 'hookArgs', message: `onBuffChange(phase = before) 必须指定 attr 为 ${beforeAttrs.join(' / ')}` });
    } else if (buffChangePhase === 'after' && attr !== 'none') {
      out.push({ severity: 'error', scope: 'hookArgs', message: 'onBuffChange(phase = after) 不需要指定 attr' });
    }
  }
  const attrScopes = !hookless && policy.active ? skillAttrScopes(code, calls, policy) : null;
  if (attrScopes) {
    out.push(...attrScopes.diagnostics);
    for (const reference of randomValueReferences(mask)) {
      if (!attrScopes.lazyAt(reference.index) && functions.has(reference.name)) out.push({
        severity: 'error', scope: 'code', index: reference.index, length: reference.name.length,
        message: `随机函数 ${reference.name} 须在 Lazy 回调内使用`,
      });
    }
  }
  // 枚举实参里写的裸标识符：只要它出现在**任意参数的可选枚举**里就算合法（不再是单独的变量表）
  // Most arguments are direct enum values or placeholders. Resolve the whole workspace's
  // derived constants only when a bare identifier actually needs that fallback check.
  let varCodes = null;
  const paramKeys = new Set((effect?.params || []).map((p) => p.key));

  // 扫描代码里的函数调用 name(
  const seen = new Set();
  const enumOffsets = new Set();
  const paramBindings = hookless ? (effect?.params || [])
    .filter((p) => p.type === 'enum' && p.options?.length && p.options.every((o) => ['self', 'oppo'].includes(typeof o === 'string' ? o : o?.key)))
    .map((p) => `const $${p.key} = self;`).join('\n') : '';
  const context = variableContext(code, mask, paramBindings);
  if (attrScopes) for (const write of context.writes()) {
    const callback = attrScopes.callbacks.find(scope => write.index >= scope.start && write.index < scope.end);
    if (write.readonly) {
      out.push({ severity: 'error', scope: 'code', index: write.index, length: write.length,
        message: '属性回调的只读参数禁止赋值' });
    } else if (!callback?.lazy && (write.external || (callback && write.bindingStart < callback.start))) {
      out.push({ severity: 'error', scope: 'code', index: write.index, length: write.length,
        message: '属性登记、只读回调和条件中禁止修改状态，写操作须放在 Lazy 回调中' });
    }
  }
  for (const match of mask.matchAll(/(?<![\w$.:])(petSex|petType|skillCategory|hurtCategory):-?[\w:]+/g)) {
    const gender = match[1] === 'petSex';
    const constants = { petSex: PET_GENDERS, petType: PET_TYPES, skillCategory: SKILL_CATEGORIES, hurtCategory: KNOWN_HURT_CATEGORIES }[match[1]];
    if (!constants.some(item => item.key === match[0])) out.push({
      severity: 'warning', scope: 'code', index: match.index, length: match[0].length,
      message: gender ? `未知的精灵性别：${match[0]}，应为 petSex:1（雌性）或 petSex:2（雄性）`
        : match[1] === 'petType' ? `未知的精灵属性：${match[0]}，请从精灵属性常量表中选择`
          : `未知的${{ skillCategory: '技能类别', hurtCategory: '伤害类别' }[match[1]]}：${match[0]}，请从对应常量表中选择`,
    });
  }
  for (const match of mask.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*category\s*(?:===?|!==?)\s*((skillCategory|hurtCategory):\d+)\b/g)) {
    const [, owner, literal, enumType] = match;
    const type = context.expressionType(owner, match.index);
    const field = variableFields(type).find(item => item.key === 'category');
    if (field?.enumType && field.enumType !== enumType) out.push({
      severity: 'warning', scope: 'code', index: match.index + match[0].lastIndexOf(literal), length: literal.length,
      message: `${owner}.category 使用 ${field.enumType}: 枚举`,
    });
  }
  for (const call of calls) {
    const name = call.name;
    if (CODE_KEYWORDS.includes(name)) continue;
    const at = call.index;
    const member = variableFunction(name, context, at);
    const act = member || functions.get(name);
    const lazy = attrScopes?.lazyAt(at);
    if (!hookless && name === CHANGE_ATTR_FUNCTION && policy.registrationBlocked) {
      out.push({ severity: 'error', scope: 'code', index: at, length: name.length,
        message: `${block.hookCode}(${damageStage === 'apply' || damageStage === 'after' ? `stage = ${damageStage}` : 'phase = after'}) 中禁止使用 changeAttr` });
    }
    if (attrScopes && !Object.hasOwn(ATTRIBUTE_REGISTRATIONS, name)
      && (member ? member.mutates && !lazy : !act || !skillAttrFunctionAllowed(act, lazy, functions))) {
      out.push({ severity: 'error', scope: 'code', index: at, length: name.length,
        message: `函数 ${name} ${attrScopes.lazyAt(at) ? '未声明为属性结算可用' : '不能用于属性的只读阶段，随机与其他写操作须放在 Lazy 回调中'}` });
    } else if (!hookless && block.hookCode === DAMAGE_ATTR_HOOK && name === 'dealHurt') {
      const channelLit = (call.args?.[3]?.raw || '').trim().replace(/^['"]|['"]$/g, '');
      const hasSplitOpt = (call.args || []).slice(4).some(arg => readBuffOption(arg)?.name === 'split');
      if (damageStage === 'split') {
        if (!hasSplitOpt) {
          out.push({ severity: 'error', scope: 'code', index: at, length: name.length,
            message: 'onDamageAttr(stage = split) 中调用 dealHurt 须传命名参数 split = 1' });
        }
      } else if (damageStage === 'absorb' || damageStage === 'shield') {
        if (channelLit !== 'reflect') {
          out.push({ severity: 'error', scope: 'code', index: at, length: name.length,
            message: 'onDamageAttr(stage = absorb / shield) 中调用 dealHurt 仅允许 reflect 通道' });
        }
      } else if (damageStage !== 'after') {
        out.push({ severity: 'error', scope: 'code', index: at, length: name.length,
          message: 'dealHurt 在 onDamageAttr 中仅允许在 stage = split / absorb / shield / after 阶段调用' });
      }
    }
    if (act) {
      for (const [index, arg] of (call.args || []).entries()) {
        const offset = sourceEnumOffset(ws, act.params?.[index], arg);
        if (offset !== undefined) enumOffsets.add(offset);
      }
      const allowed = act.allowedHooks || [];
      if (!hookless && !functionAllowedInHook(act, block.hookCode)) {
        out.push({
          severity: 'error',
          scope: 'code',
          index: at,
          length: name.length,
          message: act.hookFilterMode !== 'whitelist' && (act.blockedHooks || []).includes(block.hookCode)
            ? `函数 ${name} 禁止用于黑名单事件 #${block.hookCode}`
            : `函数 ${name} 只能用于事件 ${allowed.map((c) => '#' + c).join(' / ')}，当前是 #${block.hookCode}`,
        });
      }
      if (name === 'dealHurt' && call.args?.length > 4) {
        const seenOpts = new Set();
        let seenNamed = false;
        for (const [idx, arg] of call.args.slice(4).entries()) {
          const option = readBuffOption(arg);
          if (!option) {
            if (idx > 0 || seenNamed) {
              out.push({ severity: 'error', scope: 'code', index: arg.start, length: arg.raw.length || 1,
                message: `dealHurt 的可选参数须写成 ${DEAL_HURT_NAMED_OPTIONS.map(n => n + ' = 表达式').join(' / ')}` });
            }
            continue;
          }
          seenNamed = true;
          if (!DEAL_HURT_NAMED_OPTIONS.includes(option.name)) {
            out.push({ severity: 'error', scope: 'code', index: option.index, length: option.name.length,
              message: `dealHurt 不支持命名参数「${option.name}」` });
          } else if (seenOpts.has(option.name)) {
            out.push({ severity: 'error', scope: 'code', index: option.index, length: option.name.length,
              message: `dealHurt 的命名参数「${option.name}」重复` });
          } else if (!option.value) {
            out.push({ severity: 'error', scope: 'code', index: option.index, length: option.name.length,
              message: `dealHurt 的命名参数「${option.name}」缺少值` });
          } else if (option.name === 'split' && !hookless && (block.hookCode !== DAMAGE_ATTR_HOOK || damageStage !== 'split')) {
            out.push({ severity: 'error', scope: 'code', index: option.index, length: option.name.length,
              message: 'dealHurt 的 split 参数仅允许在 onDamageAttr(stage = split) 阶段使用' });
          }
          seenOpts.add(option.name);
        }
      }
      for (const p of act.params || []) {
        if (isEnumType(p.type) && paramOptions(ws, p).length) {
          // 检查调用实参里是否出现非法枚举值（只做粗粒度检查）
          const pIndex = (act.params || []).indexOf(p);
          const args = call.args?.map((arg) => arg.raw);
          if (args) {
            const arg = args[pIndex];
            if (arg !== undefined) {
              const lit = arg.trim().replace(/^['"]|['"]$/g, '');
              const isPlaceholder = /^\$|\{\{/.test(lit);
              const stateParts = p.key === 'state' && /^[\w\u4e00-\u9fa5]+(?:&[\w\u4e00-\u9fa5]+)+$/.test(lit)
                ? lit.split('&') : null;
              const invalidState = stateParts?.find((part) => !optionKeys(p, ws).includes(part));
              let invalidSingle = false;
              if (['skill', 'buff', 'emblem', 'item', 'weather', 'system'].includes(p.type) && /^(skill|buff|emblem|item|weather|system):[\w:]+$/.test(lit)) {
                invalidSingle = !optionKeys(p, ws).includes(lit);
              } else if ((p.type === 'petGender' || p.type === 'petType') && /^(?:(?:petSex|petType):-?[\w:]+|-?\d+(?:\.\d+)?)$/.test(lit)) {
                invalidSingle = !optionKeys(p, ws).includes(lit);
              } else if (!isPlaceholder && /^[\w\u4e00-\u9fa5]+$/.test(lit)
                && !optionKeys(p, ws).includes(lit) && !paramKeys.has(lit)) {
                varCodes ??= new Set(derivedVars(ws).map((v) => v.code));
                invalidSingle = !varCodes.has(lit);
              }
              const petTarget = p.type === 'enum' && optionKeys(p, ws).includes('self')
                && optionKeys(p, ws).every(value => ['self', 'oppo', 'both'].includes(value))
                && context.expressionType(arg.trim(), at) === 'Pet';
              const numericEntityId = (
                ['buff', 'skill', 'emblem', 'item', 'weather', 'system'].includes(p.type)
                || (['petType', 'petGender'].includes(p.type) && !/^-?\d+(?:\.\d+)?$/.test(lit))
              ) && !lit.includes(':') && context.expressionType(arg.trim(), at) === 'number';
              if (lit && !isPlaceholder && !petTarget && !numericEntityId && (invalidState || invalidSingle)) {
                out.push({
                  severity: 'warning',
                  scope: 'code',
                  index: at,
                  length: name.length,
                  message: `${name} 的第 ${pIndex + 1} 个参数「${p.label || p.key}」应为 ${optionKeys(p, ws).join('/')}，收到 ${invalidState || lit}`,
                });
              }
            }
          }
        }
      }
    } else if (!seen.has(name)) {
      seen.add(name);
      out.push({
        severity: 'warning',
        scope: 'code',
        index: at,
        length: name.length,
        message: `未定义的函数：${name}（可在「基础定义 → 函数」里新增）`,
      });
    }
  }

  out.push(...validateVariableAccess(code, { hookCode: block.hookCode, hookless,
    skillContext: hasSkillContext({ effectKind: sourceKind, object, hookless }),
    effectKind: sourceKind, object, enumOffsets, variables: paramBindings, lazyAt: attrScopes?.lazyAt }));

  // 占位符是否都有对应参数
  const usedParams = new Set();
  let pm;
  const codePlaceholder = /\{\{\s*([\w\u4e00-\u9fa5]+)\s*\}\}|\$([\w\u4e00-\u9fa5]+)/g;
  while ((pm = codePlaceholder.exec(mask)) !== null) {
    const key = pm[1] || pm[2];
    usedParams.add(key);
    if (!paramKeys.has(key)) {
      out.push({ severity: 'error', scope: 'code', index: pm.index, length: pm[0].length, message: `代码里的占位符 $${key} 没有对应参数` });
    }
  }
  return out;
}

/** 读取从 openParenIndex（指向 '('）开始的实参文本数组（粗粒度，支持一层括号） */
function readCallArgs(code, openParenIndex) {
  const start = code.indexOf('(', openParenIndex - 1);
  if (start < 0) return null;
  let depth = 0;
  let end = -1;
  for (let i = start; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;
  const body = code.slice(start + 1, end);
  const args = [];
  let cur = '';
  let d = 0;
  for (const ch of body) {
    if (ch === '(' || ch === '[') d += 1;
    if (ch === ')' || ch === ']') d -= 1;
    if (ch === ',' && d === 0) {
      args.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim() !== '' || args.length) args.push(cur);
  return args;
}

/** 代码里调用 name(...) 时，把第 argIndex 个实参交给回调（每个调用点一次） */
function eachCallArg(code, name, argIndex, cb) {
  const src = code || '';
  const re = new RegExp(`(^|[^\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(src)) !== null) {
    const open = src.indexOf('(', m.index);
    if (open < 0) break;
    const args = readCallArgs(src, open + 1);
    if (args) cb(args[argIndex]);
    re.lastIndex = open + 1;
  }
}

/** 每个引用位置对应一个代码块；词条实例不重复展开，忽略注释与字符串中的伪调用。 */
export function definitionUsages(ws, kind, definition) {
  const name = definition.code || definition.key;
  if (!name) return [];
  const usages = [];
  if (kind === 'effects') {
    const labels = Object.fromEntries(OBJECT_KINDS.map(({ value, label }) => [value, label]));
    for (const object of ws.objects || []) {
      (object.effects || []).forEach((instance, index) => {
        if (instance.effect !== name) return;
        usages.push({ key: `${object.kind}:${object.key}:${index}`, ownerKey: object.key,
          ownerKind: object.kind, name: object.name || object.key, tips: object.tips || '',
          group: labels[object.kind] || '效果应用', location: `词条引用 #${index + 1}`,
          args: instance.args || {}, code: renderObject(ws, { ...object, effects: [instance] }) });
      });
    }
    return usages;
  }
  const matches = (block) => kind === 'hooks'
    ? block.hookCode === name
    : [...codeCalls(block.code || '')].some(call => call.name === name);
  const add = (owner, ownerKind, block, index, group, location) => {
    if (!matches(block)) return;
    const ownerKey = owner.key || owner.code;
    usages.push({ key: `${ownerKind}:${ownerKey}:${index}`, ownerKey, ownerKind,
      name: ownerKind === 'effect' ? effectDescription(owner) : owner.name || owner.code || ownerKey, group,
      location: location || (ownerKind === 'extendedFunction' ? '实现代码' : `代码块 #${index + 1}`),
      hookCode: block.hookCode || '', args: block.hookArgs || {}, code: block.code || '' });
  };
  for (const { collection, label } of EFFECT_KINDS) {
    for (const effect of ws[collection] || []) {
      effect.blocks.forEach((block, index) => add(effect, 'effect', block, index, label));
    }
  }
  const labels = Object.fromEntries(OBJECT_KINDS.map(({ value, label }) => [value, label]));
  for (const object of ws.objects || []) {
    (object.effects || []).forEach((block, index) => {
      if (block.effect === undefined) add(object, object.kind, block, index, labels[object.kind] || '效果应用');
    });
  }
  if (kind !== 'hooks') for (const fn of ws.extendedFunctions || []) {
    add(fn, 'extendedFunction', { code: fn.implementation }, 0, '扩展函数');
  }
  return usages;
}

/**
 * 每个枚举值各自被引用了多少次 —— 只算它自己所属定义的使用点：
 *   事件参数：挂在该事件下的代码块里，这个参数填的是什么值
 *   函数参数：代码里调用该函数时，这个位置传的是什么值
 *   词条参数：使用该词条的实例里，这个参数填的是什么值
 * 只统计「填的正好是参数自己的某个枚举值」的情况；空值、$占位符、别的标识符都不计入。
 * @returns {Record<string, number>} 枚举值 → 次数
 */
export function paramValueUsage(ws, ownerKind, owner, param) {
  const keys = optionKeys(param, ws);
  /** @type {Record<string, number>} */
  const counts = {};
  for (const k of keys) counts[k] = 0;
  if (!ws || !owner || !param || !keys.length) return counts;

  const bump = (raw) => {
    const v = String(raw ?? '').trim();
    if (v && Object.prototype.hasOwnProperty.call(counts, v)) counts[v] += 1;
  };
  const idx = (owner.params || []).indexOf(param);

  if (ownerKind === 'hooks') {
    for (const effect of allEffects(ws)) {
      for (const block of effect.blocks || []) {
        if (block.hookCode === owner.code) bump((block.hookArgs || {})[param.key]);
      }
    }
    return counts;
  }
  if (ownerKind === 'functions' || ownerKind === 'extendedFunctions') {
    for (const effect of allEffects(ws)) {
      for (const block of effect.blocks || []) eachCallArg(block.code, owner.code, idx, bump);
    }
    for (const fn of ws.extendedFunctions || []) eachCallArg(fn.implementation, owner.code, idx, bump);
    return counts;
  }
  for (const obj of ws.objects || []) {
    for (const inst of obj.effects || []) {
      if (inst.effect === owner.key) bump((inst.args || {})[param.key]);
    }
  }
  return counts;
}

/** 校验词条定义本身（模板占位符 vs 参数表） */
export function validateEffect(ws, effect, kind = effectKind(ws, effect)) {
  /** @type {Diagnostic[]} */
  const out = [];
  const groupIssue = effectGroupIssue(effect, kind);
  if (groupIssue) out.push({ severity: 'error', scope: 'group', message: groupIssue });
  const keys = new Set((effect.params || []).map((p) => p.key));
  for (const key of Object.keys(effectValues(effect))) {
    if (!effect.name.includes(key)) out.push({ severity: 'error', scope: 'values', message: '取值槽位 ' + key + ' 不在动作描述中' });
    if (keys.has(key)) out.push({ severity: 'error', scope: 'values', message: '取值槽位 ' + key + ' 与实际参数重名；取值说明不代替参数或修改代码' });
  }
  let m;
  const re = new RegExp(PLACEHOLDER_TEXT_RE.source, 'g');
  while ((m = re.exec(effectTemplate(effect))) !== null) {
    if (!keys.has(m[1])) {
      out.push({ severity: 'error', scope: 'text', index: m.index, length: m[0].length, message: `模板里的 {{${m[1]}}} 没有对应参数` });
    }
  }
  for (const p of effect.params || []) {
    if (!p.key) out.push({ severity: 'error', scope: 'params', message: '存在没有键名的参数' });
    if (isEnumType(p.type) && !paramOptions(ws, p).length) {
      out.push({ severity: 'warning', scope: 'params', message: `参数「${p.label || p.key}」是枚举但没有可选值` });
    }
  }
  for (const b of effect.blocks || []) out.push(...validateBlock(ws, effect, b, { effectKind: kind }));
  return out;
}

/** 印记点数（point）和数值（value）可以为负数；个数/层数（count）与其余默认参数继续限定为非负整数。 */
export function paramAllowsNegative(effect, param) {
  if (param?.type !== 'default') return false;
  const placeholders = [`$${param.key}`, `{{${param.key}}}`];
  for (const block of effect.blocks || []) {
    for (const call of codeCalls(block.code || '')) {
      const method = call.name.split('.').at(-1);
      if (method === 'attachBuff' && call.args?.slice(1).some(arg => {
        const option = readBuffOption(arg);
        return (option?.name === 'point' || option?.name === 'value') && placeholders.includes(option.value.replace(/\s/g, ''));
      })) return true;
      const countIndex = { attachWithCountBuff: 1, attachWithRoundCountBuff: 2,
        attachWithCount: 0, attachWithRoundCount: 1 }[method] ?? -1;
      if (countIndex >= 0 && placeholders.includes(call.args?.[countIndex]?.raw.replace(/\s/g, ''))) return true;
      const pairs = call.name === 'attachPetBuffExt' ? [2]
        : call.name === 'attachPetBuffExt2' ? [2, 4] : [];
      for (const index of pairs) {
        if (call.args?.[index]?.raw.trim() === 'value'
          && placeholders.includes(call.args?.[index + 1]?.raw.replace(/\s/g, ''))) return true;
      }
    }
  }
  return false;
}

/** 校验词条实例：必填参数是否填了，数值与枚举是否合法。 */
export function validateInstance(ws, instance, object = null) {
  /** @type {Diagnostic[]} */
  const out = [];
  const effect = findEffect(ws, instance.effect);
  if (!effect) {
    out.push({ severity: 'error', scope: 'instance', message: '引用的词条已被删除' });
    return out;
  }
  if (object && !effectsForObject(ws, object).includes(effect)) {
    out.push({ severity: 'error', scope: 'instance', message: '此类效果应用不能引用该分类的词条' });
  }
  if (object && !hasBuffContext({ object })) {
    for (const block of effect.blocks || []) {
      if (isThisBuffTarget(block.hookCode, block.hookArgs.target)) {
        const action = block.hookArgs.when === 'end' ? '监听来源印记消失' : '监听来源印记变更';
        out.push({ severity: 'error', scope: 'instance', message: `此词条${action}，需要由印记引用` });
        break;
      }
      const references = [...variableContext(block.code).globalReferences('buff')];
      if (!references.length) continue;
      const functions = new Map(allFunctions(ws).map(fn => [fn.code, fn]));
      const enumOffsets = new Set([...codeCalls(block.code)].flatMap(call => (call.args || []).map((arg, index) =>
        sourceEnumOffset(ws, functions.get(call.name)?.params?.[index], arg))));
      if (references.some(ref => !enumOffsets.has(ref.start))) {
        out.push({ severity: 'error', scope: 'instance', message: '此词条读取 buff，需要由印记引用' });
        break;
      }
    }
  }
  for (const p of effect.params || []) {
    const v = (instance.args || {})[p.key];
    if (p.required !== false && (v === undefined || String(v) === '')) {
      out.push({ severity: 'warning', scope: 'instance', message: `参数「${p.label || p.key}」未填写` });
    }
    const signed = paramAllowsNegative(effect, p);
    if (p.type === 'default' && v !== undefined && String(v) !== '' && !(signed ? /^-?\d+$/ : /^\d+$/).test(String(v))) {
      out.push({ severity: 'error', scope: 'instance', message: signed ? '参数只能是整数' : '参数只能是非负整数' });
    }
    if (isEnumType(p.type) && v && paramOptions(ws, p).length && !optionKeys(p, ws).includes(String(v))) {
      out.push({ severity: 'error', scope: 'instance', message: `参数「${p.label || p.key}」的值 ${v} 不在枚举内` });
    }
  }
  return out;
}

/** 全工程统计 */
export function workspaceStats(ws) {
  const effects = allEffects(ws);
  const blocks = effects.reduce((n, e) => n + (e.blocks || []).length, 0) +
    (ws.objects || []).reduce((n, o) => n + (o.effects || []).filter((item) => item.effect === undefined).length, 0);
  let instances = 0;
  let customEffects = 0;
  let errors = 0;
  let warnings = 0;
  for (const obj of ws.objects || []) {
    for (const item of obj.effects || []) {
      if (item.effect !== undefined) {
        instances += 1;
        const ds = validateInstance(ws, item, obj);
        errors += ds.filter((d) => d.severity === 'error').length;
        warnings += ds.filter((d) => d.severity === 'warning').length;
        continue;
      }
      customEffects += 1;
      const ds = validateBlock(ws, null, item, { object: obj });
      errors += ds.filter((d) => d.severity === 'error').length;
      warnings += ds.filter((d) => d.severity === 'warning').length;
    }
  }
  for (const e of effects) {
    const ds = validateEffect(ws, e);
    errors += ds.filter((d) => d.severity === 'error').length;
    warnings += ds.filter((d) => d.severity === 'warning').length;
  }
  for (const fn of ws.extendedFunctions || []) {
    if (!fn.implementation) continue;
    const ds = validateBlock(ws, fn, { code: fn.implementation }, { hookless: true });
    errors += ds.filter((d) => d.severity === 'error').length;
    warnings += ds.filter((d) => d.severity === 'warning').length;
  }
  return {
    hooks: (ws.hooks || []).length,
    functions: (ws.functions || []).length,
    extendedFunctions: (ws.extendedFunctions || []).length,
    effects: effects.length,
    skillEffects: ws.skillEffects?.length || 0,
    buffEffects: ws.buffEffects?.length || 0,
    emblemEffects: ws.emblemEffects?.length || 0,
    featureEffects: ws.featureEffects?.length || 0,
    weatherEffects: ws.weatherEffects?.length || 0,
    blocks,
    objects: (ws.objects || []).length,
    skills: (ws.objects || []).filter((o) => o.kind === 'skill').length,
    buffs: (ws.objects || []).filter((o) => o.kind === 'buff').length,
    instances,
    customEffects,
    errors,
    warnings,
  };
}

/* ------------------------------------------------------------------ *
 * 空工作区：页面启动与新建工程的初始状态
 * ------------------------------------------------------------------ */

export function createSeedWorkspace() {
  return createWorkspace({ name: '未命名工程' });
}
