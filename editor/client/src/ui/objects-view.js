/**
 * objects-view.js —— Part 4：技能 / 印记
 *   一个技能或印记 = 多个通用词条实例 + 多个自定义效果。
 *   自定义效果直接选择事件并写代码，右侧同时给出文本和生成的事件代码。
 */
import { createObject, createInstance, createBlock, renderInstance, renderObject, validateInstance, validateBlock, validateEffect, previewEffect, OBJECT_KINDS, PARAM_TYPES, isEnumType, paramOptions, effectsForObject, EFFECT_KINDS, effectKindForObject, paramDisplayValue, effectDescription, findEffect } from '../model.js';
import { getCompletions, diagnosticsFor } from '../completion.js';
import { h, field, button, empty, textInput, selectInput, searchableSelect, segmented, matchesSearch } from './dom.js';
import { createCodeEditor } from './code-editor.js';
import { highlightedCode } from './code-highlight.js';
import { openInstanceEditor } from './instance-editor.js';
import { openAiCompletion } from './ai-completion.js';
import { openCustomEffectEditor } from './custom-effect-editor.js';
import { openObjectEditor } from './object-editor.js';
import { reviewFilterButton, setReviewFilterButtonState, loadReviewFilter, saveReviewFilter } from './review-filter.js';
import { createVirtualList } from './virtual-list.js';

const searches = new Map();
let pendingEffectId = '';
const kindLabels = Object.fromEntries(OBJECT_KINDS.map(({ value, label }) => [value, label]));

function numberFromKey(key) {
  const match = /:(\d+)$/.exec(String(key || ''));
  return match ? Number(match[1]) : Infinity;
}

let disposeList = null;

export function mount(container, ctx) {
  const { store } = ctx;

  if (store.ui.objectKindFilter === 'pet') {
    const rows = (store.ws.monsters || []).map((pet) => h('tr', {}, [
      h('td', { text: String(pet.id) }),
      h('td', { text: String(pet.numbersId ?? '') }),
      h('td', { text: pet.emblem2Id ? `${pet.emblemId} / ${pet.emblem2Id}` : String(pet.emblemId ?? '') }),
      h('td', { text: String(pet.featureId ?? '') }),
      h('td', { text: pet.defName || '' }),
      h('td', { text: pet.features || '' }),
      h('td', { class: 'mono', text: (pet.moveIds || []).join(', ') }),
    ]));
    container.append(h('div', { class: 'panel-body' }, [
      h('div', { class: 'card' }, [
        h('div', { class: 'card-head' }, [h('h2', { text: '精灵' }), h('span', { class: 'faint', text: `${rows.length} 条` })]),
        h('div', { class: 'card-body table-scroll' }, [h('table', { class: 'data-table' }, [
          h('thead', {}, [h('tr', {}, ['ID', 'NumbersID', 'emblemID', 'featureId', '名称', 'Features', '技能 Move ID'].map((x) => h('th', { text: x })))]),
          h('tbody', {}, rows),
        ])]),
      ]),
    ]));
    return;
  }

  const listWrap = h('div', { class: 'list' });
  const editorWrap = h('div', { class: 'panel-body' });

  const kind = store.ui.objectKindFilter;
  let search = searches.get(kind) || '';
  let pendingOnly = loadReviewFilter(`objects:${kind}`);
  const kindLabel = kindLabels[kind] || '技能';
  const searchInput = textInput(search, (v) => {
    search = v;
    searches.set(kind, search);
    renderList(true);
  }, { placeholder: `搜索${kindLabel}…（| 或，& 且）`, class: 'search-input' });

  const pendingButton = reviewFilterButton(pendingOnly, () => {
    pendingOnly = !pendingOnly;
    saveReviewFilter(`objects:${kind}`, pendingOnly);
    setReviewFilterButtonState(pendingButton, pendingOnly);
    syncPendingSelection();
    renderList(true);
    renderEditor();
  });

  const left = h('div', { class: 'panel object-list-panel' }, [
    h('div', { class: 'panel-head' }, [
      h('h2', { text: kindLabel }),
      h('span', { class: 'grow' }),
      pendingButton,
      button('↕ 排序', () => {
        store.update((ws) => {
          const sorted = ws.objects.filter((object) => object.kind === kind).sort((a, b) => String(a.key).localeCompare(String(b.key)));
          let index = 0;
          ws.objects = ws.objects.map((object) => object.kind === kind ? sorted[index++] : object);
        }, { label: `按字符顺序排序${kindLabel}` });
      }, { size: 'sm', title: '按唯一标识的字符顺序排序' }),
      button('+ 新建', () => {
        const used = store.ws.objects.filter((object) => object.kind === kind).map((object) => numberFromKey(object.key)).filter(Number.isFinite);
        let next = Math.max(0, ...used) + 1;
        while (store.ws.objects.some((object) => object.key === `${kind}:${next}`)) next += 1;
        const obj = createObject({ kind, key: `${kind}:${next}`, name: `新${kindLabel}` });
        store.update((ws) => {
          ws.objects.push(obj);
        }, { label: `新建${kindLabel}` });
        store.setUi({ selectedObjectId: obj.key });
      }, { variant: 'primary', size: 'sm' }),
    ]),
    h('div', { class: 'toolbar' }, [
      searchInput,
    ]),
    h('div', { class: 'panel-body flush' }, [listWrap]),
  ]);

  const right = h('div', { class: 'panel' }, [
    h('div', { class: 'panel-head' }, [h('h2', { text: `${kindLabel}配置` })]),
    editorWrap,
  ]);

  container.append(h('div', { class: 'split-wide' }, [left, right]));

  const virtual = createVirtualList(listWrap, {
    renderRow: renderListItem, height: () => 44,
  });
  disposeList = () => virtual.dispose();

  if (pendingOnly) syncPendingSelection();
  renderList();
  renderEditor();

  listWrap.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (!event.target.closest('.list-item')) return;

    const list = visibleObjects();
    if (!list.length) return;
    const currentIndex = list.findIndex((obj) => obj.key === store.ui.selectedObjectId);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex = currentIndex < 0
      ? (direction > 0 ? 0 : list.length - 1)
      : Math.max(0, Math.min(list.length - 1, currentIndex + direction));
    event.preventDefault();
    if (nextIndex === currentIndex) return;

    selectListObject(list[nextIndex].key);
  });

  function selectListObject(key) {
    if (store.ui.selectedObjectId !== key) {
      store.setUi({ selectedObjectId: key }, { structural: false });
      renderList();
      renderEditor();
    }
    virtual.ensureIndex(visibleObjects().findIndex((item) => item.key === key));
    listWrap.querySelector('.list-item.active')?.focus({ preventScroll: true });
  }

  function syncPendingSelection() {
    const visible = visibleObjects();
    if (visible.length && !visible.some((object) => object.key === store.ui.selectedObjectId)) {
      store.setUi({ selectedObjectId: visible[0].key }, { structural: false });
    }
  }

  function visibleObjects() {
    const ws = store.ws;
    const filter = store.ui.objectKindFilter;
    return (ws.objects || []).filter((o) => {
      if (o.kind !== filter) return false;
      if (pendingOnly && o.reviewed === true) return false;
      return matchesSearch(`${o.name} ${o.key || ''} ${o.flavor || ''} ${o.tips || ''}`, search);
    });
  }

  function renderList(resetScroll = false) {
    const list = visibleObjects();
    virtual.setItems(list, { resetScroll });
    if (!list.length) listWrap.querySelector('.virtual-list-window').append(empty(pendingOnly ? '没有待确认项' : '没有匹配项'));
  }

  function renderListItem(obj) {
    const current = store.ui['selectedObjectId'];

    const effects = obj.effects || [];
    const referenceCount = effects.filter((item) => item.effect !== undefined).length;
    const customCount = effects.length - referenceCount;
    const problems = effects.reduce((n, item) => n + (item.effect !== undefined
      ? instanceDiagnostics(item, obj).length
      : customEffectDiagnostics(item, obj).length), 0);
    return h('button', {
        class: `list-item ${obj.key === current ? 'active' : ''}`,
        dataset: { objectKey: obj.key },
        title: `${obj.key} ${obj.name}`,
        onclick: () => selectListObject(obj.key),
      }, [
        h('span', { class: 'row' }, [
          h('span', { class: 'badge', text: obj.key || '—' }),
          h('span', { text: obj.name || '(未命名)' }),
          h('span', { class: 'grow' }),
          problems ? h('span', { class: 'badge badge-warn', text: `${problems}` }) : null,
          referenceCount ? h('span', { class: 'badge badge-ok object-effect-count', text: String(referenceCount), title: '引用词条数量', 'aria-label': `引用词条 ${referenceCount} 个` }) : null,
          customCount ? h('span', { class: 'badge badge-custom object-effect-count', text: String(customCount), title: '自定义效果数量', 'aria-label': `自定义效果 ${customCount} 个` }) : null,
          obj.reviewed ? h('span', { class: 'reviewed-icon', text: '✓', title: '已人工确认', 'aria-label': '已人工确认' }) : null,
        ]),
    ]);
  }

  function currentObject() {
    const object = (store.ws.objects || []).find((o) => o.key === store.ui.selectedObjectId) || null;
    return pendingOnly && object?.reviewed ? null : object;
  }

  function objMutate(fn, structural = false, label = '') {
    const run = (ws) => {
      const obj = (ws.objects || []).find((o) => o.key === store.ui.selectedObjectId);
      if (obj) fn(obj, ws);
    };
    if (structural) store.update(run, { label });
    else store.patch(run);
  }

  function hookArgsFor(hook) {
    const hookArgs = {};
    for (const p of hook?.params || []) hookArgs[p.key] = p.defaultValue || (isEnumType(p.type) ? paramOptions(store.ws, p)?.[0]?.key || '' : '');
    return hookArgs;
  }

  function instanceDiagnostics(inst, obj) {
    const ws = store.ws;
    const out = [];
    const effect = findEffect(ws, inst.effect);
    out.push(...validateInstance(ws, inst, obj));
    if (effect) {
      out.push(...validateEffect(ws, effect));
    }
    return out;
  }

  function customEffectDiagnostics(effect, object) {
    return validateBlock(store.ws, null, effect, { object });
  }

  function renderEditor() {
    editorWrap.innerHTML = '';
    const obj = currentObject();
    if (!obj) {
      editorWrap.append(empty(`左侧选择一个${kindLabel}，或新建一个`));
      return;
    }

    const outputBox = h('div', { class: 'preview preview-output' });
    const refreshOutput = () => {
      const output = renderObject(store.ws, currentObject()) || '(空)';
      outputBox.replaceChildren(...highlightedCode(output));
    };

    const effectsBox = h('div', { class: 'stack' });
    const uses = effectsForObject(store.ws, obj);
    const effectLabel = EFFECT_KINDS.find(item => item.value === effectKindForObject(obj)).label;
    if (!(obj.effects || []).length) {
      effectsBox.append(h('div', { class: 'faint', text: uses.length ? '还没有效果。可以引用词条，或直接新建自定义效果。' : `还没有${effectLabel}，请先到「扩展定义 → ${effectLabel}」里创建；也可以直接新建自定义效果。` }));
    } else {
      obj.effects.forEach((item, idx) => effectsBox.append(item.effect !== undefined
        ? instanceCard(obj, item, idx, refreshOutput)
        : customEffectCard(obj, item, idx, refreshOutput)));
    }

    const reviewed = obj.reviewed === true;
    const reviewedToggle = h('button', {
      type: 'button',
      class: `review-toggle${reviewed ? ' is-reviewed' : ''}`,
      title: reviewed ? '取消人工确认' : '标记为人工确认',
      'aria-label': reviewed ? '取消人工确认' : '标记为人工确认',
      'aria-pressed': String(reviewed),
      onclick: () => {
        const nextReviewed = obj.reviewed !== true;
        const items = nextReviewed ? visibleObjects() : [];
        const currentIndex = items.findIndex((item) => item.key === obj.key);
        objMutate((target) => {
          if (nextReviewed) target.reviewed = true;
          else delete target.reviewed;
        });
        reviewedToggle.classList.toggle('is-reviewed', nextReviewed);
        reviewedToggle.title = nextReviewed ? '取消人工确认' : '标记为人工确认';
        reviewedToggle.setAttribute('aria-label', reviewedToggle.title);
        reviewedToggle.setAttribute('aria-pressed', String(nextReviewed));
        renderList();
        if (nextReviewed) {
          const nextObject = [...items.slice(currentIndex + 1), ...items.slice(0, currentIndex)]
            .find((item) => item.key !== obj.key && item.reviewed !== true);
          if (nextObject) selectListObject(nextObject.key);
          else { store.setMessage('当前筛选列表中的项目已全部确认', 'ok', false); renderEditor(); }
        }
      },
    }, [h('span', { class: 'review-toggle-icon', text: '✓', 'aria-hidden': 'true' })]);

    editorWrap.append(
      h('div', { class: 'stack' }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', {
              class: kind === 'skill' ? 'skill-config-title' : '',
              text: obj.name || '(未命名)',
              title: obj.name || '(未命名)',
            }),
            reviewedToggle,
            h('span', { class: 'grow' }),
            button('编辑', () => openObjectEditor(store, obj.key), { size: 'sm' }),
            button('删除', () => removeObject(obj), { variant: 'danger', size: 'sm' }),
          ]),
          h('div', { class: 'card-body' }, [
            h('div', { class: 'field-grid' }, [
              field('名称', h('span', { text: obj.name || '—' })),
              field('唯一标识', h('span', { class: 'mono', text: obj.key || '—' })),
            ]),
            obj.flavor ? field('风味描述', h('span', { class: 'faint', style: 'white-space:pre-line', text: obj.flavor })) : null,
            field('说明', h('span', { style: 'white-space:pre-line', text: obj.tips || '—' })),
          ]),
        ]),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [
            h('h3', { text: '效果编辑' }),
            h('span', { class: 'grow' }),
            button('AI 补全', () => openAiCompletion(store, obj.key), { size: 'sm' }),
            button('+ 引用词条', () => openInstanceEditor(store, obj.key), { variant: 'primary', size: 'sm' }),
            button('+ 自定义效果', () => addCustomEffect(), { size: 'sm' }),
          ]),
          h('div', { class: 'card-body' }, [effectsBox]),
        ]),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [h('h3', { text: '生成结果（文本预览）' })]),
          h('div', { class: 'card-body' }, [outputBox]),
        ]),
      ]),
    );
    refreshOutput();
  }

  function instanceCard(obj, inst, idx, refreshOutput) {
    const ws = store.ws;
    const effect = findEffect(ws, inst.effect) || null;
    const diags = instanceDiagnostics(inst, obj);

    const paramKeys = (effect?.params || []).map((p) => p.key).filter(Boolean).sort((a, b) => b.length - a.length);
    const namePattern = paramKeys.length ? new RegExp(paramKeys.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') : null;
    const instanceName = h('span', { class: 'instance-name' });
    const name = effect ? effectDescription(effect) : '词条已删除';
    let offset = 0;
    if (namePattern) {
      for (const match of name.matchAll(namePattern)) {
        instanceName.append(document.createTextNode(name.slice(offset, match.index)));
        const key = match[0];
        const param = effect.params.find((p) => p.key === key);
        const rawValue = String(inst.args[key] ?? param.defaultValue ?? key);
        instanceName.append(h('span', {
          class: 'instance-param',
          text: paramDisplayValue(ws, param, rawValue),
          title: `参数 ${key}`,
        }));
        offset = match.index + key.length;
      }
    }
    instanceName.append(document.createTextNode(name.slice(offset)));

    const card = h('div', { class: 'card instance-card', style: { background: 'var(--bg-raise)' } }, [
      h('div', { class: 'card-head' }, [
        h('span', { class: 'badge', text: `#${idx + 1}` }),
        instanceName,
        h('span', { class: 'grow' }),
        diags.filter((d) => d.severity === 'error').length ? h('span', { class: 'badge badge-err', text: `${diags.filter((d) => d.severity === 'error').length} 错误` }) : null,
        diags.filter((d) => d.severity === 'warning').length ? h('span', { class: 'badge badge-warn', text: `${diags.filter((d) => d.severity === 'warning').length} 警告` }) : null,
        button('编辑', () => openInstanceEditor(store, obj.key, idx), { size: 'sm' }),
        button('✕', () => objMutate((o) => { o.effects.splice(idx, 1); }, true, '删除词条引用'), { size: 'sm', variant: 'danger' }),
      ]),
    ]);
    return card;
  }

  function addCustomEffect() {
    const obj = currentObject();
    if (obj) openCustomEffectEditor(store, obj.key, null, { objectMode: true });
  }

  function customEffectCard(obj, effect, idx) {
    return h('div', { class: 'card custom-effect-card' }, [
      h('div', { class: 'card-head' }, [
        h('span', { class: 'badge', text: '自定义 #' + (idx + 1) }),
        h('span', { class: 'mono', text: '#' + (effect.hookCode || '未选事件') }),
        h('span', { class: 'grow' }),
        button('编辑', () => openCustomEffectEditor(store, obj.key, idx, { objectMode: true }), { size: 'sm' }),
        button('✕', () => objMutate((o) => { o.effects.splice(idx, 1); }, true, '删除自定义效果'), { size: 'sm', variant: 'danger' }),
      ]),
      h('div', { class: 'card-body' }, [
        h('div', { class: 'faint', text: Object.entries(effect.hookArgs || {}).map(([key, value]) => key + '=' + value).join(' · ') }),
        h('pre', { class: 'preview' }, highlightedCode(effect.code || '// 空实现')),
      ]),
    ]);
  }

  function removeObject(obj) {
    if (!window.confirm(`确定删除「${obj.name}」？可以用 Ctrl+Z 撤销。`)) return;
    store.update((ws) => {
      ws.objects = ws.objects.filter((o) => o.key !== obj.key);
    }, { label: `删除${kindLabel}` });
  }
}

export function unmount() {
  disposeList?.(); disposeList = null;
  pendingEffectId = '';
}

export default { mount, unmount };
