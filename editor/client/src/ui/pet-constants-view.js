import { PET_TYPES, PET_GENDERS, PET_CHARACTERS } from '../pet-constants.js';
import { HURT_CATEGORIES } from '../hurt-constants.js';
import { SKILL_CATEGORIES } from '../skill-constants.js';
import { h, matchesSearch, textInput } from './dom.js';

const searches = new Map();
const SECTIONS = {
  'pet-types': {
    title: '精灵属性',
    items: PET_TYPES,
    hint: '精灵主属性为 type1，副属性为 type2；两者均使用此处的属性常量。petType:5 表示数值 5（风系），例如 oppo.type1 == petType:5。',
  },
  'pet-genders': {
    title: '精灵性别',
    items: PET_GENDERS,
    hint: '通过只读属性 self.sex、oppo.sex 读取精灵性别。petSex:1 表示数值 1（雌性），petSex:2 表示数值 2（雄性），例如 self.sex == petSex:1。',
  },
  'pet-characters': {
    title: '精灵性格',
    items: PET_CHARACTERS,
    hint: '沿用 pet-character.xml 的性格编号（1..35 孤独~可爱，66 六冷，67 六热；21..25 为无修正中性性格）。通过 self.init.character 读取，例如 self.init.character == petCharacter:2（固执）。',
  },
  'skill-categories': {
    title: '技能类别',
    items: SKILL_CATEGORIES,
    hint: '沿用技能配置的 Category。eventSkill.category 是待查询技能类别，skill.category 是来源技能类别。skillCategory:4 表示属性技能。',
  },
  'hurt-categories': {
    title: '伤害类别',
    items: HURT_CATEGORIES,
    hint: '在 #onDamageAttr 中通过 eventDamage.category 读取，例如 eventDamage.category == hurtCategory:1（物理）。',
  },
};

export function mount(container, ctx, sectionKey) {
  const section = SECTIONS[sectionKey] || SECTIONS['pet-types'];
  const body = h('tbody');
  const count = h('span', { class: 'badge' });
  const searchInput = textInput(searches.get(sectionKey) || '', (value) => {
    searches.set(sectionKey, value);
    renderRows();
  }, { placeholder: '搜索枚举值或名称…（| 或，& 且）', class: 'search-input' });

  function renderRows() {
    const items = section.items.filter((item) => matchesSearch(`${item.key} ${item.name}`, searchInput.value));
    body.replaceChildren(...items.map((item) => h('tr', {}, [
      h('td', {}, [h('code', { class: 'mono', text: item.key })]),
      h('td', { text: item.name }),
    ])));
    if (!items.length) body.append(h('tr', {}, [h('td', { colspan: '2', class: 'faint', text: '没有匹配的常量' })]));
    count.textContent = `${items.length} / ${section.items.length}`;
  }

  container.append(h('section', { class: 'panel constant-panel', 'data-constant-kind': sectionKey }, [
    h('div', { class: 'panel-head' }, [
      h('h2', { text: section.title }), count,
      h('span', { class: 'grow' }), h('span', { class: 'faint', text: '常量枚举 · 只读' }),
    ]),
    h('div', { class: 'toolbar' }, [searchInput]),
    h('div', { class: 'panel-body' }, [
      h('p', { class: 'faint', text: section.hint }),
      h('table', { class: 'data-table' }, [
        h('thead', {}, [h('tr', {}, [h('th', { text: '枚举值' }), h('th', { text: '名称' })])]),
        body,
      ]),
    ]),
  ]));
  renderRows();
}
