use crate::ast::Program;
use crate::config::{parse_entity_id, RawDemoData, RawEffectDef, RawEntityObj, RawParamDef, SourceKind};
use crate::parser::parse_program;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct HookArgs {
    pub target: String,
    pub attr: String,
    pub phase: String,
    pub direction: String,
    pub channel: String,
    pub stage: String,
    pub op: String,
    pub when: String,
    pub reason: String,
}

impl HookArgs {
    fn from_raw(hook: &str, raw: Option<&HashMap<String, serde_json::Value>>) -> Self {
        let get = |k: &str, default: &str| -> String {
            raw.and_then(|m| m.get(k))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(default)
                .to_string()
        };

        let default_phase = match hook {
            "onPetAttr" | "onSkillAttr" | "onItemAttr" => "modify",
            "onStateChange" => "before",
            "onBuffChange" => "after",
            _ => "",
        };
        let default_attr = if hook == "onBuffChange" { "none" } else { "" };
        let default_reason = match hook {
            "onBuffChange" | "onPetChange" => "any",
            _ => "",
        };

        Self {
            target: get("target", ""),
            attr: get("attr", default_attr),
            phase: get("phase", default_phase),
            direction: get("direction", if hook == "onDamageAttr" { "dealt" } else { "" }),
            channel: get("channel", if hook == "onDamageAttr" { "any" } else { "" }),
            stage: get("stage", if hook == "onDamageAttr" { "calculate" } else { "" }),
            op: get("op", ""),
            when: get("when", ""),
            reason: get("reason", default_reason),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateScope {
    Round,
    Turn,
    Move,
}

#[derive(Debug, Clone)]
pub struct CompiledGate {
    pub id: String,
    pub source_kind: SourceKind,
    pub source_id: i32,
    pub source_name: String,
    pub effect_key: String,
    pub effect_name: String,
    pub scope: GateScope,
    pub lazy_program: Program,
    pub preview_program: Option<Program>,
}

#[derive(Debug, Clone)]
pub struct GateGuard {
    pub gate_id: String,
    pub expect_ok: bool,
}

#[derive(Debug, Clone)]
pub struct CompiledBlock {
    pub id: String,
    pub source_kind: SourceKind,
    pub source_id: i32,
    pub source_name: String,
    pub hook: String,
    pub args: HookArgs,
    pub program: Program,
    pub gate_guard: Option<GateGuard>,
}

#[derive(Debug, Clone)]
pub struct CompiledSource {
    pub kind: SourceKind,
    pub id: i32,
    pub name: String,
    pub blocks: Vec<Arc<CompiledBlock>>,
}

#[derive(Debug, Clone)]
pub struct CompiledExtFn {
    pub key: String,
    pub params: Vec<String>,
    pub program: Program,
}

#[derive(Debug)]
pub struct CompiledWorkspace {
    pub extended_functions: HashMap<String, Arc<CompiledExtFn>>,
    pub gates: HashMap<String, Arc<CompiledGate>>,
    pub skills: HashMap<i32, Arc<CompiledSource>>,
    pub buffs: HashMap<i32, Arc<CompiledSource>>,
    pub emblems: HashMap<i32, Arc<CompiledSource>>,
    pub features: HashMap<i32, Arc<CompiledSource>>,
    pub transforms: HashMap<i32, Arc<CompiledSource>>,
    pub items: HashMap<i32, Arc<CompiledSource>>,
    pub weathers: HashMap<i32, Arc<CompiledSource>>,
    pub systems: HashMap<i32, Arc<CompiledSource>>,
    pub sorted_system_ids: Vec<i32>,
    pub total_blocks: usize,
}

fn json_val_to_str(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn is_template_key_start(c: char) -> bool {
    c.is_alphabetic() || c == '_'
}

fn is_template_key_continue(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Replace `{{ KEY }}` and `$KEY` template placeholders matching `compiler.js::renderCodeTemplate`.
pub fn render_code_template(
    code: &str,
    params: &[RawParamDef],
    args: Option<&HashMap<String, serde_json::Value>>,
) -> String {
    let lookup = |key: &str| -> String {
        if let Some(m) = args {
            if let Some(v) = m.get(key) {
                let s = json_val_to_str(v);
                if !s.is_empty() {
                    if s == "$gateValue" {
                        return "gateValue".to_string();
                    }
                    return s;
                }
            }
        }
        if let Some(def) = params.iter().find(|p| p.key == key) {
            if let Some(dv) = &def.default_value {
                let s = json_val_to_str(dv);
                if !s.is_empty() {
                    if s == "$gateValue" {
                        return "gateValue".to_string();
                    }
                    return s;
                }
            }
        }
        "0".to_string()
    };

    // Pass 1: `{{ key }}`
    let chars: Vec<char> = code.chars().collect();
    let n = chars.len();
    let mut pass1 = String::with_capacity(code.len());
    let mut i = 0;
    while i < n {
        if i + 1 < n && chars[i] == '{' && chars[i + 1] == '{' {
            let mut j = i + 2;
            while j < n && chars[j].is_whitespace() {
                j += 1;
            }
            let k_start = j;
            if j < n && is_template_key_start(chars[j]) {
                j += 1;
                while j < n && is_template_key_continue(chars[j]) {
                    j += 1;
                }
                let key: String = chars[k_start..j].iter().collect();
                while j < n && chars[j].is_whitespace() {
                    j += 1;
                }
                if j + 1 < n && chars[j] == '}' && chars[j + 1] == '}' {
                    pass1.push_str(&lookup(&key));
                    i = j + 2;
                    continue;
                }
            }
        }
        pass1.push(chars[i]);
        i += 1;
    }

    // Pass 2: `$key`
    let chars2: Vec<char> = pass1.chars().collect();
    let n2 = chars2.len();
    let mut out = String::with_capacity(pass1.len());
    let mut k = 0;
    while k < n2 {
        if chars2[k] == '$' && k + 1 < n2 && is_template_key_start(chars2[k + 1]) {
            let mut j = k + 1;
            while j < n2 && is_template_key_continue(chars2[j]) {
                j += 1;
            }
            let key: String = chars2[k + 1..j].iter().collect();
            out.push_str(&lookup(&key));
            k = j;
            continue;
        }
        out.push(chars2[k]);
        k += 1;
    }
    out
}

/// Replace `$param` -> `param` in extended function bodies when `param` is declared in `params`.
fn strip_ext_fn_param_dollars(code: &str, param_set: &HashSet<&str>) -> String {
    let chars: Vec<char> = code.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(code.len());
    let mut i = 0;
    while i < n {
        if chars[i] == '$' && i + 1 < n && (chars[i + 1].is_ascii_alphabetic() || chars[i + 1] == '_')
        {
            let mut j = i + 1;
            while j < n && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                j += 1;
            }
            let key: String = chars[i + 1..j].iter().collect();
            if param_set.contains(key.as_str()) {
                out.push_str(&key);
            } else {
                out.push('$');
                out.push_str(&key);
            }
            i = j;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

impl CompiledWorkspace {
    pub fn compile(demo: &RawDemoData) -> Result<Self, String> {
        let mut extended_functions = HashMap::new();
        for fn_def in &demo.extended_functions {
            let params: Vec<String> = fn_def.params.iter().map(|p| p.key.clone()).collect();
            let param_set: HashSet<&str> = params.iter().map(|s| s.as_str()).collect();
            let body = strip_ext_fn_param_dollars(&fn_def.implementation, &param_set);
            let program = parse_program(&body).map_err(|e| {
                format!(
                    "Parse error in extendedFunction '{}': {}\nCode:\n{}",
                    fn_def.key, e, body
                )
            })?;
            extended_functions.insert(
                fn_def.key.clone(),
                Arc::new(CompiledExtFn {
                    key: fn_def.key.clone(),
                    params,
                    program,
                }),
            );
        }

        let mut effect_catalog: HashMap<&str, &RawEffectDef> = HashMap::new();
        for col in [
            &demo.skill_effects,
            &demo.buff_effects,
            &demo.emblem_effects,
            &demo.feature_effects,
            &demo.transform_effects,
            &demo.weather_effects,
            &demo.item_effects,
        ] {
            for eff in col {
                effect_catalog.insert(eff.key.as_str(), eff);
            }
        }

        let mut total_blocks = 0usize;
        let mut gates: HashMap<String, Arc<CompiledGate>> = HashMap::new();
        let mut compile_collection = |kind: SourceKind,
                                      objs: &[RawEntityObj]|
         -> Result<HashMap<i32, Arc<CompiledSource>>, String> {
            let mut map = HashMap::new();
            for obj in objs {
                let source_id = parse_entity_id(&obj.key);
                let source_name = if obj.name.is_empty() {
                    obj.key.clone()
                } else {
                    obj.name.clone()
                };
                let mut blocks = Vec::new();
                let mut block_idx = 0usize;
                let mut gate_idx = 0usize;

                for item in &obj.effects {
                    if let Some(eff_key) = &item.effect {
                        if let Some(eff) = effect_catalog.get(eff_key.as_str()) {
                            if eff.role.as_deref() == Some("gate") {
                                if item.then.is_empty() && item.else_branch.is_empty() {
                                    continue;
                                }
                                let Some(raw_gate) = &eff.gate else {
                                    return Err(format!(
                                        "Gate effect '{}' on {} is missing gate definition",
                                        eff.key, obj.key
                                    ));
                                };
                                let gate_id = format!("{}#gate{}", obj.key, gate_idx);
                                gate_idx += 1;

                                let lazy_rendered = render_code_template(
                                    &raw_gate.lazy,
                                    &eff.params,
                                    item.args.as_ref(),
                                );
                                let lazy_program = parse_program(&lazy_rendered).map_err(|e| {
                                    format!(
                                        "Parse error in {} (gate '{}' lazy): {}\nCode:\n{}",
                                        obj.key, eff.key, e, lazy_rendered
                                    )
                                })?;
                                let preview_program = if raw_gate.preview.trim().is_empty() {
                                    None
                                } else {
                                    let prev_rendered = render_code_template(
                                        &raw_gate.preview,
                                        &eff.params,
                                        item.args.as_ref(),
                                    );
                                    Some(parse_program(&prev_rendered).map_err(|e| {
                                        format!(
                                            "Parse error in {} (gate '{}' preview): {}\nCode:\n{}",
                                            obj.key, eff.key, e, prev_rendered
                                        )
                                    })?)
                                };

                                let mut inferred_scope = GateScope::Move;
                                for (branch_items, expect_ok) in [
                                    (&item.then, true),
                                    (&item.else_branch, false),
                                ] {
                                    for child in branch_items {
                                        let Some(child_key) = &child.effect else {
                                            continue;
                                        };
                                        let Some(child_eff) = effect_catalog.get(child_key.as_str()) else {
                                            continue;
                                        };
                                        for b in &child_eff.blocks {
                                            let hook = match b.hook.as_deref().or(b.hook_code.as_deref()) {
                                                Some(h) if !h.is_empty() => h,
                                                _ => continue,
                                            };
                                            let raw_args = b.args.as_ref().or(b.hook_args.as_ref());
                                            let args = HookArgs::from_raw(hook, raw_args);
                                            if hook == "onSkillAttr"
                                                && matches!(
                                                    args.attr.as_str(),
                                                    "priority" | "enable" | "anger"
                                                )
                                            {
                                                inferred_scope = GateScope::Round;
                                            } else if inferred_scope == GateScope::Move
                                                && ((hook == "onSkillAttr"
                                                    && args.attr == "moveCount")
                                                    || matches!(hook, "onTurnStart" | "onTurnEnd"))
                                            {
                                                inferred_scope = GateScope::Turn;
                                            }
                                            let rendered = render_code_template(
                                                &b.code,
                                                &child_eff.params,
                                                child.args.as_ref(),
                                            );
                                            let program = parse_program(&rendered).map_err(|e| {
                                                format!(
                                                    "Parse error in {} (gate '{}' child '{}'): {}\nCode:\n{}",
                                                    obj.key, eff.key, child_eff.key, e, rendered
                                                )
                                            })?;
                                            blocks.push(Arc::new(CompiledBlock {
                                                id: format!("{}#{}", obj.key, block_idx),
                                                source_kind: kind,
                                                source_id,
                                                source_name: source_name.clone(),
                                                hook: hook.to_string(),
                                                args,
                                                program,
                                                gate_guard: Some(GateGuard {
                                                    gate_id: gate_id.clone(),
                                                    expect_ok,
                                                }),
                                            }));
                                            block_idx += 1;
                                        }
                                    }
                                }

                                gates.insert(
                                    gate_id.clone(),
                                    Arc::new(CompiledGate {
                                        id: gate_id,
                                        source_kind: kind,
                                        source_id,
                                        source_name: source_name.clone(),
                                        effect_key: eff.key.clone(),
                                        effect_name: if eff.name.is_empty() {
                                            eff.key.clone()
                                        } else {
                                            eff.name.clone()
                                        },
                                        scope: inferred_scope,
                                        lazy_program,
                                        preview_program,
                                    }),
                                );
                                continue;
                            }
                            for b in &eff.blocks {
                                let hook = match b.hook.as_deref().or(b.hook_code.as_deref()) {
                                    Some(h) if !h.is_empty() => h,
                                    _ => continue,
                                };
                                let raw_args = b.args.as_ref().or(b.hook_args.as_ref());
                                let args = HookArgs::from_raw(hook, raw_args);
                                let rendered =
                                    render_code_template(&b.code, &eff.params, item.args.as_ref());
                                let program = parse_program(&rendered).map_err(|e| {
                                    format!(
                                        "Parse error in {} (effect '{}'): {}\nCode:\n{}",
                                        obj.key, eff.key, e, rendered
                                    )
                                })?;
                                blocks.push(Arc::new(CompiledBlock {
                                    id: format!("{}#{}", obj.key, block_idx),
                                    source_kind: kind,
                                    source_id,
                                    source_name: source_name.clone(),
                                    hook: hook.to_string(),
                                    args,
                                    program,
                                    gate_guard: None,
                                }));
                                block_idx += 1;
                            }
                        }
                    } else if let Some(hook) = item.hook.as_deref().or(item.hook_code.as_deref()) {
                        if hook.is_empty() {
                            continue;
                        }
                        let raw_args = item.args.as_ref().or(item.hook_args.as_ref());
                        let args = HookArgs::from_raw(hook, raw_args);
                        let code = item.code.as_deref().unwrap_or("");
                        let program = parse_program(code).map_err(|e| {
                            format!(
                                "Parse error in {} (custom block): {}\nCode:\n{}",
                                obj.key, e, code
                            )
                        })?;
                        blocks.push(Arc::new(CompiledBlock {
                            id: format!("{}#{}", obj.key, block_idx),
                            source_kind: kind,
                            source_id,
                            source_name: source_name.clone(),
                            hook: hook.to_string(),
                            args,
                            program,
                            gate_guard: None,
                        }));
                        block_idx += 1;
                    }
                }

                total_blocks += blocks.len();
                map.insert(
                    source_id,
                    Arc::new(CompiledSource {
                        kind,
                        id: source_id,
                        name: source_name,
                        blocks,
                    }),
                );
            }
            Ok(map)
        };

        let skills = compile_collection(SourceKind::Skill, &demo.skills)?;
        let buffs = compile_collection(SourceKind::Buff, &demo.buffs)?;
        let emblems = compile_collection(SourceKind::Emblem, &demo.emblems)?;
        let features = compile_collection(SourceKind::Feature, &demo.features)?;
        let transforms = compile_collection(SourceKind::Transform, &demo.transforms)?;
        let items = compile_collection(SourceKind::Item, &demo.items)?;
        let weathers = compile_collection(SourceKind::Weather, &demo.weathers)?;
        let systems = compile_collection(SourceKind::System, &demo.system_effects)?;
        let mut sorted_system_ids: Vec<i32> = systems.keys().copied().collect();
        sorted_system_ids.sort_unstable();

        Ok(Self {
            extended_functions,
            gates,
            skills,
            buffs,
            emblems,
            features,
            transforms,
            items,
            weathers,
            systems,
            sorted_system_ids,
            total_blocks,
        })
    }

    pub fn get_source(&self, kind: SourceKind, id: i32) -> Option<&Arc<CompiledSource>> {
        match kind {
            SourceKind::Skill => self.skills.get(&id),
            SourceKind::Buff => self.buffs.get(&id),
            SourceKind::Emblem => self.emblems.get(&id),
            SourceKind::Feature => self.features.get(&id),
            SourceKind::Transform => self.transforms.get(&id),
            SourceKind::Item => self.items.get(&id),
            SourceKind::Weather => self.weathers.get(&id),
            SourceKind::System => self.systems.get(&id),
        }
    }
}
