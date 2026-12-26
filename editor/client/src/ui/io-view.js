/**
 * io-view.js —— 导入导出 / 统计 / JSON 配置
 */
import { h, field, button, textInput } from './dom.js';
import { downloadText } from './download.js';
import { highlightedTs } from './ts-highlight.js';
import { createVirtualList } from './virtual-list.js';
import { STATIC_CONFIG_SCHEMA_TS } from '../static-store.js';
import { PARAM_TYPES, effectGroups } from '../model.js';

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

function highlightedJsonLine(value) {
  const source = typeof value === 'string' ? value : JSON.stringify(value);
  const tokenPattern = /"(?:\\.|[^"\\])*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g;
  const parts = [];
  let cursor = 0;
  let match;
  while ((match = tokenPattern.exec(source))) {
    if (match.index > cursor) parts.push(h('span', { class: 'json-inline-text', text: source.slice(cursor, match.index) }));
    const token = match[0];
    let cls = 'json-brace';
    if (token.charCodeAt(0) === 34) {
      let next = tokenPattern.lastIndex;
      while (next < source.length && source.charCodeAt(next) <= 32) next++;
      cls = source.charCodeAt(next) === 58 ? 'json-key' : 'json-string';
    } else if (token === 'true' || token === 'false') cls = 'json-boolean';
    else if (token === 'null') cls = 'json-null';
    else if (/^-?\d/.test(token)) cls = 'json-number';
    parts.push(h('span', { class: cls, text: token }));
    cursor = tokenPattern.lastIndex;
  }
  if (cursor < source.length) parts.push(h('span', { class: 'json-inline-text', text: source.slice(cursor) }));
  return parts;
}

const enumUnion = options => options.map(({ value }) => `'${value}'`).join(' | ');
const TS_SCHEMA = `export type ParamType = ${enumUnion(PARAM_TYPES)};
export interface Param {
  key: string;
  type: ParamType;
  options: string[];
}
export interface Hook {
  key: string;
  params: (Param & { required?: boolean; defaultValue?: string })[];
  reviewed?: boolean;
}
export interface Function {
  key: string;
  params: Param[];
  allowed?: string[];
  blocked?: string[];
  reviewed?: boolean;
}
export interface ExtendedFunction extends Function {
  implementation: string; // 函数实现代码
}
export interface Block {
  hook: string;
  args: Record<string, string>;
  code: string;
}
export type BuffEffectGroup = ${enumUnion(effectGroups('buff'))};
export type SkillEffectGroup = ${enumUnion(effectGroups('skill'))};
export type EmblemEffectGroup = ${enumUnion(effectGroups('emblem'))};
export type FeatureEffectGroup = ${enumUnion(effectGroups('feature'))};
export type WeatherEffectGroup = ${enumUnion(effectGroups('weather'))};
export interface Effect {
  key: string;
  name: string; // 效果描述
  conditions?: string[]; // 条件描述列表，省略表示无条件；执行逻辑由 blocks 决定
  values?: Partial<Record<'N' | 'M' | 'L' | 'K' | 'J', string>>; // 动作槽位的取值说明，仅拼合描述；不参与执行或新增参数
  group?: SkillEffectGroup | BuffEffectGroup | EmblemEffectGroup | FeatureEffectGroup | WeatherEffectGroup;
  readonly stability?: 'stable'; // Missing means unstable.
  params: Param[];
  blocks: Block[];
  reviewed?: boolean;
}
export interface Instance {
  effect: string;
  args: Record<string, string>;
}
export type EffectItem = Instance | Block;
export interface Skill {
  key: string;
  name: string;
  flavor?: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface Buff {
  key: string;
  name: string;
  flavor?: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface Emblem {
  key: string;
  name: string;
  flavor?: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface Feature {
  key: string;
  name: string;
  flavor?: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface Item {
  key: string;
  name: string;
  flavor?: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface Weather {
  key: string;
  name: string;
  flavor?: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface Monster {
  id: number;
  numbersId: number;
  emblemId: number;
  emblem2Id?: number;
  defName: string;
  featureId: number;
  transformId?: number;
  features: string;
  moveIds: number[];
}
export interface Transform {
  key: string;
  name: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface SystemEffect {
  key: string;
  name: string;
  tips: string;
  effects: EffectItem[];
  reviewed?: boolean;
}
export interface Workspace {
  fileType: 'effect-workspace';
  version: number;
  name: string;
  hooks: Hook[];
  functions: Function[];
  extendedFunctions: ExtendedFunction[];
  skillEffects: Effect[];
  buffEffects: Effect[];
  emblemEffects: Effect[];
  featureEffects: Effect[];
  transformEffects: Effect[];
  itemEffects: Effect[];
  weatherEffects: Effect[];
  skills: Skill[];
  buffs: Buff[];
  emblems: Emblem[];
  features: Feature[];
  transforms: Transform[];
  items: Item[];
  weathers: Weather[];
  monsters: Monster[];
  systemEffects: SystemEffect[];
}`;
function buildPreviewSections(data) {
  const sections = [];
  const topEntries = Object.entries(data || {});
  for (const [key, value] of topEntries) {
    if (Array.isArray(value)) {
      sections.push({
        key,
        kind: 'array',
        items: value.map((item) => ({ value: item, text: null })),
      });
    } else if (value !== null && typeof value === 'object') {
      sections.push({
        key,
        kind: 'object',
        items: Object.entries(value).map(([k, v]) => ({ key: k, value: v, text: null })),
      });
    } else {
      sections.push({ key, kind: 'primitive', value });
    }
  }
  return sections;
}

function flattenPreviewRows(sections, collapsed, query = '') {
  const q = query.trim().toLowerCase();
  const rows = [{ kind: 'brace', depth: 0, text: '{' }];
  for (const sec of sections) {
    if (sec.kind === 'primitive') {
      if (!q || sec.key.toLowerCase().includes(q) || String(sec.value).toLowerCase().includes(q)) {
        rows.push({ kind: 'primitive', depth: 1, key: sec.key, value: sec.value });
      }
      continue;
    }
    const isCollapsed = !q && collapsed.has(sec.key);
    const open = sec.kind === 'array' ? '[' : '{';
    const close = sec.kind === 'array' ? ']' : '}';
    if (isCollapsed) {
      rows.push({ kind: 'section-open', depth: 1, key: sec.key, sectionKey: sec.key, open, close, count: sec.items.length, collapsed: true });
      continue;
    }
    let matched = sec.items;
    if (q) {
      const keyHit = sec.key.toLowerCase().includes(q);
      if (!keyHit) {
        matched = sec.items.filter((entry) => {
          if (entry.text === null) entry.text = JSON.stringify(entry.value).toLowerCase();
          return (entry.key && entry.key.toLowerCase().includes(q)) || entry.text.includes(q);
        });
      }
      if (!matched.length && !keyHit) continue;
    }
    rows.push({ kind: 'section-open', depth: 1, key: sec.key, sectionKey: sec.key, open, close, count: matched.length, total: sec.items.length, collapsed: false });
    for (const entry of matched) {
      if (sec.kind === 'array' && entry.value !== null && typeof entry.value === 'object') {
        rows.push({ kind: 'inline', depth: 2, entry });
      } else {
        rows.push({ kind: 'primitive', depth: 2, key: entry.key || '', value: entry.value });
      }
    }
    rows.push({ kind: 'brace', depth: 1, text: close });
  }
  rows.push({ kind: 'brace', depth: 0, text: '}' });
  return rows;
}

function renderJsonPreview(container, { title, subtitle, data }) {
  const sections = buildPreviewSections(data);
  const collapsibleKeys = sections.filter((s) => s.kind !== 'primitive').map((s) => s.key);
  const collapsed = new Set();
  let query = '';
  let timer = null;

  const countBadge = h('span', { class: 'faint' });
  const searchInput = h('input', {
    class: 'input input-sm',
    type: 'search',
    placeholder: '筛选关键字…',
    style: { width: '200px' },
  });
  const preview = h('div', { class: 'config-preview json-tree json-preview-virtual' });
  const host = h('div', { class: 'json-node' });
  preview.append(host);

  let virtual;
  function refresh({ resetScroll = false } = {}) {
    const rows = flattenPreviewRows(sections, collapsed, query);
    countBadge.textContent = `${subtitle} · 共 ${rows.length} 行`;
    virtual.setItems(rows, { resetScroll });
  }

  function renderRow(row) {
    const indent = `${row.depth * 18}px`;
    if (row.kind === 'brace') {
      return h('div', { class: 'json-line json-brace', style: { paddingLeft: indent }, text: row.text });
    }
    if (row.kind === 'primitive') {
      const type = row.value === null ? 'null' : typeof row.value;
      const keyEl = row.key ? h('span', { class: 'json-key', text: JSON.stringify(row.key) + ': ' }) : null;
      return h('div', { class: 'json-line', style: { paddingLeft: indent } }, [
        keyEl,
        h('span', { class: `json-${type}`, text: JSON.stringify(row.value) }),
      ]);
    }
    if (row.kind === 'section-open') {
      const toggle = h('button', {
        type: 'button',
        class: 'json-toggle',
        text: row.collapsed ? '▸' : '▾',
        title: row.collapsed ? '展开' : '折叠',
        onclick: () => {
          if (collapsed.has(row.sectionKey)) collapsed.delete(row.sectionKey);
          else collapsed.add(row.sectionKey);
          refresh();
        },
      });
      const hint = row.collapsed
        ? h('span', { class: 'json-collapsed-hint', text: ` … ${row.count} 项 ${row.close}` })
        : h('span', { class: 'json-collapsed-hint', text: ` // ${row.count} 项` });
      return h('div', { class: 'json-line json-section-line', style: { paddingLeft: indent } }, [
        toggle,
        h('span', { class: 'json-key', text: JSON.stringify(row.key) + ': ' }),
        h('span', { class: 'json-brace', text: row.open }),
        hint,
      ]);
    }
    // inline object row — stringify & highlight lazily ONLY for rows in viewport
    const raw = row.entry.raw ?? (row.entry.raw = JSON.stringify(row.entry.value));
    return h('div', { class: 'json-line json-inline', style: { paddingLeft: indent } }, highlightedJsonLine(raw));
  }

  virtual = createVirtualList(host, {
    scroller: preview,
    renderRow,
    height: () => 22,
    overscan: 12,
  });

  searchInput.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      query = searchInput.value;
      refresh({ resetScroll: true });
    }, 120);
  });

  container.append(h('div', { class: 'panel-body' }, [
    h('div', { class: 'stack', style: { maxWidth: '1100px' } }, [
      h('div', { class: 'card' }, [
        h('div', { class: 'card-head' }, [
          h('h3', { text: title }),
          countBadge,
          h('span', { class: 'grow' }),
          searchInput,
          button('全部折叠', () => {
            for (const k of collapsibleKeys) collapsed.add(k);
            refresh({ resetScroll: true });
          }, { size: 'sm' }),
          button('全部展开', () => {
            collapsed.clear();
            refresh({ resetScroll: true });
          }, { size: 'sm' }),
        ]),
        h('div', { class: 'card-body' }, [preview]),
      ]),
    ]),
  ]));

  refresh({ resetScroll: true });
  return () => { clearTimeout(timer); virtual.dispose(); };
}

let activePreviewCleanup = null;

export function unmount() {
  activePreviewCleanup?.();
  activePreviewCleanup = null;
}

export function mount(container, ctx) {
  unmount();
  const { store, staticStore, reloadStaticDefault } = ctx;
  const stats = store.stats();

  if (store.ui.ioTab === 'static-schema') {
    container.append(h('div', { class: 'panel-body' }, [
      h('div', { class: 'stack', style: { maxWidth: '1100px' } }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '静态配置数据结构' }),
            h('span', { class: 'faint', text: 'static-config.json 对应的 TypeScript 定义（独立于 DSL 配置）' }),
          ]),
          h('div', { class: 'card-body' }, [h('div', { class: 'json-tree ts-schema' }, highlightedTs(STATIC_CONFIG_SCHEMA_TS))]),
        ]),
      ]),
    ]));
    return;
  }

  if (store.ui.ioTab === 'static-preview') {
    const data = staticStore.getState();
    activePreviewCleanup = renderJsonPreview(container, {
      title: '静态配置数据预览',
      subtitle: 'static-config.json 高亮预览',
      data,
    });
    return;
  }

  if (store.ui.ioTab === 'static-transfer') {
    const s = staticStore.stats();
    const statBox = h(
      'div',
      { class: 'stat-grid' },
      [
        ['精灵形态', s.monsters],
        ['技能数值', s.skills],
        ['印记属性', s.buffs],
        ['性格', s.characters],
        ['道具', s.items],
        ['属性克制', s.typeRates],
      ].map(([t, n]) => h('div', { class: 'stat' }, [h('div', { class: 'n', text: String(n) }), h('div', { class: 't', text: t })])),
    );
    const staticJsonArea = h('textarea', { class: 'textarea', rows: 8, placeholder: '粘贴 static-config.json 后导入' });
    const staticJsonInput = h('input', { type: 'file', accept: '.json,application/json', class: 'input' });
    staticJsonInput.addEventListener('change', async () => {
      const file = staticJsonInput.files?.[0];
      if (!file) return;
      try {
        staticStore.importJson(await readFile(file));
        store.setMessage('已导入静态配置 JSON', 'ok');
      } catch (err) {
        store.setMessage('静态配置导入失败：' + err.message, 'error');
      }
    });

    container.append(h('div', { class: 'panel-body' }, [
      h('div', { class: 'stack', style: { maxWidth: '900px' } }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '静态配置概览' }),
            h('span', { class: 'faint', text: '与 DSL 配置完全独立，单独导入导出' }),
          ]),
          h('div', { class: 'card-body' }, [statBox]),
        ]),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '静态配置 JSON（static-config.json）' }),
            h('span', { class: 'grow' }),
            button('下载 static-config.json', () => downloadText('static-config.json', staticStore.exportJson()), { size: 'sm' }),
            button('复制到剪贴板', async () => {
              try {
                await navigator.clipboard.writeText(staticStore.exportJson());
                store.setMessage('已复制静态配置 JSON 到剪贴板', 'ok');
              } catch {
                staticJsonArea.value = staticStore.exportJson();
                store.setMessage('剪贴板不可用，已把静态配置 JSON 填到下面的文本框', 'warn');
              }
            }, { size: 'sm' }),
          ]),
          h('div', { class: 'card-body' }, [
            staticJsonInput,
            h('div', { style: { height: '8px' } }),
            staticJsonArea,
            h('div', { class: 'row', style: { marginTop: '8px' } }, [
              button('导入静态配置 JSON', () => {
                const text = staticJsonArea.value.trim();
                if (!text) {
                  store.setMessage('请先粘贴或选择 static-config.json', 'warn');
                  return;
                }
                try {
                  staticStore.importJson(text);
                  staticJsonArea.value = '';
                  store.setMessage('已导入静态配置 JSON', 'ok');
                } catch (err) {
                  store.setMessage('静态配置导入失败：' + err.message, 'error');
                }
              }, { variant: 'primary', size: 'sm' }),
            ]),
          ]),
        ]),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [h('h3', { text: '重置静态配置' })]),
          h('div', { class: 'card-body' }, [
            h('div', { class: 'row wrap' }, [
              button('加载默认 static-config.json', async () => {
                if (!window.confirm('重新加载默认 static-config.json 并覆盖当前静态配置？')) return;
                try {
                  await reloadStaticDefault?.();
                  store.setMessage('已加载默认 static-config.json', 'ok');
                } catch (err) {
                  store.setMessage('加载 static-config.json 失败：' + err.message, 'error');
                }
              }, { size: 'sm' }),
              button('清空静态配置本机存储', async () => {
                if (store.isDeveloperMode()) return store.setMessage('开发模式不修改本机存储', 'warn');
                if (!window.confirm('将删除静态配置的本机存储并恢复默认，确定？')) return;
                try {
                  await reloadStaticDefault?.({ save: false });
                  staticStore.clearLocalStorage();
                  store.setMessage('已清空静态配置本机存储', 'ok');
                } catch (err) {
                  store.setMessage('恢复默认静态配置失败：' + err.message, 'error');
                }
              }, { size: 'sm', variant: 'danger' }),
            ]),
          ]),
        ]),
      ]),
    ]));
    return;
  }

  if (store.ui.ioTab === 'schema') {
    container.append(h('div', { class: 'panel-body' }, [
      h('div', { class: 'stack', style: { maxWidth: '1100px' } }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [h('h3', { text: '数据结构' }), h('span', { class: 'faint', text: '配置对应的 TypeScript 定义' })]),
          h('div', { class: 'card-body' }, [h('div', { class: 'json-tree ts-schema' }, highlightedTs(TS_SCHEMA))]),
        ]),
      ]),
    ]));
    return;
  }

  if (store.ui.ioTab === 'preview') {
    const data = store.exportObject();
    activePreviewCleanup = renderJsonPreview(container, {
      title: '数据预览',
      subtitle: 'JSON 高亮预览',
      data,
    });
    return;
  }

  const statBox = h(
    'div',
    { class: 'stat-grid' },
    [
      ['事件', stats.hooks],
      ['函数', stats.functions],
      ['扩展函数', stats.extendedFunctions],
      ['技能词条', stats.skillEffects],
      ['印记词条', stats.buffEffects],
      ['纹章词条', stats.emblemEffects],
      ['特性词条', stats.featureEffects],
      ['变身词条', stats.transformEffects],
      ['道具词条', stats.itemEffects],
      ['天气词条', stats.weatherEffects],
      ['代码块', stats.blocks],
      ['技能', stats.skills],
      ['印记', stats.buffs],
      ['词条引用', stats.instances],
      ['自定义效果', stats.customEffects],
      ['错误', stats.errors],
      ['警告', stats.warnings],
    ].map(([t, n]) => h('div', { class: 'stat' }, [h('div', { class: 'n', text: String(n) }), h('div', { class: 't', text: t })])),
  );

  const projectInput = textInput(store.ws.name || '', (v) => store.patch((ws) => { ws.name = v; }), { placeholder: '工程名称' });

  const jsonArea = h('textarea', { class: 'textarea', rows: 8, placeholder: '粘贴工程 JSON 后导入' });
  const jsonInput = h('input', { type: 'file', accept: '.json,application/json', class: 'input' });
  jsonInput.addEventListener('change', async () => {
    const file = jsonInput.files?.[0];
    if (!file) return;
    try {
      store.importJson(await readFile(file));
    } catch (err) {
      store.setMessage('导入失败：' + err.message, 'error');
    }
  });

  container.append(
    h('div', { class: 'panel-body' }, [
      h('div', { class: 'stack', style: { maxWidth: '900px' } }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [h('h3', { text: '工程' })]),
          h('div', { class: 'card-body' }, [
            field('工程名称', projectInput),
            statBox,
          ]),
        ]),

        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '工程 JSON' }),
            h('span', { class: 'grow' }),
            button('下载 JSON', () => downloadText('seer2-effect-editor.json', store.exportJson()), { size: 'sm' }),
            button('复制到剪贴板', async () => {
              try {
                await navigator.clipboard.writeText(store.exportJson());
                store.setMessage('已复制工程 JSON 到剪贴板', 'ok');
              } catch {
                jsonArea.value = store.exportJson();
                store.setMessage('剪贴板不可用，已把 JSON 填到下面的文本框', 'warn');
              }
            }, { size: 'sm' }),
          ]),
          h('div', { class: 'card-body' }, [
            jsonInput,
            h('div', { style: { height: '8px' } }),
            jsonArea,
            h('div', { class: 'row', style: { marginTop: '8px' } }, [
              button('导入 JSON', () => {
                const text = jsonArea.value.trim();
                if (!text) {
                  store.setMessage('请先粘贴或选择工程 JSON', 'warn');
                  return;
                }
                try {
                  store.importJson(text);
                  jsonArea.value = '';
                } catch (err) {
      store.setMessage('导入失败：' + err.message, 'error');
                }
              }, { variant: 'primary', size: 'sm' }),
            ]),
          ]),
        ]),

        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [h('h3', { text: '危险操作' })]),
          h('div', { class: 'card-body' }, [
            h('div', { class: 'row wrap' }, [
              button('加载 demo.json', async () => {
                if (!window.confirm('继续加载 demo.json 并覆盖当前工程？')) return;
                try { await store.loadDemo(); }
                catch (err) { store.setMessage('加载 demo.json 失败：' + err.message, 'error'); }
              }, { size: 'sm' }),
              button('清空本机存储并重载', () => {
                if (!window.confirm('将删除本机存储并重载页面，确定？')) return;
                store.clearAll();
                location.reload();
              }, { size: 'sm', variant: 'danger' }),
            ]),
          ]),
        ]),
      ]),
    ]),
  );
}

export default { mount, unmount };
