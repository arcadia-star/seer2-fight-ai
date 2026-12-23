import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
const wasm=fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm',import.meta.url));
await initFightWasm(wasm);
const demo=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json',import.meta.url),'utf8'));
const {configStore:store,compiled}=loadWasmWorkspace(demo,stat);
function match(ids,monsterId=161,weatherId=0) {
 return new BattleEngine({configStore:store,compiled,seed:42,weatherId,leftTeam:{pets:[{monsterId,level:100,skillIds:ids,emblems:[],featureId:0}]},rightTeam:{pets:[{monsterId:3,level:100,skillIds:[10001],emblems:[],featureId:0}]}});
}
function attrs(engine,id) {return engine.getViewState().teams[0].active.skills.find(s=>s.id===id).attrs;}
let e=match([10850,10856,10861],163);
const initial=e.getActivePet(1);const max=initial.mhp;
assert.equal(attrs(e,10850).power.value,attrs(e,10850).power.base*2);
e.debugSetHp(initial.pid,max-1);
assert.equal(attrs(e,10850).power.value,attrs(e,10850).power.base);
assert.equal(attrs(e,10856).critical.value,0);
assert.equal(attrs(e,10861).power.value,attrs(e,10861).power.base*2);
e.debugSetHp(initial.pid,Math.ceil(max/2)-1);
assert.equal(attrs(e,10861).power.value,attrs(e,10861).power.base);
e.debugSetHp(initial.pid,Math.ceil(max/4)-1);
assert.equal(attrs(e,10856).critical.value,1);
// Actual effect explicitly says poison increases combo to 3, not the design's 4.
e=match([11214],205);
assert.equal(attrs(e,11214).combo.value,2);
const enemy=e.getActivePet(2);
e.debugAttachBuff(enemy.pid,1003,{round:3});
assert.equal(attrs(e,11214).combo.value,3);
e.debugRemoveBuff(enemy.pid,1003);
assert.equal(attrs(e,11214).combo.value,2);
// Weather conditions change live and must not persist after removal.
e=match([11053,10984],174);
let a=attrs(e,11053).power;
assert.equal(a.value,a.base);
e.debugSetWeather(20003);
a=attrs(e,11053).power;
assert.equal(a.value,a.base+30);
e.debugSetWeather(20009);
assert.equal(attrs(e,11053).power.value,a.base);
assert.equal(attrs(e,10984).accuracy.value,1);
e.debugSetWeather(0);
assert.equal(attrs(e,10984).accuracy.value,0);
console.log('✓ 新增技能：满体力/严格阈值、实际连击值、天气实时属性均通过 WASM 引擎测试');
