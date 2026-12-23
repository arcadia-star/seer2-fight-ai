import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
await initFightWasm(fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url)));
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
const cfg=structuredClone(stat);const s=cfg.skills.find(x=>x.id===12121);s.accuracy=0;s.critical=0;
const w=loadWasmWorkspace(demo,cfg);
function make(seed=42,featureId=0){
 return new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed,leftTeam:{pets:[{monsterId:3,level:30,skillIds:[12121,10191,10081],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:3000,hp:3000,skillIds:[10001],featureId,emblems:[]}]}});
}
const shadow=e=>e.getViewState().teams[0].active.buffs.find(b=>b.id===3457)?.count||0;
const cast=(e,id)=>{e.debugSetAnger(e.getActivePet(1).pid,100);e.submitRoundActions({type:'skill',skillId:id},{type:'pass'});};
let e=make();const l=e.getActivePet(1),r=e.getActivePet(2);
e.debugAttachBuff(l.pid,3457,{count:6});
for(let i=0;i<3;i++)assert.equal(shadow(e),6,'preview must not pay');
const initial=r.hp;cast(e,12121);
const loss=initial-e.getActivePet(2).hp;
assert.ok(loss>0,'shared sure hit overrides actual zero accuracy');
assert.equal(shadow(e),0,'exact six consumed once');
const after=e.getActivePet(2).hp;cast(e,12121);assert.equal(e.getActivePet(2).hp,after,'next action has no old cached cost');
e.debugAttachBuff(l.pid,3457,{count:5});cast(e,12121);assert.equal(shadow(e),5);assert.equal(e.getActivePet(2).hp,after,'insufficient cost yields neither effect');
e.debugAttachBuff(l.pid,3457,{count:1});cast(e,12121);assert.ok(e.getActivePet(2).hp<after);assert.equal(shadow(e),0);
e=make();e.debugAttachBuff(e.getActivePet(1).pid,3457,{count:6});e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(shadow(e),6,'pass never consumes');
e.debugAttachBuff(e.getActivePet(1).pid,5,{round:1});cast(e,12121);assert.equal(shadow(e),6,'blocked actual skill never consumes');
const standard=structuredClone(stat);standard.skills.find(x=>x.id===12121).critical=0;standard.skills.find(x=>x.id===12121).accuracy=100;
const ws=loadWasmWorkspace(demo,standard);
function damage(count){
 const e=new BattleEngine({configStore:ws.configStore,compiled:ws.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,skillIds:[12121],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:3000,hp:3000,skillIds:[10001],featureId:0,emblems:[]}]}});
 if(count)e.debugAttachBuff(e.getActivePet(1).pid,3457,{count});
 const before=e.getActivePet(2).hp;cast(e,12121);return before-e.getActivePet(2).hp;
}
assert.ok(damage(6)>damage(0)*3.5,'power multiplier shares the earlier paid accuracy cost');
console.log('✓ 影魔的逆袭六层共享扣除：真实必中、四倍威力、预览/空过不扣、不足不扣、后续独立');
e=make(42,1229);
const pid=e.getActivePet(2).pid,mhp=e.getActivePet(2).mhp;
e.debugSetHp(pid,100);
cast(e,10191);assert.equal(e.getActivePet(2).hp,100+Math.floor(mhp/4));
cast(e,10191);assert.equal(e.getActivePet(2).hp,100+Math.floor(mhp/4),'same rain no repeated heal');
cast(e,10081);assert.equal(e.getActivePet(2).hp,100+Math.floor(mhp/4),'sun does not heal');
cast(e,10191);assert.equal(e.getActivePet(2).hp,100+2*Math.floor(mhp/4),'rain transition again heals');
console.log('✓ 实际天气切换：雨天恢复25%，同天气不重复、其他天气不恢复、转晴再降雨再次触发');
const m=loadWasmWorkspace(demo,stat);
function marks(){
 return new BattleEngine({configStore:m.configStore,compiled:m.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,skillIds:[12085,12108,12113,12802],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:3000,hp:3000,skillIds:[10001],featureId:0,emblems:[]}]}});
}
e=marks();let a=e.getActivePet(1),b=e.getActivePet(2);const baseSpeed=e.inspectPetAttrs(a.pid).spd.value;
cast(e,12085);assert.equal(e.inspectPetAttrs(a.pid).spd.value,baseSpeed+35,'source says +35 for one full next round');
e.submitRoundActions({type:'pass'},{type:'pass'});assert.equal(e.inspectPetAttrs(a.pid).spd.value,baseSpeed,'speed expires after a single sorting round');
const enemySpd=e.inspectPetAttrs(b.pid).spd.value;
e.debugAttachBuff(a.pid,3666,{round:1});cast(e,12108);
assert.equal(shadow(e),1);assert.equal(e.inspectPetAttrs(b.pid).spd.value,enemySpd-20);
b.atkStage=2;
e.debugAttachBuff(a.pid,3666,{round:1});cast(e,12113);
assert.equal(shadow(e),0);assert.equal(e.getActivePet(1).atkStage,2);
assert.equal(e.getActivePet(2).atkStage,2,'copy rather than steal boost');
assert.ok(!e.getViewState().teams[1].active.buffs.some(b=>b.id===3458));
cast(e,12802);assert.equal(e.getActivePet(2).atkStage,1);assert.equal(e.getActivePet(2).spkStage,-1);
assert.ok(!e.getViewState().teams[1].active.buffs.some(b=>b.id===3618),'one-time start effect removed');
console.log('✓ 提速、无影在下一完整排序回合准确生效并到期，影子模仿复制唯一强化并消费，奴役次回合单次双攻降低');
