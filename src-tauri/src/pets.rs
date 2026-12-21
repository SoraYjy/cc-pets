//! 形象目录（形象格式对齐 Codex Pets，设计稿第 6 节）。
//!
//! 内置形象在编译期进二进制，用户形象在运行时扫 `~/.cc-pets/pets/`。两边过
//! 同一套校验，经 `list_pets`、`read_pet_sheet` 交给前端——形象只有这一个入口，
//! 运行时不碰任何源码路径。
//!
//! 校验规则照 Codex 的加载器（`spriteVersionNumber`、PNG 或 WebP、宽 1536、
//! 高等于版本对应值、`spritesheetPath` 不许出目录），外加我们自己的动画表的
//! 越界检查。每条拒绝都带原因，原因进调试日志、进设置窗口。
//!
//! 结构校验只读清单与图片的头，不读整张图；整图在选中时才读。

use std::path::{Path, PathBuf};

/// 图的宽恒为 1536（8 列 × 192）；格子 192×208
pub const SHEET_W: u32 = 1536;
const CELL_H: u32 = 208;
/// 用户形象的图片上限。校验只读头，这道闸防的是一个坏文件把内存吃光
const MAX_SHEET_BYTES: u64 = 16 * 1024 * 1024;
/// `spritesheetPath` 省略时的值（与 Codex 一致）
const DEFAULT_SHEET_PATH: &str = "spritesheet.webp";

/// 某个版本的图有几行：V1 9 行、V2 11 行、V3 17 行
pub fn rows_of(version: u8) -> usize {
    match version {
        2 => 11,
        3 => 17,
        _ => 9,
    }
}

/// WebP 的这个块里有没有画布尺寸。有尺寸的是 VP8X、VP8L、VP8 三种，其余没有
fn dims_in_chunk(fourcc: &[u8], payload: &[u8]) -> Option<(u32, u32)> {
    match fourcc {
        b"VP8X" if payload.len() >= 10 => {
            let w = 1 + u32::from(payload[4]) + (u32::from(payload[5]) << 8) + (u32::from(payload[6]) << 16);
            let h = 1 + u32::from(payload[7]) + (u32::from(payload[8]) << 8) + (u32::from(payload[9]) << 16);
            Some((w, h))
        }
        b"VP8L" if payload.len() >= 5 && payload[0] == 0x2f => {
            let bits = u32::from_le_bytes([payload[1], payload[2], payload[3], payload[4]]);
            Some((1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)))
        }
        b"VP8 " if payload.len() >= 10 && payload[3] == 0x9d && payload[4] == 0x01 && payload[5] == 0x2a => {
            let w = u16::from_le_bytes([payload[6], payload[7]]) & 0x3fff;
            let h = u16::from_le_bytes([payload[8], payload[9]]) & 0x3fff;
            Some((u32::from(w), u32::from(h)))
        }
        _ => None,
    }
}

/// 读图片头里的种类与尺寸：`("png" | "webp", 宽, 高)`。认不出、被截断都是 `None`。
///
/// PNG 读 IHDR。WebP 逐块往后找 VP8X、VP8L、VP8 里的第一个——带透明通道的
/// 有损 WebP 是 `ALPH` 在前、`VP8 ` 在后，尺寸不一定在文件开头。
pub fn image_dims(bytes: &[u8]) -> Option<(&'static str, u32, u32)> {
    const PNG_SIGN: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.len() >= 24 && bytes[..8] == PNG_SIGN && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
        let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
        return Some(("png", w, h));
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let mut p = 12usize;
        while p + 8 <= bytes.len() {
            let fourcc = &bytes[p..p + 4];
            let n = u32::from_le_bytes(bytes[p + 4..p + 8].try_into().ok()?) as usize;
            let start = p + 8;
            let end = start.checked_add(n)?;
            if end > bytes.len() {
                break; // 块的负载被截断
            }
            if let Some((w, h)) = dims_in_chunk(fourcc, &bytes[start..end]) {
                return Some(("webp", w, h));
            }
            p = end + (n & 1); // 奇数长度的块后面有一个填充字节
        }
    }
    None
}

/// 与 [`image_dims`] 同样的判定，但对象是打开的文件：逐块跳过，不把整张图读进来
fn image_dims_of_file(file: &mut std::fs::File) -> Option<(&'static str, u32, u32)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut head = [0u8; 12];
    file.read_exact(&mut head).ok()?;
    if head[..4] == [0x89, 0x50, 0x4e, 0x47] {
        let mut rest = [0u8; 12];
        file.read_exact(&mut rest).ok()?;
        let mut bytes = head.to_vec();
        bytes.extend_from_slice(&rest);
        return image_dims(&bytes);
    }
    if &head[..4] != b"RIFF" || &head[8..12] != b"WEBP" {
        return None;
    }
    loop {
        let mut chunk = [0u8; 8];
        file.read_exact(&mut chunk).ok()?;
        let n = u32::from_le_bytes(chunk[4..8].try_into().ok()?) as usize;
        let mut buf = vec![0u8; n.min(64)];
        file.read_exact(&mut buf).ok()?;
        if let Some((w, h)) = dims_in_chunk(&chunk[..4], &buf) {
            return Some(("webp", w, h));
        }
        let skip = n - buf.len() + (n & 1);
        file.seek(SeekFrom::Current(skip as i64)).ok()?;
    }
}

// ===== 清单 =====

/// 动画表里的一条。字段名是清单里的写法（camelCase；`frame_ms` 写作 frameMs）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimEntry {
    pub name: String,
    pub row: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_col: Option<u32>,
    pub frames: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame_ms: Option<Vec<f64>>,
    #[serde(rename = "loop")]
    pub is_loop: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub micro: Option<bool>,
}

/// 一份 pet.json。Codex 的五个字段里本模块用到四个；`animations` 是我们加的
/// （Codex 忽略不认识的字段，所以同一份文件两边通用）。
#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    pub id: Option<String>,
    pub display_name: Option<String>,
    pub sprite_version: u8,
    pub spritesheet_path: String,
    pub animations: Option<Vec<AnimEntry>>,
}

/// 解析 pet.json。字段层面的不合法直接给出拒绝原因（设计稿 6.1 第 3–5、12 条里
/// 属于结构的那部分）；清单之外的检查（越界、缺条目）在 [`check_manifest`]。
pub fn parse_manifest(text: &str) -> Result<Manifest, String> {
    let bad_json = || "pet.json 不是合法 JSON".to_string();
    let v: serde_json::Value = serde_json::from_str(text).map_err(|_| bad_json())?;
    let Some(fields) = v.as_object() else {
        return Err(bad_json());
    };

    let version = match fields.get("spriteVersionNumber") {
        None | Some(serde_json::Value::Null) => 1u8,
        Some(serde_json::Value::Number(n)) => {
            // JSON 不分整数与小数：2.0 就是 2
            let f = n.as_f64().ok_or_else(|| "spriteVersionNumber 只能是 1、2 或 3".to_string())?;
            match f {
                1.0 => 1,
                2.0 => 2,
                3.0 => 3,
                _ => return Err("spriteVersionNumber 只能是 1、2 或 3".to_string()),
            }
        }
        Some(_) => return Err("spriteVersionNumber 只能是 1、2 或 3".to_string()),
    };

    let display_name = match fields.get("displayName") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Err("displayName 不合法".to_string());
            }
            Some(trimmed.to_string())
        }
        Some(_) => return Err("displayName 不合法".to_string()),
    };

    let spritesheet_path = match fields.get("spritesheetPath") {
        None | Some(serde_json::Value::Null) => DEFAULT_SHEET_PATH.to_string(),
        Some(serde_json::Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Err("spritesheetPath 不合法".to_string());
            }
            trimmed.to_string()
        }
        Some(_) => return Err("spritesheetPath 不合法".to_string()),
    };

    let animations = match fields.get("animations") {
        None | Some(serde_json::Value::Null) => None,
        Some(entries) => Some(
            serde_json::from_value::<Vec<AnimEntry>>(entries.clone())
                .map_err(|_| "animations 不合法".to_string())?,
        ),
    };

    Ok(Manifest {
        id: fields.get("id").and_then(serde_json::Value::as_str).map(str::to_string),
        display_name,
        sprite_version: version,
        spritesheet_path,
        animations,
    })
}

/// 动画表的结构与越界检查（设计稿 6.1 第 12–15 条）
pub fn check_manifest(m: &Manifest) -> Result<(), String> {
    let Some(entries) = &m.animations else {
        return Ok(());
    };
    let rows = rows_of(m.sprite_version);
    for a in entries {
        let timing_ok = match (a.fps, &a.frame_ms) {
            (Some(fps), None) => fps.is_finite() && fps > 0.0,
            (None, Some(ms)) => {
                ms.len() == a.frames as usize && ms.iter().all(|d| d.is_finite() && *d > 0.0)
            }
            _ => false,
        };
        if a.frames == 0 || a.name.trim().is_empty() || !timing_ok {
            return Err("animations 不合法".to_string());
        }
        if a.row as usize >= rows {
            return Err(format!("动画「{}」的行号超出范围", a.name));
        }
        if a.start_col.unwrap_or(0) + a.frames > 8 {
            return Err(format!("动画「{}」的帧数超出 8 列", a.name));
        }
    }
    if !entries.iter().any(|a| a.name == "idle") {
        return Err("动画表缺 idle".to_string());
    }
    if !entries.iter().any(|a| a.name == "working") {
        return Err("动画表缺 working".to_string());
    }
    Ok(())
}

/// 图片尺寸与清单是否对得上（设计稿 6.1 第 10–11 条）
pub fn check_sheet(m: &Manifest, _kind: &str, w: u32, h: u32) -> Result<(), String> {
    if w != SHEET_W {
        return Err(format!("图片宽度应为 {SHEET_W}，实际是 {w}"));
    }
    let expected = rows_of(m.sprite_version) as u32 * CELL_H;
    if h != expected {
        return Err(format!(
            "图片高度与版本不符：V{} 应为 {expected}，实际是 {h}",
            m.sprite_version
        ));
    }
    Ok(())
}

/// 清单里的图片路径落在哪里；落在包目录外（含经符号链接绕出去）就是 `None`
/// （设计稿 6.1 第 6 条）。文件还不存在时返回它该在的位置，由调用方报「缺图片」。
pub fn sheet_path(dir: &Path, spritesheet_path: &str) -> Option<PathBuf> {
    if spritesheet_path.trim().is_empty() || Path::new(spritesheet_path).is_absolute() {
        return None;
    }
    let direct = dir.join(spritesheet_path);
    let root = std::fs::canonicalize(dir).ok()?;
    // 真实解析（跟着符号链接走），不看字面：`a/../x` 里的 a 若是指到外面的
    // 符号链接，字面上在包里，实际落在外面
    match std::fs::canonicalize(&direct) {
        Ok(real) => real.starts_with(&root).then_some(real),
        Err(_) => {
            let parent = std::fs::canonicalize(direct.parent()?).ok()?;
            let target = parent.join(direct.file_name()?);
            parent.starts_with(&root).then_some(target)
        }
    }
}

// ===== 形象目录 =====

/// 图片在哪：内置的在二进制里，用户的在磁盘上
#[derive(Debug, Clone, PartialEq)]
pub enum SheetSource {
    Embedded(&'static [u8]),
    /// `list_pets` 时已经确认落在包目录内
    File(PathBuf),
}

/// 一个过了校验的形象
#[derive(Debug, Clone, PartialEq)]
pub struct LoadedPet {
    pub id: String,
    pub display_name: String,
    pub sheet: SheetSource,
    /// `image/png` 或 `image/webp`，前端据此造 Blob
    pub sheet_type: &'static str,
    pub sprite_version: u8,
    pub animations: Option<Vec<AnimEntry>>,
    /// 来自仓库、编译进二进制的（被用户目录里同名的包替换后就是 false）
    pub builtin: bool,
}

/// 一个没过校验的包与原因
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Rejected {
    pub name: String,
    pub reason: String,
}

/// `list_pets` 负载里的一项。字段名是前端与清单共用的写法
#[derive(Debug, Clone, serde::Serialize)]
pub struct PetInfo {
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    pub builtin: bool,
    #[serde(rename = "sheetType")]
    pub sheet_type: &'static str,
    #[serde(rename = "spriteVersionNumber")]
    pub sprite_version: u8,
    pub animations: Option<Vec<AnimEntry>>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct PetsPayload {
    pub pets: Vec<PetInfo>,
    pub rejected: Vec<Rejected>,
}

fn mime_of(kind: &str) -> &'static str {
    if kind == "png" {
        "image/png"
    } else {
        "image/webp"
    }
}

/// 清单与图片头放在一起过一遍（设计稿 6.1 第 10–15 条）
fn validate(m: &Manifest, kind: &str, w: u32, h: u32) -> Result<(), String> {
    check_sheet(m, kind, w, h)?;
    check_manifest(m)
}

/// 加载一个包目录。`name` 是目录名，也就是用户形象的 id。
fn load_pack(dir: &Path, name: &str) -> Result<LoadedPet, String> {
    // 设计稿 6.1 的顺序，第一条不过就拒
    let text = std::fs::read_to_string(dir.join("pet.json")).map_err(|_| "缺 pet.json".to_string())?; // 1
    let m = parse_manifest(&text)?; // 2–5
    let sheet = sheet_path(dir, &m.spritesheet_path)
        .ok_or_else(|| "spritesheetPath 不在形象目录内".to_string())?; // 6
    let meta = std::fs::metadata(&sheet)
        .map_err(|_| format!("缺图片：{}", m.spritesheet_path))?; // 7
    if meta.len() > MAX_SHEET_BYTES {
        return Err("图片超过 16 MB".to_string()); // 8
    }
    let mut file = std::fs::File::open(&sheet)
        .map_err(|_| format!("缺图片：{}", m.spritesheet_path))?;
    let (kind, w, h) = image_dims_of_file(&mut file)
        .ok_or_else(|| "图片不是 PNG 或 WebP".to_string())?; // 9
    validate(&m, kind, w, h)?; // 10–15
    Ok(LoadedPet {
        id: name.to_string(),
        // 与 Codex 一致：displayName，没有用清单的 id，再没有用目录名
        display_name: m
            .display_name
            .or_else(|| m.id.clone())
            .unwrap_or_else(|| name.to_string()),
        sheet: SheetSource::File(sheet),
        sheet_type: mime_of(kind),
        sprite_version: m.sprite_version,
        animations: m.animations,
        builtin: false,
    })
}

/// 扫一个目录。只收目录（含符号链接指向的目录），点开头的跳过。
/// 两份结果都按目录名的字节序排好，文件系统给的顺序不保证。
pub fn scan_dir(dir: &Path) -> (Vec<LoadedPet>, Vec<Rejected>) {
    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    if let Ok(read) = std::fs::read_dir(dir) {
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || !entry.path().is_dir() {
                continue;
            }
            entries.push((name, entry.path()));
        }
    }
    entries.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    let mut pets = Vec::new();
    let mut rejected = Vec::new();
    for (name, path) in entries {
        match load_pack(&path, &name) {
            Ok(pet) => pets.push(pet),
            Err(reason) => rejected.push(Rejected { name, reason }),
        }
    }
    (pets, rejected)
}

// ===== 内置 =====

struct Builtin {
    id: &'static str,
    manifest: &'static str,
    sheet: &'static [u8],
}

const DEFAULT_SHEET: &[u8] = include_bytes!("../../pets/default/spritesheet.png");
const LYNN_SHEET: &[u8] = include_bytes!("../../pets/lynn/spritesheet.png");

/// 顺序就是设置窗口里的顺序：default 在最前
const BUILTINS: [Builtin; 2] = [
    Builtin {
        id: "default",
        manifest: include_str!("../../pets/default/pet.json"),
        sheet: DEFAULT_SHEET,
    },
    Builtin {
        id: "lynn",
        manifest: include_str!("../../pets/lynn/pet.json"),
        sheet: LYNN_SHEET,
    },
];

/// 内置形象过与用户形象同一套校验。它们不合法是构建的问题，一样记进拒绝清单
fn load_builtins() -> (Vec<LoadedPet>, Vec<Rejected>) {
    let mut pets = Vec::new();
    let mut rejected = Vec::new();
    for b in BUILTINS {
        let loaded = parse_manifest(b.manifest).and_then(|m| {
            let (kind, w, h) = image_dims(b.sheet).ok_or_else(|| "图片不是 PNG 或 WebP".to_string())?;
            validate(&m, kind, w, h)?;
            Ok(LoadedPet {
                id: b.id.to_string(),
                display_name: m.display_name.or(m.id).unwrap_or_else(|| b.id.to_string()),
                sheet: SheetSource::Embedded(b.sheet),
                sheet_type: mime_of(kind),
                sprite_version: m.sprite_version,
                animations: m.animations,
                builtin: true,
            })
        });
        match loaded {
            Ok(pet) => pets.push(pet),
            Err(reason) => rejected.push(Rejected {
                name: format!("内置 {}", b.id),
                reason,
            }),
        }
    }
    (pets, rejected)
}

/// 合并：内置按自己的顺序在前；用户目录里同名的包替换内置那一只（记进 `replaced`）；
/// 其余用户形象按 id 排在后头。
pub fn merge(
    builtins: Vec<LoadedPet>,
    user: Vec<LoadedPet>,
    replaced: &mut Vec<String>,
) -> Vec<LoadedPet> {
    let mut out = Vec::with_capacity(builtins.len() + user.len());
    for b in builtins {
        match user.iter().find(|u| u.id == b.id) {
            Some(u) => {
                replaced.push(b.id.clone());
                out.push(u.clone());
            }
            None => out.push(b),
        }
    }
    let mut rest: Vec<LoadedPet> = user
        .into_iter()
        .filter(|u| !replaced.contains(&u.id))
        .collect();
    rest.sort_by(|a, b| a.id.as_bytes().cmp(b.id.as_bytes()));
    out.extend(rest);
    out
}

pub fn to_payload(pets: Vec<LoadedPet>, rejected: Vec<Rejected>) -> PetsPayload {
    PetsPayload {
        pets: pets
            .into_iter()
            .map(|p| PetInfo {
                id: p.id,
                display_name: p.display_name,
                builtin: p.builtin,
                sheet_type: p.sheet_type,
                sprite_version: p.sprite_version,
                animations: p.animations,
            })
            .collect(),
        rejected,
    }
}

/// 某只形象的图片字节。只应答列表里有的 id
pub fn sheet_bytes(pets: &[LoadedPet], id: &str) -> Result<Vec<u8>, String> {
    let pet = pets
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("没有这个形象：{id}"))?;
    match &pet.sheet {
        SheetSource::Embedded(bytes) => Ok(bytes.to_vec()),
        SheetSource::File(path) => std::fs::read(path).map_err(|e| format!("读取图片失败：{e}")),
    }
}

/// 拒绝清单的上一次快照。清单变了才产出要写的日志行
#[derive(Debug, Clone, Default)]
pub struct ChangeLog(Option<(Vec<Rejected>, Vec<String>)>);

impl ChangeLog {
    /// 这次扫描之后要写进日志的行；与上一次相同就没有
    pub fn take(&mut self, rejected: &[Rejected], replaced: &[String]) -> Vec<String> {
        let mut rejected = rejected.to_vec();
        rejected.sort_by(|a, b| a.name.cmp(&b.name));
        let mut replaced = replaced.to_vec();
        replaced.sort();
        if self.0.as_ref() == Some(&(rejected.clone(), replaced.clone())) {
            return Vec::new();
        }
        self.0 = Some((rejected.clone(), replaced.clone()));
        let mut lines: Vec<String> = rejected
            .iter()
            .map(|r| format!("pets: 未采纳 {}: {}", r.name, r.reason))
            .collect();
        lines.extend(
            replaced
                .iter()
                .map(|id| format!("pets: 内置形象 {id} 被 {id} 替换")),
        );
        lines
    }
}

static LAST_SCAN: std::sync::Mutex<ChangeLog> = std::sync::Mutex::new(ChangeLog(None));

/// 用户形象目录：`~/.cc-pets/pets`
pub fn user_pets_dir() -> PathBuf {
    dirs::home_dir()
        .map(|h| h.join(".cc-pets").join("pets"))
        .unwrap_or_else(|| PathBuf::from(".cc-pets").join("pets"))
}

/// 目录不存在就建一个空的，用户找得到往哪儿放
pub fn ensure_user_dir() {
    let _ = std::fs::create_dir_all(user_pets_dir());
}

/// 当前可用的形象：内置加用户目录，同一套校验、同一次合并
fn current_pets() -> (Vec<LoadedPet>, Vec<Rejected>) {
    let (builtins, mut rejected) = load_builtins();
    let (users, user_rejected) = scan_dir(&user_pets_dir());
    rejected.extend(user_rejected);
    let mut replaced = Vec::new();
    let pets = merge(builtins, users, &mut replaced);
    let lines = LAST_SCAN
        .lock()
        .map(|mut last| last.take(&rejected, &replaced))
        .unwrap_or_default();
    for line in lines {
        crate::debug_log::log_line(&line);
    }
    (pets, rejected)
}

/// 前端取形象列表。每次都重扫，放进目录的新包重开设置窗口就能看到
#[tauri::command]
pub fn list_pets() -> PetsPayload {
    let (pets, rejected) = current_pets();
    to_payload(pets, rejected)
}

/// 前端取某只形象的图片（原始字节）
#[tauri::command]
pub fn read_pet_sheet(id: String) -> Result<tauri::ipc::Response, String> {
    let (pets, _) = current_pets();
    sheet_bytes(&pets, &id).map(tauri::ipc::Response::new)
}

/// 在访达里打开用户形象目录
#[tauri::command]
pub fn open_pets_dir() -> Result<(), String> {
    ensure_user_dir();
    let dir = user_pets_dir();
    std::process::Command::new("open")
        .arg(&dir)
        .status()
        .map_err(|e| format!("打不开 {}: {e}", dir.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PNG：签名 + IHDR（宽在偏移 16、高在偏移 20，大端）
    fn png_header(w: u32, h: u32) -> Vec<u8> {
        let mut b = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        b.extend_from_slice(&13u32.to_be_bytes());
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0]); // 位深、颜色类型、压缩、滤波、隔行
        b.extend_from_slice(&[0, 0, 0, 0]); // CRC（解析不读）
        b
    }

    /// WebP 容器：`RIFF`、长度、`WEBP`，再跟若干块（四字符码 + 小端长度 + 负载）
    fn webp(chunks: &[(&[u8; 4], Vec<u8>)]) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        for (fourcc, payload) in chunks {
            body.extend_from_slice(fourcc.as_slice());
            body.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            body.extend_from_slice(payload);
            if payload.len() % 2 == 1 {
                body.push(0);
            }
        }
        let mut b = b"RIFF".to_vec();
        b.extend_from_slice(&(body.len() as u32).to_le_bytes());
        b.extend_from_slice(&body);
        b
    }

    fn vp8x(w: u32, h: u32) -> Vec<u8> {
        let mut p = vec![0, 0, 0, 0]; // 标志与保留位
        p.extend_from_slice(&(w - 1).to_le_bytes()[..3].to_vec());
        p.extend_from_slice(&(h - 1).to_le_bytes()[..3].to_vec());
        p
    }

    fn vp8l(w: u32, h: u32) -> Vec<u8> {
        let bits = (w - 1) | ((h - 1) << 14);
        let mut p = vec![0x2f];
        p.extend_from_slice(&bits.to_le_bytes());
        p
    }

    fn vp8(w: u32, h: u32) -> Vec<u8> {
        let mut p = vec![0, 0, 0]; // 帧标签（解析不读）
        p.extend_from_slice(&[0x9d, 0x01, 0x2a]);
        p.extend_from_slice(&((w as u16) & 0x3fff).to_le_bytes());
        p.extend_from_slice(&((h as u16) & 0x3fff).to_le_bytes());
        p.resize(20, 0);
        p
    }

    #[test]
    fn png_header_gives_kind_and_dims() {
        assert_eq!(image_dims(&png_header(1536, 1872)), Some(("png", 1536, 1872)));
        assert_eq!(image_dims(&png_header(1024, 768)), Some(("png", 1024, 768)));
    }

    #[test]
    fn webp_header_gives_kind_and_dims_for_vp8x_vp8l_and_vp8() {
        let x = webp(&[(&b"VP8X", vp8x(1536, 2288))]);
        assert_eq!(image_dims(&x), Some(("webp", 1536, 2288)));
        let l = webp(&[(&b"VP8L", vp8l(1536, 3536))]);
        assert_eq!(image_dims(&l), Some(("webp", 1536, 3536)));
        let v = webp(&[(&b"VP8 ", vp8(1536, 1872))]);
        assert_eq!(image_dims(&v), Some(("webp", 1536, 1872)));
    }

    #[test]
    fn unknown_or_truncated_bytes_have_no_dims() {
        assert_eq!(image_dims(b"not an image at all"), None);
        assert_eq!(image_dims(&[]), None);
        // 截断：PNG 不到 24 字节；WebP 的块头被切掉；块负载不够
        assert_eq!(image_dims(&png_header(1536, 1872)[..20]), None);
        assert_eq!(image_dims(&webp(&[(&b"VP8X", vp8x(1536, 2288))])[..20]), None);
        assert_eq!(image_dims(&webp(&[(&b"VP8X", vec![0, 0])])), None);
        // 签名对但不是 IHDR
        let mut not_ihdr = png_header(1536, 1872);
        not_ihdr[12..16].copy_from_slice(b"IDAT");
        assert_eq!(image_dims(&not_ihdr), None);
    }

    #[test]
    fn a_leading_alpha_or_profile_chunk_does_not_hide_the_size() {
        // 带透明通道的有损 WebP 是 `ALPH` 在前、`VP8 ` 在后，ALPH 的负载可以很大——
        // 尺寸不能只看文件开头那一小段
        let big_alpha = vec![0u8; 200_000];
        let v = webp(&[(&b"ALPH", big_alpha), (&b"VP8 ", vp8(1536, 1872))]);
        assert_eq!(image_dims(&v), Some(("webp", 1536, 1872)));
        // 奇数长度的块后面有一个填充字节
        let odd = webp(&[(&b"ICCP", vec![1, 2, 3]), (&b"VP8X", vp8x(1536, 2288))]);
        assert_eq!(image_dims(&odd), Some(("webp", 1536, 2288)));
    }

    #[test]
    fn rows_of_follows_the_version() {
        assert_eq!(rows_of(1), 9);
        assert_eq!(rows_of(2), 11);
        assert_eq!(rows_of(3), 17);
    }

    // ===== 清单与校验 =====

    /// `{"id":"x"<extra>}`：extra 以逗号开头
    fn manifest_json(extra: &str) -> String {
        format!("{{\"id\":\"x\"{extra}}}")
    }

    const IDLE: &str = r#"{"name":"idle","row":0,"frames":6,"fps":1,"loop":true}"#;
    const WORKING: &str = r#"{"name":"working","row":7,"frames":6,"fps":8,"loop":true}"#;

    /// `,` 加动画表；拼在 `"id":"x"` 后面
    fn table(entries: &[&str]) -> String {
        format!(r#","animations":[{}]"#, entries.join(","))
    }

    /// 解析并校验清单，返回拒绝原因
    fn reason(extra: &str) -> String {
        parse_manifest(&manifest_json(extra))
            .and_then(|m| check_manifest(&m))
            .expect_err("expected a rejection")
    }

    #[test]
    fn manifest_defaults_to_v1_and_spritesheet_webp() {
        let m = parse_manifest("{}").unwrap();
        assert_eq!(m.sprite_version, 1);
        assert_eq!(m.spritesheet_path, "spritesheet.webp");
        assert_eq!(m.id, None);
        assert_eq!(m.display_name, None);
        assert_eq!(m.animations, None);
    }

    #[test]
    fn manifest_keeps_versions_2_and_3_and_ignores_unknown_fields() {
        for v in [2u8, 3] {
            let m = parse_manifest(&format!(
                r#"{{"spriteVersionNumber":{v},"displayName":"  Beanie ","description":null,"cellWidth":192,"skins":{{}}}}"#
            ))
            .unwrap();
            assert_eq!(m.sprite_version, v);
            assert_eq!(m.display_name.as_deref(), Some("Beanie"));
        }
        // JSON 里的 2.0 与 2 是同一个数（Codex 的加载器也这么认）
        assert_eq!(parse_manifest(r#"{"spriteVersionNumber":2.0}"#).unwrap().sprite_version, 2);
    }

    #[test]
    fn bad_version_display_name_and_path_are_rejected() {
        let version = "spriteVersionNumber 只能是 1、2 或 3";
        assert_eq!(parse_manifest(r#"{"spriteVersionNumber":4}"#).unwrap_err(), version);
        assert_eq!(parse_manifest(r#"{"spriteVersionNumber":0}"#).unwrap_err(), version);
        assert_eq!(parse_manifest(r#"{"spriteVersionNumber":"2"}"#).unwrap_err(), version);
        assert_eq!(parse_manifest(r#"{"displayName":"  "}"#).unwrap_err(), "displayName 不合法");
        assert_eq!(parse_manifest(r#"{"displayName":5}"#).unwrap_err(), "displayName 不合法");
        assert_eq!(parse_manifest(r#"{"spritesheetPath":""}"#).unwrap_err(), "spritesheetPath 不合法");
        assert_eq!(parse_manifest(r#"{"spritesheetPath":"   "}"#).unwrap_err(), "spritesheetPath 不合法");
        assert_eq!(parse_manifest(r#"{"spritesheetPath":12}"#).unwrap_err(), "spritesheetPath 不合法");
        // 顶层不是对象：与解析不了同样处理
        assert_eq!(parse_manifest("[1, 2]").unwrap_err(), "pet.json 不是合法 JSON");
        assert_eq!(parse_manifest("not json{").unwrap_err(), "pet.json 不是合法 JSON");
    }

    #[test]
    fn animation_table_is_checked_against_the_grid() {
        let malformed = "animations 不合法";
        assert_eq!(reason(r#","animations":{"idle":1}"#), malformed);
        assert_eq!(reason(r#","animations":[1]"#), malformed);
        assert_eq!(reason(&table(&[r#"{"name":"x","row":0,"frames":2,"loop":true}"#])), malformed);
        assert_eq!(
            reason(&table(&[r#"{"name":"x","row":0,"frames":2,"fps":3,"frameMs":[1,1],"loop":true}"#])),
            malformed
        );
        assert_eq!(reason(&table(&[r#"{"name":"x","row":0,"frames":2,"fps":0,"loop":true}"#])), malformed);
        assert_eq!(reason(&table(&[r#"{"name":"x","row":0,"frames":2,"fps":-1,"loop":true}"#])), malformed);
        assert_eq!(reason(&table(&[r#"{"name":"x","row":0,"frames":2,"frameMs":[100],"loop":true}"#])), malformed);
        assert_eq!(reason(&table(&[r#"{"name":"x","row":0,"frames":2,"frameMs":[100,-1],"loop":true}"#])), malformed);
        assert_eq!(reason(&table(&[r#"{"name":"x","row":0,"frames":0,"fps":3,"loop":true}"#])), malformed);
        assert_eq!(
            reason(&table(&[r#"{"name":"x","row":9,"frames":1,"fps":1,"loop":true}"#, IDLE, WORKING])),
            "动画「x」的行号超出范围"
        );
        assert_eq!(
            reason(&table(&[r#"{"name":"x","row":0,"startCol":6,"frames":3,"fps":1,"loop":true}"#, IDLE, WORKING])),
            "动画「x」的帧数超出 8 列"
        );
        assert_eq!(reason(&table(&[WORKING])), "动画表缺 idle");
        assert_eq!(reason(&table(&[IDLE])), "动画表缺 working");

        let fine = |extra: &str| parse_manifest(&manifest_json(extra)).and_then(|m| check_manifest(&m));
        // startCol 5 加 3 帧正好用到第 8 列，合法
        assert!(fine(&table(&[IDLE, WORKING, r#"{"name":"x","row":0,"startCol":5,"frames":3,"fps":1,"loop":true}"#])).is_ok());
        // 版本 3 有 17 行：第 9 行合法；换成版本 1 就越界
        let look = r#"{"name":"look","row":9,"frames":8,"fps":1,"loop":true}"#;
        assert!(fine(&format!(r#","spriteVersionNumber":3{}"#, table(&[IDLE, WORKING, look]))).is_ok());
        assert_eq!(
            parse_manifest(&manifest_json(&table(&[IDLE, WORKING, look])))
                .and_then(|m| check_manifest(&m))
                .unwrap_err(),
            "动画「look」的行号超出范围"
        );
        // 仓库里原生形象的表（逐帧时长、微动标记）原样过
        let native = parse_manifest(include_str!("../../pets/lynn/pet.json")).unwrap();
        assert!(check_manifest(&native).is_ok());
        let blink = native.animations.as_ref().unwrap().iter().find(|a| a.name == "blink").unwrap();
        assert_eq!((blink.start_col, blink.frames, blink.micro), (Some(3), 1, Some(true)));
    }

    #[test]
    fn sheet_must_be_1536_wide_and_tall_enough_for_its_version() {
        let v1 = parse_manifest("{}").unwrap();
        assert_eq!(check_sheet(&v1, "png", 1024, 1872).unwrap_err(), "图片宽度应为 1536，实际是 1024");
        assert!(check_sheet(&v1, "png", 1536, 1872).is_ok());
        let v2 = parse_manifest(r#"{"spriteVersionNumber":2}"#).unwrap();
        assert_eq!(
            check_sheet(&v2, "webp", 1536, 1872).unwrap_err(),
            "图片高度与版本不符：V2 应为 2288，实际是 1872"
        );
        // 清单没写版本（即 V1），图却是 V3 的高度
        assert_eq!(
            check_sheet(&v1, "webp", 1536, 3536).unwrap_err(),
            "图片高度与版本不符：V1 应为 1872，实际是 3536"
        );
        let v3 = parse_manifest(r#"{"spriteVersionNumber":3}"#).unwrap();
        assert!(check_sheet(&v3, "webp", 1536, 3536).is_ok());
    }

    #[test]
    fn sheet_path_must_stay_inside_the_pack() {
        let tmp = tempfile::tempdir().unwrap();
        let pack = tmp.path().join("pack");
        std::fs::create_dir_all(pack.join("sub")).unwrap();
        let real = |p: &Path| std::fs::canonicalize(p).unwrap();
        // 包里已有的文件：规范化后仍以包目录开头
        assert_eq!(sheet_path(&pack, "sub"), Some(real(&pack.join("sub"))));
        // 包里还没有的文件：定位到它该在的地方，后面由「缺图片」那一条去拒
        assert_eq!(sheet_path(&pack, "sheet.png"), Some(real(&pack).join("sheet.png")));
        assert_eq!(sheet_path(&pack, "./sub/sheet.png"), Some(real(&pack.join("sub")).join("sheet.png")));
        // 字面上带着 `..` 但仍落在包里：按真实解析后的位置算
        assert_eq!(sheet_path(&pack, "sub/../sheet.png"), Some(real(&pack).join("sheet.png")));
        assert_eq!(sheet_path(&pack, "../x.png"), None);
        assert_eq!(sheet_path(&pack, "sub/../../x.png"), None);
        assert_eq!(sheet_path(&pack, "/etc/hosts"), None);
        assert_eq!(sheet_path(&pack, "   "), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_pointing_outside_the_pack_is_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let pack = tmp.path().join("pack");
        std::fs::create_dir_all(&pack).unwrap();
        let outside = tmp.path().join("outside.png");
        std::fs::write(&outside, png_header(1536, 1872)).unwrap();
        std::os::unix::fs::symlink(&outside, pack.join("link.png")).unwrap();
        assert_eq!(sheet_path(&pack, "link.png"), None);
        // 包里的目录经符号链接指到外面，同样不行
        std::os::unix::fs::symlink(tmp.path(), pack.join("escape")).unwrap();
        assert_eq!(sheet_path(&pack, "escape/outside.png"), None);
        // 指向包内文件的符号链接照常
        let inside = pack.join("real.png");
        std::fs::write(&inside, png_header(1536, 1872)).unwrap();
        std::os::unix::fs::symlink(&inside, pack.join("alias.png")).unwrap();
        assert_eq!(sheet_path(&pack, "alias.png"), Some(std::fs::canonicalize(&inside).unwrap()));
    }

    // ===== 扫描、合并与内置 =====

    /// PNG 头后面补一段零，让它像个文件
    fn png_bytes(w: u32, h: u32) -> Vec<u8> {
        let mut b = png_header(w, h);
        b.extend_from_slice(&[0u8; 64]);
        b
    }

    fn webp_bytes(version: u8) -> Vec<u8> {
        let (w, h) = (1536u32, (rows_of(version) as u32) * 208);
        webp(&[(&b"VP8X", vp8x(w, h))])
    }

    /// 造一个包：可选的 pet.json，可选的图片（文件名，字节）。返回包目录
    fn make_pack(root: &Path, name: &str, manifest: Option<&str>, sheet: Option<(&str, Vec<u8>)>) -> PathBuf {
        let pack = root.join(name);
        std::fs::create_dir_all(&pack).unwrap();
        if let Some(text) = manifest {
            std::fs::write(pack.join("pet.json"), text).unwrap();
        }
        if let Some((file, bytes)) = sheet {
            if let Some(parent) = Path::new(file).parent().filter(|p| !p.as_os_str().is_empty()) {
                std::fs::create_dir_all(pack.join(parent)).unwrap();
            }
            std::fs::write(pack.join(file), bytes).unwrap();
        }
        pack
    }

    #[test]
    fn scan_dir_reports_each_rejection_reason() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        make_pack(root, "no-manifest", None, Some(("spritesheet.png", png_bytes(1536, 1872))));
        make_pack(root, "bad-json", Some("{not json"), Some(("spritesheet.webp", webp_bytes(1))));
        make_pack(root, "no-image", Some(r#"{"id":"x"}"#), None);
        make_pack(
            root,
            "not-an-image",
            Some(r#"{"id":"x","spritesheetPath":"s.png"}"#),
            Some(("s.png", b"GIF89a and so on".to_vec())),
        );
        make_pack(
            root,
            "too-small",
            Some(r#"{"id":"x","spritesheetPath":"s.png"}"#),
            Some(("s.png", png_bytes(1024, 1872))),
        );
        make_pack(
            root,
            "wrong-height",
            Some(r#"{"id":"x","spriteVersionNumber":2,"spritesheetPath":"s.png"}"#),
            Some(("s.png", png_bytes(1536, 1872))),
        );
        let big = make_pack(
            root,
            "too-big",
            Some(r#"{"id":"x","spritesheetPath":"s.png"}"#),
            Some(("s.png", Vec::new())),
        );
        std::fs::File::options()
            .write(true)
            .open(big.join("s.png"))
            .unwrap()
            .set_len(16 * 1024 * 1024 + 1)
            .unwrap();
        make_pack(
            root,
            "outside",
            Some(r#"{"id":"x","spritesheetPath":"../outside.png"}"#),
            Some(("s.png", png_bytes(1536, 1872))),
        );
        std::fs::write(root.join("outside.png"), png_bytes(1536, 1872)).unwrap();
        make_pack(
            root,
            "bad-table",
            Some(r#"{"id":"x","spritesheetPath":"s.png","animations":[{"name":"idle","row":9,"frames":1,"fps":1,"loop":true},{"name":"working","row":7,"frames":6,"fps":8,"loop":true}]}"#),
            Some(("s.png", png_bytes(1536, 1872))),
        );
        make_pack(
            root,
            "bad-version",
            Some(r#"{"id":"x","spriteVersionNumber":7,"spritesheetPath":"s.png"}"#),
            Some(("s.png", png_bytes(1536, 1872))),
        );
        // 好的混在坏的中间
        make_pack(
            root,
            "good",
            Some(r#"{"id":"ignored","displayName":"Good","spriteVersionNumber":2,"spritesheetPath":"sheet.webp"}"#),
            Some(("sheet.webp", webp_bytes(2))),
        );
        make_pack(
            root,
            "in-subdir",
            Some(r#"{"spritesheetPath":"img/sheet.png"}"#),
            Some(("img/sheet.png", png_bytes(1536, 1872))),
        );
        // 清单没写 displayName 时用清单里的 id（Codex 也这么显示）
        make_pack(root, "id-only", Some(r#"{"id":"my-id"}"#), Some(("spritesheet.webp", webp_bytes(1))));

        let (pets, rejected) = scan_dir(root);
        let reasons: Vec<(String, String)> = rejected
            .iter()
            .map(|r| (r.name.clone(), r.reason.clone()))
            .collect();
        assert_eq!(
            reasons,
            vec![
                ("bad-json".to_string(), "pet.json 不是合法 JSON".to_string()),
                ("bad-table".to_string(), "动画「idle」的行号超出范围".to_string()),
                ("bad-version".to_string(), "spriteVersionNumber 只能是 1、2 或 3".to_string()),
                ("no-image".to_string(), "缺图片：spritesheet.webp".to_string()),
                ("no-manifest".to_string(), "缺 pet.json".to_string()),
                ("not-an-image".to_string(), "图片不是 PNG 或 WebP".to_string()),
                ("outside".to_string(), "spritesheetPath 不在形象目录内".to_string()),
                ("too-big".to_string(), "图片超过 16 MB".to_string()),
                ("too-small".to_string(), "图片宽度应为 1536，实际是 1024".to_string()),
                ("wrong-height".to_string(), "图片高度与版本不符：V2 应为 2288，实际是 1872".to_string()),
            ]
        );
        let ids: Vec<&str> = pets.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["good", "id-only", "in-subdir"]);
        // 显示名：清单的 displayName，没有就用清单的 id，再没有就用目录名（与 Codex 一致）
        assert_eq!(pets[0].display_name, "Good");
        assert_eq!(pets[1].display_name, "my-id");
        assert_eq!(pets[2].display_name, "in-subdir");
        assert_eq!(pets[0].sheet_type, "image/webp");
        assert_eq!(pets[1].sheet_type, "image/webp");
        assert!(pets.iter().all(|p| !p.builtin));
        let expected = std::fs::canonicalize(root.join("in-subdir/img/sheet.png")).unwrap();
        assert_eq!(pets[2].sheet, SheetSource::File(expected));
        assert_eq!(pets[2].sheet_type, "image/png");
    }

    #[test]
    fn an_empty_or_missing_directory_scans_clean() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(scan_dir(tmp.path()), (Vec::new(), Vec::new()));
        assert_eq!(scan_dir(&tmp.path().join("no-such-dir")), (Vec::new(), Vec::new()));
    }

    #[cfg(unix)]
    #[test]
    fn scan_dir_skips_files_and_dot_directories_and_follows_a_symlinked_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("pets");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("notes.txt"), "not a pack").unwrap();
        make_pack(root.join(".hidden").as_path(), "inner", Some(r#"{"id":"x"}"#), Some(("s.png", png_bytes(1536, 1872))));
        // 包在别的目录里，经符号链接收进来（Codex 也收）
        let elsewhere = tmp.path().join("elsewhere");
        make_pack(
            elsewhere.as_path(),
            "real",
            Some(r#"{"id":"x","displayName":"Real","spritesheetPath":"s.png"}"#),
            Some(("s.png", png_bytes(1536, 1872))),
        );
        std::os::unix::fs::symlink(elsewhere.join("real"), root.join("linked")).unwrap();
        // 指向文件的符号链接、断掉的符号链接：都不是包
        std::os::unix::fs::symlink(root.join("notes.txt"), root.join("to-file")).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("nowhere"), root.join("dangling")).unwrap();

        let (pets, rejected) = scan_dir(&root);
        assert_eq!(rejected, Vec::new());
        let ids: Vec<&str> = pets.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["linked"]);
        assert_eq!(pets[0].display_name, "Real");
    }

    fn embedded(id: &str) -> LoadedPet {
        LoadedPet {
            id: id.to_string(),
            display_name: format!("built-in {id}"),
            sheet: SheetSource::Embedded(&[]),
            sheet_type: "image/png",
            sprite_version: 1,
            animations: None,
            builtin: true,
        }
    }

    fn from_dir(id: &str, dir: &Path) -> LoadedPet {
        LoadedPet {
            id: id.to_string(),
            display_name: format!("user {id}"),
            sheet: SheetSource::File(dir.join(id)),
            sheet_type: "image/png",
            sprite_version: 1,
            animations: None,
            builtin: false,
        }
    }

    fn ids(pets: &[LoadedPet]) -> Vec<&str> {
        pets.iter().map(|p| p.id.as_str()).collect()
    }

    #[test]
    fn user_pack_replaces_the_builtin_with_the_same_id() {
        let tmp = tempfile::tempdir().unwrap();
        let mut replaced = Vec::new();
        let out = merge(
            vec![embedded("default"), embedded("lynn")],
            vec![from_dir("lynn", tmp.path())],
            &mut replaced,
        );
        assert_eq!(ids(&out), ["default", "lynn"]);
        assert_eq!(replaced, ["lynn"]);
        assert_eq!(out[1].display_name, "user lynn");
        assert!(matches!(out[1].sheet, SheetSource::File(_)));
        assert!(matches!(out[0].sheet, SheetSource::Embedded(_)));
    }

    #[test]
    fn an_invalid_user_pack_named_default_leaves_the_builtin_in_place() {
        let tmp = tempfile::tempdir().unwrap();
        // 少了图片的 default：被拒，于是不会去替换内置的那一只
        let (users, rejected) = scan_dir(&make_pack(tmp.path(), "default", Some(r#"{"id":"default"}"#), None).parent().unwrap().to_path_buf());
        assert!(users.is_empty());
        assert_eq!(rejected.len(), 1);
        assert_eq!(rejected[0].name, "default");
        let mut replaced = Vec::new();
        let out = merge(vec![embedded("default"), embedded("lynn")], users, &mut replaced);
        assert_eq!(ids(&out), ["default", "lynn"]);
        assert!(replaced.is_empty());
        assert_eq!(out[0].display_name, "built-in default");
        assert!(matches!(out[0].sheet, SheetSource::Embedded(_)));
    }

    #[test]
    fn builtins_come_first_in_their_own_order_then_the_rest_by_name() {
        let tmp = tempfile::tempdir().unwrap();
        let mut replaced = Vec::new();
        let out = merge(
            vec![embedded("default"), embedded("lynn")],
            vec![from_dir("zeta", tmp.path()), from_dir("alpha", tmp.path()), from_dir("lynn", tmp.path())],
            &mut replaced,
        );
        assert_eq!(ids(&out), ["default", "lynn", "alpha", "zeta"]);
        assert_eq!(out[1].display_name, "user lynn");
        assert_eq!(replaced, ["lynn"]);
    }

    #[test]
    fn builtin_packs_are_valid() {
        let (pets, rejected) = load_builtins();
        assert_eq!(rejected, Vec::new());
        assert_eq!(ids(&pets), ["default", "lynn"]);
        for (id, text, bytes) in [
            (
                "default",
                include_str!("../../pets/default/pet.json"),
                include_bytes!("../../pets/default/spritesheet.png").as_slice(),
            ),
            (
                "lynn",
                include_str!("../../pets/lynn/pet.json"),
                include_bytes!("../../pets/lynn/spritesheet.png").as_slice(),
            ),
        ] {
            let m = parse_manifest(text).unwrap();
            check_manifest(&m).unwrap();
            let (kind, w, h) = image_dims(bytes).unwrap();
            check_sheet(&m, kind, w, h).unwrap();
            assert_eq!(m.id.as_deref(), Some(id));
        }
        assert_eq!(pets[0].display_name, "像素猫");
        assert_eq!(pets[1].display_name, "lynn");
        assert!(pets.iter().all(|p| matches!(p.sheet, SheetSource::Embedded(_))));
    }

    #[test]
    fn the_payload_speaks_camel_case() {
        let (pets, _) = load_builtins();
        let payload = to_payload(
            pets,
            vec![Rejected {
                name: "a".to_string(),
                reason: "r".to_string(),
            }],
        );
        let v = serde_json::to_value(&payload).unwrap();
        let first = &v["pets"][0];
        for key in ["id", "displayName", "builtin", "sheetType", "spriteVersionNumber", "animations"] {
            assert!(first.get(key).is_some(), "pets[0] lacks {key}");
        }
        assert_eq!(first["id"], "default");
        assert_eq!(first["displayName"], "像素猫");
        assert_eq!(first["builtin"], true);
        assert_eq!(first["sheetType"], "image/png");
        assert_eq!(first["spriteVersionNumber"], 1);
        let anims = first["animations"].as_array().unwrap();
        assert_eq!(anims.len(), 8);
        // 写 fps 的条目不带 frameMs，反之亦然；startCol、micro 原样
        // fps 与 frameMs 在线上是小数（JSON 里 1.0 与 1 是同一个数）
        assert_eq!(
            anims[0],
            serde_json::json!({"name":"idle","row":0,"startCol":0,"frames":1,"fps":1.0,"loop":true})
        );
        assert_eq!(
            anims[6],
            serde_json::json!({"name":"failed","row":5,"startCol":0,"frames":1,"frameMs":[1200.0],"loop":false})
        );
        assert_eq!(anims[1]["micro"], true);
        assert_eq!(v["pets"][1]["id"], "lynn");
        assert_eq!(v["rejected"][0]["name"], "a");
        assert_eq!(v["rejected"][0]["reason"], "r");
    }

    #[test]
    fn sheet_bytes_serve_only_pets_that_are_listed() {
        let tmp = tempfile::tempdir().unwrap();
        let (builtins, _) = load_builtins();
        make_pack(
            tmp.path(),
            "mine",
            Some(r#"{"id":"x","spriteVersionNumber":2}"#),
            Some(("spritesheet.webp", webp_bytes(2))),
        );
        let (users, _) = scan_dir(tmp.path());
        let mut replaced = Vec::new();
        let pets = merge(builtins, users, &mut replaced);
        assert_eq!(sheet_bytes(&pets, "default").unwrap(), include_bytes!("../../pets/default/spritesheet.png"));
        assert_eq!(sheet_bytes(&pets, "mine").unwrap(), webp_bytes(2));
        assert!(sheet_bytes(&pets, "ghost").is_err());
    }

    #[test]
    fn rejection_log_changes_only_when_the_set_changes() {
        let mut log = ChangeLog::default();
        let r = |name: &str| Rejected {
            name: name.to_string(),
            reason: "原因".to_string(),
        };
        let first = log.take(&[r("a"), r("b")], &[]);
        assert_eq!(
            first,
            vec!["pets: 未采纳 a: 原因".to_string(), "pets: 未采纳 b: 原因".to_string()]
        );
        // 同一批不再写；换了内容（顺序不算）才再写
        assert_eq!(log.take(&[r("b"), r("a")], &[]), Vec::<String>::new());
        assert_eq!(
            log.take(&[r("a")], &["lynn".to_string()]),
            vec!["pets: 未采纳 a: 原因".to_string(), "pets: 内置形象 lynn 被 lynn 替换".to_string()]
        );
        assert_eq!(log.take(&[r("a")], &["lynn".to_string()]), Vec::<String>::new());
        // 全好了：不再写任何一行
        assert_eq!(log.take(&[], &[]), Vec::<String>::new());
    }
}
