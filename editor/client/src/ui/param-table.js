/**
 * param-table.js —— 参数模式（事件 / 函数 / 词条 共用）
 *
 * 行内只读概览：`key` | 类型 | 枚举来源 / 具体枚举值 | 编辑 / 删除。
 * 点「编辑」弹窗里改：key、类型；自定义枚举类型下再编辑这个参数自己的枚举值。
 */
import { createParam, createParamType, paramTypeLabel, PARAM_TYPES, optionLabel } from '../model.js';
import { h, button, textInput, selectInput, field } from './dom.js';
import { openModal } from './modal.js';

/**
 * @param {Array} params 参数数组（引用，直接改）
 * @param {(mutator:(list:Array)=>void, structural?:boolean, label?:string)=>void} apply 变更入口
 * @param {{valueUsage?:(param:object, index:number)=>Record<string,number>, getOptions?:(param:object)=>Array, usageHint?:string}} [opts]
 *        valueUsage = 每个枚举值各自被引用的次数（只算它自己所属定义的使用点）
 */
export function paramTable(params, apply, opts = {}) {
  const valueUsage = typeof opts.valueUsage === 'function' ? opts.valueUsage : () => ({});
  const getOptions = typeof opts.getOptions === 'function' ? opts.getOptions : (p) => p.options || [];
  const usageHint = opts.usageHint || '该值被引用的次数';
  const enumOnly = opts.enumOnly === true;
  const showDefault = opts.showDefault === true;
  const hookMode = enumOnly && showDefault;
  const box = h('div', { class: `params compact-list${hookMode ? ' hook-params' : ''}` });
  box.append(
    h('div', { class: 'params-head' }, [
      h('span', { text: 'key' }),
      h('span', { text: hookMode ? '默认值' : '类型' }),
      h('span', { text: hookMode ? '枚举值（后面是各自被引用的次数）' : '枚举来源 / 值（后面是各自被引用的次数）' }),
      h('span', { text: '' }),
      h('span', { text: '' }),
    ]),
  );
  if (!params.length) {
    box.append(h('div', { class: 'param-row' }, [h('span', { class: 'faint', text: '暂无参数' })]));
    return box;
  }

  const valueEls = new Map();

  const withParam = (id, fn, structural = false, label = '') =>
    apply((list) => {
      const p = list.find((x) => x.id === id);
      if (p) fn(p, list);
    }, structural, label);

  /** 每个枚举值后面跟一个小徽标，显示它自己被引用了几次 */
  function valuesNode(p, index) {
    const values = getOptions(p).filter((o) => o && o.key);
    if (p.type === 'default') return [h('span', { class: 'faint', text: '非负整数' })];
    if (p.type === 'weather') return [h('span', { class: 'faint', text: '自动从当前天气列表中选择' })];
    if (p.type === 'petGender' || p.type === 'petType' || p.type === 'petCharacter') {
      const source = { petGender: '精灵性别常量表', petType: '精灵属性常量表', petCharacter: '精灵性格常量表' }[p.type];
      return [h('span', { class: 'faint', text: `${source}（${values.length} 项）` })];
    }
    if (['skill', 'buff', 'emblem', 'item', 'system'].includes(p.type)) {
      const source = { skill: '当前技能列表', buff: '当前印记列表', emblem: '当前纹章列表', item: '当前道具列表', system: '当前系统效果列表' }[p.type];
      return [h('span', { class: 'faint', text: `${source}（${values.length} 项）` })];
    }
    if (!values.length) return [h('span', { class: 'faint', text: '暂无枚举值' })];
    const counts = valueUsage(p, index) || {};
    const nodes = [];
    values.forEach((opt, i) => {
      if (i > 0) nodes.push(h('span', { class: 'value-sep', text: '、' }));
      const n = counts[opt.key] ?? 0;
      nodes.push(
        h('span', { class: 'value-item', title: opt.key }, [
          h('span', { class: 'mono', text: opt.key }),
          h('span', {
            class: `value-count${n ? '' : ' zero'}`,
            text: String(n),
            title: `「${opt.key}」${usageHint}：${n}`,
          }),
        ]),
      );
    });
    return nodes;
  }

  function secondCellNode(p) {
    if (!hookMode) return h('span', { class: 'param-type', text: paramTypeLabel(p) });
    if (p.required === false && p.defaultValue) {
      return h('span', { class: 'param-type mono', text: p.defaultValue, title: `可选，默认 ${p.defaultValue}` });
    }
    if (p.required === false) return h('span', { class: 'param-type faint', text: '可选' });
    return h('span', { class: 'param-type faint', text: '必填' });
  }
  function refreshRow(id) {
    const p = params.find((x) => x.id === id);
    if (!p) return;
    const el = valueEls.get(id);
    if (!el) return;
    el.innerHTML = '';
    el.append(...valuesNode(p, params.indexOf(p)));
    el.closest('.param-row').querySelector('.param-type').replaceWith(secondCellNode(p));
    el.closest('.param-row').querySelector('.param-key').textContent = p.key || '(未命名)';
  }

  params.forEach((p, i) => {
    const valueEl = h('span', { class: 'param-values' }, valuesNode(p, i));
    valueEls.set(p.id, valueEl);
    box.append(
      h('div', { class: 'param-row' }, [
        h('span', { class: 'mono param-key', text: p.key || '(未命名)', title: p.key }),
        secondCellNode(p),
        valueEl,
        button('编辑', () => openParamEditor(p.id), { size: 'sm' }),
        button('✕', () => withParam(p.id, (x, list) => list.splice(list.indexOf(x), 1), true, '删除参数'), {
          size: 'sm',
          variant: 'danger',
          title: '删除该参数',
        }),
      ]),
    );
  });

  /** 弹窗：编辑单个参数（key / 类型 / 自定义枚举值表） */
  function openParamEditor(paramId) {
    const modal = openModal({ title: '编辑参数', width: 580 });
    const withThis = (fn, label = '') => withParam(paramId, fn, false, label);
    /** 当前参数（patch 模式下就是同一个活对象） */
    const live = () => params.find((x) => x.id === paramId);

    function render() {
      const p = live();
      modal.body.innerHTML = '';
      if (!p) {
        modal.body.append(h('div', { class: 'faint', text: '这个参数已经被删除了。' }));
        return;
      }
      const options = p.type === 'enum' ? p.options || [] : [];
      const counts = valueUsage(p, params.indexOf(p)) || {};

      const countLine = h('div', { class: 'faint', style: { fontSize: '12px' } });
      const updateCount = () => {
        const liveParam = live();
        const n = liveParam?.type === 'enum' ? (liveParam.options || []).length : liveParam ? getOptions(liveParam).length : 0;
        if (liveParam?.type === 'skill') countLine.textContent = `自动读取当前工作区的 ${n} 个技能`;
        else if (liveParam?.type === 'buff') countLine.textContent = `自动读取当前工作区的 ${n} 个印记`;
        else if (liveParam?.type === 'emblem') countLine.textContent = `自动读取当前工作区的 ${n} 个纹章`;
        else if (liveParam?.type === 'item') countLine.textContent = `自动读取当前工作区的 ${n} 个道具`;
        else if (liveParam?.type === 'system') countLine.textContent = `自动读取当前工作区的 ${n} 个系统效果`;
        else if (liveParam?.type === 'weather') countLine.textContent = `自动读取当前工作区的 ${n} 个天气`;
        else if (liveParam?.type === 'petGender' || liveParam?.type === 'petType' || liveParam?.type === 'petCharacter') countLine.textContent = `自动读取${{ petGender: '精灵性别', petType: '精灵属性', petCharacter: '精灵性格' }[liveParam.type]}常量表的 ${n} 个值`;
        else if (n) countLine.textContent = `共 ${n} 个自定义枚举值`;
        else countLine.textContent = liveParam?.type === 'enum' ? '还没有自定义枚举值' : '默认类型：实例里自由填写';
      };

      /* --- 每个枚举值一行：key（可编辑）| 引用数量（只读）| 删除 --- */
      const table = h('div', { class: 'enum-table' });
      const keyError = h('div', { class: 'hint text-error', hidden: true });
      table.append(
        h('div', { class: 'enum-row enum-head' }, [
          h('span', { text: 'key' }),
          h('span', { text: '引用数量' }),
          h('span', { text: '' }),
        ]),
      );
      if (!options.length) {
        table.append(h('div', { class: 'enum-row' }, [h('span', { class: 'faint', text: '还没有枚举值' })]));
      }
      options.forEach((opt, idx) => {
        const countEl = h('span', {
          class: `enum-count${counts[opt.key] ? '' : ' zero'}`,
          text: String(counts[opt.key] ?? 0),
          title: `「${opt.key}」${usageHint}：${counts[opt.key] ?? 0}`,
        });
        table.append(
          h('div', { class: 'enum-row' }, [
            (() => {
              let input;
              input = textInput(opt.key, (v) => {
                const key = v.trim();
                if (key && (p.options || []).some((candidate, optionIndex) => optionIndex !== idx && candidate.key === key)) {
                  keyError.textContent = `枚举 key「${key}」已被使用`;
                  keyError.hidden = false;
                  input.value = opt.key;
                  return;
                }
                keyError.hidden = true;
                withThis((x) => {
                  if (x.required === false && x.defaultValue && x.defaultValue === x.options[idx].key) x.defaultValue = key;
                  x.options[idx].key = key;
                }, '修改枚举值');
                // key 改了，命中次数也会变
                const now = live();
                const c = (valueUsage(now, params.indexOf(now)) || {})[now.options[idx]?.key] ?? 0;
                countEl.textContent = String(c);
                countEl.className = `enum-count${c ? '' : ' zero'}`;
                refreshRow(paramId);
              }, { placeholder: '例如 self' });
              return input;
            })(),
            countEl,
            button('✕', () => {
              withThis((x) => {
                if (x.required === false && x.defaultValue === x.options[idx].key) x.defaultValue = '';
                x.options.splice(idx, 1);
              }, '删除枚举值');
              refreshRow(paramId);
              render();
            }, { size: 'sm', variant: 'danger', title: '删除这个枚举值' }),
          ]),
        );
      });

      const addBtn = button('+ 添加枚举值', () => {
        withThis((x) => {
          x.options.push({ key: '', label: '' });
        }, '添加枚举值');
        refreshRow(paramId);
        render();
        // 聚焦到新加那行的 key 输入框
        const rows = modal.body.querySelectorAll('.enum-table .enum-row');
        const last = rows[rows.length - 1];
        last?.querySelector('input')?.focus();
      }, { size: 'sm' });

      let paramKeyInput;
      paramKeyInput = textInput(p.key, (v) => {
        const key = v.trim();
        if (key && params.some((candidate) => candidate.id !== p.id && candidate.key === key)) {
          keyError.textContent = `参数 key「${key}」已被使用`;
          keyError.hidden = false;
          paramKeyInput.value = p.key;
          return;
        }
        keyError.hidden = true;
        withThis((x) => { x.key = key; }, '修改参数 key');
        refreshRow(paramId);
      }, { placeholder: 'X' });

      modal.body.append(
        h('div', { class: 'stack' }, [
          keyError,
          h('div', { class: 'field-grid' }, [
            field('key（占位符）', paramKeyInput),
            field('类型', enumOnly ? h('span', { class: 'faint', text: '枚举（事件参数仅支持枚举）' }) : selectInput(p.type, PARAM_TYPES, (value) => {
              withThis((target) => Object.assign(target, createParamType({ ...target, type: value })), '修改参数类型');
              refreshRow(paramId);
              render();
            }, { class: 'param-type-select' })),
          ]),
          showDefault && p.type === 'enum' ? h('div', { class: 'field-grid' }, [
            field('是否必填', selectInput(p.required === false ? 'optional' : 'required', [
              { value: 'required', label: '必填' },
              { value: 'optional', label: '可选' },
            ], (value) => {
              withThis((target) => {
                target.required = value !== 'optional';
                if (target.required) target.defaultValue = '';
              }, '修改参数必填状态');
              refreshRow(paramId);
              render();
            })),
            p.required === false ? field('默认值', selectInput(p.defaultValue || '', [
              { value: '', label: '（无默认值）' },
              ...options.filter((opt) => opt.key).map((opt) => ({ value: opt.key, label: opt.key })),
            ], (value) => {
              withThis((target) => { target.defaultValue = value; }, '修改参数默认值');
              refreshRow(paramId);
            })) : null,
          ]) : null,
          p.type === 'enum' ? h('div', { class: 'field' }, [
            h('div', { class: 'row' }, [
              h('label', { class: 'grow', text: '枚举值' }),
              addBtn,
            ]),
            h('div', {
              class: 'faint',
              style: { fontSize: '11.5px', marginBottom: '6px' },
              text: '只属于这个参数。实例里会显示为下拉选择。',
            }),
            table,
          ]) : p.type === 'petGender' || p.type === 'petType' || p.type === 'petCharacter' ? h('div', { class: 'faint' }, [
            h('span', { text: '枚举值来自对应常量表：' + getOptions(p).map(optionLabel).join('、') }),
          ]) : p.type === 'weather' ? h('div', { class: 'faint' }, [
            h('span', { text: '枚举值自动来自当前工作区的天气列表。' }),
          ]) : ['skill', 'buff', 'emblem', 'item', 'system'].includes(p.type) ? h('div', { class: 'faint' }, [
            h('span', { text: `枚举值自动来自当前工作区的${{ skill: '技能', buff: '印记', emblem: '纹章', item: '道具', system: '系统效果' }[p.type]}列表。` }),
          ]) : null,
          countLine,
        ]),
      );
      updateCount();
    }

    modal.foot.append(button('完成', () => modal.close(), { variant: 'primary', size: 'sm' }));
    render();
  }

  return box;
}

/** 生成一个不与现有参数重名的键 */
const MAX_PARAMS = 10;

export function nextParamKey(params) {
  if ((params || []).length >= MAX_PARAMS) return null;
  const used = new Set((params || []).map((p) => p.key));
  const alphabet = 'XYZABCDEFG';
  return [...alphabet].find((c) => !used.has(c));
}

export function addParamButton(params, apply, opts = {}) {
  const defaultType = opts.enumOnly ? 'enum' : 'default';
  return button(
    '+ 添加参数',
    () => {
      apply(
        (list) => {
          const key = nextParamKey(list);
          if (!key) return;
          list.push(createParam({ key, label: '', type: defaultType }));
        },
        true,
        '添加参数',
      );
    },
    { size: 'sm', disabled: (params || []).length >= MAX_PARAMS, title: '最多 10 个参数' },
  );
}

export default { paramTable, addParamButton, nextParamKey };
