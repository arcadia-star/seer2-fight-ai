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
    assert_eq!(compiled.extended_functions.len(), 26);
    assert_eq!(compiled.skills.len(), 8658);
    assert_eq!(compiled.buffs.len(), 373);
    assert_eq!(compiled.systems.len(), 21);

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
                { "hook": "onDamageAttr", "args": { "target": "self", "direction": "taken", "channel": "any", "stage": "absorb" }, "code": "changeAttr(sub, lazy = (cur) => { dealHurt(self, oppo, cur, reflect); return { ok: true, value: cur }; });" }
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

    // --- Test 4 Small Patches: nonLethal, dealHurt(reflect) in absorb, attachRandomNegativeBuff no-dup, maxCount on change ---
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
                    // Neutral target avoids type-specific immunity in the enlarged random negative pool.
                    monster_id: 10,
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

        // Restore HP for P2 (dealHurt(reflect) in stage=absorb)
        eng.pet_mut(101).unwrap().hp = 800;
        eng.attach_buff(201, 99018, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        let right_hp_before = eng.pet(201).unwrap().hp;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99008, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().hp, right_hp_before, "absorb 吸收伤害后受击方应 0 掉血");
        assert!(eng.pet(101).unwrap().hp < 800, "stage=absorb 调用 dealHurt(..., reflect) 应成功反弹伤害给攻击方");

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

#[test]
fn yuesefu_king_999_full_design_effects_runtime() {
    use seer2_fight_core::fight_ui::build_skill_tips_html;

    let (store, compiled) = load_real_workspace();
    let m999 = store.monster(999, None);
    assert_eq!(m999.name, "约瑟王");
    assert_eq!(m999.type1, 19);
    assert_eq!(m999.feature_id, 1355);
    assert_eq!(m999.emblem_id, 300355);
    assert_eq!(m999.emblem2_id, 700191);
    assert_eq!(m999.move_ids.len(), 21);

    // 1. Benched 约瑟王: onGameStart grants 王权 (11474) -> boosts active ally all 5 stats +40;
    //    Switch-in raises 约瑟王 anger to 35 (设计效果); killing enemy stacks 王权 to 2 (+80) & grants 沙魄 (3666).
    {
        let setup = BattleSetup {
            seed: 99901,
            weather_id: 20001,
            left_team: SideSetupInput {
                pets: vec![
                    PetSetupInput {
                        monster_id: 3,
                        normal_skill_ids: Some(vec![10001]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 999,
                        normal_skill_ids: Some(vec![14327, 17167, 17165, 14332]),
                        ultimate_skill_id: Some(17168),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                pets: vec![
                    PetSetupInput {
                        monster_id: 999,
                        mhp: Some(100),
                        hp: Some(100),
                        normal_skill_ids: Some(vec![14324]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 6,
                        mhp: Some(5000),
                        hp: Some(5000),
                        normal_skill_ids: Some(vec![10023]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                ],
            },
            record_timeline: false,
        };
        // Baseline ally 101 atk without 约瑟王
        let mut base_eng = BattleEngine::from_setup(
            Arc::clone(&store),
            Arc::clone(&compiled),
            None,
            BattleSetup {
                seed: 99901,
                weather_id: 0,
                left_team: SideSetupInput {
                    pets: vec![PetSetupInput {
                        monster_id: 3,
                        normal_skill_ids: Some(vec![10001]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    }],
                },
                right_team: SideSetupInput {
                    pets: vec![PetSetupInput {
                        monster_id: 6,
                        normal_skill_ids: Some(vec![10023]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    }],
                },
                record_timeline: false,
            },
        )
        .unwrap();
        let base_atk = base_eng.read_pet_attr(101, "atk").value;
        let base_spd = base_eng.read_pet_attr(101, "spd").value;

        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        // Auto-equipped both emblems [300355, 700191]
        assert_eq!(eng.pet(102).unwrap().emblems, vec![300355, 700191]);
        // Benched 102 holds 王权 (11474, count=1) from onGameStart -> active ally 101 gets +40 all stats
        assert_eq!(eng.pet(102).unwrap().buffs.iter().find(|b| b.id == 11474).unwrap().count, 1);
        assert_eq!(eng.read_pet_attr(101, "atk").value, base_atk + 40);
        assert_eq!(eng.read_pet_attr(101, "spd").value, base_spd + 40);

        // Switch 约瑟王 (102) in -> feature:1355 raises anger to 35 (设计效果)
        eng.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(102).unwrap().anger >= 35, "约瑟王上场怒气不低于 35 点");

        // Preview 王灵羽蔑宙 (17168) against 精灵王 (type 19 -> base 75% floored to 175%)
        let vs = eng.get_view_state();
        let ult = vs.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 17168).unwrap();
        assert_eq!(ult.attrs.as_ref().unwrap().get("typeRate").unwrap().base, 75);
        assert_eq!(ult.attrs.as_ref().unwrap().get("typeRate").unwrap().value, 175);
        assert!(build_skill_tips_html(ult).contains("克制系数：175%（75%）"));

        // Use 捕获灵魂 (14327) to KO 201 -> 王权 stacks to 2 (+80), 沙魄 (3666) gained and NOT consumed same turn
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14327, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().alive, 0);
        assert_eq!(eng.pet(102).unwrap().buffs.iter().find(|b| b.id == 11474).unwrap().count, 2);
        assert!(eng.pet(102).unwrap().buffs.iter().any(|b| b.id == 3666 && !b.removed), "击败对手应获得沙魄且本回合不消耗");
        assert!(eng.pet(102).unwrap().anger >= 35, "施放技能后怒气仍不低于 35");

        eng.submit_faint_switch(2, 202).unwrap();
        // Next skill (王灵羽蔑宙 17168) consumes 沙魄 on turn end, clears weather (20001 -> 0), anger stays >= 35
        eng.pet_mut(102).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 17168, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.arena.weather_id, 0, "王灵羽蔑宙应清除环境");
        assert!(eng.pet(102).unwrap().buffs.iter().all(|b| b.id != 3666 || b.removed), "下一次出招后沙魄应消耗");
        assert!(eng.pet(102).unwrap().anger >= 35, "释放 100 怒气必杀后怒气仍不低于 35");

        // Switch 约瑟王 out -> ally 101 still gets +80 from 王权 (count=2) while 约瑟王 is alive
        eng.submit_round_actions(BattleAction::Switch { to_pid: 101 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.read_pet_attr(101, "atk").value, base_atk + 80);

        // Once 约瑟王 faints (alive=0), 王权 stops buffing teammates
        eng.pet_mut(102).unwrap().alive = 0;
        eng.invalidate_attr_cache();
        assert_eq!(eng.read_pet_attr(101, "atk").value, base_atk, "约瑟王阵亡后王权不再提供全队加成");
    }

    // 2. Feature 1355 (blocks opponent buffs), 王者血衣 (3468), 王者血逆 (14322), 王者沦陷/地陷 (3620),
    //    银月印记 (3688), 灵翼空步/空步 (3679), 逆世星阵+王者纹章 (14332), 普世度天 (11472), 圣撼天阵 (11473), 殊世惊宇 (11471)
    {
        let setup = BattleSetup {
            seed: 99902,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![
                    PetSetupInput {
                        monster_id: 999,
                        mhp: Some(1000),
                        hp: Some(600),
                        normal_skill_ids: Some(vec![14319, 14321, 14322, 14326, 14329, 14330, 14332, 17164, 17165, 17167]),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 3,
                        normal_skill_ids: Some(vec![10001]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10023, 10026]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        assert_eq!(eng.pet(101).unwrap().anger, 35, "开局在场约瑟王怒气为 35 点（设计效果）");

        // Opponent cannot attach buff to 约瑟王 (feature:1355)
        eng.attach_buff(101, 1003, AttachBuffOpts { round: Some(3), ..Default::default() }, Some(201));
        assert!(eng.pet(101).unwrap().buffs.iter().all(|b| b.id != 1003 || b.removed), "对手施加状态被特性 1355 拦截");

        // 王者血衣 (14321): 1st use grants 血衣 point=600; 2nd use removes 血衣 and drops HP to 1
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14321, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().buffs.iter().find(|b| b.id == 3468 && !b.removed).unwrap().point, 600);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14321, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(101).unwrap().buffs.iter().all(|b| b.id != 3468 || b.removed));
        assert_eq!(eng.pet(101).unwrap().hp, 1, "血衣结束时体力降至 1 点");

        // Restore HP and test 王者血逆 (14322): refills anger to 100 and deducts missing HP
        eng.pet_mut(101).unwrap().hp = 500;
        eng.pet_mut(101).unwrap().anger = 35;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14322, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().anger, 100);
        assert_eq!(eng.pet(101).unwrap().hp, 450, "35+15(攻击命中回怒)=50 -> 补 50 怒气，扣除 50 体力 (500->450)");

        // 王者沦陷 (14326 设计效果): applies 地陷 (3620), blocks opponent attack on NEXT round; consecutive use fails
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14326, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(201).unwrap().buffs.iter().any(|b| b.id == 3620 && !b.removed));
        let hp_before_blocked = eng.pet(101).unwrap().hp;
        eng.pet_mut(201).unwrap().anger = 100;
        eng.submit_round_actions(
            BattleAction::Skill { skill_id: 14326, target_pid: 0 },
            BattleAction::Skill { skill_id: 10023, target_pid: 0 },
        )
        .unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, hp_before_blocked, "地陷下回合应使对手攻击技能无效");
        // Consecutive use on R5 must NOT refresh 3620 -> expired after R5 round end
        assert!(eng.pet(201).unwrap().buffs.iter().all(|b| b.id != 3620 || b.removed), "王者沦陷连续使用无效");

        // 普世度天 (17165 -> 11472 设计效果): no boost, no regen, -25% dealt attack damage
        eng.submit_round_actions(BattleAction::Skill { skill_id: 17165, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(201).unwrap().buffs.iter().any(|b| b.id == 11472 && !b.removed));
        eng.pet_mut(201).unwrap().hp = 3000;
        eng.change_pet_state(201, "atk", "add", 2.0, 0);
        eng.change_pet_state(201, "hp", "add", 500.0, 0);
        assert_eq!(eng.pet(201).unwrap().atk_stage, 0, "普世度天禁止强化");
        assert_eq!(eng.pet(201).unwrap().hp, 3000, "普世度天禁止恢复体力");
        eng.pet_mut(101).unwrap().hp = 800;
        let lost_ps = eng.deal_hurt(Some(201), Some(101), 200.0, "attack", 0, None, 0, 0, 0, 0, 0, 0);
        assert_eq!(lost_ps, 150, "普世度天（设计效果）应使对手造成攻击伤害降低 25% (200 -> 150)");
        eng.remove_buff(201, 11472);

        // 圣撼天阵 (17167 -> 11473): heals 30 HP at round end, caps taken attack damage at 260
        eng.pet_mut(101).unwrap().hp = 500;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 17167, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 530, "圣撼天阵回合结束恢复 30 点体力");
        let lost = eng.deal_hurt(Some(201), Some(101), 500.0, "attack", 0, None, 0, 0, 0, 0, 0, 0);
        assert_eq!(lost, 260, "圣撼天阵受到攻击伤害不超过 260 点");

        // 灵翼空步 (14330 -> 3679 空步): stage=absorb blocks & reflects 35% of taken damage
        eng.remove_buff(101, 11473);
        eng.pet_mut(101).unwrap().hp = 800;
        eng.pet_mut(201).unwrap().hp = 4000;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14330, target_pid: 0 }, BattleAction::Pass).unwrap();
        // Attach fresh 3679 to test absorb+reflect directly before round end
        eng.attach_buff(101, 3679, AttachBuffOpts { round: Some(1), ..Default::default() }, Some(101));
        let lost_kb = eng.deal_hurt(Some(201), Some(101), 200.0, "attack", 0, None, 0, 0, 0, 0, 0, 0);
        assert_eq!(lost_kb, 130, "空步在 absorb 阶段抵挡 35% (200 -> 130)");
        assert_eq!(eng.pet(201).unwrap().hp, 3930, "空步反弹 35% (70 点) 伤害给攻击方");

        // 逆世星阵 (14332) + 王者纹章 (300355): two hits inflict 2 distinct negative buffs
        eng.pet_mut(201).unwrap().buffs.clear();
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14332, target_pid: 0 }, BattleAction::Pass).unwrap();
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14332, target_pid: 0 }, BattleAction::Pass).unwrap();
        let neg_ids: Vec<i32> = eng
            .pet(201)
            .unwrap()
            .buffs
            .iter()
            .filter(|b| !b.removed && (1000..=1999).contains(&b.id))
            .map(|b| b.id)
            .collect();
        assert_eq!(neg_ids.len(), 2, "王者纹章下两次逆世星阵应施加 2 种不同不良: {:?}", neg_ids);
        assert_ne!(neg_ids[0], neg_ids[1]);

        // 生命通道 (14319): fixed damage and heal must use the exact same post-attack oppo.hp snapshot
        eng.pet_mut(201).unwrap().buffs.clear();
        eng.pet_mut(101).unwrap().hp = 400;
        eng.pet_mut(201).unwrap().hp = 1000;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14319, target_pid: 0 }, BattleAction::Pass).unwrap();
        let fixed_dmg = eng
            .arena
            .event_records
            .iter()
            .rev()
            .find(|r| r.channel == "fixed" && r.target_pid == 201)
            .map(|r| r.damage)
            .unwrap_or(0);
        assert!(fixed_dmg > 0, "生命通道应造成附加固定伤害");
        assert_eq!(eng.pet(101).unwrap().hp, 400 + fixed_dmg, "生命通道回血量应严格等于附加固定伤害 ({})", fixed_dmg);

        // 沙魄 (3666): blocked turn (did not act, hit=-1) must NOT consume 沙魄; normal turn consumes it
        eng.pet_mut(201).unwrap().hp = 3000;
        eng.attach_buff(101, 3666, AttachBuffOpts::default(), Some(101));
        eng.attach_buff(101, 4, AttachBuffOpts { round: Some(1), ..Default::default() }, Some(101));
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14322, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(101).unwrap().buffs.iter().any(|b| b.id == 3666 && !b.removed), "行动被拦截（未出招）不应消耗沙魄");
        eng.remove_buff(101, 4);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14322, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(101).unwrap().buffs.iter().all(|b| b.id != 3666 || b.removed), "实际出招后应消耗沙魄");

        // 银月印记 (14329 -> 3688): heals 25% mhp, passes 70% evasion to next switched-in ally for 1 round
        eng.pet_mut(101).unwrap().hp = 500;
        eng.pet_mut(101).unwrap().accuracy_stage = 6;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14329, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 750, "银月印记恢复 25% 最大体力 (500 -> 750)");
        assert_eq!(eng.read_pet_attr(101, "evasionRate").value, 0, "未换场前不给自身闪避");
        eng.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        // Switch ran at start of round and round ended -> 3688 granted +70 during that round and expired on round end!
        assert!(eng.pet(102).unwrap().buffs.iter().all(|b| b.id != 3688 || b.removed), "银月印记第一回合结束后应自动移除");
    }
}

#[test]
fn kados_248_multi_move_side_effects_revive_and_emblem() {
    let (store, compiled) = load_real_workspace();
    let setup = BattleSetup {
        seed: 24801,
        weather_id: 0,
        left_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 248,
                mhp: Some(1000),
                hp: Some(1000),
                normal_skill_ids: Some(vec![11538, 11530, 11531, 11533, 11535, 11541, 11529, 11537]),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            pets: vec![PetSetupInput {
                monster_id: 6,
                mhp: Some(10000),
                hp: Some(10000),
                normal_skill_ids: Some(vec![10023]),
                emblems: Some(vec![]),
                feature_id: Some(0),
                ..Default::default()
            }],
        },
        record_timeline: true,
    };
    let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
    assert_eq!(eng.pet(101).unwrap().emblems, vec![300122], "卡多斯默认佩戴 劲风 (300122)");

    // R1: Use 预知未来 (11538) -> attaches permanent buff 3300 (elapse=0)
    eng.pet_mut(101).unwrap().anger = 100;
    eng.submit_round_actions(BattleAction::Skill { skill_id: 11538, target_pid: 0 }, BattleAction::Pass).unwrap();
    assert!(eng.pet(101).unwrap().buffs.iter().any(|b| b.id == 3300 && !b.removed), "预知未来使用后永久保留直至下一次攻击");

    // Preview 风切 (11530) under 预知未来: moveCount=2, accuracy=1
    let vs = eng.get_view_state();
    let fengqie = vs.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 11530).unwrap();
    assert_eq!(fengqie.attrs.as_ref().unwrap().get("moveCount").unwrap().value, 2);
    assert_eq!(fengqie.attrs.as_ref().unwrap().get("accuracy").unwrap().value, 1);

    // R2: Use 风切 (11530) under 预知未来:
    // - Executes 2 Moves inside 1 Turn
    // - Move 1 does NOT weaken def; Move 2 immediately triggers "连续使用2次弱化对手物防1级"!
    // - Anger hit reward (+15) granted AT MOST ONCE per turn (80 - 20 cost + 15 hit + 15 roundEnd = 90, NOT 100!)
    // - FightUI produces ONLY ONE Move frame with 2 damages [d1, d2]
    // - Buff 3300 is consumed on TurnEnd after the attack!
    eng.pet_mut(101).unwrap().anger = 60;
    let timeline_before = eng.ui_timeline.len();
    eng.submit_round_actions(BattleAction::Skill { skill_id: 11530, target_pid: 0 }, BattleAction::Pass).unwrap();
    assert_eq!(eng.pet(201).unwrap().def_stage, -1, "预知未来下风切第 2 次 Move 应立即触发连续使用 2 次弱化对手物防 1 级");
    assert_eq!(eng.pet(101).unwrap().anger, 70, "60 - 20(技能) + 15(每Turn至多一次命中回怒) + 15(回合结束) = 70");
    assert!(eng.pet(101).unwrap().buffs.iter().all(|b| b.id != 3300 || b.removed), "攻击后预知未来应被消耗");
    assert_eq!(eng.get_pet_var(101, "emblemDmgCount"), 2, "劲风纹章记录了 2 次造成攻击伤害");
    let new_move_frames: Vec<_> = eng.ui_timeline[timeline_before..]
        .iter()
        .filter_map(|ev| match ev {
            seer2_fight_core::view::UiTimelineEvent::Move { damages, .. } => Some(damages.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(new_move_frames.len(), 1, "1 个 Turn 连续 2 次 Move 只应生成 1 帧 FightUI 动画");
    assert_eq!(new_move_frames[0].len(), 2, "单帧 FightUI 动画应携带 2 次 Move 各自的伤害数字");
    assert!(eng.logs.iter().any(|l| l.text.contains("第 1/2 次行动") || l.text.contains("连续行动 2 次")), "日志应说明多次行动");
    assert!(!eng.logs.iter().any(|l| l.text.contains("（连击 1）")), "连击为 1 时日志不应冗余标注连击 1");

    // R3: Use 强劲风刃 (11541): 1st use power=150; R4 consecutive without 预知未来: power=75 (sideEffect=1)
    assert_eq!(eng.read_skill_attr(101, 11541, "power", true).value, 150);
    eng.pet_mut(101).unwrap().accuracy_stage = 6;
    eng.submit_round_actions(BattleAction::Skill { skill_id: 11541, target_pid: 0 }, BattleAction::Pass).unwrap();
    assert_eq!(eng.read_skill_attr(101, 11541, "power", true).value, 75, "无预知未来时连续使用强劲风刃触发 -75 威力负作用 (150->75)");
    assert_eq!(eng.read_skill_attr(101, 11533, "combo", true).value, 2);

    // R4: Use 预知未来 again -> 强劲风刃 ignores -75 penalty, AND test feature:1122 预知 revive once!
    eng.submit_round_actions(BattleAction::Skill { skill_id: 11538, target_pid: 0 }, BattleAction::Pass).unwrap();
    // 1st lethal hit while holding 3300 -> revives to 25% mhp (250), keeps alive=1, sets vars.revived=1
    let lost1 = eng.deal_hurt(Some(201), Some(101), 9999.0, "attack", 0, None, 0, 0, 0, 0, 0, 0);
    assert_eq!(lost1, 0, "特性 1122 在 survive 阶段截断致死打击");
    assert_eq!(eng.pet(101).unwrap().alive, 1);
    assert_eq!(eng.pet(101).unwrap().hp, 250, "复活恢复最大体力 25% (1000 -> 250)");
    assert_eq!(eng.get_pet_var(101, "revived"), 1);
    // 2nd lethal hit -> cannot revive twice -> faints!
    let lost2 = eng.deal_hurt(Some(201), Some(101), 9999.0, "attack", 0, None, 0, 0, 0, 0, 0, 0);
    assert_eq!(lost2, 250);
    assert_eq!(eng.pet(101).unwrap().alive, 0, "特性 1122 整场战斗只能复活 1 次");
}

#[test]
fn p0_p1_first500_dsl_mechanisms() {
    use seer2_fight_core::PartialStatBlock;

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

    // Inject synthetic static skills & buffs for P0-1..P0-4 and P1-1..P1-4
    let sc_skills = static_val["skills"].as_array_mut().unwrap();
    for sk in [
        // 99102: ignoreShield attack with piercedShield +50% damage boost
        serde_json::json!({ "id": 99102, "name": "破盾测试技", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99104: weather change skill (sets weatherId to 20002)
        serde_json::json!({ "id": 99104, "name": "切天气测试技", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99106: 2-move skill with base anger 30 discounted to 20, records angerCost
        serde_json::json!({ "id": 99106, "name": "耗怒记录测试技", "category": 1, "type1": 1, "power": 60, "anger": 30, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99107: tagged skill ["weakPoint", "sound"]
        serde_json::json!({ "id": 99107, "name": "标签测试技", "category": 1, "type1": 1, "power": 80, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0, "tags": ["weakPoint", "sound"] }),
        // 99108: guaranteed crit skill for criticalDamageRate test
        serde_json::json!({ "id": 99108, "name": "必暴测试技", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 100, "priority": 0 }),
        // 99109: reads numbersId, totalIv(self), and isShieldBuff(...)
        serde_json::json!({ "id": 99109, "name": "图鉴个体护盾探测技", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
    ] {
        sc_skills.push(sk);
    }

    let sc_buffs = static_val["buffs"].as_array_mut().unwrap();
    for bf in [
        // 4901: in 4000..4999, shield = null -> default shield = 1
        serde_json::json!({ "id": 4901, "name": "默认护盾测试", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        // 4902: in 4000..4999, explicit shield = 0
        serde_json::json!({ "id": 4902, "name": "显式非盾测试", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set", "shield": 0 }),
        // 99101: outside 4000..4999, explicit shield = 1 (absorbs attack damage unless ignoreShield)
        serde_json::json!({ "id": 99101, "name": "外区护盾测试", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set", "shield": 1 }),
        // 99103: locks weather (canChangeWeather = 0)
        serde_json::json!({ "id": 99103, "name": "锁天测试印记", "elapse": 0, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        // 99105: reads outgoing self.anger on switch-out (before deferred system:401)
        serde_json::json!({ "id": 99105, "name": "幻灵传怒测试", "elapse": 0, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        // 99110: ordinary timed buff (elapse=1, defaultRound=1)
        serde_json::json!({ "id": 99110, "name": "可永续测试印记", "elapse": 1, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        // 99111: converts buff 99110 to permanent (elapse=0) & dynamic shield=1 on attach, records end snapshot
        serde_json::json!({ "id": 99111, "name": "永续与动态护盾测试", "elapse": 0, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
        // 99112: boosts criticalDamageRate to 300
        serde_json::json!({ "id": 99112, "name": "暴伤提升测试", "elapse": 0, "defaultRound": 1, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
    ] {
        sc_buffs.push(bf);
    }

    let d_skills = demo_val["skills"].as_array_mut().unwrap();
    for sk in [
        serde_json::json!({
            "key": "skill:99102", "name": "破盾测试技", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "this", "attr": "ignoreShield", "phase": "modify" }, "code": "changeAttr(set, 1);" },
                { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "calculate" }, "code": "if (eventDamage.piercedShield > 0) { changeAttr(mul, 2); }" },
                { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "after" }, "code": "self.vars.lastPierced = eventDamage.piercedShield;" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99104", "name": "切天气测试技", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "arena.weatherId = 20002;" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99106", "name": "耗怒记录测试技", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "this", "attr": "anger", "phase": "modify" }, "code": "changeAttr(sub, 10);" },
                { "hook": "onSkillAttr", "args": { "target": "this", "attr": "moveCount", "phase": "modify" }, "code": "changeAttr(set, 2);" },
                { "hook": "onMoveEnd", "args": { "target": "this" }, "code": "if (arena.currentMoveRecord.moveIndex == 1) { self.vars.m1TurnCost = arena.currentTurnRecord.angerCost; self.vars.m1MoveCost = arena.currentMoveRecord.angerCost; } else { self.vars.m2TurnCost = arena.currentTurnRecord.angerCost; self.vars.m2MoveCost = arena.currentMoveRecord.angerCost; }" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99107", "name": "标签测试技", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "this", "attr": "power", "phase": "modify" }, "code": "if (skill.hasTag(\"weakPoint\") && eventSkill.hasTag(\"weakPoint\") && config.skill(skill.id).hasTag(\"sound\") && !skill.hasTag(\"missing\")) { changeAttr(add, 50); }" },
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "if (skill.hasTag(\"weakPoint\") && currentAction.hasTag(\"sound\") && currentAction.tags.length == 2) { self.vars.tagOk = 1; }" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99108", "name": "必暴测试技", "tips": "",
            "effects": []
        }),
        serde_json::json!({
            "key": "skill:99109", "name": "图鉴个体护盾探测技", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "self.vars.numId = config.monster(self.monsterId).numbersId; self.vars.totIv = totalIv(self); self.vars.s4901 = isShieldBuff(buff:04901) ? 1 : 0; self.vars.s4902 = isShieldBuff(buff:04902) ? 1 : 0; self.vars.s99101 = isShieldBuff(buff:99101) ? 1 : 0; self.vars.s3468 = isShieldBuff(buff:03468) ? 1 : 0; self.vars.s3028 = isShieldBuff(buff:03028) ? 1 : 0; self.vars.s3001 = isShieldBuff(buff:03001) ? 1 : 0;" }
            ]
        }),
    ] {
        d_skills.push(sk);
    }

    let d_buffs = demo_val["buffs"].as_array_mut().unwrap();
    for bf in [
        serde_json::json!({ "key": "buff:04901", "name": "默认护盾测试", "tips": "", "effects": [] }),
        serde_json::json!({ "key": "buff:04902", "name": "显式非盾测试", "tips": "", "effects": [] }),
        serde_json::json!({
            "key": "buff:99101", "name": "外区护盾测试", "tips": "",
            "effects": [
                { "hook": "onDamageAttr", "args": { "target": "self", "direction": "taken", "channel": "attack", "stage": "shield" }, "code": "if (eventDamage.ignoreShield == 0) { changeAttr(sub, 50); }" }
            ]
        }),
        serde_json::json!({
            "key": "buff:99103", "name": "锁天测试印记", "tips": "",
            "effects": [
                { "hook": "onPetAttr", "args": { "target": "self", "attr": "canChangeWeather", "phase": "modify" }, "code": "changeAttr(set, 0);" }
            ]
        }),
        serde_json::json!({
            "key": "buff:99105", "name": "幻灵传怒测试", "tips": "",
            "effects": [
                { "hook": "onPetChange", "args": { "target": "self", "when": "out", "reason": "switch" }, "code": "self.vars.savedAnger = self.anger; if (eventPetChange.next != null) { eventPetChange.next.anger += self.anger; }" }
            ]
        }),
        serde_json::json!({ "key": "buff:99110", "name": "可永续测试印记", "tips": "", "effects": [] }),
        serde_json::json!({
            "key": "buff:99111", "name": "永续与动态护盾测试", "tips": "",
            "effects": [
                { "hook": "onBuffChange", "args": { "target": "self", "when": "attach", "phase": "before", "attr": "elapse" }, "code": "if (eventBuff.id == buff:99110) { changeAttr(final, 0); }" },
                { "hook": "onBuffChange", "args": { "target": "self", "when": "attach", "phase": "before", "attr": "shield" }, "code": "if (eventBuff.id == buff:99110) { changeAttr(final, 1); }" },
                { "hook": "onBuffChange", "args": { "target": "self", "when": "end", "phase": "after" }, "code": "if (eventBuff.id == buff:99110) { self.vars.endElapse = eventBuff.elapse; self.vars.endShield = eventBuff.shield; }" }
            ]
        }),
        serde_json::json!({
            "key": "buff:99112", "name": "暴伤提升测试", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "self", "attr": "criticalDamageRate", "phase": "modify" }, "code": "changeAttr(set, 300);" }
            ]
        }),
    ] {
        d_buffs.push(bf);
    }

    let (demo, store) = DslConfigStore::from_json_strs(
        &serde_json::to_string(&demo_val).unwrap(),
        &serde_json::to_string(&static_val).unwrap(),
    )
    .expect("from_json_strs failed");
    let compiled = Arc::new(CompiledWorkspace::compile(&demo).expect("compile failed"));
    let store = Arc::new(store);

    // Static config verification for P1-1 & P1-3
    assert_eq!(store.monster(1, None).numbers_id, 1);
    assert_eq!(store.monster(3, None).numbers_id, 1, "同进化链 迪兰(1)/迪兰特(3) 共享图鉴序号 numbersId=1");
    assert_eq!(store.monster(248, None).numbers_id, 122);
    assert_eq!(store.monster(999, None).numbers_id, 355);
    for sid in [10005, 10008, 10011] {
        assert!(store.skill(sid, None).tags.iter().any(|t| t == "weakPoint"), "skill {} should have weakPoint tag", sid);
    }

    // --- P0-1 (shield, isShieldBuff, piercedShield), P1-1 (tags/hasTag), P1-3 (numbersId, totalIv) ---
    {
        let setup = BattleSetup {
            seed: 50001,
            weather_id: 20001,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 248,
                    mhp: Some(2000),
                    hp: Some(2000),
                    iv: Some(PartialStatBlock { hp: Some(10), atk: Some(11), def: Some(12), spk: Some(13), spf: Some(14), spd: Some(15) }),
                    normal_skill_ids: Some(vec![99102, 99107, 99109, 99104]),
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
                    normal_skill_ids: Some(vec![10023]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();

        // Probe numbersId, totalIv(self), isShieldBuff(...)
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99109, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "numId"), 122);
        assert_eq!(eng.get_pet_var(101, "totIv"), 75, "10+11+12+13+14+15 = 75");
        assert_eq!(eng.get_pet_var(101, "s4901"), 1, "4000..4999 defaults to shield=1");
        assert_eq!(eng.get_pet_var(101, "s4902"), 0, "explicit shield=0 overrides 4000..4999 default");
        assert_eq!(eng.get_pet_var(101, "s99101"), 1, "explicit shield=1 outside 4000..4999");
        assert_eq!(eng.get_pet_var(101, "s3468"), 1, "血衣 (3468) marked shield=1");
        assert_eq!(eng.get_pet_var(101, "s3028"), 1, "弹性脂肪 (3028) marked shield=1");
        assert_eq!(eng.get_pet_var(101, "s3001"), 0, "normal buff defaults to shield=0");

        // P1-1: tags & hasTag in preview and execution
        assert_eq!(eng.read_skill_attr(101, 99107, "power", true).value, 130, "80 + 50 via skill.hasTag & config.skill().hasTag");
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99107, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "tagOk"), 1, "eventSkill.hasTag & currentAction.hasTag & tags.length");

        // P0-1: piercedShield = 0 when target has NO shield buff
        let vs_no_shield = eng.get_view_state();
        let preview_no_shield = vs_no_shield.teams[0].active.as_ref().unwrap().skills
            .iter().find(|s| s.id == 99102).unwrap()
            .damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99102, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "lastPierced"), 0, "目标无护盾时 piercedShield 应为 0");
        let dmg_no_shield = eng.arena.turn_records.last().unwrap().damage;

        // Attach external shield buff (99101, shield=1) to target 201 -> preview & runtime both see piercedShield=1 (+50%)
        eng.attach_buff(201, 99101, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        let vs_shield = eng.get_view_state();
        let b99101_view = vs_shield.teams[1].active.as_ref().unwrap().buffs.iter().find(|b| b.id == 99101).unwrap();
        assert_eq!(b99101_view.shield, 1);
        let preview_shield = vs_shield.teams[0].active.as_ref().unwrap().skills
            .iter().find(|s| s.id == 99102).unwrap()
            .damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        assert!(preview_shield >= preview_no_shield * 14 / 10, "无视护盾穿透预览 ({}) 应体现 +50% 增伤 (基准 {})", preview_shield, preview_no_shield);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99102, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "lastPierced"), 1, "目标持有护盾且 ignoreShield=1 时 piercedShield 应为 1");
        let dmg_shield = eng.arena.turn_records.last().unwrap().damage;
        assert!(dmg_shield > dmg_no_shield * 13 / 10, "实战破盾增伤 ({}) 应高于无盾基准 ({})", dmg_shield, dmg_no_shield);

        // --- P0-2: canChangeWeather weather lock ---
        assert_eq!(eng.read_pet_attr(101, "canChangeWeather").value, 1);
        eng.attach_buff(101, 99103, AttachBuffOpts::default(), None);
        assert_eq!(eng.read_pet_attr(101, "canChangeWeather").value, 0);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99104, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.arena.weather_id, 20001, "canChangeWeather=0 应拦截天气变更");
        assert!(eng.logs.iter().any(|l| l.text.contains("环境已锁定，天气变更无效")));
        // Remove lock -> weather change now succeeds
        eng.remove_buff(101, 99103);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99104, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.arena.weather_id, 20002, "移除锁天印记后天气变更应成功生效");
    }

    // --- P0-3 (defer system:401 on switch-out) & P0-4 (angerCost on TurnRecord / MoveRecord) & P1-4 (runtime elapse + shield end snapshot) ---
    {
        let setup = BattleSetup {
            seed: 50002,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![
                    PetSetupInput {
                        monster_id: 3,
                        mhp: Some(2000),
                        hp: Some(2000),
                        normal_skill_ids: Some(vec![99106]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 6,
                        mhp: Some(2000),
                        hp: Some(2000),
                        normal_skill_ids: Some(vec![10023]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10023]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();

        // P0-4: skill 99106 costs 20 (30 - 10) across 2 moves
        eng.pet_mut(101).unwrap().anger = 50;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99106, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "m1TurnCost"), 20);
        assert_eq!(eng.get_pet_var(101, "m1MoveCost"), 20);
        assert_eq!(eng.get_pet_var(101, "m2TurnCost"), 20);
        assert_eq!(eng.get_pet_var(101, "m2MoveCost"), 0, "同回合第 2 次 Move 不再重复扣除怒气");
        assert_eq!(eng.arena.turn_records.last().unwrap().anger_cost, 20);
        let mlen = eng.arena.move_records.len();
        assert_eq!(eng.arena.move_records[mlen - 2].anger_cost, 20);
        assert_eq!(eng.arena.move_records[mlen - 1].anger_cost, 0);

        // P1-4: runtime elapse=0 override & dynamic shield=1 on buff 99110
        eng.attach_buff(201, 99110, AttachBuffOpts { round: Some(1), ..Default::default() }, None);
        eng.attach_buff(101, 99111, AttachBuffOpts::default(), None);
        eng.attach_buff(101, 99110, AttachBuffOpts { round: Some(1), ..Default::default() }, None);
        let b_perm = eng.pet(101).unwrap().buffs.iter().find(|b| b.id == 99110 && !b.removed).unwrap();
        assert_eq!(b_perm.elapse, 0, "onBuffChange(before, elapse) 应将回合印记改为永久 elapse=0");
        assert_eq!(b_perm.shield, 1, "onBuffChange(before, shield) 应动态赋予护盾标记 shield=1");
        assert_eq!(b_perm.dispellable, 0, "elapse 改为 0 后默认 dispellable 应联动为 0");
        assert_eq!(b_perm.copyable, 0, "elapse 改为 0 后默认 copyable 应联动为 0");

        // Advance 2 rounds: 201's timed 99110 expires, 101's permanent 99110 stays alive!
        eng.submit_round_actions(BattleAction::Pass, BattleAction::Pass).unwrap();
        eng.submit_round_actions(BattleAction::Pass, BattleAction::Pass).unwrap();
        assert!(eng.pet(201).unwrap().buffs.iter().all(|b| b.id != 99110 || b.removed), "未改写 elapse 的 99110 应正常回合耗尽消失");
        assert!(eng.pet(101).unwrap().buffs.iter().any(|b| b.id == 99110 && !b.removed), "改为 elapse=0 的 99110 不应被 system:112 扣减消失");
        // Removing 99110 must pass runtime elapse=0 and shield=1 to onBuffChange(end)
        eng.remove_buff(101, 99110);
        assert_eq!(eng.get_pet_var(101, "endElapse"), 0);
        assert_eq!(eng.get_pet_var(101, "endShield"), 1);

        // P0-3: defer system:401 on switch-out so buff 99105 reads outgoing anger=40 before 80% inheritance & clear
        eng.attach_buff(101, 99105, AttachBuffOpts::default(), None);
        eng.pet_mut(101).unwrap().anger = 40;
        eng.pet_mut(102).unwrap().anger = 0;
        eng.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "savedAnger"), 40, "换场离场钩子必须在 system:401 扣减清零前读到 40 怒气");
        assert_eq!(eng.pet(101).unwrap().anger, 0, "system:401 延迟执行后应将离场精灵怒气清零");
        assert_eq!(eng.pet(102).unwrap().anger, 87, "40(buff 99105传怒) + 32(system:401继承80%) + 15(回合结束) = 87");
    }

    // --- P1-2: criticalDamageRate in combat & damage preview ---
    {
        let make_eng = || {
            let setup = BattleSetup {
                seed: 50003,
                weather_id: 0,
                left_team: SideSetupInput {
                    pets: vec![PetSetupInput {
                        monster_id: 6,
                        mhp: Some(2000),
                        hp: Some(2000),
                        normal_skill_ids: Some(vec![99108]),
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
            BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap()
        };

        let mut eng_base = make_eng();
        let mut eng_boost = make_eng();
        eng_boost.attach_buff(101, 99112, AttachBuffOpts::default(), None);

        assert_eq!(eng_base.read_skill_attr(101, 99108, "criticalDamageRate", true).value, 200);
        assert_eq!(eng_boost.read_skill_attr(101, 99108, "criticalDamageRate", true).value, 300);

        let vs_base = eng_base.get_view_state();
        let vs_boost = eng_boost.get_view_state();
        let sk_base = vs_base.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99108).unwrap();
        let sk_boost = vs_boost.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99108).unwrap();
        assert_eq!(sk_boost.attrs.as_ref().unwrap().get("criticalDamageRate").unwrap().value, 300);
        let crit_max_base = sk_base.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().crit_max.unwrap();
        let crit_max_boost = sk_boost.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().crit_max.unwrap();
        assert!(
            crit_max_boost >= crit_max_base * 145 / 100 && crit_max_boost <= crit_max_base * 155 / 100,
            "暴伤 300% 预览 ({}) 应约为 200% 预览 ({}) 的 1.5 倍",
            crit_max_boost,
            crit_max_base
        );

        eng_base.submit_round_actions(BattleAction::Skill { skill_id: 99108, target_pid: 0 }, BattleAction::Pass).unwrap();
        eng_boost.submit_round_actions(BattleAction::Skill { skill_id: 99108, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg_base = eng_base.arena.turn_records.last().unwrap().damage;
        let dmg_boost = eng_boost.arena.turn_records.last().unwrap().damage;
        assert_eq!(eng_base.arena.turn_records.last().unwrap().critical, 1);
        assert_eq!(eng_boost.arena.turn_records.last().unwrap().critical, 1);
        assert!(
            dmg_boost >= dmg_base * 145 / 100 && dmg_boost <= dmg_base * 155 / 100,
            "实战暴伤 300% ({}) 应约为 200% ({}) 的 1.5 倍",
            dmg_boost,
            dmg_base
        );
    }
}

#[test]
fn p0_p1_501_1000_dsl_mechanisms() {
    use seer2_fight_core::{fight_ui::pet_type_name, NumVal};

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

    // Inject synthetic static skills & buffs for 501-1000 P0/P1 mechanisms
    let sc_skills = static_val["skills"].as_array_mut().unwrap();
    for sk in [
        // 99201: static phys normal skill, dynamically changed to spec + petType:22 (神迹) by buff 99201
        serde_json::json!({ "id": 99201, "name": "动态类别属性测试技", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99202: fire attack (type1=4) with eventDamage.typeRate >= 200 bonus (+50%)
        serde_json::json!({ "id": 99202, "name": "克制倍伤测试技", "category": 1, "type1": 4, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99203: guaranteedCombo test attack
        serde_json::json!({ "id": 99203, "name": "必中连击测试技", "category": 1, "type1": 1, "power": 60, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99204: special attack for oppoEvasionRate contrast & pet.entry probe
        serde_json::json!({ "id": 99204, "name": "特攻与出场快照探测技", "category": 2, "type1": 1, "power": 80, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
    ] {
        sc_skills.push(sk);
    }

    let sc_buffs = static_val["buffs"].as_array_mut().unwrap();
    for id in [99201, 99202, 99203, 99204, 99205, 99206, 99207, 99208, 99209, 99210, 99211, 99212, 99213, 99214] {
        let shield = if id == 99202 { serde_json::json!(1) } else { serde_json::json!(0) };
        sc_buffs.push(serde_json::json!({
            "id": id,
            "name": format!("测试印记{}", id),
            "elapse": 0,
            "defaultRound": 1,
            "maxCount": 0,
            "maxPoint": 0,
            "roundMerge": "set",
            "countMerge": "set",
            "pointMerge": "add",
            "valueMerge": "set",
            "shield": shield
        }));
    }

    let d_skills = demo_val["skills"].as_array_mut().unwrap();
    for sk in [
        serde_json::json!({
            "key": "skill:99201", "name": "动态类别属性测试技", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "self.vars.actCat = currentAction.category; self.vars.actType = currentAction.petType;" },
                { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "after" }, "code": "self.vars.dmgTypeRate = eventDamage.typeRate;" }
            ]
        }),
        serde_json::json!({
            "key": "skill:99202", "name": "克制倍伤测试技", "tips": "",
            "effects": [
                { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "calculate" }, "code": "if (eventDamage.typeRate >= 200) { changeAttr(addPct, 50); }" }
            ]
        }),
        serde_json::json!({ "key": "skill:99203", "name": "必中连击测试技", "tips": "", "effects": [] }),
        serde_json::json!({
            "key": "skill:99204", "name": "特攻与出场快照探测技", "tips": "",
            "effects": [
                { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "self.vars.entryHp = self.entry.hp; self.vars.entryAnger = self.entry.anger; self.vars.entryAtk = self.entry.atkStage;" }
            ]
        }),
    ] {
        d_skills.push(sk);
    }

    let d_buffs = demo_val["buffs"].as_array_mut().unwrap();
    for bf in [
        // 99201: dynamically changes skill 99201 to category=2 (spec) and type1=22 (神迹)
        serde_json::json!({
            "key": "buff:99201", "name": "动态技能改写", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "self", "attr": "category", "phase": "modify" }, "code": "if (eventSkill.id == skill:99201) { changeAttr(set, skillCategory:2); }" },
                { "hook": "onSkillAttr", "args": { "target": "self", "attr": "type1", "phase": "modify" }, "code": "if (eventSkill.id == skill:99201) { changeAttr(set, petType:22); }" }
            ]
        }),
        // 99202: shield absorbing up to buff.point in stage=shield
        serde_json::json!({
            "key": "buff:99202", "name": "点数护盾", "tips": "",
            "effects": [
                { "hook": "onDamageAttr", "args": { "target": "self", "direction": "taken", "channel": "attack", "stage": "shield" }, "code": "if (eventDamage.ignoreShield == 0) { changeAttr(sub, lazy = (cur) => { const amt = min(cur, max(buff.point, 0)); if (amt <= 0) return { ok: false }; const used = self.consumeBuff(buff:99202, point = amt); return used > 0 ? { ok: true, value: used } : { ok: false }; }, preview = (cur) => ({ ok: true, value: min(cur, max(buff.point, 0)) })); }" }
            ]
        }),
        // 99203: records shieldBlocked / actualDamage / typeRate on taken stage=after (including full shield block)
        serde_json::json!({
            "key": "buff:99203", "name": "护盾吸收反制监测", "tips": "",
            "effects": [
                { "hook": "onDamageAttr", "args": { "target": "self", "direction": "taken", "channel": "attack", "stage": "after" }, "code": "self.vars.afterShieldBlocked = eventDamage.shieldBlocked; self.vars.afterActual = eventDamage.actualDamage; self.vars.afterTypeRate = eventDamage.typeRate; self.vars.afterCount += 1;" }
            ]
        }),
        // 99204: reads eventPetChange.prev on switch-in (布加迪 pattern) + switch-in hazard (-100 hp)
        serde_json::json!({
            "key": "buff:99204", "name": "布加迪上场检测", "tips": "",
            "effects": [
                { "hook": "onPetChange", "args": { "target": "self", "when": "in", "reason": "switch" }, "code": "self.vars.prevPid = eventPetChange.prev != null ? eventPetChange.prev.pid : 0; self.vars.prevType1 = eventPetChange.prev != null ? eventPetChange.prev.type1 : 0; self.hp -= 100;" }
            ]
        }),
        // 99205: adds 2 guaranteedCombo
        serde_json::json!({
            "key": "buff:99205", "name": "必中连击+2", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "self", "attr": "guaranteedCombo", "phase": "modify" }, "code": "changeAttr(add, 2);" }
            ]
        }),
        // 99206: forces miss (accuracy = -1)
        serde_json::json!({
            "key": "buff:99206", "name": "必失手", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "self", "attr": "accuracy", "phase": "modify" }, "code": "changeAttr(add, -1);" }
            ]
        }),
        // 99207: 奴役 (anyStage + eventStateChange.attr mirror to oppo with transferred=1)
        serde_json::json!({
            "key": "buff:99207", "name": "奴役共享强化", "tips": "",
            "effects": [
                { "hook": "onStateChange", "args": { "target": "self", "attr": "anyStage", "op": "add", "phase": "after" }, "code": "if (eventStateChange.transferred == 0 && eventStateChange.amount > 0) { oppo.changeState(eventStateChange.attr, add, eventStateChange.amount, transferred = 1); }" }
            ]
        }),
        // 99208: 灵魂分解 (anyStage add inverted to sub via mul -1)
        serde_json::json!({
            "key": "buff:99208", "name": "灵魂分解反转", "tips": "",
            "effects": [
                { "hook": "onStateChange", "args": { "target": "self", "attr": "anyStage", "op": "add", "phase": "before" }, "code": "changeAttr(mul, -1);" }
            ]
        }),
        // 99209: 封印 (anyStage clamp ngt 3)
        serde_json::json!({
            "key": "buff:99209", "name": "封印上限3", "tips": "",
            "effects": [
                { "hook": "onStateChange", "args": { "target": "self", "attr": "anyStage", "op": "set", "phase": "clamp" }, "code": "changeAttr(ngt, 3);" }
            ]
        }),
        // 99210: 双攻取最高值 (phase = post)
        serde_json::json!({
            "key": "buff:99210", "name": "双攻取最高值", "tips": "",
            "effects": [
                { "hook": "onPetAttr", "args": { "target": "self", "attr": "atk", "phase": "post" }, "code": "changeAttr(nlt, value = () => self.spk);" },
                { "hook": "onPetAttr", "args": { "target": "self", "attr": "spk", "phase": "post" }, "code": "changeAttr(nlt, value = () => self.atk);" }
            ]
        }),
        // 99211: additive buffs (+100 atk, +250 spk) in phase = modify
        serde_json::json!({
            "key": "buff:99211", "name": "双攻附加修正", "tips": "",
            "effects": [
                { "hook": "onPetAttr", "args": { "target": "self", "attr": "atk", "phase": "modify" }, "code": "changeAttr(add, 100);" },
                { "hook": "onPetAttr", "args": { "target": "self", "attr": "spk", "phase": "modify" }, "code": "changeAttr(add, 250);" }
            ]
        }),
        // 99212: physical-only evasion +25% (天翼沙皇 pattern)
        serde_json::json!({
            "key": "buff:99212", "name": "物攻闪避25", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "oppo", "attr": "oppoEvasionRate", "phase": "modify" }, "code": "if (eventSkill.category == skillCategory:1) { changeAttr(add, 25); }" }
            ]
        }),
        // 99213: physical-only 100% evasion for deterministic miss test
        serde_json::json!({
            "key": "buff:99213", "name": "物攻全闪避", "tips": "",
            "effects": [
                { "hook": "onSkillAttr", "args": { "target": "oppo", "attr": "oppoEvasionRate", "phase": "modify" }, "code": "if (eventSkill.category == skillCategory:1) { changeAttr(add, 100); }" }
            ]
        }),
        // 99214: placeholder
        serde_json::json!({ "key": "buff:99214", "name": "备用", "tips": "", "effects": [] }),
    ] {
        d_buffs.push(bf);
    }

    let (demo, store) = DslConfigStore::from_json_strs(
        &serde_json::to_string(&demo_val).unwrap(),
        &serde_json::to_string(&static_val).unwrap(),
    )
    .expect("from_json_strs failed");
    let compiled = Arc::new(CompiledWorkspace::compile(&demo).expect("compile failed"));
    let store = Arc::new(store);

    // 1. P0-1: petType:22 神迹 & petType:23 神盾 names and pet-type.xml effectiveness
    assert_eq!(pet_type_name(22), "神迹");
    assert_eq!(pet_type_name(23), "神盾");
    assert_eq!(store.type_rate(22, 1, None), 200);
    assert_eq!(store.type_rate(1, 22, None), 125);
    assert_eq!(store.type_rate(22, 22, None), 200);
    assert_eq!(store.type_rate(22, 23, None), 50);
    assert_eq!(store.type_rate(23, 1, None), 75);
    assert_eq!(store.type_rate(1, 23, None), 50);
    assert_eq!(store.type_rate(19, 23, None), 75);
    assert_eq!(store.type_rate(23, 23, None), 75);

    // 2. P0-3 (dynamic category/type1), P0-4 (eventDamage.typeRate & shieldBlocked + 100% shield after hook), P1-2 (phase=post cycle-safe), P1-3 (oppoEvasionRate)
    {
        let setup = BattleSetup {
            seed: 60001,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![
                    PetSetupInput {
                        monster_id: 3, // 水 (type1=3)
                        mhp: Some(3000),
                        hp: Some(3000),
                        normal_skill_ids: Some(vec![99201, 99202, 99203, 99204]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 6, // 火 (type1=4)
                        mhp: Some(2000),
                        hp: Some(2000),
                        normal_skill_ids: Some(vec![99204]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 12, // 法伊娜 普通 (type1=1)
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

        // P1-4b: Starter entry snapshot captured after onGameStart
        let p101_start_hp = eng.pet(101).unwrap().hp;
        let p101_start_anger = eng.pet(101).unwrap().anger;
        assert_eq!(eng.pet(101).unwrap().entry.hp, p101_start_hp);
        assert_eq!(eng.pet(101).unwrap().entry.anger, p101_start_anger);

        // P0-3: Dynamic category=2 & type1=22 on skill 99201
        assert_eq!(eng.read_skill_attr(101, 99201, "category", true).value, 1);
        assert_eq!(eng.read_skill_attr(101, 99201, "type1", true).value, 1);
        assert_eq!(eng.read_skill_attr(101, 99201, "typeRate", true).value, 100);
        eng.attach_buff(101, 99201, AttachBuffOpts::default(), None);
        assert_eq!(eng.read_skill_attr(101, 99201, "category", true).value, 2);
        assert_eq!(eng.read_skill_attr(101, 99201, "type1", true).value, 22);
        assert_eq!(eng.read_skill_attr(101, 99201, "typeRate", true).value, 200, "动态改为神迹(22)打普通(1)应得 200% 克制");
        let vs_dyn = eng.get_view_state();
        let sk_dyn = vs_dyn.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99201).unwrap();
        assert_eq!(sk_dyn.category, 2);
        assert_eq!(sk_dyn.type1, 22);
        assert_eq!(sk_dyn.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().type_rate, NumVal::Int(200));
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99201, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "actCat"), 2, "currentAction.category 应为动态修改后的特攻(2)");
        assert_eq!(eng.get_pet_var(101, "actType"), 22, "currentAction.petType 应为动态修改后的神迹(22)");
        assert_eq!(eng.get_pet_var(101, "dmgTypeRate"), 200, "eventDamage.typeRate 应透传 200");

        // P0-4: Partial shield block & 100% full shield block (must still record HurtRecord & fire stage=after!)
        eng.attach_buff(201, 99203, AttachBuffOpts::default(), None);
        eng.attach_buff(201, 99202, AttachBuffOpts { point: Some(30), ..Default::default() }, None);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99201, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(201, "afterShieldBlocked"), 30);
        assert!(eng.get_pet_var(201, "afterActual") > 0);
        assert_eq!(eng.get_pet_var(201, "afterTypeRate"), 200);
        let last_hurt_partial = eng.arena.event_records.last().unwrap();
        assert_eq!(last_hurt_partial.shield_blocked, 30);
        assert!(last_hurt_partial.damage > 0);

        // Full 100% shield block (point = 99999)
        let prev_after_count = eng.get_pet_var(201, "afterCount");
        let prev_records_len = eng.arena.event_records.len();
        eng.attach_buff(201, 99202, AttachBuffOpts { point: Some(99999), ..Default::default() }, None);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99201, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(201, "afterCount"), prev_after_count + 1, "护盾 100% 全额抵挡时 stage=after 仍须触发");
        assert_eq!(eng.get_pet_var(201, "afterActual"), 0);
        assert!(eng.get_pet_var(201, "afterShieldBlocked") > 100);
        assert_eq!(eng.arena.event_records.len(), prev_records_len + 1, "护盾 100% 抵挡时仍须写入 HurtRecord");
        let last_hurt_full = eng.arena.event_records.last().unwrap();
        assert_eq!(last_hurt_full.damage, 0);
        assert_eq!(last_hurt_full.shield_blocked, eng.get_pet_var(201, "afterShieldBlocked"));
        eng.remove_buff(201, 99202);
        eng.remove_buff(201, 99203);

        // P0-4: eventDamage.typeRate >= 200 in preview & combat (fire 99202 vs type 2 草 -> 200% vs type 1 普通 -> 100%)
        let preview_neutral = eng.get_view_state().teams[0].active.as_ref().unwrap().skills
            .iter().find(|s| s.id == 99202).unwrap()
            .damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        eng.pet_mut(201).unwrap().type1 = 2; // 草 -> 火打草 = 200%
        eng.invalidate_attr_cache();
        let preview_super = eng.get_view_state().teams[0].active.as_ref().unwrap().skills
            .iter().find(|s| s.id == 99202).unwrap()
            .damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        // 2x typeRate * 1.5x eventDamage.typeRate bonus = ~3x neutral!
        assert!(
            preview_super >= preview_neutral * 28 / 10,
            "火打草 200% 克制 + eventDamage.typeRate>=200 增伤 50% 预览 ({}) 应接近平倍 ({}) 的 3 倍",
            preview_super,
            preview_neutral
        );
        eng.pet_mut(201).unwrap().type1 = 1;
        eng.invalidate_attr_cache();

        // P1-2: Cycle-safe cross-attribute equalization (phase = post) in BOTH read orders
        let base_atk = eng.read_pet_attr(101, "atk").value;
        let base_spk = eng.read_pet_attr(101, "spk").value;
        eng.attach_buff(101, 99210, AttachBuffOpts::default(), None);
        eng.attach_buff(101, 99211, AttachBuffOpts::default(), None);
        let expected_max = (base_atk + 100).max(base_spk + 250);
        // Order A: atk first, then spk
        eng.invalidate_attr_cache();
        let a1 = eng.read_pet_attr(101, "atk").value;
        let s1 = eng.read_pet_attr(101, "spk").value;
        assert_eq!(a1, expected_max, "先读 atk 时双攻取最高值应为 max(base_atk+100, base_spk+250)");
        assert_eq!(s1, expected_max, "先读 atk 后再读 spk 应同样为 {}", expected_max);
        // Order B: spk first, then atk
        eng.invalidate_attr_cache();
        let s2 = eng.read_pet_attr(101, "spk").value;
        let a2 = eng.read_pet_attr(101, "atk").value;
        assert_eq!(s2, expected_max, "先读 spk 时双攻取最高值应为 {}", expected_max);
        assert_eq!(a2, expected_max, "先读 spk 后再读 atk 应与顺序 A 完全一致，不可二次叠加");
        eng.remove_buff(101, 99210);
        eng.remove_buff(101, 99211);

        // P0-6: guaranteedCombo (+2): normal hit -> 3 hits; forced miss (accuracy=-1) -> still hits for 2 hits!
        eng.attach_buff(101, 99205, AttachBuffOpts::default(), None);
        assert_eq!(eng.read_skill_attr(101, 99203, "guaranteedCombo", true).value, 2);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99203, target_pid: 0 }, BattleAction::Pass).unwrap();
        let rec_norm = eng.arena.turn_records.last().unwrap();
        assert_eq!(rec_norm.hit, 1);
        assert_eq!(rec_norm.combo, 3, "普攻命中时 combo = base(1) + guaranteedCombo(2) = 3");

        eng.attach_buff(101, 99206, AttachBuffOpts::default(), None); // accuracy = -1 (forced miss)
        let vs_gc = eng.get_view_state();
        let sk_gc = vs_gc.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99203).unwrap();
        assert_eq!(sk_gc.damage_preview.as_ref().unwrap().hit.mode, "guaranteed", "必失手但存在 guaranteedCombo>0 时预览应保底命中");
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99203, target_pid: 0 }, BattleAction::Pass).unwrap();
        let rec_miss_saved = eng.arena.turn_records.last().unwrap();
        assert_eq!(rec_miss_saved.hit, 1, "必失手时 guaranteedCombo=2 应保底命中");
        assert_eq!(rec_miss_saved.combo, 2, "必失手时仅结算 guaranteedCombo=2 次连击");
        eng.remove_buff(101, 99205);
        eng.remove_buff(101, 99206);

        // P1-3: onSkillAttr(oppoEvasionRate) physical-only evasion in preview & runtime
        eng.attach_buff(201, 99212, AttachBuffOpts::default(), None);
        assert_eq!(eng.read_skill_attr(101, 99203, "oppoEvasionRate", true).value, 25, "物攻看到对手 25% 闪避");
        assert_eq!(eng.read_skill_attr(101, 99204, "oppoEvasionRate", true).value, 0, "特攻不受物攻闪避影响");
        let vs_eva = eng.get_view_state();
        let phys_hit = &vs_eva.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99203).unwrap().damage_preview.as_ref().unwrap().hit;
        let spec_hit = &vs_eva.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99204).unwrap().damage_preview.as_ref().unwrap().hit;
        assert_eq!(phys_hit.rate, NumVal::Int(75));
        assert_eq!(spec_hit.rate, NumVal::Int(100));
        eng.remove_buff(201, 99212);

        eng.attach_buff(201, 99213, AttachBuffOpts::default(), None); // 100% phys evasion
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99203, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.arena.turn_records.last().unwrap().hit, 0, "物攻 100% 闪避应必 miss");
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99204, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.arena.turn_records.last().unwrap().hit, 1, "特攻不受物攻 100% 闪避影响");
        eng.remove_buff(201, 99213);

        // P1-1: onStateChange(attr = anyStage) + eventStateChange.attr (奴役 mirror, 灵魂分解 invert, 封印 clamp)
        eng.attach_buff(101, 99207, AttachBuffOpts::default(), None);
        eng.attach_buff(201, 99207, AttachBuffOpts::default(), None); // both hold 奴役 -> transferred=1 prevents loop!
        eng.change_pet_state(101, "atk", "add", 2.0, 0);
        eng.change_pet_state(101, "spd", "add", 1.0, 0);
        assert_eq!(eng.pet(101).unwrap().atk_stage, 2);
        assert_eq!(eng.pet(201).unwrap().atk_stage, 2, "奴役通过 anyStage + eventStateChange.attr 同步强化给对手");
        assert_eq!(eng.pet(201).unwrap().spd_stage, 1);
        eng.remove_buff(101, 99207);
        eng.remove_buff(201, 99207);

        eng.attach_buff(101, 99208, AttachBuffOpts::default(), None); // 灵魂分解 invert
        eng.change_pet_state(101, "def", "add", 2.0, 0);
        assert_eq!(eng.pet(101).unwrap().def_stage, -2, "灵魂分解通过 anyStage before mul -1 反转强化为弱化");
        eng.remove_buff(101, 99208);

        eng.attach_buff(101, 99209, AttachBuffOpts::default(), None); // 封印 cap 3
        eng.change_pet_state(101, "spk", "add", 5.0, 0);
        assert_eq!(eng.pet(101).unwrap().spk_stage, 3, "封印通过 anyStage clamp ngt 3 限制强化上限为 3");
        eng.remove_buff(101, 99209);

        // P0-5 (eventPetChange.prev) & P1-4b (pet.entry captured before onPetChange(in) hazard)
        {
            eng.pet_mut(101).unwrap().anger = 25; // 80% = 20 inherited by 102
            let p102 = eng.pet_mut(102).unwrap();
            p102.hp = 1234;
            p102.anger = 25; // 25 + 20(inherited 80%) = 45 at entry snapshot
            p102.atk_stage = 2;
        }
        eng.attach_buff(102, 99204, AttachBuffOpts::default(), None);
        eng.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(102, "prevPid"), 101, "eventPetChange.prev 应指向被换下的 101");
        assert_eq!(eng.get_pet_var(102, "prevType1"), 3, "eventPetChange.prev.type1 应为水系(3)");
        assert_eq!(eng.pet(102).unwrap().hp, 1134, "入场陷阱在 onPetChange(in) 扣了 100 体力");
        // Probe pet.entry via skill 99204 -> must read pre-hazard entry snapshot (hp=1234, anger=45, atkStage=2)!
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99204, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(102, "entryHp"), 1234, "pet.entry.hp 应为换入瞬间快照 1234（不受入场陷阱影响）");
        assert_eq!(eng.get_pet_var(102, "entryAnger"), 45, "pet.entry.anger 应为换入瞬间快照 45（含 system:401 继承的 80% 怒气）");
        assert_eq!(eng.get_pet_var(102, "entryAtk"), 2, "pet.entry.atkStage 应为换入瞬间快照 2");
    }
}

#[test]
fn final_four_dsl_mechanisms_and_system_skill_pool() {
    use seer2_fight_core::NumVal;
    use serde_json::json;

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let editor_data = manifest_dir.join("..").join("..").join("editor").join("client").join("data");
    let server_data = manifest_dir.join("..").join("config").join("dsl");
    let data_dir = if editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };

    let mut demo_val: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(data_dir.join("demo.json")).unwrap()).unwrap();
    let mut static_val: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(data_dir.join("static-config.json")).unwrap()).unwrap();

    // Inject minimal synthetic skills/buffs/feature to test the last 4 DSL mechanisms
    static_val["skills"].as_array_mut().unwrap().extend([
        // 99301: plain physical 100 power
        json!({ "id": 99301, "name": "基准物攻", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99302: ignores negative selfAtkStage (selfAtkStage nlt 0)
        json!({ "id": 99302, "name": "零点物攻", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99303: attackMode = 1 (independent max(effAtk, effSpk) vs min(effDef, effSpf))
        json!({ "id": 99303, "name": "变奏测试", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99304: probes config.monster(id).starLv
        json!({ "id": 99304, "name": "星级探测", "category": 4, "type1": 1, "power": 0, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99305: fire attack (type1=4) & 99306: ice attack (type1=10) for 邪风护盾 test
        json!({ "id": 99305, "name": "测试火攻", "category": 1, "type1": 4, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        json!({ "id": 99306, "name": "测试冰攻", "category": 1, "type1": 10, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        // 99307: fixed 700 damage test attack to trigger 星尘幻盾 / 星辰回转
        json!({ "id": 99307, "name": "七百重击", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
        json!({ "id": 99308, "name": "三百轻击", "category": 1, "type1": 1, "power": 100, "anger": 0, "combo": 1, "accuracy": 100, "critical": 0, "priority": 0 }),
    ]);
    static_val["buffs"].as_array_mut().unwrap().extend([
        json!({ "id": 99301, "name": "星尘封印", "elapse": 1, "defaultRound": 3, "maxCount": 0, "maxPoint": 0, "roundMerge": "set", "countMerge": "set", "pointMerge": "add", "valueMerge": "set" }),
    ]);
    demo_val["skills"].as_array_mut().unwrap().extend([
        json!({ "key": "skill:99301", "name": "基准物攻", "effects": [] }),
        json!({ "key": "skill:99302", "name": "零点物攻", "effects": [
            { "hook": "onSkillAttr", "args": { "target": "this", "attr": "selfAtkStage", "phase": "modify" }, "code": "changeAttr(nlt, 0);" }
        ] }),
        json!({ "key": "skill:99303", "name": "变奏测试", "effects": [
            { "hook": "onSkillAttr", "args": { "target": "this", "attr": "attackMode", "phase": "modify" }, "code": "changeAttr(set, 1);" }
        ] }),
        json!({ "key": "skill:99304", "name": "星级探测", "effects": [
            { "hook": "onSkillDefault", "args": { "target": "this", "when": "hit" }, "code": "self.vars.selfStar = config.monster(self.monsterId).starLv; self.vars.oppoStar = config.monster(oppo.monsterId).starLv;" }
        ] }),
        json!({ "key": "skill:99305", "name": "测试火攻", "effects": [
            { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "calculate" }, "code": "changeAttr(final, 200);" }
        ] }),
        json!({ "key": "skill:99306", "name": "测试冰攻", "effects": [
            { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "calculate" }, "code": "changeAttr(final, 200);" }
        ] }),
        json!({ "key": "skill:99307", "name": "七百重击", "effects": [
            { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "calculate" }, "code": "changeAttr(final, 700);" }
        ] }),
        json!({ "key": "skill:99308", "name": "三百轻击", "effects": [
            { "hook": "onDamageAttr", "args": { "target": "this", "direction": "dealt", "channel": "attack", "stage": "calculate" }, "code": "changeAttr(final, 300);" }
        ] }),
    ]);
    demo_val["buffs"].as_array_mut().unwrap().extend([
        json!({ "key": "buff:99301", "name": "星尘封印", "effects": [
            { "hook": "onPetAttr", "args": { "target": "oppo", "attr": "featureEnabled", "phase": "modify" }, "code": "changeAttr(set, 0);" }
        ] }),
    ]);
    demo_val["features"].as_array_mut().unwrap().extend([
        json!({ "key": "feature:99301", "name": "测试特性", "tips": "物攻+100 且回合末计数", "effects": [
            { "hook": "onPetAttr", "args": { "target": "self", "attr": "atk", "phase": "modify" }, "code": "changeAttr(add, 100);" },
            { "hook": "onRoundEnd", "args": {}, "code": "self.vars.featRounds += 1;" }
        ] }),
    ]);

    let (demo_raw, store_raw) = DslConfigStore::from_json_strs(
        &serde_json::to_string(&demo_val).unwrap(),
        &serde_json::to_string(&static_val).unwrap(),
    )
    .expect("from_json_strs failed");
    let store = Arc::new(store_raw);
    let compiled = Arc::new(CompiledWorkspace::compile(&demo_raw).unwrap());
    assert_eq!(store.monsters.len(), 994, "导入后的可玩非系统精灵应为 994 只");
    assert_eq!(store.monster(1, None).star_lv, 2);
    assert_eq!(store.monster(999, None).star_lv, 6);

    // 1. Test selfAtkStage, attackMode, featureEnabled, and config.monster(id).starLv
    {
        let setup = BattleSetup {
            seed: 70001,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 1, // starLv = 2
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![99301, 99302, 99303, 99304]),
                    emblems: Some(vec![]),
                    feature_id: Some(99301),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 999, // starLv = 6
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![99301]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        {
            let p101 = eng.pet_mut(101).unwrap();
            p101.init.specific_atk = Some(100);
            p101.init.specific_spk = Some(400);
            p101.init.specific_def = Some(200);
            p101.init.specific_spf = Some(200);
            p101.init.specific_spd = Some(300);
            let p201 = eng.pet_mut(201).unwrap();
            p201.init.specific_atk = Some(200);
            p201.init.specific_spk = Some(200);
            p201.init.specific_def = Some(400);
            p201.init.specific_spf = Some(100);
            p201.init.specific_spd = Some(100);
        }
        eng.invalidate_attr_cache();

        // starLv in DSL
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99304, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "selfStar"), 2);
        assert_eq!(eng.get_pet_var(101, "oppoStar"), 6);

        // featureEnabled = 1 initially: atk = 100 + 100 = 200, featRounds incremented in round 1
        assert_eq!(eng.read_pet_attr(101, "featureEnabled").value, 1);
        assert_eq!(eng.read_pet_attr(101, "atk").value, 200);
        assert_eq!(eng.get_pet_var(101, "featRounds"), 1);

        // Suppress 101's feature via opponent buff 99301 -> atk drops to 100, onRoundEnd skipped
        eng.attach_buff(201, 99301, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        assert_eq!(eng.read_pet_attr(101, "featureEnabled").value, 0);
        assert_eq!(eng.read_pet_attr(101, "atk").value, 100, "featureEnabled=0 必须跳过特性 onPetAttr");
        eng.submit_round_actions(BattleAction::Pass, BattleAction::Pass).unwrap();
        assert_eq!(eng.get_pet_var(101, "featRounds"), 1, "featureEnabled=0 必须跳过特性 onRoundEnd");
        eng.remove_buff(201, 99301);
        assert_eq!(eng.read_pet_attr(101, "featureEnabled").value, 1);
        assert_eq!(eng.read_pet_attr(101, "atk").value, 200);

        // selfAtkStage: drop 101 atkStage to -4 -> skill 99302 (selfAtkStage nlt 0) deals much more than 99301
        eng.pet_mut(101).unwrap().atk_stage = -4;
        eng.invalidate_attr_cache();
        assert_eq!(eng.read_skill_attr(101, 99301, "selfAtkStage", true).value, -4);
        assert_eq!(eng.read_skill_attr(101, 99302, "selfAtkStage", true).value, 0);
        let vs_stage = eng.get_view_state();
        let sk99301 = vs_stage.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99301).unwrap();
        let sk99302 = vs_stage.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99302).unwrap();
        let prev_99301 = sk99301.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        let prev_99302 = sk99302.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        assert!(prev_99302 > prev_99301 * 2, "无视自身物攻弱化预览 ({}) 应远高于未无视 ({})", prev_99302, prev_99301);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99301, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg_99301 = eng.arena.turn_records.last().unwrap().damage;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99302, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg_99302 = eng.arena.turn_records.last().unwrap().damage;
        assert!(dmg_99302 > dmg_99301 * 2, "实战 selfAtkStage nlt 0 ({}) 应远高于基准 ({})", dmg_99302, dmg_99301);

        // attackMode = 1: reset atkStage=0; 101 has atk=200/spk=400, 201 has def=400/spf=100
        // Default physical 99301 uses 200 vs 400 (ratio 0.5); attackMode=1 (99303) uses max(200,400)=400 vs min(400,100)=100 (ratio 4.0 -> 8x!)
        eng.pet_mut(101).unwrap().atk_stage = 0;
        eng.invalidate_attr_cache();
        assert_eq!(eng.read_skill_attr(101, 99303, "attackMode", true).value, 1);
        let vs_mode = eng.get_view_state();
        let prev_base = vs_mode.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99301).unwrap()
            .damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        let prev_var = vs_mode.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 99303).unwrap()
            .damage_preview.as_ref().unwrap().attack.as_ref().unwrap().max;
        assert!(prev_var > prev_base * 5, "attackMode=1 独立取最高攻/最低防预览 ({}) 应远高于基准 ({})", prev_var, prev_base);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99301, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg_base = eng.arena.turn_records.last().unwrap().damage;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 99303, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg_var = eng.arena.turn_records.last().unwrap().damage;
        assert!(dmg_var > dmg_base * 5, "实战 attackMode=1 ({}) 应远高于基准 ({})", dmg_var, dmg_base);
    }

    // 2. Test authored system-only skills & 7 new buffs from real demo.json
    {
        let setup = BattleSetup {
            seed: 70002,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(5000),
                    hp: Some(4000),
                    normal_skill_ids: Some(vec![12101, 12102, 12390, 11953, 12409, 12995, 17470, 17941]),
                    ultimate_skill_id: Some(17982),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 2595, // newly imported playable monster (>2500)!
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![99305, 99306, 99307, 99308]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.pet_mut(101).unwrap().init.specific_spd = Some(300);
        eng.pet_mut(201).unwrap().init.specific_spd = Some(100);
        eng.invalidate_attr_cache();
        eng.pet_mut(101).unwrap().anger = 100;
        eng.pet_mut(201).unwrap().anger = 100;

        // 11953 星徽之怒: 100 normally, 200 when opponent has buff:03044 免疫异常
        assert_eq!(eng.read_skill_attr(101, 11953, "power", true).value, 100);
        eng.attach_buff(201, 3044, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        assert_eq!(eng.read_skill_attr(101, 11953, "power", true).value, 200);
        eng.remove_buff(201, 3044);

        // 12995 爆炎: +20% crit at hp>=50%, +40% crit at hp<50%
        assert_eq!(eng.read_skill_attr(101, 12995, "criticalRate", true).value, 25); // base 5 + 20
        eng.pet_mut(101).unwrap().hp = 2000;
        eng.invalidate_attr_cache();
        assert_eq!(eng.read_skill_attr(101, 12995, "criticalRate", true).value, 45); // base 5 + 40
        eng.pet_mut(101).unwrap().hp = 4000;
        eng.invalidate_attr_cache();

        // 12409 神伊斩: heals 15 normally, 30 when either side has a domain buff (buff:03081)
        eng.submit_round_actions(BattleAction::Skill { skill_id: 12409, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 4015, "无领域时神伊斩应恢复 15 点体力");
        eng.attach_buff(201, 3081, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 12409, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 4045, "单方持有领域时神伊斩应恢复 30 点体力");
        eng.remove_buff(201, 3081);

        // 12101 星尘幻盾 (buff:03451 caps taken hurt at 400 & records actualDamage) + 12102 星尘裁决
        eng.pet_mut(101).unwrap().hp = 4000;
        eng.submit_round_actions(
            BattleAction::Skill { skill_id: 12101, target_pid: 0 },
            BattleAction::Skill { skill_id: 99307, target_pid: 0 }, // 700 attack damage
        ).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 3600, "星尘幻盾应将 700 伤害限制为 400");
        let b3451 = eng.pet(101).unwrap().buffs.iter().find(|b| b.id == 3451 && !b.removed).unwrap();
        assert_eq!(b3451.value, 400, "星尘幻盾应记录本次受到的 400 点伤害");
        let hp201_before = eng.pet(201).unwrap().hp;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 12102, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(hp201_before - eng.pet(201).unwrap().hp >= 400, "星尘裁决应附加星尘幻盾储存的 400 点固伤");
        eng.remove_buff(101, 3451);

        // 12390 星辰回转 (buff:03505 blocks & reflects >600 damage; <=600 passes through)
        eng.pet_mut(101).unwrap().hp = 4000;
        eng.pet_mut(201).unwrap().hp = 4000;
        eng.submit_round_actions(
            BattleAction::Skill { skill_id: 12390, target_pid: 0 },
            BattleAction::Skill { skill_id: 99307, target_pid: 0 }, // 700 > 600
        ).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 4000, "星辰回转应抵挡 >600 的 700 点伤害");
        assert_eq!(eng.pet(201).unwrap().hp, 3300, "星辰回转应将 700 点伤害反弹给对手");
        eng.submit_round_actions(
            BattleAction::Pass,
            BattleAction::Skill { skill_id: 99308, target_pid: 0 }, // 300 <= 600
        ).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 3700, "星辰回转不拦截 <=600 的 300 点伤害");
        eng.remove_buff(101, 3505);

        // 17941 疾空大风车 + buff:04114 邪风护盾 (heals 200, +200 shield, fire -50%, ice +100%)
        eng.pet_mut(101).unwrap().hp = 3000;
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(
            BattleAction::Skill { skill_id: 17941, target_pid: 0 },
            BattleAction::Skill { skill_id: 99305, target_pid: 0 }, // fire 200 -> halved to 100 -> absorbed by 200 shield -> 100 shield left
        ).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 3200, "疾空大风车回 200 血，200 火攻减半为 100 被护盾全额吸收");
        assert_eq!(eng.pet(101).unwrap().buffs.iter().find(|b| b.id == 4114 && !b.removed).unwrap().point, 100);
        eng.submit_round_actions(
            BattleAction::Pass,
            BattleAction::Skill { skill_id: 99306, target_pid: 0 }, // ice 200 -> doubled to 400 -> 100 shield absorbs 100 -> 300 HP lost
        ).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 2900, "冰攻 200 翻倍为 400，剩余 100 护盾抵挡后实损 300 体力");

        // 17470 界王裂元斩: clears opponent boosts & lowers opponent anger to 5
        eng.pet_mut(201).unwrap().atk_stage = 3;
        eng.pet_mut(201).unwrap().anger = 80;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 17470, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().atk_stage, 0);
        assert!(eng.pet(201).unwrap().anger <= 25, "对手怒气先降至 5，再加受击/回合末怒气");

        // 17982 雷魂地裂破: typeRate floored at 100, sure hit, attaches 麻痹 (buff:00004)
        eng.pet_mut(201).unwrap().type1 = 13; // 暗影 vs 普通 (typeRate normally 50)
        eng.pet_mut(201).unwrap().hp = 500000;
        eng.pet_mut(201).unwrap().mhp = 500000;
        eng.invalidate_attr_cache();
        assert_eq!(eng.read_skill_attr(101, 17982, "typeRate", true).value, 100);
        let vs_17982 = eng.get_view_state();
        let sk_17982 = vs_17982.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 17982).unwrap();
        assert_eq!(sk_17982.damage_preview.as_ref().unwrap().hit.mode, "guaranteed");
        assert_eq!(sk_17982.damage_preview.as_ref().unwrap().hit.rate, NumVal::Int(100));
        eng.submit_round_actions(BattleAction::Skill { skill_id: 17982, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(201).unwrap().buffs.iter().any(|b| b.id == 4 && !b.removed), "雷魂地裂破命中应施加麻痹(buff:00004)");
    }

    // 3. Test system:401 switch anger inheritance (80% normal, 100% with buff:03217 飞旋阵, 80% on faint)
    {
        let setup = BattleSetup {
            seed: 70003,
            weather_id: 0,
            left_team: SideSetupInput {
                pets: vec![
                    PetSetupInput {
                        monster_id: 1,
                        mhp: Some(3000),
                        hp: Some(3000),
                        normal_skill_ids: Some(vec![10001]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 4,
                        mhp: Some(3000),
                        hp: Some(3000),
                        normal_skill_ids: Some(vec![10011]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 7,
                        mhp: Some(3000),
                        hp: Some(3000),
                        normal_skill_ids: Some(vec![10021]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                pets: vec![PetSetupInput {
                    monster_id: 4,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10011]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        // Active switch without 飞旋阵: 61 * 80% = 48 (floor), +15 round end = 63; outgoing 101 cleared to 0
        eng.pet_mut(101).unwrap().anger = 61;
        eng.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().anger, 0, "离场精灵怒气归零");
        assert_eq!(eng.pet(102).unwrap().entry.anger, 48, "主动换场应继承 80% 怒气 (floor(61*0.8)=48)");
        assert_eq!(eng.pet(102).unwrap().anger, 63, "48(继承) + 15(回合末) = 63");

        // Active switch WITH buff:03217 飞旋阵: 0% loss -> 100% inherited (75 -> 75 + 15 = 90)
        eng.pet_mut(102).unwrap().anger = 75;
        eng.attach_buff(102, 3217, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng.submit_round_actions(BattleAction::Switch { to_pid: 101 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(102).unwrap().anger, 0, "离场精灵怒气归零");
        assert_eq!(eng.pet(101).unwrap().entry.anger, 75, "持有飞旋阵(buff:03217)主动换场应全额继承 100% 怒气");
        assert_eq!(eng.pet(101).unwrap().anger, 90, "75(全额继承) + 15(回合末) = 90");

        // Faint replacement: 101 faints with 50 anger -> 103 inherits 80% (40)
        eng.pet_mut(101).unwrap().anger = 50;
        eng.change_pet_state(101, "hp", "set", 0.0, 0);
        assert_eq!(eng.pet(101).unwrap().alive, 0);
        eng.check_faint_replacements();
        eng.submit_faint_switch(1, 103).unwrap();
        assert_eq!(eng.pet(101).unwrap().anger, 0, "阵亡离场精灵怒气归零");
        assert_eq!(eng.pet(103).unwrap().entry.anger, 40, "阵亡补位同样继承 80% 怒气 (50*0.8=40)");
        assert_eq!(eng.pet(103).unwrap().anger, 40);
    }
}
