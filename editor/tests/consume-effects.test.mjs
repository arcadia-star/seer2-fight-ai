import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createWorkspace, renderInstance, validateEffect, validateBlock, createBlock } from '../client/src/model.js';
import { installPetVariables, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const data = loadWorkspaceFromArg(process.argv[2] || new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data);
const markId = 'buff:01001', outputId = 'buff:01004';
const clearArgs = { X: markId }, countArgs = { X: markId, A: '2' };
const direct = [
  ['consume_oppo_buff_all_self_max_hp_restore_ratio', 'oppo', false, { ...clearArgs, N: '1', M: '4' }, [['write', 'self', 'hp', 200]]],
  ['consume_oppo_buff_all_bonus_damage', 'oppo', false, { ...clearArgs, N: '50' }, [['damageAttr', 'add', 50]]],
  ['consume_oppo_buff_count_bonus_damage', 'oppo', true, { ...countArgs, N: '50' }, [['damageAttr', 'add', 50]]],
  ['consume_self_buff_all_bonus_damage', 'self', false, { ...clearArgs, N: '50' }, [['damageAttr', 'add', 50]]],
  ['consume_opponent_buff_apply_self_value', 'oppo', false, { ...clearArgs, N: outputId, M: '30' }, [['attach', 'self', outputId, 30]]],
  ['consume_opponent_buff_apply_opponent_value', 'oppo', false, { ...clearArgs, N: outputId, M: '30' }, [['attach', 'oppo', outputId, 30]]],
  ['consume_oppo_buff_count_buff_apply_opponent', 'oppo', true, { ...countArgs, N: outputId }, [['attach', 'oppo', outputId, 1]]],
  ['consume_self_buff_all_buff_apply_opponent', 'self', false, { ...clearArgs, N: outputId }, [['attach', 'oppo', outputId, 1]]],
  ['consume_self_buff_count_buff_apply_opponent', 'self', true, { ...countArgs, N: outputId }, [['attach', 'oppo', outputId, 1]]],
  ['consume_self_buff_count_buff_value_opponent', 'self', true, { ...countArgs, N: outputId, M: '30' }, [['attach', 'oppo', outputId, 30]]],
  ['consume_self_buff_count_buff_apply_self', 'self', true, { ...countArgs, N: outputId }, [['attach', 'self', outputId, 1]]],
  ['consume_oppo_buff_all_opponent_attack_down', 'oppo', false, { ...clearArgs, N: '2' }, [['write', 'oppo', 'atkStage', -2], ['write', 'oppo', 'spkStage', -2]]],
  ['consume_oppo_buff_count_self_speed_up', 'oppo', true, { ...countArgs, N: '2' }, [['write', 'self', 'spdStage', 2]]],
];
const attributes = [
  ['consume_one_buff_critical_rate_add', false, { ...clearArgs, N: '50' }, ['add', 50]],
  ['consume_self_buff_count_critical_rate_up', true, { ...countArgs, N: '50' }, ['add', 50]],
  ['consume_self_buff_all_multi_hit', false, { ...clearArgs, N: '5' }, ['set', 5]],
  ['consume_self_buff_count_multi_hit', true, { ...countArgs, N: '5' }, ['set', 5]],
  ['consume_self_buff_all_power_up', false, { ...clearArgs, N: '60' }, ['add', 60]],
  ['consume_self_buff_all_power_multiplier', false, { ...clearArgs, N: '2' }, ['mul', 2]],
  ['consume_self_buff_count_power_up', true, { ...countArgs, N: '60' }, ['add', 60]],
  ['consume_self_buff_count_power_multiplier', true, { ...countArgs, N: '2' }, ['mul', 2]],
  ['consume_self_buff_sure_critical', false, clearArgs, ['add', 1]],
  ['consume_self_buff_all_priority_up', false, { ...clearArgs, N: '1' }, ['add', 1]],
  ['consume_self_buff_count_priority_up', true, { ...countArgs, N: '1' }, ['add', 1]],
  ['consume_self_buff_count_sure_hit', true, countArgs, ['add', 1]],
];

const constants = Object.fromEntries([...data.hooks, ...data.functions].flatMap(def => def.params
  .flatMap(param => param.type === 'enum' ? param.options : [])).map(value => [value, value]));
const translate = code => lowerBuffMethodCalls(code).replace(/\bbuff:\d+/g, id => JSON.stringify(id));
function runtime(instances, marks = {}) {
  marks = structuredClone(marks);
  const deductions = [], attempts = [], calls = [];
  const pets = { self: { hp: 100, mhp: 400 }, oppo: { hp: 100, mhp: 400 } };
  const mark = (target, id) => marks[`${target}:${id}`] ||= { count: 0 };
  const context = { ...constants };
  installPetVariables(context, pets, mark, {}, {
    onWrite: (...args) => calls.push(['write', ...args]),
    onBuffConsume: (...args) => attempts.push(args),
    onBuffChange: (target, id, operation, amount) => {
      if (operation === 'attach') calls.push(['attach', target, id, amount]);
      else deductions.push([operation, target, id, amount]);
    },
  });
  const skillAttrs = {}, damageAttrs = {};
  const registration = installSkillAttr(skillAttrs, { apply: (...args) => calls.push(['changeAttr', ...args]), defer: true });
  const damageRegistration = installSkillAttr(damageAttrs, { apply: (...args) => calls.push(['damageAttr', ...args]), defer: true });
  const refs = instances.map(instance => {
    const blocks = renderInstance(ws, {}, instance).blocks;
    const sandbox = vm.createContext({ ...context });
    return { blocks, run: hook => {
      Object.assign(sandbox, hook === 'onDamageAttr' ? damageAttrs : skillAttrs);
      for (const block of blocks) if (block.hook.code === hook) vm.runInContext(translate(`(() => {\n${block.code}\n})()`), sandbox);
    } };
  });
  return { marks, deductions, attempts, calls, refs,
    settle: () => {
      for (const registered of [registration, damageRegistration]) registered.items.splice(0).forEach(registered.settle);
    }, run: hook => refs.forEach(ref => ref.run(hook)) };
}
const markSet = (target, count) => ({ [`${target}:${markId}`]: { count } });
const single = (key, args, target, count) => runtime([{ effect: key, args }], markSet(target, count));
const rows = [...direct.map(([key]) => key), ...attributes.map(([key]) => key)];
for (const key of rows) {
  const effect = ws.skillEffects.find(effect => effect.key === key);
  const groups = { onSkillAttr: 'skill-attribute-this', onSkillDefault: 'skill-default-this', onDamageAttr: 'damage-attribute-this' };
  assert.equal(effect.group, groups[effect.blocks[0].hookCode], key);
  assert.deepEqual(validateEffect(ws, effect), [], key);
  assert.doesNotMatch(effect.blocks.map(block => block.code).join('\n'), /readTurnValue|recordTurnValue/, key);
}

for (const [key, target, counted, args, expected] of direct) {
  const effect = ws.skillEffects.find(effect => effect.key === key);
  const hook = key.endsWith('bonus_damage') ? 'onDamageAttr' : 'onSkillDefault';
  assert.equal(effect.blocks.length, 1, key);
  assert.equal(effect.blocks[0].hookCode, hook, key);
  if (hook === 'onDamageAttr') assert.deepEqual(effect.blocks[0].hookArgs, { target: 'this', direction: 'dealt', channel: 'fixed', stage: 'calculate' });
  for (const count of [0, 1, 2, 3, 4]) {
    const rt = single(key, args, target, count), succeeds = count >= (counted ? 2 : 1);
    rt.run('onTurnStart'); rt.run('onPetAttr');
    assert.deepEqual(rt.deductions, [], key + ' does not consume early');
    assert.deepEqual(rt.calls, []);
    rt.run(hook);
    if (hook === 'onDamageAttr') {
      assert.deepEqual(rt.deductions, []);
      rt.settle();
    }
    assert.deepEqual(rt.calls, succeeds ? expected : [], key + ' count=' + count);
    assert.equal(rt.marks[`${target}:${markId}`].count, counted ? (succeeds ? count - 2 : count) : 0, key);
    assert.deepEqual(rt.deductions, !succeeds ? [] : [[counted ? 'consume' : 'clear', target, markId, counted ? 2 : count]], key);
    if (counted) assert.deepEqual(rt.attempts, [[target, markId, 2]], key + ' delegates the sufficiency check to consume');
  }
  const other = single(key, args, target === 'self' ? 'oppo' : 'self', 4);
  other.run(hook); other.settle(); assert.deepEqual(other.calls, [], key + ' uses the correct source pet');
  const late = single(key, args, target, 0);
  late.run('onTurnStart'); late.marks[`${target}:${markId}`].count = 2;
  late.run(hook); late.settle(); assert.deepEqual(late.calls, expected, key + ' sees marks acquired after turn start');
  const removed = single(key, args, target, 2);
  removed.run('onTurnStart'); removed.marks[`${target}:${markId}`].count = 0;
  removed.run(hook); removed.settle(); assert.deepEqual(removed.calls, [], key + ' does not reuse stale turn-start success');
  if (counted) {
    const zero = single(key, { ...args, A: '0' }, target, 3);
    zero.run(hook); zero.settle(); assert.deepEqual(zero.calls, []); assert.equal(zero.marks[`${target}:${markId}`].count, 3);
  }
}
// Damage hooks may run repeatedly; each action uses the marks actually available at that event.
for (const [key, counted] of [['consume_oppo_buff_all_bonus_damage', false], ['consume_oppo_buff_count_bonus_damage', true]]) {
  const rt = single(key, { ...(counted ? countArgs : clearArgs), N: '50' }, 'oppo', 4);
  rt.run('onDamageAttr'); rt.run('onDamageAttr'); rt.run('onDamageAttr');
  rt.settle();
  assert.equal(rt.calls.length, counted ? 2 : 1, key);
  assert.equal(rt.marks[`oppo:${markId}`].count, 0);
}

for (const [key, counted, args, action] of attributes) {
  const expected = [['changeAttr', ...action]];
  const effect = ws.skillEffects.find(effect => effect.key === key);
  assert.deepEqual(effect.blocks.map(block => block.hookCode), ['onSkillAttr']);
  assert.equal(effect.blocks[0].hookArgs.target, 'this');
  assert.doesNotMatch(effect.blocks[0].code, /roundLife|turnLife/);
  for (const count of [0, 1, 2, 3, 4]) {
    const rt = single(key, args, 'self', count), succeeds = count >= (counted ? 2 : 1);
    rt.run('onUserReady'); rt.run('onTurnStart'); rt.run('onSkillAttr');
    assert.deepEqual(rt.deductions, []);
    assert.deepEqual(rt.attempts, []);
    assert.deepEqual(rt.calls, []);
    rt.settle();
    assert.deepEqual(rt.calls, succeeds ? expected : [], key + ' settled with count=' + count);
    if (counted) assert.deepEqual(rt.attempts, [['self', markId, 2]]);
    assert.equal(rt.marks[`self:${markId}`].count, counted ? (succeeds ? count - 2 : count) : 0);
  }
  const rt = runtime([{ effect: key, args }, { effect: key, args }], markSet('self', counted ? 2 : 1));
  rt.run('onSkillAttr'); rt.settle();
  assert.deepEqual(rt.calls, expected, key + ' independent registrations settle in reference order');
}

const failedValueArgs = { X: markId, A: '2', N: '25' };
const failedValueEffect = ws.skillEffects.find(effect => effect.key === 'consume_self_buff_value_fail_damage_down');
assert.deepEqual(validateEffect(ws, failedValueEffect), []);
assert.deepEqual(failedValueEffect.blocks.map(block => block.hookCode), ['onDamageAttr']);
for (const value of [0, 1, 2, 3]) {
  const rt = runtime([{ effect: failedValueEffect.key, args: failedValueArgs }], {
    [`self:${markId}`]: { point: value },
  });
  rt.run('onTurnStart');
  assert.deepEqual(rt.deductions, []);
  assert.deepEqual(rt.attempts, []);
  rt.run('onDamageAttr');
  assert.deepEqual(rt.attempts, []);
  rt.settle();
  assert.deepEqual(rt.attempts, [['self', markId, 2]]);
  assert.deepEqual(rt.calls, value < 2 ? [['damageAttr', 'subPct', 25]] : []);
  assert.equal(rt.marks[`self:${markId}`].point, value < 2 ? value : value - 2);
}
const noValueCost = runtime([{ effect: failedValueEffect.key, args: { ...failedValueArgs, A: '0' } }], {
  [`self:${markId}`]: { point: 3 },
});
noValueCost.run('onDamageAttr');
noValueCost.settle();
assert.deepEqual(noValueCost.calls, [['damageAttr', 'subPct', 25]], '额度为零返回失败，不扣减');
assert.equal(noValueCost.marks[`self:${markId}`].point, 3);
const repeatedValueCost = runtime(Array.from({ length: 2 }, () => ({ effect: failedValueEffect.key, args: failedValueArgs })), {
  [`self:${markId}`]: { point: 3 },
});
repeatedValueCost.run('onDamageAttr');
repeatedValueCost.settle();
assert.deepEqual(repeatedValueCost.calls, [['damageAttr', 'subPct', 25]], '前一份扣除后，后一份独立判断失败');
assert.equal(repeatedValueCost.marks[`self:${markId}`].point, 1);
const boostEffect = ws.skillEffects.find(effect => effect.key === 'consume_self_buff_all_self_special_attack_up');
assert.deepEqual(validateEffect(ws, boostEffect), []);
for (const count of [0, 1, 3]) {
  const rt = runtime([{ effect: boostEffect.key, args: { X: markId, A: '1', B: '2' } }], markSet('self', count));
  rt.run('onTurnStart');
  assert.deepEqual(rt.deductions, [], '默认/成功取值在动作事件中判定');
  rt.run('onSkillDefault');
  assert.deepEqual(rt.calls, [['write', 'self', 'spkStage', count > 0 ? 2 : 1]]);
  assert.equal(rt.marks[`self:${markId}`].count, 0);
}
for (const action of ['consumeBuff(buff:01001)', 'consumeBuff(buff:01001, count = 1)', 'removeBuff(buff:01001)']) {
  const source = `self.${action}`;
  const check = hook => validateBlock(ws, null, createBlock({ hook, code: source,
    args: hook === 'onPetAttr' ? { target: 'self', attr: 'def' } : { target: 'this', when: 'hit' } }));
  assert.deepEqual(check('onSkillDefault'), []);
  assert.ok(check('onPetAttr').some(item => item.severity === 'error'));
}

console.log('✓ 27 个消耗条件词条：足量扣减、失败分支、动作事件直接扣减、技能属性延期扣减与引用隔离通过');
