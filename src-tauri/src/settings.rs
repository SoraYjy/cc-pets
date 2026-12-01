use std::path::{Path, PathBuf};

/// 聊天窗设置：style 三选一（"a"|"b"|"c"，默认 "c"），opacity ∈ [0.3,1.0]（默认 0.92），
/// petSkin 宠物皮肤 id（默认 "default"，v1.2 多皮肤），
/// pet_zoom ∈ [0.5,1.5]（默认 1.0，猫的运行时显示缩放）。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Settings {
    pub style: String,
    pub opacity: f32,
    #[serde(rename = "petSkin", default = "default_pet_skin")]
    pub pet_skin: String,
    #[serde(default = "default_pet_zoom")]
    pub pet_zoom: f32,
    /// 可选：封装变体 Claude Code 的数据目录（监控走它；缺省 = 原生
    /// `~/.claude`）。设置窗「封装版」区或手改 settings.json 均可设。
    #[serde(rename = "claudeDataDir", default, skip_serializing_if = "Option::is_none")]
    pub claude_data_dir: Option<String>,
    /// 可选：聊天启动命令（程序名 + 空格分隔参数；聊天经它启动，工作目录
    /// 固定 `~/.cc-pets`）。缺省 = 原生裸 `claude`。设置窗或手改均可设。
    #[serde(rename = "claudeChatLauncher", default, skip_serializing_if = "Option::is_none")]
    pub claude_chat_launcher: Option<String>,
}

const DEFAULT_STYLE: &str = "c";
const DEFAULT_OPACITY: f32 = 0.92;
const OPACITY_MIN: f32 = 0.3;
const OPACITY_MAX: f32 = 1.0;
const DEFAULT_PET_SKIN: &str = "default";
const PET_ZOOM_MIN: f32 = 0.5;
const PET_ZOOM_MAX: f32 = 1.5;
const PET_ZOOM_DEFAULT: f32 = 1.0;

fn default_pet_skin() -> String {
    DEFAULT_PET_SKIN.to_string()
}

fn default_pet_zoom() -> f32 {
    PET_ZOOM_DEFAULT
}

fn defaults() -> Settings {
    Settings {
        style: DEFAULT_STYLE.into(),
        opacity: DEFAULT_OPACITY,
        pet_skin: default_pet_skin(),
        pet_zoom: PET_ZOOM_DEFAULT,
        claude_data_dir: None,
        claude_chat_launcher: None,
    }
}

fn valid_style(s: &str) -> bool {
    matches!(s, "a" | "b" | "c")
}

fn clamp_opacity(o: f32) -> f32 {
    if o.is_nan() {
        return DEFAULT_OPACITY;
    }
    o.clamp(OPACITY_MIN, OPACITY_MAX)
}

/// NaN/负值回默认 1.0（NaN 表示损坏、负值表示明确的重置意图），其余夹进
/// [0.5, 1.5]。
fn clamp_pet_zoom(z: f32) -> f32 {
    if z.is_nan() || z < 0.0 {
        return PET_ZOOM_DEFAULT;
    }
    z.clamp(PET_ZOOM_MIN, PET_ZOOM_MAX)
}

/// 设置文件路径：`~/.cc-pets/settings.json`（父目录在 save 时创建）。
pub fn settings_path() -> PathBuf {
    dirs::home_dir()
        .expect("home dir must exist")
        .join(".cc-pets")
        .join("settings.json")
}

/// 宽松加载：文件缺失、JSON 损坏、字段缺失或非法都回默认值——
/// 设置读不出来不该崩桌面宠，宁可退到 style "c" + opacity 0.92。
/// style ∉ {"a","b","c"} 归一化 "c"；opacity 越域 clamp 进 [0.3,1.0]；
/// petSkin 空/空白归一化 "default"。petSkin **不**校验在可用皮肤集内——
/// 后端不知道 assets（皮肤集合归 pet.json 管），可用性由前端判断。
pub fn load_from(path: &Path) -> Settings {
    let Ok(text) = std::fs::read_to_string(path) else {
        return defaults();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
        return defaults();
    };
    let style = match v.get("style").and_then(|s| s.as_str()) {
        Some(s) if valid_style(s) => s.to_string(),
        _ => DEFAULT_STYLE.to_string(),
    };
    let opacity = v
        .get("opacity")
        .and_then(|o| o.as_f64())
        .map(|o| o as f32)
        .unwrap_or(DEFAULT_OPACITY);
    let pet_skin = match v.get("petSkin").and_then(|s| s.as_str()) {
        Some(s) if !s.trim().is_empty() => s.to_string(),
        _ => DEFAULT_PET_SKIN.to_string(),
    };
    let pet_zoom = v
        .get("pet_zoom")
        .and_then(|o| o.as_f64())
        .map(|o| o as f32)
        .unwrap_or(PET_ZOOM_DEFAULT);
    // 变体字段（可选）：原样透传字符串（不校验存在性/可执行性——校验在
    // 使用侧 cc_env，给手配置留完整排障空间）。
    let claude_data_dir = v
        .get("claudeDataDir")
        .and_then(|s| s.as_str())
        .map(String::from);
    let claude_chat_launcher = v
        .get("claudeChatLauncher")
        .and_then(|s| s.as_str())
        .map(String::from);
    Settings {
        style,
        opacity: clamp_opacity(opacity),
        pet_skin,
        pet_zoom: clamp_pet_zoom(pet_zoom),
        claude_data_dir,
        claude_chat_launcher,
    }
}

/// 保存设置，自动创建父目录。
pub fn save_to(path: &Path, s: &Settings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create settings dir failed: {e}"))?;
    }
    let text =
        serde_json::to_string_pretty(s).map_err(|e| format!("serialize settings failed: {e}"))?;
    std::fs::write(path, text).map_err(|e| format!("write settings failed: {e}"))
}

/// 用 settings_path() 的包装。
pub fn load() -> Settings {
    load_from(&settings_path())
}

/// 用 settings_path() 的包装。
pub fn save(s: &Settings) -> Result<(), String> {
    save_to(&settings_path(), s)
}

/// 前端打开设置面板时读取当前设置。
#[tauri::command]
pub fn get_settings() -> Settings {
    load()
}

/// 前端改动设置时保存；style 非法拒收（Err），opacity/pet_zoom 越域 clamp
/// 后照存不报错，petSkin 空/空白归一化 "default" 后照存（不校验在皮肤集内，
/// 可用性归前端）。变体两字段：空白串归 None（= 原生形态，settings.json
/// 里该键随 skip_serializing 消失），非空 trim 后照存。
#[tauri::command]
pub fn save_settings(
    style: String,
    opacity: f32,
    pet_skin: String,
    pet_zoom: f32,
    claude_data_dir: Option<String>,
    claude_chat_launcher: Option<String>,
) -> Result<(), String> {
    save_settings_at(
        &settings_path(),
        style,
        opacity,
        pet_skin,
        pet_zoom,
        claude_data_dir,
        claude_chat_launcher,
    )
}

/// save_settings 的可测内核（指定路径）。读-改-写：变体两字段经参数直写
/// （UI 来源），空白归 None——手改 settings.json 的字段在 UI 不触碰时由
/// UI 侧回填当前值保全，UI 清空输入框即代表清除。
pub fn save_settings_at(
    path: &Path,
    style: String,
    opacity: f32,
    pet_skin: String,
    pet_zoom: f32,
    claude_data_dir: Option<String>,
    claude_chat_launcher: Option<String>,
) -> Result<(), String> {
    if !valid_style(&style) {
        return Err(format!("invalid style: {style} (expected a|b|c)"));
    }
    let pet_skin = if pet_skin.trim().is_empty() {
        DEFAULT_PET_SKIN.to_string()
    } else {
        pet_skin
    };
    let normalize_variant = |v: Option<String>| -> Option<String> {
        match v {
            Some(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            _ => None,
        }
    };
    let mut current = load_from(path);
    current.style = style;
    current.opacity = clamp_opacity(opacity);
    current.pet_skin = pet_skin;
    current.pet_zoom = clamp_pet_zoom(pet_zoom);
    current.claude_data_dir = normalize_variant(claude_data_dir);
    current.claude_chat_launcher = normalize_variant(claude_chat_launcher);
    save_to(path, &current)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(name);
        (dir, path)
    }

    #[test]
    fn test_load_missing_file_defaults() {
        let (_dir, path) = tmp("settings.json");
        assert_eq!(
            load_from(&path),
            Settings {
                style: "c".into(),
                opacity: 0.92,
                pet_skin: "default".into(),
                pet_zoom: 1.0,
                claude_data_dir: None,
                claude_chat_launcher: None
            }
        );
    }

    #[test]
    fn test_load_corrupt_defaults() {
        let (_dir, path) = tmp("settings.json");
        std::fs::write(&path, "not json{").expect("write");
        assert_eq!(
            load_from(&path),
            Settings {
                style: "c".into(),
                opacity: 0.92,
                pet_skin: "default".into(),
                pet_zoom: 1.0,
                claude_data_dir: None,
                claude_chat_launcher: None
            }
        );
    }

    #[test]
    fn test_load_invalid_style_normalized() {
        let (_dir, path) = tmp("settings.json");
        std::fs::write(&path, r#"{"style":"d","opacity":0.5}"#).expect("write");
        let s = load_from(&path);
        assert_eq!(s.style, "c");
        assert_eq!(s.opacity, 0.5);
    }

    #[test]
    fn test_load_opacity_clamped() {
        let dir = tempfile::tempdir().expect("tempdir");
        let hi = dir.path().join("hi.json");
        std::fs::write(&hi, r#"{"style":"a","opacity":2.0}"#).expect("write");
        assert_eq!(load_from(&hi).opacity, 1.0);
        let lo = dir.path().join("lo.json");
        std::fs::write(&lo, r#"{"style":"a","opacity":0.1}"#).expect("write");
        assert_eq!(load_from(&lo).opacity, 0.3);
    }

    #[test]
    fn test_load_empty_pet_skin_normalized() {
        // petSkin 空串 → 回 "default"（手改 settings.json / 旧版本缺字段同理）。
        // 不校验在皮肤集内：可用集归前端判断（pet.json skins）。
        let (_dir, path) = tmp("settings.json");
        std::fs::write(&path, r#"{"style":"a","opacity":0.5,"petSkin":""}"#).expect("write");
        let s = load_from(&path);
        assert_eq!(s.style, "a");
        assert_eq!(s.opacity, 0.5);
        assert_eq!(s.pet_skin, "default");
    }

    #[test]
    fn test_save_then_load_roundtrip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("nested").join("settings.json");
        let s = Settings {
            style: "b".into(),
            opacity: 0.5,
            pet_skin: "official".into(),
            pet_zoom: 0.8,
            claude_data_dir: Some("~/my-cc".into()),
            claude_chat_launcher: Some("mycc-launcher --flag".into()),
        };
        save_to(&path, &s).expect("save");
        assert_eq!(load_from(&path), s);
        assert_eq!(
            load_from(&path).claude_data_dir.as_deref(),
            Some("~/my-cc")
        );
    }

    #[test]
    fn test_load_pet_zoom_clamped() {
        // 2.0 → 1.5、0.1 → 0.5（越域夹取）；字段缺失 → 默认 1.0。
        let dir = tempfile::tempdir().expect("tempdir");
        let hi = dir.path().join("hi.json");
        std::fs::write(&hi, r#"{"style":"a","pet_zoom":2.0}"#).expect("write");
        assert_eq!(load_from(&hi).pet_zoom, 1.5);
        let lo = dir.path().join("lo.json");
        std::fs::write(&lo, r#"{"style":"a","pet_zoom":0.1}"#).expect("write");
        assert_eq!(load_from(&lo).pet_zoom, 0.5);
        let miss = dir.path().join("miss.json");
        std::fs::write(&miss, r#"{"style":"a"}"#).expect("write");
        assert_eq!(load_from(&miss).pet_zoom, 1.0);
    }

    #[test]
    fn test_clamp_pet_zoom() {
        // NaN/负值回默认 1.0；越域夹取；域内原样。
        assert_eq!(clamp_pet_zoom(f32::NAN), 1.0);
        assert_eq!(clamp_pet_zoom(-3.0), 1.0);
        assert_eq!(clamp_pet_zoom(2.0), 1.5);
        assert_eq!(clamp_pet_zoom(0.1), 0.5);
        assert_eq!(clamp_pet_zoom(1.0), 1.0);
        assert_eq!(clamp_pet_zoom(0.8), 0.8);
    }

    #[test]
    fn test_save_settings_at_variant_fields_set_and_clear() {
        // 变体设置项回归钉（v2.0 设置窗）：Some 非空白 → 落盘；Some 空白
        // → 归 None（键随 skip_serializing 消失，回原生形态）；None → 清。
        let (_dir, path) = tmp("settings.json");
        std::fs::write(
            &path,
            r#"{"style":"a","opacity":0.5,"claudeDataDir":"~/v/cc","claudeChatLauncher":"my-claude --skip-update"}"#,
        )
        .expect("write");
        // UI 不触碰变体（回填当前值原样保存）→ 保全
        save_settings_at(&path, "b".into(), 0.5, "default".into(), 1.0,
            Some("~/v/cc".into()), Some("my-claude --skip-update".into())).expect("save");
        let s = load_from(&path);
        assert_eq!(s.claude_data_dir.as_deref(), Some("~/v/cc"));
        assert_eq!(s.claude_chat_launcher.as_deref(), Some("my-claude --skip-update"));
        // UI 清空输入框（Some 空白 / None）→ 清除
        save_settings_at(&path, "b".into(), 0.5, "default".into(), 1.0,
            Some("  ".into()), None).expect("save");
        let s = load_from(&path);
        assert_eq!(s.claude_data_dir, None);
        assert_eq!(s.claude_chat_launcher, None);
        assert_eq!(s.style, "b"); // 其余字段不受影响
        // trim：前后空白剥掉照存
        save_settings_at(&path, "b".into(), 0.5, "default".into(), 1.0,
            Some("  ~/v/cc  ".into()), Some(" my-claude --skip-update ".into())).expect("save");
        let s = load_from(&path);
        assert_eq!(s.claude_data_dir.as_deref(), Some("~/v/cc"));
        assert_eq!(s.claude_chat_launcher.as_deref(), Some("my-claude --skip-update"));
    }
}
