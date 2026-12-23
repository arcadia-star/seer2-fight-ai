import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createWorkspace, validateInstance, validateBlock, workspaceKeyIssues } from '../client/src/model.js';
const demo=JSON.parse(fs.readFileSync(new URL('../client/data/demo.json', import.meta.url),'utf8'));
const stat=JSON.parse(fs.readFileSync(new URL('../client/data/static-config.json', import.meta.url),'utf8'));
const ws=createWorkspace(demo);
const slots=new Map(stat.monsters.map(p=>[p.id,p]));
const staticSkills=new Map(stat.skills.map(s=>[s.id,s]));
const byKey=new Map(ws.objects.map(x=>[x.key,x]));
const gaps=new Set([415,...Array.from({length:33},(_,i)=>459+i)]);
assert.equal(slots.size,466);
assert.equal(staticSkills.size,3327);
assert.deepEqual([...slots.keys()].filter(i=>i>500),[]);
for(let i=1;i<=500;i++)assert.equal(slots.has(i),!gaps.has(i),String(i));
assert.equal(slots.get(500).name,'约瑟');
assert.equal(slots.get(500).type1,19);
assert.deepEqual(slots.get(500).moveIds,[13324,13325,13326,13327]);
assert.deepEqual(workspaceKeyIssues(ws),[]);
for(const pet of demo.monsters){
  const s=slots.get(pet.id);
  assert.ok(s,pet.defName);
  assert.deepEqual(s.moveIds,pet.moveIds);
  assert.ok(byKey.has('feature:'+pet.featureId),pet.defName+' feature');
  assert.ok(byKey.has('emblem:'+pet.emblemId),pet.defName+' emblem');
  for(const id of pet.moveIds){assert.ok(staticSkills.has(id),String(id));assert.ok(byKey.has('skill:'+id),String(id));}
}
for(const o of ws.objects.filter(x=>['skill','feature','emblem'].includes(x.kind))){
  for(const r of o.effects){
    const errs=r.effect!==undefined?validateInstance(ws,r,o):validateBlock(ws,{params:[]},r,{object:o});
    assert.deepEqual(errs,[],o.key);
  }
}
const find=id=>demo.skills.find(x=>x.key==='skill:'+id);
assert.deepEqual(find(10849).effects,[{effect:'chance_opponent_physical_defense_down',args:{N:'1',R:'5'}}]);
assert.deepEqual(find(10853).effects,[{effect:'damage_hp_restore_ratio',args:{N:'25',M:'100'}}]);
// Import must not mark machine-mapped additions as reviewed.
for(const x of demo.skills.slice(1063))assert.notEqual(x.reviewed,true,x.key);
console.log('✓ 500号范围、真实缺号、精灵与技能/特性/纹章引用、DSL实例语法验证通过');
