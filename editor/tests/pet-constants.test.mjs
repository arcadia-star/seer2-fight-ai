import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { PARAM_TYPES, createWorkspace, createParam, createFunction, createBlock, paramOptions, optionKeys, validateBlock, validateInstance, renderCodePreview, codeReferenceHints } from '../client/src/model.js';
import { getCompletions } from '../client/src/completion.js';
import { buildAiPrompt } from '../client/src/ai.js';
import { PET_TYPES, PET_GENDERS } from '../client/src/pet-constants.js';
import { variableContext } from '../client/src/code-variables.js';

const demo = JSON.stringify(loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url)));
const config = JSON.parse(demo);
// Keep parameter editing coverage independent of which generic effects remain in demo.json.
config.skillEffects.push({ key: 'test_gender_power', name: '自身性别为X时，威力增加Y点', group: '测试',
  params: [{ key: 'X', type: 'petGender', options: [] }, { key: 'Y', type: 'default', options: [] }],
  blocks: [{ hook: 'onPetAttr', args: { target: 'self', attr: 'power' }, code: 'if(self.sex==$X){changeAttr(add,$Y)}' }],
});
config.skills.push({ key: 'skill:999999', name: '性别参数测试', effects: [{ effect: 'test_gender_power', args: { X: 'petSex:1', Y: '30' } }] });
config.skillEffects.push({ key: 'test_type_sure_hit', name: '对手为X、Y、Z或A系时，必中', group: '测试',
  params: ['X', 'Y', 'Z', 'A'].map(key => ({ key, type: 'petType', options: [] })),
  blocks: [{ hook: 'onPetAttr', args: { target: 'self', attr: 'hitAssert' },
    code: 'if(oppo.type1==$X||oppo.type1==$Y||oppo.type1==$Z||oppo.type1==$A){changeAttr(set,1)}' }],
});
config.skills.push({ key: 'skill:999998', name: '属性参数测试', effects: [
  { effect: 'test_type_sure_hit', args: { X: 'petType:5', Y: 'petType:11', Z: 'petType:14', A: 'petType:18' } },
] });
assert.deepEqual(PARAM_TYPES.map((type) => type.value), ['default', 'enum', 'skill', 'buff', 'emblem', 'item', 'weather', 'system', 'petGender', 'petType', 'petCharacter']);
assert.equal(new Set(PET_TYPES.map((item) => item.key)).size, PET_TYPES.length);
assert.deepEqual(['petType:5', 'petType:11', 'petType:14', 'petType:18'].map((key) => PET_TYPES.find((item) => item.key === key)?.name), ['风', '超能', '战斗', '特质']);
const ws = createWorkspace(config);
assert.deepEqual(PET_GENDERS.map((item) => item.key), ['petSex:1', 'petSex:2']);
assert.ok(!ws.functions.some(fn => fn.code === 'isPetGender'));
for (const [type, items] of [['petGender', PET_GENDERS], ['petType', PET_TYPES]]) {
  const param = createParam({ key: 'X', type, options: ['invalid'] });
  assert.equal(param.type, type);
  assert.deepEqual(param.options, [], '常量枚举不复制或自定义可选值');
  assert.deepEqual(paramOptions(ws, param), items.map(({ key, name }) => ({ key, label: name })));
}
const instance = { effect: 'test_gender_power', args: { X: 'petSex:1', Y: '30' } };
assert.deepEqual(validateInstance(ws, instance), []);
assert.ok(validateInstance(ws, { ...instance, args: { ...instance.args, X: '3' } }).some((item) => item.severity === 'error'));
assert.ok(validateInstance(ws, { effect: 'test_type_sure_hit', args: { X: 'petType:99', Y: 'petType:3', Z: 'petType:4', A: 'petType:5' } }).some((item) => item.severity === 'error'));
const code = 'self.sex == ';
const completions = getCompletions(ws, { hookCode: 'onSkillDefault', code, cursor: code.length }).items;
assert.deepEqual(completions.map((item) => item.label), ['petSex:1', 'petSex:2']);
assert.equal(completions[0].detail, '雌性（petSex:1）');
const checkCode = (code) => validateBlock(ws, null, createBlock({
  hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code,
}));
assert.deepEqual(checkCode('self.sex == petSex:1'), []);
assert.deepEqual(checkCode('oppo.sex !== petSex:2'), []);
assert.ok(checkCode('self.sex == petSex:3').some(item => item.message.includes('未知的精灵性别')));
assert.deepEqual(checkCode('"petSex:3"; /* petSex:3 */ // petSex:3'), []);
assert.ok(checkCode('self.sex = petSex:1').some(item => item.message.includes('只读')));
assert.ok(checkCode('isPetGender(self,1)').some(item => item.message.includes('未定义的函数')));
for (const code of ['oppo.sex != petSex:', 'const pet = self; pet.sex === pe',
  'for (const pet of arena.fightingPets) { if (pet.sex == pe']) {
  assert.deepEqual(getCompletions(ws, { hookCode: 'onSkillDefault', code, cursor: code.length }).items.map(item => item.label), ['petSex:1', 'petSex:2']);
}
assert.ok(!getCompletions(ws, { code: 'petS', cursor: 4 }).items.some(item => item.kind === 'enum'));
ws.functions.push(createFunction({ key: 'checkSex', params: [{ key: 'sex', type: 'petGender' }] }));
assert.deepEqual(checkCode('checkSex(petSex:1)'), []);
assert.ok(checkCode('checkSex(petSex:3)').some(item => item.message.includes('收到 petSex:3')));
assert.match(renderCodePreview(ws, 'if (self.sex == petSex:1 || oppo.sex == petSex:2) {}'),
  /\/\/petSex:1 雌性;petSex:2 雄性$/);
assert.equal(renderCodePreview(ws, 'checkSex(\n  petSex:1\n);'), 'checkSex(\n  petSex:1\n);//petSex:1 雌性');
const literalCode = 'let sex = petSex:1;\n"petSex:2"; /* petSex:1 */\n// petSex:2';
assert.equal(renderCodePreview(ws, literalCode), 'let sex = petSex:1;//petSex:1 雌性\n"petSex:2"; /* petSex:1 */\n// petSex:2');
assert.deepEqual(codeReferenceHints(ws, literalCode).map(item => item.label), ['petSex:1 雌性']);
ws.functions.push(createFunction({ key: 'checkType', params: [{ key: 'type', type: 'petType' }] }));
assert.deepEqual(checkCode('checkType(petType:21)'), []);
assert.deepEqual(checkCode('checkType(petType:22)'), []);
assert.deepEqual(checkCode('checkType(petType:23)'), []);
assert.ok(checkCode('checkType(petType:24)').some((item) => item.message.includes('收到 petType:24')));
assert.ok(checkCode('checkType(-1)').some((item) => item.message.includes('收到 -1')));
assert.ok(checkCode('checkType(petSex:1)').some(item => item.message.includes('收到 petSex:1')));
assert.deepEqual(checkCode('oppo.type1 == petType:5 || self.type2 === petType:11'), []);
assert.ok(checkCode('oppo.type1 == petType:24').some(item => item.message.includes('未知的精灵属性')));
assert.ok(checkCode('oppo.type1 == petType:-1').some(item => item.message.includes('未知的精灵属性')));
assert.deepEqual(checkCode('"petType:24"; /* petType:24 */ // petType:24'), []);
for (const code of ['oppo.type1 == ', 'self.type2 != petType:', 'const pet = oppo; pet.type1 === pe',
  'for (const pet of arena.fightingPets) { if (pet.type2 == pe']) {
  const items = getCompletions(ws, { hookCode: 'onSkillDefault', code, cursor: code.length }).items;
  assert.deepEqual(new Set(items.map(item => item.label)), new Set(PET_TYPES.map(item => item.key)));
  assert.equal(items.find(item => item.label === 'petType:5').detail, '风（petType:5）');
}
assert.ok(!getCompletions(ws, { code: 'petT', cursor: 4 }).items.some(item => item.kind === 'enum'));
const scalarContext = variableContext('let type = petType:5;');
assert.equal(scalarContext.expressionType('type'), 'number');
const typeCode = 'if (oppo.type1 == petType:5 || oppo.type2 == petType:11 || self.type1 == petType:5) {}';
assert.equal(renderCodePreview(ws, typeCode), typeCode + '//petType:5 风;petType:11 超能');
assert.equal(renderCodePreview(ws, 'checkType(\n  petType:5\n);'), 'checkType(\n  petType:5\n);//petType:5 风');
const typeLiteralCode = 'let type = petType:5;\n"petType:11"; /* petType:14 */\n// petType:18';
assert.equal(renderCodePreview(ws, typeLiteralCode), 'let type = petType:5;//petType:5 风\n"petType:11"; /* petType:14 */\n// petType:18');
assert.deepEqual(codeReferenceHints(ws, typeLiteralCode).map(item => item.label), ['petType:5 风']);
assert.deepEqual(codeReferenceHints(ws, 'xpetType:5 + petType:5more + petType:5:more + petType:24'), []);
const prompt = buildAiPrompt({ promptTemplate: '{{effectsCatalog}}' }, ws, ws.objects[0]);
const promptEffects = JSON.parse(prompt.slice(0, prompt.indexOf('\n\n只返回')));
assert.deepEqual(promptEffects.find((effect) => effect.key === 'test_gender_power').params[0].options,
  PET_GENDERS.map(({ key, name }) => ({ key, label: name })), 'AI 上下文包含性别的数值和名称');
assert.deepEqual(promptEffects.find((effect) => effect.key === 'test_type_sure_hit').params[0].options,
  PET_TYPES.map(({ key, name }) => ({ key, label: name })), 'AI 上下文包含属性的数值和名称');

const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#pet-types', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, {
  window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event,
  fetch: async () => ({ ok: true, text: async () => JSON.stringify(config) }),
});
window.HTMLElement.prototype.scrollIntoView = () => {};
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise((resolve) => setTimeout(resolve, 350));

const view = () => document.querySelector('#view');
const rows = () => [...view().querySelectorAll('tbody tr')];
const search = (query) => {
  const input = view().querySelector('.search-input');
  input.value = query;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
};
const navigate = (kind) => document.querySelector(`[data-enum-tab="${kind}"]`).click();
const snapshot = store.exportJson();

assert.equal(window.location.hash, '#pet-types');
assert.equal(store.ui.view, 'defs');
assert.equal(store.ui.defTab, 'enums');
assert.equal(document.querySelectorAll('[data-view="effects"] [data-enum-tab]').length, 0);
assert.deepEqual([...document.querySelectorAll('[aria-label="枚举常量"] .tab-label')].map(label => label.textContent),
  ['精灵属性', '精灵性别', '精灵性格', '技能类别', '伤害类别']);
assert.equal(rows().length, 23);
assert.equal(rows()[0].cells[0].textContent, 'petType:1');
assert.equal(view().querySelectorAll('input, select, textarea').length, 1, '常量页只允许搜索，不提供编辑控件');
search('水|火');
assert.deepEqual(rows().map((row) => row.cells[1].textContent), ['水', '火']);

navigate('pet-genders');
assert.equal(window.location.hash, '#pet-genders');
assert.equal(rows().length, 2);
assert.equal(view().querySelector('.search-input').value, '');
search('1');
assert.equal(rows()[0].cells[1].textContent, '雌性');
navigate('pet-types');
assert.equal(view().querySelector('.search-input').value, '水|火');
assert.equal(rows().length, 2);
navigate('pet-genders');
assert.equal(view().querySelector('.search-input').value, '1');
assert.equal(rows().length, 1);
assert.equal(store.exportJson(), snapshot, '只读常量页面不得修改工作区配置');

window.location.hash = '#effects/pet-types';
window.dispatchEvent(new window.Event('hashchange'));
assert.equal(window.location.hash, '#pet-types');
assert.equal(store.ui.enumTab, 'pet-types');
assert.equal(document.querySelector('[data-enum-tab="pet-types"]').classList.contains('active'), true);
const scrollBody = document.querySelector('#view .panel-body');
scrollBody.scrollTop = 87;
navigate('hurt-categories');
document.querySelector('#view .panel-body').scrollTop = 24;
navigate('pet-types');
assert.equal(document.querySelector('#view .panel-body').scrollTop, 87, '四种枚举保留各自滚动位置');
assert.equal(view().querySelector('.search-input').value, '水|火');
document.querySelector('[data-def-tab="hooks"]').click();
document.querySelector('[data-def-tab="enums"]:not([data-enum-tab])').click();
assert.equal(store.ui.enumTab, 'pet-types', '枚举入口返回上次浏览的枚举表');
assert.equal(window.location.hash, '#pet-types');
window.location.hash = '#effects/functions';
window.dispatchEvent(new window.Event('hashchange'));
assert.equal(store.ui.view, 'effects');
assert.equal(store.ui.extensionTab, 'functions', '原扩展函数链接仍保持原目标');
window.location.hash = '#effects/hurt-categories';
window.dispatchEvent(new window.Event('hashchange'));
assert.equal(store.ui.view, 'defs');
assert.equal(store.ui.enumTab, 'hurt-categories');
assert.equal(window.location.hash, '#hurt-categories');

const exported = JSON.parse(snapshot);
assert.equal(exported.skillEffects.find((effect) => effect.key === 'test_gender_power').params[0].type, 'petGender');
assert.equal(exported.skillEffects.find((effect) => effect.key === 'test_type_sure_hit').params[0].type, 'petType');
assert.ok(!exported.functions.some(fn => fn.key === 'isPetGender'));

const { openInstanceEditor } = await import('../client/src/ui/instance-editor.js');
openInstanceEditor(store, 'skill:999999', 0);
let modal = document.querySelector('.modal');
let genderInput = modal.querySelector('.search-select-input');
assert.equal(genderInput.value, '雌性（petSex:1）');
assert.equal(modal.querySelectorAll('input[type="number"]').length, 1, '性别使用选择器，仅威力参数使用数值输入');
genderInput.dispatchEvent(new window.Event('focus'));
const male = [...modal.querySelectorAll('.search-select-option')].find((option) => option.textContent === '雄性（petSex:2）');
assert.ok(male);
male.click();
[...modal.querySelectorAll('button')].find((button) => button.textContent === '保存').click();
assert.equal(store.ws.objects.find((object) => object.key === 'skill:999999').effects[0].args.X, 'petSex:2');

openInstanceEditor(store, 'skill:999998', 0);
modal = document.querySelector('.modal');
assert.equal(modal.querySelectorAll('.search-select-input').length, 4);
const typeInput = modal.querySelector('.search-select-input');
typeInput.dispatchEvent(new window.Event('focus'));
assert.equal(modal.querySelectorAll('.search-select-option').length, 23);
typeInput.value = '地面';
typeInput.dispatchEvent(new window.Event('input', { bubbles: true }));
assert.equal(modal.querySelector('.search-select-option').textContent, '地面（petType:9）');
modal.querySelector('.search-select-option').click();
[...modal.querySelectorAll('button')].find((button) => button.textContent === '保存').click();
assert.equal(store.ws.objects.find((object) => object.key === 'skill:999998').effects[0].args.X, 'petType:9');
window.location.hash = '#skills';
window.dispatchEvent(new window.Event('hashchange'));
store.setUi({ selectedObjectId: 'skill:999999' });
assert.ok(view().querySelector('.instance-name').textContent.includes('雄性'));
store.setUi({ selectedObjectId: 'skill:999998' });
assert.ok(view().querySelector('.instance-name').textContent.includes('地面'));
window.location.hash = '#schema';
window.dispatchEvent(new window.Event('hashchange'));
assert.ok(view().textContent.includes("'petGender'"));
assert.ok(view().textContent.includes("'petType'"));
dom.window.close();
console.log('常量表、参数类型、补全校验、名称标注、枚举选择与标记存储检查通过');
