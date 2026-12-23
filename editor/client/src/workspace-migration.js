import { maskNonCode } from './code-syntax.js';
import { HOOK_OPTIONS } from './event-types.js';
import { upgradeLegacyHandlers, upgradeLegacyRules } from './legacy-blocks.js';

export const WORKSPACE_VERSION = 2;
export function buffKey(key) {
  return typeof key === 'string' ? key.replace(/^buff:(\d+)$/, (_, n) => 'buff:' + n.padStart(5, '0')) : key;
}

export function migrateReferences(code, legacy) {
  if (!code || !/buff:\d{1,4}\b|maxHp/.test(code)) return code;
  const mask = maskNonCode(code);
  const changes = [...mask.matchAll(/(?<![\w$.])buff:\d{1,4}\b|(?<=\.)maxHp\b/g)];
  for (const { index, 0: token } of changes.reverse()) {
    const text = token === 'maxHp' ? (legacy ? 'mhp' : token) : buffKey(token);
    code = code.slice(0, index) + text + code.slice(index + token.length);
  }
  return code;
}

const renamedHooks = {
  onBuffAttr: 'onBuffChange', onBuffChangeAttr: 'onBuffChange', onBuffDisappear: 'onBuffChange',
  onBuff: 'onBuffChange', onBuffStart: 'onBuffChange', onChangeBuff: 'onBuffChange',
  onStateChangeAttr: 'onStateChange', onChangeStat: 'onStateChange',
  onChangeHurt: 'onDamageAttr', onBeforeAction: 'onTurnStart',
};
const oldSkillAttrs = { oppoDefView: 'oppoDefStage', oppoSpfView: 'oppoSpfStage', ignoreOppoShield: 'ignoreShield' };

function migrateSignature(ws, key) {
  const hook = ws.hooks.find(h => (h.key || h.code) === key);
  const params = Object.entries(HOOK_OPTIONS[key]).map(([key, options]) => ({ key, type: 'enum', options }));
  if (hook) hook.params = params;
  else ws.hooks.push({ key, params });
}

// V1 stored both the pre-pipeline and the intermediate hook formats.
export function upgradeWorkspace(ws) {
  if (ws.fileType !== undefined && ws.fileType !== 'effect-workspace') throw new Error('文件类型不是效果工程');
  if (ws.version !== undefined && ![1, WORKSPACE_VERSION].includes(ws.version)) throw new Error('不支持的效果工程版本');
  const legacy = ws.version !== WORKSPACE_VERSION;
  ws.version = WORKSPACE_VERSION;
  if (!legacy) return false;
  const oldHooks = new Set(ws.hooks.map(h => h?.key || h?.code));
  const hasOldBuff = ['onBuffAttr', 'onBuffChangeAttr', 'onBuffDisappear', 'onBuff', 'onBuffStart', 'onChangeBuff'].some(k => oldHooks.has(k));
  if (hasOldBuff && !oldHooks.has('onBuffChange')) migrateSignature(ws, 'onBuffChange');
  if (oldHooks.has('onBuffAttr') && !oldHooks.has('onPetChange')) migrateSignature(ws, 'onPetChange');
  if (oldHooks.has('onStateChangeAttr') && !oldHooks.has('onStateChange')) migrateSignature(ws, 'onStateChange');
  if (ws.hooks.some(h => (h?.key || h?.code) === 'onDamageAttr' && h.params?.some(p => p.key === 'type'))) {
    migrateSignature(ws, 'onDamageAttr');
  }
  for (const hook of ws.hooks) {
    const key = hook?.key || hook?.code;
    for (const param of hook?.params || []) {
      const options = HOOK_OPTIONS[key]?.[param.key];
      if (!Array.isArray(options)) continue;
      const standard = new Set(options.map(o => o.key || o));
      param.options = [...options, ...(param.options || []).filter(o => !standard.has(o.key || o))];
    }
    if (!['onSkillAttr', 'onPetAttr'].includes(key)) continue;
    const attr = hook.params?.find(p => p.key === 'attr');
    if (!attr) continue;
    if (!hook.params.some(p => p.key === 'phase')) hook.params.push({ key: 'phase', type: 'enum', options: HOOK_OPTIONS[key].phase });
    if (key === 'onSkillAttr' && oldHooks.has('onBuffAttr')) {
      const keys = new Set((attr.options || []).map(o => o.key || o));
      attr.options = [...new Set([...keys, ...Object.values(oldSkillAttrs)])];
    }
  }
  for (const def of [...(ws.functions || []), ...(ws.extendedFunctions || [])]) {
    for (const list of ['allowed', 'blocked', 'allowedHooks', 'blockedHooks']) {
      if (Array.isArray(def?.[list])) def[list] = [...new Set(def[list].map(k => renamedHooks[k] || k))];
    }
  }
  for (const effect of ws.buffEffects || []) upgradeLegacyHandlers(effect);
  upgradeLegacyRules(ws);
  const dealHurtFn = ws.functions?.find(f => (f.key || f.code) === 'dealHurt');
  if (dealHurtFn) {
    const channelParam = dealHurtFn.params?.find(p => p.key === 'channel');
    if (channelParam && Array.isArray(channelParam.options) && !channelParam.options.some(o => (o.key || o) === 'reflect')) {
      channelParam.options.push('reflect');
    }
    if (Array.isArray(dealHurtFn.params) && !dealHurtFn.params.some(p => p.key === 'split')) {
      dealHurtFn.params.push({ key: 'split', type: 'default', options: [] });
    }
  }
  for (const effect of ws.skillEffects || []) {
    if (!effect.blocks?.length || !effect.blocks.every(b => (b.hook || b.hookCode) === 'onPetAttr'
      && (b.args || b.hookArgs)?.target === 'this' && Object.hasOwn(oldSkillAttrs, (b.args || b.hookArgs).attr))) continue;
    for (const b of effect.blocks) {
      b[b.hook ? 'hook' : 'hookCode'] = 'onSkillAttr';
      const args = b.args || b.hookArgs;
      args.attr = oldSkillAttrs[args.attr];
    }
    if (effect.group === 'pet-attribute-this') effect.group = 'skill-attribute-this';
  }
  return true;
}
