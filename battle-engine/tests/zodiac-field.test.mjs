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
const pet=(e,t=1)=>e.getActivePet(t);
const mark=(e,id,t=1)=>e.getViewState().teams[t-1].active.buffs.find(x=>x.id===id);
const pass=e=>e.submitRoundActions({type:'pass'},{type:'pass'});
const cast=(e,id,anger=100,guarantee=true)=>{e.debugSetAnger(pet(e).pid,anger);if(guarantee)e.debugAttachBuff(pet(e).pid,3666,{round:1});return e.submitRoundActions({type:'skill',skillId:id},{type:'pass'});};
function cfg(ids,char=1,seed=42,other=[10001]){return new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed,leftTeam:{pets:[{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:ids,featureId:0,emblems:[],character:char},{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:other,featureId:0,emblems:[]}]}});}
const attrs=(e,id)=>e.getViewState().teams[0].active.skills.find(s=>s.id===id).attrs;
const stats=(e,t=1)=>Object.fromEntries(['atk','def','spk','spf','spd'].map(k=>[k,e.getViewState().teams[t-1].active.stats[k].value]));
let e=cfg([11877,11878,12719,11949]);const initial=stats(e),oppInitial=stats(e,2);
for(const id of [11878,12719])assert.equal(attrs(e,id).combo.value,2);
assert.equal(attrs(e,11949).criticalRate.value,15);
cast(e,11877);assert.ok(mark(e,3415));assert.equal(mark(e,3415,2),undefined);
for(const k of Object.keys(initial))assert.equal(stats(e)[k],initial[k]+15);
for(const id of [11878,12719])assert.equal(attrs(e,id).combo.value,3);
assert.equal(attrs(e,11949).criticalRate.value,45);
cast(e,11877);for(const k of Object.keys(initial))assert.equal(stats(e)[k],initial[k]+15);
for(const weather of [20017,20018,20019,20020]){e.debugSetWeather(weather);for(const k of Object.keys(initial)){assert.equal(stats(e)[k],initial[k]+15,'star '+weather+' '+k);assert.ok(stats(e,2)[k]<oppInitial[k]);}}
e.debugSetWeather(20003);for(const k of Object.keys(initial))assert.equal(stats(e)[k],initial[k]+15);
e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(mark(e,3415),undefined);
e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});assert.ok(mark(e,3415));
for(const k of Object.keys(initial))assert.equal(stats(e)[k],initial[k]+15);
e.debugRemoveBuff(pet(e).pid,3415);assert.equal(mark(e,3415),undefined);assert.deepEqual(stats(e),initial);
console.log('✓ 星宿领域属性/全阶星移免疫、重施不叠、换场隔离后回归、天气更换及明确清除');
const no=cfg([12083]),yes=cfg([12083]);yes.debugAttachBuff(pet(yes).pid,3415,{round:1});for(const t of [no,yes])cast(t,12083);
for(const [t,want] of [[no,0],[yes,65]]){const r=t.getViewState().turnRecords.find(x=>x.skill===12083);assert.equal(r.damage-r.attackDamage,want);}
e=cfg([12318,12531,12194]);assert.equal(attrs(e,12318).power.value,attrs(e,12318).power.base);assert.equal(attrs(e,12531).criticalRate.value,5);
e.debugSetHp(pet(e).pid,5000);cast(e,12194);assert.equal(pet(e).hp,5035);e.debugAttachBuff(pet(e).pid,3415,{round:1});assert.equal(attrs(e,12318).power.value,attrs(e,12318).power.base+50);assert.equal(attrs(e,12531).criticalRate.value,45);cast(e,12194);assert.equal(pet(e).hp,5105);
for(const [id,attr] of [[13340,'spfStage'],[13496,'atkStage']]){for(const domain of [false,true]){const t=cfg([id]);if(domain)t.debugAttachBuff(pet(t).pid,3415,{round:1});cast(t,id);assert.equal(pet(t)[attr],1);assert.equal(pet(t).defStage,domain?1:0);}}
console.log('✓ 星宿技能连击、暴击、固定伤害、威力、回复及双防强化实际分支');
for(const [char,plus] of [[1,0],[4,50],[8,0]]){const t=cfg([13344,13348],char);assert.equal(attrs(t,13344).power.value,75+plus);assert.equal(attrs(t,13344).accuracy.value,1);cast(t,13348);assert.equal(pet(t).spdStage,1);assert.equal(pet(t).defStage,plus?1:0);}
console.log('✓ 调皮原版倍率精确匹配当前性格4，正反例');
let fullCount=0,woundedCount=0,extra=0;for(let seed=1;seed<=40;seed++){const full=cfg([12804],1,seed),wounded=cfg([12804],1,seed);wounded.debugSetHp(pet(wounded,2).pid,9999);cast(full,12804);cast(wounded,12804);const a=Boolean(mark(full,5,2)),b=Boolean(mark(wounded,5,2));if(a)fullCount++;if(b)woundedCount++;assert.ok(!b||a);if(a&&!b)extra++;}
assert.ok(woundedCount>0&&extra>0&&fullCount<40);console.log('✓ 满体力昏迷概率前置快照，配对固定种子'+fullCount+'/'+woundedCount);
for(const id of [12136,12295,12372,12872]){const t=cfg([id]);cast(t,id);assert.ok(mark(t,3037));t.debugAttachBuff(pet(t).pid,1003,{round:3});assert.equal(mark(t,1003),undefined);}
console.log('✓ 四个不良免疫技能实际阻断中毒');
