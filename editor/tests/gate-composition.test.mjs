import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  createWorkspace,
  createEffect,
  createInstance,
  createParam,
  createBlock,
  validateEffect,
  validateInstance,
  renderInstance,
  renderObject,
  definitionUsages,
  paramValueUsage,
  workspaceStats,
  GATE_VALUE_TOKEN,
} from '../client/src/model.js';
import { effectReferenceCounts } from '../client/src/ui/effect-outcome.js';
import { loadWorkspaceFromArg } from '../shared/data-loader.mjs';

const demo = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));

const gateConsumeOppo = createEffect({
  key: 'test_gate_consume_oppo',
  name: '消耗对手X印记A个',
  group: 'skill-gate',
  role: 'gate',
  gate: {
    lazy: 'const n = oppo.consumeBuff($X, count = $A);\nreturn n >= $A ? { ok: true, value: n } : { ok: false };',
    preview: 'return oppo.buff($X).count >= $A ? { ok: true, value: $A } : { ok: false };',
  },
  params: [
    createParam({ key: 'X', type: 'buff' }),
    createParam({ key: 'A', type: 'default', defaultValue: '1' }),
  ],
}, 'skill');

const gateClearShieldsHit = createEffect({
  key: 'test_gate_clear_shields',
  name: '清除对手护盾',
  group: 'skill-gate',
  role: 'gate',
  timing: 'hit',
  gate: {
    lazy: 'let cleared = 0;\nfor (const b of oppo.buffs) {\n  if (b.shield > 0) { oppo.removeBuff(b.id); cleared += 1; }\n}\nreturn { ok: cleared > 0, value: cleared };',
    preview: 'let cnt = 0;\nfor (const b of oppo.buffs) { if (b.shield > 0) cnt += 1; }\nreturn { ok: cnt > 0, value: cnt };',
  },
  params: [],
}, 'skill');

const petAttrEffect = createEffect({
  key: 'test_pet_attr_effect',
  name: '提升物攻N点',
  group: 'pet-attribute-this',
  params: [createParam({ key: 'N', type: 'default', defaultValue: '10' })],
  blocks: [createBlock({ hookCode: 'onPetAttr', hookArgs: { target: 'this', attr: 'atk' }, code: 'changeAttr(add, $N);' })],
}, 'skill');

const ws = createWorkspace({
  ...demo,
  skillEffects: [...demo.skillEffects, gateConsumeOppo, gateClearShieldsHit, petAttrEffect],
});

// 1. Valid gate definitions have zero errors/warnings
assert.deepEqual(validateEffect(ws, gateConsumeOppo, 'skill'), []);
assert.deepEqual(validateEffect(ws, gateClearShieldsHit, 'skill'), []);

// 2. Invalid gate definitions are caught
{
  const badMutatingPreview = createEffect({
    key: 'bad_gate_preview_mut',
    name: '坏预览',
    group: 'skill-gate',
    role: 'gate',
    gate: {
      lazy: 'return { ok: true, value: 1 };',
      preview: 'const n = oppo.consumeBuff($X, count = 1); return { ok: n > 0, value: n };',
    },
    params: [createParam({ key: 'X', type: 'buff' })],
  }, 'skill');
  const diags = validateEffect(ws, badMutatingPreview, 'skill');
  assert.ok(diags.some((d) => d.severity === 'error' && d.scope === 'gate.preview' && d.message.includes('修改状态')));

  const badRandPreview = createEffect({
    key: 'bad_gate_preview_rand',
    name: '坏随机预览',
    group: 'skill-gate',
    role: 'gate',
    gate: {
      lazy: 'return rand100($R) ? { ok: true, value: 1 } : { ok: false };',
      preview: 'return rand100($R) ? { ok: true, value: 1 } : { ok: false };',
    },
    params: [createParam({ key: 'R', type: 'default', defaultValue: '50' })],
  }, 'skill');
  const randDiags = validateEffect(ws, badRandPreview, 'skill');
  assert.ok(randDiags.some((d) => d.severity === 'error' && d.scope === 'gate.preview' && d.message.includes('随机')));

  const badReturn = createEffect({
    key: 'bad_gate_return',
    name: '坏返回值',
    group: 'skill-gate',
    role: 'gate',
    gate: { lazy: 'return 123;' },
    params: [],
  }, 'skill');
  assert.ok(validateEffect(ws, badReturn, 'skill').some((d) => d.severity === 'error' && d.scope === 'gate.lazy'));

  const badMissingLazy = createEffect({
    key: 'bad_gate_empty',
    name: '空lazy',
    group: 'skill-gate',
    role: 'gate',
    gate: { lazy: '' },
    params: [],
  }, 'skill');
  assert.ok(validateEffect(ws, badMissingLazy, 'skill').some((d) => d.severity === 'error' && d.scope === 'gate.lazy'));

  const badChangeAttrInGate = createEffect({
    key: 'bad_gate_change_attr',
    name: '禁止changeAttr',
    group: 'skill-gate',
    role: 'gate',
    gate: { lazy: 'changeAttr(add, 1); return { ok: true };' },
    params: [],
  }, 'skill');
  assert.ok(validateEffect(ws, badChangeAttrInGate, 'skill').some((d) => d.severity === 'error' && d.message.includes('changeAttr')));
}

// 3. Valid cross-hook Gate instance + $gateValue + else branch
const sampleSkill = ws.objects.find((o) => o.kind === 'skill');
const sampleBuff = ws.objects.find((o) => o.kind === 'buff')?.key || 'buff:10001';
const validGateInst = createInstance({
  effect: gateConsumeOppo.key,
  args: { X: sampleBuff, A: '2' },
  then: [
    createInstance({ effect: 'sure_hit', args: {} }),
    createInstance({ effect: 'damage_minimum', args: { N: '200' } }),
    createInstance({ effect: 'multi_hit', args: { N: GATE_VALUE_TOKEN } }),
  ],
  else: [
    createInstance({ effect: 'buff_apply_opponent', args: { N: sampleBuff } }),
  ],
});
assert.deepEqual(validateInstance(ws, validGateInst, sampleSkill), []);

// 4. Instance validation edge cases
{
  // $gateValue outside gate -> error
  const outsideGateVal = createInstance({ effect: 'multi_hit', args: { N: GATE_VALUE_TOKEN } });
  assert.ok(validateInstance(ws, outsideGateVal, sampleSkill).some((d) => d.severity === 'error' && d.message.includes('$gateValue')));

  // 2-level gate nesting -> error
  const nestedGate = createInstance({
    effect: gateConsumeOppo.key,
    args: { X: sampleBuff, A: '1' },
    then: [createInstance({ effect: gateConsumeOppo.key, args: { X: sampleBuff, A: '1' } })],
  });
  assert.ok(validateInstance(ws, nestedGate, sampleSkill).some((d) => d.severity === 'error' && d.message.includes('一层嵌套')));

  // then/else on regular effect -> error
  const nonGateWithThen = createInstance({
    effect: 'sure_hit',
    args: {},
    then: [createInstance({ effect: 'damage_minimum', args: { N: '100' } })],
  });
  assert.ok(validateInstance(ws, nonGateWithThen, sampleSkill).some((d) => d.severity === 'error' && d.message.includes('仅前置条件')));

  // onPetAttr inside gate -> error
  const gateWithPetAttr = createInstance({
    effect: gateConsumeOppo.key,
    args: { X: sampleBuff, A: '1' },
    then: [createInstance({ effect: petAttrEffect.key, args: { N: '10' } })],
  });
  assert.ok(validateInstance(ws, gateWithPetAttr, sampleSkill).some((d) => d.severity === 'error' && d.message.includes('onPetAttr')));

  // timing: 'hit' gate rejects onSkillAttr child
  const hitGateBadChild = createInstance({
    effect: gateClearShieldsHit.key,
    args: {},
    then: [createInstance({ effect: 'sure_hit', args: {} })],
  });
  assert.ok(validateInstance(ws, hitGateBadChild, sampleSkill).some((d) => d.severity === 'error' && d.message.includes('onSkillDefault')));

  // timing: 'hit' gate allows onSkillDefault child
  const hitGateGoodChild = createInstance({
    effect: gateClearShieldsHit.key,
    args: {},
    then: [createInstance({ effect: 'buff_apply_opponent', args: { N: sampleBuff } })],
  });
  assert.deepEqual(validateInstance(ws, hitGateGoodChild, sampleSkill), []);

  // Gate with empty then & else -> warning
  const emptyGateInst = createInstance({ effect: gateConsumeOppo.key, args: { X: sampleBuff, A: '1' } });
  assert.ok(validateInstance(ws, emptyGateInst, sampleSkill).some((d) => d.severity === 'warning' && d.message.includes('未配置')));
}

// 5. Render, usages, paramValueUsage, reference counts & stats
{
  const rendered = renderInstance(ws, sampleSkill, validGateInst);
  assert.equal(rendered.role, 'gate');
  assert.equal(rendered.then.length, 3);
  assert.equal(rendered.else.length, 1);
  assert.match(rendered.then[2].text, /前置产出值/);
  assert.match(rendered.then[2].blocks[0].code, /\bgateValue\b/);
  assert.doesNotMatch(rendered.then[2].blocks[0].code, /\$gateValue/);

  const testSkillObj = { ...sampleSkill, key: 'skill:999999', name: '门控测试技', effects: [validGateInst] };
  const renderedText = renderObject(ws, testSkillObj);
  assert.match(renderedText, /\[前置\]/);
  assert.match(renderedText, /\[成功时\]/);
  assert.match(renderedText, /\[失败时\]/);
  assert.match(renderedText, /gateValue/);

  const wsWithTest = { ...ws, objects: [...ws.objects, testSkillObj] };
  const sureHitDef = ws.skillEffects.find((e) => e.key === 'sure_hit');
  const usages = definitionUsages(wsWithTest, 'effects', sureHitDef);
  assert.ok(usages.some((u) => u.ownerKey === 'skill:999999' && u.location.includes('成功时')));

  const gateUsages = definitionUsages(wsWithTest, 'effects', gateConsumeOppo);
  assert.equal(gateUsages.length, 1);

  const refCounts = effectReferenceCounts(wsWithTest);
  assert.equal(refCounts.effects.get(gateConsumeOppo.key), 1);
  assert.ok((refCounts.effects.get('multi_hit') || 0) >= 1);

  const xParam = gateConsumeOppo.params.find((p) => p.key === 'X');
  const pUsage = paramValueUsage(wsWithTest, 'effects', gateConsumeOppo, xParam);
  assert.equal(pUsage[sampleBuff], 1);

  const stBefore = workspaceStats(ws);
  const stAfter = workspaceStats(wsWithTest);
  assert.equal(stAfter.instances, stBefore.instances + 5, 'counts 1 gate + 3 then + 1 else');
  assert.equal(stAfter.errors, stBefore.errors);
}

// 6. Store export/import round-trip + DOM UI interaction test
{
  const miniData = {
    hooks: demo.hooks,
    functions: demo.functions,
    extendedFunctions: demo.extendedFunctions,
    skillEffects: [
      gateConsumeOppo,
      demo.skillEffects.find((e) => e.key === 'sure_hit'),
      demo.skillEffects.find((e) => e.key === 'multi_hit'),
      demo.skillEffects.find((e) => e.key === 'buff_apply_opponent'),
    ],
    buffEffects: [],
    emblemEffects: [],
    featureEffects: [],
    transformEffects: [],
    itemEffects: [],
    weatherEffects: [],
    skills: [
      { key: 'skill:999001', name: '门控UI测试', tips: '测试', effects: [validGateInst] },
    ],
    buffs: [
      { key: sampleBuff, name: '测试印记', tips: '', effects: [] },
    ],
    emblems: [],
    features: [],
    transforms: [],
    items: [],
    weathers: [],
    monsters: [],
    systemEffects: [],
  };

  const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#objects', pretendToBeVisual: true });
  const { window } = dom;
  Object.assign(globalThis, {
    window,
    document: window.document,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    localStorage: window.localStorage,
    Event: window.Event,
    fetch: async () => ({ ok: true, text: async () => JSON.stringify(miniData) }),
  });

  const { store } = await import('../client/src/store.js');
  await import('../client/src/ui/app.js');
  await new Promise((r) => setTimeout(r, 30));

  // Verify JSON export/import round-trip preserves role, gate, then, else, $gateValue
  const exported = JSON.parse(store.exportJson());
  const exportedGate = exported.skillEffects.find((e) => e.key === gateConsumeOppo.key);
  assert.equal(exportedGate.role, 'gate');
  assert.ok(exportedGate.gate.lazy.includes('oppo.consumeBuff'));
  assert.ok(exportedGate.gate.preview.includes('oppo.buff'));
  const exportedSkill = exported.skills.find((s) => s.key === 'skill:999001');
  assert.equal(exportedSkill.effects[0].then.length, 3);
  assert.equal(exportedSkill.effects[0].then[2].args.N, GATE_VALUE_TOKEN);
  assert.equal(exportedSkill.effects[0].else.length, 1);

  // Verify UI renders gate card with then/else branches and $gateValue pill
  store.setUi({ view: 'objects', objectKindFilter: 'skill', selectedObjectId: 'skill:999001' });
  await new Promise((r) => setTimeout(r, 20));
  const view = document.querySelector('#view');
  assert.ok(view.querySelector('.instance-card-gate'), 'renders gate instance card');
  assert.ok(view.querySelector('.gate-branch-then'), 'renders then branch');
  assert.ok(view.querySelector('.gate-branch-else'), 'renders else branch');
  assert.ok(view.querySelector('.instance-param-gate-value'), 'renders $gateValue pill');

  // Verify UI can open + 成功时效果 modal, select multi_hit, bind $gateValue, and save
  const addThenBtn = [...view.querySelectorAll('.gate-branch-then button')].find((b) => b.textContent.includes('成功时效果'));
  assert.ok(addThenBtn, 'has + 成功时效果 button');
  addThenBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  const modal = document.querySelector('.modal');
  assert.ok(modal, 'opens child instance editor modal');
  // Gate itself must NOT appear inside child modal (1-level nesting enforced!)
  assert.equal(modal.querySelector(`[data-effect-key="${gateConsumeOppo.key}"]`), null, 'gate cannot nest inside gate');
  const multiHitBtn = modal.querySelector('[data-effect-key="multi_hit"]');
  assert.ok(multiHitBtn, 'multi_hit selectable in child modal');
  multiHitBtn.click();
  const gvToggle = [...modal.querySelectorAll('button')].find((b) => b.textContent === '前置产出值');
  assert.ok(gvToggle, 'has 前置产出值 toggle button');
  gvToggle.click();
  const saveBtn = [...modal.querySelectorAll('.modal-foot button')].find((b) => b.textContent === '保存');
  assert.equal(saveBtn.disabled, false);
  saveBtn.click();

  const updatedSkill = store.ws.objects.find((o) => o.key === 'skill:999001');
  assert.equal(updatedSkill.effects[0].then.length, 4);
  assert.equal(updatedSkill.effects[0].then[3].args.N, GATE_VALUE_TOKEN);

  // Switch to effects view and verify gate card renders lazy/preview
  store.setUi({ view: 'effects', effectKindFilter: 'skill', selectedEffectId: gateConsumeOppo.key });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(view.textContent.includes('前置条件实现（Gate：lazy / preview）'));
  assert.ok(view.textContent.includes('oppo.consumeBuff'));
}

console.log('✓ gate-composition.test.mjs passed');
