import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const values = new Map([['seer2-effect-editor-developer-mode', '1']]);
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: (key) => values.delete(key),
};

const demoJson = JSON.stringify(loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url)));
globalThis.fetch = async () => ({ ok: true, text: async () => demoJson });
const { default: store } = await import('../client/src/store.js');

assert.equal(store.isDeveloperMode(), true);
await store.loadDemo({ recordUndo: false });
const initialName = store.ws.name;
assert.equal(store.canUndo(), false, 'startup demo load should not be an undo step');

store.patch((ws) => { ws.name = 'temporary typing'; });
store.undo();
assert.equal(store.ws.name, 'temporary typing', 'undo should not discard the loaded demo baseline');

store.update((ws) => { ws.name = 'edited'; }, { label: '修改工程名称' });
store.undo();
assert.equal(store.ws.name, 'temporary typing');
assert.equal(store.canRedo(), true);
store.redo();
assert.equal(store.ws.name, 'edited');
assert.equal(store.canRedo(), false);

await store.loadDemo({ recordUndo: false });
assert.equal(store.ws.name, initialName);
assert.equal(store.canUndo(), false, 'reloading a baseline should clear stale history');
assert.equal(store.canRedo(), false, 'reloading a baseline should clear redo history');

console.log('✓ development-mode undo/redo history baseline');

const key = 'seer2-effect-editor-v1';
values.delete('seer2-effect-editor-developer-mode');
const saved = {
  ws: { version: 1, hooks: [], buffs: [{ key: 'buff:0001' }, { key: 'buff:1001' }] },
  ui: { objectKindFilter: 'buff', selectedObjectId: 'buff:1001', selectedObjectIds: { buff: 'buff:1001' } },
};
values.set(key, JSON.stringify(saved));
const { default: migrated } = await import('../client/src/store.js?legacy');
assert.equal(migrated.restoredFromStorage(), true);
assert.equal(migrated.ui.selectedObjectId, 'buff:01001');
assert.equal(migrated.ui.selectedObjectIds.buff, 'buff:01001');

for (const ws of [{ ...saved.ws, version: 999 }, { ...saved.ws, buffs: [{ key: 'buff:0001' }, { key: 'buff:00001' }] }]) {
  const original = JSON.stringify({ ws });
  values.set(key, original);
  const { default: fallback } = await import('../client/src/store.js?bad=' + ws.version);
  assert.equal(fallback.restoredFromStorage(), false);
  assert.ok(fallback.recoveryError);
  fallback.setUi({ view: 'objects' });
  await fallback.loadDemo({ recordUndo: false });
  assert.equal(values.get(key), original, 'loading the fallback must not overwrite an unreadable workspace');
}
console.log('✓ 本地旧工程的印记选择迁移和恢复失败保护');
