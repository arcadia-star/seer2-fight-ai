import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadWorkspaceData, loadStaticConfigData } from '../../editor/shared/data-loader.mjs';
import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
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

const wasmBytes = fs.readFileSync(new URL('../wasm/seer2_fight_wasm.wasm', import.meta.url));
await initFightWasm(wasmBytes);

const dataDir = new URL('../../editor/client/data', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const demo = loadWorkspaceData(dataDir);
const staticConfig = loadStaticConfigData(dataDir);

const { configStore: store, compiled } = loadWasmWorkspace(demo, staticConfig);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('BattleEngine 测试：');

test('编译 demo.json 全部对象与扩展函数零报错', () => {
  assert.ok(compiled.totalBlocks > 1900);
  assert.equal(compiled.extFnNames.length, 24);
  assert.ok(compiled.sources.skill.size >= 8658);
  assert.ok(compiled.sources.buff.size >= 1929);
  assert.ok(compiled.sources.system.size >= 22);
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

test('只读 attr 预览绝不执行 lazy、不推进 RNG、展示概率预测明细', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 42,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10774, 10001] }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011] }] },
  });
  const s0 = eng.getViewState();
  assert.equal(s0.rngCalls, 0);
  const trickSkill = s0.teams[0].active.skills.find(sk => sk.id === 10774);
  assert.equal(trickSkill.attrs.priority.minValue, 0);
  assert.equal(trickSkill.attrs.priority.maxValue, 1);
  assert.equal(trickSkill.attrs.priority.hasPendingLazy, false);
  assert.equal(trickSkill.attrs.priority.modifiers.length, 1);
  assert.equal(trickSkill.attrs.priority.modifiers[0].predicted, true);
  assert.equal(trickSkill.attrs.priority.modifiers[0].chance, 25);
  assert.equal(trickSkill.attrs.priority.modifiers[0].formatted, 'add ~1 (25%)');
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

  // Preview MUST keep buff intact and predict the power boost via preview callback
  const preview = eng.inspectSkillAttrs(leftPet, sid);
  assert.equal(preview.power.hasPendingLazy, false);
  assert.ok(preview.power.value > preview.power.base, '带 preview 的消耗印记词条应实时预测威力增量');
  assert.ok(preview.power.modifiers.some(m => m.isLazy && !m.settled && m.predicted === true && m.formatted.startsWith('add ~')));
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

test('主动换场触发 system:401 怒气继承 80%（离场归零、飞旋阵免损），阵亡触发替补补位继承 80%，全灭立即结束', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 21,
    leftTeam: { pets: [{ monsterId: 1, skillIds: [10001], emblems: [], featureId: 0 }, { monsterId: 7, skillIds: [10021], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 4, skillIds: [10011], emblems: [], featureId: 0 }] },
  });
  const left1 = eng.getActivePet(1);
  assert.equal(left1.anger, 20);

  // Switch left team from 101 -> 102 (right passes so exact anger is easy to verify)
  const s1 = eng.submitRoundActions({ type: 'switch', toPid: 102 }, { type: 'pass' });
  assert.equal(s1.teams[0].active.pid, 102);
  assert.equal(s1.teams[0].pets.find(p => p.pid === 101).anger, 0, 'system:401 主动换场离场怒气归零');
  assert.equal(s1.teams[0].active.anger, 31, 'system:401 继承 80% 怒气 (20*0.8=16) + 回合末 15 = 31');

  // Fatal damage to left active 102 (anger 31 + 49 hurt anger = 80 -> 80% = 64) -> waiting_faint_switch
  const left2 = eng.getActivePet(1);
  eng.dealHurt(eng.getActivePet(2), left2, 99999, 'pure');
  assert.equal(left2.alive, 0);
  assert.equal(eng.arena.end, 0, '仍有存活替补，对局未结束');
  eng._checkFaintReplacements();
  assert.equal(eng.phase, 'waiting_faint_switch');
  eng.submitFaintSwitch(1, 101);
  assert.equal(eng.getActivePet(1).pid, 101);
  assert.equal(eng.getActivePet(1).anger, 64, '阵亡补位继承 80% 怒气 ((31+49)*0.8=64)');
  assert.equal(eng.phase, 'waiting_input');

  // Now kill right team's only pet -> arena.end = 1 immediately
  const right1 = eng.getActivePet(2);
  eng.dealHurt(eng.getActivePet(1), right1, 99999, 'pure');
  assert.equal(right1.alive, 0);
  assert.equal(eng.arena.end, 1, '右方全灭，左方胜');
});

test('护盾吸收（buff_absorb_value）按 stage=shield 抵挡伤害并扣减护盾点数', () => {
  const shieldBuff = demo.buffs.find(b => (b.effects || []).length === 1 && b.effects[0].effect === 'buff_absorb_value');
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
        character: 17, // 胆小 (+spd -atk)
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
        character: 2, // 固执 (+atk -spk)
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
  assert.equal(startFrame.logsReset, undefined, '帧数据不应再包含 logsReset 字段（清空日志改由 clearLogs() 调用）');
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
  assert.ok(skillTip.includes('先制：0 ~ 1（0）'), '应展示带概率预测的先制区间与括号内 base');
  assert.ok(skillTip.includes('add：~1（25%）'), '应展示概率预测明细行');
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

  // 4. Point shield buff (4002 水纹屏障: pointMerge=nlt 取较大值, elapse=0 永久, death grant on reason=point -> 3016 value=50)
  eng.attachBuff(left, 4002, { point: 30 });
  eng.attachBuff(left, 4002, { point: 50 });
  assert.equal(leftView.buff(4002).point, 50, '护盾默认 pointMerge=nlt 升级至较大点数');
  eng.attachBuff(left, 4002, { point: 20 });
  assert.equal(leftView.buff(4002).point, 50, '护盾默认 pointMerge=nlt 不会被较小点数覆盖');
  assert.equal(leftView.buff(4002).count, 0, '护盾不占用 count 槽');
  assert.equal(leftView.buff(4002).elapse, 0, '护盾持续到战斗结束');
  assert.equal(leftView.buff(4002).round, 1, '永久印记默认 round=1 不因 0 被移除');
  const shieldSnap = eng.getViewState().teams[0].active.buffs.find(b => b.id === 4002);
  const shieldUi = buildRealBuffData(shieldSnap);
  assert.equal(shieldUi.count, 0, '护盾不显示伪角标');
  assert.ok(shieldUi.tips.includes('点数：50') && shieldUi.tips.includes('持续到战斗结束'), '永久护盾提示应展示点数与持续到战斗结束');
  assert.ok(!shieldUi.tips.includes('y'), '护盾描述中 y 占位符应已替换为点数 50');
  eng.dealHurt(right, left, 50, 'attack');
  assert.equal(leftView.hasBuff(4002), false, '护盾点数耗尽后应以 reason=point 消失');
  assert.equal(leftView.hasBuff(3016), true, 'reason=point 亡语应触发并施加 buff:03016');
  assert.equal(leftView.buff(3016).value, 50, 'buff:03016 应记录在 value 槽');

  // Point pool buff (3050 音波值: pointMerge=add, maxPoint=300; 3049 空气值: maxPoint=100)
  eng.attachBuff(right, 3050, { point: 40 });
  eng.attachBuff(right, 3050, { point: 30 });
  assert.equal(rightView.buff(3050).point, 70, '音波值 pointMerge=add 叠加点数');
  eng.attachBuff(right, 3050, { point: 500 });
  assert.equal(rightView.buff(3050).point, 300, '音波值应受 maxPoint=300 约束');
  eng.attachBuff(left, 3049, { point: 150 });
  assert.equal(leftView.buff(3049).point, 100, '空气值应受 maxPoint=100 约束');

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

test('Skill.enable 由 system:601/602 实时计算，驱动 UI 置灰、tips 原因与 system:701 行动过滤', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 55,
    leftTeam: { pets: [{ monsterId: 110, normalSkillIds: [10772], ultimateSkillId: 10770, emblems: [], featureId: 0 }] }, // 戏法四式 anger=30, 必杀 anger=100
    rightTeam: { pets: [{ monsterId: 6, normalSkillIds: [10023], emblems: [], featureId: 0 }] }, // anger=0/low
  });
  const left = eng.getActivePet(1);
  const leftView = eng.makePetView(left);

  // Initial anger is 20 < 30 -> system:601 init sets enable == 0 (base == 0)
  assert.equal(leftView.skill(10772).enable, 0, '怒气不足时 skill.enable 应为 0');
  const s0 = eng.getViewState();
  const sk0 = s0.teams[0].active.skills.find(s => s.id === 10772);
  assert.equal(sk0.attrs.enable.value, 0);
  assert.equal(sk0.attrs.enable.base, 0);
  const tip0 = buildSkillTipsHtml(sk0);
  assert.ok(tip0.includes('可用：0（0）') && tip0.includes('怒气不足'), '不可用技能 tips 应展示可用 0(0) 与怒气不足');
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

test('布鲁托体重护盾（脂肪护盾/弹性脂肪/体重降低/增重/脂肪燃烧）与全量印记槽位修复验证', () => {
  // 1. 布鲁托（基础体重 98）+ 重量纹章（+10KG = 108）+ 特性重压（体重>=100 增伤 10%）
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 77,
    leftTeam: { pets: [{ monsterId: 17, normalSkillIds: [10095, 10089, 10100, 10098], ultimateSkillId: 10097, emblems: [300006], featureId: 1006 }] },
    rightTeam: { pets: [{ monsterId: 3, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
  });
  const bluto = eng.getActivePet(1);
  const enemy = eng.getActivePet(2);
  const blutoView = eng.makePetView(bluto);
  const enemyView = eng.makePetView(enemy);

  assert.equal(blutoView.weight, 108, '布鲁托 98 + 重量纹章 10 = 108KG');
  assert.equal(eng.inspectSkillAttrs(bluto, 10097).power.value, store.dslConfig.skill(10097).power * 2, '体重 108 > 99 触发体重至上 2 倍威力');

  // 施放体重暴涨（+2层增重，+100KG -> 208KG，上限 2 层）
  eng.submitRoundActions({ type: 'skill', skillId: 10095 }, { type: 'pass' });
  assert.equal(blutoView.buff(3005).count, 2);
  assert.equal(blutoView.buff(3005).maxCount, 2);
  assert.equal(blutoView.weight, 208, '2 层增重后体重应为 208KG');

  // 施放脂肪护盾 -> buff:04000 point = 当前体重 208
  bluto.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10089 }, { type: 'pass' });
  assert.equal(blutoView.hasBuff(4000), true);
  assert.equal(blutoView.buff(4000).point, 208, '脂肪护盾点数应等于当前体重 208');
  assert.equal(blutoView.buff(4000).count, 0, '脂肪护盾不占用 count 槽');
  const fatShieldUi = buildRealBuffData(eng.getViewState().teams[0].active.buffs.find(b => b.id === 4000));
  assert.ok(fatShieldUi.tips.includes('点数：208') && fatShieldUi.tips.includes('抵挡208点伤害') && fatShieldUi.tips.includes('持续到战斗结束'), 'FightUI 应展示脂肪护盾 208 点与永久持续');

  // 吸收伤害 100 后剩余 108，再次施放脂肪护盾应刷新为当前体重 208
  eng.dealHurt(enemy, bluto, 100, 'attack');
  assert.equal(blutoView.buff(4000).point, 108);
  bluto.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10089 }, { type: 'pass' });
  assert.equal(blutoView.buff(4000).point, 208, '再次施放脂肪护盾应刷新回当前体重');
  eng.removeBuff(bluto, 4000);

  // 增重为永久印记（elapse=0, defaultRound=1），3 回合后依然保留 2 层（208KG）；施放弹性脂肪 -> buff:03028 point = 208，仅挡物攻，破盾后获得 50% 体重降低（buff:03029.value = 50）
  assert.equal(blutoView.hasBuff(3005), true, '增重持续到战斗结束，不随回合流逝');
  assert.equal(blutoView.buff(3005).elapse, 0);
  assert.equal(blutoView.weight, 208);
  bluto.anger = 80;
  eng.submitRoundActions({ type: 'skill', skillId: 10100 }, { type: 'pass' });
  assert.equal(blutoView.buff(3028).point, 208, '弹性脂肪点数应为当前体重 208');
  eng.dealHurt(enemy, bluto, 50, 'attack', { category: 2 }); // 特攻不抵挡
  assert.equal(blutoView.buff(3028).point, 208, '弹性脂肪不抵挡特攻伤害');
  eng.dealHurt(enemy, bluto, 220, 'attack', { category: 1 }); // 物攻破盾
  assert.equal(blutoView.hasBuff(3028), false, '弹性脂肪破盾后消失');
  assert.equal(blutoView.hasBuff(3029), true, '弹性脂肪破盾后应触发体重降低');
  assert.equal(blutoView.buff(3029).value, 50, '体重降低应写入 value=50');
  assert.ok(blutoView.weight < 208, '体重降低生效后体重显著下降');
  eng.removeBuff(bluto, 3029);

  // 施放脂肪燃烧 -> 消耗当前仍保留的 2 层增重，获得 2 回合 75 点伤害增加（buff:03016）
  bluto.anger = 80;
  eng.submitRoundActions({ type: 'skill', skillId: 10098 }, { type: 'pass' });
  assert.equal(blutoView.hasBuff(3005), false, '脂肪燃烧应消耗全部增重');
  assert.equal(blutoView.hasBuff(3016), true);
  assert.equal(blutoView.buff(3016).value, 75);
  assert.equal(blutoView.buff(3016).round, 1, '2 层增重转化为 2 回合伤害增加，本回合结束后剩余 1 回合');

  // 2. 音波纹章（emblem:300020）给对手施加音波值时 +5 点
  const eng2 = new BattleEngine({
    configStore: store, compiled, seed: 88,
    leftTeam: { pets: [{ monsterId: 17, normalSkillIds: [10292, 10344, 10187, 10839], emblems: [300020, 300028], featureId: 1053 }] },
    rightTeam: { pets: [{ monsterId: 3, normalSkillIds: [10548, 10673, 10285, 10288], emblems: [], featureId: 0 }] },
  });
  const p1 = eng2.getActivePet(1);
  const p2 = eng2.getActivePet(2);
  const p1v = eng2.makePetView(p1);
  const p2v = eng2.makePetView(p2);

  // 音波环（45点）+ 音波纹章（+5点）= 50 点音波值
  p1.anger = 100; p2.anger = 100;
  eng2.submitRoundActions({ type: 'skill', skillId: 10292 }, { type: 'pass' });
  assert.equal(p2v.buff(3050).point, 50, '音波纹章应使对手获得的音波值 +5 点（45+5=50）');

  // 沙之蛋壳（上限 3）+ 沙之纹章（+1）= 上限 4
  eng2.attachBuff(p1, 3075, { count: 5 });
  assert.equal(p1v.buff(3075).count, 4, '沙之蛋壳上限 3 + 沙之纹章 1 = 4 层');
  assert.equal(p1v.buff(3075).maxCount, 4);

  // 蜂纹上限 3
  eng2.attachBuff(p2, 3279, { count: 5 });
  assert.equal(p2v.buff(3279).count, 3, '蜂纹应限制最多 3 层');

  // 纯标记印记（3046/3125/3129）countMerge=set，不产生伪堆叠角标
  eng2.attachBuff(p1, 3046);
  eng2.attachBuff(p1, 3046);
  assert.equal(p1v.buff(3046).count, 0, '纯标记印记血红印记不产生伪 count');

  // 金针粉末（10344）消耗对手麦迪金针后赋予 -50 点金针粉末
  eng2.attachBuff(p2, 3064, { value: 10 });
  p1.anger = 100;
  eng2.submitRoundActions({ type: 'skill', skillId: 10344 }, { type: 'pass' });
  if (p2v.hasBuff(3027)) {
    assert.equal(p2v.buff(3027).value, -50, '金针粉末应赋予 -50 点降低对手伤害');
  }

  // 反射水盾（5 回合 25% 反弹）& 蓄电（2 回合 70% 电系增伤）
  p1.anger = 100;
  eng2.submitRoundActions({ type: 'skill', skillId: 10187 }, { type: 'pass' });
  assert.equal(p1v.buff(3006).value, 25);
  assert.equal(p1v.buff(3006).round, 4, '反射水盾 5 回合在本回合结束后剩余 4 回合');
  p1.anger = 100;
  eng2.submitRoundActions({ type: 'skill', skillId: 10839 }, { type: 'pass' });
  assert.equal(p1v.buff(3144).value, 70);
  assert.equal(p1v.buff(3144).round, 1, '蓄电 2 回合在本回合结束后剩余 1 回合');

  // feature:1053 自身护盾破除后给对手 50 点流血（p2 带有永久金针粉末 -50% 且 p1 带有永久沙之蛋壳 -20%，需 200 原伤击破 50 点护盾；流血 valueMerge=nlt 不会被较小值覆盖）
  eng2.attachBuff(p1, 4012, { point: 50 });
  eng2.dealHurt(p2, p1, 200, 'attack');
  assert.equal(p2v.hasBuff(1004), true, 'feature:1053 破盾后应施加流血');
  assert.equal(p2v.buff(1004).value, 50, 'feature:1053 施加的流血应为 50 点');
  eng2.attachBuff(p2, 1004, { value: 30 });
  assert.equal(p2v.buff(1004).value, 50, '流血 valueMerge=nlt 不会被较小流血值覆盖');

  // 冰凝之气（10548 -> count=1，上限 3 层）FightUI tip 正确把 y 替换为 count
  p2.anger = 100;
  eng2.submitRoundActions({ type: 'pass' }, { type: 'skill', skillId: 10548 });
  assert.equal(p1v.buff(3091).count, 1, '冰凝之气单次施加应写入 count=1');
  assert.equal(p1v.buff(3091).maxCount, 3, '冰凝之气上限应为 3');
  const iceGasUi = buildRealBuffData(eng2.getViewState().teams[0].active.buffs.find(b => b.id === 3091));
  assert.ok(iceGasUi.tips.includes('剩余1次'), '冰凝之气提示中 y 应替换为 count=1');

  // 寒冷之触（10673）先手施加 -100 点心灵制约，阻止对手怒气增长
  eng2.attachBuff(p1, 3059, { value: -100, round: 3 });
  const angerBefore = p1.anger;
  eng2.changePetState(p1, 'anger', 'add', 20);
  assert.equal(p1.anger, angerBefore, '心灵制约 value=-100 时怒气增加量应被压制为 0');

  // 星之辉（3048）读取 value 槽而非 count 槽（测试 10288 触发率提升 100% 必触发）
  eng2.attachBuff(p2, 3048, { value: 100, round: 3 });
  assert.equal(p2v.buff(3048).count, 0);
  assert.equal(p2v.buff(3048).value, 100);
});

test('onRoundEnd 执行顺序：烧伤等时限印记先结算完再由 system:112 流逝回合', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260101,
    leftTeam: { pets: [{ monsterId: 3, level: 100, normalSkillIds: [10009], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const left = eng.getActivePet(1);
  const leftView = eng.makePetView(left);

  // 1. 3 回合烧伤：必须在第 1、2、3 回合全部各跳一次伤害，第 3 回合跳完后才消失
  eng.attachBuff(left, 1001, { round: 3 });
  const expectedTick = Math.floor(left.mhp / 8);

  for (let r = 1; r <= 3; r += 1) {
    const hpBefore = left.hp;
    eng.submitRoundActions({ type: 'pass' }, { type: 'pass' });
    assert.equal(left.hp, hpBefore - expectedTick, `3 回合烧伤在第 ${r} 回合结束应正常造成 ${expectedTick} 点伤害`);
    if (r < 3) {
      assert.equal(leftView.hasBuff(1001), true, `第 ${r} 回合结束烧伤尚未耗尽`);
      assert.equal(leftView.buff(1001).round, 3 - r);
    } else {
      assert.equal(leftView.hasBuff(1001), false, '第 3 回合伤害结算完毕后烧伤才应消失');
    }
  }
  const burnDmgLogs = eng.logs.filter(l => l.kind === 'damage' && l.text.includes('烧伤'));
  const burnEndIdx = eng.logs.findIndex(l => l.kind === 'buff' && l.text.includes('烧伤') && l.text.includes('消失'));
  const lastBurnDmgIdx = eng.logs.findLastIndex(l => l.kind === 'damage' && l.text.includes('烧伤'));
  assert.equal(burnDmgLogs.length, 3, '3 回合烧伤应共触发 3 次印记伤害');
  assert.ok(lastBurnDmgIdx < burnEndIdx, '第 3 次烧伤伤害日志必须早于烧伤消失日志');

  // 2. 1 回合流血：当回合结束仍应先跳 1 次伤害再消失
  const hpBeforeBleed = left.hp;
  eng.attachBuff(left, 1004, { value: 45, round: 1 });
  eng.submitRoundActions({ type: 'pass' }, { type: 'pass' });
  assert.equal(left.hp, hpBeforeBleed - 45, '1 回合流血必须在消失前先造成 45 点伤害');
  assert.equal(leftView.hasBuff(1004), false, '1 回合流血结算完后应消失');

  // 3. 2v1 场景中精灵在 onRoundEnd 被烧伤致死后，不应继续执行后续的 onRoundEnd 恢复印记
  const eng2 = new BattleEngine({
    configStore: store, compiled, seed: 42,
    leftTeam: { pets: [{ monsterId: 3, level: 100, normalSkillIds: [10009], emblems: [], featureId: 0 }, { monsterId: 9, level: 100, normalSkillIds: [10035], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const p1 = eng2.getActivePet(1);
  p1.hp = 10;
  eng2.attachBuff(p1, 1001, { round: 1 });
  eng2.attachBuff(p1, 3018, { value: 100, round: 3 }); // 恢复
  eng2.submitRoundActions({ type: 'pass' }, { type: 'pass' });
  assert.equal(p1.alive, 0, '残血被烧伤击杀后应阵亡');
  assert.ok(p1.hp <= 0, '阵亡后不应再触发后续的 onRoundEnd 恢复印记回血');
  assert.ok(!eng2.logs.some(l => l.kind === 'state' && l.text.includes('体力') && l.text.includes('恢复')), '阵亡后不应出现恢复印记的回血日志');
  assert.equal(eng2.phase, 'waiting_faint_switch');
});

test('Lazy 结算生命周期：回合级（priority/anger）跨回合清空，轮次级（power）跨轮次清空且不泄漏', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 7,
    leftTeam: { pets: [{ monsterId: 3, level: 100, normalSkillIds: [10011, 10774], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, mhp: 5000, hp: 5000, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);

  // 第 1 回合：右方有 2 层弱点记号，左方使用飞流瀑布（onSkillAttr power lazy 清空弱点记号 +100 威力）
  eng.attachBuff(right, 3000, { count: 2 });
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10011 }, { type: 'pass' });
  assert.equal(eng.attrPipeline.settledLazy.size, 0, '回合结束后 settledLazy 必须完全清空');
  assert.equal(eng.arena.round, 2);

  // 第 2 回合开始：弱点记号已被消耗，飞流瀑布必须恢复基础威力且 preview 判定未触发（无残留 +100，无虚假 ?）
  const r2Skill = eng.getViewState().teams[0].active.skills.find(s => s.id === 10011);
  assert.equal(r2Skill.attrs.power.value, r2Skill.attrs.power.base, '第 2 回合飞流瀑布不应残留第 1 回合的 lazy 威力加成');
  assert.equal(r2Skill.attrs.power.hasPendingLazy, false, '弱点记号为 0 时 preview 返回 ok:false，不展示虚假 ?');
  assert.ok(r2Skill.attrs.power.modifiers.every(m => !m.isLazy || !m.settled), '第 2 回合所有 lazy 修饰都应回到未结算态');

  // 第 2 回合使用戏法零式（回合级 priority lazy），进入第 3 回合后 priority 也应回到未结算概率预测态
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10774 }, { type: 'pass' });
  assert.equal(eng.arena.round, 3);
  assert.equal(eng.attrPipeline.settledLazy.size, 0, '回合级 priority lazy 在回合结束后必须清空');
  const r3Trick = eng.getViewState().teams[0].active.skills.find(s => s.id === 10774);
  assert.equal(r3Trick.attrs.priority.minValue, 0);
  assert.equal(r3Trick.attrs.priority.maxValue, 1);
  assert.equal(r3Trick.attrs.priority.hasPendingLazy, false);
  assert.equal(r3Trick.attrs.priority.modifiers[0].chance, 25);

  // 显式验证 turn 级 lazy 在 clearTurnLazy 后立即失效
  eng.attachBuff(right, 3000, { count: 1 });
  const settledPower = eng.attrPipeline.settleSkillAttr(left, 10011, 'power');
  assert.equal(settledPower.value, settledPower.base + 50);
  eng.attrPipeline.clearTurnLazy();
  const afterClear = eng.inspectSkillAttrs(left, 10011);
  assert.equal(afterClear.power.value, afterClear.power.base, 'clearTurnLazy 后 turn 级 lazy 结果应立即失效');
});

test('FightUI 帧合并：整个 skillDefault 统一合并为单帧 move（含印记/怒气/hpChanges），回合无冗余空同步帧', () => {
  // 1. 常规双方出招（火海挂烧伤 + 水流护体）-> move(火海) -> move(水流护体) -> extraHp(烧伤) -> roundStart，共 4 帧
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260101, recordTimeline: true,
    leftTeam: { pets: [{ monsterId: 3, level: 100, character: 9, ev: { hp: 255, spk: 255 }, normalSkillIds: [10009, 10036, 10566] }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, character: 19, ev: { atk: 255, spd: 255 }, normalSkillIds: [10026, 10028, 10027] }] },
  });
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 10009 }, { type: 'skill', skillId: 10026 });
  const tl1 = eng.drainTimeline();
  assert.deepEqual(tl1.map(e => e.type), ['move', 'move', 'extraHp', 'stateSync'], '带 1 次烧伤的回合应为 move -> move -> extraHp -> roundStart 共 4 帧');
  assert.equal(tl1[0].skillName, '火海');
  assert.ok(tl1[0].state.teams[0].active.buffs.some(b => b.id === 1001), '火海 move 帧状态应已包含命后施加的烧伤印记');
  assert.equal(tl1[0].state.teams[1].active.anger, 20, '火海 move 帧状态应已包含命中奖励 +15 怒气（20-15+15=20）');
  assert.equal(tl1[1].skillName, '水流护体');
  assert.equal(tl1[1].state.teams[0].active.stages.def, 1, '水流护体 move 帧状态应已包含物防 +1');
  assert.equal(tl1[3].reason, 'roundStart');

  // 2. 嗜血（非伤害自损体力 + 怒气）+ 治愈（回血）：均合并进各自 move 帧，不提前/拆出 extraHp 帧
  const leftPet = eng.getActivePet(1);
  const rightPet = eng.getActivePet(2);
  eng.removeBuff(leftPet, 1001); // 清除烧伤以验证无额外伤害回合仅 3 帧
  leftPet.hp = 300;
  leftPet.anger = 100;
  rightPet.anger = 100;
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 10036 }, { type: 'skill', skillId: 10028 });
  const tl2 = eng.drainTimeline();
  assert.deepEqual(tl2.map(e => e.type), ['move', 'move', 'stateSync'], '无回合末掉血时整回合应精简为 3 帧（move -> move -> roundStart）');
  const frames2 = timelineToFrames(tl2, store);
  assert.equal(frames2[0].move.skill, '嗜血');
  assert.equal(frames2[0].hpChanges, undefined, '嗜血直接减少体力不产生 hpChanges 扣减飘字');
  assert.ok(frames2[0].data.right.pets[0].hp < rightPet.mhp, '嗜血 move 帧内已同步更新扣除后的体力');
  assert.equal(frames2[1].move.skill, '治愈');
  assert.ok(frames2[1].hpChanges?.some(c => c.side === 1 && c.kind === 'Heal' && c.change > 0), '治愈 move 帧应通过 hpChanges(Heal) 同步飘绿字回血');

  // 3. 附加固伤（小猪别动队）+ 弹伤护盾（反射水盾）：主攻击 + 附加固伤 + 弹伤全并在同一帧 move（via hpChanges）
  leftPet.anger = 100;
  eng.attachBuff(rightPet, 3006, { value: 25, round: 3 }); // 反射水盾（反弹 25% 伤害）
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 10566 }, { type: 'pass' });
  const tl3 = eng.drainTimeline();
  assert.deepEqual(tl3.map(e => e.type), ['move', 'stateSync'], '附加固伤与反伤应并入同一 move 帧，不拆出独立 extraHp 帧');
  const frames3 = timelineToFrames(tl3, store);
  assert.equal(frames3[0].move.skill, '小猪别动队');
  assert.ok(frames3[0].hpChanges?.some(c => c.side === 2 && c.kind === 'Damage' && c.change >= 30), '小猪别动队附加固伤应并入 move.hpChanges（敌方 Damage）');
  assert.ok(frames3[0].hpChanges?.some(c => c.side === 1 && c.kind === 'Damage' && c.change > 0), '反射水盾弹伤应并入 move.hpChanges（攻方 Damage）');
});

test('伤害穿透矩阵：印记/真实/自损跳过抵挡·吸收·护盾，反弹与真实/自损跳过通用增伤·平分·免疫', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 101,
    leftTeam: { pets: [{ monsterId: 3, level: 100, normalSkillIds: [10009], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);
  const leftView = eng.makePetView(left);

  // 1. 印记伤害（烧伤/流血）穿透护盾（水纹屏障 4002）、吸收（吸收草 3026）、抵挡（寒冰甲 4005）与平分（迷惑 3003），不消耗护盾点数
  eng.attachBuff(left, 4002, { point: 100 }); // 水纹屏障 100 点
  eng.attachBuff(left, 3026, { round: 3 });   // 吸收草
  eng.attachBuff(left, 4005, { value: 200 }); // 寒冰甲（抵挡 < N 点，这里默认配置参数）
  eng.attachBuff(right, 3003, { round: 3 });  // 迷惑（平分）
  eng.attachBuff(right, 3226, { round: 3 });  // 虫之领域（ch=any +20）
  const hp0 = left.hp;
  const lostBuff = eng.dealHurt(right, left, 50, 'buff');
  assert.equal(lostBuff, 50, '印记伤害应穿透护盾/吸收/抵挡且不受虫之领域通用增伤与迷惑平分影响');
  assert.equal(left.hp, hp0 - 50);
  assert.equal(leftView.buff(4002).point, 100, '印记伤害不得扣减护盾点数');

  // 印记伤害仍受机制免疫（逃避 00012）与锁血（不死 03017）影响
  eng.attachBuff(left, 12, { round: 2 }); // 逃避
  assert.equal(eng.dealHurt(right, left, 50, 'buff'), 0, '印记伤害仍受逃避免疫影响');
  eng.removeBuff(left, 12);

  // 2. 真实伤害（pure）与自损（recoil）穿透逃避免疫、护盾、吸收、抵挡、通用增伤与平分，但仍受锁血（不死 03017）保护
  eng.attachBuff(left, 12, { round: 2 }); // 逃避
  const hpBeforePure = left.hp;
  assert.equal(eng.dealHurt(right, left, 40, 'pure'), 40, '真实伤害应穿透逃避/护盾/吸收/抵挡且不吃虫之领域');
  assert.equal(left.hp, hpBeforePure - 40);
  assert.equal(leftView.buff(4002).point, 100, '真实伤害不得扣减护盾点数');

  const hpBeforeRecoil = left.hp;
  assert.equal(eng.dealHurt(left, left, 30, 'recoil'), 30, '自损伤害应穿透逃避/护盾/吸收/抵挡');
  assert.equal(left.hp, hpBeforeRecoil - 30);
  assert.equal(leftView.buff(4002).point, 100, '自损伤害不得扣减护盾点数');

  // 锁血（不死 03017）对真实/印记/自损仍然生效
  eng.attachBuff(left, 3017, { round: 2 });
  eng.dealHurt(right, left, 9999, 'pure');
  assert.equal(left.hp, 1, '锁血（不死）对真实伤害仍应保留 1 点体力');
  eng.removeBuff(left, 3017);
  eng.removeBuff(left, 3026);
  eng.removeBuff(left, 4005);

  // 3. 反弹伤害（reflect）跳过逃避免疫/通用增伤/平分，但仍可被护盾抵挡
  left.hp = 300;
  const lostReflect = eng.dealHurt(right, left, 60, 'reflect', { reflected: 1 });
  assert.equal(lostReflect, 0, '反弹伤害跳过逃避与虫之领域，但仍会被 100 点护盾完全抵挡');
  assert.equal(leftView.buff(4002).point, 40, '100 点护盾抵挡 60 点反弹伤害后应剩余 40 点');
});

test('进化链前向可学技能（evolveFrom）与菲亚斯「回忆重现」完整结算、客户端展示与日志', () => {
  // 1. 进化链与前向技能继承
  assert.deepEqual(store.getEvolutionChain(3).map(m => m.id), [3, 2, 1], '迪兰特进化链应为 3 -> 2 -> 1');
  const fiyasSkills = store.getLearnableSkillIds(157);
  assert.ok(fiyasSkills.includes(11011) && fiyasSkills.includes(11013), '菲亚斯应包含自身技能月华舞与回忆重现');
  assert.ok(fiyasSkills.includes(11003) && fiyasSkills.includes(11005), '菲亚斯应继承前向进化菲亚的技能翔羽切与沉默');
  assert.equal(store.getLearnableSkillOrigins(157).get(11003)?.id, 156);
  assert.ok(store.getLearnableSkillIds(92).includes(store.dslConfig.monster(91).moveIds[0]), '风伊特应继承伊特的前向技能');

  // 2. 菲亚斯：第 1 回合月华舞 -> 第 2 回合回忆重现（重现月华舞：只扣 10 怒气，按月华舞 95 威特殊结算并触发第 2 次特防+1）
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 42, recordTimeline: true,
    leftTeam: { pets: [{ monsterId: 157, level: 100, normalSkillIds: [11011, 11013, 11003, 11007], ultimateSkillId: 11012, emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, mhp: 5000, hp: 5000, normalSkillIds: [10027], emblems: [], featureId: 0 }] },
  });
  const fiyas = eng.getActivePet(1);
  const enemy = eng.getActivePet(2);

  // R1: 月华舞（第 1 次使用，不触发特防+1）
  fiyas.anger = 20;
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 11011 }, { type: 'pass' });
  assert.equal(fiyas.spfStage, 0, '第 1 次使用月华舞不应触发使用2次特防+1');
  const r1Dmg = 5000 - enemy.hp;
  assert.ok(r1Dmg >= 60, '月华舞应造成正常 95 威力特攻伤害');

  // R2: 回忆重现（仅 15 怒气也能放，只扣回忆重现的 10 怒气，实际按月华舞结算，触发第 2 次使用特防+1）
  fiyas.anger = 15;
  const hpBeforeR2 = enemy.hp;
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 11013 }, { type: 'pass' });
  const tl2 = eng.drainTimeline();
  const frames2 = timelineToFrames(tl2, store);
  assert.equal(frames2[0].move.skill, '月华舞', 'FightUI move 帧展示技能名应为月华舞');
  assert.equal(frames2[0].move.category, '特殊', 'FightUI move 帧展示类别应为月华舞的特殊');
  assert.deepEqual(frames2[0].angerPayment, { side: 1, before: 15, after: 5 }, '回忆重现应仅扣除自身 10 点怒气');
  assert.ok(hpBeforeR2 - enemy.hp >= 60, '回忆重现应按月华舞 95 威力造成伤害，而非 10 威力物攻');
  assert.equal(fiyas.spfStage, 1, '回忆重现执行月华舞应正确计入第 2 次使用并触发特防+1');
  assert.equal(eng.arena.turnRecords[1].skill, 11011, 'turnRecord.skill 应记录实际执行的月华舞 ID，保证周期计数准确');
  assert.equal(eng.arena.turnRecords[1].selectedSkill, 11013, 'turnRecord.selectedSkill 应保留原本选择的回忆重现 ID');
  const r2Logs = eng.logs.filter(l => l.round === 2).map(l => l.text);
  assert.ok(r2Logs.some(t => t.includes('月华舞（回忆重现）') && t.includes('命中')), '命中日志应写明 月华舞（回忆重现）');
  assert.ok(r2Logs.some(t => t.includes('受到攻击伤害') && t.includes('（月华舞（回忆重现））')), '伤害日志应写明 月华舞（回忆重现）');
  assert.ok(r2Logs.some(t => t.includes('特防 0→1（add 1，月华舞（回忆重现））')), '效果日志应写明 月华舞（回忆重现）');

  // R3: 连续再次使用回忆重现 -> 上一回合原选技能为回忆重现，应直接执行回忆重现（10 威物攻），不再重复月华舞
  fiyas.anger = 15;
  const hpBeforeR3 = enemy.hp;
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 11013 }, { type: 'pass' });
  const frames3 = timelineToFrames(eng.drainTimeline(), store);
  assert.equal(frames3[0].move.skill, '回忆重现', '连续使用回忆重现时 FightUI 应展示回忆重现本身而非月华舞');
  assert.equal(frames3[0].move.category, '物理', '连续使用回忆重现应按回忆重现的物理类别结算');
  assert.ok(hpBeforeR3 - enemy.hp < 50, '连续使用回忆重现应按 10 威力物攻结算，而非 95 威力月华舞');
  assert.equal(fiyas.spfStage, 1, '连续使用回忆重现不应触发月华舞特防+1');
  assert.equal(eng.arena.turnRecords[2].skill, 11013);
  assert.equal(eng.arena.turnRecords[2].selectedSkill, 11013);

  // R4: 月华舞（第 3 次使用，不触发） -> R5: 回忆重现（第 4 次使用，特防 1->2）
  fiyas.anger = 30;
  eng.submitRoundActions({ type: 'skill', skillId: 11011 }, { type: 'pass' });
  assert.equal(fiyas.spfStage, 1, '第 3 次月华舞不应触发特防+1');
  fiyas.anger = 15;
  eng.submitRoundActions({ type: 'skill', skillId: 11013 }, { type: 'pass' });
  assert.equal(fiyas.spfStage, 2, '第 4 次（回忆重现月华舞）应触发特防 1→2');

  // R6: 闪空翔烈破（必杀 100 怒） -> R7: 仅 15 怒气使用回忆重现，应以必杀技再次释放闪空翔烈破
  fiyas.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 11012 }, { type: 'pass' });
  fiyas.anger = 15;
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 11013 }, { type: 'pass' });
  const frames7 = timelineToFrames(eng.drainTimeline(), store);
  assert.equal(frames7[0].move.skill, '闪空翔烈破', '回忆重现必杀技时 FightUI 应展示闪空翔烈破');
  assert.equal(frames7[0].move.category, '必杀', '回忆重现必杀技时 FightUI 类别应为必杀');
  assert.deepEqual(frames7[0].angerPayment, { side: 1, before: 15, after: 5 }, '回忆重现必杀技也仅耗自身 10 怒气');
});

test('换场动画帧：左右主动/阵亡换场均输出单帧 change（smooth=2）且无冗余 sleep', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 77, recordTimeline: true,
    leftTeam: {
      pets: [
        { monsterId: 3, level: 100, normalSkillIds: [10005], emblems: [], featureId: 0 },
        { monsterId: 9, level: 100, normalSkillIds: [10045], emblems: [], featureId: 0 },
      ],
    },
    rightTeam: {
      pets: [
        { monsterId: 6, level: 100, normalSkillIds: [10027], emblems: [], featureId: 0 },
        { monsterId: 24, level: 100, normalSkillIds: [10113], emblems: [], featureId: 0 },
      ],
    },
  });

  const leftBenchPid = eng.pets.find(p => p.team === 1 && p.position === 0).pid;
  const rightBenchPid = eng.pets.find(p => p.team === 2 && p.position === 0).pid;

  // 1. 左方主动换场 + 右方出招
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'switch', toPid: leftBenchPid }, { type: 'skill', skillId: 10027 });
  const framesL = timelineToFrames(eng.drainTimeline(), store);
  assert.deepEqual(framesL[0].change, { left: 1, right: 0 });
  assert.equal(framesL[0].smooth, 2, '换场帧应使用 smooth=2 直接切到新精灵血条/怒气');
  assert.equal(framesL[1].move?.side, 2);

  // 2. 左方出招 + 右方主动换场（FightPlayer.PetLayer.replacePet 自身等待右侧退场与 PRESENT 播完）
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 10045 }, { type: 'switch', toPid: rightBenchPid });
  const framesR = timelineToFrames(eng.drainTimeline(), store);
  assert.deepEqual(framesR[0].change, { left: 0, right: 1 });
  assert.equal(framesR[0].smooth, 2);
  assert.equal(framesR[1].move?.side, 1);

  // 3. 双方同时主动换场：左换 -> 右换 -> roundStart
  const leftFirstPid = eng.pets.find(p => p.team === 1 && p.position === 0).pid;
  const rightFirstPid = eng.pets.find(p => p.team === 2 && p.position === 0).pid;
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'switch', toPid: leftFirstPid }, { type: 'switch', toPid: rightFirstPid });
  const framesBoth = timelineToFrames(eng.drainTimeline(), store);
  assert.deepEqual(framesBoth[0].change, { left: 1, right: 0 });
  assert.deepEqual(framesBoth[1].change, { left: 0, right: 1 });
  assert.ok(!framesBoth[2].change && !framesBoth[2].move && !framesBoth[2].sleep, '末尾为 roundStart 同步帧');

  // 4. 右方阵亡补位：右换 -> roundStart
  const leftActive = eng.getActivePet(1);
  const rightActive = eng.getActivePet(2);
  eng.debugSetAnger(leftActive.pid, 50);
  eng.debugSetHp(rightActive.pid, 1);
  eng.drainTimeline();
  eng.submitRoundActions({ type: 'skill', skillId: 10005 }, { type: 'pass' });
  assert.equal(eng.phase, 'waiting_faint_switch');
  assert.deepEqual(eng.pendingFaintTeams, [2]);
  eng.drainTimeline();
  eng.submitFaintSwitch(2, rightBenchPid);
  const framesFaintR = timelineToFrames(eng.drainTimeline(), store);
  assert.deepEqual(framesFaintR[0].change, { left: 0, right: 1 });
  assert.equal(framesFaintR[0].smooth, 2);
  assert.ok(framesFaintR[1]?.data && !framesFaintR[1].change, '换场后进入下一回合同步帧');
});

test('system:402 换场清除异常与不良状态，以及 78 个官方特性名称与 emoji 完整性', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 88, recordTimeline: true,
    leftTeam: {
      pets: [
        { monsterId: 3, level: 100, normalSkillIds: [10005], emblems: [], featureId: 1001 },
        { monsterId: 9, level: 100, normalSkillIds: [10045], emblems: [], featureId: 1003 },
      ],
    },
    rightTeam: {
      pets: [{ monsterId: 6, level: 100, normalSkillIds: [10027], emblems: [], featureId: 1002 }],
    },
  });
  const firstLeft = eng.getActivePet(1);
  const benchLeft = eng.pets.find(p => p.team === 1 && p.position === 0);

  // 给离场精灵附加异常状态（麻痹 4）、不良状态（烧伤 1001、中毒 1003）及普通印记（弱点记号 3000）
  eng.attachBuff(firstLeft, 4, { round: 3 });
  eng.attachBuff(firstLeft, 1001, { round: 3 });
  eng.attachBuff(firstLeft, 1003, { round: 3 });
  eng.attachBuff(firstLeft, 3000, { count: 2 });
  assert.ok(firstLeft.buffs.some(b => b.id === 4));
  assert.ok(firstLeft.buffs.some(b => b.id === 1001));
  assert.ok(firstLeft.buffs.some(b => b.id === 1003));
  assert.ok(firstLeft.buffs.some(b => b.id === 3000));

  eng.submitRoundActions({ type: 'switch', toPid: benchLeft.pid }, { type: 'pass' });
  assert.ok(!firstLeft.buffs.some(b => b.id === 4), '换场离场后异常状态（麻痹）应被移除');
  assert.ok(!firstLeft.buffs.some(b => b.id === 1001), '换场离场后不良状态（烧伤）应被移除');
  assert.ok(!firstLeft.buffs.some(b => b.id === 1003), '换场离场后不良状态（中毒）应被移除');
  assert.ok(firstLeft.buffs.some(b => b.id === 3000), '普通印记（弱点记号）不受异常/不良换场清除影响');

  // 全部官方特性名称完整无占位符（含约瑟王 feature:1355、凯伊 feature:92999），feature:1001 恢复 💠
  assert.ok(store.features.length >= 582);
  for (const f of store.features) {
    assert.ok(f.name && !f.name.includes('??') && !/^特性\s*\d+$/.test(f.name), `特性 ${f.id} 名称应为正式名称，实际为 ${f.name}`);
  }
  assert.equal(store.featuresById.get(1001)?.name, '终结');
  assert.ok(store.featuresById.get(1001)?.tips.includes('【💠】'), 'feature:1001 描述应恢复 💠 符号');
  assert.equal(store.featuresById.get(1023)?.name, '连攻');
  assert.equal(store.featuresById.get(1049)?.name, '破地');
  assert.equal(store.featuresById.get(1051)?.name, '异能');
  assert.equal(store.featuresById.get(1078)?.name, '飞翔');
});

test('changeAttr preview：确定性预测（飞流瀑布/护盾/斗战之魂）、区间预测（种子爆弹/小猪别动队）与实战 lazy 隔离', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 2026,
    leftTeam: {
      pets: [{
        monsterId: 3,
        level: 100,
        normalSkillIds: [10011, 10035, 10566, 11432],
        emblems: [],
        featureId: 0,
      }],
    },
    rightTeam: {
      pets: [{
        monsterId: 6,
        level: 100,
        mhp: 2000,
        hp: 2000,
        normalSkillIds: [10026],
        emblems: [],
        featureId: 0,
      }],
    },
  });
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);
  left.anger = 50;

  // 1. 飞流瀑布：对手 0 层弱点记号 -> 隐藏预测行、无 ?
  let state = eng.getViewState();
  let waterfall = state.teams[0].active.skills.find(s => s.id === 10011);
  assert.equal(waterfall.attrs.power.value, 100);
  assert.equal(waterfall.attrs.power.hasPendingLazy, false);
  assert.equal(waterfall.damagePreview.attack.hasAttrLazy, false);
  assert.equal(waterfall.damagePreview.attack.hasDamageLazy, false);
  const dmg0 = waterfall.damagePreview.attack.max;
  const tips0 = buildSkillTipsHtml(waterfall);
  assert.ok(!tips0.includes('威力：'), '0 层弱点记号时不展示冗余威力明细');
  assert.ok(!tips0.includes('？'), '无不可预测 lazy 时不展示问号');

  // 2. 给对手挂 2 层弱点记号 -> 飞流瀑布预测威力 200，橙色 add：~100，预估伤害同步提高，且不消耗印记
  eng.attachBuff(right, 3000, { count: 2 });
  state = eng.getViewState();
  waterfall = state.teams[0].active.skills.find(s => s.id === 10011);
  assert.equal(waterfall.attrs.power.value, 200);
  assert.equal(waterfall.attrs.power.hasPendingLazy, false);
  assert.equal(waterfall.damagePreview.attack.hasAttrLazy, false);
  assert.ok(waterfall.damagePreview.attack.max > dmg0 * 1.5, '预估伤害应按预测威力 200 计算');
  assert.equal(right.buffs.find(b => b.id === 3000)?.count, 2, 'preview 绝不消耗弱点记号');
  const tips2 = buildSkillTipsHtml(waterfall);
  assert.ok(tips2.includes('威力：200（100）'), `应展示预测威力 200，实际: ${tips2}`);
  assert.ok(tips2.includes("<font color='#FFB347'>add：~100</font>"), `应以橙色展示 add：~100，实际: ${tips2}`);
  assert.ok(!tips2.includes('？'), '可预测时伤害行不应带问号');

  // 3. 区间预测：种子爆弹（连击 2~3）与小猪别动队（固定伤害 30~70）
  const seedBomb = state.teams[0].active.skills.find(s => s.id === 10035);
  assert.equal(seedBomb.attrs.combo.minValue, 2);
  assert.equal(seedBomb.attrs.combo.maxValue, 3);
  assert.equal(seedBomb.attrs.combo.hasPendingLazy, false);
  assert.equal(seedBomb.damagePreview.attack.hasAttrLazy, false);
  assert.ok(seedBomb.damagePreview.attack.max > seedBomb.damagePreview.attack.min * 1.5, '连击 2~3 区间应展开到伤害上下界');
  const seedTips = buildSkillTipsHtml(seedBomb);
  assert.ok(seedTips.includes('连击：2 ~ 3（1）'), `应展示连击区间，实际: ${seedTips}`);
  assert.ok(seedTips.includes("<font color='#FFB347'>set：~2~3</font>"), `应展示橙色 set：~2~3，实际: ${seedTips}`);
  assert.ok(!seedTips.includes('？'), '区间预测完成时不应带问号');

  const pigTeam = state.teams[0].active.skills.find(s => s.id === 10566);
  assert.equal(pigTeam.damagePreview.bonuses.length, 1);
  assert.equal(pigTeam.damagePreview.bonuses[0].min, 30);
  assert.equal(pigTeam.damagePreview.bonuses[0].max, 70);
  assert.equal(pigTeam.damagePreview.bonuses[0].hasPendingLazy, false);
  const pigTips = buildSkillTipsHtml(pigTeam);
  assert.ok(pigTips.includes('附加固定伤害：30 ~ 70'), `应展示固伤区间，实际: ${pigTips}`);
  assert.ok(pigTips.includes("<font color='#FFB347'>add：~30~70</font>"), `应展示橙色 add：~30~70，实际: ${pigTips}`);
  assert.ok(!pigTips.includes('？'));

  // 4. 斗战之魂（消耗剩余怒气附加固伤）：当前怒气 50 - 技能消耗 20 = 预测附加 30 固伤，不扣怒气
  const battleSoul = state.teams[0].active.skills.find(s => s.id === 11432);
  assert.equal(battleSoul.damagePreview.bonuses.length, 1);
  assert.equal(battleSoul.damagePreview.bonuses[0].min, 30);
  assert.equal(battleSoul.damagePreview.bonuses[0].max, 30);
  assert.equal(battleSoul.damagePreview.bonuses[0].hasPendingLazy, false);
  assert.equal(left.anger, 50, 'preview 绝不扣减自身怒气');

  // 5. 对手挂脂肪护盾 80 点：攻击伤害与附加固伤预览同步扣减护盾，且不消耗护盾点数
  const dmgBeforeShield = waterfall.damagePreview.attack.max;
  eng.attachBuff(right, 4000, { point: 80 });
  state = eng.getViewState();
  waterfall = state.teams[0].active.skills.find(s => s.id === 10011);
  assert.equal(waterfall.damagePreview.attack.max, Math.max(dmgBeforeShield - 80, 0), '护盾 preview 应直接从预估伤害扣除 80');
  assert.equal(waterfall.damagePreview.attack.hasDamageLazy, false);
  assert.equal(right.buffs.find(b => b.id === 4000)?.point, 80, '护盾 preview 绝不消耗 buff.point');
  const shieldTips = buildSkillTipsHtml(waterfall);
  assert.ok(shieldTips.includes("<font color='#FFB347'>sub：~80</font>"), `应展示橙色护盾扣减 sub：~80，实际: ${shieldTips}`);

  // 6. 对手挂吸收草（final ~0）：伤害预览归 0 且无问号
  eng.attachBuff(right, 3026, { round: 2 });
  state = eng.getViewState();
  waterfall = state.teams[0].active.skills.find(s => s.id === 10011);
  assert.equal(waterfall.damagePreview.attack.min, 0);
  assert.equal(waterfall.damagePreview.attack.max, 0);
  assert.equal(waterfall.damagePreview.attack.hasDamageLazy, false);
  eng.removeBuff(right, 3026);
  eng.removeBuff(right, 4000);

  // 7. 实战结算必须仍走 lazy（消耗弱点记号并真正享受 +100 威力）
  eng.submitRoundActions({ type: 'skill', skillId: 10011 }, { type: 'pass' });
  assert.equal(right.buffs.find(b => b.id === 3000)?.count ?? 0, 0, '实战执行必须走 lazy 消耗掉对手弱点记号');
  assert.ok(eng.logs.some(l => l.kind === 'lazy' && l.text.includes('飞流瀑布') && l.text.includes('add 100')));
});

test('changeAttr preview chance（概率触发角标、动态叠加至 100% 确定态、无 preview 仍回退 ?）', () => {
  // 1. 概率词条：雷神天明闪 (11189, 10% +300%), 流星拳 (10277, 50% + buff:03048 + emblem:300019), 空间束缚 (13370, 50% 怒气=0), 戏法零式 (10774, 25% 先制+1)
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 101,
    leftTeam: {
      pets: [{
        monsterId: 3, level: 100,
        normalSkillIds: [11189, 10277, 13370, 10774],
        emblems: [300019], featureId: 0,
      }],
    },
    rightTeam: {
      pets: [{ monsterId: 6, level: 100, mhp: 3000, hp: 3000, normalSkillIds: [10026], emblems: [], featureId: 0 }],
    },
  });
  const left = eng.getActivePet(1);
  let state = eng.getViewState();

  const thunder = state.teams[0].active.skills.find(s => s.id === 11189);
  assert.equal(thunder.damagePreview.attack.hasDamageLazy, false);
  assert.ok(thunder.damagePreview.attack.max > thunder.damagePreview.attack.min * 3, '10% +300% 应展开到预估伤害上限');
  const thunderTips = buildSkillTipsHtml(thunder);
  assert.ok(thunderTips.includes("<font color='#FFB347'>addPct：~300%（10%）</font>"), `tips=${thunderTips}`);
  assert.ok(!thunderTips.includes('？'));

  const meteor = state.teams[0].active.skills.find(s => s.id === 10277);
  assert.equal(meteor.attrs.combo.minValue, 1);
  assert.equal(meteor.attrs.combo.maxValue, 2);
  assert.equal(meteor.attrs.combo.modifiers[0].chance, 55, '50% 基础 + 5% 纹章 = 55%');
  const meteorTips1 = buildSkillTipsHtml(meteor);
  assert.ok(meteorTips1.includes('连击：1 ~ 2（1）'), `tips=${meteorTips1}`);
  assert.ok(meteorTips1.includes("<font color='#FFB347'>set：~2（55%）</font>"), `tips=${meteorTips1}`);

  // 叠加 buff:03048 value=45 -> 总概率 100%，自动收成确定值 2 连击且不带概率角标
  eng.attachBuff(left, 3048, { value: 45, round: 3 });
  state = eng.getViewState();
  const meteor100 = state.teams[0].active.skills.find(s => s.id === 10277);
  assert.equal(meteor100.attrs.combo.value, 2);
  assert.equal(meteor100.attrs.combo.minValue, undefined);
  assert.equal(meteor100.attrs.combo.modifiers[0].chance, undefined);
  const meteorTips100 = buildSkillTipsHtml(meteor100);
  assert.ok(meteorTips100.includes('连击：2（1）'), `tips=${meteorTips100}`);
  assert.ok(meteorTips100.includes("<font color='#FFB347'>set：~2</font>"), `tips=${meteorTips100}`);

  const spaceBind = state.teams[0].active.skills.find(s => s.id === 13370);
  assert.equal(spaceBind.attrs.anger.minValue, 0);
  assert.equal(spaceBind.attrs.anger.maxValue, spaceBind.attrs.anger.base);
  const spaceTips = buildSkillTipsHtml(spaceBind);
  assert.ok(spaceTips.includes("<font color='#FFB347'>set：~0（50%）</font>"), `tips=${spaceTips}`);

  // 2. 无 preview 的自定义 lazy 仍安全回退 ?
  const customDemo = structuredClone(demo);
  const testSkill = customDemo.skills.find(s => s.key === 'skill:10001');
  testSkill.effects = [{
    hook: 'onSkillAttr',
    args: { target: 'this', attr: 'power' },
    code: 'changeAttr(add, lazy = () => rand100(50) ? { ok: true, value: 40 } : { ok: false });',
  }];
  const customWs = loadWasmWorkspace(customDemo, staticConfig);
  const customEng = new BattleEngine({
    configStore: customWs.configStore, compiled: customWs.compiled, seed: 1,
    leftTeam: { pets: [{ monsterId: 1, level: 100, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const unpreviewed = customEng.getViewState().teams[0].active.skills[0];
  assert.equal(unpreviewed.attrs.power.hasPendingLazy, true);
  assert.equal(unpreviewed.attrs.power.modifiers[0].formatted, 'add ?');
  assert.ok(buildSkillTipsHtml(unpreviewed).includes("<font color='#FFB347'>add：？</font>"));
});

test('蓝虎鲸连续命中（疯狂连冲/全力冲撞/踏浪冲击/硬甲冲顶）与连续使用（吸收草/穿击波）精确按同技能连续回合判定', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260101,
    leftTeam: {
      pets: [{
        monsterId: 29, level: 100,
        normalSkillIds: [10172, 10166, 10175, 10168],
        emblems: [], featureId: 0,
      }],
    },
    rightTeam: {
      pets: [{
        monsterId: 6, level: 100, mhp: 5000, hp: 5000,
        normalSkillIds: [10026], emblems: [], featureId: 0,
      }],
    },
  });
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);
  // 附带必中标记确保疯狂连冲(90命中)测试期稳定命中
  eng.attachBuff(left, 3042, { round: 10 }); // 若非必中也可靠种子，先给足够怒气
  left.anger = 100;

  // R1 初始：疯狂连冲 combo=3，全力冲撞 power=90
  let leftSkills = eng.getViewState().teams[0].active.skills;
  assert.equal(leftSkills.find(s => s.id === 10172).attrs.combo.value, 3);
  assert.equal(leftSkills.find(s => s.id === 10166).attrs.power.value, 90);

  // R1 使用疯狂连冲命中 -> 应打 3 下
  eng.submitRoundActions({ type: 'skill', skillId: 10172 }, { type: 'pass' });
  const r1Rec = eng.getViewState().turnRecords.find(r => r.round === 1 && r.movePid === left.pid);
  assert.equal(r1Rec.hit, 1);
  assert.equal(r1Rec.combo, 3, '第 1 次使用疯狂连冲应连击 3 次');

  // R2 预览：疯狂连冲立刻降为 2 连击；而全力冲撞/踏浪冲击仍不受疯狂连冲串台影响！
  left.anger = 100;
  leftSkills = eng.getViewState().teams[0].active.skills;
  assert.equal(leftSkills.find(s => s.id === 10172).attrs.combo.value, 2, '第 2 次连续使用疯狂连冲前预览应为 2 连击');
  assert.equal(leftSkills.find(s => s.id === 10166).attrs.power.value, 90, '其他技能全力冲撞不应继承疯狂连冲的连击计数');

  // R2 再次使用疯狂连冲 -> 实战应打 2 下
  eng.submitRoundActions({ type: 'skill', skillId: 10172 }, { type: 'pass' });
  const r2Rec = eng.getViewState().turnRecords.find(r => r.round === 2 && r.movePid === left.pid);
  assert.equal(r2Rec.hit, 1);
  assert.equal(r2Rec.combo, 2, '第 2 次连续命中疯狂连冲应连击 2 次');

  // R3 预览 & 实战：疯狂连冲降为 1 连击（最多 -2）
  left.anger = 100;
  assert.equal(eng.getViewState().teams[0].active.skills.find(s => s.id === 10172).attrs.combo.value, 1);
  eng.submitRoundActions({ type: 'skill', skillId: 10172 }, { type: 'pass' });
  const r3Rec = eng.getViewState().turnRecords.find(r => r.round === 3 && r.movePid === left.pid);
  assert.equal(r3Rec.combo, 1, '第 3 次连续命中疯狂连冲应连击 1 次');

  // 挂星之力 (3036) 后免疫负作用 -> 疯狂连冲立刻恢复 3 连击
  eng.attachBuff(left, 3036, { round: 5 });
  assert.equal(eng.getViewState().teams[0].active.skills.find(s => s.id === 10172).attrs.combo.value, 3, '星之力应免疫疯狂连冲连击-1负作用');
  eng.removeBuff(left, 3036);

  // R4 改用全力冲撞 -> 打断疯狂连冲连续命中；R5 疯狂连冲恢复 3 连击，全力冲撞变为 80 威力
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10166 }, { type: 'pass' });
  leftSkills = eng.getViewState().teams[0].active.skills;
  assert.equal(leftSkills.find(s => s.id === 10172).attrs.combo.value, 3, '换技能后疯狂连冲恢复 3 连击');
  assert.equal(leftSkills.find(s => s.id === 10166).attrs.power.value, 80, '全力冲撞第 2 次应预览为 80 威力');

  // 验证吸收草 (10076)：第 1 次获得吸收草，第 2 次连续使用无效（吸收草持续 1 回合，按回合日志校验施加与拦截）
  const eng2 = new BattleEngine({
    configStore: store, compiled, seed: 7,
    leftTeam: { pets: [{ monsterId: 15, level: 100, normalSkillIds: [10076, 10083], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, mhp: 5000, hp: 5000, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const l2 = eng2.getActivePet(1);
  l2.anger = 100;
  eng2.submitRoundActions({ type: 'skill', skillId: 10076 }, { type: 'pass' });
  assert.ok(eng2.logs.some(l => l.round === 1 && l.text.includes('获得印记「吸收草」')), '第 1 次使用吸收草应获得印记');
  l2.anger = 100;
  eng2.submitRoundActions({ type: 'skill', skillId: 10076 }, { type: 'pass' });
  assert.ok(!eng2.logs.some(l => l.round === 2 && l.text.includes('获得印记「吸收草」')), '第 2 次连续使用吸收草必须无效');
  // 顺便验证强化冲击 (10083) 在使用过吸收草后不串台（第 1 次不加命中），连续使用第 2 次才加 25% 命中
  assert.equal(eng2.getViewState().teams[0].active.skills.find(s => s.id === 10083).attrs.accuracyRate.value, 70);
  l2.anger = 100;
  eng2.submitRoundActions({ type: 'skill', skillId: 10083 }, { type: 'pass' });
  assert.equal(eng2.getViewState().teams[0].active.skills.find(s => s.id === 10083).attrs.accuracyRate.value, 95, '连续使用强化冲击第 2 次应预览 +25% 命中率');
});

test('pet.changeState 可选方法：返回值、sideEffect 透传、只读保护与心灵转换/吸怒修正', () => {
  const customDemo = structuredClone(demo);
  // 1. skill:10001 带 sideEffect = 1 的自降物攻，skill:10002 不带 sideEffect 的自降物攻，按实际返回值调整 hp
  const s1 = customDemo.skills.find(s => s.key === 'skill:10001');
  s1.effects = [{
    hook: 'onSkillDefault',
    args: { target: 'this', when: 'hit' },
    code: 'const diff = self.changeState(atk, sub, 2, sideEffect = 1); if (diff != 0) { self.hp += diff * 10; }',
  }];
  const s2 = customDemo.skills.find(s => s.key === 'skill:10002');
  s2.effects = [{
    hook: 'onSkillDefault',
    args: { target: 'this', when: 'hit' },
    code: 'const diff = self.changeState(atk, sub, 2); if (diff != 0) { self.hp += diff * 10; }',
  }];
  // skill:10003 在 preview 中错误调用 changeState，应被只读保护拦截且不改状态
  const s3 = customDemo.skills.find(s => s.key === 'skill:10003');
  s3.effects = [{
    hook: 'onSkillAttr',
    args: { target: 'this', attr: 'power' },
    code: 'changeAttr(add, lazy = () => ({ ok: true, value: 10 }), preview = () => { self.changeState(anger, sub, 15); return { ok: true, value: 10 }; });',
  }];
  // 自定义印记 buff:09901：仅免疫 sideEffect > 0 的物攻下降；buff:09902：受到的怒气扣除减半
  customDemo.buffs.push(
    {
      key: 'buff:09901', name: '免疫自降负作用', elapse: 1, defaultRound: 3, maxCount: 0, maxPoint: 0,
      roundMerge: 'set', countMerge: 'set', pointMerge: 'add', valueMerge: 'set',
      effects: [{
        hook: 'onStateChange',
        args: { target: 'self', attr: 'atk', op: 'sub', phase: 'before' },
        code: 'changeAttr(final, 0, condition = () => eventStateChange.sideEffect > 0);',
      }],
    },
    {
      key: 'buff:09902', name: '扣怒减半', elapse: 1, defaultRound: 3, maxCount: 0, maxPoint: 0,
      roundMerge: 'set', countMerge: 'set', pointMerge: 'add', valueMerge: 'set',
      effects: [{
        hook: 'onStateChange',
        args: { target: 'self', attr: 'anger', op: 'sub', phase: 'before' },
        code: 'changeAttr(subPct, 50);',
      }],
    },
  );

  const customWs = loadWasmWorkspace(customDemo, staticConfig);
  const eng = new BattleEngine({
    configStore: customWs.configStore, compiled: customWs.compiled, seed: 2026,
    leftTeam: { pets: [{ monsterId: 3, level: 100, normalSkillIds: [10001, 10002, 10003, 10741], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, mhp: 5000, hp: 5000, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);

  // 只读预览保护：getViewState() 不得执行 preview 里的 changeState(anger, sub, 15)
  left.anger = 50;
  const view = eng.getViewState();
  assert.equal(left.anger, 50, 'preview 中调用 changeState 必须被只读保护中止且不修改状态');
  assert.equal(view.teams[0].active.skills.find(s => s.id === 10003).attrs.power.hasPendingLazy, true);

  // sideEffect 透传验证：挂载 buff:09901 后，10001 (sideEffect=1) 被拦截且 diff=0；10002 (sideEffect=0) 照常扣 2 级且 diff=-2
  eng.attachBuff(left, 9901, { round: 5 });
  const hp0 = left.hp;
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10001 }, { type: 'pass' });
  assert.equal(left.atkStage, 0, 'sideEffect = 1 应透传给 eventStateChange.sideEffect 并被免疫拦截');
  assert.equal(left.hp, hp0, '被拦截时 changeState 应返回 0');

  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10002 }, { type: 'pass' });
  assert.equal(left.atkStage, -2, '未传 sideEffect 时默认 0，不被 sideEffect 免疫拦截');
  assert.equal(left.hp, hp0 - 20, 'changeState 应返回实际差值 -2，使 hp 同步减少 20');

  // 扣怒减半 + 同感音调 (10741)：40 点音波经减半实际只扣对手 20 点怒气，攻方只吸收 20 点
  eng.attachBuff(right, 3050, { point: 40, round: 3 });
  eng.attachBuff(right, 9902, { round: 3 });
  left.anger = 50;
  right.anger = 60;
  eng.submitRoundActions({ type: 'skill', skillId: 10741 }, { type: 'pass' });
  const r3Logs = eng.logs.filter(l => l.round === 3).map(l => l.text);
  assert.ok(r3Logs.some(t => t.includes('sub 20，同感音调')), `对手受扣怒减半应只扣 20 怒气; logs=${JSON.stringify(r3Logs)}`);
  assert.ok(r3Logs.some(t => t.includes('add 20，同感音调')), `攻方应只吸收实际扣除的 20 怒气而非 40; logs=${JSON.stringify(r3Logs)}`);

  // 心灵转换 (10373) 与免疫弱化 (3031) / 无法强化 (3121) 联动验证
  const engT = new BattleEngine({
    configStore: store, compiled, seed: 7,
    leftTeam: { pets: [{ monsterId: 3, level: 100, normalSkillIds: [10373], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const lt = engT.getActivePet(1);
  const rt = engT.getActivePet(2);
  engT.attachBuff(rt, 3031, { round: 5 }); // 免疫弱化
  lt.anger = 100;
  lt.atkStage = -2;
  rt.atkStage = 1;
  engT.submitRoundActions({ type: 'skill', skillId: 10373 }, { type: 'pass' });
  assert.equal(lt.atkStage, 0);
  assert.equal(rt.atkStage, 1, '免疫弱化应拦截心灵转换转移的弱化');
  engT.removeBuff(rt, 3031);
  engT.attachBuff(rt, 3121, { round: 5 }); // 无法强化
  lt.anger = 100;
  lt.atkStage = -2;
  engT.submitRoundActions({ type: 'skill', skillId: 10373 }, { type: 'pass' });
  assert.equal(rt.atkStage, -1, '无法强化不得误拦截心灵转换转移的弱化');
});

test('统一 sideEffect = 1 与 onPetAttr(immuneSideEffect)：星之力解耦拦截全部 4 类原语与蓝虎鲸 5 技能', () => {
  // 1. 真实配置：星之力 (buff:03036) 拦截搏命一击(dealHurt)、硬甲冲顶(attachBuff)、踏浪冲击(onDamageAttr)、全力冲撞/疯狂连冲(onSkillAttr)，但不拦截普通自损拼命头槌(10128)
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260101,
    leftTeam: {
      pets: [{
        monsterId: 29, level: 100,
        normalSkillIds: [10166, 10168, 10173, 10175],
        ultimateSkillId: 10128,
        emblems: [], featureId: 0,
      }],
    },
    rightTeam: {
      pets: [{
        monsterId: 6, level: 100, mhp: 5000, hp: 5000,
        normalSkillIds: [10026], emblems: [], featureId: 0,
      }],
    },
  });
  const left = eng.getActivePet(1);
  const leftView = eng.makePetView(left);
  eng.attachBuff(left, 3042, { round: 20 }); // 必中

  // 踏浪冲击 (10175)：先打 1 次，R2 预览有 -10% 伤害修正；挂星之力 (3036) 后，预估伤害恢复且不再带 subPct 10% 修正
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10175 }, { type: 'pass' });
  const dmgBeforeStar = eng.getViewState().teams[0].active.skills.find(s => s.id === 10175).damagePreview.attack;
  assert.ok(dmgBeforeStar.modifiers.some(m => m.op === 'subPct' && m.value === 10), '无星之力时踏浪冲击连续命中预览应含 subPct 10%');

  eng.attachBuff(left, 3036, { round: 20 }); // 星之力 -> immuneSideEffect = 1
  const dmgWithStar = eng.getViewState().teams[0].active.skills.find(s => s.id === 10175).damagePreview.attack;
  assert.ok(!dmgWithStar.modifiers.some(m => m.op === 'subPct' && m.value === 10), '挂星之力后踏浪冲击预览应跳过 sideEffect=1 的减伤修正');
  assert.ok(dmgWithStar.max > dmgBeforeStar.max, '挂星之力后踏浪冲击预估伤害应回升');

  // 搏命一击 (10173, sideEffect=1) 在星之力下无自损；拼命头槌 (10128, 普通自损 sideEffect=0) 在星之力下依然承受自损！
  const hpBefore10173 = left.hp;
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10173 }, { type: 'pass' });
  assert.equal(left.hp, hpBefore10173, '星之力应免疫搏命一击（sideEffect=1）的自损伤害');

  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10128 }, { type: 'pass' });
  assert.ok(left.hp < hpBefore10173, '星之力不得免疫未标负作用的普通自损技能（拼命头槌）');

  // 硬甲冲顶 (10168, attachBuff sideEffect=1) 连续命中在星之力下不挂 buff:03001
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10168 }, { type: 'pass' });
  left.anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 10168 }, { type: 'pass' });
  assert.equal(leftView.hasBuff(3001), false, '星之力下硬甲冲顶连续命中不应附加受伤增加');

  // 2. 自定义验证：施法方持有星之力也能免疫 oppo.changeState(..., sideEffect = 1)，且 eventBuff.sideEffect / eventDamage.sideEffect 正常透传
  const customDemo = structuredClone(demo);
  const s1 = customDemo.skills.find(s => s.key === 'skill:10001');
  s1.effects = [{
    hook: 'onSkillDefault',
    args: { target: 'this', when: 'hit' },
    code: 'oppo.changeState(atk, add, 2, sideEffect = 1); self.attachBuff(buff:03001, value = 10, sideEffect = 1); dealHurt(self, self, 40, recoil, sideEffect = 1);',
  }];
  customDemo.buffs.push(
    {
      key: 'buff:09911', name: '负作用印记拦截测试', elapse: 1, defaultRound: 3, maxCount: 0, maxPoint: 0,
      roundMerge: 'set', countMerge: 'set', pointMerge: 'add', valueMerge: 'set',
      effects: [{
        hook: 'onBuffChange',
        args: { target: 'self', when: 'attach', attr: 'blocked', phase: 'before' },
        code: 'changeAttr(final, 1, condition = () => eventBuff.sideEffect > 0);',
      }],
    },
    {
      key: 'buff:09912', name: '负作用自损减半测试', elapse: 1, defaultRound: 3, maxCount: 0, maxPoint: 0,
      roundMerge: 'set', countMerge: 'set', pointMerge: 'add', valueMerge: 'set',
      effects: [{
        hook: 'onDamageAttr',
        args: { target: 'self', direction: 'taken', channel: 'recoil', stage: 'calculate' },
        code: 'changeAttr(subPct, 50, condition = () => eventDamage.sideEffect > 0);',
      }],
    },
  );
  const customWs = loadWasmWorkspace(customDemo, staticConfig);
  const cEng = new BattleEngine({
    configStore: customWs.configStore, compiled: customWs.compiled, seed: 11,
    leftTeam: { pets: [{ monsterId: 3, level: 100, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
    rightTeam: { pets: [{ monsterId: 6, level: 100, mhp: 5000, hp: 5000, normalSkillIds: [10026], emblems: [], featureId: 0 }] },
  });
  const cl = cEng.getActivePet(1);
  const cr = cEng.getActivePet(2);
  const clView = cEng.makePetView(cl);

  // 无星之力时：挂载细粒度监听 buff:09911 & buff:09912 -> 校验 eventBuff.sideEffect 与 eventDamage.sideEffect 透传
  cEng.attachBuff(cl, 9911, { round: 5 });
  cEng.attachBuff(cl, 9912, { round: 5 });
  const cHp0 = cl.hp;
  cl.anger = 100;
  cEng.submitRoundActions({ type: 'skill', skillId: 10001 }, { type: 'pass' });
  assert.equal(cr.atkStage, 2, '无星之力时 oppo.changeState(sideEffect=1) 正常生效');
  assert.equal(clView.hasBuff(3001), false, 'eventBuff.sideEffect = 1 应透传给 onBuffChange 拦截');
  assert.equal(cl.hp, cHp0 - 20, 'eventDamage.sideEffect = 1 应透传给 onDamageAttr 使 40 点自损减半为 20');

  // 挂上星之力 (3036)：施法方 immuneSideEffect = 1，连给对手的 oppo.changeState(atk, add, 2, sideEffect=1) 与自损全部免疫
  cEng.removeBuff(cl, 9911);
  cEng.removeBuff(cl, 9912);
  cEng.attachBuff(cl, 3036, { round: 5 });
  const cHp1 = cl.hp;
  cr.atkStage = 0;
  cl.anger = 100;
  cEng.submitRoundActions({ type: 'skill', skillId: 10001 }, { type: 'pass' });
  assert.equal(cr.atkStage, 0, '施法方持有星之力时，oppo.changeState(sideEffect=1) 也应被免疫');
  assert.equal(clView.hasBuff(3001), false, '星之力免疫 attachBuff(sideEffect=1)');
  assert.equal(cl.hp, cHp1, '星之力免疫 dealHurt(sideEffect=1)');
});

test('约瑟王/碧珞新机制 WASM 端到端：typeRate 预览同步、canSwitch、印记元属性、stage=after、selfTeam 与 nonLethal', () => {
  const customDemo = structuredClone(demo);
  const customStatic = structuredClone(staticConfig);
  customStatic.skills.push(
    { id: 99101, name: '克制保底测试', category: 1, type1: 4, power: 100, anger: 0, combo: 1, accuracy: 100, critical: 0, priority: 0 },
    { id: 99102, name: '后置吸血测试', category: 1, type1: 1, power: 250, anger: 0, combo: 1, accuracy: 100, critical: 0, priority: 0 },
    { id: 99103, name: '不致死自损测试', category: 4, type1: 1, power: 0, anger: 0, combo: 1, accuracy: 100, critical: 0, priority: 0 },
  );
  customStatic.buffs.push(
    { id: 19921, name: '锁场测试', elapse: 1, defaultRound: 3, maxCount: 0, maxPoint: 0, roundMerge: 'set', countMerge: 'set', pointMerge: 'add', valueMerge: 'set' },
    { id: 19922, name: '王权全队光环测试', elapse: 0, defaultRound: 1, maxCount: 6, maxPoint: 0, roundMerge: 'set', countMerge: 'add', pointMerge: 'add', valueMerge: 'set', polarity: 1, dispellable: 0, copyable: 0 },
  );
  customDemo.skills.push(
    { key: 'skill:99101', name: '克制保底测试', tips: '克制保底 175%', effects: [{ hook: 'onSkillAttr', args: { target: 'this', attr: 'typeRate', phase: 'modify' }, code: 'changeAttr(nlt, 175);' }] },
    { key: 'skill:99102', name: '后置吸血测试', tips: '', effects: [{ hook: 'onDamageAttr', args: { target: 'this', direction: 'dealt', channel: 'attack', stage: 'after' }, code: 'if (eventDamage.actualDamage > 0) { self.hp += eventDamage.actualDamage / 2; }' }] },
    { key: 'skill:99103', name: '不致死自损测试', tips: '', effects: [{ hook: 'onSkillDefault', args: { target: 'this', when: 'hit' }, code: 'dealHurt(self, self, 9999, recoil, nonLethal = 1);' }] },
  );
  customDemo.buffs.push(
    { key: 'buff:19921', name: '锁场测试', tips: '', effects: [{ hook: 'onPetAttr', args: { target: 'oppo', attr: 'canSwitch', phase: 'modify' }, code: 'changeAttr(set, 0);' }] },
    { key: 'buff:19922', name: '王权全队光环测试', tips: '', effects: [{ hook: 'onPetAttr', args: { target: 'selfTeam', attr: 'atk', phase: 'modify' }, code: 'changeAttr(add, buff.count * 40);' }] },
  );
  const ws = loadWasmWorkspace(customDemo, customStatic);
  const eng = new BattleEngine({
    configStore: ws.configStore,
    compiled: ws.compiled,
    seed: 2026,
    leftTeam: {
      pets: [
        { monsterId: 6, level: 100, mhp: 1000, hp: 500, normalSkillIds: [99101, 99102, 99103], emblems: [], featureId: 0 },
        { monsterId: 3, level: 100, normalSkillIds: [10001], emblems: [], featureId: 0 },
      ],
    },
    rightTeam: {
      pets: [
        { monsterId: 3, level: 100, mhp: 500, hp: 120, normalSkillIds: [10001], emblems: [], featureId: 0 },
        { monsterId: 6, level: 100, normalSkillIds: [10023], emblems: [], featureId: 0 },
      ],
    },
  });

  // typeRate preview + FightUI tips
  const vs0 = eng.getViewState();
  const sk = vs0.teams[0].active.skills.find(s => s.id === 99101);
  assert.equal(sk.attrs.typeRate.base, 50);
  assert.equal(sk.attrs.typeRate.value, 175);
  assert.match(buildSkillTipsHtml(sk), /克制系数：175%（50%）/);

  // canSwitch lock on voluntary switch
  assert.equal(vs0.teams[0].active.canSwitch, true);
  eng.attachBuff(201, 19921, { round: 3 });
  assert.equal(eng.getViewState().teams[0].active.canSwitch, false);
  assert.throws(() => eng.submitRoundActions({ type: 'switch', toPid: 102 }, { type: 'pass' }), /无法主动换场/);

  // Benched pet team aura + buff metadata
  const atkBefore = eng.inspectPetAttrs(101).atk.value;
  eng.attachBuff(102, 19922, { count: 2 });
  assert.equal(eng.inspectPetAttrs(101).atk.value, atkBefore + 80);
  const bMeta = eng.getViewState().teams[0].pets.find(p => p.pid === 102).buffs.find(b => b.id === 19922);
  assert.deepEqual([bMeta.polarity, bMeta.dispellable, bMeta.copyable], [1, 0, 0]);

  // stage=after actualDamage (clamped to 120 HP -> heals 60 -> 560)
  eng.submitRoundActions({ type: 'skill', skillId: 99102 }, { type: 'pass' });
  assert.equal(eng.getActivePet(1).hp, 560);
  eng.submitFaintSwitch(2, 202);

  // nonLethal=1 recoil leaves 1 HP
  eng.submitRoundActions({ type: 'skill', skillId: 99103 }, { type: 'pass' });
  assert.equal(eng.getActivePet(1).hp, 1);
  assert.equal(eng.getActivePet(1).alive, 1);
});

test('约瑟王 (999) 实装端到端：双纹章、特性 1355（35 怒气/外部状态免疫）、王权全队光环、王灵羽蔑宙与普世度天', () => {
  const eng = new BattleEngine({
    configStore: store,
    compiled,
    seed: 999,
    weatherId: 20001,
    leftTeam: {
      pets: [
        { monsterId: 999, level: 100, normalSkillIds: [14321, 14332, 17165, 17167], ultimateSkillId: 17168 },
        { monsterId: 3, level: 100, normalSkillIds: [10001], emblems: [], featureId: 0 },
      ],
    },
    rightTeam: {
      pets: [
        { monsterId: 999, level: 100, mhp: 5000, hp: 5000, normalSkillIds: [14324], emblems: [], featureId: 0 },
      ],
    },
  });
  const vs0 = eng.getViewState();
  const ysw = vs0.teams[0].active;
  assert.equal(ysw.anger, 35, '约瑟王开局怒气不低于 35 点（设计效果）');
  assert.deepEqual(ysw.emblems.map(e => e.id), [300355, 700191]);
  assert.ok(ysw.buffs.some(b => b.id === 11474 && b.count === 1), '王权纹章开局赋予 1 层王权');
  const ult = ysw.skills.find(s => s.id === 17168);
  assert.equal(ult.attrs.typeRate.base, 75);
  assert.equal(ult.attrs.typeRate.value, 175);
  assert.match(buildSkillTipsHtml(ult), /克制系数：175%（75%）/);

  // 普世度天 (17165): 3 回合无法强化、无法恢复体力、造成伤害降低 25%
  eng.submitRoundActions({ type: 'skill', skillId: 17165 }, { type: 'pass' });
  const right = eng.getActivePet(2);
  assert.ok(eng.makePetView(right).hasBuff(11472));
  assert.ok(eng.getActivePet(1).anger >= 35, '使用技能后怒气仍不低于 35 点');

  // 王灵羽蔑宙 (17168): 清除环境 + 必杀后怒气仍 >= 35
  eng.getActivePet(1).anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 17168 }, { type: 'pass' });
  assert.equal(eng.getViewState().weather, null, '王灵羽蔑宙应清除环境');
  assert.ok(eng.getActivePet(1).anger >= 35);
});

test('卡多斯 (248) 端到端：预知未来多 Move 行动、单帧动画、劲风前 4 次增伤与 25% 复活 1 次', () => {
  const eng = new BattleEngine({
    configStore: store,
    compiled,
    seed: 248,
    leftTeam: {
      pets: [{
        monsterId: 248,
        level: 100,
        mhp: 1000,
        hp: 1000,
        normalSkillIds: [11538, 11530, 11533, 11541],
        ultimateSkillId: 11537,
      }],
    },
    rightTeam: {
      pets: [{
        monsterId: 6,
        level: 100,
        mhp: 10000,
        hp: 10000,
        normalSkillIds: [10023],
        emblems: [],
        featureId: 0,
      }],
    },
  });
  eng.getActivePet(1).anger = 100;
  eng.submitRoundActions({ type: 'skill', skillId: 11538 }, { type: 'pass' });
  const vs1 = eng.getViewState();
  const sk11530 = vs1.teams[0].active.skills.find(s => s.id === 11530);
  assert.equal(sk11530.attrs.moveCount.value, 2, '预知未来使攻击技能 moveCount +1');
  assert.match(buildSkillTipsHtml(sk11530), /行动次数：2（1）/);

  // 1 Turn 执行 2 次 Move：风切立刻触发连续使用 2 次弱化对手物防，且只消耗 1 次怒气、只给 1 次命中回怒
  eng.getActivePet(1).anger = 60;
  eng.submitRoundActions({ type: 'skill', skillId: 11530 }, { type: 'pass' });
  assert.equal(eng.getActivePet(2).defStage, -1);
  assert.equal(eng.getActivePet(1).anger, 70);
  assert.ok(!eng.makePetView(eng.getActivePet(1)).hasBuff(3300), '攻击后预知未来移除');
});

test('统一 dealHurt：平分（split = 1）、盾反/吸收反弹（reflect）与防互相反弹循环', () => {
  // 1. 迷惑 (3003 -> buff_split_damage -> dealHurt(..., split = 1)): 双方各承受一半且不递归平分
  {
    const eng = new BattleEngine({
      configStore: store, compiled, seed: 3003,
      leftTeam: { pets: [{ monsterId: 6, mhp: 1000, hp: 1000, normalSkillIds: [10023], emblems: [], featureId: 0 }] },
      rightTeam: { pets: [{ monsterId: 3, mhp: 1000, hp: 1000, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
    });
    const left = eng.getActivePet(1);
    const right = eng.getActivePet(2);
    eng.attachBuff(left, 3003, { round: 2 });
    eng.attachBuff(right, 3003, { round: 2 });
    eng.dealHurt(left, right, 100, 'attack', { category: 1 });
    assert.equal(right.hp, 950, '迷惑平分后目标仅受到一半伤害');
    assert.equal(left.hp, 950, '迷惑平分后施法者分摊另一半伤害且不二次平分');
  }

  // 2. 尘手势 (3132 -> shield reflect) + 空步 (3679 -> absorb reflect) 互相反弹防循环
  {
    const eng = new BattleEngine({
      configStore: store, compiled, seed: 3132,
      leftTeam: { pets: [{ monsterId: 6, mhp: 1000, hp: 1000, normalSkillIds: [10023], emblems: [], featureId: 0 }] },
      rightTeam: { pets: [{ monsterId: 3, mhp: 1000, hp: 1000, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
    });
    const left = eng.getActivePet(1);
    const right = eng.getActivePet(2);
    eng.attachBuff(left, 3679, { round: 2 });  // 吸收并反弹 35%
    eng.attachBuff(right, 3132, { round: 2 }); // 物攻抵挡并反弹 50%
    eng.dealHurt(left, right, 100, 'attack', { category: 1 });
    assert.equal(right.hp, 950, '尘手势抵挡 50% 物攻，受击方只掉 50');
    // 反弹的 50 点伤害会被 left 身上的空步 absorb 吸收 35% (17.5 -> 32 掉血)，但因源伤害 reflected=1 绝不二次反弹回 right
    assert.equal(right.hp, 950, '空步吸收反弹伤害时绝不向对方二次反弹');
    assert.ok(left.hp < 1000 && left.hp > 950, `尘手势反弹 50 点经空步吸收 35% 后施法者掉血（当前 hp=${left.hp}）`);
  }

  // 3. 念动反射 (4008 -> onSkillDefault reflect) 实战反弹 1/4 伤害
  {
    const eng = new BattleEngine({
      configStore: store, compiled, seed: 4008,
      leftTeam: { pets: [{ monsterId: 6, mhp: 1000, hp: 1000, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
      rightTeam: { pets: [{ monsterId: 3, mhp: 1000, hp: 1000, normalSkillIds: [10001], emblems: [], featureId: 0 }] },
    });
    const left = eng.getActivePet(1);
    const right = eng.getActivePet(2);
    eng.attachBuff(right, 4008, { round: 3 });
    eng.submitRoundActions({ type: 'skill', skillId: 10001 }, { type: 'pass' });
    const rightLost = 1000 - right.hp;
    assert.ok(rightLost > 0, '左方攻击应命中造成伤害');
    assert.equal(1000 - left.hp, Math.floor(rightLost / 4), '念动反射应通过统一 dealHurt(..., reflect) 反弹 1/4 伤害');
  }
});

test('双字段 flavor + 多行 tips 拼接渲染与天气本系精灵（STAB）增伤校验', () => {
  // 1. 飞流瀑布 (10011) 同时含浪漫 flavor 与多行 tips，且不改 FightUI 由适配层拼成双色 HTML
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20001, weatherId: 20001, // 晴天（草/光精灵本系 +35%）
    leftTeam: { pets: [{ monsterId: 3, normalSkillIds: [10011, 10035], emblems: [], featureId: 0 }] }, // 迪兰特（水系）带草系技能 10035
    rightTeam: { pets: [{ monsterId: 9, normalSkillIds: [10035], emblems: [], featureId: 0 }] }, // 拉奥叶（草系）带草系技能 10035
  });
  const s = eng.getViewState();
  const sk10011 = s.teams[0].active.skills.find(sk => sk.id === 10011);
  assert.equal(sk10011.flavor, '从上倾下瀑布攻击对手');
  assert.ok(sk10011.tips.includes('\n'), '飞流瀑布多行 tips 应保留换行');
  const html = buildSkillTipsHtml(sk10011);
  assert.ok(
    html.startsWith(`<font color='#94A3B8'>从上倾下瀑布攻击对手</font><br><font color='#E2E8F0'>【💠】清空弱点记号<br>每个增加50点威力</font>`),
    `SkillTip 应先柔和展示 flavor 再换行展示多行 tips，实际：${html}`
  );
  // 2. 160 个原改服【数字】命中前缀均已清理，且无空印记 tips / 烈日 bug 备注
  assert.ok(!store.skillsById.get(10015).tips.includes('【85】'));
  assert.ok(!store.weathersById.get(20022).tips.includes('bug'));
  assert.ok([...store.buffsById.values()].every(b => b.tips.trim().length > 0), '所有印记均应有非空说明');

  // 3. 晴天下，仅草/光精灵使用本系技能享受 35% 增伤，水系精灵使用草系技能 10035 不享受晴天加成
  const waterUsingGrass = s.teams[0].active.skills.find(sk => sk.id === 10035);
  const grassUsingGrass = s.teams[1].active.skills.find(sk => sk.id === 10035);
  const hasSunnyMod = (sk) => (sk.damagePreview?.attack?.modifiers || []).some(m => m.active && m.op === 'addPct' && m.value === 35);
  assert.equal(hasSunnyMod(waterUsingGrass), false, '水系精灵使用草系技能不应享受晴天本系增伤');
  assert.equal(hasSunnyMod(grassUsingGrass), true, '草系精灵使用草系技能应享受晴天 35% 本系增伤');
});

test('战斗道具药剂 WASM 端到端：体力/怒气/复活药剂、背包扣减、Replay 还原与 allowItems 开关', () => {
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260715, allowItems: true, recordTimeline: true,
    leftTeam: {
      pets: [
        { monsterId: 3, mhp: 500, hp: 120, normalSkillIds: [10011], emblems: [], featureId: 0 },
        { monsterId: 6, mhp: 400, hp: 400, normalSkillIds: [10025], emblems: [], featureId: 0 },
      ],
      bagItems: [
        { id: 200014, count: 2 }, // 特级体力药剂 +200
        { id: 200024, count: 1 }, // 特级怒气药剂 +40
        { id: 200064, count: 1 }, // 高级复活药水 full
      ],
    },
    rightTeam: {
      pets: [{ monsterId: 3, mhp: 500, hp: 500, normalSkillIds: [10011], emblems: [], featureId: 0 }],
    },
  });
  const l1 = eng.getActivePet(1);
  eng.submitRoundActions({ type: 'useItem', itemId: 200014, targetPid: 101 }, { type: 'pass' });
  assert.equal(l1.hp, 320, '特级体力药剂恢复 200 体力');
  assert.equal(eng.getViewState().teams[0].bagItems.find(x => x.id === 200014).count, 1);

  eng.submitRoundActions({ type: 'useItem', itemId: 200024, targetPid: 101 }, { type: 'pass' });
  assert.equal(l1.anger, 90, '20(开局) + 15(R1) + 40(药剂) + 15(R2) = 90');

  // Replay preserves allowItems + bagItems + useItem actions
  const rep = eng.exportReplay();
  assert.equal(rep.allowItems, true);
  assert.equal(rep.actions.length, 2);
  const replayed = BattleEngine.fromReplay({ configStore: store, compiled, replay: rep });
  assert.equal(replayed.getActivePet(1).hp, 320);
  assert.equal(replayed.getActivePet(1).anger, 90);

  // Disallow items blocks useItem cleanly
  const blocked = new BattleEngine({
    configStore: store, compiled, seed: 1, allowItems: false,
    leftTeam: {
      pets: [{ monsterId: 3, mhp: 500, hp: 100, normalSkillIds: [10011], emblems: [], featureId: 0 }],
      bagItems: [{ id: 200014, count: 2 }],
    },
    rightTeam: { pets: [{ monsterId: 6, normalSkillIds: [10025], emblems: [], featureId: 0 }] },
  });
  assert.equal(blocked.getViewState().teams[0].bagItems[0].enabledTargets.length, 0);
  assert.throws(() => blocked.submitRoundActions({ type: 'useItem', itemId: 200014, targetPid: 101 }, { type: 'pass' }));
});

test('战斗变身、神迹/神盾、碧珞飞升与觉醒禁复活 WASM 端到端', () => {
  // 1. 神迹米咔 939 -> 940 (type1=22, skill type1=22) + Replay 确定性
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260720, allowItems: true, recordTimeline: true,
    leftTeam: {
      pets: [{ monsterId: 939, mhp: 1000, hp: 1000 }],
    },
    rightTeam: {
      pets: [{ monsterId: 1, mhp: 5000, hp: 5000, normalSkillIds: [10001], emblems: [], featureId: 0 }],
    },
  });
  const l1 = eng.getActivePet(1);
  assert.equal(eng.getViewState().teams[0].active.type1, 12, '变身前神迹米咔为光系(12)');
  eng.changePetState(l1, 'hp', 'sub', 600);
  const stAfter = eng.getViewState();
  assert.equal(stAfter.teams[0].active.monsterId, 940, '体力<1/2自动神迹变身为 940');
  assert.equal(stAfter.teams[0].active.type1, 22, '变身后主属性为神迹系(22)');
  assert.equal(stAfter.teams[0].active.skills[0].type1, 22, 'system:601 强制技能为神迹系(22)');

  // 2. 碧珞·逍遥 2592 -> 2593 天道飞升 (type1=7 飞行系 + 技能组 1-to-1 升级)
  const biluo = new BattleEngine({
    configStore: store, compiled, seed: 20260721, allowItems: true,
    leftTeam: {
      pets: [{ monsterId: 2592, normalSkillIds: [18885, 18887, 18888, 18890], ultimateSkillId: 18886 }],
    },
    rightTeam: {
      pets: [{ monsterId: 1, mhp: 5000, hp: 5000 }],
    },
  });
  const bp = biluo.getActivePet(1);
  biluo.attachBuff(bp, 12073, { count: 8 });
  const bst = biluo.getViewState().teams[0].active;
  assert.equal(bst.monsterId, 2593, '碧珞持有北冥+8层通天飞升为天道 2593');
  assert.equal(bst.type1, 7, '碧珞·天道为飞行系(7)');
  assert.deepEqual(bst.skills.map(s => s.id), [18902, 18904, 18905, 18907, 18903], '技能槽 1-to-1 升级');

  // 3. 创世大帝 788 (emblem:300703) 禁用复活药
  const awake = new BattleEngine({
    configStore: store, compiled, seed: 20260722, allowItems: true,
    leftTeam: {
      pets: [
        { monsterId: 788, mhp: 1000, hp: 1000, normalSkillIds: [15925, 15926, 15927, 16077], ultimateSkillId: 15924 },
        { monsterId: 1, mhp: 500, hp: 500 },
      ],
      bagItems: [{ id: 200062, count: 1 }, { id: 200013, count: 1 }],
    },
    rightTeam: {
      pets: [{ monsterId: 1, mhp: 5000, hp: 5000 }],
    },
  });
  const av = awake.getViewState();
  assert.equal(av.teams[0].bagItems.find(x => x.id === 200062).enabledTargets.length, 0, '觉醒石禁用复活药');
  assert.ok(av.teams[0].bagItems.find(x => x.id === 200013).enabledTargets.length > 0, '体力药剂保持可用');
});

test('Shared Lazy Gate + then/else + $gateValue 跨时机单次结算与 FightUI 预览 WASM 端到端', () => {
  // 1. 银河爆破 16412：对手 4 层星隧 -> 预览必中+保底200且不消耗 -> 实放只消耗一次(4->2)且伤害>=200
  const eng = new BattleEngine({
    configStore: store, compiled, seed: 20260901,
    leftTeam: {
      pets: [{ monsterId: 3, mhp: 5000, hp: 5000, specificAtk: 150, specificSpk: 150, normalSkillIds: [16412, 14905, 14953], emblems: [], featureId: 0 }],
    },
    rightTeam: {
      pets: [{ monsterId: 6, mhp: 5000, hp: 5000, specificDef: 800, specificSpf: 800, normalSkillIds: [10023], emblems: [], featureId: 0 }],
    },
  });
  const left = eng.getActivePet(1);
  const right = eng.getActivePet(2);
  eng.debugSetAnger(left.pid, 100);
  eng.attachBuff(right, 11301, { count: 4 });
  eng.attachBuff(left, 3960, { count: 3 });

  const v0 = eng.getViewState();
  assert.equal(v0.rngCalls, 0, 'Gate 预览不应推进 RNG');
  const s16412 = v0.teams[0].active.skills.find(s => s.id === 16412);
  assert.equal(s16412.damagePreview.hit.mode, 'guaranteed', '银河爆破预览必中');
  assert.ok(s16412.damagePreview.attack.min >= 200, '银河爆破预览伤害下限>=200');
  const s14905 = v0.teams[0].active.skills.find(s => s.id === 14905);
  assert.equal(s14905.attrs.anger.minValue, 0);
  assert.equal(s14905.attrs.anger.modifiers[0].chance, 35);
  assert.equal(s14905.attrs.combo.maxValue, 2);
  assert.equal(s14905.attrs.combo.modifiers[0].chance, 35);
  const s14953 = v0.teams[0].active.skills.find(s => s.id === 14953);
  assert.equal(s14953.attrs.combo.minValue, 5, '种子机枪 $gateValue 预览最小连击=2+3');
  assert.equal(s14953.attrs.combo.maxValue, 6, '种子机枪 $gateValue 预览最大连击=3+3');

  const hpBefore = right.hp;
  eng.submitRoundActions({ type: 'skill', skillId: 16412 }, { type: 'pass' });
  const dmg = hpBefore - eng.getActivePet(2).hp;
  assert.ok(dmg >= 200, `银河爆破实放伤害应>=200，实际 ${dmg}`);
  const starLeft = eng.getActivePet(2).buffs.find(b => b.id === 11301)?.count ?? 0;
  assert.equal(starLeft, 2, '跨 onSkillAttr+onDamageAttr 共享 Gate 应只消耗一次(4->2)');
});

console.log(`\n✓ 全部 ${passed} 项 BattleEngine 核心测试通过 ✅`);
