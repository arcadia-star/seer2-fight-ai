/**
 * effects-view.js —— Part 3：词条
 *   词条 = 可命名 + 带 {{占位符}} 的模板文本 + 参数模式 + 实现（选事件 + 填事件参数 + 写代码）
 *   代码里用 $参数键 引用本词条的参数；自动补全会按当前事件过滤动作。
 */
import {
  createEffect, validateEffect, makeId, paramValueUsage, paramOptions, EFFECT_KINDS, EFFECT_ACTION_KEYS,
  effectGroups, effectGroup, effectGroupIssue, effectDescription, effectConditions, effectValues, formatHookArgs, renderCodePreview,
  allEffects, effectsOfKind, findEffect, isGateEffect, GATE_TIMINGS, gateGroupForKind,
} from '../model.js';
import { resolveHookArgs } from '../event-types.js';
import { suggestEffectKey } from '../ai.js';
import { loadAiSettings } from '../ai-settings.js';
import { h, field, button, empty, textInput, textareaInput, selectInput, matchesSearch } from './dom.js';
import { paramTable, addParamButton } from './param-table.js';
import { openCustomEffectEditor } from './custom-effect-editor.js';
import { openModal } from './modal.js';
import { highlightedCode } from './code-highlight.js';
import { reviewFilterButton, setReviewFilterButtonState, loadReviewFilter, saveReviewFilter } from './review-filter.js';
import { createVirtualList, effectOutcomeRows, effectLibraryRows } from './virtual-list.js';
import { openDefinitionUsages } from './definition-usage.js';
import { effectOutcomeCard, effectReferenceCounts, updateEffectOutcomeSelection } from './effect-outcome.js';

function uniqueEffectKey(base, effects) {
  const used = new Set(effects.map((effect) => effect.key));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}

let disposeList = null;

export function mount(container, ctx) {
  const { store } = ctx;
  const filterKey = 'effects';
  const effectsOf = ws => effectsOfKind(ws, store.ui.effectKindFilter);
  let referenceCounts;
  let listRows = [];
  const collapsedGroups = new Set(store.ui.collapsedEffectGroups || []);
  let pendingOnly = loadReviewFilter(filterKey);

  const listWrap = h('div', { class: 'list' });
  const editorWrap = h('div', { class: 'panel-body' });

  const searchInput = textInput(store.ui.effectSearch, (v) => {
    store.setUi({ effectSearch: v }, { structural: false });
    renderList(true);
  }, { placeholder: '搜索词条…（| 或，& 且）', class: 'search-input' });

  const pendingButton = reviewFilterButton(pendingOnly, () => {
    pendingOnly = !pendingOnly;
    saveReviewFilter(filterKey, pendingOnly);
    setReviewFilterButtonState(pendingButton, pendingOnly);
    syncFilteredSelection();
    renderList(true);
    renderEditor();
  });

  const kindFilters = h('div', { class: 'effect-kind-filters', role: 'radiogroup', 'aria-label': '词条类别' },
    EFFECT_KINDS.map(item => h('button', {
      type: 'button', role: 'radio', class: 'btn btn-sm', text: item.label.replace('词条', ''),
      dataset: { effectKind: item.value },
      onclick: () => applyFilters({ effectKindFilter: item.value }),
      onkeydown: event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const index = EFFECT_KINDS.findIndex(option => option.value === store.ui.effectKindFilter);
        const next = EFFECT_KINDS[(index + (event.key === 'ArrowRight' ? 1 : EFFECT_KINDS.length - 1)) % EFFECT_KINDS.length].value;
        applyFilters({ effectKindFilter: next });
        kindFilters.querySelector(`[data-effect-kind="${next}"]`).focus();
      },
    })));
  const stabilityFilters = h('div', { class: 'effect-stability-filters', role: 'group', 'aria-label': 'Stability' },
    Object.entries({ default: 'Default', stable: 'Stable' }).map(([value, label]) => h('button', {
      type: 'button', class: 'btn btn-sm', text: label, dataset: { effectStability: value },
      onclick: () => {
        const selected = store.ui.effectStabilityFilter;
        applyFilters({
          effectStabilityFilter: selected.includes(value) ? selected.filter(item => item !== value) : [...selected, value],
        });
      },
    })));
  function syncFilters() {
    for (const element of kindFilters.querySelectorAll('button')) {
      const checked = element.dataset.effectKind === store.ui.effectKindFilter;
      element.classList.toggle('active', checked);
      element.setAttribute('aria-checked', String(checked));
      element.tabIndex = checked ? 0 : -1;
    }
    for (const element of stabilityFilters.querySelectorAll('button')) {
      const checked = store.ui.effectStabilityFilter.includes(element.dataset.effectStability);
      element.classList.toggle('active', checked);
      element.setAttribute('aria-pressed', String(checked));
    }
  }

  function applyFilters(patch) {
    store.setUi(patch, { structural: false });
    syncFilters();
    syncFilteredSelection();
    renderList(true);
    renderEditor();
  }
  syncFilters();

  const left = h('div', { class: 'panel' }, [
    h('div', { class: 'panel-head' }, [
      h('h2', { text: '词条库' }),
      h('span', { class: 'grow' }),
      pendingButton,
      button('↕ 排序', () => {
        store.update((ws) => {
          effectsOf(ws).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh-CN', { numeric: true }));
        }, { label: '按名称排序词条' });
      }, { size: 'sm', title: '按词条描述升序排列' }),
      button('+ 新建', () => {
        const effect = createEffect({
          key: uniqueEffectKey('new_effect', allEffects(store.ws)), name: '新词条',
        });
        store.setUi({ effectSearch: '' }, { structural: false });
        insertEffect(effect, '新建词条');
      }, { variant: 'primary', size: 'sm' }),
    ]),
    h('div', { class: 'toolbar effect-library-tools' }, [searchInput, kindFilters, stabilityFilters]),
    h('div', { class: 'panel-body flush' }, [listWrap]),
  ]);

  const right = h('div', { class: 'panel' }, [
    h('div', { class: 'panel-head' }, [h('h2', { text: '词条编辑' })]),
    editorWrap,
  ]);

  container.append(h('div', { class: 'split-wide' }, [left, right]));

  const listScroller = listWrap.parentElement;
  const virtual = createVirtualList(listWrap, {
    renderRow: row => {
      if (row.type === 'group') {
        return h('div', { class: 'effect-library-group' }, [
          h('button', {
            type: 'button', class: 'effect-group-toggle effect-library-group-toggle', dataset: { effectGroupHeader: row.group },
            'aria-expanded': String(!row.collapsed), onclick: () => toggleGroup(row.group),
          }, [
            h('span', { text: row.label }),
            h('span', { class: 'effect-group-count', text: String(row.count) }),
            h('span', { class: 'effect-library-group-chevron', 'aria-hidden': 'true' }),
          ]),
        ]);
      }
      const card = effectOutcomeCard(row, { selectedKey: store.ui.selectedEffectId, referenceCounts,
        onSelect: effect => selectListEffect(effect.key), onTitle: effect => selectListEffect(effect.key, { focusTitle: true }) });
      return row.section ? h('div', { class: 'effect-library-group-member' }, [card]) : card;
    },
    height: row => row.type === 'group' ? 51 : 90, measure: true,
  });
  disposeList = () => virtual.dispose();

  if (pendingOnly || store.ui.effectStabilityFilter.length) syncFilteredSelection();
  renderList();
  renderEditor();

  listWrap.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const focused = event.target.closest('[data-effect-key], [data-outcome-header], [data-effect-group-header]');
    if (!focused) return;
    const rows = listRows.flatMap(row => row.type === 'group'
      ? [{ group: row.group }]
      : [{ title: row }, ...row.variants.map(effect => ({ effect }))]);
    const currentIndex = rows.findIndex(item => item.group
      ? item.group === focused.dataset.effectGroupHeader
      : item.title ? item.title.group === focused.dataset.outcomeHeader
        : item.effect.key === focused.dataset.effectKey);
    if (currentIndex < 0) return;
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = rows[currentIndex + direction];
    event.preventDefault();
    if (!next) return;
    if (next.group) {
      const groupButton = [...listWrap.querySelectorAll('[data-effect-group-header]')]
        .find(element => element.dataset.effectGroupHeader === next.group);
      groupButton?.focus({ preventScroll: true });
      revealButton(groupButton);
    } else if (next.title) {
      const effect = next.title.baseEffect || next.title.variants.find(effect => effect.key === store.ui.selectedEffectId) || next.title.variants[0];
      selectListEffect(effect.key, { focusTitle: true, reveal: true });
    } else {
      selectListEffect(next.effect.key, { reveal: true });
    }
  });

  function selectListEffect(key, { focusTitle = false, reveal = false } = {}) {
    if (store.ui.selectedEffectId !== key) {
      store.setUi({ selectedEffectId: key, selectedBlockId: null }, { structural: false });
      for (const card of listWrap.querySelectorAll('.effect-outcome-card')) updateEffectOutcomeSelection(card, key);
      renderEditor();
    }
    const findButton = () => {
      const tag = [...listWrap.querySelectorAll('[data-effect-key]')].find(element => element.dataset.effectKey === key);
      return focusTitle ? tag?.closest('.effect-outcome-card').querySelector('.effect-outcome-title') : tag;
    };
    let button = findButton();
    if (reveal && !button) {
      virtual.ensureIndex(listRows.findIndex(row => row.type === 'outcome' && row.variants.some(effect => effect.key === key)));
      button = findButton();
    }
    if (!button) return;
    if (reveal) revealButton(button);
    button.focus({ preventScroll: true });
  }

  function revealButton(button) {
    if (!button) return;
    const target = button.getBoundingClientRect();
    const viewport = listScroller.getBoundingClientRect();
    if (target.top < viewport.top) listScroller.scrollTop += target.top - viewport.top;
    else if (target.bottom > viewport.bottom) listScroller.scrollTop += target.bottom - viewport.bottom;
  }

  function toggleGroup(group) {
    if (collapsedGroups.has(group)) collapsedGroups.delete(group);
    else collapsedGroups.add(group);
    store.setUi({ collapsedEffectGroups: [...collapsedGroups] }, { structural: false });
    renderList();
    const header = [...listWrap.querySelectorAll('[data-effect-group-header]')]
      .find(element => element.dataset.effectGroupHeader === group);
    header?.focus({ preventScroll: true });
  }

  /* ---------------- 列表 ---------------- */

  function syncFilteredSelection() {
    const visible = filteredEffects();
    if (visible.length && !visible.some((effect) => effect.key === store.ui.selectedEffectId)) {
      store.setUi({ selectedEffectId: visible[0].key, selectedBlockId: null }, { structural: false });
    }
  }

  function matchesFilters(effect) {
    const stability = store.ui.effectStabilityFilter;
    return (!pendingOnly || !effect.reviewed)
      && (!stability.length || stability.includes(effect.stability || 'default'));
  }

  function visibleEffects() {
    return effectsOf(store.ws).filter(matchesFilters);
  }

  function filteredEffects(effects = visibleEffects()) {
    return effects.filter(effect => matchesSearch(`${effect.key || ''} ${effect.name || ''} ${effectDescription(effect)}`, store.ui.effectSearch));
  }

  function renderList(resetScroll = false) {
    referenceCounts = effectReferenceCounts(store.ws);
    const effects = visibleEffects();
    const matching = filteredEffects(effects);
    const outcomeRows = effectOutcomeRows(matching, effects, store.ui.effectKindFilter);
    listRows = effectLibraryRows(outcomeRows, { kind: store.ui.effectKindFilter, collapsed: collapsedGroups });
    listWrap.dataset.totalItems = String(matching.length);
    virtual.setItems(listRows, { resetScroll });
    if (!matching.length) listWrap.querySelector('.virtual-list-window').append(empty(pendingOnly ? '没有待确认项' : '没有匹配项'));
  }

  /* ---------------- 编辑器 ---------------- */

  function currentEffect() {
    const effect = effectsOf(store.ws).find((e) => e.key === store.ui.selectedEffectId) || null;
    return effect && matchesFilters(effect) ? effect : null;
  }

  function effectMutate(fn, structural = false, label = '') {
    const run = (ws) => {
      const effect = findEffect(ws, store.ui.selectedEffectId);
      if (effect) fn(effect, ws);
    };
    if (structural) store.update(run, { label });
    else store.patch(run);
  }

  function renderEditor() {
    editorWrap.innerHTML = '';
    const effect = currentEffect();
    if (!effect) {
      editorWrap.append(empty('左侧选择一个词条，或新建一个'));
      return;
    }
    const applyParams = (fn, structural = false, label = '') => {
      effectMutate((e) => fn(e.params), structural, label);
      renderList();
    };

    editorWrap.append(
      h('div', { class: 'stack' }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            isGateEffect(effect) ? h('span', { class: 'badge badge-gate', text: '前置 Gate' }) : null,
            h('h3', { text: `词条：${effectDescription(effect) || '(未命名)'}` }),
            h('button', {
              type: 'button',
              class: `review-toggle${effect.reviewed ? ' is-reviewed' : ''}`,
              title: effect.reviewed ? '取消人工确认' : '标记为人工确认',
              'aria-label': effect.reviewed ? '取消人工确认' : '标记为人工确认',
              'aria-pressed': String(effect.reviewed === true),
              onclick: () => {
                const nextReviewed = effect.reviewed !== true;
                const visible = nextReviewed ? listRows.flatMap(row => row.variants || []) : [];
                const currentIndex = visible.findIndex(item => item.key === effect.key);
                effectMutate((target) => {
                  if (nextReviewed) target.reviewed = true;
                  else delete target.reviewed;
                });
                renderList();
                if (nextReviewed) {
                  const next = [...visible.slice(currentIndex + 1), ...visible.slice(0, currentIndex)]
                    .find(item => item.key !== effect.key && !item.reviewed);
                  if (next) { selectListEffect(next.key, { reveal: true }); return; }
                  store.setMessage('当前可见词条已全部确认', 'ok', false);
                }
                renderEditor();
              },
            }, [h('span', { class: 'review-toggle-icon', text: '✓', 'aria-hidden': 'true' })]),
            h('span', { class: 'grow' }),
            usageBadge(effect),
            button('编辑', () => openEffectInfoEditor(effect), { size: 'sm' }),
            button('复制', () => duplicate(effect), { size: 'sm' }),
            button('删除', () => removeEffect(effect), { variant: 'danger', size: 'sm' }),
          ]),
          h('div', { class: 'card-body' }, [
            h('div', { class: 'field-grid' }, [
              field('词条名', h('span', { text: effect.key || '—' })),
              field('词条描述', h('span', { text: effect.name || '—' })),
              isGateEffect(effect) ? field('词条角色', h('span', { text: `前置条件（Gate · ${effect.timing === 'hit' ? '仅命中后 hit' : '任意时机 any'}）` })) : null,
              effectGroup(effect, store.ui.effectKindFilter) ? field('分组', h('span', { text: effectGroup(effect, store.ui.effectKindFilter).label })) : null,
              Object.keys(effectValues(effect)).length ? field('取值说明', h('div', { class: 'effect-conditions' },
                Object.entries(effectValues(effect)).map(([key, value]) => h('span', { class: 'badge', text: key + '＝' + value })))) : null,
              field('条件', h('div', { class: 'effect-conditions' }, effectConditions(effect).length
                ? effectConditions(effect).map(condition => h('span', { class: 'badge', text: condition }))
                : [h('span', { class: 'faint', text: '无额外条件' })])),
            ]),
          ]),
        ]),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '参数模式' }),
            h('span', { class: 'grow' }),
            addParamButton(effect.params, applyParams),
          ]),
          h('div', { class: 'card-body' }, [
              paramTable(effect.params, applyParams, {
                valueUsage: (p) => paramValueUsage(store.ws, 'effects', effect, p),
                getOptions: (p) => paramOptions(store.ws, p),
                usageHint: '被词条实例如数填了这个值的次数',
              }),
            ]),
        ]),
        isGateEffect(effect)
          ? gateCodeCard(effect)
          : h('div', { class: 'card' }, [
            h('div', { class: 'card-head' }, [
              h('h3', { text: '实现：事件 + 代码' }),
              h('span', { class: 'grow' }),
              h('span', { class: 'faint', text: '代码里用 $参数键 引用上面的参数' }),
              button('+ 添加事件代码块', () => addBlock(effect.key), { size: 'sm' }),
            ]),
            h('div', { class: 'card-body' }, [blocksEditor(effect)]),
          ]),
      ]),
    );
  }

  function openEffectInfoEditor(effect) {
    const kind = store.ui.effectKindFilter;
    const draft = { key: effect.key || '', name: effect.name || '',
      role: effect.role === 'gate' ? 'gate' : 'effect',
      timing: effect.timing === 'hit' ? 'hit' : 'any',
      group: effect.group || '', conditions: [...effectConditions(effect)], values: { ...effectValues(effect) } };
    let namingController = null;
    let suggestedKey = '';
    const modal = openModal({ title: '编辑词条', width: 620, onClose: () => namingController?.abort() });
    const keyInput = textInput(draft.key, (v) => { draft.key = v; keyError.hidden = true; }, { placeholder: '例如 increase_attack' });
    const keyError = h('div', { class: 'hint text-error', hidden: true });
    const namingStatus = h('div', { class: 'hint', hidden: true, role: 'status' });
    const suggestionRow = h('div', { class: 'row', hidden: true });
    const applySuggestion = button('采用', () => {
      const key = suggestedKey;
      if (!key || (key !== effect.key && findEffect(store.ws, key))) {
        keyError.textContent = `词条 key「${key}」已被使用`;
        keyError.hidden = false;
        suggestionRow.hidden = true;
        return;
      }
      draft.key = key;
      keyInput.value = key;
      keyError.hidden = true;
      suggestionRow.hidden = true;
    }, { size: 'sm' });
    const aiNameButton = button('AI 命名', () => generateKeySuggestion(), { size: 'sm', title: '根据词条描述建议一个英文 key' });
    const namingField = h('div', { class: 'field' }, [
      h('div', { class: 'row' }, [h('label', { text: '词条名' }), h('span', { class: 'grow' }), aiNameButton]),
      keyInput,
      keyError,
      namingStatus,
      suggestionRow,
    ]);
    const conditionsList = h('div', { class: 'stack' });
    const conditionsField = h('div', { class: 'field' }, [
      h('div', { class: 'row' }, [h('label', { text: '条件' }), h('span', { class: 'grow' }),
        button('+ 添加条件', () => { draft.conditions.push(''); renderConditions(); conditionsList.lastElementChild?.querySelector('input')?.focus(); }, { size: 'sm' })]),
      conditionsList,
    ]);
    const resetNaming = () => {
      namingController?.abort();
      namingController = null;
      aiNameButton.disabled = false;
      aiNameButton.textContent = 'AI 命名';
      suggestedKey = '';
      suggestionRow.hidden = true;
      namingStatus.hidden = true;
    };
    function renderConditions() {
      conditionsList.replaceChildren(...draft.conditions.map((condition, index) => h('div', { class: 'row effect-condition-row' }, [
        textInput(condition, value => { draft.conditions[index] = value; resetNaming(); }, { placeholder: '例如 先出手时' }),
        button('移除', () => { draft.conditions.splice(index, 1); resetNaming(); renderConditions(); }, { size: 'sm' }),
      ])));
      if (!draft.conditions.length) conditionsList.append(h('span', { class: 'faint', text: '无额外条件' }));
    }
    renderConditions();
    const valuesList = h('div', { class: 'stack' });
    const valuesField = field('取值说明', h('div', { class: 'stack' }, [
      h('span', { class: 'faint', text: '只用于拼合描述，代码和实际参数保持独立；留空表示使用参数。' }), valuesList,
    ]));
    function renderValues() {
      const slots = EFFECT_ACTION_KEYS.filter(key => draft.name.includes(key));
      for (const key of Object.keys(draft.values)) if (!slots.includes(key)) delete draft.values[key];
      valuesList.replaceChildren(...slots.map(key => field(key, textInput(draft.values[key] || '', value => {
        draft.values[key] = value; resetNaming();
      }, { placeholder: '例如 对手怒气值' }))));
      if (!slots.length) valuesList.append(h('span', { class: 'faint', text: `动作描述中没有 ${EFFECT_ACTION_KEYS.join('、')} 槽位` }));
    }
    renderValues();
    const groups = effectGroups(kind);
    const groupSelect = groups.length ? selectInput(draft.group, [
      { value: '', label: '（未分组）' }, ...groups,
    ], value => { draft.group = value; }) : null;
    const groupField = groupSelect ? field('分组', groupSelect) : null;
    const timingSelect = selectInput(draft.timing, GATE_TIMINGS, value => { draft.timing = value; });
    const timingField = field('前置时机（timing）', timingSelect, '仅命中后（hit）限制子词条只能挂接 #onSkillDefault');
    timingField.hidden = draft.role !== 'gate';
    const roleField = field('词条角色', selectInput(draft.role, [
      { value: 'effect', label: '普通词条（绑定事件代码块）' },
      { value: 'gate', label: '前置条件（Gate · 共享结算 + then/else）' },
    ], value => {
      draft.role = value;
      timingField.hidden = value !== 'gate';
      if (value === 'gate' && groupSelect && !draft.group) {
        draft.group = gateGroupForKind(kind);
        groupSelect.value = draft.group;
      }
    }));
    suggestionRow.append(h('span', { class: 'mono' }), applySuggestion);
    modal.body.append(
      namingField,
      field('词条描述', textInput(draft.name, (v) => {
        draft.name = v;
        renderValues();
        resetNaming();
      })),
      roleField,
      timingField,
      groupField,
      conditionsField,
      valuesField,
    );
    modal.foot.append(button('取消', () => modal.close()), button('保存', () => {
      const key = draft.key.trim();
      if (!key) {
        keyError.textContent = '词条 key 不能为空';
        keyError.hidden = false;
        keyInput.focus();
        return;
      }
      if (key !== effect.key && findEffect(store.ws, key)) {
        keyError.textContent = `词条 key「${key}」已被使用`;
        keyError.hidden = false;
        keyInput.focus();
        return;
      }
      const oldKey = effect.key;
      const candidate = createEffect({
        ...effect,
        ...draft,
        role: draft.role === 'gate' ? 'gate' : undefined,
        timing: draft.role === 'gate' && draft.timing === 'hit' ? 'hit' : undefined,
        gate: draft.role === 'gate' ? (effect.gate || { lazy: 'return { ok: true, value: 1 };', preview: 'return { ok: true, value: 1 };' }) : undefined,
        blocks: draft.role === 'gate' ? [] : effect.blocks,
        text: '',
      }, kind);
      const definitionErrors = validateEffect(store.ws, candidate, kind)
        .filter(item => ['values', 'group'].includes(item.scope) && item.severity === 'error');
      if (definitionErrors.length) {
        keyError.textContent = definitionErrors.map(item => item.message).join('；');
        keyError.hidden = false;
        return;
      }
      store.update((ws) => {
        const target = findEffect(ws, oldKey);
        if (!target) return;
        Object.assign(target, { key, name: draft.name, group: draft.group });
        if (draft.role === 'gate') {
          target.role = 'gate';
          if (draft.timing === 'hit') target.timing = 'hit';
          else delete target.timing;
          target.gate = target.gate || { lazy: 'return { ok: true, value: 1 };', preview: 'return { ok: true, value: 1 };' };
          target.blocks = [];
        } else {
          delete target.role;
          delete target.timing;
          delete target.gate;
        }
        if (!effectGroup(target, kind)) delete target.group;
        const conditions = effectConditions(draft);
        if (conditions.length) target.conditions = conditions;
        else delete target.conditions;
        const values = effectValues(draft);
        if (Object.keys(values).length) target.values = values;
        else delete target.values;
        target.text = createEffect({ ...target, text: '' }, kind).text;
        if (oldKey !== key) {
          for (const object of ws.objects || []) {
            for (const instance of object.effects || []) {
              if (instance.effect === oldKey) instance.effect = key;
              for (const branch of ['then', 'else']) {
                for (const child of instance[branch] || []) {
                  if (child.effect === oldKey) child.effect = key;
                }
              }
            }
          }
        }
      }, { label: '编辑词条信息' });
      modal.close();
      store.setUi({ selectedEffectId: key });
    }, { variant: 'primary' }));

    async function generateKeySuggestion() {
      if (!draft.name.trim()) {
        namingStatus.textContent = '请先填写词条描述，再生成建议名称。';
        namingStatus.hidden = false;
        return;
      }
      const settings = loadAiSettings();
      if (!settings.url || !settings.key || !settings.model) {
        namingStatus.textContent = '请先在网页设置（本地）中填写 Base URL、Key 和模型名。';
        namingStatus.className = 'hint text-error';
        namingStatus.hidden = false;
        return;
      }
      namingController?.abort();
      namingController = new AbortController();
      const controller = namingController;
      aiNameButton.disabled = true;
      aiNameButton.textContent = '生成中…';
      namingStatus.className = 'hint';
      namingStatus.textContent = '正在根据词条描述生成建议…';
      namingStatus.hidden = false;
      suggestionRow.hidden = true;
      try {
        const existingKeys = allEffects(store.ws).filter((item) => item !== effect).map((item) => item.key);
        const key = await suggestEffectKey(settings, draft, existingKeys, controller.signal, ({ text }) => {
          if (!controller.signal.aborted && text) namingStatus.textContent = `正在生成建议…已收到 ${text.length} 字`;
        });
        if (controller.signal.aborted) return;
        if (key !== effect.key && findEffect(store.ws, key)) {
          throw new Error(`建议 key「${key}」已存在，请再次生成`);
        }
        suggestedKey = key;
        suggestionRow.firstChild.textContent = `建议：${key}`;
        suggestionRow.hidden = false;
        namingStatus.className = 'hint';
        namingStatus.textContent = '已生成建议名称，确认后点击“采用”。';
      } catch (error) {
        if (controller.signal.aborted) return;
        namingStatus.className = 'hint text-error';
        namingStatus.textContent = `生成失败：${error.message}`;
      } finally {
        if (namingController === controller) {
          namingController = null;
          aiNameButton.disabled = false;
          aiNameButton.textContent = 'AI 命名';
        }
      }
    }
  }

  function gateCodeCard(effect) {
    const diags = validateEffect(store.ws, effect, store.ui.effectKindFilter)
      .filter((d) => String(d.scope || '').startsWith('gate'));
    const errCount = diags.filter((d) => d.severity === 'error').length;
    const warnCount = diags.filter((d) => d.severity === 'warning').length;
    return h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [
        h('h3', { text: '前置条件实现（Gate：lazy / preview）' }),
        h('span', { class: 'grow' }),
        errCount ? h('span', { class: 'badge badge-err', text: `${errCount} 错误` }) : null,
        warnCount ? h('span', { class: 'badge badge-warn', text: `${warnCount} 警告` }) : null,
        button('编辑判定代码', () => openGateCodeEditor(effect), { size: 'sm', variant: 'primary' }),
      ]),
      h('div', { class: 'card-body stack' }, [
        h('div', { class: 'faint', text: '不绑定事件时机；由首个触发的子词条在对应作用域内一次性结算，结果缓存并透传 gateValue 给全部 then/else 子词条。' }),
        h('div', {}, [
          h('div', { class: 'faint mono', text: 'lazy（结算，可写状态 / 随机，须返回 { ok, value? }）' }),
          h('pre', { class: 'preview' }, highlightedCode(renderCodePreview(store.ws, effect.gate?.lazy || '// 空实现'))),
        ]),
        h('div', {}, [
          h('div', { class: 'faint mono', text: 'preview（可选，纯只读预览，须返回 { ok, value?, min?, max?, chance? }）' }),
          h('pre', { class: 'preview' }, highlightedCode(renderCodePreview(store.ws, effect.gate?.preview || '// 未配置只读预览'))),
        ]),
        diags.length ? h('div', { class: 'stack' }, diags.map((d) => h('div', {
          class: `hint ${d.severity === 'error' ? 'text-error' : ''}`,
          text: `[${d.scope}] ${d.message}`,
        }))) : null,
      ]),
    ]);
  }

  function openGateCodeEditor(effect) {
    const kind = store.ui.effectKindFilter;
    const draft = {
      lazy: effect.gate?.lazy || '',
      preview: effect.gate?.preview || '',
    };
    const modal = openModal({ title: `编辑前置条件代码：${effectDescription(effect)}`, width: 760 });
    const diagBox = h('div', { class: 'stack' });
    const refreshDiags = () => {
      const candidate = createEffect({ ...effect, role: 'gate', gate: { ...draft } }, kind);
      const diags = validateEffect(store.ws, candidate, kind).filter((d) => String(d.scope || '').startsWith('gate'));
      diagBox.replaceChildren(...diags.map((d) => h('div', {
        class: `hint ${d.severity === 'error' ? 'text-error' : ''}`,
        text: `[${d.scope}] ${d.message}`,
      })));
      saveBtn.disabled = diags.some((d) => d.severity === 'error');
    };
    const saveBtn = button('保存', () => {
      effectMutate((target) => {
        target.role = 'gate';
        target.gate = { lazy: draft.lazy, preview: draft.preview };
        target.blocks = [];
      }, true, '编辑前置条件代码');
      modal.close();
    }, { variant: 'primary' });
    modal.body.append(
      h('div', { class: 'stack' }, [
        field('结算代码（lazy，返回 { ok: true, value? } 或 { ok: false }）', textareaInput(draft.lazy, (v) => {
          draft.lazy = v;
          refreshDiags();
        }, { rows: 6, class: 'textarea mono' })),
        field('只读预览代码（preview，可选，禁止写状态与随机）', textareaInput(draft.preview, (v) => {
          draft.preview = v;
          refreshDiags();
        }, { rows: 4, class: 'textarea mono' })),
        diagBox,
      ]),
    );
    modal.foot.append(button('取消', () => modal.close()), saveBtn);
    refreshDiags();
  }

  function blocksEditor(effect) {
    const wrap = h('div', { class: 'stack' });
    if (!(effect.blocks || []).length) {
      wrap.append(h('div', { class: 'faint', text: '还没有实现。点右上角「+ 添加事件代码块」，选一个事件后开始写代码。' }));
      return wrap;
    }
    effect.blocks.forEach((block, idx) => {
      wrap.append(blockCard(effect, block, idx));
    });
    return wrap;
  }

  function blockCard(effect, block, idx) {
    const hook = (store.ws.hooks || []).find((item) => item.code === block.hookCode) || null;
    const argsText = formatHookArgs(hook, block.hookArgs);
    return h('div', { class: 'card effect-block-card' }, [
      h('div', { class: 'card-head' }, [
        h('span', { class: 'badge', text: '#' + (idx + 1) }),
        h('span', { class: 'mono', text: '#' + (block.hookCode || '未选事件') + (argsText ? `(${argsText})` : '') }),
        h('span', { class: 'grow' }),
        button('编辑', () => openCustomEffectEditor(store, effect.key, block.id, { effectMode: true }), { size: 'sm' }),
        button('删除', () => {
          const blocks = effect.blocks.filter(item => item.id !== block.id);
          const issue = !blocks.length && effectGroupIssue(effect, store.ui.effectKindFilter, blocks);
          if (issue) { store.setMessage(issue, 'error'); return; }
          effectMutate(target => { target.blocks = blocks; }, true, '删除代码块');
        }, { size: 'sm', variant: 'danger' }),
      ]),
      h('div', { class: 'card-body' }, [
        h('div', {
          class: 'faint',
          text: Object.entries(resolveHookArgs(hook, block.hookArgs))
            .filter(([, value]) => value !== '' && value !== undefined)
            .map(([key, value]) => key + '=' + value)
            .join(' · '),
        }),
        h('pre', { class: 'preview' }, highlightedCode(renderCodePreview(store.ws, block.code || '// 空实现'))),
      ]),
    ]);
  }

  function addBlock(effectId) {
    openCustomEffectEditor(store, effectId, null, { effectMode: true });
  }

  function usageBadge(effect) {
    const count = referenceCounts.effects.get(effect.key) || 0;
    return h('button', { type: 'button', class: `badge usage-badge ${count ? 'badge-accent' : ''}`,
      text: `${count} 处效果应用引用`, title: '查看具体引用位置',
      onclick: () => openDefinitionUsages(store, 'effects', effect) });
  }

  function duplicate(effect) {
    const copy = JSON.parse(JSON.stringify(effect));
    copy.id = makeId('effect');
    delete copy.reviewed;
    delete copy.stability;
    copy.key = uniqueEffectKey(`${effect.key || 'effect'}_copy`, allEffects(store.ws));
    copy.name = `${effect.name} 副本`;
    copy.blocks = (copy.blocks || []).map((b) => ({ ...b, id: makeId('block') }));
    copy.params = (copy.params || []).map((p) => ({ ...p, id: makeId('param') }));
    insertEffect(copy, '复制词条');
  }

  function insertEffect(effect, label) {
    const selected = store.ui.effectStabilityFilter;
    if (selected.length && !selected.includes('default')) {
      store.setUi({ effectStabilityFilter: [...selected, 'default'] }, { structural: false });
    }
    store.update(ws => { effectsOf(ws).push(effect); }, { label });
    store.setUi({ selectedEffectId: effect.key });
  }

  function removeEffect(effect) {
    const used = (store.ws.objects || []).reduce((n, o) => {
      let c = 0;
      for (const i of o.effects || []) {
        if (i.effect === effect.key) c += 1;
        for (const branch of ['then', 'else']) {
          for (const child of i[branch] || []) if (child.effect === effect.key) c += 1;
        }
      }
      return n + c;
    }, 0);
    const tip = used ? `\n注意：有 ${used} 处效果应用引用，删除后会变成错误引用。` : '';
    if (!window.confirm(`确定删除词条「${effectDescription(effect)}」？${tip}\n可以用 Ctrl+Z 撤销。`)) return;
    store.update((ws) => {
      const effects = effectsOf(ws);
      const index = effects.findIndex(item => item.key === effect.key);
      if (index >= 0) effects.splice(index, 1);
    }, { label: '删除词条' });
  }
}

export function unmount() { disposeList?.(); disposeList = null; }

export default { mount, unmount };
