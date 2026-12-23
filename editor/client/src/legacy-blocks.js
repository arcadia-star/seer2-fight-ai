// V1 event handlers with no one-to-one equivalent in the attribute pipeline.
// Only replace the exact shipped blocks. Never overwrite a user-edited implementation.
const replacements = new Map([
  ["buff_cannot_act", {
    before: [{"hook":"onBeforeAction","args":{},"code":"if (actionEvent.user == self) {\n    actionEvent.blocked = 1;\n}"}],
    after: [{"hook":"onTurnStart","args":{"target":"self"},"code":"actionEvent.blocked = 1;"}],
  }],
  ["buff_chance_cannot_act", {
    before: [{"hook":"onBeforeAction","args":{},"code":"if (actionEvent.user == self && rand100($R)) {\n    actionEvent.blocked = 1;\n}"}],
    after: [{"hook":"onTurnStart","args":{"target":"self"},"code":"if (rand100($R)) {\n    actionEvent.blocked = 1;\n}"}],
  }],
  ["buff_random_skill", {
    before: [{"hook":"onBeforeAction","args":{},"code":"if (actionEvent.user == self) {\n    actionEvent.skillId = randomPetSkill(self,0);\n}"}],
    after: [{"hook":"onTurnStart","args":{"target":"self"},"code":"actionEvent.skillId = randomPetSkill(self, 0);"}],
  }],
  ["buff_no_switch_anger_loss", {
    before: [{"hook":"onChangeStat","args":{},"code":"if (statEvent.target == self) {\n    if (statEvent.key == \"anger\" && statEvent.reason == \"switch\" && statEvent.value < statEvent.before) {\n        statEvent.value = statEvent.before;\n    }\n}"}],
    after: [{"hook":"onStateChange","args":{"target":"self","attr":"anger","op":"sub","phase":"before"},"code":"changeAttr(final, 0, condition = () => eventStateChange.reason == \"switch\");"}],
  }],
  ["buff_absorb_value", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self) {\n    if (hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n        let amount = min(max(hurtEvent.value,0),max(buff.count,0));\n        hurtEvent.value -= self.consumeBuff(buff.id, count = amount);\n    }\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"shield"},"code":"changeAttr(sub, lazy = (cur) => {\n    const amount = min(cur, max(buff.count, 0));\n    if (amount <= 0) return { ok: false };\n    const n = self.consumeBuff(buff.id, count = amount);\n    return n > 0 ? { ok: true, value: n } : { ok: false };\n});"}],
  }],
  ["buff_special_shield", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self && hurtEvent.category == hurtCategory:2) {\n    if (hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n        hurtEvent.value = 0;\n    }\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"nullify"},"code":"if (eventDamage.category == hurtCategory:2) {\n    changeAttr(final, 0);\n}"}],
  }],
  ["buff_small_hurt_shield", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self && hurtEvent.value < $N && hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n    hurtEvent.value = 0;\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"nullify"},"code":"changeAttr(final, 0, condition = (cur) => cur < $N);"}],
  }],
  ["buff_seed_absorb", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self) {\n    if (hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n        let divisor = oppo.buff($X).count > 0 ? $A : 4;\n        self.hp += max(hurtEvent.value,0)*$N/divisor;\n        hurtEvent.value = 0;\n    }\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"absorb"},"code":"changeAttr(final, lazy = (cur) => {\n    const divisor = oppo.buff($X).count > 0 ? $A : 4;\n    self.hp += cur * $N / divisor;\n    return { ok: true, value: 0 };\n});"}],
  }],
  ["buff_fat_absorb", {
    before: [{"hook":"onBuffStart","args":{},"code":"self.buff(buff.id).count = max(self.weight, 0);"},{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self && hurtEvent.category == hurtCategory:1 && hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n    const amount = min(max(hurtEvent.value, 0), max(buff.count, 0));\n    if (amount > 0) {\n        hurtEvent.value -= self.consumeBuff(buff.id, count = amount);\n    }\n}"}],
    after: [{"hook":"onBuffChange","args":{"target":"this","when":"start","phase":"after","attr":"none","reason":"any"},"code":"self.buff(buff.id).count = max(self.weight, 0);"},{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"shield"},"code":"if (eventDamage.category == hurtCategory:1) {\n    changeAttr(sub, lazy = (cur) => {\n        const amount = min(cur, max(buff.count, 0));\n        if (amount <= 0) return { ok: false };\n        const n = self.consumeBuff(buff.id, count = amount);\n        return n > 0 ? { ok: true, value: n } : { ok: false };\n    });\n}"}],
  }],
  ["buff_split_damage", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.source == self && hurtEvent.target != self) {\n    let amount = max(hurtEvent.value,0)/2;\n    hurtEvent.value -= amount;\n    dealHurt(self,self,amount,hurtType:4);\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"dealt","channel":"any","stage":"split"},"code":"changeAttr(sub, lazy = (cur) => {\n    const half = cur / 2;\n    if (half <= 0) return { ok: false };\n    dealHurt(self, self, half, eventDamage.channel, split = 1);\n    return { ok: true, value: half };\n});"}],
  }],
  ["buff_random_skill_excluding", {
    before: [{"hook":"onBeforeAction","args":{},"code":"if (actionEvent.user == self) {\n    actionEvent.skillId = randomPetSkill(self,$N);\n}"}],
    after: [{"hook":"onTurnStart","args":{"target":"self"},"code":"actionEvent.skillId = randomPetSkill(self, $N);"}],
  }],
  ["buff_fear_layers", {
    before: [{"hook":"onBuffStart","args":{},"code":"if (buff.count >= $A) {\n    self.attachBuff($N);\n}"},{"hook":"onChangeBuff","args":{},"code":"if (buffEvent.target == self && buffEvent.id == buff.id && buffEvent.beforeCount > 0 && buffEvent.beforeCount < $A && buffEvent.count >= $A) {\n    self.attachBuff($N);\n}"}],
    after: [{"hook":"onBuffChange","args":{"target":"this","when":"change","phase":"after","attr":"none","reason":"any"},"code":"if (eventBuff.beforeCount < $A && eventBuff.count >= $A) {\n    self.attachBuff($N);\n}"}],
  }],
  ["buff_hurt_anger_shield", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self && hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4 && $A > 0) {\n    const anger = min(max(self.anger, 0), max(hurtEvent.value, 0) / $A);\n    self.anger -= anger;\n    hurtEvent.value -= anger * $A;\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"shield"},"code":"if ($A > 0) {\n    changeAttr(sub, lazy = (cur) => {\n        const anger = min(max(self.anger, 0), cur / $A);\n        if (anger <= 0) return { ok: false };\n        self.anger -= anger;\n        return { ok: true, value: anger * $A };\n    });\n}"}],
  }],
  ["buff_snow_absorb", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self) {\n    if (hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n        self.hp += min(max(hurtEvent.value,0)*$N/$M,$L);\n        hurtEvent.value = 0;\n    }\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"absorb"},"code":"changeAttr(final, lazy = (cur) => {\n    self.hp += min(cur * $N / $M, $L);\n    return { ok: true, value: 0 };\n});"}],
  }],
  ["buff_dust_stance", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self && hurtEvent.category == hurtCategory:1) {\n    if (hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n        let amount = max(hurtEvent.value,0)*$N/100;\n        hurtEvent.value -= amount;\n        if (hurtEvent.reflected == 0 && hurtEvent.source != null) {\n            reflectHurt(amount);\n        }\n    }\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"shield"},"code":"if (eventDamage.category == hurtCategory:1 && eventDamage.sourcePid > 0) {\n    changeAttr(sub, lazy = (cur) => {\n        const amount = cur * $N / 100;\n        if (amount <= 0) return { ok: false };\n        dealHurt(self, oppo, amount, reflect);\n        return { ok: true, value: amount };\n    });\n}"}],
  }],
  ["buff_crouch_stance", {
    before: [{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self && hurtEvent.category == hurtCategory:2) {\n    if (hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n        let amount = max(hurtEvent.value,0)*$N/100;\n        hurtEvent.value -= amount;\n        if (hurtEvent.reflected == 0 && hurtEvent.source != null) {\n            reflectHurt(amount);\n        }\n    }\n}"}],
    after: [{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"shield"},"code":"if (eventDamage.category == hurtCategory:2 && eventDamage.sourcePid > 0) {\n    changeAttr(sub, lazy = (cur) => {\n        const amount = cur * $N / 100;\n        if (amount <= 0) return { ok: false };\n        dealHurt(self, oppo, amount, reflect);\n        return { ok: true, value: amount };\n    });\n}"}],
  }],
  ["buff_ice_armor", {
    before: [{"hook":"onBuffStart","args":{},"code":"self.buff(buff.id).count = max(0,(self.maxHp-$A)*$B);"},{"hook":"onChangeHurt","args":{},"code":"if (hurtEvent.target == self) {\n    if (hurtEvent.ignoreShield == 0 && hurtEvent.type != hurtType:4) {\n        let amount = min(max(hurtEvent.value,0),max(buff.count,0));\n        hurtEvent.value -= self.consumeBuff(buff.id, count = amount);\n    }\n}"}],
    after: [{"hook":"onBuffChange","args":{"target":"this","when":"start","phase":"after","attr":"none","reason":"any"},"code":"self.buff(buff.id).count = max(0, (self.mhp - $A) * $B);"},{"hook":"onDamageAttr","args":{"target":"self","direction":"taken","channel":"any","stage":"shield"},"code":"changeAttr(sub, lazy = (cur) => {\n    const amount = min(cur, max(buff.count, 0));\n    if (amount <= 0) return { ok: false };\n    const n = self.consumeBuff(buff.id, count = amount);\n    return n > 0 ? { ok: true, value: n } : { ok: false };\n});"}],
  }],
  ["buff_confuse_attack_target", {
    before: [{"hook":"onBuffStart","args":{},"code":"globalLife.appliedRound = arena.round;"},{"hook":"onBeforeAction","args":{},"code":"if (arena.round == globalLife.appliedRound + 1 && actionEvent.user == self\n    && actionEvent.skillId > 0 && currentAction.category != skillCategory:4) {\n    actionEvent.target = self;\n}"}],
    after: [{"hook":"onBuffChange","args":{"target":"this","when":"start","phase":"after","attr":"none","reason":"any"},"code":"globalLife.appliedRound = arena.round;"},{"hook":"onTurnStart","args":{"target":"self"},"code":"if (arena.round == globalLife.appliedRound + 1 && actionEvent.skillId > 0 && currentAction.category != skillCategory:4) {\n    actionEvent.target = self;\n}"}],
  }],
]);

export function upgradeLegacyHandlers(effect) {
  const known = replacements.get(effect.key);
  if (!known || known.before.length !== effect.blocks?.length) return;
  if (known.before.every((old, i) => {
    const block = effect.blocks[i];
    return (block.hook || block.hookCode) === old.hook
      && block.code === old.code && !Object.keys(block.args || block.hookArgs || {}).length;
  })) effect.blocks = structuredClone(known.after);
}

function matchesBlock(block, hook, args, code) {
  const actual = block?.args || block?.hookArgs || {};
  return (block?.hook || block?.hookCode) === hook && block.code === code
    && Object.keys(actual).length === Object.keys(args).length
    && Object.entries(args).every(([key, value]) => actual[key] === value);
}

function upgradeSwitchSource(ws, systems) {
  const effect = ws.buffEffects?.find(e => e.key === 'buff_no_switch_anger_loss');
  if (!effect || effect.reviewed || effect.blocks?.length !== 1
      || !matchesBlock(effect.blocks[0], 'onStateChange', { target: 'self', attr: 'anger', op: 'sub', phase: 'before' },
        'changeAttr(final, 0, condition = () => eventStateChange.reason == "switch");')) return;
  const handler = { hook: 'onPetChange', args: { target: 'self', when: 'out', reason: 'switch' },
    code: 'if (self.anger > 0) {\n    self.anger -= self.anger;\n}' };
  const query = 'const n = arena.sourceStack.length;\nreturn n > 0 && arena.sourceStack[n - 1].system == $systemId;';
  const source = systems.find(e => e.key === 'system:401');
  const existing = ws.extendedFunctions?.find(f => (f.key || f.code) === 'isFromSystem');
  if (existing && existing.implementation !== query) return;
  if (ws.functions?.some(f => (f.key || f.code) === 'isFromSystem')) return;
  if (source) {
    if (!matchesBlock(source.effects?.[0], handler.hook, handler.args, handler.code)) return;
  } else {
    // Do not introduce a switch penalty into custom rule sets.
    if (!systems.some(e => e.key === 'system:9' && e.name === '精灵伤害，受击怒气')
        || systems.some(e => e.effects?.some(b => (b.hook || b.hookCode) === 'onPetChange'))
        || !ws.hooks.some(h => (h.key || h.code) === 'onPetChange')) return;
    systems.push({ key: 'system:401', name: '精灵换场，扣减怒气', tips: '主动换场离场时扣减怒气',
      ...(systems === ws.objects ? { kind: 'system' } : {}), effects: [handler] });
  }
  if (!existing) (ws.extendedFunctions ??= []).push({ key: 'isFromSystem',
    params: [{ key: 'systemId', type: 'system', options: [] }], implementation: query });
  effect.blocks[0].code = 'changeAttr(final, 0, condition = () => isFromSystem(system:401));';
}

export function upgradeLegacyRules(ws) {
  const systems = ws.objects?.length ? ws.objects : ws.systemEffects || [];
  upgradeSwitchSource(ws, systems);
  const counter = ws.extendedFunctions?.find(f => (f.key || f.code) === 'skillUseCount');
  const countCode = `let count = 0;
for (let i = 0; i < arena.turnRecords.length; i += 1) {
    const record = arena.turnRecords[i];
    if (record.movePid == $pid && record.skill == $skillId) {
        count += 1;
    }
}
return count;`;
  if (counter && !counter.reviewed && counter.implementation === countCode) {
    counter.implementation = countCode.replace('    if (record.movePid', `    if (record.round == arena.round && record.turn == arena.turn) {
        continue;
    }
    if (record.movePid`);
  }

  const system = systems.find(e => e.key === 'system:703');
  const oldHit = `const record = arena.currentTurnRecord;
if (record != null && record.hit < 0) {
    const s = self.skill(currentAction.id);
    const acc = s.accuracy;
    let isHit = 0;
    if (acc > 0) {
        isHit = 1;
    } else if (acc == 0) {
        const netStage = max(-6, min(6, self.accuracyStage - oppo.evasionStage));
        const stageAcc = s.accuracyRate * (3 + max(netStage, 0)) / (3 - min(netStage, 0));
        const rate = stageAcc * (100 - oppo.evasionRate) / 100;
        if (rand100(rate)) {
            isHit = 1;
        }
    }
    record.hit = isHit;
    record.combo = s.combo;
}`;
  if (!system || system.reviewed || system.effects?.length !== 1
      || !matchesBlock(system.effects[0], 'onSkillDefault', { target: 'self', when: 'any' }, oldHit)) return;
  system.effects[0].code = oldHit.replace('    record.combo = s.combo;\n', '')
    .replace('    const acc', `    if (record.combo < 0) {
        record.combo = s.combo;
    }
    const acc`);
  const feature = ws.featureEffects?.find(e => e.key === 'feature_multi_hit_sure_hit');
  if (feature && !feature.reviewed && feature.blocks?.length === 1
      && matchesBlock(feature.blocks[0], 'onSkillAttr', { target: 'self', attr: 'accuracy' },
        'changeAttr(add, 1, condition = () => config.skill(eventSkill.id).combo > 1);')) {
    feature.blocks[0].code = `changeAttr(add, 1, condition = () => {
    const record = arena.currentTurnRecord;
    if (record != null && record.movePid == self.pid && record.skill == eventSkill.id && record.combo >= 0) {
        return record.combo > 1;
    }
    return config.skill(eventSkill.id).combo > 1;
});`;
  }
}
