/**
 * completion.js —— 代码自动补全与诊断
 *
 * 补全来源：
 *   1) 函数定义（动作 + 数值函数；受 allowedHooks 限制：当前事件不允许的仍然列出，但标记 blocked）
 *   2) 当前函数实参对应的枚举值（自定义值或动态技能 / 印记列表）
 *   3) 当前通用词条自己的参数占位符（$R / $N …）
 *   4) JS 关键字
 * 若光标位于某个函数的实参位置且该参数有可选枚举，则直接补全这些枚举值。
 */
import { validateBlock, isEnumType, paramOptions, optionLabel, functionAllowedInHook, allFunctions, paramTypeLabel, effectKind } from './model.js';
import { variableFunction } from './battle-variables.js';
import { isBuffVarsType, variableFields, hasSkillContext } from './battle-types.js';
import { PET_TYPES } from './pet-constants.js';
import { DAMAGE_CHANNELS, HURT_CATEGORIES } from './hurt-constants.js';
import { ITEM_CATEGORIES } from './item-constants.js';
import { SKILL_CATEGORIES } from './skill-constants.js';
import { maskNonCode, readCall } from './code-syntax.js';
import { BUFF_MERGE_OP_VALUES, CHANGE_ATTR_NAMED_OPTIONS, DEAL_HURT_NAMED_OPTIONS, readBuffOption } from './buff-arguments.js';
import { variableContext } from './code-variables.js';

import { attributePolicy, DAMAGE_ATTR_HOOK, EVENT_GLOBALS, PET_ATTR_HOOK, eventGlobalAvailable } from './event-types.js';
import { CHANGE_ATTR_FUNCTION, ATTRIBUTE_REGISTRATIONS, skillAttrFunctionAllowed, skillAttrLazyAtCursor } from './skill-attributes.js';

const COMPLETION_KEYWORDS = ['if', 'else'];

const WORD_CHAR = /[A-Za-z0-9_$:\u4e00-\u9fa5]/;

function wordStart(code, cursor) {
  let i = cursor;
  while (i > 0 && WORD_CHAR.test(code[i - 1])) i -= 1;
  return i;
}

function wordEnd(code, cursor) {
  let i = cursor;
  while (i < code.length && WORD_CHAR.test(code[i])) i += 1;
  return i;
}

/** 找到光标所在的调用上下文：{ name, argIndex } 或 null */
function callContext(code, cursor) {
  code = maskNonCode(code);
  let depth = 0;
  for (let i = cursor - 1; i >= 0; i -= 1) {
    const ch = code[i];
    if (ch === ')') depth += 1;
    else if (ch === '(') {
      if (depth === 0) {
        // 取函数名
        const match = code.slice(0, i).match(/([A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*(?:\s*\.\s*[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*)*)\s*$/);
        const name = match?.[1].replace(/\s/g, '');
        if (!name) return null;
        // 统计从 i 到 cursor 之间、深度 0 的逗号个数
        let d = 0;
        let argIndex = 0;
        let argStart = i + 1;
        let arrayDepth = 0;
        for (let k = i + 1; k < cursor; k += 1) {
          const c = code[k];
          if (c === '[') arrayDepth++;
          else if (c === ']') arrayDepth--;
          if (c === '(' || c === '[' || c === '{') d += 1;
          else if (c === ')' || c === ']' || c === '}') d -= 1;
          else if (c === ',' && d === 0) {
            argIndex += 1;
            argStart = k + 1;
          }
        }
        return { name, argIndex, argStart, arrayDepth, index: match.index, open: i };
      }
      depth -= 1;
    }
  }
  return null;
}

function signature(def) {
  if (def.code === CHANGE_ATTR_FUNCTION) return 'changeAttr(op, amount?, *, value?, lazy?, preview?, condition?, description?)';
  const params = (def.params || []).map((p) => p.key).join(',');
  return `${def.code}(${params})`;
}

/**
 * @param {object} ws
 * @param {{hookCode:string, effect:object|null, code:string, cursor:number}} input
 * @returns {{items:Array, start:number, end:number}}
 */
export function getCompletions(ws, { hookCode = '', hookArgs = {}, effect = null, object = null, code = '', cursor = 0 }) {
  const start = wordStart(code, cursor);
  const end = wordEnd(code, cursor);
  const prefix = code.slice(start, cursor);
  const bare = prefix.startsWith('$') ? prefix.slice(1) : prefix;
  const lower = bare.toLowerCase();

  const items = [];
  const push = (item) => {
    if (!bare || item.label.toLowerCase().includes(lower) || item.code?.toLowerCase().includes(lower)) items.push(item);
  };

  const definitions = allFunctions(ws);
  const policy = attributePolicy(hookCode, hookArgs, ws.hooks?.find(h => h.code === hookCode));
  const { active: attrHook, damageStage } = policy;
  const lazy = policy.allowLazy && skillAttrLazyAtCursor(code, cursor);
  const byCode = attrHook ? new Map(definitions.map(f => [f.code, f])) : null;
  const functions = definitions.map((f) => ({
    ...f,
    blocked: hookCode !== null && (!functionAllowedInHook(f, hookCode) || (policy.registrationBlocked && f.code === CHANGE_ATTR_FUNCTION) || (attrHook
      && !Object.hasOwn(ATTRIBUTE_REGISTRATIONS, f.code) && !skillAttrFunctionAllowed(f, lazy, byCode))
      || (hookCode === DAMAGE_ATTR_HOOK && f.code === 'dealHurt' && !['split', 'absorb', 'shield', 'after'].includes(damageStage))),
  }));
  const context = variableContext(code);
  const eventContext = { hookCode, hookless: hookCode === null, object,
    effectKind: Array.isArray(effect?.blocks) ? effectKind(ws, effect) : undefined };
  const skillContext = hasSkillContext(eventContext);



  const findEventGlobal = (owner, type, pos) => {
    const binding = context.variablesAt(pos).find(v => v.name === owner);
    if (binding?.builtin) return EVENT_GLOBALS.find(def => def.key === owner && def.type === type);
    return EVENT_GLOBALS.find(def => def.type === type && def.type !== 'Pet');
  };

  // 成员补全优先于外层函数实参；例如 changeAttr(add, self.hp)。
  const before = maskNonCode(code.slice(0, start));
  const member = context.memberAt(start);
  const memberType = member?.type;
  const eventGlobal = findEventGlobal(member?.owner, memberType, start);
  if (eventGlobal && !eventGlobalAvailable(eventGlobal, eventContext)) return { items: [], start, end };
  if ((memberType === 'SkillContext' || memberType === 'SkillVars') && !skillContext) return { items: [], start, end };



  const runtimeVarsFields = (type) => {
    const keys = new Set();
    const sources = [
      ...(effect?.blocks || []).map(b => b.code || ''),
      ...(object?.effects || []).filter(b => b && b.effect === undefined).map(b => b.code || ''),
      code,
    ];
    for (const src of sources) {
      for (const m of maskNonCode(src).matchAll(/\bvars\s*\.\s*([A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*)/g)) keys.add(m[1]);
    }
    const detail = type === 'SkillVars' ? '技能自定义变量，默认 0' : type === 'PetVars' ? '精灵自定义变量，默认 0' : '印记自定义变量，默认 0';
    return [...keys].sort().map(key => ({ key, description: detail }));
  };
  const fields = (isBuffVarsType(memberType) ? runtimeVarsFields(memberType) : variableFields(memberType)).filter(field => !field.legacy);
  if (fields.length) {
    for (const { key, description, params, signature: methodSignature, mutates, blocked } of fields) {
      const group = memberType === 'Pet' && (key === 'buff' || key === 'hasBuff' || key === 'attachBuff' || key === 'consumeBuff' || key === 'removeBuff') ? '印记状态'
        : memberType === 'Pet' && key === 'changeState' ? '状态修改'
          : memberType === 'Pet' && key === 'skill' ? '技能状态' : memberType === 'Pet' && key === 'item' ? '道具状态' : memberType === 'Pet' && key === 'hasEmblem' ? '纹章状态'
        : memberType === 'SkillVars' ? '技能自定义变量'
          : memberType === 'PetVars' ? '精灵自定义变量'
            : isBuffVarsType(memberType) ? '印记自定义变量'
              : memberType.endsWith('EffectSource') ? '效果来源'
                : { Arena: '战场属性', Pet: '精灵属性', PetStat: '精灵六维数值', PetInit: '精灵初始配置', Skill: '技能状态', Buff: '印记状态', Item: '道具状态', BuffVars: '印记自定义变量', SkillVars: '技能自定义变量', PetVars: '精灵自定义变量', Config: '静态配置', BuffConfig: '印记配置', SkillConfig: '技能配置', MonsterConfig: '精灵配置', CharacterConfig: '性格配置', ItemConfig: '道具配置', SkillContext: '当前技能', EventSkillContext: '待查询技能', EventDamageContext: '当前伤害上下文', EventStateChangeContext: '状态变更上下文', EventBuffContext: '印记上下文', EventPetChangeContext: '换场上下文', HurtEvent: '伤害事件记录', AppearedRecord: '出场记录', TurnRecord: '行动记录', CurrentTurnRecord: '当前行动记录', MoveRecord: '单次行动记录', CurrentMoveRecord: '当前单次行动记录' }[memberType];
      if (params) push({ label: key, insert: key + '(', kind: 'function', group, detail: description,
        signature: methodSignature || `${key}(${params.map(param => param.key).join(',')})`,
        blocked: blocked?.includes(hookCode) || (mutates && attrHook && !lazy) });
      else push({ label: key, insert: key, kind: 'variable', group, detail: description });
    }
    return { items: sortItems(items), start, end };
  }
  // 已经输入成员点号时，只提供该结构体的成员，不退回全局函数。
  if (/\.\s*$/.test(before)) return { items: [], start, end };

  // 显式输入 $ 时提示词条参数，包括 buff() 的枚举参数位置。
  if (prefix.startsWith('$')) {
    for (const p of effect?.params || []) {
      push({ label: `$${p.key}`, insert: `$${p.key}`, kind: 'param', group: '词条参数', detail: paramTypeLabel(p) });
    }
    return { items: sortItems(items), start, end };
  }

  if (/(?<![\w$.])arena\s*\.\s*weatherId\s*(?:===?|!==?|=(?!=|>))\s*$/.test(before)) {
    for (const opt of paramOptions(ws, { type: 'weather', options: [] })) {
      push({ label: opt.key, insert: opt.key, kind: 'enum', group: '天气', detail: optionLabel(opt) });
    }
    return { items: sortItems(items), start, end };
  }
  if (skillContext && /(?<![\w$.])skill\s*\.\s*id\s*(?:===?|!==?)\s*$/.test(before)) {
    for (const opt of paramOptions(ws, { type: 'skill', options: [] })) {
      push({ label: opt.key, insert: opt.key, kind: 'enum', group: '技能', detail: optionLabel(opt) });
    }
    return { items: sortItems(items), start, end };
  }
  const petComparison = before.match(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*(sex|type[12])\s*(?:===?|!==?)\s*$/);
  if (petComparison && context.expressionType(petComparison[1], petComparison.index) === 'Pet') {
    const gender = petComparison[2] === 'sex';
    for (const opt of paramOptions(ws, { type: gender ? 'petGender' : 'petType', options: [] })) {
      push({ label: opt.key, insert: opt.key, kind: 'enum', group: gender ? '精灵性别' : '精灵属性', detail: optionLabel(opt) });
    }
    return { items: sortItems(items), start, end };
  }
  const damageComparison = before.match(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*(category|channel|petTypes\s*\[[^\]]+\])\s*(?:===?|!==?)\s*$/);
  if (damageComparison && ['EventDamageContext', 'HurtEvent'].includes(context.expressionType(damageComparison[1], damageComparison.index)) && (context.expressionType(damageComparison[1], damageComparison.index) !== 'EventDamageContext' || hookCode === DAMAGE_ATTR_HOOK)) {
    const field = damageComparison[2];
    const options = field === 'category' ? HURT_CATEGORIES : field === 'channel' ? DAMAGE_CHANNELS : PET_TYPES;
    const group = field === 'category' ? '伤害类别' : field === 'channel' ? '伤害通道' : '精灵属性';
    for (const { key, name } of options) push({ label: key, insert: key, kind: 'enum', group, detail: `${name}（${key}）` });
    return { items: sortItems(items), start, end };
  }

  const eventComparison = before.match(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*(?:===?|!==?|=(?!=|>))\s*$/);
  if (eventComparison) {
    const type = context.expressionType(eventComparison[1], eventComparison.index);
    const def = findEventGlobal(eventComparison[1], type, eventComparison.index);
    const field = variableFields(type).find(field => field.key === eventComparison[2]);
    const enumType = field?.enumType;
    if (enumType && (type !== 'SkillContext' || skillContext)
      && (!def || eventGlobalAvailable(def, eventContext))) {
      const constants = { skillCategory: SKILL_CATEGORIES, hurtCategory: HURT_CATEGORIES, itemCategory: ITEM_CATEGORIES, damageChannel: DAMAGE_CHANNELS }[enumType];
      let options = constants ? constants.map(({ key, name }) => ({ key, label: name }))
        : paramOptions(ws, { type: enumType, options: [] });
      if (field.enumKeys) options = options.filter(option => field.enumKeys.includes(option.key));
      for (const option of options) push({ label: option.key, insert: option.key, kind: 'enum', group: def?.description || field.description, detail: optionLabel(option) });
      return { items: sortItems(items), start, end };
    }
  }

  // 1) 枚举实参补全
  const ctx = callContext(code, cursor);
  if (ctx) {
    const def = variableFunction(ctx.name, context, ctx.index) || functions.find((d) => d.code === ctx.name);
    if (def?.namedParams && ctx.argIndex >= (def.positionalCount ?? 1)) {
      const curArgBefore = maskNonCode(code.slice(ctx.argStart, start));
      const opAssign = /^\s*(roundOp|countOp|pointOp|valueOp)\s*=(?!=|>)\s*$/.exec(curArgBefore);
      if (opAssign) {
        const opLabels = { set: '覆盖（用本次值替换）', add: '叠加（累加到原值）', nlt: '取较大值（max）' };
        for (const op of BUFF_MERGE_OP_VALUES) {
          push({ label: op, insert: op, kind: 'enum', group: `${opAssign[1]} 合并方式`, detail: opLabels[op] });
        }
        return { items: sortItems(items), start, end };
      }
      if (!curArgBefore.trim()) {
        const prior = code.slice(ctx.open, ctx.argStart - 1) + ')';
        const used = new Set(readCall(prior, maskNonCode(prior), 0)?.args.slice(def.positionalCount ?? 1).map(arg => readBuffOption(arg)?.name));
        const hasEquals = /^\s*=(?!=|>)/.test(maskNonCode(code.slice(end)));
        const namedDetails = {
          round: '印记持续回合',
          count: '印记个数 / 层数（非负）',
          point: '印记点数（护盾 / 资源池）',
          value: '印记数值（可正可负）',
          roundOp: '回合合并方式（set 覆盖 / add 叠加 / nlt 取较大）',
          countOp: '个数 / 层数合并方式（set 覆盖 / add 叠加 / nlt 取较大）',
          pointOp: '点数合并方式（set 覆盖 / add 叠加 / nlt 取较大）',
          valueOp: '数值合并方式（set 覆盖 / add 叠加 / nlt 取较大）',
          sideEffect: '是否为自身技能明确标记的负作用（1 是，默认 0）',
          transferred: '是否由转移效果触发（1 是，防互转死循环，默认 0）',
          keepSkills: '变身技能槽处理（0 智能映射替换，1 保留当前技能，2 切换目标形态全部技能，默认 0）',
          keepFeature: '变身是否保留当前特性（1 保留，0 替换为目标形态特性，默认 0）',
          keepEmblems: '变身是否保留当前纹章（1 保留，0 替换，默认 1）',
          keepHpMode: '体力保留模式（0 按最大体力比例/差值调整，1 保留当前体力值，2 回满体力）',
          keepStages: '变身是否保留能力等级（1 保留，0 清零，默认 1）',
          keepBuffs: '变身是否保留当前印记（1 保留，0 清除，默认 1）',
          keepTransform: '变身是否保留当前变身挂载（1 保留，0 切换为目标形态自带变身，默认 1）',
        };
        for (const name of def.namedParams) {
          if (!used.has(name)) push({ label: name, insert: hasEquals ? name : name + ' = ', kind: 'param',
            group: `${def.key} 命名参数`, detail: namedDetails[name] || name });
        }
        return { items: sortItems(items), start, end };
      }
    }
    if (ctx.name === CHANGE_ATTR_FUNCTION && ctx.argIndex > 0 && !maskNonCode(code.slice(ctx.argStart, start)).trim()) {
      const prior = code.slice(ctx.open, ctx.argStart - 1) + ')';
      const priorArgs = readCall(prior, maskNonCode(prior), 0)?.args.slice(1) || [];
      const used = new Set();
      let hasValueSource = false;
      for (const arg of priorArgs) {
        const option = readBuffOption(arg);
        if (option) {
          used.add(option.name);
          if (option.name === 'value' || option.name === 'lazy') hasValueSource = true;
        } else if (arg.raw.trim()) {
          hasValueSource = true;
        }
      }
      const hasEquals = /^\s*=(?!=|>)/.test(maskNonCode(code.slice(end)));
      const optionDetails = {
        value: '只读回调：() => i32 或 (cur) => i32',
        lazy: hookCode === PET_ATTR_HOOK ? '⛔ #onPetAttr 中禁止使用 lazy 写回调' : '写回调：() => AttrResult 或 (cur) => AttrResult',
        preview: hookCode === PET_ATTR_HOOK ? '⛔ #onPetAttr 中禁止使用 preview 回调' : '只读预览回调（配合 lazy）：() => AttrPreviewResult 或 (cur) => AttrPreviewResult',
        condition: '只读条件：() => boolean 或 (cur) => boolean',
        description: '条件文案：字符串',
        sideEffect: '是否为自身技能明确标记的负作用（1 是，默认 0）',
      };
      const hasLazy = used.has('lazy');
      for (const name of CHANGE_ATTR_NAMED_OPTIONS) {
        if (used.has(name)) continue;
        if (hasValueSource && (name === 'value' || name === 'lazy')) continue;
        if (name === 'preview' && hasValueSource && !hasLazy) continue;
        push({
          label: name,
          insert: hasEquals ? name : name + ' = ',
          kind: 'param',
          group: 'changeAttr 命名参数',
          detail: optionDetails[name],
          blocked: (name === 'lazy' || name === 'preview') && hookCode === PET_ATTR_HOOK,
        });
      }
      if (ctx.argIndex > 1) return { items: sortItems(items), start, end };
    }
    if (ctx.name === 'dealHurt' && ctx.argIndex >= 4 && !maskNonCode(code.slice(ctx.argStart, start)).trim()) {
      const prior = code.slice(ctx.open, ctx.argStart - 1) + ')';
      const priorArgs = readCall(prior, maskNonCode(prior), 0)?.args.slice(4) || [];
      const used = new Set(priorArgs.map(arg => readBuffOption(arg)?.name).filter(Boolean));
      const hasEquals = /^\s*=(?!=|>)/.test(maskNonCode(code.slice(end)));
      const optionDetails = {
        category: '伤害细分类别（hurtCategory:*）',
        critical: '本次伤害暴击判定（>= 1 暴击，默认 0）',
        ignoreShield: '是否无视护盾（1 无视，默认 0）',
        sideEffect: '是否为自身技能明确标记的负作用（1 是，默认 0）',
        nonLethal: '是否不致死（1 时保底留 1 点体力，默认 0）',
        split: '是否为平分派生伤害（1 时继承当前伤害属性并入队结算，仅 stage = split）',
        typeRate: '属性克制百分比（attack 通道显式传入，默认自动继承或 100）',
      };
      for (const name of DEAL_HURT_NAMED_OPTIONS) {
        if (used.has(name)) continue;
        push({
          label: name,
          insert: hasEquals ? name : name + ' = ',
          kind: 'param',
          group: 'dealHurt 命名参数',
          detail: optionDetails[name],
          blocked: name === 'split' && hookCode !== null && (hookCode !== DAMAGE_ATTR_HOOK || damageStage !== 'split'),
        });
      }
      if (ctx.argIndex > 4) return { items: sortItems(items), start, end };
    }
    const param = def?.params?.[ctx.argIndex];
    if (param && isEnumType(param.type) && ctx.arrayDepth === 0) {
      const isOperation = ctx.argIndex === 0 && ctx.name === CHANGE_ATTR_FUNCTION;
      const addOnly = isOperation && policy.addOnly;
      const stageOps = isOperation && policy.allowedOps;
      for (const opt of paramOptions(ws, param)) {
        const key = typeof opt === 'string' ? opt : opt.key;
        if (addOnly && key !== 'add') continue;
        if (stageOps && !stageOps.includes(key)) continue;
        const name = typeof opt === 'object' ? optionLabel(opt) : '';
        push({
          label: key,
          insert: key,
          kind: 'enum',
          suffix: ctx.argIndex < def.params.length - 1 ? ',' : ')',
          group: `${def.code} 参数「${param.label || param.key}」`,
          detail: name,
        });
      }
      return { items: sortItems(items), start, end };
    }
  }

  // 3) 常规补全
  const builtinDescriptions = { self: '自身精灵', oppo: '对手精灵', arena: '当前战场', config: '全局只读静态配置', skill: '当前技能（仅技能上下文可用）' };

  Object.assign(builtinDescriptions, Object.fromEntries(EVENT_GLOBALS.map(def => [def.key, def.description])));
  for (const { name, type, shared, builtin } of context.variablesAt(cursor)) {
    const eventDef = builtin
      ? EVENT_GLOBALS.find(def => def.key === name)
      : EVENT_GLOBALS.find(def => def.type === type && def.type !== 'Pet');
    if (eventDef && !eventGlobalAvailable(eventDef, eventContext)) continue;
    if (type === 'SkillContext' && !skillContext) continue;


    const description = builtin && builtinDescriptions[name];
    push({ label: name, insert: name, kind: 'variable', group: description ? '内置变量' : shared ? '词条共享变量' : '局部变量',
      detail: description || `${name}${type ? ': ' + type : ''}` });
  }
  for (const p of effect?.params || []) {
    push({ label: `$${p.key}`, insert: `$${p.key}`, kind: 'param', group: '词条参数', detail: paramTypeLabel(p) });
  }
  for (const f of functions) {
    push({
      label: f.code,
      insert: f.code + '(',
      kind: 'function',
      group: f.builtin ? '内置函数' : '函数',
      detail: f.blocked ? `⛔ 不能用于 #${hookCode}（${f.hookFilterMode !== 'whitelist' && (f.blockedHooks || []).includes(hookCode) ? '在黑名单中' : '不在白名单中'}）` : f.builtin ? f.description : f.label,
      blocked: f.blocked,
      signature: signature(f),
    });
  }
  for (const k of COMPLETION_KEYWORDS) {
    push({ label: k, insert: k, kind: 'keyword', group: '关键字', detail: '' });
  }

  return { items: sortItems(items), start, end };
}

const KIND_ORDER = { variable: 0, function: 1, enum: 2, param: 3, keyword: 4 };

function sortItems(items) {
  return items.sort((a, b) => {
    if (!!a.blocked !== !!b.blocked) return a.blocked ? 1 : -1;
    const ka = KIND_ORDER[a.kind] ?? 9;
    const kb = KIND_ORDER[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    return a.label.localeCompare(b.label);
  }).slice(0, 60);
}

/* ---------------- 诊断 ---------------- */

/** 括号配对等基础语法检查 */
function syntaxDiagnostics(code) {
  const out = [];
  const stack = [];
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const closers = { ')': '(', '}': '{', ']': '[' };
  let inLineComment = false;
  let inBlockComment = false;
  let quote = null;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (inBlockComment) {
      if (ch === '*' && code[i + 1] === '/') { inBlockComment = false; i += 1; }
      continue;
    }
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (quote) {
      if (ch === quote && code[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '/' && code[i + 1] === '/') { inLineComment = true; continue; }
    if (ch === '/' && code[i + 1] === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (pairs[ch]) stack.push({ ch, i });
    else if (closers[ch]) {
      const top = stack.pop();
      if (!top || top.ch !== closers[ch]) {
        out.push({ severity: 'error', scope: 'code', index: i, length: 1, message: `多余的「${ch}」` });
      }
    }
  }
  for (const s of stack) out.push({ severity: 'error', scope: 'code', index: s.i, length: 1, message: `「${s.ch}」没有闭合` });
  if (quote) out.push({ severity: 'warning', scope: 'code', message: `字符串引号 ${quote} 没有闭合` });
  return out;
}

/**
 * 代码块诊断：语法 + 动作/函数可用性 + 占位符
 * @returns {Array<{severity:string,scope:string,message:string,index?:number,length?:number}>}
 */
export function diagnosticsFor(ws, effect, block, options = {}) {
  const out = [];
  out.push(...syntaxDiagnostics(block.code || ''));
  out.push(...validateBlock(ws, effect, block, options));
  // 同一位置的重复信息去重
  const seen = new Set();
  return out.filter((d) => {
    const k = `${d.severity}|${d.index ?? ''}|${d.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export default { getCompletions, diagnosticsFor };
