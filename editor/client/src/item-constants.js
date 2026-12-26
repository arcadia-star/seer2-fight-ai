/** 战斗道具分类：2 体力药剂，3 怒气药剂，4 复活药剂。itemCategory: 前缀只标识枚举种类。 */
export const ITEM_CATEGORIES = Object.freeze([
  [2, '体力药剂'],
  [3, '怒气药剂'],
  [4, '复活药剂'],
].map(([id, name]) => Object.freeze({ key: `itemCategory:${id}`, name })));
