import { effectGroups, effectOutcomeKey, effectVariantLabels } from '../model.js';

/** Keep the complete list in memory, but create DOM and run row validation only near the viewport. */
export function createVirtualList(host, { scroller = host.parentElement, renderRow, height = () => 44, overscan = 6, measure = false } = {}) {
  host.classList.add('virtual-list');
  const top = document.createElement('div');
  const body = document.createElement('div');
  const bottom = document.createElement('div');
  top.className = bottom.className = 'virtual-list-spacer';
  top.setAttribute('aria-hidden', 'true');
  bottom.setAttribute('aria-hidden', 'true');
  body.className = 'virtual-list-window';
  host.replaceChildren(top, body, bottom);
  let items = [], offsets = [0], start = -1, end = -1, frame = null, disposed = false;
  let nodes = new Map();
  const sizes = new Map();
  const rebuildOffsets = () => {
    offsets = [0];
    items.forEach((item, index) => offsets.push(offsets.at(-1) + (sizes.get(index) ?? height(item))));
  };
  const viewport = () => scroller.clientHeight || 600;
  // Each list is the scroller itself or its direct child; its only inset is the list padding.
  const origin = () => 6;
  function indexAt(offset) {
    let lo = 0, hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] <= offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function refresh(force = false) {
    if (disposed) return;
    const y = Math.max(0, scroller.scrollTop - origin());
    const nextStart = Math.max(0, Math.min(items.length, indexAt(y)) - overscan);
    const nextEnd = Math.min(items.length, indexAt(y + viewport()) + overscan + 1);
    if (!force && nextStart === start && nextEnd === end) return;
    start = nextStart; end = nextEnd;
    top.style.height = `${offsets[start]}px`;
    bottom.style.height = `${offsets.at(-1) - offsets[end]}px`;
    const keep = new Map(), rows = [];
    const focused = document.activeElement;
    for (let i = start; i < end; i++) {
      let row = nodes.get(i);
      if (!row) {
        row = document.createElement('div');
        row.className = 'virtual-list-row';
        if (!measure) row.style.height = `${offsets[i + 1] - offsets[i]}px`;
        row.append(renderRow(items[i], i));
      }
      keep.set(i, row); rows.push(row);
    }
    nodes = keep;
    body.replaceChildren(...rows);
    if (focused && body.contains(focused)) focused.focus({ preventScroll: true });
    if (measure) {
      const anchor = Math.min(indexAt(y), items.length);
      const previousTop = offsets[anchor];
      let changed = false;
      for (const [index, row] of nodes) {
        const actual = Math.ceil(row.getBoundingClientRect().height);
        if (actual > 0 && actual !== offsets[index + 1] - offsets[index]) {
          sizes.set(index, actual); changed = true;
        }
      }
      if (changed) {
        rebuildOffsets();
        top.style.height = `${offsets[start]}px`;
        bottom.style.height = `${offsets.at(-1) - offsets[end]}px`;
        scroller.scrollTop += offsets[anchor] - previousTop;
        if (frame !== null) window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(() => { frame = null; refresh(true); });
      }
    }
  }
  const cancelFrame = () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
  };
  function onScroll() {
    if (frame !== null) return;
    frame = window.requestAnimationFrame(() => { frame = null; refresh(); });
  }
  let width = scroller.clientWidth;
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (measure && width !== scroller.clientWidth) {
      width = scroller.clientWidth; sizes.clear(); rebuildOffsets();
    }
    refresh(measure);
  }) : null;
  const contentObserver = measure && typeof ResizeObserver === 'function' ? new ResizeObserver(() => refresh(true)) : null;
  observer?.observe(scroller);
  contentObserver?.observe(body);
  scroller.addEventListener('scroll', onScroll, { passive: true });
  // Route restoration must refresh synchronously, including in DOM tests without layout events.
  scroller.addEventListener('virtual-list-refresh', refreshNow);
  function refreshNow() { refresh(); }
  return {
    setItems(next, { resetScroll = false } = {}) {
      cancelFrame();
      items = next;
      sizes.clear(); rebuildOffsets();
      host.dataset.totalRows = String(items.length);
      nodes.clear(); start = end = -1;
      const max = Math.max(0, offsets.at(-1) + origin() + 6 - viewport());
      scroller.scrollTop = resetScroll ? 0 : Math.min(scroller.scrollTop, max);
      refresh(true);
    },
    ensureIndex(index) {
      if (index < 0 || index >= items.length) return;
      const rowTop = origin() + offsets[index], rowBottom = origin() + offsets[index + 1];
      if (rowTop < scroller.scrollTop) scroller.scrollTop = Math.max(0, rowTop - 6);
      else if (rowBottom > scroller.scrollTop + viewport()) scroller.scrollTop = rowBottom - viewport() + 6;
      cancelFrame(); refresh();
    },
    dispose() {
      disposed = true; cancelFrame(); observer?.disconnect(); contentObserver?.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      scroller.removeEventListener('virtual-list-refresh', refreshNow);
      nodes.clear();
    },
  };
}

/** Show an outcome when it matches the search, with its unconditional variants first. */
export function effectOutcomeRows(effects, baseEffects = effects, kind = 'skill') {
  const outcomes = new Map();
  for (const effect of effects) {
    const key = effectOutcomeKey(effect, kind);
    if (!outcomes.has(key)) outcomes.set(key, { group: key, name: effect.name || '（未命名）', bases: [], variants: [] });
    if (effectVariantLabels(effect).length) outcomes.get(key).variants.push(effect);
  }
  for (const effect of baseEffects) {
    if (!effectVariantLabels(effect).length) outcomes.get(effectOutcomeKey(effect, kind))?.bases.push(effect);
  }
  return [...outcomes.values()].map(({ group, name, bases, variants }) => ({
    group, name, variants: [...bases, ...variants], baseEffect: bases.length === 1 ? bases[0] : undefined,
  }));
}

export function effectLibraryRows(outcomes, { kind, collapsed = new Set() } = {}) {
  const grouped = new Map(effectGroups(kind).map(({ value, label }) => [value, { label, entries: [] }]));
  const ungrouped = [];
  for (const outcome of outcomes) {
    const group = outcome.variants[0]?.group;
    if (grouped.has(group)) grouped.get(group).entries.push(outcome);
    else ungrouped.push(outcome);
  }

  const rows = [];
  for (const [group, { label, entries }] of grouped) {
    if (!entries.length) continue;
    const isCollapsed = collapsed.has(group);
    rows.push({ type: 'group', group, label, count: entries.length, collapsed: isCollapsed });
    if (!isCollapsed) rows.push(...entries.map(row => ({ type: 'outcome', ...row, section: group })));
  }
  rows.push(...ungrouped.map(row => ({ type: 'outcome', ...row })));
  return rows;
}

/** Flatten the reference dialog's category groups for virtual rendering. */
export function groupedReferenceRows(usages, collapsed) {
  const root = { children: new Map(), usages: [], count: 0 };
  for (const usage of usages) {
    const parts = usage.group === undefined ? []
      : (usage.group || '未分组').split('/').map(part => part.trim()).filter(Boolean);
    let node = root, path = '';
    for (const part of parts) {
      path = path ? `${path}/${part}` : part;
      if (!node.children.has(part)) node.children.set(part, { path, name: part, children: new Map(), usages: [], count: 0 });
      node = node.children.get(part);
      node.count++;
    }
    node.usages.push(usage);
  }
  const rows = [];
  function visit(node, depth) {
    if (node !== root) {
      const expanded = !collapsed.has(node.path);
      rows.push({ group: node.path, name: node.name, count: node.count, depth, expanded });
      if (!expanded) return;
    }
    for (const usage of node.usages) rows.push({ usage, depth: depth + 1 });
    for (const child of node.children.values()) visit(child, depth + 1);
  }
  visit(root, -1);
  return rows;
}
