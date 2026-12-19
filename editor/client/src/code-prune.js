import { formatCode } from './code-format.js';
import { maskNonCode } from './code-syntax.js';
import { parse, expression, ASSIGNMENT, IDENTIFIER, PRECEDENCE } from './dsl-syntax.js';
import { variableFields } from './battle-types.js';
import { variableContext } from './code-variables.js';

const UNKNOWN = Symbol('unknown');
const SKILL = Symbol('current skill');

function visit(nodes, callback) {
  for (const node of nodes) {
    callback(node);
    if (node.children) visit(node.children, callback);
    if (node.consequent) visit([node.consequent], callback);
    if (node.alternate) visit([node.alternate], callback);
  }
}

function writeSites(programs) {
  const writes = [];
  for (const program of programs) {
    const declarations = new Set();
    visit(program.children, node => node.declarations?.forEach(item => declarations.add(item.offset)));
    const { tokens, pairs } = program;
    for (const [index, token] of tokens.entries()) {
      if (ASSIGNMENT.test(token.text) && [']', '}'].includes(tokens[index - 1]?.text)) throw Error('Complex assignment');
      if (!IDENTIFIER.test(token.text) || declarations.has(token.start) || program.optionLabels.has(token.start)
        || tokens[index - 1]?.text === '.') continue;
      let left = index, right = index;
      while (tokens[left - 1]?.text === '(' && pairs.get(left - 1) === right + 1) { left--; right++; }
      if (ASSIGNMENT.test(tokens[right + 1]?.text) || ['++', '--'].includes(tokens[left - 1]?.text)) {
        writes.push({ program, name: token.text, offset: token.start });
      }
    }
  }
  return writes;
}

// Resolve each read to its lexical declaration: identical names in separate hooks
// are different bindings, while hook reads can refer to shared declarations.
function declarationReads(programs) {
  const counts = new Map();
  const range = (program, [first, last], env) => {
    for (let index = first; index < last; index++) {
      const token = program.tokens[index];
      if (!IDENTIFIER.test(token.text) || program.optionLabels.has(token.start)
        || ['.', '?.'].includes(program.tokens[index - 1]?.text)) continue;
      const binding = env.get(token.text);
      if (binding) counts.set(binding, (counts.get(binding) || 0) + 1);
    }
  };
  const list = (program, nodes, parent) => {
    const env = new Map(parent);
    for (const node of nodes) for (const item of node.declarations || []) env.set(item.name, item);
    for (const node of nodes) statement(program, node, env);
    return env;
  };
  const statement = (program, node, env) => {
    if (node.type === 'block') list(program, node.children, env);
    else if (node.type === 'if') {
      range(program, node.condition, env);
      statement(program, node.consequent, env);
      if (node.alternate) statement(program, node.alternate, env);
    } else if (node.type === 'declaration') {
      for (const item of node.declarations) if (item.init) range(program, item.init, env);
    } else range(program, node.range, env);
  };
  const shared = list(programs[0], programs[0].children, new Map());
  for (const program of programs.slice(1)) list(program, program.children, shared);
  return counts;
}

const result = (value, pure = true, truth = value === UNKNOWN ? undefined : Boolean(value),
  type = value === UNKNOWN ? undefined : value === SKILL ? 'SkillContext' : typeof value) => ({ value, pure, truth, type });
const primitive = value => ['number', 'string', 'boolean'].includes(value.type) || value.value === null;
function evaluate(node, env, skillId) {
  if (node.type === 'literal') return result(node.value);
  if (node.type === 'identifier') {
    const binding = env.get(node.name);
    return binding ? result(binding.value, binding.initialized, undefined, binding.type) : result(UNKNOWN, false);
  }
  if (node.type === 'group') return evaluate(node.child, env, skillId);
  if (node.type === 'member') {
    const owner = evaluate(node.owner, env, skillId);
    if (owner.value === SKILL && node.key === 'id') return result(skillId, owner.pure);
    const field = variableFields(owner.type).find(field => field.key === node.key && !field.params);
    // Buff views have side-effect-free reads, including fields that also permit assignment.
    return field && (!field.operators || owner.type === 'Buff')
      ? result(UNKNOWN, owner.pure, undefined, field.type) : result(UNKNOWN, false);
  }
  if (node.type === 'call') {
    // buff() is a DSL lookup guaranteed to return a state (including absent buffs).
    // Other calls remain potentially effectful, even when their result is unused.
    if (node.callee.type === 'member' && node.callee.key === 'buff' && node.args.length === 1) {
      const owner = evaluate(node.callee.owner, env, skillId), arg = evaluate(node.args[0], env, skillId);
      if (owner.type === 'Pet' && arg.type === 'number') return result(UNKNOWN, owner.pure && arg.pure, undefined, 'Buff');
    }
    return result(UNKNOWN, false);
  }
  if (node.type === 'unary') {
    const child = evaluate(node.child, env, skillId);
    if (node.op === '!') return result(child.truth === undefined ? UNKNOWN : !child.truth, child.pure, undefined, 'boolean');
    if (child.value !== UNKNOWN && child.value !== SKILL) return result(node.op === '+' ? +child.value : -child.value, child.pure);
    return result(UNKNOWN, child.pure && primitive(child), undefined, 'number');
  }
  if (node.type !== 'binary') return result(UNKNOWN, false);
  const left = evaluate(node.left, env, skillId);
  if (node.op === '&&' || node.op === '||') {
    const and = node.op === '&&';
    if (left.truth === !and) return left;
    const right = evaluate(node.right, env, skillId);
    if (left.truth === and) return { ...right, pure: left.pure && right.pure };
    return result(UNKNOWN, left.pure && right.pure, right.truth === !and ? !and : undefined);
  }
  const right = evaluate(node.right, env, skillId), pure = left.pure && right.pure;
  if ([left.value, right.value].some(value => value === UNKNOWN || value === SKILL)) {
    // Coercing unknown objects can invoke valueOf / Symbol.toPrimitive.
    return result(UNKNOWN, pure && (['===', '!=='].includes(node.op) || primitive(left) && primitive(right)), undefined,
      ['==', '!=', '===', '!==', '<', '>', '<=', '>='].includes(node.op) ? 'boolean'
        : node.op === '+' && (left.type === 'string' || right.type === 'string') ? 'string' : 'number');
  }
  const a = left.value, b = right.value;
  const operations = {
    '==': () => a == b, '!=': () => a != b, '===': () => a === b, '!==': () => a !== b,
    '<': () => a < b, '>': () => a > b, '<=': () => a <= b, '>=': () => a >= b,
    '+': () => a + b, '-': () => a - b, '*': () => a * b, '/': () => a / b, '%': () => a % b,
  };
  return result(operations[node.op](), pure);
}

function conditionText(program, node, env, skillId) {
  const raw = program.code.slice(node.start, node.end), value = evaluate(node, env, skillId);
  if (value.pure && value.truth !== undefined) return value.truth ? 'true' : 'false';
  if (node.type === 'group') return conditionText(program, node.child, env, skillId);
  if (node.type !== 'binary' || !['&&', '||'].includes(node.op)) return raw;
  const left = evaluate(node.left, env, skillId), right = evaluate(node.right, env, skillId), and = node.op === '&&';
  if (left.pure && left.truth === and) return conditionText(program, node.right, env, skillId);
  if (right.pure && right.truth === and) return conditionText(program, node.left, env, skillId);
  const operand = child => {
    const text = conditionText(program, child, env, skillId);
    // Reparse the simplified operand: its precedence may differ from the original.
    const parsed = parse(text), expr = expression(parsed, [0, parsed.tokens.length]);
    return expr.type === 'opaque' || expr.type === 'binary' && PRECEDENCE[expr.op] < PRECEDENCE[node.op] ? `(${text})` : text;
  };
  return `${operand(node.left)} ${node.op} ${operand(node.right)}`;
}

function assignment(program, node) {
  if (node.type !== 'simple') return null;
  const { tokens, pairs } = program, [first, last] = node.range;
  let name = first, end = first;
  while (tokens[name]?.text === '(') name++;
  if (!IDENTIFIER.test(tokens[name]?.text || '')) return null;
  end = name;
  let open = name;
  while (open > first && tokens[open - 1].text === '(' && pairs.get(open - 1) === end + 1) { open--; end++; }
  if (open !== first || tokens[end + 1]?.text !== '=' || end + 2 >= last) return null;
  return { name: tokens[name].text, offset: tokens[name].start, init: [end + 2, last] };
}

function render(program, inherited, writes, skillId, counts = null, onAssignment = null) {
  let changed = false;
  const declarationValue = (item, env) => item.init ? evaluate(expression(program, item.init), env, skillId) : result(UNKNOWN);
  const list = (nodes, start, end, parent) => {
    const env = new Map(parent);
    for (const node of nodes) for (const item of node.declarations || []) env.set(item.name, { value: UNKNOWN, initialized: false });
    let output = '', cursor = start;
    for (const node of nodes) {
      output += program.code.slice(cursor, node.start) + statement(node, env, true);
      cursor = node.end;
    }
    return { code: output + program.code.slice(cursor, end), env };
  };
  const statement = (node, env, inList = false) => {
    if (node.type === 'block') return '{' + list(node.children, node.innerStart, node.innerEnd, env).code + '}';
    if (node.type === 'declaration') {
      let removable = node.declarations.length === 1;
      for (const item of node.declarations) {
        const value = declarationValue(item, env), immutable = !writes.has(item.name);
        env.set(item.name, { value: immutable && value.pure ? value.value : UNKNOWN, initialized: true,
          type: immutable && value.pure ? value.type : undefined, initializer: value, kind: node.kind });
        removable &&= immutable && item.init && value.pure && counts && !counts.get(item);
      }
      if (removable) { changed = true; return ''; }
    }
    if (node.type !== 'if') {
      const write = assignment(program, node);
      if (write) {
        const value = evaluate(expression(program, write.init), env, skillId), binding = env.get(write.name);
        onAssignment?.({ ...write, program, value, binding });
        if (binding?.invariant && value.pure && Object.is(value.value, binding.value)) { changed = true; return ''; }
      }
      const raw = program.code.slice(node.start, node.end);
      return !raw || raw.endsWith(';') ? raw : raw + ';';
    }
    const expr = expression(program, node.condition), value = evaluate(expr, env, skillId);
    if (value.pure && value.truth !== undefined) {
      changed = true;
      const selected = value.truth ? node.consequent : node.alternate;
      if (!selected) return '';
      if (inList && selected.type === 'block' && !selected.children.some(child => child.type === 'declaration')) {
        return '\n' + list(selected.children, selected.innerStart, selected.innerEnd, env).code + '\n';
      }
      return statement(selected, env, inList);
    }
    const condition = conditionText(program, expr, env, skillId);
    if (condition !== program.code.slice(expr.start, expr.end)) changed = true;
    const head = program.code.slice(node.start, program.tokens[node.open].end) + condition
      + program.code.slice(program.tokens[node.close].start, node.consequent.start);
    // Keep an empty statement as an unbraced body, so a following else cannot move.
    const consequent = statement(node.consequent, new Map(env)) || ';';
    const alternate = node.alternate ? program.code.slice(node.consequent.end, node.alternate.start)
      + (statement(node.alternate, new Map(env)) || ';') : '';
    return head + consequent + alternate;
  };
  return { ...list(program.children, 0, program.code.length, inherited), changed };
}

/** Specialize one effect occurrence; shared declarations are analyzed with all its hooks. */
function pruneScopedCode(variables, codes, object) {
  const original = { variables: variables || '', codes, changed: false };
  const match = object?.kind === 'skill' && /^skill:(\d+)$/.exec(object.key || '');
  if (!match) return original;
  const skillId = Number(match[1]);
  if (!Number.isSafeInteger(skillId)) return original;
  try {
    const originals = [original.variables, ...codes];
    const run = sources => {
      const parsed = sources.map(parse), sites = writeSites(parsed), writes = new Set(sites.map(site => site.name));
      const counts = declarationReads(parsed);
      const root = new Map([['skill', { value: writes.has('skill') ? UNKNOWN : SKILL, initialized: true }],
        ...[['self', 'Pet'], ['oppo', 'Pet'], ['arena', 'Arena']].map(([name, type]) => [name,
          { value: UNKNOWN, initialized: true, type: writes.has(name) ? undefined : type }])]);
      const shared = render(parsed[0], root, writes, skillId, counts);
      const inherited = new Map([...shared.env].map(([name, binding]) => [name, { ...binding, shared: Boolean(binding.initializer) }]));
      const assignments = new Map();
      for (const program of parsed.slice(1)) {
        const found = new Map();
        render(program, inherited, writes, skillId, null, write => found.set(write.offset, write));
        assignments.set(program, found);
      }
      for (const [name, binding] of inherited) {
        const initial = binding.initializer;
        if (binding.kind !== 'let' || !initial?.pure || initial.value === UNKNOWN || initial.value === SKILL) continue;
        const uniform = sites.filter(site => site.name === name).every(site => {
          const write = assignments.get(site.program)?.get(site.offset);
          // Complex writes (including assignments inside calls/conditions) stay unknown.
          if (!write?.binding?.initialized) return false;
          if (!write.binding.shared) return true; // A local declaration shadows this name.
          return write.value.pure && Object.is(write.value.value, initial.value);
        });
        if (uniform) inherited.set(name, { ...binding, value: initial.value, invariant: true });
      }
      const hooks = parsed.slice(1).map(program => render(program, inherited, writes, skillId, counts));
      return { sources: [shared.code, ...hooks.map(hook => hook.code)], changed: shared.changed || hooks.some(hook => hook.changed) };
    };
    let sources = originals, changed = false;
    // Reanalyze the surviving hooks: removed branches can eliminate dynamic writes.
    for (let pass = 0; pass < 20; pass++) {
      const next = run(sources);
      changed ||= next.changed;
      if (next.sources.every((source, index) => source === sources[index])) break;
      sources = next.sources;
    }
    if (!changed) return original;
    const formatted = sources.map((source, index) => source === originals[index] ? source : formatCode(source));
    return { variables: formatted[0], codes: formatted.slice(1), changed: true };
  } catch {
    return original;
  }
}

/** 裁剪死代码分支与未用变量。 */
export function pruneEffectCode(variables, codes, object) {
  return pruneScopedCode(variables, codes, object);
}

export const hasExecutableCode = code => /[^\s;{}]/.test(maskNonCode(code || ''));
