export const PET_TYPE_MAP = Object.freeze({
  1: '普通', 2: '草', 3: '水', 4: '火', 5: '风',
  6: '虫', 7: '飞行', 8: '电', 9: '地面', 10: '冰',
  11: '超能', 12: '光', 13: '暗影', 14: '战斗', 15: '龙',
  16: '沙漠', 17: '神秘', 18: '特质', 19: '精灵王',
  20: '上古', 21: '圣灵', 22: '神迹', 23: '神盾',
});

export const PET_TYPE_COLORS = Object.freeze({
  1: '#9ca3af', 2: '#22c55e', 3: '#38bdf8', 4: '#f97316', 5: '#34d399',
  6: '#84cc16', 7: '#60a5fa', 8: '#facc15', 9: '#d97706', 10: '#67e8f9',
  11: '#ec4899', 12: '#fde047', 13: '#8b5cf6', 14: '#ef4444', 15: '#6366f1',
  16: '#eab308', 17: '#a855f7', 18: '#14b8a6', 19: '#f59e0b',
  20: '#fb7185', 21: '#f472b6',
});

export const SKILL_CATEGORY_MAP = Object.freeze({
  1: '物理',
  2: '特殊',
  4: '属性',
  80: '必杀',
  81: '合体',
});

export const HURT_CATEGORY_MAP = Object.freeze({
  1: '物理', 2: '特殊', 3: '必杀', 11: '属性',
  21: '固定', 22: '百分比', 23: '真实', 24: '不良', 25: '自损', 26: '印记',
});

export const PET_ATTR_META = Object.freeze([
  { key: 'atk', label: '物攻', stageKey: 'atkStage' },
  { key: 'def', label: '物防', stageKey: 'defStage' },
  { key: 'spk', label: '特攻', stageKey: 'spkStage' },
  { key: 'spf', label: '特防', stageKey: 'spfStage' },
  { key: 'spd', label: '速度', stageKey: 'spdStage' },
  { key: 'evasionRate', label: '闪避率', suffix: '%', stageKey: 'evasionStage' },
  { key: 'level', label: '等级' },
  { key: 'height', label: '身高' },
  { key: 'weight', label: '体重' },
  { key: 'sex', label: '性别' },
  { key: 'type1', label: '主属性' },
  { key: 'type2', label: '副属性' },
  { key: 'canSwitch', label: '主动换场' },
]);

export const SKILL_ATTR_META = Object.freeze([
  { key: 'category', label: '类别' },
  { key: 'type1', label: '属性' },
  { key: 'enable', label: '可用' },
  { key: 'power', label: '威力' },
  { key: 'anger', label: '怒气' },
  { key: 'priority', label: '先制' },
  { key: 'combo', label: '连击' },
  { key: 'moveCount', label: '行动次数' },
  { key: 'accuracyRate', label: '命中率', suffix: '%' },
  { key: 'accuracy', label: '必中' },
  { key: 'criticalRate', label: '暴击率', suffix: '%' },
  { key: 'critical', label: '必暴' },
  { key: 'ignoreShield', label: '无视护盾' },
  { key: 'typeRate', label: '克制系数', suffix: '%' },
  { key: 'oppoDefStage', label: '对手物防级' },
  { key: 'oppoSpfStage', label: '对手特防级' },
]);

export const STAGE_FIELDS = Object.freeze({
  atk: 'atkStage',
  def: 'defStage',
  spk: 'spkStage',
  spf: 'spfStage',
  spd: 'spdStage',
  hit: 'accuracyStage',
  eva: 'evasionStage',
});

export const DAMAGE_STAGES = Object.freeze([
  'calculate',
  'split',
  'immune',
  'nullify',
  'absorb',
  'shield',
  'survive',
  'apply',
  'after',
]);

export const SOURCE_KIND_LABELS = Object.freeze({
  system: '系统',
  skill: '技能',
  buff: '印记',
  emblem: '纹章',
  feature: '特性',
  item: '道具',
  weather: '天气',
});

export function formatModifierValue(mod) {
  const valStr = mod.isLazy && !mod.settled ? '?' : String(mod.value ?? 0);
  switch (mod.op) {
    case 'add': return `add ${valStr}`;
    case 'sub': return `sub ${valStr}`;
    case 'set': return `set ${valStr}`;
    case 'mul': return `mul ${valStr}`;
    case 'nlt': return `nlt ${valStr}`;
    case 'ngt': return `ngt ${valStr}`;
    case 'final': return `final ${valStr}`;
    case 'addPct': return `addPct ${valStr}%`;
    case 'subPct': return `subPct ${valStr}%`;
    default: return `${mod.op} ${valStr}`;
  }
}

export function petTypeName(id) {
  return PET_TYPE_MAP[id] || `属性${id}`;
}

export function skillCategoryName(id) {
  return SKILL_CATEGORY_MAP[id] || `类型${id}`;
}
