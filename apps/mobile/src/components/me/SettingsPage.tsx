/**
 * 设置页（v9）：原来的底部 Sheet 升级为二级全屏页。
 *
 * 为什么改成全屏页：
 * - 设置是"这台设备上这份数据的控制台"，信息量大于一个半屏 Sheet；
 * - 它是一个**路由**：进入时隐藏底部导航、左上角返回、左缘右滑返回（useEdgeSwipeBack），
 *   不会再被旧抽屉的边缘手势拦截；
 * - Apple 极简分组列表：外观与编辑 / 本地数据与存储 / 主库与视图 / AI 工匠 / 关于。
 *
 * 零功能丢失：字体模式、数据概览、导入导出、JSON 备份、恢复演示数据、清空全部、
 * 存储状态（写入失败原因必显）、主库 / 视图的重命名与删除、AI 配置全部搬过来。
 * 危险操作沿用"按钮文案变化 + 3 秒自动复原"的二次确认，不用 window.confirm。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApp, useConciseMode } from '@/app/store';
import { OPEN_NOTE_TEMPLATES_EVENT, type OpenNoteTemplatesDetail } from '@/app/events';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon, type IconName } from '@/components/Icon';
import { BrandMark } from '@/components/BrandMark';
import { Button, IconButton, Input, Segmented, cn, type SegmentedOption } from '@/components/ui';
import {
  selectLibraryCardCount,
  selectLibraryViewCount,
  selectLibraryViews,
  selectStats,
  selectTrashedCards,
  selectViewCardCount,
} from '@lumir/core/domain/selectors';
import { AI_PROVIDER_PRESETS, providerPresetOf, testProviderConnection } from '@lumir/core/ai';
import { getVectorIndexStats, indexCardsEmbeddings } from '@lumir/core/ai/embeddings';
import { importMarkdownVaultFiles, type MarkdownImportFile } from '@lumir/core/lib/markdownImport';
import { SHORTCUT_MODULES, CORE_MODULES, isModuleEnabled } from '@lumir/core/domain/modules';
import { useI18n } from '@/i18n';
import { MobileSyncPanel } from './MobileSyncPanel';
import {
  UNCATEGORIZED_LIB_ID,
  VIEW_TYPE_LABELS,
  type AiPrefs,
  type AppLanguage,
  type CaptureTarget,
  type EditorFontSize,
  type FontMode,
  type HeadingAlign,
  type HeadingFontSize,
  type Library,
  type ThemeMode,
  type UiMode,
  type ViewType,
} from '@lumir/core/domain/types';

/** 视图类型 → 图标名（domain 里的映射是 string，这里收窄成 IconName 才能过类型检查）。 */
const VIEW_ICON_NAMES: Record<ViewType, IconName> = {
  mindmap: 'mindmap',
  board: 'board',
  kanban: 'kanban',
  pdf: 'pdf',
};

/** 老数据可能没有 prefs.ai，兜底一份与 store 默认值一致的配置（不在设置页里改默认值）。 */
const FALLBACK_AI: AiPrefs = { mode: 'local', apiKey: '', model: 'deepseek-chat', baseUrl: '' };

const AI_MODES: Array<SegmentedOption<AiPrefs['mode']>> = [
  { value: 'local', label: '本地' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'claude', label: 'Claude' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'ollama', label: 'Ollama' },
];

/** 字体模式：跟随系统 / 内置晶体无衬线 / 书卷衬线。 */
const FONT_MODES: Array<SegmentedOption<FontMode>> = [
  { value: 'system', label: '跟随系统' },
  { value: 'crystal', label: '晶体无衬线' },
  { value: 'serif', label: '书卷衬线' },
];

const THEME_MODES: Array<SegmentedOption<ThemeMode>> = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '墨夜' },
  { value: 'sepia', label: '羊皮' },
  { value: 'system', label: '跟随系统' },
];

const EDITOR_SIZES: Array<SegmentedOption<EditorFontSize>> = [
  { value: 'sm', label: '小' },
  { value: 'md', label: '标准' },
  { value: 'lg', label: '大' },
];

const HEADING_SIZES: Array<SegmentedOption<HeadingFontSize>> = [
  { value: 'sm', label: '紧凑' },
  { value: 'md', label: '标准' },
  { value: 'lg', label: '醒目' },
];

const HEADING_ALIGNS: Array<SegmentedOption<HeadingAlign>> = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
];

const LANGUAGES: Array<SegmentedOption<AppLanguage>> = [
  { value: 'zh', label: '简体中文' },
  { value: 'en', label: 'English' },
];

/** 界面模式：标准（带说明文字）/ 简洁（不显示任何解释文字）。 */
const UI_MODES: Array<SegmentedOption<UiMode>> = [
  { value: 'standard', label: '标准' },
  { value: 'concise', label: '简洁' },
];

/** v9 默认新建位置：跟随当前库（默认）/ 固定进未归类收集箱。 */
const CAPTURE_TARGETS: Array<SegmentedOption<CaptureTarget>> = [
  { value: 'vault', label: '当前库' },
  { value: 'inbox', label: '收集箱' },
];

type ConfirmAction = 'starter' | 'reset' | 'clear' | `library:${string}` | `view:${string}` | null;

// ---------------------------------------------------------------------------
// 分组 / 行
// ---------------------------------------------------------------------------
function Group({
  title,
  children,
  note,
}: {
  title: string;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <section className="mt-5">
      <h2 className="px-5 pb-1.5 text-micro font-semibold uppercase tracking-wider text-ink-400">{title}</h2>
      <div className="mx-4 overflow-hidden rounded-2xl border border-line bg-surface divide-y divide-line-soft">
        {children}
      </div>
      {note ? (
        <div data-explain="" className="px-5 pt-1.5 text-micro leading-relaxed text-ink-400">
          {note}
        </div>
      ) : null}
    </section>
  );
}

interface SettingsRowProps {
  icon?: IconName;
  title: ReactNode;
  hint?: ReactNode;
  value?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  /** 动作类行（立即执行 / 危险操作）不画 chevron，避免读成"还有下一级" */
  chevron?: boolean;
}

function SettingsRow({
  icon,
  title,
  hint,
  value,
  onClick,
  danger = false,
  disabled = false,
  ariaLabel,
  chevron,
}: SettingsRowProps) {
  const showChevron = chevron ?? Boolean(onClick);
  const content = (
    <>
      {icon ? (
        <span
          className={cn(
            'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
            danger ? 'bg-rose-50 text-rose-600' : 'bg-paper-deep text-ink-500',
          )}
        >
          <Icon name={icon} className="h-[17px] w-[17px]" />
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block truncate text-body',
            danger ? 'font-medium text-rose-600' : 'text-ink-800',
          )}
        >
          {title}
        </span>
        {hint ? (
          <span data-explain="" className="mt-0.5 block text-micro leading-snug text-ink-400">
            {hint}
          </span>
        ) : null}
      </span>
      {value ? <span className="shrink-0 text-micro text-ink-400">{value}</span> : null}
      {showChevron && !disabled ? (
        <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
      ) : null}
    </>
  );

  if (!onClick) {
    return <div className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2.5 text-left">{content}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn(
        'press flex min-h-12 w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors',
        disabled ? 'opacity-40' : 'hover:bg-paper-deep',
      )}
    >
      {content}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 页面
// ---------------------------------------------------------------------------
export function SettingsPage() {
  const { state, actions, view } = useApp();
  const { lang, t } = useI18n();
  const concise = useConciseMode();
  const open = state.ui.settingsOpen;
  const stats = selectStats(state.db);
  const trashedCount = selectTrashedCards(state.db).length;
  const ai = state.db.prefs.ai ?? FALLBACK_AI;

  // 二级页的返回：左上角按钮 + 左缘右滑（与系统返回手势同一条边；有上层弹层时禁用）
  const [subPage, setSubPage] = useState<'custom_card_studio' | null>(null);
  const hasHigherOverlay = Boolean(
    state.ui.share ||
      state.ui.newLibraryOpen ||
      state.ui.newViewOpen ||
      state.ui.aiSheetOpen ||
      state.ui.searchOpen ||
      state.ui.folderSheet ||
      state.ui.tagSheet ||
      state.ui.isVaultSheetOpen ||
      state.ui.trashOpen,
  );
  useEdgeSwipeBack({
    enabled: open && !hasHigherOverlay,
    onBack: () => {
      if (subPage !== null) {
        setSubPage(null);
        return;
      }
      actions.closeSettings();
    },
  });

  // 二次确认：第一次点击只换文案，3 秒内再点才真的执行
  const [pending, setPending] = useState<ConfirmAction>(null);
  const confirmTimerRef = useRef<number | null>(null);
  // 展开的库 / 行内重命名状态：都是一次性浏览偏好，离开设置页就复位
  const [expandedLibraryIds, setExpandedLibraryIds] = useState<string[]>([]);
  const [renamingLibraryId, setRenamingLibraryId] = useState<string | null>(null);
  const [libraryTitleDraft, setLibraryTitleDraft] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [embeddingBusy, setEmbeddingBusy] = useState(false);
  const [embeddingProgress, setEmbeddingProgress] = useState<{ done: number; total: number } | null>(null);
  const [embeddingTick, setEmbeddingTick] = useState(0);
  const [obsidianBusy, setObsidianBusy] = useState(false);
  const obsidianInputRef = useRef<HTMLInputElement | null>(null);
  const [aiTestState, setAiTestState] = useState<
    | { kind: 'idle' }
    | { kind: 'testing' }
    | { kind: 'ok'; message: string }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  useEffect(() => () => clearConfirmTimer(), []);

  // 关闭时清掉未完成的确认 / 重命名 / 子页，避免下次打开时按钮还停在"再点一次"
  useEffect(() => {
    if (open) return;
    clearConfirmTimer();
    setSubPage(null);
    setPending(null);
    setExpandedLibraryIds([]);
    setRenamingLibraryId(null);
    setLibraryTitleDraft('');
  }, [open]);

  const runWithConfirm = (action: Exclude<ConfirmAction, null>, run: () => void) => {
    if (pending === action) {
      clearConfirmTimer();
      setPending(null);
      run();
      return;
    }
    clearConfirmTimer();
    setPending(action);
    confirmTimerRef.current = window.setTimeout(() => {
      setPending(null);
      confirmTimerRef.current = null;
    }, 3000);
  };

  const toggleLibraryExpanded = (libraryId: string) => {
    setExpandedLibraryIds((previous) =>
      previous.includes(libraryId) ? previous.filter((id) => id !== libraryId) : [...previous, libraryId],
    );
  };

  const startLibraryRename = (library: Library) => {
    // 系统库「未归类」不可改名：它是数据模型里的固定入口，不是用户的命名空间
    if (library.isSystem) return;
    setRenamingLibraryId(library.id);
    setLibraryTitleDraft(library.title);
  };

  const cancelLibraryRename = () => {
    setRenamingLibraryId(null);
    setLibraryTitleDraft('');
  };

  const commitLibraryRename = () => {
    const libraryId = renamingLibraryId;
    if (!libraryId) return;
    const trimmed = libraryTitleDraft.trim();
    const current = view.libraries.find((library) => library.id === libraryId);
    cancelLibraryRename();
    if (!trimmed || !current || trimmed === current.title) return;
    actions.renameLibrary(libraryId, trimmed);
  };

  if (!open) return null;

  const savingText =
    state.ui.saving === 'saving'
      ? '保存中…'
      : state.ui.saving === 'error'
        ? '写入失败'
        : state.ui.saving === 'saved'
          ? '已保存到本机'
          : '本地已就绪';
  const savingTone =
    state.ui.saving === 'error'
      ? 'text-rose-600'
      : state.ui.saving === 'saving'
        ? 'text-ink-500'
        : state.ui.fallbackReason
          ? 'text-ink-500'
          : 'text-jade-600';
  const savingDot =
    state.ui.saving === 'error'
      ? 'bg-rose-500'
      : state.ui.saving === 'saving'
        ? 'animate-pulse-dot bg-accent-500'
        : state.ui.fallbackReason
          ? 'bg-ink-300'
          : 'bg-jade-500';

  // 设置页不是仪表盘：数据概览用两行说清"我攒了多少东西、在哪"
  const userLibraryCount = view.userLibraries.length;
  const captureTargetLabel = (state.db.prefs.captureTarget ?? 'vault') === 'inbox' ? '收集箱' : '当前库';
  const vectorStats = getVectorIndexStats(state.db, ai);
  void embeddingTick;

  const handleObsidianBatchImport = async (fileList: FileList) => {
    const rawFiles = Array.from(fileList).filter((f) => /\.md$/i.test(f.name));
    if (rawFiles.length === 0) {
      actions.reportError('未找到 .md 文件');
      return;
    }
    setObsidianBusy(true);
    try {
      const items: MarkdownImportFile[] = [];
      for (const file of rawFiles) {
        if (file.size > 4 * 1024 * 1024) continue;
        const content = await file.text();
        if (!content.trim()) continue;
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        items.push({ relativePath: rel, content });
      }
      if (items.length === 0) {
        actions.reportError('所选 Markdown 文件均为空或过大');
        return;
      }
      const targetLibraryId =
        view.currentVaultId !== UNCATEGORIZED_LIB_ID ? view.currentVaultId : undefined;
      const result = importMarkdownVaultFiles(state.db, items, { targetLibraryId });
      actions.commitImportedDb(
        result.db,
        `已批量导入 ${result.importedCount} 篇笔记（解析 ${result.resolvedLinks} 条双链）`,
      );
    } catch (err) {
      actions.reportError(`批量导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setObsidianBusy(false);
    }
  };

  const handleBuildVectorIndex = async () => {
    if (embeddingBusy) return;
    setEmbeddingBusy(true);
    setEmbeddingProgress({ done: 0, total: vectorStats.totalCards });
    try {
      const res = await indexCardsEmbeddings(state.db, ai, {
        onProgress: (done, total) => setEmbeddingProgress({ done, total }),
      });
      setEmbeddingTick((v) => v + 1);
      actions.issueToast(`语义向量索引完成：更新 ${res.indexed} 张，复用 ${res.skipped} 张`);
    } catch (err) {
      actions.reportError(`索引构建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEmbeddingBusy(false);
      setEmbeddingProgress(null);
    }
  };

  return (
    <div
      className="absolute inset-0 z-[75] flex animate-page-in flex-col bg-paper"
      data-settings-page="true"
      role="dialog"
      aria-modal="true"
      aria-label="设置"
    >
      <header className="relative z-10 shrink-0 border-b border-line-soft/70 bg-paper/92 backdrop-blur-xl">
        <div className="flex min-h-[48px] items-center gap-1 px-2 pb-1.5 pt-safe">
          <button
            type="button"
            onClick={() => {
              if (subPage !== null) {
                setSubPage(null);
                return;
              }
              actions.closeSettings();
            }}
            aria-label={t('返回', 'Back')}
            className="press -ml-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>
          <h1 className="text-title font-semibold tracking-tight text-ink-900">
            {subPage === 'custom_card_studio'
              ? t('自定义卡片工坊', 'Custom Card Studio')
              : t('设置', 'Settings')}
          </h1>
          <span data-explain="" className="ml-auto pr-2 text-micro text-ink-400">
            {subPage === 'custom_card_studio'
              ? t('工坊与交互组件', 'Studio & Widgets')
              : t('本地优先 · 只在这台设备', 'Local-first · On device')}
          </span>
        </div>
      </header>

      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto pb-safe" data-settings-scroll="true">
        {subPage === 'custom_card_studio' ? (
          <div data-settings-submenu="custom_card_studio" className="pb-10">
            {CORE_MODULES.filter((mod) => mod.category === 'workspace').map((mod) => {
              const enabled = isModuleEnabled(state.db.prefs, mod.id);
              return (
                <Group key={mod.id} title={t('工坊主开关', 'Studio')}>
                  <div
                    data-module-row={mod.id}
                    className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                      <Icon name="puzzle" className="h-[17px] w-[17px]" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="block text-body text-ink-800">{mod.name}</span>
                      <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                        {mod.description}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label={mod.name}
                      aria-checked={enabled}
                      onClick={() => actions.toggleModule(mod.id, !enabled)}
                      className={cn(
                        'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                        enabled ? 'bg-accent-600' : 'bg-ink-200',
                      )}
                    >
                      <span
                        className={cn(
                          'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                          enabled ? 'left-[22px]' : 'left-0.5',
                        )}
                      />
                    </button>
                  </div>
                </Group>
              );
            })}

            <Group
              title={t('交互卡片组件', 'Interactive Card Widgets')}
              note={t(
                '关闭开关仅隐藏新建菜单与搜索入口，不会删除或隐藏已创建的交互卡数据。',
                'Disabling hides creation entries without deleting existing interactive cards.',
              )}
            >
              {CORE_MODULES.filter((mod) => mod.category === 'widget').map((mod) => {
                const enabled = isModuleEnabled(state.db.prefs, mod.id);
                const iconName: IconName =
                  mod.id === 'widget_flashcards'
                    ? 'flip'
                    : mod.id === 'widget_formula'
                      ? 'sparkle'
                      : mod.id === 'widget_matrix'
                        ? 'target'
                        : 'calculator';
                return (
                  <div
                    key={mod.id}
                    data-module-row={mod.id}
                    className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                      <Icon name={iconName} className="h-[17px] w-[17px]" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="block text-body text-ink-800">{mod.name}</span>
                      <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                        {mod.description}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label={mod.name}
                      aria-checked={enabled}
                      onClick={() => actions.toggleModule(mod.id, !enabled)}
                      className={cn(
                        'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                        enabled ? 'bg-accent-600' : 'bg-ink-200',
                      )}
                    >
                      <span
                        className={cn(
                          'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                          enabled ? 'left-[22px]' : 'left-0.5',
                        )}
                      />
                    </button>
                  </div>
                );
              })}
            </Group>
          </div>
        ) : (
        <>
        <Group title={t('外观与编辑', 'Appearance & Editor')}>
          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('外观主题', 'Theme')}</span>
              <span className="text-micro text-ink-400">
                {(state.db.prefs.themeMode ?? 'light') === 'dark'
                  ? t('墨夜深空', 'Dark')
                  : (state.db.prefs.themeMode ?? 'light') === 'sepia'
                    ? t('护眼羊皮', 'Sepia')
                    : (state.db.prefs.themeMode ?? 'light') === 'system'
                      ? t('跟随系统', 'System')
                      : t('浅色档案纸', 'Light')}
              </span>
            </div>
            <Segmented
              options={THEME_MODES.map((opt) => ({
                value: opt.value,
                label:
                  opt.value === 'light'
                    ? t('浅色', 'Light')
                    : opt.value === 'dark'
                      ? t('墨夜', 'Dark')
                      : opt.value === 'sepia'
                        ? t('羊皮', 'Sepia')
                        : t('系统', 'System'),
              }))}
              value={state.db.prefs.themeMode ?? 'light'}
              onChange={actions.setThemeMode}
              ariaLabel={t('外观主题', 'Theme')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('界面语言', 'Language')}</span>
              <span className="text-micro text-ink-400">{lang === 'en' ? 'English' : '简体中文'}</span>
            </div>
            <Segmented
              options={LANGUAGES}
              value={lang}
              onChange={actions.setLanguage}
              ariaLabel={t('界面语言', 'Language')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('简洁模式', 'Concise mode')}</span>
              <span className="text-micro text-ink-400">
                {concise ? t('已开启', 'On') : t('标准', 'Standard')}
              </span>
            </div>
            <Segmented
              options={UI_MODES.map((opt) => ({
                value: opt.value,
                label: opt.value === 'standard' ? t('标准', 'Standard') : t('简洁', 'Concise'),
              }))}
              value={state.db.prefs.uiMode ?? 'standard'}
              onChange={actions.setUiMode}
              ariaLabel={t('界面模式', 'UI mode')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
            <p data-explain="" className="mt-1.5 text-micro leading-snug text-ink-400">
              {t(
                '开启后隐藏全应用的说明、引导与副标题，只保留核心内容与操作。',
                'Hide helper descriptions across the app for a cleaner workspace.',
              )}
            </p>
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('字体', 'Font')}</span>
              <span className="text-micro text-ink-400">
                {(state.db.prefs.fontMode ?? 'system') === 'crystal'
                  ? t('晶体无衬线', 'Crystal Sans')
                  : (state.db.prefs.fontMode ?? 'system') === 'serif'
                    ? t('书卷衬线', 'Serif')
                    : t('跟随系统', 'System')}
              </span>
            </div>
            <Segmented
              options={FONT_MODES.map((opt) => ({
                value: opt.value,
                label:
                  opt.value === 'system'
                    ? t('跟随系统', 'System')
                    : opt.value === 'crystal'
                      ? t('晶体', 'Sans')
                      : t('衬线', 'Serif'),
              }))}
              value={state.db.prefs.fontMode ?? 'system'}
              onChange={actions.setFontMode}
              ariaLabel={t('字体模式', 'Font mode')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
            <p data-explain="" className="mt-1.5 text-micro leading-snug text-ink-400">
              {t(
                '「跟随系统」用设备原生中文字体；「晶体」为打包的 Inter + JetBrains Mono；「衬线」适合长文阅读。',
                'System uses device fonts; Crystal uses Inter + JetBrains Mono; Serif fits long-form reading.',
              )}
            </p>
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('正文字号', 'Editor font size')}</span>
              <span className="text-micro text-ink-400">
                {(state.db.prefs.editorFontSize ?? 'md') === 'sm'
                  ? '15px'
                  : (state.db.prefs.editorFontSize ?? 'md') === 'lg'
                    ? '18px'
                    : '16.5px'}
              </span>
            </div>
            <Segmented
              options={EDITOR_SIZES.map((opt) => ({
                value: opt.value,
                label: opt.value === 'sm' ? t('小', 'S') : opt.value === 'lg' ? t('大', 'L') : t('标准', 'M'),
              }))}
              value={state.db.prefs.editorFontSize ?? 'md'}
              onChange={actions.setEditorFontSize}
              ariaLabel={t('正文字号', 'Editor font size')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('标题字号', 'Heading size')}</span>
            </div>
            <Segmented
              options={HEADING_SIZES.map((opt) => ({
                value: opt.value,
                label:
                  opt.value === 'sm' ? t('紧凑', 'Compact') : opt.value === 'lg' ? t('醒目', 'Large') : t('标准', 'Standard'),
              }))}
              value={state.db.prefs.headingFontSize ?? 'md'}
              onChange={actions.setHeadingFontSize}
              ariaLabel={t('标题字号', 'Heading size')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('标题对齐', 'Heading align')}</span>
            </div>
            <Segmented
              options={HEADING_ALIGNS.map((opt) => ({
                value: opt.value,
                label: opt.value === 'center' ? t('居中', 'Center') : t('左对齐', 'Left'),
              }))}
              value={state.db.prefs.headingAlign ?? 'left'}
              onChange={actions.setHeadingAlign}
              ariaLabel={t('标题对齐', 'Heading align')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
          </div>

          <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
            <div className="min-w-0 flex-1">
              <span className="block text-body text-ink-800">{t('彩色标题', 'Colorful headings')}</span>
              <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                {t('按 H1–H6 层次自动着色，提升长文扫描效率', 'Color-code headings by level H1–H6')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(state.db.prefs.colorfulHeadings)}
              onClick={() => actions.setColorfulHeadings(!state.db.prefs.colorfulHeadings)}
              className={cn(
                'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                state.db.prefs.colorfulHeadings ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                  state.db.prefs.colorfulHeadings ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body text-ink-800">{t('默认新建位置', 'Default capture target')}</span>
              <span className="text-micro text-ink-400">{captureTargetLabel}</span>
            </div>
            <Segmented
              options={CAPTURE_TARGETS.map((opt) => ({
                value: opt.value,
                label: opt.value === 'vault' ? t('当前库', 'Current vault') : t('收集箱', 'Inbox'),
              }))}
              value={state.db.prefs.captureTarget ?? 'vault'}
              onChange={actions.setCaptureTarget}
              ariaLabel={t('默认新建位置', 'Default capture target')}
              className="mt-2 w-full [&>button]:min-h-9 [&>button]:flex-1"
            />
            <p data-explain="" className="mt-1.5 text-micro leading-snug text-ink-400">
              {t(
                '当前库 = 速记落进你正在看的库；收集箱 = 所有速记先进「未归类」再统一整理。',
                'Current vault saves notes where you are; Inbox collects everything in Uncategorized.',
              )}
            </p>
          </div>
        </Group>

        {/* ----------------------------------------------------------------
            2. 功能开关（统一收口快捷工具 + 工作台扩展 + 交互卡片组件）
           ---------------------------------------------------------------- */}
        <Group
          title={t('功能开关', 'Features & Extensions')}
          note={t(
            '可选扩展默认关闭以保持界面清爽；关闭仅隐藏入口，不会删除任何已有卡片或视图。',
            'Optional features default off; disabling hides entries without deleting data.',
          )}
        >
          {SHORTCUT_MODULES.map(item => {
            const enabled = isModuleEnabled(state.db.prefs, item.id);
            const label = t(item.name, item.english);
            return (
              <button
                key={item.id}
                type="button"
                role="switch"
                aria-label={label}
                aria-checked={enabled}
                data-module-row={item.id}
                onClick={() => actions.toggleModule(item.id, !enabled)}
                className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
              >
                <span className="min-w-0">
                  <span className="block text-body text-ink-900">{label}</span>
                  <span data-explain="" className="block text-micro text-ink-400">{t(item.description, item.hint)}</span>
                </span>
                <span aria-hidden="true" className={cn('flex h-6 w-10 shrink-0 items-center rounded-full transition-colors', enabled ? 'bg-accent-600' : 'bg-ink-300/60')}>
                  <span className={cn('h-5 w-5 rounded-full bg-white transition-transform', enabled ? 'translate-x-[18px]' : 'translate-x-[2px]')} />
                </span>
              </button>
            );
          })}

          {isModuleEnabled(state.db.prefs, 'note_templates') ? (
            <SettingsRow
              icon="layers"
              title={t('管理日记与笔记模板', 'Daily Note & Templates')}
              hint={t('配置每日日记模板、会议纪要与论文精读模板', 'Customize daily note and reusable templates')}
              onClick={() => {
                actions.closeSettings();
                window.dispatchEvent(
                  new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                    detail: { mode: 'create', libraryId: view.currentVaultId },
                  }),
                );
              }}
            />
          ) : null}

          <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
              <Icon name="map" className="h-[17px] w-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <span className="block text-body text-ink-800">{t('知识地图', 'Knowledge Atlas')}</span>
              <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                {t('语义缩放版图与关系拓扑（已合并原知识图谱）', 'Semantic zoom map & link topology')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.db.prefs.enableKnowledgeAtlas === true}
              onClick={() =>
                actions.setExtensionFlag('enableKnowledgeAtlas', state.db.prefs.enableKnowledgeAtlas !== true)
              }
              className={cn(
                'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                state.db.prefs.enableKnowledgeAtlas === true ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                  state.db.prefs.enableKnowledgeAtlas === true ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
              <Icon name="table" className="h-[17px] w-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <span className="block text-body text-ink-800">{t('表格与看板属性视图', 'Table & Board Views')}</span>
              <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                {t('在卡片流顶部开启列表 / 表格 / 看板切换', 'Show List / Table / Board switcher')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.db.prefs.enableDatabaseViews === true}
              onClick={() =>
                actions.setExtensionFlag('enableDatabaseViews', state.db.prefs.enableDatabaseViews !== true)
              }
              className={cn(
                'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                state.db.prefs.enableDatabaseViews === true ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                  state.db.prefs.enableDatabaseViews === true ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
              <Icon name="todo" className="h-[17px] w-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <span className="block text-body text-ink-800">{t('待办中心', 'Tasks Hub')}</span>
              <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                {t('聚合跨库清单与今日待办', 'Cross-library task aggregation')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.db.prefs.enableTasksHub === true}
              onClick={() =>
                actions.setExtensionFlag('enableTasksHub', state.db.prefs.enableTasksHub !== true)
              }
              className={cn(
                'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                state.db.prefs.enableTasksHub === true ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                  state.db.prefs.enableTasksHub === true ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
              <Icon name="calendar" className="h-[17px] w-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <span className="block text-body text-ink-800">{t('日历视图', 'Calendar View')}</span>
              <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                {t('月历 / 周历查看日记与截止日期', 'Month/week view for notes & due dates')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.db.prefs.enableCalendarView === true}
              onClick={() =>
                actions.setExtensionFlag('enableCalendarView', state.db.prefs.enableCalendarView !== true)
              }
              className={cn(
                'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                state.db.prefs.enableCalendarView === true ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                  state.db.prefs.enableCalendarView === true ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
              <Icon name="flip" className="h-[17px] w-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <span className="block text-body text-ink-800">{t('FSRS 间隔复习', 'FSRS Review')}</span>
              <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                {t('跨卡组记忆曲线复习队列', 'Spaced repetition review queue')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.db.prefs.enableFlashcardsReview === true}
              onClick={() =>
                actions.setExtensionFlag(
                  'enableFlashcardsReview',
                  state.db.prefs.enableFlashcardsReview !== true,
                )
              }
              className={cn(
                'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                state.db.prefs.enableFlashcardsReview === true ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                  state.db.prefs.enableFlashcardsReview === true ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          <div className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
              <Icon name="calendar" className="h-[17px] w-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <span className="block text-body text-ink-800">{t('每日复盘热力图', 'Daily Review Heatmap')}</span>
              <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                {t('在「我的」页展示 12 周记录活动热力图', 'Show activity heatmap on the Me tab')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.db.prefs.enableDailyReview === true}
              onClick={() =>
                actions.setExtensionFlag('enableDailyReview', state.db.prefs.enableDailyReview !== true)
              }
              className={cn(
                'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                state.db.prefs.enableDailyReview === true ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                  state.db.prefs.enableDailyReview === true ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          {(() => {
            const studioEnabled = isModuleEnabled(state.db.prefs, 'custom_card_studio');
            const widgetMods = CORE_MODULES.filter((mod) => mod.category === 'widget');
            const enabledWidgets = widgetMods.filter((mod) => isModuleEnabled(state.db.prefs, mod.id)).length;
            return (
              <SettingsRow
                icon="puzzle"
                title={t('自定义卡片工坊', 'Custom Card Studio')}
                hint={t(
                  '管理工坊开关与交互卡片组件（抽认卡、公式、矩阵、显存）',
                  'Manage studio and interactive card widgets',
                )}
                value={
                  studioEnabled
                    ? t(`已开 · ${enabledWidgets}/${widgetMods.length}`, `On · ${enabledWidgets}/${widgetMods.length}`)
                    : `${enabledWidgets}/${widgetMods.length}`
                }
                onClick={() => setSubPage('custom_card_studio')}
              />
            );
          })()}
        </Group>

        {/* ----------------------------------------------------------------
            3. 本地数据与跨端同步（单入口导入/导出 + 折叠危险区）
           ---------------------------------------------------------------- */}
        <Group
          title="同步与数据"
          note="完整无损包 (.lumir) 包含全部卡片、视图、PDF 原件与手写墨迹，手机版与电脑版 100% 互通；API Key 仅存本机不导出不上传。"
        >
          <div className="flex min-h-12 items-center gap-2.5 px-3.5 py-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
              <Icon name="database" className="h-[17px] w-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-caption text-ink-600">
                {stats.cards} 张卡片 · {stats.libraries} 个主库 · {stats.views} 个视图
              </p>
              <p className="mt-0.5 truncate text-micro text-ink-400">
                活跃 {stats.activeDays} 天
                {stats.inbox > 0 ? ` · ${stats.inbox} 张待归库` : ''}
              </p>
            </div>
          </div>

          <SettingsRow
            icon="trash"
            title={t('回收站', 'Trash')}
            hint={t('软删除的卡片暂存在这里，随时可恢复或彻底清空', 'Restore or permanently clear deleted cards')}
            value={trashedCount > 0 ? `${trashedCount}` : undefined}
            onClick={() => actions.openTrash()}
          />
          <SettingsRow
            icon="share"
            title="导入 / 导出与备份…"
            hint="统一管理 .lumir 无损包、Obsidian Markdown、JSON 与 PDF"
            ariaLabel="打开导入 / 导出与备份面板"
            onClick={() => actions.openShare({})}
          />

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className={cn('flex items-center gap-1.5 text-body', savingTone)}>
                <span className={cn('h-1.5 w-1.5 rounded-full', savingDot)} />
                {savingText}
              </span>
              <span className="font-mono text-micro tabular-nums text-ink-400">
                {state.ui.fallbackReason ? '内存' : 'IndexedDB'}
              </span>
            </div>
            {state.ui.saveError ? (
              <div className="mt-2 flex items-start gap-2">
                <p className="min-w-0 flex-1 break-words text-caption text-rose-600">{state.ui.saveError}</p>
                <button
                  type="button"
                  onClick={actions.retrySave}
                  aria-label="重试保存"
                  className="press inline-flex h-8 shrink-0 items-center rounded-lg px-2 text-micro font-medium text-accent-600 hover:bg-accent-50"
                >
                  重试保存
                </button>
              </div>
            ) : null}
            {state.ui.fallbackReason ? (
              <p className="mt-2 text-caption text-amber-700">
                IndexedDB 不可用，本次会话数据不会持久化。
                <span className="mt-0.5 block break-words text-micro text-ink-400">
                  原因：{state.ui.fallbackReason}
                </span>
              </p>
            ) : null}
          </div>

          <MobileSyncPanel />

          <details className="px-3.5 py-1">
            <summary className="flex min-h-11 cursor-pointer select-none items-center justify-between text-caption font-medium text-ink-500">
              <span>重置与危险操作</span>
              <Icon name="chevronDown" className="h-3.5 w-3.5 text-ink-400" />
            </summary>
            <div className="divide-y divide-line-soft border-t border-line-soft">
              <SettingsRow
                icon="refresh"
                title={pending === 'starter' ? '再点一次确认重置新手引导' : '重置为新手引导'}
                hint="恢复精简上手卡片；AI 设置与界面偏好保留"
                danger={pending === 'starter'}
                chevron={false}
                onClick={() => runWithConfirm('starter', actions.resetStarter)}
              />
              <SettingsRow
                icon="refresh"
                title={pending === 'reset' ? '再点一次确认载入演示数据' : '载入完整演示数据'}
                hint="包含多视图与实战案例；AI 设置与界面偏好保留"
                danger={pending === 'reset'}
                chevron={false}
                onClick={() => runWithConfirm('reset', actions.resetSeed)}
              />
              <SettingsRow
                icon="trash"
                title={pending === 'clear' ? '再点一次确认清空' : '清空全部数据'}
                hint="立即覆盖当前数据，建议先导出备份"
                danger
                chevron={false}
                onClick={() => runWithConfirm('clear', actions.clearAll)}
              />
            </div>
          </details>
        </Group>

        {/* ----------------------------------------------------------------
            4. 高级 · AI 工匠与对话
           ---------------------------------------------------------------- */}
        <Group
          title="高级 · AI 工匠与对话"
          note="AI 支持通过聊天记录、整理与溯源问答，所有写入均需经你确认并可一键撤销。API Key 只存本机，导出 JSON 备份时会自动剔除。"
        >
          <div className="px-3.5 py-3">
            <div className="no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5" role="radiogroup" aria-label={t('AI 接口模式', 'AI Provider')}>
              {AI_MODES.map((opt) => {
                const active = ai.mode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      actions.setAiMode(opt.value);
                      setAiTestState({ kind: 'idle' });
                    }}
                    className={cn(
                      'press inline-flex h-9 shrink-0 items-center justify-center rounded-xl px-3 text-caption font-medium transition-colors',
                      active
                        ? 'bg-ink-900 text-white shadow-hairline'
                        : 'bg-paper-deep text-ink-600 hover:bg-black/[0.06] hover:text-ink-900',
                    )}
                  >
                    {opt.value === 'local' ? t('本地', 'Local') : opt.label}
                  </button>
                );
              })}
            </div>
            {ai.mode !== 'local' ? (
              (() => {
                const preset = providerPresetOf(ai.mode);
                return (
                  <div className="mt-3 space-y-2.5 rounded-xl bg-paper-deep/70 p-3">
                    <p data-explain="" className="text-micro leading-snug text-ink-500">
                      {preset.description}
                    </p>

                    <label htmlFor="settings-ai-key" className="block">
                      <span className="mb-1 block text-micro text-ink-500">
                        {ai.mode === 'ollama' ? t('API Key（本地 Ollama 可留空）', 'API Key (optional for Ollama)') : 'API Key'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Input
                          id="settings-ai-key"
                          type={showApiKey ? 'text' : 'password'}
                          value={ai.apiKey}
                          placeholder={preset.keyPlaceholder}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(event) => {
                            actions.setAiKey(event.target.value);
                            setAiTestState({ kind: 'idle' });
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setShowApiKey((v) => !v)}
                          aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                          className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface text-ink-500 hover:text-ink-900"
                        >
                          <Icon name="eye" className="h-4 w-4" />
                        </button>
                      </div>
                    </label>

                    <label htmlFor="settings-ai-baseurl" className="block">
                      <span className="mb-1 block text-micro text-ink-500">
                        {concise ? '接口地址' : '接口地址（可选，留空走官方默认）'}
                      </span>
                      <Input
                        id="settings-ai-baseurl"
                        value={ai.baseUrl ?? ''}
                        placeholder={preset.defaultBaseUrl}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) => {
                          actions.setAiBaseUrl(event.target.value);
                          setAiTestState({ kind: 'idle' });
                        }}
                      />
                    </label>

                    <label htmlFor="settings-ai-model" className="block">
                      <span className="mb-1 block text-micro text-ink-500">模型</span>
                      <Input
                        id="settings-ai-model"
                        value={ai.model}
                        placeholder={preset.defaultModel}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) => {
                          actions.setAiModel(event.target.value);
                          setAiTestState({ kind: 'idle' });
                        }}
                      />
                    </label>

                    {preset.suggestedModels.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {preset.suggestedModels.map((modelName) => (
                          <button
                            key={modelName}
                            type="button"
                            onClick={() => {
                              actions.setAiModel(modelName);
                              setAiTestState({ kind: 'idle' });
                            }}
                            className={cn(
                              'press rounded-full px-2.5 py-0.5 font-mono text-[11px] transition-colors',
                              ai.model === modelName
                                ? 'bg-ink-900 text-white'
                                : 'border border-line bg-surface text-ink-600 hover:text-ink-900',
                            )}
                          >
                            {modelName}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <Button
                        variant="soft"
                        size="sm"
                        disabled={(ai.mode !== 'ollama' && !ai.apiKey.trim()) || aiTestState.kind === 'testing'}
                        onClick={async () => {
                          setAiTestState({ kind: 'testing' });
                          try {
                            const res = await testProviderConnection(ai);
                            setAiTestState({
                              kind: 'ok',
                              message: `连接成功 · ${res.latencyMs}ms`,
                            });
                          } catch (error) {
                            setAiTestState({
                              kind: 'error',
                              message: error instanceof Error ? error.message : String(error),
                            });
                          }
                        }}
                      >
                        {aiTestState.kind === 'testing' ? '测试中…' : '测试连通性'}
                      </Button>
                      {aiTestState.kind === 'ok' ? (
                        <span className="text-micro font-medium text-jade-700">{aiTestState.message}</span>
                      ) : aiTestState.kind === 'error' ? (
                        <span className="max-w-full break-words text-micro text-rose-600">
                          {aiTestState.message}
                        </span>
                      ) : (
                        <span data-explain="" className="text-micro text-ink-400">
                          失败时会自动回落本地引擎
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()
            ) : (
              <p data-explain="" className="mt-2 text-micro leading-snug text-ink-400">
                {AI_PROVIDER_PRESETS.local.description}
              </p>
            )}

            {/* Notion AI 风格自定义写作与回答偏好（全局生效于对话 + 文档内联 AI） */}
            <div className="mt-3 border-t border-line-soft pt-3">
              <label htmlFor="settings-ai-instructions" className="block">
                <span className="mb-1 flex items-center justify-between text-micro text-ink-500">
                  <span>{concise ? '自定义偏好' : '自定义偏好（Custom Instructions）'}</span>
                  <span className="font-mono text-[10px] text-ink-400">
                    {(ai.customInstructions ?? '').length}/600
                  </span>
                </span>
                <textarea
                  id="settings-ai-instructions"
                  rows={2}
                  maxLength={600}
                  value={ai.customInstructions ?? ''}
                  onChange={(event) => actions.setAiPrefs({ customInstructions: event.target.value })}
                  placeholder={
                    concise
                      ? '自定义偏好'
                      : '例如：优先用简洁要点回答、保留英文技术术语、偏向产品与架构视角…'
                  }
                  className="w-full resize-none rounded-xl border border-line bg-paper px-3 py-2 text-caption leading-5 text-ink-800 placeholder:text-ink-400 focus:border-accent-400 focus:bg-surface focus:outline-none"
                />
              </label>
              <p data-explain="" className="mt-1 text-micro text-ink-400">
                同时作用于「Lumir AI 对话」与「编辑器内联 AI」，让每次输出贴合你的思考习惯。各模型提供方的 Key 与模型会独立记忆，切换不丢失。
              </p>
            </div>

            {/* 混合语义检索（Hybrid RAG）向量索引 */}
            <div className="mt-3 border-t border-line-soft pt-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <span className="block text-body text-ink-800">{t('混合语义检索 (Vector RAG)', 'Hybrid Semantic Search')}</span>
                  <span data-explain="" className="mt-0.5 block text-micro text-ink-400">
                    {vectorStats.ready
                      ? `已索引 ${vectorStats.indexedCards}/${vectorStats.totalCards} 张 · 待更新 ${vectorStats.staleCards}`
                      : t('开启后使用 Embedding API 增强相关推荐与 AI 检索', 'Enable embeddings for semantic search & related notes')}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(ai.embeddingEnabled)}
                  onClick={() => actions.setAiPrefs({ embeddingEnabled: !ai.embeddingEnabled })}
                  className={cn(
                    'press relative h-7 w-12 shrink-0 rounded-full transition-colors',
                    ai.embeddingEnabled ? 'bg-accent-600' : 'bg-ink-200',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                      ai.embeddingEnabled ? 'left-[22px]' : 'left-0.5',
                    )}
                  />
                </button>
              </div>
              {ai.embeddingEnabled ? (
                <div className="mt-2.5 space-y-2 rounded-xl bg-paper-deep/70 p-3">
                  <label className="block">
                    <span className="mb-1 block text-micro text-ink-500">Embedding 模型</span>
                    <Input
                      value={ai.embeddingModel ?? ''}
                      placeholder="text-embedding-3-small / bge-m3"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => actions.setAiPrefs({ embeddingModel: e.target.value })}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-micro text-ink-500">Embedding 接口地址（可选）</span>
                    <Input
                      value={ai.embeddingBaseUrl ?? ''}
                      placeholder="留空复用当前 AI 接口地址"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => actions.setAiPrefs({ embeddingBaseUrl: e.target.value })}
                    />
                  </label>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <Button
                      variant="soft"
                      size="sm"
                      disabled={embeddingBusy || !vectorStats.ready}
                      onClick={() => void handleBuildVectorIndex()}
                    >
                      {embeddingBusy && embeddingProgress
                        ? `索引中 ${embeddingProgress.done}/${embeddingProgress.total}…`
                        : vectorStats.staleCards > 0
                          ? `构建 / 刷新索引 (${vectorStats.staleCards})`
                          : '刷新向量索引'}
                    </Button>
                    {vectorStats.model ? (
                      <span className="font-mono text-[10.5px] text-ink-400">{vectorStats.model}</span>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </Group>

        {/* ----------------------------------------------------------------
            5. 关于
           ---------------------------------------------------------------- */}
        <Group title={t('关于', 'About')}>
          <div className="flex items-center gap-3 px-3.5 py-3">
            <BrandMark className="h-9 w-9 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-body font-semibold text-ink-900">Lumir</p>
              <p className="mt-0.5 text-micro text-ink-400">把灵光一闪长成知识体系的本地笔记与白板工作台</p>
            </div>
            <span className="shrink-0 font-mono text-caption tabular-nums text-ink-400">v2.1.0</span>
          </div>
          {!concise ? (
            <>
              <SettingsRow title="架构" hint="本地优先 · 主库唯一归属 · 视图多态投影 · 行内 #标签" />
              <SettingsRow title="导航" hint="卡片 / 视图 / 我的 —— 空间结构与个人复盘解耦" />
            </>
          ) : null}
        </Group>

        <p data-explain="" className="px-6 pb-8 pt-6 text-center text-micro leading-relaxed text-ink-400">
          这份数据没有云端副本：备份、导出与导入都只在这台设备上完成。
        </p>
        {concise ? <div className="h-8" /> : null}
        </>
        )}
      </div>
    </div>
  );
}