import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createWorkspace, renderInstance, renderObject, validateEffect } from '../client/src/model.js';
import { pruneEffectCode } from '../client/src/code-prune.js';
import { getCompletions } from '../client/src/completion.js';
import { installPetVariables, lowerBuffMethodCalls } from './battle-context.mjs';

const data = JSON.parse(fs.readFileSync(process.argv[2] || new URL('../client/data/demo.json', import.meta.url), 'utf8'));
const ws = createWorkspace(data);
assert.doesNotMatch(JSON.stringify(data), /special_on_critical|ctxIsCritical|hasCriticalHitThisTurn/);
const variants = [
    ['critical_self_physical_attack_up', 'self_physical_attack_up'],
    ['critical_self_rage_restore', 'self_rage_restore'],
    ['critical_buff_apply_opponent', 'buff_apply_opponent'],
    ['critical_self_hp_restore', 'self_hp_restore'],
];
for (const [key, baseKey] of variants) {
    const effect = ws.skillEffects.find(effect => effect.key === key);
    const base = ws.skillEffects.find(effect => effect.key === baseKey);
    assert.equal(effect.name, base.name);
    assert.equal(Object.hasOwn(effect, 'kind'), false);
    assert.deepEqual(effect.conditions, ['本轮次暴击']);
    assert.deepEqual(data.skillEffects.find(item => item.key === key).params, data.skillEffects.find(item => item.key === baseKey).params);
    assert.equal(effect.group, 'skill-default-this');
    assert.deepEqual(validateEffect(ws, effect), []);
    assert.deepEqual(effect.blocks.map(block => [block.hookCode, block.hookArgs]), [['onSkillDefault', { target: 'this', when: 'critical' }]]);
    assert.doesNotMatch(effect.blocks[0].code, /currentTurnCritical/);
    assert.doesNotMatch(effect.blocks[0].code, /skill\.id|skill:\d+/);
}
assert.ok(!ws.extendedFunctions.some(fn => fn.code === 'currentTurnCritical'));
assert.deepEqual(getCompletions(ws, { code: 'currentTurnCrit', cursor: 15, hookCode: 'onSkillDefault' }).items, []);
const fixtures = [
    [10539, 'critical_self_physical_attack_up', '1', [{ effect: 'sure_hit', args: {} }, { effect: 'critical_rate_up', args: { N: '15' } }], () => [['write', 'self', 'atkStage', 3]]],
    [10694, 'critical_self_rage_restore', '20', [], () => [['write', 'self', 'anger', 40]]],
    [10717, 'critical_buff_apply_opponent', 'buff:01001', [], () => [['attachPetBuff', 'oppo', 'buff:01001']]],
    [10726, 'critical_buff_apply_opponent', 'buff:01001', [], () => [['attachPetBuff', 'oppo', 'buff:01001']]],
    [11109, 'critical_self_rage_restore', '15', [], () => [['write', 'self', 'anger', 35]]],
    [11119, 'critical_self_rage_restore', '20', [], () => [['write', 'self', 'anger', 40]]],
    [13226, 'critical_buff_apply_opponent', 'buff:00005', [], () => [['attachPetBuff', 'oppo', 'buff:00005']]],
    [12337, 'critical_self_hp_restore', '50', [{ effect: 'critical_rate_up', args: { N: '20' } }], hp => [['write', 'self', 'hp', hp + 50]]],
];
const references = ws.objects.filter(object => object.effects.some(item => variants.some(([key]) => key === item.effect)));
assert.deepEqual(references.map(object => object.key).sort(), fixtures.map(([id]) => `skill:${id}`).sort());

function execute(id, instance, critical, hp, pruned) {
    const owner = { key: `skill:${id}`, kind: 'skill' };
    const blocks = renderInstance(ws, owner, instance).blocks;
    const code = pruned ? pruneEffectCode('', blocks.map(block => block.code), owner).codes[0] : blocks[0].code;
    const pets = { self: { pid: 1, hp, mhp: 400, anger: 20 }, oppo: { pid: 2, hp, mhp: 400, anger: 20 } };
    const calls = [];
    const context = {};
    installPetVariables(context, pets, () => ({}), { 'self:atk': 2 }, {
        onWrite: (...values) => calls.push(['write', ...values]),
        onBuffChange: (target, buff, operation) => {
            if (operation === 'attach') calls.push(['attachPetBuff', target, buff]);
        },
    });
    const source = lowerBuffMethodCalls(code).replace(/\bskill:(\d+)/g, (_, id) => String(Number(id)))
        .replace(/\bbuff:\d+/g, id => JSON.stringify(id));
    if (blocks[0].hookArgs.when === 'critical' && critical >= 1) {
        vm.runInNewContext(`(() => {\n${source}\n})()`, context);
    }
    return calls;
}
for (const [id, effect, N, preceding, expected] of fixtures) {
    const instance = { effect, args: { N } };
    const skill = ws.objects.find(object => object.key === `skill:${id}`);
    assert.deepEqual(skill.effects, [...preceding, instance], 'Keep surrounding effects and reference order');
    for (const critical of [-1, 0, 1, 2]) for (const hp of [0, 100, 400]) for (const pruned of [false, true]) {
        assert.deepEqual(execute(id, instance, critical, hp, pruned), critical >= 1 ? expected(hp) : [],
            `skill:${id}, critical=${critical}, pruned=${pruned}`);
    }
    const preview = renderObject(ws, skill);
    assert.match(preview, /#onSkillDefault\(this,critical\)\n/);
    assert.ok(!/skill\.id|skill:\d+|let s\b/.test(preview), 'Preview removes branches belonging to other skills');
    assert.deepEqual(execute(99999, instance, 1, 100, false), expected(100), '二星词条不再绑定技能 ID');
}
console.log('✓ 本轮次暴击：8 个技能的暴击触发、引用顺序及裁剪预览通过');
