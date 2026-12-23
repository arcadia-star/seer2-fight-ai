import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
await initFightWasm(fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url)));
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
const w=loadWasmWorkspace(demo,stat);
function make(ids,featureId=0,seed=42,emblems=[]){
 return new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:ids,featureId,emblems}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]}});
}
const skill=(e,id)=>e.getViewState().teams[0].active.skills.find(s=>s.id===id);
const attrs=(e,id)=>skill(e,id).attrs;
const a=e=>e.getActivePet(1),b=e=>e.getActivePet(2);
const hp=(e,l,r)=>{e.debugSetHp(a(e).pid,l);e.debugSetHp(b(e).pid,r);};
const cast=(e,id,rage=100,guarantee=true)=>{e.debugSetAnger(a(e).pid,rage);if(guarantee)e.debugAttachBuff(a(e).pid,3666,{round:1});e.submitRoundActions({type:'skill',skillId:id},{type:'pass'});};
let e=make([12215,12227,12222,12228]);
hp(e,10000,6000);assert.equal(attrs(e,12215).power.value,150);assert.equal(attrs(e,12227).power.value,80);
hp(e,10000,3000);assert.equal(attrs(e,12227).power.value,160);assert.equal(attrs(e,12228).critical.value,1);
hp(e,2000,3000);assert.equal(attrs(e,12222).criticalRate.value,80);assert.equal(attrs(e,12228).critical.value,0);
hp(e,2000,2000);assert.equal(attrs(e,12222).criticalRate.value,5);
hp(e,10000,10000);assert.equal(attrs(e,12215).power.value,75);
e=make([12226,12221]);hp(e,4000,9000);cast(e,12226);assert.equal(a(e).spdStage,1);
hp(e,4000,4000);cast(e,12226);assert.equal(a(e).spdStage,1);
console.log('✓ 双方体力阈值的单方XOR、满血、暴击与真实技能强化');
e=make([11529,11937]);assert.equal(attrs(e,11529).priority.value,1);cast(e,11529);assert.equal(attrs(e,11529).priority.value,-2);
hp(e,1,10000);assert.equal(attrs(e,11937).priority.value,2);assert.equal(attrs(e,11937).accuracy.value,1);cast(e,11937);assert.equal(attrs(e,11937).priority.value,0);assert.equal(attrs(e,11937).accuracy.value,1);
console.log('✓ 前一技能真实记录决定连续先制，HP1仍必中');
e=make([13020,13025,13022]);e.debugSetAnger(a(e).pid,33);assert.equal(attrs(e,13022).priority.value,1);assert.equal(attrs(e,13022).accuracy.value,1);
e.debugSetAnger(a(e).pid,36);assert.equal(attrs(e,13022).priority.value,0);assert.equal(attrs(e,13022).accuracy.value,0);
cast(e,13025,30);assert.equal(a(e).spdStage,1);
cast(e,13025,32);assert.equal(a(e).spdStage,1);
const ag=(rage)=>{let x=make([13020]);cast(x,13020,rage);return a(x).anger;};
assert.equal(ag(35)-ag(33),32); // post-cost 20 vs 18; base rage difference2 plus restoration30
console.log('✓ 怒气属性条件与扣费后真实快照，不被伤害结算回怒改变');
let success=0,fail=0;
for(let seed=1;seed<=20;seed++){
 let x=make([13079],0,seed);const before=x.getViewState().rngCalls;assert.equal(attrs(x,13079).priority.value,0);assert.equal(x.getViewState().rngCalls,before);x.debugSetAnger(a(x).pid,100);x.debugAttachBuff(a(x).pid,3666,{round:1});x.debugSetAnger(b(x).pid,100);const after=x.submitRoundActions({type:'skill',skillId:13079},{type:'skill',skillId:10001});
 const rolled=after.teams[0].active.skills[0].vars.rolled;assert.equal(a(x).spdStage,rolled?1:0);const lazy=after.logs.filter(l=>l.kind==='lazy'&&l.text.includes('瞬步杀'));assert.equal(lazy.length,1);if(rolled){success++;}else{fail++;assert.equal(after.turnRecords[0].movePid,a(x).pid);}
}
assert.ok(success&&fail);console.log('✓ 共享概率的成功与失败均经过实际WASM，预览不消耗随机');
e=make([12795]);const s0=a(e); // fallback chooses opposing highest stat, no positive boost initially
cast(e,12795);assert.equal([b(e).atkStage,b(e).defStage,b(e).spkStage,b(e).spfStage,b(e).spdStage].filter(v=>v===-1).length,1);
e=new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[12795],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10020],featureId:0,emblems:[]}]}});e.submitRoundActions({type:'pass'},{type:'skill',skillId:10020});assert.equal(b(e).atkStage,1);cast(e,12795);assert.equal(b(e).atkStage,0);assert.ok([b(e).atkStage,b(e).defStage,b(e).spkStage,b(e).spfStage,b(e).spdStage].every(v=>v===0));
console.log('✓ 无强化时实际降最高能力一项');
const ms=structuredClone(stat);ms.skills.find(s=>s.id===11323).accuracy=0;const mw=loadWasmWorkspace(demo,ms);e=new BattleEngine({configStore:mw.configStore,compiled:mw.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[11323],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]}});hp(e,10000,70);cast(e,11323,100,false);assert.equal(e.arena.turnRecords[0].hit,0);assert.equal(b(e).hp,0);
e=make([11854]);hp(e,100,10000);cast(e,11854);assert.equal(a(e).hp,200);
console.log('✓ 低血斩杀与真实生命通道100点上限');
// 1115 开场例外：没有初始强制补怒，首次实际变更/完成回合以后下限25，严格>50免疫异常。
e=make([10001],1115);const control=make([10001]);assert.equal(a(e).anger,a(control).anger);
e.submitRoundActions({type:'pass'},{type:'pass'});assert.ok(a(e).anger>=25);
e.debugSetAnger(a(e).pid,50);e.debugAttachBuff(a(e).pid,9,{round:2});assert.ok(e.getViewState().teams[0].active.buffs.some(x=>x.id===9));
e.debugSetAnger(a(e).pid,51);e.debugAttachBuff(a(e).pid,7,{round:2});assert.ok(!e.getViewState().teams[0].active.buffs.some(x=>x.id===7));
e=make([10001],1148);hp(e,200,10000);e.debugSetAnger(a(e).pid,0);e.dealHurt(b(e),a(e),199,'pure');assert.equal(a(e).hp,1);assert.equal(a(e).anger,100);
e.debugAttachBuff(a(e).pid,1003,{round:3});assert.ok(!e.getViewState().teams[0].active.buffs.some(x=>x.id===1003));
const me=new BattleEngine({configStore:mw.configStore,compiled:mw.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:1153,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[11323],featureId:0,emblems:[]}]}});hp(me,100,10000);me.debugSetAnger(b(me).pid,100);me.submitRoundActions({type:'pass'},{type:'skill',skillId:11323});assert.equal(a(me).hp,135);
console.log('✓ 凯萨实际怒气下限与阈值、脉灵降到1点回满、翼灵真实闪避回复');
e=make([10001],1150);e.debugSetAnger(a(e).pid,0);e.submitRoundActions({type:'pass'},{type:'pass'});const qNoDamage=a(e).anger;assert.ok(qNoDamage>=10);
e.debugAttachBuff(a(e).pid,9,{round:2});assert.ok(!e.getViewState().teams[0].active.buffs.some(x=>x.id===9));
e.debugSetAnger(a(e).pid,0);e.dealHurt(b(e),a(e),5,'pure');const afterHurt=a(e).anger;e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(a(e).anger-afterHurt,qNoDamage-10);
e.debugSetAnger(a(e).pid,0);e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(a(e).anger,qNoDamage);
console.log('✓ 沁灵逐回合真实伤害记录：纯伤也阻断奖励，上回合历史不污染当前回合，冰冻免疫');
const bs=structuredClone(stat);bs.skills.find(s=>s.id===11523).power=1;const bw=loadWasmWorkspace(demo,bs);
for(const count of [2,3]){
 e=new BattleEngine({configStore:bw.configStore,compiled:bw.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[11523],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]}});hp(e,10000,120);e.debugAttachBuff(a(e).pid,3299,{round:1,count});cast(e,11523);const mark=e.getViewState().teams[0].active.buffs.find(x=>x.id===3299);if(count===3){assert.equal(b(e).hp,0);assert.equal(mark,undefined);}else{assert.ok(b(e).hp>0);assert.equal(mark.count,2);}
}
console.log('✓ 元气三层斩杀实际技能');
