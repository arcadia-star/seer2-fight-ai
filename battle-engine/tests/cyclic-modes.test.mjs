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

let e=make([11543,11544,11547,11552,11550,11553],1121);
const gears=()=>buffs(e).filter(x=>[3301,3302,3303].includes(x));
cast(e,11543);assert.deepEqual(gears(),[3301]);
assert.equal(skill(e,11547).attrs.combo.value,3);
pass(e);assert.deepEqual(gears(),[3302]);
pass(e);assert.deepEqual(gears(),[3303]);assert.equal(skill(e,11547).attrs.combo.value,5);
pass(e);assert.deepEqual(gears(),[3301]);
cast(e,11552);assert.deepEqual(gears(),[3303]);
cast(e,11552);assert.deepEqual(gears(),[3303],'repeat S refreshes timing');
pass(e);assert.deepEqual(gears(),[3301]);
console.log('✓ 档位获得、L/D/S轮转、S的5连击、重复切S刷新');
e=make([11727,11730,11735,11732],1129);
const moods=()=>buffs(e).filter(x=>[3357,3358,3359].includes(x));
assert.deepEqual(moods(),[3357]);assert.equal(skill(e,11735).attrs.combo.value,4);
pass(e);assert.deepEqual(moods(),[3358]);assert.equal(skill(e,11735).attrs.combo.value,2);
e.debugSetHp(e.getActivePet(1).pid,1000);pass(e);
assert.deepEqual(moods(),[3359]);assert.equal(e.getActivePet(1).hp,1020);assert.equal(skill(e,11735).attrs.combo.value,3);
e.debugSetAnger(e.getActivePet(1).pid,0);pass(e);assert.deepEqual(moods(),[3357]);
console.log('✓ 情绪顺序轮换、淡定回血、三态连击');
e=make([11997,12577,12755,12766,12572,12767]);
const p=e.getActivePet(1).pid, q=e.getActivePet(2).pid;
e.debugSetHp(p,1000);e.debugSetHp(q,1000);
cast(e,11997);assert.equal(e.getActivePet(1).spdStage,1,'pre-damage HP difference is captured before hit');
e.debugSetHp(q,1005);cast(e,12577);assert.equal(e.getActivePet(1).spdStage,2,'pre-hit last digit 5');
e.debugSetHp(p,1005);e.debugSetHp(q,1005);cast(e,12766);assert.equal(e.getActivePet(1).spdStage,2,'both matching is not unilateral');
e.debugSetHp(q,1000);cast(e,12766);assert.equal(e.getActivePet(1).spdStage,3,'exactly one side matches');
e.debugSetHp(p,1000);e.debugSetHp(q,1000);assert.equal(skill(e,12755).attrs.power.value,70);
e.debugSetHp(q,1001);assert.equal(skill(e,12755).attrs.power.value,140);
console.log('✓ 行动开始体力快照、尾数、恰一方条件、预览威力');
const plainDemo=structuredClone(demo);
plainDemo.skills.find(x=>x.key==='skill:12745').effects=[];
const plainW=loadWasmWorkspace(plainDemo,stat);
const opts={seed:89,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[12745,10001]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001]}]}};
const a=new BattleEngine({...structuredClone(opts),configStore:w.configStore,compiled:w.compiled});
const b=new BattleEngine({...structuredClone(opts),configStore:plainW.configStore,compiled:plainW.compiled});
for (const [id,extra] of [[12745,0],[12745,20],[12745,40],[12745,60],[12745,60],[10001,0],[12745,0]]){
 const h1=a.getActivePet(2).hp,h2=b.getActivePet(2).hp;
 cast(a,id);cast(b,id);
 assert.equal((h1-a.getActivePet(2).hp)-(h2-b.getActivePet(2).hp),extra,'consecutive actual attack difference '+id);
}
console.log('✓ 连续技能实际伤害，每次+20，封顶60，切换技能重置');
