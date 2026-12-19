/** 原样读取 SkillConfig 的 Move.Category，skillCategory: 前缀只标识枚举种类。 */
export const SKILL_CATEGORIES = Object.freeze([
  ['1', '物理'], ['2', '特殊'], ['4', '属性'], ['80', '必杀'], ['81', '合体'],
].map(([id, name]) => Object.freeze({ key: `skillCategory:${id}`, name })));
