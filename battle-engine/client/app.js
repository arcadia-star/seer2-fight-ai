import { initFightWasm, loadWasmWorkspace, BattleEngine } from '../src/wasm-engine.js';
import {
  PET_TYPE_MAP,
  PET_TYPE_COLORS,
  petTypeName,
  skillCategoryName,
} from '../src/constants.js';
import {
  buildStartFrame,
  buildSnapshotFrame,
  timelineToFrames,
  formatEngineLogsToHtml,
  formatBuffTipsText,
} from '../src/fight-ui-adapter.js';
import { FightUiBridge } from './fight-ui-bridge.js';

const STORAGE_KEY = 'seer2-battle-setup-v2';
const EDITOR_DSL_STORAGE_KEY = 'seer2-effect-editor-v1';
const EDITOR_STATIC_STORAGE_KEY = 'seer2-static-config-v1';
const LIVE_CHANNEL_NAME = 'seer2-dsl-live-config';
const CONFIG_SOURCE_LABELS = {
  'editor-live': '编辑器实时同步',
  'editor-dev': '编辑器开发模式同步',
  'editor-storage': '编辑器本地缓存',
  'default-files': '默认配置文件',
};
const STAT_ROWS = [
  { key: 'hp', label: '体力' },
  { key: 'atk', label: '物攻' },
  { key: 'def', label: '物防' },
  { key: 'spk', label: '特攻' },
  { key: 'spf', label: '特防' },
  { key: 'spd', label: '速度' },
];
const EV_PRESETS = [
  { id: 'atk_spd', label: '物攻高速 · 开朗', character: 19, ev: { hp: 0, atk: 255, def: 0, spk: 0, spf: 0, spd: 255 } },
  { id: 'atk_hp', label: '物攻强攻 · 固执', character: 2, ev: { hp: 255, atk: 255, def: 0, spk: 0, spf: 0, spd: 0 } },
  { id: 'spk_spd', label: '特攻高速 · 胆小', character: 17, ev: { hp: 0, atk: 0, def: 0, spk: 255, spf: 0, spd: 255 } },
  { id: 'spk_hp', label: '特攻强攻 · 保守', character: 9, ev: { hp: 255, atk: 0, def: 0, spk: 255, spf: 0, spd: 0 } },
  { id: 'def_tank', label: '物防耐久 · 大胆', character: 5, ev: { hp: 255, atk: 0, def: 255, spk: 0, spf: 0, spd: 0 } },
  { id: 'spf_tank', label: '特防耐久 · 沉着', character: 13, ev: { hp: 255, atk: 0, def: 0, spk: 0, spf: 255, spd: 0 } },
];

const CORE_SKILL_ATTRS = ['power', 'anger', 'priority', 'combo', 'accuracyRate', 'criticalRate'];
const EXTRA_SKILL_ATTRS = ['enable', 'moveCount', 'accuracy', 'critical', 'ignoreShield', 'typeRate', 'oppoDefStage', 'oppoSpfStage'];
const DISPLAY_PET_STATS = ['atk', 'def', 'spk', 'spf', 'spd', 'evasionRate'];

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');
const escBr = (s) => esc(s).replace(/\r\n/g, '\n').replace(/\n/g, '<br>');

const appTop = document.getElementById('app-top');
const appRoot = document.getElementById('app');
const fightUiShell = document.getElementById('fight-ui-shell');
const fightUiMount = document.getElementById('fight-ui-player-mount');
const fightUiOverlay = document.getElementById('fight-ui-status-overlay');

let configStore = null;
let compiled = null;
let engine = null;
let fightUi = null;

// UI State
const ui = {
  screen: 'setup', // 'setup' | 'battle'
  seedInput: '42', // string so user can leave empty to auto-generate
  weatherId: 0,
  setupTeams: [[], []],
  editing: { teamIdx: 0, petIdx: 0 },
  showFormulaRow: null, // stat key or null
  picker: null, // { type: 'monster'|'skill'|'buff', teamIdx, petIdx, slotIdx?, skillMode?: 'normal'|'ultimate', scope: 'learnable'|'all', typeFilter: 0, query: '' }
  ioModal: null, // { mode: 'import'|'export', text: '', error: '' }
  toast: '',
  toastTimer: null,

  // Battle UI state
  viewMode: 'fight-ui', // 'fight-ui' | 'data'
  autoRightOpponent: true,
  manualPickSide: 1, // 1 = left picks (normal), 2 = right picks (left/right swapped in FightUI)
  fightUiPlaying: false,
  fightUiRemaining: 0,
  selectedActions: { 1: null, 2: null },
  expandedPetStat: { 1: null, 2: null },
  expandedBuff: { 1: null, 2: null },
  expandedSkillAttr: {},
  logFilter: 'all', // 'all' | 'compact' | 'lazy' | 'damage' | 'buff' | 'state'
  logQuery: '',
  showSandbox: false,
  sandboxBuffTeam: 1,
  sandboxBuffId: 3013,
  sandboxBuffRound: '3',
  sandboxBuffCount: '',
  sandboxBuffPoint: '',
  sandboxBuffValue: '15',

  // Replay timeline state
  replaySource: null, // full replay JSON when scrubbing/viewing replay
  replayCursor: 0,    // current step index in replaySource.actions

  // Editor live config sync state
  configSource: 'default-files',
  configRevision: 0,
  pendingUpdate: null, // { configStore, compiled, source, revision, timestamp }
  liveSyncError: '',
};

function showToast(msg) {
  ui.toast = msg;
  if (ui.toastTimer) clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => {
    ui.toast = '';
    const el = document.getElementById('app-toast');
    if (el) el.remove();
  }, 2400);
  render();
}

function isUltimateCategory(cat) {
  return cat === 80 || cat === 81;
}

function isUltimateSkillId(sid) {
  return isUltimateCategory(configStore.dslConfig.skill(Number(sid)).category);
}

function normalizePetSpec(raw) {
  const m = configStore.dslConfig.monster(Number(raw.monsterId || 1));
  const learnable = configStore.getLearnableSkillIds(m.id);
  let normalSkillIds;
  let ultimateSkillId;
  if (Array.isArray(raw.normalSkillIds)) {
    normalSkillIds = raw.normalSkillIds.map(Number).filter(Boolean).slice(0, 4);
    ultimateSkillId = Number(raw.ultimateSkillId || 0);
  } else if (Array.isArray(raw.skillIds)) {
    normalSkillIds = raw.skillIds.map(Number).filter(id => id && !isUltimateSkillId(id)).slice(0, 4);
    ultimateSkillId = raw.skillIds.map(Number).find(id => id && isUltimateSkillId(id)) || 0;
  } else {
    normalSkillIds = learnable.filter(id => !isUltimateSkillId(id)).slice(0, 4);
    ultimateSkillId = learnable.find(id => isUltimateSkillId(id)) || 0;
  }
  if (!normalSkillIds.length) normalSkillIds = [configStore.skills.find(s => !isUltimateCategory(s.category)).id];

  const iv = { hp: 120, atk: 120, def: 120, spk: 120, spf: 120, spd: 120, ...(raw.iv || {}) };
  const ev = { hp: 0, atk: 0, def: 0, spk: 0, spf: 0, spd: 0, ...(raw.ev || {}) };
  const emblems = Array.isArray(raw.emblems)
    ? raw.emblems.map(Number).filter(Boolean).slice(0, 2)
    : [m.emblemId, m.emblem2Id].map(Number).filter((id, i, arr) => id > 0 && arr.indexOf(id) === i);

  return {
    monsterId: m.id,
    level: Math.min(100, Math.max(1, Math.floor(Number(raw.level ?? 100)))),
    character: Number(raw.character ?? 25),
    sex: Number(raw.sex ?? 2),
    height: Math.max(1, Math.floor(Number(raw.height ?? m.height ?? 50))),
    weight: Math.max(1, Math.floor(Number(raw.weight ?? m.weight ?? 50))),
    hp: Math.max(0, Math.floor(Number(raw.hp ?? 0))),
    mhp: Math.max(0, Math.floor(Number(raw.mhp ?? 0))),
    normalSkillIds,
    ultimateSkillId,
    featureId: raw.featureId !== undefined ? Number(raw.featureId) : Number(m.featureId || 0),
    transformId: raw.transformId !== undefined ? Number(raw.transformId) : Number(m.transformId || 0),
    emblems,
    items: Array.isArray(raw.items) ? raw.items.map(it => ({ id: Number(it.id), count: Math.max(1, Math.floor(Number(it.count || 1))) })).filter(it => it.id > 0) : [],
    iv,
    ev,
  };
}

function makeDefaultPetSpec(monsterId, overrides = {}) {
  return normalizePetSpec({ monsterId, ...overrides });
}

function saveSetupToStorage() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      seedInput: ui.seedInput,
      weatherId: ui.weatherId,
      setupTeams: ui.setupTeams,
    }));
  } catch { /* ignore storage quota */ }
}

function loadSetupFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.setupTeams?.[0]) || !parsed.setupTeams[0].length) return false;
    if (!Array.isArray(parsed.setupTeams?.[1]) || !parsed.setupTeams[1].length) return false;
    ui.seedInput = String(parsed.seedInput ?? '');
    ui.weatherId = Number(parsed.weatherId || 0);
    ui.setupTeams = [
      parsed.setupTeams[0].slice(0, 6).map(normalizePetSpec),
      parsed.setupTeams[1].slice(0, 6).map(normalizePetSpec),
    ];
    ui.editing = { teamIdx: 0, petIdx: 0 };
    return true;
  } catch {
    return false;
  }
}

function applyPreset(kind, persist = true) {
  if (kind === 'trick') {
    ui.seedInput = '42';
    ui.weatherId = 0;
    ui.setupTeams[0] = [makeDefaultPetSpec(110, {
      normalSkillIds: [10774, 10761, 10763, 10772],
      ultimateSkillId: 10770,
      character: 17,
      ev: { hp: 0, atk: 0, def: 0, spk: 255, spf: 0, spd: 255 },
    })];
    ui.setupTeams[1] = [makeDefaultPetSpec(6, {
      character: 19,
      ev: { hp: 0, atk: 255, def: 0, spk: 0, spf: 0, spd: 255 },
    })];
  } else if (kind === '3v3') {
    ui.seedInput = '20260303';
    ui.weatherId = 20001;
    ui.setupTeams[0] = [
      makeDefaultPetSpec(3, { character: 9, ev: { hp: 255, atk: 0, def: 0, spk: 255, spf: 0, spd: 0 } }),
      makeDefaultPetSpec(9, { character: 5, ev: { hp: 255, atk: 0, def: 255, spk: 0, spf: 0, spd: 0 } }),
      makeDefaultPetSpec(110, { normalSkillIds: [10774, 10761, 10763, 10772], ultimateSkillId: 10770, character: 17, ev: { hp: 0, atk: 0, def: 0, spk: 255, spf: 0, spd: 255 } }),
    ];
    ui.setupTeams[1] = [
      makeDefaultPetSpec(6, { character: 19, ev: { hp: 0, atk: 255, def: 0, spk: 0, spf: 0, spd: 255 } }),
      makeDefaultPetSpec(12, { character: 17, ev: { hp: 0, atk: 0, def: 0, spk: 255, spf: 0, spd: 255 } }),
      makeDefaultPetSpec(3, { character: 13, ev: { hp: 255, atk: 0, def: 0, spk: 0, spf: 255, spd: 0 } }),
    ];
  } else {
    ui.seedInput = '20260101';
    ui.weatherId = 0;
    ui.setupTeams[0] = [makeDefaultPetSpec(3, { character: 9, ev: { hp: 255, atk: 0, def: 0, spk: 255, spf: 0, spd: 0 } })];
    ui.setupTeams[1] = [makeDefaultPetSpec(6, { character: 19, ev: { hp: 0, atk: 255, def: 0, spk: 0, spf: 0, spd: 255 } })];
  }
  ui.editing = { teamIdx: 0, petIdx: 0 };
  if (persist) saveSetupToStorage();
  render();
}

function calcStatPreview(monster, spec, key) {
  const base = Number(monster[key] ?? 60);
  const iv = Number(spec.iv[key] ?? 120);
  const ev = Number(spec.ev[key] ?? 0);
  const ch = configStore.dslConfig.character(spec.character);
  const rate = Number(ch[key] ?? 100);
  const level = Number(spec.level ?? 100);
  const value = Math.floor((((base * 2 + ev / 4 + iv) * level / 100) + 10) * rate / 100);
  return { value, base, iv, ev, rate, level };
}

function totalEv(ev) {
  return STAT_ROWS.reduce((sum, r) => sum + Number(ev[r.key] || 0), 0);
}

function characterLabel(c) {
  const ups = STAT_ROWS.filter(r => c[r.key] > 100).map(r => `+${r.label}`);
  const downs = STAT_ROWS.filter(r => c[r.key] < 100).map(r => `-${r.label}`);
  const mod = [...ups, ...downs].join(' ');
  return mod ? `${c.name} (${mod})` : `${c.name} (无修正)`;
}

function typePillHtml(typeId) {
  if (!typeId) return '';
  const color = PET_TYPE_COLORS[typeId] || '#94a3b8';
  return `<span class="type-pill" style="background:${color}">${esc(petTypeName(typeId))}</span>`;
}

function resolveBattleSeed() {
  const trimmed = String(ui.seedInput ?? '').trim();
  if (trimmed !== '' && Number.isFinite(Number(trimmed)) && Number(trimmed) > 0) {
    return Math.floor(Number(trimmed));
  }
  const generated = Math.floor(Math.random() * 899999999) + 100000000;
  ui.seedInput = String(generated);
  saveSetupToStorage();
  return generated;
}

function ensureFightUiBridge() {
  if (fightUi) return fightUi;
  fightUi = new FightUiBridge({
    mountEl: fightUiMount,
    overlayEl: fightUiOverlay,
    onOperate: handleFightUiOperate,
    onError: (msg) => showToast(msg),
    onQueueChange: ({ playing, remaining }) => {
      ui.fightUiPlaying = playing;
      ui.fightUiRemaining = remaining;
      updateFightUiStageBar();
    },
  });
  return fightUi;
}

function isFightUiSwapped() {
  return !ui.autoRightOpponent && ui.manualPickSide === 2;
}

function getFightUiIdleOpts(state = engine?.getViewState()) {
  if (!state) return { inputAllowed: false, showPetPanel: false };
  const pickSide = isFightUiSwapped() ? 2 : 1;
  const waitingPickFaint = state.phase === 'waiting_faint_switch' && state.pendingFaintTeams.includes(pickSide);
  return {
    inputAllowed: state.phase === 'waiting_input' || waitingPickFaint,
    showPetPanel: waitingPickFaint,
  };
}

function syncFightUiSnapshot(smooth = 1, logs = null, { clearLogs = false } = {}) {
  if (!engine || ui.screen !== 'battle' || ui.viewMode !== 'fight-ui') return;
  const bridge = ensureFightUiBridge();
  const state = engine.getViewState();
  const swapSides = isFightUiSwapped();
  let frameLogs = logs;
  if (clearLogs && !frameLogs) {
    frameLogs = formatEngineLogsToHtml(state.logs);
    engine.drainUnsyncedLogs?.();
  } else if (!frameLogs && typeof engine.drainUnsyncedLogs === 'function') {
    const unsynced = engine.drainUnsyncedLogs();
    if (unsynced.length) frameLogs = formatEngineLogsToHtml(unsynced);
  }
  bridge.pushSnapshot(
    buildSnapshotFrame(state, configStore, { smooth, logs: frameLogs, swapSides }),
    { ...getFightUiIdleOpts(state), clearLogs },
  );
}

function isSkillEnabled(pet, sk) {
  if (!pet || pet.alive <= 0 || !sk) return false;
  if (sk.attrs?.enable) return sk.attrs.enable.value > 0;
  return pet.anger >= (sk.attrs?.anger?.value ?? 0);
}

function pickAutoRightAction() {
  if (!engine) return { type: 'pass' };
  const state = engine.getViewState();
  const rightActive = state.teams[1].active;
  if (!rightActive || rightActive.alive <= 0) return { type: 'pass' };
  const usable = rightActive.skills.filter(s => isSkillEnabled(rightActive, s));
  if (usable.length > 0) {
    const pick = usable[Math.floor(Math.random() * usable.length)];
    return { type: 'skill', skillId: pick.id };
  }
  return { type: 'pass' };
}

function runRoundWithActions(leftAction, rightAction, { restoreFromSwap = false } = {}) {
  if (!engine || engine.phase !== 'waiting_input') return;
  const preState = restoreFromSwap ? engine.getViewState() : null;
  ui.manualPickSide = 1;
  engine.drainTimeline();
  engine.submitRoundActions(leftAction, rightAction);
  // If AI opponent fainted and left did not, auto-replace right bench pet right away so player keeps flowing
  if (ui.autoRightOpponent && engine.phase === 'waiting_faint_switch' && engine.pendingFaintTeams.includes(2)) {
    const rightBench = engine.pets.find(p => p.team === 2 && p.position === 0 && p.alive > 0);
    if (rightBench) {
      engine.submitFaintSwitch(2, rightBench.pid);
    }
  }
  const tl = engine.drainTimeline();
  syncReplayToLive();
  pickDefaultActions();
  if (ui.viewMode === 'fight-ui') {
    const bridge = ensureFightUiBridge();
    const state = engine.getViewState();
    const frames = [];
    if (preState) {
      // Restore normal left/right orientation immediately before playing round animations
      frames.push(buildSnapshotFrame(preState, configStore, { smooth: 2, swapSides: false }));
    }
    const tlFrames = timelineToFrames(tl, configStore);
    if (tlFrames.length) frames.push(...tlFrames);
    else frames.push(buildSnapshotFrame(state, configStore, { smooth: 1, swapSides: false }));

    // In manual dual-control, if ONLY right team needs a faint replacement, flip to right side after animation
    if (!ui.autoRightOpponent && state.phase === 'waiting_faint_switch'
      && !state.pendingFaintTeams.includes(1) && state.pendingFaintTeams.includes(2)) {
      ui.manualPickSide = 2;
      frames.push(buildSnapshotFrame(state, configStore, { smooth: 2, swapSides: true }));
    }
    bridge.enqueueFrames(frames, getFightUiIdleOpts(state));
  }
  render();
}

function runFaintSwitch(team, toPid) {
  if (!engine || engine.phase !== 'waiting_faint_switch') return;
  const t = Number(team);
  if (!engine.pendingFaintTeams.includes(t)) return;
  const wasSwapped = isFightUiSwapped();
  const preState = wasSwapped ? engine.getViewState() : null;
  ui.manualPickSide = 1;
  engine.drainTimeline();
  engine.submitFaintSwitch(t, Number(toPid));
  if (ui.autoRightOpponent && engine.phase === 'waiting_faint_switch' && engine.pendingFaintTeams.includes(2)) {
    const rightBench = engine.pets.find(p => p.team === 2 && p.position === 0 && p.alive > 0);
    if (rightBench) engine.submitFaintSwitch(2, rightBench.pid);
  }
  const tl = engine.drainTimeline();
  syncReplayToLive();
  pickDefaultActions();
  if (ui.viewMode === 'fight-ui') {
    const bridge = ensureFightUiBridge();
    const nextState = engine.getViewState();
    const frames = [];
    if (preState) frames.push(buildSnapshotFrame(preState, configStore, { smooth: 2, swapSides: false }));
    const tlFrames = timelineToFrames(tl, configStore);
    frames.push(...(tlFrames.length ? tlFrames : [buildSnapshotFrame(nextState, configStore, { smooth: 1, swapSides: false })]));
    if (!ui.autoRightOpponent && nextState.phase === 'waiting_faint_switch'
      && !nextState.pendingFaintTeams.includes(1) && nextState.pendingFaintTeams.includes(2)) {
      ui.manualPickSide = 2;
      frames.push(buildSnapshotFrame(nextState, configStore, { smooth: 2, swapSides: true }));
    }
    bridge.enqueueFrames(frames, getFightUiIdleOpts(nextState));
  }
  render();
}

function handleFightUiOperate(data) {
  if (!engine || ui.screen !== 'battle') return;
  if (data.escape > 0) {
    ui.manualPickSide = 1;
    ui.screen = 'setup';
    return render();
  }
  const state = engine.getViewState();
  const activeSide = isFightUiSwapped() ? 2 : 1;
  const activePet = state.teams[activeSide - 1].active;

  if (data.skill > 0) {
    if (engine.phase !== 'waiting_input') return;
    if (!activePet || activePet.alive <= 0) return;
    const sk = activePet.skills.find(s => s.id === Number(data.skill));
    if (!sk) return;
    const canUse = isSkillEnabled(activePet, sk);
    const pickedAction = canUse ? { type: 'skill', skillId: sk.id } : { type: 'pass' };
    if (!canUse) {
      const reason = sk.attrs?.enable?.modifiers?.find(m => m.active && m.description)?.description || '当前不可用';
      showToast(`「${sk.name}」不可用（${reason}），按空过（0）处理`);
    }
    ui.selectedActions[activeSide] = pickedAction;

    if (ui.autoRightOpponent) {
      const rightAction = pickAutoRightAction();
      ui.selectedActions[2] = rightAction;
      runRoundWithActions(pickedAction, rightAction);
    } else if (activeSide === 1) {
      // Manual dual-control step 1 -> flip left/right so player can directly pick right team's skill inside FightUI
      ui.manualPickSide = 2;
      syncFightUiSnapshot(2);
      render();
    } else {
      // Manual dual-control step 2 -> flip back to normal orientation and play full round animation
      runRoundWithActions(ui.selectedActions[1], pickedAction, { restoreFromSwap: true });
    }
    return;
  }

  if (data.item > 0 && engine.phase === 'waiting_input') {
    const itemId = Number(data.item);
    const targetPid = Number(data.targetPid || data.pet || activePet?.pid || 0);
    const bagItem = state.teams[activeSide - 1]?.bagItems?.find(it => it.id === itemId);
    if (!bagItem || !bagItem.enabledTargets?.length) {
      showToast(`道具 #${itemId} 当前不可用`);
      return;
    }
    const resolvedTarget = bagItem.enabledTargets.includes(targetPid) ? targetPid : bagItem.enabledTargets[0];
    const pickedAction = { type: 'useItem', itemId, targetPid: resolvedTarget };
    ui.selectedActions[activeSide] = pickedAction;
    if (ui.autoRightOpponent) {
      const rightAction = pickAutoRightAction();
      ui.selectedActions[2] = rightAction;
      runRoundWithActions(pickedAction, rightAction);
    } else if (activeSide === 1) {
      ui.manualPickSide = 2;
      syncFightUiSnapshot(2);
      render();
    } else {
      runRoundWithActions(ui.selectedActions[1], pickedAction, { restoreFromSwap: true });
    }
    return;
  }

  if (data.pet > 0) {
    const toPid = Number(data.pet);
    const targetPet = state.teams[activeSide - 1]?.pets?.find(p => p.pid === toPid);
    if (!targetPet || targetPet.position !== 0 || targetPet.alive <= 0) {
      showToast('该精灵已在场上或已阵亡，无法换场');
      return;
    }
    if (engine.phase === 'waiting_faint_switch' && engine.pendingFaintTeams.includes(activeSide)) {
      return runFaintSwitch(activeSide, toPid);
    }
    if (engine.phase === 'waiting_input') {
      const pickedAction = { type: 'switch', toPid };
      ui.selectedActions[activeSide] = pickedAction;
      if (ui.autoRightOpponent) {
        const rightAction = pickAutoRightAction();
        ui.selectedActions[2] = rightAction;
        runRoundWithActions(pickedAction, rightAction);
      } else if (activeSide === 1) {
        ui.manualPickSide = 2;
        syncFightUiSnapshot(2);
        render();
      } else {
        runRoundWithActions(ui.selectedActions[1], pickedAction, { restoreFromSwap: true });
      }
    }
  }
}

const DEFAULT_SANDBOX_BAG_ITEMS = [
  { id: 200013, count: 5 },
  { id: 200014, count: 5 },
  { id: 200015, count: 3 },
  { id: 200023, count: 5 },
  { id: 200025, count: 3 },
  { id: 200062, count: 2 },
  { id: 200064, count: 2 },
  { id: 200063, count: 1 },
];

function startBattleFromSetup() {
  if (!ui.setupTeams[0].length || !ui.setupTeams[1].length) return;
  const seed = resolveBattleSeed();
  engine?.free?.();
  engine = new BattleEngine({
    configStore,
    compiled,
    seed,
    weatherId: Number(ui.weatherId) || 0,
    allowItems: true,
    leftTeam: {
      pets: ui.setupTeams[0].map(p => structuredClone(p)),
      bagItems: DEFAULT_SANDBOX_BAG_ITEMS.map(it => ({ ...it })),
    },
    rightTeam: {
      pets: ui.setupTeams[1].map(p => structuredClone(p)),
      bagItems: DEFAULT_SANDBOX_BAG_ITEMS.map(it => ({ ...it })),
    },
    recordTimeline: true,
  });
  engine.drainTimeline();
  ui.screen = 'battle';
  ui.manualPickSide = 1;
  ui.replaySource = null;
  ui.replayCursor = 0;
  ui.expandedPetStat = { 1: null, 2: null };
  ui.expandedBuff = { 1: null, 2: null };
  ui.expandedSkillAttr = {};
  ui.selectedActions = { 1: null, 2: null };
  pickDefaultActions();
  render();
  if (ui.viewMode === 'fight-ui') {
    const bridge = ensureFightUiBridge();
    const state = engine.getViewState();
    bridge.resetAndPlay([buildStartFrame(state, configStore)], { ...getFightUiIdleOpts(state), clearLogs: true });
  }
}

function enterReplay(replay, upToStep = null) {
  const totalSteps = Array.isArray(replay.actions) ? replay.actions.length : 0;
  const step = upToStep === null ? totalSteps : Math.max(0, Math.min(totalSteps, upToStep));
  engine?.free?.();
  engine = BattleEngine.fromReplay({ configStore, compiled, replay, upToStep: step });
  engine.recordTimeline = true;
  engine.drainTimeline();
  ui.replaySource = structuredClone(replay);
  ui.replayCursor = step;
  ui.screen = 'battle';
  ui.manualPickSide = 1;
  ui.expandedPetStat = { 1: null, 2: null };
  ui.expandedBuff = { 1: null, 2: null };
  ui.expandedSkillAttr = {};
  ui.selectedActions = { 1: null, 2: null };
  pickDefaultActions();
  render();
  syncFightUiSnapshot(2, null, { clearLogs: true });
}

function syncReplayToLive() {
  if (!engine) return;
  const rep = engine.exportReplay();
  ui.replaySource = rep;
  ui.replayCursor = rep.actions.length;
}

function pickDefaultActions() {
  if (!engine) return;
  const state = engine.getViewState();
  for (const t of [1, 2]) {
    const active = state.teams[t - 1].active;
    if (!active || active.alive <= 0) {
      ui.selectedActions[t] = null;
      continue;
    }
    const prev = ui.selectedActions[t];
    if (prev?.type === 'skill' && active.skills.some(s => s.id === prev.skillId)) continue;
    const usable = active.skills.find(s => isSkillEnabled(active, s));
    ui.selectedActions[t] = usable ? { type: 'skill', skillId: usable.id } : { type: 'pass' };
  }
}

// =========================================================================
// Setup / Team Builder Screen
// =========================================================================
function renderSetupScreen() {
  const weatherOptions = [
    `<option value="0"${ui.weatherId === 0 ? ' selected' : ''}>无初始天气</option>`,
    ...configStore.weathers.map(w => `<option value="${w.id}"${ui.weatherId === w.id ? ' selected' : ''}>${esc(w.name)} (${w.id})</option>`),
  ].join('');
  const curWeather = ui.weatherId ? configStore.weathersById.get(ui.weatherId) : null;

  const { teamIdx, petIdx } = ui.editing;
  const safePetIdx = Math.min(petIdx, ui.setupTeams[teamIdx].length - 1);
  ui.editing.petIdx = Math.max(0, safePetIdx);
  const editingPet = ui.setupTeams[teamIdx][ui.editing.petIdx];
  const srcLabel = CONFIG_SOURCE_LABELS[ui.configSource] || ui.configSource;

  return `
    <header class="topbar">
      <div class="topbar-brand">
        <h1>赛尔号 DSL 对战引擎</h1>
        <span class="badge ${ui.configSource.startsWith('editor-') ? 'green' : 'accent'}">配置：${esc(srcLabel)}${ui.configRevision ? ` #${ui.configRevision}` : ''}</span>
        <span class="badge">${configStore.monsters.length} 精灵 · ${configStore.skills.length} 技能 · ${compiled.totalBlocks} 块</span>
      </div>
      <div class="topbar-controls">
        <button class="btn sm" data-preset="1v1">经典 1v1</button>
        <button class="btn sm" data-preset="trick">戏法零式 Lazy</button>
        <button class="btn sm" data-preset="3v3">3v3 换场+天气</button>
        <button class="btn sm" id="btn-reload-config">重载配置</button>
        <button class="btn sm" id="btn-open-import">导入配置/回放</button>
        <button class="btn sm" id="btn-export-setup">导出配置</button>
        <button class="btn primary" id="btn-start-battle">开始对战 ▶</button>
      </div>
    </header>

    <main class="setup-container">
      ${ui.liveSyncError ? `<div class="banner faint"><span>⚠️ 编辑器实时配置暂不可编译：${esc(ui.liveSyncError)}（修复后自动同步）</span></div>` : ''}
      <section class="setup-toolbar">
        <div class="setup-toolbar-group">
          <label class="field-inline">
            <strong>初始随机种子</strong>
            <input class="input" id="setup-seed" type="text" inputmode="numeric" placeholder="留空自动生成" value="${esc(ui.seedInput)}" style="width:140px;font-family:var(--mono)" />
          </label>
          <button class="btn sm" id="btn-rand-seed">随机生成</button>
          <span class="badge accent">相同配置 + 相同种子 + 相同选招 = 100% 完整回放</span>
        </div>
        <div class="setup-toolbar-group">
          <label class="field-inline">
            初始天气
            <select class="select" id="setup-weather">${weatherOptions}</select>
          </label>
          ${curWeather?.tips ? `<span class="badge purple">${esc(curWeather.tips)}</span>` : ''}
        </div>
      </section>

      <section class="roster-grid">
        ${[0, 1].map(t => renderTeamRosterCard(t)).join('')}
      </section>

      ${editingPet ? renderPetDetailEditor(teamIdx, ui.editing.petIdx, editingPet) : ''}
    </main>

    ${ui.picker ? renderPickerModal() : ''}
    ${ui.ioModal ? renderIoModal() : ''}
    ${ui.toast ? `<div class="toast" id="app-toast">${esc(ui.toast)}</div>` : ''}
  `;
}

function renderTeamRosterCard(teamIdx) {
  const isLeft = teamIdx === 0;
  const pets = ui.setupTeams[teamIdx];
  return `
    <div class="roster-card ${isLeft ? 'left' : 'right'}">
      <div class="roster-head">
        <h2>
          <span>${isLeft ? '左方队伍（Team 1）' : '右方队伍（Team 2）'}</span>
          <span class="badge">${pets.length} / 6 只</span>
        </h2>
        <button class="btn sm" data-add-pet="${teamIdx}" ${pets.length >= 6 ? 'disabled' : ''}>+ 添加精灵</button>
      </div>
      <div class="roster-pills">
        ${pets.map((spec, idx) => {
          const m = configStore.dslConfig.monster(spec.monsterId);
          const isEdit = ui.editing.teamIdx === teamIdx && ui.editing.petIdx === idx;
          const evSum = totalEv(spec.ev);
          const skillCount = spec.normalSkillIds.length + (spec.ultimateSkillId ? 1 : 0);
          return `
            <div class="roster-pet-pill ${isEdit ? 'editing' : ''}" data-select-edit-pet="${teamIdx}:${idx}">
              <span class="badge ${idx === 0 ? 'green' : ''}" style="padding:1px 5px">${idx === 0 ? '首发' : `#${idx + 1}`}</span>
              <strong>${esc(m.name)}</strong>
              ${typePillHtml(m.type1)}
              <span class="roster-pet-meta">Lv.${spec.level} · ${skillCount}招 · EV ${evSum}</span>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderPetDetailEditor(teamIdx, petIdx, spec) {
  const isLeft = teamIdx === 0;
  const m = configStore.dslConfig.monster(spec.monsterId);
  const evSum = totalEv(spec.ev);
  const evPct = Math.min(100, (evSum / 510) * 100);
  const evFillCls = evSum > 510 ? 'over' : evSum === 510 ? 'full' : '';

  const charOptions = configStore.characters.map(c =>
    `<option value="${c.id}"${c.id === spec.character ? ' selected' : ''}>${esc(characterLabel(c))}</option>`
  ).join('');
  const featOptions = [
    `<option value="0"${!spec.featureId ? ' selected' : ''}>无特性</option>`,
    ...configStore.features.map(f => `<option value="${f.id}"${f.id === spec.featureId ? ' selected' : ''}>${esc(f.name)} (#${f.id})</option>`),
  ].join('');
  const featObj = spec.featureId ? configStore.featuresById.get(spec.featureId) : null;
  const transformOptions = [
    `<option value="0"${!spec.transformId ? ' selected' : ''}>无变身</option>`,
    ...(configStore.transforms || []).map(t => `<option value="${t.id}"${t.id === spec.transformId ? ' selected' : ''}>${esc(t.name)} (#${t.id})</option>`),
  ].join('');
  const transformObj = spec.transformId ? configStore.transformsById?.get(spec.transformId) : null;

  const emb1 = spec.emblems[0] || 0;
  const emb2 = spec.emblems[1] || 0;
  const buildEmblemOpts = (cur) => [
    `<option value="0"${!cur ? ' selected' : ''}>无纹章</option>`,
    ...configStore.emblems.map(e => `<option value="${e.id}"${e.id === cur ? ' selected' : ''}>${esc(e.name)} (#${e.id})</option>`),
  ].join('');
  const emb1Obj = emb1 ? configStore.emblemsById.get(emb1) : null;
  const emb2Obj = emb2 ? configStore.emblemsById.get(emb2) : null;

  const itemOptions = configStore.items.map(it => `<option value="${it.id}">${esc(it.name)} (#${it.id})</option>`).join('');

  return `
    <section class="pet-editor ${isLeft ? 'left' : 'right'}">
      <div class="pet-editor-head">
        <div class="pet-editor-title">
          <span class="badge ${isLeft ? 'accent' : 'red'}">${isLeft ? '左方队伍' : '右方队伍'} · ${petIdx === 0 ? '首发主战' : `替补 ${petIdx}`}</span>
          <h3>${esc(m.name)}</h3>
          <span class="badge">#${m.id}</span>
          ${typePillHtml(m.type1)}
          ${m.type2 ? typePillHtml(m.type2) : ''}
        </div>
        <div class="topbar-controls">
          <button class="btn sm primary" data-pick-monster="${teamIdx}:${petIdx}">更换精灵形态</button>
          ${petIdx > 0 ? `<button class="btn sm" data-lead-pet="${teamIdx}:${petIdx}">设为首发</button>` : ''}
          ${ui.setupTeams[teamIdx].length > 1 ? `<button class="btn sm danger" data-del-pet="${teamIdx}:${petIdx}">移出队伍</button>` : ''}
        </div>
      </div>

      <div class="pet-editor-body">
        <!-- Left Column: Basic Info, Trait, Emblems, Items -->
        <div style="display:flex;flex-direction:column;gap:12px">
          <div class="editor-section">
            <div class="editor-section-head"><span>基础信息</span></div>
            <div class="form-grid-2">
              <label class="form-field">等级 (1–100)
                <input class="input" type="number" min="1" max="100" value="${spec.level}" data-pet-field="level" />
              </label>
              <label class="form-field">性别
                <select class="select" data-pet-field="sex">
                  <option value="2"${spec.sex === 2 ? ' selected' : ''}>雄性 (petSex:2)</option>
                  <option value="1"${spec.sex === 1 ? ' selected' : ''}>雌性 (petSex:1)</option>
                </select>
              </label>
              <label class="form-field">身高 (cm)
                <input class="input" type="number" min="1" max="9999" value="${spec.height}" data-pet-field="height" />
              </label>
              <label class="form-field">体重 (kg)
                <input class="input" type="number" min="1" max="9999" value="${spec.weight}" data-pet-field="weight" />
              </label>
              <label class="form-field">初始体力覆盖 (0=默认)
                <input class="input" type="number" min="0" value="${spec.hp}" data-pet-field="hp" />
              </label>
              <label class="form-field">最大体力覆盖 (0=公式)
                <input class="input" type="number" min="0" value="${spec.mhp}" data-pet-field="mhp" />
              </label>
            </div>
          </div>

          <div class="editor-section">
            <div class="editor-section-head"><span>特性、变身与双纹章</span></div>
            <label class="form-field">精灵特性
              <select class="select" data-pet-field="featureId">${featOptions}</select>
            </label>
            ${featObj?.tips ? `<div class="trait-hint">${escBr(featObj.tips)}</div>` : ''}
            <label class="form-field">精灵变身
              <select class="select" data-pet-field="transformId">${transformOptions}</select>
            </label>
            ${transformObj?.tips ? `<div class="trait-hint" style="border-left-color:var(--accent)">${escBr(transformObj.tips)}</div>` : ''}
            <label class="form-field">第一纹章
              <select class="select" data-pet-field="emblem0">${buildEmblemOpts(emb1)}</select>
            </label>
            ${emb1Obj?.tips ? `<div class="trait-hint" style="border-left-color:var(--amber)">${escBr(emb1Obj.tips)}</div>` : ''}
            <label class="form-field">第二纹章
              <select class="select" data-pet-field="emblem1">${buildEmblemOpts(emb2)}</select>
            </label>
            ${emb2Obj?.tips ? `<div class="trait-hint" style="border-left-color:var(--amber)">${escBr(emb2Obj.tips)}</div>` : ''}
          </div>

          <div class="editor-section">
            <div class="editor-section-head"><span>携带道具 (${spec.items.length})</span></div>
            ${spec.items.length ? spec.items.map((it, idx) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <span>${esc(configStore.dslConfig.item(it.id).name)} <span style="color:var(--text-muted)">#${it.id}</span></span>
                <div style="display:flex;align-items:center;gap:4px">
                  <input class="input num-mini" type="number" min="1" max="99" value="${it.count}" data-item-count="${idx}" />
                  <button class="btn xs danger" data-del-item="${idx}">×</button>
                </div>
              </div>
            `).join('') : '<div class="buff-empty">未携带战斗道具</div>'}
            <div style="display:flex;gap:6px">
              <select class="select" id="add-item-select" style="flex:1;min-width:0">${itemOptions}</select>
              <button class="btn sm" id="btn-add-item">+ 携带</button>
            </div>
          </div>
        </div>

        <!-- Right Column: 4+1 Skills + IV/EV/Nature Stat Table -->
        <div style="display:flex;flex-direction:column;gap:12px">
          <!-- 4 Normal + 1 Ultimate Skills -->
          <div class="editor-section">
            <div class="editor-section-head">
              <span>技能配置（4 普通技能 + 1 必杀技能）</span>
              ${spec.normalSkillIds.length < 4 ? `<button class="btn xs" data-add-normal-skill="1">+ 添加普通技能</button>` : ''}
            </div>
            <div class="skill-builder-grid">
              ${spec.normalSkillIds.map((sid, slotIdx) => {
                const sk = configStore.dslConfig.skill(sid);
                return `
                  <div class="skill-slot-card">
                    <div class="skill-slot-top">
                      <div class="skill-slot-title">
                        <span class="badge" style="padding:1px 5px">普通 ${slotIdx + 1}</span>
                        <span>${esc(sk.name)}</span>
                        ${typePillHtml(sk.type1)}
                        <span class="badge">${skillCategoryName(sk.category)}</span>
                      </div>
                      <div style="display:flex;gap:4px">
                        <button class="btn xs" data-pick-normal-skill="${slotIdx}">更换</button>
                        ${spec.normalSkillIds.length > 1 ? `<button class="btn xs danger" data-del-normal-skill="${slotIdx}">×</button>` : ''}
                      </div>
                    </div>
                    <div style="display:flex;gap:8px;font-family:var(--mono);font-size:11px;color:var(--text-dim)">
                      <span>威力 ${sk.power}</span>
                      <span>怒气 ${sk.anger}</span>
                      <span>命中 ${sk.accuracy}%</span>
                      ${sk.priority ? `<span>先制 ${sk.priority > 0 ? '+' : ''}${sk.priority}</span>` : ''}
                      ${sk.combo > 1 ? `<span>连击 ${sk.combo}</span>` : ''}
                    </div>
                    ${sk.flavor ? `<div class="skill-slot-tips" style="color:var(--text-muted)">${escBr(sk.flavor)}</div>` : ''}
                    <div class="skill-slot-tips">${escBr(sk.tips || '无特殊效果')}</div>
                  </div>
                `;
              }).join('')}

              <!-- 5th Slot: Dedicated Ultimate Skill -->
              ${(() => {
                const ult = spec.ultimateSkillId ? configStore.dslConfig.skill(spec.ultimateSkillId) : null;
                return `
                  <div class="skill-slot-card ultimate">
                    <div class="skill-slot-top">
                      <div class="skill-slot-title">
                        <span class="badge gold">必杀技槽位</span>
                        ${ult ? `
                          <span>${esc(ult.name)}</span>
                          ${typePillHtml(ult.type1)}
                          <span class="badge gold">${skillCategoryName(ult.category)}</span>
                          <span style="font-family:var(--mono);font-size:11px;color:#fde68a">威力 ${ult.power} · 怒气 ${ult.anger} · 命中 ${ult.accuracy}%</span>
                        ` : '<span style="color:var(--text-muted);font-weight:400">未装备必杀技（点击右侧选择）</span>'}
                      </div>
                      <div style="display:flex;gap:4px">
                        <button class="btn xs amber-btn" id="btn-pick-ultimate">${ult ? '更换必杀' : '+ 选择必杀'}</button>
                        ${ult ? '<button class="btn xs danger" id="btn-clear-ultimate">清空</button>' : ''}
                      </div>
                    </div>
                    ${ult?.flavor ? `<div class="skill-slot-tips" style="color:var(--text-muted)">${escBr(ult.flavor)}</div>` : ''}
                    ${ult ? `<div class="skill-slot-tips">${escBr(ult.tips || '无特殊效果')}</div>` : ''}
                  </div>
                `;
              })()}
            </div>
          </div>

          <!-- IV / EV / Nature Allocation Table -->
          <div class="editor-section">
            <div class="ev-toolbar">
              <label class="field-inline">
                <strong>性格</strong>
                <select class="select" data-pet-field="character">${charOptions}</select>
              </label>
              <div class="ev-bar-wrap">
                <span>学习力</span>
                <div class="ev-bar-track"><div class="ev-bar-fill ${evFillCls}" id="ev-total-fill" style="width:${evPct}%"></div></div>
                <strong id="ev-total-text" style="color:${evSum > 510 ? '#f87171' : evSum === 510 ? '#4ade80' : '#e2e8f0'}">${evSum} / 510</strong>
              </div>
            </div>

            <div class="ev-presets">
              ${EV_PRESETS.map(p => `<button class="btn xs" data-ev-preset="${p.id}">${esc(p.label)}</button>`).join('')}
              <button class="btn xs" id="btn-iv-max">资质全满 (120)</button>
              <button class="btn xs" id="btn-ev-clear">清空学习力</button>
            </div>

            <table class="stat-table">
              <thead>
                <tr>
                  <th style="width:60px">能力</th>
                  <th style="width:52px">种族</th>
                  <th>学习力 EV (0–255)</th>
                  <th style="width:82px">资质 IV (0–120)</th>
                  <th style="width:56px">性格</th>
                  <th style="width:74px;text-align:right">最终值</th>
                  <th style="width:50px"></th>
                </tr>
              </thead>
              <tbody>
                ${STAT_ROWS.map(r => {
                  const st = calcStatPreview(m, spec, r.key);
                  const rateCls = st.rate > 100 ? 'nature-up' : st.rate < 100 ? 'nature-down' : 'nature-flat';
                  const rateTxt = st.rate > 100 ? '1.1×' : st.rate < 100 ? '0.9×' : '1.0×';
                  const isFormula = ui.showFormulaRow === r.key;
                  return `
                    <tr>
                      <td><strong>${r.label}</strong></td>
                      <td style="font-family:var(--mono);color:var(--text-dim)">${st.base}</td>
                      <td>
                        <div class="ev-slider-cell">
                          <input class="ev-slider" type="range" min="0" max="255" value="${st.ev}" data-ev-slider="${r.key}" />
                          <input class="input num-mini" type="number" min="0" max="255" value="${st.ev}" data-ev-num="${r.key}" />
                        </div>
                      </td>
                      <td>
                        <input class="input num-mini" type="number" min="0" max="120" value="${st.iv}" data-iv-num="${r.key}" />
                      </td>
                      <td class="${rateCls}">${rateTxt}</td>
                      <td class="final-stat-val" data-final-stat="${r.key}">${st.value}</td>
                      <td><button class="btn xs" data-toggle-formula="${r.key}">${isFormula ? '收起' : '明细'}</button></td>
                    </tr>
                    ${isFormula ? `
                      <tr class="formula-row">
                        <td colspan="7">
                          floor((((${st.base} × 2 + ${st.ev} / 4 + ${st.iv}) × ${st.level} / 100) + 10) × ${st.rate} / 100) = <strong>${st.value}</strong>
                        </td>
                      </tr>
                    ` : ''}
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderPickerListItems() {
  const p = ui.picker;
  if (!p) return '';
  const q = (p.query || '').trim().toLowerCase();

  if (p.type === 'monster') {
    const tf = Number(p.typeFilter || 0);
    const matches = configStore.monsters.filter(m => {
      if (tf && m.type1 !== tf && m.type2 !== tf) return false;
      return !q || m.name.toLowerCase().includes(q) || String(m.id).includes(q) || petTypeName(m.type1).includes(q);
    }).slice(0, 90);

    return matches.map(m => {
      const learnableIds = configStore.getLearnableSkillIds(m.id);
      const ults = learnableIds.filter(isUltimateSkillId).length;
      const pre = m.evolveFrom > 0 ? configStore.monstersById.get(m.evolveFrom) : null;
      return `
        <div class="picker-item" data-choose-monster="${m.id}">
          <div class="picker-item-main">
            <div class="picker-item-title">
              <span>${esc(m.name)}</span>
              <span class="badge">#${m.id}</span>
              ${typePillHtml(m.type1)} ${m.type2 ? typePillHtml(m.type2) : ''}
              ${pre ? `<span class="badge purple">进化自 ${esc(pre.name)}</span>` : ''}
              ${ults ? `<span class="badge gold">含必杀</span>` : ''}
            </div>
            <div class="picker-item-sub">HP:${m.hp} ATK:${m.atk} DEF:${m.def} SPK:${m.spk} SPF:${m.spf} SPD:${m.spd} · 可学 ${learnableIds.length} 招</div>
          </div>
          <span class="btn xs primary">选择</span>
        </div>
      `;
    }).join('') || '<div class="buff-empty">没有匹配的精灵</div>';
  }

  // Skill picker (normal vs ultimate), including anterior evolution forms
  const spec = ui.setupTeams[p.teamIdx][p.petIdx];
  const m = configStore.dslConfig.monster(spec.monsterId);
  const learnableOrigins = configStore.getLearnableSkillOrigins(m.id);
  const wantUlt = p.skillMode === 'ultimate';
  const catFilter = (s) => (wantUlt ? isUltimateCategory(s.category) : !isUltimateCategory(s.category));
  const learnableFiltered = [...learnableOrigins.keys()]
    .map(id => configStore.skillsById.get(id))
    .filter(s => s && catFilter(s));
  const allFiltered = configStore.skills.filter(catFilter);
  const pool = p.scope === 'learnable' && learnableFiltered.length ? learnableFiltered : allFiltered;
  const matches = pool.filter(s => {
    if (!q) return true;
    const origin = learnableOrigins.get(s.id);
    return s.name.toLowerCase().includes(q)
      || String(s.id).includes(q)
      || (s.flavor || '').toLowerCase().includes(q)
      || (s.tips || '').toLowerCase().includes(q)
      || (origin && origin.name.toLowerCase().includes(q));
  }).slice(0, 100);

  return matches.map(s => {
    const origin = learnableOrigins.get(s.id);
    const fromPreBadge = origin && origin.id !== m.id
      ? `<span class="badge purple">前向·${esc(origin.name)}</span>`
      : '';
    return `
      <div class="picker-item" data-choose-skill="${s.id}">
        <div class="picker-item-main">
          <div class="picker-item-title">
            <span>${esc(s.name)}</span>
            <span class="badge">#${s.id}</span>
            ${typePillHtml(s.type1)}
            <span class="badge ${wantUlt ? 'gold' : ''}">${skillCategoryName(s.category)}</span>
            ${fromPreBadge}
            <span class="badge">威 ${s.power} · 怒 ${s.anger} · 命 ${s.accuracy}%${s.priority ? ` · 先制 ${s.priority > 0 ? '+' : ''}${s.priority}` : ''}</span>
          </div>
          ${s.flavor ? `<div class="picker-item-sub" style="color:var(--text-muted)">${escBr(s.flavor)}</div>` : ''}
          <div class="picker-item-sub">${escBr(s.tips || '无特殊效果')}</div>
        </div>
        <span class="btn xs primary">装备</span>
      </div>
    `;
  }).join('') || '<div class="buff-empty">没有匹配的技能（可切换「全库」查看）</div>';
}

function renderPickerModal() {
  const p = ui.picker;

  if (p.type === 'monster') {
    const tf = Number(p.typeFilter || 0);
    const typeFilterIds = [0, ...Object.keys(PET_TYPE_MAP).map(Number)];
    return `
      <div class="modal-backdrop" id="picker-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <h3>选择精灵形态（共 ${configStore.monsters.length} 只）</h3>
            <button class="btn sm" id="btn-close-picker">关闭</button>
          </div>
          <div class="modal-search">
            <input class="input" id="picker-query" placeholder="搜索精灵名称、编号或属性…" value="${esc(p.query)}" />
          </div>
          <div class="type-filter-bar">
            ${typeFilterIds.map(tid =>
              `<span class="filter-pill ${tf === tid ? 'active' : ''}" data-picker-type="${tid}">${tid === 0 ? '全属性' : esc(petTypeName(tid))}</span>`
            ).join('')}
          </div>
          <div class="modal-list" id="picker-list">
            ${renderPickerListItems()}
          </div>
        </div>
      </div>
    `;
  }

  // Skill picker (normal vs ultimate)
  const spec = ui.setupTeams[p.teamIdx][p.petIdx];
  const m = configStore.dslConfig.monster(spec.monsterId);
  const chain = configStore.getEvolutionChain(m.id);
  const learnableOrigins = configStore.getLearnableSkillOrigins(m.id);
  const wantUlt = p.skillMode === 'ultimate';
  const catFilter = (s) => (wantUlt ? isUltimateCategory(s.category) : !isUltimateCategory(s.category));
  const learnableCount = [...learnableOrigins.keys()]
    .map(id => configStore.skillsById.get(id))
    .filter(s => s && catFilter(s)).length;
  const allCount = configStore.skills.filter(catFilter).length;
  const chainHint = chain.length > 1
    ? `（含前向：${chain.slice(1).map(c => c.name).join(' → ')}）`
    : '';

  return `
    <div class="modal-backdrop" id="picker-backdrop">
      <div class="modal-box">
        <div class="modal-head">
          <h3>选择${wantUlt ? '必杀技能' : '普通技能'}（${esc(m.name)}${esc(chainHint)}）</h3>
          <button class="btn sm" id="btn-close-picker">关闭</button>
        </div>
        <div class="modal-search">
          <input class="input" id="picker-query" placeholder="搜索技能名称、ID、描述或前向形态…" value="${esc(p.query)}" />
          <button class="btn sm ${p.scope === 'learnable' ? 'primary' : ''}" data-picker-scope="learnable">本精灵可学 (${learnableCount})</button>
          <button class="btn sm ${p.scope === 'all' ? 'primary' : ''}" data-picker-scope="all">全库${wantUlt ? '必杀' : '普通'} (${allCount})</button>
        </div>
        <div class="modal-list" id="picker-list">
          ${renderPickerListItems()}
        </div>
      </div>
    </div>
  `;
}

function renderIoModal() {
  const m = ui.ioModal;
  const isExport = m.mode === 'export';
  return `
    <div class="modal-backdrop" id="io-backdrop">
      <div class="modal-box" style="width:min(700px,100%)">
        <div class="modal-head">
          <h3>${isExport ? '导出对局配置 / 确定性回放 JSON' : '导入对局配置或战报回放 JSON'}</h3>
          <button class="btn sm" id="btn-close-io">关闭</button>
        </div>
        <div style="padding:12px 14px;display:flex;flex-direction:column;gap:10px">
          <div style="font-size:12px;color:var(--text-dim)">
            ${isExport
              ? '包含完整双方编队（含 IV/EV、4+1 技能、特性/纹章/道具）、天气、初始随机种子以及操作记录，可在任意时间 100% 复现整场对局。'
              : '粘贴配置或回放 JSON：若含 `actions` 操作记录，可直接进入确定性回放，也可载入编队重新对局。'}
          </div>
          <textarea class="textarea" id="io-textarea" rows="13" ${isExport ? 'readonly' : ''}>${esc(m.text)}</textarea>
          ${m.error ? `<div style="color:#f87171;font-size:12px">${esc(m.error)}</div>` : ''}
          <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">
            ${isExport ? `
              <button class="btn sm" id="btn-copy-io">复制 JSON</button>
              <button class="btn sm primary" id="btn-download-io">下载 .json 文件</button>
            ` : `
              <button class="btn sm" id="btn-import-to-setup">载入到编队页</button>
              <button class="btn sm primary" id="btn-import-replay">立即确定性回放 ▶</button>
            `}
          </div>
        </div>
      </div>
    </div>
  `;
}

// =========================================================================
// Battle Arena Screen
// =========================================================================
function renderModifierListItems(attrInfo) {
  const items = [];
  items.push(`
    <li class="breakdown-item base">
      <span><span class="mod-op">base ${attrInfo.base}${attrInfo.suffix}</span></span>
      <span class="mod-source">初始基础值</span>
    </li>
  `);

  for (const mod of attrInfo.modifiers || []) {
    let cls = 'active';
    let extraTag = '';
    if (mod.isLazy && !mod.settled) {
      if (mod.predicted) {
        cls = mod.active ? 'lazy-pending' : 'inactive';
        extraTag = mod.active
          ? (mod.chance != null ? `Lazy 概率预测 (${mod.chance}%)` : 'Lazy 预测')
          : '预测未生效 (Lazy)';
      } else {
        cls = mod.conditionPassed ? 'lazy-pending' : 'inactive';
        extraTag = mod.conditionPassed ? 'Lazy 待结算' : '条件未满足 (Lazy)';
      }
    } else if (mod.isLazy && mod.settled) {
      cls = mod.ok ? 'lazy-settled' : 'inactive';
      extraTag = mod.ok ? '已结算' : `结算未生效${mod.reason ? `(${mod.reason})` : ''}`;
    } else if (!mod.active) {
      cls = 'inactive';
      extraTag = '条件未满足';
    } else if (mod.isClamp) {
      extraTag = '区间约束';
    }
    const descNote = mod.description ? `「${mod.description}」` : '';
    items.push(`
      <li class="breakdown-item ${cls}">
        <span><span class="mod-op">${esc(mod.formatted)}</span>（${esc(mod.sourceLabel)}${esc(descNote)}）</span>
        <span class="mod-source">${esc(extraTag)}</span>
      </li>
    `);
  }
  return items.join('');
}

function renderSandboxPanel(state) {
  const [left, right] = state.teams.map(t => t.active);
  const buffOptions = configStore.buffs.map(b =>
    `<option value="${b.id}"${b.id === ui.sandboxBuffId ? ' selected' : ''}>${esc(b.name)} (#${b.id})</option>`
  ).join('');
  const weatherOptions = [
    `<option value="0"${!state.weather ? ' selected' : ''}>无天气</option>`,
    ...configStore.weathers.map(w => `<option value="${w.id}"${state.weather?.id === w.id ? ' selected' : ''}>${esc(w.name)} (#${w.id})</option>`),
  ].join('');

  return `
    <section class="sandbox-panel">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <strong style="color:#fde68a">训练沙盒（实时调试 HP / 怒气 / 印记 / 天气，属性明细即时刷新）</strong>
        <button class="btn xs" id="btn-toggle-sandbox">收起沙盒</button>
      </div>
      <div class="sandbox-grid">
        ${[left, right].map((p, idx) => `
          <div class="sandbox-box">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <strong>${idx === 0 ? '左方' : '右方'}：${esc(p.name)}</strong>
              <div style="display:flex;gap:4px">
                <button class="btn xs" data-dbg-hp="${p.pid}:${p.mhp}">满血</button>
                <button class="btn xs" data-dbg-hp="${p.pid}:${Math.max(1, Math.floor(p.mhp / 10))}">残血 10%</button>
                <button class="btn xs" data-dbg-anger="${p.pid}:100">满怒 100</button>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;font-size:11.5px">
              <span style="width:32px;color:var(--text-dim)">体力</span>
              <input type="range" min="1" max="${Math.max(1, p.mhp)}" value="${Math.max(1, p.hp)}" style="flex:1" data-dbg-hp-slider="${p.pid}" />
              <span style="font-family:var(--mono);width:68px;text-align:right">${p.hp}/${p.mhp}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;font-size:11.5px">
              <span style="width:32px;color:var(--text-dim)">怒气</span>
              <input type="range" min="0" max="100" value="${p.anger}" style="flex:1" data-dbg-anger-slider="${p.pid}" />
              <span style="font-family:var(--mono);width:68px;text-align:right">${p.anger}/100</span>
            </div>
          </div>
        `).join('')}
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <select class="select" id="sb-buff-team" style="font-size:12px">
          <option value="1"${ui.sandboxBuffTeam === 1 ? ' selected' : ''}>给左方 ${esc(left.name)}</option>
          <option value="2"${ui.sandboxBuffTeam === 2 ? ' selected' : ''}>给右方 ${esc(right.name)}</option>
        </select>
        <select class="select" id="sb-buff-id" style="font-size:12px;max-width:220px">${buffOptions}</select>
        <label class="field-inline">回合 <input class="input num-mini" id="sb-buff-round" type="number" min="0" placeholder="默认" value="${esc(ui.sandboxBuffRound)}" /></label>
        <label class="field-inline">个数 <input class="input num-mini" id="sb-buff-count" type="number" min="0" placeholder="留空" value="${esc(ui.sandboxBuffCount)}" /></label>
        <label class="field-inline">点数 <input class="input num-mini" id="sb-buff-point" type="number" placeholder="留空" value="${esc(ui.sandboxBuffPoint)}" /></label>
        <label class="field-inline">数值 <input class="input num-mini" id="sb-buff-value" type="number" placeholder="留空" value="${esc(ui.sandboxBuffValue)}" /></label>
        <button class="btn sm primary" id="btn-sb-attach-buff">施加印记</button>
        <label class="field-inline" style="margin-left:auto">
          切换天气
          <select class="select" id="sb-weather" style="font-size:12px">${weatherOptions}</select>
        </label>
      </div>
    </section>
  `;
}

function renderBattleTopbar(state) {
  const srcLabel = CONFIG_SOURCE_LABELS[ui.configSource] || ui.configSource;
  return `
    <header class="topbar">
      <div class="topbar-brand">
        <h1>赛尔号 DSL 对战引擎</h1>
        <span class="badge accent">第 ${state.round} 回合</span>
        <span class="badge ${ui.configSource.startsWith('editor-') ? 'green' : ''}">配置：${esc(srcLabel)}${ui.configRevision ? ` #${ui.configRevision}` : ''}</span>
        <span class="badge ${state.weather ? 'purple' : ''}" title="${esc(state.weather?.tips || '')}">
          天气：${esc(state.weather ? state.weather.name : '晴朗（无天气）')}
        </span>
        <span class="badge" style="font-family:var(--mono)">种子 ${state.seed} · RNG ${state.rngCalls}</span>
        <button class="btn xs" id="btn-copy-seed">复制种子</button>
        ${state.debugModified ? '<span class="badge amber">沙盒已改状态</span>' : ''}
      </div>
      <div class="topbar-controls">
        <button class="btn sm ${ui.viewMode === 'fight-ui' ? 'primary' : ''}" data-view-mode="fight-ui">FightUI 动画</button>
        <button class="btn sm ${ui.viewMode === 'data' ? 'primary' : ''}" data-view-mode="data">纯数据面板</button>
        <button class="btn sm ${ui.showSandbox ? 'amber-btn' : ''}" id="btn-toggle-sandbox">训练沙盒</button>
        <button class="btn sm" id="btn-export-replay">导出回放</button>
        <button class="btn sm" id="btn-open-import">导入回放</button>
        <button class="btn sm" id="btn-restart-battle">${ui.pendingUpdate ? '应用配置并重开' : '同种子重开'}</button>
        <button class="btn sm" id="btn-back-setup">返回编队</button>
      </div>
    </header>
  `;
}

function renderFightUiStageBarInner(state = engine?.getViewState()) {
  const leftName = state?.teams?.[0]?.active?.name || '左方';
  const rightName = state?.teams?.[1]?.active?.name || '右方';
  const swapped = isFightUiSwapped();
  let statusBadge;
  if (ui.fightUiPlaying) {
    statusBadge = `<span class="badge amber">动画播放中（剩余 ${ui.fightUiRemaining} 帧）</span>`;
  } else if (swapped) {
    statusBadge = `<span class="badge purple">手动双控 · 画面已临时翻转：请为右方「${esc(rightName)}」选招，选后自动还原播放动画</span>`;
  } else if (!ui.autoRightOpponent) {
    statusBadge = `<span class="badge green">手动双控 · 请先为左方「${esc(leftName)}」选招</span>`;
  } else {
    statusBadge = `<span class="badge green">就绪 · 可直接在画面中选招 / 悬停技能与属性图标查看明细</span>`;
  }
  return `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <strong>FightUI 动画播放器 (1200×660)</strong>
      ${statusBadge}
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      ${swapped ? `<button class="btn xs amber-btn" id="btn-cancel-left-pick">↩ 返回重选左方</button>` : ''}
      <button class="btn xs ${ui.autoRightOpponent ? 'primary' : ''}" id="btn-toggle-auto-right">
        ${ui.autoRightOpponent ? '右方：AI 自动出招' : '右方：手动双控'}
      </button>
      <button class="btn xs" id="btn-sync-fight-ui">同步当前快照</button>
    </div>
  `;
}

function updateFightUiStageBar() {
  if (ui.screen !== 'battle' || ui.viewMode !== 'fight-ui') return;
  const bar = document.getElementById('fight-ui-stage-bar');
  if (!bar) return;
  bar.innerHTML = renderFightUiStageBarInner();
}

function renderBattleScreen() {
  const state = engine.getViewState();
  const [leftTeam, rightTeam] = state.teams;

  const replayTotal = ui.replaySource ? ui.replaySource.actions.length : state.actionCount;
  const isScrubbingPast = ui.replaySource && ui.replayCursor < replayTotal;

  const endBanner = state.phase === 'ended' ? `
    <div class="banner end">
      <div><strong>对局结束：${state.end === 1 ? '左方胜利 🏆' : state.end === 2 ? '右方胜利 🏆' : '平局'}</strong>（共 ${state.round} 回合 · 种子 ${state.seed} · RNG ${state.rngCalls} 次）</div>
      <div style="display:flex;gap:7px">
        <button class="btn sm" id="btn-export-replay-banner">导出战报回放</button>
        <button class="btn sm primary" id="btn-rematch">同种子重打</button>
        <button class="btn sm" id="btn-back-setup-banner">返回编队</button>
      </div>
    </div>
  ` : '';

  const faintBanner = state.phase === 'waiting_faint_switch' && !isScrubbingPast ? `
    <div class="banner faint">
      <div><strong>需要阵亡替补上场：</strong>请选择 ${state.pendingFaintTeams.map(t => t === 1 ? '左方' : '右方').join('、')} 的下一只出战精灵</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${state.pendingFaintTeams.map(t => {
          const benchAlive = state.teams[t - 1].pets.filter(p => p.position === 0 && p.alive > 0);
          return benchAlive.map(p =>
            `<button class="btn sm primary" data-faint-switch="${t}:${p.pid}">${t === 1 ? '左方' : '右方'}派上 ${esc(p.name)} (HP ${p.hp}/${p.mhp})</button>`
          ).join('');
        }).join('')}
      </div>
    </div>
  ` : '';

  const replayBarHtml = replayTotal > 0 ? `
    <div class="replay-bar">
      <span class="badge purple">确定性回放时间轴</span>
      <button class="btn xs" data-replay-step="0" ${ui.replayCursor <= 0 ? 'disabled' : ''}>⏮ 开局</button>
      <button class="btn xs" data-replay-step="${Math.max(0, ui.replayCursor - 1)}" ${ui.replayCursor <= 0 ? 'disabled' : ''}>◀ 上一步</button>
      <input class="replay-slider" id="replay-slider" type="range" min="0" max="${replayTotal}" value="${ui.replayCursor}" />
      <span style="font-family:var(--mono)">步 ${ui.replayCursor} / ${replayTotal}</span>
      <button class="btn xs" data-replay-step="${Math.min(replayTotal, ui.replayCursor + 1)}" ${ui.replayCursor >= replayTotal ? 'disabled' : ''}>下一步 ▶</button>
      <button class="btn xs" data-replay-step="${replayTotal}" ${ui.replayCursor >= replayTotal ? 'disabled' : ''}>最新 ⏭</button>
      ${isScrubbingPast ? '<span class="badge amber">正在回看历史节点（可从此节点继续操作分支）</span>' : ''}
    </div>
  ` : '';

  const actionDesc = (team) => {
    const act = ui.selectedActions[team];
    const teamState = state.teams[team - 1];
    if (!act) return '未选择';
    if (act.type === 'pass') return '空过';
    if (act.type === 'switch') {
      const target = teamState.pets.find(p => p.pid === act.toPid);
      return `换场 → ${target ? target.name : act.toPid}`;
    }
    if (act.type === 'useItem') {
      const it = teamState.bagItems?.find(x => x.id === act.itemId);
      const target = teamState.pets.find(p => p.pid === act.targetPid);
      const label = it ? it.name : `道具 #${act.itemId}`;
      return it?.category === 4 && it?.scope === 1
        ? `药剂「${label}」(全队)`
        : `药剂「${label}」→ ${target ? target.name : act.targetPid}`;
    }
    const sk = teamState.active?.skills.find(s => s.id === act.skillId);
    return sk ? `${sk.isUltimate ? '[必杀] ' : ''}技能「${sk.name}」` : `技能 #${act.skillId}`;
  };

  const canResolveRound = state.phase === 'waiting_input' && ui.selectedActions[1] && ui.selectedActions[2];

  const logQ = ui.logQuery.trim().toLowerCase();
  const filteredLogs = state.logs.filter(l => {
    if (ui.logFilter === 'compact' && (l.kind === 'state' || l.kind === 'input')) return false;
    if (ui.logFilter === 'lazy' && l.kind !== 'lazy' && l.kind !== 'round') return false;
    if (ui.logFilter === 'damage' && l.kind !== 'damage' && l.kind !== 'round') return false;
    if (ui.logFilter === 'buff' && l.kind !== 'buff' && l.kind !== 'round') return false;
    if (ui.logFilter === 'state' && l.kind !== 'state' && l.kind !== 'round') return false;
    if (logQ && !l.text.toLowerCase().includes(logQ)) return false;
    return true;
  });

  const liveUpdateBanner = ui.pendingUpdate ? `
    <div class="banner faint" id="live-update-banner">
      <div><strong>⚡ 检测到编辑器配置已更新</strong>（当前对局仍沿用开局快照，重开游戏即可应用最新 DSL / 静态配置）</div>
      <div style="display:flex;gap:7px;flex-wrap:wrap">
        <button class="btn sm primary" id="btn-apply-update-restart">应用最新配置并重开本局 ▶</button>
        <button class="btn sm" id="btn-apply-update-setup">应用并返回编队</button>
      </div>
    </div>
  ` : (ui.liveSyncError ? `<div class="banner faint"><span>⚠️ 编辑器实时配置暂不可编译：${esc(ui.liveSyncError)}</span></div>` : '');

  const isFightUiMode = ui.viewMode === 'fight-ui';
  const fightUiStageBarHtml = isFightUiMode
    ? `<div id="fight-ui-stage-bar" class="fight-ui-stage-bar">${renderFightUiStageBarInner(state)}</div>`
    : '';
  const topBlocks = [
    liveUpdateBanner,
    endBanner,
    faintBanner,
    replayBarHtml,
    fightUiStageBarHtml,
    ui.showSandbox ? renderSandboxPanel(state) : '',
  ].filter(Boolean).join('');

  const logPanelHtml = `
    <aside class="log-panel">
      <div class="log-head">
        <div class="log-head-top">
          <h3 id="battle-log-title">战斗日志 (${filteredLogs.length}/${state.logs.length})</h3>
          <button class="btn xs" id="btn-copy-logs">复制</button>
        </div>
        <div class="log-filters">
          ${[['all','全部'],['compact','精简'],['lazy','Lazy'],['damage','伤害'],['buff','印记'],['state','体力/怒气']].map(([k, lbl]) =>
            `<span class="filter-pill ${ui.logFilter === k ? 'active' : ''}" data-log-filter="${k}">${lbl}</span>`
          ).join('')}
        </div>
        <input class="input" id="log-search" placeholder="搜索日志关键词…" value="${esc(ui.logQuery)}" style="font-size:11.5px;padding:3px 7px" />
      </div>
      <div class="log-body" id="battle-log-body">
        ${filteredLogs.map(l => `<div class="log-item ${esc(l.kind)}">${esc(l.text)}</div>`).join('')}
      </div>
    </aside>
  `;

  return `
    ${isFightUiMode ? (topBlocks ? `
      <div class="battle-layout fight-ui-only">
        <div class="battle-main">${topBlocks}</div>
      </div>
    ` : '') : `
      <div class="battle-layout">
        <div class="battle-main">
          ${topBlocks}

          ${state.phase === 'waiting_input' ? `
            <div class="action-bar">
              <div class="action-summary">
                <span><span class="team-tag left">左方：</span>${esc(actionDesc(1))}</span>
                <span><span class="team-tag right">右方：</span>${esc(actionDesc(2))}</span>
              </div>
              <button class="btn primary" id="btn-run-round" ${canResolveRound ? '' : 'disabled'}>执行第 ${state.round} 回合 ▶</button>
            </div>
          ` : ''}

          <div class="arena-grid">
            ${renderSidePanel(leftTeam, state)}
            ${renderSidePanel(rightTeam, state)}
          </div>
        </div>

        ${logPanelHtml}
      </div>
    `}

    ${ui.ioModal ? renderIoModal() : ''}
    ${ui.toast ? `<div class="toast" id="app-toast">${esc(ui.toast)}</div>` : ''}
  `;
}

function renderSidePanel(teamState, state) {
  const team = teamState.team;
  const isLeft = team === 1;
  const pet = teamState.active;
  const hpPct = pet.mhp > 0 ? Math.max(0, Math.min(100, (pet.hp / pet.mhp) * 100)) : 0;
  const hpClass = hpPct > 50 ? 'hp-high' : hpPct > 20 ? 'hp-mid' : 'hp-low';
  const angerPct = Math.max(0, Math.min(100, pet.anger));

  const expandedStatKey = ui.expandedPetStat[team];
  const expandedStat = expandedStatKey && pet.stats ? pet.stats[expandedStatKey] : null;
  const expandedBuffId = ui.expandedBuff[team];
  const expandedBuffObj = expandedBuffId ? pet.buffs.find(b => b.id === expandedBuffId) : null;
  const curAction = ui.selectedActions[team];

  return `
    <section class="side-panel ${isLeft ? 'left' : 'right'}">
      <div class="pet-header">
        <div>
          <div class="pet-title">
            <span class="badge ${isLeft ? 'accent' : 'red'}">${isLeft ? '左方' : '右方'}</span>
            <h2>${esc(pet.name)}</h2>
            ${typePillHtml(pet.type1)}
            ${pet.type2 ? typePillHtml(pet.type2) : ''}
            <span class="badge">Lv.${pet.level} · ${esc(pet.character.name)}</span>
            ${pet.alive <= 0 ? '<span class="badge red">已阵亡</span>' : ''}
          </div>
          <div class="pet-traits">
            ${pet.feature ? `<span class="badge purple" title="${esc(pet.feature.tips)}">特性：${esc(pet.feature.name)}</span>` : ''}
            ${pet.transform ? `<span class="badge accent" title="${esc(pet.transform.tips)}">变身：${esc(pet.transform.name)}</span>` : ''}
            ${pet.emblems.map(e => `<span class="badge amber" title="${esc(e.tips)}">纹章：${esc(e.name)}</span>`).join('')}
            ${pet.items.filter(it => it.count > 0).map(it => `<span class="badge">道具：${esc(it.name)} ×${it.count}</span>`).join('')}
          </div>
        </div>
        <span class="badge" style="font-family:var(--mono)">PID ${pet.pid}</span>
      </div>

      <div class="bars-box">
        <div class="bar-row">
          <span class="bar-label">体力</span>
          <div class="bar-track"><div class="bar-fill ${hpClass}" style="width:${hpPct}%"></div></div>
          <span class="bar-val ${pet.hp < 0 ? 'negative' : ''}">${pet.hp} / ${pet.mhp}</span>
        </div>
        <div class="bar-row">
          <span class="bar-label">怒气</span>
          <div class="bar-track"><div class="bar-fill anger" style="width:${angerPct}%"></div></div>
          <span class="bar-val">${pet.anger} / 100</span>
        </div>
      </div>

      <div>
        <div class="section-title">
          <span>精灵实时属性（点击展开计算明细）</span>
          <span>命中级 ${pet.stages.hit >= 0 ? `+${pet.stages.hit}` : pet.stages.hit} / 闪避级 ${pet.stages.eva >= 0 ? `+${pet.stages.eva}` : pet.stages.eva}</span>
        </div>
        <div class="stat-grid">
          ${DISPLAY_PET_STATS.map(key => {
            const st = pet.stats[key];
            const isExp = expandedStatKey === key;
            const hasMods = st.modifiers.length > 0;
            const stageHtml = st.stage ? `<div class="stat-stage ${st.stage > 0 ? 'pos' : 'neg'}">${st.stage > 0 ? `+${st.stage}` : st.stage}级</div>` : '';
            return `
              <div class="stat-cell ${isExp ? 'active' : ''} ${hasMods ? 'modified' : ''}" data-expand-stat="${team}:${key}">
                <div class="stat-cell-label">${esc(st.label)}</div>
                <div class="stat-cell-val">${st.value}${st.suffix}</div>
                ${stageHtml}
              </div>
            `;
          }).join('')}
        </div>
        ${expandedStat ? `
          <div class="breakdown-box" style="margin-top:6px">
            <div class="breakdown-head">
              <span>${esc(pet.name)} · ${esc(expandedStat.label)} 计算明细 → 最终 ${expandedStat.value}${expandedStat.suffix}</span>
              <button class="btn xs" data-expand-stat="${team}:${expandedStatKey}">收起</button>
            </div>
            <ul class="breakdown-list">${renderModifierListItems(expandedStat)}</ul>
          </div>
        ` : ''}
      </div>

      <div>
        <div class="section-title">
          <span>当前印记 (${pet.buffs.length})</span>
          <span style="font-weight:400">点击查看描述、上限与 vars</span>
        </div>
        <div class="buff-strip">
          ${pet.buffs.length ? pet.buffs.map(b => {
            const catCls = b.id >= 1 && b.id <= 999 ? 'abnormal' : b.id >= 1000 && b.id <= 1999 ? 'negative' : b.id >= 4000 && b.id <= 4999 ? 'shield' : '';
            const isSel = expandedBuffId === b.id;
            const renderedTips = formatBuffTipsText(b);
            return `
              <span class="buff-pill ${catCls} ${isSel ? 'selected' : ''}" data-expand-buff="${team}:${b.id}" title="${esc(renderedTips)}">
                <span>${esc(b.name)}</span>
                ${b.count > 0 ? `<span class="buff-count">×${b.count}</span>` : ''}
                ${b.point !== 0 ? `<span class="buff-count">${b.point}点</span>` : ''}
                ${b.value !== 0 ? `<span class="buff-count">值${b.value}</span>` : ''}
                ${b.elapse === 0 ? '<span class="buff-round">永久</span>' : (b.round > 0 ? `<span class="buff-round">${b.round}回合</span>` : '')}
              </span>
            `;
          }).join('') : '<span class="buff-empty">当前无印记</span>'}
        </div>
        ${expandedBuffObj ? `
          <div class="breakdown-box" style="margin-top:6px">
            <div class="breakdown-head">
              <span>印记：${esc(expandedBuffObj.name)} (#${expandedBuffObj.id})</span>
              <div style="display:flex;gap:4px">
                ${ui.showSandbox ? `<button class="btn xs danger" data-dbg-del-buff="${pet.pid}:${expandedBuffObj.id}">移除</button>` : ''}
                <button class="btn xs" data-expand-buff="${team}:${expandedBuffObj.id}">收起</button>
              </div>
            </div>
            <div style="color:var(--text-dim);margin-bottom:4px">${esc(formatBuffTipsText(expandedBuffObj) || '无描述')}</div>
            <div style="font-family:var(--mono);font-size:11px;color:var(--text-dim)">
              回合=${expandedBuffObj.elapse === 0 ? '永久' : expandedBuffObj.round}(${expandedBuffObj.roundMerge}) · 个数=${expandedBuffObj.count}${expandedBuffObj.maxCount ? `/${expandedBuffObj.maxCount}` : ''}(${expandedBuffObj.countMerge}) · 点数=${expandedBuffObj.point}${expandedBuffObj.maxPoint ? `/${expandedBuffObj.maxPoint}` : ''}(${expandedBuffObj.pointMerge}) · 数值=${expandedBuffObj.value}(${expandedBuffObj.valueMerge}) · 流逝=${expandedBuffObj.elapse ? '是' : '否'}
              ${Object.keys(expandedBuffObj.vars).length ? ` · vars=${esc(JSON.stringify(expandedBuffObj.vars))}` : ''}
            </div>
          </div>
        ` : ''}
      </div>

      ${teamState.pets.length > 1 ? (() => {
        const canSwitchStat = pet.stats?.canSwitch;
        const canSwitch = pet.alive <= 0 || !canSwitchStat || canSwitchStat.value > 0;
        const switchLockReason = !canSwitch
          ? (canSwitchStat?.modifiers?.find(m => m.active && m.source)?.source || '禁止主动换场')
          : '';
        return `
        <div>
          <div class="section-title">
            <span>队伍成员（${canSwitch ? '点击替补可选择本回合换场' : '当前无法主动换场'}）</span>
            ${!canSwitch ? `<span class="badge red" title="${esc(switchLockReason)}">禁止换场</span>` : ''}
          </div>
          <div class="bench-strip">
            ${teamState.pets.map(p => {
              const isAct = p.position === 1;
              const isDead = p.alive <= 0;
              const isSwitchSel = curAction?.type === 'switch' && curAction.toPid === p.pid;
              const clickable = !isAct && !isDead && canSwitch && state.phase === 'waiting_input';
              return `
                <span class="bench-pill ${isAct ? 'active-pet' : ''} ${isDead ? 'dead' : ''} ${!isAct && !isDead && !canSwitch ? 'dead' : ''} ${isSwitchSel ? 'selected-switch' : ''}"
                      ${clickable ? `data-select-switch="${team}:${p.pid}"` : ''}
                      ${!isAct && !isDead && !canSwitch ? `title="无法主动换场（${esc(switchLockReason)}）"` : ''}>
                  <span>${esc(p.name)}</span>
                  <span style="font-family:var(--mono);color:var(--text-dim)">${p.hp}/${p.mhp}</span>
                  ${isAct ? '<span class="badge green" style="padding:0 4px">出战</span>' : isSwitchSel ? '<span class="badge amber" style="padding:0 4px">换入</span>' : ''}
                </span>
              `;
            }).join('')}
          </div>
        </div>
      `;
      })() : ''}

      ${state.allowItems && teamState.bagItems?.length ? `
        <div>
          <div class="section-title">
            <span>战斗药剂背包（本回合选择药剂代替出招）</span>
          </div>
          <div class="bench-strip" style="flex-wrap:wrap;gap:6px">
            ${teamState.bagItems.map(it => {
              const targets = it.enabledTargets || [];
              const enabled = state.phase === 'waiting_input' && targets.length > 0;
              const isAllRevive = it.category === 4 && it.scope === 1;
              const defaultTarget = isAllRevive
                ? (targets[0] || pet.pid)
                : (targets.includes(pet.pid) ? pet.pid : (targets[0] || 0));
              const isSel = curAction?.type === 'useItem' && curAction.itemId === it.id;
              const targetHint = !isAllRevive && it.category === 4 && targets.length > 0
                ? ` → ${teamState.pets.find(p => p.pid === defaultTarget)?.name || ''}`
                : '';
              return `
                <button class="btn xs ${isSel ? 'primary' : ''}" ${enabled ? `data-select-bag-item="${team}:${it.id}:${defaultTarget}"` : 'disabled'} title="${esc(it.tips || it.name)}">
                  ${esc(it.name)} ×${it.count}${esc(targetHint)}
                </button>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <div>
        <div class="section-title">
          <span>技能面板（4 普通 + 1 必杀 · 含实时计算明细与 Lazy 预览）</span>
          ${state.phase === 'waiting_input' && pet.alive > 0 ? `<button class="btn xs ${curAction?.type === 'pass' ? 'amber-btn' : ''}" data-select-pass="${team}">空过</button>` : ''}
        </div>
        <div class="skills-list">
          ${pet.skills.map(sk => renderSkillCard(team, pet, sk, state)).join('')}
        </div>
      </div>
    </section>
  `;
}

function renderSkillCard(team, pet, sk, state) {
  const curAction = ui.selectedActions[team];
  const isSelected = curAction?.type === 'skill' && curAction.skillId === sk.id;
  const disabled = !isSkillEnabled(pet, sk);
  const disableReason = disabled
    ? (sk.attrs?.enable?.modifiers?.find(m => m.active && m.description)?.description
      || (pet.alive <= 0 ? '已阵亡' : pet.anger < (sk.attrs?.anger?.value ?? 0) ? '怒气不足' : '不可用'))
    : '';
  const expKey = `${team}:${sk.id}`;
  const manuallyExpandedAttr = ui.expandedSkillAttr[expKey] || null;

  const visibleAttrKeys = [
    ...CORE_SKILL_ATTRS,
    ...EXTRA_SKILL_ATTRS.filter(k => {
      const a = sk.attrs[k];
      return a.modifiers.length > 0 || a.value !== a.base || a.hasPendingLazy || (k === 'enable' && a.value === 0);
    }),
  ];

  const autoBreakdownKeys = visibleAttrKeys.filter(k => {
    const a = sk.attrs[k];
    return a.modifiers.length > 0 || a.hasPendingLazy;
  });
  if (manuallyExpandedAttr && !autoBreakdownKeys.includes(manuallyExpandedAttr)) {
    autoBreakdownKeys.unshift(manuallyExpandedAttr);
  }

  return `
    <div class="skill-card ${sk.isUltimate ? 'ultimate-card' : ''} ${state.phase === 'waiting_input' && pet.alive > 0 ? 'selectable' : ''} ${isSelected ? 'selected' : ''} ${disabled ? 'no-anger' : ''}"
         data-select-skill="${team}:${sk.id}">
      <div class="skill-card-head">
        <div class="skill-card-title">
          ${sk.isUltimate ? '<span class="badge gold">必杀</span>' : ''}
          <span>${esc(sk.name)}</span>
          ${typePillHtml(sk.type1)}
          <span class="badge">${skillCategoryName(sk.category)}</span>
          ${isSelected ? '<span class="badge accent">已选</span>' : ''}
          ${disabled ? `<span class="badge red">${esc(disableReason)}</span>` : ''}
        </div>
        <span style="font-family:var(--mono);font-size:11px;color:var(--text-muted)">#${sk.id}</span>
      </div>
      ${sk.flavor ? `<div class="skill-card-tips" style="color:var(--text-muted)">${escBr(sk.flavor)}</div>` : ''}
      ${sk.tips ? `<div class="skill-card-tips">${escBr(sk.tips)}</div>` : ''}
      ${sk.damagePreview ? (() => {
        const dp = sk.damagePreview;
        const fmtPct = (v) => `${Number.isInteger(v) ? v : Number(v.toFixed(1))}%`;
        const parts = [];
        if (dp.hit) {
          const hText = dp.hit.mode === 'guaranteed' ? '100%（必中）'
            : dp.hit.mode === 'miss' ? '0%（必不中）'
            : fmtPct(dp.hit.rate);
          parts.push(`命中 ${hText}${dp.hit.hasLazy ? '?' : ''}`);
        }
        if (dp.crit) {
          const cText = dp.crit.mode === 'guaranteed' ? '100%（必暴）'
            : dp.crit.mode === 'forbidden' ? '0%（不暴击）'
            : fmtPct(dp.crit.rate);
          parts.push(`暴击 ${cText}${dp.crit.hasLazy ? '?' : ''}`);
        }
        if (dp.attack) {
          const a = dp.attack;
          const rng = a.min === a.max ? `${a.min}` : `${a.min}~${a.max}`;
          const critRng = a.guaranteedCrit
            ? '（必暴）'
            : (a.canCrit && a.critMin !== null
              ? `（暴击 ${a.critMin === a.critMax ? a.critMin : `${a.critMin}~${a.critMax}`}）`
              : '');
          const q = (a.hasAttrLazy || a.hasDamageLazy) ? '?' : '';
          parts.push(`伤害 ${rng}${critRng}${q}`);
        }
        for (const b of dp.bonuses || []) {
          const bMin = b.min ?? b.damage ?? 0;
          const bMax = b.max ?? b.damage ?? 0;
          const bRng = bMin === bMax ? `${bMin}` : `${bMin}~${bMax}`;
          const v = (b.hasPendingLazy && bMax === 0) ? '?' : `${bRng}${b.hasPendingLazy ? '?' : ''}`;
          parts.push(`附加${b.label} ${v}`);
        }
        return parts.length ? `<div class="skill-card-tips" style="color:#fb923c;font-family:var(--mono)">预估：${esc(parts.join(' · '))}</div>` : '';
      })() : ''}

      <div class="skill-attrs-bar">
        ${visibleAttrKeys.map(k => {
          const a = sk.attrs[k];
          const isRange = a.minValue != null && a.maxValue != null && a.minValue !== a.maxValue;
          const valDisp = isRange ? `${a.minValue}~${a.maxValue}${a.suffix}` : `${a.value}${a.suffix}`;
          const changed = a.value !== a.base || isRange;
          const isExp = manuallyExpandedAttr === k;
          const cls = `${isExp ? 'expanded' : ''} ${a.hasPendingLazy ? 'has-lazy' : changed ? 'changed' : ''}`;
          return `
            <span class="attr-chip ${cls}" data-expand-skill-attr="${team}:${sk.id}:${k}" title="点击查看 ${esc(a.label)} 完整计算明细">
              <span class="attr-chip-label">${esc(a.label)}</span>
              <strong>${valDisp}</strong>
              ${a.hasPendingLazy ? '<span class="attr-chip-lazy-mark">?</span>' : ''}
            </span>
          `;
        }).join('')}
      </div>

      ${autoBreakdownKeys.length ? `
        <div class="inline-mods">
          ${autoBreakdownKeys.map(k => {
            const a = sk.attrs[k];
            const isRange = a.minValue != null && a.maxValue != null && a.minValue !== a.maxValue;
            const valDisp = isRange ? `${a.minValue}~${a.maxValue}${a.suffix}` : `${a.value}${a.suffix}`;
            return `
              <div class="inline-mod-group">
                <div class="inline-mod-group-title">${esc(a.label)}（当前 ${valDisp}${a.hasPendingLazy ? '，含未结算 Lazy' : ''}）</div>
                <ul class="breakdown-list">${renderModifierListItems(a)}</ul>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}
    </div>
  `;
}

// =========================================================================
// Main Render & Event Handling
// =========================================================================
function render() {
  if (ui.screen === 'battle' && engine) {
    const state = engine.getViewState();
    appTop.innerHTML = renderBattleTopbar(state);
    const showFightUi = ui.viewMode === 'fight-ui';
    fightUiShell.hidden = !showFightUi;
    appRoot.innerHTML = renderBattleScreen();
  } else {
    appTop.innerHTML = '';
    fightUiShell.hidden = true;
    appRoot.innerHTML = renderSetupScreen();
  }
  const logBody = document.getElementById('battle-log-body');
  if (logBody) logBody.scrollTop = logBody.scrollHeight;
}

function getEditingPet() {
  return ui.setupTeams[ui.editing.teamIdx]?.[ui.editing.petIdx] || null;
}

function setPetEv(spec, key, rawVal) {
  const other = STAT_ROWS.filter(r => r.key !== key).reduce((s, r) => s + Number(spec.ev[r.key] || 0), 0);
  const maxAllowed = Math.min(255, Math.max(0, 510 - other));
  spec.ev[key] = Math.min(maxAllowed, Math.max(0, Math.floor(Number(rawVal) || 0)));
  saveSetupToStorage();
}

document.body.addEventListener('click', (e) => {
  const el = e.target.closest('[data-preset], [data-view-mode], [data-add-pet], [data-del-pet], [data-lead-pet], [data-select-edit-pet], [data-pick-monster], [data-add-normal-skill], [data-pick-normal-skill], [data-del-normal-skill], [data-ev-preset], [data-toggle-formula], [data-del-item], [data-choose-monster], [data-choose-skill], [data-picker-scope], [data-picker-type], [data-expand-stat], [data-expand-buff], [data-expand-skill-attr], [data-select-skill], [data-select-switch], [data-select-bag-item], [data-select-pass], [data-faint-switch], [data-replay-step], [data-log-filter], [data-dbg-hp], [data-dbg-anger], [data-dbg-del-buff], button');
  if (!el) {
    if (e.target.id === 'picker-backdrop') { ui.picker = null; render(); }
    if (e.target.id === 'io-backdrop') { ui.ioModal = null; render(); }
    return;
  }

  // FightUI view mode & stage toolbar
  if (el.dataset.viewMode) {
    ui.viewMode = el.dataset.viewMode;
    render();
    if (ui.viewMode === 'fight-ui' && engine) {
      const bridge = ensureFightUiBridge();
      const state = engine.getViewState();
      if (!bridge.ready) {
        bridge.resetAndPlay([buildStartFrame(state, configStore)], { ...getFightUiIdleOpts(state), clearLogs: true });
      } else {
        syncFightUiSnapshot(2, null, { clearLogs: true });
      }
    }
    return;
  }
  if (el.id === 'btn-toggle-auto-right') {
    const wasSwapped = isFightUiSwapped();
    ui.autoRightOpponent = !ui.autoRightOpponent;
    if (ui.autoRightOpponent) ui.manualPickSide = 1;
    updateFightUiStageBar();
    if (wasSwapped) syncFightUiSnapshot(2);
    showToast(ui.autoRightOpponent ? '已切换：右方 AI 自动出招' : '已切换：手动双控（选完左方后画面自动翻转给右方选招）');
    return;
  }
  if (el.id === 'btn-cancel-left-pick') {
    ui.manualPickSide = 1;
    syncFightUiSnapshot(2);
    render();
    return;
  }
  if (el.id === 'btn-sync-fight-ui') {
    syncFightUiSnapshot(2);
    showToast('已同步最新快照到 FightUI');
    return;
  }

  // Presets & setup topbar
  if (el.dataset.preset) return applyPreset(el.dataset.preset);
  if (el.id === 'btn-start-battle') return startBattleFromSetup();
  if (el.id === 'btn-reload-config') { void reloadConfigFromBestSource({ notify: true }); return; }
  if (el.id === 'btn-apply-update-restart') {
    applyPendingUpdate();
    startBattleFromSetup();
    return showToast('已应用编辑器最新配置并重开对局');
  }
  if (el.id === 'btn-apply-update-setup') {
    applyPendingUpdate();
    ui.screen = 'setup';
    return showToast('已应用编辑器最新配置');
  }
  if (el.id === 'btn-rand-seed') {
    ui.seedInput = String(Math.floor(Math.random() * 899999999) + 100000000);
    saveSetupToStorage();
    return render();
  }
  if (el.id === 'btn-export-setup') {
    const payload = {
      fileType: 'seer2-battle-replay',
      version: 1,
      seed: resolveBattleSeed(),
      weatherId: Number(ui.weatherId) || 0,
      leftTeam: { pets: ui.setupTeams[0] },
      rightTeam: { pets: ui.setupTeams[1] },
      actions: [],
    };
    ui.ioModal = { mode: 'export', text: JSON.stringify(payload, null, 2), error: '' };
    return render();
  }
  if (el.id === 'btn-export-replay' || el.id === 'btn-export-replay-banner') {
    const payload = ui.replaySource || engine.exportReplay();
    ui.ioModal = { mode: 'export', text: JSON.stringify(payload, null, 2), error: '' };
    return render();
  }
  if (el.id === 'btn-open-import') {
    ui.ioModal = { mode: 'import', text: '', error: '' };
    return render();
  }
  if (el.id === 'btn-close-io') { ui.ioModal = null; return render(); }
  if (el.id === 'btn-copy-io' && ui.ioModal) {
    navigator.clipboard?.writeText(ui.ioModal.text);
    return showToast('已复制 JSON 到剪贴板');
  }
  if (el.id === 'btn-download-io' && ui.ioModal) {
    const blob = new Blob([ui.ioModal.text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `seer2-battle-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    return showToast('已下载对局 JSON');
  }
  if (el.id === 'btn-import-to-setup' || el.id === 'btn-import-replay') {
    const txt = document.getElementById('io-textarea')?.value || '';
    try {
      const parsed = JSON.parse(txt);
      if (!parsed.leftTeam?.pets?.length || !parsed.rightTeam?.pets?.length) {
        throw new Error('缺少 leftTeam.pets 或 rightTeam.pets');
      }
      ui.seedInput = String(parsed.seed || 1);
      ui.weatherId = Number(parsed.weatherId || 0);
      ui.setupTeams = [
        parsed.leftTeam.pets.slice(0, 6).map(normalizePetSpec),
        parsed.rightTeam.pets.slice(0, 6).map(normalizePetSpec),
      ];
      ui.editing = { teamIdx: 0, petIdx: 0 };
      saveSetupToStorage();
      ui.ioModal = null;
      if (el.id === 'btn-import-replay') {
        enterReplay(parsed);
        return showToast(`已加载确定性回放（共 ${parsed.actions?.length || 0} 步）`);
      }
      ui.screen = 'setup';
      return showToast('已载入编队配置');
    } catch (err) {
      ui.ioModal.text = txt;
      ui.ioModal.error = `解析失败：${err.message}`;
      return render();
    }
  }

  // Team roster & pet editor
  if (el.dataset.selectEditPet) {
    const [teamIdx, petIdx] = el.dataset.selectEditPet.split(':').map(Number);
    ui.editing = { teamIdx, petIdx };
    ui.showFormulaRow = null;
    return render();
  }
  if (el.dataset.addPet !== undefined) {
    const t = Number(el.dataset.addPet);
    if (ui.setupTeams[t].length < 6) {
      const fallbackId = [3, 6, 9, 12, 110, 1][ui.setupTeams[t].length % 6];
      ui.setupTeams[t].push(makeDefaultPetSpec(fallbackId));
      ui.editing = { teamIdx: t, petIdx: ui.setupTeams[t].length - 1 };
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.dataset.delPet) {
    const [t, p] = el.dataset.delPet.split(':').map(Number);
    if (ui.setupTeams[t].length > 1) {
      ui.setupTeams[t].splice(p, 1);
      ui.editing = { teamIdx: t, petIdx: Math.max(0, p - 1) };
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.dataset.leadPet) {
    const [t, p] = el.dataset.leadPet.split(':').map(Number);
    const [moved] = ui.setupTeams[t].splice(p, 1);
    ui.setupTeams[t].unshift(moved);
    ui.editing = { teamIdx: t, petIdx: 0 };
    saveSetupToStorage();
    return render();
  }
  const openPicker = (picker) => {
    ui.picker = picker;
    render();
    const input = document.getElementById('picker-query');
    if (input) input.focus();
  };
  if (el.dataset.pickMonster) {
    const [teamIdx, petIdx] = el.dataset.pickMonster.split(':').map(Number);
    return openPicker({ type: 'monster', teamIdx, petIdx, typeFilter: 0, query: '' });
  }
  if (el.dataset.addNormalSkill) {
    return openPicker({ type: 'skill', teamIdx: ui.editing.teamIdx, petIdx: ui.editing.petIdx, slotIdx: -1, skillMode: 'normal', scope: 'learnable', query: '' });
  }
  if (el.dataset.pickNormalSkill !== undefined) {
    return openPicker({ type: 'skill', teamIdx: ui.editing.teamIdx, petIdx: ui.editing.petIdx, slotIdx: Number(el.dataset.pickNormalSkill), skillMode: 'normal', scope: 'learnable', query: '' });
  }
  if (el.dataset.delNormalSkill !== undefined) {
    const spec = getEditingPet();
    const idx = Number(el.dataset.delNormalSkill);
    if (spec && spec.normalSkillIds.length > 1) {
      spec.normalSkillIds.splice(idx, 1);
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.id === 'btn-pick-ultimate') {
    return openPicker({ type: 'skill', teamIdx: ui.editing.teamIdx, petIdx: ui.editing.petIdx, slotIdx: 0, skillMode: 'ultimate', scope: 'learnable', query: '' });
  }
  if (el.id === 'btn-clear-ultimate') {
    const spec = getEditingPet();
    if (spec) { spec.ultimateSkillId = 0; saveSetupToStorage(); render(); }
    return;
  }
  if (el.dataset.evPreset) {
    const spec = getEditingPet();
    const preset = EV_PRESETS.find(p => p.id === el.dataset.evPreset);
    if (spec && preset) {
      spec.character = preset.character;
      spec.ev = { ...preset.ev };
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.id === 'btn-iv-max') {
    const spec = getEditingPet();
    if (spec) {
      spec.iv = { hp: 120, atk: 120, def: 120, spk: 120, spf: 120, spd: 120 };
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.id === 'btn-ev-clear') {
    const spec = getEditingPet();
    if (spec) {
      spec.ev = { hp: 0, atk: 0, def: 0, spk: 0, spf: 0, spd: 0 };
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.dataset.toggleFormula) {
    ui.showFormulaRow = ui.showFormulaRow === el.dataset.toggleFormula ? null : el.dataset.toggleFormula;
    return render();
  }
  if (el.id === 'btn-add-item') {
    const spec = getEditingPet();
    const itemId = Number(document.getElementById('add-item-select')?.value || 0);
    if (spec && itemId > 0) {
      const existing = spec.items.find(it => it.id === itemId);
      if (existing) existing.count += 1;
      else spec.items.push({ id: itemId, count: 1 });
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.dataset.delItem !== undefined) {
    const spec = getEditingPet();
    if (spec) {
      spec.items.splice(Number(el.dataset.delItem), 1);
      saveSetupToStorage();
      render();
    }
    return;
  }

  // Picker modal actions
  if (el.id === 'btn-close-picker') { ui.picker = null; return render(); }
  if (el.dataset.pickerScope && ui.picker) { ui.picker.scope = el.dataset.pickerScope; return render(); }
  if (el.dataset.pickerType !== undefined && ui.picker) { ui.picker.typeFilter = Number(el.dataset.pickerType); return render(); }
  if (el.dataset.chooseMonster && ui.picker) {
    const monsterId = Number(el.dataset.chooseMonster);
    ui.setupTeams[ui.picker.teamIdx][ui.picker.petIdx] = makeDefaultPetSpec(monsterId);
    ui.picker = null;
    saveSetupToStorage();
    return render();
  }
  if (el.dataset.chooseSkill && ui.picker) {
    const sid = Number(el.dataset.chooseSkill);
    const spec = ui.setupTeams[ui.picker.teamIdx][ui.picker.petIdx];
    if (ui.picker.skillMode === 'ultimate') {
      spec.ultimateSkillId = sid;
    } else if (ui.picker.slotIdx < 0) {
      if (spec.normalSkillIds.length < 4 && !spec.normalSkillIds.includes(sid)) spec.normalSkillIds.push(sid);
    } else {
      spec.normalSkillIds[ui.picker.slotIdx] = sid;
    }
    ui.picker = null;
    saveSetupToStorage();
    return render();
  }

  // Battle controls
  if (el.id === 'btn-back-setup' || el.id === 'btn-back-setup-banner') {
    ui.screen = 'setup';
    return render();
  }
  if (el.id === 'btn-restart-battle' || el.id === 'btn-rematch') {
    if (ui.pendingUpdate) applyPendingUpdate();
    startBattleFromSetup();
    return;
  }
  if (el.id === 'btn-copy-seed' && engine) {
    navigator.clipboard?.writeText(String(engine.rng.initialSeed));
    return showToast(`已复制随机种子：${engine.rng.initialSeed}`);
  }
  if (el.id === 'btn-copy-logs' && engine) {
    const txt = engine.logs.map(l => `[R${l.round}T${l.turn}:${l.kind}] ${l.text}`).join('\n');
    navigator.clipboard?.writeText(txt);
    return showToast(`已复制 ${engine.logs.length} 条战斗日志`);
  }
  if (el.id === 'btn-toggle-sandbox') {
    ui.showSandbox = !ui.showSandbox;
    return render();
  }
  if (el.dataset.replayStep !== undefined && engine) {
    const step = Number(el.dataset.replayStep);
    const source = ui.replaySource || engine.exportReplay();
    enterReplay(source, step);
    return;
  }
  if (el.dataset.logFilter) {
    ui.logFilter = el.dataset.logFilter;
    return render();
  }

  // Sandbox quick buttons
  if (el.dataset.dbgHp && engine) {
    const [pid, hp] = el.dataset.dbgHp.split(':').map(Number);
    engine.debugSetHp(pid, hp);
    syncFightUiSnapshot(1);
    return render();
  }
  if (el.dataset.dbgAnger && engine) {
    const [pid, anger] = el.dataset.dbgAnger.split(':').map(Number);
    engine.debugSetAnger(pid, anger);
    syncFightUiSnapshot(1);
    return render();
  }
  if (el.dataset.dbgDelBuff && engine) {
    const [pid, buffId] = el.dataset.dbgDelBuff.split(':').map(Number);
    engine.debugRemoveBuff(pid, buffId);
    syncFightUiSnapshot(1);
    return render();
  }
  if (el.id === 'btn-sb-attach-buff' && engine) {
    const team = Number(document.getElementById('sb-buff-team')?.value || 1);
    const buffId = Number(document.getElementById('sb-buff-id')?.value || 3013);
    const rawRound = String(document.getElementById('sb-buff-round')?.value ?? '').trim();
    const rawCount = String(document.getElementById('sb-buff-count')?.value ?? '').trim();
    const rawPoint = String(document.getElementById('sb-buff-point')?.value ?? '').trim();
    const rawValue = String(document.getElementById('sb-buff-value')?.value ?? '').trim();
    ui.sandboxBuffTeam = team;
    ui.sandboxBuffId = buffId;
    ui.sandboxBuffRound = rawRound;
    ui.sandboxBuffCount = rawCount;
    ui.sandboxBuffPoint = rawPoint;
    ui.sandboxBuffValue = rawValue;
    const opts = {};
    if (rawRound !== '' && Number(rawRound) > 0) opts.round = Math.floor(Number(rawRound));
    if (rawCount !== '') opts.count = Math.max(0, Math.floor(Number(rawCount)));
    if (rawPoint !== '') opts.point = Math.floor(Number(rawPoint));
    if (rawValue !== '') opts.value = Math.floor(Number(rawValue));
    const pet = engine.getActivePet(team);
    if (pet) engine.debugAttachBuff(pet.pid, buffId, opts);
    syncFightUiSnapshot(1);
    return render();
  }

  // Battle stat / buff / skill / action selection
  if (el.dataset.expandStat) {
    const [team, key] = el.dataset.expandStat.split(':');
    const t = Number(team);
    ui.expandedPetStat[t] = ui.expandedPetStat[t] === key ? null : key;
    return render();
  }
  if (el.dataset.expandBuff) {
    const [team, id] = el.dataset.expandBuff.split(':').map(Number);
    ui.expandedBuff[team] = ui.expandedBuff[team] === id ? null : id;
    return render();
  }
  if (el.dataset.expandSkillAttr) {
    e.stopPropagation();
    const [team, sid, attr] = el.dataset.expandSkillAttr.split(':');
    const k = `${team}:${sid}`;
    ui.expandedSkillAttr[k] = ui.expandedSkillAttr[k] === attr ? null : attr;
    return render();
  }
  if (el.dataset.selectSkill) {
    const [team, sid] = el.dataset.selectSkill.split(':').map(Number);
    if (engine.phase === 'waiting_input') {
      ui.selectedActions[team] = { type: 'skill', skillId: sid };
      render();
    }
    return;
  }
  if (el.dataset.selectSwitch) {
    const [team, toPid] = el.dataset.selectSwitch.split(':').map(Number);
    if (engine.phase === 'waiting_input') {
      const state = engine.getViewState();
      const side = team === 1 ? state.left : state.right;
      const canSwitch = side?.active?.alive <= 0 || (side?.active?.stats?.canSwitch?.value ?? 1) > 0;
      if (!canSwitch) {
        showToast(`${side?.active?.name || '当前精灵'} 无法主动换场`);
        return;
      }
      ui.selectedActions[team] = { type: 'switch', toPid };
      render();
    }
    return;
  }
  if (el.dataset.selectBagItem) {
    const [team, itemId, targetPid] = el.dataset.selectBagItem.split(':').map(Number);
    if (engine.phase === 'waiting_input') {
      ui.selectedActions[team] = { type: 'useItem', itemId, targetPid };
      render();
    }
    return;
  }
  if (el.dataset.selectPass) {
    const team = Number(el.dataset.selectPass);
    if (engine.phase === 'waiting_input') {
      ui.selectedActions[team] = { type: 'pass' };
      render();
    }
    return;
  }
  if (el.dataset.faintSwitch) {
    const [team, toPid] = el.dataset.faintSwitch.split(':').map(Number);
    return runFaintSwitch(team, toPid);
  }
  if (el.id === 'btn-run-round') {
    if (engine.phase === 'waiting_input' && ui.selectedActions[1] && ui.selectedActions[2]) {
      runRoundWithActions(ui.selectedActions[1], ui.selectedActions[2], { restoreFromSwap: isFightUiSwapped() });
    }
  }
});

function updatePickerListInPlace(value) {
  if (!ui.picker) return;
  ui.picker.query = value;
  const list = document.getElementById('picker-list');
  if (list) list.innerHTML = renderPickerListItems();
}

function updateLogListInPlace(value) {
  ui.logQuery = value;
  if (!engine) return;
  const state = engine.getViewState();
  const logQ = ui.logQuery.trim().toLowerCase();
  const filteredLogs = state.logs.filter(l => {
    if (ui.logFilter === 'compact' && (l.kind === 'state' || l.kind === 'input')) return false;
    if (ui.logFilter === 'lazy' && l.kind !== 'lazy' && l.kind !== 'round') return false;
    if (ui.logFilter === 'damage' && l.kind !== 'damage' && l.kind !== 'round') return false;
    if (ui.logFilter === 'buff' && l.kind !== 'buff' && l.kind !== 'round') return false;
    if (ui.logFilter === 'state' && l.kind !== 'state' && l.kind !== 'round') return false;
    if (logQ && !l.text.toLowerCase().includes(logQ)) return false;
    return true;
  });
  const titleEl = document.getElementById('battle-log-title');
  if (titleEl) titleEl.textContent = `战斗日志 (${filteredLogs.length}/${state.logs.length})`;
  const bodyEl = document.getElementById('battle-log-body');
  if (bodyEl) {
    bodyEl.innerHTML = filteredLogs.map(l => `<div class="log-item ${esc(l.kind)}">${esc(l.text)}</div>`).join('');
    bodyEl.scrollTop = bodyEl.scrollHeight;
  }
}

appRoot.addEventListener('compositionend', (e) => {
  const el = e.target;
  if (el.id === 'picker-query' && ui.picker) {
    updatePickerListInPlace(el.value);
  } else if (el.id === 'log-search') {
    updateLogListInPlace(el.value);
  }
});

appRoot.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'picker-query' && ui.picker) {
    if (e.isComposing) return;
    updatePickerListInPlace(el.value);
    return;
  }
  if (el.id === 'setup-seed') {
    ui.seedInput = el.value;
    saveSetupToStorage();
    return;
  }
  if (el.id === 'log-search') {
    if (e.isComposing) return;
    updateLogListInPlace(el.value);
    return;
  }
  if (el.dataset.evSlider) {
    const key = el.dataset.evSlider;
    const spec = getEditingPet();
    if (!spec) return;
    setPetEv(spec, key, el.value);
    el.value = spec.ev[key];
    // Targeted DOM update so slider drag never stutters!
    const numInput = appRoot.querySelector(`[data-ev-num="${key}"]`);
    if (numInput) numInput.value = spec.ev[key];
    const m = configStore.dslConfig.monster(spec.monsterId);
    const finalCell = appRoot.querySelector(`[data-final-stat="${key}"]`);
    if (finalCell) finalCell.textContent = calcStatPreview(m, spec, key).value;
    const sum = totalEv(spec.ev);
    const txt = document.getElementById('ev-total-text');
    const fill = document.getElementById('ev-total-fill');
    if (txt) { txt.textContent = `${sum} / 510`; txt.style.color = sum === 510 ? '#4ade80' : '#e2e8f0'; }
    if (fill) { fill.style.width = `${Math.min(100, (sum / 510) * 100)}%`; fill.className = `ev-bar-fill ${sum === 510 ? 'full' : ''}`; }
    return;
  }
  if (el.id === 'replay-slider' && engine) {
    const step = Number(el.value);
    const source = ui.replaySource || engine.exportReplay();
    enterReplay(source, step);
  }
});

document.body.addEventListener('change', (e) => {
  const el = e.target;
  if (el.id === 'setup-weather') {
    ui.weatherId = Number(el.value) || 0;
    saveSetupToStorage();
    return render();
  }
  if (el.id === 'sb-weather' && engine) {
    engine.debugSetWeather(Number(el.value) || 0);
    syncFightUiSnapshot(1);
    return render();
  }
  if (el.dataset.dbgHpSlider && engine) {
    engine.debugSetHp(Number(el.dataset.dbgHpSlider), Number(el.value));
    syncFightUiSnapshot(1);
    return render();
  }
  if (el.dataset.dbgAngerSlider && engine) {
    engine.debugSetAnger(Number(el.dataset.dbgAngerSlider), Number(el.value));
    syncFightUiSnapshot(1);
    return render();
  }
  if (el.dataset.evSlider) {
    return render();
  }
  if (el.dataset.evNum) {
    const spec = getEditingPet();
    if (spec) { setPetEv(spec, el.dataset.evNum, el.value); render(); }
    return;
  }
  if (el.dataset.ivNum) {
    const spec = getEditingPet();
    if (spec) {
      spec.iv[el.dataset.ivNum] = Math.min(120, Math.max(0, Math.floor(Number(el.value) || 0)));
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.dataset.itemCount !== undefined) {
    const spec = getEditingPet();
    const idx = Number(el.dataset.itemCount);
    if (spec?.items[idx]) {
      spec.items[idx].count = Math.max(1, Math.floor(Number(el.value) || 1));
      saveSetupToStorage();
      render();
    }
    return;
  }
  if (el.dataset.petField) {
    const spec = getEditingPet();
    if (!spec) return;
    const f = el.dataset.petField;
    if (f === 'emblem0' || f === 'emblem1') {
      const e0 = f === 'emblem0' ? Number(el.value) : (spec.emblems[0] || 0);
      const e1 = f === 'emblem1' ? Number(el.value) : (spec.emblems[1] || 0);
      spec.emblems = [e0, e1].filter(Boolean);
    } else if (f === 'level') {
      spec.level = Math.min(100, Math.max(1, Math.floor(Number(el.value) || 100)));
    } else {
      spec[f] = Math.max(0, Math.floor(Number(el.value) || 0));
    }
    saveSetupToStorage();
    return render();
  }
});

// =========================================================================
// Live Config Sync Bridge with Editor (BroadcastChannel + postMessage + localStorage)
// =========================================================================
const liveChannel = typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function'
  ? new window.BroadcastChannel(LIVE_CHANNEL_NAME)
  : null;
let lastAppliedFingerprint = '';
let lastPendingFingerprint = '';

function configFingerprint(demoData, staticConfig) {
  return `${JSON.stringify(demoData)}|${JSON.stringify(staticConfig)}`;
}

function applyPendingUpdate() {
  if (!ui.pendingUpdate) return;
  configStore = ui.pendingUpdate.configStore;
  compiled = ui.pendingUpdate.compiled;
  lastAppliedFingerprint = ui.pendingUpdate.fingerprint;
  lastPendingFingerprint = '';
  ui.configSource = ui.pendingUpdate.source;
  ui.configRevision = ui.pendingUpdate.revision || (ui.configRevision + 1);
  ui.pendingUpdate = null;
  ui.liveSyncError = '';
  ui.setupTeams = [
    ui.setupTeams[0].map(normalizePetSpec),
    ui.setupTeams[1].map(normalizePetSpec),
  ];
}

function handleIncomingConfig(demoData, staticConfig, { source = 'editor-live', revision = 0, silent = false } = {}) {
  const fp = configFingerprint(demoData, staticConfig);
  if (fp === lastAppliedFingerprint) {
    ui.configSource = source;
    if (ui.pendingUpdate) {
      ui.pendingUpdate = null;
      lastPendingFingerprint = '';
      render();
    }
    return;
  }
  if (ui.pendingUpdate && fp === lastPendingFingerprint) return;
  try {
    const { configStore: nextStore, compiled: nextCompiled } = loadWasmWorkspace(demoData, staticConfig);
    ui.liveSyncError = '';

    if (!configStore || ui.screen === 'setup') {
      const prevCompiled = compiled;
      configStore = nextStore;
      compiled = nextCompiled;
      prevCompiled?.free?.();
      lastAppliedFingerprint = fp;
      lastPendingFingerprint = '';
      ui.configSource = source;
      ui.configRevision = revision || (ui.configRevision + 1);
      ui.pendingUpdate = null;
      if (ui.setupTeams[0].length && ui.setupTeams[1].length) {
        ui.setupTeams = [
          ui.setupTeams[0].map(normalizePetSpec),
          ui.setupTeams[1].map(normalizePetSpec),
        ];
      }
      if (!silent) showToast('已实时同步编辑器最新配置');
      else render();
    } else {
      // Battle is in progress: never corrupt the active match; surface restart banner.
      lastPendingFingerprint = fp;
      ui.pendingUpdate = {
        configStore: nextStore,
        compiled: nextCompiled,
        fingerprint: fp,
        source,
        revision: revision || (ui.configRevision + 1),
        timestamp: Date.now(),
      };
      render();
    }
  } catch (err) {
    ui.liveSyncError = err?.message || String(err);
    render();
  }
}

function readEditorStorageSnapshot() {
  let demoData = null;
  let staticConfig = null;
  try {
    const rawDsl = localStorage.getItem(EDITOR_DSL_STORAGE_KEY);
    if (rawDsl) {
      const parsed = JSON.parse(rawDsl);
      if (Array.isArray(parsed?.ws?.hooks)) demoData = parsed.ws;
    }
  } catch { /* ignore */ }
  try {
    const rawStatic = localStorage.getItem(EDITOR_STATIC_STORAGE_KEY);
    if (rawStatic) {
      const parsed = JSON.parse(rawStatic);
      if (Array.isArray(parsed?.monsters) && Array.isArray(parsed?.skills)) staticConfig = parsed;
    }
  } catch { /* ignore */ }
  return { demoData, staticConfig };
}

function requestLiveEditorConfig(timeoutMs = 220) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      liveChannel?.removeEventListener('message', onChan);
      window.removeEventListener('message', onWin);
      resolve(val);
    };
    const onChan = (e) => {
      if (e.data?.type === 'seer2-config-snapshot' && e.data.demoData && e.data.staticConfig) {
        finish(e.data);
      }
    };
    const onWin = (e) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === 'seer2-config-snapshot' && e.data.demoData && e.data.staticConfig) {
        finish(e.data);
      }
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    liveChannel?.addEventListener('message', onChan);
    window.addEventListener('message', onWin);
    try { liveChannel?.postMessage({ type: 'seer2-request-config' }); } catch { /* ignore */ }
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: 'seer2-request-config' }, window.location.origin); } catch { /* ignore */ }
    }
  });
}

async function fetchDefaultConfigFiles() {
  const [demoRes, scRes] = await Promise.all([
    fetch('/data/demo.json', { cache: 'no-store' }),
    fetch('/data/static-config.json', { cache: 'no-store' }),
  ]);
  if (!demoRes.ok || !scRes.ok) throw new Error('无法加载 editor/client/data 配置文件');
  const [demoData, staticConfig] = await Promise.all([demoRes.json(), scRes.json()]);
  return { demoData, staticConfig };
}

async function reloadConfigFromBestSource({ notify = false } = {}) {
  const live = await requestLiveEditorConfig(220);
  if (live) {
    handleIncomingConfig(live.demoData, live.staticConfig, { source: live.source || 'editor-live', revision: live.revision || 1, silent: !notify });
    return;
  }
  const stored = readEditorStorageSnapshot();
  if (stored.demoData && stored.staticConfig) {
    handleIncomingConfig(stored.demoData, stored.staticConfig, { source: 'editor-storage', silent: !notify });
    return;
  }
  const defaults = await fetchDefaultConfigFiles();
  const demoData = stored.demoData || defaults.demoData;
  const staticConfig = stored.staticConfig || defaults.staticConfig;
  const source = (stored.demoData || stored.staticConfig) ? 'editor-storage' : 'default-files';
  handleIncomingConfig(demoData, staticConfig, { source, silent: !notify });
}

liveChannel?.addEventListener('message', (e) => {
  if (e.data?.type === 'seer2-config-snapshot' && e.data.demoData && e.data.staticConfig) {
    handleIncomingConfig(e.data.demoData, e.data.staticConfig, {
      source: e.data.source || 'editor-live',
      revision: e.data.revision || 0,
    });
  }
});

window.addEventListener('message', (e) => {
  if (e.origin !== window.location.origin) return;
  if (e.data?.type === 'seer2-config-snapshot' && e.data.demoData && e.data.staticConfig) {
    handleIncomingConfig(e.data.demoData, e.data.staticConfig, {
      source: e.data.source || 'editor-live',
      revision: e.data.revision || 0,
    });
  }
});

window.addEventListener('storage', (e) => {
  if (e.key === EDITOR_DSL_STORAGE_KEY || e.key === EDITOR_STATIC_STORAGE_KEY) {
    void reloadConfigFromBestSource({ notify: false });
  }
});

async function bootstrap() {
  try {
    await initFightWasm();
    await reloadConfigFromBestSource({ notify: false });
    if (!loadSetupFromStorage()) applyPreset('trick', false);
    else render();
  } catch (err) {
    appRoot.innerHTML = `<div class="loading-state" style="color:#f87171">启动失败：${esc(err.message)}</div>`;
  }
}

bootstrap();
