import { BUFF_CHANGE_HOOK, DAMAGE_ATTR_HOOK, EXTRA_EVENT_TYPES, GAME_END_HOOK, GAME_START_HOOK, ITEM_USE_HOOK, MOVE_END_HOOK, MOVE_START_HOOK, PET_CHANGE_HOOK, ROUND_END_HOOK, ROUND_START_HOOK, SKILL_DEFAULT_HOOK, STATE_CHANGE_HOOK, TURN_END_HOOK, TURN_SELECT_HOOK, TURN_START_HOOK } from './event-types.js';
import { BUFF_NAMED_OPTIONS, CHANGE_STATE_NAMED_OPTIONS, TRANSFORM_NAMED_OPTIONS } from './buff-arguments.js';
import { HURT_CATEGORIES } from './hurt-constants.js';
import { SKILL_CATEGORIES } from './skill-constants.js';
import { BUFF_CONFIG_FIELDS, CONFIG_TYPES, HAS_TAG_METHOD, ITEM_CONFIG_FIELDS, SKILL_CONFIG_FIELDS } from './config-types.js';

export const PET_STATE_FIELDS = Object.freeze({
  hp: 'hp', anger: 'anger', atk: 'atkStage', def: 'defStage', spk: 'spkStage',
  spf: 'spfStage', spd: 'spdStage', hit: 'accuracyStage', eva: 'evasionStage',
});
const writablePetFields = new Set([...Object.values(PET_STATE_FIELDS), 'mhp', 'alive']);
const petWriteHooks = [GAME_START_HOOK, GAME_END_HOOK, ROUND_START_HOOK, ROUND_END_HOOK, TURN_START_HOOK, MOVE_START_HOOK, SKILL_DEFAULT_HOOK, MOVE_END_HOOK, TURN_END_HOOK, DAMAGE_ATTR_HOOK, STATE_CHANGE_HOOK, BUFF_CHANGE_HOOK, PET_CHANGE_HOOK, ITEM_USE_HOOK];

export const PET_FIELDS = [
  ['pid', '对战精灵标识'],
  ['team', '所属阵营标识（1 左方，2 右方）'],
  ['position', '站位（0 备战，1 主战，2 副战）'],
  ['atk', '物攻'], ['def', '物防'], ['spk', '特攻'], ['spf', '特防'], ['spd', '速度'],
  ['evasionRate', '闪避率；读取时触发 onPetAttr(evasionRate)'],
  ['immuneSideEffect', '免疫自身技能负作用（>= 1 生效）；读取时触发 onPetAttr(immuneSideEffect)'],
  ['canSwitch', '是否允许主动换场（1 允许，0 禁止；阵亡补位不受限）；读取时触发 onPetAttr(canSwitch)'],
  ['canChangeWeather', '是否允许变更天气环境（1 允许，0 锁定；任一在场存活精灵为 0 时阻止天气变更）；读取时触发 onPetAttr(canChangeWeather)'],
  ['featureEnabled', '精灵特性是否生效（1 生效，0 失效）；读取时触发 onPetAttr(featureEnabled)'],
  ['height', '身高'], ['weight', '体重'],
  ['sex', '精灵性别；petSex:1 表示雌性（数值 1），petSex:2 表示雄性（数值 2）'],
  ['level', '等级'],
  ['type1', '精灵主属性；petType:5 表示风系（数值 5），读取时触发 onPetAttr(type1)'],
  ['type2', '精灵副属性；与主属性共用 petType: 属性常量，读取时触发 onPetAttr(type2)'],
  ['monsterId', '当前精灵形态配置 ID'],
  ['selectedSkillId', '本回合玩家选择的技能 ID（0 表示未选招），使用 skill: 标记', 'number', 'skill'],
  ['selectedTargetPid', '本回合玩家选择的目标精灵 pid（0 表示未指定）'],
  ['init', '精灵初始体力配置', 'PetInit'],
  ['entry', '最近一次出场时的快照状态（开局或换入瞬间，只读）', 'PetEntry'],
  ['skills', '当前精灵可用技能列表', 'Skill[]'],
  ['buffs', '当前印记列表', 'Buff[]'],
  ['items', '当前精灵携带的道具列表', 'Item[]'],
  ['emblems', '当前精灵佩戴的纹章 ID 列表，使用 emblem: 标记', 'i32[]', 'emblem'],
  ['vars', '精灵运行时自定义变量，随整场对战保存，未写入字段默认 0', 'PetVars'],
  ['alive', '存活状态'], ['hp', '当前体力'], ['mhp', '最大体力'], ['anger', '怒气'],
  ['accuracyStage', '命中能力等级'], ['evasionStage', '闪避能力等级'],
  ['atkStage', '物攻能力等级'], ['defStage', '物防能力等级'], ['spkStage', '特攻能力等级'],
  ['spfStage', '特防能力等级'], ['spdStage', '速度能力等级'],
].map(([key, description, type = 'number', enumType]) => ({ key, description, type,
  ...(enumType ? { enumType } : {}),
  ...(writablePetFields.has(key) ? { operators: key === 'alive' ? ['='] : ['+=', '-=', '='],
    allowed: petWriteHooks } : {}),
}));

export const PET_STAT_FIELDS = [
  { key: 'hp', description: '体力', type: 'i32' },
  { key: 'atk', description: '物攻', type: 'i32' },
  { key: 'def', description: '物防', type: 'i32' },
  { key: 'spk', description: '特攻', type: 'i32' },
  { key: 'spf', description: '特防', type: 'i32' },
  { key: 'spd', description: '速度', type: 'i32' },
];

export const PET_INIT_FIELDS = [
  { key: 'hp', description: '初始体力', type: 'i32' },
  { key: 'mhp', description: '初始最大体力', type: 'i32' },
  { key: 'level', description: '初始等级', type: 'i32' },
  { key: 'height', description: '初始身高', type: 'i32' },
  { key: 'weight', description: '初始体重', type: 'i32' },
  { key: 'character', description: '性格配置 ID；petCharacter:2 表示固执（数值 2），petCharacter:25 表示认真（中性）', type: 'i32', enumType: 'petCharacter' },
  { key: 'iv', description: '个体值（资质）', type: 'PetStat' },
  { key: 'ev', description: '学习力（努力值）', type: 'PetStat' },
];

export const PET_ENTRY_FIELDS = [
  { key: 'hp', description: '出场瞬间体力', type: 'i32' },
  { key: 'anger', description: '出场瞬间怒气', type: 'i32' },
  { key: 'atkStage', description: '出场瞬间物攻能力等级', type: 'i32' },
  { key: 'defStage', description: '出场瞬间物防能力等级', type: 'i32' },
  { key: 'spkStage', description: '出场瞬间特攻能力等级', type: 'i32' },
  { key: 'spfStage', description: '出场瞬间特防能力等级', type: 'i32' },
  { key: 'spdStage', description: '出场瞬间速度能力等级', type: 'i32' },
  { key: 'accuracyStage', description: '出场瞬间命中能力等级', type: 'i32' },
  { key: 'evasionStage', description: '出场瞬间闪避能力等级', type: 'i32' },
];

export const ARENA_FIELDS = [
  { key: 'round', description: '当前回合', type: 'i32' },
  { key: 'turn', description: '当前轮次', type: 'i32' },
  { key: 'allowItems', description: '本场战斗是否允许使用道具（1 允许，0 禁止）', type: 'i32' },
  { key: 'fightingPets', description: '对战区精灵', type: 'Pet[]' },
  { key: 'pets', description: '全部精灵', type: 'Pet[]' },
  { key: 'appearedRecords', description: '出场记录，按出场顺序保存', type: 'AppearedRecord[]' },
  { key: 'currentTurnRecord', description: '当前轮次的行动记录，尚无记录时为 null', type: 'CurrentTurnRecord', nullable: true },
  { key: 'turnRecords', description: '行动记录，按 round、turn 严格递增', type: 'TurnRecord[]' },
  { key: 'currentMoveRecord', description: '当前单次施放（Move）记录，尚无记录时为 null', type: 'CurrentMoveRecord', nullable: true },
  { key: 'moveRecords', description: '单次施放（Move）记录，按 round、turn、moveIndex 严格递增', type: 'MoveRecord[]' },
  { key: 'eventRecords', description: '结算事件记录；any 暂代其他事件类型', type: '(HurtEvent | any)[]' },
  { key: 'sourceStack', description: '当前触发链的效果来源栈（栈顶为直接触发本次事件的来源）', type: 'EffectSource[]' },
  { key: 'weatherId', description: '当前天气 ID，只支持 = 赋值；weather:20001 表示数字 20001', type: 'number',
    operators: ['='], allowed: [GAME_START_HOOK, SKILL_DEFAULT_HOOK, PET_CHANGE_HOOK] },
  { key: 'end', description: '对局结果（0 未结束，1 阵营1胜，2 阵营2胜，3 平局），只支持 = 赋值', type: 'i32',
    operators: ['='], allowed: petWriteHooks },
  { key: 'nextMovePid', description: '下一个行动精灵 pid（<= 0 表示本回合无剩余可行动精灵），仅 onTurnSelect 支持 = 赋值', type: 'i32',
    operators: ['='], allowed: [TURN_SELECT_HOOK] },
];

export const APPEARED_RECORD_FIELDS = [
  { key: 'round', description: '出场回合', type: 'i32' },
  { key: 'pid', description: '对战精灵标识', type: 'i32' },
];

const writableTurnRecordFields = new Set(['hit', 'combo', 'critical', 'typeRate']);
export const CURRENT_TURN_RECORD_FIELDS = [
  ['round', '回合'], ['turn', '轮次'], ['movePid', '行动方'], ['enemyPid', '目标方'], ['skill', '实际执行的技能', 'skill'],
  ['selectedSkill', '原本选择的技能', 'skill'],
  ['category', '技能类型，使用 skillCategory: 枚举', 'skillCategory'],
  ['attackDamage', '本轮次攻击伤害通道的实际掉血；-1 未判定，>=0 伤害值'],
  ['damage', '本轮次全部通道合计的实际掉血；-1 未判定，>=0 伤害值'],
  ['hit', '命中；-1 未判定，0 false，>=1 true（仅 onSkillDefault 支持 = 赋值）'],
  ['combo', '连击；-1 未判定，>=0 为数量（仅 onSkillDefault 支持 = 赋值）'],
  ['critical', '暴击；-1 未判定，0 false，>=1 true（仅 onSkillDefault 支持 = 赋值）'],
  ['typeRate', '克制系数，百分比（仅 onSkillDefault 支持 = 赋值）'],
  ['angerCost', '本轮次行动实际扣除的怒气值（由系统怒气扣除结算）'],
].map(([key, description, enumType]) => ({
  key, description, type: 'i32',
  ...(enumType ? { enumType } : {}),
  ...(writableTurnRecordFields.has(key) ? { operators: ['='], allowed: [SKILL_DEFAULT_HOOK] } : {}),
}));

export const TURN_RECORD_FIELDS = CURRENT_TURN_RECORD_FIELDS.map(({ operators, allowed, ...field }) => ({
  ...field, description: field.description.replace('（仅 onSkillDefault 支持 = 赋值）', ''),
}));

export const CURRENT_MOVE_RECORD_FIELDS = [
  ['round', '回合'], ['turn', '轮次'], ['moveIndex', '本轮次内第几次行动（从 1 开始）'], ['moveCount', '本轮次计划行动总次数'],
  ['movePid', '行动方'], ['enemyPid', '目标方'], ['skill', '实际执行的技能', 'skill'],
  ['selectedSkill', '原本选择的技能', 'skill'],
  ['category', '技能类型，使用 skillCategory: 枚举', 'skillCategory'],
  ['attackDamage', '本次行动攻击伤害通道的实际掉血；-1 未判定，>=0 伤害值'],
  ['damage', '本次行动全部通道合计的实际掉血；-1 未判定，>=0 伤害值'],
  ['hit', '命中；-1 未判定，0 false，>=1 true（仅 onSkillDefault 支持 = 赋值）'],
  ['combo', '连击；-1 未判定，>=0 为数量（仅 onSkillDefault 支持 = 赋值）'],
  ['critical', '暴击；-1 未判定，0 false，>=1 true（仅 onSkillDefault 支持 = 赋值）'],
  ['typeRate', '克制系数，百分比（仅 onSkillDefault 支持 = 赋值）'],
  ['angerCost', '本次行动实际扣除的怒气值（仅首次行动记录）'],
].map(([key, description, enumType]) => ({
  key, description, type: 'i32',
  ...(enumType ? { enumType } : {}),
  ...(writableTurnRecordFields.has(key) ? { operators: ['='], allowed: [SKILL_DEFAULT_HOOK] } : {}),
}));

export const MOVE_RECORD_FIELDS = CURRENT_MOVE_RECORD_FIELDS.map(({ operators, allowed, ...field }) => ({
  ...field, description: field.description.replace('（仅 onSkillDefault 支持 = 赋值）', ''),
}));

const sourcePid = { key: 'pid', type: 'i32', description: '技能、印记、特性、纹章或道具来源的精灵标识' };
export const EFFECT_SOURCE_TYPES = {
  SkillEffectSource: [
    { key: 'skill', type: 'i32', enumType: 'skill', description: '技能 ID' },
    { ...sourcePid, description: '行动精灵标识' },
  ],
  BuffEffectSource: [
    { key: 'buff', type: 'i32', enumType: 'buff', description: '印记 ID' },
    { ...sourcePid, description: '印记持有者标识' },
  ],
  FeatureEffectSource: [
    { key: 'feature', type: 'i32', enumType: 'feature', description: '特性 ID' },
    { ...sourcePid, description: '特性持有者标识' },
  ],
  TransformEffectSource: [
    { key: 'transform', type: 'i32', enumType: 'transform', description: '变身 ID' },
    { ...sourcePid, description: '变身持有者标识' },
  ],
  EmblemEffectSource: [
    { key: 'emblem', type: 'i32', enumType: 'emblem', description: '纹章 ID' },
    { ...sourcePid, description: '纹章持有者标识' },
  ],
  ItemEffectSource: [
    { key: 'item', type: 'i32', enumType: 'item', description: '道具 ID' },
    { ...sourcePid, description: '道具持有者标识' },
  ],
  WeatherEffectSource: [
    { key: 'weather', type: 'i32', enumType: 'weather', description: '天气 ID' },
  ],
  SystemEffectSource: [
    { key: 'system', type: 'i32', enumType: 'system', description: '系统效果 ID，使用 system: 标记' },
  ],
};
export const EFFECT_SOURCE_FIELDS = [
  ...Object.values(EFFECT_SOURCE_TYPES).map(([field]) => ({ ...field, optional: true })),
  { ...sourcePid, optional: true },
];

export const BUFF_VARS_TYPE = 'BuffVars';
export const SKILL_VARS_TYPE = 'SkillVars';
export const PET_VARS_TYPE = 'PetVars';
export const isBuffVarsType = type => type === BUFF_VARS_TYPE || type === SKILL_VARS_TYPE || type === PET_VARS_TYPE;

const BUFF_RUNTIME_META_DESC = {
  elapse: '是否随回合流逝（0 永久，1 每回合 -1；已按 onBuffChange 结算）',
  polarity: '印记性质（1 增益，-1 减益，0 中性；已按系统默认与 onBuffChange 结算）',
  dispellable: '是否可驱散（1 是，0 否；已按系统默认与 onBuffChange 结算）',
  copyable: '是否可复制（1 是，0 否；已按系统默认与 onBuffChange 结算）',
  shield: '是否为护盾印记（1 是，0 否；已按系统默认与 onBuffChange 结算）',
};
export const BUFF_FIELDS = [
  ...BUFF_CONFIG_FIELDS.map(({ nullable, ...field }) =>
    BUFF_RUNTIME_META_DESC[field.key] ? { ...field, description: BUFF_RUNTIME_META_DESC[field.key] } : field),
  { key: 'vars', description: '运行时自定义变量，随印记生命周期创建与销毁，未写入字段默认 0', type: BUFF_VARS_TYPE },
  ...[
    ['round', '印记剩余回合（非负；<= 0 到期消失，永久印记 elapse = 0 且默认 round = 1）'],
    ['count', '印记个数 / 层数（非负 >= 0，受 maxCount 约束；扣至 <= 0 消失；对应客户端角标）'],
    ['point', '印记点数（如护盾抵挡值、空气值、音波值；不限符号但通常为正，受 maxPoint 约束；扣至 <= 0 消失；对应客户端描述 y）'],
    ['value', '印记数值（如易伤百分比、威力变化 ±y；正负不限，不因 <= 0 消失；对应客户端描述 y）'],
  ].map(([key, description]) => ({
    key, description, type: 'number', operators: ['=', '+=', '-=', '*='], blocked: ['onPetAttr'],
  })),
];

const SKILL_ATTR_RUNTIME_FIELDS = [
  { key: 'category', description: '动态技能类别（skillCategory:*）；读取时触发 onSkillAttr(category)', type: 'i32', enumType: 'skillCategory' },
  { key: 'type1', description: '动态技能属性（petType:*）；读取时触发 onSkillAttr(type1)', type: 'i32', enumType: 'petType' },
  { key: 'enable', description: '技能是否可用（1 可用，0 不可用，如怒气不足或技能被封禁）；读取时触发 onSkillAttr(enable)', type: 'i32' },
  { key: 'power', description: '威力；读取时触发 onSkillAttr(power)', type: 'i32' },
  { key: 'anger', description: '怒气消耗；读取时触发 onSkillAttr(anger)', type: 'i32' },
  { key: 'combo', description: '连击数；读取时触发 onSkillAttr(combo)', type: 'i32' },
  { key: 'guaranteedCombo', description: '附加必中连击次数（普攻未命中时仍保底命中该次数，命中时叠加到总连击数）；读取时触发 onSkillAttr(guaranteedCombo)', type: 'i32' },
  { key: 'moveCount', description: '本轮次行动次数（默认 1，大于 1 时连续执行多次 Move）；读取时触发 onSkillAttr(moveCount)', type: 'i32' },
  { key: 'priority', description: '先制优先级；读取时触发 onSkillAttr(priority)', type: 'i32' },
  { key: 'critical', description: '必暴判定；读取时触发 onSkillAttr(critical)', type: 'i32' },
  { key: 'criticalRate', description: '暴击率；读取时触发 onSkillAttr(criticalRate)', type: 'i32' },
  { key: 'criticalDamageRate', description: '暴击伤害倍率百分比（默认 200）；读取时触发 onSkillAttr(criticalDamageRate)', type: 'i32' },
  { key: 'accuracy', description: '必中判定；读取时触发 onSkillAttr(accuracy)', type: 'i32' },
  { key: 'accuracyRate', description: '命中率；读取时触发 onSkillAttr(accuracyRate)', type: 'i32' },
  { key: 'ignoreShield', description: '是否无视护盾；读取时触发 onSkillAttr(ignoreShield)', type: 'i32' },
  { key: 'typeRate', description: '属性克制百分比（默认按属性克制表计算）；读取时触发 onSkillAttr(typeRate)', type: 'i32' },
  { key: 'selfAtkStage', description: '结算所见自身物攻等级；读取时触发 onSkillAttr(selfAtkStage)', type: 'i32' },
  { key: 'selfSpkStage', description: '结算所见自身特攻等级；读取时触发 onSkillAttr(selfSpkStage)', type: 'i32' },
  { key: 'oppoDefStage', description: '结算所见对手物防等级；读取时触发 onSkillAttr(oppoDefStage)', type: 'i32' },
  { key: 'oppoSpfStage', description: '结算所见对手特防等级；读取时触发 onSkillAttr(oppoSpfStage)', type: 'i32' },
  { key: 'oppoEvasionRate', description: '本次技能视角下的对手闪避率百分比（默认 oppo.evasionRate）；读取时触发 onSkillAttr(oppoEvasionRate)', type: 'i32' },
  { key: 'attackMode', description: '攻防选取模式（0 默认按技能类别，1 无视类型取自身最高攻打对手最低防）；读取时触发 onSkillAttr(attackMode)', type: 'i32' },
];
const skillAttrKeys = new Set(SKILL_ATTR_RUNTIME_FIELDS.map(field => field.key));
export const SKILL_FIELDS = [
  ...SKILL_CONFIG_FIELDS.filter(field => !skillAttrKeys.has(field.key)),
  ...SKILL_ATTR_RUNTIME_FIELDS,
];

export const SKILL_METHOD = {
  key: 'skill', code: 'skill', type: 'Skill',
  description: '读取技能状态；skillId 为数值，skill: 前缀用于标识技能',
  signature: 'skill(skillId: i32)',
  params: [{ key: 'skillId', type: 'skill', options: [] }],
};

export const PET_BUFF_MUTATIONS = [
  ['attachBuff', 'i32', '施加印记（count/point 叠加时返回实际增量，其余成功返回 1，被拦截返回 0）'],
  ['consumeBuff', 'i32', '消耗印记个数/层数或点数，返回实际消耗量'],
  ['removeBuff', 'void', '移除印记'],
].map(([key, type, description]) => {
  const namedParams = BUFF_NAMED_OPTIONS[key];
  const optionType = name => name.endsWith('Op') ? 'BuffMergeOp' : 'i32';
  const optionDecl = name => name === 'sideEffect' ? 'sideEffect: i32 = 0' : `${name}?: ${optionType(name)}`;
  const options = namedParams ? ', *, ' + namedParams.map(optionDecl).join(', ') : '';
  return {
    key, description, type, mutates: true, blocked: ['onPetAttr'],
    ...(namedParams ? { namedParams } : {}),
    signature: `${key}(buffId: i32${options}): ${type}`,
    params: [{ key: 'buffId', type: 'buff', options: [] }],
  };
});

export const CHANGE_STATE_METHOD = {
  key: 'changeState', code: 'changeState', type: 'i32', mutates: true, blocked: ['onPetAttr'],
  namedParams: CHANGE_STATE_NAMED_OPTIONS,
  positionalCount: 3,
  description: '修改精灵状态（走完整 onStateChange 管线，支持传 sideEffect / transferred），返回实际变化量 after - before',
  signature: 'changeState(attr: StateAttr, op: StateOp, amount: i32, *, sideEffect: i32 = 0, transferred: i32 = 0): i32',
  params: [
    { key: 'attr', label: '状态属性', type: 'enum', options: [
      { key: 'hp', label: '体力' },
      { key: 'anger', label: '怒气' },
      { key: 'mhp', label: '最大体力' },
      { key: 'alive', label: '存活' },
      { key: 'atk', label: '物攻等级' },
      { key: 'def', label: '物防等级' },
      { key: 'spk', label: '特攻等级' },
      { key: 'spf', label: '特防等级' },
      { key: 'spd', label: '速度等级' },
      { key: 'hit', label: '命中等级' },
      { key: 'eva', label: '闪避等级' },
    ] },
    { key: 'op', label: '操作', type: 'enum', options: [
      { key: 'add', label: '增加' },
      { key: 'sub', label: '减少' },
      { key: 'set', label: '设为' },
    ] },
    { key: 'amount', label: '数值', type: 'default', options: [] },
  ],
};

export const TRANSFORM_METHOD = {
  key: 'transform', code: 'transform', type: 'void', mutates: true, blocked: ['onPetAttr'],
  namedParams: TRANSFORM_NAMED_OPTIONS,
  positionalCount: 1,
  description: '战斗内变身/切换形态（更新形态 ID、属性、种族值、技能与特性，并触发 onPetChange(in, transform)）',
  signature: 'transform(monsterId: i32, *, keepSkills: i32 = 0, keepFeature: i32 = 0, keepEmblems: i32 = 1, keepHpMode: i32 = 0, keepStages: i32 = 1, keepBuffs: i32 = 1, keepTransform: i32 = 1): void',
  params: [{ key: 'monsterId', label: '目标形态 ID', type: 'default', options: [] }],
};

export const ITEM_FIELDS = [
  ...ITEM_CONFIG_FIELDS,
  { key: 'count', description: '道具数量', type: 'i32', operators: ['=', '+=', '-='], blocked: ['onPetAttr'] },
];

export const ITEM_METHOD = {
  key: 'item', code: 'item', type: 'Item',
  description: '读取携带道具状态；itemId 为数值，item: 前缀用于标识道具',
  signature: 'item(itemId: i32)',
  params: [{ key: 'itemId', type: 'item', options: [] }],
};

export const BAG_ITEM_COUNT_METHOD = {
  key: 'bagItemCount', code: 'bagItemCount', type: 'i32',
  description: '查询所属队伍战斗背包中指定道具的剩余数量；itemId 为数值，item: 前缀用于标识道具',
  signature: 'bagItemCount(itemId: i32): i32',
  params: [{ key: 'itemId', type: 'item', options: [] }],
};

export const HAS_EMBLEM_METHOD = {
  key: 'hasEmblem', code: 'hasEmblem', type: 'boolean',
  description: '判断是否佩戴指定纹章；emblemId 为数值，emblem: 前缀用于标识纹章',
  signature: 'hasEmblem(emblemId: i32): boolean',
  params: [{ key: 'emblemId', type: 'emblem', options: [] }],
};

export const BUFF_METHOD = {
  key: 'buff', code: 'buff', type: 'Buff',
  description: '读取印记状态；buffId 为数值，buff: 前缀用于标识印记',
  signature: 'buff(buffId: i32)',
  params: [{ key: 'buffId', type: 'buff', options: [] }],
};

export const HAS_BUFF_METHOD = {
  key: 'hasBuff', code: 'hasBuff', type: 'boolean',
  description: '判断是否持有指定印记；buffId 为数值，buff: 前缀用于标识印记',
  signature: 'hasBuff(buffId: i32): boolean',
  params: [{ key: 'buffId', type: 'buff', options: [] }],
};

export const HURT_EVENT_FIELDS = [
  { key: 'targetPid', type: 'i32', description: '目标' },
  { key: 'sourcePid', type: 'i32', description: '来源' },
  { key: 'sourceBuffId', type: 'i32', optional: true, enumType: 'buff', description: '直接造成此伤害的印记 ID，没有直接来源印记时省略' },
  { key: 'channel', type: 'DamageChannel', enumType: 'damageChannel', description: '伤害通道' },
  { key: 'category', type: 'i32', enumType: 'hurtCategory', description: '伤害类别；' + HURT_CATEGORIES.map(item => item.key + ' ' + item.name).join('、') },
  { key: 'petTypes', type: 'i32[]', optional: true, description: '伤害属性，可选；元素与 petType 属性常量相同' },
  { key: 'critical', type: 'i32', optional: true, description: '本次伤害的暴击判定，正值为暴击，默认 0' },
  { key: 'damage', type: 'i32', description: '最终实际掉血量，只读' },
  { key: 'blocked', type: 'i32', description: '拦截阶段总计抵挡/吸收的伤害量，只读' },
  { key: 'shieldBlocked', type: 'i32', description: '护盾阶段抵扣的伤害量，只读' },
];

const eventSkillContextFields = [
  { key: 'id', description: '当前技能 ID，skill:10761 表示数字 10761', type: 'number', enumType: 'skill' },
  { key: 'category', type: 'number', enumType: 'skillCategory',
    description: '当前技能类别；' + SKILL_CATEGORIES.map(item => item.key + ' ' + item.name).join('、') },
  { key: 'petType', description: '当前技能属性，使用 petType: 标记', type: 'number', enumType: 'petType' },
  { key: 'ultimate', description: '是否为必杀或合体必杀，根据技能类别 80、81 得出', type: 'number' },
  { key: 'tags', description: '当前技能静态标签列表', type: 'string[]' },
  HAS_TAG_METHOD,
];
const skillContextFields = [
  ...eventSkillContextFields,
  { key: 'vars', description: '运行时自定义变量，随对战内该技能实例保存，未写入字段默认 0', type: SKILL_VARS_TYPE },
];

export const VARIABLE_TYPES = {
  Pet: [...PET_FIELDS, SKILL_METHOD, BUFF_METHOD, HAS_BUFF_METHOD, ITEM_METHOD, BAG_ITEM_COUNT_METHOD, HAS_EMBLEM_METHOD, ...PET_BUFF_MUTATIONS, CHANGE_STATE_METHOD, TRANSFORM_METHOD], PetStat: PET_STAT_FIELDS, PetInit: PET_INIT_FIELDS, PetEntry: PET_ENTRY_FIELDS,
  Skill: SKILL_FIELDS, Buff: BUFF_FIELDS, Item: ITEM_FIELDS, Arena: ARENA_FIELDS,
  AppearedRecord: APPEARED_RECORD_FIELDS, TurnRecord: TURN_RECORD_FIELDS, CurrentTurnRecord: CURRENT_TURN_RECORD_FIELDS, MoveRecord: MOVE_RECORD_FIELDS, CurrentMoveRecord: CURRENT_MOVE_RECORD_FIELDS, EffectSource: EFFECT_SOURCE_FIELDS,
  ...EFFECT_SOURCE_TYPES,
  HurtEvent: HURT_EVENT_FIELDS,
  BuffContext: [{ key: 'id', type: 'number', enumType: 'buff', description: '当前印记 ID，使用 buff: 标记' },
    { key: 'source', type: 'Pet', description: '本印记的施加者' },
    ...BUFF_FIELDS.filter(field => field.key !== 'id').map(({ operators, allowed, blocked, ...field }) => field)],
  ...EXTRA_EVENT_TYPES,
  ActionContext: [...EXTRA_EVENT_TYPES.ActionContext, HAS_TAG_METHOD],
  ...CONFIG_TYPES,
  SkillContext: skillContextFields, EventSkillContext: eventSkillContextFields,
};

export const variableFields = type => VARIABLE_TYPES[type] || [];

/** 技能词条与技能的自定义效果具有当前技能上下文；扩展函数实现不具有该上下文。 */
export const hasSkillContext = ({ effectKind, object, hookless = false } = {}) =>
  !hookless && (object?.kind || effectKind) === 'skill';
