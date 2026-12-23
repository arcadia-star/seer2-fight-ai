import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
await initFightWasm(fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url)));
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
function fixture(seed,modified,criticalRate,forcedIndex=false){
 const project=structuredClone(demo),cfg=structuredClone(stat);
 const s=cfg.skills.find(x=>x.id===12062); s.combo=3; s.power=60; s.accuracy=100; s.anger=0; s.critical=criticalRate;
 const effect=project.skills.find(x=>x.key==='skill:12062');
 if(!modified)effect.effects=[{effect:'no_battle_effect',args:{}}];
 if(forcedIndex)project.skillEffects.find(x=>x.key==='cfg500_noncrit_move_power').blocks[0].code='if(eventMove.index==2 && eventMove.critical==0){eventMove.power += $N;}';
 const {configStore,compiled}=loadWasmWorkspace(project,cfg);
 const e=new BattleEngine({configStore,compiled,seed,leftTeam:{pets:[{monsterId:3,level:30,skillIds:[12062],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:3000,hp:3000,skillIds:[10001],featureId:0,emblems:[]}]}});
 e.debugSetAnger(e.getActivePet(1).pid,100);
 const p=e.getViewState().teams[0].active.skills.find(x=>x.id===12062).damagePreview.attack;
 const before=e.getActivePet(2).hp;
 e.submitRoundActions({type:'skill',skillId:12062},{type:'pass'});
 return {p, loss:before-e.getActivePet(2).hp};
}
let base=fixture(42,false,0),all=fixture(42,true,0),one=fixture(42,true,0,true);
assert.ok(all.loss>one.loss&&one.loss>base.loss, JSON.stringify({base,all,one}));
assert.ok(all.p.min>one.p.min&&one.p.min>base.p.min);
base=fixture(42,false,100);all=fixture(42,true,100);
assert.equal(all.loss,base.loss,'critical segments do not gain power');
assert.equal(all.p.critMin,base.p.critMin);
assert.equal(all.p.critMax,base.p.critMax);
let mixed=0;for(let seed=1;seed<30;seed++){
 const plain=fixture(seed,false,50),boost=fixture(seed,true,50);
 if(boost.loss>plain.loss)mixed++;
}
assert.ok(mixed>0&&mixed<29,'mixed crit rolls exercise some eligible and all critical attacks');
console.log('✓ 按实际连击段暴击判定调整威力，预览同步，段号测试，必暴不加成，多随机种子');
