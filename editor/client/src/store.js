/**
 * store.js —— 全局状态：工作区数据 + 界面选择状态
 *
 * 变更分两类，视图据此决定要不要重建 DOM：
 *   store.update(mutator)                      结构性变更（增删改定义/选择），会触发重建
 *   store.update(mutator, { structural:false }) 输入框逐字修改，只落盘不重建（避免丢焦点）
 */
import { clone, createSeedWorkspace, createStatsCache, workspaceStats, normalizeWorkspace, workspaceKeyIssues, OBJECT_KINDS, EFFECT_KINDS, effectsOfKind, effectConditions, effectValues, effectGroupIssue, migrateBuffEffectGroup } from './model.js';
import { produce } from './produce.js';
import { hasIndexedDb, idbDelete, idbGet, idbSet } from './idb-store.js';

import { HOOK_PARAM_DEFAULTS } from './event-types.js';
import { buffKey } from './workspace-migration.js';

const STORAGE_KEY = 'seer2-effect-editor-v1';
const UI_STORAGE_KEY = 'seer2-effect-editor-ui-v1';
const IDB_WORKSPACE_KEY = 'workspace';
const EFFECT_LIBRARY_UI_KEY = 'seer2-effect-editor-effect-library-ui';
const MAX_UNDO = 80;

const sortDefinition = (a, b) => String(a.key || a.code || a.id || '')
  .localeCompare(String(b.key || b.code || b.id || ''), 'en', { numeric: true });
const sortObjectKey = (a, b) => String(a.key || '').localeCompare(String(b.key || ''));
const sortEffectName = (a, b) => (a.name || '').localeCompare(b.name || '', 'zh-CN', { numeric: true })
  || sortObjectKey(a, b);

function compactParam(param) {
  return {
    key: param.key || '',
    type: param.type || 'default',
    options: (Array.isArray(param.options) ? param.options : [])
      .map((option) => typeof option === 'string' ? option : option?.key)
      .filter(Boolean),
  };
}

function compactWorkspace(ws) {
  const compactDef = (def) => {
    const { allowedHooks, blockedHooks } = def;
    const compact = {
      key: def.code || def.key || def.id || def.label || '',
      params: (def.params || []).map(compactParam),
    };
    if (Array.isArray(allowedHooks) && allowedHooks.length) compact.allowed = allowedHooks;
    else if (Array.isArray(blockedHooks) && blockedHooks.length) compact.blocked = blockedHooks;
    if (def.reviewed) compact.reviewed = true;
    return compact;
  };
  const compactBlock = (block) => ({
    hook: block.hookCode || block.hook || '',
    args: block.hookArgs || block.args || {},
    code: block.code || '',
  });
  const compactInstance = (item) => ({
    effect: item.effect,
    args: item.args || {},
    ...(Array.isArray(item.then) && item.then.length ? { then: item.then.map(compactInstance) } : {}),
    ...(Array.isArray(item.else) && item.else.length ? { else: item.else.map(compactInstance) } : {}),
  });
  const compactObject = (object) => ({
    key: object.key,
    name: object.name,
    ...(object.flavor ? { flavor: object.flavor } : {}),
    tips: object.tips || '',
    effects: (object.effects || []).map((item) => item.effect !== undefined
      ? compactInstance(item)
      : { hook: item.hookCode || item.hook || '', args: item.hookArgs || item.args || {}, code: item.code || '' }),
    ...(object.reviewed ? { reviewed: true } : {}),
  });
  const objectsOf = (kind) => (ws.objects || [])
    .filter((object) => object.kind === kind)
    .map(compactObject)
    .sort(sortObjectKey);
  const compactEffect = (effect) => ({
    key: effect.key,
    name: effect.name || '',
    ...(effectConditions(effect).length ? { conditions: effectConditions(effect) } : {}),
    ...(Object.keys(effectValues(effect)).length ? { values: effectValues(effect) } : {}),
    ...(effect.group ? { group: effect.group } : {}),
    ...(effect.stability === 'stable' ? { stability: 'stable' } : {}),
    ...(effect.role === 'gate' ? {
      role: 'gate',
      ...(effect.timing === 'hit' ? { timing: 'hit' } : {}),
      gate: {
        lazy: effect.gate?.lazy || '',
        ...(effect.gate?.preview ? { preview: effect.gate.preview } : {}),
      },
    } : {}),
    params: (effect.params || []).map(compactParam),
    blocks: effect.role === 'gate' ? [] : (effect.blocks || []).map(compactBlock),
    ...(effect.reviewed ? { reviewed: true } : {}),
  });
  return {
    fileType: 'effect-workspace',
    version: ws.version,
    name: ws.name || '',
    hooks: (ws.hooks || []).map((hook) => ({
      key: hook.code || hook.key || hook.id || '',
      params: (hook.params || []).map(param => ({
        ...compactParam(param),
        ...(param.required === false ? { required: false, defaultValue: param.defaultValue ?? '' }
          : Object.hasOwn(HOOK_PARAM_DEFAULTS[hook.code] || {}, param.key) ? { required: true } : {}),
      })),
      ...(hook.reviewed ? { reviewed: true } : {}),
    })).sort(sortDefinition),
    functions: (ws.functions || []).map(compactDef).sort(sortDefinition),
    extendedFunctions: (ws.extendedFunctions || []).map((fn) => ({
      ...compactDef(fn),
      implementation: fn.implementation || '',
    })).sort(sortDefinition),
    ...Object.fromEntries(EFFECT_KINDS.map(({ collection }) =>
      [collection, ws[collection].map(compactEffect).sort(sortEffectName)])),
    skills: objectsOf('skill'),
    buffs: objectsOf('buff'),
    emblems: objectsOf('emblem'),
    features: objectsOf('feature'),
    transforms: objectsOf('transform'),
    items: objectsOf('item'),
    weathers: objectsOf('weather'),
    monsters: (ws.monsters || []).map((monster) => ({
      id: monster.id,
      numbersId: monster.numbersId,
      emblemId: monster.emblemId,
      ...(monster.emblem2Id ? { emblem2Id: monster.emblem2Id } : {}),
      defName: monster.defName,
      featureId: monster.featureId,
      ...(monster.transformId ? { transformId: monster.transformId } : {}),
      features: monster.features,
      moveIds: [...(monster.moveIds || [])],
    })).sort((a, b) => Number(a.id) - Number(b.id)),
    systemEffects: objectsOf('system'),
  };
}

const memoryStore = new Map();
const storage = (() => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('__probe__', '1');
      localStorage.removeItem('__probe__');
      return localStorage;
    }
  } catch {
    /* 隐私模式或 node 环境，退化为内存存储 */
  }
  return {
    getItem: (k) => (memoryStore.has(k) ? memoryStore.get(k) : null),
    setItem: (k, v) => memoryStore.set(k, String(v)),
    removeItem: (k) => memoryStore.delete(k),
  };
})();

const DEVELOPER_MODE_KEY = 'seer2-effect-editor-developer-mode';
let developerMode = storage.getItem(DEVELOPER_MODE_KEY) === '1';

const EFFECT_LIBRARY_UI_DEFAULTS = {
  effectKindFilter: 'skill',
  effectStabilityFilter: [],
  effectSearch: '',
  collapsedEffectGroups: [],
};
const EFFECT_LIBRARY_UI_FIELDS = Object.keys(EFFECT_LIBRARY_UI_DEFAULTS);

const DEFAULT_UI = {
  view: 'defs',
  defTab: 'hooks',
  variableTab: 'battle',
  enumTab: 'pet-types',
  extensionTab: 'effects',
  ...EFFECT_LIBRARY_UI_DEFAULTS,
  selectedHookId: null,
  selectedFunctionId: null,
  selectedExtendedFunctionId: null,
  selectedEffectId: null,
  selectedEffectIds: {},
  selectedBlockId: null,
  selectedObjectId: null,
  selectedObjectIds: {},
  objectKindFilter: 'skill',
  staticKind: 'monsters',
  staticSearchByKind: {},
  staticSelectedByKind: {},
  ioTab: 'transfer',
  /** 最近一次操作提示 */
  message: '',
  messageKind: '',
};

/** @type {{ws: ReturnType<typeof createSeedWorkspace>, ui: typeof DEFAULT_UI}} */
let state = { ws: createSeedWorkspace(), ui: { ...DEFAULT_UI } };
let undoStack = [];
let redoStack = [];
const listeners = new Set();
let persistTimer = null;
let uiPersistTimer = null;
let wsRevision = 0;
let recoveryError = '';
let statsWorkspace = null;
let cachedStats = null;
const statsCache = createStatsCache();
let restored = false;

/* ---------------- 持久化 ---------------- */

function persistUiNow() {
  if (developerMode || recoveryError) return;
  try {
    storage.setItem(UI_STORAGE_KEY, JSON.stringify(state.ui));
  } catch {
    /* 界面状态写入失败不影响内存会话 */
  }
}

function persistUi() {
  if (developerMode || recoveryError) return;
  if (uiPersistTimer) clearTimeout(uiPersistTimer);
  uiPersistTimer = setTimeout(() => {
    uiPersistTimer = null;
    persistUiNow();
  }, 150);
}

function persistNow() {
  if (developerMode || recoveryError) return;
  persistUiNow();
  const compact = compactWorkspace(state.ws);
  if (hasIndexedDb()) {
    idbSet(IDB_WORKSPACE_KEY, compact).catch((err) => {
      setMessage('IndexedDB 保存失败：' + (err?.message || String(err)), 'error', false);
    });
    return;
  }
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ ws: compact, ui: state.ui }));
  } catch (err) {
    setMessage('保存失败（可能超出 localStorage 配额）：' + err.message, 'error', false);
  }
}

function persist() {
  if (developerMode || recoveryError) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistNow();
  }, 300);
}

function persistEffectLibraryUi() {
  try {
    const preferences = Object.fromEntries(EFFECT_LIBRARY_UI_FIELDS.map(field => [field, state.ui[field]]));
    storage.setItem(EFFECT_LIBRARY_UI_KEY, JSON.stringify(preferences));
  } catch {
    // 界面偏好在本次会话中仍然有效。
  }
}

function restoreEffectLibraryUi() {
  try {
    const preferences = JSON.parse(storage.getItem(EFFECT_LIBRARY_UI_KEY));
    if (preferences && typeof preferences === 'object') {
      for (const field of EFFECT_LIBRARY_UI_FIELDS) {
        if (Object.hasOwn(preferences, field)) state.ui[field] = preferences[field];
      }
    }
  } catch {
    // 无法读取偏好时沿用工作区已恢复的状态。
  }
  const { ui } = state;
  if (typeof ui.effectSearch !== 'string') ui.effectSearch = '';
  ui.collapsedEffectGroups = Array.isArray(ui.collapsedEffectGroups)
    ? [...new Set(ui.collapsedEffectGroups.filter(group => typeof group === 'string').map(migrateBuffEffectGroup))]
    : [];
}

function applyRestoredWorkspace(saved, savedUi) {
  if (!Array.isArray(saved?.hooks)) throw new Error('本地工程缺少事件列表');
  const oldSampleSkill = Array.isArray(saved.skills) && saved.skills.length === 1 ? saved.skills[0] : null;
  if (saved.name === '示例工程'
    && oldSampleSkill?.name === '拍打'
    && /^skill:temp:obj-/.test(oldSampleSkill.key || '')
    && saved.effects?.length === 1
    && saved.effects[0].name === '概率弱化能力'
    && !saved.buffs?.length && !saved.emblems?.length && !saved.features?.length && !saved.transforms?.length && !saved.items?.length && !saved.weathers?.length && !saved.systemEffects?.length) {
    storage.removeItem(STORAGE_KEY);
    return false;
  }
  let storedUi = savedUi;
  if (!storedUi) {
    try {
      const rawUi = storage.getItem(UI_STORAGE_KEY);
      if (rawUi) storedUi = JSON.parse(rawUi);
    } catch { /* ignore */ }
  }
  const ui = { ...DEFAULT_UI, ...(storedUi || {}) };
  ui.collapsedEffectGroups = storedUi?.collapsedEffectGroups ?? storedUi?.collapsedBuffEffectGroups ?? [];
  delete ui.collapsedBuffEffectGroups;
  delete ui.effectStarsFilter;
  delete ui.effectFilterVersion;
  ui.selectedEffectId ||= ui.selectedEntryId || null;
  delete ui.selectedEntryId;
  ui.selectedObjectId = buffKey(ui.selectedObjectId);
  if (ui.selectedObjectIds?.buff) ui.selectedObjectIds.buff = buffKey(ui.selectedObjectIds.buff);
  const ws = normalizeWorkspace(saved);
  const issues = workspaceKeyIssues(ws);
  if (issues.length) throw new Error(issues[0]);
  state = { ws, ui };
  wsRevision += 1;
  return true;
}

function restore() {
  if (developerMode) return false;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      // Restore UI preferences even when workspace lives in IndexedDB or default demo
      const rawUi = storage.getItem(UI_STORAGE_KEY);
      if (rawUi) {
        try {
          const parsedUi = JSON.parse(rawUi);
          if (parsedUi && typeof parsedUi === 'object') {
            state.ui = { ...DEFAULT_UI, ...parsedUi };
          }
        } catch { /* ignore */ }
      }
      return false;
    }
    const parsed = JSON.parse(raw);
    return applyRestoredWorkspace(parsed?.ws, parsed?.ui);
  } catch (err) {
    // A fallback demo or route change must never overwrite an unreadable project.
    recoveryError = err.message || '无法恢复本地工程';
    return false;
  }
}

/* ---------------- 通知 ---------------- */

function notify(structural = true) {
  for (const fn of listeners) {
    try {
      fn({ structural, state });
    } catch (err) {
      console.error('订阅者执行失败', err);
    }
  }
}

function setMessage(message, kind = '', structural = true) {
  state.ui.message = message || '';
  state.ui.messageKind = kind || '';
  if (structural) notify(true);
}

/* ---------------- 选择状态兜底 ---------------- */

function ensureSelection() {
  const { ws, ui } = state;
  if (ui.defTab === 'actions' || ui.defTab === 'values') ui.defTab = 'functions'; // 旧版本的分页名
  if (ui.defTab === 'builtin-functions') {
    ui.defTab = 'variables';
    ui.variableTab = 'builtin';
  }
  if (!['battle', 'config', 'builtin'].includes(ui.variableTab)) ui.variableTab = 'battle';
  const enumTabs = ['pet-types', 'pet-genders', 'skill-categories', 'hurt-categories'];
  if (enumTabs.includes(ui.extensionTab)) {
    ui.enumTab = ui.extensionTab;
    ui.defTab = 'enums';
    if (ui.view === 'effects') ui.view = 'defs';
    ui.extensionTab = 'effects';
  }
  if (!enumTabs.includes(ui.enumTab)) ui.enumTab = 'pet-types';
  if (['general-skill-effects', 'special-skill-effects', 'buff-effects', 'weather-effects'].includes(ui.extensionTab)) {
    const legacy = ui.extensionTab;
    ui.extensionTab = 'effects';
    ui.effectKindFilter = legacy === 'buff-effects' ? 'buff' : legacy === 'weather-effects' ? 'weather' : 'skill';
  }
  if (!['functions', 'effects'].includes(ui.extensionTab)) ui.extensionTab = 'effects';
  if (!EFFECT_KINDS.some(item => item.value === ui.effectKindFilter)) ui.effectKindFilter = 'skill';
  const selectedStability = Array.isArray(ui.effectStabilityFilter) ? ui.effectStabilityFilter : [ui.effectStabilityFilter];
  ui.effectStabilityFilter = ['default', 'stable'].filter(value => selectedStability.includes(value));
  const pick = (list, current) => (list.some((x) => (x.key ?? x.id) === current) ? current : (list[0] ? (list[0].key ?? list[0].id) : null));
  ui.selectedHookId = pick(ws.hooks, ui.selectedHookId);
  ui.selectedFunctionId = pick(ws.functions, ui.selectedFunctionId);
  ui.selectedExtendedFunctionId = pick(ws.extendedFunctions || [], ui.selectedExtendedFunctionId);
  const visibleEffects = effectsOfKind(ws, ui.effectKindFilter);
  ui.selectedEffectId = pick(visibleEffects, ui.selectedEffectId);
  ui.selectedEffectIds = { ...ui.selectedEffectIds, [ui.effectKindFilter]: ui.selectedEffectId };
  const effect = visibleEffects.find((e) => e.key === ui.selectedEffectId);
  ui.selectedBlockId = effect ? pick(effect.blocks || [], ui.selectedBlockId) : null;
  if (ui.objectKindFilter !== 'pet' && !OBJECT_KINDS.some((kind) => kind.value === ui.objectKindFilter)) ui.objectKindFilter = 'skill';
  const visible = ws.objects.filter((o) => o.kind === ui.objectKindFilter);
  ui.selectedObjectId = pick(visible, ui.selectedObjectId);
  ui.selectedObjectIds = { ...ui.selectedObjectIds, [ui.objectKindFilter]: ui.selectedObjectId };
}

/* ---------------- 对外 API ---------------- */

export const store = {
  getState() {
    return state;
  },

  get ws() {
    return state.ws;
  },

  get ui() {
    return state.ui;
  },

  get recoveryError() {
    return recoveryError;
  },

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /** 结构性变更：写时复制（CoW），仅克隆实际修改路径，原工作区完全不可变 */
  update(mutator, { label = '', structural = true } = {}) {
    const next = produce(state.ws, mutator);
    undoStack.push({ ws: state.ws, label });
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack = [];
    state.ws = next;
    wsRevision += 1;
    cachedStats = null;
    ensureSelection();
    persist();
    notify(structural);
  },

  /** 不进入撤销栈的静默修改（逐字输入） */
  patch(mutator) {
    mutator(state.ws);
    wsRevision += 1;
    cachedStats = null;
    ensureSelection();
    persist();
    notify(false);
  },

  /** 只改界面选择状态；structural=false 时只落盘轻量 UI 状态，不触发工作区序列化 */
  setUi(patch, { structural = true } = {}) {
    const switchingKind = patch.objectKindFilter && patch.objectKindFilter !== state.ui.objectKindFilter;
    const switchingEffects = patch.effectKindFilter && patch.effectKindFilter !== state.ui.effectKindFilter;
    Object.assign(state.ui, patch);
    if (switchingKind && !Object.hasOwn(patch, 'selectedObjectId')) {
      state.ui.selectedObjectId = state.ui.selectedObjectIds?.[patch.objectKindFilter] || null;
    }
    if (switchingEffects && !Object.hasOwn(patch, 'selectedEffectId')) {
      state.ui.selectedEffectId = state.ui.selectedEffectIds?.[patch.effectKindFilter] || null;
    }
    ensureSelection();
    const fields = Object.keys(patch);
    if (fields.some(field => EFFECT_LIBRARY_UI_FIELDS.includes(field))) persistEffectLibraryUi();
    if (switchingEffects || fields.some(field => !EFFECT_LIBRARY_UI_FIELDS.includes(field))) persistUi();
    notify(structural);
  },

  revision() {
    return wsRevision;
  },

  resetEffectLibraryUi() {
    this.setUi({
      ...EFFECT_LIBRARY_UI_DEFAULTS,
      selectedEffectId: null,
      selectedEffectIds: {},
      selectedBlockId: null,
    });
  },

  setMessage,

  isDeveloperMode() {
    return developerMode;
  },

  setDeveloperMode(enabled) {
    developerMode = Boolean(enabled);
    try {
      if (developerMode) storage.setItem(DEVELOPER_MODE_KEY, '1');
      else storage.removeItem(DEVELOPER_MODE_KEY);
    } catch {
      /* 模式偏好不可用时仍在当前会话生效 */
    }
  },

  canUndo: () => undoStack.length > 0,
  canRedo: () => redoStack.length > 0,

  undo() {
    if (!undoStack.length) return;
    const prev = undoStack.pop();
    redoStack.push({ ws: state.ws, label: prev.label });
    state.ws = prev.ws;
    wsRevision += 1;
    cachedStats = null;
    ensureSelection();
    persist();
    setMessage(`已撤销${prev.label ? '：' + prev.label : ''}`, '', true);
  },

  redo() {
    if (!redoStack.length) return;
    const next = redoStack.pop();
    undoStack.push({ ws: state.ws, label: next.label });
    state.ws = next.ws;
    wsRevision += 1;
    cachedStats = null;
    ensureSelection();
    persist();
    setMessage(`已重做${next.label ? '：' + next.label : ''}`, '', true);
  },

  /** 用整包工作区替换 */
  replaceWorkspace(ws, { label = '替换工程', message = '', recordUndo = true } = {}) {
    if (recordUndo) {
      undoStack.push({ ws: state.ws, label });
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      redoStack = [];
    } else {
      // Initial loads establish the starting point; they are not user actions.
      undoStack = [];
      redoStack = [];
    }
    state.ws = ws;
    wsRevision += 1;
    cachedStats = null;
    ensureSelection();
    persistNow();
    setMessage(message, 'ok', false);
    notify(true);
  },

  async loadDemo({ recordUndo = true } = {}) {
    const response = await fetch('/data/demo.json');
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const ws = this.importJson(await response.text(), { recordUndo });
    this.setMessage(recordUndo ? '已加载 demo.json（Ctrl+Z 可撤销）' : '已加载 demo.json', 'ok');
    return ws;
  },

  exportObject() {
    return compactWorkspace(state.ws);
  },

  exportJson() {
    return JSON.stringify(compactWorkspace(state.ws), null, 2);
  },

  importJson(text, { recordUndo = true } = {}) {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.hooks)
      || (raw.fileType !== undefined && raw.fileType !== 'effect-workspace')) {
      throw new Error('不是合法的工程 JSON（缺少 hooks 数组）');
    }
    const base = createSeedWorkspace();
    const merged = normalizeWorkspace({
      version: 1,
      name: base.name,
      meta: base.meta,
      ...raw,
      hooks: raw.hooks || [],
      objects: Array.isArray(raw.objects) ? raw.objects : undefined,
      skills: raw.skills,
      buffs: raw.buffs,
      // 兼容旧工程：actions/values 并进 functions；旧的 ctxVars（公共池）直接丢弃
      actions: raw.actions,
      values: raw.values,
      functions: raw.functions,
      extendedFunctions: raw.extendedFunctions,
    });
    const keyIssues = workspaceKeyIssues(merged);
    if (keyIssues.length) {
      throw new Error(`配置中存在重复 key：\n${keyIssues.map((issue) => `• ${issue}`).join('\n')}`);
    }
    for (const { value, collection } of EFFECT_KINDS) {
      for (const effect of merged[collection]) {
        const issue = effectGroupIssue(effect, value);
        if (issue) throw new Error(`词条 ${effect.key}：${issue}`);
      }
    }
    this.replaceWorkspace(merged, { label: '导入工程', message: '工程导入成功', recordUndo });
    return merged;
  },

  resetToSeed() {
    this.replaceWorkspace(createSeedWorkspace(), { label: '清空工作区', message: '已清空工作区' });
  },

  stats() {
    if (!cachedStats || statsWorkspace !== state.ws) {
      cachedStats = workspaceStats(state.ws, statsCache);
      statsWorkspace = state.ws;
    }
    return cachedStats;
  },

  clearAll() {
    if (developerMode) return;
    clearTimeout(persistTimer);
    clearTimeout(uiPersistTimer);
    storage.removeItem(STORAGE_KEY);
    storage.removeItem(UI_STORAGE_KEY);
    if (hasIndexedDb()) void idbDelete(IDB_WORKSPACE_KEY).catch(() => {});
    recoveryError = '';
  },

  async restoreFromIndexedDb() {
    if (developerMode || restored || recoveryError || !hasIndexedDb()) return false;
    try {
      const saved = await idbGet(IDB_WORKSPACE_KEY);
      if (!saved || typeof saved !== 'object') return false;
      const ok = applyRestoredWorkspace(saved, null);
      if (ok) {
        restored = true;
        restoreEffectLibraryUi();
        ensureSelection();
        notify(true);
      }
      return ok;
    } catch (err) {
      recoveryError = err?.message || '无法从 IndexedDB 恢复本地工程';
      return false;
    }
  },

  /** 本次启动是否从本地存储恢复了上次的数据 */
  restoredFromStorage() {
    return restored;
  },
};

// 启动时恢复上次会话（node 环境下没有 localStorage，会退化为内存，无副作用）
restored = restore();
restoreEffectLibraryUi();
ensureSelection();

export default store;
