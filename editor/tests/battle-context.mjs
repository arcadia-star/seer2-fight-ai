import vm from 'node:vm';
import { PET_BUFF_MUTATIONS } from '../client/src/battle-types.js';
import { lowerBuffMethodCalls } from '../client/src/buff-arguments.js';

export { lowerBuffMethodCalls };

export function installPetBuffMethods(pet) {
  pet.emblems ??= [];
  pet.hasEmblem ??= id => pet.emblems.includes(Number(id));
  for (const { key } of PET_BUFF_MUTATIONS) {
    const operation = key.slice(0, -'Buff'.length);
    pet[key] = (id, ...args) => pet.buff(id)[operation](...args);
  }
}

/** Execute the configured extension implementations instead of mocking their results. */
export function installExtendedFunctions(context, workspace) {
  const declarations = (workspace.extendedFunctions || []).map(fn => {
    const keys = fn.params.map(param => param.key);
    const code = fn.implementation.replace(/\$([A-Za-z_]\w*)/g, (token, key) => keys.includes(key) ? key : token);
    return `function ${fn.code || fn.key}(${keys.join(', ')}) {\n${code}\n}`;
  }).join('\n');
  const lowered = lowerBuffMethodCalls(declarations).replace(/\b(?:skillCategory|hurtCategory|petSex|petType|skill|buff|emblem|item|weather|system):(\d+)\b/g, (_, id) => String(Number(id)));
  vm.runInNewContext(lowered, context);
}

/** Bind real self/oppo objects while preserving target identity for mock functions. */
export function installPetVariables(context, pets, readBuff, states = {}, {
  levels = {}, onWrite = () => {}, onBuffWrite = () => {}, ensureBuff = readBuff,
  onBuffChange = () => {}, onBuffDisappear = () => {}, onBuffConsume = () => {},
} = {}) {
  for (const target of ['self', 'oppo']) {
    const pet = pets[target];
    Object.defineProperty(pet, Symbol.toPrimitive, { value: () => target });
    pet.buff = id => buffView(() => readBuff(target, id), (field, value) => onBuffWrite(target, id, field, value), {
      ensure: () => ensureBuff(target, id),
      onChange: (...args) => onBuffChange(target, id, ...args),
      onDisappear: (...args) => onBuffDisappear(target, id, ...args),
      onConsume: amount => onBuffConsume(target, id, amount),
    });
    installPetBuffMethods(pet);
    for (const field of ['hp', 'mhp', 'anger']) {
      let value = pet[field] ?? 0;
      Object.defineProperty(pet, field, { enumerable: true,
        get: () => value,
        set: next => { value = next; onWrite(target, field, next); },
      });
    }
    for (const [state, field] of Object.entries({ atk: 'atkStage', def: 'defStage', spk: 'spkStage',
      spf: 'spfStage', spd: 'spdStage', hit: 'accuracyStage', eva: 'evasionStage' })) {
      const key = `${target}:${state}`;
      Object.defineProperty(pet, field, { enumerable: true,
        get: () => levels[key] ?? states[key] ?? 0,
        set: value => { levels[key] = value; onWrite(target, field, value); },
      });
    }
    context[target] = pet;
  }
}

/** Model the execution contract: writes update an existing mark and never create one. */
export function buffView(read, onWrite = () => {}, {
  ensure = read, onChange = () => {}, onDisappear = () => {}, onConsume = () => {},
} = {}) {
  const view = {};
  const active = () => {
    const mark = read();
    return mark?.removed ? undefined : mark;
  };
  const disappear = (mark, old, reason) => {
    mark.removed = true;
    mark.count = 0;
    mark.round = 0;
    onDisappear(old, reason);
  };
  const clear = reason => {
    const mark = active();
    if (!mark) return 0;
    const old = { ...mark }, count = old.count ?? 0;
    mark.count = 0;
    onChange(reason === 'remove' ? 'remove' : 'clear', count);
    if (reason === 'remove' || !mark.sticky) disappear(mark, old, reason);
    return count;
  };
  const attach = (options = {}) => {
    const { round, count = 1 } = options;
    const mark = ensure();
    if (!mark) return 0;
    mark.removed = false;
    mark.count = (mark.count ?? 0) + count;
    mark.round = (mark.round ?? 0) + (round ?? 0);
    onChange('attach', count, round, options);
    return count;
  };
  for (const field of ['count', 'round', 'elapse', 'sticky', 'defaultRound', 'maxCount']) {
    Object.defineProperty(view, field, { enumerable: true,
      get: () => active()?.[field] ?? 0,
      ...(!['count', 'round'].includes(field) ? {} : { set: value => {
        const mark = active();
        if (!mark) return;
        const old = { ...mark };
        mark[field] = value;
        onWrite(field, value);
        if (value === 0 && (field === 'round' || !mark.sticky)) disappear(mark, old, field);
      } }),
    });
  }
  return Object.assign(view, {
    remove: () => clear('remove'),
    consume: (options = {}) => {
      if (!Object.hasOwn(options, 'count')) return clear('count');
      const amount = options.count;
      onConsume(amount);
      const mark = active();
      if (!(amount > 0) || !mark || (mark.count ?? 0) < amount) return 0;
      const old = { ...mark };
      mark.count -= amount;
      onChange('consume', amount);
      if (mark.count === 0 && !mark.sticky) disappear(mark, old, 'count');
      return amount;
    },
    attach,
  });
}

/** Test adapter for registration, preview and explicit settlement. */
function attributeRegistrations(apply, defer, current = () => 0) {
  const items = [];
  const register = (op, value, condition, description, lazy) => {
    const item = { op, value, condition, description, lazy };
    if (defer) items.push(item);
    else settle(item, current());
  };
  const settle = (item, cur = current()) => {
    if (item.condition && !item.condition(cur)) return;
    const result = typeof item.value === 'function' ? item.value(cur) : item.value;
    if (item.lazy && !result.ok) return;
    apply(item.op, item.lazy ? result.value : result);
  };
  return { items, settle, register };
}

export function installSkillAttr(context, { apply = context.changeAttr, defer = false, current = () => 0 } = {}) {
  const { items, settle, register } = attributeRegistrations(apply, defer, current);
  context.changeAttr = (op, second, third) => {
    if (second && typeof second === 'object' && !Array.isArray(second)
      && ('value' in second || 'lazy' in second || 'condition' in second || 'description' in second)) {
      const lazy = 'lazy' in second;
      register(op, lazy ? second.lazy : second.value, second.condition, second.description, lazy);
      return;
    }
    const opts = third && typeof third === 'object' ? third : {};
    register(op, second, opts.condition, opts.description, false);
  };
  context.changeAttrWith = (op, value, condition, description) => register(op, value, condition, description);
  context.changeAttrLazy = (op, value) => register(op, value, undefined, undefined, true);
  context.changeAttrLazyWith = (op, value, condition, description) => register(op, value, condition, description, true);
  return { items, settle };
}
