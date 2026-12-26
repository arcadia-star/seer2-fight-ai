import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createBlock, createWorkspace, formatHookArgs, validateBlock, validateInstance } from '../client/src/model.js';
import { getCompletions } from '../client/src/completion.js';
import store from '../client/src/store.js';
import { installExtendedFunctions, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const demo = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(demo);
const legacy = {
  version: 1, hooks: [{ key: 'onSkillDefault', params: [] }, { key: 'onBuffDisappear', params: [] }],
  skillEffects: [{ key: 'mark', params: [{ key: 'N', type: 'buff' }], blocks: [
    { hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'self.attachBuff($N);' },
  ] }],
  buffs: [{ key: 'buff:1001', effects: [] }],
  skills: [{ key: 'skill:10004', effects: [
    { effect: 'mark', args: { N: 'buff:1001' } },
    { hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'self.attachBuff(buff:1001); // buff:1001' },
  ] }],
  extendedFunctions: [{ key: 'lookup', implementation: 'return self.buff(buff:1001).count; /* buff:1001 */' }],
};
const migrated = store.importJson(JSON.stringify(legacy));
assert.equal(store.stats().errors, 0);
assert.ok(migrated.hooks.some(h => h.code === 'onBuffChange'));
assert.equal(migrated.objects[0].effects[0].args.N, 'buff:01001');
assert.equal(migrated.objects[0].effects[1].code, 'self.attachBuff(buff:01001); // buff:1001');
assert.equal(migrated.extendedFunctions[0].implementation, 'return self.buff(buff:01001).count; /* buff:1001 */');
const snapshot = store.exportJson();
store.importJson(snapshot);
assert.equal(store.exportJson(), snapshot);
assert.throws(() => store.importJson(JSON.stringify({ ...legacy, version: 99 })));
assert.equal(store.exportJson(), snapshot);
const switchEffect = structuredClone(demo.buffEffects.find(e => e.key === 'buff_no_switch_anger_loss'));
switchEffect.blocks[0].code = 'changeAttr(final, 0, condition = () => eventStateChange.reason == "switch");';
const oldProject = {
  version: 1, hooks: demo.hooks, buffEffects: [switchEffect],
  systemEffects: [{ key: 'system:9', name: '精灵伤害，受击怒气', effects: [] }],
};
const upgraded = store.importJson(JSON.stringify(oldProject));
assert.ok(upgraded.objects.some(o => o.key === 'system:401'));
assert.ok(upgraded.extendedFunctions.some(f => f.code === 'isFromSystem'));
assert.equal(upgraded.buffEffects[0].blocks[0].code, demo.buffEffects.find(e => e.key === switchEffect.key).blocks[0].code);
switchEffect.blocks[0].code += ' // custom';
const preserved = store.importJson(JSON.stringify(oldProject));
assert.equal(preserved.buffEffects[0].blocks[0].code, switchEffect.blocks[0].code);
assert.equal(preserved.objects.length, 1);

const custom = { key: 'onMyHook', params: [
  { key: 'when', type: 'enum', options: ['a', 'b'], required: false, defaultValue: 'b' },
] };
store.importJson(JSON.stringify({ hooks: [custom] }));
const hook = store.importJson(store.exportJson()).hooks[0];
assert.equal(hook.params[0].required, false);
assert.equal(hook.params[0].defaultValue, 'b');
assert.equal(formatHookArgs(hook, { when: 'b' }), '');
assert.equal(formatHookArgs(hook, { when: 'a' }), 'when = a');
assert.deepEqual(validateBlock(store.ws, null, createBlock({ hook: 'onMyHook', args: {}, code: '' })), []);
const damageHook = structuredClone(demo.hooks.find(h => h.key === 'onDamageAttr'));
damageHook.params.find(p => p.key === 'stage').defaultValue = 'apply';
const damageProject = store.importJson(JSON.stringify({
  version: 2, hooks: [damageHook], functions: demo.functions,
  buffs: [{ key: 'buff:00001', effects: [{ hook: 'onDamageAttr', args: { target: 'self' }, code: 'changeAttr(add, 1);' }] }],
}));
const damageBlock = damageProject.objects[0].effects[0];
assert.deepEqual(damageBlock.hookArgs, { target: 'self' });
assert.ok(validateBlock(damageProject, null, damageBlock).some(d => d.message.includes('stage = apply')));
assert.equal(formatHookArgs(damageProject.hooks[0], damageBlock.hookArgs), 'self');
assert.ok(getCompletions(damageProject, { hookCode: 'onDamageAttr', hookArgs: damageBlock.hookArgs,
  code: 'changeAttr', cursor: 10 }).items.find(i => i.label === 'changeAttr')?.blocked);
assert.ok(validateInstance(ws, { effect: 'buff_random_abnormal_on_end', args: {} }, { kind: 'system' })
  .some(d => d.message.includes('需要由印记引用')));
const attr = code => validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'power' }, code }), { object: { kind: 'skill' } });
for (const code of [
  'changeAttr(add, lazy = () => rand100(50))',
  'changeAttr(add, lazy = () => ({ ok: true }))',
  'changeAttr(add, lazy = () => ({ ok: true, value: false }))',
  'changeAttr(add, lazy = () => { if (self.hp > 0) return { ok: false }; })',
  'changeAttr(add, lazy = () => self.hp > 0 ? {ok:true,value:1} : {ok:true})',
  'changeAttr(add, value = () => { const n = 1; })',
  'changeAttr(add, value = () => false)',
  'changeAttr(add, 10, condition = () => 0)',
]) assert.ok(attr(code).some(d => d.severity === 'error'), code);
assert.deepEqual(attr('changeAttr(add, lazy = () => { if (self.hp > 0) return {ok:true,value:0}; else return {ok:false}; })'), []);
for (const name of ['skillUseCount', 'skillLastMissed']) {
  const fn = ws.extendedFunctions.find(f => f.code === name);
  const original = fn.implementation;
  fn.implementation = 'self.hp -= 10; return randRange(1,2);';
  assert.ok(attr(`changeAttr(add, value = () => ${name}(self.pid,skill.id))`).some(d => d.message.includes('只读')));
  fn.implementation = original;
}
const complete = (hookCode, hookArgs, code) => getCompletions(ws, { hookCode, hookArgs, code, cursor: code.length }).items;
for (const phase of ['init', 'modify']) {
  const args = { target: 'self', attr: 'critical', phase };
  assert.equal(complete('onSkillAttr', args, 'changeAttr(').some(i => i.label === 'set'), phase === 'init');
}
for (const [hook, args] of [['onStateChange', { phase: 'after' }], ['onBuffChange', { phase: 'after' }], ['onDamageAttr', { stage: 'apply' }]]) {
  assert.ok(complete(hook, args, 'changeAttr').find(i => i.label === 'changeAttr')?.blocked);
}
for (const [when, phase, attr] of [['end', 'before', 'count'], ['attach', 'after', 'none']]) {
  assert.ok(validateBlock(ws, null, createBlock({ hook: 'onBuffChange', args: { target: 'self', when, phase, attr } }))
    .some(d => d.message.includes('when')));
}

// Run the actual extension, skill template, feature and system handler together.
const arena = { round: 1, turn: 1, turnRecords: [] };
const self = { pid: 1, spdStage: 0 };
const context = { arena, self, skill: { id: 11006 } };
installExtendedFunctions(context, ws);
const skillCode = (id, index = 0) => {
  const ref = demo.skills.find(s => s.key === 'skill:' + id).effects[index];
  return demo.skillEffects.find(e => e.key === ref.effect).blocks[0].code.replace(/\$(\w+)/g, (_, name) => ref.args[name]);
};
const period = skillCode(11006);
for (let n = 1; n <= 4; n++) {
  arena.round = n;
  arena.turnRecords.push({ round: n, turn: 0, movePid: 2, skill: 11006 });
  assert.equal(context.skillUseCount(1, 11006), n - 1);
  arena.turnRecords.push({ round: n, turn: 1, movePid: 1, skill: 11006 });
  vm.runInNewContext(period, context);
  assert.equal(self.spdStage, Math.floor(n / 2));
}
const hit = demo.systemEffects.find(e => e.key === 'system:703').effects[0].code;
const feature = demo.featureEffects.find(e => e.key === 'feature_multi_hit_sure_hit').blocks[0].code;
let rolls = 0;
const runtime = {
  get combo() {
    let combo = 1;
    installSkillAttr(context, { apply: (op, n) => { combo = n; } });
    vm.runInNewContext(lowerBuffMethodCalls(skillCode(11245)), context);
    return combo;
  },
  guaranteedCombo: 0,
  oppoEvasionRate: 0,
  get accuracy() {
    let accuracy = 0;
    installSkillAttr(context, { apply: (op, n) => { accuracy += n; } });
    vm.runInNewContext(lowerBuffMethodCalls(feature), context);
    return accuracy;
  },
};
Object.assign(context, { add: 'add', set: 'set', currentAction: { id: 11245 }, eventSkill: { id: 11245 },
  config: { skill: () => ({ combo: 1 }) }, randRange: () => { rolls++; return 3; } });
self.skill = () => runtime;
arena.currentTurnRecord = { movePid: 1, skill: 11245, hit: -1, combo: -1 };
assert.equal(runtime.accuracy, 0);
assert.equal(rolls, 0);
vm.runInNewContext(hit, context);
assert.equal(arena.currentTurnRecord.hit, 1);
assert.equal(arena.currentTurnRecord.combo, 3);
assert.equal(runtime.accuracy, 1);
assert.equal(rolls, 1);
context.eventSkill.id = 10001;
assert.equal(runtime.accuracy, 0);

// system:702 must not deduct anger when actionEvent.blocked > 0.
const deductCode = demo.systemEffects.find(e => e.key === 'system:702').effects[0].code;
const angerPet = { anger: 50, skill: () => ({ anger: 20 }) };
vm.runInNewContext(deductCode, { self: angerPet, actionEvent: { blocked: 1, skillId: 10001 } });
assert.equal(angerPet.anger, 50);
vm.runInNewContext(deductCode, { self: angerPet, actionEvent: { blocked: 0, skillId: 10001 } });
assert.equal(angerPet.anger, 30);

// system:704 must reuse record.combo instead of falling back to stale currentAction.combo.
const dmgCode = demo.systemEffects.find(e => e.key === 'system:704').effects[0].code;
let hurtArgs = null;
const dmgCtx = {
  arena: { currentTurnRecord: { combo: 3, typeRate: -1, critical: -1 } },
  currentAction: { id: 10001, category: 1, combo: 1 },
  self: {
    atk: 100, spk: 100, atkStage: 0, spkStage: 0, level: 100, type1: 1, type2: 0,
    skill: () => ({ type1: 1, power: 100, typeRate: 100, selfAtkStage: 0, selfSpkStage: 0, oppoDefStage: 0, oppoSpfStage: 0, attackMode: 0, critical: -1, criticalRate: 0, ignoreShield: 0 }),
  },
  oppo: { def: 100, spf: 100, defStage: 0, spfStage: 0, type1: 2, type2: 0 },
  config: { typeRate: () => 100 },
  isAttackCategory: () => true,
  max: Math.max, min: Math.min, randRange: () => 255, rand100: () => false,
  attack: 'attack',
  dealHurt: (...args) => { hurtArgs = args; },
};
const dmgLowered = lowerBuffMethodCalls(dmgCode).replace(/\bskillCategory:(\d+)/g, '$1');
vm.runInNewContext(dmgLowered, dmgCtx);
assert.ok(hurtArgs && hurtArgs[2] > 300, 'system:704 should execute 3 hits using record.combo');
assert.equal(hurtArgs?.[4]?.typeRate, 100, 'system:704 passes resolved typeRate to dealHurt');

// system:704 applies min 1 damage per hit when typeRate > 0, and skips dealHurt when typeRate == 0.
let minHurt = null;
vm.runInNewContext(dmgLowered, {
  ...dmgCtx,
  arena: { currentTurnRecord: { combo: 2, typeRate: -1, critical: -1 } },
  self: { ...dmgCtx.self, atk: 1, level: 1, skill: () => ({ type1: 1, power: 1, typeRate: 50, selfAtkStage: 0, selfSpkStage: 0, oppoDefStage: 0, oppoSpfStage: 0, attackMode: 0, critical: -1, criticalRate: 0, ignoreShield: 0 }) },
  oppo: { ...dmgCtx.oppo, def: 99999 },
  config: { typeRate: () => 50 },
  dealHurt: (...args) => { minHurt = args; },
});
assert.equal(minHurt?.[2], 2, 'system:704 guarantees at least 1 damage per hit when not immune');

let immuneHurt = null;
vm.runInNewContext(dmgLowered, {
  ...dmgCtx,
  arena: { currentTurnRecord: { combo: 2, typeRate: -1, critical: -1 } },
  self: { ...dmgCtx.self, skill: () => ({ type1: 1, power: 100, typeRate: 0, selfAtkStage: 0, selfSpkStage: 0, oppoDefStage: 0, oppoSpfStage: 0, attackMode: 0, critical: -1, criticalRate: 0, ignoreShield: 0 }) },
  config: { typeRate: () => 0 },
  dealHurt: (...args) => { immuneHurt = args; },
});
assert.equal(immuneHurt, null, 'system:704 skips dealHurt when typeRate == 0');

// system:701 breaks priority/spd/position ties in favor of left team (team == 1) regardless of array order.
const selectCode = demo.systemEffects.find(e => e.key === 'system:701').effects[0].code;
const selectArena = {
  nextMovePid: 0,
  fightingPets: [
    { pid: 201, team: 2, position: 1, alive: 1, anger: 50, spd: 200, selectedSkillId: 10001, selectedTargetPid: 101, skill: () => ({ enable: 1, anger: 10, priority: 0 }) },
    { pid: 101, team: 1, position: 1, alive: 1, anger: 50, spd: 200, selectedSkillId: 10001, selectedTargetPid: 201, skill: () => ({ enable: 1, anger: 10, priority: 0 }) },
  ],
};
vm.runInNewContext(selectCode, { arena: selectArena, hasActedThisRound: () => false });
assert.equal(selectArena.nextMovePid, 101, 'system:701 prefers team 1 on identical priority/spd/position');
// system:701 skips skills whose enable == 0 (e.g. insufficient anger or disabled).
const disabledArena = {
  nextMovePid: 0,
  fightingPets: [
    { pid: 101, team: 1, position: 1, alive: 1, anger: 50, spd: 300, selectedSkillId: 10001, selectedTargetPid: 201, skill: () => ({ enable: 0, anger: 10, priority: 5 }) },
    { pid: 201, team: 2, position: 1, alive: 1, anger: 50, spd: 100, selectedSkillId: 10001, selectedTargetPid: 101, skill: () => ({ enable: 1, anger: 10, priority: 0 }) },
  ],
};
vm.runInNewContext(selectCode, { arena: disabledArena, hasActedThisRound: () => false });
assert.equal(disabledArena.nextMovePid, 201, 'system:701 skips disabled skills (enable == 0)');

// skillLastMissed & previousSkillId skip the current (round, turn) record.
const historyCtx = {
  arena: {
    round: 2, turn: 1,
    turnRecords: [
      { round: 1, turn: 1, movePid: 1, skill: 10819, hit: 0 },
      { round: 2, turn: 1, movePid: 1, skill: 10819, hit: -1 },
    ],
  },
};
installExtendedFunctions(historyCtx, ws);
assert.equal(historyCtx.skillLastMissed(1, 10819), true);
assert.equal(historyCtx.previousSkillId(1, 0), 10819);

// feature_switch_in_damage_up recognizes switch-in even for starters that re-enter later.
const switchInCode = demo.featureEffects.find(e => e.key === 'feature_switch_in_damage_up').blocks[0].code.replace('$N', '10');
let switchApplied = 0;
const switchCtx = {
  self: { pid: 1 },
  arena: { appearedRecords: [{ round: 1, pid: 1 }, { round: 4, pid: 1 }] },
  addPct: 'addPct',
};
installSkillAttr(switchCtx, { apply: (_op, n) => { switchApplied += n; } });
vm.runInNewContext(switchInCode, switchCtx);
assert.equal(switchApplied, 10);

// feature_shield_break_attach_buff listens specifically to shield point depletion, and attack-damage modifiers use channel=attack.
assert.equal(demo.featureEffects.find(e => e.key === 'feature_shield_break_attach_buff').blocks[0].args.reason, 'point');
assert.equal(demo.featureEffects.find(e => e.key === 'feature_taken_down').blocks[0].args.channel, 'attack');
assert.equal(demo.emblemEffects.find(e => e.key === 'emblem_self_buff_layers_taken_down').blocks[0].args.channel, 'attack');

console.log('✓ 历史配置、事件默认值、回调校验、真实周期计数和连击命中结算通过');
