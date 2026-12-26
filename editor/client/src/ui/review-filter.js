import { h } from './dom.js';

const STORAGE_PREFIX = 'seer2-effect-editor-review-filter:';
const memoryFilters = new Map();

/** 各子页独立保存，本地偏好不受开发模式影响。 */
export function loadReviewFilter(key) {
  try {
    return localStorage.getItem(STORAGE_PREFIX + key) === '1';
  } catch {
    return memoryFilters.get(key) === true;
  }
}

export function saveReviewFilter(key, active) {
  memoryFilters.set(key, active === true);
  try {
    localStorage.setItem(STORAGE_PREFIX + key, active ? '1' : '0');
  } catch {
    // 浏览器禁用存储时仍保留本次会话中的筛选状态。
  }
}

function filterIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', 'review-filter-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M3.5 4.5h13l-5.1 5.8v4.5l-2.8 1.5v-6z');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

export function reviewFilterButton(active, onToggle) {
  return h('button', {
    type: 'button',
    class: `btn btn-sm review-filter${active ? ' is-active' : ''}`,
    title: '只显示待人工确认',
    'aria-label': '只显示待人工确认',
    'aria-pressed': String(active),
    onclick: onToggle,
  }, [
    filterIcon(),
    h('span', { text: '待确认' }),
  ]);
}

export function setReviewFilterButtonState(button, active) {
  button.classList.toggle('is-active', active);
  button.setAttribute('aria-pressed', String(active));
}

const CUSTOM_STORAGE_PREFIX = 'seer2-effect-editor-custom-filter:';
const memoryCustomFilters = new Map();

export function loadCustomFilter(key) {
  try {
    return localStorage.getItem(CUSTOM_STORAGE_PREFIX + key) === '1';
  } catch {
    return memoryCustomFilters.get(key) === true;
  }
}

export function saveCustomFilter(key, active) {
  memoryCustomFilters.set(key, active === true);
  try {
    localStorage.setItem(CUSTOM_STORAGE_PREFIX + key, active ? '1' : '0');
  } catch {
    // 浏览器禁用存储时仍保留本次会话中的筛选状态。
  }
}

export function customFilterButton(active, onToggle, count = null) {
  const countEl = h('span', {
    class: 'custom-filter-count',
    text: typeof count === 'number' ? String(count) : '',
  });
  if (typeof count !== 'number') countEl.hidden = true;
  return h('button', {
    type: 'button',
    class: `btn btn-sm custom-filter${active ? ' is-active' : ''}`,
    title: '只显示含有自定义效果的项目',
    'aria-label': '只显示含有自定义效果的项目',
    'aria-pressed': String(active),
    onclick: onToggle,
  }, [
    filterIcon(),
    h('span', { text: '含自定义' }),
    countEl,
  ]);
}

export function setCustomFilterButtonState(button, active, count = null) {
  button.classList.toggle('is-active', active);
  button.setAttribute('aria-pressed', String(active));
  const countEl = button.querySelector('.custom-filter-count');
  if (countEl && typeof count === 'number') {
    countEl.textContent = String(count);
    countEl.hidden = false;
  }
}
