import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { DAMAGE_CHANNELS, HURT_CATEGORIES } from '../client/src/hurt-constants.js';
import { SKILL_CATEGORIES } from '../client/src/skill-constants.js';
import { PET_TYPES } from '../client/src/pet-constants.js';
import { HURT_EVENT_FIELDS, VARIABLES_TS } from '../client/src/battle-variables.js';
import { EVENT_DAMAGE_FIELDS } from '../client/src/event-types.js';
import { variableContext } from '../client/src/code-variables.js';
import { createWorkspace, createBlock, validateBlock, renderCodePreview, codeReferenceHints, PARAM_TYPES } from '../client/src/model.js';
import { getCompletions } from '../client/src/completion.js';
import { formatCode } from '../client/src/code-format.js';
import { pruneEffectCode } from '../client/src/code-prune.js';
import { buildAiPrompt } from '../client/src/ai.js';

const data = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data);
const complete = (code, hookCode = 'onDamageAttr') => getCompletions(ws, { hookCode, code, cursor: code.length }).items;
const labels = (code, hook) => complete(code, hook).map(item => item.label);
const check = (code, hook = 'onDamageAttr', options) => validateBlock(ws, null, createBlock({
  hook, code,
  args: hook === 'onSkillDefault' ? { target: 'this', when: 'hit' }
    : hook === 'onDamageAttr' ? { target: 'self', direction: 'taken', channel: 'any', stage: 'calculate' }
      : hook === 'onTurnStart' ? { target: 'self' } : {},
}), options);

assert.deepEqual(HURT_CATEGORIES.map(item => item.name), ['物理', '特殊', '必杀', '属性', '固定', '百分比', '真实', '不良', '自损', '印记']);
assert.deepEqual(HURT_CATEGORIES.map(item => item.key), [1, 2, 3, 11, 21, 22, 23, 24, 25, 26].map(value => `hurtCategory:${value}`));
assert.deepEqual(DAMAGE_CHANNELS.map(item => item.key), ['attack', 'fixed', 'percent', 'pure', 'buff', 'recoil', 'reflect']);
assert.deepEqual(SKILL_CATEGORIES.map(({ key, name }) => [key, name]), [
  ['skillCategory:1', '物理'], ['skillCategory:2', '特殊'], ['skillCategory:4', '属性'],
  ['skillCategory:80', '必杀'], ['skillCategory:81', '合体'],
]);
assert.deepEqual(new Set(labels('eventSkill.category == ', 'onSkillAttr')), new Set(SKILL_CATEGORIES.map(item => item.key)));
assert.deepEqual(new Set(labels('currentAction.category == ', 'onSkillDefault')), new Set(SKILL_CATEGORIES.map(item => item.key)));
assert.ok(check('eventSkill.category != hurtCategory:11', 'onSkillAttr').some(item => item.message.includes('使用 skillCategory:')));
assert.ok(check('eventDamage.category == skillCategory:4').some(item => item.message.includes('使用 hurtCategory:')));
assert.ok(check('eventSkill.category == skillCategory:3', 'onSkillAttr').some(item => item.message.includes('未知的技能类别')));
assert.equal(variableContext('const category = skillCategory:81;').expressionType('category'), 'number');
const skillCategoryCode = 'if (skill.category == skillCategory:80) {}';
assert.equal(formatCode(skillCategoryCode), 'if (skill.category == skillCategory:80) {}');
assert.equal(renderCodePreview(ws, skillCategoryCode), skillCategoryCode + '//skillCategory:80 必杀');
assert.deepEqual(pruneEffectCode('', ['if (skillCategory:80 == skillCategory:81) { changeAttr(add, 1); }'],
  { kind: 'skill', key: 'skill:1' }).codes, ['']);
assert.ok(!PARAM_TYPES.some(item => item.value === 'array'), '事件结构体中的数组不恢复词条数组参数类型');
assert.match(VARIABLES_TS, /export interface HurtEvent \{/);
assert.match(VARIABLES_TS, /export interface EventDamageContext \{/);
assert.doesNotMatch(VARIABLES_TS, /declare const hurtEvent:/);
assert.match(VARIABLES_TS, /declare const eventDamage: EventDamageContext;/);
const hurtSchema = VARIABLES_TS.match(/export interface HurtEvent \{([\s\S]*?)\n\}/)[1];
assert.match(hurtSchema, /readonly damage: i32;/);
assert.match(hurtSchema, /readonly blocked: i32;/);
assert.doesNotMatch(hurtSchema, /#\[op/);
assert.deepEqual(HURT_EVENT_FIELDS.map(field => field.key), ['targetPid', 'sourcePid', 'sourceBuffId', 'channel', 'category', 'petTypes', 'critical', 'damage', 'blocked', 'shieldBlocked']);
assert.deepEqual(new Set(labels('eventDamage.')), new Set(EVENT_DAMAGE_FIELDS.map(field => field.key)));
assert.ok(labels('eventD').includes('eventDamage'));
assert.deepEqual(new Set(labels('eventDamage.category == ')), new Set(HURT_CATEGORIES.map(item => item.key)));
assert.deepEqual(new Set(labels('eventDamage.channel == ')), new Set(DAMAGE_CHANNELS.map(item => item.key)));
assert.deepEqual(labels('eventDamage.sourceBuffId == buff:01003'), ['buff:01003']);
assert.deepEqual(new Set(labels('eventDamage.petTypes[0] === pe')), new Set(PET_TYPES.map(item => item.key)));
assert.deepEqual(new Set(labels('const event = eventDamage; event.category !== ')), new Set(HURT_CATEGORIES.map(item => item.key)));
assert.deepEqual(labels('const event = eventDamage; event.'), labels('eventDamage.'));
assert.equal(variableContext('const category = hurtCategory:1;').expressionType('category'), 'number');
assert.equal(variableContext('eventDamage.petTypes[0]').expressionType('eventDamage.petTypes[0]'), 'number');
const valid = 'if (eventDamage.category == hurtCategory:1 && eventDamage.channel == attack) {\n' +
  '    let critical = eventDamage.critical;\n    let types = eventDamage.petTypes;\n}';
assert.deepEqual(check(valid), []);
for (const hook of ['onSkillDefault', 'onPetAttr', 'onTurnStart', '']) {
  assert.ok(!labels('eventD', hook).includes('eventDamage'), hook);
  assert.deepEqual(labels('eventDamage.', hook), [], hook);
  assert.deepEqual(labels('const event = eventDamage; event.', hook), [], hook);
  assert.ok(check(valid, hook).some(item => item.severity === 'error' && item.message.includes('onDamageAttr')), hook);
}
assert.deepEqual(labels('eventDamage.', null), []);
assert.ok(check('eventDamage.channel', 'onDamageAttr', { hookless: true }).some(item => item.message.includes('onDamageAttr')));
assert.deepEqual(check('const eventDamage = 1; eventDamage;', 'onSkillDefault'), [], '同名局部变量不当成内置事件');
assert.deepEqual(check('/* eventDamage.channel */\n"eventDamage.category"\n// eventDamage.rawDamage', 'onSkillDefault'), []);
assert.ok(check('eventDamage.unknown').some(item => item.message.includes('没有属性')));
assert.ok(check('eventDamage = 1').some(item => item.message.includes('只读')));
assert.ok(check('eventDamage.critical = 1').some(item => item.message.includes('只读')));
assert.ok(check('let e = eventDamage; e.rawDamage = 1').some(item => item.message.includes('只读')));
assert.ok(check('eventDamage.category == hurtCategory:5').some(item => item.message.includes('未知的伤害类别')));
const code = 'if (eventDamage.category == hurtCategory:1) {}';
assert.equal(renderCodePreview(ws, code), code + '//hurtCategory:1 物理');
assert.deepEqual(codeReferenceHints(ws, code).map(item => item.label), ['hurtCategory:1 物理']);
const fake = '/* hurtCategory:1 */ // hurtCategory:2';
assert.equal(renderCodePreview(ws, fake), fake);
assert.deepEqual(codeReferenceHints(ws, fake), []);
const formatted = formatCode(code);
assert.match(formatted, /hurtCategory:1/);
assert.equal(formatCode(formatted), formatted);
const prompt = buildAiPrompt({ promptTemplate: '{{variables}}' }, ws, ws.objects[0]);
assert.ok(prompt.includes('hurtCategory:11 属性'));
assert.ok(prompt.includes('hurtCategory:26 印记'));
assert.ok(prompt.includes('eventDamage: EventDamageContext'));

const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#hurt-categories', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event, fetch: async () => ({ ok: true, text: async () => JSON.stringify(data) }) });
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 30));
const rows = () => [...document.querySelectorAll('#view tbody tr')];
const navigate = tab => document.querySelector(`[data-enum-tab="${tab}"]`).click();
assert.equal(store.ui.view, 'defs');
assert.equal(store.ui.defTab, 'enums');
assert.equal(store.ui.enumTab, 'hurt-categories');
assert.equal(window.location.hash, '#hurt-categories');
assert.equal(document.querySelector('[data-enum-tab="hurt-types"]'), null, 'hurt-types 枚举页已移除');
assert.deepEqual(rows().map(row => row.cells[1].textContent), HURT_CATEGORIES.map(item => item.name));
const original = store.exportJson();
const input = document.querySelector('#view .search-input');
input.value = '物理|必杀'; input.dispatchEvent(new window.Event('input', { bubbles: true }));
assert.equal(rows().length, 2);
navigate('skill-categories');
assert.equal(window.location.hash, '#skill-categories');
assert.deepEqual(rows().map(row => row.cells[0].textContent), SKILL_CATEGORIES.map(item => item.key));
assert.equal(store.exportJson(), original, '常量表只读，浏览和筛选不改工作区');
document.querySelector('[data-def-tab="functions"]').click();
document.querySelector('[data-def-tab="variables"]').click();
assert.equal(document.querySelector('#view .ts-schema').textContent, VARIABLES_TS);
assert.match(document.querySelector('#view .ts-schema').textContent, /eventDamage: EventDamageContext/);
dom.window.close();
console.log('✓ eventDamage 上下文隔离、伤害通道/类别补全、只读校验与常量页面通过');
