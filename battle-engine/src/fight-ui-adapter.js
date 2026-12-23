import { petTypeName, skillCategoryName } from './constants.js';

export const PET_INFO_ITEM_ID = 999001;
export const FEATURE_ITEM_ID_BASE = 1000000;
export const EMBLEM_ITEM_ID_BASE = 2000000;
export const DEFAULT_MAP_SWF = '/s2res/map/swf/100015.swf';

const SKILL_DISPLAY_ATTRS = [
  'enable',
  'category',
  'type1',
  'power',
  'anger',
  'combo',
  'moveCount',
  'priority',
  'critical',
  'criticalRate',
  'accuracy',
  'accuracyRate',
  'ignoreShield',
  'oppoDefStage',
  'oppoSpfStage',
  'typeRate',
];

const PET_COMBAT_ATTRS = ['atk', 'def', 'spk', 'spf', 'spd', 'evasionRate'];

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escHtmlBr(s) {
  return escHtml(s).replace(/\r\n/g, '\n').replace(/\n/g, '<br>');
}

function petSexName(v) {
  return v === 1 ? '雌性' : v === 2 ? '雄性' : '无性别';
}

function formatAttrValue(attrKey, value, suffix = '') {
  if (attrKey === 'category') return skillCategoryName(value);
  if (attrKey === 'type1' || attrKey === 'type2') return value > 0 ? petTypeName(value) : '无';
  if (attrKey === 'sex') return petSexName(value);
  if (attrKey === 'canSwitch') return value > 0 ? '允许' : '禁止';
  return `${value}${suffix}`;
}

function formatOpValue(mod, attrKey = '') {
  const suffix = (mod.op === 'addPct' || mod.op === 'subPct') ? '%' : '';
  if (mod.isLazy && !mod.settled) {
    if (mod.predicted) {
      const chanceSuffix = mod.chance != null ? `（${mod.chance}%）` : '';
      if (mod.valueMin != null && mod.valueMax != null) {
        return `~${mod.valueMin}~${mod.valueMax}${suffix}${chanceSuffix}`;
      }
      if ((attrKey === 'category' || attrKey === 'type1' || attrKey === 'type2' || attrKey === 'sex') && (mod.op === 'set' || mod.op === 'final')) {
        return `~${formatAttrValue(attrKey, mod.value)}${chanceSuffix}`;
      }
      return `~${mod.value ?? 0}${suffix}${chanceSuffix}`;
    }
    return '？';
  }
  if (mod.valueMin != null && mod.valueMax != null) {
    return `${mod.valueMin}~${mod.valueMax}${suffix}`;
  }
  if ((attrKey === 'category' || attrKey === 'type1' || attrKey === 'type2' || attrKey === 'sex') && (mod.op === 'set' || mod.op === 'final')) {
    return formatAttrValue(attrKey, mod.value);
  }
  return `${mod.value ?? 0}${suffix}`;
}

function getVisibleModifiers(attrInfo) {
  if (!attrInfo || !Array.isArray(attrInfo.modifiers)) return [];
  return attrInfo.modifiers.filter((m) => (
    m.active || (m.isLazy && !m.settled && !m.predicted && m.conditionPassed)
  ));
}

function formatModifierHtmlLine(mod, attrKey = '') {
  const isPendingLazy = Boolean(mod.isLazy && !mod.settled);
  const opColor = isPendingLazy ? '#FFB347' : '#7CFC00';
  const valStr = formatOpValue(mod, attrKey);
  const srcName = mod.isClamp
    ? '系统约束'
    : (mod.sourceName || mod.sourceLabel || '未知来源');
  const desc = mod.description ? ` ${mod.description}` : '';
  return `<font color='${opColor}'>${escHtml(mod.op)}：${escHtml(valStr)}</font><font color='#E2E8F0'> ${escHtml(srcName)}${escHtml(desc)}</font>`;
}

function formatRange(lo, hi) {
  return lo === hi ? `${lo}` : `${lo} ~ ${hi}`;
}

function formatPct(val) {
  const n = Number(val ?? 0);
  return `${Number.isInteger(n) ? n : Number(n.toFixed(1))}%`;
}

function formatHitPreviewText(hit) {
  if (!hit) return '';
  let text = formatPct(hit.rate);
  if (hit.mode === 'guaranteed') text = '100%（必中）';
  else if (hit.mode === 'miss') text = '0%（必不中）';
  if (hit.hasLazy) text += '？';
  return `预估命中：${text}`;
}

function formatCritPreviewText(crit) {
  if (!crit) return '';
  let text = formatPct(crit.rate);
  if (crit.mode === 'guaranteed') text = '100%（必暴）';
  else if (crit.mode === 'forbidden') text = '0%（不暴击）';
  if (crit.hasLazy) text += '？';
  return `预估暴击：${text}`;
}

function formatDamagePreviewSections(preview) {
  if (!preview) return [];
  const sections = [];
  const { hit, crit, attack, bonuses } = preview;
  const mainLines = [];

  const rateParts = [];
  if (hit) rateParts.push(formatHitPreviewText(hit));
  if (crit) rateParts.push(formatCritPreviewText(crit));
  if (rateParts.length > 0) {
    mainLines.push(`<font color='#7DD3FC'>${escHtml(rateParts.join('　'))}</font>`);
  }

  if (attack) {
    let head = `预估伤害：${formatRange(attack.min, attack.max)}`;
    if (attack.guaranteedCrit) {
      head += '（必暴）';
    } else if (attack.canCrit && attack.critMin !== null) {
      head += `（暴击 ${formatRange(attack.critMin, attack.critMax)}）`;
    }
    if (attack.hasAttrLazy || attack.hasDamageLazy) {
      head += '？';
    }
    mainLines.push(`<font color='#FF8A65'>${escHtml(head)}</font>`);
    for (const mod of attack.modifiers || []) {
      mainLines.push(formatModifierHtmlLine(mod));
    }
  }
  if (mainLines.length > 0) {
    sections.push(mainLines.join('<br>'));
  }

  for (const b of bonuses || []) {
    const lines = [];
    const bMin = b.min ?? b.damage ?? 0;
    const bMax = b.max ?? b.damage ?? 0;
    const rngText = formatRange(bMin, bMax);
    const valText = (b.hasPendingLazy && bMax === 0) ? '？' : `${rngText}${b.hasPendingLazy ? '？' : ''}`;
    lines.push(`<font color='#FF8A65'>附加${escHtml(b.label)}：${escHtml(valText)}</font>`);
    for (const mod of b.modifiers || []) {
      lines.push(formatModifierHtmlLine(mod));
    }
    sections.push(lines.join('<br>'));
  }
  return sections;
}

/**
 * Format skill tooltip HTML for FightUI (`SkillTip.as` htmlText).
 * Starts directly with original skill description; includes damage preview and any modified/non-base skill attrs
 * (including category & type1 if changed by effects).
 */
export function buildSkillTipsHtml(sk) {
  const sections = [];
  const descLines = [];
  if (sk.flavor) {
    descLines.push(`<font color='#94A3B8'>${escHtmlBr(sk.flavor)}</font>`);
  }
  if (sk.tips) {
    descLines.push(`<font color='#E2E8F0'>${escHtmlBr(sk.tips)}</font>`);
  }
  if (descLines.length) {
    sections.push(descLines.join('<br>'));
  }

  for (const dmgSec of formatDamagePreviewSections(sk.damagePreview)) {
    sections.push(dmgSec);
  }

  const attrs = sk.attrs || {};
  for (const key of SKILL_DISPLAY_ATTRS) {
    const a = attrs[key];
    if (!a) continue;
    const mods = getVisibleModifiers(a);
    const isRange = a.minValue != null && a.maxValue != null && a.minValue !== a.maxValue;
    const changed = a.value !== a.base || isRange;
    const initDisabled = key === 'enable' && a.value === 0 && a.base === 0;
    if (mods.length === 0 && !changed && !a.hasPendingLazy && !initDisabled) {
      continue;
    }
    const suffix = a.suffix || '';
    const valStr = isRange
      ? `${formatAttrValue(key, a.minValue, suffix)} ~ ${formatAttrValue(key, a.maxValue, suffix)}`
      : formatAttrValue(key, a.value, suffix);
    const baseStr = formatAttrValue(key, a.base, suffix);
    const block = [];
    block.push(`<font color='#FFD700'>${escHtml(a.label)}：${escHtml(valStr)}（${escHtml(baseStr)}）</font>`);
    for (const mod of mods) {
      block.push(formatModifierHtmlLine(mod, key));
    }
    if (initDisabled && mods.length === 0) {
      block.push(`<font color='#F87171'>怒气不足</font>`);
    }
    sections.push(block.join('<br>'));
  }

  return sections.join('<br><br>');
}

function cleanFeatureName(feature) {
  const raw = String(feature?.name || '').trim();
  if (!raw || /^\?+\s*\d*$/.test(raw)) {
    return `特性 ${feature?.id ?? ''}`.trim();
  }
  return raw;
}

/**
 * Format pet info into a FightUI ItemData (`pet.items` slot, rendered via NormalBuffIconBar).
 * Always shows fields not displayed on the HUD: sex, character, height, weight, 5 base combat stats, evasionRate.
 * Any attr affected by modifiers expands into skill-tip style (`val (base)` + modifier lines);
 * HUD-already-shown attrs (`level`) only appear when modified by effects; `type2` appears if present.
 */
export function buildPetInfoItem(pet) {
  const sections = [];
  const stats = pet.stats || {};
  const sexVal = stats.sex?.value ?? pet.sex;
  const sexLabel = petSexName(sexVal);
  const charName = pet.character?.name || '无';
  const type2Val = stats.type2?.value ?? pet.type2;

  const baseLines = [];
  const baseRow = [`性别：${sexLabel}`, `性格：${charName}`];
  if (type2Val > 0) baseRow.push(`副属性：${petTypeName(type2Val)}`);
  baseLines.push(`<font color='#CBD5E1'>${escHtml(baseRow.join('　'))}</font>`);

  // Always-visible physical attrs: height & weight (inline when unmodified, expanded when modified)
  const unmodifiedBody = [];
  const modifiedBlocks = [];
  for (const key of ['height', 'weight']) {
    const st = stats[key];
    if (!st) continue;
    const mods = getVisibleModifiers(st);
    const changed = st.value !== st.base;
    if (mods.length > 0 || changed) {
      const blk = [`<font color='#FFD700'>${escHtml(st.label)}：${st.value}（${st.base}）</font>`];
      for (const m of mods) blk.push(formatModifierHtmlLine(m, key));
      modifiedBlocks.push(blk.join('<br>'));
    } else {
      unmodifiedBody.push(`${st.label}：${st.value}`);
    }
  }
  if (unmodifiedBody.length > 0) {
    baseLines.push(`<font color='#CBD5E1'>${escHtml(unmodifiedBody.join('　'))}</font>`);
  }
  sections.push(baseLines.join('<br>'));

  // Always-visible 5 combat stats + evasionRate (unmodified compact 2-per-line; modified expanded below)
  const unmodifiedCombat = [];
  for (const key of PET_COMBAT_ATTRS) {
    const st = stats[key];
    if (!st) continue;
    const suffix = st.suffix || '';
    const mods = getVisibleModifiers(st);
    const changed = st.value !== st.base;
    if (mods.length > 0 || changed) {
      const blk = [`<font color='#FFD700'>${escHtml(st.label)}：${st.value}${suffix}（${st.base}${suffix}）</font>`];
      for (const m of mods) blk.push(formatModifierHtmlLine(m, key));
      modifiedBlocks.push(blk.join('<br>'));
    } else {
      unmodifiedCombat.push(`${st.label}：${st.value}${suffix}`);
    }
  }
  if (unmodifiedCombat.length > 0) {
    const combatRows = [];
    for (let i = 0; i < unmodifiedCombat.length; i += 2) {
      combatRows.push(`<font color='#E2E8F0'>${escHtml(unmodifiedCombat.slice(i, i + 2).join('　　'))}</font>`);
    }
    sections.push(combatRows.join('<br>'));
  }

  // HUD-already-shown or secondary attrs (`level`, `sex`, `type1`, `type2`, `canSwitch`): expand only when modified by effects
  for (const key of ['level', 'sex', 'type1', 'type2', 'canSwitch']) {
    const st = stats[key];
    if (!st) continue;
    const mods = getVisibleModifiers(st);
    if (mods.length > 0 || st.value !== st.base) {
      const valStr = formatAttrValue(key, st.value, st.suffix || '');
      const baseStr = formatAttrValue(key, st.base, st.suffix || '');
      const blk = [`<font color='#FFD700'>${escHtml(st.label)}：${escHtml(valStr)}（${escHtml(baseStr)}）</font>`];
      for (const m of mods) blk.push(formatModifierHtmlLine(m, key));
      modifiedBlocks.push(blk.join('<br>'));
    }
  }

  if (modifiedBlocks.length > 0) {
    sections.push(modifiedBlocks.join('<br><br>'));
  }

  return {
    id: PET_INFO_ITEM_ID,
    name: `${pet.name} 精灵信息`,
    icon: `internal://UI_PetTypeIcon_${pet.type1 || 1}`,
    tips: sections.join('<br><br>'),
    count: 0,
  };
}

export function buildFeatureItem(feature) {
  const name = cleanFeatureName(feature);
  const lines = [
    `<font color='#A78BFA'><b>特性：${escHtml(name)}</b></font> <font color='#94A3B8'>#${feature.id}</font>`,
  ];
  if (feature.flavor) {
    lines.push(`<font color='#94A3B8'>${escHtmlBr(feature.flavor)}</font>`);
  }
  if (feature.tips) {
    lines.push(`<font color='#E2E8F0'>${escHtmlBr(feature.tips)}</font>`);
  }
  return {
    id: FEATURE_ITEM_ID_BASE + Number(feature.id),
    name,
    icon: `/s2res/item/feature/icon/${feature.id}.swf`,
    tips: lines.join('<br>'),
    count: 0,
  };
}

export function buildEmblemItem(emblem) {
  const lines = [
    `<font color='#FBBF24'><b>纹章：${escHtml(emblem.name)}</b></font> <font color='#94A3B8'>#${emblem.id}</font>`,
  ];
  if (emblem.flavor) {
    lines.push(`<font color='#94A3B8'>${escHtmlBr(emblem.flavor)}</font>`);
  }
  if (emblem.tips) {
    lines.push(`<font color='#E2E8F0'>${escHtmlBr(emblem.tips)}</font>`);
  }
  return {
    id: EMBLEM_ITEM_ID_BASE + Number(emblem.id),
    name: emblem.name,
    icon: `/s2res/item/emblem/icon/${emblem.id}.swf`,
    tips: lines.join('<br>'),
    count: 0,
  };
}

export function buildPetItemBadges(pet) {
  const items = [];
  if (pet.position === 1 && pet.stats) {
    items.push(buildPetInfoItem(pet));
    if (pet.feature) {
      items.push(buildFeatureItem(pet.feature));
    }
    for (const emb of pet.emblems || []) {
      items.push(buildEmblemItem(emb));
    }
    for (const it of pet.items || []) {
      if (it.count > 0) {
        items.push({
          id: it.id,
          name: it.name,
          icon: `/s2res/item/pet/icon/${it.id}.swf`,
          tips: `<font color='#7DD3FC'><b>道具：${escHtml(it.name)}</b></font> <font color='#94A3B8'>×${it.count}</font>`,
          count: it.count,
        });
      }
    }
  }
  return items;
}

export function formatBuffTipsText(b) {
  let text = String(b.tips || '');
  if (!text) return '';
  const numVal = b.point ? b.point : (b.value ? b.value : (b.count ? b.count : null));
  if (numVal !== null && text.includes('y')) {
    text = text.replace(/(?<![A-Za-z])y(?![A-Za-z])/g, String(numVal));
  }
  if (b.round > 0 && text.includes('x')) {
    text = text.replace(/(?<![A-Za-z])x(?![A-Za-z])/g, String(b.round));
  }
  return text;
}

/** Format a real battle buff into FightUI BuffData. */
export function buildRealBuffData(b) {
  const lines = [];
  lines.push(`<font color='#FFD700'><b>${escHtml(b.name)}</b></font> <font color='#94A3B8'>#${b.id}</font>`);
  const meta = [];
  if ((b.count ?? 0) > 0 || (b.maxCount ?? 0) > 0) {
    meta.push(`个数：${b.maxCount > 0 ? `${b.count}/${b.maxCount}` : b.count}`);
  }
  if ((b.point ?? 0) !== 0 || (b.maxPoint ?? 0) > 0) {
    meta.push(`点数：${b.maxPoint > 0 ? `${b.point}/${b.maxPoint}` : b.point}`);
  }
  if ((b.value ?? 0) !== 0) {
    meta.push(`数值：${b.value}`);
  }
  meta.push(b.elapse === 0 ? '持续到战斗结束' : (b.round > 0 ? `剩余 ${b.round} 回合` : '持续到战斗结束'));
  lines.push(`<font color='#7DD3FC'>${escHtml(meta.join('　'))}</font>`);
  if (b.flavor) {
    lines.push(`<font color='#94A3B8'>${escHtmlBr(b.flavor)}</font>`);
  }
  const renderedTips = formatBuffTipsText(b);
  if (renderedTips) {
    lines.push(`<font color='#E2E8F0'>${escHtmlBr(renderedTips)}</font>`);
  }
  const varEntries = Object.entries(b.vars || {});
  if (varEntries.length > 0) {
    lines.push(`<font color='#94A3B8'>vars：${escHtml(varEntries.map(([k, v]) => `${k}=${v}`).join(', '))}</font>`);
  }
  return {
    id: b.id,
    name: `${b.id}-${b.name}`,
    icon: `/s2res/skill/sideEffect/${b.id}.swf`,
    tips: lines.join('<br>'),
    count: (b.count ?? 0) > 0 ? b.count : 0,
  };
}

function weatherCodeFromId(weatherId) {
  const id = Number(weatherId || 0);
  if (id <= 0) return 0;
  if (id >= 20001 && id <= 20024) return id - 20000;
  if (id >= 1 && id <= 24) return id;
  return 1;
}

function computePressRate(configStore, atkType, defPet) {
  if (!configStore || !defPet) return 100;
  const r1 = configStore.dslConfig.typeRate(atkType, defPet.type1);
  if (!defPet.type2) return r1;
  const r2 = configStore.dslConfig.typeRate(atkType, defPet.type2);
  return Math.floor((r1 * r2) / 100);
}

function petPoseFor(pet, side, winnerSide) {
  if (winnerSide && side === winnerSide) return 'win';
  if (pet.alive <= 0 || pet.hp <= 0) return 'dead';
  if (pet.mhp > 0 && pet.hp < pet.mhp * 0.2) return 'aboutToDie';
  return 'idle';
}

export function buildArenaData(state, configStore, { winnerSide = 0, mapSwf = DEFAULT_MAP_SWF, swapSides = false } = {}) {
  const leftTeamState = swapSides ? state.teams[1] : state.teams[0];
  const rightTeamState = swapSides ? state.teams[0] : state.teams[1];
  const leftActive = leftTeamState.active;
  const rightActive = rightTeamState.active;
  const mappedWinner = winnerSide && swapSides ? (winnerSide === 1 ? 2 : winnerSide === 2 ? 1 : winnerSide) : winnerSide;

  const mapTeam = (teamState, side, oppoActive) => ({
    pets: teamState.pets.map((pet) => {
      const buffs = (pet.buffs || []).map(buildRealBuffData);
      const items = buildPetItemBadges(pet);
      return {
        pid: pet.pid,
        petIcon: `/s2res/pet/icon/${pet.monsterId}.swf`,
        petSwf: `/s2res/pet/fight/${pet.monsterId}.swf`,
        pose: petPoseFor(pet, side, mappedWinner),
        petSound: '',
        name: pet.name,
        level: pet.stats?.level?.value ?? pet.level,
        typeIcon: `internal://UI_PetTypeIcon_${pet.type1 || 1}`,
        position: pet.position,
        alive: pet.alive > 0 && pet.hp > 0 ? 1 : 0,
        anger: Math.max(0, Math.min(100, pet.anger)),
        maxAnger: 100,
        hp: Math.max(0, pet.hp),
        maxHp: Math.max(1, pet.mhp),
        rate: computePressRate(configStore, pet.type1, oppoActive),
        atk: pet.stages.atk,
        def: pet.stages.def,
        spa: pet.stages.spk,
        spd: pet.stages.spf,
        spe: pet.stages.spd,
        skills: (pet.skills || []).map((sk) => {
          const powerVal = sk.attrs?.power?.value ?? configStore.dslConfig.skill(sk.id).power;
          const angerVal = sk.attrs?.anger?.value ?? configStore.dslConfig.skill(sk.id).anger;
          const catVal = sk.attrs?.category?.value ?? sk.category;
          const typeVal = sk.attrs?.type1?.value ?? sk.type1;
          const enableVal = sk.attrs?.enable?.value ?? (pet.alive > 0 && pet.hp > 0 && pet.anger >= angerVal ? 1 : 0);
          return {
            id: sk.id,
            name: sk.name,
            power: powerVal,
            anger: angerVal,
            category: skillCategoryName(catVal),
            typeIcon: `internal://UI_PetTypeIcon_${typeVal || 1}`,
            tips: buildSkillTipsHtml(sk),
            enable: enableVal > 0,
          };
        }),
        buffs,
        items,
        ext: {
          monster: pet.monsterId,
          showIcon: pet.position > 0 ? 1 : 0,
          typeId: pet.type1 || 1,
        },
      };
    }),
    items: [],
    capsules: [],
  });

  const wCode = state.weather ? weatherCodeFromId(state.weather.id) : 0;
  const weatherTips = state.weather
    ? [
        `<font color='#38BDF8'><b>${escHtml(state.weather.name)}</b></font>`,
        ...(state.weather.flavor ? [`<font color='#94A3B8'>${escHtmlBr(state.weather.flavor)}</font>`] : []),
        ...(state.weather.tips ? [`<font color='#E2E8F0'>${escHtmlBr(state.weather.tips)}</font>`] : []),
      ].join('<br>')
    : '';

  return {
    round: Math.max(1, state.round || 1),
    mapSwf,
    mapSound: '',
    weatherIcon: wCode > 0 ? `internal://UI_WeatherIcon${wCode}` : '',
    weatherTips,
    left: mapTeam(leftTeamState, 1, rightActive),
    right: mapTeam(rightTeamState, 2, leftActive),
  };
}

const LOG_KIND_COLOR = Object.freeze({
  round: '#38BDF8',
  turn: '#E2E8F0',
  damage: '#FCA5A5',
  lazy: '#FDE68A',
  buff: '#DDD6FE',
  state: '#CBD5E1',
  switch: '#86EFAC',
  weather: '#5EEAD4',
  end: '#86EFAC',
  phase: '#7DD3FC',
  error: '#F87171',
});

export function formatEngineLogHtml(entry) {
  if (!entry || entry.kind === 'input') return '';
  const color = LOG_KIND_COLOR[entry.kind] || '#E2E8F0';
  const text = escHtml(entry.text || '');
  if (entry.kind === 'round' || entry.kind === 'end' || entry.kind === 'error') {
    return `<font color='${color}'><b>${text}</b></font>`;
  }
  return `<font color='${color}'>${text}</font>`;
}

export function formatEngineLogsToHtml(logs) {
  const out = [];
  for (const entry of logs || []) {
    const line = formatEngineLogHtml(entry);
    if (line) out.push(line);
  }
  return out;
}

export function buildStartFrame(state, configStore) {
  const arenaData = buildArenaData(state, configStore);
  const urlSet = new Set();
  for (const team of [arenaData.left, arenaData.right]) {
    for (const pet of team.pets) {
      urlSet.add(pet.petSwf);
    }
  }
  const initLogs = formatEngineLogsToHtml(state.logs);
  return {
    start: {
      urls: [...urlSet],
      tips: [
        '悬停精灵信息 / 特性 / 纹章图标可查看实时基础属性、加成来源与效果说明',
        '悬停技能按钮可查看预估命中/暴击/伤害、有变动的技能属性与 Lazy 待结算来源',
      ],
    },
    data: arenaData,
    logs: initLogs.length
      ? initLogs
      : [`<font color='#38BDF8'>[对战演练]</font> <font color='#FFFFFF'>随机种子：${state.seed}，第 ${state.round} 回合开始</font>`],
  };
}

export function buildSnapshotFrame(state, configStore, { smooth = 1, logs = null, swapSides = false } = {}) {
  return {
    data: buildArenaData(state, configStore, { swapSides }),
    smooth,
    ...(logs && logs.length ? { logs } : {}),
  };
}

export function timelineToFrames(timeline, configStore) {
  const frames = [];
  for (const ev of timeline || []) {
    const hasEngineLogs = Array.isArray(ev.engineLogs);
    const engineHtmlLogs = hasEngineLogs ? formatEngineLogsToHtml(ev.engineLogs) : null;
    const attachLogs = (fallbackLogs) => {
      if (hasEngineLogs) {
        return engineHtmlLogs.length ? { logs: engineHtmlLogs } : {};
      }
      return fallbackLogs && fallbackLogs.length ? { logs: fallbackLogs } : {};
    };

    if (ev.type === 'switch') {
      const sideLabel = ev.side === 1 ? '左方' : '右方';
      frames.push({
        data: buildArenaData(ev.state, configStore),
        change: ev.side === 1 ? { left: 1, right: 0 } : { left: 0, right: 1 },
        smooth: 2,
        ...attachLogs([
          `<font color='#FFFFFF'>[${ev.round}]</font> <font color='#38BDF8'>${sideLabel}</font> <font color='#FFFFFF'>换上</font> <font color='#FDE047'>${escHtml(ev.inName)}</font>`,
        ]),
      });
    } else if (ev.type === 'move') {
      const dmgList = (ev.damages && ev.damages.length ? ev.damages : [0]).map(d => Math.max(0, Math.floor(Number(d) || 0)));
      const totalDmg = dmgList.reduce((a, b) => a + b, 0);
      const isStatus = ev.category === 4;
      const hitText = ev.miss ? ' <font color="#94A3B8">(未命中)</font>'
        : ev.critical ? ` <font color="#FB923C">(暴击 -${totalDmg})</font>`
        : !isStatus && totalDmg > 0 ? ` <font color="#F87171">(-${totalDmg})</font>` : '';
      frames.push({
        data: buildArenaData(ev.state, configStore),
        angerPayment: ev.preAnger !== ev.postCostAnger
          ? { side: ev.side, before: ev.preAnger, after: ev.postCostAnger }
          : null,
        ...(ev.hpChanges && ev.hpChanges.length ? { hpChanges: ev.hpChanges } : {}),
        move: {
          side: ev.side,
          skill: ev.skillName,
          category: skillCategoryName(ev.category),
          critical: ev.critical ? 1 : 0,
          miss: ev.miss ? 1 : 0,
          rate: ev.rate || 100,
          soundUrl: '',
          effectUrl: '',
          hits: [{ frame: 0, damages: dmgList }],
        },
        smooth: 1,
        ...attachLogs([
          `<font color='#FFFFFF'>[${ev.round}]</font> <font color='#00FFFF'>${escHtml(ev.actorName)}</font> <font color='#FFFFFF'>使用</font> <font color='#FFFF00'>${escHtml(ev.skillName)}</font>${hitText}`,
        ]),
      });
    } else if (ev.type === 'blocked') {
      frames.push({
        data: buildArenaData(ev.state, configStore),
        smooth: 1,
        ...attachLogs([
          `<font color='#FFFFFF'>[${ev.round}]</font> <font color='#00FFFF'>${escHtml(ev.actorName)}</font> <font color='#FB923C'>无法行动</font>`,
        ]),
      });
    } else if (ev.type === 'extraHp') {
      const isLoss = ev.changeHp < 0;
      const isDamage = isLoss && ev.isDamage !== false;
      const isHeal = ev.changeHp > 0;
      const absVal = Math.abs(ev.changeHp);
      const deltaText = isLoss ? `-${absVal}` : `+${absVal}`;
      const color = isLoss ? '#FF6666' : '#66FF66';
      const prefix = ev.position === 0 ? '(后备)' : '';
      const frame = {
        data: buildArenaData(ev.state, configStore),
        smooth: 1,
        ...attachLogs([
          `<font color='#FFFFFF'>[${ev.round}]</font> <font color='#00FFFF'>${prefix}${escHtml(ev.petName)}</font> <font color='#FFFFFF'>${escHtml(ev.label)}</font> <font color='${color}'>${deltaText}</font>`,
        ]),
      };
      if (ev.position > 0 && absVal > 0 && (isDamage || isHeal)) {
        frame.event = {
          type: isDamage ? 2 : 1, // 2 = HP_DECREASE (damage only), 1 = HP_INCREASE (hp add)
          side: ev.side,
          change: absVal,
          delay: 250,
        };
      }
      frames.push(frame);
    } else if (ev.type === 'stateSync') {
      frames.push({
        data: buildArenaData(ev.state, configStore),
        smooth: 1,
        ...attachLogs(null),
      });
    } else if (ev.type === 'end') {
      frames.push({
        data: buildArenaData(ev.state, configStore, { winnerSide: ev.winner }),
        end: { winner: ev.winner || 1, alert: 0 },
        smooth: 1,
        ...attachLogs([
          `<font color='#FDE047'>[结束] ${ev.winner === 1 ? '左方胜利！' : ev.winner === 2 ? '右方胜利！' : '平局'}</font>`,
        ]),
      });
    }
  }
  return frames;
}
