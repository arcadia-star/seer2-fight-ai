import { parse, expression } from './dsl-syntax.js';
import { BUILTIN_FUNCTIONS } from './builtin-functions.js';

const builtinResults = new Map(BUILTIN_FUNCTIONS.map(fn => [fn.key, fn.returns]));
const booleanOps = new Set(['==', '===', '!=', '!==', '>', '<', '>=', '<=', '&&', '||']);

// Incomplete code and calls without a declared return type remain unknown.
// Only diagnose a mismatch when the return shape is statically decidable.
function resultType(node, bindings) {
  switch (node.type) {
    case 'group': return resultType(node.child, bindings);
    case 'literal': return Number.isInteger(node.value) ? 'number' : typeof node.value === 'number' ? 'fraction' : typeof node.value;
    case 'binary': return booleanOps.has(node.op) ? 'boolean' : 'number';
    case 'unary': return node.op === '!' ? 'boolean' : 'number';
    case 'call': return node.callee.type === 'identifier' ? builtinResults.get(node.callee.name) : undefined;
    case 'identifier': return bindings.get(node.name);
  }
}

function compatible(program, first, last, expected, bindings) {
  const { tokens, pairs } = program;
  const text = i => tokens[i]?.text;
  while (text(first) === '(' && pairs.get(first) === last - 1) { first++; last--; }
  if (first >= last) return false;
  // Split only at the outer conditional, ignoring calls and object literals.
  let question, depth = 0;
  for (let i = first; i < last; i++) {
    if (pairs.get(i) > i) { i = pairs.get(i); continue; }
    if (text(i) === '?' && depth++ === 0) question = i;
    if (text(i) === ':' && depth && --depth === 0) {
      return compatible(program, question + 1, i, expected, bindings)
        && compatible(program, i + 1, last, expected, bindings);
    }
  }
  if (text(first) === '{' && pairs.get(first) === last - 1) {
    if (expected !== 'result' && expected !== 'previewResult' && expected !== 'gateLazy' && expected !== 'gatePreview') return false;
    const props = new Map();
    for (let i = first + 1; i < last - 1;) {
      const key = text(i).replace(/^['"]|['"]$/g, '');
      const start = text(i + 1) === ':' ? i + 2 : i;
      i = start;
      while (i < last - 1 && text(i) !== ',') i = (pairs.get(i) ?? i) + 1;
      props.set(key, [start, i]);
      i++;
    }
    const ok = props.get('ok');
    if (!ok || !compatible(program, ...ok, 'boolean', bindings)) return false;
    if (text(ok[0]) === 'false' && ok[1] === ok[0] + 1) {
      return !props.has('reason') || compatible(program, ...props.get('reason'), 'string', bindings);
    }
    if (expected === 'previewResult' || expected === 'gatePreview') {
      if (props.has('chance') && !compatible(program, ...props.get('chance'), 'number', bindings)) return false;
      if (props.has('min') && props.has('max')) {
        return compatible(program, ...props.get('min'), 'number', bindings)
          && compatible(program, ...props.get('max'), 'number', bindings);
      }
      if (expected === 'gatePreview') {
        return !props.has('value') || compatible(program, ...props.get('value'), 'number', bindings);
      }
    }
    if (expected === 'gateLazy') {
      if (props.has('reason') && !compatible(program, ...props.get('reason'), 'string', bindings)) return false;
      return !props.has('value') || compatible(program, ...props.get('value'), 'number', bindings);
    }
    return props.has('value') && compatible(program, ...props.get('value'), 'number', bindings);
  }
  const type = resultType(expression(program, [first, last]), bindings);
  return type === undefined || type === expected;
}

export function validAttrResult(source, expected, parameter) {
  try {
    const program = parse(source.trimStart().startsWith('{') ? source : 'return ' + source);
    let valid = true;
    function returns(node, bindings) {
      if (!node) return false;
      if (node.type === 'block') {
        const scope = new Map(bindings);
        return node.children.some(child => returns(child, scope));
      }
      if (node.type === 'if') {
        const yes = returns(node.consequent, new Map(bindings));
        const no = returns(node.alternate, new Map(bindings));
        return yes && no;
      }
      if (node.type === 'declaration' && node.kind === 'const') {
        for (const { name, init } of node.declarations) {
          if (init) bindings.set(name, resultType(expression(program, init), bindings));
        }
      }
      if (node.type !== 'simple' || program.tokens[node.range[0]].text !== 'return') return false;
      valid &&= compatible(program, node.range[0] + 1, node.range[1], expected, bindings);
      return true;
    }
    const bindings = new Map(parameter ? [[parameter, 'number']] : []);
    return returns({ type: 'block', children: program.children }, bindings) && valid;
  } catch {
    // The shared parser also serves pruning and skips unsupported statements.
    return true;
  }
}
