import assert from 'node:assert/strict';
import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import {
  createWorkspace,
  createBlock,
  effectGroups,
  validateEffect,
  validateInstance,
  promoteCustomBlockToEffect,
  renderObject,
  EFFECT_ACTION_KEYS,
} from '../client/src/model.js';
import { PET_CHARACTERS } from '../client/src/pet-constants.js';

const rawWs = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const rawStatic = loadStaticConfigFromArg(new URL('../client/data/static-config.json', import.meta.url));
const ws = createWorkspace(rawWs);

// 1. Official 37 Seer2 characters (1..35 + 66 + 67), neutral default 25 认真
assert.equal(PET_CHARACTERS.length, 37);
assert.equal(rawStatic.characters.length, 37);
assert.equal(PET_CHARACTERS.find((c) => c.key === 'petCharacter:1')?.name, '孤独');
assert.equal(PET_CHARACTERS.find((c) => c.key === 'petCharacter:2')?.name, '固执');
assert.equal(PET_CHARACTERS.find((c) => c.key === 'petCharacter:19')?.name, '开朗');
assert.equal(PET_CHARACTERS.find((c) => c.key === 'petCharacter:25')?.name, '认真');
assert.equal(PET_CHARACTERS.find((c) => c.key === 'petCharacter:66')?.name, '六冷');
assert.equal(PET_CHARACTERS.find((c) => c.key === 'petCharacter:67')?.name, '六热');

// 2. items, weathers, transforms are 100% template-based (0 custom blocks) and all effects valid
for (const kind of ['item', 'weather', 'transform']) {
  const coll = ws[`${kind}Effects`];
  assert.ok(coll.length > 0, `${kind}Effects should be populated`);
  for (const eff of coll) {
    assert.deepEqual(validateEffect(ws, eff, kind), [], eff.key);
    assert.ok(effectGroups(kind).some((g) => g.value === eff.group), eff.key);
    assert.ok(eff.params.every((p) => p.type !== 'enum'), eff.key);
    const actionName = eff.name.replace('X技能', '');
    const actionParams = eff.params.filter((p) => actionName.includes(p.key));
    assert.deepEqual(
      actionParams.map((p) => p.key),
      EFFECT_ACTION_KEYS.filter((k) => eff.name.includes(k)).filter((k) => eff.params.some((p) => p.key === k)),
      eff.key,
    );
  }
  const objs = ws.objects.filter((o) => o.kind === kind);
  assert.ok(objs.length > 0, `${kind} objects should exist`);
  for (const obj of objs) {
    assert.ok(obj.effects.length > 0, `${obj.key} should have template effects`);
    for (const item of obj.effects) {
      assert.ok(item.effect !== undefined, `${obj.key} should not contain custom blocks`);
      assert.deepEqual(validateInstance(ws, item, obj), [], obj.key);
    }
  }
}

// 3. system:810/811/812 migrated out of systemEffects into selectable transforms
for (const oldSys of ['system:810', 'system:811', 'system:812']) {
  assert.ok(!ws.objects.some((o) => o.key === oldSys), `${oldSys} should be migrated to transforms`);
}
assert.ok(ws.objects.some((o) => o.kind === 'transform' && o.key === 'transform:939'));
assert.ok(ws.objects.some((o) => o.kind === 'transform' && o.key === 'transform:2592'));
assert.ok(ws.objects.some((o) => o.kind === 'transform' && o.key === 'transform:9002'));
assert.equal(ws.monsters.find((m) => m.id === 939)?.transformId, 939);
assert.equal(ws.monsters.find((m) => m.id === 2592)?.transformId, 2592);
assert.equal(ws.monsters.find((m) => m.id === 497)?.transformId, 9002);

// 4. promoteCustomBlockToEffect extracts custom block into valid template and replaces in-place
const cloneWs = createWorkspace(rawWs);
const targetSkill = cloneWs.objects.find((o) => o.kind === 'skill' && o.key === 'skill:10001');
const beforeCode = renderObject(cloneWs, targetSkill);
const insertIdx = targetSkill.effects.length;
targetSkill.effects.push(createBlock({
  hookCode: 'onSkillAttr',
  hookArgs: { target: 'this', attr: 'power', phase: 'modify' },
  code: 'changeAttr(add, 15);',
}));
const beforeSkillEffectsLen = cloneWs.skillEffects.length;
const promoted = promoteCustomBlockToEffect(cloneWs, targetSkill.key, insertIdx);
assert.ok(promoted, 'should create promoted skill effect');
assert.equal(cloneWs.skillEffects.length, beforeSkillEffectsLen + 1);
assert.equal(promoted.group, 'skill-attribute-this');
assert.deepEqual(validateEffect(cloneWs, promoted, 'skill'), []);
assert.equal(targetSkill.effects[insertIdx].effect, promoted.key);
assert.deepEqual(validateInstance(cloneWs, targetSkill.effects[insertIdx], targetSkill), []);
assert.ok(renderObject(cloneWs, targetSkill).includes('changeAttr(add, 15);'));
assert.ok(renderObject(cloneWs, targetSkill).startsWith(beforeCode));

// Refuses to promote system objects
const sysObj = cloneWs.objects.find((o) => o.kind === 'system');
assert.equal(promoteCustomBlockToEffect(cloneWs, sysObj.key, 0), null);

console.log('✓ 性格枚举、变身与道具全词条化、以及自定义块一键抽离为词条测试通过');
