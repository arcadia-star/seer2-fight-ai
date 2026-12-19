import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { allEffects, createEffect, createWorkspace, effectKind, effectsForObject, findEffect, validateInstance } from '../client/src/model.js';
import { buildAiPrompt, parseAiSuggestions } from '../client/src/ai.js';

for (const kind of ['skill', 'buff', 'emblem', 'feature', 'weather']) {
  const old = { kind, name: '【⭐】示例', stars: 3, group: '旧分组' };
  const effect = createEffect(old);
  assert.equal(Object.hasOwn(effect, 'kind'), false);
  assert.equal(effect.name, old.name);
  assert.equal(Object.hasOwn(effect, 'stars'), false);
  assert.equal(Object.hasOwn(effect, 'group'), false);
}

const data = { hooks: [], effects: [
  { key: 'legacy', name: '原有技能词条', group: '测试', params: [], blocks: [] },
  { key: 'other', name: '另一个技能词条', stars: 2, group: '测试', stability: 'stable', params: [], blocks: [] },
  { key: 'special_example', name: '【⭐】示例', group: '旧分组/专用', params: [], blocks: [] },
  { key: 'family', name: '【☀️】同类', params: [], blocks: [] },
  { key: 'common', name: '三星示例', stars: 3, group: '测试', reviewed: true, params: [], blocks: [] },
], objects: ['skill', 'buff', 'emblem', 'feature', 'weather', 'system'].map(kind => ({ key: `${kind}:1`, kind, name: kind,
  effects: kind === 'skill' ? [{ effect: 'special_example', args: {} }] : [] })) };
const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#skill-effects', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event, fetch: async () => ({ ok: true, text: async () => JSON.stringify(data) }) });
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 20));
const view = () => document.querySelector('#view');
const navigate = tab => document.querySelector(`[data-extension-tab="${tab}"]`).click();
const kind = value => view().querySelector(`[data-effect-kind="${value}"]`).click();
const stability = value => view().querySelector(`[data-effect-stability="${value}"]`);
const total = () => Number(view().querySelector('.list').dataset.totalItems);
const click = (root, text) => {
  const target = [...root.querySelectorAll('button')].find(button => button.textContent === text);
  assert.ok(target, text); target.click();
};
const search = text => {
  const input = view().querySelector('.search-input'); input.value = text;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
};
window.confirm = () => true;
assert.equal(window.location.hash, '#effects', '旧词条链接映射到统一词条页');
assert.deepEqual([...document.querySelectorAll('[data-view="effects"] .tab-label')].map(item => item.textContent),
  ['词条库', '扩展函数']);
assert.equal(total(), 5);
assert.equal(view().querySelector('[data-filter-stars], [data-stars]'), null);
assert.equal(view().querySelectorAll('[data-effect-outcome]').length, 5);
const effectList = view().querySelector('.list');
const scroller = effectList.parentElement;
Object.defineProperty(scroller, 'clientHeight', { value: 200 });
const first = effectList.querySelector('[data-effect-key="legacy"]');
const second = effectList.querySelector('[data-effect-key="other"]');
scroller.scrollTop = 110;
second.click();
assert.equal(store.ui.selectedEffectId, 'other');
assert.equal(scroller.scrollTop, 110, '点击露出一部分的词条时保留当前滚动位置');
assert.equal(effectList.querySelector('[data-effect-key="other"]'), second, '选择词条不重建列表行');
assert.equal(first.getAttribute('aria-pressed'), 'false');
assert.equal(second.getAttribute('aria-pressed'), 'true');
assert.equal(document.activeElement, second);
const nextTitle = effectList.querySelector('[data-effect-key="special_example"]')
  .closest('.effect-outcome-card').querySelector('.effect-outcome-title');
scroller.getBoundingClientRect = () => ({ top: 100, bottom: 300 });
nextTitle.getBoundingClientRect = () => ({ top: 299, bottom: 321 });
second.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
assert.equal(document.activeElement, nextTitle);
assert.equal(scroller.scrollTop, 131, '键盘只滚动到目标按钮可见');
scroller.scrollTop = 0;
assert.equal(view().querySelector('.effect-kind-filters').nextElementSibling.className, 'effect-stability-filters');
assert.deepEqual([...view().querySelectorAll('[data-effect-stability]')].map(button => button.textContent), ['Default', 'Stable']);
stability('stable').click();
assert.equal(total(), 1);
assert.equal(stability('stable').getAttribute('aria-pressed'), 'true');
assert.equal(store.ui.selectedEffectId, 'other');
search('示例'); assert.equal(total(), 0);
search('');
stability('default').click();
assert.equal(total(), 5);
assert.equal(stability('stable').getAttribute('aria-pressed'), 'true');
assert.equal(stability('default').getAttribute('aria-pressed'), 'true');
navigate('functions'); navigate('effects');
assert.deepEqual(store.ui.effectStabilityFilter, ['default', 'stable']);
stability('stable').click();
assert.equal(total(), 4);
assert.equal(stability('default').getAttribute('aria-pressed'), 'true');
stability('default').click();
assert.equal(total(), 5);
assert.deepEqual(store.ui.effectStabilityFilter, []);
search('三星示例'); assert.equal(total(), 1);
view().querySelector('.review-filter').click(); assert.equal(total(), 0);
view().querySelector('.review-filter').click(); assert.equal(total(), 1);
search('');

// Kind selection is exclusive, and new and copied terms preserve their kind.
kind('buff'); assert.equal(total(), 0);
assert.equal(view().querySelectorAll('.effect-kind-filters [aria-checked="true"]').length, 1);
assert.equal(store.ui.selectedEffectId, null);
click(view(), '+ 新建');
const buffKey = store.ui.selectedEffectId;
assert.equal(store.ws.buffEffects.find(effect => effect.key === buffKey).reviewed, false);
click(view(), '复制');
const copyKey = store.ui.selectedEffectId;
window.confirm = () => true;
click(view(), '删除'); assert.ok(!findEffect(store.ws, copyKey));
store.undo(); assert.ok(store.ws.buffEffects.some(effect => effect.key === copyKey));
store.redo();
search('新词条');
navigate('functions'); navigate('effects');
assert.equal(store.ui.effectKindFilter, 'buff');
assert.equal(view().querySelector('.search-input').value, '新词条');
assert.equal(store.ui.selectedEffectId, buffKey);
assert.equal(total(), 1);
kind('emblem'); assert.equal(total(), 0);
click(view(), '+ 新建');
const emblemKey = store.ui.selectedEffectId;
assert.ok(store.ws.emblemEffects.some(effect => effect.key === emblemKey));
kind('feature'); assert.equal(total(), 0);
click(view(), '+ 新建');
const featureKey = store.ui.selectedEffectId;
assert.ok(store.ws.featureEffects.some(effect => effect.key === featureKey));
kind('weather'); assert.equal(total(), 0);
click(view(), '+ 新建');
const weatherKey = store.ui.selectedEffectId;
assert.ok(store.ws.weatherEffects.some(effect => effect.key === weatherKey));
search('');
const protectedBefore = store.exportJson();
click(view(), '↕ 排序');
assert.equal(findEffect(store.ws, 'common').reviewed, true);
store.undo(); assert.equal(store.exportJson(), protectedBefore);
kind('skill'); search('');
store.setUi({ selectedEffectId: 'other' });
kind('buff'); kind('skill');
assert.equal(store.ui.selectedEffectId, 'other', '按类别记住选中的词条');

// Reference restrictions and AI suggestions depend on kind.
const { openInstanceEditor } = await import('../client/src/ui/instance-editor.js');
for (const object of store.ws.objects) {
  const allowed = object.kind === 'skill' ? ['legacy', 'other', 'special_example', 'family', 'common']
    : object.kind === 'emblem' ? [emblemKey]
      : object.kind === 'feature' ? [featureKey]
        : object.kind === 'weather' ? [weatherKey]
          : [buffKey];
  assert.deepEqual(effectsForObject(store.ws, object).map(effect => effect.key), allowed);
  for (const effect of allEffects(store.ws)) assert.equal(validateInstance(store.ws, { effect: effect.key, args: {} }, object).length === 0,
    allowed.includes(effect.key), `${object.kind} -> ${effectKind(store.ws, effect)}`);
  const prompt = buildAiPrompt({ promptTemplate: '{{effectsCatalog}}' }, store.ws, object);
  assert.deepEqual(JSON.parse(prompt.slice(0, prompt.indexOf('\n\n只返回'))).map(effect => effect.key), allowed);
  const blocked = allEffects(store.ws).find(effect => !allowed.includes(effect.key));
  assert.equal(parseAiSuggestions(JSON.stringify({ suggestions: [{ effect: blocked.key, args: {} }] }), store.ws, object)[0].valid, false);
  openInstanceEditor(store, object.key);
  const modal = document.querySelector('.modal');
  assert.equal(modal.querySelector('.instance-editor-tree').dataset.totalItems, String(allowed.length));
  const referenceSearch = modal.querySelector('.instance-editor-pane-left input');
  referenceSearch.value = allowed.join('|');
  referenceSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.deepEqual([...modal.querySelectorAll('[data-effect-key]')].map(item => item.dataset.effectKey).sort(), [...allowed].sort());
  modal.querySelector(`[data-effect-key="${allowed[0]}"]`).click();
  click(modal, '保存');
  assert.deepEqual(store.ws.objects.find(item => item.key === object.key).effects, [...object.effects, { effect: allowed[0], args: {} }]);
}
const exported = store.exportJson();
const raw = JSON.parse(exported);
assert.equal(Object.hasOwn(raw, 'effects'), false);
assert.ok(allEffects(raw).every(effect => !['kind', 'stars', 'group'].some(key => Object.hasOwn(effect, key))));
assert.equal(Object.hasOwn(raw.skillEffects.find(item => item.key === 'legacy'), 'stability'), false);
assert.equal(raw.skillEffects.find(item => item.key === 'other').stability, 'stable');
assert.equal(raw.buffEffects[0].key, buffKey);
assert.equal(raw.emblemEffects[0].key, emblemKey);
assert.equal(raw.featureEffects[0].key, featureKey);
assert.equal(raw.weatherEffects[0].key, weatherKey);
store.importJson(exported);
assert.equal(store.exportJson(), exported);
assert.equal(createWorkspace(data).skillEffects.length, 5);
const migratedGroups = createWorkspace({ effects: [
  { key: 'cap', kind: 'buff', group: 'buff-attribute' },
  { key: 'disappear', kind: 'buff', group: 'buff-disappear' },
  { key: 'condition', kind: 'weather' },
] });
assert.deepEqual(migratedGroups.buffEffects.map(effect => effect.group), ['buff-attribute-this', 'buff-disappear-this']);
assert.equal(migratedGroups.weatherEffects[0].key, 'condition');
assert.throws(() => store.importJson(JSON.stringify({
  hooks: [], skillEffects: [{ key: 'duplicate' }], buffEffects: [{ key: 'duplicate' }],
})), /duplicate/);

stability('stable').click();
click(view(), '编辑');
assert.equal(document.querySelector('.modal').textContent.includes('Stability'), false);
click(document.querySelector('.modal'), '取消');
click(view(), '复制');
const stableCopy = findEffect(store.ws, store.ui.selectedEffectId);
assert.equal(stableCopy.key, 'other_copy');
assert.equal(Object.hasOwn(stableCopy, 'stability'), false);
assert.equal(stability('default').getAttribute('aria-pressed'), 'true');
assert.equal(stability('stable').getAttribute('aria-pressed'), 'true');
stability('default').click();
click(view(), '+ 新建');
const newEffect = findEffect(store.ws, store.ui.selectedEffectId);
assert.equal(newEffect.name, '新词条');
assert.equal(Object.hasOwn(newEffect, 'stability'), false);
assert.equal(stability('default').getAttribute('aria-pressed'), 'true');

localStorage.removeItem('seer2-effect-editor-effect-library-ui');
localStorage.setItem('seer2-effect-editor-v1', JSON.stringify({
  ws: data, ui: { effectStarsFilter: [3, 4, 5], effectFilterVersion: 2, effectStabilityFilter: 'stable',
    collapsedEffectGroups: ['buff-attribute', 'buff-disappear', 'shield'] },
}));
const { store: restored } = await import('../client/src/store.js?effect-filter-migration');
assert.equal(Object.hasOwn(restored.ui, 'effectStarsFilter'), false);
assert.equal(Object.hasOwn(restored.ui, 'effectFilterVersion'), false);
assert.deepEqual(restored.ui.effectStabilityFilter, ['stable']);
assert.deepEqual(restored.ui.collapsedEffectGroups, ['buff-attribute-this', 'buff-disappear-this', 'shield']);
assert.equal(findEffect(restored.ws, 'common').reviewed, true);

store.update(ws => ws.buffEffects.push(createEffect({
  key: 'test_shield', name: '折叠测试', group: 'shield', stability: 'stable',
}, 'buff')));
kind('buff');
stability('default').click();
search('折叠测试');
view().querySelector('.review-filter').click();
const shieldHeader = () => view().querySelector('[data-effect-group-header="shield"]');
assert.equal(shieldHeader().getAttribute('aria-expanded'), 'true');
shieldHeader().click();
navigate('functions');
navigate('effects');
assert.equal(shieldHeader().getAttribute('aria-expanded'), 'false');
assert.equal(view().querySelector('.search-input').value, '折叠测试');
assert.equal(view().querySelector('.review-filter').getAttribute('aria-pressed'), 'true');

const { store: reloaded } = await import('../client/src/store.js?effect-preferences-reload');
assert.equal(reloaded.ui.effectKindFilter, 'buff');
assert.deepEqual(reloaded.ui.effectStabilityFilter, ['stable']);
assert.deepEqual(reloaded.ui.collapsedEffectGroups, ['shield']);
assert.equal(reloaded.ui.effectSearch, '折叠测试');
localStorage.setItem('seer2-effect-editor-developer-mode', '1');
const { store: developerReloaded } = await import('../client/src/store.js?effect-preferences-developer');
assert.equal(developerReloaded.restoredFromStorage(), false);
assert.equal(developerReloaded.ui.effectKindFilter, 'buff');
assert.deepEqual(developerReloaded.ui.effectStabilityFilter, ['stable']);
assert.deepEqual(developerReloaded.ui.collapsedEffectGroups, ['shield']);
assert.equal(developerReloaded.ui.effectSearch, '折叠测试');
localStorage.removeItem('seer2-effect-editor-developer-mode');

const projectBeforeReset = store.exportJson();
const reset = document.querySelector('#btn-theme').nextElementSibling;
assert.equal(reset.textContent, '重置');
reset.click();
assert.equal(store.exportJson(), projectBeforeReset);
assert.equal(store.ui.effectKindFilter, 'skill');
assert.equal(view().querySelector('.search-input').value, '');
assert.equal(view().querySelector('.review-filter').getAttribute('aria-pressed'), 'false');
assert.deepEqual(store.ui.effectStabilityFilter, []);
kind('buff');
assert.equal(shieldHeader().getAttribute('aria-expanded'), 'true');
reset.click();
const { store: resetReloaded } = await import('../client/src/store.js?effect-preferences-reset');
assert.equal(resetReloaded.ui.effectKindFilter, 'skill');
assert.equal(resetReloaded.ui.effectSearch, '');
assert.deepEqual(resetReloaded.ui.collapsedEffectGroups, []);
assert.deepEqual(resetReloaded.ui.effectStabilityFilter, []);

dom.window.close();
console.log('✓ 词条统一结构、分类筛选、旧配置导入和引用核查通过');
