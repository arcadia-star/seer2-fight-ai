use crate::ast::ArrowBody;
use crate::compiler::{CompiledBlock, GateGuard};
use crate::config::{BuffCfg, CharacterCfg, ItemCfg, MonsterCfg, SkillCfg, SourceKind};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BattlePhase {
    #[serde(rename = "init")]
    Init,
    #[serde(rename = "waiting_input")]
    WaitingInput,
    #[serde(rename = "waiting_faint_switch")]
    WaitingFaintSwitch,
    #[serde(rename = "ended")]
    Ended,
}

impl BattlePhase {
    pub fn as_str(self) -> &'static str {
        match self {
            BattlePhase::Init => "init",
            BattlePhase::WaitingInput => "waiting_input",
            BattlePhase::WaitingFaintSwitch => "waiting_faint_switch",
            BattlePhase::Ended => "ended",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BattleAction {
    Skill {
        #[serde(rename = "skillId", default)]
        skill_id: i32,
        #[serde(rename = "targetPid", default)]
        target_pid: i32,
    },
    Switch {
        #[serde(rename = "toPid", default)]
        to_pid: i32,
    },
    UseItem {
        #[serde(rename = "itemId", default)]
        item_id: i32,
        #[serde(rename = "targetPid", default)]
        target_pid: i32,
    },
    Pass,
}

impl Default for BattleAction {
    fn default() -> Self {
        BattleAction::Pass
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatBlock {
    #[serde(default)]
    pub hp: i32,
    #[serde(default)]
    pub atk: i32,
    #[serde(default)]
    pub def: i32,
    #[serde(default)]
    pub spk: i32,
    #[serde(default)]
    pub spf: i32,
    #[serde(default)]
    pub spd: i32,
}

impl StatBlock {
    pub fn filled(v: i32) -> Self {
        Self {
            hp: v,
            atk: v,
            def: v,
            spk: v,
            spf: v,
            spd: v,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PetInit {
    pub hp: i32,
    pub mhp: i32,
    pub level: i32,
    pub height: i32,
    pub weight: i32,
    pub character: i32,
    pub iv: StatBlock,
    pub ev: StatBlock,
    pub specific_atk: Option<i32>,
    pub specific_def: Option<i32>,
    pub specific_spk: Option<i32>,
    pub specific_spf: Option<i32>,
    pub specific_spd: Option<i32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachBuffOpts {
    #[serde(default)]
    pub round: Option<i32>,
    #[serde(default)]
    pub count: Option<i32>,
    #[serde(default)]
    pub point: Option<i32>,
    #[serde(default)]
    pub value: Option<i32>,
    #[serde(default)]
    pub round_op: Option<String>,
    #[serde(default)]
    pub count_op: Option<String>,
    #[serde(default)]
    pub point_op: Option<String>,
    #[serde(default)]
    pub value_op: Option<String>,
    #[serde(default)]
    pub side_effect: i32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumeBuffOpts {
    #[serde(default)]
    pub count: Option<i32>,
    #[serde(default)]
    pub point: Option<i32>,
}

fn default_one_i32() -> i32 {
    1
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformOpts {
    pub monster_id: i32,
    #[serde(default)]
    pub keep_skills: i32,
    #[serde(default)]
    pub keep_feature: i32,
    #[serde(default = "default_one_i32")]
    pub keep_emblems: i32,
    #[serde(default)]
    pub keep_hp_mode: i32,
    #[serde(default = "default_one_i32")]
    pub keep_stages: i32,
    #[serde(default = "default_one_i32")]
    pub keep_buffs: i32,
    #[serde(default = "default_one_i32")]
    pub keep_transform: i32,
}

#[derive(Debug, Clone)]
pub struct BuffInst {
    pub instance_id: u64,
    pub id: i32,
    pub name: String,
    pub elapse: i32,
    pub default_round: i32,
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
    pub source_pid: i32,
    pub round: i32,
    pub count: i32,
    pub point: i32,
    pub value: i32,
    pub vars: HashMap<String, i32>,
    pub removed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemInst {
    pub id: i32,
    pub name: String,
    pub count: i32,
}

#[derive(Debug, Clone, Default)]
pub struct PetEntrySnapshot {
    pub hp: i32,
    pub anger: i32,
    pub atk_stage: i32,
    pub def_stage: i32,
    pub spk_stage: i32,
    pub spf_stage: i32,
    pub spd_stage: i32,
    pub accuracy_stage: i32,
    pub evasion_stage: i32,
}

#[derive(Debug, Clone)]
pub struct PetState {
    pub pid: i32,
    pub team: i32,
    pub position: i32,
    pub monster_id: i32,
    pub name: String,
    pub sex: i32,
    pub type1: i32,
    pub type2: i32,
    pub feature_id: i32,
    pub transform_id: i32,
    pub emblems: Vec<i32>,
    pub items: Vec<ItemInst>,
    pub skill_ids: Vec<i32>,
    pub skill_vars: HashMap<i32, HashMap<String, i32>>,
    pub vars: HashMap<String, i32>,
    pub buffs: Vec<BuffInst>,
    pub alive: i32,
    pub hp: i32,
    pub mhp: i32,
    pub anger: i32,
    pub atk_stage: i32,
    pub def_stage: i32,
    pub spk_stage: i32,
    pub spf_stage: i32,
    pub spd_stage: i32,
    pub accuracy_stage: i32,
    pub evasion_stage: i32,
    pub selected_skill_id: i32,
    pub selected_target_pid: i32,
    pub init: PetInit,
    pub entry: PetEntrySnapshot,
}

impl PetState {
    pub fn capture_entry_snapshot(&mut self) {
        self.entry = PetEntrySnapshot {
            hp: self.hp,
            anger: self.anger,
            atk_stage: self.atk_stage,
            def_stage: self.def_stage,
            spk_stage: self.spk_stage,
            spf_stage: self.spf_stage,
            spd_stage: self.spd_stage,
            accuracy_stage: self.accuracy_stage,
            evasion_stage: self.evasion_stage,
        };
    }
}

#[derive(Debug, Clone)]
pub struct AppearedRecord {
    pub round: i32,
    pub pid: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    pub round: i32,
    pub turn: i32,
    pub move_pid: i32,
    pub enemy_pid: i32,
    pub skill: i32,
    pub selected_skill: i32,
    pub category: i32,
    pub attack_damage: i32,
    pub damage: i32,
    pub hit: i32,
    pub combo: i32,
    pub critical: i32,
    pub type_rate: i32,
    pub anger_cost: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveRecord {
    pub round: i32,
    pub turn: i32,
    pub move_index: i32,
    pub move_count: i32,
    pub move_pid: i32,
    pub enemy_pid: i32,
    pub skill: i32,
    pub selected_skill: i32,
    pub category: i32,
    pub attack_damage: i32,
    pub damage: i32,
    pub hit: i32,
    pub combo: i32,
    pub critical: i32,
    pub type_rate: i32,
    pub anger_cost: i32,
}

#[derive(Debug, Clone)]
pub struct HurtRecord {
    pub target_pid: i32,
    pub source_pid: i32,
    pub source_buff_id: i32,
    pub channel: String,
    pub category: i32,
    pub pet_types: Vec<i32>,
    pub critical: i32,
    pub damage: i32,
    pub blocked: i32,
    pub shield_blocked: i32,
}

#[derive(Debug, Clone)]
pub struct EffectSource {
    pub kind: SourceKind,
    pub id: i32,
    pub pid: i32,
}

#[derive(Debug, Clone)]
pub struct ArenaState {
    pub round: i32,
    pub turn: i32,
    pub allow_items: bool,
    pub weather_id: i32,
    pub end: i32,
    pub next_move_pid: i32,
    pub appeared_records: Vec<AppearedRecord>,
    pub turn_records: Vec<TurnRecord>,
    pub current_turn_record: Option<TurnRecord>,
    pub move_records: Vec<MoveRecord>,
    pub current_move_record: Option<MoveRecord>,
    pub event_records: Vec<HurtRecord>,
    pub source_stack: Vec<EffectSource>,
}

#[derive(Debug, Clone)]
pub struct ActionContextData {
    pub user_pid: i32,
    pub id: i32,
    pub category: i32,
    pub pet_type: i32,
    pub ultimate: i32,
    pub default_combo: i32,
}

#[derive(Debug, Clone)]
pub struct ActionEventData {
    pub target_pid: i32,
    pub skill_id: i32,
    pub blocked: i32,
}

#[derive(Debug, Clone)]
pub struct ActiveSkillAction {
    pub pid: i32,
    pub skill_id: i32,
    pub log_name: String,
}

#[derive(Debug, Clone)]
pub struct DamageItem {
    pub source_pid: i32,
    pub target_pid: i32,
    pub source_buff_id: i32,
    pub source_label: String,
    pub channel: String,
    pub category: i32,
    pub pet_types: Vec<i32>,
    pub critical: i32,
    pub ignore_shield: i32,
    pub type_rate: i32,
    pub reflected: i32,
    pub split: i32,
    pub side_effect: i32,
    pub non_lethal: i32,
    pub base_damage: f64,
}

#[derive(Debug, Clone)]
pub struct EventSkillData {
    pub id: i32,
    pub category: i32,
    pub pet_type: i32,
    pub ultimate: i32,
}

#[derive(Debug, Clone)]
pub struct EventBuffData {
    pub id: i32,
    pub target_pid: i32,
    pub source_pid: i32,
    pub before_round: i32,
    pub before_count: i32,
    pub before_point: i32,
    pub before_value: i32,
    pub round: i32,
    pub count: i32,
    pub point: i32,
    pub value: i32,
    pub max_count: i32,
    pub max_point: i32,
    pub reason: String,
    pub abnormal: i32,
    pub negative: i32,
    pub side_effect: i32,
    pub elapse: i32,
    pub polarity: i32,
    pub dispellable: i32,
    pub copyable: i32,
    pub shield: i32,
}

#[derive(Debug, Clone)]
pub struct EventDamageData {
    pub source_pid: i32,
    pub target_pid: i32,
    pub source_buff_id: i32,
    pub channel: String,
    pub category: i32,
    pub pet_types: Vec<i32>,
    pub critical: i32,
    pub ignore_shield: i32,
    pub pierced_shield: i32,
    pub type_rate: i32,
    pub shield_blocked: i32,
    pub reflected: i32,
    pub split: i32,
    pub side_effect: i32,
    pub non_lethal: i32,
    pub base_damage: i32,
    pub raw_damage: i32,
    pub damage: i32,
    pub actual_damage: i32,
}

#[derive(Debug, Clone)]
pub struct EventStateChangeData {
    pub attr: String,
    pub before: i32,
    pub source_pid: i32,
    pub amount: i32,
    pub side_effect: i32,
    pub transferred: i32,
}

#[derive(Debug, Clone)]
pub struct EventPetChangeData {
    pub prev_pid: Option<i32>,
    pub next_pid: Option<i32>,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct EventItemData {
    pub id: i32,
    pub category: i32,
    pub target_pid: i32,
}

#[derive(Debug, Clone)]
pub struct BuffCtxData {
    pub owner_pid: i32,
    pub instance_id: u64,
    pub id: i32,
    pub name: String,
    pub elapse: i32,
    pub default_round: i32,
    pub round_merge: String,
    pub count_merge: String,
    pub point_merge: String,
    pub value_merge: String,
    pub polarity: i32,
    pub dispellable: i32,
    pub copyable: i32,
    pub shield: i32,
    pub source_pid: i32,
    pub snapshot_max_count: Option<i32>,
    pub snapshot_max_point: Option<i32>,
    pub snapshot_round: Option<i32>,
    pub snapshot_count: Option<i32>,
    pub snapshot_point: Option<i32>,
    pub snapshot_value: Option<i32>,
    pub snapshot_vars: Option<HashMap<String, i32>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttrOp {
    Add,
    Sub,
    Set,
    Mul,
    Nlt,
    Ngt,
    Final,
    AddPct,
    SubPct,
}

impl AttrOp {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "add" => Some(AttrOp::Add),
            "sub" => Some(AttrOp::Sub),
            "set" => Some(AttrOp::Set),
            "mul" => Some(AttrOp::Mul),
            "nlt" => Some(AttrOp::Nlt),
            "ngt" => Some(AttrOp::Ngt),
            "final" => Some(AttrOp::Final),
            "addPct" => Some(AttrOp::AddPct),
            "subPct" => Some(AttrOp::SubPct),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            AttrOp::Add => "add",
            AttrOp::Sub => "sub",
            AttrOp::Set => "set",
            AttrOp::Mul => "mul",
            AttrOp::Nlt => "nlt",
            AttrOp::Ngt => "ngt",
            AttrOp::Final => "final",
            AttrOp::AddPct => "addPct",
            AttrOp::SubPct => "subPct",
        }
    }

    pub fn apply(self, cur: f64, val: f64) -> f64 {
        match self {
            AttrOp::Add => cur + val,
            AttrOp::Sub => cur - val,
            AttrOp::Set => val,
            AttrOp::Mul => cur * val,
            AttrOp::Nlt => cur.max(val),
            AttrOp::Ngt => cur.min(val),
            AttrOp::Final => val,
            AttrOp::AddPct => cur * (100.0 + val) / 100.0,
            AttrOp::SubPct => cur * (100.0 - val).max(0.0) / 100.0,
        }
    }

    pub fn apply_range(self, cur_min: f64, cur_max: f64, op_min: f64, op_max: f64) -> (f64, f64) {
        let v1 = self.apply(cur_min, op_min);
        let v2 = self.apply(cur_min, op_max);
        let v3 = self.apply(cur_max, op_min);
        let v4 = self.apply(cur_max, op_max);
        let lo = v1.min(v2).min(v3).min(v4);
        let hi = v1.max(v2).max(v3).max(v4);
        (lo, hi)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(untagged)]
pub enum NumVal {
    Int(i32),
    Float(f64),
}

impl NumVal {
    pub fn display_operand(op: AttrOp, operand: f64) -> Self {
        if op == AttrOp::Mul && operand.is_finite() && (operand.fract().abs() > 1e-9) {
            let rounded = (operand * 100.0).round() / 100.0;
            if rounded.fract().abs() <= 1e-9 {
                NumVal::Int(rounded as i32)
            } else {
                NumVal::Float(rounded)
            }
        } else {
            NumVal::Int(operand.floor() as i32)
        }
    }

    pub fn to_display_string(self) -> String {
        match self {
            NumVal::Int(i) => i.to_string(),
            NumVal::Float(f) => {
                let s = format!("{:.2}", f);
                s.trim_end_matches('0').trim_end_matches('.').to_string()
            }
        }
    }
}

pub fn format_modifier_value(op: AttrOp, value: Option<NumVal>, is_lazy: bool, settled: bool) -> String {
    let val_str = if is_lazy && !settled {
        "?".to_string()
    } else {
        match value {
            Some(v) => v.to_display_string(),
            None => "?".to_string(),
        }
    };
    match op {
        AttrOp::Add => format!("add {}", val_str),
        AttrOp::Sub => format!("sub {}", val_str),
        AttrOp::Set => format!("set {}", val_str),
        AttrOp::Mul => format!("mul {}", val_str),
        AttrOp::Nlt => format!("nlt {}", val_str),
        AttrOp::Ngt => format!("ngt {}", val_str),
        AttrOp::Final => format!("final {}", val_str),
        AttrOp::AddPct => format!("addPct {}%", val_str),
        AttrOp::SubPct => format!("subPct {}%", val_str),
    }
}

pub fn format_predicted_modifier_value(
    op: AttrOp,
    value: Option<NumVal>,
    value_min: Option<NumVal>,
    value_max: Option<NumVal>,
    chance: Option<i32>,
) -> String {
    let val_str = match (value_min, value_max) {
        (Some(lo), Some(hi)) => format!("~{}~{}", lo.to_display_string(), hi.to_display_string()),
        _ => match value {
            Some(v) => format!("~{}", v.to_display_string()),
            None => "?".to_string(),
        },
    };
    let base = match op {
        AttrOp::Add => format!("add {}", val_str),
        AttrOp::Sub => format!("sub {}", val_str),
        AttrOp::Set => format!("set {}", val_str),
        AttrOp::Mul => format!("mul {}", val_str),
        AttrOp::Nlt => format!("nlt {}", val_str),
        AttrOp::Ngt => format!("ngt {}", val_str),
        AttrOp::Final => format!("final {}", val_str),
        AttrOp::AddPct => format!("addPct {}%", val_str),
        AttrOp::SubPct => format!("subPct {}%", val_str),
    };
    match chance {
        Some(c) => format!("{} ({}%)", base, c),
        None => base,
    }
}

#[derive(Debug, Clone, Copy)]
pub enum PreviewEvalResult {
    Aborted,
    Inactive,
    Value { val: f64, chance: Option<i32> },
    Range { lo: f64, hi: f64, chance: Option<i32> },
}

pub fn make_source_label(kind: SourceKind, name: &str) -> String {
    format!("{}：{}", kind.cn_label(), name)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttrModifierRecord {
    pub op: String,
    pub value: Option<NumVal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_min: Option<NumVal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_max: Option<NumVal>,
    pub is_lazy: bool,
    pub settled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub predicted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chance: Option<i32>,
    pub active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_clamp: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition_passed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    pub source_kind: String,
    pub source_id: i32,
    pub source_name: String,
    pub source_label: String,
    pub description: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub formatted: String,
}

#[derive(Debug, Clone)]
pub struct Candidate {
    pub block: Arc<CompiledBlock>,
    pub owner_pid: Option<i32>,
    pub self_pid: Option<i32>,
    pub oppo_pid: Option<i32>,
    pub event_target_pid: Option<i32>,
    pub skill_id: Option<i32>,
    pub buff_ctx: Option<BuffCtxData>,
    pub instance_key: String,
    pub source_obj: EffectSource,
}

#[derive(Debug, Clone)]
pub struct BlockEnv {
    pub self_pid: Option<i32>,
    pub oppo_pid: Option<i32>,
    pub owner_pid: Option<i32>,
    pub event_target_pid: Option<i32>,
    pub skill_id: Option<i32>,
    pub buff_ctx: Option<BuffCtxData>,
    pub event_skill: Option<EventSkillData>,
    pub event_buff: Option<EventBuffData>,
    pub event_damage: Option<EventDamageData>,
    pub event_state_change: Option<EventStateChangeData>,
    pub event_pet_change: Option<EventPetChangeData>,
    pub event_item: Option<EventItemData>,
    pub has_action_event: bool,
    pub source_obj: EffectSource,
    pub gate_value: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct ClosureData {
    pub params: Vec<String>,
    pub body: Arc<ArrowBody>,
    pub captured_scopes: Vec<HashMap<String, Value>>,
    pub block_env: Arc<BlockEnv>,
}

#[derive(Debug, Clone)]
pub struct AttrReg {
    pub op: AttrOp,
    pub amount: Option<f64>,
    pub value_fn: Option<ClosureData>,
    pub lazy_fn: Option<ClosureData>,
    pub preview_fn: Option<ClosureData>,
    pub condition_fn: Option<ClosureData>,
    pub description: String,
    pub is_lazy: bool,
    pub side_effect: i32,
}

#[derive(Debug, Clone)]
pub struct SettledGateRecord {
    pub ok: bool,
    pub value: f64,
    pub reason: String,
}

#[derive(Debug, Clone, Copy)]
pub enum GatePreviewResult {
    Aborted,
    Known {
        ok: bool,
        value_min: f64,
        value_max: f64,
        chance: Option<i32>,
    },
}

#[derive(Debug, Clone)]
pub struct PendingLazyEntry {
    pub entry_key: String,
    pub scope_key: String,
    pub cand: Candidate,
    pub reg: Option<AttrReg>,
    pub gate_guard: Option<GateGuard>,
    pub cur_before: f64,
    pub source_label: String,
    pub event_skill: EventSkillData,
}

#[derive(Debug, Clone)]
pub struct SettledLazyRecord {
    pub ok: bool,
    pub value: f64,
    pub reason: String,
    pub op: AttrOp,
    pub source_kind: SourceKind,
    pub source_id: i32,
    pub source_name: String,
    pub source_label: String,
    pub description: String,
}

#[derive(Debug, Clone)]
pub struct AttrCalcResult {
    pub value: i32,
    pub min_value: Option<i32>,
    pub max_value: Option<i32>,
    pub base: i32,
    pub modifiers: Vec<AttrModifierRecord>,
    pub has_pending_lazy: bool,
    pub pending_lazy: Vec<PendingLazyEntry>,
}

#[derive(Debug, Clone)]
pub enum AttrCacheEntry {
    Computing { current: f64 },
    Final(AttrCalcResult),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: u64,
    pub round: i32,
    pub turn: i32,
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct BuffProtocolSnapshot {
    pub id: i32,
    pub elapse: i32,
    pub round: i32,
    pub count: i32,
    pub point: i32,
    pub value: i32,
}

#[derive(Debug, Clone)]
pub struct PetProtocolSnapshot {
    pub battle_pid: i32,
    pub team: i32,
    pub position: i32,
    pub hp: i32,
    pub mhp: i32,
    pub anger: i32,
    pub alive: i32,
    pub atk_stage: i32,
    pub def_stage: i32,
    pub spk_stage: i32,
    pub spf_stage: i32,
    pub spd_stage: i32,
    pub buffs: Vec<BuffProtocolSnapshot>,
}

#[derive(Debug, Clone)]
pub struct TurnSnapshot {
    pub round: i32,
    pub turn: i32,
    pub actor_battle_pid: i32,
    pub skill_id: i32,
    pub critical: i32,
    pub type_rate: i32,
    pub combo: i32,
    pub changed_hp: i32,
    pub hit: i32,
    pub pre_left_anger: Option<(i32, i32)>,
    pub pre_right_anger: Option<(i32, i32)>,
    pub left_active: Option<PetProtocolSnapshot>,
    pub right_active: Option<PetProtocolSnapshot>,
}

pub const EXTRA_HP_KIND_HEAL: u8 = 0;
pub const EXTRA_HP_KIND_DIRECT_LOSS: u8 = 1;
pub const EXTRA_HP_KIND_FIXED: u8 = 2;
pub const EXTRA_HP_KIND_PERCENT: u8 = 3;
pub const EXTRA_HP_KIND_PURE: u8 = 4;
pub const EXTRA_HP_KIND_BUFF: u8 = 5;
pub const EXTRA_HP_KIND_RECOIL: u8 = 6;
pub const EXTRA_HP_KIND_REFLECT: u8 = 7;
pub const EXTRA_HP_KIND_SPLIT: u8 = 8;

pub const TIMELINE_PHASE_TURN: u8 = 1;
pub const TIMELINE_PHASE_ROUND_END: u8 = 2;
pub const TIMELINE_PHASE_ROUND_START: u8 = 3;

pub const SYNC_REASON_TURN_END: u8 = 1;
pub const SYNC_REASON_ROUND_END: u8 = 2;
pub const SYNC_REASON_ROUND_START: u8 = 3;
pub const SYNC_REASON_SWITCH: u8 = 4;
pub const SYNC_REASON_ITEM: u8 = 5;
pub const SYNC_REASON_TRANSFORM: u8 = 6;

#[derive(Debug, Clone)]
pub struct ExtraHpRecord {
    pub battle_pid: i32,
    pub change_hp: i32,
    pub hp: i32,
    pub mhp: i32,
    pub kind: u8,
    pub source_buff_id: i32,
    pub label: String,
    pub phase: u8,
}

#[derive(Debug, Clone)]
pub struct StateSyncSnapshot {
    pub reason: u8,
    pub round: i32,
    pub weather_id: i32,
    pub pets: Vec<PetProtocolSnapshot>,
}

#[derive(Debug, Clone)]
pub enum BattleTimelineEvent {
    Position {
        left: Vec<(i32, i32)>,
        right: Vec<(i32, i32)>,
    },
    TurnSkill(TurnSnapshot),
    ExtraHp(ExtraHpRecord),
    StateSync(StateSyncSnapshot),
}

/// Dynamic DSL runtime value (`Send + Sync`, zero borrowed references).
#[derive(Debug, Clone)]
pub enum Value {
    Num(f64),
    Bool(bool),
    Str(String),
    Null,
    PetRef(i32),
    PetInitRef(i32),
    PetInitIvRef(i32),
    PetInitEvRef(i32),
    PetEntryRef(i32),
    SkillViewRef { pid: i32, skill_id: i32 },
    BuffViewRef { pid: i32, buff_id: i32 },
    ItemViewRef { pid: i32, item_id: i32 },
    SkillVarsRef { pid: i32, skill_id: i32 },
    PetVarsRef { pid: i32 },
    BuffVarsInstRef { pid: i32, inst_id: u64 },
    BuffVarsByIdRef { pid: i32, buff_id: i32 },
    BuffVarsSnapshot(HashMap<String, i32>),
    SkillCtx { pid: i32, skill_id: i32 },
    BuffCtx(BuffCtxData),
    EventSkill(EventSkillData),
    EventBuff(EventBuffData),
    EventDamage(EventDamageData),
    EventStateChange(EventStateChangeData),
    EventPetChange(EventPetChangeData),
    EventItem(EventItemData),
    CurrentAction,
    ActionEvent,
    Arena,
    CurrentTurnRecord,
    TurnRecord(TurnRecord),
    CurrentMoveRecord,
    MoveRecord(MoveRecord),
    AppearedRecord(AppearedRecord),
    HurtRecord(HurtRecord),
    SourceEntry(EffectSource),
    Config,
    MonsterCfg(MonsterCfg),
    SkillCfg(SkillCfg),
    BuffCfg(BuffCfg),
    CharacterCfg(CharacterCfg),
    ItemCfg(ItemCfg),
    Arr(Vec<Value>),
    Obj(HashMap<String, Value>),
    Closure(ClosureData),
}

impl Value {
    pub fn as_f64(&self) -> f64 {
        match self {
            Value::Num(n) => {
                if n.is_nan() {
                    0.0
                } else {
                    *n
                }
            }
            Value::Bool(b) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            Value::Str(s) => s.trim().parse::<f64>().unwrap_or(0.0),
            _ => 0.0,
        }
    }

    pub fn as_i32(&self) -> i32 {
        self.as_f64().floor() as i32
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn is_truthy(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Num(n) => *n != 0.0 && !n.is_nan(),
            Value::Str(s) => !s.is_empty(),
            _ => true,
        }
    }

    pub fn eq_val(&self, other: &Value) -> bool {
        match (self, other) {
            (Value::Null, Value::Null) => true,
            (Value::Num(a), Value::Num(b)) => a == b || (a - b).abs() < 1e-9,
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Bool(a), Value::Num(b)) => (if *a { 1.0 } else { 0.0 }) == *b,
            (Value::Num(a), Value::Bool(b)) => *a == (if *b { 1.0 } else { 0.0 }),
            (Value::Str(a), Value::Str(b)) => a == b,
            (Value::PetRef(a), Value::PetRef(b)) => a == b,
            _ => false,
        }
    }
}
