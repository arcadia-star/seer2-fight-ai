import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { renderObject } from '../client/src/model.js';

const reference = { effect: 'special_check', args: {} };
const data = {
  hooks: [{ key: 'onUserReady', params: [] }, { key: 'onSkillDefault', params: [] }],
  functions: [{ key: 'record', params: [{ key: 'X', type: 'default' }] }],
  effects: [
    { key: 'special_check', name: '【⭐】核查', reviewed: true, params: [], variables: 'let v = 0;', blocks: [
      { hook: 'onUserReady', code: 'if (skill.id == skill:1) { v = 1; } else { v = 2; }' },
      { hook: 'onSkillDefault', code: 'if (skill.id == skill:1) { record(v + 10); } else { record(v + 20); }' },
    ] },
    { key: 'special_unused', name: '【⭐】未引用', params: [], blocks: [] },
    { key: 'regular', name: '普通词条', group: '测试', params: [], blocks: [{ hook: 'onSkillDefault', code: 'record(777);' }] },
  ],
  skills: [
    { key: 'skill:1', name: '甲技能', tips: '甲的效果说明', reviewed: true, effects: [reference,
      { hook: 'onSkillDefault', code: 'record(999);' }, { effect: 'regular', args: {} }, reference] },
    { key: 'skill:2', name: '乙技能', tips: '乙的效果说明', effects: [reference] },
    { key: 'skill:3', name: '未引用技能', effects: [] },
  ],
};
const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#special-skill-effects', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event, fetch: async () => ({ ok: true, text: async () => JSON.stringify(data) }) });
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 25));
const view = document.querySelector('#view');
const effect = key => view.querySelector('[data-effect-key="' + key + '"]');
const modal = () => document.querySelector('.modal');
const preview = () => modal().querySelector('.instance-editor-pane-right .preview');
const usages = () => [...modal().querySelectorAll('[data-usage-key]')];
const before = store.exportJson();
assert.equal(window.location.hash, '#effects');
effect('special_check').click();
assert.match(view.querySelector('.usage-badge').textContent, /3/);
view.querySelector('.usage-badge').click();
assert.equal(usages().length, 3, '同一技能的两次引用分别可查');
assert.ok(!usages().some(row => row.textContent.includes('未引用技能')));

for (const [name, amount, extra] of [['甲技能', 1, 10], ['乙技能', 2, 20]]) {
  const owner = store.ws.objects.find(item => item.name === name);
  const rows = usages().filter(row => row.textContent.includes(name));
  assert.equal(rows.length, amount === 1 ? 2 : 1);
  for (const row of rows) {
    modal().querySelector('[data-usage-key="' + row.dataset.usageKey + '"]').click();
    assert.equal(preview().textContent, renderObject(store.ws, { ...owner, effects: [reference] }));
    assert.match(preview().textContent, new RegExp('globalLife\\.v = ' + amount));
    assert.match(preview().textContent, new RegExp('record\\(globalLife\\.v \\+ ' + extra + '\\)'));
    assert.doesNotMatch(preview().textContent, /skill\.id|999|777/);
    assert.match(modal().querySelector('.usage-application-tips').textContent, /的效果说明/);
    assert.equal(modal().querySelector('.instance-editor-pane-right input, .instance-editor-pane-right [contenteditable]'), null);
  }
}
assert.equal(store.exportJson(), before);
assert.equal(store.canUndo(), false);
dom.window.close();
console.log('✓ 统一词条引用弹窗按实际技能裁剪分支，支持重复引用核查');
