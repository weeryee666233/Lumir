/**
 * 桌面端偏好设置弹窗（双栏布局：左侧分类导航 200px + 右侧设置面板）。
 *
 * 彻底移除手机端的全屏二级路由、左上角返回箭头与左缘右滑手势（useEdgeSwipeBack），
 * 按原生桌面软件（macOS / Windows Preferences）组织五大分区：
 * 1. 通用与外观（简洁模式 / 字体 / 默认新建位置）
 * 2. Lumir AI（模型提供方 / API Key / Base URL / 模型 / 连通性测试 / 自定义偏好）
 * 3. 主库与视图（内联重命名 / 展开视图管理 / 新建与删除）
 * 4. 本地存储与备份（存储状态 / 统计 / 导入导出 / JSON 备份 / 重置与清空）
 * 5. 快捷键与关于（完整桌面快捷键一览 + 版本信息）
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp, useConciseMode, type SettingsSection } from '@/app/store';
import { BrandMark } from '@/components/BrandMark';
import { Icon, type IconName } from '@/components/Icon';
import { Button, EmptyState, IconButton, Input, Segmented, cn, type SegmentedOption } from '@/components/ui';
import { useI18n } from '@/i18n';
import { isModuleEnabled } from '@lumir/core/domain/modules';
import {
  getActiveGeneralSettingsActions,
  getExtensionsByGroup,
  hasAnyInstalledExtension,
  isExtensionActive,
} from '@/extension-host/registry';
import type { DesktopExtension } from '@/extension-host/types';
import {
  selectLibrary,
  selectStats,
  selectTrashedCards,
  selectTrashedCount,
} from '@lumir/core/domain/selectors';
import { AI_PROVIDER_PRESETS, isRemoteAiConfigured, providerPresetOf, testProviderConnection } from '@lumir/core/ai/providers';
import { getVectorIndexStats, indexCardsEmbeddings } from '@lumir/core/ai/embeddings';
import {
  cardLabel,
  isNoteCard,
  type AiPrefs,
  type AppLanguage,
  type CaptureTarget,
  type EditorFontSize,
  type FontMode,
  type HeadingFontSize,
  type ReadingWidth,
  type SidebarExtensionFlag,
  type UiMode,
} from '@lumir/core/domain/types';
import { dayKeyOfTimestamp, formatReadableDate, timeOfTimestamp } from '@lumir/core/lib/date';
import { MOD_ENTER, modShiftShortcut, modShortcut } from '@lumir/core/lib/platform';
import { VaultSyncPanel } from './VaultSyncPanel';
import { McpSettingsPanel } from './McpSettingsPanel';
import { ThemeDropdownControl } from './ThemeManager';

const FALLBACK_AI: AiPrefs = { mode: 'local', apiKey: '', model: 'deepseek-chat', baseUrl: '' };

const AI_MODES: Array<SegmentedOption<AiPrefs['mode']>> = [
  { value: 'local', label: '本地引擎' },
  { value: 'ollama', label: 'Ollama' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'claude', label: 'Claude' },
  { value: 'deepseek', label: 'DeepSeek' },
];

const LANGUAGE_OPTIONS: Array<SegmentedOption<AppLanguage>> = [
  { value: 'zh', label: '简体中文' },
  { value: 'en', label: 'English' },
];

const FONT_MODES: Array<SegmentedOption<FontMode>> = [
  { value: 'system', label: '跟随系统' },
  { value: 'crystal', label: '内置字体' },
  { value: 'serif', label: '书卷衬线' },
];

const EDITOR_FONT_SIZES: Array<SegmentedOption<EditorFontSize>> = [
  { value: 'sm', label: '紧凑' },
  { value: 'md', label: '标准' },
  { value: 'lg', label: '宽松' },
];

const HEADING_FONT_SIZES: Array<SegmentedOption<HeadingFontSize>> = [
  { value: 'sm', label: '紧凑' },
  { value: 'md', label: '标准' },
  { value: 'lg', label: '偏大' },
];

const READING_WIDTHS: Array<SegmentedOption<ReadingWidth>> = [
  { value: 'narrow', label: '窄栏' },
  { value: 'standard', label: '标准' },
  { value: 'wide', label: '宽屏' },
];

const UI_MODES: Array<SegmentedOption<UiMode>> = [
  { value: 'standard', label: '标准' },
  { value: 'concise', label: '简洁' },
];

const CAPTURE_TARGETS: Array<SegmentedOption<CaptureTarget>> = [
  { value: 'vault', label: '当前主库' },
  { value: 'inbox', label: '收集箱' },
];

type ConfirmAction = 'starter' | 'reset' | 'clear' | 'emptyTrash' | null;

const NAV_ITEMS: Array<{ id: SettingsSection; label: string; icon: IconName }> = [
  { id: 'general', label: '通用与外观', icon: 'settings' },
  { id: 'extensions', label: '功能扩展', icon: 'puzzle' },
  { id: 'ai', label: 'Lumir AI', icon: 'sparkles' },
  { id: 'mcp', label: 'MCP 外部操控', icon: 'plug' },
  { id: 'trash', label: '回收站', icon: 'trash' },
  { id: 'storage', label: '本地存储与备份', icon: 'database' },
  { id: 'shortcuts', label: '快捷键与关于', icon: 'keyboard' },
];

function SettingRow({
  label,
  description,
  control,
}: {
  label: string;
  description?: string;
  control: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2.5 py-3.5 sm:flex-nowrap">
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink-900">{label}</p>
        {description ? (
          <p data-explain="" className="mt-0.5 text-[11.5px] leading-relaxed text-ink-400">
            {description}
          </p>
        ) : null}
      </div>
      <div className="shrink-0 pt-0.5">{control}</div>
    </div>
  );
}

export function SettingsPage() {
  const { state, actions, view } = useApp();
  const { lang, t, setLanguage } = useI18n();
  const concise = useConciseMode();
  const open = state.ui.settingsOpen;
  const stats = selectStats(state.db);
  const ai = state.db.prefs.ai ?? FALLBACK_AI;

  const [section, setSection] = useState<SettingsSection>(state.ui.settingsSection ?? 'general');
  const [extensionsSubmenu, setExtensionsSubmenu] = useState<'custom_card_studio' | null>(null);
  const [pending, setPending] = useState<ConfirmAction>(null);
  const [confirmPurgeId, setConfirmPurgeId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const [trashQuery, setTrashQuery] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [aiTestState, setAiTestState] = useState<
    | { kind: 'idle' }
    | { kind: 'testing' }
    | { kind: 'ok'; message: string }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });
  const [embedState, setEmbedState] = useState<{
    busy: boolean;
    message: string | null;
    error: boolean;
    tick: number;
  }>({ busy: false, message: null, error: false, tick: 0 });

  const trashedCount = useMemo(() => selectTrashedCount(state.db), [state.db]);
  const trashedCards = useMemo(() => selectTrashedCards(state.db), [state.db]);
  const filteredTrashed = useMemo(() => {
    const q = trashQuery.trim().toLowerCase();
    if (!q) return trashedCards;
    return trashedCards.filter((card) => {
      const title = cardLabel(card).toLowerCase();
      const body = isNoteCard(card) ? card.payload.text.toLowerCase() : '';
      return title.includes(q) || body.includes(q);
    });
  }, [trashedCards, trashQuery]);

  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  useEffect(() => () => clearConfirmTimer(), []);

  useEffect(() => {
    if (open) {
      setSection(state.ui.settingsSection ?? 'general');
      setExtensionsSubmenu(null);
      setConfirmPurgeId(null);
      return;
    }
    clearConfirmTimer();
    setExtensionsSubmenu(null);
    setPending(null);
    setConfirmPurgeId(null);
    setTrashQuery('');
  }, [open, state.ui.settingsSection]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[data-theme-overlay="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (section === 'extensions' && extensionsSubmenu !== null) {
        setExtensionsSubmenu(null);
        return;
      }
      actions.closeSettings();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [actions, open, section, extensionsSubmenu]);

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
    }, 8000);
  };

  if (!open) return null;

  const savingText =
    state.ui.saving === 'saving'
      ? t('正在保存…', 'Saving…')
      : state.ui.saving === 'error'
        ? t('写入失败', 'Save error')
        : state.ui.saving === 'saved'
          ? t('已保存到本机', 'Saved locally')
          : t('本地存储已就绪', 'Local storage ready');
  const savingTone =
    state.ui.saving === 'error'
      ? 'text-rose-600'
      : state.ui.saving === 'saving'
        ? 'text-ink-500'
        : state.ui.fallbackReason
          ? 'text-amber-700'
          : 'text-jade-700';
  const savingDot =
    state.ui.saving === 'error'
      ? 'bg-rose-500'
      : state.ui.saving === 'saving'
        ? 'animate-pulse-dot bg-accent-500'
        : state.ui.fallbackReason
          ? 'bg-amber-500'
          : 'bg-jade-500';

  const currentNav = NAV_ITEMS.find((item) => item.id === section) ?? NAV_ITEMS[0];

  const fontOptions: Array<SegmentedOption<FontMode>> = useMemo(
    () =>
      lang === 'en'
        ? [
            { value: 'system', label: 'System' },
            { value: 'crystal', label: 'Sans' },
            { value: 'serif', label: 'Serif' },
          ]
        : FONT_MODES,
    [lang],
  );
  const editorSizeOptions: Array<SegmentedOption<EditorFontSize>> = useMemo(
    () =>
      lang === 'en'
        ? [
            { value: 'sm', label: 'Small' },
            { value: 'md', label: 'Medium' },
            { value: 'lg', label: 'Large' },
          ]
        : EDITOR_FONT_SIZES,
    [lang],
  );
  const headingSizeOptions: Array<SegmentedOption<HeadingFontSize>> = useMemo(
    () =>
      lang === 'en'
        ? [
            { value: 'sm', label: 'Compact' },
            { value: 'md', label: 'Medium' },
            { value: 'lg', label: 'Large' },
          ]
        : HEADING_FONT_SIZES,
    [lang],
  );
  const widthOptions: Array<SegmentedOption<ReadingWidth>> = useMemo(
    () =>
      lang === 'en'
        ? [
            { value: 'narrow', label: 'Narrow' },
            { value: 'standard', label: 'Standard' },
            { value: 'wide', label: 'Wide' },
          ]
        : READING_WIDTHS,
    [lang],
  );
  const uiModeOptions: Array<SegmentedOption<UiMode>> = useMemo(
    () =>
      lang === 'en'
        ? [
            { value: 'standard', label: 'Standard' },
            { value: 'concise', label: 'Concise' },
          ]
        : UI_MODES,
    [lang],
  );
  const captureTargetOptions: Array<SegmentedOption<CaptureTarget>> = useMemo(
    () =>
      lang === 'en'
        ? [
            { value: 'vault', label: 'Current Library' },
            { value: 'inbox', label: 'Inbox' },
          ]
        : CAPTURE_TARGETS,
    [lang],
  );

  const shortcuts: Array<{ keys: string; desc: string }> = [
    { keys: modShortcut('K'), desc: t('打开全局命令与搜索面板（支持 tag:/lib:/is: 高级检索）', 'Open global command palette & search') },
    { keys: modShortcut('N'), desc: t('呼出随手记快速记录弹窗', 'Open quick capture modal') },
    { keys: MOD_ENTER, desc: t('在随手记或行内输入框中提交保存', 'Submit quick capture or inline edit') },
    { keys: modShortcut('Z'), desc: t('全局撤销上一步内容变更', 'Undo last change') },
    { keys: modShiftShortcut('Z'), desc: t('全局重做已撤销的内容变更', 'Redo last undone change') },
    { keys: modShortcut('F'), desc: t('在文档编辑器或 PDF 阅读器内全文检索', 'Find inside note editor or PDF reader') },
    { keys: modShortcut('J'), desc: t('直达右侧伴随栏「Lumir AI」并聚焦输入', 'Open Lumir AI side pane') },
    { keys: modShiftShortcut('J'), desc: t('在文档编辑器内呼出内联 AI 写作条', 'Open inline AI assistant in editor') },
    { keys: modShiftShortcut('L'), desc: t('开启 / 关闭双栏灵活分屏对照', 'Toggle flexible workspace split view') },
    { keys: modShortcut('.'), desc: t('折叠 / 展开右侧统一伴随栏', 'Toggle right inspector dock') },
    { keys: modShortcut('\\'), desc: t('折叠 / 展开左侧空间侧边栏', 'Toggle left sidebar') },
    { keys: `${modShortcut('[')} / ${modShortcut(']')}`, desc: t('导航历史后退 / 前进', 'Navigate back / forward') },
    { keys: 'Alt + D', desc: t('打开 / 创建今日日记', 'Open or create today’s daily note') },
    { keys: 'Alt + Shift + S', desc: t('互换主工作区分屏窗格', 'Swap split workspace panes') },
    { keys: t('Alt + 单击', 'Alt + Click'), desc: t('全场景统一：强制在右侧伴随栏预览卡片', 'Open any card in right side pane') },
    { keys: modShortcut(','), desc: t('打开 / 关闭偏好设置', 'Open / close Preferences') },
    { keys: modShortcut('S'), desc: t('在文档编辑器中立即保存', 'Save document immediately') },
    { keys: 'Esc', desc: t('由外到内逐层关闭弹窗、筛选或取消多选', 'Close overlays, filters, or clear selection') },
  ];

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-6"
      data-settings-page="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('偏好设置', 'Settings')}
    >
      <button
        type="button"
        aria-label="关闭设置"
        onClick={actions.closeSettings}
        className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[2px]"
      />

      <div className="animate-dialog-in relative z-10 flex h-[min(86vh,660px)] w-[min(860px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-dialog sm:flex-row">
        {/* 左侧分类导航栏 */}
        <aside
          aria-label={t('设置分类', 'Settings categories')}
          className="flex shrink-0 flex-col border-b border-line bg-paper-deep/75 p-2.5 select-none sm:w-[200px] sm:border-r sm:border-b-0 sm:p-3"
        >
          <div className="hidden px-2 pb-3 pt-1 sm:block">
            <h1 className="text-[14px] font-semibold tracking-[-0.015em] text-ink-950">
              {t('偏好设置', 'Preferences')}
            </h1>
            <p className="mt-0.5 text-[11px] text-ink-400">
              {t('本地优先 · 只存本机', 'Local-first · On your device')}
            </p>
          </div>

          <nav className="no-scrollbar flex flex-row gap-1 overflow-x-auto sm:flex-1 sm:flex-col sm:gap-0.5 sm:overflow-visible">
            {NAV_ITEMS.filter((item) => item.id !== 'extensions' || hasAnyInstalledExtension()).map((item) => {
              const active = section === item.id;
              const navLabel =
                lang === 'en'
                  ? (
                      {
                        general: 'General',
                        extensions: 'Extensions',
                        ai: 'Lumir AI',
                        mcp: 'MCP Control',
                        trash: 'Trash',
                        storage: 'Storage & Backup',
                        shortcuts: 'Shortcuts & About',
                      } as Record<SettingsSection, string>
                    )[item.id]
                  : item.label;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    setExtensionsSubmenu(null);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'press flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-[12.5px] transition-colors',
                    active
                      ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                      : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
                  )}
                >
                  <Icon
                    name={item.icon}
                    className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-accent-600' : 'text-ink-400')}
                  />
                  <span className="min-w-0 flex-1 truncate">{navLabel}</span>
                  {item.id === 'trash' && trashedCount > 0 ? (
                    <span className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-500">
                      {trashedCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div className="mt-auto hidden border-t border-line-soft px-2 pt-2.5 text-[11px] text-ink-400 sm:block">
            <span className={cn('inline-flex items-center gap-1.5 font-medium', savingTone)}>
              <span className={cn('h-1.5 w-1.5 rounded-full', savingDot)} />
              {savingText}
            </span>
          </div>
        </aside>

        {/* 右侧设置内容区 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface">
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-line-soft px-4 sm:px-6">
            {section === 'extensions' && extensionsSubmenu === 'custom_card_studio' ? (
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setExtensionsSubmenu(null)}
                  className="press inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12.5px] font-medium text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
                >
                  <Icon name="chevronLeft" className="h-3.5 w-3.5" />
                  <span>{t('功能扩展', 'Extensions')}</span>
                </button>
                <span className="text-ink-300" aria-hidden="true">/</span>
                <h2 className="truncate text-[14.5px] font-semibold text-ink-950">
                  {t('自定义卡片工坊', 'Custom Card Studio')}
                </h2>
              </div>
            ) : (
              <h2 className="text-[14.5px] font-semibold text-ink-950">
                {lang === 'en'
                  ? (
                      {
                        general: 'General & Appearance',
                        extensions: 'Extensions',
                        ai: 'Lumir AI',
                        mcp: 'MCP External Control',
                        trash: 'Trash',
                        storage: 'Local Storage & Backup',
                        shortcuts: 'Shortcuts & About',
                      } as Record<SettingsSection, string>
                    )[currentNav.id]
                  : currentNav.label}
              </h2>
            )}
            <IconButton label={t('关闭设置 (Esc)', 'Close Settings (Esc)')} size="xs" onClick={actions.closeSettings}>
              <Icon name="close" className="h-4 w-4" />
            </IconButton>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6" data-settings-scroll="true">
            {section === 'general' ? (
              <div className="divide-y divide-line-soft">
                <SettingRow
                  label={t('界面语言 / Language', 'Language / 界面语言')}
                  description={t(
                    '切换工作台菜单、提示语与编辑器工具栏语言（默认简体中文）。',
                    'Switch workspace UI, labels, and editor locale.',
                  )}
                  control={
                    <Segmented
                      options={LANGUAGE_OPTIONS}
                      value={lang}
                      onChange={setLanguage}
                      ariaLabel={t('界面语言', 'UI Language')}
                    />
                  }
                />

                <SettingRow
                  label={t('外观主题', 'Appearance Theme')}
                  description={t(
                    '解耦式主题引擎：支持经典纸墨、液态玻璃、Everforest / Tokyo Night / Catppuccin / Nord 等 VS Code 经典主题，以及自定义配色与 JSON 导入。',
                    'Decoupled theme engine: Classic paper, Liquid Glass, VS Code themes (Everforest, Tokyo Night, Catppuccin, Nord…), plus custom palettes & VS Code JSON import.',
                  )}
                  control={<ThemeDropdownControl />}
                />

                <SettingRow
                  label={t('显示字体', 'Display Font')}
                  description={t(
                    '「跟随系统」采用本机 UI 字体；「内置字体」使用 Inter + JetBrains Mono；「书卷衬线」适合长文精读。',
                    'System UI font, Inter + JetBrains Mono, or bookish serif.',
                  )}
                  control={
                    <Segmented
                      options={fontOptions}
                      value={state.db.prefs.fontMode ?? 'system'}
                      onChange={actions.setFontMode}
                      ariaLabel={t('字体模式', 'Font Mode')}
                    />
                  }
                />

                <SettingRow
                  label={t('正文编辑字号', 'Editor Font Size')}
                  description={t(
                    '实时调整文档编辑器正文大小（15px / 16.5px / 18px）。',
                    'Adjust editor body font size (15px / 16.5px / 18px).',
                  )}
                  control={
                    <Segmented
                      options={editorSizeOptions}
                      value={state.db.prefs.editorFontSize ?? 'md'}
                      onChange={actions.setEditorFontSize}
                      ariaLabel={t('正文编辑字号', 'Editor Font Size')}
                    />
                  }
                />

                {/* 标题样式分组：标题居中 / 标题字号 / 彩色标题 + 实时预览 */}
                <div className="py-3.5" data-settings-heading-style="true">
                  <div className="mb-2.5">
                    <p className="text-[13px] font-medium text-ink-900">{t('标题样式', 'Heading Style')}</p>
                    <p data-explain="" className="mt-0.5 text-[11.5px] leading-relaxed text-ink-400">
                      {t(
                        '统一设置文档主标题与各级正文标题（H1–H6）的居中对齐、字号比例与彩色层级。',
                        'Customize document title & H1-H6 alignment, scale, and colors.',
                      )}
                    </p>
                  </div>

                  {(() => {
                    const headingCentered = (state.db.prefs.headingAlign ?? 'left') === 'center';
                    const headingSize = state.db.prefs.headingFontSize ?? 'md';
                    const colorfulHeadings = state.db.prefs.colorfulHeadings === true;
                    const previewSizes =
                      headingSize === 'sm'
                        ? { h1: '15px', h2: '13.5px', h3: '12.5px' }
                        : headingSize === 'lg'
                          ? { h1: '20px', h2: '16.5px', h3: '14.5px' }
                          : { h1: '17px', h2: '14.5px', h3: '13px' };

                    return (
                      <div className="overflow-hidden rounded-xl border border-line bg-paper/50">
                        <div className="divide-y divide-line-soft px-3.5">
                          <div className="flex items-center justify-between gap-4 py-2.5">
                            <div className="min-w-0 flex-1">
                              <p className="text-[12.5px] font-medium text-ink-800">{t('标题居中', 'Center Headings')}</p>
                              <p data-explain="" className="mt-0.5 text-[11px] text-ink-400">
                                {t('将文档主标题与正文 H1–H6 标题居中显示', 'Center document title and H1-H6 headings')}
                              </p>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={headingCentered}
                              aria-label={t('标题居中', 'Center Headings')}
                              onClick={() => actions.setHeadingAlign(headingCentered ? 'left' : 'center')}
                              className={cn(
                                'press relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors',
                                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
                                headingCentered ? 'bg-accent-600' : 'bg-ink-300/60',
                              )}
                            >
                              <span
                                className={cn(
                                  'pointer-events-none block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform',
                                  headingCentered ? 'translate-x-[18px]' : 'translate-x-[2px]',
                                )}
                              />
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-4 py-2.5">
                            <div className="min-w-0 flex-1">
                              <p className="text-[12.5px] font-medium text-ink-800">{t('标题字号', 'Heading Size')}</p>
                              <p data-explain="" className="mt-0.5 text-[11px] text-ink-400">
                                {t('按比例调节主标题与各级标题大小', 'Scale document and section headings')}
                              </p>
                            </div>
                            <Segmented
                              options={headingSizeOptions}
                              value={headingSize}
                              onChange={actions.setHeadingFontSize}
                              ariaLabel={t('标题字号', 'Heading Size')}
                              size="sm"
                            />
                          </div>

                          <div className="flex items-center justify-between gap-4 py-2.5">
                            <div className="min-w-0 flex-1">
                              <p className="text-[12.5px] font-medium text-ink-800">{t('彩色标题', 'Colorful Headings')}</p>
                              <p data-explain="" className="mt-0.5 text-[11px] text-ink-400">
                                {t('为 H1–H6 自动分配低饱和主题色，层次一目了然', 'Apply subtle accent tones across H1-H6 levels')}
                              </p>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={colorfulHeadings}
                              aria-label={t('彩色标题', 'Colorful Headings')}
                              onClick={() => actions.setColorfulHeadings(!colorfulHeadings)}
                              className={cn(
                                'press relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors',
                                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
                                colorfulHeadings ? 'bg-accent-600' : 'bg-ink-300/60',
                              )}
                            >
                              <span
                                className={cn(
                                  'pointer-events-none block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform',
                                  colorfulHeadings ? 'translate-x-[18px]' : 'translate-x-[2px]',
                                )}
                              />
                            </button>
                          </div>
                        </div>

                        {/* 标题样式实时效果预览 */}
                        <div className="space-y-1 border-t border-line-soft bg-surface/85 px-4 py-3">
                          <div
                            style={{
                              fontSize: previewSizes.h1,
                              color: colorfulHeadings ? 'var(--lumir-heading-c1)' : 'var(--color-ink-950)',
                              textAlign: headingCentered ? 'center' : 'left',
                            }}
                            className="font-bold leading-snug tracking-tight transition-all"
                          >
                            一级标题 · 知识卡片主题
                          </div>
                          <div
                            style={{
                              fontSize: previewSizes.h2,
                              color: colorfulHeadings ? 'var(--lumir-heading-c2)' : 'var(--color-ink-900)',
                              textAlign: headingCentered ? 'center' : 'left',
                            }}
                            className="font-semibold leading-snug transition-all"
                          >
                            二级标题 · 核心论点拆解
                          </div>
                          <div
                            style={{
                              fontSize: previewSizes.h3,
                              color: colorfulHeadings ? 'var(--lumir-heading-c3)' : 'var(--color-ink-800)',
                              textAlign: headingCentered ? 'center' : 'left',
                            }}
                            className="font-semibold leading-snug transition-all"
                          >
                            三级标题 · 细节与补充
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <SettingRow
                  label={t('阅读与写作版宽', 'Reading Width')}
                  description={t(
                    '控制卡片流与全屏文档编辑器的行宽，兼顾专注阅读与宽屏对照。',
                    'Line width for note streams and full-page editor.',
                  )}
                  control={
                    <Segmented
                      options={widthOptions}
                      value={state.db.prefs.readingWidth ?? 'standard'}
                      onChange={actions.setReadingWidth}
                      ariaLabel={t('阅读版宽', 'Reading Width')}
                    />
                  }
                />

                <SettingRow
                  label={t('界面密度与说明', 'UI Density')}
                  description={t(
                    '简洁模式会隐藏全应用的说明、引导与副标题，只保留核心内容与操作。',
                    'Concise mode hides helper hints and subtitles across the app.',
                  )}
                  control={
                    <Segmented
                      options={uiModeOptions}
                      value={state.db.prefs.uiMode ?? 'standard'}
                      onChange={actions.setUiMode}
                      ariaLabel={t('界面模式', 'UI Mode')}
                    />
                  }
                />

                <SettingRow
                  label={t('随手记默认落点', 'Default Capture Target')}
                  description={t(
                    '决定新建速记卡片的默认归属：跟随当前浏览主库，或统一进入「收集箱」。',
                    'Save new quick captures into the active library or Inbox.',
                  )}
                  control={
                    <Segmented
                      options={captureTargetOptions}
                      value={state.db.prefs.captureTarget ?? 'vault'}
                      onChange={actions.setCaptureTarget}
                      ariaLabel={t('默认新建位置', 'Default Capture Target')}
                    />
                  }
                />

                {getActiveGeneralSettingsActions({
                  state,
                  actions,
                  lang,
                  t,
                }).map((item) => (
                  <SettingRow
                    key={item.id}
                    label={item.label}
                    description={item.description}
                    control={
                      <Button variant="outline" size="xs" onClick={item.onClick}>
                        {item.buttonLabel}
                      </Button>
                    }
                  />
                ))}

                <div className="py-3.5">
                  <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-paper/45">
                    {(
                      [
                        {
                          flag: 'showNotesInSidebarTree' as SidebarExtensionFlag,
                          name: t('侧栏树内展开单篇笔记', 'Show Notes in Tree'),
                          desc: t('默认仅展示文件夹与空间视图；开启后可在目录树中直接展开每篇笔记。', 'Display individual notes inside folders in the sidebar tree.'),
                          enabled: state.db.prefs.showNotesInSidebarTree === true,
                        },
                      ] as const
                    ).map((pref) => (
                      <div key={pref.flag} className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="text-[12.5px] font-medium text-ink-800">{pref.name}</p>
                          <p data-explain="" className="mt-0.5 text-[11px] text-ink-400">
                            {pref.desc}
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={pref.enabled}
                          aria-label={pref.name}
                          onClick={() => actions.setExtensionFlag(pref.flag, !pref.enabled)}
                          className={cn(
                            'press relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
                            pref.enabled ? 'bg-accent-600' : 'bg-ink-300/60',
                          )}
                        >
                          <span
                            className={cn(
                              'pointer-events-none block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform',
                              pref.enabled ? 'translate-x-[18px]' : 'translate-x-[2px]',
                            )}
                          />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}

            {section === 'extensions' && extensionsSubmenu === null ? (
              (() => {
                const toggleExt = (ext: DesktopExtension, nextEnabled: boolean) => {
                  if (ext.prefKey.kind === 'module') {
                    actions.setModuleEnabled(ext.prefKey.moduleId, nextEnabled);
                  } else {
                    actions.setExtensionFlag(ext.prefKey.flag, nextEnabled);
                  }
                };
                const quickToolExts = getExtensionsByGroup('quick_tools');
                const workspaceExts = getExtensionsByGroup('workspace');
                const studioMainExts = getExtensionsByGroup('custom_studio_main');
                const studioWidgetExts = getExtensionsByGroup('custom_studio_widget');
                const toolbarAiEnabled = isModuleEnabled(state.db.prefs, 'toolbar_ai');

                return (
                  <div className="space-y-5">
                    <section aria-label={t('快捷工具', 'Quick tools')}>
                      <h3 className="mb-2 text-[12px] font-medium text-ink-500">{t('快捷工具', 'Quick tools')}</h3>
                      <div className="divide-y divide-line-soft">
                        {quickToolExts.map((ext) => {
                          const enabled = isExtensionActive(state.db.prefs, ext);
                          const label = t(ext.name.zh, ext.name.en);
                          return (
                            <button
                              key={ext.id}
                              type="button"
                              role="switch"
                              aria-label={label}
                              aria-checked={enabled}
                              data-module-row={ext.id}
                              onClick={() => toggleExt(ext, !enabled)}
                              className="flex min-h-12 w-full items-center justify-between gap-4 px-1 py-2.5 text-left hover:bg-paper-deep/60"
                            >
                              <span>
                                <span className="block text-[13px] font-medium text-ink-900">{label}</span>
                                <span data-explain="" className="mt-0.5 block text-[11.5px] text-ink-400">
                                  {t(ext.description.zh, ext.description.en)}
                                </span>
                              </span>
                              <span
                                aria-hidden="true"
                                className={cn(
                                  'flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
                                  enabled ? 'bg-accent-600' : 'bg-ink-300/60',
                                )}
                              >
                                <span
                                  className={cn(
                                    'h-4 w-4 rounded-full bg-white transition-transform',
                                    enabled ? 'translate-x-[18px]' : 'translate-x-[2px]',
                                  )}
                                />
                              </span>
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          role="switch"
                          aria-label={t('顶栏 AI 按钮', 'AI toolbar button')}
                          aria-checked={toolbarAiEnabled}
                          data-module-row="toolbar_ai"
                          onClick={() => actions.setModuleEnabled('toolbar_ai', !toolbarAiEnabled)}
                          className="flex min-h-12 w-full items-center justify-between gap-4 px-1 py-2.5 text-left hover:bg-paper-deep/60"
                        >
                          <span>
                            <span className="block text-[13px] font-medium text-ink-900">
                              {t('顶栏 AI 按钮', 'AI toolbar button')}
                            </span>
                            <span data-explain="" className="mt-0.5 block text-[11.5px] text-ink-400">
                              {t('仅控制顶栏按钮，其他 AI 入口不受影响', 'Other AI actions stay available')}
                            </span>
                          </span>
                          <span
                            aria-hidden="true"
                            className={cn(
                              'flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
                              toolbarAiEnabled ? 'bg-accent-600' : 'bg-ink-300/60',
                            )}
                          >
                            <span
                              className={cn(
                                'h-4 w-4 rounded-full bg-white transition-transform',
                                toolbarAiEnabled ? 'translate-x-[18px]' : 'translate-x-[2px]',
                              )}
                            />
                          </span>
                        </button>
                      </div>
                    </section>

                    {workspaceExts.length > 0 ? (
                      <div>
                        <div className="mb-2 flex items-center justify-between">
                          <h3 className="text-[12px] font-medium text-ink-500">
                            {t('工作台扩展（默认关闭）', 'Workspace Extensions')}
                          </h3>
                        </div>
                        <div className="divide-y divide-line-soft">
                          {workspaceExts.map((ext) => {
                            const enabled = isExtensionActive(state.db.prefs, ext);
                            const name = t(ext.name.zh, ext.name.en);
                            return (
                              <div key={ext.id} className="flex items-center justify-between gap-4 px-1 py-2.5">
                                <div className="flex min-w-0 flex-1 items-start gap-3">
                                  <div className="min-w-0 flex-1">
                                    <p className="text-[13px] font-medium text-ink-900">{name}</p>
                                    <p data-explain="" className="mt-0.5 text-[11.5px] leading-relaxed text-ink-400">
                                      {t(ext.description.zh, ext.description.en)}
                                    </p>
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                  {enabled && ext.onOpenFromSettings ? (
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      onClick={() => {
                                        actions.closeSettings();
                                        ext.onOpenFromSettings?.(actions);
                                      }}
                                    >
                                      {t('打开', 'Open')}
                                    </Button>
                                  ) : null}
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={enabled}
                                    aria-label={name}
                                    onClick={() => toggleExt(ext, !enabled)}
                                    className={cn(
                                      'press relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
                                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
                                      enabled ? 'bg-accent-600' : 'bg-ink-300/60',
                                    )}
                                  >
                                    <span
                                      className={cn(
                                        'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm transition-transform',
                                        enabled ? 'translate-x-[18px]' : 'translate-x-[2px]',
                                      )}
                                    />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {studioMainExts.length > 0 || studioWidgetExts.length > 0 ? (
                      (() => {
                        const studioEntry = studioMainExts[0];
                        const studioEnabled = studioEntry
                          ? isExtensionActive(state.db.prefs, studioEntry)
                          : false;
                        const widgetEnabledCount = studioWidgetExts.filter((i) =>
                          isExtensionActive(state.db.prefs, i),
                        ).length;
                        return (
                          <div>
                            <div className="mb-2 flex items-center justify-between">
                              <h3 className="text-[12px] font-medium text-ink-500">
                                {t('自定义卡片与组件', 'Custom Cards & Widgets')}
                              </h3>
                            </div>
                            <button
                              type="button"
                              data-module-submenu="custom_card_studio"
                              onClick={() => setExtensionsSubmenu('custom_card_studio')}
                              className="press flex w-full items-center justify-between gap-4 rounded-xl border border-line bg-paper/45 px-3.5 py-3 text-left transition-colors hover:border-accent-300/80 hover:bg-paper-deep/70"
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-3">
                                <span
                                  className={cn(
                                    'mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-colors',
                                    studioEnabled || widgetEnabledCount > 0
                                      ? 'border-accent-200 bg-accent-50 text-accent-600'
                                      : 'border-line bg-surface text-ink-400',
                                  )}
                                >
                                  <Icon name={studioEntry?.icon ?? 'puzzle'} className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="text-[13px] font-medium text-ink-900">
                                    {t('自定义卡片工坊', 'Custom Card Studio')}
                                  </p>
                                  <p data-explain="" className="mt-0.5 text-[11.5px] leading-relaxed text-ink-400">
                                    {t(
                                      '配置工坊开关与交互卡片组件（抽认卡、公式计算器、评估矩阵、显存测算）',
                                      'Configure the card studio and interactive card widgets',
                                    )}
                                  </p>
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span className="font-mono text-[11px] tabular-nums text-ink-400">
                                  {studioEnabled
                                    ? t(
                                        `工坊已开 · 组件 ${widgetEnabledCount}/${studioWidgetExts.length}`,
                                        `On · ${widgetEnabledCount}/${studioWidgetExts.length}`,
                                      )
                                    : t(
                                        `组件 ${widgetEnabledCount}/${studioWidgetExts.length}`,
                                        `Widgets ${widgetEnabledCount}/${studioWidgetExts.length}`,
                                      )}
                                </span>
                                <Icon name="chevronRight" className="h-4 w-4 text-ink-300" />
                              </div>
                            </button>
                          </div>
                        );
                      })()
                    ) : null}
                  </div>
                );
              })()
            ) : null}

            {section === 'extensions' && extensionsSubmenu === 'custom_card_studio' ? (
              <div className="space-y-5" data-settings-submenu="custom_card_studio">
                {(['custom_studio_main', 'custom_studio_widget'] as const).map((group) => {
                  const items = getExtensionsByGroup(group);
                  if (items.length === 0) return null;
                  const heading =
                    group === 'custom_studio_main'
                      ? t('工坊主开关', 'Studio')
                      : t('交互卡片组件', 'Interactive Card Widgets');
                  return (
                    <div key={group}>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-400">
                          {heading}
                        </h3>
                        {group === 'custom_studio_widget' ? (
                          <span className="font-mono text-[11px] tabular-nums text-ink-400">
                            {t(
                              `已开 ${items.filter((i) => isExtensionActive(state.db.prefs, i)).length} / ${items.length}`,
                              `${items.filter((i) => isExtensionActive(state.db.prefs, i)).length} / ${items.length} on`,
                            )}
                          </span>
                        ) : null}
                      </div>
                      <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-paper/45">
                        {items.map((ext) => {
                          const enabled = isExtensionActive(state.db.prefs, ext);
                          const name = t(ext.name.zh, ext.name.en);
                          return (
                            <div
                              key={ext.id}
                              data-module-row={ext.id}
                              className="flex items-center justify-between gap-4 px-3.5 py-3"
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-3">
                                <span
                                  className={cn(
                                    'mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-colors',
                                    enabled
                                      ? 'border-accent-200 bg-accent-50 text-accent-600'
                                      : 'border-line bg-surface text-ink-400',
                                  )}
                                >
                                  <Icon name={ext.icon} className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <p className="text-[13px] font-medium text-ink-900">{name}</p>
                                    {!ext.defaultEnabled ? (
                                      <span className="rounded bg-black/[0.045] px-1.5 py-px text-[10.5px] font-medium text-ink-500">
                                        {t('按需扩展', 'Optional')}
                                      </span>
                                    ) : null}
                                  </div>
                                  <p
                                    data-explain=""
                                    className="mt-0.5 text-[11.5px] leading-relaxed text-ink-400"
                                  >
                                    {t(ext.description.zh, ext.description.en)}
                                  </p>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                {ext.onOpenFromSettings && enabled ? (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() => {
                                      actions.closeSettings();
                                      ext.onOpenFromSettings?.(actions);
                                    }}
                                  >
                                    {t('打开', 'Open')}
                                  </Button>
                                ) : null}
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={enabled}
                                  aria-label={`${enabled ? '关闭' : '开启'}${name}`}
                                  onClick={() => {
                                    if (ext.prefKey.kind === 'module') {
                                      actions.setModuleEnabled(ext.prefKey.moduleId, !enabled);
                                    } else {
                                      actions.setExtensionFlag(ext.prefKey.flag, !enabled);
                                    }
                                  }}
                                  className={cn(
                                    'press relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors',
                                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
                                    enabled ? 'bg-accent-600' : 'bg-ink-300/60',
                                  )}
                                >
                                  <span
                                    className={cn(
                                      'pointer-events-none block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform',
                                      enabled ? 'translate-x-[18px]' : 'translate-x-[2px]',
                                    )}
                                  />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {group === 'custom_studio_widget' ? (
                        <p data-explain="" className="mt-2 px-1 text-[11.5px] leading-relaxed text-ink-400">
                          {t(
                            '关闭开关仅隐藏新建菜单与 ⌘K 入口，不会删除或隐藏已创建的交互卡数据。',
                            'Disabling hides creation entries without deleting existing interactive cards.',
                          )}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {section === 'ai' ? (
              <div className="space-y-5">
                <div>
                  <label className="mb-2 block text-[12.5px] font-medium text-ink-800">
                    模型提供方
                  </label>
                  <Segmented
                    options={AI_MODES}
                    value={ai.mode}
                    onChange={(nextMode) => {
                      actions.setAiMode(nextMode);
                      setAiTestState({ kind: 'idle' });
                    }}
                    ariaLabel="AI 接口模式"
                    size="sm"
                    className="w-full [&>button]:flex-1"
                  />
                  {ai.mode === 'local' ? (
                    <p data-explain="" className="mt-2.5 rounded-xl border border-line-soft bg-paper/70 px-3.5 py-2.5 text-[12px] leading-relaxed text-ink-500">
                      {AI_PROVIDER_PRESETS.local.description}
                    </p>
                  ) : (
                    (() => {
                      const preset = providerPresetOf(ai.mode);
                      return (
                        <div className="mt-3 space-y-3 rounded-xl border border-line-soft bg-paper/70 p-4">
                          <p data-explain="" className="text-[12px] leading-relaxed text-ink-500">
                            {preset.description}
                          </p>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label htmlFor="settings-ai-key" className="block sm:col-span-2">
                              <span className="mb-1 block text-[11.5px] font-medium text-ink-600">
                                {ai.mode === 'ollama' ? 'API Key（本地 Ollama 无需填写）' : 'API Key'}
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
                              <span className="mb-1 block text-[11.5px] font-medium text-ink-600">
                                {concise ? '接口地址' : '接口地址（留空用官方默认）'}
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
                              <span className="mb-1 block text-[11.5px] font-medium text-ink-600">模型名称</span>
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
                          </div>

                          {preset.suggestedModels.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] text-ink-400">常用模型：</span>
                              {preset.suggestedModels.map((modelName) => (
                                <button
                                  key={modelName}
                                  type="button"
                                  onClick={() => {
                                    actions.setAiModel(modelName);
                                    setAiTestState({ kind: 'idle' });
                                  }}
                                  className={cn(
                                    'press rounded-md px-2 py-0.5 font-mono text-[11px] transition-colors',
                                    ai.model === modelName
                                      ? 'bg-ink-900 text-white'
                                      : 'border border-line bg-surface text-ink-600 hover:border-line-strong hover:text-ink-900',
                                  )}
                                >
                                  {modelName}
                                </button>
                              ))}
                            </div>
                          ) : null}

                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!isRemoteAiConfigured(ai) || aiTestState.kind === 'testing'}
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
                              <span className="text-[12px] font-medium text-jade-700">{aiTestState.message}</span>
                            ) : aiTestState.kind === 'error' ? (
                              <span className="max-w-full break-words text-[12px] text-rose-600">
                                {aiTestState.message}
                              </span>
                            ) : (
                              <span data-explain="" className="text-[11.5px] text-ink-400">
                                API Key 仅存本机，导出备份时自动剔除；异常时回落本地引擎
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })()
                  )}
                </div>

                <div className="border-t border-line-soft pt-4">
                  <label htmlFor="settings-ai-instructions" className="block">
                    <span className="mb-1.5 flex items-center justify-between text-[12.5px] font-medium text-ink-800">
                      <span>{t(concise ? '自定义偏好' : '自定义写作与回答偏好', 'Custom Instructions')}</span>
                      <span className="font-mono text-[11px] text-ink-400">
                        {(ai.customInstructions ?? '').length}/600
                      </span>
                    </span>
                    <textarea
                      id="settings-ai-instructions"
                      rows={3}
                      maxLength={600}
                      value={ai.customInstructions ?? ''}
                      onChange={(event) => actions.setAiPrefs({ customInstructions: event.target.value })}
                      placeholder={
                        concise
                          ? '自定义偏好'
                          : '例如：优先用简洁要点回答、保留英文技术术语、偏向产品与架构视角…'
                      }
                      className="w-full resize-none rounded-lg border border-line bg-paper/60 px-3 py-2 text-[12.5px] leading-relaxed text-ink-800 placeholder:text-ink-400 focus:border-accent-400 focus:bg-surface focus:outline-none"
                    />
                  </label>
                  <p data-explain="" className="mt-1.5 text-[11.5px] text-ink-400">
                    同时作用于「Lumir AI 对话」与「文档内联 AI」。各模型提供方的 Key 与模型独立记忆，切换不丢失。
                  </p>
                </div>

                {/* 语义向量检索（Hybrid RAG） */}
                {(() => {
                  void embedState.tick;
                  const vecStats = getVectorIndexStats(state.db, ai);
                  const handleBuildIndex = async () => {
                    setEmbedState((prev) => ({ ...prev, busy: true, message: '正在构建向量索引…', error: false }));
                    try {
                      const res = await indexCardsEmbeddings(state.db, ai, {
                        onProgress: (done, total) => {
                          setEmbedState((prev) => ({
                            ...prev,
                            message: `正在索引 ${done}/${total} 张卡片…`,
                          }));
                        },
                      });
                      setEmbedState((prev) => ({
                        busy: false,
                        message: `已完成：新增/更新 ${res.indexed} 张，跳过 ${res.skipped} 张（${res.model}）`,
                        error: false,
                        tick: prev.tick + 1,
                      }));
                    } catch (err) {
                      setEmbedState((prev) => ({
                        busy: false,
                        message: err instanceof Error ? err.message : String(err),
                        error: true,
                        tick: prev.tick + 1,
                      }));
                    }
                  };

                  return (
                    <div className="space-y-3 border-t border-line-soft pt-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-[12.5px] font-medium text-ink-800">
                            {t('语义向量检索（Hybrid RAG）', 'Semantic Vector Search (Hybrid RAG)')}
                          </p>
                          <p data-explain="" className="mt-0.5 text-[11.5px] text-ink-400">
                            {t(
                              '默认已启用离线 TF-IDF 概念向量；开启后叠加 OpenAI / Ollama 神经向量实现跨词语义联想。',
                              'Offline TF-IDF works out of the box; enable to fuse OpenAI/Ollama embeddings.',
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => actions.setAiPrefs({ embeddingEnabled: !ai.embeddingEnabled })}
                          className={cn(
                            'press h-6 shrink-0 rounded-full px-3 text-[11.5px] font-medium transition-colors',
                            ai.embeddingEnabled
                              ? 'bg-accent-600 text-white'
                              : 'bg-paper-deep text-ink-600 hover:bg-black/[0.08]',
                          )}
                        >
                          {ai.embeddingEnabled ? t('已开启', 'Enabled') : t('未开启', 'Off')}
                        </button>
                      </div>

                      {ai.embeddingEnabled ? (
                        <div className="space-y-2.5 rounded-xl border border-line bg-paper/55 p-3">
                          <div className="grid gap-2.5 sm:grid-cols-2">
                            <label className="block">
                              <span className="mb-1 block text-[11px] font-medium text-ink-500">
                                {t('Embedding 模型', 'Embedding Model')}
                              </span>
                              <input
                                type="text"
                                value={ai.embeddingModel ?? ''}
                                placeholder={ai.mode === 'ollama' ? 'nomic-embed-text' : 'text-embedding-3-small'}
                                onChange={(e) => actions.setAiPrefs({ embeddingModel: e.target.value })}
                                className="h-8 w-full rounded-lg border border-line bg-surface px-2.5 font-mono text-[12px] text-ink-800 outline-none focus:border-accent-500"
                              />
                            </label>
                            <label className="block">
                              <span className="mb-1 block text-[11px] font-medium text-ink-500">
                                {t('独立接口地址（可选，导出时自动剔除）', 'Custom Base URL (optional)')}
                              </span>
                              <input
                                type="text"
                                value={ai.embeddingBaseUrl ?? ''}
                                placeholder={ai.mode === 'ollama' ? 'http://127.0.0.1:11434/v1' : '留空则复用当前对话接口'}
                                onChange={(e) => actions.setAiPrefs({ embeddingBaseUrl: e.target.value })}
                                className="h-8 w-full rounded-lg border border-line bg-surface px-2.5 font-mono text-[12px] text-ink-800 outline-none focus:border-accent-500"
                              />
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <span className="font-mono text-[11px] text-ink-500">
                              {vecStats.ready
                                ? t(
                                    `已索引 ${vecStats.indexedCards}/${vecStats.totalCards} 张（待更新 ${vecStats.staleCards}）`,
                                    `Indexed ${vecStats.indexedCards}/${vecStats.totalCards} (${vecStats.staleCards} stale)`,
                                  )
                                : t(
                                    '请先在上方切换至 OpenAI / Ollama，或填写独立兼容接口地址。',
                                    'Select OpenAI / Ollama above or provide a custom endpoint.',
                                  )}
                            </span>
                            <button
                              type="button"
                              disabled={!vecStats.ready || embedState.busy}
                              onClick={() => void handleBuildIndex()}
                              className="press h-7 rounded-lg bg-ink-950 px-3 text-[11.5px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                            >
                              {embedState.busy
                                ? t('构建中…', 'Indexing…')
                                : t('构建 / 刷新向量索引', 'Build / Refresh Index')}
                            </button>
                          </div>

                          {embedState.message ? (
                            <p className={cn('text-[11.5px]', embedState.error ? 'text-rose-600' : 'text-jade-700')}>
                              {embedState.message}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })()}
              </div>
            ) : null}

            {section === 'mcp' ? <McpSettingsPanel /> : null}

            {section === 'trash' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[12px] text-ink-400">
                    已删除的卡片会安全暂存在此，日常不占侧栏空间，误删随时恢复。
                  </p>
                  {trashedCards.length > 0 ? (
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => actions.restoreCards(trashedCards.map((c) => c.id))}
                      >
                        <Icon name="restore" className="h-3.5 w-3.5 text-jade-600" />
                        全部恢复
                      </Button>
                      <button
                        type="button"
                        onClick={() => runWithConfirm('emptyTrash', actions.emptyTrash)}
                        className={cn(
                          'press inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11.5px] font-medium transition-colors',
                          pending === 'emptyTrash'
                            ? 'bg-rose-600 text-white'
                            : 'border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100',
                        )}
                      >
                        <Icon name="trash" className="h-3.5 w-3.5" />
                        <span>{pending === 'emptyTrash' ? '再点一次确认清空' : '清空回收站'}</span>
                      </button>
                    </div>
                  ) : null}
                </div>

                {trashedCards.length > 0 ? (
                  <div className="flex items-center gap-2 rounded-xl border border-line bg-paper/65 px-3 py-1.5">
                    <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
                    <input
                      value={trashQuery}
                      onChange={(e) => setTrashQuery(e.target.value)}
                      placeholder="搜索回收站中的卡片…"
                      className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink-900 outline-none placeholder:text-ink-400"
                    />
                    {trashQuery ? (
                      <button
                        type="button"
                        onClick={() => setTrashQuery('')}
                        aria-label="清空搜索"
                        className="text-ink-400 hover:text-ink-800"
                      >
                        <Icon name="close" className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {filteredTrashed.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line bg-paper/45">
                    <EmptyState
                      className="py-10"
                      icon={<Icon name="trash" className="h-5 w-5" />}
                      title={trashedCards.length === 0 ? '回收站很干净' : `没有找到「${trashQuery}」`}
                      description={
                        trashedCards.length === 0
                          ? '软删除的卡片会安全暂存在这里，支持一键恢复原主库。'
                          : '试试其他关键词，或清空搜索查看全部已删除卡片。'
                      }
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredTrashed.map((card) => {
                      const lib = selectLibrary(state.db, card.libraryId);
                      const preview = isNoteCard(card)
                        ? card.payload.text.replace(/\s+/g, ' ').trim().slice(0, 120)
                        : `活体交互卡 · ${card.payload.widgetType}`;
                      const stamp = new Date(card.updatedAt);
                      const deletedTime = `${formatReadableDate(dayKeyOfTimestamp(card.capturedDate))} · ${timeOfTimestamp(
                        `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')} ${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}`,
                      )}`;
                      return (
                        <article
                          key={card.id}
                          className="flex items-start justify-between gap-3 rounded-xl border border-line-soft bg-paper/55 p-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <h3 className="truncate text-[13px] font-semibold text-ink-900">
                                {cardLabel(card)}
                              </h3>
                              <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-500">
                                {lib && !lib.isSystem ? `${lib.icon} ${lib.title}` : '📥 收集箱'}
                              </span>
                            </div>
                            {preview ? (
                              <p className="mt-1 line-clamp-1 text-[11.5px] text-ink-500">{preview}</p>
                            ) : null}
                            <p className="mt-1 font-mono text-[10.5px] text-ink-400">{deletedTime}</p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => actions.restoreCards([card.id])}
                              className="press inline-flex h-7 items-center gap-1 rounded-lg border border-jade-200 bg-jade-50 px-2.5 text-[11.5px] font-medium text-jade-700 hover:bg-jade-100"
                            >
                              <Icon name="restore" className="h-3.5 w-3.5" />
                              恢复
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (confirmPurgeId !== card.id) {
                                  setConfirmPurgeId(card.id);
                                  clearConfirmTimer();
                                  confirmTimerRef.current = window.setTimeout(() => {
                                    setConfirmPurgeId((cur) => (cur === card.id ? null : cur));
                                  }, 8000);
                                  return;
                                }
                                clearConfirmTimer();
                                setConfirmPurgeId(null);
                                actions.purgeCards([card.id]);
                              }}
                              title={confirmPurgeId === card.id ? '再点一次永久删除此卡片' : '彻底清除'}
                              aria-label={confirmPurgeId === card.id ? `确认彻底删除 ${cardLabel(card)}` : `彻底删除 ${cardLabel(card)}`}
                              className={cn(
                                'press inline-flex h-7 items-center justify-center gap-1 rounded-lg border transition-colors',
                                confirmPurgeId === card.id
                                  ? 'border-rose-600 bg-rose-600 px-2 text-[11.5px] font-medium text-white'
                                  : 'w-7 border-line bg-surface text-ink-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600',
                              )}
                            >
                              <Icon name="trash" className="h-3.5 w-3.5" />
                              {confirmPurgeId === card.id ? <span>确认删除</span> : null}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}

            {section === 'storage' ? (
              <div className="space-y-5">
                {/* 本地数据概览卡片 */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-xl border border-line-soft bg-paper/65 px-3.5 py-2.5">
                    <p className="text-[11px] text-ink-400">卡片总数</p>
                    <p className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-ink-950">
                      {stats.cards}
                    </p>
                  </div>
                  <div className="rounded-xl border border-line-soft bg-paper/65 px-3.5 py-2.5">
                    <p className="text-[11px] text-ink-400">主库</p>
                    <p className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-ink-950">
                      {view.userLibraries.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-line-soft bg-paper/65 px-3.5 py-2.5">
                    <p className="text-[11px] text-ink-400">空间视图</p>
                    <p className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-ink-950">
                      {stats.views}
                    </p>
                  </div>
                  <div className="rounded-xl border border-line-soft bg-paper/65 px-3.5 py-2.5">
                    <p className="text-[11px] text-ink-400">活跃天数</p>
                    <p className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-jade-700">
                      {stats.activeDays}
                    </p>
                  </div>
                </div>

                {/* 存储状态 */}
                <div className="rounded-xl border border-line-soft bg-paper/60 px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn('inline-flex items-center gap-2 text-[12.5px] font-medium', savingTone)}>
                      <span className={cn('h-2 w-2 rounded-full', savingDot)} />
                      {savingText}
                    </span>
                    <span className="rounded bg-surface px-2 py-0.5 font-mono text-[11px] text-ink-500 ring-1 ring-line">
                      {state.ui.fallbackReason
                        ? '内存暂存'
                        : state.ui.storageKind === 'tauri-fs'
                          ? '本地 Vault 文件夹'
                          : 'IndexedDB 本地库'}
                    </span>
                  </div>
                  {state.ui.saveError ? (
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <p className="text-[12px] text-rose-600">{state.ui.saveError}</p>
                      <Button variant="outline" size="xs" onClick={actions.retrySave}>
                        重试保存
                      </Button>
                    </div>
                  ) : null}
                  {state.ui.fallbackReason ? (
                    <p className="mt-1.5 text-[11.5px] text-amber-700">
                      IndexedDB 不可用，本次会话不会持久化：{state.ui.fallbackReason}
                    </p>
                  ) : null}
                </div>

                {/* P0-1：原生 Vault 文件夹与 WebDAV 跨端同步 */}
                <VaultSyncPanel />

                {/* 导入与导出（统一单入口） */}
                <div className="divide-y divide-line-soft rounded-xl border border-line px-4">
                  <SettingRow
                    label="导入与导出中心"
                    description="统一管理 .lumir 无损完整包、JSON 备份、Markdown / PDF / 图片导入与导出。"
                    control={
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          actions.closeSettings();
                          actions.openShare({});
                        }}
                      >
                        打开导入 / 导出…
                      </Button>
                    }
                  />
                </div>

                {/* 数据重置（折叠危险区） */}
                <details className="rounded-xl border border-line bg-paper/45 px-4">
                  <summary className="flex h-11 cursor-pointer select-none items-center justify-between text-[12.5px] font-medium text-ink-600 hover:text-ink-900">
                    <span>危险操作 / 重置工作区</span>
                    <Icon name="chevronDown" className="h-3.5 w-3.5 text-ink-400" />
                  </summary>
                  <div className="divide-y divide-line-soft border-t border-line-soft pb-1">
                    <SettingRow
                      label="恢复清爽初始状态"
                      description="仅保留 1 个主库与 1 张新手教程卡，AI 设置与外观偏好保留。"
                      control={
                        <Button
                          variant={pending === 'starter' ? 'danger' : 'outline'}
                          size="sm"
                          onClick={() => runWithConfirm('starter', actions.resetStarter)}
                        >
                          {pending === 'starter' ? '再点一次确认' : '恢复初始'}
                        </Button>
                      }
                    />
                    <SettingRow
                      label="载入完整演示工作台"
                      description="体验白板、导图、看板与交互卡全套样板（会覆盖当前内容）。"
                      control={
                        <Button
                          variant={pending === 'reset' ? 'danger' : 'outline'}
                          size="sm"
                          onClick={() => runWithConfirm('reset', actions.resetSeed)}
                        >
                          {pending === 'reset' ? '再点一次确认' : '载入演示'}
                        </Button>
                      }
                    />
                    <SettingRow
                      label="清空全部本地数据"
                      description="立即清空所有主库、视图与卡片，建议先导出备份。"
                      control={
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => runWithConfirm('clear', actions.clearAll)}
                        >
                          {pending === 'clear' ? '再点一次确认清空' : '清空全部'}
                        </Button>
                      }
                    />
                  </div>
                </details>
              </div>
            ) : null}

            {section === 'shortcuts' ? (
              <div className="space-y-5">
                <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line">
                  {shortcuts.map((item) => (
                    <div
                      key={item.keys}
                      className="flex items-center justify-between gap-4 bg-surface px-4 py-2.5"
                    >
                      <span className="text-[12.5px] text-ink-700">{item.desc}</span>
                      <kbd className="shrink-0 rounded-md border border-line bg-paper px-2 py-0.5 font-mono text-[11px] font-medium text-ink-700 shadow-hairline">
                        {item.keys}
                      </kbd>
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border border-line-soft bg-paper/70 px-4 py-3.5 text-[12px] leading-relaxed text-ink-500">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 font-semibold text-ink-900">
                      <BrandMark className="h-5 w-5" />
                      <span>Lumir</span>
                    </span>
                    <span className="font-mono text-[11px] text-ink-400">Desktop v2.1.0 · Schema v5</span>
                  </div>
                  <p className="mt-1.5">
                    写一次、到处用的本地笔记与白板工作台。同一张卡片可在白板、导图、看板与 PDF 批注间同步复用，配合 Lumir AI 边看边写；所有数据仅存本机，断网可用。
                  </p>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
