/**
 * 桌面端解耦式主题管理器：
 * 1. `ThemeDropdown`：带色板预览、分组归类（经典 / 液态玻璃 / VS Code / 自定义）与即时搜索的下拉栏；
 * 2. `CustomThemeStudioModal`：可视化自定义主题工坊（色板拾色 + 实色/液态玻璃切换 + 实时迷你工作台预览 +
 *    克隆内置预设 + 导入/导出 Lumir JSON 与 VS Code 主题 JSONC）。
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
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
  customThemeModeOf,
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

// ---------------------------------------------------------------------------
// 3 色板圆点预览
// ---------------------------------------------------------------------------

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
            'inline-block h-3.5 w-3.5 rounded-full border border-black/15 shadow-xs',
            glass && i === 0 && 'ring-1 ring-white/70',
          )}
        />
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 实时迷你工作台预览（直接用核心引擎编译 CSS 变量渲染）
// ---------------------------------------------------------------------------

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
      className="overflow-hidden rounded-xl border border-line p-2.5 shadow-card"
    >
      <div className="flex h-[138px] gap-2 overflow-hidden">
        {/* 迷你侧边栏 */}
        <div
          style={{
            background: isGlass ? vars['--lumir-glass-panel-bg'] : vars['--color-paper-deep'],
            borderColor: vars['--color-line'],
            backdropFilter: isGlass ? 'blur(16px) saturate(180%)' : undefined,
          }}
          className="flex w-[88px] shrink-0 flex-col gap-1.5 rounded-lg border p-2"
        >
          <div className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ background: vars['--color-rose-500'] }} />
            <span className="h-2 w-2 rounded-full" style={{ background: vars['--color-amber-500'] }} />
            <span className="h-2 w-2 rounded-full" style={{ background: vars['--color-jade-500'] }} />
          </div>
          <div
            style={{ background: vars['--color-accent-50'], color: vars['--color-accent-700'] }}
            className="mt-1 rounded px-1.5 py-0.5 text-[10px] font-semibold truncate"
          >
            工作台
          </div>
          <div style={{ color: vars['--color-ink-600'] }} className="px-1.5 text-[9.5px] truncate">
            知识库
          </div>
          <div style={{ color: vars['--color-ink-500'] }} className="px-1.5 text-[9.5px] truncate">
            白板视图
          </div>
          <div className="mt-auto flex gap-1">
            <span className="h-1.5 flex-1 rounded-full" style={{ background: vars['--color-line-strong'] }} />
            <span className="h-1.5 w-4 rounded-full" style={{ background: vars['--color-accent-500'] }} />
          </div>
        </div>

        {/* 迷你主纸面 */}
        <div
          style={{
            background: vars['--color-paper'],
            borderColor: vars['--color-line'],
            backdropFilter: isGlass ? 'blur(18px) saturate(185%)' : undefined,
            boxShadow: isGlass ? vars['--lumir-glass-rim'] : undefined,
          }}
          className="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border p-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11.5px] font-semibold" style={{ color: vars['--color-ink-950'] }}>
              {name || '未命名主题'}
            </span>
            <span
              style={{
                background: vars['--lumir-primary-btn-bg'],
                color: vars['--lumir-primary-btn-fg'],
              }}
              className="shrink-0 rounded-md px-2 py-0.5 text-[9.5px] font-medium"
            >
              新建笔记
            </span>
          </div>

          <div
            style={{
              background: vars['--color-surface'],
              borderColor: vars['--color-line-soft'],
              backdropFilter: isGlass ? 'blur(14px)' : undefined,
            }}
            className="flex flex-1 flex-col justify-between rounded-md border p-2"
          >
            <div className="space-y-1">
              <div className="text-[10.5px] font-medium" style={{ color: vars['--color-ink-900'] }}>
                主题实时预览卡片
              </div>
              <div className="text-[9.5px] leading-snug" style={{ color: vars['--color-ink-500'] }}>
                纸面、浮层、强调色与代码块将同步更新。
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1 pt-1">
              <span
                style={{ background: vars['--color-accent-50'], color: vars['--color-accent-700'] }}
                className="rounded px-1.5 py-0.5 text-[9px] font-medium"
              >
                #标签
              </span>
              <span
                style={{ background: vars['--color-jade-50'], color: vars['--color-jade-700'] }}
                className="rounded px-1.5 py-0.5 text-[9px] font-medium"
              >
                已同步
              </span>
              <span
                style={{ background: vars['--color-amber-50'], color: vars['--color-amber-700'] }}
                className="rounded px-1.5 py-0.5 text-[9px] font-medium"
              >
                待整理
              </span>
              <span
                style={{ background: vars['--lumir-code-bg'], color: vars['--lumir-code-fg'] }}
                className="ml-auto rounded px-1.5 py-0.5 font-mono text-[8.5px]"
              >
                code()
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 单个取色字段
// ---------------------------------------------------------------------------

function ColorField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (hex: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => {
    setText(value);
  }, [value]);

  const pickerVal = normalizeHexColor(value, '#0284c7');

  return (
    <label className="flex items-center justify-between gap-2 rounded-lg border border-line bg-paper/65 px-2.5 py-1.5">
      <span className="truncate text-[12px] text-ink-700">{label}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        <input
          type="color"
          value={pickerVal}
          onChange={(e) => {
            const next = e.target.value.toLowerCase();
            setText(next);
            onChange(next);
          }}
          aria-label={label}
          className="h-6 w-6 cursor-pointer rounded border border-line bg-transparent p-0"
        />
        <input
          type="text"
          value={text}
          placeholder={placeholder ?? '#000000'}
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
          className="w-[74px] rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[11px] text-ink-800 focus:border-accent-500 focus:outline-none"
        />
      </span>
    </label>
  );
}

// ---------------------------------------------------------------------------
// 自定义主题工坊弹窗（可视化配色 + 导入/导出 Lumir & VS Code JSON）
// ---------------------------------------------------------------------------

interface CustomThemeStudioModalProps {
  open: boolean;
  initialEditTheme?: CustomThemeDefinition | null;
  initialTab?: 'editor' | 'import';
  onClose: () => void;
}

export function CustomThemeStudioModal({
  open,
  initialEditTheme = null,
  initialTab = 'editor',
  onClose,
}: CustomThemeStudioModalProps) {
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

  const handleSave = (activate: boolean) => {
    const built = buildCurrentTheme();
    actions.saveCustomTheme(built, { activate });
    onClose();
  };

  const handleCopyJson = async () => {
    const json = exportThemeAsJson(buildCurrentTheme());
    try {
      await navigator.clipboard.writeText(json);
      setCopyFeedback(true);
      window.setTimeout(() => setCopyFeedback(false), 1800);
    } catch {
      // 忽略剪贴板权限受限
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
        ? t(
            `已成功解析 VS Code 主题「${res.theme.name}」，可继续微调配色或开启液态玻璃后保存。`,
            `Imported VS Code theme "${res.theme.name}". Tweak colors or toggle Liquid Glass before saving.`,
          )
        : t(
            `已成功解析 Lumir 主题「${res.theme.name}」，可继续微调后保存。`,
            `Imported Lumir theme "${res.theme.name}".`,
          ),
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

  const schemeOptions: Array<SegmentedOption<ThemeColorScheme>> = [
    { value: 'light', label: t('浅色模式', 'Light') },
    { value: 'dark', label: t('深色模式', 'Dark') },
  ];

  const surfaceOptions: Array<SegmentedOption<ThemeSurfaceStyle>> = [
    { value: 'solid', label: t('实色纸面', 'Solid Paper') },
    { value: 'glass', label: t('液态玻璃', 'Liquid Glass') },
  ];

  const studioTabs: Array<SegmentedOption<'editor' | 'import'>> = [
    { value: 'editor', label: t('可视化配色工坊', 'Visual Studio') },
    { value: 'import', label: t('导入 VS Code / JSON 主题', 'Import VS Code / JSON') },
  ];

  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="xl"
      zIndexClass="z-[140]"
      title={
        editingId
          ? t('编辑自定义主题', 'Edit Custom Theme')
          : t('自定义主题工坊', 'Custom Theme Studio')
      }
      subtitle={t(
        '自由调配色板、开启液态玻璃质感，或直接导入任意 VS Code 主题 JSON',
        'Design custom palettes, toggle Liquid Glass finish, or import any VS Code theme JSON',
      )}
      rootAttrs={{ 'data-theme-overlay': 'true' }}
      footer={
        tab === 'editor' ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="outline" size="sm" onClick={handleCopyJson}>
              <Icon name={copyFeedback ? 'check' : 'copy'} className="h-3.5 w-3.5" />
              {copyFeedback ? t('已复制 JSON', 'Copied JSON') : t('导出 JSON', 'Export JSON')}
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>
                {t('取消', 'Cancel')}
              </Button>
              <Button variant="solid" size="sm" onClick={() => handleSave(true)}>
                <Icon name="check" className="h-3.5 w-3.5" />
                {t('保存并应用', 'Save & Apply')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('取消', 'Cancel')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => handleParseImport(false)}>
              {t('解析到配色工坊微调', 'Load into Studio')}
            </Button>
            <Button variant="solid" size="sm" onClick={() => handleParseImport(true)}>
              <Icon name="check" className="h-3.5 w-3.5" />
              {t('直接导入并启用', 'Import & Apply')}
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented
            options={studioTabs}
            value={tab}
            onChange={setTab}
            ariaLabel={t('主题工坊模式', 'Theme Studio Mode')}
          />

          {tab === 'editor' ? (
            <div className="flex items-center gap-1.5">
              <span className="text-[11.5px] text-ink-400">{t('基于预设：', 'Clone:')}</span>
              <select
                aria-label={t('基于预设克隆', 'Clone preset')}
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) {
                    handleClonePreset(e.target.value as BuiltinThemeId);
                    e.target.value = '';
                  }
                }}
                className="h-7 rounded-lg border border-line bg-surface px-2 text-[11.5px] text-ink-700 focus:border-accent-500 focus:outline-none"
              >
                <option value="" disabled>
                  {t('选择预设模板…', 'Pick preset…')}
                </option>
                {BUILTIN_THEMES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {lang === 'en' ? item.enName : item.zhName}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>

        {importNotice && tab === 'editor' ? (
          <div className="rounded-lg border border-jade-200 bg-jade-50 px-3 py-2 text-[12px] text-jade-700">
            {importNotice}
          </div>
        ) : null}

        {tab === 'editor' ? (
          <div className="space-y-4">
            {/* 实时迷你工作台预览 */}
            <ThemeLivePreview
              name={name}
              colorScheme={colorScheme}
              surfaceStyle={surfaceStyle}
              palette={palette}
            />

            {/* 名称 + 明暗 + 材质 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-ink-600">
                  {t('主题名称', 'Theme Name')}
                </label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('例如：森林深夜 / 冰川玻璃', 'e.g. Forest Dusk / Glacier Glass')}
                  maxLength={60}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-ink-600">
                  {t('一句话描述（可选）', 'Description (optional)')}
                </label>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('例如：低对比护眼暗色', 'e.g. Low-contrast cozy dark')}
                  maxLength={120}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-line-soft bg-paper/55 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium text-ink-700">
                  {t('明暗极性', 'Polarity')}
                </span>
                <Segmented
                  options={schemeOptions}
                  value={colorScheme}
                  onChange={setColorScheme}
                  ariaLabel={t('明暗极性', 'Polarity')}
                />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium text-ink-700">
                  {t('表面材质', 'Surface')}
                </span>
                <Segmented
                  options={surfaceOptions}
                  value={surfaceStyle}
                  onChange={setSurfaceStyle}
                  ariaLabel={t('表面材质', 'Surface')}
                />
              </div>
            </div>

            {/* 核心 5 色 */}
            <div className="space-y-2">
              <p className="text-[12px] font-semibold text-ink-800">
                {t('核心 5 色（自动推导全套 45+ 设计 Token）', 'Core 5 Colors (Auto-derives 45+ tokens)')}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <ColorField
                  label={t('外框壳层底色 (Shell)', 'Shell Background')}
                  value={palette.shell}
                  onChange={(v) => updatePaletteField('shell', v)}
                />
                <ColorField
                  label={t('主纸面底色 (Paper)', 'Paper Background')}
                  value={palette.paper}
                  onChange={(v) => updatePaletteField('paper', v)}
                />
                <ColorField
                  label={t('卡片与浮层 (Surface)', 'Surface / Cards')}
                  value={palette.surface}
                  onChange={(v) => updatePaletteField('surface', v)}
                />
                <ColorField
                  label={t('主文字墨色 (Ink)', 'Primary Text Ink')}
                  value={palette.ink}
                  onChange={(v) => updatePaletteField('ink', v)}
                />
                <ColorField
                  label={t('品牌强调色 (Accent)', 'Accent Color')}
                  value={palette.accent}
                  onChange={(v) => updatePaletteField('accent', v)}
                />
              </div>
            </div>

            {/* 高级语义色折叠区 */}
            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex items-center gap-1.5 text-[12px] font-medium text-ink-500 hover:text-ink-800"
              >
                <Icon
                  name={showAdvanced ? 'chevronDown' : 'chevronRight'}
                  className="h-3.5 w-3.5"
                />
                {t('高级语义色板（边框 / 玉绿 / 琥珀 / 玫瑰）', 'Advanced Semantic Colors (Border / Jade / Amber / Rose)')}
              </button>
              {showAdvanced ? (
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <ColorField
                    label={t('分隔线边框 (Border)', 'Border Line')}
                    value={palette.border ?? (colorScheme === 'dark' ? '#353d4c' : '#e3e2de')}
                    onChange={(v) => updatePaletteField('border', v)}
                  />
                  <ColorField
                    label={t('成功 / 玉绿 (Jade)', 'Success / Jade')}
                    value={palette.jade ?? (colorScheme === 'dark' ? '#34d399' : '#10b981')}
                    onChange={(v) => updatePaletteField('jade', v)}
                  />
                  <ColorField
                    label={t('提醒 / 琥珀 (Amber)', 'Warning / Amber')}
                    value={palette.amber ?? (colorScheme === 'dark' ? '#fbbf24' : '#f59e0b')}
                    onChange={(v) => updatePaletteField('amber', v)}
                  />
                  <ColorField
                    label={t('警示 / 玫瑰 (Rose)', 'Danger / Rose')}
                    value={palette.rose ?? (colorScheme === 'dark' ? '#fb7185' : '#f43f5e')}
                    onChange={(v) => updatePaletteField('rose', v)}
                  />
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-line-soft bg-paper/65 p-3.5 text-[12px] leading-relaxed text-ink-600">
              <p className="font-medium text-ink-900">
                {t('兼容 VS Code 主题 JSON 与 Lumir 主题 JSON', 'Compatible with VS Code Theme JSON & Lumir Theme JSON')}
              </p>
              <p className="mt-1 text-ink-500">
                {t(
                  '你可以直接从任意 VS Code 主题扩展（如 Everforest、Dracula、Monokai、Kanagawa、GitHub Dark 等）复制 color-theme.json 粘贴到下方，或选择本地 .json / .jsonc 文件。系统会自动识别注释、提取主色板并映射到 Lumir。',
                  'Paste any VS Code color-theme.json / .jsonc (e.g. Dracula, Monokai, Kanagawa, GitHub Dark) or a Lumir Theme JSON below. Comments and trailing commas are stripped automatically.',
                )}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.jsonc,application/json,text/plain"
                onChange={handleFileChange}
                className="hidden"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="upload" className="h-3.5 w-3.5" />
                {t('选择本地 .json / .jsonc 文件', 'Choose .json / .jsonc File')}
              </Button>
            </div>

            <textarea
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setImportError(null);
              }}
              rows={10}
              placeholder={`{\n  "name": "My VS Code Theme",\n  "type": "dark",\n  "colors": {\n    "editor.background": "#1f2430",\n    "sideBar.background": "#191e2a",\n    "editor.foreground": "#cbccc6",\n    "focusBorder": "#ffcc66"\n  }\n}`}
              className="w-full rounded-xl border border-line bg-paper p-3 font-mono text-[12px] leading-relaxed text-ink-800 placeholder:text-ink-300 focus:border-accent-500 focus:outline-none"
            />

            {importError ? (
              <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-600">
                {importError}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// 设置页主题下拉选择器（分组 + 色板预览 + 搜索 + 自定义管理）
// ---------------------------------------------------------------------------

const CATEGORY_ORDER: readonly ThemeCategory[] = ['classic', 'glass', 'vscode', 'custom'];

export function ThemeDropdownControl() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const currentMode: ThemeMode = state.db.prefs.themeMode ?? 'light';
  const customThemes = state.db.prefs.customThemes ?? [];

  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 320,
  });
  const [studioState, setStudioState] = useState<{
    open: boolean;
    editTheme: CustomThemeDefinition | null;
    tab: 'editor' | 'import';
  }>({ open: false, editTheme: null, tab: 'editor' });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const allOptions = useMemo(() => listThemeOptions(customThemes), [customThemes]);
  const currentOption = useMemo(
    () => allOptions.find((o) => o.mode === currentMode) ?? allOptions[1]!,
    [allOptions, currentMode],
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allOptions;
    return allOptions.filter(
      (opt) =>
        opt.zhName.toLowerCase().includes(q) ||
        opt.enName.toLowerCase().includes(q) ||
        opt.zhDesc.toLowerCase().includes(q) ||
        opt.enDesc.toLowerCase().includes(q) ||
        opt.id.toLowerCase().includes(q),
    );
  }, [allOptions, query]);

  const groupedOptions = useMemo(() => {
    const map = new Map<ThemeCategory, ThemeOptionItem[]>();
    for (const cat of CATEGORY_ORDER) map.set(cat, []);
    for (const opt of filteredOptions) {
      map.get(opt.category)?.push(opt);
    }
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      items: map.get(cat) ?? [],
    })).filter((g) => g.items.length > 0);
  }, [filteredOptions]);

  const repositionMenu = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.max(320, rect.width);
    const maxH = 420;
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const openUp = spaceBelow < 240 && rect.top > spaceBelow;
    const top = openUp
      ? Math.max(12, rect.top - Math.min(maxH, rect.top - 16) - 6)
      : Math.min(window.innerHeight - 160, rect.bottom + 6);
    const left = Math.max(12, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 12));
    setMenuPos({ top, left, width: menuWidth });
  };

  useEffect(() => {
    if (!menuOpen) return;
    repositionMenu();
    window.setTimeout(() => searchInputRef.current?.focus(), 0);
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    const onResizeOrScroll = () => repositionMenu();
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResizeOrScroll);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResizeOrScroll);
    };
  }, [menuOpen]);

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

  const handleSelect = (mode: ThemeMode) => {
    actions.setThemeMode(mode);
    setMenuOpen(false);
    setQuery('');
  };

  const openNewStudio = (tab: 'editor' | 'import' = 'editor') => {
    setMenuOpen(false);
    setStudioState({ open: true, editTheme: null, tab });
  };

  const openEditStudio = (theme: CustomThemeDefinition) => {
    setMenuOpen(false);
    setStudioState({ open: true, editTheme: theme, tab: 'editor' });
  };

  const handleExportCustom = async (theme: CustomThemeDefinition) => {
    try {
      await navigator.clipboard.writeText(exportThemeAsJson(theme));
    } catch {
      // ignore
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-haspopup="listbox"
          aria-expanded={menuOpen}
          aria-label={t('选择外观主题', 'Select Appearance Theme')}
          className={cn(
            'press inline-flex h-9 min-w-[216px] items-center justify-between gap-2.5 rounded-xl border border-line-strong bg-surface px-3 text-[12.5px] font-medium text-ink-900 shadow-hairline transition-colors hover:bg-paper-deep',
            menuOpen && 'border-accent-500 ring-2 ring-accent-500/25',
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <ThemeSwatches
              swatches={currentOption.swatches}
              glass={currentOption.surfaceStyle === 'glass'}
            />
            <span className="truncate">
              {lang === 'en' ? currentOption.enName : currentOption.zhName}
            </span>
            {currentOption.surfaceStyle === 'glass' ? (
              <span className="shrink-0 rounded-md bg-accent-50 px-1.5 py-0.5 text-[10px] font-medium text-accent-700">
                {t('玻璃', 'Glass')}
              </span>
            ) : currentOption.isCustom ? (
              <span className="shrink-0 rounded-md bg-jade-50 px-1.5 py-0.5 text-[10px] font-medium text-jade-700">
                {t('自定义', 'Custom')}
              </span>
            ) : null}
          </span>
          <Icon
            name="chevronDown"
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-ink-400 transition-transform',
              menuOpen && 'rotate-180',
            )}
          />
        </button>

        <Button
          variant="outline"
          size="md"
          onClick={() =>
            currentOption.customTheme
              ? openEditStudio(currentOption.customTheme)
              : openNewStudio('editor')
          }
          title={t('自定义或导入 VS Code 主题', 'Customize or import VS Code theme')}
        >
          <Icon name={currentOption.customTheme ? 'edit' : 'sparkles'} className="h-3.5 w-3.5" />
          {currentOption.customTheme ? t('编辑', 'Edit') : t('自定义', 'Customize')}
        </Button>
      </div>

      {menuOpen
        ? createPortal(
            <div
              ref={menuRef}
              data-theme-overlay="true"
              role="listbox"
              aria-label={t('外观主题列表', 'Appearance Themes')}
              style={{
                position: 'fixed',
                top: menuPos.top,
                left: menuPos.left,
                width: menuPos.width,
              }}
              className="animate-pop-in z-[135] flex max-h-[420px] flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-popover"
            >
              {/* 搜索框 */}
              <div className="shrink-0 border-b border-line-soft px-2.5 py-2">
                <div className="relative flex items-center">
                  <Icon
                    name="search"
                    className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-400"
                  />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('搜索主题（Everforest / 液态玻璃 / Nord…）', 'Search themes…')}
                    className="h-8 w-full rounded-lg border border-line bg-paper/75 pl-8 pr-2.5 text-[12px] text-ink-900 placeholder:text-ink-400 focus:border-accent-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* 分组主题列表 */}
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                {groupedOptions.length === 0 ? (
                  <p className="py-6 text-center text-[12px] text-ink-400">
                    {t('未找到匹配的主题', 'No matching themes')}
                  </p>
                ) : (
                  groupedOptions.map((group, groupIdx) => (
                    <div key={group.category} className={cn(groupIdx > 0 && 'mt-2 pt-2 border-t border-line-soft')}>
                      <div className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-400">
                        {categoryLabel(group.category)}
                      </div>
                      <div className="space-y-0.5">
                        {group.items.map((opt) => {
                          const active = opt.mode === currentMode;
                          return (
                            <div
                              key={opt.mode}
                              className={cn(
                                'group flex items-center gap-1 rounded-xl transition-colors',
                                active ? 'bg-accent-50 text-accent-700' : 'hover:bg-paper-deep',
                              )}
                            >
                              <button
                                type="button"
                                role="option"
                                aria-selected={active}
                                onClick={() => handleSelect(opt.mode)}
                                className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left"
                              >
                                <ThemeSwatches
                                  swatches={opt.swatches}
                                  glass={opt.surfaceStyle === 'glass'}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-1.5">
                                    <span
                                      className={cn(
                                        'truncate text-[12.5px]',
                                        active ? 'font-semibold text-accent-700' : 'font-medium text-ink-900',
                                      )}
                                    >
                                      {lang === 'en' ? opt.enName : opt.zhName}
                                    </span>
                                    {opt.surfaceStyle === 'glass' ? (
                                      <span className="shrink-0 rounded bg-accent-500/12 px-1 py-0.2 text-[9.5px] font-medium text-accent-600">
                                        {t('玻璃', 'Glass')}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="mt-0.5 block truncate text-[11px] text-ink-400">
                                    {lang === 'en' ? opt.enDesc : opt.zhDesc}
                                  </span>
                                </span>
                                {active ? (
                                  <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
                                ) : null}
                              </button>

                              {opt.customTheme ? (
                                <span className="mr-1.5 flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                                  <button
                                    type="button"
                                    title={t('编辑主题', 'Edit theme')}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openEditStudio(opt.customTheme!);
                                    }}
                                    className="grid h-6 w-6 place-items-center rounded-md text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
                                  >
                                    <Icon name="edit" className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    title={t('复制 JSON', 'Copy JSON')}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleExportCustom(opt.customTheme!);
                                    }}
                                    className="grid h-6 w-6 place-items-center rounded-md text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
                                  >
                                    <Icon name="copy" className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    title={t('删除主题', 'Delete theme')}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      actions.deleteCustomTheme(opt.customTheme!.id);
                                    }}
                                    className="grid h-6 w-6 place-items-center rounded-md text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                                  >
                                    <Icon name="trash" className="h-3.5 w-3.5" />
                                  </button>
                                </span>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* 底部快捷创建 / 导入 */}
              <div className="flex shrink-0 items-center gap-1.5 border-t border-line-soft bg-paper/55 px-2 py-2">
                <button
                  type="button"
                  onClick={() => openNewStudio('editor')}
                  className="press flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-800 hover:bg-paper-deep"
                >
                  <Icon name="plus" className="h-3.5 w-3.5" />
                  {t('新建自定义主题', 'New Custom Theme')}
                </button>
                <button
                  type="button"
                  onClick={() => openNewStudio('import')}
                  className="press flex items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-700 hover:bg-paper-deep"
                  title={t('导入 VS Code 或 Lumir 主题 JSON', 'Import VS Code / Lumir theme JSON')}
                >
                  <Icon name="upload" className="h-3.5 w-3.5" />
                  {t('导入', 'Import')}
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}

      <CustomThemeStudioModal
        open={studioState.open}
        initialEditTheme={studioState.editTheme}
        initialTab={studioState.tab}
        onClose={() => setStudioState((prev) => ({ ...prev, open: false }))}
      />
    </>
  );
}

// 兼容导出：方便需要直接构建自定义主题 ID 的调用点
export { customThemeModeOf };
