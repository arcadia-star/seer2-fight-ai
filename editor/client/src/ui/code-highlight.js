import { CODE_KEYWORDS } from '../model.js';
import { h } from './dom.js';

/** 整段扫描，保证字符串和跨行注释中的内容不会被当成代码。 */
export function tokenizeCode(code) {
  const tokens = [];
  const word = /[A-Za-z0-9_$\u4e00-\u9fa5]/;
  let i = 0;
  const add = (end, cls) => { tokens.push({ start: i, end, cls }); i = end; };
  while (i < code.length) {
    const ch = code[i];
    if (code.startsWith('//', i)) {
      const end = code.indexOf('\n', i);
      add(end < 0 ? code.length : end, 'tok-com preview-comment');
    } else if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      add(end < 0 ? code.length : end + 2, 'tok-com preview-comment');
    } else if (ch === '"' || ch === "'" || ch === '`') {
      let end = i + 1;
      while (end < code.length) {
        if (code[end] === '\\') { end += 2; continue; }
        if (code[end++] === ch) break;
      }
      add(Math.min(end, code.length), 'tok-str');
    } else if (ch === '$' && word.test(code[i + 1] || '')) {
      let end = i + 1;
      while (end < code.length && word.test(code[end])) end++;
      add(end, 'tok-placeholder');
    } else if (ch === '{' && /^\{\{\s*[\w\u4e00-\u9fa5]+\s*\}\}/.test(code.slice(i))) {
      add(code.indexOf('}}', i) + 2, 'tok-placeholder');
    } else if (ch === '#' && /[A-Za-z_]/.test(code[i + 1] || '')) {
      let end = i + 1;
      while (end < code.length && word.test(code[end])) end++;
      add(end, 'tok-key preview-hook');
    } else if (/[0-9]/.test(ch)) {
      add(i + code.slice(i).match(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/)[0].length, 'tok-num');
    } else if (word.test(ch)) {
      let end = i + 1;
      while (end < code.length && word.test(code[end])) end++;
      const value = code.slice(i, end);
      const isCall = /^\s*\(/.test(code.slice(end));
      add(end, CODE_KEYWORDS.includes(value) || isCall ? 'tok-key' : 'tok-var');
    } else i++;
  }
  return tokens;
}

/** 保留原始文本和换行，仅插入带颜色的文本节点。 */
export function highlightedCode(source) {
  const nodes = [];
  let cursor = 0;
  for (const token of tokenizeCode(source)) {
    if (cursor < token.start) nodes.push(document.createTextNode(source.slice(cursor, token.start)));
    nodes.push(h('span', { class: token.cls, text: source.slice(token.start, token.end) }));
    cursor = token.end;
  }
  if (cursor < source.length) nodes.push(document.createTextNode(source.slice(cursor)));
  return nodes;
}
