import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { allEffects, createWorkspace, createBlock, renderObject, validateBlock, allFunctions, normalizeWorkspace, workspaceKeyIssues } from '../client/src/model.js';
import { getCompletions, diagnosticsFor } from '../client/src/completion.js';
import { PET_FIELDS, PET_INIT_FIELDS, PET_STATE_FIELDS, ARENA_FIELDS, SKILL_FIELDS, BUFF_FIELDS, ITEM_FIELDS, VARIABLES_TS, variablesForContext } from '../client/src/battle-variables.js';
import { CONFIG_TS, SKILL_CONFIG_FIELDS, BUFF_CONFIG_FIELDS } from '../client/src/config-types.js';
import { CHANGE_STATE_METHOD, PET_BUFF_MUTATIONS, TRANSFORM_METHOD } from '../client/src/battle-types.js';
import { codeCalls } from '../client/src/code-syntax.js';
import { variableContext } from '../client/src/code-variables.js';
import { highlightedTs } from '../client/src/ui/ts-highlight.js';
import { buildAiPrompt } from '../client/src/ai.js';
import { BUILTIN_FUNCTIONS, BUILTIN_FUNCTIONS_TS, isBuiltinFunction } from '../client/src/builtin-functions.js';
import { lowerBuffMethodCalls } from '../client/src/buff-arguments.js';
import { migrateBuffCode } from '../client/src/buff-migration.js';
import { buffView, installPetBuffMethods } from './battle-context.mjs';

const demo = JSON.stringify(loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url)));
const data = JSON.parse(demo), ws = createWorkspace(data);
const complete = code => getCompletions(ws, { hookCode: 'onSkillDefault', code, cursor: code.length }).items;
const labels = code => complete(code).map(item => item.label);
const petFields = [...PET_FIELDS, ...PET_BUFF_MUTATIONS, CHANGE_STATE_METHOD, TRANSFORM_METHOD].map(field => field.key).concat('skill', 'buff', 'hasBuff', 'item', 'bagItemCount', 'hasEmblem');
const check = code => validateBlock(ws, null, createBlock({ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code }));
for (const removed of ['clearPetState', 'copyPetState', 'transferPetState', 'modifyPetBuffExt']) {
  assert.ok(!allFunctions(ws).some(fn => fn.code === removed), removed + ' 不再作为可用函数');
  assert.ok(!labels(removed).includes(removed), removed + ' 不再参与补全');
}

for (const target of ['self', 'oppo']) {
  assert.ok(labels(target.slice(0, 2)).includes(target));
  assert.deepEqual(new Set(labels(`${target}.`)), new Set(petFields));
  assert.deepEqual(new Set(labels(`${target}.buff(buff:01003).`)), new Set(BUFF_FIELDS.map(field => field.key)));
  assert.deepEqual(new Set(labels(`${target}.skill(skill:10001).`)), new Set(SKILL_FIELDS.map(field => field.key)));
  assert.deepEqual(new Set(labels(`${target}.skills[0].`)), new Set(SKILL_FIELDS.map(field => field.key)));
  assert.deepEqual(new Set(labels(`${target}.item(item:400001).`)), new Set(ITEM_FIELDS.map(field => field.key)));
  assert.deepEqual(new Set(labels(`${target}.items[0].`)), new Set(ITEM_FIELDS.map(field => field.key)));
  for (const field of PET_FIELDS) assert.deepEqual(check(`${target}.${field.key}`), []);
  assert.deepEqual(check(`${target}.buff(buff:01003).count`), []);
  for (const field of [...Object.values(PET_STATE_FIELDS), 'mhp', 'alive']) {
    for (const operator of ['+=', '-=', '=']) {
      const diagnostics=check(`${target}.${field} ${operator} 100;`);
      if(field==='alive'&&operator!=='=')assert.ok(diagnostics.some(item=>item.severity==='error'),`${field} ${operator}`);
      else assert.deepEqual(diagnostics,[]);
    }
    for (const operator of ['*=', '/=', '%=', '**=', '&&=', '||=', '??=', '&=', '|=', '^=', '<<=', '>>=', '>>>=']) {
      assert.ok(check(`${target}.${field} ${operator} 2`).some(item => item.severity === 'error'), `${field} ${operator}`);
    }
    for (const code of [`${target}.${field}++`, `--${target}.${field}`, `++(${target}.${field})`, `(${target}.${field}) *= 2`]) {
      assert.ok(check(code).some(item => item.severity === 'error'), code);
    }
  }
}
assert.deepEqual(Object.keys(PET_STATE_FIELDS).sort(), ['hp', 'anger', 'atk', 'def', 'spk', 'spf', 'spd', 'hit', 'eva'].sort());
assert.deepEqual(PET_FIELDS.filter(field => field.operators).map(field => field.key).sort(), [...Object.values(PET_STATE_FIELDS), 'mhp', 'alive'].sort());
const monsterIdIndex = PET_FIELDS.findIndex(field => field.key === 'monsterId');
assert.deepEqual(PET_FIELDS.slice(monsterIdIndex + 1, monsterIdIndex + 14).map(field => field.key), ['selectedSkillId', 'selectedTargetPid', 'init', 'entry', 'skills', 'buffs', 'items', 'emblems', 'vars', 'alive', 'hp', 'mhp', 'anger']);
const petSchema=VARIABLES_TS.match(/export interface Pet \{([\s\S]*?)\n\}/)[1];
assert.match(petSchema, /readonly monsterId: i32;[^\n]*\n    readonly selectedSkillId: i32;[^\n]*\n    readonly selectedTargetPid: i32;[^\n]*\n    readonly init: PetInit;[^\n]*\n    readonly entry: PetEntry;[^\n]*\n    readonly skills: Skill\[\];[^\n]*\n    readonly skill\(skillId: i32\): Skill;[^\n]*\n    readonly buffs: Buff\[\];[^\n]*\n(?:    \/\/[^\n]*\n)*    readonly buff\(buffId: i32\): Buff;[^\n]*\n    readonly hasBuff\(buffId: i32\): boolean;[^\n]*\n    readonly items: Item\[\];[^\n]*\n    readonly item\(itemId: i32\): Item;[^\n]*\n    readonly bagItemCount\(itemId: i32\): i32;[^\n]*\n    readonly emblems: i32\[\];[^\n]*\n    readonly hasEmblem\(emblemId: i32\): boolean;[^\n]*\n\n    readonly vars: PetVars;[^\n]*\n\n    #\[op\(set\)\]\n    alive: i32;/);
assert.deepEqual(petSchema.split('\n').filter(line => /^    (?:readonly (?:skill|buff|hasBuff|item|bagItemCount|hasEmblem)|attachBuff|consumeBuff|removeBuff|changeState|transform)\(/.test(line)), [
  '    readonly skill(skillId: i32): Skill; // 查询技能',
  '    readonly buff(buffId: i32): Buff; // 查询印记',
  '    readonly hasBuff(buffId: i32): boolean; // 是否持有指定印记',
  '    readonly item(itemId: i32): Item; // 查询道具',
  '    readonly bagItemCount(itemId: i32): i32; // 查询所属队伍战斗背包中指定道具的剩余数量',
  '    readonly hasEmblem(emblemId: i32): boolean; // 是否佩戴指定纹章',
  '    attachBuff(buffId: i32, *, round?: i32, count?: i32, point?: i32, value?: i32, roundOp?: BuffMergeOp, countOp?: BuffMergeOp, pointOp?: BuffMergeOp, valueOp?: BuffMergeOp, sideEffect: i32 = 0): i32; // 施加印记（count/point 叠加时返回实际增量，其余成功返回 1，被拦截返回 0）',
  '    consumeBuff(buffId: i32, *, count?: i32, point?: i32): i32; // 消耗印记个数/层数或点数，返回实际消耗量',
  '    removeBuff(buffId: i32): void; // 移除印记',
  '    changeState(attr: StateAttr, op: StateOp, amount: i32, *, sideEffect: i32 = 0, transferred: i32 = 0): i32; // 修改精灵状态（走完整 onStateChange 管线，支持传 sideEffect / transferred），返回实际变化量 after - before',
  '    transform(monsterId: i32, *, keepSkills: i32 = 0, keepFeature: i32 = 0, keepEmblems: i32 = 1, keepHpMode: i32 = 0, keepStages: i32 = 1, keepBuffs: i32 = 1, keepTransform: i32 = 1): void; // 战斗内变身/切换形态（更新形态 ID、属性、种族值、技能与特性，并触发 onPetChange(in, transform)）',
]);
assert.doesNotMatch(petSchema, /clearBuff\(/);
assert.match(VARIABLES_TS, /export type StateAttr = 'hp' \| 'anger' \| 'mhp' \| 'alive' \| 'atk' \| 'def' \| 'spk' \| 'spf' \| 'spd' \| 'hit' \| 'eva';/);
assert.match(VARIABLES_TS, /export type StateOp = 'add' \| 'sub' \| 'set';/);
assert.match(VARIABLES_TS, /readonly immuneSideEffect: i32;/);
assert.match(VARIABLES_TS, /readonly canSwitch: i32;/);
assert.match(VARIABLES_TS, /readonly typeRate: i32;/);
assert.match(VARIABLES_TS, /readonly moveCount: i32;/);
assert.match(VARIABLES_TS, /export interface PetVars \{/);
assert.deepEqual(check('self.vars.revived = 1; self.vars.emblemDmgCount += 1;'), []);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'self', attr: 'atk' }, code: 'self.vars.x = 1;' })).some(item => item.severity === 'error'));
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onMoveStart', args: { target: 'self' }, code: 'actionEvent.blocked = 1;' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onMoveEnd', args: { target: 'self' }, code: 'self.vars.done = 1;' })), []);
assert.match(VARIABLES_TS, /declare const eventTarget: Pet;/);
assert.match(CONFIG_TS, /readonly polarity: i32 \| null;/);
assert.match(CONFIG_TS, /readonly dispellable: i32 \| null;/);
assert.match(CONFIG_TS, /readonly copyable: i32 \| null;/);
assert.match(VARIABLES_TS, /sideEffect: i32 = 0,\n\): void;/);
assert.deepEqual(check('const d = oppo.changeState(anger, sub, 10); self.anger += -d;'), []);
assert.deepEqual(check('self.changeState(atk, sub, 1, sideEffect = 1);'), []);
assert.deepEqual(check('oppo.changeState(atk, sub, 1, transferred = 1);'), []);
assert.deepEqual(check('self.attachBuff(buff:03001, value = 10, sideEffect = 1);'), []);
assert.match(VARIABLES_TS, /export interface PetEntry \{/);
assert.deepEqual(check('const h = self.entry.hp; const s = self.entry.atkStage;'), []);
assert.ok(check('self.entry.hp = 100;').some(item => item.message.includes('只读')));
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'self', attr: 'atk', phase: 'post' }, code: 'changeAttr(nlt, value = () => self.spk);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onStateChange', args: { target: 'self', attr: 'anyStage', op: 'add', phase: 'after' }, code: 'oppo.changeState(eventStateChange.attr, add, eventStateChange.amount, transferred = 1);' })), []);
assert.ok(check('oppo.changeState(anyStage, add, 1);').some(item => item.severity === 'error'));
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetChange', args: { target: 'self', when: 'in', reason: 'switch' }, code: 'if (eventPetChange.prev != null && eventPetChange.prev.type1 == petType:4) { self.atkStage += 1; }' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'self', attr: 'guaranteedCombo', phase: 'modify' }, code: 'changeAttr(add, 1);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'self', attr: 'oppoEvasionRate', phase: 'modify' }, code: 'changeAttr(add, 15);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'type1', phase: 'modify' }, code: 'changeAttr(set, petType:22);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'category', phase: 'modify' }, code: 'changeAttr(set, skillCategory:2);' })), []);
assert.deepEqual(check('dealHurt(self, oppo, 100, attack, typeRate = 200);'), []);
assert.deepEqual(check('dealHurt(self, self, 20, recoil, sideEffect = 1, nonLethal = 1);'), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'power' },
  code: 'changeAttr(sub, 10, sideEffect = 1);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'typeRate' },
  code: 'changeAttr(nlt, 175);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'self', attr: 'immuneSideEffect' },
  code: 'changeAttr(add, 1);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'oppo', attr: 'canSwitch' },
  code: 'changeAttr(set, 0);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'oppo', attr: 'featureEnabled' },
  code: 'changeAttr(set, 0);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'selfAtkStage' },
  code: 'changeAttr(nlt, 0);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'selfSpkStage' },
  code: 'changeAttr(nlt, 0);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'attackMode' },
  code: 'changeAttr(set, 1);' })), []);
assert.deepEqual(check('const star = config.monster(self.monsterId).starLv; if (self.featureEnabled > 0 && star >= 5) { self.hp += star; }'), []);
assert.match(VARIABLES_TS, /readonly featureEnabled: i32;/);
assert.match(VARIABLES_TS, /readonly selfAtkStage: i32;/);
assert.match(VARIABLES_TS, /readonly selfSpkStage: i32;/);
assert.match(VARIABLES_TS, /readonly attackMode: i32;/);
assert.match(CONFIG_TS, /readonly starLv: i32;/);
assert.ok(labels('self.attachBuff(buff:03001, ').includes('sideEffect'));
assert.ok(labels('dealHurt(self, self, 10, recoil, ').includes('sideEffect'));
assert.ok(labels('dealHurt(self, self, 10, recoil, ').includes('nonLethal'));
assert.ok(getCompletions(ws, { hookCode: 'onSkillAttr', code: 'changeAttr(sub, 10, ', cursor: 20 }).items.some(item => item.label === 'sideEffect'));
assert.equal(lowerBuffMethodCalls('changeAttr(sub, 10, sideEffect = 1)'), 'changeAttr(sub, 10, { sideEffect : 1 })');
assert.equal(lowerBuffMethodCalls('dealHurt(self, self, 10, recoil, sideEffect = 1, nonLethal = 1)'), 'dealHurt(self, self, 10, recoil, { sideEffect : 1, nonLethal : 1 })');
assert.equal(lowerBuffMethodCalls('self.attachBuff(buff:03001, value = 10, sideEffect = 1)'), 'self.attachBuff(buff:03001, { value : 10, sideEffect : 1 })');
assert.deepEqual(check('self.changeState(alive, set, 0);'), []);
assert.ok(check('self.changeState(alive, add, 1);').some(item => item.severity === 'error' && item.message.includes('alive')));
assert.ok(check('self.changeState(power, add, 1);').some(item => item.severity === 'error' && item.message.includes('状态属性')));
assert.ok(check('self.changeState(atk, mul, 2);').some(item => item.severity === 'error' && item.message.includes('操作')));
assert.ok(check('self.changeState(atk, sub);').some(item => item.severity === 'error' && item.message.includes('数值')));
assert.ok(check('self.changeState(atk, sub, 1, unknown = 1);').some(item => item.severity === 'error' && item.message.includes('命名参数')));
assert.ok(check('self.changeState(atk, sub, 1, sideEffect = 1, sideEffect = 0);').some(item => item.severity === 'error' && item.message.includes('重复')));
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'self', attr: 'atk' }, code: 'self.changeState(atk, add, 1);' }))
  .some(item => item.severity === 'error' && item.message.includes('禁止修改状态')));
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'power' }, code: 'self.changeState(anger, sub, 10);' }))
  .some(item => item.severity === 'error' && item.message.includes('只读阶段')));
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'power' },
  code: 'changeAttr(add, lazy = () => { const d = -self.changeState(anger, sub, 10); return d > 0 ? { ok: true, value: d } : { ok: false }; });' })), []);
assert.ok(labels('self.changeState(').includes('anger') && labels('self.changeState(').includes('atk'));
assert.deepEqual(labels('self.changeState(atk, ').sort(), ['add', 'set', 'sub']);
assert.deepEqual(labels('self.changeState(atk, sub, 1, '), ['sideEffect', 'transferred']);
assert.equal(lowerBuffMethodCalls('self.changeState(atk, sub, 1, sideEffect = 1, transferred = 1)'), 'self.changeState(atk, sub, 1, { sideEffect : 1, transferred : 1 })');
assert.equal(lowerBuffMethodCalls('oppo.changeState(anger, sub, 10)'), 'oppo.changeState(anger, sub, 10)');
for (const { key } of PET_BUFF_MUTATIONS) {
  assert.ok(labels(`self.${key}(buff:0100`).some(label => label === 'buff:01003'), key);
}
for(const field of [...Object.values(PET_STATE_FIELDS),'mhp'])assert.match(petSchema,new RegExp('#\\[op\\(set, add, sub\\)\\]\\n    '+field+': i32;'));
assert.doesNotMatch(VARIABLES_TS, /#\[op[^\n]*\]\s*\n\s*readonly\b/, '操作注解不与 readonly 同时使用');
assert.ok(check('const pet = self; pet.alive += 1;').some(item=>item.message.includes('只支持 =')));
assert.ok(check('for (const pet of arena.pets) { pet.alive -= 1; }').some(item=>item.message.includes('只支持 =')));
for (const field of PET_FIELDS.filter(field => !field.operators)) {
  assert.ok(check(`self.${field.key} = 100`).some(item => item.message.includes('只读')), field.key);
}
assert.ok(check('self.buff = 1').some(item => item.message.includes('只读')));
assert.deepEqual(check('self.buff(buff:01003).count -= 1'), []);
assert.deepEqual(new Set(labels('arena.')), new Set(ARENA_FIELDS.map(field => field.key)));
assert.ok(labels('ar').includes('arena'));
assert.equal(complete('arena.fighting')[0].detail, '对战区精灵');
assert.match(VARIABLES_TS, /readonly weight: i32;[^\n]*\n    readonly sex: i32;[^\n]*petSex:1/);
assert.match(VARIABLES_TS, /readonly fightingPets: Pet\[\]; \/\/ 对战区精灵/);
assert.deepEqual(check('arena.fightingPets'), []);
for (const operator of ['=', '+=', '-=']) {
  assert.ok(check(`arena.fightingPets ${operator} []`).some(item => item.message.includes('只读')), operator);
}
const fightingLoop = `for (const pet of arena.fightingPets) {
    if (pet.hp > 0) {
        pet.anger += 15
    }
}`;
assert.deepEqual(diagnosticsFor(ws, null, createBlock({ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: fightingLoop })), [],
  'for...of 不误报为未定义函数，对战区精灵数组可读取');
const testArena = { fightingPets: [{ hp: 100, anger: 5 }, { hp: 0, anger: 10 }, { hp: 1, anger: 0 }] };
new Function('arena', fightingLoop)(testArena);
assert.deepEqual(testArena.fightingPets.map(pet => pet.anger), [20, 10, 15]);
// 使用完整代码和中间光标，覆盖闭合循环体内的实际编辑场景。
const completeAt = marked => {
  const cursor = marked.indexOf('|');
  return getCompletions(ws, { hookCode: 'onGameStart', code: marked.replace('|', ''), cursor }).items;
};
const labelsAt = marked => completeAt(marked).map(item => item.label);
const loop = body => `for (const pet of arena.fightingPets) {\n${body}\n}`;
assert.deepEqual(new Set(labelsAt(loop('pet.|'))), new Set(petFields));
assert.deepEqual(labelsAt(loop('if (pet.alive > 0) { pet.ang| }')), ['anger', 'canChangeWeather', 'changeState']);
assert.equal(completeAt(loop('pe|')).find(item => item.label === 'pet').detail, 'pet: Pet');
assert.deepEqual(labelsAt('for (let fighter of arena.fightingPets) { fighter.hp| }'), ['hp', 'mhp']);
assert.deepEqual(labelsAt('for (const pet of arena.fightingPets) {\npet.ang|'), ['anger', 'canChangeWeather', 'changeState'], '支持未写完的循环体');
assert.deepEqual(labelsAt(loop('') + '\npet.|'), [], '循环变量不会泄漏到循环之后');
assert.deepEqual(labelsAt('pet.|\n' + loop('')), [], '循环变量不会泄漏到循环之前');
assert.deepEqual(labelsAt('for (const pet of arena.fightingPets) pet.hp += 1;\npet.|'), []);
assert.deepEqual(labelsAt('for (const pet of arena.fightingPets) pet.hp| += 1;'), ['hp', 'mhp']);
assert.deepEqual(labelsAt(loop('{ let pet = 1; pet.| }')), [], '内层同名变量遮蔽精灵类型');
assert.deepEqual(labelsAt(loop('{ let pet = 1; }\npet.ang|')), ['anger', 'canChangeWeather', 'changeState'], '离开内层作用域后恢复精灵类型');
assert.deepEqual(labelsAt(loop('for (const pet of unknownPets) { pet.| }')), [], '未知集合不推断为精灵');
assert.deepEqual(labelsAt(loop('for (const other of arena.fightingPets) { pet.hp| }')), ['hp', 'mhp']);
assert.deepEqual(labelsAt('const pets = arena.fightingPets;\nfor (const pet of pets) { pet.ang| }'), ['anger', 'canChangeWeather', 'changeState']);
assert.deepEqual(labelsAt('const pet = self;\npet.hp|'), ['hp', 'mhp']);
for (const fake of ['// for (const pet of arena.fightingPets) {', '/* for (const pet of arena.fightingPets) { */',
  '"for (const pet of arena.fightingPets) {"']) {
  assert.deepEqual(labelsAt(`${fake}\npet.|`), [], '注释和字符串不能声明精灵变量');
}
assert.deepEqual(labelsAt(loop('pet.buff(buff:01003).|')).sort(), BUFF_FIELDS.map(field => field.key).sort());
const localBuffItems = completeAt(loop('pet.buff(bu|)'));
assert.ok(localBuffItems.length && localBuffItems.every(item => item.label.startsWith('buff:') && item.kind === 'enum'));
assert.equal(localBuffItems.find(item => item.label === 'buff:01003').suffix, ')');
assert.deepEqual(check(loop('pet.buff(buff:01003).count')), [], '局部精灵 buff 方法不再误报未定义');
assert.ok(check(loop('pet.buff(buff:99999).count')).some(item => item.message.includes('收到 buff:99999')));
assert.ok(check(loop('pet.hpx')).some(item => item.message.includes('没有属性')));
assert.ok(check(loop('pet.pid = 1')).some(item => item.message.includes('只读')));
assert.ok(check(loop('pet.hp *= 2')).some(item => item.message.includes('只支持')));
assert.deepEqual(check(loop('pet.buff(buff:01003).count = 1')), []);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', code: loop('pet.anger += 1') }))
  .some(item => item.message.includes('只能用于事件')), '局部精灵不能绕过写入事件限制');
const localPreview = renderObject(ws, { effects: [createBlock({ hook: 'onGameStart', code: loop('pet.buff(buff:01003).count') })] });
assert.match(localPreview, /pet.buff\(buff:01003\).count\/\/buff:01003 中毒/);
assert.ok(VARIABLES_TS.includes('export interface Skill {'));
assert.ok(VARIABLES_TS.includes('export interface Buff {'));
assert.ok(!VARIABLES_TS.includes('BuffState'));
assert.match(VARIABLES_TS, /readonly id: i32; \/\/ 印记 ID，使用 buff: 标记/);
for (const cfg of BUFF_CONFIG_FIELDS) assert.ok(BUFF_FIELDS.some(f => f.key === cfg.key && !f.operators), 'Buff contains readonly BuffConfig.' + cfg.key);
assert.ok(SKILL_CONFIG_FIELDS.some(f => f.key === 'type1') && !SKILL_CONFIG_FIELDS.some(f => f.key === 'petType' || f.key === 'type'), 'SkillConfig uses type1');
assert.match(CONFIG_TS, /readonly type1: i32; \/\/ 技能属性/);
const onSkillAttrOptions = data.hooks.find(h => h.key === 'onSkillAttr').params.find(p => p.key === 'attr').options;
for (const key of [...SKILL_CONFIG_FIELDS.map(f => f.key), ...onSkillAttrOptions]) {
  assert.ok(SKILL_FIELDS.some(f => f.key === key && !f.operators), 'Skill contains readonly ' + key);
}
assert.ok(check('self.skills[0].anger = 10').some(item => item.message.includes('只读')));
assert.ok(check('self.skill(skill:10001).power += 10').some(item => item.message.includes('只读')));
assert.ok(check('self.buffs[0].elapse = 0').some(item => item.message.includes('只读')));
assert.ok(VARIABLES_TS.includes('export interface Item {'));
assert.deepEqual(check('self.items[0].count -= 1'), []);
assert.ok(check('self.items[0].id = 1').some(item => item.message.includes('只读')));
for (const field of ['round', 'count', 'point', 'value']) assert.match(VARIABLES_TS,
  new RegExp('#\\[op\\(set, add, sub, mul\\)\\]\\n    '+field+': i32;'));
const buffSchema = VARIABLES_TS.match(/export interface Buff \{([\s\S]*?)\n\}/)[1];
assert.match(buffSchema, /readonly valueMerge: BuffMergeOp;[^\n]*\n    readonly polarity: i32;[^\n]*\n    readonly dispellable: i32;[^\n]*\n    readonly copyable: i32;[^\n]*\n    readonly shield: i32;[^\n]*\n    readonly vars: BuffVars;[^\n]*\n\n    #\[op\(set, add, sub, mul\)\]\n    round: i32;[^\n]*\n    #\[op\(set, add, sub, mul\)\]\n    count: i32;[^\n]*\n    #\[op\(set, add, sub, mul\)\]\n    point: i32;[^\n]*\n    #\[op\(set, add, sub, mul\)\]\n    value: i32;/, 'Buff 只读字段在前，空行分隔，可写字段按 round/count/point/value 排列');
assert.match(VARIABLES_TS, /#\[op\(set\)\]\n    weatherId: i32;/);
assert.match(VARIABLES_TS, /export interface PetInit \{\n    readonly hp: i32;[^\n]*\n    readonly mhp: i32;/);
assert.match(VARIABLES_TS, /readonly init: PetInit;/);
assert.match(VARIABLES_TS, /readonly buffs: Buff\[\];/);
assert.match(VARIABLES_TS, /buff\(buffId: i32\): Buff;/);
const buffFields = BUFF_FIELDS.map(field => field.key).sort();
const buffLoop = body => loop(`for (const buff of pet.buffs) {\n${body}\n}`);
assert.deepEqual(labelsAt(buffLoop('buff.|')).sort(), buffFields);
assert.deepEqual(labelsAt(buffLoop('if (config.buff(buff.id).ela|) { buff.round -= 1 }')), ['elapse']);
assert.equal(completeAt(buffLoop('bu|')).find(item => item.label === 'buff').detail, 'buff: Buff');
assert.deepEqual(labelsAt(loop('for (const buff of pet.buffs) {}\nbuff.|')), [], '印记循环变量不泄漏');
assert.deepEqual(labelsAt(buffLoop('{ const buff = 1; buff.| }')), [], '同名变量会遮蔽印记类型');
assert.deepEqual(labelsAt(buffLoop('{ const buff = 1; }\nbuff.ro|')).sort(), ['defaultRound', 'round', 'roundMerge']);
assert.deepEqual(labelsAt(loop('const marks = pet.buffs;\nfor (const mark of marks) { mark.| }')).sort(), buffFields);
assert.deepEqual(labelsAt(loop('const mark = pet.buff(buff:01003);\nmark.|')).sort(), buffFields);
const petInitKeys = PET_INIT_FIELDS.map(field => field.key).sort();
assert.deepEqual(labelsAt(loop('pet.init.|')), petInitKeys);
assert.deepEqual(labelsAt(loop('const initial = pet.init;\ninitial.|')), petInitKeys);
assert.deepEqual(labels('self.init.'), petInitKeys);
assert.deepEqual(labels('self.init.iv.'), ['atk', 'def', 'hp', 'spd', 'spf', 'spk']);
assert.deepEqual(labels('config.character(self.init.character).'), ['atk', 'def', 'hp', 'id', 'name', 'spd', 'spf', 'spk']);
assert.deepEqual(labels('self.buffs[0].').sort(), buffFields);
assert.deepEqual(labels('arena.fightingPets[0].init.'), petInitKeys);
for (const owner of ['self.buff(buff:01003)', 'self.buffs[0]']) {
  for (const field of ['round', 'count', 'point', 'value']) {
    for (const op of ['+=', '-=', '=', '*=']) assert.deepEqual(check(`${owner}.${field} ${op} 1`), []);
    for (const op of ['/=', '%=', '**=', '&&=', '||=', '??=', '&=', '|=', '^=', '<<=', '>>=', '>>>=', '++', '--']) {
      assert.ok(check(`${owner}.${field} ${op} 1`).some(item => item.message.includes('只支持')), field + op);
    }
  }
  assert.ok(check(`${owner}.id = 1`).some(item => item.message.includes('只读')));
}
for (const field of ['round', 'count', 'point', 'value']) for (const op of ['+=', '-=', '=', '*=']) {
  assert.deepEqual(check(buffLoop(`buff.${field} ${op} 1`)), []);
  assert.deepEqual(check(`const mark = self.buff(buff:01003); mark['${field}'] ${op} 1`), []);
  const code = `const mark = self.buff(buff:01003); mark.${field} ${op} 1`;
  assert.ok(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', code }))
    .some(item => item.message.includes('禁止赋值')), '别名不能绕过属性事件的印记写入限制');
}
assert.deepEqual(check(buffLoop('if (config.buff(buff.id).elapse) { buff.round -= 1 }')), []);
assert.deepEqual(check(loop('pet.mhp = pet.init.mhp\npet.hp = min(pet.init.hp, pet.mhp)')), []);
for (const expression of ['self.init.hp', 'self.init.mhp', 'self.init', 'self.buffs']) {
  assert.ok(check(`${expression} = 1`).some(item => item.message.includes('只读')), expression);
}
assert.ok(check(loop('pet.init.hp = 1')).some(item => item.message.includes('只读')));
assert.ok(check(loop('const initial = pet.init; initial.mhp += 1')).some(item => item.message.includes('只读')));
assert.ok(check(buffLoop('buff.id = 1')).some(item => item.message.includes('只读')));
assert.deepEqual(check(buffLoop('buff.round *= 2')), []);
assert.ok(check(loop('pet.init.unknown')).some(item => item.message.includes('没有属性')));
assert.ok(check(buffLoop('buff.unknown')).some(item => item.message.includes('没有属性')));
assert.deepEqual(check('/* self.init.hp = 1 */\n"self.buffs[0].id = 1"'), []);
assert.deepEqual(check('arena.weatherId = weather:20002'), []);
for (const operator of ['+=', '-=', '*=', '++']) {
  assert.ok(check(`arena.weatherId ${operator} 1`).some(item => item.severity === 'error'), operator);
}
assert.deepEqual(check('if (arena.weatherId == weather:20001 || self.hp === 100 || oppo.hp != 100) { self.hp += 1 }'), []);
for (const hook of ['onSkillDefault', 'onTurnStart', 'onTurnEnd', 'onGameStart', 'onGameEnd', 'onRoundStart', 'onRoundEnd', 'onBuffChange', 'onPetChange']) {
  const args = hook === 'onSkillDefault' ? { target: 'this', when: 'hit' }
    : hook === 'onBuffChange' ? { target: 'this', when: 'start', phase: 'after', attr: 'none', reason: 'any' }
      : hook === 'onPetChange' ? { target: 'self', when: 'out', reason: 'any' }
        : { target: 'self' };
  assert.deepEqual(validateBlock(ws, null, createBlock({ hook, args, code: 'self.hp += 1' })), []);
}
for (const hook of ['onGameStart', 'onRoundEnd']) {
  for (const field of PET_FIELDS.filter(field => field.operators)) {
    assert.deepEqual(validateBlock(ws, null, createBlock({ hook, code: `self.${field.key} = 1` })), [],
      `${hook} 允许写入 ${field.key}`);
  }
  assert.ok(validateBlock(ws, null, createBlock({ hook, code: 'self.pid = 1' }))
    .some(item => item.message.includes('只读')), `${hook} 不改变 pid 的只读限制`);
}
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', code: 'self.hp += 1' }))
  .some(item => item.message.includes('只能用于事件')));
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onTurnStart', code: 'arena.weatherId = weather:20002' }))
  .some(item => item.message.includes('只能用于事件')));
assert.deepEqual(validateBlock(ws, null, { code: 'self.hp -= 1\narena.weatherId = weather:20002' }, { hookless: true }), []);
assert.deepEqual(check('/* self.hp *= 2 */\n"arena.weatherId += 1"\n// self.mhp = 1'), []);
for (const code of ['arena.weatherId = ', 'if (arena.weatherId === ', 'arena.weatherId != ']) {
  const items = complete(code);
  assert.equal(items.length, ws.objects.filter(item => item.kind === 'weather').length);
  assert.ok(items.every(item => item.kind === 'enum' && item.label.startsWith('weather:') && !item.suffix));
}
assert.ok(!complete('arena.weatherId += ').some(item => item.label.startsWith('weather:')));
assert.deepEqual(labels('changeAttr(add,self.h'), ['canChangeWeather', 'canSwitch', 'height', 'hp', 'mhp', 'weight',
  'attachBuff', 'changeState', 'hasBuff', 'hasEmblem']);
assert.deepEqual(labels('config.buff(buff:01003).el'), ['dispellable', 'elapse', 'shield']);
assert.deepEqual(check('if (self.canChangeWeather > 0 && currentAction.hasTag("weakPoint") && config.monster(self.monsterId).numbersId > 0) { self.hp += totalIv(self); }'), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'self', attr: 'criticalDamageRate', phase: 'modify' }, code: 'if (eventSkill.hasTag("weakPoint")) { changeAttr(addPct, 20); }' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'this', direction: 'dealt', channel: 'attack', stage: 'calculate' }, code: 'changeAttr(mul, 2, condition = () => eventDamage.piercedShield > 0);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onBuffChange', args: { target: 'self', when: 'attach', phase: 'before', attr: 'elapse' }, code: 'changeAttr(set, 0);' })), []);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onBuffChange', args: { target: 'self', when: 'end', phase: 'after', attr: 'none', reason: 'point' }, code: 'if (eventBuff.shield > 0) { oppo.attachBuff(buff:01004, value = 50); }' })), []);
assert.deepEqual(new Set(labels('oppo.buff(\n buff:01003\n).')), new Set(buffFields));
assert.deepEqual(new Set(labels('self.buff(self.buff(buff:01003).count).')), new Set(buffFields));
assert.deepEqual(labels('self.unknown.'), [], '未知成员不退回全局函数提示');
assert.ok(complete('self.buff(').every(item => item.kind === 'enum' && item.label.startsWith('buff:')));
assert.equal(complete('self.buff(buff:01003')[0].suffix, ')');
assert.equal(complete('self.buff(buff:01003')[0].detail.includes('中毒'), true);
assert.ok(!complete('').some(item => item.label.startsWith('buff:')), '印记枚举只在印记实参内提示');
const parameterCode = 'self.buff($';
assert.deepEqual(getCompletions(ws, { code: parameterCode, cursor: parameterCode.length,
  effect: { params: [{ key: 'X', type: 'buff' }] } }).items.map(item => item.label), ['$X']);
assert.ok(check('self.hpx').some(item => item.message.includes('没有属性')));
assert.ok(check('self.buff(buff:01003).unknown').some(item => item.message.includes('没有属性')));
assert.ok(check('self.buff()').some(item => item.message.includes('需要 1 个')));
assert.ok(check('self.buff(buff:99999).count').some(item => item.message.includes('收到 buff:99999')));
assert.ok(check('self.buff(skill:10001).count').some(item => item.message.includes('收到 skill:10001')));
assert.deepEqual(diagnosticsFor(ws, null, createBlock({ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' },
  code: '/* self.unknown( */\n"self.unknown($BAD)"\n// oppo.unknown(\nself.buff(buff:01003).count' })), []);

const previewCode = 'let t1 = self.buff(buff:01003).count + oppo.buff(buff:01004).count\n' +
  'let t2 = self.buff(\n buff:01003\n).round\n' +
  '/* self.buff(buff:01003).count */\n"self.buff(buff:01003).count"';
const rendered = renderObject(ws, { effects: [createBlock({ hook: 'onSkillDefault', code: previewCode })] });
assert.match(rendered, /count \+ oppo.buff\(buff:01004\).count\/\/buff:01003 中毒;buff:01004 流血/);
assert.ok(check('config.buff(buff:01003).elapse = 1').some(item => item.message.includes('只读')));
for (const options of ['', ', count = 2', ', round = 2', ', point = 50', ', value = -30', ', value = 10, valueOp = add', ', round = 3, roundOp = nlt', ', count = 0, round = max(2, 3)', ', round = 2, count = -1']) {
  assert.deepEqual(check(`oppo.attachBuff(1003${options});`), []);
}
assert.deepEqual(labels('oppo.attachBuff(1003, '), ['count', 'countOp', 'point', 'pointOp', 'round', 'roundOp', 'sideEffect', 'value', 'valueOp']);
assert.deepEqual(labels('oppo.attachBuff(1003, count = max(0, 2), '), ['countOp', 'point', 'pointOp', 'round', 'roundOp', 'sideEffect', 'value', 'valueOp']);
assert.equal(complete('oppo.attachBuff(1003, c').find(i => i.label === 'count').insert, 'count = ');
assert.deepEqual(new Set(labels('oppo.attachBuff(1003, valueOp = ')), new Set(['set', 'add', 'nlt']));
assert.ok(check('oppo.attachBuff(1003, valueOp = bad);').some(issue => issue.severity === 'error'));
assert.deepEqual(check('self.hasBuff(buff:01003); self.consumeBuff(1003); self.consumeBuff(1003, count = 2); self.consumeBuff(1003, point = 50); self.removeBuff(1003);'), []);
assert.ok(complete('self.hasBuff(').every(item => item.kind === 'enum' && item.label.startsWith('buff:')));
assert.deepEqual(labels('oppo.consumeBuff(1003, '), ['count', 'point']);
assert.ok(check('self.consumeBuff(1003, 2)').some(issue => issue.severity === 'error'));
assert.ok(check('self.consumeBuff(1003, round = 2)').some(issue => issue.severity === 'error'));
for (const [args, message] of [
  ['', '第一个参数'], ['count = 2', '第一个参数'], ['1003, 2', '可选参数须写成'],
  ['1003, duration = 2', '不支持命名参数'], ['1003, count =', '缺少值'],
  ['1003, count = /* 缺值 */', '缺少值'], ['1003, count = 1, count = 2', '重复'],
]) {
  assert.ok(check(`oppo.attachBuff(${args});`).some(issue => issue.severity === 'error' && issue.message.includes(message)), args);
}
const legacyAttach = 'const pet = self; pet.attachWithRoundCountBuff(buff:01003, max(1, 2), 0); // self.attachWithCountBuff(1003, 2)';
const migratedAttach = migrateBuffCode(legacyAttach);
assert.equal(migratedAttach, 'const pet = self; pet.attachBuff(buff:01003, round = max(1, 2), count = 0); // self.attachWithCountBuff(1003, 2)');
assert.equal(migrateBuffCode(migratedAttach), migratedAttach);
assert.equal(migrateBuffCode('self.buff(1003).attachWithRound(3)'), 'self.attachBuff(1003, round = 3)');
assert.equal(migrateBuffCode('attachPetBuffExt(oppo,buff:01003,value,5)'), 'oppo.attachBuff(buff:01003, count = 5)');
assert.equal(migrateBuffCode('self.clearBuff(1003); self.consumeBuff(1003, 2);'),
  'self.consumeBuff(1003); self.consumeBuff(1003, count = 2);');
assert.equal(migrateBuffCode('self.buff(1003).clear()'), 'self.consumeBuff(1003)');
assert.equal(migrateBuffCode('consumePetBuffValue(self,buff:01003,2)'), 'self.consumeBuff(buff:01003, count = 2)');
const reads = [];
const record = value => { reads.push(value); return value; };
const lowered = lowerBuffMethodCalls('self.attachBuff(1003, round = read(2), count = self.consumeBuff(1004, count = read(0)));');
const attachments = [];
const pet = {
  attachBuff(id, options) { attachments.push(['attach', id, options]); },
  consumeBuff(id, options) { attachments.push(['consume', id, options]); return options.count; },
};
new Function('self', 'read', lowered)(pet, record);
assert.deepEqual(reads, [2, 0]);
assert.deepEqual(attachments, [['consume', 1004, { count: 0 }], ['attach', 1003, { round: 2, count: 0 }]]);
assert.throws(() => lowerBuffMethodCalls('self.attachBuff(1003, count = 1, count = 2)'), /重复/);
const mark = { count: 5, round: 3 };
const holder = { buff: () => buffView(() => mark) };
installPetBuffMethods(holder);
const consume = args => new Function('self', lowerBuffMethodCalls(`return self.consumeBuff(1003${args})`))(holder);
assert.equal(consume(', count = 0'), 0);
assert.equal(consume(', count = 6'), 0);
assert.equal(mark.count, 5);
assert.equal(consume(', count = 2'), 2);
assert.equal(consume(''), 3);
assert.equal(consume(''), 0);
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onSkillAttr', args: { target: 'this', attr: 'power' },
  code: 'changeAttr(add, lazy = () => ({ ok: true, value: self.consumeBuff(1003, count = 2) }));' })), []);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onPetAttr',
  args: { target: 'self', attr: 'def' }, code: 'self.consumeBuff(buff:01003, count = 1)' }))
  .some(item => item.severity === 'error'));
assert.match(rendered, /\).round\/\/buff:01003 中毒/);
assert.ok(rendered.endsWith('/* self.buff(buff:01003).count */\n"self.buff(buff:01003).count"'));
const weatherPreview = renderObject(ws, { effects: [createBlock({ hook: 'onSkillDefault', code:
  'arena.weatherId = weather:20002\nif (arena.weatherId == weather:20001) { self.hp += 1 }\n' +
  '/* arena.weatherId = weather:20002 */\n"weather:20002"' })] });
assert.match(weatherPreview, /arena.weatherId = weather:20002\/\/weather:20002 雨天/);
assert.match(weatherPreview, /self.hp \+= 1 \}\/\/weather:20001 晴天/);
assert.ok(weatherPreview.endsWith('/* arena.weatherId = weather:20002 */\n"weather:20002"'));
const prompt = buildAiPrompt({ promptTemplate: '{{functions}}' }, ws, ws.objects[0]);
const promptVariables = variablesForContext({ skillContext: ws.objects[0].kind === 'skill' });
assert.ok(prompt.includes(promptVariables), '旧模板自动附上当前上下文的内置变量定义');
assert.equal(buildAiPrompt({ promptTemplate: '{{variables}}' }, ws, ws.objects[0]).split(promptVariables).length, 2);
assert.ok(!prompt.includes('declare const roundLife'), '效果应用自定义代码不提供词条私有容器');

for (const fn of BUILTIN_FUNCTIONS) {
  assert.ok(!data.functions.some(item => item.key === fn.key), '内置函数不再存入 demo.json');
  assert.equal(allFunctions(ws).filter(item => item.code === fn.key).length, 1);
  const item = complete(fn.key).find(item => item.label === fn.key);
  assert.equal(item.group, '内置函数');
  assert.equal(item.blocked, false);
  assert.equal(item.signature, `${fn.key}(${fn.params.map(param => param.key).join(',')})`);
  assert.ok(prompt.includes(`"key": "${fn.key}"`), 'AI 上下文保留内置函数');
}
assert.deepEqual(check('if(rand100(50)){ self.hp += max(min(20,30),randRange(1,5)) }'), []);
assert.deepEqual(check('let t1 = self.anger - oppo.anger; let amount = abs(t1);'), []);
assert.deepEqual(check('let amount = abs(-10);'), []);
assert.ok(!VARIABLES_TS.includes('declare function abs('), '内置函数已拆出到独立子页');
assert.match(BUILTIN_FUNCTIONS_TS, /declare function abs\(value: i32\): i32;/);
assert.equal(variableContext('abs(self.anger - oppo.anger)').expressionType('abs(self.anger - oppo.anger)'), 'number');
for (const hook of ws.hooks) for (const fn of BUILTIN_FUNCTIONS) {
  const code = `${fn.key}(${fn.params.map(param => param.type === 'enum' ? param.options[0] : '1').join(',')})`;
  const writesInAttr = ['onPetAttr', 'onSkillAttr', 'onItemAttr', 'onDamageAttr', 'onStateChange'].includes(hook.code) && /^rand/.test(fn.key);
  assert.deepEqual(validateBlock(ws, null, createBlock({ hook: hook.code, code }))
    .filter(item => item.scope === 'code').map(item => item.severity), writesInAttr ? ['error'] : [], `${fn.key} 可用于 ${hook.code}`);
  const completion = getCompletions(ws, { hookCode: hook.code, code: fn.key, cursor: fn.key.length })
    .items.find(item => item.label === fn.key);
  assert.equal(completion.blocked, writesInAttr, `${fn.key} 在所有事件中均可补全`);
}
assert.ok(allFunctions(createWorkspace()).some(item => item.code === 'rand100'), '空工程也可使用内置函数');
const legacyFunctions = BUILTIN_FUNCTIONS.map(fn => ({ key: fn.key, params: fn.params, allowed: ['onSkillDefault'] }));
assert.deepEqual(createWorkspace({ functions: legacyFunctions }).functions, []);
const legacyWorkspace = normalizeWorkspace({ functions: structuredClone(legacyFunctions) });
assert.deepEqual(legacyWorkspace.functions, []);
assert.equal(allFunctions(legacyWorkspace).length, BUILTIN_FUNCTIONS.length, '旧配置迁移后内置函数不重复');
assert.ok(workspaceKeyIssues(createWorkspace({ extendedFunctions: [{ key: 'max' }] }))
  .some(issue => issue.includes('max') && issue.includes('重复')), '扩展函数不得覆盖内置函数');

const oldNames = ['petAttr', 'petState', 'petBuff', 'petType', 'changePetState', 'currentWeather', 'changeWeather'];
assert.ok(data.functions.every(fn => !oldNames.includes(fn.key)));
for (const items of Object.values(data).filter(Array.isArray)) for (const item of items) {
  const codes = [item.implementation, ...(item.blocks || []).map(block => block.code), ...(item.effects || []).map(block => block.code)].filter(Boolean);
  for (const code of codes) assert.ok([...codeCalls(code)].every(call => !oldNames.includes(call.name)), item.key);
}

const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#variables', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, {
  window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event,
  fetch: async () => ({ ok: true, text: async () => demo }),
});
window.HTMLElement.prototype.scrollIntoView = () => {};
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 250));
assert.equal(store.ui.defTab, 'variables');
assert.equal(window.location.hash, '#variables');
const snapshot = store.exportJson();
const view = () => document.querySelector('#view');
assert.equal(view().querySelector('.ts-schema').textContent, VARIABLES_TS);
assert.ok(view().querySelector('.ts-comment'));
assert.ok(view().querySelector('.ts-type'));
assert.ok(view().querySelector('.ts-keyword'));
assert.ok([...view().querySelectorAll('.ts-annotation')].some(node=>node.textContent==='#[op(set)]'));
assert.ok([...view().querySelectorAll('.ts-annotation')].some(node=>node.textContent==='#[op(set, add, sub)]'));
const annotationSource='// #[op(set)]\n"#[op(set)]"\n#[op(set, add, sub)]\nhp: i32;';
const annotationProbe=document.createElement('pre');annotationProbe.append(...highlightedTs(annotationSource));
assert.equal(annotationProbe.textContent,annotationSource);
assert.deepEqual([...annotationProbe.querySelectorAll('.ts-annotation')].map(node=>node.textContent),['#[op(set, add, sub)]'],'字符串和注释中的伪注解不单独高亮');
assert.ok([...view().querySelectorAll('.ts-type')].some(node => node.textContent === 'i32'), 'i32 使用类型关键字颜色');
assert.ok([...view().querySelectorAll('.ts-type')].some(node => node.textContent === 'any'), '待定事件类型也有高亮');
assert.doesNotMatch(view().querySelector('.ts-schema').textContent, /\bnumber\b/, '数值字段及内置函数签名统一使用 i32');
assert.equal(view().querySelectorAll('input, select, textarea, button').length, 0, '内置变量是只读定义');
document.querySelector('[data-def-tab="functions"]').click();
assert.equal(window.location.hash, '#functions');
document.querySelector('[data-def-tab="variables"]').click();
assert.equal(window.location.hash, '#variables');
assert.equal(view().querySelector('.ts-schema').textContent, VARIABLES_TS);
assert.equal(store.exportJson(), snapshot, '访问变量页不改变工作区');
window.location.hash = '#defs/variables';
window.dispatchEvent(new window.Event('hashchange'));
assert.equal(window.location.hash, '#variables');
const defTabs = [...document.querySelectorAll('[data-def-tab]:not([data-variable-tab]):not([data-enum-tab])')].map(button => button.dataset.defTab);
assert.deepEqual(defTabs, ['hooks', 'functions', 'variables', 'enums'], '内置函数在变量子页，常量表在枚举子页');
document.querySelector('[data-variable-tab="builtin"]').click();
assert.equal(window.location.hash, '#builtin-functions');
assert.equal(view().querySelector('.ts-schema').textContent, BUILTIN_FUNCTIONS_TS);
assert.ok(!VARIABLES_TS.includes(BUILTIN_FUNCTIONS_TS));
assert.ok(!BUILTIN_FUNCTIONS_TS.includes('可用事件'));
for (const fn of BUILTIN_FUNCTIONS) {
  assert.ok(BUILTIN_FUNCTIONS_TS.includes(`// ${fn.description}\ndeclare function ${fn.key}(`));
}
assert.equal(view().querySelectorAll('input, select, textarea, button').length, 0, '变量和内置函数均只读展示');
assert.equal(store.exportJson(), snapshot, '访问变量和内置函数不修改配置');
assert.ok(JSON.parse(store.exportJson()).functions.every(fn => !isBuiltinFunction(fn.key)));
window.location.hash = '#defs/builtin-functions';
window.dispatchEvent(new window.Event('hashchange'));
assert.equal(window.location.hash, '#builtin-functions');
window.location.hash = '#builtin-functions';
window.dispatchEvent(new window.Event('hashchange'));
assert.equal(window.location.hash, '#builtin-functions');
store.setUi({ view: 'defs', defTab: 'builtin-functions' });
assert.equal(store.ui.defTab, 'variables', '旧版保存的分页状态也切换到变量');
assert.equal(store.ui.variableTab, 'builtin', '旧版内置函数分页落到内置函数子页');
document.querySelector('[data-def-tab="functions"]').click();
assert.equal(window.location.hash, '#functions');
assert.ok(store.ws.functions.every(fn => !isBuiltinFunction(fn.code)), '普通函数列表不再展示内置函数');

dom.window.close();
console.log('✓ 内置变量定义、成员补全、印记枚举、校验、预览注释及页面路由通过');
