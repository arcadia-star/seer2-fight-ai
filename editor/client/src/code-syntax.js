/** Mask strings and comments without changing source offsets or line breaks. */
export function maskNonCode(code) {
  const mask = code.split('');
  let mode = 'code';
  let quote = '';
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i], next = code[i + 1];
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

/** Read a complete call, including nested arguments and multiline calls. */
export function readCall(code, mask, open) {
  const stack = [], args = [];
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

/** Enumerate both free calls and member calls; nested calls remain visible. */
export function* codeCalls(code, mask = maskNonCode(code)) {
  const pattern = /(?<![\w$.])([A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*(?:\s*\.\s*[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*)*)\s*\(|(?<=[)\]])\s*\.\s*([A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*)\s*\(/g;
  for (const match of mask.matchAll(pattern)) {
    const open = match.index + match[0].lastIndexOf('(');
    const source = match[1] || match[2];
    yield { name: source.replace(/\s/g, ''), index: match.index + match[0].indexOf(source), open, ...readCall(code, mask, open) };
  }
}
