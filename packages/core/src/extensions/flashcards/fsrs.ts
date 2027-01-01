/**
 * 纯领域层：FSRS-4.5 间隔重复调度算法 & 全库待复习记忆卡队列。
 *
 * 兼容存储：
 * - 零 schema 变更！每张抽认卡的调度状态以紧凑 JSON 序列化进 `InteractivePayload.state['fsrs_' + itemId]`；
 * - 同时同步写入旧字段 `state['fc_' + itemId] = rating >= 3 ? 'known' : 'review'`，向后兼容旧版卡片进度条。
 */

import { getDbIndex } from '../../domain/dbIndex';
import {
  isInteractiveCard,
  type AppLanguage,
  type CrystalDb,
  type FlashcardItem,
} from '../../domain/types';

export type FsrsRating = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy
export type FsrsState = 'new' | 'learning' | 'review' | 'relearning';

export interface FsrsSchedule {
  state: FsrsState;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  dueAt: number;
  lastReviewedAt: number;
  intervalDays: number;
}

/** FSRS-4.5 标准默认参数权重 */
const W = [
  0.4072, 1.1829, 3.1262, 15.4722,
  7.2102, 0.5316, 1.0651, 0.0234,
  1.616, 0.1544, 1.0824, 1.9813,
  0.0953, 0.2975, 2.2042, 0.2407,
  2.9466, 0.5034, 0.6567,
] as const;

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_INTERVAL_DAYS = 3650;
const TARGET_RETENTION = 0.9;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function initDifficulty(rating: FsrsRating): number {
  return clamp(W[4] - Math.exp(W[5] * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(d: number, rating: FsrsRating): number {
  const delta = d - W[6] * (rating - 3);
  const meanReverted = W[7] * initDifficulty(4) + (1 - W[7]) * delta;
  return clamp(meanReverted, 1, 10);
}

function stabilityToInterval(stability: number): number {
  // 目标保留率 0.9 时，FSRS 幂律衰减公式的反函数恰好约等于 stability 本身
  const factor = (1 / TARGET_RETENTION - 1) * 9;
  return clamp(Math.round(stability * factor), 1, MAX_INTERVAL_DAYS);
}

/** 执行一次 FSRS-4.5 复习调度计算，返回下一状态。 */
export function scheduleFsrsReview(
  prev: FsrsSchedule | null | undefined,
  rating: FsrsRating,
  now: number = Date.now(),
): FsrsSchedule {
  // 首次学习
  if (!prev || prev.state === 'new' || prev.stability <= 0) {
    const s = Math.max(0.1, W[rating - 1]);
    const d = initDifficulty(rating);
    if (rating === 1) {
      return {
        state: 'learning',
        stability: s,
        difficulty: d,
        reps: 1,
        lapses: 0,
        dueAt: now + MIN_MS,
        lastReviewedAt: now,
        intervalDays: 0,
      };
    }
    if (rating === 2) {
      return {
        state: 'learning',
        stability: s,
        difficulty: d,
        reps: 1,
        lapses: 0,
        dueAt: now + 10 * MIN_MS,
        lastReviewedAt: now,
        intervalDays: 0,
      };
    }
    const intervalDays = Math.max(1, stabilityToInterval(s));
    return {
      state: 'review',
      stability: s,
      difficulty: d,
      reps: 1,
      lapses: 0,
      dueAt: now + intervalDays * DAY_MS,
      lastReviewedAt: now,
      intervalDays,
    };
  }

  // 后续复习
  const elapsedDays = Math.max(0, (now - prev.lastReviewedAt) / DAY_MS);
  const retrievability = Math.pow(1 + elapsedDays / (9 * prev.stability), -1);
  const nextD = nextDifficulty(prev.difficulty, rating);

  if (rating === 1) {
    // 遗忘：稳定性重置衰减，进入重学态（5 分钟后再测）
    const nextS = clamp(
      W[11] *
        Math.pow(prev.difficulty, -W[12]) *
        (Math.pow(prev.stability + 1, W[13]) - 1) *
        Math.exp(W[14] * (1 - retrievability)),
      0.1,
      prev.stability,
    );
    return {
      state: 'relearning',
      stability: Math.round(nextS * 100) / 100,
      difficulty: Math.round(nextD * 100) / 100,
      reps: prev.reps + 1,
      lapses: prev.lapses + 1,
      dueAt: now + 5 * MIN_MS,
      lastReviewedAt: now,
      intervalDays: 0,
    };
  }

  const hardPenalty = rating === 2 ? W[15] : 1;
  const easyBonus = rating === 4 ? W[16] : 1;
  const growth =
    Math.exp(W[8]) *
    (11 - prev.difficulty) *
    Math.pow(prev.stability, -W[9]) *
    (Math.exp(W[10] * (1 - retrievability)) - 1) *
    hardPenalty *
    easyBonus;
  const rawNextS = prev.stability * (1 + Math.max(0.05, growth));
  const nextS = clamp(Math.round(rawNextS * 100) / 100, 0.2, MAX_INTERVAL_DAYS);

  // 确保同状态下间隔满足 Easy >= Good >= Hard 的单调直觉
  const baseInterval = stabilityToInterval(nextS);
  const intervalDays =
    rating === 2
      ? clamp(Math.max(1, Math.round(baseInterval * 0.85)), 1, MAX_INTERVAL_DAYS)
      : rating === 4
        ? clamp(Math.max(2, Math.round(baseInterval * 1.18)), 1, MAX_INTERVAL_DAYS)
        : clamp(Math.max(1, baseInterval), 1, MAX_INTERVAL_DAYS);

  return {
    state: 'review',
    stability: nextS,
    difficulty: Math.round(nextD * 100) / 100,
    reps: prev.reps + 1,
    lapses: prev.lapses,
    dueAt: now + intervalDays * DAY_MS,
    lastReviewedAt: now,
    intervalDays,
  };
}

export function formatFsrsInterval(
  dueAt: number,
  now: number,
  lang: AppLanguage = 'zh',
): string {
  const diffMs = Math.max(MIN_MS, dueAt - now);
  const mins = Math.round(diffMs / MIN_MS);
  if (mins < 60) {
    return lang === 'en' ? `${mins}m` : `${mins} 分钟`;
  }
  const hours = Math.round(diffMs / (60 * MIN_MS));
  if (hours < 24) {
    return lang === 'en' ? `${hours}h` : `${hours} 小时`;
  }
  const days = Math.round(diffMs / DAY_MS);
  if (days < 30) {
    return lang === 'en' ? `${days}d` : `${days} 天`;
  }
  if (days < 365) {
    const months = Math.round((days / 30) * 10) / 10;
    return lang === 'en' ? `${months}mo` : `${months} 个月`;
  }
  const years = Math.round((days / 365) * 10) / 10;
  return lang === 'en' ? `${years}y` : `${years} 年`;
}

export function previewFsrsIntervals(
  prev: FsrsSchedule | null | undefined,
  now: number = Date.now(),
  lang: AppLanguage = 'zh',
): Record<FsrsRating, { label: string; dueAt: number; intervalDays: number }> {
  const ratings: FsrsRating[] = [1, 2, 3, 4];
  const out = {} as Record<FsrsRating, { label: string; dueAt: number; intervalDays: number }>;
  for (const r of ratings) {
    const next = scheduleFsrsReview(prev, r, now);
    out[r] = {
      label: formatFsrsInterval(next.dueAt, now, lang),
      dueAt: next.dueAt,
      intervalDays: next.intervalDays,
    };
  }
  return out;
}

export function readFsrsFromWidgetState(
  state: Record<string, number | string> | undefined,
  itemId: string,
): FsrsSchedule | null {
  if (!state) return null;
  const raw = state[`fsrs_${itemId}`];
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FsrsSchedule>;
    if (
      typeof parsed.stability === 'number' &&
      typeof parsed.difficulty === 'number' &&
      typeof parsed.dueAt === 'number'
    ) {
      return {
        state:
          parsed.state === 'learning' ||
          parsed.state === 'review' ||
          parsed.state === 'relearning'
            ? parsed.state
            : 'new',
        stability: parsed.stability,
        difficulty: parsed.difficulty,
        reps: typeof parsed.reps === 'number' ? parsed.reps : 0,
        lapses: typeof parsed.lapses === 'number' ? parsed.lapses : 0,
        dueAt: parsed.dueAt,
        lastReviewedAt: typeof parsed.lastReviewedAt === 'number' ? parsed.lastReviewedAt : 0,
        intervalDays: typeof parsed.intervalDays === 'number' ? parsed.intervalDays : 0,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function writeFsrsToWidgetState(
  state: Record<string, number | string> | undefined,
  itemId: string,
  next: FsrsSchedule,
  rating: FsrsRating,
): Record<string, number | string> {
  return {
    ...(state ?? {}),
    [`fc_${itemId}`]: rating >= 3 ? 'known' : 'review',
    [`fsrs_${itemId}`]: JSON.stringify(next),
  };
}

export interface DueFlashcardEntry {
  deckCardId: string;
  deckTitle: string;
  libraryId: string;
  item: FlashcardItem;
  schedule: FsrsSchedule | null;
  isNew: boolean;
  isDue: boolean;
}

export function selectAllFlashcards(
  db: CrystalDb,
  now: number = Date.now(),
): DueFlashcardEntry[] {
  const idx = getDbIndex(db);
  const entries: DueFlashcardEntry[] = [];
  for (const card of idx.visibleCards) {
    if (!isInteractiveCard(card) || card.payload.widgetType !== 'flashcard_deck') continue;
    const deckCards = card.payload.customConfig?.deck?.cards ?? [];
    for (const item of deckCards) {
      const schedule = readFsrsFromWidgetState(card.payload.state, item.id);
      const isNew = !schedule || schedule.state === 'new';
      const isDue = isNew || schedule.dueAt <= now;
      entries.push({
        deckCardId: card.id,
        deckTitle: card.payload.title || '抽认卡组',
        libraryId: card.libraryId,
        item,
        schedule,
        isNew,
        isDue,
      });
    }
  }
  return entries;
}

export function selectDueFlashcards(
  db: CrystalDb,
  now: number = Date.now(),
): DueFlashcardEntry[] {
  const due = selectAllFlashcards(db, now).filter((entry) => entry.isDue);
  // 逾期复习卡优先，新卡其次，按到期时间升序
  due.sort((a, b) => {
    if (a.isNew !== b.isNew) return a.isNew ? 1 : -1;
    const dueA = a.schedule?.dueAt ?? 0;
    const dueB = b.schedule?.dueAt ?? 0;
    return dueA - dueB;
  });
  return due;
}

export function countDueFlashcards(db: CrystalDb, now: number = Date.now()): number {
  return selectDueFlashcards(db, now).length;
}
