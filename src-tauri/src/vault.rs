use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const VAULT_CONFIG_FILE: &str = "lumir-vault.json";
const LOCAL_AI_PREFS_FILE: &str = "lumir-ai-prefs.json";
const MAX_ROTATING_BACKUPS: usize = 12;
const MAX_ASSET_ID_LEN: usize = 128;
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
static VAULT_IO_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn lock_vault_io() -> std::sync::MutexGuard<'static, ()> {
    VAULT_IO_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultBackupInfo {
    pub file_name: String,
    pub size_bytes: u64,
    pub modified_at: u64,
    /// "hourly" | "conflict" | "pre-pull" | "other"
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultLocalConfig {
    pub vault_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub vault_path: Option<String>,
    pub default_suggested_path: String,
    pub has_db_file: bool,
    pub backup_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownMirrorFile {
    /// Relative path inside `<vault>/notes/`, using forward slashes (e.g. "架构研究/卡片__crd_1.md")
    pub relative_path: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetMeta {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub mime_type: String,
    pub size: usize,
    pub sha256: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetPayload {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub mime_type: String,
    pub size: usize,
    pub created_at: u64,
    pub updated_at: u64,
    pub data_base64: String,
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败 ({}): {}", parent.display(), e))?;
    }
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let base_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("lumir");
    let tmp_name = format!("{}.{}.{}.{}.tmp", base_name, std::process::id(), now_millis(), seq);
    let tmp_path = path.with_file_name(tmp_name);

    {
        let mut file =
            fs::File::create(&tmp_path).map_err(|e| format!("创建临时文件失败: {}", e))?;
        file.write_all(bytes)
            .map_err(|e| format!("写入临时文件失败: {}", e))?;
        // 确保数据真正刷入持久介质后再做原子重命名，避免断电导致 0 字节损坏
        file.sync_all()
            .map_err(|e| format!("持久化同步临时文件失败: {}", e))?;
    }

    // 直接重命名（带指数退避重试，兼容 Windows 杀软 / 网盘同步短暂占用）
    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..4u32 {
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                if attempt < 3 {
                    thread::sleep(Duration::from_millis(12u64 << attempt));
                }
            }
        }
    }

    // Windows 兜底：若目标已存在，先将旧文件移到可回滚的备份名，再落位新文件，绝不出现“删旧后写新失败双丢”
    if path.exists() {
        let bak_name = format!("{}.{}.{}.{}.bak", base_name, std::process::id(), now_millis(), seq);
        let bak_path = path.with_file_name(bak_name);
        if let Err(bak_err) = fs::rename(path, &bak_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "原子替换文件失败 ({}): {} / 无法暂存旧文件: {}",
                path.display(),
                last_err.map(|e| e.to_string()).unwrap_or_default(),
                bak_err
            ));
        }
        match fs::rename(&tmp_path, path) {
            Ok(()) => {
                let _ = fs::remove_file(&bak_path);
                return Ok(());
            }
            Err(swap_err) => {
                // 失败立即无损回滚原文件
                let _ = fs::rename(&bak_path, path);
                let _ = fs::remove_file(&tmp_path);
                return Err(format!(
                    "原子替换文件失败 ({}): {}",
                    path.display(),
                    swap_err
                ));
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    Err(format!(
        "原子替换文件失败 ({}): {}",
        path.display(),
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

pub fn sanitize_id(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(MAX_ASSET_ID_LEN)
        .collect();
    if cleaned.is_empty() {
        return Err("无效的资源 ID".to_string());
    }
    Ok(cleaned)
}

pub fn is_unc_or_network_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.starts_with(r"\\") || trimmed.starts_with("//")
}

pub fn is_unsafe_vault_root(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    if raw.trim().is_empty() || is_unc_or_network_path(&raw) {
        return true;
    }
    // 禁止把文件系统根目录（如 C:\ 或 /）设为 Vault，防止误操作与清空扫描
    if path.parent().is_none() {
        return true;
    }
    // 拒绝含 `..` 跳转的路径或裸盘符相对路径（如 "C:"）
    let mut has_normal = false;
    let mut has_prefix = false;
    let mut has_root = false;
    for comp in path.components() {
        match comp {
            Component::ParentDir => return true,
            Component::Normal(_) => has_normal = true,
            Component::Prefix(_) => has_prefix = true,
            Component::RootDir => has_root = true,
            Component::CurDir => {}
        }
    }
    if !has_normal || (has_prefix && !has_root) {
        return true;
    }
    false
}

fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let raw = path.to_string_lossy();
        if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{}", stripped));
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path
}

fn paths_refer_to_same_dir(a: &Path, b: &Path) -> bool {
    let ca = fs::canonicalize(a).unwrap_or_else(|_| a.to_path_buf());
    let cb = fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf());
    #[cfg(target_os = "windows")]
    {
        let sa = strip_windows_verbatim_prefix(ca)
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_ascii_lowercase();
        let sb = strip_windows_verbatim_prefix(cb)
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_ascii_lowercase();
        sa == sb
    }
    #[cfg(not(target_os = "windows"))]
    {
        ca == cb
    }
}

fn is_safe_backup_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name.ends_with(".json")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
}

/// 判断 notes/ 下某个 .md 文件是否属于 Lumir 托管镜像（保护用户在 Obsidian / VS Code 中手动新建的独立 .md 文件不被误删）。
fn is_lumir_managed_md(path: &Path) -> bool {
    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
        if stem.contains("__") {
            return true;
        }
    }
    if let Ok(raw) = fs::read_to_string(path) {
        let head = raw.trim_start_matches('\u{feff}');
        if head.starts_with("---\nid:") || head.starts_with("---\r\nid:") {
            return true;
        }
    }
    false
}

fn has_symlink_component(base: &Path, rel: &Path) -> bool {
    let mut cur = base.to_path_buf();
    for comp in rel.components() {
        cur.push(comp);
        if let Ok(meta) = fs::symlink_metadata(&cur) {
            if meta.file_type().is_symlink() {
                return true;
            }
        }
    }
    false
}

fn sanitize_relative_md_path(rel: &str) -> Result<PathBuf, String> {
    if rel.contains('\0') {
        return Err("非法的镜像路径（包含空字节）".to_string());
    }
    let mut out = PathBuf::new();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(os_str) => {
                let s = os_str.to_string_lossy();
                if s.chars()
                    .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || c.is_control())
                {
                    return Err(format!("镜像路径包含非法字符: {}", rel));
                }
                out.push(os_str);
            }
            Component::CurDir => {}
            _ => return Err(format!("非法的镜像路径: {}", rel)),
        }
    }
    if out.as_os_str().is_empty() {
        return Err("空的镜像路径".to_string());
    }
    let is_md = out
        .extension()
        .and_then(|s| s.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md"))
        .unwrap_or(false);
    if !is_md {
        return Err(format!("镜像路径必须以 .md 结尾: {}", rel));
    }
    Ok(out)
}

fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {}", e))?;
    Ok(dir.join(VAULT_CONFIG_FILE))
}

fn local_ai_prefs_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {}", e))?;
    Ok(dir.join(LOCAL_AI_PREFS_FILE))
}

pub fn load_vault_config(app: &AppHandle) -> VaultLocalConfig {
    let Ok(path) = config_file_path(app) else {
        return VaultLocalConfig::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return VaultLocalConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_vault_config(app: &AppHandle, config: &VaultLocalConfig) -> Result<(), String> {
    let path = config_file_path(app)?;
    let bytes = serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes)
}

pub fn require_vault_root(app: &AppHandle) -> Result<PathBuf, String> {
    let cfg = load_vault_config(app);
    let Some(raw) = cfg.vault_path.filter(|s| !s.trim().is_empty()) else {
        return Err("尚未配置本地 Vault 目录".to_string());
    };
    let root = PathBuf::from(raw);
    ensure_vault_layout(&root)?;
    Ok(root)
}

pub fn ensure_vault_layout(root: &Path) -> Result<(), String> {
    let meta_dir = root.join(".lumir");
    for sub in ["backups", "assets", "annotations", "pdf-text"] {
        fs::create_dir_all(meta_dir.join(sub))
            .map_err(|e| format!("初始化 Vault 目录失败: {}", e))?;
    }
    fs::create_dir_all(root.join("notes"))
        .map_err(|e| format!("初始化 notes 镜像目录失败: {}", e))?;
    Ok(())
}

fn default_suggested_vault_path(app: &AppHandle) -> String {
    if let Ok(docs) = app.path().document_dir() {
        return docs.join("LumirVault").to_string_lossy().to_string();
    }
    if let Ok(data) = app.path().app_data_dir() {
        return data.join("LumirVault").to_string_lossy().to_string();
    }
    "LumirVault".to_string()
}

fn rotate_backup(meta_dir: &Path, db_bytes: &[u8]) {
    let backups_dir = meta_dir.join("backups");
    let _ = fs::create_dir_all(&backups_dir);
    // Hourly bucket prevents backup spam during frequent autosaves
    let hour_bucket = now_millis() / 3_600_000;
    let backup_path = backups_dir.join(format!("db-h{}.json", hour_bucket));
    if !backup_path.exists() {
        let _ = atomic_write(&backup_path, db_bytes);
    }

    let Ok(entries) = fs::read_dir(&backups_dir) else {
        return;
    };
    let mut files: Vec<(u64, PathBuf)> = entries
        .flatten()
        .map(|e| e.path())
        .filter_map(|p| {
            let name = p.file_name()?.to_str()?;
            let rest = name.strip_prefix("db-h")?.strip_suffix(".json")?;
            let bucket = rest.parse::<u64>().ok()?;
            Some((bucket, p))
        })
        .collect();
    files.sort_by_key(|(bucket, _)| *bucket);
    if files.len() > MAX_ROTATING_BACKUPS {
        let remove_count = files.len() - MAX_ROTATING_BACKUPS;
        for (_, old) in files.into_iter().take(remove_count) {
            let _ = fs::remove_file(old);
        }
    }
}

fn collect_md_files(dir: &Path, base: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if meta.file_type().is_symlink() {
                continue;
            }
        }
        if path.is_dir() {
            collect_md_files(&path, base, out);
        } else if path.extension().and_then(|s| s.to_str()) == Some("md") {
            if let Ok(rel) = path.strip_prefix(base) {
                out.push(rel.to_path_buf());
            }
        }
    }
}

fn prune_empty_dirs(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if meta.file_type().is_symlink() {
                continue;
            }
        }
        if path.is_dir() {
            prune_empty_dirs(&path);
            if fs::read_dir(&path)
                .map(|mut it| it.next().is_none())
                .unwrap_or(false)
            {
                let _ = fs::remove_dir(&path);
            }
        }
    }
}

fn sync_markdown_mirrors(root: &Path, files: &[MarkdownMirrorFile]) -> Result<(), String> {
    let notes_dir = root.join("notes");
    fs::create_dir_all(&notes_dir).map_err(|e| e.to_string())?;

    let mut desired: HashSet<PathBuf> = HashSet::with_capacity(files.len());
    #[cfg(target_os = "windows")]
    let mut desired_ci: HashSet<String> = HashSet::with_capacity(files.len());
    for file in files {
        let rel = sanitize_relative_md_path(&file.relative_path)?;
        if has_symlink_component(&notes_dir, &rel) {
            return Err(format!("拒绝写入符号链接路径: {}", file.relative_path));
        }
        let full = notes_dir.join(&rel);
        #[cfg(target_os = "windows")]
        desired_ci.insert(rel.to_string_lossy().to_ascii_lowercase());
        desired.insert(rel);

        let should_write = match fs::read_to_string(&full) {
            Ok(existing) => existing != file.content,
            Err(_) => true,
        };
        if should_write {
            atomic_write(&full, file.content.as_bytes())?;
        }
    }

    let mut existing_files = Vec::new();
    collect_md_files(&notes_dir, &notes_dir, &mut existing_files);
    for rel in existing_files {
        #[cfg(target_os = "windows")]
        let is_desired = desired_ci.contains(&rel.to_string_lossy().to_ascii_lowercase());
        #[cfg(not(target_os = "windows"))]
        let is_desired = desired.contains(&rel);
        if !is_desired {
            let full = notes_dir.join(&rel);
            // 只清理 Lumir 自己托管的镜像文件，绝不误删用户在 Obsidian / VS Code 中手动新建的独立 Markdown
            if is_lumir_managed_md(&full) {
                let _ = fs::remove_file(full);
            }
        }
    }
    prune_empty_dirs(&notes_dir);
    Ok(())
}

fn apply_markdown_mirror_delta(
    root: &Path,
    upserts: &[MarkdownMirrorFile],
    removes: &[String],
    full_sync: bool,
) -> Result<(), String> {
    if full_sync {
        return sync_markdown_mirrors(root, upserts);
    }

    let notes_dir = root.join("notes");
    fs::create_dir_all(&notes_dir).map_err(|e| e.to_string())?;

    let mut removed_any = false;
    for raw_rel in removes {
        let rel = sanitize_relative_md_path(raw_rel)?;
        if has_symlink_component(&notes_dir, &rel) {
            continue;
        }
        let full = notes_dir.join(&rel);
        if full.exists() && is_lumir_managed_md(&full) {
            let _ = fs::remove_file(&full);
            removed_any = true;
        }
    }

    for file in upserts {
        let rel = sanitize_relative_md_path(&file.relative_path)?;
        if has_symlink_component(&notes_dir, &rel) {
            return Err(format!("拒绝写入符号链接路径: {}", file.relative_path));
        }
        let full = notes_dir.join(&rel);
        let should_write = match fs::read_to_string(&full) {
            Ok(existing) => existing != file.content,
            Err(_) => true,
        };
        if should_write {
            atomic_write(&full, file.content.as_bytes())?;
        }
    }

    if removed_any {
        prune_empty_dirs(&notes_dir);
    }

    Ok(())
}

#[tauri::command]
pub fn vault_get_status(app: AppHandle) -> Result<VaultStatus, String> {
    let cfg = load_vault_config(&app);
    let default_suggested_path = default_suggested_vault_path(&app);
    let (has_db_file, backup_count) = if let Some(ref p) = cfg.vault_path {
        let root = PathBuf::from(p);
        let db_exists = root.join(".lumir").join("db.json").exists();
        let backups = fs::read_dir(root.join(".lumir").join("backups"))
            .map(|rd| rd.flatten().count())
            .unwrap_or(0);
        (db_exists, backups)
    } else {
        (false, 0)
    };

    Ok(VaultStatus {
        vault_path: cfg.vault_path,
        default_suggested_path,
        has_db_file,
        backup_count,
    })
}

#[tauri::command]
pub fn vault_set_path(app: AppHandle, path: Option<String>) -> Result<VaultStatus, String> {
    let normalized = path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(ref dir) = normalized {
        let candidate = Path::new(dir);
        if is_unsafe_vault_root(candidate) {
            return Err("不支持将磁盘根目录、网络共享路径或非法路径设为 Vault，请选择专用子文件夹".to_string());
        }
        if let Ok(home) = app.path().home_dir() {
            if paths_refer_to_same_dir(candidate, &home) {
                return Err("请不要直接将用户主目录设为 Vault，请新建一个子文件夹（如 LumirVault）".to_string());
            }
        }
        ensure_vault_layout(candidate)?;
    }

    save_vault_config(
        &app,
        &VaultLocalConfig {
            vault_path: normalized,
        },
    )?;

    vault_get_status(app)
}

#[tauri::command]
pub fn vault_open_in_explorer(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let vault_root = require_vault_root(&app)?;
    let canon_root = fs::canonicalize(&vault_root)
        .map_err(|e| format!("无法解析 Vault 目录: {}", e))?;

    let target = match path.filter(|s| !s.trim().is_empty()) {
        Some(raw) => {
            if is_unc_or_network_path(&raw) {
                return Err("安全限制：禁止直接打开网络共享路径".to_string());
            }
            let p = PathBuf::from(&raw);
            let canon_p = fs::canonicalize(&p)
                .map_err(|_| format!("目录不存在：{}", p.display()))?;
            if !canon_p.starts_with(&canon_root) {
                return Err("安全限制：仅允许打开当前 Vault 文件夹内的目录".to_string());
            }
            canon_p
        }
        None => canon_root,
    };

    if !target.is_dir() {
        return Err(format!("目标路径不是有效目录：{}", target.display()));
    }

    #[cfg(target_os = "windows")]
    {
        let explorer_target = strip_windows_verbatim_prefix(target);
        Command::new("explorer")
            .arg(&explorer_target)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开 Finder: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开文件管理器: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn vault_load_db(app: AppHandle) -> Result<Option<serde_json::Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let meta_dir = root.join(".lumir");
        let db_path = meta_dir.join("db.json");
        if !db_path.exists() {
            return Ok(None);
        }

        let raw = fs::read_to_string(&db_path).map_err(|e| format!("读取 db.json 失败: {}", e))?;
        let mut parsed: serde_json::Value =
            serde_json::from_str(&raw).map_err(|e| format!("解析 db.json 失败: {}", e))?;

        // Merge machine-local AI credentials back into prefs.ai
        let legacy_prefs_path = meta_dir.join("prefs.local.json");
        let local_ai_raw = local_ai_prefs_path(&app)
            .ok()
            .and_then(|p| fs::read_to_string(p).ok())
            .or_else(|| fs::read_to_string(&legacy_prefs_path).ok());

        if let Some(local_raw) = local_ai_raw {
            if let Ok(local_ai) = serde_json::from_str::<serde_json::Value>(&local_raw) {
                if let Some(obj) = parsed.as_object_mut() {
                    let prefs = obj
                        .entry("prefs")
                        .or_insert_with(|| serde_json::Value::Object(Default::default()));
                    if let Some(prefs_obj) = prefs.as_object_mut() {
                        prefs_obj.insert("ai".to_string(), local_ai);
                    }
                }
            }
        }

        Ok(Some(parsed))
    })
    .await
    .map_err(|e| format!("后台读取任务异常: {}", e))?
}

#[tauri::command]
pub async fn vault_save_db(
    app: AppHandle,
    db_json: String,
    local_ai_json: Option<String>,
    mirror_files: Option<Vec<MarkdownMirrorFile>>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let meta_dir = root.join(".lumir");
        let db_path = meta_dir.join("db.json");

        atomic_write(&db_path, db_json.as_bytes())?;
        rotate_backup(&meta_dir, db_json.as_bytes());

        if let Some(ai_json) = local_ai_json {
            let local_prefs_path = local_ai_prefs_path(&app)?;
            atomic_write(&local_prefs_path, ai_json.as_bytes())?;
            let legacy_prefs_path = meta_dir.join("prefs.local.json");
            if legacy_prefs_path.exists() {
                let _ = fs::remove_file(&legacy_prefs_path);
            }
        }

        if let Some(files) = mirror_files {
            sync_markdown_mirrors(&root, &files)?;
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("后台落盘任务异常: {}", e))?
}

#[tauri::command]
pub async fn vault_sync_markdown_mirrors(
    app: AppHandle,
    upserts: Vec<MarkdownMirrorFile>,
    removes: Vec<String>,
    full_sync: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        apply_markdown_mirror_delta(&root, &upserts, &removes, full_sync)
    })
    .await
    .map_err(|e| format!("后台镜像任务异常: {}", e))?
}

fn clear_vault_sidecars_in_root(root: &Path) -> Result<(), String> {
    let meta_dir = root.join(".lumir");
    for sub in ["assets", "annotations", "pdf-text"] {
        let dir = meta_dir.join(sub);
        if dir.exists() {
            let _ = fs::remove_dir_all(&dir);
        }
        fs::create_dir_all(&dir).map_err(|e| format!("重建 {} 目录失败: {}", sub, e))?;
    }
    Ok(())
}

/// 仅清空旁路资产/手写墨迹/PDF 文本索引，绝不删除主库 `db.json` 与 `notes/` 镜像。
#[tauri::command]
pub async fn vault_clear_sidecars(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        clear_vault_sidecars_in_root(&root)
    })
    .await
    .map_err(|e| format!("后台清空旁路资产异常: {}", e))?
}

#[tauri::command]
pub async fn vault_clear(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let meta_dir = root.join(".lumir");
        let db_path = meta_dir.join("db.json");
        if db_path.exists() {
            let _ = fs::remove_file(&db_path);
        }
        clear_vault_sidecars_in_root(&root)?;
        // 只清除 Lumir 托管的镜像文件，保护用户自行放在 notes/ 下的外部笔记
        let notes_dir = root.join("notes");
        if notes_dir.exists() {
            let mut existing = Vec::new();
            collect_md_files(&notes_dir, &notes_dir, &mut existing);
            for rel in existing {
                let full = notes_dir.join(rel);
                if is_lumir_managed_md(&full) {
                    let _ = fs::remove_file(full);
                }
            }
            prune_empty_dirs(&notes_dir);
        }
        let _ = fs::create_dir_all(&notes_dir);
        Ok(())
    })
    .await
    .map_err(|e| format!("后台清空任务异常: {}", e))?
}

#[tauri::command]
pub async fn vault_put_asset(
    app: AppHandle,
    id: String,
    kind: String,
    name: String,
    mime_type: String,
    created_at: u64,
    updated_at: u64,
    data_base64: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let safe_id = sanitize_id(&id)?;
        let bytes = BASE64
            .decode(data_base64.as_bytes())
            .map_err(|e| format!("解码资产数据失败: {}", e))?;
        let sha = sha256_hex(&bytes);
        let assets_dir = root.join(".lumir").join("assets");

        atomic_write(&assets_dir.join(format!("{}.bin", safe_id)), &bytes)?;

        let meta = AssetMeta {
            id: safe_id.clone(),
            kind,
            name,
            mime_type,
            size: bytes.len(),
            sha256: sha,
            created_at,
            updated_at,
        };
        let meta_bytes = serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?;
        atomic_write(&assets_dir.join(format!("{}.meta.json", safe_id)), &meta_bytes)?;
        Ok(())
    })
    .await
    .map_err(|e| format!("后台写入资产异常: {}", e))?
}

#[tauri::command]
pub async fn vault_get_asset(app: AppHandle, id: String) -> Result<Option<AssetPayload>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = require_vault_root(&app)?;
        let safe_id = sanitize_id(&id)?;
        let assets_dir = root.join(".lumir").join("assets");
        let bin_path = assets_dir.join(format!("{}.bin", safe_id));
        let meta_path = assets_dir.join(format!("{}.meta.json", safe_id));
        if !bin_path.exists() || !meta_path.exists() {
            return Ok(None);
        }
        let meta_raw = fs::read_to_string(&meta_path).map_err(|e| e.to_string())?;
        let meta: AssetMeta = serde_json::from_str(&meta_raw).map_err(|e| e.to_string())?;
        let bytes = fs::read(&bin_path).map_err(|e| e.to_string())?;
        Ok(Some(AssetPayload {
            id: meta.id,
            kind: meta.kind,
            name: meta.name,
            mime_type: meta.mime_type,
            size: bytes.len(),
            created_at: meta.created_at,
            updated_at: meta.updated_at,
            data_base64: BASE64.encode(bytes),
        }))
    })
    .await
    .map_err(|e| format!("后台读取资产异常: {}", e))?
}

#[tauri::command]
pub async fn vault_delete_asset(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let safe_id = sanitize_id(&id)?;
        let assets_dir = root.join(".lumir").join("assets");
        let _ = fs::remove_file(assets_dir.join(format!("{}.bin", safe_id)));
        let _ = fs::remove_file(assets_dir.join(format!("{}.meta.json", safe_id)));
        let _ = fs::remove_file(
            root.join(".lumir")
                .join("pdf-text")
                .join(format!("{}.json", safe_id)),
        );
        Ok(())
    })
    .await
    .map_err(|e| format!("后台删除资产异常: {}", e))?
}

#[tauri::command]
pub async fn vault_list_asset_ids(app: AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = require_vault_root(&app)?;
        let assets_dir = root.join(".lumir").join("assets");
        let mut ids = Vec::new();
        if let Ok(entries) = fs::read_dir(&assets_dir) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    if let Some(stem) = name.strip_suffix(".meta.json") {
                        ids.push(stem.to_string());
                    }
                }
            }
        }
        ids.sort();
        Ok(ids)
    })
    .await
    .map_err(|e| format!("后台列举资产异常: {}", e))?
}

#[tauri::command]
pub async fn vault_get_page_strokes(
    app: AppHandle,
    view_id: String,
    page: u32,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = require_vault_root(&app)?;
        let safe_vid = sanitize_id(&view_id)?;
        let path = root
            .join(".lumir")
            .join("annotations")
            .join(format!("{}__{}.json", safe_vid, page));
        if !path.exists() {
            return Ok("[]".to_string());
        }
        fs::read_to_string(&path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("读取页墨迹异常: {}", e))?
}

#[tauri::command]
pub async fn vault_put_page_strokes(
    app: AppHandle,
    view_id: String,
    page: u32,
    strokes_json: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let safe_vid = sanitize_id(&view_id)?;
        let path = root
            .join(".lumir")
            .join("annotations")
            .join(format!("{}__{}.json", safe_vid, page));
        if strokes_json.trim() == "[]" {
            if path.exists() {
                let _ = fs::remove_file(&path);
            }
            return Ok(());
        }
        atomic_write(&path, strokes_json.as_bytes())
    })
    .await
    .map_err(|e| format!("保存页墨迹异常: {}", e))?
}

#[tauri::command]
pub async fn vault_list_annotated_pages(app: AppHandle, view_id: String) -> Result<Vec<u32>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = require_vault_root(&app)?;
        let safe_vid = sanitize_id(&view_id)?;
        let prefix = format!("{}__", safe_vid);
        let dir = root.join(".lumir").join("annotations");
        let mut pages = Vec::new();
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    if let Some(rest) = name.strip_prefix(&prefix) {
                        if let Some(num_str) = rest.strip_suffix(".json") {
                            if let Ok(p) = num_str.parse::<u32>() {
                                pages.push(p);
                            }
                        }
                    }
                }
            }
        }
        pages.sort_unstable();
        Ok(pages)
    })
    .await
    .map_err(|e| format!("列举墨迹页码异常: {}", e))?
}

#[tauri::command]
pub async fn vault_delete_view_annotations(app: AppHandle, view_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let safe_vid = sanitize_id(&view_id)?;
        let prefix = format!("{}__", safe_vid);
        let dir = root.join(".lumir").join("annotations");
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    // 严格校验后缀为 `<u32>.json`，避免含 `__` 的视图 ID 跨视图误删
                    if let Some(rest) = name.strip_prefix(&prefix) {
                        if let Some(num_str) = rest.strip_suffix(".json") {
                            if num_str.parse::<u32>().is_ok() {
                                let _ = fs::remove_file(entry.path());
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("删除视图墨迹异常: {}", e))?
}

#[tauri::command]
pub async fn vault_get_pdf_text(app: AppHandle, asset_id: String) -> Result<Option<Vec<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = require_vault_root(&app)?;
        let safe_id = sanitize_id(&asset_id)?;
        let path = root
            .join(".lumir")
            .join("pdf-text")
            .join(format!("{}.json", safe_id));
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let pages: Vec<String> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        Ok(Some(pages))
    })
    .await
    .map_err(|e| format!("读取 PDF 文本索引异常: {}", e))?
}

#[tauri::command]
pub async fn vault_put_pdf_text(
    app: AppHandle,
    asset_id: String,
    pages: Vec<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault_io();
        let root = require_vault_root(&app)?;
        let safe_id = sanitize_id(&asset_id)?;
        let path = root
            .join(".lumir")
            .join("pdf-text")
            .join(format!("{}.json", safe_id));
        let bytes = serde_json::to_vec(&pages).map_err(|e| e.to_string())?;
        atomic_write(&path, &bytes)
    })
    .await
    .map_err(|e| format!("写入 PDF 文本索引异常: {}", e))?
}

pub fn list_backups_in_dir(backups_dir: &Path) -> Vec<VaultBackupInfo> {
    let mut items = Vec::new();
    let Ok(entries) = fs::read_dir(backups_dir) else {
        return items;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !is_safe_backup_filename(name) {
            continue;
        }
        let meta = match fs::metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let kind = if name.starts_with("db.conflict.") {
            "conflict"
        } else if name.starts_with("db.pre-pull.") {
            "pre-pull"
        } else if name.starts_with("db-h") {
            "hourly"
        } else {
            "other"
        }
        .to_string();
        items.push(VaultBackupInfo {
            file_name: name.to_string(),
            size_bytes: meta.len(),
            modified_at,
            kind,
        });
    }
    items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at).then_with(|| b.file_name.cmp(&a.file_name)));
    items
}

#[tauri::command]
pub async fn vault_list_backups(app: AppHandle) -> Result<Vec<VaultBackupInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = require_vault_root(&app)?;
        Ok(list_backups_in_dir(&root.join(".lumir").join("backups")))
    })
    .await
    .map_err(|e| format!("读取备份列表异常: {}", e))?
}

#[tauri::command]
pub async fn vault_read_backup(app: AppHandle, file_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !is_safe_backup_filename(&file_name) {
            return Err("非法的备份文件名".to_string());
        }
        let root = require_vault_root(&app)?;
        let path = root.join(".lumir").join("backups").join(&file_name);
        if !path.is_file() {
            return Err(format!("备份文件不存在：{}", file_name));
        }
        fs::read_to_string(&path).map_err(|e| format!("读取备份文件失败: {}", e))
    })
    .await
    .map_err(|e| format!("读取备份文件异常: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumir_vault_test_{}_{}_{}",
            label,
            std::process::id(),
            TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn sanitize_id_filters_unsafe_chars() {
        assert_eq!(sanitize_id("ast_123-abc").unwrap(), "ast_123-abc");
        assert_eq!(sanitize_id("../etc/passwd").unwrap(), "etcpasswd");
        assert!(sanitize_id("../../../").is_err());
    }

    #[test]
    fn sanitize_relative_md_path_rejects_traversal() {
        assert_eq!(
            sanitize_relative_md_path("架构/卡片__1.md").unwrap(),
            PathBuf::from("架构").join("卡片__1.md")
        );
        assert!(sanitize_relative_md_path("../secret.md").is_err());
        assert!(sanitize_relative_md_path("a/../../secret.md").is_err());
        assert!(sanitize_relative_md_path("").is_err());
    }

    #[test]
    fn atomic_write_and_markdown_mirror_sync_prunes_stale_files() {
        let root = temp_test_dir("mirror");
        ensure_vault_layout(&root).unwrap();

        let files_v1 = vec![
            MarkdownMirrorFile {
                relative_path: "主库A/笔记一__1.md".to_string(),
                content: "# 一\n".to_string(),
            },
            MarkdownMirrorFile {
                relative_path: "主库B/笔记二__2.md".to_string(),
                content: "# 二\n".to_string(),
            },
        ];
        sync_markdown_mirrors(&root, &files_v1).unwrap();
        assert!(root.join("notes").join("主库A").join("笔记一__1.md").exists());
        assert!(root.join("notes").join("主库B").join("笔记二__2.md").exists());

        // Second sync drops 主库B and updates 主库A
        let files_v2 = vec![MarkdownMirrorFile {
            relative_path: "主库A/笔记一__1.md".to_string(),
            content: "# 一（更新）\n".to_string(),
        }];
        sync_markdown_mirrors(&root, &files_v2).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("notes").join("主库A").join("笔记一__1.md")).unwrap(),
            "# 一（更新）\n"
        );
        assert!(!root.join("notes").join("主库B").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn incremental_markdown_mirror_delta_upserts_and_prunes_without_touching_others() {
        let root = temp_test_dir("mirror_delta");
        ensure_vault_layout(&root).unwrap();

        let initial = vec![
            MarkdownMirrorFile {
                relative_path: "主库A/一__1.md".to_string(),
                content: "# 一\n".to_string(),
            },
            MarkdownMirrorFile {
                relative_path: "主库B/二__2.md".to_string(),
                content: "# 二\n".to_string(),
            },
        ];
        apply_markdown_mirror_delta(&root, &initial, &[], true).unwrap();

        // Incremental update: modify 一__1.md, add 三__3.md, remove 二__2.md
        let upserts = vec![
            MarkdownMirrorFile {
                relative_path: "主库A/一__1.md".to_string(),
                content: "# 一（增量）\n".to_string(),
            },
            MarkdownMirrorFile {
                relative_path: "主库A/子夹/三__3.md".to_string(),
                content: "# 三\n".to_string(),
            },
        ];
        let removes = vec!["主库B/二__2.md".to_string()];
        apply_markdown_mirror_delta(&root, &upserts, &removes, false).unwrap();

        assert_eq!(
            fs::read_to_string(root.join("notes").join("主库A").join("一__1.md")).unwrap(),
            "# 一（增量）\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("notes").join("主库A").join("子夹").join("三__3.md")).unwrap(),
            "# 三\n"
        );
        assert!(!root.join("notes").join("主库B").exists());

        // Path traversal in removes must be rejected
        assert!(apply_markdown_mirror_delta(&root, &[], &["../evil.md".to_string()], false).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sync_preserves_external_user_markdown_files_in_notes() {
        let root = temp_test_dir("preserve_external");
        ensure_vault_layout(&root).unwrap();

        // User creates their own note in Obsidian/VS Code inside notes/
        let user_note = root.join("notes").join("MyObsidianNote.md");
        atomic_write(&user_note, b"# My Manual Note\nDo not delete me.\n").unwrap();

        let files = vec![MarkdownMirrorFile {
            relative_path: "主库A/卡片__abc123.md".to_string(),
            content: "---\nid: crd_1\n---\n\n# 卡片\n".to_string(),
        }];
        sync_markdown_mirrors(&root, &files).unwrap();

        assert!(user_note.exists(), "external user markdown file must never be deleted");
        assert!(root.join("notes").join("主库A").join("卡片__abc123.md").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unsafe_vault_roots_and_unc_paths_are_rejected() {
        assert!(is_unc_or_network_path(r"\\attacker\share"));
        assert!(is_unc_or_network_path("//server/vault"));
        assert!(is_unsafe_vault_root(Path::new("/")));
        assert!(is_unsafe_vault_root(Path::new(r"\\evil\share\vault")));
        assert!(is_unsafe_vault_root(Path::new("a/../b")));
        assert!(!is_unsafe_vault_root(Path::new("/tmp/LumirVault")));
    }

    #[test]
    fn list_backups_categorizes_and_sorts_backups() {
        let root = temp_test_dir("backups");
        ensure_vault_layout(&root).unwrap();
        let backups_dir = root.join(".lumir").join("backups");
        atomic_write(&backups_dir.join("db-h100.json"), b"{}").unwrap();
        atomic_write(&backups_dir.join("db.conflict.1700000000.json"), b"{\"a\":1}").unwrap();
        atomic_write(&backups_dir.join("ignore.txt"), b"x").unwrap();

        let list = list_backups_in_dir(&backups_dir);
        assert_eq!(list.len(), 2);
        assert!(list.iter().any(|b| b.kind == "hourly"));
        assert!(list.iter().any(|b| b.kind == "conflict"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitize_relative_md_path_rejects_non_md_ads_and_control_chars() {
        assert!(sanitize_relative_md_path("notes/evil.exe").is_err());
        assert!(sanitize_relative_md_path("notes/script.bat").is_err());
        assert!(sanitize_relative_md_path("notes/file:ads.md").is_err());
        assert!(sanitize_relative_md_path("notes/bad\0name.md").is_err());
        assert!(sanitize_relative_md_path("notes/bad*name.md").is_err());
        assert!(sanitize_relative_md_path("notes/valid.MD").is_ok());
    }

    #[test]
    fn clear_sidecars_preserves_db_and_notes() {
        let root = temp_test_dir("clear_sidecars");
        ensure_vault_layout(&root).unwrap();
        let db_file = root.join(".lumir").join("db.json");
        let note_file = root.join("notes").join("Test__1.md");
        let asset_file = root.join(".lumir").join("assets").join("a1.bin");
        let annot_file = root.join(".lumir").join("annotations").join("v1__0.json");
        atomic_write(&db_file, b"{\"ok\":true}").unwrap();
        atomic_write(&note_file, b"# Note").unwrap();
        atomic_write(&asset_file, b"bin").unwrap();
        atomic_write(&annot_file, b"[]").unwrap();

        clear_vault_sidecars_in_root(&root).unwrap();

        assert!(db_file.exists(), "db.json must be preserved");
        assert!(note_file.exists(), "notes/*.md must be preserved");
        assert!(!asset_file.exists(), "assets must be cleared");
        assert!(!annot_file.exists(), "annotations must be cleared");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rotate_backup_sorts_hour_buckets_numerically() {
        let root = temp_test_dir("rotate_numeric");
        ensure_vault_layout(&root).unwrap();
        let meta_dir = root.join(".lumir");
        let backups_dir = meta_dir.join("backups");
        // Seed 13 buckets spanning 2-digit and 3-digit numbers (90..102)
        for h in 90..=102u64 {
            atomic_write(&backups_dir.join(format!("db-h{}.json", h)), b"{}").unwrap();
        }
        rotate_backup(&meta_dir, b"{}");
        // Oldest buckets (90, 91) must be pruned, NOT 100/101/102
        assert!(!backups_dir.join("db-h90.json").exists());
        assert!(backups_dir.join("db-h100.json").exists());
        assert!(backups_dir.join("db-h102.json").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sync_markdown_mirrors_handles_case_only_rename_safely() {
        let root = temp_test_dir("case_rename");
        ensure_vault_layout(&root).unwrap();
        let v1 = vec![MarkdownMirrorFile {
            relative_path: "Main/API__1.md".to_string(),
            content: "# API\n".to_string(),
        }];
        sync_markdown_mirrors(&root, &v1).unwrap();
        let v2 = vec![MarkdownMirrorFile {
            relative_path: "Main/api__1.md".to_string(),
            content: "# api\n".to_string(),
        }];
        sync_markdown_mirrors(&root, &v2).unwrap();
        assert!(root.join("notes").join("Main").join("api__1.md").exists());
        assert_eq!(
            fs::read_to_string(root.join("notes").join("Main").join("api__1.md")).unwrap(),
            "# api\n"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unsafe_vault_root_rejects_bare_drive_and_dots() {
        assert!(is_unsafe_vault_root(Path::new(".")));
        assert!(is_unsafe_vault_root(Path::new("")));
        #[cfg(target_os = "windows")]
        {
            assert!(is_unsafe_vault_root(Path::new("C:")));
            assert!(is_unsafe_vault_root(Path::new(r"C:\")));
            assert_eq!(
                strip_windows_verbatim_prefix(PathBuf::from(r"\\?\D:\Vault")),
                PathBuf::from(r"D:\Vault")
            );
        }
    }
}
