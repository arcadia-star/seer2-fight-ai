import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createWorkspace, renderInstance, renderObject, validateEffect, validateBlock } from '../client/src/model.js';
import { pruneEffectCode } from '../client/src/code-prune.js';
import { installPetVariables, installExtendedFunctions, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const data = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data), starPower = 'buff:03036';
assert.doesNotMatch(JSON.stringify(data), /special_consecutive_hit|special_consecutive_use|skillHitStreak|skillUseStreak/);
const history = { arena: { round: 5, turn: 2, turnRecords: [] } };
installExtendedFunctions(history, ws);
const own = (round, skill, hit = 1, turn = 1) => ({ round, turn, movePid: 1, skill, hit });
const other = (round, skill, hit = 1, turn = 2) => ({ round, turn, movePid: 2, skill, hit });
for (const [round, records, skillId, hits, uses] of [
    [1, [], 10, 0, 0],
    [2, [own(1, 10)], 10, 1, 1],
    [2, [own(1, 10)], 20, 0, 0],
    [3, [own(1, 10), other(1, 99, 0), own(2, 10)], 10, 2, 2],
    [3, [own(1, 10), own(2, 20)], 20, 1, 1],
    [3, [own(1, 10), own(2, 20)], 10, 0, 0],
    [4, [own(1, 10), own(2, 10, 0), own(3, 10)], 10, 1, 3],
    [3, [own(1, 10), own(2, 10, -1)], 10, 0, 0],
    [3, [own(1, 10), own(2, 10, 0)], 10, 0, 2],
    [2, [own(1, 10), other(1, 99, -1)], 10, 1, 1],
    [4, [own(1, 10)], 10, 0, 0], // switched/passed in rounds 2..3 breaks consecutive streak
    [4, [own(1, 20), own(2, 10, 2), own(3, 10)], 10, 2, 2],
    [3, [own(1, 10), own(2, 10), own(3, 10, 1, 2)], 10, 2, 2], // current turn (round=3, turn=2) skipped
]) {
    history.arena.round = round;
    history.arena.turn = 2;
    history.arena.turnRecords = Object.freeze(records.map(record => Object.freeze({ ...record })));
    assert.equal(history.countConsecutiveHits(1, skillId), hits, JSON.stringify({ round, records, skillId }));
    assert.equal(history.countConsecutiveUses(1, skillId), uses, JSON.stringify({ round, records, skillId }));
}
for (const key of ['countConsecutiveHits', 'countConsecutiveUses']) {
    const fn = ws.extendedFunctions.find(fn => fn.code === key);
    assert.deepEqual(fn.params.map(param => param.key), ['pid', 'skillId']);
    assert.deepEqual(validateBlock(ws, fn, { code: fn.implementation }, { hookless: true }), []);
}
const visited = [];
history.arena.round = 4;
history.arena.turn = 1;
history.arena.turnRecords = new Proxy([own(1, 10), own(2, 10, 0), own(3, 10)], {
    get(target, key) { if (/^\d+$/.test(String(key))) visited.push(Number(key)); return target[key]; },
});
assert.equal(history.countConsecutiveHits(1, 10), 1);
assert.deepEqual(visited, [2, 1], '命中统计在第一次失败时立即停止');

const attr = name => ['onSkillAttr', { target: 'this', attr: name }];
const damage = ['onDamageAttr', { target: 'this', direction: 'dealt', channel: 'attack', stage: 'calculate' }], normal = ['onSkillDefault', { target: 'this', when: 'hit' }];
const hitCount = (n, rate, cap) => n > 0 ? [['changeAttr', 'add', rate * Math.min(n, cap)]] : [];
const fixtures = [
    [10121, 'consecutive_hit_power', { A: '30', B: '3' }, attr('power'), n => hitCount(n, 30, 3)],
    [10123, 'consecutive_hit_critical', { A: '30', B: '3' }, attr('criticalRate'), n => hitCount(n, 30, 3)],
    [10126, 'consecutive_hit_combo', { A: '1', B: '3' }, attr('combo'), n => hitCount(n, 1, 3)],
    [10131, 'consecutive_hit_damage', { A: '50', B: '3' }, damage, n => n > 0 ? [['damageAttr', 'addPct', 50 * Math.min(n, 3)]] : []],
    [10612, 'consecutive_hit_defense_down', { N: '1' }, normal, n => n >= 1 ? [['write', 'oppo', 'defStage', -1]] : []],
    [10613, 'consecutive_hit_speed_down', { N: '1' }, normal, n => n >= 1 ? [['write', 'oppo', 'spdStage', -1]] : []],
    [10076, 'nonconsecutive_self_buff', { N: 'buff:03026' }, normal, n => n === 0 ? [['attachPetBuff', 'self', 'buff:03026']] : []],
    [10083, 'consecutive_use_accuracy', { N: '25' }, attr('accuracyRate'), n => n >= 1 ? [['changeAttr', 'add', 25]] : []],
    [10275, 'consecutive_use_max_hp_restore', { A: '1', B: '4' }, normal, (n, hp, mhp) => [['write', 'self', 'hp', hp + mhp / 4 / (n >= 1 ? 2 : 1)]]],
    [10496, 'consecutive_use_max_hp_restore', { A: '1', B: '4' }, normal, (n, hp, mhp) => [['write', 'self', 'hp', hp + mhp / 4 / (n >= 1 ? 2 : 1)]]],
    ...[10413, 10421, 10500].map(id => [id, 'consecutive_use_restore', { A: id === 10500 ? '125' : '120' }, normal,
        (n, hp) => [['write', 'self', 'hp', hp + (id === 10500 ? 125 : 120) / (n >= 1 ? 2 : 1)]]]),
    [10829, 'consecutive_use_power', { A: '50', B: '2' }, attr('power'), n => n > 0 ? [['changeAttr', 'add', 50 * Math.min(n, 2)]] : []],
    [12329, 'nonconsecutive_self_buff', { N: 'buff:03487' }, normal, n => n === 0 ? [['attachPetBuff', 'self', 'buff:03487']] : []],
    [10166, 'consecutive_hit_side_effect_power_down', { A: '10', B: '20' },
        attr('power'), n => n > 0 ? [['changeAttr', 'sub', Math.min(10 * n, 20), 1]] : []],
    [10172, 'consecutive_hit_side_effect_combo_down', { A: '1', B: '2' },
        attr('combo'), n => n > 0 ? [['changeAttr', 'sub', Math.min(n, 2), 1]] : []],
    [10175, 'consecutive_hit_side_effect_damage_down', { A: '10', B: '2' },
        damage, n => n > 0 ? [['damageAttr', 'subPct', 10 * Math.min(n, 2), 1]] : []],
];
const constants = Object.fromEntries([...data.hooks, ...data.functions].flatMap(def => def.params)
    .filter(param => param.type === 'enum').flatMap(param => param.options).map(value => [value, value]));
const translate = code => lowerBuffMethodCalls(code).replace(/\bskill:(\d+)/g, (_, id) => String(Number(id))).replace(/\bbuff:\d+/g, value => JSON.stringify(value));

function execute(effect, args, id, count, hp, mhp, pruned, options = {}) {
    const owner = { key: `skill:${id}`, kind: 'skill' };
    const blocks = renderInstance(ws, owner, { effect, args }).blocks;
    const codes = pruned ? pruneEffectCode('', blocks.map(block => block.code), owner).codes : blocks.map(block => block.code);
    const pets = { self: { pid: 1, hp, mhp }, oppo: { pid: 2, hp, mhp } };
    const records = [];
    for (let round = 1; round <= count; round++) {
        records.push({ round, turn: 1, movePid: 1, skill: id, hit: 1, damage: options.damage ?? 100 });
        records.push({ round, turn: 2, movePid: 2, skill: 999, hit: 0 });
    }
    const curTurn = { round: count + 1, turn: 1, movePid: 1, skill: id, hit: 1, damage: options.damage ?? 100 };
    let calls;
    const traces = [];
    const context = { ...constants, skill: { id }, min: Math.min, max: Math.max, recoil: 'recoil',
        changeAttr: (op, value) => calls.push(['changeAttr', op, value]),
        dealHurt: (source, target, amount, channel, opts) => {
            const entry = ['dealHurt', source === pets.self ? 'self' : 'oppo', target === pets.self ? 'self' : 'oppo', amount, channel];
            if (opts?.sideEffect) entry.push(opts.sideEffect);
            calls.push(entry);
        },
        arena: { round: count + 1, turn: 1, turnRecords: records, currentTurnRecord: curTurn } };
    installPetVariables(context, pets, (target, id) => (
        id === 'buff:03001'
            ? (options.buffValue ? { value: options.buffValue } : { count: 0 })
            : { count: Number(id === starPower && target === options.starPowerTarget) }
    ), {}, {
        onWrite: (target, field, value) => calls.push(['write', target, field, value]),
        onBuffChange: (target, id, operation, count, round, options) => {
            if (operation !== 'attach') return;
            if (Object.hasOwn(options, 'count') || Object.hasOwn(options, 'value') || Object.hasOwn(options, 'point')) {
                const entry = ['attachPetBuffExt', target, id, 'value', count];
                if (options.sideEffect) entry.push(options.sideEffect);
                calls.push(entry);
            } else calls.push(['attachPetBuff', target, id]);
        },
    });
    let currentHook;
    installSkillAttr(context, { onSettle: (op, value, item) => {
        const entry = [currentHook === 'onDamageAttr' ? 'damageAttr' : 'changeAttr', op, value];
        if (item?.sideEffect) entry.push(item.sideEffect);
        calls.push(entry);
    } });
    installExtendedFunctions(context, ws);
    for (const [index, block] of blocks.entries()) {
        calls = [];
        currentHook = block.hook.code;
        vm.runInNewContext(translate(`(() => {\n${codes[index]}\n})()`), context);
        if (calls.length) traces.push([[block.hook.code, block.hookArgs], calls]);
    }
    return traces;
}
for (const [id, key, args, hook, expected] of fixtures) {
    const skill = ws.objects.find(skill => skill.key === `skill:${id}`);
    const surrounding = id === 10172 ? [{ effect: 'multi_hit', args: { N: '3' } }] : id === 12329 ? [{ effect: 'sure_hit', args: {} }] : [];
    assert.deepEqual(skill.effects, [...surrounding, { effect: key, args }], `skill:${id} preserves other effects`);
    const effect = ws.skillEffects.find(effect => effect.key === key);
    assert.deepEqual(validateEffect(ws, effect), [], key);
    const groups = { onSkillAttr: 'skill-attribute-this', onSkillDefault: 'skill-default-this', onDamageAttr: 'damage-attribute-this' };
    assert.equal(effect.group, groups[hook[0]]);
    for (const n of [0, 1, 2, 3, 4, 10]) for (const [hp, mhp] of [[0, 1], [100, 400], [201, 803]]) for (const pruned of [false, true]) {
        const calls = expected(n, hp, mhp);
        assert.deepEqual(execute(key, args, id, n, hp, mhp, pruned), calls.length ? [[hook, calls]] : [], `skill:${id}, count ${n}, pruned ${pruned}`);
    }
    if (key.includes('_side_effect_')) {
        assert.deepEqual(effect.conditions, ['负作用', '连续命中']);
    }
    assert.doesNotMatch(renderObject(ws, skill), /skill:\d+|let s\b/);
}
assert.deepEqual(data.buffs.find(b => b.key === starPower).effects, [{ effect: 'buff_immune_side_effect', args: {} }]);
assert.ok(!ws.skillEffects.some(effect => effect.key === 'special_blue_orca'));
assert.ok(!data.skills.some(skill => skill.effects.some(ref => ref.effect === 'special_blue_orca')));
assert.deepEqual(data.skills.find(skill => skill.key === 'skill:10169').effects, [{ effect: 'priority_up', args: { N: '1' } }], '先制独立保留');
assert.equal(data.skills.find(skill => skill.key === 'skill:10173').reviewed, true);
const takeDamageBuff = { effect: 'consecutive_hit_side_effect_self_buff_value', args: { N: 'buff:03001', A: '10', B: '20' } };
const recoil = { effect: 'side_effect_self_damage_ratio_on_deal', args: { N: '25' } };
for (const [id, ref, conditions] of [
    [10168, takeDamageBuff, ['负作用', '连续命中']],
    [10173, recoil, ['负作用']],
]) {
    assert.deepEqual(data.skills.find(skill => skill.key === `skill:${id}`).effects, [ref]);
    const effect = ws.skillEffects.find(effect => effect.key === ref.effect);
    assert.deepEqual(validateEffect(ws, effect), []);
    assert.deepEqual(effect.conditions, conditions);
}
for (const pruned of [false, true]) {
    for (const n of [0, 1, 2, 3, 5]) for (const buffValue of [0, 5, 15, 20, 25]) {
        const calls = n >= 1 ? [['attachPetBuffExt', 'self', 'buff:03001', 'value', Math.min(n * 10, Math.max(20 - buffValue, 0)), 1]] : [];
        assert.deepEqual(execute(takeDamageBuff.effect, takeDamageBuff.args, 10168, n, 100, 400, pruned, { buffValue }), calls.length ? [[normal, calls]] : []);
    }
    for (const damage of [-1, 0, 1, 100, 400]) assert.deepEqual(execute(recoil.effect, recoil.args, 10173, 1, 100, 400, pruned, { damage }),
        damage <= 0 ? [] : [[normal, [['dealHurt', 'self', 'self', damage / 4, 'recoil', 1]]]]);
}
assert.deepEqual(ws.skillEffects.find(effect => effect.key === 'consecutive_hit_power').values, { N: '连续命中次数A倍，最多B次' });
assert.deepEqual(ws.skillEffects.find(effect => effect.key === 'consecutive_hit_speed_down').conditions, ['连续命中']);
assert.deepEqual(ws.skillEffects.find(effect => effect.key === 'nonconsecutive_self_buff').conditions, ['非连续使用']);
assert.deepEqual(ws.skillEffects.find(effect => effect.key === 'consecutive_use_accuracy').conditions, ['连续使用']);

const streakArgs = { A: '5', B: '3' };
for (const [effect, args, expected] of [
    ['consecutive_hit_power', streakArgs, ['add', 15]],
    ['consecutive_hit_critical', streakArgs, ['add', 15]],
    ['consecutive_hit_combo', streakArgs, ['add', 15]],
    ['consecutive_use_power', streakArgs, ['add', 15]],
    ['consecutive_hit_side_effect_power_down', { ...streakArgs, B: '20' }, ['sub', 20]],
    ['consecutive_hit_side_effect_combo_down', { ...streakArgs }, ['sub', 15]],
    ['opponent_boosts_critical_rate', { A: '5' }, ['add', 10]],
    ['anger_difference_power', {}, ['add', 40]],
    ['last_damage_lt_150_sure_critical', { A: '150' }, ['add', 1]],
]) {
    const reads = [], changes = [];
    let streak = 0, damage = -1, anger = 0, atkStage = 0;
    const context = {
        add: 'add', sub: 'sub', abs: Math.abs, min: Math.min, max: Math.max,
        skill: { id: 10001 },
        self: { pid: 1, get anger() { reads.push('anger'); return anger; }, buff: () => ({ count: 0, point: 0, value: 0 }), hasBuff: () => false },
        oppo: { anger: 0, defStage: 0, spkStage: 0, spfStage: 0, spdStage: 0,
            get atkStage() { reads.push('atkStage'); return atkStage; } },
        countConsecutiveHits() { reads.push('hits'); return streak; },
        countConsecutiveUses() { reads.push('uses'); return streak; },
        previousRoundDamage() { reads.push('damage'); return damage; },
        changeAttr: (op, value) => changes.push([op, value]),
    };
    const registration = installSkillAttr(context, { defer: true });
    const { code } = renderInstance(ws, { kind: 'skill' }, { effect, args }).blocks[0];
    vm.runInNewContext(translate(code), context);
    assert.deepEqual(reads, [], effect + ' registration must not read live state');
    const [item] = registration.items;
    if (item.condition) assert.equal(item.condition(), false, effect);
    streak = 4;
    damage = 149;
    anger = 40;
    atkStage = 2;
    registration.settle(item);
    assert.deepEqual(changes, [expected], effect + ' settlement must read updated state');
}
console.log('✓ 连续命中/使用记录计数、二星条件/取值、首次阈值、蓝虎鲸五项隔离及累加、自损、先制保留与裁剪前后效果通过');
