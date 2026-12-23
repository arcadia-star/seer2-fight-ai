import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
await initFightWasm(fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url)));
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
const f=(hook,target,code)=>({hook,args:{target},code});
const feature=(id,effects)=>({key:'feature:'+id,name:'fixture'+id,tips:'',effects});
const fx=structuredClone(demo);
// onBeforeFaint can see the actual source and consume a one-shot mark; first positive
// rescue request wins. A terminal onFaint should not fire for the rescued target.
fx.features.push(feature(99001,[
 f('onBeforeFaint','self','if(self.hasBuff(buff:03666)&&eventFaint.targetPid==self.pid&&eventFaint.sourcePid==oppo.pid&&eventFaint.skillId==skill:10001&&eventFaint.channel==attack&&eventFaint.hpBefore==1&&eventFaint.hpLoss==1){self.removeBuff(buff:03666);eventFaint.reviveHp=20;}'),
 f('onFaint','self','if(eventFaint.targetPid==self.pid){oppo.defStage-=1;}'),
]));
fx.features.push(feature(99002,[f('onFaint','oppo','if(eventFaint.sourcePid==self.pid&&eventFaint.targetPid==oppo.pid&&oppo.alive==0){self.atkStage+=1;}')]));
fx.features.push(feature(99003,[f('onFaint','self','if(eventFaint.sourcePid==oppo.pid){oppo.hp-=oppo.hp;}')]));
fx.features.push(feature(99004,[f('onBeforeFaint','self','eventFaint.reviveHp=1;'),f('onFaint','self','oppo.spdStage-=1;')]));
fx.features.push(feature(99005,[f('onFaint','self','eventFaint.reviveHp=100;self.alive=1;arena.end=2;')]));
fx.features.push(feature(99007,[{hook:'onDamageAttr',args:{target:'self',direction:'taken',channel:'attack',stage:'shield'},code:'reflectHurt(100);'}]));
fx.features.push(feature(99006,[f('onFaint','oppo','if(eventFaint.channel=="direct"&&eventFaint.skillId==skill:10103){self.spkStage+=1;}')]));
fx.skills.find(s=>s.key==='skill:10001').effects.push(f('onFaint','this','if(eventFaint.sourcePid==self.pid&&eventFaint.skillId==skill:10001&&eventFaint.targetPid==oppo.pid){self.anger+=7;}'));
fx.skills.find(s=>s.key==='skill:10103').effects.push({hook:'onSkillDefault',args:{target:'this',when:'any'},code:'oppo.hp-=oppo.hp;'});
const {configStore:store,compiled}=loadWasmWorkspace(fx,stat);
function match(a,b,{bench=false}={}){
 return new BattleEngine({configStore:store,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001,10103],featureId:a,emblems:[]}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],featureId:b,emblems:[]},...(bench?[{monsterId:3,level:100,skillIds:[10001],featureId:0,emblems:[]}]:[])]}});
}
let e=match(99002,99001);let l=e.getActivePet(1),r=e.getActivePet(2);
e.debugSetHp(r.pid,1);e.debugAttachBuff(r.pid,3666,{round:1});
e.debugAttachBuff(l.pid,3666,{round:1});e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.equal(e.getActivePet(2).alive,1);assert.equal(e.getActivePet(2).hp,20);
assert.equal(e.getActivePet(1).atkStage,0);assert.equal(e.getActivePet(1).defStage,0);
assert.ok(!e.getViewState().teams[1].active.buffs.some(b=>b.id===3666));
e.debugSetHp(r.pid,1);e.debugAttachBuff(l.pid,3666,{round:1});e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.equal(e.getActivePet(2).alive,0);assert.equal(e.getActivePet(1).atkStage,1);assert.equal(e.getActivePet(1).defStage,-1);
assert.equal(e.arena.end,1);
console.log('✓ 致死前一次保命、真实阵亡仅一次、末只击败副作用先于判胜');
e=match(99002,99001,{bench:true});r=e.getActivePet(2);l=e.getActivePet(1);
e.debugSetHp(r.pid,1);e.debugAttachBuff(l.pid,3666,{round:1});e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.equal(e.arena.end,0);assert.equal(e.getActivePet(1).atkStage,1);assert.equal(e.phase,'waiting_faint_switch');
console.log('✓ 非末只阵亡正常等待补位');
e=match(0,99003);r=e.getActivePet(2);l=e.getActivePet(1);e.debugSetHp(r.pid,1);e.debugSetHp(l.pid,1);e.debugAttachBuff(l.pid,3666,{round:1});
e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});assert.equal(e.getActivePet(1).alive,0);assert.equal(e.getActivePet(2).alive,0);assert.equal(e.arena.end,3);
console.log('✓ 嵌套阵亡同一事务判平局');
// Faint after hook cannot revive by writing the request in the wrong phase.
e=match(99002,99005);r=e.getActivePet(2);l=e.getActivePet(1);e.debugSetHp(r.pid,1);e.debugAttachBuff(l.pid,3666,{round:1});e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.equal(e.getActivePet(2).alive,0);assert.equal(e.arena.end,1);
e=match(99006,0);r=e.getActivePet(2);l=e.getActivePet(1);e.debugSetAnger(l.pid,100);e.submitRoundActions({type:'skill',skillId:10103},{type:'pass'});
assert.equal(e.getActivePet(2).alive,0);assert.equal(e.getActivePet(1).spkStage,1);assert.equal(e.arena.end,1);
console.log('✓ onFaint 不可请求复活，直接HP损失真实来源技能可识别');
// Queued reflection is part of the same damage transaction, even if primary
// damage killed the last target and normally would have ended the battle.
e=match(0,99007);r=e.getActivePet(2);l=e.getActivePet(1);
e.debugSetHp(l.pid,1);e.debugSetHp(r.pid,1);e.debugAttachBuff(l.pid,3666,{round:1});
e.submitRoundActions({type:'skill',skillId:10001},{type:'pass'});
assert.equal(e.getActivePet(1).alive,0);assert.equal(e.getActivePet(2).alive,0);assert.equal(e.arena.end,3);
console.log('✓ 末只攻击伤害与已排队反伤同事务结算，双方阵亡判平局');
const actual=loadWasmWorkspace(demo,stat);
function actualMatch(skillId,featureId=0,emblem=0){
 return new BattleEngine({configStore:actual.configStore,compiled:actual.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[skillId],featureId,emblems:[]}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],featureId:0,emblems:emblem?[emblem]:[]}]}});
}
e=actualMatch(12050,1199);r=e.getActivePet(2);l=e.getActivePet(1);
e.debugSetHp(l.pid,100);e.debugSetHp(r.pid,1);e.debugSetAnger(l.pid,100);e.debugAttachBuff(l.pid,3666,{round:1});e.submitRoundActions({type:'skill',skillId:12050},{type:'pass'});
assert.equal(e.arena.end,1);assert.equal(e.getActivePet(1).hp,100+Math.floor(l.mhp/4)+Math.floor(l.mhp*17/100));
e=actualMatch(13009,0,300169);r=e.getActivePet(2);l=e.getActivePet(1);
e.debugSetHp(r.pid,1);e.debugSetAnger(l.pid,100);e.submitRoundActions({type:'skill',skillId:13009},{type:'pass'});
assert.equal(e.arena.end,1);assert.ok(e.getViewState().teams[0].active.buffs.some(b=>b.id===3666));
assert.equal(['atkStage','defStage','spdStage','spkStage','spfStage'].reduce((sum,f)=>sum+e.getActivePet(1)[f],0),-1);
console.log('✓ 实际新映射：末只追杀叠加奥黛丽复原，捕获沙魄与刻死纹章仍触发');
// Actual 5% rescue is conditional, not guaranteed, and exactly 60 HP on success.
let saved=0,fallen=0;
for(let seed=1;seed<=100&&(saved===0||fallen===0);seed++){
 const t=new BattleEngine({configStore:actual.configStore,compiled:actual.compiled,seed,leftTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],featureId:1219,emblems:[]}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],featureId:0,emblems:[]}]}});
 const p=t.getActivePet(1);t.debugSetHp(p.pid,1);t.dealHurt(t.getActivePet(2),p,99999,'pure');
 if(t.getActivePet(1).alive){assert.equal(t.getActivePet(1).hp,60);saved++;}else fallen++;
}
assert.ok(saved&&fallen,'5% rescue must have both outcomes across seeds');
e=actualMatch(12053);l=e.getActivePet(1);e.debugSetAnger(l.pid,40);e.submitRoundActions({type:'skill',skillId:12053},{type:'pass'});assert.equal(e.getActivePet(1).anger,70,'no kill: cost 20, successful attack 15, no-kill 20, round 15');
e=actualMatch(12053);l=e.getActivePet(1);r=e.getActivePet(2);e.debugSetAnger(l.pid,40);e.debugSetHp(r.pid,1);e.submitRoundActions({type:'skill',skillId:12053},{type:'pass'});assert.equal(e.arena.end,1);assert.equal(e.getActivePet(1).anger,20,'last kill is not a failed kill');
console.log('✓ 实际致死5%保60有成败分支，狂怒追杀未击败回怒且击败不误触发');
