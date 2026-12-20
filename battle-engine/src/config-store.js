/** Read-only static configuration & metadata store matching the DSL `config` API. */
export class ConfigStore {
  constructor(demoData, staticConfig) {
    this.demo = demoData;
    this.staticConfig = staticConfig;

    this.monstersById = new Map();
    const demoMonstersById = new Map((demoData.monsters || []).map(m => [Number(m.id), m]));
    for (const m of staticConfig.monsters || []) {
      const dm = demoMonstersById.get(Number(m.id)) || {};
      const id = Number(m.id);
      const rawFrom = Number(m.evolveFrom ?? 0);
      this.monstersById.set(id, Object.freeze({
        id,
        name: m.name || dm.defName || `精灵${id}`,
        evolveFrom: rawFrom > 0 && rawFrom < id ? rawFrom : 0,
        type1: Number(m.type1 ?? 1),
        type2: Number(m.type2 ?? 0),
        hp: Number(m.hp ?? 60),
        atk: Number(m.atk ?? 60),
        def: Number(m.def ?? 60),
        spk: Number(m.spk ?? 60),
        spf: Number(m.spf ?? 60),
        spd: Number(m.spd ?? 60),
        height: Number(m.height ?? 50),
        weight: Number(m.weight ?? 50),
        moveIds: Object.freeze((m.moveIds || dm.moveIds || []).map(Number)),
        featureId: Number(dm.featureId ?? 0),
        emblemId: Number(dm.emblemId ?? 0),
        featureTips: dm.features || '',
      }));
    }

    this.skillsById = new Map();
    const demoSkillsById = new Map((demoData.skills || []).map(s => [parseEntityId(s.key), s]));
    for (const s of staticConfig.skills || []) {
      const id = Number(s.id);
      const ds = demoSkillsById.get(id) || {};
      this.skillsById.set(id, Object.freeze({
        id,
        key: `skill:${id}`,
        name: s.name || ds.name || `技能${id}`,
        tips: ds.tips || '',
        category: Number(s.category ?? 1),
        type1: Number(s.type1 ?? 1),
        power: Number(s.power ?? 0),
        anger: Number(s.anger ?? 0),
        combo: Number(s.combo ?? 1),
        accuracy: Number(s.accuracy ?? 100),
        critical: Number(s.critical ?? 5),
        priority: Number(s.priority ?? 0),
      }));
    }
    // Ensure any skill present only in demo.json also has a fallback entry.
    for (const [id, ds] of demoSkillsById) {
      if (!this.skillsById.has(id)) {
        this.skillsById.set(id, Object.freeze({
          id, key: ds.key, name: ds.name || `技能${id}`, tips: ds.tips || '',
          category: 1, type1: 1, power: 50, anger: 15, combo: 1, accuracy: 100, critical: 5, priority: 0,
        }));
      }
    }

    const normMerge = (v, fb) => (v === 'set' || v === 'add' || v === 'nlt' ? v : fb);
    this.buffsById = new Map();
    const demoBuffsById = new Map((demoData.buffs || []).map(b => [parseEntityId(b.key), b]));
    for (const b of staticConfig.buffs || []) {
      const id = Number(b.id);
      const db = demoBuffsById.get(id) || {};
      this.buffsById.set(id, Object.freeze({
        id,
        key: db.key || `buff:${String(id).padStart(5, '0')}`,
        name: b.name || db.name || `印记${id}`,
        tips: db.tips || '',
        elapse: Number(b.elapse ?? 0),
        defaultRound: Number(b.defaultRound ?? 0),
        maxCount: Number(b.maxCount ?? 0),
        maxPoint: Number(b.maxPoint ?? 0),
        roundMerge: normMerge(b.roundMerge, 'set'),
        countMerge: normMerge(b.countMerge, 'add'),
        pointMerge: normMerge(b.pointMerge, 'add'),
        valueMerge: normMerge(b.valueMerge, 'set'),
      }));
    }
    for (const [id, db] of demoBuffsById) {
      if (!this.buffsById.has(id)) {
        this.buffsById.set(id, Object.freeze({
          id, key: db.key, name: db.name || `印记${id}`, tips: db.tips || '',
          elapse: 1, defaultRound: 3, maxCount: 0, maxPoint: 0,
          roundMerge: 'set', countMerge: 'add', pointMerge: 'add', valueMerge: 'set',
        }));
      }
    }

    this.charactersById = new Map();
    for (const c of staticConfig.characters || []) {
      this.charactersById.set(Number(c.id), Object.freeze({
        id: Number(c.id),
        name: c.name || `性格${c.id}`,
        hp: Number(c.hp ?? 100),
        atk: Number(c.atk ?? 100),
        def: Number(c.def ?? 100),
        spk: Number(c.spk ?? 100),
        spf: Number(c.spf ?? 100),
        spd: Number(c.spd ?? 100),
      }));
    }

    this.itemsById = new Map();
    for (const it of staticConfig.items || []) {
      this.itemsById.set(Number(it.id), Object.freeze({
        id: Number(it.id),
        name: it.name || `道具${it.id}`,
      }));
    }

    this.emblemsById = new Map((demoData.emblems || []).map(e => {
      const id = parseEntityId(e.key);
      return [id, Object.freeze({ id, key: e.key, name: e.name || `纹章${id}`, tips: e.tips || '' })];
    }));
    this.featuresById = new Map((demoData.features || []).map(f => {
      const id = parseEntityId(f.key);
      return [id, Object.freeze({ id, key: f.key, name: f.name || `特性${id}`, tips: f.tips || '' })];
    }));
    this.weathersById = new Map((demoData.weathers || []).map(w => {
      const id = parseEntityId(w.key);
      return [id, Object.freeze({ id, key: w.key, name: w.name || `天气${id}`, tips: w.tips || '' })];
    }));
    this.systemsById = new Map((demoData.systemEffects || []).map(s => {
      const id = parseEntityId(s.key);
      return [id, Object.freeze({ id, key: s.key, name: s.name || `系统${id}`, tips: s.tips || '' })];
    }));

    this.typeRates = new Map();
    for (const r of staticConfig.typeRates || []) {
      this.typeRates.set(`${Number(r.atkType)}:${Number(r.defType)}`, Number(r.rate));
    }

    this.monsters = Object.freeze([...this.monstersById.values()].sort((a, b) => a.id - b.id));
    this.skills = Object.freeze([...this.skillsById.values()].sort((a, b) => a.id - b.id));
    this.buffs = Object.freeze([...this.buffsById.values()].sort((a, b) => a.id - b.id));
    this.characters = Object.freeze([...this.charactersById.values()].sort((a, b) => a.id - b.id));
    this.items = Object.freeze([...this.itemsById.values()].sort((a, b) => a.id - b.id));
    this.emblems = Object.freeze([...this.emblemsById.values()].sort((a, b) => a.id - b.id));
    this.features = Object.freeze([...this.featuresById.values()].sort((a, b) => a.id - b.id));
    this.weathers = Object.freeze([...this.weathersById.values()].sort((a, b) => a.id - b.id));

    this.dslConfig = Object.freeze({
      monsters: this.monsters,
      skills: this.skills,
      buffs: this.buffs,
      characters: this.characters,
      items: this.items,
      monster: (id) => this.monstersById.get(Number(id)) || { id: Number(id), name: '', evolveFrom: 0, type1: 1, type2: 0, hp: 60, atk: 60, def: 60, spk: 60, spf: 60, spd: 60, height: 50, weight: 50, moveIds: [] },
      skill: (id) => this.skillsById.get(Number(id)) || { id: Number(id), name: '', category: 1, type1: 1, power: 0, anger: 0, combo: 1, accuracy: 100, critical: 5, priority: 0 },
      buff: (id) => this.buffsById.get(Number(id)) || { id: Number(id), name: '', elapse: 0, defaultRound: 1, maxCount: 0, maxPoint: 0, roundMerge: 'set', countMerge: 'add', pointMerge: 'add', valueMerge: 'set' },
      character: (id) => this.charactersById.get(Number(id)) || { id: Number(id), name: '', hp: 100, atk: 100, def: 100, spk: 100, spf: 100, spd: 100 },
      item: (id) => this.itemsById.get(Number(id)) || { id: Number(id), name: '' },
      typeRate: (atkType, defType) => {
        const rate = this.typeRates.get(`${Number(atkType)}:${Number(defType)}`);
        return rate === undefined ? 100 : rate;
      },
    });
  }

  /** Evolution chain from current monster back through anterior forms (`evolveFrom`). */
  getEvolutionChain(monsterId) {
    const chain = [];
    const visited = new Set();
    let curId = Number(monsterId || 0);
    while (curId > 0 && !visited.has(curId)) {
      visited.add(curId);
      const m = this.monstersById.get(curId);
      if (!m) break;
      chain.push(m);
      const nextId = Number(m.evolveFrom || 0);
      if (nextId <= 0 || nextId >= curId) break;
      curId = nextId;
    }
    return chain;
  }

  /** Map of learnable skillId -> owning monster (current form first, then anterior evolutions). */
  getLearnableSkillOrigins(monsterId) {
    const origins = new Map();
    for (const m of this.getEvolutionChain(monsterId)) {
      for (const sid of m.moveIds || []) {
        const id = Number(sid);
        if (id > 0 && !origins.has(id)) {
          origins.set(id, m);
        }
      }
    }
    return origins;
  }

  /** All learnable skill IDs for a monster including anterior evolution forms. */
  getLearnableSkillIds(monsterId) {
    return [...this.getLearnableSkillOrigins(monsterId).keys()];
  }

  sourceName(kind, id) {
    const n = Number(id);
    if (kind === 'skill') return this.skillsById.get(n)?.name || `技能${n}`;
    if (kind === 'buff') return this.buffsById.get(n)?.name || `印记${n}`;
    if (kind === 'emblem') return this.emblemsById.get(n)?.name || `纹章${n}`;
    if (kind === 'feature') return this.featuresById.get(n)?.name || `特性${n}`;
    if (kind === 'item') return this.itemsById.get(n)?.name || `道具${n}`;
    if (kind === 'weather') return this.weathersById.get(n)?.name || `天气${n}`;
    if (kind === 'system') return this.systemsById.get(n)?.name || `系统${n}`;
    return `${kind}:${n}`;
  }
}

export function parseEntityId(key) {
  if (typeof key === 'number') return key;
  const m = String(key || '').match(/(\d+)$/);
  return m ? Number(m[1]) : 0;
}
