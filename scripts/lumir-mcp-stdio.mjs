#!/usr/bin/env node
/**
 * Lumir MCP Stdio → Streamable HTTP Bridge (zero external dependencies, Node 20+).
 *
 * For MCP clients that only support `stdio` transport (e.g., older Claude Desktop),
 * this script forwards newline-delimited JSON-RPC 2.0 messages on stdin/stdout
 * directly to Lumir's built-in local Streamable HTTP MCP endpoint.
 *
 * Environment variables:
 *   LUMIR_MCP_URL   - Default: http://127.0.0.1:14410/mcp
 *   LUMIR_MCP_TOKEN - Optional Bearer token if configured in Lumir Settings -> MCP
 */

import readline from 'node:readline';

const endpoint = (process.env.LUMIR_MCP_URL || 'http://127.0.0.1:14410/mcp').trim();
const authToken = (process.env.LUMIR_MCP_TOKEN || '').trim();
let sessionId = null;

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

function writeOut(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    writeOut({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: `Invalid JSON: ${err.message}` },
    });
    return;
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: trimmed,
    });
    const nextSid = res.headers.get('mcp-session-id');
    if (nextSid) sessionId = nextSid;

    if (res.status === 202) {
      return;
    }

    const text = await res.text();
    if (!text.trim()) return;

    if (!res.ok) {
      if (parsed && parsed.id !== undefined) {
        writeOut({
          jsonrpc: '2.0',
          id: parsed.id,
          error: { code: -32000, message: `Lumir MCP HTTP ${res.status}: ${text}` },
        });
      }
      return;
    }

    process.stdout.write(`${text.trim()}\n`);
  } catch (err) {
    if (parsed && parsed.id !== undefined) {
      writeOut({
        jsonrpc: '2.0',
        id: parsed.id,
        error: {
          code: -32002,
          message: `Cannot reach Lumir desktop app at ${endpoint}. Please ensure Lumir is running and MCP is enabled. (${err.message})`,
        },
      });
    }
  }
});
