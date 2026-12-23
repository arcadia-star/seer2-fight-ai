import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
await initFightWasm(fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url)));
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
const source=stat.skills.find(x=>x.id===10001),ultimate=stat.skills.find(x=>x.id===10030);
assert.ok(source&&ultimate);
function fixture(rate1,rate2,hasEmblem){
 const cfg=structuredClone(stat);
 const defender=cfg.monsters.find(m=>m.id===6); defender.type1=3; defender.type2=4;
 for(const type of new Set([source.type1,ultimate.type1])){
  cfg.typeRates=cfg.typeRates.filter(r=>r.atkType!==type||![3,4].includes(r.defType));
  cfg.typeRates.push({atkType:type,defType:3,rate:rate1},{atkType:type,defType:4,rate:rate2});
 }
 const {configStore,compiled}=loadWasmWorkspace(demo,cfg);
 const e=new BattleEngine({configStore,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001,10030],featureId:0,emblems:hasEmblem?[300088]:[]}]},rightTeam:{pets:[{monsterId:6,level:100,skillIds:[10001],featureId:0,emblems:[]}]}});
 e.debugSetAnger(e.getActivePet(1).pid,100);
 return e;
}
const skill=(e,id)=>e.getViewState().teams[0].active.skills.find(s=>s.id===id);
let e=fixture(75,125,false);
assert.equal(skill(e,10001).attrs.typeRate.exactValue,93.75);
assert.equal(skill(e,10030).attrs.typeRate.exactValue,93.75);
assert.equal(skill(e,10001).damagePreview.attack.typeRate,93.75);
e=fixture(75,125,true);
assert.equal(skill(e,10001).attrs.typeRate.exactValue,93.75,'normal skill unaffected');
assert.equal(skill(e,10030).attrs.typeRate.exactValue,100,'ultimate weak dual type floor');
e=fixture(200,125,true);assert.equal(skill(e,10030).attrs.typeRate.exactValue,250,'super-effective multiplier not reduced');
for(const flag of [false,true]){
 e=fixture(0,125,flag);
 const s=skill(e,10030);assert.equal(s.attrs.typeRate.exactValue,flag?100:0);
 const before=e.getActivePet(2).hp; e.debugAttachBuff(e.getActivePet(1).pid,3666,{round:1});
 e.submitRoundActions({type:'skill',skillId:10030},{type:'pass'});
 const loss=before-e.getActivePet(2).hp;
 if(flag)assert.ok(loss>0,'0 immunity actually lifted');else assert.equal(loss,0,'immune baseline really deals no damage');
}
console.log('✓ 克制倍率精确保留93.75%，普通技能不受影响，必杀下限100%不降低高克制倍率，并实际解除0免疫');
