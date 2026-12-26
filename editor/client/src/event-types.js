const writable = (key, type, description, allowed) => ({ key, type, description, operators: ['+=', '-=', '='], allowed });

export const GAME_START_HOOK = 'onGameStart';
export const GAME_END_HOOK = 'onGameEnd';
export const ROUND_START_HOOK = 'onRoundStart';
export const ROUND_END_HOOK = 'onRoundEnd';
export const TURN_SELECT_HOOK = 'onTurnSelect';
export const TURN_START_HOOK = 'onTurnStart';
export const MOVE_START_HOOK = 'onMoveStart';
export const SKILL_DEFAULT_HOOK = 'onSkillDefault';
export const MOVE_END_HOOK = 'onMoveEnd';
export const TURN_END_HOOK = 'onTurnEnd';

export const PET_ATTR_HOOK = 'onPetAttr';
export const SKILL_ATTR_HOOK = 'onSkillAttr';
export const DAMAGE_ATTR_HOOK = 'onDamageAttr';
export const ITEM_ATTR_HOOK = 'onItemAttr';
export const ITEM_USE_HOOK = 'onItemUse';

export const STATE_CHANGE_HOOK = 'onStateChange';
export const BUFF_CHANGE_HOOK = 'onBuffChange';
export const PET_CHANGE_HOOK = 'onPetChange';

export const SKILL_DEFAULT_PARAMS = [
  { key: 'target', type: 'enum', options: ['this', 'self', 'oppo', 'selfTeam', 'oppoTeam', 'any'] },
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

export const PET_ATTR_PHASE_OPTIONS = [
  { key: 'init', label: '初始值' },
  { key: 'modify', label: '普通修正' },
  { key: 'post', label: '后置联动' },
  { key: 'clamp', label: '合法约束' },
];

export const DAMAGE_ATTR_DEFAULTS = Object.freeze({
  direction: 'dealt',
  channel: 'any',
  stage: 'calculate',
});

export const DAMAGE_ATTR_OPTIONS = {
  target: ['this', 'self', 'oppo', 'selfTeam', 'oppoTeam', 'any'],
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
    { key: 'after', label: '扣血后触发' },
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

export const SKILL_DAMAGE_STAGES = Object.freeze(['calculate', 'split', 'survive', 'after']);
export const SKILL_DAMAGE_CALC_CHANNELS = Object.freeze(['attack', 'fixed', 'percent', 'pure']);

export const STATE_CHANGE_DEFAULTS = Object.freeze({
  phase: 'before',
});

export const STATE_ATTR_OPTIONS = Object.freeze([
  'hp', 'anger', 'mhp', 'alive', 'atk', 'def', 'spk', 'spf', 'spd', 'hit', 'eva',
]);

export const STATE_CHANGE_OPTIONS = {
  target: ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any'],
  attr: [...STATE_ATTR_OPTIONS, 'anyStage'],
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
  target: ['this', 'self', 'oppo', 'selfTeam', 'oppoTeam', 'any'],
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
    { key: 'elapse', label: '是否流逝' },
    { key: 'polarity', label: '性质' },
    { key: 'dispellable', label: '可驱散' },
    { key: 'copyable', label: '可复制' },
    { key: 'shield', label: '是否护盾' },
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
  target: ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any'],
  when: [
    { key: 'in', label: '上场' },
    { key: 'out', label: '离场' },
  ],
  reason: [
    { key: 'switch', label: '换场' },
    { key: 'faint', label: '阵亡' },
    { key: 'transform', label: '变身' },
    { key: 'any', label: '任意原因' },
  ],
};

export const ITEM_ATTR_OPTIONS = {
  target: ['this', 'self', 'oppo', 'selfTeam', 'oppoTeam', 'any'],
  attr: [
    { key: 'enable', label: '是否可用' },
  ],
  phase: ATTR_PHASE_OPTIONS,
};

export const ITEM_USE_OPTIONS = {
  target: ['this', 'self', 'oppo', 'selfTeam', 'oppoTeam', 'any'],
};

export const HOOK_PARAM_DEFAULTS = Object.freeze({
  [PET_ATTR_HOOK]: ATTR_PHASE_DEFAULTS,
  [SKILL_ATTR_HOOK]: ATTR_PHASE_DEFAULTS,
  [ITEM_ATTR_HOOK]: ATTR_PHASE_DEFAULTS,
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
  [PET_ATTR_HOOK]: { phase: PET_ATTR_PHASE_OPTIONS },
  [SKILL_ATTR_HOOK]: { phase: ATTR_PHASE_OPTIONS },
  [ITEM_ATTR_HOOK]: ITEM_ATTR_OPTIONS,
  [ITEM_USE_HOOK]: ITEM_USE_OPTIONS,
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
  if (key === 'attr') return phase === 'before' ? ['blocked', 'round', 'count', 'maxCount', 'point', 'maxPoint', 'value', 'elapse', 'polarity', 'dispellable', 'copyable', 'shield'] : ['none'];
  return null;
}

export const isAttrPipelineBlock = (hookCode, hookArgs = {}) => {
  if ([PET_ATTR_HOOK, SKILL_ATTR_HOOK, ITEM_ATTR_HOOK].includes(hookCode)) return true;
  if (hookCode === DAMAGE_ATTR_HOOK) return !['apply', 'after'].includes(hookArgs.stage || DAMAGE_ATTR_DEFAULTS.stage);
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
    allowLazy: active && hookCode !== PET_ATTR_HOOK && hookCode !== ITEM_ATTR_HOOK,
    addOnly: hookCode === SKILL_ATTR_HOOK && (phase || ATTR_PHASE_DEFAULTS.phase) === 'modify'
      && ['critical', 'accuracy'].includes(attr) && attrOptions.some(o => (o.key || o) === attr + 'Rate'),
    allowedOps: hookCode === DAMAGE_ATTR_HOOK ? DAMAGE_STAGE_ALLOWED_OPS[stage] : undefined,
    damageStage: hookCode === DAMAGE_ATTR_HOOK ? (stage || DAMAGE_ATTR_DEFAULTS.stage) : '',
  };
}

export function skillEventTargets(kind, hook) {
  if (hook === PET_ATTR_HOOK || hook === STATE_CHANGE_HOOK || hook === PET_CHANGE_HOOK || hook === TURN_END_HOOK) {
    return kind === 'weather' ? ['self', 'oppo', 'any'] : ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any'];
  }
  if (hook === ITEM_ATTR_HOOK || hook === ITEM_USE_HOOK) {
    if (kind === 'item') return ['this'];
    if (kind === 'weather') return ['self', 'oppo', 'any'];
    return ['buff', 'emblem', 'feature', 'transform', 'skill'].includes(kind)
      ? ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any']
      : ['this', 'self', 'oppo', 'selfTeam', 'oppoTeam', 'any'];
  }
  if (kind === 'skill') return ['this'];
  if (kind === 'weather') return ['self', 'oppo', 'any'];
  return ['buff', 'emblem', 'feature', 'transform', 'item'].includes(kind)
    ? ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any']
    : ['this', 'self', 'oppo', 'selfTeam', 'oppoTeam', 'any'];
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
  { key: 'piercedShield', type: 'i32', description: '是否成功穿透对手护盾（ignoreShield > 0 且受击方持有护盾印记时为 1，默认 0）' },
  { key: 'typeRate', type: 'i32', description: '属性克制百分比（attack 通道为生效克制系数，其他通道默认 100）' },
  { key: 'reflected', type: 'i32', description: '是否为反弹伤害（0 / 1）' },
  { key: 'split', type: 'i32', description: '是否为平分派生伤害（0 / 1）' },
  { key: 'sideEffect', type: 'i32', description: '是否为自身技能明确标记的负作用，默认 0' },
  { key: 'nonLethal', type: 'i32', description: '是否不致死（1 时保底留 1 点体力），默认 0' },
  { key: 'baseDamage', type: 'i32', description: '初始基值（attack 为攻防公式值，fixed / percent / pure 为 0）' },
  { key: 'rawDamage', type: 'i32', description: 'calculate 阶段算完的理论伤害（拦截阶段可读；calculate 中为 0）' },
  { key: 'shieldBlocked', type: 'i32', description: 'shield 阶段护盾累计抵扣量（survive / apply / after 阶段可读；之前阶段为 0）' },
  { key: 'damage', type: 'i32', description: '拦截与保命阶段算完的最终伤害（apply / after 阶段可读；之前阶段为 0）' },
  { key: 'actualDamage', type: 'i32', description: 'apply 阶段实际扣血量（仅 stage = after 可读；此前阶段为 0）' },
];

export const EVENT_STATE_CHANGE_FIELDS = [
  { key: 'attr', type: 'StateAttr', description: '正在变更的状态属性名（hp / anger / mhp / alive / atk / def / spk / spf / spd / hit / eva）' },
  { key: 'before', type: 'i32', description: '变化前的状态值' },
  { key: 'sourcePid', type: 'i32', description: '发起本次状态变更的精灵 pid（无来源为 0）' },
  { key: 'amount', type: 'i32', description: '状态变化幅度（before 阶段为请求量；after 阶段为实际变化量：add/sub 为正数幅值，set 为 after - before）' },
  { key: 'sideEffect', type: 'i32', description: '是否为自身技能明确标记的负作用，默认 0' },
  { key: 'transferred', type: 'i32', description: '是否由转移效果触发（1 是，防互转死循环），默认 0' },
];

export const EVENT_BUFF_FIELDS = [
  { key: 'id', type: 'i32', enumType: 'buff', description: '印记 ID，使用 buff: 标记' },
  { key: 'targetPid', type: 'i32', description: '持有者精灵 pid' },
  { key: 'sourcePid', type: 'i32', description: '施加者精灵 pid（无来源为 0）' },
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
  { key: 'elapse', type: 'i32', description: '是否随回合流逝（0 永久，1 每回合 -1）' },
  { key: 'polarity', type: 'i32', description: '印记性质（1 增益，-1 减益，0 中性）' },
  { key: 'dispellable', type: 'i32', description: '是否可驱散（1 是，0 否）' },
  { key: 'copyable', type: 'i32', description: '是否可复制（1 是，0 否）' },
  { key: 'shield', type: 'i32', description: '是否为护盾印记（1 是，0 否）' },
  { key: 'reason', type: 'BuffReason', description: '变化/消失原因：attach / refresh / consume / round / count / point / remove' },
  { key: 'abnormal', type: 'i32', description: '运行端判定的异常印记标记（buff 1~999），默认 0' },
  { key: 'negative', type: 'i32', description: '运行端判定的不良印记标记（buff 1000~1999），默认 0' },
  { key: 'sideEffect', type: 'i32', description: '是否为自身技能明确标记的负作用，默认 0' },
];

export const ACTION_FIELDS = [
  { key: 'user', type: 'Pet', nullable: true, description: '当前行动者；没有技能行动时为 null' },
  { key: 'id', type: 'number', enumType: 'skill', description: '当前实际技能 ID，使用 skill: 标记' },
  { key: 'category', type: 'number', enumType: 'skillCategory', description: '实际技能类别，使用 skillCategory:；无技能时为 0' },
  { key: 'petType', type: 'number', enumType: 'petType', description: '技能属性，使用 petType:；无技能时为 0' },
  { key: 'ultimate', type: 'number', description: '是否为必杀或合体必杀，根据技能类别 80、81 得出' },
  { key: 'combo', type: 'number', description: '当前技能的实际连击数；判定前为配置连击数' },
  { key: 'tags', type: 'string[]', description: '当前技能的静态标签列表' },
];

export const ACTION_EVENT_FIELDS = [
  { ...writable('target', 'Pet', '实际行动目标，可用于混乱等目标替换', [TURN_START_HOOK, MOVE_START_HOOK]), operators: ['='] },
  { ...writable('skillId', 'number', '实际执行的技能 ID，使用 skill: 标记', [TURN_START_HOOK, MOVE_START_HOOK]), operators: ['='], enumType: 'skill' },
  { ...writable('blocked', 'number', '设为 1 阻止本次行动，不取消已确定的行动顺序', [TURN_START_HOOK, MOVE_START_HOOK]), operators: ['='] },
];

export const EVENT_PET_CHANGE_FIELDS = [
  { key: 'prev', type: 'Pet', nullable: true, description: '刚被替换下场的上一只精灵（仅换入上场且存在原主战精灵时非 null，否则为 null）' },
  { key: 'next', type: 'Pet', nullable: true, description: '即将上场的下一只精灵（无替补或上场事件时为 null）' },
  { key: 'reason', type: 'PetChangeReason', description: '换场原因：switch / faint / transform' },
];

export const EVENT_ITEM_FIELDS = [
  { key: 'id', type: 'i32', enumType: 'item', description: '当前使用的战斗道具 ID，使用 item: 标记' },
  { key: 'category', type: 'i32', enumType: 'itemCategory', description: '当前战斗道具类别（itemCategory:2 体力 / 3 怒气 / 4 复活）' },
  { key: 'targetPid', type: 'i32', description: '道具目标精灵 pid' },
  { key: 'target', type: 'Pet', description: '道具目标精灵对象（如被加血或复活的队友）' },
];

export const EXTRA_EVENT_TYPES = {
  EventDamageContext: EVENT_DAMAGE_FIELDS,
  EventStateChangeContext: EVENT_STATE_CHANGE_FIELDS,
  EventBuffContext: EVENT_BUFF_FIELDS,
  EventPetChangeContext: EVENT_PET_CHANGE_FIELDS,
  EventItemContext: EVENT_ITEM_FIELDS,
  ActionContext: ACTION_FIELDS,
  ActionEvent: ACTION_EVENT_FIELDS,
};

const actionHooks = [TURN_START_HOOK, MOVE_START_HOOK, SKILL_DEFAULT_HOOK, MOVE_END_HOOK, TURN_END_HOOK, PET_ATTR_HOOK, SKILL_ATTR_HOOK, DAMAGE_ATTR_HOOK, STATE_CHANGE_HOOK];

const targetedEventHooks = [PET_ATTR_HOOK, SKILL_ATTR_HOOK, ITEM_ATTR_HOOK, ITEM_USE_HOOK, DAMAGE_ATTR_HOOK, STATE_CHANGE_HOOK, BUFF_CHANGE_HOOK, PET_CHANGE_HOOK, SKILL_DEFAULT_HOOK, TURN_START_HOOK, MOVE_START_HOOK, MOVE_END_HOOK, TURN_END_HOOK];

export const EVENT_GLOBALS = [
  { key: 'buff', type: 'BuffContext', description: '当前效果的印记来源；印记消失时读取移除前快照', buffOnly: true },
  { key: 'eventTarget', type: 'Pet', description: '当前事件被作用的目标精灵（在 selfTeam / oppoTeam / any 阵营光环中指向受影响的队友或对手）', hooks: targetedEventHooks },
  { key: 'eventSkill', type: 'EventSkillContext', description: '正在查询属性的技能；仅 onSkillAttr 可用', hooks: [SKILL_ATTR_HOOK] },
  { key: 'eventItem', type: 'EventItemContext', description: '正在判定或使用的战斗道具上下文；仅 onItemAttr / onItemUse 可用', hooks: [ITEM_ATTR_HOOK, ITEM_USE_HOOK] },
  { key: 'eventBuff', type: 'EventBuffContext', description: '印记变更上下文；用于 onBuffChange', hooks: [BUFF_CHANGE_HOOK] },
  { key: 'eventPetChange', type: 'EventPetChangeContext', description: '精灵换场上下文；仅 onPetChange 可用', hooks: [PET_CHANGE_HOOK] },
  { key: 'eventDamage', type: 'EventDamageContext', description: '正在结算的伤害只读上下文；仅 onDamageAttr 可用', hooks: [DAMAGE_ATTR_HOOK] },
  { key: 'eventStateChange', type: 'EventStateChangeContext', description: '正在变更的精灵状态只读上下文；仅 onStateChange 可用', hooks: [STATE_CHANGE_HOOK] },
  { key: 'currentAction', type: 'ActionContext', description: '当前技能行动；不要求技能来源', hooks: actionHooks },
  { key: 'actionEvent', type: 'ActionEvent', description: '轮次/单次行动开始前可修改的行动请求；仅 onTurnStart / onMoveStart 可用', hooks: [TURN_START_HOOK, MOVE_START_HOOK] },
];

export const hasBuffContext = ({ effectKind, object, hookless = false } = {}) =>
  !hookless && (object?.kind || effectKind) === 'buff';

export function eventGlobalAvailable(def, options = {}) {
  if (options.hookless) return false;
  if (def.buffOnly && !hasBuffContext(options)) return false;
  return !def.hooks || def.hooks.includes(options.hookCode);
}
