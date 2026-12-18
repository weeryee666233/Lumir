/**
 * 晶体 AI 本地多会话聊天记录持久化（localStorage + 自动迁移旧 sessionStorage）。
 *
 * 设计原则：
 * - 零服务端、纯本地存储，跨刷新 / 重启保留全部对话记录与已应用的提案状态；
 * - 限制最多保留 50 条历史会话、每条会话最多 80 条消息，避免撑爆存储配额；
 * - 剥离瞬态 `streaming` 标记，所有读写自带容错，坏数据不阻塞界面。
 */

import type { CompanionMessage } from './companion';
import type { AiScopeKind } from './retrieval';

export interface AiChatThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: CompanionMessage[];
  /** proposalId -> 已应用文案（以及可选跳转目标），回看历史时一目了然 */
  appliedProposals: Record<string, AppliedProposalRecord>;
  scope?: AiScopeKind;
  /** 是否已归档 */
  archived?: boolean;
}

export interface AppliedProposalRecord {
  summary: string;
  affectedViewId?: string;
  affectedLibraryId?: string;
  createdCardIds?: string[];
}

export const CHAT_THREADS_STORAGE_KEY = 'crystal_ai_chat_threads_v1';
const LEGACY_SESSION_KEY = 'crystal_ai_companion_thread_v1';
const MAX_THREADS = 50;
const MAX_MESSAGES_PER_THREAD = 80;

let threadSeq = 0;

export function createThreadId(): string {
  threadSeq += 1;
  return `chat_${Date.now().toString(36)}_${threadSeq}_${Math.random().toString(36).slice(2, 5)}`;
}

export function deriveThreadTitle(messages: readonly CompanionMessage[], fallback = '新对话'): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim());
  if (!firstUser) return fallback;
  const cleaned = firstUser.content.replace(/\s+/g, ' ').trim();
  return cleaned.length > 24 ? `${cleaned.slice(0, 24)}…` : cleaned;
}

export function createEmptyThread(scope?: AiScopeKind): AiChatThread {
  const now = Date.now();
  return {
    id: createThreadId(),
    title: '新对话',
    createdAt: now,
    updatedAt: now,
    messages: [],
    appliedProposals: {},
    ...(scope ? { scope } : {}),
  };
}

function getSafeLocalStorage(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function sanitizeMessage(raw: unknown): CompanionMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== 'string' || !item.id.trim() || typeof item.content !== 'string') return null;
  if (item.role !== 'user' && item.role !== 'assistant') return null;
  const createdAt =
    typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now();
  const safeMsg: CompanionMessage = {
    id: item.id,
    role: item.role,
    content: item.content,
    createdAt,
  };
  if (typeof item.prompt === 'string') safeMsg.prompt = item.prompt;
  if (typeof item.model === 'string') safeMsg.model = item.model;
  if (typeof item.warning === 'string') safeMsg.warning = item.warning;
  if (Array.isArray(item.retrievedCards)) {
    safeMsg.retrievedCards = item.retrievedCards.filter(
      (c): c is NonNullable<CompanionMessage['retrievedCards']>[number] =>
        Boolean(c && typeof c === 'object' && typeof (c as Record<string, unknown>).cardId === 'string'),
    );
  }
  if (Array.isArray(item.mentions)) {
    safeMsg.mentions = item.mentions.filter(
      (m): m is NonNullable<CompanionMessage['mentions']>[number] =>
        Boolean(m && typeof m === 'object' && typeof (m as Record<string, unknown>).id === 'string'),
    );
  }
  if (Array.isArray(item.steps)) {
    safeMsg.steps = item.steps.filter(
      (s): s is NonNullable<CompanionMessage['steps']>[number] =>
        Boolean(s && typeof s === 'object' && typeof (s as Record<string, unknown>).label === 'string'),
    );
  }
  if (Array.isArray(item.proposals)) {
    safeMsg.proposals = item.proposals.filter((p) => {
      if (!p || typeof p !== 'object') return false;
      const rec = p as Record<string, unknown>;
      if (typeof rec.id !== 'string' || typeof rec.kind !== 'string' || typeof rec.title !== 'string') return false;
      if (rec.kind === 'create_cards' && !Array.isArray(rec.cards)) return false;
      if (rec.kind === 'organize_cards' && !Array.isArray(rec.moves)) return false;
      if (rec.kind === 'workspace_ops' && !Array.isArray(rec.ops)) return false;
      if (rec.kind === 'manage_tags' && !Array.isArray(rec.ops)) return false;
      return true;
    }) as CompanionMessage['proposals'];
  }
  return safeMsg;
}

function sanitizeAppliedProposals(raw: unknown): Record<string, AppliedProposalRecord> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, AppliedProposalRecord> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof val === 'string') {
      out[key] = { summary: val };
    } else if (val && typeof val === 'object' && typeof (val as Record<string, unknown>).summary === 'string') {
      const rec = val as Record<string, unknown>;
      out[key] = {
        summary: rec.summary as string,
        ...(typeof rec.affectedViewId === 'string' ? { affectedViewId: rec.affectedViewId } : {}),
        ...(typeof rec.affectedLibraryId === 'string' ? { affectedLibraryId: rec.affectedLibraryId } : {}),
        ...(Array.isArray(rec.createdCardIds)
          ? { createdCardIds: rec.createdCardIds.filter((id): id is string => typeof id === 'string') }
          : {}),
      };
    }
  }
  return out;
}

function sanitizeThread(raw: unknown): AiChatThread | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== 'string' || !rec.id) return null;
  const rawMessages = Array.isArray(rec.messages) ? rec.messages : [];
  const messages = rawMessages
    .map(sanitizeMessage)
    .filter((m): m is CompanionMessage => Boolean(m))
    .slice(-MAX_MESSAGES_PER_THREAD);
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now();
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : createdAt;
  const title =
    typeof rec.title === 'string' && rec.title.trim()
      ? rec.title.trim().slice(0, 48)
      : deriveThreadTitle(messages);
  const scope =
    rec.scope === 'current' || rec.scope === 'selected' || rec.scope === 'vault' || rec.scope === 'all'
      ? rec.scope
      : undefined;
  return {
    id: rec.id,
    title,
    createdAt,
    updatedAt,
    messages,
    appliedProposals: sanitizeAppliedProposals(rec.appliedProposals),
    ...(scope ? { scope } : {}),
    ...(rec.archived === true ? { archived: true } : {}),
  };
}

export function sortThreads(threads: readonly AiChatThread[]): AiChatThread[] {
  return [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadChatThreads(storage?: Storage): AiChatThread[] {
  const store = getSafeLocalStorage(storage);
  if (!store) return [];

  try {
    const raw = store.getItem(CHAT_THREADS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return sortThreads(
          parsed
            .map(sanitizeThread)
            .filter((t): t is AiChatThread => Boolean(t && t.messages.length > 0)),
        ).slice(0, MAX_THREADS);
      }
    }
  } catch {
    // 忽略损坏 JSON
  }

  // 自动迁移旧 sessionStorage 单会话记录
  if (!storage && typeof window !== 'undefined') {
    try {
      const legacyRaw = window.sessionStorage.getItem(LEGACY_SESSION_KEY);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw);
        if (Array.isArray(parsed)) {
          const messages = parsed
            .map(sanitizeMessage)
            .filter((m): m is CompanionMessage => Boolean(m));
          if (messages.length > 0) {
            const now = Date.now();
            const migrated: AiChatThread = {
              id: createThreadId(),
              title: deriveThreadTitle(messages),
              createdAt: messages[0]?.createdAt ?? now,
              updatedAt: messages.at(-1)?.createdAt ?? now,
              messages,
              appliedProposals: {},
            };
            saveChatThreads([migrated], store);
            window.sessionStorage.removeItem(LEGACY_SESSION_KEY);
            return [migrated];
          }
        }
      }
    } catch {
      // 忽略迁移异常
    }
  }

  return [];
}

export function saveChatThreads(threads: readonly AiChatThread[], storage?: Storage): void {
  const store = getSafeLocalStorage(storage);
  if (!store) return;

  const cleaned = sortThreads(
    threads
      .filter((t) => t.messages.some((m) => !m.streaming))
      .map((t) => ({
        ...t,
        messages: t.messages.filter((m) => !m.streaming).slice(-MAX_MESSAGES_PER_THREAD),
      })),
  ).slice(0, MAX_THREADS);

  try {
    store.setItem(CHAT_THREADS_STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    // 存储配额不足时逐步降级：先减半会话，再仅保留最近会话并剥离大提案，确保新消息不会静默丢失
    const half = cleaned.length > 1 ? cleaned.slice(0, Math.max(1, Math.floor(cleaned.length / 2))) : cleaned;
    try {
      store.setItem(CHAT_THREADS_STORAGE_KEY, JSON.stringify(half));
      return;
    } catch {
      // 继续降级
    }
    try {
      const compact = cleaned.slice(0, 3).map((t) => ({
        ...t,
        messages: t.messages.slice(-10).map(({ proposals: _p, steps: _s, ...m }) => m),
      }));
      store.setItem(CHAT_THREADS_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // 忽略
    }
  }
}

export function clearChatThreads(storage?: Storage): void {
  const store = getSafeLocalStorage(storage);
  if (!store) return;
  try {
    store.removeItem(CHAT_THREADS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function upsertChatThread(threads: readonly AiChatThread[], next: AiChatThread): AiChatThread[] {
  const filtered = threads.filter((t) => t.id !== next.id);
  return sortThreads([next, ...filtered]).slice(0, MAX_THREADS);
}

export function deleteChatThread(threads: readonly AiChatThread[], threadId: string): AiChatThread[] {
  return threads.filter((t) => t.id !== threadId);
}

export function renameChatThread(
  threads: readonly AiChatThread[],
  threadId: string,
  title: string,
): AiChatThread[] {
  const trimmed = title.trim().slice(0, 48);
  if (!trimmed) return [...threads];
  return threads.map((t) => (t.id === threadId ? { ...t, title: trimmed } : t));
}

export function setChatThreadArchived(
  threads: readonly AiChatThread[],
  threadId: string,
  archived: boolean,
): AiChatThread[] {
  return threads.map((t) => {
    if (t.id !== threadId) return t;
    if (archived) return { ...t, archived: true };
    const { archived: _archived, ...rest } = t;
    void _archived;
    return rest;
  });
}
