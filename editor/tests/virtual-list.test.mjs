import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createVirtualList, groupedReferenceRows } from '../client/src/ui/virtual-list.js';

const dom = new JSDOM('<div id="scroll"><div id="list"></div></div>', { pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
let resized, height = 300, disconnected = false;
globalThis.ResizeObserver = class {
  constructor(callback) { resized = callback; }
  observe() {}
  disconnect() { disconnected = true; }
};
const scroll = document.querySelector('#scroll'), host = document.querySelector('#list');
Object.defineProperty(scroll, 'clientHeight', { get: () => height });
let rendered = 0;
const list = createVirtualList(host, {
  height: () => 40,
  renderRow(item) {
    rendered++;
    const el = document.createElement('button');
    el.dataset.key = item;
    return el;
  },
});
const data = Array.from({ length: 10000 }, (_, i) => String(i));
list.setItems(data);
assert.ok(rendered < 25, 'initial render must not materialize all rows');
assert.equal(host.querySelector('button').dataset.key, '0');
assert.equal(host.dataset.totalRows, '10000');
list.ensureIndex(9999);
assert.equal([...host.querySelectorAll('button')].at(-1).dataset.key, '9999');
assert.ok(scroll.scrollTop > 390000);
assert.ok(host.querySelectorAll('button').length < 25);
const focused = host.querySelector('button');
focused.focus();
scroll.scrollTop -= 40;
scroll.dispatchEvent(new window.Event('virtual-list-refresh'));
assert.equal(document.activeElement, focused, 'retain focus when a visible node is reused');
height = 800;
resized();
assert.ok(host.querySelectorAll('button').length > 8, 'resize should fill the new viewport');
list.setItems(['filtered']);
assert.equal(scroll.scrollTop, 0, 'shorter filters must clamp old scroll');
assert.equal(host.querySelector('button').dataset.key, 'filtered');
list.setItems([]);
assert.equal(host.querySelectorAll('button').length, 0);
scroll.dispatchEvent(new window.Event('scroll'));
list.dispose();
assert.ok(disconnected);
const count = rendered;
await new Promise((resolve) => setTimeout(resolve, 30));
assert.equal(rendered, count, 'disposing cancels queued renders');

// Wrapping condition labels need natural row heights rather than fixed clipping.
const measuredScroll = document.createElement('div'), measuredHost = document.createElement('div');
measuredScroll.append(measuredHost); document.body.append(measuredScroll);
Object.defineProperty(measuredScroll, 'clientHeight', { value: 80 });
let firstHeight = 120;
const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  return this.classList.contains('virtual-list-row')
    ? { height: this.firstElementChild?.dataset.key === '0' ? firstHeight : 30 }
    : originalRect.call(this);
};
const measuredList = createVirtualList(measuredHost, { scroller: measuredScroll, measure: true, height: () => 40, overscan: 0,
  renderRow(value) { const row = document.createElement('button'); row.dataset.key = value; return row; } });
measuredList.setItems(data);
assert.equal(measuredHost.querySelector('.virtual-list-row').style.height, '', '自然行高允许标签换行');
assert.ok(measuredHost.querySelectorAll('button').length < 10);
measuredList.ensureIndex(1);
assert.equal(measuredScroll.scrollTop, 82, '滚动位置使用测量后的 120 像素首行');
measuredList.ensureIndex(0);
firstHeight = 220;
resized();
measuredList.ensureIndex(1);
assert.equal(measuredScroll.scrollTop, 182, '标签增加一行后重新计算后续行位置');
measuredList.ensureIndex(9999);
assert.ok([...measuredHost.querySelectorAll('button')].some(row => row.dataset.key === '9999'));
assert.ok(measuredHost.querySelectorAll('button').length < 10, '动态行高仍只渲染可见行');
measuredList.dispose();
dom.window.HTMLElement.prototype.getBoundingClientRect = originalRect;

const effects = [
  { key: 'one', group: '能力/强化' }, { key: 'two', group: '能力/弱化' },
  { key: 'three', group: '印记/获得' }, { key: 'four', group: '' },
];
const expanded = groupedReferenceRows(effects, new Set());
assert.deepEqual(expanded.filter((row) => row.usage).map((row) => row.usage.key), ['one', 'two', 'three', 'four']);
assert.equal(expanded[0].count, 2);
assert.equal(expanded.find((row) => row.usage?.key === 'one').depth, 2);
assert.deepEqual(groupedReferenceRows(effects, new Set(['能力'])).filter((row) => row.usage).map((row) => row.usage.key), ['three', 'four']);
assert.ok(groupedReferenceRows(effects, new Set(['能力'])).some((row) => row.group === '能力' && !row.expanded));

// UI-only changes reuse validation statistics; every configuration mutation invalidates them.
const { store } = await import('../client/src/store.js');
const initial = store.stats();
store.setUi({ message: 'selection only' }, { structural: false });
assert.equal(store.stats(), initial);
store.patch((ws) => ws.name = 'edited');
assert.notEqual(store.stats(), initial);
const patched = store.stats();
store.update((ws) => ws.name = 'undoable');
assert.notEqual(store.stats(), patched);
const updated = store.stats();
store.undo();
assert.notEqual(store.stats(), updated);
console.log('Virtual list: bounded rendering, scrolling, focus, resize, filtering, cleanup, tree groups and stats caching passed');
dom.window.close();
