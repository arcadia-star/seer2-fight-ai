import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { createEffect, createWorkspace, effectDescription, effectOutcomeKey, renderInstance, renderObject,
  EFFECT_ACTION_KEYS, EFFECT_CONDITION_REF_KEYS, EFFECT_CONDITION_NUMBER_KEYS } from '../client/src/model.js';
import { effectOutcomeRows } from '../client/src/ui/virtual-list.js';
import { effectOutcomeCard } from '../client/src/ui/effect-outcome.js';
import { buildAiPrompt } from '../client/src/ai.js';

const param = key => ({ key, type: 'default', options: [] });
const data = {
  hooks: [{ key: 'onSkillDefault', params: [] }], functions: [],
  effects: [
    { key: 'base', name: '弱化对手特攻N级', stars: 2, group: '能力/无条件', params: [param('N')],
      blocks: [{ hook: 'onSkillDefault', args: {}, code: 'oppo.spkStage -= $N' }] },
    { key: 'chance', name: '弱化对手特攻N级', conditions: ['概率R%'], stars: 2, group: '能力/概率变化', params: [param('N'), param('R')],
      blocks: [{ hook: 'onSkillDefault', args: {}, code: 'if (rand100($R)) { oppo.spkStage -= $N }' }] },
    { key: 'first', name: '弱化对手特攻N级', conditions: ['先出手', '自身具有X印记'], stars: 2, group: '能力/条件',
      params: [{ key: 'X', type: 'buff', options: [] }, param('N')], blocks: [] },
    ...[1, 3].map(stars => ({ key: `star${stars}`, name: '旧词条X级', stars, group: '其他', params: [param('X')], blocks: [] })),
    ...['【☀️】', '【⭐】'].map((marker, index) => ({ key: `marker${index}`, name: marker + '弱化对手特攻X级', params: [param('X')], blocks: [] })),
  ],
  buffs: [{ key: 'buff:00001', name: '测试印记', effects: [
    { effect: 'base', args: { N: '2' } }, { effect: 'base', args: { N: '3' } },
    { hook: 'onSkillDefault', args: {}, code: 'oppo.spkStage -= 1' },
  ] }],
  skills: [{ key: 'skill:1', name: '测试技能', tips: '', reviewed: true, effects: [{ effect: 'chance', args: { N: '1', R: '20' } }] }],
};
const ws = createWorkspace(data);
for (const effect of ws.skillEffects) {
  assert.equal(Object.hasOwn(effect, 'stars'), false);
  assert.equal(Object.hasOwn(effect, 'group'), false);
}
assert.equal(effectDescription(ws.skillEffects[1]), '概率R%，弱化对手特攻N级');
assert.equal(renderInstance(ws, ws.objects[0], { effect: 'chance', args: { N: '1', R: '20' } }).text, '概率20%，弱化对手特攻1级');
assert.match(renderObject(ws, ws.objects[0]), /if \(rand100\(20\)\) \{ oppo.spkStage -= 1 \}/);
assert.equal(effectOutcomeKey(ws.skillEffects[0]), effectOutcomeKey({ ...ws.skillEffects[0], name: '弱化对手特攻B级', params: [param('B')] }), '兼容旧数值参数名称时仍能聚合');
assert.notEqual(effectOutcomeKey(ws.skillEffects[0]), effectOutcomeKey(ws.skillEffects[0], 'buff'));
assert.notEqual(effectOutcomeKey(ws.skillEffects[0]), effectOutcomeKey({ ...ws.skillEffects[0], name: '弱化对手特攻N级和N级' }));
assert.notEqual(effectOutcomeKey(ws.skillEffects[0]), effectOutcomeKey({ ...ws.skillEffects[0], params: [{ key: 'N', type: 'buff' }] }));
const rows = effectOutcomeRows(ws.skillEffects);
const outcome = rows[0];
assert.deepEqual(outcome.variants.map(effect => effect.key), ['base', 'chance', 'first']);
assert.equal(outcome.baseEffect.key, 'base', '无条件版本排在标签首位');
assert.deepEqual(rows[1].variants.map(effect => effect.key), ['star1', 'star3'], '旧星级也按动作聚合');
assert.equal(rows.length, 4, '旧标记是名称的一部分');
const singleRows = effectOutcomeRows([{ ...ws.skillEffects[1], name: '单独效果' }]);
assert.equal(singleRows[0].variants.length, 1, '单个条件也使用紧凑卡片');
assert.equal(singleRows[0].baseEffect, undefined, '没有无条件定义时不虚构默认版本');
const unconditionalRows = effectOutcomeRows([ws.skillEffects[0]]);
assert.equal(unconditionalRows[0].variants[0].key, 'base');
assert.equal(effectOutcomeRows([ws.skillEffects[1]], ws.skillEffects)[0].baseEffect.key,
  'base', '搜索条件后仍可从标签切回无条件版本');
assert.equal(Object.hasOwn(createEffect({ conditions: ['', '  '] }), 'conditions'), false);
assert.deepEqual(createEffect({ conditions: ['  先出手  ', '', '自身具有X印记'] }).conditions, ['先出手', '自身具有X印记']);
assert.match(buildAiPrompt({ promptTemplate: '{{effectsCatalog}}' }, ws, ws.objects[0]), /概率R%/);

const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://127.0.0.1:5178/#effects', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
  localStorage: window.localStorage, Event: window.Event, fetch: async () => ({ ok: true, text: async () => JSON.stringify(data) }) });
const { store } = await import('../client/src/store.js');
await import('../client/src/ui/app.js');
await new Promise(resolve => setTimeout(resolve, 25));
const view = () => document.querySelector('#view');
const row = key => view().querySelector(`[data-effect-key="${key}"]`);
const card = () => view().querySelector('[data-effect-outcome]');
const click = (root, text) => {
  const target = [...root.querySelectorAll('button')].find(button => button.textContent === text);
  assert.ok(target, text); target.click();
};
const type = (input, value) => { input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })); };
assert.ok(row('base'));
assert.equal(row('base').querySelector('.effect-condition-label').textContent, '无额外条件');
assert.ok(row('base').classList.contains('effect-condition-tag'));
assert.equal(row('base').hasAttribute('aria-expanded'), false);
assert.doesNotMatch(row('base').textContent, /2星|base/);
assert.equal(card().querySelectorAll('.effect-condition-tag').length, 3);
assert.ok(row('chance').classList.contains('effect-condition-tag'));
assert.equal(row('first').querySelector('.effect-condition-label').textContent, '先出手 & 自身具有X印记');
assert.equal(card().querySelector('.effect-outcome-name').textContent, '弱化对手特攻N级');
const referenceCount = (root, key) => root.querySelector(`[data-effect-key="${key}"] .effect-reference-count`)?.textContent;
assert.equal(referenceCount(view(), 'base'), '2', '无额外条件标签统计自己的引用数，重复引用分别计数');
assert.equal(card().querySelector('.effect-outcome-title .effect-reference-count').textContent, '3', '标题统计整组引用总数');
assert.equal(card().querySelector('.effect-outcome-title').hasAttribute('data-effect-key'), false, '标题与具体版本标签分开');
assert.equal(referenceCount(view(), 'chance'), '1', '条件标签显示自己的实际引用次数');
assert.equal(referenceCount(view(), 'first'), '0', '没有引用的条件显示零');
assert.equal(row('base').querySelector('.effect-reference-count').getAttribute('aria-label'), '2 处效果引用');
assert.doesNotMatch(card().textContent, /2星|个词条|chance|first/);
assert.equal(card().hasAttribute('aria-expanded'), false, '条件标签直接展示，不再折叠');
assert.match(view().querySelector('.list').textContent, /无额外条件/);
assert.match(row('chance').textContent, /概率R%/);
assert.ok(row('star1'));
store.setUi({ selectedEffectId: 'star1' });
assert.ok(row('star1').classList.contains('active'), '外部选择普通词条时清除效果行的焦点状态');
card().querySelector('.effect-outcome-title').click();
card().querySelector('.effect-outcome-title').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
assert.equal(store.ui.selectedEffectId, 'base', '效果行向下先进入无额外条件标签');
row('base').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
assert.equal(store.ui.selectedEffectId, 'chance', '无额外条件之后可继续切换具体条件');
row('chance').click();
assert.equal(store.ui.selectedEffectId, 'chance');
row('base').click();
assert.equal(store.ui.selectedEffectId, 'base', '点击无额外条件标签可切回无条件版本');
assert.equal(row('base').getAttribute('aria-pressed'), 'true');
assert.equal(row('chance').getAttribute('aria-pressed'), 'false');
row('chance').click();
assert.ok(![...view().querySelectorAll('.field label')].some(label => label.textContent === '分组'));
assert.match(view().querySelector('.card-head h3').textContent, /概率R%，弱化对手特攻N级/);
row('chance').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
assert.equal(store.ui.selectedEffectId, 'first', '聚合中的词条仍然各自支持键盘选择');
type(view().querySelector('.search-input'), '概率&特攻');
assert.equal(Number(view().querySelector('.list').dataset.totalItems), 1);
assert.ok(row('chance'));
assert.equal(referenceCount(view(), 'base'), '2', '搜索条件不改变无条件版本的引用数');
assert.equal(referenceCount(view(), 'chance'), '1');
row('base').click();
assert.equal(store.ui.selectedEffectId, 'base', '按概率搜索后也能切回无条件');
type(view().querySelector('.search-input'), '');
type(view().querySelector('.search-input'), 'base');
assert.ok(view().querySelector('[data-effect-outcome]'));
assert.equal(card().querySelectorAll('.effect-condition-tag').length, 1);
assert.equal(row('base').querySelector('.effect-condition-label').textContent, '无额外条件');
assert.equal(referenceCount(view(), 'base'), '2', '只有无条件版本时仍显示标签和引用数');
type(view().querySelector('.search-input'), '');

row('chance').click();
const before = structuredClone(store.ws.skillEffects.find(effect => effect.key === 'chance'));
const originalSkills = structuredClone(store.ws.objects);
click(view(), '编辑');
const groupSelect = [...document.querySelectorAll('.modal select')]
  .find(select => select.querySelector('option[value="skill-attribute-this"]'));
assert.ok(groupSelect);
groupSelect.value = 'skill-attribute-this';
groupSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
click(document.querySelector('.modal'), '保存');
assert.match(document.querySelector('.modal .text-error').textContent, /onSkillAttr/);
click(document.querySelector('.modal'), '+ 添加条件');
type(document.querySelectorAll('.effect-condition-row input')[1], '先出手');
click(document.querySelector('.modal'), '取消');
assert.deepEqual(store.ws.skillEffects.find(effect => effect.key === 'chance'), before);
click(view(), '编辑');
click(document.querySelector('.modal'), '+ 添加条件');
type(document.querySelectorAll('.effect-condition-row input')[1], '先出手');
click(document.querySelector('.modal'), '保存');
const changed = store.ws.skillEffects.find(effect => effect.key === 'chance');
assert.deepEqual(changed.conditions, ['概率R%', '先出手']);
assert.equal(row('chance').querySelector('.effect-condition-label').textContent, '概率R% & 先出手');
assert.deepEqual(changed.params, before.params);
assert.deepEqual(changed.blocks, before.blocks);
assert.deepEqual(store.ws.objects, originalSkills, '编辑描述不改动任何技能引用与确认状态');
assert.equal(renderInstance(store.ws, store.ws.objects[0], data.skills[0].effects[0]).text, '概率20%，先出手，弱化对手特攻1级');
store.undo(); assert.deepEqual(store.ws.skillEffects.find(effect => effect.key === 'chance').conditions, ['概率R%']);
store.redo(); assert.equal(store.ws.skillEffects.find(effect => effect.key === 'chance').conditions.length, 2);
const exported = JSON.parse(store.exportJson());
const serialized = exported.skillEffects.find(effect => effect.key === 'chance');
assert.ok(exported.skillEffects.every(effect => !Object.hasOwn(effect, 'group') && !Object.hasOwn(effect, 'stars')));
assert.deepEqual(Object.keys(serialized).slice(0, 3), ['key', 'name', 'conditions']);
assert.equal(Object.hasOwn(exported.skillEffects.find(effect => effect.key === 'base'), 'conditions'), false);
store.importJson(JSON.stringify(exported));
assert.deepEqual(store.ws.skillEffects.find(effect => effect.key === 'chance').conditions, serialized.conditions);

row('chance').click();
click(view(), '编辑');
for (let i = 0; i < 2; i++) click(document.querySelector('.modal'), '移除');
click(document.querySelector('.modal'), '保存');
assert.equal(Object.hasOwn(store.ws.skillEffects.find(effect => effect.key === 'chance'), 'conditions'), false);
assert.equal(renderInstance(store.ws, store.ws.objects[0], data.skills[0].effects[0]).text, '弱化对手特攻1级');
store.undo();
row('star1').click(); click(view(), '编辑');
assert.ok([...document.querySelectorAll('.modal label')].some(label => label.textContent === '条件'));
assert.ok(document.querySelector('.modal option[value="skill-attribute-this"]'));
click(document.querySelector('.modal'), '取消');

const [reviewFirst, reviewNext] = effectOutcomeRows(store.ws.skillEffects).find(row => row.variants.some(effect => effect.key === 'base')).variants;
store.setUi({ selectedEffectId: reviewFirst.key });
view().querySelector('.card-head .review-toggle').click();
assert.equal(store.ui.selectedEffectId, reviewNext.key, '确认后跳到列表中的下一未确认词条');
assert.ok(row(reviewNext.key));
store.undo();
assert.equal(store.ws.skillEffects.find(effect => effect.key === reviewFirst.key).reviewed, false);

const { openInstanceEditor } = await import('../client/src/ui/instance-editor.js');
openInstanceEditor(store, 'skill:1');
let modalOutcome = document.querySelector('.modal [data-effect-outcome]');
assert.equal(modalOutcome.querySelectorAll('.effect-condition-tag').length, 3);
assert.equal(modalOutcome.querySelector('.effect-condition-label').textContent, '无额外条件');
assert.doesNotMatch(modalOutcome.textContent, /2星|个词条|chance|first/);
assert.ok(document.querySelector('.modal [data-effect-key="chance"]'));
assert.equal(referenceCount(document.querySelector('.modal'), 'base'), '2', '引用弹窗与词条库使用相同统计');
assert.equal(referenceCount(document.querySelector('.modal'), 'chance'), '1');
document.querySelector('.modal [data-effect-key="chance"]').click();
assert.match(document.querySelector('.instance-editor-form h3').textContent, /概率R%/);
assert.match(document.querySelector('.instance-editor-tree').textContent, /无额外条件/);
document.querySelector('.modal [data-effect-key="base"]').click();
assert.equal(document.querySelector('.instance-editor-form h3').textContent, '弱化对手特攻N级');
click(document.querySelector('.modal'), '取消');
openInstanceEditor(store, 'skill:1', 0);
assert.ok(document.querySelector('.modal [data-effect-outcome]'));
assert.match(document.querySelector('.instance-editor-form h3').textContent, /概率R%，先出手，弱化对手特攻N级/);
document.querySelector('.modal [data-effect-key="base"]').click();
assert.equal(document.querySelector('.instance-editor-form h3').textContent, '弱化对手特攻N级');
assert.deepEqual([...document.querySelectorAll('.instance-editor-form input')].map(input => input.value), ['1'], '切回无条件保留效果值并移除条件参数');
click(document.querySelector('.modal'), '保存');
assert.deepEqual(store.ws.objects.find(object => object.key === 'skill:1').effects[0], { effect: 'base', args: { N: '1' } });
assert.equal(referenceCount(view(), 'base'), '3', '保存替换引用后数字立即更新');
assert.equal(referenceCount(view(), 'chance'), '0');
store.undo();
assert.equal(referenceCount(view(), 'base'), '2', '撤销恢复引用计数');
assert.equal(referenceCount(view(), 'chance'), '1');
assert.deepEqual(store.ws.objects, originalSkills);
openInstanceEditor(store, 'skill:1', 0);
type(document.querySelector('.modal-body input'), '概率&特攻');
assert.equal(Number(document.querySelector('.instance-editor-tree').dataset.totalItems), 1);
assert.deepEqual([...document.querySelectorAll('.modal .effect-condition-tag[data-effect-key]')].map(tag => tag.dataset.effectKey), ['base', 'chance']);
document.querySelector('.modal [data-effect-key="base"]').click();
assert.equal(document.querySelector('.instance-editor-form h3').textContent, '弱化对手特攻N级');
assert.deepEqual([...document.querySelectorAll('.instance-editor-form input')].map(input => input.value), ['1']);
click(document.querySelector('.modal'), '取消');
assert.deepEqual(store.ws.objects, originalSkills);
store.update(workspace => workspace.objects.push({ key: 'skill:2', kind: 'skill', name: '无条件测试', effects: [{ effect: 'base', args: { N: '1' } }] }));
openInstanceEditor(store, 'skill:2', 0);
assert.ok(document.querySelector('.modal [data-effect-key="base"]').classList.contains('active'), '无条件引用可以直接选择');
assert.ok(document.querySelector('.modal [data-effect-outcome] .effect-condition-tag'));
click(document.querySelector('.modal'), '取消');
store.undo();
store.update(workspace => {
  const action = { name: '使对手获得N印记M点', blocks: [] };
  workspace.skillEffects.push(
    createEffect({ ...action, key: 'grant_base', params: [{ key: 'N', type: 'buff' }, param('M')] }),
    createEffect({ ...action, key: 'grant_condition', conditions: ['自身具有X印记不低于A个'],
      params: [{ key: 'X', type: 'buff' }, { key: 'N', type: 'buff' }, param('A'), param('M')] }),
  );
  workspace.objects.push({ kind: 'buff', key: 'buff:00002', name: '条件印记', effects: [] },
    { kind: 'skill', key: 'skill:3', name: '印记动作测试', effects: [
      { effect: 'grant_condition', args: { X: 'buff:00002', N: 'buff:00001', A: '2', M: '35' } },
    ] });
});
openInstanceEditor(store, 'skill:3', 0);
document.querySelector('.modal [data-effect-key="grant_base"]').click();
click(document.querySelector('.modal'), '保存');
assert.deepEqual(store.ws.objects.find(object => object.key === 'skill:3').effects[0],
  { effect: 'grant_base', args: { N: 'buff:00001', M: '35' } }, '切换无额外条件保留动作印记 N 和点数 M，移除条件印记 X 和数量 A');
store.undo();
store.undo();
const demo = loadWorkspaceFromArg(process.argv[2] || new URL('../client/data/demo.json', import.meta.url));
const skillEffects = demo.skillEffects;
const skillGroups = {
  onTurnStart: 'turn-start-this',
  onSkillAttr: 'skill-attribute-this', onSkillDefault: 'skill-default-this',
  onDamageAttr: 'damage-attribute-this', onPetAttr: 'pet-attribute-this',
};
const skillAttrGroup = effect => skillGroups[effect.blocks.find(block => block.args.target === 'this' && Object.hasOwn(skillGroups, block.hook))?.hook];
assert.deepEqual(EFFECT_ACTION_KEYS, ['N', 'M', 'L', 'K', 'J']);
assert.deepEqual(EFFECT_CONDITION_REF_KEYS, ['X', 'Y', 'Z', 'W', 'V', 'U']);
assert.deepEqual(EFFECT_CONDITION_NUMBER_KEYS, ['A', 'B', 'C', 'D', 'E', 'F']);
const levelChance = skillEffects.find(effect => effect.key === 'level_above_chance_buff_apply_opponent');
assert.equal(levelChance.name, '使对手获得N印记');
assert.deepEqual(levelChance.conditions, ['概率R%，等级大于对手则S%']);
assert.deepEqual(levelChance.params.map(param => param.key), ['N', 'R', 'S']);
for (const [key, name] of [['opponent_type_power_multiplier', '威力N倍'], ['opponent_type_sure_hit', '必中']]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, name);
  assert.deepEqual(effect.conditions, ['对手属性为XYZW']);
  assert.deepEqual(effect.params.filter(param => param.type === 'petType').map(param => param.key), ['X', 'Y', 'Z', 'W']);
  assert.equal(effect.group, skillAttrGroup(effect));
}
for (const [key, name, condition, values, params] of [
  ['consume_self_buff_convert_to_buff', '使自身获得N印记M回合L点', '消耗自身X印记', { M: '等值' }, ['X', 'N', 'L']],
  ['clear_self_buff_apply_opponent_value_rounds', '使对手获得N印记M回合L点', '清空自身X印记', { M: '等值加默认回合' }, ['X', 'N', 'L']],
  ['clear_self_buff_damage_restore_per_count', '恢复自身体力N点', '清空自身X印记', { N: '造成伤害A/B乘等值' }, ['X', 'A', 'B']],
]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, name); assert.deepEqual(effect.conditions, [condition]);
  assert.deepEqual(effect.values, values); assert.deepEqual(effect.params.map(param => param.key), params);
  assert.equal(effect.group, skillAttrGroup(effect));
}
for (const [key, name, condition, values] of [
  ['clear_opponent_buff_count_restore', '恢复自身体力N点', '清空对手X印记', { N: '等值A倍' }],
  ['clear_opponent_buff_critical_rate_per_count', '暴击率增加N%', '清空对手X印记', { N: '等值A倍' }],
  ['clear_opponent_buff_combo_per_count', '连击加N次', '清空对手X印记', { N: '等值A倍' }],
  ['clear_opponent_buff_power_per_count', '威力加N点', '清空对手X印记', { N: '等值A倍' }],
  ['clear_self_buff_power_per_count', '威力加N点', '清空自身X印记', { N: '等值A倍' }],
  ['clear_self_anger_bonus_damage', '附加N点固伤', '清空自身怒气', { N: '等值' }],
  ['clear_self_buff_value_bonus_damage', '附加N点伤害', '清空自身X印记数值', { N: '等值' }],
  ['clear_buff_apply_self_value_per_count', '使自身获得N印记M点数', '清空自身X印记数值', { M: '等值A倍' }],
]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, name);
  assert.deepEqual(effect.conditions, [condition]);
  assert.deepEqual(effect.values, values);
  assert.equal(effect.group, skillAttrGroup(effect));
}
for (const [key, condition] of [
  ['self_buff_chance_up', 'R%概率，自身具有X印记为S%'],
  ['consume_self_buff_chance_up', 'R%概率，消耗自身X印记为S%'],
]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, '使对手获得N印记');
  assert.deepEqual(effect.conditions, [condition]);
  assert.deepEqual(effect.params.map(param => param.key), ['N', 'X', 'R', 'S']);
  assert.equal(effect.group, skillAttrGroup(effect));
  assert.equal(effectOutcomeKey(effect), effectOutcomeKey(skillEffects.find(item => item.key === 'buff_apply_opponent')));
}
const clearRounds = skillEffects.find(effect => effect.key === 'clear_self_buff_set_opponent_buff_round');
assert.equal(clearRounds.name, '使对手N印记回合为M');
assert.deepEqual(clearRounds.conditions, ['清空自身X印记']);
assert.deepEqual(clearRounds.params.map(param => param.key), ['X', 'N', 'M']);
const perHit = skillEffects.find(effect => effect.key === 'per_hit_chance_buff');
assert.equal(perHit.name, '使对手获得N印记');
assert.deepEqual(perHit.conditions, ['每次连击R%概率']);
assert.deepEqual(perHit.params.map(param => [param.key, param.type]), [['N', 'buff'], ['R', 'default']]);
assert.equal(perHit.blocks[0].hook, 'onSkillDefault');
for (const [key, name] of [['repeat_last_skill_effects', '回忆重现'], ['opponent_hp_floor', '手下留情'],
  ['ignore_miss_self_buff_count', '无视miss，使自身获得N印记M个']]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, name);
  assert.equal(effect.group, skillAttrGroup(effect));
}
const failedConsume = skillEffects.find(effect => effect.key === 'consume_self_buff_value_fail_damage_down');
assert.equal(failedConsume.name, '造成伤害减少N%');
assert.deepEqual(failedConsume.conditions, ['消耗自身X印记A点失败']);
assert.deepEqual(failedConsume.params.map(param => param.key), ['X', 'A', 'N']);
for (const key of ['no_battle_effect', 'not_implemented']) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.ok(effect, key);
  assert.doesNotMatch(effect.name, /^【/);
  assert.equal(effect.group, 'skill-empty-effect');
  assert.deepEqual(effect.params, []);
  assert.deepEqual(effect.blocks, []);
}
for (const [key,name,conditions] of [
  ['acting_first_self_buff','使自身获得N印记',['先出手']],
  ['switched_in_first_use_power','威力N倍',['替换上场首次使用']],
  ['first_turn_power','威力N倍',['首次登场回合']],
  ['missed_skill_power_multiplier','威力N倍',['X技能上次未命中']],
  ['missed_skill_buff_apply_self','使自身获得N印记',['X技能上次未命中']],
  ['last_damage_lt_150_sure_critical','必定暴击',['上回合造成伤害小于A点']],
  ['last_damage_gt_150_damage_pct_up','造成伤害增加N%',['上回合造成伤害大于A点']],
  ['combo_3_damage_hp_restore_ratio','恢复造成伤害N/M体力',['本轮次连击A次']],
  ['combo_3_bonus_damage','附加N点固伤',['本轮次连击A次']],
  ['combo_3_buff_apply_opponent','使对手获得N印记',['本轮次连击A次']],
  ['combo_3_self_special_attack_up','强化自身特攻N级',['本轮次连击A次']],
  ['used_before_buff_apply_opponent','使对手获得N印记',['使用A次']],
]) {
  const effect=skillEffects.find(effect=>effect.key===key);
  assert.equal(effect.name,name);assert.deepEqual(effect.conditions,conditions);
  assert.equal(effect.group, skillAttrGroup(effect));
}
for (const [key, name] of [
  ['self_damage_ratio_on_deal', '承受N%自损伤害'], ['copy_opponent_boosts', '复制对手强化'], ['clear_self_debuffs', '解除自身弱化'],
]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, name);
  assert.equal(Object.hasOwn(effect, 'conditions'), false);
  assert.equal(effect.group, skillAttrGroup(effect));
}
const clearWeakness = skillEffects.find(effect => effect.key === 'clear_self_debuffs');
const clearWeaknessRow = effectOutcomeRows(skillEffects).find(row => row.group === effectOutcomeKey(clearWeakness));
const clearWeaknessCard = effectOutcomeCard(clearWeaknessRow, { selectedKey: clearWeakness.key, onSelect: () => {} });
const clearWeaknessLabels = [...clearWeaknessCard.querySelectorAll('.effect-condition-label')].map(label => label.textContent);
assert.equal(clearWeaknessLabels[0], '无额外条件');
for (const expectedLabel of ['无额外条件', '自身具有X印记']) assert.ok(clearWeaknessLabels.includes(expectedLabel), expectedLabel);
for (const [key, name, params] of [
  ['change_weather', '使环境变为N天气', [['N', 'weather']]],
  ['chance_weather_otherwise', '使环境变为NM天气之一', [['N', 'weather'], ['M', 'weather']]],
  ['clear_self_abnormal', '解除自身不良', []],
  ['transfer_self_abnormal', '转移自身不良', []],
]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, name);
  assert.deepEqual(effect.params.map(param => [param.key, param.type]), params);
  assert.equal(effect.group, skillAttrGroup(effect));
  assert.equal(Object.hasOwn(effect, 'conditions'), false);
}
const damageRows = effectOutcomeRows(skillEffects);
for (const [name, keys] of [
  ['造成伤害增加N%', ['damage_pct_up', 'oppo_hp_lt_ratio_damage_pct_up', 'acting_last_damage_pct_up', 'acting_first_damage_pct_up',
    'self_has_buff_damage_pct_up', 'chance_damage_pct_up', 'consecutive_hit_damage', 'last_damage_gt_150_damage_pct_up']],
  ['造成伤害减少N%', ['self_has_buff_damage_pct_down', 'consume_self_buff_value_fail_damage_down', 'consecutive_hit_side_effect_damage_down']],
  ['造成伤害不低于N点', ['damage_minimum', 'self_has_buff_damage_minimum']],
]) {
  const row = damageRows.find(row => row.name === name);
  assert.ok(row, name);
  const rowKeys = row.variants.map(effect => effect.key);
  for (const key of keys) assert.ok(rowKeys.includes(key), `${name} includes ${key}`);
}
assert.deepEqual(skillEffects.find(effect => effect.key === 'oppo_hp_lt_ratio_damage_pct_up').conditions, ['对手体力小于A/B']);
assert.deepEqual(skillEffects.find(effect => effect.key === 'chance_damage_pct_up').conditions, ['概率R%']);
for (const [key, name, keys] of [
  ['buff_apply_three_opponent', '使对手获得NML印记', ['N', 'M', 'L']],
  ['buff_apply_two_self', '使自身获得NM印记', ['N', 'M']],
  ['random_opponent_buff_three', '使对手获得NML印记之一', ['N', 'M', 'L']],
  ['chance_self_buff_otherwise', '使自身获得NM印记之一', ['N', 'M']],
]) {
  const effect = skillEffects.find(effect => effect.key === key);
  assert.equal(effect.name, name);
  assert.deepEqual(effect.params.map(param => [param.key, param.type]), keys.map(key => [key, 'buff']));
  assert.equal(Object.hasOwn(effect, 'conditions'), false);
  assert.equal(effect.group, skillAttrGroup(effect));
}
const costEffects = skillEffects.filter(effect => ['opponent_has_buff_no_anger_cost', 'self_has_buff_count_no_anger_cost',
  'acting_first_chance_no_anger_cost'].includes(effect.key));
assert.equal(costEffects.length, 3);
assert.ok(costEffects.every(effect => effect.name === '技能不消耗怒气'));
assert.equal(new Set(costEffects.map(effect => effectOutcomeKey(effect))).size, 1, '三种技能免怒气条件聚合在同一效果下');
assert.deepEqual(costEffects.find(effect => effect.key === 'acting_first_chance_no_anger_cost').conditions, ['先出手', '概率R%']);
const chanceCombo = skillEffects.find(effect => effect.key === 'opponent_has_buff_chance_multi_hit');
assert.equal(chanceCombo.name, '连击N次');
assert.deepEqual(chanceCombo.conditions, ['对手具有X印记', '概率R%']);
assert.equal(skillEffects.find(effect => effect.key === 'opponent_has_buff_opponent_special_attack_down').name, '弱化对手特攻N级');
assert.equal(Object.hasOwn(skillEffects.find(effect => effect.key === 'ignore_opponent_shield'), 'conditions'), false);
const healBase = skillEffects.find(effect => effect.key === 'damage_hp_restore_ratio');
assert.equal(healBase.name, '恢复造成伤害N/M体力');
const healRow = effectOutcomeRows(skillEffects).find(row => row.group === effectOutcomeKey(healBase));
const healRowKeys = healRow.variants.map(effect => effect.key);
for (const key of ['damage_hp_restore_ratio', 'opponent_has_buff_damage_hp_restore_ratio', 'combo_3_damage_hp_restore_ratio', 'self_has_buff_damage_hp_restore_ratio']) {
  assert.ok(healRowKeys.includes(key), key);
}
const healCard = effectOutcomeCard(healRow, { selectedKey: healBase.key, onSelect: () => {} });
const healLabels = [...healCard.querySelectorAll('.effect-condition-label')].map(label => label.textContent);
assert.equal(healLabels[0], '无额外条件');
for (const expectedLabel of ['无额外条件', '对手具有X印记', '本轮次连击A次', '自身具有X印记']) {
  assert.ok(healLabels.includes(expectedLabel), expectedLabel);
}
for (const [key, conditions] of [
  ['opponent_has_buff_chance_buff_apply_opponent', ['对手具有X印记', '概率R%']],
  ['oppo_hp_lt_ratio_chance_buff_apply_opponent', ['对手体力小于A/B', '概率R%']],
  ['self_has_buff_count_chance_buff_apply_opponent', ['自身具有X印记不低于A个', '概率R%']],
  ...['chance_buff_apply_opponent', 'chance_buff_value_opponent'].map(key => [key, ['概率R%']]),
]) assert.deepEqual(skillEffects.find(effect => effect.key === key).conditions, conditions);
const probabilityGrant = skillEffects.find(effect => effect.key === 'opponent_has_buff_chance_buff_apply_opponent');
const grantRow = effectOutcomeRows(skillEffects).find(row => row.group === effectOutcomeKey(probabilityGrant));
assert.ok(grantRow.variants.some(effect => effect.key === 'buff_apply_opponent'), '概率版本与无条件印记动作聚合在同一组');
const grantCard = effectOutcomeCard(grantRow, { selectedKey: probabilityGrant.key, onSelect: () => {} });
assert.equal(grantCard.querySelector(`[data-effect-key="${probabilityGrant.key}"] .effect-condition-label`).textContent,
  '对手具有X印记 & 概率R%', '独立保存的复合条件在一个标签中用 & 展示');
const addedDamage = skillEffects.find(effect => effect.key === 'opponent_buff_bonus_damage');
assert.equal(addedDamage.name, '附加N点伤害');
assert.deepEqual(addedDamage.conditions, ['对手具有X印记']);
assert.deepEqual(effectOutcomeRows([addedDamage])[0].variants.map(effect => effect.key), [addedDamage.key],
  '新聚合只有实际存在的印记条件版本，不生成无额外条件版本');
for (const effect of skillEffects) {
  for (const condition of effect.conditions || []) {
    assert.doesNotMatch(condition, /时$|触发$/, effect.key);
    if (condition.includes('%')) assert.match(condition,
      /^(?:概率[RS]%|每次连击R%概率(?:，佩戴X纹章加A%)?|R%概率，(?:自身具有|消耗自身)X印记为S%|概率R%，(?:等级大于对手则S%|佩戴X纹章加A%|自身X印记与佩戴Y纹章加A%)|佩戴Z纹章概率加A%)$/, effect.key);
  }
  if (effect.role === 'gate') {
    const numeric = effect.params.filter(param => param.type === 'default' && !['R', 'S'].includes(param.key));
    const refParams = effect.params.filter(param => param.type !== 'default');
    assert.deepEqual(numeric.map(param => param.key), EFFECT_CONDITION_NUMBER_KEYS.slice(0, numeric.length), effect.key);
    assert.deepEqual(refParams.map(param => param.key), EFFECT_CONDITION_REF_KEYS.slice(0, refParams.length), effect.key);
    continue;
  }
  // 命名动作（如“手下留情”）不必在标题内插数值，N/M/L/K/J 仍是动作参数。
  const actionParams = effect.params.filter(param => EFFECT_ACTION_KEYS.includes(param.key) || effect.name.includes(param.key));
  assert.ok(actionParams.length <= EFFECT_ACTION_KEYS.length, effect.key);
  const actionKeys = actionParams.map(param => param.key);
  assert.deepEqual(actionKeys, EFFECT_ACTION_KEYS.filter(key => actionKeys.includes(key)), effect.key);
  const slots = EFFECT_ACTION_KEYS.filter(key => actionKeys.includes(key) || Object.hasOwn(effect.values || {}, key));
  assert.deepEqual(slots, EFFECT_ACTION_KEYS.slice(0, slots.length), effect.key);
  const sourceText = Object.values(effect.values || {}).join(' ');
  const conditionParams = effect.params.filter(param => !actionParams.includes(param) && !sourceText.includes(param.key));
  const numeric = conditionParams.filter(param => param.type === 'default' && !['R', 'S'].includes(param.key));
  const refParams = effect.params.filter(param => !actionParams.includes(param) && param.type !== 'default');
  assert.deepEqual(numeric.map(param => param.key), EFFECT_CONDITION_NUMBER_KEYS.slice(0, numeric.length), effect.key);
  assert.deepEqual(refParams.map(param => param.key), EFFECT_CONDITION_REF_KEYS.slice(0, refParams.length), effect.key);
}
for (const collection of ['skills', 'buffs', 'emblems', 'features', 'weathers', 'systemEffects']) {
  for (const object of demo[collection]) for (const item of object.effects) {
    for (const entry of [item, ...(item.then || []), ...(item.else || [])]) {
      const effect = skillEffects.find(effect => effect.key === entry.effect);
      if (effect) assert.deepEqual(Object.keys(entry.args).sort(), effect.params.map(param => param.key).sort(), `${object.key}/${effect.key}`);
    }
  }
}
for (const [key, name] of [
  ['priority_down', '后制减N'], ['priority_up', '先制加N'], ['opponent_rage_restore', '恢复对手怒气N点'],
  ['self_rage_restore', '恢复自身怒气N点'], ['self_spk_spf_up', '强化自身双特N级'], ['opponent_spk_spf_down', '弱化对手双特N级'],
  ['self_has_buff_power_add', '威力加N点'],
]) assert.equal(skillEffects.find(effect => effect.key === key).name, name);
assert.deepEqual(skillEffects.find(effect => effect.key === 'opponent_has_buff_count_sure_critical').conditions, ['对手具有X印记不低于A个']);
assert.deepEqual(skillEffects.find(effect => effect.key === 'self_any_three_buffs_power_multiplier').conditions, ['自身具有XYZ印记任一']);
console.log('✓ 二星条件标签、复合条件拼接、独立引用、搜索、表单增删、撤销与导入导出通过');
dom.window.close();
