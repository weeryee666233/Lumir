/**
 * 移动端数据库表格与属性看板视图（Database Table & Property Board）。
 *
 * 移植自桌面端 DatabaseTableView，并按移动端触摸体验重塑：
 * - 表格模式：首列（标题）sticky 左固定 + 横向滑动；点击单元格弹出底部 Sheet 编辑器
 *   （勾选框直接点击切换）；筛选 / 排序 / 分组、列管理（Schema）、AI 批量自动填充全部收口进底部 Sheet；
 * - 看板模式：按状态 / 优先级横向分列（snap 滑动），卡片支持一键弹出 Sheet 切换分组与快速建卡；
 * - 所有交互控件均保持 >= 44px 触摸热区，无悬停显隐控件；
 * - 所有写入通过 store 的 updateCardMeta / batchUpdateCardProperties / updateLibraryPropertySchema 原子提交，支持撤销。
 */

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_AUTOFILL_PRESETS,
  runBatchAutofill,
  type AiAutofillPresetId,
  type AutofillPreviewRow,
} from '@lumir/core/ai/autofill';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { cn } from '@/components/ui';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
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

const STATUS_DEFAULT_OPTIONS = ['待开始', '进行中', '已完成', '已归档'] as const;
const PRIORITY_DEFAULT_OPTIONS = ['高', '中', '低'] as const;
const CORE_PROPERTY_KEYS = new Set(['status', 'priority', 'dueDate']);

/** 状态层级（与桌面端对齐）：已逾期/进行中 > 待开始 > 已完成/已归档 */
const STATUS_STYLE: Record<string, string> = {
  已逾期: 'bg-rose-50 text-rose-700 font-semibold border-transparent',
  进行中: 'bg-accent-50/85 text-accent-700 font-medium border-transparent',
  待开始: 'bg-transparent text-ink-600 border-transparent',
  已完成: 'bg-transparent text-ink-400 border-transparent',
  已归档: 'bg-transparent text-ink-400 border-transparent',
};

/** 优先级层级（与桌面端对齐）：高 > 中 > 低 */
const PRIORITY_STYLE: Record<string, string> = {
  高: 'bg-rose-50 text-rose-700 font-semibold border-transparent',
  中: 'bg-transparent text-amber-800 font-medium border-transparent',
  低: 'bg-transparent text-ink-400 border-transparent',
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

type GroupByMode = 'none' | 'status' | 'priority' | 'folder';

export interface DatabaseTableViewProps {
  library: Library;
  folderId?: string | null;
  cards: readonly Card[];
  mode: 'table' | 'board';
}

function getOptionsForDef(def: CardPropertyDef): readonly string[] {
  if (def.options && def.options.length > 0) return def.options;
  if (def.type === 'status') return STATUS_DEFAULT_OPTIONS;
  if (def.type === 'priority') return PRIORITY_DEFAULT_OPTIONS;
  return [];
}

function formatPropertyPreview(val: CardPropertyValue | undefined): string {
  if (val === undefined || val === null) return '';
  if (Array.isArray(val)) return val.join(', ');
  if (typeof val === 'boolean') return val ? '✓' : '';
  return String(val);
}

export function DatabaseTableView({
  library,
  folderId = null,
  cards,
  mode,
}: DatabaseTableViewProps) {
  const { state, actions } = useApp();
  const { lang, t, relativeTime } = useI18n();

  const schema: CardPropertyDef[] = useMemo(
    () =>
      library.propertySchema && library.propertySchema.length > 0
        ? library.propertySchema
        : [...DEFAULT_LIBRARY_PROPERTY_SCHEMA],
    [library.propertySchema],
  );
  const folders = useMemo(
    () => selectLibraryFolders(state.db, library.id),
    [state.db, library.id],
  );
  const folderNameById = useMemo(
    () => new Map(folders.map((f) => [f.id, f.title])),
    [folders],
  );

  // 筛选 / 排序 / 分组
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [groupBy, setGroupBy] = useState<GroupByMode>('none');
  const [sortCol, setSortCol] = useState('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [boardGroupKey, setBoardGroupKey] = useState<'status' | 'priority'>('status');

  // 新建行
  const [newRowDraft, setNewRowDraft] = useState('');

  // 底部 Sheet 控制
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [schemaSheetOpen, setSchemaSheetOpen] = useState(false);
  const [autofillSheetOpen, setAutofillSheetOpen] = useState(false);

  // 单元格编辑 Sheet
  const [cellEdit, setCellEdit] = useState<{ cardId: string; defKey: string } | null>(null);
  const [cellDraftText, setCellDraftText] = useState('');
  const [cellDraftTags, setCellDraftTags] = useState<string[]>([]);
  const [cellTagInput, setCellTagInput] = useState('');

  // 看板分组切换 Sheet
  const [boardMoveCardId, setBoardMoveCardId] = useState<string | null>(null);

  // 新增属性列状态
  const [newPropLabel, setNewPropLabel] = useState('');
  const [newPropType, setNewPropType] = useState<CardPropertyType>('text');
  const [newPropOptions, setNewPropOptions] = useState('');

  // AI 批量自动填充状态
  const [autofillColKey, setAutofillColKey] = useState('status');
  const [autofillPreset, setAutofillPreset] = useState<AiAutofillPresetId>('summary');
  const [autofillCustomPrompt, setAutofillCustomPrompt] = useState('');
  const [autofillOnlyEmpty, setAutofillOnlyEmpty] = useState(true);
  const [autofillBusy, setAutofillBusy] = useState(false);
  const [autofillProgress, setAutofillProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  const [autofillRows, setAutofillRows] = useState<AutofillPreviewRow[]>([]);
  const [autofillNotice, setAutofillNotice] = useState<string | null>(null);
  const autofillAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      autofillAbortRef.current?.abort();
    };
  }, []);

  const visibleSchema = useMemo(
    () => schema.filter((col) => col.visible !== false),
    [schema],
  );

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
      if (sortCol === 'title') {
        return cardLabel(a).localeCompare(cardLabel(b), 'zh-Hans-CN') * mult;
      }
      if (sortCol === 'updatedAt') return (a.updatedAt - b.updatedAt) * mult;
      if (sortCol === 'createdAt') return (a.createdAt - b.createdAt) * mult;
      const va = a.properties?.[sortCol];
      const vb = b.properties?.[sortCol];
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mult;
      if (typeof va === 'boolean' && typeof vb === 'boolean') {
        return (Number(va) - Number(vb)) * mult;
      }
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
      if (groupBy === 'status') {
        key = String(card.properties?.status ?? '') || t('未设状态', 'No Status');
      } else if (groupBy === 'priority') {
        key = String(card.properties?.priority ?? '') || t('未设优先级', 'No Priority');
      } else if (groupBy === 'folder') {
        key = (card.folderId && folderNameById.get(card.folderId)) || t('根目录', 'Root');
      }
      const bucket = map.get(key);
      if (bucket) bucket.push(card);
      else map.set(key, [card]);
    }
    return [...map.entries()].map(([label, items]) => ({ key: label, label, items }));
  }, [groupBy, sortedCards, folderNameById, t]);

  const activeFilterCount =
    (statusFilter ? 1 : 0) +
    (priorityFilter ? 1 : 0) +
    (groupBy !== 'none' ? 1 : 0) +
    (sortCol !== 'updatedAt' || sortDir !== 'desc' ? 1 : 0);

  const statusOptions = useMemo(() => {
    const def = schema.find((s) => s.key === 'status');
    return def?.options && def.options.length > 0 ? def.options : STATUS_DEFAULT_OPTIONS;
  }, [schema]);

  const priorityOptions = useMemo(() => {
    const def = schema.find((s) => s.key === 'priority');
    return def?.options && def.options.length > 0 ? def.options : PRIORITY_DEFAULT_OPTIONS;
  }, [schema]);

  // 当前正在编辑的单元格对象
  const editingCard = useMemo(
    () => (cellEdit ? cards.find((c) => c.id === cellEdit.cardId) ?? null : null),
    [cellEdit, cards],
  );
  const editingDef = useMemo(
    () => (cellEdit ? schema.find((s) => s.key === cellEdit.defKey) ?? null : null),
    [cellEdit, schema],
  );

  // 当前正在看板内切换分组的卡片
  const movingBoardCard = useMemo(
    () => (boardMoveCardId ? cards.find((c) => c.id === boardMoveCardId) ?? null : null),
    [boardMoveCardId, cards],
  );

  const handleSort = (col: string) => {
    if (sortCol === col) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const openCellEditor = (card: Card, def: CardPropertyDef) => {
    const val = card.properties?.[def.key];
    if (def.type === 'checkbox') {
      actions.updateCardMeta(card.id, { properties: { [def.key]: val !== true } });
      return;
    }
    if (def.type === 'multi_select') {
      const arr = Array.isArray(val) ? val : typeof val === 'string' && val ? [val] : [];
      setCellDraftTags(arr);
      setCellTagInput('');
    } else if (def.type === 'number') {
      setCellDraftText(typeof val === 'number' ? String(val) : '');
    } else {
      setCellDraftText(typeof val === 'string' ? val : '');
    }
    setCellEdit({ cardId: card.id, defKey: def.key });
  };

  const saveCellValue = (cardId: string, defKey: string, next: CardPropertyValue | null) => {
    actions.updateCardMeta(cardId, { properties: { [defKey]: next } });
    setCellEdit(null);
  };

  const handleSaveCellSheet = () => {
    if (!editingCard || !editingDef) return;
    if (editingDef.type === 'multi_select') {
      const extra = cellTagInput
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const merged = Array.from(new Set([...cellDraftTags, ...extra]));
      saveCellValue(editingCard.id, editingDef.key, merged.length > 0 ? merged : null);
      return;
    }
    if (editingDef.type === 'number') {
      const raw = cellDraftText.trim();
      if (!raw) {
        saveCellValue(editingCard.id, editingDef.key, null);
        return;
      }
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        saveCellValue(editingCard.id, editingDef.key, parsed);
      } else {
        actions.reportError(t('请输入有效数字', 'Please enter a valid number'));
      }
      return;
    }
    const trimmed = cellDraftText.trim();
    saveCellValue(editingCard.id, editingDef.key, trimmed || null);
  };

  const handleToggleDraftTag = (tag: string) => {
    setCellDraftTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  };

  const handleAddDraftTag = () => {
    const items = cellTagInput
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    setCellDraftTags((prev) => Array.from(new Set([...prev, ...items])));
    setCellTagInput('');
  };

  const handleAddProperty = () => {
    const label = newPropLabel.trim();
    if (!label) return;
    const baseKey =
      label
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
  };

  const handleToggleColumnVisible = (defKey: string) => {
    actions.updateLibraryPropertySchema(
      library.id,
      schema.map((col) =>
        col.key === defKey ? { ...col, visible: col.visible === false ? true : false } : col,
      ),
    );
  };

  const handleDeleteColumn = (defKey: string) => {
    if (CORE_PROPERTY_KEYS.has(defKey)) return;
    actions.updateLibraryPropertySchema(
      library.id,
      schema.filter((s) => s.key !== defKey),
    );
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
        targetDef = {
          key: 'ai_summary',
          label: 'AI 摘要',
          type: 'text',
          visible: true,
          width: 220,
        };
      } else if (autofillColKey === '__new_ai_keywords__') {
        targetDef = {
          key: 'ai_keywords',
          label: 'AI 关键词',
          type: 'multi_select',
          visible: true,
          width: 160,
        };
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
            '当前筛选行没有需要填充的空白单元格（可关闭「仅填空白」重试）。',
            'No empty cells to fill in current rows.',
          ),
        );
      } else if (res.warning) {
        setAutofillNotice(
          t(
            `远程模型异常，已使用本地规则填充（${res.warning}）`,
            `Used local fallback (${res.warning})`,
          ),
        );
      } else if (!res.usedRemote) {
        setAutofillNotice(
          t(
            '已使用本地离线引擎生成候选值（配置远程模型可获更高语义精度）。',
            'Generated via local offline engine.',
          ),
        );
      }
    } finally {
      setAutofillBusy(false);
      setAutofillProgress(null);
    }
  };

  const handleApplyAutofill = () => {
    const selected = autofillRows.filter((r) => r.selected);
    if (selected.length === 0) return;
    const key = autofillColKey.startsWith('__new_')
      ? autofillColKey.replace(/^__new_|__$/g, '')
      : autofillColKey;
    actions.batchUpdateCardProperties(
      selected.map((r) => ({ cardId: r.cardId, properties: { [key]: r.after } })),
      t(`已 AI 填充 ${selected.length} 行（可撤销）`, `AI filled ${selected.length} rows`),
    );
    setAutofillRows([]);
    setAutofillSheetOpen(false);
  };

  const resetFilters = () => {
    setQuery('');
    setStatusFilter('');
    setPriorityFilter('');
    setGroupBy('none');
    setSortCol('updatedAt');
    setSortDir('desc');
  };

  const renderCellDisplay = (card: Card, def: CardPropertyDef) => {
    const val = card.properties?.[def.key];

    if (def.type === 'checkbox') {
      const checked = val === true;
      return (
        <button
          type="button"
          onClick={() => openCellEditor(card, def)}
          aria-label={`${def.label}: ${checked ? t('已完成', 'Checked') : t('未完成', 'Unchecked')}`}
          className="press flex min-h-[44px] w-full items-center justify-center rounded-lg px-2"
        >
          <span
            className={cn(
              'grid h-5 w-5 place-items-center rounded-md border transition-colors',
              checked
                ? 'border-accent-600 bg-accent-600 text-white'
                : 'border-line-strong bg-surface text-transparent',
            )}
          >
            <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.5} />
          </span>
        </button>
      );
    }

    if (def.type === 'status' || def.type === 'priority' || def.type === 'select') {
      const strVal = typeof val === 'string' ? val : '';
      const badgeTone =
        def.type === 'status'
          ? STATUS_STYLE[strVal] ?? 'bg-paper text-ink-600 border-line'
          : def.type === 'priority'
            ? PRIORITY_STYLE[strVal] ?? 'bg-paper text-ink-600 border-line'
            : 'bg-accent-50 text-accent-700 border-accent-500/20';
      return (
        <button
          type="button"
          onClick={() => openCellEditor(card, def)}
          className="press flex min-h-[44px] w-full items-center rounded-lg px-2 text-left"
        >
          {strVal ? (
            <span
              className={cn(
                'inline-flex max-w-full truncate rounded-md border px-2 py-0.5 text-caption font-medium',
                badgeTone,
              )}
            >
              {strVal}
            </span>
          ) : (
            <span className="text-caption text-ink-300">—</span>
          )}
        </button>
      );
    }

    if (def.type === 'multi_select') {
      const arr = Array.isArray(val) ? val : typeof val === 'string' && val ? [val] : [];
      return (
        <button
          type="button"
          onClick={() => openCellEditor(card, def)}
          className="press flex min-h-[44px] w-full items-center gap-1 overflow-hidden rounded-lg px-2 text-left"
        >
          {arr.length > 0 ? (
            <>
              {arr.slice(0, 2).map((item) => (
                <span
                  key={item}
                  className="max-w-[84px] shrink-0 truncate rounded-md bg-accent-50 px-1.5 py-0.5 text-micro font-medium text-accent-700"
                >
                  {item}
                </span>
              ))}
              {arr.length > 2 ? (
                <span className="font-mono text-micro text-ink-400">+{arr.length - 2}</span>
              ) : null}
            </>
          ) : (
            <span className="text-caption text-ink-300">—</span>
          )}
        </button>
      );
    }

    if (def.type === 'date') {
      const strVal = typeof val === 'string' ? val : '';
      return (
        <button
          type="button"
          onClick={() => openCellEditor(card, def)}
          className="press flex min-h-[44px] w-full items-center rounded-lg px-2 text-left font-mono text-caption tabular-nums"
        >
          {strVal ? (
            <span className="text-ink-700">{strVal}</span>
          ) : (
            <span className="text-ink-300">—</span>
          )}
        </button>
      );
    }

    if (def.type === 'number') {
      const hasNum = typeof val === 'number' && Number.isFinite(val);
      return (
        <button
          type="button"
          onClick={() => openCellEditor(card, def)}
          className="press flex min-h-[44px] w-full items-center justify-end rounded-lg px-2 text-right font-mono text-caption tabular-nums"
        >
          {hasNum ? (
            <span className="text-ink-800">{val}</span>
          ) : (
            <span className="text-ink-300">—</span>
          )}
        </button>
      );
    }

    if (def.type === 'url') {
      const strVal = typeof val === 'string' ? val : '';
      return (
        <button
          type="button"
          onClick={() => openCellEditor(card, def)}
          className="press flex min-h-[44px] w-full items-center gap-1 rounded-lg px-2 text-left text-caption"
        >
          {strVal ? (
            <>
              <span className="min-w-0 flex-1 truncate text-accent-600">
                {strVal.replace(/^https?:\/\//i, '')}
              </span>
              <Icon name="arrowUpRight" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
            </>
          ) : (
            <span className="text-ink-300">—</span>
          )}
        </button>
      );
    }

    const strVal = typeof val === 'string' ? val : '';
    return (
      <button
        type="button"
        onClick={() => openCellEditor(card, def)}
        className="press flex min-h-[44px] w-full items-center rounded-lg px-2 text-left text-caption"
      >
        {strVal ? (
          <span className="truncate text-ink-700">{strVal}</span>
        ) : (
          <span className="text-ink-300">—</span>
        )}
      </button>
    );
  };

  // --- 共用的底部 Sheet 集合（表格与看板共用） ---
  const boardPropDef = schema.find((s) => s.key === boardGroupKey);
  const boardCols =
    boardPropDef?.options && boardPropDef.options.length > 0
      ? boardPropDef.options
      : boardGroupKey === 'status'
        ? STATUS_DEFAULT_OPTIONS
        : PRIORITY_DEFAULT_OPTIONS;

  const sheets = (
    <>
      {/* 单元格编辑器 Sheet */}
      <Sheet
        open={Boolean(editingCard && editingDef)}
        onClose={() => setCellEdit(null)}
        title={editingDef?.label ?? t('编辑属性', 'Edit Property')}
        subtitle={editingCard ? cardLabel(editingCard) : undefined}
        ariaLabel={t('编辑单元格属性', 'Edit cell property')}
        footer={
          editingCard && editingDef ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => saveCellValue(editingCard.id, editingDef.key, null)}
                className="press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-line bg-paper px-4 text-body font-medium text-ink-600"
              >
                {t('清除', 'Clear')}
              </button>
              {editingDef.type !== 'status' &&
              editingDef.type !== 'priority' &&
              editingDef.type !== 'select' ? (
                <button
                  type="button"
                  onClick={handleSaveCellSheet}
                  className="press inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-ink-900 px-4 text-body font-medium text-white"
                >
                  {t('保存', 'Save')}
                </button>
              ) : null}
            </div>
          ) : null
        }
      >
        {editingCard && editingDef ? (
          <div className="space-y-3 p-4">
            {editingDef.type === 'status' ||
            editingDef.type === 'priority' ||
            editingDef.type === 'select' ? (
              <div className="space-y-2">
                {getOptionsForDef(editingDef).length === 0 ? (
                  <p className="py-4 text-center text-caption text-ink-400">
                    {t('此列尚未配置候选项，请在「列」面板中添加。', 'No options configured yet.')}
                  </p>
                ) : (
                  getOptionsForDef(editingDef).map((opt) => {
                    const current = String(editingCard.properties?.[editingDef.key] ?? '');
                    const active = current === opt;
                    const badgeTone =
                      editingDef.type === 'status'
                        ? STATUS_STYLE[opt] ?? 'bg-paper text-ink-700 border-line'
                        : editingDef.type === 'priority'
                          ? PRIORITY_STYLE[opt] ?? 'bg-paper text-ink-700 border-line'
                          : 'bg-accent-50 text-accent-700 border-accent-500/25';
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => saveCellValue(editingCard.id, editingDef.key, opt)}
                        className={cn(
                          'press flex min-h-[48px] w-full items-center justify-between rounded-xl border px-3.5 text-left transition-colors',
                          active
                            ? 'border-accent-500 bg-accent-50/50'
                            : 'border-line bg-surface',
                        )}
                      >
                        <span
                          className={cn(
                            'inline-flex rounded-md border px-2.5 py-0.5 text-caption font-medium',
                            badgeTone,
                          )}
                        >
                          {opt}
                        </span>
                        {active ? (
                          <Icon name="check" className="h-4 w-4 text-accent-600" />
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
            ) : editingDef.type === 'multi_select' ? (
              <div className="space-y-3">
                {cellDraftTags.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {cellDraftTags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => handleToggleDraftTag(tag)}
                        className="press inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-accent-50 px-3 text-caption font-medium text-accent-700"
                      >
                        <span>{tag}</span>
                        <Icon name="close" className="h-3.5 w-3.5" />
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-caption text-ink-400">
                    {t('尚未选择标签，可在下方输入并添加。', 'No items selected yet.')}
                  </p>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={cellTagInput}
                    onChange={(e) => setCellTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddDraftTag();
                      }
                    }}
                    placeholder={t('输入标签，支持逗号分隔…', 'Add tags (comma-separated)…')}
                    className="min-h-[44px] flex-1 rounded-xl border border-line bg-paper px-3 text-body text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                  />
                  <button
                    type="button"
                    onClick={handleAddDraftTag}
                    className="press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-line bg-surface px-4 text-caption font-medium text-ink-800"
                  >
                    {t('添加', 'Add')}
                  </button>
                </div>

                {editingDef.options && editingDef.options.length > 0 ? (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-micro font-medium text-ink-400">
                      {t('预设选项', 'Presets')}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {editingDef.options.map((opt) => {
                        const active = cellDraftTags.includes(opt);
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => handleToggleDraftTag(opt)}
                            className={cn(
                              'press inline-flex min-h-[40px] items-center gap-1 rounded-xl border px-3 text-caption font-medium',
                              active
                                ? 'border-accent-500 bg-accent-50 text-accent-700'
                                : 'border-line bg-paper text-ink-700',
                            )}
                          >
                            {active ? <Icon name="check" className="h-3.5 w-3.5" /> : null}
                            <span>{opt}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : editingDef.type === 'date' ? (
              <div className="space-y-3">
                <input
                  type="date"
                  value={cellDraftText}
                  onChange={(e) => setCellDraftText(e.target.value)}
                  className="min-h-[48px] w-full rounded-xl border border-line bg-paper px-3 font-mono text-body text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                />
                <div className="flex flex-wrap gap-2">
                  {[
                    { label: t('今天', 'Today'), offset: 0 },
                    { label: t('明天', 'Tomorrow'), offset: 1 },
                    { label: t('一周后', '+7d'), offset: 7 },
                  ].map((preset) => (
                    <button
                      key={preset.offset}
                      type="button"
                      onClick={() => {
                        const d = new Date();
                        d.setDate(d.getDate() + preset.offset);
                        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                        setCellDraftText(key);
                      }}
                      className="press min-h-[40px] rounded-xl border border-line bg-paper px-3 text-caption font-medium text-ink-700"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : editingDef.type === 'number' ? (
              <input
                type="number"
                inputMode="decimal"
                value={cellDraftText}
                onChange={(e) => setCellDraftText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveCellSheet();
                }}
                placeholder="0"
                autoFocus
                className="min-h-[48px] w-full rounded-xl border border-line bg-paper px-3 font-mono text-body text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
              />
            ) : editingDef.type === 'url' ? (
              <div className="space-y-3">
                <input
                  type="url"
                  inputMode="url"
                  value={cellDraftText}
                  onChange={(e) => setCellDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveCellSheet();
                  }}
                  placeholder="https://…"
                  autoFocus
                  className="min-h-[48px] w-full rounded-xl border border-line bg-paper px-3 text-body text-accent-700 outline-none focus:border-accent-500 focus:bg-surface"
                />
                {/^https?:\/\//i.test(cellDraftText.trim()) ? (
                  <a
                    href={cellDraftText.trim()}
                    target="_blank"
                    rel="noreferrer"
                    className="press inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-line bg-paper text-caption font-medium text-accent-700"
                  >
                    <span>{t('打开链接', 'Open link')}</span>
                    <Icon name="arrowUpRight" className="h-4 w-4" />
                  </a>
                ) : null}
              </div>
            ) : (
              <textarea
                rows={4}
                value={cellDraftText}
                onChange={(e) => setCellDraftText(e.target.value)}
                placeholder={t('输入文本内容…', 'Enter value…')}
                autoFocus
                className="w-full rounded-xl border border-line bg-paper p-3 text-body text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
              />
            )}
          </div>
        ) : null}
      </Sheet>

      {/* 筛选 / 排序 / 分组 Sheet */}
      <Sheet
        open={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        title={t('筛选与排序', 'Filter & Sort')}
        ariaLabel={t('筛选、排序与分组', 'Filter, sort and group')}
        footer={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={resetFilters}
              className="press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-line bg-paper px-4 text-body font-medium text-ink-600"
            >
              {t('重置', 'Reset')}
            </button>
            <button
              type="button"
              onClick={() => setFilterSheetOpen(false)}
              className="press inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-ink-900 px-4 text-body font-medium text-white"
            >
              {t(`查看 ${sortedCards.length} 行`, `Show ${sortedCards.length} rows`)}
            </button>
          </div>
        }
      >
        <div className="space-y-5 p-4">
          <div className="space-y-2">
            <p className="text-caption font-semibold text-ink-700">{t('状态筛选', 'Status')}</p>
            <div className="flex flex-wrap gap-2">
              {['', ...statusOptions].map((opt) => {
                const active = statusFilter === opt;
                return (
                  <button
                    key={opt || '__all__'}
                    type="button"
                    onClick={() => setStatusFilter(opt)}
                    className={cn(
                      'press min-h-[44px] rounded-xl border px-3.5 text-caption font-medium transition-colors',
                      active
                        ? 'border-ink-900 bg-ink-900 text-white'
                        : 'border-line bg-paper text-ink-700',
                    )}
                  >
                    {opt || t('全部', 'All')}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-caption font-semibold text-ink-700">
              {t('优先级筛选', 'Priority')}
            </p>
            <div className="flex flex-wrap gap-2">
              {['', ...priorityOptions].map((opt) => {
                const active = priorityFilter === opt;
                return (
                  <button
                    key={opt || '__all__'}
                    type="button"
                    onClick={() => setPriorityFilter(opt)}
                    className={cn(
                      'press min-h-[44px] rounded-xl border px-3.5 text-caption font-medium transition-colors',
                      active
                        ? 'border-ink-900 bg-ink-900 text-white'
                        : 'border-line bg-paper text-ink-700',
                    )}
                  >
                    {opt || t('全部', 'All')}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-caption font-semibold text-ink-700">{t('分组方式', 'Group by')}</p>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'none', zh: '不分组', en: 'None' },
                  { id: 'status', zh: '按状态', en: 'Status' },
                  { id: 'priority', zh: '按优先级', en: 'Priority' },
                  { id: 'folder', zh: '按文件夹', en: 'Folder' },
                ] as const
              ).map((item) => {
                const active = groupBy === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setGroupBy(item.id)}
                    className={cn(
                      'press min-h-[44px] rounded-xl border px-3 text-caption font-medium',
                      active
                        ? 'border-accent-500 bg-accent-50 text-accent-700'
                        : 'border-line bg-paper text-ink-700',
                    )}
                  >
                    {lang === 'en' ? item.en : item.zh}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-caption font-semibold text-ink-700">{t('排序字段', 'Sort by')}</p>
            <div className="flex items-center gap-2">
              <select
                value={sortCol}
                onChange={(e) => setSortCol(e.target.value)}
                className="min-h-[44px] flex-1 rounded-xl border border-line bg-paper px-3 text-body text-ink-900 outline-none focus:border-accent-500"
              >
                <option value="updatedAt">{t('更新于', 'Updated')}</option>
                <option value="createdAt">{t('创建于', 'Created')}</option>
                <option value="title">{t('标题', 'Title')}</option>
                {schema.map((def) => (
                  <option key={def.key} value={def.key}>
                    {def.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="press inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-line bg-paper px-3.5 text-caption font-medium text-ink-800"
              >
                <Icon
                  name={sortDir === 'asc' ? 'arrowUp' : 'arrowDown'}
                  className="h-4 w-4"
                />
                <span>{sortDir === 'asc' ? t('升序', 'Asc') : t('降序', 'Desc')}</span>
              </button>
            </div>
          </div>
        </div>
      </Sheet>

      {/* 属性列管理（Schema）Sheet */}
      <Sheet
        open={schemaSheetOpen}
        onClose={() => setSchemaSheetOpen(false)}
        title={t('管理属性列', 'Property Columns')}
        subtitle={library.title}
        ariaLabel={t('管理自定义属性列', 'Manage property schema')}
      >
        <div className="space-y-5 p-4">
          <div className="space-y-2">
            {schema.map((def) => {
              const isVisible = def.visible !== false;
              const isCore = CORE_PROPERTY_KEYS.has(def.key);
              const typeLabel =
                lang === 'en' ? PROP_TYPE_LABELS[def.type].en : PROP_TYPE_LABELS[def.type].zh;
              return (
                <div
                  key={def.key}
                  className="flex min-h-[52px] items-center justify-between gap-2 rounded-xl border border-line bg-paper/70 pl-3 pr-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body font-medium text-ink-900">{def.label}</div>
                    <div className="text-micro text-ink-400">
                      {typeLabel}
                      {def.options && def.options.length > 0
                        ? ` · ${def.options.length} ${t('项', 'opts')}`
                        : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleToggleColumnVisible(def.key)}
                      aria-label={isVisible ? t('隐藏此列', 'Hide column') : t('显示此列', 'Show column')}
                      className={cn(
                        'press grid h-11 w-11 place-items-center rounded-xl transition-colors',
                        isVisible
                          ? 'bg-accent-50 text-accent-700'
                          : 'bg-surface text-ink-300',
                      )}
                    >
                      <Icon name="eye" className="h-4 w-4" />
                    </button>
                    {!isCore ? (
                      <button
                        type="button"
                        onClick={() => handleDeleteColumn(def.key)}
                        aria-label={t('删除此列', 'Remove column')}
                        className="press grid h-11 w-11 place-items-center rounded-xl text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Icon name="trash" className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="space-y-3 border-t border-line-soft pt-4">
            <h3 className="text-caption font-semibold text-ink-800">
              {t('新增属性列', 'Add Property Column')}
            </h3>
            <input
              type="text"
              value={newPropLabel}
              onChange={(e) => setNewPropLabel(e.target.value)}
              placeholder={t('列名（如 负责人 / 进度 / 评分）', 'Column name (e.g. Owner / Score)')}
              className="min-h-[44px] w-full rounded-xl border border-line bg-paper px-3 text-body text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
            />
            <select
              value={newPropType}
              onChange={(e) => setNewPropType(e.target.value as CardPropertyType)}
              className="min-h-[44px] w-full rounded-xl border border-line bg-paper px-3 text-body text-ink-900 outline-none focus:border-accent-500"
            >
              {CARD_PROPERTY_TYPES.map((tp) => (
                <option key={tp} value={tp}>
                  {lang === 'en' ? PROP_TYPE_LABELS[tp].en : PROP_TYPE_LABELS[tp].zh}
                </option>
              ))}
            </select>
            {newPropType === 'select' ||
            newPropType === 'multi_select' ||
            newPropType === 'status' ||
            newPropType === 'priority' ? (
              <input
                type="text"
                value={newPropOptions}
                onChange={(e) => setNewPropOptions(e.target.value)}
                placeholder={t('候选项（逗号分隔）', 'Options (comma separated)')}
                className="min-h-[44px] w-full rounded-xl border border-line bg-paper px-3 text-body text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
              />
            ) : null}
            <button
              type="button"
              disabled={!newPropLabel.trim()}
              onClick={handleAddProperty}
              className="press inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-4 text-body font-medium text-white disabled:opacity-40"
            >
              <Icon name="plus" className="h-4 w-4" />
              <span>{t('添加列', 'Add Column')}</span>
            </button>
          </div>
        </div>
      </Sheet>

      {/* AI 批量自动填充 Sheet */}
      <Sheet
        open={autofillSheetOpen}
        onClose={() => {
          autofillAbortRef.current?.abort();
          setAutofillSheetOpen(false);
        }}
        title={t('AI 批量自动填充', 'AI Batch Autofill')}
        subtitle={t(`当前筛选范围 ${sortedCards.length} 行`, `${sortedCards.length} rows in scope`)}
        ariaLabel={t('AI 批量自动填充', 'AI Batch Autofill')}
        footer={
          autofillRows.length > 0 ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAutofillRows([])}
                className="press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-line bg-paper px-4 text-body font-medium text-ink-600"
              >
                {t('清空预览', 'Clear')}
              </button>
              <button
                type="button"
                disabled={!autofillRows.some((r) => r.selected)}
                onClick={handleApplyAutofill}
                className="press inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-ink-900 px-4 text-body font-medium text-white disabled:opacity-40"
              >
                {t(
                  `应用所选 (${autofillRows.filter((r) => r.selected).length})`,
                  `Apply (${autofillRows.filter((r) => r.selected).length})`,
                )}
              </button>
            </div>
          ) : autofillBusy ? (
            <button
              type="button"
              onClick={() => autofillAbortRef.current?.abort()}
              className="press inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-rose-500/30 bg-rose-50 px-4 text-body font-medium text-rose-600"
            >
              {autofillProgress
                ? t(
                    `停止 (${autofillProgress.done}/${autofillProgress.total})`,
                    `Stop (${autofillProgress.done}/${autofillProgress.total})`,
                  )
                : t('停止', 'Stop')}
            </button>
          ) : (
            <button
              type="button"
              disabled={sortedCards.length === 0}
              onClick={() => void handleRunAutofillPreview()}
              className="press inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-4 text-body font-medium text-white disabled:opacity-40"
            >
              <Icon name="sparkles" className="h-4 w-4" />
              <span>{t('生成预览', 'Generate Preview')}</span>
            </button>
          )
        }
      >
        <div className="space-y-4 p-4">
          <div className="space-y-1.5">
            <label className="text-caption font-semibold text-ink-700">
              {t('目标列', 'Target Column')}
            </label>
            <select
              value={autofillColKey}
              onChange={(e) => setAutofillColKey(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-line bg-paper px-3 text-body text-ink-900 outline-none focus:border-accent-500"
            >
              {schema.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
              {!schema.some((s) => s.key === 'ai_summary') ? (
                <option value="__new_ai_summary__">
                  {t('＋ 新建「AI 摘要」列', '+ New "AI Summary" column')}
                </option>
              ) : null}
              {!schema.some((s) => s.key === 'ai_keywords') ? (
                <option value="__new_ai_keywords__">
                  {t('＋ 新建「AI 关键词」列', '+ New "AI Keywords" column')}
                </option>
              ) : null}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-caption font-semibold text-ink-700">
              {t('填充规则', 'Preset')}
            </label>
            <select
              value={autofillPreset}
              onChange={(e) => setAutofillPreset(e.target.value as AiAutofillPresetId)}
              className="min-h-[44px] w-full rounded-xl border border-line bg-paper px-3 text-body text-ink-900 outline-none focus:border-accent-500"
            >
              {AI_AUTOFILL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {lang === 'en' ? p.labelEn : p.label}
                </option>
              ))}
            </select>
          </div>

          {autofillPreset === 'custom' ? (
            <textarea
              rows={2}
              value={autofillCustomPrompt}
              onChange={(e) => setAutofillCustomPrompt(e.target.value)}
              placeholder={t(
                '例如：提炼这篇笔记面向的读者群体（不超过 15 字）',
                'e.g. Target audience in under 10 words',
              )}
              className="w-full rounded-xl border border-line bg-paper p-3 text-body text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
            />
          ) : null}

          <button
            type="button"
            onClick={() => setAutofillOnlyEmpty((v) => !v)}
            className="press flex min-h-[44px] w-full items-center justify-between rounded-xl border border-line bg-paper px-3.5 text-body text-ink-800"
          >
            <span>{t('仅填空白单元格', 'Only empty cells')}</span>
            <span
              className={cn(
                'grid h-5 w-5 place-items-center rounded-md border',
                autofillOnlyEmpty
                  ? 'border-accent-600 bg-accent-600 text-white'
                  : 'border-line-strong bg-surface text-transparent',
              )}
            >
              <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.5} />
            </span>
          </button>

          {autofillNotice ? (
            <p className="rounded-xl bg-accent-50/70 px-3 py-2 text-caption text-ink-600">
              {autofillNotice}
            </p>
          ) : null}

          {autofillRows.length > 0 ? (
            <div className="overflow-hidden rounded-xl border border-line bg-surface">
              {autofillRows.map((row, idx) => (
                <button
                  key={row.cardId}
                  type="button"
                  onClick={() =>
                    setAutofillRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, selected: !r.selected } : r)),
                    )
                  }
                  className="press flex min-h-[52px] w-full items-center gap-3 border-b border-line-soft px-3 py-2 text-left last:border-b-0"
                >
                  <span
                    className={cn(
                      'grid h-5 w-5 shrink-0 place-items-center rounded-md border',
                      row.selected
                        ? 'border-accent-600 bg-accent-600 text-white'
                        : 'border-line-strong bg-surface text-transparent',
                    )}
                  >
                    <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.5} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-caption font-medium text-ink-900">
                      {row.cardTitle}
                    </div>
                    <div className="truncate font-mono text-micro text-accent-700">
                      {row.before !== undefined ? `${formatPropertyPreview(row.before)} → ` : ''}
                      {formatPropertyPreview(row.after)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </Sheet>

      {/* 看板卡片切换分组 Sheet */}
      <Sheet
        open={Boolean(movingBoardCard)}
        onClose={() => setBoardMoveCardId(null)}
        title={boardGroupKey === 'status' ? t('切换状态', 'Change Status') : t('切换优先级', 'Change Priority')}
        subtitle={movingBoardCard ? cardLabel(movingBoardCard) : undefined}
        ariaLabel={t('切换卡片分组', 'Change card group')}
      >
        {movingBoardCard ? (
          <div className="space-y-2 p-4">
            {['', ...boardCols].map((opt) => {
              const current = String(movingBoardCard.properties?.[boardGroupKey] ?? '');
              const active = current === opt;
              const label =
                opt ||
                (boardGroupKey === 'status'
                  ? t('未设状态', 'No Status')
                  : t('未设优先级', 'No Priority'));
              const badgeTone =
                boardGroupKey === 'status'
                  ? STATUS_STYLE[opt] ?? 'bg-paper text-ink-600 border-line'
                  : PRIORITY_STYLE[opt] ?? 'bg-paper text-ink-600 border-line';
              return (
                <button
                  key={opt || '__empty__'}
                  type="button"
                  onClick={() => {
                    actions.updateCardMeta(movingBoardCard.id, {
                      properties: { [boardGroupKey]: opt || null },
                    });
                    setBoardMoveCardId(null);
                  }}
                  className={cn(
                    'press flex min-h-[48px] w-full items-center justify-between rounded-xl border px-3.5 text-left',
                    active
                      ? 'border-accent-500 bg-accent-50/50'
                      : 'border-line bg-surface',
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex rounded-md border px-2.5 py-0.5 text-caption font-medium',
                      badgeTone,
                    )}
                  >
                    {label}
                  </span>
                  {active ? <Icon name="check" className="h-4 w-4 text-accent-600" /> : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </Sheet>
    </>
  );

  // --- 属性看板视角（按状态或优先级横向分列） ---
  if (mode === 'board') {
    const allCols = ['', ...boardCols];
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 space-y-2 border-b border-line-soft/75 bg-paper px-4 py-2.5">
          <div className="mx-auto flex w-full max-w-[780px] items-center gap-2">
            <div className="flex shrink-0 items-center rounded-xl bg-black/[0.045] p-1">
              {(['status', 'priority'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setBoardGroupKey(k)}
                  className={cn(
                    'press inline-flex h-9 items-center rounded-lg px-3 text-caption font-medium transition-colors',
                    boardGroupKey === k
                      ? 'bg-surface text-ink-900 shadow-hairline'
                      : 'text-ink-500',
                  )}
                >
                  {k === 'status' ? t('状态', 'Status') : t('优先级', 'Priority')}
                </button>
              ))}
            </div>
            <div className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface px-3">
              <Icon name="search" className="h-4 w-4 shrink-0 text-ink-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('筛选卡片…', 'Filter cards…')}
                className="min-w-0 flex-1 bg-transparent text-caption text-ink-900 placeholder:text-ink-400 focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={t('清除搜索', 'Clear search')}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-ink-400"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div className="no-scrollbar flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto overflow-y-hidden px-4 pb-tab-list pt-3">
          {allCols.map((colVal) => {
            const colCards = sortedCards.filter(
              (c) => String(c.properties?.[boardGroupKey] ?? '') === colVal,
            );
            const colTitle =
              colVal ||
              (boardGroupKey === 'status'
                ? t('未设状态', 'No Status')
                : t('未设优先级', 'No Priority'));
            return (
              <div
                key={colVal || '__empty__'}
                className="flex h-full w-[276px] shrink-0 snap-start flex-col rounded-2xl border border-line bg-paper-deep/65 p-2.5"
              >
                <div className="mb-2 flex items-center justify-between px-1">
                  <span
                    className={cn(
                      'inline-flex items-center rounded-md border px-2.5 py-0.5 text-caption font-medium',
                      boardGroupKey === 'status'
                        ? STATUS_STYLE[colVal] ?? 'border-line bg-surface text-ink-600'
                        : PRIORITY_STYLE[colVal] ?? 'border-line bg-surface text-ink-600',
                    )}
                  >
                    {colTitle}
                  </span>
                  <span className="font-mono text-micro tabular-nums text-ink-400">
                    {colCards.length}
                  </span>
                </div>

                <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                  {colCards.map((card) => {
                    const tags = selectCardTags(card).slice(0, 2);
                    const due =
                      typeof card.properties?.dueDate === 'string' ? card.properties.dueDate : '';
                    const otherProp =
                      boardGroupKey === 'status'
                        ? String(card.properties?.priority ?? '')
                        : String(card.properties?.status ?? '');
                    return (
                      <div
                        key={card.id}
                        className="rounded-xl border border-line bg-surface p-3 shadow-hairline"
                      >
                        <button
                          type="button"
                          onClick={() => actions.openEditor(card.id, 'full')}
                          className="press block min-h-[28px] w-full text-left text-body font-medium leading-snug text-ink-900"
                        >
                          {card.icon ? <span className="mr-1">{card.icon}</span> : null}
                          {cardLabel(card)}
                        </button>
                        {(otherProp || due || tags.length > 0) ? (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-micro">
                            {otherProp ? (
                              <span className="rounded-md bg-paper-deep px-1.5 py-0.5 text-ink-600">
                                {otherProp}
                              </span>
                            ) : null}
                            {due ? (
                              <span className="inline-flex items-center gap-1 font-mono text-ink-400">
                                <Icon name="calendar" className="h-3 w-3" />
                                {due}
                              </span>
                            ) : null}
                            {tags.map((tg) => (
                              <span
                                key={tg}
                                className="rounded-md bg-accent-50 px-1.5 py-0.5 text-accent-700"
                              >
                                #{tg}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="mt-2 flex items-center justify-between gap-2 border-t border-line-soft pt-2">
                          <span className="text-micro text-ink-400">
                            {relativeTime(card.updatedAt)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setBoardMoveCardId(card.id)}
                            className="press inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-line bg-paper px-2.5 text-micro font-medium text-ink-700"
                          >
                            <span>{t('移动', 'Move')}</span>
                            <Icon name="chevronDown" className="h-3 w-3 text-ink-400" />
                          </button>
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
                      if (colVal) {
                        actions.updateCardMeta(created, {
                          properties: { [boardGroupKey]: colVal },
                        });
                      }
                      actions.openEditor(created, 'full');
                    }
                  }}
                  className="press mt-2 flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-dashed border-line-strong bg-surface/50 text-caption font-medium text-ink-600"
                >
                  <Icon name="plus" className="h-4 w-4" />
                  <span>{t('新建卡片', 'New card')}</span>
                </button>
              </div>
            );
          })}
        </div>

        {sheets}
      </div>
    );
  }

  // --- 数据库表格视角（首列 sticky + 横向滑动 + Sheet 编辑） ---
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 移动端紧凑操作条：搜索 + 筛选/排序 + 列 + AI 填充（全部 >= 44px） */}
      <div className="shrink-0 border-b border-line-soft/75 bg-paper px-4 py-2">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-2">
          <div className="flex items-center gap-2">
            <div className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface px-3">
              <Icon name="search" className="h-4 w-4 shrink-0 text-ink-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('过滤标题 / 标签 / 属性…', 'Filter title / tags / props…')}
                className="min-w-0 flex-1 bg-transparent text-caption text-ink-900 placeholder:text-ink-400 focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={t('清除搜索', 'Clear search')}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-ink-400"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <span className="shrink-0 font-mono text-micro tabular-nums text-ink-400">
              {sortedCards.length}/{cards.length}
            </span>
          </div>

          <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
            <button
              type="button"
              onClick={() => setFilterSheetOpen(true)}
              className={cn(
                'press inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border px-3 text-caption font-medium',
                activeFilterCount > 0
                  ? 'border-accent-500/40 bg-accent-50 text-accent-700'
                  : 'border-line bg-surface text-ink-700',
              )}
            >
              <Icon name="sliders" className="h-4 w-4" />
              <span>{t('筛选排序', 'Filter')}</span>
              {activeFilterCount > 0 ? (
                <span className="rounded-full bg-accent-600 px-1.5 py-0.5 font-mono text-[10px] leading-none text-white">
                  {activeFilterCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => setSchemaSheetOpen(true)}
              className="press inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 text-caption font-medium text-ink-700"
            >
              <Icon name="columns" className="h-4 w-4" />
              <span>{t('列', 'Columns')}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutofillSheetOpen(true)}
              className="press inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 text-caption font-medium text-ink-700"
            >
              <Icon name="sparkles" className="h-4 w-4 text-accent-600" />
              <span>{t('AI 填充', 'AI Fill')}</span>
            </button>

            {activeFilterCount > 0 ? (
              <button
                type="button"
                onClick={resetFilters}
                className="press inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-xl px-2.5 text-caption text-ink-500"
              >
                <Icon name="undo" className="h-3.5 w-3.5" />
                <span>{t('重置', 'Reset')}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {/* 表格滚动容器：纵横双向滚，底部保留导航避让 */}
      <div className="no-scrollbar min-h-0 flex-1 overflow-auto pb-tab-list">
        <table className="w-full min-w-max border-collapse text-left">
          <thead>
            <tr className="sticky top-0 z-20 border-b border-line bg-paper-deep text-micro font-medium text-ink-500">
              <th className="sticky left-0 z-30 w-[164px] min-w-[148px] max-w-[196px] border-r border-line bg-paper-deep px-3 py-0 shadow-[2px_0_6px_-4px_rgba(20,23,27,0.12)]">
                <button
                  type="button"
                  onClick={() => handleSort('title')}
                  className="flex min-h-[44px] w-full items-center gap-1 text-left"
                >
                  <span>{t('名称', 'Title')}</span>
                  {sortCol === 'title' ? (
                    <Icon
                      name={sortDir === 'asc' ? 'arrowUp' : 'arrowDown'}
                      className="h-3 w-3 shrink-0"
                    />
                  ) : null}
                </button>
              </th>
              {visibleSchema.map((def) => (
                <th key={def.key} className="min-w-[108px] border-r border-line-soft/80 px-2 py-0">
                  <button
                    type="button"
                    onClick={() => handleSort(def.key)}
                    className="flex min-h-[44px] w-full items-center gap-1 text-left"
                  >
                    <span className="truncate">{def.label}</span>
                    {sortCol === def.key ? (
                      <Icon
                        name={sortDir === 'asc' ? 'arrowUp' : 'arrowDown'}
                        className="h-3 w-3 shrink-0"
                      />
                    ) : null}
                  </button>
                </th>
              ))}
              <th className="min-w-[110px] border-r border-line-soft/80 px-3 py-0">
                <div className="flex min-h-[44px] items-center">{t('标签', 'Tags')}</div>
              </th>
              <th className="min-w-[92px] px-2 py-0">
                <button
                  type="button"
                  onClick={() => handleSort('updatedAt')}
                  className="flex min-h-[44px] w-full items-center gap-1 text-left"
                >
                  <span>{t('更新于', 'Updated')}</span>
                  {sortCol === 'updatedAt' ? (
                    <Icon
                      name={sortDir === 'asc' ? 'arrowUp' : 'arrowDown'}
                      className="h-3 w-3 shrink-0"
                    />
                  ) : null}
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
                    <tr className="border-b border-line bg-paper">
                      <td
                        colSpan={visibleSchema.length + 3}
                        className="sticky left-0 bg-paper px-3 py-0"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedGroups((prev) => ({
                              ...prev,
                              [grp.key]: !prev[grp.key],
                            }))
                          }
                          className="flex min-h-[44px] items-center gap-2 text-caption font-semibold text-ink-800"
                        >
                          <Icon
                            name={isCollapsed ? 'chevronRight' : 'chevronDown'}
                            className="h-3.5 w-3.5 text-ink-400"
                          />
                          <span>{grp.label}</span>
                          <span className="rounded-md bg-paper-deep px-1.5 py-0.5 font-mono text-micro font-normal text-ink-500">
                            {grp.items.length}
                          </span>
                        </button>
                      </td>
                    </tr>
                  ) : null}

                  {!isCollapsed
                    ? grp.items.map((card) => {
                        const tags = selectCardTags(card).slice(0, 2);
                        return (
                          <tr key={card.id} className="border-b border-line-soft bg-surface">
                            <td className="sticky left-0 z-10 w-[164px] min-w-[148px] max-w-[196px] border-r border-line bg-surface px-0 py-0 shadow-[2px_0_6px_-4px_rgba(20,23,27,0.12)]">
                              <button
                                type="button"
                                onClick={() => actions.openEditor(card.id, 'full')}
                                className="press flex min-h-[48px] w-full items-center gap-1.5 px-3 text-left text-caption font-medium text-ink-900"
                              >
                                {card.icon ? (
                                  <span className="shrink-0 text-sm">{card.icon}</span>
                                ) : null}
                                <span className="min-w-0 flex-1 truncate">{cardLabel(card)}</span>
                              </button>
                            </td>
                            {visibleSchema.map((def) => (
                              <td
                                key={def.key}
                                className="border-r border-line-soft/70 px-0.5 py-0.5"
                              >
                                {renderCellDisplay(card, def)}
                              </td>
                            ))}
                            <td className="border-r border-line-soft/70 px-2.5 py-1">
                              <div className="flex flex-wrap gap-1">
                                {tags.map((tg) => (
                                  <span
                                    key={tg}
                                    className="rounded-md bg-accent-50 px-1.5 py-0.5 text-micro text-accent-700"
                                  >
                                    #{tg}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-1 font-mono text-micro tabular-nums text-ink-400">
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
            <tr className="border-b border-line-soft bg-paper/60">
              <td colSpan={visibleSchema.length + 3} className="px-3 py-1">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleCreateRow();
                  }}
                  className="flex min-h-[44px] items-center gap-2"
                >
                  <Icon name="plus" className="h-4 w-4 shrink-0 text-ink-400" />
                  <input
                    type="text"
                    value={newRowDraft}
                    onChange={(e) => setNewRowDraft(e.target.value)}
                    placeholder={t('输入标题，在此库新建一行…', 'Type title to add a row…')}
                    className="min-h-[44px] min-w-0 flex-1 bg-transparent text-caption text-ink-900 placeholder:text-ink-400 focus:outline-none"
                  />
                  {newRowDraft.trim() ? (
                    <button
                      type="submit"
                      className="press inline-flex min-h-[36px] shrink-0 items-center rounded-lg bg-accent-600 px-3 text-caption font-medium text-white"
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
            <tr className="bg-paper-deep/75 font-mono text-micro tabular-nums text-ink-500">
              <td className="sticky left-0 z-10 border-r border-line bg-paper-deep px-3 py-2.5 shadow-[2px_0_6px_-4px_rgba(20,23,27,0.12)]">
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
                    <td
                      key={def.key}
                      className="border-r border-line-soft/70 px-2.5 py-2.5 text-right"
                    >
                      {nums.length > 0 ? `Σ ${sum} · μ ${avg}` : '—'}
                    </td>
                  );
                }
                if (def.type === 'checkbox') {
                  const done = sortedCards.filter((c) => c.properties?.[def.key] === true).length;
                  const pct =
                    sortedCards.length > 0 ? Math.round((done / sortedCards.length) * 100) : 0;
                  return (
                    <td key={def.key} className="border-r border-line-soft/70 px-2.5 py-2.5">
                      {done}/{sortedCards.length} ({pct}%)
                    </td>
                  );
                }
                if (def.type === 'status') {
                  const done = sortedCards.filter(
                    (c) => c.properties?.[def.key] === '已完成',
                  ).length;
                  return (
                    <td key={def.key} className="border-r border-line-soft/70 px-2.5 py-2.5">
                      {t('完成', 'Done')} {done}/{sortedCards.length}
                    </td>
                  );
                }
                const filled = sortedCards.filter(
                  (c) => c.properties?.[def.key] !== undefined,
                ).length;
                return (
                  <td key={def.key} className="border-r border-line-soft/70 px-2.5 py-2.5">
                    {filled > 0 ? `${filled} ${t('已填', 'filled')}` : ''}
                  </td>
                );
              })}
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>

      {sheets}
    </div>
  );
}
