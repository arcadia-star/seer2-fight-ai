import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { createWorkspace, createEffect, createBlock, renderObject, validateBlock, validateEffect } from '../client/src/model.js';
import { getCompletions } from '../client/src/completion.js';
import { VARIABLES_TS } from '../client/src/battle-variables.js';

const raw = {
  hooks: ['onRoundEnd', 'onSkillDefault', 'onPetAttr'].map(key => ({ key, params: [] })),
  buffEffects: [{
    key: 'buff_vars_shared', name: '印记变量X', params: [{ key: 'X', type: 'default' }], blocks: [
      { hook: 'onRoundEnd', code: 'buff.vars.rounds += 1;' },
      { hook: 'onSkillDefault', code: 'self.hp += buff.vars.rounds + $X; buff.vars.total += 1;' },
    ],
  }],
  buffs: [{ key: 'buff:03001', name: '测试印记', effects: [{ effect: 'buff_vars_shared', args: { X: '1' } }] }],
};
const ws = createWorkspace(raw), effect = ws.buffEffects[0], object = ws.objects[0];
assert.deepEqual(validateEffect(ws, effect), []);
const complete = (code, extra = {}) => getCompletions(ws, { effect, object, hookCode: 'onSkillDefault', code, cursor: code.length, ...extra }).items;

// BuffVars validation & completion
for (const code of ['buff.vars = 1;', 'buff.vars += 1;', '(buff.vars) = 1;']) {
  assert.ok(validateBlock(ws, effect, createBlock({ hook: 'onSkillDefault', code }), { object }).some(item => item.message.includes('只读')), code);
}
for (const code of ['buff.vars.v = 1;', 'buff.vars.v += 1;', 'buff.vars.v -= 1;', "buff.vars['v'] += 1;"]) {
  assert.deepEqual(validateBlock(ws, effect, createBlock({ hook: 'onSkillDefault', code }), { object }), [], code);
}
for (const code of ['buff.vars.v *= 2;', 'buff.vars.v++;', "buff.vars['v'] *= 2;", 'const state = buff.vars; state.v++;']) {
  assert.ok(validateBlock(ws, effect, createBlock({ hook: 'onSkillDefault', code }), { object }).some(item => item.message.includes('只支持')), code);
}
assert.ok(validateBlock(ws, effect, createBlock({ hook: 'onPetAttr', code: 'buff.vars.v += 1;' }), { object }).some(item => item.message.includes('禁止赋值')));
assert.ok(complete('buff.vars.').some(item => item.label === 'rounds' && item.group === '印记自定义变量'));
assert.ok(complete('const state = buff.vars; state.').some(item => item.label === 'rounds'));
assert.ok(complete('let v = 2; v').some(item => item.label === 'v' && item.group === '局部变量'));

// VARIABLES_TS exposes BuffVars and SkillVars and no longer exposes EffectLife / globalLife / roundLife / turnLife
assert.ok(VARIABLES_TS.includes('export interface BuffVars'));
assert.ok(VARIABLES_TS.includes('readonly vars: BuffVars;'));
assert.ok(VARIABLES_TS.includes('export interface SkillVars'));
assert.ok(VARIABLES_TS.includes('readonly vars: SkillVars;'));
assert.ok(VARIABLES_TS.includes('export interface EventSkillContext'));
assert.ok(!/EffectLife|globalLife|roundLife|turnLife/.test(VARIABLES_TS));
assert.match(renderObject(ws, object), /buff\.vars\.rounds \+= 1;/);

// SkillVars validation & completion
const demoData = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const skillWs = createWorkspace({
  hooks: demoData.hooks,
  functions: demoData.functions,
  skillEffects: [{
    key: 'skill_vars_shared', name: '技能变量', params: [], blocks: [
      { hook: 'onSkillAttr', args: { target: 'this', attr: 'priority' }, code: 'changeAttr(add, lazy = () => {\n  skill.vars.round = arena.round;\n  return { ok: true, value: 1 };\n});' },
      { hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'skill.vars.used += 1;' },
    ],
  }],
  skills: [{ key: 'skill:99999', name: '测试技能', effects: [{ effect: 'skill_vars_shared', args: {} }] }],
});
const skillEffect = skillWs.skillEffects[0], skillObject = skillWs.objects[0];
assert.deepEqual(validateEffect(skillWs, skillEffect), []);
const skillComplete = (code, extra = {}) => getCompletions(skillWs, { effect: skillEffect, object: skillObject, hookCode: 'onSkillDefault', code, cursor: code.length, ...extra }).items;
for (const code of ['skill.vars = 1;', 'skill.vars += 1;', '(skill.vars) = 1;']) {
  assert.ok(validateBlock(skillWs, skillEffect, createBlock({ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code }), { object: skillObject }).some(item => item.message.includes('只读')), code);
}
for (const code of ['skill.vars.v = 1;', 'skill.vars.v += 1;', 'skill.vars.v -= 1;', "skill.vars['v'] += 1;"]) {
  assert.deepEqual(validateBlock(skillWs, skillEffect, createBlock({ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code }), { object: skillObject }), [], code);
}
for (const code of ['skill.vars.v *= 2;', 'skill.vars.v++;', "skill.vars['v'] *= 2;", 'const state = skill.vars; state.v++;']) {
  assert.ok(validateBlock(skillWs, skillEffect, createBlock({ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code }), { object: skillObject }).some(item => item.message.includes('只支持')), code);
}
assert.ok(validateBlock(skillWs, skillEffect, createBlock({ hook: 'onPetAttr', args: { target: 'self', attr: 'atk' }, code: 'skill.vars.v += 1;' }), { object: skillObject }).some(item => item.message.includes('禁止赋值')));
assert.ok(validateBlock(skillWs, skillEffect, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'priority' }, code: 'skill.vars.v = 1; changeAttr(add, 1);' }), { object: skillObject }).some(item => item.message.includes('Lazy')));
assert.ok(skillComplete('skill.vars.').some(item => item.label === 'round' && item.group === '技能自定义变量'));
assert.ok(skillComplete('skill.vars.').some(item => item.label === 'used' && item.group === '技能自定义变量'));
assert.ok(skillComplete('const state = skill.vars; state.').some(item => item.label === 'round'));

// Legacy effect.variables migration helper still strips variables field on import
const legacy = createEffect({ key: 'old', variables: 'let v=0;', blocks: [{ hook: 'onSkillDefault', code: 'v += 1; { let v=2; v+=1; } // v\n"v"' }] });
assert.equal(Object.hasOwn(legacy, 'variables'), false);

// Editor removes legacy declaration panel and saves buff.vars code in hook blocks
const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#buff-effects', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, {
  window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event,
  fetch: async () => ({ ok: true, text: async () => JSON.stringify(raw) }),
});
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 40));
assert.equal(document.querySelector('.effect-variables-card'), null);
assert.ok(![...document.querySelectorAll('.card-head h3')].some(node => node.textContent === '共享变量'));
document.querySelector('.effect-block-card button').click();
const input = document.querySelector('.modal .ce-input');
input.value = 'buff.vars.rounds = 100;';
input.dispatchEvent(new window.Event('input', { bubbles: true }));
[...document.querySelectorAll('.modal-foot button')].find(button => button.textContent === '保存').click();
assert.equal(store.ws.buffEffects[0].blocks[0].code, 'buff.vars.rounds = 100;');
store.undo();
assert.match(store.ws.buffEffects[0].blocks[0].code, /buff\.vars\.rounds \+= 1;/);
store.redo();
const exported = store.exportJson();
assert.ok(!Object.hasOwn(JSON.parse(exported).buffEffects[0], 'variables'));
store.importJson(exported);
assert.equal(store.exportJson(), exported);
dom.window.close();
console.log('✓ buff.vars 印记自定义变量读写、只读容器、补全校验、EffectLife 移除及表单编辑通过');
