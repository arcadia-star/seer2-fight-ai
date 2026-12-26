import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { createWorkspace, createEffect, createBlock, validateBlock, validateEffect, renderInstance, renderObject, workspaceStats, allFunctions } from '../client/src/model.js';
import { getCompletions } from '../client/src/completion.js';
import { VARIABLES_TS, variablesForContext } from '../client/src/battle-variables.js';
import { buildAiPrompt, parseAiSuggestions } from '../client/src/ai.js';
import { pruneEffectCode } from '../client/src/code-prune.js';
import { installExtendedFunctions, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const data = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data);
const skill = ws.objects.find(object => object.key === 'skill:10761');
const codeBlock = code => createBlock({ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code });
const trick = createEffect({ key: 'skill_scope_fixture', blocks: [codeBlock('let id = skill.id;')] });
const labels = (code, options = {}) => getCompletions(ws, { hookCode: 'onSkillDefault', code, cursor: code.length, ...options }).items.map(item => item.label);
assert.match(VARIABLES_TS, /readonly id: i32; \/\/ 当前技能 ID/);
assert.match(VARIABLES_TS, /declare const skill: SkillContext;/);
assert.deepEqual(labels('skill.', { effect: trick }), ['category', 'id', 'petType', 'tags', 'ultimate', 'vars', 'hasTag']);
assert.deepEqual(labels('skill.', { object: skill }), ['category', 'id', 'petType', 'tags', 'ultimate', 'vars', 'hasTag']);
assert.ok(labels('ski', { object: skill }).includes('skill'));
assert.deepEqual(labels('const current = skill; current.', { object: skill }), ['category', 'id', 'petType', 'tags', 'ultimate', 'vars', 'hasTag']);
assert.deepEqual(labels('eventSkill.', { hookCode: 'onSkillAttr', object: skill }), ['category', 'id', 'petType', 'tags', 'ultimate', 'hasTag']);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'priority' }, code: 'eventSkill.vars' }), { object: skill }).some(item => item.message.includes('没有属性')));
assert.deepEqual(labels('skill.vars.', { object: ws.objects.find(object => object.key === 'skill:10774') }), ['round', 'trick']);
assert.ok(labels('if (skill.id == skill:1076', { object: skill }).includes('skill:10761'));
assert.deepEqual(validateBlock(ws, trick, codeBlock('skill.id')), []);
assert.deepEqual(validateBlock(ws, null, codeBlock('skill.id'), { object: skill }), []);
assert.ok(validateBlock(ws, trick, codeBlock('skill.id = 1')).some(item => item.message.includes('只读')));
assert.ok(validateBlock(ws, trick, codeBlock('const current = skill; current.id += 1')).some(item => item.message.includes('只读')));
assert.ok(validateBlock(ws, trick, codeBlock('skill.unknown')).some(item => item.message.includes('没有属性')));
assert.ok(!/RoundContext|roundCtx/.test(VARIABLES_TS));
for (const schema of [VARIABLES_TS, variablesForContext()]) {
    assert.ok(!/readContext|writeContext/.test(schema));
}
assert.ok(validateBlock(ws, trick, codeBlock('skill.roundCtx[1]')).some(item => item.message.includes('没有属性')));
for (const method of ['read', 'write']) {
    assert.ok(validateBlock(ws, trick, codeBlock(`skill.${method}(round,skill,1)`)).some(item => item.message.includes('未定义的函数')));
}
for (const name of ['readContext','writeContext']) {
    assert.ok(!allFunctions(ws).some(item => item.code === name));
    assert.ok(!labels(name.slice(0, -1), { object: skill }).includes(name));
    assert.ok(validateBlock(ws, trick, codeBlock(`${name}(round,skill,1)`))
        .some(item => item.message.includes(`未定义的函数：${name}`)));
}
assert.deepEqual(validateEffect(ws, trick), []);
assert.ok(buildAiPrompt({ promptTemplate: '{{variables}}' }, ws, skill).includes('declare const skill:'));

for (const kind of ['buff', 'emblem', 'feature', 'weather', 'system']) {
    const object = { key: `${kind}:1`, kind, effects: [] };
    assert.deepEqual(labels('skill.', { object }), []);
    assert.deepEqual(labels('skill.vars.', { object }), []);
    assert.ok(!labels('ski', { object }).includes('skill'));
    assert.deepEqual(labels('const current = skill; current.', { object }), []);
    assert.ok(!/readContext|writeContext/.test(buildAiPrompt({ promptTemplate: '{{variables}}' }, ws, object)));
    for (const code of ['skill.id', 'skill.vars.trick = 1', 'const current = skill; current.id', 'let current = skill;']) {
        assert.ok(validateBlock(ws, null, codeBlock(code), { object }).some(item => item.message.includes('仅支持')), kind);
    }
    assert.ok(!buildAiPrompt({ promptTemplate: '{{variables}}' }, ws, object).includes('declare const skill:'));
    const reply = JSON.stringify({ suggestions: [{ hook: 'onSkillDefault', args: {}, code: 'let id = skill.id;' }] });
    assert.equal(parseAiSuggestions(reply, ws, object)[0].valid, false);
    const isolated = createWorkspace({ hooks: data.hooks, [kind === 'system' ? 'systemEffects' : `${kind}s`]: [{ ...object,
        effects: [{ hook: 'onSkillDefault', args: {}, code: 'let id = skill.id;' }] }] });
    assert.ok(workspaceStats(isolated).errors > 0, '统计也校验非技能上下文');
}
for (const kind of ['buff', 'weather']) {
    const collection = `${kind}Effects`;
    const isolated = createWorkspace({ hooks: data.hooks, [collection]: [{
        blocks: [{ hook: 'onSkillDefault', code: 'skill.id' }],
    }] });
    const [effect] = isolated[collection];
    assert.deepEqual(getCompletions(isolated, { hookCode: 'onSkillDefault', effect, code: 'skill.', cursor: 6 }).items, []);
    assert.ok(validateEffect(isolated, effect).some(item => item.message.includes('仅支持')));
}
assert.deepEqual(labels('skill.'), []);
assert.deepEqual(labels('skill.', { effect: trick, hookCode: null }), []);
assert.ok(validateBlock(ws, trick, { code: 'skill.id' }, { hookless: true }).some(item => item.message.includes('仅支持')));
assert.deepEqual(validateBlock(ws, null, codeBlock('/* skill.id */\n"skill.id"\nlet skill = self; skill.hp += 1;')), []);
const enumWs = createWorkspace({ hooks: data.hooks, functions: [{ key: 'chooseScope', params: [{ key: 'scope', type: 'enum', options: ['skill'] }] }] });
assert.deepEqual(validateBlock(enumWs, null, codeBlock('chooseScope(skill)')), [], '作用域枚举 skill 不是全局结构体');
assert.deepEqual(validateBlock(ws, null, codeBlock('let id = skill:10761;')), [], '技能数值前缀不是全局变量');
assert.ok(parseAiSuggestions(JSON.stringify({ suggestions: [{ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'let id = skill.id;' }] }), ws,
    { ...skill, effects: [] })[0].valid);
const preview = renderObject(ws, skill);
assert.ok(!/skill:10774|skill:10761|randRange/.test(preview), '固定戏法直接使用二星词条');
assert.ok(!/\bv\b|#onUserReady/.test(preview), '固定戏法的状态恒为 0，移除状态变量与空准备事件');
assert.match(preview, /#onSkillDefault\(this,hit\)\noppo\.attachBuff\(buff:03013,\s*value = 15\)/);
const secondTrickPreview = renderObject(ws, ws.objects.find(object => object.key === 'skill:10763'));
assert.ok(!/\bif\b|\bv\b|#onUserReady|#onSkillAttr/.test(secondTrickPreview));
assert.match(secondTrickPreview, /#onSkillDefault\(this,hit\)\nself\.attachBuff\(buff:03016,\s*value = 50\)[\s\S]+oppo\.attachBuff\(buff:03016,\s*value = 50\)/);
assert.ok(!/readRoundValue|writeRoundValue|readContext|writeContext/.test(preview));

function simulate(id, { hp = 40, first = true, prepare = true, round = 1, rolls = [], skillVars = {}, attrRuns = 1, runAttr = true } = {}) {
    const object = ws.objects.find(item => item.key === `skill:${id}`);
    const marks = {}, calls = [];
    let currentAttr = '', rollIndex = 0;
    const attrs = { priority: 0, accuracy: 0 };
    const varsProxy = new Proxy(skillVars, { get: (target, key) => target[key] ?? 0 });
    const currentSkill = { id, vars: varsProxy, [Symbol.toPrimitive]: () => 'skill' };
    const context = { skill: currentSkill, round: 'round', turn: 'turn', buff: 'buff',
        self: { pid: 1, hp, mhp: 400 }, oppo: { pid: 2, [Symbol.toPrimitive]: () => 'oppo' }, both: 'both', value: 'value', add: 'add', set: 'set',
        arena: { round, turn: 1, turnRecords: first ? [] : [{ round, turn: 0, movePid: 2 }] },
        randRange(a,b) { calls.push(['randRange', a,b]); return rolls[rollIndex++] ?? a; },
        changeAttr(op,value) { attrs[currentAttr] = op === 'add' ? attrs[currentAttr] + value : value; },
    };
    for (const target of ['self', 'oppo']) {
        context[target].attachBuff = (id, { count, point, value } = {}) => {
          const v = value ?? point ?? count ?? 1;
          marks[`${target}:${id}`] = v;
          return v;
        };
    }
    installSkillAttr(context);
    installExtendedFunctions(context, ws);
    const instances = object.effects.map(item => {
        const rendered = item.effect !== undefined ? renderInstance(ws, object, item) : {
            blocks: [{ hook: ws.hooks.find(hook => hook.code === item.hookCode), hookArgs: item.hookArgs, code: item.code }],
        };
        const pruned = pruneEffectCode('', rendered.blocks.map(block => block.code), object);
        const source = `(() => {\n${pruned.variables}\nreturn [${pruned.codes.map(code =>
            `() => {\n${code}\n}`).join(',\n')}];\n})()`;
        const callbacks = vm.runInNewContext(lowerBuffMethodCalls(source).replace(/\b(?:skill|buff):(\d+)/g, (_, value) => String(Number(value))), { ...context });
        return rendered.blocks.map((block, index) => ({ ...block, run: callbacks[index] }));
    });
    const run = hook => {
        for (const block of instances.flat().filter(block => block.hook.code === hook)) {
            currentAttr = block.hookArgs.attr;
            block.run();
        }
    };
    if (prepare) run('onUserReady');
    if (runAttr) for (let i = 0; i < attrRuns; i++) run('onSkillAttr');
    run('onSkillDefault');
    return { marks, attrs, calls, skillVars };
}
assert.deepEqual(simulate(10761).marks, { 'oppo:3013': 15 });
assert.deepEqual(simulate(10763).marks, { 'self:3016': 50, 'oppo:3016': 50 });
assert.equal(simulate(10766).attrs.priority, 1);
assert.deepEqual(simulate(10772).marks, { 'self:3023': 1 });
assert.equal(simulate(10772).attrs.accuracy, 1, '四式保留独立必中效果');
assert.deepEqual(simulate(10772, { hp: 50 }).marks, {}, '严格小于 1/8');
assert.deepEqual(simulate(10772, { first: false }).marks, {});
for (const id of [10761,10763,10766,10772]) {
    const prepared = simulate(id);
    const unprepared = simulate(id, { prepare: false });
    assert.deepEqual(unprepared.marks, prepared.marks, '固定招式直接执行二星词条');
    assert.deepEqual(unprepared.attrs, prepared.attrs);
    assert.deepEqual(prepared.calls, [], '固定招式无需随机抽取');
}
// 戏法零式：按回合懒惰缓存随机戏法到 skill.vars，支持四项戏法分支且同回合不重掷
assert.deepEqual(simulate(10774, { rolls: [1] }), { marks: { 'oppo:3013': 15 }, attrs: { priority: 0, accuracy: 0 }, calls: [['randRange', 1, 4]], skillVars: { round: 1, trick: 1 } });
assert.deepEqual(simulate(10774, { rolls: [2] }), { marks: { 'self:3016': 50, 'oppo:3016': 50 }, attrs: { priority: 0, accuracy: 0 }, calls: [['randRange', 1, 4]], skillVars: { round: 1, trick: 2 } });
assert.deepEqual(simulate(10774, { rolls: [3], attrRuns: 2 }), { marks: {}, attrs: { priority: 2, accuracy: 0 }, calls: [['randRange', 1, 4]], skillVars: { round: 1, trick: 3 } });
assert.deepEqual(simulate(10774, { rolls: [4], hp: 40, first: true }), { marks: { 'self:3023': 1 }, attrs: { priority: 0, accuracy: 0 }, calls: [['randRange', 1, 4]], skillVars: { round: 1, trick: 4 } });
assert.deepEqual(simulate(10774, { rolls: [4], hp: 50, first: true }).marks, {}, '零式四号戏法同样要求严格小于 1/8');
assert.deepEqual(simulate(10774, { rolls: [4], hp: 40, first: false }).marks, {}, '零式四号戏法同样要求先手');
assert.deepEqual(simulate(10774, { rolls: [2], runAttr: false }), { marks: { 'self:3016': 50, 'oppo:3016': 50 }, attrs: { priority: 0, accuracy: 0 }, calls: [['randRange', 1, 4]], skillVars: { round: 1, trick: 2 } });
const persistentVars = {};
const round1 = simulate(10774, { round: 1, rolls: [3], skillVars: persistentVars });
assert.equal(round1.attrs.priority, 1);
assert.equal(round1.calls.length, 1);
const round2 = simulate(10774, { round: 2, rolls: [1], skillVars: persistentVars });
assert.deepEqual(round2.marks, { 'oppo:3013': 15 });
assert.equal(round2.attrs.priority, 0);
assert.equal(round2.calls.length, 1, '进入新回合后重新随机');
assert.ok(!ws.skillEffects.some(effect => ['special_trick', 'special_composite'].includes(effect.key)));
for (const id of [10761,10763,10766,10772,10774]) {
    const object = data.skills.find(item => item.key === `skill:${id}`);
    assert.ok(!object.effects.some(item => item.effect === 'special_trick'));
    assert.equal(typeof object.reviewed, 'boolean');
}
const trickZero = ws.objects.find(item => item.key === 'skill:10774');
assert.deepEqual(trickZero.effects.map(item => item.hookCode), ['onSkillAttr', 'onSkillDefault']);
assert.equal(trickZero.reviewed, false);
assert.match(renderObject(ws, trickZero), /skill\.vars\.round[\s\S]+skill\.vars\.trick/);
assert.deepEqual(ws.objects.find(item => item.key === 'skill:11013').effects, [{ effect: 'repeat_last_skill_effects', args: {} }]);

// The custom-effect modal passes its owner into completion and diagnostics.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node,
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window) });
const { openCustomEffectEditor } = await import('../client/src/ui/custom-effect-editor.js');
const store = { ws, update() {} };
for (const object of [skill, ws.objects.find(object => object.kind === 'buff')]) {
    openCustomEffectEditor(store, object.key, null, { objectMode: true });
    const modal = document.querySelector('.modal');
    const hookSelect = modal.querySelector('.hook-select');
    assert.ok(!Array.from(hookSelect.options).some(option => ['onSkillHit', 'onSkillLoose'].includes(option.value)));
    hookSelect.value = 'onSkillDefault';
    hookSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    const [target, when] = modal.querySelectorAll('.field-grid select');
    assert.deepEqual(Array.from(target.options, option => option.value), object.kind === 'skill' ? ['this'] : ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any']);
    assert.deepEqual(Array.from(when.options, option => option.value), ['any', 'hit', 'miss', 'critical']);
    assert.equal(when.value, 'hit');
    const input = modal.querySelector('.ce-input');
    input.value = 'skill.';
    input.setSelectionRange(6,6);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true }));
    assert.equal(modal.querySelector('.ce-complete').textContent.includes('id'), object.kind === 'skill');
    input.value = 'skill.id';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    input.dispatchEvent(new window.Event('blur'));
    assert.equal(modal.querySelector('.ce-diag').textContent.includes('仅支持'), object.kind !== 'skill');
    [...modal.querySelectorAll('button')].find(button => button.textContent === '取消').click();
}
dom.window.close();
console.log('✓ 技能上下文变量的补全、只读、隔离、AI 校验及戏法配置切换通过');
