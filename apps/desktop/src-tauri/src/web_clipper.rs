//! SSRF-safe HTTP fetcher for desktop Web Clipper.
//!
//! Validates initial URL, redirect targets (up to 5 hops), and resolved DNS IPs
//! against loopback, RFC1918 private, link-local, CGNAT, and cloud metadata ranges,
//! and enforces a strict 2 MB response size cap.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::Url;
use serde::Serialize;

const MAX_CLIP_BYTES: usize = 2 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const REQUEST_TIMEOUT_SECS: u64 = 15;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebClipFetchResult {
    pub url: String,
    pub final_url: String,
    pub status: u16,
    pub content_type: String,
    pub html: String,
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        // CGNAT 100.64.0.0/10
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        // TEST-NET / benchmarking ranges often never public
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return true;
    }
    let segs = ip.segments();
    // Unique local fc00::/7
    if (segs[0] & 0xfe00) == 0xfc00 {
        return true;
    }
    // Link-local fe80::/10
    if (segs[0] & 0xffc0) == 0xfe80 {
        return true;
    }
    // IPv4-mapped ::ffff:a.b.c.d
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4);
    }
    false
}

fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

fn is_blocked_hostname(host: &str) -> bool {
    let clean = host
        .trim()
        .trim_end_matches('.')
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();

    if clean.is_empty()
        || clean == "localhost"
        || clean.ends_with(".localhost")
        || clean.ends_with(".local")
        || clean.ends_with(".internal")
        || clean == "metadata.google.internal"
        || clean == "metadata.goog"
    {
        return true;
    }

    if let Ok(ip) = clean.parse::<IpAddr>() {
        return is_blocked_ip(ip);
    }

    false
}

pub fn validate_clip_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入有效的网页 URL".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("URL 格式无效：{e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("不支持的协议：{other}（仅支持 http / https）")),
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL 缺少主机名".to_string())?;
    if is_blocked_hostname(host) {
        return Err(format!("出于安全策略，已拦截内网或本机地址：{host}"));
    }
    Ok(parsed)
}

async fn validate_dns_resolution(url: &Url) -> Result<(), String> {
    let host = url
        .host_str()
        .ok_or_else(|| "URL 缺少主机名".to_string())?
        .trim_start_matches('[')
        .trim_end_matches(']');
    if host.parse::<IpAddr>().is_ok() {
        // Already checked by validate_clip_url
        return Ok(());
    }
    let port = url.port_or_known_default().unwrap_or(80);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("无法解析域名 {host}：{e}"))?;
    let mut found_any = false;
    for addr in addrs {
        found_any = true;
        if is_blocked_ip(addr.ip()) {
            return Err(format!(
                "出于安全策略，域名 {host} 解析到了内网或保留地址 {}",
                addr.ip()
            ));
        }
    }
    if !found_any {
        return Err(format!("域名 {host} 未返回任何可用 IP"));
    }
    Ok(())
}

#[tauri::command]
pub async fn web_clip_fetch_url(url: String) -> Result<WebClipFetchResult, String> {
    let parsed = validate_clip_url(&url)?;
    validate_dns_resolution(&parsed).await?;

    let redirect_policy = Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("重定向次数过多（上限 5 次）");
        }
        if let Err(reason) = validate_clip_url(attempt.url().as_str()) {
            return attempt.error(reason);
        }
        attempt.follow()
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .redirect(redirect_policy)
        .user_agent("Mozilla/5.0 (compatible; LumirWebClipper/2.1)")
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;

    let mut resp = client
        .get(parsed.clone())
        .send()
        .await
        .map_err(|e| format!("抓取网页失败：{e}"))?;

    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    // Double-check final redirected URL DNS too
    validate_clip_url(&final_url)?;
    validate_dns_resolution(resp.url()).await?;

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    if !content_type.is_empty()
        && !content_type.contains("text/")
        && !content_type.contains("html")
        && !content_type.contains("xml")
        && !content_type.contains("json")
    {
        return Err(format!("目标内容不是可剪藏的文本网页（{content_type}）"));
    }

    let mut buf: Vec<u8> = Vec::with_capacity(64 * 1024);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取网页内容失败：{e}"))?
    {
        if buf.len() + chunk.len() > MAX_CLIP_BYTES {
            let remaining = MAX_CLIP_BYTES.saturating_sub(buf.len());
            buf.extend_from_slice(&chunk[..remaining]);
            break;
        }
        buf.extend_from_slice(&chunk);
    }

    let html = String::from_utf8_lossy(&buf).into_owned();
    Ok(WebClipFetchResult {
        url: parsed.to_string(),
        final_url,
        status,
        content_type,
        html,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebResearchHttpResponse {
    pub status: u16,
    pub final_url: String,
    pub content_type: String,
    pub body: String,
}

/// SSRF-safe HTTP request helper for the optional Research Atlas extension.
/// Supports GET / POST and safe request headers (e.g., Accept, Content-Type, Authorization, X-API-KEY)
/// while enforcing the exact same SSRF, redirect, timeout, and 2 MB body size protections.
#[tauri::command]
pub async fn web_research_http_request(
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<WebResearchHttpResponse, String> {
    let parsed = validate_clip_url(&url)?;
    validate_dns_resolution(&parsed).await?;

    let method_upper = method
        .unwrap_or_else(|| "GET".to_string())
        .trim()
        .to_ascii_uppercase();
    if method_upper != "GET" && method_upper != "POST" {
        return Err(format!("不支持的 HTTP 方法：{method_upper}（仅允许 GET / POST）"));
    }

    let timeout_secs = timeout_ms
        .map(|ms| (ms / 1000).clamp(5, 30))
        .unwrap_or(REQUEST_TIMEOUT_SECS);

    let redirect_policy = Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("重定向次数过多（上限 5 次）");
        }
        if let Err(reason) = validate_clip_url(attempt.url().as_str()) {
            return attempt.error(reason);
        }
        attempt.follow()
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(redirect_policy)
        .user_agent("LumirResearchAtlas/1.0 (https://lumir.app)")
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;

    let mut header_map = HeaderMap::new();
    if let Some(raw_headers) = headers {
        for (k, v) in raw_headers {
            let clean_k = k.trim();
            if clean_k.is_empty() || clean_k.eq_ignore_ascii_case("host") {
                continue;
            }
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(clean_k.as_bytes()),
                HeaderValue::from_str(v.trim()),
            ) {
                header_map.insert(name, val);
            }
        }
    }

    let req_builder = if method_upper == "POST" {
        let b = client.post(parsed.clone()).headers(header_map);
        if let Some(payload) = body {
            b.body(payload)
        } else {
            b
        }
    } else {
        client.get(parsed.clone()).headers(header_map)
    };

    let mut resp = req_builder
        .send()
        .await
        .map_err(|e| format!("网络请求失败：{e}"))?;

    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    validate_clip_url(&final_url)?;
    validate_dns_resolution(resp.url()).await?;

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let mut buf: Vec<u8> = Vec::with_capacity(64 * 1024);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取响应失败：{e}"))?
    {
        if buf.len() + chunk.len() > MAX_CLIP_BYTES {
            let remaining = MAX_CLIP_BYTES.saturating_sub(buf.len());
            buf.extend_from_slice(&chunk[..remaining]);
            break;
        }
        buf.extend_from_slice(&chunk);
    }

    let text = String::from_utf8_lossy(&buf).into_owned();
    Ok(WebResearchHttpResponse {
        status,
        final_url,
        content_type,
        body: text,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_ssrf_and_non_http_urls() {
        let blocked = [
            "file:///etc/passwd",
            "ftp://example.com/a",
            "http://127.0.0.1:8080/",
            "http://localhost/secret",
            "http://sub.localhost/x",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5/internal",
            "http://172.16.0.1/admin",
            "http://192.168.1.1/router",
            "http://100.64.0.10/cgnat",
            "http://0.0.0.0/",
            "http://[::1]/",
            "http://[fe80::1]/",
            "http://[fc00::1]/",
            "http://metadata.google.internal/",
            "http://printer.local/",
        ];
        for raw in blocked {
            assert!(validate_clip_url(raw).is_err(), "expected blocked: {raw}");
        }
    }

    #[test]
    fn allows_public_http_and_https_urls() {
        assert!(validate_clip_url("https://example.com/article").is_ok());
        assert!(validate_clip_url("http://arxiv.org/abs/1706.03762").is_ok());
    }
}
