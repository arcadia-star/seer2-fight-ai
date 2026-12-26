use seer2_fight_core::config::{load_demo_value_from_data_dir, load_static_value_from_data_dir};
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
    let data_dir = if editor_data.join("workspace").join("meta.json").exists() || editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };
    let (demo, store) =
        DslConfigStore::load_dir(&data_dir)
            .expect("failed to load demo.json & static-config.json");
    let compiled = CompiledWorkspace::compile(&demo).expect("failed to compile demo.json");
    (Arc::new(store), Arc::new(compiled))
}

#[test]
fn compiles_all_real_demo_json_and_runs_core_scenarios() {
    let (store, compiled) = load_real_workspace();
    assert!(compiled.total_blocks > 1900, "blocks={}", compiled.total_blocks);
    assert_eq!(compiled.extended_functions.len(), 24);
    assert!(compiled.skills.len() >= 8658);
    assert!(compiled.buffs.len() >= 1929);
    assert!(compiled.items.len() >= 24);
    assert!(compiled.systems.len() >= 22);

    // 1. Deterministic match + replay
    let setup = BattleSetup {
        seed: 20260101,
        weather_id: 20001,
        allow_items: true,
        left_team: SideSetupInput {
            bag_items: vec![],
            pets: vec![PetSetupInput {
                monster_id: 110,
                normal_skill_ids: Some(vec![10774, 10761, 10772]),
                ultimate_skill_id: Some(10770),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    normal_skill_ids: Some(vec![10001]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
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
        allow_items: true,
        left_team: SideSetupInput {
            bag_items: vec![],
            pets: vec![PetSetupInput {
                monster_id: 3,
                normal_skill_ids: Some(vec![10002, 10004, 10005, 10009]),
                ultimate_skill_id: Some(10013),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            bag_items: vec![],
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
        allow_items: true,
        left_team: SideSetupInput {
            bag_items: vec![],
            pets: vec![PetSetupInput {
                monster_id: 3,
                normal_skill_ids: Some(vec![10011, 10035, 10566, 10774]),
                emblems: Some(vec![]),
                feature_id: Some(0),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    normal_skill_ids: Some(vec![10373, 10741]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
    let data_dir = if editor_data.join("workspace").join("meta.json").exists() || editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };
    let mut demo_val: serde_json::Value = load_demo_value_from_data_dir(&data_dir).unwrap();
    let mut static_val: serde_json::Value = load_static_value_from_data_dir(&data_dir).unwrap();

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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    normal_skill_ids: Some(vec![99001, 99008]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![
                    PetSetupInput { monster_id: 3, mhp: Some(100), hp: Some(100), normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                    PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![10023]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                ],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    normal_skill_ids: Some(vec![99003, 99004]),
                    emblems: Some(vec![99031]),
                    feature_id: Some(99021),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput { monster_id: 3, normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![
                    PetSetupInput { monster_id: 6, normal_skill_ids: Some(vec![99005]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                    PetSetupInput { monster_id: 3, normal_skill_ids: Some(vec![10001]), emblems: Some(vec![]), feature_id: Some(0), ..Default::default() },
                ],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
                allow_items: true,
                left_team: SideSetupInput {
                    bag_items: vec![],
                    pets: vec![PetSetupInput {
                        monster_id: 3,
                        normal_skill_ids: Some(vec![10001]),
                        emblems: Some(vec![]),
                        feature_id: Some(0),
                        ..Default::default()
                    }],
                },
                right_team: SideSetupInput {
                    bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
        allow_items: true,
        left_team: SideSetupInput {
            bag_items: vec![],
            pets: vec![PetSetupInput {
                monster_id: 248,
                mhp: Some(1000),
                hp: Some(1000),
                normal_skill_ids: Some(vec![11538, 11530, 11531, 11533, 11535, 11541, 11529, 11537]),
                ..Default::default()
            }],
        },
        right_team: SideSetupInput {
            bag_items: vec![],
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
    let data_dir = if editor_data.join("workspace").join("meta.json").exists() || editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };
    let mut demo_val: serde_json::Value = load_demo_value_from_data_dir(&data_dir).unwrap();
    let mut static_val: serde_json::Value = load_static_value_from_data_dir(&data_dir).unwrap();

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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
                allow_items: true,
                left_team: SideSetupInput {
                    bag_items: vec![],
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
                    bag_items: vec![],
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
    let data_dir = if editor_data.join("workspace").join("meta.json").exists() || editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };
    let mut demo_val: serde_json::Value = load_demo_value_from_data_dir(&data_dir).unwrap();
    let mut static_val: serde_json::Value = load_static_value_from_data_dir(&data_dir).unwrap();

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
        // 99214: dynamically sets defender type1 to grass (2) via onPetAttr(type1)
        serde_json::json!({
            "key": "buff:99214", "name": "草系化", "tips": "",
            "effects": [
                { "hook": "onPetAttr", "args": { "target": "self", "attr": "type1", "phase": "modify" }, "code": "changeAttr(set, petType:2);" }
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
        eng.attach_buff(201, 99214, AttachBuffOpts::default(), None); // 草 -> 火打草 = 200%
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
        eng.remove_buff(201, 99214);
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
    let data_dir = if editor_data.join("workspace").join("meta.json").exists() || editor_data.join("demo.json").exists() {
        editor_data
    } else {
        server_data
    };

    let mut demo_val: serde_json::Value =
        load_demo_value_from_data_dir(&data_dir).unwrap();
    let mut static_val: serde_json::Value =
        load_static_value_from_data_dir(&data_dir).unwrap();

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
    assert!(store.monsters.len() >= 1009, "导入后的可玩非系统精灵应不少于 1009 只，实际 {}", store.monsters.len());
    assert_eq!(store.monster(1, None).star_lv, 2);
    assert_eq!(store.monster(999, None).star_lv, 6);

    // 1. Test selfAtkStage, attackMode, featureEnabled, and config.monster(id).starLv
    {
        let setup = BattleSetup {
            seed: 70001,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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
        eng.pet_mut(201).unwrap().monster_id = 977; // 暗影 (type1=13) vs 普通 (typeRate normally 50)
        eng.pet_mut(201).unwrap().type1 = 13;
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
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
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
                bag_items: vec![],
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

#[test]
fn battle_medicines_hp_anger_revive_and_allow_items() {
    use seer2_fight_core::ItemSetupInput;
    let (store, compiled) = load_real_workspace();
    let setup = BattleSetup {
        seed: 20260707,
        weather_id: 0,
        allow_items: true,
        left_team: SideSetupInput {
            bag_items: vec![
                ItemSetupInput { id: 200013, count: 2 }, // 高级体力药剂 +100 HP
                ItemSetupInput { id: 200023, count: 1 }, // 高级怒气药剂 +30 anger
                ItemSetupInput { id: 200062, count: 1 }, // 初级复活药水 1/2 mhp
                ItemSetupInput { id: 200063, count: 1 }, // 集体复活药水 full mhp all fainted
            ],
            pets: vec![
                PetSetupInput {
                    monster_id: 3,
                    mhp: Some(400),
                    hp: Some(150),
                    normal_skill_ids: Some(vec![10011]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                },
                PetSetupInput {
                    monster_id: 6,
                    mhp: Some(400),
                    hp: Some(400),
                    normal_skill_ids: Some(vec![10025]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                },
                PetSetupInput {
                    monster_id: 9,
                    mhp: Some(500),
                    hp: Some(500),
                    normal_skill_ids: Some(vec![10035]),
                    emblems: Some(vec![]),
                    feature_id: Some(0),
                    ..Default::default()
                },
            ],
        },
        right_team: SideSetupInput {
            bag_items: vec![],
            pets: vec![PetSetupInput {
                monster_id: 3,
                mhp: Some(400),
                hp: Some(400),
                normal_skill_ids: Some(vec![10011]),
                emblems: Some(vec![]),
                feature_id: Some(0),
                ..Default::default()
            }],
        },
        record_timeline: true,
    };
    let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
    // 1. HP potion (+100 HP) works on alive active pet
    eng.pet_mut(101).unwrap().hp = 150;
    eng.pet_mut(101).unwrap().anger = 20;
    let st0 = eng.get_view_state();
    assert_eq!(st0.allow_items, true);
    let hp_item = st0.teams[0].bag_items.iter().find(|it| it.id == 200013).unwrap();
    assert_eq!(hp_item.count, 2);
    assert!(hp_item.enabled_targets.contains(&101));
    // Revive potion not usable when nobody is fainted
    let rev_item = st0.teams[0].bag_items.iter().find(|it| it.id == 200062).unwrap();
    assert!(rev_item.enabled_targets.is_empty());

    eng.submit_round_actions(
        BattleAction::UseItem { item_id: 200013, target_pid: 101 },
        BattleAction::Pass,
    )
    .unwrap();
    assert_eq!(eng.pet(101).unwrap().hp, 250, "高级体力药剂恢复 100 体力");
    assert_eq!(eng.bag_item_count(1, 200013), 1, "消耗 1 个高级体力药剂");

    // 2. Anger potion (+30 anger) works on alive pet (+15 round-end anger)
    let anger_before = eng.pet(101).unwrap().anger;
    eng.submit_round_actions(
        BattleAction::UseItem { item_id: 200023, target_pid: 101 },
        BattleAction::Pass,
    )
    .unwrap();
    assert_eq!(eng.pet(101).unwrap().anger, (anger_before + 30 + 15).min(100));
    assert_eq!(eng.bag_item_count(1, 200023), 0, "高级怒气药剂已用完");
    // Re-using depleted anger potion must fail
    assert!(eng
        .submit_round_actions(
            BattleAction::UseItem { item_id: 200023, target_pid: 101 },
            BattleAction::Pass,
        )
        .is_err());

    // 3. Single revive (200062) restores fainted bench pet 102 to 1/2 mhp (200)
    eng.pet_mut(102).unwrap().hp = 0;
    eng.pet_mut(102).unwrap().alive = 0;
    eng.pet_mut(103).unwrap().hp = 0;
    eng.pet_mut(103).unwrap().alive = 0;
    eng.submit_round_actions(
        BattleAction::UseItem { item_id: 200062, target_pid: 102 },
        BattleAction::Pass,
    )
    .unwrap();
    assert_eq!(eng.pet(102).unwrap().alive, 1, "初级复活药水复活 102");
    assert_eq!(eng.pet(102).unwrap().hp, 200, "初级复活药水恢复 1/2 最大体力");
    assert_eq!(eng.pet(103).unwrap().alive, 0, "单体复活不影响 103");

    // 4. Collective revive (200063) revives all fainted teammates to full mhp
    eng.pet_mut(102).unwrap().hp = 0;
    eng.pet_mut(102).unwrap().alive = 0;
    eng.submit_round_actions(
        BattleAction::UseItem { item_id: 200063, target_pid: 0 },
        BattleAction::Pass,
    )
    .unwrap();
    assert_eq!(eng.pet(102).unwrap().alive, 1);
    assert_eq!(eng.pet(102).unwrap().hp, 400);
    assert_eq!(eng.pet(103).unwrap().alive, 1);
    assert_eq!(eng.pet(103).unwrap().hp, 500);

    // 5. allow_items = false blocks remaining HP potion
    eng.arena.allow_items = false;
    assert!(eng
        .submit_round_actions(
            BattleAction::UseItem { item_id: 200013, target_pid: 101 },
            BattleAction::Pass,
        )
        .is_err());
}

#[test]
fn combat_transform_miracles_biluo_fusions_and_skipped_items() {
    let (store, compiled) = load_real_workspace();

    // 1. 神迹米咔 (939 -> 940): HP < 1/2 -> type1=22, skill type1=22, FightUiFrameEncoder syncs transform
    {
        let setup = BattleSetup {
            seed: 91001,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 939,
                    mhp: Some(1000),
                    hp: Some(1000),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(5000),
                    hp: Some(5000),
                    ..Default::default()
                }],
            },
            record_timeline: true,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        let mut enc = FightUiFrameEncoder::new(false, false, false);
        let init_state = eng.get_view_state();
        let init_events = eng.drain_ui_timeline();
        let _ = enc.encode_init_batch(&init_state, &init_events, &store, None, "operate", &|pid| pid);

        let before_sid = eng.pet(101).unwrap().skill_ids[0];
        assert_eq!(eng.read_pet_attr(101, "type1").value, 12, "变身前神迹米咔为光系(12)");
        assert_ne!(eng.read_skill_attr(101, before_sid, "type1", true).value, 22);

        eng.change_pet_state(101, "hp", "sub", 600.0, 0); // 1000 -> 400 (< 1/2)
        assert_eq!(eng.pet(101).unwrap().monster_id, 940, "神迹米咔体力<1/2自动变身为940");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 22, "神迹米咔变身后为神迹系(22)");
        assert_eq!(eng.read_skill_attr(101, before_sid, "type1", true).value, 22, "system:601 强制技能为神迹系(22)");

        let events = eng.drain_ui_timeline();
        let cur_state = eng.get_view_state();
        let batch = enc.encode_timeline_batch(&events, &cur_state, &store, None, "operate", &|pid| pid);
        let saw_transform_patch = batch.frames.iter().any(|f| {
            f.patch.as_ref().and_then(|p| p.left.as_ref()).map(|list| {
                list.iter().any(|pp| pp.pid == 101 && pp.monster_id == Some(940) && pp.type1 == Some(22))
            }).unwrap_or(false)
        });
        assert!(saw_transform_patch, "FightUI 帧增量应同步变身后的 monster_id=940 与 type1=22");
    }

    // 2. 神迹雷伊 (982 -> 983): lethal damage endure 1 HP + transform, preview must NOT mutate
    {
        let setup = BattleSetup {
            seed: 91002,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 982,
                    mhp: Some(100),
                    hp: Some(100),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(5000),
                    hp: Some(5000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        // Damage preview must NOT trigger transform
        let _vs = eng.get_view_state();
        assert_eq!(eng.pet(101).unwrap().monster_id, 982, "预览不可触发神迹雷伊变身");

        // Deal lethal 999 attack damage to 982
        eng.deal_hurt(Some(201), Some(101), 999.0, "attack", 0, Some(1), 0, 0, 0, 0, 0, 100);
        assert_eq!(eng.pet(101).unwrap().alive, 1, "神迹雷伊受到致死打击应保1血存活");
        assert_eq!(eng.pet(101).unwrap().hp, 1, "神迹雷伊保1血");
        assert_eq!(eng.pet(101).unwrap().monster_id, 983, "神迹雷伊触发变身 983");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 22, "神迹雷伊变身后为神迹系(22)");
    }

    // 3. 神遁拉奥叶 (993 -> 2503): HP < 1/3 uses 生命遁迹 (17790) -> type1=23 (神盾系) & skill type1=23
    {
        let setup = BattleSetup {
            seed: 91003,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 993,
                    mhp: Some(900),
                    hp: Some(250),
                    normal_skill_ids: Some(vec![17790]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(5000),
                    hp: Some(5000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 17790, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().monster_id, 2503, "神遁拉奥叶应触发神盾变身 2503");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 23, "神遁拉奥叶变身后为神盾系(23)");
        assert_eq!(eng.read_skill_attr(101, 17790, "type1", true).value, 23, "system:601 强制技能为神盾系(23)");
    }

    // 4. 神迹晨璨 (2507 -> 2508): 3 distinct songs (excludes 13355 璀璨天星)
    {
        let setup = BattleSetup {
            seed: 91004,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 2507,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![13343, 13345, 13348, 17885]),
                    ultimate_skill_id: Some(13355),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(50000),
                    hp: Some(50000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        for sid in [13343, 13343, 13345, 13355] {
            eng.pet_mut(101).unwrap().anger = 100;
            eng.submit_round_actions(BattleAction::Skill { skill_id: sid, target_pid: 0 }, BattleAction::Pass).unwrap();
            assert_eq!(eng.pet(101).unwrap().monster_id, 2507, "未唱满3首不同歌曲不应提前变身 (sid={})", sid);
        }
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 13348, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().monster_id, 2508, "唱出第3首不同歌曲后触发神迹变身 2508");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 22);
    }

    // 5. 神迹撒旦 (955 -> 956): 冥翼 >= 4 -> type1=22, maxCount=9, emblem:300212 冥变 must NOT heal
    {
        let setup = BattleSetup {
            seed: 91005,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 955,
                    mhp: Some(1000),
                    hp: Some(500),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(5000),
                    hp: Some(5000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.attach_buff(101, 11526, AttachBuffOpts { count: Some(4), ..Default::default() }, None);
        assert_eq!(eng.pet(101).unwrap().monster_id, 956, "神迹撒旦冥翼>=4触发变身 956");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 22);
        assert_eq!(eng.pet(101).unwrap().hp, 500, "冥变纹章对神迹撒旦无效，不应回复1/3体力");
        eng.attach_buff(101, 11526, AttachBuffOpts { count: Some(5), count_op: Some("add".into()), ..Default::default() }, None);
        let wing_cnt = eng.pet(101).unwrap().buffs.iter().find(|b| b.id == 11526 && !b.removed).unwrap().count;
        assert_eq!(wing_cnt, 9, "神迹撒旦变身后冥翼上限解锁为9层");
    }

    // 6. 碧珞·逍遥 -> 碧珞·天道 (2592 -> 2593): 北冥 + 通天>=8 -> type1=7(飞行) + 1-to-1 skill upgrade
    {
        let setup = BattleSetup {
            seed: 91006,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 2592,
                    normal_skill_ids: Some(vec![18885, 18887, 18888, 18890]),
                    ultimate_skill_id: Some(18886),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(5000),
                    hp: Some(5000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        let old_mhp = eng.pet(101).unwrap().mhp;
        assert_eq!(eng.read_pet_attr(101, "type1").value, 3, "碧珞·逍遥为水系(3)");
        eng.attach_buff(101, 12073, AttachBuffOpts { count: Some(8), ..Default::default() }, None);
        assert_eq!(eng.pet(101).unwrap().monster_id, 2593, "持有北冥且通天>=8层自动飞升为碧珞·天道(2593)");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 7, "碧珞·天道为飞行系(7)");
        assert!(eng.pet(101).unwrap().mhp > old_mhp, "碧珞·天道种族值提升后最大体力同步提高");
        assert_eq!(
            eng.pet(101).unwrap().skill_ids,
            vec![18902, 18904, 18905, 18907, 18903],
            "碧珞整套技能槽应 1-to-1 升级为天道形态技能"
        );
    }

    // 7. 撒旦暴走 (496 -> 497) + 冥变回血 + 禁换场 + 禁复活药
    {
        let setup = BattleSetup {
            seed: 91007,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![seer2_fight_core::ItemSetupInput { id: 200062, count: 2 }],
                pets: vec![
                    PetSetupInput {
                        monster_id: 496,
                        mhp: Some(900),
                        hp: Some(300),
                        normal_skill_ids: Some(vec![12903, 12905, 12906, 12907]),
                        ultimate_skill_id: Some(12908),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 1,
                        mhp: Some(500),
                        hp: Some(500),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(50000),
                    hp: Some(50000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.pet_mut(102).unwrap().hp = 0;
        eng.pet_mut(102).unwrap().alive = 0;
        assert_eq!(eng.read_item_attr(101, 200062, 102, "enable").value, 0, "撒旦出战时禁用复活药");
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 12908, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().monster_id, 497, "使用冥王灭世变身为暴走撒旦 497");
        assert!(eng.pet(101).unwrap().skill_ids.contains(&12909), "12908 应映射为 12909");
        assert_eq!(eng.pet(101).unwrap().hp, 600, "冥变纹章通过 onPetChange(in, transform) 回复 1/3 最大体力 (300 -> 600)");
        assert_eq!(eng.read_pet_attr(101, "canSwitch").value, 0, "暴走撒旦受合体惩罚无法主动换场");
    }

    // 8. 创世大帝觉醒 (788 -> 810) + emblem:300703 禁用复活药
    {
        let setup = BattleSetup {
            seed: 91008,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![seer2_fight_core::ItemSetupInput { id: 200062, count: 2 }, seer2_fight_core::ItemSetupInput { id: 200013, count: 2 }],
                pets: vec![
                    PetSetupInput {
                        monster_id: 1,
                        mhp: Some(500),
                        hp: Some(200),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 788, // carries emblem2Id=300703
                        mhp: Some(1000),
                        hp: Some(1000),
                        normal_skill_ids: Some(vec![15925, 15926, 15927, 16077]),
                        ultimate_skill_id: Some(15924),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 3,
                        mhp: Some(500),
                        hp: Some(500),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(50000),
                    hp: Some(50000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.pet_mut(103).unwrap().hp = 0;
        eng.pet_mut(103).unwrap().alive = 0;
        // Even while 788 is on bench, emblem:300703 disables revive medicine (200062) for the team, while HP potion (200013) still works!
        assert_eq!(eng.read_item_attr(101, 200062, 103, "enable").value, 0, "创世觉醒石在队内即整场禁用复活药");
        assert_eq!(eng.read_item_attr(101, 200013, 101, "enable").value, 1, "普通体力药剂不受复活药禁令影响");
        // Switch in 788 and use 16077 创世觉醒
        eng.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        eng.pet_mut(102).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 16077, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(102).unwrap().monster_id, 810, "使用创世觉醒变身为 810 创世大帝觉醒");
        assert!(eng.pet(102).unwrap().buffs.iter().any(|b| b.id == 11227 && !b.removed), "应附加创世觉醒印记(11227)");
    }

    // 9. 合体变身 (90 雷伊 + 234 凯萨 -> 2999 凯伊) + 合体惩罚
    {
        let setup = BattleSetup {
            seed: 91009,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![seer2_fight_core::ItemSetupInput { id: 200062, count: 2 }],
                pets: vec![
                    PetSetupInput {
                        monster_id: 90,
                        mhp: Some(500),
                        hp: Some(150),
                        normal_skill_ids: Some(vec![11180, 11187, 11190, 11192]),
                        ultimate_skill_id: Some(11619),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 234,
                        mhp: Some(500),
                        hp: Some(500),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 1,
                        mhp: Some(500),
                        hp: Some(500),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 1,
                    mhp: Some(50000),
                    hp: Some(50000),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.pet_mut(103).unwrap().hp = 0;
        eng.pet_mut(103).unwrap().alive = 0;
        assert_eq!(eng.read_item_attr(101, 200062, 103, "enable").value, 0, "雷伊+凯萨合体组合禁用复活药");
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 11619, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(102).unwrap().alive, 0, "合体消耗队友凯萨(234)");
        assert_eq!(eng.pet(101).unwrap().monster_id, 2999, "雷伊+凯萨合体为 2999 凯伊");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 19, "凯伊为精灵王系(19)");
        assert_eq!(eng.pet(101).unwrap().hp, eng.pet(101).unwrap().mhp, "合体变身回满体力");
        assert_eq!(eng.pet(101).unwrap().skill_ids, vec![12995, 12996, 12997, 12998], "凯伊切换完整合体技能组");
        assert_eq!(eng.read_pet_attr(101, "canSwitch").value, 0, "凯伊受合体惩罚无法换场");
    }
}

#[test]
fn selectable_transform_and_official_pet_character_skills() {
    let (store, compiled) = load_real_workspace();

    // 1. Verify official 37 Seer2 characters & neutral default 25 (认真)
    assert_eq!(store.characters.len(), 37);
    assert_eq!(store.character(2, None).name, "固执");
    assert_eq!(store.character(2, None).atk, 110);
    assert_eq!(store.character(2, None).spk, 90);
    assert_eq!(store.character(19, None).name, "开朗");
    assert_eq!(store.character(19, None).spd, 110);
    assert_eq!(store.character(25, None).name, "认真");
    assert_eq!(store.character(25, None).atk, 100);
    assert_eq!(store.character(66, None).name, "六冷");
    assert_eq!(store.character(67, None).name, "六热");

    // 2. Selectable transform: equip transform:939 (神迹变身·米咔) on an arbitrary pet (3 休伊特)
    {
        let setup = BattleSetup {
            seed: 99001,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(1000),
                    hp: Some(1000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    transform_id: Some(939),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10023]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        let vs_before = eng.get_view_state();
        assert_eq!(
            vs_before.teams[0].active.as_ref().and_then(|p| p.transform.as_ref()).map(|t| t.id),
            Some(939),
            "PetViewState 应暴露当前装备的可选变身 transform:939"
        );
        assert_eq!(vs_before.teams[0].active.as_ref().unwrap().character.id, 25, "默认性格应为 25 认真");
        eng.change_pet_state(101, "hp", "sub", 600.0, 0);
        assert_eq!(eng.pet(101).unwrap().monster_id, 940, "任意精灵装备 transform:939 后掉血低于1/2应触发变身 940");
        assert_eq!(eng.read_pet_attr(101, "type1").value, 22, "变身后切换为神迹系(22)");
    }

    // 3. Disabling transform on 939 (transform_id = Some(0)) prevents passive transform
    {
        let setup = BattleSetup {
            seed: 99002,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 939,
                    mhp: Some(1000),
                    hp: Some(1000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    transform_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10023]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
        eng.change_pet_state(101, "hp", "sub", 600.0, 0);
        assert_eq!(eng.pet(101).unwrap().monster_id, 939, "关闭变身(transform_id=0)时不再触发神迹变身");
    }

    // 4. Official petCharacter:* skill check: skill:17886 (烟花易冷)
    //    固执(2) -> spdStage +1; 开朗(19) -> buff:11672
    {
        let run_17886 = |char_id: i32| {
            let setup = BattleSetup {
                seed: 99003,
                weather_id: 0,
                allow_items: true,
                left_team: SideSetupInput {
                    bag_items: vec![],
                    pets: vec![PetSetupInput {
                        monster_id: 3,
                        character: Some(char_id),
                        mhp: Some(5000),
                        hp: Some(5000),
                        normal_skill_ids: Some(vec![17886]),
                        feature_id: Some(0),
                        emblems: Some(vec![]),
                        ..Default::default()
                    }],
                },
                right_team: SideSetupInput {
                    bag_items: vec![],
                    pets: vec![PetSetupInput {
                        monster_id: 6,
                        character: Some(25),
                        mhp: Some(5000),
                        hp: Some(5000),
                        normal_skill_ids: Some(vec![10023]),
                        feature_id: Some(0),
                        emblems: Some(vec![]),
                        ..Default::default()
                    }],
                },
                record_timeline: false,
            };
            let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
            eng.pet_mut(101).unwrap().anger = 100;
            eng.submit_round_actions(BattleAction::Skill { skill_id: 17886, target_pid: 0 }, BattleAction::Pass).unwrap();
            let p = eng.pet(101).unwrap();
            (p.spd_stage, p.buffs.iter().any(|b| !b.removed && b.id == 11672))
        };

        let (spd_adamant, has_crit_adamant) = run_17886(2); // 固执
        assert_eq!(spd_adamant, 1, "固执(petCharacter:2)使用烟花易冷应提升1级速度");
        assert!(!has_crit_adamant, "固执不应触发开朗分支");

        let (spd_jolly, has_crit_jolly) = run_17886(19); // 开朗
        assert_eq!(spd_jolly, 0, "开朗不应触发固执分支");
        assert!(has_crit_jolly, "开朗(petCharacter:19)使用烟花易冷应获得暴击提升印记 11672");
    }
}

#[test]
fn gate_composition_runtime_and_preview_semantics() {
    let (store, compiled) = load_real_workspace();
    assert!(compiled.gates.len() >= 7, "compiled.gates={}", compiled.gates.len());

    let make_engine = |seed: u32, left_skill: i32| {
        let setup = BattleSetup {
            seed,
            weather_id: 0,
            allow_items: true,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(5000),
                    specific_atk: Some(150),
                    specific_spk: Some(150),
                    normal_skill_ids: Some(vec![left_skill]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    specific_def: Some(800),
                    specific_spf: Some(800),
                    normal_skill_ids: Some(vec![10023]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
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
        eng.pet_mut(101).unwrap().anger = 100;
        eng
    };

    // 1. skill:16412 银河爆破: Cross-hook Gate (onSkillAttr accuracy + onDamageAttr nlt 200)
    //    Must consume 2 stacks of 星隧 ONLY ONCE per move (4 -> 2), and preview must not consume!
    {
        let mut eng = make_engine(70001, 16412);
        eng.attach_buff(
            201,
            11301,
            AttachBuffOpts {
                count: Some(4),
                ..Default::default()
            },
            None,
        );
        // Set accuracy stage to -6 so only sure_hit guarantees hit
        eng.pet_mut(101).unwrap().accuracy_stage = -6;
        eng.pet_mut(201).unwrap().evasion_stage = 6;

        let v0 = eng.get_view_state();
        assert_eq!(v0.rng_calls, 0, "preview must not advance RNG");
        let sk_view = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 16412).unwrap();
        let dp = sk_view.damage_preview.as_ref().unwrap();
        assert_eq!(dp.hit.mode, "guaranteed", "preview with >=2 星隧 should show guaranteed hit");
        assert!(dp.attack.as_ref().unwrap().min >= 200, "preview attack min should be >= 200");
        let stacks_after_preview = eng.pet(201).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11301).map(|b| b.count).unwrap_or(0);
        assert_eq!(stacks_after_preview, 4, "preview must NOT consume 星隧");

        let hp_before = eng.pet(201).unwrap().hp;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 16412, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg = hp_before - eng.pet(201).unwrap().hp;
        let stacks_after_cast = eng.pet(201).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11301).map(|b| b.count).unwrap_or(0);
        assert!(dmg >= 200, "银河爆破 with 4 星隧 must hit and deal >= 200 damage, got {}", dmg);
        assert_eq!(stacks_after_cast, 2, "cross-hook Gate must consume 星隧 ONCE (4 -> 2), not twice!");

        // When only 1 stack remains, gate must fail without partial consumption and preview must show normal hit
        eng.consume_buff(201, 11301, seer2_fight_core::ConsumeBuffOpts { count: Some(1), point: None });
        let v1 = eng.get_view_state();
        let sk1 = v1.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 16412).unwrap();
        assert_ne!(sk1.damage_preview.as_ref().unwrap().hit.mode, "guaranteed");
        eng.pet_mut(101).unwrap().accuracy_stage = 0;
        eng.pet_mut(201).unwrap().evasion_stage = 0;
        eng.pet_mut(101).unwrap().anger = 100;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 16412, target_pid: 0 }, BattleAction::Pass).unwrap();
        let stacks_after_fail = eng.pet(201).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11301).map(|b| b.count).unwrap_or(0);
        assert_eq!(stacks_after_fail, 1, "gate failure must not partially consume 1 stack");
    }

    // 2. skill:12121 影魔的逆袭: Gate consuming 6 影子 (maxCount=6) -> 4x power + sure_hit (single Gate settlement)
    {
        let mut eng_base = make_engine(70002, 12121);
        let hp_base_before = eng_base.pet(201).unwrap().hp;
        eng_base.submit_round_actions(BattleAction::Skill { skill_id: 12121, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg_base = hp_base_before - eng_base.pet(201).unwrap().hp;

        let mut eng = make_engine(70002, 12121);
        eng.attach_buff(101, 3457, AttachBuffOpts { count: Some(6), ..Default::default() }, None);
        eng.pet_mut(101).unwrap().accuracy_stage = -6;
        eng.pet_mut(201).unwrap().evasion_stage = 6;
        let v0 = eng.get_view_state();
        let sk0 = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 12121).unwrap();
        let pw = sk0.attrs.as_ref().unwrap().get("power").unwrap();
        assert_eq!(pw.value, pw.base * 4, "preview with >=6 影子 should show 4x power");
        assert_eq!(sk0.damage_preview.as_ref().unwrap().hit.mode, "guaranteed");

        let hp_before = eng.pet(201).unwrap().hp;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 12121, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg_boosted = hp_before - eng.pet(201).unwrap().hp;
        let shadows_left = eng.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3457).map(|b| b.count).unwrap_or(0);
        let gate_logs = eng.logs.iter().filter(|l| l.text.contains("[Gate结算]")).count();
        assert_eq!(shadows_left, 0, "影魔的逆袭 must consume 6 影子");
        assert_eq!(gate_logs, 1, "power + accuracy must settle the shared Gate EXACTLY ONCE");
        assert!(dmg_boosted >= dmg_base * 3, "4x power + sure_hit must land boosted hit ({} vs base {})", dmg_boosted, dmg_base);
    }

    // 3. skill:14905 天神万钧: Cross-scope Round Gate (35% -> anger=0 AND combo+1)
    {
        let mut eng_prev = make_engine(70003, 14905);
        let v0 = eng_prev.get_view_state();
        assert_eq!(v0.rng_calls, 0);
        let sk0 = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 14905).unwrap();
        let anger_attr = sk0.attrs.as_ref().unwrap().get("anger").unwrap();
        assert_eq!(anger_attr.min_value, Some(0));
        assert_eq!(anger_attr.max_value, Some(anger_attr.base));
        assert!(!anger_attr.has_pending_lazy);
        assert_eq!(anger_attr.modifiers[0].chance, Some(35));
        let combo_attr = sk0.attrs.as_ref().unwrap().get("combo").unwrap();
        assert_eq!(combo_attr.min_value, Some(1));
        assert_eq!(combo_attr.max_value, Some(2));
        assert!(!combo_attr.has_pending_lazy);
        assert_eq!(combo_attr.modifiers[0].chance, Some(35));

        let mut hit_proc = 0;
        let mut hit_miss = 0;
        for s in 1..=30u32 {
            let mut eng = make_engine(71000 + s, 14905);
            eng.submit_round_actions(BattleAction::Skill { skill_id: 14905, target_pid: 0 }, BattleAction::Pass).unwrap();
            let rec = eng.arena.turn_records.iter().find(|r| r.skill == 14905).unwrap();
            let free = rec.anger_cost == 0;
            let doubled = rec.combo == 2;
            assert_eq!(free, doubled, "seed {}: anger_cost={} vs combo={} must ALWAYS match!", s, rec.anger_cost, rec.combo);
            if free { hit_proc += 1; } else { hit_miss += 1; }
        }
        assert!(hit_proc > 0 && hit_miss > 0, "expected both proc ({}) and non-proc ({}) across 30 seeds", hit_proc, hit_miss);
    }

    // 4. skill:14953 种子机枪: $gateValue dataflow (multi_hit_range(2,3) + gate_clear_self_buff -> sk_combo_add($gateValue))
    {
        let mut eng = make_engine(70004, 14953);
        eng.attach_buff(101, 3960, AttachBuffOpts { count: Some(3), ..Default::default() }, None);
        let v0 = eng.get_view_state();
        let sk0 = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 14953).unwrap();
        let combo_attr = sk0.attrs.as_ref().unwrap().get("combo").unwrap();
        assert_eq!(combo_attr.min_value, Some(5), "2 + 3 bullets = 5 min combo");
        assert_eq!(combo_attr.max_value, Some(6), "3 + 3 bullets = 6 max combo");
        assert_eq!(eng.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3960).map(|b| b.count).unwrap_or(0), 3);

        eng.submit_round_actions(BattleAction::Skill { skill_id: 14953, target_pid: 0 }, BattleAction::Pass).unwrap();
        let rec = eng.arena.turn_records.iter().find(|r| r.skill == 14953).unwrap();
        assert!(rec.combo == 5 || rec.combo == 6, "种子机枪 with 3 bullets must combo 5~6, got {}", rec.combo);
        let bullets_left = eng.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3960).map(|b| b.count).unwrap_or(0);
        assert_eq!(bullets_left, 0, "种子机枪 must clear all 奇异子弹");
    }

    // 5. skill:12983 欺骗空间: timing=hit gate_clear_oppo_shields -> sk_self_anger_full
    {
        // 5a: Oppo has a shield buff (buff:03451 星尘幻盾, shield=1) -> removed & self anger becomes 100
        let mut eng_hit = make_engine(70005, 12983);
        eng_hit.pet_mut(101).unwrap().anger = 30;
        eng_hit.attach_buff(201, 3451, AttachBuffOpts { round: Some(3), point: Some(200), ..Default::default() }, None);
        eng_hit.submit_round_actions(BattleAction::Skill { skill_id: 12983, target_pid: 0 }, BattleAction::Pass).unwrap();
        let has_shield = eng_hit.pet(201).unwrap().buffs.iter().any(|b| !b.removed && b.id == 3451);
        assert!(!has_shield, "欺骗空间 must clear opponent shield");
        assert_eq!(eng_hit.pet(101).unwrap().anger, 100, "欺骗空间 clearing shield must fill self anger to 100");

        // 5b: Oppo has NO shield -> self anger must NOT jump to 100
        let mut eng_none = make_engine(70005, 12983);
        eng_none.pet_mut(101).unwrap().anger = 30;
        eng_none.submit_round_actions(BattleAction::Skill { skill_id: 12983, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng_none.pet(101).unwrap().anger < 100, "without shield, 欺骗空间 must not fill anger to 100");
    }

    // 6. skill:11126 麻痹毒粉: timing=hit gate_chance_attach_oppo_buff + else branch
    {
        let mut got_para = false;
        let mut got_else_spk = false;
        for s in 1..=40u32 {
            let mut eng = make_engine(72000 + s, 11126);
            eng.submit_round_actions(BattleAction::Skill { skill_id: 11126, target_pid: 0 }, BattleAction::Pass).unwrap();
            let para = eng.pet(201).unwrap().buffs.iter().any(|b| !b.removed && b.id == 4);
            let spk = eng.pet(101).unwrap().spk_stage;
            if para {
                assert_eq!(spk, 0, "when 麻痹 succeeds, else branch must NOT trigger");
                got_para = true;
            } else if spk > 0 {
                assert_eq!(spk, 1);
                got_else_spk = true;
            }
        }
        assert!(got_para && got_else_spk, "expected both then(麻痹={}) and else(spk+1={}) outcomes", got_para, got_else_spk);
    }

    // 7. R24: skill:14411 暗影地煞绝 (gate_consume_self_hp(50) -> ignore oppo def & spf boosts; consumes 50 HP ONCE!)
    {
        let mut eng = make_engine(70007, 14411);
        eng.pet_mut(101).unwrap().hp = 500;
        eng.pet_mut(201).unwrap().def_stage = 4;
        eng.pet_mut(201).unwrap().spf_stage = 4;
        let v0 = eng.get_view_state();
        let sk0 = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 14411).unwrap();
        assert_eq!(sk0.attrs.as_ref().unwrap().get("oppoDefStage").unwrap().value, 0);
        assert_eq!(sk0.attrs.as_ref().unwrap().get("oppoSpfStage").unwrap().value, 0);
        assert_eq!(eng.pet(101).unwrap().hp, 500, "preview must NOT consume 50 HP");

        eng.submit_round_actions(BattleAction::Skill { skill_id: 14411, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 450, "暗影地煞绝 must consume 50 HP ONCE across oppoDefStage+oppoSpfStage");
    }

    // 8. R24: skill:15907 绝望妨主 (gate_remove_self_buff(11184) -> 2x power + dmg >= 230 + self 混乱)
    {
        let mut eng = make_engine(70008, 15907);
        eng.attach_buff(101, 11184, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        let v0 = eng.get_view_state();
        let sk0 = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 15907).unwrap();
        let pw = sk0.attrs.as_ref().unwrap().get("power").unwrap();
        assert_eq!(pw.value, pw.base * 2, "preview with 妨主 should show 2x power");
        assert!(sk0.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().min >= 230);
        assert!(eng.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11184), "preview must NOT consume 妨主");

        let hp_before = eng.pet(201).unwrap().hp;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 15907, target_pid: 0 }, BattleAction::Pass).unwrap();
        let dmg = hp_before - eng.pet(201).unwrap().hp;
        assert!(dmg >= 230, "绝望妨主 consuming 妨主 must deal >= 230 damage, got {}", dmg);
        assert!(eng.pet(101).unwrap().buffs.iter().all(|b| b.id != 11184 || b.removed), "妨主 must be removed");
        assert!(
            eng.logs.iter().any(|l| l.text.contains("混乱")),
            "绝望妨主 must apply 混乱 to self during hit (defaultRound=1 expires at round end)"
        );
    }

    // 9. R24: skill:18909 螺旋升天炮 (gate_chance(50) -> then: sure_crit+100% recoil, else: +100% dmg+full heal)
    {
        let mut got_then = false;
        let mut got_else = false;
        for s in 1..=30u32 {
            let mut eng = make_engine(73000 + s, 18909);
            eng.pet_mut(101).unwrap().hp = 2000;
            eng.pet_mut(101).unwrap().accuracy_stage = 6;
            eng.submit_round_actions(BattleAction::Skill { skill_id: 18909, target_pid: 0 }, BattleAction::Pass).unwrap();
            let rec = eng.arena.turn_records.iter().find(|r| r.skill == 18909).unwrap();
            assert_eq!(rec.hit, 1, "seed {} must hit with accuracy_stage=6", s);
            let hp_after = eng.pet(101).unwrap().hp;
            if hp_after == 5000 {
                got_else = true;
            } else {
                assert!(rec.critical > 0, "then branch must always crit");
                assert!(hp_after < 2000, "then branch must take recoil damage");
                got_then = true;
            }
        }
        assert!(got_then && got_else, "螺旋升天炮 should hit both then({}) and else({}) across 30 seeds", got_then, got_else);
    }

    // 10. R24: skill:13011 黄泉沙暴 ($gateValue cap 514 -> sk_power_add($gateValue))
    {
        let mut eng = make_engine(70010, 13011);
        eng.pet_mut(101).unwrap().hp = 1000;
        let v0 = eng.get_view_state();
        let sk0 = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 13011).unwrap();
        let pw = sk0.attrs.as_ref().unwrap().get("power").unwrap();
        assert_eq!(pw.value, pw.base + 514, "preview must show +514 capped power");
        assert_eq!(eng.pet(101).unwrap().hp, 1000, "preview must NOT drop HP to 1");

        eng.submit_round_actions(BattleAction::Skill { skill_id: 13011, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 1, "黄泉沙暴 must drop self HP to 1");
    }

    // 11. R24: skill:17700 恶影痛击 (gate_clear_oppo_buff_count_mul(11618, 10) -> sk_power_add($gateValue))
    {
        let mut eng = make_engine(70011, 17700);
        eng.attach_buff(201, 11618, AttachBuffOpts { count: Some(4), ..Default::default() }, None);
        let v0 = eng.get_view_state();
        let sk0 = v0.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 17700).unwrap();
        let pw = sk0.attrs.as_ref().unwrap().get("power").unwrap();
        assert_eq!(pw.value, pw.base + 40, "4 stacks * 10 = +40 power in preview");

        eng.submit_round_actions(BattleAction::Skill { skill_id: 17700, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng.pet(201).unwrap().buffs.iter().all(|b| b.id != 11618 || b.removed), "恶影痛击 must clear 罪恶之触");
    }

    // 12. R24: skill:15842 风车妖精 (gate_weather_is(20007) -> damage_minimum 150 else 100) & skill:16339 亡命炙针
    {
        let mut eng = make_engine(70012, 15842);
        let v_clear = eng.get_view_state();
        let sk_clear = v_clear.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 15842).unwrap();
        assert!(sk_clear.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().min >= 100);
        eng.arena.weather_id = 20007;
        let v_storm = eng.get_view_state();
        let sk_storm = v_storm.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 15842).unwrap();
        assert!(sk_storm.damage_preview.as_ref().unwrap().attack.as_ref().unwrap().min >= 150);

        let mut eng2 = make_engine(70013, 16339);
        let v_no = eng2.get_view_state();
        let combo_no = v_no.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 16339).unwrap().attrs.as_ref().unwrap().get("combo").unwrap().clone();
        assert_eq!((combo_no.min_value, combo_no.max_value), (Some(4), Some(6)));
        eng2.attach_buff(101, 11284, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        let v_yes = eng2.get_view_state();
        let combo_yes = v_yes.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 16339).unwrap().attrs.as_ref().unwrap().get("combo").unwrap().clone();
        assert_eq!(combo_yes.value, 6);
        eng2.submit_round_actions(BattleAction::Skill { skill_id: 16339, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng2.arena.turn_records.iter().find(|r| r.skill == 16339).unwrap().combo, 6);
        assert!(eng2.pet(101).unwrap().buffs.iter().all(|b| b.id != 11284 || b.removed));
    }

    // 13. R25: skill:14420 暗煞绝影 (共享自身弱化: copies self debuffs to oppo without clearing self)
    {
        let mut eng = make_engine(70014, 14420);
        eng.pet_mut(101).unwrap().atk_stage = -2;
        eng.pet_mut(101).unwrap().def_stage = -1;
        eng.pet_mut(101).unwrap().accuracy_stage = 6;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 14420, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!((eng.pet(201).unwrap().atk_stage, eng.pet(201).unwrap().def_stage), (-2, -1));
        assert_eq!((eng.pet(101).unwrap().atk_stage, eng.pet(101).unwrap().def_stage), (-2, -1));
    }

    // 14. R25: skill:18480 寒月冰舞 (使自身强化翻倍 + values 恢复自身最大体力1/3最多350)
    {
        let mut eng = make_engine(70015, 18480);
        eng.pet_mut(101).unwrap().atk_stage = 2;
        eng.pet_mut(101).unwrap().hp = 1000;
        eng.attach_buff(201, 11913, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 18480, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().atk_stage, 4, "使自身强化翻倍 should double atk_stage 2->4");
        assert_eq!(eng.pet(101).unwrap().def_stage, 2, "self_defense_up(1) then double -> 2");
        assert_eq!(eng.pet(101).unwrap().hp, 1350, "mhp=5000 1/3 capped at 350 -> 1350");
    }

    // 15. R25: skill:17820 万劫轮回 (values 吸收对手最大体力1/4最多150)
    {
        let mut eng = make_engine(70016, 17820);
        eng.pet_mut(101).unwrap().hp = 1000;
        eng.pet_mut(101).unwrap().accuracy_stage = 6;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 17820, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(101).unwrap().hp, 1150, "oppo mhp=5000 1/4 capped at 150 drain");
    }

    // 16. R25: skill:16743 虫群壁垒 (gate_self_no_max_debuff -> 弱化自身全能力2级 + 印记)
    {
        let mut eng = make_engine(70017, 16743);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 16743, target_pid: 0 }, BattleAction::Pass).unwrap();
        let p = eng.pet(101).unwrap();
        assert_eq!((p.atk_stage, p.def_stage, p.spk_stage, p.spf_stage, p.spd_stage), (-2, -2, -2, -2, -2));
        assert!(p.buffs.iter().any(|b| !b.removed && b.id == 11373));

        let mut eng_max = make_engine(70018, 16743);
        eng_max.pet_mut(101).unwrap().atk_stage = -6;
        eng_max.submit_round_actions(BattleAction::Skill { skill_id: 16743, target_pid: 0 }, BattleAction::Pass).unwrap();
        let pm = eng_max.pet(101).unwrap();
        assert_eq!(pm.def_stage, 0, "when any stat is already -6, gate must fail");
        assert!(pm.buffs.iter().all(|b| b.id != 11373 || b.removed));
    }

    // 17. R25: skill:13967 龙王的怒击 (gate_consec_chance(R=20) -> sk_power_mul(2))
    {
        let mut eng = make_engine(70019, 13967);
        let v1 = eng.get_view_state();
        let pw1 = v1.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 13967).unwrap().attrs.as_ref().unwrap().get("power").unwrap().clone();
        assert_eq!(pw1.value, pw1.base * 2, "first use preview must be deterministic 2x power");
        assert_eq!(pw1.modifiers[0].chance, None, "first use must not be chance-based");

        eng.submit_round_actions(BattleAction::Skill { skill_id: 13967, target_pid: 0 }, BattleAction::Pass).unwrap();
        let v2 = eng.get_view_state();
        let pw2 = v2.teams[0].active.as_ref().unwrap().skills.iter().find(|s| s.id == 13967).unwrap().attrs.as_ref().unwrap().get("power").unwrap().clone();
        assert_eq!(pw2.modifiers[0].chance, Some(20), "consecutive use preview must report 20% chance-based 2x power");
    }

    // 18. R26: skill:10985 暗之衣 (clear oppo spd boost normally; reverse oppo spd boost in Night weather:20009)
    {
        let mut eng = make_engine(70020, 10985);
        eng.pet_mut(201).unwrap().spd_stage = 3;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 10985, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng.pet(201).unwrap().spd_stage, 0, "outside Night, 暗之衣 must clear oppo spd boost");

        let mut eng_n = make_engine(70021, 10985);
        eng_n.arena.weather_id = 20009;
        eng_n.pet_mut(201).unwrap().spd_stage = 3;
        eng_n.submit_round_actions(BattleAction::Skill { skill_id: 10985, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_n.pet(201).unwrap().spd_stage, -3, "in Night, 暗之衣 must reverse oppo spd boost");
    }

    // 19. R26: skill:18435 熔骨净圣炎 (high HP reverses oppo def/spf boosts; HP < 1/2 sets changed def/spf to -6)
    {
        let mut eng_hi = make_engine(70022, 18435);
        eng_hi.pet_mut(101).unwrap().accuracy_stage = 6;
        eng_hi.pet_mut(201).unwrap().def_stage = 2;
        eng_hi.pet_mut(201).unwrap().spf_stage = -1;
        eng_hi.submit_round_actions(BattleAction::Skill { skill_id: 18435, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!((eng_hi.pet(201).unwrap().def_stage, eng_hi.pet(201).unwrap().spf_stage), (-2, -1));

        let mut eng_lo = make_engine(70023, 18435);
        eng_lo.pet_mut(101).unwrap().hp = 1000;
        eng_lo.pet_mut(101).unwrap().accuracy_stage = 6;
        eng_lo.pet_mut(201).unwrap().def_stage = 2;
        eng_lo.pet_mut(201).unwrap().spf_stage = -1;
        eng_lo.submit_round_actions(BattleAction::Skill { skill_id: 18435, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!((eng_lo.pet(201).unwrap().def_stage, eng_lo.pet(201).unwrap().spf_stage), (-6, -6));
    }

    // 20. R26: skill:18622 尘云幻象 (doubles oppo def/spf debuffs then deals (def_lv + spf_lv) * 50 fixed hurt)
    {
        let mut eng = make_engine(70024, 18622);
        eng.pet_mut(201).unwrap().def_stage = -2;
        eng.pet_mut(201).unwrap().spf_stage = -1;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 18622, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!((eng.pet(201).unwrap().def_stage, eng.pet(201).unwrap().spf_stage), (-4, -2));
        assert_eq!(5000 - eng.pet(201).unwrap().hp, 300, "(4 + 2) * 50 = 300 fixed hurt");
    }

    // 21. R26: skill:18813 阳翼回展 (when=any gate reverses 7-stat oppo boosts and boosts self all 5 stats +1)
    {
        let mut eng = make_engine(70025, 18813);
        eng.pet_mut(201).unwrap().atk_stage = 3;
        eng.pet_mut(201).unwrap().evasion_stage = 2;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 18813, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!((eng.pet(201).unwrap().atk_stage, eng.pet(201).unwrap().evasion_stage), (-3, -2));
        let p = eng.pet(101).unwrap();
        assert_eq!((p.atk_stage, p.def_stage, p.spk_stage, p.spf_stage, p.spd_stage), (1, 1, 1, 1, 1));
    }

    // 22. R26: skill:18879 日月祥光 & skill:16987 天降金币 (gate_rand_range exact split + non-lethal self hurt)
    {
        let mut eng = make_engine(70026, 18879);
        eng.submit_round_actions(BattleAction::Skill { skill_id: 18879, target_pid: 0 }, BattleAction::Pass).unwrap();
        let self_loss = 5000 - eng.pet(101).unwrap().hp;
        let oppo_loss = 5000 - eng.pet(201).unwrap().hp;
        assert!(self_loss > 0 && self_loss <= 300, "self_loss={} must be in (0, 300]", self_loss);
        assert!(oppo_loss >= 300 - self_loss, "oppo_loss={} must include at least 300 - self_loss={}", oppo_loss, 300 - self_loss);

        let mut eng_nl = make_engine(70027, 18879);
        eng_nl.pet_mut(101).unwrap().hp = 1;
        eng_nl.submit_round_actions(BattleAction::Skill { skill_id: 18879, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_nl.pet(101).unwrap().hp, 1, "日月祥光 self damage must be non-lethal");

        let mut saw_split = false;
        for s in 1..=12u32 {
            let mut eng_coins = make_engine(70100 + s, 16987);
            eng_coins.submit_round_actions(BattleAction::Skill { skill_id: 16987, target_pid: 0 }, BattleAction::Pass).unwrap();
            let c1 = eng_coins.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11429).map(|b| b.count).unwrap_or(0);
            let c2 = eng_coins.pet(201).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11429).map(|b| b.count).unwrap_or(0);
            assert!(c1 + c2 == 7 || (c1 == 0 && c2 == 0), "天降金币 must split 7 coins (or self-clear at 7), got ({}, {})", c1, c2);
            if c1 > 0 && c2 > 0 && c1 + c2 == 7 { saw_split = true; }
        }
        assert!(saw_split, "expected at least one non-trivial 7-coin split across 12 seeds");
    }

    // 23. R27: parameterized N-item actions (13062 clear 2 distinct boosts, 11757 copy 2 distinct boosts, 18459 steal $gateValue boosts, 18628 debuff 4 distinct stats)
    {
        // skill:13062 二维控制: clears exactly 2 distinct positive boosts on oppo
        let mut eng = make_engine(70201, 13062);
        eng.pet_mut(201).unwrap().atk_stage = 2;
        eng.pet_mut(201).unwrap().def_stage = 3;
        eng.pet_mut(201).unwrap().spk_stage = 4;
        eng.submit_round_actions(BattleAction::Skill { skill_id: 13062, target_pid: 0 }, BattleAction::Pass).unwrap();
        let o = eng.pet(201).unwrap();
        let rem_boosts = [o.atk_stage, o.def_stage, o.spk_stage].iter().filter(|&&v| v > 0).count();
        assert_eq!(rem_boosts, 1, "二维控制 must clear 2 of 3 oppo boosts, leaving 1");

        // skill:11757 极限涂鸦: with both 03378 & 03379, copies 2 distinct positive boosts from oppo
        let mut eng2 = make_engine(70202, 11757);
        eng2.attach_buff(101, 3378, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng2.attach_buff(101, 3379, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng2.pet_mut(201).unwrap().atk_stage = 2;
        eng2.pet_mut(201).unwrap().def_stage = 3;
        eng2.pet_mut(201).unwrap().spd_stage = 4;
        eng2.submit_round_actions(BattleAction::Skill { skill_id: 11757, target_pid: 0 }, BattleAction::Pass).unwrap();
        let p2 = eng2.pet(101).unwrap();
        let copied = [p2.atk_stage, p2.def_stage, p2.spd_stage].iter().filter(|&&v| v > 0).count();
        assert_eq!(copied, 2, "极限涂鸦 must copy exactly 2 distinct boosts from oppo");

        // skill:18459 镜像虹膜: consumes up to 4 影钩 (11906) and steals $gateValue distinct boosts
        let mut eng3 = make_engine(70203, 18459);
        eng3.attach_buff(101, 11906, AttachBuffOpts { count: Some(3), ..Default::default() }, None);
        eng3.pet_mut(201).unwrap().atk_stage = 2;
        eng3.pet_mut(201).unwrap().def_stage = 2;
        eng3.pet_mut(201).unwrap().spk_stage = 2;
        eng3.pet_mut(201).unwrap().spf_stage = 2;
        eng3.submit_round_actions(BattleAction::Skill { skill_id: 18459, target_pid: 0 }, BattleAction::Pass).unwrap();
        let p3 = eng3.pet(101).unwrap();
        let o3 = eng3.pet(201).unwrap();
        assert_eq!([p3.atk_stage, p3.def_stage, p3.spk_stage, p3.spf_stage].iter().filter(|&&v| v == 2).count(), 3);
        assert_eq!([o3.atk_stage, o3.def_stage, o3.spk_stage, o3.spf_stage].iter().filter(|&&v| v == 2).count(), 1);

        // skill:18628 泯灭龙心: merged sk_rand_oppo_stat_sub(N=4, M=1) debuffs 4 distinct stats by 1
        let mut eng4 = make_engine(70204, 18628);
        eng4.submit_round_actions(BattleAction::Skill { skill_id: 18628, target_pid: 0 }, BattleAction::Pass).unwrap();
        let o4 = eng4.pet(201).unwrap();
        let debuffed = [o4.atk_stage, o4.def_stage, o4.spk_stage, o4.spf_stage, o4.spd_stage].iter().filter(|&&v| v == -1).count();
        assert_eq!(debuffed, 4, "泯灭龙心 must debuff exactly 4 distinct stats by -1");
    }

    // 24. R28: attachBuff actual delta return + emblem:300147 count fix + feature:1137 (no vars.ghostConsumed) + Plan A actions
    {
        let make_ghost_engine = |seed: u32, with_emblem: bool, with_feature: bool| {
            let setup = BattleSetup {
                seed,
                weather_id: 0,
                allow_items: false,
                left_team: SideSetupInput {
                    bag_items: vec![],
                    pets: vec![PetSetupInput {
                        monster_id: 3,
                        mhp: Some(5000),
                        hp: Some(5000),
                        normal_skill_ids: Some(vec![11797]),
                        feature_id: Some(if with_feature { 1137 } else { 0 }),
                        emblems: Some(if with_emblem { vec![300147] } else { vec![] }),
                        ..Default::default()
                    }],
                },
                right_team: SideSetupInput {
                    bag_items: vec![],
                    pets: vec![PetSetupInput {
                        monster_id: 6,
                        mhp: Some(5000),
                        hp: Some(5000),
                        normal_skill_ids: Some(vec![10023]),
                        feature_id: Some(0),
                        emblems: Some(vec![]),
                        ..Default::default()
                    }],
                },
                record_timeline: false,
            };
            BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap()
        };

        // (a) 11797 without emblem: 1~2 ghosts -> never > 2, def +1, spf 0
        for s in 70300..70308 {
            let mut eng = make_ghost_engine(s, false, false);
            eng.submit_round_actions(BattleAction::Skill { skill_id: 11797, target_pid: 0 }, BattleAction::Pass).unwrap();
            let p = eng.pet(101).unwrap();
            let g = p.buffs.iter().find(|b| !b.removed && b.id == 3387).map(|b| b.count).unwrap_or(0);
            assert!((1..=2).contains(&g), "without emblem 11797 gains 1..=2 ghosts, got {}", g);
            assert_eq!(p.def_stage, 1);
            assert_eq!(p.spf_stage, 0);
        }

        // (b) 11797 WITH emblem:300147 (+1 count): gains 2..=3 ghosts; spf +1 iff gained == 3
        let mut saw_two = false;
        let mut saw_three = false;
        for s in 70310..70330 {
            let mut eng = make_ghost_engine(s, true, false);
            eng.submit_round_actions(BattleAction::Skill { skill_id: 11797, target_pid: 0 }, BattleAction::Pass).unwrap();
            let p = eng.pet(101).unwrap();
            let g = p.buffs.iter().find(|b| !b.removed && b.id == 3387).map(|b| b.count).unwrap_or(0);
            assert!((2..=3).contains(&g), "with emblem:300147 11797 must gain 2..=3 ghosts, got {}", g);
            assert_eq!(p.def_stage, 1);
            if g == 3 {
                assert_eq!(p.spf_stage, 1, "gained 3 > 2 must trigger spf +1");
                saw_three = true;
            } else {
                assert_eq!(p.spf_stage, 0, "gained 2 <= 2 must not trigger spf +1");
                saw_two = true;
            }
        }
        assert!(saw_two && saw_three, "expected both gained=2 and gained=3 across seeds");

        // (c) 11797 starting at 10 ghosts + emblem:300147 + feature:1137 (consumes 11 on after hook -> 狂欢时刻 3388)
        //     Proves attachBuff returns delta BEFORE after-hook consumption, without vars.ghostConsumed!
        let mut saw_consumed_and_spf = false;
        for s in 70340..70360 {
            let mut eng = make_ghost_engine(s, true, true);
            // Seed 9 so emblem:300147 (+1) brings pre-cast count to exactly 10 (not yet >= 11)
            eng.attach_buff(101, 3387, AttachBuffOpts { count: Some(9), count_op: Some("set".to_string()), ..Default::default() }, None);
            assert_eq!(eng.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3387).map(|b| b.count).unwrap_or(0), 10);
            eng.submit_round_actions(BattleAction::Skill { skill_id: 11797, target_pid: 0 }, BattleAction::Pass).unwrap();
            let p = eng.pet(101).unwrap();
            let has_carnival = p.buffs.iter().any(|b| !b.removed && b.id == 3388);
            let rem_ghost = p.buffs.iter().find(|b| !b.removed && b.id == 3387).map(|b| b.count).unwrap_or(0);
            assert!(has_carnival, "10 + (2..=3) >= 11 must trigger feature:1137 狂欢时刻");
            assert!((1..=2).contains(&rem_ghost), "after consuming 11, 1..=2 ghosts remain, got {}", rem_ghost);
            if rem_ghost == 2 {
                assert_eq!(p.spf_stage, 1, "gained 3 (10+3-11=2) must still trigger spf +1 despite feature:1137 consumption");
                saw_consumed_and_spf = true;
            } else {
                assert_eq!(p.spf_stage, 0);
            }
        }
        assert!(saw_consumed_and_spf, "expected at least one seed gaining 3 on top of 10 ghosts");

        // (d) 11797 under 狂欢时刻 (3388 blocks 3387): attachBuff returns 0 -> def +1, spf 0, ghosts 0
        let mut eng_blk = make_ghost_engine(70370, true, false);
        eng_blk.attach_buff(101, 3388, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_blk.submit_round_actions(BattleAction::Skill { skill_id: 11797, target_pid: 0 }, BattleAction::Pass).unwrap();
        let pb = eng_blk.pet(101).unwrap();
        assert_eq!(pb.buffs.iter().find(|b| !b.removed && b.id == 3387).map(|b| b.count).unwrap_or(0), 0);
        assert_eq!(pb.def_stage, 1);
        assert_eq!(pb.spf_stage, 0);

        // (e) skill:12795 冥咒: clears highest-stat boost (make_engine sets oppo specific_def=800 > atk); else weakens highest stat by 1
        let mut eng_mz1 = make_engine(70380, 12795);
        eng_mz1.pet_mut(201).unwrap().atk_stage = 2;
        eng_mz1.pet_mut(201).unwrap().def_stage = 1;
        eng_mz1.submit_round_actions(BattleAction::Skill { skill_id: 12795, target_pid: 0 }, BattleAction::Pass).unwrap();
        let om1 = eng_mz1.pet(201).unwrap();
        assert_eq!(om1.def_stage, 0, "冥咒 clears highest-stat boost (def=800)");
        assert_eq!(om1.atk_stage, 2, "冥咒 leaves lower-stat boost (atk) intact");

        let mut eng_mz2 = make_engine(70381, 12795);
        eng_mz2.submit_round_actions(BattleAction::Skill { skill_id: 12795, target_pid: 0 }, BattleAction::Pass).unwrap();
        let om2 = eng_mz2.pet(201).unwrap();
        let total_debuff = [om2.atk_stage, om2.def_stage, om2.spk_stage, om2.spf_stage, om2.spd_stage].iter().filter(|&&v| v == -1).count();
        assert_eq!(total_debuff, 1, "冥咒 with no boosts weakens highest stat by -1");

        // (f) skill:18546 同轴双星: gate checks sum < 6 once, then resets BOTH spd stages to -3
        let mut eng_tz = make_engine(70382, 18546);
        eng_tz.pet_mut(101).unwrap().spd_stage = -1;
        eng_tz.pet_mut(201).unwrap().spd_stage = -2;
        eng_tz.submit_round_actions(BattleAction::Skill { skill_id: 18546, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_tz.pet(101).unwrap().spd_stage, -3);
        assert_eq!(eng_tz.pet(201).unwrap().spd_stage, -3);

        // (g) skill:18632 狂虐龙爪: copies and reverses oppo def/spf boosts
        let mut eng_kn = make_engine(70383, 18632);
        eng_kn.pet_mut(201).unwrap().def_stage = 2;
        eng_kn.pet_mut(201).unwrap().spf_stage = 3;
        eng_kn.submit_round_actions(BattleAction::Skill { skill_id: 18632, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_kn.pet(101).unwrap().def_stage, 2);
        assert_eq!(eng_kn.pet(101).unwrap().spf_stage, 3);
        assert_eq!(eng_kn.pet(201).unwrap().def_stage, -2);
        assert_eq!(eng_kn.pet(201).unwrap().spf_stage, -3);

        // (h) skill:18673 星削: reduces oppo boosts by self buff:12006 count, clamped at 0
        let mut eng_xx = make_engine(70384, 18673);
        eng_xx.attach_buff(101, 12006, AttachBuffOpts { count: Some(3), count_op: Some("set".to_string()), ..Default::default() }, None);
        eng_xx.pet_mut(201).unwrap().atk_stage = 2;
        eng_xx.pet_mut(201).unwrap().def_stage = 5;
        eng_xx.pet_mut(201).unwrap().spd_stage = -2;
        eng_xx.submit_round_actions(BattleAction::Skill { skill_id: 18673, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_xx.pet(201).unwrap().atk_stage, 0);
        assert_eq!(eng_xx.pet(201).unwrap().def_stage, 2);
        assert_eq!(eng_xx.pet(201).unwrap().spd_stage, -2);

        // (i) skill:18816 镜曙黎神咏: steals oppo boosts + under weather:20022 adds +1 self boosts & -1 oppo debuffs
        let mut eng_js = make_engine(70385, 18816);
        eng_js.arena.weather_id = 20022;
        eng_js.pet_mut(201).unwrap().atk_stage = 2;
        eng_js.pet_mut(201).unwrap().def_stage = -1;
        eng_js.submit_round_actions(BattleAction::Skill { skill_id: 18816, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_js.pet(101).unwrap().atk_stage, 3, "stole +2 then +1 under 烈日 -> +3");
        assert_eq!(eng_js.pet(201).unwrap().atk_stage, 0);
        assert_eq!(eng_js.pet(201).unwrap().def_stage, -2, "oppo debuff -1 -> -2 under 烈日");
    }

    // 25. R29: buff/emblem/feature zero-new-action template regressions
    {
        // (a) buff:11511 狂暴值 (maxCount=10): multi-block chunk conversion (start: 7 -> rem 2, +1 of 11512; change: +5 -> rem 2, +2 of 11512)
        let mut eng_kb = make_engine(70401, 10023);
        eng_kb.attach_buff(101, 11511, AttachBuffOpts { count: Some(7), count_op: Some("set".to_string()), ..Default::default() }, None);
        let p_kb = eng_kb.pet(101).unwrap();
        assert_eq!(p_kb.buffs.iter().find(|b| !b.removed && b.id == 11511).map(|b| b.count).unwrap_or(0), 2);
        assert_eq!(p_kb.buffs.iter().find(|b| !b.removed && b.id == 11512).map(|b| b.count).unwrap_or(0), 1);
        eng_kb.attach_buff(101, 11511, AttachBuffOpts { count: Some(5), count_op: Some("add".to_string()), ..Default::default() }, None);
        let p_kb2 = eng_kb.pet(101).unwrap();
        assert_eq!(p_kb2.buffs.iter().find(|b| !b.removed && b.id == 11511).map(|b| b.count).unwrap_or(0), 2);
        assert_eq!(p_kb2.buffs.iter().find(|b| !b.removed && b.id == 11512).map(|b| b.count).unwrap_or(0), 2);

        // (b) buff:11304 秘隐: floor-step evasion rate (+25 base + 9 per 1/6 lost HP, integer floor not fractional!)
        let mut eng_my = make_engine(70402, 10023);
        eng_my.attach_buff(101, 11304, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_my.pet_mut(101).unwrap().hp = 3750; // lost = 1250 = 1.5/6 of 5000 -> floor(1.5) = 1 step -> 25 + 9 = 34
        let eva1 = eng_my.read_pet_attr(101, "evasionRate").value;
        assert_eq!(eva1, 34, "秘隐 must use exact integer 1/6 step floor (25 + 9 = 34), got {}", eva1);

        // (c) buff:11898 光·六翼: default value 150 on attach (when value=0), physical skill (10001) adds +100 value (capped 700)
        let mut eng_ly = make_engine(70403, 10001);
        eng_ly.attach_buff(101, 11898, AttachBuffOpts { round: Some(5), value: Some(0), ..Default::default() }, None);
        assert_eq!(eng_ly.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11898).map(|b| b.value).unwrap_or(0), 150);
        eng_ly.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_ly.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11898).map(|b| b.value).unwrap_or(0), 250);

        // (d) buff:03940 神羽强化: parameterized round-end 2 distinct random stats +1
        let mut eng_sy = make_engine(70404, 10023);
        eng_sy.attach_buff(101, 3940, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_sy.submit_round_actions(BattleAction::Pass, BattleAction::Pass).unwrap();
        let p_sy = eng_sy.pet(101).unwrap();
        let boosted = [p_sy.atk_stage, p_sy.def_stage, p_sy.spk_stage, p_sy.spf_stage, p_sy.spd_stage].iter().filter(|&&v| v == 1).count();
        assert_eq!(boosted, 2, "神羽强化 must boost exactly 2 distinct stats by +1 on round end");

        // (e) emblem:300640 冥王: oppo boosts <= 3 -> heals 75 HP at round end
        let setup_mw = BattleSetup {
            seed: 70405,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(4000),
                    normal_skill_ids: Some(vec![10023]),
                    feature_id: Some(0),
                    emblems: Some(vec![300640]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10023]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_mw = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_mw).unwrap();
        eng_mw.pet_mut(201).unwrap().atk_stage = 2;
        eng_mw.submit_round_actions(BattleAction::Pass, BattleAction::Pass).unwrap();
        assert_eq!(eng_mw.pet(101).unwrap().hp, 4075, "冥王 emblem must heal 75 when oppo boosts <= 3");
    }

    // 26. R30: approved BFE actions (feature:1450 7-block HP stance, buff:11936 7-block boost intercept, buff:03155 transfer+1, buff:11941 disable feature, buff:12069 世录星, emblem:300531 界灵)
    {
        // (a) feature:1450 蒙奇帝特性: >=2/3 -> 11152; <2/3 -> swaps to 11153; heal back >=2/3 -> swaps back to 11152
        let setup_mqd = BattleSetup {
            seed: 70501,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(3000),
                    hp: Some(3000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(1450),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(3000),
                    hp: Some(3000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_mqd = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_mqd).unwrap();
        assert!(eng_mqd.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11152), "starts at >=2/3 with 11152");
        assert!(!eng_mqd.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11153));
        eng_mqd.change_pet_state(101, "hp", "sub", 1500.0, 0); // 1500 < 2000
        assert!(!eng_mqd.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11152));
        assert!(eng_mqd.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11153), "below 2/3 switches to 11153");
        eng_mqd.change_pet_state(101, "hp", "add", 1000.0, 0); // 2500 >= 2000
        assert!(eng_mqd.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11152), "healed >=2/3 switches back to 11152");
        assert!(!eng_mqd.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11153));

        // (b) buff:11936 星空汲取: 7-block intercept converts oppo boost into self boost
        let mut eng_xk = make_engine(70502, 10001);
        eng_xk.attach_buff(101, 11936, AttachBuffOpts { round: Some(2), ..Default::default() }, None);
        eng_xk.change_pet_state(201, "atk", "add", 2.0, 0);
        assert_eq!(eng_xk.pet(201).unwrap().atk_stage, 0, "星空汲取 blocks oppo atk boost");
        assert_eq!(eng_xk.pet(101).unwrap().atk_stage, 2, "星空汲取 transfers oppo atk boost to self");

        // (c) buff:03155 武者之心: attacked transfers buff to oppo with count + 1 (capped at 5)
        let mut eng_wz = make_engine(70503, 10001);
        eng_wz.attach_buff(201, 3155, AttachBuffOpts { count: Some(2), count_op: Some("set".to_string()), ..Default::default() }, None);
        eng_wz.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(!eng_wz.pet(201).unwrap().buffs.iter().any(|b| !b.removed && b.id == 3155), "武者之心 removed from defender");
        assert_eq!(eng_wz.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3155).map(|b| b.count).unwrap_or(0), 3, "武者之心 transferred to attacker with count+1=3");

        // (d) buff:11941 星尘湮灭: disables self feature
        let mut eng_xc = make_engine(70504, 10001);
        eng_xc.attach_buff(101, 11941, AttachBuffOpts { round: Some(2), ..Default::default() }, None);
        assert_eq!(eng_xc.read_pet_attr(101, "featureEnabled").value, 0);

        // (e) buff:12069 世录星: skill:10001 (power=40, physical) with anger=20 (<40) clears oppo boosts & heals 40*3/2 = 60
        let mut eng_sl = make_engine(70505, 10001);
        eng_sl.pet_mut(101).unwrap().hp = 4000;
        eng_sl.pet_mut(101).unwrap().anger = 20;
        eng_sl.pet_mut(201).unwrap().atk_stage = 3;
        eng_sl.attach_buff(101, 12069, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_sl.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_sl.pet(201).unwrap().atk_stage, 0, "世录星 power(40) > anger(20) clears oppo boosts");
        assert_eq!(eng_sl.pet(101).unwrap().hp, 4060, "世录星 attack skill heals power*3/2 = 60");

        // (f) emblem:300531 界灵: lethal hit heals to full HP and attaches buff:11436
        let setup_jl = BattleSetup {
            seed: 70506,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(3000),
                    hp: Some(10),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![300531]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(3000),
                    hp: Some(3000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_jl = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_jl).unwrap();
        eng_jl.submit_round_actions(BattleAction::Pass, BattleAction::Skill { skill_id: 10001, target_pid: 0 }).unwrap();
        assert_eq!(eng_jl.pet(101).unwrap().hp, 2700, "界灵 lethal absorb heals to 3000 mhp, then 重生献祭 (11436) deducts 10% (300) at round end");
        assert!(eng_jl.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11436), "界灵 must attach 重生献祭 (11436)");
    }

    // 27. R31: zero-vars fake-vars cleanup + appearedRecords first-entry + next-round / next-skill buff templates
    {
        // (a) emblem:300157 星钻 (zero-vars em_skill_eq_dmg_dealt_attack_add): +15 damage on skill:12195 vs baseline
        let run_xz = |emblems: Vec<i32>| -> i32 {
            let setup = BattleSetup {
                seed: 70601,
                weather_id: 0,
                allow_items: false,
                left_team: SideSetupInput {
                    bag_items: vec![],
                    pets: vec![PetSetupInput {
                        monster_id: 3,
                        mhp: Some(5000),
                        hp: Some(5000),
                        normal_skill_ids: Some(vec![12195]),
                        feature_id: Some(0),
                        emblems: Some(emblems),
                        ..Default::default()
                    }],
                },
                right_team: SideSetupInput {
                    bag_items: vec![],
                    pets: vec![PetSetupInput {
                        monster_id: 6,
                        mhp: Some(5000),
                        hp: Some(5000),
                        normal_skill_ids: Some(vec![10001]),
                        feature_id: Some(0),
                        emblems: Some(vec![]),
                        ..Default::default()
                    }],
                },
                record_timeline: false,
            };
            let mut eng = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup).unwrap();
            eng.pet_mut(101).unwrap().anger = 100;
            eng.submit_round_actions(BattleAction::Skill { skill_id: 12195, target_pid: 0 }, BattleAction::Pass).unwrap();
            5000 - eng.pet(201).unwrap().hp
        };
        assert_eq!(run_xz(vec![300157]) - run_xz(vec![]), 15, "星钻 emblem must add +15 damage on skill:12195 without vars");

        // (b) feature:1577 神盾破坏王特性 (zero-vars appearedRecords first-entry): bench pet does not get shield at start, gets it on 1st switch-in, NOT on 2nd switch-in
        let setup_fe = BattleSetup {
            seed: 70602,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![
                    PetSetupInput {
                        monster_id: 3,
                        mhp: Some(3000),
                        hp: Some(3000),
                        normal_skill_ids: Some(vec![10001]),
                        feature_id: Some(0),
                        emblems: Some(vec![]),
                        ..Default::default()
                    },
                    PetSetupInput {
                        monster_id: 3,
                        mhp: Some(3000),
                        hp: Some(3000),
                        normal_skill_ids: Some(vec![10001]),
                        feature_id: Some(1577),
                        emblems: Some(vec![]),
                        ..Default::default()
                    },
                ],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(3000),
                    hp: Some(3000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_fe = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_fe).unwrap();
        assert!(!eng_fe.pet(102).unwrap().buffs.iter().any(|b| !b.removed && b.id == 4106), "bench pet must NOT receive 神盾 at onGameStart");
        eng_fe.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_fe.pet(102).unwrap().buffs.iter().find(|b| !b.removed && b.id == 4106).map(|b| b.value).unwrap_or(0), 200, "1st switch-in grants 神盾 value=200");
        eng_fe.remove_buff(102, 4106);
        eng_fe.submit_round_actions(BattleAction::Switch { to_pid: 101 }, BattleAction::Pass).unwrap();
        eng_fe.submit_round_actions(BattleAction::Switch { to_pid: 102 }, BattleAction::Pass).unwrap();
        assert!(!eng_fe.pet(102).unwrap().buffs.iter().any(|b| !b.removed && b.id == 4106), "2nd switch-in must NOT re-grant 神盾");

        // (c) feature:1120 熊武郎特性 (zero-vars onSkillDefault(any) + currentMoveRecord.critical): +1 normal, +2 on crit
        let setup_xwl = BattleSetup {
            seed: 70603,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10002]),
                    feature_id: Some(1120),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_xwl = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_xwl).unwrap();
        eng_xwl.pet_mut(101).unwrap().anger = 100;
        eng_xwl.submit_round_actions(BattleAction::Skill { skill_id: 10002, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_xwl.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3299).map(|b| b.count).unwrap_or(0), 1, "熊武郎 normal special attack gives 1 元气");
        eng_xwl.attach_buff(101, 3739, AttachBuffOpts { round: Some(3), ..Default::default() }, None); // 亡命赌局: next atk sure crit + remove
        eng_xwl.submit_round_actions(BattleAction::Skill { skill_id: 10002, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_xwl.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3299).map(|b| b.count).unwrap_or(0), 3, "熊武郎 crit special attack gives +2 元气 (total 3)");
        assert!(!eng_xwl.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 3739), "亡命赌局 removed after attack skill");

        // (d) buff:03156 绝影 (zero-vars bf_oppo_skill_eq_dmg_taken_add): oppo skill:10929 deals +200 extra
        let run_jy = |has_buff: bool| -> i32 {
            let mut eng = make_engine(70604, 10929);
            eng.pet_mut(101).unwrap().anger = 100;
            if has_buff {
                eng.attach_buff(201, 3156, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
            }
            eng.submit_round_actions(BattleAction::Skill { skill_id: 10929, target_pid: 0 }, BattleAction::Pass).unwrap();
            5000 - eng.pet(201).unwrap().hp
        };
        assert_eq!(run_jy(true) - run_jy(false), 200, "绝影 buff must add +200 damage taken from 极光 (10929)");

        // (e) buff:03493 迅疾 (bf_next_round_self_priority_add): inactive in attach round, +1 priority in next round
        let mut eng_xj = make_engine(70605, 10001);
        eng_xj.attach_buff(101, 3493, AttachBuffOpts { round: Some(2), ..Default::default() }, None);
        assert_eq!(eng_xj.read_skill_attr(101, 10001, "priority", true).value, 0, "迅疾 inactive during round 1");
        eng_xj.submit_round_actions(BattleAction::Pass, BattleAction::Pass).unwrap();
        assert_eq!(eng_xj.read_skill_attr(101, 10001, "priority", true).value, 1, "迅疾 grants +1 priority in round 2");

        // (f) buff:03739 亡命赌局 survives status skill & buff:03780 充能 consumes 1 layer per attack skill
        let setup_cn = BattleSetup {
            seed: 70606,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10023, 10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_cn = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_cn).unwrap();
        eng_cn.pet_mut(101).unwrap().anger = 100;
        eng_cn.attach_buff(101, 3739, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_cn.attach_buff(101, 3780, AttachBuffOpts { round: Some(3), count: Some(2), count_op: Some("set".to_string()), ..Default::default() }, None);
        eng_cn.submit_round_actions(BattleAction::Skill { skill_id: 10023, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng_cn.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 3739), "亡命赌局 survives status skill");
        assert_eq!(eng_cn.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3780).map(|b| b.count).unwrap_or(0), 2, "充能 survives status skill");
        eng_cn.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(!eng_cn.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 3739), "亡命赌局 consumed after attack skill");
        assert_eq!(eng_cn.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3780).map(|b| b.count).unwrap_or(0), 1, "充能 consumes 1 layer (2 -> 1) after attack skill");
    }

    // 28. R32: 8 approved new actions + wave-2 stateful templates
    {
        // (a) emblem:300162 钳刺 (zero-vars em_skill_eq_drain_oppo_hp): skill:12890 drains +15 HP from oppo and heals self +15
        let setup_qc = BattleSetup {
            seed: 70701,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(4000),
                    normal_skill_ids: Some(vec![12890]),
                    feature_id: Some(0),
                    emblems: Some(vec![300162]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_qc = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_qc).unwrap();
        eng_qc.pet_mut(101).unwrap().anger = 100;
        eng_qc.submit_round_actions(BattleAction::Skill { skill_id: 12890, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_qc.pet(101).unwrap().hp, 4015, "钳刺 emblem heals self +15 via drain");

        // (b) feature:1234 幻蹄雷电特性 (zero-vars ft_crit_set_weather): crit switches weather to 20007
        let setup_ht = BattleSetup {
            seed: 70702,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(1234),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_ht = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_ht).unwrap();
        eng_ht.attach_buff(101, 3739, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_ht.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_ht.arena.weather_id, 20007, "幻蹄雷电 crit sets weather to 20007 without vars");

        // (c) feature:1109 埃鲁达克特性 (zero-vars ft_any_cat1/2_self_attach_buff_count): phys -> 3262, spec -> 3261
        let setup_eld = BattleSetup {
            seed: 70703,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001, 10002]),
                    feature_id: Some(1109),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_eld = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_eld).unwrap();
        eng_eld.pet_mut(101).unwrap().anger = 100;
        eng_eld.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_eld.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3262).map(|b| b.count).unwrap_or(0), 1, "phys skill grants 1 沙暴之力 (3262)");
        eng_eld.submit_round_actions(BattleAction::Skill { skill_id: 10002, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_eld.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 3261).map(|b| b.count).unwrap_or(0), 1, "spec skill grants 1 大地之佑 (3261)");

        // (d) buff:11278 魔念聚灵 (bf_status_skill_boost_double_remove): doubles +1 spd boost to +2 and removes buff
        let mut eng_mn = make_engine(70704, 10023);
        eng_mn.pet_mut(101).unwrap().anger = 100;
        eng_mn.attach_buff(101, 11278, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_mn.submit_round_actions(BattleAction::Skill { skill_id: 10023, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_mn.pet(101).unwrap().spd_stage, 2, "魔念聚灵 doubles +1 spd boost to +2");
        assert!(!eng_mn.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11278), "魔念聚灵 removed after triggering");

        // (e) buff:11668 附灵 (bf_every_round_absorb_cat2_cap): absorbs special attack damage (<800 -> 0 dmg taken)
        let mut eng_fl = make_engine(70705, 10002);
        eng_fl.pet_mut(101).unwrap().anger = 100;
        eng_fl.attach_buff(201, 11668, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_fl.submit_round_actions(BattleAction::Skill { skill_id: 10002, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_fl.pet(201).unwrap().hp, 5000, "附灵 absorbs up to 800 special attack damage per round");

        // (f) buff:11088 神虎符 (bf_next_n_atk_skills_remove_this_buff): survives 1st attack, removed after 2nd attack
        let mut eng_sh = make_engine(70706, 10001);
        eng_sh.attach_buff(101, 11088, AttachBuffOpts { round: Some(5), ..Default::default() }, None);
        eng_sh.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(eng_sh.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11088), "神虎符 remains after 1st attack skill");
        eng_sh.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(!eng_sh.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11088), "神虎符 removed after 2nd attack skill");
    }

    // 29. R33: Gate upgrades (skill:17845, skill:17021), zero-vars skill:18004, buff:11580 reflect, feature:1594 accumulator
    {
        // (a) skill:17845 俯冲闪 (gate_consume_self_buff_upto + $gateValue*20 power + V>=4 confusion)
        let mut eng_fc2 = make_engine(70801, 17845);
        eng_fc2.pet_mut(101).unwrap().anger = 100;
        eng_fc2.attach_buff(101, 11650, AttachBuffOpts { round: Some(5), count: Some(2), count_op: Some("set".to_string()), ..Default::default() }, None);
        eng_fc2.submit_round_actions(BattleAction::Skill { skill_id: 17845, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert!(!eng_fc2.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11650), "俯冲闪 consumes all 2 登高");
        assert!(!eng_fc2.logs.iter().any(|l| l.text.contains("混乱")), "2 layers (<4) must NOT inflict confusion");

        let mut eng_fc4 = make_engine(70801, 17845);
        eng_fc4.pet_mut(101).unwrap().anger = 100;
        eng_fc4.attach_buff(101, 11650, AttachBuffOpts { round: Some(5), count: Some(5), count_op: Some("set".to_string()), ..Default::default() }, None);
        eng_fc4.submit_round_actions(BattleAction::Skill { skill_id: 17845, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_fc4.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 11650).map(|b| b.count).unwrap_or(0), 1, "俯冲闪 consumes 4 of 5 登高");
        assert!(eng_fc4.logs.iter().any(|l| l.text.contains("混乱")), "4 layers consumed must inflict confusion (buff:00013)");
        assert!(eng_fc4.pet(201).unwrap().hp < eng_fc2.pet(201).unwrap().hp, "4 layers (+80 power) must deal more damage than 2 layers (+40 power)");

        // (b) skill:17021 界王暴击 (gate_self_buff_count_ge_chance_clear: else branch keeps buff; then branch clears & 4x)
        let mut eng_jw_else = make_engine(70802, 17021);
        eng_jw_else.pet_mut(101).unwrap().anger = 100;
        eng_jw_else.attach_buff(101, 4100, AttachBuffOpts { round: Some(5), count: Some(6), count_op: Some("set".to_string()), ..Default::default() }, None);
        eng_jw_else.submit_round_actions(BattleAction::Skill { skill_id: 17021, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_jw_else.pet(101).unwrap().buffs.iter().find(|b| !b.removed && b.id == 4100).map(|b| b.count).unwrap_or(0), 6, "6 layers (<10) stays in else branch and keeps 界王盾");

        let mut saw_then = false;
        let mut saw_else = false;
        for seed in 70810..70830u32 {
            let mut eng_jw = make_engine(seed, 17021);
            eng_jw.pet_mut(101).unwrap().anger = 100;
            eng_jw.attach_buff(101, 4100, AttachBuffOpts { round: Some(5), count: Some(10), count_op: Some("set".to_string()), ..Default::default() }, None);
            eng_jw.submit_round_actions(BattleAction::Skill { skill_id: 17021, target_pid: 0 }, BattleAction::Pass).unwrap();
            let cleared = !eng_jw.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 4100);
            if cleared { saw_then = true; } else { saw_else = true; }
            if saw_then && saw_else { break; }
        }
        assert!(saw_then && saw_else, "界王暴击 10 layers must exercise both 35% clear+4x then branch and 65% else branch");

        // (c) skill:18004 古魂缔契 (zero-vars sk_use_cnt_ge_skill_disable + full heal + buff:11747)
        let mut eng_gh = make_engine(70803, 18004);
        eng_gh.pet_mut(101).unwrap().hp = 1000;
        eng_gh.pet_mut(101).unwrap().anger = 100;
        assert_eq!(eng_gh.read_skill_attr(101, 18004, "enable", true).value, 1, "古魂缔契 usable before 1st cast");
        eng_gh.submit_round_actions(BattleAction::Skill { skill_id: 18004, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_gh.pet(101).unwrap().hp, 5000, "古魂缔契 heals to full mhp");
        assert!(eng_gh.pet(101).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11747), "古魂缔契 attaches buff:11747");
        assert_eq!(eng_gh.read_skill_attr(101, 18004, "enable", true).value, 0, "古魂缔契 disabled after 1st cast without vars");

        // (d) buff:11580 毋逆预知 (bf_next_atk_nullify_and_reflect_cap_remove): nullifies attack, reflects damage, removes buff
        let mut eng_wn = make_engine(70804, 10001);
        eng_wn.attach_buff(201, 11580, AttachBuffOpts { round: Some(3), ..Default::default() }, None);
        eng_wn.submit_round_actions(BattleAction::Skill { skill_id: 10001, target_pid: 0 }, BattleAction::Pass).unwrap();
        assert_eq!(eng_wn.pet(201).unwrap().hp, 5000, "毋逆预知 nullifies opponent attack damage");
        assert!(eng_wn.pet(101).unwrap().hp < 5000, "毋逆预知 reflects nullified damage back to attacker");
        assert!(!eng_wn.pet(201).unwrap().buffs.iter().any(|b| !b.removed && b.id == 11580), "毋逆预知 removes itself after reflecting");

        // (e) feature:1594 万龙尊者特性 (ft_hp_loss_step_self_anger_add): 15 dmg -> +2 anger (rem 1), +6 dmg -> +1 anger (total +3)
        let setup_wl = BattleSetup {
            seed: 70805,
            weather_id: 0,
            allow_items: false,
            left_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 3,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(1594),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            right_team: SideSetupInput {
                bag_items: vec![],
                pets: vec![PetSetupInput {
                    monster_id: 6,
                    mhp: Some(5000),
                    hp: Some(5000),
                    normal_skill_ids: Some(vec![10001]),
                    feature_id: Some(0),
                    emblems: Some(vec![]),
                    ..Default::default()
                }],
            },
            record_timeline: false,
        };
        let mut eng_wl = BattleEngine::from_setup(Arc::clone(&store), Arc::clone(&compiled), None, setup_wl).unwrap();
        let a0 = eng_wl.pet(101).unwrap().anger;
        eng_wl.change_pet_state(101, "hp", "sub", 15.0, 0);
        assert_eq!(eng_wl.pet(101).unwrap().anger, a0 + 2, "15 HP lost grants 2 anger (rem 1)");
        eng_wl.change_pet_state(101, "hp", "sub", 6.0, 0);
        assert_eq!(eng_wl.pet(101).unwrap().anger, a0 + 3, "6 more HP lost carries rem 1 -> 7 -> +1 anger");
    }
}
