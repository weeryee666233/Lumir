/**
 * 移动版「自定义卡片工坊」（CustomCardStudioView）。
 *
 * 移动端重构要点：
 * - 全屏二级页：隐藏底部导航，支持左缘右滑返回（`useEdgeSwipeBack`）与 Android 物理返回键；
 * - 顶部 Segmented 切换「配方编辑 / 实时预览」单栏流式布局（取代桌面左右双栏）；
 * - 配方编辑：横向模板条（新建 / 我的模板 / 官方预设）、参数滑块配置、安全公式编辑（带变量/函数快捷插入胶囊）与即时校验；
 * - 实时预览：可拖动 `RangeSlider` + `evaluateFormula` 实时输出卡片；
 * - 底部固定操作栏（保存模板 / 生成交互卡，热区 ≥ 44px，适配 `pb-safe`）。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { Input, RangeSlider, Segmented, cn, type SegmentedOption } from '@/components/ui';
import {
  BUILTIN_CARD_TEMPLATES,
  CUSTOM_CARD_ICONS,
  createBlankTemplateDraft,
  defaultStateForFormula,
  parseCardTemplateJson,
  serializeCardTemplate,
  validateCustomCardTemplate,
} from '@lumir/core/extensions/custom-cards/customCardTemplates';
import type {
  CustomCardTemplate,
  FormulaInputField,
  FormulaOutputField,
} from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import { newId } from '@lumir/core/lib/id';
import { evaluateFormula } from '@lumir/core/lib/safeFormula';

interface StudioDraft {
  editingTemplateId: string | null;
  title: string;
  description: string;
  icon: string;
  inputs: FormulaInputField[];
  outputs: FormulaOutputField[];
}

type StudioTab = 'edit' | 'preview';

const SAFE_HELPERS = ['round(', 'max(', 'min(', 'clamp(', 'pow(', 'sqrt(', 'abs('] as const;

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
  const { t } = useI18n();
  const open = state.ui.customStudioOpen;
  const userTemplates = state.db.prefs.customCardTemplates ?? [];

  const [activeTab, setActiveTab] = useState<StudioTab>('edit');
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

  useEdgeSwipeBack({ enabled: open && !importOpen, onBack: actions.closeCustomStudio });

  // 当输入参数增删或范围变化时，同步修剪 previewState
  // 当输入参数增删或范围变化时，同步修剪 previewState（防御编辑中清空数值产生的 NaN）
  useEffect(() => {
    setPreviewState((prev) => {
      const next: Record<string, number> = {};
      for (const field of draft.inputs) {
        const safeMin = Number.isFinite(field.min) ? field.min : 0;
        const safeMax = Number.isFinite(field.max) && field.max > safeMin ? field.max : safeMin + 100;
        const current = prev[field.key];
        const fallback = Number.isFinite(field.defaultValue) ? field.defaultValue : safeMin;
        const base = typeof current === 'number' && Number.isFinite(current) ? current : fallback;
        next[field.key] = Math.min(safeMax, Math.max(safeMin, base));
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
        errMsg = err instanceof Error ? err.message : t('公式错误', 'Formula error');
      }
      const decimals = typeof out.decimals === 'number' ? Math.max(0, Math.min(4, out.decimals)) : 1;
      const formatted = errMsg
        ? '—'
        : Number.isInteger(value) && decimals === 0
          ? String(value)
          : value.toFixed(decimals);
      return { ...out, idx, formatted, errMsg };
    });
  }, [draft.outputs, previewState, t]);

  if (!open) return null;

  const tabs: Array<SegmentedOption<StudioTab>> = [
    { value: 'edit', label: t('配方编辑', 'Recipe') },
    { value: 'preview', label: t('实时预览', 'Preview') },
  ];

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
      actions.reportError(validation.errors[0] ?? t('请先修复配方错误', 'Please fix validation errors'));
      return;
    }
    const now = Date.now();
    const existing = draft.editingTemplateId
      ? userTemplates.find((tpl) => tpl.id === draft.editingTemplateId)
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
      actions.reportError(validation.errors[0] ?? t('请先修复配方错误', 'Please fix validation errors'));
      return;
    }
    actions.createCustomCardFromTemplate({
      title: draft.title.trim(),
      formula: formulaConfig,
    });
  };

  const handleCopyJson = async () => {
    if (!validation.valid) {
      actions.reportError(validation.errors[0] ?? t('请先修复配方错误后再导出', 'Fix errors before export'));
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
      actions.showToast(t('已复制模板 JSON 到剪贴板', 'Copied template JSON'));
    } catch {
      actions.reportError(t('复制失败，请尝试导出文件', 'Copy failed, try downloading JSON'));
    }
  };

  const handleDownloadJson = () => {
    if (!validation.valid) {
      actions.reportError(validation.errors[0] ?? t('请先修复配方错误后再导出', 'Fix errors before export'));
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
    actions.showToast(t(`已导出「${safeName}.lumir-card.json」`, `Exported "${safeName}.lumir-card.json"`));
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
          { key, label: `${t('参数', 'Param')} ${prev.inputs.length + 1}`, min: 0, max: 100, step: 1, defaultValue: 10 },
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
    setDraft((prev) => ({
      ...prev,
      outputs: [
        ...prev.outputs,
        {
          label: `${t('结果', 'Result')} ${prev.outputs.length + 1}`,
          formula: prev.inputs[0]?.key || '0',
          decimals: 1,
        },
      ],
    }));
  };

  const removeOutputField = (index: number) => {
    setDraft((prev) => ({
      ...prev,
      outputs: prev.outputs.filter((_, idx) => idx !== index),
    }));
  };

  const insertTokenToFocusedOutput = (token: string) => {
    const idx = Math.min(focusedOutputIndex, Math.max(0, draft.outputs.length - 1));
    const current = draft.outputs[idx];
    if (!current) return;
    updateOutputField(idx, { formula: `${current.formula}${token}` });
  };

  return (
    <div
      className="absolute inset-0 z-[67] flex animate-page-in flex-col bg-paper"
      data-custom-studio="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('自定义卡片工坊', 'Custom Card Studio')}
    >
      {/* 顶栏 */}
      <header className="relative z-10 shrink-0 border-b border-line-soft/80 bg-paper/92 backdrop-blur-xl">
        <div className="flex min-h-[48px] items-center gap-1 px-2 pb-1.5 pt-safe">
          <button
            type="button"
            onClick={actions.closeCustomStudio}
            aria-label={t('返回', 'Back')}
            className="press -ml-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-600 hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-title font-semibold tracking-tight text-ink-900">
            {t('自定义卡片工坊', 'Custom Card Studio')}
          </h1>
          <button
            type="button"
            onClick={() => {
              setImportError(null);
              setImportOpen(true);
            }}
            className="press mr-1 inline-flex h-9 shrink-0 items-center gap-1 rounded-xl border border-line bg-surface px-2.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
          >
            <Icon name="upload" className="h-3.5 w-3.5" />
            <span>{t('导入', 'Import')}</span>
          </button>
        </div>

        {/* 顶部 Segmented：单栏切换「配方编辑 / 实时预览」 */}
        <div className="px-4 pb-2.5">
          <Segmented
            options={tabs}
            value={activeTab}
            onChange={setActiveTab}
            ariaLabel={t('工坊视图切换', 'Studio view switch')}
            className="w-full [&>button]:min-h-9 [&>button]:flex-1"
          />
        </div>
      </header>

      {/* 主体单栏滚动区 */}
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="mx-auto max-w-2xl space-y-4 pb-24">
          {activeTab === 'edit' ? (
            <>
              {/* 模板横向条 */}
              <section>
                <p className="mb-1.5 px-1 text-micro font-semibold uppercase tracking-wider text-ink-400">
                  {t('模板库', 'Templates')}
                </p>
                <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
                  <button
                    type="button"
                    onClick={handleNewBlank}
                    className="press inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-dashed border-line-strong bg-surface px-3 text-caption font-medium text-ink-600 hover:border-accent-300 hover:text-accent-700"
                  >
                    <Icon name="plus" className="h-3.5 w-3.5" />
                    <span>{t('新建空白', 'Blank')}</span>
                  </button>
                  {userTemplates.map((tpl) => {
                    const active = draft.editingTemplateId === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => selectUserTemplate(tpl)}
                        className={cn(
                          'press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-caption font-medium transition-colors',
                          active
                            ? 'border-accent-300 bg-accent-50 text-accent-700'
                            : 'border-line bg-surface text-ink-700',
                        )}
                      >
                        <span>{tpl.icon ?? '🧮'}</span>
                        <span className="max-w-[8rem] truncate">{tpl.title}</span>
                      </button>
                    );
                  })}
                  {BUILTIN_CARD_TEMPLATES.map((tpl) => {
                    const active = !draft.editingTemplateId && selectedPresetId === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => selectBuiltinTemplate(tpl)}
                        className={cn(
                          'press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-caption font-medium transition-colors',
                          active
                            ? 'border-ink-900 bg-ink-900 text-white'
                            : 'border-line-soft bg-paper-deep text-ink-600',
                        )}
                      >
                        <span>{tpl.icon ?? '🧮'}</span>
                        <span className="max-w-[8rem] truncate">{tpl.title}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* 基础信息 */}
              <section className="space-y-3 rounded-2xl border border-line bg-surface p-3.5 shadow-hairline">
                <div className="flex items-center justify-between">
                  <p className="text-body font-semibold text-ink-900">{t('基础信息', 'Details')}</p>
                  {draft.editingTemplateId ? (
                    <button
                      type="button"
                      onClick={() => {
                        const editingId = draft.editingTemplateId;
                        if (!editingId) return;
                        if (confirmDeleteId === editingId) {
                          actions.deleteCustomCardTemplate(editingId);
                          setConfirmDeleteId(null);
                          handleNewBlank();
                        } else {
                          setConfirmDeleteId(editingId);
                          window.setTimeout(() => setConfirmDeleteId(null), 3000);
                        }
                      }}
                      className={cn(
                        'press inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-micro font-medium',
                        confirmDeleteId === draft.editingTemplateId
                          ? 'bg-rose-600 text-white'
                          : 'text-ink-400 hover:bg-rose-50 hover:text-rose-600',
                      )}
                    >
                      <Icon name="trash" className="h-3.5 w-3.5" />
                      {confirmDeleteId === draft.editingTemplateId ? t('再点删除', 'Confirm') : t('删除模板', 'Delete')}
                    </button>
                  ) : null}
                </div>

                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {CUSTOM_CARD_ICONS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => setDraft((prev) => ({ ...prev, icon: emoji }))}
                      className={cn(
                        'press grid h-9 w-9 shrink-0 place-items-center rounded-xl border text-[18px] transition-colors',
                        draft.icon === emoji
                          ? 'border-accent-400 bg-accent-50'
                          : 'border-line-soft bg-paper',
                      )}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>

                <label className="block">
                  <span className="mb-1 block text-micro text-ink-500">{t('卡片标题', 'Title')}</span>
                  <Input
                    value={draft.title}
                    onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                    placeholder={t('例如：显存预算测算', 'e.g. Budget Calculator')}
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-micro text-ink-500">{t('简介（可选）', 'Description (optional)')}</span>
                  <Input
                    value={draft.description}
                    onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
                    placeholder={t('简单说明用途', 'Short note about this card')}
                  />
                </label>
              </section>

              {/* 输入参数 */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <p className="text-micro font-semibold uppercase tracking-wider text-ink-400">
                    {t('输入参数（滑块）', 'Input Sliders')} ({draft.inputs.length})
                  </p>
                  <button
                    type="button"
                    onClick={addInputField}
                    className="press inline-flex h-9 items-center gap-1 rounded-xl bg-black/[0.05] px-3 text-caption font-medium text-ink-700 hover:bg-black/[0.08]"
                  >
                    <Icon name="plus" className="h-3.5 w-3.5" />
                    {t('加参数', 'Add')}
                  </button>
                </div>

                {draft.inputs.map((field, idx) => (
                  <div
                    key={`in-${idx}`}
                    className="space-y-2.5 rounded-2xl border border-line bg-surface p-3.5 shadow-hairline"
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        value={field.key}
                        onChange={(e) => updateInputField(idx, { key: e.target.value })}
                        placeholder="x1"
                        aria-label={t('变量名', 'Key')}
                        className="w-24 font-mono text-caption"
                      />
                      <Input
                        value={field.label}
                        onChange={(e) => updateInputField(idx, { label: e.target.value })}
                        placeholder={t('显示名', 'Label')}
                        className="min-w-0 flex-1 text-caption"
                      />
                      <Input
                        value={field.unit ?? ''}
                        onChange={(e) => updateInputField(idx, { unit: e.target.value })}
                        placeholder={t('单位', 'Unit')}
                        className="w-16 text-caption"
                      />
                      <button
                        type="button"
                        onClick={() => removeInputField(idx)}
                        disabled={draft.inputs.length <= 1}
                        aria-label={t('删除参数', 'Remove input')}
                        className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                      >
                        <Icon name="trash" className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <label className="block">
                        <span className="mb-0.5 block text-[10.5px] text-ink-400">{t('最小值', 'Min')}</span>
                        <Input
                          type="number"
                          value={Number.isFinite(field.min) ? field.min : ''}
                          onChange={(e) =>
                            updateInputField(idx, {
                              min: e.target.value.trim() === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          className="h-9 font-mono text-caption"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-0.5 block text-[10.5px] text-ink-400">{t('最大值', 'Max')}</span>
                        <Input
                          type="number"
                          value={Number.isFinite(field.max) ? field.max : ''}
                          onChange={(e) =>
                            updateInputField(idx, {
                              max: e.target.value.trim() === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          className="h-9 font-mono text-caption"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-0.5 block text-[10.5px] text-ink-400">{t('步长', 'Step')}</span>
                        <Input
                          type="number"
                          step="any"
                          value={Number.isFinite(field.step) ? field.step : ''}
                          onChange={(e) =>
                            updateInputField(idx, {
                              step: e.target.value.trim() === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          className="h-9 font-mono text-caption"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-0.5 block text-[10.5px] text-ink-400">{t('默认值', 'Default')}</span>
                        <Input
                          type="number"
                          step="any"
                          value={Number.isFinite(field.defaultValue) ? field.defaultValue : ''}
                          onChange={(e) =>
                            updateInputField(idx, {
                              defaultValue: e.target.value.trim() === '' ? Number.NaN : Number(e.target.value),
                            })
                          }
                          className="h-9 font-mono text-caption"
                        />
                      </label>
                    </div>
                    {validation.inputErrors[idx] ? (
                      <p className="text-micro font-medium text-rose-600">{validation.inputErrors[idx]}</p>
                    ) : null}
                  </div>
                ))}
              </section>

              {/* 输出公式 */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <p className="text-micro font-semibold uppercase tracking-wider text-ink-400">
                    {t('输出公式（安全计算）', 'Output Formulas')} ({draft.outputs.length})
                  </p>
                  <button
                    type="button"
                    onClick={addOutputField}
                    className="press inline-flex h-9 items-center gap-1 rounded-xl bg-black/[0.05] px-3 text-caption font-medium text-ink-700 hover:bg-black/[0.08]"
                  >
                    <Icon name="plus" className="h-3.5 w-3.5" />
                    {t('加公式', 'Add')}
                  </button>
                </div>

                {/* 变量与函数快捷插入栏 */}
                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {draft.inputs
                    .filter((f) => f.key.trim())
                    .map((f) => (
                      <button
                        key={`tok-${f.key}`}
                        type="button"
                        onClick={() => insertTokenToFocusedOutput(f.key.trim())}
                        className="press inline-flex h-8 shrink-0 items-center rounded-lg border border-accent-200 bg-accent-50 px-2.5 font-mono text-micro font-medium text-accent-700"
                      >
                        {f.key.trim()}
                      </button>
                    ))}
                  {SAFE_HELPERS.map((fn) => (
                    <button
                      key={fn}
                      type="button"
                      onClick={() => insertTokenToFocusedOutput(fn)}
                      className="press inline-flex h-8 shrink-0 items-center rounded-lg border border-line bg-paper-deep px-2.5 font-mono text-micro text-ink-600"
                    >
                      {fn}
                    </button>
                  ))}
                </div>

                {draft.outputs.map((out, idx) => {
                  const err = validation.outputErrors[idx];
                  return (
                    <div
                      key={`out-${idx}`}
                      className={cn(
                        'space-y-2 rounded-2xl border bg-surface p-3.5 shadow-hairline',
                        focusedOutputIndex === idx ? 'border-accent-300' : 'border-line',
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <Input
                          value={out.label}
                          onFocus={() => setFocusedOutputIndex(idx)}
                          onChange={(e) => updateOutputField(idx, { label: e.target.value })}
                          placeholder={t('输出名称', 'Output label')}
                          className="min-w-0 flex-1 text-caption"
                        />
                        <Input
                          value={out.unit ?? ''}
                          onChange={(e) => updateOutputField(idx, { unit: e.target.value })}
                          placeholder={t('单位', 'Unit')}
                          className="w-16 text-caption"
                        />
                        <Input
                          type="number"
                          min={0}
                          max={4}
                          value={Number.isFinite(out.decimals) ? out.decimals : ''}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            updateOutputField(idx, {
                              decimals: raw === '' ? 0 : Math.max(0, Math.min(4, Math.floor(Number(raw) || 0))),
                            });
                          }}
                          aria-label={t('小数位', 'Decimals')}
                          className="w-14 font-mono text-caption"
                        />
                        <button
                          type="button"
                          onClick={() => removeOutputField(idx)}
                          disabled={draft.outputs.length <= 1}
                          aria-label={t('删除公式', 'Remove output')}
                          className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                        >
                          <Icon name="trash" className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10.5px] text-ink-400">
                          <span>{t('计算公式', 'Formula')}</span>
                          <span className="font-mono tabular-nums">{out.formula.length}/240</span>
                        </div>
                        <textarea
                          rows={2}
                          value={out.formula}
                          onFocus={() => setFocusedOutputIndex(idx)}
                          onChange={(e) => updateOutputField(idx, { formula: e.target.value })}
                          placeholder="e.g. round(a * b, 2)"
                          spellCheck={false}
                          className="min-h-[42px] max-h-[160px] w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 font-mono text-caption leading-relaxed text-ink-800 placeholder:text-ink-400 focus:border-accent-400 focus:outline-none focus:ring-[3px] focus:ring-accent-500/12 [overflow-wrap:anywhere]"
                        />
                      </div>
                      {err ? <p className="text-micro text-rose-600">{err}</p> : null}
                    </div>
                  );
                })}
              </section>

              {/* JSON 分享与导入导出 */}
              <section className="rounded-2xl border border-line bg-surface p-3.5 shadow-hairline">
                <p className="mb-2.5 text-micro font-semibold uppercase tracking-wider text-ink-400">
                  {t('分享与备份 (JSON)', 'Share & Backup (JSON)')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyJson()}
                    className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-line bg-paper px-3 text-caption font-medium text-ink-700 hover:bg-paper-deep"
                  >
                    <Icon name="copy" className="h-4 w-4" />
                    {t('复制 JSON', 'Copy JSON')}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-line bg-paper px-3 text-caption font-medium text-ink-700 hover:bg-paper-deep"
                  >
                    <Icon name="download" className="h-4 w-4" />
                    {t('导出文件', 'Download JSON')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImportError(null);
                      setImportOpen(true);
                    }}
                    className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-line bg-paper px-3 text-caption font-medium text-ink-700 hover:bg-paper-deep"
                  >
                    <Icon name="upload" className="h-4 w-4" />
                    {t('导入模板', 'Import JSON')}
                  </button>
                </div>
              </section>
            </>
          ) : (
            /* 实时预览页 */
            <section className="space-y-4">
              {!validation.valid ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-caption text-rose-700">
                  {validation.errors[0]}
                </div>
              ) : null}

              <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
                <div className="mb-3 flex items-center gap-2.5">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-paper-deep text-[20px]">
                    {draft.icon || '🧮'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-headline font-semibold text-ink-950">
                      {draft.title.trim() || t('未命名卡片', 'Untitled card')}
                    </h2>
                    {draft.description.trim() ? (
                      <p className="truncate text-micro text-ink-400">{draft.description.trim()}</p>
                    ) : null}
                  </div>
                </div>

                <div className="space-y-3 border-t border-line-soft pt-3">
                  {draft.inputs.map((field) => {
                    const value = previewState[field.key] ?? field.defaultValue;
                    return (
                      <RangeSlider
                        key={field.key}
                        label={field.label || field.key}
                        value={value}
                        min={field.min}
                        max={field.max}
                        step={field.step > 0 ? field.step : 1}
                        formatValue={(v) => `${v}${field.unit ? ` ${field.unit}` : ''}`}
                        onChange={(v) =>
                          setPreviewState((prev) => ({
                            ...prev,
                            [field.key]: v,
                          }))
                        }
                      />
                    );
                  })}
                </div>

                <div className="mt-4 grid grid-cols-1 gap-2.5 border-t border-line-soft pt-3 sm:grid-cols-2">
                  {previewResults.map((res) => (
                    <div
                      key={`res-${res.idx}`}
                      className="rounded-xl border border-line-soft bg-paper px-3.5 py-2.5"
                    >
                      <p className="truncate text-micro text-ink-500">{res.label || `#${res.idx + 1}`}</p>
                      <p
                        className={cn(
                          'mt-1 font-mono text-[22px] font-semibold leading-tight tabular-nums',
                          res.errMsg ? 'text-rose-600' : 'text-accent-600',
                        )}
                      >
                        {res.formatted}
                        {!res.errMsg && res.unit ? (
                          <span className="ml-1 text-caption font-normal text-ink-400">{res.unit}</span>
                        ) : null}
                      </p>
                      {res.errMsg ? <p className="mt-0.5 text-micro text-rose-600">{res.errMsg}</p> : null}
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}
        </div>
      </div>

      {/* 底部固定操作栏 */}
      <footer className="relative z-10 shrink-0 border-t border-line-soft bg-paper/95 px-4 pb-safe pt-2.5 backdrop-blur-xl">
        <div className="mx-auto flex max-w-2xl items-center gap-2.5 pb-1">
          <button
            type="button"
            onClick={handleSaveTemplate}
            className="press inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-line-strong bg-surface px-3 text-body font-medium text-ink-800 hover:bg-paper-deep"
          >
            <Icon name="check" className="h-4 w-4" />
            <span>{draft.editingTemplateId ? t('更新模板', 'Update') : t('保存模板', 'Save')}</span>
          </button>
          <button
            type="button"
            onClick={handleCreateCard}
            className="press inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink-900 px-3 text-body font-semibold text-white hover:bg-ink-800"
          >
            <Icon name="plus" className="h-4 w-4" />
            <span>{t('生成交互卡', 'Create Card')}</span>
          </button>
        </div>
      </footer>

      {/* 导入 JSON Bottom Sheet */}
      <Sheet
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={t('导入卡片模板 (JSON)', 'Import Template (JSON)')}
        size="md"
        zIndexClass="z-[85]"
      >
        <div className="space-y-3 px-4 pb-6 pt-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => handleUploadFile(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="press flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong bg-paper text-caption font-medium text-ink-700 hover:bg-paper-deep"
          >
            <Icon name="upload" className="h-4 w-4" />
            {t('选择 .json 模板文件', 'Choose .json file')}
          </button>
          <textarea
            rows={7}
            value={importText}
            onChange={(e) => {
              setImportText(e.target.value);
              setImportError(null);
            }}
            placeholder={t('或在此粘贴 lumir.card-template.v1 JSON 内容…', 'Or paste lumir.card-template.v1 JSON here…')}
            className="w-full rounded-xl border border-line bg-paper p-3 font-mono text-caption text-ink-800 outline-none placeholder:text-ink-400 focus:border-accent-400"
          />
          {importError ? <p className="text-micro text-rose-600">{importError}</p> : null}
          <button
            type="button"
            onClick={handleConfirmImport}
            disabled={!importText.trim()}
            className="press inline-flex h-11 w-full items-center justify-center rounded-xl bg-ink-900 text-body font-semibold text-white disabled:opacity-40"
          >
            {t('校验并导入', 'Validate & Import')}
          </button>
        </div>
      </Sheet>
    </div>
  );
}
