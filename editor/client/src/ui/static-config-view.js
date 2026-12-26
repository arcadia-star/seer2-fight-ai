/**
 * static-config-view.js —— 静态配置（static-config.json）表单编辑器
 *
 * 与 DSL 效果配置（demo.json）完全解耦，直接编辑并持久化到独立的 staticStore。
 */
import { h, field, button, textInput, integerInput, empty, matchesSearch } from './dom.js';
import { createVirtualList } from './virtual-list.js';
import { PET_TYPES } from '../pet-constants.js';
import { SKILL_CATEGORIES } from '../skill-constants.js';
import { STATIC_COLLECTIONS, nextStaticId } from '../static-store.js';

const petTypeOptions = PET_TYPES.map((t) => ({
  value: Number(t.key.replace(/^petType:/, '')),
  label: `${t.key.replace(/^petType:/, '')} · ${t.name}`,
}));

const skillCategoryOptions = SKILL_CATEGORIES.map((c) => ({
  value: Number(c.key.replace(/^skillCategory:/, '')),
  label: `${c.key.replace(/^skillCategory:/, '')} · ${c.name}`,
}));

const petTypeName = (id) => {
  if (!id) return '无';
  return PET_TYPES.find((t) => Number(t.key.replace(/^petType:/, '')) === Number(id))?.name || String(id);
};

const skillCategoryName = (id) =>
  SKILL_CATEGORIES.find((c) => Number(c.key.replace(/^skillCategory:/, '')) === Number(id))?.name || String(id);

function selectInput(options, current, onChange) {
  const el = h('select', { class: 'input' }, options.map((opt) =>
    h('option', { value: String(opt.value), text: opt.label, selected: String(opt.value) === String(current) })));
  el.addEventListener('change', () => onChange(Number(el.value)));
  return el;
}

const mergeOpOptions = [
  { value: 'set', label: 'set · 覆盖' },
  { value: 'add', label: 'add · 叠加' },
  { value: 'nlt', label: 'nlt · 取较大' },
];

const polarityOptions = [
  { value: '', label: '系统默认' },
  { value: '1', label: '1 · 增益' },
  { value: '-1', label: '-1 · 减益' },
  { value: '0', label: '0 · 中性' },
];

const dispellableOptions = [
  { value: '', label: '系统默认' },
  { value: '1', label: '1 · 可驱散' },
  { value: '0', label: '0 · 不可驱散' },
];

const copyableOptions = [
  { value: '', label: '系统默认' },
  { value: '1', label: '1 · 可复制' },
  { value: '0', label: '0 · 不可复制' },
];

const shieldOptions = [
  { value: '', label: '系统默认' },
  { value: '1', label: '1 · 护盾' },
  { value: '0', label: '0 · 非护盾' },
];

function selectStrInput(options, current, onChange) {
  const el = h('select', { class: 'input' }, options.map((opt) =>
    h('option', { value: opt.value, text: opt.label, selected: String(opt.value) === String(current) })));
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

function selectNullableIntInput(options, current, onChange) {
  const curVal = current === null || current === undefined ? '' : String(current);
  const el = h('select', { class: 'input' }, options.map((opt) =>
    h('option', { value: opt.value, text: opt.label, selected: opt.value === curVal })));
  el.addEventListener('change', () => onChange(el.value === '' ? null : Number(el.value)));
  return el;
}

function itemKey(kind, item) {
  return kind === 'typeRates' ? `${item.atkType}:${item.defType}` : String(item.id);
}

function itemLabel(kind, item) {
  if (kind === 'typeRates') return `${petTypeName(item.atkType)} → ${petTypeName(item.defType)}`;
  return item.name || `${kind}:${item.id}`;
}

function itemSub(kind, item, cfg = null) {
  if (kind === 'typeRates') return `${item.rate}%`;
  if (kind === 'skills') {
    const base = `ID ${item.id} · ${skillCategoryName(item.category)} · ${petTypeName(item.type1)} · 威力${item.power}`;
    return Array.isArray(item.tags) && item.tags.length ? `${base} · [${item.tags.join(',')}]` : base;
  }
  if (kind === 'monsters') {
    const parts = [`ID ${item.id}`];
    if (item.numbersId > 0) parts.push(`图鉴#${item.numbersId}`);
    parts.push(`${petTypeName(item.type1)}${item.type2 ? '/' + petTypeName(item.type2) : ''}`, `HP ${item.hp}`);
    if (item.evolveFrom > 0) {
      const pre = cfg?.monsters?.find((m) => m.id === item.evolveFrom);
      parts.push(`进化自 ${pre ? pre.name : `#${item.evolveFrom}`}`);
    }
    return parts.join(' · ');
  }
  if (kind === 'buffs') {
    const parts = [`ID ${item.id}`];
    if (!item.elapse) {
      parts.push('永久');
    } else {
      const mergeSuffix = item.roundMerge && item.roundMerge !== 'set' ? `(${item.roundMerge})` : '';
      parts.push(`${item.defaultRound}回合${mergeSuffix}`);
    }
    if (item.maxCount > 0) parts.push(`个数上限${item.maxCount}`);
    if (item.maxPoint > 0) parts.push(`点数上限${item.maxPoint}`);
    const merges = [];
    if (item.countMerge === 'add') merges.push('个数叠加');
    else if (item.countMerge === 'nlt') merges.push('个数取大');
    if (item.pointMerge === 'nlt') merges.push('点数取大');
    if (item.valueMerge === 'add') merges.push('数值叠加');
    else if (item.valueMerge === 'nlt') merges.push('数值取大');
    if (merges.length) parts.push(merges.join('/'));
    const metas = [];
    if (item.polarity === 1) metas.push('增益');
    else if (item.polarity === -1) metas.push('减益');
    else if (item.polarity === 0) metas.push('中性');
    if (item.dispellable === 1) metas.push('可驱散');
    else if (item.dispellable === 0) metas.push('不可驱散');
    if (item.copyable === 1) metas.push('可复制');
    else if (item.copyable === 0) metas.push('不可复制');
    if (item.shield === 1) metas.push('护盾');
    else if (item.shield === 0) metas.push('非护盾');
    if (metas.length) parts.push(metas.join('/'));
    return parts.join(' · ');
  }
  if (kind === 'characters') return `ID ${item.id} · 攻${item.atk} 防${item.def} 特攻${item.spk} 特防${item.spf} 速${item.spd}`;
  if (kind === 'items') {
    const catName = { 2: '体力药剂', 3: '怒气药剂', 4: '复活药剂' }[item.category] || '普通道具';
    const parts = [`ID ${item.id}`, catName];
    if (item.value > 0) parts.push(item.category === 4 ? `回血${item.value}%` : `数值${item.value}`);
    if (item.scope === 1) parts.push('全队阵亡');
    return parts.join(' · ');
  }
  return `ID ${item.id}`;
}

function createDefaultItem(kind, list) {
  if (kind === 'monsters') {
    return { id: nextStaticId(list, 1), name: '新精灵', evolveFrom: 0, type1: 1, type2: 0, hp: 100, atk: 100, def: 100, spk: 100, spf: 100, spd: 100, height: 50, weight: 20, moveIds: [] };
  }
  if (kind === 'skills') {
    return { id: nextStaticId(list, 10001), name: '新技能', category: 1, type1: 1, power: 60, anger: 10, combo: 1, accuracy: 100, critical: 5, priority: 0 };
  }
  if (kind === 'buffs') {
    return { id: nextStaticId(list, 3000), name: '新印记', elapse: 1, defaultRound: 3, maxCount: 0, maxPoint: 0, roundMerge: 'set', countMerge: 'add', pointMerge: 'add', valueMerge: 'set' };
  }
  if (kind === 'characters') {
    return { id: nextStaticId(list, 1), name: '新性格', hp: 100, atk: 100, def: 100, spk: 100, spf: 100, spd: 100 };
  }
  if (kind === 'items') {
    return { id: nextStaticId(list, 700001), name: '新道具' };
  }
  // typeRates: pick first unused pair
  const used = new Set((list || []).map((r) => `${r.atkType}:${r.defType}`));
  for (const a of petTypeOptions) {
    for (const d of petTypeOptions) {
      if (!used.has(`${a.value}:${d.value}`)) return { atkType: a.value, defType: d.value, rate: 200 };
    }
  }
  return { atkType: 1, defType: 1, rate: 100 };
}

function buildEvolutionSummary(draft, allMonsters) {
  const byId = new Map((allMonsters || []).map((m) => [m.id, m]));
  const chain = [];
  const visited = new Set([draft.id]);
  let curFrom = Number(draft.evolveFrom || 0);
  while (curFrom > 0 && !visited.has(curFrom)) {
    visited.add(curFrom);
    const pre = byId.get(curFrom);
    if (!pre) {
      chain.unshift(`#${curFrom}`);
      break;
    }
    chain.unshift(`${pre.name}(#${pre.id})`);
    curFrom = Number(pre.evolveFrom || 0);
  }
  chain.push(`${draft.name || '当前形态'}(#${draft.id})`);
  const children = (allMonsters || []).filter((m) => m.id > draft.id && Number(m.evolveFrom || 0) === draft.id);
  const parts = [];
  if (chain.length > 1) parts.push(`进化链：${chain.join(' → ')}`);
  else parts.push('初始形态（无前向进化）');
  if (children.length > 0) {
    const shown = children.slice(0, 6).map((c) => `${c.name}(#${c.id})`).join('、');
    parts.push(`后续进化：${shown}${children.length > 6 ? ` 等 ${children.length} 只` : ''}`);
  }
  return parts.join(' ｜ ');
}

function buildForm(kind, draft, cfg = {}) {
  const grid = h('div', { class: 'grid-2' });
  const num = (key, opts = {}) => integerInput(draft[key], (v) => { draft[key] = v === '' ? 0 : Number(v); }, opts);

  if (kind === 'monsters') {
    const allMonsters = cfg.monsters || [];
    const allSkills = cfg.skills || [];
    const skillsById = new Map(allSkills.map((s) => [s.id, s]));
    if (!Array.isArray(draft.moveIds)) draft.moveIds = [];
    draft.evolveFrom = Number(draft.evolveFrom || 0);

    const evolveSelect = h('select', { class: 'input' });
    const evolveField = field('进化自 (evolveFrom)', evolveSelect, ' ');
    const evolveHint = evolveField.querySelector('.hint');

    const syncEvolveOptions = () => {
      const curId = Number(draft.id || 0);
      if (draft.evolveFrom >= curId) draft.evolveFrom = 0;
      const eligible = allMonsters.filter((m) => m.id > 0 && m.id < curId);
      evolveSelect.innerHTML = '';
      evolveSelect.append(h('option', {
        value: '0',
        text: '0 · 无（初始形态）',
        selected: draft.evolveFrom === 0,
      }));
      for (const m of eligible) {
        evolveSelect.append(h('option', {
          value: String(m.id),
          text: `${m.id} · ${m.name}`,
          selected: draft.evolveFrom === m.id,
        }));
      }
      evolveSelect.value = String(draft.evolveFrom);
      if (evolveHint) evolveHint.textContent = buildEvolutionSummary(draft, allMonsters);
    };

    evolveSelect.addEventListener('change', () => {
      draft.evolveFrom = Number(evolveSelect.value) || 0;
      if (evolveHint) evolveHint.textContent = buildEvolutionSummary(draft, allMonsters);
      renderPreMovesHint();
    });

    const idInput = integerInput(draft.id, (v) => {
      draft.id = v === '' ? 0 : Number(v);
      syncEvolveOptions();
      renderPreMovesHint();
    });
    const nameInput = textInput(draft.name, (v) => {
      draft.name = v;
      if (evolveHint) evolveHint.textContent = buildEvolutionSummary(draft, allMonsters);
    });

    grid.append(
      field('形态 ID', idInput),
      field('精灵名称', nameInput),
      field('图鉴编号 (numbersId)', num('numbersId'), '同进化链共享族群编号，0 表示未配置'),
      field('星级 (starLv)', num('starLv'), '精灵星级（1~6，0 表示未配置）'),
      evolveField,
      field('主属性 (type1)', selectInput(petTypeOptions, draft.type1, (v) => { draft.type1 = v; })),
      field('副属性 (type2)', selectInput([{ value: 0, label: '0 · 无' }, ...petTypeOptions], draft.type2, (v) => { draft.type2 = v; })),
      field('体力种族值 (hp)', num('hp')),
      field('物攻种族值 (atk)', num('atk')),
      field('物防种族值 (def)', num('def')),
      field('特攻种族值 (spk)', num('spk')),
      field('特防种族值 (spf)', num('spf')),
      field('速度种族值 (spd)', num('spd')),
      field('身高 (height)', num('height')),
      field('体重 (weight)', num('weight')),
    );

    // Move list component: search + select to add, read-only table with ID / Name / Category / Type / Power / Anger + delete
    const moveSection = h('div', { class: 'static-skill-section' });
    const countBadge = h('span', { class: 'badge' });
    const skillFilterInput = h('input', {
      class: 'input',
      type: 'search',
      placeholder: '筛选待添加技能（ID / 名称）…',
      style: { flex: '0 1 220px' },
    });
    const skillSelect = h('select', { class: 'input', style: { flex: '1 1 260px', minWidth: '180px' } });
    const addBtn = button('+ 添加技能', () => {
      const sid = Number(skillSelect.value);
      if (!Number.isInteger(sid) || sid <= 0) return;
      if (!draft.moveIds.includes(sid)) {
        draft.moveIds.push(sid);
        renderMoveTable();
        refreshSkillSelect();
      }
    }, { size: 'sm', variant: 'primary' });

    const tableBody = h('tbody');
    const emptyMovesEl = h('div', { class: 'faint', style: { padding: '10px 12px' }, text: '暂无可学技能，请从上方下拉框添加' });
    const tableEl = h('table', { class: 'static-skill-table' }, [
      h('thead', {}, [
        h('tr', {}, [
          h('th', { text: '技能 ID' }),
          h('th', { text: '名称' }),
          h('th', { text: '类别' }),
          h('th', { text: '属性' }),
          h('th', { text: '威力' }),
          h('th', { text: '怒气' }),
          h('th', { text: '操作', style: { width: '68px', textAlign: 'right' } }),
        ]),
      ]),
      tableBody,
    ]);
    const preMovesHint = h('div', { class: 'hint' });

    const refreshSkillSelect = () => {
      const q = skillFilterInput.value.trim().toLowerCase();
      const chosen = new Set(draft.moveIds);
      const avail = allSkills.filter((s) => {
        if (chosen.has(s.id)) return false;
        if (!q) return true;
        return String(s.id).includes(q)
          || (s.name || '').toLowerCase().includes(q)
          || skillCategoryName(s.category).includes(q)
          || petTypeName(s.type1).includes(q);
      });
      skillSelect.innerHTML = '';
      if (!avail.length) {
        skillSelect.append(h('option', { value: '', text: q ? '无匹配的可添加技能' : '所有技能均已添加' }));
        addBtn.disabled = true;
        return;
      }
      addBtn.disabled = false;
      for (const s of avail.slice(0, 200)) {
        skillSelect.append(h('option', {
          value: String(s.id),
          text: `${s.id} · ${s.name} [${skillCategoryName(s.category)}/${petTypeName(s.type1)} 威${s.power} 怒${s.anger}]`,
        }));
      }
      if (avail.length > 200) {
        skillSelect.append(h('option', { value: '', text: `… 还有 ${avail.length - 200} 个，请输入关键词筛选`, disabled: true }));
      }
    };

    const renderMoveTable = () => {
      countBadge.textContent = `${draft.moveIds.length} 招`;
      tableBody.innerHTML = '';
      tableEl.hidden = draft.moveIds.length === 0;
      emptyMovesEl.hidden = draft.moveIds.length > 0;
      for (const sid of draft.moveIds) {
        const sk = skillsById.get(sid);
        const tr = h('tr', {}, [
          h('td', { class: 'mono', text: String(sid) }),
          h('td', { text: sk ? sk.name : `未知技能 #${sid}` }),
          h('td', { text: sk ? skillCategoryName(sk.category) : '—' }),
          h('td', { text: sk ? petTypeName(sk.type1) : '—' }),
          h('td', { class: 'mono', text: sk ? String(sk.power) : '—' }),
          h('td', { class: 'mono', text: sk ? String(sk.anger) : '—' }),
          h('td', { style: { textAlign: 'right' } }, [
            button('删除', () => {
              draft.moveIds = draft.moveIds.filter((id) => id !== sid);
              renderMoveTable();
              refreshSkillSelect();
            }, { size: 'sm', variant: 'danger' }),
          ]),
        ]);
        tableBody.append(tr);
      }
    };

    const renderPreMovesHint = () => {
      const byId = new Map(allMonsters.map((m) => [m.id, m]));
      const visited = new Set([draft.id]);
      const preParts = [];
      let curFrom = Number(draft.evolveFrom || 0);
      while (curFrom > 0 && !visited.has(curFrom)) {
        visited.add(curFrom);
        const pre = byId.get(curFrom);
        if (!pre) break;
        preParts.push(`${pre.name}(#${pre.id}) ${(pre.moveIds || []).length} 招`);
        curFrom = Number(pre.evolveFrom || 0);
      }
      if (preParts.length > 0) {
        preMovesHint.textContent = `编队配招时将自动包含前向进化技能：${preParts.join(' → ')}`;
        preMovesHint.hidden = false;
      } else {
        preMovesHint.hidden = true;
      }
    };

    skillFilterInput.addEventListener('input', refreshSkillSelect);
    syncEvolveOptions();
    renderMoveTable();
    refreshSkillSelect();
    renderPreMovesHint();

    moveSection.append(
      h('div', { class: 'static-skill-head' }, [
        h('label', { text: '可学技能列表 (moveIds)' }),
        countBadge,
      ]),
      h('div', { class: 'static-skill-add-row' }, [skillFilterInput, skillSelect, addBtn]),
      h('div', { class: 'static-skill-table-wrap' }, [tableEl, emptyMovesEl]),
      preMovesHint,
    );

    return h('div', { class: 'stack' }, [grid, moveSection]);
  }

  if (kind === 'skills') {
    const tagsInput = textInput(Array.isArray(draft.tags) ? draft.tags.join(', ') : '', (v) => {
      const parsed = v.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      if (parsed.length) draft.tags = [...new Set(parsed)];
      else delete draft.tags;
    });
    tagsInput.placeholder = '如 weakPoint, statusOppo, fist';
    grid.append(
      field('技能 ID', num('id')),
      field('技能名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('技能类别 (category)', selectInput(skillCategoryOptions, draft.category, (v) => { draft.category = v; })),
      field('技能属性 (type1)', selectInput(petTypeOptions, draft.type1, (v) => { draft.type1 = v; })),
      field('基础威力 (power)', num('power')),
      field('基础怒气消耗 (anger)', num('anger')),
      field('基础连击数 (combo)', num('combo')),
      field('基础命中率 (accuracy)', num('accuracy')),
      field('基础暴击率 (critical)', num('critical')),
      field('基础先制优先级 (priority)', num('priority', { signed: true })),
      field('静态标签 (tags)', tagsInput, '逗号或空格分隔；DSL 中用 hasTag("...") 判断'),
    );
    return grid;
  }

  if (kind === 'buffs') {
    let lastTimedRound = draft.elapse && draft.defaultRound > 0 ? draft.defaultRound : 3;
    const roundInput = integerInput(draft.elapse ? draft.defaultRound : 1, (v) => {
      const n = v === '' ? 0 : Number(v);
      draft.defaultRound = n;
      if (draft.elapse && n > 0) lastTimedRound = n;
    });
    const roundField = field('默认持续回合 (defaultRound)', roundInput, ' ');
    const roundHint = roundField.querySelector('.hint');

    const polarityField = field(
      '印记性质 (polarity)',
      selectNullableIntInput(polarityOptions, draft.polarity, (v) => {
        if (v === null) delete draft.polarity;
        else draft.polarity = v;
      }),
      ' ',
    );
    const dispellableField = field(
      '可驱散 (dispellable)',
      selectNullableIntInput(dispellableOptions, draft.dispellable, (v) => {
        if (v === null) delete draft.dispellable;
        else draft.dispellable = v;
      }),
      ' ',
    );
    const copyableField = field(
      '可复制 (copyable)',
      selectNullableIntInput(copyableOptions, draft.copyable, (v) => {
        if (v === null) delete draft.copyable;
        else draft.copyable = v;
      }),
      ' ',
    );
    const shieldField = field(
      '是否护盾 (shield)',
      selectNullableIntInput(shieldOptions, draft.shield, (v) => {
        if (v === null) delete draft.shield;
        else draft.shield = v;
      }),
      ' ',
    );
    const polarityHint = polarityField.querySelector('.hint');
    const dispellableHint = dispellableField.querySelector('.hint');
    const copyableHint = copyableField.querySelector('.hint');
    const shieldHint = shieldField.querySelector('.hint');

    const syncMetaHints = () => {
      const id = Number(draft.id || 0);
      const elapse = Number(draft.elapse || 0);
      const defPol = id >= 1 && id <= 1999 ? '减益(-1)' : '中性(0)';
      const defDispel = elapse > 0 && id < 20000 ? '可驱散(1)' : '不可驱散(0)';
      const defCopy = elapse > 0 && id >= 2000 && id < 20000 ? '可复制(1)' : '不可复制(0)';
      const defShield = id >= 4000 && id <= 4999 ? '护盾(1)' : '非护盾(0)';
      if (polarityHint) polarityHint.textContent = `选「系统默认」时：当前默认 ${defPol}（ID 1~1999 为减益，其余中性）`;
      if (dispellableHint) dispellableHint.textContent = `选「系统默认」时：当前默认 ${defDispel}（回合类且 ID < 20000 可驱散）`;
      if (copyableHint) copyableHint.textContent = `选「系统默认」时：当前默认 ${defCopy}（回合类且 ID 2000~19999 可复制）`;
      if (shieldHint) shieldHint.textContent = `选「系统默认」时：当前默认 ${defShield}（ID 4000~4999 为护盾）`;
    };

    const syncElapseState = () => {
      if (!draft.elapse) {
        draft.defaultRound = 1;
        roundInput.value = '1';
        roundInput.disabled = true;
        if (roundHint) roundHint.textContent = '不随回合流逝时强制锁定为 1（持续到战斗结束）';
      } else {
        if (!draft.defaultRound || draft.defaultRound <= 0) draft.defaultRound = lastTimedRound;
        roundInput.disabled = false;
        roundInput.value = String(draft.defaultRound);
        if (roundHint) roundHint.textContent = '每回合结束递减，归零时移除';
      }
      syncMetaHints();
    };
    syncElapseState();

    const buffIdInput = integerInput(draft.id, (v) => {
      draft.id = v === '' ? 0 : Number(v);
      syncMetaHints();
    });

    const elapseSelect = selectInput(
      [{ value: 0, label: '0 · 否（永久）' }, { value: 1, label: '1 · 是（按回合流逝）' }],
      draft.elapse,
      (v) => {
        if (v === 0 && draft.defaultRound > 0) lastTimedRound = draft.defaultRound;
        draft.elapse = v;
        if (v === 1 && draft.defaultRound === 1 && lastTimedRound !== 1) {
          draft.defaultRound = lastTimedRound;
        }
        syncElapseState();
      },
    );

    grid.append(
      field('印记 ID', buffIdInput),
      field('印记名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('随回合流逝 (elapse)', elapseSelect),
      roundField,
      field('个数/层数上限 (maxCount)', num('maxCount'), '0 表示无上限'),
      field('点数上限 (maxPoint)', num('maxPoint'), '0 表示无上限'),
      field('回合合并 (roundMerge)', selectStrInput(mergeOpOptions, draft.roundMerge || 'set', (v) => { draft.roundMerge = v; })),
      field('个数/层数合并 (countMerge)', selectStrInput(mergeOpOptions, draft.countMerge || 'add', (v) => { draft.countMerge = v; })),
      field('点数合并 (pointMerge)', selectStrInput(mergeOpOptions, draft.pointMerge || 'add', (v) => { draft.pointMerge = v; })),
      field('数值合并 (valueMerge)', selectStrInput(mergeOpOptions, draft.valueMerge || 'set', (v) => { draft.valueMerge = v; })),
      polarityField,
      dispellableField,
      copyableField,
      shieldField,
    );
    return grid;
  }

  if (kind === 'characters') {
    grid.append(
      field('性格 ID', num('id')),
      field('性格名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('体力修正 % (hp)', num('hp')),
      field('物攻修正 % (atk)', num('atk')),
      field('物防修正 % (def)', num('def')),
      field('特攻修正 % (spk)', num('spk')),
      field('特防修正 % (spf)', num('spf')),
      field('速度修正 % (spd)', num('spd')),
    );
    return grid;
  }

  if (kind === 'items') {
    const itemCatOptions = [
      { value: 0, label: '0 · 其他' },
      { value: 2, label: '2 · 体力药剂' },
      { value: 3, label: '3 · 怒气药剂' },
      { value: 4, label: '4 · 复活药剂' },
    ];
    const itemScopeOptions = [
      { value: 0, label: '0 · 单体目标' },
      { value: 1, label: '1 · 全队阵亡目标' },
    ];
    grid.append(
      field('道具 ID', num('id')),
      field('道具名称', textInput(draft.name, (v) => { draft.name = v; })),
      field('道具类别 (category)', selectInput(itemCatOptions, draft.category ?? 0, (v) => {
        if (!v) delete draft.category;
        else draft.category = v;
      })),
      field('数值 (value)', integerInput(draft.value ?? 0, (v) => {
        const n = v === '' ? 0 : Number(v);
        if (!n) delete draft.value;
        else draft.value = n;
      }), '体力/怒气恢复量，或复活体力百分比（50/100）'),
      field('作用范围 (scope)', selectInput(itemScopeOptions, draft.scope ?? 0, (v) => {
        if (!v) delete draft.scope;
        else draft.scope = v;
      })),
    );
    return grid;
  }

  // typeRates
  grid.append(
    field('攻击属性 (atkType)', selectInput(petTypeOptions, draft.atkType, (v) => { draft.atkType = v; })),
    field('防御属性 (defType)', selectInput(petTypeOptions, draft.defType, (v) => { draft.defType = v; })),
    field('克制百分比 (rate)', num('rate'), '默认 100；200 表示 2 倍克制，50 表示微弱，0 表示无效'),
  );
  return grid;
}

let activeCleanup = null;

export function unmount() {
  activeCleanup?.();
  activeCleanup = null;
}

export function mount(container, ctx) {
  unmount();
  const { store, staticStore } = ctx;
  const kind = store.ui.staticKind || 'monsters';
  const meta = STATIC_COLLECTIONS.find((c) => c.key === kind) || STATIC_COLLECTIONS[0];
  const allItems = staticStore.config[kind] || [];

  const searchState = store.ui.staticSearchByKind || {};
  const query = searchState[kind] || '';
  const selectedState = store.ui.staticSelectedByKind || {};

  const filter = query => allItems.filter((item) => {
    if (!query) return true;
    const text = `${itemKey(kind, item)} ${itemLabel(kind, item)} ${itemSub(kind, item, staticStore.config)}`;
    return matchesSearch(text, query);
  });

  const filtered = filter(query);
  let selectedKey = selectedState[kind] || '';
  let selected = allItems.find((it) => itemKey(kind, it) === selectedKey) || filtered[0] || null;
  if (selected) selectedKey = itemKey(kind, selected);

  const selectItem = (key) => {
    store.setUi({ staticSelectedByKind: { ...selectedState, [kind]: key } });
  };

  const saveError = h('div', { class: 'hint text-error', role: 'alert' });
  saveError.hidden = true;
  const update = mutate => {
    try {
      staticStore.update(mutate);
      return true;
    } catch (error) {
      saveError.textContent = '静态配置保存失败：' + error.message;
      saveError.hidden = false;
      return false;
    }
  };

  // Left panel: list + search + add
  const searchInput = h('input', {
    class: 'input search-input',
    type: 'search',
    value: query,
    placeholder: `搜索${meta.label}（ID / 名称，支持 & 和 |）`,
    oninput: (e) => {
      store.setUi({ staticSearchByKind: { ...searchState, [kind]: e.target.value } }, { structural: false });
      renderMatches(filter(e.target.value), { resetScroll: true });
    },
  });

  const listEl = h('div', { class: 'list' });
  const emptyEl = empty(`暂无匹配的${meta.label}`);
  const listBody = h('div', { class: 'panel-body' }, [listEl, emptyEl]);
  const badge = h('span', { class: 'badge' });
  const renderRow = (item) => {
    const key = itemKey(kind, item);
    return h('button', {
      class: `list-item ${key === selectedKey ? 'active' : ''}`.trim(),
      dataset: { staticKey: key },
      onclick: () => selectItem(key),
    }, [
      h('div', { class: 'list-title', text: itemLabel(kind, item) }),
      h('div', { class: 'list-sub faint', text: itemSub(kind, item, staticStore.config) }),
    ]);
  };
  const virtual = createVirtualList(listEl, { scroller: listBody, renderRow, height: () => 56 });
  activeCleanup = () => virtual.dispose();

  function renderMatches(items, { resetScroll = false } = {}) {
    badge.textContent = `${items.length}/${allItems.length}`;
    listEl.dataset.totalItems = String(items.length);
    emptyEl.hidden = items.length > 0;
    listEl.hidden = !items.length;
    virtual.setItems(items, { resetScroll });
  }

  const leftPanel = h('section', { class: 'panel object-list-panel' }, [
    h('div', { class: 'panel-head' }, [
      h('h2', { text: meta.label }),
      badge,
      h('span', { class: 'grow' }),
      button('+ 新建', () => {
        const created = createDefaultItem(kind, staticStore.config[kind]);
        const newKey = itemKey(kind, created);
        if (!update((cfg) => { cfg[kind].push(created); })) return;
        store.setMessage(`已新增${meta.singular}（${newKey}）`, 'ok');
        store.setUi({ staticSelectedByKind: { ...selectedState, [kind]: newKey } });
      }, { size: 'sm', variant: 'primary' }),
    ]),
    h('div', { class: 'panel-tools' }, [searchInput]),
    saveError,
    listBody,
  ]);

  // Right panel: form editor
  const rightBody = h('div', { class: 'panel-body' });
  const rightHead = h('div', { class: 'panel-head' }, [
    h('h2', { text: `${meta.singular}表单` }),
    h('span', { class: 'faint', text: store.isDeveloperMode() ? '开发模式 · 修改仅保存在内存中' : '独立保存至本机浏览器（static-config.json）' }),
  ]);

  if (!selected) {
    rightBody.append(empty(`请从左侧选择一条${meta.singular}，或点击「+ 新建」`));
  } else {
    const originalKey = itemKey(kind, selected);
    const draft = structuredClone(selected);
    const errorBox = h('div', { class: 'faint', style: { color: 'var(--danger)', marginTop: '8px' } });
    errorBox.hidden = true;

    const save = () => {
      const nextKey = itemKey(kind, draft);
      if (kind !== 'typeRates' && (!Number.isInteger(draft.id) || draft.id <= 0)) {
        errorBox.textContent = 'ID 必须是大于 0 的整数';
        errorBox.hidden = false;
        return;
      }
      if (kind === 'typeRates' && (draft.atkType <= 0 || draft.defType <= 0)) {
        errorBox.textContent = '请选择有效的攻击属性与防御属性';
        errorBox.hidden = false;
        return;
      }
      if (kind === 'monsters') {
        const ef = Number(draft.evolveFrom || 0);
        if (ef !== 0 && (!Number.isInteger(ef) || ef <= 0 || ef >= draft.id)) {
          errorBox.textContent = '进化自（evolveFrom）必须为空或序号小于当前形态的精灵';
          errorBox.hidden = false;
          return;
        }
        draft.evolveFrom = ef;
      }
      if (kind === 'buffs') {
        if (!draft.elapse) {
          draft.defaultRound = 1;
        } else if (!Number.isInteger(draft.defaultRound) || draft.defaultRound <= 0) {
          errorBox.textContent = '随回合流逝时默认持续回合必须大于 0';
          errorBox.hidden = false;
          return;
        }
      }
      const duplicate = staticStore.config[kind].some((it) => itemKey(kind, it) === nextKey && itemKey(kind, it) !== originalKey);
      if (duplicate) {
        errorBox.textContent = `标识 ${nextKey} 已存在，请更换后再保存`;
        errorBox.hidden = false;
        return;
      }
      if (!update((cfg) => {
        const idx = cfg[kind].findIndex((it) => itemKey(kind, it) === originalKey);
        if (idx >= 0) cfg[kind][idx] = draft;
        else cfg[kind].push(draft);
      })) return;
      store.setMessage(`已保存${meta.singular}：${itemLabel(kind, draft)}`, 'ok');
      store.setUi({ staticSelectedByKind: { ...selectedState, [kind]: nextKey } });
    };

    const remove = () => {
      if (!window.confirm(`确定删除${meta.singular}「${itemLabel(kind, selected)}」？`)) return;
      if (!update((cfg) => {
        cfg[kind] = cfg[kind].filter((it) => itemKey(kind, it) !== originalKey);
      })) return;
      store.setMessage(`已删除${meta.singular}：${itemLabel(kind, selected)}`, 'ok');
      const nextState = { ...selectedState };
      delete nextState[kind];
      store.setUi({ staticSelectedByKind: nextState });
    };

    rightBody.append(h('div', { class: 'stack', style: { maxWidth: '860px' } }, [
      h('div', { class: 'card' }, [
        h('div', { class: 'card-head' }, [
          h('h3', { text: `${itemLabel(kind, selected)} (${originalKey})` }),
          h('span', { class: 'grow' }),
          button('保存', save, { variant: 'primary', size: 'sm' }),
          button('删除', remove, { variant: 'danger', size: 'sm' }),
        ]),
        h('div', { class: 'card-body' }, [
          buildForm(kind, draft, staticStore.config),
          errorBox,
        ]),
      ]),
    ]));
  }

  const rightPanel = h('section', { class: 'panel' }, [rightHead, rightBody]);
  container.append(h('div', { class: 'split' }, [leftPanel, rightPanel]));
  renderMatches(filtered);
  const selectedIndex = filtered.findIndex((it) => itemKey(kind, it) === selectedKey);
  if (selectedIndex >= 0) virtual.ensureIndex(selectedIndex);
}
