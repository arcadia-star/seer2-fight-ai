import { SOURCE_KIND_LABELS, formatModifierValue } from './constants.js';

function displayOperand(op, operand) {
  const n = Number(operand);
  if (op === 'mul' && Number.isFinite(n) && !Number.isInteger(n)) {
    return Number(n.toFixed(2));
  }
  return Math.floor(n);
}

export function applyAttrOp(cur, op, val) {
  const n = Number(val);
  switch (op) {
    case 'add': return cur + n;
    case 'sub': return cur - n;
    case 'set': return n;
    case 'mul': return cur * n;
    case 'nlt': return Math.max(cur, n);
    case 'ngt': return Math.min(cur, n);
    case 'final': return n;
    case 'addPct': return cur * (100 + n) / 100;
    case 'subPct': return cur * Math.max(100 - n, 0) / 100;
    default: return cur;
  }
}

export function parseChangeAttrCall(op, second, third) {
  if (second && typeof second === 'object' && !Array.isArray(second)
    && ('value' in second || 'lazy' in second || 'condition' in second || 'description' in second)) {
    return {
      op,
      amount: undefined,
      valueFn: typeof second.value === 'function' ? second.value : undefined,
      lazyFn: typeof second.lazy === 'function' ? second.lazy : undefined,
      conditionFn: typeof second.condition === 'function' ? second.condition : undefined,
      description: second.description ? String(second.description) : '',
      isLazy: typeof second.lazy === 'function',
    };
  }
  const opts = (third && typeof third === 'object') ? third : {};
  return {
    op,
    amount: second,
    valueFn: typeof opts.value === 'function' ? opts.value : undefined,
    lazyFn: typeof opts.lazy === 'function' ? opts.lazy : undefined,
    conditionFn: typeof opts.condition === 'function' ? opts.condition : undefined,
    description: opts.description ? String(opts.description) : '',
    isLazy: typeof opts.lazy === 'function',
  };
}

export function makeSourceLabel(sourceKind, sourceName) {
  const prefix = SOURCE_KIND_LABELS[sourceKind] || sourceKind;
  return `${prefix}：${sourceName}`;
}

const ROUND_SCOPED_SKILL_ATTRS = new Set(['enable', 'priority', 'anger']);

/**
 * Attribute calculation pipeline implementing:
 *  - Strictly read-only `readPetAttr` / `readSkillAttr` with cycle-safe caching
 *  - Two-phase `settleSkillAttr` (collect read-only -> execute lazy outside read-only -> recompute read-only)
 *  - Detailed modifier provenance for UI display (`add 100（印记：xx）`, `add ?（技能：戏法零式）`)
 */
export class AttrPipeline {
  constructor(engine) {
    this.engine = engine;
    this.cache = new Map();
    this.initStack = new Set();
    this.readOnlyDepth = 0;
    this.settledLazy = new Map();
    this.settledByScope = new Map();
  }

  get isReadOnly() {
    return this.readOnlyDepth > 0;
  }

  invalidate() {
    this.cache.clear();
  }

  clearTurnLazy() {
    for (const key of [...this.settledByScope.keys()]) {
      if (key.startsWith('turn:')) {
        for (const entryKey of this.settledByScope.get(key) || []) this.settledLazy.delete(entryKey);
        this.settledByScope.delete(key);
      }
    }
    this.invalidate();
  }

  clearRoundLazy() {
    this.settledLazy.clear();
    this.settledByScope.clear();
    this.invalidate();
  }

  scopeKeyFor(pet, skillId, attr) {
    const { round, turn } = this.engine.arena;
    if (ROUND_SCOPED_SKILL_ATTRS.has(attr)) {
      return `round:${round}:pet:${pet.pid}:skill:${skillId}:${attr}`;
    }
    return `turn:${round}:${turn}:pet:${pet.pid}:skill:${skillId}:${attr}`;
  }

  /** Run clamp candidates on `cur`, returning `{ value, applied }` where `applied` lists clamping records that changed `cur`. */
  _applyClamps(clampCandidates, cur, extraEnv) {
    let val = cur;
    const applied = [];
    for (const cand of clampCandidates) {
      const regs = [];
      this.engine._runCandidate(cand, {
        ...extraEnv,
        changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
      });
      for (const reg of regs) {
        if (reg.isLazy) continue;
        if (reg.conditionFn && !reg.conditionFn(val)) continue;
        const operand = reg.valueFn ? Number(reg.valueFn(val)) : Number(reg.amount);
        const before = val;
        val = applyAttrOp(val, reg.op, operand);
        if (val !== before) {
          applied.push({
            op: reg.op,
            value: Math.floor(operand),
            isLazy: false,
            settled: true,
            active: true,
            isClamp: true,
            sourceKind: cand.block.sourceKind,
            sourceId: cand.block.sourceId,
            sourceName: cand.block.sourceName,
            sourceLabel: makeSourceLabel(cand.block.sourceKind, cand.block.sourceName),
            description: reg.description || '',
          });
        }
      }
    }
    return { value: val, applied };
  }

  /** Pure read-only pet attribute calculation with cycle-safe cache. */
  readPetAttr(pet, attr) {
    const cacheKey = `pet:${pet.pid}:${attr}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      if (cached.status === 'final') return cached.result;
      // Re-entrant read while `modify` is running: return initial value without re-firing hooks.
      return { value: Math.floor(cached.initial), base: Math.floor(cached.initial), modifiers: [], hasPendingLazy: false, reentrant: true };
    }
    if (this.initStack.has(cacheKey)) {
      this.engine.log('error', `检测到属性初始值循环依赖：${cacheKey}`);
      return { value: 0, base: 0, modifiers: [], hasPendingLazy: false };
    }

    this.readOnlyDepth += 1;
    try {
      // 1. Compute initial value (`phase = init`)
      this.initStack.add(cacheKey);
      let initial = 0;
      const initCandidates = this.engine._collectPetAttrCandidates(pet, attr, 'init');
      if (initCandidates.length === 0) {
        if (attr === 'sex') initial = Number(pet.sex || 0);
        else if (attr === 'type1') initial = Number(pet.type1 || 0);
        else if (attr === 'type2') initial = Number(pet.type2 || 0);
      }
      try {
        for (const cand of initCandidates) {
          const regs = [];
          this.engine._runCandidate(cand, {
            changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
          });
          for (const reg of regs) {
            if (reg.isLazy) continue;
            if (reg.conditionFn && !reg.conditionFn(initial)) continue;
            const operand = reg.valueFn ? Number(reg.valueFn(initial)) : Number(reg.amount);
            initial = applyAttrOp(initial, reg.op, operand);
          }
        }
      } finally {
        this.initStack.delete(cacheKey);
      }

      // Store initial value so re-entrant reads during `modify` break cycles cleanly.
      this.cache.set(cacheKey, { status: 'computing', initial });

      // 2. Run `phase = modify` with incremental `phase = clamp` after each effective modification
      const clampCandidates = this.engine._collectPetAttrCandidates(pet, attr, 'clamp');
      const modifyCandidates = this.engine._collectPetAttrCandidates(pet, attr, 'modify');
      let cur = initial;
      const modifiers = [];

      const initClamp = this._applyClamps(clampCandidates, cur, {});
      cur = initClamp.value;

      for (const cand of modifyCandidates) {
        const regs = [];
        this.engine._runCandidate(cand, {
          changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
        });
        for (const reg of regs) {
          if (reg.isLazy) continue; // onPetAttr forbids lazy
          const sourceLabel = makeSourceLabel(cand.block.sourceKind, cand.block.sourceName);
          const condOk = !reg.conditionFn || Boolean(reg.conditionFn(cur));
          if (!condOk) {
            modifiers.push({
              op: reg.op,
              value: reg.valueFn ? null : Math.floor(Number(reg.amount ?? 0)),
              isLazy: false,
              settled: false,
              active: false,
              conditionPassed: false,
              sourceKind: cand.block.sourceKind,
              sourceId: cand.block.sourceId,
              sourceName: cand.block.sourceName,
              sourceLabel,
              description: reg.description || '',
              formatted: formatModifierValue({ op: reg.op, value: reg.valueFn ? '?' : Math.floor(Number(reg.amount ?? 0)), isLazy: false }),
            });
            continue;
          }
          const operand = reg.valueFn ? Number(reg.valueFn(cur)) : Number(reg.amount);
          cur = applyAttrOp(cur, reg.op, operand);
          const clamped = this._applyClamps(clampCandidates, cur, {});
          cur = clamped.value;
          const shown = displayOperand(reg.op, operand);
          modifiers.push({
            op: reg.op,
            value: shown,
            isLazy: false,
            settled: true,
            active: true,
            conditionPassed: true,
            sourceKind: cand.block.sourceKind,
            sourceId: cand.block.sourceId,
            sourceName: cand.block.sourceName,
            sourceLabel,
            description: reg.description || '',
            formatted: formatModifierValue({ op: reg.op, value: shown, isLazy: false, settled: true }),
          });
          for (const c of clamped.applied) {
            modifiers.push({ ...c, formatted: formatModifierValue(c) });
          }
        }
      }

      const result = {
        value: Math.floor(cur),
        base: Math.floor(initial),
        modifiers,
        hasPendingLazy: false,
      };
      this.cache.set(cacheKey, { status: 'final', result });
      return result;
    } finally {
      this.readOnlyDepth -= 1;
    }
  }

  /**
   * Pure read-only skill attribute calculation.
   * NEVER executes unsettled `lazy` callbacks; merges already-settled lazy values if present for `scopeKey`.
   * Also returns `pendingLazyEntries` for `settleSkillAttr` Step 2.
   */
  readSkillAttr(pet, skillId, attr, { skipCache = false } = {}) {
    const scopeKey = this.scopeKeyFor(pet, skillId, attr);
    const cacheKey = `skill:${pet.pid}:${skillId}:${attr}`;
    if (!skipCache) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        if (cached.status === 'final') return cached.result;
        return { value: Math.floor(cached.initial), base: Math.floor(cached.initial), modifiers: [], hasPendingLazy: false, pendingLazyEntries: [], reentrant: true };
      }
    }
    if (this.initStack.has(cacheKey)) {
      this.engine.log('error', `检测到技能属性初始值循环依赖：${cacheKey}`);
      return { value: 0, base: 0, modifiers: [], hasPendingLazy: false, pendingLazyEntries: [] };
    }

    const eventSkill = this.engine._makeEventSkillContext(skillId);
    const extraEnv = { eventSkill };

    this.readOnlyDepth += 1;
    try {
      // 1. `phase = init`
      this.initStack.add(cacheKey);
      let initial = 0;
      const initCandidates = this.engine._collectSkillAttrCandidates(pet, skillId, attr, 'init');
      try {
        if (initCandidates.length === 0) {
          const cfg = this.engine.configStore.dslConfig.skill(skillId);
          if (attr === 'category') initial = Number(cfg.category ?? 1);
          else if (attr === 'type1') initial = Number(cfg.type1 ?? 1);
        }
        for (const cand of initCandidates) {
          const regs = [];
          this.engine._runCandidate(cand, {
            ...extraEnv,
            changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
          });
          for (const reg of regs) {
            if (reg.isLazy) continue;
            if (reg.conditionFn && !reg.conditionFn(initial)) continue;
            const operand = reg.valueFn ? Number(reg.valueFn(initial)) : Number(reg.amount);
            initial = applyAttrOp(initial, reg.op, operand);
          }
        }
      } finally {
        this.initStack.delete(cacheKey);
      }

      this.cache.set(cacheKey, { status: 'computing', initial });

      // 2. `phase = modify` + incremental `phase = clamp`
      const clampCandidates = this.engine._collectSkillAttrCandidates(pet, skillId, attr, 'clamp');
      const modifyCandidates = this.engine._collectSkillAttrCandidates(pet, skillId, attr, 'modify');
      let cur = initial;
      const modifiers = [];
      const pendingLazyEntries = [];
      const matchedSettledKeys = new Set();

      const initClamp = this._applyClamps(clampCandidates, cur, extraEnv);
      cur = initClamp.value;

      for (const cand of modifyCandidates) {
        const regs = [];
        this.engine._runCandidate(cand, {
          ...extraEnv,
          changeAttr: (op, second, third) => regs.push(parseChangeAttrCall(op, second, third)),
        });

        regs.forEach((reg, regIndex) => {
          const sourceLabel = makeSourceLabel(cand.block.sourceKind, cand.block.sourceName);
          const entryKey = `${scopeKey}|${cand.instanceKey}|${regIndex}`;

          if (reg.isLazy) {
            const settled = this.settledLazy.get(entryKey);
            if (settled) {
              matchedSettledKeys.add(entryKey);
              if (settled.ok) {
                cur = applyAttrOp(cur, reg.op, settled.value);
                const clamped = this._applyClamps(clampCandidates, cur, extraEnv);
                cur = clamped.value;
                const shown = displayOperand(reg.op, settled.value);
                modifiers.push({
                  op: reg.op,
                  value: shown,
                  isLazy: true,
                  settled: true,
                  active: true,
                  ok: true,
                  conditionPassed: true,
                  sourceKind: cand.block.sourceKind,
                  sourceId: cand.block.sourceId,
                  sourceName: cand.block.sourceName,
                  sourceLabel,
                  description: reg.description || '',
                  formatted: formatModifierValue({ op: reg.op, value: shown, isLazy: true, settled: true }),
                });
                for (const c of clamped.applied) modifiers.push({ ...c, formatted: formatModifierValue(c) });
              } else {
                modifiers.push({
                  op: reg.op,
                  value: null,
                  isLazy: true,
                  settled: true,
                  active: false,
                  ok: false,
                  reason: settled.reason || '',
                  conditionPassed: true,
                  sourceKind: cand.block.sourceKind,
                  sourceId: cand.block.sourceId,
                  sourceName: cand.block.sourceName,
                  sourceLabel,
                  description: reg.description || '',
                  formatted: formatModifierValue({ op: reg.op, value: null, isLazy: true, settled: false }),
                });
              }
              return;
            }

            // Unsettled lazy: strictly DO NOT execute lazyFn here!
            const condOk = !reg.conditionFn || Boolean(reg.conditionFn(cur));
            const mod = {
              op: reg.op,
              value: null,
              isLazy: true,
              settled: false,
              active: condOk,
              conditionPassed: condOk,
              sourceKind: cand.block.sourceKind,
              sourceId: cand.block.sourceId,
              sourceName: cand.block.sourceName,
              sourceLabel,
              description: reg.description || '',
              formatted: formatModifierValue({ op: reg.op, value: null, isLazy: true, settled: false }),
            };
            modifiers.push(mod);
            if (condOk) {
              pendingLazyEntries.push({
                entryKey,
                scopeKey,
                cand,
                reg,
                curBefore: cur,
                sourceLabel,
                eventSkill,
              });
            }
            return;
          }

          // Non-lazy modifier
          const condOk = !reg.conditionFn || Boolean(reg.conditionFn(cur));
          if (!condOk) {
            const previewVal = reg.valueFn ? null : Math.floor(Number(reg.amount ?? 0));
            modifiers.push({
              op: reg.op,
              value: previewVal,
              isLazy: false,
              settled: false,
              active: false,
              conditionPassed: false,
              sourceKind: cand.block.sourceKind,
              sourceId: cand.block.sourceId,
              sourceName: cand.block.sourceName,
              sourceLabel,
              description: reg.description || '',
              formatted: formatModifierValue({ op: reg.op, value: previewVal ?? '?', isLazy: false, settled: true }),
            });
            return;
          }
          const operand = reg.valueFn ? Number(reg.valueFn(cur)) : Number(reg.amount);
          cur = applyAttrOp(cur, reg.op, operand);
          const clamped = this._applyClamps(clampCandidates, cur, extraEnv);
          cur = clamped.value;
          const shown = displayOperand(reg.op, operand);
          modifiers.push({
            op: reg.op,
            value: shown,
            isLazy: false,
            settled: true,
            active: true,
            conditionPassed: true,
            sourceKind: cand.block.sourceKind,
            sourceId: cand.block.sourceId,
            sourceName: cand.block.sourceName,
            sourceLabel,
            description: reg.description || '',
            formatted: formatModifierValue({ op: reg.op, value: shown, isLazy: false, settled: true }),
          });
          for (const c of clamped.applied) modifiers.push({ ...c, formatted: formatModifierValue(c) });
        });
      }

      // Apply any settled lazy entries for this scope whose source buff vanished during Step 2 consumption.
      for (const entryKey of this.settledByScope.get(scopeKey) || []) {
        if (matchedSettledKeys.has(entryKey)) continue;
        const settled = this.settledLazy.get(entryKey);
        if (!settled || !settled.ok) continue;
        cur = applyAttrOp(cur, settled.op, settled.value);
        const clamped = this._applyClamps(clampCandidates, cur, extraEnv);
        cur = clamped.value;
        const shown = displayOperand(settled.op, settled.value);
        modifiers.push({
          op: settled.op,
          value: shown,
          isLazy: true,
          settled: true,
          active: true,
          ok: true,
          conditionPassed: true,
          sourceKind: settled.sourceKind,
          sourceId: settled.sourceId,
          sourceName: settled.sourceName,
          sourceLabel: settled.sourceLabel,
          description: settled.description || '',
          formatted: formatModifierValue({ op: settled.op, value: shown, isLazy: true, settled: true }),
        });
        for (const c of clamped.applied) modifiers.push({ ...c, formatted: formatModifierValue(c) });
      }

      const result = {
        value: Math.floor(cur),
        base: Math.floor(initial),
        modifiers,
        hasPendingLazy: pendingLazyEntries.length > 0,
        pendingLazyEntries,
      };
      this.cache.set(cacheKey, { status: 'final', result });
      return result;
    } finally {
      this.readOnlyDepth -= 1;
    }
  }

  /**
   * Two-phase skill attribute settlement (never runs lazy inside read-only attr):
   *  1. Collect read-only via `readSkillAttr`
   *  2. Execute qualifying unsettled lazy callbacks OUTSIDE read-only context & cache `{ ok, value }`
   *  3. Recompute read-only via `readSkillAttr` merging the settled results
   */
  settleSkillAttr(pet, skillId, attr) {
    if (this.isReadOnly) {
      return this.readSkillAttr(pet, skillId, attr);
    }

    // Step 1: Pure read-only collect
    const first = this.readSkillAttr(pet, skillId, attr, { skipCache: true });
    if (!first.pendingLazyEntries?.length) {
      return first;
    }

    // Step 2: Execute pending lazy entries OUTSIDE read-only context
    for (const entry of first.pendingLazyEntries) {
      if (this.engine.isGameEnded()) break;
      if (this.settledLazy.has(entry.entryKey)) continue;

      const res = this.engine._executeLazyEntry(entry);
      const record = {
        ok: Boolean(res?.ok),
        value: res?.ok ? Number(res.value ?? 0) : 0,
        reason: res?.reason ? String(res.reason) : '',
        op: entry.reg.op,
        sourceKind: entry.cand.block.sourceKind,
        sourceId: entry.cand.block.sourceId,
        sourceName: entry.cand.block.sourceName,
        sourceLabel: entry.sourceLabel,
        description: entry.reg.description || '',
        blockId: entry.cand.block.id,
      };
      this.settledLazy.set(entry.entryKey, record);
      if (!this.settledByScope.has(entry.scopeKey)) this.settledByScope.set(entry.scopeKey, []);
      this.settledByScope.get(entry.scopeKey).push(entry.entryKey);

      if (record.ok) {
        this.engine.log('lazy', `[Lazy结算] ${entry.sourceLabel} → ${attr}: ${record.op} ${Math.floor(record.value)}`);
      } else {
        this.engine.log('lazy', `[Lazy结算] ${entry.sourceLabel} → ${attr}: 未生效${record.reason ? `（${record.reason}）` : ''}`);
      }
    }

    // Step 3: Invalidate cache & recompute pure read-only with settled results
    this.invalidate();
    return this.readSkillAttr(pet, skillId, attr, { skipCache: true });
  }
}
