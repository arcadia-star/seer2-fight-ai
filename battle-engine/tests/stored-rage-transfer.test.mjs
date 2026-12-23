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
let e=make([10020,12438],1149);
e.debugSetAnger(pet(e).pid,90);pass(e);assert.equal(pet(e).anger,100);assert.equal(mark(e,3517).value,20);
pass(e);assert.equal(mark(e,3517).value,50);pass(e);pass(e);assert.equal(mark(e,3517).value,100);
e.submitRoundActions({type:'skill',skillId:10020},{type:'pass'});assert.equal(pet(e).anger,100);assert.equal(mark(e,3517).value,100);
function cfg(ids,feat=0,other=[10001],seed=42){return new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:ids,featureId:feat,emblems:[]},{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:other,featureId:0,emblems:[]}]}});}
e=cfg([10020],1149);e.debugSetAnger(pet(e).pid,90);pass(e);assert.equal(mark(e,3517).value,20);e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(pet(e).pid,102);assert.equal(pet(e).anger,25);e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});assert.equal(pet(e).pid,101);assert.equal(pet(e).anger,40);assert.equal(mark(e,3517),undefined);
const no=make([12438],1149),yes=make([12438],1149);for(const x of [no,yes]){x.debugSetAnger(pet(x).pid,100);x.debugAttachBuff(pet(x).pid,3666,{round:1});}yes.debugAttachBuff(pet(yes).pid,3517,{round:1,value:60});for(const x of [no,yes])x.submitRoundActions({type:'skill',skillId:12438},{type:'pass'});assert.equal(pet(no,2).hp-pet(yes,2).hp,60);assert.equal(mark(yes,3517),undefined);assert.equal(pet(yes).anger,pet(no).anger);
e=cfg([13097]);e.debugSetHp(pet(e).pid,1000);cast(e,13097);assert.equal(pet(e).hp,3500);assert.ok(mark(e,3688));pass(e);assert.ok(mark(e,3688));e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(pet(e).pid,102);assert.equal(mark(e,3235),undefined);e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});assert.equal(mark(e,3688),undefined);
e=make([11789,11799,11798],1137,42,[300147]);cast(e,11789);assert.equal(mark(e,3387).count,4);cast(e,11789);assert.equal(mark(e,3387).count,8);cast(e,11789);assert.ok(mark(e,3388));assert.equal(mark(e,3387).count,1);
const a=e.getViewState().teams[0].active.skills.find(s=>s.id===11789).attrs;assert.equal(a.anger.value,0);assert.equal(a.priority.value,1);assert.ok(a.typeRate.value>=100);assert.equal(e.getViewState().teams[0].active.stats.evasionRate.value,100);
cast(e,11789);assert.ok(!mark(e,3388));assert.equal(mark(e,3387).count,1);cast(e,11789);assert.equal(mark(e,3387).count,5);
const base=make([11798]),boosted=make([11798]);for(const x of [base,boosted]){x.debugSetAnger(pet(x).pid,100);x.debugAttachBuff(pet(x).pid,3666,{round:1});}boosted.debugAttachBuff(pet(boosted).pid,3387,{round:1,count:5});for(const x of [base,boosted])x.submitRoundActions({type:'skill',skillId:11798},{type:'pass'});assert.equal(pet(base,2).hp-pet(boosted,2).hp,50);assert.equal(mark(boosted,3387),undefined);
e=make([11195,11206],1102);cast(e,11206);assert.equal(mark(e,3212,2).count,10);cast(e,11206);assert.equal(mark(e,3212,2).count,20);cast(e,11195);assert.ok(mark(e,3010,2));assert.equal(mark(e,3212,2),undefined);cast(e,11206);assert.equal(mark(e,3212,2).count,10);
e=make([13105]);cast(e,13105);assert.ok(mark(e,3679));const lh=pet(e).hp,rh=pet(e,2).hp;e.dealHurt(pet(e,2),pet(e),200,'attack');assert.equal(pet(e).hp,lh-130);assert.equal(pet(e,2).hp,rh-70);cast(e,13105);assert.ok(!mark(e,3679));
let low=0,high=0;for(let seed=1;seed<=12;seed++){const m=make([11796],0,seed);const before=m.getViewState().rngCalls;for(let i=0;i<3;i++)m.getViewState();assert.equal(m.getViewState().rngCalls,before);cast(m,11796);const amount=mark(m,3387).count;assert.ok(amount===1||amount===2);if(amount===1)low++;else high++;}assert.ok(low&&high);
for(let seed=1;seed<=10;seed++){const m=make([11797],0,seed,[300147]);cast(m,11797);assert.equal(pet(m).defStage,1);assert.equal(pet(m).spfStage,mark(m,3387).count===3?1:0);}
e=cfg([11841],0,[11209]);e.debugSetAnger(pet(e,2).pid,100);e.submitRoundActions({type:'pass'},{type:'skill',skillId:11209});assert.equal(pet(e).atkStage,-1);e.debugAttachBuff(pet(e).pid,1003,{round:3});cast(e,11841);assert.equal(pet(e).atkStage,0);assert.equal(pet(e,2).atkStage,-1);assert.ok(mark(e,1003));assert.ok(mark(e,1003,2));
e=make([12217,13018]);e.debugSetHp(pet(e).pid,2000);cast(e,12217);assert.ok(mark(e,4,2));e=make([13018]);const cost=stat.skills.find(s=>s.id===13018).anger;cast(e,13018,cost+16);assert.ok(mark(e,1005,2));
e=make([12200],1148);e.debugSetHp(pet(e).pid,1000);cast(e,12200);assert.equal(mark(e,3468).point,1000);assert.equal(pet(e).hp,1000);e.dealHurt(pet(e,2),pet(e),400,'attack');assert.equal(mark(e,3468).point,600);assert.equal(pet(e).hp,1000);e.debugSetAnger(pet(e).pid,0);e.dealHurt(pet(e,2),pet(e),600,'attack');assert.equal(mark(e,3468),undefined);assert.equal(pet(e).hp,1);assert.equal(pet(e).anger,100);e=make([12200]);e.debugSetHp(pet(e).pid,1000);cast(e,12200);cast(e,12200);assert.ok(!mark(e,3468));assert.equal(pet(e).hp,1);e=make([12200]);e.debugSetHp(pet(e).pid,1000);cast(e,12200);e.dealHurt(pet(e,2),pet(e),1100,'attack');assert.equal(pet(e).alive,0);assert.ok(pet(e).hp<=0);
console.log('✓ 储怒、转场、幽灵、钉拳、空步、血衣、体力/怒气谓词及不良共享真实回归');
