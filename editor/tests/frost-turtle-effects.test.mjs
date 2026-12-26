import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { installSkillAttr } from './battle-context.mjs';
import { createWorkspace, normalizeWorkspace, renderInstance, renderObject, validateEffect } from '../client/src/model.js';
import { pruneEffectCode, hasExecutableCode } from '../client/src/code-prune.js';

const data = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data);
const previousCap = normalizeWorkspace({
    hooks: data.hooks,
    functions: [{ key: 'changeAttr', params: [{ key: 'operation', type: 'enum', options: ['nlt', 'ngl'] }] }],
    skills: [{ key: 'skill:1', effects: [
        { hook: 'onSkillAttr', args: { target: 'this', attr: 'power' }, code:
            'changeAttr(ngl, 65); changeAttr("ngl", 60); // ngl' },
        { hook: 'onSkillAttr', args: { target: 'this', attr: 'power' }, code:
            'changeAttr(set, ctx => min(ctx.current, 65))' },
    ] }],
});
assert.deepEqual(previousCap.functions[0].params[0].options.map(option => option.key), ['nlt', 'ngt']);
assert.deepEqual(previousCap.objects[0].effects.map(block => block.code), [
    'changeAttr(ngt, 65); changeAttr("ngt", 60); // ngl',
    'changeAttr(ngt, 65)',
]);
const references = {
    10663: [{ effect: 'self_max_hp_power_add', args: { A: '600' } }, { effect: 'power_maximum', args: { N: '65' } }],
    10666: [{ effect: 'self_max_hp_bonus_damage_cap', args: { A: '589', B: '80' } }],
};
assert.ok(!ws.skillEffects.some(effect => effect.key === 'special_frost_turtle'));
for (const { effect: key } of Object.values(references).flat()) {
    const effect = ws.skillEffects.find(effect => effect.key === key);
    assert.equal(Object.hasOwn(effect, 'kind'), false);
    assert.equal(effect.group, effect.blocks[0].hookCode === 'onSkillAttr' ? 'skill-attribute-this' : 'damage-attribute-this');
    assert.deepEqual(validateEffect(ws, effect), []);
}

function execute(id, mhp, basePower, pruned) {
    const skill = ws.objects.find(object => object.key === `skill:${id}`);
    const blocks = (skill?.effects || []).flatMap(item => renderInstance(ws, skill, item).blocks);
    const codes = pruned ? pruneEffectCode('', blocks.map(block => block.code), skill).codes : blocks.map(block => block.code);
    let power = basePower, damage = 37, currentHook;
    const calls = [];
    const context = { self: { mhp }, min: Math.min, max: Math.max, add: 'add', ngt: 'ngt',
        changeAttr: (op, value) => {
            calls.push([currentHook, op, value]);
            if (currentHook[0] === 'onDamageAttr') damage += value;
            else power = op === 'add' ? power + value : Math.min(power, value);
        } };
    installSkillAttr(context);
    for (const [index, block] of blocks.entries()) {
        currentHook = [block.hook.code, block.hookArgs];
        vm.runInNewContext(`(() => {\n${codes[index]}\n})()`, context);
    }
    return { power, damage, calls, activeBlocks: codes.filter(hasExecutableCode).length };
}
for (const id of [10663, 10666]) {
    const skill = ws.objects.find(object => object.key === `skill:${id}`);
    assert.deepEqual(skill.effects, references[id]);
    for (const mhp of [0, 588, 589, 599, 600, 601, 620, 665, 669, 700, 1000]) for (const basePower of [0, 20, 65, 100]) {
        const power = id === 10663 ? Math.min(basePower + Math.max(mhp - 600, 0), 65) : basePower;
        const bonusDamage = id === 10666 ? Math.min(Math.max(mhp - 589, 0), 80) : 0;
        for (const pruned of [false, true]) {
            const result = execute(id, mhp, basePower, pruned);
            assert.equal(result.power, power, `skill:${id} caps total power, not the added amount`);
            assert.equal(result.damage, 37 + bonusDamage);
            assert.deepEqual(result.calls, id === 10663 ? [
                [['onSkillAttr', { target: 'this', attr: 'power' }], 'add', Math.max(mhp - 600, 0)],
                [['onSkillAttr', { target: 'this', attr: 'power' }], 'ngt', 65],
            ] : [[['onDamageAttr', { target: 'this', direction: 'dealt', channel: 'attack', stage: 'calculate' }], 'add', bonusDamage]]);
            if (pruned) assert.equal(result.activeBlocks, id === 10663 ? 2 : 1);
        }
    }
    const preview = renderObject(ws, skill);
    assert.ok(!/skill\.id|skill:\d+/.test(preview));
    assert.equal(preview.includes('#onSkillAttr'), id === 10663);
    assert.equal(preview.includes('#onDamageAttr(this, channel = attack)'), id === 10666);
}
console.log('✓ 冻气龟：总威力 65 上限、附加伤害 80 上限、事件隔离及裁剪预览通过');
