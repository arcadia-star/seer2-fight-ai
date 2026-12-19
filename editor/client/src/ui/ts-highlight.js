import { h } from './dom.js';

export function highlightedTs(source) {
  const pattern = /\/\/[^\n]*|#\[[^\]\r\n]*\]|\b(?:export|type|interface|extends|readonly|declare|function|const|Array|Record|string|number|i32|any|boolean|true|false|null)\b|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\b\d+(?:\.\d+)?\b/g;
  const out = [];
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > cursor) out.push(h('span', { class: 'ts-text', text: source.slice(cursor, match.index) }));
    const token = match[0];
    let cls = 'ts-keyword';
    if (token.startsWith('//')) cls = 'ts-comment';
    else if (token.startsWith('#[')) cls = 'ts-annotation';
    else if (token.startsWith("'") || token.startsWith('"')) cls = 'ts-string';
    else if (/^\d/.test(token)) cls = 'ts-number';
    else if (['string', 'number', 'i32', 'any', 'boolean', 'Array', 'Record'].includes(token)) cls = 'ts-type';
    out.push(h('span', { class: cls, text: token }));
    cursor = match.index + token.length;
  }
  if (cursor < source.length) out.push(h('span', { class: 'ts-text', text: source.slice(cursor) }));
  return out;
}
