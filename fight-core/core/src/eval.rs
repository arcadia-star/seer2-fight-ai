use crate::ast::{ArrowBody, AssignOp, BinOp, CallArg, Expr, Stmt, UnaryOp};
use crate::config::SourceKind;
use crate::engine::BattleEngine;
use crate::model::{
    AttachBuffOpts, AttrOp, AttrReg, BlockEnv, ClosureData, ConsumeBuffOpts, TransformOpts, Value,
};
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Debug)]
pub enum ControlFlow {
    None,
    Return(Value),
    Break,
    Continue,
}

pub struct EvalFrame<'a> {
    pub block_env: Arc<BlockEnv>,
    pub scopes: Vec<HashMap<String, Value>>,
    pub attr_sink: Option<&'a mut Vec<AttrReg>>,
}

impl<'a> EvalFrame<'a> {
    pub fn new(block_env: Arc<BlockEnv>, attr_sink: Option<&'a mut Vec<AttrReg>>) -> Self {
        Self {
            block_env,
            scopes: vec![HashMap::new()],
            attr_sink,
        }
    }

    pub fn from_closure(
        closure: &ClosureData,
        arg_vals: Vec<Value>,
        attr_sink: Option<&'a mut Vec<AttrReg>>,
    ) -> Self {
        let mut scopes = closure.captured_scopes.clone();
        let mut local = HashMap::new();
        for (i, p) in closure.params.iter().enumerate() {
            local.insert(p.clone(), arg_vals.get(i).cloned().unwrap_or(Value::Null));
        }
        scopes.push(local);
        Self {
            block_env: Arc::clone(&closure.block_env),
            scopes,
            attr_sink,
        }
    }

    fn push_scope(&mut self) {
        self.scopes.push(HashMap::new());
    }

    fn pop_scope(&mut self) {
        self.scopes.pop();
    }

    fn declare(&mut self, name: String, val: Value) {
        if let Some(top) = self.scopes.last_mut() {
            top.insert(name, val);
        }
    }

    fn lookup_local(&self, name: &str) -> Option<Value> {
        for scope in self.scopes.iter().rev() {
            if let Some(v) = scope.get(name) {
                return Some(v.clone());
            }
        }
        None
    }

    fn assign_local(&mut self, name: &str, val: Value) -> bool {
        for scope in self.scopes.iter_mut().rev() {
            if scope.contains_key(name) {
                scope.insert(name.to_string(), val);
                return true;
            }
        }
        false
    }
}

pub fn eval_program(
    engine: &mut BattleEngine,
    stmts: &[Stmt],
    frame: &mut EvalFrame<'_>,
) -> Value {
    match eval_stmts(engine, stmts, frame) {
        ControlFlow::Return(v) => v,
        _ => Value::Null,
    }
}

pub fn eval_closure(
    engine: &mut BattleEngine,
    closure: &ClosureData,
    args: Vec<Value>,
) -> Value {
    let mut frame = EvalFrame::from_closure(closure, args, None);
    match closure.body.as_ref() {
        ArrowBody::Expr(expr) => eval_expr(engine, expr, &mut frame),
        ArrowBody::Block(stmts) => eval_program(engine, stmts, &mut frame),
    }
}

fn eval_stmts(
    engine: &mut BattleEngine,
    stmts: &[Stmt],
    frame: &mut EvalFrame<'_>,
) -> ControlFlow {
    for stmt in stmts {
        if engine.read_only_aborted {
            return ControlFlow::Return(Value::Null);
        }
        let cf = eval_stmt(engine, stmt, frame);
        if engine.read_only_aborted {
            return ControlFlow::Return(Value::Null);
        }
        if !matches!(cf, ControlFlow::None) {
            return cf;
        }
    }
    ControlFlow::None
}

fn eval_stmt(engine: &mut BattleEngine, stmt: &Stmt, frame: &mut EvalFrame<'_>) -> ControlFlow {
    if engine.read_only_aborted {
        return ControlFlow::Return(Value::Null);
    }
    match stmt {
        Stmt::VarDecl { name, init } => {
            let val = eval_expr(engine, init, frame);
            frame.declare(name.clone(), val);
            ControlFlow::None
        }
        Stmt::Block(stmts) => {
            frame.push_scope();
            let cf = eval_stmts(engine, stmts, frame);
            frame.pop_scope();
            cf
        }
        Stmt::If {
            cond,
            then_branch,
            else_branch,
        } => {
            let c = eval_expr(engine, cond, frame);
            if engine.read_only_aborted {
                return ControlFlow::Return(Value::Null);
            }
            if c.is_truthy() {
                eval_stmt(engine, then_branch, frame)
            } else if let Some(eb) = else_branch {
                eval_stmt(engine, eb, frame)
            } else {
                ControlFlow::None
            }
        }
        Stmt::ForOf { var, iter, body } => {
            let iter_val = eval_expr(engine, iter, frame);
            if engine.read_only_aborted {
                return ControlFlow::Return(Value::Null);
            }
            let items = match iter_val {
                Value::Arr(v) => v,
                _ => vec![],
            };
            for item in items {
                if engine.read_only_aborted {
                    return ControlFlow::Return(Value::Null);
                }
                frame.push_scope();
                frame.declare(var.clone(), item);
                let cf = eval_stmt(engine, body, frame);
                frame.pop_scope();
                match cf {
                    ControlFlow::None | ControlFlow::Continue => {}
                    ControlFlow::Break => break,
                    ControlFlow::Return(v) => return ControlFlow::Return(v),
                }
            }
            ControlFlow::None
        }
        Stmt::ForLoop {
            init,
            cond,
            step,
            body,
        } => {
            frame.push_scope();
            if let Some(init_stmt) = init {
                let cf = eval_stmt(engine, init_stmt, frame);
                if !matches!(cf, ControlFlow::None) {
                    frame.pop_scope();
                    return cf;
                }
            }
            let mut guard = 0usize;
            while guard < 10_000 {
                if engine.read_only_aborted {
                    frame.pop_scope();
                    return ControlFlow::Return(Value::Null);
                }
                guard += 1;
                if let Some(c_expr) = cond {
                    if !eval_expr(engine, c_expr, frame).is_truthy() {
                        break;
                    }
                    if engine.read_only_aborted {
                        frame.pop_scope();
                        return ControlFlow::Return(Value::Null);
                    }
                }
                let cf = eval_stmt(engine, body, frame);
                match cf {
                    ControlFlow::None | ControlFlow::Continue => {}
                    ControlFlow::Break => break,
                    ControlFlow::Return(v) => {
                        frame.pop_scope();
                        return ControlFlow::Return(v);
                    }
                }
                if let Some(s_expr) = step {
                    eval_expr(engine, s_expr, frame);
                }
            }
            frame.pop_scope();
            ControlFlow::None
        }
        Stmt::Return(expr) => {
            let v = expr
                .as_ref()
                .map(|e| eval_expr(engine, e, frame))
                .unwrap_or(Value::Null);
            ControlFlow::Return(v)
        }
        Stmt::Break => ControlFlow::Break,
        Stmt::Continue => ControlFlow::Continue,
        Stmt::ExprStmt(expr) => {
            eval_expr(engine, expr, frame);
            ControlFlow::None
        }
    }
}

fn eval_ident(name: &str, frame: &EvalFrame<'_>) -> Value {
    if let Some(v) = frame.lookup_local(name) {
        return v;
    }
    let env = &frame.block_env;
    match name {
        "self" => env.self_pid.map(Value::PetRef).unwrap_or(Value::Null),
        "oppo" => env.oppo_pid.map(Value::PetRef).unwrap_or(Value::Null),
        "arena" => Value::Arena,
        "config" => Value::Config,
        "gateValue" => Value::Num(env.gate_value.unwrap_or(0.0)),
        "skill" => {
            if let Some(sid) = env.skill_id {
                let pid = env.owner_pid.or(env.self_pid).unwrap_or(0);
                Value::SkillCtx { pid, skill_id: sid }
            } else {
                Value::Null
            }
        }
        "buff" => {
            if let Some(b) = &env.buff_ctx {
                Value::BuffCtx(b.clone())
            } else {
                Value::Str("buff".to_string())
            }
        }
        "eventSkill" => env
            .event_skill
            .clone()
            .map(Value::EventSkill)
            .unwrap_or(Value::Null),
        "eventBuff" => env
            .event_buff
            .clone()
            .map(Value::EventBuff)
            .unwrap_or(Value::Null),
        "eventDamage" => env
            .event_damage
            .clone()
            .map(Value::EventDamage)
            .unwrap_or(Value::Null),
        "eventStateChange" => env
            .event_state_change
            .clone()
            .map(Value::EventStateChange)
            .unwrap_or(Value::Null),
        "eventPetChange" => env
            .event_pet_change
            .clone()
            .map(Value::EventPetChange)
            .unwrap_or(Value::Null),
        "eventItem" => env
            .event_item
            .clone()
            .map(Value::EventItem)
            .unwrap_or(Value::Null),
        "eventTarget" => env.event_target_pid.map(Value::PetRef).unwrap_or(Value::Null),
        "currentAction" => Value::CurrentAction,
        "actionEvent" => {
            if env.has_action_event {
                Value::ActionEvent
            } else {
                Value::Null
            }
        }
        // AttrOp / BuffMergeOp enum identifiers
        "add" | "sub" | "set" | "mul" | "nlt" | "ngt" | "final" | "addPct" | "subPct" => {
            Value::Str(name.to_string())
        }
        // DamageChannel enum identifiers
        "attack" | "fixed" | "percent" | "pure" | "recoil" | "reflect" | "any" => {
            Value::Str(name.to_string())
        }
        // StateAttr enum identifiers (for pet.changeState)
        "hp" | "anger" | "mhp" | "alive" | "atk" | "def" | "spk" | "spf" | "spd" | "hit"
        | "eva" => Value::Str(name.to_string()),
        _ => Value::Null,
    }
}

pub fn eval_expr(engine: &mut BattleEngine, expr: &Expr, frame: &mut EvalFrame<'_>) -> Value {
    if engine.read_only_aborted {
        return Value::Null;
    }
    match expr {
        Expr::Num(n) => Value::Num(*n),
        Expr::Bool(b) => Value::Bool(*b),
        Expr::Str(s) => Value::Str(s.clone()),
        Expr::Null => Value::Null,
        Expr::Ident(name) => eval_ident(name, frame),
        Expr::Unary { op, expr } => {
            let v = eval_expr(engine, expr, frame);
            match op {
                UnaryOp::Not => Value::Bool(!v.is_truthy()),
                UnaryOp::Neg => Value::Num(-v.as_f64()),
                UnaryOp::Pos => Value::Num(v.as_f64()),
            }
        }
        Expr::Binary { op, left, right } => match op {
            BinOp::Or => {
                let l = eval_expr(engine, left, frame);
                if engine.read_only_aborted || l.is_truthy() {
                    l
                } else {
                    eval_expr(engine, right, frame)
                }
            }
            BinOp::And => {
                let l = eval_expr(engine, left, frame);
                if engine.read_only_aborted || !l.is_truthy() {
                    l
                } else {
                    eval_expr(engine, right, frame)
                }
            }
            _ => {
                let l = eval_expr(engine, left, frame);
                if engine.read_only_aborted {
                    return Value::Null;
                }
                let r = eval_expr(engine, right, frame);
                if engine.read_only_aborted {
                    return Value::Null;
                }
                match op {
                    BinOp::Eq => Value::Bool(l.eq_val(&r)),
                    BinOp::Ne => Value::Bool(!l.eq_val(&r)),
                    BinOp::Lt => Value::Bool(l.as_f64() < r.as_f64()),
                    BinOp::Le => Value::Bool(l.as_f64() <= r.as_f64()),
                    BinOp::Gt => Value::Bool(l.as_f64() > r.as_f64()),
                    BinOp::Ge => Value::Bool(l.as_f64() >= r.as_f64()),
                    BinOp::Add => match (&l, &r) {
                        (Value::Str(a), Value::Str(b)) => Value::Str(format!("{}{}", a, b)),
                        _ => Value::Num(l.as_f64() + r.as_f64()),
                    },
                    BinOp::Sub => Value::Num(l.as_f64() - r.as_f64()),
                    BinOp::Mul => Value::Num(l.as_f64() * r.as_f64()),
                    BinOp::Div => {
                        let denom = r.as_f64();
                        if denom == 0.0 {
                            Value::Num(0.0)
                        } else {
                            Value::Num(l.as_f64() / denom)
                        }
                    }
                    BinOp::Mod => {
                        let denom = r.as_f64();
                        if denom == 0.0 {
                            Value::Num(0.0)
                        } else {
                            Value::Num(l.as_f64() % denom)
                        }
                    }
                    BinOp::Or | BinOp::And => unreachable!(),
                }
            }
        },
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            let c = eval_expr(engine, cond, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            if c.is_truthy() {
                eval_expr(engine, then_expr, frame)
            } else {
                eval_expr(engine, else_expr, frame)
            }
        }
        Expr::Object(fields) => {
            let mut map = HashMap::new();
            for (k, e) in fields {
                let v = eval_expr(engine, e, frame);
                if engine.read_only_aborted {
                    return Value::Null;
                }
                map.insert(k.clone(), v);
            }
            Value::Obj(map)
        }
        Expr::Arrow { params, body } => Value::Closure(ClosureData {
            params: params.clone(),
            body: Arc::clone(body),
            captured_scopes: frame.scopes.clone(),
            block_env: Arc::clone(&frame.block_env),
        }),
        Expr::Member { object, prop } => {
            let obj = eval_expr(engine, object, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            get_member(engine, &obj, prop)
        }
        Expr::Index { object, index } => {
            let obj = eval_expr(engine, object, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            let idx = eval_expr(engine, index, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            match obj {
                Value::Arr(arr) => {
                    let i = idx.as_i32();
                    if i >= 0 && (i as usize) < arr.len() {
                        arr[i as usize].clone()
                    } else {
                        Value::Null
                    }
                }
                Value::Obj(map) => {
                    let key = match idx {
                        Value::Str(s) => s,
                        other => other.as_i32().to_string(),
                    };
                    map.get(&key).cloned().unwrap_or(Value::Null)
                }
                _ => Value::Null,
            }
        }
        Expr::Assign { target, op, value } => eval_assign(engine, target, *op, value, frame),
        Expr::Call { callee, args } => eval_call(engine, callee, args, frame),
    }
}

fn pet_state_field_to_attr(field: &str) -> Option<&'static str> {
    match field {
        "hp" => Some("hp"),
        "mhp" => Some("mhp"),
        "anger" => Some("anger"),
        "alive" => Some("alive"),
        "atkStage" => Some("atk"),
        "defStage" => Some("def"),
        "spkStage" => Some("spk"),
        "spfStage" => Some("spf"),
        "spdStage" => Some("spd"),
        "accuracyStage" => Some("hit"),
        "evasionStage" => Some("eva"),
        _ => None,
    }
}

fn apply_compound_num(cur: f64, op: AssignOp, rhs: f64) -> f64 {
    match op {
        AssignOp::Assign => rhs,
        AssignOp::AddAssign => cur + rhs,
        AssignOp::SubAssign => cur - rhs,
        AssignOp::MulAssign => cur * rhs,
        AssignOp::DivAssign => {
            if rhs == 0.0 {
                0.0
            } else {
                cur / rhs
            }
        }
        AssignOp::ModAssign => {
            if rhs == 0.0 {
                0.0
            } else {
                cur % rhs
            }
        }
    }
}

fn eval_assign(
    engine: &mut BattleEngine,
    target: &Expr,
    op: AssignOp,
    value_expr: &Expr,
    frame: &mut EvalFrame<'_>,
) -> Value {
    match target {
        Expr::Ident(name) => {
            let rhs = eval_expr(engine, value_expr, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            let next = match op {
                AssignOp::Assign => rhs,
                _ => {
                    let cur = frame.lookup_local(name).unwrap_or(Value::Num(0.0)).as_f64();
                    Value::Num(apply_compound_num(cur, op, rhs.as_f64()))
                }
            };
            frame.assign_local(name, next.clone());
            next
        }
        Expr::Member { object, prop } => {
            let obj = eval_expr(engine, object, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            let rhs = eval_expr(engine, value_expr, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            match obj {
                Value::PetRef(pid) => {
                    if let Some(attr) = pet_state_field_to_attr(prop) {
                        if engine.is_read_only() {
                            engine.mark_read_only_abort();
                            return Value::Null;
                        }
                        let state_op = match op {
                            AssignOp::AddAssign => "add",
                            AssignOp::SubAssign => "sub",
                            AssignOp::Assign => "set",
                            _ => {
                                let cur = get_member(engine, &Value::PetRef(pid), prop).as_f64();
                                let nv = apply_compound_num(cur, op, rhs.as_f64());
                                engine.change_pet_state_ext(
                                    pid,
                                    attr,
                                    "set",
                                    nv,
                                    0,
                                    0,
                                    frame.block_env.self_pid,
                                );
                                return Value::Num(nv);
                            }
                        };
                        engine.change_pet_state_ext(
                            pid,
                            attr,
                            state_op,
                            rhs.as_f64(),
                            0,
                            0,
                            frame.block_env.self_pid,
                        );
                    }
                    rhs
                }
                Value::BuffViewRef { pid, buff_id } => {
                    if matches!(prop.as_str(), "count" | "round" | "point" | "value") {
                        if engine.is_read_only() {
                            engine.mark_read_only_abort();
                            return Value::Null;
                        }
                        let cur = get_member(engine, &Value::BuffViewRef { pid, buff_id }, prop)
                            .as_f64();
                        let next = apply_compound_num(cur, op, rhs.as_f64());
                        engine.set_buff_field(pid, buff_id, prop, next);
                        return Value::Num(next);
                    }
                    rhs
                }
                Value::BuffCtx(ref bctx) => {
                    if matches!(prop.as_str(), "count" | "round" | "point" | "value") {
                        if engine.is_read_only() {
                            engine.mark_read_only_abort();
                            return Value::Null;
                        }
                        let cur = get_member(engine, &obj, prop).as_f64();
                        let next = apply_compound_num(cur, op, rhs.as_f64());
                        engine.set_buff_field(bctx.owner_pid, bctx.id, prop, next);
                        return Value::Num(next);
                    }
                    rhs
                }
                Value::ItemViewRef { pid, item_id } => {
                    if prop == "count" {
                        if engine.is_read_only() {
                            engine.mark_read_only_abort();
                            return Value::Null;
                        }
                        let cur = get_member(engine, &obj, prop).as_f64();
                        let next = apply_compound_num(cur, op, rhs.as_f64());
                        engine.set_item_count(pid, item_id, next);
                        return Value::Num(next);
                    }
                    rhs
                }
                Value::SkillVarsRef { pid, skill_id } => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    let cur = engine.get_skill_var(pid, skill_id, prop) as f64;
                    let next = apply_compound_num(cur, op, rhs.as_f64());
                    engine.set_skill_var(pid, skill_id, prop, next);
                    Value::Num(next.floor())
                }
                Value::PetVarsRef { pid } => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    let cur = engine.get_pet_var(pid, prop) as f64;
                    let next = apply_compound_num(cur, op, rhs.as_f64());
                    engine.set_pet_var(pid, prop, next);
                    Value::Num(next.floor())
                }
                Value::BuffVarsInstRef { pid, inst_id } => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    let cur = engine.get_buff_inst_var(pid, inst_id, prop) as f64;
                    let next = apply_compound_num(cur, op, rhs.as_f64());
                    engine.set_buff_inst_var(pid, inst_id, prop, next);
                    Value::Num(next.floor())
                }
                Value::BuffVarsByIdRef { pid, buff_id } => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    let cur = engine.get_buff_by_id_var(pid, buff_id, prop) as f64;
                    let next = apply_compound_num(cur, op, rhs.as_f64());
                    engine.set_buff_by_id_var(pid, buff_id, prop, next);
                    Value::Num(next.floor())
                }
                Value::Arena => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    let cur = get_member(engine, &Value::Arena, prop).as_f64();
                    let next = apply_compound_num(cur, op, rhs.as_f64());
                    engine.set_arena_field(prop, next);
                    Value::Num(next.floor())
                }
                Value::CurrentTurnRecord => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    let cur = get_member(engine, &Value::CurrentTurnRecord, prop).as_f64();
                    let next = apply_compound_num(cur, op, rhs.as_f64());
                    engine.set_current_turn_record_field(prop, next);
                    Value::Num(next.floor())
                }
                Value::CurrentMoveRecord => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    let cur = get_member(engine, &Value::CurrentMoveRecord, prop).as_f64();
                    let next = apply_compound_num(cur, op, rhs.as_f64());
                    engine.set_current_move_record_field(prop, next);
                    Value::Num(next.floor())
                }
                Value::ActionEvent => {
                    if engine.is_read_only() {
                        engine.mark_read_only_abort();
                        return Value::Null;
                    }
                    match prop.as_str() {
                        "target" => {
                            if let Value::PetRef(pid) = rhs {
                                engine.set_action_event_target(pid);
                            }
                        }
                        "skillId" => {
                            let cur = get_member(engine, &Value::ActionEvent, "skillId").as_f64();
                            let next = apply_compound_num(cur, op, rhs.as_f64());
                            engine.set_action_event_skill(next.floor() as i32);
                        }
                        "blocked" => {
                            let cur = get_member(engine, &Value::ActionEvent, "blocked").as_f64();
                            let next = apply_compound_num(cur, op, rhs.as_f64());
                            engine.set_action_event_blocked(next.floor() as i32);
                        }
                        _ => {}
                    }
                    rhs
                }
                _ => rhs,
            }
        }
        _ => eval_expr(engine, value_expr, frame),
    }
}

fn get_member(engine: &mut BattleEngine, obj: &Value, prop: &str) -> Value {
    match obj {
        Value::PetRef(pid) => get_pet_member(engine, *pid, prop),
        Value::PetInitRef(pid) => {
            let Some(p) = engine.pet(*pid) else {
                return Value::Num(0.0);
            };
            match prop {
                "hp" => Value::Num(p.init.hp as f64),
                "mhp" => Value::Num(p.init.mhp as f64),
                "level" => Value::Num(p.init.level as f64),
                "height" => Value::Num(p.init.height as f64),
                "weight" => Value::Num(p.init.weight as f64),
                "character" => Value::Num(p.init.character as f64),
                "iv" => Value::PetInitIvRef(*pid),
                "ev" => Value::PetInitEvRef(*pid),
                _ => Value::Null,
            }
        }
        Value::PetInitIvRef(pid) => {
            let Some(p) = engine.pet(*pid) else {
                return Value::Num(0.0);
            };
            let v = match prop {
                "hp" => p.init.iv.hp,
                "atk" => p.init.iv.atk,
                "def" => p.init.iv.def,
                "spk" => p.init.iv.spk,
                "spf" => p.init.iv.spf,
                "spd" => p.init.iv.spd,
                _ => 0,
            };
            Value::Num(v as f64)
        }
        Value::PetInitEvRef(pid) => {
            let Some(p) = engine.pet(*pid) else {
                return Value::Num(0.0);
            };
            let v = match prop {
                "hp" => p.init.ev.hp,
                "atk" => p.init.ev.atk,
                "def" => p.init.ev.def,
                "spk" => p.init.ev.spk,
                "spf" => p.init.ev.spf,
                "spd" => p.init.ev.spd,
                _ => 0,
            };
            Value::Num(v as f64)
        }
        Value::PetEntryRef(pid) => {
            let Some(p) = engine.pet(*pid) else {
                return Value::Num(0.0);
            };
            let v = match prop {
                "hp" => p.entry.hp,
                "anger" => p.entry.anger,
                "atkStage" => p.entry.atk_stage,
                "defStage" => p.entry.def_stage,
                "spkStage" => p.entry.spk_stage,
                "spfStage" => p.entry.spf_stage,
                "spdStage" => p.entry.spd_stage,
                "accuracyStage" => p.entry.accuracy_stage,
                "evasionStage" => p.entry.evasion_stage,
                _ => return Value::Null,
            };
            Value::Num(v as f64)
        }
        Value::SkillViewRef { pid, skill_id } => {
            let cfg = engine.skill_cfg(*skill_id);
            match prop {
                "id" => Value::Num(cfg.id as f64),
                "name" => Value::Str(cfg.name),
                "tags" => Value::Arr(cfg.tags.into_iter().map(Value::Str).collect()),
                "category" | "type1" | "enable" | "power" | "anger" | "combo"
                | "guaranteedCombo" | "moveCount" | "priority" | "critical" | "criticalRate"
                | "criticalDamageRate" | "accuracy" | "accuracyRate" | "ignoreShield"
                | "selfAtkStage" | "selfSpkStage" | "oppoDefStage" | "oppoSpfStage"
                | "oppoEvasionRate" | "typeRate" | "attackMode" => {
                    let val = engine.read_or_settle_skill_attr(*pid, *skill_id, prop);
                    Value::Num(val as f64)
                }
                _ => Value::Null,
            }
        }
        Value::BuffViewRef { pid, buff_id } => {
            let cfg = engine.buff_cfg(*buff_id);
            let live = engine
                .pet(*pid)
                .and_then(|p| p.buffs.iter().find(|b| b.id == *buff_id && !b.removed));
            match prop {
                "id" => Value::Num(cfg.id as f64),
                "name" => Value::Str(cfg.name),
                "elapse" => Value::Num(live.map(|b| b.elapse).unwrap_or(cfg.elapse) as f64),
                "defaultRound" => Value::Num(cfg.default_round as f64),
                "maxCount" => Value::Num(live.map(|b| b.max_count).unwrap_or(cfg.max_count) as f64),
                "maxPoint" => Value::Num(live.map(|b| b.max_point).unwrap_or(cfg.max_point) as f64),
                "roundMerge" => Value::Str(cfg.round_merge),
                "countMerge" => Value::Str(cfg.count_merge),
                "pointMerge" => Value::Str(cfg.point_merge),
                "valueMerge" => Value::Str(cfg.value_merge),
                "polarity" => Value::Num(
                    live.map(|b| b.polarity)
                        .unwrap_or_else(|| cfg.default_polarity()) as f64,
                ),
                "dispellable" => Value::Num(
                    live.map(|b| b.dispellable)
                        .unwrap_or_else(|| cfg.default_dispellable()) as f64,
                ),
                "copyable" => Value::Num(
                    live.map(|b| b.copyable)
                        .unwrap_or_else(|| cfg.default_copyable()) as f64,
                ),
                "shield" => Value::Num(
                    live.map(|b| b.shield)
                        .unwrap_or_else(|| cfg.default_shield()) as f64,
                ),
                "round" => Value::Num(live.map(|b| b.round).unwrap_or(0) as f64),
                "count" => Value::Num(live.map(|b| b.count).unwrap_or(0) as f64),
                "point" => Value::Num(live.map(|b| b.point).unwrap_or(0) as f64),
                "value" => Value::Num(live.map(|b| b.value).unwrap_or(0) as f64),
                "vars" => Value::BuffVarsByIdRef {
                    pid: *pid,
                    buff_id: *buff_id,
                },
                _ => Value::Null,
            }
        }
        Value::ItemViewRef { pid, item_id } => {
            let found = engine
                .pet(*pid)
                .and_then(|p| p.items.iter().find(|it| it.id == *item_id));
            match prop {
                "id" => Value::Num(*item_id as f64),
                "name" => Value::Str(found.map(|i| i.name.clone()).unwrap_or_default()),
                "count" => Value::Num(found.map(|i| i.count).unwrap_or(0) as f64),
                _ => Value::Null,
            }
        }
        Value::SkillVarsRef { pid, skill_id } => {
            Value::Num(engine.get_skill_var(*pid, *skill_id, prop) as f64)
        }
        Value::PetVarsRef { pid } => Value::Num(engine.get_pet_var(*pid, prop) as f64),
        Value::BuffVarsInstRef { pid, inst_id } => {
            Value::Num(engine.get_buff_inst_var(*pid, *inst_id, prop) as f64)
        }
        Value::BuffVarsByIdRef { pid, buff_id } => {
            Value::Num(engine.get_buff_by_id_var(*pid, *buff_id, prop) as f64)
        }
        Value::BuffVarsSnapshot(map) => Value::Num(*map.get(prop).unwrap_or(&0) as f64),
        Value::SkillCtx { pid, skill_id } => {
            let cfg = engine.skill_cfg(*skill_id);
            match prop {
                "id" => Value::Num(cfg.id as f64),
                "category" => Value::Num(cfg.category as f64),
                "petType" => Value::Num(cfg.type1 as f64),
                "ultimate" => Value::Num(if cfg.category == 80 || cfg.category == 81 {
                    1.0
                } else {
                    0.0
                }),
                "tags" => Value::Arr(cfg.tags.into_iter().map(Value::Str).collect()),
                "vars" => Value::SkillVarsRef {
                    pid: *pid,
                    skill_id: *skill_id,
                },
                _ => Value::Null,
            }
        }
        Value::BuffCtx(b) => match prop {
            "id" => Value::Num(b.id as f64),
            "name" => Value::Str(b.name.clone()),
            "elapse" => Value::Num(b.elapse as f64),
            "defaultRound" => Value::Num(b.default_round as f64),
            "roundMerge" => Value::Str(b.round_merge.clone()),
            "countMerge" => Value::Str(b.count_merge.clone()),
            "pointMerge" => Value::Str(b.point_merge.clone()),
            "valueMerge" => Value::Str(b.value_merge.clone()),
            "polarity" => Value::Num(b.polarity as f64),
            "dispellable" => Value::Num(b.dispellable as f64),
            "copyable" => Value::Num(b.copyable as f64),
            "shield" => Value::Num(b.shield as f64),
            "source" => Value::PetRef(b.source_pid),
            "maxCount" => {
                if let Some(v) = b.snapshot_max_count {
                    Value::Num(v as f64)
                } else {
                    let v = engine
                        .find_buff_inst(b.owner_pid, b.instance_id)
                        .map(|inst| inst.max_count)
                        .unwrap_or(0);
                    Value::Num(v as f64)
                }
            }
            "maxPoint" => {
                if let Some(v) = b.snapshot_max_point {
                    Value::Num(v as f64)
                } else {
                    let v = engine
                        .find_buff_inst(b.owner_pid, b.instance_id)
                        .map(|inst| inst.max_point)
                        .unwrap_or(0);
                    Value::Num(v as f64)
                }
            }
            "round" => {
                if let Some(v) = b.snapshot_round {
                    Value::Num(v as f64)
                } else {
                    let v = engine
                        .find_buff_inst(b.owner_pid, b.instance_id)
                        .map(|inst| inst.round)
                        .unwrap_or(0);
                    Value::Num(v as f64)
                }
            }
            "count" => {
                if let Some(v) = b.snapshot_count {
                    Value::Num(v as f64)
                } else {
                    let v = engine
                        .find_buff_inst(b.owner_pid, b.instance_id)
                        .map(|inst| inst.count)
                        .unwrap_or(0);
                    Value::Num(v as f64)
                }
            }
            "point" => {
                if let Some(v) = b.snapshot_point {
                    Value::Num(v as f64)
                } else {
                    let v = engine
                        .find_buff_inst(b.owner_pid, b.instance_id)
                        .map(|inst| inst.point)
                        .unwrap_or(0);
                    Value::Num(v as f64)
                }
            }
            "value" => {
                if let Some(v) = b.snapshot_value {
                    Value::Num(v as f64)
                } else {
                    let v = engine
                        .find_buff_inst(b.owner_pid, b.instance_id)
                        .map(|inst| inst.value)
                        .unwrap_or(0);
                    Value::Num(v as f64)
                }
            }
            "vars" => {
                if let Some(snap_vars) = &b.snapshot_vars {
                    Value::BuffVarsSnapshot(snap_vars.clone())
                } else {
                    Value::BuffVarsInstRef {
                        pid: b.owner_pid,
                        inst_id: b.instance_id,
                    }
                }
            }
            _ => Value::Null,
        },
        Value::EventSkill(es) => match prop {
            "id" => Value::Num(es.id as f64),
            "category" => Value::Num(es.category as f64),
            "petType" => Value::Num(es.pet_type as f64),
            "ultimate" => Value::Num(es.ultimate as f64),
            "tags" => {
                let tags = engine.skill_cfg(es.id).tags;
                Value::Arr(tags.into_iter().map(Value::Str).collect())
            }
            _ => Value::Null,
        },
        Value::EventBuff(eb) => match prop {
            "id" => Value::Num(eb.id as f64),
            "targetPid" => Value::Num(eb.target_pid as f64),
            "sourcePid" => Value::Num(eb.source_pid as f64),
            "beforeRound" => Value::Num(eb.before_round as f64),
            "beforeCount" => Value::Num(eb.before_count as f64),
            "beforePoint" => Value::Num(eb.before_point as f64),
            "beforeValue" => Value::Num(eb.before_value as f64),
            "round" => Value::Num(eb.round as f64),
            "count" => Value::Num(eb.count as f64),
            "point" => Value::Num(eb.point as f64),
            "value" => Value::Num(eb.value as f64),
            "maxCount" => Value::Num(eb.max_count as f64),
            "maxPoint" => Value::Num(eb.max_point as f64),
            "reason" => Value::Str(eb.reason.clone()),
            "abnormal" => Value::Num(eb.abnormal as f64),
            "negative" => Value::Num(eb.negative as f64),
            "sideEffect" => Value::Num(eb.side_effect as f64),
            "elapse" => Value::Num(eb.elapse as f64),
            "polarity" => Value::Num(eb.polarity as f64),
            "dispellable" => Value::Num(eb.dispellable as f64),
            "copyable" => Value::Num(eb.copyable as f64),
            "shield" => Value::Num(eb.shield as f64),
            _ => Value::Null,
        },
        Value::EventDamage(ed) => match prop {
            "sourcePid" => Value::Num(ed.source_pid as f64),
            "targetPid" => Value::Num(ed.target_pid as f64),
            "sourceBuffId" => {
                if ed.source_buff_id > 0 {
                    Value::Num(ed.source_buff_id as f64)
                } else {
                    Value::Null
                }
            }
            "channel" => Value::Str(ed.channel.clone()),
            "category" => Value::Num(ed.category as f64),
            "petTypes" => Value::Arr(ed.pet_types.iter().map(|t| Value::Num(*t as f64)).collect()),
            "critical" => Value::Num(ed.critical as f64),
            "ignoreShield" => Value::Num(ed.ignore_shield as f64),
            "piercedShield" => Value::Num(ed.pierced_shield as f64),
            "typeRate" => Value::Num(ed.type_rate as f64),
            "shieldBlocked" => Value::Num(ed.shield_blocked as f64),
            "reflected" => Value::Num(ed.reflected as f64),
            "split" => Value::Num(ed.split as f64),
            "sideEffect" => Value::Num(ed.side_effect as f64),
            "nonLethal" => Value::Num(ed.non_lethal as f64),
            "baseDamage" => Value::Num(ed.base_damage as f64),
            "rawDamage" => Value::Num(ed.raw_damage as f64),
            "damage" => Value::Num(ed.damage as f64),
            "actualDamage" => Value::Num(ed.actual_damage as f64),
            _ => Value::Null,
        },
        Value::EventStateChange(sc) => match prop {
            "attr" => Value::Str(sc.attr.clone()),
            "before" => Value::Num(sc.before as f64),
            "sourcePid" => Value::Num(sc.source_pid as f64),
            "amount" => Value::Num(sc.amount as f64),
            "sideEffect" => Value::Num(sc.side_effect as f64),
            "transferred" => Value::Num(sc.transferred as f64),
            _ => Value::Null,
        },
        Value::EventPetChange(pc) => match prop {
            "prev" => pc.prev_pid.map(Value::PetRef).unwrap_or(Value::Null),
            "next" => pc.next_pid.map(Value::PetRef).unwrap_or(Value::Null),
            "reason" => Value::Str(pc.reason.clone()),
            _ => Value::Null,
        },
        Value::EventItem(ei) => match prop {
            "id" => Value::Num(ei.id as f64),
            "category" => Value::Num(ei.category as f64),
            "targetPid" => Value::Num(ei.target_pid as f64),
            "target" => {
                if ei.target_pid > 0 {
                    Value::PetRef(ei.target_pid)
                } else {
                    Value::Null
                }
            }
            _ => Value::Null,
        },
        Value::CurrentAction => match &engine.current_action {
            Some(ac) => match prop {
                "user" => Value::PetRef(ac.user_pid),
                "id" => Value::Num(ac.id as f64),
                "category" => Value::Num(ac.category as f64),
                "petType" => Value::Num(ac.pet_type as f64),
                "ultimate" => Value::Num(ac.ultimate as f64),
                "combo" => {
                    let c = engine
                        .arena
                        .current_move_record
                        .as_ref()
                        .filter(|r| r.combo > 0)
                        .map(|r| r.combo)
                        .or_else(|| {
                            engine
                                .arena
                                .current_turn_record
                                .as_ref()
                                .filter(|r| r.combo > 0)
                                .map(|r| r.combo)
                        })
                        .unwrap_or(ac.default_combo);
                    Value::Num(c as f64)
                }
                "tags" => {
                    let tags = engine.skill_cfg(ac.id).tags;
                    Value::Arr(tags.into_iter().map(Value::Str).collect())
                }
                _ => Value::Null,
            },
            None => match prop {
                "user" => Value::Null,
                "id" | "category" | "petType" | "ultimate" | "combo" => Value::Num(0.0),
                "tags" => Value::Arr(Vec::new()),
                _ => Value::Null,
            },
        },
        Value::ActionEvent => match &engine.current_action_event {
            Some(ae) => match prop {
                "target" => {
                    if ae.target_pid > 0 {
                        Value::PetRef(ae.target_pid)
                    } else {
                        Value::Null
                    }
                }
                "skillId" => Value::Num(ae.skill_id as f64),
                "blocked" => Value::Num(ae.blocked as f64),
                _ => Value::Null,
            },
            None => Value::Null,
        },
        Value::Arena => match prop {
            "round" => Value::Num(engine.arena.round as f64),
            "turn" => Value::Num(engine.arena.turn as f64),
            "allowItems" => Value::Num(if engine.arena.allow_items { 1.0 } else { 0.0 }),
            "weatherId" => Value::Num(engine.arena.weather_id as f64),
            "end" => Value::Num(engine.arena.end as f64),
            "nextMovePid" => Value::Num(engine.arena.next_move_pid as f64),
            "fightingPets" => Value::Arr(
                engine
                    .pets
                    .iter()
                    .filter(|p| p.position > 0)
                    .map(|p| Value::PetRef(p.pid))
                    .collect(),
            ),
            "pets" => Value::Arr(engine.pets.iter().map(|p| Value::PetRef(p.pid)).collect()),
            "appearedRecords" => Value::Arr(
                engine
                    .arena
                    .appeared_records
                    .iter()
                    .cloned()
                    .map(Value::AppearedRecord)
                    .collect(),
            ),
            "currentTurnRecord" => {
                if engine.arena.current_turn_record.is_some() {
                    Value::CurrentTurnRecord
                } else {
                    Value::Null
                }
            }
            "turnRecords" => Value::Arr(
                engine
                    .arena
                    .turn_records
                    .iter()
                    .cloned()
                    .map(Value::TurnRecord)
                    .collect(),
            ),
            "currentMoveRecord" => {
                if engine.arena.current_move_record.is_some() {
                    Value::CurrentMoveRecord
                } else {
                    Value::Null
                }
            }
            "moveRecords" => Value::Arr(
                engine
                    .arena
                    .move_records
                    .iter()
                    .cloned()
                    .map(Value::MoveRecord)
                    .collect(),
            ),
            "eventRecords" => Value::Arr(
                engine
                    .arena
                    .event_records
                    .iter()
                    .cloned()
                    .map(Value::HurtRecord)
                    .collect(),
            ),
            "sourceStack" => Value::Arr(
                engine
                    .arena
                    .source_stack
                    .iter()
                    .cloned()
                    .map(Value::SourceEntry)
                    .collect(),
            ),
            _ => Value::Null,
        },
        Value::CurrentTurnRecord => match &engine.arena.current_turn_record {
            Some(r) => get_turn_record_field(r, prop),
            None => Value::Null,
        },
        Value::TurnRecord(r) => get_turn_record_field(r, prop),
        Value::CurrentMoveRecord => match &engine.arena.current_move_record {
            Some(r) => get_move_record_field(r, prop),
            None => Value::Null,
        },
        Value::MoveRecord(r) => get_move_record_field(r, prop),
        Value::AppearedRecord(r) => match prop {
            "round" => Value::Num(r.round as f64),
            "pid" => Value::Num(r.pid as f64),
            _ => Value::Null,
        },
        Value::HurtRecord(r) => match prop {
            "targetPid" => Value::Num(r.target_pid as f64),
            "sourcePid" => Value::Num(r.source_pid as f64),
            "sourceBuffId" => {
                if r.source_buff_id > 0 {
                    Value::Num(r.source_buff_id as f64)
                } else {
                    Value::Null
                }
            }
            "channel" => Value::Str(r.channel.clone()),
            "category" => Value::Num(r.category as f64),
            "petTypes" => Value::Arr(r.pet_types.iter().map(|t| Value::Num(*t as f64)).collect()),
            "critical" => Value::Num(r.critical as f64),
            "damage" => Value::Num(r.damage as f64),
            "blocked" => Value::Num(r.blocked as f64),
            "shieldBlocked" => Value::Num(r.shield_blocked as f64),
            _ => Value::Null,
        },
        Value::SourceEntry(s) => match prop {
            "system" if s.kind == SourceKind::System => Value::Num(s.id as f64),
            "skill" if s.kind == SourceKind::Skill => Value::Num(s.id as f64),
            "buff" if s.kind == SourceKind::Buff => Value::Num(s.id as f64),
            "emblem" if s.kind == SourceKind::Emblem => Value::Num(s.id as f64),
            "feature" if s.kind == SourceKind::Feature => Value::Num(s.id as f64),
            "transform" if s.kind == SourceKind::Transform => Value::Num(s.id as f64),
            "item" if s.kind == SourceKind::Item => Value::Num(s.id as f64),
            "weather" if s.kind == SourceKind::Weather => Value::Num(s.id as f64),
            "pid" if s.pid > 0 => Value::Num(s.pid as f64),
            _ => Value::Null,
        },
        Value::Config => match prop {
            "monsters" => Value::Arr(
                engine
                    .config_store
                    .monsters
                    .iter()
                    .cloned()
                    .map(Value::MonsterCfg)
                    .collect(),
            ),
            "skills" => Value::Arr(
                engine
                    .config_store
                    .skills
                    .iter()
                    .cloned()
                    .map(Value::SkillCfg)
                    .collect(),
            ),
            "buffs" => Value::Arr(
                engine
                    .config_store
                    .buffs
                    .iter()
                    .cloned()
                    .map(Value::BuffCfg)
                    .collect(),
            ),
            "characters" => Value::Arr(
                engine
                    .config_store
                    .characters
                    .iter()
                    .cloned()
                    .map(Value::CharacterCfg)
                    .collect(),
            ),
            "items" => Value::Arr(
                engine
                    .config_store
                    .items
                    .iter()
                    .cloned()
                    .map(Value::ItemCfg)
                    .collect(),
            ),
            _ => Value::Null,
        },
        Value::MonsterCfg(m) => match prop {
            "id" => Value::Num(m.id as f64),
            "name" => Value::Str(m.name.clone()),
            "numbersId" => Value::Num(m.numbers_id as f64),
            "starLv" => Value::Num(m.star_lv as f64),
            "evolveFrom" => Value::Num(m.evolve_from as f64),
            "type1" => Value::Num(m.type1 as f64),
            "type2" => Value::Num(m.type2 as f64),
            "hp" => Value::Num(m.hp as f64),
            "atk" => Value::Num(m.atk as f64),
            "def" => Value::Num(m.def as f64),
            "spk" => Value::Num(m.spk as f64),
            "spf" => Value::Num(m.spf as f64),
            "spd" => Value::Num(m.spd as f64),
            "height" => Value::Num(m.height as f64),
            "weight" => Value::Num(m.weight as f64),
            "moveIds" => Value::Arr(m.move_ids.iter().map(|x| Value::Num(*x as f64)).collect()),
            _ => Value::Null,
        },
        Value::SkillCfg(s) => match prop {
            "id" => Value::Num(s.id as f64),
            "name" => Value::Str(s.name.clone()),
            "category" => Value::Num(s.category as f64),
            "type1" => Value::Num(s.type1 as f64),
            "power" => Value::Num(s.power as f64),
            "anger" => Value::Num(s.anger as f64),
            "combo" => Value::Num(s.combo as f64),
            "accuracy" => Value::Num(s.accuracy as f64),
            "critical" => Value::Num(s.critical as f64),
            "priority" => Value::Num(s.priority as f64),
            "tags" => Value::Arr(s.tags.iter().cloned().map(Value::Str).collect()),
            _ => Value::Null,
        },
        Value::BuffCfg(b) => match prop {
            "id" => Value::Num(b.id as f64),
            "name" => Value::Str(b.name.clone()),
            "elapse" => Value::Num(b.elapse as f64),
            "defaultRound" => Value::Num(b.default_round as f64),
            "maxCount" => Value::Num(b.max_count as f64),
            "maxPoint" => Value::Num(b.max_point as f64),
            "roundMerge" => Value::Str(b.round_merge.clone()),
            "countMerge" => Value::Str(b.count_merge.clone()),
            "pointMerge" => Value::Str(b.point_merge.clone()),
            "valueMerge" => Value::Str(b.value_merge.clone()),
            "polarity" => b.polarity.map(|v| Value::Num(v as f64)).unwrap_or(Value::Null),
            "dispellable" => b
                .dispellable
                .map(|v| Value::Num(v as f64))
                .unwrap_or(Value::Null),
            "copyable" => b.copyable.map(|v| Value::Num(v as f64)).unwrap_or(Value::Null),
            "shield" => b.shield.map(|v| Value::Num(v as f64)).unwrap_or(Value::Null),
            _ => Value::Null,
        },
        Value::CharacterCfg(c) => match prop {
            "id" => Value::Num(c.id as f64),
            "name" => Value::Str(c.name.clone()),
            "hp" => Value::Num(c.hp as f64),
            "atk" => Value::Num(c.atk as f64),
            "def" => Value::Num(c.def as f64),
            "spk" => Value::Num(c.spk as f64),
            "spf" => Value::Num(c.spf as f64),
            "spd" => Value::Num(c.spd as f64),
            _ => Value::Null,
        },
        Value::ItemCfg(it) => match prop {
            "id" => Value::Num(it.id as f64),
            "name" => Value::Str(it.name.clone()),
            "category" => Value::Num(it.category as f64),
            "value" => Value::Num(it.value as f64),
            "scope" => Value::Num(it.scope as f64),
            "tips" => Value::Str(it.tips.clone()),
            _ => Value::Null,
        },
        Value::Arr(arr) => match prop {
            "length" => Value::Num(arr.len() as f64),
            _ => Value::Null,
        },
        Value::Obj(map) => map.get(prop).cloned().unwrap_or(Value::Null),
        _ => Value::Null,
    }
}

fn get_turn_record_field(r: &crate::model::TurnRecord, prop: &str) -> Value {
    match prop {
        "round" => Value::Num(r.round as f64),
        "turn" => Value::Num(r.turn as f64),
        "movePid" => Value::Num(r.move_pid as f64),
        "enemyPid" => Value::Num(r.enemy_pid as f64),
        "skill" => Value::Num(r.skill as f64),
        "selectedSkill" => Value::Num(r.selected_skill as f64),
        "category" => Value::Num(r.category as f64),
        "attackDamage" => Value::Num(r.attack_damage as f64),
        "damage" => Value::Num(r.damage as f64),
        "hit" => Value::Num(r.hit as f64),
        "combo" => Value::Num(r.combo as f64),
        "critical" => Value::Num(r.critical as f64),
        "typeRate" => Value::Num(r.type_rate as f64),
        "angerCost" => Value::Num(r.anger_cost as f64),
        _ => Value::Null,
    }
}

fn get_move_record_field(r: &crate::model::MoveRecord, prop: &str) -> Value {
    match prop {
        "round" => Value::Num(r.round as f64),
        "turn" => Value::Num(r.turn as f64),
        "moveIndex" => Value::Num(r.move_index as f64),
        "moveCount" => Value::Num(r.move_count as f64),
        "movePid" => Value::Num(r.move_pid as f64),
        "enemyPid" => Value::Num(r.enemy_pid as f64),
        "skill" => Value::Num(r.skill as f64),
        "selectedSkill" => Value::Num(r.selected_skill as f64),
        "category" => Value::Num(r.category as f64),
        "attackDamage" => Value::Num(r.attack_damage as f64),
        "damage" => Value::Num(r.damage as f64),
        "hit" => Value::Num(r.hit as f64),
        "combo" => Value::Num(r.combo as f64),
        "critical" => Value::Num(r.critical as f64),
        "typeRate" => Value::Num(r.type_rate as f64),
        "angerCost" => Value::Num(r.anger_cost as f64),
        _ => Value::Null,
    }
}

fn get_pet_member(engine: &mut BattleEngine, pid: i32, prop: &str) -> Value {
    match prop {
        "atk" | "def" | "spk" | "spf" | "spd" | "evasionRate" | "immuneSideEffect"
        | "canSwitch" | "canChangeWeather" | "featureEnabled" | "level" | "height" | "weight"
        | "type1" | "type2" => {
            return Value::Num(engine.read_pet_attr(pid, prop).value as f64);
        }
        _ => {}
    }
    let Some(p) = engine.pet(pid) else {
        return Value::Null;
    };
    match prop {
        "pid" => Value::Num(p.pid as f64),
        "team" => Value::Num(p.team as f64),
        "position" => Value::Num(p.position as f64),
        "sex" => Value::Num(p.sex as f64),
        "monsterId" => Value::Num(p.monster_id as f64),
        "selectedSkillId" => Value::Num(p.selected_skill_id as f64),
        "selectedTargetPid" => Value::Num(p.selected_target_pid as f64),
        "init" => Value::PetInitRef(pid),
        "entry" => Value::PetEntryRef(pid),
        "emblems" => Value::Arr(p.emblems.iter().map(|e| Value::Num(*e as f64)).collect()),
        "vars" => Value::PetVarsRef { pid },
        "skills" => Value::Arr(
            p.skill_ids
                .iter()
                .map(|sid| Value::SkillViewRef {
                    pid,
                    skill_id: *sid,
                })
                .collect(),
        ),
        "buffs" => Value::Arr(
            p.buffs
                .iter()
                .filter(|b| !b.removed)
                .map(|b| Value::BuffViewRef {
                    pid,
                    buff_id: b.id,
                })
                .collect(),
        ),
        "items" => Value::Arr(
            p.items
                .iter()
                .map(|it| Value::ItemViewRef {
                    pid,
                    item_id: it.id,
                })
                .collect(),
        ),
        "alive" => Value::Num(p.alive as f64),
        "hp" => Value::Num(p.hp as f64),
        "mhp" => Value::Num(p.mhp as f64),
        "anger" => Value::Num(p.anger as f64),
        "atkStage" => Value::Num(p.atk_stage as f64),
        "defStage" => Value::Num(p.def_stage as f64),
        "spkStage" => Value::Num(p.spk_stage as f64),
        "spfStage" => Value::Num(p.spf_stage as f64),
        "spdStage" => Value::Num(p.spd_stage as f64),
        "accuracyStage" => Value::Num(p.accuracy_stage as f64),
        "evasionStage" => Value::Num(p.evasion_stage as f64),
        _ => Value::Null,
    }
}

struct EvalCallArgs {
    pos: Vec<Value>,
    named: HashMap<String, Value>,
}

fn eval_call_args(
    engine: &mut BattleEngine,
    args: &[CallArg],
    frame: &mut EvalFrame<'_>,
) -> EvalCallArgs {
    let mut pos = Vec::new();
    let mut named = HashMap::new();
    for arg in args {
        match arg {
            CallArg::Positional(e) => {
                let v = eval_expr(engine, e, frame);
                if engine.read_only_aborted {
                    return EvalCallArgs { pos, named };
                }
                pos.push(v);
            }
            CallArg::Named { name, value } => {
                let v = eval_expr(engine, value, frame);
                if engine.read_only_aborted {
                    return EvalCallArgs { pos, named };
                }
                named.insert(name.clone(), v);
            }
        }
    }
    EvalCallArgs { pos, named }
}

fn eval_call(
    engine: &mut BattleEngine,
    callee: &Expr,
    args: &[CallArg],
    frame: &mut EvalFrame<'_>,
) -> Value {
    match callee {
        Expr::Member { object, prop } => {
            let obj = eval_expr(engine, object, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            let evaluated = eval_call_args(engine, args, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            eval_method_call(engine, &obj, prop, evaluated, frame.block_env.self_pid)
        }
        Expr::Ident(name) => {
            let evaluated = eval_call_args(engine, args, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            eval_global_call(engine, name, evaluated, frame)
        }
        _ => {
            let target = eval_expr(engine, callee, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            let evaluated = eval_call_args(engine, args, frame);
            if engine.read_only_aborted {
                return Value::Null;
            }
            if let Value::Closure(cl) = target {
                eval_closure(engine, &cl, evaluated.pos)
            } else {
                Value::Null
            }
        }
    }
}

fn opt_map_get<'a>(args: &'a EvalCallArgs, obj_idx: usize, key: &str) -> Option<&'a Value> {
    if let Some(v) = args.named.get(key) {
        return Some(v);
    }
    if let Some(Value::Obj(map)) = args.pos.get(obj_idx) {
        return map.get(key);
    }
    None
}

fn eval_method_call(
    engine: &mut BattleEngine,
    obj: &Value,
    method: &str,
    args: EvalCallArgs,
    caster_pid: Option<i32>,
) -> Value {
    match obj {
        Value::PetRef(pid) => match method {
            "hasEmblem" => {
                let eid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                let has = engine
                    .pet(*pid)
                    .map(|p| p.emblems.contains(&eid))
                    .unwrap_or(false);
                Value::Bool(has)
            }
            "hasBuff" => {
                let bid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                let has = engine
                    .pet(*pid)
                    .map(|p| p.buffs.iter().any(|b| b.id == bid && !b.removed))
                    .unwrap_or(false);
                Value::Bool(has)
            }
            "skill" => {
                let sid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::SkillViewRef {
                    pid: *pid,
                    skill_id: sid,
                }
            }
            "buff" => {
                let bid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::BuffViewRef {
                    pid: *pid,
                    buff_id: bid,
                }
            }
            "item" => {
                let iid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::ItemViewRef {
                    pid: *pid,
                    item_id: iid,
                }
            }
            "bagItemCount" => {
                let iid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::Num(engine.bag_item_count_for_pet(*pid, iid) as f64)
            }
            "attachBuff" => {
                if engine.is_read_only() {
                    engine.mark_read_only_abort();
                    return Value::Num(0.0);
                }
                let bid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                let side_effect = opt_map_get(&args, 1, "sideEffect")
                    .map(|v| v.as_i32())
                    .unwrap_or(0);
                if side_effect > 0 && engine.is_immune_side_effect(caster_pid) {
                    return Value::Num(0.0);
                }
                let opts = AttachBuffOpts {
                    round: opt_map_get(&args, 1, "round").map(|v| v.as_i32()),
                    count: opt_map_get(&args, 1, "count").map(|v| v.as_i32()),
                    point: opt_map_get(&args, 1, "point").map(|v| v.as_i32()),
                    value: opt_map_get(&args, 1, "value").map(|v| v.as_i32()),
                    round_op: opt_map_get(&args, 1, "roundOp")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    count_op: opt_map_get(&args, 1, "countOp")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    point_op: opt_map_get(&args, 1, "pointOp")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    value_op: opt_map_get(&args, 1, "valueOp")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    side_effect,
                };
                let src_pid = caster_pid
                    .or_else(|| engine.current_source_pid())
                    .unwrap_or(*pid);
                let added = engine.attach_buff(*pid, bid, opts, Some(src_pid));
                Value::Num(added as f64)
            }
            "consumeBuff" => {
                if engine.is_read_only() {
                    engine.mark_read_only_abort();
                    return Value::Num(0.0);
                }
                let bid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                let opts = ConsumeBuffOpts {
                    count: opt_map_get(&args, 1, "count").map(|v| v.as_i32()),
                    point: opt_map_get(&args, 1, "point").map(|v| v.as_i32()),
                };
                let consumed = engine.consume_buff(*pid, bid, opts);
                Value::Num(consumed as f64)
            }
            "removeBuff" => {
                if engine.is_read_only() {
                    engine.mark_read_only_abort();
                    return Value::Null;
                }
                let bid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                engine.remove_buff(*pid, bid);
                Value::Null
            }
            "changeState" => {
                if engine.is_read_only() {
                    engine.mark_read_only_abort();
                    return Value::Num(0.0);
                }
                let attr = match args.pos.first() {
                    Some(Value::Str(s)) => s.as_str(),
                    _ => return Value::Num(0.0),
                };
                let op = match args.pos.get(1) {
                    Some(Value::Str(s)) => s.as_str(),
                    _ => return Value::Num(0.0),
                };
                if !matches!(op, "add" | "sub" | "set") {
                    return Value::Num(0.0);
                }
                if attr == "alive" && op != "set" {
                    return Value::Num(0.0);
                }
                let amount = args.pos.get(2).map(|v| v.as_f64()).unwrap_or(0.0);
                let side_effect = opt_map_get(&args, 3, "sideEffect")
                    .map(|v| v.as_i32())
                    .unwrap_or(0);
                if side_effect > 0 && engine.is_immune_side_effect(caster_pid) {
                    return Value::Num(0.0);
                }
                let transferred = opt_map_get(&args, 3, "transferred")
                    .map(|v| v.as_i32())
                    .unwrap_or(0);
                let diff = engine.change_pet_state_ext(
                    *pid,
                    attr,
                    op,
                    amount,
                    side_effect,
                    transferred,
                    caster_pid,
                );
                Value::Num(diff as f64)
            }
            "transform" => {
                if engine.is_read_only() {
                    engine.mark_read_only_abort();
                    return Value::Null;
                }
                let monster_id = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                let opts = TransformOpts {
                    monster_id,
                    keep_skills: opt_map_get(&args, 1, "keepSkills")
                        .map(|v| v.as_i32())
                        .unwrap_or(0),
                    keep_feature: opt_map_get(&args, 1, "keepFeature")
                        .map(|v| v.as_i32())
                        .unwrap_or(0),
                    keep_emblems: opt_map_get(&args, 1, "keepEmblems")
                        .map(|v| v.as_i32())
                        .unwrap_or(1),
                    keep_hp_mode: opt_map_get(&args, 1, "keepHpMode")
                        .map(|v| v.as_i32())
                        .unwrap_or(0),
                    keep_stages: opt_map_get(&args, 1, "keepStages")
                        .map(|v| v.as_i32())
                        .unwrap_or(1),
                    keep_buffs: opt_map_get(&args, 1, "keepBuffs")
                        .map(|v| v.as_i32())
                        .unwrap_or(1),
                    keep_transform: opt_map_get(&args, 1, "keepTransform")
                        .map(|v| v.as_i32())
                        .unwrap_or(1),
                };
                engine.transform_pet(*pid, opts);
                Value::Null
            }
            _ => Value::Null,
        },
        Value::Config => match method {
            "monster" => {
                let id = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::MonsterCfg(engine.monster_cfg(id))
            }
            "skill" => {
                let id = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::SkillCfg(engine.skill_cfg(id))
            }
            "buff" => {
                let id = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::BuffCfg(engine.buff_cfg(id))
            }
            "character" => {
                let id = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::CharacterCfg(engine.character_cfg(id))
            }
            "item" => {
                let id = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
                Value::ItemCfg(engine.config_store.item(id))
            }
            "typeRate" => {
                let atk = args.pos.first().map(|v| v.as_i32()).unwrap_or(1);
                let def = args.pos.get(1).map(|v| v.as_i32()).unwrap_or(1);
                Value::Num(engine.type_rate(atk, def) as f64)
            }
            _ => Value::Null,
        },
        Value::SkillCfg(s) => match method {
            "hasTag" => {
                let tag = args.pos.first().and_then(|v| v.as_str()).unwrap_or("");
                Value::Bool(!tag.is_empty() && s.tags.iter().any(|t| t == tag))
            }
            _ => Value::Null,
        },
        Value::SkillViewRef { skill_id, .. } | Value::SkillCtx { skill_id, .. } => match method {
            "hasTag" => {
                let tag = args.pos.first().and_then(|v| v.as_str()).unwrap_or("");
                let cfg = engine.skill_cfg(*skill_id);
                Value::Bool(!tag.is_empty() && cfg.tags.iter().any(|t| t == tag))
            }
            _ => Value::Null,
        },
        Value::EventSkill(es) => match method {
            "hasTag" => {
                let tag = args.pos.first().and_then(|v| v.as_str()).unwrap_or("");
                let cfg = engine.skill_cfg(es.id);
                Value::Bool(!tag.is_empty() && cfg.tags.iter().any(|t| t == tag))
            }
            _ => Value::Null,
        },
        Value::CurrentAction => match method {
            "hasTag" => {
                let tag = args.pos.first().and_then(|v| v.as_str()).unwrap_or("");
                let has = engine
                    .current_action
                    .as_ref()
                    .map(|ac| engine.skill_cfg(ac.id).tags.iter().any(|t| t == tag))
                    .unwrap_or(false);
                Value::Bool(!tag.is_empty() && has)
            }
            _ => Value::Null,
        },
        Value::Arr(arr) => match method {
            "includes" => {
                let target = args.pos.first().cloned().unwrap_or(Value::Null);
                Value::Bool(arr.iter().any(|item| item.eq_val(&target)))
            }
            _ => Value::Null,
        },
        _ => Value::Null,
    }
}

fn eval_global_call(
    engine: &mut BattleEngine,
    name: &str,
    args: EvalCallArgs,
    frame: &mut EvalFrame<'_>,
) -> Value {
    if let Some(Value::Closure(cl)) = frame.lookup_local(name) {
        return eval_closure(engine, &cl, args.pos);
    }

    match name {
        "abs" => Value::Num(args.pos.first().map(|v| v.as_f64().abs()).unwrap_or(0.0)),
        "max" => {
            if args.pos.is_empty() {
                Value::Num(0.0)
            } else {
                let mut m = args.pos[0].as_f64();
                for v in &args.pos[1..] {
                    let x = v.as_f64();
                    if x > m {
                        m = x;
                    }
                }
                Value::Num(m)
            }
        }
        "min" => {
            if args.pos.is_empty() {
                Value::Num(0.0)
            } else {
                let mut m = args.pos[0].as_f64();
                for v in &args.pos[1..] {
                    let x = v.as_f64();
                    if x < m {
                        m = x;
                    }
                }
                Value::Num(m)
            }
        }
        "rand100" => {
            if engine.is_read_only() {
                engine.mark_read_only_abort();
                return Value::Bool(false);
            }
            let rate = args.pos.first().map(|v| v.as_f64()).unwrap_or(0.0);
            Value::Bool(engine.rng.rand100(rate))
        }
        "randRange" => {
            if engine.is_read_only() {
                engine.mark_read_only_abort();
                return Value::Num(0.0);
            }
            let lo = args.pos.first().map(|v| v.as_f64()).unwrap_or(0.0);
            let hi = args.pos.get(1).map(|v| v.as_f64()).unwrap_or(lo);
            Value::Num(engine.rng.rand_range(lo, hi) as f64)
        }
        "changeAttr" => {
            if let Some(reg) = parse_attr_reg(&args) {
                if reg.side_effect > 0 && engine.is_immune_side_effect(frame.block_env.self_pid) {
                    return Value::Null;
                }
                if let Some(sink) = frame.attr_sink.as_deref_mut() {
                    sink.push(reg);
                }
            }
            Value::Null
        }
        "dealHurt" => {
            if engine.is_read_only() {
                engine.mark_read_only_abort();
                return Value::Num(0.0);
            }
            let src_pid = match args.pos.first() {
                Some(Value::PetRef(pid)) => Some(*pid),
                _ => frame.block_env.self_pid,
            };
            let tgt_pid = match args.pos.get(1) {
                Some(Value::PetRef(pid)) => Some(*pid),
                _ => frame.block_env.oppo_pid,
            };
            let amount = args.pos.get(2).map(|v| v.as_f64()).unwrap_or(0.0);
            let (channel, mut source_buff_id) = match args.pos.get(3) {
                Some(Value::BuffCtx(b)) => ("buff".to_string(), b.id),
                Some(Value::Str(s)) => (s.clone(), 0),
                _ => ("fixed".to_string(), 0),
            };
            if channel == "reflect" && source_buff_id == 0 {
                source_buff_id = frame.block_env.buff_ctx.as_ref().map(|b| b.id).unwrap_or(0);
            }
            let category = match args.pos.get(4) {
                Some(Value::Num(n)) => Some(n.floor() as i32),
                Some(Value::Obj(m)) => m.get("category").map(|v| v.as_i32()),
                _ => args.named.get("category").map(|v| v.as_i32()),
            };
            let obj_opt = match (args.pos.get(4), args.pos.get(5)) {
                (Some(Value::Obj(m)), _) => Some(m),
                (_, Some(Value::Obj(m))) => Some(m),
                _ => None,
            };
            let get_i = |k: &str| {
                args.named
                    .get(k)
                    .or_else(|| obj_opt.and_then(|m| m.get(k)))
                    .map(|v| v.as_i32())
                    .unwrap_or(0)
            };
            let critical = get_i("critical");
            let ignore_shield = get_i("ignoreShield");
            let type_rate = args
                .named
                .get("typeRate")
                .or_else(|| obj_opt.and_then(|m| m.get("typeRate")))
                .map(|v| v.as_i32());
            let reflected = get_i("reflected");
            let split = get_i("split");
            let side_effect = get_i("sideEffect");
            let non_lethal = get_i("nonLethal");
            if side_effect > 0 && engine.is_immune_side_effect(frame.block_env.self_pid) {
                return Value::Num(0.0);
            }
            let lost = engine.deal_hurt_ext(
                src_pid,
                tgt_pid,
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
                type_rate,
            );
            Value::Num(lost as f64)
        }
        "replaySkillEffects" => {
            if engine.is_read_only() {
                engine.mark_read_only_abort();
                return Value::Null;
            }
            let sid = args.pos.first().map(|v| v.as_i32()).unwrap_or(0);
            if let (Some(actor), Some(target)) =
                (frame.block_env.self_pid, frame.block_env.oppo_pid)
            {
                engine.replay_skill_effects(actor, target, sid);
            }
            Value::Null
        }
        _ => {
            if let Some(ext_fn) = engine.compiled.extended_functions.get(name).cloned() {
                let mut fn_frame = EvalFrame::new(
                    Arc::clone(&frame.block_env),
                    frame.attr_sink.as_deref_mut(),
                );
                for (i, p) in ext_fn.params.iter().enumerate() {
                    fn_frame.declare(p.clone(), args.pos.get(i).cloned().unwrap_or(Value::Null));
                }
                eval_program(engine, &ext_fn.program, &mut fn_frame)
            } else {
                Value::Null
            }
        }
    }
}

fn parse_attr_reg(args: &EvalCallArgs) -> Option<AttrReg> {
    let op_str = match args.pos.first() {
        Some(Value::Str(s)) => s.as_str(),
        _ => return None,
    };
    let op = AttrOp::from_str(op_str)?;

    let (amount, obj_opt) = match args.pos.get(1) {
        Some(Value::Obj(map)) => (None, Some(map)),
        Some(v) => {
            let third = match args.pos.get(2) {
                Some(Value::Obj(map)) => Some(map),
                _ => None,
            };
            (Some(v.as_f64()), third)
        }
        None => (None, None),
    };

    let get_opt = |k: &str| args.named.get(k).or_else(|| obj_opt.and_then(|m| m.get(k)));

    let value_fn = match get_opt("value") {
        Some(Value::Closure(cl)) => Some(cl.clone()),
        _ => None,
    };
    let lazy_fn = match get_opt("lazy") {
        Some(Value::Closure(cl)) => Some(cl.clone()),
        _ => None,
    };
    let preview_fn = match get_opt("preview") {
        Some(Value::Closure(cl)) => Some(cl.clone()),
        _ => None,
    };
    let condition_fn = match get_opt("condition") {
        Some(Value::Closure(cl)) => Some(cl.clone()),
        _ => None,
    };
    let description = match get_opt("description") {
        Some(Value::Str(s)) => s.clone(),
        _ => String::new(),
    };
    let is_lazy = lazy_fn.is_some();
    let side_effect = get_opt("sideEffect").map(|v| v.as_i32()).unwrap_or(0);
    Some(AttrReg {
        op,
        amount,
        value_fn,
        lazy_fn,
        preview_fn,
        condition_fn,
        description,
        is_lazy,
        side_effect,
    })
}
