import { effectVariantLabels, effectDescription, effectOutcomeKey, EFFECT_KINDS } from '../model.js';
import { h } from './dom.js';

/** Count reference occurrences once per list render, including repeated uses and Gate then/else children. */
export function effectReferenceCounts(ws) {
  const counts = new Map();
  const bump = (key) => counts.set(key, (counts.get(key) || 0) + 1);
  for (const object of ws.objects || []) for (const item of object.effects || []) {
    if (item.effect !== undefined) {
      bump(item.effect);
      for (const branch of ['then', 'else']) {
        for (const child of item[branch] || []) {
          if (child.effect !== undefined) bump(child.effect);
        }
      }
    }
  }
  const outcomes = new Map();
  for (const { value, collection } of EFFECT_KINDS) {
    for (const effect of ws[collection]) {
      const key = effectOutcomeKey(effect, value);
      if (key) outcomes.set(key, (outcomes.get(key) || 0) + (counts.get(effect.key) || 0));
    }
  }
  return { effects: counts, outcomes };
}

export function effectReferenceBadge(count = 0) {
  return h('span', { class: 'effect-reference-count', text: String(count), title: `${count} 处效果引用`,
    'aria-label': `${count} 处效果引用` });
}

export function updateEffectOutcomeSelection(card, selectedKey) {
  let hasSelection = false;
  for (const tag of card.querySelectorAll('[data-effect-key]')) {
    const selected = tag.dataset.effectKey === selectedKey;
    tag.classList.toggle('active', selected);
    tag.setAttribute('aria-pressed', String(selected));
    hasSelection ||= selected;
  }
  card.classList.toggle('active', hasSelection);
}

/** Each label selects its own entry; presentation never combines their implementations. */
export function effectOutcomeCard(row, { selectedKey, onSelect, onTitle = onSelect, referenceCounts }) {
  const count = effect => referenceCounts?.effects.get(effect.key) || 0;
  const card = h('div', { class: 'effect-outcome-card', dataset: { effectOutcome: row.group } }, [
    h('button', { type: 'button', class: 'list-item effect-outcome-title',
      dataset: { outcomeHeader: row.group },
      onclick: () => {
        const activeKey = card.querySelector('.effect-condition-tag.active')?.dataset.effectKey;
        onTitle(row.baseEffect || row.variants.find(effect => effect.key === activeKey) || row.variants[0]);
      } }, [
      h('span', { class: 'effect-outcome-name', text: row.name }),
      effectReferenceBadge(referenceCounts?.outcomes.get(row.group)),
    ]),
    h('div', { class: 'effect-outcome-tags' }, row.variants.map(effect => h('button', {
      type: 'button', class: 'list-item effect-condition-tag',
      dataset: { effectKey: effect.key },
      title: effectDescription(effect),
      onclick: () => onSelect(effect),
    }, [
      h('span', { class: 'effect-condition-label' }, effectVariantLabels(effect).length
        ? effectVariantLabels(effect).flatMap((condition, index) => [
          index ? h('span', { class: 'effect-condition-operator', text: ' & ' }) : null, condition,
        ]) : [effect.role === 'gate' ? '前置 Gate' : '无额外条件']),
      effectReferenceBadge(count(effect)),
      effect.reviewed ? h('span', { class: 'reviewed-icon', text: '✓', title: '已人工确认' }) : null,
    ]))),
  ]);
  updateEffectOutcomeSelection(card, selectedKey);
  return card;
}
