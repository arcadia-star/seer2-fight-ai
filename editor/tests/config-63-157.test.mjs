import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createWorkspace,renderInstance,validateBlock,validateEffect,validateInstance,workspaceKeyIssues,paramAllowsNegative} from '../client/src/model.js';
import { installPetVariables, installExtendedFunctions, installSkillAttr, lowerBuffMethodCalls } from './battle-context.mjs';
import { pruneEffectCode } from '../client/src/code-prune.js';

const data=loadWorkspaceFromArg(process.argv[2]||new URL('../client/data/demo.json', import.meta.url));
const ws=createWorkspace(data);
const linkedIds=new Set(data.monsters.filter(x=>x.id>=63&&x.id<=157).flatMap(x=>x.moveIds));
const newSkills=ws.objects.filter(x=>x.kind==='skill'&&linkedIds.has(Number(x.key.split(':')[1]))&&Number(x.key.split(':')[1])>10374);
const checkedSkills=[...new Map([...newSkills,...ws.objects.filter(x=>x.kind==='skill'&&x.reviewed!==true)].map(x=>[x.key,x])).values()];
const usedEffects=new Set(checkedSkills.flatMap(x=>x.effects.map(i=>i.effect).filter(Boolean)));
const blocksFor=(skill,item)=>item.effect!==undefined?renderInstance(ws,skill,item).blocks:[{
    hook:ws.hooks.find(h=>h.code===item.hookCode),hookArgs:item.hookArgs,code:item.code,
}];
assert.equal(data.monsters.filter(x=>x.id>=1&&x.id<=157).length,157);
assert.equal(newSkills.length,689);
assert.deepEqual(workspaceKeyIssues(ws),[]);
for(const pet of data.monsters.filter(x=>x.id>=63)){
    assert.ok(data.features.some(x=>x.key==='feature:'+pet.featureId),pet.defName+' feature');
    if(pet.emblemId>0)assert.ok(data.emblems.some(x=>x.key==='emblem:'+pet.emblemId),pet.defName+' emblem');
    if(pet.emblem2Id>0)assert.ok(data.emblems.some(x=>x.key==='emblem:'+pet.emblem2Id),pet.defName+' emblem2');
    for(const id of pet.moveIds)assert.ok(data.skills.some(x=>x.key==='skill:'+id),pet.defName+' move '+id);
}
for(const effect of ws.skillEffects.filter(x=>usedEffects.has(x.key)))assert.deepEqual(validateEffect(ws,effect),[],effect.key);
for(const skill of checkedSkills)for(const item of skill.effects)assert.deepEqual(item.effect!==undefined
    ?validateInstance(ws,item):validateBlock(ws,{params:[]},item,{object:skill}),[],skill.key);
for(const effect of data.skillEffects.filter(x=>usedEffects.has(x.key))){
    assert.ok(effect.params.length<=10,effect.key+' parameter limit');
    for(const skill of checkedSkills)for(const item of skill.effects.filter(x=>x.effect===effect.key))for(const param of effect.params){
        if(param.type==='default')assert.match(item.args[param.key],paramAllowsNegative(effect,param)?/^-?\d+$/:/^\d+$/,skill.key+' '+param.key);
    }
}
const constants=new Set([...data.hooks,...data.functions].flatMap(x=>x.params.flatMap(p=>p.type==='enum'?p.options:[])));
const translate=code=>lowerBuffMethodCalls(code).replace(/\b(?:weather|skill|emblem|petSex|petType|petCharacter):(\d+)/g,(_,id)=>String(Number(id))).replace(/\bbuff:\d+/g,x=>JSON.stringify(x))
    .replace(/\b(?:atk|def|spk|spf|spd)(?:&(?:atk|def|spk|spf|spd))+\b/g,x=>JSON.stringify(x));
const baseContext=Object.fromEntries([...constants].map(x=>[x,x]));
for(const skill of checkedSkills)for(const item of skill.effects){
    for(const b of blocksFor(skill,item)){
        assert.ok(!/\$[A-Z]/.test(b.code),skill.key+' unresolved parameter');
        new vm.Script(translate(b.code),{filename:skill.key});
    }
}

// Exercise generated DSL with small context mocks, independently of UI rendering.
function simulate(id,options={}){
    const skill=ws.objects.find(x=>x.key==='skill:'+id);
    const pets={self:{pid:1,hp:200,mhp:400,anger:100,weight:80,sex:2,type1:1,type2:0,...options.self},oppo:{pid:2,hp:200,mhp:400,anger:100,weight:80,sex:2,type1:1,type2:0,...options.oppo}};
    const marks=structuredClone(options.marks||{}),record=new Map(),levels={},rolls=[],ranges=[];
    const context={...baseContext,skill:{id,vars:{},[Symbol.toPrimitive]:()=>'skill'}};
    const attributes={power:100,combo:1,criticalPct:0,priority:0,hitPct:100,anger:20,...options.attributes};
    const streakLen=options.hitStreak??options.useStreak??0;
    const baseRound=options.turn??(options.switched?3:1);
    const round=streakLen>0?Math.max(baseRound,streakLen+1):baseRound;
    const previousRecords=Array.from({length:streakLen},(_,idx)=>({round:round-streakLen+idx,turn:1,movePid:pets.self.pid,skill:id,hit:1,damage:options.previousDamage??-1}));
    if(round>1&&options.previousDamage!==undefined&&!previousRecords.length)previousRecords.push({round:round-1,turn:0,movePid:pets.self.pid,damage:options.previousDamage});
    if(options.switched&&!options.firstUse&&!previousRecords.some(record=>record.round>=2&&record.skill===id))previousRecords.push({round:2,turn:0,movePid:pets.self.pid,skill:id});
    let attrName='power',dealt=options.damage??100;
    const mark=(target,id)=>marks[target+':'+id]||{count:0,value:0,round:0};
    const ensure=(target,id)=>marks[target+':'+id]??= {count:0,value:0,round:0};
    const currentTurnRecord={round,turn:1,movePid:pets.self.pid,skill:id,hit:1,critical:options.critical?1:0,get combo(){return attributes.combo;},get damage(){return dealt;}};
    Object.assign(context,{
        recoil:'recoil',
        dealHurt:(s,t,amount)=>{if(t===pets.self)pets.self.hp-=amount;},
        petAttr:(t,k)=>pets[t][k]??0,
        petBuff:(t,id,k)=>mark(t,id)[k]??0,
        petState:(t,k)=>options.states?.[t+':'+k]??0,
        attachPetBuff:(t,id)=>{for(const target of t==='both'?['self','oppo']:[t])ensure(target,id).count+=1;},
        attachPetBuffExt:(t,id,k,v)=>{const b=ensure(t,id);if(k!=='count')b.count=Math.max(b.count,1);b[k]+=v;},
        clearPetBuffCount:(t,id)=>{const b=ensure(t,id),n=b.count;b.count=0;return n;},
        clearPetBuffValue:(t,id)=>{const b=ensure(t,id),n=b.value;b.value=0;return n;},
        consumePetBuffCount:(t,id,n)=>{const b=ensure(t,id);if(n<=0||b.count<n)return 0;b.count-=n;return n;},
        recordTurnValue:(t,scope,k,v)=>record.set(t+':'+scope+':'+k,v),
        readTurnValue:(t,scope,k)=>record.get(t+':'+scope+':'+k)??0,
        ctxReadAttr:()=>attributes[attrName],
        ctxChangeDamage:(op,n)=>{dealt=op==='add'?dealt+n:Math.max(dealt,n);},
        ctxAddDamagePct:n=>{dealt*=1+n/100;},
        ctxSubDamagePct:n=>{dealt*=Math.max(1-n/100,0);},
        ctxReadDamage:()=>dealt,
        arena:{round,turn:1,currentTurnRecord,appearedRecords:options.appearedRecords||[{round:options.switched?2:1,pid:pets.self.pid}],turnRecords:[
            ...previousRecords,
            ...(options.first===false?[{round,turn:0,movePid:pets.oppo.pid}]:[]),
            currentTurnRecord
        ],weatherId:Number(String(options.weather??0).replace(/^weather:/,''))},
        petType:t=>pets[t].type1??1,
        rand100:n=>{rolls.push(n);return options.rollResults?.[rolls.length-1]??options.roll??true;},
        randRange:(a,b)=>{ranges.push([a,b]);return options.random??a;},
        min:Math.min,max:Math.max,abs:Math.abs,
    });
    let currentHook='';
    installSkillAttr(context,{apply:(op,n)=>{
        if(currentHook==='onDamageAttr'){
            if(op==='add')dealt+=n;
            else if(op==='sub')dealt-=n;
            else if(op==='addPct')dealt*=1+n/100;
            else if(op==='subPct')dealt*=Math.max(1-n/100,0);
            else if(op==='nlt')dealt=Math.max(dealt,n);
            else if(op==='ngt')dealt=Math.min(dealt,n);
            else if(op==='final'||op==='set')dealt=n;
            else if(op==='mul')dealt*=n;
            return;
        }
        const key={criticalRate:'criticalPct',accuracyRate:'hitPct',accuracy:'hitAssert',critical:'criticalAssert'}[attrName]||attrName;
        attributes[key]={set:()=>n,final:()=>n,add:()=>(attributes[key]??0)+n,sub:()=>(attributes[key]??0)-n,mul:()=>(attributes[key]??0)*n,nlt:()=>Math.max(attributes[key]??0,n),ngt:()=>Math.min(attributes[key]??0,n)}[op]();
    }});
    context.attachPetBuffExt2=(target,id,field,amount,field2,amount2)=>{
        context.attachPetBuffExt(target,id,field,amount);
        context.attachPetBuffExt(target,id,field2,amount2);
    };
    installPetVariables(context, pets, mark, options.states, { levels, ensureBuff: ensure });
    installExtendedFunctions(context, ws);
    context.skillUseCount=()=>options.useCount??0;
    context.skillLastMissed=()=>options.lastMissed??false;
    const blocks=skill.effects.flatMap(item=>{
        const rendered=item.effect!==undefined?renderInstance(ws,skill,item):{blocks:blocksFor(skill,item)};
        const pruned=pruneEffectCode('',rendered.blocks.map(block=>block.code),skill);
        const source=`(()=>{\n${pruned.variables}\nreturn [${pruned.codes.map(code=>`()=>{\n${code}\n}`).join(',\n')}];\n})()`;
        const callbacks=vm.runInNewContext(translate(source),{...context});
        return rendered.blocks.map((block,index)=>({...block,run:callbacks[index]}));
    });
    const run=hook=>{
        currentHook=hook;
        for(const b of blocks.filter(b=>b.hook.code===hook)){
            if(hook==='onPetAttr'||hook==='onSkillAttr')attrName=b.hookArgs.attr;
            if(hook==='onSkillDefault' && b.hookArgs.when==='critical' && !options.critical)continue;
            if(hook==='onSkillDefault' && b.hookArgs.when==='miss')continue;
            b.run();
        }
    };
    run('onTurnStart');run('onPetAttr');run('onSkillAttr');run('onDamageAttr');
    options.beforeDefault?.({marks,pets,attributes,levels});
    run('onSkillDefault');
    return {attributes,pets,marks,levels,rolls,ranges,dealt};
}
// Dedicated longarm punches preserve strict height comparisons and independent attributes.
for(const switched of [false,true])for(const firstUse of [false,true])assert.equal(
    simulate(10341,{switched,firstUse}).attributes.power,switched&&firstUse?200:100);
for(const turn of [0,1,2]){
    const opening=simulate(10246,{turn});
    assert.equal(opening.attributes.power,turn===1?200:100);
    assert.equal(opening.attributes.priority,1,'首回合词条不改变原有先制引用');
}
const punchIds=[10347,10348,10350,10351,10353,10354,10355,10356,10357];
const punchRefs=new Map([
    [10347,{effect:'taller_than_opponent_power',args:{N:'2'}}],
    [10348,{effect:'height_above_power',args:{A:'100',N:'2'}}],
    [10350,{effect:'shorter_than_opponent_power',args:{N:'2'}}],
    [10351,{effect:'height_above_sure_hit',args:{A:'100'}}],
    [10353,{effect:'sure_hit',args:{}}],
    [10354,{effect:'taller_than_opponent_combo',args:{N:'3'}}],
    [10355,{effect:'height_above_combo',args:{A:'100',N:'3'}}],
    [10356,{effect:'shorter_than_opponent_combo',args:{N:'3'}}],
    [10357,{effect:'height_above_sure_hit',args:{A:'100'}}],
]);
assert.ok(!ws.skillEffects.some(effect=>effect.key==='special_longarm_punch'));
for(const id of punchIds){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.deepEqual(skill.effects,[punchRefs.get(id)]);
    assert.equal(typeof skill.reviewed,'boolean');
    for(const height of [0,99,100,101,150])for(const opponentHeight of [0,99,100,101,150]){
        const {attributes}=simulate(id,{self:{height},oppo:{height:opponentHeight}});
        const power=id===10347&&height>opponentHeight||id===10348&&height>100||id===10350&&height<opponentHeight;
        const combo=id===10354&&height>opponentHeight||id===10355&&height>100||id===10356&&height<opponentHeight;
        const hit=id===10353||[10351,10357].includes(id)&&height>100;
        assert.equal(attributes.power,power?200:100,id+' power');
        assert.equal(attributes.combo,combo?3:1,id+' combo');
        assert.equal(attributes.hitAssert,hit?1:undefined,id+' hit');
        assert.equal(attributes.priority,0,id+' priority unchanged');
        assert.equal(attributes.criticalPct,0,id+' critical unchanged');
    }
}
// Per-stage bonuses and stage-presence multipliers keep the original target/stat and preserve priority.
assert.ok(!data.skillEffects.some(effect=>effect.key==='special_stage_scaling'));
const stageCases=[[10582,'self:spf',15],[10731,'oppo:spf',40],[10735,'oppo:spk',40],
    [10737,'oppo:def',40],[10739,'oppo:atk',40],[10743,'oppo:spd',40],[14544,null,20],[12327,'oppo:def',2,true]];
const stageKeys=new Map([[10582,'self_spf_stage_power'],[10731,'opponent_spf_stage_power'],[10735,'opponent_spk_stage_power'],
    [10737,'opponent_def_stage_power'],[10739,'opponent_atk_stage_power'],[10743,'opponent_spd_stage_power'],
    [14544,'opponent_boosts_critical_rate'],[12327,'opponent_def_boost_power_multiplier']]);
for(const [id,state,amount,multiplier] of stageCases){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    const reference={effect:stageKeys.get(id),args:multiplier?{N:String(amount)}:{A:String(amount)}};
    assert.deepEqual(skill.effects,id===10743
        ?[{effect:'priority_up',args:{N:'1'}},reference]:[reference]);
    assert.equal(typeof skill.reviewed,'boolean');
    for(const level of [-6,-1,0,1,6]){
        const states=state?{[state]:level}:{'oppo:atk':level,'oppo:def':level,'oppo:spk':level,'oppo:spf':level,'oppo:spd':level};
        const {attributes}=simulate(id,{states});
        assert.equal(attributes.power,id===14544?100:multiplier?(level>0?100*amount:100):100+Math.max(level,0)*amount,id+' power');
        assert.equal(attributes.criticalPct,id===14544?Math.max(level,0)*5*amount:0,id+' critical');
        assert.equal(attributes.priority,id===10743?1:0,id+' priority');
    }
    if(state){
        const irrelevant=Object.fromEntries(['self','oppo'].flatMap(target=>['atk','def','spk','spf','spd','hit','eva']
            .map(stat=>[target+':'+stat,6])));
        irrelevant[state]=0;
        assert.equal(simulate(id,{states:irrelevant}).attributes.power,100,'其他能力或目标不影响 '+id);
    }
}
assert.equal(simulate(14544,{states:{'oppo:atk':2,'oppo:def':-1,'oppo:spk':3,'oppo:spf':0,'oppo:spd':1,
    'self:atk':6,'oppo:hit':6,'oppo:eva':6}}).attributes.criticalPct,120,
    '只合计对手五项正数能力等级，不混入弱化、自身、命中或闪避等级');
for(const key of ['self_spf_boost_power','oppo_spf_boost_power','oppo_spk_boost_power','oppo_def_boost_power',
    'oppo_atk_boost_power','oppo_spd_boost_power','opponent_all_boosts_critical','oppo_def_boost_power_multiplier']){
    assert.ok(!data.skillEffects.some(item=>item.key===key),'旧实现已并入专用词条 '+key);
}
// Gender effects use the original pet, preserve both branches and run once per skill.
const genderRules=[
    ...[10390,10394,10399].map(id=>({id,target:'self',powerGender:1})),
    ...[10391,10395,10400].map(id=>({id,target:'self',powerGender:2})),
    {id:10392,target:'oppo',stages:{1:{'oppo:spk':-1},2:{'oppo:atk':-1}}},
    {id:10393,target:'oppo',stages:{1:{'self:spd':1},2:{'self:atk':1}}},
    {id:10396,target:'self',buffs:{1:['buff:03012',50],2:['buff:03011',50]}},
    {id:10397,target:'self',buffs:{1:['buff:03007',70],2:['buff:03008',70]}},
    {id:10401,target:'self',stages:{1:{'self:spk':1,'self:spf':1},2:{'self:atk':1,'self:def':1}}},
    {id:10402,target:'oppo',stages:{1:{'oppo:spk':-1,'oppo:spf':-1},2:{'oppo:atk':-1,'oppo:def':-1}}},
];
const genderStates=Object.fromEntries(['self','oppo'].flatMap(target=>['atk','def','spk','spf','spd']
    .map((stat,index)=>[target+':'+stat,index%2?-2:2])));
const genderMarks=Object.fromEntries(['self','oppo'].flatMap(target=>['buff:03012','buff:03011','buff:03007','buff:03008']
    .map(buff=>[target+':'+buff,{count:2,value:11,round:3}])));
const genderRefs=new Map([
    ...genderRules.filter(rule=>rule.powerGender).map(rule=>[rule.id,[{effect:'self_gender_power_up',args:{X:'petSex:'+rule.powerGender,N:'30'}}]]),
    [10392,[{effect:'opponent_gender_spk_down',args:{X:'petSex:1',N:'1'}},{effect:'opponent_gender_atk_down',args:{X:'petSex:2',N:'1'}}]],
    [10393,[{effect:'opponent_gender_self_speed_up',args:{X:'petSex:1',N:'1'}},{effect:'opponent_gender_self_attack_up',args:{X:'petSex:2',N:'1'}}]],
    [10396,[{effect:'self_gender_buff_value',args:{X:'petSex:1',N:'buff:03012',M:'50'}},{effect:'self_gender_buff_value',args:{X:'petSex:2',N:'buff:03011',M:'50'}}]],
    [10397,[{effect:'self_gender_buff_value',args:{X:'petSex:1',N:'buff:03007',M:'70'}},{effect:'self_gender_buff_value',args:{X:'petSex:2',N:'buff:03008',M:'70'}}]],
    [10401,[{effect:'self_gender_spk_spf_up',args:{X:'petSex:1',N:'1'}},{effect:'self_gender_atk_def_up',args:{X:'petSex:2',N:'1'}}]],
    [10402,[{effect:'opponent_gender_spk_spf_down',args:{X:'petSex:1',N:'1'}},{effect:'opponent_gender_atk_def_down',args:{X:'petSex:2',N:'1'}}]],
]);
for(const rule of genderRules){
    const skill=ws.objects.find(item=>item.key==='skill:'+rule.id);
    assert.deepEqual(skill.effects,genderRefs.get(rule.id),'性别分支各自独立引用二星词条');
    assert.equal(typeof skill.reviewed,'boolean');
    for(const selfGender of [0,1,2])for(const oppoGender of [0,1,2]){
        const gender=rule.target==='self'?selfGender:oppoGender;
        const {attributes,levels,marks}=simulate(rule.id,{self:{sex:selfGender},oppo:{sex:oppoGender},states:genderStates,marks:genderMarks});
        const expectedLevels=Object.fromEntries(Object.entries(rule.stages?.[gender]||{})
            .map(([state,delta])=>[state,genderStates[state]+delta]));
        const expectedMarks=structuredClone(genderMarks);
        const buff=rule.buffs?.[gender];
        if(buff){expectedMarks['self:'+buff[0]].value=buff[1];expectedMarks['self:'+buff[0]].removed=false;}
        assert.deepEqual(levels,expectedLevels,rule.id+' 能力变化');
        assert.deepEqual(marks,expectedMarks,rule.id+' 印记点数');
        assert.equal(attributes.power,rule.powerGender===gender?130:100,rule.id+' 威力');
        assert.equal(attributes.priority,0);
        assert.equal(attributes.combo,1);
        assert.equal(attributes.criticalPct,0);
    }
}
// Parameterized type bonuses still check the opponent's primary type only.
for(const type1 of Array.from({length:22},(_,index)=>index))for(const type2 of [0,5]){
    const {attributes}=simulate(11430,{oppo:{type1,type2}});
    const matches=[5,11,14,18].includes(type1);
    assert.equal(attributes.power,matches?200:100);
    assert.equal(attributes.hitAssert,matches?1:undefined);
    assert.equal(attributes.criticalPct,0);
}
assert.deepEqual(ws.objects.find(item=>item.key==='skill:11430').effects,[
    {effect:'opponent_type_power_multiplier',args:{N:'2',X:'petType:5',Y:'petType:11',Z:'petType:14',W:'petType:18'}},
    {effect:'opponent_type_sure_hit',args:{X:'petType:5',Y:'petType:11',Z:'petType:14',W:'petType:18'}},
]);
assert.ok(!ws.skillEffects.some(effect=>effect.key==='special_type'));
assert.equal(typeof (ws.objects.find(item=>item.key==='skill:11430')).reviewed,'boolean');

// Level comparisons are strict; fear and its probability retain their original timing.
for(const [level,opponentLevel] of [[0,0],[1,2],[2,2],[3,2]]){
    const options={self:{level},oppo:{level:opponentLevel}};
    const higher=level>opponentLevel;
    assert.equal(simulate(10090,options).attributes.power,higher?200:100);
    const fear=simulate(10091,options);
    assert.equal(fear.attributes.hitPct,higher?150:100);
    assert.equal(fear.marks['oppo:buff:00002'].count,1,'恐吓仍无条件赋予害怕');
    for(const roll of [false,true]){
        const result=simulate(10092,{...options,roll,marks:{'oppo:buff:00002':{count:2}}});
        assert.deepEqual(result.rolls,[higher?40:10]);
        assert.equal(result.marks['oppo:buff:00002'].count,roll?3:2);
        assert.equal(result.attributes.power,100);
    }
}
assert.deepEqual(ws.objects.find(item=>item.key==='skill:10091').effects,[
    {effect:'buff_apply_opponent',args:{N:'buff:00002'}},{effect:'higher_level_hit_rate',args:{N:'50'}},
]);
for(const id of [10090,10091,10092]){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.equal(skill.effects.filter(item=>item.effect==='special_level').length,0);
    assert.equal(typeof skill.reviewed,'boolean');
}
assert.deepEqual(ws.objects.find(item=>item.key==='skill:10090').effects,[{effect:'higher_level_power',args:{N:'2'}}]);
assert.deepEqual(ws.objects.find(item=>item.key==='skill:10092').effects,[{
    effect:'level_above_chance_buff_apply_opponent',args:{N:'buff:00002',R:'10',S:'40'},
}]);
assert.ok(!ws.skillEffects.some(effect=>effect.key==='special_level'));

// Weight thresholds, targets and extra-versus-total damage remain distinct.
for(const id of [10087,10097,10750,10758]){
    for(const weight of [0,98,99,100,101,150])for(const opponentWeight of [0,99,100,101,150]){
        const {attributes}=simulate(id,{self:{weight},oppo:{weight:opponentWeight}});
        const threshold=id===10087?opponentWeight:id===10097?99:100;
        assert.equal(attributes.power,weight>threshold?200:100,id+' weight boundary');
        assert.equal(attributes.hitAssert,undefined);
    }
}
for(const damage of [0,40,100])for(const weight of [0,20,120]){
    assert.equal(simulate(10093,{self:{weight},oppo:{weight:7},damage}).dealt,damage+weight);
    assert.equal(simulate(10287,{self:{weight:7},oppo:{weight},damage}).dealt,damage+weight);
    assert.equal(simulate(10278,{self:{weight:7},oppo:{weight},damage}).dealt,weight,
        '造成对手体重值伤害直接设置总伤害，不能当作附加伤害');
}
for(const id of [10087,10093,10097,10278,10287,10750,10758]){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    const expected=id===10087?{effect:'heavier_than_opponent_power',args:{N:'2'}}
        :[10097,10750,10758].includes(id)?{effect:'weight_above_power',args:{A:id===10097?'99':'100',N:'2'}}
        :{effect:{10093:'self_weight_bonus_damage',10278:'opponent_weight_damage',10287:'opponent_weight_bonus_damage'}[id],args:{}};
    assert.deepEqual(skill.effects,[expected]);
    assert.equal(typeof skill.reviewed,'boolean');
}
assert.ok(!ws.skillEffects.some(effect=>effect.key==='special_weight'));
const referencedEffects=new Set(ws.objects.flatMap(item=>item.effects.flatMap(part=>[part.effect,...(part.then||[]).map(c=>c.effect),...(part.else||[]).map(c=>c.effect)]).filter(Boolean)));
assert.deepEqual(data.skillEffects.filter(item=>item.stability!=='stable'&&!item.reviewed&&!referencedEffects.has(item.key)).map(item=>item.key),[],
    '未确认且零引用的词条已清理');

// Simplified healing/full-health effects preserve gameplay with remapped parameters.
for(const id of [10275,10496,10413,10421,10500]){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.equal(typeof skill.reviewed,'boolean');
    for(const useStreak of [0,1,3]){
        const amount=[10275,10496].includes(id)?100:id===10500?125:120;
        assert.equal(simulate(id,{useStreak}).pets.self.hp,200+amount/(useStreak>0?2:1),id+' healing');
    }
}
for(const hp of [0,399,400,401]){
    const {attributes}=simulate(10055,{oppo:{hp,mhp:400}});
    assert.equal(attributes.power,hp>=400?200:100);
    assert.equal(attributes.priority,1,'先发制人的先制效果不变');
}
assert.equal(typeof (ws.objects.find(item=>item.key==='skill:10055')).reviewed,'boolean');

let result=simulate(10531,{marks:{'self:buff:03081':{count:1}}});
assert.equal(result.marks['self:buff:03084'].count,1);assert.equal(result.marks['oppo:buff:03084'].count,1);assert.equal(result.marks['self:buff:03083'],undefined);
result=simulate(10531);assert.equal(result.marks['self:buff:03083'].count,1);assert.equal(result.marks['oppo:buff:03083'].count,1);
// Yite effects preserve generic priority, base healing and domain upgrades.
const yiteDomains=[
    [10531,3083,3084],[10542,3086,3087],[10552,3088,3089],[10594,3105,3106],[10798,3138,3139],
    [11242,3220,3221,5,10],[11252,3226,3227],[11435,3281,3282],[12332,3484,3485],[12343,3489,3490],
    [11231,3218,3219],[13372,3729,3730],[13506,3755,3756],[13634,3778,3779],
    [14431,3885,3886],[14548,3900,3899],[14576,3907,3908],
];
for(const [id,base,upgraded,baseVal,upgradedVal] of yiteDomains){
    const slot = baseVal !== undefined ? 'value' : 'count';
    for(const target of [null,'self','oppo']){
        const marks=target?{[target+':buff:03081']:{count:1}}:{};
        result=simulate(id,{marks});
        const expected=target==='self'?upgraded:base,other=target==='self'?base:upgraded;
        const expectedVal=target==='self'?(upgradedVal ?? 1):(baseVal ?? 1);
        assert.equal(result.marks['self:buff:'+String(expected).padStart(5,'0')]?.[slot],expectedVal,id+' domain');
        assert.equal(result.marks['self:buff:'+String(other).padStart(5,'0')],undefined);
        assert.equal(result.marks['oppo:buff:'+String(expected).padStart(5,'0')]?.[slot],expectedVal,id+' domain applies to both pets');
        assert.equal(result.marks['oppo:buff:'+String(other).padStart(5,'0')],undefined);
        if(target)assert.deepEqual(result.marks[target+':buff:03081'],{count:1},'领域判定不消耗印记');
    }
    result=simulate(id,{marks:{'self:buff:03081':{removed:true}}});
    assert.equal(result.marks['self:buff:'+String(base).padStart(5,'0')]?.[slot],baseVal ?? 1,'印记不存在时不升级领域');
    assert.equal(result.marks['oppo:buff:'+String(base).padStart(5,'0')]?.[slot],baseVal ?? 1);
    assert.equal(result.marks['self:buff:'+String(upgraded).padStart(5,'0')],undefined);
    assert.equal(result.marks['oppo:buff:'+String(upgraded).padStart(5,'0')],undefined);
}
assert.ok(!data.skillEffects.some(effect=>effect.key==='special_yite'),'伊特已拆成二星词条');
const windTornado=ws.objects.find(item=>item.key==='skill:10532');
assert.deepEqual(windTornado.effects,[{effect:'yite_wind_domain_power',args:{A:'100',B:'200',X:'buff:03083',Y:'buff:03084'}}]);
assert.equal(windTornado.reviewed,true);
for(const target of ['self','oppo'])for(const normal of [0,1,2])for(const storm of [0,1,2])for(const power of [60,150]){
    const marks={};
    if(normal)marks[target+':buff:03083']={count:normal};
    if(storm)marks[target+':buff:03084']={count:storm};
    const result=simulate(10532,{marks,attributes:{power,criticalPct:22}});
    assert.equal(result.attributes.power,target==='self'&&storm?200:target==='self'&&normal?100:power,
        '风暴领域覆盖风之领域，只有对手持有领域时不修改威力');
    assert.equal(result.attributes.criticalPct,22);
    assert.deepEqual(result.marks,marks,'属性计算不写入领域印记');
    assert.equal(result.pets.self.hp,200);
}
function assertYiteField(marks,field){
    result=simulate(11235,{marks});
    assert.equal(result.attributes.criticalAssert,[3081,3220,3221].includes(field)?1:undefined);
    result=simulate(11428,{marks});
    assert.equal(result.attributes.power,[3081,3281,3282].includes(field)?125:100);
    assert.equal(result.attributes.priority,1,'通用先制效果保留');
    result=simulate(13499,{self:{mhp:600},marks});
    assert.equal(result.pets.self.hp,[3081,3755,3756].includes(field)?300:250,'仅指定领域使基础回血翻倍');
}
const yiteFieldIds=data.buffs.filter(buff=>buff.name.includes('领域')).map(buff=>buff.key);
assert.ok(yiteFieldIds.length>=35);
for(const id of yiteFieldIds){
    assertYiteField({['self:'+id]:{count:1}},Number(id.slice(5)));
    assertYiteField({['oppo:'+id]:{count:1}});
    assertYiteField({['self:'+id]:{removed:true}});
}
assertYiteField({});
assertYiteField({'self:buff:01004':{count:1}});
result=simulate(13499,{self:{mhp:600},beforeDefault:state=>{state.marks['self:buff:03755']={count:1};}});
assert.equal(result.pets.self.hp,300,'领域在执行时检查，不能在共享变量初始化时缓存');
result=simulate(13499,{self:{mhp:600},marks:{'self:buff:03755':{count:1}},
    beforeDefault:state=>{state.marks['self:buff:03755'].count=0;}});
assert.equal(result.pets.self.hp,250);
for(const id of [...yiteDomains.map(([id])=>id),11235,11428,13499]){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.equal(typeof skill.reviewed,'boolean');
}
assert.deepEqual(ws.objects.find(item=>item.key==='skill:11428').effects,[
    {effect:'priority_up',args:{N:'1'}},
    {effect:'self_any_three_buffs_power_up',args:{N:'25',X:'buff:03081',Y:'buff:03281',Z:'buff:03282'}},
]);
assert.deepEqual(ws.objects.find(item=>item.key==='skill:13499').effects,[
    {effect:'self_any_three_buffs_max_hp_restore_ratio',args:{M:'12',A:'1',B:'2',X:'buff:03081',Y:'buff:03755',Z:'buff:03756'}},
]);
result=simulate(10405,{marks:{'self:buff:03075':{count:3}}});
assert.equal(result.marks['self:buff:03075'].count,2);assert.equal(result.attributes.combo,2);
result=simulate(10405);assert.equal(result.attributes.combo,1);
result=simulate(10417,{marks:{'self:buff:03067':{count:1}}});
assert.equal(result.marks['self:buff:03067'].count,1);assert.equal(result.attributes.power,200);
for(const id of [10266,10268,10272,10417,10418,10424,10425,10426]){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.ok(skill.effects.length>=1&&skill.effects.every(e=>e.effect&&e.effect!=='special_heart_marks'));
    assert.equal(typeof skill.reviewed,'boolean');
}
for(const [id,attribute,amount] of [[10266,'hitAssert',1],[10268,'combo',7],[10272,'power',200]]){
    for(const replacement of [false,true]){
        const marks={'oppo:buff:03045':{count:2}};
        if(replacement)marks['oppo:buff:03046']={count:1};
        result=simulate(id,{marks,random:7});
        assert.equal(result.attributes[attribute],amount);
        assert.equal(result.marks['oppo:buff:03045'].count,replacement?2:0);
    }
    result=simulate(id,{marks:{'self:buff:03045':{count:2}}});
    assert.equal(result.attributes[attribute],attribute==='power'?100:attribute==='combo'?1:undefined);
}
result=simulate(10268,{marks:{'oppo:buff:03045':{count:1}},random:8});
assert.equal(result.attributes.combo,8);
assert.deepEqual(result.ranges,[[5,8]]);
for(const replacement of [false,true]){
    const marks={'self:buff:03066':{count:2}};
    if(replacement)marks['self:buff:03067']={count:1};
    for(const id of [10417,10418]){
        result=simulate(id,{marks});
        assert.equal(id===10417?result.attributes.power:result.levels['self:atk'],id===10417?200:2);
        assert.equal(result.marks['self:buff:03066'].count,replacement?2:0);
    }
}
result=simulate(10418);assert.equal(result.levels['self:atk'],1,'无印记时仍强化一级');
result=simulate(10424,{marks:{'self:buff:03066':{count:1},'oppo:buff:03045':{count:1}}});
assert.equal(result.attributes.power,200);assert.equal(result.marks['self:buff:03066'].count,1);assert.equal(result.marks['oppo:buff:03045'].count,1);
for(const id of [10425,10426]){
    for(const heart of [3045,3046])for(const red of [3066,3067]){
        result=simulate(id,{marks:{['oppo:buff:'+String(heart).padStart(5,'0')]:{count:2},['self:buff:'+String(red).padStart(5,'0')]:{count:3}}});
        assert.equal(result.marks['oppo:buff:'+String(heart).padStart(5,'0')].count,heart===3045?0:2);
        assert.equal(result.marks['self:buff:'+String(red).padStart(5,'0')].count,red===3066?0:3);
        if(id===10425)assert.equal(result.attributes.power,200);
        else assert.equal(result.marks['self:buff:03068'].count,1);
    }
    for(const marks of [{'oppo:buff:03045':{count:2}},{'self:buff:03066':{count:3}}]){
        result=simulate(id,{marks});
        assert.deepEqual(result.marks,marks,'缺少任一侧印记时均不消耗');
        assert.equal(result.attributes.power,100);
    }
}
// Fantasy attributes consume before queries; default effects check and consume at execution.
const fantasySkills=[10688,10689,10690,10692,10695,10699,10700];
const earlyFantasy=new Set([10688,10692,10699]);
const fantasyMarks='self:buff:03124',realFantasy='self:buff:03125';
function assertFantasyResult(id,result,active,random=4){
    assert.equal(result.attributes.combo,active&&id===10688?2:active&&id===10699?random:1);
    assert.equal(result.attributes.hitAssert,active&&id===10692?1:undefined);
    for(const [skill,field] of [[10689,'spk'],[10695,'def'],[10700,'spf']]){
        assert.equal(result.levels['self:'+field]??0,active&&id===skill?1:0);
    }
    assert.equal(result.marks['oppo:buff:01002']?.count??0,active&&id===10690?1:0);
}
for(const id of fantasySkills){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.ok(skill.effects.length>=1&&skill.effects.every(e=>e.effect&&e.effect!=='special_fantasy'));
    assert.equal(typeof skill.reviewed,'boolean');
    for(const marks of [{},{[fantasyMarks]:{count:2}},{[realFantasy]:{count:1}},
        {[fantasyMarks]:{count:2},[realFantasy]:{count:1}},
        {'oppo:buff:03124':{count:2},'oppo:buff:03125':{count:1}}]){
        const normal=marks[fantasyMarks]?.count??0,replacement=marks[realFantasy]?.count??0;
        result=simulate(id,{marks,beforeDefault:state=>{
            assert.equal(state.marks[fantasyMarks]?.count??0,earlyFantasy.has(id)&&!replacement?0:normal,
                id+' consumption phase');
            assert.equal(state.levels['self:spk']??0,0);
            assert.equal(state.levels['self:def']??0,0);
            assert.equal(state.levels['self:spf']??0,0);
            assert.equal(state.marks['oppo:buff:01002']?.count??0,0);
        }});
        assertFantasyResult(id,result,Boolean(normal||replacement));
        assert.equal(result.marks[fantasyMarks]?.count??0,replacement?normal:0);
        assert.equal(result.marks[realFantasy]?.count??0,replacement);
        assert.deepEqual(result.marks['oppo:buff:03124'],marks['oppo:buff:03124']);
    }
    if(!earlyFantasy.has(id)){
        result=simulate(id,{beforeDefault:state=>{state.marks[fantasyMarks]={count:1};}});
        assertFantasyResult(id,result,true);
        assert.equal(result.marks[fantasyMarks].count,0,'默认事件执行前新获得的幻想可消耗');
        result=simulate(id,{marks:{[fantasyMarks]:{count:2}},beforeDefault:state=>{state.marks[fantasyMarks].count=0;}});
        assertFantasyResult(id,result,false);
        result=simulate(id,{marks:{[fantasyMarks]:{count:2}},beforeDefault:state=>{state.marks[realFantasy]={count:1};}});
        assertFantasyResult(id,result,true);
        assert.equal(result.marks[fantasyMarks].count,2,'执行前获得真实幻想后不再消耗幻想');
    }
}
result=simulate(10699,{marks:{[fantasyMarks]:{count:1}},random:5});assertFantasyResult(10699,result,true,5);
result=simulate(10699,{marks:{[realFantasy]:{count:1}},random:4});
assertFantasyResult(10699,result,true,4);
assert.deepEqual(result.ranges,[[4,5]]);

result=simulate(10779,{marks:{'self:buff:03136':{count:2}}});
assert.equal(result.marks['self:buff:03136'].count,1);assert.equal(result.attributes.power,200);
result=simulate(10645,{marks:{'self:buff:03117':{count:1}}});
assert.equal(result.marks['self:buff:03117'].count,0);assert.equal(result.levels['self:spf'],-1);assert.equal(result.levels['oppo:spf'],-1);
result=simulate(10642,{marks:{'self:buff:03117':{count:1}}});
assert.equal(result.attributes.hitPct,95);assert.equal(result.marks['self:buff:03117'].count,0);
assert.equal(result.marks['self:buff:01005'].count,1);assert.equal(result.marks['oppo:buff:01005'].count,1);
result=simulate(10835,{self:{emblems:[300075]},hits:3,random:3,roll:false});assert.deepEqual(result.rolls,[15,15,15]);
result=simulate(11418,{marks:{'oppo:buff:03279':{count:2}}});
assert.equal(result.marks['oppo:buff:03279'].count,1);assert.equal(result.marks['oppo:buff:00004'].count,1);
result=simulate(10666,{self:{mhp:500}});assert.equal(result.dealt,100);
result=simulate(10666,{self:{mhp:800}});assert.equal(result.dealt,180);
result=simulate(10709,{self:{hp:20,mhp:400}});assert.equal(result.pets.self.hp,140);
result=simulate(10709,{self:{hp:40,mhp:400}});assert.equal(result.pets.self.hp,130);
result=simulate(10848,{marks:{'oppo:buff:00004':{count:1},'oppo:buff:00005':{count:1}}});assert.equal(result.attributes.power,400);
result=simulate(10835,{hits:3,random:3,rollResults:[false,true,true]});
assert.deepEqual(result.rolls,[10,10]);assert.equal(result.marks['oppo:buff:00004'].count,1,'成功后只添加一次');
result=simulate(10835,{hits:3,random:3,roll:false});assert.deepEqual(result.rolls,[10,10,10]);
result=simulate(13366,{turn:1});assert.equal(result.attributes.criticalAssert,undefined);
result=simulate(13366,{turn:2,previousDamage:149});assert.equal(result.attributes.criticalAssert,1);
result=simulate(13366,{turn:2,previousDamage:-1});assert.equal(result.attributes.criticalAssert,undefined);
for(const previousDamage of [149,150,151]){result=simulate(13367,{turn:2,previousDamage});assert.equal(result.dealt,previousDamage>150?150:100);}
result=simulate(10795);assert.equal(result.marks['oppo:buff:03137'].value,-1);
result=simulate(10805);assert.equal(result.pets.self.hp,300);assert.equal(result.marks['self:buff:03140'].count,1);
result=simulate(11399);assert.equal(result.pets.self.hp,300);assert.equal(result.pets.oppo.anger,120);
result=simulate(11433,{weather:'weather:20012'});assert.equal(result.pets.self.anger,130,'古战场天气恢复30点怒气，无需印记');
result=simulate(11433,{weather:'weather:20001',marks:{'self:buff:20012':{count:1}}});
assert.equal(result.pets.self.anger,100,'古战场印记不能代替天气条件');
result=simulate(11433);assert.equal(result.pets.self.anger,100,'没有古战场天气时不恢复怒气');
for(const count of [0,1,3]){
    const converted=simulate(10098,{marks:count>0?{'self:buff:03005':{count,round:2}}:{}});
    if(count>0)assert.equal(converted.marks['self:buff:03005'].count,0);
    assert.equal(converted.marks['self:buff:03016']?.round??0,count);
    assert.equal(converted.marks['self:buff:03016']?.value??0,count>0?75:0);
    const poisoned=simulate(10044,{marks:{...(count>0?{'self:buff:03019':{count,round:2}}:{}),'oppo:buff:01004':{value:1,round:4}}});
    assert.equal(poisoned.marks['oppo:buff:01004'].value,50);
    assert.equal(poisoned.marks['oppo:buff:01004'].round,4+count);
}
result=simulate(10042,{damage:40,marks:{'self:buff:03019':{count:1,value:90}},beforeDefault:state=>{
    assert.equal(state.marks['self:buff:03019'].count,1,'伤害结束前不提前清空');
    state.marks['self:buff:03019'].count=3;
}});assert.equal(result.pets.self.hp,230,'使用伤害结束时的数量');
result=simulate(10042,{damage:40,marks:{'self:buff:03019':{count:3,value:90}}});
assert.equal(result.marks['self:buff:03019'].count,0,'清空种子能量层数');
assert.equal(result.pets.self.hp,230,'每层恢复实际造成伤害的1/4，不使用印记点数');
assert.equal(result.dealt,40,'恢复词条不改变实际伤害');
result=simulate(10042,{damage:160,marks:{'self:buff:03019':{count:2}}});assert.equal(result.pets.self.hp,280);
result=simulate(10042,{damage:40});assert.equal(result.pets.self.hp,200);assert.equal(result.dealt,40);
result=simulate(10042,{damage:0,marks:{'self:buff:03019':{count:4}}});assert.equal(result.pets.self.hp,200);assert.equal(result.dealt,0);

// Sound waves consume opponent values, keep count/round and apply only this skill's outcome.
const soundWaveIds=[10295,10296,10299,10303,10741];
const soundWaveRefs=new Map([
    [10295,{effect:'clear_opponent_buff_value_restore',args:{X:'buff:03050',A:'2'}}],
    [10296,{effect:'clear_opponent_buff_value_apply_opponent',args:{X:'buff:03050',N:'buff:03051'}}],
    [10299,{effect:'clear_opponent_buff_value_apply_self',args:{X:'buff:03050',N:'buff:04003'}}],
    [10303,{effect:'clear_opponent_buff_value_hp_loss',args:{X:'buff:03050',A:'2'}}],
    [10741,{effect:'clear_opponent_buff_value_absorb_anger',args:{X:'buff:03050'}}],
]);
assert.ok(!ws.skillEffects.some(effect=>effect.key==='special_sound_wave'));
for(const id of soundWaveIds){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.deepEqual(skill.effects,[soundWaveRefs.get(id)]);
    assert.equal(typeof skill.reviewed,'boolean');
}
for(const id of soundWaveIds)for(const value of [0,1,40,120])for(const anger of [0,25,100]){
    const marks={...(value>0?{'oppo:buff:03050':{point:value,round:3}}:{}),'self:buff:03050':{point:90,round:4}};
    const outcome=simulate(id,{marks,oppo:{anger},beforeDefault:state=>{
        if(value>0)assert.equal(state.marks['oppo:buff:03050'].point,value,id+' only consumes in the default hook');
        assert.equal(state.pets.self.hp,200);
        assert.equal(state.pets.oppo.hp,200);
    }});
    if(value>0)assert.equal(outcome.marks['oppo:buff:03050'].point,0);
    assert.deepEqual(outcome.marks['self:buff:03050'],marks['self:buff:03050']);
    assert.equal(outcome.pets.self.hp,200+(id===10295?value*2:0));
    assert.equal(outcome.pets.oppo.hp,200-(id===10303?value*2:0));
    assert.equal(outcome.pets.self.anger,100+(id===10741?Math.min(value,anger):0));
    assert.equal(outcome.pets.oppo.anger,anger-(id===10741?Math.min(value,anger):0));
    assert.equal(outcome.marks['oppo:buff:03051']?.value??0,id===10296?value:0);
    assert.equal(outcome.marks['self:buff:04003']?.point??0,id===10299?value:0);
    assert.deepEqual(outcome.levels,{});
    assert.equal(outcome.dealt,100,'音波的体力扣减不计为附加伤害');
}
for(const id of soundWaveIds)for(const [initial,current] of [[0,40],[40,0],[40,75]]){
    const outcome=simulate(id,{marks:initial>0?{'oppo:buff:03050':{point:initial,round:3}}:{},beforeDefault:state=>{
        assert.equal(state.marks['oppo:buff:03050']?.point??0,initial);
        if(current>0)state.marks['oppo:buff:03050']={point:current,round:3};
        else delete state.marks['oppo:buff:03050'];
    }});
    assert.equal(outcome.marks['oppo:buff:03050']?.point??0,0);
    assert.equal(outcome.pets.self.hp,200+(id===10295?2*current:0));
    assert.equal(outcome.pets.oppo.hp,200-(id===10303?2*current:0));
    assert.equal(outcome.marks['oppo:buff:03051']?.value??0,id===10296?current:0);
    assert.equal(outcome.marks['self:buff:04003']?.point??0,id===10299?current:0);
    assert.equal(outcome.pets.self.anger,100+(id===10741?current:0));
    assert.equal(outcome.pets.oppo.anger,100-(id===10741?current:0));
}
{
    const skill=ws.objects.find(item=>item.key==='skill:10295');
    const original=skill.effects;
    try{
        skill.effects=[...original,structuredClone(original[0])];
        const outcome=simulate(10295,{marks:{'oppo:buff:03050':{point:40}}});
        assert.equal(outcome.pets.self.hp,280,'重复引用音波逐次消耗，不能重复使用已消耗的数值');
    }finally{skill.effects=original;}
}

// Drunkenness preserves strong-over-mild priority and independent combo rolls.
const drunkIds=[10639,10640,10641,10643,10644,10645,10647,10648,10650,10651];
for(const id of drunkIds){
    const skill=ws.objects.find(item=>item.key==='skill:'+id);
    assert.ok(skill.effects.length>=1&&skill.effects.every(e=>e.effect&&e.effect!=='special_drunk'));
    assert.equal(typeof skill.reviewed,'boolean');
}
const drinkConsumers=new Set([10641,10645,10648]);
const drunkStates={'self:atk':-1,'self:spk':2,'self:spf':2,'oppo:spf':-2,'self:spd':1,'oppo:spd':3};
for(const id of drunkIds)for(const [mild,strong] of [[0,0],[2,0],[0,3],[2,3]]){
    const marks={...(mild>0?{'self:buff:03117':{count:mild,round:2}}:{}),...(strong>0?{'self:buff:03118':{count:strong,round:3}}:{}),
        'oppo:buff:03117':{count:4},'oppo:buff:03118':{count:5},
        'self:buff:03018':{value:11,round:4},'self:buff:01005':{count:2},'oppo:buff:01005':{count:4}};
    const active=Boolean(mild||strong),consumes=drinkConsumers.has(id);
    const outcome=simulate(id,{marks,states:drunkStates,beforeDefault:state=>{
        assert.equal(state.marks['self:buff:03117']?.count??0,mild);
        assert.equal(state.marks['self:buff:03118']?.count??0,strong);
        assert.deepEqual(state.levels,{},'默认事件之前不写能力等级');
    }});
    const deltas={};
    if(id===10643){deltas['self:atk']=1;if(strong)deltas['self:spk']=1;}
    if(id===10651){deltas['self:spk']=1;if(strong)deltas['self:spd']=1;}
    if(id===10645&&active){deltas['self:spf']=-1;deltas['oppo:spf']=-1;}
    if(id===10648&&active){deltas['self:spd']=-1;deltas['oppo:spd']=-1;}
    assert.deepEqual(outcome.levels,Object.fromEntries(Object.entries(deltas).map(([key,delta])=>[key,drunkStates[key]+delta])),id+' stages');
    assert.equal(outcome.attributes.criticalPct,id===10640?(strong?95:mild?50:0):0);
    assert.equal(outcome.attributes.power,id===10644?(strong?200:mild?150:100):100);
    assert.equal(outcome.attributes.anger,id===10650?(strong?-10:mild?5:20):20);
    assert.equal(outcome.attributes.hitAssert,id===10644?1:undefined,'稀里糊涂的必中独立保留');
    assert.equal(outcome.attributes.combo,id===10647?(strong?3:mild?2:1):1);
    assert.deepEqual(outcome.ranges,id===10647?[...(mild&&!strong?[[2,3]]:[]),...(strong?[[3,5]]:[])]:[]);
    assert.equal(outcome.marks['self:buff:03018'].value,id===10641&&active?25:11);
    const upgrading=id===10639&&active;
    assert.equal(outcome.marks['self:buff:03117']?.count??0,upgrading?0:id===10639?1:consumes&&!strong?0:mild);
    assert.equal(outcome.marks['self:buff:03118']?.count??0,upgrading?strong+1:consumes&&strong?0:strong);
    assert.deepEqual(outcome.marks['oppo:buff:03117'],marks['oppo:buff:03117']);
    assert.deepEqual(outcome.marks['oppo:buff:03118'],marks['oppo:buff:03118']);
}
for(const id of [10641,10645,10648])for(const [initial,current] of [[0,2],[2,0],[2,3]]){
    const outcome=simulate(id,{marks:initial>0?{'self:buff:03117':{count:initial,round:2}}:{},beforeDefault:state=>{
        assert.equal(state.marks['self:buff:03117']?.count??0,initial);
        if(current>0)state.marks['self:buff:03117']={count:current,round:2};
        else delete state.marks['self:buff:03117'];
    }});
    assert.equal(outcome.marks['self:buff:03117']?.count??0,0);
    assert.equal(outcome.marks['self:buff:03018']?.value??0,id===10641&&current>0?25:0);
    const stat=id===10645?'spf':id===10648?'spd':null;
    assert.deepEqual(outcome.levels,stat&&current>0?{['self:'+stat]:-1,['oppo:'+stat]:-1}:{});
}
for(const marks of [{},{'self:buff:03117':{count:1}},{'self:buff:03118':{count:1}},
    {'self:buff:03117':{count:1},'self:buff:03118':{count:1}}]){
    const outcome=simulate(10647,{marks});
    const tipsy=!!marks['self:buff:03117'],drunk=!!marks['self:buff:03118'];
    assert.equal(outcome.attributes.combo,drunk?3:tipsy?2:1);
    assert.deepEqual(outcome.ranges,[...(tipsy&&!drunk?[[2,3]]:[]),...(drunk?[[3,5]]:[])]);
}

// Regenerated pending skills: preserve target, count and damage semantics.
result=simulate(10051,{oppo:{hp:30},damage:100});assert.equal(result.dealt,29);
result=simulate(10051,{oppo:{hp:30},damage:20});assert.equal(result.dealt,20);
result=simulate(10051,{oppo:{hp:1},damage:100});assert.equal(result.dealt,0);
result=simulate(10066,{oppo:{hp:1000,mhp:1000},damage:40});assert.equal(result.dealt,220);
result=simulate(10066,{oppo:{hp:400,mhp:400},damage:40});assert.equal(result.dealt,140);
result=simulate(10066,{oppo:{hp:399,mhp:400},damage:40});assert.equal(result.dealt,40);
result=simulate(10073,{marks:{'oppo:buff:03004':{count:1}},states:{'oppo:def':3,'oppo:spf':2}});
assert.equal(result.attributes.oppoDefStage,0);assert.equal(result.attributes.oppoSpfStage,0);assert.deepEqual(result.levels,{},'忽略强化不能清除强化');
result=simulate(10073,{marks:{'self:buff:03004':{count:1}}});assert.equal(result.attributes.oppoDefStage,undefined);
result=simulate(10093,{self:{weight:120},oppo:{weight:20},damage:40});assert.equal(result.dealt,160);
result=simulate(10115,{marks:{'oppo:buff:01004':{value:3,round:2}}});
assert.deepEqual(result.marks['oppo:buff:01004'],{value:6,round:2},'流血数值翻倍，回合不变');
result=simulate(10115);assert.equal(result.marks['oppo:buff:01004'],undefined,'更新不存在的印记不创建记录');
for(const count of [1,2,5]){
    result=simulate(11426,{marks:{'oppo:buff:03279':{count,round:4}}});
    assert.deepEqual(result.marks['oppo:buff:03279'],{count:3,round:4},'只设置已有印记数量');
}
result=simulate(11426);assert.equal(result.marks['oppo:buff:03279'],undefined,'数量设定不添加新印记');
result=simulate(11426,{marks:{'oppo:buff:03279':{count:0,round:4,removed:true}}});
assert.equal(result.marks['oppo:buff:03279'].count,0,'已清空的印记不被数量设定复活');
result=simulate(10082,{marks:{'oppo:buff:01003':{count:1,round:3}}});
assert.deepEqual(result.marks['oppo:buff:01003'],{count:1,round:5},'回合加法保持原先的作用目标');
result=simulate(10082);assert.equal(result.marks['oppo:buff:01003'],undefined);
result=simulate(10161,{damage:40,marks:{'self:buff:03049':{point:90},'oppo:buff:03049':{point:200}}});
assert.equal(result.dealt,130);assert.equal(result.marks['self:buff:03049'].point,0);
assert.equal(result.marks['oppo:buff:03049'].point,200);
result=simulate(10168,{hitStreak:1});assert.equal(result.marks['self:buff:03001'].value,10);
result=simulate(10168,{hitStreak:2,marks:{'self:buff:03001':{value:15,round:0}}});assert.equal(result.marks['self:buff:03001'].value,20);
result=simulate(10168,{hitStreak:3,marks:{'self:buff:03001':{value:20,round:0}}});assert.equal(result.marks['self:buff:03001'].value,20);
result=simulate(10168);assert.equal(result.marks['self:buff:03001'],undefined);
result=simulate(10278,{oppo:{weight:80},damage:100});assert.equal(result.dealt,80,'造成体重值伤害，与附加伤害区分');
result=simulate(10299,{marks:{'oppo:buff:03050':{point:60},'self:buff:03050':{point:90}}});
assert.equal(result.marks['oppo:buff:03050'].point,0);
assert.equal(result.marks['self:buff:03050'].point,90);assert.equal(result.marks['self:buff:04003'].point,60);
result=simulate(10299);assert.equal(result.marks['self:buff:04003'],undefined);
result=simulate(10303,{marks:{'oppo:buff:03050':{point:60},'self:buff:03050':{point:90}}});
assert.equal(result.pets.oppo.hp,80);assert.equal(result.pets.self.hp,200);assert.equal(result.dealt,100);
assert.equal(result.marks['oppo:buff:03050'].point,0);assert.equal(result.marks['self:buff:03050'].point,90);
for(const [marks,combo,damage] of [
    [{},1,100], [{'self:buff:03053':{count:1}},3,100], [{'self:buff:03054':{count:1}},1,200],
    [{'self:buff:03053':{count:1},'self:buff:03054':{count:1}},3,200],
]){
    result=simulate(10312,{marks});assert.equal(result.attributes.combo,combo);assert.equal(result.dealt,damage);
}
result=simulate(13371,{self:{spk:180},damage:40});assert.equal(result.dealt,70);assert.equal(result.attributes.hitAssert,1);
result=simulate(13499,{self:{mhp:600}});assert.equal(result.pets.self.hp,250);
result=simulate(13499,{self:{mhp:600},marks:{'self:buff:03081':{count:1}}});assert.equal(result.pets.self.hp,300);
for(const [rollResults,def,spf] of [[ [true,false],-1,undefined ],[ [false,true],undefined,-1 ],[ [true,true],-1,-1 ],[ [false,false],undefined,undefined ]]){
    result=simulate(10142,{rollResults});assert.deepEqual(result.rolls,[50,50]);
    assert.equal(result.levels['oppo:def'],def);assert.equal(result.levels['oppo:spf'],spf);
}
assert.deepEqual(ws.objects.find(s=>s.key==='skill:10774').effects.map(item=>item.hookCode),['onSkillAttr','onSkillDefault']);
assert.equal(simulate(10774,{random:1}).marks['oppo:buff:03013'].value,15);
assert.equal(simulate(10774,{random:2}).marks['self:buff:03016'].value,50);
assert.equal(simulate(10774,{random:3}).attributes.priority,1);
assert.equal(simulate(10774,{random:4,self:{hp:40,mhp:400}}).marks['self:buff:03023'].count,1);
assert.deepEqual(ws.objects.find(s=>s.key==='skill:10049').effects,[{
    effect:'clear_self_buff_set_opponent_buff_round',args:{X:'buff:03019',N:'buff:03002',M:'0'},
}]);
for(const id of [10309,10311,10378,10432]){
    assert.deepEqual(ws.objects.find(s=>s.key==='skill:'+id).effects,[{effect:'no_battle_effect',args:{}}]);
    result=simulate(id);assert.equal(result.dealt,100);assert.equal(result.pets.self.hp,200);assert.deepEqual(result.marks,{});
}
console.log('✓ 精灵 63–157 的关联、全部新技能校验、代码语法及关键效果分支通过');
