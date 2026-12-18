use crate::vault::{atomic_write, now_millis};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch};

const MCP_CONFIG_FILE: &str = "lumir-mcp.json";
pub const DEFAULT_MCP_PORT: u16 = 14410;
const MIN_MCP_PORT: u16 = 1024;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_CALL_LOGS: usize = 60;
const MAX_SESSIONS: usize = 256;
const BRIDGE_TIMEOUT_SECS: u64 = 30;
const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION: &str = "2025-03-26";

const SERVER_INSTRUCTIONS: &str = "Lumir PKM Desktop MCP Server. \
You are directly connected to the live running Lumir desktop application. \
All mutations apply immediately in the live UI, persist automatically to the local database/Vault, \
and are undoable with Ctrl+Z / lumir_control_ui(undo). \
Start with lumir_get_workspace_overview or lumir_search_cards to inspect the user's knowledge base before editing.";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConfig {
    pub enabled: bool,
    pub port: u16,
    #[serde(default)]
    pub auth_token: String,
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            port: DEFAULT_MCP_PORT,
            auth_token: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub endpoint: String,
    pub auth_required: bool,
    pub auth_token: String,
    pub active_sessions: usize,
    pub total_calls: u64,
    pub last_error: Option<String>,
    pub frontend_ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCallLog {
    pub id: u64,
    pub timestamp: u64,
    pub method: String,
    pub tool_name: Option<String>,
    pub ok: bool,
    pub duration_ms: u64,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpBridgeRequest {
    pub request_id: String,
    pub method: String,
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpBridgeResponse {
    pub request_id: String,
    pub ok: bool,
    pub result: Option<Value>,
    pub error_code: Option<i64>,
    pub error_message: Option<String>,
    pub summary: Option<String>,
}

pub struct McpServerState {
    config: Mutex<McpConfig>,
    running: AtomicBool,
    bound_port: AtomicU16,
    frontend_ready: AtomicBool,
    last_error: Mutex<Option<String>>,
    shutdown_tx: Mutex<Option<watch::Sender<bool>>>,
    sessions: Mutex<HashSet<String>>,
    pending: Mutex<HashMap<String, oneshot::Sender<McpBridgeResponse>>>,
    logs: Mutex<VecDeque<McpCallLog>>,
    log_seq: AtomicU64,
    total_calls: AtomicU64,
}

impl Default for McpServerState {
    fn default() -> Self {
        Self::new(McpConfig::default())
    }
}

impl McpServerState {
    pub fn new(config: McpConfig) -> Self {
        let port = sanitize_port(config.port);
        Self {
            config: Mutex::new(McpConfig { port, ..config }),
            running: AtomicBool::new(false),
            bound_port: AtomicU16::new(port),
            frontend_ready: AtomicBool::new(false),
            last_error: Mutex::new(None),
            shutdown_tx: Mutex::new(None),
            sessions: Mutex::new(HashSet::new()),
            pending: Mutex::new(HashMap::new()),
            logs: Mutex::new(VecDeque::with_capacity(MAX_CALL_LOGS)),
            log_seq: AtomicU64::new(0),
            total_calls: AtomicU64::new(0),
        }
    }

    pub fn config(&self) -> McpConfig {
        self.config
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn set_config(&self, next: McpConfig) {
        let mut guard = self.config.lock().unwrap_or_else(|p| p.into_inner());
        *guard = next;
    }

    pub fn set_last_error(&self, err: Option<String>) {
        let mut guard = self.last_error.lock().unwrap_or_else(|p| p.into_inner());
        *guard = err;
    }

    pub fn status(&self) -> McpStatus {
        let cfg = self.config();
        let running = self.running.load(Ordering::SeqCst);
        let active_port = if running {
            self.bound_port.load(Ordering::SeqCst)
        } else {
            cfg.port
        };
        let active_sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .len();
        let last_error = self
            .last_error
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        McpStatus {
            enabled: cfg.enabled,
            running,
            port: active_port,
            endpoint: format!("http://127.0.0.1:{}/mcp", active_port),
            auth_required: !cfg.auth_token.trim().is_empty(),
            auth_token: cfg.auth_token,
            active_sessions,
            total_calls: self.total_calls.load(Ordering::Relaxed),
            last_error,
            frontend_ready: self.frontend_ready.load(Ordering::SeqCst),
        }
    }

    pub fn push_log(
        &self,
        method: &str,
        tool_name: Option<String>,
        ok: bool,
        duration_ms: u64,
        summary: String,
    ) -> McpCallLog {
        let id = self.log_seq.fetch_add(1, Ordering::Relaxed) + 1;
        let entry = McpCallLog {
            id,
            timestamp: now_millis(),
            method: method.to_string(),
            tool_name,
            ok,
            duration_ms,
            summary,
        };
        let mut logs = self.logs.lock().unwrap_or_else(|p| p.into_inner());
        if logs.len() >= MAX_CALL_LOGS {
            logs.pop_back();
        }
        logs.push_front(entry.clone());
        entry
    }

    pub fn list_logs(&self) -> Vec<McpCallLog> {
        self.logs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    pub fn clear_logs(&self) {
        self.logs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
    }

    pub fn create_session(&self) -> String {
        let sid = generate_secure_hex(16);
        let mut sessions = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        if sessions.len() >= MAX_SESSIONS {
            sessions.clear();
        }
        sessions.insert(sid.clone());
        sid
    }

    pub fn remove_session(&self, sid: &str) {
        self.sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(sid);
    }

    pub fn resolve_bridge(&self, response: McpBridgeResponse) -> bool {
        let sender = self
            .pending
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&response.request_id);
        if let Some(tx) = sender {
            let _ = tx.send(response);
            true
        } else {
            false
        }
    }
}

fn sanitize_port(port: u16) -> u16 {
    if port < MIN_MCP_PORT {
        DEFAULT_MCP_PORT
    } else {
        port
    }
}

pub fn generate_secure_hex(byte_len: usize) -> String {
    let mut bytes = vec![0u8; byte_len];
    if getrandom::getrandom(&mut bytes).is_err() {
        // Fallback only if OS RNG unexpectedly fails
        let seed = format!("{}-{}-{}", std::process::id(), now_millis(), byte_len);
        let digest = crate::vault::sha256_hex(seed.as_bytes());
        return digest.chars().take(byte_len * 2).collect();
    }
    hex::encode(bytes)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {}", e))?;
    Ok(dir.join(MCP_CONFIG_FILE))
}

pub fn load_mcp_config(app: &AppHandle) -> McpConfig {
    let Ok(path) = config_file_path(app) else {
        return McpConfig::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return McpConfig::default();
    };
    let mut cfg: McpConfig = serde_json::from_str(&raw).unwrap_or_default();
    cfg.port = sanitize_port(cfg.port);
    cfg
}

fn save_mcp_config(app: &AppHandle, config: &McpConfig) -> Result<(), String> {
    let path = config_file_path(app)?;
    let bytes = serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes)
}

// ---------------------------------------------------------------------------
// Host / Origin / Auth security checks
// ---------------------------------------------------------------------------

fn is_allowed_host(host_header: &str) -> bool {
    let trimmed = host_header.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.starts_with('[') {
        // IPv6 loopback e.g. [::1] or [::1]:14410
        return trimmed == "[::1]" || trimmed.starts_with("[::1]:");
    }
    let host_only = trimmed.split(':').next().unwrap_or("");
    matches!(host_only, "127.0.0.1" | "localhost")
}

fn is_allowed_origin(origin_header: &str) -> bool {
    let trimmed = origin_header.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return true;
    }
    let rest = if let Some(r) = trimmed.strip_prefix("http://") {
        r
    } else if let Some(r) = trimmed.strip_prefix("https://") {
        r
    } else if let Some(r) = trimmed.strip_prefix("tauri://") {
        r
    } else {
        return false;
    };
    // Must not contain path/query
    if rest.contains('/') || rest.contains('?') || rest.contains('@') {
        return false;
    }
    if rest.starts_with('[') {
        return rest == "[::1]" || rest.starts_with("[::1]:");
    }
    let host_only = rest.split(':').next().unwrap_or("");
    matches!(host_only, "127.0.0.1" | "localhost" | "tauri.localhost")
}

fn check_bearer_auth(auth_header: Option<&str>, expected_token: &str) -> bool {
    let expected = expected_token.trim();
    if expected.is_empty() {
        return true;
    }
    let Some(raw) = auth_header else {
        return false;
    };
    let Some(provided) = raw
        .trim()
        .strip_prefix("Bearer ")
        .or_else(|| raw.trim().strip_prefix("bearer "))
    else {
        return false;
    };
    constant_time_eq(provided.trim().as_bytes(), expected.as_bytes())
}

// ---------------------------------------------------------------------------
// Minimal, spec-compliant async HTTP/1.1 parser & writer
// ---------------------------------------------------------------------------

struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

struct HttpResponse {
    status: u16,
    reason: &'static str,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn json(status: u16, reason: &'static str, value: &Value) -> Self {
        let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
        Self {
            status,
            reason,
            headers: vec![("Content-Type".to_string(), "application/json; charset=utf-8".to_string())],
            body,
        }
    }

    fn empty(status: u16, reason: &'static str) -> Self {
        Self {
            status,
            reason,
            headers: Vec::new(),
            body: Vec::new(),
        }
    }

    fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }
}

async fn read_http_request(stream: &mut TcpStream) -> Result<Option<HttpRequest>, (u16, &'static str, String)> {
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    let first_bytes = tokio::time::timeout(Duration::from_secs(15), reader.read_line(&mut request_line))
        .await
        .map_err(|_| (408, "Request Timeout", "读取请求超时".to_string()))?
        .map_err(|e| (400, "Bad Request", format!("读取请求失败: {}", e)))?;

    if first_bytes == 0 {
        return Ok(None);
    }

    let trimmed_line = request_line.trim_end_matches(['\r', '\n']);
    let mut parts = trimmed_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| (400, "Bad Request", "缺少 HTTP 方法".to_string()))?
        .to_ascii_uppercase();
    let raw_target = parts
        .next()
        .ok_or_else(|| (400, "Bad Request", "缺少请求路径".to_string()))?;
    let path = raw_target.split('?').next().unwrap_or(raw_target).to_string();

    let mut headers = HashMap::new();
    let mut total_header_bytes = first_bytes;
    loop {
        let mut line = String::new();
        let n = tokio::time::timeout(Duration::from_secs(15), reader.read_line(&mut line))
            .await
            .map_err(|_| (408, "Request Timeout", "读取请求头超时".to_string()))?
            .map_err(|e| (400, "Bad Request", format!("读取请求头失败: {}", e)))?;
        if n == 0 {
            break;
        }
        total_header_bytes += n;
        if total_header_bytes > MAX_HEADER_BYTES {
            return Err((431, "Request Header Fields Too Large", "请求头过大".to_string()));
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    // Immediately satisfy HTTP/1.1 `Expect: 100-continue` so large POST requests never stall.
    if headers
        .get("expect")
        .map(|v| v.to_ascii_lowercase().contains("100-continue"))
        .unwrap_or(false)
    {
        let _ = reader.get_mut().write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
        let _ = reader.get_mut().flush().await;
    }

    let is_chunked = headers
        .get("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false);

    let mut body = Vec::new();
    if is_chunked {
        loop {
            let mut size_line = String::new();
            tokio::time::timeout(Duration::from_secs(15), reader.read_line(&mut size_line))
                .await
                .map_err(|_| (408, "Request Timeout", "读取分块体超时".to_string()))?
                .map_err(|e| (400, "Bad Request", format!("读取分块大小失败: {}", e)))?;
            let size_hex = size_line
                .trim()
                .split(';')
                .next()
                .unwrap_or("")
                .trim();
            let chunk_len = usize::from_str_radix(size_hex, 16)
                .map_err(|_| (400, "Bad Request", "无效的 chunked 块大小".to_string()))?;
            if chunk_len == 0 {
                // Drain trailing CRLF
                let mut trailer = String::new();
                let _ = reader.read_line(&mut trailer).await;
                break;
            }
            if body.len().saturating_add(chunk_len) > MAX_BODY_BYTES {
                return Err((413, "Payload Too Large", "请求体超过 4MB 限制".to_string()));
            }
            let start = body.len();
            body.resize(start + chunk_len, 0);
            tokio::time::timeout(Duration::from_secs(15), reader.read_exact(&mut body[start..]))
                .await
                .map_err(|_| (408, "Request Timeout", "读取分块内容超时".to_string()))?
                .map_err(|e| (400, "Bad Request", format!("读取分块内容失败: {}", e)))?;
            // Consume chunk trailing CRLF
            let mut crlf = [0u8; 2];
            let _ = reader.read_exact(&mut crlf).await;
        }
    } else if let Some(cl_raw) = headers.get("content-length") {
        let content_len = cl_raw
            .trim()
            .parse::<usize>()
            .map_err(|_| (400, "Bad Request", "无效的 Content-Length".to_string()))?;
        if content_len > MAX_BODY_BYTES {
            return Err((413, "Payload Too Large", "请求体超过 4MB 限制".to_string()));
        }
        if content_len > 0 {
            body.resize(content_len, 0);
            tokio::time::timeout(Duration::from_secs(15), reader.read_exact(&mut body))
                .await
                .map_err(|_| (408, "Request Timeout", "读取请求体超时".to_string()))?
                .map_err(|e| (400, "Bad Request", format!("读取请求体失败: {}", e)))?;
        }
    }

    Ok(Some(HttpRequest {
        method,
        path,
        headers,
        body,
    }))
}

async fn write_http_response(stream: &mut TcpStream, resp: &HttpResponse) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        resp.status,
        resp.reason,
        resp.body.len()
    );
    for (k, v) in &resp.headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");

    let _ = stream.write_all(head.as_bytes()).await;
    if !resp.body.is_empty() {
        let _ = stream.write_all(&resp.body).await;
    }
    let _ = stream.flush().await;
}

// ---------------------------------------------------------------------------
// MCP JSON-RPC dispatcher (decoupled from Tauri AppHandle for full testability)
// ---------------------------------------------------------------------------

enum BridgeExecutor {
    Tauri(AppHandle),
    #[cfg(test)]
    Mock(Arc<dyn Fn(McpBridgeRequest) -> McpBridgeResponse + Send + Sync>),
}

impl Clone for BridgeExecutor {
    fn clone(&self) -> Self {
        match self {
            BridgeExecutor::Tauri(app) => BridgeExecutor::Tauri(app.clone()),
            #[cfg(test)]
            BridgeExecutor::Mock(f) => BridgeExecutor::Mock(Arc::clone(f)),
        }
    }
}

impl BridgeExecutor {
    async fn call(
        &self,
        state: &McpServerState,
        method: &str,
        params: Value,
    ) -> Result<McpBridgeResponse, (i64, String)> {
        match self {
            BridgeExecutor::Tauri(app) => {
                // If frontend is still hydrating immediately after launch, wait briefly.
                if !state.frontend_ready.load(Ordering::SeqCst) {
                    for _ in 0..30 {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        if state.frontend_ready.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                    if !state.frontend_ready.load(Ordering::SeqCst) {
                        return Err((
                            -32002,
                            "Lumir 前端工作区尚未就绪，请等待窗口加载完成后重试".to_string(),
                        ));
                    }
                }

                let request_id = generate_secure_hex(12);
                let (tx, rx) = oneshot::channel::<McpBridgeResponse>();
                {
                    let mut pending = state.pending.lock().unwrap_or_else(|p| p.into_inner());
                    pending.insert(request_id.clone(), tx);
                }

                let payload = McpBridgeRequest {
                    request_id: request_id.clone(),
                    method: method.to_string(),
                    params,
                };

                if let Err(err) = app.emit("lumir://mcp-request", &payload) {
                    state
                        .pending
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .remove(&request_id);
                    return Err((-32603, format!("向前端派发 MCP 请求失败: {}", err)));
                }

                match tokio::time::timeout(Duration::from_secs(BRIDGE_TIMEOUT_SECS), rx).await {
                    Ok(Ok(resp)) => Ok(resp),
                    Ok(Err(_)) => Err((-32603, "前端响应通道已关闭".to_string())),
                    Err(_) => {
                        state
                            .pending
                            .lock()
                            .unwrap_or_else(|p| p.into_inner())
                            .remove(&request_id);
                        Err((
                            -32001,
                            format!("等待 Lumir 前端执行 {} 超时 ({}s)", method, BRIDGE_TIMEOUT_SECS),
                        ))
                    }
                }
            }
            #[cfg(test)]
            BridgeExecutor::Mock(handler) => {
                let req = McpBridgeRequest {
                    request_id: generate_secure_hex(8),
                    method: method.to_string(),
                    params,
                };
                Ok(handler(req))
            }
        }
    }

    fn emit_log_updated(&self) {
        match self {
            BridgeExecutor::Tauri(app) => {
                let _ = app.emit("lumir://mcp-log-updated", ());
            }
            #[cfg(test)]
            BridgeExecutor::Mock(_) => {}
        }
    }
}

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_err(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn negotiate_protocol_version(requested: Option<&str>) -> &'static str {
    if let Some(req) = requested {
        for &ver in SUPPORTED_PROTOCOL_VERSIONS {
            if ver == req {
                return ver;
            }
        }
    }
    DEFAULT_PROTOCOL_VERSION
}

async fn handle_single_jsonrpc(
    msg: Value,
    state: &Arc<McpServerState>,
    bridge: &BridgeExecutor,
    new_session_out: &mut Option<String>,
    protocol_version_out: &mut Option<&'static str>,
) -> Option<Value> {
    let Some(obj) = msg.as_object() else {
        return Some(jsonrpc_err(Value::Null, -32600, "Invalid Request: expected JSON object"));
    };

    let method = match obj.get("method").and_then(|m| m.as_str()) {
        Some(m) => m,
        None => {
            // If this is a client response without method, ignore as notification
            if obj.get("id").is_none() || obj.contains_key("result") || obj.contains_key("error") {
                return None;
            }
            return Some(jsonrpc_err(
                obj.get("id").cloned().unwrap_or(Value::Null),
                -32600,
                "Invalid Request: missing method",
            ));
        }
    };

    // Notification (no `id` field) -> no JSON-RPC response
    let Some(id) = obj.get("id").cloned() else {
        return None;
    };

    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => {
            let requested_ver = params.get("protocolVersion").and_then(|v| v.as_str());
            let negotiated = negotiate_protocol_version(requested_ver);
            *protocol_version_out = Some(negotiated);
            let sid = state.create_session();
            *new_session_out = Some(sid);

            let client_name = params
                .get("clientInfo")
                .and_then(|c| c.get("name"))
                .and_then(|n| n.as_str())
                .unwrap_or("unknown-client");

            state.push_log(
                "initialize",
                None,
                true,
                0,
                format!("客户端已连接 ({} · {})", client_name, negotiated),
            );
            bridge.emit_log_updated();

            Some(jsonrpc_ok(
                id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "lumir-desktop",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": SERVER_INSTRUCTIONS
                }),
            ))
        }
        "ping" => Some(jsonrpc_ok(id, json!({}))),
        "prompts/list" => Some(jsonrpc_ok(id, json!({ "prompts": [] }))),
        "tools/list"
        | "tools/call"
        | "resources/list"
        | "resources/templates/list"
        | "resources/read" => {
            let started = Instant::now();
            let tool_name = if method == "tools/call" {
                params
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            } else if method == "resources/read" {
                params
                    .get("uri")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            } else {
                None
            };

            let should_count = matches!(method, "tools/call" | "resources/read");
            if should_count {
                state.total_calls.fetch_add(1, Ordering::Relaxed);
            }

            match bridge.call(state, method, params).await {
                Ok(resp) => {
                    let duration_ms = started.elapsed().as_millis() as u64;
                    if resp.ok {
                        if should_count {
                            let summary = resp
                                .summary
                                .unwrap_or_else(|| "执行成功".to_string());
                            state.push_log(method, tool_name, true, duration_ms, summary);
                            bridge.emit_log_updated();
                        }
                        Some(jsonrpc_ok(id, resp.result.unwrap_or_else(|| json!({}))))
                    } else {
                        let code = resp.error_code.unwrap_or(-32603);
                        let msg = resp
                            .error_message
                            .unwrap_or_else(|| "MCP 工具执行失败".to_string());
                        if should_count {
                            state.push_log(method, tool_name, false, duration_ms, msg.clone());
                            bridge.emit_log_updated();
                        }
                        Some(jsonrpc_err(id, code, msg))
                    }
                }
                Err((code, msg)) => {
                    let duration_ms = started.elapsed().as_millis() as u64;
                    if should_count {
                        state.push_log(method, tool_name, false, duration_ms, msg.clone());
                        bridge.emit_log_updated();
                    }
                    Some(jsonrpc_err(id, code, msg))
                }
            }
        }
        other => Some(jsonrpc_err(
            id,
            -32601,
            format!("Method not found: {}", other),
        )),
    }
}

async fn handle_http_request(
    req: HttpRequest,
    state: Arc<McpServerState>,
    bridge: BridgeExecutor,
) -> HttpResponse {
    let origin = req.headers.get("origin").map(|s| s.as_str());
    let host = req.headers.get("host").map(|s| s.as_str()).unwrap_or("");

    if !is_allowed_host(host) {
        return HttpResponse::json(
            403,
            "Forbidden",
            &json!({ "error": "Forbidden host header (localhost only)" }),
        );
    }

    if let Some(orig) = origin {
        if !is_allowed_origin(orig) {
            return HttpResponse::json(
                403,
                "Forbidden",
                &json!({ "error": "Forbidden Origin header (localhost only)" }),
            );
        }
    }

    let apply_cors = |mut resp: HttpResponse| -> HttpResponse {
        if let Some(orig) = origin {
            resp = resp
                .with_header("Access-Control-Allow-Origin", orig)
                .with_header("Vary", "Origin");
        }
        resp.with_header("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS")
            .with_header(
                "Access-Control-Allow-Headers",
                "Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version",
            )
            .with_header(
                "Access-Control-Expose-Headers",
                "Mcp-Session-Id, MCP-Protocol-Version",
            )
    };

    if req.method == "OPTIONS" {
        return apply_cors(HttpResponse::empty(204, "No Content"));
    }

    if req.path == "/health" && req.method == "GET" {
        let status = state.status();
        return apply_cors(HttpResponse::json(
            200,
            "OK",
            &json!({
                "ok": true,
                "app": "Lumir",
                "version": env!("CARGO_PKG_VERSION"),
                "port": status.port,
                "endpoint": status.endpoint,
                "frontendReady": status.frontend_ready,
                "authRequired": status.auth_required
            }),
        ));
    }

    if req.path != "/mcp" && req.path != "/mcp/" {
        return apply_cors(HttpResponse::json(
            404,
            "Not Found",
            &json!({ "error": "Not Found. MCP endpoint is /mcp" }),
        ));
    }

    let cfg = state.config();
    if !check_bearer_auth(
        req.headers.get("authorization").map(|s| s.as_str()),
        &cfg.auth_token,
    ) {
        return apply_cors(
            HttpResponse::json(
                401,
                "Unauthorized",
                &json!({
                    "jsonrpc": "2.0",
                    "error": { "code": -32001, "message": "Unauthorized: invalid or missing Bearer token" }
                }),
            )
            .with_header("WWW-Authenticate", "Bearer realm=\"Lumir MCP\""),
        );
    }

    match req.method.as_str() {
        "GET" => apply_cors(
            HttpResponse::json(
                405,
                "Method Not Allowed",
                &json!({
                    "jsonrpc": "2.0",
                    "error": {
                        "code": -32000,
                        "message": "Method Not Allowed: standalone GET SSE stream is not offered; use POST /mcp"
                    }
                }),
            )
            .with_header("Allow", "POST, DELETE, OPTIONS"),
        ),
        "DELETE" => {
            if let Some(sid) = req.headers.get("mcp-session-id") {
                state.remove_session(sid);
            }
            apply_cors(HttpResponse::json(200, "OK", &json!({ "ok": true })))
        }
        "POST" => {
            let parsed: Value = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(err) => {
                    return apply_cors(HttpResponse::json(
                        400,
                        "Bad Request",
                        &jsonrpc_err(Value::Null, -32700, format!("Parse error: {}", err)),
                    ));
                }
            };

            let mut new_session: Option<String> = None;
            let mut negotiated_ver: Option<&'static str> = None;

            let response_value: Option<Value> = if let Some(batch) = parsed.as_array() {
                if batch.is_empty() {
                    Some(jsonrpc_err(Value::Null, -32600, "Invalid Request: empty batch"))
                } else {
                    let mut out = Vec::new();
                    for item in batch.iter().cloned() {
                        if let Some(resp) = handle_single_jsonrpc(
                            item,
                            &state,
                            &bridge,
                            &mut new_session,
                            &mut negotiated_ver,
                        )
                        .await
                        {
                            out.push(resp);
                        }
                    }
                    if out.is_empty() {
                        None
                    } else {
                        Some(Value::Array(out))
                    }
                }
            } else {
                handle_single_jsonrpc(
                    parsed,
                    &state,
                    &bridge,
                    &mut new_session,
                    &mut negotiated_ver,
                )
                .await
            };

            let mut http_resp = match response_value {
                None => HttpResponse::empty(202, "Accepted"),
                Some(val) => HttpResponse::json(200, "OK", &val),
            };

            if let Some(sid) = new_session.or_else(|| req.headers.get("mcp-session-id").cloned()) {
                http_resp = http_resp.with_header("Mcp-Session-Id", sid);
            }
            let ver_header = negotiated_ver
                .map(|s| s.to_string())
                .or_else(|| req.headers.get("mcp-protocol-version").cloned())
                .unwrap_or_else(|| DEFAULT_PROTOCOL_VERSION.to_string());
            http_resp = http_resp.with_header("MCP-Protocol-Version", ver_header);

            apply_cors(http_resp)
        }
        _ => apply_cors(
            HttpResponse::json(405, "Method Not Allowed", &json!({ "error": "Method Not Allowed" }))
                .with_header("Allow", "POST, DELETE, OPTIONS"),
        ),
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    state: Arc<McpServerState>,
    bridge: BridgeExecutor,
) {
    match read_http_request(&mut stream).await {
        Ok(Some(req)) => {
            let resp = handle_http_request(req, state, bridge).await;
            write_http_response(&mut stream, &resp).await;
        }
        Ok(None) => {}
        Err((status, reason, msg)) => {
            let resp = HttpResponse::json(status, reason, &json!({ "error": msg }));
            write_http_response(&mut stream, &resp).await;
        }
    }
}

async fn bind_and_spawn_server(
    state: Arc<McpServerState>,
    bridge: BridgeExecutor,
    port: u16,
) -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("无法监听 127.0.0.1:{} ({})", port, e))?;
    let actual_port = listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(port);

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    {
        let mut guard = state.shutdown_tx.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(old) = guard.take() {
            let _ = old.send(true);
        }
        *guard = Some(shutdown_tx);
    }

    state.bound_port.store(actual_port, Ordering::SeqCst);
    state.running.store(true, Ordering::SeqCst);
    state.set_last_error(None);

    let loop_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, _addr)) => {
                            let conn_state = Arc::clone(&loop_state);
                            let conn_bridge = bridge.clone();
                            tauri::async_runtime::spawn(async move {
                                handle_connection(stream, conn_state, conn_bridge).await;
                            });
                        }
                        Err(_) => {
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                }
            }
        }
        loop_state.running.store(false, Ordering::SeqCst);
    });

    Ok(actual_port)
}

fn stop_server_sync(state: &McpServerState) {
    if let Some(tx) = state
        .shutdown_tx
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take()
    {
        let _ = tx.send(true);
    }
    state.running.store(false, Ordering::SeqCst);
    state
        .sessions
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clear();
}

/// Called during Tauri `setup()` to restore config and auto-start MCP server if enabled.
pub fn init_mcp_server(app: &AppHandle) {
    let cfg = load_mcp_config(app);
    let state = app.state::<Arc<McpServerState>>().inner().clone();
    state.set_config(cfg.clone());
    if !cfg.enabled {
        return;
    }
    let app_handle = app.clone();
    let port = sanitize_port(cfg.port);
    tauri::async_runtime::spawn(async move {
        let bridge = BridgeExecutor::Tauri(app_handle);
        if let Err(err) = bind_and_spawn_server(Arc::clone(&state), bridge, port).await {
            state.running.store(false, Ordering::SeqCst);
            state.set_last_error(Some(err));
        }
    });
}

// ---------------------------------------------------------------------------
// Tauri Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn mcp_get_status(state: tauri::State<'_, Arc<McpServerState>>) -> McpStatus {
    state.status()
}

#[tauri::command]
pub async fn mcp_update_config(
    app: AppHandle,
    state: tauri::State<'_, Arc<McpServerState>>,
    config: McpConfig,
) -> Result<McpStatus, String> {
    if config.port < MIN_MCP_PORT {
        return Err(format!("端口必须在 {}–65535 之间", MIN_MCP_PORT));
    }
    let normalized = McpConfig {
        enabled: config.enabled,
        port: config.port,
        auth_token: config.auth_token.trim().to_string(),
    };
    save_mcp_config(&app, &normalized)?;
    state.set_config(normalized.clone());

    // Stop existing listener first so port can be cleanly rebound
    stop_server_sync(&state);
    // Brief yield to allow listener drop on Windows
    tokio::time::sleep(Duration::from_millis(60)).await;

    if normalized.enabled {
        let bridge = BridgeExecutor::Tauri(app.clone());
        match bind_and_spawn_server(Arc::clone(state.inner()), bridge, normalized.port).await {
            Ok(_) => {}
            Err(err) => {
                state.running.store(false, Ordering::SeqCst);
                state.set_last_error(Some(err.clone()));
                return Err(err);
            }
        }
    } else {
        state.set_last_error(None);
    }

    Ok(state.status())
}

#[tauri::command]
pub fn mcp_generate_token() -> String {
    format!("lumir_{}", generate_secure_hex(20))
}

#[tauri::command]
pub fn mcp_set_frontend_ready(state: tauri::State<'_, Arc<McpServerState>>, ready: bool) {
    state.frontend_ready.store(ready, Ordering::SeqCst);
}

#[tauri::command]
pub fn mcp_respond(
    state: tauri::State<'_, Arc<McpServerState>>,
    response: McpBridgeResponse,
) -> bool {
    state.resolve_bridge(response)
}

#[tauri::command]
pub fn mcp_get_logs(state: tauri::State<'_, Arc<McpServerState>>) -> Vec<McpCallLog> {
    state.list_logs()
}

#[tauri::command]
pub fn mcp_clear_logs(state: tauri::State<'_, Arc<McpServerState>>) {
    state.clear_logs();
}

#[tauri::command]
pub fn mcp_focus_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        win.set_focus()
            .map_err(|e| format!("无法聚焦 Lumir 窗口: {}", e))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests (unit + full TCP Streamable HTTP integration tests)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    async fn send_raw_http(port: u16, raw: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect to test mcp server");
        stream.write_all(raw.as_bytes()).await.expect("write req");
        stream.flush().await.expect("flush req");
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.expect("read resp");
        String::from_utf8_lossy(&buf).to_string()
    }

    async fn spawn_test_server(
        config: McpConfig,
        handler: impl Fn(McpBridgeRequest) -> McpBridgeResponse + Send + Sync + 'static,
    ) -> (u16, Arc<McpServerState>, watch::Sender<bool>) {
        let state = Arc::new(McpServerState::new(config));
        state.frontend_ready.store(true, Ordering::SeqCst);
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        state.bound_port.store(port, Ordering::SeqCst);
        state.running.store(true, Ordering::SeqCst);

        let (tx, mut rx) = watch::channel(false);
        let bridge = BridgeExecutor::Mock(Arc::new(handler));
        let srv_state = Arc::clone(&state);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() { break; }
                    }
                    res = listener.accept() => {
                        if let Ok((stream, _)) = res {
                            let s = Arc::clone(&srv_state);
                            let b = bridge.clone();
                            tokio::spawn(async move {
                                handle_connection(stream, s, b).await;
                            });
                        }
                    }
                }
            }
        });
        (port, state, tx)
    }

    #[test]
    fn host_and_origin_validation_blocks_external_origins() {
        assert!(is_allowed_host("127.0.0.1:14410"));
        assert!(is_allowed_host("localhost:14410"));
        assert!(is_allowed_host("[::1]:14410"));
        assert!(!is_allowed_host("evil.com"));
        assert!(!is_allowed_host("127.0.0.1.evil.com"));

        assert!(is_allowed_origin("http://127.0.0.1:1440"));
        assert!(is_allowed_origin("http://localhost:1440"));
        assert!(is_allowed_origin("tauri://localhost"));
        assert!(!is_allowed_origin("https://evil.example.com"));
        assert!(!is_allowed_origin("http://localhost.evil.com"));
    }

    #[tokio::test]
    async fn mcp_streamable_http_lifecycle_and_security() {
        let (port, state, shutdown) = spawn_test_server(
            McpConfig {
                enabled: true,
                port: 0,
                auth_token: "secret-token-123".to_string(),
            },
            |req| match req.method.as_str() {
                "tools/list" => McpBridgeResponse {
                    request_id: req.request_id,
                    ok: true,
                    result: Some(json!({ "tools": [{ "name": "lumir_ping_test", "inputSchema": { "type": "object" } }] })),
                    error_code: None,
                    error_message: None,
                    summary: None,
                },
                "tools/call" => McpBridgeResponse {
                    request_id: req.request_id,
                    ok: true,
                    result: Some(json!({ "content": [{ "type": "text", "text": "ok!" }] })),
                    error_code: None,
                    error_message: None,
                    summary: Some("测试工具执行成功".to_string()),
                },
                _ => McpBridgeResponse {
                    request_id: req.request_id,
                    ok: false,
                    result: None,
                    error_code: Some(-32601),
                    error_message: Some("unknown".to_string()),
                    summary: None,
                },
            },
        )
        .await;

        // 1. Health endpoint works without auth
        let health = send_raw_http(
            port,
            &format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", port),
        )
        .await;
        assert!(health.starts_with("HTTP/1.1 200 OK"));
        assert!(health.contains("\"frontendReady\":true"));

        // 2. Evil Origin rejected with 403
        let evil = send_raw_http(
            port,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: https://evil.com\r\nContent-Length: 2\r\n\r\n{{}}",
                port
            ),
        )
        .await;
        assert!(evil.starts_with("HTTP/1.1 403 Forbidden"));

        // 3. Missing Bearer token rejected with 401
        let unauth = send_raw_http(
            port,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 2\r\n\r\n{{}}",
                port
            ),
        )
        .await;
        assert!(unauth.starts_with("HTTP/1.1 401 Unauthorized"));

        // 4. Initialize with valid Bearer token succeeds & returns Mcp-Session-Id
        let init_body = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "antigravity-test", "version": "1.0" }
            }
        })
        .to_string();
        let init_resp = send_raw_http(
            port,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer secret-token-123\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                port,
                init_body.len(),
                init_body
            ),
        )
        .await;
        assert!(init_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(init_resp.contains("Mcp-Session-Id:"));
        assert!(init_resp.contains("\"lumir-desktop\""));

        // 5. Notification returns 202 Accepted with empty body
        let notif_body = json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        })
        .to_string();
        let notif_resp = send_raw_http(
            port,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer secret-token-123\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                port,
                notif_body.len(),
                notif_body
            ),
        )
        .await;
        assert!(notif_resp.starts_with("HTTP/1.1 202 Accepted"));

        // 6. tools/call bridges cleanly and logs call
        let call_body = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "lumir_ping_test", "arguments": {} }
        })
        .to_string();
        let call_resp = send_raw_http(
            port,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer secret-token-123\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                port,
                call_body.len(),
                call_body
            ),
        )
        .await;
        assert!(call_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(call_resp.contains("\"text\":\"ok!\""));
        assert_eq!(state.status().total_calls, 1);
        assert!(!state.list_logs().is_empty());

        // 7. GET /mcp returns 405 Method Not Allowed
        let get_mcp = send_raw_http(
            port,
            &format!(
                "GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer secret-token-123\r\n\r\n",
                port
            ),
        )
        .await;
        assert!(get_mcp.starts_with("HTTP/1.1 405 Method Not Allowed"));

        let _ = shutdown.send(true);
    }
}
