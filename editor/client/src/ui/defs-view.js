/**
 * defs-view.js —— Part 1 / Part 2
 *   事件定义：名称 + N 个参数（行内看 key 和枚举数量，弹窗里编辑）
 *   函数定义：动作与数值函数合并后的统一形态，可限定可用事件
 */
import { createFunction, createExtendedFunction, createHook, paramValueUsage, paramOptions, allFunctions, definitionUsages, allEffects } from '../model.js';
import { h, field, button, empty, textInput, selectInput, segmented, matchesSearch } from './dom.js';
import { paramTable, addParamButton } from './param-table.js';
import { multiSelect } from './multi-select.js';
import { openModal } from './modal.js';
import { openDefinitionUsages } from './definition-usage.js';
import { createCodeEditor } from './code-editor.js';
import { highlightedCode } from './code-highlight.js';
import { getCompletions, diagnosticsFor } from '../completion.js';
import { reviewFilterButton, setReviewFilterButtonState, loadReviewFilter, saveReviewFilter } from './review-filter.js';
import { createVirtualList } from './virtual-list.js';
import * as variablesView from './variables-view.js';
import * as petConstantsView from './pet-constants-view.js';

const SECTIONS = {
  hooks: {
    label: '事件',
    collection: 'hooks',
    idKey: 'selectedHookId',
    title: '事件定义',
    hint: '事件是代码的挂载点，例如 #onSkillDefault、#onPetAttr。每个事件可以有 N 个参数：key + 类型（默认/枚举/技能/印记）。',
    create: () => createHook({ code: 'onNewEvent', params: [] }),
    name: (x) => x.code || '(未命名事件)',
  },
  functions: {
    label: '函数',
    collection: 'functions',
    idKey: 'selectedFunctionId',
    title: '函数定义',
    hint: '函数就是代码里调用的东西，例如 dealHurt。可以限定某个函数只能在指定的事件里使用。精灵、战场的字段读写及数学、随机函数见「变量」。',
    create: () => createFunction({ code: 'newFunction', params: [], allowedHooks: [] }),
    name: (x) => x.code || '(未命名函数)',
  },
  extendedFunctions: {
    label: '扩展函数',
    collection: 'extendedFunctions',
    idKey: 'selectedExtendedFunctionId',
    title: '扩展函数定义',
    hint: '扩展函数可以像普通函数一样在代码中调用，并通过实现代码定义行为。',
    create: () => createExtendedFunction({ code: 'newExtendedFunction', params: [], implementation: '' }),
    name: (x) => x.code || '(未命名扩展函数)',
  },
};

const searches = new Map();

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function definitionNamespace(ws, sectionKey) {
  return sectionKey === 'hooks'
    ? ws.hooks || []
    : allFunctions(ws);
}

function nextDefinitionCode(base, items) {
  const used = new Set(items.map((item) => item.code));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}${suffix}`)) suffix += 1;
  return `${base}${suffix}`;
}

let disposeList = null;

export function mount(container, ctx, explicitSectionKey = null) {
  const { store } = ctx;
  const ui = store.getState().ui;
  if (!explicitSectionKey && ui.defTab === 'variables') {
    variablesView.mount(container, ctx);
    return;
  }
  if (!explicitSectionKey && ui.defTab === 'enums') {
    petConstantsView.mount(container, ctx, ui.enumTab);
    return;
  }
  const sectionKey = explicitSectionKey || (['hooks', 'functions'].includes(ui.defTab) ? ui.defTab : 'hooks');
  const section = SECTIONS[sectionKey];
  const isFunctionSection = sectionKey !== 'hooks';
  let search = searches.get(sectionKey) || '';
  let pendingOnly = loadReviewFilter(`defs:${sectionKey}`);

  const listWrap = h('div', { class: 'list' });
  const editorWrap = h('div', { class: 'panel-body' });

  const searchInput = textInput(search, (v) => {
    search = v;
    searches.set(sectionKey, search);
    renderList(true);
  }, { placeholder: `搜索${section.label}名…（| 或，& 且）`, class: 'search-input' });

  const pendingButton = reviewFilterButton(pendingOnly, () => {
    pendingOnly = !pendingOnly;
    saveReviewFilter(`defs:${sectionKey}`, pendingOnly);
    setReviewFilterButtonState(pendingButton, pendingOnly);
    syncPendingSelection();
    renderList(true);
    renderEditor();
  });

  const head = h('div', { class: 'panel-head' }, [
    h('h2', { text: section.label }),
    h('span', { class: 'grow' }),
    pendingButton,
    button('↕ 排序', () => {
      store.update((ws) => {
        ws[section.collection].sort((a, b) => (a.code || '').localeCompare(b.code || '', 'en', { numeric: true }));
      }, { label: `按名称排序${section.label}` });
    }, { size: 'sm', title: `按${section.label}名称升序排列` }),
    button('+ 新建', () => {
      const item = section.create();
      item.code = nextDefinitionCode(item.code, definitionNamespace(store.ws, sectionKey));
      store.update((ws) => {
        ws[section.collection].push(item);
      }, { label: `新建${section.label}` });
      store.setUi({ [section.idKey]: item.id });
    }, { variant: 'primary', size: 'sm' }),
  ]);

  const left = h('div', { class: 'panel' }, [
    head,
    h('div', { class: 'toolbar' }, [searchInput]),
    h('div', { class: 'panel-body flush' }, [listWrap]),
  ]);
  const right = h('div', { class: 'panel' }, [
    h('div', { class: 'panel-head' }, [h('h2', { text: section.title })]),
    editorWrap,
  ]);

  container.append(h('div', { class: 'split-wide' }, [left, right]));

  const virtual = createVirtualList(listWrap, {
    renderRow: renderListItem, height: () => 58,
  });
  disposeList = () => virtual.dispose();

  if (pendingOnly) syncPendingSelection();
  renderList();
  renderEditor();

  listWrap.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (!event.target.closest('.list-item')) return;
    const items = filteredItems();
    if (!items.length) return;
    const currentIndex = items.findIndex((item) => item.id === store.ui[section.idKey]);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex = currentIndex < 0
      ? (direction > 0 ? 0 : items.length - 1)
      : Math.max(0, Math.min(items.length - 1, currentIndex + direction));
    event.preventDefault();
    if (nextIndex !== currentIndex) selectListItem(items[nextIndex].id);
  });

  function selectListItem(id) {
    if (store.ui[section.idKey] !== id) {
      store.setUi({ [section.idKey]: id }, { structural: false });
      renderList();
      renderEditor();
    }
    virtual.ensureIndex(filteredItems().findIndex((item) => item.id === id));
    listWrap.querySelector('.list-item.active')?.focus({ preventScroll: true });
  }

  function filteredItems() {
    return (store.ws[section.collection] || []).filter((item) =>
      (!pendingOnly || item.reviewed !== true)
      && matchesSearch(`${item.key || ''} ${item.code || ''} ${item.name || ''}`, search));
  }

  function syncPendingSelection() {
    const items = filteredItems();
    if (items.length && !items.some((item) => item.id === store.ui[section.idKey])) {
      store.setUi({ [section.idKey]: items[0].id }, { structural: false });
    }
  }

  function renderList(resetScroll = false) {
    const list = filteredItems();
    virtual.setItems(list, { resetScroll });
    if (!list.length) listWrap.querySelector('.virtual-list-window').append(empty(pendingOnly ? '没有待确认项' : '没有匹配项'));
  }

  function renderListItem(item) {
    const current = store.ui[section.idKey];

    const params = item.params || [];
    const mode = item.hookFilterMode || (item.blockedHooks?.length ? 'blacklist' : item.allowedHooks?.length ? 'whitelist' : 'none');
    const sub = `${params.length} 个参数${
      mode === 'whitelist' && (item.allowedHooks || []).length ? ` · 白名单 ${item.allowedHooks.map((c) => '#' + c).join(' / ')}` : ''
    }${mode === 'blacklist' && (item.blockedHooks || []).length ? ` · 黑名单 ${item.blockedHooks.map((c) => '#' + c).join(' / ')}` : ''}`;
    return h('button', {
        class: `list-item ${item.id === current ? 'active' : ''}`,
        dataset: { definitionId: item.id },
        title: section.name(item),
        onclick: () => selectListItem(item.id),
      }, [
        h('span', { class: 'row' }, [
          h('span', { class: 'mono', text: section.name(item) }),
          h('span', { class: 'grow' }),
          item.reviewed ? h('span', { class: 'reviewed-icon', text: '✓', title: '已人工确认', 'aria-label': '已人工确认' }) : null,
        ]),
        h('span', { class: 'sub', text: sub }),
    ]);
  }

  function currentItem() {
    const item = (store.ws[section.collection] || []).find((x) => x.id === store.ui[section.idKey]) || null;
    return pendingOnly && item?.reviewed ? null : item;
  }

  function withItem(mutator, structural = false, label = '') {
    const id = store.ui[section.idKey];
    const run = (ws) => {
      const item = (ws[section.collection] || []).find((x) => x.id === id);
      if (item) mutator(item, ws);
    };
    if (structural) store.update(run, { label });
    else store.patch(run);
  }

  /** 参数表的变更入口：改完顺手刷新左侧列表（参数个数/名称会显示在列表上） */
  function applyParams(fn, structural = false, label = '') {
    withItem((item) => fn(item.params || (item.params = [])), structural, label);
    renderList();
  }

  /** 改代码名时同步改名所有引用处，避免一动名字就把全部代码打断 */
  function renameCode(key, id, newCode) {
    store.patch((ws) => {
      const item = (ws[key] || []).find((x) => x.id === id);
      if (!item) return;
      const prev = item.code;
      item.code = newCode;
      if (!prev || prev === newCode) return;
      if (key === 'hooks') {
        for (const e of [...allEffects(ws), ...(ws.objects || [])]) {
          for (const b of e.blocks || []) if (b.hookCode === prev) b.hookCode = newCode;
          for (const b of e.effects || []) if (b.hookCode === prev) b.hookCode = newCode;
        }
        for (const f of [...(ws.functions || []), ...(ws.extendedFunctions || [])]) {
          f.allowedHooks = (f.allowedHooks || []).map((c) => (c === prev ? newCode : c));
          f.blockedHooks = (f.blockedHooks || []).map((c) => (c === prev ? newCode : c));
        }
      } else if (isFunctionSection) {
        for (const e of [...allEffects(ws), ...(ws.objects || [])]) {
          for (const b of e.blocks || []) {
            b.code = (b.code || '').replace(new RegExp(`(^|[^\\w$])${escapeRe(prev)}(\\s*\\()`, 'g'), (_m, p1, p2) => p1 + newCode + p2);
          }
          for (const b of e.effects || []) if (b.effect === undefined) {
            b.code = (b.code || '').replace(new RegExp(`(^|[^\\w$])${escapeRe(prev)}(\\s*\\()`, 'g'), (_m, p1, p2) => p1 + newCode + p2);
          }
        }
        for (const fn of ws.extendedFunctions || []) {
          fn.implementation = (fn.implementation || '').replace(new RegExp(`(^|[^\\w$])${escapeRe(prev)}(\\s*\\()`, 'g'), (_m, p1, p2) => p1 + newCode + p2);
        }
      }
    });
    renderList();
  }

  function renderEditor() {
    const item = currentItem();
    editorWrap.innerHTML = '';
    if (!item) {
      editorWrap.append(empty('左侧选择一个条目，或新建一个'));
      return;
    }
    editorWrap.append(
      h('div', { class: 'stack' }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: `${section.label}：${section.name(item)}` }),
            h('button', {
              type: 'button',
              class: `review-toggle${item.reviewed ? ' is-reviewed' : ''}`,
              title: item.reviewed ? '取消人工确认' : '标记为人工确认',
              'aria-label': item.reviewed ? '取消人工确认' : '标记为人工确认',
              'aria-pressed': String(item.reviewed === true),
              onclick: () => {
                const nextReviewed = item.reviewed !== true;
                const items = nextReviewed ? filteredItems() : [];
                const currentIndex = items.findIndex((candidate) => candidate.id === item.id);
                withItem((target) => {
                  if (nextReviewed) target.reviewed = true;
                  else delete target.reviewed;
                });
                renderList();
                if (nextReviewed) {
                  const next = [...items.slice(currentIndex + 1), ...items.slice(0, currentIndex)]
                    .find((candidate) => candidate.id !== item.id && candidate.reviewed !== true);
                  if (next) { selectListItem(next.id); return; }
                  store.setMessage('当前筛选列表中的项目已全部确认', 'ok', false);
                }
                renderEditor();
              },
            }, [h('span', { class: 'review-toggle-icon', text: '✓', 'aria-hidden': 'true' })]),
            h('span', { class: 'grow' }),
            usageBadge(sectionKey, item),
            button('编辑', () => openDefinitionEditor(item), { size: 'sm' }),
            button('删除', () => removeItem(item), { variant: 'danger', size: 'sm' }),
          ]),
          h('div', { class: 'card-body' }, [
            h('div', { class: 'field-grid' }, [
              field(sectionKey === 'hooks' ? '事件名' : '函数名', h('span', { class: 'mono', text: item.code || '—' })),
              isFunctionSection ? field('名单模式', h('span', { text: item.hookFilterMode === 'blacklist' ? '黑名单' : item.hookFilterMode === 'none' ? '不限制' : '白名单' })) : null,
            ]),
            isFunctionSection ? field('限定事件', h('span', { text: (item.hookFilterMode === 'blacklist' ? item.blockedHooks : item.allowedHooks || []).length ? (item.hookFilterMode === 'blacklist' ? item.blockedHooks : item.allowedHooks).map((code) => '#' + code).join('、') : '—' })) : null,
          ]),
        ]),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '参数模式' }),
            h('span', { class: 'grow' }),
            h('span', { class: 'faint', text: '参数包含 key、类型；枚举手动配置值，技能/印记从对象列表读取' }),
            addParamButton(item.params, applyParams, { enumOnly: sectionKey === 'hooks' }),
          ]),
          h('div', { class: 'card-body' }, [
            paramTable(item.params, applyParams, {
              enumOnly: sectionKey === 'hooks',
              showDefault: sectionKey === 'hooks',
              valueUsage: (p) => paramValueUsage(store.ws, sectionKey, item, p),
              getOptions: (p) => paramOptions(store.ws, p),
              usageHint:
                sectionKey === 'hooks'
                  ? `挂在 #${item.code} 下、并且填了这个参数的次数`
                  : `代码里调用 ${item.code} 时、在这个位置传了这个值的次数`,
            }),
          ]),
        ]),
        sectionKey === 'extendedFunctions' ? h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '实现代码' }),
            h('span', { class: 'grow' }),
            h('span', { class: 'faint', text: '代码里用 $参数键 引用上面的参数' }),
            item.implementation ? (() => {
              const count = diagnosticsFor(store.ws, item, { code: item.implementation }, { hookless: true }).length;
              return count ? h('span', { class: 'badge badge-warn', text: `${count} 个问题` }) : null;
            })() : null,
            button('编辑', () => openImplementationEditor(item), { size: 'sm' }),
          ]),
          h('div', { class: 'card-body' }, [item.implementation
            ? h('pre', { class: 'preview' }, highlightedCode(item.implementation))
            : h('div', { class: 'faint', text: '还没有实现代码。点击「编辑」开始编写。' })]),
        ]) : null,
        h('div', { class: 'muted', style: { fontSize: '12px' }, text: section.hint }),
      ]),
    );
  }

  function openImplementationEditor(item) {
    let code = item.implementation || '';
    const editor = createCodeEditor({
      value: code,
      complete: (value, cursor) => getCompletions(store.ws, { hookCode: null, effect: item, code: value, cursor }),
      diagnose: (value) => diagnosticsFor(store.ws, item, { code: value }, { hookless: true }),
      onChange: (value) => { code = value; },
    });
    const modal = openModal({ title: `编辑${item.code}的实现代码`, width: 1000, onClose: () => editor.destroy() });
    modal.body.append(editor.el);
    modal.foot.append(button('取消', () => modal.close()), button('保存', () => {
      withItem((target) => { target.implementation = code; }, true, '编辑扩展函数实现');
      modal.close();
    }, { variant: 'primary' }));
  }

  function openDefinitionEditor(item) {
    const draft = structuredClone(item);
    const modal = openModal({ title: `编辑${section.label}`, width: 680 });
    const mode = () => draft.hookFilterMode || (draft.blockedHooks?.length ? 'blacklist' : draft.allowedHooks?.length ? 'whitelist' : 'none');
    const body = h('div', { class: 'stack' });
    const keyError = h('div', { class: 'hint text-error', hidden: true });
    const render = () => {
      body.replaceChildren();
      body.append(field(sectionKey === 'hooks' ? '事件名' : '函数名', textInput(draft.code || '', (v) => { draft.code = v; })));
      body.append(keyError);
      if (isFunctionSection) {
        body.append(field('名单模式', selectInput(mode(), [
          { value: 'none', label: '不限制' }, { value: 'whitelist', label: '白名单' }, { value: 'blacklist', label: '黑名单' },
        ], (v) => { draft.hookFilterMode = v; render(); })));
        const key = mode() === 'blacklist' ? 'blockedHooks' : 'allowedHooks';
        if (mode() !== 'none') {
          body.append(field(mode() === 'blacklist' ? '黑名单' : '白名单', h('div', { class: 'allowed-hooks' }, [multiSelect({
            options: (store.ws.hooks || []).map((hook) => ({ value: hook.code, label: '#' + hook.code })),
            values: draft[key] || [], placeholder: '选择事件',
            onChange: (values) => { draft[key] = values; },
          }).el])));
        }
      }
    };
    modal.body.append(body);
    modal.foot.append(button('取消', () => modal.close()), button('保存', () => {
      const code = draft.code.trim();
      if (!code) {
        keyError.textContent = `${section.label} key 不能为空`;
        keyError.hidden = false;
        return;
      }
      if (definitionNamespace(store.ws, sectionKey).some((candidate) => candidate.id !== item.id && candidate.code === code)) {
        keyError.textContent = `${section.label} key「${code}」已被使用`;
        keyError.hidden = false;
        return;
      }
      keyError.hidden = true;
      renameCode(section.collection, item.id, code);
      store.update((ws) => {
        const target = ws[section.collection].find((x) => x.id === item.id);
        if (target && isFunctionSection) {
          target.hookFilterMode = draft.hookFilterMode || 'none';
          target.allowedHooks = target.hookFilterMode === 'whitelist' ? [...(draft.allowedHooks || [])] : [];
          target.blockedHooks = target.hookFilterMode === 'blacklist' ? [...(draft.blockedHooks || [])] : [];
        }
      }, { label: `编辑${section.label}` });
      modal.close();
    }, { variant: 'primary' }));
    render();
  }

  function definitionFields(key, item) {
    const rows = [];
    rows.push(
      h('div', { class: 'field-grid' }, [
        field(
          key === 'hooks' ? '事件名（# 后面的名字）' : '名字（代码里调用的名字）',
          textInput(item.code, (v) => renameCode(key, item.id, v), { placeholder: key === 'hooks' ? '例如 onPetAttr' : '例如 dealHurt' }),
        ),
      ]),
    );

    if (key !== 'hooks') {
      rows.push(
        allowedHooksEditor(item),
      );
    }
    return rows;
  }

  /** 仅当前选择的名单模式生效，切换时保留各自选项。 */
  function allowedHooksEditor(item) {
    const hooks = store.ws.hooks || [];
    const selectors = {};
    const make = (key, otherKey, label, placeholder, hint) => {
      const ms = multiSelect({
        options: hooks.map((hook) => ({ value: hook.code, label: `#${hook.code}` })),
        values: item[key] || [],
        placeholder,
        isDisabled: (code) => (currentItem()?.[otherKey] || []).includes(code),
        onChange: (values) => {
          withItem((x) => { x[key] = values.filter((code) => !(x[otherKey] || []).includes(code)); }, false, `修改${label}`);
          selectors[otherKey]?.refresh();
          renderList();
        },
      });
      selectors[key] = ms;
      return field(label, h('div', { class: key === 'allowedHooks' ? 'allowed-hooks' : 'blocked-hooks' }, [ms.el]), hint);
    };
    const white = make('allowedHooks', 'blockedHooks', '白名单', '留空 = 不限制', '只允许选中的事件；留空时不限制。');
    const black = make('blockedHooks', 'allowedHooks', '黑名单', '留空 = 不禁用', '禁止选中的事件；已加入白名单的事件不可重复选择。');
    const mode = item.hookFilterMode || (item.blockedHooks?.length ? 'blacklist' : item.allowedHooks?.length ? 'whitelist' : 'none');
    const showMode = (value) => {
      white.hidden = value !== 'whitelist';
      black.hidden = value !== 'blacklist';
    };
    showMode(mode);
    return h('div', { class: 'field-grid' }, [
      field('名单模式', selectInput(mode, [
        { value: 'none', label: '不限制' },
        { value: 'whitelist', label: '白名单' },
        { value: 'blacklist', label: '黑名单' },
      ], (value) => {
        withItem((x) => { x.hookFilterMode = value; }, false, '切换名单模式');
        showMode(value);
        renderList();
      })),
      white,
      black,
    ]);
  }

  function usageBadge(key, item) {
    const count = definitionUsages(store.ws, key, item).length;
    const text = key === 'hooks' ? `${count} 处代码使用` : `${count} 处调用`;
    return h('button', { type: 'button', class: `badge usage-badge ${count ? 'badge-accent' : ''}`,
      text, title: '查看具体引用位置', onclick: () => openDefinitionUsages(store, key, item) });
  }

  function removeItem(item) {
    const label = section.name(item);
    if (!window.confirm(`确定删除「${label}」？\n引用它的地方会变成错误提示，可以用 Ctrl+Z 撤销。`)) return;
    store.update((ws) => {
      ws[section.collection] = (ws[section.collection] || []).filter((x) => x.id !== item.id);
      if (sectionKey === 'hooks') {
        // 删事件：把引用它的代码块与限定列表清干净
        for (const e of allEffects(ws)) {
          for (const b of e.blocks || []) if (b.hookCode === item.code) b.hookCode = '';
        }
        for (const o of ws.objects || []) {
          for (const b of o.effects || []) if (b.hookCode === item.code) b.hookCode = '';
        }
        for (const f of [...(ws.functions || []), ...(ws.extendedFunctions || [])]) {
          f.allowedHooks = (f.allowedHooks || []).filter((c) => c !== item.code);
          f.blockedHooks = (f.blockedHooks || []).filter((c) => c !== item.code);
        }
      }
    }, { label: `删除${section.label}` });
  }
}

export function unmount() { disposeList?.(); disposeList = null; }

export default { mount, unmount };
