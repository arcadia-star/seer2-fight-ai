import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { createWorkspace, createBlock, effectGroups, normalizeWorkspace, validateEffect, validateBlock, validateInstance, renderInstance,
  renderObject, effectOutcomeKey, workspaceKeyIssues, EFFECT_ACTION_KEYS } from '../client/src/model.js';
import { getCompletions } from '../client/src/completion.js';
import { VARIABLES_TS } from '../client/src/battle-variables.js';
import { EVENT_GLOBALS } from '../client/src/event-types.js';
import { buffView, installExtendedFunctions, installPetBuffMethods, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';

const data = loadWorkspaceFromArg(process.argv[2] || new URL('../client/data/demo.json', import.meta.url));
const ws = createWorkspace(data);
const definitions = ws.buffEffects;
const buffs = ws.objects.filter(object => object.kind === 'buff');
assert.ok(buffs.length >= 1929);
assert.ok(definitions.length >= 187);
assert.ok(!definitions.some(effect=>/^【☀/.test(effect.name)));
const deferredEffect=definitions.find(effect=>effect.key==='buff_not_implemented');
assert.equal(deferredEffect.name,'暂未实现');
assert.equal(deferredEffect.group,'buff-empty-effect');
assert.deepEqual(deferredEffect.blocks,[]);
assert.deepEqual(buffs.filter(buff => buff.effects.some(item => item.effect === deferredEffect.key)), []);
const coreDomainIds = new Set([3081,3083,3084,3086,3087,3088,3089,3105,3106,3138,3139,3218,3219,3220,3221,3226,3227,3281,3282,3484,3485,3489,3490,3729,3730,3755,3756,3778,3779,3885,3886,3899,3900,3907,3908]);
const domains=buffs.filter(buff=>coreDomainIds.has(Number(buff.key.slice(5))));
assert.equal(domains.length,35);
assert.ok(!definitions.some(effect=>effect.key==='special_yite_domain'));
assert.ok(!definitions.some(effect=>effect.key.startsWith('buff_field_')));
const singleEffectDomains=new Map([
  [3220,{effect:'buff_evasion_up_value',args:{}}],
  [3221,{effect:'buff_evasion_up_value',args:{}}],
  [3226,{effect:'buff_bonus_damage',args:{N:'20'}}],
  [3227,{effect:'buff_bonus_damage',args:{N:'40'}}],
  [3907,{effect:'buff_round_absorb_opponent_anger',args:{N:'5'}}],
  [3908,{effect:'buff_round_absorb_opponent_anger',args:{N:'10'}}],
]);
for(const domain of domains){
  const single=singleEffectDomains.get(Number(domain.key.slice(5)));
  if(single) assert.deepEqual(domain.effects,[single],domain.key);
  else assert.equal(domain.effects.length,2,domain.key);
  for(const ref of domain.effects){
    const effect=definitions.find(effect=>effect.key===ref.effect);
    assert.ok(effect,ref.effect);
    assert.ok(!effect.conditions?.includes('自身施加'),ref.effect);
    assert.ok(effect.blocks.every(block=>!block.code.includes('buff.source')),ref.effect);
  }
}
assert.ok(buffs.every(buff => buff.reviewed !== true));
const authoredBuffs = buffs.filter(buff => buff.effects.length > 0);
assert.ok(authoredBuffs.length >= 245, 'authored buffs should include all 245 baseline buffs');
assert.deepEqual(workspaceKeyIssues(ws),[]);
for(const effect of definitions) {
  assert.deepEqual(validateEffect(ws,effect),[],effect.key);
  assert.ok(!effect.group || effectGroups('buff').some(group => group.value === effect.group), effect.key);
  assert.equal(Object.hasOwn(effect,'stars'),false);
  assert.ok(effect.params.every(param=>param.type!=='enum'),'no custom parameter enums: '+effect.key);
  const actionName=effect.name.replace('X技能','');
  const actionParams=effect.params.filter(param=>actionName.includes(param.key));
  assert.deepEqual(actionParams.map(param=>param.key),EFFECT_ACTION_KEYS.filter(key=>effect.name.includes(key)).filter(key=>effect.params.some(param=>param.key===key)),effect.key);
}
const translate = code => lowerBuffMethodCalls(code).replace(/\b(?:buff|skill|emblem|item|weather|system|petType|petSex|petCharacter|skillCategory|hurtCategory|hurtType|itemCategory):(\d+)/g,(_,id)=>String(Number(id)));
const validateObjItem = (obj, item) => item.effect !== undefined
  ? validateInstance(ws, item, obj)
  : validateBlock(ws, { params: [] }, item, { object: obj });
const blocksOfObjItem = (obj, item) => item.effect !== undefined
  ? renderInstance(ws, obj, item).blocks
  : [{ code: item.code }];
for(const buff of authoredBuffs)for(const item of buff.effects) {
  assert.deepEqual(validateObjItem(buff,item),[],buff.key);
  for(const block of blocksOfObjItem(buff,item)) new vm.Script(translate(block.code),{filename:buff.key+'/'+(item.effect||item.hookCode)});
}
const marker=definitions.find(effect=>effect.key==='buff_marker_only');
const sourceEffect=definitions.find(effect=>effect.key==='buff_critical_up_value');
assert.equal(effectOutcomeKey(sourceEffect),effectOutcomeKey(definitions.find(effect=>effect.key==='buff_critical_up')));
assert.equal(effectOutcomeKey(definitions.find(effect=>effect.key==='buff_reflect_value')),
  effectOutcomeKey(definitions.find(effect=>effect.key==='buff_reflect_ratio')));
assert.notEqual(effectOutcomeKey(sourceEffect, 'buff'),effectOutcomeKey(ws.skillEffects.find(effect=>effect.key==='critical_up')));
assert.ok(validateInstance(ws,{effect:sourceEffect.key,args:{}},{kind:'system'}).some(item=>item.message.includes('buff')));
assert.deepEqual(validateInstance(ws,{effect:'buff_critical_up',args:{N:'20'}},{kind:'system'}),[]);
assert.ok(validateInstance(ws,{effect:'buff_critical_up',args:{N:'20'}},{kind:'feature'}).some(item=>item.message.includes('分类')));
for (const kind of ['emblem', 'feature', 'weather']) {
  const collection = ws[`${kind}Effects`];
  assert.ok(collection.length > 0, `${kind}Effects should be populated`);
  for (const effect of collection) {
    assert.deepEqual(validateEffect(ws, effect), [], effect.key);
    assert.ok(effect.group && effectGroups(kind).some(group => group.value === effect.group), effect.key);
    assert.equal(Object.hasOwn(effect, 'stars'), false);
    assert.ok(effect.params.every(param => param.type !== 'enum'), 'no custom parameter enums: ' + effect.key);
    const actionName = effect.name.replace('X技能', '');
    const actionParams = effect.params.filter(param => actionName.includes(param.key));
    assert.deepEqual(actionParams.map(param => param.key), EFFECT_ACTION_KEYS.filter(key => effect.name.includes(key)).filter(key => effect.params.some(param => param.key === key)), effect.key);
  }
  const objects = ws.objects.filter(object => object.kind === kind);
  const authored = objects.filter(object => object.effects.length > 0);
  if (kind === 'weather') {
    assert.ok(objects.length > 0 && authored.length === objects.length, `${kind} objects should all have effects`);
  } else {
    assert.ok(authored.length >= (kind === 'feature' ? 80 : 81), `${kind} should keep all authored effects`);
  }
  for (const object of authored) for (const item of object.effects) {
    assert.deepEqual(validateObjItem(object, item), [], object.key);
    for (const block of blocksOfObjItem(object, item)) new vm.Script(translate(block.code), { filename: object.key + '/' + (item.effect || item.hookCode) });
  }
}
assert.equal(renderObject(ws,buffs.find(buff=>buff.key==='buff:03045')).includes('未定义'),false);

// Event payloads preserve local alias inference, scope restrictions and write permissions.
const defaultArgsFor = hook => hook === 'onPetAttr' ? { target: 'self', attr: 'evasionRate' }
  : hook === 'onSkillAttr' ? { target: 'self', attr: 'power' }
    : hook === 'onDamageAttr' ? { target: 'self', direction: 'taken', channel: 'any', stage: 'calculate' }
      : hook === 'onStateChange' ? { target: 'self', attr: 'hp', op: 'add', phase: 'before' }
        : hook === 'onBuffChange' ? { target: 'this', when: 'end', phase: 'after', attr: 'none', reason: 'round' }
          : hook === 'onTurnStart' ? { target: 'self' }
            : hook === 'onPetChange' ? { target: 'self', when: 'out', reason: 'any' } : {};
const check=(code,hook='onDamageAttr',effect=sourceEffect,object=null)=>validateBlock(ws,effect,createBlock({hook,code,args:defaultArgsFor(hook)}),{object});
const complete=(code,hook='onDamageAttr',effect=sourceEffect,object=null)=>getCompletions(ws,{code,cursor:code.length,hookCode:hook,hookArgs:defaultArgsFor(hook),effect,object}).items;
for(const [name,hook,field]of [['buff','onRoundEnd','count'],['currentAction','onPetAttr','category'],['eventSkill','onSkillAttr','category'],
  ['eventDamage','onDamageAttr','channel'],['eventStateChange','onStateChange','before'],['eventBuff','onBuffChange','id'],['actionEvent','onTurnStart','blocked']]){
  assert.ok(complete(name+'.',hook).some(item=>item.label===field),name);
  assert.deepEqual(check(`const event = ${name}; event.${field};`,hook),[],name);
  assert.ok(check(`${name} = 0;`,hook).some(item=>item.message.includes('只读')),name+' container');
}
for(const def of EVENT_GLOBALS.filter(def=>def.hooks)) {
  assert.ok(!complete(def.key,'onGameStart').some(item=>item.label===def.key));
  assert.ok(check(def.key+'.'+(def.key==='currentAction'?'id':def.key==='eventDamage'?'channel':def.key==='eventStateChange'?'before':def.key==='eventBuff'?'id':def.key==='actionEvent'?'blocked':'id'),'onGameStart').some(item=>item.severity==='error'));
}
assert.deepEqual(complete('buff.','onPetAttr',null,{kind:'skill'}),[]);
assert.ok(check('buff.count;','onPetAttr',null,{kind:'skill'}).some(item=>item.message.includes('印记上下文')));
for(const code of ['buff.count = 1;',"buff['round'] = 1;",'eventDamage.category = 1;',"eventDamage['critical'] = 1;"])
  assert.ok(check(code).some(item=>item.severity==='error'),code);
assert.ok(check('eventBuff.count = 10;','onBuffChange').some(item=>item.severity==='error'));
assert.deepEqual(check('self.hp -= eventBuff.count;','onBuffChange'),[]);
assert.ok(check('skill.id;','onSkillAttr').some(item=>item.message.includes('技能')));
assert.ok(check('dealHurt(self,oppo,10,buff);','onPetAttr').some(item=>item.severity==='error'));
assert.ok(check('self.attachBuff(buff:01003, 3);','onRoundEnd').some(item=>item.message.includes('可选参数须写成')));
assert.ok(VARIABLES_TS.includes('interface BuffContext'));
assert.ok(VARIABLES_TS.includes('interface EventDamageContext'));
assert.ok(complete('buff.id == ','onPetAttr').every(item=>item.label.startsWith('buff:')));
assert.ok(complete('currentAction.id == ','onPetAttr').every(item=>item.label.startsWith('skill:')));
assert.deepEqual(new Set(complete('currentAction.category == ','onPetAttr').map(item=>item.label)),new Set([1,2,4,80,81].map(n=>'skillCategory:'+n)));
assert.ok(complete('eventBuff.id == ', 'onBuffChange').some(item => item.label === 'buff:01003'));
assert.ok(complete('eventBuff.id == ', 'onBuffChange').every(item => item.label.startsWith('buff:')));
assert.ok(check('eventBuff.abnormal = 0;', 'onBuffChange').some(item => item.message.includes('只读')));
assert.ok(complete('isFromSystem(', 'onStateChange').some(item => item.label === 'system:302'));
assert.ok(complete('isFromSystem(', 'onStateChange').every(item => item.label.startsWith('system:')));
assert.deepEqual(check('if (isFromSystem(system:302)) { changeAttr(addPct, 10); }', 'onStateChange'), []);
assert.ok(check('if (isFromSystem(system:999)) { changeAttr(addPct, 10); }', 'onStateChange').some(item => item.severity === 'warning'));
assert.ok(check('eventStateChange.reason;', 'onStateChange').some(item => item.severity === 'warning'));
const oldSource=normalizeWorkspace({effects:[{key:'old_buff',kind:'buff',blocks:[
  {hook:'onBuffEnd',code:'self.hp -= currentBuff.value; // currentBuff.value'},
  {hook:'onSkillAttr',code:'if (skill.category == skillCategory:1) changeAttr(add, currentBuff.value);'},
]}]}).buffEffects[0].blocks;
assert.equal(oldSource[0].code,'self.hp -= buff.value; // currentBuff.value');
assert.equal(oldSource[1].code,'if (eventSkill.category == skillCategory:1) changeAttr(add, buff.value);');

// Small execution harness: run rendered configuration with per-reference lifetimes and event stacks.
function world(id,options={}){
  const owner=buffs.find(buff=>buff.key==='buff:'+String(id).padStart(5,'0'));
  assert.ok(owner,id);
  const marks=new Map(),calls=[],active=new Set(),instances=[],attrItems=[];
  const makeVars=()=>new Proxy({},{get:(t,k)=>t[k]??0,set:(t,k,v)=>{t[k]=v;return true;}});
  const arena = {
    round: 1, turn: 1, turnRecords: [], sourceStack: [],
    get currentTurnRecord() {
      const record = this.turnRecords.at(-1);
      return record?.round === this.round && record.turn === this.turn ? record : null;
    },
  };
  const values={self:{pid:1,hp:200,mhp:400,anger:20,weight:80,monsterId:1,type1:1,type2:0,atkStage:0,defStage:0,spkStage:0,spfStage:0,spdStage:0,accuracyStage:0,evasionStage:0,...options.self},
    oppo:{pid:2,hp:200,mhp:400,anger:20,weight:70,monsterId:2,type1:1,type2:0,...options.oppo}};
  const pets={self:{},oppo:{}};
  const key=target=>target===pets.self?'self':target===pets.oppo?'oppo':String(target);
  const read=(target,id)=>marks.get(key(target)+':'+Number(id))||{count:0,point:0,value:0,round:0,elapse:1,maxCount:0,maxPoint:0,vars:makeVars()};
  const ensure=(target,id)=>{const k=key(target)+':'+Number(id);if(!marks.has(k))marks.set(k,{count:0,point:0,value:0,round:0,elapse:1,maxCount:0,maxPoint:0,vars:makeVars()});return marks.get(k);};
  const state={hurt:null,stat:null,buff:null,eventBuff:null,action:{user:pets.self,id:10001,category:1,petType:1,ultimate:0,combo:1,...options.action},beforeAction:null,switch:null,endSnapshot:null};
  const queriedSkill={...state.action,...options.skill};
  const own=ensure(pets.self,id);
  Object.assign(own,{
    count:options.count??1,
    point:options.point??0,
    value:options.value??0,
    round:options.round??3,
  });
  for(const [k,mark]of Object.entries(options.marks||{})){
    const[target,markId]=k.split(':');
    Object.assign(ensure(pets[target],markId),mark);
  }
  let applyStateAttr;
  const attrOperations = {
    add: (amount, value) => amount + value,
    sub: (amount, value) => amount - value,
    mul: (amount, value) => amount * value,
    addPct: (amount, value) => amount * (100 + value) / 100,
    subPct: (amount, value) => amount * (100 - value) / 100,
    ngt: Math.min,
    nlt: Math.max,
    set: (amount, value) => value,
    final: (amount, value) => value,
  };
  const reasonSystem = { hurt: 301, hurtAnger: 302, switch: 401 };
  const stat=(target,field,value,reason='effect',operation,sideEffect=0)=>{
    const name=key(target),previous=state.stat;
    const event={target,key:field,before:values[name][field],value,sideEffect};
    const delta = value - event.before;
    const op = operation ?? (delta > 0 ? 'add' : delta < 0 ? 'sub' : 'set');
    let amount = op === 'set' ? value : Math.abs(delta);
    const attr = field.endsWith('Stage') ? field.slice(0, -'Stage'.length) : field;
    const previousApply = applyStateAttr;
    state.stat=event;
    const pushedSource = reasonSystem[reason] ? { system: reasonSystem[reason] } : null;
    if (pushedSource) arena.sourceStack.push(pushedSource);
    try {
      applyStateAttr = (method, value) => {
        amount = attrOperations[method](amount, value);
        if (op !== 'set') amount = Math.max(amount, 0);
      };
      run('onStateChange', attr, null, name, { op, phase: 'before' });
      event.value = op === 'set' ? amount : event.before + (op === 'add' ? amount : -amount);
      applyStateAttr = previousApply;
      values[name][field]=field==='hp'&&event.value>event.before
        ? Math.min(event.value,values[name].mhp)
        : field==='anger'
          ? Math.max(0,Math.min(100,event.value))
          : event.value;
    } finally {
      if (pushedSource) arena.sourceStack.pop();
      applyStateAttr = previousApply;
      state.stat = previous;
    }
    return values[name][field];
  };
  for(const target of ['self','oppo']){
    for(const field of Object.keys(values[target]))Object.defineProperty(pets[target],field,{get:()=>values[target][field],set:value=>stat(pets[target],field,value,value>values[target][field]&&field==='hp'?'heal':'effect')});
    pets[target].buff=markId=>buffView(()=>marks.get(target+':'+Number(markId)), undefined, {
  ensure:()=>ensure(pets[target],markId),
  onChange:(operation,amount)=>{
    calls.push([operation,target,Number(markId),amount]);
    if (target === 'self' && Number(markId) === id && operation === 'attach') {
      const m = ensure(pets.self, id);
      const prev = state.eventBuff;
      state.eventBuff = { id, targetPid: pets.self.pid, beforeCount: m.count - amount, beforeRound: m.round, count: m.count, round: m.round, reason: 'attach', abnormal: 0, negative: 0 };
      try { run('onBuffChange', null, null, 'this', { when: 'change', phase: 'after' }); } finally { state.eventBuff = prev; }
    }
  },
  onDisappear:(old,reason)=>disappear(pets[target],markId,old,reason),
});
    installPetBuffMethods(pets[target]);
    const stateFields={hp:'hp',mhp:'mhp',anger:'anger',alive:'alive',atk:'atkStage',def:'defStage',spk:'spkStage',spf:'spfStage',spd:'spdStage',hit:'accuracyStage',eva:'evasionStage'};
    pets[target].changeState=(attr,op,amount,opts={})=>{
      const field=stateFields[attr];
      if(!field||(attr==='alive'&&op!=='set'))return 0;
      const before=values[target][field]??0;
      const desired=op==='set'?amount:before+(op==='add'?amount:-amount);
      const after=stat(pets[target],field,desired,'effect',op,opts?.sideEffect??0);
      return after-before;
    };
  }
  const constants=Object.fromEntries([...data.hooks,...data.functions].flatMap(fn=>fn.params.flatMap(param=>param.type==='enum'?param.options:[])).map(value=>[value,value]));
  let applyBuffAttr;
  function resolveBuffChangeBefore(attr, base, { id: markId = id, target = pets.self, abnormal = 0, negative = 0, reason = 'any', when = 'attach', maxCount = 0, maxPoint = 0 } = {}) {
    const previous = applyBuffAttr;
    const previousEvent = state.eventBuff;
    state.eventBuff = { id: markId, targetPid: target.pid, beforeRound: 0, beforeCount: 0, beforePoint: 0, beforeValue: 0, round: base, count: base, point: base, value: base, maxCount, maxPoint, reason, abnormal, negative };
    applyBuffAttr = (op, value) => { base = attrOperations[op](base, value); };
    try {
      if (markId === id && target === pets.self) run('onBuffChange', attr, null, 'this', { when, phase: 'before', reason });
      run('onBuffChange', attr, null, key(target), { when, phase: 'before', reason });
    } finally {
      state.eventBuff = previousEvent;
      applyBuffAttr = previous;
    }
    return base;
  }
  function run(hook,attr,disappearReason,target=options.attrTarget||'self',trigger){
    for(const instance of instances)for(const [index,block]of instance.blocks.entries()){
      if (block.hook.code !== hook) continue;
      if (hook === 'onDamageAttr') {
        const ch = block.hookArgs.channel || 'any';
        const dir = block.hookArgs.direction || 'dealt';
        const stg = block.hookArgs.stage || 'calculate';
        if (stg !== trigger) continue;
        if (ch !== attr && ch !== 'any') continue;
        if (!target.includes(`${block.hookArgs.target}:${dir}`)) continue;
      } else if (hook === 'onStateChange') {
        const phase = block.hookArgs.phase || 'before';
        if (block.hookArgs.target !== target || block.hookArgs.attr !== attr || block.hookArgs.op !== trigger.op || phase !== trigger.phase) continue;
      } else if (hook === 'onBuffChange') {
        const phase = block.hookArgs.phase || 'after';
        const bAttr = block.hookArgs.attr || 'none';
        const bReason = block.hookArgs.reason || 'any';
        if (block.hookArgs.target !== target || phase !== trigger.phase) continue;
        if (trigger.when && block.hookArgs.when !== trigger.when) continue;
        if (phase === 'before' && bAttr !== attr) continue;
        if (trigger.when === 'end' && bReason !== 'any' && bReason !== disappearReason) continue;
      } else if (hook === 'onPetChange') {
        const bReason = block.hookArgs.reason || 'any';
        const reason = typeof trigger === 'object' ? trigger.reason : 'any';
        const when = typeof trigger === 'object' ? trigger.when : trigger;
        if (block.hookArgs.target !== target || block.hookArgs.when !== when) continue;
        if (bReason !== 'any' && reason !== 'any' && bReason !== reason) continue;
      } else if (hook === 'onTurnStart') {
        if (block.hookArgs.target !== target) continue;
      } else if (hook === 'onSkillDefault') {
        if (block.hookArgs.target !== target || !trigger.includes(block.hookArgs.when)) continue;
      } else if (attr && (block.hookArgs.attr !== attr || block.hookArgs.target !== target)) continue;
      if (!(hook === 'onBuffChange' && trigger?.when === 'end') && own.removed) continue;
      const token=instance.key+':'+index;
      if(active.has(token))continue;
      active.add(token);
      try{instance.callbacks[index]();}finally{active.delete(token);}
    }
  }
  function disappear(target,markId,old,reason){
    if(target!==pets.self||Number(markId)!==id)return;
    const previous=state.eventBuff,snapshot=state.endSnapshot;
    state.eventBuff={targetPid:target.pid,id:markId,reason,beforeRound:old.round,beforeCount:old.count,beforePoint:old.point,beforeValue:old.value,round:old.round,count:old.count,point:old.point,value:old.value,maxCount:old.maxCount??0,maxPoint:old.maxPoint??0,abnormal:0,negative:0};
    state.endSnapshot=old;
    try { run('onBuffChange',null,reason,'this',{when:'end',phase:'after'}); }
    finally { state.eventBuff=previous;state.endSnapshot=snapshot; }
  }
  let applyDamageAttr, currentDamageCur = 0;
  function hurt(amount,{target=pets.self,source=pets.oppo,sourceBuffId,type=1,category=1,critical=0,reflected=0,ignoreShield=0,
    sideEffect=0,damageType=type===1?'attack':type===5?'buff':type===4?'recoil':type===2?'fixed':null}={}){
    if (amount <= 0 && damageType === 'buff') return 0;
    const previous=state.hurt;
    const event={target,source,targetPid:target.pid,sourcePid:source?.pid,sourceBuffId,channel:damageType,type,category,critical,reflected,
      ignoreShield,sideEffect,baseDamage:amount,rawDamage:0,value:Math.max(amount,0),get damage(){ return this.value; }};
    state.hurt=event;
    const previousApply = applyDamageAttr;
    const targets = damageType === 'recoil' ? [`${key(target)}:taken`] : [`${key(source)}:dealt`, `${key(target)}:taken`];
    applyDamageAttr = (op, value) => {
      event.value = Math.max(0, attrOperations[op](event.value, value));
      currentDamageCur = event.value;
    };
    try {
      currentDamageCur = event.value;
      run('onDamageAttr', damageType, null, targets, 'calculate');
      event.rawDamage = event.value;
      for (const stage of ['split', 'immune', 'nullify', 'absorb', 'shield', 'survive']) {
        if ((stage === 'shield' || stage === 'absorb') && (event.ignoreShield || damageType === 'recoil')) continue;
        currentDamageCur = event.value;
        run('onDamageAttr', damageType, null, targets, stage);
      }
    } finally {
      applyDamageAttr = previousApply;
    }
    event.value=Math.max(0,event.value);
    const actual=event.value;stat(target,'hp',target.hp-actual,'hurt');
    state.hurt=previous;
    return actual;
  }
  function settleSkill(amount, { source = pets.oppo, target = pets.self, category = 1, hit = 1, critical = 0 } = {}) {
    const damage = hit && amount > 0 ? hurt(amount, { source, target, category, critical }) : 0;
    arena.turnRecords.push({
      round: arena.round, turn: arena.turn, movePid: source.pid, enemyPid: target.pid, category, damage, hit, critical,
    });
    const when = ['any', hit ? 'hit' : 'miss'];
    if (hit && critical) when.push('critical');
    run('onSkillDefault', null, null, key(source), when);
    arena.turn += 1;
    return damage;
  }
  for(const [position,item]of owner.effects.entries()){
    const blocks=renderInstance(ws,owner,item).blocks;
    const sandbox={...constants,arena,self:pets.self,oppo:pets.oppo,min:Math.min,max:Math.max,recoil:'recoil',buff:'buff',reflect:'reflect',
      rand100:chance=>{calls.push(['rand100',chance]);return options.roll??false;},
      randRange:(a)=>a,
      changeAttr:(operation,n)=>{
        if (applyBuffAttr) applyBuffAttr(operation,n);
        else if (applyDamageAttr) applyDamageAttr(operation,n);
        else if (applyStateAttr) applyStateAttr(operation,n);
        else calls.push(['attr',operation,n]);
      },ctxReadAttr:()=>options.attr??100,
      dealHurt:(source,target,amount,channel,opts)=>{
        if (opts && opts.split) {
          if (state.hurt?.split) return 0;
          calls.push(['split', key(target), amount]);
          return hurt(amount, { source: state.hurt?.source || source, target, split: 1, type: 2, damageType: channel || 'fixed', category: 0 });
        }
        if (channel === 'reflect') {
          if (state.hurt?.reflected || state.hurt?.split) return 0;
          const reflectTarget = state.hurt ? state.hurt.source : target;
          if (!reflectTarget || reflectTarget === source) return 0;
          calls.push(['reflect', amount]);
          return hurt(amount, { source, target: reflectTarget, reflected: 1, type: 2, damageType: 'reflect', category: 0 });
        }
        calls.push(['hurt',key(source),key(target),amount,channel]);
        const type = channel==='recoil'?4:channel==='buff'?5:channel==='attack'?1:2;
        return hurt(amount,{source,target,sourceBuffId:id,type,damageType:channel,category:channel==='recoil'?25:type===1?state.action.category:0});
      },
    };
    installExtendedFunctions(sandbox, ws);
    sandbox.randomPetSkill=(target,excluded)=>{calls.push(['randomSkill',excluded]);return options.randomSkill??10001;};
    sandbox.attachRandomAbnormalBuff=target=>{calls.push(['randomAbnormal',key(target)]);};
    const registration=installSkillAttr(sandbox, { defer: options.deferSkillAttr, current: () => currentDamageCur });
    attrItems.push(registration.items);
    const current={id,source:options.foreignSource?pets.oppo:pets.self,vars:own.vars};
    for(const field of ['round','count','point','value','maxCount','maxPoint'])Object.defineProperty(current,field,{get:()=>state.endSnapshot?.[field]??read(pets.self,id)[field]??0});
    for(const [name,get]of Object.entries({buff:()=>current,currentAction:()=>state.action,eventSkill:()=>queriedSkill,eventDamage:()=>state.hurt,eventStateChange:()=>state.stat,eventBuff:()=>state.eventBuff,eventPetChange:()=>state.petChange,actionEvent:()=>state.beforeAction}))Object.defineProperty(sandbox,name,{get});
    const callbacks=vm.runInNewContext(`[${blocks.map(block=>'()=>{\n'+translate(block.code)+'\n}').join(',')}];`,sandbox);
    instances.push({key:position,blocks,callbacks});
  }
  return{pets,calls,marks,read,own,run,hurt,settleSkill,stat,state,
    start:()=>{
      const blocked = resolveBuffChangeBefore('blocked', 0, { id, target: pets.self, when: 'attach' });
      if (blocked > 0) {
        own.count = 0; own.point = 0; own.value = 0; own.round = 0;
        own.removed = true;
        return;
      }
      const cap = resolveBuffChangeBefore('maxCount', 0, { id, target: pets.self, when: 'attach' });
      own.maxCount = cap;
      const pointCap = resolveBuffChangeBefore('maxPoint', 0, { id, target: pets.self, when: 'attach' });
      own.maxPoint = pointCap;
      const maxCount = resolveBuffChangeBefore('count', cap > 0 ? cap : Infinity, { id, target: pets.self, when: 'attach', maxCount: cap });
      own.count = Math.min(own.count, maxCount);
      if (maxCount === 0) {
        own.round = 0;
        own.removed = true;
        return;
      }
      const prev = state.eventBuff;
      state.eventBuff = { id, targetPid: pets.self.pid, beforeRound: 0, beforeCount: 0, beforePoint: 0, beforeValue: 0, round: own.round, count: own.count, point: own.point, value: own.value, maxCount: cap, maxPoint: pointCap, reason: 'attach', abnormal: 0, negative: 0 };
      try { run('onBuffChange', null, null, 'this', { when: 'start', phase: 'after' }); } finally { state.eventBuff = prev; }
    },round:()=>{run('onRoundEnd');arena.round+=1;},
    ready:()=>{},
    attr:(attr,target='self')=>{
      options.attrTarget=target;
      const skillAttr = ['enable','critical','criticalRate','accuracy','accuracyRate','combo','priority','power','anger','ignoreShield','oppoDefStage','oppoSpfStage'].includes(attr);
      run(skillAttr ? 'onSkillAttr' : 'onPetAttr', attr);
    },
    attrItems:()=>attrItems.flat(),
    act:()=>{state.beforeAction={user:pets.self,target:pets.oppo,skillId:state.action.id,blocked:0};run('onTurnStart',null,null,'self');return state.beforeAction;},
    changeBuff:event=>{
      const ev={target:pets.self,id,beforeRound:3,round:3,beforeCount:1,count:1,beforePoint:0,point:0,beforeValue:0,value:0,maxCount:0,maxPoint:0,reason:'attach',blocked:0,abnormal:0,negative:0,sideEffect:0,...event};
      if (ev.abnormal && !ev.id) ev.id = 1;
      if (ev.negative && !ev.id) ev.id = 1000;
      if (ev.reason === 'attach' || ev.reason === 'refresh') {
        ev.blocked = resolveBuffChangeBefore('blocked', 0, { ...ev, when: 'attach' });
      }
      ev.round = resolveBuffChangeBefore('round', ev.round, { ...ev, when: ev.reason === 'attach' ? 'attach' : 'change' });
      if (ev.reason === 'attach' || ev.reason === 'refresh' || ev.count > ev.beforeCount) {
        ev.count = resolveBuffChangeBefore('count', ev.count, { ...ev, when: 'attach' });
      }
      if (ev.id === id && ev.target === pets.self) {
        const prev = state.eventBuff;
        state.eventBuff = { targetPid: ev.target.pid, ...ev };
        try { run('onBuffChange', null, null, 'this', { when: 'change', phase: 'after' }); } finally { state.eventBuff = prev; }
      }
      return ev;
    },
    expire:()=>{pets.self.buff(id).round=0;},clear:()=>pets.self.removeBuff(id),
    switch:(next = null, reason = 'switch')=>{
      const prev = state.petChange;
      state.petChange = { next, reason };
      try { run('onPetChange', null, null, 'self', { when: 'out', reason }); } finally { state.petChange = prev; }
    },
  };
}

for(const id of [1,2,3,5,6,7,8,9,12])assert.equal(world(id).act().blocked,1,id+' blocks action');
for (const [id, type] of [[1000, 3], [1001, 4], [1002, 10], [1007, 2]]) {
  for (const [type1, type2] of [[type, 0], [1, type], [1, 0]]) {
    const candidate = world(id, { self: { type1, type2 } });
    const immune = type1 === type || type2 === type;
    assert.equal(candidate.changeBuff({ id, count: 2, reason: 'refresh' }).blocked, immune ? 1 : 0);
    candidate.start();
    assert.equal(candidate.own.count, immune ? 0 : 1);
    assert.equal(candidate.own.removed === true, immune);
  }
}
assert.equal(world(4,{roll:false}).act().blocked,0);assert.equal(world(4,{roll:true}).act().blocked,1);
for(const id of [3,6]){const w=world(id);w.settleSkill(30);assert.equal(w.own.count,0);}
let w = world(7);
w.run('onSkillDefault', null, null, 'oppo', ['critical']);
assert.equal(w.own.count, 1);
w.settleSkill(30, { critical: 0 });
w.run('onSkillDefault', null, null, 'oppo', ['critical']);
assert.equal(w.own.count, 1, '上一轮次的伤害不会触发');
w.settleSkill(30, { critical: 1 });
assert.equal(w.own.count, 0);
w=world(10,{randomSkill:10018});assert.equal(w.act().skillId,10018);w.settleSkill(100);assert.equal(w.own.count,1);w.settleSkill(101);assert.equal(w.own.count,0);
w=world(11);w.clear();assert.deepEqual(w.calls.filter(call=>call[0]==='randomAbnormal'),[]);w=world(11);w.expire();assert.deepEqual(w.calls.filter(call=>call[0]==='randomAbnormal'),[['randomAbnormal','self']]);
w = world(13);
w.start();
assert.equal(w.act().target, w.pets.oppo);
w.round();
assert.equal(w.act().target, w.pets.self);
w.state.action.category = 4;
assert.equal(w.act().target, w.pets.oppo);
w.state.action.category = 1;
w.round();
assert.equal(w.act().target, w.pets.oppo);

w = world(3068);
assert.equal(w.settleSkill(100), 100);
assert.equal(w.pets.self.hp, 100);
assert.equal(w.pets.oppo.hp, 175);
assert.equal(w.hurt(20, { source: w.pets.self, type: 4, category: 25 }), 20);
assert.equal(w.pets.oppo.hp, 175);

w = world(3279, { count: 4 });
assert.equal(w.hurt(10, { type: 5, sourceBuffId: 1003 }), 100);
assert.equal(w.hurt(10, { type: 5, sourceBuffId: 1001 }), 10);
assert.equal(w.hurt(0, { type: 5, sourceBuffId: 1003 }), 0);
assert.equal(w.hurt(10, { sourceBuffId: 1003 }), 10, '攻击伤害不应用中毒修正');

w = world(3077, { action: { id: 10474 } });
const rubyAttack = { source: w.pets.self, target: w.pets.oppo };
const rubyFixed = { ...rubyAttack, type: 2, damageType: 'fixed' };
assert.equal(w.hurt(20, rubyAttack), 20);
assert.equal(w.hurt(20, rubyFixed), 220);
w.state.action.id = 10487;
assert.equal(w.hurt(20, rubyFixed), 20);

w = world(3898);
assert.equal(w.hurt(100), 100);
assert.equal(w.hurt(100, { critical: 1 }), 150);
assert.equal(w.hurt(100, { type: 2, critical: 1 }), 100);

w = world(3487);
assert.equal(w.hurt(200), 170);
assert.equal(w.hurt(200, { type: 2 }), 200);

w = world(3003);
assert.equal(w.hurt(80, { source: w.pets.self, target: w.pets.oppo }), 40);
assert.equal(w.pets.self.hp, 160);
assert.equal(w.pets.oppo.hp, 160);

for (const category of [1, 2, 4, 80, 81]) {
  w = world(3082, { action: { category } });
  const attack = category === 1 || category === 2;
  w.attr('anger');
  assert.deepEqual(w.calls, attack ? [['attr','mul',2]] : []);
  const outgoing = { source: w.pets.self, target: w.pets.oppo };
  assert.equal(w.hurt(20, outgoing), attack ? 40 : 20);
  assert.equal(w.hurt(20, { ...outgoing, type: 2 }), 20);
}

w = world(3091, { count: 2 });
assert.equal(w.hurt(20), 30);
assert.equal(w.own.count, 1);
w.marks.set('self:9', { count: 1 });
assert.equal(w.hurt(20), 40);
assert.equal(w.own.count, 0);
assert.equal(w.own.removed, true);
assert.equal(w.hurt(20), 20);

w = world(3884, { oppo: { spfStage: -2 } });
assert.equal(w.hurt(50), 10);
w.round();
w.round();
assert.equal(w.hurt(50), 10);
assert.equal(w.pets.self.hp, 180);
w.round();
assert.equal(w.pets.self.hp, 230);
assert.equal(w.hurt(50), 50);

for(const id of [1000,1001,1002,1003]){w=world(id);w.round();assert.equal(w.pets.self.hp,150,id+' loses 1/8');}
for(const [id,type]of [[1000,3],[1001,4],[1002,10],[1007,2]]){w=world(id,{self:{type2:type}});w.start();assert.equal(w.own.count,0,id+' secondary-type immunity');}
w=world(1004,{value:35});w.round();assert.equal(w.pets.self.hp,165);
w=world(1008,{count:12});w.start();assert.equal(w.own.count,10);w.round();assert.equal(w.pets.self.hp,100);
w=world(1007,{self:{hp:100},oppo:{hp:80}});w.round();assert.equal(w.pets.self.hp,110);assert.equal(w.pets.oppo.hp,70);
w=world(1003);w.stat(w.pets.self,'hp',300,'heal');assert.equal(w.pets.self.hp,285);w=world(3128);w.stat(w.pets.self,'hp',300,'heal');assert.equal(w.pets.self.hp,200);
for(const id of [3001,3035]){w=world(id,{value:20});assert.equal(w.hurt(100),id===3001?120:80);}
w=world(3007,{value:30});assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo,category:2}),130);assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo,category:1}),100);
w=world(3005,{count:3});w.start();w.attr('weight');assert.deepEqual(w.calls.filter(call=>call[0]==='attr'),[['attr','add',100]]);
for (const type of [1, 2, 3, 4, 5]) {
  w = world(12);
  assert.equal(w.hurt(100, { type }), 0);
  assert.equal(w.pets.self.hp, 200);
  w = world(3017, { self: { hp: 20 } });
  assert.equal(w.hurt(5, { type }), 5);
  assert.equal(w.hurt(100, { type }), 14);
  assert.equal(w.pets.self.hp, 1);
}
w = world(3017, { self: { hp: 0 } });
assert.equal(w.hurt(100), 100);
assert.ok(w.pets.self.hp <= 0);
w = world(3119);
w.hurt(10);
w.settleSkill(10, { category: 2 });
w.settleSkill(10, { category: 1, hit: 0 });
assert.equal(w.read(w.pets.oppo, 3118).count, 0);
w.settleSkill(10, { category: 1 });
assert.equal(w.read(w.pets.oppo, 3118).count, 1);
w = world(3143, { value: 25 });
const outgoing = { source: w.pets.self, target: w.pets.oppo };
w.hurt(40, outgoing);
w.settleSkill(40, { ...outgoing, hit: 0 });
assert.equal(w.pets.self.hp, 200);
w.settleSkill(40, outgoing);
assert.equal(w.pets.self.hp, 210);
w=world(3018,{value:30});w.round();assert.equal(w.pets.self.hp,230);
w=world(3031,{self:{atkStage:2}});w.stat(w.pets.self,'atkStage',1);assert.equal(w.pets.self.atkStage,2);w.stat(w.pets.self,'atkStage',3);assert.equal(w.pets.self.atkStage,3);
w=world(3121);w.stat(w.pets.self,'atkStage',1);assert.equal(w.pets.self.atkStage,0);
for (const attr of ['atkStage', 'defStage', 'spkStage', 'spfStage', 'spdStage']) {
  w = world(3032, { oppo: { [attr]: 0 } });
  w.stat(w.pets.self, attr, -1);
  w.stat(w.pets.oppo, attr, -1);
  assert.equal(w.pets.self[attr], -2);
  assert.equal(w.pets.oppo[attr], -1);
}
w = world(3128);
assert.equal(w.stat(w.pets.self, 'hp', 300, 'heal'), 200);
assert.equal(w.stat(w.pets.self, 'hp', 300, 'effect', 'set'), 300);
for (const [id, blocked, allowed] of [
  [3037, { id: 1003, negative: 1 }, { id: 14, abnormal: 1 }],
  [3044, { id: 14, abnormal: 1 }, { id: 1003, negative: 1 }],
  [3100, { id: 1003 }, { id: 1004, abnormal: 1, negative: 1 }],
]) {
  w = world(id);
  assert.equal(w.changeBuff(blocked).blocked, 1);
  assert.equal(w.changeBuff(allowed).blocked, 0);
  assert.equal(w.changeBuff({ ...blocked, target: w.pets.oppo }).blocked, 0);
  assert.equal(w.changeBuff({ ...blocked, reason: 'consume' }).blocked, 0);
}
w = world(3040);
assert.equal(w.changeBuff({ id: 3039, round: 3 }).round, 6);
assert.equal(w.changeBuff({ id: 3016, round: 3 }).round, 3);
assert.equal(w.changeBuff({ id: 3039, round: 3, target: w.pets.oppo }).round, 3);
assert.equal(w.changeBuff({ id: 3039, round: 3, reason: 'refresh' }).round, 3);
for(const count of [0,1,2]) for(const roll of [false,true]){
  w=world(3043,{count,roll});w.ready();
  assert.deepEqual(w.calls,[]);
  w.attr('priority');
  const success=roll&&count>0;
  assert.deepEqual(w.calls,[['rand100',20],...(success?[['consume','self',3043,1],['attr','add',1]]:[])]);
  assert.equal(w.own.count,count-Number(success));
  assert.equal(Boolean(w.own.removed),success&&count===1);
}
w=world(3043,{count:2,roll:true,deferSkillAttr:true});
w.attr('priority');assert.deepEqual(w.calls,[]);
assert.equal(w.own.count,2);
assert.equal(w.attrItems()[0].value().value,1);
assert.equal(w.own.count,1);
w=world(3050,{point:100});assert.equal(w.hurt(40),100);w=world(3050,{point:99});assert.equal(w.hurt(40),40);
w=world(3058,{self:{hp:10}});w.clear();assert.equal(w.pets.self.hp,10);w=world(3058,{self:{hp:10}});w.expire();assert.equal(w.pets.self.hp,400);
w=world(3002,{value:50});w.clear();assert.equal(w.pets.self.hp,200);
w=world(3002,{value:50});w.switch();assert.equal(w.own.count,0);assert.equal(w.pets.self.hp,200);
w=world(3002,{value:50});w.expire();assert.equal(w.pets.self.hp,150);
w.expire();assert.equal(w.pets.self.hp,150,'同一份印记只触发一次亡语');
w=world(3062);w.settleSkill(50,{category:1});assert.equal(w.pets.oppo.hp,170);assert.equal(w.pets.self.hp,150);
w=world(3062);w.settleSkill(50,{category:2});assert.equal(w.pets.oppo.hp,200);
w=world(3062);w.hurt(50,{reflected:1,type:2});assert.equal(w.pets.oppo.hp,200);
for(const [hp,expected]of [[300,100],[299,130],[200,130],[199,150],[100,150],[99,170]]){w=world(3065,{self:{hp}});assert.equal(w.hurt(100,{target:w.pets.oppo,source:w.pets.self}),expected,'strict low HP tiers '+hp);}
w=world(3127);w.round();assert.equal(w.pets.self.hp,240);
w.hurt(10,{type:2});w.settleSkill(0);assert.equal(w.own.count,1);
w.settleSkill(10,{category:4});assert.equal(w.own.count,1);
w.settleSkill(10);assert.equal(w.own.count,0);assert.equal(w.read(w.pets.self,3110).value,100);
w.round();assert.equal(w.pets.self.hp,210);
w=world(3130,{self:{mhp:600}});w.round();assert.equal(w.pets.self.hp,300);
w.hurt(10,{type:2});assert.equal(w.pets.self.defStage,0);assert.equal(w.own.count,1);
w.settleSkill(10);assert.equal(w.pets.self.defStage,1);assert.equal(w.own.count,0);
w.round();assert.equal(w.pets.self.hp,280);
w=world(3113);w.stat(w.pets.self,'anger',30,'hurtAnger');assert.equal(w.pets.self.anger,40);
w=world(3048,{value:30});w.attr('skillProcPct');assert.deepEqual(w.calls,[]);
w=world(3118);w.expire();assert.equal(w.read(w.pets.self,5).count,1);
w=world(3134);w.settleSkill(80);assert.equal(w.read(w.pets.self,3135).value,40);
w=world(3102);
w.settleSkill(10,{category:2,source:w.pets.self,target:w.pets.oppo});
assert.equal(w.read(w.pets.self,1003).count,0);
w.settleSkill(0,{category:1,source:w.pets.self,target:w.pets.oppo,hit:0});
assert.equal(w.read(w.pets.self,1003).count,1);
w=world(3140,{count:3});w.changeBuff({id:3140,beforeCount:0,count:3});w.start();assert.equal(w.read(w.pets.self,3141).count,1,'首次阈值只触发一次');
w=world(3141,{marks:{'self:3140':{count:3,value:42}}});
w.expire();assert.equal(w.read(w.pets.self,3140).count,0);
w=world(3138);w.pets.self.monsterId=96;w.stat(w.pets.self,'hp',250,'heal');assert.equal(w.pets.self.hp,260);
w=world(3138,{foreignSource:true});w.pets.self.monsterId=96;w.stat(w.pets.self,'hp',250,'heal');assert.equal(w.pets.self.hp,260);
w=world(3083,{action:{petType:1}});assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo}),110);
w=world(3083,{foreignSource:true,action:{petType:1}});assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo}),110);
w=world(3083,{foreignSource:true,action:{petType:1}});assert.equal(w.hurt(110),99,'双方副本依次结算本系伤害');
w=world(3217);w.stat(w.pets.self,'anger',0,'switch');assert.equal(w.pets.self.anger,20);
w=world(3907,{oppo:{anger:3}});w.round();assert.equal(w.pets.oppo.anger,0);assert.equal(w.pets.self.anger,23);
// Newly implemented buffs: 心灵制约、冰封记忆、神之新星、不灭之火、分身幻影、恐惧+恐惧纹章
w=world(3059,{value:50});assert.equal(w.stat(w.pets.self,'anger',40,'effect'),50,'心灵制约按点数比例增加怒气获得量');
w=world(3123,{self:{atkStage:2,spdStage:1}});w.start();w.pets.self.atkStage=0;w.pets.self.spdStage=-1;
w.changeBuff({id:3123,beforeCount:1,count:2,reason:'refresh'});
assert.equal(w.pets.self.atkStage,2,'冰封记忆恢复记录的强化');assert.equal(w.pets.self.spdStage,1);assert.equal(w.own.removed,true);
w=world(3754,{count:2,round:4});w.switch(null,'faint');assert.equal(w.pets.oppo.hp,280,'神之新星阵亡给对手回80体力');
const nextAlly={type1:1,type2:0,attached:[],attachBuff(bid,opts){this.attached.push([bid,opts]);}};
w=world(3754,{count:2,round:4});w.switch(nextAlly,'switch');assert.equal(nextAlly.attached[0][0],3754,'神之新星主动换场传给下一只');
const fireNext={type1:4,type2:0,attached:[],attachBuff(bid){this.attached.push(bid);}};
const waterNext={type1:3,type2:0,attached:[],attachBuff(bid){this.attached.push(bid);}};
w=world(3906);w.switch(fireNext,'switch');assert.deepEqual(fireNext.attached,[1001],'不灭之火主动换场使非免疫属性烧伤');assert.equal(w.own.removed,true);
w=world(3906);w.switch(waterNext,'switch');assert.deepEqual(waterNext.attached,[],'不灭之火不对水/地/沙/特质系造成烧伤');
w=world(3185);w.attr('evasionRate');assert.deepEqual(w.calls,[['attr','add',10]],'分身幻影增加10%闪避率');
w=world(3036);w.attr('immuneSideEffect');assert.deepEqual(w.calls,[['attr','add',1]],'星之力提供 immuneSideEffect');
w=world(10,{oppo:{emblems:[300043]}});w.settleSkill(150);assert.ok(!w.own.removed,'对手佩戴恐惧纹章时恐惧不提前清醒');
w=world(10,{oppo:{emblems:[]}});w.settleSkill(150);assert.equal(w.own.removed,true,'无恐惧纹章时受到>100伤害清醒');
assert.ok(complete('eventPetChange.', 'onPetChange').some(item => item.label === 'next'));
assert.ok(complete('self.hasEmblem(', 'onSkillDefault').some(item => item.label === 'emblem:300043'));
// Split domain effects use each holder's perspective, with their own value and target conditions.
for(const [id,attr,target,op,value]of [
  [3081,'criticalRate','self','add',27],[3081,'criticalRate','oppo','sub',27],
  [3086,'criticalRate','self','add',10],[3086,'accuracyRate','oppo','sub',10],
  [3220,'evasionRate','self','add',27],[3221,'evasionRate','self','add',27],
  [3489,'criticalRate','self','add',5],[3489,'criticalRate','oppo','sub',5],
  [3490,'criticalRate','self','add',10],[3490,'criticalRate','oppo','sub',10],
  [3729,'power','self','add',10],[3729,'power','oppo','sub',10],
  [3730,'power','self','add',20],[3730,'power','oppo','sub',20],
  ...[3778,3779].flatMap(id=>['def','spf'].flatMap(attr=>[['self','add'],['oppo','sub']].map(([target,op])=>[id,attr,target,op,id===3778?40:80]))),
]){w=world(id,{value:27});w.attr(attr,target);assert.deepEqual(w.calls.filter(call=>call[0]==='attr'),[['attr',op,value]],id+' '+target+' '+attr);}
for(const [id,pct]of [[3083,10],[3084,20],[3087,20]]){
  w=world(id);assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo}),100+pct);
  w=world(id);assert.equal(w.hurt(100),100-pct);
  w=world(id,{action:{petType:2}});assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo}),100,'非本系不增加伤害');
}
for(const [id,pct]of [[3088,10],[3089,20],[3281,10],[3282,20],[3899,25],[3900,15]]){
  w=world(id);assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo}),100+pct);
  w=world(id);assert.equal(w.hurt(100),100-pct);
}
for(const [id,pct]of [[3484,10],[3485,20]]){
  w=world(id);assert.equal(w.hurt(100,{category:2}),100-pct);assert.equal(w.hurt(100,{category:1}),100);
  w=world(id);assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo,category:2}),100+pct);
}
for(const foreignSource of [false,true]){
  for(const [id,amount]of [[3226,20],[3227,40]]){
    w=world(id,{foreignSource});assert.equal(w.hurt(100,{source:w.pets.self,target:w.pets.oppo}),100+amount);
    assert.equal(w.hurt(100),100);
    assert.equal(w.hurt(50,{source:w.pets.self,target:w.pets.oppo,type:5}),50+amount);
    assert.equal(w.hurt(25,{source:w.pets.self,target:w.pets.self,type:4}),25);
  }
  for(const id of [3220,3221]){
    w=world(id,{value:27,foreignSource});w.attr('evasionRate');assert.deepEqual(w.calls,[['attr','add',27]]);
  }
  w=world(3908,{oppo:{anger:3},foreignSource});w.round();assert.equal(w.pets.oppo.anger,0);assert.equal(w.pets.self.anger,23);
}
for(const [id,pct]of [[3105,10],[3106,20]]){
  for(const foreignSource of [false,true]){
    w=world(id,{foreignSource});w.stat(w.pets.self,'anger',30,'hurtAnger');assert.equal(w.pets.self.anger,30+pct/10);
    w=world(id,{foreignSource});w.stat(w.pets.oppo,'anger',30,'hurtAnger');assert.equal(w.pets.oppo.anger,30-pct/10);
    w=world(id,{foreignSource});w.stat(w.pets.self,'anger',30,'effect');assert.equal(w.pets.self.anger,30);
  }
}
for(const [id,pct,monster]of [[3138,20,96],[3139,40,96],[3139,40,2518]]){
  w=world(id,{self:{monsterId:monster}});w.stat(w.pets.self,'hp',250,'heal');assert.equal(w.pets.self.hp,250+pct/2);
  w=world(id);w.stat(w.pets.self,'hp',250,'heal');assert.equal(w.pets.self.hp,250);
  w=world(id);w.stat(w.pets.oppo,'hp',250,'heal');assert.equal(w.pets.oppo.hp,250-pct/2);
  w=world(id,{oppo:{monsterId:monster}});w.stat(w.pets.oppo,'hp',250,'heal');assert.equal(w.pets.oppo.hp,250);
}
w=world(3138,{self:{monsterId:2518}});w.stat(w.pets.self,'hp',250,'heal');assert.equal(w.pets.self.hp,250);
w=world(3138,{oppo:{monsterId:2518}});w.stat(w.pets.oppo,'hp',250,'heal');assert.equal(w.pets.oppo.hp,240);
for(const [id,regen,damage]of [[3885,20,10],[3886,40,20]]){
  w=world(id);w.stat(w.pets.self,'hp',250,'heal');assert.equal(w.pets.self.hp,250+regen/2);
  w=world(id);assert.equal(w.hurt(100),100-damage);
}
for(const [id,hp,oppoHp,anger,oppoAnger]of [[3218,200,200,25,18],[3219,200,200,30,15],
  [3755,215,190,20,20],[3756,225,180,20,20],[3907,200,200,25,15],[3908,200,200,30,10]]){
  for(const foreignSource of [false,true]){
    w=world(id,{foreignSource});w.round();
    const actual=[w.pets.self.hp,w.pets.oppo.hp,w.pets.self.anger,w.pets.oppo.anger];
    assert.deepEqual(actual,[hp,oppoHp,anger,oppoAnger],String(id));
  }
}
for(const id of [4000,4001,4003,4012,4043,4044]){
  w=world(id,{point:80});assert.equal(w.hurt(50),0);assert.equal(w.own.point,30);assert.equal(w.hurt(50),20);assert.equal(w.own.point,0);assert.equal(w.pets.self.hp,180);
  w=world(id,{point:80});assert.equal(w.hurt(50,{ignoreShield:1}),50);assert.equal(w.own.point,80);
  w=world(id,{point:80});assert.equal(w.hurt(50,{type:4}),50);assert.equal(w.own.point,80);
}
for(const [id,value,reflected]of [[3006,30,24],[3030,0,120],[4008,0,20]]){
  w=world(id,{value});w.settleSkill(80);assert.deepEqual(w.calls.filter(call=>call[0]==='reflect'),[['reflect',reflected]]);
  w=world(id,{value});w.hurt(80,{reflected:1,type:2});assert.deepEqual(w.calls.filter(call=>call[0]==='reflect'),[]);
  w=world(id,{value});w.settleSkill(80,{hit:0});assert.deepEqual(w.calls.filter(call=>call[0]==='reflect'),[]);
}
w=world(4002,{point:30});
assert.equal(w.hurt(20),0);assert.equal(w.own.point,10);assert.equal(w.read(w.pets.self,3016).value,0);
assert.equal(w.hurt(10),0);assert.equal(w.own.point,0);assert.equal(w.read(w.pets.self,3016).value,50);
w.hurt(20);assert.equal(w.read(w.pets.self,3016).value,50);
w=world(4002,{point:30});assert.equal(w.hurt(50),20);assert.equal(w.read(w.pets.self,3016).value,50);
for(const clear of [w=>w.expire(), w=>w.clear(), w=>w.hurt(50,{ignoreShield:1}), w=>w.hurt(50,{type:4})]){
  w=world(4002,{point:30});clear(w);assert.equal(w.read(w.pets.self,3016).value,0);
}
w=world(4004);assert.equal(w.hurt(50,{category:2}),0);assert.equal(w.hurt(50,{category:1}),50);
w=world(4005);assert.equal(w.hurt(59),0);assert.equal(w.hurt(60),60);
w=world(3019,{count:2});w.hurt(50,{type:2});assert.equal(w.own.count,2);
w.settleSkill(50,{hit:0});assert.equal(w.own.count,2);
w.settleSkill(50);assert.equal(w.own.count,1);
for(const roll of [true,false]){
  w=world(4006,{roll});w.settleSkill(50,{category:2});assert.deepEqual(w.calls.filter(call=>call[0]==='rand100'),[]);
  w.settleSkill(50,{category:1});assert.deepEqual(w.calls.filter(call=>call[0]==='rand100'),[['rand100',50]]);
  assert.equal(w.read(w.pets.oppo,4).count,roll?1:0);
  w=world(3033,{roll});w.settleSkill(50,{category:80});
  assert.equal(w.read(w.pets.oppo,1003).count,roll?1:0);
  w=world(3033,{roll});w.settleSkill(50,{category:4});w.settleSkill(0);
  assert.deepEqual(w.calls.filter(call=>call[0]==='rand100'),[]);
}
for (const [id, category, recoil] of [[3099, 1, 50], [3112, 1, 25], [3102, 2, 50], [3102, 1, 0]]) {
  w = world(id);
  w.settleSkill(100, { source: w.pets.self, target: w.pets.oppo, category });
  assert.equal(w.pets.self.hp, 200 - recoil);
}
w=world(4010,{self:{mhp:600}});w.start();assert.equal(w.own.point,22);assert.equal(w.hurt(30),8);assert.equal(w.own.point,0);
w=world(3028,{self:{weight:80}});
w.start();assert.equal(w.own.point,80);
assert.equal(w.hurt(50,{category:2}),50);assert.equal(w.own.point,80);
assert.equal(w.hurt(30,{ignoreShield:1}),30);assert.equal(w.own.point,80);
assert.equal(w.hurt(20,{type:4}),20);assert.equal(w.own.point,80);
assert.equal(w.hurt(50),0);assert.equal(w.own.point,30);
assert.equal(w.read(w.pets.self,3029).value,0,'护盾还未耗尽');
assert.equal(w.hurt(40),10);assert.equal(w.own.point,0);
assert.equal(w.read(w.pets.self,3029).value,50,'点数亡语获得体重降低');
for(const remove of [world=>world.expire(),world=>world.clear()]){
  w=world(3028);w.start();remove(w);
  assert.equal(w.read(w.pets.self,3029).value,0,'回合到期和清空层数不触发点数亡语');
}
for(const seed of [0,1]){
  w=world(3026,{marks:{'oppo:3004':{count:seed}}});assert.equal(w.hurt(80),0);assert.equal(w.pets.self.hp,seed?240:220);
}
w=world(3122);assert.equal(w.hurt(260),0);assert.equal(w.pets.self.hp,300);
for(const [id,category]of [[3132,1],[3133,2]]){
  w=world(id);assert.equal(w.hurt(80,{category}),40);assert.equal(w.pets.oppo.hp,160);
  w=world(id);assert.equal(w.hurt(80,{category:3-category}),80);assert.equal(w.pets.oppo.hp,200);
  w=world(id);assert.equal(w.hurt(80,{category,reflected:1}),40);assert.equal(w.pets.oppo.hp,200);
}
for(const id of [3026,3122,3132,3133]){
  for(const bypass of [{ignoreShield:1},{type:4}]){
    w=world(id);assert.equal(w.hurt(80,{category:id===3133?2:1,...bypass}),80);assert.equal(w.pets.oppo.hp,200);
  }
}
w=world(3004,{value:25});
assert.equal(w.hurt(80,{source:w.pets.self,target:w.pets.oppo}),60);assert.equal(w.hurt(80),80);
for(const [id,category]of [[3011,1],[3012,2]]){
  w=world(id,{value:25});assert.equal(w.hurt(80,{category}),60);assert.equal(w.hurt(80,{category:3-category}),80);
}
w=world(3051,{value:25});w.attr('accuracyRate');assert.deepEqual(w.calls,[['attr','sub',25]]);
w.attr('accuracy');assert.deepEqual(w.calls,[['attr','sub',25]],'命中率下降不登记必 miss');
w=world(3023);w.attr('accuracy','oppo');assert.deepEqual(w.calls,[['attr','add',-1]]);
w=world(3129);w.attr('criticalRate','oppo');w.attr('critical','oppo');assert.deepEqual(w.calls,[['attr','add',1]]);
for(const category of [1,4]){
  for(const [id,delta] of [[3024,1],[14,-1]]){
    w=world(id,{skill:{category}});w.attr('accuracy');
    assert.deepEqual(w.calls,category===4?[['attr','add',delta]]:[]);
  }
}
w=world(3014,{skill:{id:10024},value:30});
w.attr('power');assert.deepEqual(w.calls,[],'佯攻本身不登记威力加成');
w=world(3014,{action:{id:10024},skill:{id:10025},value:30});
w.attr('power');assert.deepEqual(w.calls,[['attr','add',30]],'判断待查询技能 ID');
for(const category of [1,2,4,80,81]){
  w=world(3104,{skill:{category}});
  w.attr('power');assert.deepEqual(w.calls,category===4?[]:[['attr','nlt',100]]);
}
for(const category of [1,2,4,80,81]){
  w=world(3093,{skill:{category},randomSkill:10018});
  w.attr('power');assert.deepEqual(w.calls,category===4?[]:[['attr','mul',2]]);
  assert.equal(w.act().skillId,10018);
  assert.deepEqual(w.calls.filter(call=>call[0]==='randomSkill'),[['randomSkill',10565]]);
}
assert.equal(world(3093,{randomSkill:0}).act().skillId,0);
for(const [id,attr,target] of [[3082,'anger','self'],[3129,'critical','oppo']]){
  w=world(id,{skill:{category:4},action:{category:1},deferSkillAttr:true});
  w.attr(attr,target);assert.equal(w.attrItems().length,0,'属性技能不登记攻击技能效果');
}
for (const category of [80,81]) for (const id of [3082,3114]){
  w=world(id,{skill:{category},deferSkillAttr:true});
  w.attr('anger');assert.equal(w.attrItems().length,0,'必杀和合体技能均不登记耗怒变化');
}
w=world(3082,{skill:{category:1},action:{category:4},deferSkillAttr:true});
w.attr('anger');assert.equal(w.attrItems().length,1,'外层读取待查询技能');
assert.equal(w.attrItems()[0].condition,undefined);
w=world(3114,{skill:{category:4}});
w.attr('anger');assert.deepEqual(w.calls,[['attr','set',0]],'阿布之怨允许属性技能免怒');
w=world(3114,{self:{anger:20}});
assert.equal(w.hurt(30),0);assert.equal(w.pets.self.anger,5);
assert.equal(w.hurt(20),10);assert.equal(w.pets.self.anger,0);
for(const bypass of [{ignoreShield:1},{type:4}]){
  w=world(3114,{self:{anger:20}});
  assert.equal(w.hurt(20,bypass),20);assert.equal(w.pets.self.anger,20);
}
w=world(3225,{action:{combo:1},deferSkillAttr:true});
w.attr('combo');assert.equal(w.attrItems().length,1,'未连击时仍登记');
assert.equal(w.attrItems()[0].condition(),false);
w.state.action.combo=2;assert.equal(w.attrItems()[0].condition(),true,'连击条件读取实时状态');
for(const [id,category]of [[3061,2],[3063,1]]){
  w=world(id,{value:25});
  const outgoing={source:w.pets.self,target:w.pets.oppo};
  assert.equal(w.hurt(80,{...outgoing,category}),60);
  assert.equal(w.hurt(80,{...outgoing,category:3-category}),80);
  assert.equal(w.hurt(80,{category}),80);
}
w=world(3080,{value:25});assert.equal(w.hurt(80,{category:2}),55);assert.equal(w.hurt(20,{category:2}),0);assert.equal(w.hurt(80,{category:1}),80);
w=world(3092,{value:25});
for(const category of [1,2]){
  const outgoing={source:w.pets.self,target:w.pets.oppo,category};
  assert.equal(w.hurt(80,outgoing),55);assert.equal(w.hurt(20,outgoing),0);
}
assert.equal(w.hurt(80),80);
for(const id of [3052,3094,3095,3136,3145,3154,4009]){
  const key='buff:'+String(id).padStart(5,'0');
  assert.deepEqual(buffs.find(buff=>buff.key===key).effects,[{effect:'buff_marker_only',args:{}}]);
}
assert.equal(marker.name,'空白标记');
assert.equal(marker.group,'buff-empty-effect');
assert.ok(marker.blocks.length===0,'marker entries do not invent active behavior');
// Buff variants appear as two-star conditions in the library.
const html=fs.readFileSync(new URL('../client/index.html',import.meta.url),'utf8').replace(/<script[\s\S]*?<\/script>/g,'');
const dom=new JSDOM(html,{url:'http://127.0.0.1:5178/#effects',pretendToBeVisual:true});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,Node:dom.window.Node,HTMLElement:dom.window.HTMLElement,
  Event:dom.window.Event,localStorage:dom.window.localStorage,fetch:async()=>({ok:true,text:async()=>JSON.stringify(data)})});
await import('../client/src/ui/app.js');await new Promise(resolve=>setTimeout(resolve,30));
const view=()=>document.querySelector('#view');
view().querySelector('[data-effect-kind="buff"]').click();
const { store } = await import('../client/src/store.js');
const { openCustomEffectEditor } = await import('../client/src/ui/custom-effect-editor.js');
const damageEffect = store.ws.buffEffects.find(effect => effect.key === 'buff_poison_damage_up_layers');
openCustomEffectEditor(store, damageEffect.key, damageEffect.blocks[0].id, { effectMode: true });
const damageModal = document.querySelector('.modal');
const [targetSelect, dirSelect, channelSelect, stageSelect] = damageModal.querySelectorAll('.field-grid select');
assert.deepEqual([...targetSelect.options].map(option => option.value), ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any']);
assert.equal(targetSelect.value, 'self');
assert.equal(dirSelect.value, 'taken');
assert.equal(channelSelect.value, 'buff');
assert.equal(stageSelect.value, 'calculate');
[...damageModal.querySelectorAll('button')].find(button => button.textContent === '取消').click();
const search=view().querySelector('.search-input');
search.value = 'buff_poison_damage_up_layers';
search.dispatchEvent(new window.Event('input', { bubbles: true }));
assert.match(view().querySelector('[data-effect-group-header="damage-attribute"]').textContent, /伤害属性/);
assert.ok(view().querySelector('[data-effect-key="buff_poison_damage_up_layers"]'));
search.value = 'buff_red_heart_damage_share';
search.dispatchEvent(new window.Event('input', { bubbles: true }));
const skillDefault = view().querySelector('[data-effect-group-header="skill-default"]');
assert.match(skillDefault.textContent, /技能默认/);
skillDefault.click();
assert.equal(view().querySelector('[data-effect-key="buff_red_heart_damage_share"]'), null);
view().querySelector('[data-effect-group-header="skill-default"]').click();
assert.ok(view().querySelector('[data-effect-key="buff_red_heart_damage_share"]'));
search.value = 'buff_immune_negative|buff_count_cap';
search.dispatchEvent(new window.Event('input', { bubbles: true }));
const buffAttributeGroup = view().querySelector('[data-effect-group-header="buff-attribute-target"]');
assert.equal(buffAttributeGroup.firstElementChild.textContent, '印记变更');
assert.ok(view().querySelector('[data-effect-group-header="buff-attribute-this"]'));
buffAttributeGroup.click();
assert.equal(view().querySelector('[data-effect-key="buff_immune_negative"]'), null);
assert.ok(view().querySelector('[data-effect-key="buff_count_cap"]'));
search.value = 'buff_double_buff_duration';
search.dispatchEvent(new window.Event('input', { bubbles: true }));
assert.equal(view().querySelector('[data-effect-group-header="buff-attribute-target"]').firstElementChild.textContent, '印记变更');
search.value='buff_marker_only';search.dispatchEvent(new window.Event('input',{bubbles:true}));
const row=view().querySelector('[data-effect-key="buff_marker_only"]');assert.ok(row);
assert.equal(row.closest('.effect-outcome-card').querySelector('.effect-outcome-name').textContent,'空白标记');
assert.equal(view().querySelector('[data-effect-group-header="buff-empty-effect"]').firstElementChild.textContent,'空效果');
const markerCount = buffs.filter(buff => buff.effects.some(ref => ref.effect === 'buff_marker_only')).length;
assert.ok(markerCount >= 21);
assert.equal(row.querySelector('.effect-reference-count').textContent, String(markerCount));
search.value='buff_random_priority';search.dispatchEvent(new window.Event('input',{bubbles:true}));
const priorityRow=view().querySelector('[data-effect-key="buff_random_priority"]');
assert.equal(priorityRow.closest('.effect-outcome-card').querySelector('.effect-outcome-name').textContent,'随机先制加N');
assert.match(priorityRow.textContent,/概率R%/);
priorityRow.click();
assert.match(view().querySelector('pre.preview').textContent,/changeAttr\(add, lazy =/);
assert.equal(view().querySelector('.ce-input'),null,'reference preview remains read only');
dom.window.close();
console.log('✓ 印记词条、事件作用域、动作条件、延期先制、异常免疫、伤害反弹、护盾扣减及自然结束通过');
