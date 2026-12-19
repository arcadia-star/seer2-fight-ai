import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ConfigStore } from '../src/config-store.js';
import { compileWorkspace } from '../src/compiler.js';
import { BattleEngine } from '../src/engine.js';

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
  assert.equal(compiled.sources.system.size, 20);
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
  eng.attachBuff(leftPet, 3013, { count: 15, round: 3 }); // 命中下降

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
  eng.attachBuff(leftPet, freezeId, { count: 1, round: 2 });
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
  eng.attachBuff(rightPet, shieldId, { count: 80, round: 3 });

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
  eng.debugAttachBuff(201, 3013, 20, 4);
  const v = eng.getViewState();
  assert.equal(v.debugModified, true);
  assert.equal(v.teams[0].active.anger, 100);
  assert.ok(v.teams[1].active.skills[0].attrs.accuracyRate.modifiers.some(m => m.formatted === 'sub 20' && m.sourceLabel === '印记：命中下降'));
});

console.log(`\n✓ 全部 ${passed} 项 BattleEngine 核心测试通过 ✅`);
