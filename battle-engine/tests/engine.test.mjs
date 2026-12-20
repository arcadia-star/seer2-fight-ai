import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ConfigStore } from '../src/config-store.js';
import { compileWorkspace } from '../src/compiler.js';
import { BattleEngine } from '../src/engine.js';
import {
  PET_INFO_ITEM_ID,
  FEATURE_ITEM_ID_BASE,
  EMBLEM_ITEM_ID_BASE,
  buildArenaData,
  buildStartFrame,
  buildSkillTipsHtml,
  buildPetInfoItem,
  buildPetItemBadges,
  buildRealBuffData,
  formatEngineLogsToHtml,
  timelineToFrames,
} from '../src/fight-ui-adapter.js';

const demo = JSON.parse(fs.readFileSync(new URL('../../editor/client/data/demo.json', import.meta.url), 'utf8'));
const staticConfig = JSON.parse(fs.readFileSync(new URL('../../editor/client/data/static-config.json', import.meta.url), 'utf8'));

const store = new ConfigStore(demo, staticConfig);
const compiled = compileWorkspace(demo);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('BattleEngine 测试：');

test('编译 demo.json 全部对象与扩展函数零报错', () => {
  assert.ok(compiled.totalBlocks > 1900);
  assert.equal(compiled.extFnNames.length, 21);
  assert.equal(compiled.sources.skill.size, 1063);
  assert.equal(compiled.sources.buff.size, 228);
  assert.equal(compiled.sources.system.size, 21);
});

test('相同随机种子与输入产生完全确定性对战结果', () => {
  const runMatch = () => {
    const eng = new BattleEngine({
      configStore: store, compiled, seed: 123456, weatherId: 20001,
      leftTeam: { pets: [{ monsterId: 1, skillIds: [10001, 10002, 10003, 10004] }] },
      rightTeam: { pets: [{ monsterId: 4, skillIds: [10011, 10012, 10013, 10014] }] },
    });
    eng.submitRoundActions({ type: 'skill', skillId: 10001 }, { type: 'skill', skillId: 10011 });
    eng.submitRoundActions({ type: 'skill', skillId: 10002 }, { type: 'skill', skillId: 10012 });
    return eng.getViewState();
  };
  const a = runMatch();
  const b = runMatch();
  assert.deepEqual(a, b);
});

test('只读 attr 预览绝不执行 lazy、不推进 RNG、展示 add ? 明细', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 42,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10774, 10001] }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011] }] },
  });
  const s0 = eng.getViewState();
  assert.equal(s0.rngCalls, 0);
  const trickSkill = s0.teams[0].active.skills.find(sk => sk.id === 10774);
  assert.equal(trickSkill.attrs.priority.value, 0);
  assert.equal(trickSkill.attrs.priority.hasPendingLazy, true);
  assert.equal(trickSkill.attrs.priority.modifiers.length, 1);
  assert.equal(trickSkill.attrs.priority.modifiers[0].formatted, 'add ?');
  assert.equal(trickSkill.attrs.priority.modifiers[0].sourceLabel, '技能：戏法零式');
  assert.deepEqual(trickSkill.vars, {}, '预览不得写入 skill.vars');

  // Re-inspecting repeatedly still never consumes RNG
  eng.getViewState();
  assert.equal(eng.rng.calls, 0);
});

test('戏法零式两段式 lazy 结算：回合内只掷一次且复用到 onSkillDefault', () => {
  // Find a seed that rolls trick == 3 (priority +1) for skill:10774
  let foundPriorityRoll = false;
  for (let seed = 1; seed <= 30; seed += 1) {
    const eng = new BattleEngine({
      configStore: store, compiled, seed,
      leftTeam: { pets: [{ monsterId: 1, skillIds: [10774], emblems: [], featureId: 0 }] },
      rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
    });
    const before = eng.getViewState();
    assert.equal(before.rngCalls, 0);
    const after = eng.submitRoundActions({ type: 'skill', skillId: 10774 }, { type: 'skill', skillId: 10011 });
    const leftSkill = after.teams[0].active.skills[0];
    assert.equal(leftSkill.vars.round, 1);
    assert.ok(leftSkill.vars.trick >= 1 && leftSkill.vars.trick <= 4);
    const lazyLogs = after.logs.filter(l => l.kind === 'lazy' && l.text.includes('戏法零式'));
    assert.equal(lazyLogs.length, 1, '戏法零式同回合只应触发一次 Lazy 结算');
    if (leftSkill.vars.trick === 3) {
      foundPriorityRoll = true;
      assert.match(lazyLogs[0].text, /add 1/);
      assert.equal(after.turnRecords[0].movePid, 101, '抽到先制+1时左方应先手');
      break;
    }
  }
  assert.ok(foundPriorityRoll, '应在 30 个种子内抽到戏法 3（先制+1）');
});

test('消耗印记的 onSkillAttr lazy：预览不消耗印记，实战结算后保留加值', () => {
  // Find a real skill in demo.json that consumes self buff in onSkillAttr(power)
  const consumeSkill = demo.skills.find(sk =>
    (sk.effects || []).some(e => e.effect === 'consume_self_buff_all_power_up' || e.effect === 'clear_self_buff_power_per_count')
  );
  assert.ok(consumeSkill, 'demo.json 应存在消耗自身印记加威力的技能');
  const sid = Number(consumeSkill.key.split(':')[1]);
  const effRef = consumeSkill.effects.find(e => e.effect === 'consume_self_buff_all_power_up' || e.effect === 'clear_self_buff_power_per_count');
  const buffId = Number(String(effRef.args.X).replace(/\D/g, ''));

  const eng = new BattleEngine({
    configStore: store, compiled, seed: 7,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [sid], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const leftPet = eng.getActivePet(1);
  leftPet.anger = 100;
  eng.attachBuff(leftPet, buffId, { count: 3, round: 5 });

  // Preview MUST keep buff intact and show add ?
  const preview = eng.inspectSkillAttrs(leftPet, sid);
  assert.equal(preview.power.hasPendingLazy, true);
  assert.ok(preview.power.modifiers.some(m => m.isLazy && !m.settled && m.formatted === 'add ?'));
  assert.equal(leftPet.buffs.find(b => b.id === buffId)?.count, 3, '只读预览绝不消耗印记');

  // Now explicitly settle power (as system:704 does)
  const settled = eng.attrPipeline.settleSkillAttr(leftPet, sid, 'power');
  assert.ok(settled.value > preview.power.base, 'Lazy 结算消耗印记后应正确保留威力加值');
  assert.ok(settled.modifiers.some(m => m.isLazy && m.settled && m.ok && m.value > 0));
  assert.equal(leftPet.buffs.find(b => b.id === buffId)?.count ?? 0, 0, 'Lazy 结算应消耗掉印记');
});

test('system:302 受击怒气经 sourceStack 识别 system:301，直接扣血不给受击怒气', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 10,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const rightPet = eng.getActivePet(2);
  const angerBeforeDirect = rightPet.anger;
  eng.changePetState(rightPet, 'hp', 'sub', 100);
  assert.equal(rightPet.anger, angerBeforeDirect, '非伤害直接扣血不应触发 system:302 受击怒气');

  const angerBeforeHurt = rightPet.anger;
  eng.dealHurt(eng.getActivePet(1), rightPet, 100, 'fixed');
  const expectedGain = Math.floor(100 * 49 / rightPet.mhp);
  assert.equal(rightPet.anger - angerBeforeHurt, expectedGain, '伤害扣血应触发 system:302 受击怒气');
});

test('印记与天气实时反映到精灵/技能计算属性明细中', () => {
  // Find a weather using weather_all_stats_down
  const statDownWeather = demo.weathers.find(w => (w.effects || []).some(e => e.effect === 'weather_all_stats_down'));
  assert.ok(statDownWeather);
  const weatherId = Number(statDownWeather.key.split(':')[1]);

  const eng = new BattleEngine({
    configStore: store, compiled, seed: 99, weatherId,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const leftPet = eng.getActivePet(1);
  eng.attachBuff(leftPet, 3013, { value: 15, round: 3 }); // 命中下降

  const view = eng.getViewState();
  const atkInfo = view.teams[0].active.stats.atk;
  assert.ok(atkInfo.value < atkInfo.base);
  assert.ok(atkInfo.modifiers.some(m => m.sourceKind === 'weather' && m.op === 'sub'));

  const accInfo = view.teams[0].active.skills[0].attrs.accuracyRate;
  assert.equal(accInfo.value, accInfo.base - 15);
  assert.ok(accInfo.modifiers.some(m => m.sourceLabel === '印记：命中下降' && m.formatted === 'sub 15'));
});

test('无法行动印记拦截行动但不死循环，且跳过扣怒气', () => {
  // Find a buff using buff_cannot_act
  const freezeBuff = demo.buffs.find(b => (b.effects || []).some(e => e.effect === 'buff_cannot_act'));
  assert.ok(freezeBuff);
  const freezeId = Number(freezeBuff.key.split(':')[1]);

  const eng = new BattleEngine({
    configStore: store, compiled, seed: 11,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const leftPet = eng.getActivePet(1);
  eng.attachBuff(leftPet, freezeId, { round: 2 });
  const angerBefore = leftPet.anger;

  const s1 = eng.submitRoundActions({ type: 'skill', skillId: 10001 }, { type: 'skill', skillId: 10011 });
  assert.equal(s1.round, 2, '被拦截后本回合应正常推进到第 2 回合');
  assert.ok(s1.logs.some(l => l.text.includes('无法行动（被拦截）')));
  assert.ok(s1.teams[0].active.anger >= angerBefore + 15, '被拦截时 system:702 不应扣除技能怒气');
});

test('主动换场触发 system:401 怒气归零，阵亡触发替补补位，全灭立即结束', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 21,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }, { monsterId: 7, skillIds: [10021], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const left1 = eng.getActivePet(1);
  assert.equal(left1.anger, 20);

  // Switch left team from 101 -> 102
  const s1 = eng.submitRoundActions({ type: 'switch', toPid: 102 }, { type: 'skill', skillId: 10011 });
  assert.equal(s1.teams[0].active.pid, 102);
  assert.equal(s1.teams[0].pets.find(p => p.pid === 101).anger, 0, 'system:401 主动换场离场怒气归零');

  // Fatal damage to left active 102 -> should pause at waiting_faint_switch since 101 is alive on bench
  const left2 = eng.getActivePet(1);
  eng.dealHurt(eng.getActivePet(2), left2, 99999, 'pure');
  assert.equal(left2.alive, 0);
  assert.equal(eng.arena.end, 0, '仍有存活替补，对局未结束');
  eng._checkFaintReplacements();
  assert.equal(eng.phase, 'waiting_faint_switch');
  eng.submitFaintSwitch(1, 101);
  assert.equal(eng.getActivePet(1).pid, 101);
  assert.equal(eng.phase, 'waiting_input');

  // Now kill right team's only pet -> arena.end = 1 immediately
  const right1 = eng.getActivePet(2);
  eng.dealHurt(eng.getActivePet(1), right1, 99999, 'pure');
  assert.equal(right1.alive, 0);
  assert.equal(eng.arena.end, 1, '右方全灭，左方胜');
});

test('护盾吸收（buff_absorb_value）按 stage=shield 抵挡伤害并扣减护盾点数', () => {
  const shieldBuff = demo.buffs.find(b => (b.effects || []).some(e => e.effect === 'buff_absorb_value'));
  assert.ok(shieldBuff);
  const shieldId = Number(shieldBuff.key.split(':')[1]);

  const eng = new BattleEngine({
    configStore: store, compiled, seed: 33,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const rightPet = eng.getActivePet(2);
  const hp0 = rightPet.hp;
  eng.attachBuff(rightPet, shieldId, { point: 80, round: 3 });

  const lost = eng.dealHurt(eng.getActivePet(1), rightPet, 120, 'attack');
  assert.equal(lost, 40, '80 点护盾抵挡 120 伤害后实际掉血应为 40');
  assert.equal(rightPet.hp, hp0 - 40);
  assert.equal(rightPet.buffs.find(b => b.id === shieldId), undefined, '护盾耗尽后自动消失');
});

test('system:701 同先制同速度同站位固定左方（team=1）优先', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 5,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }] },
  });
  const s1 = eng.submitRoundActions({ type: 'skill', skillId: 10001 }, { type: 'skill', skillId: 10001 });
  assert.equal(s1.turnRecords[0].movePid, 101, '完全镜像同速时左方 101 应先出手');
});

test('四技能 + 1 必杀技配置与 IV/EV/性格精确生效', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 77,
    leftTeam: {
      pets: [{
        monsterId: 110,
        level: 100,
        character: 21, // 胆小 (+spd -atk)
        normalSkillIds: [10774, 10761, 10763, 10772],
        ultimateSkillId: 10770,
        iv: { hp: 120, atk: 0, def: 120, spk: 120, spf: 120, spd: 120 },
        ev: { hp: 0, atk: 0, def: 0, spk: 255, spf: 0, spd: 255 },
        emblems: [], featureId: 0,
      }],
    },
    rightTeam: {
      pets: [{
        monsterId: 6,
        level: 100,
        character: 3, // 固执 (+atk -spk)
        normalSkillIds: [10023, 10024, 10025, 10026],
        ultimateSkillId: 10030,
        iv: { hp: 120, atk: 120, def: 120, spk: 120, spf: 120, spd: 120 },
        ev: { hp: 255, atk: 255, def: 0, spk: 0, spf: 0, spd: 0 },
        emblems: [], featureId: 0,
      }],
    },
  });
  const view = eng.getViewState();
  const left = view.teams[0].active;
  assert.equal(left.skills.length, 5, '应包含 4 普通技 + 1 必杀技');
  assert.equal(left.skills.filter(s => s.isUltimate).length, 1);
  assert.equal(left.skills[4].id, 10770);
  const m110 = store.dslConfig.monster(110);
  const expectedSpd = Math.floor((((m110.spd * 2 + 255 / 4 + 120) * 100 / 100) + 10) * 110 / 100);
  assert.equal(left.stats.spd.value, expectedSpd, 'EV 255 + IV 120 + 胆小性格应与 system:501 公式一致');
  const expectedAtk = Math.floor((((m110.atk * 2 + 0 + 0) * 100 / 100) + 10) * 90 / 100);
  assert.equal(left.stats.atk.value, expectedAtk);
});

test('exportReplay + BattleEngine.fromReplay 步进时间轴 100% 确定性复现', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260808, weatherId: 20001,
    leftTeam: { pets: [{ monsterId: 110, normalSkillIds: [10774, 10761], ultimateSkillId: 10770 }, { monsterId: 3 }] },
    rightTeam: { pets: [{ monsterId: 6, normalSkillIds: [10023, 10024], ultimateSkillId: 10030 }] },
  });
  const snap0 = eng.getViewState();
  const snap1 = eng.submitRoundActions({ type: 'skill', skillId: 10774 }, { type: 'skill', skillId: 10023 });
  const snap2 = eng.submitRoundActions({ type: 'switch', toPid: 102 }, { type: 'pass' });

  const replay = eng.exportReplay();
  assert.equal(replay.fileType, 'seer2-battle-replay');
  assert.equal(replay.seed, 20260808);
  assert.equal(replay.actions.length, 2);

  assert.deepEqual(BattleEngine.fromReplay({ configStore: store, compiled, replay, upToStep: 0 }).getViewState(), snap0);
  assert.deepEqual(BattleEngine.fromReplay({ configStore: store, compiled, replay, upToStep: 1 }).getViewState(), snap1);
  assert.deepEqual(BattleEngine.fromReplay({ configStore: store, compiled, replay, upToStep: 2 }).getViewState(), snap2);
});

test('训练沙盒调试接口实时影响状态与计算属性明细', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 9,
    leftTeam: { pets: [{ monsterId: 3, emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, emblems: [], featureId: 0 }] },
  });
  eng.debugSetAnger(101, 100);
  eng.debugAttachBuff(201, 3013, { value: 20, round: 4 });
  const v = eng.getViewState();
  assert.equal(v.debugModified, true);
  assert.equal(v.teams[0].active.anger, 100);
  assert.ok(v.teams[1].active.skills[0].attrs.accuracyRate.modifiers.some(m => m.formatted === 'sub 20' && m.sourceLabel === '印记：命中下降'));
});

test('FightUI 适配器正确生成预估伤害、技能 tips、精灵/特性/纹章 item 图标与时间轴帧', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 42, recordTimeline: true,
    leftTeam: { pets: [{ monsterId: 110, normalSkillIds: [10774, 10761, 10772], ultimateSkillId: 10770 }] },
    rightTeam: { pets: [{ monsterId: 6, normalSkillIds: [10023, 10024], ultimateSkillId: 10030 }] },
  });
  eng.drainTimeline();
  const state = eng.getViewState();
  assert.equal(state.rngCalls, 0, '生成预估伤害与视图状态绝不推进 RNG');

  const startFrame = buildStartFrame(state, store);
  assert.ok(startFrame.start.urls.every(u => u.includes('/res/pet/fight/') || u.includes('/s2res/pet/fight/')), 'start.urls 应仅包含精灵动画 SWF');
  assert.equal(startFrame.logsReset, true, 'start 帧应重置 FightUI 内置日志');
  assert.ok(startFrame.logs.some(l => l.includes('第 1 回合开始')), 'start 帧应注入引擎初始日志');

  const trickSkill = state.teams[0].active.skills.find(s => s.id === 10774);
  assert.ok(trickSkill.damagePreview?.hit, '技能应包含预估命中');
  assert.ok(trickSkill.damagePreview?.crit, '攻击技能应包含预估暴击');
  assert.ok(trickSkill.damagePreview?.attack, '攻击技能应包含预估伤害区间');
  assert.ok(trickSkill.damagePreview.attack.min > 0 && trickSkill.damagePreview.attack.min <= trickSkill.damagePreview.attack.max);
  assert.ok(trickSkill.damagePreview.attack.critMin > trickSkill.damagePreview.attack.min);

  const skillTip = buildSkillTipsHtml(trickSkill);
  assert.ok(!skillTip.includes('[特殊·普通]'), '默认不应展示第一行名称/类型/属性');
  assert.ok(skillTip.includes('预估命中：'), '技能 tips 应展示预估命中');
  assert.ok(skillTip.includes('预估暴击：'), '攻击技能 tips 应展示预估暴击');
  assert.ok(skillTip.includes('预估伤害：'), '攻击技能 tips 应展示预估伤害区间');
  assert.ok(skillTip.includes('暴击'), '可暴击技能应展示暴击预估伤害');
  assert.ok(skillTip.includes('先制：0（0）'), '应展示有 lazy 修饰的先制属性与括号内 base');
  assert.ok(skillTip.includes('add：？'), '应展示未结算 lazy 问号行');
  assert.ok(!skillTip.includes('无视护盾：'), '仅有 base 且无修饰的属性不应展示');

  const trick4 = state.teams[0].active.skills.find(s => s.id === 10772);
  if (trick4) {
    assert.equal(trick4.damagePreview?.hit?.mode, 'guaranteed', '戏法四式为必中技能');
    const tip4 = buildSkillTipsHtml(trick4);
    assert.ok(tip4.includes('预估命中：100%（必中）'), '必中技能预估命中应显示 100%（必中）');
    assert.ok(tip4.includes('系统约束'), '系统 clamp 修饰应展示为系统约束');
    assert.ok(!tip4.includes('技能属性，约束'), '不应直接展示原始“技能属性，约束”名称');
  }

  // Check accuracy/evasion stage calculation on hit preview & status skill has hit but no crit
  const statusSkill = state.teams[0].active.skills.find(s => s.category === 4);
  if (statusSkill) {
    assert.ok(statusSkill.damagePreview?.hit, '属性技能应包含预估命中');
    assert.equal(statusSkill.damagePreview?.crit, null, '属性技能不应包含预估暴击');
  }
  eng.getActivePet(2).evasionStage = 1;
  eng.attrPipeline.invalidate();
  const evaState = eng.getViewState();
  const evaTrick = evaState.teams[0].active.skills.find(s => s.id === 10774);
  assert.equal(evaTrick.damagePreview.hit.rate, 75, '敌方闪避+1时 100 命中率技能应折算为 75%');
  eng.getActivePet(2).evasionStage = 0;
  eng.attrPipeline.invalidate();

  // 精灵信息 / 特性 / 纹章 全部放入 pet.items，pet.buffs 仅保留真实战斗印记
  const leftPet = state.teams[0].active;
  const infoItem = buildPetInfoItem(leftPet);
  assert.equal(infoItem.id, PET_INFO_ITEM_ID);
  assert.equal(infoItem.count, 0);
  for (const label of ['性别：', '性格：', '身高：', '体重：', '物攻：', '物防：', '特攻：', '特防：', '速度：', '闪避率：']) {
    assert.ok(infoItem.tips.includes(label), `精灵信息应常驻展示 ${label}`);
  }
  assert.ok(!infoItem.tips.includes('等级：'), '未受效果影响的等级已在 HUD 展示，不应重复出现在精灵信息中');
  assert.ok(!infoItem.tips.includes('特性：'), '特性应独立为 item 图标，不再混在精灵信息中');
  assert.ok(!infoItem.tips.includes('纹章：'), '纹章应独立为 item 图标，不再混在精灵信息中');

  const itemBadges = buildPetItemBadges(leftPet);
  assert.equal(itemBadges[0].id, PET_INFO_ITEM_ID);
  if (leftPet.feature) {
    const fBadge = itemBadges.find(i => i.id === FEATURE_ITEM_ID_BASE + leftPet.feature.id);
    assert.ok(fBadge, '应拆出独立特性 item 图标');
    assert.equal(fBadge.icon, `/s2res/item/feature/icon/${leftPet.feature.id}.swf`);
  }
  for (const emb of leftPet.emblems || []) {
    const eBadge = itemBadges.find(i => i.id === EMBLEM_ITEM_ID_BASE + emb.id);
    assert.ok(eBadge, '应拆出独立纹章 item 图标');
    assert.equal(eBadge.icon, `/s2res/item/emblem/icon/${emb.id}.swf`);
  }

  const arenaData = buildArenaData(state, store);
  assert.ok(arenaData.left.pets[0].items.some(i => i.id === PET_INFO_ITEM_ID), 'arenaData.pet.items 应包含精灵信息');
  assert.ok(!arenaData.left.pets[0].buffs.some(b => b.id === PET_INFO_ITEM_ID), 'arenaData.pet.buffs 不得混入精灵信息');

  // When a pet stat is modified by an effect (e.g. weather_all_stats_down), pet info expands it into `val（base）` + modifier lines
  const statDownWeather = demo.weathers.find(w => (w.effects || []).some(e => e.effect === 'weather_all_stats_down'));
  assert.ok(statDownWeather);
  eng.debugSetWeather(Number(statDownWeather.key.split(':')[1]));
  const weatherAffectedInfo = buildPetInfoItem(eng.getViewState().teams[0].active);
  assert.ok(weatherAffectedInfo.tips.includes('物攻：') && weatherAffectedInfo.tips.includes('（') && weatherAffectedInfo.tips.includes('sub：'), '受效果影响的五项应展开为 当前（基础）+ 修饰明细');
  assert.equal(eng.rng.calls, 0, '多次预览仍绝不推进 RNG');
  eng.debugSetWeather(0);

  eng.submitRoundActions({ type: 'skill', skillId: 10774 }, { type: 'skill', skillId: 10023 });
  const frames = timelineToFrames(eng.drainTimeline(), store);
  assert.ok(frames.some(f => f.move && f.move.skill === '戏法零式'), '时间轴帧应包含出招动画帧');
  assert.ok(frames.some(f => Array.isArray(f.logs) && f.logs.some(l => l.includes('怒气') && l.includes('（add 15，回合结束·恢复怒气）'))), '时间轴帧日志应以 `属性 前→后（op 值，来源）` 格式输出');

  // Verify stat stage log format omits '等级' and uses Chinese stat name + op + source,
  // and damage + HP loss + hurt anger merge into a single line with Chinese channel & source name
  const fireSea = [...store.skillsById.values()].find(s => s.name === '火海');
  const statEng = new BattleEngine({
    configStore: store, compiled, seed: 20260101,
    leftTeam: { pets: [{ monsterId: 3, normalSkillIds: [10009] }] }, // 迪兰特 · 水流护体 (物防+1 特防+1)
    rightTeam: { pets: [{ monsterId: 6, normalSkillIds: [fireSea.id] }] },
  });
  const sStat = statEng.submitRoundActions({ type: 'skill', skillId: 10009 }, { type: 'skill', skillId: fireSea.id });
  assert.ok(sStat.logs.some(l => l.text === '迪兰特 物防 0→1（add 1，水流护体）'), '状态变化日志应为 `迪兰特 物防 0→1（add 1，水流护体）`');
  assert.ok(sStat.logs.some(l => l.text === '迪兰特 特防 0→1（add 1，水流护体）'), '状态变化日志应为 `迪兰特 特防 0→1（add 1，水流护体）`');
  assert.ok(!sStat.logs.some(l => l.text.includes('等级 ')), '不应再出现 `def等级` / `spf等级` 写法');
  assert.ok(sStat.logs.some(l => l.text === '— 第 1 回合 · 回合结束 —'), '回合结束阶段前应输出分隔线');
  assert.ok(sStat.logs.some(l => /迪兰特 受到攻击伤害 \d+（火海），体力 \d+→\d+，怒气 \d+→\d+（\+\d+）/.test(l.text)), '攻击伤害/掉血/受击怒气应合并为一行并附带技能名');
  assert.ok(sStat.logs.some(l => /迪兰特 受到印记伤害 \d+（烧伤），体力 \d+→\d+，怒气 \d+→\d+（\+\d+）/.test(l.text)), '印记伤害/掉血/受击怒气应合并为一行并附带印记名');
  assert.ok(!sStat.logs.some(l => l.text.includes('精灵伤害·扣减体力') || l.text.includes('精灵伤害·受击怒气')), '伤害掉血与受击怒气不应再拆成独立行');
  assert.ok(formatEngineLogsToHtml(sStat.logs).some(l => l.includes('迪兰特 物防 0→1（add 1，水流护体）')));

  const swapped = buildArenaData(state, store, { swapSides: true });
  assert.equal(swapped.left.pets[0].pid, state.teams[1].pets[0].pid, 'swapSides=true 时 left 应展示右方精灵');
  assert.equal(swapped.right.pets[0].pid, state.teams[0].pets[0].pid, 'swapSides=true 时 right 应展示左方精灵');
});

test('印记四槽位（round/count/point/value）、合并策略（set/add/nlt）与 hasBuff / blocked 免疫完整语义', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 88,
    leftTeam: { pets: [{ monsterId: 1, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, normalSkillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);
  const leftView = eng.makePetView(left);
  const rightView = eng.makePetView(right);

  // 1. Status buff (burn 1001 on non-fire left): count=0, point=0, value=0, hasBuff=true, no corner badge
  eng.attachBuff(left, 1001, { round: 3 });
  assert.equal(leftView.hasBuff(1001), true, '纯状态印记应由 hasBuff 判定存在');
  assert.equal(leftView.buff(1001).count, 0, '纯状态印记 count 为 0');
  assert.equal(leftView.buff(1001).round, 3);
  const burnSnap = eng.getViewState().teams[0].active.buffs.find(b => b.id === 1001);
  const burnUi = buildRealBuffData(burnSnap);
  assert.equal(burnUi.count, 0, '纯状态印记不应传出伪角标');
  assert.ok(!burnUi.tips.includes('个数：'), '纯状态印记提示不展示无意义的个数 0');

  // Fire-type right pet (monsterId=4 火系) blocks burn via onBuffChange(attach, before, blocked)
  assert.equal(eng.attachBuff(right, 1001, { round: 3 }), 0, '火系精灵应通过 attr=blocked 免疫烧伤');
  assert.equal(rightView.hasBuff(1001), false);

  // 2. Round merge policies: default set overwrite vs add vs nlt
  eng.attachBuff(left, 1001, { round: 5 });
  assert.equal(leftView.buff(1001).round, 5, '默认 roundMerge=set 覆盖回合');
  eng.attachBuff(left, 1001, { round: 2 });
  assert.equal(leftView.buff(1001).round, 2, '默认 set 允许覆写为更小回合');
  eng.attachBuff(left, 1001, { round: 3, roundOp: 'add' });
  assert.equal(leftView.buff(1001).round, 5, 'roundOp=add 叠加回合');
  eng.attachBuff(left, 1001, { round: 2, roundOp: 'nlt' });
  assert.equal(leftView.buff(1001).round, 5, 'roundOp=nlt 取较大回合');
  eng.attachBuff(left, 1001, { round: 7, roundOp: 'nlt' });
  assert.equal(leftView.buff(1001).round, 7, 'roundOp=nlt 更大值覆盖');

  // 3. Count/layer buff (1008 慢性毒药: countMerge=add, maxCount=10 via buff_count_cap)
  eng.attachBuff(left, 1008, { count: 4, round: 5 });
  assert.equal(leftView.buff(1008).count, 4);
  eng.attachBuff(left, 1008, { count: 8 });
  assert.equal(leftView.buff(1008).count, 10, 'countMerge=add 叠加并受 maxCount=10 约束');
  eng.attachBuff(left, 1008, { count: 3, countOp: 'set' });
  assert.equal(leftView.buff(1008).count, 3, 'countOp=set 覆盖层数');
  const poisonSnap = eng.getViewState().teams[0].active.buffs.find(b => b.id === 1008);
  const poisonUi = buildRealBuffData(poisonSnap);
  assert.equal(poisonUi.count, 3, '层数印记应将 count 传给 FightUI 角标');
  assert.ok(poisonUi.tips.includes('个数：3/10'), '层数印记应展示 个数：当前/上限');

  // 4. Point shield buff (4002 水纹屏障: pointMerge=set, death grant on reason=point -> 3016 value=50)
  eng.attachBuff(left, 4002, { point: 30, round: 3 });
  eng.attachBuff(left, 4002, { point: 50, round: 3 });
  assert.equal(leftView.buff(4002).point, 50, '护盾默认 pointMerge=set 覆盖点数');
  assert.equal(leftView.buff(4002).count, 0, '护盾不占用 count 槽');
  const shieldSnap = eng.getViewState().teams[0].active.buffs.find(b => b.id === 4002);
  const shieldUi = buildRealBuffData(shieldSnap);
  assert.equal(shieldUi.count, 0, '护盾不显示伪角标');
  assert.ok(shieldUi.tips.includes('点数：50'), '护盾提示应展示点数');
  assert.ok(!shieldUi.tips.includes('y'), '护盾描述中 y 占位符应已替换为点数 50');
  eng.dealHurt(right, left, 50, 'attack');
  assert.equal(leftView.hasBuff(4002), false, '护盾点数耗尽后应以 reason=point 消失');
  assert.equal(leftView.hasBuff(3016), true, 'reason=point 亡语应触发并施加 buff:03016');
  assert.equal(leftView.buff(3016).value, 50, 'buff:03016 应记录在 value 槽');

  // Point pool buff (3050 音波值: pointMerge=add)
  eng.attachBuff(right, 3050, { point: 40 });
  eng.attachBuff(right, 3050, { point: 30 });
  assert.equal(rightView.buff(3050).point, 70, '音波值 pointMerge=add 叠加点数');

  // 5. Value buff: negative values survive, default set overwrite, explicit add stacking
  const basePower = eng.inspectSkillAttrs(left, 10001).power.value;
  eng.attachBuff(left, 3022, { value: -30, round: 3 });
  assert.equal(leftView.hasBuff(3022), true, '负数 value 印记必须存活不消失');
  assert.equal(leftView.buff(3022).value, -30);
  assert.equal(eng.inspectSkillAttrs(left, 10001).power.value, basePower - 30, '负数威力变化应实时降低技能威力');
  eng.attachBuff(left, 3022, { value: 20 });
  assert.equal(leftView.buff(3022).value, 20, '默认 valueMerge=set 覆盖数值');
  eng.attachBuff(left, 3022, { value: 15, valueOp: 'add' });
  assert.equal(leftView.buff(3022).value, 35, 'valueOp=add 叠加数值');
  const valSnap = eng.getViewState().teams[0].active.buffs.find(b => b.id === 3022);
  const valUi = buildRealBuffData(valSnap);
  assert.equal(valUi.count, 0, '数值印记不显示伪角标');
  assert.ok(valUi.tips.includes('数值：35'), '数值印记应展示数值');

  // Immunity buff (3037 免疫不良) blocks negative buffs including value buffs (1004 流血)
  eng.attachBuff(right, 3037, { round: 3 });
  assert.equal(eng.attachBuff(right, 1004, { value: 50, round: 3 }), 0, '免疫不良应通过 blocked 阻止流血印记');
  assert.equal(rightView.hasBuff(1004), false);
});

test('FightUI 体力变化事件区分：仅伤害触发 HP_DECREASE，体力直接减少不飘字，体力增加触发 HP_INCREASE', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 12, recordTimeline: true,
    leftTeam: { pets: [{ monsterId: 3, normalSkillIds: [10009], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, normalSkillIds: [10025], emblems: [], featureId: 0 }] },
  });
  eng.drainTimeline();
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);

  // 1. Direct HP sub (non-damage) -> smooth HP update WITHOUT event (no HP_DECREASE popup)
  eng.changePetState(left, 'hp', 'sub', 60);
  const subFrames = timelineToFrames(eng.drainTimeline(), store);
  assert.equal(subFrames.length, 1);
  assert.equal(subFrames[0].event, undefined, '体力直接减少不应触发 HP_DECREASE 飘字事件');

  // 2. Direct HP add (heal) -> emits EventData.HP_INCREASE (type = 1)
  eng.changePetState(left, 'hp', 'add', 40);
  const addFrames = timelineToFrames(eng.drainTimeline(), store);
  assert.equal(addFrames.length, 1);
  assert.equal(addFrames[0].event?.type, 1, '体力增加应触发 HP_INCREASE (type=1) 事件');
  assert.equal(addFrames[0].event?.change, 40);

  // 3. Non-attack damage (fixed / buff) -> emits EventData.HP_DECREASE (type = 2)
  eng.dealHurt(right, left, 55, 'fixed');
  const dmgFrames = timelineToFrames(eng.drainTimeline(), store);
  assert.equal(dmgFrames.length, 1);
  assert.equal(dmgFrames[0].event?.type, 2, '非攻击伤害应触发 HP_DECREASE (type=2) 扣减飘字事件');
  assert.equal(dmgFrames[0].event?.change, 55);
});

test('Skill.enable 由 system:601/602/603 实时计算，驱动 UI 置灰、tips 原因与 system:701 行动过滤', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 55,
    leftTeam: { pets: [{ monsterId: 110, normalSkillIds: [10772], ultimateSkillId: 10770, emblems: [], featureId: 0 }] }, // 戏法四式 anger=30, 必杀 anger=100
    rightTeam: { pets: [{ monsterId: 6, normalSkillIds: [10023], emblems: [], featureId: 0 }] }, // anger=0/low
  });
  const left = eng.getActivePet(1);
  const leftView = eng.makePetView(left);

  // Initial anger is 20 < 30 -> 10772 enable == 0 with reason "怒气不足"
  assert.equal(leftView.skill(10772).enable, 0, '怒气不足时 skill.enable 应为 0');
  const s0 = eng.getViewState();
  const sk0 = s0.teams[0].active.skills.find(s => s.id === 10772);
  assert.equal(sk0.attrs.enable.value, 0);
  assert.equal(sk0.attrs.enable.base, 1);
  assert.ok(sk0.attrs.enable.modifiers.some(m => m.active && m.op === 'set' && m.value === 0 && m.description === '怒气不足'));
  const tip0 = buildSkillTipsHtml(sk0);
  assert.ok(tip0.includes('可用：0（1）') && tip0.includes('怒气不足'), '不可用技能 tips 应展示可用 0(1) 与原因');
  const arena0 = buildArenaData(s0, store);
  assert.equal(arena0.left.pets[0].skills.find(s => s.id === 10772).enable, false);

  // Even if player submits a disabled skill directly, system:701 skips it via s.enable > 0 (same as pass/0)
  const sAfterDisabled = eng.submitRoundActions({ type: 'skill', skillId: 10772 }, { type: 'pass' });
  assert.equal(sAfterDisabled.turnRecords.filter(r => r.round === 1 && r.movePid === left.pid).length, 0, 'enable=0 时 system:701 不应令其行动');
  assert.equal(sAfterDisabled.round, 2, '回合应正常推进至第 2 回合且不卡死');

  // After round 1 end anger +15 -> 35 >= 30 -> 10772 becomes enabled (enable == 1)
  assert.equal(leftView.skill(10772).enable, 1, '怒气足够时 skill.enable 应恢复为 1');
  const s1 = eng.getViewState();
  const sk1 = s1.teams[0].active.skills.find(s => s.id === 10772);
  assert.ok(!buildSkillTipsHtml(sk1).includes('可用：'), '可用且无修饰时 tips 不冗余展示可用属性');
  assert.equal(buildArenaData(s1, store).left.pets[0].skills.find(s => s.id === 10772).enable, true);

  // Freeze / cannot-act does NOT disable skill.enable (still handled at onTurnStart)
  eng.attachBuff(left, 3, { round: 2 }); // 睡眠
  assert.equal(leftView.skill(10772).enable, 1, '无法行动状态不改变技能级 enable');
});

console.log(`\n✓ 全部 ${passed} 项 BattleEngine 核心测试通过 ✅`);
