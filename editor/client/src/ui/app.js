/**
 * app.js —— 应用外壳：顶栏标签页、撤销重做、状态栏、视图路由
 */
import store from '../store.js';
import { createStaticStore } from '../static-store.js';
import { downloadText } from './download.js';
import { isModalOpen } from './modal.js';
import { saveReviewFilter } from './review-filter.js';
import * as defsView from './defs-view.js';
import * as extensionDefsView from './extension-defs-view.js';
import * as objectsView from './objects-view.js';
import * as staticConfigView from './static-config-view.js';
import * as ioView from './io-view.js';
import * as battleView from './battle-view.js';
import * as settingsView from './settings-view.js';

const staticStore = createStaticStore(undefined, { isDeveloperMode: store.isDeveloperMode });

const VIEWS = {
  defs: { label: 'DSL 定义', mod: defsView },
  effects: { label: '扩展定义', mod: extensionDefsView },
  objects: { label: '效果应用', mod: objectsView },
  static: { label: '静态配置', mod: staticConfigView },
  io: { label: '数据与导出', mod: ioView },
  battle: { label: '对战演练', mod: battleView },
  settings: { label: '网页设置（本地）', mod: settingsView },
};

const viewEl = document.getElementById('view');
const tabsEl = document.getElementById('tabs');
const statsEl = document.getElementById('status-stats');
const messageEl = document.getElementById('status-message');
const projectNameEl = document.getElementById('project-name');
const btnUndo = document.getElementById('btn-undo');
const btnRedo = document.getElementById('btn-redo');
const btnTheme = document.getElementById('btn-theme');
const btnDeveloperMode = document.getElementById('btn-developer-mode');

/* ---------------- 深浅色主题 ---------------- */

const THEME_KEY = 'seer2-effect-editor-theme';

function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (btnTheme) btnTheme.textContent = dark ? '浅色模式' : '深色模式';
  try {
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  } catch {
    /* 隐私模式下写不了，忽略 */
  }
}

try {
  // 支持 ?theme=dark / ?theme=light 强制主题（方便分享链接与截图）
  const forced = new URLSearchParams(window.location.search).get('theme');
  applyTheme(forced === 'dark' || forced === 'light' ? forced : localStorage.getItem(THEME_KEY) || 'light');
} catch {
  applyTheme('light');
}

btnTheme?.addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});

document.getElementById('btn-reset-ui')?.addEventListener('click', () => {
  saveReviewFilter('effects', false);
  store.resetEffectLibraryUi();
});

function updateDeveloperModeButton() {
  const enabled = store.isDeveloperMode();
  btnDeveloperMode.textContent = `开发模式：${enabled ? '开启' : '关闭'}`;
  btnDeveloperMode.classList.toggle('active', enabled);
}

updateDeveloperModeButton();
btnDeveloperMode?.addEventListener('click', () => {
  store.setDeveloperMode(!store.isDeveloperMode());
  window.location.reload();
});

let currentMounted = null;

async function reloadStaticDefault({ save = true } = {}) {
  const res = await fetch('/data/static-config.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  staticStore.importJson(await res.text(), { save });
}

const LIVE_CHANNEL_NAME = 'seer2-dsl-live-config';
const liveChannel = typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function'
  ? new window.BroadcastChannel(LIVE_CHANNEL_NAME)
  : null;
liveChannel?.unref?.();
let liveRevision = 0;
let lastBroadcastDslRev = -1;
let lastBroadcastStaticRev = -1;
let broadcastTimer = null;

function buildLiveSnapshot({ force = false } = {}) {
  const dslRev = store.revision();
  const staticRev = staticStore.revision();
  const changed = dslRev !== lastBroadcastDslRev || staticRev !== lastBroadcastStaticRev;
  if (!changed && !force) return null;
  if (changed) {
    liveRevision += 1;
    lastBroadcastDslRev = dslRev;
    lastBroadcastStaticRev = staticRev;
  }
  return {
    type: 'seer2-config-snapshot',
    revision: liveRevision,
    source: store.isDeveloperMode() ? 'editor-dev' : 'editor-live',
    timestamp: Date.now(),
    demoData: store.exportObject(),
    staticConfig: staticStore.getState(),
  };
}

function publishLiveConfig({ force = false, targetWindow = null } = {}) {
  const payload = buildLiveSnapshot({ force });
  if (!payload) return;
  try { liveChannel?.postMessage(payload); } catch { /* ignore */ }
  const win = targetWindow || battleView.getBattleIframeWindow();
  if (win) {
    try { win.postMessage(payload, window.location.origin); } catch { /* ignore */ }
  }
}

function scheduleLiveBroadcast() {
  if (!liveChannel && !battleView.getBattleIframeWindow()) return;
  if (broadcastTimer) clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    publishLiveConfig({ force: false });
  }, 150);
}

liveChannel?.addEventListener('message', (e) => {
  if (e.data?.type === 'seer2-request-config') {
    publishLiveConfig({ force: true });
  }
});

window.addEventListener('message', (e) => {
  if (e.origin !== window.location.origin) return;
  if (e.data?.type === 'seer2-request-config') {
    publishLiveConfig({ force: true, targetWindow: e.source });
  }
});

const ctx = {
  store,
  staticStore,
  reloadStaticDefault,
  publishLiveConfig,
  /** 强制重建当前视图（结构变化后由视图自己调用） */
  rerender: () => renderView(true),
  navigate: (view, patch = {}) => store.setUi({ view, ...patch }),
};

function renderTabs() {
  const { ui } = store.getState();
  for (const btn of tabsEl.querySelectorAll('.tab')) {
    const active = btn.dataset.view === ui.view
      && (!btn.dataset.kind || btn.dataset.kind === ui.objectKindFilter)
      && (!btn.dataset.staticKind || btn.dataset.staticKind === ui.staticKind)
      && (!btn.dataset.defTab || btn.dataset.defTab === ui.defTab)
      && (!btn.dataset.variableTab || btn.dataset.variableTab === ui.variableTab)
      && (!btn.dataset.enumTab || btn.dataset.enumTab === ui.enumTab)
      && (!btn.dataset.extensionTab || btn.dataset.extensionTab === ui.extensionTab)
      && (!btn.dataset.ioTab || btn.dataset.ioTab === ui.ioTab);
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
}

/** 每个子页分别记住左右面板的滚动位置，重建或切回来时还原。 */
const SCROLLABLE = '.panel-body, .ce-body';
const scrollByRoute = new Map();
function routeKey(ui) {
  const child = ui.view === 'defs'
    ? (ui.defTab === 'enums' ? `enums/${ui.enumTab}` : ui.defTab === 'variables' ? `variables/${ui.variableTab}` : ui.defTab)
    : ui.view === 'effects' ? ui.extensionTab
      : ui.view === 'objects' ? ui.objectKindFilter
        : ui.view === 'static' ? ui.staticKind
          : ui.view === 'io' ? ui.ioTab : '';
  return `${ui.view}/${child || ''}`;
}
function captureScroll() {
  return [...viewEl.querySelectorAll(SCROLLABLE)].map((el) => ({ top: el.scrollTop, left: el.scrollLeft }));
}
function restoreScroll(saved) {
  if (!saved) return;
  [...viewEl.querySelectorAll(SCROLLABLE)].forEach((el, i) => {
    if (!saved[i]) return;
    el.scrollTop = saved[i].top;
    el.scrollLeft = saved[i].left;
    el.dispatchEvent(new Event('virtual-list-refresh'));
  });
}

function renderView(force = false) {
  const { ui } = store.getState();
  const effect = VIEWS[ui.view] || VIEWS.defs;
  const route = routeKey(ui);
  if (currentMounted?.route === route && !force) {
    currentMounted.mod.update?.(ctx);
    return;
  }
  if (currentMounted) scrollByRoute.set(currentMounted.route, captureScroll());
  currentMounted?.mod.unmount?.();
  viewEl.innerHTML = '';
  currentMounted = { key: ui.view, route, mod: effect.mod };
  effect.mod.mount(viewEl, ctx);
  restoreScroll(scrollByRoute.get(route));
}

const ROUTE_CHILDREN = {
  defs: { field: 'defTab', values: ['hooks', 'functions', 'variables', 'enums'] },
  effects: { field: 'extensionTab', values: ['functions', 'effects'] },
  objects: { field: 'objectKindFilter', values: ['skill', 'buff', 'emblem', 'feature', 'transform', 'item', 'weather', 'pet', 'system'] },
  static: { field: 'staticKind', values: ['monsters', 'skills', 'buffs', 'characters', 'items', 'typeRates'] },
  io: { field: 'ioTab', values: ['schema', 'preview', 'transfer', 'static-schema', 'static-preview', 'static-transfer'] },
};

const HASH_BY_ROUTE = {
  'defs/hooks': 'hooks', 'defs/functions': 'functions', 'defs/variables': 'variables',
  'effects/functions': 'extended-functions', 'effects/effects': 'effects',
  'objects/skill': 'skills', 'objects/buff': 'buffs',
  'objects/emblem': 'emblems', 'objects/feature': 'features', 'objects/transform': 'transforms', 'objects/item': 'items', 'objects/weather': 'weathers', 'objects/pet': 'pets',
  'objects/system': 'system-effects',
  'static/monsters': 'static-monsters', 'static/skills': 'static-skills', 'static/buffs': 'static-buffs',
  'static/characters': 'static-characters', 'static/items': 'static-items', 'static/typeRates': 'static-type-rates',
  'io/schema': 'schema', 'io/preview': 'preview', 'io/transfer': 'transfer',
  'io/static-schema': 'static-schema', 'io/static-preview': 'static-preview', 'io/static-transfer': 'static-transfer',
};

const ROUTE_ALIASES = {
  hook: ['defs', 'hooks'], hooks: ['defs', 'hooks'],
  function: ['defs', 'functions'], functions: ['defs', 'functions'],
  variable: ['defs', 'variables'], variables: ['defs', 'variables'],
  'battle-variables': ['defs', 'variables', { variableTab: 'battle' }],
  'config-variables': ['defs', 'variables', { variableTab: 'config' }],
  enums: ['defs', 'enums'],
  'builtin-function': ['defs', 'variables', { variableTab: 'builtin' }], 'builtin-functions': ['defs', 'variables', { variableTab: 'builtin' }],
  'defs/builtin-functions': ['defs', 'variables', { variableTab: 'builtin' }],
  'extended-function': ['effects', 'functions'], 'extended-functions': ['effects', 'functions'],
  effect: ['effects', 'effects'], effects: ['effects', 'effects'], entries: ['effects', 'effects'],
  'skill-effects': ['effects', 'effects', { effectKindFilter: 'skill' }],
  'buff-effects': ['effects', 'effects', { effectKindFilter: 'buff' }],
  'emblem-effects': ['effects', 'effects', { effectKindFilter: 'emblem' }],
  'feature-effects': ['effects', 'effects', { effectKindFilter: 'feature' }],
  'transform-effects': ['effects', 'effects', { effectKindFilter: 'transform' }],
  'item-effects': ['effects', 'effects', { effectKindFilter: 'item' }],
  'weather-effects': ['effects', 'effects', { effectKindFilter: 'weather' }],
  'general-skill-effects': ['effects', 'effects', { effectKindFilter: 'skill' }],
  'special-skill-effects': ['effects', 'effects', { effectKindFilter: 'skill' }],
  'pet-types': ['defs', 'enums', { enumTab: 'pet-types' }], 'pet-genders': ['defs', 'enums', { enumTab: 'pet-genders' }], 'pet-characters': ['defs', 'enums', { enumTab: 'pet-characters' }],
  'skill-categories': ['defs', 'enums', { enumTab: 'skill-categories' }],
  'hurt-categories': ['defs', 'enums', { enumTab: 'hurt-categories' }],
  skill: ['objects', 'skill'], skills: ['objects', 'skill'],
  buff: ['objects', 'buff'], buffs: ['objects', 'buff'],
  emblem: ['objects', 'emblem'], emblems: ['objects', 'emblem'],
  feature: ['objects', 'feature'], features: ['objects', 'feature'],
  transform: ['objects', 'transform'], transforms: ['objects', 'transform'],
  item: ['objects', 'item'], items: ['objects', 'item'],
  weather: ['objects', 'weather'], weathers: ['objects', 'weather'],
  pet: ['objects', 'pet'], pets: ['objects', 'pet'],
  'system-effect': ['objects', 'system'], 'system-effects': ['objects', 'system'],
  'static-monsters': ['static', 'monsters'], 'static-skills': ['static', 'skills'],
  'static-buffs': ['static', 'buffs'], 'static-characters': ['static', 'characters'],
  'static-items': ['static', 'items'], 'static-type-rates': ['static', 'typeRates'],
  schema: ['io', 'schema'], preview: ['io', 'preview'], transfer: ['io', 'transfer'],
  'static-schema': ['io', 'static-schema'], 'static-preview': ['io', 'static-preview'], 'static-transfer': ['io', 'static-transfer'],
};

/** 地址栏用扁平 hash 精确指向当前子页，旧层级 hash 仍可打开。 */
function syncHashFromState() {
  const ui = store.getState().ui;
  if (ui.view === 'settings' || ui.view === 'battle') {
    const targetHash = `#${ui.view}`;
    if (window.location.hash !== targetHash) window.history.replaceState(null, '', targetHash);
    return;
  }
  const view = ROUTE_CHILDREN[ui.view] ? ui.view : 'defs';
  const { field, values } = ROUTE_CHILDREN[view];
  const child = values.includes(ui[field]) ? ui[field] : values[0];
  const hash = view === 'defs' && child === 'enums' ? ui.enumTab
    : view === 'defs' && child === 'variables'
      ? (ui.variableTab === 'config' ? 'config-variables' : ui.variableTab === 'builtin' ? 'builtin-functions' : 'variables')
      : HASH_BY_ROUTE[`${view}/${child}`];
  if (window.location.hash.replace(/^#/, '') !== hash) {
    window.history.replaceState(null, '', `#${hash}`);
  }
}

function applyHashToState() {
  const raw = decodeURIComponent((window.location.hash || '').replace(/^#/, '')).toLowerCase();
  if (raw === 'settings' || raw === 'battle') {
    if (store.getState().ui.view !== raw) store.setUi({ view: raw });
    return;
  }
  const legacyChild = raw.match(/^effects\/(pet-types|pet-genders|pet-characters|hurt-categories|general-skill-effects|special-skill-effects|buff-effects|weather-effects)$/)?.[1];
  const alias = ROUTE_ALIASES[raw] || (legacyChild ? ROUTE_ALIASES[legacyChild] : null);
  const [view, child, filters] = alias || raw.split('/');
  const route = ROUTE_CHILDREN[view];
  if (!route || (child && !route.values.includes(child))) return;
  const patch = { view, ...(child ? { [route.field]: child } : {}), ...filters };
  const ui = store.getState().ui;
  if (Object.entries(patch).some(([field, value]) => ui[field] !== value)) store.setUi(patch);
  else syncHashFromState();
}

function updateStatus() {
  const stats = store.stats();
  statsEl.textContent =
    `事件 ${stats.hooks} · 函数 ${stats.functions} · 扩展函数 ${stats.extendedFunctions} · ` +
    `词条 ${stats.effects}（技能 ${stats.skillEffects} / 印记 ${stats.buffEffects} / 纹章 ${stats.emblemEffects} / 特性 ${stats.featureEffects} / 变身 ${stats.transformEffects} / 道具 ${stats.itemEffects} / 天气 ${stats.weatherEffects}，代码块 ${stats.blocks}） · 技能/印记 ${stats.objects}（技能 ${stats.skills} / 印记 ${stats.buffs}） · ` +
    `词条实例 ${stats.instances} · 自定义效果 ${stats.customEffects} · 问题：${stats.errors} 错误 / ${stats.warnings} 警告`;
  const { ui, ws } = store.getState();
  projectNameEl.textContent = ws.name || '未命名工程';
  messageEl.textContent = store.recoveryError
    ? `本地工程恢复失败（${store.recoveryError}），原数据已保留。当前仅在内存中编辑，请导出备份。${ui.message || ''}`
    : ui.message || '';
  messageEl.className = `status-message ${store.recoveryError ? 'error' : ui.messageKind || ''}`;
  btnUndo.disabled = !store.canUndo();
  btnRedo.disabled = !store.canRedo();
}

store.subscribe(({ structural }) => {
  if (structural) {
    renderTabs();
    syncHashFromState();
    renderView(true);
  }
  updateStatus();
  scheduleLiveBroadcast();
});

staticStore.subscribe(() => {
  const { ui } = store.getState();
  if (ui.view === 'static' || (ui.view === 'io' && String(ui.ioTab).startsWith('static-'))) {
    renderView(true);
  }
  scheduleLiveBroadcast();
});

window.addEventListener('hashchange', applyHashToState);

tabsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  store.setUi({ view: btn.dataset.view,
    ...(btn.dataset.kind ? { objectKindFilter: btn.dataset.kind } : {}),
    ...(btn.dataset.staticKind ? { staticKind: btn.dataset.staticKind } : {}),
    ...(btn.dataset.defTab ? { defTab: btn.dataset.defTab } : {}),
    ...(btn.dataset.variableTab ? { variableTab: btn.dataset.variableTab } : {}),
    ...(btn.dataset.enumTab ? { enumTab: btn.dataset.enumTab } : {}),
    ...(btn.dataset.extensionTab ? { extensionTab: btn.dataset.extensionTab } : {}),
    ...(btn.dataset.ioTab ? { ioTab: btn.dataset.ioTab } : {}),
  });
});

btnUndo.addEventListener('click', () => store.undo());
btnRedo.addEventListener('click', () => store.redo());

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || isModalOpen()) return;
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const key = e.key.toLowerCase();
  if (key === 'z') {
    e.preventDefault();
    if (e.shiftKey) store.redo();
    else store.undo();
  } else if (key === 'y') {
    e.preventDefault();
    store.redo();
  } else if (key === 's') {
    e.preventDefault();
    downloadText('seer2-effect-editor.json', store.exportJson());
    store.setMessage('已导出工程 JSON（seer2-effect-editor.json）', 'ok');
  }
});

// 代码编辑器里的 Ctrl+Z 交给全局撤销
document.addEventListener('editor-undo', (e) => {
  if (isModalOpen()) return;
  if (e.detail?.shift) store.redo();
  else store.undo();
});

async function bootstrapStaticConfig() {
  if (await staticStore.loadFromIndexedDb()) return;
  if (staticStore.loadFromLocalStorage()) return;
  try {
    await reloadStaticDefault({ save: false });
  } catch { /* fallback to empty static config if offline */ }
}

async function bootstrap() {
  applyHashToState();
  syncHashFromState();
  renderTabs();
  renderView(true);
  updateStatus();
  void bootstrapStaticConfig();

  if (store.restoredFromStorage() || await store.restoreFromIndexedDb()) {
    if (store.ws.name === 'demo') {
      store.patch((ws) => { ws.name = 'demo.json'; });
    }
    store.setMessage('已恢复上次编辑的数据（本地存储）', 'ok');
    return;
  }
  try {
    // Startup data is the history baseline, not a user action to undo.
    await store.loadDemo({ recordUndo: false });
    if (store.isDeveloperMode()) {
      store.setMessage('开发模式已开启：正在使用 demo.json，所有修改仅保存在内存中，刷新后恢复文件内容', 'warn');
      return;
    }
  } catch (err) {
    store.setMessage('加载 demo.json 失败：' + err.message + '。可在导入导出中导入工程 JSON。', 'error');
  }
}

bootstrap();
