import { HURT_CATEGORIES } from './hurt-constants.js';
import { ITEM_CATEGORIES } from './item-constants.js';
import { SKILL_CATEGORIES } from './skill-constants.js';

export const BUFF_MERGE_OPS = Object.freeze(['set', 'add', 'nlt']);

export const BUFF_CONFIG_FIELDS = [
  { key: 'id', description: '印记 ID，使用 buff: 标记', type: 'i32', enumType: 'buff' },
  { key: 'name', description: '印记名称', type: 'string' },
  { key: 'elapse', description: '是否随回合流逝（0 永久，1 每回合 -1）', type: 'i32' },
  { key: 'defaultRound', description: '默认持续回合数（省略 round 施加时使用；永久印记通常为 1）', type: 'i32' },
  { key: 'maxCount', description: '默认最大个数 / 层数上限（0 表示无上限）', type: 'i32' },
  { key: 'maxPoint', description: '默认最大点数上限（0 表示无上限）', type: 'i32' },
  { key: 'roundMerge', description: '重复施加时回合默认合并方式（set 覆盖 / add 叠加 / nlt 取较大），默认 set', type: 'BuffMergeOp' },
  { key: 'countMerge', description: '重复施加时个数 / 层数默认合并方式（set 覆盖 / add 叠加 / nlt 取较大），默认 add', type: 'BuffMergeOp' },
  { key: 'pointMerge', description: '重复施加时点数默认合并方式（set 覆盖 / add 叠加 / nlt 取较大），默认 add', type: 'BuffMergeOp' },
  { key: 'valueMerge', description: '重复施加时数值默认合并方式（set 覆盖 / add 叠加 / nlt 取较大），默认 set', type: 'BuffMergeOp' },
  { key: 'polarity', description: '印记性质覆盖（null 系统默认，1 增益，-1 减益，0 中性）', type: 'i32', nullable: true },
  { key: 'dispellable', description: '是否可驱散覆盖（null 系统默认，1 是，0 否）', type: 'i32', nullable: true },
  { key: 'copyable', description: '是否可复制覆盖（null 系统默认，1 是，0 否）', type: 'i32', nullable: true },
  { key: 'shield', description: '是否护盾覆盖（null 系统默认，1 是，0 否；ID 4000~4999 默认为 1）', type: 'i32', nullable: true },
];

export const HAS_TAG_METHOD = {
  key: 'hasTag', code: 'hasTag', type: 'boolean',
  description: '判断技能是否包含指定静态标签（如 weakPoint、statusOppo、statusSelf、fist 等）',
  signature: 'hasTag(tag: string): boolean',
  params: [{ key: 'tag', type: 'default', options: [] }],
};

export const SKILL_CONFIG_FIELDS = [
  { key: 'id', description: '技能 ID，使用 skill: 标记', type: 'i32', enumType: 'skill' },
  { key: 'name', description: '技能名称', type: 'string' },
  { key: 'category', description: '技能类别；' + SKILL_CATEGORIES.map(item => item.key + ' ' + item.name).join('、'), type: 'i32', enumType: 'skillCategory' },
  { key: 'type1', description: '技能属性，使用 petType: 标记', type: 'i32', enumType: 'petType' },
  { key: 'power', description: '基础威力', type: 'i32' },
  { key: 'anger', description: '基础怒气消耗', type: 'i32' },
  { key: 'combo', description: '基础连击数', type: 'i32' },
  { key: 'accuracy', description: '基础命中率', type: 'i32' },
  { key: 'critical', description: '基础暴击率', type: 'i32' },
  { key: 'priority', description: '基础先制优先级', type: 'i32' },
  { key: 'tags', description: '技能静态标签列表', type: 'string[]' },
  HAS_TAG_METHOD,
];

export const MONSTER_CONFIG_FIELDS = [
  { key: 'id', description: '精灵形态配置 ID', type: 'i32' },
  { key: 'name', description: '精灵名称', type: 'string' },
  { key: 'numbersId', description: '精灵图鉴/族群编号（同进化链共享，0 表示未配置）', type: 'i32' },
  { key: 'starLv', description: '精灵星级（1~6，0 表示未配置）', type: 'i32' },
  { key: 'evolveFrom', description: '进化自（前向进化形态 ID，0 表示初始形态）', type: 'i32' },
  { key: 'type1', description: '主属性，使用 petType: 标记', type: 'i32', enumType: 'petType' },
  { key: 'type2', description: '副属性，使用 petType: 标记', type: 'i32', enumType: 'petType' },
  { key: 'hp', description: '体力种族值', type: 'i32' },
  { key: 'atk', description: '物攻种族值', type: 'i32' },
  { key: 'def', description: '物防种族值', type: 'i32' },
  { key: 'spk', description: '特攻种族值', type: 'i32' },
  { key: 'spf', description: '特防种族值', type: 'i32' },
  { key: 'spd', description: '速度种族值', type: 'i32' },
  { key: 'height', description: '身高', type: 'i32' },
  { key: 'weight', description: '体重', type: 'i32' },
  { key: 'moveIds', description: '可学技能 ID 列表', type: 'i32[]' },
];

export const CHARACTER_CONFIG_FIELDS = [
  { key: 'id', description: '性格配置 ID', type: 'i32' },
  { key: 'name', description: '性格名称', type: 'string' },
  { key: 'hp', description: '体力性格修正百分比（默认 100）', type: 'i32' },
  { key: 'atk', description: '物攻性格修正百分比（默认 100）', type: 'i32' },
  { key: 'def', description: '物防性格修正百分比（默认 100）', type: 'i32' },
  { key: 'spk', description: '特攻性格修正百分比（默认 100）', type: 'i32' },
  { key: 'spf', description: '特防性格修正百分比（默认 100）', type: 'i32' },
  { key: 'spd', description: '速度性格修正百分比（默认 100）', type: 'i32' },
];

export const ITEM_CONFIG_FIELDS = [
  { key: 'id', description: '道具 ID，使用 item: 标记', type: 'i32', enumType: 'item' },
  { key: 'name', description: '道具名称', type: 'string' },
  { key: 'category', description: '道具类别；' + ITEM_CATEGORIES.map(item => item.key + ' ' + item.name).join('、'), type: 'i32', enumType: 'itemCategory' },
  { key: 'value', description: '药剂数值：体力/怒气恢复量，或复活体力百分比（50/100）', type: 'i32' },
  { key: 'scope', description: '作用范围：0 单体目标，1 全队阵亡目标', type: 'i32' },
];

export const CONFIG_METHODS = [
  {
    key: 'buff', code: 'buff', type: 'BuffConfig',
    description: '按印记 ID 查询静态配置',
    signature: 'buff(buffId: i32): BuffConfig',
    params: [{ key: 'buffId', type: 'buff', options: [] }],
  },
  {
    key: 'skill', code: 'skill', type: 'SkillConfig',
    description: '按技能 ID 查询静态配置',
    signature: 'skill(skillId: i32): SkillConfig',
    params: [{ key: 'skillId', type: 'skill', options: [] }],
  },
  {
    key: 'monster', code: 'monster', type: 'MonsterConfig',
    description: '按精灵形态配置 ID 查询静态配置',
    signature: 'monster(monsterId: i32): MonsterConfig',
    params: [{ key: 'monsterId', type: 'default', options: [] }],
  },
  {
    key: 'character', code: 'character', type: 'CharacterConfig',
    description: '按性格配置 ID 查询静态配置',
    signature: 'character(characterId: i32): CharacterConfig',
    params: [{ key: 'characterId', type: 'default', options: [] }],
  },
  {
    key: 'item', code: 'item', type: 'ItemConfig',
    description: '按道具 ID 查询静态配置',
    signature: 'item(itemId: i32): ItemConfig',
    params: [{ key: 'itemId', type: 'item', options: [] }],
  },
  {
    key: 'typeRate', code: 'typeRate', type: 'i32',
    description: '按攻击属性与防御属性查询属性克制百分比（默认 100）',
    signature: 'typeRate(atkType: i32, defType: i32): i32',
    params: [{ key: 'atkType', type: 'petType', options: [] }, { key: 'defType', type: 'petType', options: [] }],
  },
];

export const CONFIG_FIELDS = [
  { key: 'buffs', description: '全部印记静态配置列表', type: 'BuffConfig[]' },
  { key: 'skills', description: '全部技能静态配置列表', type: 'SkillConfig[]' },
  { key: 'monsters', description: '全部精灵形态静态配置列表', type: 'MonsterConfig[]' },
  { key: 'characters', description: '全部性格静态配置列表', type: 'CharacterConfig[]' },
  { key: 'items', description: '全部道具静态配置列表', type: 'ItemConfig[]' },
  ...CONFIG_METHODS,
];

export const CONFIG_TYPES = {
  Config: CONFIG_FIELDS,
  BuffConfig: BUFF_CONFIG_FIELDS,
  SkillConfig: SKILL_CONFIG_FIELDS,
  MonsterConfig: MONSTER_CONFIG_FIELDS,
  CharacterConfig: CHARACTER_CONFIG_FIELDS,
  ItemConfig: ITEM_CONFIG_FIELDS,
};

const renderFields = fields => fields
  .map(({ key, description, type, optional, nullable, params, signature }) =>
    params && signature
      ? `    readonly ${signature}; // ${description}`
      : `    readonly ${key}${optional ? '?' : ''}: ${type.replace(/\bnumber\b/g, 'i32')}${nullable ? ' | null' : ''}; // ${description}`)
  .join('\n');

const renderNonMethodFields = fields => renderFields(fields.filter(field => !field.params));

export const CONFIG_TS = `// 全局只读静态配置，与单场战斗的动态状态 arena 分离
// 所有字段与查询方法均为只读，跨战斗共享同一份配置数据
// 伤害类别参考：${HURT_CATEGORIES.map(item => item.key + ' ' + item.name).join('、')}

export type BuffMergeOp = 'set' | 'add' | 'nlt';

export interface BuffConfig {
${renderFields(BUFF_CONFIG_FIELDS)}
}

export interface SkillConfig {
${renderFields(SKILL_CONFIG_FIELDS)}
}

export interface MonsterConfig {
${renderFields(MONSTER_CONFIG_FIELDS)}
}

export interface CharacterConfig {
${renderFields(CHARACTER_CONFIG_FIELDS)}
}

export interface ItemConfig {
${renderFields(ITEM_CONFIG_FIELDS)}
}

export interface Config {
${renderNonMethodFields(CONFIG_FIELDS)}

${CONFIG_METHODS.map(method => `    readonly ${method.signature}; // ${method.description}`).join('\n')}
}

declare const config: Config; // 全局只读静态配置`;
