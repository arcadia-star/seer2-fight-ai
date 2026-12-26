// The editor's JavaScript-like code includes enum literals and parameter placeholders.
// Keep those tokens, strings and comments intact while arranging whitespace.
const TOKEN = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\{\{\s*[\w$\u4e00-\u9fa5]+\s*\}\}|(?:skill|buff|item|weather|system|petSex|petType|petCharacter|skillCategory|hurtCategory|itemCategory|hurtType):[\w:]+|(?:atk|def|spk|spf|spd|hit|eva)(?:&(?:atk|def|spk|spf|spd|hit|eva))+\b|(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*|>>>=|===|!==|\*\*=|&&=|\|\|=|\?\?=|>>>|<<=|>>=|=>|==|!=|<=|>=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|&&|\|\||\?\?|\+\+|--|\*\*|<<|>>|\?\.|\.\.\.|[^\s]/g;
const OPERATORS = /^(?:[+\-*/%=<>!~&|^?:]+|=>)$/;
const CONTROL = new Set(['if', 'while', 'for', 'switch', 'catch', 'with', 'function']);
const CONTINUATIONS = new Set(['else', 'catch', 'finally', 'while']);
const LINE_WIDTH = 100;

function tokensFor(code) {
  const tokens = [];
  let breaks = 0;
  for (const match of code.matchAll(TOKEN)) {
    const text = match[0];
    if (/^\s+$/.test(text)) {
      breaks = Math.min(2, (text.match(/\n/g) || []).length);
      continue;
    }
    if (/^["'`]$/.test(text) || (text === '/' && code[match.index + 1] === '*')) {
      throw new Error('请先补全字符串或块注释');
    }
    const prev = tokens.at(-1);
    if (text === '/' && (!prev || /^(?:[=(,:\[!&|?]|return|throw)$/.test(prev.text))) {
      throw new Error('暂不支持格式化正则表达式字面量');
    }
    const comment = text.startsWith('//') || text.startsWith('/*');
    const unary = /^[!~]$/.test(text) || (/^(?:\+|-|\+\+|--)$/.test(text)
      && (!prev || OPERATORS.test(prev.text) || ['(', '[', '{', ',', ';', 'return', 'throw'].includes(prev.text)));
    tokens.push({ text, breaks, comment, unary });
    breaks = 0;
  }
  return tokens;
}

function spaceBetween(prev, token) {
  if (!prev) return false;
  const a = prev.text, b = token.text;
  if (token.comment || prev.comment) return true;
  if (b === '(') return CONTROL.has(a) || OPERATORS.test(a) || a === ',';
  if ([',', ';', ')', ']', '.', '?.'].includes(b) || ['(', '[', '.', '?.'].includes(a)) return false;
  if (b === '[' && !OPERATORS.test(a) && a !== ',') return false;
  if (prev.unary) return /[+-]$/.test(a) && /^[+-]/.test(b);
  if (b === ':' && !token.ternary) return false;
  return a === ',' || a === ';' || a === ':' || b === '{' || a === '}'
    || OPERATORS.test(a) || OPERATORS.test(b) || b === 'else'
    || /[\w$\u4e00-\u9fa5'"`]$/.test(a) && /^[\w$\u4e00-\u9fa5'"`]/.test(b);
}

/** Only break inside parentheses, where line breaks cannot change statement boundaries. */
function logicalGroups(tokens) {
  const groups = new Map(), stack = [];
  const widths = [0];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index], text = token.text;
    widths.push(widths.at(-1) + text.length + Number(spaceBetween(tokens[index - 1], token)));
    if (token.comment) continue;
    if (['(', '[', '{'].includes(text)) stack.push({ open: index, text, operators: [], separated: false });
    else if ([')', ']', '}'].includes(text)) {
      const group = stack.pop();
      if (text === ')' && group?.text === '(' && group.operators.length && !group.separated) {
        groups.set(group.open, { ...group, close: index, width: widths[index + 1] - widths[group.open] });
      }
    } else if (stack.length) {
      if (text === '||' || text === '&&') stack.at(-1).operators.push(index);
      if (text === ',' || text === ';') stack.at(-1).separated = true;
    }
  }
  return groups;
}

/** Format the current code without changing literal values or adding semicolons. */
export function formatCode(code) {
  const tokens = tokensFor(String(code ?? ''));
  const groups = logicalGroups(tokens), wrapBefore = new Set();
  let output = '';
  const stack = [];
  let ternaryDepth = 0;
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const newline = (blank = false) => {
    output = output.replace(/[ \t]+$/, '');
    if (output && !output.endsWith('\n')) output += '\n';
    if (blank && output && !output.endsWith('\n\n')) output += '\n';
  };
  const write = (text, space = false) => {
    if (!output || output.endsWith('\n')) output += '    '.repeat(stack.length);
    else if (space && !/[ \t]$/.test(output)) output += ' ';
    output += text;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i], prev = tokens[i - 1], next = tokens[i + 1];
    const text = token.text;
    if (pairs[text]) {
      if (stack.at(-1) !== pairs[text]) throw new Error(`括号「${text}」不匹配`);
      stack.pop();
    }
    if (wrapBefore.has(i)) newline();
    if (token.breaks && !(prev?.text === '}' && CONTINUATIONS.has(text))) newline(token.breaks > 1);
    if (text === '}') {
      if (prev?.text !== '{') newline();
      write(text);
      if (next && !next.comment && !CONTINUATIONS.has(next.text)
        && ![')', ']', '}', ',', ';', '.', '?.', '('].includes(next.text) && !OPERATORS.test(next.text)) newline();
    } else if (text === '{') {
      write(text, spaceBetween(prev, token));
      stack.push(text);
      if (next?.text !== '}') newline();
    } else if (text === '(' || text === '[') {
      const group = groups.get(i);
      if (group && output.length - output.lastIndexOf('\n') - 1 + group.width > LINE_WIDTH) {
        for (const start of [i, ...group.operators]) {
          let index = start + 1;
          // Keep comments attached to the preceding operand; never split their contents.
          while (tokens[index]?.comment) index++;
          wrapBefore.add(index);
        }
        wrapBefore.add(group.close);
      }
      write(text, spaceBetween(prev, token));
      stack.push(text);
    } else if (text === ';') {
      write(text);
      if (!stack.includes('(') && !(next?.comment && !next.breaks)) newline();
    } else {
      if (text === '?') ternaryDepth += 1;
      if (text === ':' && ternaryDepth) { token.ternary = true; ternaryDepth -= 1; }
      write(text, spaceBetween(prev, token));
      if (text.startsWith('//')) newline();
    }
  }
  if (stack.length) throw new Error(`括号「${stack.at(-1)}」尚未闭合`);
  return output.trim();
}
