import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm,loadWasmWorkspace,BattleEngine } from '../src/wasm-engine.js';
await initFightWasm(fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url)));
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url)));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url)));
function make(d=demo){
 const {configStore,compiled}=loadWasmWorkspace(d,stat);
 return new BattleEngine({configStore,compiled,seed:42,leftTeam:{pets:[{monsterId:3,level:30,mhp:10000,hp:10000,skillIds:[12121],emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:6,level:30,mhp:10000,hp:10000,skillIds:[10001],emblems:[],featureId:0}]}});
}
const state=e=>e.getViewState().teams[0].active.skills.find(x=>x.id===12121);
const counts=e=>e.getActivePet(1).buffs.find(x=>x.id===3457)?.count??0;
function grant(e,n){e.debugAttachBuff(e.getActivePet(1).pid,3457,{count:n});}
function cast(e){e.debugSetAnger(e.getActivePet(1).pid,100);return e.submitRoundActions({type:'skill',skillId:12121},{type:'pass'}).turnRecords.at(-1);}
let e=make();grant(e,6);
assert.equal(state(e).attrs.power.value,state(e).attrs.power.base*4);
assert.equal(state(e).attrs.accuracy.value,1);
assert.equal(counts(e),6,'both previews are read-only');
cast(e);assert.equal(counts(e),0);assert.equal(state(e).vars.shadowPaid,6);assert.equal(state(e).vars.shadowRound,1);
assert.equal(state(e).attrs.power.value,state(e).attrs.power.base);assert.equal(state(e).attrs.accuracy.value,0);
grant(e,5);assert.equal(state(e).attrs.power.value,state(e).attrs.power.base);assert.equal(state(e).attrs.accuracy.value,0);cast(e);
assert.equal(counts(e),5,'failed payment must not consume a partial stack');assert.equal(state(e).vars.shadowPaid,0);assert.equal(state(e).vars.shadowRound,2);
grant(e,1);cast(e);assert.equal(counts(e),0);assert.equal(state(e).vars.shadowPaid,6);assert.equal(state(e).vars.shadowRound,3);
const multi=structuredClone(demo),ctrl=structuredClone(demo);
const addMoves={hook:'onSkillAttr',args:{target:'this',attr:'moveCount'},code:'changeAttr(set,2);'};
multi.skills.find(x=>x.key==='skill:12121').effects.push(addMoves);
ctrl.skills.find(x=>x.key==='skill:12121').effects=[addMoves,{hook:'onSkillAttr',args:{target:'this',attr:'power'},code:'changeAttr(mul,4);'},{hook:'onSkillAttr',args:{target:'this',attr:'accuracy'},code:'changeAttr(add,1);'}];
e=make(multi);const control=make(ctrl);grant(e,6);
const turn1=cast(e), expected=cast(control);
assert.equal(turn1.hit,2,'both actual moves must hit');assert.equal(turn1.attackDamage,expected.attackDamage,'both actual moves retain the paid four-times-power modifier');
assert.equal(counts(e),0);assert.equal(state(e).vars.shadowPaid,6);
grant(e,6);const turn2=cast(e),expected2=cast(control);
assert.equal(turn2.hit,2);assert.equal(turn2.attackDamage,expected2.attackDamage,'payment resets next round and both moves use the fresh shared payment');
assert.equal(counts(e),0);assert.equal(state(e).vars.shadowRound,2);
console.log('✓ 影魔逆袭：预览不消费、双属性共用一次6影支付、不足不扣、两次Move均受益、下一轮重置');
