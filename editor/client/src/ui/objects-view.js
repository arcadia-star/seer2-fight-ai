/**
 * objects-view.js —— Part 4：技能 / 印记
 *   一个技能或印记 = 多个通用词条实例 + 多个自定义效果。
 *   自定义效果直接选择事件并写代码，右侧同时给出文本和生成的事件代码。
 */
import { createObject, createInstance, createBlock, renderInstance, renderObject, validateInstance, validateBlock, validateEffect, previewEffect, OBJECT_KINDS, PARAM_TYPES, isEnumType, paramOptions, effectsForObject, EFFECT_KINDS, effectKindForObject, paramDisplayValue, effectDescription, findEffect, promoteCustomBlockToEffect, isGateEffect, GATE_VALUE_TOKEN, GATE_VALUE_LABEL } from '../model.js';
import { getCompletions, diagnosticsFor } from '../completion.js';
import { h, field, button, empty, textInput, selectInput, searchableSelect, segmented, matchesSearch } from './dom.js';
import { createCodeEditor } from './code-editor.js';
import { highlightedCode } from './code-highlight.js';
import { openInstanceEditor } from './instance-editor.js';
import { openAiCompletion } from './ai-completion.js';
import { openCustomEffectEditor } from './custom-effect-editor.js';
import { openObjectEditor } from './object-editor.js';
import { reviewFilterButton, setReviewFilterButtonState, loadReviewFilter, saveReviewFilter, customFilterButton, setCustomFilterButtonState, loadCustomFilter, saveCustomFilter } from './review-filter.js';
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
      h('td', { text: pet.transformId ? String(pet.transformId) : '' }),
      h('td', { text: pet.defName || '' }),
      h('td', { text: pet.features || '' }),
      h('td', { class: 'mono', text: (pet.moveIds || []).join(', ') }),
    ]));
    container.append(h('div', { class: 'panel-body' }, [
      h('div', { class: 'card' }, [
        h('div', { class: 'card-head' }, [h('h2', { text: '精灵' }), h('span', { class: 'faint', text: `${rows.length} 条` })]),
        h('div', { class: 'card-body table-scroll' }, [h('table', { class: 'data-table' }, [
          h('thead', {}, [h('tr', {}, ['ID', 'NumbersID', 'emblemID', 'featureId', 'transformId', '名称', 'Features', '技能 Move ID'].map((x) => h('th', { text: x })))]),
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
  let customOnly = loadCustomFilter(`objects:${kind}`);
  const kindLabel = kindLabels[kind] || '技能';
  const hasCustomEffect = (obj) => (obj?.effects || []).some((item) => item.effect === undefined);
  const customTotalCount = () => (store.ws.objects || []).filter((o) => o.kind === kind && hasCustomEffect(o)).length;
  const searchInput = textInput(search, (v) => {
    search = v;
    searches.set(kind, search);
    renderList(true);
  }, { placeholder: `搜索${kindLabel}…（| 或，& 且）`, class: 'search-input' });

  const pendingButton = reviewFilterButton(pendingOnly, () => {
    pendingOnly = !pendingOnly;
    saveReviewFilter(`objects:${kind}`, pendingOnly);
    setReviewFilterButtonState(pendingButton, pendingOnly);
    syncVisibleSelection();
    renderList(true);
    renderEditor();
  });

  const customButton = customFilterButton(customOnly, () => {
    customOnly = !customOnly;
    saveCustomFilter(`objects:${kind}`, customOnly);
    setCustomFilterButtonState(customButton, customOnly, customTotalCount());
    syncVisibleSelection();
    renderList(true);
    renderEditor();
  }, customTotalCount());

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
    h('div', { class: 'toolbar object-list-tools' }, [
      searchInput,
      customButton,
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

  if (pendingOnly || customOnly) syncVisibleSelection();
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

  function syncVisibleSelection() {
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
      if (customOnly && !hasCustomEffect(o)) return false;
      return matchesSearch(`${o.name} ${o.key || ''} ${o.flavor || ''} ${o.tips || ''}`, search);
    });
  }

  function renderList(resetScroll = false) {
    setCustomFilterButtonState(customButton, customOnly, customTotalCount());
    const list = visibleObjects();
    virtual.setItems(list, { resetScroll });
    if (!list.length) {
      const msg = pendingOnly && customOnly
        ? '没有待确认且含自定义的项'
        : customOnly
          ? '没有含自定义效果的项'
          : pendingOnly
            ? '没有待确认项'
            : '没有匹配项';
      listWrap.querySelector('.virtual-list-window').append(empty(msg));
    }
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
    if (!object) return null;
    if (pendingOnly && object.reviewed) return null;
    if (customOnly && !hasCustomEffect(object)) return null;
    return object;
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
    for (const branch of ['then', 'else']) {
      for (const child of inst[branch] || []) {
        const childEff = child?.effect !== undefined ? findEffect(ws, child.effect) : null;
        if (childEff) out.push(...validateEffect(ws, childEff));
      }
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
      effectsBox.append(h('div', {
        class: 'faint',
        text: kind === 'system'
          ? '还没有效果。请添加自定义系统效果。'
          : uses.length
            ? `还没有效果。推荐优先「+ 引用词条」（词条作为规则防腐层），尽量避免直接写自定义代码。`
            : `还没有${effectLabel}，推荐先到「扩展定义 → ${effectLabel}」中沉淀通用词条后再引用。`,
      }));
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
            button('+ 自定义效果', () => addCustomEffect(), {
              size: 'sm',
              title: kind === 'system' ? '添加系统自定义效果' : '不推荐自定义代码，建议优先复用词条或抽离为词条',
            }),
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

  function renderInstanceLabel(ws, effect, inst) {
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
        const rawValue = String(inst.args?.[key] ?? param.defaultValue ?? key);
        const isGateVal = rawValue === GATE_VALUE_TOKEN;
        instanceName.append(h('span', {
          class: `instance-param${isGateVal ? ' instance-param-gate-value' : ''}`,
          text: isGateVal ? GATE_VALUE_LABEL : paramDisplayValue(ws, param, rawValue),
          title: isGateVal ? `参数 ${key} = ${GATE_VALUE_TOKEN}（引用前置条件产出值）` : `参数 ${key}`,
        }));
        offset = match.index + key.length;
      }
    }
    instanceName.append(document.createTextNode(name.slice(offset)));
    return instanceName;
  }

  function instanceCard(obj, inst, idx, refreshOutput) {
    const ws = store.ws;
    const effect = findEffect(ws, inst.effect) || null;
    const diags = instanceDiagnostics(inst, obj);
    const gate = isGateEffect(effect);
    const instanceName = renderInstanceLabel(ws, effect, inst);

    const children = [
      h('div', { class: 'card-head' }, [
        h('span', { class: 'badge', text: `#${idx + 1}` }),
        gate ? h('span', { class: 'badge badge-gate', text: effect.timing === 'hit' ? '前置 Gate · 命中' : '前置 Gate' }) : null,
        instanceName,
        h('span', { class: 'grow' }),
        diags.filter((d) => d.severity === 'error').length ? h('span', { class: 'badge badge-err', text: `${diags.filter((d) => d.severity === 'error').length} 错误` }) : null,
        diags.filter((d) => d.severity === 'warning').length ? h('span', { class: 'badge badge-warn', text: `${diags.filter((d) => d.severity === 'warning').length} 警告` }) : null,
        button('编辑', () => openInstanceEditor(store, obj.key, idx), { size: 'sm' }),
        button('✕', () => objMutate((o) => { o.effects.splice(idx, 1); }, true, '删除词条引用'), { size: 'sm', variant: 'danger' }),
      ]),
    ];

    if (gate || inst.then?.length || inst.else?.length) {
      const renderBranch = (branchKey, label) => {
        const list = inst[branchKey] || [];
        return h('div', { class: `gate-branch gate-branch-${branchKey}` }, [
          h('div', { class: 'gate-branch-head' }, [
            h('span', { class: `badge ${branchKey === 'then' ? 'badge-ok' : 'badge-custom'}`, text: label }),
            h('span', { class: 'grow' }),
            button(`+ ${label}效果`, () => openInstanceEditor(store, obj.key, idx, { branch: branchKey, childIndex: null }), { size: 'sm' }),
          ]),
          list.length
            ? h('div', { class: 'stack gate-branch-list' }, list.map((child, cIdx) => {
              const childEff = child?.effect !== undefined ? findEffect(ws, child.effect) : null;
              const childDiags = validateInstance(ws, child, obj, { inGate: true, gateTiming: effect?.timing || 'any' });
              const cErr = childDiags.filter((d) => d.severity === 'error').length;
              const cWarn = childDiags.filter((d) => d.severity === 'warning').length;
              return h('div', { class: 'gate-child-row' }, [
                h('span', { class: 'badge', text: `${cIdx + 1}` }),
                renderInstanceLabel(ws, childEff, child),
                h('span', { class: 'grow' }),
                cErr ? h('span', { class: 'badge badge-err', text: `${cErr} 错误` }) : null,
                cWarn ? h('span', { class: 'badge badge-warn', text: `${cWarn} 警告` }) : null,
                button('编辑', () => openInstanceEditor(store, obj.key, idx, { branch: branchKey, childIndex: cIdx }), { size: 'sm' }),
                button('✕', () => objMutate((o) => {
                  const parent = o.effects[idx];
                  if (!parent || !Array.isArray(parent[branchKey])) return;
                  parent[branchKey].splice(cIdx, 1);
                  if (!parent[branchKey].length) delete parent[branchKey];
                }, true, `删除${label}子效果`), { size: 'sm', variant: 'danger' }),
              ]);
            }))
            : h('div', { class: 'faint gate-branch-empty', text: `暂无${label}子效果` }),
        ]);
      };
      children.push(h('div', { class: 'card-body gate-branches' }, [
        renderBranch('then', '成功时'),
        renderBranch('else', '失败时'),
      ]));
    }

    return h('div', { class: `card instance-card${gate ? ' instance-card-gate' : ''}`, style: { background: 'var(--bg-raise)' } }, children);
  }

  function addCustomEffect() {
    const obj = currentObject();
    if (obj) openCustomEffectEditor(store, obj.key, null, { objectMode: true });
  }

  function promoteCustomEffect(obj, idx) {
    let created = null;
    store.update((ws) => {
      created = promoteCustomBlockToEffect(ws, obj.key, idx);
    }, { label: '抽离为词条' });
    if (created) {
      store.setMessage(`已抽离为词条「${created.name}」(${created.key})，可到词条库中继续参数化复用`, 'ok', false);
    }
  }

  function customEffectCard(obj, effect, idx) {
    const canPromote = obj.kind !== 'system';
    return h('div', { class: 'card custom-effect-card' }, [
      h('div', { class: 'card-head' }, [
        h('span', { class: 'badge', text: '自定义 #' + (idx + 1) }),
        canPromote ? h('span', { class: 'badge badge-warn', text: '不推荐自定义 · 建议抽离为词条', title: '词条是规则防腐层，建议优先选用词条或点击右侧按钮抽离为词条' }) : null,
        h('span', { class: 'mono', text: '#' + (effect.hookCode || '未选事件') }),
        h('span', { class: 'grow' }),
        canPromote ? button('抽离为词条', () => promoteCustomEffect(obj, idx), { size: 'sm', variant: 'primary' }) : null,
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
