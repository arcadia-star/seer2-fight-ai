import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStaticStore, normalizeStaticConfig, STATIC_COLLECTIONS, STATIC_CONFIG_SCHEMA_TS } from '../client/src/static-store.js';

const rawText = fs.readFileSync(new URL('../client/data/static-config.json', import.meta.url), 'utf8');
const raw = JSON.parse(rawText);

const store = createStaticStore(raw);
const stats = store.stats();
assert.equal(stats.monsters, 157);
assert.equal(stats.skills, 1063);
assert.equal(stats.buffs, 228);
assert.equal(stats.characters, 25);
assert.equal(stats.items, 193);
assert.equal(store.config.items[0].id, 700001);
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
const effectFile = fs.readFileSync(new URL('../client/data/demo.json', import.meta.url), 'utf8');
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

store2.clearLocalStorage();
console.log('✓ 静态配置独立存储、XML 提取数据、本地持久化与独立导入导出通过');
