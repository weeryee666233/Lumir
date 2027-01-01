/**
 * Notion 级数据库表格与属性看板视图（Library / Folder Database Table & Property Board）。
 *
 * 把每个主库 / 子文件夹直接升级为可交互数据库：
 * - 表格模式：行内直编（状态 / 优先级 / 截止日期 / 勾选框 / 数值 / 单选 / 多选 / 链接 / 文本）、
 *   自定义新增/隐藏属性列、多条件筛选、按任意列排序、按字段分组折叠、底部聚合统计（计数 / 完成率 / 合计 / 均值）与「+ 新建行」；
 * - 属性看板模式：按状态或优先级自动分列，卡片支持一键流转状态与快速建卡。
 */

import { Fragment, useMemo, useRef, useState } from 'react';
import {
  AI_AUTOFILL_PRESETS,
  runBatchAutofill,
  type AiAutofillPresetId,
  type AutofillPreviewRow,
} from '@lumir/core/ai/autofill';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectCardTags, selectLibraryFolders } from '@lumir/core/domain/selectors';
import {
  CARD_PROPERTY_TYPES,
  DEFAULT_LIBRARY_PROPERTY_SCHEMA,
  cardLabel,
  type Card,
  type CardPropertyDef,
  type CardPropertyType,
  type CardPropertyValue,
  type Library,
} from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

/** 状态层级：需要关注/进行中 > 待开始 > 已完成/已归档（已完结状态主动退隐，不抢视觉重心） */
const STATUS_STYLE: Record<string, string> = {
  已逾期: 'bg-rose-50 text-rose-700 font-semibold border-transparent',
  进行中: 'bg-accent-50/85 text-accent-700 font-medium border-transparent',
  待开始: 'bg-transparent text-ink-600 border-transparent hover:border-line',
  已完成: 'bg-transparent text-ink-400 border-transparent hover:border-line',
  已归档: 'bg-transparent text-ink-400 border-transparent hover:border-line',
};

/** 优先级层级：高（唯一带底色警示）> 中（克制琥珀字）> 低（纯中性退隐） */
const PRIORITY_STYLE: Record<string, string> = {
  高: 'bg-rose-50 text-rose-700 font-semibold border-transparent',
  中: 'bg-transparent text-amber-800 font-medium border-transparent hover:border-line',
  低: 'bg-transparent text-ink-400 border-transparent hover:border-line',
};

const PROP_TYPE_LABELS: Record<CardPropertyType, { zh: string; en: string }> = {
  text: { zh: '文本', en: 'Text' },
  number: { zh: '数字', en: 'Number' },
  select: { zh: '单选', en: 'Select' },
  multi_select: { zh: '多选', en: 'Multi-select' },
  status: { zh: '状态', en: 'Status' },
  priority: { zh: '优先级', en: 'Priority' },
  date: { zh: '日期', en: 'Date' },
  checkbox: { zh: '勾选框', en: 'Checkbox' },
  url: { zh: '链接', en: 'URL' },
};

export interface DatabaseTableViewProps {
  library: Library;
  folderId?: string | null;
  cards: readonly Card[];
  mode: 'table' | 'board';
}

export function DatabaseTableView({ library, folderId = null, cards, mode }: DatabaseTableViewProps) {
  const { state, actions } = useApp();
  const { lang, t, relativeTime } = useI18n();

  const schema: CardPropertyDef[] = useMemo(
    () => (library.propertySchema && library.propertySchema.length > 0 ? library.propertySchema : [...DEFAULT_LIBRARY_PROPERTY_SCHEMA]),
    [library.propertySchema],
  );
  const folders = useMemo(() => selectLibraryFolders(state.db, library.id), [state.db, library.id]);
  const folderNameById = useMemo(() => new Map(folders.map((f) => [f.id, f.title])), [folders]);

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [priorityFilter, setPriorityFilter] = useState<string>('');
  const [groupBy, setGroupBy] = useState<'none' | 'status' | 'priority' | 'folder'>('none');
  const [sortCol, setSortCol] = useState<string>('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [addingProp, setAddingProp] = useState(false);
  const [newPropLabel, setNewPropLabel] = useState('');
  const [newPropType, setNewPropType] = useState<CardPropertyType>('text');
  const [newPropOptions, setNewPropOptions] = useState('');
  const [newRowDraft, setNewRowDraft] = useState('');
  const [boardGroupKey, setBoardGroupKey] = useState<'status' | 'priority'>('status');
  // AI 自动填充面板（Notion AI Autofill）
  const [autofillOpen, setAutofillOpen] = useState(false);
  const [autofillColKey, setAutofillColKey] = useState<string>('status');
  const [autofillPreset, setAutofillPreset] = useState<AiAutofillPresetId>('summary');
  const [autofillCustomPrompt, setAutofillCustomPrompt] = useState('');
  const [autofillOnlyEmpty, setAutofillOnlyEmpty] = useState(true);
  const [autofillBusy, setAutofillBusy] = useState(false);
  const [autofillProgress, setAutofillProgress] = useState<{ done: number; total: number } | null>(null);
  const [autofillRows, setAutofillRows] = useState<AutofillPreviewRow[]>([]);
  const [autofillNotice, setAutofillNotice] = useState<string | null>(null);
  const autofillAbortRef = useRef<AbortController | null>(null);

  const visibleSchema = useMemo(() => schema.filter((col) => col.visible !== false), [schema]);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((card) => {
      if (q) {
        const title = cardLabel(card).toLowerCase();
        const tags = selectCardTags(card).join(' ').toLowerCase();
        const propsStr = JSON.stringify(card.properties ?? {}).toLowerCase();
        if (!title.includes(q) && !tags.includes(q) && !propsStr.includes(q)) return false;
      }
      if (statusFilter && String(card.properties?.status ?? '') !== statusFilter) return false;
      if (priorityFilter && String(card.properties?.priority ?? '') !== priorityFilter) return false;
      return true;
    });
  }, [cards, query, statusFilter, priorityFilter]);

  const sortedCards = useMemo(() => {
    const list = filteredCards.slice();
    const mult = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortCol === 'title') return cardLabel(a).localeCompare(cardLabel(b), 'zh-Hans-CN') * mult;
      if (sortCol === 'updatedAt') return (a.updatedAt - b.updatedAt) * mult;
      if (sortCol === 'createdAt') return (a.createdAt - b.createdAt) * mult;
      const va = a.properties?.[sortCol];
      const vb = b.properties?.[sortCol];
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mult;
      if (typeof va === 'boolean' && typeof vb === 'boolean') return (Number(va) - Number(vb)) * mult;
      const sa = Array.isArray(va) ? va.join(',') : String(va ?? '');
      const sb = Array.isArray(vb) ? vb.join(',') : String(vb ?? '');
      return sa.localeCompare(sb, 'zh-Hans-CN') * mult;
    });
    return list;
  }, [filteredCards, sortCol, sortDir]);

  const groups = useMemo(() => {
    if (groupBy === 'none') return [{ key: '__all__', label: '', items: sortedCards }];
    const map = new Map<string, Card[]>();
    for (const card of sortedCards) {
      let key = '';
      if (groupBy === 'status') key = String(card.properties?.status ?? '') || t('未设状态', 'No Status');
      else if (groupBy === 'priority') key = String(card.properties?.priority ?? '') || t('未设优先级', 'No Priority');
      else if (groupBy === 'folder') key = (card.folderId && folderNameById.get(card.folderId)) || t('根目录', 'Root');
      const bucket = map.get(key);
      if (bucket) bucket.push(card);
      else map.set(key, [card]);
    }
    return [...map.entries()].map(([label, items]) => ({ key: label, label, items }));
  }, [groupBy, sortedCards, folderNameById, t]);

  const handleSort = (col: string) => {
    if (sortCol === col) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const handleAddProperty = () => {
    const label = newPropLabel.trim();
    if (!label) return;
    const baseKey = label
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '_')
      .replace(/^_|_$/g, '') || `prop_${Date.now().toString(36)}`;
    let key = baseKey;
    let i = 2;
    while (schema.some((s) => s.key === key)) {
      key = `${baseKey}_${i++}`;
    }
    const opts = newPropOptions
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const nextDef: CardPropertyDef = {
      key,
      label,
      type: newPropType,
      visible: true,
      ...(opts.length > 0 ? { options: opts } : {}),
    };
    actions.updateLibraryPropertySchema(library.id, [...schema, nextDef]);
    setNewPropLabel('');
    setNewPropOptions('');
    setAddingProp(false);
  };

  const handleCreateRow = (presetProps?: Record<string, CardPropertyValue>) => {
    const title = newRowDraft.trim();
    if (!title) return;
    const createdId = actions.createQuickNoteCard(title);
    if (createdId) {
      if (library.id) actions.moveCardToLibrary(createdId, library.id, folderId ?? null);
      const propsToApply: Record<string, CardPropertyValue> = {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(priorityFilter ? { priority: priorityFilter } : {}),
        ...(presetProps ?? {}),
      };
      if (Object.keys(propsToApply).length > 0) {
        actions.updateCardMeta(createdId, { properties: propsToApply });
      }
    }
    setNewRowDraft('');
  };

  const handleRunAutofillPreview = async () => {
    const presetMeta = AI_AUTOFILL_PRESETS.find((p) => p.id === autofillPreset);
    let targetDef = schema.find((s) => s.key === autofillColKey);
    if (!targetDef) {
      if (autofillColKey === '__new_ai_summary__') {
        targetDef = { key: 'ai_summary', label: 'AI 摘要', type: 'text', visible: true, width: 220 };
      } else if (autofillColKey === '__new_ai_keywords__') {
        targetDef = { key: 'ai_keywords', label: 'AI 关键词', type: 'multi_select', visible: true, width: 160 };
      } else {
        targetDef = schema[0] ?? {
          key: 'ai_field',
          label: presetMeta?.suggestedColumnLabel ?? 'AI 字段',
          type: presetMeta?.suggestedType ?? 'text',
          visible: true,
        };
      }
      if (!schema.some((s) => s.key === targetDef!.key)) {
        actions.updateLibraryPropertySchema(library.id, [...schema, targetDef]);
      }
      setAutofillColKey(targetDef.key);
    }

    autofillAbortRef.current?.abort();
    const ctrl = new AbortController();
    autofillAbortRef.current = ctrl;
    setAutofillBusy(true);
    setAutofillNotice(null);
    setAutofillProgress({ done: 0, total: sortedCards.length });
    try {
      const res = await runBatchAutofill(
        sortedCards,
        targetDef,
        autofillPreset,
        autofillCustomPrompt,
        state.db.prefs.ai ?? DEFAULT_AI_PREFS,
        {
          onlyEmpty: autofillOnlyEmpty,
          signal: ctrl.signal,
          onProgress: (done, total) => setAutofillProgress({ done, total }),
        },
      );
      setAutofillRows(res.rows);
      if (res.rows.length === 0) {
        setAutofillNotice(
          t(
            '当前筛选行没有需要填充的空白单元格（可取消「仅填空白」重试）。',
            'No empty cells to fill in current rows.',
          ),
        );
      } else if (res.warning) {
        setAutofillNotice(t(`远程模型异常，已使用本地规则填充（${res.warning}）`, `Used local fallback (${res.warning})`));
      } else if (!res.usedRemote) {
        setAutofillNotice(t('已使用本地离线引擎生成候选值（配置远程模型可获更高语义精度）。', 'Generated via local offline engine.'));
      }
    } finally {
      setAutofillBusy(false);
      setAutofillProgress(null);
    }
  };

  const handleApplyAutofill = () => {
    const selected = autofillRows.filter((r) => r.selected);
    if (selected.length === 0) return;
    const key = autofillColKey.startsWith('__new_') ? autofillColKey.replace(/^__new_|__$/g, '') : autofillColKey;
    actions.batchUpdateCardProperties(
      selected.map((r) => ({ cardId: r.cardId, properties: { [key]: r.after } })),
      t(`已 AI 填充 ${selected.length} 行（可 Ctrl+Z 撤销）`, `AI filled ${selected.length} rows (Ctrl+Z to undo)`),
    );
    setAutofillRows([]);
    setAutofillOpen(false);
  };

  const renderCell = (card: Card, def: CardPropertyDef) => {
    const val = card.properties?.[def.key];
    const updateVal = (next: CardPropertyValue | null) => {
      actions.updateCardMeta(card.id, { properties: { [def.key]: next } });
    };

    if (def.type === 'checkbox') {
      const checked = val === true;
      return (
        <label className="inline-flex cursor-pointer items-center justify-center">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => updateVal(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-line-strong accent-accent-600"
          />
        </label>
      );
    }

    if (def.type === 'status' || def.type === 'priority' || def.type === 'select') {
      const opts =
        def.options && def.options.length > 0
          ? def.options
          : def.type === 'status'
            ? ['待开始', '进行中', '已完成', '已归档']
            : def.type === 'priority'
              ? ['高', '中', '低']
              : [];
      const strVal = typeof val === 'string' ? val : '';
      const badgeTone =
        def.type === 'status'
          ? STATUS_STYLE[strVal] ?? 'bg-transparent text-ink-600 border-transparent hover:border-line'
          : def.type === 'priority'
            ? PRIORITY_STYLE[strVal] ?? 'bg-transparent text-ink-600 border-transparent hover:border-line'
            : 'bg-transparent text-ink-700 border-transparent hover:border-line';
      return (
        <select
          value={strVal}
          onChange={(e) => updateVal(e.target.value || null)}
          className={cn(
            'h-6 max-w-full cursor-pointer rounded-md border px-1.5 text-[12px] outline-none transition-colors focus:border-line-strong focus:bg-surface',
            strVal ? badgeTone : 'border-transparent bg-transparent text-ink-300 hover:border-line',
          )}
        >
          <option value="">—</option>
          {opts.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      );
    }

    if (def.type === 'date') {
      const strVal = typeof val === 'string' ? val : '';
      return (
        <input
          type="date"
          value={strVal}
          onChange={(e) => updateVal(e.target.value || null)}
          className="h-6 w-full rounded border border-transparent bg-transparent px-1 font-mono text-[11.5px] text-ink-700 hover:border-line focus:border-accent-500 focus:bg-surface focus:outline-none"
        />
      );
    }

    if (def.type === 'number') {
      const numVal = typeof val === 'number' ? String(val) : '';
      return (
        <input
          type="number"
          defaultValue={numVal}
          key={`${card.id}:${def.key}:${numVal}`}
          onBlur={(e) => {
            const raw = e.target.value.trim();
            if (!raw) updateVal(null);
            else {
              const parsed = Number(raw);
              if (Number.isFinite(parsed)) updateVal(parsed);
            }
          }}
          placeholder="—"
          className="h-6 w-full rounded border border-transparent bg-transparent px-1.5 text-right font-mono text-[11.5px] text-ink-700 hover:border-line focus:border-accent-500 focus:bg-surface focus:outline-none"
        />
      );
    }

    if (def.type === 'url') {
      const strVal = typeof val === 'string' ? val : '';
      return (
        <div className="flex items-center gap-1">
          <input
            type="url"
            defaultValue={strVal}
            key={`${card.id}:${def.key}:${strVal}`}
            onBlur={(e) => updateVal(e.target.value.trim() || null)}
            placeholder="https://…"
            className="h-6 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-[11.5px] text-accent-600 hover:border-line focus:border-accent-500 focus:bg-surface focus:outline-none"
          />
          {strVal && /^https?:\/\//i.test(strVal) ? (
            <a
              href={strVal}
              target="_blank"
              rel="noreferrer"
              className="text-ink-400 hover:text-accent-600"
              title={strVal}
            >
              ↗
            </a>
          ) : null}
        </div>
      );
    }

    if (def.type === 'multi_select') {
      const arr = Array.isArray(val) ? val : typeof val === 'string' && val ? [val] : [];
      return (
        <input
          type="text"
          defaultValue={arr.join(', ')}
          key={`${card.id}:${def.key}:${arr.join(',')}`}
          onBlur={(e) => {
            const next = e.target.value
              .split(/[,，]/)
              .map((s) => s.trim())
              .filter(Boolean);
            updateVal(next.length > 0 ? next : null);
          }}
          placeholder={t('逗号分隔…', 'Comma-separated…')}
          className="h-6 w-full rounded border border-transparent bg-transparent px-1 text-[11.5px] text-ink-700 hover:border-line focus:border-accent-500 focus:bg-surface focus:outline-none"
        />
      );
    }

    const strVal = typeof val === 'string' ? val : '';
    return (
      <input
        type="text"
        defaultValue={strVal}
        key={`${card.id}:${def.key}:${strVal}`}
        onBlur={(e) => updateVal(e.target.value.trim() || null)}
        placeholder="—"
        className="h-6 w-full rounded border border-transparent bg-transparent px-1 text-[11.5px] text-ink-700 hover:border-line focus:border-accent-500 focus:bg-surface focus:outline-none"
      />
    );
  };

  // --- 属性看板视角（按状态或优先级分组的 Notion Board） ---
  if (mode === 'board') {
    const propDef = schema.find((s) => s.key === boardGroupKey);
    const cols =
      propDef?.options && propDef.options.length > 0
        ? propDef.options
        : boardGroupKey === 'status'
          ? ['待开始', '进行中', '已完成', '已归档']
          : ['高', '中', '低'];
    const allCols = ['', ...cols];

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[11.5px] text-ink-500">{t('分列字段', 'Group by')}</span>
            {(['status', 'priority'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setBoardGroupKey(k)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors',
                  boardGroupKey === k
                    ? 'bg-accent-50 text-accent-700'
                    : 'text-ink-500 hover:bg-paper-deep hover:text-ink-800',
                )}
              >
                {k === 'status' ? t('状态', 'Status') : t('优先级', 'Priority')}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('筛选卡片…', 'Filter cards…')}
            className="h-7 w-48 rounded-lg border border-line bg-surface px-2.5 text-[12px] text-ink-800 outline-none focus:border-accent-500"
          />
        </div>

        <div className="flex gap-3 overflow-x-auto pb-3">
          {allCols.map((colVal) => {
            const colCards = sortedCards.filter((c) => String(c.properties?.[boardGroupKey] ?? '') === colVal);
            const colTitle =
              colVal || (boardGroupKey === 'status' ? t('未设状态', 'No Status') : t('未设优先级', 'No Priority'));
            return (
              <div
                key={colVal || '__empty__'}
                className="flex w-[264px] shrink-0 flex-col rounded-xl border border-line bg-paper-deep/55 p-2.5"
              >
                <div className="mb-2.5 flex items-center justify-between px-1">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12px] font-semibold',
                      boardGroupKey === 'status'
                        ? STATUS_STYLE[colVal] ?? 'text-ink-600'
                        : PRIORITY_STYLE[colVal] ?? 'text-ink-600',
                    )}
                  >
                    {colTitle}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-ink-400">{colCards.length}</span>
                </div>

                <div className="flex flex-1 flex-col gap-2">
                  {colCards.map((card) => {
                    const tags = selectCardTags(card).slice(0, 2);
                    const due = typeof card.properties?.dueDate === 'string' ? card.properties.dueDate : '';
                    const otherProp =
                      boardGroupKey === 'status'
                        ? String(card.properties?.priority ?? '')
                        : String(card.properties?.status ?? '');
                    return (
                      <div
                        key={card.id}
                        className="group rounded-lg border border-line-soft bg-surface p-2.5 transition-colors hover:border-line-strong"
                      >
                        <button
                          type="button"
                          onClick={() => actions.openEditor(card.id, 'peek')}
                          onDoubleClick={() => actions.openEditor(card.id, 'full')}
                          className="block w-full text-left text-[13px] font-medium text-ink-900 hover:text-accent-700"
                        >
                          {card.icon ? <span className="mr-1">{card.icon}</span> : null}
                          {cardLabel(card)}
                        </button>
                        {(otherProp || due || tags.length > 0) ? (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                            {otherProp ? (
                              <span
                                className={cn(
                                  'rounded px-1 py-px',
                                  boardGroupKey === 'status'
                                    ? PRIORITY_STYLE[otherProp] ?? 'text-ink-500'
                                    : STATUS_STYLE[otherProp] ?? 'text-ink-500',
                                )}
                              >
                                {otherProp}
                              </span>
                            ) : null}
                            {due ? (
                              <span className="font-mono tabular-nums text-ink-400">{due}</span>
                            ) : null}
                            {tags.map((tg) => (
                              <span key={tg} className="text-ink-400">
                                #{tg}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="mt-2 flex items-center justify-between border-t border-line-soft pt-1.5">
                          <span className="text-[10.5px] text-ink-400">{relativeTime(card.updatedAt)}</span>
                          <select
                            value={colVal}
                            aria-label={t('切换分组', 'Change group')}
                            onChange={(e) =>
                              actions.updateCardMeta(card.id, {
                                properties: { [boardGroupKey]: e.target.value || null },
                              })
                            }
                            className="h-5 cursor-pointer rounded border border-transparent bg-transparent px-1 text-[10.5px] text-ink-400 outline-none transition-colors hover:border-line hover:bg-paper hover:text-ink-700 focus:border-line-strong focus:bg-surface focus:text-ink-800"
                          >
                            <option value="">{t('未设置', 'None')}</option>
                            {cols.map((opt) => (
                              <option key={opt} value={opt}>
                                → {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const created = actions.createQuickNoteCard(t('新卡片', 'Untitled'));
                    if (created) {
                      actions.moveCardToLibrary(created, library.id, folderId ?? null);
                      if (colVal) actions.updateCardMeta(created, { properties: { [boardGroupKey]: colVal } });
                      actions.openEditor(created, 'peek');
                    }
                  }}
                  className="mt-2 flex items-center justify-center gap-1 rounded-lg border border-dashed border-line py-1.5 text-[11.5px] text-ink-500 transition hover:border-accent-500/40 hover:bg-surface hover:text-accent-700"
                >
                  <Icon name="plus" className="h-3.5 w-3.5" />
                  <span>{t('新建卡片', 'New card')}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // --- 数据库表格视角（Notion Database Table） ---
  return (
    <div className="space-y-3">
      {/* 顶部筛选 / 分组 / 列管理控制条：去外框，减少表头上方框套框 */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('过滤标题 / 标签 / 属性…', 'Filter title / tags / properties…')}
              className="h-7 w-48 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-800 outline-none placeholder:text-ink-400 focus:border-ink-300"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-7 rounded-md border border-line bg-surface px-2 text-[12px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="">{t('全部状态', 'All Status')}</option>
            {['待开始', '进行中', '已完成', '已归档'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="h-7 rounded-md border border-line bg-surface px-2 text-[12px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="">{t('全部优先级', 'All Priority')}</option>
            {['高', '中', '低'].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <select
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}
            className="h-7 rounded-md border border-line bg-surface px-2 text-[12px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="none">{t('不分组', 'No Group')}</option>
            <option value="status">{t('按状态分组', 'Group by Status')}</option>
            <option value="priority">{t('按优先级分组', 'Group by Priority')}</option>
            <option value="folder">{t('按文件夹分组', 'Group by Folder')}</option>
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="mr-1 font-mono text-[11px] tabular-nums text-ink-400">
            {sortedCards.length}/{cards.length}
          </span>
          <button
            type="button"
            onClick={() => {
              setAutofillOpen((v) => !v);
              setAddingProp(false);
            }}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors',
              autofillOpen
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
            )}
          >
            <Icon name="sparkles" className="h-3.5 w-3.5" />
            <span>{t('AI 填充', 'AI Autofill')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAddingProp((v) => !v);
              setAutofillOpen(false);
            }}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[12px] font-medium transition-colors',
              addingProp
                ? 'border-ink-300 bg-surface text-ink-950'
                : 'border-line bg-surface text-ink-700 hover:border-line-strong hover:text-ink-950',
            )}
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
            <span>{t('新增属性列', 'Add Property')}</span>
          </button>
        </div>
      </div>

      {/* AI 批量自动填充面板 */}
      {autofillOpen ? (
        <div className="space-y-3 rounded-xl border border-accent-500/30 bg-accent-50/35 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-700">
              <span>{t('目标列', 'Target')}</span>
              <select
                value={autofillColKey}
                onChange={(e) => setAutofillColKey(e.target.value)}
                className="h-7 rounded-lg border border-line bg-surface px-2 text-[12px] text-ink-800 outline-none"
              >
                {schema.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
                {!schema.some((s) => s.key === 'ai_summary') ? (
                  <option value="__new_ai_summary__">{t('＋ 新建「AI 摘要」列', '+ New "AI Summary" column')}</option>
                ) : null}
                {!schema.some((s) => s.key === 'ai_keywords') ? (
                  <option value="__new_ai_keywords__">{t('＋ 新建「AI 关键词」列', '+ New "AI Keywords" column')}</option>
                ) : null}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-700">
              <span>{t('填充规则', 'Preset')}</span>
              <select
                value={autofillPreset}
                onChange={(e) => setAutofillPreset(e.target.value as AiAutofillPresetId)}
                className="h-7 rounded-lg border border-line bg-surface px-2 text-[12px] text-ink-800 outline-none"
              >
                {AI_AUTOFILL_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {lang === 'en' ? p.labelEn : p.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-600">
              <input
                type="checkbox"
                checked={autofillOnlyEmpty}
                onChange={(e) => setAutofillOnlyEmpty(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-accent-600"
              />
              <span>{t('仅填空白单元格', 'Only empty cells')}</span>
            </label>

            <div className="ml-auto flex items-center gap-1.5">
              {autofillBusy ? (
                <button
                  type="button"
                  onClick={() => autofillAbortRef.current?.abort()}
                  className="h-7 rounded-lg border border-line bg-surface px-2.5 text-[12px] text-rose-600 hover:bg-rose-50"
                >
                  {autofillProgress
                    ? t(`停止 (${autofillProgress.done}/${autofillProgress.total})`, `Stop (${autofillProgress.done}/${autofillProgress.total})`)
                    : t('停止', 'Stop')}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={sortedCards.length === 0}
                  onClick={() => void handleRunAutofillPreview()}
                  className="h-7 rounded-lg bg-accent-600 px-3 text-[12px] font-medium text-white hover:bg-accent-700 disabled:opacity-40"
                >
                  {t('生成预览', 'Preview Fill')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  autofillAbortRef.current?.abort();
                  setAutofillOpen(false);
                }}
                className="h-7 rounded-lg px-2 text-[12px] text-ink-500 hover:bg-paper-deep"
              >
                {t('关闭', 'Close')}
              </button>
            </div>
          </div>

          {autofillPreset === 'custom' ? (
            <input
              type="text"
              value={autofillCustomPrompt}
              onChange={(e) => setAutofillCustomPrompt(e.target.value)}
              placeholder={t('例如：提炼这篇笔记面向的读者群体（不超过 15 字）', 'e.g. Target audience in under 10 words')}
              className="h-8 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-800 outline-none focus:border-accent-500"
            />
          ) : null}

          {autofillNotice ? (
            <p className="text-[11.5px] text-ink-500">{autofillNotice}</p>
          ) : null}

          {autofillRows.length > 0 ? (
            <div className="space-y-2">
              <div className="max-h-56 overflow-y-auto rounded-lg border border-line bg-surface">
                {autofillRows.map((row, idx) => (
                  <div
                    key={row.cardId}
                    className="flex items-center gap-2.5 border-b border-line-soft px-3 py-1.5 text-[12px] last:border-b-0"
                  >
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={(e) =>
                        setAutofillRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, selected: e.target.checked } : r)),
                        )
                      }
                      className="h-3.5 w-3.5 rounded accent-accent-600"
                    />
                    <span className="w-40 shrink-0 truncate font-medium text-ink-900">{row.cardTitle}</span>
                    <span className="text-ink-300">→</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-accent-700">
                      {Array.isArray(row.after) ? row.after.join(', ') : String(row.after)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-end gap-2">
                <span className="text-[11.5px] text-ink-400">
                  {t('支持一键 Ctrl+Z 撤回', 'Undoable with Ctrl+Z')}
                </span>
                <button
                  type="button"
                  disabled={!autofillRows.some((r) => r.selected)}
                  onClick={handleApplyAutofill}
                  className="h-7 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                >
                  {t(
                    `应用所选 (${autofillRows.filter((r) => r.selected).length})`,
                    `Apply (${autofillRows.filter((r) => r.selected).length})`,
                  )}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 新增属性列面板 */}
      {addingProp ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-accent-500/30 bg-accent-50/40 px-3 py-2.5">
          <input
            type="text"
            value={newPropLabel}
            onChange={(e) => setNewPropLabel(e.target.value)}
            placeholder={t('列名（如 负责人 / 进度 / 评分）', 'Column name (e.g. Owner / Score)')}
            className="h-7 w-44 rounded-lg border border-line bg-surface px-2.5 text-[12px] text-ink-800 outline-none focus:border-accent-500"
          />
          <select
            value={newPropType}
            onChange={(e) => setNewPropType(e.target.value as CardPropertyType)}
            className="h-7 rounded-lg border border-line bg-surface px-2 text-[12px] text-ink-700 outline-none"
          >
            {CARD_PROPERTY_TYPES.map((tp) => (
              <option key={tp} value={tp}>
                {lang === 'en' ? PROP_TYPE_LABELS[tp].en : PROP_TYPE_LABELS[tp].zh}
              </option>
            ))}
          </select>
          {(newPropType === 'select' || newPropType === 'status' || newPropType === 'priority') ? (
            <input
              type="text"
              value={newPropOptions}
              onChange={(e) => setNewPropOptions(e.target.value)}
              placeholder={t('候选项（逗号分隔）', 'Options (comma separated)')}
              className="h-7 w-48 rounded-lg border border-line bg-surface px-2.5 text-[12px] text-ink-800 outline-none focus:border-accent-500"
            />
          ) : null}
          <button
            type="button"
            onClick={handleAddProperty}
            className="h-7 rounded-lg bg-accent-600 px-3 text-[12px] font-medium text-white hover:bg-accent-700"
          >
            {t('添加列', 'Add')}
          </button>
          <button
            type="button"
            onClick={() => setAddingProp(false)}
            className="h-7 rounded-lg px-2 text-[12px] text-ink-500 hover:bg-paper-deep"
          >
            {t('取消', 'Cancel')}
          </button>
        </div>
      ) : null}

      {/* 数据表格本体 */}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line bg-paper-deep/55 text-[11.5px] font-medium text-ink-500">
              <th className="w-[260px] min-w-[200px] max-w-[320px] px-3 py-2">
                <button type="button" onClick={() => handleSort('title')} className="inline-flex items-center gap-1 hover:text-ink-900">
                  <span>{t('名称', 'Title')}</span>
                  {sortCol === 'title' ? <span>{sortDir === 'asc' ? '↑' : '↓'}</span> : null}
                </button>
              </th>
              {visibleSchema.map((def) => (
                <th key={def.key} className="min-w-[112px] px-2.5 py-2">
                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => handleSort(def.key)}
                      className="inline-flex items-center gap-1 truncate hover:text-ink-900"
                    >
                      <span>{def.label}</span>
                      {sortCol === def.key ? <span>{sortDir === 'asc' ? '↑' : '↓'}</span> : null}
                    </button>
                    {!['status', 'priority', 'dueDate'].includes(def.key) ? (
                      <button
                        type="button"
                        title={t('删除此列', 'Remove column')}
                        onClick={() =>
                          actions.updateLibraryPropertySchema(
                            library.id,
                            schema.filter((s) => s.key !== def.key),
                          )
                        }
                        className="text-[10px] text-ink-300 hover:text-rose-600"
                      >
                        ×
                      </button>
                    ) : null}
                  </div>
                </th>
              ))}
              <th className="min-w-[110px] px-2.5 py-2">{t('标签', 'Tags')}</th>
              <th className="min-w-[96px] px-2.5 py-2">
                <button type="button" onClick={() => handleSort('updatedAt')} className="inline-flex items-center gap-1 hover:text-ink-900">
                  <span>{t('更新于', 'Updated')}</span>
                  {sortCol === 'updatedAt' ? <span>{sortDir === 'asc' ? '↑' : '↓'}</span> : null}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.map((grp) => {
              const isCollapsed = Boolean(collapsedGroups[grp.key]);
              return (
                <Fragment key={grp.key}>
                  {groupBy !== 'none' ? (
                    <tr key={`grp-${grp.key}`} className="border-b border-line bg-paper/75">
                      <td colSpan={visibleSchema.length + 3} className="px-3 py-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedGroups((prev) => ({ ...prev, [grp.key]: !prev[grp.key] }))
                          }
                          className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink-800"
                        >
                          <span className="text-[10px] text-ink-400">{isCollapsed ? '▶' : '▼'}</span>
                          <span>{grp.label}</span>
                          <span className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] font-normal text-ink-500">
                            {grp.items.length}
                          </span>
                        </button>
                      </td>
                    </tr>
                  ) : null}
                  {!isCollapsed
                    ? grp.items.map((card) => {
                        const tags = selectCardTags(card).slice(0, 3);
                        return (
                          <tr
                            key={card.id}
                            className="group border-b border-line-soft transition-colors hover:bg-paper/60"
                          >
                            <td className="max-w-[320px] px-3 py-1.5">
                              <div className="flex min-w-0 items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => actions.openEditor(card.id, 'full')}
                                  className="min-w-0 flex-1 truncate text-left font-medium text-ink-900 hover:text-accent-700"
                                >
                                  {card.icon ? <span className="mr-1">{card.icon}</span> : null}
                                  {cardLabel(card)}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => actions.openEditor(card.id, 'peek')}
                                  className="shrink-0 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-500 opacity-0 transition group-hover:opacity-100 hover:border-accent-500/40 hover:text-accent-700"
                                >
                                  {t('侧栏', 'Peek')}
                                </button>
                              </div>
                            </td>
                            {visibleSchema.map((def) => (
                              <td key={def.key} className="px-2 py-1">
                                {renderCell(card, def)}
                              </td>
                            ))}
                            <td className="px-2.5 py-2">
                              <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                                {tags.map((tg) => (
                                  <span
                                    key={tg}
                                    className="text-[11.5px] text-ink-500"
                                  >
                                    #{tg}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-2 font-mono text-[11px] tabular-nums text-ink-400">
                              {relativeTime(card.updatedAt)}
                            </td>
                          </tr>
                        );
                      })
                    : null}
                </Fragment>
              );
            })}

            {/* 快速新建行 */}
            <tr className="border-b border-line-soft bg-paper/35">
              <td colSpan={visibleSchema.length + 3} className="px-3 py-1.5">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleCreateRow();
                  }}
                  className="flex items-center gap-2"
                >
                  <Icon name="plus" className="h-3.5 w-3.5 text-ink-400" />
                  <input
                    type="text"
                    value={newRowDraft}
                    onChange={(e) => setNewRowDraft(e.target.value)}
                    placeholder={t('输入标题并回车，直接在此库新建一行…', 'Type title and press Enter to add a row…')}
                    className="h-6 flex-1 bg-transparent text-[12.5px] text-ink-800 placeholder:text-ink-400 focus:outline-none"
                  />
                  {newRowDraft.trim() ? (
                    <button
                      type="submit"
                      className="rounded-md bg-accent-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-accent-700"
                    >
                      {t('新建', 'Add')}
                    </button>
                  ) : null}
                </form>
              </td>
            </tr>
          </tbody>

          {/* 底部聚合统计行 */}
          <tfoot>
            <tr className="bg-paper-deep/40 font-mono text-[11px] tabular-nums text-ink-500">
              <td className="px-3 py-1.5">
                {t('计数', 'Count')} {sortedCards.length}
              </td>
              {visibleSchema.map((def) => {
                if (def.type === 'number') {
                  const nums = sortedCards
                    .map((c) => c.properties?.[def.key])
                    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
                  const sum = nums.reduce((a, b) => a + b, 0);
                  const avg = nums.length > 0 ? Math.round((sum / nums.length) * 10) / 10 : 0;
                  return (
                    <td key={def.key} className="px-2.5 py-1.5 text-right">
                      {nums.length > 0 ? `Σ ${sum} · μ ${avg}` : '—'}
                    </td>
                  );
                }
                if (def.type === 'checkbox') {
                  const done = sortedCards.filter((c) => c.properties?.[def.key] === true).length;
                  const pct = sortedCards.length > 0 ? Math.round((done / sortedCards.length) * 100) : 0;
                  return (
                    <td key={def.key} className="px-2.5 py-2">
                      {done}/{sortedCards.length} ({pct}%)
                    </td>
                  );
                }
                if (def.type === 'status') {
                  const done = sortedCards.filter((c) => c.properties?.[def.key] === '已完成').length;
                  return (
                    <td key={def.key} className="px-2.5 py-1.5">
                      {t('完成', 'Done')} {done}/{sortedCards.length}
                    </td>
                  );
                }
                const filled = sortedCards.filter((c) => c.properties?.[def.key] !== undefined).length;
                return (
                  <td key={def.key} className="px-2.5 py-1.5">
                    {filled > 0 ? `${filled} ${t('已填', 'filled')}` : ''}
                  </td>
                );
              })}
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
