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
let e=make([11614]);
cast(e,11614);assert.ok(mark(e,1009,2));assert.equal(pet(e,2).hp,9965);
pass(e);assert.equal(pet(e,2).hp,9930);
e.debugSetHp(pet(e,2).pid,5010);pass(e);assert.equal(pet(e,2).hp,4975);assert.equal(mark(e,1009,2),undefined);
pass(e);assert.equal(pet(e,2).hp,4975);
cast(e,11614);assert.equal(mark(e,1009,2),undefined);
console.log('✓ 凋零阈值解除及实际每回合35点');
function cfg(ids,other=[10003],feat=0,seed=42,emblems=[],next=458){return new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:ids,featureId:feat,emblems},{monsterId:next,level:30,mhp:10000,hp:10000,skillIds:[10001]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:other}]}});}
for(const id of [12208,12243,12483]){const t=cfg([id]);cast(t,id);assert.ok(mark(t,3031));if(id===12208)assert.equal(pet(t).defStage,1);t.debugSetAnger(pet(t,2).pid,100);t.debugAttachBuff(pet(t,2).pid,3666,{round:1});t.submitRoundActions({type:'pass'},{type:'skill',skillId:10003});assert.equal(pet(t).atkStage,0);}
console.log('✓ 弱化免疫三个实际技能');
for(const [emblem,next,kind] of [[300241,458,'spfStage'],[300242,457,'defStage']]){const t=cfg([10001],[10001],0,42,[emblem],next);t.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(pet(t).pid,102);assert.equal(pet(t)[kind],1);const wrong=cfg([10001],[10001],0,42,[emblem],next===458?457:458);wrong.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(pet(wrong)[kind],0);}
console.log('✓ 朋友/伙伴纹章仅指定下只精灵生效');
