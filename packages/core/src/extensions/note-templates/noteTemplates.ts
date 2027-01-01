/**
 * 可复用文档模板库（Note Templates）：
 * - 内置 6 套高频知识工作模板（每日笔记 / 会议纪要 / 论文精读 / 技术方案 RFC / 周度复盘 / 常青概念卡）；
 * - 支持动态变量替换：`{{date}}` / `{{time}}` / `{{datetime}}` / `{{weekday}}` / `{{year}}` / `{{month}}` / `{{title}}`；
 * - 支持用户自定义模板 CRUD 与指定「每日笔记默认模板」（localStorage 持久化，纯本地零 schema 变更）。
 */

import type { AppLanguage, CardPropertyValue } from '../../domain/types';

export type NoteTemplateCategory = 'daily' | 'work' | 'study' | 'writing' | 'custom';

export interface NoteTemplate {
  id: string;
  title: string;
  titleEn?: string;
  icon: string;
  description: string;
  descriptionEn?: string;
  category: NoteTemplateCategory;
  markdown: string;
  defaultProperties?: Record<string, CardPropertyValue>;
  isBuiltin?: boolean;
  createdAt?: number;
}

export const NOTE_TEMPLATE_CATEGORY_LABELS: Record<
  NoteTemplateCategory,
  { zh: string; en: string }
> = {
  daily: { zh: '日常记录', en: 'Daily' },
  work: { zh: '工作协作', en: 'Work' },
  study: { zh: '阅读研究', en: 'Study' },
  writing: { zh: '写作沉淀', en: 'Writing' },
  custom: { zh: '我的模板', en: 'Custom' },
};

export const BUILTIN_NOTE_TEMPLATES: readonly NoteTemplate[] = [
  {
    id: 'tpl_daily',
    title: '每日笔记',
    titleEn: 'Daily Note',
    icon: '📅',
    description: '今日聚焦待办、随记灵感与晚间复盘结构',
    descriptionEn: 'Daily focus tasks, quick notes, and evening reflection',
    category: 'daily',
    isBuiltin: true,
    defaultProperties: { status: '进行中' },
    markdown: [
      '# {{date}} {{weekday}}',
      '',
      '## 今日聚焦',
      '- [ ] ',
      '- [ ] ',
      '- [ ] ',
      '',
      '## 随记与灵感',
      '- ',
      '',
      '## 今日复盘',
      '- **做得好的**：',
      '- **可改进的**：',
      '- **明日衔接**：',
      '',
      '#每日日记',
    ].join('\n'),
  },
  {
    id: 'tpl_meeting',
    title: '会议纪要',
    titleEn: 'Meeting Notes',
    icon: '🤝',
    description: '参会背景、核心议题、关键决策与可追踪行动项',
    descriptionEn: 'Attendees, agenda, key decisions, and action items',
    category: 'work',
    isBuiltin: true,
    defaultProperties: { status: '进行中', priority: '中' },
    markdown: [
      '# {{title}} 会议纪要',
      '',
      '> 日期：{{datetime}} ｜ 参会人： ｜ 主持人：',
      '',
      '## 核心议题',
      '1. ',
      '2. ',
      '',
      '## 关键决策',
      '- ',
      '',
      '## 行动项（Action Items）',
      '- [ ] @负责人：事项描述（截止时间）',
      '',
      '## 待确认问题',
      '- ',
      '',
      '#会议纪要',
    ].join('\n'),
  },
  {
    id: 'tpl_paper',
    title: '论文与书摘精读',
    titleEn: 'Paper & Book Note',
    icon: '🔬',
    description: '问题动机、方法直觉、关键结论、局限与启发',
    descriptionEn: 'Motivation, core method, key findings, limits, and takeaways',
    category: 'study',
    isBuiltin: true,
    defaultProperties: { status: '进行中' },
    markdown: [
      '# {{title}}',
      '',
      '> 作者 / 来源： ｜ 年份： ｜ 记录日期：{{date}}',
      '',
      '## 一句话总结',
      '',
      '## 核心问题与动机',
      '- 解决什么痛点：',
      '- 现有方法的瓶颈：',
      '',
      '## 方法直觉与关键创新',
      '- ',
      '',
      '## 关键实验 / 证据',
      '- ',
      '',
      '## 局限性与我的启发',
      '- 隐含假设 / 局限：',
      '- 可迁移到我的问题：',
      '',
      '#精读',
    ].join('\n'),
  },
  {
    id: 'tpl_rfc',
    title: '技术方案 RFC',
    titleEn: 'Technical RFC',
    icon: '📐',
    description: '背景目标、方案对比表、风险缓解与落地计划',
    descriptionEn: 'Context, options matrix, risks, and rollout plan',
    category: 'work',
    isBuiltin: true,
    defaultProperties: { status: '待开始', priority: '高' },
    markdown: [
      '# RFC：{{title}}',
      '',
      '> 创建于：{{date}} ｜ 状态：草稿',
      '',
      '## 背景与目标',
      '- **背景**：',
      '- **目标**：',
      '- **非目标（Out of Scope）**：',
      '',
      '## 方案对比',
      '| 维度 | 方案 A | 方案 B |',
      '| --- | --- | --- |',
      '| 核心思路 | | |',
      '| 实现成本 | | |',
      '| 长期风险 | | |',
      '',
      '## 推荐方案与里程碑',
      '- [ ] 阶段 1：最小原型验证',
      '- [ ] 阶段 2：补齐测试与边界处理',
      '',
      '## 风险与回滚策略',
      '- ',
      '',
      '#方案设计',
    ].join('\n'),
  },
  {
    id: 'tpl_weekly',
    title: '周度复盘',
    titleEn: 'Weekly Review',
    icon: '🗓️',
    description: '本周成果、阻塞踩坑、认知沉淀与下周 Top 3',
    descriptionEn: 'Wins, lessons learned, blockers, and next week priorities',
    category: 'daily',
    isBuiltin: true,
    defaultProperties: { status: '进行中' },
    markdown: [
      '# 周度复盘（{{date}}）',
      '',
      '## 本周核心成果',
      '1. ',
      '2. ',
      '3. ',
      '',
      '## 阻塞与反思',
      '- 卡住最久的问题：',
      '- 本周最值得复用的经验：',
      '',
      '## 知识库整理检查',
      '- [ ] 清空收集箱待归库卡片',
      '- [ ] 补充关键卡片间的 `[[双链]]`',
      '',
      '## 下周 Top 3 聚焦',
      '- [ ] ',
      '- [ ] ',
      '- [ ] ',
      '',
      '#周复盘',
    ].join('\n'),
  },
  {
    id: 'tpl_concept',
    title: '常青原子概念卡',
    titleEn: 'Evergreen Concept',
    icon: '🌱',
    description: '单概念沉淀：定义、机制、反例边界与关联网络',
    descriptionEn: 'Atomic note with definition, mechanism, counterexamples, and links',
    category: 'writing',
    isBuiltin: true,
    markdown: [
      '# {{title}}',
      '',
      '## 一句话定义',
      '',
      '## 为什么重要 / 核心机制',
      '- ',
      '',
      '## 适用场景与反例边界',
      '- **适用**：',
      '- **不适用 / 误区**：',
      '',
      '## 延伸与关联概念',
      '- ',
      '',
      '#概念',
    ].join('\n'),
  },
];

export const NOTE_TEMPLATES_STORAGE_KEY = 'lumir_note_templates_v1';
export const DAILY_TEMPLATE_ID_STORAGE_KEY = 'lumir_daily_template_id_v1';
const MAX_CUSTOM_NOTE_TEMPLATES = 40;

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export interface RenderTemplateVars {
  title?: string;
  date?: Date;
  lang?: AppLanguage;
}

/** 展开模板中的动态日期/时间/标题变量。 */
export function renderTemplateMarkdown(
  markdown: string,
  vars: RenderTemplateVars = {},
): string {
  const dt = vars.date ?? new Date();
  const year = String(dt.getFullYear());
  const month = pad2(dt.getMonth() + 1);
  const day = pad2(dt.getDate());
  const dateStr = `${year}-${month}-${day}`;
  const timeStr = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  const datetimeStr = `${dateStr} ${timeStr}`;
  const weekday = vars.lang === 'en' ? WEEKDAYS_EN[dt.getDay()] : WEEKDAYS_ZH[dt.getDay()];
  const title = (vars.title ?? '').trim() || dateStr;

  return markdown
    .replace(/\{\{\s*date\s*\}\}/gi, dateStr)
    .replace(/\{\{\s*time\s*\}\}/gi, timeStr)
    .replace(/\{\{\s*datetime\s*\}\}/gi, datetimeStr)
    .replace(/\{\{\s*weekday\s*\}\}/gi, weekday)
    .replace(/\{\{\s*year\s*\}\}/gi, year)
    .replace(/\{\{\s*month\s*\}\}/gi, month)
    .replace(/\{\{\s*title\s*\}\}/gi, title);
}

function getSafeStorage(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function loadCustomNoteTemplates(storage?: Storage): NoteTemplate[] {
  const store = getSafeStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(NOTE_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: NoteTemplate[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 48) : '';
      const markdown = typeof rec.markdown === 'string' ? rec.markdown.slice(0, 20000) : '';
      if (!title || !markdown.trim()) continue;
      const id =
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : `tpl_c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      out.push({
        id,
        title,
        icon: typeof rec.icon === 'string' && rec.icon.trim() ? rec.icon.trim().slice(0, 4) : '📄',
        description:
          typeof rec.description === 'string' ? rec.description.trim().slice(0, 80) : '',
        category: 'custom',
        markdown,
        isBuiltin: false,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
      });
      if (out.length >= MAX_CUSTOM_NOTE_TEMPLATES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomNoteTemplates(
  templates: readonly NoteTemplate[],
  storage?: Storage,
): void {
  const store = getSafeStorage(storage);
  if (!store) return;
  try {
    const clean = templates
      .filter((t) => !t.isBuiltin)
      .slice(0, MAX_CUSTOM_NOTE_TEMPLATES);
    store.setItem(NOTE_TEMPLATES_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // 忽略配额限制
  }
}

export function upsertCustomNoteTemplate(
  draft: {
    id?: string;
    title: string;
    icon?: string;
    description?: string;
    markdown: string;
  },
  storage?: Storage,
): NoteTemplate[] {
  const title = draft.title.trim().slice(0, 48);
  const markdown = draft.markdown.slice(0, 20000);
  if (!title || !markdown.trim()) return loadCustomNoteTemplates(storage);
  const current = loadCustomNoteTemplates(storage);
  const existingIdx = draft.id ? current.findIndex((t) => t.id === draft.id) : -1;
  const entry: NoteTemplate = {
    id:
      existingIdx >= 0
        ? current[existingIdx].id
        : `tpl_c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    icon: draft.icon?.trim().slice(0, 4) || '📄',
    description: draft.description?.trim().slice(0, 80) || '',
    category: 'custom',
    markdown,
    isBuiltin: false,
    createdAt: existingIdx >= 0 ? current[existingIdx].createdAt : Date.now(),
  };
  const next =
    existingIdx >= 0
      ? current.map((t, i) => (i === existingIdx ? entry : t))
      : [entry, ...current];
  saveCustomNoteTemplates(next, storage);
  return next;
}

export function deleteCustomNoteTemplate(id: string, storage?: Storage): NoteTemplate[] {
  const next = loadCustomNoteTemplates(storage).filter((t) => t.id !== id);
  saveCustomNoteTemplates(next, storage);
  if (getDailyNoteTemplateId(storage) === id) {
    setDailyNoteTemplateId('tpl_daily', storage);
  }
  return next;
}

export function getAllNoteTemplates(storage?: Storage): NoteTemplate[] {
  const custom = loadCustomNoteTemplates(storage);
  return [...custom, ...BUILTIN_NOTE_TEMPLATES];
}

export function getDailyNoteTemplateId(storage?: Storage): string {
  const store = getSafeStorage(storage);
  if (!store) return 'tpl_daily';
  try {
    const raw = store.getItem(DAILY_TEMPLATE_ID_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : 'tpl_daily';
  } catch {
    return 'tpl_daily';
  }
}

export function setDailyNoteTemplateId(templateId: string, storage?: Storage): void {
  const store = getSafeStorage(storage);
  if (!store) return;
  try {
    store.setItem(DAILY_TEMPLATE_ID_STORAGE_KEY, templateId.trim() || 'tpl_daily');
  } catch {
    // 忽略配额限制
  }
}

export function resolveDailyNoteTemplate(storage?: Storage): NoteTemplate {
  const id = getDailyNoteTemplateId(storage);
  const all = getAllNoteTemplates(storage);
  return all.find((t) => t.id === id) ?? BUILTIN_NOTE_TEMPLATES[0];
}
