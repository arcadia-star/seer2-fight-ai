use abi::preclude::{CheckTypeId, ffi};
use seer2_fight_core::{
    AttachBuffOpts, AttrModifierRecord, BattleAction, BattleEngine, BattlePhase, BattleSetup,
    BuffCfg, CharacterCfg, CompiledWorkspace, ConsumeBuffOpts, DslConfigStore, ItemCfg, LogEntry,
    MetaCfg, MonsterCfg, RawDemoData, RawStaticConfig, RawTypeRate, ReplaySnapshot, SkillCfg,
    UiTimelineEvent, ViewState,
};
use serde::{Deserialize, Serialize};
use std::any::TypeId;
use std::sync::Arc;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiResp<T: Serialize> {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl<T: Serialize> ApiResp<T> {
    fn ok(data: T) -> Self {
        Self {
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    fn err(msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            data: None,
            error: Some(msg.into()),
        }
    }
}

pub struct WorkspaceInner {
    pub store: Arc<DslConfigStore>,
    pub compiled: Arc<CompiledWorkspace>,
}

#[derive(CheckTypeId)]
pub struct WorkspaceHandle {
    pub magic: TypeId,
    pub inner: Result<WorkspaceInner, String>,
}

#[derive(CheckTypeId)]
pub struct EngineHandle {
    pub magic: TypeId,
    pub inner: Result<BattleEngine, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileStats {
    pub total_blocks: usize,
    pub ext_fn_names: Vec<String>,
    pub skill_count: usize,
    pub buff_count: usize,
    pub emblem_count: usize,
    pub feature_count: usize,
    pub transform_count: usize,
    pub weather_count: usize,
    pub system_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMeta {
    pub monsters: Vec<MonsterCfg>,
    pub skills: Vec<SkillCfg>,
    pub buffs: Vec<BuffCfg>,
    pub characters: Vec<CharacterCfg>,
    pub items: Vec<ItemCfg>,
    pub emblems: Vec<MetaCfg>,
    pub features: Vec<MetaCfg>,
    pub transforms: Vec<MetaCfg>,
    pub weathers: Vec<MetaCfg>,
    pub type_rates: Vec<RawTypeRate>,
    pub compile_stats: CompileStats,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub phase: BattlePhase,
    pub round: i32,
    pub turn: i32,
    pub end: i32,
    pub seed: u32,
    pub rng_calls: u64,
    pub pending_faint_teams: Vec<i32>,
    pub settled_lazy_count: usize,
}

impl EngineStatus {
    fn from_engine(eng: &BattleEngine) -> Self {
        Self {
            phase: eng.phase,
            round: eng.arena.round,
            turn: eng.arena.turn,
            end: eng.arena.end,
            seed: eng.rng.initial_seed,
            rng_calls: eng.rng.calls,
            pending_faint_teams: eng.pending_faint_teams.clone(),
            settled_lazy_count: eng.settled_lazy_len(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FromReplayReq {
    pub replay: ReplaySnapshot,
    #[serde(default)]
    pub up_to_step: Option<usize>,
    #[serde(default)]
    pub record_timeline: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitRoundReq {
    #[serde(default)]
    pub left: BattleAction,
    #[serde(default)]
    pub right: BattleAction,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaintSwitchReq {
    pub team: i32,
    pub to_pid: i32,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum DebugOpReq {
    #[serde(rename_all = "camelCase")]
    SetHp {
        pid: i32,
        hp: i32,
        #[serde(default)]
        is_debug: bool,
    },
    #[serde(rename_all = "camelCase")]
    SetAnger {
        pid: i32,
        anger: i32,
        #[serde(default)]
        is_debug: bool,
    },
    #[serde(rename_all = "camelCase")]
    SetStage { pid: i32, attr: String, value: i32 },
    #[serde(rename_all = "camelCase")]
    SetRecordTimeline { enabled: bool },
    #[serde(rename_all = "camelCase")]
    AttachBuff {
        pid: i32,
        buff_id: i32,
        #[serde(default)]
        opts: AttachBuffOpts,
        #[serde(default)]
        is_debug: bool,
    },
    #[serde(rename_all = "camelCase")]
    RemoveBuff {
        pid: i32,
        buff_id: i32,
        #[serde(default)]
        is_debug: bool,
    },
    #[serde(rename_all = "camelCase")]
    ConsumeBuff {
        pid: i32,
        buff_id: i32,
        #[serde(default)]
        opts: ConsumeBuffOpts,
    },
    #[serde(rename_all = "camelCase")]
    SetWeather { weather_id: i32 },
    #[serde(rename_all = "camelCase")]
    ChangePetState {
        pid: i32,
        attr: String,
        state_op: String,
        amount: f64,
    },
    #[serde(rename_all = "camelCase")]
    DealHurt {
        source_pid: Option<i32>,
        target_pid: i32,
        amount: f64,
        channel: String,
        #[serde(default)]
        source_buff_id: i32,
        #[serde(default)]
        category: Option<i32>,
        #[serde(default)]
        critical: i32,
        #[serde(default)]
        ignore_shield: i32,
        #[serde(default)]
        reflected: i32,
        #[serde(default)]
        split: i32,
        #[serde(default)]
        side_effect: i32,
        #[serde(default)]
        non_lethal: i32,
    },
    CheckFaintReplacements,
    #[serde(rename_all = "camelCase")]
    SettleSkillAttr {
        pid: i32,
        skill_id: i32,
        attr: String,
    },
    #[serde(rename_all = "camelCase")]
    InspectSkillAttrs { pid: i32, skill_id: i32 },
    #[serde(rename_all = "camelCase")]
    InspectPetAttrs { pid: i32 },
    ClearTurnLazy,
    InvalidateCache,
    GetStatus,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettleAttrResp {
    value: i32,
    base: i32,
    has_pending_lazy: bool,
    modifiers: Vec<AttrModifierRecord>,
}

#[ffi(ptr)]
fn workspace_load(demo: RawDemoData, static_config: RawStaticConfig) -> WorkspaceHandle {
    let store = DslConfigStore::from_raw(&demo, &static_config);
    let inner = CompiledWorkspace::compile(&demo).map(|compiled| WorkspaceInner {
        store: Arc::new(store),
        compiled: Arc::new(compiled),
    });
    WorkspaceHandle {
        magic: TypeId::of::<WorkspaceHandle>(),
        inner,
    }
}

#[ffi]
fn workspace_meta(ws: &WorkspaceHandle) -> ApiResp<WorkspaceMeta> {
    match &ws.inner {
        Ok(inner) => {
            let mut ext_fn_names: Vec<String> =
                inner.compiled.extended_functions.keys().cloned().collect();
            ext_fn_names.sort();
            ApiResp::ok(WorkspaceMeta {
                monsters: inner.store.monsters.clone(),
                skills: inner.store.skills.clone(),
                buffs: inner.store.buffs.clone(),
                characters: inner.store.characters.clone(),
                items: inner.store.items.clone(),
                emblems: inner.store.emblems.clone(),
                features: inner.store.features.clone(),
                transforms: inner.store.transforms.clone(),
                weathers: inner.store.weathers.clone(),
                type_rates: inner.store.type_rates_list.clone(),
                compile_stats: CompileStats {
                    total_blocks: inner.compiled.total_blocks,
                    ext_fn_names,
                    skill_count: inner.compiled.skills.len(),
                    buff_count: inner.compiled.buffs.len(),
                    emblem_count: inner.compiled.emblems.len(),
                    feature_count: inner.compiled.features.len(),
                    transform_count: inner.compiled.transforms.len(),
                    weather_count: inner.compiled.weathers.len(),
                    system_count: inner.compiled.systems.len(),
                },
            })
        }
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi(ptr)]
fn engine_new(ws: &WorkspaceHandle, setup: BattleSetup) -> EngineHandle {
    let inner = match &ws.inner {
        Ok(w) => BattleEngine::from_setup(Arc::clone(&w.store), Arc::clone(&w.compiled), None, setup),
        Err(err) => Err(err.clone()),
    };
    EngineHandle {
        magic: TypeId::of::<EngineHandle>(),
        inner,
    }
}

#[ffi(ptr)]
fn engine_from_replay(ws: &WorkspaceHandle, req: FromReplayReq) -> EngineHandle {
    let inner = match &ws.inner {
        Ok(w) => BattleEngine::from_replay(
            Arc::clone(&w.store),
            Arc::clone(&w.compiled),
            None,
            req.replay,
            req.up_to_step,
            req.record_timeline,
        ),
        Err(err) => Err(err.clone()),
    };
    EngineHandle {
        magic: TypeId::of::<EngineHandle>(),
        inner,
    }
}

#[ffi]
fn engine_check(eng: &EngineHandle) -> ApiResp<EngineStatus> {
    match &eng.inner {
        Ok(e) => ApiResp::ok(EngineStatus::from_engine(e)),
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi]
fn engine_get_view_state(eng: &mut EngineHandle) -> ApiResp<ViewState> {
    match &mut eng.inner {
        Ok(e) => ApiResp::ok(e.get_view_state()),
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi]
fn engine_submit_round(eng: &mut EngineHandle, req: SubmitRoundReq) -> ApiResp<ViewState> {
    match &mut eng.inner {
        Ok(e) => match e.submit_round_actions(req.left, req.right) {
            Ok(()) => ApiResp::ok(e.get_view_state()),
            Err(err) => ApiResp::err(err),
        },
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi]
fn engine_submit_faint_switch(eng: &mut EngineHandle, req: FaintSwitchReq) -> ApiResp<ViewState> {
    match &mut eng.inner {
        Ok(e) => match e.submit_faint_switch(req.team, req.to_pid) {
            Ok(()) => ApiResp::ok(e.get_view_state()),
            Err(err) => ApiResp::err(err),
        },
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi]
fn engine_drain_timeline(eng: &mut EngineHandle) -> ApiResp<Vec<UiTimelineEvent>> {
    match &mut eng.inner {
        Ok(e) => ApiResp::ok(e.drain_ui_timeline()),
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi]
fn engine_drain_unsynced_logs(eng: &mut EngineHandle) -> ApiResp<Vec<LogEntry>> {
    match &mut eng.inner {
        Ok(e) => ApiResp::ok(e.drain_unsynced_logs()),
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi]
fn engine_export_replay(eng: &EngineHandle) -> ApiResp<ReplaySnapshot> {
    match &eng.inner {
        Ok(e) => ApiResp::ok(e.export_replay()),
        Err(err) => ApiResp::err(err.clone()),
    }
}

#[ffi]
fn engine_debug_op(eng: &mut EngineHandle, req: DebugOpReq) -> ApiResp<serde_json::Value> {
    let e = match &mut eng.inner {
        Ok(e) => e,
        Err(err) => return ApiResp::err(err.clone()),
    };
    let val = match req {
        DebugOpReq::SetHp { pid, hp, is_debug } => {
            if is_debug {
                e.debug_set_hp(pid, hp);
            } else if let Some(p) = e.pet_mut(pid) {
                p.hp = hp;
                e.invalidate_attr_cache();
            }
            serde_json::Value::Null
        }
        DebugOpReq::SetAnger {
            pid,
            anger,
            is_debug,
        } => {
            if is_debug {
                e.debug_set_anger(pid, anger);
            } else if let Some(p) = e.pet_mut(pid) {
                p.anger = anger;
                e.invalidate_attr_cache();
            }
            serde_json::Value::Null
        }
        DebugOpReq::SetStage { pid, attr, value } => {
            e.debug_set_stage(pid, &attr, value);
            serde_json::Value::Null
        }
        DebugOpReq::SetRecordTimeline { enabled } => {
            e.record_ui_timeline = enabled;
            serde_json::Value::Null
        }
        DebugOpReq::AttachBuff {
            pid,
            buff_id,
            opts,
            is_debug,
        } => {
            if is_debug {
                e.debug_attach_buff(pid, buff_id, opts);
                serde_json::json!(1)
            } else {
                let r = e.attach_buff(pid, buff_id, opts, Some(pid));
                serde_json::json!(r)
            }
        }
        DebugOpReq::RemoveBuff {
            pid,
            buff_id,
            is_debug,
        } => {
            if is_debug {
                e.debug_remove_buff(pid, buff_id);
            } else {
                e.remove_buff(pid, buff_id);
            }
            serde_json::Value::Null
        }
        DebugOpReq::ConsumeBuff { pid, buff_id, opts } => {
            let r = e.consume_buff(pid, buff_id, opts);
            serde_json::json!(r)
        }
        DebugOpReq::SetWeather { weather_id } => {
            e.debug_set_weather(weather_id);
            serde_json::Value::Null
        }
        DebugOpReq::ChangePetState {
            pid,
            attr,
            state_op,
            amount,
        } => {
            let diff = e.change_pet_state(pid, &attr, &state_op, amount, 0);
            serde_json::json!(diff)
        }
        DebugOpReq::DealHurt {
            source_pid,
            target_pid,
            amount,
            channel,
            source_buff_id,
            category,
            critical,
            ignore_shield,
            reflected,
            split,
            side_effect,
            non_lethal,
        } => {
            let lost = e.deal_hurt(
                source_pid,
                Some(target_pid),
                amount,
                &channel,
                source_buff_id,
                category,
                critical,
                ignore_shield,
                reflected,
                split,
                side_effect,
                non_lethal,
            );
            serde_json::json!(lost)
        }
        DebugOpReq::CheckFaintReplacements => {
            e.check_faint_replacements();
            serde_json::Value::Null
        }
        DebugOpReq::SettleSkillAttr {
            pid,
            skill_id,
            attr,
        } => {
            let res = e.settle_skill_attr(pid, skill_id, &attr);
            serde_json::to_value(SettleAttrResp {
                value: res.value,
                base: res.base,
                has_pending_lazy: res.has_pending_lazy,
                modifiers: res.modifiers,
            })
            .unwrap_or(serde_json::Value::Null)
        }
        DebugOpReq::InspectSkillAttrs { pid, skill_id } => {
            serde_json::to_value(e.inspect_skill_attrs(pid, skill_id))
                .unwrap_or(serde_json::Value::Null)
        }
        DebugOpReq::InspectPetAttrs { pid } => {
            serde_json::to_value(e.inspect_pet_attrs(pid)).unwrap_or(serde_json::Value::Null)
        }
        DebugOpReq::ClearTurnLazy => {
            e.clear_turn_lazy();
            serde_json::Value::Null
        }
        DebugOpReq::InvalidateCache => {
            e.invalidate_attr_cache();
            serde_json::Value::Null
        }
        DebugOpReq::GetStatus => {
            serde_json::to_value(EngineStatus::from_engine(e)).unwrap_or(serde_json::Value::Null)
        }
    };
    ApiResp::ok(val)
}
