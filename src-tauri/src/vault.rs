use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const VAULT_CONFIG_FILE: &str = "lumir-vault.json";
const LOCAL_AI_PREFS_FILE: &str = "lumir-ai-prefs.json";
const MAX_ROTATING_BACKUPS: usize = 12;
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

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
    let tmp_name = format!(
        "{}.{}.{}.{}.tmp",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("lumir"),
        std::process::id(),
        now_millis(),
        seq
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, bytes).map_err(|e| format!("写入临时文件失败: {}", e))?;
    if let Err(err) = fs::rename(&tmp_path, path) {
        // Windows: if destination exists, remove then rename as fallback
        if path.exists() {
            let _ = fs::remove_file(path);
            fs::rename(&tmp_path, path).map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("原子替换文件失败 ({}): {} / {}", path.display(), err, e)
            })?;
        } else {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("原子替换文件失败 ({}): {}", path.display(), err));
        }
    }
    Ok(())
}

pub fn sanitize_id(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if cleaned.is_empty() {
        return Err("无效的资源 ID".to_string());
    }
    Ok(cleaned)
}

fn sanitize_relative_md_path(rel: &str) -> Result<PathBuf, String> {
    let mut out = PathBuf::new();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(os_str) => out.push(os_str),
            Component::CurDir => {}
            _ => return Err(format!("非法的镜像路径: {}", rel)),
        }
    }
    if out.as_os_str().is_empty() {
        return Err("空的镜像路径".to_string());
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
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.starts_with("db-h") && s.ends_with(".json"))
                .unwrap_or(false)
        })
        .collect();
    files.sort();
    if files.len() > MAX_ROTATING_BACKUPS {
        let remove_count = files.len() - MAX_ROTATING_BACKUPS;
        for old in files.into_iter().take(remove_count) {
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
    for file in files {
        let rel = sanitize_relative_md_path(&file.relative_path)?;
        let full = notes_dir.join(&rel);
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
        if !desired.contains(&rel) {
            let _ = fs::remove_file(notes_dir.join(rel));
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
        let full = notes_dir.join(&rel);
        if full.exists() {
            let _ = fs::remove_file(&full);
            removed_any = true;
        }
    }

    for file in upserts {
        let rel = sanitize_relative_md_path(&file.relative_path)?;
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
        ensure_vault_layout(Path::new(dir))?;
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
    let target = match path.filter(|s| !s.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => require_vault_root(&app)?,
    };
    if !target.exists() {
        return Err(format!("目录不存在：{}", target.display()));
    }
    if !target.is_dir() {
        return Err(format!("目标路径不是有效目录：{}", target.display()));
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&target)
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
pub fn vault_load_db(app: AppHandle) -> Result<Option<serde_json::Value>, String> {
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
    // Prefer app_config_dir so API keys are never synced with the Vault folder;
    // fall back to legacy <vault>/.lumir/prefs.local.json for existing installations.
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
}

#[tauri::command]
pub fn vault_save_db(
    app: AppHandle,
    db_json: String,
    local_ai_json: Option<String>,
    mirror_files: Option<Vec<MarkdownMirrorFile>>,
) -> Result<(), String> {
    let root = require_vault_root(&app)?;
    let meta_dir = root.join(".lumir");
    let db_path = meta_dir.join("db.json");

    atomic_write(&db_path, db_json.as_bytes())?;
    rotate_backup(&meta_dir, db_json.as_bytes());

    if let Some(ai_json) = local_ai_json {
        let local_prefs_path = local_ai_prefs_path(&app)?;
        atomic_write(&local_prefs_path, ai_json.as_bytes())?;
        // Remove legacy vault-local credential file once safely stored in app_config_dir
        let legacy_prefs_path = meta_dir.join("prefs.local.json");
        if legacy_prefs_path.exists() {
            let _ = fs::remove_file(&legacy_prefs_path);
        }
    }

    if let Some(files) = mirror_files {
        sync_markdown_mirrors(&root, &files)?;
    }

    Ok(())
}

#[tauri::command]
pub fn vault_sync_markdown_mirrors(
    app: AppHandle,
    upserts: Vec<MarkdownMirrorFile>,
    removes: Vec<String>,
    full_sync: bool,
) -> Result<(), String> {
    let root = require_vault_root(&app)?;
    apply_markdown_mirror_delta(&root, &upserts, &removes, full_sync)
}

#[tauri::command]
pub fn vault_clear(app: AppHandle) -> Result<(), String> {
    let root = require_vault_root(&app)?;
    let meta_dir = root.join(".lumir");
    let db_path = meta_dir.join("db.json");
    if db_path.exists() {
        let _ = fs::remove_file(&db_path);
    }
    for sub in ["assets", "annotations", "pdf-text"] {
        let dir = meta_dir.join(sub);
        if dir.exists() {
            let _ = fs::remove_dir_all(&dir);
        }
        let _ = fs::create_dir_all(&dir);
    }
    let notes_dir = root.join("notes");
    if notes_dir.exists() {
        let _ = fs::remove_dir_all(&notes_dir);
    }
    let _ = fs::create_dir_all(&notes_dir);
    Ok(())
}

#[tauri::command]
pub fn vault_put_asset(
    app: AppHandle,
    id: String,
    kind: String,
    name: String,
    mime_type: String,
    created_at: u64,
    updated_at: u64,
    data_base64: String,
) -> Result<(), String> {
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
}

#[tauri::command]
pub fn vault_get_asset(app: AppHandle, id: String) -> Result<Option<AssetPayload>, String> {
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
}

#[tauri::command]
pub fn vault_delete_asset(app: AppHandle, id: String) -> Result<(), String> {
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
}

#[tauri::command]
pub fn vault_list_asset_ids(app: AppHandle) -> Result<Vec<String>, String> {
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
}

#[tauri::command]
pub fn vault_get_page_strokes(
    app: AppHandle,
    view_id: String,
    page: u32,
) -> Result<String, String> {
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
}

#[tauri::command]
pub fn vault_put_page_strokes(
    app: AppHandle,
    view_id: String,
    page: u32,
    strokes_json: String,
) -> Result<(), String> {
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
}

#[tauri::command]
pub fn vault_list_annotated_pages(app: AppHandle, view_id: String) -> Result<Vec<u32>, String> {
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
}

#[tauri::command]
pub fn vault_delete_view_annotations(app: AppHandle, view_id: String) -> Result<(), String> {
    let root = require_vault_root(&app)?;
    let safe_vid = sanitize_id(&view_id)?;
    let prefix = format!("{}__", safe_vid);
    let dir = root.join(".lumir").join("annotations");
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(&prefix) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn vault_get_pdf_text(app: AppHandle, asset_id: String) -> Result<Option<Vec<String>>, String> {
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
}

#[tauri::command]
pub fn vault_put_pdf_text(
    app: AppHandle,
    asset_id: String,
    pages: Vec<String>,
) -> Result<(), String> {
    let root = require_vault_root(&app)?;
    let safe_id = sanitize_id(&asset_id)?;
    let path = root
        .join(".lumir")
        .join("pdf-text")
        .join(format!("{}.json", safe_id));
    let bytes = serde_json::to_vec(&pages).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes)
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
}
