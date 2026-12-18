/**
 * 统一多协议 LLM 接口层：支持 OpenAI（及所有 OpenAI 兼容接口）、Claude（Anthropic Messages API）与 DeepSeek。
 *
 * 设计要点：
 * - 零新增依赖，全部基于标准 `fetch` + `ReadableStream` SSE 解析；
 * - 兼容用户填各种形式的 Base URL（带/不带 `/v1`、带/不带末尾路径均自动规整）；
 * - 统一抽象普通对话、流式输出（onTextDelta）与 Tool Calling（函数调用），屏蔽 OpenAI / Claude 协议差异；
 * - 所有超时、中止、非 2xx 错误都转成可读的中文 `CraftsmanError`。
 */

import type { AiPrefs, AiProviderMode, AiProviderProfile, RemoteAiProviderMode } from '@/domain/types';
import { CraftsmanError } from './types';

export interface ProviderPreset {
  mode: AiProviderMode;
  label: string;
  shortLabel: string;
  defaultBaseUrl: string;
  defaultModel: string;
  keyPlaceholder: string;
  suggestedModels: readonly string[];
  description: string;
}

export const AI_PROVIDER_PRESETS: Record<AiProviderMode, ProviderPreset> = {
  local: {
    mode: 'local',
    label: '本地引擎',
    shortLabel: '本地',
    defaultBaseUrl: '',
    defaultModel: 'local-crystal',
    keyPlaceholder: '',
    suggestedModels: [],
    description: '离线可用，支持本地关键词检索、基础拆卡与确定性工匠规则。',
  },
  openai: {
    mode: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    keyPlaceholder: 'sk-…',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
    description: '支持 OpenAI 官方接口，以及任意 OpenAI 兼容中转、Kimi、通义千问、Gemini 或本地 Ollama。',
  },
  claude: {
    mode: 'claude',
    label: 'Claude',
    shortLabel: 'Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    keyPlaceholder: 'sk-ant-…',
    suggestedModels: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022'],
    description: '使用 Anthropic Messages API，原生支持浏览器直连与中转代理。',
  },
  deepseek: {
    mode: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    keyPlaceholder: 'sk-…',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    description: '使用 DeepSeek 官方接口（支持 DeepSeek-R1 推理思考流，也支持自定义中转地址）。',
  },
  ollama: {
    mode: 'ollama',
    label: 'Ollama / 本地模型',
    shortLabel: 'Ollama',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    keyPlaceholder: '本地部署无需填写（可留空）',
    suggestedModels: ['qwen2.5:7b', 'deepseek-r1:8b', 'llama3.2', 'gemma3:4b'],
    description: '零密钥直连本机 Ollama / LM Studio / vLLM 等 OpenAI 兼容本地大模型，数据完全不出本机。',
  },
};

function isLocalLoopbackUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

function isBlockedMetadataHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (clean === 'metadata.google.internal' || clean === 'metadata.goog') return true;
  if (clean === '169.254.169.254' || clean.startsWith('169.254.')) return true;
  if (clean === 'fd00:ec2::254' || clean.startsWith('fe80:')) return true;
  if (clean.startsWith('::ffff:169.254.')) return true;
  return false;
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return (error as { name?: unknown }).name === 'AbortError';
}

export function providerPresetOf(mode: AiProviderMode): ProviderPreset {
  return AI_PROVIDER_PRESETS[mode] ?? AI_PROVIDER_PRESETS.local;
}

export function getProviderProfile(
  settings: AiPrefs | undefined,
  mode: RemoteAiProviderMode,
): AiProviderProfile {
  const preset = AI_PROVIDER_PRESETS[mode];
  const saved = settings?.profiles?.[mode];
  if (settings && settings.mode === mode) {
    return {
      apiKey: settings.apiKey ?? saved?.apiKey ?? '',
      model: settings.model?.trim() || saved?.model?.trim() || preset.defaultModel,
      baseUrl: settings.baseUrl ?? saved?.baseUrl ?? '',
    };
  }
  return {
    apiKey: saved?.apiKey ?? '',
    model: saved?.model?.trim() || preset.defaultModel,
    baseUrl: saved?.baseUrl ?? '',
  };
}

export function isProviderModeConfigured(
  settings: AiPrefs | undefined,
  mode: AiProviderMode,
): boolean {
  if (mode === 'local' || mode === 'ollama') return true;
  const profile = getProviderProfile(settings, mode);
  return Boolean(profile.apiKey.trim()) || isLocalLoopbackUrl(profile.baseUrl);
}

/**
 * 合并 AI 配置更新，自动维护 `profiles` 中各提供方的独立凭据缓存：
 * - 切换 `mode` 时保存当前远程 provider 的 key/model/baseUrl，并无缝恢复目标 provider 之前填好的配置；
 * - 修改 `apiKey`/`model`/`baseUrl` 时同步写回当前远程 provider 的 profile。
 */
export function mergeAiPrefsWithProfiles(
  current: AiPrefs,
  patch: Partial<AiPrefs>,
): AiPrefs {
  const profiles: Partial<Record<RemoteAiProviderMode, AiProviderProfile>> = {
    ...(current.profiles ?? {}),
    ...(patch.profiles ?? {}),
  };

  if (current.mode !== 'local') {
    profiles[current.mode] = {
      apiKey: current.apiKey,
      model: current.model || AI_PROVIDER_PRESETS[current.mode].defaultModel,
      baseUrl: current.baseUrl ?? '',
    };
  }

  const nextMode = patch.mode ?? current.mode;
  const switchingMode = patch.mode !== undefined && patch.mode !== current.mode;

  if (nextMode === 'local') {
    const next: AiPrefs = {
      ...current,
      ...patch,
      mode: 'local',
      ...(Object.keys(profiles).length > 0 ? { profiles } : {}),
    };
    return next;
  }

  const preset = AI_PROVIDER_PRESETS[nextMode];
  const targetSaved = profiles[nextMode];

  const apiKey =
    patch.apiKey !== undefined
      ? patch.apiKey
      : switchingMode
        ? (targetSaved?.apiKey ?? '')
        : current.apiKey;

  const model =
    patch.model !== undefined
      ? patch.model
      : switchingMode
        ? (targetSaved?.model?.trim() || preset.defaultModel)
        : (current.model || preset.defaultModel);

  const baseUrl =
    patch.baseUrl !== undefined
      ? patch.baseUrl
      : switchingMode
        ? (targetSaved?.baseUrl ?? '')
        : (current.baseUrl ?? '');

  profiles[nextMode] = { apiKey, model, baseUrl };

  return {
    ...current,
    ...patch,
    mode: nextMode,
    apiKey,
    model,
    baseUrl,
    profiles,
  };
}

export function isRemoteAiConfigured(settings: AiPrefs | undefined): boolean {
  if (!settings || settings.mode === 'local') return false;
  if (settings.mode === 'ollama') return true;
  return Boolean(settings.apiKey.trim()) || isLocalLoopbackUrl(settings.baseUrl);
}

export function providerDisplayName(settings: AiPrefs | undefined): string {
  if (!settings || settings.mode === 'local') return '本地引擎';
  const preset = providerPresetOf(settings.mode);
  const model = settings.model.trim() || preset.defaultModel;
  return `${preset.shortLabel} · ${model}`;
}

export function providerModelId(settings: AiPrefs): string {
  if (settings.mode === 'local') return 'local-crystal';
  const preset = providerPresetOf(settings.mode);
  return `${settings.mode}:${settings.model.trim() || preset.defaultModel}`;
}

// ---------------------------------------------------------------------------
// URL 规整
// ---------------------------------------------------------------------------

/**
 * 规整最终请求路径：
 * - OpenAI / DeepSeek: 保证落在 `.../chat/completions`（缺 `/v1` 时按常见默认补齐）
 * - Claude: 保证落在 `.../messages`
 */
export function resolveProviderEndpoint(mode: Exclude<AiProviderMode, 'local'>, rawBaseUrl?: string): string {
  const fallback = AI_PROVIDER_PRESETS[mode].defaultBaseUrl;
  const candidate = (rawBaseUrl?.trim() || fallback).trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new CraftsmanError(`无效的接口地址：${candidate}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CraftsmanError(`接口地址仅支持 http 或 https 协议：${candidate}`);
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new CraftsmanError('安全限制：不允许访问链路本地或云元数据接口地址');
  }

  const pathname = parsed.pathname.replace(/\/+$/, '');
  let nextPath: string;
  if (mode === 'claude') {
    if (/\/messages$/i.test(pathname)) nextPath = pathname;
    else if (/\/v\d+$/i.test(pathname)) nextPath = `${pathname}/messages`;
    else nextPath = `${pathname}/v1/messages`;
  } else if (/\/chat\/completions$/i.test(pathname)) {
    nextPath = pathname;
  } else if (/\/v\d+(?:alpha\d*|beta\d*)?$/i.test(pathname) || /\/openai$/i.test(pathname)) {
    nextPath = `${pathname}/chat/completions`;
  } else {
    nextPath = `${pathname}/v1/chat/completions`;
  }

  return `${parsed.origin}${nextPath}${parsed.search}`;
}

// ---------------------------------------------------------------------------
// 统一对话与 Tool Calling 类型
// ---------------------------------------------------------------------------

export interface ProviderToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export type ProviderMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ProviderToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface ProviderChatRequest {
  settings: AiPrefs;
  messages: ProviderMessage[];
  tools?: ProviderToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  stream?: boolean;
  onTextDelta?: (delta: string) => void;
  /** 推理模型思考流回调（DeepSeek Reasoner / Claude Extended Thinking / Ollama R1） */
  onReasoningDelta?: (delta: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ProviderChatResponse {
  content: string;
  reasoning?: string;
  toolCalls: ProviderToolCall[];
  model: string;
}

// ---------------------------------------------------------------------------
// 超时与错误辅助
// ---------------------------------------------------------------------------

function createTimeoutController(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void; isTimedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function readErrorDetail(response: Response): Promise<string> {
  let detail = `${response.status}`;
  try {
    const text = await response.text();
    if (!text) return detail;
    try {
      const json = JSON.parse(text) as { error?: { message?: string }; message?: string };
      const msg = json.error?.message ?? json.message;
      if (msg) detail = `${response.status} ${msg}`;
      else detail = `${response.status} ${text.slice(0, 160)}`;
    } catch {
      detail = `${response.status} ${text.slice(0, 160)}`;
    }
  } catch {
    // 忽略读取失败
  }
  return detail;
}

async function consumeSseLines(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) continue;
        if (trimmed.startsWith('data:')) {
          const data = trimmed.slice(5).trim();
          if (data) onData(data);
        }
      }
    }
    const tail = (buffer + decoder.decode()).trim();
    if (tail.startsWith('data:')) {
      const data = tail.slice(5).trim();
      if (data) onData(data);
    }
  } finally {
    reader.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// OpenAI / DeepSeek 协议实现
// ---------------------------------------------------------------------------

interface OpenAiChoiceMessage {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface OpenAiStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

function toOpenAiMessages(messages: ProviderMessage[]): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: msg.content,
      };
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.argumentsJson },
        })),
      };
    }
    return { role: msg.role, content: msg.content };
  });
}

async function callOpenAiCompatible(req: ProviderChatRequest): Promise<ProviderChatResponse> {
  const mode: Exclude<AiProviderMode, 'local' | 'claude'> =
    req.settings.mode === 'openai' || req.settings.mode === 'ollama' ? req.settings.mode : 'deepseek';
  const preset = AI_PROVIDER_PRESETS[mode];
  const apiKey = req.settings.apiKey.trim();
  const endpoint = resolveProviderEndpoint(mode, req.settings.baseUrl);
  const keyOptional = mode === 'ollama' || isLocalLoopbackUrl(endpoint);
  if (!apiKey && !keyOptional) throw new CraftsmanError(`未填写 ${preset.label} API Key`);

  const model = req.settings.model.trim() || preset.defaultModel;
  const fetchImpl = req.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const { signal, cleanup, isTimedOut } = createTimeoutController(req.signal, req.timeoutMs ?? 90_000);
  const wantsStream = Boolean(req.stream && (req.onTextDelta || req.onReasoningDelta));

  const isOpenAiReasoning = /^(o1|o3|o4)(?:$|[-_])/i.test(model);
  const tokenLimit = req.maxTokens ?? 4096;
  const payload: Record<string, unknown> = {
    model,
    messages: toOpenAiMessages(req.messages),
    ...(isOpenAiReasoning ? { max_completion_tokens: tokenLimit } : { max_tokens: tokenLimit }),
    stream: wantsStream,
  };
  // 部分推理模型（如 o3-mini / deepseek-reasoner）不支持自定义 temperature
  if (typeof req.temperature === 'number' && !/^(o1|o3|o4|deepseek-reasoner)/i.test(model)) {
    payload.temperature = req.temperature;
  }
  if (req.jsonMode) {
    payload.response_format = { type: 'json_object' };
  }
  if (req.tools && req.tools.length > 0) {
    payload.tools = req.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    payload.tool_choice = 'auto';
  }

  let response: Response;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    cleanup();
    if (isAbortLikeError(error)) {
      throw new CraftsmanError(isTimedOut() ? '请求超时，请检查网络或接口地址' : '已停止生成');
    }
    throw new CraftsmanError(`网络请求失败：${error instanceof Error ? error.message : String(error)}`);
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    cleanup();
    throw new CraftsmanError(`${preset.label} 返回错误：${detail}`);
  }

  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (wantsStream && response.body && contentType.includes('text/event-stream')) {
      let fullText = '';
      let fullReasoning = '';
      const toolBuilders = new Map<number, { id: string; name: string; args: string }>();
      const toolIdToIdx = new Map<string, number>();
      let nextSyntheticIdx = 0;

      await consumeSseLines(response.body, (data) => {
        if (data === '[DONE]') return;
        let parsed: OpenAiStreamChunk & { error?: { message?: string } | string };
        try {
          parsed = JSON.parse(data) as OpenAiStreamChunk & { error?: { message?: string } | string };
        } catch {
          // 忽略单个损坏的分片
          return;
        }
        if (parsed.error) {
          const msg = typeof parsed.error === 'string'
            ? parsed.error
            : parsed.error.message || JSON.stringify(parsed.error);
          throw new CraftsmanError(`${preset.label} 流式返回错误：${msg}`);
        }
        const delta = parsed.choices?.[0]?.delta;
        if (!delta) return;
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          fullReasoning += delta.reasoning_content;
          req.onReasoningDelta?.(delta.reasoning_content);
        }
        if (typeof delta.content === 'string' && delta.content) {
          fullText += delta.content;
          req.onTextDelta?.(delta.content);
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const part of delta.tool_calls) {
            let idx: number;
            if (typeof part.index === 'number' && Number.isInteger(part.index) && part.index >= 0) {
              idx = part.index;
              if (idx >= nextSyntheticIdx) nextSyntheticIdx = idx + 1;
              if (part.id) toolIdToIdx.set(part.id, idx);
            } else if (part.id && toolIdToIdx.has(part.id)) {
              idx = toolIdToIdx.get(part.id)!;
            } else if (part.id) {
              idx = nextSyntheticIdx++;
              toolIdToIdx.set(part.id, idx);
            } else {
              idx = Math.max(0, nextSyntheticIdx - 1);
            }
            const existing = toolBuilders.get(idx) ?? {
              id: part.id || `call_${idx}`,
              name: '',
              args: '',
            };
            if (part.id) existing.id = part.id;
            if (part.function?.name) existing.name += part.function.name;
            if (part.function?.arguments) existing.args += part.function.arguments;
            toolBuilders.set(idx, existing);
          }
        }
      });

      const toolCalls: ProviderToolCall[] = [...toolBuilders.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, item]) => ({
          id: item.id,
          name: item.name,
          argumentsJson: item.args || '{}',
        }))
        .filter((item) => Boolean(item.name));

      return {
        content: fullText,
        ...(fullReasoning ? { reasoning: fullReasoning } : {}),
        toolCalls,
        model: `${mode}:${model}`,
      };
    }

    const body = (await response.json()) as {
      choices?: Array<{ message?: OpenAiChoiceMessage }>;
    };
    const message = body.choices?.[0]?.message;
    const content = typeof message?.content === 'string' ? message.content : '';
    const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content : '';
    if (reasoning && req.onReasoningDelta) req.onReasoningDelta(reasoning);
    if (content && req.onTextDelta) req.onTextDelta(content);
    const toolCalls: ProviderToolCall[] = (message?.tool_calls ?? [])
      .map((call, idx) => ({
        id: call.id || `call_${idx}`,
        name: call.function?.name ?? '',
        argumentsJson: call.function?.arguments ?? '{}',
      }))
      .filter((call) => Boolean(call.name));

    return {
      content,
      ...(reasoning ? { reasoning } : {}),
      toolCalls,
      model: `${mode}:${model}`,
    };
  } catch (error) {
    if (error instanceof CraftsmanError) throw error;
    if (isAbortLikeError(error)) {
      throw new CraftsmanError(isTimedOut() ? '响应超时' : '已停止生成');
    }
    throw new CraftsmanError(`解析响应失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    cleanup();
  }
}

// ---------------------------------------------------------------------------
// Claude (Anthropic Messages API) 协议实现
// ---------------------------------------------------------------------------

interface ClaudeContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

export function toClaudeMessages(messages: ProviderMessage[]): {
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>;
} {
  const systemParts: string[] = [];
  const out: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content.trim());
      continue;
    }
    if (msg.role === 'user') {
      const text = msg.content || ' ';
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user') {
        if (Array.isArray(prev.content)) {
          prev.content.push({ type: 'text', text });
        } else {
          prev.content = `${String(prev.content ?? '')}\n\n${text}`;
        }
      } else {
        out.push({ role: 'user', content: text });
      }
      continue;
    }
    if (msg.role === 'assistant') {
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        const blocks: Array<Record<string, unknown>> = [];
        if (msg.content.trim()) blocks.push({ type: 'text', text: msg.content });
        for (const call of msg.toolCalls) {
          let input: Record<string, unknown> = {};
          try {
            const parsed = JSON.parse(call.argumentsJson) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              input = parsed as Record<string, unknown>;
            }
          } catch {
            input = {};
          }
          blocks.push({ type: 'tool_use', id: call.id, name: call.name, input });
        }
        out.push({ role: 'assistant', content: blocks });
      } else {
        out.push({ role: 'assistant', content: msg.content || ' ' });
      }
      continue;
    }
    if (msg.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId,
        content: msg.content,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user') {
        if (Array.isArray(prev.content)) {
          prev.content.push(block);
        } else {
          prev.content = [{ type: 'text', text: String(prev.content ?? ' ') }, block];
        }
      } else {
        out.push({ role: 'user', content: [block] });
      }
    }
  }

  // Anthropic Messages API 要求首条消息必须是 user
  while (out.length > 0 && out[0].role === 'assistant') {
    out.shift();
  }

  return { system: systemParts.join('\n\n'), messages: out };
}

async function callClaudeMessages(req: ProviderChatRequest): Promise<ProviderChatResponse> {
  const preset = AI_PROVIDER_PRESETS.claude;
  const apiKey = req.settings.apiKey.trim();
  const endpoint = resolveProviderEndpoint('claude', req.settings.baseUrl);
  const keyOptional = isLocalLoopbackUrl(endpoint);
  if (!apiKey && !keyOptional) throw new CraftsmanError('未填写 Claude API Key');

  const model = req.settings.model.trim() || preset.defaultModel;
  const fetchImpl = req.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const { signal, cleanup, isTimedOut } = createTimeoutController(req.signal, req.timeoutMs ?? 45_000);
  const wantsStream = Boolean(req.stream && (req.onTextDelta || req.onReasoningDelta));

  const { system, messages } = toClaudeMessages(req.messages);
  const payload: Record<string, unknown> = {
    model,
    max_tokens: req.maxTokens ?? 1800,
    messages,
    stream: wantsStream,
  };
  if (system) payload.system = system;
  if (typeof req.temperature === 'number') payload.temperature = req.temperature;
  if (req.tools && req.tools.length > 0) {
    payload.tools = req.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    cleanup();
    if (isAbortLikeError(error)) {
      throw new CraftsmanError(isTimedOut() ? '请求超时，请检查网络或接口地址' : '已停止生成');
    }
    throw new CraftsmanError(`网络请求失败：${error instanceof Error ? error.message : String(error)}`);
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    cleanup();
    throw new CraftsmanError(`Claude 返回错误：${detail}`);
  }

  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (wantsStream && response.body && contentType.includes('text/event-stream')) {
      let fullText = '';
      let fullReasoning = '';
      const toolBuilders = new Map<number, { id: string; name: string; json: string }>();

      await consumeSseLines(response.body, (data) => {
        let event: {
          type?: string;
          index?: number;
          error?: { message?: string; type?: string };
          content_block?: { type?: string; id?: string; name?: string; text?: string };
          delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
        };
        try {
          event = JSON.parse(data) as typeof event;
        } catch {
          // 忽略无法解析的 SSE 事件
          return;
        }
        if (event.type === 'error') {
          const msg = event.error?.message || event.error?.type || '流式传输中断';
          throw new CraftsmanError(`Claude 流式返回错误：${msg}`);
        }
        if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
          const idx = event.index ?? toolBuilders.size;
          toolBuilders.set(idx, {
            id: event.content_block.id || `tool_${idx}`,
            name: event.content_block.name || '',
            json: '',
          });
        } else if (event.type === 'content_block_delta') {
          if (event.delta?.type === 'thinking_delta' && event.delta.thinking) {
            fullReasoning += event.delta.thinking;
            req.onReasoningDelta?.(event.delta.thinking);
          } else if (event.delta?.type === 'text_delta' && event.delta.text) {
            fullText += event.delta.text;
            req.onTextDelta?.(event.delta.text);
          } else if (event.delta?.type === 'input_json_delta' && typeof event.delta.partial_json === 'string') {
            const idx = event.index ?? 0;
            const builder = toolBuilders.get(idx);
            if (builder) builder.json += event.delta.partial_json;
          }
        }
      });

      const toolCalls: ProviderToolCall[] = [...toolBuilders.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, item]) => ({
          id: item.id,
          name: item.name,
          argumentsJson: item.json.trim() || '{}',
        }))
        .filter((item) => Boolean(item.name));

      return {
        content: fullText,
        ...(fullReasoning ? { reasoning: fullReasoning } : {}),
        toolCalls,
        model: `claude:${model}`,
      };
    }

    const body = (await response.json()) as { content?: ClaudeContentBlock[] };
    const blocks = Array.isArray(body.content) ? body.content : [];
    let text = '';
    const toolCalls: ProviderToolCall[] = [];
    for (const block of blocks) {
      if (block.type === 'text' && typeof block.text === 'string') {
        text += block.text;
      } else if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id || `tool_${toolCalls.length}`,
          name: block.name,
          argumentsJson: JSON.stringify(block.input ?? {}),
        });
      }
    }
    if (text && req.onTextDelta) req.onTextDelta(text);
    return { content: text, toolCalls, model: `claude:${model}` };
  } catch (error) {
    if (error instanceof CraftsmanError) throw error;
    if (isAbortLikeError(error)) {
      throw new CraftsmanError(isTimedOut() ? '响应超时' : '已停止生成');
    }
    throw new CraftsmanError(`解析 Claude 响应失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    cleanup();
  }
}

// ---------------------------------------------------------------------------
// 统一入口与连通性测试
// ---------------------------------------------------------------------------

export async function callProviderChat(req: ProviderChatRequest): Promise<ProviderChatResponse> {
  if (req.settings.mode === 'local') {
    throw new CraftsmanError('当前为本地引擎模式');
  }
  if (req.settings.mode === 'claude') {
    return callClaudeMessages(req);
  }
  return callOpenAiCompatible(req);
}

export async function testProviderConnection(
  settings: AiPrefs,
  fetchImpl?: typeof fetch,
): Promise<{ ok: true; latencyMs: number; model: string }> {
  if (settings.mode === 'local') {
    return { ok: true, latencyMs: 0, model: 'local-crystal' };
  }
  const start = Date.now();
  const res = await callProviderChat({
    settings,
    messages: [{ role: 'user', content: '回复 OK 两个字母即可。' }],
    maxTokens: 16,
    temperature: 0,
    timeoutMs: 15_000,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  return { ok: true, latencyMs: Date.now() - start, model: res.model };
}
