import { createInstance, validateInstance, paramAllowsNegative, effectsForObject, paramDefaultValue, effectDescription, effectOutcomeKey, effectKindForObject } from '../model.js';
import { h, field, button, textInput, matchesSearch } from './dom.js';
import { openModal } from './modal.js';
import { createVirtualList, effectOutcomeRows } from './virtual-list.js';
import { paramInput } from './param-input.js';
import { effectOutcomeCard, effectReferenceCounts } from './effect-outcome.js';

export function openInstanceEditor(store, objectKey, instanceIndex = null) {
  const object = store.ws.objects.find((o) => o.key === objectKey);
  const kind = effectKindForObject(object);
  const original = instanceIndex === null ? null : object?.effects[instanceIndex];
  const draft = original ? structuredClone(original) : createInstance({ effect: '', args: {} });
  let virtual;
  const modal = openModal({ title: original ? '编辑词条引用' : '引用词条', width: 920, onClose: () => virtual?.dispose() });
  const tree = h('div', { class: 'list instance-editor-tree' });
  const form = h('div', { class: 'stack instance-editor-form' });
  let keyword = '';
  let outcomeRows = [];
  let referenceCounts;
  const available = () => effectsForObject(store.ws, object);
  const hasErrors = () => validateInstance(store.ws, draft, object).some((item) => item.severity === 'error');
  const save = button('保存', () => {
    if (!available().some((e) => e.key === draft.effect) || hasErrors()) return;
    store.update((ws) => {
      const target = ws.objects.find((o) => o.key === objectKey);
      if (!target) return;
      if (original) {
        if (instanceIndex < target.effects.length) target.effects[instanceIndex] = structuredClone(draft);
      } else target.effects.push(structuredClone(draft));
    }, { label: original ? '编辑词条引用' : '引用词条' });
    modal.close();
  }, { variant: 'primary', disabled: !draft.effect });
  function renderForm() {
    form.replaceChildren();
    const effect = available().find((e) => e.key === draft.effect);
    save.disabled = !effect || hasErrors();
    if (!effect) { form.append(h('div', { class: 'faint', text: '请从左侧选择词条' })); return; }
    form.append(h('h3', { text: effectDescription(effect) }));
    for (const p of effect.params || []) {
      const value = draft.args[p.key] ?? '';
      const set = (v) => { draft.args[p.key] = v; save.disabled = hasErrors(); };
      const input = paramInput(store.ws, p, value, set, { signed: paramAllowsNegative(effect, p) });
      form.append(field(`${p.key}${p.unit ? `（${p.unit}）` : ''}`, input));
    }
  }
  function renderTree(resetScroll = false) {
    referenceCounts = effectReferenceCounts(store.ws);
    const effects = available();
    const matching = effects.filter(e => matchesSearch(`${e.key || ''} ${e.name || ''} ${effectDescription(e)}`, keyword));
    outcomeRows = effectOutcomeRows(matching, effects, kind);
    tree.dataset.totalItems = String(matching.length);
    virtual.setItems(outcomeRows, { resetScroll });
    if (!matching.length) tree.querySelector('.virtual-list-window').append(h('span', { class: 'faint', text: '没有匹配词条' }));
  }
  function selectEffect(effect) {
    if (draft.effect !== effect.key) {
      const previous = available().find(item => item.key === draft.effect);
      const sameOutcome = effectOutcomeKey(effect, kind) === effectOutcomeKey(previous, kind);
      const values = draft.args;
      draft.effect = effect.key;
      draft.args = Object.fromEntries(effect.params.map(param => [param.key,
        sameOutcome && effect.name.includes(param.key) && previous.params.some(item => item.key === param.key && item.type === param.type)
          ? values[param.key] ?? paramDefaultValue(store.ws, param) : paramDefaultValue(store.ws, param)]));
    }
    renderTree();
    renderForm();
    [...tree.querySelectorAll('[data-effect-key]')].find(element => element.dataset.effectKey === draft.effect)?.focus({ preventScroll: true });
  }
  modal.body.classList.add('instance-editor-modal-body');
  modal.body.append(h('div', { class: 'instance-editor-layout' }, [
    h('div', { class: 'instance-editor-pane instance-editor-pane-left' }, [
      textInput('', (v) => { keyword = v; renderTree(true); }, { placeholder: '搜索词条名、描述…（| 或，& 且）' }),
      tree,
    ]),
    h('div', { class: 'instance-editor-pane instance-editor-pane-right' }, [form]),
  ]));
  modal.foot.append(button('取消', () => modal.close()), save);
  virtual = createVirtualList(tree, { scroller: tree,
    renderRow: row => effectOutcomeCard(row, { selectedKey: draft.effect, onSelect: selectEffect, referenceCounts }),
    height: () => 90, measure: true });
  renderTree();
  virtual.ensureIndex(outcomeRows.findIndex(row => row.variants.some(effect => effect.key === draft.effect)));
  renderForm();
}
