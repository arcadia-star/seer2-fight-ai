/**
 * produce.js —— 极简零依赖写时复制（Copy-on-Write）不可变更新工具
 *
 * 替代全量 JSON 深拷贝（clone(ws)）：只浅拷贝 mutator 实际修改到的路径与对象，
 * 未触碰的 11,000+ 对象直接共享引用，兼顾不可变撤销栈安全与 <1ms 单次编辑性能。
 */

const DRAFT_STATE = Symbol('cow.draftState');
const ARRAY_MUTATORS = new Set([
  'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
]);

function isDraftable(value) {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function shallowCopy(value) {
  return Array.isArray(value) ? value.slice() : { ...value };
}

function finalizeNode(state) {
  if (!state.dirty) return state.base;
  const copy = state.copy;
  for (const [key, childState] of state.children.entries()) {
    if (childState.dirty) {
      copy[key] = finalizeNode(childState);
    }
  }
  return copy;
}

function unwrapValue(value) {
  if (value && typeof value === 'object' && value[DRAFT_STATE]) {
    return finalizeNode(value[DRAFT_STATE]);
  }
  return value;
}

function markDirty(state) {
  let cur = state;
  while (cur) {
    if (!cur.dirty) {
      cur.dirty = true;
      cur.copy = shallowCopy(cur.base);
    }
    cur = cur.parent;
  }
}

function createDraft(base, parent = null) {
  const state = {
    base,
    copy: null,
    dirty: false,
    parent,
    children: new Map(),
    proxy: null,
  };

  const current = () => (state.dirty ? state.copy : state.base);

  const proxy = new Proxy(base, {
    get(_target, prop, receiver) {
      if (prop === DRAFT_STATE) return state;
      const src = current();
      if (Array.isArray(src) && typeof prop === 'string' && ARRAY_MUTATORS.has(prop)) {
        return (...args) => {
          markDirty(state);
          // Flush any dirty child drafts before mutating array indices (e.g. splice/sort/reverse)
          for (const [k, child] of state.children.entries()) {
            if (child.dirty) state.copy[k] = finalizeNode(child);
          }
          state.children.clear();
          const cleanArgs = args.map(unwrapValue);
          return Array.prototype[prop].apply(state.copy, cleanArgs);
        };
      }
      const val = Reflect.get(src, prop, receiver);
      if (typeof prop === 'symbol') return val;
      if (!Object.prototype.hasOwnProperty.call(src, prop)) return val;
      if (!isDraftable(val)) return val;
      // Reuse child draft for same property
      let child = state.children.get(prop);
      if (!child || child.base !== val) {
        child = createDraft(val, state);
        state.children.set(prop, child);
      }
      return child.proxy;
    },

    set(_target, prop, value) {
      const clean = unwrapValue(value);
      const src = current();
      if (Object.prototype.hasOwnProperty.call(src, prop) && Object.is(src[prop], clean)) {
        return true;
      }
      markDirty(state);
      state.copy[prop] = clean;
      state.children.delete(prop);
      return true;
    },

    deleteProperty(_target, prop) {
      const src = current();
      if (!Object.prototype.hasOwnProperty.call(src, prop)) return true;
      markDirty(state);
      delete state.copy[prop];
      state.children.delete(prop);
      return true;
    },

    has(_target, prop) {
      return prop in current();
    },

    ownKeys() {
      return Reflect.ownKeys(current());
    },

    getOwnPropertyDescriptor(_target, prop) {
      const src = current();
      const desc = Reflect.getOwnPropertyDescriptor(src, prop);
      if (desc && !desc.configurable) {
        return { ...desc, configurable: true };
      }
      return desc;
    },
  });

  state.proxy = proxy;
  return state;
}

export function produce(base, mutator) {
  if (!isDraftable(base)) return base;
  const root = createDraft(base, null);
  mutator(root.proxy);
  return finalizeNode(root);
}
