/**
 * 移动端解耦式主题管理器：
 * - 触发器：带 3 色预览圆点与材质徽章的下拉选择栏 + 快捷「自定义」按钮；
 * - 主题选择弹层（Bottom Sheet）：搜索 + 经典 / 液态玻璃 / VS Code / 自定义分组；
 * - 自定义主题工坊弹层：实时迷你预览、核心色板取色、实色/液态玻璃切换、克隆预设、导入/导出 Lumir 与 VS Code 主题 JSON。
 */

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { Button, Input, Segmented, cn, type SegmentedOption } from '@/components/ui';
import { useI18n } from '@/i18n';
import {
  BUILTIN_THEMES,
  cloneThemeAsCustomDraft,
  compilePaletteToCssVars,
  createCustomThemeId,
  exportThemeAsJson,
  listThemeOptions,
  normalizeHexColor,
  parseImportedThemeJson,
  type ThemeOptionItem,
} from '@lumir/core/domain/themes';
import type {
  BuiltinThemeId,
  CustomThemeDefinition,
  ThemeCategory,
  ThemeColorScheme,
  ThemeMode,
  ThemePaletteSeed,
  ThemeSurfaceStyle,
} from '@lumir/core/domain/types';

function ThemeSwatches({
  swatches,
  glass = false,
}: {
  swatches: [string, string, string];
  glass?: boolean;
}) {
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1" aria-hidden="true">
      {swatches.map((hex, i) => (
        <span
          key={i}
          style={{ backgroundColor: hex }}
          className={cn(
            'inline-block h-4 w-4 rounded-full border border-black/15 shadow-xs',
            glass && i === 0 && 'ring-1 ring-white/70',
          )}
        />
      ))}
    </span>
  );
}

function ThemeLivePreview({
  name,
  colorScheme,
  surfaceStyle,
  palette,
}: {
  name: string;
  colorScheme: ThemeColorScheme;
  surfaceStyle: ThemeSurfaceStyle;
  palette: ThemePaletteSeed;
}) {
  const vars = useMemo(
    () => compilePaletteToCssVars(palette, colorScheme, surfaceStyle),
    [palette, colorScheme, surfaceStyle],
  );
  const isGlass = surfaceStyle === 'glass';
  const style = vars as CSSProperties;

  return (
    <div
      style={{
        ...style,
        background: isGlass ? vars['--lumir-glass-backdrop'] : vars['--color-shell'],
        color: vars['--color-ink-900'],
      }}
      className="overflow-hidden rounded-2xl border border-line p-2.5 shadow-card"
    >
      <div
        style={{
          background: vars['--color-paper'],
          borderColor: vars['--color-line'],
          backdropFilter: isGlass ? 'blur(18px) saturate(185%)' : undefined,
          boxShadow: isGlass ? vars['--lumir-glass-rim'] : undefined,
        }}
        className="flex flex-col gap-2 rounded-xl border p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[13px] font-semibold" style={{ color: vars['--color-ink-950'] }}>
            {name || '未命名主题'}
          </span>
          <span
            style={{
              background: vars['--lumir-primary-btn-bg'],
              color: vars['--lumir-primary-btn-fg'],
            }}
            className="shrink-0 rounded-lg px-2 py-0.5 text-[10.5px] font-medium"
          >
            随手记
          </span>
        </div>

        <div
          style={{
            background: vars['--color-surface'],
            borderColor: vars['--color-line-soft'],
            backdropFilter: isGlass ? 'blur(14px)' : undefined,
          }}
          className="rounded-lg border p-2.5"
        >
          <p className="text-[12px] font-medium" style={{ color: vars['--color-ink-900'] }}>
            卡片实时预览
          </p>
          <p className="mt-0.5 text-[11px] leading-snug" style={{ color: vars['--color-ink-500'] }}>
            纸面、浮层、强调色与代码块跨端同步。
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span
              style={{ background: vars['--color-accent-50'], color: vars['--color-accent-700'] }}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium"
            >
              #标签
            </span>
            <span
              style={{ background: vars['--color-jade-50'], color: vars['--color-jade-700'] }}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium"
            >
              已同步
            </span>
            <span
              style={{ background: vars['--lumir-code-bg'], color: vars['--lumir-code-fg'] }}
              className="ml-auto rounded px-1.5 py-0.5 font-mono text-[10px]"
            >
              code()
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => {
    setText(value);
  }, [value]);
  const pickerVal = normalizeHexColor(value, '#0284c7');

  return (
    <label className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-line bg-paper/65 px-3 py-1.5">
      <span className="truncate text-[13px] text-ink-800">{label}</span>
      <span className="flex shrink-0 items-center gap-2">
        <input
          type="color"
          value={pickerVal}
          onChange={(e) => {
            const next = e.target.value.toLowerCase();
            setText(next);
            onChange(next);
          }}
          aria-label={label}
          className="h-7 w-7 cursor-pointer rounded-md border border-line bg-transparent p-0"
        />
        <input
          type="text"
          value={text}
          onChange={(e) => {
            const v = e.target.value;
            setText(v);
            if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim())) {
              onChange(normalizeHexColor(v));
            }
          }}
          onBlur={() => {
            const norm = normalizeHexColor(text, pickerVal);
            setText(norm);
            onChange(norm);
          }}
          className="w-[78px] rounded-lg border border-line bg-surface px-2 py-1 font-mono text-[12px] text-ink-800 focus:border-accent-500 focus:outline-none"
        />
      </span>
    </label>
  );
}

interface CustomThemeStudioSheetProps {
  open: boolean;
  initialEditTheme: CustomThemeDefinition | null;
  initialTab: 'editor' | 'import';
  onClose: () => void;
}

function CustomThemeStudioSheet({
  open,
  initialEditTheme,
  initialTab,
  onClose,
}: CustomThemeStudioSheetProps) {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const customThemes = state.db.prefs.customThemes ?? [];

  const [tab, setTab] = useState<'editor' | 'import'>(initialTab);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [colorScheme, setColorScheme] = useState<ThemeColorScheme>('dark');
  const [surfaceStyle, setSurfaceStyle] = useState<ThemeSurfaceStyle>('solid');
  const [palette, setPalette] = useState<ThemePaletteSeed>({
    shell: '#232a2e',
    paper: '#2d353b',
    surface: '#343f44',
    ink: '#d3c6aa',
    accent: '#a7c080',
    border: '#475258',
    jade: '#83c092',
    amber: '#dbbc7f',
    rose: '#e67e80',
  });
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadFromDraft = (draft: CustomThemeDefinition, keepId: boolean) => {
    setEditingId(keepId ? draft.id : null);
    setName(draft.name);
    setDescription(draft.description ?? '');
    setColorScheme(draft.colorScheme);
    setSurfaceStyle(draft.surfaceStyle);
    setPalette({ ...draft.palette });
  };

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setImportError(null);
    setImportNotice(null);
    setImportText('');
    setCopyFeedback(false);
    if (initialEditTheme) {
      loadFromDraft(initialEditTheme, true);
    } else {
      const base = cloneThemeAsCustomDraft(
        state.db.prefs.themeMode ?? 'everforest-dark',
        customThemes,
        lang === 'en' ? 'Custom' : '自定义',
      );
      loadFromDraft(base, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialEditTheme, initialTab]);

  const updatePaletteField = (key: keyof ThemePaletteSeed, value: string) => {
    setPalette((prev) => ({ ...prev, [key]: value }));
  };

  const handleClonePreset = (presetId: BuiltinThemeId) => {
    const draft = cloneThemeAsCustomDraft(
      presetId,
      customThemes,
      lang === 'en' ? 'Custom' : '自定义',
    );
    setName(editingId ? name : draft.name);
    setDescription(draft.description ?? '');
    setColorScheme(draft.colorScheme);
    setSurfaceStyle(draft.surfaceStyle);
    setPalette({ ...draft.palette });
  };

  const buildCurrentTheme = (): CustomThemeDefinition => {
    const now = Date.now();
    const existing = editingId ? customThemes.find((x) => x.id === editingId) : undefined;
    return {
      id: existing?.id ?? createCustomThemeId(),
      name: name.trim() || t('我的自定义主题', 'My Custom Theme'),
      description: description.trim() || undefined,
      colorScheme,
      surfaceStyle,
      palette: {
        shell: normalizeHexColor(palette.shell, colorScheme === 'dark' ? '#0a0d12' : '#f3f2ef'),
        paper: normalizeHexColor(palette.paper, colorScheme === 'dark' ? '#12151a' : '#fbfaf8'),
        surface: normalizeHexColor(palette.surface, colorScheme === 'dark' ? '#1c2129' : '#ffffff'),
        ink: normalizeHexColor(palette.ink, colorScheme === 'dark' ? '#e6ebf2' : '#1f2328'),
        accent: normalizeHexColor(palette.accent, colorScheme === 'dark' ? '#38bdf8' : '#0284c7'),
        ...(palette.border ? { border: normalizeHexColor(palette.border) } : {}),
        ...(palette.jade ? { jade: normalizeHexColor(palette.jade) } : {}),
        ...(palette.amber ? { amber: normalizeHexColor(palette.amber) } : {}),
        ...(palette.rose ? { rose: normalizeHexColor(palette.rose) } : {}),
        ...(palette.glassBackdrop ? { glassBackdrop: palette.glassBackdrop } : {}),
        ...(palette.customCssVars ? { customCssVars: palette.customCssVars } : {}),
      },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  };

  const handleSave = () => {
    actions.saveCustomTheme(buildCurrentTheme(), { activate: true });
    onClose();
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(exportThemeAsJson(buildCurrentTheme()));
      setCopyFeedback(true);
      window.setTimeout(() => setCopyFeedback(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleParseImport = (saveImmediately: boolean) => {
    setImportError(null);
    setImportNotice(null);
    const res = parseImportedThemeJson(importText);
    if (!res.ok) {
      setImportError(res.error);
      return;
    }
    if (saveImmediately) {
      actions.saveCustomTheme(res.theme, { activate: true });
      onClose();
      return;
    }
    loadFromDraft(res.theme, false);
    setImportNotice(
      res.sourceFormat === 'vscode'
        ? t(`已解析 VS Code 主题「${res.theme.name}」`, `Parsed VS Code theme "${res.theme.name}"`)
        : t(`已解析 Lumir 主题「${res.theme.name}」`, `Parsed Lumir theme "${res.theme.name}"`),
    );
    setTab('editor');
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportText(reader.result);
        setImportError(null);
      }
    };
    reader.readAsText(file);
  };

  const studioTabs: Array<SegmentedOption<'editor' | 'import'>> = [
    { value: 'editor', label: t('可视化配色', 'Visual') },
    { value: 'import', label: t('导入 JSON / VS Code', 'Import JSON') },
  ];

  const schemeOptions: Array<SegmentedOption<ThemeColorScheme>> = [
    { value: 'light', label: t('浅色', 'Light') },
    { value: 'dark', label: t('深色', 'Dark') },
  ];

  const surfaceOptions: Array<SegmentedOption<ThemeSurfaceStyle>> = [
    { value: 'solid', label: t('实色纸面', 'Solid') },
    { value: 'glass', label: t('液态玻璃', 'Liquid Glass') },
  ];

  return (
    <Sheet
      open={open}
      onClose={onClose}
      zIndexClass="z-[95]"
      maxHeight="90%"
      title={
        editingId
          ? t('编辑自定义主题', 'Edit Custom Theme')
          : t('自定义主题工坊', 'Custom Theme Studio')
      }
      subtitle={t('支持实时调色、液态玻璃与 VS Code 主题导入', 'Custom palettes, Liquid Glass & VS Code JSON')}
      footer={
        tab === 'editor' ? (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="md" onClick={handleCopyJson}>
              <Icon name={copyFeedback ? 'check' : 'copy'} className="h-4 w-4" />
              {copyFeedback ? t('已复制', 'Copied') : 'JSON'}
            </Button>
            <Button variant="solid" size="md" block onClick={handleSave}>
              <Icon name="check" className="h-4 w-4" />
              {t('保存并应用', 'Save & Apply')}
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="md" block onClick={() => handleParseImport(false)}>
              {t('载入微调', 'Load & Edit')}
            </Button>
            <Button variant="solid" size="md" block onClick={() => handleParseImport(true)}>
              {t('导入并启用', 'Import & Apply')}
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4 px-4 py-4">
        <Segmented
          options={studioTabs}
          value={tab}
          onChange={setTab}
          ariaLabel={t('主题工坊模式', 'Theme Studio Mode')}
          className="w-full [&>button]:min-h-9 [&>button]:flex-1"
        />

        {importNotice && tab === 'editor' ? (
          <div className="rounded-xl border border-jade-200 bg-jade-50 px-3 py-2 text-[12.5px] text-jade-700">
            {importNotice}
          </div>
        ) : null}

        {tab === 'editor' ? (
          <div className="space-y-3.5">
            <ThemeLivePreview
              name={name}
              colorScheme={colorScheme}
              surfaceStyle={surfaceStyle}
              palette={palette}
            />

            <div className="space-y-2">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('主题名称（如：森林深夜 / 冰川玻璃）', 'Theme Name')}
                maxLength={60}
              />
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[12px] text-ink-500">{t('基于预设：', 'Preset:')}</span>
                <select
                  aria-label={t('基于预设克隆', 'Clone preset')}
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) {
                      handleClonePreset(e.target.value as BuiltinThemeId);
                      e.target.value = '';
                    }
                  }}
                  className="h-9 min-w-0 flex-1 rounded-xl border border-line bg-surface px-2.5 text-[13px] text-ink-800 focus:border-accent-500 focus:outline-none"
                >
                  <option value="" disabled>
                    {t('克隆任意内置主题作为起点…', 'Clone a built-in preset…')}
                  </option>
                  {BUILTIN_THEMES.map((item) => (
                    <option key={item.id} value={item.id}>
                      {lang === 'en' ? item.enName : item.zhName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <span className="text-[11.5px] text-ink-500">{t('明暗极性', 'Polarity')}</span>
                <Segmented
                  options={schemeOptions}
                  value={colorScheme}
                  onChange={setColorScheme}
                  ariaLabel={t('明暗极性', 'Polarity')}
                  className="w-full [&>button]:min-h-8 [&>button]:flex-1"
                />
              </div>
              <div className="space-y-1">
                <span className="text-[11.5px] text-ink-500">{t('表面材质', 'Surface')}</span>
                <Segmented
                  options={surfaceOptions}
                  value={surfaceStyle}
                  onChange={setSurfaceStyle}
                  ariaLabel={t('表面材质', 'Surface')}
                  className="w-full [&>button]:min-h-8 [&>button]:flex-1"
                />
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-[12px] font-semibold text-ink-700">
                {t('核心 5 色', 'Core 5 Colors')}
              </p>
              <ColorField
                label={t('外框底色 (Shell)', 'Shell')}
                value={palette.shell}
                onChange={(v) => updatePaletteField('shell', v)}
              />
              <ColorField
                label={t('主纸面 (Paper)', 'Paper')}
                value={palette.paper}
                onChange={(v) => updatePaletteField('paper', v)}
              />
              <ColorField
                label={t('卡片浮层 (Surface)', 'Surface')}
                value={palette.surface}
                onChange={(v) => updatePaletteField('surface', v)}
              />
              <ColorField
                label={t('文字墨色 (Ink)', 'Ink')}
                value={palette.ink}
                onChange={(v) => updatePaletteField('ink', v)}
              />
              <ColorField
                label={t('品牌强调色 (Accent)', 'Accent')}
                value={palette.accent}
                onChange={(v) => updatePaletteField('accent', v)}
              />
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex min-h-9 items-center gap-1.5 text-[12.5px] font-medium text-ink-500"
              >
                <Icon
                  name={showAdvanced ? 'chevronDown' : 'chevronRight'}
                  className="h-3.5 w-3.5"
                />
                {t('高级语义色（边框 / 玉绿 / 琥珀 / 玫瑰）', 'Advanced Semantic Colors')}
              </button>
              {showAdvanced ? (
                <div className="mt-1.5 space-y-2">
                  <ColorField
                    label={t('分隔线边框', 'Border')}
                    value={palette.border ?? (colorScheme === 'dark' ? '#353d4c' : '#e3e2de')}
                    onChange={(v) => updatePaletteField('border', v)}
                  />
                  <ColorField
                    label={t('玉绿 (Jade)', 'Jade')}
                    value={palette.jade ?? (colorScheme === 'dark' ? '#34d399' : '#10b981')}
                    onChange={(v) => updatePaletteField('jade', v)}
                  />
                  <ColorField
                    label={t('琥珀 (Amber)', 'Amber')}
                    value={palette.amber ?? (colorScheme === 'dark' ? '#fbbf24' : '#f59e0b')}
                    onChange={(v) => updatePaletteField('amber', v)}
                  />
                  <ColorField
                    label={t('玫瑰 (Rose)', 'Rose')}
                    value={palette.rose ?? (colorScheme === 'dark' ? '#fb7185' : '#f43f5e')}
                    onChange={(v) => updatePaletteField('rose', v)}
                  />
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-[12.5px] leading-relaxed text-ink-500">
              {t(
                '直接粘贴或上传 VS Code 颜色主题 JSON/JSONC（含 colors 字段）或 Lumir 主题 JSON，自动解析映射。',
                'Paste or upload any VS Code theme JSON/JSONC or Lumir Theme JSON.',
              )}
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.jsonc,application/json,text/plain"
              onChange={handleFileChange}
              className="hidden"
            />
            <Button variant="outline" size="md" block onClick={() => fileInputRef.current?.click()}>
              <Icon name="upload" className="h-4 w-4" />
              {t('选择本地 .json / .jsonc 文件', 'Choose .json / .jsonc File')}
            </Button>
            <textarea
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setImportError(null);
              }}
              rows={9}
              placeholder='{"name":"My Theme","type":"dark","colors":{"editor.background":"#1f2430","editor.foreground":"#cbccc6"}}'
              className="w-full rounded-xl border border-line bg-paper p-3 font-mono text-[12px] leading-relaxed text-ink-800 placeholder:text-ink-300 focus:border-accent-500 focus:outline-none"
            />
            {importError ? (
              <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-600">
                {importError}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </Sheet>
  );
}

const CATEGORY_ORDER: readonly ThemeCategory[] = ['classic', 'glass', 'vscode', 'custom'];

export function MobileThemeDropdownRow() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const currentMode: ThemeMode = state.db.prefs.themeMode ?? 'light';
  const customThemes = state.db.prefs.customThemes ?? [];

  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [studio, setStudio] = useState<{
    open: boolean;
    editTheme: CustomThemeDefinition | null;
    tab: 'editor' | 'import';
  }>({ open: false, editTheme: null, tab: 'editor' });

  const allOptions = useMemo(() => listThemeOptions(customThemes), [customThemes]);
  const currentOption = useMemo(
    () => allOptions.find((o) => o.mode === currentMode) ?? allOptions[1]!,
    [allOptions, currentMode],
  );

  const groupedOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? allOptions.filter(
          (opt) =>
            opt.zhName.toLowerCase().includes(q) ||
            opt.enName.toLowerCase().includes(q) ||
            opt.zhDesc.toLowerCase().includes(q) ||
            opt.id.toLowerCase().includes(q),
        )
      : allOptions;
    const map = new Map<ThemeCategory, ThemeOptionItem[]>();
    for (const cat of CATEGORY_ORDER) map.set(cat, []);
    for (const opt of list) map.get(opt.category)?.push(opt);
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      items: map.get(cat) ?? [],
    })).filter((g) => g.items.length > 0);
  }, [allOptions, query]);

  const categoryLabel = (cat: ThemeCategory): string => {
    switch (cat) {
      case 'classic':
        return t('系统与经典', 'System & Classic');
      case 'glass':
        return t('液态玻璃质感', 'Liquid Glass');
      case 'vscode':
        return t('VS Code 经典主题', 'VS Code Themes');
      case 'custom':
        return t('我的自定义主题', 'Custom Themes');
    }
  };

  return (
    <>
      <div className="px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-body text-ink-800">{t('外观主题', 'Theme')}</span>
          <span className="text-micro text-ink-400">
            {currentOption.surfaceStyle === 'glass'
              ? t('液态玻璃', 'Liquid Glass')
              : currentOption.isCustom
                ? t('自定义', 'Custom')
                : currentOption.category === 'vscode'
                  ? 'VS Code'
                  : t('经典', 'Classic')}
          </span>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            aria-label={t('选择外观主题', 'Select Appearance Theme')}
            className="press flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border border-line-strong bg-paper/75 px-3 text-left transition-colors hover:bg-paper-deep"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <ThemeSwatches
                swatches={currentOption.swatches}
                glass={currentOption.surfaceStyle === 'glass'}
              />
              <span className="truncate text-[14px] font-medium text-ink-900">
                {lang === 'en' ? currentOption.enName : currentOption.zhName}
              </span>
            </span>
            <Icon name="chevronDown" className="h-4 w-4 shrink-0 text-ink-400" />
          </button>

          <button
            type="button"
            onClick={() =>
              setStudio({
                open: true,
                editTheme: currentOption.customTheme ?? null,
                tab: 'editor',
              })
            }
            className="press inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink-700 hover:bg-paper-deep"
          >
            <Icon name={currentOption.customTheme ? 'edit' : 'sparkles'} className="h-4 w-4" />
            {currentOption.customTheme ? t('编辑', 'Edit') : t('自定义', 'Custom')}
          </button>
        </div>
      </div>

      {/* 下拉选择底抽屉 */}
      <Sheet
        open={pickerOpen}
        onClose={() => {
          setPickerOpen(false);
          setQuery('');
        }}
        zIndexClass="z-[90]"
        maxHeight="86%"
        title={t('选择外观主题', 'Choose Theme')}
        subtitle={t('支持经典、液态玻璃、VS Code 经典与自定义主题', 'Classic, Liquid Glass, VS Code & Custom')}
        footer={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="md"
              block
              onClick={() => {
                setPickerOpen(false);
                setStudio({ open: true, editTheme: null, tab: 'editor' });
              }}
            >
              <Icon name="plus" className="h-4 w-4" />
              {t('新建自定义主题', 'New Theme')}
            </Button>
            <Button
              variant="outline"
              size="md"
              onClick={() => {
                setPickerOpen(false);
                setStudio({ open: true, editTheme: null, tab: 'import' });
              }}
            >
              <Icon name="upload" className="h-4 w-4" />
              {t('导入', 'Import')}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 px-4 py-3">
          <div className="relative flex items-center">
            <Icon
              name="search"
              className="pointer-events-none absolute left-3 h-4 w-4 text-ink-400"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('搜索主题（Everforest / 液态玻璃 / Nord…）', 'Search themes…')}
              className="h-10 w-full rounded-xl border border-line bg-paper/75 pl-9 pr-3 text-[13.5px] text-ink-900 placeholder:text-ink-400 focus:border-accent-500 focus:outline-none"
            />
          </div>

          {groupedOptions.map((group) => (
            <div key={group.category} className="space-y-1">
              <p className="px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                {categoryLabel(group.category)}
              </p>
              <div className="overflow-hidden rounded-2xl border border-line bg-surface divide-y divide-line-soft">
                {group.items.map((opt) => {
                  const active = opt.mode === currentMode;
                  return (
                    <div
                      key={opt.mode}
                      className={cn(
                        'flex items-center gap-1',
                        active && 'bg-accent-50/80',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          actions.setThemeMode(opt.mode);
                          setPickerOpen(false);
                          setQuery('');
                        }}
                        className="press flex min-h-13 min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-left"
                      >
                        <ThemeSwatches
                          swatches={opt.swatches}
                          glass={opt.surfaceStyle === 'glass'}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                'truncate text-[14px]',
                                active ? 'font-semibold text-accent-700' : 'font-medium text-ink-900',
                              )}
                            >
                              {lang === 'en' ? opt.enName : opt.zhName}
                            </span>
                            {opt.surfaceStyle === 'glass' ? (
                              <span className="shrink-0 rounded bg-accent-500/12 px-1.5 py-0.5 text-[10px] font-medium text-accent-600">
                                {t('玻璃', 'Glass')}
                              </span>
                            ) : null}
                          </span>
                          <span className="mt-0.5 block truncate text-[11.5px] text-ink-400">
                            {lang === 'en' ? opt.enDesc : opt.zhDesc}
                          </span>
                        </span>
                        {active ? (
                          <Icon name="check" className="h-4 w-4 shrink-0 text-accent-600" />
                        ) : null}
                      </button>

                      {opt.customTheme ? (
                        <div className="mr-2 flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            aria-label={t('编辑主题', 'Edit theme')}
                            onClick={() => {
                              setPickerOpen(false);
                              setStudio({ open: true, editTheme: opt.customTheme!, tab: 'editor' });
                            }}
                            className="grid h-8 w-8 place-items-center rounded-lg text-ink-500 hover:bg-paper-deep"
                          >
                            <Icon name="edit" className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={t('删除主题', 'Delete theme')}
                            onClick={() => actions.deleteCustomTheme(opt.customTheme!.id)}
                            className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Icon name="trash" className="h-4 w-4" />
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Sheet>

      <CustomThemeStudioSheet
        open={studio.open}
        initialEditTheme={studio.editTheme}
        initialTab={studio.tab}
        onClose={() => setStudio((prev) => ({ ...prev, open: false }))}
      />
    </>
  );
}
