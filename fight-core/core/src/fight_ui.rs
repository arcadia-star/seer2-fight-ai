use crate::config::{ConfigFallback, DslConfigStore};
use crate::model::{AttrModifierRecord, LogEntry, NumVal};
use crate::view::{
    BuffViewState, DamagePreviewView, PetViewState, RatePreviewView, SimpleMetaView,
    SkillViewState, UiMoveHpChange, UiTimelineEvent, ViewState,
};
use serde::Serialize;
use std::collections::HashMap;

pub const PET_INFO_ITEM_ID: i32 = 999_001;
pub const FEATURE_ITEM_ID_BASE: i32 = 1_000_000;
pub const EMBLEM_ITEM_ID_BASE: i32 = 2_000_000;

const SKILL_DISPLAY_ATTRS: &[&str] = &[
    "enable",
    "category",
    "type1",
    "power",
    "anger",
    "combo",
    "guaranteedCombo",
    "moveCount",
    "priority",
    "critical",
    "criticalRate",
    "criticalDamageRate",
    "accuracy",
    "accuracyRate",
    "ignoreShield",
    "selfAtkStage",
    "selfSpkStage",
    "oppoDefStage",
    "oppoSpfStage",
    "oppoEvasionRate",
    "typeRate",
    "attackMode",
];

const PET_COMBAT_ATTRS: &[&str] = &["atk", "def", "spk", "spf", "spd", "evasionRate"];

pub fn pet_type_name(id: i32) -> String {
    match id {
        1 => "普通".to_string(),
        2 => "草".to_string(),
        3 => "水".to_string(),
        4 => "火".to_string(),
        5 => "风".to_string(),
        6 => "虫".to_string(),
        7 => "飞行".to_string(),
        8 => "电".to_string(),
        9 => "地面".to_string(),
        10 => "冰".to_string(),
        11 => "超能".to_string(),
        12 => "光".to_string(),
        13 => "暗影".to_string(),
        14 => "战斗".to_string(),
        15 => "龙".to_string(),
        16 => "沙漠".to_string(),
        17 => "神秘".to_string(),
        18 => "特质".to_string(),
        19 => "精灵王".to_string(),
        20 => "上古".to_string(),
        21 => "圣灵".to_string(),
        22 => "神迹".to_string(),
        23 => "神盾".to_string(),
        _ => format!("属性{}", id),
    }
}

pub fn skill_category_name(id: i32) -> String {
    match id {
        1 => "物理".to_string(),
        2 => "特殊".to_string(),
        4 => "属性".to_string(),
        80 => "必杀".to_string(),
        81 => "合体".to_string(),
        _ => format!("类型{}", id),
    }
}

fn pet_sex_name(v: i32) -> &'static str {
    match v {
        1 => "雌性",
        2 => "雄性",
        _ => "无性别",
    }
}

pub fn esc_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn esc_html_br(s: &str) -> String {
    esc_html(s).replace("\r\n", "\n").replace('\n', "<br>")
}

fn format_num_val(v: &NumVal) -> String {
    match v {
        NumVal::Int(i) => i.to_string(),
        NumVal::Float(f) => {
            if f.fract().abs() <= 1e-9 {
                (*f as i64).to_string()
            } else {
                let s = format!("{:.1}", f);
                s.trim_end_matches('0').trim_end_matches('.').to_string()
            }
        }
    }
}

fn format_attr_value(attr_key: &str, value: i32, suffix: &str) -> String {
    match attr_key {
        "category" => skill_category_name(value),
        "type1" | "type2" => {
            if value > 0 {
                pet_type_name(value)
            } else {
                "无".to_string()
            }
        }
        "sex" => pet_sex_name(value).to_string(),
        "canSwitch" => (if value > 0 { "允许" } else { "禁止" }).to_string(),
        "canChangeWeather" => (if value > 0 { "允许" } else { "锁定" }).to_string(),
        "featureEnabled" => (if value > 0 { "生效" } else { "失效" }).to_string(),
        "attackMode" => (if value == 1 { "高攻对低防" } else { "默认" }).to_string(),
        _ => format!("{}{}", value, suffix),
    }
}

fn format_op_value(m: &AttrModifierRecord, attr_key: &str) -> String {
    let suffix = if matches!(m.op.as_str(), "addPct" | "subPct") {
        "%"
    } else {
        ""
    };
    if m.is_lazy && !m.settled {
        if m.predicted.unwrap_or(false) {
            let chance_suffix = m
                .chance
                .map(|c| format!("（{}%）", c))
                .unwrap_or_default();
            if let (Some(lo), Some(hi)) = (m.value_min, m.value_max) {
                return format!(
                    "~{}~{}{}{}",
                    format_num_val(&lo),
                    format_num_val(&hi),
                    suffix,
                    chance_suffix
                );
            }
            if matches!(attr_key, "category" | "type1" | "type2" | "sex" | "canSwitch")
                && matches!(m.op.as_str(), "set" | "final")
            {
                let iv = match m.value {
                    Some(NumVal::Int(i)) => i,
                    Some(NumVal::Float(f)) => f as i32,
                    None => 0,
                };
                return format!("~{}{}", format_attr_value(attr_key, iv, ""), chance_suffix);
            }
            let val_str = m
                .value
                .as_ref()
                .map(format_num_val)
                .unwrap_or_else(|| "0".to_string());
            return format!("~{}{}{}", val_str, suffix, chance_suffix);
        }
        return "？".to_string();
    }
    if let (Some(lo), Some(hi)) = (m.value_min, m.value_max) {
        return format!("{}~{}{}", format_num_val(&lo), format_num_val(&hi), suffix);
    }
    if matches!(attr_key, "category" | "type1" | "type2" | "sex")
        && matches!(m.op.as_str(), "set" | "final")
    {
        let iv = match m.value {
            Some(NumVal::Int(i)) => i,
            Some(NumVal::Float(f)) => f as i32,
            None => 0,
        };
        return format_attr_value(attr_key, iv, "");
    }
    let val_str = m
        .value
        .as_ref()
        .map(format_num_val)
        .unwrap_or_else(|| "0".to_string());
    format!("{}{}", val_str, suffix)
}

fn get_visible_modifiers(mods: &[AttrModifierRecord]) -> Vec<&AttrModifierRecord> {
    mods.iter()
        .filter(|m| {
            m.active
                || (m.is_lazy
                    && !m.settled
                    && !m.predicted.unwrap_or(false)
                    && m.condition_passed.unwrap_or(false))
        })
        .collect()
}

fn format_modifier_html_line(m: &AttrModifierRecord, attr_key: &str) -> String {
    let is_pending_lazy = m.is_lazy && !m.settled;
    let op_color = if is_pending_lazy { "#FFB347" } else { "#7CFC00" };
    let val_str = format_op_value(m, attr_key);
    let src_name = if m.is_clamp.unwrap_or(false) {
        "系统约束"
    } else if !m.source_name.is_empty() {
        m.source_name.as_str()
    } else if !m.source_label.is_empty() {
        m.source_label.as_str()
    } else {
        "未知来源"
    };
    let desc = if m.description.is_empty() {
        String::new()
    } else {
        format!(" {}", m.description)
    };
    format!(
        "<font color='{}'>{}：{}</font><font color='#E2E8F0'> {}{}</font>",
        op_color,
        esc_html(&m.op),
        esc_html(&val_str),
        esc_html(src_name),
        esc_html(&desc)
    )
}

fn format_range(lo: i32, hi: i32) -> String {
    if lo == hi {
        lo.to_string()
    } else {
        format!("{} ~ {}", lo, hi)
    }
}

fn format_pct(val: &NumVal) -> String {
    format!("{}%", format_num_val(val))
}

fn format_hit_preview_text(hit: &RatePreviewView) -> String {
    let mut text = match hit.mode.as_str() {
        "guaranteed" => "100%（必中）".to_string(),
        "miss" => "0%（必不中）".to_string(),
        _ => format_pct(&hit.rate),
    };
    if hit.has_lazy {
        text.push('？');
    }
    format!("预估命中：{}", text)
}

fn format_crit_preview_text(crit: &RatePreviewView) -> String {
    let mut text = match crit.mode.as_str() {
        "guaranteed" => "100%（必暴）".to_string(),
        "forbidden" => "0%（不暴击）".to_string(),
        _ => format_pct(&crit.rate),
    };
    if crit.has_lazy {
        text.push('？');
    }
    format!("预估暴击：{}", text)
}

fn format_damage_preview_sections(preview: &DamagePreviewView) -> Vec<String> {
    let mut sections = Vec::new();
    let mut main_lines = Vec::new();

    let mut rate_parts = vec![format_hit_preview_text(&preview.hit)];
    if let Some(crit) = &preview.crit {
        rate_parts.push(format_crit_preview_text(crit));
    }
    main_lines.push(format!(
        "<font color='#7DD3FC'>{}</font>",
        esc_html(&rate_parts.join("　"))
    ));

    if let Some(atk) = &preview.attack {
        let mut head = format!("预估伤害：{}", format_range(atk.min, atk.max));
        if atk.guaranteed_crit {
            head.push_str("（必暴）");
        } else if atk.can_crit {
            if let (Some(cmin), Some(cmax)) = (atk.crit_min, atk.crit_max) {
                head.push_str(&format!("（暴击 {}）", format_range(cmin, cmax)));
            }
        }
        if atk.has_attr_lazy || atk.has_damage_lazy {
            head.push('？');
        }
        main_lines.push(format!("<font color='#FF8A65'>{}</font>", esc_html(&head)));
        for m in &atk.modifiers {
            main_lines.push(format_modifier_html_line(m, ""));
        }
    }
    if !main_lines.is_empty() {
        sections.push(main_lines.join("<br>"));
    }

    for b in &preview.bonuses {
        let mut lines = Vec::new();
        let range_text = format_range(b.min, b.max);
        let val_text = if b.has_pending_lazy && b.max == 0 {
            "？".to_string()
        } else if b.has_pending_lazy {
            format!("{}？", range_text)
        } else {
            range_text
        };
        lines.push(format!(
            "<font color='#FF8A65'>附加{}：{}</font>",
            esc_html(&b.label),
            esc_html(&val_text)
        ));
        for m in &b.modifiers {
            lines.push(format_modifier_html_line(m, ""));
        }
        sections.push(lines.join("<br>"));
    }

    sections
}

/// Format skill tooltip HTML matching web FightUI (`SkillTip.as` htmlText).
pub fn build_skill_tips_html(sk: &SkillViewState) -> String {
    let mut sections = Vec::new();
    let mut desc_lines = Vec::new();
    if !sk.flavor.is_empty() {
        desc_lines.push(format!("<font color='#94A3B8'>{}</font>", esc_html_br(&sk.flavor)));
    }
    if !sk.tips.is_empty() {
        desc_lines.push(format!("<font color='#E2E8F0'>{}</font>", esc_html_br(&sk.tips)));
    }
    if !desc_lines.is_empty() {
        sections.push(desc_lines.join("<br>"));
    }
    if let Some(preview) = &sk.damage_preview {
        sections.extend(format_damage_preview_sections(preview));
    }
    if let Some(attrs) = &sk.attrs {
        for &key in SKILL_DISPLAY_ATTRS {
            let Some(a) = attrs.get(key) else {
                continue;
            };
            let mods = get_visible_modifiers(&a.modifiers);
            let is_range = matches!((a.min_value, a.max_value), (Some(lo), Some(hi)) if lo != hi);
            let changed = a.value != a.base || is_range;
            let init_disabled = key == "enable" && a.value == 0 && a.base == 0;
            if mods.is_empty() && !changed && !a.has_pending_lazy && !init_disabled {
                continue;
            }
            let val_str = match (a.min_value, a.max_value) {
                (Some(lo), Some(hi)) if lo != hi => format!(
                    "{} ~ {}",
                    format_attr_value(key, lo, &a.suffix),
                    format_attr_value(key, hi, &a.suffix)
                ),
                _ => format_attr_value(key, a.value, &a.suffix),
            };
            let base_str = format_attr_value(key, a.base, &a.suffix);
            let mut block = Vec::with_capacity(1 + mods.len().max(usize::from(init_disabled)));
            block.push(format!(
                "<font color='#FFD700'>{}：{}（{}）</font>",
                esc_html(&a.label),
                esc_html(&val_str),
                esc_html(&base_str)
            ));
            for m in &mods {
                block.push(format_modifier_html_line(m, key));
            }
            if init_disabled && mods.is_empty() {
                block.push("<font color='#F87171'>怒气不足</font>".to_string());
            }
            sections.push(block.join("<br>"));
        }
    }
    sections.join("<br><br>")
}

fn clean_feature_name(feature: &SimpleMetaView) -> String {
    let raw = feature.name.trim();
    if raw.is_empty() {
        return format!("特性 {}", feature.id);
    }
    // Check placeholder pattern `^\?+\s*\d*$`
    let mut chars = raw.chars().peekable();
    let mut has_q = false;
    while matches!(chars.peek(), Some('?')) {
        has_q = true;
        chars.next();
    }
    if has_q {
        while matches!(chars.peek(), Some(c) if c.is_whitespace()) {
            chars.next();
        }
        if chars.all(|c| c.is_ascii_digit()) {
            return format!("特性 {}", feature.id);
        }
    }
    raw.to_string()
}

fn replace_standalone_ascii(text: &str, target: char, replacement: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(text.len() + 8);
    for i in 0..n {
        if chars[i] == target {
            let prev_alpha = i > 0 && chars[i - 1].is_ascii_alphabetic();
            let next_alpha = i + 1 < n && chars[i + 1].is_ascii_alphabetic();
            if !prev_alpha && !next_alpha {
                out.push_str(replacement);
                continue;
            }
        }
        out.push(chars[i]);
    }
    out
}

pub fn format_buff_tips_text(b: &BuffViewState) -> String {
    if b.tips.is_empty() {
        return String::new();
    }
    let mut text = b.tips.clone();
    let num_val = if b.point != 0 {
        Some(b.point)
    } else if b.value != 0 {
        Some(b.value)
    } else if b.count != 0 {
        Some(b.count)
    } else {
        None
    };
    if let Some(nv) = num_val {
        if text.contains('y') {
            text = replace_standalone_ascii(&text, 'y', &nv.to_string());
        }
    }
    if b.round > 0 && text.contains('x') {
        text = replace_standalone_ascii(&text, 'x', &b.round.to_string());
    }
    text
}

pub fn build_compact_buff(b: &BuffViewState) -> CompactBuff {
    let mut lines = Vec::new();
    lines.push(format!(
        "<font color='#FFD700'><b>{}</b></font> <font color='#94A3B8'>#{}</font>",
        esc_html(&b.name),
        b.id
    ));
    let mut meta = Vec::new();
    if b.count > 0 || b.max_count > 0 {
        if b.max_count > 0 {
            meta.push(format!("个数：{}/{}", b.count, b.max_count));
        } else {
            meta.push(format!("个数：{}", b.count));
        }
    }
    if b.point != 0 || b.max_point > 0 {
        if b.max_point > 0 {
            meta.push(format!("点数：{}/{}", b.point, b.max_point));
        } else {
            meta.push(format!("点数：{}", b.point));
        }
    }
    if b.value != 0 {
        meta.push(format!("数值：{}", b.value));
    }
    if b.elapse == 0 || b.round <= 0 {
        meta.push("持续到战斗结束".to_string());
    } else {
        meta.push(format!("剩余 {} 回合", b.round));
    }
    lines.push(format!(
        "<font color='#7DD3FC'>{}</font>",
        esc_html(&meta.join("　"))
    ));
    if !b.flavor.is_empty() {
        lines.push(format!(
            "<font color='#94A3B8'>{}</font>",
            esc_html_br(&b.flavor)
        ));
    }
    let rendered = format_buff_tips_text(b);
    if !rendered.is_empty() {
        lines.push(format!("<font color='#E2E8F0'>{}</font>", esc_html_br(&rendered)));
    }
    if !b.vars.is_empty() {
        let vars_str: Vec<String> = b.vars.iter().map(|(k, v)| format!("{}={}", k, v)).collect();
        lines.push(format!(
            "<font color='#94A3B8'>vars：{}</font>",
            esc_html(&vars_str.join(", "))
        ));
    }
    CompactBuff {
        id: b.id,
        name: format!("{}-{}", b.id, b.name),
        count: b.count.max(0),
        tips: lines.join("<br>"),
    }
}

pub fn build_pet_info_badge(pet: &PetViewState) -> CompactBadgeItem {
    let mut sections = Vec::new();
    let stats = pet.stats.as_ref();
    let sex_val = stats
        .and_then(|s| s.get("sex"))
        .map(|a| a.value)
        .unwrap_or(pet.sex);
    let sex_label = pet_sex_name(sex_val);
    let char_name = if pet.character.name.is_empty() {
        "无"
    } else {
        pet.character.name.as_str()
    };
    let type2_val = stats
        .and_then(|s| s.get("type2"))
        .map(|a| a.value)
        .unwrap_or(pet.type2);

    let mut base_lines = Vec::new();
    let mut base_row = vec![format!("性别：{}", sex_label), format!("性格：{}", char_name)];
    if type2_val > 0 {
        base_row.push(format!("副属性：{}", pet_type_name(type2_val)));
    }
    base_lines.push(format!(
        "<font color='#CBD5E1'>{}</font>",
        esc_html(&base_row.join("　"))
    ));

    let mut unmodified_body = Vec::new();
    let mut modified_blocks = Vec::new();
    if let Some(st_map) = stats {
        for &key in &["height", "weight"] {
            let Some(st) = st_map.get(key) else { continue };
            let mods = get_visible_modifiers(&st.modifiers);
            if !mods.is_empty() || st.value != st.base {
                let mut blk = vec![format!(
                    "<font color='#FFD700'>{}：{}（{}）</font>",
                    esc_html(&st.label),
                    st.value,
                    st.base
                )];
                for m in mods {
                    blk.push(format_modifier_html_line(m, key));
                }
                modified_blocks.push(blk.join("<br>"));
            } else {
                unmodified_body.push(format!("{}：{}", st.label, st.value));
            }
        }
    }
    if !unmodified_body.is_empty() {
        base_lines.push(format!(
            "<font color='#CBD5E1'>{}</font>",
            esc_html(&unmodified_body.join("　"))
        ));
    }
    sections.push(base_lines.join("<br>"));

    let mut unmodified_combat = Vec::new();
    if let Some(st_map) = stats {
        for &key in PET_COMBAT_ATTRS {
            let Some(st) = st_map.get(key) else { continue };
            let mods = get_visible_modifiers(&st.modifiers);
            if !mods.is_empty() || st.value != st.base {
                let mut blk = vec![format!(
                    "<font color='#FFD700'>{}：{}{}（{}{}）</font>",
                    esc_html(&st.label),
                    st.value,
                    esc_html(&st.suffix),
                    st.base,
                    esc_html(&st.suffix)
                )];
                for m in mods {
                    blk.push(format_modifier_html_line(m, key));
                }
                modified_blocks.push(blk.join("<br>"));
            } else {
                unmodified_combat.push(format!("{}：{}{}", st.label, st.value, st.suffix));
            }
        }
    }
    if !unmodified_combat.is_empty() {
        let mut combat_rows = Vec::new();
        for pair in unmodified_combat.chunks(2) {
            combat_rows.push(format!(
                "<font color='#E2E8F0'>{}</font>",
                esc_html(&pair.join("　　"))
            ));
        }
        sections.push(combat_rows.join("<br>"));
    }

    if let Some(st_map) = stats {
        for &key in &["level", "sex", "type1", "type2", "canSwitch"] {
            let Some(st) = st_map.get(key) else { continue };
            let mods = get_visible_modifiers(&st.modifiers);
            if !mods.is_empty() || st.value != st.base {
                let val_str = format_attr_value(key, st.value, &st.suffix);
                let base_str = format_attr_value(key, st.base, &st.suffix);
                let mut blk = vec![format!(
                    "<font color='#FFD700'>{}：{}（{}）</font>",
                    esc_html(&st.label),
                    esc_html(&val_str),
                    esc_html(&base_str)
                )];
                for m in mods {
                    blk.push(format_modifier_html_line(m, key));
                }
                modified_blocks.push(blk.join("<br>"));
            }
        }
    }

    if !modified_blocks.is_empty() {
        sections.push(modified_blocks.join("<br><br>"));
    }

    CompactBadgeItem {
        id: PET_INFO_ITEM_ID,
        icon_kind: "petType".to_string(),
        icon_arg: pet.type1.max(1),
        name: format!("{} 精灵信息", pet.name),
        count: 0,
        tips: sections.join("<br><br>"),
    }
}

pub fn build_feature_badge(feature: &SimpleMetaView) -> CompactBadgeItem {
    let name = clean_feature_name(feature);
    let mut lines = vec![format!(
        "<font color='#A78BFA'><b>特性：{}</b></font> <font color='#94A3B8'>#{}</font>",
        esc_html(&name),
        feature.id
    )];
    if !feature.flavor.is_empty() {
        lines.push(format!(
            "<font color='#94A3B8'>{}</font>",
            esc_html_br(&feature.flavor)
        ));
    }
    if !feature.tips.is_empty() {
        lines.push(format!(
            "<font color='#E2E8F0'>{}</font>",
            esc_html_br(&feature.tips)
        ));
    }
    CompactBadgeItem {
        id: FEATURE_ITEM_ID_BASE + feature.id,
        icon_kind: "feature".to_string(),
        icon_arg: feature.id,
        name,
        count: 0,
        tips: lines.join("<br>"),
    }
}

pub fn build_emblem_badge(emblem: &SimpleMetaView) -> CompactBadgeItem {
    let mut lines = vec![format!(
        "<font color='#FBBF24'><b>纹章：{}</b></font> <font color='#94A3B8'>#{}</font>",
        esc_html(&emblem.name),
        emblem.id
    )];
    if !emblem.flavor.is_empty() {
        lines.push(format!(
            "<font color='#94A3B8'>{}</font>",
            esc_html_br(&emblem.flavor)
        ));
    }
    if !emblem.tips.is_empty() {
        lines.push(format!(
            "<font color='#E2E8F0'>{}</font>",
            esc_html_br(&emblem.tips)
        ));
    }
    CompactBadgeItem {
        id: EMBLEM_ITEM_ID_BASE + emblem.id,
        icon_kind: "emblem".to_string(),
        icon_arg: emblem.id,
        name: emblem.name.clone(),
        count: 0,
        tips: lines.join("<br>"),
    }
}

pub fn build_pet_badges(pet: &PetViewState) -> Vec<CompactBadgeItem> {
    if pet.position <= 0 || pet.stats.is_none() {
        return Vec::new();
    }
    let mut out = Vec::new();
    out.push(build_pet_info_badge(pet));
    if let Some(f) = &pet.feature {
        out.push(build_feature_badge(f));
    }
    for emb in &pet.emblems {
        out.push(build_emblem_badge(emb));
    }
    for it in &pet.items {
        if it.count > 0 {
            out.push(CompactBadgeItem {
                id: it.id,
                icon_kind: "item".to_string(),
                icon_arg: it.id,
                name: it.name.clone(),
                count: it.count,
                tips: format!(
                    "<font color='#7DD3FC'><b>道具：{}</b></font> <font color='#94A3B8'>×{}</font>",
                    esc_html(&it.name),
                    it.count
                ),
            });
        }
    }
    out
}

pub fn format_engine_log_html(entry: &LogEntry) -> Option<String> {
    if entry.kind == "input" {
        return None;
    }
    let color = match entry.kind.as_str() {
        "round" => "#38BDF8",
        "turn" => "#E2E8F0",
        "damage" => "#FCA5A5",
        "lazy" => "#FDE68A",
        "buff" => "#DDD6FE",
        "state" => "#CBD5E1",
        "switch" => "#86EFAC",
        "weather" => "#5EEAD4",
        "end" => "#86EFAC",
        "phase" => "#7DD3FC",
        "error" => "#F87171",
        _ => "#E2E8F0",
    };
    let text = esc_html(&entry.text);
    if matches!(entry.kind.as_str(), "round" | "end" | "error") {
        Some(format!("<font color='{}'><b>{}</b></font>", color, text))
    } else {
        Some(format!("<font color='{}'>{}</font>", color, text))
    }
}

pub fn format_engine_logs_html(logs: &[LogEntry]) -> Vec<String> {
    logs.iter().filter_map(format_engine_log_html).collect()
}

pub fn weather_code_from_id(weather_id: i32) -> i32 {
    if weather_id <= 0 {
        0
    } else if (20001..=20024).contains(&weather_id) {
        weather_id - 20000
    } else if (1..=24).contains(&weather_id) {
        weather_id
    } else {
        1
    }
}

fn compute_press_rate(
    config: &DslConfigStore,
    fallback: Option<&dyn ConfigFallback>,
    atk_type: i32,
    def_pet: Option<&PetViewState>,
) -> i32 {
    let Some(def) = def_pet else {
        return 100;
    };
    let r1 = config.type_rate(atk_type, def.type1, fallback);
    if def.type2 <= 0 {
        return r1;
    }
    let r2 = config.type_rate(atk_type, def.type2, fallback);
    (r1 * r2) / 100
}

fn pet_pose_for(pet: &PetViewState, side: u8, winner_side: u8) -> &'static str {
    if winner_side > 0 && side == winner_side {
        "win"
    } else if pet.alive <= 0 || pet.hp <= 0 {
        "dead"
    } else if pet.mhp > 0 && (pet.hp as f64) < (pet.mhp as f64) * 0.2 {
        "aboutToDie"
    } else {
        "idle"
    }
}

fn flip_side(side: i32, swap: bool) -> u8 {
    let s = if side == 2 { 2u8 } else { 1u8 };
    if swap {
        3 - s
    } else {
        s
    }
}

fn flip_winner(winner: i32, swap: bool) -> u8 {
    match winner {
        1 => {
            if swap {
                2
            } else {
                1
            }
        }
        2 => {
            if swap {
                1
            } else {
                2
            }
        }
        _ => 0,
    }
}

// =========================================================================
// Wire-Compact FightUI Frame Protocol Structures (`7101 FightFrameBatchNotify`)
// =========================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactFrameBatch {
    pub v: u8,
    pub frames: Vec<CompactFrame>,
    /// Client directive after finishing this batch:
    /// `"operate"` | `"forceSwitch"` | `"wait"` | `"end"` | `"keep"`
    pub next: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactFrame {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub smooth: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub logs: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anger_payment: Option<CompactAngerPayment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_changes: Option<Vec<UiMoveHpChange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r#move: Option<CompactMove>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change: Option<CompactChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<CompactEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<CompactEnd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<ArenaPatch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactAngerPayment {
    pub side: u8,
    pub before: i32,
    pub after: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactMove {
    pub side: u8,
    pub skill_id: i32,
    pub skill: String,
    pub category: String,
    pub critical: u8,
    pub miss: u8,
    pub rate: i32,
    pub damages: Vec<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactChange {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactEvent {
    #[serde(rename = "type")]
    pub event_type: u8,
    pub side: u8,
    pub change: i32,
    pub delay: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactEnd {
    pub winner: u8,
    pub alert: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactBuff {
    pub id: i32,
    pub name: String,
    pub count: i32,
    pub tips: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactBadgeItem {
    pub id: i32,
    /// `"petType"` | `"feature"` | `"emblem"` | `"item"`
    pub icon_kind: String,
    pub icon_arg: i32,
    pub name: String,
    pub count: i32,
    pub tips: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactSkill {
    pub id: i32,
    pub name: String,
    pub power: i32,
    pub anger: i32,
    pub category: String,
    pub type1: i32,
    pub tips: String,
    pub enable: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArenaPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weather_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weather_tips: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<Vec<PetPatch>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<Vec<PetPatch>>,
}

impl ArenaPatch {
    pub fn is_empty(&self) -> bool {
        self.round.is_none()
            && self.weather_code.is_none()
            && self.weather_tips.is_none()
            && self.left.is_none()
            && self.right.is_none()
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetPatch {
    pub pid: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monster_id: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type1: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alive: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_hp: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anger: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pose: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stages: Option<[i32; 5]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buffs: Option<Vec<CompactBuff>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<CompactBadgeItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skills: Option<Vec<CompactSkill>>,
}

impl PetPatch {
    fn has_changes(&self) -> bool {
        self.monster_id.is_some()
            || self.name.is_some()
            || self.level.is_some()
            || self.type1.is_some()
            || self.position.is_some()
            || self.alive.is_some()
            || self.hp.is_some()
            || self.max_hp.is_some()
            || self.anger.is_some()
            || self.pose.is_some()
            || self.rate.is_some()
            || self.stages.is_some()
            || self.buffs.is_some()
            || self.items.is_some()
            || self.skills.is_some()
    }
}

#[derive(Debug, Clone)]
struct CachedPetState {
    monster_id: i32,
    name: String,
    level: i32,
    type1: i32,
    position: i32,
    alive: i32,
    hp: i32,
    max_hp: i32,
    anger: i32,
    pose: String,
    rate: i32,
    stages: [i32; 5],
    buffs: Vec<CompactBuff>,
    items: Vec<CompactBadgeItem>,
    skills: Vec<CompactSkill>,
}

/// Stateful per-recipient delta encoder that converts `BattleEngine`'s `UiTimelineEvent` + `ViewState`
/// into compact, perspective-oriented `CompactFrameBatch` packets for `7101`.
#[derive(Debug, Clone)]
pub struct FightUiFrameEncoder {
    pub swap_sides: bool,
    pub hide_right_skills: bool,
    pub emit_end_banner: bool,
    initialized: bool,
    last_round: i32,
    last_weather_code: i32,
    last_weather_tips: String,
    last_pets: HashMap<i32, CachedPetState>,
}

impl FightUiFrameEncoder {
    pub fn new(swap_sides: bool, hide_right_skills: bool, emit_end_banner: bool) -> Self {
        Self {
            swap_sides,
            hide_right_skills,
            emit_end_banner,
            initialized: false,
            last_round: -1,
            last_weather_code: -1,
            last_weather_tips: String::new(),
            last_pets: HashMap::new(),
        }
    }

    fn build_skill_list(
        pet: &PetViewState,
        config: &DslConfigStore,
        fallback: Option<&dyn ConfigFallback>,
    ) -> Vec<CompactSkill> {
        pet.skills
            .iter()
            .map(|sk| {
                let fallback_cfg = config.skill(sk.id, fallback);
                let power = sk
                    .attrs
                    .as_ref()
                    .and_then(|m| m.get("power"))
                    .map(|a| a.value)
                    .unwrap_or(fallback_cfg.power);
                let anger = sk
                    .attrs
                    .as_ref()
                    .and_then(|m| m.get("anger"))
                    .map(|a| a.value)
                    .unwrap_or(fallback_cfg.anger);
                let cat = sk
                    .attrs
                    .as_ref()
                    .and_then(|m| m.get("category"))
                    .map(|a| a.value)
                    .unwrap_or(sk.category);
                let type1 = sk
                    .attrs
                    .as_ref()
                    .and_then(|m| m.get("type1"))
                    .map(|a| a.value)
                    .unwrap_or(sk.type1)
                    .max(1);
                let enable_val = sk
                    .attrs
                    .as_ref()
                    .and_then(|m| m.get("enable"))
                    .map(|a| a.value)
                    .unwrap_or_else(|| {
                        if pet.alive > 0 && pet.hp > 0 && pet.anger >= anger {
                            1
                        } else {
                            0
                        }
                    });
                CompactSkill {
                    id: sk.id,
                    name: sk.name.clone(),
                    power,
                    anger,
                    category: skill_category_name(cat),
                    type1,
                    tips: build_skill_tips_html(sk),
                    enable: enable_val > 0,
                }
            })
            .collect()
    }

    fn diff_state(
        &mut self,
        state: &ViewState,
        config: &DslConfigStore,
        fallback: Option<&dyn ConfigFallback>,
        winner_side: u8,
        include_rich_tips: bool,
        map_pid: &dyn Fn(i32) -> i32,
    ) -> Option<ArenaPatch> {
        let left_team = if self.swap_sides {
            state.teams.get(1)
        } else {
            state.teams.first()
        };
        let right_team = if self.swap_sides {
            state.teams.first()
        } else {
            state.teams.get(1)
        };
        let (Some(left_team), Some(right_team)) = (left_team, right_team) else {
            return None;
        };

        let mut patch = ArenaPatch::default();
        let round = state.round.max(1);
        if !self.initialized || round != self.last_round {
            patch.round = Some(round);
            self.last_round = round;
        }

        let (w_code, w_tips) = match &state.weather {
            Some(w) => {
                let code = weather_code_from_id(w.id);
                let mut w_lines = vec![format!("<font color='#38BDF8'><b>{}</b></font>", esc_html(&w.name))];
                if !w.flavor.is_empty() {
                    w_lines.push(format!("<font color='#94A3B8'>{}</font>", esc_html_br(&w.flavor)));
                }
                if !w.tips.is_empty() {
                    w_lines.push(format!("<font color='#E2E8F0'>{}</font>", esc_html_br(&w.tips)));
                }
                (code, w_lines.join("<br>"))
            }
            None => (0, String::new()),
        };
        if !self.initialized || w_code != self.last_weather_code {
            patch.weather_code = Some(w_code);
            self.last_weather_code = w_code;
        }
        if !self.initialized || w_tips != self.last_weather_tips {
            patch.weather_tips = Some(w_tips.clone());
            self.last_weather_tips = w_tips;
        }

        let left_active = left_team.active.as_ref();
        let right_active = right_team.active.as_ref();

        let left_patches = self.diff_team_pets(
            &left_team.pets,
            1,
            right_active,
            config,
            fallback,
            winner_side,
            include_rich_tips,
            true,
            map_pid,
        );
        if !left_patches.is_empty() {
            patch.left = Some(left_patches);
        }

        let right_patches = self.diff_team_pets(
            &right_team.pets,
            2,
            left_active,
            config,
            fallback,
            winner_side,
            include_rich_tips,
            !self.hide_right_skills,
            map_pid,
        );
        if !right_patches.is_empty() {
            patch.right = Some(right_patches);
        }

        self.initialized = true;
        if patch.is_empty() {
            None
        } else {
            Some(patch)
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn diff_team_pets(
        &mut self,
        pets: &[PetViewState],
        side: u8,
        oppo_active: Option<&PetViewState>,
        config: &DslConfigStore,
        fallback: Option<&dyn ConfigFallback>,
        winner_side: u8,
        include_rich_tips: bool,
        include_skills: bool,
        map_pid: &dyn Fn(i32) -> i32,
    ) -> Vec<PetPatch> {
        let mut out = Vec::new();
        for pet in pets {
            let wire_pid = map_pid(pet.pid);
            let level = pet
                .stats
                .as_ref()
                .and_then(|s| s.get("level"))
                .map(|a| a.value)
                .unwrap_or(pet.level);
            let type1 = pet
                .stats
                .as_ref()
                .and_then(|s| s.get("type1"))
                .map(|a| a.value)
                .unwrap_or(pet.type1)
                .max(1);
            let alive = if pet.alive > 0 && pet.hp > 0 { 1 } else { 0 };
            let hp = pet.hp.max(0);
            let max_hp = pet.mhp.max(1);
            let anger = pet.anger.clamp(0, 100);
            let pose = pet_pose_for(pet, side, winner_side).to_string();
            let rate = compute_press_rate(config, fallback, type1, oppo_active);
            let stages = [
                pet.stages.atk,
                pet.stages.def,
                pet.stages.spk,
                pet.stages.spf,
                pet.stages.spd,
            ];
            let buffs: Vec<CompactBuff> = pet.buffs.iter().map(build_compact_buff).collect();

            let is_active = pet.position > 0;
            let new_items = if include_rich_tips && is_active {
                Some(build_pet_badges(pet))
            } else if !is_active {
                Some(Vec::new())
            } else {
                None
            };
            let new_skills = if include_rich_tips && include_skills && is_active {
                Some(Self::build_skill_list(pet, config, fallback))
            } else {
                None
            };

            match self.last_pets.get_mut(&wire_pid) {
                None => {
                    let items = new_items.unwrap_or_default();
                    let skills = new_skills.unwrap_or_default();
                    let mut p = PetPatch {
                        pid: wire_pid,
                        monster_id: Some(pet.monster_id),
                        name: Some(pet.name.clone()),
                        level: Some(level),
                        type1: Some(type1),
                        position: Some(pet.position),
                        alive: Some(alive),
                        hp: Some(hp),
                        max_hp: Some(max_hp),
                        anger: Some(anger),
                        pose: Some(pose.clone()),
                        rate: Some(rate),
                        stages: Some(stages),
                        buffs: Some(buffs.clone()),
                        items: if !items.is_empty() {
                            Some(items.clone())
                        } else {
                            None
                        },
                        skills: if !skills.is_empty() {
                            Some(skills.clone())
                        } else {
                            None
                        },
                    };
                    if !p.has_changes() {
                        p.hp = Some(hp);
                    }
                    out.push(p);
                    self.last_pets.insert(
                        wire_pid,
                        CachedPetState {
                            monster_id: pet.monster_id,
                            name: pet.name.clone(),
                            level,
                            type1,
                            position: pet.position,
                            alive,
                            hp,
                            max_hp,
                            anger,
                            pose,
                            rate,
                            stages,
                            buffs,
                            items,
                            skills,
                        },
                    );
                }
                Some(prev) => {
                    let mut p = PetPatch {
                        pid: wire_pid,
                        ..Default::default()
                    };
                    if prev.monster_id != pet.monster_id {
                        prev.monster_id = pet.monster_id;
                        p.monster_id = Some(pet.monster_id);
                    }
                    if prev.name != pet.name {
                        prev.name = pet.name.clone();
                        p.name = Some(pet.name.clone());
                    }
                    if prev.level != level {
                        prev.level = level;
                        p.level = Some(level);
                    }
                    if prev.type1 != type1 {
                        prev.type1 = type1;
                        p.type1 = Some(type1);
                    }
                    if prev.position != pet.position {
                        prev.position = pet.position;
                        p.position = Some(pet.position);
                    }
                    if prev.alive != alive {
                        prev.alive = alive;
                        p.alive = Some(alive);
                    }
                    if prev.hp != hp {
                        prev.hp = hp;
                        p.hp = Some(hp);
                    }
                    if prev.max_hp != max_hp {
                        prev.max_hp = max_hp;
                        p.max_hp = Some(max_hp);
                    }
                    if prev.anger != anger {
                        prev.anger = anger;
                        p.anger = Some(anger);
                    }
                    if prev.pose != pose {
                        prev.pose = pose.clone();
                        p.pose = Some(pose);
                    }
                    if prev.rate != rate {
                        prev.rate = rate;
                        p.rate = Some(rate);
                    }
                    if prev.stages != stages {
                        prev.stages = stages;
                        p.stages = Some(stages);
                    }
                    if prev.buffs != buffs {
                        prev.buffs = buffs.clone();
                        p.buffs = Some(buffs);
                    }
                    if let Some(items) = new_items {
                        if prev.items != items {
                            prev.items = items.clone();
                            p.items = Some(items);
                        }
                    }
                    if let Some(skills) = new_skills {
                        if prev.skills != skills {
                            prev.skills = skills.clone();
                            p.skills = Some(skills);
                        }
                    }
                    if p.has_changes() {
                        out.push(p);
                    }
                }
            }
        }
        out
    }

    /// Encode the initial battle sync batch (sent once both sides are ready after `1501`).
    pub fn encode_init_batch(
        &mut self,
        state: &ViewState,
        init_events: &[UiTimelineEvent],
        config: &DslConfigStore,
        fallback: Option<&dyn ConfigFallback>,
        next: &str,
        map_pid: &dyn Fn(i32) -> i32,
    ) -> CompactFrameBatch {
        let mut logs = format_engine_logs_html(&state.logs);
        if logs.is_empty() {
            logs.push(format!(
                "<font color='#38BDF8'>[战斗开始]</font> <font color='#FFFFFF'>第 {} 回合开始</font>",
                state.round.max(1)
            ));
        }
        let patch = self.diff_state(state, config, fallback, 0, true, map_pid);
        let mut frames = vec![CompactFrame {
            kind: "sync".to_string(),
            smooth: Some(1),
            logs: Some(logs),
            anger_payment: None,
            hp_changes: None,
            r#move: None,
            change: None,
            event: None,
            end: None,
            patch,
        }];

        // If any init-time extraHp/switch events occurred (rare), append them cleanly.
        let extra_events: Vec<&UiTimelineEvent> = init_events
            .iter()
            .filter(|ev| !matches!(ev, UiTimelineEvent::StateSync { .. }))
            .collect();
        if !extra_events.is_empty() {
            let extra_owned: Vec<UiTimelineEvent> = extra_events.into_iter().cloned().collect();
            let sub = self.encode_timeline_batch(
                &extra_owned,
                state,
                config,
                fallback,
                next,
                map_pid,
            );
            frames.extend(sub.frames);
        }

        CompactFrameBatch {
            v: 1,
            frames,
            next: next.to_string(),
        }
    }

    /// Encode a round / faint-switch sequence of `UiTimelineEvent` into a compact delta batch.
    pub fn encode_timeline_batch(
        &mut self,
        events: &[UiTimelineEvent],
        fallback_state: &ViewState,
        config: &DslConfigStore,
        fallback: Option<&dyn ConfigFallback>,
        next: &str,
        map_pid: &dyn Fn(i32) -> i32,
    ) -> CompactFrameBatch {
        let interactive_end = matches!(next, "operate" | "forceSwitch");
        let mut frames = Vec::new();
        let total = events.len();

        for (idx, ev) in events.iter().enumerate() {
            let is_last = idx + 1 == total;
            let include_rich_tips = is_last && interactive_end;

            match ev {
                UiTimelineEvent::Switch {
                    side,
                    in_name,
                    round,
                    engine_logs,
                    state,
                    ..
                } => {
                    let mapped_side = flip_side(*side, self.swap_sides);
                    let mut html_logs = format_engine_logs_html(engine_logs);
                    if html_logs.is_empty() && engine_logs.is_empty() {
                        let side_label = if mapped_side == 1 { "左方" } else { "右方" };
                        html_logs.push(format!(
                            "<font color='#FFFFFF'>[{}]</font> <font color='#38BDF8'>{}</font> <font color='#FFFFFF'>换上</font> <font color='#FDE047'>{}</font>",
                            round,
                            side_label,
                            esc_html(in_name)
                        ));
                    }
                    let change = if mapped_side == 1 {
                        CompactChange {
                            left: Some(1),
                            right: None,
                        }
                    } else {
                        CompactChange {
                            left: None,
                            right: Some(1),
                        }
                    };
                    let patch =
                        self.diff_state(state, config, fallback, 0, include_rich_tips, map_pid);
                    frames.push(CompactFrame {
                        kind: "switch".to_string(),
                        smooth: Some(2),
                        logs: if html_logs.is_empty() {
                            None
                        } else {
                            Some(html_logs)
                        },
                        anger_payment: None,
                        hp_changes: None,
                        r#move: None,
                        change: Some(change),
                        event: None,
                        end: None,
                        patch,
                    });
                }
                UiTimelineEvent::Move {
                    side,
                    actor_name,
                    skill_id,
                    skill_name,
                    category,
                    pre_anger,
                    post_cost_anger,
                    critical,
                    miss,
                    rate,
                    damages,
                    hp_changes,
                    round,
                    engine_logs,
                    state,
                } => {
                    let mapped_side = flip_side(*side, self.swap_sides);
                    let dmg_list: Vec<i32> = if damages.is_empty() {
                        vec![0]
                    } else {
                        damages.iter().map(|&d| d.max(0)).collect()
                    };
                    let mut html_logs = format_engine_logs_html(engine_logs);
                    if html_logs.is_empty() && engine_logs.is_empty() {
                        let total_dmg: i32 = dmg_list.iter().sum();
                        let hit_text = if *miss != 0 {
                            " <font color='#94A3B8'>(未命中)</font>".to_string()
                        } else if *critical != 0 {
                            format!(" <font color='#FB923C'>(暴击 -{})</font>", total_dmg)
                        } else if *category != 4 && total_dmg > 0 {
                            format!(" <font color='#F87171'>(-{})</font>", total_dmg)
                        } else {
                            String::new()
                        };
                        html_logs.push(format!(
                            "<font color='#FFFFFF'>[{}]</font> <font color='#00FFFF'>{}</font> <font color='#FFFFFF'>使用</font> <font color='#FFFF00'>{}</font>{}",
                            round,
                            esc_html(actor_name),
                            esc_html(skill_name),
                            hit_text
                        ));
                    }
                    let anger_payment = if pre_anger != post_cost_anger {
                        Some(CompactAngerPayment {
                            side: mapped_side,
                            before: *pre_anger,
                            after: *post_cost_anger,
                        })
                    } else {
                        None
                    };
                    let mapped_hp_changes = hp_changes.as_ref().and_then(|list| {
                        if list.is_empty() {
                            None
                        } else {
                            Some(
                                list.iter()
                                    .map(|h| UiMoveHpChange {
                                        side: flip_side(h.side, self.swap_sides) as i32,
                                        kind: h.kind.clone(),
                                        change: h.change,
                                    })
                                    .collect(),
                            )
                        }
                    });
                    let patch =
                        self.diff_state(state, config, fallback, 0, include_rich_tips, map_pid);
                    frames.push(CompactFrame {
                        kind: "move".to_string(),
                        smooth: Some(1),
                        logs: if html_logs.is_empty() {
                            None
                        } else {
                            Some(html_logs)
                        },
                        anger_payment,
                        hp_changes: mapped_hp_changes,
                        r#move: Some(CompactMove {
                            side: mapped_side,
                            skill_id: *skill_id,
                            skill: skill_name.clone(),
                            category: skill_category_name(*category),
                            critical: if *critical != 0 { 1 } else { 0 },
                            miss: if *miss != 0 { 1 } else { 0 },
                            rate: if *rate != 0 { *rate } else { 100 },
                            damages: dmg_list,
                        }),
                        change: None,
                        event: None,
                        end: None,
                        patch,
                    });
                }
                UiTimelineEvent::Blocked {
                    actor_name,
                    round,
                    engine_logs,
                    state,
                    ..
                } => {
                    let mut html_logs = format_engine_logs_html(engine_logs);
                    if html_logs.is_empty() && engine_logs.is_empty() {
                        html_logs.push(format!(
                            "<font color='#FFFFFF'>[{}]</font> <font color='#00FFFF'>{}</font> <font color='#FB923C'>无法行动</font>",
                            round,
                            esc_html(actor_name)
                        ));
                    }
                    let patch =
                        self.diff_state(state, config, fallback, 0, include_rich_tips, map_pid);
                    frames.push(CompactFrame {
                        kind: "blocked".to_string(),
                        smooth: Some(1),
                        logs: if html_logs.is_empty() {
                            None
                        } else {
                            Some(html_logs)
                        },
                        anger_payment: None,
                        hp_changes: None,
                        r#move: None,
                        change: None,
                        event: None,
                        end: None,
                        patch,
                    });
                }
                UiTimelineEvent::ExtraHp {
                    side,
                    pet_name,
                    position,
                    change_hp,
                    is_damage,
                    label,
                    round,
                    engine_logs,
                    state,
                    ..
                } => {
                    let mapped_side = flip_side(*side, self.swap_sides);
                    let is_loss = *change_hp < 0;
                    let is_dmg = is_loss && *is_damage;
                    let is_heal = *change_hp > 0;
                    let abs_val = change_hp.abs();
                    let mut html_logs = format_engine_logs_html(engine_logs);
                    if html_logs.is_empty() && engine_logs.is_empty() {
                        let delta_text = if is_loss {
                            format!("-{}", abs_val)
                        } else {
                            format!("+{}", abs_val)
                        };
                        let color = if is_loss { "#FF6666" } else { "#66FF66" };
                        let prefix = if *position == 0 { "(后备)" } else { "" };
                        html_logs.push(format!(
                            "<font color='#FFFFFF'>[{}]</font> <font color='#00FFFF'>{}{}</font> <font color='#FFFFFF'>{}</font> <font color='{}'>{}</font>",
                            round,
                            prefix,
                            esc_html(pet_name),
                            esc_html(label),
                            color,
                            delta_text
                        ));
                    }
                    let event = if *position > 0 && abs_val > 0 && (is_dmg || is_heal) {
                        Some(CompactEvent {
                            event_type: if is_dmg { 2 } else { 1 },
                            side: mapped_side,
                            change: abs_val,
                            delay: 250,
                        })
                    } else {
                        None
                    };
                    let patch =
                        self.diff_state(state, config, fallback, 0, include_rich_tips, map_pid);
                    frames.push(CompactFrame {
                        kind: "extraHp".to_string(),
                        smooth: Some(1),
                        logs: if html_logs.is_empty() {
                            None
                        } else {
                            Some(html_logs)
                        },
                        anger_payment: None,
                        hp_changes: None,
                        r#move: None,
                        change: None,
                        event,
                        end: None,
                        patch,
                    });
                }
                UiTimelineEvent::StateSync {
                    engine_logs, state, ..
                } => {
                    let html_logs = format_engine_logs_html(engine_logs);
                    let patch =
                        self.diff_state(state, config, fallback, 0, include_rich_tips, map_pid);
                    // Skip empty intermediate no-op sync frames with neither logs nor state changes.
                    if patch.is_some() || !html_logs.is_empty() || is_last {
                        frames.push(CompactFrame {
                            kind: "sync".to_string(),
                            smooth: Some(1),
                            logs: if html_logs.is_empty() {
                                None
                            } else {
                                Some(html_logs)
                            },
                            anger_payment: None,
                            hp_changes: None,
                            r#move: None,
                            change: None,
                            event: None,
                            end: None,
                            patch,
                        });
                    }
                }
                UiTimelineEvent::End {
                    winner,
                    engine_logs,
                    state,
                    ..
                } => {
                    let mapped_winner = flip_winner(*winner, self.swap_sides);
                    let mut html_logs = format_engine_logs_html(engine_logs);
                    if html_logs.is_empty() && engine_logs.is_empty() {
                        let txt = match mapped_winner {
                            1 => "左方胜利！",
                            2 => "右方胜利！",
                            _ => "平局",
                        };
                        html_logs.push(format!("<font color='#FDE047'>[结束] {}</font>", txt));
                    }
                    let patch =
                        self.diff_state(state, config, fallback, mapped_winner, false, map_pid);
                    frames.push(CompactFrame {
                        kind: if self.emit_end_banner {
                            "end".to_string()
                        } else {
                            "sync".to_string()
                        },
                        smooth: Some(1),
                        logs: if html_logs.is_empty() {
                            None
                        } else {
                            Some(html_logs)
                        },
                        anger_payment: None,
                        hp_changes: None,
                        r#move: None,
                        change: None,
                        event: None,
                        end: if self.emit_end_banner {
                            Some(CompactEnd {
                                winner: mapped_winner,
                                alert: 0,
                            })
                        } else {
                            None
                        },
                        patch,
                    });
                }
            }
        }

        if frames.is_empty() {
            let patch =
                self.diff_state(fallback_state, config, fallback, 0, interactive_end, map_pid);
            frames.push(CompactFrame {
                kind: "sync".to_string(),
                smooth: Some(1),
                logs: None,
                anger_payment: None,
                hp_changes: None,
                r#move: None,
                change: None,
                event: None,
                end: None,
                patch,
            });
        }

        CompactFrameBatch {
            v: 1,
            frames,
            next: next.to_string(),
        }
    }
}
