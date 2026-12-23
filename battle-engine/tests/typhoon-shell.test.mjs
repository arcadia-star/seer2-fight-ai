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
const buffs=(e,t=1)=>e.getViewState().teams[t-1].active.buffs.map(b=>b.id);
const has=(e,id,t=1)=>buffs(e,t).includes(id);
const skill=(e,id)=>e.getViewState().teams[0].active.skills.find(s=>s.id===id);
const cast=(e,id)=>{const p=e.getActivePet(1).pid;e.debugSetAnger(p,100);e.debugAttachBuff(p,3666,{round:1});e.submitRoundActions({type:'skill',skillId:id},{type:'pass'});};
const pass=e=>e.submitRoundActions({type:'pass'},{type:'pass'});
let e=make([11621,11622,11623,11627,11631],1125);
const marks=()=>buffs(e).filter(b=>b>=3328&&b<=3334);
cast(e,11621);assert.equal(marks().length,3);
pass(e);assert.equal(marks().length,3);
assert.equal(skill(e,11623).attrs.combo.value,2);
assert.equal(skill(e,11627).attrs.priority.value,1);
e.debugAttachBuff(e.getActivePet(1).pid,3328,{round:1});const before=marks().length;cast(e,11622);assert.ok(!has(e,3328));assert.equal(marks().length,before-1);
cast(e,11621);assert.equal(marks().length,before+2);
cast(e,11631);assert.ok(has(e,3335)&&has(e,3335,2));
for(let i=0;i<7;i++)pass(e);assert.ok(has(e,3335)&&has(e,3335,2));e.debugAttachBuff(e.getActivePet(1).pid,3666,{round:1});assert.ok(skill(e,11622).attrs.critical.value<0);
cast(e,11622);assert.ok(!has(e,3335)&&!has(e,3335,2));
e=make([11491],0);cast(e,11491);assert.ok(has(e,3335));for(let i=0;i<6;i++)pass(e);assert.ok(!has(e,3335));
console.log('✓ 台风随机三种无重复、持有、对应技能消费、任何等级连击与先制、两种无风期限');
for(const [id,b] of [[11019,3174],[11025,3175],[11035,3176]]){
 e=make([id]);assert.equal(skill(e,id).attrs.priority.value,1);cast(e,id);assert.ok(has(e,b));pass(e);assert.ok(has(e,b));
 const a=e.getActivePet(1),z=e.getActivePet(2);const hp=a.hp,enemy=z.hp;e.debugSetAnger(a.pid,0);e.debugSetAnger(z.pid,50);
 e.dealHurt(z,a,200,'attack');
 assert.equal(e.getActivePet(1).hp,hp-100);assert.ok(!has(e,b));
 if(b===3175){assert.ok(has(e,1004,2));assert.equal(e.getActivePet(2).hp,enemy);}
 else assert.equal(e.getActivePet(2).hp,enemy-100);
 if(b===3174)assert.equal(e.getActivePet(1).anger,15);
 if(b===3176)assert.equal(e.getActivePet(2).anger,40);
 e.dealHurt(z,a,200,'attack');assert.equal(e.getActivePet(1).hp,hp-300);
}
console.log('✓ 三种一次有效护盾真实抵挡/反弹、怒气变化及流血，未受击持有、消耗后不重复');
function spd(emblem, both=false){
 return new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,iv:{spd:0},ev:{spd:0},skillIds:[10001],featureId:0,emblems:[emblem]}]},rightTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,iv:{spd:120},ev:{spd:252},skillIds:[10001],featureId:0,emblems:both?[emblem]:[]}]}});}
e=spd(300125,true);let a=e.getViewState().teams[0].active.stats.spd,z=e.getViewState().teams[1].active.stats.spd;assert.equal(a.value,a.base+35);assert.equal(z.value,z.base);
e=spd(300139);const base=e.getViewState().teams[0].active.stats.spd.value;e.submitRoundActions({type:'skill',skillId:10001},{type:'skill',skillId:10001});assert.ok(has(e,3401));assert.equal(e.getViewState().teams[0].active.stats.spd.value,base+25);
e.submitRoundActions({type:'skill',skillId:10001},{type:'skill',skillId:10001});assert.equal(e.getViewState().teams[0].active.stats.spd.value,base+50);
pass(e);assert.ok(!has(e,3401));assert.equal(e.getViewState().teams[0].active.stats.spd.value,base);
console.log('✓ 双纹章同场速度比较与水纹后出手叠加、两层及次回合消失');
