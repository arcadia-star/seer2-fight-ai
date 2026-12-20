import { DeterministicRng } from './rng.js';
import { AttrPipeline, applyAttrOp, parseChangeAttrCall, makeSourceLabel } from './attr-pipeline.js';
import { DAMAGE_STAGES, PET_ATTR_META, SKILL_ATTR_META, STAGE_FIELDS } from './constants.js';

const ATTR_TO_PET_FIELD = Object.freeze({
  hp: 'hp', mhp: 'mhp', anger: 'anger', alive: 'alive',
  atk: 'atkStage', def: 'defStage', spk: 'spkStage', spf: 'spfStage', spd: 'spdStage',
  hit: 'accuracyStage', eva: 'evasionStage',
});

const STATE_ATTR_LABELS = Object.freeze({
  hp: '体力',
  anger: '怒气',
  atk: '物攻',
  def: '物防',
  spk: '特攻',
  spf: '特防',
  spd: '速度',
  hit: '命中',
  eva: '闪避',
});

const DAMAGE_CHANNEL_LABELS = Object.freeze({
  attack: '攻击伤害',
  buff: '印记伤害',
  fixed: '固定伤害',
  percent: '百分比伤害',
  pure: '真实伤害',
  recoil: '反噬伤害',
  reflect: '弹伤',
});

const DEFAULT_HURT_CATEGORY = Object.freeze({
  attack: 1,
  fixed: 21,
  percent: 22,
  pure: 23,
  buff: 26,
  recoil: 25,
  reflect: 21,
});

function applyBuffMerge(cur, incoming, op) {
  if (op === 'set') return incoming;
  if (op === 'nlt') return Math.max(cur, incoming);
  return cur + incoming;
}

function formatBuffSummaryParts({ count = 0, point = 0, value = 0, round = 0, elapse = 1 }, prev = null) {
  const parts = [];
  if (prev) {
    if (count !== prev.count || count > 0) parts.push(`个数 ${prev.count}→${count}`);
    if (point !== prev.point || point !== 0) parts.push(`点数 ${prev.point}→${point}`);
    if (value !== prev.value || value !== 0) parts.push(`数值 ${prev.value}→${value}`);
    if (elapse && round !== prev.round) parts.push(`回合 ${prev.round}→${round}`);
  } else {
    if (count > 0) parts.push(`个数 ${count}`);
    if (point !== 0) parts.push(`点数 ${point}`);
    if (value !== 0) parts.push(`数值 ${value}`);
    if (!elapse) parts.push('永久');
    else if (round > 0) parts.push(`回合 ${round}`);
  }
  return parts.length ? `（${parts.join('，')}）` : '';
}

function createZeroProxy(target) {
  return new Proxy(target, {
    get(obj, key) {
      if (typeof key === 'symbol') return obj[key];
      return Object.hasOwn(obj, key) ? obj[key] : 0;
    },
    set(obj, key, val) {
      obj[key] = Math.floor(Number(val) || 0);
      return true;
    },
  });
}

function defaultStatBlock(v) {
  return { hp: v, atk: v, def: v, spk: v, spf: v, spd: v };
}

export class BattleEngine {
  constructor({ configStore, compiled, seed = 20260101, weatherId = 0, leftTeam, rightTeam, recordTimeline = false }) {
    this.configStore = configStore;
    this.compiled = compiled;
    this.rng = new DeterministicRng(seed);
    this.attrPipeline = new AttrPipeline(this);
    this.recordTimeline = Boolean(recordTimeline);
    this.timeline = [];
    this._pendingMoveEmit = null;

    this.initialSetup = structuredClone({
      seed: this.rng.initialSeed,
      weatherId: Number(weatherId || 0),
      leftTeam,
      rightTeam,
    });
    this.actionHistory = [];
    this.debugModified = false;

    this.nextInstanceId = 1;
    this.activeInstances = new Set();
    this.logs = [];
    this.nextLogId = 1;
    this._timelineLogCursor = 0;
    this.initialized = false;
    this.gameEndFired = false;
    this.phase = 'init'; // 'init' | 'waiting_input' | 'waiting_faint_switch' | 'ended'
    this.pendingFaintTeams = [];
    this.damageQueue = [];
    this.drainingDamageQueue = false;
    this.currentDamageContext = null;
    this.currentActionContext = null;
    this.activeSkillForAction = null; // { pid, skillId }
    this.replayingSkills = new Set();
    this.lastHpLossCapture = null;
    this.currentExecutingSource = null;

    this.arena = {
      round: 0,
      turn: 0,
      weatherId: Number(weatherId || 0),
      end: 0,
      nextMovePid: 0,
      appearedRecords: [],
      turnRecords: [],
      currentTurnRecord: null,
      eventRecords: [],
      sourceStack: [],
    };

    this.pets = [];
    this.petsByPid = new Map();
    this._initTeam(1, leftTeam);
    this._initTeam(2, rightTeam);

    // Build reusable bound extended functions
    this._extFnsCache = null;

    this._startBattle();
  }

  _initTeam(teamId, teamSpec) {
    const rawPets = teamSpec?.pets || [];
    if (!rawPets.length || rawPets.length > 6) {
      throw new Error(`队伍 ${teamId} 精灵数量必须为 1~6 只`);
    }
    rawPets.forEach((spec, idx) => {
      const monsterId = Number(spec.monsterId);
      const monster = this.configStore.dslConfig.monster(monsterId);
      const pid = teamId * 100 + (idx + 1);
      const isUltSkill = (sid) => {
        const cat = this.configStore.dslConfig.skill(Number(sid)).category;
        return cat === 80 || cat === 81;
      };
      let skillIds;
      if (Array.isArray(spec.normalSkillIds) || spec.ultimateSkillId !== undefined) {
        const normals = (spec.normalSkillIds || []).map(Number).filter(Boolean).slice(0, 4);
        const ult = Number(spec.ultimateSkillId || 0);
        skillIds = [...new Set([...normals, ...(ult > 0 ? [ult] : [])])];
      } else if (spec.skillIds?.length) {
        skillIds = [...new Set(spec.skillIds.map(Number).filter(Boolean))].slice(0, 5);
      } else {
        const learnable = (monster.moveIds || []).map(Number);
        const normals = learnable.filter(sid => !isUltSkill(sid)).slice(0, 4);
        const ult = learnable.find(sid => isUltSkill(sid)) || 0;
        skillIds = [...normals, ...(ult ? [ult] : [])];
      }
      const clampIv = (v) => Math.min(120, Math.max(0, Math.floor(Number(v ?? 120))));
      const clampEv = (v) => Math.min(255, Math.max(0, Math.floor(Number(v ?? 0))));
      const rawIv = { ...defaultStatBlock(120), ...(spec.iv || {}) };
      const rawEv = { ...defaultStatBlock(0), ...(spec.ev || {}) };
      const iv = {
        hp: clampIv(rawIv.hp), atk: clampIv(rawIv.atk), def: clampIv(rawIv.def),
        spk: clampIv(rawIv.spk), spf: clampIv(rawIv.spf), spd: clampIv(rawIv.spd),
      };
      const ev = {
        hp: clampEv(rawEv.hp), atk: clampEv(rawEv.atk), def: clampEv(rawEv.def),
        spk: clampEv(rawEv.spk), spf: clampEv(rawEv.spf), spd: clampEv(rawEv.spd),
      };
      const featureId = spec.featureId !== undefined ? Number(spec.featureId) : Number(monster.featureId || 0);
      const emblems = Array.isArray(spec.emblems)
        ? spec.emblems.map(Number).filter(Boolean)
        : (monster.emblemId ? [Number(monster.emblemId)] : []);
      const items = (spec.items || []).map(it => ({
        id: Number(it.id),
        name: this.configStore.dslConfig.item(Number(it.id)).name,
        count: Math.max(0, Math.floor(Number(it.count ?? 1))),
      })).filter(it => it.id > 0);

      const pet = {
        pid,
        team: teamId,
        position: idx === 0 ? 1 : 0,
        monsterId,
        name: spec.name || monster.name || `精灵${monsterId}`,
        sex: Number(spec.sex ?? 2),
        type1: Number(monster.type1 || 1),
        type2: Number(monster.type2 || 0),
        featureId,
        emblems,
        items,
        skillIds,
        skillVars: new Map(),
        buffs: [],
        alive: 1,
        hp: 0,
        mhp: 0,
        anger: 0,
        atkStage: 0,
        defStage: 0,
        spkStage: 0,
        spfStage: 0,
        spdStage: 0,
        accuracyStage: 0,
        evasionStage: 0,
        selectedSkillId: 0,
        selectedTargetPid: 0,
        init: Object.freeze({
          hp: Math.max(0, Math.floor(Number(spec.hp ?? 0))),
          mhp: Math.max(0, Math.floor(Number(spec.mhp ?? 0))),
          level: Math.min(100, Math.max(1, Math.floor(Number(spec.level ?? 100)))),
          height: Math.max(1, Math.floor(Number(spec.height ?? monster.height ?? 50))),
          weight: Math.max(1, Math.floor(Number(spec.weight ?? monster.weight ?? 50))),
          character: Number(spec.character ?? 1),
          iv: Object.freeze(iv),
          ev: Object.freeze(ev),
        }),
      };
      this.pets.push(pet);
      this.petsByPid.set(pid, pet);
      if (pet.position === 1) {
        this.arena.appearedRecords.push(Object.freeze({ round: 1, pid }));
      }
    });
  }

  log(kind, text, detail = null) {
    this.logs.push({
      id: this.nextLogId++,
      round: this.arena.round,
      turn: this.arena.turn,
      kind,
      text,
      ...(detail ? { detail } : {}),
    });
  }

  isGameEnded() {
    return this.arena.end !== 0;
  }

  getActivePet(team) {
    return this.pets.find(p => p.team === team && p.position === 1) || null;
  }

  getFightingPets() {
    return this.pets.filter(p => p.position > 0);
  }

  getOpponent(pet) {
    if (!pet) return null;
    return this.pets.find(p => p.team !== pet.team && p.position === 1) || null;
  }

  getSkillVarsObj(pet, skillId) {
    const sid = Number(skillId);
    if (!pet.skillVars.has(sid)) pet.skillVars.set(sid, Object.create(null));
    return pet.skillVars.get(sid);
  }

  _startBattle() {
    this.log('phase', `对战开始（随机种子：${this.rng.initialSeed}）`);
    this._fireGlobalHook('onGameStart');
    this.initialized = true;
    this.attrPipeline.invalidate();

    // Check if opening effects already ended the game
    if (this.isGameEnded()) {
      this._finishGame();
      return;
    }

    this._beginNextRound();
  }

  _beginNextRound() {
    if (this.isGameEnded()) {
      this._finishGame();
      return;
    }
    this.arena.round += 1;
    this.arena.turn = 0;
    this.arena.currentTurnRecord = null;
    this.attrPipeline.clearRoundLazy();
    for (const pet of this.pets) {
      pet.selectedSkillId = 0;
      pet.selectedTargetPid = 0;
    }
    this.log('round', `===== 第 ${this.arena.round} 回合开始 =====`);
    this._fireGlobalHook('onRoundStart');
    if (this.isGameEnded()) {
      this._finishGame();
      return;
    }
    this.phase = 'waiting_input';
    this._pushTimeline({ type: 'stateSync', reason: 'roundStart', round: this.arena.round });
  }

  /**
   * Submit actions for Team 1 and Team 2 and resolve the entire round.
   * Action shape:
   *   { type: 'skill', skillId: number, targetPid?: number }
   *   { type: 'switch', toPid: number }
   */
  submitRoundActions(leftAction, rightAction) {
    if (this.phase !== 'waiting_input') {
      throw new Error(`当前阶段为 ${this.phase}，无法提交回合行动`);
    }

    this.actionHistory.push({
      type: 'round',
      left: structuredClone(leftAction || { type: 'pass' }),
      right: structuredClone(rightAction || { type: 'pass' }),
    });

    const actions = [
      { team: 1, action: leftAction },
      { team: 2, action: rightAction },
    ];

    // 1. Handle voluntary switches first (left then right)
    for (const { team, action } of actions) {
      if (action?.type === 'switch') {
        this._executeSwitch(team, Number(action.toPid), 'switch');
        if (this.isGameEnded()) {
          this._finishGame();
          return this.getViewState();
        }
      }
    }

    // 2. Freeze skill selections
    for (const { team, action } of actions) {
      const active = this.getActivePet(team);
      if (!active || active.alive <= 0) continue;
      if (action?.type === 'skill' && Number(action.skillId) > 0) {
        active.selectedSkillId = Number(action.skillId);
        active.selectedTargetPid = Number(action.targetPid || 0);
        const skillName = this.configStore.sourceName('skill', active.selectedSkillId);
        this.log('input', `[${team === 1 ? '左方' : '右方'}] ${active.name} 选择技能「${skillName}」`);
      } else {
        active.selectedSkillId = 0;
        active.selectedTargetPid = 0;
        if (action?.type === 'pass') {
          this.log('input', `[${team === 1 ? '左方' : '右方'}] ${active.name} 选择空过`);
        }
      }
    }
    this.attrPipeline.invalidate();

    // 3. Action selection loop (`onTurnSelect`)
    let safety = 0;
    while (!this.isGameEnded() && safety < 24) {
      safety += 1;
      this.arena.nextMovePid = 0;
      this._fireGlobalHook('onTurnSelect');
      if (this.isGameEnded()) break;

      const movePid = Math.floor(Number(this.arena.nextMovePid || 0));
      const actor = this.petsByPid.get(movePid);
      if (!actor || actor.alive <= 0 || actor.position <= 0 || this._hasActedThisRound(movePid)) {
        break;
      }
      this._executeTurn(actor);
    }

    if (this.isGameEnded()) {
      this._finishGame();
      return this.getViewState();
    }

    // 4. Round end
    this.log('turn', `— 第 ${this.arena.round} 回合 · 回合结束 —`);
    this._fireGlobalHook('onRoundEnd');
    this.attrPipeline.clearRoundLazy();

    if (this.isGameEnded()) {
      this._finishGame();
      return this.getViewState();
    }

    // 5. Check if any active pet fainted and needs bench replacement
    this._checkFaintReplacements();
    if (this.phase === 'waiting_faint_switch') {
      this._pushTimeline({ type: 'stateSync', reason: 'roundEnd', round: this.arena.round });
    }
    return this.getViewState();
  }

  /** Replace a fainted active pet when phase === 'waiting_faint_switch'. */
  submitFaintSwitch(team, toPid) {
    if (this.phase !== 'waiting_faint_switch') {
      throw new Error(`当前阶段为 ${this.phase}，无需阵亡替补`);
    }
    const t = Number(team);
    if (!this.pendingFaintTeams.includes(t)) {
      throw new Error(`队伍 ${t} 当前不需要替换`);
    }
    this.actionHistory.push({ type: 'faintSwitch', team: t, toPid: Number(toPid) });
    this._executeSwitch(t, Number(toPid), 'faint');
    this.pendingFaintTeams = this.pendingFaintTeams.filter(x => x !== t);

    if (this.isGameEnded()) {
      this._finishGame();
      return this.getViewState();
    }
    if (this.pendingFaintTeams.length === 0) {
      this._beginNextRound();
    }
    return this.getViewState();
  }

  _checkFaintReplacements() {
    this.pendingFaintTeams = [];
    for (const team of [1, 2]) {
      const active = this.getActivePet(team);
      const hasBenchAlive = this.pets.some(p => p.team === team && p.position === 0 && p.alive > 0);
      if ((!active || active.alive <= 0) && hasBenchAlive) {
        this.pendingFaintTeams.push(team);
      }
    }
    if (this.pendingFaintTeams.length > 0) {
      this.phase = 'waiting_faint_switch';
      this.log('phase', `等待阵亡替补上场（${this.pendingFaintTeams.map(t => t === 1 ? '左方' : '右方').join('、')}）`);
    } else {
      this._beginNextRound();
    }
  }

  _executeSwitch(team, toPid, reason) {
    const outPet = this.getActivePet(team);
    const inPet = this.petsByPid.get(Number(toPid));
    if (!inPet || inPet.team !== team || inPet.position !== 0 || inPet.alive <= 0) {
      throw new Error(`无效的换场目标 pid=${toPid}`);
    }
    this.log('switch', `[${team === 1 ? '左方' : '右方'}] ${outPet ? `${outPet.name} 退场 → ` : ''}${inPet.name} 上场（${reason === 'faint' ? '阵亡补位' : '主动换场'}）`);

    if (outPet) {
      this._firePetChangeHook(outPet, 'out', reason, inPet);
      if (this.isGameEnded()) return;
      outPet.position = 0;
      outPet.selectedSkillId = 0;
      outPet.selectedTargetPid = 0;
    }

    inPet.position = 1;
    inPet.selectedSkillId = 0;
    inPet.selectedTargetPid = 0;
    this.arena.appearedRecords.push(Object.freeze({ round: this.arena.round || 1, pid: inPet.pid }));
    this.attrPipeline.invalidate();

    const timelineIdxBeforeIn = this.timeline.length;
    const preInLogs = this.recordTimeline ? this._drainTimelineLogs() : null;
    const preInState = this.recordTimeline ? this.getViewState() : null;

    this._firePetChangeHook(inPet, 'in', reason, null);

    if (this.recordTimeline) {
      const switchEventBase = {
        type: 'switch',
        side: team,
        outName: outPet ? outPet.name : '',
        inName: inPet.name,
        reason,
        round: this.arena.round,
      };
      if (this.timeline.length > timelineIdxBeforeIn) {
        // onPetChange('in') produced extra timeline frame(s) (e.g. entry damage/heal):
        // insert the switch frame BEFORE those frames so the incoming pet animates in first.
        this.timeline.splice(timelineIdxBeforeIn, 0, {
          ...switchEventBase,
          engineLogs: preInLogs || [],
          state: preInState,
        });
      } else {
        const postInLogs = this._drainTimelineLogs();
        this.timeline.push({
          ...switchEventBase,
          engineLogs: [...(preInLogs || []), ...postInLogs],
          state: this.getViewState(),
        });
      }
    }
  }

  _hasActedThisRound(pid) {
    for (let i = this.arena.turnRecords.length - 1; i >= 0; i -= 1) {
      const r = this.arena.turnRecords[i];
      if (r.round < this.arena.round) return false;
      if (r.round === this.arena.round && r.movePid === pid) return true;
    }
    return false;
  }

  _executeTurn(actor) {
    this.arena.turn += 1;
    this.attrPipeline.clearTurnLazy();

    const defaultTarget = (actor.selectedTargetPid > 0 ? this.petsByPid.get(actor.selectedTargetPid) : null)
      || this.getOpponent(actor);
    const initialSkillId = actor.selectedSkillId;
    const initialCfg = this.configStore.dslConfig.skill(initialSkillId);

    const record = {
      round: this.arena.round,
      turn: this.arena.turn,
      movePid: actor.pid,
      enemyPid: defaultTarget ? defaultTarget.pid : 0,
      skill: initialSkillId,
      selectedSkill: initialSkillId,
      category: initialCfg.category,
      attackDamage: -1,
      damage: -1,
      hit: -1,
      combo: -1,
      critical: -1,
      typeRate: 100,
    };
    this.arena.currentTurnRecord = record;

    let actionTarget = defaultTarget;
    let actionSkillId = initialSkillId;
    let actionBlocked = 0;
    const selfEngine = this;
    const actionEvent = {
      get target() { return actionTarget ? selfEngine.makePetView(actionTarget) : null; },
      set target(v) {
        const nextPid = v?.pid;
        const found = selfEngine.petsByPid.get(nextPid);
        if (found) {
          actionTarget = found;
          record.enemyPid = found.pid;
          selfEngine.attrPipeline.invalidate();
        }
      },
      get skillId() { return actionSkillId; },
      set skillId(v) {
        actionSkillId = Math.floor(Number(v) || 0);
        const cfg = selfEngine.configStore.dslConfig.skill(actionSkillId);
        record.skill = actionSkillId;
        record.category = cfg.category;
        selfEngine.attrPipeline.invalidate();
      },
      get blocked() { return actionBlocked; },
      set blocked(v) {
        actionBlocked = Math.floor(Number(v) || 0);
        selfEngine.attrPipeline.invalidate();
      },
    };

    this.currentActionContext = this._makeActionContext(actor, actionSkillId, record);
    const preAnger = actor.anger;
    this.log('turn', `— 第 ${this.arena.round} 回合 · 轮次 ${this.arena.turn}：${actor.name} 准备使用「${initialCfg.name}」`);

    // 1. onTurnStart (includes system:702 anger deduction & buff_cannot_act blocking)
    this._fireTurnHook('onTurnStart', actor, actionTarget, { actionEvent });
    if (this.isGameEnded()) {
      this._archiveTurnRecord(record);
      return;
    }

    const postCostAnger = actor.anger;

    // Update currentActionContext with final skillId/target after onTurnStart
    this.currentActionContext = this._makeActionContext(actor, actionSkillId, record);
    const finalSkillCfg = this.configStore.dslConfig.skill(actionSkillId);
    const isSkillSubstituted = actionSkillId > 0 && initialSkillId > 0 && actionSkillId !== initialSkillId;
    const skillLogName = isSkillSubstituted
      ? `${finalSkillCfg.name}（${initialCfg.name}）`
      : finalSkillCfg.name;
    if (isSkillSubstituted) {
      this.log('action', `${actor.name} 使用「${skillLogName}」`);
    }

    if (actionBlocked !== 0) {
      this.log('action', `${actor.name} 无法行动（被拦截）`);
      this._pushTimeline({ type: 'blocked', side: actor.team, actorName: actor.name });
    } else if (actionSkillId > 0 && actionTarget) {
      this.activeSkillForAction = { pid: actor.pid, skillId: actionSkillId, logName: skillLogName };
      this.attrPipeline.invalidate();
      this._pendingMoveEmit = {
        emitted: false,
        side: actor.team,
        actorName: actor.name,
        skillId: actionSkillId,
        skillName: finalSkillCfg.name,
        category: finalSkillCfg.category,
        preAnger,
        postCostAnger,
        record,
        damages: [],
        hpChanges: [],
      };
      try {
        this._executeSkillDefault(actor, actionTarget, actionSkillId, record);
      } finally {
        this.activeSkillForAction = null;
        this.attrPipeline.invalidate();
        this._flushPendingMove();
        this._pendingMoveEmit = null;
      }
    }

    if (this.isGameEnded()) {
      this._archiveTurnRecord(record);
      return;
    }

    // 2. onTurnEnd (runs even if blocked!)
    this._fireTurnHook('onTurnEnd', actor, actionTarget, {});
    this._archiveTurnRecord(record);
    this.attrPipeline.clearTurnLazy();
    if (this._timelineLogCursor < this.logs.length) {
      this._pushTimeline({ type: 'stateSync', reason: 'turnEnd', round: this.arena.round });
    }
  }

  _archiveTurnRecord(record) {
    this.arena.turnRecords.push(Object.freeze({ ...record }));
    this.arena.currentTurnRecord = null;
    this.currentActionContext = null;
  }

  _executeSkillDefault(actor, target, skillId, record) {
    // Phase A: system:703 (hit & combo determination on onSkillDefault(self, any))
    const sys703 = this._collectSystemBlocks('onSkillDefault', b => b.sourceId === 703);
    for (const block of sys703) {
      if (this.isGameEnded()) return;
      this._runCandidate(this._makeSystemCandidate(block, actor, target), {});
    }
    if (this.isGameEnded()) return;

    const didHit = record.hit > 0;
    const skillName = this._activeSkillLogName(skillId);
    if (!didHit) {
      this.log('action', `${actor.name} 的「${skillName}」未命中！`);
    } else {
      this.log('action', `${actor.name} 的「${skillName}」命中（连击 ${Math.max(1, record.combo)}）`);
      // Phase B1: system:704 (attack damage)
      const sys704 = this._collectSystemBlocks('onSkillDefault', b => b.sourceId === 704);
      for (const block of sys704) {
        if (this.isGameEnded()) return;
        this._runCandidate(this._makeSystemCandidate(block, actor, target), {});
      }
      if (this.isGameEnded()) return;

      // Phase B2: Skill bonus channels (fixed / percent / pure) from onDamageAttr(this, dealt, ch, calculate)
      const compiledSkill = this.compiled.getSource('skill', skillId);
      if (compiledSkill) {
        for (const ch of ['fixed', 'percent', 'pure']) {
          if (this.isGameEnded()) return;
          const hasCh = compiledSkill.blocks.some(b => b.hook === 'onDamageAttr' && b.args.target === 'this' && b.args.stage === 'calculate' && b.args.channel === ch);
          if (hasCh) {
            this.dealHurt(actor, target, 0, ch, { category: DEFAULT_HURT_CATEGORY[ch] });
          }
        }
      }
      if (this.isGameEnded()) return;

      // Phase B3: system:705 (hit anger reward)
      const sys705 = this._collectSystemBlocks('onSkillDefault', b => b.sourceId === 705);
      for (const block of sys705) {
        if (this.isGameEnded()) return;
        this._runCandidate(this._makeSystemCandidate(block, actor, target), {});
      }
      if (this.isGameEnded()) return;
    }

    // Phase C: External onSkillDefault blocks matching `when` (any + hit/miss + critical)
    const allowedWhens = new Set(['any', didHit ? 'hit' : 'miss']);
    if (didHit && record.critical > 0) allowedWhens.add('critical');

    const candidates = this._collectSkillDefaultExternalCandidates(actor, target, skillId, allowedWhens);
    for (const cand of candidates) {
      if (this.isGameEnded()) return;
      if (!this._isCandidateStillValid(cand)) continue;
      this._runCandidate(cand, {});
    }
  }

  /** Native `replaySkillEffects(skillId)` — replays another skill's `onSkillDefault(this, hit/any)` blocks. */
  replaySkillEffects(actor, target, skillId) {
    const sid = Math.floor(Number(skillId) || 0);
    if (sid <= 0 || this.replayingSkills.has(sid)) return;
    const compiledSkill = this.compiled.getSource('skill', sid);
    if (!compiledSkill) return;
    this.replayingSkills.add(sid);
    this.log('action', `${actor.name} 重现技能「${compiledSkill.name}」的效果`);
    try {
      const record = this.arena.currentTurnRecord;
      const didHit = !record || record.hit > 0;
      const allowedWhens = new Set(['any', didHit ? 'hit' : 'miss']);
      if (didHit && record?.critical > 0) allowedWhens.add('critical');
      for (const block of compiledSkill.blocks) {
        if (this.isGameEnded()) break;
        if (block.hook !== 'onSkillDefault' || block.args.target !== 'this') continue;
        if (!allowedWhens.has(block.args.when)) continue;
        const cand = {
          block,
          ownerPet: actor,
          selfPet: actor,
          oppoPet: target,
          skillId: sid,
          instanceKey: `replay:${actor.pid}:${block.id}`,
          sourceObj: { skill: sid, pid: actor.pid },
        };
        this._runCandidate(cand, {});
      }
    } finally {
      this.replayingSkills.delete(sid);
    }
  }

  _finishGame() {
    if (this.gameEndFired) return;
    this.gameEndFired = true;
    this.phase = 'ended';
    const label = this.arena.end === 1 ? '左方胜利' : this.arena.end === 2 ? '右方胜利' : '平局';
    this.log('end', `===== 对局结束：${label} =====`);
    this._fireGlobalHook('onGameEnd', { ignoreEnd: true });
    this.attrPipeline.clearRoundLazy();
    this._pushTimeline({ type: 'end', winner: this.arena.end });
  }

  // =========================================================================
  // State Changes (`onStateChange`: before -> clamp -> write -> after)
  // =========================================================================
  changePetState(pet, attr, op, rawAmount, { sideEffect = 0 } = {}) {
    if (this.attrPipeline.isReadOnly) {
      throw new Error(`只读属性计算中禁止修改精灵状态：${attr}`);
    }
    const field = ATTR_TO_PET_FIELD[attr];
    if (!field) return 0;

    const pushed = this.currentExecutingSource;
    if (pushed) this.arena.sourceStack.push(pushed);
    try {
      return this._changePetStateInner(pet, attr, field, op, rawAmount, sideEffect);
    } finally {
      if (pushed) this.arena.sourceStack.pop();
    }
  }

  _changePetStateInner(pet, attr, field, op, rawAmount, sideEffect) {
    const before = pet[field];
    const amt = Number(rawAmount);

    // 1. `phase = before` modifies either the delta (`add`/`sub`) or target value (`set`)
    let effective = amt;
    const beforeCands = this._collectStateChangeCandidates(pet, attr, op, 'before');
    const stateCtx = Object.freeze({ before, sideEffect });
    for (const cand of beforeCands) {
      if (this.isGameEnded()) break;
      if (!this._isCandidateStillValid(cand)) continue;
      const regs = [];
      this._runCandidate(cand, {
        eventStateChange: stateCtx,
        changeAttr: (cOp, second, third) => regs.push(parseChangeAttrCall(cOp, second, third)),
      });
      for (const reg of regs) {
        if (reg.conditionFn && !reg.conditionFn(effective)) continue;
        if (reg.isLazy) {
          const res = this._runLazyCallback(cand, reg.lazyFn, effective, { eventStateChange: stateCtx });
          if (res?.ok) effective = applyAttrOp(effective, reg.op, res.value);
        } else {
          const operand = reg.valueFn ? Number(reg.valueFn(effective)) : Number(reg.amount);
          effective = applyAttrOp(effective, reg.op, operand);
        }
      }
    }

    // 2. Compute candidate final value & run `phase = clamp` (`op = set`)
    let candidate = op === 'add' ? before + effective : op === 'sub' ? before - effective : effective;
    const clampCands = this._collectStateChangeCandidates(pet, attr, 'set', 'clamp');
    for (const cand of clampCands) {
      const regs = [];
      this._runCandidate(cand, {
        eventStateChange: stateCtx,
        changeAttr: (cOp, second, third) => regs.push(parseChangeAttrCall(cOp, second, third)),
      });
      for (const reg of regs) {
        if (reg.isLazy) continue;
        if (reg.conditionFn && !reg.conditionFn(candidate)) continue;
        const operand = reg.valueFn ? Number(reg.valueFn(candidate)) : Number(reg.amount);
        candidate = applyAttrOp(candidate, reg.op, operand);
      }
    }

    const after = Math.floor(candidate);
    pet[field] = after;
    this.attrPipeline.invalidate();

    // Capture exact non-negative HP loss & hurt-anger gain for unified damage log (`system:301` / `system:302`)
    const curSysId = this.currentExecutingSource?.system || 0;
    const isHurtHpApply = attr === 'hp' && op === 'sub'
      && this.lastHpLossCapture && this.lastHpLossCapture.pid === pet.pid
      && curSysId === 301;
    const isHurtAngerGain = attr === 'anger' && op === 'add'
      && this.lastHpLossCapture && this.lastHpLossCapture.pid === pet.pid
      && curSysId === 302;

    if (isHurtHpApply) {
      const lost = Math.max(Math.max(before, 0) - Math.max(after, 0), 0);
      this.lastHpLossCapture.lost = lost;
      this.lastHpLossCapture.hpChanged = after !== before;
      this.lastHpLossCapture.before = before;
      this.lastHpLossCapture.after = after;
    } else if (isHurtAngerGain && after !== before) {
      this.lastHpLossCapture.angerChanged = true;
      this.lastHpLossCapture.angerBefore = before;
      this.lastHpLossCapture.angerAfter = after;
      this.lastHpLossCapture.angerGain = after - before;
    }

    if (after !== before) {
      if (attr === 'alive') {
        this.log('state', `${pet.name} ${after <= 0 ? '阵亡！' : '复活！'}`);
      } else if (attr !== 'mhp' && !isHurtHpApply && !isHurtAngerGain) {
        const label = STATE_ATTR_LABELS[attr] || attr;
        const effVal = Math.floor(effective);
        const srcName = this._inferSourceLabel('');
        const detail = srcName ? `${op} ${effVal}，${srcName}` : `${op} ${effVal}`;
        this.log('state', `${pet.name} ${label} ${before}→${after}（${detail}）`);
        if (attr === 'hp' && this.initialized && !isHurtHpApply) {
          const diff = after - before;
          if (this._pendingMoveEmit && !this._pendingMoveEmit.emitted) {
            // Inside skillDefault: fold heal popups into the unified move frame; direct HP loss updates bar smoothly without popup
            if (pet.position > 0 && diff > 0) {
              this._recordPendingMoveHpChange(pet.team, 'Heal', diff);
            }
          } else {
            this._pushTimeline({
              type: 'extraHp',
              side: pet.team,
              pid: pet.pid,
              petName: pet.name,
              position: pet.position,
              changeHp: diff,
              isDamage: false,
              label: srcName || (diff > 0 ? '体力回复' : '体力减少'),
            });
          }
        }
      }

      // 3. `phase = after` (skip system:203 ending check while initializing)
      if (!this.isGameEnded()) {
        const afterCands = this._collectStateChangeCandidates(pet, attr, op, 'after');
        for (const cand of afterCands) {
          if (this.isGameEnded()) break;
          if (!this.initialized && cand.block.sourceKind === 'system' && cand.block.sourceId === 203) continue;
          if (!this._isCandidateStillValid(cand)) continue;
          this._runCandidate(cand, { eventStateChange: stateCtx });
        }
      }
    }

    return after - before;
  }

  // =========================================================================
  // Buff Changes (`onBuffChange`: before(blocked/maxCount/maxPoint/count/point/value/round) -> write -> after(start/change/end))
  // =========================================================================
  _makeEventBuff(pet, buffId, fields) {
    return Object.freeze({
      id: buffId,
      targetPid: pet.pid,
      beforeRound: fields.beforeRound ?? 0,
      beforeCount: fields.beforeCount ?? 0,
      beforePoint: fields.beforePoint ?? 0,
      beforeValue: fields.beforeValue ?? 0,
      round: fields.round ?? 0,
      count: fields.count ?? 0,
      point: fields.point ?? 0,
      value: fields.value ?? 0,
      maxCount: fields.maxCount ?? 0,
      maxPoint: fields.maxPoint ?? 0,
      reason: fields.reason || 'attach',
      abnormal: (buffId >= 1 && buffId <= 999) ? 1 : 0,
      negative: (buffId >= 1000 && buffId <= 1999) ? 1 : 0,
    });
  }

  _runBuffBeforeAttr(pet, buffId, when, attr, initialVal, eventBuff, liveBuff) {
    let cur = initialVal;
    const cands = this._collectBuffChangeCandidates(pet, buffId, when, 'before', attr, eventBuff.reason, liveBuff);
    for (const cand of cands) {
      if (this.isGameEnded()) break;
      const regs = [];
      this._runCandidate(cand, {
        eventBuff,
        changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
      });
      for (const reg of regs) {
        if (reg.conditionFn && !reg.conditionFn(cur)) continue;
        if (reg.isLazy) {
          const res = this._runLazyCallback(cand, reg.lazyFn, cur, { eventBuff });
          if (res?.ok) cur = applyAttrOp(cur, reg.op, res.value);
        } else {
          const operand = reg.valueFn ? Number(reg.valueFn(cur)) : Number(reg.amount);
          cur = applyAttrOp(cur, reg.op, operand);
        }
      }
    }
    return Math.floor(cur);
  }

  _withCallerOnStack(fn) {
    const pushed = this.currentExecutingSource;
    if (pushed) this.arena.sourceStack.push(pushed);
    try {
      return fn();
    } finally {
      if (pushed) this.arena.sourceStack.pop();
    }
  }

  attachBuff(targetPet, buffId, opts = {}, sourcePet = null) {
    if (this.attrPipeline.isReadOnly) {
      throw new Error(`只读属性计算中禁止施加印记：${buffId}`);
    }
    return this._withCallerOnStack(() => this._attachBuffInner(targetPet, buffId, opts, sourcePet));
  }

  _attachBuffInner(targetPet, buffId, opts = {}, sourcePet = null) {
    const id = Number(buffId);
    const cfg = this.configStore.dslConfig.buff(id);
    const existing = targetPet.buffs.find(b => b.id === id && !b.removed) || null;
    const isNew = !existing;
    const reason = isNew ? 'attach' : 'refresh';
    const beforeRound = existing ? existing.round : 0;
    const beforeCount = existing ? existing.count : 0;
    const beforePoint = existing ? existing.point : 0;
    const beforeValue = existing ? existing.value : 0;

    const hasRound = opts != null && Object.hasOwn(opts, 'round') && opts.round !== undefined;
    const hasCount = opts != null && Object.hasOwn(opts, 'count') && opts.count !== undefined;
    const hasPoint = opts != null && Object.hasOwn(opts, 'point') && opts.point !== undefined;
    const hasValue = opts != null && Object.hasOwn(opts, 'value') && opts.value !== undefined;

    const roundOp = opts?.roundOp || cfg.roundMerge || 'set';
    const countOp = opts?.countOp || cfg.countMerge || 'add';
    const pointOp = opts?.pointOp || cfg.pointMerge || 'add';
    const valueOp = opts?.valueOp || cfg.valueMerge || 'set';

    const countTouched = hasCount || (!hasPoint && !hasValue && countOp === 'add');
    const mergedCountInit = countTouched
      ? applyBuffMerge(beforeCount, hasCount ? Math.floor(Number(opts.count)) : 1, countOp)
      : beforeCount;
    const mergedPointInit = hasPoint
      ? applyBuffMerge(beforePoint, Math.floor(Number(opts.point)), pointOp)
      : beforePoint;
    const mergedValueInit = hasValue
      ? applyBuffMerge(beforeValue, Math.floor(Number(opts.value)), valueOp)
      : beforeValue;
    const rawRoundInit = isNew
      ? (hasRound ? Math.floor(Number(opts.round)) : 0)
      : (hasRound
        ? applyBuffMerge(beforeRound, Math.floor(Number(opts.round)), roundOp)
        : (cfg.defaultRound > 0 ? applyBuffMerge(beforeRound, cfg.defaultRound, roundOp) : beforeRound));

    // 1. Immunity / block check (`attr = 'blocked'`)
    const baseEv = this._makeEventBuff(targetPet, id, {
      beforeRound, beforeCount, beforePoint, beforeValue,
      round: rawRoundInit, count: mergedCountInit, point: mergedPointInit, value: mergedValueInit,
      maxCount: cfg.maxCount, maxPoint: cfg.maxPoint, reason,
    });
    const blocked = this._runBuffBeforeAttr(targetPet, id, 'attach', 'blocked', 0, baseEv, existing);
    if (blocked > 0) {
      this.log('buff', `${targetPet.name} 免疫印记「${cfg.name}」`);
      return 0;
    }

    // 2. Resolve dynamic `maxCount` and `maxPoint`
    const maxCount = Math.max(0, this._runBuffBeforeAttr(targetPet, id, 'attach', 'maxCount', cfg.maxCount, baseEv, existing));
    const maxPoint = Math.max(0, this._runBuffBeforeAttr(targetPet, id, 'attach', 'maxPoint', cfg.maxPoint, baseEv, existing));

    // 3. Resolve `count`, `point`, `value`
    let nextCount = beforeCount;
    if (countTouched) {
      const countEv = this._makeEventBuff(targetPet, id, {
        beforeRound, beforeCount, beforePoint, beforeValue,
        round: rawRoundInit, count: mergedCountInit, point: mergedPointInit, value: mergedValueInit,
        maxCount, maxPoint, reason,
      });
      nextCount = Math.max(0, this._runBuffBeforeAttr(targetPet, id, 'attach', 'count', mergedCountInit, countEv, existing));
      if (isNew && nextCount <= 0 && !hasPoint && !hasValue) {
        this.log('buff', `${targetPet.name} 未获得印记「${cfg.name}」`);
        return 0;
      }
    }

    let nextPoint = beforePoint;
    if (hasPoint) {
      const pointEv = this._makeEventBuff(targetPet, id, {
        beforeRound, beforeCount, beforePoint, beforeValue,
        round: rawRoundInit, count: nextCount, point: mergedPointInit, value: mergedValueInit,
        maxCount, maxPoint, reason,
      });
      nextPoint = this._runBuffBeforeAttr(targetPet, id, 'attach', 'point', mergedPointInit, pointEv, existing);
      if (isNew && nextPoint <= 0 && !countTouched && !hasValue) {
        this.log('buff', `${targetPet.name} 未获得印记「${cfg.name}」`);
        return 0;
      }
    }

    let nextValue = beforeValue;
    if (hasValue) {
      const valueEv = this._makeEventBuff(targetPet, id, {
        beforeRound, beforeCount, beforePoint, beforeValue,
        round: rawRoundInit, count: nextCount, point: nextPoint, value: mergedValueInit,
        maxCount, maxPoint, reason,
      });
      nextValue = this._runBuffBeforeAttr(targetPet, id, 'attach', 'value', mergedValueInit, valueEv, existing);
    }

    // 4. Resolve `round` (on new attach, system:204 fills defaultRound when <= 0; on refresh, runs `when = 'change'`)
    const roundEv = this._makeEventBuff(targetPet, id, {
      beforeRound, beforeCount, beforePoint, beforeValue,
      round: rawRoundInit, count: nextCount, point: nextPoint, value: nextValue,
      maxCount, maxPoint, reason,
    });
    const nextRound = Math.max(0, this._runBuffBeforeAttr(targetPet, id, isNew ? 'attach' : 'change', 'round', rawRoundInit, roundEv, existing));

    let inst = existing;
    if (isNew) {
      inst = {
        instanceId: this.nextInstanceId++,
        id,
        name: cfg.name,
        elapse: cfg.elapse,
        defaultRound: cfg.defaultRound,
        maxCount,
        maxPoint,
        roundMerge: cfg.roundMerge,
        countMerge: cfg.countMerge,
        pointMerge: cfg.pointMerge,
        valueMerge: cfg.valueMerge,
        sourcePid: sourcePet ? sourcePet.pid : targetPet.pid,
        round: nextRound,
        count: nextCount,
        point: nextPoint,
        value: nextValue,
        vars: Object.create(null),
        removed: false,
      };
      targetPet.buffs.push(inst);
      this.log('buff', `${targetPet.name} 获得印记「${cfg.name}」${formatBuffSummaryParts(inst)}`);
    } else {
      const prev = { round: beforeRound, count: beforeCount, point: beforePoint, value: beforeValue };
      inst.round = nextRound;
      inst.count = nextCount;
      inst.point = nextPoint;
      inst.value = nextValue;
      inst.maxCount = maxCount;
      inst.maxPoint = maxPoint;
      this.log('buff', `${targetPet.name} 刷新印记「${cfg.name}」${formatBuffSummaryParts(inst, prev)}`);
    }
    this.attrPipeline.invalidate();

    // 5. Fire `onBuffChange(after)`: `start` (if new) and `change`
    const afterEv = this._makeEventBuff(targetPet, id, {
      beforeRound, beforeCount, beforePoint, beforeValue,
      round: inst.round, count: inst.count, point: inst.point, value: inst.value,
      maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason,
    });
    if (isNew && !this.isGameEnded()) {
      this._fireBuffAfterHook(targetPet, inst, 'start', afterEv);
    }
    if (!this.isGameEnded() && !inst.removed) {
      this._fireBuffAfterHook(targetPet, inst, 'change', afterEv);
    }
    return 1;
  }

  consumeBuff(targetPet, buffId, opts = {}) {
    if (this.attrPipeline.isReadOnly) {
      throw new Error(`只读属性计算中禁止消耗印记：${buffId}`);
    }
    return this._withCallerOnStack(() => this._consumeBuffInner(targetPet, buffId, opts));
  }

  _consumeBuffInner(targetPet, buffId, opts = {}) {
    const id = Number(buffId);
    const inst = targetPet.buffs.find(b => b.id === id && !b.removed);
    if (!inst) return 0;

    const hasCount = opts != null && Object.hasOwn(opts, 'count') && opts.count !== undefined;
    const hasPoint = opts != null && Object.hasOwn(opts, 'point') && opts.point !== undefined;
    const before = { beforeRound: inst.round, beforeCount: inst.count, beforePoint: inst.point, beforeValue: inst.value };

    if (!hasCount && !hasPoint) {
      const field = inst.count > 0 ? 'count' : (inst.point > 0 ? 'point' : null);
      const consumed = field ? inst[field] : 1;
      if (field) inst[field] = 0;
      this.attrPipeline.invalidate();
      const unit = field === 'point' ? '点数' : field === 'count' ? '个数' : '印记';
      this.log('buff', `${targetPet.name} 清空印记「${inst.name}」（消耗${unit} ${consumed}）`);
      this._removeBuffInstance(targetPet, inst, field === 'point' ? 'point' : 'count', before);
      return consumed;
    }

    const field = hasPoint ? 'point' : 'count';
    const req = Math.floor(Number(opts[field]));
    if (!(req > 0) || inst[field] < req) return 0;
    inst[field] -= req;
    this.attrPipeline.invalidate();
    const unit = field === 'point' ? '点' : '个';
    this.log('buff', `${targetPet.name} 消耗印记「${inst.name}」${req}${unit}（剩余 ${inst[field]}）`);
    if (inst[field] <= 0) {
      this._removeBuffInstance(targetPet, inst, field, before);
    } else {
      const ev = this._makeEventBuff(targetPet, id, {
        ...before, round: inst.round, count: inst.count, point: inst.point, value: inst.value,
        maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'consume',
      });
      this._fireBuffAfterHook(targetPet, inst, 'change', ev);
    }
    return req;
  }

  removeBuff(targetPet, buffId) {
    if (this.attrPipeline.isReadOnly) {
      throw new Error(`只读属性计算中禁止移除印记：${buffId}`);
    }
    return this._withCallerOnStack(() => {
      const id = Number(buffId);
      const inst = targetPet.buffs.find(b => b.id === id && !b.removed);
      if (!inst) return;
      this._removeBuffInstance(targetPet, inst, 'remove', {
        beforeRound: inst.round, beforeCount: inst.count, beforePoint: inst.point, beforeValue: inst.value,
      });
    });
  }

  setBuffField(targetPet, buffId, field, rawVal) {
    if (this.attrPipeline.isReadOnly) {
      throw new Error(`只读属性计算中禁止修改印记字段：${field}`);
    }
    const id = Number(buffId);
    const inst = targetPet.buffs.find(b => b.id === id && !b.removed);
    if (!inst) return;
    const before = { beforeRound: inst.round, beforeCount: inst.count, beforePoint: inst.point, beforeValue: inst.value };
    let nextVal = Math.floor(Number(rawVal));

    if (field === 'count') {
      const baseEv = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: nextVal, point: inst.point, value: inst.value, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
      const maxCount = Math.max(0, this._runBuffBeforeAttr(targetPet, id, 'change', 'maxCount', inst.maxCount, baseEv, inst));
      const countEv = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: nextVal, point: inst.point, value: inst.value, maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
      nextVal = Math.max(0, this._runBuffBeforeAttr(targetPet, id, 'change', 'count', nextVal, countEv, inst));
      inst.maxCount = maxCount;
      inst.count = nextVal;
      this.attrPipeline.invalidate();
      if (inst.count <= 0) {
        this._removeBuffInstance(targetPet, inst, 'count', before);
      } else if (inst.count !== before.beforeCount) {
        const ev = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: inst.count, point: inst.point, value: inst.value, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
        this._fireBuffAfterHook(targetPet, inst, 'change', ev);
      }
    } else if (field === 'point') {
      const baseEv = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: inst.count, point: nextVal, value: inst.value, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
      const maxPoint = Math.max(0, this._runBuffBeforeAttr(targetPet, id, 'change', 'maxPoint', inst.maxPoint, baseEv, inst));
      const pointEv = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: inst.count, point: nextVal, value: inst.value, maxCount: inst.maxCount, maxPoint, reason: 'refresh' });
      nextVal = this._runBuffBeforeAttr(targetPet, id, 'change', 'point', nextVal, pointEv, inst);
      inst.maxPoint = maxPoint;
      inst.point = nextVal;
      this.attrPipeline.invalidate();
      if (inst.point <= 0) {
        this._removeBuffInstance(targetPet, inst, 'point', before);
      } else if (inst.point !== before.beforePoint) {
        const ev = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: inst.count, point: inst.point, value: inst.value, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
        this._fireBuffAfterHook(targetPet, inst, 'change', ev);
      }
    } else if (field === 'value') {
      const valEv = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: inst.count, point: inst.point, value: nextVal, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
      nextVal = this._runBuffBeforeAttr(targetPet, id, 'change', 'value', nextVal, valEv, inst);
      inst.value = nextVal;
      this.attrPipeline.invalidate();
      if (inst.value !== before.beforeValue) {
        const ev = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: inst.count, point: inst.point, value: inst.value, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
        this._fireBuffAfterHook(targetPet, inst, 'change', ev);
      }
    } else if (field === 'round') {
      const roundEv = this._makeEventBuff(targetPet, id, { ...before, round: nextVal, count: inst.count, point: inst.point, value: inst.value, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
      nextVal = Math.max(0, this._runBuffBeforeAttr(targetPet, id, 'change', 'round', nextVal, roundEv, inst));
      inst.round = nextVal;
      this.attrPipeline.invalidate();
      if (inst.round <= 0 && before.beforeRound > 0) {
        this._removeBuffInstance(targetPet, inst, 'round', before);
      } else if (inst.round !== before.beforeRound) {
        const ev = this._makeEventBuff(targetPet, id, { ...before, round: inst.round, count: inst.count, point: inst.point, value: inst.value, maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason: 'refresh' });
        this._fireBuffAfterHook(targetPet, inst, 'change', ev);
      }
    }
  }

  _removeBuffInstance(targetPet, inst, reason, { beforeRound, beforeCount, beforePoint = 0, beforeValue = 0 }) {
    if (inst.removed) return;
    const snapshot = { ...inst, round: beforeRound, count: beforeCount, point: beforePoint, value: beforeValue };
    inst.removed = true;
    inst.round = 0;
    inst.count = 0;
    inst.point = 0;
    inst.value = 0;
    targetPet.buffs = targetPet.buffs.filter(b => b !== inst);
    this.attrPipeline.invalidate();
    this.log('buff', `${targetPet.name} 印记「${inst.name}」消失（原因：${reason}）`);

    if (!this.isGameEnded()) {
      const ev = this._makeEventBuff(targetPet, inst.id, {
        beforeRound, beforeCount, beforePoint, beforeValue,
        round: beforeRound, count: beforeCount, point: beforePoint, value: beforeValue,
        maxCount: inst.maxCount, maxPoint: inst.maxPoint, reason,
      });
      this._fireBuffAfterHook(targetPet, snapshot, 'end', ev, { endSnapshot: snapshot });
    }
  }

  _fireBuffAfterHook(targetPet, instOrSnap, when, eventBuff, { endSnapshot = null } = {}) {
    const cands = this._collectBuffChangeCandidates(targetPet, instOrSnap.id, when, 'after', 'none', eventBuff.reason, instOrSnap, endSnapshot);
    for (const cand of cands) {
      if (this.isGameEnded()) break;
      if (cand.block.args.target !== 'this' && !this._isCandidateStillValid(cand)) continue;
      this._runCandidate(cand, { eventBuff });
    }
  }

  // =========================================================================
  // 8-Stage Damage Pipeline (`onDamageAttr`) + FIFO Damage Queue
  // =========================================================================
  dealHurt(sourcePet, targetPet, rawAmount, rawChannel, fifthArg, sixthArg) {
    if (this.attrPipeline.isReadOnly) {
      throw new Error('只读属性计算中禁止发起伤害结算');
    }
    if (!targetPet || targetPet.alive <= 0) return 0;

    // Normalize `channel` (note: inside buff effects `buff` variable is BuffContext!)
    let channel = rawChannel;
    let sourceBuffId = 0;
    if (channel && typeof channel === 'object' && 'id' in channel) {
      sourceBuffId = Number(channel.id || 0);
      channel = 'buff';
    } else {
      channel = String(channel || 'fixed');
    }

    // Parse optional category / critical / ignoreShield
    let opts = {};
    if (typeof fifthArg === 'number') {
      opts.category = fifthArg;
      if (sixthArg && typeof sixthArg === 'object') opts = { ...opts, ...sixthArg };
    } else if (fifthArg && typeof fifthArg === 'object') {
      opts = { ...fifthArg };
    }

    if (channel === 'buff' && !sourceBuffId) {
      const top = this.currentExecutingSource || this.arena.sourceStack.at(-1);
      if (top?.buff) sourceBuffId = top.buff;
    }

    const category = opts.category !== undefined
      ? Number(opts.category)
      : (channel === 'attack' && this.currentActionContext
        ? (this.currentActionContext.category === 80 || this.currentActionContext.category === 81 ? 3 : this.currentActionContext.category)
        : (DEFAULT_HURT_CATEGORY[channel] || 21));

    let damageSourceLabel = '';
    if (channel === 'buff' && sourceBuffId > 0) {
      damageSourceLabel = this.configStore.sourceName('buff', sourceBuffId) || '';
    } else if (channel === 'attack' && this.currentActionContext?.id > 0) {
      damageSourceLabel = this._activeSkillLogName(this.currentActionContext.id) || '';
    } else {
      damageSourceLabel = this._inferNonSystemSourceLabel('');
      if (!damageSourceLabel && this.currentActionContext?.id > 0) {
        damageSourceLabel = this._activeSkillLogName(this.currentActionContext.id) || '';
      }
    }

    const item = {
      sourcePet,
      targetPet,
      sourcePid: sourcePet ? sourcePet.pid : 0,
      targetPid: targetPet.pid,
      sourceBuffId,
      sourceLabel: damageSourceLabel,
      channel,
      category,
      petTypes: opts.petTypes || (channel === 'attack' && this.currentActionContext ? [this.currentActionContext.petType] : []),
      critical: Number(opts.critical || 0),
      ignoreShield: Number(opts.ignoreShield || 0),
      reflected: Number(opts.reflected || (channel === 'reflect' ? 1 : 0)),
      split: Number(opts.split || 0),
      baseDamage: Math.max(0, Number(rawAmount || 0)),
    };

    const pushed = this.currentExecutingSource;
    if (pushed) this.arena.sourceStack.push(pushed);
    let actualLost = 0;
    try {
      actualLost = this._settleSingleDamage(item);

      // Drain any FIFO derived damages queued by splitHurt / reflectHurt during settlement
      if (!this.drainingDamageQueue && this.damageQueue.length > 0) {
        this.drainingDamageQueue = true;
        try {
          while (this.damageQueue.length > 0 && !this.isGameEnded()) {
            const nextItem = this.damageQueue.shift();
            this._settleSingleDamage(nextItem);
          }
        } finally {
          this.damageQueue.length = 0;
          this.drainingDamageQueue = false;
        }
      }
    } finally {
      if (pushed) this.arena.sourceStack.pop();
    }

    return actualLost;
  }

  enqueueDerivedDamage(item) {
    this.damageQueue.push(item);
  }

  _settleSingleDamage(item) {
    if (this.isGameEnded() || !item.targetPet || item.targetPet.alive <= 0) return 0;

    let cur = item.baseDamage;
    let rawDamage = 0;
    let finalDamage = 0;
    let blockedTotal = 0;

    const makeEventDamage = () => Object.freeze({
      sourcePid: item.sourcePid,
      targetPid: item.targetPid,
      ...(item.sourceBuffId ? { sourceBuffId: item.sourceBuffId } : {}),
      channel: item.channel,
      category: item.category,
      petTypes: item.petTypes,
      critical: item.critical,
      ignoreShield: item.ignoreShield,
      reflected: item.reflected,
      split: item.split,
      baseDamage: Math.floor(item.baseDamage),
      rawDamage: Math.floor(rawDamage),
      damage: Math.floor(finalDamage),
    });

    const prevDamageCtx = this.currentDamageContext;
    this.currentDamageContext = item;
    try {
      for (const stage of DAMAGE_STAGES) {
        if (this.isGameEnded()) break;

        // Penetration & anti-loop matrix
        if (stage === 'calculate' && item.split) {
          rawDamage = Math.max(0, cur);
          continue;
        }
        if (stage === 'split' && (item.split || item.channel === 'pure' || item.channel === 'buff' || item.channel === 'recoil' || item.channel === 'reflect')) {
          continue;
        }
        if (['nullify', 'absorb', 'shield'].includes(stage)
          && (item.channel === 'pure' || item.channel === 'buff' || item.channel === 'recoil' || item.ignoreShield > 0)) {
          continue;
        }

        if (stage === 'apply') {
          finalDamage = Math.max(0, Math.floor(cur));
          const chLabel = item.split ? '分摊伤害' : (DAMAGE_CHANNEL_LABELS[item.channel] || `${item.channel}伤害`);
          const srcName = item.sourceLabel || (item.sourceBuffId > 0 ? this.configStore.sourceName('buff', item.sourceBuffId) : '');
          if (finalDamage <= 0) {
            if (blockedTotal > 0) {
              const metaParts = [];
              if (srcName) metaParts.push(srcName);
              metaParts.push(`抵挡 ${Math.floor(blockedTotal)}`);
              this.log('damage', `${item.targetPet.name} 受到${chLabel} 0（${metaParts.join('，')}）`);
            }
            break;
          }

          const evDmg = makeEventDamage();
          const applyCands = this._collectDamageCandidates(item, 'apply');
          const insertIdx = this.logs.length;
          const capture = {
            pid: item.targetPet.pid,
            lost: 0,
            hpChanged: false,
            before: item.targetPet.hp,
            after: item.targetPet.hp,
            angerChanged: false,
            angerBefore: item.targetPet.anger,
            angerAfter: item.targetPet.anger,
            angerGain: 0,
          };
          const prevCap = this.lastHpLossCapture;
          this.lastHpLossCapture = capture;
          try {
            for (const cand of applyCands) {
              if (this.isGameEnded()) break;
              this._runCandidate(cand, { eventDamage: evDmg });
            }
          } finally {
            this.lastHpLossCapture = prevCap;
          }

          // Finalize damage record (always runs even if fatal hit set arena.end != 0!)
          const actualLost = capture.lost;
          const hurtRecord = Object.freeze({
            targetPid: item.targetPid,
            sourcePid: item.sourcePid,
            ...(item.sourceBuffId ? { sourceBuffId: item.sourceBuffId } : {}),
            channel: item.channel,
            category: item.category,
            petTypes: item.petTypes,
            critical: item.critical,
            damage: actualLost,
            blocked: Math.max(0, Math.floor(blockedTotal)),
          });
          this.arena.eventRecords.push(hurtRecord);

          const rec = this.arena.currentTurnRecord;
          if (rec && item.targetPid === rec.enemyPid && item.channel !== 'recoil' && item.channel !== 'reflect') {
            rec.damage = (rec.damage < 0 ? 0 : rec.damage) + actualLost;
            if (item.channel === 'attack') {
              rec.attackDamage = (rec.attackDamage < 0 ? 0 : rec.attackDamage) + actualLost;
            }
          }

          // Unified single-line damage log: damage + source + HP delta + hurt-anger gain
          const metaParts = [];
          if (srcName) metaParts.push(srcName);
          if (blockedTotal > 0) metaParts.push(`抵挡 ${Math.floor(blockedTotal)}`);
          const metaText = metaParts.length ? `（${metaParts.join('，')}）` : '';
          const critText = item.critical > 0 ? ' [暴击]' : '';
          const tailParts = [];
          if (capture.hpChanged) {
            tailParts.push(`体力 ${capture.before}→${capture.after}`);
          }
          if (capture.angerChanged && capture.angerGain !== 0) {
            const sign = capture.angerGain >= 0 ? '+' : '';
            tailParts.push(`怒气 ${capture.angerBefore}→${capture.angerAfter}（${sign}${capture.angerGain}）`);
          }
          const dmgText = `${item.targetPet.name} 受到${chLabel} ${actualLost}${critText}${metaText}${tailParts.length ? `，${tailParts.join('，')}` : ''}`;
          const safeIdx = Math.max(insertIdx, this._timelineLogCursor);
          if (safeIdx < this.logs.length) {
            this.logs.splice(safeIdx, 0, {
              id: this.nextLogId++,
              round: this.arena.round,
              kind: 'damage',
              text: dmgText,
            });
          } else {
            this.log('damage', dmgText);
          }

          if (item.channel === 'attack' && !item.split) {
            if (this._pendingMoveEmit && !this._pendingMoveEmit.emitted) {
              this._pendingMoveEmit.damages.push(actualLost);
            }
          } else if (actualLost > 0) {
            if (this._pendingMoveEmit && !this._pendingMoveEmit.emitted) {
              // Inside skillDefault: attach bonus/derived damage splashes to the unified move frame (`hpChanges`)
              if (item.targetPet.position > 0) {
                this._recordPendingMoveHpChange(item.targetPet.team, 'Damage', actualLost);
              }
            } else {
              const label = srcName || chLabel;
              this._pushTimeline({
                type: 'extraHp',
                side: item.targetPet.team,
                pid: item.targetPet.pid,
                petName: item.targetPet.name,
                position: item.targetPet.position,
                changeHp: -actualLost,
                isDamage: true,
                label,
              });
            }
          }
          return actualLost;
        }

        // Non-apply stage (`calculate` .. `survive`): run matching `onDamageAttr` candidates
        const stageBefore = cur;
        const evDmg = makeEventDamage();
        const cands = this._collectDamageCandidates(item, stage);
        for (const cand of cands) {
          if (this.isGameEnded()) break;
          if (!this._isCandidateStillValid(cand)) continue;
          const regs = [];
          this._runCandidate(cand, {
            eventDamage: evDmg,
            changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
          });
          for (const reg of regs) {
            if (reg.conditionFn && !reg.conditionFn(cur)) continue;
            if (reg.isLazy) {
              const res = this._runLazyCallback(cand, reg.lazyFn, cur, { eventDamage: evDmg });
              if (res?.ok) cur = Math.max(0, applyAttrOp(cur, reg.op, res.value));
            } else {
              const operand = reg.valueFn ? Number(reg.valueFn(cur)) : Number(reg.amount);
              cur = Math.max(0, applyAttrOp(cur, reg.op, operand));
            }
          }
        }

        if (stage === 'calculate') {
          rawDamage = Math.max(0, cur);
          if (rawDamage <= 0) return 0; // e.g., bonus fixed/percent channel didn't trigger
        } else if (['immune', 'nullify', 'absorb', 'shield'].includes(stage)) {
          blockedTotal += Math.max(0, stageBefore - cur);
          if (cur <= 0) cur = 0;
        }
      }
    } finally {
      this.currentDamageContext = prevDamageCtx;
    }
    return 0;
  }

  // =========================================================================
  // Candidate Collection & Hook Dispatch
  // =========================================================================
  _collectSystemBlocks(hook, filter = null) {
    const out = [];
    for (const src of this.compiled.sources.system.values()) {
      for (const b of src.blocks) {
        if (b.hook !== hook) continue;
        if (filter && !filter(b)) continue;
        out.push(b);
      }
    }
    return out.sort((a, b) => a.sourceId - b.sourceId);
  }

  _makeSystemCandidate(block, selfPet, oppoPet) {
    return {
      block,
      ownerPet: null,
      selfPet,
      oppoPet,
      instanceKey: `system:${block.id}:${selfPet?.pid || 0}`,
      sourceObj: { system: block.sourceId },
    };
  }

  _collectPetOwnedSources(pet) {
    if (!pet) return [];
    const list = [];
    if (pet.featureId > 0) {
      const src = this.compiled.getSource('feature', pet.featureId);
      if (src) list.push({ src, kind: 'feature', instanceId: pet.featureId, sourceObj: { feature: pet.featureId, pid: pet.pid } });
    }
    for (const eid of pet.emblems) {
      const src = this.compiled.getSource('emblem', eid);
      if (src) list.push({ src, kind: 'emblem', instanceId: eid, sourceObj: { emblem: eid, pid: pet.pid } });
    }
    for (const it of pet.items) {
      if (it.count > 0) {
        const src = this.compiled.getSource('item', it.id);
        if (src) list.push({ src, kind: 'item', instanceId: it.id, sourceObj: { item: it.id, pid: pet.pid } });
      }
    }
    for (const b of pet.buffs) {
      if (!b.removed) {
        const src = this.compiled.getSource('buff', b.id);
        if (src) list.push({ src, kind: 'buff', instanceId: b.instanceId, buffInst: b, sourceObj: { buff: b.id, pid: pet.pid } });
      }
    }
    return list;
  }

  _isCandidateStillValid(cand) {
    const kind = cand.block.sourceKind;
    if (kind === 'system' || kind === 'skill') return true;
    if (kind === 'weather') return this.arena.weatherId === cand.block.sourceId;
    const owner = cand.ownerPet;
    if (!owner) return true;
    if (kind === 'feature') return owner.featureId === cand.block.sourceId;
    if (kind === 'emblem') return owner.emblems.includes(cand.block.sourceId);
    if (kind === 'item') return owner.items.some(it => it.id === cand.block.sourceId && it.count > 0);
    if (kind === 'buff') return !cand.buffInst?.removed && owner.buffs.includes(cand.buffInst);
    return true;
  }

  _collectPetAttrCandidates(subjectPet, attr, phase) {
    const opponent = this.getOpponent(subjectPet);
    const out = [];

    // System effects
    for (const b of this._collectSystemBlocks('onPetAttr', b => b.args.attr === attr && b.args.phase === phase)) {
      out.push(this._makeSystemCandidate(b, subjectPet, opponent));
    }

    // Weather
    if (phase === 'modify' && this.arena.weatherId > 0) {
      const wSrc = this.compiled.getSource('weather', this.arena.weatherId);
      if (wSrc) {
        for (const b of wSrc.blocks) {
          if (b.hook === 'onPetAttr' && b.args.attr === attr && b.args.phase === phase && b.args.target === 'self') {
            out.push({ block: b, ownerPet: null, selfPet: subjectPet, oppoPet: opponent, instanceKey: `weather:${b.id}:${subjectPet.pid}`, sourceObj: { weather: wSrc.id } });
          }
        }
      }
    }

    // Subject's own sources (`target === 'self'`)
    for (const entry of this._collectPetOwnedSources(subjectPet)) {
      for (const b of entry.src.blocks) {
        if (b.hook === 'onPetAttr' && b.args.attr === attr && b.args.phase === phase && b.args.target === 'self') {
          out.push({ block: b, ownerPet: subjectPet, selfPet: subjectPet, oppoPet: opponent, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${subjectPet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
        }
      }
    }

    // Opponent's sources targeting opponent (`target === 'oppo'`)
    if (opponent) {
      for (const entry of this._collectPetOwnedSources(opponent)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onPetAttr' && b.args.attr === attr && b.args.phase === phase && b.args.target === 'oppo') {
            out.push({ block: b, ownerPet: opponent, selfPet: opponent, oppoPet: subjectPet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${opponent.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }
    return out;
  }

  _collectSkillAttrCandidates(actorPet, skillId, attr, phase) {
    const opponent = this.getOpponent(actorPet);
    const out = [];

    // System effects
    for (const b of this._collectSystemBlocks('onSkillAttr', b => b.args.attr === attr && b.args.phase === phase)) {
      out.push(this._makeSystemCandidate(b, actorPet, opponent));
    }

    // Local skill's own `onSkillAttr(this, attr, phase)`
    const skillSrc = this.compiled.getSource('skill', skillId);
    if (skillSrc) {
      for (const b of skillSrc.blocks) {
        if (b.hook === 'onSkillAttr' && b.args.target === 'this' && b.args.attr === attr && b.args.phase === phase) {
          out.push({ block: b, ownerPet: actorPet, selfPet: actorPet, oppoPet: opponent, skillId, instanceKey: `skill:${actorPet.pid}:${skillId}:${b.id}`, sourceObj: { skill: skillId, pid: actorPet.pid } });
        }
      }
    }

    // Weather
    if (phase === 'modify' && this.arena.weatherId > 0) {
      const wSrc = this.compiled.getSource('weather', this.arena.weatherId);
      if (wSrc) {
        for (const b of wSrc.blocks) {
          if (b.hook === 'onSkillAttr' && b.args.attr === attr && b.args.phase === phase && b.args.target === 'self') {
            out.push({ block: b, ownerPet: null, selfPet: actorPet, oppoPet: opponent, instanceKey: `weather:${b.id}:${actorPet.pid}`, sourceObj: { weather: wSrc.id } });
          }
        }
      }
    }

    // Actor's own sources (`target === 'self'`)
    for (const entry of this._collectPetOwnedSources(actorPet)) {
      for (const b of entry.src.blocks) {
        if (b.hook === 'onSkillAttr' && b.args.attr === attr && b.args.phase === phase && b.args.target === 'self') {
          out.push({ block: b, ownerPet: actorPet, selfPet: actorPet, oppoPet: opponent, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${actorPet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
        }
      }
    }

    // Opponent's sources (`target === 'oppo'`)
    if (opponent) {
      for (const entry of this._collectPetOwnedSources(opponent)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onSkillAttr' && b.args.attr === attr && b.args.phase === phase && b.args.target === 'oppo') {
            out.push({ block: b, ownerPet: opponent, selfPet: opponent, oppoPet: actorPet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${opponent.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }
    return out;
  }

  _collectStateChangeCandidates(subjectPet, attr, op, phase) {
    const opponent = this.getOpponent(subjectPet);
    const out = [];

    for (const b of this._collectSystemBlocks('onStateChange', b => b.args.attr === attr && b.args.op === op && b.args.phase === phase)) {
      out.push(this._makeSystemCandidate(b, subjectPet, opponent));
    }
    for (const entry of this._collectPetOwnedSources(subjectPet)) {
      for (const b of entry.src.blocks) {
        if (b.hook === 'onStateChange' && b.args.attr === attr && b.args.op === op && b.args.phase === phase && b.args.target === 'self') {
          out.push({ block: b, ownerPet: subjectPet, selfPet: subjectPet, oppoPet: opponent, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${subjectPet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
        }
      }
    }
    if (opponent) {
      for (const entry of this._collectPetOwnedSources(opponent)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onStateChange' && b.args.attr === attr && b.args.op === op && b.args.phase === phase && b.args.target === 'oppo') {
            out.push({ block: b, ownerPet: opponent, selfPet: opponent, oppoPet: subjectPet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${opponent.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }
    return out;
  }

  _collectBuffChangeCandidates(holderPet, buffId, when, phase, attr, reason, liveOrSnapBuff, endSnapshot = null) {
    const opponent = this.getOpponent(holderPet);
    const out = [];
    const matchReason = b => !b.args.reason || b.args.reason === 'any' || b.args.reason === reason;

    // System effects first (e.g. system:204)
    for (const b of this._collectSystemBlocks('onBuffChange', b => b.args.when === when && b.args.phase === phase && b.args.attr === attr && matchReason(b))) {
      out.push(this._makeSystemCandidate(b, holderPet, opponent));
    }

    // Target buff's own `target === 'this'` blocks (works for candidate attach, live change, or end snapshot!)
    const thisSrc = this.compiled.getSource('buff', buffId);
    if (thisSrc) {
      for (const b of thisSrc.blocks) {
        if (b.hook === 'onBuffChange' && b.args.target === 'this' && b.args.when === when && b.args.phase === phase && b.args.attr === attr && matchReason(b)) {
          out.push({
            block: b,
            ownerPet: holderPet,
            selfPet: holderPet,
            oppoPet: opponent,
            buffInst: liveOrSnapBuff || {
              id: buffId, name: thisSrc.name, round: 0, count: 0, point: 0, value: 0,
              maxCount: 0, maxPoint: 0, elapse: 0, defaultRound: 0,
              roundMerge: 'set', countMerge: 'add', pointMerge: 'add', valueMerge: 'set',
              sourcePid: holderPet.pid, vars: Object.create(null),
            },
            endSnapshot,
            instanceKey: `buff:${holderPet.pid}:${liveOrSnapBuff?.instanceId || 'cand'}:${b.id}`,
            sourceObj: { buff: buffId, pid: holderPet.pid },
          });
        }
      }
    }

    // Holder's sources (`target === 'self'`)
    for (const entry of this._collectPetOwnedSources(holderPet)) {
      for (const b of entry.src.blocks) {
        if (b.hook === 'onBuffChange' && b.args.target === 'self' && b.args.when === when && b.args.phase === phase && b.args.attr === attr && matchReason(b)) {
          out.push({ block: b, ownerPet: holderPet, selfPet: holderPet, oppoPet: opponent, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${holderPet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
        }
      }
    }

    // Opponent's sources (`target === 'oppo'`)
    if (opponent) {
      for (const entry of this._collectPetOwnedSources(opponent)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onBuffChange' && b.args.target === 'oppo' && b.args.when === when && b.args.phase === phase && b.args.attr === attr && matchReason(b)) {
            out.push({ block: b, ownerPet: opponent, selfPet: opponent, oppoPet: holderPet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${opponent.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }
    return out;
  }

  _collectDamageCandidates(item, stage) {
    const { sourcePet, targetPet, channel } = item;
    const out = [];
    const skipAnyOnStage = (
      (stage === 'calculate' && (channel === 'pure' || channel === 'buff' || channel === 'recoil' || channel === 'reflect'))
      || (stage === 'immune' && (channel === 'pure' || channel === 'recoil' || channel === 'reflect'))
    );
    const matchCh = b => (b.args.channel === channel) || (b.args.channel === 'any' && !skipAnyOnStage);
    const isSelfHarm = sourcePet && targetPet && sourcePet.pid === targetPet.pid;

    // 1. System effects (system:301 on apply)
    for (const b of this._collectSystemBlocks('onDamageAttr', b => b.args.stage === stage && matchCh(b))) {
      out.push(this._makeSystemCandidate(b, targetPet, sourcePet || this.getOpponent(targetPet)));
    }

    // 2. Active skill's `this` dealt blocks (skip for self-harm/recoil)
    if (sourcePet && !isSelfHarm && this.activeSkillForAction && this.activeSkillForAction.pid === sourcePet.pid) {
      const sid = this.activeSkillForAction.skillId;
      const skillSrc = this.compiled.getSource('skill', sid);
      if (skillSrc) {
        for (const b of skillSrc.blocks) {
          if (b.hook === 'onDamageAttr' && b.args.target === 'this' && b.args.direction === 'dealt' && b.args.stage === stage && matchCh(b)) {
            out.push({ block: b, ownerPet: sourcePet, selfPet: sourcePet, oppoPet: targetPet, skillId: sid, instanceKey: `skill:${sourcePet.pid}:${sid}:${b.id}`, sourceObj: { skill: sid, pid: sourcePet.pid } });
          }
        }
      }
    }

    // 3. Weather (`direction === 'dealt'` on sourcePet, or `taken` on targetPet)
    if (this.arena.weatherId > 0) {
      const wSrc = this.compiled.getSource('weather', this.arena.weatherId);
      if (wSrc) {
        for (const b of wSrc.blocks) {
          if (b.hook !== 'onDamageAttr' || b.args.stage !== stage || !matchCh(b)) continue;
          if (b.args.direction === 'dealt' && sourcePet && !isSelfHarm) {
            out.push({ block: b, ownerPet: null, selfPet: sourcePet, oppoPet: targetPet, instanceKey: `weather:${b.id}:dealt:${sourcePet.pid}`, sourceObj: { weather: wSrc.id } });
          } else if (b.args.direction === 'taken' && targetPet) {
            out.push({ block: b, ownerPet: null, selfPet: targetPet, oppoPet: sourcePet || this.getOpponent(targetPet), instanceKey: `weather:${b.id}:taken:${targetPet.pid}`, sourceObj: { weather: wSrc.id } });
          }
        }
      }
    }

    // 4. `direction === 'dealt'` sources (sourcePet's `self` & targetPet's `oppo`; skip self-harm unless recoil)
    if (sourcePet && !isSelfHarm) {
      for (const entry of this._collectPetOwnedSources(sourcePet)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onDamageAttr' && b.args.direction === 'dealt' && b.args.target === 'self' && b.args.stage === stage && matchCh(b)) {
            out.push({ block: b, ownerPet: sourcePet, selfPet: sourcePet, oppoPet: targetPet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${sourcePet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
      if (targetPet) {
        for (const entry of this._collectPetOwnedSources(targetPet)) {
          for (const b of entry.src.blocks) {
            if (b.hook === 'onDamageAttr' && b.args.direction === 'dealt' && b.args.target === 'oppo' && b.args.stage === stage && matchCh(b)) {
              out.push({ block: b, ownerPet: targetPet, selfPet: targetPet, oppoPet: sourcePet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${targetPet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
            }
          }
        }
      }
    }

    // 5. `direction === 'taken'` sources (targetPet's `self` & sourcePet's `oppo`)
    if (targetPet) {
      const oppForTarget = (sourcePet && sourcePet.pid !== targetPet.pid) ? sourcePet : this.getOpponent(targetPet);
      for (const entry of this._collectPetOwnedSources(targetPet)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onDamageAttr' && b.args.direction === 'taken' && b.args.target === 'self' && b.args.stage === stage && matchCh(b)) {
            out.push({ block: b, ownerPet: targetPet, selfPet: targetPet, oppoPet: oppForTarget, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${targetPet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
      if (oppForTarget) {
        for (const entry of this._collectPetOwnedSources(oppForTarget)) {
          for (const b of entry.src.blocks) {
            if (b.hook === 'onDamageAttr' && b.args.direction === 'taken' && b.args.target === 'oppo' && b.args.stage === stage && matchCh(b)) {
              out.push({ block: b, ownerPet: oppForTarget, selfPet: oppForTarget, oppoPet: targetPet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${oppForTarget.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
            }
          }
        }
      }
    }

    return out;
  }

  _collectSkillDefaultExternalCandidates(actor, target, skillId, allowedWhens) {
    const out = [];

    // 1. Active skill's own `this` blocks
    const skillSrc = this.compiled.getSource('skill', skillId);
    if (skillSrc) {
      for (const b of skillSrc.blocks) {
        if (b.hook === 'onSkillDefault' && b.args.target === 'this' && allowedWhens.has(b.args.when)) {
          out.push({ block: b, ownerPet: actor, selfPet: actor, oppoPet: target, skillId, instanceKey: `skill:${actor.pid}:${skillId}:${b.id}`, sourceObj: { skill: skillId, pid: actor.pid } });
        }
      }
    }

    // 2. Actor's own sources (`target === 'self'`)
    for (const entry of this._collectPetOwnedSources(actor)) {
      for (const b of entry.src.blocks) {
        if (b.hook === 'onSkillDefault' && b.args.target === 'self' && allowedWhens.has(b.args.when)) {
          out.push({ block: b, ownerPet: actor, selfPet: actor, oppoPet: target, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${actor.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
        }
      }
    }

    // 3. Target's sources (`target === 'oppo'`)
    if (target) {
      for (const entry of this._collectPetOwnedSources(target)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onSkillDefault' && b.args.target === 'oppo' && allowedWhens.has(b.args.when)) {
            out.push({ block: b, ownerPet: target, selfPet: target, oppoPet: actor, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${target.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }
    return out;
  }

  _fireTurnHook(hook, actor, target, extraEnv) {
    const out = [];
    // External sources run BEFORE system:702 on onTurnStart so `buff_cannot_act` sets `blocked = 1` before anger deduction!
    for (const entry of this._collectPetOwnedSources(actor)) {
      for (const b of entry.src.blocks) {
        if (b.hook === hook && b.args.target === 'self') {
          out.push({ block: b, ownerPet: actor, selfPet: actor, oppoPet: target, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${actor.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
        }
      }
    }
    if (target) {
      for (const entry of this._collectPetOwnedSources(target)) {
        for (const b of entry.src.blocks) {
          if (b.hook === hook && b.args.target === 'oppo') {
            out.push({ block: b, ownerPet: target, selfPet: target, oppoPet: actor, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${target.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }
    for (const b of this._collectSystemBlocks(hook)) {
      out.push(this._makeSystemCandidate(b, actor, target));
    }
    for (const cand of out) {
      if (this.isGameEnded()) break;
      if (!this._isCandidateStillValid(cand)) continue;
      this._runCandidate(cand, extraEnv);
    }

    // Active skill's own `target === 'this'` blocks (e.g., 回忆重现 on onTurnStart) run AFTER system:702 anger deduction
    // so substituting `actionEvent.skillId` still pays the originally selected skill's anger cost and respects `blocked`.
    if (!this.isGameEnded()) {
      const activeSid = Number(extraEnv.actionEvent?.skillId || this.currentActionContext?.id || actor.selectedSkillId || 0);
      if (activeSid > 0) {
        const skillSrc = this.compiled.getSource('skill', activeSid);
        if (skillSrc) {
          for (const b of skillSrc.blocks) {
            if (this.isGameEnded()) break;
            if (b.hook === hook && b.args.target === 'this') {
              this._runCandidate({
                block: b,
                ownerPet: actor,
                selfPet: actor,
                oppoPet: target,
                skillId: activeSid,
                instanceKey: `skill:${actor.pid}:${activeSid}:${b.id}`,
                sourceObj: { skill: activeSid, pid: actor.pid },
              }, extraEnv);
            }
          }
        }
      }
    }
  }

  _firePetChangeHook(subjectPet, when, reason, nextPet) {
    const opponent = this.getOpponent(subjectPet);
    const matchReason = b => !b.args.reason || b.args.reason === 'any' || b.args.reason === reason;
    const eventPetChange = Object.freeze({
      next: nextPet ? this.makePetView(nextPet) : null,
      reason,
    });
    const out = [];
    const deferredSystem = [];
    for (const b of this._collectSystemBlocks('onPetChange', b => b.args.when === when && matchReason(b))) {
      const cand = this._makeSystemCandidate(b, subjectPet, opponent);
      // Defer system:402 (clear abnormal/bad buffs on switch out) until after pet-owned out hooks
      // so inherit/pass-on-switch effects can inspect outgoing buffs before removal.
      if (when === 'out' && b.sourceId === 402) deferredSystem.push(cand);
      else out.push(cand);
    }
    for (const entry of this._collectPetOwnedSources(subjectPet)) {
      for (const b of entry.src.blocks) {
        if (b.hook === 'onPetChange' && b.args.target === 'self' && b.args.when === when && matchReason(b)) {
          out.push({ block: b, ownerPet: subjectPet, selfPet: subjectPet, oppoPet: opponent, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${subjectPet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
        }
      }
    }
    if (opponent) {
      for (const entry of this._collectPetOwnedSources(opponent)) {
        for (const b of entry.src.blocks) {
          if (b.hook === 'onPetChange' && b.args.target === 'oppo' && b.args.when === when && matchReason(b)) {
            out.push({ block: b, ownerPet: opponent, selfPet: opponent, oppoPet: subjectPet, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${opponent.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }
    out.push(...deferredSystem);
    for (const cand of out) {
      if (this.isGameEnded()) break;
      if (!this._isCandidateStillValid(cand)) continue;
      this._runCandidate(cand, { eventPetChange });
    }
  }

  _fireGlobalHook(hook, { ignoreEnd = false } = {}) {
    const left = this.getActivePet(1);
    const right = this.getActivePet(2);
    const out = [];
    const deferredSystem = [];

    // 1. System effects first (e.g. system:101/102 on onGameStart, system:111 on onRoundEnd, system:701 on onTurnSelect)
    //    On `onRoundEnd`, defer `system:112` (buff round elapse) to run LAST so timed buffs like burn/poison/regen
    //    execute their final-round `onRoundEnd` effects before expiring.
    for (const b of this._collectSystemBlocks(hook)) {
      const cand = this._makeSystemCandidate(b, left, right);
      if (hook === 'onRoundEnd' && b.sourceId === 112) {
        deferredSystem.push(cand);
      } else {
        out.push(cand);
      }
    }

    // 2. Weather (runs once; weather onRoundEnd blocks iterate arena.fightingPets themselves)
    if (this.arena.weatherId > 0) {
      const wSrc = this.compiled.getSource('weather', this.arena.weatherId);
      if (wSrc) {
        for (const b of wSrc.blocks) {
          if (b.hook === hook) {
            out.push({ block: b, ownerPet: null, selfPet: left, oppoPet: right, instanceKey: `weather:${b.id}`, sourceObj: { weather: wSrc.id } });
          }
        }
      }
    }

    // 3. Fighting pets' owned sources (left then right)
    for (const pet of this.getFightingPets()) {
      const opp = this.getOpponent(pet);
      for (const entry of this._collectPetOwnedSources(pet)) {
        for (const b of entry.src.blocks) {
          if (b.hook === hook) {
            out.push({ block: b, ownerPet: pet, selfPet: pet, oppoPet: opp, buffInst: entry.buffInst, instanceKey: `${entry.kind}:${pet.pid}:${entry.instanceId}:${b.id}`, sourceObj: entry.sourceObj });
          }
        }
      }
    }

    // 4. Deferred system effects (e.g. system:112 buff round elapse at the very end of onRoundEnd)
    for (const cand of deferredSystem) {
      out.push(cand);
    }

    for (const cand of out) {
      if (!ignoreEnd && this.isGameEnded()) break;
      if (hook === 'onRoundEnd' && cand.ownerPet && cand.ownerPet.alive <= 0) continue;
      if (!this._isCandidateStillValid(cand)) continue;
      this._runCandidate(cand, {});
    }
  }

  // =========================================================================
  // Block & Lazy Execution Environment
  // =========================================================================
  _makeEventSkillContext(skillId) {
    const cfg = this.configStore.dslConfig.skill(skillId);
    return Object.freeze({
      id: cfg.id,
      category: cfg.category,
      petType: cfg.type1,
      ultimate: (cfg.category === 80 || cfg.category === 81) ? 1 : 0,
    });
  }

  _makeActionContext(actor, skillId, record) {
    const cfg = this.configStore.dslConfig.skill(skillId);
    const engine = this;
    return {
      get user() { return actor ? engine.makePetView(actor) : null; },
      id: cfg.id,
      category: cfg.category,
      petType: cfg.type1,
      ultimate: (cfg.category === 80 || cfg.category === 81) ? 1 : 0,
      get combo() { return record.combo > 0 ? record.combo : cfg.combo; },
    };
  }

  _buildEnv(cand, extraEnv = {}) {
    const engine = this;
    const selfView = cand.selfPet ? this.makePetView(cand.selfPet) : null;
    const oppoView = cand.oppoPet ? this.makePetView(cand.oppoPet) : null;
    const arenaView = this.makeArenaView();

    const skillCtx = cand.skillId
      ? {
          ...this._makeEventSkillContext(cand.skillId),
          vars: this._makeGuardedVarsProxy(this.getSkillVarsObj(cand.ownerPet || cand.selfPet, cand.skillId)),
        }
      : undefined;

    const buffCtx = cand.buffInst
      ? this._makeBuffContext(cand.ownerPet || cand.selfPet, cand.buffInst, cand.endSnapshot)
      : 'buff';

    const env = {
      self: selfView,
      oppo: oppoView,
      arena: arenaView,
      config: this.configStore.dslConfig,
      skill: skillCtx,
      buff: buffCtx,
      eventSkill: extraEnv.eventSkill || null,
      eventBuff: extraEnv.eventBuff || null,
      eventDamage: extraEnv.eventDamage || null,
      eventStateChange: extraEnv.eventStateChange || null,
      eventPetChange: extraEnv.eventPetChange || null,
      currentAction: this.currentActionContext || { user: null, id: 0, category: 0, petType: 0, ultimate: 0, combo: 0 },
      actionEvent: extraEnv.actionEvent || null,

      abs: Math.abs,
      max: Math.max,
      min: Math.min,
      rand100: (rate) => {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止调用 rand100');
        return engine.rng.rand100(rate);
      },
      randRange: (lo, hi) => {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止调用 randRange');
        return engine.rng.randRange(lo, hi);
      },

      changeAttr: extraEnv.changeAttr || (() => {}),
      dealHurt: (src, tgt, amount, ch, fifth, sixth) => {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止调用 dealHurt');
        const srcPet = src?.__pet || (src?.pid ? engine.petsByPid.get(src.pid) : cand.selfPet);
        const tgtPet = tgt?.__pet || (tgt?.pid ? engine.petsByPid.get(tgt.pid) : cand.oppoPet);
        return engine.dealHurt(srcPet, tgtPet, amount, ch, fifth, sixth);
      },
      reflectHurt: (amount) => {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止调用 reflectHurt');
        if (engine.currentDamageContext?.reflected || engine.currentDamageContext?.split) return 0;
        const srcPet = cand.selfPet;
        const tgtPet = engine.currentDamageContext?.sourcePet || cand.oppoPet;
        if (!tgtPet || tgtPet.pid === srcPet?.pid) return 0;
        const item = {
          sourcePet: srcPet, targetPet: tgtPet,
          sourcePid: srcPet ? srcPet.pid : 0, targetPid: tgtPet.pid,
          sourceBuffId: cand.buffInst?.id || 0,
          sourceLabel: cand.block.sourceName || '',
          channel: 'reflect', category: 21, petTypes: [], critical: 0, ignoreShield: 0, reflected: 1, split: 0,
          baseDamage: Math.max(0, Number(amount || 0)),
        };
        if (engine.currentDamageContext) {
          engine.enqueueDerivedDamage(item);
          return Math.floor(item.baseDamage);
        }
        return engine.dealHurt(srcPet, tgtPet, amount, 'reflect', { category: 21, reflected: 1 });
      },
      splitHurt: (newTarget, amount) => {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止调用 splitHurt');
        const tgtPet = newTarget?.__pet || (newTarget?.pid ? engine.petsByPid.get(newTarget.pid) : cand.selfPet);
        const curDmg = engine.currentDamageContext;
        if (!tgtPet || !curDmg || curDmg.split) return 0;
        engine.enqueueDerivedDamage({
          sourcePet: curDmg.sourcePet, targetPet: tgtPet,
          sourcePid: curDmg.sourcePid, targetPid: tgtPet.pid,
          sourceBuffId: curDmg.sourceBuffId,
          sourceLabel: cand.block.sourceName || curDmg.sourceLabel || '',
          channel: curDmg.channel, category: curDmg.category, petTypes: curDmg.petTypes,
          critical: curDmg.critical, ignoreShield: curDmg.ignoreShield, reflected: curDmg.reflected, split: 1,
          baseDamage: Math.max(0, Number(amount || 0)),
        });
        return Math.floor(Number(amount || 0));
      },
      replaySkillEffects: (sid) => {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止调用 replaySkillEffects');
        return engine.replaySkillEffects(cand.selfPet, cand.oppoPet, sid);
      },

      // Enum constants
      add: 'add', sub: 'sub', set: 'set', mul: 'mul', nlt: 'nlt', ngt: 'ngt', final: 'final', addPct: 'addPct', subPct: 'subPct',
      attack: 'attack', fixed: 'fixed', percent: 'percent', pure: 'pure', recoil: 'recoil', reflect: 'reflect', any: 'any',
    };

    // Bind extended functions with this dynamic `env`
    for (const key of this.compiled.extFnNames) {
      const def = this.compiled.extendedFunctions[key];
      env[key] = (...args) => def.fn(env, ...args);
    }

    return env;
  }

  _runCandidate(cand, extraEnv) {
    // Non-reentrancy per runtime effect instance
    if (this.activeInstances.has(cand.instanceKey)) return;
    this.activeInstances.add(cand.instanceKey);
    const prevSource = this.currentExecutingSource;
    this.currentExecutingSource = cand.sourceObj;
    try {
      const env = this._buildEnv(cand, extraEnv);
      cand.block.fn(env);
    } finally {
      this.currentExecutingSource = prevSource;
      this.activeInstances.delete(cand.instanceKey);
    }
  }

  _runLazyCallback(cand, lazyFn, cur, extraEnv = {}) {
    const prevSource = this.currentExecutingSource;
    this.currentExecutingSource = cand.sourceObj;
    try {
      return lazyFn(cur);
    } finally {
      this.currentExecutingSource = prevSource;
    }
  }

  _executeLazyEntry(entry) {
    return this._runLazyCallback(entry.cand, entry.reg.lazyFn, entry.curBefore, { eventSkill: entry.eventSkill });
  }

  _makeGuardedVarsProxy(obj) {
    const engine = this;
    return new Proxy(obj, {
      get(target, key) {
        if (typeof key === 'symbol') return target[key];
        return Object.hasOwn(target, key) ? target[key] : 0;
      },
      set(target, key, val) {
        if (engine.attrPipeline.isReadOnly) {
          throw new Error(`只读属性计算中禁止写入自定义变量：${String(key)}`);
        }
        target[key] = Math.floor(Number(val) || 0);
        engine.attrPipeline.invalidate();
        return true;
      },
    });
  }

  _makeBuffContext(ownerPet, inst, endSnapshot = null) {
    const engine = this;
    const srcPet = this.petsByPid.get(inst.sourcePid) || ownerPet;
    const readInst = () => endSnapshot || inst;
    return {
      id: inst.id,
      name: inst.name,
      elapse: inst.elapse,
      defaultRound: inst.defaultRound,
      get maxCount() { return readInst().maxCount ?? 0; },
      get maxPoint() { return readInst().maxPoint ?? 0; },
      roundMerge: inst.roundMerge || 'set',
      countMerge: inst.countMerge || 'add',
      pointMerge: inst.pointMerge || 'add',
      valueMerge: inst.valueMerge || 'set',
      get round() { return readInst().round ?? 0; },
      get count() { return readInst().count ?? 0; },
      get point() { return readInst().point ?? 0; },
      get value() { return readInst().value ?? 0; },
      get source() { return engine.makePetView(srcPet); },
      vars: this._makeGuardedVarsProxy(inst.vars),
    };
  }

  makeBuffView(pet, buffId) {
    const id = Number(buffId);
    const engine = this;
    const cfg = this.configStore.dslConfig.buff(id);
    const find = () => pet.buffs.find(b => b.id === id && !b.removed) || null;
    const emptyVars = createZeroProxy(Object.create(null));
    return {
      id,
      name: cfg.name,
      elapse: cfg.elapse,
      defaultRound: cfg.defaultRound,
      get maxCount() { return find()?.maxCount ?? cfg.maxCount; },
      get maxPoint() { return find()?.maxPoint ?? cfg.maxPoint; },
      roundMerge: cfg.roundMerge,
      countMerge: cfg.countMerge,
      pointMerge: cfg.pointMerge,
      valueMerge: cfg.valueMerge,
      get round() { return find()?.round ?? 0; },
      set round(v) { engine.setBuffField(pet, id, 'round', v); },
      get count() { return find()?.count ?? 0; },
      set count(v) { engine.setBuffField(pet, id, 'count', v); },
      get point() { return find()?.point ?? 0; },
      set point(v) { engine.setBuffField(pet, id, 'point', v); },
      get value() { return find()?.value ?? 0; },
      set value(v) { engine.setBuffField(pet, id, 'value', v); },
      get vars() {
        const b = find();
        return b ? engine._makeGuardedVarsProxy(b.vars) : emptyVars;
      },
    };
  }

  makeSkillView(pet, skillId) {
    const sid = Number(skillId);
    const cfg = this.configStore.dslConfig.skill(sid);
    const engine = this;
    const readOrSettle = (attr) => (
      engine.attrPipeline.isReadOnly
        ? engine.attrPipeline.readSkillAttr(pet, sid, attr).value
        : engine.attrPipeline.settleSkillAttr(pet, sid, attr).value
    );
    return {
      id: cfg.id,
      name: cfg.name,
      get category() { return readOrSettle('category'); },
      get type1() { return readOrSettle('type1'); },
      get enable() { return readOrSettle('enable'); },
      get power() { return readOrSettle('power'); },
      get anger() { return readOrSettle('anger'); },
      get combo() { return readOrSettle('combo'); },
      get priority() { return readOrSettle('priority'); },
      get critical() { return readOrSettle('critical'); },
      get criticalRate() { return readOrSettle('criticalRate'); },
      get accuracy() { return readOrSettle('accuracy'); },
      get accuracyRate() { return readOrSettle('accuracyRate'); },
      get ignoreShield() { return readOrSettle('ignoreShield'); },
      get oppoDefStage() { return readOrSettle('oppoDefStage'); },
      get oppoSpfStage() { return readOrSettle('oppoSpfStage'); },
    };
  }

  makePetView(pet) {
    const engine = this;
    const view = {
      __pet: pet,
      get pid() { return pet.pid; },
      get team() { return pet.team; },
      get position() { return pet.position; },
      get sex() { return pet.sex; },
      get type1() { return pet.type1; },
      get type2() { return pet.type2; },
      get monsterId() { return pet.monsterId; },
      get selectedSkillId() { return pet.selectedSkillId; },
      get selectedTargetPid() { return pet.selectedTargetPid; },
      get init() { return pet.init; },
      get emblems() { return pet.emblems; },
      hasEmblem: (id) => pet.emblems.includes(Number(id)),
      get skills() { return pet.skillIds.map(sid => engine.makeSkillView(pet, sid)); },
      skill: (id) => engine.makeSkillView(pet, Number(id)),
      get buffs() { return pet.buffs.filter(b => !b.removed).map(b => engine.makeBuffView(pet, b.id)); },
      buff: (id) => engine.makeBuffView(pet, Number(id)),
      hasBuff: (id) => pet.buffs.some(b => b.id === Number(id) && !b.removed),
      get items() { return pet.items.map(it => engine._makeItemView(it)); },
      item: (id) => {
        const found = pet.items.find(it => it.id === Number(id));
        return found ? engine._makeItemView(found) : { id: Number(id), name: '', count: 0 };
      },
      attachBuff: (id, opts) => engine.attachBuff(pet, Number(id), opts, engine._currentSourcePet() || pet),
      consumeBuff: (id, opts) => engine.consumeBuff(pet, Number(id), opts),
      removeBuff: (id) => engine.removeBuff(pet, Number(id)),

      // Computed onPetAttr getters (strictly read-only)
      get atk() { return engine.attrPipeline.readPetAttr(pet, 'atk').value; },
      get def() { return engine.attrPipeline.readPetAttr(pet, 'def').value; },
      get spk() { return engine.attrPipeline.readPetAttr(pet, 'spk').value; },
      get spf() { return engine.attrPipeline.readPetAttr(pet, 'spf').value; },
      get spd() { return engine.attrPipeline.readPetAttr(pet, 'spd').value; },
      get evasionRate() { return engine.attrPipeline.readPetAttr(pet, 'evasionRate').value; },
      get level() { return engine.attrPipeline.readPetAttr(pet, 'level').value; },
      get height() { return engine.attrPipeline.readPetAttr(pet, 'height').value; },
      get weight() { return engine.attrPipeline.readPetAttr(pet, 'weight').value; },

      // Lowered state change entry point
      __changeState: (attr, op, val) => engine.changePetState(pet, attr, op, val),

      // Direct state getters & fallback setters
      get alive() { return pet.alive; },
      set alive(v) { engine.changePetState(pet, 'alive', 'set', v); },
      get hp() { return pet.hp; },
      set hp(v) { engine.changePetState(pet, 'hp', 'set', v); },
      get mhp() { return pet.mhp; },
      set mhp(v) { engine.changePetState(pet, 'mhp', 'set', v); },
      get anger() { return pet.anger; },
      set anger(v) { engine.changePetState(pet, 'anger', 'set', v); },
      get atkStage() { return pet.atkStage; },
      set atkStage(v) { engine.changePetState(pet, 'atk', 'set', v); },
      get defStage() { return pet.defStage; },
      set defStage(v) { engine.changePetState(pet, 'def', 'set', v); },
      get spkStage() { return pet.spkStage; },
      set spkStage(v) { engine.changePetState(pet, 'spk', 'set', v); },
      get spfStage() { return pet.spfStage; },
      set spfStage(v) { engine.changePetState(pet, 'spf', 'set', v); },
      get spdStage() { return pet.spdStage; },
      set spdStage(v) { engine.changePetState(pet, 'spd', 'set', v); },
      get accuracyStage() { return pet.accuracyStage; },
      set accuracyStage(v) { engine.changePetState(pet, 'hit', 'set', v); },
      get evasionStage() { return pet.evasionStage; },
      set evasionStage(v) { engine.changePetState(pet, 'eva', 'set', v); },
    };
    return view;
  }

  _makeItemView(it) {
    const engine = this;
    return {
      id: it.id,
      name: it.name,
      get count() { return it.count; },
      set count(v) {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止修改道具数量');
        it.count = Math.max(0, Math.floor(Number(v) || 0));
        engine.attrPipeline.invalidate();
      },
    };
  }

  _currentSourcePet() {
    const top = this.currentExecutingSource || this.arena.sourceStack.at(-1);
    return top?.pid ? this.petsByPid.get(top.pid) : null;
  }

  makeArenaView() {
    const engine = this;
    return {
      get round() { return engine.arena.round; },
      get turn() { return engine.arena.turn; },
      get fightingPets() { return engine.getFightingPets().map(p => engine.makePetView(p)); },
      get pets() { return engine.pets.map(p => engine.makePetView(p)); },
      get appearedRecords() { return engine.arena.appearedRecords; },
      get currentTurnRecord() { return engine.arena.currentTurnRecord; },
      get turnRecords() { return engine.arena.turnRecords; },
      get eventRecords() { return engine.arena.eventRecords; },
      get sourceStack() { return engine.arena.sourceStack; },
      get weatherId() { return engine.arena.weatherId; },
      set weatherId(v) {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止修改天气');
        const next = Math.floor(Number(v) || 0);
        if (next !== engine.arena.weatherId) {
          engine.arena.weatherId = next;
          engine.attrPipeline.invalidate();
          const name = next > 0 ? engine.configStore.sourceName('weather', next) : '无天气';
          engine.log('weather', `天气变更为「${name}」`);
        }
      },
      get end() { return engine.arena.end; },
      set end(v) {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止写入对局结果');
        if (engine.arena.end !== 0) return; // Once decided, cannot be undone
        engine.arena.end = Math.floor(Number(v) || 0);
      },
      get nextMovePid() { return engine.arena.nextMovePid; },
      set nextMovePid(v) {
        if (engine.attrPipeline.isReadOnly) throw new Error('只读属性计算中禁止写入 nextMovePid');
        engine.arena.nextMovePid = Math.floor(Number(v) || 0);
      },
    };
  }

  // =========================================================================
  // Read-Only Inspection API for Battle Panel UI (ZERO side effects!)
  // =========================================================================
  inspectPetAttrs(pet) {
    const out = {};
    for (const meta of PET_ATTR_META) {
      const res = this.attrPipeline.readPetAttr(pet, meta.key);
      out[meta.key] = {
        key: meta.key,
        label: meta.label,
        suffix: meta.suffix || '',
        stage: meta.stageKey ? pet[meta.stageKey] : 0,
        value: res.value,
        base: res.base,
        modifiers: res.modifiers,
      };
    }
    return out;
  }

  inspectSkillAttrs(pet, skillId) {
    const out = {};
    for (const meta of SKILL_ATTR_META) {
      const res = this.attrPipeline.readSkillAttr(pet, skillId, meta.key);
      out[meta.key] = {
        key: meta.key,
        label: meta.label,
        suffix: meta.suffix || '',
        value: res.value,
        base: res.base,
        hasPendingLazy: Boolean(res.hasPendingLazy),
        modifiers: res.modifiers,
      };
    }
    return out;
  }

  _previewDamagePipeline(item, initialAmount, actionContext, activeSkill) {
    const PREVIEW_STAGES = ['calculate', 'immune', 'nullify', 'absorb', 'shield', 'survive'];
    let cur = Math.max(0, Number(initialAmount || 0));
    let rawDamage = cur;
    const modifiers = [];
    let hasPendingLazy = false;

    const makeEventDamage = () => Object.freeze({
      sourcePid: item.sourcePid,
      targetPid: item.targetPid,
      ...(item.sourceBuffId ? { sourceBuffId: item.sourceBuffId } : {}),
      channel: item.channel,
      category: item.category,
      petTypes: item.petTypes,
      critical: item.critical,
      ignoreShield: item.ignoreShield,
      reflected: item.reflected,
      split: item.split,
      baseDamage: Math.floor(item.baseDamage),
      rawDamage: Math.floor(rawDamage),
      damage: Math.floor(cur),
    });

    const prevDamageCtx = this.currentDamageContext;
    const prevActionCtx = this.currentActionContext;
    const prevActiveSkill = this.activeSkillForAction;
    this.currentDamageContext = item;
    this.currentActionContext = actionContext;
    this.activeSkillForAction = activeSkill;
    try {
      for (const stage of PREVIEW_STAGES) {
        if (['nullify', 'absorb', 'shield'].includes(stage)
          && (item.channel === 'pure' || item.channel === 'buff' || item.channel === 'recoil' || item.ignoreShield > 0)) {
          continue;
        }
        const evDmg = makeEventDamage();
        const cands = this._collectDamageCandidates(item, stage);
        for (const cand of cands) {
          if (!this._isCandidateStillValid(cand)) continue;
          const regs = [];
          try {
            this._runCandidate(cand, {
              eventDamage: evDmg,
              changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
            });
          } catch {
            // Strictly read-only preview: ignore any block that attempts state mutation or RNG
            continue;
          }
          for (const reg of regs) {
            const sourceLabel = makeSourceLabel(cand.block.sourceKind, cand.block.sourceName);
            let condOk = true;
            if (reg.conditionFn) {
              try {
                condOk = Boolean(reg.conditionFn(cur));
              } catch {
                condOk = false;
              }
            }
            if (!condOk) continue;

            if (reg.isLazy) {
              hasPendingLazy = true;
              modifiers.push({
                op: reg.op,
                value: null,
                isLazy: true,
                settled: false,
                active: true,
                conditionPassed: true,
                stage,
                sourceKind: cand.block.sourceKind,
                sourceId: cand.block.sourceId,
                sourceName: cand.block.sourceName,
                sourceLabel,
                description: reg.description || '',
              });
              continue;
            }
            let operand;
            try {
              operand = reg.valueFn ? Number(reg.valueFn(cur)) : Number(reg.amount);
            } catch {
              continue;
            }
            if (!Number.isFinite(operand)) continue;
            const before = cur;
            cur = Math.max(0, applyAttrOp(cur, reg.op, operand));
            const shown = (reg.op === 'mul' && !Number.isInteger(operand))
              ? Number(operand.toFixed(2))
              : Math.floor(operand);
            modifiers.push({
              op: reg.op,
              value: shown,
              isLazy: false,
              settled: true,
              active: true,
              conditionPassed: true,
              changed: cur !== before,
              stage,
              sourceKind: cand.block.sourceKind,
              sourceId: cand.block.sourceId,
              sourceName: cand.block.sourceName,
              sourceLabel,
              description: reg.description || '',
            });
          }
        }
        if (stage === 'calculate') {
          rawDamage = Math.max(0, cur);
          if (rawDamage <= 0 && !hasPendingLazy) {
            return { damage: 0, rawDamage: 0, modifiers, hasPendingLazy };
          }
        } else if (cur <= 0) {
          cur = 0;
        }
      }
    } finally {
      this.currentDamageContext = prevDamageCtx;
      this.currentActionContext = prevActionCtx;
      this.activeSkillForAction = prevActiveSkill;
    }

    return {
      damage: Math.max(0, Math.floor(cur)),
      rawDamage: Math.max(0, Math.floor(rawDamage)),
      modifiers,
      hasPendingLazy,
    };
  }

  /**
   * Strictly read-only skill damage estimation (NEVER mutates state, buffs, vars, or RNG).
   * Mirrors `system:704` bounds (217/255 ~ 255/255, crit ×2, combo, stab, typeRate, oppoDef/Spf stage override)
   * and dry-runs `onDamageAttr` (calculate..survive) plus skill bonus channels (`fixed`/`percent`/`pure`).
   */
  estimateSkillDamage(pet, skillId, precomputedAttrs = null) {
    if (!pet || pet.alive <= 0) return null;
    const oppo = this.getOpponent(pet);
    if (!oppo || oppo.alive <= 0) return null;

    this.attrPipeline.readOnlyDepth += 1;
    try {
      const attrs = precomputedAttrs || this.inspectSkillAttrs(pet, skillId);
      const category = attrs.category ? attrs.category.value : this.configStore.dslConfig.skill(skillId).category;
      const type1 = attrs.type1 ? attrs.type1.value : this.configStore.dslConfig.skill(skillId).type1;
      const powerInfo = attrs.power;
      const comboInfo = attrs.combo;
      const power = powerInfo ? powerInfo.value : 0;
      const combo = Math.max(1, comboInfo ? comboInfo.value : 1);
      const accInfo = attrs.accuracy;
      const accRateInfo = attrs.accuracyRate;
      const acc = accInfo ? accInfo.value : 0;
      const accRate = accRateInfo ? accRateInfo.value : 100;
      const oppoEvaRate = this.attrPipeline.readPetAttr(oppo, 'evasionRate').value;
      let hitRate = 0;
      let hitMode = 'normal';
      if (acc > 0) {
        hitRate = 100;
        hitMode = 'guaranteed';
      } else if (acc < 0) {
        hitRate = 0;
        hitMode = 'miss';
      } else {
        const netStage = Math.max(-6, Math.min(6, pet.accuracyStage - oppo.evasionStage));
        const stageAcc = accRate * (3 + Math.max(netStage, 0)) / (3 - Math.min(netStage, 0));
        const rawHit = stageAcc * (100 - oppoEvaRate) / 100;
        hitRate = Math.max(0, Math.min(100, Number(rawHit.toFixed(1))));
      }
      const hit = {
        rate: hitRate,
        mode: hitMode,
        hasLazy: Boolean(accInfo?.hasPendingLazy || accRateInfo?.hasPendingLazy),
      };

      const critInfo = attrs.critical;
      const critRateInfo = attrs.criticalRate;
      const crit = critInfo ? critInfo.value : 0;
      const critRate = critRateInfo ? critRateInfo.value : 0;
      const ignoreShield = attrs.ignoreShield ? attrs.ignoreShield.value : 0;
      const oppoDefStage = attrs.oppoDefStage ? attrs.oppoDefStage.value : oppo.defStage;
      const oppoSpfStage = attrs.oppoSpfStage ? attrs.oppoSpfStage.value : oppo.spfStage;

      const isAttack = category === 1 || category === 2 || category === 80 || category === 81;
      let critPreview = null;
      if (isAttack) {
        let cRate = 0;
        let critMode = 'normal';
        if (crit > 0) {
          cRate = 100;
          critMode = 'guaranteed';
        } else if (crit < 0) {
          cRate = 0;
          critMode = 'forbidden';
        } else {
          cRate = Math.max(0, Math.min(100, Number(Number(critRate).toFixed(1))));
        }
        critPreview = {
          rate: cRate,
          mode: critMode,
          hasLazy: Boolean(critInfo?.hasPendingLazy || critRateInfo?.hasPendingLazy),
        };
      }
      const actionContext = {
        user: this.makePetView(pet),
        id: skillId,
        category,
        petType: type1,
        ultimate: (category === 80 || category === 81) ? 1 : 0,
        combo,
      };
      const activeSkill = { pid: pet.pid, skillId };

      let attack = null;
      if (isAttack) {
        const selfAtk = this.attrPipeline.readPetAttr(pet, 'atk').value;
        const selfSpk = this.attrPipeline.readPetAttr(pet, 'spk').value;
        const selfLevel = this.attrPipeline.readPetAttr(pet, 'level').value;
        let effDef = this.attrPipeline.readPetAttr(oppo, 'def').value;
        if (oppoDefStage !== oppo.defStage) {
          effDef = Math.max(
            1,
            effDef
              * (2 - Math.min(oppo.defStage, 0))
              * (2 + Math.max(oppoDefStage, 0))
              / (2 + Math.max(oppo.defStage, 0))
              / (2 - Math.min(oppoDefStage, 0)),
          );
        }
        let effSpf = this.attrPipeline.readPetAttr(oppo, 'spf').value;
        if (oppoSpfStage !== oppo.spfStage) {
          effSpf = Math.max(
            1,
            effSpf
              * (2 - Math.min(oppo.spfStage, 0))
              * (2 + Math.max(oppoSpfStage, 0))
              / (2 + Math.max(oppo.spfStage, 0))
              / (2 - Math.min(oppoSpfStage, 0)),
          );
        }
        let atkVal = selfAtk;
        let defVal = effDef;
        if (category === 2) {
          atkVal = selfSpk;
          defVal = effSpf;
        } else if (category !== 1) {
          if (selfSpk - effSpf > selfAtk - effDef) {
            atkVal = selfSpk;
            defVal = effSpf;
          }
        }
        let typeRate = this.configStore.dslConfig.typeRate(type1, oppo.type1);
        if (oppo.type2 > 0) {
          typeRate = typeRate * this.configStore.dslConfig.typeRate(type1, oppo.type2) / 100;
        }
        const stabRate = (pet.type1 === type1 || pet.type2 === type1) ? 150 : 100;
        const levelRate = selfLevel * 8 / 10 + 4;
        const base = (atkVal * power / Math.max(1, defVal) + 2) * levelRate / 100 * stabRate / 100 * typeRate / 100;

        const perHit = (mult) => {
          const v = base * mult;
          return typeRate > 0 ? Math.max(1, v) : v;
        };
        const rawMin = perHit(217 / 255) * combo;
        const rawMax = perHit(1) * combo;
        const critRawMin = perHit((217 / 255) * 2) * combo;
        const critRawMax = perHit(2) * combo;

        const hurtCat = (category === 80 || category === 81) ? 3 : category;
        const makeAtkItem = (baseDamage, critCount) => ({
          sourcePet: pet,
          targetPet: oppo,
          sourcePid: pet.pid,
          targetPid: oppo.pid,
          sourceBuffId: 0,
          channel: 'attack',
          category: hurtCat,
          petTypes: [type1],
          critical: critCount,
          ignoreShield,
          reflected: 0,
          split: 0,
          baseDamage,
        });

        const guaranteedCrit = crit > 0;
        const canCrit = guaranteedCrit || (crit === 0 && critRate > 0);

        let normalMin = 0;
        let normalMax = 0;
        let critMin = 0;
        let critMax = 0;
        let sampleRes = null;

        if (!guaranteedCrit) {
          const resMin = this._previewDamagePipeline(makeAtkItem(rawMin, 0), rawMin, actionContext, activeSkill);
          const resMax = this._previewDamagePipeline(makeAtkItem(rawMax, 0), rawMax, actionContext, activeSkill);
          normalMin = resMin.damage;
          normalMax = resMax.damage;
          sampleRes = resMax;
        }
        if (canCrit) {
          const resCMin = this._previewDamagePipeline(makeAtkItem(critRawMin, combo), critRawMin, actionContext, activeSkill);
          const resCMax = this._previewDamagePipeline(makeAtkItem(critRawMax, combo), critRawMax, actionContext, activeSkill);
          critMin = resCMin.damage;
          critMax = resCMax.damage;
          if (!sampleRes) sampleRes = resCMax;
        }

        attack = {
          min: guaranteedCrit ? critMin : normalMin,
          max: guaranteedCrit ? critMax : normalMax,
          critMin: canCrit ? critMin : null,
          critMax: canCrit ? critMax : null,
          guaranteedCrit,
          canCrit,
          typeRate,
          hasAttrLazy: Boolean(powerInfo?.hasPendingLazy || comboInfo?.hasPendingLazy),
          hasDamageLazy: Boolean(sampleRes?.hasPendingLazy),
          modifiers: sampleRes?.modifiers || [],
        };
      }

      // Bonus skill channels (fixed / percent / pure)
      const bonuses = [];
      const compiledSkill = this.compiled.getSource('skill', skillId);
      if (compiledSkill) {
        const chLabels = { fixed: '固定伤害', percent: '百分比伤害', pure: '真实伤害' };
        for (const ch of ['fixed', 'percent', 'pure']) {
          const hasCh = compiledSkill.blocks.some(
            b => b.hook === 'onDamageAttr' && b.args.target === 'this' && b.args.stage === 'calculate' && b.args.channel === ch,
          );
          if (!hasCh) continue;
          const bonusItem = {
            sourcePet: pet,
            targetPet: oppo,
            sourcePid: pet.pid,
            targetPid: oppo.pid,
            sourceBuffId: 0,
            channel: ch,
            category: DEFAULT_HURT_CATEGORY[ch] || 21,
            petTypes: [],
            critical: 0,
            ignoreShield: 0,
            reflected: 0,
            split: 0,
            baseDamage: 0,
          };
          const res = this._previewDamagePipeline(bonusItem, 0, actionContext, activeSkill);
          if (res.damage > 0 || res.hasPendingLazy || res.modifiers.length > 0) {
            bonuses.push({
              channel: ch,
              label: chLabels[ch],
              damage: res.damage,
              hasPendingLazy: res.hasPendingLazy,
              modifiers: res.modifiers,
            });
          }
        }
      }

      return { hit, crit: critPreview, attack, bonuses };
    } finally {
      this.attrPipeline.readOnlyDepth -= 1;
    }
  }

  getViewState() {
    const buildPetState = (pet) => {
      const isActive = pet.position === 1;
      const feature = pet.featureId ? this.configStore.featuresById.get(pet.featureId) : null;
      const emblems = pet.emblems.map(eid => this.configStore.emblemsById.get(eid) || { id: eid, name: `纹章${eid}`, tips: '' });
      return {
        pid: pet.pid,
        team: pet.team,
        position: pet.position,
        monsterId: pet.monsterId,
        name: pet.name,
        sex: pet.sex,
        type1: pet.type1,
        type2: pet.type2,
        level: pet.init.level,
        character: this.configStore.dslConfig.character(pet.init.character),
        alive: pet.alive,
        hp: pet.hp,
        mhp: pet.mhp,
        anger: pet.anger,
        stages: {
          atk: pet.atkStage, def: pet.defStage, spk: pet.spkStage, spf: pet.spfStage, spd: pet.spdStage,
          hit: pet.accuracyStage, eva: pet.evasionStage,
        },
        feature: feature ? { id: feature.id, name: feature.name, tips: feature.tips } : null,
        emblems: emblems.map(e => ({ id: e.id, name: e.name, tips: e.tips })),
        items: pet.items.map(it => ({ ...it })),
        buffs: pet.buffs.filter(b => !b.removed).map(b => ({
          id: b.id,
          name: b.name,
          tips: this.configStore.dslConfig.buff(b.id).tips || '',
          round: b.round,
          count: b.count,
          point: b.point,
          value: b.value,
          maxCount: b.maxCount,
          maxPoint: b.maxPoint,
          roundMerge: b.roundMerge,
          countMerge: b.countMerge,
          pointMerge: b.pointMerge,
          valueMerge: b.valueMerge,
          elapse: b.elapse,
          vars: { ...b.vars },
        })),
        stats: isActive ? this.inspectPetAttrs(pet) : null,
        skills: pet.skillIds.map(sid => {
          const cfg = this.configStore.dslConfig.skill(sid);
          const attrs = isActive ? this.inspectSkillAttrs(pet, sid) : null;
          return {
            id: cfg.id,
            name: cfg.name,
            tips: cfg.tips,
            category: cfg.category,
            isUltimate: cfg.category === 80 || cfg.category === 81,
            type1: cfg.type1,
            vars: { ...this.getSkillVarsObj(pet, sid) },
            attrs,
            damagePreview: isActive ? this.estimateSkillDamage(pet, sid, attrs) : null,
          };
        }),
      };
    };

    const weatherObj = this.arena.weatherId > 0 ? this.configStore.weathersById.get(this.arena.weatherId) : null;
    return {
      phase: this.phase,
      pendingFaintTeams: [...this.pendingFaintTeams],
      round: this.arena.round,
      turn: this.arena.turn,
      end: this.arena.end,
      seed: this.rng.initialSeed,
      rngCalls: this.rng.calls,
      actionCount: this.actionHistory.length,
      debugModified: this.debugModified,
      weather: weatherObj ? { id: weatherObj.id, name: weatherObj.name, tips: weatherObj.tips } : null,
      teams: [1, 2].map(t => ({
        team: t,
        active: buildPetState(this.getActivePet(t)),
        pets: this.pets.filter(p => p.team === t).map(buildPetState),
      })),
      turnRecords: [...this.arena.turnRecords],
      logs: [...this.logs],
    };
  }

  _drainTimelineLogs() {
    if (this._timelineLogCursor >= this.logs.length) return [];
    const out = this.logs.slice(this._timelineLogCursor);
    this._timelineLogCursor = this.logs.length;
    return out;
  }

  drainUnsyncedLogs() {
    return this._drainTimelineLogs();
  }

  drainTimeline() {
    const out = this.timeline;
    this.timeline = [];
    const trailing = this._drainTimelineLogs();
    if (trailing.length > 0 && out.length > 0) {
      out[out.length - 1].engineLogs = [...(out[out.length - 1].engineLogs || []), ...trailing];
    }
    return out;
  }

  _activeSkillLogName(skillId) {
    const sid = Number(skillId || 0);
    if (this.activeSkillForAction && this.activeSkillForAction.skillId === sid && this.activeSkillForAction.logName) {
      return this.activeSkillForAction.logName;
    }
    return this.configStore.sourceName('skill', sid);
  }

  _inferNonSystemSourceLabel(fallback = '') {
    const candidates = [
      this.currentExecutingSource,
      ...this.arena.sourceStack.slice().reverse(),
    ];
    for (const src of candidates) {
      if (!src) continue;
      if (src.buff) return this.configStore.sourceName('buff', src.buff) || fallback;
      if (src.skill) return this._activeSkillLogName(src.skill) || fallback;
      if (src.emblem) return this.configStore.sourceName('emblem', src.emblem) || fallback;
      if (src.feature) return this.configStore.sourceName('feature', src.feature) || fallback;
      if (src.item) return this.configStore.sourceName('item', src.item) || fallback;
      if (src.weather) return this.configStore.sourceName('weather', src.weather) || fallback;
    }
    return fallback;
  }

  _inferSourceLabel(fallback = '') {
    const src = this.currentExecutingSource || this.arena.sourceStack.at(-1);
    if (!src) return fallback;
    if (src.buff) return this.configStore.sourceName('buff', src.buff) || fallback;
    if (src.skill) return this._activeSkillLogName(src.skill) || fallback;
    if (src.emblem) return this.configStore.sourceName('emblem', src.emblem) || fallback;
    if (src.feature) return this.configStore.sourceName('feature', src.feature) || fallback;
    if (src.item) return this.configStore.sourceName('item', src.item) || fallback;
    if (src.weather) return this.configStore.sourceName('weather', src.weather) || fallback;
    if (src.system) {
      const name = this.configStore.sourceName('system', src.system);
      return name ? name.replace(/，/g, '·') : fallback;
    }
    return fallback;
  }

  _recordPendingMoveHpChange(side, kind, amount) {
    const pm = this._pendingMoveEmit;
    if (!pm || pm.emitted) return;
    const change = Math.floor(Number(amount) || 0);
    if (change <= 0) return;
    if (kind === 'Heal') {
      const existing = pm.hpChanges.find(h => h.side === side && h.kind === 'Heal');
      if (existing) {
        existing.change += change;
        return;
      }
    }
    pm.hpChanges.push({ side, kind, change });
  }

  _flushPendingMove() {
    const pm = this._pendingMoveEmit;
    if (!pm || pm.emitted) return;
    pm.emitted = true;
    this._pushTimeline({
      type: 'move',
      side: pm.side,
      actorName: pm.actorName,
      skillId: pm.skillId,
      skillName: pm.skillName,
      category: pm.category,
      preAnger: pm.preAnger,
      postCostAnger: pm.postCostAnger,
      critical: pm.record.critical > 0 ? 1 : 0,
      miss: pm.record.hit === 0 ? 1 : 0,
      rate: pm.record.typeRate || 100,
      damages: pm.damages.length ? [...pm.damages] : [Math.max(0, pm.record.attackDamage > 0 ? pm.record.attackDamage : 0)],
      hpChanges: pm.hpChanges.length ? pm.hpChanges.map(h => ({ ...h })) : null,
    });
  }

  _pushTimeline(event) {
    if (!this.recordTimeline) return;
    this.timeline.push({
      ...event,
      round: event.round ?? this.arena.round,
      engineLogs: this._drainTimelineLogs(),
      state: this.getViewState(),
    });
  }

  // =========================================================================
  // Deterministic Replay Export & Reconstruction
  // =========================================================================
  exportReplay() {
    return {
      fileType: 'seer2-battle-replay',
      version: 1,
      seed: this.initialSetup.seed,
      weatherId: this.initialSetup.weatherId,
      leftTeam: structuredClone(this.initialSetup.leftTeam),
      rightTeam: structuredClone(this.initialSetup.rightTeam),
      actions: structuredClone(this.actionHistory),
      debugModified: this.debugModified,
    };
  }

  static fromReplay({ configStore, compiled, replay, upToStep = Infinity }) {
    if (!replay || !replay.leftTeam || !replay.rightTeam) {
      throw new Error('无效的对局回放数据');
    }
    const eng = new BattleEngine({
      configStore,
      compiled,
      seed: Number(replay.seed) || 1,
      weatherId: Number(replay.weatherId) || 0,
      leftTeam: structuredClone(replay.leftTeam),
      rightTeam: structuredClone(replay.rightTeam),
    });
    const steps = Array.isArray(replay.actions) ? replay.actions : [];
    const limit = Math.min(steps.length, Math.max(0, Number(upToStep)));
    for (let i = 0; i < limit; i += 1) {
      if (eng.phase === 'ended') break;
      const step = steps[i];
      if (step.type === 'round' && eng.phase === 'waiting_input') {
        eng.submitRoundActions(step.left, step.right);
      } else if (step.type === 'faintSwitch' && eng.phase === 'waiting_faint_switch') {
        eng.submitFaintSwitch(step.team, step.toPid);
      }
    }
    return eng;
  }

  // =========================================================================
  // Sandbox / Training Panel Debug Helpers
  // =========================================================================
  debugSetHp(pid, hp) {
    const pet = this.petsByPid.get(Number(pid));
    if (!pet) return;
    this.debugModified = true;
    pet.hp = Math.min(pet.mhp, Math.floor(Number(hp)));
    pet.alive = pet.hp > 0 ? 1 : 0;
    this.attrPipeline.invalidate();
    this.log('phase', `[沙盒] ${pet.name} 体力调整为 ${pet.hp}/${pet.mhp}`);
  }

  debugSetAnger(pid, anger) {
    const pet = this.petsByPid.get(Number(pid));
    if (!pet) return;
    this.debugModified = true;
    pet.anger = Math.max(0, Math.min(100, Math.floor(Number(anger))));
    this.attrPipeline.invalidate();
    this.log('phase', `[沙盒] ${pet.name} 怒气调整为 ${pet.anger}/100`);
  }

  debugAttachBuff(pid, buffId, optsOrCount = {}, round = 0) {
    const pet = this.petsByPid.get(Number(pid));
    if (!pet) return;
    this.debugModified = true;
    let opts = {};
    if (optsOrCount && typeof optsOrCount === 'object') {
      opts = { ...optsOrCount };
    } else {
      if (optsOrCount !== undefined && optsOrCount !== null) opts.count = Math.max(0, Math.floor(Number(optsOrCount)));
      if (Number(round) > 0) opts.round = Math.floor(Number(round));
    }
    this.attachBuff(pet, Number(buffId), opts, pet);
  }

  debugRemoveBuff(pid, buffId) {
    const pet = this.petsByPid.get(Number(pid));
    if (!pet) return;
    this.debugModified = true;
    this.removeBuff(pet, Number(buffId));
  }

  debugSetWeather(weatherId) {
    this.debugModified = true;
    const next = Math.floor(Number(weatherId) || 0);
    this.arena.weatherId = next;
    this.attrPipeline.invalidate();
    const name = next > 0 ? this.configStore.sourceName('weather', next) : '无天气';
    this.log('weather', `[沙盒] 天气切换为「${name}」`);
  }
}
