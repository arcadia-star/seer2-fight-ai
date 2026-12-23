import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm,loadWasmWorkspace,BattleEngine } from '../src/wasm-engine.js';
await initFightWasm(fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url)));
const d=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8')),s=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
const w=loadWasmWorkspace(d,s);
const make=(potential,iv={hp:11,atk:32,def:45,spk:60,spf:88,spd:120},featureId=1243,emblems=[300243])=>new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:493,level:100,mhp:10000,hp:4000,iv,...(potential===undefined?{}:{potential}),featureId,emblems,skillIds:[10001,13355]}]},rightTeam:{pets:[{monsterId:3,level:100,mhp:10000,hp:10000,featureId:0,emblems:[],skillIds:[10001]}]}});
const pass=e=>e.submitRoundActions({type:'pass'},{type:'pass'});
const pet=e=>e.getActivePet(1);
const skill=(e,id)=>e.getViewState().teams[0].active.skills.find(x=>x.id===id);
// Prior compatible defaults: no legacy field means exactly zero; modern IV remain independent.
const base=make(undefined),q=make(20),changed=make(20,{hp:120,atk:120,def:120,spk:120,spf:120,spd:120});
assert.equal(pet(q).anger-pet(base).anger,10);
assert.equal(pet(changed).anger,pet(q).anger);
for(const e of [base,q,changed])pass(e);
assert.equal(pet(base).hp,4000);assert.equal(pet(q).hp,4020);assert.equal(pet(changed).hp,4020);
assert.equal(pet(q).anger-pet(base).anger,20);
assert.notEqual(q.getViewState().teams[0].active.stats.atk.value,changed.getViewState().teams[0].active.stats.atk.value);
const replay=q.exportReplay(),oldReplay=base.exportReplay();
assert.equal(replay.leftTeam.pets[0].potential,20);
assert.ok(!Object.hasOwn(oldReplay.leftTeam.pets[0],'potential'));
for(const [r,e] of [[replay,q],[oldReplay,base]]){
 const revived=BattleEngine.fromReplay({configStore:w.configStore,compiled:w.compiled,replay:r});
 assert.deepEqual(revived.getViewState(),e.getViewState());
}
const explicitLegacy=structuredClone(oldReplay);explicitLegacy.leftTeam.pets[0].potential=0;
assert.deepEqual(BattleEngine.fromReplay({configStore:w.configStore,compiled:w.compiled,replay:explicitLegacy}).getViewState(),base.getViewState());
for(const [input,expected] of [[-50,0],[0,0],[31,31],[100,31]]){const e=make(input);pass(e);assert.equal(pet(e).hp,4000+expected);}
console.log('✓ 旧个体值独立于六资质，缺值按0、边界0–31、旧新录像确定性重放');
// Test real ultimate skill, clear status and stage, heal 4 times legacy potential.
for(const p of [0,17,31]){
 const e=make(p,{hp:120,atk:120,def:120,spk:120,spf:120,spd:120},0,[]);
 e.debugSetAnger(pet(e).pid,100);e.debugAttachBuff(pet(e).pid,1003,{round:3});pet(e).atkStage=-2;
 e.submitRoundActions({type:'skill',skillId:13355},{type:'pass'});
 assert.equal(pet(e).hp,4000+p*4);assert.equal(pet(e).atkStage,0);
 assert.ok(!e.getViewState().teams[0].active.buffs.some(x=>x.id===1003));
}
console.log('✓ 璀璨天星解除自身弱化、不良且恢复旧个体值4倍');
