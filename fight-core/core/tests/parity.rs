use seer2_fight_core::{
    AttachBuffOpts, BattleAction, BattleEngine, BattleSetup, CompiledWorkspace, DslConfigStore,
    FightUiFrameEncoder, PetSetupInput, SideSetupInput,
};
use std::path::PathBuf;
use std::sync::Arc;

fn load_real_workspace() -> (Arc<DslConfigStore>, Arc<CompiledWorkspace>) {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let editor_data = manifest_dir.join("..").join("..").join("editor").join("client").join("data");
    let server_data = manifest_dir.join("..").join("config").join("dsl");
    let data_dir = if editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };
    let (demo, store) =
        DslConfigStore::load_files(&data_dir.join("demo.json"), &data_dir.join("static-config.json"))
            .expect("failed to load demo.json & static-config.json");
    let compiled = CompiledWorkspace::compile(&demo).expect("failed to compile demo.json");
    (Arc::new(store), Arc::new(compiled))
}

#[test]
fn compiles_all_real_demo_json_and_runs_core_scenarios() {
    let (store, compiled) = load_real_workspace();
    assert!(compiled.total_blocks > 1900, "blocks={}", compiled.total_blocks);
    assert_eq!(compiled.extended_functions.len(), 22);
    assert_eq!(compiled.skills.len(), 1063);
    assert_eq!(compiled.buffs.len(), 228);
    assert_eq!(compiled.systems.len(), 22);

    // 1. Deterministic match + replay
    let setup = BattleSetup {
        seed: 20260101,
        weather_id: 20001,
        left_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 110,
                normal_skill_ids: Some(vec![10774, 10761, 10772]),
                ultimate_skill_id: Some(10770),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 6,
                normal_skill_ids: Some(vec![10023, 10026]),
                ultimate_skill_id: Some(10030),
                ..Default::default()
            }],
        },
        record_timeline: true,
    };

    let mut eng = BattleEngine::from_setup(
        Arc::clone(&store),
        Arc::clone(&compiled),
        None,
        setup.clone(),
    )
    .expect("from_setup failed");

    let v0 = eng.get_view_state();
    assert_eq!(v0.rng_calls, 0, "viewState preview must never advance RNG");
    let trick = v0.teams[0]
        .active
        .as_ref()
        .unwrap()
        .skills
        .iter()
        .find(|s| s.id == 10774)
        .unwrap();
    let prio = trick.attrs.as_ref().unwrap().get("priority").unwrap();
    assert_eq!(prio.min_value, Some(0));
    assert_eq!(prio.max_value, Some(1));
    assert!(!prio.has_pending_lazy);
    assert_eq!(prio.modifiers[0].formatted, "add ~1 (25%)");
    assert_eq!(prio.modifiers[0].chance, Some(25));
    assert!(trick.damage_preview.as_ref().unwrap().attack.is_some());

    // Execute 1 round and verify replay reproduces bit-for-bit
    eng.submit_round_actions(
        BattleAction::Skill {
            skill_id: 10774,
            target_pid: 0,
        },
        BattleAction::Skill {
            skill_id: 10023,
            target_pid: 0,
        },
    )
    .unwrap();
    let v1 = eng.get_view_state();
    let replay = eng.export_replay();
    let mut eng_replayed = BattleEngine::from_replay(
        Arc::clone(&store),
        Arc::clone(&compiled),
        None,
        replay,
        Some(1),
        false,
    )
    .unwrap();
    let v1_replay = eng_replayed.get_view_state();
    assert_eq!(
        serde_json::to_string(&v1).unwrap(),
        serde_json::to_string(&v1_replay).unwrap()
    );

    // 2. 4-slot buff (burn blocked on fire pet, shield point, value negative survives)
    let mut eng2 = BattleEngine::from_setup(
        Arc::clone(&store),
        Arc::clone(&compiled),
        None,
        BattleSetup {
            seed: 88,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    normal_skill_ids: Some(vec![10001]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 4,
                    normal_skill_ids: Some(vec![10011]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        },
    )
    .unwrap();
    assert_eq!(
        eng2.attach_buff(
            201,
            1001,
            AttachBuffOpts {
                round: Some(3),
                ..Default::default()
            },
            None
        ),
        0,
        "fire pet must block burn"
    );
    eng2.attach_buff(
        101,
        4002,
        AttachBuffOpts {
            point: Some(50),
            ..Default::default()
        },
        None,
    );
    eng2.attach_buff(
        101,
        4002,
        AttachBuffOpts {
            point: Some(20),
            ..Default::default()
        },
        None,
    );
    let shield_pt = eng2
        .pet(101)
        .unwrap()
        .buffs
        .iter()
        .find(|b| b.id == 4002)
        .unwrap()
        .point;
    assert_eq!(shield_pt, 50, "shield pointMerge=nlt keeps larger value");
}

#[test]
fn fight_ui_frame_encoder_deltas_and_pvp_perspectives() {
    let (store, compiled) = load_real_workspace();
    let setup = BattleSetup {
        seed: 20260101,
        weather_id: 20001,
        left_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 3,
                normal_skill_ids: Some(vec![10002, 10004, 10005, 10009]),
                ultimate_skill_id: Some(10013),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 6,
                normal_skill_ids: Some(vec![10023, 10026]),
                ultimate_skill_id: Some(10030),
                ..Default::default()
            }],
        },
        record_timeline: true,
    };

    let mut eng = BattleEngine::from_setup(
        Arc::clone(&store),
        Arc::clone(&compiled),
        None,
        setup,
    )
    .unwrap();

    let mut left_enc = FightUiFrameEncoder::new(false, true, false);
    let mut right_enc = FightUiFrameEncoder::new(true, true, false);

    let init_events = eng.drain_ui_timeline();
    let init_state = eng.get_view_state();
    let left_init = left_enc.encode_init_batch(&init_state, &init_events, &store, None, "operate", &|p| p);
    let right_init = right_enc.encode_init_batch(&init_state, &init_events, &store, None, "operate", &|p| p);

    assert_eq!(left_init.v, 1);
    assert_eq!(left_init.next, "operate");
    assert_eq!(left_init.frames.len(), 1);
    let lp = left_init.frames[0].patch.as_ref().unwrap();
    let left_me = &lp.left.as_ref().unwrap()[0];
    let left_oppo = &lp.right.as_ref().unwrap()[0];
    assert_eq!(left_me.pid, 101);
    assert_eq!(left_oppo.pid, 201);
    assert!(left_me.skills.as_ref().unwrap().len() >= 4, "left must receive its skills");
    assert!(left_me.skills.as_ref().unwrap()[0].tips.contains("预估命中"), "skill tips must include preview");
    assert!(left_oppo.skills.is_none(), "opponent skills must be hidden");
    assert!(left_me.items.as_ref().unwrap().len() >= 1, "left petInfo badge included");
    assert!(left_oppo.items.as_ref().unwrap().len() >= 1, "opponent petInfo badge included");

    // Right player perspective swaps teams cleanly
    let rp = right_init.frames[0].patch.as_ref().unwrap();
    assert_eq!(rp.left.as_ref().unwrap()[0].pid, 201);
    assert_eq!(rp.right.as_ref().unwrap()[0].pid, 101);
    assert!(rp.left.as_ref().unwrap()[0].skills.as_ref().unwrap().len() >= 2);
    assert!(rp.right.as_ref().unwrap()[0].skills.is_none());

    // Execute 1 round and verify delta compression + perspective flipping on moves
    eng.submit_round_actions(
        BattleAction::Skill { skill_id: 10002, target_pid: 0 },
        BattleAction::Skill { skill_id: 10023, target_pid: 0 },
    )
    .unwrap();
    let round_events = eng.drain_ui_timeline();
    let round_state = eng.get_view_state();
    let left_round = left_enc.encode_timeline_batch(&round_events, &round_state, &store, None, "operate", &|p| p);
    let right_round = right_enc.encode_timeline_batch(&round_events, &round_state, &store, None, "operate", &|p| p);

    assert!(left_round.frames.len() >= 2);
    // Intermediate move frame must NOT carry heavy skills payload
    let first_move_left = left_round.frames.iter().find(|f| f.kind == "move").unwrap();
    let first_move_right = right_round.frames.iter().find(|f| f.kind == "move").unwrap();
    assert_eq!(
        first_move_left.r#move.as_ref().unwrap().side + first_move_right.r#move.as_ref().unwrap().side,
        3,
        "PvP move sides must be mirrored"
    );
    if left_round.frames.len() > 1 {
        if let Some(p) = &left_round.frames[0].patch {
            if let Some(pets) = &p.left {
                assert!(pets.iter().all(|pp| pp.skills.is_none()), "intermediate animation frame omits skills");
            }
        }
    }
    let left_json = serde_json::to_vec(&left_round).unwrap();
    assert!(left_json.len() < 30_000, "compact delta batch should stay small: {} bytes", left_json.len());
}

#[test]
fn change_attr_preview_deterministic_range_and_shield_in_rust_fight_ui() {
    use seer2_fight_core::fight_ui::build_skill_tips_html;
    let (store, compiled) = load_real_workspace();
    let setup = BattleSetup {
        seed: 2026,
        weather_id: 0,
        left_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 3,
                normal_skill_ids: Some(vec![10011, 10035, 10566, 10774]),
                emblems: Some(vec![]),
                feature_id: Some(0),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 6,
                mhp: Some(2000),
                hp: Some(2000),
                normal_skill_ids: Some(vec![10026]),
                emblems: Some(vec![]),
                feature_id: Some(0),
                ..Default::default()
            }],
        },
        record_timeline: false,
    };
    let mut eng = BattleEngine::from_setup(
        Arc::clone(&store),
        Arc::clone(&compiled),
        None,
        setup,
    )
    .unwrap();

    // 2 stacks of weak mark (3000) + 80pt fat shield (4000) on right pet (pid 201)
    eng.attach_buff(
        201,
        3000,
        AttachBuffOpts {
            count: Some(2),
            ..Default::default()
        },
        None,
    );
    eng.attach_buff(
        201,
        4000,
        AttachBuffOpts {
            point: Some(80),
            ..Default::default()
        },
        None,
    );

    let v = eng.get_view_state();
    let skills = &v.teams[0].active.as_ref().unwrap().skills;

    // 1. 飞流瀑布 (10011): deterministic preview + shield preview, no '?'
    let waterfall = skills.iter().find(|s| s.id == 10011).unwrap();
    let wf_tips = build_skill_tips_html(waterfall);
    assert!(wf_tips.contains("威力：200（100）"), "tips={}", wf_tips);
    assert!(wf_tips.contains("<font color='#FFB347'>add：~100</font>"), "tips={}", wf_tips);
    assert!(wf_tips.contains("<font color='#FFB347'>sub：~80</font>"), "tips={}", wf_tips);
    assert!(!wf_tips.contains('？'), "tips={}", wf_tips);

    // 2. 种子爆弹 (10035): range combo 2 ~ 3
    let seed = skills.iter().find(|s| s.id == 10035).unwrap();
    let seed_tips = build_skill_tips_html(seed);
    assert!(seed_tips.contains("连击：2 ~ 3（1）"), "tips={}", seed_tips);
    assert!(seed_tips.contains("<font color='#FFB347'>set：~2~3</font>"), "tips={}", seed_tips);
    assert!(!seed_tips.contains('？'), "tips={}", seed_tips);

    // 3. 小猪别动队 (10566): range fixed bonus 30 ~ 70 reduced by 80pt shield -> 0, with sub ~30~70
    let pig = skills.iter().find(|s| s.id == 10566).unwrap();
    let pig_tips = build_skill_tips_html(pig);
    assert!(pig_tips.contains("<font color='#FFB347'>add：~30~70</font>"), "tips={}", pig_tips);
    assert!(pig_tips.contains("<font color='#FFB347'>sub：~30~70</font>"), "tips={}", pig_tips);

    // 4. 戏法零式 (10774): probability preview shows 0 ~ 1 and add ~1 (25%)
    let trick = skills.iter().find(|s| s.id == 10774).unwrap();
    let trick_tips = build_skill_tips_html(trick);
    assert!(trick_tips.contains("先制：0 ~ 1（0）"), "tips={}", trick_tips);
    assert!(trick_tips.contains("<font color='#FFB347'>add：~1（25%）</font>"), "tips={}", trick_tips);
    assert!(!trick_tips.contains('？'), "tips={}", trick_tips);

    // Confirm preview left both buffs untouched
    let right_pet = eng.pet(201).unwrap();
    assert_eq!(right_pet.buffs.iter().find(|b| b.id == 3000).unwrap().count, 2);
    assert_eq!(right_pet.buffs.iter().find(|b| b.id == 4000).unwrap().point, 80);
}

#[test]
fn change_state_fixes_transfer_self_debuffs_and_absorb_anger_delta() {
    let (store, compiled) = load_real_workspace();
    let make_engine = || {
        let setup = BattleSetup {
            seed: 42,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    normal_skill_ids: Some(vec![10373, 10741]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10026]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap()
    };

    // 1. Normal transfer_self_debuffs (skill:10373): transfers negative stages via op=sub
    {
        let mut eng = make_engine();
        {
            let lp = eng.pet_mut(101).unwrap();
            lp.anger = 100;
            lp.atk_stage = -2;
            lp.spf_stage = -1;
            let rp = eng.pet_mut(201).unwrap();
            rp.atk_stage = 1;
            rp.spf_stage = 0;
        }
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10373, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().atk_stage, 0);
        assert_eq!(eng.pet(101).unwrap().spf_stage, 0);
        assert_eq!(eng.pet(201).unwrap().atk_stage, -1);
        assert_eq!(eng.pet(201).unwrap().spf_stage, -1);
    }

    // 2. Opponent holding buff:03031 (免疫弱化, onStateChange sub before -> final 0): blocks transferred debuff
    {
        let mut eng = make_engine();
        eng.attach_buff(201, 3031, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        {
            let lp = eng.pet_mut(101).unwrap();
            lp.anger = 100;
            lp.atk_stage = -2;
            eng.pet_mut(201).unwrap().atk_stage = 1;
        }
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10373, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().atk_stage, 0);
        assert_eq!(eng.pet(201).unwrap().atk_stage, 1, "免疫弱化必须拦截心灵转换转移过来的弱化");
    }

    // 3. Opponent holding buff:03032 (浑浊水域, 弱化翻倍): doubles transferred debuff
    {
        let mut eng = make_engine();
        eng.attach_buff(201, 3032, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        {
            let lp = eng.pet_mut(101).unwrap();
            lp.anger = 100;
            lp.atk_stage = -2;
            eng.pet_mut(201).unwrap().atk_stage = 1;
        }
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10373, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().atk_stage, -3, "弱化翻倍应将转移的 -2 物攻放大为 -4 (1 -> -3)");
    }

    // 4. Opponent holding buff:03121 (安抚, 无法强化, onStateChange add before -> final 0): must NOT block transferred debuff
    {
        let mut eng = make_engine();
        eng.attach_buff(201, 3121, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        {
            let lp = eng.pet_mut(101).unwrap();
            lp.anger = 100;
            lp.atk_stage = -2;
            eng.pet_mut(201).unwrap().atk_stage = 1;
        }
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10373, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().atk_stage, -1, "无法强化不得误拦截心灵转换的弱化转移");
    }

    // 5. skill:10741 (同感音调): opponent has 40音波值 but only 10 anger -> absorbs only actual clamped delta
    {
        let mut eng = make_engine();
        eng.attach_buff(201, 3050, AttachBuffOpts { point: Some(40), round: Some(3), ..Default::default() }, None);
        {
            let lp = eng.pet_mut(101).unwrap();
            lp.anger = 20;
            eng.pet_mut(201).unwrap().anger = 10;
        }
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10741, target_pid: 0 }, BattleAction::Pass).unwrap();
        let r1_logs: Vec<&str> = eng.logs.iter().filter(|l| l.round == 1).map(|l| l.text.as_str()).collect();
        let drained_line = r1_logs.iter().find(|t| t.contains("同感音调") && t.contains("sub 40")).copied();
        assert!(drained_line.is_some(), "logs={:?}", r1_logs);
        // Right pet had 10 + hurtAnger (<= 2 for 5000 mhp), drained to 0; left gained exact drained amount, not 40
        let gain_line = r1_logs.iter().find(|t| t.contains("同感音调") && t.contains("add ") && !t.contains("add 40")).copied();
        assert!(gain_line.is_some(), "同感音调应只吸收对手实际被扣除的怒气，而不是 40; logs={:?}", r1_logs);
    }

    // 6. Star Power (buff:03036 -> onPetAttr immuneSideEffect +1) decouples and blocks all 5 blue-orca 【💀】 side-effect skills
    {
        let setup = BattleSetup {
            seed: 20260101,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 29,
                    normal_skill_ids: Some(vec![10166, 10168, 10172, 10173]),
                    ultimate_skill_id: Some(10175),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10026]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        // Attach Star Power (3036) + sure-hit (3042)
        eng.attach_buff(101, 3036, AttachBuffOpts { round: Some(10), ..Default::default() }, None);
        eng.attach_buff(101, 3042, AttachBuffOpts { round: Some(10), ..Default::default() }, None);
        assert_eq!(eng.read_pet_attr(101, "immuneSideEffect").value, 1);

        // R1 & R2: 搏命一击 (10173, dealHurt recoil sideEffect=1) must deal 0 recoil to self
        let hp0 = eng.pet(101).unwrap().hp;
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10173, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, hp0, "星之力应通过 immuneSideEffect 免疫搏命一击的自损伤害");

        // R2 & R3: 硬甲冲顶 (10168, attachBuff 3001 sideEffect=1) consecutive hit must NOT attach buff 3001
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10168, target_pid: 0 }, BattleAction::Pass).unwrap();
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10168, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(
            eng.pet(101).unwrap().buffs.iter().all(|b| b.id != 3001 || b.removed),
            "星之力应免疫硬甲冲顶的 attachBuff(sideEffect=1) 受伤增加印记"
        );

        // R4 & R5: 疯狂连冲 (10172, changeAttr combo sub sideEffect=1) keeps 3 hits in both preview & execution
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10172, target_pid: 0 }, BattleAction::Pass).unwrap();
        let preview_combo = eng.get_view_state().teams[0].active.as_ref().unwrap().skills
            .iter().find(|s| s.id == 10172).unwrap().attrs.as_ref().unwrap().get("combo").unwrap().value;
        assert_eq!(preview_combo, 3, "星之力下疯狂连冲连续命中预览仍保持 3 连击");
        eng.remove_buff(101, 3036);
        let preview_combo_no_star = eng.get_view_state().teams[0].active.as_ref().unwrap().skills
            .iter().find(|s| s.id == 10172).unwrap().attrs.as_ref().unwrap().get("combo").unwrap().value;
        assert_eq!(preview_combo_no_star, 2, "移除星之力后疯狂连冲预览立即恢复为 2 连击");
    }
}

#[test]
fn yuesefu_biluo_dsl_mechanisms_and_small_patches() {
    use seer2_fight_core::fight_ui::build_skill_tips_html;

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let editor_data = manifest_dir.join("..").join("..").join("editor").join("client").join("data");
    let server_data = manifest_dir.join("..").join("config").join("dsl");
    let data_dir = if editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };
    let mut demo_val: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("demo.json")).unwrap(),
    )
    .unwrap();
    let mut static_val: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("static-config.json")).unwrap(),
    )
    .unwrap();

    // Inject synthetic static skills & buffs for testing all 6 new mechanisms + 4 small patches
    let sc_skills = static_val["skills"].as_array_mut().unwrap();
    for sk in [
        // 99001: Fire (type 4) physical 100 power (typeRate floor 175)
        serde_json::json!({ "id": 99001, "name": "王灵羽测试", "category": 1, "type1": 4, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99002: Opponent attaches poison (1003) to oppo
        serde_json::json!({ "id": 99002, "name": "外部施毒测试", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99003: Self attaches buff 3001 to self
        serde_json::json!({ "id": 99003, "name": "自身印记测试", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99004: Lowers oppo atkStage by 2
        serde_json::json!({ "id": 99004, "name": "弱化物攻测试", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99005: Heavy attack with stage=after lifesteal based on actualDamage
        serde_json::json!({ "id": 99005, "name": "化羽吸血测试", "category": 1, "type1": 1, "power": 250, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99006: Non-lethal recoil self-hurt
        serde_json::json!({ "id": 99006, "name": "日月祥光测试", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99007: Non-duplicate attachRandomNegativeBuff
        serde_json::json!({ "id": 99007, "name": "随机不良测试", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99008: Plain 100 power Fire attack (for typeRate inversion & absorb reflect)
        serde_json::json!({ "id": 99008, "name": "普通重击测试", "category": 1, "type1": 4, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
    ] {
        sc_skills.push(sk);
    }

    let sc_buffs = static_val["buffs"].as_array_mut().unwrap();
    for bf in [
        serde_json::json!({ "id": 99011, "name": "属性反转测试", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        serde_json::json!({ "id": 99012, "name": "朝宗锁场测试", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        serde_json::json!({ "id": 99013, "name": "受击统计测试", "elapse": 0, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        serde_json::json!({ "id": 99014, "name": "显式增益不可驱散", "elapse": 0, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set", "polarity": 1, "dispellable": 0, "copyable": 0 }),
        serde_json::json!({ "id": 19915, "name": "增益防驱散护膜", "elapse": 0, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        serde_json::json!({ "id": 19916, "name": "回合增益测试", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set", "polarity": 1 }),
        serde_json::json!({ "id": 99017, "name": "王权光环测试", "elapse": 0, "defaultRound": 1, "maxCount": 6, "maxPoint": 0, "roundMerge": "set", "countMerge": "add", "pointMerge": "add", "valueMerge": "set", "polarity": 1, "dispellable": 0, "copyable": 0 }),
        serde_json::json!({ "id": 99018, "name": "空步吸收反弹", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        serde_json::json!({ "id": 99019, "name": "北冥动态上限", "elapse": 1, "defaultRound": 3, "maxCount": 5, "maxPoint": 0, "roundMerge": "set", "countMerge": "add", "pointMerge": "add", "valueMerge": "set" }),
    ] {
        sc_buffs.push(bf);
    }

    // Inject DSL objects into demo.json
    let d_skills = demo_val["skills"].as_array_mut().unwrap();
    for sk in [
        serde_json::json!({
            "key": "skill:99001", "name": "王灵羽测试", "tips": "克制系数保底 175%",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "this", "attr": "typeRate", "phase": "modify" }, "code": "changeAttr(nlt, 175);" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99002", "name": "外部施毒测试", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "oppo.attachBuff(buff:01003, round = 3);" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99003", "name": "自身印记测试", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "self.attachBuff(buff:03001, round = 3);" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99004", "name": "弱化物攻测试", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "oppo.atkStage -= 2;" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99005", "name": "化羽吸血测试", "tips": "",
            "effects": [
                { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "after" }, "code": "if (eventDamage.actualDamage > 0) { self.hp += eventDamage.actualDamage / 2; }" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99006", "name": "日月祥光测试", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "dealHurt(self, self, 9999, recoil, nonLethal = 1);" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99007", "name": "随机不良测试", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "attachRandomNegativeBuff(oppo); attachRandomNegativeBuff(oppo);" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99008", "name": "普通重击测试", "tips": "",
            "effects": []
        }),
    ] {
        d_skills.push(sk);
    }

    let d_buffs = demo_val["buffs"].as_array_mut().unwrap();
    for bf in [
        serde_json::json!({
            "key": "buff:99011", "name": "属性反转测试", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "self", "attr": "typeRate", "phase": "modify" }, "code": "changeAttr(set, value = (cur) => cur <= 0 ? 200 : 10000 / cur);" }
            ]
        }),
        serde_json::json!({
            "key": "buff:99012", "name": "朝宗锁场测试", "tips": "",
            "effects": [
                { "hook": "onPetAttr", "args": { "target": "oppo", "attr": "canSwitch", "phase": "modify" }, "code": "changeAttr(set, 0);" }
            ]
        }),
        serde_json::json!({
            "key": "buff:99013", "name": "受击统计测试", "tips": "",
            "effects": [
                { "hook": "onDamageAttr", "args": { "target": "self", "direction": "taken", "channel": "any", "stage": "after" }, "code": "buff.vars.taken += eventDamage.actualDamage;" }
            ]
        }),
        serde_json::json!({ "key": "buff:99014", "name": "显式增益不可驱散", "tips": "", "effects": [] }),
        serde_json::json!({
            "key": "buff:19915", "name": "增益防驱散护膜", "tips": "",
            "effects": [
                { "hook": "onBuffChange", "args": { "target": "self", "when": "attach", "phase": "before", "attr": "dispellable" }, "code": "if (eventBuff.polarity > 0) { changeAttr(final, 0); }" }
            ]
        }),
        serde_json::json!({ "key": "buff:19916", "name": "回合增益测试", "tips": "", "effects": [] }),
        serde_json::json!({
            "key": "buff:99017", "name": "王权光环测试", "tips": "",
            "effects": [
                { "hook": "onPetAttr", "args": { "target": "selfTeam", "attr": "atk", "phase": "modify" }, "code": "changeAttr(add, buff.count * 40);" },
                { "hook": "onStateChange", "args": { "target": "oppoTeam", "attr": "alive", "op": "set", "phase": "after" }, "code": "if (eventTarget.alive == 0) { self.attachBuff(buff:99017, count = 1, countOp = add); }" },
                { "hook": "onPetChange", "args": { "target": "oppoTeam", "when": "out", "reason": "faint" }, "code": "buff.vars.faintOutPid = eventTarget.pid;" }
            ]
        }),
        serde_json::json!({
            "key": "buff:99018", "name": "空步吸收反弹", "tips": "",
            "effects": [
                { "hook": "onDamageAttr", "args": { "target": "self", "direction": "taken", "channel": "any", "stage": "absorb" }, "code": "changeAttr(sub, lazy = (cur) => { reflectHurt(cur); return { ok: true, value: cur }; });" }
            ]
        }),
        serde_json::json!({
            "key": "buff:99019", "name": "北冥动态上限", "tips": "",
            "effects": [
                { "hook": "onBuffChange", "args": { "target": "this", "when": "change", "phase": "before", "attr": "maxCount" }, "code": "if (self.hp < 500) { changeAttr(set, 2); }" }
            ]
        }),
    ] {
        d_buffs.push(bf);
    }

    demo_val["features"].as_array_mut().unwrap().push(serde_json::json!({
        "key": "feature:99021", "name": "约瑟王免疫外部印记测试", "tips": "",
        "effects": [
            { "hook": "onBuffChange", "args": { "target": "self", "when": "attach", "phase": "before", "attr": "blocked" }, "code": "if (eventBuff.sourcePid != self.pid && eventBuff.sourcePid > 0) { changeAttr(final, 1); }" }
        ]
    }));

    demo_val["emblems"].as_array_mut().unwrap().push(serde_json::json!({
        "key": "emblem:99031", "name": "碧珞金翅防互转测试", "tips": "",
        "effects": [
            { "hook": "onStateChange", "args": { "target": "self", "attr": "atk", "op": "sub", "phase": "after" }, "code": "if (eventStateChange.sourcePid != self.pid && eventStateChange.transferred == 0 && eventStateChange.amount > 0) { self.changeState(atk, add, eventStateChange.amount, transferred = 1); oppo.changeState(atk, sub, eventStateChange.amount, transferred = 1); }" }
        ]
    }));

    let (demo, store) = DslConfigStore::from_json_strs(
        &serde_json::to_string(&demo_val).unwrap(),
        &serde_json::to_string(&static_val).unwrap(),
    )
    .expect("from_json_strs failed");
    let compiled = Arc::new(CompiledWorkspace::compile(&demo).expect("compile failed"));
    let store = Arc::new(store);

    // --- Test #2: typeRate floor 175% + inversion + preview/tips sync ---
    {
        // Fire (monster 6) attacking Water (monster 3): base Fire->Water typeRate is 50%
        let setup = BattleSetup {
            seed: 101,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    normal_skill_ids: Some(vec![99001, 99008]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        let vs = eng.get_view_state();
        let skills = &vs.teams[0].active.as_ref().unwrap().skills;
        let sk_floor = skills.iter().find(|s| s.id == 99001).unwrap();
        let sk_plain = skills.iter().find(|s| s.id == 99008).unwrap();
        assert_eq!(sk_plain.attrs.as_ref().unwrap().get("typeRate").unwrap().value, 50);
        assert_eq!(sk_floor.attrs.as_ref().unwrap().get("typeRate").unwrap().value, 175);
        let tips = build_skill_tips_html(sk_floor);
        assert!(tips.contains("克制系数：175%（50%）"), "tips={}", tips);
        let floor_max = sk_floor.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        let plain_max = sk_plain.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        assert!(floor_max > plain_max * 3, "175% floor preview ({}) should exceed 3x of 50% ({})", floor_max, plain_max);

        // Execute 99001 and verify turn_record.type_rate == 175
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.arena.turn_records.last().unwrap().type_rate, 175);

        // Attach 属性反转 (99011): 50% -> 200% on sk_plain
        eng.attach_buff(101, 99011, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        let vs2 = eng.get_view_state();
        let sk_plain_inv = vs2.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99008).unwrap();
        assert_eq!(sk_plain_inv.attrs.as_ref().unwrap().get("typeRate").unwrap().value, 200);
    }

    // --- Test #3: canSwitch voluntary lock vs faint replacement ---
    {
        let setup = BattleSetup {
            seed: 102,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![
                    PetSetupInput { monster_id: 3, mhp: Some(100), hp: Some(100), normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                    PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![10023]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                ],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![99005]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        assert!(eng.get_view_state().teams[0].active.as_ref().unwrap().can_switch);
        eng.attach_buff(201, 99012, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        assert!(!eng.get_view_state().teams[0].active.as_ref().unwrap().can_switch);
        let switch_res = eng.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass);
        assert!(switch_res.is_err(), "canSwitch=0 must reject voluntary switch");

        // Kill 101 -> faint replacement MUST still be allowed
        eng.submit_round_actions(BattleAction::Pass, BattleAction::Skill { skill_id: 99005, target_pid: 0 }).unwrap();
        assert_eq!(eng.pet(101).unwrap().alive, 0);
        eng.submit_faint_switch(1, 102).expect("faint replacement must bypass canSwitch=0");
        assert_eq!(eng.active_pid(1), Some(102));
    }

    // --- Test #4: eventBuff.sourcePid & eventStateChange sourcePid/amount/transferred ---
    {
        let setup = BattleSetup {
            seed: 103,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    normal_skill_ids: Some(vec![99003, 99004]),
                    emblems: Some(vec![99031]),
                    feature_id: Some(99021),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    normal_skill_ids: Some(vec![99002, 99004]),
                    emblems: Some(vec![99031]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        // R1: Left attaches buff to self (allowed), Right tries to poison Left (blocked by feature 99021 via eventBuff.sourcePid)
        eng.submit_round_actions(
            BattleAction::Skill { skill_id: 99003, target_pid: 0 },
            BattleAction::Skill { skill_id: 99002, target_pid: 0 },
        )
        .unwrap();
        assert!(eng.pet(101).unwrap().buffs.iter().any(|b| b.id == 3001 && !b.removed), "self buff should pass sourcePid check");
        assert!(eng.pet(101).unwrap().buffs.iter().all(|b| b.id != 1003 || b.removed), "opponent buff must be blocked via eventBuff.sourcePid");

        // R2: Right lowers Left atkStage by 2; BOTH wear emblem 99031 -> transferred once without infinite bounce
        eng.submit_round_actions(
            BattleAction::Pass,
            BattleAction::Skill { skill_id: 99004, target_pid: 0 },
        )
        .unwrap();
        assert_eq!(eng.pet(101).unwrap().atk_stage, 0, "碧珞金翅应抵消对手施加的弱化");
        assert_eq!(eng.pet(201).unwrap().atk_stage, -2, "碧珞金翅应单次转移给对手且不被 transferred=1 反弹");
    }

    // --- Test #5: onDamageAttr(stage=after) + clamped actualDamage (dealt & taken) ---
    {
        let setup = BattleSetup {
            seed: 104,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(1000),
                    hp: Some(500),
                    normal_skill_ids: Some(vec![99005]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![
                    PetSetupInput { monster_id: 3, mhp: Some(500), hp: Some(120), normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                    PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![10023]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                ],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.attach_buff(201, 99013, AttachBuffOpts::default(), None);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99005, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().alive, 0);
        // actualDamage must be clamped to 120 (not overkill), so attacker heals 120 / 2 = 60 -> 560 HP
        assert_eq!(eng.pet(101).unwrap().hp, 560, "stage=after 吸血应按实际掉血 120 的一半回血 60");
        let taken_val = eng.pet(201).unwrap().buffs.iter().find(|b| b.id == 99013).unwrap().vars.get("taken").copied().unwrap_or(0);
        assert_eq!(taken_val, 120, "受击方 stage=after 应读到 actualDamage=120");
    }

    // --- Test #6: Buff meta polarity / dispellable / copyable (null default, static override, dynamic hook override) ---
    {
        let setup = BattleSetup {
            seed: 105,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput { monster_id: 3, normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![10023]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.attach_buff(101, 1003, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng.attach_buff(101, 3001, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng.attach_buff(101, 99014, AttachBuffOpts::default(), None);
        // First attach 19916 without protector -> default dispellable=1, copyable=1 (id in 2000..19999, elapse=1)
        eng.attach_buff(201, 19916, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        // Attach protector 19915 to 101, then attach 19916 -> dynamic hook overrides dispellable -> 0 while copyable stays 1
        eng.attach_buff(101, 19915, AttachBuffOpts::default(), None);
        eng.attach_buff(101, 19916, AttachBuffOpts { round: Some(3), ..Default::default() }, None);

        let vs = eng.get_view_state();
        let buffs = &vs.teams[0].active.as_ref().unwrap().buffs;
        let b1003 = buffs.iter().find(|b| b.id == 1003).unwrap();
        assert_eq!((b1003.polarity, b1003.dispellable, b1003.copyable), (-1, 1, 0));
        let b3001 = buffs.iter().find(|b| b.id == 3001).unwrap();
        assert_eq!((b3001.polarity, b3001.dispellable, b3001.copyable), (0, 1, 1));
        let b99014 = buffs.iter().find(|b| b.id == 99014).unwrap();
        assert_eq!((b99014.polarity, b99014.dispellable, b99014.copyable), (1, 0, 0));
        let b19916_plain = vs.teams[1].active.as_ref().unwrap().buffs.iter().find(|b| b.id == 19916).unwrap();
        assert_eq!((b19916_plain.polarity, b19916_plain.dispellable, b19916_plain.copyable), (1, 1, 1));
        let b19916_prot = buffs.iter().find(|b| b.id == 19916).unwrap();
        assert_eq!((b19916_prot.polarity, b19916_prot.dispellable, b19916_prot.copyable), (1, 0, 1));
    }

    // --- Test #7: Team aura (selfTeam / oppoTeam / eventTarget) from benched & fainted owner ---
    {
        let setup = BattleSetup {
            seed: 106,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![
                    PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![99005]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                    PetSetupInput { monster_id: 3, normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                ],
            },
            right_team: SideSetupInput {
                pets: vec![
                    PetSetupInput { monster_id: 3, mhp: Some(100), hp: Some(100), normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                    PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![10023]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                ],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        let base_atk = eng.read_pet_attr(101, "atk").value;
        // Attach 王权 (99017) to BENCHED pet 102
        eng.attach_buff(102, 99017, AttachBuffOpts { count: Some(1), ..Default::default() }, None);
        assert_eq!(eng.read_pet_attr(101, "atk").value, base_atk + 40, "备战精灵的 selfTeam 光环应加成在场队友物攻");

        // Kill enemy 201 -> benched 102's onStateChange(oppoTeam, alive, set, after) immediately stacks 99017 to count=2
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99005, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(102).unwrap().buffs.iter().find(|b| b.id == 99017).unwrap().count, 2);
        assert_eq!(eng.read_pet_attr(101, "atk").value, base_atk + 80);

        // Faint-switching enemy 201 -> 202 fires onPetChange(oppoTeam, out, faint) on benched 102 with eventTarget.pid == 201
        eng.submit_faint_switch(2, 202).unwrap();
        assert_eq!(
            eng.pet(102).unwrap().buffs.iter().find(|b| b.id == 99017).unwrap().vars.get("faintOutPid").copied(),
            Some(201),
            "备战精灵的 onPetChange(oppoTeam, out, faint) 应读到 eventTarget.pid == 201"
        );

        // Even if 102 is fainted (alive=0), team aura persists
        eng.pet_mut(102).unwrap().alive = 0;
        eng.invalidate_attr_cache();
        assert_eq!(eng.read_pet_attr(101, "atk").value, base_atk + 80, "阵亡队友持有的全队光环仍持续生效");
    }

    // --- Test 4 Small Patches: nonLethal, reflectHurt in absorb, attachRandomNegativeBuff no-dup, maxCount on change ---
    {
        let setup = BattleSetup {
            seed: 107,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(1000),
                    hp: Some(800),
                    normal_skill_ids: Some(vec![99006, 99007, 99008]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(1000),
                    hp: Some(1000),
                    normal_skill_ids: Some(vec![10001]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();

        // P1: nonLethal=1 leaves 1 HP
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99006, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 1);
        assert_eq!(eng.pet(101).unwrap().alive, 1);

        // Restore HP for P2 (reflectHurt in stage=absorb)
        eng.pet_mut(101).unwrap().hp = 800;
        eng.attach_buff(201, 99018, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        let right_hp_before = eng.pet(201).unwrap().hp;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99008, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().hp, right_hp_before, "absorb 吸收伤害后受击方应 0 掉血");
        assert!(eng.pet(101).unwrap().hp < 800, "stage=absorb 调用 reflectHurt 应成功反弹伤害给攻击方");

        // P3: attachRandomNegativeBuff twice attaches 2 distinct negative buffs (1000..=1999)
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99007, target_pid: 0 }, BattleAction::Pass).unwrap();
        let neg_ids: Vec<i32> = eng
            .pet(201)
            .unwrap()
            .buffs
            .iter()
            .filter(|b| !b.removed && (1000..=1999).contains(&b.id))
            .map(|b| b.id)
            .collect();
        assert_eq!(neg_ids.len(), 2, "两次 attachRandomNegativeBuff 应施加 2 个不重复不良印记: {:?}", neg_ids);
        assert_ne!(neg_ids[0], neg_ids[1]);

        // P4: maxCount on buff refresh (when=change) clamps existing count
        eng.pet_mut(101).unwrap().hp = 800;
        eng.attach_buff(101, 99019, AttachBuffOpts { count: Some(4), round: Some(3), ..Default::default() }, None);
        assert_eq!(eng.pet(101).unwrap().buffs.iter().find(|b| b.id == 99019).unwrap().count, 4);
        eng.pet_mut(101).unwrap().hp = 300;
        eng.attach_buff(101, 99019, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        assert_eq!(
            eng.pet(101).unwrap().buffs.iter().find(|b| b.id == 99019).unwrap().count,
            2,
            "刷新已有印记时应以 when=change 重算 maxCount 并将超限层数同步截断为 2"
        );
    }
}
