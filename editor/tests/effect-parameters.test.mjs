import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { createWorkspace, renderInstance, validateBlock, validateEffect, validateInstance, workspaceKeyIssues } from '../client/src/model.js';
import { installPetVariables, installExtendedFunctions, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const data = loadWorkspaceFromArg(process.argv[2] || new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data);
assert.deepEqual(workspaceKeyIssues(ws), []);
for (const effect of ws.skillEffects) assert.deepEqual(validateEffect(ws, effect), [], effect.key);
for (const object of ws.objects) {
    for (const item of object.effects) assert.deepEqual(item.effect !== undefined
        ? validateInstance(ws, item) : validateBlock(ws, { params: [] }, item, { object }), [], object.key);
}

const constants = Object.fromEntries([...data.hooks, ...data.functions]
    .flatMap((fn) => fn.params.filter((p) => p.type === 'enum').flatMap((p) => p.options))
    .map((value) => [value, value]));
const translate = (code) => lowerBuffMethodCalls(code).replace(/\b(?:weather|skill|petSex|petType):(\d+)/g, (_, id) => String(Number(id)))
    .replace(/\bbuff:\d+/g, (value) => JSON.stringify(value))
    .replace(/\b(?:atk|def|spk|spf|spd)(?:&(?:atk|def|spk|spf|spd))+\b/g, value => JSON.stringify(value));

function execute(effect, args, options = {}) {
    const instance = { effect, args };
    assert.deepEqual(validateInstance(ws, instance), [], effect);
    const blocks = renderInstance(ws, {}, instance).blocks;
    const calls = [];
    const pets = {
        self: { pid: 1, hp: 100, mhp: 400, sex: 2, type1: 1, type2: 0, ...options.self },
        oppo: { pid: 2, hp: 100, mhp: 400, sex: 2, type1: 1, type2: 0, ...options.oppo },
    };
    const marks = structuredClone(options.marks || {});
    const record = new Map();
    let rollIndex = 0;
    const mark = (target, id) => marks[`${target}:${id}`];
    const context = {
        ...constants,
        recoil: 'recoil',
        dealHurt: (source, target, amount, channel) => calls.push(['dealHurt', source === pets.self ? 'self' : 'oppo', target === pets.self ? 'self' : 'oppo', amount, channel]),
        skill: { id: options.skillId ?? 0 },
        petAttr: (target, attribute) => pets[target][attribute],
        petType: (target) => pets[target].type1,
        ctxReadDamage: () => options.damage ?? 100,
        recordTurnValue: (target, scope, key, value) => record.set(`${target}:${scope}:${key}`, value),
        readTurnValue: (target, scope, key) => record.get(`${target}:${scope}:${key}`) || 0,
        skillUseCount: () => options.useCount ?? 0,
        skillLastMissed: (_pid, id) => id === Number(String(options.missedSkill).replace(/^skill:/, '')),
        min: Math.min,
        max: Math.max,
        abs: Math.abs,
        rand100: (chance) => {
            calls.push(['rand100', chance]);
            return (options.rolls?.[rollIndex++] ?? options.roll ?? 25) <= chance;
        },
        randRange: (minimum, maximum) => {
            calls.push(['randRange', minimum, maximum]);
            return options.random ?? minimum;
        },
    };
    for (const name of ['changeAttr', 'ctxAddDamagePct', 'ctxSubDamagePct', 'ctxChangeDamage', 'clearAbnormalBuffs', 'transferAbnormalBuffs']) {
        context[name] = (...values) => calls.push([name, ...values.map(value =>
            value === pets.self ? 'self' : value === pets.oppo ? 'oppo' : value)]);
    }
    installPetVariables(context, pets, mark, options.states, {
        ensureBuff: (target, id) => marks[`${target}:${id}`] ||= {},
        onBuffChange: (target, id, operation, count, round, options) => {
            if (operation !== 'attach') return;
            const hasNumeric = Object.hasOwn(options, 'count') || Object.hasOwn(options, 'point') || Object.hasOwn(options, 'value');
            calls.push(hasNumeric ? ['attach', target, id, count] : ['attach', target, id]);
        },
        onWrite: (target, field, value) => calls.push(['write', target, field, value]),
        onBuffWrite: (target, id, field, value) => calls.push(['buffWrite', target, id, field, value]),
    });
    let weatherId = Number(String(options.weather || 0).replace(/^weather:/, ''));
    const streakLen = options.streak || 0;
    const baseRound = options.turn ?? (options.switched ? 3 : 1);
    const round = streakLen > 0 ? Math.max(baseRound, streakLen + 1) : baseRound;
    const previousRecords = Array.from({ length: streakLen }, (_, idx) => ({ round: round - streakLen + idx, turn: 1, movePid: pets.self.pid, skill: options.skillId || 0, hit: 1, damage: options.previousDamage ?? -1 }));
    if (round > 1 && options.previousDamage !== undefined && !previousRecords.length) previousRecords.push({ round: round - 1, turn: 0, movePid: pets.self.pid, damage: options.previousDamage });
    if (options.switched && !options.firstUse && !previousRecords.some(record=>record.round>=2&&record.skill===(options.skillId||0))) previousRecords.push({round:2,turn:0,movePid:pets.self.pid,skill:options.skillId||0});
    const currentRecord = { round, turn: 1, movePid: pets.self.pid, skill: options.skillId || 0, hit: 1, combo: options.combo ?? 1, damage: options.damage ?? 100 };
    context.arena = { round, turn: 1,
        appearedRecords: options.appearedRecords || [{ round: options.switched ? 2 : 1, pid: pets.self.pid }],
        currentTurnRecord: currentRecord,
        turnRecords: [
            ...previousRecords,
            ...(options.first === false ? [{ round, turn: 0, movePid: pets.oppo.pid }] : []),
            currentRecord,
        ],
        get weatherId() { return weatherId; },
        set weatherId(value) { weatherId = value; calls.push(['weather', value]); } };
    let currentHook;
    installSkillAttr(context, { apply: (op, value) => calls.push([currentHook === 'onDamageAttr' ? 'damageAttr' : 'changeAttr', op, value]) });
    installExtendedFunctions(context, ws);
    for (const name of ['clearAbnormalBuffs', 'transferAbnormalBuffs']) {
        context[name] = (...values) => calls.push([name, ...values.map(value =>
            value === pets.self ? 'self' : value === pets.oppo ? 'oppo' : value)]);
    }
    context.skillUseCount = () => options.useCount ?? 0;
    context.skillLastMissed = (_pid, id) => id === Number(String(options.missedSkill).replace(/^skill:/, ''));
    for (const block of blocks) {
        currentHook = block.hook?.code;
        vm.runInNewContext(translate(`(() => {\n${block.code}\n})()`), context);
    }
    options.inspect?.({ marks, pets });
    return calls;
}

assert.deepEqual(execute('oppo_hp_lt_ratio_physical_defense_down', { A: '2', B: '3', N: '3' }),
    [['write', 'oppo', 'defStage', -3]]);
assert.deepEqual(execute('oppo_hp_lt_ratio_physical_defense_down', { A: '1', B: '4', N: '3' }), []);

// Promoted two-star entries preserve damage rolls, HP ratios and clear-state targets.
for (const hp of [99, 100, 101]) {
    assert.deepEqual(execute('oppo_hp_lt_ratio_damage_pct_up', { A: '1', B: '4', N: '50' }, { oppo: { hp, mhp: 400 } }),
        hp < 100 ? [['damageAttr', 'addPct', 50]] : []);
}
for (const first of [true, false]) {
    assert.deepEqual(execute('acting_first_damage_pct_up', { N: '30' }, { first }), first ? [['damageAttr', 'addPct', 30]] : []);
    assert.deepEqual(execute('acting_last_damage_pct_up', { N: '30' }, { first }), first ? [] : [['damageAttr', 'addPct', 30]]);
}
assert.deepEqual(execute('damage_pct_up', { N: '40' }), [['damageAttr', 'addPct', 40]]);
for (const roll of [1, 10, 11, 100]) {
    assert.deepEqual(execute('chance_damage_pct_up', { N: '300', R: '10' }, { roll }),
        roll <= 10 ? [['rand100', 10], ['damageAttr', 'addPct', 300]] : [['rand100', 10]]);
}
for (const [key, operation] of [['self_has_buff_damage_pct_up', 'addPct'], ['self_has_buff_damage_pct_down', 'subPct']]) {
    for (const target of ['self', 'oppo']) for (const count of [0, 1, 2]) {
        assert.deepEqual(execute(key, { X: 'buff:03053', N: '50' }, { marks: { [`${target}:buff:03053`]: { count } } }),
            target === 'self' && count > 0 ? [['damageAttr', operation, 50]] : []);
    }
}
for (const minimum of ['0', '95', '100']) assert.deepEqual(execute('damage_minimum', { N: minimum }),
    [['damageAttr', 'nlt', Number(minimum)]], '伤害下限通过 nlt 登记');
for (const target of ['self', 'oppo']) for (const count of [0, 1, 2]) {
    assert.deepEqual(execute('self_has_buff_damage_minimum', { X: 'buff:03057', N: '100' }, {
        marks: { [`${target}:buff:03057`]: { count } },
    }), target === 'self' && count > 0 ? [['damageAttr', 'nlt', 100]] : []);
}
assert.deepEqual(execute('random_bonus_damage', { N: '30', M: '70' }, { random: 55 }),
    [['randRange', 30, 70], ['damageAttr', 'add', 55]]);
const conditionalRange = { X: 'buff:03094', N: '30', M: '70' };
assert.deepEqual(execute('opponent_has_buff_random_bonus_damage', conditionalRange), []);
assert.deepEqual(execute('opponent_has_buff_random_bonus_damage', conditionalRange, {
    marks: { 'oppo:buff:03094': { count: 1 } }, random: 70,
}), [['randRange', 30, 70], ['damageAttr', 'add', 70]]);
assert.deepEqual(execute('bonus_damage', { N: '50' }), [['damageAttr', 'add', 50]]);
for (const target of ['self', 'oppo']) for (const count of [0, 1, 2]) {
    assert.deepEqual(execute('opponent_buff_bonus_damage', { X: 'buff:01001', N: '150' }, {
        marks: { [`${target}:buff:01001`]: { count } },
    }), target === 'oppo' && count > 0 ? [['damageAttr', 'add', 150]] : []);
}
const fireSeed = data.skills.find(skill => skill.key === 'skill:10248');
assert.equal(fireSeed.reviewed, true);
assert.deepEqual(fireSeed.effects.find(item => item.effect === 'opponent_buff_bonus_damage').args, { X: 'buff:01001', N: '150' });
for (const anger of [49, 50, 51]) assert.deepEqual(execute('oppo_anger_gt_50_bonus_damage', { A: '50', N: '75' }, { oppo: { anger } }),
    anger > 50 ? [['damageAttr', 'add', 75]] : []);
for (const spd of [79, 80, 81]) assert.deepEqual(execute('self_spd_lt_oppo_bonus_damage', { N: '50' }, { self: { spd }, oppo: { spd: 80 } }),
    spd < 80 ? [['damageAttr', 'add', 50]] : []);
assert.deepEqual(execute('self_hp_restore', { N: '90' }), [['write', 'self', 'hp', 190]]);
assert.deepEqual(execute('self_max_hp_restore_ratio', { N: '1', M: '4' }), [['write', 'self', 'hp', 200]]);
assert.deepEqual(execute('self_max_hp_consume_ratio', { N: '1', M: '4' }), [['write', 'self', 'hp', 0]]);
for (const damage of [-1, 0, 100, 200]) for (const percent of [0, 25, 50]) {
    assert.deepEqual(execute('self_damage_ratio_on_deal', { N: String(percent) }, { damage }),
        damage <= 0 ? [] : [['dealHurt', 'self', 'self', damage * percent / 100, 'recoil']], '自损按当前轮次的已判定伤害走 recoil 通道计算');
}
assert.deepEqual(execute('copy_opponent_boosts', {}, { states: {
    'oppo:atk': 2, 'oppo:def': -1, 'oppo:spk': 0, 'oppo:spf': 3, 'oppo:spd': 1,
    'self:atk': 1, 'self:spf': 5, 'self:spd': -2,
} }), [['write', 'self', 'atkStage', 2], ['write', 'self', 'spfStage', 3], ['write', 'self', 'spdStage', 1]],
    '只复制来源正等级，覆盖目标强化/弱化，不叠加、不清除来源');
for (const atk of [-1, 0, 2]) assert.deepEqual(execute('copy_self_atk_to_spk', {}, { states: {
    'self:atk': atk, 'self:spk': 1,
}, inspect: ({ pets }) => {
    assert.equal(pets.self.atkStage, atk);
    assert.equal(pets.self.spkStage, atk > 0 ? atk : 1);
} }), atk > 0 ? [['write', 'self', 'spkStage', atk]] : []);
const copyAttack = data.skillEffects.find(effect => effect.key === 'copy_self_atk_to_spk');
assert.equal(copyAttack.group, 'skill-default-this');
assert.deepEqual(execute('clear_self_debuffs', {}, { states: {
    'self:atk': -2, 'self:def': 1, 'self:spk': 0, 'self:spf': -1, 'self:spd': 3,
} }), [['write', 'self', 'atkStage', 0], ['write', 'self', 'spfStage', 0]], '解除只清零弱化，不影响强化与零等级');
for (const damage of [-1, 0, 120, 320]) {
    assert.deepEqual(execute('damage_hp_restore_ratio', { N: '1', M: '4' }, { damage }),
        damage < 0 ? [] : [['write', 'self', 'hp', 100 + damage / 4]], '按当前轮次的已判定伤害计算恢复量');
}
for (const [effect, holder] of [
    ['opponent_has_buff_damage_hp_restore_ratio', 'oppo'], ['self_has_buff_damage_hp_restore_ratio', 'self'],
]) for (const target of ['self', 'oppo']) for (const count of [0, 1, 2]) {
    assert.deepEqual(execute(effect, { X: 'buff:01004', N: '3', M: '5' }, {
        damage: 200, marks: { [`${target}:buff:01004`]: { count } },
    }), target === holder && count > 0 ? [['write', 'self', 'hp', 220]] : [], '自身与对手印记条件分别判断，比例仍使用实际伤害');
}
for (const count of [0, 1, 2]) {
    const marks = { 'self:buff:03057': { count } };
    assert.deepEqual(execute('self_has_buff_hp_restore', { X: 'buff:03057', N: '125' }, { marks }), count ? [['write', 'self', 'hp', 225]] : []);
    assert.deepEqual(execute('self_has_buff_self_max_hp_restore_ratio', { X: 'buff:03057', N: '1', M: '4' }, { marks }), count ? [['write', 'self', 'hp', 200]] : []);
}
for (const roll of [1, 50, 51, 100]) assert.deepEqual(execute('chance_self_rage_restore', { N: '20', R: '50' }, { self: { anger: 10 }, roll }),
    roll <= 50 ? [['rand100', 50], ['write', 'self', 'anger', 30]] : [['rand100', 50]]);
for (const [key, state] of [
    ['clear_opponent_boosts', 'atk&def&spk&spf&spd'], ['clear_opponent_defense_boosts', 'def&spf'],
    ['clear_opponent_attack_boosts', 'atk&spk'], ['clear_opponent_speed_boost', 'spd'],
]) {
    for (const value of [-2, 0, 3]) {
        const states = Object.fromEntries(['atk', 'def', 'spk', 'spf', 'spd'].map(field => [`oppo:${field}`, value]));
        assert.deepEqual(execute(key, {}, { states }), value > 0
            ? state.split('&').map(field => ['write', 'oppo', `${field}Stage`, 0]) : [], '只清除指定能力的强化');
    }
}
for (const [key, target, state, type] of [
    ['self_has_buff_clear_opponent_boosts', 'oppo', 'atk&def&spk&spf&spd', 'add'],
    ['self_has_buff_clear_opponent_defense_boosts', 'oppo', 'def&spf', 'add'],
    ['self_has_buff_clear_opponent_spf_boost', 'oppo', 'spf', 'add'],
    ['self_has_buff_clear_self_debuffs', 'self', 'atk&def&spk&spf&spd', 'sub'],
]) {
    const states = Object.fromEntries(['atk', 'def', 'spk', 'spf', 'spd'].map(field => [`${target}:${field}`, type === 'sub' ? -2 : 2]));
    assert.deepEqual(execute(key, { X: 'buff:03057' }, { states }), []);
    assert.deepEqual(execute(key, { X: 'buff:03057' }, { states, marks: { 'self:buff:03057': { count: 1 } } }),
        state.split('&').map(field => ['write', target, `${field}Stage`, 0]));
}
for (const hp of [0, 399, 400, 401]) {
    assert.deepEqual(execute('oppo_hp_ge_ratio_power_multiplier', { N: '2' }, { oppo: { hp, mhp: 400 } }),
        hp >= 400 ? [['changeAttr', 'mul', 2]] : []);
}

assert.deepEqual(execute('consecutive_use_max_hp_restore', { A: '1', B: '4' }), [['write', 'self', 'hp', 200]]);
assert.deepEqual(execute('consecutive_use_restore', { A: '120' }), [['write', 'self', 'hp', 220]]);
for (const streak of [1, 3]) {
    assert.deepEqual(execute('consecutive_use_max_hp_restore', { A: '1', B: '4' }, { streak }), [['write', 'self', 'hp', 150]]);
    assert.deepEqual(execute('consecutive_use_restore', { A: '120' }, { streak }), [['write', 'self', 'hp', 160]]);
}

const weather = { N: 'weather:20002', M: 'weather:20003' };
const weatherEffect = data.skillEffects.find(item => item.key === 'chance_weather_otherwise');
assert.equal(weatherEffect.name, '使环境变为NM天气之一');
assert.deepEqual(weatherEffect.params.map(item => [item.key, item.type]), [['N', 'weather'], ['M', 'weather']]);
assert.deepEqual(execute('change_weather', { N: 'weather:20003' }), [['weather', 20003]]);
for (const roll of [1, 50, 51, 100]) {
    assert.deepEqual(execute('chance_weather_otherwise', weather, { roll }), [['rand100', 50], ['weather', roll <= 50 ? 20002 : 20003]]);
}
const lightShadowSkill = data.skills.find(item => item.key === 'skill:10597');
assert.equal(lightShadowSkill.reviewed, true);
assert.deepEqual(lightShadowSkill.effects.find(item => item.effect === weatherEffect.key).args,
    { N: 'weather:20001', M: 'weather:20009' });
assert.deepEqual(execute('clear_self_abnormal', {}), [['clearAbnormalBuffs', 'self']]);
assert.deepEqual(execute('transfer_self_abnormal', {}), [['transferAbnormalBuffs', 'self', 'oppo']]);
assert.deepEqual(execute('transfer_self_debuffs', {}, { states: {
    'self:atk': -2, 'self:def': 1, 'self:spk': 0, 'self:spf': -1, 'self:spd': 3,
    'oppo:atk': 1, 'oppo:spf': -2,
} }), [
    ['write', 'oppo', 'atkStage', -1], ['write', 'self', 'atkStage', 0],
    ['write', 'oppo', 'spfStage', -3], ['write', 'self', 'spfStage', 0],
], '转移逐项叠加负等级到对手，再清零自身对应弱化');
for (const count of [0,1,3]) {
    let remaining;
    assert.deepEqual(execute('buff_remove_self',{N:'buff:01003'},{
        marks:{'self:buff:01003':{count,round:3},'oppo:buff:01003':{count:2,round:4}},
        inspect:({marks})=>{remaining=marks;},
    }),[]);
    assert.deepEqual(remaining['self:buff:01003'],{count:0,round:0,removed:true},'解除自身印记');
    assert.deepEqual(remaining['oppo:buff:01003'],{count:2,round:4},'不修改对手印记');
}
for (const [key,name,field] of [
    ['every_2_uses_self_speed_up','强化自身速度N级','spdStage'],
    ['every_2_uses_self_special_defense_up','强化自身特防N级','spfStage'],
    ['every_2_uses_self_special_attack_up','强化自身特攻N级','spkStage'],
    ['every_2_uses_self_physical_defense_up','强化自身物防N级','defStage'],
    ['every_2_uses_self_physical_attack_up','强化自身物攻N级','atkStage'],
    ['every_2_uses_power_up','威力加N点',null],
]) {
    const effect=ws.skillEffects.find(effect=>effect.key===key);
    assert.equal(effect.name,name);
    assert.deepEqual(effect.conditions,['使用A次']);
    assert.deepEqual(effect.params.map(param=>param.key),['N','A']);
    assert.equal(effect.group, field ? 'skill-default-this' : 'skill-attribute-this');
    for (const period of [0,1,2,3]) for (let useCount=0;useCount<=8;useCount++) for (const N of ['0','2']) {
        const trigger=(useCount+1)%period===0;
        const expected=field?['write','self',field,Number(N)]:['changeAttr','add',Number(N)];
        assert.deepEqual(execute(key,{N,A:String(period)},{useCount}),trigger?[expected]:[],key+' repeated cycle');
    }
}
assert.equal(ws.skillEffects.find(effect=>effect.key==='transfer_self_debuffs').name,'转移自身弱化');
assert.equal(ws.skillEffects.find(effect=>effect.key==='buff_remove_self').name,'解除自身N印记');
// Combo conditions use this turn's exact hit count; damage history excludes the first turn.
for (const combo of [-1,0,1,2,3,4]) for (const threshold of [0,2,3]) {
    const matches = combo === threshold;
    const A = String(threshold);
    assert.deepEqual(execute('combo_3_buff_apply_opponent', { N: 'buff:01003', A }, { combo }),
        matches ? [['attach','oppo','buff:01003']] : []);
    assert.deepEqual(execute('combo_3_bonus_damage', { N: '70', A }, { combo }),
        matches ? [['damageAttr','add',70]] : []);
    assert.deepEqual(execute('combo_3_self_special_attack_up', { N: '2', A }, { combo }),
        matches ? [['write','self','spkStage',2]] : []);
    assert.deepEqual(execute('combo_3_damage_hp_restore_ratio', { N: '1', M: '4', A }, { combo, damage: 120 }),
        matches ? [['write','self','hp',130]] : []);
}
for (const turn of [0,1,2,3]) for (const previousDamage of [-1,0,149,150,151]) {
    assert.deepEqual(execute('last_damage_lt_150_sure_critical', { A: '150' }, { turn, previousDamage }),
        turn > 1 && previousDamage >= 0 && previousDamage < 150 ? [['changeAttr','add',1]] : []);
    assert.deepEqual(execute('last_damage_gt_150_damage_pct_up', { N: '50', A: '150' }, { turn, previousDamage }),
        turn > 1 && previousDamage > 150 ? [['damageAttr', 'addPct',50]] : []);
}
for (const period of [0,1,2,3]) for (let useCount = 0; useCount <= 8; useCount++) {
    assert.deepEqual(execute('used_before_buff_apply_opponent', { N: 'buff:01002', A: String(period) }, { useCount }),
        (useCount + 1) % period === 0 ? [['attach','oppo','buff:01002']] : [], 'repeated-use condition is periodic');
}
for (const key of ['skill:10732','skill:10738']) {
    const skill = data.skills.find(item=>item.key===key);
    assert.equal(typeof skill.reviewed, 'boolean');
    assert.deepEqual(skill.effects.find(item=>item.effect==='used_before_buff_apply_opponent').args,{N:'buff:01002',A:'2'});
}
const multipleBuffs = { N: 'buff:01003', M: 'buff:01004', L: 'buff:01005' };
assert.deepEqual(execute('buff_apply_three_opponent', multipleBuffs),
    [['attach', 'oppo', 'buff:01003'], ['attach', 'oppo', 'buff:01004'], ['attach', 'oppo', 'buff:01005']], 'N/M/L 按顺序作为三个独立印记传入');
assert.deepEqual(execute('buff_apply_two_self', { N: 'buff:01003', M: 'buff:01004' }),
    [['attach', 'self', 'buff:01003'], ['attach', 'self', 'buff:01004']]);
for (const random of [1, 2, 3]) {
    assert.deepEqual(execute('random_opponent_buff_three', multipleBuffs, { random }),
        [['randRange', 1, 3], ['attach', 'oppo', ['buff:01003', 'buff:01004', 'buff:01005'][random - 1]]],
    '随机三选一的各分支只赋予一个对应印记');
}
for (const roll of [1, 50, 51, 100]) {
    assert.deepEqual(execute('chance_self_buff_otherwise', { N: 'buff:01003', M: 'buff:01004' }, { roll }),
        [['rand100', 50], ['attach', 'self', roll <= 50 ? 'buff:01003' : 'buff:01004']], '二选一固定等概率，不再接收 R');
}
for (const key of ['skill:10307', 'skill:10313']) {
    const object = data.skills.find(item => item.key === key);
    assert.equal(object.reviewed, true);
    assert.deepEqual(object.effects.find(item => item.effect === 'chance_self_buff_otherwise').args,
        { N: 'buff:03053', M: 'buff:03054' });
}

const buffPair = { X: 'buff:01003', Y: 'buff:01004', N: '3' };
assert.deepEqual(execute('opponent_two_buffs_power_multiplier', buffPair, { marks: { 'oppo:buff:01003': { count: 1 } } }), []);
assert.deepEqual(execute('opponent_two_buffs_power_multiplier', buffPair, { marks: {
    'oppo:buff:01003': { count: 1 }, 'oppo:buff:01004': { count: 1 },
} }), [['changeAttr', 'mul', 3]]);
const tieredPower = { X: 'buff:01003', Y: 'buff:01004', A: '2', B: '5' };
for (const [first, second, expected] of [[0, 0, null], [0, 1, null], [1, 0, 2], [1, 1, 5]]) {
    assert.deepEqual(execute('opponent_two_buffs_power', tieredPower, { marks: {
        'oppo:buff:01003': { count: first }, 'oppo:buff:01004': { count: second },
    } }), expected === null ? [] : [['changeAttr', 'mul', expected]], '印记与倍率交换参数名后仍对应各自的分支');
}
assert.deepEqual(execute('self_max_hp_restore_plus_buff_value', { X: 'buff:01003', A: '1', B: '4' }, {
    marks: { 'self:buff:01003': { point: 25 } },
}), [['write', 'self', 'hp', 225]], '比例与印记参数互换时不能覆盖参数值');
const boostedChance = { N: 'buff:01003', X: 'buff:01004', R: '20', S: '80' };
assert.deepEqual(execute('self_buff_chance_up', boostedChance), [['rand100', 20]]);
assert.deepEqual(execute('self_buff_chance_up', boostedChance, { marks: { 'self:buff:01004': { count: 1 } } }),
    [['rand100', 80], ['attach', 'oppo', 'buff:01003']]);
for (const [level, opponentLevel] of [[0, 0], [1, 2], [2, 2], [3, 2]]) for (const roll of [1, 20, 21, 70, 71, 100]) {
    const rate = level > opponentLevel ? 70 : 20;
    assert.deepEqual(execute('level_above_chance_buff_apply_opponent', { N: 'buff:01004', R: '20', S: '70' }, {
        self: { level }, oppo: { level: opponentLevel }, roll,
    }), [['rand100', rate], ...(roll <= rate ? [['attach', 'oppo', 'buff:01004']] : [])], '严格大于时才替换为 S%，只抽一次');
}
const typeCondition = { X: 'petType:5', Y: 'petType:11', Z: 'petType:14', W: 'petType:18' };
for (const type1 of [0, 1, 5, 11, 14, 18, 22]) for (const type2 of [0, 5]) {
    const match = [5, 11, 14, 18].includes(type1), options = { oppo: { type1, type2 } };
    assert.deepEqual(execute('opponent_type_power_multiplier', { N: '4', ...typeCondition }, options),
        match ? [['changeAttr', 'mul', 4]] : []);
    assert.deepEqual(execute('opponent_type_sure_hit', typeCondition, options), match ? [['changeAttr', 'add', 1]] : []);
}
assert.deepEqual(execute('opponent_type_sure_hit', { X: 'petType:1', Y: 'petType:2', Z: 'petType:3', W: 'petType:4' }, {
    oppo: { type1: 4 },
}), [['changeAttr', 'add', 1]], '第四个属性可独立配置');
for (const key of ['self_buff_chance_up', 'consume_self_buff_chance_up']) {
    for (const holder of ['self', 'oppo']) for (const count of [0, 1, 3]) for (const roll of [1, 20, 21, 80, 81, 100]) {
        const rate = holder === 'self' && count > 0 ? 80 : 20;
        assert.deepEqual(execute(key, boostedChance, { roll, marks: { [`${holder}:buff:01004`]: { count } },
            inspect: ({ marks }) => {
                const remaining = marks[`${holder}:buff:01004`].count;
                assert.equal(remaining, key === 'consume_self_buff_chance_up' && holder === 'self' ? 0 : count);
            },
        }), [['rand100', rate], ...(roll <= rate ? [['attach', 'oppo', 'buff:01003']] : [])],
        key + ' 保留基础/提高概率与持有者方向；消耗后即使抽取失败也不返还');
    }
}
for (const roll of [1, 20, 21, 100]) assert.deepEqual(execute('chance_buff_else_buff', {
    X: 'buff:01003', Y: 'buff:01004', R: '20',
}, { roll }), [['rand100', 20], ['attach', 'oppo', roll <= 20 ? 'buff:01003' : 'buff:01004']],
    '取值说明只展示，执行代码仍只抽取一次并使用原来的两个分支');
assert.deepEqual(execute('self_any_three_buffs_power_multiplier', { X: 'buff:01003', Y: 'buff:01004', Z: 'buff:01005', N: '4' }, {
    marks: { 'self:buff:01005': { count: 1 } },
}), [['changeAttr', 'mul', 4]]);
const buffRatio = { X: 'buff:01003', N: 'buff:03018', A: '3', B: '4' };
for (const N of ['buff:03018', 'buff:01004']) for (const mhp of [200, 400, 600]) {
    assert.deepEqual(execute('self_has_buff_apply_self_max_hp_ratio', { ...buffRatio, N }, {
        self: { mhp }, marks: { 'self:buff:01003': { count: 1 } },
    }), [['attach', 'self', N, mhp * 3 / 4]]);
}
assert.deepEqual(execute('self_has_buff_apply_self_max_hp_ratio', buffRatio), []);
assert.deepEqual(execute('self_has_buff_apply_self_max_hp_ratio', buffRatio, {
    marks: { 'oppo:buff:01003': { count: 1 } },
}), []);
const consumedBuffValue = { X: 'buff:01003', N: 'buff:03018', M: '50' };
assert.deepEqual(execute('consume_opponent_buff_apply_self_value', consumedBuffValue), []);
assert.deepEqual(execute('consume_opponent_buff_apply_self_value', consumedBuffValue, {
    marks: { 'self:buff:01003': { count: 2 } },
}), []);
for (const N of ['buff:03018', 'buff:01004']) for (const count of [1, 2, 5]) {
    assert.deepEqual(execute('consume_opponent_buff_apply_self_value', { ...consumedBuffValue, N }, {
        marks: { 'oppo:buff:01003': { count } },
    }), [['attach', 'self', N, 50]]);
}
for (const [key, effect, args] of [
    ['skill:10342', 'consume_opponent_buff_apply_self_value', { X: 'buff:03061', N: 'buff:03018', M: '50' }],
    ['skill:10369', 'self_has_buff_apply_self_max_hp_ratio', { X: 'buff:03057', N: 'buff:03018', A: '1', B: '16' }],
]) {
    const skill = data.skills.find(item => item.key === key);
    assert.equal(skill.reviewed, true);
    assert.deepEqual(skill.effects.find(item => item.effect === effect).args, args);
}

assert.deepEqual(execute('missed_skill_power_multiplier', { X: 'skill:10001', N: '3' }, { missedSkill: 'skill:10001' }),
    [['changeAttr', 'mul', 3]]);
assert.deepEqual(execute('missed_skill_power_multiplier', { X: 'skill:10001', N: '3' }, { missedSkill: 'skill:10819' }), []);
for (const X of ['skill:10819','skill:10823']) {
    assert.deepEqual(execute('missed_skill_buff_apply_self',{X,N:'buff:03143'},{missedSkill:X}),
        [['attach','self','buff:03143']]);
    assert.deepEqual(execute('missed_skill_buff_apply_self',{X,N:'buff:03143'},{missedSkill:'skill:10001'}),[]);
    assert.deepEqual(execute('missed_skill_buff_apply_self',{X,N:'buff:03143'}),[]);
}
for (const first of [false,true]) assert.deepEqual(execute('acting_first_self_buff',{N:'buff:03023'},{first}),
    first?[['attach','self','buff:03023']]:[]);
for (const switched of [false,true]) for (const firstUse of [false,true]) {
    assert.deepEqual(execute('switched_in_first_use_power',{N:'3'},{switched,firstUse}),
        switched&&firstUse?[['changeAttr','mul',3]]:[],'替换上场且首次使用才增加倍率');
}
for (const turn of [0,1,2,5]) assert.deepEqual(execute('first_turn_power',{N:'3'},{turn}),
    turn===1?[['changeAttr','mul',3]]:[]);
assert.deepEqual(execute('weather_self_special_attack_up', { X: 'weather:20003', N: '2' }, { weather: 'weather:20003' }),
    [['write', 'self', 'spkStage', 2]]);
assert.deepEqual(execute('weather_self_special_attack_up', { X: 'weather:20003', N: '2' }, { weather: 'weather:20011' }), []);

assert.deepEqual(execute('opponent_def_boost_power_multiplier', { N: '2' }, { states: { 'oppo:def': 1 } }),
    [['changeAttr', 'mul', 2]]);
assert.deepEqual(execute('opponent_def_boost_power_multiplier', { N: '2' }, { states: { 'oppo:def': -1 } }), []);
for (const [key,state] of [
    ['self_spf_stage_power','self:spf'],['opponent_spf_stage_power','oppo:spf'],['opponent_spk_stage_power','oppo:spk'],
    ['opponent_def_stage_power','oppo:def'],['opponent_atk_stage_power','oppo:atk'],['opponent_spd_stage_power','oppo:spd'],
]) for (const level of [-3,0,4]) for (const A of ['0','7']) {
    assert.deepEqual(execute(key,{A},{states:{[state]:level}}),[['changeAttr','add',Math.max(level,0)*Number(A)]],key);
}
assert.deepEqual(execute('opponent_boosts_critical_rate',{A:'3'},{states:{'oppo:atk':2,'oppo:spd':1,'oppo:spf':-2,'oppo:hit':6,'oppo:eva':6}}),
    [['changeAttr','add',9]],'只合计五项能力的正强化，系数由参数提供');

const detonate = { X: 'buff:03019', N: 'buff:03002', M: '0' };
assert.deepEqual(execute('clear_self_buff_set_opponent_buff_round', detonate, { marks: {
    'self:buff:03019': { count: 3 }, 'oppo:buff:03002': { count: 1, round: 4 },
} }), [['buffWrite', 'oppo', 'buff:03002', 'round', 0]]);
assert.deepEqual(execute('clear_self_buff_set_opponent_buff_round', detonate, { marks: {
    'oppo:buff:03002': { count: 1, round: 4 },
} }), [], '没有种子能量时不能引爆');
assert.deepEqual(execute('clear_self_buff_set_opponent_buff_round', detonate, { marks: {
    'self:buff:03019': { count: 1 },
} }), [], '不能写入并不存在的目标印记');
assert.deepEqual(execute('clear_self_buff_set_opponent_buff_round', { ...detonate, M: '2' }, { marks: {
    'self:buff:03019': { count: 3 }, 'oppo:buff:03002': { count: 1, round: 4 },
} }), [['buffWrite', 'oppo', 'buff:03002', 'round', 2]], '动作参数 M 设置回合，不能误改数量');

for (const [hp, floor, cap] of [[100, '1', 99], [100, '20', 80], [5, '10', 0]]) {
    assert.deepEqual(execute('opponent_hp_floor', { N: floor }, { oppo: { hp } }), [['damageAttr', 'ngt', cap]]);
}
const floorBlock = ws.skillEffects.find(effect => effect.key === 'opponent_hp_floor').blocks[0];
assert.deepEqual([floorBlock.hookCode, floorBlock.hookArgs], ['onDamageAttr', { target: 'this', direction: 'dealt', channel: 'any', stage: 'survive' }]);

const cappedDamage = { A: '1', B: '4', C: '180' };
assert.deepEqual(execute('oppo_hp_ge_ratio_max_hp_bonus_damage_cap', cappedDamage, { oppo: { hp: 400 } }),
    [['damageAttr', 'add', 100]], '满体力边界必须触发');
assert.deepEqual(execute('oppo_hp_ge_ratio_max_hp_bonus_damage_cap', cappedDamage, { oppo: { hp: 1000, mhp: 1000 } }),
    [['damageAttr', 'add', 180]], '仅附加伤害受上限约束');
assert.deepEqual(execute('oppo_hp_ge_ratio_max_hp_bonus_damage_cap', cappedDamage, { oppo: { hp: 399 } }), []);
assert.deepEqual(execute('opponent_has_buff_ignore_defense_boosts', { X: 'buff:03004' }), []);
assert.deepEqual(execute('opponent_has_buff_ignore_defense_boosts', { X: 'buff:03004' }, { marks: {
    'oppo:buff:03004': { count: 1 },
} }), [['changeAttr', 'ngt', 0], ['changeAttr', 'ngt', 0]]);
assert.deepEqual(execute('ignore_defense_boosts', {}), [['changeAttr', 'ngt', 0], ['changeAttr', 'ngt', 0]]);
for (const [key, attrs] of [
    ['opponent_has_buff_ignore_defense_boosts', ['oppoDefStage', 'oppoSpfStage']],
    ['ignore_defense_boosts', ['oppoDefStage', 'oppoSpfStage']],
    ['ignore_opponent_shield', ['ignoreShield']],
]) {
    const effect = ws.skillEffects.find(effect => effect.key === key);
    assert.deepEqual(effect.blocks.map(block => [block.hookCode, block.hookArgs]),
        attrs.map(attr => ['onSkillAttr', { target: 'this', attr }]));
}
assert.deepEqual(execute('opponent_buff_count_multiplier', { N: 'buff:01004' }, { marks: {
    'oppo:buff:01004': { value: 3, round: 2 },
}, inspect: ({ marks }) => assert.deepEqual(marks['oppo:buff:01004'], { value: 6, round: 2 }) }),
    [['buffWrite', 'oppo', 'buff:01004', 'value', 6]], '印记数值翻倍');
assert.deepEqual(execute('opponent_buff_count_set', { N: 'buff:03279', M: '3' }, { marks: {
    'oppo:buff:03279': { count: 1 },
} }), [['buffWrite', 'oppo', 'buff:03279', 'count', 3]], '直接设置已有印记数量');
for (const marks of [{}, { 'oppo:buff:03279': { count: 0, removed: true } }]) {
    assert.deepEqual(execute('opponent_buff_count_set', { N: 'buff:03279', M: '3' }, {
        marks, inspect: result => assert.deepEqual(result.marks, marks),
    }), [], '执行层拒绝给不存在的印记赋值，不创建或激活印记');
}
for (const round of [0, 2]) assert.deepEqual(execute('opponent_buff_round_add', { N: 'buff:01004', M: '3' }, {
    marks: { 'oppo:buff:01004': { count: 1, round } },
}), round > 0 ? [['buffWrite', 'oppo', 'buff:01004', 'round', 5]] : [], '原有回合判断保持不变');
assert.deepEqual(execute('clear_self_buff_apply_opponent_value_rounds', { X: 'buff:03045', N: 'buff:01004', L: '15' }, {
    marks: { 'self:buff:03045': { count: 3 } },
    inspect: ({ marks }) => assert.deepEqual(marks['oppo:buff:01004'], { value: 15, round: 3, removed: false }),
}), [['attach', 'oppo', 'buff:01004', 15], ['buffWrite', 'oppo', 'buff:01004', 'round', 3]],
    '先获得印记，再按清空数量直接增加回合，字段视图实时读取');
assert.deepEqual(execute('clear_self_buff_value_bonus_damage', { X: 'buff:03049' }, { marks: {
    'self:buff:03049': { point: 80 },
} }), [['damageAttr', 'add', 80]], '附加伤害取清空返回的点数');
assert.deepEqual(execute('clear_self_buff_value_bonus_damage', { X: 'buff:03049' }), [['damageAttr', 'add', 0]]);
assert.deepEqual(execute('no_battle_effect', {}), []);

const conditionalStage = { X: 'buff:03070', A: '1', B: '2' };
assert.deepEqual(execute('consume_self_buff_all_self_special_attack_up', conditionalStage), [['write', 'self', 'spkStage', 1]]);
assert.deepEqual(execute('consume_self_buff_all_self_special_attack_up', conditionalStage, { marks: {
    'self:buff:03070': { count: 1 },
} }), [['write', 'self', 'spkStage', 2]], '成功与失败分支各执行一次强化');

for (const [effect, buff, target] of [['buff_value_self', 'buff:03074', 'self'], ['buff_value_opponent', 'buff:03137', 'oppo']]) {
    assert.deepEqual(execute(effect, { N: buff, M: '-1' }), [['attach', target, buff, -1]]);
    for (const invalid of ['-1.5', '1.5', '1e2', '--1', 'a']) assert.ok(validateInstance(ws, {
        effect, args: { N: buff, M: invalid },
    }).some(item => item.severity === 'error'), invalid);
}
for (const [suffix, target] of [['self', 'self'], ['opponent', 'oppo']]) {
    assert.deepEqual(execute(`buff_apply_${suffix}`, { N: 'buff:01004' }), [['attach', target, 'buff:01004']]);
    assert.deepEqual(execute(`buff_value_${suffix}`, { N: 'buff:01004', M: '35' }), [['attach', target, 'buff:01004', 35]]);
    assert.deepEqual(execute(`buff_value_${suffix}`, { N: 'buff:01004', M: '-1' }), [['attach', target, 'buff:01004', -1]]);
}
for (const target of ['self', 'oppo']) for (const count of [0, 1, 2]) {
    const options = { marks: { [`${target}:buff:01003`]: { count } } };
    const opponentHas = target === 'oppo' && count > 0, selfHas = target === 'self' && count > 0;
    assert.deepEqual(execute('opponent_has_buff_buff_apply_opponent', { X: 'buff:01003', N: 'buff:01004' }, options),
        opponentHas ? [['attach', 'oppo', 'buff:01004']] : []);
    assert.deepEqual(execute('opponent_has_buff_buff_value_opponent', { X: 'buff:01003', N: 'buff:01004', M: '35' }, options),
        opponentHas ? [['attach', 'oppo', 'buff:01004', 35]] : []);
    for (const key of ['self_has_buff_apply_opponent_value', 'self_has_buff_buff_value_opponent']) {
        assert.deepEqual(execute(key, { X: 'buff:01003', N: 'buff:01004', M: '35' }, options),
            selfHas ? [['attach', 'oppo', 'buff:01004', 35]] : []);
    }
    assert.deepEqual(execute('self_has_buff_buff_apply_self', { X: 'buff:01003', N: 'buff:01004' }, options),
        selfHas ? [['attach', 'self', 'buff:01004']] : []);
}
for (const count of [0, 1, 2, 3]) {
    const options = { marks: { 'self:buff:01003': { count } } };
    assert.deepEqual(execute('self_has_buff_count_buff_apply_opponent', { X: 'buff:01003', N: 'buff:01004', A: '2' }, options),
        count >= 2 ? [['attach', 'oppo', 'buff:01004']] : []);
    assert.deepEqual(execute('self_has_buff_count_buff_value_opponent', { X: 'buff:01003', N: 'buff:01004', A: '2', M: '35' }, options),
        count >= 2 ? [['attach', 'oppo', 'buff:01004', 35]] : []);
}
for (const mhp of [399, 400, 401]) {
    assert.deepEqual(execute('self_maxHp_gt_oppo_buff_value_opponent', { N: 'buff:01004', M: '30' }, { self: { mhp }, oppo: { mhp: 400 } }),
        mhp > 400 ? [['attach', 'oppo', 'buff:01004', 30]] : []);
}
for (const first of [true, false]) {
    assert.deepEqual(execute('acting_first_buff_apply_opponent', { N: 'buff:01004' }, { first }),
        first ? [['attach', 'oppo', 'buff:01004']] : []);
}
for (const target of ['self', 'oppo']) for (const count of [0, 1, 2]) {
    assert.deepEqual(execute('opponent_has_buff_opponent_special_attack_down', { X: 'buff:00009', N: '2' }, {
        marks: { [`${target}:buff:00009`]: { count } }, states: { 'oppo:spk': 3 },
    }), target === 'oppo' && count > 0 ? [['write', 'oppo', 'spkStage', 1]] : []);
    for (const roll of [40, 41]) {
        assert.deepEqual(execute('opponent_has_buff_chance_multi_hit', { X: 'buff:01001', N: '3', R: '40' }, {
            marks: { [`${target}:buff:01001`]: { count } }, roll,
        }), target === 'oppo' && count > 0
            ? [['rand100', 40], ...(roll <= 40 ? [['changeAttr', 'set', 3]] : [])] : [],
        '印记条件满足时才判断连击概率');
    }
}
assert.deepEqual(execute('ignore_opponent_shield', {}), [['changeAttr', 'set', 1]]);
const perHitArgs = { N: 'buff:00004', R: '10' };
for (const combo of [-1, 0]) assert.deepEqual(execute('per_hit_chance_buff', perHitArgs, { combo }), [],
    '连击次数为零或未判定时不抽取概率');
for (const combo of [1, 2, 4]) {
    assert.deepEqual(execute('per_hit_chance_buff', perHitArgs, { combo, roll: 100 }),
        Array.from({ length: combo }, () => ['rand100', 10]), '全部失败时最多抽取连击次数');
    assert.deepEqual(execute('per_hit_chance_buff', perHitArgs, { combo, roll: 1 }),
        [['rand100', 10], ['attach', 'oppo', 'buff:00004']], '首次成功后施加一次印记并退出');
}
assert.deepEqual(execute('per_hit_chance_buff', perHitArgs, { combo: 4, rolls: [100, 5, 5, 5] }),
    [['rand100', 10], ['rand100', 10], ['attach', 'oppo', 'buff:00004']], '第二次成功后不再抽取');
assert.deepEqual(execute('per_hit_chance_buff', { ...perHitArgs, R: '0' }, { combo: 3, roll: 1 }),
    [['rand100', 0], ['rand100', 0], ['rand100', 0]]);
assert.deepEqual(execute('per_hit_chance_buff', { ...perHitArgs, R: '100' }, { combo: 3, roll: 100 }),
    [['rand100', 100], ['attach', 'oppo', 'buff:00004']]);
assert.deepEqual(execute('multi_hit_range', { N: '2', M: '5' }, { random: 4 }),
    [['randRange', 2, 5], ['changeAttr', 'set', 4]]);
for (const roll of [20, 21]) assert.deepEqual(execute('chance_multi_hit', { N: '3', R: '20' }, { roll }),
    [['rand100', 20], ...(roll <= 20 ? [['changeAttr', 'set', 3]] : [])]);
for (const first of [true, false]) for (const roll of [50, 51]) {
    assert.deepEqual(execute('acting_first_chance_no_anger_cost', { R: '50' }, { first, roll }),
        first ? [['rand100', 50], ...(roll <= 50 ? [['changeAttr', 'set', 0]] : [])] : [],
    '准备阶段固定概率结果，先出手且命中时把技能怒气消耗置零，不修改精灵怒气');
}
for (const chance of [0, 30, 100]) for (const roll of [1, 30, 31, 100]) {
    for (const [effect, extra, call] of [
        ['chance_buff_apply_opponent', {}, ['attach', 'oppo', 'buff:01004']],
        ['chance_buff_value_opponent', { M: '35' }, ['attach', 'oppo', 'buff:01004', 35]],
    ]) assert.deepEqual(execute(effect, { N: 'buff:01004', ...extra, R: String(chance) }, { roll }),
        [['rand100', chance], ...(roll <= chance ? [call] : [])]);
}
for (const target of ['self', 'oppo']) for (const count of [0, 1, 2]) for (const roll of [20, 21]) {
    assert.deepEqual(execute('opponent_has_buff_chance_buff_apply_opponent', { X: 'buff:01003', N: 'buff:01004', R: '20' }, {
        marks: { [`${target}:buff:01003`]: { count } }, roll,
    }), target === 'oppo' && count > 0 ? [['rand100', 20], ...(roll <= 20 ? [['attach', 'oppo', 'buff:01004']] : [])] : [],
    '印记条件不满足时不进行概率判定');
}
for (const hp of [199, 200, 201]) for (const roll of [50, 51]) {
    assert.deepEqual(execute('oppo_hp_lt_ratio_chance_buff_apply_opponent', { N: 'buff:01004', A: '1', B: '2', R: '50' }, {
        oppo: { hp, mhp: 400 }, roll,
    }), hp < 200 ? [['rand100', 50], ...(roll <= 50 ? [['attach', 'oppo', 'buff:01004']] : [])] : [],
    '体力比例条件使用严格小于，条件失败不抽取概率');
}
for (const target of ['self', 'oppo']) for (const count of [0, 1, 2, 3]) for (const roll of [50, 51]) {
    assert.deepEqual(execute('self_has_buff_count_chance_buff_apply_opponent', { X: 'buff:01003', N: 'buff:01004', A: '2', R: '50' }, {
        marks: { [`${target}:buff:01003`]: { count } }, roll,
    }), target === 'self' && count >= 2 ? [['rand100', 50], ...(roll <= 50 ? [['attach', 'oppo', 'buff:01004']] : [])] : [],
    '自身印记数量达到阈值后才进行概率判定');
}
// Two-star level/weight thresholds remain strict and all outcome values are parameters.
for (const [level, opponentLevel] of [[1, 2], [2, 2], [3, 2]]) for (const N of ['0', '3']) {
    const options = { self: { level }, oppo: { level: opponentLevel } };
    assert.deepEqual(execute('higher_level_power', { N }, options), level > opponentLevel ? [['changeAttr', 'mul', Number(N)]] : []);
    assert.deepEqual(execute('higher_level_hit_rate', { N }, options), level > opponentLevel ? [['changeAttr', 'add', Number(N)]] : []);
}
for (const A of [0, 99, 100, 250]) for (const weight of [A - 1, A, A + 1]) {
    assert.deepEqual(execute('weight_above_power', { A: String(A), N: '3' }, { self: { weight } }),
        weight > A ? [['changeAttr', 'mul', 3]] : []);
    assert.deepEqual(execute('heavier_than_opponent_power', { N: '4' }, { self: { weight }, oppo: { weight: A } }),
        weight > A ? [['changeAttr', 'mul', 4]] : []);
}
const heightActions = [
    ['taller_than_opponent_power', true, false, { N: '4' }, ['changeAttr', 'mul', 4]],
    ['shorter_than_opponent_power', false, false, { N: '4' }, ['changeAttr', 'mul', 4]],
    ['height_above_power', true, true, { N: '4' }, ['changeAttr', 'mul', 4]],
    ['height_above_sure_hit', true, true, {}, ['changeAttr', 'add', 1]],
    ['taller_than_opponent_combo', true, false, { N: '7' }, ['changeAttr', 'set', 7]],
    ['shorter_than_opponent_combo', false, false, { N: '7' }, ['changeAttr', 'set', 7]],
    ['height_above_combo', true, true, { N: '7' }, ['changeAttr', 'set', 7]],
];
for (const [key, greater, threshold, args, expected] of heightActions) {
    for (const boundary of [0, 100, 250]) for (const height of [Math.max(0, boundary - 1), boundary, boundary + 1]) {
        const result = execute(key, { ...(threshold ? { A: String(boundary) } : {}), ...args },
            { self: { height }, oppo: { height: threshold ? 999 : boundary } });
        assert.deepEqual(result, (greater ? height > boundary : height < boundary) ? [expected] : [], key);
    }
}
const genderActions = [
    ['self_gender_power_up', 'self', { N: '7' }, [['changeAttr', 'add', 7]]],
    ['opponent_gender_spk_down', 'oppo', { N: '4' }, [['write', 'oppo', 'spkStage', -4]]],
    ['opponent_gender_atk_down', 'oppo', { N: '4' }, [['write', 'oppo', 'atkStage', -4]]],
    ['opponent_gender_self_speed_up', 'oppo', { N: '4' }, [['write', 'self', 'spdStage', 4]]],
    ['opponent_gender_self_attack_up', 'oppo', { N: '4' }, [['write', 'self', 'atkStage', 4]]],
    ['self_gender_buff_value', 'self', { N: 'buff:01004', M: '43' }, [['attach', 'self', 'buff:01004', 43]]],
    ['opponent_gender_spk_spf_down', 'oppo', { N: '4' }, [['write', 'oppo', 'spkStage', -4], ['write', 'oppo', 'spfStage', -4]]],
    ['opponent_gender_atk_def_down', 'oppo', { N: '4' }, [['write', 'oppo', 'atkStage', -4], ['write', 'oppo', 'defStage', -4]]],
    ['self_gender_spk_spf_up', 'self', { N: '4' }, [['write', 'self', 'spkStage', 4], ['write', 'self', 'spfStage', 4]]],
    ['self_gender_atk_def_up', 'self', { N: '4' }, [['write', 'self', 'atkStage', 4], ['write', 'self', 'defStage', 4]]],
];
for (const [key, target, args, expected] of genderActions) {
    const effect = ws.skillEffects.find(effect => effect.key === key);
    assert.equal(effect.group, key === 'self_gender_power_up' ? 'skill-attribute-this' : 'skill-default-this');
    assert.deepEqual(effect.conditions, [target === 'self' ? '自身性别为X' : '对手性别为X']);
    assert.equal(effect.params.find(param => param.key === 'X').type, 'petGender');
    assert.ok(!effect.blocks.some(block => /skill\.id|petSex:\d+|buff:\d+/.test(block.code)), key + ' no specific skill, sex or buff hardcoded');
    for (const X of ['petSex:1', 'petSex:2']) for (const sex of [0, 1, 2]) for (const other of [0, 1, 2]) {
        const options = { self: { sex: target === 'self' ? sex : other }, oppo: { sex: target === 'oppo' ? sex : other } };
        assert.deepEqual(execute(key, { X, ...args }, options), sex === Number(X.split(':')[1]) ? expected : [], key);
    }
}
assert.ok(validateInstance(ws, { effect: 'critical_rate_up', args: { N: '-1' } }).some(item => item.severity === 'error'),
    '其余默认参数仍禁止负数');

assert.deepEqual(execute('self_spk_bonus_damage_ratio', { X: '1', Y: '6' }, { self: { spk: 360, atk: 120 } }),
    [['damageAttr', 'add', 60]], '读取特攻值而非物攻值');
const tieredRestore={A:'60',B:'10',C:'120',D:'40',E:'90'};
assert.deepEqual(ws.skillEffects.find(effect=>effect.key==='hp_threshold_restore').params.map(param=>param.key),['A','B','C','D','E']);
for(const hp of [0,39,40,159,160,400]) {
    const amount=hp/400*100<10?120:hp/400*100<40?90:60;
    assert.deepEqual(execute('hp_threshold_restore',tieredRestore,{self:{hp,mhp:400}}),[['write','self','hp',hp+amount]]);
}
assert.deepEqual(execute('hp_threshold_restore',{...tieredRestore,B:'50',D:'20'},{self:{hp:40,mhp:400}}),
    [['write','self','hp',160]],'多档取值仍优先判断 B 阈值');
for (const weight of [0,20,120]) for (const damage of [0,40,200]) {
    assert.deepEqual(execute('self_weight_bonus_damage',{}, {self:{weight},oppo:{weight:7},damage}),
        [['damageAttr','add',weight]]);
    assert.deepEqual(execute('opponent_weight_bonus_damage',{}, {self:{weight:7},oppo:{weight},damage}),
        [['damageAttr','add',weight]]);
    assert.deepEqual(execute('opponent_weight_damage',{}, {self:{weight:7},oppo:{weight},damage}),
        [['damageAttr','final',weight]],'最终伤害取对手体重');
}

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:5178/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node,
    HTMLElement: dom.window.HTMLElement, localStorage: dom.window.localStorage });
const { store } = await import('../client/src/store.js');
const { openInstanceEditor } = await import('../client/src/ui/instance-editor.js');
store.importJson(JSON.stringify(data));
for (const key of ['skill:10461', 'skill:10795']) {
    const object = store.ws.objects.find(object => object.key === key);
    const index = object.effects.findIndex(item => item.args?.M === '-1');
    openInstanceEditor(store, key, index);
    const input = document.querySelector('.modal input[type="number"]');
    assert.equal(input.value, '-1');
    assert.equal(input.getAttribute('min'), null, '印记点数允许输入负整数');
    input.value = '-2';
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(input.value, '-2');
    input.value = '-1.5';
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(input.value, '-2', '点数依然禁止小数');
    document.querySelector('.modal .modal-foot .btn-primary').click();
    assert.equal(document.querySelector('.modal'), null);
    assert.equal(store.ws.objects.find(object => object.key === key).effects[index].args.M, '-2');
}
openInstanceEditor(store, 'skill:10051', 0);
const positiveInput = document.querySelector('.modal input[type="number"]');
assert.equal(positiveInput.min, '0');
positiveInput.value = '-1';
positiveInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
assert.equal(positiveInput.value, '1', '其他默认参数继续限制非负整数');
document.querySelector('.modal-close').click();
dom.window.close();

console.log('✓ 全部配置关联及参数化词条的比例、概率、枚举与条件分支通过');
