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
// Sixth round source-explicit lifetimes: count only actual special uses, not physical/miss-independent pass or status.
e=match([11492,11488,11494,11489],240);
pet=e.getActivePet(1);
e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11492},{type:'pass'});
let wind=e.getViewState().teams[0].active.buffs.find(b=>b.id===3294);
assert.equal(wind.count,2);
assert.equal(attrs(e,11488).combo.value,2);
assert.equal(attrs(e,11494).critical.value,1);
assert.equal(attrs(e,11489).accuracy.value,0);
e.debugSetHp(e.getActivePet(2).pid,e.getActivePet(2).mhp);
e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11489},{type:'pass'});
assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3294).count,2,'physical use not consumed');
for(const count of [1,0]){
 e.debugSetHp(e.getActivePet(2).pid,e.getActivePet(2).mhp);
 e.debugSetAnger(pet.pid,100);
 e.submitRoundActions({type:'skill',skillId:11488},{type:'pass'});
 wind=e.getViewState().teams[0].active.buffs.find(b=>b.id===3294);
 assert.equal(wind?.count??0,count);
}
assert.equal(attrs(e,11494).critical.value,0);
assert.equal(attrs(e,11489).accuracy.value,1);
// Phase marker lasts exactly 5 round-end decrements; explicit current-round defense expires immediately at round end.
e=match([11859],301);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11859},{type:'pass'});
let phase=e.getViewState().teams[0].active.buffs.find(b=>b.id===3406);
assert.equal(phase.round,4);
for(const r of [3,2,1,0]){
 e.submitRoundActions({type:'pass'},{type:'pass'});
 phase=e.getViewState().teams[0].active.buffs.find(b=>b.id===3406);
 assert.equal(phase?.round??0,r);
}
e=match([12536],387);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:12536},{type:'pass'});
assert.equal(e.getViewState().teams[0].active.buffs.some(b=>b.id===3567),false);
console.log('✓ 第六轮：风速明确两次特攻消耗、精华护体五回合与当回合极地冰封自然消失');
// Sixth batch extension: exact integer step and standard status category predicates.
e=match([11029,11022],185);
let defense=e.getViewState().teams[0].active.stats.def.value;
power=attrs(e,11029).power;assert.equal(power.value,power.base+Math.min(Math.floor(defense/10),100));
assert.equal(attrs(e,11022).combo.value,Math.min(Math.floor(defense/100),6));
e=match([10970],168);
const target=e.getActivePet(2);
power=attrs(e,10970).power;assert.equal(power.value,power.base);
e.debugAttachBuff(target.pid,1001,{round:4});power=attrs(e,10970).power;assert.equal(power.value,power.base,'不良不是异常');
e.debugAttachBuff(target.pid,4,{round:4});power=attrs(e,10970).power;assert.equal(power.value,power.base*2,'异常触发倍率');
// Explicit delayed curse: application round does not alter stats, next round start applies once.
e=new BattleEngine({configStore:store,compiled,seed:42,recordTimeline:true,
 leftTeam:{pets:[{monsterId:305,level:100,skillIds:[12994],emblems:[],featureId:0}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);e.drainTimeline();
e.submitRoundActions({type:'skill',skillId:12994},{type:'pass'});
const curseFrames=e.drainTimeline();
const moveFrame=curseFrames.find(x=>x.type==='move');
assert.equal(moveFrame.state.teams[1].active.stages.def,0);
assert.equal(moveFrame.state.teams[1].active.stages.spf,0);
assert.equal(e.getActivePet(2).defStage,-1);
assert.equal(e.getActivePet(2).spfStage,-1);
e.submitRoundActions({type:'pass'},{type:'pass'});
assert.equal(e.getActivePet(2).defStage,-1);
assert.equal(e.getActivePet(2).spfStage,-1);
assert.equal(e.getViewState().teams[1].active.buffs.some(b=>b.id===3667),false);
// Next-attack marks persist through nonattack use and are removed after the first actual attack.
e=match([13213,13214,13206],444);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:13213},{type:'pass'});
e.submitRoundActions({type:'skill',skillId:13214},{type:'pass'});
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3704));
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3705));
assert.equal(attrs(e,13206).critical.value,1);
e.debugSetHp(pet.pid,100);let hpBefore=e.getActivePet(2).hp;
e.submitRoundActions({type:'skill',skillId:13206},{type:'pass'});
const lost=hpBefore-e.getActivePet(2).hp;
assert.equal(e.getActivePet(1).hp,100+Math.floor(lost/2));
assert.equal(e.getViewState().teams[0].active.buffs.some(b=>b.id===3704 || b.id===3705),false);
assert.equal(attrs(e,13206).critical.value,0);
// Feature gate: only system:705 attack reward disappears; ordinary round-end +15 survives.
const shieldRage=featureId=>new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:224,level:100,skillIds:[10050],emblems:[],featureId}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10010],emblems:[],featureId:0}]}});
for(const featureId of [0,1111]){
 const a=shieldRage(featureId);a.debugSetAnger(a.getActivePet(2).pid,50);
 a.submitRoundActions({type:'pass'},{type:'skill',skillId:10010});
 assert.equal(a.getActivePet(2).anger,50-15+15+(featureId?0:15));
}
// First move on each appearance, including starting pet and after ordinary switch.
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:228,level:100,skillIds:[10050],emblems:[],featureId:1113},{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10009],emblems:[],featureId:0}]}});
assert.equal(attrs(e,10050).accuracy.value,1);
e.debugSetAnger(e.getActivePet(1).pid,100);e.submitRoundActions({type:'skill',skillId:10050},{type:'pass'});
assert.equal(attrs(e,10050).accuracy.value,0);
e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});
e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});
assert.equal(attrs(e,10050).accuracy.value,1);
console.log('✓ 第六轮扩展：整数属性分段、异常区别、延迟法咒、下一次攻击双印记、攻击回怒拦截、每次上场首招');
// Seventh batch: real turns validate documented lifetime, exclusive circles, and action-event consumption.
e=match([11164,11165,11168],208);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11164},{type:'pass'});
let marks=e.getViewState().teams[0].active.buffs;
assert.equal(marks.find(b=>b.id===3208).round,4);
assert.equal(attrs(e,11168).power.value,attrs(e,11168).power.base+50);
e.submitRoundActions({type:'skill',skillId:11165},{type:'pass'});
marks=e.getViewState().teams[0].active.buffs;
assert.equal(marks.some(b=>b.id===3208),false,'激流圈覆盖流水圈');
assert.equal(marks.find(b=>b.id===3209).round,4);
assert.equal(attrs(e,11168).power.value,attrs(e,11168).power.base);
for(let i=0;i<4;i++)e.submitRoundActions({type:'pass'},{type:'pass'});
assert.equal(e.getViewState().teams[0].active.buffs.some(b=>b.id===3209),false);
e=new BattleEngine({configStore:store,compiled,seed:42,recordTimeline:true,
 leftTeam:{pets:[{monsterId:180,level:100,skillIds:[10986],emblems:[],featureId:0}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001,10003],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);e.debugSetAnger(e.getActivePet(2).pid,100);
e.submitRoundActions({type:'skill',skillId:10986},{type:'pass'});
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3168));
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10003});
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3168),'属性技能不消耗影缝');
let currentHp=e.getActivePet(1).hp;
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});
assert.equal(e.getActivePet(1).hp,currentHp,'下一次攻击实际被闪避');
assert.equal(e.getViewState().teams[0].active.buffs.some(b=>b.id===3168),false);
e=match([12692,12695],401);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:12692},{type:'pass'});
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3594));
assert.equal(attrs(e,12695).criticalRate.value,100);
e.submitRoundActions({type:'skill',skillId:12692},{type:'pass'});
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3594),'成功重新施加后仍保留新的下一招加成');
e.submitRoundActions({type:'skill',skillId:12695},{type:'pass'});
assert.equal(e.getViewState().teams[0].active.buffs.some(b=>b.id===3594),false);
assert.equal(attrs(e,12695).criticalRate.value,attrs(e,12695).criticalRate.base);
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:282,level:100,skillIds:[11819,11827],emblems:[],featureId:1138}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11819},{type:'pass'});
assert.equal(attrs(e,11827).priority.value,attrs(e,11827).priority.base+1);
e.submitRoundActions({type:'skill',skillId:11827},{type:'pass'});
e.debugAttachBuff(pet.pid,2,{round:3});
assert.equal(e.getViewState().teams[0].active.buffs.some(b=>b.id===2),false,'灵魂出窍期间虚空盾免疫异常');
for(let i=0;i<3;i++)e.submitRoundActions({type:'pass'},{type:'pass'});
assert.equal(e.getActivePet(1).spdStage,-1,'出窍自然到期特性弱化速度');
assert.equal(e.getActivePet(1).spkStage,-1);
e=match([12605],318);pet=e.getActivePet(1);e.debugSetHp(pet.pid,100);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:12605},{type:'pass'});
assert.equal(e.getActivePet(1).hp,Math.min(pet.mhp,100+Math.floor(pet.mhp/2)));
assert.equal(['atkStage','defStage','spdStage','spkStage','spfStage'].map(f=>e.getActivePet(1)[f]).reduce((a,b)=>a+b,0),-1);
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:429,level:100,skillIds:[13062],emblems:[],featureId:0}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10103,10389,10006],emblems:[],featureId:0}]}});
e.debugSetAnger(e.getActivePet(1).pid,100);e.debugSetAnger(e.getActivePet(2).pid,100);
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10103});
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10389});
assert.equal(e.getActivePet(2).defStage,1);assert.equal(e.getActivePet(2).spkStage,1);
e.submitRoundActions({type:'skill',skillId:13062},{type:'pass'});
assert.equal(e.getActivePet(2).defStage,0);assert.equal(e.getActivePet(2).spkStage,0,'清除两项不重复选择第一项');
console.log('✓ 第七轮：五回合互斥水圈、实际攻击消耗影缝、下一招暴击重施、灵魂出窍自然结束、随机一项与清除双项强化');
// More seventh-round representative fixtures: survival is pre-faint, not resurrection;
// test both guaranteed critical and damage that would otherwise end the match.
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:385,level:100,skillIds:[10001],emblems:[],featureId:1196}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetHp(pet.pid,1);e.debugAttachBuff(e.getActivePet(2).pid,3705,{round:1});
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});
assert.equal(e.getActivePet(1).hp,1);assert.equal(e.getActivePet(1).alive,1);
e=match([13302,10001],494);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:13302},{type:'pass'});
assert.equal(attrs(e,10001).critical.value,1);
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(attrs(e,10001).critical.value,1);
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(attrs(e,10001).critical.value,0,'山神之力只在未来两个回合生效');
e=new BattleEngine({configStore:store,compiled,seed:42,
 leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:1225}]},
 rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetHp(pet.pid,100);
for(const value of [110,130,160,190]){e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(e.getActivePet(1).hp,value);}
console.log('✓ 第七轮补充：致死暴击前保留1体力、未来两回合必暴、上场治疗10/20/30封顶');
// Eighth-round exact durations: mail and Stimm abilities.
e=match([11641,10001],252);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11641},{type:'pass'});
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3338));
assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3338).round,4);
for(let i=0;i<4;i++)e.submitRoundActions({type:'pass'},{type:'pass'});
assert.ok(!e.getViewState().teams[0].active.buffs.some(b=>b.id===3338));
e=match([10001],246);pet=e.getActivePet(1);e.debugSetHp(pet.pid,100);
e.debugAttachBuff(pet.pid,3306,{round:3});
for(const expected of [150,210,280]){e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(e.getActivePet(1).hp,expected);}
assert.ok(!e.getViewState().teams[0].active.buffs.some(b=>b.id===3306));
e=match([10001],246);pet=e.getActivePet(1);const basePriority=attrs(e,10001).priority.value;
e.debugAttachBuff(pet.pid,3576,{round:1});
assert.equal(attrs(e,10001).priority.value,basePriority-1);
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(attrs(e,10001).priority.value,basePriority-1);
e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});assert.equal(attrs(e,10001).priority.value,basePriority);
e=match([10001,10103],246);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,3659,{round:1});
assert.notEqual(attrs(e,10001).accuracy.value,-1);
e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3659));
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:10103},{type:'pass'});
assert.ok(!e.getViewState().teams[0].active.buffs.some(b=>b.id===3659));
console.log('✓ 第八轮：历史邮票5回合、斯缇姆50/60/70治疗、下一技能先制和属性技能消费边界');
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:1226}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetHp(pet.pid,1);
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});
assert.equal(e.getActivePet(1).hp,1);assert.equal(e.getActivePet(1).alive,1);
// Accuracy reduction is applied to the recipient only, and expires after two rounds.
e=match([10001],246);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,3340,{round:2});
assert.equal(attrs(e,10001).accuracyRate.value,75);
e.submitRoundActions({type:'pass'},{type:'pass'});
assert.equal(attrs(e,10001).accuracyRate.value,75);
e.submitRoundActions({type:'pass'},{type:'pass'});
assert.equal(attrs(e,10001).accuracyRate.value,100);
console.log('✓ 第八轮补充：哥布林致死前保留体力，过时信件准确率与两回合期限');
// Next-damage charges: status and pass preserve count; damaging attacks consume precisely two.
e=match([10001,10103],246);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,3587,{round:1,count:2});
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:10103},{type:'pass'});
let countMark=()=>e.getViewState().teams[0].active.buffs.find(b=>b.id===3587);
assert.equal(countMark().count,2);
e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.equal(countMark().count,1);
e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.equal(countMark(),undefined);
e=match([10001,10103],246);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,3666,{round:1});
assert.equal(attrs(e,10001).accuracy.value,1);assert.equal(attrs(e,10001).critical.value,1);
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:10103},{type:'pass'});
assert.equal(attrs(e,10001).accuracy.value,0);assert.equal(attrs(e,10001).critical.value,0);
const damage8=(mark)=>{let test=match([10001],246);let self=test.getActivePet(1),before=test.getActivePet(2).hp;if(mark)test.debugAttachBuff(self.pid,mark,{round:5});test.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});return before-test.getActivePet(2).hp;};
assert.equal(damage8(3305)-damage8(0),50,'娜娜愤怒附加50点独立固伤');
console.log('✓ 第八轮扩展：圣光诅咒两次伤害消费、沙魄状态招消费、愤怒独立50固伤');

// eventDamage.damage is not assigned until apply; test the current stage amount, not the unset final field.
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:1,skillIds:[10001],emblems:[],featureId:1226}]},rightTeam:{pets:[{monsterId:6,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetHp(pet.pid,1);
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});
assert.equal(e.getActivePet(1).alive,0,'大于等于最大体力+60的伤害不得保命');
console.log('✓ 第八轮：哥布林致死保护上限外真实阵亡');
// Ninth wave: explicitly provisional resource lifetime, real WASM cap and switch persistence.
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:219,level:100,skillIds:[11269,10001],emblems:[],featureId:0},{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);
const flowCount=()=>e.getViewState().teams[0].active.buffs.find(b=>b.id===3238)?.count;
const baseFlow=attrs(e,11269).power.base;
e.debugAttachBuff(pet.pid,3238,{count:1});assert.equal(flowCount(),1);
assert.equal(attrs(e,11269).power.value,baseFlow+30);
e.debugAttachBuff(pet.pid,3238,{count:4});assert.equal(flowCount(),2);
assert.equal(attrs(e,11269).power.value,baseFlow+60);
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(flowCount(),2);
e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});
e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});assert.equal(flowCount(),2);
assert.equal(attrs(e,11269).power.value,baseFlow+60);
// Resource preview must never consume; actual use alone removes exactly one shadow.
e=match([12114],326);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,3457,{count:3});
const shadowCount=()=>e.getViewState().teams[0].active.buffs.find(b=>b.id===3457)?.count||0;
assert.equal(shadowCount(),3);
for(let i=0;i<4;i++){attrs(e,12114);assert.equal(shadowCount(),3);}
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:12114},{type:'pass'});assert.equal(shadowCount(),2);
e=match([12184,12185],339);pet=e.getActivePet(1);let foe9=e.getActivePet(2);
e.debugAttachBuff(foe9.pid,3467,{count:1});
const ringCount=()=>e.getViewState().teams[1].active.buffs.find(b=>b.id===3467)?.count;
assert.equal(attrs(e,12185).power.value,attrs(e,12185).power.base+10);
for(let i=0;i<7;i++)e.submitRoundActions({type:'pass'},{type:'pass'});
assert.equal(ringCount(),6);assert.equal(attrs(e,12185).power.value,attrs(e,12185).power.base+60);
// Count gain gives only real newly acquired value, not over-cap attempts.
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:326,level:100,skillIds:[10001],emblems:[],featureId:1166}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetHp(pet.pid,100);e.debugAttachBuff(pet.pid,3457,{count:3});
assert.equal(e.getActivePet(1).hp,160);e.debugAttachBuff(pet.pid,3457,{count:8});
assert.equal(e.getActivePet(1).hp,220);e.debugAttachBuff(pet.pid,3457,{count:1});assert.equal(e.getActivePet(1).hp,220);
// No straw is an explicit zero resource, not absence of the skill effect.
e=match([13257,13255],462);pet=e.getActivePet(1);let strawCount=()=>e.getViewState().teams[0].active.buffs.find(b=>b.id===3716)?.count||0;
assert.equal(attrs(e,13257).power.value,attrs(e,13257).power.base+50);
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:13255},{type:'pass'});assert.equal(strawCount(),10);
assert.equal(attrs(e,13257).power.value,attrs(e,13257).power.base);
console.log('✓ 第九轮：资源跨换宠保留、能力叠层上限、UI预览不消费、实际消费、冰结环逐轮上限、影子满层回补、稻草零至十根');
// Star growth +1 per round and on both switch edges, with a single threshold crossing heal.
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:414,level:100,skillIds:[12864,12865,12867,12870],emblems:[],featureId:1209},{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetHp(pet.pid,100);const maxStarHp=pet.mhp;
e.debugAttachBuff(pet.pid,3632,{count:2});
let starCount=()=>e.getViewState().teams[0].active.buffs.find(b=>b.id===3632)?.count;
e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});
e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});
assert.equal(starCount(),5,'2 initial + out + in + active round end');
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(starCount(),6);assert.equal(attrs(e,12870).accuracy.value,1);
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(starCount(),7);
assert.equal(e.getActivePet(1).hp,100+Math.floor(maxStarHp/4));
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(e.getActivePet(1).hp,100+Math.floor(maxStarHp/4),'cap must not repeatedly heal');
// Direct resource transfer moves exactly one from the opponent into own stack.
e=match([11652],258);pet=e.getActivePet(1);foe9=e.getActivePet(2);e.debugAttachBuff(foe9.pid,3341,{count:3});e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11652},{type:'pass'});
assert.equal(e.getViewState().teams[1].active.buffs.find(b=>b.id===3341).count,2);
assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3342).count,1);
console.log('✓ 第九轮补充：星斑换场两边增量并七颗只治疗一次，水蒸气转换精确消耗与生成');
// Explicit emblem effect prevents the natural expiration only, without replacing base static duration.
for(const hasEmblem of [false,true]){
 const t=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:414,level:100,skillIds:[10001],emblems:hasEmblem?[300209]:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
 const p=t.getActivePet(1);t.debugAttachBuff(p.pid,3634,{round:3});
 for(let j=0;j<5;j++)t.submitRoundActions({type:'pass'},{type:'pass'});
 assert.equal(t.getViewState().teams[0].active.buffs.some(b=>b.id===3634),hasEmblem);
 t.debugRemoveBuff(p.pid,3634);assert.ok(!t.getViewState().teams[0].active.buffs.some(b=>b.id===3634));
}
console.log('✓ 第九轮：星斑纹章只免星耀来袭自然流逝，未佩戴仍正常3回合');
// Tenth wave: storage caps including equipment, unknown cap resources and actual consumption.
for(const hasEmblem of [false,true]){
 const t=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[11070],emblems:hasEmblem?[300096]:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
 const p=t.getActivePet(1);t.debugAttachBuff(p.pid,3187,{count:5});
 const c=hasEmblem?4:3;
 assert.equal(t.getViewState().teams[0].active.buffs.find(b=>b.id===3187).count,c);
 assert.equal(attrs(t,11070).combo.value,2+c);
 t.submitRoundActions({type:'pass'},{type:'pass'});
 assert.equal(t.getViewState().teams[0].active.buffs.find(b=>b.id===3187).count,c);
}
e=match([10978],161);pet=e.getActivePet(1);let foe10=e.getActivePet(2);
e.debugAttachBuff(foe10.pid,3167,{count:5});let darkCount10=()=>e.getViewState().teams[1].active.buffs.find(b=>b.id===3167)?.count;
assert.equal(darkCount10(),5);for(let i=0;i<3;i++){attrs(e,10978);assert.equal(darkCount10(),5);}
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:10978},{type:'pass'});assert.equal(darkCount10(),4);
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[11260],emblems:[],featureId:1100}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3215).count,3);
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:11260},{type:'pass'});
assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3215).count,2);
assert.equal(e.getActivePet(2).spdStage,-1);
e=match([11972,11973],3);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);
e.submitRoundActions({type:'skill',skillId:11972},{type:'pass'});
assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3438).count,1);
assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3439).count,1);
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:11973},{type:'pass'});
assert.ok(!e.getViewState().teams[0].active.buffs.some(b=>b.id===3439));assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3438));
e=match([10001],3);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,3678,{count:9});
assert.equal(e.getViewState().teams[0].active.buffs.find(b=>b.id===3678).count,4);
e.debugAttachBuff(e.getActivePet(2).pid,3666,{round:1});e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});
assert.ok(!e.getViewState().teams[0].active.buffs.some(b=>b.id===3678));
console.log('✓ 第十轮：储蓄盒上限含纹章、黑暗物质未知上限及准确消费、蜂针首发三枚、双色水球独立消费、升空上限与暴击清除');
// Cast-order flag is captured on the actual turn and only applies in the following round.
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[12694,12695],emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);const priority10=attrs(e,12695).priority.base;
e.debugAttachBuff(e.getActivePet(2).pid,3576,{round:1}); // lower opposing priority
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:12694},{type:'pass'});
assert.equal(attrs(e,12695).combo.value,4);
assert.equal(attrs(e,12695).priority.value,priority10);
e.submitRoundActions({type:'pass'},{type:'pass'});
assert.equal(attrs(e,12695).combo.value,3);assert.equal(attrs(e,12695).priority.value,priority10);
const hit10=(flag)=>{const t=match([10001],3);const p=t.getActivePet(1);if(flag)t.debugAttachBuff(p.pid,3596,{round:1});t.submitRoundActions({type:'pass'},{type:'pass'});if(flag)assert.ok(t.getViewState().teams[0].active.buffs.some(b=>b.id===3596));let before=t.getActivePet(2).hp;t.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});assert.ok(!t.getViewState().teams[0].active.buffs.some(b=>b.id===3596));return before-t.getActivePet(2).hp;};
assert.ok(Math.abs(hit10(true)-hit10(false)*2)<=1,'倍率在最终取整前计算');
console.log('✓ 第十轮：变向下回合阶段、看穿下一次实际攻击伤害倍增与消耗');
// Eleventh wave: permanent, contagious twin heart counters transfer on received attack only.
e=match([10912,10916],3);pet=e.getActivePet(1);
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:10912},{type:'pass'});
const count11=(t,side,id)=>t.getViewState().teams[side].active.buffs.find(b=>b.id===id)?.count||0;
assert.equal(count11(e,1,3155),1,'fresh mark must start on actual target');assert.equal(count11(e,0,3155),0);
assert.equal(attrs(e,10916).power.value,attrs(e,10916).power.base+50);
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(count11(e,1,3155),1);
e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:10916},{type:'pass'});
assert.equal(count11(e,1,3155),0);assert.equal(count11(e,0,3155),2);
for(const id of [3155,3162]){
 const t=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0},{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
 const p=t.getActivePet(1),foe=t.getActivePet(2);
 t.debugAttachBuff(p.pid,id,{count:3});t.debugAttachBuff(foe.pid,id,{count:3});
 t.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});
 assert.equal(count11(t,0,id),0);assert.equal(count11(t,1,id),5,'same-name collision adds and caps');
 t.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});assert.equal(count11(t,1,id),0);assert.equal(count11(t,0,id),5);
 t.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(count11(t,0,id),0);
 t.submitRoundActions({type:'switch',toPid:101},{type:'pass'});assert.equal(count11(t,0,id),5);
}
console.log('✓ 第十一轮：双子永续感染印记，实际转移、同名合并封顶、跨换宠保留');
for(const f of [1151,1152]){
 const t=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:f}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
 t.debugAttachBuff(t.getActivePet(1).pid,1003,{round:3});assert.equal(count11(t,0,1003),0);
 t.debugAttachBuff(t.getActivePet(2).pid,3666,{round:1});t.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});
 assert.equal(t.getActivePet(1)[f===1151?'atkStage':'defStage'],1);
 assert.equal(t.getActivePet(1)[f===1151?'spkStage':'spfStage'],1);
}
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[300107],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
pet=e.getActivePet(1);e.debugSetHp(pet.pid,100);e.debugAttachBuff(e.getActivePet(2).pid,6,{round:3});e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(e.getActivePet(1).hp,100+Math.floor(pet.mhp/8));
e=new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001,13122],emblems:[300225],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
for(let i=1;i<=8;i++){
 e.submitRoundActions({type:'pass'},{type:'pass'});
 assert.equal(count11(e,0,3689),Math.min(6,i));
 assert.equal(attrs(e,13122).power.value,attrs(e,13122).power.base+20*Math.min(6,i));
 assert.equal(attrs(e,10001).power.value,attrs(e,10001).power.base);
}
console.log('✓ 第十一轮：爪/月灵不良免疫与受暴击强化，梦回睡眠恢复1/8，爆瀑逐轮仅指定技能封顶120');
// Historical twin guide explicitly places stage reduction before actual attack.
for(const id of [10913,10927]){
 e=match([id],3);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,id===10913?3155:3162,{count:1});
 e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:id},{type:'pass'});
 assert.equal(e.getActivePet(2)[id===10913?'defStage':'spfStage'],-1);
 e=match([id],3);pet=e.getActivePet(1);e.debugAttachBuff(pet.pid,id===10913?3155:3162,{count:1});
 e.debugAttachBuff(pet.pid,6,{round:2});e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:id},{type:'pass'});
 assert.equal(e.getActivePet(2)[id===10913?'defStage':'spfStage'],0,'blocked skill must not weaken opponent');
}
e=match([10946,10001],3);pet=e.getActivePet(1);e.debugSetAnger(pet.pid,100);e.submitRoundActions({type:'skill',skillId:10946},{type:'pass'});
assert.equal(e.getActivePet(1).spkStage,1);
for(let i=0;i<4;i++){assert.equal(attrs(e,10001).accuracy.value,1);e.submitRoundActions({type:'pass'},{type:'pass'});}
assert.equal(attrs(e,10001).accuracy.value,0);
console.log('✓ 第十一轮：强袭/审判攻击前且被控制不弱化、光线锁定特攻+1及未来四回合必中');
