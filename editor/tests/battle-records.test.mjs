import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { allEffects, createWorkspace, createBlock, validateBlock, validateEffect, renderCodePreview } from '../client/src/model.js';
import { ARENA_FIELDS, APPEARED_RECORD_FIELDS, TURN_RECORD_FIELDS, HURT_EVENT_FIELDS } from '../client/src/battle-types.js';
import { VARIABLES_TS } from '../client/src/battle-variables.js';
import { BUILTIN_FUNCTIONS_TS } from '../client/src/builtin-functions.js';
import { variableContext } from '../client/src/code-variables.js';
import { getCompletions } from '../client/src/completion.js';
import { HURT_CATEGORIES } from '../client/src/hurt-constants.js';
import { installExtendedFunctions } from './battle-context.mjs';

const data=loadWorkspaceFromArg(process.argv[2]||new URL('../client/data/demo.json', import.meta.url));
const ws=createWorkspace(data);
const complete=(code,hookCode='onSkillDefault')=>getCompletions(ws,{code,cursor:code.length,hookCode}).items;
const labels=(code,hookCode)=>complete(code,hookCode).map(item=>item.label);
const check=(code,hook='onSkillDefault')=>validateBlock(ws,null,createBlock({
  hook, code, args: hook === 'onSkillDefault' ? { target: 'this', when: 'hit' } : hook === 'onTurnStart' ? { target: 'self' } : hook === 'onDamageAttr' ? { target: 'self', direction: 'taken', channel: 'any', stage: 'calculate' } : {},
}));
const recordKeys=['round','turn','movePid','enemyPid','skill','selectedSkill','category','attackDamage','damage','hit','combo','critical','typeRate','angerCost'];
assert.deepEqual(TURN_RECORD_FIELDS.map(field=>field.key),recordKeys);
assert.deepEqual(APPEARED_RECORD_FIELDS.map(field=>[field.key,field.type]),[['round','i32'],['pid','i32']]);
assert.ok(APPEARED_RECORD_FIELDS.every(field=>!field.operators));
assert.ok(TURN_RECORD_FIELDS.every(field=>field.type==='i32'));
assert.equal(TURN_RECORD_FIELDS.some(field=>field.operators),false);
assert.deepEqual(ARENA_FIELDS.filter(f => !f.operators).slice(-5).map(field=>[field.key,field.type]),[
  ['turnRecords','TurnRecord[]'],['currentMoveRecord','CurrentMoveRecord'],['moveRecords','MoveRecord[]'],['eventRecords','(HurtEvent | any)[]'],['sourceStack','EffectSource[]'],
]);
assert.deepEqual(ARENA_FIELDS.slice(-3).map(field=>[field.key,field.type]),[
  ['weatherId','number'],['end','i32'],['nextMovePid','i32'],
]);
assert.doesNotMatch(VARIABLES_TS,/\bnumber\b/);
assert.match(BUILTIN_FUNCTIONS_TS,/declare function max\(a: i32, b: i32\): i32;/);
assert.match(BUILTIN_FUNCTIONS_TS,/declare function rand100\(rate: i32\): boolean;/);
assert.match(VARIABLES_TS,/readonly turnRecords: TurnRecord\[\];/);
assert.match(VARIABLES_TS,/readonly currentTurnRecord: CurrentTurnRecord \| null;/);
assert.match(VARIABLES_TS,/readonly moveRecords: MoveRecord\[\];/);
assert.match(VARIABLES_TS,/readonly currentMoveRecord: CurrentMoveRecord \| null;/);
assert.match(VARIABLES_TS,/readonly appearedRecords: AppearedRecord\[\];/);
assert.match(VARIABLES_TS,/export interface AppearedRecord \{\n    readonly round: i32;[^\n]*\n    readonly pid: i32;/);
assert.match(VARIABLES_TS,/readonly eventRecords: \(HurtEvent \| any\)\[\];/);
assert.match(VARIABLES_TS,/readonly sourceStack: EffectSource\[\];/);
assert.deepEqual(ARENA_FIELDS.slice(0, 4).map(field => field.key), ['round', 'turn', 'allowItems', 'fightingPets']);
assert.match(VARIABLES_TS,/export interface Arena \{\n    readonly round: i32;[^\n]*\n    readonly turn: i32;[^\n]*\n[\s\S]*?readonly sourceStack: EffectSource\[\];[^\n]*\n\n    #\[op\(set\)\]\n    weatherId: i32;[^\n]*\n    #\[op\(set\)\]\n    end: i32;[^\n]*\n    #\[op\(set\)\]\n    nextMovePid: i32;/);
for (const field of ['round', 'turn']) assert.ok(check(`arena.${field} = 2;`).some(item => item.message.includes('只读')));
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onTurnSelect', args: {}, code: 'arena.nextMovePid = 1;' })), []);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onTurnStart', args: { target: 'self' }, code: 'arena.nextMovePid = 1;' })).some(item => item.severity === 'error'));
assert.match(VARIABLES_TS,/#\[op\(set\)\]\n    critical: i32;[^\n]*-1[^\n]*未判定[^\n]*0 false[^\n]*>=1 true/);
assert.match(VARIABLES_TS,/#\[op\(set\)\]\n    combo: i32;[^\n]*>=0[^\n]*数量/);
assert.match(VARIABLES_TS,/#\[op\(set\)\]\n    hit: i32;[^\n]*>=1 true/);
assert.match(VARIABLES_TS,/readonly damage: i32;[^\n]*-1 未判定[^\n]*>=0 伤害值/);
assert.deepEqual(check('arena.currentTurnRecord.hit = 1;'), []);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onTurnStart', args: { target: 'self' }, code: 'arena.currentTurnRecord.hit = 1;' })).some(item => item.severity === 'error'));
assert.deepEqual(check('dealHurt(self, oppo, 100, attack, critical = 1, ignoreShield = 1);'), []);
assert.ok(check('dealHurt(self, oppo, 100, attack, bogus = 1);').some(item => item.severity === 'error'));
assert.match(VARIABLES_TS,/export interface SkillEffectSource \{\n    readonly skill: i32;[^\n]*\n    readonly pid: i32;/);
assert.match(VARIABLES_TS,/export interface BuffEffectSource \{\n    readonly buff: i32;[^\n]*\n    readonly pid: i32;/);
assert.match(VARIABLES_TS,/export interface FeatureEffectSource \{\n    readonly feature: i32;[^\n]*\n    readonly pid: i32;/);
assert.match(VARIABLES_TS,/export interface EmblemEffectSource \{\n    readonly emblem: i32;[^\n]*\n    readonly pid: i32;/);
assert.match(VARIABLES_TS,/export interface ItemEffectSource \{\n    readonly item: i32;[^\n]*\n    readonly pid: i32;/);
assert.match(VARIABLES_TS,/export interface WeatherEffectSource \{\n    readonly weather: i32;[^\n]*\n\}/);
assert.match(VARIABLES_TS,/export interface SystemEffectSource \{\n    readonly system: i32;[^\n]*\n\}/);
assert.match(VARIABLES_TS,/export interface TransformEffectSource \{\n    readonly transform: i32;[^\n]*\n    readonly pid: i32;/);
assert.match(VARIABLES_TS,/export type EffectSource = SkillEffectSource \| BuffEffectSource \| FeatureEffectSource \| TransformEffectSource \| EmblemEffectSource \| ItemEffectSource \| WeatherEffectSource \| SystemEffectSource;/);
assert.equal(variableContext('arena.turnRecords').expressionType('arena.turnRecords'),'TurnRecord[]');
assert.equal(variableContext('arena.turnRecords[0]').expressionType('arena.turnRecords[0]'),'TurnRecord');
assert.equal(variableContext('arena.turnRecords[0].round').expressionType('arena.turnRecords[0].round'),'number');
assert.equal(variableContext('arena.eventRecords').expressionType('arena.eventRecords'),'any[]');
assert.equal(variableContext('arena.eventRecords[0]').expressionType('arena.eventRecords[0]'),'any');
assert.equal(variableContext('arena.sourceStack[0]').expressionType('arena.sourceStack[0]'),'EffectSource');
assert.deepEqual(new Set(labels('arena.turnRecords[0].')),new Set(recordKeys));
assert.deepEqual(new Set(labels('const record = arena.currentTurnRecord; record.')),new Set(recordKeys));
assert.ok(check('arena.currentTurnRecord = null;').some(item=>item.message.includes('只读')));
assert.deepEqual(new Set(labels('arena.appearedRecords[0].')),new Set(['round','pid']));
assert.deepEqual(new Set(labels('for (const appeared of arena.appearedRecords) { appeared.')),new Set(['round','pid']));
assert.equal(variableContext('').expressionType('arena.appearedRecords[0]'),'AppearedRecord');
assert.equal(variableContext('').expressionType('arena.appearedRecords[0].pid'),'number');
assert.ok(check('arena.appearedRecords = [];').some(item=>item.message.includes('只读')));
assert.ok(check('arena.appearedRecords[0].pid = 2;').some(item=>item.message.includes('只读')));
assert.deepEqual(new Set(labels('for (const record of arena.turnRecords) { record.')),new Set(recordKeys));
assert.deepEqual(labels('arena.eventRecords[0].'),[],'待定的事件类型不假装具有确定字段');
assert.deepEqual(new Set(labels('arena.sourceStack[0].')),new Set(['skill','buff','feature','transform','emblem','item','weather','system','pid']));
assert.deepEqual(new Set(labels('for (const source of arena.sourceStack) { source.')),new Set(['skill','buff','feature','transform','emblem','item','weather','system','pid']));
assert.deepEqual(check('for (const record of arena.turnRecords) { let critical = record.critical; }'),[]);
for(const field of ['turnRecords','eventRecords','sourceStack'])assert.ok(check(`arena.${field} = [];`).some(item=>item.severity==='error'),field);
assert.ok(check('arena.currentTurnRecord.critical += 1;').some(item=>item.message.includes('只支持')));
for (const code of ['arena.turnRecords[0].critical = 1;', 'const row = arena.turnRecords[0]; row.hit = 1;',
  'for (const row of arena.turnRecords) { row.combo = 2; }']) {
  assert.ok(check(code).some(item => item.message.includes('只读')), code);
}
assert.ok(check('arena.turnRecords[0].damage = 1;').some(item=>item.message.includes('只读')));
assert.equal(variableContext('').expressionType('arena.turnRecords[0].damage'),'number');
assert.ok(check('for (const source of arena.sourceStack) { source.pid = 1; }').some(item=>item.message.includes('只读')));
assert.ok(labels('const record = arena.turnRecords[0]; record.skill == ').length>0);
assert.ok(labels('const record = arena.turnRecords[0]; record.skill == ').every(label=>label.startsWith('skill:')));
assert.deepEqual(new Set(labels('const record = arena.turnRecords[0]; record.category == ')),
  new Set([1, 2, 4, 80, 81].map(category => `skillCategory:${category}`)));
assert.ok(labels('const source = arena.sourceStack[0]; source.buff == ').every(label=>label.startsWith('buff:')));
assert.deepEqual(HURT_EVENT_FIELDS.map(field=>field.key),['targetPid','sourcePid','sourceBuffId','channel','category','petTypes','critical','damage','blocked','shieldBlocked']);
assert.deepEqual(new Set(labels('eventDamage.','onDamageAttr')),new Set(['sourcePid','targetPid','sourceBuffId','channel','category','petTypes','critical','ignoreShield','piercedShield','typeRate','reflected','split','sideEffect','nonLethal','baseDamage','rawDamage','shieldBlocked','damage','actualDamage']));
for(const operator of ['=','+=','-='])assert.ok(check(`eventDamage.rawDamage ${operator} 10;`,'onDamageAttr').some(item=>item.message.includes('只读')));
assert.ok(check('const event = eventDamage; event.rawDamage = 10;','onDamageAttr').some(item=>item.message.includes('只读')));
assert.ok(check('eventDamage.targetPid = 1;','onDamageAttr').some(item=>item.message.includes('只读')));
assert.deepEqual(new Set(labels('eventDamage.category == ','onDamageAttr')),new Set(HURT_CATEGORIES.map(item=>item.key)));
assert.equal(variableContext('eventDamage.rawDamage').expressionType('eventDamage.rawDamage'),'number');
assert.equal(variableContext('eventDamage.petTypes[0]').expressionType('eventDamage.petTypes[0]'),'number');
assert.match(renderCodePreview(ws,'eventDamage.category == hurtCategory:23;'),/hurtCategory:23 真实/);
assert.deepEqual(check('currentAction.category == skillCategory:4;','onTurnStart'),[]);
assert.match(renderCodePreview(ws,'eventDamage.category == hurtCategory:4;'),/hurtCategory:4 属性/);
for(const effect of allEffects(ws))assert.deepEqual(validateEffect(ws,effect),[],effect.key);

const historyFunction = ws.extendedFunctions.find(fn => fn.code === 'hasActedThisRound');
assert.ok(historyFunction);
assert.deepEqual(historyFunction.params.map(param => param.key), ['pid']);
assert.deepEqual(validateBlock(ws, historyFunction, { code: historyFunction.implementation }, { hookless: true }), []);
assert.ok(!ws.functions.some(fn => fn.code === 'isActingFirst'));
assert.ok(complete('hasActed').some(item => item.label === 'hasActedThisRound'));
assert.ok(!complete('isActing').some(item => item.label === 'isActingFirst'));
assert.doesNotMatch(JSON.stringify(data), /isActingFirst/);
const context = { arena: { round: 2, turn: 3, turnRecords: [] } };
installExtendedFunctions(context, ws);
const hasActed = context.hasActedThisRound;
for (const [records, pid, expected] of [
  [[], 2, false],
  [[{ round: 1, turn: 1, movePid: 2 }], 2, false],
  [[{ round: 2, turn: 1, movePid: 1, enemyPid: 2 }], 2, false],
  [[{ round: 2, turn: 1, movePid: 2 }], 2, true],
  [[{ round: 1, turn: 9, movePid: 2 }, { round: 2, turn: 1, movePid: 2 }, { round: 2, turn: 2, movePid: 3 }], 2, true],
  [[{ round: 2, turn: 1, movePid: 1 }, { round: 3, turn: 1, movePid: 2 }], 2, false],
]) {
  context.arena.turnRecords = Object.freeze(records.map(record => Object.freeze(record)));
  assert.equal(hasActed(pid), expected, JSON.stringify({ records, pid }));
  assert.equal(!hasActed(pid), !expected, '先出手与后出手使用同一实时查询的相反结果');
}
const visited = [];
context.arena.turnRecords = new Proxy([
  { round: 0, turn: 1, movePid: 2 }, { round: 1, turn: 1, movePid: 2 }, { round: 2, turn: 1, movePid: 3 },
], { get(target, key) { if (/^\d+$/.test(String(key))) visited.push(Number(key)); return target[key]; } });
assert.equal(hasActed(2), false);
assert.deepEqual(visited, [2, 1], '逆序查询，进入更早回合立即停止');
assert.doesNotMatch(JSON.stringify(data), /currentTurnComboCount|ctxComboCount|本回合连击A次/);
for (const [key, field, values] of [
  ['currentTurnCombo', 'combo', [-1, 0, 1, 3, 8]],
  ['currentTurnDamage', 'damage', [-1, 0, 100, 400]],
]) {
  const fn = ws.extendedFunctions.find(item => item.code === key);
  assert.ok(fn);
  assert.deepEqual(fn.params, []);
  assert.deepEqual(validateBlock(ws, fn, { code: fn.implementation }, { hookless: true }), []);
  assert.ok(complete(key.slice(0, -1)).some(item => item.label === key));
  context.arena.currentTurnRecord = null;
  context.arena.turnRecords = [];
  assert.equal(context[key](), -1, '没有行动记录时未判定');
  for (const value of values) {
    const last = Object.freeze({ round: 2, turn: 2, movePid: 2, [field]: value });
    context.arena.turnRecords = Object.freeze([
      Object.freeze({ round: 2, turn: 1, movePid: 1, [field]: 999 }),
      last,
    ]);
    context.arena.currentTurnRecord = last;
    assert.equal(context[key](), value, '读取 arena.currentTurnRecord，保留未判定值，不按行动方过滤');
  }
}
const damageFunction = ws.extendedFunctions.find(fn => fn.code === 'previousRoundDamage');
assert.ok(damageFunction);
assert.deepEqual(damageFunction.params.map(param => param.key), ['pid']);
assert.deepEqual(validateBlock(ws, damageFunction, { code: damageFunction.implementation }, { hookless: true }), []);
assert.ok(complete('previousRound').some(item => item.label === 'previousRoundDamage'));
assert.doesNotMatch(JSON.stringify(data), /previousSkillDamage/);
context.arena.round = 3;
for (const [records, pid, expected] of [
  [[], 1, -1],
  [[{round:1,turn:1,movePid:1,damage:100}],1,-1],
  [[{round:2,turn:1,movePid:2,enemyPid:1,damage:100}],1,-1],
  [[{round:2,turn:1,movePid:1,damage:0}],1,0],
  [[{round:2,turn:1,movePid:1,damage:150},{round:3,turn:1,movePid:1,damage:999}],1,150],
  [[{round:2,turn:1,movePid:1,damage:100},{round:2,turn:2,movePid:1,damage:200}],1,200],
  [[{round:2,turn:1,movePid:1,damage:100},{round:2,turn:2,movePid:1,damage:-1}],1,-1],
  [[{round:1,turn:1,movePid:1,damage:100},{round:2,turn:1,movePid:2,damage:200}],1,-1],
]) {
  context.arena.turnRecords=Object.freeze(records.map(record=>Object.freeze(record)));
  assert.equal(context.previousRoundDamage(pid),expected,JSON.stringify({records,pid}));
}
visited.length=0;
context.arena.turnRecords=new Proxy([
  {round:0,turn:1,movePid:1,damage:100},{round:1,turn:1,movePid:1,damage:200},{round:3,turn:1,movePid:1,damage:999},
],{get(target,key){if(/^\d+$/.test(String(key)))visited.push(Number(key));return target[key];}});
assert.equal(context.previousRoundDamage(1),-1);
assert.deepEqual(visited,[2,1],'进入更早回合立即停止，不回退到更早的伤害');
for(const [key,params]of [['isFirstAppearanceRound',['pid']],['isFirstSkillUseAfterSwitch',['pid','skillId']]]){
  const fn=ws.extendedFunctions.find(fn=>fn.code===key);
  assert.ok(fn);assert.deepEqual(fn.params.map(param=>param.key),params);
  assert.deepEqual(validateBlock(ws,fn,{code:fn.implementation},{hookless:true}),[]);
}
assert.doesNotMatch(JSON.stringify(data),/battleTurn|isSwitchedIn|isFirstSkillUse\(/);
const appearanceContext={arena:{round:5,appearedRecords:[],turnRecords:[]}};
installExtendedFunctions(appearanceContext,ws);
for(const [records,pid,expected]of [
  [[],1,false],[[{round:5,pid:2}],1,false],[[{round:5,pid:1}],1,true],
  [[{round:1,pid:1},{round:5,pid:1}],1,false],
  [[{round:1,pid:2},{round:5,pid:1},{round:5,pid:1}],1,true],
  [[{round:4,pid:1},{round:5,pid:2}],1,false],
]){
  appearanceContext.arena.appearedRecords=Object.freeze(records.map(record=>Object.freeze(record)));
  assert.equal(appearanceContext.isFirstAppearanceRound(pid),expected,JSON.stringify({records,pid}));
}
const appearanceVisits=[];
appearanceContext.arena.appearedRecords=new Proxy([{round:1,pid:1},{round:5,pid:1}],{get(target,key){if(/^\d+$/.test(String(key)))appearanceVisits.push(Number(key));return target[key];}});
assert.equal(appearanceContext.isFirstAppearanceRound(1),false);
assert.deepEqual(appearanceVisits,[0],'正向只看第一次登场，不把本回合再次登场当首次');
for(const [appearedRecords,turnRecords,pid,skillId,expected]of [
  [[],[],1,10001,false],
  [[{round:1,pid:1}],[],1,10001,false],
  [[{round:2,pid:1}],[],1,10001,true],
  [[{round:2,pid:1}],[{round:2,turn:1,movePid:1,skill:10001}],1,10001,false],
  [[{round:2,pid:1}],[{round:4,turn:1,movePid:1,skill:10001}],1,10001,false],
  [[{round:2,pid:1}],[{round:5,turn:1,movePid:1,skill:10001}],1,10001,true],
  [[{round:2,pid:1}],[{round:1,turn:1,movePid:1,skill:10001}],1,10001,true],
  [[{round:2,pid:1}],[{round:3,turn:1,movePid:2,skill:10001}],1,10001,true],
  [[{round:2,pid:1}],[{round:3,turn:1,movePid:1,skill:10002}],1,10001,true],
  [[{round:2,pid:1},{round:4,pid:1}],[{round:3,turn:1,movePid:1,skill:10001}],1,10001,true],
  [[{round:2,pid:1},{round:4,pid:1}],[{round:4,turn:1,movePid:1,skill:10001}],1,10001,false],
  [[{round:2,pid:1},{round:4,pid:2}],[],1,10001,true],
  [[{round:5,pid:1}],[{round:5,turn:1,movePid:1,skill:10001}],1,10001,true],
  [[{round:2,pid:2}],[{round:3,turn:1,movePid:2,skill:10001}],2,10001,false],
]){
  appearanceContext.arena.appearedRecords=Object.freeze(appearedRecords.map(record=>Object.freeze(record)));
  appearanceContext.arena.turnRecords=Object.freeze(turnRecords.map(record=>Object.freeze(record)));
  assert.equal(appearanceContext.isFirstSkillUseAfterSwitch(pid,skillId),expected,JSON.stringify({appearedRecords,turnRecords,pid,skillId}));
}
// Verify isFromSystem and system:202 / 203 / 302 execution contracts
const sysContext = {
  arena: { end: 0, pets: [], sourceStack: [] },
  self: { pid: 1, team: 1, alive: 1, hp: 100, mhp: 200, anger: 0 },
  eventDamage: { damage: 150 },
  eventStateChange: { before: 100, sideEffect: 0 },
  eventPetChange: { prev: null, next: { pid: 2, team: 1, alive: 1, anger: 0 }, reason: 'switch' },
  max: Math.max, min: Math.min,
};
installExtendedFunctions(sysContext, ws);
assert.equal(sysContext.isFromSystem(301), false);
sysContext.arena.sourceStack.push({ system: 301 });
assert.equal(sysContext.isFromSystem(301), true);
assert.equal(sysContext.isFromSystem(302), false);
sysContext.arena.sourceStack.push({ buff: 3113, pid: 1 });
assert.equal(sysContext.isFromSystem(301), false, 'nested non-system source does not match outer system:301');
sysContext.arena.sourceStack.length = 0;

const runSystem = (key, blockIndex = 0) => {
  const sys = ws.objects.find(o => o.kind === 'system' && o.key === key);
  assert.ok(sys, key);
  const code = sys.effects[blockIndex].code.replace(/\bsystem:(\d+)\b/g, (_, id) => String(Number(id)));
  const fn = new Function('ctx', `with (ctx) {\n${code}\n}`);
  fn(sysContext);
};
// system:301 deducts HP directly (allowing negative HP) in onDamageAttr(stage = apply)
sysContext.self.hp = 100; sysContext.eventDamage.damage = 150;
runSystem('system:301');
assert.equal(sysContext.self.hp, -50, 'system:301 deducts HP allowing negative values');
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'taken', channel: 'any', stage: 'apply' }, code: 'changeAttr(add, 10);' })).some(i => i.severity === 'error'), 'changeAttr forbidden in stage = apply');
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'taken', channel: 'any', stage: 'after' }, code: 'changeAttr(add, 10);' })).some(i => i.severity === 'error'), 'changeAttr forbidden in stage = after');
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'this', direction: 'dealt', channel: 'attack', stage: 'after' }, code: 'if (eventDamage.actualDamage > 0) { self.hp += eventDamage.actualDamage / 2; dealHurt(self, oppo, 20, fixed); }' })), [], 'stage = after allows state writes, actualDamage, and dealHurt');
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'taken', channel: 'any', stage: 'apply' }, code: 'dealHurt(self, oppo, 20, fixed);' })).some(i => i.severity === 'error'), 'dealHurt forbidden in stage = apply');
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'taken', channel: 'any', stage: 'absorb' }, code: 'changeAttr(sub, lazy = (cur) => { dealHurt(self, oppo, cur, reflect); return { ok: true, value: cur }; });' })), [], 'dealHurt(reflect) allowed in stage = absorb');
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'taken', channel: 'any', stage: 'absorb' }, code: 'changeAttr(sub, lazy = (cur) => { dealHurt(self, oppo, cur, fixed); return { ok: true, value: cur }; });' })).some(i => i.severity === 'error'), 'non-reflect dealHurt forbidden in stage = absorb');
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'dealt', channel: 'any', stage: 'after' }, code: 'dealHurt(self, self, 10, fixed, split = 1);' })).some(i => i.severity === 'error'), 'dealHurt(split = 1) forbidden outside stage = split');
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'taken', channel: 'any', stage: 'calculate' }, code: 'changeAttr(add, 10);' })), []);
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onDamageAttr', args: { target: 'self', direction: 'taken', channel: 'any', stage: 'calculate' }, code: 'self.hp -= 10;' })).some(i => i.severity === 'error'), 'direct state write still forbidden in stage = calculate');
assert.deepEqual(new Set(labels('eventStateChange.', 'onStateChange')), new Set(['attr', 'before', 'sourcePid', 'amount', 'sideEffect', 'transferred']));
assert.deepEqual(new Set(labels('eventPetChange.', 'onPetChange')), new Set(['prev', 'next', 'reason']));
assert.deepEqual(new Set(labels('eventBuff.', 'onBuffChange')), new Set(['id', 'targetPid', 'sourcePid', 'beforeRound', 'beforeCount', 'beforePoint', 'beforeValue', 'round', 'count', 'point', 'value', 'maxCount', 'maxPoint', 'elapse', 'polarity', 'dispellable', 'copyable', 'shield', 'reason', 'abnormal', 'negative', 'sideEffect']));
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetAttr', args: { target: 'selfTeam', attr: 'atk', phase: 'modify' }, code: 'if (eventTarget.pid != self.pid) { changeAttr(add, 40); }' })), [], 'selfTeam + eventTarget valid in onPetAttr');
assert.deepEqual(validateBlock(ws, null, createBlock({ hook: 'onPetChange', args: { target: 'oppoTeam', when: 'out', reason: 'faint' }, code: 'self.attachBuff(buff:03001, count = 1);' })), [], 'oppoTeam valid in onPetChange');
assert.ok(validateBlock(ws, null, createBlock({ hook: 'onGameStart', args: {}, code: 'const p = eventTarget.pid;' })).some(i => i.severity === 'error'), 'eventTarget blocked in non-targeted onGameStart');
// system:401 deducts 20% anger, inherits remaining 80% to next pet, and zeros leaving pet
sysContext.self.anger = 35;
sysContext.eventPetChange.next.anger = 0;
runSystem('system:401');
assert.equal(sysContext.self.anger, 0, 'system:401 zeros anger on switch out');
assert.equal(sysContext.eventPetChange.next.anger, 28, 'system:401 inherits 80% anger to next pet');
// system:302 ignores non-damage HP loss, grants floor-compatible ratio for damage HP loss, and clamps overkill negative HP to 0
sysContext.self.hp = 50; sysContext.eventStateChange.before = 100; sysContext.self.anger = 0;
runSystem('system:302');
assert.equal(sysContext.self.anger, 0, 'direct HP loss without system:301 does not grant hit anger');
sysContext.arena.sourceStack.push({ system: 301 });
sysContext.self.hp = -50; sysContext.eventStateChange.before = 100; sysContext.self.anger = 0;
runSystem('system:302');
assert.equal(sysContext.self.anger, 100 * 49 / 200, 'negative overkill HP is excluded from hit anger');
sysContext.arena.sourceStack.pop();
// system:202 updates alive to 0 when hp <= 0, and system:203 sets arena.end (1=team1 win, 2=team2 win, 3=draw)
sysContext.self.hp = -50; sysContext.self.alive = 1;
runSystem('system:202');
assert.equal(sysContext.self.alive, 0);
sysContext.arena.pets = [sysContext.self, { pid: 2, team: 1, alive: 1 }, { pid: 3, team: 2, alive: 1 }];
runSystem('system:203');
assert.equal(sysContext.arena.end, 0);
sysContext.arena.pets[1].alive = 0;
runSystem('system:203');
assert.equal(sysContext.arena.end, 2, 'team 1 wiped -> team 2 wins');
sysContext.arena.pets[2].alive = 0;
runSystem('system:203');
assert.equal(sysContext.arena.end, 3, 'both teams wiped -> draw');
console.log('✓ 行动记录、事件记录、效果来源联合结构、i32、伤害新字段、补全及旧实现兼容通过');
