/**
 * code-editor.js —— 轻量代码编辑器（无第三方依赖）
 *
 * 能力：
 *   - 语法高亮（关键字 / 数字 / 字符串 / 注释 / 占位符 / 上下文变量），用透明 textarea + 高亮叠层实现
 *   - 行号、随滚动同步
 *   - 自动补全弹窗（↑↓ 选择，Enter/Tab 采纳，Esc 关闭），补全来源由外部 complete() 提供
 *   - 诊断列表（错误/警告），点击可定位，错误区间在叠层里画波浪线
 *   - 格式化按钮统一四个空格缩进，并保留配置枚举、占位符和注释
 *
 * 用法：
 *   const ed = createCodeEditor({
 *     value, placeholder,
 *     complete: (code, cursor) => ({ items, start, end }),
 *     diagnose: (code) => Diagnostic[],
 *     onChange: (code) => {},
 *   });
 *   container.append(ed.el);
 */
import { tokenizeCode } from './code-highlight.js';
import { maskNonCode } from '../code-syntax.js';
import { formatCode } from '../code-format.js';

const LINE_HEIGHT = 21;
const PAD_TOP = 10;
const PAD_LEFT = 12;
const CLOSING_BRACKETS = new Map([['{', '}'], ['(', ')']]);

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 新增的左括号只复用未被其他括号占用的右括号。 */
function needsClosingBracket(code, open) {
  const visible = maskNonCode(code);
  const opening = visible[open], closing = CLOSING_BRACKETS.get(opening);
  if (!closing) return false;
  let depth = 0;
  for (let i = 0; i < visible.length; i += 1) {
    if (i === open) continue;
    if (visible[i] === opening) depth += 1;
    else if (visible[i] === closing) {
      if (depth > 0) depth -= 1;
      else if (i > open) return false;
    }
  }
  return true;
}

/**
 * @param {object} options
 * @param {string} [options.value]
 * @param {string} [options.placeholder]
 * @param {(code:string, cursor:number)=>{items:Array,start:number,end:number}} [options.complete]
 * @param {(code:string)=>Array} [options.diagnose]
 * @param {(code:string)=>Array<{start:number,end:number,label:string}>} [options.references]
 * @param {(code:string)=>void} [options.onChange]
 */
export function createCodeEditor(options = {}) {
  const {
    value = '',
    placeholder = '// 在这里写效果代码',
    complete = () => ({ items: [], start: 0, end: 0 }),
    diagnose = () => [],
    references = () => [],
    onChange = () => {},
  } = options;

  const el = document.createElement('div');
  el.className = 'ce';

  const head = document.createElement('div');
  head.className = 'ce-head';
  const formatStatus = document.createElement('span');
  formatStatus.className = 'ce-format-status';
  formatStatus.setAttribute('role', 'status');
  formatStatus.hidden = true;
  const formatButton = document.createElement('button');
  formatButton.type = 'button';
  formatButton.className = 'btn btn-sm btn-ghost ce-format';
  formatButton.textContent = '格式化';
  formatButton.title = '格式化代码（四个空格缩进）';
  head.append(formatStatus, formatButton);

  const body = document.createElement('div');
  body.className = 'ce-body';

  const gutter = document.createElement('div');
  gutter.className = 'ce-gutter';
  const gutterInner = document.createElement('div');
  gutter.appendChild(gutterInner);

  const scroll = document.createElement('div');
  scroll.className = 'ce-scroll';

  const pre = document.createElement('pre');
  pre.className = 'ce-highlight';
  pre.setAttribute('aria-hidden', 'true');

  const ta = document.createElement('textarea');
  ta.className = 'ce-input';
  ta.spellcheck = false;
  ta.value = value;
  ta.placeholder = placeholder;

  const popup = document.createElement('div');
  popup.className = 'ce-complete';
  popup.hidden = true;

  scroll.append(pre, ta, popup);
  body.append(gutter, scroll);
  const diagBox = document.createElement('div');
  diagBox.className = 'ce-diag';
  el.append(head, body, diagBox);

  /** @type {Array} */
  let diagnostics = [];
  let referenceHints = [];
  let compItems = [];
  let compIndex = -1;
  let compRange = { start: 0, end: 0 };
  let disposed = false;
  const snapshot = () => ({ value: ta.value, start: ta.selectionStart, end: ta.selectionEnd });
  let draftHistory = [snapshot()];
  let draftIndex = 0;

  function notifyChange() {
    if (el.closest('.modal-overlay') && draftHistory[draftIndex].value !== ta.value) {
      draftHistory.splice(draftIndex + 1);
      draftHistory.push(snapshot());
      if (draftHistory.length > 200) draftHistory.shift();
      draftIndex = draftHistory.length - 1;
    }
    onChange(ta.value);
  }

  function restoreDraft(direction) {
    const next = draftIndex + direction;
    if (next < 0 || next >= draftHistory.length) return;
    draftIndex = next;
    const state = draftHistory[draftIndex];
    ta.value = state.value;
    ta.setSelectionRange(state.start, state.end);
    formatStatus.hidden = true;
    onChange(ta.value);
    hidePopup();
    renderHighlight();
    scheduleRefresh();
  }

  /* ---------------- 高亮 ---------------- */

  function renderHighlight() {
    const code = ta.value;
    const cursor = ta.selectionStart;
    referenceHints = references(code);
    ta.removeAttribute('title');
    const referenceAt = new Array(code.length).fill(null);
    for (const [index, hint] of referenceHints.entries()) {
      for (let k = hint.start; k < hint.end && k < code.length; k += 1) referenceAt[k] = index;
    }
    const classes = new Array(code.length).fill(null);
    for (const t of tokenizeCode(code)) {
      if (!t.cls) continue;
      for (let k = t.start; k < t.end && k < classes.length; k += 1) classes[k] = t.cls;
    }
    for (const d of diagnostics) {
      if (typeof d.index !== 'number') continue;
      const len = d.length || 1;
      for (let k = d.index; k < d.index + len && k < classes.length; k += 1) {
        classes[k] = `${classes[k] || ''} ${d.severity === 'error' ? 'tok-err' : 'tok-err'}`.trim();
      }
    }

    let html = '';
    let buf = '';
    let bufCls = null;
    let bufReference = null;
    const flush = () => {
      if (buf === '') return;
      const reference = bufReference === null ? '' : ` data-code-reference="${bufReference}"`;
      html += bufCls || reference ? `<span class="${bufCls || ''}"${reference}>${escapeHtml(buf)}</span>` : escapeHtml(buf);
      buf = '';
    };
    for (let i = 0; i < code.length; i += 1) {
      if (i === cursor) {
        flush();
        html += '<span class="ce-caret-marker"></span>';
      }
      const cls = classes[i];
      if (cls !== bufCls || referenceAt[i] !== bufReference) {
        flush();
        bufCls = cls;
        bufReference = referenceAt[i];
      }
      buf += code[i];
    }
    if (cursor >= code.length) {
      flush();
      html += '<span class="ce-caret-marker"></span>';
    }
    flush();
    pre.innerHTML = html + '\n';
    renderGutter();
    autosize();
  }

  function renderGutter() {
    const lines = ta.value.split('\n').length;
    let out = '';
    for (let i = 1; i <= lines; i += 1) out += `${i}\n`;
    gutterInner.textContent = out || '1\n';
    gutterInner.style.lineHeight = LINE_HEIGHT + 'px';
  }

  /** textarea 自适应高度：不使用内部滚动，滚动交给 .ce-body，叠层与行号自然同步 */
  function autosize() {
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(170, ta.scrollHeight)}px`;
  }

  /* ---------------- 诊断面板 ---------------- */

  function renderDiagnostics() {
    diagBox.innerHTML = '';
    if (!diagnostics.length) {
      const ok = document.createElement('div');
      ok.className = 'ce-diag-ok';
      ok.textContent = '✓ 没有发现问题';
      diagBox.appendChild(ok);
      return;
    }
    const order = { error: 0, warning: 1 };
    const sorted = diagnostics.slice().sort((a, b) => (order[a.severity] ?? 2) - (order[b.severity] ?? 2));
    for (const d of sorted) {
      const row = document.createElement('div');
      row.className = `ce-diag-item ${d.severity === 'error' ? 'err' : 'warn'}`;
      const icon = document.createElement('span');
      icon.textContent = d.severity === 'error' ? '✕' : '!';
      const msg = document.createElement('span');
      msg.className = 'grow';
      msg.textContent = d.message;
      row.append(icon, msg);
      if (typeof d.index === 'number') {
        row.style.cursor = 'pointer';
        row.addEventListener('click', () => {
          ta.focus();
          ta.setSelectionRange(d.index, d.index + (d.length || 0));
          renderHighlight();
        });
      }
      diagBox.appendChild(row);
    }
  }

  function refreshDiagnostics() {
    diagnostics = diagnose(ta.value) || [];
    renderDiagnostics();
    renderHighlight();
  }

  /* ---------------- 补全弹窗 ---------------- */

  function hidePopup() {
    popup.hidden = true;
    compItems = [];
    compIndex = -1;
  }

  function showPopup({ explicit = false } = {}) {
    const cursor = ta.selectionStart;
    const code = ta.value;
    // 自动补全仅由英文字母触发；其他位置可用 Ctrl+Space 主动查看。
    if (!explicit && !/[A-Za-z]/.test(code[cursor - 1] || '')) {
      hidePopup();
      return;
    }
    const result = complete(code, cursor) || { items: [], start: cursor, end: cursor };
    compRange = { start: result.start, end: result.end };
    compItems = result.items || [];
    if (!compItems.length) {
      hidePopup();
      return;
    }
    compIndex = compItems.findIndex((it) => !it.blocked);
    if (compIndex < 0) compIndex = 0;

    popup.innerHTML = '';
    let lastGroup = null;
    compItems.forEach((item, idx) => {
      if (item.group && item.group !== lastGroup) {
        lastGroup = item.group;
        const g = document.createElement('div');
        g.className = 'ce-complete-group';
        g.textContent = item.group;
        popup.appendChild(g);
      }
      const row = document.createElement('div');
      row.className = 'ce-complete-item' + (idx === compIndex ? ' active' : '') + (item.blocked ? ' blocked' : '');
      const label = document.createElement('span');
      label.className = 'c-label';
      label.textContent = item.label;
      const detail = document.createElement('span');
      detail.className = 'c-detail';
      detail.textContent = item.detail || '';
      row.append(label, detail);
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        acceptCompletion(idx);
      });
      popup.appendChild(row);
    });

    const marker = pre.querySelector('.ce-caret-marker');
    const lineHeight = LINE_HEIGHT;
    const top = marker ? marker.offsetTop + lineHeight : PAD_TOP + lineHeight;
    const left = marker ? marker.offsetLeft : PAD_LEFT;
    popup.style.top = `${top}px`;
    popup.style.left = `${Math.max(4, left)}px`;
    popup.hidden = false;
  }

  function moveCompletion(delta) {
    if (popup.hidden || !compItems.length) return;
    let next = compIndex;
    for (let i = 0; i < compItems.length; i += 1) {
      next = (next + delta + compItems.length) % compItems.length;
      if (!compItems[next].blocked) break;
    }
    compIndex = next;
    [...popup.querySelectorAll('.ce-complete-item')].forEach((row, idx) => {
      row.classList.toggle('active', idx === compIndex);
    });
    const active = popup.querySelectorAll('.ce-complete-item')[compIndex];
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function acceptCompletion(idx = compIndex) {
    const item = compItems[idx];
    if (!item || item.blocked) return;
    const code = ta.value;
    const before = code.slice(0, compRange.start);
    let after = code.slice(compRange.end);
    let insert = item.insert ?? item.label;
    let caret = before.length + insert.length;
    if (item.kind === 'function' && insert.endsWith('(')) {
      const existingParen = after.match(/^(\s*)\(/);
      if (existingParen) {
        insert = insert.slice(0, -1);
        caret = before.length + insert.length + existingParen[0].length;
        const remaining = after.slice(existingParen[0].length);
        if (/^\s*(?:\r?\n|$)/.test(remaining)) {
          after = after.slice(0, existingParen[0].length) + ')' + remaining;
        }
      } else {
        insert += ')';
        caret = before.length + insert.length - 1;
      }
    } else if (item.kind === 'enum' && item.suffix) {
      const nextChar = after.trimStart()[0];
      if (nextChar === item.suffix) {
        let skip = after.length - after.trimStart().length + 1;
        while (after[skip] === ' ') skip += 1;
        caret = before.length + insert.length + skip;
      } else if (nextChar !== ',' && nextChar !== ')') {
        insert += item.suffix;
        caret = before.length + insert.length;
      } else if (item.suffix === ',' && nextChar === ')') {
        insert += ',';
        caret = before.length + insert.length;
      }
    }
    ta.value = before + insert + after;
    ta.setSelectionRange(caret, caret);
    notifyChange();
    renderHighlight();
    scheduleRefresh();
    hidePopup();
  }

  /* ---------------- 事件 ---------------- */

  let debounce = null;
  function scheduleRefresh() {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      refreshDiagnostics();
    }, 220);
  }

  formatButton.addEventListener('click', () => {
    try {
      const formatted = formatCode(ta.value);
      const cursor = Math.min(ta.selectionStart, formatted.length);
      const top = body.scrollTop, left = body.scrollLeft;
      formatStatus.hidden = true;
      if (formatted !== ta.value) {
        ta.value = formatted;
        ta.setSelectionRange(cursor, cursor);
        notifyChange();
      }
      hidePopup();
      refreshDiagnostics();
      ta.focus({ preventScroll: true });
      body.scrollTop = top;
      body.scrollLeft = left;
    } catch (err) {
      formatStatus.textContent = `格式化失败：${err.message}`;
      formatStatus.hidden = false;
    }
  });

  ta.addEventListener('input', (e) => {
    formatStatus.hidden = true;
    const cursor = ta.selectionStart;
    const closing = CLOSING_BRACKETS.get(e.data);
    const insertedBracket = e.inputType === 'insertText' && closing && !e.isComposing
      && cursor === ta.selectionEnd && ta.value[cursor - 1] === e.data;
    if (insertedBracket && needsClosingBracket(ta.value, cursor - 1)) {
      ta.setRangeText(closing, cursor, cursor, 'start');
    }
    notifyChange();
    renderHighlight();
    const letterInput = !e.isComposing && (!e.inputType || e.inputType === 'insertText')
      && (e.data == null || /^[A-Za-z]$/.test(e.data));
    if (letterInput) showPopup();
    else hidePopup();
    scheduleRefresh();
  });

  ta.addEventListener('scroll', autosize);
  // textarea 覆盖着高亮层，用标记的实际矩形定位悬停，兼容折行和滚动。
  ta.addEventListener('mousemove', event => {
    let label = '';
    for (const span of pre.querySelectorAll('[data-code-reference]')) {
      if ([...span.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX < rect.right
        && event.clientY >= rect.top && event.clientY < rect.bottom)) {
        label = referenceHints[Number(span.dataset.codeReference)]?.label || '';
        break;
      }
    }
    if (label) ta.title = label;
    else ta.removeAttribute('title');
  });
  ta.addEventListener('mouseleave', () => ta.removeAttribute('title'));
  ta.addEventListener('click', () => {
    renderHighlight();
    hidePopup();
  });
  ta.addEventListener('blur', () => {
    setTimeout(() => {
      if (!el.contains(document.activeElement)) hidePopup();
    }, 120);
    refreshDiagnostics();
  });

  ta.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y') && el.closest('.modal-overlay')) {
      e.preventDefault();
      e.stopPropagation();
      restoreDraft(key === 'y' || e.shiftKey ? 1 : -1);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ' ') {
      e.preventDefault();
      showPopup({ explicit: true });
      return;
    }
    if (!popup.hidden) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveCompletion(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); moveCompletion(-1); return; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (compItems[compIndex] && !compItems[compIndex].blocked) {
          e.preventDefault();
          acceptCompletion();
          return;
        }
      }
      if (e.key === 'Escape') { e.preventDefault(); hidePopup(); return; }
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = ta.selectionStart;
      const t = ta.selectionEnd;
      const indent = '    ';
      ta.value = ta.value.slice(0, s) + indent + ta.value.slice(t);
      ta.setSelectionRange(s + indent.length, s + indent.length);
      notifyChange();
      renderHighlight();
      return;
    }
    if (e.key === 'Enter') {
      // 自动缩进
      const s = ta.selectionStart;
      const lineStart = ta.value.lastIndexOf('\n', s - 1) + 1;
      const line = ta.value.slice(lineStart, s);
      const indent = (line.match(/^ */) || [''])[0];
      const extra = /[{(]\s*$/.test(line) ? '    ' : '';
      e.preventDefault();
      const insert = `\n${indent}${extra}`;
      ta.value = ta.value.slice(0, s) + insert + ta.value.slice(ta.selectionEnd);
      const caret = s + insert.length;
      ta.setSelectionRange(caret, caret);
      notifyChange();
      renderHighlight();
      scheduleRefresh();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      // 交给全局撤销：这里阻止默认以免和 textarea 自带撤销打架
      e.preventDefault();
      document.dispatchEvent(new CustomEvent('editor-undo', { detail: { shift: e.shiftKey } }));
    }
    if (e.ctrlKey || e.metaKey) return;
  });

  ta.addEventListener('keyup', (e) => {
    if (e.ctrlKey || e.metaKey) return;
    if (!e.isComposing && /^[A-Za-z]$/.test(e.key)) showPopup();
    else if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete') hidePopup();
  });

  renderHighlight();
  renderDiagnostics();

  return {
    el,
    head,
    /** 外部结构发生变化时重新计算诊断并重绘高亮 */
    refresh: refreshDiagnostics,
    getValue: () => ta.value,
    setValue(next) {
      if (disposed || next === ta.value) return;
      ta.value = next;
      draftHistory = [snapshot()];
      draftIndex = 0;
      renderHighlight();
      refreshDiagnostics();
    },
    focus: () => ta.focus(),
    setDiagnostics(list) {
      diagnostics = list || [];
      renderDiagnostics();
      renderHighlight();
    },
    destroy() {
      disposed = true;
      el.remove();
    },
  };
}

export default createCodeEditor;
