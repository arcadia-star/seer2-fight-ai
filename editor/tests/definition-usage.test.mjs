import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { createWorkspace, definitionUsages } from '../client/src/model.js';

const kinds = ['skill', 'buff', 'emblem', 'feature', 'weather', 'system'];
const fixture = {
  hooks: [{ key: 'onSkillDefault' }, { key: 'onOther' }],
  functions: [{ key: 'f', params: [{ key: 'X', type: 'default' }] }, { key: 'unused' }],
  extendedFunctions: [{ key: 'wrap', implementation: 'f(6)' }],
  effects: [{ key: 'example', name: '示例词条', group: '属性/威力', params: [{ key: 'X', type: 'default' }], blocks: [
    { hook: 'onSkillDefault', code: 'f($X)\nf(2)' },
    { hook: 'onOther', code: 'f(\n    3\n)' },
    { hook: 'onSkillDefault', code: '"f(3)"\n/* f(4) */\n// f(5)\nobj.f(6)\nfOther(7)' },
  ] }, { key: 'unused_effect', name: '未引用词条', blocks: [] }],
  ...Object.fromEntries(kinds.map(kind => [kind === 'weather' ? 'weathers' : kind === 'system' ? 'systemEffects' : `${kind}s`, [
    { key: `${kind}:1`, name: `${kind}样例`, tips: `${kind}描述\n第二行`, effects: [
      { effect: 'example', args: { X: '1' } }, { hook: 'onSkillDefault', code: kind === 'skill' ? 'f(4)\nwrap()' : 'f(4)' },
      { effect: 'example', args: { X: '2' } },
    ] },
  ]])),
};
fixture.skills.push({ key: 'skill:2', name: '未引用的技能', tips: '不应展示', effects: [] });
const ws = createWorkspace(fixture);
const refs = definitionUsages(ws, 'functions', ws.functions[0]);
assert.equal(refs.length, 9, '同一个代码块多次调用只计一处，词条实例不重复展开');
assert.equal(refs.filter(item => item.ownerKind === 'effect').length, 2, '包含跨行调用，排除伪调用');
assert.deepEqual(new Set(refs.map(item => item.ownerKind)), new Set(['effect', ...kinds, 'extendedFunction']));
assert.equal(refs.find(item => item.ownerKind === 'buff').ownerKey, 'buff:00001');
assert.equal(refs.find(item => item.ownerKind === 'skill').location, '代码块 #2');
assert.equal(definitionUsages(ws, 'hooks', ws.hooks[0]).length, 8);
assert.equal(definitionUsages(ws, 'extendedFunctions', ws.extendedFunctions[0]).length, 1);
const effectRefs = definitionUsages(ws, 'effects', ws.skillEffects[0]);
assert.equal(effectRefs.length, 12, '同一效果应用多次引用词条按引用处数计数');
assert.deepEqual(new Set(effectRefs.map(item => item.ownerKind)), new Set(kinds));
assert.deepEqual(effectRefs.filter(item => item.ownerKind === 'skill').map(item => item.args), [{ X: '1' }, { X: '2' }]);
assert.match(effectRefs.find(item => item.ownerKind === 'system').code, /f\(1\)/, '预览替换为该引用的实际参数');

const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#functions', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event,
  fetch: async () => ({ ok: true, text: async () => JSON.stringify(fixture) }),
});
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 100));
const snapshot = store.exportJson();
const clickUsage = () => document.querySelector('#view .usage-badge').click();
const modal = () => document.querySelector('.modal');
const tree = () => modal().querySelector('.instance-editor-tree');
const right = () => modal().querySelector('.instance-editor-pane-right');
const close = () => modal().querySelector('.modal-close').click();
assert.equal(document.querySelector('#view .usage-badge').textContent, '9 处调用');
clickUsage();
assert.match(modal().querySelector('.modal-head').textContent, /函数 f 的引用/);
assert.equal(tree().dataset.totalItems, '9');
assert.equal(right().querySelector('.preview').textContent, 'f($X)\nf(2)');
assert.match(right().textContent, /示例词条/);
assert.ok(!right().textContent.includes('null'));
const applicationList = right().querySelector('.usage-applications');
assert.ok(right().querySelector('.preview').compareDocumentPosition(applicationList) & Node.DOCUMENT_POSITION_FOLLOWING,
  '效果应用列表展示在代码块下方');
assert.equal(applicationList.querySelectorAll('.usage-application').length, 6, '同一效果应用多次引用词条只展示一次');
for (const kind of kinds) {
  const key = kind === 'buff' ? 'buff:00001' : `${kind}:1`;
  const card = applicationList.querySelector(`[data-object-key="${key}"]`);
  assert.equal(card.querySelector('h3').textContent, `${kind}样例`);
  assert.equal(card.querySelector('.usage-application-tips').textContent, `${kind}描述\n第二行`);
}
assert.ok(!applicationList.textContent.includes('未引用的技能'));
const search = modal().querySelector('input');
const filter = value => { search.value = value; search.dispatchEvent(new window.Event('input', { bubbles: true })); };
filter('属性/威力');
assert.equal(tree().dataset.totalItems, '0', '引用位置搜索也不匹配词条分组名');
filter('buff:00001');
assert.equal(tree().dataset.totalItems, '1');
assert.match(right().textContent, /印记.*代码块 #2/s);
assert.equal(right().querySelector('.preview').textContent, 'f(4)');
assert.equal(right().querySelector('.usage-applications'), null, '直接调用处不展示词条的间接引用');
filter('不存在的位置');
assert.equal(tree().dataset.totalItems, '0');
assert.match(right().textContent, /没有引用位置/);
filter('skill:1|weather:1');
assert.equal(tree().dataset.totalItems, '2');
const locations = [...tree().querySelectorAll('[data-usage-key]')];
assert.equal(locations.length, 2);
locations[1].click();
assert.match(right().textContent, /weather:1/);
const group = tree().querySelector('.effect-group-toggle');
group.click();
assert.equal(tree().querySelector('.effect-group-toggle').getAttribute('aria-expanded'), 'false');
close();
assert.ok(!document.querySelector('.modal-overlay'));
store.setUi({ selectedFunctionId: store.ws.functions.find(fn => fn.code === 'unused').id });
assert.equal(document.querySelector('#view .usage-badge').textContent, '0 处调用');
clickUsage();
assert.match(right().textContent, /没有引用位置/);
close();
document.querySelector('[data-def-tab="hooks"]').click();
assert.equal(document.querySelector('#view .usage-badge').textContent, '8 处代码使用');
clickUsage();
assert.match(modal().querySelector('.modal-head').textContent, /事件 onSkillDefault 的引用/);
assert.equal(tree().dataset.totalItems, '8');
document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
assert.ok(!document.querySelector('.modal-overlay'));
store.setUi({ view: 'effects', extensionTab: 'functions' });
assert.equal(document.querySelector('#view .usage-badge').textContent, '1 处调用');
clickUsage();
assert.match(modal().querySelector('.modal-head').textContent, /扩展函数 wrap 的引用/);
assert.match(right().textContent, /skill:1/);
assert.equal(right().querySelector('.preview').textContent, 'f(4)\nwrap()');
close();
store.setUi({ view: 'effects', extensionTab: 'effects', selectedEffectId: 'example' });
assert.equal(document.querySelector('#view .usage-badge').textContent, '12 处效果应用引用');
clickUsage();
assert.match(modal().querySelector('.modal-head').textContent, /词条 示例词条 的引用/);
assert.equal(tree().dataset.totalItems, '12');
assert.match(right().textContent, /skill描述\n第二行/);
assert.match(right().textContent, /X=1/);
assert.match(right().querySelector('.preview').textContent, /f\(1\)/);
const effectSearch = modal().querySelector('input');
effectSearch.value = 'system:1|weather:1';
effectSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
assert.equal(tree().dataset.totalItems, '4');
const systemUsage = tree().querySelector('[data-usage-key="system:system:1:2"]');
systemUsage.click();
assert.match(right().textContent, /系统效果.*词条引用 #3/s);
assert.match(right().textContent, /system描述\n第二行/);
assert.match(right().textContent, /X=2/);
assert.match(right().querySelector('.preview').textContent, /f\(2\)/);
assert.ok(right().querySelector('.preview .tok-key'), '引用实例代码带语法高亮');
effectSearch.value = '不存在的引用';
effectSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
assert.equal(tree().dataset.totalItems, '0');
assert.match(right().textContent, /没有引用位置/);
close();
store.setUi({ selectedEffectId: 'unused_effect' });
assert.equal(document.querySelector('#view .usage-badge').textContent, '0 处效果应用引用');
clickUsage();
assert.match(right().textContent, /没有引用位置/);
close();
assert.equal(store.exportJson(), snapshot, '查看、筛选引用不修改任何配置');
assert.equal(store.canUndo(), false, '查看引用不写入撤销历史');
dom.window.close();
console.log('✓ 定义引用统计、分组弹窗、搜索、代码位置与只读行为通过');
