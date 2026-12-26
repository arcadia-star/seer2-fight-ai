import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import { allEffects } from '../client/src/model.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { getCompletions } from '../client/src/completion.js';
import { formatCode } from '../client/src/code-format.js';
import { maskNonCode } from '../client/src/code-syntax.js';
import { readFileSync } from 'node:fs';

const dom = new JSDOM('<!doctype html><body></body>');
globalThis.document = dom.window.document;

const { createCodeEditor } = await import('../client/src/ui/code-editor.js');
const ws = {
  hooks: [], effects: [], objects: [{ kind: 'buff', key: 'buff:00002', name: '测试印记' },
    { kind: 'weather', key: 'weather:20002', name: '雨天' }],
  functions: [{
    code: 'setState', hookFilterMode: 'none',
    params: [
      { key: 'operation', type: 'enum', options: ['add', 'sub'] },
      { key: 'target', type: 'enum', options: ['self', 'oppo'] },
    ],
  }, {
    code: 'removeBuff', hookFilterMode: 'none',
    params: [{ key: 'buff', type: 'buff' }],
  }],
};
let changedValue = '';
let completionCalls = 0;
const editor = createCodeEditor({
  complete: (code, cursor) => {
    completionCalls += 1;
    return getCompletions(ws, { hookCode: 'onSkillDefault', code, cursor });
  },
  onChange: (code) => { changedValue = code; },
});
document.body.append(editor.el);
const input = editor.el.querySelector('.ce-input');
const popup = editor.el.querySelector('.ce-complete');

function type(code, cursor = code.length) {
  input.value = code;
  input.setSelectionRange(cursor, cursor);
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}
function choose(label) {
  assert.equal(popup.hidden, false, '采纳前应先显示补全弹窗');
  const row = [...popup.querySelectorAll('.ce-complete-item')]
    .find((item) => item.querySelector('.c-label')?.textContent === label);
  assert.ok(row, `找不到补全项 ${label}`);
  row.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
}
function requestCompletion() {
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }));
}

type('setState(ad');
input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
assert.equal(input.value, 'setState(add,');
assert.equal(input.selectionStart, input.value.length);
assert.equal(popup.hidden, true, '补完参数后不因插入逗号自动触发下一次提示');
type('setState(add,se');
choose('self');
assert.equal(input.value, 'setState(add,self)');
assert.equal(input.selectionStart, input.value.length);
assert.equal(popup.hidden, true);

type('setState(ad, self)', 'setState(ad'.length);
choose('add');
assert.equal(input.value, 'setState(add, self)', '已有逗号不应重复插入');
assert.equal(input.selectionStart, 'setState(add, '.length);
type('setState(add,self)', 'setState(add,se'.length);
choose('self');
assert.equal(input.value, 'setState(add,self)', '应替换整个单词并复用已有右括号');
assert.equal(input.selectionStart, input.value.length);

type('removeBuff(buff:00');
assert.equal(popup.hidden, true, '输入印记编号中的数字不自动提示');
requestCompletion();
choose('buff:00002');
assert.equal(input.value, 'removeBuff(buff:00002)', '带冒号的枚举值应整体替换并补右括号');

type('setSt(', 'setSt'.length);
choose('setState');
assert.equal(input.value, 'setState()', '已有左括号应复用并补齐右括号');
assert.equal(input.selectionStart, 'setState('.length);
assert.equal(popup.hidden, true, '函数补齐括号后不自动提示空参数');

type('setSt');
choose('setState');
assert.equal(input.value, 'setState()', '函数补全应同时插入左右括号');
assert.equal(input.selectionStart, 'setState('.length, '光标应停在括号内');

type('setSt(add,self)', 'setSt'.length);
choose('setState');
assert.equal(input.value, 'setState(add,self)', '已有完整调用不应重复插入括号');
assert.equal(input.selectionStart, 'setState('.length);

input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
assert.equal(popup.hidden, true);
input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }));
assert.equal(popup.hidden, false, 'Ctrl+Space 应重新打开补全');

type('self.bu');
choose('buff');
assert.equal(input.value, 'self.buff()');
assert.equal(input.selectionStart, 'self.buff('.length);
assert.equal(popup.hidden, true, '方法补齐括号后不自动弹出印记列表');
requestCompletion();
choose('buff:00002');
assert.equal(input.value, 'self.buff(buff:00002)');
assert.equal(input.selectionStart, input.value.length);
type('self.buff(buff:00002).co');
choose('count');
assert.equal(input.value, 'self.buff(buff:00002).count');
type('setState(add,self.h)', 'setState(add,self.h'.length);
choose('hp');
assert.equal(input.value, 'setState(add,self.hp)', '成员补全不受外层实参枚举干扰');

const loopPrefix = 'for (const pet of arena.fightingPets) {\n    ';
type(loopPrefix + 'pet.ang\n}', (loopPrefix + 'pet.ang').length);
choose('anger');
assert.equal(input.value, loopPrefix + 'pet.anger\n}', '循环变量在完整代码中补全属性');
type(loopPrefix + 'pet.bu\n}', (loopPrefix + 'pet.bu').length);
choose('buff');
assert.equal(input.value, loopPrefix + 'pet.buff()\n}');
type(loopPrefix + 'pet.buff(bu)\n}', (loopPrefix + 'pet.buff(bu').length);
choose('buff:00002');
assert.equal(input.value, loopPrefix + 'pet.buff(buff:00002)\n}', '复用循环内已有的右括号');
type(loopPrefix + 'pet.buff(buff:00002).co\n}', (loopPrefix + 'pet.buff(buff:00002).co').length);
choose('count');
assert.equal(input.value, loopPrefix + 'pet.buff(buff:00002).count\n}');

type(loopPrefix + 'pet.init.mh\n}', (loopPrefix + 'pet.init.mh').length);
choose('mhp');
assert.equal(input.value, loopPrefix + 'pet.init.mhp\n}');
const buffLoopPrefix = loopPrefix + 'for (const buff of pet.buffs) {\n        ';
type(buffLoopPrefix + 'config.buff(buff.id).ela\n    }\n}', (buffLoopPrefix + 'config.buff(buff.id).ela').length);
choose('elapse');
assert.equal(input.value, buffLoopPrefix + 'config.buff(buff.id).elapse\n    }\n}');
type(buffLoopPrefix + 'buff.ro\n    }\n}', (buffLoopPrefix + 'buff.ro').length);
choose('round');
assert.equal(input.value, buffLoopPrefix + 'buff.round\n    }\n}');

type('arena.wea');
choose('weatherId');
assert.equal(input.value, 'arena.weatherId', '战场成员补全不插入括号');
type('arena.weatherId = weather:2000');
requestCompletion();
choose('weather:20002');
assert.equal(input.value, 'arena.weatherId = weather:20002', '赋值的天气补全不追加函数右括号');
type('if (arena.weatherId == weather:2000) {}', 'if (arena.weatherId == weather:2000'.length);
requestCompletion();
choose('weather:20002');
assert.equal(input.value, 'if (arena.weatherId == weather:20002) {}', '天气比较保留原有括号');

for (const code of [' ', '    ', '\n    ', 'setState( ', 'setState(add, ', 'self. ', 'arena.weatherId = ', 'setState(add,self)\n    ']) {
  type('setSt');
  assert.equal(popup.hidden, false);
  type(code);
  assert.equal(popup.hidden, true, `空白输入应关闭补全：${JSON.stringify(code)}`);
  input.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: ' ', bubbles: true }));
  assert.equal(popup.hidden, true, '松开空格键也不应重新弹出补全');
  assert.equal(input.value, code, '关闭补全不修改输入');
}

type('setState(add, ');
input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }));
assert.equal(popup.hidden, false, '空格后仍可用 Ctrl+Space 主动查看参数补全');
input.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: ' ', ctrlKey: true, bubbles: true }));
assert.equal(popup.hidden, false, '松开快捷键应保留主动打开的补全');
choose('self');
assert.equal(input.value, 'setState(add, self)');

type('setSt');
type('');
input.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Backspace', bubbles: true }));
assert.equal(popup.hidden, true, '删空内容后不弹出全部候选项');

for (const [code, key] of [
  ['self.', '.'], ['$', '$'], ['setState(', '('], ['setState(add,', ','],
  ['removeBuff(buff:', ':'], ['removeBuff(buff:0', '0'], ['removeBuff(buff:9', '9'],
  ['self.hp+', '+'], ['self.hp=', '='], ['_', '_'], ['中', '中'],
]) {
  type('setSt');
  assert.equal(popup.hidden, false);
  type(code);
  assert.equal(popup.hidden, true, `非英文字母不触发补全：${key}`);
  input.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key, bubbles: true }));
  assert.equal(popup.hidden, true, `松开按键不触发补全：${key}`);
}
for (const code of ['a', 'A', 's', 'S', 'z', 'Z', '$X', 'self.h']) {
  const before = completionCalls;
  type(code);
  assert.equal(completionCalls, before + 1, `英文字母触发补全：${code}`);
}
for (const inputType of ['deleteContentBackward', 'deleteContentForward', 'insertFromPaste']) {
  input.value = 'setSt';
  input.setSelectionRange(input.value.length, input.value.length);
  input.dispatchEvent(new dom.window.InputEvent('input', { inputType, data: null, bubbles: true }));
  assert.equal(popup.hidden, true, '删除和粘贴不因光标前剩下字母自动提示');
}
type('self.');
requestCompletion();
assert.equal(popup.hidden, false, '符号后仍可手动提示');
choose('hp');
assert.equal(input.value, 'self.hp');

for (const [before, after] of [
  ['|', '{}'],
  ['if (self.hp > 0) |', 'if (self.hp > 0) {}'],
  ['if (self.hp > 0) |}', 'if (self.hp > 0) {}'],
  ['if (self.hp > 0) |\n}', 'if (self.hp > 0) {\n}'],
  ['if (self.hp > 0) {\n    if (oppo.hp > 0) |\n}', 'if (self.hp > 0) {\n    if (oppo.hp > 0) {}\n}'],
  ['if (self.hp > 0) | // }', 'if (self.hp > 0) {} // }'],
  ['const text = "|"', 'const text = "{"'],
  ["const text = '|'", "const text = '{'"],
  ['// 注释 |', '// 注释 {'],
  ['/* 注释 | */', '/* 注释 { */'],
]) {
  const cursor = before.indexOf('|');
  input.value = before.replace('|', '');
  input.setSelectionRange(cursor, cursor);
  input.setRangeText('{', cursor, cursor, 'end');
  input.dispatchEvent(new dom.window.InputEvent('input', { inputType: 'insertText', data: '{', bubbles: true }));
  assert.equal(input.value, after, `按上下文补齐右花括号：${before}`);
  assert.equal(input.selectionStart, cursor + 1, '光标保留在左括号后');
  assert.equal(input.selectionEnd, cursor + 1);
  assert.equal(changedValue, after, '保存的内容包含自动补齐的括号');
  assert.equal(popup.hidden, true, '输入花括号不弹出无关候选项');
  input.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: '{', bubbles: true }));
  assert.equal(popup.hidden, true, '松开花括号键不重新弹出补全');
}

input.value = '{';
input.setSelectionRange(1, 1);
input.dispatchEvent(new dom.window.InputEvent('input', { inputType: 'insertFromPaste', data: '{', bubbles: true }));
assert.equal(input.value, '{', '粘贴时保留原文');

for (const [before, after] of [
  ['|', '()'],
  ['self.buff|', 'self.buff()'],
  ['if |', 'if ()'],
  ['self.buff|)', 'self.buff()'],
  ['self.buff|\n)', 'self.buff(\n)'],
  ['min(|)', 'min(())'],
  ['min(max|)', 'min(max())'],
  ['min(max|))', 'min(max())'],
  ['if (self.hp > 0) {\n    min|\n}', 'if (self.hp > 0) {\n    min()\n}'],
  ['self.buff| // )', 'self.buff() // )'],
  ['const text = "|"', 'const text = "("'],
  ["const text = '|'", "const text = '('"],
  ['const text = `|`', 'const text = `(`'],
  ['// 注释 |', '// 注释 ('],
  ['/* 注释 | */', '/* 注释 ( */'],
]) {
  const cursor = before.indexOf('|');
  input.value = before.replace('|', '');
  input.setSelectionRange(cursor, cursor);
  input.setRangeText('(', cursor, cursor, 'end');
  input.dispatchEvent(new dom.window.InputEvent('input', { inputType: 'insertText', data: '(', bubbles: true }));
  assert.equal(input.value, after, `按上下文补齐右圆括号：${before}`);
  assert.equal(input.selectionStart, cursor + 1, '光标停在圆括号内');
  assert.equal(input.selectionEnd, cursor + 1);
  assert.equal(changedValue, after, '修改回调包含补齐的圆括号');
  assert.equal(popup.hidden, true, '输入圆括号不触发自动提示');
}
input.value = '(';
input.setSelectionRange(1, 1);
input.dispatchEvent(new dom.window.InputEvent('input', { inputType: 'insertFromPaste', data: '(', bubbles: true }));
assert.equal(input.value, '(', '粘贴左圆括号不补齐');
input.dispatchEvent(new dom.window.InputEvent('input', { inputType: 'insertText', data: '(', isComposing: true, bubbles: true }));
assert.equal(input.value, '(', '输入法组合输入时不补齐');

const formatButton = editor.head.querySelector('.ce-format');
assert.equal(formatButton.textContent, '格式化');
const unformatted = 'let t1=countConsecutiveHits(self.pid)\nif(t1>0){changeAttr(sub,10*min(t1,2))}else{self.hp+=100}';
const formatted = 'let t1 = countConsecutiveHits(self.pid)\nif (t1 > 0) {\n    changeAttr(sub, 10 * min(t1, 2))\n} else {\n    self.hp += 100\n}';
type(unformatted);
formatButton.click();
assert.equal(input.value, formatted);
assert.equal(changedValue, formatted, '格式化使用编辑器的修改回调');
assert.equal(document.activeElement, input, '格式化后继续编辑代码');
assert.equal(popup.hidden, true);
formatButton.click();
assert.equal(input.value, formatted, '重复格式化保持结果一致');

const incomplete = 'if(self.hp>0){';
type(incomplete);
formatButton.click();
assert.equal(input.value, incomplete, '格式化失败不改写原文');
assert.equal(changedValue, incomplete);
assert.match(editor.head.querySelector('[role="status"]').textContent, /尚未闭合/);
assert.equal(editor.head.querySelector('[role="status"]').hidden, false);
type('self.hp+=1');
assert.equal(editor.head.querySelector('[role="status"]').hidden, true, '继续输入清除过期的格式化错误');
formatButton.click();
assert.equal(input.value, 'self.hp += 1');

const literals = 'if(self.buff(buff:01003).count>0){\n\tattachPetBuffExt(oppo,buff:01004,value,$X)//印记 { 说明\noppo.atkStage=0\noppo.spkStage=0\nconst text="  {a,b}  "\n/* 注释 {x,y} */\n}';
const formattedLiterals = formatCode(literals);
for (const text of ['buff:01003', 'buff:01004', '$X', 'oppo.atkStage = 0', '//印记 { 说明', '"  {a,b}  "', '/* 注释 {x,y} */']) {
  assert.ok(formattedLiterals.includes(text), `格式化保留 ${text}`);
}
assert.ok(!formattedLiterals.includes('\t'));
assert.match(formattedLiterals, /\n    attachPetBuffExt/);
assert.equal(formatCode('arena.weatherId=weather:20002'), 'arena.weatherId = weather:20002');
assert.equal(formatCode('if(self.sex==petSex:1){self.hp+=1}'), 'if (self.sex == petSex:1) {\n    self.hp += 1\n}');
assert.equal(formatCode('if(oppo.type1==petType:5){changeAttr(mul,2)}'), 'if (oppo.type1 == petType:5) {\n    changeAttr(mul, 2)\n}');
assert.equal(formatCode('apply({{ X }},$Y)'), 'apply({{ X }}, $Y)');

const checks = [3081, 3083, 3084, 3086, 3087].map(id => `self.buff(buff:${id}).count > 0`);
for (const operator of ['||', '&&']) {
  const source = `if (${checks.join(` ${operator} `)}) {changeAttr(add,25);}`;
  const expected = `if (\n${checks.map((check, index) => `    ${check}${index < checks.length - 1 ? ` ${operator}` : ''}`).join('\n')}\n) {\n    changeAttr(add, 25);\n}`;
  assert.equal(formatCode(source), expected, '长条件每个判断独占一行');
  assert.equal(formatCode(expected), expected, '条件换行在重复格式化后保持稳定');
}
assert.equal(formatCode('if(self.hp>0||oppo.hp>0){self.hp+=1}'), 'if (self.hp > 0 || oppo.hp > 0) {\n    self.hp += 1\n}');
const commentedChecks = `if (${checks.join(' || /* 保留 || 注释 */ ')}) { changeAttr(add,25); }`;
assert.equal((formatCode(commentedChecks).match(/\/\* 保留 \|\| 注释 \*\//g) || []).length, 4);
assert.equal(formatCode(formatCode(commentedChecks)), formatCode(commentedChecks));
for (const operator of ['||', '&&']) for (const stop of [0, 2, 4]) {
  const condition = checks.map((_, index) => `check(${index}, "literal with || and && remains intact")`).join(` ${operator} `);
  const source = `if (${condition}) { self.hp += 1; }`;
  const run = code => {
    const self = { hp: 1 }, log = [];
    new Function('self', 'check', code)(self, index => { log.push(index); return operator === '||' ? index === stop : index !== stop; });
    return { self, log };
  };
  assert.deepEqual(run(formatCode(source)), run(source), '换行保留逻辑运算顺序与短路行为');
}

for (const source of [
  'let x=2;let y=- -x;self.hp+=y',
  'let x=2;let y=+ +x;self.hp+=y',
  'let x=0;for(let i=0;i<3;i++){x+=i}self.hp+=x',
  'if(self.hp>0){self.hp-=2}else{self.hp+=3}',
  'const a={x:2,y:3};self.hp+=a.x+a.y',
  'let x=0;do{x+=1}while(x<3);self.hp+=x',
  'self.hp+=self.hp>0?2:3',
]) {
  const before = { hp: 10 }, after = { hp: 10 };
  new Function('self', source)(before);
  new Function('self', formatCode(source))(after);
  assert.deepEqual(after, before, `格式化不改变运算结果：${source}`);
}

const demo = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const blocks = [...allEffects(demo).flatMap(effect => effect.blocks || []),
  ...['skills', 'buffs', 'emblems', 'features', 'weathers', 'systemEffects'].flatMap(kind =>
    (demo[kind] || []).flatMap(object => (object.effects || []).filter(item => item.code !== undefined)))];
for (const block of blocks) {
  const result = formatCode(block.code);
  assert.equal(maskNonCode(result).replace(/\s/g, ''), maskNonCode(block.code).replace(/\s/g, ''), '格式化现有配置仅调整代码空白');
  assert.equal(formatCode(result), result, '现有代码格式化结果稳定');
}

editor.destroy();
dom.window.close();
console.log('代码编辑器补全交互通过');
