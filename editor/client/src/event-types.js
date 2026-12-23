const writable = (key, type, description, allowed) => ({ key, type, description, operators: ['+=', '-=', '='], allowed });

export const GAME_START_HOOK = 'onGameStart';
export const GAME_END_HOOK = 'onGameEnd';
export const ROUND_START_HOOK = 'onRoundStart';
export const ROUND_END_HOOK = 'onRoundEnd';
export const TURN_SELECT_HOOK = 'onTurnSelect';
export const TURN_START_HOOK = 'onTurnStart';
export const SKILL_DEFAULT_HOOK = 'onSkillDefault';
export const TURN_END_HOOK = 'onTurnEnd';

export const PET_ATTR_HOOK = 'onPetAttr';
export const SKILL_ATTR_HOOK = 'onSkillAttr';
export const DAMAGE_ATTR_HOOK = 'onDamageAttr';

export const STATE_CHANGE_HOOK = 'onStateChange';
export const BUFF_CHANGE_HOOK = 'onBuffChange';
export const PET_CHANGE_HOOK = 'onPetChange';
export const BEFORE_FAINT_HOOK = 'onBeforeFaint';
export const FAINT_HOOK = 'onFaint';
export const MOVE_START_HOOK = 'onMoveStart';
export const WEATHER_CHANGE_HOOK = 'onWeatherChange';

export const SKILL_DEFAULT_PARAMS = [
  { key: 'target', type: 'enum', options: ['this', 'self', 'oppo'] },
  { key: 'when', type: 'enum', options: ['any', 'hit', 'miss', 'critical'] },
];

export const ATTR_PHASE_DEFAULTS = Object.freeze({
  phase: 'modify',
});

export const ATTR_PHASE_OPTIONS = [
  { key: 'init', label: '初始值' },
  { key: 'modify', label: '普通修正' },
  { key: 'clamp', label: '合法约束' },
];

export const DAMAGE_ATTR_DEFAULTS = Object.freeze({
  direction: 'dealt',
  channel: 'any',
  stage: 'calculate',
});

export const DAMAGE_ATTR_OPTIONS = {
  target: ['this', 'self', 'oppo'],
  direction: [
    { key: 'dealt', label: '造成' },
    { key: 'taken', label: '受到' },
  ],
  channel: [
    { key: 'attack', label: '攻击伤害' },
    { key: 'fixed', label: '固定伤害' },
    { key: 'percent', label: '百分比伤害' },
    { key: 'pure', label: '真实伤害' },
    { key: 'buff', label: '印记伤害' },
    { key: 'recoil', label: '自损伤害' },
    { key: 'reflect', label: '反弹伤害' },
    { key: 'any', label: '所有伤害' },
  ],
  stage: [
    { key: 'calculate', label: '数值计算' },
    { key: 'split', label: '伤害平分' },
    { key: 'immune', label: '机制免疫' },
    { key: 'nullify', label: '全额抵挡' },
    { key: 'absorb', label: '吸收转化' },
    { key: 'shield', label: '护盾抵扣' },
    { key: 'survive', label: '锁血保命' },
    { key: 'apply', label: '结算扣血' },
  ],
};

export const DAMAGE_STAGE_ALLOWED_OPS = Object.freeze({
  split: ['sub', 'subPct'],
  immune: ['final'],
  nullify: ['final'],
  absorb: ['final', 'sub', 'subPct'],
  shield: ['sub', 'subPct', 'final'],
  survive: ['ngt'],
});

export const SKILL_DAMAGE_STAGES = Object.freeze(['calculate', 'split', 'survive']);
export const SKILL_DAMAGE_CALC_CHANNELS = Object.freeze(['attack', 'fixed', 'percent', 'pure']);

export const STATE_CHANGE_DEFAULTS = Object.freeze({
  phase: 'before',
});

export const STATE_CHANGE_OPTIONS = {
  target: ['self', 'oppo'],
  attr: ['hp', 'anger', 'mhp', 'alive', 'atk', 'def', 'spk', 'spf', 'spd', 'hit', 'eva'],
  op: ['add', 'sub', 'set'],
  phase: [
    { key: 'before', label: '变更前修正' },
    { key: 'clamp', label: '合法约束' },
    { key: 'after', label: '变更后触发' },
  ],
};

export const BUFF_CHANGE_DEFAULTS = Object.freeze({
  phase: 'after',
  attr: 'none',
  reason: 'any',
});

export const BUFF_CHANGE_OPTIONS = {
  target: ['this', 'self', 'oppo'],
  when: [
    { key: 'attach', label: '施加请求' },
    { key: 'start', label: '首次获得' },
    { key: 'change', label: '获得或变更' },
    { key: 'end', label: '消失' },
  ],
  phase: [
    { key: 'before', label: '变更前修正' },
    { key: 'after', label: '变更后触发' },
  ],
  attr: [
    { key: 'none', label: '无' },
    { key: 'blocked', label: '拦截施加' },
    { key: 'round', label: '回合' },
    { key: 'count', label: '个数/层数' },
    { key: 'maxCount', label: '个数/层数上限' },
    { key: 'point', label: '点数' },
    { key: 'maxPoint', label: '点数上限' },
    { key: 'value', label: '数值' },
  ],
  reason: [
    { key: 'round', label: '回合到期' },
    { key: 'count', label: '个数/层数耗尽' },
    { key: 'point', label: '点数耗尽' },
    { key: 'remove', label: '主动移除' },
    { key: 'any', label: '任意原因' },
  ],
};

export const BUFF_CHANGE_BEFORE_WHENS = Object.freeze(['attach', 'change']);
export const BUFF_CHANGE_AFTER_WHENS = Object.freeze(['start', 'change', 'end']);

export const PET_CHANGE_DEFAULTS = Object.freeze({
  reason: 'any',
});

export const PET_CHANGE_OPTIONS = {
  target: ['self', 'oppo'],
  when: [
    { key: 'in', label: '上场' },
    { key: 'out', label: '离场' },
  ],
  reason: [
    { key: 'switch', label: '换场' },
    { key: 'faint', label: '阵亡' },
    { key: 'any', label: '任意原因' },
  ],
};

export const HOOK_PARAM_DEFAULTS = Object.freeze({
  [PET_ATTR_HOOK]: ATTR_PHASE_DEFAULTS,
  [SKILL_ATTR_HOOK]: ATTR_PHASE_DEFAULTS,
  [DAMAGE_ATTR_HOOK]: DAMAGE_ATTR_DEFAULTS,
  [STATE_CHANGE_HOOK]: STATE_CHANGE_DEFAULTS,
  [BUFF_CHANGE_HOOK]: BUFF_CHANGE_DEFAULTS,
  [PET_CHANGE_HOOK]: PET_CHANGE_DEFAULTS,
});

export const HOOK_OPTIONS = Object.freeze({
  [DAMAGE_ATTR_HOOK]: DAMAGE_ATTR_OPTIONS,
  [STATE_CHANGE_HOOK]: STATE_CHANGE_OPTIONS,
  [BUFF_CHANGE_HOOK]: BUFF_CHANGE_OPTIONS,
  [PET_CHANGE_HOOK]: PET_CHANGE_OPTIONS,
  [PET_ATTR_HOOK]: { phase: ATTR_PHASE_OPTIONS },
  [SKILL_ATTR_HOOK]: { phase: ATTR_PHASE_OPTIONS },
});

// Use the configured signature everywhere. Legacy signatures with no explicit
// required/defaultValue fields inherit the built-in defaults in createHook.
export function resolveHookArgs(hook, args = {}) {
  const resolved = { ...args };
  for (const param of hook?.params || []) {
    if (param.required === false && !resolved[param.key] && param.defaultValue) {
      resolved[param.key] = param.defaultValue;
    }
  }
  return resolved;
}

export function buffChangeOptions(phase, key) {
  if (key === 'when') return phase === 'before' ? BUFF_CHANGE_BEFORE_WHENS : BUFF_CHANGE_AFTER_WHENS;
  if (key === 'attr') return phase === 'before' ? ['blocked', 'round', 'count', 'maxCount', 'point', 'maxPoint', 'value'] : ['none'];
  return null;
}

export const isAttrPipelineBlock = (hookCode, hookArgs = {}) => {
  if ([PET_ATTR_HOOK, SKILL_ATTR_HOOK].includes(hookCode)) return true;
  if (hookCode === DAMAGE_ATTR_HOOK) return (hookArgs.stage || DAMAGE_ATTR_DEFAULTS.stage) !== 'apply';
  if (hookCode === STATE_CHANGE_HOOK) return (hookArgs.phase || STATE_CHANGE_DEFAULTS.phase) !== 'after';
  if (hookCode === BUFF_CHANGE_HOOK) return (hookArgs.phase || BUFF_CHANGE_DEFAULTS.phase) === 'before';
  return false;
};

export function attributePolicy(hookCode, args, hook) {
  const { attr, phase, stage } = resolveHookArgs(hook, args);
  const active = isAttrPipelineBlock(hookCode, { phase, stage });
  const attrOptions = hook?.params?.find(p => p.key === 'attr')?.options || [];
  return {
    active,
    registrationBlocked: !active && [STATE_CHANGE_HOOK, BUFF_CHANGE_HOOK, DAMAGE_ATTR_HOOK].includes(hookCode),
    allowLazy: active && hookCode !== PET_ATTR_HOOK,
    addOnly: hookCode === SKILL_ATTR_HOOK && (phase || ATTR_PHASE_DEFAULTS.phase) === 'modify'
      && ['critical', 'accuracy'].includes(attr) && attrOptions.some(o => (o.key || o) === attr + 'Rate'),
    allowedOps: hookCode === DAMAGE_ATTR_HOOK ? DAMAGE_STAGE_ALLOWED_OPS[stage] : undefined,
    damageStage: hookCode === DAMAGE_ATTR_HOOK ? (stage || DAMAGE_ATTR_DEFAULTS.stage) : '',
  };
}

export function skillEventTargets(kind, hook) {
  if (hook === PET_ATTR_HOOK || hook === STATE_CHANGE_HOOK || hook === PET_CHANGE_HOOK || hook === TURN_END_HOOK) return ['self', 'oppo'];
  if (kind === 'skill') return ['this'];
  return ['buff', 'emblem', 'feature', 'weather'].includes(kind) ? ['self', 'oppo'] : ['this', 'self', 'oppo'];
}

export const isThisBuffTarget = (hook, target) => target === 'this' && hook === BUFF_CHANGE_HOOK;

export const EVENT_DAMAGE_FIELDS = [
  { key: 'sourcePid', type: 'i32', description: '伤害来源精灵 pid（无来源为 0）' },
  { key: 'targetPid', type: 'i32', description: '实际受击精灵 pid' },
  { key: 'sourceBuffId', type: 'i32', optional: true, enumType: 'buff', description: '直接来源印记 ID（仅 buff 通道）' },
  { key: 'channel', type: 'DamageChannel', enumType: 'damageChannel', description: '伤害通道：attack / fixed / percent / pure / buff / recoil / reflect' },
  { key: 'category', type: 'i32', enumType: 'hurtCategory', description: '伤害细分类别（hurtCategory:*）' },
  { key: 'petTypes', type: 'i32[]', optional: true, description: '伤害属性（attack 通道取技能属性）' },
  { key: 'critical', type: 'i32', description: '是否暴击（0 / 1）' },
  { key: 'ignoreShield', type: 'i32', description: '是否无视护盾（0 / 1）' },
  { key: 'reflected', type: 'i32', description: '是否为反弹伤害（0 / 1）' },
  { key: 'split', type: 'i32', description: '是否为平分派生伤害（0 / 1）' },
  { key: 'baseDamage', type: 'i32', description: '初始基值（attack 为攻防公式值，fixed / percent / pure 为 0）' },
  { key: 'rawDamage', type: 'i32', description: 'calculate 阶段算完的理论伤害（拦截阶段可读；calculate 中为 0）' },
  { key: 'damage', type: 'i32', description: '拦截与保命阶段算完的最终伤害（apply 阶段可读；之前阶段为 0）' },
];

export const EVENT_WEATHER_CHANGE_FIELDS = [
  { key: 'before', type:'i32', enumType:'weather', description:'实际变更之前天气' },
  { key: 'after', type:'i32', enumType:'weather', description:'实际变更之后天气' },
  { key: 'sourcePid', type:'i32', description:'变化来源精灵，未知为0' },
  { key: 'skillId', type:'i32', enumType:'skill', description:'变化直接来源技能，非技能为0' },
];
export const EVENT_MOVE_FIELDS = [
  { key: 'sourcePid', type: 'i32', description: '该段攻击者' },
  { key: 'targetPid', type: 'i32', description: '该段攻击目标' },
  { key: 'skillId', type: 'i32', enumType: 'skill', description: '当前攻击技能' },
  { key: 'index', type: 'i32', description: '段号，从1开始' },
  { key: 'count', type: 'i32', description: '总连击段数' },
  { key: 'critical', type: 'i32', description: '当前段实际暴击（0/1）' },
  { key: 'typeRate', type: 'i32', description: '精确克制倍率百分比，可为小数' },
  writable('power','i32','该段独立威力，预览与战斗均只允许修改此值', [MOVE_START_HOOK]),
];
export const EVENT_FAINT_FIELDS = [
  { key: 'sourcePid', type: 'i32', description: '实际致死来源 pid，未知为0' },
  { key: 'targetPid', type: 'i32', description: '即将或已经阵亡的精灵 pid' },
  { key: 'skillId', type: 'i32', enumType: 'skill', description: '真实来源技能，非技能为0' },
  { key: 'sourceBuffId', type: 'i32', enumType: 'buff', description: '真实来源印记，非印记为0' },
  { key: 'channel', type: 'string', description: '真实伤害通道，直接状态变更为 direct' },
  { key: 'damage', type: 'i32', description: '计入溢出伤害的最终扣血量' },
  { key: 'hpBefore', type: 'i32', description: '致死扣血前的体力' },
  { key: 'hpLoss', type: 'i32', description: '非负体力损失，不含溢出' },
  { key: 'critical', type: 'i32', description: '暴击计数，非攻击为0' },
  { key: 'round', type: 'i32', description: '回合编号' },
  { key: 'turn', type: 'i32', description: '轮次编号' },
  { ...writable('reviveHp', 'i32', '仅阵亡前可请求正数保命体力，首个成功请求生效并取消阵亡', [BEFORE_FAINT_HOOK]), operators: ['='] },
];

export const EVENT_STATE_CHANGE_FIELDS = [
  { key: 'before', type: 'i32', description: '变化前的状态值' },
  { key: 'sideEffect', type: 'i32', description: '是否为自身技能明确标记的负作用，默认 0' },
];

export const EVENT_BUFF_FIELDS = [
  { key: 'id', type: 'i32', enumType: 'buff', description: '印记 ID，使用 buff: 标记' },
  { key: 'targetPid', type: 'i32', description: '持有者精灵 pid' },
  { key: 'beforeRound', type: 'i32', description: '变化前的剩余回合（首次获得为 0）' },
  { key: 'beforeCount', type: 'i32', description: '变化前的个数 / 层数（首次获得为 0）' },
  { key: 'beforePoint', type: 'i32', description: '变化前的点数（首次获得为 0）' },
  { key: 'beforeValue', type: 'i32', description: '变化前的数值（首次获得为 0）' },
  { key: 'round', type: 'i32', description: '当前剩余回合（when = end 时为移除前快照）' },
  { key: 'count', type: 'i32', description: '当前个数 / 层数（when = end 时为移除前快照）' },
  { key: 'point', type: 'i32', description: '当前点数（when = end 时为移除前快照）' },
  { key: 'value', type: 'i32', description: '当前数值（when = end 时为移除前快照）' },
  { key: 'maxCount', type: 'i32', description: '当前生效的最大个数 / 层数上限（0 表示无上限）' },
  { key: 'maxPoint', type: 'i32', description: '当前生效的最大点数上限（0 表示无上限）' },
  { key: 'reason', type: 'BuffReason', description: '变化/消失原因：attach / refresh / consume / round / count / point / remove' },
  { key: 'abnormal', type: 'i32', description: '运行端判定的异常印记标记（buff 1~999），默认 0' },
  { key: 'negative', type: 'i32', description: '运行端判定的不良印记标记（buff 1000~1999），默认 0' },
];

export const ACTION_FIELDS = [
  { key: 'user', type: 'Pet', nullable: true, description: '当前行动者；没有技能行动时为 null' },
  { key: 'id', type: 'number', enumType: 'skill', description: '当前实际技能 ID，使用 skill: 标记' },
  { key: 'category', type: 'number', enumType: 'skillCategory', description: '实际技能类别，使用 skillCategory:；无技能时为 0' },
  { key: 'petType', type: 'number', enumType: 'petType', description: '技能属性，使用 petType:；无技能时为 0' },
  { key: 'ultimate', type: 'number', description: '是否为必杀或合体必杀，根据技能类别 80、81 得出' },
  { key: 'combo', type: 'number', description: '当前技能的实际连击数；判定前为配置连击数' },
];

export const ACTION_EVENT_FIELDS = [
  { ...writable('target', 'Pet', '实际行动目标，可用于混乱等目标替换', [TURN_START_HOOK]), operators: ['='] },
  { ...writable('skillId', 'number', '实际执行的技能 ID，使用 skill: 标记', [TURN_START_HOOK]), operators: ['='], enumType: 'skill' },
  { ...writable('blocked', 'number', '设为 1 阻止本次行动，不取消已确定的行动顺序', [TURN_START_HOOK]), operators: ['='] },
];

export const EVENT_PET_CHANGE_FIELDS = [
  { key: 'next', type: 'Pet', nullable: true, description: '即将上场的下一只精灵（无替补或上场事件时为 null）' },
  { key: 'reason', type: 'PetChangeReason', description: '换场原因：switch / faint' },
];

export const EXTRA_EVENT_TYPES = {
  EventDamageContext: EVENT_DAMAGE_FIELDS,
  EventStateChangeContext: EVENT_STATE_CHANGE_FIELDS,
  EventFaintContext: EVENT_FAINT_FIELDS,
  EventMoveContext: EVENT_MOVE_FIELDS,
  EventWeatherChangeContext: EVENT_WEATHER_CHANGE_FIELDS,
  EventBuffContext: EVENT_BUFF_FIELDS,
  EventPetChangeContext: EVENT_PET_CHANGE_FIELDS,
  ActionContext: ACTION_FIELDS,
  ActionEvent: ACTION_EVENT_FIELDS,
};

const actionHooks = [TURN_START_HOOK, SKILL_DEFAULT_HOOK, TURN_END_HOOK, PET_ATTR_HOOK, SKILL_ATTR_HOOK, DAMAGE_ATTR_HOOK, STATE_CHANGE_HOOK];

export const EVENT_GLOBALS = [
  { key: 'buff', type: 'BuffContext', description: '当前效果的印记来源；印记消失时读取移除前快照', buffOnly: true },
  { key: 'eventSkill', type: 'EventSkillContext', description: '正在查询属性的技能；仅 onSkillAttr 可用', hooks: [SKILL_ATTR_HOOK] },
  { key: 'eventBuff', type: 'EventBuffContext', description: '印记变更上下文；用于 onBuffChange', hooks: [BUFF_CHANGE_HOOK] },
  { key: 'eventPetChange', type: 'EventPetChangeContext', description: '精灵换场上下文；仅 onPetChange 可用', hooks: [PET_CHANGE_HOOK] },
  { key: 'eventDamage', type: 'EventDamageContext', description: '正在结算的伤害只读上下文；仅 onDamageAttr 可用', hooks: [DAMAGE_ATTR_HOOK] },
  { key:'eventWeatherChange', type:'EventWeatherChangeContext', description:'真实天气变化快照', hooks:[WEATHER_CHANGE_HOOK] },
  { key: 'eventMove', type: 'EventMoveContext', description: '实际命中段威力修正上下文', hooks: [MOVE_START_HOOK] },
  { key: 'eventFaint', type: 'EventFaintContext', description: '阵亡前/真实阵亡因果快照', hooks: [BEFORE_FAINT_HOOK, FAINT_HOOK] },
  { key: 'eventStateChange', type: 'EventStateChangeContext', description: '正在变更的精灵状态只读上下文；仅 onStateChange 可用', hooks: [STATE_CHANGE_HOOK] },
  { key: 'currentAction', type: 'ActionContext', description: '当前技能行动；不要求技能来源', hooks: actionHooks },
  { key: 'actionEvent', type: 'ActionEvent', description: '轮次行动开始前可修改的行动请求；仅 onTurnStart 可用', hooks: [TURN_START_HOOK] },
];

export const hasBuffContext = ({ effectKind, object, hookless = false } = {}) =>
  !hookless && (object?.kind || effectKind) === 'buff';

export function eventGlobalAvailable(def, options = {}) {
  if (options.hookless) return false;
  if (def.buffOnly && !hasBuffContext(options)) return false;
  return !def.hooks || def.hooks.includes(options.hookCode);
}
