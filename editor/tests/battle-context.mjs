import vm from 'node:vm';
import { PET_BUFF_MUTATIONS } from '../client/src/battle-types.js';
import { lowerBuffMethodCalls } from '../client/src/buff-arguments.js';

export { lowerBuffMethodCalls };

function applyMerge(cur, incoming, op) {
  if (op === 'set') return incoming;
  if (op === 'nlt') return Math.max(cur, incoming);
  return cur + incoming;
}

export function installPetBuffMethods(pet) {
  pet.emblems ??= [];
  pet.hasEmblem ??= id => pet.emblems.includes(Number(id));
  pet.hasBuff ??= id => Boolean(pet.buff(id).__active);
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
  const lowered = lowerBuffMethodCalls(declarations).replace(/\b(?:skillCategory|hurtCategory|itemCategory|petSex|petType|petCharacter|skill|buff|emblem|item|weather|system):(\d+)\b/g, (_, id) => String(Number(id)));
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
    const stateAttrToField = {
      hp: 'hp', mhp: 'mhp', anger: 'anger', alive: 'alive',
      atk: 'atkStage', def: 'defStage', spk: 'spkStage', spf: 'spfStage', spd: 'spdStage',
      hit: 'accuracyStage', eva: 'evasionStage',
    };
    const stageAttrs = new Set(['atk', 'def', 'spk', 'spf', 'spd', 'hit', 'eva']);
    pet.changeState = (attr, op, amount, _opts = {}) => {
      const field = stateAttrToField[attr];
      if (!field || (attr === 'alive' && op !== 'set')) return 0;
      const before = pet[field] ?? 0;
      let next = op === 'add' ? before + amount : op === 'sub' ? before - amount : amount;
      if (attr === 'anger') next = Math.max(0, Math.min(100, next));
      else if (stageAttrs.has(attr)) next = Math.max(-6, Math.min(6, next));
      next = Math.floor(next);
      if (next !== before) pet[field] = next;
      return next - before;
    };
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
    if (!mark || mark.removed) return undefined;
    // Legacy test fixtures often initialize `{ count: 0 }` to represent an absent buff
    const hasAnyValue = (mark.count ?? 0) > 0 || (mark.point ?? 0) !== 0 || (mark.value ?? 0) !== 0 || (mark.round ?? 0) > 0 || mark.__present === true;
    return hasAnyValue ? mark : undefined;
  };
  Object.defineProperty(view, '__active', { get: () => active() });
  const disappear = (mark, old, reason) => {
    mark.removed = true;
    mark.count = 0;
    if ('point' in mark) mark.point = 0;
    if ('value' in mark) mark.value = 0;
    mark.round = 0;
    onDisappear(old, reason);
  };
  const clear = reason => {
    const mark = active();
    if (!mark) return 0;
    const old = { ...mark };
    const amount = (old.count ?? 0) > 0 ? old.count : ((old.point ?? 0) > 0 ? old.point : 1);
    if ((old.count ?? 0) > 0) mark.count = 0;
    else if ((old.point ?? 0) > 0) mark.point = 0;
    const endReason = reason === 'remove' ? 'remove' : ((old.count ?? 0) > 0 ? 'count' : ((old.point ?? 0) > 0 ? 'point' : 'count'));
    onChange(reason === 'remove' ? 'remove' : 'clear', amount);
    disappear(mark, old, endReason);
    return amount;
  };
  const attach = (options = {}) => {
    const hasRound = Object.hasOwn(options, 'round');
    const hasCount = Object.hasOwn(options, 'count');
    const hasPoint = Object.hasOwn(options, 'point');
    const hasValue = Object.hasOwn(options, 'value');
    const mark = ensure();
    if (!mark) return 0;
    const wasActive = !mark.removed && ((mark.count ?? 0) > 0 || (mark.point ?? 0) !== 0 || (mark.value ?? 0) !== 0 || (mark.round ?? 0) > 0 || mark.__present === true);
    mark.removed = false;
    Object.defineProperty(mark, '__present', { value: true, configurable: true, enumerable: false });
    const roundOp = options.roundOp || mark.roundMerge || 'set';
    const countOp = options.countOp || mark.countMerge || 'add';
    const pointOp = options.pointOp || mark.pointMerge || 'add';
    const valueOp = options.valueOp || mark.valueMerge || 'set';
    if (hasCount) {
      mark.count = Math.max(0, applyMerge(wasActive ? (mark.count ?? 0) : 0, options.count, countOp));
    } else if (!hasPoint && !hasValue) {
      // Pure status / default count buff in tests
      mark.count = wasActive ? applyMerge(mark.count ?? 0, 1, countOp) : 1;
    }
    if (hasPoint) {
      mark.point = applyMerge(wasActive ? (mark.point ?? 0) : 0, options.point, pointOp);
    }
    if (hasValue) {
      mark.value = applyMerge(wasActive ? (mark.value ?? 0) : 0, options.value, valueOp);
    }
    if (hasRound) {
      mark.round = Math.max(0, applyMerge(wasActive ? (mark.round ?? 0) : 0, options.round, roundOp));
    } else if (!wasActive && (mark.round ?? 0) === 0 && mark.defaultRound) {
      mark.round = mark.defaultRound;
    }
    const primary = hasPoint ? options.point : hasValue ? options.value : (hasCount ? options.count : 1);
    onChange('attach', primary, options.round, options);
    return primary;
  };
  const writableFields = ['round', 'count', 'point', 'value'];
  for (const field of ['round', 'count', 'point', 'value', 'elapse', 'defaultRound', 'maxCount', 'maxPoint', 'roundMerge', 'countMerge', 'pointMerge', 'valueMerge']) {
    Object.defineProperty(view, field, { enumerable: true,
      get: () => active()?.[field] ?? 0,
      ...(!writableFields.includes(field) ? {} : { set: value => {
        const mark = active();
        if (!mark) return;
        const old = { ...mark };
        mark[field] = field === 'count' ? Math.max(0, value) : value;
        onWrite(field, mark[field]);
        if (field === 'round' && mark.round <= 0) disappear(mark, old, 'round');
        else if ((field === 'count' || field === 'point') && mark[field] <= 0) disappear(mark, old, field);
      } }),
    });
  }
  return Object.assign(view, {
    remove: () => clear('remove'),
    consume: (options = {}) => {
      const hasCount = Object.hasOwn(options, 'count');
      const hasPoint = Object.hasOwn(options, 'point');
      if (!hasCount && !hasPoint) return clear('count');
      const field = hasPoint ? 'point' : 'count';
      const amount = options[field];
      onConsume(amount);
      const mark = active();
      if (!(amount > 0) || !mark || (mark[field] ?? 0) < amount) return 0;
      const old = { ...mark };
      mark[field] -= amount;
      onChange('consume', amount);
      if (mark[field] <= 0) disappear(mark, old, field);
      return amount;
    },
    attach,
  });
}

/** Test adapter for registration, preview and explicit settlement. */
function attributeRegistrations(apply, defer, current = () => 0, onSettle = null) {
  const items = [];
  const register = (op, value, condition, description, lazy, sideEffect = 0) => {
    const item = { op, value, condition, description, lazy, sideEffect };
    if (defer) items.push(item);
    else settle(item, current());
  };
  const settle = (item, cur = current()) => {
    if (item.condition && !item.condition(cur)) return;
    const result = typeof item.value === 'function' ? item.value(cur) : item.value;
    if (item.lazy && !result.ok) return;
    const val = item.lazy ? result.value : result;
    if (onSettle) onSettle(item.op, val, item);
    else apply(item.op, val);
  };
  return { items, settle, register };
}

export function installSkillAttr(context, { apply = context.changeAttr, defer = false, current = () => 0, onSettle = null } = {}) {
  const { items, settle, register } = attributeRegistrations(apply, defer, current, onSettle);
  context.changeAttr = (op, second, third) => {
    if (second && typeof second === 'object' && !Array.isArray(second)
      && ('value' in second || 'lazy' in second || 'condition' in second || 'description' in second || 'sideEffect' in second)) {
      const lazy = 'lazy' in second;
      register(op, lazy ? second.lazy : second.value, second.condition, second.description, lazy, second.sideEffect ?? 0);
      return;
    }
    const opts = third && typeof third === 'object' ? third : {};
    register(op, second, opts.condition, opts.description, false, opts.sideEffect ?? 0);
  };
  context.changeAttrWith = (op, value, condition, description) => register(op, value, condition, description, false);
  context.changeAttrLazy = (op, value) => register(op, value, undefined, undefined, true);
  context.changeAttrLazyWith = (op, value, condition, description) => register(op, value, condition, description, true);
  return { items, settle };
}
