/**
 * static-store.js —— 静态数值配置的独立状态与本地持久化（与 DSL 配置 demo.json 完全隔离）
 *
 * 对应独立文件：client/data/static-config.json
 * 本地存储键：seer2-static-config-v1
 */

import { produce } from './produce.js';
import { hasIndexedDb, idbDelete, idbGet, idbSet } from './idb-store.js';

const STORAGE_KEY = 'seer2-static-config-v1';
const IDB_STATIC_KEY = 'static-config';

const int = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

const str = (v, fallback = '') => (v === undefined || v === null ? fallback : String(v));

export const STATIC_COLLECTIONS = [
  { key: 'monsters', label: '精灵形态', singular: '精灵形态' },
  { key: 'skills', label: '技能数值', singular: '技能数值' },
  { key: 'buffs', label: '印记属性', singular: '印记属性' },
  { key: 'characters', label: '性格', singular: '性格' },
  { key: 'items', label: '道具', singular: '道具' },
  { key: 'typeRates', label: '属性克制', singular: '属性克制' },
];

const MERGE_OPS = new Set(['set', 'add', 'nlt']);
const mergeOp = (v, fallback) => (MERGE_OPS.has(v) ? v : fallback);
const nullableEnum = (v, allowed) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && allowed.includes(n) ? n : null;
};

export const STATIC_CONFIG_SCHEMA_TS = `// static-config.json —— 与 DSL 配置（demo.json）完全独立的静态数值配置文件

export type BuffMergeOp = 'set' | 'add' | 'nlt';

export interface StaticMonster {
  id: number;
  name: string;
  numbersId?: number;
  starLv?: number;
  evolveFrom: number;
  type1: number;
  type2: number;
  hp: number;
  atk: number;
  def: number;
  spk: number;
  spf: number;
  spd: number;
  height: number;
  weight: number;
  moveIds: number[];
}

export interface StaticSkill {
  id: number;
  name: string;
  category: number;
  type1: number;
  power: number;
  anger: number;
  combo: number;
  accuracy: number;
  critical: number;
  priority: number;
  tags?: string[];
}

export interface StaticBuff {
  id: number;
  name: string;
  elapse: number;
  defaultRound: number;
  maxCount: number;
  maxPoint: number;
  roundMerge: BuffMergeOp;
  countMerge: BuffMergeOp;
  pointMerge: BuffMergeOp;
  valueMerge: BuffMergeOp;
  polarity?: number | null; // null/省略表示系统默认；1 增益，-1 减益，0 中性
  dispellable?: number | null; // null/省略表示系统默认；1 是，0 否
  copyable?: number | null; // null/省略表示系统默认；1 是，0 否
  shield?: number | null; // null/省略表示系统默认；1 是，0 否（ID 4000~4999 默认为 1）
}

export interface StaticCharacter {
  id: number;
  name: string;
  hp: number;
  atk: number;
  def: number;
  spk: number;
  spf: number;
  spd: number;
}

export interface StaticItem {
  id: number;
  name: string;
  category?: number; // 2 体力药剂，3 怒气药剂，4 复活药剂
  value?: number; // 体力/怒气恢复量，或复活体力百分比（50/100）
  scope?: number; // 0 单体目标，1 全队阵亡目标
}

export interface StaticTypeRate {
  atkType: number;
  defType: number;
  rate: number; // 克制百分比（未配置默认为 100）
}

export interface StaticConfigFile {
  fileType: 'static-config';
  version: number;
  monsters: StaticMonster[];
  skills: StaticSkill[];
  buffs: StaticBuff[];
  characters: StaticCharacter[];
  items: StaticItem[];
  typeRates: StaticTypeRate[];
}`;

export function createEmptyStaticConfig() {
  return normalizeStaticConfig();
}

export function normalizeStaticConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const byId = (a, b) => a.id - b.id;

  const monsters = (Array.isArray(src.monsters) ? src.monsters : []).map((m) => {
    const id = int(m?.id, 0);
    const rawFrom = int(m?.evolveFrom, 0);
    const moveIds = [];
    const seenMoves = new Set();
    if (Array.isArray(m?.moveIds)) {
      for (const x of m.moveIds) {
        const sid = int(x, 0);
        if (sid > 0 && !seenMoves.has(sid)) {
          seenMoves.add(sid);
          moveIds.push(sid);
        }
      }
    }
    const row = {
      id,
      name: str(m?.name ?? m?.defName, ''),
      evolveFrom: rawFrom > 0 && rawFrom < id ? rawFrom : 0,
      type1: int(m?.type1 ?? m?.type, 1),
      type2: int(m?.type2, 0),
      hp: int(m?.hp, 100),
      atk: int(m?.atk, 100),
      def: int(m?.def, 100),
      spk: int(m?.spk, 100),
      spf: int(m?.spf, 100),
      spd: int(m?.spd, 100),
      height: int(m?.height, 50),
      weight: int(m?.weight, 20),
      moveIds,
    };
    const numbersId = int(m?.numbersId, 0);
    if (numbersId > 0) row.numbersId = numbersId;
    const starLv = int(m?.starLv, 0);
    if (starLv > 0) row.starLv = starLv;
    return row;
  }).filter((m) => m.id > 0).sort(byId);

  const skills = (Array.isArray(src.skills) ? src.skills : []).map((s) => {
    const row = {
      id: int(s?.id, 0),
      name: str(s?.name, ''),
      category: int(s?.category, 1),
      type1: int(s?.type1 ?? s?.petType ?? s?.type, 1),
      power: int(s?.power, 0),
      anger: int(s?.anger, 0),
      combo: int(s?.combo, 1),
      accuracy: int(s?.accuracy, 100),
      critical: int(s?.critical, 5),
      priority: int(s?.priority, 0),
    };
    if (Array.isArray(s?.tags)) {
      const tags = [];
      const seenTags = new Set();
      for (const rawTag of s.tags) {
        const tag = str(rawTag, '').trim();
        if (tag && !seenTags.has(tag)) {
          seenTags.add(tag);
          tags.push(tag);
        }
      }
      if (tags.length > 0) row.tags = tags;
    }
    return row;
  }).filter((s) => s.id > 0).sort(byId);

  const buffs = (Array.isArray(src.buffs) ? src.buffs : []).map((b) => {
    const elapse = int(b?.elapse, 1) ? 1 : 0;
    const polarity = nullableEnum(b?.polarity, [-1, 0, 1]);
    const dispellable = nullableEnum(b?.dispellable, [0, 1]);
    const copyable = nullableEnum(b?.copyable, [0, 1]);
    const shield = nullableEnum(b?.shield, [0, 1]);
    const row = {
      id: int(b?.id, 0),
      name: str(b?.name, ''),
      elapse,
      defaultRound: elapse ? int(b?.defaultRound, 3) : 1,
      maxCount: int(b?.maxCount, 0),
      maxPoint: int(b?.maxPoint, 0),
      roundMerge: mergeOp(b?.roundMerge, 'set'),
      countMerge: mergeOp(b?.countMerge, 'add'),
      pointMerge: mergeOp(b?.pointMerge, 'add'),
      valueMerge: mergeOp(b?.valueMerge, 'set'),
    };
    if (polarity !== null) row.polarity = polarity;
    if (dispellable !== null) row.dispellable = dispellable;
    if (copyable !== null) row.copyable = copyable;
    if (shield !== null) row.shield = shield;
    return row;
  }).filter((b) => b.id > 0).sort(byId);

  const characters = (Array.isArray(src.characters) ? src.characters : []).map((c) => ({
    id: int(c?.id, 0),
    name: str(c?.name, ''),
    hp: int(c?.hp, 100),
    atk: int(c?.atk, 100),
    def: int(c?.def, 100),
    spk: int(c?.spk, 100),
    spf: int(c?.spf, 100),
    spd: int(c?.spd, 100),
  })).filter((c) => c.id > 0).sort(byId);

  const items = (Array.isArray(src.items) ? src.items : []).map((it) => {
    const row = {
      id: int(it?.id, 0),
      name: str(it?.name, ''),
    };
    const category = int(it?.category, 0);
    if (category > 0) row.category = category;
    const value = int(it?.value, 0);
    if (value > 0) row.value = value;
    const scope = int(it?.scope, 0);
    if (scope > 0) row.scope = scope;
    return row;
  }).filter((it) => it.id > 0).sort(byId);

  const seenRates = new Set();
  const typeRates = [];
  for (const r of Array.isArray(src.typeRates) ? src.typeRates : []) {
    const atkType = int(r?.atkType, 0);
    const defType = int(r?.defType, 0);
    const key = `${atkType}:${defType}`;
    if (atkType <= 0 || defType <= 0 || seenRates.has(key)) continue;
    seenRates.add(key);
    typeRates.push({ atkType, defType, rate: int(r?.rate, 100) });
  }
  typeRates.sort((a, b) => (a.atkType - b.atkType) || (a.defType - b.defType));

  return { fileType: 'static-config', version: 1, monsters, skills, buffs, characters, items, typeRates };
}

const numericFields = {
  monsters: ['type1', 'type2', 'hp', 'atk', 'def', 'spk', 'spf', 'spd', 'height', 'weight'],
  skills: ['category', 'type1', 'power', 'anger', 'combo', 'accuracy', 'critical', 'priority'],
  buffs: ['elapse', 'defaultRound', 'maxCount'],
  characters: ['hp', 'atk', 'def', 'spk', 'spf', 'spd'],
  items: [],
  typeRates: ['rate'],
};
const optionalNumericFields = {
  monsters: ['evolveFrom', 'numbersId', 'starLv'],
  buffs: ['maxPoint'],
  items: ['category', 'value', 'scope'],
};
const optionalMergeFields = {
  buffs: ['roundMerge', 'countMerge', 'pointMerge', 'valueMerge'],
};
const optionalNullableEnumFields = {
  buffs: {
    polarity: [-1, 0, 1],
    dispellable: [0, 1],
    copyable: [0, 1],
    shield: [0, 1],
  },
};

// A full import replaces every collection. Check the original data before
// normalization can drop malformed rows or fill missing collections with [].
function parseStaticFile(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || (data.fileType !== undefined && data.fileType !== 'static-config')
    || 'hooks' in data || 'skillEffects' in data
    || !STATIC_COLLECTIONS.every(({ key }) => Array.isArray(data[key]))) {
    throw new Error('未识别到静态配置集合，请导入完整的 static-config.json，不能使用效果工程文件');
  }
  if (data.version !== undefined && data.version !== 1) throw new Error('不支持的静态配置版本');
  for (const { key, label } of STATIC_COLLECTIONS) {
    const seen = new Set();
    for (const [index, row] of data[key].entries()) {
      const ids = key === 'typeRates' ? [row?.atkType, row?.defType] : [row?.id];
      const identity = ids.join(':');
      if (!ids.every(n => Number.isInteger(n) && n > 0) || seen.has(identity)
        || (key !== 'typeRates' && typeof row.name !== 'string')
        || numericFields[key].some(field => !Number.isInteger(row[field]))
        || (optionalNumericFields[key] || []).some(field => row[field] !== undefined && !Number.isInteger(row[field]))
        || (optionalMergeFields[key] || []).some(field => row[field] !== undefined && !MERGE_OPS.has(row[field]))
        || Object.entries(optionalNullableEnumFields[key] || {}).some(([field, allowed]) =>
          row[field] !== undefined && row[field] !== null && (!Number.isInteger(row[field]) || !allowed.includes(row[field])))
        || (key === 'monsters' && (!Array.isArray(row.moveIds)
          || !row.moveIds.every(id => Number.isInteger(id) && id > 0)))
        || (key === 'skills' && row.tags !== undefined && (!Array.isArray(row.tags)
          || !row.tags.every(tag => typeof tag === 'string' && tag.trim().length > 0)))) {
        throw new Error(`${label}第 ${index + 1} 行缺少必要字段、标识无效或重复`);
      }
      seen.add(identity);
    }
  }
  return normalizeStaticConfig(data);
}

export function nextStaticId(list, fallback = 1) {
  let maxId = 0;
  for (const item of list || []) {
    if (item.id > maxId) maxId = item.id;
  }
  return maxId > 0 ? maxId + 1 : fallback;
}

const memoryStorage = new Map();
const storage = (() => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('__static_probe__', '1');
      localStorage.removeItem('__static_probe__');
      return localStorage;
    }
  } catch { /* fallback */ }
  return {
    getItem: (k) => (memoryStorage.has(k) ? memoryStorage.get(k) : null),
    setItem: (k, v) => memoryStorage.set(k, String(v)),
    removeItem: (k) => memoryStorage.delete(k),
  };
})();

export function createStaticStore(initial = createEmptyStaticConfig(), { isDeveloperMode = () => false } = {}) {
  let config = normalizeStaticConfig(initial);
  let rev = 0;
  const listeners = new Set();

  const notify = () => {
    for (const fn of listeners) fn(config);
  };

  const replace = (next, save) => {
    if (save && !isDeveloperMode()) {
      if (hasIndexedDb()) {
        void idbSet(IDB_STATIC_KEY, next).catch(() => {});
      } else {
        storage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
    }
    config = next;
    rev += 1;
    notify();
    return config;
  };

  return {
    get config() { return config; },
    getState() { return config; },
    revision() { return rev; },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stats() {
      return {
        monsters: config.monsters.length,
        skills: config.skills.length,
        buffs: config.buffs.length,
        characters: config.characters.length,
        items: config.items.length,
        typeRates: config.typeRates.length,
      };
    },
    loadFromLocalStorage() {
      if (isDeveloperMode()) return false;
      try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return false;
        replace(parseStaticFile(raw), false);
        return true;
      } catch {
        return false;
      }
    },
    async loadFromIndexedDb() {
      if (isDeveloperMode() || !hasIndexedDb()) return false;
      try {
        const saved = await idbGet(IDB_STATIC_KEY);
        if (!saved || typeof saved !== 'object') return false;
        replace(normalizeStaticConfig(saved), false);
        return true;
      } catch {
        return false;
      }
    },
    clearLocalStorage() {
      if (isDeveloperMode()) return;
      storage.removeItem(STORAGE_KEY);
      if (hasIndexedDb()) void idbDelete(IDB_STATIC_KEY).catch(() => {});
    },
    setConfig(next, { save = true } = {}) {
      return replace(normalizeStaticConfig(next), save);
    },
    update(mutator, { save = true } = {}) {
      const draft = produce(config, mutator);
      return replace(normalizeStaticConfig(draft), save);
    },
    exportJson() {
      return JSON.stringify(config, null, 2) + '\n';
    },
    importJson(text, { save = true } = {}) {
      return replace(parseStaticFile(text), save);
    },
  };
}
