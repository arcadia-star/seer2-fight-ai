import { parseEntityId } from './config-store.js';

const HOOK_DEFAULTS = Object.freeze({
  onPetAttr: { phase: 'modify' },
  onSkillAttr: { phase: 'modify' },
  onDamageAttr: { direction: 'dealt', channel: 'any', stage: 'calculate' },
  onStateChange: { phase: 'before' },
  onBuffChange: { phase: 'after', attr: 'none', reason: 'any' },
  onPetChange: { reason: 'any' },
});

const BUFF_NAMED_METHODS = Object.freeze({
  attachBuff: true,
  consumeBuff: true,
});

const LITERAL_PREFIX_RE = /(?<![\w$.:])(?:skillCategory|hurtCategory|petSex|petType|skill|buff|emblem|item|weather|system):(\d+)(?![\w:])/g;

const PET_STATE_FIELD_TO_ATTR = Object.freeze({
  hp: 'hp', mhp: 'mhp', anger: 'anger', alive: 'alive',
  atkStage: 'atk', defStage: 'def', spkStage: 'spk', spfStage: 'spf', spdStage: 'spd',
  accuracyStage: 'hit', evasionStage: 'eva',
});

/** Lower `target.hp += expr` / `-=` / `=` into `target.__changeState('hp', 'add'|'sub'|'set', (expr))`. */
function lowerPetStateWrites(code) {
  const mask = maskNonCode(code);
  const re = /(?<![\w$.])([A-Za-z_$]\w*(?:\.[A-Za-z_$]\w*)*)\.(hp|mhp|anger|alive|atkStage|defStage|spkStage|spfStage|spdStage|accuracyStage|evasionStage)\s*(\+=|-=|=(?!=|>))/g;
  const edits = [];
  for (const m of mask.matchAll(re)) {
    const [, owner, field, opTok] = m;
    if (owner.endsWith('.init') || owner === 'init') continue;
    const rhsStart = m.index + m[0].length;
    let depth = 0;
    let i = rhsStart;
    while (i < mask.length) {
      const ch = mask[i];
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && (ch === ';' || ch === '\n' || ch === '\r')) {
        break;
      }
      i += 1;
    }
    const rhs = code.slice(rhsStart, i).trim();
    if (!rhs) continue;
    const attr = PET_STATE_FIELD_TO_ATTR[field];
    const op = opTok === '+=' ? 'add' : opTok === '-=' ? 'sub' : 'set';
    edits.push([m.index, i - m.index, `${owner}.__changeState('${attr}', '${op}', (${rhs}))`]);
  }
  let out = code;
  for (const [index, length, replacement] of edits.sort((a, b) => b[0] - a[0])) {
    out = out.slice(0, index) + replacement + out.slice(index + length);
  }
  return out;
}

/** Mask strings and comments without changing source offsets or line breaks. */
export function maskNonCode(code) {
  const mask = code.split('');
  let mode = 'code';
  let quote = '';
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    const next = code[i + 1];
    if (mode === 'line') {
      if (ch === '\n') mode = 'code';
      else mask[i] = ' ';
    } else if (mode === 'block') {
      if (ch === '*' && next === '/') {
        mask[i] = mask[++i] = ' ';
        mode = 'code';
      } else if (ch !== '\n') mask[i] = ' ';
    } else if (mode === 'string') {
      if (ch === '\\' && next !== undefined) {
        mask[i] = ' ';
        if (next !== '\n') mask[i + 1] = ' ';
        i += 1;
      } else {
        if (ch !== '\n') mask[i] = ' ';
        if (ch === quote) mode = 'code';
      }
    } else if (ch === '/' && (next === '/' || next === '*')) {
      mask[i] = mask[++i] = ' ';
      mode = next === '/' ? 'line' : 'block';
    } else if (ch === '"' || ch === "'" || ch === '`') {
      mask[i] = ' ';
      quote = ch;
      mode = 'string';
    }
  }
  return mask.join('');
}

function readCall(code, mask, open) {
  const stack = [];
  const args = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  let start = open + 1;
  for (let i = open; i < mask.length; i += 1) {
    const ch = mask[i];
    if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ',' && stack.length === 1) {
      args.push({ raw: code.slice(start, i), visible: mask.slice(start, i), start, end: i });
      start = i + 1;
    } else if (pairs[ch]) {
      if (stack.pop() !== pairs[ch]) return null;
      if (!stack.length) {
        if (code.slice(start, i).trim() || args.length) {
          args.push({ raw: code.slice(start, i), visible: mask.slice(start, i), start, end: i });
        }
        return { args, end: i };
      }
    }
  }
  return null;
}

function* codeCalls(code, mask) {
  const pattern = /(?<![\w$.])([A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*(?:\s*\.\s*[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*)*)\s*\(|(?<=[)\]])\s*\.\s*([A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*)\s*\(/g;
  for (const match of mask.matchAll(pattern)) {
    const open = match.index + match[0].lastIndexOf('(');
    const source = match[1] || match[2];
    const parsed = readCall(code, mask, open);
    if (parsed) yield { name: source.replace(/\s/g, ''), index: match.index + match[0].indexOf(source), open, ...parsed };
  }
}

function readNamedOption(arg) {
  const match = /^\s*([A-Za-z_$][\w$]*)\s*=(?!=|>)/.exec(arg.visible);
  if (!match) return null;
  return {
    name: match[1],
    index: arg.start + match[0].indexOf(match[1]),
    equals: arg.start + match[0].length - 1,
  };
}

/** Lower DSL named arguments (attachBuff/consumeBuff/changeAttr/dealHurt) & typed entity literals into plain JS. */
export function lowerDslCode(code) {
  let out = String(code || '');
  const mask = maskNonCode(out);
  const edits = [];

  for (const call of codeCalls(out, mask)) {
    if (!call.args?.length) continue;
    const tail = call.name.split('.').at(-1);
    const isBuffMethod = Boolean(BUFF_NAMED_METHODS[tail]) && (call.name !== tail || /\.\s*$/.test(mask.slice(0, call.index)));
    const isChangeAttr = call.name === 'changeAttr';
    const isDealHurt = call.name === 'dealHurt';
    if (!isBuffMethod && !isChangeAttr && !isDealHurt) continue;

    const sliceStart = isDealHurt ? 4 : 1;
    const options = [];
    for (const arg of call.args.slice(sliceStart)) {
      const opt = readNamedOption(arg);
      if (opt) options.push(opt);
    }
    if (!options.length) continue;
    edits.push([options[0].index, 0, '{ '], [call.end, 0, ' }']);
    for (const opt of options) edits.push([opt.equals, 1, ':']);
  }

  for (const match of mask.matchAll(LITERAL_PREFIX_RE)) {
    edits.push([match.index, match[0].length, String(Number(match[1]))]);
  }

  for (const [index, length, replacement] of edits.sort((a, b) => b[0] - a[0])) {
    out = out.slice(0, index) + replacement + out.slice(index + length);
  }
  return lowerPetStateWrites(out);
}

export function renderCodeTemplate(code, params = [], args = {}) {
  const replaceKey = (_m, key) => {
    const raw = args?.[key];
    if (raw !== undefined && raw !== null && String(raw) !== '') return String(raw);
    const def = params.find(p => p.key === key);
    if (def && def.defaultValue !== undefined && String(def.defaultValue) !== '') return String(def.defaultValue);
    return '0';
  };
  return String(code || '')
    .replace(/\{\{\s*([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*\}\}/g, replaceKey)
    .replace(/\$([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)/g, replaceKey);
}

export function resolveHookArgs(hook, rawArgs = {}) {
  return { ...(HOOK_DEFAULTS[hook] || {}), ...(rawArgs || {}) };
}

/** Shared DSL environment bindings injected into compiled blocks and extended functions. */
const BASE_ENV_KEYS = Object.freeze([
  // Runtime context globals
  'self', 'oppo', 'arena', 'config',
  'skill', 'buff',
  'eventSkill', 'eventBuff', 'eventDamage', 'eventStateChange', 'eventPetChange',
  'currentAction', 'actionEvent',
  // Builtin math & RNG
  'abs', 'max', 'min', 'rand100', 'randRange',
  // Native DSL functions
  'changeAttr', 'dealHurt', 'reflectHurt', 'splitHurt', 'replaySkillEffects',
  // AttrOp enums
  'add', 'sub', 'set', 'mul', 'nlt', 'ngt', 'final', 'addPct', 'subPct',
  // DamageChannel enums (note: `buff` is supplied dynamically above)
  'attack', 'fixed', 'percent', 'pure', 'recoil', 'reflect', 'any',
]);

/** Compile the full workspace (extended functions + all sources & system effects). */
export function compileWorkspace(demoData) {
  const extFnNames = (demoData.extendedFunctions || []).map(f => f.key);
  const allEnvKeys = [...BASE_ENV_KEYS, ...extFnNames];
  const destructure = `const { ${allEnvKeys.join(', ')} } = __env;`;

  // 1. Compile extended functions
  const extendedFunctions = {};
  for (const fnDef of demoData.extendedFunctions || []) {
    const paramKeys = (fnDef.params || []).map(p => p.key);
    const paramSet = new Set(paramKeys);
    const bodyRaw = String(fnDef.implementation || '').replace(/\$([A-Za-z_]\w*)/g, (tok, k) => (paramSet.has(k) ? k : tok));
    const bodyJs = lowerDslCode(bodyRaw);
    const compiled = new Function('__env', ...paramKeys, `${destructure}\n${bodyJs}`);
    extendedFunctions[fnDef.key] = {
      key: fnDef.key,
      params: paramKeys,
      fn: compiled,
    };
  }

  // 2. Build effect catalog map (per collection + fallback)
  const effectCatalog = new Map();
  for (const col of ['skillEffects', 'buffEffects', 'emblemEffects', 'featureEffects', 'weatherEffects']) {
    for (const eff of demoData[col] || []) {
      effectCatalog.set(eff.key, eff);
    }
  }

  // 3. Helper to compile a single object (skill / buff / emblem / feature / weather / system)
  const compileObject = (kind, obj) => {
    const sourceId = parseEntityId(obj.key);
    const sourceKey = obj.key;
    const sourceName = obj.name || sourceKey;
    const blocks = [];
    let blockIndex = 0;

    for (const item of obj.effects || []) {
      if (item.effect !== undefined) {
        const eff = effectCatalog.get(item.effect);
        if (!eff) continue;
        for (const b of eff.blocks || []) {
          const hook = b.hook || b.hookCode;
          if (!hook) continue;
          const args = resolveHookArgs(hook, b.args || b.hookArgs);
          const rawCode = renderCodeTemplate(b.code || '', eff.params || [], item.args || {});
          const jsCode = lowerDslCode(rawCode);
          const fn = new Function('__env', `${destructure}\n${jsCode}`);
          blocks.push({
            id: `${sourceKey}#${blockIndex++}`,
            sourceKind: kind,
            sourceId,
            sourceKey,
            sourceName,
            effectKey: eff.key,
            effectLabel: eff.name || sourceName,
            hook,
            args,
            rawCode,
            jsCode,
            fn,
            hasLazy: /\blazy\s*=/.test(maskNonCode(rawCode)),
          });
        }
      } else if (item.hook || item.hookCode) {
        const hook = item.hook || item.hookCode;
        const args = resolveHookArgs(hook, item.args || item.hookArgs);
        const rawCode = String(item.code || '');
        const jsCode = lowerDslCode(rawCode);
        const fn = new Function('__env', `${destructure}\n${jsCode}`);
        blocks.push({
          id: `${sourceKey}#${blockIndex++}`,
          sourceKind: kind,
          sourceId,
          sourceKey,
          sourceName,
          effectKey: 'custom',
          effectLabel: sourceName,
          hook,
          args,
          rawCode,
          jsCode,
          fn,
          hasLazy: /\blazy\s*=/.test(maskNonCode(rawCode)),
        });
      }
    }

    return Object.freeze({
      kind,
      id: sourceId,
      key: sourceKey,
      name: sourceName,
      tips: obj.tips || '',
      blocks: Object.freeze(blocks),
    });
  };

  const sources = {
    skill: new Map(),
    buff: new Map(),
    emblem: new Map(),
    feature: new Map(),
    weather: new Map(),
    system: new Map(),
  };

  const mapCollection = [
    ['skill', demoData.skills || []],
    ['buff', demoData.buffs || []],
    ['emblem', demoData.emblems || []],
    ['feature', demoData.features || []],
    ['weather', demoData.weathers || []],
    ['system', demoData.systemEffects || []],
  ];

  let totalBlocks = 0;
  for (const [kind, list] of mapCollection) {
    for (const obj of list) {
      const compiled = compileObject(kind, obj);
      sources[kind].set(compiled.id, compiled);
      totalBlocks += compiled.blocks.length;
    }
  }

  return {
    extendedFunctions,
    extFnNames,
    sources,
    totalBlocks,
    getSource(kind, id) {
      return sources[kind]?.get(Number(id)) || null;
    },
  };
}
