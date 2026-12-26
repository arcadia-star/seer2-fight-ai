import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
/**
 * smoke.mjs —— node 环境冒烟测试（不依赖浏览器）
 * 运行：node tests/smoke.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allEffects,
  derivedVars,
  createSeedWorkspace,
  createWorkspace,
  workspaceStats,
  validateBlock,
  validateEffect,
  validateInstance,
  renderText,
  renderCode,
  renderObject,
  createEffect,
  effectDescription,
  createBlock,
  createInstance,
  createParam,
  createExtendedFunction,
  completionCatalog,
  makeId,
  normalizeWorkspace,
  allFunctions,
} from '../client/src/model.js';
import { getCompletions, diagnosticsFor } from '../client/src/completion.js';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('模型层：');
const demoData = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const fixtureEffect = createEffect({
  key: 'test_chance_stat_down',
  name: '概率弱化能力',
  text: '{{R}}%弱化对手{{S}}{{N}}级',
  params: [
    createParam({ key: 'R', type: 'default', defaultValue: '5' }),
    createParam({ key: 'S', type: 'enum', options: ['物防', '特防', '物攻', '特攻', '速度'], defaultValue: '物防' }),
    createParam({ key: 'N', type: 'default', defaultValue: '1' }),
  ],
  blocks: [createBlock({ hookCode: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'if(rand100($R)){\n    oppo.defStage -= $N\n}' })],
});
const ws = createWorkspace({
  ...demoData,
  skillEffects: [fixtureEffect],
  objects: [{ key: 'skill:test', kind: 'skill', name: '拍打', effects: [createInstance({
    effect: fixtureEffect.key, args: { R: '5', S: '物防', N: '1' },
  })] }],
});

check('demo effects use the unified schema', () => {
  const skillGroup = {
    onTurnStart: 'turn-start-this', onMoveStart: 'move-start-this', onMoveEnd: 'move-end-this', onTurnEnd: 'turn-end-this',
    onSkillAttr: 'skill-attribute-this', onSkillDefault: 'skill-default-this',
    onDamageAttr: 'damage-attribute-this', onPetAttr: 'pet-attribute-this',
  };
  assert.equal(Object.hasOwn(demoData, 'effects'), false);
  for (const effect of allEffects(demoData)) {
    assert.equal(Object.hasOwn(effect, 'kind'), false, effect.key);
    assert.equal(Object.hasOwn(effect, 'stars'), false, effect.key);
  }
  for (const effect of demoData.skillEffects) {
    if (effect.role === 'gate') {
      assert.equal(effect.group, 'skill-gate', effect.key);
      continue;
    }
    const block = effect.blocks.find(block => block.args.target === 'this' && Object.hasOwn(skillGroup, block.hook));
    const expectedGroup = ['no_battle_effect', 'not_implemented'].includes(effect.key) ? 'skill-empty-effect' : (skillGroup[block?.hook] || 'skill-other');
    assert.equal(effect.group, expectedGroup, effect.key);
  }
});

check('demo references and effect definitions are valid', () => {
  const demo = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
  const skillKeys = new Set(demo.skills.map((skill) => skill.key));
  for (const monster of demo.monsters) {
    for (const moveId of monster.moveIds || []) {
      assert.ok(skillKeys.has(`skill:${moveId}`), `monster ${monster.id} references missing skill ${moveId}`);
    }
  }

  const workspace = createWorkspace(demo);
  const errors = [];
  for (const effect of allEffects(workspace)) {
    for (const issue of validateEffect(workspace, effect)) {
      if (issue.severity === 'error') errors.push(`${effect.key}: ${issue.message}`);
    }
  }
  for (const object of workspace.objects) {
    for (const item of object.effects || []) {
      const issues = item.effect !== undefined
        ? validateInstance(workspace, item)
        : validateBlock(workspace, null, item, { object });
      for (const issue of issues) {
        if (issue.severity === 'error') errors.push(`${object.key}: ${issue.message}`);
      }
    }
  }
  assert.deepEqual(errors, []);
});

check('禁音清空对手音波值，身高体重等级可用于属性配置', () => {
  const skill = demoData.skills.find((item) => item.key === 'skill:10295');
  const usage = skill.effects.find((item) => item.effect === 'clear_opponent_buff_value_restore');
  assert.deepEqual(usage.args, { X: 'buff:03050', A: '2' });
  const effect = demoData.skillEffects.find((item) => item.key === usage.effect);
  assert.equal(effect.name, '恢复自身体力N点');
  assert.deepEqual(effect.conditions, ['清空对手X印记数值']);
  assert.equal(effect.variables, undefined);
  assert.equal(effect.blocks.length, 1);
  assert.equal(effect.blocks[0].hook, 'onSkillDefault');
  assert.match(effect.blocks[0].code, /oppo\.consumeBuff\(\$X\)/);
  const workspace = createWorkspace(demoData);
  const preview = renderObject(workspace, workspace.objects.find(item => item.key === skill.key));
  assert.match(preview, /self\.hp \+= 2 \* t1/);
  for (const [collection, name] of [[demoData.hooks, 'onPetAttr']]) {
    const options = collection.find((item) => item.key === name).params.find((item) => item.key === 'attr').options;
    for (const attr of ['height', 'weight', 'level']) assert.ok(options.includes(attr));
  }
});

check('爱的名义效果只在持有印记时生效', () => {
  for (const [id, key, value] of [
    [10362, 'self_has_buff_physical_defense_up', '1'],
    [10364, 'self_has_buff_hp_restore', '125'],
    [10365, 'self_has_buff_damage_minimum', '100'],
  ]) {
    const skill = demoData.skills.find((item) => item.key === `skill:${id}`);
    const usage = skill.effects.find((item) => item.effect === key);
    assert.deepEqual(usage.args, { X: 'buff:03057', N: value });
    const effect = demoData.skillEffects.find((item) => item.key === key);
    assert.match(effect.blocks[0].code, /self\.hasBuff\(\$X\)/);
    if (key === 'self_has_buff_damage_minimum') {
      assert.match(effect.blocks[0].code, /^changeAttr\(nlt, \$N, condition =/);
    }
  }
});

check('旧技能数据迁移为 key，移除 id、sourceId 和 note', () => {
  const restored = normalizeWorkspace({ skills: [{ id: 'object-skill-10001', sourceId: 'skill:10001', note: 'todo', group: '迪兰特' }] });
  assert.equal(restored.objects[0].key, 'skill:10001');
  assert.equal(normalizeWorkspace({ skills: [{ sourceId: '10002' }] }).objects[0].key, 'skill:10002');
  for (const field of ['id', 'sourceId', 'note', 'group']) assert.equal(field in restored.objects[0], false);
});

check('旧配置中的特攻状态 spa 迁移为 spk', () => {
  const restored = normalizeWorkspace({
    functions: [{ key: 'changePetState', params: [{ key: 'state', type: 'enum', options: ['atk', 'spa'] }] }],
    effects: [{ key: 'old_boost', name: '旧强化', blocks: [{ hook: 'onSkillDefault', code: 'changePetState(add,self,atk&spa,1)' }] }],
    skills: [{ key: 'skill:1', effects: [{ hook: 'onSkillDefault', code: 'changePetState(sub,oppo,spa,1)' }] }],
  });
  assert.deepEqual(restored.functions[0].params[0].options.map((option) => option.key), ['atk', 'spk']);
  assert.equal(restored.skillEffects[0].blocks[0].code, 'changePetState(add,self,atk&spk,1)');
  assert.equal(restored.objects[0].effects[0].code, 'changePetState(sub,oppo,spk,1)');
});

check('印记键补齐五位，不按旧语料编号自动改写或删除', () => {
  const objects = normalizeWorkspace({ buffs: [
    { key: 'buff:2', name: '魅惑' },
    { key: 'buff:02452', name: '受伤减少' },
  ] }).objects;
  assert.deepEqual(objects.map((object) => object.key), ['buff:00002', 'buff:02452']);
});

check('内置工作区为空集合', () => {
  const empty = createSeedWorkspace();
  const s = workspaceStats(empty);
  assert.equal(empty.name, '未命名工程');
  for (const key of ['hooks', 'functions', 'extendedFunctions', 'skillEffects', 'buffEffects', 'emblemEffects', 'featureEffects', 'transformEffects', 'itemEffects', 'weatherEffects', 'objects', 'monsters']) {
    assert.deepEqual(empty[key], [], key);
  }
  assert.equal(s.errors, 0);
});

check('动作与数值函数已合并进 functions（旧字段不再存在）', () => {
  assert.equal(ws.actions, undefined);
  assert.equal(ws.values, undefined);
  assert.equal(ws.ctxVars, undefined, '上下文变量/公共池已删除');
  assert.ok(!ws.functions.some((f) => f.code === 'changePetState'), '能力修改已改为字段赋值');
  assert.ok(!ws.functions.some((f) => f.code === 'attachPetBuff'));
  assert.ok(!ws.functions.some((f) => f.code === 'rand100'), '内置函数不保存在配置中');
  assert.ok(allFunctions(ws).some((f) => f.code === 'rand100'), '内置 rand100 仍可调用');
});

check('changeAttr 可用于精灵、技能、伤害和印记属性', () => {
  const changeAttr = ws.functions.find((a) => a.code === 'changeAttr');
  assert.deepEqual(changeAttr.allowedHooks, ['onPetAttr', 'onSkillAttr', 'onDamageAttr', 'onStateChange', 'onBuffChange', 'onItemAttr']);
});

check('补全用的标识符从参数枚举推导（没有单独的变量表）', () => {
  const codes = derivedVars(ws).map((v) => v.code);
  assert.ok(codes.includes('self'), 'self 应来自 target 参数的枚举');
  assert.ok(codes.includes('add'), 'add 应来自 operation 参数的枚举');
});

check('renderText 用默认值替换占位符', () => {
  const effect = ws.skillEffects[0];
  assert.equal(renderText(effect.text, effect.params, { R: '5', S: '物防', N: '1' }), '5%弱化对手物防1级');
});

check('renderText 缺值回退成默认值', () => {
  const effect = ws.skillEffects[0];
  assert.equal(renderText(effect.text, effect.params, {}), '5%弱化对手物防1级');
});

check('renderCode 替换 $占位符', () => {
  const effect = ws.skillEffects[0];
  const code = renderCode(effect.blocks[0].code, effect.params, { R: '5', N: '1' });
  assert.ok(code.includes('rand100(5)'), code);
  assert.ok(code.includes('oppo.defStage -= 1'), code);
});

check('正在引用的体力比例与满血威力词条保持参数化', () => {
  const demo = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
  assert.equal(demo.skillEffects.some((item) => item.key === 'hp_threshold_power_multiplier'), false);
  for (const [target, label, compare, phrase, operator] of [
    ['self', '自身', 'lt', '小于', '<'], ['oppo', '对手', 'lt', '小于', '<'],
  ]) {
    const matches = demo.skillEffects.filter((item) => item.key === `${target}_hp_${compare}_ratio_power_multiplier`);
    assert.equal(matches.length, 1);
    const effect = createEffect(matches[0]);
    assert.equal(effectDescription(effect), `${label}体力${phrase}${target === 'self' ? '最大体力' : ''}A/B，威力N倍`);
    assert.deepEqual(effect.params.map((param) => [param.key, param.type]), [['A', 'default'], ['B', 'default'], ['N', 'default']]);
    assert.equal(effect.blocks[0].hookCode, 'onSkillAttr');
    assert.deepEqual(effect.blocks[0].hookArgs, { target: 'this', attr: 'power' });
    const args = { A: '1', B: '4', N: '2' };
    assert.equal(renderText(effect.text, effect.params, args), `${label}体力${phrase}${target === 'self' ? '最大体力' : ''}1/4，威力2倍`);
    const code = renderCode(effect.blocks[0].code, effect.params, args);
    assert.ok(code.includes(`${target}.hp${operator}${target}.mhp*1/4`), code);
    assert.ok(code.includes('changeAttr(mul, 2, condition = () =>'), code);
    assert.equal(validateEffect(ws, effect).filter((issue) => issue.severity === 'error').length, 0);
  }
  const effect = createEffect(demo.skillEffects.find((item) => item.key === 'oppo_hp_ge_ratio_power_multiplier'));
  assert.equal(effectDescription(effect), '对手满体力，威力N倍');
  assert.deepEqual(effect.params.map((param) => [param.key, param.type]), [['N', 'default']]);
  assert.equal(renderText(effect.text, effect.params, { N: '2' }), '对手满体力，威力2倍');
  const code = renderCode(effect.blocks[0].code, effect.params, { N: '2' });
  assert.ok(code.includes('oppo.hp>=oppo.mhp'), code);
  assert.ok(code.includes('changeAttr(mul, 2, condition = () =>'), code);
  assert.equal(validateEffect(ws, effect).filter((issue) => issue.severity === 'error').length, 0);
});

check('validateBlock 拦截越权事件', () => {
  const effect = ws.skillEffects[0];
  const bad = createBlock({ hookCode: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'changeAttr(add,5)' });
  const diags = validateBlock(ws, effect, bad);
  assert.equal(diags.filter((d) => d.severity === 'error').length, 1, JSON.stringify(diags));
  assert.match(diags[0].message, /只能用于事件/);
});

check('validateBlock 放行合法事件', () => {
  const effect = ws.skillEffects[0];
  const ok = createBlock({ hookCode: 'onSkillAttr', hookArgs: { target: 'this', attr: 'critical' }, code: 'changeAttr(add,5)' });
  const diags = validateBlock(ws, effect, ok);
  assert.equal(diags.filter((d) => d.severity === 'error').length, 0, JSON.stringify(diags));
});

check('能力直接读写校验字段与操作符', () => {
  const valid = createBlock({ hookCode: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'if (oppo.atkStage > 0) { oppo.atkStage = 0 }\nif (oppo.spkStage > 0) { oppo.spkStage = 0 }' });
  assert.deepEqual(validateBlock(ws, null, valid), []);
  const invalid = createBlock({ hookCode: 'onSkillDefault', code: 'oppo.wrongStage = 0\noppo.atkStage *= 2' });
  const diagnostics = validateBlock(ws, null, invalid);
  assert.ok(diagnostics.some((d) => d.message.includes('没有属性')));
  assert.ok(diagnostics.some((d) => d.message.includes('不支持 *=')));
});

check('validateBlock 报未定义函数', () => {
  const effect = ws.skillEffects[0];
  const bad = createBlock({ hookCode: 'onSkillDefault', code: 'notAFunction(1)' });
  const diags = validateBlock(ws, effect, bad);
  assert.ok(diags.some((d) => /未定义/.test(d.message)), JSON.stringify(diags));
});

check('validateBlock 报没有对应参数', () => {
  const effect = ws.skillEffects[0];
  const bad = createBlock({ hookCode: 'onSkillDefault', code: 'oppo.defStage -= $ZZZ' });
  const diags = validateBlock(ws, effect, bad);
  assert.ok(diags.some((d) => /没有对应参数/.test(d.message)), JSON.stringify(diags));
});

check('validateEffect 报模板占位符缺失参数', () => {
  const effect = createEffect({ name: 'x', text: '{{A}}点伤害{{B}}', params: [createParam({ key: 'A' })] });
  const diags = validateEffect(ws, effect);
  assert.ok(diags.some((d) => d.severity === 'error' && /B/.test(d.message)), JSON.stringify(diags));
});

check('validateInstance 报必填未填', () => {
  const effect = ws.skillEffects[0];
  const inst = createInstance({ effectId: effect.id, values: {} });
  const diags = validateInstance(ws, inst);
  assert.ok(diags.length >= 1, JSON.stringify(diags));
});

check('renderObject 输出包含事件与代码', () => {
  const text = renderObject(ws, ws.objects[0]);
  assert.ok(text.includes('#onSkillDefault'), text);
  assert.ok(text.includes('oppo.defStage -= 1'), text);
  assert.equal(text, '//5%弱化对手物防1级\n#onSkillDefault(this,hit)\nif(rand100(5)){\n    oppo.defStage -= 1\n}');
  const withCustom = renderObject(ws, {
    ...ws.objects[0],
    effects: [...ws.objects[0].effects, createBlock({ hookCode: 'onSkillDefault', args: { target: 'this', when: 'miss' }, code: 'custom()' })],
  });
  assert.ok(withCustom.endsWith('\n\n#onSkillDefault(this,miss)\ncustom()'), withCustom);
});

check('旧技能事件迁移到 onSkillDefault，按来源限制目标', () => {
  const migrated = normalizeWorkspace({
    hooks: ['onSkillDefault', 'onSkillLoose', 'onSkillHit'].map(key => ({ key, params: [] })),
    functions: [{ key: 'testAction', allowed: ['onSkillDefault', 'onSkillLoose', 'onSkillHit'] }],
    effects: [{ key: 'legacy_skill', blocks: [
      { hook: 'onSkillDefault', code: 'if (currentTurnCritical() >= 1) { self.hp += 1; }' },
      { hook: 'onSkillDefault', code: 'if (currentTurnCritical() >= 1) { self.hp += 1; }\nself.anger += 1;' },
      { hook: 'onSkillHit', code: 'self.hp += 1;' },
    ] }],
    buffs: [{ key: 'buff:00001', effects: [{ hook: 'onSkillLoose', code: 'oppo.hp -= 1;' }] }],
  });
  assert.deepEqual(migrated.hooks.map(hook => hook.code), ['onSkillDefault']);
  assert.deepEqual(migrated.functions[0].allowedHooks, ['onSkillDefault']);
  assert.deepEqual(migrated.skillEffects[0].blocks.map(block => block.hookArgs), [
    { target: 'this', when: 'critical' }, { target: 'this', when: 'hit' }, { target: 'this', when: 'hit' },
  ]);
  const buff = migrated.objects[0];
  assert.match(renderObject(migrated, buff), /^#onSkillDefault\(self,any\)/);
  const block = createBlock({ hook: 'onSkillDefault', args: { target: 'oppo', when: 'miss' }, code: 'oppo.hp -= 1;' });
  assert.deepEqual(validateBlock(migrated, null, block, { object: buff }), []);
  assert.ok(validateBlock(migrated, migrated.skillEffects[0], block).some(issue => issue.severity === 'error'));
  const invalid = { ...block, hookArgs: { target: 'this', when: 'miss' } };
  assert.ok(validateBlock(migrated, null, invalid, { object: buff }).some(issue => issue.severity === 'error'));
});

check('文本预览在技能和印记枚举后标注名称，同一行用分号连接', () => {
  const previewWs = {
    ...ws,
    objects: [...ws.objects,
      { kind: 'skill', key: 'skill:10001', name: '拍打' },
      { kind: 'buff', key: 'buff:01006', name: '失明' }],
    hooks: [...ws.hooks, { code: 'onTestMove', params: [{ key: 'move', type: 'skill' }] }],
    functions: [...ws.functions, { code: 'pair', params: [
      { key: 'move', type: 'skill' }, { key: 'buffId', type: 'buff' },
    ] }],
  };
  const code = 'oppo.buff(buff:01006).clear()\npair(skill:10001,buff:01006);oppo.buff(buff:01006).clear()\noppo.buff(buff:09999).clear()\n// oppo.buff(buff:01006).clear()';
  const text = renderObject(previewWs, { effects: [createBlock({
    hookCode: 'onTestMove', hookArgs: { move: 'skill:10001' }, code,
  })] });
  assert.equal(text, [
    '#onTestMove(skill:10001)//skill:10001 拍打',
    'oppo.buff(buff:01006).clear()//buff:01006 失明',
    'pair(skill:10001,buff:01006);oppo.buff(buff:01006).clear()//skill:10001 拍打;buff:01006 失明',
    'oppo.buff(buff:09999).clear()',
    '// oppo.buff(buff:01006).clear()',
  ].join('\n'));
  const effect = createEffect({ key: 'buff_lookup', name: '测试', params: [{ key: 'B', type: 'buff' }],
    blocks: [createBlock({ hookCode: 'onSkillDefault', code: 'oppo.buff($B).clear()' })] });
  const instance = renderObject({ ...previewWs, skillEffects: [...ws.skillEffects, effect] }, {
    effects: [{ effect: 'buff_lookup', args: { B: 'buff:01006' } }],
  });
  assert.ok(instance.includes('oppo.buff(buff:01006).clear()//buff:01006 失明'), instance);
});

check('文本预览为技能字面量标注实时名称，跳过字符串与注释并避免跨行重复', () => {
  const previewWs = createWorkspace({
    hooks: [{ key: 'onUserReady', params: [] }],
    functions: [{ key: 'useSkill', params: [{ key: 'id', type: 'skill', options: [] }] }],
    skills: [
      { key: 'skill:10761', name: '戏法一式', effects: [] },
      { key: 'skill:10763', name: '戏法二式', effects: [] },
    ],
  });
  const code = [
    'if (s == skill:10761) {',
    'let s = skill:10761;',
    's = skill:10761;',
    'let ids = [skill:10761,skill:10763,skill:10761];',
    'useSkill(',
    '    skill:10761',
    ');',
    'let missing = skill:99999;',
    'let text = "https://test/skill:10761";',
    "let text2 = 'skill:10763';",
    'let text3 = `skill:10761`;',
    '// skill:10761',
    '/* skill:10761',
    'skill:10763 */',
    'let invalid = xskill:10761 + skill:10761extra + skill:10761:more;',
  ].join('\n');
  const object = { effects: [createBlock({ hook: 'onUserReady', code })] };
  assert.equal(renderObject(previewWs, object), [
    '#onUserReady()',
    'if (s == skill:10761) {//skill:10761 戏法一式',
    'let s = skill:10761;//skill:10761 戏法一式',
    's = skill:10761;//skill:10761 戏法一式',
    'let ids = [skill:10761,skill:10763,skill:10761];//skill:10761 戏法一式;skill:10763 戏法二式',
    'useSkill(',
    '    skill:10761',
    ');//skill:10761 戏法一式',
    ...code.split('\n').slice(7),
  ].join('\n'));
  previewWs.objects.find(item => item.key === 'skill:10761').name = '新的名称';
  const renamed = renderObject(previewWs, object);
  assert.ok(renamed.includes('//skill:10761 新的名称'));
  assert.ok(!renamed.includes('戏法一式'), '名称从当前配置实时读取');
});

check('文本预览识别跨行调用，并跳过字符串和注释中的伪调用', () => {
  const previewWs = { ...ws, objects: [
    ...ws.objects, { kind: 'buff', key: 'buff:01006', name: '失明' },
  ] };
  const code = [
    'oppo.buff(',
    '  buff:01006',
    ').clear()',
    'const quoted = "oppo.buff(buff:01006).clear()";',
    '/* oppo.buff(buff:01006).clear() */',
    '/*',
    'oppo.buff(buff:01006).clear()',
    '*/',
    '// oppo.buff(buff:01006).clear()',
    'const url = "https://example.com"; oppo.buff(buff:01006).clear()',
    'oppo.buff("buff:01006").clear()',
  ].join('\n');
  const output = renderObject(previewWs, { effects: [createBlock({ hookCode: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code })] });
  assert.equal(output, [
    '#onSkillDefault(this,hit)',
    'oppo.buff(',
    '  buff:01006',
    ').clear()//buff:01006 失明',
    'const quoted = "oppo.buff(buff:01006).clear()";',
    '/* oppo.buff(buff:01006).clear() */',
    '/*',
    'oppo.buff(buff:01006).clear()',
    '*/',
    '// oppo.buff(buff:01006).clear()',
    'const url = "https://example.com"; oppo.buff(buff:01006).clear()//buff:01006 失明',
    'oppo.buff("buff:01006").clear()//buff:01006 失明',
  ].join('\n'));
});

check('completionCatalog 标记被限定的函数', () => {
  const cat = completionCatalog(ws, 'onSkillDefault');
  const changeAttr = cat.functions.find((a) => a.code === 'changeAttr');
  assert.equal(changeAttr.blockedHere, true);
  const cat2 = completionCatalog(ws, 'onPetAttr');
  assert.equal(cat2.functions.find((a) => a.code === 'changeAttr').blockedHere, false);
});

console.log('补全层：');

check('补全移除 changePetState，changeAttr 仍按事件标记为 blocked', () => {
  const code = 'cha';
  const res = getCompletions(ws, { hookCode: 'onSkillDefault', effect: ws.skillEffects[0], code, cursor: code.length });
  const labels = res.items.map((i) => i.label);
  assert.ok(!labels.includes('changePetState'), labels.join(','));
  assert.ok(labels.includes('changeAttr'), labels.join(','));
  const blocked = res.items.find((i) => i.label === 'changeAttr');
  assert.ok(!blocked || blocked.blocked, 'changeAttr 在 onSkillDefault 里应为 blocked');
  assert.equal(res.start, 0);
  assert.equal(res.end, 3);
});

check('$ 触发词条参数补全', () => {
  const code = 'if(rand100($';
  const res = getCompletions(ws, { hookCode: 'onSkillDefault', effect: ws.skillEffects[0], code, cursor: code.length });
  const labels = res.items.map((i) => i.label);
  assert.ok(labels.includes('$R'), labels.join(','));
  assert.equal(res.start, code.length - 1);
});

check('枚举实参位置补全枚举值', () => {
  const code = 'changeAttr(';
  const res = getCompletions(ws, { hookCode: 'onSkillDefault', effect: ws.skillEffects[0], code, cursor: code.length });
  const labels = res.items.map((i) => i.label);
  assert.deepEqual(labels.sort(), ['add', 'addPct', 'final', 'mul', 'ngt', 'nlt', 'set', 'sub', 'subPct']);
});

check('顶层代码与普通实参不提示参数枚举值', () => {
  const complete = (code) => getCompletions(ws, {
    hookCode: 'onSkillDefault', effect: ws.skillEffects[0], code, cursor: code.length,
  }).items;
  assert.ok(!complete('ad').some((item) => item.kind === 'enum' || item.kind === 'var'));
  assert.ok(!complete('changeAttr(add,').some((item) => item.kind === 'enum' || item.kind === 'var'));
  assert.ok(complete('changeAttr(add,').some((item) => item.kind === 'param'));
});

check('关键字补全只提供条件分支语法', () => {
  const keywords = getCompletions(ws, {
    hookCode: 'onSkillDefault', code: '', cursor: 0,
  }).items.filter((item) => item.kind === 'keyword').map((item) => item.label);
  assert.deepEqual(keywords.sort(), ['else', 'if']);
});

check('目标实参位置补全 target 枚举', () => {
  const code = 'dealHurt(';
  const res = getCompletions(ws, { hookCode: 'onSkillDefault', effect: ws.skillEffects[0], code, cursor: code.length });
  const labels = res.items.map((i) => i.label);
  assert.deepEqual(labels.sort(), ['oppo', 'self']);
});

check('精灵 buff 方法的 buffId 只补全印记', () => {
  const code = 'oppo.buff(';
  const complete = (workspace) => getCompletions(workspace, {
    hookCode: 'onSkillDefault', effect: workspace.skillEffects[0], code, cursor: code.length,
  }).items.map((item) => item.label).sort();
  assert.deepEqual(complete(ws), []);
  assert.deepEqual(complete({
    ...ws,
    objects: [...ws.objects, { kind: 'buff', key: 'buff:01234', name: '测试印记' }],
  }), ['buff:01234']);
});

check('diagnosticsFor 合并语法与规则诊断', () => {
  const effect = ws.skillEffects[0];
  const block = createBlock({ hookCode: 'onSkillDefault', code: 'if(rand100(5){\n  changeAttr(add,1)\n}' });
  const diags = diagnosticsFor(ws, effect, block);
  assert.ok(diags.some((d) => /没有闭合|多余的/.test(d.message)), JSON.stringify(diags));
  assert.ok(diags.some((d) => /只能用于事件/.test(d.message)), JSON.stringify(diags));
});

console.log('存储层：');

const { store } = await import('../client/src/store.js');

check('store 可读写并支持撤销', () => {
  const before = store.stats().hooks;
  store.update((w) => {
    w.hooks.push({ id: makeId('hook'), code: 'onTest', label: '测试', description: '', params: [] });
  }, { label: '加事件' });
  assert.equal(store.stats().hooks, before + 1);
  store.undo();
  assert.equal(store.stats().hooks, before);
});

check('store 导出 / 导入 JSON 往返一致', () => {
  const json = store.exportJson();
  const parsed = JSON.parse(json);
  assert.deepEqual(Object.keys(parsed), [
    'fileType', 'version', 'name', 'hooks', 'functions', 'extendedFunctions', 'skillEffects', 'buffEffects', 'emblemEffects', 'featureEffects', 'transformEffects', 'itemEffects', 'weatherEffects', 'skills', 'buffs', 'emblems', 'features', 'transforms', 'items', 'weathers', 'monsters', 'systemEffects',
  ]);
  if (parsed.hooks[0]) {
    assert.deepEqual(Object.keys(parsed.hooks[0]), ['key', 'params']);
    if (parsed.hooks[0].params[0]) assert.deepEqual(Object.keys(parsed.hooks[0].params[0]), ['key', 'type', 'options']);
  }
  if (parsed.functions[0]) assert.deepEqual(Object.keys(parsed.functions[0]).slice(0, 2), ['key', 'params']);
  if (parsed.skillEffects[0]) assert.deepEqual(Object.keys(parsed.skillEffects[0]), ['key', 'name', 'params', 'blocks']);
  if (parsed.skills[0]) assert.deepEqual(Object.keys(parsed.skills[0]), ['key', 'name', 'tips', 'effects']);
  assert.ok(Array.isArray(parsed.hooks));
  store.importJson(json);
  assert.equal(store.stats().hooks, parsed.hooks.length);
});

check('系统效果导入导出保留词条引用、自定义代码和确认状态', () => {
  const previous = store.exportJson();
  const raw = {
    hooks: [{ key: 'onSkillDefault', params: [] }],
    effects: [{ key: 'heal', name: '恢复体力', params: [], blocks: [{ hook: 'onSkillDefault', args: {}, code: 'self.hp += 1' }] }],
    systemEffects: [
      { key: 'system:2', name: '系统恢复', tips: '每次恢复', effects: [
        { effect: 'heal', args: {} }, { hook: 'onSkillDefault', args: {}, code: 'oppo.hp -= 1' },
      ], reviewed: true },
      { key: 'system:10', name: '待配置', tips: '', effects: [] },
    ],
  };
  try {
    assert.equal(createWorkspace(raw).objects[0].kind, 'system');
    store.importJson(JSON.stringify(raw));
    store.setUi({ objectKindFilter: 'system' });
    assert.equal(store.ui.objectKindFilter, 'system');
    assert.equal(store.ui.selectedObjectId, 'system:2');
    assert.match(renderObject(store.ws, store.ws.objects[0]), /\/\/恢复体力\n#onSkillDefault\(this,hit\)\nself.hp \+= 1/);
    assert.match(renderObject(store.ws, store.ws.objects[0]), /oppo.hp -= 1/);
    const exported = JSON.parse(store.exportJson());
    assert.deepEqual(exported.systemEffects, [raw.systemEffects[1], {
      ...raw.systemEffects[0],
      effects: [raw.systemEffects[0].effects[0], {
        ...raw.systemEffects[0].effects[1], args: { target: 'this', when: 'hit' },
      }],
    }]);
    assert.deepEqual(exported.skills, []);
    store.importJson(JSON.stringify(exported));
    assert.equal(store.ws.objects.find((item) => item.key === 'system:2').reviewed, true);
    assert.equal(store.ws.objects.every((item) => item.kind === 'system'), true);
    assert.throws(() => store.importJson(JSON.stringify({ ...raw, systemEffects: [raw.systemEffects[0], raw.systemEffects[0]] })), /重复 key/);
  } finally {
    store.importJson(previous);
    store.setUi({ objectKindFilter: 'skill' });
  }
});

check('扩展函数导入导出后仍可补全并校验调用', () => {
  const previous = store.exportJson();
  const previousCount = store.ws.extendedFunctions.length;
  try {
    store.update((workspace) => {
      workspace.extendedFunctions.push(createExtendedFunction({
        code: 'extendPower',
        params: [createParam({ key: 'X' })],
        implementation: 'changeAttr(add,$X)',
      }));
    }, { label: '新建扩展函数' });
    const json = store.exportJson();
    const parsed = JSON.parse(json);
    assert.equal(parsed.extendedFunctions[0].implementation, 'changeAttr(add,$X)');
    assert.ok(!('blocks' in parsed.extendedFunctions[0]));
    store.importJson(json);
    assert.equal(store.ws.extendedFunctions[0].implementation, 'changeAttr(add,$X)');
    assert.equal(store.stats().extendedFunctions, previousCount + 1);
    assert.ok(getCompletions(store.ws, { hookCode: 'onPetAttr', code: 'extend', cursor: 6 }).items.some((item) => item.label === 'extendPower'));
    assert.ok(!validateBlock(store.ws, null, createBlock({ hookCode: 'onPetAttr', hookArgs: { target: 'self', attr: 'atk' }, code: 'extendPower(2)' }))
      .some((diagnostic) => /未定义的函数/.test(diagnostic.message)));
  } finally {
    store.importJson(previous);
  }
});

check('扩展函数实现不要求事件，旧事件代码块只迁移代码', () => {
  const old = createExtendedFunction({
    code: 'oldExtension',
    blocks: [createBlock({ hookCode: 'onPetAttr', code: 'changeAttr(add,1)' }), createBlock({ hookCode: 'onSkillDefault', code: 'rand100(5)' })],
  });
  assert.equal(old.implementation, 'changeAttr(add,1)\n\nrand100(5)');
  assert.ok(!('blocks' in old));
  const issues = diagnosticsFor(ws, old, { code: 'changeAttr(add,1)' }, { hookless: true });
  assert.ok(!issues.some((issue) => /事件.*不存在|只能用于事件/.test(issue.message)));
});

check('store.update 不污染旧状态（撤销安全）', () => {
  const snapshot = JSON.stringify(store.ws);
  store.update((w) => {
    w.name = '被改过了';
  }, { label: '改名' });
  store.undo();
  assert.equal(JSON.stringify(store.ws), snapshot);
});

check('印记编号保持原值，纹章和特性使用带前缀的唯一标识', () => {
  const raw = {
    hooks: [], functions: [], effects: [], skills: [],
    buffs: [{ id: 'old-buff', name: '魅惑', sourceId: 'buff:02392' }],
    emblems: [{ id: 300001, numbersId: 1, name: '追击纹章' }],
    features: [{ featureId: 1001, features: '测试特性' }],
  };
  store.importJson(JSON.stringify(raw));
  const exported = JSON.parse(store.exportJson());
  assert.equal(exported.buffs[0].key, 'buff:02392');
  assert.equal(exported.emblems[0].key, 'emblem:300001');
  assert.equal('numbersId' in exported.emblems[0], false);
  assert.equal(exported.features[0].key, 'feature:1001');
  assert.equal(exported.features[0].tips, '测试特性');
  assert.match(exported.features[0].name, /^特性 /);
  assert.equal('featureId' in exported.features[0], false);
  for (const object of [...exported.skills, ...exported.buffs, ...exported.emblems, ...exported.features]) {
    assert.ok('tips' in object);
    assert.equal('description' in object, false);
    if (object.key.startsWith('feature:')) assert.equal('features' in object, false);
  }
  store.importJson(JSON.stringify(exported));
  assert.equal(store.ws.objects.find((object) => object.kind === 'emblem').key, 'emblem:300001');
  assert.equal(store.ws.objects.find((object) => object.kind === 'feature').key, 'feature:1001');
  assert.ok([...exported.skills, ...exported.buffs, ...exported.emblems, ...exported.features]
    .every((object) => ['id', 'sourceId', 'note'].every((field) => !(field in object))));
});

check('旧 entries 和 entryId 工程迁移为 effects / effectKey', () => {
  const migrated = normalizeWorkspace({
    hooks: [], functions: [],
    entries: [{ id: 'old-entry', key: 'legacy_effect', name: 'Legacy', params: [], blocks: [] }],
    objects: [{ kind: 'skill', key: 'skill:1',
      instances: [{ entryId: 'old-entry', values: {} }],
      customEffects: [{ id: 'old-block', hookCode: 'onSkillDefault', hookArgs: {}, code: 'changePetState(add,self,hp,1)' }],
    }],
  });
  assert.equal(migrated.skillEffects[0].key, 'legacy_effect');
  assert.equal(migrated.objects[0].effects[0].effect, 'legacy_effect');
  assert.deepEqual(migrated.objects[0].effects[0].args, {});
  assert.equal(migrated.objects[0].effects[1].hookCode, 'onSkillDefault');
  assert.equal(migrated.objects[0].effects[1].code, 'changePetState(add,self,hp,1)');
  assert.equal('entries' in migrated, false);
  assert.equal('entryId' in migrated.objects[0].effects[0], false);
});

console.log(`\n通过 ${passed} 项检查${process.exitCode ? '，但存在失败项' : '，全部通过 ✅'}`);
