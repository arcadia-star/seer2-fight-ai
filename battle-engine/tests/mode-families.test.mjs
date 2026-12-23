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
const buffs=(e,team=1)=>e.getViewState().teams[team-1].active.buffs.map(b=>b.id);
const has=(e,id,team=1)=>buffs(e,team).includes(id);
const skill=(e,id)=>e.getViewState().teams[0].active.skills.find(s=>s.id===id);
const cast=(e,id,guarantee=true)=>{const p=e.getActivePet(1).pid;e.debugSetAnger(p,100);if(guarantee)e.debugAttachBuff(p,3666,{round:1});const round=e.arena.round;e.submitRoundActions({type:'skill',skillId:id},{type:'pass'});assert.ok(e.arena.round>round,'fixture action advances to next round');};
const pass=e=>e.submitRoundActions({type:'pass'},{type:'pass'});
let e=make([11344,11347,11354,11345,11346,11350],1094);
cast(e,11344);assert.ok(has(e,3263));assert.ok(!has(e,3264));pass(e);assert.ok(has(e,3263));
const base=stat.skills.find(s=>s.id===11345).power;
assert.equal(skill(e,11345).attrs.power.value,base+40);
cast(e,11347);assert.ok(!has(e,3263)&&has(e,3264));assert.equal(skill(e,11345).attrs.accuracy.value,1);
cast(e,11354);assert.ok(has(e,3264)&&has(e,3265));assert.equal(skill(e,11346).attrs.combo.value,3);assert.equal(skill(e,11346).attrs.priority.value,1);assert.equal(skill(e,11345).attrs.power.value,base+40);
pass(e);pass(e);assert.ok(!has(e,3265)&&has(e,3264),'NB expires, base mode retained');
e.debugSetHp(e.getActivePet(1).pid,1000);cast(e,11350);assert.ok(!has(e,3264));assert.equal(e.getActivePet(1).hp,1150);
console.log('✓ N/B真实互斥、NB叠加同时启用、限期结束后保留基础模式、计划破产恢复');
e=make([11882,11885,11893],1140);
cast(e,11882);assert.ok(has(e,3416)&&!has(e,3417));pass(e);assert.ok(has(e,3416));
cast(e,11882);assert.ok(!has(e,3416)&&has(e,3417));assert.equal(skill(e,11885).attrs.combo.value,2);assert.equal(skill(e,11893).attrs.power.value,140);
cast(e,11882);assert.ok(has(e,3416)&&!has(e,3417));
console.log('✓ 火烈姿态真实轮换，独立时连击与威力，状态持续到显式切换');
e=make([12106,12249,12257,12253],0,42,[300176]);
cast(e,12106);for(let t=1;t<=2;t++)assert.equal(buffs(e,t).filter(b=>[3452,3453].includes(b)).length,1);
const l=e.getActivePet(1).pid,r=e.getActivePet(2).pid;
e.debugAttachBuff(l,3452,{round:1});e.debugAttachBuff(r,3452,{round:1});assert.equal(skill(e,12257).attrs.power.value,160);
cast(e,12249);assert.equal(e.getActivePet(1).spkStage,1);
e.debugAttachBuff(r,3453,{round:1});assert.ok(!has(e,3452,2));assert.equal(skill(e,12257).attrs.power.value,80);
cast(e,12249);assert.equal(e.getActivePet(1).spkStage,1);
console.log('✓ 正负电极各自随机且互斥，同极倍率/强化，异极不触发同极效果');
e=make([10001,12363,12365,12368],1189);
assert.ok(has(e,3496));assert.equal(skill(e,12368).attrs.priority.value,1);
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});assert.ok(has(e,3497)&&!has(e,3496));assert.equal(skill(e,12363).attrs.power.value,125);
pass(e);assert.ok(has(e,3497));cast(e,10001);assert.ok(has(e,3496)&&!has(e,3497));
cast(e,12365);assert.ok(has(e,3498));pass(e);assert.ok(!has(e,3498));
console.log('✓ 日蚀首次出场，按当回合实际伤害大小切换月蚀/日蚀，平局保留，星涌下一回合');
e=make([11713,11723,11724,11725,11717,11714]);
const marks=()=>buffs(e).filter(x=>[3353,3354,3355,3356].includes(x));
for(let i=0;i<12;i++){cast(e,11713);assert.equal(marks().length,1);}
for(let i=0;i<10;i++){cast(e,11723);assert.equal(marks().length,1);assert.ok([3354,3355].includes(marks()[0]));}
for(let i=0;i<10;i++){cast(e,11724);assert.equal(marks().length,1);assert.ok([3353,3356].includes(marks()[0]));}
cast(e,11725);assert.deepEqual(marks(),[3353]);assert.equal(skill(e,11717).attrs.criticalRate.value,10);
e=make([11714,11717]);e.debugAttachBuff(e.getActivePet(1).pid,3355,{round:1});assert.equal(skill(e,11714).attrs.power.value,125);assert.deepEqual(marks(),[3355]);
console.log('✓ 三骰真实随机分类且互斥、限制骰池、豹子暴击率翻倍、对子威力+50');
e=new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,skillIds:[11882],featureId:0,emblems:[]},{monsterId:3,level:30,skillIds:[10001],featureId:1189,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]}});
cast(e,11882);assert.ok(has(e,3416));
e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.ok(has(e,3496),'first actual bench entry grants initial day mode');
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});assert.ok(has(e,3497));
e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});assert.ok(has(e,3416),'stance survives bench');
e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.ok(has(e,3497),'later reentry does not reset eclipse mode');
console.log('✓ 实际换宠：模式持有跨换场保留，初次登场才赋予日蚀');
