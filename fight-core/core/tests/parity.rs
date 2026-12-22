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
    assert_eq!(compiled.extended_functions.len(), 21);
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
