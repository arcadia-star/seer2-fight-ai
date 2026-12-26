import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const demo = JSON.stringify(loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url)));
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, {
  window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event, CustomEvent: window.CustomEvent,
  fetch: async () => ({ ok: true, text: async () => demo }),
});
window.HTMLElement.prototype.scrollIntoView = () => {};
let downloads = 0;
globalThis.URL.createObjectURL = () => { downloads += 1; return 'blob:test'; };
globalThis.URL.revokeObjectURL = () => {};
window.HTMLAnchorElement.prototype.click = () => {};

const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
const { openModal, isModalOpen } = await import('../client/src/ui/modal.js');
const { createCodeEditor } = await import('../client/src/ui/code-editor.js');
await new Promise(resolve => setTimeout(resolve, 300));

const key = (target, name, modifiers = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...modifiers });
  target.dispatchEvent(event);
  return event;
};
const type = (input, value) => {
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
};

// Keep both workspace undo and redo available, so a leaked shortcut cannot pass unnoticed.
store.update(ws => { ws.name = 'keyboard baseline'; });
store.update(ws => { ws.name = 'keyboard undo'; });
store.undo();
assert.equal(store.canUndo(), true);
assert.equal(store.canRedo(), true);
const workspace = store.exportJson();
const selectedHook = store.ui.selectedHookId;
const background = document.querySelector('#view .list-item.active');
assert.ok(background);
background.focus();

let draft = 'self.hp += 1';
const editor = createCodeEditor({ value: draft, onChange: value => { draft = value; },
  complete: (code, cursor) => ({ start: 0, end: cursor, items: code === 'sel'
    ? [{ label: 'self', insert: 'self', kind: 'variable' }] : [] }),
});
let closes = 0;
const modal = openModal({ title: '编辑代码', onClose: () => { closes += 1; editor.destroy(); } });
assert.equal(document.activeElement, modal.dialog, '延迟填入表单时，焦点也应立即离开背景列表');
modal.body.append(editor.el);
const cancel = document.createElement('button');
cancel.textContent = '取消';
modal.foot.append(cancel);
const input = editor.el.querySelector('textarea');
input.focus();

type(input, 'self.hp += 2');
type(input, 'self.hp += 3');
key(input, 'z', { ctrlKey: true });
assert.equal(draft, 'self.hp += 2');
key(input, 'y', { ctrlKey: true });
assert.equal(draft, 'self.hp += 3');
key(input, 'z', { metaKey: true });
key(input, 'z', { metaKey: true, shiftKey: true });
assert.equal(draft, 'self.hp += 3', 'Cmd+Shift+Z 在弹窗里重做草稿');
key(input, 'z', { ctrlKey: true });
type(input, 'self.hp += 4');
key(input, 'y', { ctrlKey: true });
assert.equal(draft, 'self.hp += 4', '撤销后重新输入会丢弃旧的重做分支');

key(input, 'Tab');
assert.equal(draft, 'self.hp += 4    ', '编辑器内 Tab 仍插入四个空格');
key(input, 'z', { ctrlKey: true });
assert.equal(draft, 'self.hp += 4', '程序插入的缩进也能在草稿内撤销');
type(input, 'self.hp+=4');
editor.head.querySelector('.ce-format').click();
assert.equal(draft, 'self.hp += 4');
key(input, 'z', { ctrlKey: true });
assert.equal(draft, 'self.hp+=4', '格式化也能在草稿内撤销');

type(input, 'self.buff');
const open = input.selectionStart;
input.setRangeText('(', open, open, 'end');
input.dispatchEvent(new window.InputEvent('input', { inputType: 'insertText', data: '(', bubbles: true }));
assert.equal(draft, 'self.buff()');
key(input, 'z', { ctrlKey: true });
assert.equal(draft, 'self.buff', '输入与自动补齐的圆括号作为一次草稿修改撤销');
key(input, 'y', { ctrlKey: true });
assert.equal(draft, 'self.buff()', '重做恢复完整括号对');

for (const name of ['ArrowUp', 'ArrowDown', 's']) key(input, name, name === 's' ? { ctrlKey: true } : {});
document.dispatchEvent(new window.CustomEvent('editor-undo', { detail: { shift: false } }));
assert.equal(store.exportJson(), workspace, '弹窗的键盘事件和 editor-undo 不得修改背景配置');
assert.equal(store.canUndo(), true);
assert.equal(store.canRedo(), true);
assert.equal(downloads, 0, '弹窗内 Ctrl+S 不导出背景工程');

key(background, 'ArrowDown');
assert.equal(store.ui.selectedHookId, selectedHook, '残留在背景节点上的按键也不能切换列表');
background.focus();
assert.ok(modal.dialog.contains(document.activeElement), '焦点不能移到背景控件');
const closeButton = modal.dialog.querySelector('.modal-close');
closeButton.focus();
key(closeButton, 'Tab', { shiftKey: true });
assert.equal(document.activeElement, cancel);
key(cancel, 'Tab');
assert.equal(document.activeElement, closeButton, 'Tab 在弹窗控件间循环');

input.focus();
type(input, 'sel');
assert.equal(editor.el.querySelector('.ce-complete').hidden, false);
key(input, 'Enter');
assert.equal(draft, 'self');
key(input, 'z', { ctrlKey: true });
assert.equal(draft, 'sel', '采纳补全也能撤销');
type(input, 'sel');
key(input, 'Escape');
assert.equal(editor.el.querySelector('.ce-complete').hidden, true);
assert.equal(isModalOpen(), true, '第一次 Esc 只关闭编辑器补全');
key(input, 'Escape');
assert.equal(isModalOpen(), false, '第二次 Esc 关闭弹窗');
assert.equal(document.activeElement, background, '关闭弹窗后恢复原焦点');
modal.close();
assert.equal(closes, 1, '关闭回调只执行一次');
assert.equal(store.exportJson(), workspace, '取消草稿不影响配置');

const parentInput = document.createElement('input');
const parent = openModal({ title: '外层', body: parentInput });
const childInput = document.createElement('input');
const child = openModal({ title: '内层', body: childInput });
key(childInput, 'Escape');
assert.equal(child.el.isConnected, false);
assert.equal(parent.el.isConnected, true, '嵌套弹窗只关闭最上层');
assert.equal(document.activeElement, parentInput);
key(parentInput, 'Escape');
assert.equal(isModalOpen(), false);

// Once the modal is closed, ordinary workspace shortcuts must still work exactly once.
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
assert.notEqual(store.exportJson(), workspace);
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
assert.equal(store.exportJson(), workspace);
key(background, 'ArrowDown');
assert.notEqual(store.ui.selectedHookId, selectedHook, '关闭弹窗后列表键盘导航恢复');

store.undo();
const undone = store.exportJson();
store.redo();
const inline = createCodeEditor();
document.body.append(inline.el);
const inlineInput = inline.el.querySelector('textarea');
key(inlineInput, 'z', { ctrlKey: true });
assert.equal(store.exportJson(), undone, '弹窗外代码编辑器的快捷键只撤销一次工程操作');
key(inlineInput, 'z', { ctrlKey: true, shiftKey: true });
assert.equal(store.exportJson(), workspace);
inline.destroy();

dom.window.close();
console.log('✓ 弹窗焦点与键盘隔离、代码草稿撤销重做、补全 Esc 和嵌套关闭通过');
