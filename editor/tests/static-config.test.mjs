import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStaticStore, normalizeStaticConfig, STATIC_COLLECTIONS, STATIC_CONFIG_SCHEMA_TS } from '../client/src/static-store.js';

const rawText = JSON.stringify(loadStaticConfigFromArg(new URL('../client/data/static-config.json', import.meta.url)));
const raw = JSON.parse(rawText);

const store = createStaticStore(raw);
const stats = store.stats();
assert.ok(stats.monsters >= 994);
assert.ok(stats.skills >= 8658);
assert.ok(stats.buffs >= 1929);
assert.equal(stats.characters, 37);
assert.equal(store.config.characters.find((c) => c.id === 1)?.name, '孤独');
assert.equal(store.config.characters.find((c) => c.id === 25)?.name, '认真');
assert.equal(store.config.characters.find((c) => c.id === 66)?.name, '六冷');
assert.ok(stats.items >= 217);
assert.equal(store.config.items[0].id, 200011);
assert.ok(store.config.items.some((it) => it.id === 700001));
assert.ok(stats.typeRates > 0);

// Independent JSON round-trip and localStorage persistence
store.update((cfg) => {
  cfg.items.push({ id: 999001, name: '测试恢复药剂' });
  cfg.typeRates.push({ atkType: 1, defType: 2, rate: 150 });
});
assert.ok(store.config.items.some((it) => it.id === 999001 && it.name === '测试恢复药剂'));
assert.ok(store.config.typeRates.some((r) => r.atkType === 1 && r.defType === 2 && r.rate === 150));

const exported = store.exportJson();
const parsed = JSON.parse(exported);
assert.deepEqual(Object.keys(parsed), ['fileType', 'version', ...STATIC_COLLECTIONS.map((c) => c.key)]);

const store2 = createStaticStore();
assert.equal(store2.loadFromLocalStorage(), true);
assert.ok(store2.config.items.some((it) => it.id === 999001));

const store3 = createStaticStore();
store3.importJson(exported, { save: false });
assert.deepEqual(store3.config, store.config);

assert.throws(() => store3.importJson('{"hooks": []}'), /未识别到静态配置集合/);
const effectFile = JSON.stringify(loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url)));
const legacy = { ...raw };
delete legacy.fileType;
assert.deepEqual(createStaticStore().importJson(JSON.stringify(legacy), { save: false }), normalizeStaticConfig(raw));
const badFiles = [effectFile, JSON.stringify({ ...raw, skills: [{ key: 'skill:1' }] }),
  JSON.stringify({ ...raw, skills: [{ id: 10001, name: '缺失数值' }] }),
  JSON.stringify({ ...raw, monsters: [{ ...raw.monsters[0], moveIds: [0] }] }),
  JSON.stringify({ ...raw, buffs: [raw.buffs[0], raw.buffs[0]] }), JSON.stringify({ skills: [] })];
for (const file of badFiles) {
  assert.throws(() => store3.importJson(file));
  assert.equal(store3.exportJson(), exported);
}
let developer = true;
const isolated = createStaticStore(raw, { isDeveloperMode: () => developer });
assert.equal(isolated.loadFromLocalStorage(), false);
isolated.update(cfg => { cfg.items = []; });
assert.equal(isolated.stats().items, 0);
isolated.setConfig(raw);
isolated.importJson(rawText);
isolated.clearLocalStorage();
developer = false;
assert.ok(isolated.loadFromLocalStorage());
assert.equal(isolated.exportJson(), exported);
assert.ok(STATIC_CONFIG_SCHEMA_TS.includes('interface StaticConfigFile'));
assert.equal(normalizeStaticConfig({}).monsters.length, 0);

// Permanent buffs (elapse = 0) are always normalized to defaultRound = 1, and nullable meta fields omit null defaults
const normalizedBuffs = normalizeStaticConfig({
  buffs: [
    { id: 9901, name: '永久测试', elapse: 0, defaultRound: 5, polarity: null, dispellable: null, copyable: null },
    { id: 9902, name: '时限测试', elapse: 1, defaultRound: 5, polarity: 1, dispellable: 0, copyable: 1 },
  ],
}).buffs;
assert.equal(normalizedBuffs[0].elapse, 0);
assert.equal(normalizedBuffs[0].defaultRound, 1);
assert.equal('polarity' in normalizedBuffs[0], false);
assert.equal('dispellable' in normalizedBuffs[0], false);
assert.equal('copyable' in normalizedBuffs[0], false);
assert.equal(normalizedBuffs[1].elapse, 1);
assert.equal(normalizedBuffs[1].defaultRound, 5);
assert.equal(normalizedBuffs[1].polarity, 1);
assert.equal(normalizedBuffs[1].dispellable, 0);
assert.equal(normalizedBuffs[1].copyable, 1);

const metaImportCfg = {
  ...raw,
  buffs: [
    { ...raw.buffs[0], polarity: null, dispellable: null, copyable: null },
    { ...raw.buffs[1], polarity: 1, dispellable: 0, copyable: 1 },
  ],
};
const metaStore = createStaticStore();
metaStore.importJson(JSON.stringify(metaImportCfg), { save: false });
assert.equal('polarity' in metaStore.config.buffs[0], false);
assert.equal(metaStore.config.buffs[1].polarity, 1);
assert.equal(metaStore.config.buffs[1].dispellable, 0);
assert.equal(metaStore.config.buffs[1].copyable, 1);
assert.throws(() => metaStore.importJson(JSON.stringify({
  ...raw,
  buffs: [{ ...raw.buffs[0], polarity: 9 }],
}), { save: false }));
assert.throws(() => metaStore.importJson(JSON.stringify({
  ...raw,
  buffs: [{ ...raw.buffs[0], dispellable: 2 }],
}), { save: false }));
assert.throws(() => metaStore.importJson(JSON.stringify({
  ...raw,
  buffs: [{ ...raw.buffs[0], copyable: -1 }],
}), { save: false }));

// Monster evolveFrom enforces strictly smaller ID (< id) and defaults to 0
const normalizedMonsters = normalizeStaticConfig({
  monsters: [
    { id: 1, name: '初阶', numbersId: 1, starLv: 2, evolveFrom: 1, moveIds: [10001, 10001] },
    { id: 2, name: '二阶', numbersId: 1, evolveFrom: 1, moveIds: [10005] },
    { id: 3, name: '异常', evolveFrom: 99, moveIds: [10009] },
  ],
}).monsters;
assert.equal(normalizedMonsters[0].evolveFrom, 0);
assert.equal(normalizedMonsters[0].numbersId, 1);
assert.equal(normalizedMonsters[0].starLv, 2);
assert.deepEqual(normalizedMonsters[0].moveIds, [10001]);
assert.equal(normalizedMonsters[1].evolveFrom, 1);
assert.equal(normalizedMonsters[1].numbersId, 1);
assert.equal('starLv' in normalizedMonsters[1], false);
assert.equal(normalizedMonsters[2].evolveFrom, 0);
assert.equal('numbersId' in normalizedMonsters[2], false);

// Buff shield override & Skill tags normalization and validation
const normalizedShieldAndTags = normalizeStaticConfig({
  buffs: [
    { id: 9903, name: '默认盾', elapse: 1, defaultRound: 3, shield: null },
    { id: 9904, name: '自定义盾', elapse: 1, defaultRound: 3, shield: 1 },
  ],
  skills: [
    { id: 99001, name: '标签技能', category: 1, type1: 1, power: 80, anger: 15, combo: 1, accuracy: 100, critical: 5, priority: 0, tags: ['weakPoint', ' weakPoint ', ''] },
    { id: 99002, name: '无标签技能', category: 1, type1: 1, power: 60, anger: 10, combo: 1, accuracy: 100, critical: 5, priority: 0, tags: [] },
  ],
});
assert.equal('shield' in normalizedShieldAndTags.buffs[0], false);
assert.equal(normalizedShieldAndTags.buffs[1].shield, 1);
assert.deepEqual(normalizedShieldAndTags.skills[0].tags, ['weakPoint']);
assert.equal('tags' in normalizedShieldAndTags.skills[1], false);
assert.throws(() => metaStore.importJson(JSON.stringify({
  ...raw,
  buffs: [{ ...raw.buffs[0], shield: 2 }],
}), { save: false }));
assert.throws(() => metaStore.importJson(JSON.stringify({
  ...raw,
  skills: [{ ...raw.skills[0], tags: [''] }],
}), { save: false }));
assert.equal(store.config.monsters.find((m) => m.id === 3)?.evolveFrom, 2);
assert.equal(store.config.monsters.find((m) => m.id === 157)?.evolveFrom, 156);
const yuesefu = store.config.monsters.find((m) => m.id === 999);
assert.equal(yuesefu?.name, '约瑟王');
assert.equal(yuesefu?.type1, 19);
assert.equal(yuesefu?.starLv, 6);
assert.equal(yuesefu?.moveIds.length, 21);
assert.equal(store.config.monsters.find((m) => m.id === 1)?.starLv, 2);
const wangquan = store.config.buffs.find((b) => b.id === 11474);
assert.deepEqual([wangquan?.polarity, wangquan?.dispellable, wangquan?.copyable], [1, 0, 0]);
assert.equal(store.config.typeRates.find((r) => r.atkType === 19 && r.defType === 3)?.rate, 125);
assert.equal(store.config.typeRates.find((r) => r.atkType === 3 && r.defType === 19)?.rate, 75);

store2.clearLocalStorage();
console.log('✓ 静态配置独立存储、XML 提取数据、本地持久化与独立导入导出通过');
