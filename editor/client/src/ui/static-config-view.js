/**
 * static-config-view.js —— 静态配置（static-config.json）表单编辑器
 *
 * 与 DSL 效果配置（demo.json）完全解耦，直接编辑并持久化到独立的 staticStore。
 */
import { h, field, button, textInput, integerInput, empty, matchesSearch } from './dom.js';
import { createVirtualList } from './virtual-list.js';
import { PET_TYPES } from '../pet-constants.js';
import { SKILL_CATEGORIES } from '../skill-constants.js';
import { STATIC_COLLECTIONS, nextStaticId } from '../static-store.js';

const petTypeOptions = PET_TYPES.map((t) => ({
  value: Number(t.key.replace(/^petType:/, '')),
  label: `${t.key.replace(/^petType:/, '')} · ${t.name}`,
}));

const skillCategoryOptions = SKILL_CATEGORIES.map((c) => ({
  value: Number(c.key.replace(/^skillCategory:/, '')),
  label: `${c.key.replace(/^skillCategory:/, '')} · ${c.name}`,
}));

const petTypeName = (id) => {
  if (!id) return '无';
  return PET_TYPES.find((t) => Number(t.key.replace(/^petType:/, '')) === Number(id))?.name || String(id);
};

const skillCategoryName = (id) =>
  SKILL_CATEGORIES.find((c) => Number(c.key.replace(/^skillCategory:/, '')) === Number(id))?.name || String(id);

function selectInput(options, current, onChange) {
  const el = h('select', { class: 'input' }, options.map((opt) =>
    h('option', { value: String(opt.value), text: opt.label, selected: String(opt.value) === String(current) })));
  el.addEventListener('change', () => onChange(Number(el.value)));
  return el;
}

const mergeOpOptions = [
  { value: 'set', label: 'set · 覆盖' },
  { value: 'add', label: 'add · 叠加' },
  { value: 'nlt', label: 'nlt · 取较大' },
];

function selectStrInput(options, current, onChange) {
  const el = h('select', { class: 'input' }, options.map((opt) =>
    h('option', { value: opt.value, text: opt.label, selected: String(opt.value) === String(current) })));
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

function itemKey(kind, item) {
  return kind === 'typeRates' ? `${item.atkType}:${item.defType}` : String(item.id);
}

function itemLabel(kind, item) {
  if (kind === 'typeRates') return `${petTypeName(item.atkType)} → ${petTypeName(item.defType)}`;
  return item.name || `${kind}:${item.id}`;
}

function itemSub(kind, item) {
  if (kind === 'typeRates') return `${item.rate}%`;
  if (kind === 'skills') return `ID ${item.id} · ${skillCategoryName(item.category)} · ${petTypeName(item.type1)} · 威力${item.power}`;
  if (kind === 'monsters') return `ID ${item.id} · ${petTypeName(item.type1)}${item.type2 ? '/' + petTypeName(item.type2) : ''} · HP ${item.hp}`;
  if (kind === 'buffs') return `ID ${item.id} · 回合${item.defaultRound}(${item.roundMerge}) · 数量上限${item.maxCount || '不限'}${item.maxPoint ? ` · 点数上限${item.maxPoint}` : ''}`;
  if (kind === 'characters') return `ID ${item.id} · 攻${item.atk} 防${item.def} 特攻${item.spk} 特防${item.spf} 速${item.spd}`;
  return `ID ${item.id}`;
}

function createDefaultItem(kind, list) {
  if (kind === 'monsters') {
    return { id: nextStaticId(list, 1), name: '新精灵', type1: 1, type2: 0, hp: 100, atk: 100, def: 100, spk: 100, spf: 100, spd: 100, height: 50, weight: 20, moveIds: [] };
  }
  if (kind === 'skills') {
    return { id: nextStaticId(list, 10001), name: '新技能', category: 1, type1: 1, power: 60, anger: 10, combo: 1, accuracy: 100, critical: 5, priority: 0 };
  }
  if (kind === 'buffs') {
    return { id: nextStaticId(list, 3000), name: '新印记', elapse: 1, sticky: 0, defaultRound: 3, maxCount: 0, maxPoint: 0, roundMerge: 'set', countMerge: 'add', pointMerge: 'add', valueMerge: 'set' };
  }
  if (kind === 'characters') {
    return { id: nextStaticId(list, 1), name: '新性格', hp: 100, atk: 100, def: 100, spk: 100, spf: 100, spd: 100 };
  }
  if (kind === 'items') {
    return { id: nextStaticId(list, 700001), name: '新道具' };
  }
  // typeRates: pick first unused pair
  const used = new Set((list || []).map((r) => `${r.atkType}:${r.defType}`));
  for (const a of petTypeOptions) {
    for (const d of petTypeOptions) {
      if (!used.has(`${a.value}:${d.value}`)) return { atkType: a.value, defType: d.value, rate: 200 };
    }
  }
  return { atkType: 1, defType: 1, rate: 100 };
}

function buildForm(kind, draft) {
  const grid = h('div', { class: 'grid-2' });
  const num = (key, opts = {}) => integerInput(draft[key], (v) => { draft[key] = v === '' ? 0 : Number(v); }, opts);
  const boolSelect = (key) => selectInput([{ value: 0, label: '0 · 否' }, { value: 1, label: '1 · 是' }], draft[key], (v) => { draft[key] = v; });

  if (kind === 'monsters') {
    grid.append(
      field('形态 ID', num('id')),
      field('精灵名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('主属性 (type1)', selectInput(petTypeOptions, draft.type1, (v) => { draft.type1 = v; })),
      field('副属性 (type2)', selectInput([{ value: 0, label: '0 · 无' }, ...petTypeOptions], draft.type2, (v) => { draft.type2 = v; })),
      field('体力种族值 (hp)', num('hp')),
      field('物攻种族值 (atk)', num('atk')),
      field('物防种族值 (def)', num('def')),
      field('特攻种族值 (spk)', num('spk')),
      field('特防种族值 (spf)', num('spf')),
      field('速度种族值 (spd)', num('spd')),
      field('身高 (height)', num('height')),
      field('体重 (weight)', num('weight')),
    );
    const movesInput = textInput((draft.moveIds || []).join(', '), (v) => {
      draft.moveIds = String(v).split(/[\s,，]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    }, { placeholder: '逗号分隔技能 ID，例如 10001, 10002' });
    return h('div', { class: 'stack' }, [grid, field('可学技能 ID 列表 (moveIds)', movesInput)]);
  }

  if (kind === 'skills') {
    grid.append(
      field('技能 ID', num('id')),
      field('技能名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('技能类别 (category)', selectInput(skillCategoryOptions, draft.category, (v) => { draft.category = v; })),
      field('技能属性 (type1)', selectInput(petTypeOptions, draft.type1, (v) => { draft.type1 = v; })),
      field('基础威力 (power)', num('power')),
      field('基础怒气消耗 (anger)', num('anger')),
      field('基础连击数 (combo)', num('combo')),
      field('基础命中率 (accuracy)', num('accuracy')),
      field('基础暴击率 (critical)', num('critical')),
      field('基础先制优先级 (priority)', num('priority', { signed: true })),
    );
    return grid;
  }

  if (kind === 'buffs') {
    grid.append(
      field('印记 ID', num('id')),
      field('印记名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('随回合流逝 (elapse)', boolSelect('elapse')),
      field('粘滞 (sticky)', boolSelect('sticky')),
      field('默认持续回合 (defaultRound)', num('defaultRound')),
      field('个数/层数上限 (maxCount)', num('maxCount'), '0 表示无上限'),
      field('点数上限 (maxPoint)', num('maxPoint'), '0 表示无上限'),
      field('回合合并 (roundMerge)', selectStrInput(mergeOpOptions, draft.roundMerge || 'set', (v) => { draft.roundMerge = v; })),
      field('个数/层数合并 (countMerge)', selectStrInput(mergeOpOptions, draft.countMerge || 'add', (v) => { draft.countMerge = v; })),
      field('点数合并 (pointMerge)', selectStrInput(mergeOpOptions, draft.pointMerge || 'add', (v) => { draft.pointMerge = v; })),
      field('数值合并 (valueMerge)', selectStrInput(mergeOpOptions, draft.valueMerge || 'set', (v) => { draft.valueMerge = v; })),
    );
    return grid;
  }

  if (kind === 'characters') {
    grid.append(
      field('性格 ID', num('id')),
      field('性格名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('体力修正 % (hp)', num('hp')),
      field('物攻修正 % (atk)', num('atk')),
      field('物防修正 % (def)', num('def')),
      field('特攻修正 % (spk)', num('spk')),
      field('特防修正 % (spf)', num('spf')),
      field('速度修正 % (spd)', num('spd')),
    );
    return grid;
  }

  if (kind === 'items') {
    grid.append(
      field('道具 ID', num('id')),
      field('道具名称', textInput(draft.name, (v) => { draft.name = v; })),
    );
    return grid;
  }

  // typeRates
  grid.append(
    field('攻击属性 (atkType)', selectInput(petTypeOptions, draft.atkType, (v) => { draft.atkType = v; })),
    field('防御属性 (defType)', selectInput(petTypeOptions, draft.defType, (v) => { draft.defType = v; })),
    field('克制百分比 (rate)', num('rate'), '默认 100；200 表示 2 倍克制，50 表示微弱，0 表示无效'),
  );
  return grid;
}

let activeCleanup = null;

export function unmount() {
  activeCleanup?.();
  activeCleanup = null;
}

export function mount(container, ctx) {
  unmount();
  const { store, staticStore } = ctx;
  const kind = store.ui.staticKind || 'monsters';
  const meta = STATIC_COLLECTIONS.find((c) => c.key === kind) || STATIC_COLLECTIONS[0];
  const allItems = staticStore.config[kind] || [];

  const searchState = store.ui.staticSearchByKind || {};
  const query = searchState[kind] || '';
  const selectedState = store.ui.staticSelectedByKind || {};

  const filter = query => allItems.filter((item) => {
    if (!query) return true;
    const text = `${itemKey(kind, item)} ${itemLabel(kind, item)} ${itemSub(kind, item)}`;
    return matchesSearch(text, query);
  });

  const filtered = filter(query);
  let selectedKey = selectedState[kind] || '';
  let selected = allItems.find((it) => itemKey(kind, it) === selectedKey) || filtered[0] || null;
  if (selected) selectedKey = itemKey(kind, selected);

  const selectItem = (key) => {
    store.setUi({ staticSelectedByKind: { ...selectedState, [kind]: key } });
  };

  const saveError = h('div', { class: 'hint text-error', role: 'alert' });
  saveError.hidden = true;
  const update = mutate => {
    try {
      staticStore.update(mutate);
      return true;
    } catch (error) {
      saveError.textContent = '静态配置保存失败：' + error.message;
      saveError.hidden = false;
      return false;
    }
  };

  // Left panel: list + search + add
  const searchInput = h('input', {
    class: 'input search-input',
    type: 'search',
    value: query,
    placeholder: `搜索${meta.label}（ID / 名称，支持 & 和 |）`,
    oninput: (e) => {
      store.setUi({ staticSearchByKind: { ...searchState, [kind]: e.target.value } }, { structural: false });
      renderMatches(filter(e.target.value), { resetScroll: true });
    },
  });

  const listEl = h('div', { class: 'list' });
  const emptyEl = empty(`暂无匹配的${meta.label}`);
  const listBody = h('div', { class: 'panel-body' }, [listEl, emptyEl]);
  const badge = h('span', { class: 'badge' });
  const renderRow = (item) => {
    const key = itemKey(kind, item);
    return h('button', {
      class: `list-item ${key === selectedKey ? 'active' : ''}`.trim(),
      dataset: { staticKey: key },
      onclick: () => selectItem(key),
    }, [
      h('div', { class: 'list-title', text: itemLabel(kind, item) }),
      h('div', { class: 'list-sub faint', text: itemSub(kind, item) }),
    ]);
  };
  const virtual = createVirtualList(listEl, { scroller: listBody, renderRow, height: () => 56 });
  activeCleanup = () => virtual.dispose();

  function renderMatches(items, { resetScroll = false } = {}) {
    badge.textContent = `${items.length}/${allItems.length}`;
    listEl.dataset.totalItems = String(items.length);
    emptyEl.hidden = items.length > 0;
    listEl.hidden = !items.length;
    virtual.setItems(items, { resetScroll });
  }

  const leftPanel = h('section', { class: 'panel object-list-panel' }, [
    h('div', { class: 'panel-head' }, [
      h('h2', { text: meta.label }),
      badge,
      h('span', { class: 'grow' }),
      button('+ 新建', () => {
        const created = createDefaultItem(kind, staticStore.config[kind]);
        const newKey = itemKey(kind, created);
        if (!update((cfg) => { cfg[kind].push(created); })) return;
        store.setMessage(`已新增${meta.singular}（${newKey}）`, 'ok');
        store.setUi({ staticSelectedByKind: { ...selectedState, [kind]: newKey } });
      }, { size: 'sm', variant: 'primary' }),
    ]),
    h('div', { class: 'panel-tools' }, [searchInput]),
    saveError,
    listBody,
  ]);

  // Right panel: form editor
  const rightBody = h('div', { class: 'panel-body' });
  const rightHead = h('div', { class: 'panel-head' }, [
    h('h2', { text: `${meta.singular}表单` }),
    h('span', { class: 'faint', text: store.isDeveloperMode() ? '开发模式 · 修改仅保存在内存中' : '独立保存至本机浏览器（static-config.json）' }),
  ]);

  if (!selected) {
    rightBody.append(empty(`请从左侧选择一条${meta.singular}，或点击「+ 新建」`));
  } else {
    const originalKey = itemKey(kind, selected);
    const draft = structuredClone(selected);
    const errorBox = h('div', { class: 'faint', style: { color: 'var(--danger)', marginTop: '8px' } });
    errorBox.hidden = true;

    const save = () => {
      const nextKey = itemKey(kind, draft);
      if (kind !== 'typeRates' && (!Number.isInteger(draft.id) || draft.id <= 0)) {
        errorBox.textContent = 'ID 必须是大于 0 的整数';
        errorBox.hidden = false;
        return;
      }
      if (kind === 'typeRates' && (draft.atkType <= 0 || draft.defType <= 0)) {
        errorBox.textContent = '请选择有效的攻击属性与防御属性';
        errorBox.hidden = false;
        return;
      }
      const duplicate = staticStore.config[kind].some((it) => itemKey(kind, it) === nextKey && itemKey(kind, it) !== originalKey);
      if (duplicate) {
        errorBox.textContent = `标识 ${nextKey} 已存在，请更换后再保存`;
        errorBox.hidden = false;
        return;
      }
      if (!update((cfg) => {
        const idx = cfg[kind].findIndex((it) => itemKey(kind, it) === originalKey);
        if (idx >= 0) cfg[kind][idx] = draft;
        else cfg[kind].push(draft);
      })) return;
      store.setMessage(`已保存${meta.singular}：${itemLabel(kind, draft)}`, 'ok');
      store.setUi({ staticSelectedByKind: { ...selectedState, [kind]: nextKey } });
    };

    const remove = () => {
      if (!window.confirm(`确定删除${meta.singular}「${itemLabel(kind, selected)}」？`)) return;
      if (!update((cfg) => {
        cfg[kind] = cfg[kind].filter((it) => itemKey(kind, it) !== originalKey);
      })) return;
      store.setMessage(`已删除${meta.singular}：${itemLabel(kind, selected)}`, 'ok');
      const nextState = { ...selectedState };
      delete nextState[kind];
      store.setUi({ staticSelectedByKind: nextState });
    };

    rightBody.append(h('div', { class: 'stack', style: { maxWidth: '860px' } }, [
      h('div', { class: 'card' }, [
        h('div', { class: 'card-head' }, [
          h('h3', { text: `${itemLabel(kind, selected)} (${originalKey})` }),
          h('span', { class: 'grow' }),
          button('保存', save, { variant: 'primary', size: 'sm' }),
          button('删除', remove, { variant: 'danger', size: 'sm' }),
        ]),
        h('div', { class: 'card-body' }, [
          buildForm(kind, draft),
          errorBox,
        ]),
      ]),
    ]));
  }

  const rightPanel = h('section', { class: 'panel' }, [rightHead, rightBody]);
  container.append(h('div', { class: 'split' }, [leftPanel, rightPanel]));
  renderMatches(filtered);
  const selectedIndex = filtered.findIndex((it) => itemKey(kind, it) === selectedKey);
  if (selectedIndex >= 0) virtual.ensureIndex(selectedIndex);
}
