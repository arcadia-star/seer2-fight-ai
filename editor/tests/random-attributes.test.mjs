import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createWorkspace, createBlock, createExtendedFunction, normalizeWorkspace, renderInstance, validateBlock, validateEffect } from '../client/src/model.js';
import { getCompletions } from '../client/src/completion.js';
import { pruneEffectCode } from '../client/src/code-prune.js';
import { installExtendedFunctions, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const ws = createWorkspace(loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url)));
const anger = 'acting_first_chance_no_anger_cost';
const combo = 'multi_hit_range';
for (const [key, attr] of [[anger, 'anger'], [combo, 'combo']]) {
  const effect = ws.skillEffects.find(effect => effect.key === key);
  assert.deepEqual(validateEffect(ws, effect), [], key);
  assert.deepEqual(effect.blocks.map(block => [block.hookCode, block.hookArgs]), [['onSkillAttr', { target: 'this', attr }]]);
  assert.doesNotMatch(effect.blocks[0].code, /roundLife|turnLife/);
}

const valid = (code, target = 'this', kind = 'skill', attr = 'power') => validateBlock(ws, null,
  createBlock({ hook: 'onSkillAttr', args: { target, attr }, code }), { object: { kind } });
ws.extendedFunctions.push(createExtendedFunction({ key: 'draw', implementation: 'return randRange(1, 2);' }));
ws.extendedFunctions.push(createExtendedFunction({ key: 'writeHp', implementation: 'const p = self; p.hp += 1; return p.hp;' }));
for (const code of [
  'if (rand100(50)) changeAttr(add, 1);',
  'changeAttr(add, randRange(1, 2));',
  'changeAttr(add, () => 1);',
  'changeAttr(add, value = () => self.consumeBuff(buff:01001, count = 1));',
  'changeAttr(add, randRange);',
  'changeAttr(add, value = () => draw());',
  'changeAttr(add, value = () => writeHp());',
  'changeAttr(add, value = () => { self.hp += 1; return 0; });',
  'changeAttr(add, 1, condition = () => rand100(50));',
  'changeAttr(add, lazy = () => ({ ok: true, value: 1 }), condition = () => self.hp++ > 0);',
  'changeAttr(add, lazy = () => ({ ok: true, value: 1 }), condition = () => self.buff(buff:01001).count++ > 0);',
  'let n = 0; changeAttr(add, value = () => ++n);',
  'changeAttr(add, value = (a, b) => a + b);',
  'changeAttr(add, value = (cur) => { cur += 1; return cur; });',
  'changeAttr(add, lazy = (cur) => { cur = 0; return { ok: true, value: cur }; });',
  'changeAttr(add, lazy = randRange(1, 2));',
  'changeAttr(add, lazy = () => 0);',
  'changeAttr(add, lazy = () => { rand100(50); });',
  'changeAttr(add, lazy = () => { changeAttr(add, 1); return { ok: true, value: 1 }; });',
  'changeAttr(add, 10, value = () => 10);',
  'changeAttr(add, condition = () => true);',
  'changeAttr(add, 10, unknown = 1);',
  'changeAttr(add, 10, description = 123);',
  'changeAttrWith(add, 1, () => true);',
  'changeAttr(add, 10, preview = () => ({ ok: true, value: 10 }));',
  'changeAttr(add, value = () => 10, preview = () => ({ ok: true, value: 10 }));',
  'changeAttr(add, lazy = () => ({ ok: true, value: 10 }), preview = () => ({ ok: true, value: self.consumeBuff(buff:01001) }));',
  'changeAttr(add, lazy = () => ({ ok: true, value: randRange(1, 3) }), preview = () => ({ ok: true, value: randRange(1, 3) }));',
  'changeAttr(add, lazy = () => ({ ok: true, value: 10 }), preview = () => 10);',
  'changeAttr(add, lazy = () => ({ ok: true, value: 10 }), preview = () => ({ ok: true, min: 1 }));',
  'changeAttr(add, lazy = () => ({ ok: true, value: 10 }), preview = () => ({ ok: true, value: 10, chance: "50" }));',
  'changeAttr(add, lazy = () => ({ ok: true, min: 1, max: 3 }));',
]) assert.ok(valid(code).some(diagnostic => diagnostic.severity === 'error'), code);
for (const code of [
  'changeAttr(add, 0);',
  'if (skill.category == skillCategory:1) changeAttr(add, value = () => self.mhp, condition = () => self.hp < 100, description = "HP");',
  'changeAttr(ngt, 65);',
  'changeAttr(add, value = () => { let n = self.hp; n += 1; return n; });',
  'changeAttr(sub, value = (cur) => max(cur - 300, 0) / 2);',
  'changeAttr(final, 0, condition = (cur) => cur < 50, description = "小于50");',
  'changeAttr(add, lazy = () => ({ ok: true, value: draw() }));',
  'changeAttr(add, lazy = () => { self.buff(buff:01001).count -= 1; return { ok: true, value: 0 }; });',
  'changeAttr(add, lazy = (cur) => { const n = self.consumeBuff(buff:01001, count = min(cur, 10)); return n > 0 ? { ok: true, value: n } : { ok: false }; });',
  'changeAttr(add, lazy = () => ({ ok: true, value: self.consumeBuff(buff:01001, count = 1) }), condition = () => self.hp < 100);',
  'changeAttr(add, 1, condition = () => "// rand100(50)" == "text");',
  'changeAttr(add, lazy = () => ({ ok: true, value: self.consumeBuff(buff:01001) }), preview = () => self.hasBuff(buff:01001) ? { ok: true, value: self.buff(buff:01001).count } : { ok: false });',
  'changeAttr(set, lazy = () => ({ ok: true, value: randRange(2, 5) }), preview = () => ({ ok: true, min: 2, max: 5 }));',
  'changeAttr(addPct, lazy = () => rand100(20) ? { ok: true, value: 50 } : { ok: false }, preview = () => ({ ok: true, value: 50, chance: 20 }));',
  'changeAttr(set, lazy = () => rand100(30) ? { ok: true, value: randRange(2, 4) } : { ok: false }, preview = () => ({ ok: true, min: 2, max: 4, chance: 30 }));',
]) assert.deepEqual(valid(code), [], code);

// #onPetAttr forbids lazy write callbacks
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'self', attr: 'def' },
  code: 'changeAttr(add, lazy = () => ({ ok: true, value: 10 }));' })).some(item => item.severity === 'error'));
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'self', attr: 'def' },
  code: 'changeAttr(add, value = () => self.hp / 2);' })), []);

assert.ok(valid('changeAttr(add, 1);', 'self').some(item => item.scope === 'hookArgs'));
assert.ok(valid('changeAttr(add, 1);', 'this', 'buff').some(item => item.scope === 'hookArgs'));
assert.ok(valid('changeAttr(add, value = () => skill.id);', 'oppo', 'buff').some(item => item.message.includes('技能')));
assert.deepEqual(valid('changeAttr(add, value = () => eventSkill.id);', 'oppo', 'buff'), []);

const operations = ['add', 'addPct', 'final', 'mul', 'ngt', 'nlt', 'set', 'sub', 'subPct'];
for (const attr of ['critical', 'accuracy', 'criticalRate', 'accuracyRate']) {
  const force = !attr.endsWith('Rate');
  const code = 'changeAttr(';
  const items = getCompletions(ws, { hookCode: 'onSkillAttr', hookArgs: { attr }, code, cursor: code.length }).items;
  assert.deepEqual(items.map(item => item.label).sort(), force ? ['add'] : operations);
  assert.deepEqual(valid('changeAttr(add, 1);', 'this', 'skill', attr), []);
  assert.equal(valid('changeAttr(set, 100);', 'this', 'skill', attr).some(item => item.severity === 'error'), force);
}

const complete = (code, cursor = code.length) => getCompletions(ws, { hookCode: 'onSkillAttr', code, cursor }).items;
assert.equal(complete('randRange').find(item => item.label === 'randRange').blocked, true);
assert.equal(complete('changeAttr(add, lazy = () => { return randRange').find(item => item.label === 'randRange').blocked, false);
assert.equal(complete('changeAttr(add, 0, condition = () => randRange').find(item => item.label === 'randRange').blocked, true);
assert.deepEqual(complete('changeAttr(add, 10, ').map(item => item.label).sort(), ['condition', 'description', 'sideEffect']);
assert.deepEqual(complete('changeAttr(add, lazy = () => ({ ok: false }), ').map(item => item.label).sort(), ['condition', 'description', 'preview', 'sideEffect']);
assert.ok(complete('changeAttr(add, ').some(item => item.label === 'lazy' && item.insert === 'lazy = '));
assert.equal(complete('changeAttr(add, lazy = () => ({ ok: false }), preview = () => randRange').find(item => item.label === 'randRange').blocked, true);
const petAttrLazy = getCompletions(ws, { hookCode: 'onPetAttr', code: 'changeAttr(add, ', cursor: 16 }).items.find(item => item.label === 'lazy');
assert.equal(petAttrLazy.blocked, true);
const member = 'changeAttr(set, value = ctx => ctx.current)';
assert.deepEqual(complete(member, member.indexOf('current')), []);

const damageHook = (code, channel = 'attack', target = 'this', kind = 'skill', { direction = 'dealt', stage = 'calculate' } = {}) => validateBlock(ws, null,
  createBlock({ hook: 'onDamageAttr', args: { target, direction, channel, stage }, code }), { object: { kind } });
for (const code of [
  'changeAttr(add, randRange(1, 2));',
  'changeAttr(add, value = () => self.consumeBuff(buff:01001));',
  'if (rand100(50)) changeAttr(addPct, 20);',
  'changeAttr(add, lazy = () => 10);',
  'changeAttr(add, 10, condition = () => self.consumeBuff(buff:01001) > 0);',
  'changeAttr(add, lazy = () => ({ ok: true, value: 10 }), condition = () => rand100(50));',
  'dealHurt(self, self, 10, eventDamage.channel, split = 1);',
  'changeAttr(sub, lazy = (cur) => { dealHurt(self, self, cur / 2, eventDamage.channel, split = 1); return { ok: true, value: cur / 2 }; });',
]) assert.ok(damageHook(code).some(item => item.severity === 'error'), code);
assert.deepEqual(damageHook('changeAttr(final, value = () => oppo.weight);'), []);
assert.deepEqual(damageHook('changeAttr(nlt, lazy = () => ({ ok: true, value: 40 }));'), []);
assert.deepEqual(damageHook('changeAttr(add, lazy = () => ({ ok: true, value: randRange(1, 2) }));', 'fixed'), []);
assert.deepEqual(damageHook('changeAttr(addPct, 20, condition = () => self.hp < 100, description = "HP");'), []);
assert.deepEqual(damageHook('changeAttr(sub, lazy = (cur) => { dealHurt(self, self, cur / 2, eventDamage.channel, split = 1); return { ok: true, value: cur / 2 }; });', 'any', 'this', 'skill', { stage: 'split' }), []);
assert.ok(damageHook('changeAttr(sub, lazy = (cur) => { dealHurt(self, self, cur / 2, fixed); return { ok: true, value: cur / 2 }; });', 'any', 'this', 'skill', { stage: 'split' }).some(item => item.severity === 'error'), 'split stage requires split = 1');
assert.deepEqual(damageHook('changeAttr(sub, lazy = (cur) => { dealHurt(self, oppo, cur / 2, reflect); return { ok: true, value: cur / 2 }; });', 'any', 'self', 'buff', { direction: 'taken', stage: 'shield' }), []);
assert.ok(damageHook('changeAttr(sub, lazy = (cur) => { dealHurt(self, oppo, cur / 2, fixed); return { ok: true, value: cur / 2 }; });', 'any', 'self', 'buff', { direction: 'taken', stage: 'shield' }).some(item => item.severity === 'error'), 'shield stage rejects non-reflect dealHurt');
assert.ok(damageHook('changeAttr(add, 10);', 'any', 'self', 'buff', { direction: 'taken', stage: 'shield' }).some(item => item.severity === 'error'), 'shield stage rejects add');
assert.deepEqual(damageHook('changeAttr(final, 0);', 'percent', 'self', 'buff', { direction: 'taken', stage: 'immune' }), []);
assert.ok(damageHook('changeAttr(sub, 10);', 'percent', 'self', 'buff', { direction: 'taken', stage: 'immune' }).some(item => item.severity === 'error'), 'immune stage only allows final');
assert.ok(damageHook('changeAttr(add, 10);', 'any', 'this', 'skill').some(item => item.scope === 'hookArgs'), 'this + calculate forbids any');
assert.ok(damageHook('changeAttr(add, 10);', 'attack', 'self').some(item => item.scope === 'hookArgs'));
for (const [target, direction] of [['self', 'taken'], ['oppo', 'taken'], ['self', 'dealt'], ['oppo', 'dealt']]) {
  assert.deepEqual(damageHook('changeAttr(add, 10);', 'buff', target, 'buff', { direction }), []);
  assert.ok(damageHook('changeAttr(add, 10);', 'attack', target, 'skill', { direction }).some(item => item.scope === 'hookArgs'));
}
assert.ok(damageHook('changeAttr(add, 10);', 'attack', 'this', 'buff').some(item => item.scope === 'hookArgs'));

// Legacy migration folds changeAttrWith/Lazy/LazyWith and old onDamageAttr args into unified DSL
const legacyDamageWorkspace = normalizeWorkspace({
  hooks: [{ key: 'onDamageAttr', params: [
    { key: 'target', type: 'enum', options: ['this', 'self', 'oppo'] },
    { key: 'direction', type: 'enum', options: ['dealt', 'taken'] },
    { key: 'channel', type: 'enum', options: ['attack', 'fixed'] },
    { key: 'stage', type: 'enum', options: ['calculate'] },
  ] }],
  functions: [
    { key: 'changeAttr', params: [{ key: 'operation', type: 'enum', options: ['add'] }], allowed: ['onPetAttr'] },
    { key: 'changeAttrWith', params: [{ key: 'operation', type: 'enum', options: ['addPct'] }], allowed: ['onDamageAttr'] },
    { key: 'changeAttrLazy', params: [{ key: 'operation', type: 'enum', options: ['nlt'] }], allowed: ['onSkillAttr'] },
    { key: 'changeAttrLazyWith', params: [{ key: 'operation', type: 'enum', options: ['ngt'] }], allowed: ['onBuffAttr'] },
  ],
  buffEffects: [{ key: 'legacy_damage', blocks: [
    { hook: 'onDamageAttr', args: { target: 'oppoTaken', type: 'attachFix' }, code: 'changeAttrLazyWith(add, () => ({ ok: true, value: 10 }), () => self.hp > 0, "HP");' },
  ] }],
});
assert.equal(legacyDamageWorkspace.functions.length, 1);
assert.equal(legacyDamageWorkspace.functions[0].code, 'changeAttr');
assert.deepEqual(legacyDamageWorkspace.buffEffects[0].blocks[0].hookArgs, { target: 'oppo', direction: 'taken', channel: 'fixed', stage: 'calculate' });
assert.equal(legacyDamageWorkspace.buffEffects[0].blocks[0].code, 'changeAttr(add, lazy = () => ({ ok: true, value: 10 }), condition = () => self.hp > 0, description = "HP");');
assert.deepEqual(legacyDamageWorkspace.hooks[0].params[2].options.map(option => option.key), ['attack', 'fixed', 'percent', 'pure', 'buff', 'recoil', 'reflect', 'any']);
assert.ok(valid('changeDamge(add, 20);').some(item => item.severity === 'error'));
assert.deepEqual(getCompletions(ws, { hookCode: 'onDamageAttr', hookArgs: { stage: 'calculate' }, code: 'changeAttr(', cursor: 11 }).items.map(item => item.label).sort(), operations);
assert.deepEqual(getCompletions(ws, { hookCode: 'onDamageAttr', hookArgs: { stage: 'shield' }, code: 'changeAttr(', cursor: 11 }).items.map(item => item.label).sort(), ['final', 'sub', 'subPct']);

for (const pass of [true, false]) {
  const calls = [];
  const context = {
    oppo: { weight: 120 }, add: 'add', addPct: 'addPct', nlt: 'nlt', final: 'final',
    rand100: rate => { calls.push(['rand100', rate]); return pass; },
    randRange: (min, max) => { calls.push(['randRange', min, max]); return 30; },
  };
  const registration = installSkillAttr(context, { defer: true, apply: (op, value) => calls.push([op, value]) });
  for (const [effect, args, channel] of [
    ['opponent_weight_damage', {}, 'attack'],
    ['chance_damage_pct_up', { R: '20', N: '50' }, 'attack'],
    ['damage_minimum', { N: '60' }, 'attack'],
    ['random_bonus_damage', { N: '10', M: '35' }, 'fixed'],
  ]) {
    const [block] = renderInstance(ws, {}, { effect, args }).blocks;
    assert.equal(block.hook.code, 'onDamageAttr');
    assert.deepEqual(block.hookArgs, { target: 'this', direction: 'dealt', channel, stage: 'calculate' });
    vm.runInNewContext(lowerBuffMethodCalls(block.code), context);
  }
  assert.deepEqual(calls, []);
  context.oppo.weight = 95;
  registration.items.forEach(item => registration.settle(item));
  assert.deepEqual(calls, [
    ['final', 95], ['rand100', 20], ...(pass ? [['addPct', 50]] : []),
    ['nlt', 60], ['randRange', 10, 35], ['add', 30],
  ]);
}

for (const countAtSettlement of [0, 1]) {
  let count = 1 - countAtSettlement;
  const reads = [], calls = [];
  const pet = target => ({
    buff(id) { reads.push([target, id]); return { count }; },
    hasBuff(id) { reads.push([target, id]); return count > 0; },
  });
  const context = {
    self: pet('self'), oppo: pet('oppo'), add: 'add', nlt: 'nlt',
    randRange: (min, max) => { calls.push(['randRange', min, max]); return 30; },
  };
  const registration = installSkillAttr(context, { defer: true, apply: (op, value) => calls.push([op, value]) });
  for (const [effect, args] of [
    ['opponent_has_buff_bonus_damage', { X: 'buff:01001', N: '15' }],
    ['opponent_has_buff_random_bonus_damage', { X: 'buff:01001', N: '10', M: '35' }],
    ['self_has_buff_damage_minimum', { X: 'buff:01001', N: '60' }],
  ]) {
    const [block] = renderInstance(ws, {}, { effect, args }).blocks;
    vm.runInNewContext(lowerBuffMethodCalls(block.code).replace(/\bbuff:\d+/g, id => JSON.stringify(id)), context);
  }
  assert.equal(registration.items.length, 3);
  assert.deepEqual(reads, []);
  assert.deepEqual(calls, []);
  assert.deepEqual(registration.items.map(item => item.condition()), Array(3).fill(Boolean(count)));
  assert.deepEqual(calls, [], '条件预览不会抽取伤害随机值');
  reads.length = 0;
  count = countAtSettlement;
  registration.items.forEach(item => registration.settle(item));
  assert.deepEqual(reads, [['oppo', 'buff:01001'], ['oppo', 'buff:01001'], ['self', 'buff:01001']]);
  assert.deepEqual(calls, count ? [['add', 15], ['randRange', 10, 35], ['add', 30], ['nlt', 60]] : []);
}

function collect(instances, { first = true, random = 4, pass = true, pruned = false } = {}) {
  const draws = [], changes = [];
  const context = {
    self: { pid: 1 }, oppo: { pid: 2 }, set: 'set',
    arena: { round: 1, turn: 1, turnRecords: first ? [] : [{ round: 1, turn: 0, movePid: 2 }] },
    rand100: rate => { draws.push(['chance', rate]); return pass; },
    randRange: (min, max) => { draws.push(['range', min, max]); return random; },
    changeAttr: (op, value) => changes.push([op, value]),
  };
  const registrations = installSkillAttr(context, { defer: true });
  installExtendedFunctions(context, ws);
  for (const item of instances) {
    const blocks = renderInstance(ws, {}, item).blocks;
    const source = blocks.map(block => block.code);
    const codes = pruned ? pruneEffectCode('', source, { kind: 'skill', key: 'skill:13370' }).codes : source;
    for (const code of codes) vm.runInNewContext('(() => {\n' + lowerBuffMethodCalls(code) + '\n})()', context);
  }
  return { draws, changes, ...registrations };
}

for (const pruned of [false, true]) for (const first of [true, false]) for (const pass of [true, false]) {
  const rt = collect([
    { effect: anger, args: { R: '50' } },
    { effect: combo, args: { N: '2', M: '5' } },
    { effect: combo, args: { N: '0', M: '0' } },
  ], { first, pass, random: 0, pruned });
  assert.equal(rt.items.length, 3);
  assert.equal(rt.items[0].condition(), first, 'unsatisfied condition still has a visible registration');
  assert.equal(rt.items[0].condition(), first);
  assert.deepEqual(rt.draws, [], 'registration and condition preview never draw randomness');
  assert.deepEqual(rt.changes, [], 'registration does not write the attribute');
  for (const item of rt.items) rt.settle(item);
  assert.deepEqual(rt.draws, [...(first ? [['chance', 50]] : []), ['range', 2, 5], ['range', 0, 0]]);
  assert.deepEqual(rt.changes, Array.from({ length: first && pass ? 3 : 2 }, () => ['set', 0]));
}
console.log('✓ 统一 changeAttr 命名参数、单参 cur 读写、目标限制、随机写操作、延期结算与旧迁移通过');
