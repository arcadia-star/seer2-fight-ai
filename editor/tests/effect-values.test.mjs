import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';
import { JSDOM } from 'jsdom';
import { createWorkspace, createEffect, effectValues, effectDescription, effectVariantLabels, effectOutcomeKey,
  renderInstance, renderObject, validateEffect, validateInstance, EFFECT_ACTION_KEYS } from '../client/src/model.js';
import { effectOutcomeRows } from '../client/src/ui/virtual-list.js';

const demo = loadWorkspaceFromArg(process.argv[2] || new URL('../client/data/demo.json', import.meta.url));
const demoWs = createWorkspace(demo);
const referenceChoice = demoWs.skillEffects.find(effect => effect.key === 'chance_buff_else_buff');
assert.equal(referenceChoice.name, '使对手获得N印记');
assert.deepEqual(effectValues(referenceChoice), { N: 'X，R%概率，否则Y' });
assert.deepEqual(referenceChoice.params.map(param => param.key), ['X', 'Y', 'R'], '取值槽位 N 不成为真实参数');
assert.equal(referenceChoice.blocks[0].code, 'if(rand100($R)){\n    oppo.attachBuff($X)\n}else{\n    oppo.attachBuff($Y)\n}',
  '取值说明不重写分支实现');
const buffGrant = demoWs.skillEffects.find(effect => effect.key === 'buff_apply_opponent');
assert.equal(effectOutcomeKey(referenceChoice), effectOutcomeKey(buffGrant), '引用类型的择一取值与印记动作聚合');
const extendedChoice = createEffect({ ...referenceChoice, values: { N: 'V，R%概率，否则U' },
  params: [{ key: 'V', type: 'buff' }, { key: 'U', type: 'buff' }, { key: 'R', type: 'default' }] });
assert.equal(effectOutcomeKey(extendedChoice), effectOutcomeKey(buffGrant), '第五、第六个条件引用也支持择一取值聚合');
assert.deepEqual(effectVariantLabels(referenceChoice), ['N＝X，R%概率，否则Y']);
const referenceChoiceRows = effectOutcomeRows([buffGrant, referenceChoice]);
assert.equal(referenceChoiceRows.length, 1);
assert.deepEqual(referenceChoiceRows[0].variants.map(effect => effect.key).sort(), [buffGrant.key, referenceChoice.key].sort());
const mixedChoice = createEffect({ ...referenceChoice, params: [
  { key: 'X', type: 'buff' }, { key: 'Y', type: 'skill' }, { key: 'R', type: 'default' },
] });
assert.notEqual(effectOutcomeKey(mixedChoice), effectOutcomeKey(buffGrant), '不同引用类型不混合聚合');
const choicePreview = renderInstance(demoWs, { kind: 'skill' }, { effect: referenceChoice.key,
  args: { X: 'buff:00004', Y: 'buff:03145', R: '30' } });
assert.doesNotMatch(choicePreview.text, /获得N印记/);
assert.ok(choicePreview.text.includes('30%概率'));
assert.ok(choicePreview.text.includes('否则'));
const ignoreMiss = demo.skillEffects.find(effect => effect.key === 'ignore_miss_opponent_hp_loss');
assert.equal(ignoreMiss.name, '无视miss，使对手失去N点体力');
assert.deepEqual(ignoreMiss.values, { N: '对手当前体力A/B，最多C点' });
assert.deepEqual(ignoreMiss.params.map(param => param.key), ['A', 'B', 'C']);
assert.equal(ignoreMiss.group, 'skill-default-this');
assert.deepEqual(ignoreMiss.blocks.map(block => [block.hook, block.args]), [['onSkillDefault', { target: 'this', when: 'any' }]]);
assert.deepEqual(validateEffect(demoWs, demoWs.skillEffects.find(effect => effect.key === ignoreMiss.key)), []);
const looseSkill = demo.skills.find(skill => skill.key === 'skill:10704');
assert.equal(typeof looseSkill.reviewed, 'boolean');
assert.deepEqual(looseSkill.effects[0].args, { A: '1', B: '8', C: '400' });
const looseBlock = renderInstance(demoWs, { kind: 'skill' }, looseSkill.effects[0]).blocks[0];
assert.equal(looseBlock.hook.code, 'onSkillDefault');
assert.deepEqual(looseBlock.hookArgs, { target: 'this', when: 'any' });
for (const hp of [0, 80, 3200, 8000]) {
  const oppo = { hp };
  vm.runInNewContext(looseBlock.code, { oppo, min: Math.min });
  assert.equal(oppo.hp, hp - Math.min(hp / 8, 400));
}
const looseBuff = demoWs.skillEffects.find(effect => effect.key === 'ignore_miss_self_buff_count');
assert.equal(looseBuff.name, '无视miss，使自身获得N印记M个');
assert.deepEqual(looseBuff.params.map(param => [param.key, param.type]), [['N', 'buff'], ['M', 'default']]);
assert.equal(looseBuff.blocks[0].hookCode, 'onSkillDefault');
assert.deepEqual(looseBuff.blocks[0].hookArgs, { target: 'this', when: 'any' });
assert.deepEqual(validateEffect(demoWs, looseBuff), []);
const conditionalBoost = demoWs.skillEffects.find(effect => effect.key === 'consume_self_buff_all_self_special_attack_up');
assert.equal(conditionalBoost.name, '强化自身特攻N级');
assert.deepEqual(effectValues(conditionalBoost), { N: 'A，消耗自身X印记成功则B' });
assert.deepEqual(conditionalBoost.params.map(param => param.key), ['X', 'A', 'B']);
assert.equal(effectDescription(conditionalBoost), '强化自身特攻「A，消耗自身X印记成功则B」级');
assert.equal(conditionalBoost.blocks.length, 1);
assert.equal(conditionalBoost.blocks[0].hookCode, 'onSkillDefault');
assert.deepEqual(validateEffect(demoWs, conditionalBoost), []);
const cases = [
  ['opponent_anger_bonus_damage', '附加对手怒气值的固伤', [], {}, 'changeAttr(add, value = () => oppo.anger);'],
  ['opponent_max_hp_bonus_damage', '附加对手最大体力X/Y的固伤', ['X','Y'], {X:'6',Y:'100'}, 'changeAttr(add, value = () => oppo.mhp * $X / $Y);'],
  ['anger_difference_damage', '附加双方怒气差的固伤', [], {}, 'changeAttr(add, value = () => abs(self.anger - oppo.anger));'],
  ['self_hp_bonus_damage_ratio', '附加自身当前体力值Y/Z的固伤', ['Y','Z'], {Y:'1',Z:'6'}, 'changeAttr(add, value = () => self.hp * $Y / $Z);'],
  ['self_spf_bonus_damage_ratio', '附加自身特防值Y/Z的固伤', ['Y','Z'], {Y:'1',Z:'6'}, 'changeAttr(add, value = () => self.spf * $Y / $Z);'],
  ['self_spk_bonus_damage_ratio', '附加自身特攻值X/Y的固伤', ['X','Y'], {X:'1',Y:'6'}, 'changeAttr(add, value = () => self.spk * $X / $Y);'],
  ['self_buff_round_combo', '连击数为自身X印记回合', ['X'], {X:'buff:03079'}, 'changeAttr(set, value = () => self.buff($X).round)'],
];
const rows = effectOutcomeRows(demoWs.skillEffects);
const groupsByHook = { onSkillAttr: 'skill-attribute-this', onSkillDefault: 'skill-default-this', onDamageAttr: 'damage-attribute-this' };
for (const [key, description, params, args, code] of cases) {
  const raw = demo.skillEffects.find(effect => effect.key === key);
  const effect = demoWs.skillEffects.find(effect => effect.key === key);
  assert.equal(raw.group, groupsByHook[raw.blocks[0].hook]);
  assert.equal(raw.blocks.length,1); assert.equal(raw.blocks[0].code,code,'matches the current effect implementation '+key);
  assert.deepEqual(raw.params.map(param=>param.key),params,'no virtual N added '+key);
  assert.deepEqual(validateEffect(demoWs,effect),[]);
  assert.deepEqual(validateInstance(demoWs,{effect:key,args}),[]);
  assert.equal(effectDescription(effect),description);
  const base = demoWs.skillEffects.find(item=>item.name===effect.name&&!item.conditions?.length&&!Object.keys(effectValues(item)).length);
  assert.ok(base,key+' real fixed-value variant exists');
  assert.equal(effectOutcomeKey(effect),effectOutcomeKey(base));
  const group=rows.find(row=>row.group===effectOutcomeKey(effect));
  assert.equal(group.baseEffect.key,base.key);
  assert.equal(group.variants.filter(item=>item.key===key).length,1);
  assert.equal(group.variants.filter(item=>!effectVariantLabels(item).length).length,1);
  const rendered=renderInstance(demoWs,{}, {effect:key,args});
  assert.ok(!rendered.text.includes('N'),key+' source text replaces virtual slot');
  assert.equal(rendered.blocks[0].code.includes('$'),false);
}
const ratioInstance={effect:'opponent_max_hp_bonus_damage',args:{X:'6',Y:'100'}};
for (const key of ['anger_difference_damage', 'anger_difference_power']) {
  const block = renderInstance(demoWs, {}, { effect: key, args: {} }).blocks[0];
  assert.match(block.code, /abs\(self\.anger - oppo\.anger\)/);
  for (const [selfAnger, oppoAnger] of [[0, 0], [0, 100], [100, 0], [35, 70], [70, 35]]) {
    const changes = [];
    const apply = (operation, value) => changes.push([operation, value]);
    const context = { self: { anger: selfAnger }, oppo: { anger: oppoAnger },
      abs: Math.abs, add: 'add', changeAttr: apply };
    installSkillAttr(context);
    vm.runInNewContext(lowerBuffMethodCalls(block.code), context);
    const difference = selfAnger - oppoAnger;
    assert.deepEqual(changes, [['add', Math.max(difference, 0) + Math.max(-difference, 0)]], key);
  }
}
for (const [key, description] of [
  ['anger_difference_power','威力加双方怒气差点'],
  ['opponent_buff_round_power','威力加对手X印记回合A倍点'],
  ['self_buff_round_criticalPct','暴击率增加自身X印记回合A倍%'],
  ['self_buff_round_hitPct','命中率增加自身X印记回合A倍%'],
  ['oppo_hp_ge_ratio_max_hp_bonus_damage_cap','对手满体力，附加「对手最大体力A/B，最多C」的伤害'],
  ['self_buff_value_max_hp_ratio','使自身获得N印记最大体力A/B点'],
  ['opponent_two_buffs_power','对手具有X印记，威力「A，对手具有Y印记时为B」倍'],
  ['multi_hit_if_opponent_buff','连击数为「A，对手具有X印记时为B」'],
  ['self_buff_bonus_damage','附加「A，自身具有X印记时为B」的固伤'],
  ['self_max_hp_restore_plus_buff_value','恢复自身体力「自身最大体力A/B，额外加自身X印记点数」点'],
  ['hp_threshold_restore','恢复自身体力「A，自身体力小于B%时为C，否则小于D%时为E」点'],
  ['self_has_buff_apply_self_max_hp_ratio','自身具有X印记，使自身获得N印记最大体力A/B点'],
  ['self_spf_stage_power','威力加自身特防强化等级A倍点'],
  ['opponent_spf_stage_power','威力加对手特防强化A倍点'],
  ['opponent_spk_stage_power','威力加对手特攻强化A倍点'],
  ['opponent_def_stage_power','威力加对手物防强化A倍点'],
  ['opponent_atk_stage_power','威力加对手物攻强化A倍点'],
  ['opponent_spd_stage_power','威力加对手速度强化A倍点'],
  ['opponent_boosts_critical_rate','暴击率增加对手能力强化A倍%'],
  ['self_weight_bonus_damage','附加自身总体重值的固伤'],
  ['opponent_weight_damage','造成对手总体重的伤害'],
  ['opponent_weight_bonus_damage','附加对手总体重的伤害'],
]) {
  const effect=demoWs.skillEffects.find(effect=>effect.key===key);
  assert.equal(effect.group, groupsByHook[effect.blocks[0].hookCode]);
  assert.equal(effectDescription(effect),description);
  assert.deepEqual(validateEffect(demoWs,effect),[]);
  const peer=demoWs.skillEffects.find(item=>item.key!==key&&item.name===effect.name&&!Object.keys(effectValues(item)).length);
  if (peer) assert.equal(effectOutcomeKey(effect),effectOutcomeKey(peer));
  else {
    assert.equal(key,'opponent_weight_damage');
    const group=rows.find(row=>row.group===effectOutcomeKey(effect));
    assert.equal(group.baseEffect,undefined,'不虚构造成伤害的固定值版本');
    assert.ok(group.variants.length>=1);
  }
}
for (const [key,name] of [
  ['opponent_buff_count_set','使对手N印记数量为M'],
  ['opponent_buff_round_add','使对手N印记回合加M'],
  ['opponent_buff_count_multiplier','使对手N印记数量翻倍'],
]) assert.equal(demoWs.skillEffects.find(effect=>effect.key===key).name,name);
assert.equal(demoWs.skillEffects.find(effect=>effect.key==='opponent_gender_atk_def_down').name,'弱化对手双物N级');
assert.equal(demoWs.skillEffects.find(effect=>effect.key==='self_gender_atk_def_up').name,'强化自身双物N级');
assert.equal(effectDescription({name:'附加N点伤害',values:{N:'对手最大体力A/B,最多C'}}),'附加「对手最大体力A/B,最多C」的伤害');
assert.equal(renderInstance(demoWs,{},ratioInstance).text,'附加对手最大体力6/100的固伤');
assert.match(renderObject(demoWs,{kind:'skill',key:'skill:10593',effects:[ratioInstance]}),/\/\/附加对手最大体力6\/100的固伤/);
assert.deepEqual(effectValues({values:{L:' tail ',N:' source ',M:'',X:'ignored'}}),{N:'source',L:'tail'});
assert.deepEqual(effectValues({values:{J:' fifth ',K:' fourth ',N:' first ',Q:'ignored'}}),{N:'first',K:'fourth',J:'fifth'});
for (const key of ['K', 'J']) {
  assert.equal(effectDescription({name:`附加${key}点固伤`,values:{[key]:'对手怒气值'}}),'附加对手怒气值的固伤');
  assert.equal(effectDescription({name:`威力增加${key}点`,values:{[key]:'对手怒气值'}}),'附加对手怒气值的威力');
  assert.equal(effectDescription({name:`连击${key}次`,values:{[key]:'对手怒气值'}}),'连击数为对手怒气值');
}
assert.equal(effectDescription({name:'附加N点固伤',conditions:['先出手'],values:{N:'对手怒气值'}}),'先出手，附加对手怒气值的固伤');
assert.deepEqual(effectVariantLabels({conditions:['先出手'],values:{N:'对手怒气值'}}),['先出手','N＝对手怒气值']);
assert.ok(validateEffect(demoWs,createEffect({name:'附加N点固伤',values:{N:'对手怒气值'},params:[{key:'N'}]}))
  .some(item=>item.scope==='values'&&item.message.includes('重名')));

const p=key=>({key,type:'default',options:[]});
const block=code=>({hook:'onPetDamage',args:{target:'self',mode:'deal'},code});
const data={
  hooks:[{key:'onPetDamage',params:[{key:'target',type:'enum',options:['self','oppo']},{key:'mode',type:'enum',options:['deal','take']}]}],
  functions:[{key:'ctxChangeDamage',params:[{key:'operation',type:'enum',options:['add']},p('amount')]}],
  effects:[
    {key:'base',name:'附加N点固伤',stars:2,params:[p('N')],blocks:[block('ctxChangeDamage(add,$N)')]},
    {key:'anger',name:'附加N点固伤',values:{N:'对手怒气值'},stars:2,params:[],blocks:[block('ctxChangeDamage(add,oppo.anger)')]},
    {key:'ratio',name:'附加N点固伤',conditions:['先出手'],values:{N:'对手最大体力X/Y'},stars:2,params:[p('X'),p('Y')],blocks:[block('ctxChangeDamage(add,oppo.mhp*$X/$Y)')]},
  ],
  skills:[{key:'skill:1',name:'样例',tips:'描述',reviewed:true,effects:[{effect:'base',args:{N:'50'}},{effect:'anger',args:{}}]}],
};
const html=fs.readFileSync(new URL('../client/index.html',import.meta.url),'utf8').replace(/<script[\s\S]*?<\/script>/g,'');
const dom=new JSDOM(html,{url:'http://127.0.0.1:5178/#skill-effects',pretendToBeVisual:true});
const {window}=dom;
Object.assign(globalThis,{window,document:window.document,Node:window.Node,HTMLElement:window.HTMLElement,
  localStorage:window.localStorage,Event:window.Event,fetch:async()=>({ok:true,text:async()=>JSON.stringify(data)})});
const {store}=await import('../client/src/store.js'); await import('../client/src/ui/app.js');
await new Promise(resolve=>setTimeout(resolve,30));
const view=()=>document.querySelector('#view');
const row=key=>view().querySelector('[data-effect-key="'+key+'"]');
const click=(root,text)=>{const button=[...root.querySelectorAll('button')].find(button=>button.textContent===text);assert.ok(button,text);button.click();};
const type=(input,value)=>{assert.ok(input);input.value=value;input.dispatchEvent(new window.Event('input',{bubbles:true}));};
assert.equal(view().querySelectorAll('[data-effect-outcome]').length,1);
assert.equal(row('base').querySelector('.effect-condition-label').textContent,'无额外条件');
assert.equal(row('anger').querySelector('.effect-condition-label').textContent,'N＝对手怒气值');
assert.equal(row('ratio').querySelector('.effect-condition-label').textContent,'先出手 & N＝对手最大体力X/Y');
const originalObjects=structuredClone(store.ws.objects),original=structuredClone(store.ws.skillEffects.find(effect=>effect.key==='anger'));
row('anger').click();click(view(),'编辑');
type(document.querySelector('.modal input[placeholder="例如 对手怒气值"]'),'双方怒气差');
click(document.querySelector('.modal'),'取消');
assert.deepEqual(store.ws.skillEffects.find(effect=>effect.key==='anger'),original);
click(view(),'编辑');type(document.querySelector('.modal input[placeholder="例如 对手怒气值"]'),'双方怒气差');
click(document.querySelector('.modal'),'保存');
assert.equal(row('anger').querySelector('.effect-condition-label').textContent,'N＝双方怒气差');
assert.deepEqual(store.ws.skillEffects.find(effect=>effect.key==='anger').blocks,original.blocks);
assert.deepEqual(store.ws.skillEffects.find(effect=>effect.key==='anger').params,[]);
assert.deepEqual(store.ws.objects,originalObjects,'description editing does not modify confirmed applications');
store.undo();assert.deepEqual(store.ws.skillEffects.find(effect=>effect.key==='anger').values,{N:'对手怒气值'});
store.redo();assert.deepEqual(store.ws.skillEffects.find(effect=>effect.key==='anger').values,{N:'双方怒气差'});
store.undo();
const exported=store.exportJson(),saved=JSON.parse(exported);
assert.deepEqual(saved.skillEffects.find(effect=>effect.key==='anger').values,{N:'对手怒气值'});
assert.equal(Object.hasOwn(saved.skillEffects.find(effect=>effect.key==='base'),'values'),false);
assert.deepEqual(Object.keys(saved.skillEffects.find(effect=>effect.key==='ratio')).slice(0,4),['key','name','conditions','values']);
store.importJson(exported);assert.equal(store.exportJson(),exported);
assert.deepEqual(store.ws.objects,originalObjects);
type(view().querySelector('.search-input'),'对手怒气值');
assert.ok(row('anger'));assert.ok(row('base'),'search retains the real fixed-value variant');
assert.equal(row('base').querySelector('.effect-condition-label').textContent,'无额外条件');
row('anger').click();view().querySelector('[data-outcome-header]').click();
assert.equal(store.ui.selectedEffectId,'base','group title selects the real fixed-value variant');
type(view().querySelector('.search-input'),'附加N点固伤');
assert.ok(row('anger'),'canonical action is searchable even when full description expands N');
const {openInstanceEditor}=await import('../client/src/ui/instance-editor.js');
openInstanceEditor(store,'skill:1',0);
document.querySelector('.modal [data-effect-key="anger"]').click();
assert.equal(document.querySelector('.instance-editor-form h3').textContent,'附加对手怒气值的固伤');
assert.equal(document.querySelectorAll('.instance-editor-form input').length,0,'virtual N is not a parameter');
document.querySelector('.modal [data-effect-key="ratio"]').click();
assert.equal(document.querySelectorAll('.instance-editor-form input').length,2,'source ratio uses its original X/Y parameters');
document.querySelector('.modal [data-effect-key="base"]').click();
assert.equal(document.querySelectorAll('.instance-editor-form input').length,1);
document.querySelector('.modal [data-effect-key="anger"]').click();
click(document.querySelector('.modal'),'保存');
assert.deepEqual(store.ws.objects[0].effects[0],{effect:'anger',args:{}},'switching removes obsolete literal arguments');
store.undo();assert.deepEqual(store.ws.objects,originalObjects);
assert.match(fs.readFileSync(new URL('../client/src/ui/io-view.js',import.meta.url),'utf8'),/values\?: Partial<Record<'N' \| 'M' \| 'L' \| 'K' \| 'J', string>>/);
const fiveBase=createEffect({key:'five_base',name:'动作N/M/L/K/J',stars:2,params:EFFECT_ACTION_KEYS.map(p),blocks:[]});
const fiveValues=createEffect({key:'five_values',name:fiveBase.name,stars:2,params:['N','M','L'].map(p),
  values:{K:'自身怒气值',J:'对手怒气值'},blocks:[]});
assert.equal(effectOutcomeKey(fiveBase),effectOutcomeKey(fiveValues),'五个动作槽位的实际参数版与取值版聚合一致');
assert.deepEqual(validateEffect(demoWs,fiveValues),[]);
store.update(workspace=>workspace.skillEffects.push(fiveValues));
type(view().querySelector('.search-input'),fiveValues.name);
row('five_values').click();click(view(),'编辑');
const fiveInputs=[...document.querySelectorAll('.modal input[placeholder="例如 对手怒气值"]')];
assert.equal(fiveInputs.length,5,'编辑弹窗展示 N/M/L/K/J 五个取值槽位');
assert.equal(fiveInputs[3].value,'自身怒气值');assert.equal(fiveInputs[4].value,'对手怒气值');
type(fiveInputs[3],'自身最大体力');type(fiveInputs[4],'对手当前体力');
click(document.querySelector('.modal'),'保存');
const savedFive=JSON.parse(store.exportJson()).skillEffects.find(effect=>effect.key==='five_values');
assert.deepEqual(savedFive.values,{K:'自身最大体力',J:'对手当前体力'});
assert.deepEqual(savedFive.params.map(param=>param.key),['N','M','L'],'K/J 取值不变成额外的实际参数');
store.importJson(store.exportJson());
assert.deepEqual(store.ws.skillEffects.find(effect=>effect.key==='five_values').values,savedFive.values,'K/J 导入导出不丢失');
assert.deepEqual(store.ws.objects,originalObjects);
dom.window.close();
console.log('✓ 取值描述拼合、基础动作聚合、版本标签、搜索、编辑撤销、导入导出、参数切换与原代码保留通过');
