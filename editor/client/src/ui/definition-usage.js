import { definitionUsages, OBJECT_KINDS } from '../model.js';
import { h, button, empty, textInput, matchesSearch } from './dom.js';
import { openModal } from './modal.js';
import { highlightedCode } from './code-highlight.js';
import { createVirtualList, groupedReferenceRows } from './virtual-list.js';

export function openDefinitionUsages(store, kind, definition) {
  const usages = definitionUsages(store.ws, kind, definition);
  const label = kind === 'hooks' ? '事件' : kind === 'effects' ? '词条' : kind === 'extendedFunctions' ? '扩展函数' : '函数';
  let virtual;
  const modal = openModal({ title: `${label} ${definition.code || definition.name || definition.key} 的引用`, width: 1000,
    onClose: () => virtual?.dispose() });
  const tree = h('div', { class: 'list instance-editor-tree' });
  const detail = h('div', { class: 'stack' });
  const collapsed = new Set();
  let keyword = '', selected = usages[0]?.key;

  function renderDetail() {
    detail.replaceChildren();
    const usage = usages.find(item => item.key === selected);
    if (!usage) { detail.append(empty('没有引用位置')); return; }
    detail.append(...[
      h('h3', { text: usage.name }),
      h('div', { class: 'faint', text: `${usage.group} · ${usage.location}` }),
      h('div', { class: 'mono', text: usage.ownerKey }),
      usage.tips !== undefined ? h('div', { class: 'usage-application-tips', text: usage.tips || '暂无描述' }) : null,
      usage.hookCode ? h('div', { class: 'preview-hook mono', text: '#' + usage.hookCode }) : null,
      Object.keys(usage.args).length ? h('div', { class: 'faint mono',
        text: Object.entries(usage.args).map(([key, value]) => `${key}=${value}`).join(' · ') }) : null,
      h('pre', { class: 'preview' }, highlightedCode(usage.code || '// 空实现')),
    ].filter(Boolean));
    if (usage.ownerKind === 'effect') {
      const applications = (store.ws.objects || []).filter(object =>
        (object.effects || []).some(part => part.effect === usage.ownerKey));
      detail.append(h('section', { class: 'usage-applications' }, [
        h('h3', { text: `引用此词条的效果应用（${applications.length}）` }),
        applications.length ? applications.map(object => h('div', {
          class: 'card usage-application', dataset: { objectKey: object.key },
        }, [
          h('div', { class: 'card-head' }, [
            h('span', { class: 'badge', text: OBJECT_KINDS.find(kind => kind.value === object.kind)?.label || '效果应用' }),
            h('h3', { text: object.name || object.key }),
          ]),
          h('div', { class: 'card-body' }, [
            h('div', { class: 'faint mono', text: object.key }),
            h('div', { class: 'usage-application-tips', text: object.tips || '暂无描述' }),
          ]),
        ])) : h('div', { class: 'faint', text: '暂无效果应用引用此词条' }),
      ]));
    }
  }
  function renderTree(resetScroll = false) {
    const filtered = usages.filter(item => matchesSearch(
      `${item.name} ${item.ownerKey} ${item.location} ${item.hookCode || ''} ${item.tips || ''} ${item.code}`, keyword));
    if (!filtered.some(item => item.key === selected)) {
      selected = filtered[0]?.key;
      renderDetail();
    }
    tree.dataset.totalItems = String(filtered.length);
    virtual.setItems(groupedReferenceRows(filtered, collapsed), { resetScroll });
    if (!filtered.length) tree.querySelector('.virtual-list-window').append(empty('没有匹配的引用位置'));
  }
  function renderRow(row) {
    let el;
    if (row.usage) {
      const usage = row.usage;
      el = h('button', { type: 'button', class: `list-item ${usage.key === selected ? 'active' : ''}`,
        dataset: { usageKey: usage.key }, title: `${usage.name} · ${usage.ownerKey} · ${usage.location}`,
        onclick: () => { selected = usage.key; renderTree(); renderDetail(); } }, [
        h('span', { text: usage.name }),
        h('span', { class: 'sub mono', text: `${usage.ownerKey} · ${usage.location}` }),
      ]);
    } else {
      el = h('button', { type: 'button', class: 'effect-group-toggle', 'aria-expanded': String(row.expanded),
        onclick: () => {
          if (row.expanded) collapsed.add(row.group);
          else collapsed.delete(row.group);
          renderTree();
        } }, [h('span', { text: row.expanded ? '▾' : '▸', 'aria-hidden': 'true' }),
        h('span', { text: row.name }), h('span', { class: 'effect-group-count', text: String(row.count) })]);
    }
    el.style.paddingLeft = `${10 + row.depth * 22}px`;
    return el;
  }
  modal.body.classList.add('instance-editor-modal-body');
  modal.body.append(h('div', { class: 'instance-editor-layout' }, [
    h('div', { class: 'instance-editor-pane instance-editor-pane-left' }, [
      h('div', { class: 'faint', text: `共 ${usages.length} 处，每项对应${kind === 'effects' ? '一处词条引用' : '一个代码块'}` }),
      textInput('', value => { keyword = value; collapsed.clear(); renderTree(true); },
        { placeholder: '搜索名称、标识、事件或代码…（| 或，& 且）' }), tree,
    ]),
    h('div', { class: 'instance-editor-pane instance-editor-pane-right' }, [detail]),
  ]));
  modal.foot.append(button('关闭', () => modal.close()));
  virtual = createVirtualList(tree, { scroller: tree, renderRow, height: row => row.usage ? 58 : 38 });
  renderTree();
  renderDetail();
}
