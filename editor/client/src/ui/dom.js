/**
 * dom.js —— 极简 DOM 构造辅助（替代 JSX，零依赖）
 */
export function append(el, children) {
  if (Array.isArray(children)) {
    for (const c of children) append(el, c);
    return el;
  }
  if (children === null || children === undefined || children === false || children === '') return el;
  el.append(children instanceof Node ? children : document.createTextNode(String(children)));
  return el;
}

/** 拼接 class，去掉空项 */
export function cx(...parts) {
  return parts.filter(Boolean).join(' ').split(/\s+/).filter(Boolean).join(' ');
}

export function matchesSearch(text, query) {
  const groups = String(query ?? '').split('|')
    .map((group) => group.split('&').map((term) => term.trim().toLowerCase()).filter(Boolean))
    .filter((terms) => terms.length);
  if (!groups.length) return true;
  const content = String(text ?? '').toLowerCase();
  return groups.some((terms) => terms.every((term) => content.includes(term)));
}

export function h(tag, props = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class' || k === 'className') el.className = v;
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'selected') el.selected = !!v;
    else if (k === 'disabled' || k === 'hidden' || k === 'required') el[k] = !!v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

/** 表单行：label + 控件 + 提示 */
export function field(label, control, hint) {
  return h('div', { class: 'field' }, [h('label', { text: label }), control, hint ? h('div', { class: 'hint', text: hint }) : null]);
}

export function button(label, onClick, opts = {}) {
  return h('button', {
    class: `btn ${opts.variant ? 'btn-' + opts.variant : ''} ${opts.size === 'sm' ? 'btn-sm' : ''}`.trim(),
    text: label,
    title: opts.title || '',
    disabled: opts.disabled,
    onclick: onClick,
  });
}

/** 分段切换控件 */
export function segmented(options, current, onPick, extraClass = '') {
  const wrap = h('div', { class: `seg ${extraClass}`.trim() });
  for (const opt of options) {
    const btn = h('button', {
      class: `btn btn-sm ${opt.value === current ? 'active' : ''}`,
      text: opt.label,
      title: opt.title || '',
      onclick: () => onPick(opt.value),
    });
    wrap.append(btn);
  }
  return wrap;
}

export function empty(text) {
  return h('div', { class: 'empty', text });
}

/** 多行文本输入（支持换行，例如技能/特性多段说明） */
export function textareaInput(value, onInput, opts = {}) {
  const el = h('textarea', {
    class: `input ${opts.class || ''}`.trim(),
    rows: opts.rows || 3,
    placeholder: opts.placeholder || '',
    title: opts.title || '',
    disabled: opts.disabled,
    oninput: (e) => onInput(e.target.value),
  });
  el.value = value ?? '';
  return el;
}

/** 一行文本输入（逐字修改走 patch，不重建 DOM） */
export function textInput(value, onInput, opts = {}) {
  return h('input', {
    class: `input ${opts.class || ''}`.trim(),
    type: 'text',
    value: value ?? '',
    placeholder: opts.placeholder || '',
    title: opts.title || '',
    disabled: opts.disabled,
    oninput: (e) => onInput(e.target.value),
  });
}

/** Integer input; buff values may opt into signed integers. */
export function integerInput(value, onInput, opts = {}) {
  let current = String(value ?? '');
  let input;
  input = h('input', {
    class: `input ${opts.class || ''}`.trim(),
    type: 'number',
    min: opts.signed ? undefined : 0,
    step: 1,
    inputmode: 'numeric',
    value: current,
    placeholder: opts.placeholder || '',
    title: opts.title || '',
    oninput: (event) => {
      const next = event.target.value;
      if (next === '' || (opts.signed ? /^-?\d+$/ : /^\d+$/).test(next)) {
        current = next;
        onInput(next);
      } else {
        event.target.value = current;
      }
    },
  });
  return input;
}

export function selectInput(value, options, onChange, opts = {}) {
  const sel = h('select', { class: `select ${opts.class || ''}`.trim(), onchange: (e) => onChange(e.target.value) });
  for (const opt of options) {
    const value_ = typeof opt === 'string' ? opt : opt.value;
    const label = typeof opt === 'string' ? opt : opt.label;
    sel.append(h('option', { value: value_, text: label, selected: String(value_) === String(value ?? '') }));
  }
  return sel;
}

/**
 * 可搜索、分批渲染的下拉控件。适合技能 / 印记这类可能有数百项的动态枚举。
 * options 形如 [{ value, label }]；每次只把当前筛选结果的一小批放进 DOM。
 */
export function searchableSelect(value, options, onChange, opts = {}) {
  const list = (options || []).map((opt) => {
    if (typeof opt === 'string') return { value: opt, label: opt };
    return { value: opt.value ?? '', label: opt.label ?? String(opt.value ?? '') };
  });
  const root = h('div', { class: `search-select ${opts.class || ''}`.trim() });
  const input = h('input', {
    class: 'input search-select-input',
    type: 'text',
    value: list.find((opt) => String(opt.value) === String(value ?? ''))?.label ?? value ?? '',
    placeholder: opts.placeholder || '输入关键词筛选…',
    title: opts.title || '',
  });
  const menu = h('div', { class: 'search-select-menu', hidden: true });
  let query = '';
  let limit = 80;

  const close = () => {
    menu.hidden = true;
    query = '';
    const selected = list.find((opt) => String(opt.value) === String(value ?? ''));
    input.value = selected?.label ?? value ?? '';
  };

  const render = () => {
    menu.innerHTML = '';
    const needle = query.trim().toLocaleLowerCase();
    const filtered = list.filter((opt) => {
      if (!needle) return true;
      return `${opt.label} ${opt.value}`.toLocaleLowerCase().includes(needle);
    });
    const visible = filtered.slice(0, limit);
    if (!visible.length) {
      menu.append(h('div', { class: 'search-select-empty', text: '没有匹配项' }));
    } else {
      for (const opt of visible) {
        const row = h('button', {
          class: `search-select-option${String(opt.value) === String(value ?? '') ? ' active' : ''}`,
          type: 'button',
          text: opt.label,
          title: String(opt.value),
          onmousedown: (e) => e.preventDefault(),
          onclick: () => {
            value = opt.value;
            input.value = opt.label;
            menu.hidden = true;
            query = '';
            onChange(opt.value);
          },
        });
        menu.append(row);
      }
    }
    if (filtered.length > visible.length) {
      menu.append(h('button', {
        class: 'search-select-more',
        type: 'button',
        text: `加载更多（已显示 ${visible.length} / ${filtered.length}）`,
        onmousedown: (e) => e.preventDefault(),
        onclick: () => {
          limit += 80;
          render();
        },
      }));
    }
  };

  input.addEventListener('focus', () => {
    query = '';
    limit = 80;
    render();
    menu.hidden = false;
  });
  input.addEventListener('input', () => {
    query = input.value;
    limit = 80;
    render();
    menu.hidden = false;
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      input.blur();
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));

  root.append(input, menu);
  return root;
}
