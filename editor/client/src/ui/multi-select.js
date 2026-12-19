/**
 * multi-select.js —— 轻量多选组件（零依赖）
 *
 * 收起时是一个 select 样式的触发器，展开后是带复选框的下拉面板。
 * 「不限制」勾上时值为空数组（= 任何事件都能用）。
 */
import { h, cx } from './dom.js';

/**
 * @param {object} opts
 * @param {Array<{value:string,label:string,title?:string}>} opts.options
 * @param {string[]} opts.values 空数组 = 不限制（不需要额外的「不限制」选项）
 * @param {string} [opts.allLabel] 需要额外「不限制」行时才传，默认不显示
 * @param {string} [opts.placeholder] 没选任何值时的占位文案
 * @param {(values:string[])=>void} opts.onChange
 */
export function multiSelect({ options, values = [], allLabel = '', placeholder = '请选择', onChange, isDisabled = () => false }) {
  const selected = new Set(values);
  const el = h('div', { class: 'ms' });
  const trigger = h('button', { class: 'ms-trigger', type: 'button' });
  const popup = h('div', { class: 'ms-popup', hidden: true });

  function labelText() {
    if (!selected.size) return '';
    return options
      .filter((o) => selected.has(o.value))
      .map((o) => o.label)
      .join('、');
  }

  function refreshTrigger() {
    const text = labelText();
    trigger.innerHTML = '';
    trigger.append(h('span', { class: cx('ms-value', !text && 'ms-placeholder'), text: text || placeholder }));
    trigger.append(h('span', { class: 'ms-caret', text: '▾' }));
    trigger.classList.toggle('has-value', !!text);
  }

  function emit(next) {
    onChange([...next]);
  }

  function buildPopup() {
    popup.innerHTML = '';
    if (allLabel) {
      popup.append(
        h('label', { class: 'checkbox-row ms-row ms-all' }, [
          h('input', {
            type: 'checkbox',
            checked: selected.size === 0,
            onchange: () => {
              selected.clear();
              emit(selected);
            },
          }),
          allLabel,
        ]),
      );
    }
    for (const opt of options) {
      popup.append(
        h('label', { class: 'checkbox-row ms-row', title: opt.title || opt.value }, [
          h('input', {
            type: 'checkbox',
            value: opt.value,
            disabled: isDisabled(opt.value),
            checked: selected.has(opt.value),
            onchange: (e) => {
              if (isDisabled(opt.value)) { e.target.checked = selected.has(opt.value); return; }
              if (e.target.checked) selected.add(opt.value);
              else selected.delete(opt.value);
              emit(selected);
              // 勾选完弹层要留在原地：只刷新触发器文案，不动 DOM 结构
              refreshTrigger();
            },
          }),
          h('span', { class: 'mono', text: opt.label }),
        ]),
      );
    }
  }

  /** 弹层用 fixed 定位：卡片/面板都有 overflow，用绝对定位会被裁掉 */
  function positionPopup() {
    const r = trigger.getBoundingClientRect();
    const gap = 4;
    const spaceBelow = window.innerHeight - r.bottom - gap - 8;
    const spaceAbove = r.top - gap - 8;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    popup.style.position = 'fixed';
    popup.style.left = `${Math.round(r.left)}px`;
    popup.style.width = `${Math.round(r.width)}px`;
    popup.style.right = 'auto';
    popup.style.maxHeight = `${Math.round(Math.max(140, Math.min(280, openUp ? spaceAbove : spaceBelow)))}px`;
    if (openUp) {
      popup.style.top = 'auto';
      popup.style.bottom = `${Math.round(window.innerHeight - r.top + gap)}px`;
    } else {
      popup.style.top = `${Math.round(r.bottom + gap)}px`;
      popup.style.bottom = 'auto';
    }
  }

  function openPopup() {
    buildPopup();
    popup.hidden = false;
    el.classList.add('open');
    positionPopup();
  }

  function closePopup() {
    if (popup.hidden) return;
    popup.hidden = true;
    el.classList.remove('open');
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (popup.hidden) openPopup();
    else closePopup();
  });
  popup.addEventListener('click', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => e.stopPropagation());

  const onDocClick = () => closePopup();
  const onViewportChange = () => closePopup();
  document.addEventListener('click', onDocClick);
  window.addEventListener('scroll', onViewportChange, true);
  window.addEventListener('resize', onViewportChange);

  el.append(trigger, popup);
  // 先把选项渲染出来（只是 hidden），这样外部脚本/测试随时能查到选项行
  buildPopup();
  refreshTrigger();

  return {
    el,
    /** 外部数据变了（结构重建时一般直接重新 mount 即可） */
    refresh() {
      buildPopup();
      refreshTrigger();
    },
    getValues: () => [...selected],
    destroy() {
      document.removeEventListener('click', onDocClick);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    },
  };
}

export default multiSelect;
