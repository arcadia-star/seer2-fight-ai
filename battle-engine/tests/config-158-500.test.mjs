import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
const wasm=fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url));
await initFightWasm(wasm);
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
const {configStore:store,compiled}=loadWasmWorkspace(demo,stat);
function match(ids,monsterId=161,weatherId=0) {
 return new BattleEngine({configStore:store,compiled,seed:42,weatherId,leftTeam:{pets:[{monsterId,level:100,skillIds:ids,emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
}
function attrs(engine,id) {return engine.getViewState().teams[0].active.skills.find(s=>s.id===id).attrs;}
let e=match([10850,10856,10861],163);
const initial=e.getActivePet(1);const max=initial.mhp;
assert.equal(attrs(e,10850).power.value,attrs(e,10850).power.base*2);
e.debugSetHp(initial.pid,max-1);
assert.equal(attrs(e,10850).power.value,attrs(e,10850).power.base);
assert.equal(attrs(e,10856).critical.value,0);
assert.equal(attrs(e,10861).power.value,attrs(e,10861).power.base*2);
e.debugSetHp(initial.pid,Math.ceil(max/2)-1);
assert.equal(attrs(e,10861).power.value,attrs(e,10861).power.base);
e.debugSetHp(initial.pid,Math.ceil(max/4)-1);
assert.equal(attrs(e,10856).critical.value,1);
// Actual effect explicitly says poison increases combo to 3, not the design's 4.
e=match([11214],205);
assert.equal(attrs(e,11214).combo.value,2);
const enemy=e.getActivePet(2);
e.debugAttachBuff(enemy.pid,1003,{round:3});
assert.equal(attrs(e,11214).combo.value,3);
e.debugRemoveBuff(enemy.pid,1003);
assert.equal(attrs(e,11214).combo.value,2);
// Weather conditions change live and must not persist after removal.
e=match([11053,10984],174);
let a=attrs(e,11053).power;
assert.equal(a.value,a.base);
e.debugSetWeather(20003);
a=attrs(e,11053).power;
assert.equal(a.value,a.base+30);
e.debugSetWeather(20009);
assert.equal(attrs(e,11053).power.value,a.base);
assert.equal(attrs(e,10984).accuracy.value,1);
e.debugSetWeather(0);
assert.equal(attrs(e,10984).accuracy.value,0);
console.log('✓ 新增技能：满体力/严格阈值、实际连击值、天气实时属性均通过 WASM 引擎测试');
// Third pass: real round resolution with existing buff metadata and conditional effects.
e=match([11290,11295],205);
let pet=e.getActivePet(1);
e.debugSetHp(pet.pid,Math.floor(pet.mhp/3));
e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11290},{type:'pass'});
let regen=e.getViewState().teams[0].active.buffs.find(b=>b.id===3018);
assert.ok(regen,'13%恢复应添加现有恢复印记');
assert.equal(regen.value,Math.floor(pet.mhp*13/100));
const beforeRound=regen.round;
e.submitRoundActions({type:'skill',skillId:11295},{type:'pass'});
regen=e.getViewState().teams[0].active.buffs.find(b=>b.id===3018);
assert.equal(regen.round,beforeRound+1,'显式+2回合，回合末自然流逝1回合');
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:308,level:100,skillIds:[10050],emblems:[],featureId:1154}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]}});
let power=attrs(e,10050).power;
assert.equal(power.value,power.base);
e.debugAttachBuff(e.getActivePet(2).pid,3351,{round:4});
power=attrs(e,10050).power;
assert.equal(power.value,power.base+10);
e.debugRemoveBuff(e.getActivePet(2).pid,3351);
assert.equal(attrs(e,10050).power.value,power.base);
const typed=monsterId=>new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:296,level:100,skillIds:[12059],emblems:[],featureId:0}]},
 rightTeam:{pets:[{monsterId,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
power=attrs(typed(94),12059).power;assert.equal(power.value,power.base*2);
power=attrs(typed(3),12059).power;assert.equal(power.value,power.base);
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:234,level:100,skillIds:[11457],emblems:[300115],featureId:0}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]}});
assert.equal(attrs(e,11457).accuracy.value,0);
e.debugSetWeather(20003);assert.equal(attrs(e,11457).accuracy.value,1);
e.debugSetWeather(0);assert.equal(attrs(e,11457).accuracy.value,0);
console.log('✓ 第三轮：恢复印记点数与续时、强力流血特性、属性判断和天气纹章实时 WASM 结算');
// Fourth round: families of numerical effects, not per-skill approximations.
e=match([12459],382);
pet=e.getActivePet(1);
e.debugSetHp(pet.pid,200);
power=attrs(e,12459).power;assert.equal(power.value,power.base*2);
e.debugSetHp(pet.pid,201);
power=attrs(e,12459).power;assert.equal(power.value,power.base);
e=match([11986],298);
pet=e.getActivePet(1);
e.debugSetHp(pet.pid,200);
e.debugSetHp(e.getActivePet(2).pid,220);
power=attrs(e,11986).power;assert.equal(power.value,power.base*2,'<= precisely includes boundary');
e.debugSetHp(e.getActivePet(2).pid,221);
power=attrs(e,11986).power;assert.equal(power.value,power.base);
e=match([11373],228);
power=attrs(e,11373).power;assert.equal(power.value,power.base*2);
e.debugSetAnger(e.getActivePet(1).pid,100);
e.submitRoundActions({type:'skill',skillId:11373},{type:'pass'});
power=attrs(e,11373).power;assert.equal(power.value,power.base,'after first real use no bonus');
e=match([12267],365);
let priority=attrs(e,12267).priority;
assert.equal(priority.value,priority.base);
e.debugSetWeather(20002);
priority=attrs(e,12267).priority;assert.equal(priority.value,priority.base+1);
e.debugSetWeather(0);assert.equal(attrs(e,12267).priority.value,priority.base);
const sexMatch=sex=>new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:203,sex,level:100,skillIds:[11264,11265],emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]}});
for(const sex of [1,2]){
 const a=sexMatch(sex);
 for(const [id,expected] of [[11264,sex===1?50:0],[11265,sex===2?50:0]]){
  power=attrs(a,id).power;assert.equal(power.value,power.base+expected);
 }
}
e=match([12678],334);
e.debugSetAnger(e.getActivePet(1).pid,45);
power=attrs(e,12678).power;assert.equal(power.value,power.base+45);
console.log('✓ 第四轮：单双数、体力差边界、实际首次使用、雨天先制、实际性别与怒气属性通过 WASM 测试');
// Fifth round: exercise successive actions, exact fractional multiplier, team count, real secondary emblem, and nature.
e=match([13050],495);
e.debugSetAnger(e.getActivePet(1).pid,100);
assert.equal(attrs(e,13050).combo.value,1);
e.submitRoundActions({type:'skill',skillId:13050},{type:'pass'});
assert.equal(attrs(e,13050).combo.value,3,'AS3 actual repeat combo, not design 2');
e=match([11334],223);
e.debugSetAnger(e.getActivePet(1).pid,0);
e.submitRoundActions({type:'skill',skillId:11334},{type:'pass'});
assert.equal(e.getActivePet(1).anger,60+15); // system:111 grants 15 at round end
e.debugSetAnger(e.getActivePet(1).pid,0);
e.submitRoundActions({type:'skill',skillId:11334},{type:'pass'});
assert.equal(e.getActivePet(1).anger,30+15);
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:353,level:100,skillIds:[12143],emblems:[],featureId:0}]},
 rightTeam:{pets:[{monsterId:225,level:100,skillIds:[11365],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);
e.debugSetAnger(pet.pid,100);e.debugSetAnger(e.getActivePet(2).pid,100);
e.submitRoundActions({type:'pass'},{type:'skill',skillId:11365});
e.debugSetHp(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:12143},{type:'pass'});
assert.equal(e.getActivePet(1).hp,100+Math.floor(pet.mhp*25*150/10000),'25% ×1.5 must retain exact multiplier');
const teamSize=n=>new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:337,level:100,skillIds:[12736],emblems:[],featureId:0}]},
 rightTeam:{pets:Array.from({length:n},()=>({monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}))}});
assert.equal(attrs(teamSize(1),12736).combo.value,1);
assert.equal(attrs(teamSize(3),12736).combo.value,3);
const secondary=emblems=>new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:309,level:100,skillIds:[11951],emblems,featureId:0}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]}});
assert.equal(attrs(secondary([]),11951).accuracyRate.value,45);
assert.equal(attrs(secondary([300672]),11951).accuracyRate.value,49,'actual 49, not design 55');
for(const character of [1,23]){
 const a=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:492,character,level:100,skillIds:[13345],emblems:[],featureId:0}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]}});
 const p=a.getActivePet(1);a.debugSetHp(p.pid,100);a.debugSetAnger(p.pid,100);
 a.submitRoundActions({type:'skill',skillId:13345},{type:'pass'});
 assert.equal(a.getActivePet(1).hp,100+Math.floor(p.mhp*(character===23?33:25)/100));
}
console.log('✓ 第五轮：连续使用真实结算、精确1.5倍恢复、队伍存活数量、二纹章实际49及真实性格分支');
// Actual feature (AS3 design text incorrectly said physical attack instead of damage).
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:269,level:100,skillIds:[10001],emblems:[],featureId:1132}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]}});
e.debugSetHp(e.getActivePet(1).pid,200);e.debugSetHp(e.getActivePet(2).pid,190);
let speed=e.getViewState().teams[0].active.stats.spd;
assert.equal(speed.value,speed.base+50);
e.debugSetHp(e.getActivePet(1).pid,180);
speed=e.getViewState().teams[0].active.stats.spd;
assert.equal(speed.value,speed.base);
