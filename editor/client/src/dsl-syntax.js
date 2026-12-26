import { maskNonCode } from './code-syntax.js';
import { buffOptionLabelOffsets } from './buff-arguments.js';

// Shared DSL subset for preview pruning and attribute callback analysis.
// Callers preserve unsupported code and skip inconclusive diagnostics.
const TOKEN = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|(?:skill|buff|item|weather|system|petSex|petType|petCharacter|skillCategory|hurtCategory|itemCategory|hurtType):\d+(?![\w:])|(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*|>>>=|===|!==|\*\*=|&&=|\|\|=|\?\?=|>>>|<<=|>>=|=>|==|!=|<=|>=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|&&|\|\||\?\?|\+\+|--|\*\*|<<|>>|\?\.|\.\.\.|[^\s]/g;
export const IDENTIFIER = /^[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*$/;
const UNSUPPORTED = new Set(['var', 'function', 'class', 'for', 'while', 'do', 'switch', 'try', 'catch',
  'finally', 'with', 'eval', 'delete', 'await', 'yield', 'break', 'continue', 'throw', '=>']);
export const ASSIGNMENT = /^(?:=|[+\-*/%&|^]=|&&=|\|\|=|\?\?=|\*\*=|<<=|>>=|>>>=|\+\+|--)$/;
const BINARY = new Set(['+', '-', '*', '/', '%', '**', '<', '>', '<=', '>=', '==', '!=', '===', '!==',
  '&&', '||', '??', '&', '|', '^', '<<', '>>', '>>>', 'in', 'instanceof', ',', '.', '?.', '?', ':']);
const continuesLine = (text, next) => text !== '++' && text !== '--' && (BINARY.has(text) || ASSIGNMENT.test(text)
  || (next ? ['(', '['].includes(text) : ['!', '~', 'typeof', 'void', 'new'].includes(text)));
export const PRECEDENCE = { '||': 1, '&&': 2, '==': 3, '!=': 3, '===': 3, '!==': 3,
  '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
export function parse(code) {
  const tokens = [], pairs = new Map(), stack = [];
  for (const match of code.matchAll(TOKEN)) {
    const text = match[0];
    if (/^\s|^\/\//.test(text) || text.startsWith('/*')) continue;
    if (UNSUPPORTED.has(text) || /^["'`]$/.test(text) || text.startsWith('`')) throw Error('Unsupported syntax');
    if (/^0\d+$/.test(text)) throw Error('Ambiguous legacy numeric literal');
    const prev = tokens.at(-1)?.text;
    if (text === '/' && (!prev || !/^[\w$\u4e00-\u9fa5'"\d]/.test(prev) && ![')', ']'].includes(prev))) throw Error('Regular expression');
    const token = { text, start: match.index, end: match.index + text.length };
    const index = tokens.length;
    if (['(', '[', '{'].includes(text)) stack.push(index);
    if ([')', ']', '}'].includes(text)) {
      const open = stack.pop();
      if (tokens[open]?.text !== { ')': '(', ']': '[', '}': '{' }[text]) throw Error('Unbalanced code');
      pairs.set(open, index);
      pairs.set(index, open);
    }
    tokens.push(token);
  }
  if (stack.length) throw Error('Unbalanced code');
  // An unfinished comment must not turn the remainder into apparently empty code.
  if (/\/\*|["'`]/.test(maskNonCode(code))) throw Error('Unfinished literal');
  let cursor = 0;
  const at = () => tokens[cursor]?.text;
  const simpleEnd = () => {
    const start = cursor;
    while (cursor < tokens.length) {
      const token = tokens[cursor], prev = tokens[cursor - 1];
      if (token.text === ';') return ++cursor;
      if (token.text === '}') return cursor;
      if (cursor > start && /[\r\n]/.test(code.slice(prev.end, token.start))
        && (tokens[start].text === 'return' && cursor === start + 1
          || !continuesLine(prev.text, false) && !continuesLine(token.text, true))) return cursor;
      if (['(', '[', '{'].includes(token.text)) cursor = pairs.get(cursor) + 1;
      else cursor++;
    }
    return cursor;
  };
  const statement = () => {
    const first = cursor, start = tokens[first].start;
    let node;
    if (at() === '{') {
      const close = pairs.get(cursor++), children = [];
      while (cursor < close) children.push(statement());
      if (cursor !== close) throw Error('Invalid block');
      cursor++;
      node = { type: 'block', children, innerStart: tokens[first].end, innerEnd: tokens[close].start };
    } else if (at() === 'if') {
      if (tokens[++cursor]?.text !== '(') throw Error('Invalid if');
      const open = cursor, close = pairs.get(open);
      cursor = close + 1;
      const consequent = statement();
      let alternate = null;
      if (at() === 'else') { cursor++; alternate = statement(); }
      if ([consequent, alternate].some(child => child?.type === 'declaration')) throw Error('Unbraced declaration');
      node = { type: 'if', condition: [open + 1, close], open, close, consequent, alternate };
    } else {
      if (['else', '}', ')', ']', '/'].includes(at())) throw Error('Invalid statement');
      const last = simpleEnd(), end = tokens[last - 1]?.text === ';' ? last - 1 : last;
      if (last <= first) throw Error('Invalid statement');
      node = { type: tokens[first].text === ';' ? 'empty' : 'simple', range: [first, end] };
      if (['let', 'const'].includes(tokens[first].text)) {
        const declarations = [];
        let index = first + 1;
        while (index < end) {
          const name = tokens[index];
          if (!IDENTIFIER.test(name.text)) throw Error('Destructuring declaration');
          const declaration = { name: name.text, offset: name.start, init: null };
          index++;
          if (tokens[index]?.text === '=') {
            const init = ++index;
            while (index < end && tokens[index].text !== ',') {
              if (['(', '[', '{'].includes(tokens[index].text)) index = pairs.get(index) + 1;
              else index++;
            }
            if (index === init) throw Error('Missing initializer');
            declaration.init = [init, index];
          }
          declarations.push(declaration);
          if (index < end && tokens[index++].text !== ',') throw Error('Invalid declaration');
        }
        if (!declarations.length) throw Error('Missing declaration');
        node = { ...node, type: 'declaration', kind: tokens[first].text, declarations };
      }
    }
    return { ...node, start, end: tokens[cursor - 1].end };
  };
  const children = [];
  while (cursor < tokens.length) children.push(statement());
  return { code, tokens, pairs, children, optionLabels: buffOptionLabelOffsets(code) };
}

export function expression(program, [first, last]) {
  const { tokens, pairs } = program;
  let cursor = first;
  const read = (minimum = 1) => {
    const token = tokens[cursor++];
    if (!token || cursor > last) throw Error('Missing expression');
    let node;
    if (token.text === '(') {
      node = { type: 'group', child: read(), start: token.start };
      if (tokens[cursor++]?.text !== ')') throw Error('Invalid group');
    } else if (['!', '+', '-'].includes(token.text)) node = { type: 'unary', op: token.text, child: read(7), start: token.start };
    else if (/^(?:\d|0[xX])/.test(token.text) || /^(?:skill|buff|item|weather|system|petSex|petType|petCharacter|skillCategory|hurtCategory|itemCategory|hurtType):\d+$/.test(token.text)) {
      node = { type: 'literal', value: Number(token.text.replace(/^(?:skill|buff|item|weather|system|petSex|petType|petCharacter|skillCategory|hurtCategory|itemCategory|hurtType):/, '')), start: token.start };
    } else if (['true', 'false', 'null'].includes(token.text)) {
      node = { type: 'literal', value: { true: true, false: false, null: null }[token.text], start: token.start };
    } else if (/^(['"])[^\\]*\1$/.test(token.text)) node = { type: 'literal', value: token.text.slice(1, -1), start: token.start };
    else if (IDENTIFIER.test(token.text)) node = { type: 'identifier', name: token.text, start: token.start };
    else throw Error('Unsupported expression');
    node.end = tokens[cursor - 1].end;
    while (cursor < last) {
      const text = tokens[cursor].text;
      if (text === '.' && IDENTIFIER.test(tokens[cursor + 1]?.text || '')) {
        node = { type: 'member', owner: node, key: tokens[cursor + 1].text, start: node.start, end: tokens[cursor + 1].end };
        cursor += 2;
      } else if (text === '(') {
        const close = pairs.get(cursor++), args = [];
        if (close >= last) throw Error('Invalid call');
        while (cursor < close) {
          if (program.optionLabels.has(tokens[cursor].start)) cursor += 2;
          args.push(read());
          if (cursor < close && tokens[cursor++]?.text !== ',') throw Error('Invalid argument');
        }
        if (cursor !== close) throw Error('Invalid call');
        node = { type: 'call', callee: node, args, start: node.start, end: tokens[cursor++].end };
      } else if (text === '[') {
        const close = pairs.get(cursor);
        if (close >= last) throw Error('Invalid access');
        node = { type: 'opaque', start: node.start, end: tokens[close].end };
        cursor = close + 1;
      } else break;
    }
    while (cursor < last && PRECEDENCE[tokens[cursor].text] >= minimum) {
      const op = tokens[cursor++].text, right = read(PRECEDENCE[op] + 1);
      node = { type: 'binary', op, left: node, right, start: node.start, end: right.end };
    }
    return node;
  };
  try {
    const node = read();
    if (cursor === last) return node;
  } catch { /* Unknown expressions stay opaque. */ }
  return { type: 'opaque', start: tokens[first]?.start ?? 0, end: tokens[last - 1]?.end ?? 0 };
}
