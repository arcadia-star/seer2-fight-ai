import { h, field, button, textInput, textareaInput } from './dom.js';
import { openModal } from './modal.js';
import { OBJECT_KINDS, allEffects } from '../model.js';

export function openObjectEditor(store, objectKey) {
  const object = store.ws.objects.find((item) => item.key === objectKey);
  if (!object) return;
  const draft = structuredClone(object);
  const kindLabel = OBJECT_KINDS.find((kind) => kind.value === object.kind)?.label || '效果应用';
  const modal = openModal({ title: `编辑${kindLabel}`, width: 620 });
  const body = h('div', { class: 'stack' });
  const keyInput = textInput(draft.key || '', (value) => {
    const digits = value.replace(/\D/g, '');
    draft.key = digits ? `${object.kind}:${digits}` : '';
    keyInput.value = draft.key;
  }, { placeholder: `例如 ${object.kind}:${{ skill: '10001', buff: '03000', emblem: '300001', feature: '1001', item: '700001', weather: '20001', system: '101' }[object.kind]}` });
  const error = h('div', { class: 'faint' });
  error.hidden = true;
  body.append(
    field('名称', textInput(draft.name || '', (value) => { draft.name = value; }, { placeholder: '例如 拍打' })),
    field('唯一标识', keyInput),
    object.kind !== 'system'
      ? field('风味描述（可选）', textInput(draft.flavor || '', (value) => { draft.flavor = value; }, { placeholder: '例如 冲向对手进行拍打攻击' }))
      : null,
    field('说明（实际效果）', textareaInput(draft.tips || '', (value) => { draft.tips = value; }, { rows: 3 })),
    error,
  );
  modal.body.append(body);
  modal.foot.append(
    button('取消', () => modal.close()),
    button('保存', () => {
      if (object.kind === 'buff') draft.key = draft.key.replace(/^buff:(\d+)$/, (_, digits) => `buff:${digits.padStart(5, '0')}`);
      if (!draft.key || store.ws.objects.some((item) => item.key === draft.key && item.key !== objectKey)) {
        error.textContent = draft.key ? '唯一标识已存在' : '请输入唯一标识';
        error.hidden = false;
        return;
      }
      store.update((ws) => {
        const target = ws.objects.find((item) => item.key === objectKey);
        if (!target) return;
        Object.assign(target, draft);
        if (draft.key !== objectKey) {
          const renameValues = (values) => {
            for (const [key, value] of Object.entries(values || {})) {
              if (value === objectKey) values[key] = draft.key;
            }
          };
          for (const effect of allEffects(ws)) for (const block of effect.blocks || []) renameValues(block.hookArgs);
          for (const item of ws.objects) {
            for (const effect of item.effects || []) {
              if (effect.effect !== undefined) {
                renameValues(effect.args);
                for (const branch of ['then', 'else']) {
                  for (const child of effect[branch] || []) renameValues(child.args);
                }
              } else renameValues(effect.hookArgs);
            }
          }
        }
      }, { label: `编辑${kindLabel}信息` });
      store.setUi({ selectedObjectId: draft.key });
      modal.close();
    }, { variant: 'primary' }),
  );
}
