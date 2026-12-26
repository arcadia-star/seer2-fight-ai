import { createBlock, paramDefaultValue, codeReferenceHints, effectGroup, effectGroupIssue, effectKind, findEffect } from '../model.js';
import { getCompletions, diagnosticsFor } from '../completion.js';
import { h, field, button, selectInput } from './dom.js';
import { openModal } from './modal.js';
import { createCodeEditor } from './code-editor.js';
import { paramInput } from './param-input.js';
import { isAttributeRegistrationHook } from '../skill-attributes.js';
import {
  buffChangeOptions, resolveHookArgs, BUFF_CHANGE_DEFAULTS,
  BUFF_CHANGE_HOOK, DAMAGE_ATTR_DEFAULTS, DAMAGE_ATTR_HOOK, PET_ATTR_HOOK, PET_CHANGE_DEFAULTS,
  PET_CHANGE_HOOK, SKILL_DAMAGE_CALC_CHANNELS, SKILL_DAMAGE_STAGES,
  SKILL_DEFAULT_HOOK, STATE_CHANGE_DEFAULTS, STATE_CHANGE_HOOK, TURN_END_HOOK, TURN_START_HOOK,
  MOVE_START_HOOK, MOVE_END_HOOK, skillEventTargets,
} from '../event-types.js';

export function openCustomEffectEditor(store, objectId, itemIndex = null, { effectMode = false, objectMode = false } = {}) {
  const effectsKey = effectMode ? 'blocks' : objectMode ? 'effects' : 'customEffects';
  const label = effectMode ? '词条实现' : '自定义效果';
  const findTarget = ws => effectMode ? findEffect(ws, objectId) : ws.objects.find(item => item.key === objectId);
  const object = findTarget(store.ws);
  if (!object) return;
  const kind = effectMode ? effectKind(store.ws, object) : object.kind;
  const original = itemIndex === null ? null : (effectMode ? object[effectsKey]?.find((e) => e.id === itemIndex) : object[effectsKey]?.[itemIndex]);
  const restrictedHook = effectMode ? effectGroup(object, kind)?.hook : null;
  const hooks = (store.ws.hooks || []).filter(hook => !restrictedHook || hook.code === restrictedHook);
  const paramsFor = (hook, currentArgs = {}) => (hook?.params || []).map(param => {
    if (restrictedHook && param.key === 'target') return { ...param, options: ['this'] };
    if (hook.code === BUFF_CHANGE_HOOK && param.key === 'target') {
      const options = kind === 'buff' ? param.options : param.options.filter(option => (option.key || option) !== 'this');
      return { ...param, options };
    }
    if ((isAttributeRegistrationHook(hook.code) || hook.code === SKILL_DEFAULT_HOOK || hook.code === TURN_START_HOOK || hook.code === TURN_END_HOOK || hook.code === MOVE_START_HOOK || hook.code === MOVE_END_HOOK || hook.code === PET_CHANGE_HOOK) && param.key === 'target') {
      const targets = skillEventTargets(kind, hook.code);
      return { ...param, options: param.options.filter(option => targets.includes(option.key || option)) };
    }
    if (hook.code === DAMAGE_ATTR_HOOK) {
      const target = currentArgs.target || (kind === 'skill' ? 'this' : 'self');
      const stage = currentArgs.stage || DAMAGE_ATTR_DEFAULTS.stage;
      if (target === 'this' && param.key === 'direction') {
        return { ...param, options: param.options.filter(option => (option.key || option) === 'dealt') };
      }
      if (target === 'this' && param.key === 'stage') {
        return { ...param, options: param.options.filter(option => SKILL_DAMAGE_STAGES.includes(option.key || option)) };
      }
      if (target === 'this' && stage === 'calculate' && param.key === 'channel') {
        return { ...param, options: param.options.filter(option => SKILL_DAMAGE_CALC_CHANNELS.includes(option.key || option)) };
      }
    }
    if (hook.code === BUFF_CHANGE_HOOK) {
      const phase = currentArgs.phase || BUFF_CHANGE_DEFAULTS.phase;
      const allowed = buffChangeOptions(phase, param.key);
      if (allowed) return { ...param, options: param.options.filter(option => allowed.includes(option.key || option)) };
    }
    if (hook.code === PET_ATTR_HOOK && param.key === 'target') {
      return { ...param, options: param.options.filter(option => (option.key || option) !== 'this') };
    }
    return param;
  });
  const argsFor = (hook) => {
    if (!hook) return {};
    const initial = {};
    if (hook.code === DAMAGE_ATTR_HOOK) {
      initial.target = kind === 'skill' ? 'this' : 'self';
      initial.direction = DAMAGE_ATTR_DEFAULTS.direction;
      initial.channel = kind === 'skill' ? 'attack' : DAMAGE_ATTR_DEFAULTS.channel;
      initial.stage = DAMAGE_ATTR_DEFAULTS.stage;
    } else if (hook.code === STATE_CHANGE_HOOK) {
      initial.target = 'self';
      initial.attr = 'hp';
      initial.op = 'add';
      initial.phase = STATE_CHANGE_DEFAULTS.phase;
    } else if (hook.code === BUFF_CHANGE_HOOK) {
      initial.target = kind === 'buff' ? 'this' : 'self';
      initial.when = 'start';
      initial.phase = BUFF_CHANGE_DEFAULTS.phase;
      initial.attr = BUFF_CHANGE_DEFAULTS.attr;
      initial.reason = BUFF_CHANGE_DEFAULTS.reason;
    } else if (hook.code === PET_CHANGE_HOOK) {
      initial.target = 'self';
      initial.when = 'out';
      initial.reason = PET_CHANGE_DEFAULTS.reason;
    }
    Object.assign(initial, resolveHookArgs(hook));
    return Object.fromEntries(paramsFor(hook, initial).map((p) => {
      const keys = p.options.map(option => option.key || option);
      if (keys.length && initial[p.key] && !keys.includes(initial[p.key])) return [p.key, keys[0]];
      if (initial[p.key] !== undefined) return [p.key, initial[p.key]];
      if (p.required === false) return [p.key, ''];
      return [p.key,
        hook.code === SKILL_DEFAULT_HOOK && p.key === 'when' && p.options.some(option => (option.key || option) === 'hit')
          ? 'hit' : (p.defaultValue || paramDefaultValue(store.ws, p))];
    }));
  };
  const draft = original ? structuredClone(original) : createBlock({ hookCode: hooks[0]?.code || '', hookArgs: argsFor(hooks[0]), code: '' });
  let editor;
  const modal = openModal({ title: (original ? '编辑' : '添加') + label, width: 1000, onClose: () => editor?.destroy() });
  const saveError = h('div', { class: 'hint text-error', role: 'alert' });
  function render() {
    editor?.destroy();
    modal.body.replaceChildren();
    const hook = hooks.find((h) => h.code === draft.hookCode);
    const params = paramsFor(hook, resolveHookArgs(hook, draft.hookArgs));
    const args = params.map((p) => {
      const value = draft.hookArgs[p.key] ?? p.defaultValue ?? '';
      const set = (v) => {
        draft.hookArgs[p.key] = v;
        if ((hook?.code === DAMAGE_ATTR_HOOK && (p.key === 'target' || p.key === 'stage'))
          || (hook?.code === BUFF_CHANGE_HOOK && p.key === 'phase')) {
          for (const next of paramsFor(hook, draft.hookArgs)) {
            const keys = (next.options || []).map(option => option.key || option);
            if (keys.length && !keys.includes(draft.hookArgs[next.key])) {
              draft.hookArgs[next.key] = next.defaultValue && keys.includes(next.defaultValue) ? next.defaultValue : keys[0];
            }
          }
          render();
        }
      };
      const input = paramInput(store.ws, p, value, set, {
        optional: !restrictedHook && ![SKILL_DEFAULT_HOOK, DAMAGE_ATTR_HOOK, STATE_CHANGE_HOOK, BUFF_CHANGE_HOOK, PET_CHANGE_HOOK, TURN_START_HOOK, TURN_END_HOOK, MOVE_START_HOOK, MOVE_END_HOOK].includes(hook?.code),
      });
      const labelText = p.required === false && p.defaultValue ? `${p.key}（默认 ${p.defaultValue}）` : p.key;
      return field(labelText, input);
    });
    editor = createCodeEditor({ value: draft.code,
      references: code => codeReferenceHints(store.ws, code),
      complete: (code, cursor) => getCompletions(store.ws, { hookCode: draft.hookCode, hookArgs: draft.hookArgs, effect: effectMode ? object : null,
        object: effectMode ? null : object, code, cursor }),
      diagnose: (code) => diagnosticsFor(store.ws, effectMode ? object : null, { ...draft, code }, { object: effectMode ? null : object }),
      onChange: (code) => { draft.code = code; },
    });
    modal.body.append(h('div', { class: 'stack' }, [
      (!effectMode && kind !== 'system')
        ? h('div', { class: 'hint', style: 'color:var(--warn, #b45309)', text: '提示：词条是规则防腐层，不推荐在对象上直接编写自定义代码；建议优先复用已有词条，或保存后点击「抽离为词条」沉淀到词条库。' })
        : null,
      field('事件', selectInput(draft.hookCode, [{ value: '', label: '（选择事件）' }, ...hooks.map((h) => ({ value: h.code, label: '#' + h.code }))], (value) => {
        draft.hookCode = value;
        draft.hookArgs = argsFor(hooks.find((h) => h.code === value));
        render();
      }, { class: 'hook-select' })),
      h('div', { class: 'field-grid' }, args),
      editor.el,
      saveError,
    ]));
  }
  modal.foot.append(button('取消', () => modal.close()), button('保存', () => {
    const issue = effectMode && effectGroupIssue(object, kind, [draft]);
    if (issue) { saveError.textContent = issue; return; }
    store.update((ws) => {
      const target = findTarget(ws);
      if (!target) return;
      target[effectsKey] ||= [];
      if (original) {
        const index = effectMode ? target[effectsKey].findIndex((e) => e.id === itemIndex) : itemIndex;
        if (index >= 0) target[effectsKey][index] = structuredClone(draft);
      } else target[effectsKey].push(structuredClone(draft));
    }, { label: (original ? '编辑' : '添加') + label });
    modal.close();
  }, { variant: 'primary' }));
  render();
}
