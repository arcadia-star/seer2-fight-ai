use crate::compiler::CompiledWorkspace;
use crate::config::{CharacterCfg, ConfigFallback, DslConfigStore, SourceKind};
use crate::engine::{BattleEngine, PetSetupSpec};
use crate::model::{
    ActiveSkillAction, ActionContextData, AttachBuffOpts, AttrModifierRecord, AttrOp, BattleAction,
    BattlePhase, DamageItem, GatePreviewResult, ItemInst, LogEntry, NumVal, PetState, StatBlock,
    TurnRecord, Value, format_modifier_value, format_predicted_modifier_value, make_source_label,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialStatBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hp: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atk: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub def: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spk: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spf: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spd: Option<i32>,
}

impl PartialStatBlock {
    pub fn to_stat_block(&self, default_val: i32) -> StatBlock {
        StatBlock {
            hp: self.hp.unwrap_or(default_val),
            atk: self.atk.unwrap_or(default_val),
            def: self.def.unwrap_or(default_val),
            spk: self.spk.unwrap_or(default_val),
            spf: self.spf.unwrap_or(default_val),
            spd: self.spd.unwrap_or(default_val),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemSetupInput {
    pub id: i32,
    #[serde(default = "default_item_count")]
    pub count: i32,
}

fn default_item_count() -> i32 {
    1
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSetupInput {
    pub monster_id: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sex: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hp: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mhp: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iv: Option<PartialStatBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ev: Option<PartialStatBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_ids: Option<Vec<i32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub normal_skill_ids: Option<Vec<i32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ultimate_skill_id: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feature_id: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transform_id: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emblems: Option<Vec<i32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<ItemSetupInput>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_atk: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_def: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_spk: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_spf: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_spd: Option<i32>,
}

impl PetSetupInput {
    pub fn to_spec(&self) -> PetSetupSpec {
        let skill_ids = if self.normal_skill_ids.is_some() || self.ultimate_skill_id.is_some() {
            let mut seen = HashSet::new();
            let mut list: Vec<i32> = self
                .normal_skill_ids
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .copied()
                .filter(|&sid| sid > 0)
                .take(4)
                .filter(|&sid| seen.insert(sid))
                .collect();
            if let Some(ult) = self.ultimate_skill_id {
                if ult > 0 && seen.insert(ult) {
                    list.push(ult);
                }
            }
            list
        } else if let Some(sids) = &self.skill_ids {
            let mut seen = HashSet::new();
            sids.iter()
                .copied()
                .filter(|&sid| sid > 0 && seen.insert(sid))
                .take(5)
                .collect()
        } else {
            vec![]
        };

        PetSetupSpec {
            monster_id: self.monster_id,
            name: self.name.clone(),
            level: self.level.unwrap_or(100),
            character: self.character.unwrap_or(25),
            height: self.height.unwrap_or(0),
            weight: self.weight.unwrap_or(0),
            sex: self.sex.unwrap_or(2),
            hp: self.hp.unwrap_or(0),
            mhp: self.mhp.unwrap_or(0),
            iv: self
                .iv
                .as_ref()
                .map(|b| b.to_stat_block(120))
                .unwrap_or_else(|| StatBlock::filled(120)),
            ev: self
                .ev
                .as_ref()
                .map(|b| b.to_stat_block(0))
                .unwrap_or_else(|| StatBlock::filled(0)),
            skill_ids,
            feature_id: self.feature_id,
            transform_id: self.transform_id,
            emblems: self.emblems.clone(),
            items: self
                .items
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(|it| (it.id, it.count))
                .collect(),
            specific_atk: self.specific_atk,
            specific_def: self.specific_def,
            specific_spk: self.specific_spk,
            specific_spf: self.specific_spf,
            specific_spd: self.specific_spd,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideSetupInput {
    #[serde(default)]
    pub pets: Vec<PetSetupInput>,
    #[serde(default)]
    pub bag_items: Vec<ItemSetupInput>,
}

fn default_seed() -> u32 {
    20260101
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleSetup {
    #[serde(default = "default_seed")]
    pub seed: u32,
    #[serde(default)]
    pub weather_id: i32,
    #[serde(default = "default_true")]
    pub allow_items: bool,
    pub left_team: SideSetupInput,
    pub right_team: SideSetupInput,
    #[serde(default)]
    pub record_timeline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ReplayActionRecord {
    Round {
        #[serde(default)]
        left: BattleAction,
        #[serde(default)]
        right: BattleAction,
    },
    FaintSwitch {
        team: i32,
        #[serde(rename = "toPid")]
        to_pid: i32,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaySnapshot {
    pub file_type: String,
    pub version: u32,
    pub seed: u32,
    #[serde(default)]
    pub weather_id: i32,
    #[serde(default = "default_true")]
    pub allow_items: bool,
    pub left_team: SideSetupInput,
    pub right_team: SideSetupInput,
    #[serde(default)]
    pub actions: Vec<ReplayActionRecord>,
    #[serde(default)]
    pub debug_modified: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimpleMetaView {
    pub id: i32,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub flavor: String,
    pub tips: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagesView {
    pub atk: i32,
    pub def: i32,
    pub spk: i32,
    pub spf: i32,
    pub spd: i32,
    pub hit: i32,
    pub eva: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffViewState {
    pub id: i32,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub flavor: String,
    pub tips: String,
    pub round: i32,
    pub count: i32,
    pub point: i32,
    pub value: i32,
    pub max_count: i32,
    pub max_point: i32,
    pub round_merge: String,
    pub count_merge: String,
    pub point_merge: String,
    pub value_merge: String,
    pub polarity: i32,
    pub dispellable: i32,
    pub copyable: i32,
    pub shield: i32,
    pub elapse: i32,
    pub vars: BTreeMap<String, i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetAttrView {
    pub key: String,
    pub label: String,
    pub suffix: String,
    pub stage: i32,
    pub value: i32,
    pub base: i32,
    pub modifiers: Vec<AttrModifierRecord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillAttrView {
    pub key: String,
    pub label: String,
    pub suffix: String,
    pub value: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_value: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_value: Option<i32>,
    pub base: i32,
    pub has_pending_lazy: bool,
    pub modifiers: Vec<AttrModifierRecord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RatePreviewView {
    pub rate: NumVal,
    pub mode: String,
    pub has_lazy: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttackPreviewView {
    pub min: i32,
    pub max: i32,
    pub crit_min: Option<i32>,
    pub crit_max: Option<i32>,
    pub guaranteed_crit: bool,
    pub can_crit: bool,
    pub type_rate: NumVal,
    pub has_attr_lazy: bool,
    pub has_damage_lazy: bool,
    pub modifiers: Vec<AttrModifierRecord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BonusDamagePreviewView {
    pub channel: String,
    pub label: String,
    pub damage: i32,
    pub min: i32,
    pub max: i32,
    pub has_pending_lazy: bool,
    pub modifiers: Vec<AttrModifierRecord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DamagePreviewView {
    pub hit: RatePreviewView,
    pub crit: Option<RatePreviewView>,
    pub attack: Option<AttackPreviewView>,
    pub bonuses: Vec<BonusDamagePreviewView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillViewState {
    pub id: i32,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub flavor: String,
    pub tips: String,
    pub category: i32,
    pub is_ultimate: bool,
    pub type1: i32,
    pub vars: BTreeMap<String, i32>,
    pub attrs: Option<BTreeMap<String, SkillAttrView>>,
    pub damage_preview: Option<DamagePreviewView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetViewState {
    pub pid: i32,
    pub team: i32,
    pub position: i32,
    pub monster_id: i32,
    pub name: String,
    pub sex: i32,
    pub type1: i32,
    pub type2: i32,
    pub level: i32,
    pub character: CharacterCfg,
    pub alive: i32,
    pub can_switch: bool,
    pub hp: i32,
    pub mhp: i32,
    pub anger: i32,
    pub stages: StagesView,
    pub feature: Option<SimpleMetaView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transform: Option<SimpleMetaView>,
    pub emblems: Vec<SimpleMetaView>,
    pub items: Vec<ItemInst>,
    pub buffs: Vec<BuffViewState>,
    pub stats: Option<BTreeMap<String, PetAttrView>>,
    pub skills: Vec<SkillViewState>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagItemViewState {
    pub id: i32,
    pub name: String,
    pub tips: String,
    pub category: i32,
    pub value: i32,
    pub scope: i32,
    pub count: i32,
    pub enabled_targets: Vec<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamViewState {
    pub team: i32,
    pub active: Option<PetViewState>,
    pub pets: Vec<PetViewState>,
    pub bag_items: Vec<BagItemViewState>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewState {
    pub phase: BattlePhase,
    pub pending_faint_teams: Vec<i32>,
    pub round: i32,
    pub turn: i32,
    pub end: i32,
    pub seed: u32,
    pub rng_calls: u64,
    pub action_count: usize,
    pub debug_modified: bool,
    pub allow_items: bool,
    pub weather: Option<SimpleMetaView>,
    pub teams: Vec<TeamViewState>,
    pub turn_records: Vec<TurnRecord>,
    pub logs: Vec<LogEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiMoveHpChange {
    pub side: i32,
    pub kind: String,
    pub change: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum UiTimelineEvent {
    #[serde(rename_all = "camelCase")]
    Switch {
        side: i32,
        out_name: String,
        in_name: String,
        reason: String,
        round: i32,
        engine_logs: Vec<LogEntry>,
        state: ViewState,
    },
    #[serde(rename_all = "camelCase")]
    Move {
        side: i32,
        actor_name: String,
        skill_id: i32,
        skill_name: String,
        category: i32,
        pre_anger: i32,
        post_cost_anger: i32,
        critical: i32,
        miss: i32,
        rate: i32,
        damages: Vec<i32>,
        hp_changes: Option<Vec<UiMoveHpChange>>,
        round: i32,
        engine_logs: Vec<LogEntry>,
        state: ViewState,
    },
    #[serde(rename_all = "camelCase")]
    Blocked {
        side: i32,
        actor_name: String,
        round: i32,
        engine_logs: Vec<LogEntry>,
        state: ViewState,
    },
    #[serde(rename_all = "camelCase")]
    ExtraHp {
        side: i32,
        pid: i32,
        pet_name: String,
        position: i32,
        change_hp: i32,
        is_damage: bool,
        label: String,
        round: i32,
        engine_logs: Vec<LogEntry>,
        state: ViewState,
    },
    #[serde(rename_all = "camelCase")]
    StateSync {
        reason: String,
        round: i32,
        engine_logs: Vec<LogEntry>,
        state: ViewState,
    },
    #[serde(rename_all = "camelCase")]
    End {
        winner: i32,
        round: i32,
        engine_logs: Vec<LogEntry>,
        state: ViewState,
    },
}

impl UiTimelineEvent {
    pub fn engine_logs_mut(&mut self) -> &mut Vec<LogEntry> {
        match self {
            UiTimelineEvent::Switch { engine_logs, .. }
            | UiTimelineEvent::Move { engine_logs, .. }
            | UiTimelineEvent::Blocked { engine_logs, .. }
            | UiTimelineEvent::ExtraHp { engine_logs, .. }
            | UiTimelineEvent::StateSync { engine_logs, .. }
            | UiTimelineEvent::End { engine_logs, .. } => engine_logs,
        }
    }
}

const PET_ATTR_META: &[(&str, &str, &str, Option<&str>)] = &[
    ("atk", "物攻", "", Some("atk")),
    ("def", "物防", "", Some("def")),
    ("spk", "特攻", "", Some("spk")),
    ("spf", "特防", "", Some("spf")),
    ("spd", "速度", "", Some("spd")),
    ("evasionRate", "闪避率", "%", Some("eva")),
    ("level", "等级", "", None),
    ("height", "身高", "", None),
    ("weight", "体重", "", None),
    ("sex", "性别", "", None),
    ("type1", "主属性", "", None),
    ("type2", "副属性", "", None),
];

const SKILL_ATTR_META: &[(&str, &str, &str)] = &[
    ("category", "类别", ""),
    ("type1", "属性", ""),
    ("enable", "可用", ""),
    ("power", "威力", ""),
    ("anger", "怒气", ""),
    ("priority", "先制", ""),
    ("combo", "连击", ""),
    ("guaranteedCombo", "必中连击", ""),
    ("moveCount", "行动次数", ""),
    ("accuracyRate", "命中率", "%"),
    ("accuracy", "必中", ""),
    ("criticalRate", "暴击率", "%"),
    ("critical", "必暴", ""),
    ("criticalDamageRate", "暴击倍率", "%"),
    ("ignoreShield", "无视护盾", ""),
    ("selfAtkStage", "自身物攻级", ""),
    ("selfSpkStage", "自身特攻级", ""),
    ("oppoDefStage", "对手物防级", ""),
    ("oppoSpfStage", "对手特防级", ""),
    ("oppoEvasionRate", "对手闪避率", "%"),
    ("typeRate", "克制系数", "%"),
    ("attackMode", "攻防模式", ""),
];

fn num_one_decimal(v: f64) -> NumVal {
    let clamped = v.clamp(0.0, 100.0);
    let rounded = (clamped * 10.0).round() / 10.0;
    if rounded.fract().abs() <= 1e-9 {
        NumVal::Int(rounded as i32)
    } else {
        NumVal::Float(rounded)
    }
}

fn num_clean_f64(v: f64) -> NumVal {
    if v.is_finite() && v.fract().abs() <= 1e-9 {
        NumVal::Int(v as i32)
    } else {
        NumVal::Float(v)
    }
}

struct DamagePreviewPipelineResult {
    damage_min: i32,
    damage_max: i32,
    modifiers: Vec<AttrModifierRecord>,
    has_pending_lazy: bool,
}

impl BattleEngine {
    /// Construct and immediately start a battle from a serializable `BattleSetup`.
    pub fn from_setup(
        config_store: Arc<DslConfigStore>,
        compiled: Arc<CompiledWorkspace>,
        fallback: Option<Arc<dyn ConfigFallback>>,
        setup: BattleSetup,
    ) -> Result<Self, String> {
        if setup.left_team.pets.is_empty() || setup.left_team.pets.len() > 6 {
            return Err("队伍 1 精灵数量必须为 1~6 只".to_string());
        }
        if setup.right_team.pets.is_empty() || setup.right_team.pets.len() > 6 {
            return Err("队伍 2 精灵数量必须为 1~6 只".to_string());
        }
        let left_specs: Vec<PetSetupSpec> = setup.left_team.pets.iter().map(|p| p.to_spec()).collect();
        let right_specs: Vec<PetSetupSpec> = setup.right_team.pets.iter().map(|p| p.to_spec()).collect();
        let mut eng = BattleEngine::new(
            config_store,
            compiled,
            fallback,
            setup.seed,
            setup.weather_id,
            &left_specs,
            &right_specs,
        );
        eng.arena.allow_items = setup.allow_items;
        let left_bag: Vec<(i32, i32)> = setup
            .left_team
            .bag_items
            .iter()
            .map(|it| (it.id, it.count))
            .collect();
        let right_bag: Vec<(i32, i32)> = setup
            .right_team
            .bag_items
            .iter()
            .map(|it| (it.id, it.count))
            .collect();
        eng.set_team_items(1, &left_bag);
        eng.set_team_items(2, &right_bag);
        eng.record_ui_timeline = setup.record_timeline;
        eng.initial_setup = Some(BattleSetup {
            seed: eng.rng.initial_seed,
            ..setup
        });
        eng.start_battle();
        Ok(eng)
    }

    /// Reconstruct a deterministic battle state by replaying up to `up_to_step` actions.
    pub fn from_replay(
        config_store: Arc<DslConfigStore>,
        compiled: Arc<CompiledWorkspace>,
        fallback: Option<Arc<dyn ConfigFallback>>,
        replay: ReplaySnapshot,
        up_to_step: Option<usize>,
        record_timeline: bool,
    ) -> Result<Self, String> {
        let setup = BattleSetup {
            seed: if replay.seed == 0 { 1 } else { replay.seed },
            weather_id: replay.weather_id,
            allow_items: replay.allow_items,
            left_team: replay.left_team,
            right_team: replay.right_team,
            record_timeline,
        };
        let mut eng = Self::from_setup(config_store, compiled, fallback, setup)?;
        let limit = up_to_step
            .map(|u| u.min(replay.actions.len()))
            .unwrap_or(replay.actions.len());
        for step in replay.actions.into_iter().take(limit) {
            if eng.phase == BattlePhase::Ended {
                break;
            }
            match step {
                ReplayActionRecord::Round { left, right }
                    if eng.phase == BattlePhase::WaitingInput =>
                {
                    eng.submit_round_actions(left, right)?;
                }
                ReplayActionRecord::FaintSwitch { team, to_pid }
                    if eng.phase == BattlePhase::WaitingFaintSwitch =>
                {
                    eng.submit_faint_switch(team, to_pid)?;
                }
                _ => {}
            }
        }
        Ok(eng)
    }

    pub fn export_replay(&self) -> ReplaySnapshot {
        let (seed, weather_id, allow_items, left_team, right_team) = match &self.initial_setup {
            Some(s) => (
                s.seed,
                s.weather_id,
                s.allow_items,
                s.left_team.clone(),
                s.right_team.clone(),
            ),
            None => (
                self.rng.initial_seed,
                self.arena.weather_id,
                self.arena.allow_items,
                SideSetupInput::default(),
                SideSetupInput::default(),
            ),
        };
        ReplaySnapshot {
            file_type: "seer2-battle-replay".to_string(),
            version: 1,
            seed,
            weather_id,
            allow_items,
            left_team,
            right_team,
            actions: self.action_history.clone(),
            debug_modified: self.debug_modified,
        }
    }

    pub fn inspect_pet_attrs(&mut self, pid: i32) -> BTreeMap<String, PetAttrView> {
        let mut out = BTreeMap::new();
        for &(key, label, suffix, stage_key) in PET_ATTR_META {
            let res = self.read_pet_attr(pid, key);
            let stage = match (stage_key, self.pet(pid)) {
                (Some("atk"), Some(p)) => p.atk_stage,
                (Some("def"), Some(p)) => p.def_stage,
                (Some("spk"), Some(p)) => p.spk_stage,
                (Some("spf"), Some(p)) => p.spf_stage,
                (Some("spd"), Some(p)) => p.spd_stage,
                (Some("eva"), Some(p)) => p.evasion_stage,
                _ => 0,
            };
            out.insert(
                key.to_string(),
                PetAttrView {
                    key: key.to_string(),
                    label: label.to_string(),
                    suffix: suffix.to_string(),
                    stage,
                    value: res.value,
                    base: res.base,
                    modifiers: res.modifiers,
                },
            );
        }
        out
    }

    pub fn inspect_skill_attrs(&mut self, pid: i32, skill_id: i32) -> BTreeMap<String, SkillAttrView> {
        let mut out = BTreeMap::new();
        for &(key, label, suffix) in SKILL_ATTR_META {
            let res = self.read_skill_attr_preview(pid, skill_id, key);
            out.insert(
                key.to_string(),
                SkillAttrView {
                    key: key.to_string(),
                    label: label.to_string(),
                    suffix: suffix.to_string(),
                    value: res.value,
                    min_value: res.min_value,
                    max_value: res.max_value,
                    base: res.base,
                    has_pending_lazy: res.has_pending_lazy,
                    modifiers: res.modifiers,
                },
            );
        }
        out
    }

    fn preview_damage_pipeline(
        &mut self,
        item: &DamageItem,
        initial_min: f64,
        initial_max: f64,
        action_context: ActionContextData,
        active_skill: ActiveSkillAction,
    ) -> DamagePreviewPipelineResult {
        const PREVIEW_STAGES: [&str; 7] = [
            "calculate",
            "split",
            "immune",
            "nullify",
            "absorb",
            "shield",
            "survive",
        ];
        let mut cur_min = initial_min.max(0.0);
        let mut cur_max = initial_max.max(cur_min);
        let mut raw_max = cur_max;
        let mut shield_blocked_max = 0.0f64;
        let mut modifiers = Vec::new();
        let mut has_pending_lazy = false;

        let prev_dmg_ctx = self.current_damage_ctx.replace(item.clone());
        let prev_action_ctx = self.current_action.replace(action_context);
        let prev_active_skill = self.active_skill_for_action.replace(active_skill);
        let pierced_shield = if item.ignore_shield > 0
            && self
                .pet(item.target_pid)
                .map(|p| p.buffs.iter().any(|b| !b.removed && b.shield > 0))
                .unwrap_or(false)
        {
            1
        } else {
            0
        };

        for stage in PREVIEW_STAGES {
            if stage == "split"
                && (item.split != 0
                    || matches!(
                        item.channel.as_str(),
                        "pure" | "buff" | "recoil" | "reflect"
                    ))
            {
                continue;
            }
            if matches!(stage, "nullify" | "absorb" | "shield")
                && (matches!(item.channel.as_str(), "pure" | "buff" | "recoil")
                    || item.ignore_shield > 0)
            {
                continue;
            }
            let stage_before_max = cur_max;
            let ev_dmg = crate::model::EventDamageData {
                source_pid: item.source_pid,
                target_pid: item.target_pid,
                source_buff_id: item.source_buff_id,
                channel: item.channel.clone(),
                category: item.category,
                pet_types: item.pet_types.clone(),
                critical: item.critical,
                ignore_shield: item.ignore_shield,
                pierced_shield,
                type_rate: item.type_rate,
                shield_blocked: shield_blocked_max.floor().max(0.0) as i32,
                reflected: item.reflected,
                split: item.split,
                side_effect: item.side_effect,
                non_lethal: item.non_lethal,
                base_damage: item.base_damage.floor() as i32,
                raw_damage: raw_max.floor() as i32,
                damage: cur_max.floor() as i32,
                actual_damage: 0,
            };
            let cands = self.collect_damage_candidates_pub(item, stage);
            for cand in cands {
                if !self.is_candidate_still_valid_pub(&cand) {
                    continue;
                }
                let mut gate_preview_chance: Option<i32> = None;
                let mut gate_predicted = false;
                let mut regs = Vec::new();
                let mut regs_hi: Option<Vec<crate::model::AttrReg>> = None;
                if let Some(guard) = cand.block.gate_guard.clone() {
                    let source_label =
                        make_source_label(cand.block.source_kind, &cand.block.source_name);
                    match self.preview_gate(&guard, &cand) {
                        GatePreviewResult::Known {
                            ok,
                            value_min,
                            value_max,
                            chance,
                        } => {
                            if chance.is_none() && ok != guard.expect_ok {
                                continue;
                            }
                            gate_preview_chance =
                                chance.map(|c| if guard.expect_ok { c } else { 100 - c });
                            gate_predicted = true;
                            let gv_lo = if guard.expect_ok { value_min } else { 0.0 };
                            let gv_hi = if guard.expect_ok { value_max } else { 0.0 };
                            self.read_only_aborted = false;
                            self.run_candidate_with_gate_value(
                                &cand,
                                None,
                                None,
                                Some(ev_dmg.clone()),
                                None,
                                None,
                                None,
                                false,
                                Some(&mut regs),
                                Some(gv_lo),
                            );
                            if self.read_only_aborted {
                                self.read_only_aborted = false;
                                continue;
                            }
                            if (gv_hi - gv_lo).abs() > 1e-9 {
                                let mut rh = Vec::new();
                                self.read_only_aborted = false;
                                self.run_candidate_with_gate_value(
                                    &cand,
                                    None,
                                    None,
                                    Some(ev_dmg.clone()),
                                    None,
                                    None,
                                    None,
                                    false,
                                    Some(&mut rh),
                                    Some(gv_hi),
                                );
                                if !self.read_only_aborted {
                                    regs_hi = Some(rh);
                                }
                                self.read_only_aborted = false;
                            }
                        }
                        GatePreviewResult::Aborted => {
                            has_pending_lazy = true;
                            modifiers.push(AttrModifierRecord {
                                op: "set".to_string(),
                                value: None,
                                value_min: None,
                                value_max: None,
                                is_lazy: true,
                                settled: false,
                                predicted: None,
                                chance: None,
                                active: true,
                                ok: None,
                                reason: None,
                                is_clamp: None,
                                condition_passed: Some(true),
                                changed: None,
                                stage: Some(stage.to_string()),
                                source_kind: cand.block.source_kind.as_str().to_string(),
                                source_id: cand.block.source_id,
                                source_name: cand.block.source_name.clone(),
                                source_label,
                                description: String::new(),
                                formatted: "?".to_string(),
                            });
                            continue;
                        }
                    }
                } else {
                    self.read_only_aborted = false;
                    self.run_candidate_pub(
                        &cand,
                        None,
                        None,
                        Some(ev_dmg.clone()),
                        None,
                        None,
                        false,
                        Some(&mut regs),
                    );
                    if self.read_only_aborted {
                        self.read_only_aborted = false;
                        continue;
                    }
                }
                for (reg_idx, reg) in regs.into_iter().enumerate() {
                    let source_label =
                        make_source_label(cand.block.source_kind, &cand.block.source_name);
                    let cond_ok = match &reg.condition_fn {
                        Some(cf) => {
                            self.read_only_aborted = false;
                            let v_lo = self.run_closure_with_source_pub(
                                &cand.source_obj,
                                cf,
                                vec![Value::Num(cur_min)],
                            );
                            let ok_lo = if self.read_only_aborted {
                                self.read_only_aborted = false;
                                false
                            } else {
                                v_lo.is_truthy()
                            };
                            if ok_lo || (cur_max - cur_min).abs() <= 1e-9 {
                                ok_lo
                            } else {
                                self.read_only_aborted = false;
                                let v_hi = self.run_closure_with_source_pub(
                                    &cand.source_obj,
                                    cf,
                                    vec![Value::Num(cur_max)],
                                );
                                if self.read_only_aborted {
                                    self.read_only_aborted = false;
                                    false
                                } else {
                                    v_hi.is_truthy()
                                }
                            }
                        }
                        None => true,
                    };
                    if !cond_ok {
                        continue;
                    }
                    if reg.is_lazy {
                        if let Some(pf) = reg.preview_fn.clone() {
                            match self.eval_attr_preview_endpoints(
                                &cand.source_obj,
                                &pf,
                                reg.op,
                                cur_min,
                                cur_max,
                            ) {
                                Some(Some((n_min, n_max, op_min, op_max, chance_opt))) => {
                                    let before_min = cur_min;
                                    let before_max = cur_max;
                                    cur_min = n_min.max(0.0);
                                    cur_max = n_max.max(cur_min);
                                    let is_range = (op_max - op_min).abs() > 1e-9;
                                    let (val_opt, vmin_opt, vmax_opt) = if is_range {
                                        (
                                            None,
                                            Some(NumVal::display_operand(reg.op, op_min)),
                                            Some(NumVal::display_operand(reg.op, op_max)),
                                        )
                                    } else {
                                        (Some(NumVal::display_operand(reg.op, op_min)), None, None)
                                    };
                                    let formatted = format_predicted_modifier_value(
                                        reg.op, val_opt, vmin_opt, vmax_opt, chance_opt,
                                    );
                                    modifiers.push(AttrModifierRecord {
                                        op: reg.op.as_str().to_string(),
                                        value: val_opt,
                                        value_min: vmin_opt,
                                        value_max: vmax_opt,
                                        is_lazy: true,
                                        settled: false,
                                        predicted: Some(true),
                                        chance: chance_opt,
                                        active: true,
                                        ok: Some(true),
                                        reason: None,
                                        is_clamp: None,
                                        condition_passed: Some(true),
                                        changed: Some(
                                            (cur_min - before_min).abs() > 1e-9
                                                || (cur_max - before_max).abs() > 1e-9,
                                        ),
                                        stage: Some(stage.to_string()),
                                        source_kind: cand.block.source_kind.as_str().to_string(),
                                        source_id: cand.block.source_id,
                                        source_name: cand.block.source_name.clone(),
                                        source_label,
                                        description: reg.description.clone(),
                                        formatted,
                                    });
                                    continue;
                                }
                                Some(None) => {
                                    // Predicted inactive ({ ok: false }): skip cleanly without ?
                                    continue;
                                }
                                None => {
                                    // Preview aborted: fallback to ?
                                }
                            }
                        }
                        has_pending_lazy = true;
                        let formatted = format_modifier_value(reg.op, None, true, false);
                        modifiers.push(AttrModifierRecord {
                            op: reg.op.as_str().to_string(),
                            value: None,
                            value_min: None,
                            value_max: None,
                            is_lazy: true,
                            settled: false,
                            predicted: None,
                            chance: None,
                            active: true,
                            ok: None,
                            reason: None,
                            is_clamp: None,
                            condition_passed: Some(true),
                            changed: None,
                            stage: Some(stage.to_string()),
                            source_kind: cand.block.source_kind.as_str().to_string(),
                            source_id: cand.block.source_id,
                            source_name: cand.block.source_name.clone(),
                            source_label,
                            description: reg.description.clone(),
                            formatted,
                        });
                        continue;
                    }
                    let (mut n_min, mut n_max, mut op_lo, mut op_hi) = match &reg.value_fn {
                        Some(vf) => {
                            self.read_only_aborted = false;
                            let v_lo = self.run_closure_with_source_pub(
                                &cand.source_obj,
                                vf,
                                vec![Value::Num(cur_min)],
                            );
                            if self.read_only_aborted {
                                self.read_only_aborted = false;
                                continue;
                            }
                            let op_l = v_lo.as_f64();
                            if !op_l.is_finite() {
                                continue;
                            }
                            let op_h = if (cur_max - cur_min).abs() > 1e-9 {
                                self.read_only_aborted = false;
                                let v_hi = self.run_closure_with_source_pub(
                                    &cand.source_obj,
                                    vf,
                                    vec![Value::Num(cur_max)],
                                );
                                if self.read_only_aborted {
                                    self.read_only_aborted = false;
                                    continue;
                                }
                                let h = v_hi.as_f64();
                                if !h.is_finite() {
                                    continue;
                                }
                                h
                            } else {
                                op_l
                            };
                            let out_lo = reg.op.apply(cur_min, op_l);
                            let out_hi = reg.op.apply(cur_max, op_h);
                            (
                                out_lo.min(out_hi).max(0.0),
                                out_lo.max(out_hi).max(0.0),
                                op_l.min(op_h),
                                op_l.max(op_h),
                            )
                        }
                        None => {
                            let operand = reg.amount.unwrap_or(0.0);
                            if !operand.is_finite() {
                                continue;
                            }
                            let (a, b) = reg.op.apply_range(cur_min, cur_max, operand, operand);
                            (a.max(0.0), b.max(0.0), operand, operand)
                        }
                    };
                    if let Some(r_hi) = regs_hi.as_ref().and_then(|v| v.get(reg_idx)) {
                        let extra_op = if let Some(vf) = &r_hi.value_fn {
                            self.read_only_aborted = false;
                            let v = self
                                .run_closure_with_source_pub(
                                    &cand.source_obj,
                                    vf,
                                    vec![Value::Num(cur_max)],
                                )
                                .as_f64();
                            let aborted = self.read_only_aborted;
                            self.read_only_aborted = false;
                            if !aborted && v.is_finite() { Some(v) } else { None }
                        } else {
                            r_hi.amount.filter(|v| v.is_finite())
                        };
                        if let Some(ev) = extra_op {
                            op_lo = op_lo.min(ev);
                            op_hi = op_hi.max(ev);
                            let (a, b) = reg.op.apply_range(cur_min, cur_max, op_lo, op_hi);
                            n_min = a.max(0.0);
                            n_max = b.max(0.0);
                        }
                    }
                    if gate_preview_chance.is_some() {
                        n_min = cur_min.min(n_min);
                        n_max = cur_max.max(n_max);
                    }
                    let before_min = cur_min;
                    let before_max = cur_max;
                    cur_min = n_min;
                    cur_max = n_max.max(cur_min);
                    let is_range = (op_hi - op_lo).abs() > 1e-9;
                    let (val_opt, vmin_opt, vmax_opt, formatted) = if gate_predicted {
                        let (vo, vlo, vhi) = if is_range {
                            (
                                None,
                                Some(NumVal::display_operand(reg.op, op_lo)),
                                Some(NumVal::display_operand(reg.op, op_hi)),
                            )
                        } else {
                            (Some(NumVal::display_operand(reg.op, op_lo)), None, None)
                        };
                        let fmt = format_predicted_modifier_value(
                            reg.op,
                            vo,
                            vlo,
                            vhi,
                            gate_preview_chance,
                        );
                        (vo, vlo, vhi, fmt)
                    } else if is_range {
                        let lo_n = NumVal::display_operand(reg.op, op_lo);
                        let hi_n = NumVal::display_operand(reg.op, op_hi);
                        let suffix = if matches!(reg.op, AttrOp::AddPct | AttrOp::SubPct) {
                            "%"
                        } else {
                            ""
                        };
                        (
                            None,
                            Some(lo_n),
                            Some(hi_n),
                            format!(
                                "{} {}~{}{}",
                                reg.op.as_str(),
                                lo_n.to_display_string(),
                                hi_n.to_display_string(),
                                suffix
                            ),
                        )
                    } else {
                        let shown = NumVal::display_operand(reg.op, op_lo);
                        let fmt = format_modifier_value(reg.op, Some(shown), false, true);
                        (Some(shown), None, None, fmt)
                    };
                    modifiers.push(AttrModifierRecord {
                        op: reg.op.as_str().to_string(),
                        value: val_opt,
                        value_min: vmin_opt,
                        value_max: vmax_opt,
                        is_lazy: gate_predicted,
                        settled: !gate_predicted,
                        predicted: if gate_predicted { Some(true) } else { None },
                        chance: gate_preview_chance,
                        active: true,
                        ok: if gate_predicted { Some(true) } else { None },
                        reason: None,
                        is_clamp: None,
                        condition_passed: Some(true),
                        changed: Some(
                            (cur_min - before_min).abs() > 1e-9
                                || (cur_max - before_max).abs() > 1e-9,
                        ),
                        stage: Some(stage.to_string()),
                        source_kind: cand.block.source_kind.as_str().to_string(),
                        source_id: cand.block.source_id,
                        source_name: cand.block.source_name.clone(),
                        source_label,
                        description: reg.description.clone(),
                        formatted,
                    });
                }
            }
            if stage == "calculate" {
                raw_max = cur_max.max(0.0);
                if raw_max <= 0.0 && !has_pending_lazy {
                    self.current_damage_ctx = prev_dmg_ctx;
                    self.current_action = prev_action_ctx;
                    self.active_skill_for_action = prev_active_skill;
                    return DamagePreviewPipelineResult {
                        damage_min: 0,
                        damage_max: 0,
                        modifiers,
                        has_pending_lazy,
                    };
                }
            } else {
                if stage == "shield" {
                    shield_blocked_max += (stage_before_max - cur_max).max(0.0);
                }
                if cur_min <= 0.0 {
                    cur_min = 0.0;
                }
                if cur_max <= 0.0 {
                    cur_max = 0.0;
                }
            }
        }

        self.current_damage_ctx = prev_dmg_ctx;
        self.current_action = prev_action_ctx;
        self.active_skill_for_action = prev_active_skill;

        let d_min = cur_min.floor().max(0.0) as i32;
        let d_max = cur_max.floor().max(0.0) as i32;
        DamagePreviewPipelineResult {
            damage_min: d_min.min(d_max),
            damage_max: d_min.max(d_max),
            modifiers,
            has_pending_lazy,
        }
    }

    pub fn estimate_skill_damage(
        &mut self,
        pid: i32,
        skill_id: i32,
        precomputed_attrs: Option<&BTreeMap<String, SkillAttrView>>,
    ) -> Option<DamagePreviewView> {
        let pet_alive = self.pet(pid).map(|p| p.alive > 0).unwrap_or(false);
        if !pet_alive {
            return None;
        }
        let oppo_pid = self.opponent_pid(pid)?;
        let oppo_alive = self.pet(oppo_pid).map(|p| p.alive > 0).unwrap_or(false);
        if !oppo_alive {
            return None;
        }

        self.enter_read_only();
        let owned_attrs;
        let attrs = match precomputed_attrs {
            Some(a) => a,
            None => {
                owned_attrs = self.inspect_skill_attrs(pid, skill_id);
                &owned_attrs
            }
        };

        let sk_cfg = self.skill_cfg(skill_id);
        let category = attrs.get("category").map(|a| a.value).unwrap_or(sk_cfg.category);
        let type1 = attrs.get("type1").map(|a| a.value).unwrap_or(sk_cfg.type1);
        let power_info = attrs.get("power");
        let combo_info = attrs.get("combo");
        let g_combo_info = attrs.get("guaranteedCombo");
        let power_min = power_info
            .map(|a| a.min_value.unwrap_or(a.value))
            .unwrap_or(0);
        let power_max = power_info
            .map(|a| a.max_value.unwrap_or(a.value))
            .unwrap_or(0);
        let base_combo_min = combo_info
            .map(|a| a.min_value.unwrap_or(a.value))
            .unwrap_or(1)
            .max(1);
        let base_combo_max = combo_info
            .map(|a| a.max_value.unwrap_or(a.value))
            .unwrap_or(1)
            .max(1);
        let g_combo_min = g_combo_info
            .map(|a| a.min_value.unwrap_or(a.value))
            .unwrap_or(0)
            .max(0);
        let g_combo_max = g_combo_info
            .map(|a| a.max_value.unwrap_or(a.value))
            .unwrap_or(0)
            .max(0);

        let acc_info = attrs.get("accuracy");
        let acc_rate_info = attrs.get("accuracyRate");
        let oppo_eva_info = attrs.get("oppoEvasionRate");
        let acc = acc_info.map(|a| a.value).unwrap_or(0);
        let acc_rate = acc_rate_info.map(|a| a.value).unwrap_or(100);
        let oppo_eva_rate = oppo_eva_info
            .map(|a| a.value)
            .unwrap_or_else(|| self.read_pet_attr(oppo_pid, "evasionRate").value);

        let (pet_acc_stage, pet_atk_stage_cur, pet_spk_stage_cur) = self
            .pet(pid)
            .map(|p| (p.accuracy_stage, p.atk_stage, p.spk_stage))
            .unwrap_or((0, 0, 0));
        let pet_type1 = self.read_pet_attr(pid, "type1").value;
        let pet_type2 = self.read_pet_attr(pid, "type2").value;
        let (oppo_eva_stage, oppo_def_stage_cur, oppo_spf_stage_cur) = self
            .pet(oppo_pid)
            .map(|p| (p.evasion_stage, p.def_stage, p.spf_stage))
            .unwrap_or((0, 0, 0));
        let oppo_type1 = self.read_pet_attr(oppo_pid, "type1").value;
        let oppo_type2 = self.read_pet_attr(oppo_pid, "type2").value;

        let (hit_rate, hit_mode) = if acc > 0 || (acc < 0 && g_combo_max > 0) {
            (NumVal::Int(100), "guaranteed".to_string())
        } else if acc < 0 {
            (NumVal::Int(0), "miss".to_string())
        } else {
            let net_stage = (pet_acc_stage - oppo_eva_stage).clamp(-6, 6);
            let stage_acc = (acc_rate as f64) * (3.0 + (net_stage.max(0) as f64))
                / (3.0 - (net_stage.min(0) as f64));
            let raw_hit = stage_acc * ((100 - oppo_eva_rate) as f64) / 100.0;
            (num_one_decimal(raw_hit), "normal".to_string())
        };
        let (combo_min, combo_max) = if acc < 0 && g_combo_max > 0 {
            (g_combo_min.max(1), g_combo_max.max(1))
        } else {
            (base_combo_min + g_combo_min, base_combo_max + g_combo_max)
        };
        let hit = RatePreviewView {
            rate: hit_rate,
            mode: hit_mode,
            has_lazy: acc_info.map(|a| a.has_pending_lazy).unwrap_or(false)
                || acc_rate_info.map(|a| a.has_pending_lazy).unwrap_or(false)
                || oppo_eva_info.map(|a| a.has_pending_lazy).unwrap_or(false),
        };

        let crit_info = attrs.get("critical");
        let crit_rate_info = attrs.get("criticalRate");
        let crit = crit_info.map(|a| a.value).unwrap_or(0);
        let crit_rate = crit_rate_info.map(|a| a.value).unwrap_or(0);
        let ignore_shield = attrs.get("ignoreShield").map(|a| a.value).unwrap_or(0);
        let self_atk_stage = attrs
            .get("selfAtkStage")
            .map(|a| a.value)
            .unwrap_or(pet_atk_stage_cur);
        let self_spk_stage = attrs
            .get("selfSpkStage")
            .map(|a| a.value)
            .unwrap_or(pet_spk_stage_cur);
        let oppo_def_stage = attrs
            .get("oppoDefStage")
            .map(|a| a.value)
            .unwrap_or(oppo_def_stage_cur);
        let oppo_spf_stage = attrs
            .get("oppoSpfStage")
            .map(|a| a.value)
            .unwrap_or(oppo_spf_stage_cur);
        let attack_mode = attrs.get("attackMode").map(|a| a.value).unwrap_or(0);

        let is_attack = matches!(category, 1 | 2 | 80 | 81);
        let crit_preview = if is_attack {
            let (c_rate, crit_mode) = if crit > 0 {
                (NumVal::Int(100), "guaranteed".to_string())
            } else if crit < 0 {
                (NumVal::Int(0), "forbidden".to_string())
            } else {
                (num_one_decimal(crit_rate as f64), "normal".to_string())
            };
            Some(RatePreviewView {
                rate: c_rate,
                mode: crit_mode,
                has_lazy: crit_info.map(|a| a.has_pending_lazy).unwrap_or(false)
                    || crit_rate_info.map(|a| a.has_pending_lazy).unwrap_or(false),
            })
        } else {
            None
        };

        let action_context = ActionContextData {
            user_pid: pid,
            id: skill_id,
            category,
            pet_type: type1,
            ultimate: if category == 80 || category == 81 { 1 } else { 0 },
            default_combo: combo_min,
        };
        let active_skill = ActiveSkillAction {
            pid,
            skill_id,
            log_name: sk_cfg.name.clone(),
        };

        let attack = if is_attack {
            let mut eff_atk = self.read_pet_attr(pid, "atk").value as f64;
            if self_atk_stage != pet_atk_stage_cur {
                eff_atk = (eff_atk
                    * (2.0 - pet_atk_stage_cur.min(0) as f64)
                    * (2.0 + self_atk_stage.max(0) as f64)
                    / (2.0 + pet_atk_stage_cur.max(0) as f64)
                    / (2.0 - self_atk_stage.min(0) as f64))
                    .max(1.0);
            }
            let mut eff_spk = self.read_pet_attr(pid, "spk").value as f64;
            if self_spk_stage != pet_spk_stage_cur {
                eff_spk = (eff_spk
                    * (2.0 - pet_spk_stage_cur.min(0) as f64)
                    * (2.0 + self_spk_stage.max(0) as f64)
                    / (2.0 + pet_spk_stage_cur.max(0) as f64)
                    / (2.0 - self_spk_stage.min(0) as f64))
                    .max(1.0);
            }
            let self_level = self.read_pet_attr(pid, "level").value as f64;
            let mut eff_def = self.read_pet_attr(oppo_pid, "def").value as f64;
            if oppo_def_stage != oppo_def_stage_cur {
                eff_def = (eff_def
                    * (2.0 - oppo_def_stage_cur.min(0) as f64)
                    * (2.0 + oppo_def_stage.max(0) as f64)
                    / (2.0 + oppo_def_stage_cur.max(0) as f64)
                    / (2.0 - oppo_def_stage.min(0) as f64))
                    .max(1.0);
            }
            let mut eff_spf = self.read_pet_attr(oppo_pid, "spf").value as f64;
            if oppo_spf_stage != oppo_spf_stage_cur {
                eff_spf = (eff_spf
                    * (2.0 - oppo_spf_stage_cur.min(0) as f64)
                    * (2.0 + oppo_spf_stage.max(0) as f64)
                    / (2.0 + oppo_spf_stage_cur.max(0) as f64)
                    / (2.0 - oppo_spf_stage.min(0) as f64))
                    .max(1.0);
            }
            let (atk_val, def_val) = if attack_mode == 1 {
                (eff_atk.max(eff_spk), eff_def.min(eff_spf))
            } else if category == 2 {
                (eff_spk, eff_spf)
            } else if category == 1 {
                (eff_atk, eff_def)
            } else if eff_spk - eff_spf > eff_atk - eff_def {
                (eff_spk, eff_spf)
            } else {
                (eff_atk, eff_def)
            };

            let type_rate_info = attrs.get("typeRate");
            let fallback_type_rate = {
                let mut tr = self.type_rate(type1, oppo_type1) as f64;
                if oppo_type2 > 0 {
                    tr = tr * (self.type_rate(type1, oppo_type2) as f64) / 100.0;
                }
                tr
            };
            let type_rate_min = type_rate_info
                .map(|a| a.min_value.unwrap_or(a.value) as f64)
                .unwrap_or(fallback_type_rate);
            let type_rate_max = type_rate_info
                .map(|a| a.max_value.unwrap_or(a.value) as f64)
                .unwrap_or(fallback_type_rate);
            let type_rate = type_rate_max;
            let stab_rate = if pet_type1 == type1 || pet_type2 == type1 {
                150.0
            } else {
                100.0
            };
            let level_rate = self_level * 8.0 / 10.0 + 4.0;
            let calc_base = |pw: i32, tr: f64| -> f64 {
                (atk_val * (pw as f64) / def_val.max(1.0) + 2.0) * level_rate / 100.0
                    * stab_rate
                    / 100.0
                    * tr
                    / 100.0
            };
            let base_min = calc_base(power_min, type_rate_min);
            let base_max = calc_base(power_max, type_rate_max);

            let per_hit = |b: f64, mult: f64, tr: f64| -> f64 {
                let v = b * mult;
                if tr > 0.0 {
                    v.max(1.0)
                } else {
                    v
                }
            };
            let crit_dmg_info = attrs.get("criticalDamageRate");
            let crit_dmg_min = crit_dmg_info
                .map(|a| a.min_value.unwrap_or(a.value) as f64)
                .unwrap_or(200.0);
            let crit_dmg_max = crit_dmg_info
                .map(|a| a.max_value.unwrap_or(a.value) as f64)
                .unwrap_or(200.0);
            let raw_min = per_hit(base_min, 217.0 / 255.0, type_rate_min) * (combo_min as f64);
            let raw_max = per_hit(base_max, 1.0, type_rate_max) * (combo_max as f64);
            let crit_raw_min = per_hit(
                base_min,
                (217.0 / 255.0) * crit_dmg_min / 100.0,
                type_rate_min,
            ) * (combo_min as f64);
            let crit_raw_max =
                per_hit(base_max, crit_dmg_max / 100.0, type_rate_max) * (combo_max as f64);

            let hurt_cat = if category == 80 || category == 81 {
                3
            } else {
                category
            };
            let make_atk_item = |base_damage: f64, crit_count: i32| DamageItem {
                source_pid: pid,
                target_pid: oppo_pid,
                source_buff_id: 0,
                source_label: sk_cfg.name.clone(),
                channel: "attack".to_string(),
                category: hurt_cat,
                pet_types: vec![type1],
                critical: crit_count,
                ignore_shield,
                type_rate: type_rate.round() as i32,
                reflected: 0,
                split: 0,
                side_effect: 0,
                non_lethal: 0,
                base_damage,
            };

            let guaranteed_crit = crit > 0;
            let can_crit = guaranteed_crit || (crit == 0 && crit_rate > 0);
            let mut normal_min = 0;
            let mut normal_max = 0;
            let mut crit_min = 0;
            let mut crit_max = 0;
            let mut sample_res: Option<DamagePreviewPipelineResult> = None;

            if !guaranteed_crit {
                let r = self.preview_damage_pipeline(
                    &make_atk_item(raw_max, 0),
                    raw_min,
                    raw_max,
                    action_context.clone(),
                    active_skill.clone(),
                );
                normal_min = r.damage_min;
                normal_max = r.damage_max;
                sample_res = Some(r);
            }
            if can_crit {
                let rc = self.preview_damage_pipeline(
                    &make_atk_item(crit_raw_max, combo_max),
                    crit_raw_min,
                    crit_raw_max,
                    action_context.clone(),
                    active_skill.clone(),
                );
                crit_min = rc.damage_min;
                crit_max = rc.damage_max;
                if sample_res.is_none() {
                    sample_res = Some(rc);
                }
            }

            let (has_damage_lazy, modifiers) = match sample_res {
                Some(s) => (s.has_pending_lazy, s.modifiers),
                None => (false, vec![]),
            };
            Some(AttackPreviewView {
                min: if guaranteed_crit { crit_min } else { normal_min },
                max: if guaranteed_crit { crit_max } else { normal_max },
                crit_min: if can_crit { Some(crit_min) } else { None },
                crit_max: if can_crit { Some(crit_max) } else { None },
                guaranteed_crit,
                can_crit,
                type_rate: num_clean_f64(type_rate),
                has_attr_lazy: power_info.map(|a| a.has_pending_lazy).unwrap_or(false)
                    || combo_info.map(|a| a.has_pending_lazy).unwrap_or(false)
                    || g_combo_info.map(|a| a.has_pending_lazy).unwrap_or(false)
                    || type_rate_info.map(|a| a.has_pending_lazy).unwrap_or(false)
                    || crit_dmg_info.map(|a| a.has_pending_lazy).unwrap_or(false),
                has_damage_lazy,
                modifiers,
            })
        } else {
            None
        };

        // Bonus skill channels (fixed / percent / pure)
        let mut bonuses = Vec::new();
        let bonus_chs: Vec<(&'static str, &'static str, i32)> =
            if let Some(compiled_skill) = self.compiled.get_source(SourceKind::Skill, skill_id) {
                [
                    ("fixed", "固定伤害", 21),
                    ("percent", "百分比伤害", 22),
                    ("pure", "真实伤害", 23),
                ]
                .into_iter()
                .filter(|&(ch, _, _)| {
                    compiled_skill.blocks.iter().any(|b| {
                        b.hook == "onDamageAttr"
                            && b.args.target == "this"
                            && b.args.stage == "calculate"
                            && b.args.channel == ch
                    })
                })
                .collect()
            } else {
                vec![]
            };

        for (ch, label, def_cat) in bonus_chs {
            let bonus_item = DamageItem {
                source_pid: pid,
                target_pid: oppo_pid,
                source_buff_id: 0,
                source_label: sk_cfg.name.clone(),
                channel: ch.to_string(),
                category: def_cat,
                pet_types: vec![],
                critical: 0,
                ignore_shield: 0,
                type_rate: 100,
                reflected: 0,
                split: 0,
                side_effect: 0,
                non_lethal: 0,
                base_damage: 0.0,
            };
            let res = self.preview_damage_pipeline(
                &bonus_item,
                0.0,
                0.0,
                action_context.clone(),
                active_skill.clone(),
            );
            if res.damage_max > 0 || res.has_pending_lazy || !res.modifiers.is_empty() {
                bonuses.push(BonusDamagePreviewView {
                    channel: ch.to_string(),
                    label: label.to_string(),
                    damage: res.damage_min,
                    min: res.damage_min,
                    max: res.damage_max,
                    has_pending_lazy: res.has_pending_lazy,
                    modifiers: res.modifiers,
                });
            }
        }

        self.exit_read_only();
        Some(DamagePreviewView {
            hit,
            crit: crit_preview,
            attack,
            bonuses,
        })
    }

    fn build_pet_view_state(&mut self, pid: i32) -> Option<PetViewState> {
        let p: PetState = self.pet(pid)?.clone();
        let is_active = p.position == 1;
        let feature = if p.feature_id > 0 {
            self.config_store
                .features_by_id
                .get(&p.feature_id)
                .map(|f| SimpleMetaView {
                    id: f.id,
                    name: f.name.clone(),
                    flavor: f.flavor.clone(),
                    tips: f.tips.clone(),
                })
        } else {
            None
        };
        let transform = if p.transform_id > 0 {
            self.config_store
                .transforms_by_id
                .get(&p.transform_id)
                .map(|t| SimpleMetaView {
                    id: t.id,
                    name: t.name.clone(),
                    flavor: t.flavor.clone(),
                    tips: t.tips.clone(),
                })
        } else {
            None
        };
        let emblems: Vec<SimpleMetaView> = p
            .emblems
            .iter()
            .map(|&eid| {
                self.config_store
                    .emblems_by_id
                    .get(&eid)
                    .map(|e| SimpleMetaView {
                        id: e.id,
                        name: e.name.clone(),
                        flavor: e.flavor.clone(),
                        tips: e.tips.clone(),
                    })
                    .unwrap_or_else(|| SimpleMetaView {
                        id: eid,
                        name: format!("纹章{}", eid),
                        flavor: String::new(),
                        tips: String::new(),
                    })
            })
            .collect();
        let buffs: Vec<BuffViewState> = p
            .buffs
            .iter()
            .filter(|b| !b.removed)
            .map(|b| {
                let cfg = self.buff_cfg(b.id);
                let vars: BTreeMap<String, i32> =
                    b.vars.iter().map(|(k, &v)| (k.clone(), v)).collect();
                BuffViewState {
                    id: b.id,
                    name: b.name.clone(),
                    flavor: cfg.flavor,
                    tips: cfg.tips,
                    round: b.round,
                    count: b.count,
                    point: b.point,
                    value: b.value,
                    max_count: b.max_count,
                    max_point: b.max_point,
                    round_merge: b.round_merge.clone(),
                    count_merge: b.count_merge.clone(),
                    point_merge: b.point_merge.clone(),
                    value_merge: b.value_merge.clone(),
                    polarity: b.polarity,
                    dispellable: b.dispellable,
                    copyable: b.copyable,
                    shield: b.shield,
                    elapse: b.elapse,
                    vars,
                }
            })
            .collect();

        let can_switch = if is_active && p.alive > 0 {
            self.read_pet_attr(pid, "canSwitch").value > 0
        } else {
            true
        };
        let stats = if is_active {
            Some(self.inspect_pet_attrs(pid))
        } else {
            None
        };

        let mut skills = Vec::with_capacity(p.skill_ids.len());
        for &sid in &p.skill_ids {
            let cfg = self.skill_cfg(sid);
            let attrs = if is_active {
                Some(self.inspect_skill_attrs(pid, sid))
            } else {
                None
            };
            let damage_preview = if is_active {
                self.estimate_skill_damage(pid, sid, attrs.as_ref())
            } else {
                None
            };
            let vars: BTreeMap<String, i32> = p
                .skill_vars
                .get(&sid)
                .map(|m| m.iter().map(|(k, &v)| (k.clone(), v)).collect())
                .unwrap_or_default();
            let category = attrs
                .as_ref()
                .and_then(|a| a.get("category"))
                .map(|a| a.value)
                .unwrap_or(cfg.category);
            let type1 = attrs
                .as_ref()
                .and_then(|a| a.get("type1"))
                .map(|a| a.value)
                .unwrap_or(cfg.type1);
            skills.push(SkillViewState {
                id: cfg.id,
                name: cfg.name,
                flavor: cfg.flavor,
                tips: cfg.tips,
                category,
                is_ultimate: category == 80 || category == 81,
                type1,
                vars,
                attrs,
                damage_preview,
            });
        }

        let (type1, type2) = if is_active {
            (
                self.read_pet_attr(pid, "type1").value.max(1),
                self.read_pet_attr(pid, "type2").value.max(0),
            )
        } else {
            (p.type1, p.type2)
        };

        Some(PetViewState {
            pid: p.pid,
            team: p.team,
            position: p.position,
            monster_id: p.monster_id,
            name: p.name,
            sex: p.sex,
            type1,
            type2,
            level: p.init.level,
            character: self.character_cfg(p.init.character),
            alive: p.alive,
            can_switch,
            hp: p.hp,
            mhp: p.mhp,
            anger: p.anger,
            stages: StagesView {
                atk: p.atk_stage,
                def: p.def_stage,
                spk: p.spk_stage,
                spf: p.spf_stage,
                spd: p.spd_stage,
                hit: p.accuracy_stage,
                eva: p.evasion_stage,
            },
            feature,
            transform,
            emblems,
            items: p.items,
            buffs,
            stats,
            skills,
        })
    }

    pub fn get_view_state(&mut self) -> ViewState {
        let weather = if self.arena.weather_id > 0 {
            self.config_store
                .weathers_by_id
                .get(&self.arena.weather_id)
                .map(|w| SimpleMetaView {
                    id: w.id,
                    name: w.name.clone(),
                    flavor: w.flavor.clone(),
                    tips: w.tips.clone(),
                })
        } else {
            None
        };

        let mut teams = Vec::with_capacity(2);
        for t in [1, 2] {
            let pids: Vec<i32> = self
                .pets
                .iter()
                .filter(|p| p.team == t)
                .map(|p| p.pid)
                .collect();
            let active_pid = self.active_pid(t);
            let mut pet_views = Vec::with_capacity(pids.len());
            for &pid in &pids {
                if let Some(v) = self.build_pet_view_state(pid) {
                    pet_views.push(v);
                }
            }
            let active = active_pid.and_then(|apid| {
                pet_views.iter().find(|p| p.pid == apid).cloned()
            });
            let raw_bag: Vec<ItemInst> = self.team_items.get(&t).cloned().unwrap_or_default();
            let mut bag_items = Vec::with_capacity(raw_bag.len());
            for item in raw_bag {
                if item.count <= 0 {
                    continue;
                }
                let cfg = self.config_store.item(item.id);
                let mut enabled_targets = Vec::new();
                if let Some(apid) = active_pid {
                    if cfg.category == 4 && cfg.scope == 1 {
                        if self.read_item_attr(apid, item.id, apid, "enable").value > 0 {
                            enabled_targets.push(apid);
                        }
                    } else {
                        for &cand_pid in &pids {
                            if self
                                .read_item_attr(apid, item.id, cand_pid, "enable")
                                .value
                                > 0
                            {
                                enabled_targets.push(cand_pid);
                            }
                        }
                    }
                }
                bag_items.push(BagItemViewState {
                    id: item.id,
                    name: if cfg.name.is_empty() {
                        item.name
                    } else {
                        cfg.name
                    },
                    tips: cfg.tips,
                    category: cfg.category,
                    value: cfg.value,
                    scope: cfg.scope,
                    count: item.count,
                    enabled_targets,
                });
            }
            teams.push(TeamViewState {
                team: t,
                active,
                pets: pet_views,
                bag_items,
            });
        }

        ViewState {
            phase: self.phase,
            pending_faint_teams: self.pending_faint_teams.clone(),
            round: self.arena.round,
            turn: self.arena.turn,
            end: self.arena.end,
            seed: self.rng.initial_seed,
            rng_calls: self.rng.calls,
            action_count: self.action_history.len(),
            debug_modified: self.debug_modified,
            allow_items: self.arena.allow_items,
            weather,
            teams,
            turn_records: self.arena.turn_records.clone(),
            logs: self.logs.clone(),
        }
    }

    pub fn drain_unsynced_logs(&mut self) -> Vec<LogEntry> {
        self.drain_timeline_logs_internal()
    }

    pub fn drain_ui_timeline(&mut self) -> Vec<UiTimelineEvent> {
        let mut out = std::mem::take(&mut self.ui_timeline);
        let trailing = self.drain_timeline_logs_internal();
        if !trailing.is_empty() {
            if let Some(last) = out.last_mut() {
                last.engine_logs_mut().extend(trailing);
            }
        }
        out
    }

    // =========================================================================
    // Sandbox / Training Panel Debug Helpers
    // =========================================================================
    pub fn debug_set_hp(&mut self, pid: i32, hp: i32) {
        let info = if let Some(p) = self.pet_mut(pid) {
            p.hp = hp.min(p.mhp);
            p.alive = if p.hp > 0 { 1 } else { 0 };
            Some((p.name.clone(), p.hp, p.mhp))
        } else {
            None
        };
        if let Some((name, cur, mhp)) = info {
            self.debug_modified = true;
            self.invalidate_attr_cache();
            self.push_log("phase", format!("[沙盒] {} 体力调整为 {}/{}", name, cur, mhp));
        }
    }

    pub fn debug_set_anger(&mut self, pid: i32, anger: i32) {
        let info = if let Some(p) = self.pet_mut(pid) {
            p.anger = anger.clamp(0, 100);
            Some((p.name.clone(), p.anger))
        } else {
            None
        };
        if let Some((name, cur)) = info {
            self.debug_modified = true;
            self.invalidate_attr_cache();
            self.push_log("phase", format!("[沙盒] {} 怒气调整为 {}/100", name, cur));
        }
    }

    pub fn debug_set_stage(&mut self, pid: i32, attr: &str, val: i32) {
        let clamped = val.clamp(-6, 6);
        if let Some(p) = self.pet_mut(pid) {
            match attr {
                "atk" => p.atk_stage = clamped,
                "def" => p.def_stage = clamped,
                "spk" => p.spk_stage = clamped,
                "spf" => p.spf_stage = clamped,
                "spd" => p.spd_stage = clamped,
                "hit" => p.accuracy_stage = clamped,
                "eva" => p.evasion_stage = clamped,
                _ => return,
            }
            self.invalidate_attr_cache();
        }
    }

    pub fn debug_attach_buff(&mut self, pid: i32, buff_id: i32, opts: AttachBuffOpts) {
        if self.pet(pid).is_none() {
            return;
        }
        self.debug_modified = true;
        self.attach_buff(pid, buff_id, opts, Some(pid));
    }

    pub fn debug_remove_buff(&mut self, pid: i32, buff_id: i32) {
        if self.pet(pid).is_none() {
            return;
        }
        self.debug_modified = true;
        self.remove_buff(pid, buff_id);
    }

    pub fn debug_set_weather(&mut self, weather_id: i32) {
        self.debug_modified = true;
        self.arena.weather_id = weather_id;
        self.invalidate_attr_cache();
        let name = if weather_id > 0 {
            self.source_name(SourceKind::Weather, weather_id)
        } else {
            "无天气".to_string()
        };
        self.push_log("weather", format!("[沙盒] 天气切换为「{}」", name));
    }
}
