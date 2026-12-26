import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createWorkspace, renderInstance, validateEffect, validateBlock, createBlock, effectOutcomeKey } from '../client/src/model.js';
import { installExtendedFunctions, installPetVariables, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const data = loadWorkspaceFromArg(process.argv[2] || new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data);
const markId = 'buff:1004', resultId = 'buff:3018';
const attributes = [
  ['clear_opponent_buff_critical_rate_per_count', 'oppo', 'criticalRate'],
  ['clear_opponent_buff_combo_per_count', 'oppo', 'combo'],
  ['clear_opponent_buff_power_per_count', 'oppo', 'power'],
  ['clear_self_buff_power_per_count', 'self', 'power'],
];
const keys = [...attributes.map(([key]) => key), 'clear_opponent_buff_count_restore', 'clear_self_anger_bonus_damage',
  'clear_self_buff_value_bonus_damage', 'clear_buff_apply_self_value_per_count', 'clear_opponent_buff_value_restore',
  'clear_opponent_buff_value_apply_opponent', 'clear_opponent_buff_value_apply_self',
  'clear_opponent_buff_value_hp_loss', 'clear_opponent_buff_value_absorb_anger',
  'consume_self_buff_convert_to_buff', 'clear_self_buff_apply_opponent_value_rounds', 'clear_self_buff_damage_restore_per_count'];
for (const key of keys) {
  const effect = ws.skillEffects.find(effect => effect.key === key);
  const groups = { onSkillAttr: 'skill-attribute-this', onSkillDefault: 'skill-default-this', onDamageAttr: 'damage-attribute-this' };
  assert.equal(effect.group, groups[effect.blocks[0].hookCode], key);
  assert.deepEqual(validateEffect(ws, effect), [], key);
  assert.doesNotMatch(effect.blocks.map(block => block.code).join('\n'), /recordTurnValue|readTurnValue|(?<!\.)\bskill\b/, key);
}
for (const [key, base] of [
  ['clear_opponent_buff_count_restore', 'self_hp_restore'], ['clear_opponent_buff_value_restore', 'self_hp_restore'],
  ['clear_opponent_buff_critical_rate_per_count', 'critical_rate_up'], ['clear_self_buff_power_per_count', 'power_up'],
  ['clear_buff_apply_self_value_per_count', 'buff_point_self'],
]) {
  const first = ws.skillEffects.find(effect => effect.key === key);
  const second = ws.skillEffects.find(effect => effect.key === base) || ws.skillEffects.find(effect => effect.name === first.name && !effect.values);
  assert.ok(second, key);
  assert.equal(effectOutcomeKey(first), effectOutcomeKey(second), key + ' 与基础动作聚合');
}

function runtime(instances, initial = {}, anger = 30, options = {}) {
  const marks = structuredClone(initial), pets = { self: { hp: 100, anger }, oppo: { hp: 200, anger: 25 } };
  const calls = [], deductions = [];
  const mark = (target, id) => marks[`${target}:${id}`];
  const ensure = (target, id) => marks[`${target}:${id}`] ||= { count: 0, round: options.defaultRounds?.[id] ?? 0 };
  const turnRecord = { damage: options.damage ?? 100 };
  const context = { add: 'add', min: Math.min,
    arena: { turnRecords: [turnRecord], currentTurnRecord: turnRecord },
  };
  installPetVariables(context, pets, mark, {}, {
    ensureBuff: ensure,
    onBuffChange: (target, id, method, amount) => {
      if (method === 'clear') deductions.push(['clear', target, id, amount]);
    },
  });
  const skillAttrs = {}, damageAttrs = {};
  const registration = installSkillAttr(skillAttrs, { apply: (op, amount) => calls.push(['attr', op, amount]), defer: true });
  const damageRegistration = installSkillAttr(damageAttrs, { apply: (op, amount) => calls.push(['damage', op, amount]), defer: true });
  installExtendedFunctions(context, ws);
  const refs = instances.map(instance => {
    const sandbox = vm.createContext({ ...context });
    const blocks = renderInstance(ws, {}, instance).blocks;
    return { blocks, run: (hook, attr) => {
      Object.assign(sandbox, hook === 'onDamageAttr' ? damageAttrs : skillAttrs);
      for (const block of blocks.filter(block => block.hook.code === hook
        && (!attr || (block.hookArgs.attr || block.hookArgs.channel || block.hookArgs.when) === attr))) {
        vm.runInContext(`(() => {\n${lowerBuffMethodCalls(block.code).replace(/\bbuff:\d+/g, id => JSON.stringify(id))}\n})()`, sandbox);
      }
    } };
  });
  return { refs, marks, pets, calls, deductions,
    settle: () => {
      for (const registered of [registration, damageRegistration]) registered.items.splice(0).forEach(registered.settle);
    },
    run: (hook, attr) => refs.forEach(ref => ref.run(hook, attr)) };
}
for (const count of [0, 1, 3]) {
  const rt = runtime([{ effect: 'clear_opponent_buff_count_restore', args: { X: markId, A: '60' } }], {
    ...(count > 0 ? { [`oppo:${markId}`]: { count, round: 4 } } : {}), [`self:${markId}`]: { count: 2, round: 3 },
  });
  rt.run('onTurnStart'); assert.deepEqual(rt.deductions, []);
  rt.run('onSkillDefault'); assert.equal(rt.pets.self.hp, 100 + count * 60);
  if (count > 0) assert.deepEqual(rt.marks[`oppo:${markId}`], { count: 0, round: 0, removed: true });
  assert.deepEqual(rt.marks[`self:${markId}`], { count: 2, round: 3 });
}
for (const [key, holder, attr] of attributes) for (const count of [0, 1, 3]) {
  const ref = { effect: key, args: { X: markId, A: '7' } };
  const rt = runtime([ref], count > 0 ? { [`${holder}:${markId}`]: { count, round: 4 } } : {});
  rt.run('onTurnStart'); rt.run('onSkillAttr', attr);
  assert.deepEqual(rt.deductions, []);
  assert.deepEqual(rt.calls, []);
  rt.settle();
  assert.deepEqual(rt.calls, count > 0 ? [['attr', 'add', count * 7]] : []);
  if (count > 0) assert.deepEqual(rt.marks[`${holder}:${markId}`], { count: 0, round: 0, removed: true });
  const repeated = runtime([ref, ref], { [`${holder}:${markId}`]: { count: 3 } });
  repeated.run('onSkillAttr', attr); repeated.settle();
  assert.deepEqual(repeated.calls, [['attr', 'add', 21]], 'second registration cannot reuse a different reference\'s deduction');
}
for (const value of [0, 20, 80]) {
  const rt = runtime([{ effect: 'clear_self_buff_value_bonus_damage', args: { X: markId } }], value > 0 ? {
    [`self:${markId}`]: { point: value, round: 4 },
  } : {});
  rt.run('onTurnStart'); assert.deepEqual(rt.deductions, []);
  rt.run('onDamageAttr', 'attack'); rt.run('onDamageAttr', 'attack');
  assert.deepEqual(rt.deductions, []);
  rt.settle();
  assert.deepEqual(rt.calls, [['damage', 'add', value], ['damage', 'add', 0]]);
  if (value > 0) assert.deepEqual(rt.marks[`self:${markId}`], { count: 0, point: 0, round: 0, removed: true }, '点数耗尽后印记消失');
  const attach = runtime([{ effect: 'clear_buff_apply_self_value_per_count', args: { X: markId, N: resultId, A: '2' } }], value > 0 ? {
    [`self:${markId}`]: { point: value, round: 4 },
  } : {});
  attach.run('onTurnStart'); assert.deepEqual(attach.deductions, []);
  attach.run('onSkillDefault');
  assert.equal(attach.marks[`self:${resultId}`].point, value * 2);
}
const anger = runtime([{ effect: 'clear_self_anger_bonus_damage', args: {} }], {}, 60);
anger.run('onTurnStart'); assert.equal(anger.pets.self.anger, 60);
anger.pets.self.anger = 40;
anger.run('onDamageAttr', 'fixed'); anger.run('onDamageAttr', 'fixed');
assert.equal(anger.pets.self.anger, 40);
anger.settle();
assert.equal(anger.pets.self.anger, 0);
assert.deepEqual(anger.calls, [['damage', 'add', 40], ['damage', 'add', 0]], '在伤害事件读取并清空当时的怒气');
for (const count of [0, 1, 3]) {
  const convert = runtime([{ effect: 'consume_self_buff_convert_to_buff', args: { X: markId, N: resultId, L: '75' } }], count > 0 ? {
    [`self:${markId}`]: { count, round: 4 },
  } : {});
  convert.run('onTurnStart'); assert.deepEqual(convert.deductions, []);
  convert.run('onSkillDefault');
  if (count > 0) assert.deepEqual(convert.marks[`self:${markId}`], { count: 0, round: 0, removed: true });
  assert.equal(convert.marks[`self:${resultId}`]?.round ?? 0, count);
  assert.equal(convert.marks[`self:${resultId}`]?.value ?? 0, count > 0 ? 75 : 0, '数值不随数量成倍增加');
  const opponent = runtime([{ effect: 'clear_self_buff_apply_opponent_value_rounds', args: { X: markId, N: resultId, L: '50' } }], count > 0 ? {
    [`self:${markId}`]: { count, round: 4 },
  } : {}, 30, { defaultRounds: { [resultId]: 4 } });
  opponent.run('onSkillDefault');
  assert.equal(opponent.marks[`oppo:${resultId}`].round, 4 + count, '回合为清空等值加添加时提供的默认回合');
  assert.equal(opponent.marks[`oppo:${resultId}`].value, 50);
  for (const damage of [-1, 0, 40, 160]) {
    const restore = runtime([{ effect: 'clear_self_buff_damage_restore_per_count', args: { X: markId, A: '1', B: '4' } }], count > 0 ? {
      [`self:${markId}`]: { count, round: 4 },
    } : {}, 30, { damage });
    restore.run('onTurnStart'); assert.deepEqual(restore.deductions, []);
    restore.run('onSkillDefault', 'miss'); assert.deepEqual(restore.deductions, []);
    restore.run('onSkillDefault', 'hit');
    assert.equal(restore.pets.self.hp, 100 + Math.max(damage, 0) / 4 * count);
    if (damage < 0) {
      if (count > 0) assert.deepEqual(restore.marks[`self:${markId}`], { count, round: 4 });
      continue;
    }
    if (count > 0) assert.deepEqual(restore.marks[`self:${markId}`], { count: 0, round: 0, removed: true });
    restore.run('onSkillDefault', 'hit');
    assert.equal(restore.pets.self.hp, 100 + damage / 4 * count, '再次结算不重复使用已经清空的数量');
  }
}
const lateRestore = runtime([{ effect: 'clear_self_buff_damage_restore_per_count', args: { X: markId, A: '1', B: '4' } }], {
  [`self:${markId}`]: { count: 1, round: 4 },
}, 30, { damage: 40 });
lateRestore.run('onTurnStart'); lateRestore.marks[`self:${markId}`].count = 3;
lateRestore.run('onSkillDefault', 'hit'); assert.equal(lateRestore.pets.self.hp, 130, '按技能命中后读取的实际数量结算');
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'this', direction: 'dealt', channel: 'fixed', stage: 'calculate' }, code: 'changeAttr(add, lazy = () => { const n = self.anger; self.anger = 0; return { ok: true, value: n }; });' })), []);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'this', direction: 'dealt', channel: 'fixed', stage: 'calculate' }, code: 'self.hp = 0' })).some(item => item.severity === 'error'));
assert.ok(!ws.skillEffects.some(effect => effect.key === 'special_sound_wave'));
for (const id of [10295, 10296, 10299, 10303, 10741]) {
  const skill = data.skills.find(skill => skill.key === `skill:${id}`);
  assert.equal(typeof skill.reviewed, 'boolean');
  assert.equal(skill.effects.length, 1);
  assert.ok(keys.includes(skill.effects[0].effect));
}
console.log('✓ 清空取值：数量/点数/怒气区分、动作事件扣减、技能属性延期结算、二星聚合及音波拆分通过');
