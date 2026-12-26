import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { pruneEffectCode } from '../client/src/code-prune.js';
import { maskNonCode, readCall } from '../client/src/code-syntax.js';
import { createWorkspace, renderInstance, renderObject } from '../client/src/model.js';
import { lowerBuffMethodCalls } from '../client/src/buff-arguments.js';

const object = { kind: 'skill', key: 'skill:13506' };
const prune = (codes, variables = '', owner = object) => pruneEffectCode(variables, codes, owner);
const js = code => {
  const literals = [...maskNonCode(code).matchAll(/\b(?:skill|buff|weather|petSex|petType):(\d+)/g)];
  for (const match of literals.reverse()) code = code.slice(0, match.index) + Number(match[1]) + code.slice(match.index + match[0].length);
  return lowerBuffMethodCalls(code);
};
function execute(variables, codes, { order = codes.map((_, index) => index), ...options } = {}) {
  const zeroMap = () => new Proxy(Object.create(null), { get: (t, k) => Object.hasOwn(t, k) ? t[k] : typeof k === 'symbol' ? undefined : 0 });
  const log = [], pet = () => ({ hp: options.hp ?? 10, sex: options.sex ?? 0, type1: options.type1 ?? 0, buff: () => ({ count: options.buffCount ?? 0, round: 2 }) }),
    self = pet(), context = {
    globalLife: zeroMap(), roundLife: zeroMap(), turnLife: zeroMap(), skill: { id: 13506 }, self, oppo: pet(), mark: value => log.push(value),
    touch: () => { log.push('touch'); return options.touch ?? true; },
    randRange: () => { log.push('random'); return options.random ?? 1; },
  };
  if (options.getter) Object.defineProperty(self, 'hp', { get() { log.push('hp'); return options.hp ?? 10; } });
  try {
    const callbacks = vm.runInNewContext(js(`(() => {\n${variables}\nreturn [${codes.map(code => `() => {\n${code}\n}`).join(',\n')}];\n})()`), context);
    for (const index of order) callbacks[index]();
    return { log, error: null };
  } catch (error) { return { log, error: error.name }; }
}
function equivalent(codes, variables = '', options = {}) {
  const result = prune(codes, variables);
  assert.deepEqual(execute(result.variables, result.codes, options), execute(variables, codes, options), JSON.stringify(codes));
  return result;
}

let result = equivalent(['let s = skill.id;\nif (s == skill:11231) { mark(1); } else if (s == skill:13506) { mark(2); } else { mark(3); }',
  'if (skill.id == skill:11235) { mark(4); }']);
assert.match(result.codes[0], /^mark\(2\);$/);
assert.equal(result.codes[1], '');
assert.equal(result.changed, true);
for (const sex of [0, 1, 2]) {
  const source = 'if (skill.id == skill:13506 && self.sex == petSex:1) { mark(1); } else { mark(2); }';
  const result = equivalent([source], '', { sex });
  assert.match(result.codes[0], /self\.sex == petSex:1/);
  assert.ok(!result.codes[0].includes('skill:13506'));
  assert.deepEqual(execute(result.variables, result.codes, { sex }).log, [sex === 1 ? 1 : 2]);
}
for (const hp of [0, 10]) {
  result = equivalent(['const current = skill;\nlet s = current.id;\nif (s === 13506) { if (self.hp > 0) { mark(1); } else { mark(2); } }'], '', { hp });
  assert.match(result.codes[0], /if \(self.hp > 0\)/);
  assert.ok(!/\b(?:current|s)\b/.test(result.codes[0]));
}
for (const type1 of [0, 5, 11]) {
  const source = 'if (skill.id == skill:13506 && oppo.type1 == petType:5) { mark(1); } else { mark(2); }';
  const result = equivalent([source], '', { type1 });
  assert.match(result.codes[0], /oppo\.type1 == petType:5/);
  assert.ok(!result.codes[0].includes('skill:13506'));
  assert.deepEqual(execute(result.variables, result.codes, { type1 }).log, [type1 === 5 ? 1 : 2]);
}
for (const condition of ['skill.id != skill:11231', '!(skill.id < 13506)', '(skill.id >= 13506 && skill.id <= 13506)',
  'skill.id + 1 === 13507', 'petType:5 === 5', 'true || touch()', 'false && touch()']) {
  equivalent([`if (${condition}) { mark(1); } else { mark(2); }`]);
}
for (const touch of [true, false]) for (const condition of [
  'touch() && skill.id === 11231', 'touch() || skill.id === 13506',
  'skill.id === 11231 && touch()', 'skill.id === 13506 || touch()',
  'skill.id === 13506 && touch()', 'touch() && (skill.id === 11231 || skill.id === 13506)',
]) equivalent([`if (${condition}) { mark(1); } else { mark(2); }`], '', { touch });
for (const hp of [0, 10]) equivalent(['if (self.hp && skill.id === 11231) { mark(1); }'], '', { getter: true, hp });

// Unused declarations are counted per lexical binding, including same-name hooks.
result = equivalent(['let s=skill.id; mark(1);', 'let s=skill.id; mark(2);']);
assert.deepEqual(result.codes, ['mark(1);', 'mark(2);']);
for (const buffCount of [0, 2]) {
  result = equivalent(['let a=oppo.buff(buff:03045).count>0;',
    'let a=self.buff(buff:03066).count>0; if(a){mark(1);}'], '', { buffCount });
  assert.equal(result.codes[0], '');
  assert.match(result.codes[1], /let a=self.buff/);
  result = equivalent(['const pet=self; const buff=pet.buff(buff:03045); const count=buff.count;']);
  assert.equal(result.codes[0], '', 'unused aliases of guaranteed read-only DSL queries can be removed');
}
for (const field of ['id', 'count', 'round']) {
  assert.equal(prune([`const unused=self.buff(buff:03045).${field};`]).codes[0], '', '读取印记字段无副作用');
}
for (const field of ['count', 'round']) {
  for (const op of ['=', '+=', '-=', '*=']) {
    const code = `self.buff(buff:03045).${field} ${op} 2;`;
    assert.equal(prune([code]).codes[0], code, '保留实际字段写入');
  }
}
for (const method of ['consumeBuff(buff:03045)', 'consumeBuff(buff:03045, count = 1)', 'removeBuff(buff:03045)', 'attachBuff(buff:03045, round = 2, count = 3)']) {
  const code = `const unused=self.${method};`;
  assert.equal(prune([code]).codes[0], code, '保留返回值未使用的印记写操作');
}
for (const code of ['const unused=self.buff(touch()).count;',
  'const unused=self.unknown;', 'const unused=self.buff();']) {
  assert.equal(prune([code]).codes[0], code, 'unknown, mutable and effectful reads stay conservative');
}
equivalent(['const self={}; const unused=self.buff(buff:03045).count;']);
equivalent(['const unused=self.buff(buff:03045).count; let self={};']);
result = equivalent(['let s=skill.id; { let s=skill.id; mark(s); }']);
assert.equal((result.codes[0].match(/let s/g) || []).length, 1);

// Scope, writes, and potentially throwing reads must survive specialization.
result = equivalent(['let s = skill.id;\ns = 11231;\nif (s === 13506) { mark(1); } else { mark(2); }']);
assert.match(result.codes[0], /if \(s === 13506\)/);
result = equivalent(['let s = skill.id;\n(s)++;\nif (s === 13506) { mark(1); }']);
assert.match(result.codes[0], /if \(s === 13506\)/);
equivalent(['let s = skill.id;\n{ let s = 11231; if (s === 11231) { mark(1); } }\nif (s === 13506) { mark(2); }']);
equivalent(['if (skill.id === 13506) { mark(1); }\nlet skill = { id: 11231 };']);
result = equivalent(['let skill = { id: 11231 };\nif (skill.id === 13506) { mark(1); }']);
assert.match(result.codes[0], /if \(skill.id === 13506\)/);
result = equivalent(['if (s === 13506) { mark(1); }\nlet s = skill.id;']);
assert.match(result.codes[0], /if \(s === 13506\)/);
equivalent(['let s = 3;\nif (skill.id === 13506) { let s = 4; mark(s); }\nmark(s);']);
equivalent(['if (touch()) if (skill.id === 11231) mark(1); else mark(2); else mark(3);']);
equivalent(['if (touch()) { if (skill.id === 13506) mark(1); } else mark(2);'], '', { touch: false });
equivalent(['if (skill.id === 11231) mark(1); else mark(2);\nmark(3);']);
equivalent(['let s = skill.id\nif (s === 13506) { mark(1) }\nmark(2)']);
equivalent(['const matches = skill.id\n=== 13506;\nif (matches) { mark(1); }']);
equivalent(['let value=0;\nvalue\n++value;\nif (skill.id===13506) { mark(value); }']);
equivalent(['mark(1)\n!mark(2);\nif (skill.id===13506) { mark(3); }']);
equivalent(['const kind = typeof\nskill.id;\nif (skill.id===13506) { mark(kind); }']);
equivalent(['const isObject = skill\ninstanceof Object;\nif (skill.id===13506) { mark(isObject); }']);
equivalent(['let value = 0\nif (skill.id === 11231) { mark(1); }\n(value)\nmark(value);']);
result = equivalent(['const text = "skill:11231 // if (skill.id === 13506)";\n/* if (skill.id === 11231) {} */\nif (skill.id === 13506) { mark(text); }']);
assert.match(result.codes[0], /"skill:11231 \/\/ if \(skill.id === 13506\)"/);

// Shared variables retain runtime state across handlers, including arbitrary order.
const stateful = ['if (v === 13506) { mark(1); }', 'v = skill.id;', 'v += 1;\nif (v === 13507) { mark(2); }'];
for (const order of [[0, 1, 0, 2, 0], [2, 0, 1, 0], [0, 0]]) {
  result = equivalent(stateful, 'let v = 0;', { order });
  assert.match(result.variables, /let v = 0/);
  assert.match(result.codes[0], /if \(v === 13506\)/);
}
result = equivalent(['if (s === 13506) { mark(1); }', 'if (s === 11231) { mark(2); }'], 'const s = skill.id;');
assert.equal(result.variables, '');
assert.equal(result.codes[1], '');
result = equivalent(['if (s === 11231) { mark(1); }'], 'const s = randRange(1,4);');
assert.match(result.variables, /randRange/);
result = equivalent(['if (skill.id === 11231) { mark(s); }'], 'const s = randRange(1,4);');
assert.match(result.variables, /randRange/, 'unused random calls still execute');
assert.equal(result.codes[0], '');
result = equivalent(['const unused = randRange(1,4);\nif (skill.id === 13506) { mark(1); }']);
assert.match(result.codes[0], /randRange/);

// Lifecycle fields have implicit zero values and remain shared across hooks.
for (const order of [[0, 1, 0, 2, 1], [1, 2, 0, 1], [1, 1]]) {
  equivalent(['roundLife.v = skill.id;', 'mark(roundLife.v);', 'roundLife.v += 1;'], '', { order });
  equivalent(['turnLife.v += 1;', 'roundLife.v = 2;', 'mark(turnLife.v + roundLife.v + globalLife.v);'], '', { order });
}
// EffectLife 折叠逻辑已移除，roundLife/turnLife/globalLife 已由 buff.vars 替代。
for (const code of [
  'const state=roundLife; state.v = 3; mark(roundLife.v);',
  "roundLife['v'] = 3; mark(roundLife.v);",
  "let key='v'; roundLife[key] = 3; mark(roundLife.v);",
]) assert.deepEqual(execute('', equivalent([code]).codes).log, [3], 'escaped containers cannot be folded to zero');
result = equivalent(['let __effectLife0 = 9; roundLife.v += 1; mark(__effectLife0 + roundLife.v);']);
assert.deepEqual(execute('', result.codes).log, [10]);

// Recompute shared invariants after skill-specific branches remove dynamic writes.
const fixedVariant = ['v=0;\nif(skill.id===13507) { v=randRange(1,4); }',
  'if(v==1 || skill.id===13506) { mark(1); }', 'if(v==2) { mark(2); }'];
for (const order of [[0,1,2], [1,2], [2,0,1,0,2,1]]) {
  result = equivalent(fixedVariant, 'let v=0;', { order });
  assert.equal(result.variables, '');
  assert.deepEqual(result.codes, ['', 'mark(1);', '']);
}
result = equivalent(['const zero=0;\nv=zero;', 'if(v===0) { mark(1); }'], 'let v=0;');
assert.equal(result.variables, '');
assert.deepEqual(result.codes, ['', 'mark(1);']);
for (const order of [[0,1], [1,0,1], [0,0,1]]) {
  equivalent(['v=1;', 'if(v===1) { mark(1); } else { mark(0); }'], 'let v=0;', { order });
  equivalent(['{ const zero=1; v=zero; }', 'if(v===1) { mark(1); }'], 'let v=0; const zero=0;', { order });
  equivalent(['{ let v=1; v=0; mark(v); }', 'if(v===0) { mark(0); }'], 'let v=0;', { order });
  equivalent(['if((v=1)) { mark(1); }', 'if(v===1) { mark(2); }'], 'let v=0;', { order });
}
equivalent(['{ v=0; let v=1; }', 'if(v===0) { mark(1); }'], 'let v=0;');
equivalent(['v=0;', 'if(v===0) { mark(1); }'], 'const v=0;');
equivalent(['v=0;', 'mark(1/v);'], 'let v=-0;');
result = equivalent(['v=(touch(),0);', 'if(v===0) { mark(1); }'], 'let v=0;');
assert.match(result.codes[0], /touch/);
result = equivalent(['v=randRange(0,1);', 'if(v==0 || skill.id===13506) { mark(1); }'], 'let v=0;');
assert.match(result.variables, /let v=0/);
assert.match(result.codes[0], /randRange/);

// Condition printing must converge instead of adding parentheses on every pass.
for (const code of [
  'if(v==2 || skill.id===13506) { mark(1); }',
  'if((((((((v==2))))))) || (true)) { mark(1); }',
  'if(touch() || skill.id===13506) { mark(1); }',
  'if((v===0 || touch()) && skill.id===13506) { mark(1); }',
  'if((v ? touch() : false) && touch()) { mark(1); }',
]) {
  result = equivalent([code, 'v=randRange(1,4);'], 'let v=0;');
  const repeated = prune(result.codes, result.variables);
  assert.deepEqual(repeated.codes, result.codes);
  assert.equal(repeated.variables, result.variables);
  assert.ok(!result.codes.some(source=>/\({3}/.test(source)));
}

// Unsupported control flow, closures, regex and incomplete drafts are left intact.
for (const code of [
  'for (const pet of arena.fightingPets) { if (skill.id === 11231) pet.anger += 1; }',
  'function f() { return skill.id; }\nif (skill.id === 13506) { f(); }',
  'let s = skill.id;\nconst f = () => { s = 11231; };\nf();\nif (s === 13506) { mark(1); }',
  'const re = /skill.id/;\nif (skill.id === 13506) { mark(1); }',
  'if (skill.id === 032302) { mark(1); }',
  'let s = skill.id;\n[s] = [11231];\nif (s === 13506) { mark(1); }',
  'const t = `${skill.id}`;\nif (skill.id === 13506) { mark(1); }',
  'if (skill.id === 13506) {', 'if (skill.id === 13506) { mark("unfinished); }',
]) assert.deepEqual(prune([code]), { variables: '', codes: [code], changed: false }, code);
for (const owner of [{ kind: 'buff', key: 'buff:13506' }, { kind: 'skill', key: 'skill:temp:1' }, {}]) {
  assert.equal(prune(['if (skill.id === 13506) { mark(1); }'], '', owner).changed, false);
}

// Real Yite output uses parameterized domain checks and annotates each buff.
const data = loadWorkspaceFromArg(new URL('../client/data/demo.json', import.meta.url));
const snapshot = JSON.stringify(data), ws = createWorkspace(data);
const workspaceSnapshot = JSON.stringify(ws);
const heartSkill = ws.objects.find(item => item.key === 'skill:10424');
const heartPreview = renderObject(ws, heartSkill);
assert.ok(!/let s|let [ab][12]|#onTurnStart/.test(heartPreview));
assert.match(heartPreview, /#onSkillAttr\(this, power\)\nchangeAttr\(mul, 2, condition = \(\) => self\.hasBuff\(buff:03066\) && oppo\.hasBuff\(buff:03045\)\)/);
const attackHeart = renderObject(ws, ws.objects.find(item => item.key === 'skill:10418'));
assert.ok(!/let s|let [ab][12]/.test(attackHeart.split('#onSkillDefault')[0]));
assert.match(attackHeart, /#onSkillDefault\(this,hit\)\nif \(self\.hasBuff\(buff:03067\)\)/);
const skill = ws.objects.find(item => item.key === 'skill:13506');
const originalInstance = renderInstance(ws, skill, skill.effects[0]);
const preview = renderObject(ws, skill);
assert.ok(!/skill:11231|skill:13506|let s|#onPetAttr/.test(preview));
assert.match(preview, /#onSkillDefault\(this,hit\)\nif \(self\.hasBuff\(buff:03081\)\)/);
assert.match(preview, /self\.attachBuff\(buff:03756\);?\/\/buff:03756 神境领域/);
assert.match(preview, /oppo\.attachBuff\(buff:03756\);?\/\/buff:03756 神境领域/);
assert.match(preview, /self\.attachBuff\(buff:03755\);?\/\/buff:03755 神之领域/);
assert.match(preview, /oppo\.attachBuff\(buff:03755\);?\/\/buff:03755 神之领域/);
assert.ok(!originalInstance.blocks[0].code.includes('skill:'));
const fieldPreview = renderObject(ws, ws.objects.find(item => item.key === 'skill:11428'));
const fieldLines = fieldPreview.split('\n').filter(line => /self\.hasBuff\(buff:\d+\)/.test(line));
assert.equal(fieldLines.length, 3, '指定的三个领域按印记逐行展示');
for (const line of fieldLines) {
  const marks = [...line.matchAll(/self\.hasBuff\((buff:\d+)\)/g)];
  assert.equal(marks.length, 1);
  assert.ok(line.includes(`//${marks[0][1]} `), '每个判断的印记名称显示在对应行');
}
assert.equal(JSON.stringify(data), snapshot);
assert.equal(JSON.stringify(ws), workspaceSnapshot);

// EffectLife 共享作用域包装已移除，印记跨事件状态统一挂在 buff.vars 上。
const varsWs = createWorkspace({
  hooks: ['prepare', 'execute'].map(key => ({ key, params: [] })),
  buffEffects: [{ key: 'vars_demo', name: '印记变量', blocks: [
    { hook: 'prepare', code: 'buff.vars.v += 1;' }, { hook: 'execute', code: 'mark(buff.vars.v);' },
  ] }],
  buffs: [{ key: 'buff:03001', effects: [{ effect: 'vars_demo', args: {} }] }],
});
const varsRendered = renderObject(varsWs, varsWs.objects[0]);
assert.match(varsRendered, /#prepare\(\)\nbuff\.vars\.v \+= 1;/);
assert.match(varsRendered, /#execute\(\)\nmark\(buff\.vars\.v\);/);
assert.ok(!varsRendered.includes('globalLife') && !varsRendered.includes('roundLife') && !varsRendered.includes('turnLife'));
console.log('✓ 生成文本的常量分支裁剪、作用域与重赋值、副作用、buff.vars 和原配置保留通过');
