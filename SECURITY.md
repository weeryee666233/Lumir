# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Lumir** (such as path traversal in Vault/WebDAV commands, XSS/CSP bypasses, or credential leakage), please **do not** open a public issue with exploit details.

Instead, please report it privately using **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab), or contact the maintainers directly.

Please include:

- Affected version / commit hash and operating system
- Clear reproduction steps or proof of concept
- Potential impact and any suggested remediation

We will acknowledge receipt as quickly as possible and coordinate a fix before public disclosure.

## Local Data & Credential Model

- **Vault & IndexedDB**: Notes, views, and assets stay on your local device unless you explicitly configure WebDAV sync or an external AI provider.
- **Machine-Local Credentials**:
  - AI API keys are isolated from `db.json` and stored in the OS application config directory (`lumir-ai-prefs.json`) so they are never synced to WebDAV or third-party cloud folders syncing your Vault.
  - WebDAV credentials are stored in the OS application config directory (`lumir-webdav.json`). Note that credentials in the local config directory are currently stored unencrypted on disk; integrating OS keychain storage is on the roadmap.
- **Built-in MCP Server**: Binds strictly to `127.0.0.1` loopback, validates `Host` and `Origin` headers to prevent DNS rebinding, and supports optional Bearer token authentication stored in `lumir-mcp.json` inside the OS application config directory (outside the Vault).
- **External AI Requests**: Only the selected context/cards and your prompt are sent to the AI provider you configure. No telemetry or analytics are collected by Lumir.
