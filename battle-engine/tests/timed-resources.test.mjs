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
const loss=(e,cat=1,amount=200)=>{const before=pet(e).hp;e.dealHurt(pet(e,2),pet(e),amount,'attack',{category:cat});return before-pet(e).hp;};
let e=cfg([11315]);e.debugAttachBuff(pet(e,2).pid,3235,{round:1,value:100});cast(e,11315,100,false);assert.ok(mark(e,3253));assert.equal(e.getViewState().turnRecords[0].hit,0);assert.equal(mark(e,3253).round,1);assert.equal(loss(e,1),70);assert.equal(loss(e,2),200);pass(e);assert.equal(mark(e,3253),undefined);assert.equal(loss(e,1),200);
e=cfg([11317]);cast(e,11317);assert.ok(mark(e,3253)&&mark(e,3044));assert.equal(mark(e,3253).round,2);assert.equal(mark(e,3044).round,2);assert.equal(loss(e),100);e.debugAttachBuff(pet(e).pid,5,{round:2});assert.equal(mark(e,5),undefined);pass(e);assert.equal(loss(e),100);pass(e);assert.equal(mark(e,3253),undefined);assert.equal(loss(e),200);
console.log('✓ 硬化无视Miss、下一整回合65%物防与三回合50%/异常免疫，到期清除');
e=cfg([11861]);e.debugSetHp(pet(e).pid,4000);e.debugSetHp(102,3000);cast(e,11861);assert.equal(pet(e).hp,6500);assert.ok(mark(e,3403));pass(e);assert.ok(mark(e,3403));e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(pet(e).hp,5500);e.submitRoundActions({type:'switch',toPid:101},{type:'pass'});assert.equal(mark(e,3403),undefined);e.debugSetHp(102,2000);e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});assert.equal(pet(e).hp,2000);
console.log('✓ 生命复苏下只精灵一次性按目标最大体力恢复25%');
e=cfg([12158]);e.debugSetHp(pet(e).pid,4000);cast(e,12158);assert.equal(pet(e).hp,6500);assert.equal(mark(e,3464).round,4);
e.debugSetAnger(pet(e,2).pid,100);e.debugAttachBuff(pet(e,2).pid,3666,{round:1});e.submitRoundActions({type:'pass'},{type:'skill',skillId:10001});assert.ok(mark(e,1002,2));assert.equal(mark(e,3464).round,3);for(let i=0;i<3;i++)pass(e);assert.equal(mark(e,3464),undefined);
console.log('✓ 五回合冰凌镜实际被暴击反冻伤');
const no=cfg([13007,10001]),yes=cfg([13007,10001]);for(const t of [no,yes]){pet(t).atkStage=-1;pet(t).defStage=-2;cast(t,13007);assert.equal(pet(t).atkStage,0);assert.equal(pet(t).defStage,0);assert.equal(mark(t,3664).count,3);}
no.debugRemoveBuff(pet(no).pid,3664);for(const t of [no,yes])cast(t,10001);
const damage=t=>t.getViewState().turnRecords.find(x=>x.skill===10001).attackDamage;assert.ok(Math.abs(damage(yes)-damage(no)*1.3)<=2);assert.equal(mark(yes,3664),undefined);
e=cfg([13007]);cast(e,13007);assert.equal(mark(e,3664),undefined);
console.log('✓ 沙暴吞噬按3级清弱+30%，一次攻击后清除且零级不获得');
const a=cfg([13008,10001]),b=cfg([13008,10001]);for(const t of [a,b])cast(t,13008);assert.ok(mark(b,3665));assert.equal(mark(b,3665).round,1);a.debugRemoveBuff(pet(a).pid,3665);for(const t of [a,b])cast(t,10001);assert.ok(Math.abs(damage(b)-damage(a)*1.6)<=2);assert.equal(mark(b,3665),undefined);
console.log('✓ 送葬下一回合增伤60%且自然消失');
e=cfg([13222,13228]);const def=e.getViewState().teams[0].active.stats.def.value;
e.debugAttachBuff(pet(e,2).pid,3235,{round:1,value:100});cast(e,13222,100,false);assert.equal(mark(e,3710),undefined);cast(e,13222);assert.equal(mark(e,3710).count,1);e.debugAttachBuff(pet(e,2).pid,3235,{round:1,value:100});cast(e,13222,100,false);assert.equal(mark(e,3710).count,2);for(let i=0;i<5;i++)cast(e,13222);assert.equal(mark(e,3710).count,5);assert.equal(e.getViewState().teams[0].active.stats.def.value,def+125);e.debugSetHp(pet(e).pid,4000);cast(e,13228);assert.equal(pet(e).hp,4090);
console.log('✓ 愤怒铁甲首次Miss不获得、已有时Miss获得、25/层125上限、回复90上限');
e=cfg([12589]);e.debugSetHp(pet(e).pid,5000);cast(e,12589);assert.ok(mark(e,3351,2));assert.equal(pet(e).hp,5000);cast(e,12589);assert.equal(pet(e).hp,5050);
console.log('✓ 强力流血已存在时才额外恢复50点');
const fireId=10022;
function fireShieldMatch(shield,attack){const t=cfg([11369,11931],1,42,[attack]);if(shield)t.debugAttachBuff(pet(t).pid,3269);t.debugSetAnger(pet(t,2).pid,100);t.debugAttachBuff(pet(t,2).pid,3666,{round:1});t.submitRoundActions({type:'pass'},{type:'skill',skillId:attack});return t.getViewState().turnRecords.find(x=>x.skill===attack).attackDamage;}
assert.ok(Math.abs(fireShieldMatch(true,fireId)-fireShieldMatch(false,fireId)*0.5)<=1);
assert.equal(fireShieldMatch(true,10001),fireShieldMatch(false,10001));
for(const id of [11369,11931]){const t=cfg([id]);cast(t,id);assert.equal(mark(t,3269).round,4);for(let i=0;i<4;i++)pass(t);assert.equal(mark(t,3269),undefined);}
console.log('✓ 抑火屏障仅火系攻击伤害减半，两技能共有5回合');
const rightCast=(t,id)=>{t.debugSetAnger(pet(t,2).pid,100);t.submitRoundActions({type:'pass'},{type:'skill',skillId:id});};
for(const [id,attr,expected] of [[10020,'atkStage',0],[10120,'spkStage',0],[10069,'defStage',1]]){e=cfg([11910,11919],1,42,[id]);cast(e,11910);assert.equal(mark(e,3422,2).round,2);rightCast(e,id);assert.equal(pet(e,2)[attr],expected);pass(e);assert.equal(mark(e,3422,2),undefined);rightCast(e,id);assert.equal(pet(e,2)[attr],expected+1);}
e=cfg([11919]);cast(e,11919);assert.ok(mark(e,3422,2));
console.log('✓ 厌战双攻强化受阻，不阻挡防御强化或弱化，3回合期限');
e=new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[11912,11913,11914,11915,11917,11920],featureId:1141,emblems:[300141]}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10069],featureId:0,emblems:[]}]}});assert.equal(mark(e,3423),undefined);rightCast(e,10069);assert.ok(mark(e,3423));const hpBefore=pet(e).hp;assert.equal(loss(e),164);assert.equal(pet(e).hp,hpBefore-164);pet(e,2).defStage=0;pass(e);assert.ok(mark(e,3423));cast(e,11913);assert.equal(pet(e).defStage,1);assert.equal(pet(e).spfStage,1);e.debugSetHp(pet(e).pid,5000);cast(e,11917);assert.equal(pet(e).hp,7975);const comboFixture=cfg([11920,11915]);comboFixture.debugAttachBuff(pet(comboFixture).pid,3423);assert.equal(comboFixture.getViewState().teams[0].active.skills.find(x=>x.id===11920).attrs.combo.value,4);assert.equal(comboFixture.getViewState().teams[0].active.skills.find(x=>x.id===11915).attrs.accuracyRate.value,55);e.debugSetAnger(pet(e,2).pid,40);const otherAnger=pet(e,2).anger;pass(e);assert.equal(pet(e,2).anger,Math.min(100,otherAnger+15-5));
console.log('✓ 开屏在对手强化时立即获得，保留并减伤17.8%，屏眼双防、高傲回复倍率、四连击与艳丽纹章');
function emFixture(ids,emb,seed=42){return new BattleEngine({configStore:w.configStore,compiled:w.compiled,seed,leftTeam:{pets:[{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:ids,featureId:0,emblems:emb},{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]},rightTeam:{pets:[{monsterId:3,level:100,mhp:10000,hp:10000,skillIds:[10001],featureId:0,emblems:[]}]}});}
const dealt=(t,amount=200,ch='attack',crit=0)=>{const before=pet(t,2).hp;t.dealHurt(pet(t),pet(t,2),amount,ch,{category:1,critical:crit});return before-pet(t,2).hp;};
for(const [em,id] of [[300148,3469],[300150,3573],[300151,3668],[300152,3622],[300153,3681],[300149,3518]]){
 const t=emFixture([10001],[em]);assert.ok(mark(t,id));e=t;
 e.debugSetHp(pet(e).pid,5000);
 if(id===3469)assert.equal(dealt(e,200,'fixed'),200);
 if(id===3573)assert.equal(dealt(e,200,'attack',1),200);
 if(id===3668)assert.equal(dealt(e),200);
 if(id===3622)assert.equal(loss(e),200);
 const evasion=e.getViewState().teams[0].active.stats.evasionRate?.value;
 e.debugSetHp(pet(e).pid,4999);
 if(id===3469)assert.equal(dealt(e,200,'fixed'),200);
 if(id===3573){assert.equal(dealt(e,200,'attack',0),200);assert.equal(dealt(e,200,'attack',1),230);}
 if(id===3668)assert.equal(dealt(e),230);
 if(id===3622)assert.equal(loss(e),170);
 if(id===3681)assert.equal(e.getViewState().teams[0].active.stats.evasionRate.value,evasion+15);
 if(id===3518){e.debugSetAnger(pet(e).pid,30);pass(e);assert.equal(pet(e).anger,55);}
 e.submitRoundActions({type:'switch',toPid:102},{type:'pass'});
 if(id!==3518){assert.ok(mark(e,id));assert.ok(!e.getViewState().teams[0].pets.find(x=>x.pid===101).buffs.some(b=>b.id===id));}else assert.equal(mark(e,id),undefined);
}
console.log('✓ 六类领域严格50%以下效果，五种换场继承不复制，烈火领域未擅加继承');
e=cfg([12252]);cast(e,12252);assert.equal(mark(e,3472).round,2);assert.equal(loss(e,1,250),100);assert.equal(loss(e,2,20),20);pass(e);assert.equal(loss(e,1,250),100);pass(e);assert.equal(mark(e,3472),undefined);assert.equal(loss(e,1,250),250);
console.log('✓ 电光外衣限伤100，三回合到期，不提升低于上限的伤害');
for(const [emb,markId,expected] of [[[],null,10000],[[],3301,9925],[[300121],3301,10000]]){const t=emFixture([11554],emb);if(markId)t.debugAttachBuff(pet(t).pid,markId);cast(t,11554);assert.equal(pet(t).hp,expected);if(markId){assert.ok(t.getViewState().turnRecords.find(x=>x.skill===11554).attackDamage>=0);}else assert.ok(pet(t,2).hp<=10000);}
const noSteam=emFixture([11554],[]),withSteam=emFixture([11554],[300121]);for(const t of [noSteam,withSteam]){t.debugAttachBuff(pet(t).pid,3301);cast(t,11554);}assert.equal(pet(noSteam,2).hp,pet(withSteam,2).hp);
console.log('✓ 蒸汽爆炸需档位，双方损失75，免爆只保护自身');
const plainClaw=emFixture([12890],[]),emClaw=emFixture([12890],[300162]);for(const t of [plainClaw,emClaw]){t.debugSetHp(pet(t).pid,5000);cast(t,12890);}assert.equal(pet(emClaw).hp,pet(plainClaw).hp+15);assert.equal(pet(emClaw,2).hp,pet(plainClaw,2).hp-15);
let pickedAttack=false;for(let seed=1;seed<30;seed++){const p=emFixture([12605],[],seed),q=emFixture([12605],[300196],seed);for(const t of [p,q]){t.debugSetHp(pet(t).pid,4000);cast(t,12605);}assert.equal(pet(q).hp,pet(p).hp);if(pet(p).atkStage<0){assert.equal(pet(q).atkStage,0);pickedAttack=true;break;}else for(const a of ['defStage','spkStage','spfStage','spdStage'])assert.equal(pet(q)[a],pet(p)[a]);}assert.ok(pickedAttack);
console.log('✓ 钳刺只吸收实际15体力；自截再生纹章仅拦物攻随机弱化，不改变回复');
const tideOff=emFixture([10001],[]),tideOn=emFixture([10001],[300148]);for(const t of [tideOff,tideOn]){t.debugSetHp(pet(t).pid,4999);cast(t,10001);}assert.equal(pet(tideOff,2).hp-pet(tideOn,2).hp,40,'潮汐领域须实际在普通攻击后产生40点固伤');
assert.equal(10000-pet(noSteam,2).hp-noSteam.getViewState().turnRecords.find(x=>x.skill===11554).attackDamage,75,'档位给对手额外75点体力损失');
