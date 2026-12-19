/**
 * modal.js —— 零依赖弹窗（遮罩 + 面板，Esc / 点遮罩关闭）
 */
import { h } from './dom.js';

const topModal = () => [...document.querySelectorAll('.modal-overlay')].at(-1);
export const isModalOpen = () => !!topModal();

/**
 * @param {{title:string, width?:number, body?:Node|Node[], footer?:Node|Node[], onClose?:Function}} opts
 * @returns {{el:HTMLElement, body:HTMLElement, foot:HTMLElement, close:Function}}
 */
export function openModal({ title = '', width = 560, body = [], footer = [], onClose = null } = {}) {
  const previousFocus = document.activeElement;
  let closed = false;
  const bodyEl = h('div', { class: 'modal-body' });
  const footEl = h('div', { class: 'modal-foot' });
  const closeBtn = h('button', { class: 'modal-close', type: 'button', text: '✕', title: '关闭' });
  const dialog = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', style: { width: `${width}px` } }, [
    h('div', { class: 'modal-head' }, [h('h3', { text: title }), h('span', { class: 'grow' }), closeBtn]),
    bodyEl,
    footEl,
  ]);
  const overlay = h('div', { class: 'modal-overlay' }, [dialog]);

  const onKey = (e) => {
    e.stopPropagation();
    if (topModal() !== overlay || e.defaultPrevented) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') e.preventDefault();
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      const controls = [...dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
        .filter((node) => node.tabIndex >= 0 && !node.disabled && !node.closest('[hidden], [inert]'));
      const first = controls[0], last = controls.at(-1);
      if (!first || !controls.includes(document.activeElement)
        || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
  };
  // 调用方可能在打开弹窗后才插入表单，焦点仍必须先进入弹窗。
  const containFocus = (e) => {
    if (topModal() === overlay && !overlay.contains(e.target)) dialog.focus({ preventScroll: true });
  };
  const blockBackgroundKey = (e) => {
    if (topModal() !== overlay || overlay.contains(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    dialog.focus({ preventScroll: true });
  };

  function close() {
    if (closed) return;
    closed = true;
    const wasTop = topModal() === overlay;
    overlay.remove();
    document.removeEventListener('keydown', blockBackgroundKey, true);
    document.removeEventListener('focusin', containFocus);
    if (typeof onClose === 'function') onClose();
    if (wasTop) {
      const remaining = topModal();
      if (previousFocus?.isConnected && (!remaining || remaining.contains(previousFocus))) {
        previousFocus.focus({ preventScroll: true });
      } else remaining?.querySelector('.modal')?.focus({ preventScroll: true });
    }
  }

  closeBtn.addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  overlay.addEventListener('keydown', onKey);
  for (const type of ['keyup', 'keypress']) overlay.addEventListener(type, (e) => e.stopPropagation());
  document.addEventListener('keydown', blockBackgroundKey, true);
  document.addEventListener('focusin', containFocus);

  if (Array.isArray(body)) bodyEl.append(...body.filter(Boolean));
  else if (body) bodyEl.append(body);
  if (Array.isArray(footer)) footEl.append(...footer.filter(Boolean));
  else if (footer) footEl.append(footer);
  // 注意：不要在这里删掉空的 footer —— 调用方常常是拿到 modal 之后再往里塞按钮
  // （空的时候用 CSS 的 .modal-foot:empty 隐藏）

  document.body.append(overlay);
  // 打开就聚焦第一个可输入元素，方便直接敲字
  const first = dialog.querySelector('input, select, textarea');
  (first || dialog).focus({ preventScroll: true });

  return { el: overlay, dialog, body: bodyEl, foot: footEl, close };
}

export default openModal;
