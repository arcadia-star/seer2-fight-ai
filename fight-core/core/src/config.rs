use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// Optional host-provided fallback for looking up game data not present in DSL static-config.
/// Implemented by `seer2-next-fight` over `GameConfig`; omitted (`None`) in WASM/standalone builds.
pub trait ConfigFallback: Send + Sync {
    fn monster(&self, _id: i32) -> Option<MonsterCfg> {
        None
    }
    fn skill(&self, _id: i32) -> Option<SkillCfg> {
        None
    }
    fn buff(&self, _id: i32) -> Option<BuffCfg> {
        None
    }
    fn character(&self, _id: i32) -> Option<CharacterCfg> {
        None
    }
    fn type_rate(&self, _atk_type: i32, _def_type: i32) -> Option<i32> {
        None
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonsterCfg {
    pub id: i32,
    pub name: String,
    #[serde(default)]
    pub numbers_id: i32,
    #[serde(default)]
    pub star_lv: i32,
    pub evolve_from: i32,
    pub type1: i32,
    pub type2: i32,
    pub hp: i32,
    pub atk: i32,
    pub def: i32,
    pub spk: i32,
    pub spf: i32,
    pub spd: i32,
    pub height: i32,
    pub weight: i32,
    pub move_ids: Vec<i32>,
    pub feature_id: i32,
    #[serde(default)]
    pub transform_id: i32,
    pub emblem_id: i32,
    #[serde(default)]
    pub emblem2_id: i32,
    pub feature_tips: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCfg {
    pub id: i32,
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub flavor: String,
    pub tips: String,
    pub category: i32,
    pub type1: i32,
    pub power: i32,
    pub anger: i32,
    pub combo: i32,
    pub accuracy: i32,
    pub critical: i32,
    pub priority: i32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffCfg {
    pub id: i32,
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub flavor: String,
    pub tips: String,
    pub elapse: i32,
    pub default_round: i32,
    pub max_count: i32,
    pub max_point: i32,
    pub round_merge: String,
    pub count_merge: String,
    pub point_merge: String,
    pub value_merge: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub polarity: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dispellable: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copyable: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shield: Option<i32>,
}

impl BuffCfg {
    pub fn default_polarity(&self) -> i32 {
        self.polarity
            .unwrap_or(if (1..=1999).contains(&self.id) { -1 } else { 0 })
    }

    pub fn default_dispellable(&self) -> i32 {
        self.default_dispellable_for_elapse(self.elapse)
    }

    pub fn default_dispellable_for_elapse(&self, elapse: i32) -> i32 {
        self.dispellable
            .unwrap_or(if elapse > 0 && self.id < 20000 { 1 } else { 0 })
    }

    pub fn default_copyable(&self) -> i32 {
        self.default_copyable_for_elapse(self.elapse)
    }

    pub fn default_copyable_for_elapse(&self, elapse: i32) -> i32 {
        self.copyable.unwrap_or(
            if elapse > 0 && self.id >= 2000 && self.id < 20000 {
                1
            } else {
                0
            },
        )
    }

    pub fn default_shield(&self) -> i32 {
        self.shield
            .unwrap_or(if (4000..=4999).contains(&self.id) { 1 } else { 0 })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterCfg {
    pub id: i32,
    pub name: String,
    pub hp: i32,
    pub atk: i32,
    pub def: i32,
    pub spk: i32,
    pub spf: i32,
    pub spd: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemCfg {
    pub id: i32,
    pub name: String,
    #[serde(default)]
    pub category: i32,
    #[serde(default)]
    pub value: i32,
    #[serde(default)]
    pub scope: i32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tips: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaCfg {
    pub id: i32,
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub flavor: String,
    pub tips: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawTypeRate {
    pub atk_type: i32,
    pub def_type: i32,
    pub rate: i32,
}

/// Raw JSON structures matching `editor/client/data/static-config.json`.
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RawStaticConfig {
    #[serde(default)]
    pub monsters: Vec<RawStaticMonster>,
    #[serde(default)]
    pub skills: Vec<RawStaticSkill>,
    #[serde(default)]
    pub buffs: Vec<RawStaticBuff>,
    #[serde(default)]
    pub characters: Vec<RawStaticCharacter>,
    #[serde(default)]
    pub items: Vec<RawStaticItem>,
    #[serde(default)]
    pub type_rates: Vec<RawTypeRate>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawStaticMonster {
    pub id: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub numbers_id: i32,
    #[serde(default)]
    pub star_lv: i32,
    #[serde(default)]
    pub evolve_from: i32,
    #[serde(default = "default_one")]
    pub type1: i32,
    #[serde(default)]
    pub type2: i32,
    #[serde(default = "default_60")]
    pub hp: i32,
    #[serde(default = "default_60")]
    pub atk: i32,
    #[serde(default = "default_60")]
    pub def: i32,
    #[serde(default = "default_60")]
    pub spk: i32,
    #[serde(default = "default_60")]
    pub spf: i32,
    #[serde(default = "default_60")]
    pub spd: i32,
    #[serde(default = "default_50")]
    pub height: i32,
    #[serde(default = "default_50")]
    pub weight: i32,
    #[serde(default)]
    pub move_ids: Vec<i32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawStaticSkill {
    pub id: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_one")]
    pub category: i32,
    #[serde(default = "default_one")]
    pub type1: i32,
    #[serde(default)]
    pub power: i32,
    #[serde(default)]
    pub anger: i32,
    #[serde(default = "default_one")]
    pub combo: i32,
    #[serde(default = "default_100")]
    pub accuracy: i32,
    #[serde(default = "default_5")]
    pub critical: i32,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawStaticBuff {
    pub id: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub elapse: i32,
    #[serde(default)]
    pub default_round: i32,
    #[serde(default)]
    pub max_count: i32,
    #[serde(default)]
    pub max_point: i32,
    #[serde(default)]
    pub round_merge: Option<String>,
    #[serde(default)]
    pub count_merge: Option<String>,
    #[serde(default)]
    pub point_merge: Option<String>,
    #[serde(default)]
    pub value_merge: Option<String>,
    #[serde(default)]
    pub polarity: Option<i32>,
    #[serde(default)]
    pub dispellable: Option<i32>,
    #[serde(default)]
    pub copyable: Option<i32>,
    #[serde(default)]
    pub shield: Option<i32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawStaticCharacter {
    pub id: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_100")]
    pub hp: i32,
    #[serde(default = "default_100")]
    pub atk: i32,
    #[serde(default = "default_100")]
    pub def: i32,
    #[serde(default = "default_100")]
    pub spk: i32,
    #[serde(default = "default_100")]
    pub spf: i32,
    #[serde(default = "default_100")]
    pub spd: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawStaticItem {
    pub id: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub category: i32,
    #[serde(default)]
    pub value: i32,
    #[serde(default)]
    pub scope: i32,
}

fn default_one() -> i32 {
    1
}
fn default_5() -> i32 {
    5
}
fn default_50() -> i32 {
    50
}
fn default_60() -> i32 {
    60
}
fn default_100() -> i32 {
    100
}

pub fn norm_merge(raw: Option<&str>, fallback: &str) -> String {
    match raw {
        Some("set") => "set".to_string(),
        Some("add") => "add".to_string(),
        Some("nlt") => "nlt".to_string(),
        _ => fallback.to_string(),
    }
}

/// Raw JSON structures matching `editor/client/data/demo.json`.
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RawDemoData {
    #[serde(default)]
    pub monsters: Vec<RawDemoMonster>,
    #[serde(default)]
    pub extended_functions: Vec<RawExtFn>,
    #[serde(default)]
    pub skill_effects: Vec<RawEffectDef>,
    #[serde(default)]
    pub buff_effects: Vec<RawEffectDef>,
    #[serde(default)]
    pub emblem_effects: Vec<RawEffectDef>,
    #[serde(default)]
    pub feature_effects: Vec<RawEffectDef>,
    #[serde(default)]
    pub transform_effects: Vec<RawEffectDef>,
    #[serde(default)]
    pub weather_effects: Vec<RawEffectDef>,
    #[serde(default)]
    pub item_effects: Vec<RawEffectDef>,
    #[serde(default)]
    pub skills: Vec<RawEntityObj>,
    #[serde(default)]
    pub buffs: Vec<RawEntityObj>,
    #[serde(default)]
    pub emblems: Vec<RawEntityObj>,
    #[serde(default)]
    pub features: Vec<RawEntityObj>,
    #[serde(default)]
    pub transforms: Vec<RawEntityObj>,
    #[serde(default)]
    pub items: Vec<RawEntityObj>,
    #[serde(default)]
    pub weathers: Vec<RawEntityObj>,
    #[serde(default)]
    pub system_effects: Vec<RawEntityObj>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawJsonlEffectRow {
    collection: String,
    #[serde(flatten)]
    def: RawEffectDef,
}

fn read_jsonl_file<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {}", path.display(), e))?;
    let mut out = Vec::new();
    for (idx, line) in text.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let item: T = serde_json::from_str(trimmed)
            .map_err(|e| format!("Failed to parse {} line {}: {}", path.display(), idx + 1, e))?;
        out.push(item);
    }
    Ok(out)
}

impl RawDemoData {
    pub fn load_from_workspace_dir(ws_dir: &Path) -> Result<Self, String> {
        let meta_path = ws_dir.join("meta.json");
        let meta_text = std::fs::read_to_string(&meta_path)
            .map_err(|e| format!("Failed to read {}: {}", meta_path.display(), e))?;
        let mut demo: RawDemoData = serde_json::from_str(&meta_text)
            .map_err(|e| format!("Failed to parse {}: {}", meta_path.display(), e))?;
        for row in read_jsonl_file::<RawJsonlEffectRow>(&ws_dir.join("effects.jsonl"))? {
            match row.collection.as_str() {
                "skillEffects" => demo.skill_effects.push(row.def),
                "buffEffects" => demo.buff_effects.push(row.def),
                "emblemEffects" => demo.emblem_effects.push(row.def),
                "featureEffects" => demo.feature_effects.push(row.def),
                "transformEffects" => demo.transform_effects.push(row.def),
                "weatherEffects" => demo.weather_effects.push(row.def),
                "itemEffects" => demo.item_effects.push(row.def),
                _ => {}
            }
        }
        demo.skills = read_jsonl_file(&ws_dir.join("skills.jsonl"))?;
        demo.buffs = read_jsonl_file(&ws_dir.join("buffs.jsonl"))?;
        demo.emblems = read_jsonl_file(&ws_dir.join("emblems.jsonl"))?;
        demo.features = read_jsonl_file(&ws_dir.join("features.jsonl"))?;
        demo.transforms = read_jsonl_file(&ws_dir.join("transforms.jsonl"))?;
        demo.items = read_jsonl_file(&ws_dir.join("items.jsonl"))?;
        demo.monsters = read_jsonl_file(&ws_dir.join("monsters.jsonl"))?;
        Ok(demo)
    }

    pub fn load_from_data_dir(data_dir: &Path) -> Result<Self, String> {
        let ws_dir = data_dir.join("workspace");
        if ws_dir.join("meta.json").exists() {
            return Self::load_from_workspace_dir(&ws_dir);
        }
        let legacy = data_dir.join("demo.json");
        let text = std::fs::read_to_string(&legacy)
            .map_err(|e| format!("Failed to read {}: {}", legacy.display(), e))?;
        serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse {}: {}", legacy.display(), e))
    }
}

impl RawStaticConfig {
    pub fn load_from_static_dir(sc_dir: &Path) -> Result<Self, String> {
        let meta_path = sc_dir.join("meta.json");
        let meta_text = std::fs::read_to_string(&meta_path)
            .map_err(|e| format!("Failed to read {}: {}", meta_path.display(), e))?;
        let mut sc: RawStaticConfig = serde_json::from_str(&meta_text)
            .map_err(|e| format!("Failed to parse {}: {}", meta_path.display(), e))?;
        sc.monsters = read_jsonl_file(&sc_dir.join("monsters.jsonl"))?;
        sc.skills = read_jsonl_file(&sc_dir.join("skills.jsonl"))?;
        sc.buffs = read_jsonl_file(&sc_dir.join("buffs.jsonl"))?;
        Ok(sc)
    }

    pub fn load_from_data_dir(data_dir: &Path) -> Result<Self, String> {
        let sc_dir = data_dir.join("static-config");
        if sc_dir.join("meta.json").exists() {
            return Self::load_from_static_dir(&sc_dir);
        }
        let legacy = data_dir.join("static-config.json");
        let text = std::fs::read_to_string(&legacy)
            .map_err(|e| format!("Failed to read {}: {}", legacy.display(), e))?;
        serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse {}: {}", legacy.display(), e))
    }
}

pub fn load_demo_value_from_data_dir(data_dir: &Path) -> Result<serde_json::Value, String> {
    let ws_dir = data_dir.join("workspace");
    if !ws_dir.join("meta.json").exists() {
        let legacy = data_dir.join("demo.json");
        let text = std::fs::read_to_string(&legacy)
            .map_err(|e| format!("Failed to read {}: {}", legacy.display(), e))?;
        return serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse {}: {}", legacy.display(), e));
    }
    let meta_text = std::fs::read_to_string(ws_dir.join("meta.json"))
        .map_err(|e| format!("Failed to read workspace/meta.json: {}", e))?;
    let mut obj: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&meta_text)
        .map_err(|e| format!("Failed to parse workspace/meta.json: {}", e))?;
    let mut eff_cols: HashMap<String, Vec<serde_json::Value>> = HashMap::new();
    for col in [
        "skillEffects",
        "buffEffects",
        "emblemEffects",
        "featureEffects",
        "transformEffects",
        "weatherEffects",
        "itemEffects",
    ] {
        eff_cols.insert(col.to_string(), Vec::new());
    }
    for mut row in read_jsonl_file::<serde_json::Map<String, serde_json::Value>>(&ws_dir.join("effects.jsonl"))? {
        if let Some(serde_json::Value::String(col)) = row.remove("collection") {
            if let Some(vec) = eff_cols.get_mut(&col) {
                vec.push(serde_json::Value::Object(row));
            }
        }
    }
    for (col, vec) in eff_cols {
        obj.insert(col, serde_json::Value::Array(vec));
    }
    for (field, file) in [
        ("skills", "skills.jsonl"),
        ("buffs", "buffs.jsonl"),
        ("emblems", "emblems.jsonl"),
        ("features", "features.jsonl"),
        ("transforms", "transforms.jsonl"),
        ("items", "items.jsonl"),
        ("monsters", "monsters.jsonl"),
    ] {
        let rows = read_jsonl_file::<serde_json::Value>(&ws_dir.join(file))?;
        obj.insert(field.to_string(), serde_json::Value::Array(rows));
    }
    Ok(serde_json::Value::Object(obj))
}

pub fn load_static_value_from_data_dir(data_dir: &Path) -> Result<serde_json::Value, String> {
    let sc_dir = data_dir.join("static-config");
    if !sc_dir.join("meta.json").exists() {
        let legacy = data_dir.join("static-config.json");
        let text = std::fs::read_to_string(&legacy)
            .map_err(|e| format!("Failed to read {}: {}", legacy.display(), e))?;
        return serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse {}: {}", legacy.display(), e));
    }
    let meta_text = std::fs::read_to_string(sc_dir.join("meta.json"))
        .map_err(|e| format!("Failed to read static-config/meta.json: {}", e))?;
    let mut obj: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&meta_text)
        .map_err(|e| format!("Failed to parse static-config/meta.json: {}", e))?;
    for (field, file) in [
        ("monsters", "monsters.jsonl"),
        ("skills", "skills.jsonl"),
        ("buffs", "buffs.jsonl"),
    ] {
        let rows = read_jsonl_file::<serde_json::Value>(&sc_dir.join(file))?;
        obj.insert(field.to_string(), serde_json::Value::Array(rows));
    }
    Ok(serde_json::Value::Object(obj))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawDemoMonster {
    pub id: i32,
    #[serde(default)]
    pub def_name: String,
    #[serde(default)]
    pub numbers_id: i32,
    #[serde(default)]
    pub move_ids: Vec<i32>,
    #[serde(default)]
    pub feature_id: i32,
    #[serde(default)]
    pub transform_id: i32,
    #[serde(default)]
    pub emblem_id: i32,
    #[serde(default)]
    pub emblem2_id: i32,
    #[serde(default)]
    pub features: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawExtFn {
    pub key: String,
    #[serde(default)]
    pub params: Vec<RawParamDef>,
    #[serde(default)]
    pub implementation: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawParamDef {
    pub key: String,
    #[serde(default)]
    pub default_value: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawGateDef {
    #[serde(default)]
    pub lazy: String,
    #[serde(default)]
    pub preview: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawEffectDef {
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub timing: Option<String>,
    #[serde(default)]
    pub gate: Option<RawGateDef>,
    #[serde(default)]
    pub params: Vec<RawParamDef>,
    #[serde(default)]
    pub blocks: Vec<RawEffectBlock>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawEffectBlock {
    #[serde(default)]
    pub hook: Option<String>,
    #[serde(default)]
    pub hook_code: Option<String>,
    #[serde(default)]
    pub args: Option<HashMap<String, serde_json::Value>>,
    #[serde(default)]
    pub hook_args: Option<HashMap<String, serde_json::Value>>,
    #[serde(default)]
    pub code: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawEntityObj {
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub flavor: String,
    #[serde(default)]
    pub tips: String,
    #[serde(default)]
    pub effects: Vec<RawEffectRef>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawEffectRef {
    #[serde(default)]
    pub effect: Option<String>,
    #[serde(default)]
    pub args: Option<HashMap<String, serde_json::Value>>,
    #[serde(default)]
    pub then: Vec<RawEffectRef>,
    #[serde(default, rename = "else")]
    pub else_branch: Vec<RawEffectRef>,
    #[serde(default)]
    pub hook: Option<String>,
    #[serde(default)]
    pub hook_code: Option<String>,
    #[serde(default)]
    pub hook_args: Option<HashMap<String, serde_json::Value>>,
    #[serde(default)]
    pub code: Option<String>,
}

pub fn parse_entity_id(key: &str) -> i32 {
    let digits: String = key
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    digits.parse().unwrap_or(0)
}

/// Immutable DSL static configuration store (`Send + Sync`), with optional `ConfigFallback`.
#[derive(Debug)]
pub struct DslConfigStore {
    pub monsters_by_id: HashMap<i32, MonsterCfg>,
    pub skills_by_id: HashMap<i32, SkillCfg>,
    pub buffs_by_id: HashMap<i32, BuffCfg>,
    pub characters_by_id: HashMap<i32, CharacterCfg>,
    pub items_by_id: HashMap<i32, ItemCfg>,
    pub emblems_by_id: HashMap<i32, MetaCfg>,
    pub features_by_id: HashMap<i32, MetaCfg>,
    pub transforms_by_id: HashMap<i32, MetaCfg>,
    pub weathers_by_id: HashMap<i32, MetaCfg>,
    pub systems_by_id: HashMap<i32, MetaCfg>,
    pub type_rates: HashMap<(i32, i32), i32>,

    pub monsters: Vec<MonsterCfg>,
    pub skills: Vec<SkillCfg>,
    pub buffs: Vec<BuffCfg>,
    pub characters: Vec<CharacterCfg>,
    pub items: Vec<ItemCfg>,
    pub emblems: Vec<MetaCfg>,
    pub features: Vec<MetaCfg>,
    pub transforms: Vec<MetaCfg>,
    pub weathers: Vec<MetaCfg>,
    pub type_rates_list: Vec<RawTypeRate>,
}

impl DslConfigStore {
    pub fn from_raw(demo: &RawDemoData, sc: &RawStaticConfig) -> Self {
        let demo_monsters: HashMap<i32, &RawDemoMonster> =
            demo.monsters.iter().map(|m| (m.id, m)).collect();
        let mut monsters_by_id = HashMap::new();
        for m in &sc.monsters {
            let dm = demo_monsters.get(&m.id);
            let move_ids = if !m.move_ids.is_empty() {
                m.move_ids.clone()
            } else {
                dm.map(|d| d.move_ids.clone()).unwrap_or_default()
            };
            let name = if !m.name.is_empty() {
                m.name.clone()
            } else {
                dm.map(|d| d.def_name.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("精灵{}", m.id))
            };
            let evolve_from = if m.evolve_from > 0 && m.evolve_from < m.id {
                m.evolve_from
            } else {
                0
            };
            let numbers_id = if m.numbers_id > 0 {
                m.numbers_id
            } else {
                dm.map(|d| d.numbers_id).unwrap_or(0)
            };
            monsters_by_id.insert(
                m.id,
                MonsterCfg {
                    id: m.id,
                    name,
                    numbers_id,
                    star_lv: m.star_lv,
                    evolve_from,
                    type1: m.type1,
                    type2: m.type2,
                    hp: m.hp,
                    atk: m.atk,
                    def: m.def,
                    spk: m.spk,
                    spf: m.spf,
                    spd: m.spd,
                    height: m.height,
                    weight: m.weight,
                    move_ids,
                    feature_id: dm.map(|d| d.feature_id).unwrap_or(0),
                    transform_id: dm.map(|d| d.transform_id).unwrap_or(0),
                    emblem_id: dm.map(|d| d.emblem_id).unwrap_or(0),
                    emblem2_id: dm.map(|d| d.emblem2_id).unwrap_or(0),
                    feature_tips: dm.map(|d| d.features.clone()).unwrap_or_default(),
                },
            );
        }

        let demo_skills: HashMap<i32, &RawEntityObj> = demo
            .skills
            .iter()
            .map(|s| (parse_entity_id(&s.key), s))
            .collect();
        let mut skills_by_id = HashMap::new();
        for s in &sc.skills {
            let ds = demo_skills.get(&s.id);
            let name = if !s.name.is_empty() {
                s.name.clone()
            } else {
                ds.map(|d| d.name.clone())
                    .filter(|v| !v.is_empty())
                    .unwrap_or_else(|| format!("技能{}", s.id))
            };
            let flavor = ds.map(|d| d.flavor.clone()).unwrap_or_default();
            let tips = ds.map(|d| d.tips.clone()).unwrap_or_default();
            skills_by_id.insert(
                s.id,
                SkillCfg {
                    id: s.id,
                    key: format!("skill:{}", s.id),
                    name,
                    flavor,
                    tips,
                    category: s.category,
                    type1: s.type1,
                    power: s.power,
                    anger: s.anger,
                    combo: s.combo,
                    accuracy: s.accuracy,
                    critical: s.critical,
                    priority: s.priority,
                    tags: s.tags.clone(),
                },
            );
        }
        for (id, ds) in &demo_skills {
            skills_by_id.entry(*id).or_insert_with(|| SkillCfg {
                id: *id,
                key: ds.key.clone(),
                name: if ds.name.is_empty() {
                    format!("技能{}", id)
                } else {
                    ds.name.clone()
                },
                flavor: ds.flavor.clone(),
                tips: ds.tips.clone(),
                category: 1,
                type1: 1,
                power: 50,
                anger: 15,
                combo: 1,
                accuracy: 100,
                critical: 5,
                priority: 0,
                tags: Vec::new(),
            });
        }

        let demo_buffs: HashMap<i32, &RawEntityObj> = demo
            .buffs
            .iter()
            .map(|b| (parse_entity_id(&b.key), b))
            .collect();
        let mut buffs_by_id = HashMap::new();
        for b in &sc.buffs {
            let db = demo_buffs.get(&b.id);
            let name = if !b.name.is_empty() {
                b.name.clone()
            } else {
                db.map(|d| d.name.clone())
                    .filter(|v| !v.is_empty())
                    .unwrap_or_else(|| format!("印记{}", b.id))
            };
            let key = db
                .map(|d| d.key.clone())
                .filter(|k| !k.is_empty())
                .unwrap_or_else(|| format!("buff:{:05}", b.id));
            let flavor = db.map(|d| d.flavor.clone()).unwrap_or_default();
            let tips = db.map(|d| d.tips.clone()).unwrap_or_default();
            buffs_by_id.insert(
                b.id,
                BuffCfg {
                    id: b.id,
                    key,
                    name,
                    flavor,
                    tips,
                    elapse: b.elapse,
                    default_round: b.default_round,
                    max_count: b.max_count,
                    max_point: b.max_point,
                    round_merge: norm_merge(b.round_merge.as_deref(), "set"),
                    count_merge: norm_merge(b.count_merge.as_deref(), "add"),
                    point_merge: norm_merge(b.point_merge.as_deref(), "add"),
                    value_merge: norm_merge(b.value_merge.as_deref(), "set"),
                    polarity: b.polarity,
                    dispellable: b.dispellable,
                    copyable: b.copyable,
                    shield: b.shield,
                },
            );
        }
        for (id, db) in &demo_buffs {
            buffs_by_id.entry(*id).or_insert_with(|| BuffCfg {
                id: *id,
                key: db.key.clone(),
                name: if db.name.is_empty() {
                    format!("印记{}", id)
                } else {
                    db.name.clone()
                },
                flavor: db.flavor.clone(),
                tips: db.tips.clone(),
                elapse: 1,
                default_round: 3,
                max_count: 0,
                max_point: 0,
                round_merge: "set".to_string(),
                count_merge: "add".to_string(),
                point_merge: "add".to_string(),
                value_merge: "set".to_string(),
                polarity: None,
                dispellable: None,
                copyable: None,
                shield: None,
            });
        }

        let mut characters_by_id = HashMap::new();
        for c in &sc.characters {
            characters_by_id.insert(
                c.id,
                CharacterCfg {
                    id: c.id,
                    name: if c.name.is_empty() {
                        format!("性格{}", c.id)
                    } else {
                        c.name.clone()
                    },
                    hp: c.hp,
                    atk: c.atk,
                    def: c.def,
                    spk: c.spk,
                    spf: c.spf,
                    spd: c.spd,
                },
            );
        }

        let mut demo_item_by_id: HashMap<i32, &RawEntityObj> = HashMap::new();
        for di in &demo.items {
            demo_item_by_id.insert(parse_entity_id(&di.key), di);
        }
        let mut items_by_id = HashMap::new();
        for it in &sc.items {
            let di = demo_item_by_id.get(&it.id).copied();
            items_by_id.insert(
                it.id,
                ItemCfg {
                    id: it.id,
                    name: if !it.name.is_empty() {
                        it.name.clone()
                    } else if let Some(d) = di.filter(|d| !d.name.is_empty()) {
                        d.name.clone()
                    } else {
                        format!("道具{}", it.id)
                    },
                    category: it.category,
                    value: it.value,
                    scope: it.scope,
                    tips: di.map(|d| d.tips.clone()).unwrap_or_default(),
                },
            );
        }
        for (id, di) in &demo_item_by_id {
            items_by_id.entry(*id).or_insert_with(|| ItemCfg {
                id: *id,
                name: if di.name.is_empty() {
                    format!("道具{}", id)
                } else {
                    di.name.clone()
                },
                category: 0,
                value: 0,
                scope: 0,
                tips: di.tips.clone(),
            });
        }

        let emblems_by_id: HashMap<i32, MetaCfg> = demo
            .emblems
            .iter()
            .map(|e| {
                let id = parse_entity_id(&e.key);
                (
                    id,
                    MetaCfg {
                        id,
                        key: e.key.clone(),
                        name: if e.name.is_empty() {
                            format!("纹章{}", id)
                        } else {
                            e.name.clone()
                        },
                        flavor: e.flavor.clone(),
                        tips: e.tips.clone(),
                    },
                )
            })
            .collect();
        let features_by_id: HashMap<i32, MetaCfg> = demo
            .features
            .iter()
            .map(|f| {
                let id = parse_entity_id(&f.key);
                (
                    id,
                    MetaCfg {
                        id,
                        key: f.key.clone(),
                        name: if f.name.is_empty() {
                            format!("特性{}", id)
                        } else {
                            f.name.clone()
                        },
                        flavor: f.flavor.clone(),
                        tips: f.tips.clone(),
                    },
                )
            })
            .collect();
        let transforms_by_id: HashMap<i32, MetaCfg> = demo
            .transforms
            .iter()
            .map(|t| {
                let id = parse_entity_id(&t.key);
                (
                    id,
                    MetaCfg {
                        id,
                        key: t.key.clone(),
                        name: if t.name.is_empty() {
                            format!("变身{}", id)
                        } else {
                            t.name.clone()
                        },
                        flavor: t.flavor.clone(),
                        tips: t.tips.clone(),
                    },
                )
            })
            .collect();
        let weathers_by_id: HashMap<i32, MetaCfg> = demo
            .weathers
            .iter()
            .map(|w| {
                let id = parse_entity_id(&w.key);
                (
                    id,
                    MetaCfg {
                        id,
                        key: w.key.clone(),
                        name: if w.name.is_empty() {
                            format!("天气{}", id)
                        } else {
                            w.name.clone()
                        },
                        flavor: w.flavor.clone(),
                        tips: w.tips.clone(),
                    },
                )
            })
            .collect();
        let systems_by_id: HashMap<i32, MetaCfg> = demo
            .system_effects
            .iter()
            .map(|s| {
                let id = parse_entity_id(&s.key);
                (
                    id,
                    MetaCfg {
                        id,
                        key: s.key.clone(),
                        name: if s.name.is_empty() {
                            format!("系统{}", id)
                        } else {
                            s.name.clone()
                        },
                        flavor: s.flavor.clone(),
                        tips: s.tips.clone(),
                    },
                )
            })
            .collect();

        let mut type_rates = HashMap::new();
        for r in &sc.type_rates {
            type_rates.insert((r.atk_type, r.def_type), r.rate);
        }

        let mut monsters: Vec<_> = monsters_by_id.values().cloned().collect();
        monsters.sort_by_key(|x| x.id);
        let mut skills: Vec<_> = skills_by_id.values().cloned().collect();
        skills.sort_by_key(|x| x.id);
        let mut buffs: Vec<_> = buffs_by_id.values().cloned().collect();
        buffs.sort_by_key(|x| x.id);
        let mut characters: Vec<_> = characters_by_id.values().cloned().collect();
        characters.sort_by_key(|x| x.id);
        let mut items: Vec<_> = items_by_id.values().cloned().collect();
        items.sort_by_key(|x| x.id);
        let mut emblems: Vec<_> = emblems_by_id.values().cloned().collect();
        emblems.sort_by_key(|x| x.id);
        let mut features: Vec<_> = features_by_id.values().cloned().collect();
        features.sort_by_key(|x| x.id);
        let mut transforms: Vec<_> = transforms_by_id.values().cloned().collect();
        transforms.sort_by_key(|x| x.id);
        let mut weathers: Vec<_> = weathers_by_id.values().cloned().collect();
        weathers.sort_by_key(|x| x.id);

        Self {
            monsters_by_id,
            skills_by_id,
            buffs_by_id,
            characters_by_id,
            items_by_id,
            emblems_by_id,
            features_by_id,
            transforms_by_id,
            weathers_by_id,
            systems_by_id,
            type_rates,
            monsters,
            skills,
            buffs,
            characters,
            items,
            emblems,
            features,
            transforms,
            weathers,
            type_rates_list: sc.type_rates.clone(),
        }
    }

    pub fn from_json_strs(demo_json: &str, static_json: &str) -> Result<(RawDemoData, Self), String> {
        let demo: RawDemoData = serde_json::from_str(demo_json)
            .map_err(|e| format!("Failed to parse demo.json: {}", e))?;
        let sc: RawStaticConfig = serde_json::from_str(static_json)
            .map_err(|e| format!("Failed to parse static-config.json: {}", e))?;
        let store = Self::from_raw(&demo, &sc);
        Ok((demo, store))
    }

    pub fn load_dir(data_dir: &Path) -> Result<(RawDemoData, Self), String> {
        let demo = RawDemoData::load_from_data_dir(data_dir)?;
        let sc = RawStaticConfig::load_from_data_dir(data_dir)?;
        let store = Self::from_raw(&demo, &sc);
        Ok((demo, store))
    }

    pub fn load_files(demo_path: &Path, static_path: &Path) -> Result<(RawDemoData, Self), String> {
        let demo = if demo_path.is_dir() {
            RawDemoData::load_from_workspace_dir(demo_path)?
        } else if demo_path.exists() {
            let demo_text = std::fs::read_to_string(demo_path)
                .map_err(|e| format!("Failed to read {}: {}", demo_path.display(), e))?;
            serde_json::from_str(&demo_text)
                .map_err(|e| format!("Failed to parse {}: {}", demo_path.display(), e))?
        } else if let Some(parent) = demo_path.parent() {
            RawDemoData::load_from_data_dir(parent)?
        } else {
            return Err(format!("Failed to find workspace data at {}", demo_path.display()));
        };

        let sc = if static_path.is_dir() {
            RawStaticConfig::load_from_static_dir(static_path)?
        } else if static_path.exists() {
            let static_text = std::fs::read_to_string(static_path)
                .map_err(|e| format!("Failed to read {}: {}", static_path.display(), e))?;
            serde_json::from_str(&static_text)
                .map_err(|e| format!("Failed to parse {}: {}", static_path.display(), e))?
        } else if let Some(parent) = static_path.parent() {
            RawStaticConfig::load_from_data_dir(parent)?
        } else {
            return Err(format!("Failed to find static-config data at {}", static_path.display()));
        };

        let store = Self::from_raw(&demo, &sc);
        Ok((demo, store))
    }

    /// Evolution chain from current monster back through anterior forms (`evolve_from`).
    pub fn get_evolution_chain(&self, monster_id: i32) -> Vec<MonsterCfg> {
        let mut chain = Vec::new();
        let mut visited = HashSet::new();
        let mut cur_id = monster_id;
        while cur_id > 0 && visited.insert(cur_id) {
            let Some(m) = self.monsters_by_id.get(&cur_id) else {
                break;
            };
            chain.push(m.clone());
            let next_id = m.evolve_from;
            if next_id <= 0 || next_id >= cur_id {
                break;
            }
            cur_id = next_id;
        }
        chain
    }

    /// Ordered `(skill_id, origin_monster_id)` list across evolution chain (current form first).
    pub fn get_learnable_skill_origins(&self, monster_id: i32) -> Vec<(i32, i32)> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for m in self.get_evolution_chain(monster_id) {
            for &sid in &m.move_ids {
                if sid > 0 && seen.insert(sid) {
                    out.push((sid, m.id));
                }
            }
        }
        out
    }

    pub fn get_learnable_skill_ids(&self, monster_id: i32) -> Vec<i32> {
        self.get_learnable_skill_origins(monster_id)
            .into_iter()
            .map(|(sid, _)| sid)
            .collect()
    }

    pub fn monster(&self, id: i32, fallback: Option<&dyn ConfigFallback>) -> MonsterCfg {
        if let Some(m) = self.monsters_by_id.get(&id) {
            return m.clone();
        }
        if let Some(fb) = fallback {
            if let Some(m) = fb.monster(id) {
                return m;
            }
        }
        MonsterCfg {
            id,
            name: format!("精灵{}", id),
            numbers_id: 0,
            star_lv: 0,
            evolve_from: 0,
            type1: 1,
            type2: 0,
            hp: 60,
            atk: 60,
            def: 60,
            spk: 60,
            spf: 60,
            spd: 60,
            height: 50,
            weight: 50,
            move_ids: vec![],
            feature_id: 0,
            transform_id: 0,
            emblem_id: 0,
            emblem2_id: 0,
            feature_tips: String::new(),
        }
    }

    pub fn skill(&self, id: i32, fallback: Option<&dyn ConfigFallback>) -> SkillCfg {
        if let Some(s) = self.skills_by_id.get(&id) {
            return s.clone();
        }
        if let Some(fb) = fallback {
            if let Some(s) = fb.skill(id) {
                return s;
            }
        }
        SkillCfg {
            id,
            key: format!("skill:{}", id),
            name: format!("技能{}", id),
            flavor: String::new(),
            tips: String::new(),
            category: 1,
            type1: 1,
            power: 0,
            anger: 0,
            combo: 1,
            accuracy: 100,
            critical: 5,
            priority: 0,
            tags: Vec::new(),
        }
    }

    pub fn buff(&self, id: i32, fallback: Option<&dyn ConfigFallback>) -> BuffCfg {
        if let Some(b) = self.buffs_by_id.get(&id) {
            return b.clone();
        }
        if let Some(fb) = fallback {
            if let Some(b) = fb.buff(id) {
                return b;
            }
        }
        BuffCfg {
            id,
            key: format!("buff:{:05}", id),
            name: format!("印记{}", id),
            flavor: String::new(),
            tips: String::new(),
            elapse: 0,
            default_round: 1,
            max_count: 0,
            max_point: 0,
            round_merge: "set".to_string(),
            count_merge: "add".to_string(),
            point_merge: "add".to_string(),
            value_merge: "set".to_string(),
            polarity: None,
            dispellable: None,
            copyable: None,
            shield: None,
        }
    }

    pub fn character(&self, id: i32, fallback: Option<&dyn ConfigFallback>) -> CharacterCfg {
        if let Some(c) = self.characters_by_id.get(&id) {
            return c.clone();
        }
        if let Some(fb) = fallback {
            if let Some(c) = fb.character(id) {
                return c;
            }
        }
        CharacterCfg {
            id,
            name: String::new(),
            hp: 100,
            atk: 100,
            def: 100,
            spk: 100,
            spf: 100,
            spd: 100,
        }
    }

    pub fn item(&self, id: i32) -> ItemCfg {
        if let Some(it) = self.items_by_id.get(&id) {
            return it.clone();
        }
        ItemCfg {
            id,
            name: String::new(),
            category: 0,
            value: 0,
            scope: 0,
            tips: String::new(),
        }
    }

    pub fn type_rate(
        &self,
        atk_type: i32,
        def_type: i32,
        fallback: Option<&dyn ConfigFallback>,
    ) -> i32 {
        if let Some(&r) = self.type_rates.get(&(atk_type, def_type)) {
            return r;
        }
        if let Some(fb) = fallback {
            if let Some(r) = fb.type_rate(atk_type, def_type) {
                return r;
            }
        }
        100
    }

    pub fn source_name(
        &self,
        kind: SourceKind,
        id: i32,
        fallback: Option<&dyn ConfigFallback>,
    ) -> String {
        match kind {
            SourceKind::Skill => self.skill(id, fallback).name,
            SourceKind::Buff => self.buff(id, fallback).name,
            SourceKind::Emblem => self
                .emblems_by_id
                .get(&id)
                .map(|x| x.name.clone())
                .unwrap_or_else(|| format!("纹章{}", id)),
            SourceKind::Feature => self
                .features_by_id
                .get(&id)
                .map(|x| x.name.clone())
                .unwrap_or_else(|| format!("特性{}", id)),
            SourceKind::Transform => self
                .transforms_by_id
                .get(&id)
                .map(|x| x.name.clone())
                .unwrap_or_else(|| format!("变身{}", id)),
            SourceKind::Item => self
                .items_by_id
                .get(&id)
                .map(|x| x.name.clone())
                .unwrap_or_else(|| format!("道具{}", id)),
            SourceKind::Weather => self
                .weathers_by_id
                .get(&id)
                .map(|x| x.name.clone())
                .unwrap_or_else(|| format!("天气{}", id)),
            SourceKind::System => self
                .systems_by_id
                .get(&id)
                .map(|x| x.name.clone())
                .unwrap_or_else(|| format!("系统{}", id)),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SourceKind {
    Skill,
    Buff,
    Emblem,
    Feature,
    Transform,
    Item,
    Weather,
    System,
}

impl SourceKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            SourceKind::Skill => "skill",
            SourceKind::Buff => "buff",
            SourceKind::Emblem => "emblem",
            SourceKind::Feature => "feature",
            SourceKind::Transform => "transform",
            SourceKind::Item => "item",
            SourceKind::Weather => "weather",
            SourceKind::System => "system",
        }
    }

    pub fn cn_label(&self) -> &'static str {
        match self {
            SourceKind::Skill => "技能",
            SourceKind::Buff => "印记",
            SourceKind::Emblem => "纹章",
            SourceKind::Feature => "特性",
            SourceKind::Transform => "变身",
            SourceKind::Item => "道具",
            SourceKind::Weather => "天气",
            SourceKind::System => "系统",
        }
    }
}
