import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createWorkspace, validateInstance, validateBlock, workspaceKeyIssues } from '../client/src/model.js';
const demo=JSON.parse(fs.readFileSync(new URL('../client/data/demo.json',import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../client/data/static-config.json',import.meta.url),'utf8'));
const ws=createWorkspace(demo), byKey=new Map(ws.objects.map(x=>[x.key,x]));
const slots=new Map(stat.monsters.map(x=>[x.id,x])), skills=new Map(stat.skills.map(x=>[x.id,x]));
assert.deepEqual(workspaceKeyIssues(ws),[]);
const gaps=new Set([415,...Array.from({length:33},(_,i)=>459+i)]);
for(let i=1;i<=500;i++)assert.equal(slots.has(i),!gaps.has(i),String(i));
assert.ok(slots.has(999),'current upstream Yuesefu retained');
assert.equal(slots.size,994);assert.equal(skills.size,8658);
for(const pet of demo.monsters){
 const s=slots.get(pet.id);assert.ok(s,pet.id);assert.deepEqual(s.moveIds,pet.moveIds);
 if(pet.featureId)assert.ok(byKey.has('feature:'+pet.featureId),pet.defName);if(pet.emblemId)assert.ok(byKey.has('emblem:'+pet.emblemId),pet.defName);
 for(const id of pet.moveIds){assert.ok(skills.has(id));assert.ok(byKey.has('skill:'+id));}
}
for(const o of ws.objects)for(const r of o.effects??[]){
 const errs=r.effect!==undefined?validateInstance(ws,r,o):validateBlock(ws,{params:[]},r,{object:o});
 assert.deepEqual(errs,[],o.key);
}
const find=id=>demo.skills.find(x=>x.key==='skill:'+id);
assert.deepEqual(find(10849).effects,[{effect:'chance_opponent_physical_defense_down',args:{N:'1',R:'5'}}]);
assert.notEqual(find(10849).reviewed,true);
assert.ok(find(11531).effects.every(x=>x.effect!=='not_implemented'),'do not replace upstream Kados');
console.log('✓ 最新契约下前500范围、引用完整性、所有实例有效及上游999/Cardos保留');
