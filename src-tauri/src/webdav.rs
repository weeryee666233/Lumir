use crate::vault::{atomic_write, now_millis, require_vault_root, sha256_hex, AssetMeta};
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const WEBDAV_CONFIG_FILE: &str = "lumir-webdav.json";
static SYNC_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

struct SyncLockGuard;
impl SyncLockGuard {
    fn try_acquire() -> Result<Self, String> {
        if SYNC_IN_PROGRESS
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("当前已有 WebDAV 同步任务正在进行，请稍候".to_string());
        }
        Ok(Self)
    }
}
impl Drop for SyncLockGuard {
    fn drop(&mut self) {
        SYNC_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub password: String,
    pub remote_dir: String,
    pub auto_sync_minutes: u32,
}

impl Default for WebDavConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            username: String::new(),
            password: String::new(),
            remote_dir: "LumirVault".to_string(),
            auto_sync_minutes: 5,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SyncManifest {
    updated_at: u64,
    db_sha256: Option<String>,
    assets: BTreeMap<String, String>,
    annotations: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LocalSyncState {
    last_synced_at: u64,
    last_synced_db_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavSyncResult {
    /// "pushed" | "pulled" | "up_to_date" | "conflict"
    pub status: String,
    pub message: String,
    pub pulled_db: bool,
    pub uploaded_files: usize,
    pub downloaded_files: usize,
    pub conflict_backup_path: Option<String>,
    pub synced_at: u64,
}

fn webdav_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(WEBDAV_CONFIG_FILE))
}

fn load_webdav_config(app: &AppHandle) -> WebDavConfig {
    let Ok(path) = webdav_config_path(app) else {
        return WebDavConfig::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return WebDavConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(20))
        // 支持最高 120MB PDF 上传/下载，避免 45 秒硬超时中断同步
        .timeout(Duration::from_secs(300))
        .user_agent("LumirDesktop/1.0")
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))
}

fn validate_webdav_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请先填写 WebDAV 服务器地址".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("WebDAV 地址包含非法控制字符".to_string());
    }
    if let Some((_, rest)) = trimmed.split_once("://") {
        if rest.starts_with('/') || rest.starts_with('\\') {
            return Err("WebDAV 地址缺少有效主机名".to_string());
        }
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "WebDAV 地址格式无效，请检查是否以 https:// 或 http:// 开头".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("WebDAV 地址必须以 https:// 或 http:// 开头".to_string()),
    }
    let Some(raw_host) = parsed.host_str() else {
        return Err("WebDAV 地址缺少有效主机名".to_string());
    };
    let host = raw_host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty() {
        return Err("WebDAV 地址缺少有效主机名".to_string());
    }
    // 阻断云厂商元数据服务与 link-local 地址（SSRF 防护，包含 IPv4/IPv6 与映射地址）
    if host == "metadata.google.internal"
        || host == "metadata.goog"
        || host == "instance-data"
        || host == "169.254.169.254"
        || host == "169.254.170.2"
        || host == "fd00:ec2::254"
    {
        return Err("安全限制：禁止连接到云元数据地址".to_string());
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        let blocked = match ip {
            std::net::IpAddr::V4(v4) => v4.is_link_local(),
            std::net::IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    mapped.is_link_local()
                } else {
                    // AWS IPv6 IMDS fd00:ec2::254 or fe80::/10 link-local
                    let segs = v6.segments();
                    (segs[0] & 0xffc0) == 0xfe80
                        || (segs[0] == 0xfd00 && segs[1] == 0x0ec2 && segs[7] == 0x0254)
                }
            }
        };
        if blocked {
            return Err("安全限制：禁止连接到云元数据或链路本地地址".to_string());
        }
    }
    Ok(())
}

fn parse_remote_dir_segments(raw: &str) -> Result<Vec<String>, String> {
    let effective = if raw.trim().is_empty() { "LumirVault" } else { raw.trim() };
    let mut segs = Vec::new();
    for seg in effective.split('/').filter(|s| !s.is_empty()) {
        if seg == "." || seg == ".." || seg.contains('\\') || seg.contains('\0') {
            return Err(format!("非法的远端目录路径: {}", raw));
        }
        segs.push(seg.to_string());
    }
    if segs.is_empty() {
        segs.push("LumirVault".to_string());
    }
    Ok(segs)
}

fn encode_url_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for byte in seg.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn join_webdav_url(base: &str, segments: &[&str]) -> String {
    let mut url = base.trim().trim_end_matches('/').to_string();
    for seg in segments {
        for piece in seg.trim().trim_matches('/').split('/').filter(|p| !p.is_empty()) {
            url.push('/');
            url.push_str(&encode_url_segment(piece));
        }
    }
    url
}

async fn ensure_remote_collection(
    client: &Client,
    cfg: &WebDavConfig,
    segments: &[&str],
) -> Result<(), String> {
    let mkcol = Method::from_bytes(b"MKCOL").map_err(|e| e.to_string())?;
    let mut current: Vec<&str> = Vec::new();
    for seg in segments {
        let cleaned = seg.trim().trim_matches('/');
        if cleaned.is_empty() {
            continue;
        }
        current.push(cleaned);
        let url = join_webdav_url(&cfg.url, &current);
        let resp = client
            .request(mkcol.clone(), &url)
            .basic_auth(&cfg.username, Some(&cfg.password))
            .send()
            .await
            .map_err(|e| format!("创建远端目录失败 ({}): {}", url, e))?;
        let status = resp.status();
        // 201 Created, 405 Method Not Allowed (already exists), 301/302/409 (exists on some servers)
        if !(status.is_success()
            || status == StatusCode::METHOD_NOT_ALLOWED
            || status == StatusCode::MOVED_PERMANENTLY
            || status == StatusCode::FOUND
            || status == StatusCode::CONFLICT)
        {
            return Err(format!("远端目录创建失败 ({}): HTTP {}", url, status));
        }
    }
    Ok(())
}

async fn webdav_get_bytes(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
) -> Result<Option<Vec<u8>>, String> {
    let resp = client
        .get(url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .map_err(|e| format!("拉取远端文件失败 ({}): {}", url, e))?;
    if resp.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!("拉取远端文件失败 ({}): HTTP {}", url, resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    Ok(Some(bytes.to_vec()))
}

async fn webdav_put_bytes(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
    bytes: Vec<u8>,
    content_type: &str,
) -> Result<(), String> {
    let resp = client
        .put(url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", content_type)
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("上传文件失败 ({}): {}", url, e))?;
    if !resp.status().is_success() {
        return Err(format!("上传文件失败 ({}): HTTP {}", url, resp.status()));
    }
    Ok(())
}

/// Validate that a filename from a remote sync manifest is a safe single-segment
/// ASCII filename (no path traversal, no separators, no hidden dot-prefix).
fn is_safe_flat_filename(name: &str) -> bool {
    if name.is_empty() || name.len() > 160 || name.starts_with('.') {
        return false;
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return false;
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return false;
    }
    let mut comps = Path::new(name).components();
    matches!((comps.next(), comps.next()), (Some(Component::Normal(_)), None))
}

#[derive(Debug, PartialEq, Eq)]
struct FileSyncPlan {
    to_upload: Vec<String>,
    to_download: Vec<String>,
}

/// Compute upload/download lists for sidecar files (assets / annotations).
/// - Files existing only locally are uploaded.
/// - Safe files existing only remotely are downloaded.
/// - Files existing on both sides with different hashes follow `prefer_remote`
///   (`true` when the remote db.json was pulled so stale local edits do not
///   overwrite newer remote annotations/assets).
fn plan_file_sync(
    local: &BTreeMap<String, String>,
    remote: &BTreeMap<String, String>,
    prefer_remote: bool,
) -> FileSyncPlan {
    let mut to_upload = Vec::new();
    let mut to_download = Vec::new();

    for (name, local_hash) in local {
        if !is_safe_flat_filename(name) {
            continue;
        }
        match remote.get(name) {
            None => to_upload.push(name.clone()),
            Some(remote_hash) if remote_hash != local_hash => {
                if prefer_remote {
                    to_download.push(name.clone());
                } else {
                    to_upload.push(name.clone());
                }
            }
            Some(_) => {}
        }
    }

    for name in remote.keys() {
        if !is_safe_flat_filename(name) {
            continue;
        }
        if !local.contains_key(name) {
            to_download.push(name.clone());
        }
    }

    FileSyncPlan {
        to_upload,
        to_download,
    }
}

fn scan_dir_hashes(dir: &Path) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return map;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                // 对 PDF/图片 .bin 大文件优先复用同目录 .meta.json 中已缓存的 sha256，避免每 5 分钟全量重读数百 MB 磁盘
                if let Some(stem) = name.strip_suffix(".bin") {
                    let meta_path = dir.join(format!("{}.meta.json", stem));
                    if let Ok(meta_raw) = fs::read_to_string(&meta_path) {
                        if let Ok(meta) = serde_json::from_str::<AssetMeta>(&meta_raw) {
                            if let Ok(fs_meta) = fs::metadata(&path) {
                                if fs_meta.len() as usize == meta.size && !meta.sha256.is_empty() {
                                    map.insert(name.to_string(), meta.sha256);
                                    continue;
                                }
                            }
                        }
                    }
                }
                if let Ok(bytes) = fs::read(&path) {
                    map.insert(name.to_string(), sha256_hex(&bytes));
                }
            }
        }
    }
    map
}

fn load_local_sync_state(meta_dir: &Path) -> LocalSyncState {
    let path = meta_dir.join("sync-state.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return LocalSyncState::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_local_sync_state(meta_dir: &Path, state: &LocalSyncState) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
    atomic_write(&meta_dir.join("sync-state.json"), &bytes)
}

#[tauri::command]
pub fn webdav_get_config(app: AppHandle) -> WebDavConfig {
    load_webdav_config(&app)
}

#[tauri::command]
pub fn webdav_set_config(app: AppHandle, config: WebDavConfig) -> Result<WebDavConfig, String> {
    let path = webdav_config_path(&app)?;
    let bytes = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes)?;
    Ok(config)
}

#[tauri::command]
pub async fn webdav_test_connection(config: WebDavConfig) -> Result<String, String> {
    validate_webdav_url(&config.url)?;
    let remote_segs = parse_remote_dir_segments(&config.remote_dir)?;
    let client = build_client()?;
    let propfind = Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?;
    let base_url = join_webdav_url(&config.url, &[]);
    let resp = client
        .request(propfind, &base_url)
        .basic_auth(&config.username, Some(&config.password))
        .header("Depth", "0")
        .send()
        .await
        .map_err(|e| format!("无法连接 WebDAV 服务器：{}", e))?;

    let status = resp.status();
    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err("认证失败：请检查用户名或应用专用密码（如坚果云需使用应用密码）".to_string());
    }
    if !(status.is_success() || status.as_u16() == 207) {
        return Err(format!("服务器返回异常状态：HTTP {}", status));
    }

    let mut assets_segs: Vec<&str> = remote_segs.iter().map(|s| s.as_str()).collect();
    assets_segs.extend([".lumir", "assets"]);
    ensure_remote_collection(&client, &config, &assets_segs).await?;
    let mut annots_segs: Vec<&str> = remote_segs.iter().map(|s| s.as_str()).collect();
    annots_segs.extend([".lumir", "annotations"]);
    ensure_remote_collection(&client, &config, &annots_segs).await?;

    Ok(format!("连接成功，已就绪远端目录 /{}", remote_segs.join("/")))
}

#[tauri::command]
pub async fn webdav_sync_now(
    app: AppHandle,
    resolution: Option<String>,
) -> Result<WebDavSyncResult, String> {
    let _sync_guard = SyncLockGuard::try_acquire()?;
    let cfg = load_webdav_config(&app);
    if !cfg.enabled || cfg.url.trim().is_empty() {
        return Err("WebDAV 同步尚未启用或服务器地址为空".to_string());
    }
    validate_webdav_url(&cfg.url)?;
    let remote_segs = parse_remote_dir_segments(&cfg.remote_dir)?;
    let remote_dir = remote_segs.join("/");

    let root = require_vault_root(&app)?;
    let meta_dir = root.join(".lumir");
    let db_path = meta_dir.join("db.json");

    let client = build_client()?;
    let mut assets_segs: Vec<&str> = remote_segs.iter().map(|s| s.as_str()).collect();
    assets_segs.extend([".lumir", "assets"]);
    ensure_remote_collection(&client, &cfg, &assets_segs).await?;
    let mut annots_segs: Vec<&str> = remote_segs.iter().map(|s| s.as_str()).collect();
    annots_segs.extend([".lumir", "annotations"]);
    ensure_remote_collection(&client, &cfg, &annots_segs).await?;

    let manifest_url = join_webdav_url(&cfg.url, &[&remote_dir, ".lumir", "sync-manifest.json"]);
    let remote_db_url = join_webdav_url(&cfg.url, &[&remote_dir, ".lumir", "db.json"]);

    let remote_manifest: Option<SyncManifest> = match webdav_get_bytes(&client, &cfg, &manifest_url).await? {
        Some(bytes) => serde_json::from_slice(&bytes).ok(),
        None => None,
    };

    let (local_db_bytes, local_state, local_assets, local_annots) = {
        let db_p = db_path.clone();
        let meta_d = meta_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let db_bytes = fs::read(&db_p).ok();
            let state = load_local_sync_state(&meta_d);
            let assets = scan_dir_hashes(&meta_d.join("assets"));
            let annots = scan_dir_hashes(&meta_d.join("annotations"));
            (db_bytes, state, assets, annots)
        })
        .await
        .map_err(|e| format!("扫描本地同步状态异常: {}", e))?
    };

    let local_db_sha = local_db_bytes.as_deref().map(sha256_hex);
    let remote_db_sha = remote_manifest.as_ref().and_then(|m| m.db_sha256.clone());

    let local_changed = local_db_sha != local_state.last_synced_db_sha256;
    let remote_changed = remote_db_sha.is_some() && remote_db_sha != local_state.last_synced_db_sha256;
    let force_mode = match resolution.as_deref() {
        None | Some("") => None,
        Some("force_pull") => Some("force_pull"),
        Some("force_push") => Some("force_push"),
        Some(other) => return Err(format!("不支持的同步冲突处理策略: {}", other)),
    };

    let mut uploaded_files = 0usize;
    let mut downloaded_files = 0usize;
    let mut pulled_db = false;
    let mut pending_push_db: Option<Vec<u8>> = None;
    let mut status = "up_to_date".to_string();
    let mut message = "本地与云端已保持一致".to_string();
    let mut conflict_backup_path: Option<String> = None;

    // 1. 决定主库 db.json 的同步方向（拉取时先校验 SHA-256 与合法 JSON，并留存 pre-pull 本地备份；推送先暂存等附件传完再落云端）
    let should_pull = force_mode == Some("force_pull")
        || (force_mode != Some("force_push")
            && local_db_sha != remote_db_sha
            && remote_db_sha.is_some()
            && (!local_changed || local_db_sha.is_none()));
    let should_push = force_mode == Some("force_push")
        || (local_db_sha != remote_db_sha && local_db_sha.is_some() && !remote_changed);

    if local_db_sha == remote_db_sha && force_mode.is_none() {
        // Equal
    } else if should_pull {
        if let Some(bytes) = webdav_get_bytes(&client, &cfg, &remote_db_url).await? {
            if let Some(ref expected_sha) = remote_db_sha {
                let actual_sha = sha256_hex(&bytes);
                if &actual_sha != expected_sha {
                    return Err("云端 db.json 完整性校验失败（SHA-256 不一致），已中止拉取以保护本地数据".to_string());
                }
            }
            if serde_json::from_slice::<serde_json::Value>(&bytes).is_err() {
                return Err("云端 db.json 格式损坏，已中止拉取以保护本地数据".to_string());
            }
            if let Some(ref old_local) = local_db_bytes {
                let pre_pull = meta_dir
                    .join("backups")
                    .join(format!("db.pre-pull.{}.json", now_millis()));
                let _ = atomic_write(&pre_pull, old_local);
            }
            atomic_write(&db_path, &bytes)?;
            pulled_db = true;
            downloaded_files += 1;
            status = "pulled".to_string();
            message = if force_mode == Some("force_pull") {
                "已采用云端版本覆盖本地（原本地快照已保存在 .lumir/backups/）".to_string()
            } else {
                "已从 WebDAV 拉取最新知识库".to_string()
            };
        } else if force_mode == Some("force_pull") {
            return Err("云端尚未找到 db.json，无法采用云端版本覆盖本地".to_string());
        }
    } else if should_push {
        if let Some(bytes) = local_db_bytes {
            pending_push_db = Some(bytes);
            status = "pushed".to_string();
            message = if force_mode == Some("force_push") {
                "已强制以本机版本覆盖云端".to_string()
            } else {
                "已将本地更改推送到 WebDAV".to_string()
            };
        }
    } else {
        // 双方同时修改 -> 冲突！安全保留本机，同时把云端快照存入 .lumir/backups/ 供用户一键解决
        let ts = now_millis();
        if let Some(remote_bytes) = webdav_get_bytes(&client, &cfg, &remote_db_url).await? {
            let backup_file = meta_dir
                .join("backups")
                .join(format!("db.conflict.{}.json", ts));
            atomic_write(&backup_file, &remote_bytes)?;
            conflict_backup_path = Some(backup_file.to_string_lossy().to_string());
        }
        return Ok(WebDavSyncResult {
            status: "conflict".to_string(),
            message: "检测到多端同时修改冲突：已保留本机版本，远端快照已另存至 .lumir/backups/，可在下方选择「保留本机强推」或「采用云端版本」".to_string(),
            pulled_db: false,
            uploaded_files: 0,
            downloaded_files: 0,
            conflict_backup_path,
            synced_at: ts,
        });
    }

    // 2. 先增量同步附件与手写墨迹（确保 sidecar 就绪后再提交 db.json 与 manifest）
    let remote_assets: BTreeMap<String, String> = remote_manifest
        .as_ref()
        .map(|m| {
            m.assets
                .iter()
                .filter(|(k, _)| is_safe_flat_filename(k))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect()
        })
        .unwrap_or_default();
    let remote_annots: BTreeMap<String, String> = remote_manifest
        .as_ref()
        .map(|m| {
            m.annotations
                .iter()
                .filter(|(k, _)| is_safe_flat_filename(k))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect()
        })
        .unwrap_or_default();

    let asset_plan = plan_file_sync(&local_assets, &remote_assets, pulled_db);
    let mut merged_assets = remote_assets.clone();
    for name in &asset_plan.to_upload {
        if let Some(hash) = local_assets.get(name) {
            let bytes = match fs::read(meta_dir.join("assets").join(name)) {
                Ok(b) => b,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.to_string()),
            };
            let url = join_webdav_url(&cfg.url, &[&remote_dir, ".lumir", "assets", name]);
            webdav_put_bytes(&client, &cfg, &url, bytes, "application/octet-stream").await?;
            merged_assets.insert(name.clone(), hash.clone());
            uploaded_files += 1;
        }
    }
    for name in &asset_plan.to_download {
        if let Some(hash) = remote_assets.get(name) {
            let url = join_webdav_url(&cfg.url, &[&remote_dir, ".lumir", "assets", name]);
            if let Some(bytes) = webdav_get_bytes(&client, &cfg, &url).await? {
                if sha256_hex(&bytes) != *hash {
                    return Err(format!("远端附件 {} 校验失败，已中止同步", name));
                }
                atomic_write(&meta_dir.join("assets").join(name), &bytes)?;
                merged_assets.insert(name.clone(), hash.clone());
                downloaded_files += 1;
            }
        }
    }

    let annot_plan = plan_file_sync(&local_annots, &remote_annots, pulled_db);
    let mut merged_annots = remote_annots.clone();
    for name in &annot_plan.to_upload {
        if let Some(hash) = local_annots.get(name) {
            let bytes = match fs::read(meta_dir.join("annotations").join(name)) {
                Ok(b) => b,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.to_string()),
            };
            let url = join_webdav_url(&cfg.url, &[&remote_dir, ".lumir", "annotations", name]);
            webdav_put_bytes(&client, &cfg, &url, bytes, "application/json").await?;
            merged_annots.insert(name.clone(), hash.clone());
            uploaded_files += 1;
        }
    }
    for name in &annot_plan.to_download {
        if let Some(hash) = remote_annots.get(name) {
            let url = join_webdav_url(&cfg.url, &[&remote_dir, ".lumir", "annotations", name]);
            if let Some(bytes) = webdav_get_bytes(&client, &cfg, &url).await? {
                if sha256_hex(&bytes) != *hash {
                    return Err(format!("远端墨迹 {} 校验失败，已中止同步", name));
                }
                atomic_write(&meta_dir.join("annotations").join(name), &bytes)?;
                merged_annots.insert(name.clone(), hash.clone());
                downloaded_files += 1;
            }
        }
    }

    // 3. 附件同步完成后再上传主库 db.json，最后更新 sync-manifest.json（原子发布顺序）
    if let Some(bytes) = pending_push_db {
        webdav_put_bytes(&client, &cfg, &remote_db_url, bytes, "application/json").await?;
        uploaded_files += 1;
    }

    let final_db_sha = fs::read(&db_path).ok().map(|b| sha256_hex(&b));
    let synced_at = now_millis();

    if uploaded_files > 0 || remote_manifest.is_none() {
        let next_manifest = SyncManifest {
            updated_at: synced_at,
            db_sha256: final_db_sha.clone(),
            assets: merged_assets,
            annotations: merged_annots,
        };
        let manifest_bytes = serde_json::to_vec_pretty(&next_manifest).map_err(|e| e.to_string())?;
        webdav_put_bytes(&client, &cfg, &manifest_url, manifest_bytes, "application/json").await?;
        if status == "up_to_date" {
            status = "pushed".to_string();
            message = format!("已同步 {} 个附件/墨迹文件至云端", uploaded_files);
        }
    } else if downloaded_files > 0 && status == "up_to_date" {
        status = "pulled".to_string();
        message = format!("已从云端拉取 {} 个附件/墨迹文件", downloaded_files);
    }

    save_local_sync_state(
        &meta_dir,
        &LocalSyncState {
            last_synced_at: synced_at,
            last_synced_db_sha256: final_db_sha,
        },
    )?;

    Ok(WebDavSyncResult {
        status,
        message,
        pulled_db,
        uploaded_files,
        downloaded_files,
        conflict_backup_path,
        synced_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_webdav_url_blocks_bad_schemes_and_metadata_ssrf() {
        assert!(validate_webdav_url("https://dav.jianguoyun.com/dav/").is_ok());
        assert!(validate_webdav_url("http://127.0.0.1:5244/dav/").is_ok());
        assert!(validate_webdav_url("http://[::1]:5244/dav/").is_ok());
        assert!(validate_webdav_url("file:///etc/passwd").is_err());
        assert!(validate_webdav_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_webdav_url("http://169.254.169.254?foo=bar").is_err());
        assert!(validate_webdav_url("http://169.254.169.254#frag").is_err());
        assert!(validate_webdav_url("http://2852039166/latest/meta-data/").is_err());
        assert!(validate_webdav_url("http://0251.0376.0251.0376/").is_err());
        assert!(validate_webdav_url("http://[::ffff:169.254.169.254]/").is_err());
        assert!(validate_webdav_url("http://[fd00:ec2::254]/").is_err());
        assert!(validate_webdav_url("http://[fe80::1]/").is_err());
        assert!(validate_webdav_url("http://metadata.google.internal/").is_err());
        assert!(validate_webdav_url("http://metadata.google.internal./").is_err());
        assert!(validate_webdav_url("https://dav.example.com/\r\nX-Injected: 1").is_err());
        assert!(validate_webdav_url("http:///no-host").is_err());
    }

    #[test]
    fn parse_remote_dir_segments_splits_nested_and_rejects_traversal() {
        assert_eq!(parse_remote_dir_segments("notes/LumirVault").unwrap(), vec!["notes", "LumirVault"]);
        assert_eq!(parse_remote_dir_segments("").unwrap(), vec!["LumirVault"]);
        assert!(parse_remote_dir_segments("../escape").is_err());
    }

    #[test]
    fn safe_flat_filename_rejects_path_traversal_and_hidden_files() {
        assert!(is_safe_flat_filename("ast_123.bin"));
        assert!(is_safe_flat_filename("view_1__4.json"));
        assert!(is_safe_flat_filename("a-b_c.meta.json"));

        assert!(!is_safe_flat_filename(""));
        assert!(!is_safe_flat_filename("."));
        assert!(!is_safe_flat_filename(".."));
        assert!(!is_safe_flat_filename("../db.json"));
        assert!(!is_safe_flat_filename("..\\db.json"));
        assert!(!is_safe_flat_filename("sub/file.json"));
        assert!(!is_safe_flat_filename(".env"));
        assert!(!is_safe_flat_filename("C:evil.json"));
    }

    #[test]
    fn plan_file_sync_respects_pull_vs_push_direction_and_filters_unsafe_names() {
        let mut local = BTreeMap::new();
        local.insert("only_local.json".to_string(), "h1".to_string());
        local.insert("same.json".to_string(), "h2".to_string());
        local.insert("changed.json".to_string(), "h_local".to_string());

        let mut remote = BTreeMap::new();
        remote.insert("only_remote.json".to_string(), "h3".to_string());
        remote.insert("same.json".to_string(), "h2".to_string());
        remote.insert("changed.json".to_string(), "h_remote".to_string());
        remote.insert("../escape.json".to_string(), "evil".to_string());

        // Push direction (prefer_remote = false): changed.json uploads local
        let push_plan = plan_file_sync(&local, &remote, false);
        assert_eq!(push_plan.to_upload, vec!["changed.json", "only_local.json"]);
        assert_eq!(push_plan.to_download, vec!["only_remote.json"]);

        // Pull direction (prefer_remote = true): changed.json downloads remote instead of overwriting it
        let pull_plan = plan_file_sync(&local, &remote, true);
        assert_eq!(pull_plan.to_upload, vec!["only_local.json"]);
        assert_eq!(pull_plan.to_download, vec!["changed.json", "only_remote.json"]);
    }

    #[test]
    fn join_webdav_url_normalizes_slashes() {
        assert_eq!(
            join_webdav_url("https://dav.example.com/dav/", &["/LumirVault/", ".lumir", "db.json"]),
            "https://dav.example.com/dav/LumirVault/.lumir/db.json"
        );
    }
}
