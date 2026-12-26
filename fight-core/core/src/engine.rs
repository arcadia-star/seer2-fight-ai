use crate::compiler::{CompiledBlock, CompiledGate, CompiledSource, CompiledWorkspace, GateGuard, GateScope};
use crate::config::{
    BuffCfg, CharacterCfg, ConfigFallback, DslConfigStore, MonsterCfg, SkillCfg, SourceKind,
};
use crate::eval::{eval_closure, eval_program, EvalFrame};
use crate::model::{
    ActionContextData, ActionEventData, ActiveSkillAction, AppearedRecord, AttachBuffOpts,
    AttrCacheEntry, AttrCalcResult, AttrModifierRecord, AttrOp, AttrReg, BattleAction, BattlePhase,
    BattleTimelineEvent, BlockEnv, BuffCtxData, BuffInst, BuffProtocolSnapshot, Candidate,
    ClosureData, ConsumeBuffOpts, DamageItem, EffectSource, EventBuffData, EventDamageData,
    EventItemData, EventPetChangeData, EventSkillData, EventStateChangeData, ExtraHpRecord,
    GatePreviewResult, HurtRecord, ItemInst, LogEntry, MoveRecord, NumVal, PendingLazyEntry,
    PetInit, PetProtocolSnapshot, PetState, PreviewEvalResult, SettledGateRecord,
    SettledLazyRecord, StatBlock,
    StateSyncSnapshot, TransformOpts, TurnRecord, TurnSnapshot, Value,
    EXTRA_HP_KIND_BUFF, EXTRA_HP_KIND_DIRECT_LOSS, EXTRA_HP_KIND_FIXED, EXTRA_HP_KIND_HEAL,
    EXTRA_HP_KIND_PERCENT, EXTRA_HP_KIND_PURE, EXTRA_HP_KIND_RECOIL, EXTRA_HP_KIND_REFLECT,
    EXTRA_HP_KIND_SPLIT, SYNC_REASON_ITEM, SYNC_REASON_ROUND_END, SYNC_REASON_ROUND_START,
    SYNC_REASON_SWITCH, SYNC_REASON_TRANSFORM, SYNC_REASON_TURN_END, TIMELINE_PHASE_ROUND_END,
    TIMELINE_PHASE_ROUND_START, TIMELINE_PHASE_TURN, format_modifier_value,
    format_predicted_modifier_value, make_source_label,
};
use crate::rng::DeterministicRng;
use crate::view::{BattleSetup, ReplayActionRecord, UiMoveHpChange, UiTimelineEvent};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

const DAMAGE_STAGES: [&str; 8] = [
    "calculate",
    "split",
    "immune",
    "nullify",
    "absorb",
    "shield",
    "survive",
    "apply",
];

fn default_hurt_category(channel: &str) -> i32 {
    match channel {
        "attack" => 1,
        "fixed" => 21,
        "percent" => 22,
        "pure" => 23,
        "buff" => 26,
        "recoil" => 25,
        "reflect" => 21,
        _ => 21,
    }
}

fn state_attr_label(attr: &str) -> &str {
    match attr {
        "hp" => "体力",
        "anger" => "怒气",
        "atk" => "物攻",
        "def" => "物防",
        "spk" => "特攻",
        "spf" => "特防",
        "spd" => "速度",
        "hit" => "命中",
        "eva" => "闪避",
        other => other,
    }
}

fn damage_channel_label(channel: &str) -> String {
    match channel {
        "attack" => "攻击伤害".to_string(),
        "buff" => "印记伤害".to_string(),
        "fixed" => "固定伤害".to_string(),
        "percent" => "百分比伤害".to_string(),
        "pure" => "真实伤害".to_string(),
        "recoil" => "反噬伤害".to_string(),
        "reflect" => "弹伤".to_string(),
        other => format!("{}伤害", other),
    }
}

fn apply_buff_merge(cur: i32, incoming: i32, op: &str) -> i32 {
    match op {
        "set" => incoming,
        "nlt" => cur.max(incoming),
        _ => cur + incoming,
    }
}

fn format_buff_summary_parts(
    count: i32,
    point: i32,
    value: i32,
    round: i32,
    elapse: i32,
    prev: Option<(i32, i32, i32, i32)>,
) -> String {
    let mut parts = Vec::new();
    if let Some((pc, pp, pv, pr)) = prev {
        if count != pc || count > 0 {
            parts.push(format!("个数 {}→{}", pc, count));
        }
        if point != pp || point != 0 {
            parts.push(format!("点数 {}→{}", pp, point));
        }
        if value != pv || value != 0 {
            parts.push(format!("数值 {}→{}", pv, value));
        }
        if elapse != 0 && round != pr {
            parts.push(format!("回合 {}→{}", pr, round));
        }
    } else {
        if count > 0 {
            parts.push(format!("个数 {}", count));
        }
        if point != 0 {
            parts.push(format!("点数 {}", point));
        }
        if value != 0 {
            parts.push(format!("数值 {}", value));
        }
        if elapse == 0 {
            parts.push("永久".to_string());
        } else if round > 0 {
            parts.push(format!("回合 {}", round));
        }
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("（{}）", parts.join("，"))
    }
}

fn is_round_scoped_skill_attr(attr: &str) -> bool {
    matches!(attr, "enable" | "priority" | "anger")
}

fn is_turn_scoped_skill_attr(attr: &str) -> bool {
    matches!(attr, "moveCount")
}

#[derive(Debug, Clone)]
pub struct PetSetupSpec {
    pub monster_id: i32,
    pub name: Option<String>,
    pub level: i32,
    pub character: i32,
    pub height: i32,
    pub weight: i32,
    pub sex: i32,
    pub hp: i32,
    pub mhp: i32,
    pub iv: StatBlock,
    pub ev: StatBlock,
    pub skill_ids: Vec<i32>,
    pub feature_id: Option<i32>,
    pub transform_id: Option<i32>,
    pub emblems: Option<Vec<i32>>,
    pub items: Vec<(i32, i32)>,
    pub specific_atk: Option<i32>,
    pub specific_def: Option<i32>,
    pub specific_spk: Option<i32>,
    pub specific_spf: Option<i32>,
    pub specific_spd: Option<i32>,
}

#[derive(Debug, Clone)]
struct HpLossCapture {
    pid: i32,
    lost: i32,
    hp_changed: bool,
    before: i32,
    after: i32,
    anger_changed: bool,
    anger_before: i32,
    anger_after: i32,
    anger_gain: i32,
}

#[derive(Debug, Clone)]
struct PendingMoveEmit {
    emitted: bool,
    side: i32,
    actor_name: String,
    skill_id: i32,
    skill_name: String,
    category: i32,
    pre_anger: i32,
    post_cost_anger: i32,
    damages: Vec<i32>,
    hp_changes: Vec<UiMoveHpChange>,
}

#[derive(Debug)]
struct OwnedSourceEntry {
    src: Arc<CompiledSource>,
    kind: SourceKind,
    instance_id: u64,
    buff_ctx: Option<BuffCtxData>,
    source_obj: EffectSource,
}

pub struct BattleEngine {
    pub config_store: Arc<DslConfigStore>,
    pub compiled: Arc<CompiledWorkspace>,
    pub config_fallback: Option<Arc<dyn ConfigFallback>>,
    pub rng: DeterministicRng,

    pub arena: crate::model::ArenaState,
    pub pets: Vec<PetState>,
    pub team_items: HashMap<i32, Vec<ItemInst>>,
    pub consumed_bag_items: Vec<(i32, i32)>,
    pub phase: BattlePhase,
    pub pending_faint_teams: Vec<i32>,
    pub initialized: bool,
    pub game_end_fired: bool,
    pub read_only_aborted: bool,

    // Setup / replay / sandbox metadata
    pub initial_setup: Option<BattleSetup>,
    pub action_history: Vec<ReplayActionRecord>,
    pub debug_modified: bool,

    next_instance_id: u64,
    active_instances: HashSet<String>,
    damage_queue: VecDeque<DamageItem>,
    draining_damage_queue: bool,
    pub(crate) current_damage_ctx: Option<DamageItem>,
    pub current_action: Option<ActionContextData>,
    pub current_action_event: Option<ActionEventData>,
    pub(crate) active_skill_for_action: Option<ActiveSkillAction>,
    replaying_skills: HashSet<i32>,
    last_hp_loss_capture: Option<HpLossCapture>,
    current_executing_source: Option<EffectSource>,

    // AttrPipeline state (read-only + two-phase lazy cache)
    attr_cache: HashMap<String, AttrCacheEntry>,
    attr_init_stack: HashSet<String>,
    attr_cycle_hit: bool,
    read_only_depth: usize,
    settled_lazy: HashMap<String, SettledLazyRecord>,
    settled_by_scope: HashMap<String, Vec<String>>,
    settled_gates: HashMap<String, SettledGateRecord>,
    settled_gates_by_scope: HashMap<String, Vec<String>>,

    // Protocol timeline (for seer2-next-server)
    pub round_turn_snapshots: Vec<TurnSnapshot>,
    pub timeline: Vec<BattleTimelineEvent>,
    timeline_phase: u8,
    capture_post_primary_attack: Option<Option<(Option<PetProtocolSnapshot>, Option<PetProtocolSnapshot>)>>,

    // FightUI timeline & structured logs (for battle-engine WASM / UI)
    pub record_ui_timeline: bool,
    pub ui_timeline: Vec<UiTimelineEvent>,
    pending_move_emit: Option<PendingMoveEmit>,
    pub logs: Vec<LogEntry>,
    next_log_id: u64,
    timeline_log_cursor: usize,
}

impl BattleEngine {
    pub fn new(
        config_store: Arc<DslConfigStore>,
        compiled: Arc<CompiledWorkspace>,
        config_fallback: Option<Arc<dyn ConfigFallback>>,
        seed: u32,
        weather_id: i32,
        left_pets: &[PetSetupSpec],
        right_pets: &[PetSetupSpec],
    ) -> Self {
        let mut engine = Self {
            config_store,
            compiled,
            config_fallback,
            rng: DeterministicRng::new(seed),
            arena: crate::model::ArenaState {
                round: 0,
                turn: 0,
                allow_items: true,
                weather_id,
                end: 0,
                next_move_pid: 0,
                appeared_records: Vec::new(),
                turn_records: Vec::new(),
                current_turn_record: None,
                move_records: Vec::new(),
                current_move_record: None,
                event_records: Vec::new(),
                source_stack: Vec::new(),
            },
            pets: Vec::new(),
            team_items: HashMap::new(),
            consumed_bag_items: Vec::new(),
            phase: BattlePhase::Init,
            pending_faint_teams: Vec::new(),
            initialized: false,
            game_end_fired: false,
            read_only_aborted: false,
            initial_setup: None,
            action_history: Vec::new(),
            debug_modified: false,
            next_instance_id: 1,
            active_instances: HashSet::new(),
            damage_queue: VecDeque::new(),
            draining_damage_queue: false,
            current_damage_ctx: None,
            current_action: None,
            current_action_event: None,
            active_skill_for_action: None,
            replaying_skills: HashSet::new(),
            last_hp_loss_capture: None,
            current_executing_source: None,
            attr_cache: HashMap::new(),
            attr_init_stack: HashSet::new(),
            attr_cycle_hit: false,
            read_only_depth: 0,
            settled_lazy: HashMap::new(),
            settled_by_scope: HashMap::new(),
            settled_gates: HashMap::new(),
            settled_gates_by_scope: HashMap::new(),
            round_turn_snapshots: Vec::new(),
            timeline: Vec::new(),
            timeline_phase: TIMELINE_PHASE_ROUND_START,
            capture_post_primary_attack: None,
            record_ui_timeline: false,
            ui_timeline: Vec::new(),
            pending_move_emit: None,
            logs: Vec::new(),
            next_log_id: 1,
            timeline_log_cursor: 0,
        };

        engine.init_team(1, left_pets);
        engine.init_team(2, right_pets);
        engine
    }

    pub fn push_log(&mut self, kind: &str, text: impl Into<String>) {
        let id = self.next_log_id;
        self.next_log_id += 1;
        self.logs.push(LogEntry {
            id,
            round: self.arena.round,
            turn: self.arena.turn,
            kind: kind.to_string(),
            text: text.into(),
        });
    }

    pub(crate) fn drain_timeline_logs_internal(&mut self) -> Vec<LogEntry> {
        if self.timeline_log_cursor >= self.logs.len() {
            return vec![];
        }
        let out = self.logs[self.timeline_log_cursor..].to_vec();
        self.timeline_log_cursor = self.logs.len();
        out
    }

    fn active_skill_log_name(&self, skill_id: i32) -> String {
        if let Some(active) = &self.active_skill_for_action {
            if active.skill_id == skill_id && !active.log_name.is_empty() {
                return active.log_name.clone();
            }
        }
        self.source_name(SourceKind::Skill, skill_id)
    }

    fn infer_non_system_source_label(&self, fallback: &str) -> String {
        let mut cands: Vec<&EffectSource> = Vec::new();
        if let Some(cur) = &self.current_executing_source {
            cands.push(cur);
        }
        for s in self.arena.source_stack.iter().rev() {
            cands.push(s);
        }
        for src in cands {
            let name = match src.kind {
                SourceKind::Buff => self.source_name(SourceKind::Buff, src.id),
                SourceKind::Skill => self.active_skill_log_name(src.id),
                SourceKind::Emblem => self.source_name(SourceKind::Emblem, src.id),
                SourceKind::Feature => self.source_name(SourceKind::Feature, src.id),
                SourceKind::Transform => self.source_name(SourceKind::Transform, src.id),
                SourceKind::Item => self.source_name(SourceKind::Item, src.id),
                SourceKind::Weather => self.source_name(SourceKind::Weather, src.id),
                SourceKind::System => continue,
            };
            if !name.is_empty() {
                return name;
            }
        }
        fallback.to_string()
    }

    fn infer_source_label(&self, fallback: &str) -> String {
        let src = self
            .current_executing_source
            .as_ref()
            .or_else(|| self.arena.source_stack.last());
        let Some(src) = src else {
            return fallback.to_string();
        };
        let name = match src.kind {
            SourceKind::Buff => self.source_name(SourceKind::Buff, src.id),
            SourceKind::Skill => self.active_skill_log_name(src.id),
            SourceKind::Emblem => self.source_name(SourceKind::Emblem, src.id),
            SourceKind::Feature => self.source_name(SourceKind::Feature, src.id),
            SourceKind::Transform => self.source_name(SourceKind::Transform, src.id),
            SourceKind::Item => self.source_name(SourceKind::Item, src.id),
            SourceKind::Weather => self.source_name(SourceKind::Weather, src.id),
            SourceKind::System => self
                .source_name(SourceKind::System, src.id)
                .replace('，', "·"),
        };
        if name.is_empty() {
            fallback.to_string()
        } else {
            name
        }
    }

    fn record_pending_move_hp_change(&mut self, side: i32, kind: &str, amount: i32) {
        let Some(pm) = self.pending_move_emit.as_mut() else {
            return;
        };
        if pm.emitted || amount <= 0 {
            return;
        }
        if kind == "Heal" {
            if let Some(existing) = pm
                .hp_changes
                .iter_mut()
                .find(|h| h.side == side && h.kind == "Heal")
            {
                existing.change += amount;
                return;
            }
        }
        pm.hp_changes.push(UiMoveHpChange {
            side,
            kind: kind.to_string(),
            change: amount,
        });
    }

    fn flush_pending_move(&mut self) {
        let Some(mut pm) = self.pending_move_emit.take() else {
            return;
        };
        if pm.emitted || !self.record_ui_timeline {
            return;
        }
        pm.emitted = true;
        let (critical, miss, rate, atk_dmg) = self
            .arena
            .current_turn_record
            .as_ref()
            .map(|r| {
                (
                    if r.critical > 0 { 1 } else { 0 },
                    if r.hit == 0 { 1 } else { 0 },
                    if r.type_rate != 0 { r.type_rate } else { 100 },
                    r.attack_damage.max(0),
                )
            })
            .unwrap_or((0, 0, 100, 0));
        let damages = if !pm.damages.is_empty() {
            pm.damages
        } else {
            vec![atk_dmg]
        };
        let hp_changes = if pm.hp_changes.is_empty() {
            None
        } else {
            Some(pm.hp_changes)
        };
        let round = self.arena.round;
        let engine_logs = self.drain_timeline_logs_internal();
        let state = self.get_view_state();
        self.ui_timeline.push(UiTimelineEvent::Move {
            side: pm.side,
            actor_name: pm.actor_name,
            skill_id: pm.skill_id,
            skill_name: pm.skill_name,
            category: pm.category,
            pre_anger: pm.pre_anger,
            post_cost_anger: pm.post_cost_anger,
            critical,
            miss,
            rate,
            damages,
            hp_changes,
            round,
            engine_logs,
            state,
        });
    }

    pub fn settled_lazy_len(&self) -> usize {
        self.settled_lazy.len()
    }

    pub fn mark_read_only_abort(&mut self) {
        self.read_only_aborted = true;
    }

    pub(crate) fn enter_read_only(&mut self) {
        self.read_only_depth += 1;
    }

    pub(crate) fn exit_read_only(&mut self) {
        if self.read_only_depth > 0 {
            self.read_only_depth -= 1;
        }
    }

    fn init_team(&mut self, team_id: i32, specs: &[PetSetupSpec]) {
        for (idx, spec) in specs.iter().take(6).enumerate() {
            let monster = self.monster_cfg(spec.monster_id);
            let pid = team_id * 100 + (idx as i32 + 1);

            let skill_ids: Vec<i32> = if !spec.skill_ids.is_empty() {
                let mut seen = HashSet::new();
                spec.skill_ids
                    .iter()
                    .copied()
                    .filter(|&sid| sid > 0 && seen.insert(sid))
                    .collect()
            } else {
                let is_ult = |sid: i32| {
                    let cat = self.skill_cfg(sid).category;
                    cat == 80 || cat == 81
                };
                let mut normals: Vec<i32> = monster
                    .move_ids
                    .iter()
                    .copied()
                    .filter(|&sid| !is_ult(sid))
                    .take(4)
                    .collect();
                if let Some(&ult) = monster.move_ids.iter().find(|&&sid| is_ult(sid)) {
                    normals.push(ult);
                }
                normals
            };

            let clamp_iv = |v: i32| v.clamp(0, 120);
            let clamp_ev = |v: i32| v.clamp(0, 255);

            let feature_id = spec.feature_id.unwrap_or(monster.feature_id);
            let transform_id = spec.transform_id.unwrap_or(monster.transform_id);
            let emblems = match &spec.emblems {
                Some(list) => list.iter().copied().filter(|&x| x > 0).collect(),
                None => {
                    let mut list = Vec::new();
                    if monster.emblem_id > 0 {
                        list.push(monster.emblem_id);
                    }
                    if monster.emblem2_id > 0 && !list.contains(&monster.emblem2_id) {
                        list.push(monster.emblem2_id);
                    }
                    list
                }
            };
            let items: Vec<ItemInst> = spec
                .items
                .iter()
                .filter(|(id, _)| *id > 0)
                .map(|(id, cnt)| ItemInst {
                    id: *id,
                    name: self.config_store.item(*id).name,
                    count: (*cnt).max(0),
                })
                .collect();

            let height = if spec.height > 0 {
                spec.height
            } else {
                monster.height.max(1)
            };
            let weight = if spec.weight > 0 {
                spec.weight
            } else {
                monster.weight.max(1)
            };
            let sex = if spec.sex > 0 { spec.sex } else { 2 };
            let name = spec
                .name
                .clone()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| monster.name.clone());

            let position = if idx == 0 { 1 } else { 0 };
            if position == 1 {
                self.arena.appeared_records.push(AppearedRecord { round: 1, pid });
            }

            self.pets.push(PetState {
                pid,
                team: team_id,
                position,
                monster_id: spec.monster_id,
                name,
                sex,
                type1: monster.type1.max(1),
                type2: monster.type2,
                feature_id,
                transform_id,
                emblems,
                items,
                skill_ids,
                skill_vars: HashMap::new(),
                vars: HashMap::new(),
                buffs: Vec::new(),
                alive: 1,
                hp: 0,
                mhp: 0,
                anger: 0,
                atk_stage: 0,
                def_stage: 0,
                spk_stage: 0,
                spf_stage: 0,
                spd_stage: 0,
                accuracy_stage: 0,
                evasion_stage: 0,
                selected_skill_id: 0,
                selected_target_pid: 0,
                init: PetInit {
                    hp: spec.hp.max(0),
                    mhp: spec.mhp.max(0),
                    level: spec.level.clamp(1, 100),
                    height,
                    weight,
                    character: spec.character,
                    iv: StatBlock {
                        hp: clamp_iv(spec.iv.hp),
                        atk: clamp_iv(spec.iv.atk),
                        def: clamp_iv(spec.iv.def),
                        spk: clamp_iv(spec.iv.spk),
                        spf: clamp_iv(spec.iv.spf),
                        spd: clamp_iv(spec.iv.spd),
                    },
                    ev: StatBlock {
                        hp: clamp_ev(spec.ev.hp),
                        atk: clamp_ev(spec.ev.atk),
                        def: clamp_ev(spec.ev.def),
                        spk: clamp_ev(spec.ev.spk),
                        spf: clamp_ev(spec.ev.spf),
                        spd: clamp_ev(spec.ev.spd),
                    },
                    specific_atk: spec.specific_atk,
                    specific_def: spec.specific_def,
                    specific_spk: spec.specific_spk,
                    specific_spf: spec.specific_spf,
                    specific_spd: spec.specific_spd,
                },
                entry: crate::model::PetEntrySnapshot::default(),
            });
        }
    }

    pub fn start_battle(&mut self) {
        if self.initialized {
            return;
        }
        let seed = self.rng.initial_seed;
        self.push_log("phase", format!("对战开始（随机种子：{}）", seed));
        self.fire_global_hook("onGameStart", false);
        for p in &mut self.pets {
            p.capture_entry_snapshot();
        }
        self.initialized = true;
        self.invalidate_attr_cache();

        if self.is_game_ended() {
            self.finish_game();
            return;
        }
        self.begin_next_round();
    }

    fn begin_next_round(&mut self) {
        if self.is_game_ended() {
            self.finish_game();
            return;
        }
        self.arena.round += 1;
        self.arena.turn = 0;
        self.arena.current_turn_record = None;
        self.clear_round_lazy();
        for p in &mut self.pets {
            p.selected_skill_id = 0;
            p.selected_target_pid = 0;
        }
        let round = self.arena.round;
        self.push_log("round", format!("===== 第 {} 回合开始 =====", round));
        self.timeline_phase = TIMELINE_PHASE_ROUND_START;
        self.fire_global_hook("onRoundStart", false);
        self.push_state_sync(SYNC_REASON_ROUND_START);
        if self.is_game_ended() {
            self.finish_game();
            return;
        }
        self.phase = BattlePhase::WaitingInput;
        if self.record_ui_timeline {
            let engine_logs = self.drain_timeline_logs_internal();
            let state = self.get_view_state();
            self.ui_timeline.push(UiTimelineEvent::StateSync {
                reason: "roundStart".to_string(),
                round,
                engine_logs,
                state,
            });
        }
    }

    pub fn drain_timeline(&mut self) -> Vec<BattleTimelineEvent> {
        std::mem::take(&mut self.timeline)
    }

    fn snapshot_pet_state(&self, p: &PetState) -> PetProtocolSnapshot {
        PetProtocolSnapshot {
            battle_pid: p.pid,
            team: p.team,
            position: p.position,
            hp: p.hp.max(0),
            mhp: p.mhp.max(1),
            anger: p.anger,
            alive: p.alive,
            atk_stage: p.atk_stage,
            def_stage: p.def_stage,
            spk_stage: p.spk_stage,
            spf_stage: p.spf_stage,
            spd_stage: p.spd_stage,
            buffs: p
                .buffs
                .iter()
                .filter(|b| !b.removed)
                .map(|b| BuffProtocolSnapshot {
                    id: b.id,
                    elapse: b.elapse,
                    round: b.round,
                    count: b.count,
                    point: b.point,
                    value: b.value,
                })
                .collect(),
        }
    }

    fn snapshot_active_pet(&self, team: i32) -> Option<PetProtocolSnapshot> {
        let pid = self.active_pid(team)?;
        let p = self.pet(pid)?;
        Some(self.snapshot_pet_state(p))
    }

    fn snapshot_all_pets(&self) -> Vec<PetProtocolSnapshot> {
        self.pets.iter().map(|p| self.snapshot_pet_state(p)).collect()
    }

    fn active_anger_pair(&self, team: i32) -> Option<(i32, i32)> {
        let pid = self.active_pid(team)?;
        let anger = self.pet(pid)?.anger;
        Some((pid, anger))
    }

    fn push_position_event(&mut self) {
        let left = self
            .pets
            .iter()
            .filter(|p| p.team == 1 && p.position > 0)
            .map(|p| (p.pid, p.anger))
            .collect();
        let right = self
            .pets
            .iter()
            .filter(|p| p.team == 2 && p.position > 0)
            .map(|p| (p.pid, p.anger))
            .collect();
        self.timeline
            .push(BattleTimelineEvent::Position { left, right });
    }

    fn push_state_sync(&mut self, reason: u8) {
        let pets = self.snapshot_all_pets();
        self.timeline
            .push(BattleTimelineEvent::StateSync(StateSyncSnapshot {
                reason,
                round: self.arena.round.max(1),
                weather_id: self.arena.weather_id,
                pets,
            }));
    }

    pub fn submit_round_actions(
        &mut self,
        left_action: BattleAction,
        right_action: BattleAction,
    ) -> Result<(), String> {
        if self.phase != BattlePhase::WaitingInput {
            return Err(format!(
                "当前阶段为 {}，无法提交回合行动",
                self.phase.as_str()
            ));
        }
        let actions = [(1, left_action), (2, right_action)];

        // Pre-validate voluntary switches and item uses before recording history
        for (team, act) in &actions {
            match act {
                BattleAction::Switch { .. } => {
                    if let Some(opid) = self.active_pid(*team) {
                        let (alive, name) = self
                            .pet(opid)
                            .map(|p| (p.alive > 0, p.name.clone()))
                            .unwrap_or((false, String::new()));
                        if alive && self.read_pet_attr(opid, "canSwitch").value <= 0 {
                            return Err(format!("{} 当前无法主动换场", name));
                        }
                    }
                }
                BattleAction::UseItem {
                    item_id,
                    target_pid,
                } => {
                    let Some(actor_pid) = self.active_pid(*team) else {
                        return Err("当前队伍没有在场精灵，无法使用道具".to_string());
                    };
                    let resolved_target = self.resolve_item_target_pid(*team, *item_id, *target_pid);
                    if self
                        .read_item_attr(actor_pid, *item_id, resolved_target, "enable")
                        .value
                        <= 0
                    {
                        let item_name = self.source_name(SourceKind::Item, *item_id);
                        return Err(format!("当前无法使用道具「{}」", item_name));
                    }
                }
                _ => {}
            }
        }

        self.action_history.push(ReplayActionRecord::Round {
            left: actions[0].1.clone(),
            right: actions[1].1.clone(),
        });
        self.round_turn_snapshots.clear();
        self.timeline.clear();

        // 1. Voluntary switches first (left then right), then battle medicines (left then right)
        self.timeline_phase = TIMELINE_PHASE_ROUND_START;
        for (team, act) in &actions {
            if let BattleAction::Switch { to_pid } = act {
                self.execute_switch(*team, *to_pid, "switch")?;
                if self.is_game_ended() {
                    self.finish_game();
                    return Ok(());
                }
            }
        }
        for (team, act) in &actions {
            if let BattleAction::UseItem {
                item_id,
                target_pid,
            } = act
            {
                self.execute_use_item(*team, *item_id, *target_pid)?;
                if self.is_game_ended() {
                    self.finish_game();
                    return Ok(());
                }
            }
        }

        // 2. Freeze skill selections
        for (team, act) in &actions {
            let Some(active_pid) = self.active_pid(*team) else {
                continue;
            };
            let (alive, pet_name) = match self.pet(active_pid) {
                Some(p) => (p.alive > 0, p.name.clone()),
                None => continue,
            };
            if !alive {
                continue;
            }
            let side_label = if *team == 1 { "左方" } else { "右方" };
            match act {
                BattleAction::Skill {
                    skill_id,
                    target_pid,
                } if *skill_id > 0 => {
                    if let Some(p) = self.pet_mut(active_pid) {
                        p.selected_skill_id = *skill_id;
                        p.selected_target_pid = *target_pid;
                    }
                    let skill_name = self.source_name(SourceKind::Skill, *skill_id);
                    self.push_log(
                        "input",
                        format!("[{}] {} 选择技能「{}」", side_label, pet_name, skill_name),
                    );
                }
                BattleAction::Pass => {
                    if let Some(p) = self.pet_mut(active_pid) {
                        p.selected_skill_id = 0;
                        p.selected_target_pid = 0;
                    }
                    self.push_log("input", format!("[{}] {} 选择空过", side_label, pet_name));
                }
                _ => {
                    if let Some(p) = self.pet_mut(active_pid) {
                        p.selected_skill_id = 0;
                        p.selected_target_pid = 0;
                    }
                }
            }
        }
        self.invalidate_attr_cache();

        // 3. Action selection loop (`onTurnSelect`)
        let mut safety = 0usize;
        while !self.is_game_ended() && safety < 24 {
            safety += 1;
            self.arena.next_move_pid = 0;
            self.fire_global_hook("onTurnSelect", false);
            if self.is_game_ended() {
                break;
            }
            let move_pid = self.arena.next_move_pid;
            let valid = self
                .pet(move_pid)
                .map(|p| p.alive > 0 && p.position > 0)
                .unwrap_or(false);
            if !valid || self.has_acted_this_round(move_pid) {
                break;
            }
            self.execute_turn(move_pid);
        }

        if self.is_game_ended() {
            self.finish_game();
            return Ok(());
        }

        // 4. Round end
        let round = self.arena.round;
        self.push_log("turn", format!("— 第 {} 回合 · 回合结束 —", round));
        self.timeline_phase = TIMELINE_PHASE_ROUND_END;
        self.fire_global_hook("onRoundEnd", false);
        self.clear_round_lazy();
        self.push_state_sync(SYNC_REASON_ROUND_END);

        if self.is_game_ended() {
            self.finish_game();
            return Ok(());
        }

        // 5. Check faint replacements
        self.check_faint_replacements();
        if self.phase == BattlePhase::WaitingFaintSwitch && self.record_ui_timeline {
            let engine_logs = self.drain_timeline_logs_internal();
            let state = self.get_view_state();
            self.ui_timeline.push(UiTimelineEvent::StateSync {
                reason: "roundEnd".to_string(),
                round: self.arena.round,
                engine_logs,
                state,
            });
        }
        Ok(())
    }

    pub fn submit_faint_switch(&mut self, team: i32, to_pid: i32) -> Result<(), String> {
        if self.phase != BattlePhase::WaitingFaintSwitch {
            return Err(format!("当前阶段为 {}，无需阵亡替补", self.phase.as_str()));
        }
        if !self.pending_faint_teams.contains(&team) {
            return Err(format!("队伍 {} 当前不需要替换", team));
        }
        self.action_history
            .push(ReplayActionRecord::FaintSwitch { team, to_pid });
        self.timeline_phase = TIMELINE_PHASE_ROUND_START;
        self.execute_switch(team, to_pid, "faint")?;
        self.pending_faint_teams.retain(|&t| t != team);
        if self.is_game_ended() {
            self.finish_game();
            return Ok(());
        }
        if self.pending_faint_teams.is_empty() {
            self.begin_next_round();
        }
        Ok(())
    }

    pub fn check_faint_replacements(&mut self) {
        self.pending_faint_teams.clear();
        for team in [1, 2] {
            let active_alive = self
                .active_pid(team)
                .and_then(|pid| self.pet(pid))
                .map(|p| p.alive > 0)
                .unwrap_or(false);
            let has_bench_alive = self
                .pets
                .iter()
                .any(|p| p.team == team && p.position == 0 && p.alive > 0);
            if !active_alive && has_bench_alive {
                self.pending_faint_teams.push(team);
            }
        }
        if !self.pending_faint_teams.is_empty() {
            self.phase = BattlePhase::WaitingFaintSwitch;
            let labels: Vec<&str> = self
                .pending_faint_teams
                .iter()
                .map(|&t| if t == 1 { "左方" } else { "右方" })
                .collect();
            self.push_log("phase", format!("等待阵亡替补上场（{}）", labels.join("、")));
        } else {
            self.begin_next_round();
        }
    }

    pub fn execute_switch(&mut self, team: i32, to_pid: i32, reason: &str) -> Result<(), String> {
        let out_pid = self.active_pid(team);
        let out_name = out_pid
            .and_then(|pid| self.pet(pid))
            .map(|p| p.name.clone())
            .unwrap_or_default();
        let in_info = self
            .pet(to_pid)
            .filter(|p| p.team == team && p.position == 0 && p.alive > 0)
            .map(|p| p.name.clone());
        let Some(in_name) = in_info else {
            return Err(format!("无效的换场目标 pid={}", to_pid));
        };
        if reason == "switch" {
            if let Some(opid) = out_pid {
                let alive = self.pet(opid).map(|p| p.alive > 0).unwrap_or(false);
                if alive && self.read_pet_attr(opid, "canSwitch").value <= 0 {
                    self.push_log("switch", format!("{} 当前无法主动换场，换场取消", out_name));
                    return Ok(());
                }
            }
        }

        let side_label = if team == 1 { "左方" } else { "右方" };
        let out_prefix = if out_name.is_empty() {
            String::new()
        } else {
            format!("{} 退场 → ", out_name)
        };
        let reason_label = if reason == "faint" { "阵亡补位" } else { "主动换场" };
        self.push_log(
            "switch",
            format!(
                "[{}] {}{} 上场（{}）",
                side_label, out_prefix, in_name, reason_label
            ),
        );

        if let Some(opid) = out_pid {
            self.fire_pet_change_hook(opid, "out", reason, None, Some(to_pid));
            if self.is_game_ended() {
                return Ok(());
            }
            if let Some(p) = self.pet_mut(opid) {
                p.position = 0;
                p.selected_skill_id = 0;
                p.selected_target_pid = 0;
            }
        }

        if let Some(p) = self.pet_mut(to_pid) {
            p.position = 1;
            p.selected_skill_id = 0;
            p.selected_target_pid = 0;
            p.capture_entry_snapshot();
        }
        let round = self.arena.round.max(1);
        self.arena
            .appeared_records
            .push(AppearedRecord { round, pid: to_pid });
        self.invalidate_attr_cache();
        self.push_position_event();

        let ui_idx_before_in = self.ui_timeline.len();
        let pre_in_logs = if self.record_ui_timeline {
            Some(self.drain_timeline_logs_internal())
        } else {
            None
        };
        let pre_in_state = if self.record_ui_timeline {
            Some(self.get_view_state())
        } else {
            None
        };

        self.fire_pet_change_hook(to_pid, "in", reason, out_pid, None);
        self.push_state_sync(SYNC_REASON_SWITCH);

        if self.record_ui_timeline {
            if self.ui_timeline.len() > ui_idx_before_in {
                // onPetChange('in') produced extra timeline frame(s): insert switch frame BEFORE them.
                self.ui_timeline.insert(
                    ui_idx_before_in,
                    UiTimelineEvent::Switch {
                        side: team,
                        out_name,
                        in_name,
                        reason: reason.to_string(),
                        round: self.arena.round,
                        engine_logs: pre_in_logs.unwrap_or_default(),
                        state: pre_in_state.unwrap(),
                    },
                );
            } else {
                let mut logs = pre_in_logs.unwrap_or_default();
                logs.extend(self.drain_timeline_logs_internal());
                let state = self.get_view_state();
                self.ui_timeline.push(UiTimelineEvent::Switch {
                    side: team,
                    out_name,
                    in_name,
                    reason: reason.to_string(),
                    round: self.arena.round,
                    engine_logs: logs,
                    state,
                });
            }
        }
        Ok(())
    }

    pub fn transform_pet(&mut self, pid: i32, opts: TransformOpts) {
        if opts.monster_id <= 0 || self.is_read_only() {
            return;
        }
        let Some((
            old_monster_id,
            old_name,
            team,
            alive,
            old_hp,
            old_mhp,
            old_skill_ids,
            old_feature_id,
            old_transform_id,
            old_emblems,
            level,
            iv_hp,
            ev_hp,
            character,
            init_mhp,
        )) = self.pet(pid).map(|p| {
            (
                p.monster_id,
                p.name.clone(),
                p.team,
                p.alive,
                p.hp,
                p.mhp,
                p.skill_ids.clone(),
                p.feature_id,
                p.transform_id,
                p.emblems.clone(),
                p.init.level,
                p.init.iv.hp,
                p.init.ev.hp,
                p.init.character,
                p.init.mhp,
            )
        })
        else {
            return;
        };
        if old_monster_id == opts.monster_id {
            return;
        }
        let old_cfg = self.monster_cfg(old_monster_id);
        let target_cfg = self.monster_cfg(opts.monster_id);

        let new_mhp = if init_mhp == 0 && old_cfg.hp != target_cfg.hp && target_cfg.hp > 0 {
            let char_hp = self.character_cfg(character).hp as f64;
            let calc_mhp = |base: i32| -> i32 {
                ((((base as f64 * 2.0 + (ev_hp as f64) / 4.0 + (iv_hp as f64))
                    * (level as f64)
                    / 100.0)
                    + 10.0)
                    * char_hp
                    / 100.0)
                    .floor() as i32
            };
            let delta = calc_mhp(target_cfg.hp) - calc_mhp(old_cfg.hp);
            (old_mhp + delta).max(1)
        } else {
            old_mhp.max(1)
        };

        let new_hp = if alive <= 0 {
            0
        } else {
            match opts.keep_hp_mode {
                2 => new_mhp,
                1 => old_hp.min(new_mhp),
                _ => {
                    if new_mhp != old_mhp && old_mhp > 0 {
                        ((old_hp as i64 * new_mhp as i64) / old_mhp as i64).clamp(1, new_mhp as i64)
                            as i32
                    } else {
                        old_hp.min(new_mhp)
                    }
                }
            }
        };

        let is_ult = |sid: i32| {
            let cat = self.skill_cfg(sid).category;
            cat == 80 || cat == 81
        };
        let pick_default_moves = |move_ids: &[i32]| -> Vec<i32> {
            let mut normals: Vec<i32> = move_ids
                .iter()
                .copied()
                .filter(|&sid| sid > 0 && !is_ult(sid))
                .collect();
            if normals.len() > 4 {
                normals = normals[normals.len() - 4..].to_vec();
            }
            let ult = move_ids
                .iter()
                .copied()
                .find(|&sid| sid > 0 && self.skill_cfg(sid).category == 80)
                .or_else(|| move_ids.iter().copied().find(|&sid| sid > 0 && is_ult(sid)));
            if let Some(u) = ult {
                normals.push(u);
            }
            normals
        };

        let new_skills = if opts.keep_skills == 1 {
            old_skill_ids
        } else if opts.keep_skills == 2 {
            let picked = pick_default_moves(&target_cfg.move_ids);
            if picked.is_empty() {
                old_skill_ids
            } else {
                picked
            }
        } else {
            let mut mapped = Vec::with_capacity(old_skill_ids.len());
            let mut seen = HashSet::new();
            let mut matched_target = 0usize;
            for &sid in &old_skill_ids {
                if target_cfg.move_ids.contains(&sid) {
                    if seen.insert(sid) {
                        mapped.push(sid);
                        matched_target += 1;
                    }
                    continue;
                }
                let old_sk = self.skill_cfg(sid);
                if let Some(&same_name_sid) = target_cfg.move_ids.iter().find(|&&tid| {
                    tid > 0 && !seen.contains(&tid) && self.skill_cfg(tid).name == old_sk.name
                }) {
                    seen.insert(same_name_sid);
                    mapped.push(same_name_sid);
                    matched_target += 1;
                    continue;
                }
                if is_ult(sid) {
                    let ult = target_cfg
                        .move_ids
                        .iter()
                        .copied()
                        .find(|&tid| {
                            tid > 0 && !seen.contains(&tid) && self.skill_cfg(tid).category == 80
                        })
                        .or_else(|| {
                            target_cfg
                                .move_ids
                                .iter()
                                .copied()
                                .find(|&tid| tid > 0 && !seen.contains(&tid) && is_ult(tid))
                        });
                    if let Some(u) = ult {
                        seen.insert(u);
                        mapped.push(u);
                        matched_target += 1;
                        continue;
                    }
                }
                if seen.insert(sid) {
                    mapped.push(sid);
                }
            }
            if matched_target == 0 && !target_cfg.move_ids.is_empty() {
                let picked = pick_default_moves(&target_cfg.move_ids);
                if picked.is_empty() {
                    mapped
                } else {
                    picked
                }
            } else {
                mapped
            }
        };

        let new_feature = if opts.keep_feature == 0 && target_cfg.feature_id > 0 {
            target_cfg.feature_id
        } else {
            old_feature_id
        };

        let new_transform = if opts.keep_transform == 0 && target_cfg.transform_id > 0 {
            target_cfg.transform_id
        } else {
            old_transform_id
        };

        let new_emblems = if opts.keep_emblems == 0 {
            let mut list = Vec::new();
            if target_cfg.emblem_id > 0 {
                list.push(target_cfg.emblem_id);
            }
            if target_cfg.emblem2_id > 0 && !list.contains(&target_cfg.emblem2_id) {
                list.push(target_cfg.emblem2_id);
            }
            list
        } else {
            old_emblems
        };

        if let Some(p) = self.pet_mut(pid) {
            p.monster_id = opts.monster_id;
            p.name = target_cfg.name.clone();
            p.type1 = target_cfg.type1.max(1);
            p.type2 = target_cfg.type2;
            if target_cfg.height > 0 {
                p.init.height = target_cfg.height;
            }
            if target_cfg.weight > 0 {
                p.init.weight = target_cfg.weight;
            }
            p.mhp = new_mhp;
            p.hp = new_hp;
            p.skill_ids = new_skills;
            p.feature_id = new_feature;
            p.transform_id = new_transform;
            p.emblems = new_emblems;
            if opts.keep_stages == 0 {
                p.atk_stage = 0;
                p.def_stage = 0;
                p.spk_stage = 0;
                p.spf_stage = 0;
                p.spd_stage = 0;
                p.accuracy_stage = 0;
                p.evasion_stage = 0;
            }
            if opts.keep_buffs == 0 {
                for b in &mut p.buffs {
                    b.removed = true;
                }
            }
        }

        self.invalidate_attr_cache();
        let side_label = if team == 1 { "左方" } else { "右方" };
        self.push_log(
            "switch",
            format!("[{}] {} 变身为「{}」", side_label, old_name, target_cfg.name),
        );
        self.fire_pet_change_hook(pid, "in", "transform", None, None);
        self.invalidate_attr_cache();
        self.push_state_sync(SYNC_REASON_TRANSFORM);

        let inside_pending_move = self
            .pending_move_emit
            .as_ref()
            .map(|pm| !pm.emitted)
            .unwrap_or(false);
        if self.record_ui_timeline && !inside_pending_move {
            let engine_logs = self.drain_timeline_logs_internal();
            let state = self.get_view_state();
            self.ui_timeline.push(UiTimelineEvent::StateSync {
                reason: "transform".to_string(),
                round: self.arena.round,
                engine_logs,
                state,
            });
        }
    }

    fn has_acted_this_round(&self, pid: i32) -> bool {
        for r in self.arena.turn_records.iter().rev() {
            if r.round < self.arena.round {
                return false;
            }
            if r.round == self.arena.round && r.move_pid == pid {
                return true;
            }
        }
        false
    }

    fn execute_turn(&mut self, actor_pid: i32) {
        self.arena.turn += 1;
        self.clear_turn_lazy();

        let (selected_skill_id, selected_target_pid, actor_team, actor_name, pre_anger) =
            match self.pet(actor_pid) {
                Some(p) => (
                    p.selected_skill_id,
                    p.selected_target_pid,
                    p.team,
                    p.name.clone(),
                    p.anger,
                ),
                None => return,
            };
        let default_target_pid =
            if selected_target_pid > 0 && self.pet(selected_target_pid).is_some() {
                Some(selected_target_pid)
            } else {
                self.opponent_pid(actor_pid)
            };
        let initial_cfg = self.skill_cfg(selected_skill_id);

        let initial_action = self.make_action_context(actor_pid, selected_skill_id);
        let record = TurnRecord {
            round: self.arena.round,
            turn: self.arena.turn,
            move_pid: actor_pid,
            enemy_pid: default_target_pid.unwrap_or(0),
            skill: selected_skill_id,
            selected_skill: selected_skill_id,
            category: initial_action.category,
            attack_damage: -1,
            damage: -1,
            hit: -1,
            combo: -1,
            critical: -1,
            type_rate: 100,
            anger_cost: 0,
        };
        self.arena.current_turn_record = Some(record);

        self.current_action_event = Some(ActionEventData {
            target_pid: default_target_pid.unwrap_or(0),
            skill_id: selected_skill_id,
            blocked: 0,
        });
        self.current_action = Some(initial_action);

        self.push_log(
            "turn",
            format!(
                "— 第 {} 回合 · 轮次 {}：{} 准备使用「{}」",
                self.arena.round, self.arena.turn, actor_name, initial_cfg.name
            ),
        );

        // 1. onTurnStart (external sources BEFORE system:702; skill `this` blocks AFTER system:702)
        self.timeline_phase = TIMELINE_PHASE_TURN;
        self.fire_turn_hook("onTurnStart", actor_pid, default_target_pid, true);

        let final_ae = self.current_action_event.clone().unwrap_or(ActionEventData {
            target_pid: default_target_pid.unwrap_or(0),
            skill_id: selected_skill_id,
            blocked: 0,
        });
        let action_target_pid = if final_ae.target_pid > 0 {
            Some(final_ae.target_pid)
        } else {
            None
        };
        let action_skill_id = final_ae.skill_id;
        let action_blocked = final_ae.blocked;

        let post_cost_anger = self.pet(actor_pid).map(|p| p.anger).unwrap_or(pre_anger);
        let pre_left_anger = self.active_anger_pair(1);
        let pre_right_anger = self.active_anger_pair(2);

        if self.is_game_ended() {
            self.push_state_sync(SYNC_REASON_TURN_END);
            self.archive_turn_record();
            return;
        }

        // Update current_action with post-onTurnStart skillId
        let final_action = self.make_action_context(actor_pid, action_skill_id);
        let resolved_action_category = final_action.category;
        if let Some(rec) = &mut self.arena.current_turn_record {
            rec.category = resolved_action_category;
        }
        self.current_action = Some(final_action);
        let final_skill_cfg = self.skill_cfg(action_skill_id);
        let is_skill_substituted =
            action_skill_id > 0 && selected_skill_id > 0 && action_skill_id != selected_skill_id;
        let skill_log_name = if is_skill_substituted {
            format!("{}（{}）", final_skill_cfg.name, initial_cfg.name)
        } else {
            final_skill_cfg.name.clone()
        };
        if is_skill_substituted {
            self.push_log("action", format!("{} 使用「{}」", actor_name, skill_log_name));
        }

        if action_blocked != 0 {
            self.push_log("action", format!("{} 无法行动（被拦截）", actor_name));
            if self.record_ui_timeline {
                let engine_logs = self.drain_timeline_logs_internal();
                let state = self.get_view_state();
                self.ui_timeline.push(UiTimelineEvent::Blocked {
                    side: actor_team,
                    actor_name: actor_name.clone(),
                    round: self.arena.round,
                    engine_logs,
                    state,
                });
            }
        } else if action_skill_id > 0 {
            if let Some(target_pid) = action_target_pid {
                let insert_idx = self.timeline.len();
                self.capture_post_primary_attack = Some(None);
                self.active_skill_for_action = Some(ActiveSkillAction {
                    pid: actor_pid,
                    skill_id: action_skill_id,
                    log_name: skill_log_name.clone(),
                });
                self.invalidate_attr_cache();
                if self.record_ui_timeline {
                    self.pending_move_emit = Some(PendingMoveEmit {
                        emitted: false,
                        side: actor_team,
                        actor_name: actor_name.clone(),
                        skill_id: action_skill_id,
                        skill_name: final_skill_cfg.name.clone(),
                        category: resolved_action_category,
                        pre_anger,
                        post_cost_anger,
                        damages: Vec::new(),
                        hp_changes: Vec::new(),
                    });
                }

                let move_count = self
                    .read_or_settle_skill_attr(actor_pid, action_skill_id, "moveCount")
                    .max(1);
                if move_count > 1 {
                    self.push_log(
                        "action",
                        format!(
                            "{} 的「{}」将连续行动 {} 次",
                            actor_name, skill_log_name, move_count
                        ),
                    );
                }

                for move_idx in 1..=move_count {
                    if self.is_game_ended() {
                        break;
                    }
                    let actor_alive = self.pet(actor_pid).map(|p| p.alive > 0).unwrap_or(false);
                    let target_alive = self.pet(target_pid).map(|p| p.alive > 0).unwrap_or(false);
                    if !actor_alive || !target_alive {
                        break;
                    }
                    if move_count > 1 {
                        self.push_log(
                            "action",
                            format!(
                                "— 第 {}/{} 次行动：{} 使用「{}」",
                                move_idx, move_count, actor_name, skill_log_name
                            ),
                        );
                    }

                    let move_anger_cost = if move_idx == 1 {
                        self.arena
                            .current_turn_record
                            .as_ref()
                            .map(|r| r.anger_cost)
                            .unwrap_or(0)
                    } else {
                        0
                    };
                    let move_action = self.make_action_context(actor_pid, action_skill_id);
                    let move_action_category = move_action.category;
                    self.arena.current_move_record = Some(MoveRecord {
                        round: self.arena.round,
                        turn: self.arena.turn,
                        move_index: move_idx,
                        move_count,
                        move_pid: actor_pid,
                        enemy_pid: target_pid,
                        skill: action_skill_id,
                        selected_skill: selected_skill_id,
                        category: move_action_category,
                        attack_damage: -1,
                        damage: -1,
                        hit: -1,
                        combo: -1,
                        critical: -1,
                        type_rate: 100,
                        anger_cost: move_anger_cost,
                    });
                    self.current_action_event = Some(ActionEventData {
                        target_pid,
                        skill_id: action_skill_id,
                        blocked: 0,
                    });
                    self.current_action = Some(move_action);
                    self.clear_move_lazy();

                    // Move 1. onMoveStart
                    self.fire_turn_hook("onMoveStart", actor_pid, Some(target_pid), true);

                    let move_ae = self.current_action_event.clone().unwrap_or(ActionEventData {
                        target_pid,
                        skill_id: action_skill_id,
                        blocked: 0,
                    });
                    let move_target = if move_ae.target_pid > 0 {
                        move_ae.target_pid
                    } else {
                        target_pid
                    };
                    let move_skill = if move_ae.skill_id > 0 {
                        move_ae.skill_id
                    } else {
                        action_skill_id
                    };
                    if move_skill != action_skill_id {
                        let sub_action = self.make_action_context(actor_pid, move_skill);
                        if let Some(mrec) = &mut self.arena.current_move_record {
                            mrec.category = sub_action.category;
                        }
                        self.current_action = Some(sub_action);
                    }

                    // Move 2. onSkillDefault
                    if !self.is_game_ended() {
                        if move_ae.blocked != 0 {
                            self.push_log("action", format!("{} 本次行动被拦截", actor_name));
                        } else {
                            self.execute_skill_default(actor_pid, move_target, move_skill);
                        }
                    }

                    // Move 3. onMoveEnd
                    if !self.is_game_ended() {
                        self.fire_turn_hook("onMoveEnd", actor_pid, Some(move_target), false);
                    }

                    self.archive_move_record();
                    self.clear_move_lazy();
                }

                self.active_skill_for_action = None;
                self.invalidate_attr_cache();
                self.flush_pending_move();
                self.pending_move_emit = None;

                let post_primary = self.capture_post_primary_attack.take().flatten();
                let had_extra_after_skill = self.timeline.len() > insert_idx;
                let (left_snap, right_snap) = if had_extra_after_skill {
                    post_primary
                        .unwrap_or_else(|| (self.snapshot_active_pet(1), self.snapshot_active_pet(2)))
                } else {
                    (self.snapshot_active_pet(1), self.snapshot_active_pet(2))
                };
                if let Some(turn_snap) = self.build_turn_snapshot(
                    actor_pid,
                    action_skill_id,
                    pre_left_anger,
                    pre_right_anger,
                    left_snap,
                    right_snap,
                ) {
                    self.round_turn_snapshots.push(turn_snap.clone());
                    let pos = insert_idx.min(self.timeline.len());
                    self.timeline
                        .insert(pos, BattleTimelineEvent::TurnSkill(turn_snap));
                }
            }
        }

        if self.is_game_ended() {
            self.push_state_sync(SYNC_REASON_TURN_END);
            self.archive_turn_record();
            return;
        }

        // 2. onTurnEnd (runs even if blocked)
        self.fire_turn_hook("onTurnEnd", actor_pid, action_target_pid, false);

        self.push_state_sync(SYNC_REASON_TURN_END);
        self.archive_turn_record();
        self.clear_turn_lazy();
        if self.record_ui_timeline && self.timeline_log_cursor < self.logs.len() {
            let engine_logs = self.drain_timeline_logs_internal();
            let state = self.get_view_state();
            self.ui_timeline.push(UiTimelineEvent::StateSync {
                reason: "turnEnd".to_string(),
                round: self.arena.round,
                engine_logs,
                state,
            });
        }
    }

    fn build_turn_snapshot(
        &self,
        actor_pid: i32,
        executed_skill_id: i32,
        pre_left_anger: Option<(i32, i32)>,
        pre_right_anger: Option<(i32, i32)>,
        left_active: Option<PetProtocolSnapshot>,
        right_active: Option<PetProtocolSnapshot>,
    ) -> Option<TurnSnapshot> {
        let rec = self.arena.current_turn_record.as_ref()?;
        Some(TurnSnapshot {
            round: rec.round,
            turn: rec.turn,
            actor_battle_pid: actor_pid,
            skill_id: executed_skill_id,
            critical: rec.critical.max(0),
            type_rate: rec.type_rate,
            combo: if rec.hit > 0 { rec.combo.max(0) } else { 0 },
            // Only primary attack damage goes in FightHurtNotify (3);
            // all non-attack damages (fixed/percent/pure/reflect/recoil/buff/split) are emitted via 7101!
            changed_hp: rec.attack_damage.max(0),
            hit: rec.hit,
            pre_left_anger,
            pre_right_anger,
            left_active,
            right_active,
        })
    }

    fn archive_move_record(&mut self) {
        if let Some(rec) = self.arena.current_move_record.take() {
            self.arena.move_records.push(rec);
        }
    }

    fn archive_turn_record(&mut self) {
        self.archive_move_record();
        if let Some(rec) = self.arena.current_turn_record.take() {
            self.arena.turn_records.push(rec);
        }
        self.current_action = None;
        self.current_action_event = None;
    }

    fn execute_skill_default(&mut self, actor_pid: i32, target_pid: i32, skill_id: i32) {
        // Phase A: system:703 (hit & combo determination)
        let sys703 = self.collect_system_blocks("onSkillDefault", |b| b.source_id == 703);
        for b in sys703 {
            if self.is_game_ended() {
                return;
            }
            let cand = self.make_system_candidate(b, Some(actor_pid), Some(target_pid));
            self.run_candidate(&cand, None, None, None, None, None, false, None);
        }
        if self.is_game_ended() {
            return;
        }

        let (did_hit, combo) = self
            .arena
            .current_move_record
            .as_ref()
            .map(|r| (r.hit > 0, r.combo.max(1)))
            .or_else(|| {
                self.arena
                    .current_turn_record
                    .as_ref()
                    .map(|r| (r.hit > 0, r.combo.max(1)))
            })
            .unwrap_or((false, 1));
        let actor_name = self
            .pet(actor_pid)
            .map(|p| p.name.clone())
            .unwrap_or_default();
        let skill_name = self.active_skill_log_name(skill_id);

        if !did_hit {
            self.push_log("action", format!("{} 的「{}」未命中！", actor_name, skill_name));
        } else {
            if combo > 1 {
                self.push_log(
                    "action",
                    format!("{} 的「{}」命中（连击 {}）", actor_name, skill_name, combo),
                );
            } else {
                self.push_log("action", format!("{} 的「{}」命中", actor_name, skill_name));
            }
            // Phase B1: system:704 (attack damage)
            let sys704 = self.collect_system_blocks("onSkillDefault", |b| b.source_id == 704);
            for b in sys704 {
                if self.is_game_ended() {
                    return;
                }
                let cand = self.make_system_candidate(b, Some(actor_pid), Some(target_pid));
                self.run_candidate(&cand, None, None, None, None, None, false, None);
            }
            if self.is_game_ended() {
                return;
            }
            if matches!(self.capture_post_primary_attack, Some(None)) {
                let snaps = (self.snapshot_active_pet(1), self.snapshot_active_pet(2));
                self.capture_post_primary_attack = Some(Some(snaps));
            }

            // Phase B2: Skill bonus channels (fixed / percent / pure)
            let bonus_channels: Vec<&'static str> =
                if let Some(src) = self.compiled.get_source(SourceKind::Skill, skill_id) {
                    ["fixed", "percent", "pure"]
                        .iter()
                        .copied()
                        .filter(|&ch| {
                            src.blocks.iter().any(|b| {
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
            for ch in bonus_channels {
                if self.is_game_ended() {
                    return;
                }
                self.deal_hurt(
                    Some(actor_pid),
                    Some(target_pid),
                    0.0,
                    ch,
                    0,
                    Some(default_hurt_category(ch)),
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                );
            }
            if self.is_game_ended() {
                return;
            }

            // Phase B3: system:705 (hit anger reward)
            let sys705 = self.collect_system_blocks("onSkillDefault", |b| b.source_id == 705);
            for b in sys705 {
                if self.is_game_ended() {
                    return;
                }
                let cand = self.make_system_candidate(b, Some(actor_pid), Some(target_pid));
                self.run_candidate(&cand, None, None, None, None, None, false, None);
            }
            if self.is_game_ended() {
                return;
            }
        }

        // Phase C: External onSkillDefault blocks matching `when`
        let is_crit = self
            .arena
            .current_move_record
            .as_ref()
            .map(|r| r.critical > 0)
            .or_else(|| {
                self.arena
                    .current_turn_record
                    .as_ref()
                    .map(|r| r.critical > 0)
            })
            .unwrap_or(false);
        let mut allowed_whens: Vec<&str> = vec!["any", if did_hit { "hit" } else { "miss" }];
        if did_hit && is_crit {
            allowed_whens.push("critical");
        }

        let cands = self.collect_skill_default_external_candidates(
            actor_pid,
            target_pid,
            skill_id,
            &allowed_whens,
        );
        for cand in cands {
            if self.is_game_ended() {
                return;
            }
            if !self.is_candidate_still_valid(&cand) {
                continue;
            }
            self.run_candidate(&cand, None, None, None, None, None, false, None);
        }
    }

    pub fn replay_skill_effects(&mut self, actor_pid: i32, target_pid: i32, skill_id: i32) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        if skill_id <= 0 || self.replaying_skills.contains(&skill_id) {
            return;
        }
        let Some(compiled_skill) = self.compiled.get_source(SourceKind::Skill, skill_id).cloned()
        else {
            return;
        };
        let actor_name = self
            .pet(actor_pid)
            .map(|p| p.name.clone())
            .unwrap_or_default();
        self.replaying_skills.insert(skill_id);
        self.push_log(
            "action",
            format!("{} 重现技能「{}」的效果", actor_name, compiled_skill.name),
        );
        let did_hit = self
            .arena
            .current_turn_record
            .as_ref()
            .map(|r| r.hit > 0)
            .unwrap_or(true);
        let is_crit = self
            .arena
            .current_turn_record
            .as_ref()
            .map(|r| r.critical > 0)
            .unwrap_or(false);
        let mut allowed: Vec<&str> = vec!["any", if did_hit { "hit" } else { "miss" }];
        if did_hit && is_crit {
            allowed.push("critical");
        }
        for block in &compiled_skill.blocks {
            if self.is_game_ended() {
                break;
            }
            if block.hook != "onSkillDefault" || block.args.target != "this" {
                continue;
            }
            if !allowed.iter().any(|&w| w == block.args.when) {
                continue;
            }
            let cand = Candidate {
                block: Arc::clone(block),
                owner_pid: Some(actor_pid),
                self_pid: Some(actor_pid),
                oppo_pid: Some(target_pid),
                event_target_pid: Some(actor_pid),
                skill_id: Some(skill_id),
                buff_ctx: None,
                instance_key: format!("replay:{}:{}", actor_pid, block.id),
                source_obj: EffectSource {
                    kind: SourceKind::Skill,
                    id: skill_id,
                    pid: actor_pid,
                },
            };
            self.run_candidate(&cand, None, None, None, None, None, false, None);
        }
        self.replaying_skills.remove(&skill_id);
    }

    pub fn finish_game(&mut self) {
        if self.game_end_fired {
            return;
        }
        self.game_end_fired = true;
        self.phase = BattlePhase::Ended;
        let label = match self.arena.end {
            1 => "左方胜利",
            2 => "右方胜利",
            _ => "平局",
        };
        self.push_log("end", format!("===== 对局结束：{} =====", label));
        self.fire_global_hook("onGameEnd", true);
        self.clear_round_lazy();
        if self.record_ui_timeline {
            let winner = self.arena.end;
            let round = self.arena.round;
            let engine_logs = self.drain_timeline_logs_internal();
            let state = self.get_view_state();
            self.ui_timeline.push(UiTimelineEvent::End {
                winner,
                round,
                engine_logs,
                state,
            });
        }
    }

    // =========================================================================
    // AttrPipeline: Pure Read-Only `read_pet_attr` / `read_skill_attr` + Two-Phase `settle_skill_attr`
    // =========================================================================
    pub fn is_read_only(&self) -> bool {
        self.read_only_depth > 0
    }

    pub fn invalidate_attr_cache(&mut self) {
        self.attr_cache.clear();
    }

    pub fn clear_move_lazy(&mut self) {
        let move_scopes: Vec<String> = self
            .settled_by_scope
            .keys()
            .filter(|k| k.starts_with("move:"))
            .cloned()
            .collect();
        for scope in move_scopes {
            if let Some(entries) = self.settled_by_scope.remove(&scope) {
                for ek in entries {
                    self.settled_lazy.remove(&ek);
                }
            }
        }
        let move_gate_scopes: Vec<String> = self
            .settled_gates_by_scope
            .keys()
            .filter(|k| k.starts_with("move:"))
            .cloned()
            .collect();
        for scope in move_gate_scopes {
            if let Some(entries) = self.settled_gates_by_scope.remove(&scope) {
                for gk in entries {
                    self.settled_gates.remove(&gk);
                }
            }
        }
        self.invalidate_attr_cache();
    }

    pub fn clear_turn_lazy(&mut self) {
        let turn_scopes: Vec<String> = self
            .settled_by_scope
            .keys()
            .filter(|k| k.starts_with("turn:") || k.starts_with("move:"))
            .cloned()
            .collect();
        for scope in turn_scopes {
            if let Some(entries) = self.settled_by_scope.remove(&scope) {
                for ek in entries {
                    self.settled_lazy.remove(&ek);
                }
            }
        }
        let turn_gate_scopes: Vec<String> = self
            .settled_gates_by_scope
            .keys()
            .filter(|k| k.starts_with("turn:") || k.starts_with("move:"))
            .cloned()
            .collect();
        for scope in turn_gate_scopes {
            if let Some(entries) = self.settled_gates_by_scope.remove(&scope) {
                for gk in entries {
                    self.settled_gates.remove(&gk);
                }
            }
        }
        self.invalidate_attr_cache();
    }

    pub fn clear_round_lazy(&mut self) {
        self.settled_lazy.clear();
        self.settled_by_scope.clear();
        self.settled_gates.clear();
        self.settled_gates_by_scope.clear();
        self.invalidate_attr_cache();
    }

    fn gate_cache_key(&self, gate: &CompiledGate, cand: &Candidate) -> (String, String) {
        let owner_pid = cand.owner_pid.or(cand.self_pid).unwrap_or(0);
        let buff_inst = cand.buff_ctx.as_ref().map(|b| b.instance_id).unwrap_or(0);
        let replay_tag = if cand.instance_key.starts_with("replay:") {
            ":replay"
        } else {
            ""
        };
        let bucket = match gate.scope {
            GateScope::Round => format!("round:{}", self.arena.round),
            GateScope::Turn => format!("turn:{}:{}", self.arena.round, self.arena.turn),
            GateScope::Move => {
                let move_idx = self
                    .arena
                    .current_move_record
                    .as_ref()
                    .map(|m| m.move_index)
                    .unwrap_or(0);
                format!("move:{}:{}:{}", self.arena.round, self.arena.turn, move_idx)
            }
        };
        let full_key = format!(
            "{}|pet:{}:src:{}:{}:inst:{}{}|{}",
            bucket,
            owner_pid,
            gate.source_kind.as_str(),
            gate.source_id,
            buff_inst,
            replay_tag,
            gate.id
        );
        (bucket, full_key)
    }

    fn settled_gate_for(&self, guard: &GateGuard, cand: &Candidate) -> Option<SettledGateRecord> {
        let gate = self.compiled.gates.get(&guard.gate_id)?;
        let (_, full_key) = self.gate_cache_key(gate, cand);
        self.settled_gates.get(&full_key).cloned()
    }

    fn settle_gate(&mut self, guard: &GateGuard, cand: &Candidate) -> SettledGateRecord {
        let Some(gate) = self.compiled.gates.get(&guard.gate_id).cloned() else {
            return SettledGateRecord {
                ok: false,
                value: 0.0,
                reason: String::new(),
            };
        };
        let (bucket, full_key) = self.gate_cache_key(&gate, cand);
        if let Some(cached) = self.settled_gates.get(&full_key) {
            return cached.clone();
        }
        let prev_source = self.current_executing_source.replace(cand.source_obj.clone());
        let block_env = Arc::new(BlockEnv {
            self_pid: cand.self_pid,
            oppo_pid: cand.oppo_pid,
            owner_pid: cand.owner_pid,
            event_target_pid: cand.event_target_pid,
            skill_id: cand.skill_id,
            buff_ctx: cand.buff_ctx.clone(),
            event_skill: cand.skill_id.map(|sid| self.make_event_skill_context(sid)),
            event_buff: None,
            event_damage: None,
            event_state_change: None,
            event_pet_change: None,
            event_item: None,
            has_action_event: false,
            source_obj: cand.source_obj.clone(),
            gate_value: None,
        });
        let mut frame = EvalFrame::new(block_env, None);
        let program = Arc::clone(&gate.lazy_program);
        let res = eval_program(self, &program, &mut frame);
        self.current_executing_source = prev_source;

        let (ok, value, reason) = match res {
            Value::Obj(map) => {
                let ok = map.get("ok").map(|v| v.is_truthy()).unwrap_or(false);
                let value = if ok {
                    map.get("value").map(|v| v.as_f64()).unwrap_or(1.0)
                } else {
                    0.0
                };
                let reason = match map.get("reason") {
                    Some(Value::Str(s)) => s.clone(),
                    _ => String::new(),
                };
                (ok, value, reason)
            }
            _ => (false, 0.0, String::new()),
        };

        let source_label = make_source_label(gate.source_kind, &gate.source_name);
        if ok {
            self.push_log(
                "lazy",
                format!(
                    "[Gate结算] {} → {}: 通过（{}）",
                    source_label,
                    gate.effect_name,
                    value.floor() as i32
                ),
            );
        } else {
            let tail = if reason.is_empty() {
                String::new()
            } else {
                format!("（{}）", reason)
            };
            self.push_log(
                "lazy",
                format!("[Gate结算] {} → {}: 未通过{}", source_label, gate.effect_name, tail),
            );
        }

        let rec = SettledGateRecord { ok, value, reason };
        self.settled_gates.insert(full_key.clone(), rec.clone());
        self.settled_gates_by_scope
            .entry(bucket)
            .or_default()
            .push(full_key);
        rec
    }

    pub(crate) fn preview_gate(&mut self, guard: &GateGuard, cand: &Candidate) -> GatePreviewResult {
        let Some(gate) = self.compiled.gates.get(&guard.gate_id).cloned() else {
            return GatePreviewResult::Aborted;
        };
        let (_, full_key) = self.gate_cache_key(&gate, cand);
        if let Some(cached) = self.settled_gates.get(&full_key) {
            return GatePreviewResult::Known {
                ok: cached.ok,
                value_min: cached.value,
                value_max: cached.value,
                chance: None,
            };
        }
        let Some(preview_prog) = gate.preview_program.as_ref().map(Arc::clone) else {
            return GatePreviewResult::Aborted;
        };
        let prev_aborted = self.read_only_aborted;
        self.read_only_aborted = false;
        self.read_only_depth += 1;
        let prev_source = self.current_executing_source.replace(cand.source_obj.clone());
        let block_env = Arc::new(BlockEnv {
            self_pid: cand.self_pid,
            oppo_pid: cand.oppo_pid,
            owner_pid: cand.owner_pid,
            event_target_pid: cand.event_target_pid,
            skill_id: cand.skill_id,
            buff_ctx: cand.buff_ctx.clone(),
            event_skill: cand.skill_id.map(|sid| self.make_event_skill_context(sid)),
            event_buff: None,
            event_damage: None,
            event_state_change: None,
            event_pet_change: None,
            event_item: None,
            has_action_event: false,
            source_obj: cand.source_obj.clone(),
            gate_value: None,
        });
        let mut frame = EvalFrame::new(block_env, None);
        let res = eval_program(self, &preview_prog, &mut frame);
        self.current_executing_source = prev_source;
        self.read_only_depth -= 1;
        let aborted = self.read_only_aborted;
        self.read_only_aborted = prev_aborted;
        if aborted {
            return GatePreviewResult::Aborted;
        }
        match res {
            Value::Obj(map) => {
                let ok = map.get("ok").map(|v| v.is_truthy()).unwrap_or(false);
                if !ok {
                    return GatePreviewResult::Known {
                        ok: false,
                        value_min: 0.0,
                        value_max: 0.0,
                        chance: None,
                    };
                }
                let chance = if let Some(ch_v) = map.get("chance") {
                    let c = ch_v.as_f64();
                    if !c.is_finite() {
                        return GatePreviewResult::Aborted;
                    }
                    let ci = c.floor() as i32;
                    if ci <= 0 {
                        return GatePreviewResult::Known {
                            ok: false,
                            value_min: 0.0,
                            value_max: 0.0,
                            chance: None,
                        };
                    } else if ci >= 100 {
                        None
                    } else {
                        Some(ci)
                    }
                } else {
                    None
                };
                let (value_min, value_max) =
                    if let (Some(min_v), Some(max_v)) = (map.get("min"), map.get("max")) {
                        let a = min_v.as_f64();
                        let b = max_v.as_f64();
                        if !a.is_finite() || !b.is_finite() {
                            return GatePreviewResult::Aborted;
                        }
                        if a <= b { (a, b) } else { (b, a) }
                    } else if let Some(val_v) = map.get("value") {
                        let v = val_v.as_f64();
                        if !v.is_finite() {
                            return GatePreviewResult::Aborted;
                        }
                        (v, v)
                    } else {
                        (1.0, 1.0)
                    };
                GatePreviewResult::Known {
                    ok: true,
                    value_min,
                    value_max,
                    chance,
                }
            }
            _ => GatePreviewResult::Aborted,
        }
    }

    fn scope_key_for(&self, pid: i32, skill_id: i32, attr: &str) -> String {
        if is_round_scoped_skill_attr(attr) {
            format!("round:{}:pet:{}:skill:{}:{}", self.arena.round, pid, skill_id, attr)
        } else if is_turn_scoped_skill_attr(attr) {
            format!(
                "turn:{}:{}:pet:{}:skill:{}:{}",
                self.arena.round, self.arena.turn, pid, skill_id, attr
            )
        } else {
            let move_idx = self
                .arena
                .current_move_record
                .as_ref()
                .map(|m| m.move_index)
                .unwrap_or(0);
            format!(
                "move:{}:{}:{}:pet:{}:skill:{}:{}",
                self.arena.round, self.arena.turn, move_idx, pid, skill_id, attr
            )
        }
    }

    fn apply_clamps(
        &mut self,
        clamp_cands: &[Candidate],
        mut cur: f64,
        event_skill: Option<EventSkillData>,
    ) -> (f64, Vec<AttrModifierRecord>) {
        let mut applied = Vec::new();
        for cand in clamp_cands {
            let mut regs = Vec::new();
            self.run_candidate(
                cand,
                event_skill.clone(),
                None,
                None,
                None,
                None,
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if reg.is_lazy {
                    continue;
                }
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(&cand.source_obj, cond_fn, vec![Value::Num(cur)])
                        .is_truthy()
                    {
                        continue;
                    }
                }
                let operand = if let Some(val_fn) = &reg.value_fn {
                    self.run_closure_with_source(&cand.source_obj, val_fn, vec![Value::Num(cur)])
                        .as_f64()
                } else {
                    reg.amount.unwrap_or(0.0)
                };
                let before = cur;
                cur = reg.op.apply(cur, operand);
                if (cur - before).abs() > 1e-12 {
                    let val = NumVal::Int(operand.floor() as i32);
                    let formatted = format_modifier_value(reg.op, Some(val), false, true);
                    applied.push(AttrModifierRecord {
                        op: reg.op.as_str().to_string(),
                        value: Some(val),
                        value_min: None,
                        value_max: None,
                        is_lazy: false,
                        settled: true,
                        predicted: None,
                        chance: None,
                        active: true,
                        ok: None,
                        reason: None,
                        is_clamp: Some(true),
                        condition_passed: None,
                        changed: None,
                        stage: None,
                        source_kind: cand.block.source_kind.as_str().to_string(),
                        source_id: cand.block.source_id,
                        source_name: cand.block.source_name.clone(),
                        source_label: make_source_label(
                            cand.block.source_kind,
                            &cand.block.source_name,
                        ),
                        description: reg.description.clone(),
                        formatted,
                    });
                }
            }
        }
        (cur, applied)
    }

    pub fn is_immune_side_effect(&mut self, pid: Option<i32>) -> bool {
        let Some(p) = pid.filter(|&id| id > 0) else {
            return false;
        };
        self.read_pet_attr(p, "immuneSideEffect").value > 0
    }

    pub fn read_pet_attr(&mut self, pid: i32, attr: &str) -> AttrCalcResult {
        let cache_key = format!("pet:{}:{}", pid, attr);
        if let Some(cached) = self.attr_cache.get(&cache_key) {
            return match cached {
                AttrCacheEntry::Final(res) => res.clone(),
                AttrCacheEntry::Computing { current } => {
                    let cur_val = *current;
                    self.attr_cycle_hit = true;
                    AttrCalcResult {
                        value: cur_val.floor() as i32,
                        min_value: None,
                        max_value: None,
                        base: cur_val.floor() as i32,
                        modifiers: vec![],
                        has_pending_lazy: false,
                        pending_lazy: vec![],
                    }
                }
            };
        }
        if self.attr_init_stack.contains(&cache_key) {
            self.push_log("error", format!("检测到属性初始值循环依赖：{}", cache_key));
            return AttrCalcResult {
                value: 0,
                min_value: None,
                max_value: None,
                base: 0,
                modifiers: vec![],
                has_pending_lazy: false,
                pending_lazy: vec![],
            };
        }

        self.read_only_depth += 1;
        let result = self.read_pet_attr_inner(pid, attr, &cache_key);
        self.read_only_depth -= 1;
        result
    }

    fn read_pet_attr_inner(&mut self, pid: i32, attr: &str, cache_key: &str) -> AttrCalcResult {
        self.attr_init_stack.insert(cache_key.to_string());
        let mut initial = 0.0f64;

        // Check `specific` override on `PetInit` if configured (e.g., custom boss stats)
        let specific_override = self.pet(pid).and_then(|p| match attr {
            "atk" => p.init.specific_atk,
            "def" => p.init.specific_def,
            "spk" => p.init.specific_spk,
            "spf" => p.init.specific_spf,
            "spd" => p.init.specific_spd,
            _ => None,
        });

        if let Some(ov) = specific_override {
            let stage = self
                .pet(pid)
                .map(|p| match attr {
                    "atk" => p.atk_stage,
                    "def" => p.def_stage,
                    "spk" => p.spk_stage,
                    "spf" => p.spf_stage,
                    "spd" => p.spd_stage,
                    _ => 0,
                })
                .unwrap_or(0);
            initial = (ov as f64) * (2.0 + (stage.max(0) as f64)) / (2.0 - (stage.min(0) as f64));
        } else {
            let init_cands = self.collect_pet_attr_candidates(pid, attr, "init");
            if init_cands.is_empty() {
                if let Some(p) = self.pet(pid) {
                    initial = match attr {
                        "sex" => p.sex as f64,
                        "type1" => p.type1 as f64,
                        "type2" => p.type2 as f64,
                        "canSwitch" | "canChangeWeather" | "featureEnabled" => 1.0,
                        _ => 0.0,
                    };
                }
            }
            for cand in &init_cands {
                let mut regs = Vec::new();
                self.run_candidate(cand, None, None, None, None, None, false, Some(&mut regs));
                for reg in regs {
                    if reg.is_lazy {
                        continue;
                    }
                    if let Some(cond_fn) = &reg.condition_fn {
                        if !self
                            .run_closure_with_source(
                                &cand.source_obj,
                                cond_fn,
                                vec![Value::Num(initial)],
                            )
                            .is_truthy()
                        {
                            continue;
                        }
                    }
                    let operand = if let Some(val_fn) = &reg.value_fn {
                        self.run_closure_with_source(
                            &cand.source_obj,
                            val_fn,
                            vec![Value::Num(initial)],
                        )
                        .as_f64()
                    } else {
                        reg.amount.unwrap_or(0.0)
                    };
                    initial = reg.op.apply(initial, operand);
                }
            }
        }
        self.attr_init_stack.remove(cache_key);

        let prev_cycle_hit = self.attr_cycle_hit;
        self.attr_cycle_hit = false;

        let clamp_cands = self.collect_pet_attr_candidates(pid, attr, "clamp");
        let modify_cands = self.collect_pet_attr_candidates(pid, attr, "modify");
        let post_cands = self.collect_pet_attr_candidates(pid, attr, "post");
        let (mut cur, _) = self.apply_clamps(&clamp_cands, initial, None);
        self.attr_cache
            .insert(cache_key.to_string(), AttrCacheEntry::Computing { current: cur });
        let mut modifiers = Vec::new();

        for phase_cands in [&modify_cands, &post_cands] {
            for cand in phase_cands {
                let mut regs = Vec::new();
                self.run_candidate(cand, None, None, None, None, None, false, Some(&mut regs));
                for reg in regs {
                    if reg.is_lazy {
                        continue;
                    }
                    let source_label =
                        make_source_label(cand.block.source_kind, &cand.block.source_name);
                    let cond_ok = match &reg.condition_fn {
                        Some(cf) => self
                            .run_closure_with_source(&cand.source_obj, cf, vec![Value::Num(cur)])
                            .is_truthy(),
                        None => true,
                    };
                    if !cond_ok {
                        let preview_val = if reg.value_fn.is_some() {
                            None
                        } else {
                            Some(NumVal::Int(reg.amount.unwrap_or(0.0).floor() as i32))
                        };
                        let formatted = format_modifier_value(reg.op, preview_val, false, true);
                        modifiers.push(AttrModifierRecord {
                            op: reg.op.as_str().to_string(),
                            value: preview_val,
                            value_min: None,
                            value_max: None,
                            is_lazy: false,
                            settled: false,
                            predicted: None,
                            chance: None,
                            active: false,
                            ok: None,
                            reason: None,
                            is_clamp: None,
                            condition_passed: Some(false),
                            changed: None,
                            stage: None,
                            source_kind: cand.block.source_kind.as_str().to_string(),
                            source_id: cand.block.source_id,
                            source_name: cand.block.source_name.clone(),
                            source_label,
                            description: reg.description.clone(),
                            formatted,
                        });
                        continue;
                    }
                    let operand = if let Some(val_fn) = &reg.value_fn {
                        self.run_closure_with_source(&cand.source_obj, val_fn, vec![Value::Num(cur)])
                            .as_f64()
                    } else {
                        reg.amount.unwrap_or(0.0)
                    };
                    cur = reg.op.apply(cur, operand);
                    let (clamped_val, clamped_mods) = self.apply_clamps(&clamp_cands, cur, None);
                    cur = clamped_val;
                    self.attr_cache.insert(
                        cache_key.to_string(),
                        AttrCacheEntry::Computing { current: cur },
                    );
                    let shown = NumVal::display_operand(reg.op, operand);
                    let formatted = format_modifier_value(reg.op, Some(shown), false, true);
                    modifiers.push(AttrModifierRecord {
                        op: reg.op.as_str().to_string(),
                        value: Some(shown),
                        value_min: None,
                        value_max: None,
                        is_lazy: false,
                        settled: true,
                        predicted: None,
                        chance: None,
                        active: true,
                        ok: None,
                        reason: None,
                        is_clamp: None,
                        condition_passed: Some(true),
                        changed: None,
                        stage: None,
                        source_kind: cand.block.source_kind.as_str().to_string(),
                        source_id: cand.block.source_id,
                        source_name: cand.block.source_name.clone(),
                        source_label,
                        description: reg.description.clone(),
                        formatted,
                    });
                    modifiers.extend(clamped_mods);
                }
            }
        }

        let local_cycle_hit = self.attr_cycle_hit;
        self.attr_cycle_hit = prev_cycle_hit;

        let res = AttrCalcResult {
            value: cur.floor() as i32,
            min_value: None,
            max_value: None,
            base: initial.floor() as i32,
            modifiers,
            has_pending_lazy: false,
            pending_lazy: vec![],
        };
        if local_cycle_hit {
            self.attr_cache.remove(cache_key);
        } else {
            self.attr_cache
                .insert(cache_key.to_string(), AttrCacheEntry::Final(res.clone()));
        }
        res
    }

    pub(crate) fn eval_attr_preview(
        &mut self,
        source_obj: &EffectSource,
        pf: &ClosureData,
        cur: f64,
    ) -> PreviewEvalResult {
        let prev_aborted = self.read_only_aborted;
        self.read_only_aborted = false;
        let res = self.run_closure_with_source(source_obj, pf, vec![Value::Num(cur)]);
        let aborted = self.read_only_aborted;
        self.read_only_aborted = prev_aborted;
        if aborted {
            return PreviewEvalResult::Aborted;
        }
        match res {
            Value::Obj(map) => {
                let ok = map.get("ok").map(|v| v.is_truthy()).unwrap_or(false);
                if !ok {
                    return PreviewEvalResult::Inactive;
                }
                let chance = if let Some(ch_v) = map.get("chance") {
                    let c = ch_v.as_f64();
                    if !c.is_finite() {
                        return PreviewEvalResult::Aborted;
                    }
                    let ci = c.floor() as i32;
                    if ci <= 0 {
                        return PreviewEvalResult::Inactive;
                    } else if ci >= 100 {
                        None
                    } else {
                        Some(ci)
                    }
                } else {
                    None
                };
                if let (Some(min_v), Some(max_v)) = (map.get("min"), map.get("max")) {
                    let a = min_v.as_f64();
                    let b = max_v.as_f64();
                    if !a.is_finite() || !b.is_finite() {
                        return PreviewEvalResult::Aborted;
                    }
                    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
                    if (hi - lo).abs() <= 1e-9 {
                        PreviewEvalResult::Value { val: lo, chance }
                    } else {
                        PreviewEvalResult::Range { lo, hi, chance }
                    }
                } else if let Some(val_v) = map.get("value") {
                    let n = val_v.as_f64();
                    if !n.is_finite() {
                        PreviewEvalResult::Aborted
                    } else {
                        PreviewEvalResult::Value { val: n, chance }
                    }
                } else {
                    PreviewEvalResult::Aborted
                }
            }
            _ => PreviewEvalResult::Aborted,
        }
    }

    pub(crate) fn eval_attr_preview_endpoints(
        &mut self,
        source_obj: &EffectSource,
        pf: &ClosureData,
        op: AttrOp,
        cur_min: f64,
        cur_max: f64,
    ) -> Option<Option<(f64, f64, f64, f64, Option<i32>)>> {
        // Returns:
        // - None => Aborted (fallback to ?)
        // - Some(None) => Inactive ({ ok: false } or chance <= 0)
        // - Some(Some((next_min, next_max, op_min, op_max, chance))) => Active
        let r_lo = self.eval_attr_preview(source_obj, pf, cur_min);
        let r_hi = if (cur_max - cur_min).abs() > 1e-9 {
            self.eval_attr_preview(source_obj, pf, cur_max)
        } else {
            r_lo
        };
        if matches!(r_lo, PreviewEvalResult::Aborted) || matches!(r_hi, PreviewEvalResult::Aborted)
        {
            return None;
        }
        if matches!(r_lo, PreviewEvalResult::Inactive)
            && matches!(r_hi, PreviewEvalResult::Inactive)
        {
            return Some(None);
        }
        let apply_one = |c: f64, r: PreviewEvalResult| -> ((f64, f64), Option<(f64, f64)>, Option<i32>) {
            match r {
                PreviewEvalResult::Inactive | PreviewEvalResult::Aborted => ((c, c), None, None),
                PreviewEvalResult::Value { val, chance } => {
                    let out = op.apply(c, val);
                    let bounds = if chance.is_some() {
                        (c.min(out), c.max(out))
                    } else {
                        (out, out)
                    };
                    (bounds, Some((val, val)), chance)
                }
                PreviewEvalResult::Range { lo, hi, chance } => {
                    let (a, b) = op.apply_range(c, c, lo, hi);
                    let bounds = if chance.is_some() {
                        (c.min(a).min(b), c.max(a).max(b))
                    } else {
                        (a, b)
                    };
                    (bounds, Some((lo, hi)), chance)
                }
            }
        };
        let (out_lo, op_lo, ch_lo) = apply_one(cur_min, r_lo);
        let (out_hi, op_hi, ch_hi) = apply_one(cur_max, r_hi);
        let next_min = out_lo.0.min(out_lo.1).min(out_hi.0).min(out_hi.1);
        let next_max = out_lo.0.max(out_lo.1).max(out_hi.0).max(out_hi.1);
        let (disp_min, disp_max) = match (op_lo, op_hi) {
            (Some((a1, b1)), Some((a2, b2))) => (a1.min(a2), b1.max(b2)),
            (Some((a1, b1)), None) => (a1, b1),
            (None, Some((a2, b2))) => (a2, b2),
            (None, None) => return Some(None),
        };
        let chance_opt = ch_lo.or(ch_hi);
        Some(Some((next_min, next_max, disp_min, disp_max, chance_opt)))
    }

    pub fn read_skill_attr(
        &mut self,
        pid: i32,
        skill_id: i32,
        attr: &str,
        skip_cache: bool,
    ) -> AttrCalcResult {
        self.read_skill_attr_with_mode(pid, skill_id, attr, skip_cache, false)
    }

    pub fn read_skill_attr_preview(
        &mut self,
        pid: i32,
        skill_id: i32,
        attr: &str,
    ) -> AttrCalcResult {
        self.read_skill_attr_with_mode(pid, skill_id, attr, false, true)
    }

    fn read_skill_attr_with_mode(
        &mut self,
        pid: i32,
        skill_id: i32,
        attr: &str,
        skip_cache: bool,
        eval_preview: bool,
    ) -> AttrCalcResult {
        let scope_key = self.scope_key_for(pid, skill_id, attr);
        let cache_key = if eval_preview {
            format!("skill_preview:{}:{}:{}", pid, skill_id, attr)
        } else {
            format!("skill:{}:{}:{}", pid, skill_id, attr)
        };
        if !skip_cache {
            if let Some(cached) = self.attr_cache.get(&cache_key) {
                return match cached {
                    AttrCacheEntry::Final(res) => res.clone(),
                    AttrCacheEntry::Computing { current } => {
                        self.attr_cycle_hit = true;
                        AttrCalcResult {
                            value: current.floor() as i32,
                            min_value: None,
                            max_value: None,
                            base: current.floor() as i32,
                            modifiers: vec![],
                            has_pending_lazy: false,
                            pending_lazy: vec![],
                        }
                    }
                };
            }
        }
        if self.attr_init_stack.contains(&cache_key) {
            self.push_log(
                "error",
                format!("检测到技能属性初始值循环依赖：{}", cache_key),
            );
            return AttrCalcResult {
                value: 0,
                min_value: None,
                max_value: None,
                base: 0,
                modifiers: vec![],
                has_pending_lazy: false,
                pending_lazy: vec![],
            };
        }

        self.read_only_depth += 1;
        let res = self.read_skill_attr_inner(
            pid,
            skill_id,
            attr,
            &scope_key,
            &cache_key,
            eval_preview,
        );
        self.read_only_depth -= 1;
        res
    }

    fn read_skill_attr_inner(
        &mut self,
        pid: i32,
        skill_id: i32,
        attr: &str,
        scope_key: &str,
        cache_key: &str,
        eval_preview: bool,
    ) -> AttrCalcResult {
        let event_skill = self.make_event_skill_context(skill_id);
        self.attr_init_stack.insert(cache_key.to_string());
        let mut initial = 0.0f64;

        let init_cands = self.collect_skill_attr_candidates(pid, skill_id, attr, "init");
        if init_cands.is_empty() {
            let cfg = self.skill_cfg(skill_id);
            initial = match attr {
                "category" => cfg.category as f64,
                "type1" => cfg.type1 as f64,
                "moveCount" => 1.0,
                "guaranteedCombo" | "attackMode" => 0.0,
                "criticalDamageRate" => 200.0,
                "selfAtkStage" => self.pet(pid).map(|p| p.atk_stage as f64).unwrap_or(0.0),
                "selfSpkStage" => self.pet(pid).map(|p| p.spk_stage as f64).unwrap_or(0.0),
                "oppoEvasionRate" => self
                    .opponent_pid(pid)
                    .map(|op| self.read_pet_attr(op, "evasionRate").value as f64)
                    .unwrap_or(0.0),
                _ => 0.0,
            };
        }
        for cand in &init_cands {
            let mut regs = Vec::new();
            self.run_candidate(
                cand,
                Some(event_skill.clone()),
                None,
                None,
                None,
                None,
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if reg.is_lazy {
                    continue;
                }
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(
                            &cand.source_obj,
                            cond_fn,
                            vec![Value::Num(initial)],
                        )
                        .is_truthy()
                    {
                        continue;
                    }
                }
                let operand = if let Some(val_fn) = &reg.value_fn {
                    self.run_closure_with_source(
                        &cand.source_obj,
                        val_fn,
                        vec![Value::Num(initial)],
                    )
                    .as_f64()
                } else {
                    reg.amount.unwrap_or(0.0)
                };
                initial = reg.op.apply(initial, operand);
            }
        }
        self.attr_init_stack.remove(cache_key);

        self.attr_cache.insert(
            cache_key.to_string(),
            AttrCacheEntry::Computing { current: initial },
        );

        let clamp_cands = self.collect_skill_attr_candidates(pid, skill_id, attr, "clamp");
        let modify_cands = self.collect_skill_attr_candidates(pid, skill_id, attr, "modify");
        let (init_clamped, _) = self.apply_clamps(&clamp_cands, initial, Some(event_skill.clone()));
        let mut cur_min = init_clamped;
        let mut cur_max = init_clamped;
        let mut modifiers = Vec::new();
        let mut pending_lazy = Vec::new();
        let mut has_unpreviewed_lazy = false;
        let mut matched_settled_keys = HashSet::new();

        for cand in &modify_cands {
            let mut gate_value_for_cand: Option<f64> = None;
            if let Some(guard) = cand.block.gate_guard.clone() {
                if let Some(settled_gate) = self.settled_gate_for(&guard, cand) {
                    if settled_gate.ok != guard.expect_ok {
                        continue;
                    }
                    gate_value_for_cand = Some(settled_gate.value);
                } else if eval_preview {
                    let source_label =
                        make_source_label(cand.block.source_kind, &cand.block.source_name);
                    match self.preview_gate(&guard, cand) {
                        GatePreviewResult::Known {
                            ok,
                            value_min,
                            value_max,
                            chance,
                        } => {
                            if chance.is_none() && ok != guard.expect_ok {
                                continue;
                            }
                            let eff_chance =
                                chance.map(|c| if guard.expect_ok { c } else { 100 - c });
                            let gv_lo = if guard.expect_ok { value_min } else { 0.0 };
                            let gv_hi = if guard.expect_ok { value_max } else { 0.0 };
                            let mut regs_lo = Vec::new();
                            self.run_candidate_with_gate_value(
                                cand,
                                Some(event_skill.clone()),
                                None,
                                None,
                                None,
                                None,
                                None,
                                false,
                                Some(&mut regs_lo),
                                Some(gv_lo),
                            );
                            let regs_hi = if (gv_hi - gv_lo).abs() > 1e-9 {
                                let mut rh = Vec::new();
                                self.run_candidate_with_gate_value(
                                    cand,
                                    Some(event_skill.clone()),
                                    None,
                                    None,
                                    None,
                                    None,
                                    None,
                                    false,
                                    Some(&mut rh),
                                    Some(gv_hi),
                                );
                                Some(rh)
                            } else {
                                None
                            };
                            for (reg_idx, reg) in regs_lo.into_iter().enumerate() {
                                let cond_ok = match &reg.condition_fn {
                                    Some(cf) => {
                                        let ok_lo = self
                                            .run_closure_with_source(
                                                &cand.source_obj,
                                                cf,
                                                vec![Value::Num(cur_min)],
                                            )
                                            .is_truthy();
                                        if ok_lo || (cur_max - cur_min).abs() <= 1e-9 {
                                            ok_lo
                                        } else {
                                            self.run_closure_with_source(
                                                &cand.source_obj,
                                                cf,
                                                vec![Value::Num(cur_max)],
                                            )
                                            .is_truthy()
                                        }
                                    }
                                    None => true,
                                };
                                if !cond_ok {
                                    continue;
                                }
                                if reg.is_lazy {
                                    if let Some(pf) = reg.preview_fn.clone() {
                                        if let Some(Some((
                                            n_min0,
                                            n_max0,
                                            op_min,
                                            op_max,
                                            ch_opt,
                                        ))) = self.eval_attr_preview_endpoints(
                                            &cand.source_obj,
                                            &pf,
                                            reg.op,
                                            cur_min,
                                            cur_max,
                                        ) {
                                            let combined_ch = match (eff_chance, ch_opt) {
                                                (Some(a), Some(b)) => {
                                                    Some(((a * b + 50) / 100).clamp(1, 99))
                                                }
                                                (a, b) => a.or(b),
                                            };
                                            let (n_min, n_max) = if eff_chance.is_some() {
                                                (cur_min.min(n_min0), cur_max.max(n_max0))
                                            } else {
                                                (n_min0, n_max0)
                                            };
                                            let (c_min, mods_min) = self.apply_clamps(
                                                &clamp_cands,
                                                n_min,
                                                Some(event_skill.clone()),
                                            );
                                            let (c_max, mods_max) = if (n_max - n_min).abs() > 1e-9
                                            {
                                                self.apply_clamps(
                                                    &clamp_cands,
                                                    n_max,
                                                    Some(event_skill.clone()),
                                                )
                                            } else {
                                                (c_min, vec![])
                                            };
                                            cur_min = c_min.min(c_max);
                                            cur_max = c_min.max(c_max);
                                            let is_range = (op_max - op_min).abs() > 1e-9;
                                            let (val_opt, vmin_opt, vmax_opt) = if is_range {
                                                (
                                                    None,
                                                    Some(NumVal::display_operand(reg.op, op_min)),
                                                    Some(NumVal::display_operand(reg.op, op_max)),
                                                )
                                            } else {
                                                (
                                                    Some(NumVal::display_operand(reg.op, op_min)),
                                                    None,
                                                    None,
                                                )
                                            };
                                            let formatted = format_predicted_modifier_value(
                                                reg.op,
                                                val_opt,
                                                vmin_opt,
                                                vmax_opt,
                                                combined_ch,
                                            );
                                            modifiers.push(AttrModifierRecord {
                                                op: reg.op.as_str().to_string(),
                                                value: val_opt,
                                                value_min: vmin_opt,
                                                value_max: vmax_opt,
                                                is_lazy: true,
                                                settled: false,
                                                predicted: Some(true),
                                                chance: combined_ch,
                                                active: true,
                                                ok: Some(true),
                                                reason: None,
                                                is_clamp: None,
                                                condition_passed: Some(true),
                                                changed: None,
                                                stage: None,
                                                source_kind: cand
                                                    .block
                                                    .source_kind
                                                    .as_str()
                                                    .to_string(),
                                                source_id: cand.block.source_id,
                                                source_name: cand.block.source_name.clone(),
                                                source_label: source_label.clone(),
                                                description: reg.description.clone(),
                                                formatted,
                                            });
                                            modifiers.extend(if !mods_max.is_empty() {
                                                mods_max
                                            } else {
                                                mods_min
                                            });
                                            continue;
                                        }
                                    }
                                    has_unpreviewed_lazy = true;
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
                                        stage: None,
                                        source_kind: cand.block.source_kind.as_str().to_string(),
                                        source_id: cand.block.source_id,
                                        source_name: cand.block.source_name.clone(),
                                        source_label: source_label.clone(),
                                        description: reg.description.clone(),
                                        formatted,
                                    });
                                    continue;
                                }
                                let eval_operand_bounds = |this: &mut Self, r: &AttrReg| -> (f64, f64) {
                                    if let Some(vf) = &r.value_fn {
                                        let a = this
                                            .run_closure_with_source(
                                                &cand.source_obj,
                                                vf,
                                                vec![Value::Num(cur_min)],
                                            )
                                            .as_f64();
                                        let b = if (cur_max - cur_min).abs() > 1e-9 {
                                            this.run_closure_with_source(
                                                &cand.source_obj,
                                                vf,
                                                vec![Value::Num(cur_max)],
                                            )
                                            .as_f64()
                                        } else {
                                            a
                                        };
                                        (a.min(b), a.max(b))
                                    } else {
                                        let v = r.amount.unwrap_or(0.0);
                                        (v, v)
                                    }
                                };
                                let (mut op_lo, mut op_hi) = eval_operand_bounds(self, &reg);
                                if let Some(r_hi) = regs_hi.as_ref().and_then(|v| v.get(reg_idx)) {
                                    let (h_lo, h_hi) = eval_operand_bounds(self, r_hi);
                                    op_lo = op_lo.min(h_lo);
                                    op_hi = op_hi.max(h_hi);
                                }
                                let (out_lo, out_hi) =
                                    reg.op.apply_range(cur_min, cur_max, op_lo, op_hi);
                                let (n_min, n_max) = if eff_chance.is_some() {
                                    (cur_min.min(out_lo), cur_max.max(out_hi))
                                } else {
                                    (out_lo, out_hi)
                                };
                                let (c_min, mods_min) = self.apply_clamps(
                                    &clamp_cands,
                                    n_min,
                                    Some(event_skill.clone()),
                                );
                                let (c_max, mods_max) = if (n_max - n_min).abs() > 1e-9 {
                                    self.apply_clamps(
                                        &clamp_cands,
                                        n_max,
                                        Some(event_skill.clone()),
                                    )
                                } else {
                                    (c_min, vec![])
                                };
                                cur_min = c_min.min(c_max);
                                cur_max = c_min.max(c_max);
                                let is_range = (op_hi - op_lo).abs() > 1e-9;
                                let (val_opt, vmin_opt, vmax_opt) = if is_range {
                                    (
                                        None,
                                        Some(NumVal::display_operand(reg.op, op_lo)),
                                        Some(NumVal::display_operand(reg.op, op_hi)),
                                    )
                                } else {
                                    (Some(NumVal::display_operand(reg.op, op_lo)), None, None)
                                };
                                let formatted = format_predicted_modifier_value(
                                    reg.op, val_opt, vmin_opt, vmax_opt, eff_chance,
                                );
                                modifiers.push(AttrModifierRecord {
                                    op: reg.op.as_str().to_string(),
                                    value: val_opt,
                                    value_min: vmin_opt,
                                    value_max: vmax_opt,
                                    is_lazy: true,
                                    settled: false,
                                    predicted: Some(true),
                                    chance: eff_chance,
                                    active: true,
                                    ok: Some(true),
                                    reason: None,
                                    is_clamp: None,
                                    condition_passed: Some(true),
                                    changed: None,
                                    stage: None,
                                    source_kind: cand.block.source_kind.as_str().to_string(),
                                    source_id: cand.block.source_id,
                                    source_name: cand.block.source_name.clone(),
                                    source_label: source_label.clone(),
                                    description: reg.description.clone(),
                                    formatted,
                                });
                                modifiers.extend(if !mods_max.is_empty() {
                                    mods_max
                                } else {
                                    mods_min
                                });
                            }
                            continue;
                        }
                        GatePreviewResult::Aborted => {
                            has_unpreviewed_lazy = true;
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
                                stage: None,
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
                    // Unsettled gate in settle-collect / non-preview read-only mode: defer to Step 2
                    let source_label =
                        make_source_label(cand.block.source_kind, &cand.block.source_name);
                    let entry_key = format!("{}|gate|{}|{}", scope_key, guard.gate_id, cand.instance_key);
                    has_unpreviewed_lazy = true;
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
                        stage: None,
                        source_kind: cand.block.source_kind.as_str().to_string(),
                        source_id: cand.block.source_id,
                        source_name: cand.block.source_name.clone(),
                        source_label: source_label.clone(),
                        description: String::new(),
                        formatted: "?".to_string(),
                    });
                    pending_lazy.push(PendingLazyEntry {
                        entry_key,
                        scope_key: scope_key.to_string(),
                        cand: cand.clone(),
                        reg: None,
                        gate_guard: Some(guard),
                        cur_before: cur_min,
                        source_label,
                        event_skill: event_skill.clone(),
                    });
                    continue;
                }
            }
            let mut regs = Vec::new();
            self.run_candidate_with_gate_value(
                cand,
                Some(event_skill.clone()),
                None,
                None,
                None,
                None,
                None,
                false,
                Some(&mut regs),
                gate_value_for_cand,
            );
            for (reg_idx, reg) in regs.into_iter().enumerate() {
                let source_label =
                    make_source_label(cand.block.source_kind, &cand.block.source_name);
                let entry_key = format!("{}|{}|{}", scope_key, cand.instance_key, reg_idx);

                if reg.is_lazy {
                    if let Some(settled) = self.settled_lazy.get(&entry_key).cloned() {
                        matched_settled_keys.insert(entry_key);
                        if settled.ok {
                            let (n_min, n_max) =
                                reg.op.apply_range(cur_min, cur_max, settled.value, settled.value);
                            let (c_min, mods_min) =
                                self.apply_clamps(&clamp_cands, n_min, Some(event_skill.clone()));
                            let (c_max, mods_max) = if (n_max - n_min).abs() > 1e-9 {
                                self.apply_clamps(&clamp_cands, n_max, Some(event_skill.clone()))
                            } else {
                                (c_min, vec![])
                            };
                            cur_min = c_min.min(c_max);
                            cur_max = c_min.max(c_max);
                            let shown = NumVal::display_operand(reg.op, settled.value);
                            let formatted = format_modifier_value(reg.op, Some(shown), true, true);
                            modifiers.push(AttrModifierRecord {
                                op: reg.op.as_str().to_string(),
                                value: Some(shown),
                                value_min: None,
                                value_max: None,
                                is_lazy: true,
                                settled: true,
                                predicted: None,
                                chance: None,
                                active: true,
                                ok: Some(true),
                                reason: None,
                                is_clamp: None,
                                condition_passed: Some(true),
                                changed: None,
                                stage: None,
                                source_kind: cand.block.source_kind.as_str().to_string(),
                                source_id: cand.block.source_id,
                                source_name: cand.block.source_name.clone(),
                                source_label,
                                description: reg.description.clone(),
                                formatted,
                            });
                            modifiers.extend(if !mods_max.is_empty() { mods_max } else { mods_min });
                        } else {
                            let formatted = format_modifier_value(reg.op, None, true, false);
                            modifiers.push(AttrModifierRecord {
                                op: reg.op.as_str().to_string(),
                                value: None,
                                value_min: None,
                                value_max: None,
                                is_lazy: true,
                                settled: true,
                                predicted: None,
                                chance: None,
                                active: false,
                                ok: Some(false),
                                reason: Some(settled.reason.clone()),
                                is_clamp: None,
                                condition_passed: Some(true),
                                changed: None,
                                stage: None,
                                source_kind: cand.block.source_kind.as_str().to_string(),
                                source_id: cand.block.source_id,
                                source_name: cand.block.source_name.clone(),
                                source_label,
                                description: reg.description.clone(),
                                formatted,
                            });
                        }
                        continue;
                    }

                    // Unsettled lazy: strictly DO NOT execute lazy_fn inside read-only!
                    let cond_ok = match &reg.condition_fn {
                        Some(cf) => {
                            let ok_lo = self
                                .run_closure_with_source(
                                    &cand.source_obj,
                                    cf,
                                    vec![Value::Num(cur_min)],
                                )
                                .is_truthy();
                            if ok_lo || (cur_max - cur_min).abs() <= 1e-9 {
                                ok_lo
                            } else {
                                self.run_closure_with_source(
                                    &cand.source_obj,
                                    cf,
                                    vec![Value::Num(cur_max)],
                                )
                                .is_truthy()
                            }
                        }
                        None => true,
                    };

                    if cond_ok && eval_preview {
                        if let Some(pf) = reg.preview_fn.clone() {
                            match self.eval_attr_preview_endpoints(
                                &cand.source_obj,
                                &pf,
                                reg.op,
                                cur_min,
                                cur_max,
                            ) {
                                Some(Some((n_min, n_max, op_min, op_max, chance_opt))) => {
                                    let (c_min, mods_min) = self.apply_clamps(
                                        &clamp_cands,
                                        n_min,
                                        Some(event_skill.clone()),
                                    );
                                    let (c_max, mods_max) = if (n_max - n_min).abs() > 1e-9 {
                                        self.apply_clamps(
                                            &clamp_cands,
                                            n_max,
                                            Some(event_skill.clone()),
                                        )
                                    } else {
                                        (c_min, vec![])
                                    };
                                    cur_min = c_min.min(c_max);
                                    cur_max = c_min.max(c_max);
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
                                        changed: None,
                                        stage: None,
                                        source_kind: cand.block.source_kind.as_str().to_string(),
                                        source_id: cand.block.source_id,
                                        source_name: cand.block.source_name.clone(),
                                        source_label,
                                        description: reg.description.clone(),
                                        formatted,
                                    });
                                    modifiers.extend(if !mods_max.is_empty() {
                                        mods_max
                                    } else {
                                        mods_min
                                    });
                                    continue;
                                }
                                Some(None) => {
                                    let formatted =
                                        format_modifier_value(reg.op, None, true, false);
                                    modifiers.push(AttrModifierRecord {
                                        op: reg.op.as_str().to_string(),
                                        value: None,
                                        value_min: None,
                                        value_max: None,
                                        is_lazy: true,
                                        settled: false,
                                        predicted: Some(true),
                                        chance: None,
                                        active: false,
                                        ok: Some(false),
                                        reason: None,
                                        is_clamp: None,
                                        condition_passed: Some(true),
                                        changed: None,
                                        stage: None,
                                        source_kind: cand.block.source_kind.as_str().to_string(),
                                        source_id: cand.block.source_id,
                                        source_name: cand.block.source_name.clone(),
                                        source_label,
                                        description: reg.description.clone(),
                                        formatted,
                                    });
                                    continue;
                                }
                                None => {
                                    // Preview aborted (e.g. accidental write/RNG): fallback to ?
                                }
                            }
                        }
                    }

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
                        active: cond_ok,
                        ok: None,
                        reason: None,
                        is_clamp: None,
                        condition_passed: Some(cond_ok),
                        changed: None,
                        stage: None,
                        source_kind: cand.block.source_kind.as_str().to_string(),
                        source_id: cand.block.source_id,
                        source_name: cand.block.source_name.clone(),
                        source_label: source_label.clone(),
                        description: reg.description.clone(),
                        formatted,
                    });
                    if cond_ok {
                        has_unpreviewed_lazy = true;
                        pending_lazy.push(PendingLazyEntry {
                            entry_key,
                            scope_key: scope_key.to_string(),
                            cand: cand.clone(),
                            reg: Some(reg),
                            gate_guard: None,
                            cur_before: cur_min,
                            source_label,
                            event_skill: event_skill.clone(),
                        });
                    }
                    continue;
                }

                // Non-lazy modifier
                let cond_ok = match &reg.condition_fn {
                    Some(cf) => {
                        let ok_lo = self
                            .run_closure_with_source(
                                &cand.source_obj,
                                cf,
                                vec![Value::Num(cur_min)],
                            )
                            .is_truthy();
                        if ok_lo || (cur_max - cur_min).abs() <= 1e-9 {
                            ok_lo
                        } else {
                            self.run_closure_with_source(
                                &cand.source_obj,
                                cf,
                                vec![Value::Num(cur_max)],
                            )
                            .is_truthy()
                        }
                    }
                    None => true,
                };
                if !cond_ok {
                    let preview_val = if reg.value_fn.is_some() {
                        None
                    } else {
                        Some(NumVal::Int(reg.amount.unwrap_or(0.0).floor() as i32))
                    };
                    let formatted = format_modifier_value(reg.op, preview_val, false, true);
                    modifiers.push(AttrModifierRecord {
                        op: reg.op.as_str().to_string(),
                        value: preview_val,
                        value_min: None,
                        value_max: None,
                        is_lazy: false,
                        settled: false,
                        predicted: None,
                        chance: None,
                        active: false,
                        ok: None,
                        reason: None,
                        is_clamp: None,
                        condition_passed: Some(false),
                        changed: None,
                        stage: None,
                        source_kind: cand.block.source_kind.as_str().to_string(),
                        source_id: cand.block.source_id,
                        source_name: cand.block.source_name.clone(),
                        source_label,
                        description: reg.description.clone(),
                        formatted,
                    });
                    continue;
                }
                let (n_min, n_max, op_lo, op_hi) = if let Some(val_fn) = &reg.value_fn {
                    let v_lo = self
                        .run_closure_with_source(
                            &cand.source_obj,
                            val_fn,
                            vec![Value::Num(cur_min)],
                        )
                        .as_f64();
                    let v_hi = if (cur_max - cur_min).abs() > 1e-9 {
                        self.run_closure_with_source(
                            &cand.source_obj,
                            val_fn,
                            vec![Value::Num(cur_max)],
                        )
                        .as_f64()
                    } else {
                        v_lo
                    };
                    let out_lo = reg.op.apply(cur_min, v_lo);
                    let out_hi = reg.op.apply(cur_max, v_hi);
                    (
                        out_lo.min(out_hi),
                        out_lo.max(out_hi),
                        v_lo.min(v_hi),
                        v_lo.max(v_hi),
                    )
                } else {
                    let operand = reg.amount.unwrap_or(0.0);
                    let (a, b) = reg.op.apply_range(cur_min, cur_max, operand, operand);
                    (a, b, operand, operand)
                };
                let (c_min, mods_min) =
                    self.apply_clamps(&clamp_cands, n_min, Some(event_skill.clone()));
                let (c_max, mods_max) = if (n_max - n_min).abs() > 1e-9 {
                    self.apply_clamps(&clamp_cands, n_max, Some(event_skill.clone()))
                } else {
                    (c_min, vec![])
                };
                cur_min = c_min.min(c_max);
                cur_max = c_min.max(c_max);
                let is_range = (op_hi - op_lo).abs() > 1e-9;
                let (val_opt, vmin_opt, vmax_opt, formatted) = if is_range {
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
                    is_lazy: false,
                    settled: true,
                    predicted: None,
                    chance: None,
                    active: true,
                    ok: None,
                    reason: None,
                    is_clamp: None,
                    condition_passed: Some(true),
                    changed: None,
                    stage: None,
                    source_kind: cand.block.source_kind.as_str().to_string(),
                    source_id: cand.block.source_id,
                    source_name: cand.block.source_name.clone(),
                    source_label,
                    description: reg.description.clone(),
                    formatted,
                });
                modifiers.extend(if !mods_max.is_empty() { mods_max } else { mods_min });
            }
        }

        // Apply settled lazy entries whose source buff vanished during Step 2 consumption
        let scope_entries = self
            .settled_by_scope
            .get(scope_key)
            .cloned()
            .unwrap_or_default();
        for ek in scope_entries {
            if matched_settled_keys.contains(&ek) {
                continue;
            }
            if let Some(settled) = self.settled_lazy.get(&ek).cloned() {
                if settled.ok {
                    let (n_min, n_max) =
                        settled
                            .op
                            .apply_range(cur_min, cur_max, settled.value, settled.value);
                    let (c_min, mods_min) =
                        self.apply_clamps(&clamp_cands, n_min, Some(event_skill.clone()));
                    let (c_max, mods_max) = if (n_max - n_min).abs() > 1e-9 {
                        self.apply_clamps(&clamp_cands, n_max, Some(event_skill.clone()))
                    } else {
                        (c_min, vec![])
                    };
                    cur_min = c_min.min(c_max);
                    cur_max = c_min.max(c_max);
                    let shown = NumVal::display_operand(settled.op, settled.value);
                    let formatted = format_modifier_value(settled.op, Some(shown), true, true);
                    modifiers.push(AttrModifierRecord {
                        op: settled.op.as_str().to_string(),
                        value: Some(shown),
                        value_min: None,
                        value_max: None,
                        is_lazy: true,
                        settled: true,
                        predicted: None,
                        chance: None,
                        active: true,
                        ok: Some(true),
                        reason: None,
                        is_clamp: None,
                        condition_passed: Some(true),
                        changed: None,
                        stage: None,
                        source_kind: settled.source_kind.as_str().to_string(),
                        source_id: settled.source_id,
                        source_name: settled.source_name.clone(),
                        source_label: settled.source_label.clone(),
                        description: settled.description.clone(),
                        formatted,
                    });
                    modifiers.extend(if !mods_max.is_empty() { mods_max } else { mods_min });
                }
            }
        }

        let min_i = cur_min.floor() as i32;
        let max_i = cur_max.floor() as i32;
        let (min_value, max_value) = if min_i != max_i {
            (Some(min_i), Some(max_i))
        } else {
            (None, None)
        };
        let res = AttrCalcResult {
            value: min_i,
            min_value,
            max_value,
            base: initial.floor() as i32,
            modifiers,
            has_pending_lazy: has_unpreviewed_lazy,
            pending_lazy,
        };
        self.attr_cache
            .insert(cache_key.to_string(), AttrCacheEntry::Final(res.clone()));
        res
    }

    pub fn settle_skill_attr(&mut self, pid: i32, skill_id: i32, attr: &str) -> AttrCalcResult {
        if self.is_read_only() {
            return self.read_skill_attr(pid, skill_id, attr, false);
        }

        // Two-phase settle loop (max 3 passes to support Gate -> child lazy if ever combined)
        for _pass in 0..3 {
            // Step 1: Pure read-only collect
            let first = self.read_skill_attr(pid, skill_id, attr, true);
            if first.pending_lazy.is_empty() {
                return first;
            }

            let mut made_progress = false;
            // Step 2: Execute pending gates & lazy entries OUTSIDE read-only context
            for entry in first.pending_lazy {
                if self.is_game_ended() {
                    break;
                }
                if let Some(guard) = entry.gate_guard {
                    let rec = self.settle_gate(&guard, &entry.cand);
                    made_progress = true;
                    // If a buff-owned gate consumed its own buff during settle_gate,
                    // preserve its child attribute modifiers in settled_lazy before Step 3!
                    if rec.ok == guard.expect_ok
                        && entry.cand.block.source_kind == SourceKind::Buff
                        && !self.is_candidate_still_valid(&entry.cand)
                    {
                        let mut regs = Vec::new();
                        self.run_candidate_with_gate_value(
                            &entry.cand,
                            Some(entry.event_skill.clone()),
                            None,
                            None,
                            None,
                            None,
                            None,
                            false,
                            Some(&mut regs),
                            Some(rec.value),
                        );
                        for (reg_idx, reg) in regs.into_iter().enumerate() {
                            let child_key = format!(
                                "{}|{}|{}",
                                entry.scope_key, entry.cand.instance_key, reg_idx
                            );
                            if self.settled_lazy.contains_key(&child_key) {
                                continue;
                            }
                            if let Some(cf) = &reg.condition_fn {
                                if !self
                                    .run_closure_with_source(
                                        &entry.cand.source_obj,
                                        cf,
                                        vec![Value::Num(entry.cur_before)],
                                    )
                                    .is_truthy()
                                {
                                    continue;
                                }
                            }
                            let (ok, val, reason) = if reg.is_lazy {
                                let rv = match &reg.lazy_fn {
                                    Some(lf) => self.run_closure_with_source(
                                        &entry.cand.source_obj,
                                        lf,
                                        vec![Value::Num(entry.cur_before)],
                                    ),
                                    None => Value::Null,
                                };
                                match rv {
                                    Value::Obj(map) => {
                                        let ok = map.get("ok").map(|v| v.is_truthy()).unwrap_or(false);
                                        let v = if ok {
                                            map.get("value").map(|v| v.as_f64()).unwrap_or(0.0)
                                        } else {
                                            0.0
                                        };
                                        let r = match map.get("reason") {
                                            Some(Value::Str(s)) => s.clone(),
                                            _ => String::new(),
                                        };
                                        (ok, v, r)
                                    }
                                    _ => (false, 0.0, String::new()),
                                }
                            } else {
                                let v = if let Some(vf) = &reg.value_fn {
                                    self.run_closure_with_source(
                                        &entry.cand.source_obj,
                                        vf,
                                        vec![Value::Num(entry.cur_before)],
                                    )
                                    .as_f64()
                                } else {
                                    reg.amount.unwrap_or(0.0)
                                };
                                (true, v, String::new())
                            };
                            let srec = SettledLazyRecord {
                                ok,
                                value: val,
                                reason,
                                op: reg.op,
                                source_kind: entry.cand.block.source_kind,
                                source_id: entry.cand.block.source_id,
                                source_name: entry.cand.block.source_name.clone(),
                                source_label: entry.source_label.clone(),
                                description: reg.description.clone(),
                            };
                            self.settled_lazy.insert(child_key.clone(), srec);
                            self.settled_by_scope
                                .entry(entry.scope_key.clone())
                                .or_default()
                                .push(child_key);
                        }
                    }
                    continue;
                }
                let Some(reg) = entry.reg else {
                    continue;
                };
                if self.settled_lazy.contains_key(&entry.entry_key) {
                    continue;
                }
                made_progress = true;
                let res_val = match &reg.lazy_fn {
                    Some(lf) => self.run_closure_with_source(
                        &entry.cand.source_obj,
                        lf,
                        vec![Value::Num(entry.cur_before)],
                    ),
                    None => Value::Null,
                };
                let (ok, val, reason) = match res_val {
                    Value::Obj(map) => {
                        let ok = map.get("ok").map(|v| v.is_truthy()).unwrap_or(false);
                        let val = if ok {
                            map.get("value").map(|v| v.as_f64()).unwrap_or(0.0)
                        } else {
                            0.0
                        };
                        let reason = match map.get("reason") {
                            Some(Value::Str(s)) => s.clone(),
                            _ => String::new(),
                        };
                        (ok, val, reason)
                    }
                    _ => (false, 0.0, String::new()),
                };
                if ok {
                    self.push_log(
                        "lazy",
                        format!(
                            "[Lazy结算] {} → {}: {} {}",
                            entry.source_label,
                            attr,
                            reg.op.as_str(),
                            val.floor() as i32
                        ),
                    );
                } else {
                    let tail = if reason.is_empty() {
                        String::new()
                    } else {
                        format!("（{}）", reason)
                    };
                    self.push_log(
                        "lazy",
                        format!("[Lazy结算] {} → {}: 未生效{}", entry.source_label, attr, tail),
                    );
                }
                let rec = SettledLazyRecord {
                    ok,
                    value: val,
                    reason,
                    op: reg.op,
                    source_kind: entry.cand.block.source_kind,
                    source_id: entry.cand.block.source_id,
                    source_name: entry.cand.block.source_name.clone(),
                    source_label: entry.source_label,
                    description: reg.description.clone(),
                };
                self.settled_lazy.insert(entry.entry_key.clone(), rec);
                self.settled_by_scope
                    .entry(entry.scope_key)
                    .or_default()
                    .push(entry.entry_key);
            }

            // Step 3: Invalidate cache & recompute pure read-only with settled results
            self.invalidate_attr_cache();
            if !made_progress {
                break;
            }
        }
        self.read_skill_attr(pid, skill_id, attr, true)
    }

    pub fn read_or_settle_skill_attr(&mut self, pid: i32, skill_id: i32, attr: &str) -> i32 {
        if self.is_read_only() {
            self.read_skill_attr(pid, skill_id, attr, false).value
        } else {
            self.settle_skill_attr(pid, skill_id, attr).value
        }
    }

    // =========================================================================
    // State Changes (`onStateChange`: before -> clamp -> write -> after)
    // =========================================================================
    pub fn change_pet_state(
        &mut self,
        pid: i32,
        attr: &str,
        op: &str,
        raw_amount: f64,
        side_effect: i32,
    ) -> i32 {
        self.change_pet_state_ext(pid, attr, op, raw_amount, side_effect, 0, None)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn change_pet_state_ext(
        &mut self,
        pid: i32,
        attr: &str,
        op: &str,
        raw_amount: f64,
        side_effect: i32,
        transferred: i32,
        source_pid: Option<i32>,
    ) -> i32 {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return 0;
        }
        let pushed = self.current_executing_source.clone();
        if let Some(src) = &pushed {
            self.arena.source_stack.push(src.clone());
        }
        let diff = self.change_pet_state_inner(
            pid,
            attr,
            op,
            raw_amount,
            side_effect,
            transferred,
            source_pid,
        );
        if pushed.is_some() {
            self.arena.source_stack.pop();
        }
        diff
    }

    fn get_pet_state_field(&self, pid: i32, attr: &str) -> Option<i32> {
        let p = self.pet(pid)?;
        Some(match attr {
            "hp" => p.hp,
            "mhp" => p.mhp,
            "anger" => p.anger,
            "alive" => p.alive,
            "atk" => p.atk_stage,
            "def" => p.def_stage,
            "spk" => p.spk_stage,
            "spf" => p.spf_stage,
            "spd" => p.spd_stage,
            "hit" => p.accuracy_stage,
            "eva" => p.evasion_stage,
            _ => return None,
        })
    }

    fn set_pet_state_field(&mut self, pid: i32, attr: &str, val: i32) {
        if let Some(p) = self.pet_mut(pid) {
            match attr {
                "hp" => p.hp = val,
                "mhp" => p.mhp = val,
                "anger" => p.anger = val,
                "alive" => p.alive = val,
                "atk" => p.atk_stage = val,
                "def" => p.def_stage = val,
                "spk" => p.spk_stage = val,
                "spf" => p.spf_stage = val,
                "spd" => p.spd_stage = val,
                "hit" => p.accuracy_stage = val,
                "eva" => p.evasion_stage = val,
                _ => {}
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn change_pet_state_inner(
        &mut self,
        pid: i32,
        attr: &str,
        op: &str,
        raw_amount: f64,
        side_effect: i32,
        transferred: i32,
        source_pid: Option<i32>,
    ) -> i32 {
        let Some(before) = self.get_pet_state_field(pid, attr) else {
            return 0;
        };
        let mut effective = raw_amount;
        let src_pid_val = source_pid.or_else(|| self.current_source_pid()).unwrap_or(0);
        let mut state_ctx = EventStateChangeData {
            attr: attr.to_string(),
            before,
            source_pid: src_pid_val,
            amount: raw_amount.floor() as i32,
            side_effect,
            transferred,
        };

        // 1. `phase = before`
        let before_cands = self.collect_state_change_candidates(pid, attr, op, "before");
        for cand in before_cands {
            if self.is_game_ended() {
                break;
            }
            if !self.is_candidate_still_valid(&cand) {
                continue;
            }
            let mut regs = Vec::new();
            self.run_candidate(
                &cand,
                None,
                None,
                None,
                Some(state_ctx.clone()),
                None,
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(
                            &cand.source_obj,
                            cond_fn,
                            vec![Value::Num(effective)],
                        )
                        .is_truthy()
                    {
                        continue;
                    }
                }
                if reg.is_lazy {
                    if let Some(lf) = &reg.lazy_fn {
                        let res = self.run_closure_with_source(
                            &cand.source_obj,
                            lf,
                            vec![Value::Num(effective)],
                        );
                        if let Value::Obj(map) = res {
                            if map.get("ok").map(|v| v.is_truthy()).unwrap_or(false) {
                                let v = map.get("value").map(|v| v.as_f64()).unwrap_or(0.0);
                                effective = reg.op.apply(effective, v);
                            }
                        }
                    }
                } else {
                    let operand = if let Some(val_fn) = &reg.value_fn {
                        self.run_closure_with_source(
                            &cand.source_obj,
                            val_fn,
                            vec![Value::Num(effective)],
                        )
                        .as_f64()
                    } else {
                        reg.amount.unwrap_or(0.0)
                    };
                    effective = reg.op.apply(effective, operand);
                }
            }
        }

        // 2. Candidate final value & `phase = clamp` (`op = set`)
        let mut candidate = match op {
            "add" => before as f64 + effective,
            "sub" => before as f64 - effective,
            _ => effective,
        };
        let clamp_cands = self.collect_state_change_candidates(pid, attr, "set", "clamp");
        for cand in clamp_cands {
            let mut regs = Vec::new();
            self.run_candidate(
                &cand,
                None,
                None,
                None,
                Some(state_ctx.clone()),
                None,
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if reg.is_lazy {
                    continue;
                }
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(
                            &cand.source_obj,
                            cond_fn,
                            vec![Value::Num(candidate)],
                        )
                        .is_truthy()
                    {
                        continue;
                    }
                }
                let operand = if let Some(val_fn) = &reg.value_fn {
                    self.run_closure_with_source(
                        &cand.source_obj,
                        val_fn,
                        vec![Value::Num(candidate)],
                    )
                    .as_f64()
                } else {
                    reg.amount.unwrap_or(0.0)
                };
                candidate = reg.op.apply(candidate, operand);
            }
        }

        let after = candidate.floor() as i32;
        self.set_pet_state_field(pid, attr, after);
        self.invalidate_attr_cache();

        // Capture exact non-negative HP loss & hurt-anger gain for unified damage log (`system:301` / `system:302`)
        let cur_sys_id = self
            .current_executing_source
            .as_ref()
            .filter(|s| s.kind == SourceKind::System)
            .map(|s| s.id)
            .unwrap_or(0);
        let is_hurt_hp_apply = attr == "hp"
            && op == "sub"
            && self
                .last_hp_loss_capture
                .as_ref()
                .map(|c| c.pid == pid)
                .unwrap_or(false)
            && cur_sys_id == 301;
        let is_hurt_anger_gain = attr == "anger"
            && op == "add"
            && self
                .last_hp_loss_capture
                .as_ref()
                .map(|c| c.pid == pid)
                .unwrap_or(false)
            && cur_sys_id == 302;

        if is_hurt_hp_apply {
            if let Some(cap) = &mut self.last_hp_loss_capture {
                cap.lost = (before.max(0) - after.max(0)).max(0);
                cap.hp_changed = after != before;
                cap.before = before;
                cap.after = after;
            }
        } else if is_hurt_anger_gain && after != before {
            if let Some(cap) = &mut self.last_hp_loss_capture {
                cap.anger_changed = true;
                cap.anger_before = before;
                cap.anger_after = after;
                cap.anger_gain = after - before;
            }
        } else if cur_sys_id == 702 && attr == "anger" && op == "sub" {
            let spent = (before - after).max(0);
            if let Some(rec) = &mut self.arena.current_turn_record {
                if rec.move_pid == pid {
                    rec.anger_cost += spent;
                }
            }
        }

        // Protocol timeline: record direct HP heal / direct HP loss (outside deal_hurt's system:301 path)
        if attr == "hp" && self.initialized && !is_hurt_hp_apply {
            let delta = after.max(0) - before.max(0);
            if delta != 0 {
                let mhp = self.pet(pid).map(|p| p.mhp.max(1)).unwrap_or(1);
                let top_src = self
                    .current_executing_source
                    .as_ref()
                    .or_else(|| self.arena.source_stack.last());
                let (source_buff_id, buff_label) = match top_src {
                    Some(s) if s.kind == SourceKind::Buff => {
                        let name = self.buff_cfg(s.id).name;
                        (s.id, name)
                    }
                    _ => (0, String::new()),
                };
                let kind = if delta > 0 {
                    EXTRA_HP_KIND_HEAL
                } else {
                    EXTRA_HP_KIND_DIRECT_LOSS
                };
                let label = if !buff_label.is_empty() {
                    buff_label
                } else if delta > 0 {
                    "回复体力".to_string()
                } else {
                    "体力扣减".to_string()
                };
                self.timeline
                    .push(BattleTimelineEvent::ExtraHp(ExtraHpRecord {
                        battle_pid: pid,
                        change_hp: delta,
                        hp: after.max(0),
                        mhp,
                        kind,
                        source_buff_id,
                        label,
                        phase: self.timeline_phase,
                    }));
            }
        }

        // Structured log & UI timeline
        if after != before {
            let (pet_name, pet_team, pet_pos) = self
                .pet(pid)
                .map(|p| (p.name.clone(), p.team, p.position))
                .unwrap_or_default();
            if attr == "alive" {
                self.push_log(
                    "state",
                    format!(
                        "{} {}",
                        pet_name,
                        if after <= 0 { "阵亡！" } else { "复活！" }
                    ),
                );
            } else if attr != "mhp" && !is_hurt_hp_apply && !is_hurt_anger_gain {
                let label = state_attr_label(attr);
                let eff_val = effective.floor() as i32;
                let src_name = self.infer_source_label("");
                let detail = if src_name.is_empty() {
                    format!("{} {}", op, eff_val)
                } else {
                    format!("{} {}，{}", op, eff_val, src_name)
                };
                self.push_log(
                    "state",
                    format!("{} {} {}→{}（{}）", pet_name, label, before, after, detail),
                );
                if attr == "hp" && self.initialized && !is_hurt_hp_apply && self.record_ui_timeline {
                    let diff = after - before;
                    let inside_move = self
                        .pending_move_emit
                        .as_ref()
                        .map(|pm| !pm.emitted)
                        .unwrap_or(false);
                    if inside_move {
                        if pet_pos > 0 && diff > 0 {
                            self.record_pending_move_hp_change(pet_team, "Heal", diff);
                        }
                    } else {
                        let lbl = if !src_name.is_empty() {
                            src_name
                        } else if diff > 0 {
                            "体力回复".to_string()
                        } else {
                            "体力减少".to_string()
                        };
                        let engine_logs = self.drain_timeline_logs_internal();
                        let state = self.get_view_state();
                        self.ui_timeline.push(UiTimelineEvent::ExtraHp {
                            side: pet_team,
                            pid,
                            pet_name,
                            position: pet_pos,
                            change_hp: diff,
                            is_damage: false,
                            label: lbl,
                            round: self.arena.round,
                            engine_logs,
                            state,
                        });
                    }
                }
            }
        }

        if after != before && !self.is_game_ended() {
            state_ctx.amount = match op {
                "add" => after - before,
                "sub" => before - after,
                _ => after - before,
            };
            let after_cands = self.collect_state_change_candidates(pid, attr, op, "after");
            for cand in after_cands {
                if self.is_game_ended() {
                    break;
                }
                if !self.initialized
                    && cand.block.source_kind == SourceKind::System
                    && cand.block.source_id == 203
                {
                    continue;
                }
                if !self.is_candidate_still_valid(&cand) {
                    continue;
                }
                self.run_candidate(
                    &cand,
                    None,
                    None,
                    None,
                    Some(state_ctx.clone()),
                    None,
                    false,
                    None,
                );
            }
        }

        after - before
    }

    // =========================================================================
    // Buff Changes (`onBuffChange`)
    // =========================================================================
    #[allow(clippy::too_many_arguments)]
    fn make_event_buff(
        &self,
        pid: i32,
        buff_id: i32,
        before_round: i32,
        before_count: i32,
        before_point: i32,
        before_value: i32,
        round: i32,
        count: i32,
        point: i32,
        value: i32,
        max_count: i32,
        max_point: i32,
        reason: &str,
    ) -> EventBuffData {
        let (source_pid, elapse, polarity, dispellable, copyable, shield) = self
            .pet(pid)
            .and_then(|p| p.buffs.iter().find(|b| b.id == buff_id && !b.removed))
            .map(|b| (b.source_pid, b.elapse, b.polarity, b.dispellable, b.copyable, b.shield))
            .unwrap_or_else(|| {
                let cfg = self.buff_cfg(buff_id);
                (
                    0,
                    cfg.elapse,
                    cfg.default_polarity(),
                    cfg.default_dispellable(),
                    cfg.default_copyable(),
                    cfg.default_shield(),
                )
            });
        EventBuffData {
            id: buff_id,
            target_pid: pid,
            source_pid,
            before_round,
            before_count,
            before_point,
            before_value,
            round,
            count,
            point,
            value,
            max_count,
            max_point,
            reason: reason.to_string(),
            abnormal: if (1..=999).contains(&buff_id) { 1 } else { 0 },
            negative: if (1000..=1999).contains(&buff_id) { 1 } else { 0 },
            side_effect: 0,
            elapse,
            polarity,
            dispellable,
            copyable,
            shield,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn run_buff_before_attr(
        &mut self,
        pid: i32,
        buff_id: i32,
        when: &str,
        attr: &str,
        initial_val: i32,
        event_buff: &EventBuffData,
        live_inst_id: Option<u64>,
    ) -> i32 {
        let mut cur = initial_val as f64;
        let cands = self.collect_buff_change_candidates(
            pid,
            buff_id,
            when,
            "before",
            attr,
            &event_buff.reason,
            live_inst_id,
            None,
        );
        for cand in cands {
            if self.is_game_ended() {
                break;
            }
            let mut regs = Vec::new();
            self.run_candidate(
                &cand,
                None,
                Some(event_buff.clone()),
                None,
                None,
                None,
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(&cand.source_obj, cond_fn, vec![Value::Num(cur)])
                        .is_truthy()
                    {
                        continue;
                    }
                }
                if reg.is_lazy {
                    if let Some(lf) = &reg.lazy_fn {
                        let res = self.run_closure_with_source(
                            &cand.source_obj,
                            lf,
                            vec![Value::Num(cur)],
                        );
                        if let Value::Obj(map) = res {
                            if map.get("ok").map(|v| v.is_truthy()).unwrap_or(false) {
                                let v = map.get("value").map(|v| v.as_f64()).unwrap_or(0.0);
                                cur = reg.op.apply(cur, v);
                            }
                        }
                    }
                } else {
                    let operand = if let Some(val_fn) = &reg.value_fn {
                        self.run_closure_with_source(
                            &cand.source_obj,
                            val_fn,
                            vec![Value::Num(cur)],
                        )
                        .as_f64()
                    } else {
                        reg.amount.unwrap_or(0.0)
                    };
                    cur = reg.op.apply(cur, operand);
                }
            }
        }
        cur.floor() as i32
    }

    pub fn attach_buff(
        &mut self,
        target_pid: i32,
        buff_id: i32,
        opts: AttachBuffOpts,
        source_pid: Option<i32>,
    ) -> i32 {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return 0;
        }
        let pushed = self.current_executing_source.clone();
        if let Some(src) = &pushed {
            self.arena.source_stack.push(src.clone());
        }
        let res = self.attach_buff_inner(target_pid, buff_id, opts, source_pid);
        if pushed.is_some() {
            self.arena.source_stack.pop();
        }
        res
    }

    fn attach_buff_inner(
        &mut self,
        target_pid: i32,
        buff_id: i32,
        opts: AttachBuffOpts,
        source_pid: Option<i32>,
    ) -> i32 {
        let Some(pet_name) = self.pet(target_pid).map(|p| p.name.clone()) else {
            return 0;
        };
        let cfg = self.buff_cfg(buff_id);
        let existing = self
            .pet(target_pid)
            .and_then(|p| p.buffs.iter().find(|b| b.id == buff_id && !b.removed))
            .map(|b| {
                (
                    b.instance_id,
                    b.round,
                    b.count,
                    b.point,
                    b.value,
                    b.elapse,
                    b.polarity,
                    b.dispellable,
                    b.copyable,
                    b.shield,
                )
            });
        let is_new = existing.is_none();
        let (
            live_inst_id,
            before_round,
            before_count,
            before_point,
            before_value,
            existing_elapse,
            existing_polarity,
            existing_dispellable,
            existing_copyable,
            existing_shield,
        ) = match existing {
            Some((iid, r, c, pt, v, el, pol, disp, cop, sh)) => {
                (Some(iid), r, c, pt, v, el, pol, disp, cop, sh)
            }
            None => (
                None,
                0,
                0,
                0,
                0,
                cfg.elapse,
                cfg.default_polarity(),
                cfg.default_dispellable(),
                cfg.default_copyable(),
                cfg.default_shield(),
            ),
        };
        let src_pid_val = source_pid.unwrap_or(target_pid);
        let reason = if is_new { "attach" } else { "refresh" };

        let has_count = opts.count.is_some();
        let has_point = opts.point.is_some();
        let has_value = opts.value.is_some();

        let round_op = opts
            .round_op
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(if cfg.round_merge.is_empty() {
                "set"
            } else {
                cfg.round_merge.as_str()
            });
        let count_op = opts
            .count_op
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(if cfg.count_merge.is_empty() {
                "add"
            } else {
                cfg.count_merge.as_str()
            });
        let point_op = opts
            .point_op
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(if cfg.point_merge.is_empty() {
                "add"
            } else {
                cfg.point_merge.as_str()
            });
        let value_op = opts
            .value_op
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(if cfg.value_merge.is_empty() {
                "set"
            } else {
                cfg.value_merge.as_str()
            });

        let count_touched = has_count || (!has_point && !has_value && count_op == "add");
        let merged_count_init = if count_touched {
            apply_buff_merge(before_count, opts.count.unwrap_or(1), count_op)
        } else {
            before_count
        };
        let merged_point_init = if let Some(pt) = opts.point {
            apply_buff_merge(before_point, pt, point_op)
        } else {
            before_point
        };
        let merged_value_init = if let Some(val) = opts.value {
            apply_buff_merge(before_value, val, value_op)
        } else {
            before_value
        };
        let raw_round_init = if is_new {
            opts.round.unwrap_or(0)
        } else if let Some(r) = opts.round {
            apply_buff_merge(before_round, r, round_op)
        } else if cfg.default_round > 0 {
            apply_buff_merge(before_round, cfg.default_round, round_op)
        } else {
            before_round
        };

        // 1. Immunity / block check (`attr = 'blocked'`)
        let mut base_ev = self.make_event_buff(
            target_pid,
            buff_id,
            before_round,
            before_count,
            before_point,
            before_value,
            raw_round_init,
            merged_count_init,
            merged_point_init,
            merged_value_init,
            cfg.max_count,
            cfg.max_point,
            reason,
        );
        base_ev.source_pid = src_pid_val;
        base_ev.side_effect = opts.side_effect;
        let blocked = self.run_buff_before_attr(
            target_pid,
            buff_id,
            "attach",
            "blocked",
            0,
            &base_ev,
            live_inst_id,
        );
        if blocked > 0 {
            self.push_log("buff", format!("{} 免疫印记「{}」", pet_name, cfg.name));
            return 0;
        }

        // 2. Resolve dynamic `maxCount`, `maxPoint`, and meta (`elapse` / `polarity` / `dispellable` / `copyable` / `shield`)
        let cap_when = if is_new { "attach" } else { "change" };
        let max_count = self
            .run_buff_before_attr(
                target_pid,
                buff_id,
                cap_when,
                "maxCount",
                cfg.max_count,
                &base_ev,
                live_inst_id,
            )
            .max(0);
        let max_point = self
            .run_buff_before_attr(
                target_pid,
                buff_id,
                cap_when,
                "maxPoint",
                cfg.max_point,
                &base_ev,
                live_inst_id,
            )
            .max(0);
        let (elapse, polarity, dispellable, copyable, shield) = if is_new {
            let el = self
                .run_buff_before_attr(
                    target_pid,
                    buff_id,
                    "attach",
                    "elapse",
                    cfg.elapse,
                    &base_ev,
                    live_inst_id,
                )
                .clamp(0, 1);
            base_ev.elapse = el;
            let pol = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "attach",
                "polarity",
                cfg.default_polarity(),
                &base_ev,
                live_inst_id,
            );
            base_ev.polarity = pol;
            let disp = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "attach",
                "dispellable",
                cfg.default_dispellable_for_elapse(el),
                &base_ev,
                live_inst_id,
            );
            base_ev.dispellable = disp;
            let cop = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "attach",
                "copyable",
                cfg.default_copyable_for_elapse(el),
                &base_ev,
                live_inst_id,
            );
            base_ev.copyable = cop;
            let sh = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "attach",
                "shield",
                cfg.default_shield(),
                &base_ev,
                live_inst_id,
            );
            base_ev.shield = sh;
            (el, pol, disp, cop, sh)
        } else {
            (
                existing_elapse,
                existing_polarity,
                existing_dispellable,
                existing_copyable,
                existing_shield,
            )
        };

        // 3. Resolve `count`, `point`, `value`
        let mut next_count = before_count;
        if count_touched {
            let mut count_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                raw_round_init,
                merged_count_init,
                merged_point_init,
                merged_value_init,
                max_count,
                max_point,
                reason,
            );
            count_ev.source_pid = src_pid_val;
            count_ev.side_effect = opts.side_effect;
            count_ev.elapse = elapse;
            count_ev.polarity = polarity;
            count_ev.dispellable = dispellable;
            count_ev.copyable = copyable;
            count_ev.shield = shield;
            next_count = self
                .run_buff_before_attr(
                    target_pid,
                    buff_id,
                    "attach",
                    "count",
                    merged_count_init,
                    &count_ev,
                    live_inst_id,
                )
                .max(0);
            if is_new && next_count <= 0 && !has_point && !has_value {
                self.push_log("buff", format!("{} 未获得印记「{}」", pet_name, cfg.name));
                return 0;
            }
        } else if !is_new && max_count > 0 && next_count > max_count {
            next_count = max_count;
        }

        let mut next_point = before_point;
        if has_point {
            let mut point_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                raw_round_init,
                next_count,
                merged_point_init,
                merged_value_init,
                max_count,
                max_point,
                reason,
            );
            point_ev.source_pid = src_pid_val;
            point_ev.side_effect = opts.side_effect;
            point_ev.elapse = elapse;
            point_ev.polarity = polarity;
            point_ev.dispellable = dispellable;
            point_ev.copyable = copyable;
            point_ev.shield = shield;
            next_point = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "attach",
                "point",
                merged_point_init,
                &point_ev,
                live_inst_id,
            );
            if is_new && next_point <= 0 && !count_touched && !has_value {
                self.push_log("buff", format!("{} 未获得印记「{}」", pet_name, cfg.name));
                return 0;
            }
        } else if !is_new && max_point > 0 && next_point > max_point {
            next_point = max_point;
        }

        let mut next_value = before_value;
        if has_value {
            let mut value_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                raw_round_init,
                next_count,
                next_point,
                merged_value_init,
                max_count,
                max_point,
                reason,
            );
            value_ev.source_pid = src_pid_val;
            value_ev.side_effect = opts.side_effect;
            value_ev.elapse = elapse;
            value_ev.polarity = polarity;
            value_ev.dispellable = dispellable;
            value_ev.copyable = copyable;
            value_ev.shield = shield;
            next_value = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "attach",
                "value",
                merged_value_init,
                &value_ev,
                live_inst_id,
            );
        }

        // 4. Resolve `round` (on new attach, system:204 fills defaultRound when <= 0; on refresh, runs `when = 'change'`)
        let mut round_ev = self.make_event_buff(
            target_pid,
            buff_id,
            before_round,
            before_count,
            before_point,
            before_value,
            raw_round_init,
            next_count,
            next_point,
            next_value,
            max_count,
            max_point,
            reason,
        );
        round_ev.source_pid = src_pid_val;
        round_ev.side_effect = opts.side_effect;
        round_ev.elapse = elapse;
        round_ev.polarity = polarity;
        round_ev.dispellable = dispellable;
        round_ev.copyable = copyable;
        round_ev.shield = shield;
        let next_round = self
            .run_buff_before_attr(
                target_pid,
                buff_id,
                if is_new { "attach" } else { "change" },
                "round",
                raw_round_init,
                &round_ev,
                live_inst_id,
            )
            .max(0);
        let next_round = if elapse == 0 && next_round <= 0 {
            1
        } else {
            next_round
        };

        let inst_id = if is_new {
            let new_id = self.next_instance_id;
            self.next_instance_id += 1;
            let inst = BuffInst {
                instance_id: new_id,
                id: buff_id,
                name: cfg.name.clone(),
                elapse,
                default_round: cfg.default_round,
                max_count,
                max_point,
                round_merge: cfg.round_merge.clone(),
                count_merge: cfg.count_merge.clone(),
                point_merge: cfg.point_merge.clone(),
                value_merge: cfg.value_merge.clone(),
                polarity,
                dispellable,
                copyable,
                shield,
                source_pid: src_pid_val,
                round: next_round,
                count: next_count,
                point: next_point,
                value: next_value,
                vars: HashMap::new(),
                removed: false,
            };
            if let Some(p) = self.pet_mut(target_pid) {
                p.buffs.push(inst);
            }
            let summary = format_buff_summary_parts(
                next_count,
                next_point,
                next_value,
                next_round,
                elapse,
                None,
            );
            self.push_log("buff", format!("{} 获得印记「{}」{}", pet_name, cfg.name, summary));
            new_id
        } else {
            let iid = live_inst_id.unwrap();
            if let Some(p) = self.pet_mut(target_pid) {
                if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == iid) {
                    b.round = next_round;
                    b.count = next_count;
                    b.point = next_point;
                    b.value = next_value;
                    b.max_count = max_count;
                    b.max_point = max_point;
                }
            }
            let summary = format_buff_summary_parts(
                next_count,
                next_point,
                next_value,
                next_round,
                elapse,
                Some((before_count, before_point, before_value, before_round)),
            );
            self.push_log("buff", format!("{} 刷新印记「{}」{}", pet_name, cfg.name, summary));
            iid
        };
        self.invalidate_attr_cache();

        // 5. Fire `onBuffChange(after)`: `start` (if new) and `change`
        let mut after_ev = self.make_event_buff(
            target_pid,
            buff_id,
            before_round,
            before_count,
            before_point,
            before_value,
            next_round,
            next_count,
            next_point,
            next_value,
            max_count,
            max_point,
            reason,
        );
        after_ev.source_pid = src_pid_val;
        after_ev.side_effect = opts.side_effect;
        after_ev.elapse = elapse;
        after_ev.polarity = polarity;
        after_ev.dispellable = dispellable;
        after_ev.copyable = copyable;
        after_ev.shield = shield;
        if is_new && !self.is_game_ended() {
            self.fire_buff_after_hook(target_pid, buff_id, Some(inst_id), "start", &after_ev, None);
        }
        let still_present = self.find_buff_inst(target_pid, inst_id).is_some();
        if !self.is_game_ended() && still_present {
            self.fire_buff_after_hook(target_pid, buff_id, Some(inst_id), "change", &after_ev, None);
        }
        if has_count && count_op == "add" {
            (next_count - before_count).max(0)
        } else if has_point && point_op == "add" {
            (next_point - before_point).max(0)
        } else {
            1
        }
    }

    pub fn consume_buff(&mut self, target_pid: i32, buff_id: i32, opts: ConsumeBuffOpts) -> i32 {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return 0;
        }
        let pushed = self.current_executing_source.clone();
        if let Some(src) = &pushed {
            self.arena.source_stack.push(src.clone());
        }
        let res = self.consume_buff_inner(target_pid, buff_id, opts);
        if pushed.is_some() {
            self.arena.source_stack.pop();
        }
        res
    }

    fn consume_buff_inner(&mut self, target_pid: i32, buff_id: i32, opts: ConsumeBuffOpts) -> i32 {
        let pet_name = match self.pet(target_pid) {
            Some(p) => p.name.clone(),
            None => return 0,
        };
        let found = self
            .pet(target_pid)
            .and_then(|p| p.buffs.iter().find(|b| b.id == buff_id && !b.removed))
            .map(|b| {
                (
                    b.instance_id,
                    b.name.clone(),
                    b.round,
                    b.count,
                    b.point,
                    b.value,
                    b.max_count,
                    b.max_point,
                )
            });
        let Some((
            inst_id,
            buff_name,
            before_round,
            before_count,
            before_point,
            before_value,
            max_count,
            max_point,
        )) = found
        else {
            return 0;
        };

        if opts.count.is_none() && opts.point.is_none() {
            let (field_opt, consumed) = if before_count > 0 {
                (Some("count"), before_count)
            } else if before_point > 0 {
                (Some("point"), before_point)
            } else {
                (None, 1)
            };
            if let Some(p) = self.pet_mut(target_pid) {
                if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == inst_id) {
                    if field_opt == Some("count") {
                        b.count = 0;
                    } else if field_opt == Some("point") {
                        b.point = 0;
                    }
                }
            }
            self.invalidate_attr_cache();
            let unit = match field_opt {
                Some("point") => "点数",
                Some("count") => "个数",
                _ => "印记",
            };
            self.push_log(
                "buff",
                format!(
                    "{} 清空印记「{}」（消耗{} {}）",
                    pet_name, buff_name, unit, consumed
                ),
            );
            self.remove_buff_instance(
                target_pid,
                inst_id,
                if field_opt == Some("point") {
                    "point"
                } else {
                    "count"
                },
                before_round,
                before_count,
                before_point,
                before_value,
            );
            return consumed;
        }

        let use_point = opts.point.is_some();
        let req = if use_point {
            opts.point.unwrap_or(0)
        } else {
            opts.count.unwrap_or(0)
        };
        let cur_slot = if use_point { before_point } else { before_count };
        if req <= 0 || cur_slot < req {
            return 0;
        }
        let next_slot = cur_slot - req;
        let (next_count, next_point) = if use_point {
            (before_count, next_slot)
        } else {
            (next_slot, before_point)
        };
        if let Some(p) = self.pet_mut(target_pid) {
            if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == inst_id) {
                b.count = next_count;
                b.point = next_point;
            }
        }
        self.invalidate_attr_cache();
        let unit = if use_point { "点" } else { "个" };
        self.push_log(
            "buff",
            format!(
                "{} 消耗印记「{}」{}{}（剩余 {}）",
                pet_name, buff_name, req, unit, next_slot
            ),
        );
        if next_slot <= 0 {
            self.remove_buff_instance(
                target_pid,
                inst_id,
                if use_point { "point" } else { "count" },
                before_round,
                before_count,
                before_point,
                before_value,
            );
        } else {
            let ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                before_round,
                next_count,
                next_point,
                before_value,
                max_count,
                max_point,
                "consume",
            );
            self.fire_buff_after_hook(target_pid, buff_id, Some(inst_id), "change", &ev, None);
        }
        req
    }

    pub fn remove_buff(&mut self, target_pid: i32, buff_id: i32) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        let pushed = self.current_executing_source.clone();
        if let Some(src) = &pushed {
            self.arena.source_stack.push(src.clone());
        }
        let found = self
            .pet(target_pid)
            .and_then(|p| p.buffs.iter().find(|b| b.id == buff_id && !b.removed))
            .map(|b| (b.instance_id, b.round, b.count, b.point, b.value));
        if let Some((inst_id, br, bc, bp, bv)) = found {
            self.remove_buff_instance(target_pid, inst_id, "remove", br, bc, bp, bv);
        }
        if pushed.is_some() {
            self.arena.source_stack.pop();
        }
    }

    pub fn set_buff_field(&mut self, target_pid: i32, buff_id: i32, field: &str, raw_val: f64) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        let found = self
            .pet(target_pid)
            .and_then(|p| p.buffs.iter().find(|b| b.id == buff_id && !b.removed))
            .map(|b| {
                (
                    b.instance_id,
                    b.round,
                    b.count,
                    b.point,
                    b.value,
                    b.max_count,
                    b.max_point,
                )
            });
        let Some((
            inst_id,
            before_round,
            before_count,
            before_point,
            before_value,
            cur_max_count,
            cur_max_point,
        )) = found
        else {
            return;
        };
        let mut next_val = raw_val.floor() as i32;

        if field == "count" {
            let base_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                before_round,
                next_val,
                before_point,
                before_value,
                cur_max_count,
                cur_max_point,
                "refresh",
            );
            let max_count = self
                .run_buff_before_attr(
                    target_pid,
                    buff_id,
                    "change",
                    "maxCount",
                    cur_max_count,
                    &base_ev,
                    Some(inst_id),
                )
                .max(0);
            let count_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                before_round,
                next_val,
                before_point,
                before_value,
                max_count,
                cur_max_point,
                "refresh",
            );
            next_val = self
                .run_buff_before_attr(
                    target_pid,
                    buff_id,
                    "change",
                    "count",
                    next_val,
                    &count_ev,
                    Some(inst_id),
                )
                .max(0);
            if let Some(p) = self.pet_mut(target_pid) {
                if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == inst_id) {
                    b.max_count = max_count;
                    b.count = next_val;
                }
            }
            self.invalidate_attr_cache();
            if next_val <= 0 {
                self.remove_buff_instance(
                    target_pid,
                    inst_id,
                    "count",
                    before_round,
                    before_count,
                    before_point,
                    before_value,
                );
            } else if next_val != before_count {
                let ev = self.make_event_buff(
                    target_pid,
                    buff_id,
                    before_round,
                    before_count,
                    before_point,
                    before_value,
                    before_round,
                    next_val,
                    before_point,
                    before_value,
                    max_count,
                    cur_max_point,
                    "refresh",
                );
                self.fire_buff_after_hook(target_pid, buff_id, Some(inst_id), "change", &ev, None);
            }
        } else if field == "point" {
            let base_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                before_round,
                before_count,
                next_val,
                before_value,
                cur_max_count,
                cur_max_point,
                "refresh",
            );
            let max_point = self
                .run_buff_before_attr(
                    target_pid,
                    buff_id,
                    "change",
                    "maxPoint",
                    cur_max_point,
                    &base_ev,
                    Some(inst_id),
                )
                .max(0);
            let point_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                before_round,
                before_count,
                next_val,
                before_value,
                cur_max_count,
                max_point,
                "refresh",
            );
            next_val = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "change",
                "point",
                next_val,
                &point_ev,
                Some(inst_id),
            );
            if let Some(p) = self.pet_mut(target_pid) {
                if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == inst_id) {
                    b.max_point = max_point;
                    b.point = next_val;
                }
            }
            self.invalidate_attr_cache();
            if next_val <= 0 {
                self.remove_buff_instance(
                    target_pid,
                    inst_id,
                    "point",
                    before_round,
                    before_count,
                    before_point,
                    before_value,
                );
            } else if next_val != before_point {
                let ev = self.make_event_buff(
                    target_pid,
                    buff_id,
                    before_round,
                    before_count,
                    before_point,
                    before_value,
                    before_round,
                    before_count,
                    next_val,
                    before_value,
                    cur_max_count,
                    max_point,
                    "refresh",
                );
                self.fire_buff_after_hook(target_pid, buff_id, Some(inst_id), "change", &ev, None);
            }
        } else if field == "value" {
            let val_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                before_round,
                before_count,
                before_point,
                next_val,
                cur_max_count,
                cur_max_point,
                "refresh",
            );
            next_val = self.run_buff_before_attr(
                target_pid,
                buff_id,
                "change",
                "value",
                next_val,
                &val_ev,
                Some(inst_id),
            );
            if let Some(p) = self.pet_mut(target_pid) {
                if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == inst_id) {
                    b.value = next_val;
                }
            }
            self.invalidate_attr_cache();
            if next_val != before_value {
                let ev = self.make_event_buff(
                    target_pid,
                    buff_id,
                    before_round,
                    before_count,
                    before_point,
                    before_value,
                    before_round,
                    before_count,
                    before_point,
                    next_val,
                    cur_max_count,
                    cur_max_point,
                    "refresh",
                );
                self.fire_buff_after_hook(target_pid, buff_id, Some(inst_id), "change", &ev, None);
            }
        } else if field == "round" {
            let round_ev = self.make_event_buff(
                target_pid,
                buff_id,
                before_round,
                before_count,
                before_point,
                before_value,
                next_val,
                before_count,
                before_point,
                before_value,
                cur_max_count,
                cur_max_point,
                "refresh",
            );
            next_val = self
                .run_buff_before_attr(
                    target_pid,
                    buff_id,
                    "change",
                    "round",
                    next_val,
                    &round_ev,
                    Some(inst_id),
                )
                .max(0);
            if let Some(p) = self.pet_mut(target_pid) {
                if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == inst_id) {
                    b.round = next_val;
                }
            }
            self.invalidate_attr_cache();
            if next_val <= 0 && before_round > 0 {
                self.remove_buff_instance(
                    target_pid,
                    inst_id,
                    "round",
                    before_round,
                    before_count,
                    before_point,
                    before_value,
                );
            } else if next_val != before_round {
                let ev = self.make_event_buff(
                    target_pid,
                    buff_id,
                    before_round,
                    before_count,
                    before_point,
                    before_value,
                    next_val,
                    before_count,
                    before_point,
                    before_value,
                    cur_max_count,
                    cur_max_point,
                    "refresh",
                );
                self.fire_buff_after_hook(target_pid, buff_id, Some(inst_id), "change", &ev, None);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn remove_buff_instance(
        &mut self,
        target_pid: i32,
        inst_id: u64,
        reason: &str,
        before_round: i32,
        before_count: i32,
        before_point: i32,
        before_value: i32,
    ) {
        let pet_name = self
            .pet(target_pid)
            .map(|p| p.name.clone())
            .unwrap_or_default();
        let mut removed_inst: Option<BuffInst> = None;
        if let Some(p) = self.pet_mut(target_pid) {
            if let Some(pos) = p.buffs.iter().position(|b| b.instance_id == inst_id && !b.removed) {
                let mut b = p.buffs.remove(pos);
                b.removed = true;
                removed_inst = Some(b);
            }
        }
        let Some(inst) = removed_inst else {
            return;
        };
        self.invalidate_attr_cache();
        self.push_log(
            "buff",
            format!("{} 印记「{}」消失（原因：{}）", pet_name, inst.name, reason),
        );

        if !self.is_game_ended() {
            let snap_ctx = BuffCtxData {
                owner_pid: target_pid,
                instance_id: inst.instance_id,
                id: inst.id,
                name: inst.name.clone(),
                elapse: inst.elapse,
                default_round: inst.default_round,
                round_merge: inst.round_merge.clone(),
                count_merge: inst.count_merge.clone(),
                point_merge: inst.point_merge.clone(),
                value_merge: inst.value_merge.clone(),
                polarity: inst.polarity,
                dispellable: inst.dispellable,
                copyable: inst.copyable,
                shield: inst.shield,
                source_pid: inst.source_pid,
                snapshot_max_count: Some(inst.max_count),
                snapshot_max_point: Some(inst.max_point),
                snapshot_round: Some(before_round),
                snapshot_count: Some(before_count),
                snapshot_point: Some(before_point),
                snapshot_value: Some(before_value),
                snapshot_vars: Some(inst.vars.clone()),
            };
            let mut ev = self.make_event_buff(
                target_pid,
                inst.id,
                before_round,
                before_count,
                before_point,
                before_value,
                before_round,
                before_count,
                before_point,
                before_value,
                inst.max_count,
                inst.max_point,
                reason,
            );
            ev.source_pid = inst.source_pid;
            ev.elapse = inst.elapse;
            ev.polarity = inst.polarity;
            ev.dispellable = inst.dispellable;
            ev.copyable = inst.copyable;
            ev.shield = inst.shield;
            self.fire_buff_after_hook(target_pid, inst.id, None, "end", &ev, Some(snap_ctx));
        }
    }

    fn fire_buff_after_hook(
        &mut self,
        target_pid: i32,
        buff_id: i32,
        live_inst_id: Option<u64>,
        when: &str,
        event_buff: &EventBuffData,
        end_snapshot: Option<BuffCtxData>,
    ) {
        let cands = self.collect_buff_change_candidates(
            target_pid,
            buff_id,
            when,
            "after",
            "none",
            &event_buff.reason,
            live_inst_id,
            end_snapshot,
        );
        for cand in cands {
            if self.is_game_ended() {
                break;
            }
            if cand.block.args.target != "this" && !self.is_candidate_still_valid(&cand) {
                continue;
            }
            self.run_candidate(
                &cand,
                None,
                Some(event_buff.clone()),
                None,
                None,
                None,
                false,
                None,
            );
        }
    }

    // =========================================================================
    // 8-Stage Damage Pipeline (`onDamageAttr`) + FIFO Derived Queue
    // =========================================================================
    #[allow(clippy::too_many_arguments)]
    pub fn deal_hurt(
        &mut self,
        source_pid: Option<i32>,
        target_pid: Option<i32>,
        raw_amount: f64,
        channel: &str,
        source_buff_id: i32,
        category_opt: Option<i32>,
        critical: i32,
        ignore_shield: i32,
        reflected_opt: i32,
        split: i32,
        side_effect: i32,
        non_lethal: i32,
    ) -> i32 {
        self.deal_hurt_ext(
            source_pid,
            target_pid,
            raw_amount,
            channel,
            source_buff_id,
            category_opt,
            critical,
            ignore_shield,
            reflected_opt,
            split,
            side_effect,
            non_lethal,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn deal_hurt_ext(
        &mut self,
        source_pid: Option<i32>,
        target_pid: Option<i32>,
        raw_amount: f64,
        channel: &str,
        mut source_buff_id: i32,
        category_opt: Option<i32>,
        critical: i32,
        ignore_shield: i32,
        reflected_opt: i32,
        split: i32,
        side_effect: i32,
        non_lethal: i32,
        type_rate_opt: Option<i32>,
    ) -> i32 {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return 0;
        }
        let Some(tgt_pid) = target_pid else {
            return 0;
        };
        if self.pet(tgt_pid).map(|p| p.alive <= 0).unwrap_or(true) {
            return 0;
        }

        if split != 0 {
            let Some(cur) = self.current_damage_ctx.clone() else {
                return 0;
            };
            if cur.split != 0 {
                return 0;
            }
            let src_label = {
                let l = self.infer_non_system_source_label("");
                if l.is_empty() {
                    cur.source_label
                } else {
                    l
                }
            };
            let base = raw_amount.max(0.0);
            let ch = if channel.is_empty() {
                cur.channel
            } else {
                channel.to_string()
            };
            self.damage_queue.push_back(DamageItem {
                source_pid: cur.source_pid,
                target_pid: tgt_pid,
                source_buff_id: if source_buff_id > 0 {
                    source_buff_id
                } else {
                    cur.source_buff_id
                },
                source_label: src_label,
                channel: ch,
                category: category_opt.unwrap_or(cur.category),
                pet_types: cur.pet_types,
                critical: if critical != 0 { critical } else { cur.critical },
                ignore_shield: if ignore_shield != 0 {
                    ignore_shield
                } else {
                    cur.ignore_shield
                },
                type_rate: type_rate_opt.unwrap_or(cur.type_rate),
                reflected: if reflected_opt != 0 || channel == "reflect" {
                    1
                } else {
                    cur.reflected
                },
                split: 1,
                side_effect: if side_effect != 0 {
                    side_effect
                } else {
                    cur.side_effect
                },
                non_lethal: if non_lethal != 0 {
                    non_lethal
                } else {
                    cur.non_lethal
                },
                base_damage: base,
            });
            return base.floor() as i32;
        }

        let reflected = if reflected_opt != 0 || channel == "reflect" {
            1
        } else {
            0
        };
        if reflected != 0 {
            if let Some(cur) = &self.current_damage_ctx {
                if cur.reflected != 0 || cur.split != 0 {
                    return 0;
                }
                if cur.source_pid > 0 && Some(cur.source_pid) == source_pid {
                    return 0;
                }
            }
            if Some(tgt_pid) == source_pid {
                return 0;
            }
        }

        if (channel == "buff" || channel == "reflect") && source_buff_id == 0 {
            let top = self
                .current_executing_source
                .as_ref()
                .or_else(|| self.arena.source_stack.last());
            if let Some(t) = top {
                if t.kind == SourceKind::Buff {
                    source_buff_id = t.id;
                }
            }
        }

        let category = match category_opt {
            Some(c) => c,
            None => {
                if channel == "attack" {
                    if let Some(ac) = &self.current_action {
                        if ac.category == 80 || ac.category == 81 {
                            3
                        } else {
                            ac.category
                        }
                    } else {
                        1
                    }
                } else {
                    default_hurt_category(channel)
                }
            }
        };

        let pet_types = if channel == "attack" {
            self.current_action
                .as_ref()
                .map(|ac| vec![ac.pet_type])
                .unwrap_or_default()
        } else {
            vec![]
        };

        let damage_source_label = if channel == "buff" && source_buff_id > 0 {
            self.source_name(SourceKind::Buff, source_buff_id)
        } else if channel == "attack" {
            self.current_action
                .as_ref()
                .filter(|ac| ac.id > 0)
                .map(|ac| self.active_skill_log_name(ac.id))
                .unwrap_or_default()
        } else {
            let lbl = self.infer_non_system_source_label("");
            if !lbl.is_empty() {
                lbl
            } else {
                self.current_action
                    .as_ref()
                    .filter(|ac| ac.id > 0)
                    .map(|ac| self.active_skill_log_name(ac.id))
                    .unwrap_or_default()
            }
        };

        let resolved_type_rate = type_rate_opt.unwrap_or_else(|| {
            if channel == "attack" {
                self.arena
                    .current_move_record
                    .as_ref()
                    .map(|r| r.type_rate)
                    .or_else(|| self.arena.current_turn_record.as_ref().map(|r| r.type_rate))
                    .unwrap_or(100)
            } else {
                100
            }
        });

        let item = DamageItem {
            source_pid: source_pid.unwrap_or(0),
            target_pid: tgt_pid,
            source_buff_id,
            source_label: damage_source_label,
            channel: channel.to_string(),
            category,
            pet_types,
            critical,
            ignore_shield,
            type_rate: resolved_type_rate,
            reflected,
            split: 0,
            side_effect,
            non_lethal,
            base_damage: raw_amount.max(0.0),
        };

        if reflected != 0 && self.current_damage_ctx.is_some() {
            let ret = item.base_damage.floor() as i32;
            self.damage_queue.push_back(item);
            return ret;
        }

        let pushed = self.current_executing_source.clone();
        if let Some(src) = &pushed {
            self.arena.source_stack.push(src.clone());
        }

        let actual_lost = self.settle_single_damage(item);

        if !self.draining_damage_queue && !self.damage_queue.is_empty() {
            self.draining_damage_queue = true;
            while let Some(next_item) = self.damage_queue.pop_front() {
                if self.is_game_ended() {
                    break;
                }
                self.settle_single_damage(next_item);
            }
            self.damage_queue.clear();
            self.draining_damage_queue = false;
        }

        if pushed.is_some() {
            self.arena.source_stack.pop();
        }
        actual_lost
    }

    fn settle_single_damage(&mut self, item: DamageItem) -> i32 {
        if self.is_game_ended()
            || self
                .pet(item.target_pid)
                .map(|p| p.alive <= 0)
                .unwrap_or(true)
        {
            return 0;
        }

        let mut cur = item.base_damage;
        let mut raw_damage = 0.0f64;
        let mut final_damage = 0.0f64;
        let mut blocked_total = 0.0f64;
        let mut shield_blocked = 0.0f64;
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

        let make_ev = |raw_dmg: f64, fin_dmg: f64, sh_blk: f64| EventDamageData {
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
            shield_blocked: sh_blk.floor().max(0.0) as i32,
            reflected: item.reflected,
            split: item.split,
            side_effect: item.side_effect,
            non_lethal: item.non_lethal,
            base_damage: item.base_damage.floor() as i32,
            raw_damage: raw_dmg.floor() as i32,
            damage: fin_dmg.floor() as i32,
            actual_damage: 0,
        };

        let prev_dmg_ctx = self.current_damage_ctx.replace(item.clone());
        let mut result_lost = 0;

        for stage in DAMAGE_STAGES {
            if self.is_game_ended() {
                break;
            }

            // Penetration & anti-loop matrix
            if stage == "calculate" && item.split != 0 {
                raw_damage = cur.max(0.0);
                continue;
            }
            if stage == "split"
                && (item.split != 0
                    || matches!(item.channel.as_str(), "pure" | "buff" | "recoil" | "reflect"))
            {
                continue;
            }
            if matches!(stage, "nullify" | "absorb" | "shield")
                && (matches!(item.channel.as_str(), "pure" | "buff" | "recoil")
                    || item.ignore_shield > 0)
            {
                continue;
            }

            if stage == "apply" {
                final_damage = cur.floor().max(0.0);
                let ch_label = if item.split != 0 {
                    "分摊伤害".to_string()
                } else {
                    damage_channel_label(&item.channel)
                };
                let src_name = if !item.source_label.is_empty() {
                    item.source_label.clone()
                } else if item.source_buff_id > 0 {
                    self.source_name(SourceKind::Buff, item.source_buff_id)
                } else {
                    String::new()
                };
                let target_info = self
                    .pet(item.target_pid)
                    .map(|p| (p.name.clone(), p.team, p.position, p.hp, p.anger))
                    .unwrap_or_default();

                if final_damage <= 0.0 {
                    if blocked_total > 0.0 {
                        let mut meta_parts = Vec::new();
                        if !src_name.is_empty() {
                            meta_parts.push(src_name);
                        }
                        meta_parts.push(format!("抵挡 {}", blocked_total.floor() as i32));
                        self.push_log(
                            "damage",
                            format!(
                                "{} 受到{} 0（{}）",
                                target_info.0,
                                ch_label,
                                meta_parts.join("，")
                            ),
                        );
                        self.arena.event_records.push(HurtRecord {
                            target_pid: item.target_pid,
                            source_pid: item.source_pid,
                            source_buff_id: item.source_buff_id,
                            channel: item.channel.clone(),
                            category: item.category,
                            pet_types: item.pet_types.clone(),
                            critical: item.critical,
                            damage: 0,
                            blocked: blocked_total.floor().max(0.0) as i32,
                            shield_blocked: shield_blocked.floor().max(0.0) as i32,
                        });
                        if !self.is_game_ended() {
                            let after_ev = make_ev(raw_damage, 0.0, shield_blocked);
                            let after_cands = self.collect_damage_candidates(&item, "after");
                            for cand in after_cands {
                                if self.is_game_ended() {
                                    break;
                                }
                                if !self.is_candidate_still_valid(&cand) {
                                    continue;
                                }
                                self.run_candidate(
                                    &cand,
                                    None,
                                    None,
                                    Some(after_ev.clone()),
                                    None,
                                    None,
                                    false,
                                    None,
                                );
                            }
                        }
                    }
                    break;
                }

                let ev_dmg = make_ev(raw_damage, final_damage, shield_blocked);
                let apply_cands = self.collect_damage_candidates(&item, "apply");
                let insert_idx = self.logs.len();

                let prev_cap = self.last_hp_loss_capture.replace(HpLossCapture {
                    pid: item.target_pid,
                    lost: 0,
                    hp_changed: false,
                    before: target_info.3,
                    after: target_info.3,
                    anger_changed: false,
                    anger_before: target_info.4,
                    anger_after: target_info.4,
                    anger_gain: 0,
                });
                for cand in apply_cands {
                    if self.is_game_ended() {
                        break;
                    }
                    self.run_candidate(
                        &cand,
                        None,
                        None,
                        Some(ev_dmg.clone()),
                        None,
                        None,
                        false,
                        None,
                    );
                }
                let capture = self.last_hp_loss_capture.take().unwrap_or(HpLossCapture {
                    pid: item.target_pid,
                    lost: 0,
                    hp_changed: false,
                    before: target_info.3,
                    after: target_info.3,
                    anger_changed: false,
                    anger_before: target_info.4,
                    anger_after: target_info.4,
                    anger_gain: 0,
                });
                self.last_hp_loss_capture = prev_cap;
                let actual_lost = capture.lost;

                // Always finalize damage record (even if fatal hit set arena.end != 0)
                self.arena.event_records.push(HurtRecord {
                    target_pid: item.target_pid,
                    source_pid: item.source_pid,
                    source_buff_id: item.source_buff_id,
                    channel: item.channel.clone(),
                    category: item.category,
                    pet_types: item.pet_types.clone(),
                    critical: item.critical,
                    damage: actual_lost,
                    blocked: blocked_total.floor().max(0.0) as i32,
                    shield_blocked: shield_blocked.floor().max(0.0) as i32,
                });

                if let Some(rec) = &mut self.arena.current_turn_record {
                    if item.target_pid == rec.enemy_pid
                        && item.channel != "recoil"
                        && item.channel != "reflect"
                    {
                        rec.damage = rec.damage.max(0) + actual_lost;
                        if item.channel == "attack" {
                            rec.attack_damage = rec.attack_damage.max(0) + actual_lost;
                        }
                    }
                }
                if let Some(mrec) = &mut self.arena.current_move_record {
                    if item.target_pid == mrec.enemy_pid
                        && item.channel != "recoil"
                        && item.channel != "reflect"
                    {
                        mrec.damage = mrec.damage.max(0) + actual_lost;
                        if item.channel == "attack" {
                            mrec.attack_damage = mrec.attack_damage.max(0) + actual_lost;
                        }
                    }
                }

                // Unified single-line damage log: damage + source + HP delta + hurt-anger gain
                let mut meta_parts = Vec::new();
                if !src_name.is_empty() {
                    meta_parts.push(src_name.clone());
                }
                if blocked_total > 0.0 {
                    meta_parts.push(format!("抵挡 {}", blocked_total.floor() as i32));
                }
                let meta_text = if meta_parts.is_empty() {
                    String::new()
                } else {
                    format!("（{}）", meta_parts.join("，"))
                };
                let crit_text = if item.critical > 0 { " [暴击]" } else { "" };
                let mut tail_parts = Vec::new();
                if capture.hp_changed {
                    tail_parts.push(format!("体力 {}→{}", capture.before, capture.after));
                }
                if capture.anger_changed && capture.anger_gain != 0 {
                    let sign = if capture.anger_gain >= 0 { "+" } else { "" };
                    tail_parts.push(format!(
                        "怒气 {}→{}（{}{}）",
                        capture.anger_before, capture.anger_after, sign, capture.anger_gain
                    ));
                }
                let tail_text = if tail_parts.is_empty() {
                    String::new()
                } else {
                    format!("，{}", tail_parts.join("，"))
                };
                let dmg_text = format!(
                    "{} 受到{} {}{}{}{}",
                    target_info.0, ch_label, actual_lost, crit_text, meta_text, tail_text
                );
                let safe_idx = insert_idx.max(self.timeline_log_cursor);
                if safe_idx < self.logs.len() {
                    let id = self.next_log_id;
                    self.next_log_id += 1;
                    self.logs.insert(
                        safe_idx,
                        LogEntry {
                            id,
                            round: self.arena.round,
                            turn: self.arena.turn,
                            kind: "damage".to_string(),
                            text: dmg_text,
                        },
                    );
                } else {
                    self.push_log("damage", dmg_text);
                }

                // Protocol timeline + UI timeline recording
                if item.channel == "attack" && item.split == 0 {
                    if self.capture_post_primary_attack.is_some() {
                        let snaps = (self.snapshot_active_pet(1), self.snapshot_active_pet(2));
                        self.capture_post_primary_attack = Some(Some(snaps));
                    }
                    if let Some(pm) = self.pending_move_emit.as_mut() {
                        if !pm.emitted {
                            pm.damages.push(actual_lost);
                        }
                    }
                } else if actual_lost > 0 {
                    let (hp, mhp) = self
                        .pet(item.target_pid)
                        .map(|p| (p.hp.max(0), p.mhp.max(1)))
                        .unwrap_or((0, 1));
                    let (kind, proto_label) = if item.split != 0 {
                        (EXTRA_HP_KIND_SPLIT, "分摊伤害".to_string())
                    } else {
                        match item.channel.as_str() {
                            "fixed" => (EXTRA_HP_KIND_FIXED, "固定伤害".to_string()),
                            "percent" => (EXTRA_HP_KIND_PERCENT, "百分比伤害".to_string()),
                            "pure" => (EXTRA_HP_KIND_PURE, "真实伤害".to_string()),
                            "buff" => {
                                let bname = if item.source_buff_id > 0 {
                                    let n = self.buff_cfg(item.source_buff_id).name;
                                    if n.is_empty() {
                                        "印记伤害".to_string()
                                    } else {
                                        n
                                    }
                                } else {
                                    "印记伤害".to_string()
                                };
                                (EXTRA_HP_KIND_BUFF, bname)
                            }
                            "recoil" => (EXTRA_HP_KIND_RECOIL, "反噬伤害".to_string()),
                            "reflect" => (EXTRA_HP_KIND_REFLECT, "弹伤".to_string()),
                            _ => (EXTRA_HP_KIND_FIXED, "额外伤害".to_string()),
                        }
                    };
                    self.timeline
                        .push(BattleTimelineEvent::ExtraHp(ExtraHpRecord {
                            battle_pid: item.target_pid,
                            change_hp: -actual_lost,
                            hp,
                            mhp,
                            kind,
                            source_buff_id: item.source_buff_id,
                            label: proto_label,
                            phase: self.timeline_phase,
                        }));

                    if self.record_ui_timeline {
                        let inside_move = self
                            .pending_move_emit
                            .as_ref()
                            .map(|pm| !pm.emitted)
                            .unwrap_or(false);
                        if inside_move {
                            if target_info.2 > 0 {
                                self.record_pending_move_hp_change(
                                    target_info.1,
                                    "Damage",
                                    actual_lost,
                                );
                            }
                        } else {
                            let ui_label = if !src_name.is_empty() {
                                src_name
                            } else {
                                ch_label
                            };
                            let engine_logs = self.drain_timeline_logs_internal();
                            let state = self.get_view_state();
                            self.ui_timeline.push(UiTimelineEvent::ExtraHp {
                                side: target_info.1,
                                pid: item.target_pid,
                                pet_name: target_info.0,
                                position: target_info.2,
                                change_hp: -actual_lost,
                                is_damage: true,
                                label: ui_label,
                                round: self.arena.round,
                                engine_logs,
                                state,
                            });
                        }
                    }
                }

                result_lost = actual_lost;

                if (actual_lost > 0 || blocked_total > 0.0) && !self.is_game_ended() {
                    let mut after_ev = make_ev(raw_damage, final_damage, shield_blocked);
                    after_ev.actual_damage = actual_lost;
                    let after_cands = self.collect_damage_candidates(&item, "after");
                    for cand in after_cands {
                        if self.is_game_ended() {
                            break;
                        }
                        if !self.is_candidate_still_valid(&cand) {
                            continue;
                        }
                        self.run_candidate(
                            &cand,
                            None,
                            None,
                            Some(after_ev.clone()),
                            None,
                            None,
                            false,
                            None,
                        );
                    }
                }
                break;
            }

            // Non-apply stage (`calculate` .. `survive`)
            let stage_before = cur;
            let ev_dmg = make_ev(raw_damage, final_damage, shield_blocked);
            let cands = self.collect_damage_candidates(&item, stage);
            for cand in cands {
                if self.is_game_ended() {
                    break;
                }
                if !self.is_candidate_still_valid(&cand) {
                    continue;
                }
                let mut regs = Vec::new();
                self.run_candidate(
                    &cand,
                    None,
                    None,
                    Some(ev_dmg.clone()),
                    None,
                    None,
                    false,
                    Some(&mut regs),
                );
                for reg in regs {
                    if let Some(cond_fn) = &reg.condition_fn {
                        if !self
                            .run_closure_with_source(
                                &cand.source_obj,
                                cond_fn,
                                vec![Value::Num(cur)],
                            )
                            .is_truthy()
                        {
                            continue;
                        }
                    }
                    if reg.is_lazy {
                        if let Some(lf) = &reg.lazy_fn {
                            let res = self.run_closure_with_source(
                                &cand.source_obj,
                                lf,
                                vec![Value::Num(cur)],
                            );
                            if let Value::Obj(map) = res {
                                if map.get("ok").map(|v| v.is_truthy()).unwrap_or(false) {
                                    let v = map.get("value").map(|v| v.as_f64()).unwrap_or(0.0);
                                    cur = reg.op.apply(cur, v).max(0.0);
                                }
                            }
                        }
                    } else {
                        let operand = if let Some(val_fn) = &reg.value_fn {
                            self.run_closure_with_source(
                                &cand.source_obj,
                                val_fn,
                                vec![Value::Num(cur)],
                            )
                            .as_f64()
                        } else {
                            reg.amount.unwrap_or(0.0)
                        };
                        cur = reg.op.apply(cur, operand).max(0.0);
                    }
                }
            }

            if stage == "calculate" {
                raw_damage = cur.max(0.0);
                if raw_damage <= 0.0 {
                    break;
                }
            } else if matches!(stage, "immune" | "nullify" | "absorb" | "shield") {
                let delta = (stage_before - cur).max(0.0);
                blocked_total += delta;
                if stage == "shield" {
                    shield_blocked += delta;
                }
                if cur < 0.0 {
                    cur = 0.0;
                }
            } else if stage == "survive" && item.non_lethal > 0 {
                let cur_hp = self.pet(item.target_pid).map(|p| p.hp).unwrap_or(0);
                if cur_hp > 0 {
                    cur = cur.min((cur_hp - 1).max(0) as f64);
                }
            }
        }

        self.current_damage_ctx = prev_dmg_ctx;
        result_lost
    }

    // =========================================================================
    // Candidate Collection & Hook Dispatch
    // =========================================================================
    fn collect_system_blocks<F: Fn(&CompiledBlock) -> bool>(
        &self,
        hook: &str,
        filter: F,
    ) -> Vec<Arc<CompiledBlock>> {
        let mut out = Vec::new();
        for &sid in &self.compiled.sorted_system_ids {
            if let Some(src) = self.compiled.systems.get(&sid) {
                for b in &src.blocks {
                    if b.hook == hook && filter(b) {
                        out.push(Arc::clone(b));
                    }
                }
            }
        }
        out
    }

    fn make_system_candidate(
        &self,
        block: Arc<CompiledBlock>,
        self_pid: Option<i32>,
        oppo_pid: Option<i32>,
    ) -> Candidate {
        let sid = block.source_id;
        let bid = block.id.clone();
        Candidate {
            block,
            owner_pid: None,
            self_pid,
            oppo_pid,
            event_target_pid: self_pid,
            skill_id: None,
            buff_ctx: None,
            instance_key: format!("system:{}:{}", bid, self_pid.unwrap_or(0)),
            source_obj: EffectSource {
                kind: SourceKind::System,
                id: sid,
                pid: 0,
            },
        }
    }

    fn push_team_target_candidates<F: Fn(&CompiledBlock) -> bool>(
        &self,
        out: &mut Vec<Candidate>,
        subject_pid: i32,
        subject_oppo_pid: Option<i32>,
        filter: F,
    ) {
        let Some(subject_team) = self.pet(subject_pid).map(|p| p.team) else {
            return;
        };
        for pet in &self.pets {
            let same_team = pet.team == subject_team;
            let owner_pid = pet.pid;
            let resolved_oppo = if same_team {
                subject_oppo_pid
            } else {
                Some(subject_pid)
            };
            for entry in self.collect_pet_owned_sources(owner_pid) {
                for b in &entry.src.blocks {
                    let target_match = match b.args.target.as_str() {
                        "selfTeam" => same_team,
                        "oppoTeam" => !same_team,
                        "any" => true,
                        _ => false,
                    };
                    if target_match && filter(b) {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(owner_pid),
                            self_pid: Some(owner_pid),
                            oppo_pid: resolved_oppo,
                            event_target_pid: Some(subject_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                owner_pid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
    }

    fn collect_pet_owned_sources(&self, pid: i32) -> Vec<OwnedSourceEntry> {
        let Some(pet) = self.pet(pid) else {
            return vec![];
        };
        let mut list = Vec::new();
        if pet.feature_id > 0 {
            if let Some(src) = self.compiled.get_source(SourceKind::Feature, pet.feature_id) {
                list.push(OwnedSourceEntry {
                    src: Arc::clone(src),
                    kind: SourceKind::Feature,
                    instance_id: pet.feature_id as u64,
                    buff_ctx: None,
                    source_obj: EffectSource {
                        kind: SourceKind::Feature,
                        id: pet.feature_id,
                        pid,
                    },
                });
            }
        }
        if pet.transform_id > 0 {
            if let Some(src) = self.compiled.get_source(SourceKind::Transform, pet.transform_id) {
                list.push(OwnedSourceEntry {
                    src: Arc::clone(src),
                    kind: SourceKind::Transform,
                    instance_id: pet.transform_id as u64,
                    buff_ctx: None,
                    source_obj: EffectSource {
                        kind: SourceKind::Transform,
                        id: pet.transform_id,
                        pid,
                    },
                });
            }
        }
        for &eid in &pet.emblems {
            if let Some(src) = self.compiled.get_source(SourceKind::Emblem, eid) {
                list.push(OwnedSourceEntry {
                    src: Arc::clone(src),
                    kind: SourceKind::Emblem,
                    instance_id: eid as u64,
                    buff_ctx: None,
                    source_obj: EffectSource {
                        kind: SourceKind::Emblem,
                        id: eid,
                        pid,
                    },
                });
            }
        }
        for it in &pet.items {
            if it.count > 0 {
                if let Some(src) = self.compiled.get_source(SourceKind::Item, it.id) {
                    list.push(OwnedSourceEntry {
                        src: Arc::clone(src),
                        kind: SourceKind::Item,
                        instance_id: it.id as u64,
                        buff_ctx: None,
                        source_obj: EffectSource {
                            kind: SourceKind::Item,
                            id: it.id,
                            pid,
                        },
                    });
                }
            }
        }
        for b in &pet.buffs {
            if !b.removed {
                if let Some(src) = self.compiled.get_source(SourceKind::Buff, b.id) {
                    list.push(OwnedSourceEntry {
                        src: Arc::clone(src),
                        kind: SourceKind::Buff,
                        instance_id: b.instance_id,
                        buff_ctx: Some(BuffCtxData {
                            owner_pid: pid,
                            instance_id: b.instance_id,
                            id: b.id,
                            name: b.name.clone(),
                            elapse: b.elapse,
                            default_round: b.default_round,
                            round_merge: b.round_merge.clone(),
                            count_merge: b.count_merge.clone(),
                            point_merge: b.point_merge.clone(),
                            value_merge: b.value_merge.clone(),
                            polarity: b.polarity,
                            dispellable: b.dispellable,
                            copyable: b.copyable,
                            shield: b.shield,
                            source_pid: b.source_pid,
                            snapshot_max_count: None,
                            snapshot_max_point: None,
                            snapshot_round: None,
                            snapshot_count: None,
                            snapshot_point: None,
                            snapshot_value: None,
                            snapshot_vars: None,
                        }),
                        source_obj: EffectSource {
                            kind: SourceKind::Buff,
                            id: b.id,
                            pid,
                        },
                    });
                }
            }
        }
        list
    }

    fn is_candidate_still_valid(&self, cand: &Candidate) -> bool {
        match cand.block.source_kind {
            SourceKind::System | SourceKind::Skill => true,
            SourceKind::Weather => self.arena.weather_id == cand.block.source_id,
            SourceKind::Feature => cand
                .owner_pid
                .and_then(|pid| self.pet(pid))
                .map(|p| p.feature_id == cand.block.source_id)
                .unwrap_or(false),
            SourceKind::Transform => cand
                .owner_pid
                .and_then(|pid| self.pet(pid))
                .map(|p| p.transform_id == cand.block.source_id)
                .unwrap_or(false),
            SourceKind::Emblem => cand
                .owner_pid
                .and_then(|pid| self.pet(pid))
                .map(|p| p.emblems.contains(&cand.block.source_id))
                .unwrap_or(false),
            SourceKind::Item => {
                if matches!(cand.block.hook.as_str(), "onItemUse" | "onItemAttr")
                    && cand.block.args.target == "this"
                {
                    true
                } else {
                    cand.owner_pid
                        .and_then(|pid| self.pet(pid))
                        .map(|p| {
                            p.items
                                .iter()
                                .any(|it| it.id == cand.block.source_id && it.count > 0)
                        })
                        .unwrap_or(false)
                }
            }
            SourceKind::Buff => {
                if let (Some(pid), Some(bctx)) = (cand.owner_pid, &cand.buff_ctx) {
                    self.find_buff_inst(pid, bctx.instance_id).is_some()
                } else {
                    false
                }
            }
        }
    }

    fn collect_pet_attr_candidates(&self, subject_pid: i32, attr: &str, phase: &str) -> Vec<Candidate> {
        let oppo_pid = self.opponent_pid(subject_pid);
        let mut out = Vec::new();

        for b in self.collect_system_blocks("onPetAttr", |b| {
            b.args.attr == attr && b.args.phase == phase
        }) {
            out.push(self.make_system_candidate(b, Some(subject_pid), oppo_pid));
        }

        if phase == "modify" && self.arena.weather_id > 0 {
            if let Some(w_src) = self.compiled.get_source(SourceKind::Weather, self.arena.weather_id)
            {
                for b in &w_src.blocks {
                    if b.hook == "onPetAttr"
                        && b.args.attr == attr
                        && b.args.phase == phase
                        && (b.args.target == "self" || b.args.target == "any")
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: None,
                            self_pid: Some(subject_pid),
                            oppo_pid,
                            event_target_pid: Some(subject_pid),
                            skill_id: None,
                            buff_ctx: None,
                            instance_key: format!("weather:{}:{}", b.id, subject_pid),
                            source_obj: EffectSource {
                                kind: SourceKind::Weather,
                                id: w_src.id,
                                pid: 0,
                            },
                        });
                    }
                }
            }
        }

        for entry in self.collect_pet_owned_sources(subject_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onPetAttr"
                    && b.args.attr == attr
                    && b.args.phase == phase
                    && b.args.target == "self"
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(subject_pid),
                        self_pid: Some(subject_pid),
                        oppo_pid,
                        event_target_pid: Some(subject_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            subject_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }

        if let Some(opid) = oppo_pid {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onPetAttr"
                        && b.args.attr == attr
                        && b.args.phase == phase
                        && b.args.target == "oppo"
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(subject_pid),
                            event_target_pid: Some(subject_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
        self.push_team_target_candidates(&mut out, subject_pid, oppo_pid, |b| {
            b.hook == "onPetAttr" && b.args.attr == attr && b.args.phase == phase
        });
        out
    }

    fn collect_skill_attr_candidates(
        &self,
        actor_pid: i32,
        skill_id: i32,
        attr: &str,
        phase: &str,
    ) -> Vec<Candidate> {
        let oppo_pid = self.opponent_pid(actor_pid);
        let mut out = Vec::new();

        for b in self.collect_system_blocks("onSkillAttr", |b| {
            b.args.attr == attr && b.args.phase == phase
        }) {
            out.push(self.make_system_candidate(b, Some(actor_pid), oppo_pid));
        }

        if let Some(skill_src) = self.compiled.get_source(SourceKind::Skill, skill_id) {
            for b in &skill_src.blocks {
                if b.hook == "onSkillAttr"
                    && b.args.target == "this"
                    && b.args.attr == attr
                    && b.args.phase == phase
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: Some(skill_id),
                        buff_ctx: None,
                        instance_key: format!("skill:{}:{}:{}", actor_pid, skill_id, b.id),
                        source_obj: EffectSource {
                            kind: SourceKind::Skill,
                            id: skill_id,
                            pid: actor_pid,
                        },
                    });
                }
            }
        }

        if phase == "modify" && self.arena.weather_id > 0 {
            if let Some(w_src) = self.compiled.get_source(SourceKind::Weather, self.arena.weather_id)
            {
                for b in &w_src.blocks {
                    if b.hook == "onSkillAttr"
                        && b.args.attr == attr
                        && b.args.phase == phase
                        && (b.args.target == "self" || b.args.target == "any")
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: None,
                            self_pid: Some(actor_pid),
                            oppo_pid,
                            event_target_pid: Some(actor_pid),
                            skill_id: None,
                            buff_ctx: None,
                            instance_key: format!("weather:{}:{}", b.id, actor_pid),
                            source_obj: EffectSource {
                                kind: SourceKind::Weather,
                                id: w_src.id,
                                pid: 0,
                            },
                        });
                    }
                }
            }
        }

        for entry in self.collect_pet_owned_sources(actor_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onSkillAttr"
                    && b.args.attr == attr
                    && b.args.phase == phase
                    && b.args.target == "self"
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            actor_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }

        if let Some(opid) = oppo_pid {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onSkillAttr"
                        && b.args.attr == attr
                        && b.args.phase == phase
                        && b.args.target == "oppo"
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(actor_pid),
                            event_target_pid: Some(actor_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
        self.push_team_target_candidates(&mut out, actor_pid, oppo_pid, |b| {
            b.hook == "onSkillAttr" && b.args.attr == attr && b.args.phase == phase
        });
        out
    }

    // =========================================================================
    // Battle Items / Medicines (`onItemAttr` & `onItemUse`)
    // =========================================================================
    pub fn set_team_items(&mut self, team: i32, items: &[(i32, i32)]) {
        let mut list = Vec::new();
        for &(id, count) in items {
            if id <= 0 || count <= 0 {
                continue;
            }
            if let Some(existing) = list.iter_mut().find(|x: &&mut ItemInst| x.id == id) {
                existing.count += count;
            } else {
                let cfg = self.config_store.item(id);
                let name = if cfg.name.is_empty() {
                    format!("道具{}", id)
                } else {
                    cfg.name
                };
                list.push(ItemInst { id, name, count });
            }
        }
        self.team_items.insert(team, list);
        self.invalidate_attr_cache();
    }

    pub fn bag_item_count(&self, team: i32, item_id: i32) -> i32 {
        self.team_items
            .get(&team)
            .and_then(|list| list.iter().find(|it| it.id == item_id))
            .map(|it| it.count.max(0))
            .unwrap_or(0)
    }

    pub fn bag_item_count_for_pet(&self, pid: i32, item_id: i32) -> i32 {
        let Some(team) = self.pet(pid).map(|p| p.team) else {
            return 0;
        };
        self.bag_item_count(team, item_id)
    }

    pub fn drain_consumed_bag_items(&mut self) -> Vec<(i32, i32)> {
        std::mem::take(&mut self.consumed_bag_items)
    }

    fn consume_bag_item(&mut self, team: i32, item_id: i32) -> bool {
        if let Some(list) = self.team_items.get_mut(&team) {
            if let Some(it) = list.iter_mut().find(|x| x.id == item_id && x.count > 0) {
                it.count -= 1;
                self.consumed_bag_items.push((team, item_id));
                return true;
            }
        }
        false
    }

    pub fn resolve_item_target_pid(&self, team: i32, item_id: i32, target_pid: i32) -> i32 {
        if target_pid > 0 && self.pet(target_pid).map(|p| p.team == team).unwrap_or(false) {
            return target_pid;
        }
        let cfg = self.config_store.item(item_id);
        if cfg.category == 4 && cfg.scope == 0 {
            if let Some(fainted) = self.pets.iter().find(|p| p.team == team && p.alive == 0) {
                return fainted.pid;
            }
        }
        self.active_pid(team).unwrap_or(0)
    }

    fn collect_item_attr_candidates(
        &self,
        actor_pid: i32,
        item_id: i32,
        attr: &str,
        phase: &str,
    ) -> Vec<Candidate> {
        let oppo_pid = self.opponent_pid(actor_pid);
        let mut out = Vec::new();

        for b in self.collect_system_blocks("onItemAttr", |b| {
            b.args.attr == attr && b.args.phase == phase
        }) {
            out.push(self.make_system_candidate(b, Some(actor_pid), oppo_pid));
        }

        if let Some(item_src) = self.compiled.get_source(SourceKind::Item, item_id) {
            for b in &item_src.blocks {
                if b.hook == "onItemAttr"
                    && b.args.target == "this"
                    && b.args.attr == attr
                    && b.args.phase == phase
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: None,
                        instance_key: format!("item:{}:{}:{}", actor_pid, item_id, b.id),
                        source_obj: EffectSource {
                            kind: SourceKind::Item,
                            id: item_id,
                            pid: actor_pid,
                        },
                    });
                }
            }
        }

        if phase == "modify" && self.arena.weather_id > 0 {
            if let Some(w_src) = self.compiled.get_source(SourceKind::Weather, self.arena.weather_id)
            {
                for b in &w_src.blocks {
                    if b.hook == "onItemAttr"
                        && b.args.attr == attr
                        && b.args.phase == phase
                        && (b.args.target == "self" || b.args.target == "any")
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: None,
                            self_pid: Some(actor_pid),
                            oppo_pid,
                            event_target_pid: Some(actor_pid),
                            skill_id: None,
                            buff_ctx: None,
                            instance_key: format!("weather:{}:{}", b.id, actor_pid),
                            source_obj: EffectSource {
                                kind: SourceKind::Weather,
                                id: w_src.id,
                                pid: 0,
                            },
                        });
                    }
                }
            }
        }

        for entry in self.collect_pet_owned_sources(actor_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onItemAttr"
                    && b.args.attr == attr
                    && b.args.phase == phase
                    && b.args.target == "self"
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            actor_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }

        if let Some(opid) = oppo_pid {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onItemAttr"
                        && b.args.attr == attr
                        && b.args.phase == phase
                        && b.args.target == "oppo"
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(actor_pid),
                            event_target_pid: Some(actor_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }

        self.push_team_target_candidates(&mut out, actor_pid, oppo_pid, |b| {
            b.hook == "onItemAttr" && b.args.attr == attr && b.args.phase == phase
        });
        out
    }

    fn collect_item_use_candidates(&self, actor_pid: i32, item_id: i32) -> Vec<Candidate> {
        let oppo_pid = self.opponent_pid(actor_pid);
        let mut out = Vec::new();

        if let Some(item_src) = self.compiled.get_source(SourceKind::Item, item_id) {
            for b in &item_src.blocks {
                if b.hook == "onItemUse" && b.args.target == "this" {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: None,
                        instance_key: format!("item:{}:{}:{}", actor_pid, item_id, b.id),
                        source_obj: EffectSource {
                            kind: SourceKind::Item,
                            id: item_id,
                            pid: actor_pid,
                        },
                    });
                }
            }
        }

        for b in self.collect_system_blocks("onItemUse", |_| true) {
            out.push(self.make_system_candidate(b, Some(actor_pid), oppo_pid));
        }

        if self.arena.weather_id > 0 {
            if let Some(w_src) = self.compiled.get_source(SourceKind::Weather, self.arena.weather_id)
            {
                for b in &w_src.blocks {
                    if b.hook == "onItemUse"
                        && (b.args.target == "self" || b.args.target == "any")
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: None,
                            self_pid: Some(actor_pid),
                            oppo_pid,
                            event_target_pid: Some(actor_pid),
                            skill_id: None,
                            buff_ctx: None,
                            instance_key: format!("weather:{}:{}", b.id, actor_pid),
                            source_obj: EffectSource {
                                kind: SourceKind::Weather,
                                id: w_src.id,
                                pid: 0,
                            },
                        });
                    }
                }
            }
        }

        for entry in self.collect_pet_owned_sources(actor_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onItemUse" && b.args.target == "self" {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            actor_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }

        if let Some(opid) = oppo_pid {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onItemUse" && b.args.target == "oppo" {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(actor_pid),
                            event_target_pid: Some(actor_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }

        self.push_team_target_candidates(&mut out, actor_pid, oppo_pid, |b| {
            b.hook == "onItemUse"
        });
        out
    }

    pub fn read_item_attr(
        &mut self,
        actor_pid: i32,
        item_id: i32,
        target_pid: i32,
        attr: &str,
    ) -> AttrCalcResult {
        let cfg = self.config_store.item(item_id);
        let event_item = EventItemData {
            id: item_id,
            category: cfg.category,
            target_pid,
        };
        self.read_only_depth += 1;
        let res = self.read_item_attr_inner(actor_pid, item_id, attr, event_item);
        self.read_only_depth -= 1;
        res
    }

    fn apply_item_clamps(
        &mut self,
        clamp_cands: &[Candidate],
        mut cur: f64,
        event_item: &EventItemData,
    ) -> f64 {
        for cand in clamp_cands {
            let mut regs = Vec::new();
            self.run_candidate_ext(
                cand,
                None,
                None,
                None,
                None,
                None,
                Some(event_item.clone()),
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if reg.is_lazy {
                    continue;
                }
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(
                            &cand.source_obj,
                            cond_fn,
                            vec![Value::Num(cur)],
                        )
                        .is_truthy()
                    {
                        continue;
                    }
                }
                let operand = if let Some(val_fn) = &reg.value_fn {
                    self.run_closure_with_source(&cand.source_obj, val_fn, vec![Value::Num(cur)])
                        .as_f64()
                } else {
                    reg.amount.unwrap_or(0.0)
                };
                cur = reg.op.apply(cur, operand);
            }
        }
        cur
    }

    fn read_item_attr_inner(
        &mut self,
        actor_pid: i32,
        item_id: i32,
        attr: &str,
        event_item: EventItemData,
    ) -> AttrCalcResult {
        let mut initial = 0.0f64;
        let init_cands = self.collect_item_attr_candidates(actor_pid, item_id, attr, "init");
        for cand in &init_cands {
            let mut regs = Vec::new();
            self.run_candidate_ext(
                cand,
                None,
                None,
                None,
                None,
                None,
                Some(event_item.clone()),
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if reg.is_lazy {
                    continue;
                }
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(
                            &cand.source_obj,
                            cond_fn,
                            vec![Value::Num(initial)],
                        )
                        .is_truthy()
                    {
                        continue;
                    }
                }
                let operand = if let Some(val_fn) = &reg.value_fn {
                    self.run_closure_with_source(
                        &cand.source_obj,
                        val_fn,
                        vec![Value::Num(initial)],
                    )
                    .as_f64()
                } else {
                    reg.amount.unwrap_or(0.0)
                };
                initial = reg.op.apply(initial, operand);
            }
        }

        let clamp_cands = self.collect_item_attr_candidates(actor_pid, item_id, attr, "clamp");
        let modify_cands = self.collect_item_attr_candidates(actor_pid, item_id, attr, "modify");
        let mut cur = self.apply_item_clamps(&clamp_cands, initial, &event_item);
        let base = cur.floor() as i32;
        let mut modifiers = Vec::new();

        for cand in &modify_cands {
            let mut regs = Vec::new();
            self.run_candidate_ext(
                cand,
                None,
                None,
                None,
                None,
                None,
                Some(event_item.clone()),
                false,
                Some(&mut regs),
            );
            for reg in regs {
                if reg.is_lazy {
                    continue;
                }
                if let Some(cond_fn) = &reg.condition_fn {
                    if !self
                        .run_closure_with_source(&cand.source_obj, cond_fn, vec![Value::Num(cur)])
                        .is_truthy()
                    {
                        continue;
                    }
                }
                let operand = if let Some(val_fn) = &reg.value_fn {
                    self.run_closure_with_source(&cand.source_obj, val_fn, vec![Value::Num(cur)])
                        .as_f64()
                } else {
                    reg.amount.unwrap_or(0.0)
                };
                let before_v = cur;
                cur = reg.op.apply(cur, operand);
                cur = self.apply_item_clamps(&clamp_cands, cur, &event_item);
                let source_label =
                    make_source_label(cand.block.source_kind, &cand.block.source_name);
                let disp = NumVal::display_operand(reg.op, operand);
                let formatted = format_modifier_value(reg.op, Some(disp), false, true);
                modifiers.push(AttrModifierRecord {
                    op: reg.op.as_str().to_string(),
                    value: Some(disp),
                    value_min: None,
                    value_max: None,
                    is_lazy: false,
                    settled: true,
                    predicted: None,
                    chance: None,
                    active: true,
                    ok: Some(true),
                    reason: None,
                    is_clamp: None,
                    condition_passed: Some(true),
                    changed: Some((cur - before_v).abs() > 1e-9),
                    stage: None,
                    source_kind: cand.block.source_kind.as_str().to_string(),
                    source_id: cand.block.source_id,
                    source_name: cand.block.source_name.clone(),
                    source_label,
                    description: reg.description.clone(),
                    formatted,
                });
                if reg.op == AttrOp::Final {
                    break;
                }
            }
        }

        let final_val = cur.floor() as i32;
        AttrCalcResult {
            value: final_val,
            min_value: None,
            max_value: None,
            base,
            modifiers,
            has_pending_lazy: false,
            pending_lazy: vec![],
        }
    }

    pub fn execute_use_item(
        &mut self,
        team: i32,
        item_id: i32,
        target_pid: i32,
    ) -> Result<(), String> {
        let Some(actor_pid) = self.active_pid(team) else {
            return Err("当前队伍没有在场精灵，无法使用道具".to_string());
        };
        let resolved_target = self.resolve_item_target_pid(team, item_id, target_pid);
        let cfg = self.config_store.item(item_id);
        let item_name = if cfg.name.is_empty() {
            format!("道具{}", item_id)
        } else {
            cfg.name.clone()
        };
        if self
            .read_item_attr(actor_pid, item_id, resolved_target, "enable")
            .value
            <= 0
        {
            return Err(format!("当前无法使用道具「{}」", item_name));
        }
        if !self.consume_bag_item(team, item_id) {
            return Err(format!("背包中「{}」数量不足", item_name));
        }

        let side_label = if team == 1 { "左方" } else { "右方" };
        let target_label = if cfg.category == 4 && cfg.scope == 1 {
            "全队阵亡精灵".to_string()
        } else {
            self.pet(resolved_target)
                .map(|p| p.name.clone())
                .unwrap_or_else(|| "己方精灵".to_string())
        };
        self.push_log(
            "input",
            format!("[{}] 对 {} 使用「{}」", side_label, target_label, item_name),
        );

        let before_hp: Vec<(i32, i32)> = self
            .pets
            .iter()
            .filter(|p| p.team == team)
            .map(|p| (p.pid, p.hp))
            .collect();

        let event_item = EventItemData {
            id: item_id,
            category: cfg.category,
            target_pid: resolved_target,
        };
        let cands = self.collect_item_use_candidates(actor_pid, item_id);
        for cand in cands {
            if self.is_game_ended() {
                break;
            }
            if !self.is_candidate_still_valid(&cand) {
                continue;
            }
            self.run_candidate_ext(
                &cand,
                None,
                None,
                None,
                None,
                None,
                Some(event_item.clone()),
                false,
                None,
            );
        }

        self.invalidate_attr_cache();
        self.push_state_sync(SYNC_REASON_ITEM);

        if self.record_ui_timeline {
            // If the active pet healed HP, emit a visible ExtraHp heal popup; otherwise StateSync
            let active_heal = before_hp
                .iter()
                .find(|&&(pid, _)| pid == actor_pid)
                .and_then(|&(pid, old_hp)| {
                    self.pet(pid).and_then(|p| {
                        let diff = p.hp - old_hp;
                        if diff > 0 {
                            Some((pid, p.name.clone(), p.position, diff))
                        } else {
                            None
                        }
                    })
                });
            let engine_logs = self.drain_timeline_logs_internal();
            let state = self.get_view_state();
            if let Some((pid, pet_name, position, diff)) = active_heal {
                self.ui_timeline.push(UiTimelineEvent::ExtraHp {
                    side: team,
                    pid,
                    pet_name,
                    position,
                    change_hp: diff,
                    is_damage: false,
                    label: item_name,
                    round: self.arena.round,
                    engine_logs,
                    state,
                });
            } else {
                self.ui_timeline.push(UiTimelineEvent::StateSync {
                    reason: "item".to_string(),
                    round: self.arena.round,
                    engine_logs,
                    state,
                });
            }
        }
        Ok(())
    }

    fn collect_state_change_candidates(
        &self,
        subject_pid: i32,
        attr: &str,
        op: &str,
        phase: &str,
    ) -> Vec<Candidate> {
        let is_stage_attr = matches!(attr, "atk" | "def" | "spk" | "spf" | "spd" | "hit" | "eva");
        let match_attr = |b_attr: &str| b_attr == attr || (b_attr == "anyStage" && is_stage_attr);
        let oppo_pid = self.opponent_pid(subject_pid);
        let mut out = Vec::new();

        for b in self.collect_system_blocks("onStateChange", |b| {
            match_attr(&b.args.attr) && b.args.op == op && b.args.phase == phase
        }) {
            out.push(self.make_system_candidate(b, Some(subject_pid), oppo_pid));
        }

        for entry in self.collect_pet_owned_sources(subject_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onStateChange"
                    && match_attr(&b.args.attr)
                    && b.args.op == op
                    && b.args.phase == phase
                    && b.args.target == "self"
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(subject_pid),
                        self_pid: Some(subject_pid),
                        oppo_pid,
                        event_target_pid: Some(subject_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            subject_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }

        if let Some(opid) = oppo_pid {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onStateChange"
                        && match_attr(&b.args.attr)
                        && b.args.op == op
                        && b.args.phase == phase
                        && b.args.target == "oppo"
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(subject_pid),
                            event_target_pid: Some(subject_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
        self.push_team_target_candidates(&mut out, subject_pid, oppo_pid, |b| {
            b.hook == "onStateChange"
                && match_attr(&b.args.attr)
                && b.args.op == op
                && b.args.phase == phase
        });
        out
    }

    #[allow(clippy::too_many_arguments)]
    fn collect_buff_change_candidates(
        &self,
        holder_pid: i32,
        buff_id: i32,
        when: &str,
        phase: &str,
        attr: &str,
        reason: &str,
        live_inst_id: Option<u64>,
        end_snapshot: Option<BuffCtxData>,
    ) -> Vec<Candidate> {
        let oppo_pid = self.opponent_pid(holder_pid);
        let mut out = Vec::new();
        let match_reason = |b: &CompiledBlock| {
            b.args.reason.is_empty() || b.args.reason == "any" || b.args.reason == reason
        };

        for b in self.collect_system_blocks("onBuffChange", |b| {
            b.args.when == when
                && b.args.phase == phase
                && b.args.attr == attr
                && match_reason(b)
        }) {
            out.push(self.make_system_candidate(b, Some(holder_pid), oppo_pid));
        }

        if let Some(this_src) = self.compiled.get_source(SourceKind::Buff, buff_id) {
            let bctx = if let Some(snap) = end_snapshot {
                snap
            } else if let Some(iid) = live_inst_id.and_then(|id| self.find_buff_inst(holder_pid, id)) {
                BuffCtxData {
                    owner_pid: holder_pid,
                    instance_id: iid.instance_id,
                    id: iid.id,
                    name: iid.name.clone(),
                    elapse: iid.elapse,
                    default_round: iid.default_round,
                    round_merge: iid.round_merge.clone(),
                    count_merge: iid.count_merge.clone(),
                    point_merge: iid.point_merge.clone(),
                    value_merge: iid.value_merge.clone(),
                    polarity: iid.polarity,
                    dispellable: iid.dispellable,
                    copyable: iid.copyable,
                    shield: iid.shield,
                    source_pid: iid.source_pid,
                    snapshot_max_count: None,
                    snapshot_max_point: None,
                    snapshot_round: None,
                    snapshot_count: None,
                    snapshot_point: None,
                    snapshot_value: None,
                    snapshot_vars: None,
                }
            } else {
                let cfg = self.buff_cfg(buff_id);
                let polarity = cfg.default_polarity();
                let dispellable = cfg.default_dispellable();
                let copyable = cfg.default_copyable();
                let shield = cfg.default_shield();
                BuffCtxData {
                    owner_pid: holder_pid,
                    instance_id: 0,
                    id: buff_id,
                    name: cfg.name,
                    elapse: cfg.elapse,
                    default_round: cfg.default_round,
                    round_merge: cfg.round_merge,
                    count_merge: cfg.count_merge,
                    point_merge: cfg.point_merge,
                    value_merge: cfg.value_merge,
                    polarity,
                    dispellable,
                    copyable,
                    shield,
                    source_pid: holder_pid,
                    snapshot_max_count: Some(cfg.max_count),
                    snapshot_max_point: Some(cfg.max_point),
                    snapshot_round: Some(0),
                    snapshot_count: Some(0),
                    snapshot_point: Some(0),
                    snapshot_value: Some(0),
                    snapshot_vars: Some(HashMap::new()),
                }
            };
            let inst_tag = if bctx.instance_id > 0 {
                bctx.instance_id.to_string()
            } else {
                "cand".to_string()
            };
            for b in &this_src.blocks {
                if b.hook == "onBuffChange"
                    && b.args.target == "this"
                    && b.args.when == when
                    && b.args.phase == phase
                    && b.args.attr == attr
                    && match_reason(b)
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(holder_pid),
                        self_pid: Some(holder_pid),
                        oppo_pid,
                        event_target_pid: Some(holder_pid),
                        skill_id: None,
                        buff_ctx: Some(bctx.clone()),
                        instance_key: format!("buff:{}:{}:{}", holder_pid, inst_tag, b.id),
                        source_obj: EffectSource {
                            kind: SourceKind::Buff,
                            id: buff_id,
                            pid: holder_pid,
                        },
                    });
                }
            }
        }

        for entry in self.collect_pet_owned_sources(holder_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onBuffChange"
                    && b.args.target == "self"
                    && b.args.when == when
                    && b.args.phase == phase
                    && b.args.attr == attr
                    && match_reason(b)
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(holder_pid),
                        self_pid: Some(holder_pid),
                        oppo_pid,
                        event_target_pid: Some(holder_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            holder_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }

        if let Some(opid) = oppo_pid {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onBuffChange"
                        && b.args.target == "oppo"
                        && b.args.when == when
                        && b.args.phase == phase
                        && b.args.attr == attr
                        && match_reason(b)
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(holder_pid),
                            event_target_pid: Some(holder_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
        self.push_team_target_candidates(&mut out, holder_pid, oppo_pid, |b| {
            b.hook == "onBuffChange"
                && b.args.when == when
                && b.args.phase == phase
                && b.args.attr == attr
                && match_reason(b)
        });
        out
    }

    fn collect_damage_candidates(&self, item: &DamageItem, stage: &str) -> Vec<Candidate> {
        let src_pid = if item.source_pid > 0 {
            Some(item.source_pid)
        } else {
            None
        };
        let tgt_pid = item.target_pid;
        let is_self_harm = src_pid == Some(tgt_pid);
        let ch = item.channel.as_str();
        let skip_any_on_stage = (stage == "calculate"
            && matches!(ch, "pure" | "buff" | "recoil" | "reflect"))
            || (stage == "immune" && matches!(ch, "pure" | "recoil" | "reflect"));
        let match_ch = |b: &CompiledBlock| {
            b.args.channel == ch || (b.args.channel == "any" && !skip_any_on_stage)
        };
        let mut out = Vec::new();

        // 1. System effects (system:301 on apply, system:810 Miracle triggers on survive/after)
        let oppo_for_sys = src_pid.or_else(|| self.opponent_pid(tgt_pid));
        for b in self.collect_system_blocks("onDamageAttr", |b| b.args.stage == stage && match_ch(b))
        {
            if b.args.direction == "dealt" {
                if let Some(spid) = src_pid {
                    if !is_self_harm {
                        out.push(self.make_system_candidate(b, Some(spid), Some(tgt_pid)));
                    }
                }
            } else {
                out.push(self.make_system_candidate(b, Some(tgt_pid), oppo_for_sys));
            }
        }

        // 2. Active skill's `this` dealt blocks (skip for self-harm/recoil)
        if let (Some(spid), Some(active_sk)) = (src_pid, &self.active_skill_for_action) {
            let sid = active_sk.skill_id;
            if !is_self_harm && active_sk.pid == spid {
                if let Some(skill_src) = self.compiled.get_source(SourceKind::Skill, sid) {
                    for b in &skill_src.blocks {
                        if b.hook == "onDamageAttr"
                            && b.args.target == "this"
                            && b.args.direction == "dealt"
                            && b.args.stage == stage
                            && match_ch(b)
                        {
                            out.push(Candidate {
                                block: Arc::clone(b),
                                owner_pid: Some(spid),
                                self_pid: Some(spid),
                                oppo_pid: Some(tgt_pid),
                                event_target_pid: Some(spid),
                                skill_id: Some(sid),
                                buff_ctx: None,
                                instance_key: format!("skill:{}:{}:{}", spid, sid, b.id),
                                source_obj: EffectSource {
                                    kind: SourceKind::Skill,
                                    id: sid,
                                    pid: spid,
                                },
                            });
                        }
                    }
                }
            }
        }

        // 3. Weather
        if self.arena.weather_id > 0 {
            if let Some(w_src) = self.compiled.get_source(SourceKind::Weather, self.arena.weather_id)
            {
                for b in &w_src.blocks {
                    if b.hook != "onDamageAttr" || b.args.stage != stage || !match_ch(b) {
                        continue;
                    }
                    if b.args.direction == "dealt" && src_pid.is_some() && !is_self_harm {
                        let spid = src_pid.unwrap();
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: None,
                            self_pid: Some(spid),
                            oppo_pid: Some(tgt_pid),
                            event_target_pid: Some(spid),
                            skill_id: None,
                            buff_ctx: None,
                            instance_key: format!("weather:{}:dealt:{}", b.id, spid),
                            source_obj: EffectSource {
                                kind: SourceKind::Weather,
                                id: w_src.id,
                                pid: 0,
                            },
                        });
                    } else if b.args.direction == "taken" {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: None,
                            self_pid: Some(tgt_pid),
                            oppo_pid: src_pid.or_else(|| self.opponent_pid(tgt_pid)),
                            event_target_pid: Some(tgt_pid),
                            skill_id: None,
                            buff_ctx: None,
                            instance_key: format!("weather:{}:taken:{}", b.id, tgt_pid),
                            source_obj: EffectSource {
                                kind: SourceKind::Weather,
                                id: w_src.id,
                                pid: 0,
                            },
                        });
                    }
                }
            }
        }

        // 4. `direction == dealt` sources
        if let Some(spid) = src_pid {
            if !is_self_harm {
                for entry in self.collect_pet_owned_sources(spid) {
                    for b in &entry.src.blocks {
                        if b.hook == "onDamageAttr"
                            && b.args.direction == "dealt"
                            && b.args.target == "self"
                            && b.args.stage == stage
                            && match_ch(b)
                        {
                            out.push(Candidate {
                                block: Arc::clone(b),
                                owner_pid: Some(spid),
                                self_pid: Some(spid),
                                oppo_pid: Some(tgt_pid),
                                event_target_pid: Some(spid),
                                skill_id: None,
                                buff_ctx: entry.buff_ctx.clone(),
                                instance_key: format!(
                                    "{}:{}:{}:{}",
                                    entry.kind.as_str(),
                                    spid,
                                    entry.instance_id,
                                    b.id
                                ),
                                source_obj: entry.source_obj.clone(),
                            });
                        }
                    }
                }
                for entry in self.collect_pet_owned_sources(tgt_pid) {
                    for b in &entry.src.blocks {
                        if b.hook == "onDamageAttr"
                            && b.args.direction == "dealt"
                            && b.args.target == "oppo"
                            && b.args.stage == stage
                            && match_ch(b)
                        {
                            out.push(Candidate {
                                block: Arc::clone(b),
                                owner_pid: Some(tgt_pid),
                                self_pid: Some(tgt_pid),
                                oppo_pid: Some(spid),
                                event_target_pid: Some(spid),
                                skill_id: None,
                                buff_ctx: entry.buff_ctx.clone(),
                                instance_key: format!(
                                    "{}:{}:{}:{}",
                                    entry.kind.as_str(),
                                    tgt_pid,
                                    entry.instance_id,
                                    b.id
                                ),
                                source_obj: entry.source_obj.clone(),
                            });
                        }
                    }
                }
                self.push_team_target_candidates(&mut out, spid, Some(tgt_pid), |b| {
                    b.hook == "onDamageAttr"
                        && b.args.direction == "dealt"
                        && b.args.stage == stage
                        && match_ch(b)
                });
            }
        }

        // 5. `direction == taken` sources
        let opp_for_tgt = match src_pid {
            Some(spid) if spid != tgt_pid => Some(spid),
            _ => self.opponent_pid(tgt_pid),
        };
        for entry in self.collect_pet_owned_sources(tgt_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onDamageAttr"
                    && b.args.direction == "taken"
                    && b.args.target == "self"
                    && b.args.stage == stage
                    && match_ch(b)
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(tgt_pid),
                        self_pid: Some(tgt_pid),
                        oppo_pid: opp_for_tgt,
                        event_target_pid: Some(tgt_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            tgt_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }
        if let Some(opid) = opp_for_tgt {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onDamageAttr"
                        && b.args.direction == "taken"
                        && b.args.target == "oppo"
                        && b.args.stage == stage
                        && match_ch(b)
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(tgt_pid),
                            event_target_pid: Some(tgt_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
        self.push_team_target_candidates(&mut out, tgt_pid, opp_for_tgt, |b| {
            b.hook == "onDamageAttr"
                && b.args.direction == "taken"
                && b.args.stage == stage
                && match_ch(b)
        });

        out
    }

    fn collect_skill_default_external_candidates(
        &self,
        actor_pid: i32,
        target_pid: i32,
        skill_id: i32,
        allowed_whens: &[&str],
    ) -> Vec<Candidate> {
        let mut out = Vec::new();
        let match_w = |w: &str| allowed_whens.iter().any(|&a| a == w);

        if let Some(skill_src) = self.compiled.get_source(SourceKind::Skill, skill_id) {
            for b in &skill_src.blocks {
                if b.hook == "onSkillDefault"
                    && b.args.target == "this"
                    && match_w(&b.args.when)
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid: Some(target_pid),
                        event_target_pid: Some(actor_pid),
                        skill_id: Some(skill_id),
                        buff_ctx: None,
                        instance_key: format!("skill:{}:{}:{}", actor_pid, skill_id, b.id),
                        source_obj: EffectSource {
                            kind: SourceKind::Skill,
                            id: skill_id,
                            pid: actor_pid,
                        },
                    });
                }
            }
        }

        for entry in self.collect_pet_owned_sources(actor_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onSkillDefault"
                    && b.args.target == "self"
                    && match_w(&b.args.when)
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid: Some(target_pid),
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            actor_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }

        for entry in self.collect_pet_owned_sources(target_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onSkillDefault"
                    && b.args.target == "oppo"
                    && match_w(&b.args.when)
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(target_pid),
                        self_pid: Some(target_pid),
                        oppo_pid: Some(actor_pid),
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            target_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }
        self.push_team_target_candidates(&mut out, actor_pid, Some(target_pid), |b| {
            b.hook == "onSkillDefault" && match_w(&b.args.when)
        });
        out
    }

    fn fire_turn_hook(
        &mut self,
        hook: &str,
        actor_pid: i32,
        target_pid: Option<i32>,
        has_action_event: bool,
    ) {
        let mut out = Vec::new();
        // External sources run BEFORE system:702 on onTurnStart so `buff_cannot_act` sets `blocked = 1` first
        for entry in self.collect_pet_owned_sources(actor_pid) {
            for b in &entry.src.blocks {
                if b.hook == hook && b.args.target == "self" {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid: target_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            actor_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }
        if let Some(tpid) = target_pid {
            for entry in self.collect_pet_owned_sources(tpid) {
                for b in &entry.src.blocks {
                    if b.hook == hook && b.args.target == "oppo" {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(tpid),
                            self_pid: Some(tpid),
                            oppo_pid: Some(actor_pid),
                            event_target_pid: Some(actor_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                tpid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
        self.push_team_target_candidates(&mut out, actor_pid, target_pid, |b| b.hook == hook);
        for b in self.collect_system_blocks(hook, |_| true) {
            out.push(self.make_system_candidate(b, Some(actor_pid), target_pid));
        }
        for cand in out {
            if self.is_game_ended() {
                break;
            }
            if !self.is_candidate_still_valid(&cand) {
                continue;
            }
            self.run_candidate(&cand, None, None, None, None, None, has_action_event, None);
        }

        // Active skill's own `target === 'this'` blocks (e.g., 回忆重现 on onTurnStart) run AFTER system:702 anger deduction
        // so substituting `actionEvent.skillId` still pays the originally selected skill's anger cost and respects `blocked`.
        if !self.is_game_ended() {
            let active_sid = self
                .current_action_event
                .as_ref()
                .filter(|ae| ae.skill_id > 0)
                .map(|ae| ae.skill_id)
                .or_else(|| {
                    self.current_action
                        .as_ref()
                        .filter(|ac| ac.id > 0)
                        .map(|ac| ac.id)
                })
                .or_else(|| self.pet(actor_pid).map(|p| p.selected_skill_id))
                .unwrap_or(0);
            if active_sid > 0 {
                let skill_blocks: Vec<Arc<CompiledBlock>> = self
                    .compiled
                    .get_source(SourceKind::Skill, active_sid)
                    .map(|src| {
                        src.blocks
                            .iter()
                            .filter(|b| b.hook == hook && b.args.target == "this")
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                for b in skill_blocks {
                    if self.is_game_ended() {
                        break;
                    }
                    let cand = Candidate {
                        block: Arc::clone(&b),
                        owner_pid: Some(actor_pid),
                        self_pid: Some(actor_pid),
                        oppo_pid: target_pid,
                        event_target_pid: Some(actor_pid),
                        skill_id: Some(active_sid),
                        buff_ctx: None,
                        instance_key: format!("skill:{}:{}:{}", actor_pid, active_sid, b.id),
                        source_obj: EffectSource {
                            kind: SourceKind::Skill,
                            id: active_sid,
                            pid: actor_pid,
                        },
                    };
                    self.run_candidate(
                        &cand,
                        None,
                        None,
                        None,
                        None,
                        None,
                        has_action_event,
                        None,
                    );
                }
            }
        }
    }

    fn fire_pet_change_hook(
        &mut self,
        subject_pid: i32,
        when: &str,
        reason: &str,
        prev_pid: Option<i32>,
        next_pid: Option<i32>,
    ) {
        let oppo_pid = self.opponent_pid(subject_pid);
        let match_reason = |b: &CompiledBlock| {
            b.args.reason.is_empty() || b.args.reason == "any" || b.args.reason == reason
        };
        let ev = EventPetChangeData {
            prev_pid,
            next_pid,
            reason: reason.to_string(),
        };
        let mut out = Vec::new();
        let mut deferred_system = Vec::new();
        for b in self.collect_system_blocks("onPetChange", |b| {
            b.args.when == when && match_reason(b)
        }) {
            let sid = b.source_id;
            let cand = self.make_system_candidate(b, Some(subject_pid), oppo_pid);
            // Defer system:401 (clear anger on switch out) and system:402 (clear abnormal/bad buffs on switch out)
            // until after pet-owned out hooks so switch-pass/inherit effects can inspect outgoing anger and buffs before removal.
            if when == "out" && (sid == 401 || sid == 402) {
                deferred_system.push(cand);
            } else {
                out.push(cand);
            }
        }
        for entry in self.collect_pet_owned_sources(subject_pid) {
            for b in &entry.src.blocks {
                if b.hook == "onPetChange"
                    && b.args.target == "self"
                    && b.args.when == when
                    && match_reason(b)
                {
                    out.push(Candidate {
                        block: Arc::clone(b),
                        owner_pid: Some(subject_pid),
                        self_pid: Some(subject_pid),
                        oppo_pid,
                        event_target_pid: Some(subject_pid),
                        skill_id: None,
                        buff_ctx: entry.buff_ctx.clone(),
                        instance_key: format!(
                            "{}:{}:{}:{}",
                            entry.kind.as_str(),
                            subject_pid,
                            entry.instance_id,
                            b.id
                        ),
                        source_obj: entry.source_obj.clone(),
                    });
                }
            }
        }
        if let Some(opid) = oppo_pid {
            for entry in self.collect_pet_owned_sources(opid) {
                for b in &entry.src.blocks {
                    if b.hook == "onPetChange"
                        && b.args.target == "oppo"
                        && b.args.when == when
                        && match_reason(b)
                    {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(opid),
                            self_pid: Some(opid),
                            oppo_pid: Some(subject_pid),
                            event_target_pid: Some(subject_pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                opid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }
        self.push_team_target_candidates(&mut out, subject_pid, oppo_pid, |b| {
            b.hook == "onPetChange" && b.args.when == when && match_reason(b)
        });
        out.extend(deferred_system);
        for cand in out {
            if self.is_game_ended() {
                break;
            }
            if !self.is_candidate_still_valid(&cand) {
                continue;
            }
            self.run_candidate(&cand, None, None, None, None, Some(ev.clone()), false, None);
        }
    }

    fn fire_global_hook(&mut self, hook: &str, ignore_end: bool) {
        let left_pid = self.active_pid(1);
        let right_pid = self.active_pid(2);
        let mut out = Vec::new();
        let mut deferred_system = Vec::new();

        // On `onRoundEnd`, defer `system:112` (buff round elapse) to run LAST so timed buffs
        // execute their final-round `onRoundEnd` effects before expiring.
        for b in self.collect_system_blocks(hook, |_| true) {
            let sid = b.source_id;
            let cand = self.make_system_candidate(b, left_pid, right_pid);
            if hook == "onRoundEnd" && sid == 112 {
                deferred_system.push(cand);
            } else {
                out.push(cand);
            }
        }

        if self.arena.weather_id > 0 {
            if let Some(w_src) = self.compiled.get_source(SourceKind::Weather, self.arena.weather_id)
            {
                for b in &w_src.blocks {
                    if b.hook == hook {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: None,
                            self_pid: left_pid,
                            oppo_pid: right_pid,
                            event_target_pid: left_pid,
                            skill_id: None,
                            buff_ctx: None,
                            instance_key: format!("weather:{}", b.id),
                            source_obj: EffectSource {
                                kind: SourceKind::Weather,
                                id: w_src.id,
                                pid: 0,
                            },
                        });
                    }
                }
            }
        }

        let target_pids: Vec<i32> = if hook == "onGameStart" || hook == "onGameEnd" {
            self.pets.iter().map(|p| p.pid).collect()
        } else {
            self.pets
                .iter()
                .filter(|p| p.position > 0)
                .map(|p| p.pid)
                .collect()
        };
        for pid in target_pids {
            let opp = self.opponent_pid(pid);
            for entry in self.collect_pet_owned_sources(pid) {
                for b in &entry.src.blocks {
                    if b.hook == hook {
                        out.push(Candidate {
                            block: Arc::clone(b),
                            owner_pid: Some(pid),
                            self_pid: Some(pid),
                            oppo_pid: opp,
                            event_target_pid: Some(pid),
                            skill_id: None,
                            buff_ctx: entry.buff_ctx.clone(),
                            instance_key: format!(
                                "{}:{}:{}:{}",
                                entry.kind.as_str(),
                                pid,
                                entry.instance_id,
                                b.id
                            ),
                            source_obj: entry.source_obj.clone(),
                        });
                    }
                }
            }
        }

        out.extend(deferred_system);

        for cand in out {
            if !ignore_end && self.is_game_ended() {
                break;
            }
            if hook == "onRoundEnd" {
                if let Some(owner_pid) = cand.owner_pid {
                    if self.pet(owner_pid).map(|p| p.alive <= 0).unwrap_or(true) {
                        continue;
                    }
                }
            }
            if !self.is_candidate_still_valid(&cand) {
                continue;
            }
            self.run_candidate(&cand, None, None, None, None, None, false, None);
        }
    }

    // =========================================================================
    // Candidate & Closure Execution Helpers
    // =========================================================================
    fn is_feature_enabled(&mut self, pid: i32) -> bool {
        let key = format!("pet:{}:featureEnabled", pid);
        if self.attr_init_stack.contains(&key)
            || matches!(self.attr_cache.get(&key), Some(AttrCacheEntry::Computing { .. }))
        {
            return false;
        }
        self.read_pet_attr(pid, "featureEnabled").value > 0
    }

    #[allow(clippy::too_many_arguments)]
    fn run_candidate(
        &mut self,
        cand: &Candidate,
        event_skill: Option<EventSkillData>,
        event_buff: Option<EventBuffData>,
        event_damage: Option<EventDamageData>,
        event_state_change: Option<EventStateChangeData>,
        event_pet_change: Option<EventPetChangeData>,
        has_action_event: bool,
        attr_sink: Option<&mut Vec<AttrReg>>,
    ) {
        self.run_candidate_ext(
            cand,
            event_skill,
            event_buff,
            event_damage,
            event_state_change,
            event_pet_change,
            None,
            has_action_event,
            attr_sink,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn run_candidate_ext(
        &mut self,
        cand: &Candidate,
        event_skill: Option<EventSkillData>,
        event_buff: Option<EventBuffData>,
        event_damage: Option<EventDamageData>,
        event_state_change: Option<EventStateChangeData>,
        event_pet_change: Option<EventPetChangeData>,
        event_item: Option<EventItemData>,
        has_action_event: bool,
        attr_sink: Option<&mut Vec<AttrReg>>,
    ) {
        let mut gate_value = None;
        if let Some(guard) = cand.block.gate_guard.clone() {
            if self.is_read_only() {
                if let Some(rec) = self.settled_gate_for(&guard, cand) {
                    if rec.ok != guard.expect_ok {
                        return;
                    }
                    gate_value = Some(rec.value);
                } else {
                    return;
                }
            } else {
                let rec = self.settle_gate(&guard, cand);
                if rec.ok != guard.expect_ok {
                    return;
                }
                gate_value = Some(rec.value);
            }
        }
        self.run_candidate_with_gate_value(
            cand,
            event_skill,
            event_buff,
            event_damage,
            event_state_change,
            event_pet_change,
            event_item,
            has_action_event,
            attr_sink,
            gate_value,
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn run_candidate_with_gate_value(
        &mut self,
        cand: &Candidate,
        event_skill: Option<EventSkillData>,
        event_buff: Option<EventBuffData>,
        event_damage: Option<EventDamageData>,
        event_state_change: Option<EventStateChangeData>,
        event_pet_change: Option<EventPetChangeData>,
        event_item: Option<EventItemData>,
        has_action_event: bool,
        attr_sink: Option<&mut Vec<AttrReg>>,
        gate_value: Option<f64>,
    ) {
        if cand.block.source_kind == SourceKind::Feature {
            if cand.block.hook == "onPetAttr" && cand.block.args.attr == "featureEnabled" {
                return;
            }
            if let Some(opid) = cand.owner_pid {
                if !self.is_feature_enabled(opid) {
                    return;
                }
            }
        }
        if self.active_instances.contains(&cand.instance_key) {
            return;
        }
        self.active_instances.insert(cand.instance_key.clone());
        let prev_source = self.current_executing_source.replace(cand.source_obj.clone());

        let block_env = Arc::new(BlockEnv {
            self_pid: cand.self_pid,
            oppo_pid: cand.oppo_pid,
            owner_pid: cand.owner_pid,
            event_target_pid: cand.event_target_pid,
            skill_id: cand.skill_id,
            buff_ctx: cand.buff_ctx.clone(),
            event_skill,
            event_buff,
            event_damage,
            event_state_change,
            event_pet_change,
            event_item,
            has_action_event,
            source_obj: cand.source_obj.clone(),
            gate_value,
        });

        let mut frame = EvalFrame::new(block_env, attr_sink);
        let program = Arc::clone(&cand.block.program);
        eval_program(self, &program, &mut frame);

        self.current_executing_source = prev_source;
        self.active_instances.remove(&cand.instance_key);
    }

    fn run_closure_with_source(
        &mut self,
        source_obj: &EffectSource,
        closure: &crate::model::ClosureData,
        args: Vec<Value>,
    ) -> Value {
        let prev_source = self.current_executing_source.replace(source_obj.clone());
        let res = eval_closure(self, closure, args);
        self.current_executing_source = prev_source;
        res
    }

    // =========================================================================
    // Helper Queries & Field Setters used by `eval.rs` and Protocol Adapter
    // =========================================================================
    pub fn is_game_ended(&self) -> bool {
        self.arena.end != 0
    }

    pub fn pet(&self, pid: i32) -> Option<&PetState> {
        self.pets.iter().find(|p| p.pid == pid)
    }

    pub fn pet_mut(&mut self, pid: i32) -> Option<&mut PetState> {
        self.pets.iter_mut().find(|p| p.pid == pid)
    }

    pub fn active_pid(&self, team: i32) -> Option<i32> {
        self.pets
            .iter()
            .find(|p| p.team == team && p.position == 1)
            .map(|p| p.pid)
    }

    pub fn opponent_pid(&self, pid: i32) -> Option<i32> {
        let team = self.pet(pid)?.team;
        self.pets
            .iter()
            .find(|p| p.team != team && p.position == 1)
            .map(|p| p.pid)
    }

    pub fn find_buff_inst(&self, pid: i32, inst_id: u64) -> Option<&BuffInst> {
        self.pet(pid)?
            .buffs
            .iter()
            .find(|b| b.instance_id == inst_id && !b.removed)
    }

    pub fn current_source_pid(&self) -> Option<i32> {
        let top = self
            .current_executing_source
            .as_ref()
            .or_else(|| self.arena.source_stack.last())?;
        if top.pid > 0 {
            Some(top.pid)
        } else {
            None
        }
    }

    pub(crate) fn collect_damage_candidates_pub(
        &self,
        item: &DamageItem,
        stage: &str,
    ) -> Vec<Candidate> {
        self.collect_damage_candidates(item, stage)
    }

    pub(crate) fn is_candidate_still_valid_pub(&self, cand: &Candidate) -> bool {
        self.is_candidate_still_valid(cand)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn run_candidate_pub(
        &mut self,
        cand: &Candidate,
        event_skill: Option<EventSkillData>,
        event_buff: Option<EventBuffData>,
        event_damage: Option<EventDamageData>,
        event_state_change: Option<EventStateChangeData>,
        event_pet_change: Option<EventPetChangeData>,
        has_action_event: bool,
        attr_sink: Option<&mut Vec<AttrReg>>,
    ) {
        self.run_candidate(
            cand,
            event_skill,
            event_buff,
            event_damage,
            event_state_change,
            event_pet_change,
            has_action_event,
            attr_sink,
        );
    }

    pub(crate) fn run_closure_with_source_pub(
        &mut self,
        source_obj: &EffectSource,
        closure: &crate::model::ClosureData,
        args: Vec<Value>,
    ) -> Value {
        self.run_closure_with_source(source_obj, closure, args)
    }

    pub fn monster_cfg(&self, id: i32) -> MonsterCfg {
        self.config_store
            .monster(id, self.config_fallback.as_deref())
    }

    pub fn skill_cfg(&self, id: i32) -> SkillCfg {
        self.config_store.skill(id, self.config_fallback.as_deref())
    }

    pub fn buff_cfg(&self, id: i32) -> BuffCfg {
        self.config_store.buff(id, self.config_fallback.as_deref())
    }

    pub fn character_cfg(&self, id: i32) -> CharacterCfg {
        self.config_store
            .character(id, self.config_fallback.as_deref())
    }

    pub fn type_rate(&self, atk_type: i32, def_type: i32) -> i32 {
        self.config_store
            .type_rate(atk_type, def_type, self.config_fallback.as_deref())
    }

    pub fn source_name(&self, kind: SourceKind, id: i32) -> String {
        self.config_store
            .source_name(kind, id, self.config_fallback.as_deref())
    }

    fn make_event_skill_context(&self, skill_id: i32) -> EventSkillData {
        let cfg = self.skill_cfg(skill_id);
        EventSkillData {
            id: cfg.id,
            category: cfg.category,
            pet_type: cfg.type1,
            ultimate: if cfg.category == 80 || cfg.category == 81 {
                1
            } else {
                0
            },
        }
    }

    fn make_action_context(&mut self, actor_pid: i32, skill_id: i32) -> ActionContextData {
        let cfg = self.skill_cfg(skill_id);
        let (category, pet_type) = if skill_id > 0 && self.pet(actor_pid).is_some() {
            (
                self.read_or_settle_skill_attr(actor_pid, skill_id, "category"),
                self.read_or_settle_skill_attr(actor_pid, skill_id, "type1"),
            )
        } else {
            (cfg.category, cfg.type1)
        };
        ActionContextData {
            user_pid: actor_pid,
            id: cfg.id,
            category,
            pet_type,
            ultimate: if category == 80 || category == 81 {
                1
            } else {
                0
            },
            default_combo: cfg.combo,
        }
    }

    pub fn get_pet_var(&self, pid: i32, key: &str) -> i32 {
        self.pet(pid)
            .and_then(|p| p.vars.get(key))
            .copied()
            .unwrap_or(0)
    }

    pub fn set_pet_var(&mut self, pid: i32, key: &str, val: f64) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        if let Some(p) = self.pet_mut(pid) {
            p.vars.insert(key.to_string(), val.floor() as i32);
        }
        self.invalidate_attr_cache();
    }

    pub fn get_skill_var(&self, pid: i32, skill_id: i32, key: &str) -> i32 {
        self.pet(pid)
            .and_then(|p| p.skill_vars.get(&skill_id))
            .and_then(|m| m.get(key))
            .copied()
            .unwrap_or(0)
    }

    pub fn set_skill_var(&mut self, pid: i32, skill_id: i32, key: &str, val: f64) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        if let Some(p) = self.pet_mut(pid) {
            p.skill_vars
                .entry(skill_id)
                .or_default()
                .insert(key.to_string(), val.floor() as i32);
        }
        self.invalidate_attr_cache();
    }

    pub fn get_buff_inst_var(&self, pid: i32, inst_id: u64, key: &str) -> i32 {
        self.find_buff_inst(pid, inst_id)
            .and_then(|b| b.vars.get(key))
            .copied()
            .unwrap_or(0)
    }

    pub fn set_buff_inst_var(&mut self, pid: i32, inst_id: u64, key: &str, val: f64) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        if let Some(p) = self.pet_mut(pid) {
            if let Some(b) = p.buffs.iter_mut().find(|b| b.instance_id == inst_id && !b.removed) {
                b.vars.insert(key.to_string(), val.floor() as i32);
            }
        }
        self.invalidate_attr_cache();
    }

    pub fn get_buff_by_id_var(&self, pid: i32, buff_id: i32, key: &str) -> i32 {
        self.pet(pid)
            .and_then(|p| p.buffs.iter().find(|b| b.id == buff_id && !b.removed))
            .and_then(|b| b.vars.get(key))
            .copied()
            .unwrap_or(0)
    }

    pub fn set_buff_by_id_var(&mut self, pid: i32, buff_id: i32, key: &str, val: f64) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        if let Some(p) = self.pet_mut(pid) {
            if let Some(b) = p.buffs.iter_mut().find(|b| b.id == buff_id && !b.removed) {
                b.vars.insert(key.to_string(), val.floor() as i32);
            }
        }
        self.invalidate_attr_cache();
    }

    pub fn set_item_count(&mut self, pid: i32, item_id: i32, val: f64) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        if let Some(p) = self.pet_mut(pid) {
            if let Some(it) = p.items.iter_mut().find(|i| i.id == item_id) {
                it.count = (val.floor() as i32).max(0);
            }
        }
        self.invalidate_attr_cache();
    }

    pub fn set_arena_field(&mut self, prop: &str, val: f64) {
        if self.is_read_only() {
            self.mark_read_only_abort();
            return;
        }
        let iv = val.floor() as i32;
        match prop {
            "weatherId" => {
                if iv != self.arena.weather_id {
                    let active_pids: Vec<i32> = self
                        .pets
                        .iter()
                        .filter(|p| p.position > 0 && p.alive > 0)
                        .map(|p| p.pid)
                        .collect();
                    let locked = active_pids
                        .into_iter()
                        .any(|pid| self.read_pet_attr(pid, "canChangeWeather").value <= 0);
                    if locked {
                        self.push_log("weather", "环境已锁定，天气变更无效".to_string());
                        return;
                    }
                    self.arena.weather_id = iv;
                    self.invalidate_attr_cache();
                    let name = if iv > 0 {
                        self.source_name(SourceKind::Weather, iv)
                    } else {
                        "无天气".to_string()
                    };
                    self.push_log("weather", format!("天气变更为「{}」", name));
                }
            }
            "end" => {
                if self.arena.end == 0 {
                    self.arena.end = iv;
                }
            }
            "nextMovePid" => {
                self.arena.next_move_pid = iv;
            }
            _ => {}
        }
    }

    pub fn set_current_move_record_field(&mut self, prop: &str, val: f64) {
        let iv = val.floor() as i32;
        if let Some(rec) = &mut self.arena.current_move_record {
            match prop {
                "hit" => rec.hit = iv,
                "combo" => rec.combo = iv,
                "critical" => rec.critical = iv,
                "typeRate" => rec.type_rate = iv,
                "damage" => rec.damage = iv,
                "attackDamage" => rec.attack_damage = iv,
                "skill" => rec.skill = iv,
                "category" => rec.category = iv,
                "enemyPid" => rec.enemy_pid = iv,
                _ => {}
            }
        }
        // Mirror / aggregate move updates onto current_turn_record so turn-level checks stay aligned
        if let Some(trec) = &mut self.arena.current_turn_record {
            match prop {
                "hit" => {
                    if iv > 0 {
                        trec.hit = trec.hit.max(0) + 1;
                    } else if iv == 0 && trec.hit < 0 {
                        trec.hit = 0;
                    }
                }
                "combo" => {
                    trec.combo = iv;
                }
                "critical" => {
                    if iv > 0 {
                        trec.critical = trec.critical.max(0) + iv;
                    } else if iv == 0 && trec.critical < 0 {
                        trec.critical = 0;
                    }
                }
                "typeRate" => {
                    trec.type_rate = iv;
                }
                _ => {}
            }
        }
    }

    pub fn set_current_turn_record_field(&mut self, prop: &str, val: f64) {
        if let Some(rec) = &mut self.arena.current_turn_record {
            let iv = val.floor() as i32;
            match prop {
                "hit" => rec.hit = iv,
                "combo" => rec.combo = iv,
                "critical" => rec.critical = iv,
                "typeRate" => rec.type_rate = iv,
                "damage" => rec.damage = iv,
                "attackDamage" => rec.attack_damage = iv,
                "skill" => rec.skill = iv,
                "category" => rec.category = iv,
                "enemyPid" => rec.enemy_pid = iv,
                _ => {}
            }
        }
    }

    pub fn set_action_event_target(&mut self, pid: i32) {
        if self.pet(pid).is_none() {
            return;
        }
        if let Some(ae) = &mut self.current_action_event {
            ae.target_pid = pid;
        }
        if let Some(mrec) = &mut self.arena.current_move_record {
            mrec.enemy_pid = pid;
        } else if let Some(rec) = &mut self.arena.current_turn_record {
            rec.enemy_pid = pid;
        }
        self.invalidate_attr_cache();
    }

    pub fn set_action_event_skill(&mut self, skill_id: i32) {
        let actor_pid = self.current_action.as_ref().map(|a| a.user_pid).unwrap_or(0);
        let resolved_cat = if actor_pid > 0 && skill_id > 0 && self.pet(actor_pid).is_some() {
            self.read_or_settle_skill_attr(actor_pid, skill_id, "category")
        } else {
            self.skill_cfg(skill_id).category
        };
        if let Some(ae) = &mut self.current_action_event {
            ae.skill_id = skill_id;
        }
        if let Some(mrec) = &mut self.arena.current_move_record {
            mrec.skill = skill_id;
            mrec.category = resolved_cat;
        } else if let Some(rec) = &mut self.arena.current_turn_record {
            rec.skill = skill_id;
            rec.category = resolved_cat;
        }
        self.invalidate_attr_cache();
    }

    pub fn set_action_event_blocked(&mut self, blocked: i32) {
        if let Some(ae) = &mut self.current_action_event {
            ae.blocked = blocked;
        }
        self.invalidate_attr_cache();
    }
}
