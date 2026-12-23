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

let e=make([11693,11906,12125,12177]);
cast(e,11693);assert.ok(has(e,3116));
let pid=e.getActivePet(1).pid;
e.debugAttachBuff(pid,1003,{round:2});assert.ok(!has(e,1003));
for(let i=0;i<3;i++)pass(e);
assert.ok(has(e,3116));pass(e);assert.ok(!has(e,3116));
e.debugAttachBuff(pid,1003,{round:2});assert.ok(has(e,1003));
cast(e,11906);assert.ok(!has(e,1003)&&has(e,3116));
cast(e,12125);assert.ok(has(e,3031));
console.log('✓ 实际5回合不良免疫及清除不良，弱化免疫授予');
const cases=[[12201,35],[12898,30],[13110,25],[12202,45],[12279,50],[11708,50],[12206,55],[12207,65]];
for(const [id,cost] of cases){
 e=make([id]);pid=e.getActivePet(1).pid;e.debugSetHp(pid,1000);
 const before=e.getActivePet(1).hp;
 for(let i=0;i<3;i++)skill(e,id);assert.equal(e.getActivePet(1).hp,before,'preview no charge');
 cast(e,id);assert.equal(e.getActivePet(1).hp,before-cost,'actual cost once '+id);
 e.debugSetHp(pid,cost);cast(e,id);assert.equal(e.getActivePet(1).hp,cost,'insufficient safe '+id);
}
console.log('✓ 8个生命代价技能：预览无扣血、实际仅扣一次、资金不足不自杀');
e=make([13011]);pid=e.getActivePet(1).pid;e.debugSetHp(pid,1000);cast(e,13011);assert.equal(e.getActivePet(1).hp,1);
console.log('✓ 降至1点体力且威力计算先扣血');
e=new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:6,level:100,mhp:10000,hp:1,skillIds:[10030],featureId:1098}]},rightTeam:{pets:[{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:[10001],featureId:0}]}});
pid=e.getActivePet(1).pid;e.debugSetHp(pid,1);e.debugSetAnger(pid,100);
e.debugAttachBuff(e.getActivePet(2).pid,3666,{round:1});
e.submitRoundActions({type:'skill',skillId:10030},{type:'skill',skillId:10001});
assert.equal(e.getActivePet(1).alive,1);assert.equal(e.getActivePet(1).hp,2500);assert.ok(!has(e,3198));
e.debugSetHp(pid,1);e.dealHurt(e.getActivePet(2),e.getActivePet(1),100,'pure');assert.equal(e.getActivePet(1).alive,0);
console.log('✓ 必杀后的同回合真阵亡拦截、回复1/4、消耗后不再复活');
e=make([10001],1147);pid=e.getActivePet(1).pid;e.debugSetHp(pid,1300);e.debugAttachBuff(pid,1003,{round:2});assert.ok(!has(e,1003));
e.dealHurt(e.getActivePet(2),e.getActivePet(1),1,'pure');assert.equal(e.getActivePet(1).hp,2599,'strict HP less than 13% then 13% heal');
console.log('✓ 目灵实际免疫不良、受伤跌破13%即恢复13%');
const en=make([13011],0,42,[300182]);const without=make([13011]);for(const m of [en,without]){m.debugSetHp(m.getActivePet(1).pid,1000);m.debugSetAnger(m.getActivePet(1).pid,25);m.debugAttachBuff(m.getActivePet(1).pid,3666,{round:1});m.submitRoundActions({type:'skill',skillId:13011},{type:'pass'});}
assert.equal(en.getActivePet(1).anger-without.getActivePet(1).anger,30);
console.log('✓ 1HP实际状态变更触发纹章30怒，不依赖模拟');
e=new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:6,level:100,mhp:10000,hp:10000,skillIds:[10001,10030],featureId:1085,emblems:[300085]}]},rightTeam:{pets:[{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:[10007],featureId:0}]}});
pid=e.getActivePet(1).pid;e.debugSetAnger(pid,90);pass(e);assert.ok(has(e,3251));assert.equal(e.getActivePet(1).anger,100);
e.debugSetAnger(e.getActivePet(2).pid,100);e.debugAttachBuff(e.getActivePet(2).pid,3666,{round:1});
e.submitRoundActions({type:'skill',skillId:10001},{type:'skill',skillId:10007});assert.equal(e.getActivePet(1).anger,100);assert.ok(has(e,3251));
e.submitRoundActions({type:'skill',skillId:10030},{type:'pass'});assert.ok(!has(e,3251));assert.ok(e.getActivePet(1).anger<100);
e.debugSetAnger(pid,90);pass(e);assert.ok(has(e,3251));let enemy=e.getActivePet(2);const beforeEnemy=enemy.hp;
e.debugSetHp(pid,1);e.dealHurt(enemy,e.getActivePet(1),100,'pure');assert.equal(e.getActivePet(1).alive,0);assert.equal(e.getActivePet(2).hp,beforeEnemy-100);
console.log('✓ 过载真实满怒授予、普攻免怒和受敌减怒锁定、必杀实际消耗、阵亡纹章100固伤');
e=new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[300137]},{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0},{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0}]}});
assert.ok(has(e,3408));pid=e.getActivePet(1).pid;e.debugSetHp(pid,5000);pass(e);assert.equal(e.getActivePet(1).hp,5000);
e.debugSetHp(pid,4999);pass(e);assert.equal(e.getActivePet(1).hp,5899);
e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.ok(has(e,3408));assert.ok(!e.getViewState().teams[0].pets.find(p=>p.pid===101).buffs.some(b=>b.id===3408));
e.debugSetHp(102,1);e.dealHurt(e.getActivePet(2),e.getActivePet(1),100,'pure');e._checkFaintReplacements();e.submitFaintSwitch(1,103);assert.ok(has(e,3408),'faint replacement inherits');
console.log('✓ 复苏领域严格50%以下每回合9%恢复、主动换宠及阵亡补位继承，不复制');
e=make([11775,11776,11778,11781,11784,11782],1136);
cast(e,11775);assert.ok(has(e,3382));pass(e);assert.ok(has(e,3383)&&!has(e,3382));
assert.equal(skill(e,11778).attrs.power.value,120);pass(e);pass(e);assert.ok(has(e,3384)&&!has(e,3383));
pid=e.getActivePet(1).pid;e.debugSetHp(pid,1000);cast(e,11781);assert.ok(has(e,3383));assert.equal(e.getActivePet(1).hp,3500);
cast(e,11784);assert.ok(has(e,3384));assert.equal(skill(e,11776).attrs.ignoreShield.value,1);
console.log('✓ 冰妖两回合升级、唯一等级、3级召唤、退化治疗与实际无视盾');
for(const [feat,emb,id] of [[1197,300197,3565],[1206,300206,3612]]){
 e=make([10001],feat,42,[emb]);assert.ok(has(e,id));pid=e.getActivePet(1).pid;
 e.debugSetHp(pid,9998);e.debugSetHp(e.getActivePet(2).pid,9997);
 for(let i=0;i<20;i++)pass(e);
 const b=e.getViewState().teams[0].active.buffs.find(b=>b.id===id);
 assert.equal(b.value,100,'point accumulation cap '+id);
}
console.log('✓ 沙暴/煞影按双方/对手体力尾数积累且真实100点上限');
e=new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[11401,11402,11413],featureId:1112}]},rightTeam:{pets:[{monsterId:6,level:100,mhp:10000,hp:10000,skillIds:[10030],featureId:0}]}});
cast(e,11401);assert.ok(has(e,3275,2));let rp=e.getActivePet(2).pid;e.debugSetAnger(rp,100);e.debugAttachBuff(rp,3666,{round:1});
e.submitRoundActions({type:'pass'},{type:'skill',skillId:10030});assert.ok(has(e,3276,2)&&!has(e,3275,2));assert.equal(skill(e,11402).attrs.combo.value,4);
console.log('✓ 坏蛋否真实造成>99即变坏蛋，模式互斥，连击4段');
e=make([10011,10001],1118);assert.ok(has(e,3294));cast(e,10001);assert.ok(has(e,3294));cast(e,10011);assert.ok(has(e,3294));cast(e,10011);assert.ok(!has(e,3294));
console.log('✓ 先天风速真实只在两次特攻使用后消失');
const iv={hp:10,atk:20,def:30,spk:40,spf:50,spd:60};
const ivMatch=feat=>new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:feat,iv}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0}]}});
let ivA=ivMatch(1088),ivB=ivMatch(0);cast(ivA,10001);cast(ivB,10001);
assert.equal(ivB.getActivePet(2).hp-ivA.getActivePet(2).hp,10,'sum IV 210 * 5% truncation');
console.log('✓ 米咔真实六项非等值资质总和210及5%固定伤害');
const plainDemo=structuredClone(demo);for(const id of [12202,11708,13011])plainDemo.skills.find(x=>x.key==='skill:'+id).effects=[];
const plainStat=structuredClone(stat);plainStat.skills.find(x=>x.id===13011).power+=514;
const plainW=loadWasmWorkspace(plainDemo,plainStat);
for(const [id,extra] of [[12202,60],[11708,75],[13011,0]]){
 const opts={seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:1000,skillIds:[id],featureId:0}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],featureId:0}]}};
 const a=new BattleEngine({...structuredClone(opts),configStore:w.configStore,compiled:w.compiled});
 const b=new BattleEngine({...structuredClone(opts),configStore:plainW.configStore,compiled:plainW.compiled});
 cast(a,id);cast(b,id);assert.equal(b.getActivePet(2).hp-a.getActivePet(2).hp,extra,'actual damage modifier, same seed '+id);
}
console.log('✓ 对照验证生命代价确实增加60攻击伤害、75固伤，以及降至1的514威力上限');
