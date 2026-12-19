import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { highlightedCode } from '../client/src/ui/code-highlight.js';
import { renderObject, renderCodePreview, codeReferenceHints } from '../client/src/model.js';

const shell = readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(shell, { url: 'http://127.0.0.1:5178/#system-effects', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event });
window.HTMLElement.prototype.scrollIntoView = () => {};

const source = '// 说明\n#onGameStart()\nfor (const pet of arena.fightingPets) {\n' +
  '    if (pet.alive > 0) pet.anger += 15\n' +
  '    pet.buff(buff:1003).count + $X + {{Y}}\n' +
  '    "https://example.test/<img src=x onerror=alert(1)>"\n' +
  '    /* 跨行注释\n    #fake(99) */\n}';
const pre = document.createElement('pre');
pre.append(...highlightedCode(source));
assert.equal(pre.textContent, source, '高亮保留全部代码、空白和换行');
assert.equal(pre.querySelector('img'), null, '代码文本不会被解释为 HTML');
assert.equal(pre.querySelector('.preview-hook').textContent, '#onGameStart');
assert.ok([...pre.querySelectorAll('.tok-key')].some(node => node.textContent === 'for'));
assert.ok([...pre.querySelectorAll('.tok-key')].some(node => node.textContent === 'buff'));
assert.ok([...pre.querySelectorAll('.tok-var')].some(node => node.textContent === 'pet'));
assert.ok([...pre.querySelectorAll('.tok-num')].some(node => node.textContent === '15'));
assert.equal(pre.querySelector('.tok-str').textContent, '"https://example.test/<img src=x onerror=alert(1)>"');
assert.deepEqual([...pre.querySelectorAll('.tok-placeholder')].map(node => node.textContent), ['$X', '{{Y}}']);
assert.deepEqual([...pre.querySelectorAll('.preview-comment')].map(node => node.textContent), ['// 说明', '/* 跨行注释\n    #fake(99) */']);
assert.equal(pre.querySelectorAll('.preview-hook').length, 1, '注释里的伪事件不高亮为事件');
for (const code of ['', '"末尾转义\\', '/* 未闭合\n注释', '"a\\\\" // 真注释', '`模板 // 字符串`\n// 真注释', 'self.hp += 1\r\n']) {
  pre.replaceChildren(...highlightedCode(code));
  assert.equal(pre.textContent, code);
}

const block = { hook: 'onGameStart', args: {}, code: 'for (const pet of arena.fightingPets) {\n    pet.anger += 15\n}' };
const effectCode = 'if (skill.id == skill:10761) {\n    let other = skill:10774;\n}\n' +
  'let text = "skill:10761";\n/* skill:10774 */\n// skill:10761';
const fixture = { version: 1, name: '高亮测试', hooks: [{ key: 'onGameStart', params: [] }], functions: [],
  effects: [{ key: 'special_trick', name: '戏法', params: [],
    blocks: [{ hook: 'onGameStart', args: {}, code: effectCode }] }],
  skills: [{ key: 'skill:10761', name: '戏法一式', effects: [] }, { key: 'skill:10774', name: '戏法零式', effects: [] }],
  systemEffects: [{ key: 'system:1', name: '初始怒气', tips: '', effects: [block] }] };
globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify(fixture) });
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 150));
const snapshot = store.exportJson();
const previews = [...document.querySelectorAll('#view .preview')];
assert.equal(previews.length, 2, '效果编辑和生成结果各有代码预览');
assert.equal(previews[0].textContent, block.code);
assert.equal(previews[1].textContent, renderObject(store.ws, store.ws.objects.find(item => item.kind === 'system')));
for (const preview of previews) {
  for (const cls of ['tok-key', 'tok-var', 'tok-num']) assert.ok(preview.querySelector('.' + cls), cls);
}
assert.ok(previews[1].querySelector('.preview-hook'));
document.querySelector('#btn-theme').click();
assert.equal(document.documentElement.dataset.theme, 'dark');
assert.equal(store.exportJson(), snapshot, '展示代码高亮不修改配置');
window.location.hash = '#skill-effects';
window.dispatchEvent(new window.Event('hashchange'));
store.setUi({ selectedEffectId: 'special_trick' });
const effectPreview = () => document.querySelector('.effect-block-card .preview');
assert.equal(effectPreview().textContent, renderCodePreview(store.ws, effectCode));
assert.match(effectPreview().textContent, /skill:10761\) \{\/\/skill:10761 戏法一式/);
assert.match(effectPreview().textContent, /let other = skill:10774;\/\/skill:10774 戏法零式/);
assert.ok(effectPreview().textContent.endsWith('let text = "skill:10761";\n/* skill:10774 */\n// skill:10761'), '字符串和注释不追加标注');
assert.equal(document.querySelector('.effect-variables-card'), null);
assert.equal(store.exportJson(), snapshot, '词条预览自动标注也不写回配置');

const hints = codeReferenceHints(store.ws, effectCode);
assert.deepEqual(hints.map(hint => effectCode.slice(hint.start, hint.end)), ['skill:10761', 'skill:10774']);
assert.deepEqual(codeReferenceHints(store.ws, 'skill:99999 + xskill:10761 + skill:10761extra + skill:10761:more'), []);

document.querySelector('.effect-block-card button').click();
const input = document.querySelector('.modal .ce-input');
assert.equal(input.value, effectCode, '编辑时保留原始代码，不插入生成注释');
const spans = [...document.querySelectorAll('.modal [data-code-reference]')];
assert.equal(spans.map(span => span.textContent).join(''), 'skill:10761skill:10774');
spans[0].getClientRects = () => [{ left: 10, right: 60, top: 15, bottom: 36 }];
input.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 20, clientY: 20 }));
assert.equal(input.title, 'skill:10761 戏法一式', '覆盖层上的鼠标也能读取标记名称');
input.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 120, clientY: 20 }));
assert.equal(input.title, '', '离开标记后清除名称提示');
input.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 20, clientY: 20 }));
input.dispatchEvent(new window.MouseEvent('mouseleave'));
assert.equal(input.title, '');
[...document.querySelectorAll('.modal button')].find(button => button.textContent === '取消').click();
store.update(ws => { ws.objects.find(item => item.key === 'skill:10761').name = '新技能名'; });
assert.match(effectPreview().textContent, /\/\/skill:10761 新技能名/, '名称从当前配置实时读取');
assert.equal(store.ws.skillEffects[0].blocks[0].code, effectCode);
assert.equal(Object.hasOwn(store.ws.skillEffects[0], 'variables'), false);

dom.window.close();
console.log('✓ 代码预览高亮、跨行注释、字符串、原文保留和实际页面通过');
