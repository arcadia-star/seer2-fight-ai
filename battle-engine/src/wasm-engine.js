/**
 * Thin JS facade over the Rust `seer2-fight-wasm` module (powered by `abi-rs`).
 * All DSL parsing, compilation, attribute evaluation, damage settlement, and replay execution
 * live exclusively in Rust (`fight-core/core`).
 */
import { instantiateAbiWasm } from './abi.js';

let abiAdapter = null;
let initPromise = null;

const DEFAULT_WASM_URL = new URL('../wasm/seer2_fight_wasm.wasm', import.meta.url);

const finalizer = typeof FinalizationRegistry !== 'undefined'
  ? new FinalizationRegistry(({ freeFn, ptr }) => {
      try {
        if (abiAdapter && !ptr.isNull) abiAdapter.freePtr(freeFn, ptr);
      } catch { /* ignore during shutdown */ }
    })
  : null;

function requireAdapter() {
  if (!abiAdapter) {
    throw new Error('WASM 战斗内核尚未初始化，请先调用 await initFightWasm()');
  }
  return abiAdapter;
}

function unwrapResp(resp) {
  if (!resp || !resp.ok) {
    throw new Error(resp?.error || 'WASM 调用失败');
  }
  return resp.data;
}

/** Initialize the singleton Rust WASM battle kernel (idempotent). */
export async function initFightWasm(wasmSource = DEFAULT_WASM_URL) {
  if (abiAdapter) return abiAdapter;
  if (!initPromise) {
    initPromise = instantiateAbiWasm(wasmSource)
      .then((adapter) => {
        abiAdapter = adapter;
        return adapter;
      })
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  return initPromise;
}

export function isFightWasmReady() {
  return abiAdapter !== null;
}

/** Read-only static metadata store hydrated directly from Rust `DslConfigStore`. */
export class WasmConfigStore {
  constructor(meta) {
    this.monstersById = new Map();
    for (const m of meta.monsters || []) {
      this.monstersById.set(m.id, Object.freeze({ ...m, moveIds: Object.freeze([...(m.moveIds || [])]) }));
    }
    this.skillsById = new Map((meta.skills || []).map((s) => [s.id, Object.freeze(s)]));
    this.buffsById = new Map((meta.buffs || []).map((b) => [b.id, Object.freeze(b)]));
    this.charactersById = new Map((meta.characters || []).map((c) => [c.id, Object.freeze(c)]));
    this.itemsById = new Map((meta.items || []).map((it) => [it.id, Object.freeze(it)]));
    this.emblemsById = new Map((meta.emblems || []).map((e) => [e.id, Object.freeze(e)]));
    this.featuresById = new Map((meta.features || []).map((f) => [f.id, Object.freeze(f)]));
    this.transformsById = new Map((meta.transforms || []).map((t) => [t.id, Object.freeze(t)]));
    this.weathersById = new Map((meta.weathers || []).map((w) => [w.id, Object.freeze(w)]));

    this.typeRates = new Map();
    for (const r of meta.typeRates || []) {
      this.typeRates.set(`${r.atkType}:${r.defType}`, r.rate);
    }

    this.monsters = Object.freeze([...this.monstersById.values()].sort((a, b) => a.id - b.id));
    this.skills = Object.freeze([...this.skillsById.values()].sort((a, b) => a.id - b.id));
    this.buffs = Object.freeze([...this.buffsById.values()].sort((a, b) => a.id - b.id));
    this.characters = Object.freeze([...this.charactersById.values()].sort((a, b) => a.id - b.id));
    this.items = Object.freeze([...this.itemsById.values()].sort((a, b) => a.id - b.id));
    this.emblems = Object.freeze([...this.emblemsById.values()].sort((a, b) => a.id - b.id));
    this.features = Object.freeze([...this.featuresById.values()].sort((a, b) => a.id - b.id));
    this.transforms = Object.freeze([...this.transformsById.values()].sort((a, b) => a.id - b.id));
    this.weathers = Object.freeze([...this.weathersById.values()].sort((a, b) => a.id - b.id));

    this.dslConfig = Object.freeze({
      monsters: this.monsters,
      skills: this.skills,
      buffs: this.buffs,
      characters: this.characters,
      items: this.items,
      monster: (id) => this.monstersById.get(Number(id)) || {
        id: Number(id), name: '', evolveFrom: 0, type1: 1, type2: 0,
        hp: 60, atk: 60, def: 60, spk: 60, spf: 60, spd: 60, height: 50, weight: 50, moveIds: [],
      },
      skill: (id) => this.skillsById.get(Number(id)) || {
        id: Number(id), name: '', flavor: '', tips: '', category: 1, type1: 1, power: 0, anger: 0, combo: 1, accuracy: 100, critical: 5, priority: 0,
      },
      buff: (id) => this.buffsById.get(Number(id)) || {
        id: Number(id), name: '', flavor: '', tips: '', elapse: 0, defaultRound: 1, maxCount: 0, maxPoint: 0,
        roundMerge: 'set', countMerge: 'add', pointMerge: 'add', valueMerge: 'set',
      },
      character: (id) => this.charactersById.get(Number(id)) || {
        id: Number(id), name: '', hp: 100, atk: 100, def: 100, spk: 100, spf: 100, spd: 100,
      },
      item: (id) => this.itemsById.get(Number(id)) || { id: Number(id), name: '' },
      typeRate: (atkType, defType) => {
        const rate = this.typeRates.get(`${Number(atkType)}:${Number(defType)}`);
        return rate === undefined ? 100 : rate;
      },
    });
  }

  getEvolutionChain(monsterId) {
    const chain = [];
    const visited = new Set();
    let curId = Number(monsterId || 0);
    while (curId > 0 && !visited.has(curId)) {
      visited.add(curId);
      const m = this.monstersById.get(curId);
      if (!m) break;
      chain.push(m);
      const nextId = Number(m.evolveFrom || 0);
      if (nextId <= 0 || nextId >= curId) break;
      curId = nextId;
    }
    return chain;
  }

  getLearnableSkillOrigins(monsterId) {
    const origins = new Map();
    for (const m of this.getEvolutionChain(monsterId)) {
      for (const sid of m.moveIds || []) {
        const id = Number(sid);
        if (id > 0 && !origins.has(id)) {
          origins.set(id, m);
        }
      }
    }
    return origins;
  }

  getLearnableSkillIds(monsterId) {
    return [...this.getLearnableSkillOrigins(monsterId).keys()];
  }

  sourceName(kind, id) {
    const n = Number(id);
    if (kind === 'skill') return this.skillsById.get(n)?.name || `技能${n}`;
    if (kind === 'buff') return this.buffsById.get(n)?.name || `印记${n}`;
    if (kind === 'emblem') return this.emblemsById.get(n)?.name || `纹章${n}`;
    if (kind === 'feature') return this.featuresById.get(n)?.name || `特性${n}`;
    if (kind === 'transform') return this.transformsById.get(n)?.name || `变身${n}`;
    if (kind === 'item') return this.itemsById.get(n)?.name || `道具${n}`;
    if (kind === 'weather') return this.weathersById.get(n)?.name || `天气${n}`;
    return `${kind}:${n}`;
  }
}

/** Opaque compiled workspace handle held in Rust WASM memory. */
export class WasmCompiledWorkspace {
  constructor(ptr, stats) {
    this._ptr = ptr;
    this.totalBlocks = stats.totalBlocks;
    this.extFnNames = Object.freeze([...(stats.extFnNames || [])]);
    this.sources = Object.freeze({
      skill: Object.freeze({ size: stats.skillCount }),
      buff: Object.freeze({ size: stats.buffCount }),
      emblem: Object.freeze({ size: stats.emblemCount }),
      feature: Object.freeze({ size: stats.featureCount }),
      transform: Object.freeze({ size: stats.transformCount || 0 }),
      weather: Object.freeze({ size: stats.weatherCount }),
      system: Object.freeze({ size: stats.systemCount }),
    });
    finalizer?.register(this, { freeFn: '__free_WorkspaceHandle', ptr }, this);
  }

  free() {
    if (this._ptr && !this._ptr.isNull) {
      finalizer?.unregister(this);
      requireAdapter().freePtr('__free_WorkspaceHandle', this._ptr);
    }
  }
}

/** Compile `demo.json` + `static-config.json` inside Rust WASM and hydrate JS metadata. */
export function loadWasmWorkspace(demoData, staticConfig) {
  const adapter = requireAdapter();
  const ptr = adapter.callWithPtr('workspace_load', demoData, staticConfig);
  const resp = adapter.callWithJson('workspace_meta', ptr);
  if (!resp || !resp.ok) {
    adapter.freePtr('__free_WorkspaceHandle', ptr);
    throw new Error(resp?.error || '编译 DSL 配置失败');
  }
  const meta = resp.data;
  const configStore = new WasmConfigStore(meta);
  const compiled = new WasmCompiledWorkspace(ptr, meta.compileStats);
  return { configStore, compiled };
}

function normalizeActionForRust(action) {
  if (!action || action.type === 'pass') return { type: 'pass' };
  if (action.type === 'switch') return { type: 'switch', toPid: Number(action.toPid) };
  if (action.type === 'useItem') {
    return {
      type: 'useItem',
      itemId: Number(action.itemId || 0),
      targetPid: Number(action.targetPid || 0),
    };
  }
  if (action.type === 'skill') {
    return {
      type: 'skill',
      skillId: Number(action.skillId || 0),
      targetPid: Number(action.targetPid || 0),
    };
  }
  return { type: 'pass' };
}

function normalizeTeamForRust(team) {
  return {
    pets: (team?.pets || []).map((p) => {
      const out = { monsterId: Number(p.monsterId) };
      if (p.name !== undefined) out.name = p.name;
      if (p.level !== undefined) out.level = Number(p.level);
      if (p.character !== undefined) out.character = Number(p.character);
      if (p.height !== undefined) out.height = Number(p.height);
      if (p.weight !== undefined) out.weight = Number(p.weight);
      if (p.sex !== undefined) out.sex = Number(p.sex);
      if (p.hp !== undefined) out.hp = Number(p.hp);
      if (p.mhp !== undefined) out.mhp = Number(p.mhp);
      if (p.iv !== undefined) out.iv = p.iv;
      if (p.ev !== undefined) out.ev = p.ev;
      if (Array.isArray(p.skillIds)) out.skillIds = p.skillIds.map(Number);
      if (Array.isArray(p.normalSkillIds)) out.normalSkillIds = p.normalSkillIds.map(Number);
      if (p.ultimateSkillId !== undefined) out.ultimateSkillId = Number(p.ultimateSkillId);
      if (p.featureId !== undefined) out.featureId = Number(p.featureId);
      if (p.transformId !== undefined) out.transformId = Number(p.transformId);
      if (Array.isArray(p.emblems)) out.emblems = p.emblems.map(Number);
      if (Array.isArray(p.items)) out.items = p.items.map((it) => ({ id: Number(it.id), count: Number(it.count ?? 1) }));
      return out;
    }),
    bagItems: Array.isArray(team?.bagItems)
      ? team.bagItems.map((it) => ({ id: Number(it.id), count: Number(it.count ?? 1) })).filter((it) => it.id > 0 && it.count > 0)
      : [],
  };
}

function makePetProxy(engine, pid) {
  const snap = () => engine._findPetSnap(pid);
  return {
    get pid() { return pid; },
    get team() { return snap()?.team ?? 0; },
    get position() { return snap()?.position ?? 0; },
    get name() { return snap()?.name ?? ''; },
    get alive() { return snap()?.alive ?? 0; },
    get hp() { return snap()?.hp ?? 0; },
    set hp(v) { engine._debugOp({ op: 'setHp', pid, hp: Math.floor(Number(v)), isDebug: false }); },
    get mhp() { return snap()?.mhp ?? 0; },
    get anger() { return snap()?.anger ?? 0; },
    set anger(v) { engine._debugOp({ op: 'setAnger', pid, anger: Math.floor(Number(v)), isDebug: false }); },
    get atkStage() { return snap()?.stages?.atk ?? 0; },
    set atkStage(v) { engine._debugOp({ op: 'setStage', pid, attr: 'atk', value: Math.floor(Number(v)) }); },
    get defStage() { return snap()?.stages?.def ?? 0; },
    set defStage(v) { engine._debugOp({ op: 'setStage', pid, attr: 'def', value: Math.floor(Number(v)) }); },
    get spkStage() { return snap()?.stages?.spk ?? 0; },
    set spkStage(v) { engine._debugOp({ op: 'setStage', pid, attr: 'spk', value: Math.floor(Number(v)) }); },
    get spfStage() { return snap()?.stages?.spf ?? 0; },
    set spfStage(v) { engine._debugOp({ op: 'setStage', pid, attr: 'spf', value: Math.floor(Number(v)) }); },
    get spdStage() { return snap()?.stages?.spd ?? 0; },
    set spdStage(v) { engine._debugOp({ op: 'setStage', pid, attr: 'spd', value: Math.floor(Number(v)) }); },
    get accuracyStage() { return snap()?.stages?.hit ?? 0; },
    set accuracyStage(v) { engine._debugOp({ op: 'setStage', pid, attr: 'hit', value: Math.floor(Number(v)) }); },
    get evasionStage() { return snap()?.stages?.eva ?? 0; },
    set evasionStage(v) { engine._debugOp({ op: 'setStage', pid, attr: 'eva', value: Math.floor(Number(v)) }); },
    get buffs() { return snap()?.buffs ?? []; },
  };
}

/**
 * Rust WASM-backed BattleEngine exposing the exact JS API consumed by `client/app.js` and `tests/engine.test.mjs`.
 */
export class BattleEngine {
  constructor(init) {
    if (init && init.__fromPtr) {
      this._ptr = init.__fromPtr;
      this.configStore = init.configStore;
      this.compiled = init.compiled;
      this._recordTimeline = Boolean(init.recordTimeline);
    } else {
      const { configStore, compiled, seed = 20260101, weatherId = 0, allowItems = true, leftTeam, rightTeam, recordTimeline = false } = init;
      const adapter = requireAdapter();
      const setup = {
        seed: (Number(seed) >>> 0) || 1,
        weatherId: Number(weatherId || 0),
        allowItems: allowItems !== false,
        leftTeam: normalizeTeamForRust(leftTeam),
        rightTeam: normalizeTeamForRust(rightTeam),
        recordTimeline: Boolean(recordTimeline),
      };
      const ptr = adapter.callWithPtr('engine_new', compiled._ptr, setup);
      const check = adapter.callWithJson('engine_check', ptr);
      if (!check || !check.ok) {
        adapter.freePtr('__free_EngineHandle', ptr);
        throw new Error(check?.error || '创建对战引擎失败');
      }
      this._ptr = ptr;
      this.configStore = configStore;
      this.compiled = compiled;
      this._recordTimeline = Boolean(recordTimeline);
    }

    this._lastView = null;
    finalizer?.register(this, { freeFn: '__free_EngineHandle', ptr: this._ptr }, this);

    this.attrPipeline = {
      settleSkillAttr: (petOrPid, skillId, attr) => {
        const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
        return this._debugOp({ op: 'settleSkillAttr', pid, skillId: Number(skillId), attr: String(attr) });
      },
      clearTurnLazy: () => {
        this._debugOp({ op: 'clearTurnLazy' });
      },
      invalidate: () => {
        this._debugOp({ op: 'invalidateCache' });
      },
      settledLazy: {
        get size() {
          return this._owner._status().settledLazyCount;
        },
        _owner: this,
      },
    };
  }

  static fromReplay({ configStore, compiled, replay, upToStep = Infinity, recordTimeline = false }) {
    if (!replay || !replay.leftTeam || !replay.rightTeam) {
      throw new Error('无效的对局回放数据');
    }
    const adapter = requireAdapter();
    const req = {
      replay: {
        fileType: replay.fileType || 'seer2-battle-replay',
        version: replay.version || 1,
        seed: (Number(replay.seed) >>> 0) || 1,
        weatherId: Number(replay.weatherId || 0),
        allowItems: replay.allowItems !== false,
        leftTeam: normalizeTeamForRust(replay.leftTeam),
        rightTeam: normalizeTeamForRust(replay.rightTeam),
        actions: (replay.actions || []).map((a) => (
          a.type === 'round'
            ? { type: 'round', left: normalizeActionForRust(a.left), right: normalizeActionForRust(a.right) }
            : { type: 'faintSwitch', team: Number(a.team), toPid: Number(a.toPid) }
        )),
        debugModified: Boolean(replay.debugModified),
      },
      upToStep: Number.isFinite(upToStep) ? Math.max(0, Math.floor(Number(upToStep))) : null,
      recordTimeline: Boolean(recordTimeline),
    };
    const ptr = adapter.callWithPtr('engine_from_replay', compiled._ptr, req);
    const check = adapter.callWithJson('engine_check', ptr);
    if (!check || !check.ok) {
      adapter.freePtr('__free_EngineHandle', ptr);
      throw new Error(check?.error || '回放重建失败');
    }
    return new BattleEngine({ __fromPtr: ptr, configStore, compiled, recordTimeline });
  }

  free() {
    if (this._ptr && !this._ptr.isNull) {
      finalizer?.unregister(this);
      requireAdapter().freePtr('__free_EngineHandle', this._ptr);
    }
  }

  _status() {
    return unwrapResp(requireAdapter().callWithJson('engine_check', this._ptr));
  }

  _debugOp(req) {
    this._lastView = null;
    return unwrapResp(requireAdapter().callWithJson('engine_debug_op', this._ptr, req));
  }

  _ensureView() {
    if (!this._lastView) {
      this._lastView = unwrapResp(requireAdapter().callWithJson('engine_get_view_state', this._ptr));
    }
    return this._lastView;
  }

  _findPetSnap(pid) {
    const view = this._ensureView();
    for (const t of view.teams) {
      const found = t.pets.find((p) => p.pid === pid);
      if (found) return found;
    }
    return null;
  }

  get recordTimeline() {
    return this._recordTimeline;
  }

  set recordTimeline(enabled) {
    this._recordTimeline = Boolean(enabled);
    this._debugOp({ op: 'setRecordTimeline', enabled: this._recordTimeline });
  }

  get phase() {
    return this._status().phase;
  }

  get pendingFaintTeams() {
    return this._status().pendingFaintTeams;
  }

  get rng() {
    const st = this._status();
    return { initialSeed: st.seed, calls: st.rngCalls };
  }

  get arena() {
    const view = this._ensureView();
    return {
      round: view.round,
      turn: view.turn,
      end: view.end,
      turnRecords: view.turnRecords,
    };
  }

  get logs() {
    return this._ensureView().logs;
  }

  get pets() {
    const view = this._ensureView();
    const list = [];
    for (const t of view.teams) {
      for (const p of t.pets) {
        list.push(makePetProxy(this, p.pid));
      }
    }
    return list;
  }

  getActivePet(team) {
    const view = this._ensureView();
    const t = view.teams.find((x) => x.team === Number(team));
    if (!t?.active) return null;
    return makePetProxy(this, t.active.pid);
  }

  getViewState() {
    this._lastView = unwrapResp(requireAdapter().callWithJson('engine_get_view_state', this._ptr));
    return this._lastView;
  }

  submitRoundActions(leftAction, rightAction) {
    this._lastView = unwrapResp(requireAdapter().callWithJson('engine_submit_round', this._ptr, {
      left: normalizeActionForRust(leftAction),
      right: normalizeActionForRust(rightAction),
    }));
    return this._lastView;
  }

  submitFaintSwitch(team, toPid) {
    this._lastView = unwrapResp(requireAdapter().callWithJson('engine_submit_faint_switch', this._ptr, {
      team: Number(team),
      toPid: Number(toPid),
    }));
    return this._lastView;
  }

  drainTimeline() {
    return unwrapResp(requireAdapter().callWithJson('engine_drain_timeline', this._ptr));
  }

  drainUnsyncedLogs() {
    return unwrapResp(requireAdapter().callWithJson('engine_drain_unsynced_logs', this._ptr));
  }

  exportReplay() {
    return unwrapResp(requireAdapter().callWithJson('engine_export_replay', this._ptr));
  }

  // Sandbox debug helpers
  debugSetHp(pid, hp) {
    this._debugOp({ op: 'setHp', pid: Number(pid), hp: Math.floor(Number(hp)), isDebug: true });
  }

  debugSetAnger(pid, anger) {
    this._debugOp({ op: 'setAnger', pid: Number(pid), anger: Math.floor(Number(anger)), isDebug: true });
  }

  debugAttachBuff(pid, buffId, optsOrCount = {}, round = 0) {
    let opts = {};
    if (optsOrCount && typeof optsOrCount === 'object') {
      opts = { ...optsOrCount };
    } else {
      if (optsOrCount !== undefined && optsOrCount !== null) opts.count = Math.max(0, Math.floor(Number(optsOrCount)));
      if (Number(round) > 0) opts.round = Math.floor(Number(round));
    }
    this._debugOp({ op: 'attachBuff', pid: Number(pid), buffId: Number(buffId), opts, isDebug: true });
  }

  debugRemoveBuff(pid, buffId) {
    this._debugOp({ op: 'removeBuff', pid: Number(pid), buffId: Number(buffId), isDebug: true });
  }

  debugSetWeather(weatherId) {
    this._debugOp({ op: 'setWeather', weatherId: Number(weatherId || 0) });
  }

  // Direct inspection / test sandbox helpers
  attachBuff(petOrPid, buffId, opts = {}) {
    const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
    return this._debugOp({ op: 'attachBuff', pid, buffId: Number(buffId), opts: opts || {}, isDebug: false });
  }

  removeBuff(petOrPid, buffId) {
    const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
    this._debugOp({ op: 'removeBuff', pid, buffId: Number(buffId), isDebug: false });
  }

  consumeBuff(petOrPid, buffId, opts = {}) {
    const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
    return this._debugOp({ op: 'consumeBuff', pid, buffId: Number(buffId), opts: opts || {} });
  }

  changePetState(petOrPid, attr, op, rawAmount) {
    const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
    return this._debugOp({
      op: 'changePetState',
      pid,
      attr: String(attr),
      stateOp: String(op),
      amount: Number(rawAmount),
    });
  }

  dealHurt(srcPetOrPid, tgtPetOrPid, amount, channel = 'fixed', fifthArg = null) {
    const sourcePid = srcPetOrPid == null ? null : (typeof srcPetOrPid === 'number' ? srcPetOrPid : srcPetOrPid.pid);
    const targetPid = typeof tgtPetOrPid === 'number' ? tgtPetOrPid : tgtPetOrPid.pid;
    const opts = (fifthArg && typeof fifthArg === 'object') ? fifthArg : (typeof fifthArg === 'number' ? { category: fifthArg } : {});
    return this._debugOp({
      op: 'dealHurt',
      sourcePid,
      targetPid,
      amount: Number(amount || 0),
      channel: String(channel),
      category: opts.category !== undefined ? Number(opts.category) : null,
      critical: Number(opts.critical || 0),
      ignoreShield: Number(opts.ignoreShield || 0),
      reflected: Number(opts.reflected || 0),
      split: Number(opts.split || 0),
      nonLethal: Number(opts.nonLethal || 0),
    });
  }

  _checkFaintReplacements() {
    this._debugOp({ op: 'checkFaintReplacements' });
  }

  inspectPetAttrs(petOrPid) {
    const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
    return this._debugOp({ op: 'inspectPetAttrs', pid });
  }

  inspectSkillAttrs(petOrPid, skillId) {
    const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
    return this._debugOp({ op: 'inspectSkillAttrs', pid, skillId: Number(skillId) });
  }

  makePetView(petOrPid) {
    const pid = typeof petOrPid === 'number' ? petOrPid : petOrPid.pid;
    const engine = this;
    return {
      get pid() { return pid; },
      hasBuff(buffId) {
        const snap = engine._findPetSnap(pid);
        return Boolean(snap?.buffs?.some((b) => b.id === Number(buffId)));
      },
      buff(buffId) {
        const snap = engine._findPetSnap(pid);
        const found = snap?.buffs?.find((b) => b.id === Number(buffId));
        if (found) return found;
        const cfg = engine.configStore.dslConfig.buff(buffId);
        return {
          id: Number(buffId),
          name: cfg.name,
          elapse: cfg.elapse,
          round: 0,
          count: 0,
          point: 0,
          value: 0,
          maxCount: cfg.maxCount,
          maxPoint: cfg.maxPoint,
        };
      },
      skill(skillId) {
        const attrs = engine.inspectSkillAttrs(pid, skillId);
        const out = { id: Number(skillId) };
        for (const [k, v] of Object.entries(attrs || {})) {
          out[k] = v.value;
        }
        return out;
      },
      get weight() {
        return engine.inspectPetAttrs(pid)?.weight?.value ?? 0;
      },
      get height() {
        return engine.inspectPetAttrs(pid)?.height?.value ?? 0;
      },
      get atk() { return engine.inspectPetAttrs(pid)?.atk?.value ?? 0; },
      get def() { return engine.inspectPetAttrs(pid)?.def?.value ?? 0; },
      get spk() { return engine.inspectPetAttrs(pid)?.spk?.value ?? 0; },
      get spf() { return engine.inspectPetAttrs(pid)?.spf?.value ?? 0; },
      get spd() { return engine.inspectPetAttrs(pid)?.spd?.value ?? 0; },
    };
  }
}
