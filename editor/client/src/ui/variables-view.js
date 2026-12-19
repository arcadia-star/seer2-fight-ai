import { VARIABLES_TS } from '../battle-variables.js';
import { BUILTIN_FUNCTIONS_TS } from '../builtin-functions.js';
import { CONFIG_TS } from '../config-types.js';
import { h } from './dom.js';
import { highlightedTs } from './ts-highlight.js';

export function mount(container, ctx) {
  const variableTab = ctx?.store?.getState()?.ui?.variableTab || 'battle';
  if (variableTab === 'config') {
    container.append(h('section', { class: 'panel variables-panel' }, [
      h('div', { class: 'panel-head' }, [
        h('h2', { text: '静态配置' }), h('span', { class: 'faint', text: '全局只读配置对象 config 与相关类型定义' }),
      ]),
      h('div', { class: 'panel-body' }, [
        h('p', { class: 'faint', text: 'config 保存全量印记、技能、精灵形态、性格、道具的静态只读配置，跨战斗共享；与单场战斗的动态状态 arena 独立分离。' }),
        h('p', { class: 'faint', text: '可通过 config.buffs / config.skills / config.monsters / config.characters / config.items 读取列表，或通过 config.buff(id) / config.skill(id) / config.monster(id) / config.character(id) / config.item(id) / config.typeRate(atkType, defType) 查询配置。' }),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-body' }, [h('div', { class: 'json-tree ts-schema' }, highlightedTs(CONFIG_TS))]),
        ]),
      ]),
    ]));
    return;
  }
  if (variableTab === 'builtin') {
    container.append(h('section', { class: 'panel variables-panel' }, [
      h('div', { class: 'panel-head' }, [
        h('h2', { text: '内置函数' }), h('span', { class: 'faint', text: '与游戏逻辑无关的通用数学与随机函数' }),
      ]),
      h('div', { class: 'panel-body' }, [
        h('p', { class: 'faint', text: 'abs、max、min 为纯函数；rand100、randRange 为写操作（属性事件中仅可在 Lazy 回调内使用）。' }),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-body' }, [h('div', { class: 'json-tree ts-schema' }, highlightedTs(BUILTIN_FUNCTIONS_TS))]),
        ]),
      ]),
    ]));
    return;
  }
  container.append(h('section', { class: 'panel variables-panel' }, [
    h('div', { class: 'panel-head' }, [
      h('h2', { text: '战斗变量' }), h('span', { class: 'faint', text: '内置战斗变量与属性登记函数' }),
    ]),
    h('div', { class: 'panel-body' }, [
      h('p', { class: 'faint', text: 'self 表示自身，oppo 表示对手，arena 表示战场。skill、buff 分别表示技能和印记效果自身的来源。onSkillAttr 中用 eventSkill 读取正在查询的技能。字段允许的赋值操作由 #[op(...)] 声明，无注解的字段只读。' }),
      h('p', { class: 'faint', text: 'onSkillAttr 的外层逻辑与 With 条件只读。扣减、赋值、rand* 等写操作由战斗端在 Lazy 回调中结算。印记与技能跨事件自定义状态分别存入 buff.vars 与 skill.vars（未写入字段默认 0）。' }),
      h('div', { class: 'card' }, [
        h('div', { class: 'card-body' }, [h('div', { class: 'json-tree ts-schema' }, highlightedTs(VARIABLES_TS))]),
      ]),
    ]),
  ]));
}
