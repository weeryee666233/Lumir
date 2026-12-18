/**
 * 内置扩展模块 #1：自定义卡片工坊（CustomCardStudioView）。
 *
 * 按需在「设置 → 功能扩展」中开启，关闭时不在侧边栏和 ⌘K 中露面；
 * 开启后提供：
 * 1. 可视化配置输入参数（滑块变量）与安全输出公式（基于 safeFormula，零 eval）；
 * 2. 实时可拖动预览卡片与即时语法报错；
 * 3. 保存到「我的模板」、从官方预设克隆、以及一键生成活体交互卡入库；
 * 4. 标准 JSON 模板（lumir.card-template.v1）复制 / 下载导出与粘贴 / 文件导入。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, Chip, IconButton, Input, RangeSlider, cn } from '@/components/ui';
import {
  BUILTIN_CARD_TEMPLATES,
  CUSTOM_CARD_ICONS,
  createBlankTemplateDraft,
  defaultStateForFormula,
  parseCardTemplateJson,
  serializeCardTemplate,
  validateCustomCardTemplate,
} from '@/domain/customCardTemplates';
import type {
  CustomCardTemplate,
  FormulaInputField,
  FormulaOutputField,
} from '@/domain/types';
import { writeClipboard } from '@/lib/clipboard';
import { newId } from '@/lib/id';
import { evaluateFormula } from '@/lib/safeFormula';

interface StudioDraft {
  /** 如果正在编辑「我的模板」中的某一条，则记录其 id；null 表示新建或从官方预设派生 */
  editingTemplateId: string | null;
  title: string;
  description: string;
  icon: string;
  inputs: FormulaInputField[];
  outputs: FormulaOutputField[];
}

function draftFromTemplate(
  tpl: Pick<CustomCardTemplate, 'title' | 'description' | 'icon' | 'formula'>,
  editingTemplateId: string | null,
): StudioDraft {
  return {
    editingTemplateId,
    title: tpl.title,
    description: tpl.description ?? '',
    icon: tpl.icon ?? '🧮',
    inputs: tpl.formula.inputs.map((i) => ({ ...i })),
    outputs: tpl.formula.outputs.map((o) => ({ ...o })),
  };
}

function nextUniqueKey(inputs: readonly FormulaInputField[]): string {
  const used = new Set(inputs.map((i) => i.key.trim()));
  let idx = inputs.length + 1;
  while (used.has(`x${idx}`)) idx += 1;
  return `x${idx}`;
}

export function CustomCardStudioView() {
  const { state, actions } = useApp();
  const userTemplates = state.db.prefs.customCardTemplates ?? [];

  const [draft, setDraft] = useState<StudioDraft>(() => {
    const first = userTemplates[0] ?? BUILTIN_CARD_TEMPLATES[0];
    return draftFromTemplate(first, userTemplates[0] ? first.id : null);
  });
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(
    userTemplates[0] ? null : BUILTIN_CARD_TEMPLATES[0].id,
  );
  const [previewState, setPreviewState] = useState<Record<string, number>>(() =>
    defaultStateForFormula((userTemplates[0] ?? BUILTIN_CARD_TEMPLATES[0]).formula),
  );
  const [focusedOutputIndex, setFocusedOutputIndex] = useState<number>(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 当输入参数增删或范围变化时，同步修剪 previewState
  useEffect(() => {
    setPreviewState((prev) => {
      const next: Record<string, number> = {};
      for (const field of draft.inputs) {
        const current = prev[field.key];
        const base = typeof current === 'number' && Number.isFinite(current) ? current : field.defaultValue;
        next[field.key] = Math.min(field.max, Math.max(field.min, base));
      }
      return next;
    });
  }, [draft.inputs]);

  const formulaConfig = useMemo(
    () => ({ inputs: draft.inputs, outputs: draft.outputs }),
    [draft.inputs, draft.outputs],
  );

  const validation = useMemo(
    () => validateCustomCardTemplate({ title: draft.title, formula: formulaConfig }),
    [draft.title, formulaConfig],
  );

  const previewResults = useMemo(() => {
    return draft.outputs.map((out, idx) => {
      let value = 0;
      let errMsg: string | null = null;
      try {
        value = evaluateFormula(out.formula, previewState);
      } catch (err) {
        errMsg = err instanceof Error ? err.message : '公式错误';
      }
      const decimals = typeof out.decimals === 'number' ? Math.max(0, Math.min(4, out.decimals)) : 1;
      const formatted = errMsg
        ? '—'
        : Number.isInteger(value) && decimals === 0
          ? String(value)
          : value.toFixed(decimals);
      return { ...out, idx, formatted, errMsg };
    });
  }, [draft.outputs, previewState]);

  const selectUserTemplate = (tpl: CustomCardTemplate) => {
    setDraft(draftFromTemplate(tpl, tpl.id));
    setSelectedPresetId(null);
    setPreviewState(defaultStateForFormula(tpl.formula));
    setConfirmDeleteId(null);
  };

  const selectBuiltinTemplate = (tpl: CustomCardTemplate) => {
    setDraft(draftFromTemplate(tpl, null));
    setSelectedPresetId(tpl.id);
    setPreviewState(defaultStateForFormula(tpl.formula));
    setConfirmDeleteId(null);
  };

  const handleNewBlank = () => {
    const blank = createBlankTemplateDraft();
    setDraft(draftFromTemplate(blank, null));
    setSelectedPresetId(null);
    setPreviewState(defaultStateForFormula(blank.formula));
    setConfirmDeleteId(null);
  };

  const handleSaveTemplate = () => {
    if (!validation.valid) {
      actions.reportError(validation.errors[0] ?? '请先修复配方错误');
      return;
    }
    const now = Date.now();
    const existing = draft.editingTemplateId
      ? userTemplates.find((t) => t.id === draft.editingTemplateId)
      : undefined;
    const id = existing?.id ?? newId('tpl');
    const saved: CustomCardTemplate = {
      id,
      title: draft.title.trim(),
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      icon: draft.icon || '🧮',
      formula: {
        inputs: draft.inputs.map((i) => ({
          ...i,
          key: i.key.trim(),
          label: i.label.trim(),
          ...(i.unit?.trim() ? { unit: i.unit.trim() } : { unit: undefined }),
        })),
        outputs: draft.outputs.map((o) => ({
          ...o,
          label: o.label.trim(),
          formula: o.formula.trim(),
          ...(o.unit?.trim() ? { unit: o.unit.trim() } : { unit: undefined }),
        })),
      },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    actions.saveCustomCardTemplate(saved);
    setDraft(draftFromTemplate(saved, saved.id));
    setSelectedPresetId(null);
  };

  const handleCreateCard = () => {
    if (!validation.valid) {
      actions.reportError(validation.errors[0] ?? '请先修复配方错误');
      return;
    }
    actions.createCustomCardFromTemplate({
      title: draft.title.trim(),
      formula: formulaConfig,
    });
  };

  const handleCopyJson = async () => {
    if (!validation.valid) {
      actions.reportError(validation.errors[0] ?? '请先修复配方错误后再导出');
      return;
    }
    const json = serializeCardTemplate({
      title: draft.title,
      description: draft.description,
      icon: draft.icon,
      formula: formulaConfig,
    });
    try {
      await writeClipboard(json);
      actions.showToast('已复制模板 JSON 到剪贴板，可直接分享给他人导入');
    } catch {
      actions.reportError('复制失败，请尝试下载 JSON 文件');
    }
  };

  const handleDownloadJson = () => {
    if (!validation.valid) {
      actions.reportError(validation.errors[0] ?? '请先修复配方错误后再导出');
      return;
    }
    const json = serializeCardTemplate({
      title: draft.title,
      description: draft.description,
      icon: draft.icon,
      formula: formulaConfig,
    });
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = draft.title.trim().replace(/[\\/:*?"<>|]+/g, '_') || 'lumir-card-template';
    a.href = url;
    a.download = `${safeName}.lumir-card.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    actions.showToast(`已导出模板文件「${safeName}.lumir-card.json」`);
  };

  const handleConfirmImport = () => {
    const parsed = parseCardTemplateJson(importText);
    if (!parsed.ok) {
      setImportError(parsed.error);
      return;
    }
    const now = Date.now();
    const saved: CustomCardTemplate = {
      id: newId('tpl'),
      ...parsed.template,
      createdAt: now,
      updatedAt: now,
    };
    actions.saveCustomCardTemplate(saved);
    setDraft(draftFromTemplate(saved, saved.id));
    setSelectedPresetId(null);
    setPreviewState(defaultStateForFormula(saved.formula));
    setImportOpen(false);
    setImportText('');
    setImportError(null);
  };

  const handleUploadFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setImportText(content);
      const check = parseCardTemplateJson(content);
      setImportError(check.ok ? null : check.error);
    };
    reader.readAsText(file, 'utf-8');
  };

  const updateInputField = (index: number, patch: Partial<FormulaInputField>) => {
    setDraft((prev) => ({
      ...prev,
      inputs: prev.inputs.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    }));
  };

  const addInputField = () => {
    setDraft((prev) => {
      const key = nextUniqueKey(prev.inputs);
      return {
        ...prev,
        inputs: [
          ...prev.inputs,
          { key, label: `参数 ${prev.inputs.length + 1}`, min: 0, max: 100, step: 1, defaultValue: 10 },
        ],
      };
    });
  };

  const removeInputField = (index: number) => {
    setDraft((prev) => ({
      ...prev,
      inputs: prev.inputs.filter((_, idx) => idx !== index),
    }));
  };

  const updateOutputField = (index: number, patch: Partial<FormulaOutputField>) => {
    setDraft((prev) => ({
      ...prev,
      outputs: prev.outputs.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    }));
  };

  const addOutputField = () => {
    const nextIndex = draft.outputs.length;
    setDraft((prev) => {
      const firstKey = prev.inputs[0]?.key || 'a';
      return {
        ...prev,
        outputs: [
          ...prev.outputs,
          { label: `结果 ${prev.outputs.length + 1}`, formula: firstKey, decimals: 1 },
        ],
      };
    });
    setFocusedOutputIndex(nextIndex);
  };

  const removeOutputField = (index: number) => {
    const remainingCount = Math.max(0, draft.outputs.length - 1);
    setDraft((prev) => ({
      ...prev,
      outputs: prev.outputs.filter((_, idx) => idx !== index),
    }));
    setFocusedOutputIndex((prev) => {
      if (remainingCount === 0) return 0;
      if (prev > index) return Math.min(prev - 1, remainingCount - 1);
      return Math.min(prev, remainingCount - 1);
    });
  };

  const insertTokenIntoFocusedOutput = (token: string) => {
    const idx = Math.min(focusedOutputIndex, draft.outputs.length - 1);
    if (idx < 0) return;
    const current = draft.outputs[idx]?.formula ?? '';
    const spacer = current && !/[\s(+\-*/^,]$/.test(current) ? ' * ' : '';
    updateOutputField(idx, { formula: `${current}${spacer}${token}` });
  };

  const handleDeleteCurrentTemplate = () => {
    if (!draft.editingTemplateId) return;
    if (confirmDeleteId !== draft.editingTemplateId) {
      setConfirmDeleteId(draft.editingTemplateId);
      return;
    }
    const deletingId = draft.editingTemplateId;
    actions.deleteCustomCardTemplate(deletingId);
    setConfirmDeleteId(null);
    const remaining = userTemplates.filter((t) => t.id !== deletingId);
    const fallback = remaining[0] ?? BUILTIN_CARD_TEMPLATES[0];
    setDraft(draftFromTemplate(fallback, remaining[0] ? fallback.id : null));
    setSelectedPresetId(remaining[0] ? null : fallback.id);
    setPreviewState(defaultStateForFormula(fallback.formula));
  };

  return (
    <div
      data-custom-card-studio="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      {/* 顶栏 */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line-soft bg-paper/90 px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-accent-50 text-accent-600">
            <Icon name="puzzle" className="h-4 w-4" />
          </span>
          <h1 className="truncate text-[14.5px] font-semibold tracking-[-0.015em] text-ink-950">
            自定义卡片工坊
          </h1>
          <Chip tone="neutral">声明式配方 · 零 eval</Chip>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setImportError(null);
              setImportOpen(true);
            }}
          >
            <Icon name="upload" className="h-3.5 w-3.5" />
            <span>导入 JSON</span>
          </Button>
          <Button variant="outline" size="xs" onClick={handleNewBlank}>
            <Icon name="plus" className="h-3.5 w-3.5" />
            <span>新建空白</span>
          </Button>
          <IconButton
            size="xs"
            label="管理扩展模块"
            title="前往设置 → 功能扩展"
            onClick={() => actions.openSettingsSection('extensions')}
          >
            <Icon name="settings" className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </header>

      {/* 双栏主体：左栏模板库 + 右栏可视化构建器与实时预览 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左栏：我的模板 & 官方预设 */}
        <aside className="flex w-[272px] shrink-0 flex-col overflow-y-auto border-r border-line-soft bg-paper-deep/55 p-3">
          <div className="mb-1.5 flex items-center justify-between px-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-400">
              我的模板
            </span>
            <span className="font-mono text-[11px] tabular-nums text-ink-400">
              {userTemplates.length}
            </span>
          </div>

          {userTemplates.length === 0 ? (
            <div className="mb-4 rounded-xl border border-dashed border-line bg-surface/60 px-3 py-3 text-[11.5px] leading-relaxed text-ink-400">
              还没有保存自定义模板。可以直接修改右侧配方后点「保存模板」，或导入他人分享的 JSON。
            </div>
          ) : (
            <div className="mb-4 flex flex-col gap-1">
              {userTemplates.map((tpl) => {
                const active = draft.editingTemplateId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className={cn(
                      'group flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors',
                      active
                        ? 'border-accent-200 bg-surface shadow-hairline'
                        : 'border-transparent hover:border-line-soft hover:bg-surface/75',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => selectUserTemplate(tpl)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="text-[15px]">{tpl.icon ?? '🧮'}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12.5px] font-medium text-ink-900">
                          {tpl.title}
                        </p>
                        <p className="font-mono text-[10.5px] text-ink-400">
                          {tpl.formula.inputs.length} 参数 · {tpl.formula.outputs.length} 指标
                        </p>
                      </div>
                    </button>
                    <IconButton
                      size="xs"
                      label={`用「${tpl.title}」新建卡片`}
                      title="直接生成卡片"
                      onClick={() => actions.createCustomCardFromTemplate(tpl)}
                      className="opacity-0 group-hover:opacity-100"
                    >
                      <Icon name="plus" className="h-3.5 w-3.5" />
                    </IconButton>
                  </div>
                );
              })}
            </div>
          )}

          <div className="mb-1.5 flex items-center justify-between px-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-400">
              内置预设模板
            </span>
            <span className="font-mono text-[11px] tabular-nums text-ink-400">
              {BUILTIN_CARD_TEMPLATES.length}
            </span>
          </div>

          <div className="flex flex-col gap-1">
            {BUILTIN_CARD_TEMPLATES.map((tpl) => {
              const active = !draft.editingTemplateId && selectedPresetId === tpl.id;
              return (
                <div
                  key={tpl.id}
                  className={cn(
                    'group flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors',
                    active
                      ? 'border-accent-200 bg-surface shadow-hairline'
                      : 'border-transparent hover:border-line-soft hover:bg-surface/75',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => selectBuiltinTemplate(tpl)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span className="text-[15px]">{tpl.icon ?? '🧮'}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-medium text-ink-900">{tpl.title}</p>
                      {tpl.description ? (
                        <p className="truncate text-[10.5px] text-ink-400">{tpl.description}</p>
                      ) : null}
                    </div>
                  </button>
                  <IconButton
                    size="xs"
                    label={`用预设「${tpl.title}」新建卡片`}
                    title="直接生成卡片"
                    onClick={() => actions.createCustomCardFromTemplate(tpl)}
                    className="opacity-0 group-hover:opacity-100"
                  >
                    <Icon name="plus" className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              );
            })}
          </div>
        </aside>

        {/* 右栏：实时预览 + 参数与公式编辑器 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-3xl space-y-5 pb-8">
            {/* 顶部操作条与校验态 */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-hairline">
              <div className="flex min-w-0 items-center gap-2">
                {validation.valid ? (
                  <>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-jade-500" />
                    <span className="text-[12.5px] font-medium text-ink-700">
                      {draft.editingTemplateId ? '编辑我的模板' : '配方预览中（可保存或直接制卡）'}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" />
                    <span className="truncate text-[12px] font-medium text-rose-600">
                      {validation.errors[0]}
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {draft.editingTemplateId ? (
                  <Button
                    variant={confirmDeleteId === draft.editingTemplateId ? 'danger' : 'ghost'}
                    size="xs"
                    onClick={handleDeleteCurrentTemplate}
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                    <span>{confirmDeleteId === draft.editingTemplateId ? '确认删除' : '删除'}</span>
                  </Button>
                ) : null}
                <Button variant="outline" size="xs" onClick={handleCopyJson} disabled={!validation.valid}>
                  <Icon name="copy" className="h-3.5 w-3.5" />
                  <span>复制 JSON</span>
                </Button>
                <Button variant="outline" size="xs" onClick={handleDownloadJson} disabled={!validation.valid}>
                  <Icon name="download" className="h-3.5 w-3.5" />
                  <span>导出文件</span>
                </Button>
                <Button variant="soft" size="xs" onClick={handleSaveTemplate} disabled={!validation.valid}>
                  <span>{draft.editingTemplateId ? '更新模板' : '保存模板'}</span>
                </Button>
                <Button variant="accent" size="xs" onClick={handleCreateCard} disabled={!validation.valid}>
                  <Icon name="sparkle" className="h-3.5 w-3.5" />
                  <span>生成卡片</span>
                </Button>
              </div>
            </div>

            {/* 1. 实时交互预览 */}
            <section className="rounded-2xl border border-line bg-surface p-4 shadow-hairline">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[16px]">{draft.icon || '🧮'}</span>
                  <h2 className="text-[13.5px] font-semibold text-ink-950">
                    {draft.title.trim() || '未命名测算卡片'}
                  </h2>
                </div>
                <Chip tone="accent">实时可拖动预览</Chip>
              </div>

              <div
                className={cn(
                  'grid gap-2',
                  previewResults.length === 1 ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-3',
                )}
              >
                {previewResults.map((res) => (
                  <div
                    key={res.idx}
                    className={cn(
                      'rounded-xl border px-3 py-2',
                      res.errMsg
                        ? 'border-rose-200 bg-rose-50/60'
                        : res.highlight
                          ? 'border-accent-200 bg-accent-50/70'
                          : 'border-line-soft bg-paper/75',
                    )}
                  >
                    <p className="truncate text-[11px] text-ink-500">{res.label || '未命名指标'}</p>
                    {res.errMsg ? (
                      <p className="mt-0.5 truncate text-[11.5px] font-medium text-rose-600">
                        {res.errMsg}
                      </p>
                    ) : (
                      <p
                        className={cn(
                          'mt-0.5 whitespace-nowrap font-mono text-[19px] font-bold tabular-nums',
                          res.highlight ? 'text-accent-700' : 'text-ink-950',
                        )}
                      >
                        {res.formatted}
                        {res.unit ? (
                          <span className="ml-1 text-[11.5px] font-medium text-ink-500">
                            {res.unit}
                          </span>
                        ) : null}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              <div className="mt-3 space-y-1.5">
                {draft.inputs.map((field, idx) => {
                  const safeMin = Number.isFinite(field.min) ? field.min : 0;
                  const safeMax = Number.isFinite(field.max) && field.max > safeMin ? field.max : safeMin + 100;
                  const safeStep = Number.isFinite(field.step) && field.step > 0 ? field.step : 1;
                  const curVal = previewState[field.key] ?? field.defaultValue;
                  return (
                    <RangeSlider
                      key={`${field.key}-${idx}`}
                      label={`${field.label || field.key}`}
                      value={Math.min(safeMax, Math.max(safeMin, curVal))}
                      min={safeMin}
                      max={safeMax}
                      step={safeStep}
                      onChange={(v) => setPreviewState((prev) => ({ ...prev, [field.key]: v }))}
                      formatValue={(v) => `${v}${field.unit ? ` ${field.unit}` : ''}`}
                    />
                  );
                })}
              </div>
            </section>

            {/* 2. 基础信息 */}
            <section className="rounded-2xl border border-line bg-surface p-4">
              <h3 className="mb-3 text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-400">
                基础信息
              </h3>
              <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
                <div className="space-y-2.5">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-ink-700">模板名称</label>
                    <Input
                      value={draft.title}
                      onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                      placeholder="例如：定投复利测算器"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-ink-700">
                      简要说明（可选）
                    </label>
                    <Input
                      value={draft.description}
                      onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
                      placeholder="一句话说明这张卡片用来算什么"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-ink-700">图标</label>
                  <div className="grid grid-cols-5 gap-1 rounded-xl border border-line-soft bg-paper/60 p-1.5">
                    {CUSTOM_CARD_ICONS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => setDraft((prev) => ({ ...prev, icon: emoji }))}
                        className={cn(
                          'press grid h-8 w-8 place-items-center rounded-lg text-[16px] transition-colors',
                          draft.icon === emoji
                            ? 'bg-accent-50 ring-1 ring-accent-300'
                            : 'hover:bg-black/[0.05]',
                        )}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* 3. 输入参数（滑块变量） */}
            <section className="rounded-2xl border border-line bg-surface p-4">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-400">
                    输入参数（滑块变量）
                  </h3>
                  <p className="mt-0.5 text-[11.5px] text-ink-400">
                    每个参数对应一条可拖动滑块，变量名可直接用于下方输出公式。
                  </p>
                </div>
                <Button variant="outline" size="xs" onClick={addInputField}>
                  <Icon name="plus" className="h-3.5 w-3.5" />
                  <span>添加参数</span>
                </Button>
              </div>

              <div className="space-y-2.5">
                {draft.inputs.map((field, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-line-soft bg-paper/55 p-3"
                  >
                    <div className="grid gap-2 sm:grid-cols-[1.2fr_1fr_0.7fr_auto]">
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-500">显示名称</label>
                        <Input
                          value={field.label}
                          onChange={(e) => updateInputField(idx, { label: e.target.value })}
                          placeholder="例如：月定投额"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-500">变量名（英文）</label>
                        <Input
                          value={field.key}
                          onChange={(e) => updateInputField(idx, { key: e.target.value })}
                          placeholder="monthly"
                          className="font-mono text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-500">单位</label>
                        <Input
                          value={field.unit ?? ''}
                          onChange={(e) => updateInputField(idx, { unit: e.target.value || undefined })}
                          placeholder="元 / %"
                        />
                      </div>
                      <div className="flex items-end">
                        <IconButton
                          size="sm"
                          tone="danger"
                          label="删除该参数"
                          disabled={draft.inputs.length <= 1}
                          onClick={() => removeInputField(idx)}
                        >
                          <Icon name="trash" className="h-3.5 w-3.5" />
                        </IconButton>
                      </div>
                    </div>

                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-500">最小值</label>
                        <Input
                          type="number"
                          value={field.min}
                          onChange={(e) => updateInputField(idx, { min: Number(e.target.value) })}
                          className="font-mono text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-500">最大值</label>
                        <Input
                          type="number"
                          value={field.max}
                          onChange={(e) => updateInputField(idx, { max: Number(e.target.value) })}
                          className="font-mono text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-500">步长</label>
                        <Input
                          type="number"
                          step="any"
                          value={field.step}
                          onChange={(e) => updateInputField(idx, { step: Number(e.target.value) })}
                          className="font-mono text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-500">默认值</label>
                        <Input
                          type="number"
                          step="any"
                          value={field.defaultValue}
                          onChange={(e) => updateInputField(idx, { defaultValue: Number(e.target.value) })}
                          className="font-mono text-[12px]"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* 4. 输出指标（安全公式） */}
            <section className="rounded-2xl border border-line bg-surface p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <div>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-400">
                    输出指标（安全公式）
                  </h3>
                  <p className="mt-0.5 text-[11.5px] text-ink-400">
                    支持 <code className="font-mono">+ - * / ^ ( )</code> 及安全函数{' '}
                    <code className="font-mono">min max round floor ceil abs sqrt pow log clamp</code>
                  </p>
                </div>
                <Button variant="outline" size="xs" onClick={addOutputField}>
                  <Icon name="plus" className="h-3.5 w-3.5" />
                  <span>添加输出</span>
                </Button>
              </div>

              {/* 快捷插入当前变量胶囊 */}
              {draft.inputs.length > 0 ? (
                <div className="mb-3 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-ink-400">点击插入变量：</span>
                  {draft.inputs.map((field, idx) => (
                    <button
                      key={`${field.key}-${idx}`}
                      type="button"
                      onClick={() => insertTokenIntoFocusedOutput(field.key.trim())}
                      className="press rounded-md border border-line bg-paper px-2 py-0.5 font-mono text-[11px] text-accent-700 hover:border-accent-300 hover:bg-accent-50"
                    >
                      {field.key || '?'}
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="space-y-2.5">
                {draft.outputs.map((out, idx) => {
                  const errMsg = validation.outputErrors[idx];
                  return (
                    <div
                      key={idx}
                      className={cn(
                        'rounded-xl border p-3',
                        errMsg ? 'border-rose-200 bg-rose-50/35' : 'border-line-soft bg-paper/55',
                      )}
                    >
                      <div className="grid gap-2 sm:grid-cols-[1.2fr_0.7fr_0.6fr_auto]">
                        <div>
                          <label className="mb-1 block text-[11px] text-ink-500">指标名称</label>
                          <Input
                            value={out.label}
                            onChange={(e) => updateOutputField(idx, { label: e.target.value })}
                            placeholder="例如：期末总资产"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] text-ink-500">单位</label>
                          <Input
                            value={out.unit ?? ''}
                            onChange={(e) => updateOutputField(idx, { unit: e.target.value || undefined })}
                            placeholder="万元 / 天"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] text-ink-500">小数位</label>
                          <Input
                            type="number"
                            min={0}
                            max={4}
                            value={out.decimals ?? 1}
                            onChange={(e) =>
                              updateOutputField(idx, {
                                decimals: Math.max(0, Math.min(4, Number(e.target.value) || 0)),
                              })
                            }
                            className="font-mono text-[12px]"
                          />
                        </div>
                        <div className="flex items-end gap-1">
                          <button
                            type="button"
                            onClick={() => updateOutputField(idx, { highlight: !out.highlight })}
                            title="设为主指标高亮"
                            className={cn(
                              'press h-8 rounded-lg border px-2 text-[11.5px] font-medium transition-colors',
                              out.highlight
                                ? 'border-accent-300 bg-accent-50 text-accent-700'
                                : 'border-line bg-surface text-ink-500 hover:text-ink-800',
                            )}
                          >
                            高亮
                          </button>
                          <IconButton
                            size="sm"
                            tone="danger"
                            label="删除该输出指标"
                            disabled={draft.outputs.length <= 1}
                            onClick={() => removeOutputField(idx)}
                          >
                            <Icon name="trash" className="h-3.5 w-3.5" />
                          </IconButton>
                        </div>
                      </div>

                      <div className="mt-2">
                        <label className="mb-1 block text-[11px] text-ink-500">计算公式</label>
                        <Input
                          value={out.formula}
                          onFocus={() => setFocusedOutputIndex(idx)}
                          onChange={(e) => updateOutputField(idx, { formula: e.target.value })}
                          placeholder="例如：a * b"
                          className="font-mono text-[12.5px]"
                        />
                        {errMsg ? (
                          <p className="mt-1 text-[11.5px] font-medium text-rose-600">{errMsg}</p>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      </div>

      {/* 导入 JSON 模板弹窗 */}
      {importOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="导入自定义卡片模板 JSON"
          className="fixed inset-0 z-[95] flex items-center justify-center p-6"
        >
          <button
            type="button"
            aria-label="关闭导入弹窗"
            onClick={() => setImportOpen(false)}
            className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[2px]"
          />
          <div className="animate-dialog-in relative z-10 w-full max-w-lg rounded-2xl border border-line bg-surface p-5 shadow-dialog">
            <div className="flex items-center justify-between">
              <h2 className="text-[14.5px] font-semibold text-ink-950">导入卡片模板 JSON</h2>
              <IconButton size="xs" label="关闭" onClick={() => setImportOpen(false)}>
                <Icon name="close" className="h-4 w-4" />
              </IconButton>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
              粘贴他人分享的 <code className="font-mono">lumir.card-template.v1</code> JSON，或直接选择本地{' '}
              <code className="font-mono">.json</code> 文件。导入前会自动校验公式安全性（零 eval）。
            </p>

            <div className="mt-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  handleUploadFile(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
              <Button variant="outline" size="xs" onClick={() => fileInputRef.current?.click()}>
                <Icon name="file" className="h-3.5 w-3.5" />
                <span>选择 .json 文件</span>
              </Button>
            </div>

            <textarea
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setImportError(null);
              }}
              rows={9}
              placeholder={'{\n  "format": "lumir.card-template.v1",\n  "template": { ... }\n}'}
              className="mt-3 w-full rounded-xl border border-line bg-paper p-3 font-mono text-[12px] text-ink-900 outline-none focus:border-accent-400 focus:ring-2 focus:ring-accent-500/20"
            />

            {importError ? (
              <p className="mt-2 text-[12px] font-medium text-rose-600">{importError}</p>
            ) : null}

            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setImportOpen(false)}>
                取消
              </Button>
              <Button variant="accent" size="sm" onClick={handleConfirmImport}>
                导入并保存
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
