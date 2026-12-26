import { createInstance, validateInstance, paramAllowsNegative, effectsForObject, paramDefaultValue, effectDescription, effectOutcomeKey, effectKindForObject, findEffect, isGateEffect, GATE_VALUE_TOKEN, GATE_VALUE_LABEL } from '../model.js';
import { h, field, button, textInput, matchesSearch } from './dom.js';
import { openModal } from './modal.js';
import { createVirtualList, effectOutcomeRows } from './virtual-list.js';
import { paramInput } from './param-input.js';
import { effectOutcomeCard, effectReferenceCounts } from './effect-outcome.js';

export function openInstanceEditor(store, objectKey, instanceIndex = null, branchOpts = null) {
  const object = store.ws.objects.find((o) => o.key === objectKey);
  const kind = effectKindForObject(object);
  const inGate = Boolean(branchOpts?.branch);
  const parentInst = inGate && instanceIndex !== null ? object?.effects[instanceIndex] : null;
  const parentEff = parentInst ? findEffect(store.ws, parentInst.effect) : null;
  const gateTiming = parentEff?.timing || 'any';
  const original = inGate
    ? (branchOpts.childIndex === null ? null : parentInst?.[branchOpts.branch]?.[branchOpts.childIndex] || null)
    : (instanceIndex === null ? null : object?.effects[instanceIndex]);
  const draft = original ? structuredClone(original) : createInstance({ effect: '', args: {} });
  let virtual;
  const branchTitle = branchOpts?.branch === 'else' ? '失败时子词条' : '成功时子词条';
  const title = inGate ? (original ? `编辑${branchTitle}` : `添加${branchTitle}`) : (original ? '编辑词条引用' : '引用词条');
  const modal = openModal({ title, width: 920, onClose: () => virtual?.dispose() });
  const tree = h('div', { class: 'list instance-editor-tree' });
  const form = h('div', { class: 'stack instance-editor-form' });
  let keyword = '';
  let outcomeRows = [];
  let referenceCounts;
  const available = () => {
    const list = effectsForObject(store.ws, object);
    if (!inGate) return list;
    return list.filter((e) => {
      if (isGateEffect(e)) return false;
      if ((e.blocks || []).some((b) => b.hookCode === 'onPetAttr')) return false;
      if (gateTiming === 'hit' && (e.blocks || []).some((b) => b.hookCode !== 'onSkillDefault')) return false;
      return true;
    });
  };
  const validationOpts = inGate ? { inGate: true, gateTiming } : {};
  const hasErrors = () => validateInstance(store.ws, draft, object, validationOpts).some((item) => item.severity === 'error');
  const save = button('保存', () => {
    if (!available().some((e) => e.key === draft.effect) || hasErrors()) return;
    store.update((ws) => {
      const target = ws.objects.find((o) => o.key === objectKey);
      if (!target) return;
      if (inGate) {
        const parent = target.effects[instanceIndex];
        if (!parent) return;
        const list = (parent[branchOpts.branch] ||= []);
        if (original && branchOpts.childIndex !== null && branchOpts.childIndex < list.length) {
          list[branchOpts.childIndex] = structuredClone(draft);
        } else {
          list.push(structuredClone(draft));
        }
      } else if (original) {
        if (instanceIndex < target.effects.length) target.effects[instanceIndex] = structuredClone(draft);
      } else target.effects.push(structuredClone(draft));
    }, { label: title });
    modal.close();
  }, { variant: 'primary', disabled: !draft.effect });
  function renderForm() {
    form.replaceChildren();
    const effect = available().find((e) => e.key === draft.effect);
    save.disabled = !effect || hasErrors();
    if (!effect) { form.append(h('div', { class: 'faint', text: '请从左侧选择词条' })); return; }
    form.append(h('h3', { text: effectDescription(effect) }));
    if (isGateEffect(effect)) {
      form.append(h('div', { class: 'hint', text: '保存后可在效果卡片内继续添加「成功时」与「失败时」子词条。' }));
    }
    for (const p of effect.params || []) {
      const value = draft.args[p.key] ?? '';
      const set = (v) => { draft.args[p.key] = v; save.disabled = hasErrors(); };
      if (inGate && p.type === 'default') {
        const usingGateVal = String(value) === GATE_VALUE_TOKEN;
        const row = h('div', { class: 'row' });
        const ctrl = usingGateVal
          ? textInput(GATE_VALUE_TOKEN, () => {}, { disabled: true })
          : paramInput(store.ws, p, value, set, { signed: paramAllowsNegative(effect, p) });
        const toggleBtn = button(usingGateVal ? '改为数值' : GATE_VALUE_LABEL, () => {
          draft.args[p.key] = usingGateVal ? (paramDefaultValue(store.ws, p) || '') : GATE_VALUE_TOKEN;
          renderForm();
        }, { size: 'sm', variant: usingGateVal ? 'primary' : '', title: `绑定前置条件产出值 ${GATE_VALUE_TOKEN}` });
        row.append(ctrl, toggleBtn);
        form.append(field(`${p.key}${p.unit ? `（${p.unit}）` : ''}`, row));
      } else {
        const input = paramInput(store.ws, p, value, set, { signed: paramAllowsNegative(effect, p) });
        form.append(field(`${p.key}${p.unit ? `（${p.unit}）` : ''}`, input));
      }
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
      if (!isGateEffect(effect)) {
        delete draft.then;
        delete draft.else;
      }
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
