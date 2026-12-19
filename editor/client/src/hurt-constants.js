/** 前缀仅标识枚举种类，实际值均为对应数字。 */
export const HURT_CATEGORIES = Object.freeze([
  ['1', '物理'], ['2', '特殊'], ['3', '必杀'], ['11', '属性'],
  ['21', '固定'], ['22', '百分比'], ['23', '真实'], ['24', '不良'], ['25', '自损'], ['26', '印记'],
].map(([id, name]) => Object.freeze({ key: `hurtCategory:${id}`, name })));

// Existing configuration code is migrated separately; this alias is not a selectable constant.
export const LEGACY_HURT_CATEGORIES = Object.freeze([
  Object.freeze({ key: 'hurtCategory:4', name: '属性' }),
]);

export const DAMAGE_CHANNELS = Object.freeze([
  ['attack', '攻击伤害'],
  ['fixed', '固定伤害'],
  ['percent', '百分比伤害'],
  ['pure', '真实伤害'],
  ['buff', '印记伤害'],
  ['recoil', '自损伤害'],
  ['reflect', '反弹伤害'],
].map(([key, name]) => Object.freeze({ key, name })));
