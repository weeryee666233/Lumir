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

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApp, useConciseMode, type SettingsSection } from '@/app/store';
import { BrandMark } from '@/components/BrandMark';
import { Icon, type IconName } from '@/components/Icon';
import { Button, IconButton, Input, Segmented, cn, type SegmentedOption } from '@/components/ui';
import { isModuleEnabled } from '@/domain/modules';
import { MODULE_REGISTRY } from '@/modules/registry';
import {
  selectLibraryCardCount,
  selectLibraryViewCount,
  selectLibraryViews,
  selectStats,
  selectViewCardCount,
} from '@/domain/selectors';
import { AI_PROVIDER_PRESETS, isRemoteAiConfigured, providerPresetOf, testProviderConnection } from '@/ai/providers';
import {
  VIEW_TYPE_LABELS,
  type AiPrefs,
  type CaptureTarget,
  type EditorFontSize,
  type FontMode,
  type Library,
  type ReadingWidth,
  type ThemeMode,
  type UiMode,
  type ViewType,
} from '@/domain/types';
import { MOD_ENTER, modShiftShortcut, modShortcut } from '@/lib/platform';
import { VaultSyncPanel } from './VaultSyncPanel';

const VIEW_ICON_NAMES: Record<ViewType, IconName> = {
  mindmap: 'mindmap',
  board: 'board',
  kanban: 'kanban',
  pdf: 'pdf',
};

const FALLBACK_AI: AiPrefs = { mode: 'local', apiKey: '', model: 'deepseek-chat', baseUrl: '' };

const AI_MODES: Array<SegmentedOption<AiPrefs['mode']>> = [
  { value: 'local', label: '本地引擎' },
  { value: 'ollama', label: 'Ollama' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'claude', label: 'Claude' },
  { value: 'deepseek', label: 'DeepSeek' },
];

const THEME_MODES: Array<SegmentedOption<ThemeMode>> = [
  { value: 'light', label: '浅色纸面' },
  { value: 'dark', label: '墨夜深色' },
  { value: 'sepia', label: '护眼羊皮' },
  { value: 'system', label: '跟随系统' },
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
  { value: 'inbox', label: '待归库' },
];

type ConfirmAction = 'starter' | 'reset' | 'clear' | `library:${string}` | `view:${string}` | null;

const NAV_ITEMS: Array<{ id: SettingsSection; label: string; icon: IconName }> = [
  { id: 'general', label: '通用与外观', icon: 'settings' },
  { id: 'extensions', label: '功能扩展', icon: 'puzzle' },
  { id: 'ai', label: 'Lumir AI', icon: 'sparkles' },
  { id: 'libraries', label: '主库与视图', icon: 'library' },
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
    <div className="flex items-start justify-between gap-6 py-3.5">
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
  const concise = useConciseMode();
  const open = state.ui.settingsOpen;
  const stats = selectStats(state.db);
  const ai = state.db.prefs.ai ?? FALLBACK_AI;

  const [section, setSection] = useState<SettingsSection>(state.ui.settingsSection ?? 'general');
  const [pending, setPending] = useState<ConfirmAction>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const [expandedLibraryIds, setExpandedLibraryIds] = useState<string[]>([]);
  const [renamingLibraryId, setRenamingLibraryId] = useState<string | null>(null);
  const [libraryTitleDraft, setLibraryTitleDraft] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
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

  useEffect(() => {
    if (open) {
      setSection(state.ui.settingsSection ?? 'general');
      return;
    }
    clearConfirmTimer();
    setPending(null);
    setExpandedLibraryIds([]);
    setRenamingLibraryId(null);
    setLibraryTitleDraft('');
  }, [open, state.ui.settingsSection]);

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
      ? '正在保存…'
      : state.ui.saving === 'error'
        ? '写入失败'
        : state.ui.saving === 'saved'
          ? '已保存到本机'
          : '本地存储已就绪';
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

  const shortcuts: Array<{ keys: string; desc: string }> = [
    { keys: modShortcut('K'), desc: '打开全局命令与搜索面板（支持 tag:/lib:/is: 高级检索）' },
    { keys: modShortcut('N'), desc: '呼出随手记快速记录弹窗' },
    { keys: MOD_ENTER, desc: '在随手记或行内输入框中提交保存' },
    { keys: modShortcut('Z'), desc: '全局撤销上一步内容变更' },
    { keys: modShiftShortcut('Z'), desc: '全局重做已撤销的内容变更' },
    { keys: modShortcut('F'), desc: '在文档编辑器或 PDF 阅读器内全文检索' },
    { keys: modShortcut('J'), desc: '开关右侧 Lumir AI 对话面板' },
    { keys: modShiftShortcut('J'), desc: '在文档编辑器内呼出内联 AI 写作条' },
    { keys: modShortcut('\\'), desc: '折叠 / 展开左侧主库树侧边栏' },
    { keys: modShortcut(','), desc: '打开 / 关闭偏好设置' },
    { keys: modShortcut('S'), desc: '在文档编辑器中立即保存' },
    { keys: 'Esc', desc: '由外到内逐层关闭弹窗、筛选或取消多选' },
  ];

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-6"
      data-settings-page="true"
      role="dialog"
      aria-modal="true"
      aria-label="偏好设置"
    >
      <button
        type="button"
        aria-label="关闭设置"
        onClick={actions.closeSettings}
        className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[2px]"
      />

      <div className="animate-dialog-in relative z-10 flex h-[min(82vh,660px)] w-[min(860px,calc(100vw-48px))] overflow-hidden rounded-2xl border border-line bg-surface shadow-dialog">
        {/* 左侧分类导航栏 */}
        <aside
          aria-label="设置分类"
          className="flex w-[204px] shrink-0 flex-col border-r border-line bg-paper-deep/75 p-3 select-none"
        >
          <div className="px-2 pb-3 pt-1">
            <h1 className="text-[14px] font-semibold tracking-[-0.015em] text-ink-950">偏好设置</h1>
            <p className="mt-0.5 text-[11px] text-ink-400">本地优先 · 只存本机</p>
          </div>

          <nav className="flex flex-1 flex-col gap-0.5">
            {NAV_ITEMS.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'press flex h-8 items-center gap-2 rounded-md px-2.5 text-left text-[12.5px] transition-colors',
                    active
                      ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                      : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
                  )}
                >
                  <Icon
                    name={item.icon}
                    className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-accent-600' : 'text-ink-400')}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="mt-auto border-t border-line-soft px-2 pt-2.5 text-[11px] text-ink-400">
            <span className={cn('inline-flex items-center gap-1.5 font-medium', savingTone)}>
              <span className={cn('h-1.5 w-1.5 rounded-full', savingDot)} />
              {savingText}
            </span>
          </div>
        </aside>

        {/* 右侧设置内容区 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface">
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-line-soft px-6">
            <h2 className="text-[14.5px] font-semibold text-ink-950">{currentNav.label}</h2>
            <IconButton label="关闭设置 (Esc)" size="xs" onClick={actions.closeSettings}>
              <Icon name="close" className="h-4 w-4" />
            </IconButton>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4" data-settings-scroll="true">
            {section === 'general' ? (
              <div className="divide-y divide-line-soft">
                <SettingRow
                  label="外观主题"
                  description="支持暖档案纸、低眩光墨夜深空、护眼羊皮纸及自动跟随系统深浅色。"
                  control={
                    <Segmented
                      options={THEME_MODES}
                      value={state.db.prefs.themeMode ?? 'light'}
                      onChange={actions.setThemeMode}
                      ariaLabel="外观主题"
                    />
                  }
                />

                <SettingRow
                  label="显示字体"
                  description="「跟随系统」采用本机 UI 字体；「内置字体」使用 Inter + JetBrains Mono；「书卷衬线」适合长文精读。"
                  control={
                    <Segmented
                      options={FONT_MODES}
                      value={state.db.prefs.fontMode ?? 'system'}
                      onChange={actions.setFontMode}
                      ariaLabel="字体模式"
                    />
                  }
                />

                <SettingRow
                  label="正文编辑字号"
                  description="实时调整文档编辑器正文大小（15px / 16.5px / 18px）。"
                  control={
                    <Segmented
                      options={EDITOR_FONT_SIZES}
                      value={state.db.prefs.editorFontSize ?? 'md'}
                      onChange={actions.setEditorFontSize}
                      ariaLabel="正文编辑字号"
                    />
                  }
                />

                <SettingRow
                  label="阅读与写作版宽"
                  description="控制卡片流与全屏文档编辑器的行宽，兼顾专注阅读与宽屏对照。"
                  control={
                    <Segmented
                      options={READING_WIDTHS}
                      value={state.db.prefs.readingWidth ?? 'standard'}
                      onChange={actions.setReadingWidth}
                      ariaLabel="阅读版宽"
                    />
                  }
                />

                <SettingRow
                  label="界面密度与说明"
                  description="简洁模式会隐藏全应用的说明、引导与副标题，只保留核心内容与操作。"
                  control={
                    <Segmented
                      options={UI_MODES}
                      value={state.db.prefs.uiMode ?? 'standard'}
                      onChange={actions.setUiMode}
                      ariaLabel="界面模式"
                    />
                  }
                />

                <SettingRow
                  label="随手记默认落点"
                  description="决定新建速记卡片的默认归属：跟随当前浏览主库，或统一进入「待归库」。"
                  control={
                    <Segmented
                      options={CAPTURE_TARGETS}
                      value={state.db.prefs.captureTarget ?? 'vault'}
                      onChange={actions.setCaptureTarget}
                      ariaLabel="默认新建位置"
                    />
                  }
                />
              </div>
            ) : null}

            {section === 'extensions' ? (
              <div className="space-y-5">
                <p
                  data-explain=""
                  className="rounded-xl border border-line-soft bg-paper/70 px-3.5 py-2.5 text-[12px] leading-relaxed text-ink-500"
                >
                  按需开启内置功能模块，保持工作台克制清爽。未开启的模块不会占用侧边栏与命令面板；关闭模块不会删除你已创建的卡片数据。
                </p>

                {(['workspace', 'widget'] as const).map((category) => {
                  const items = MODULE_REGISTRY.filter((entry) => entry.manifest.category === category);
                  if (items.length === 0) return null;
                  const heading = category === 'workspace' ? '工作台扩展' : '交互卡片组件';
                  return (
                    <div key={category}>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-400">
                          {heading}
                        </h3>
                        <span className="font-mono text-[11px] tabular-nums text-ink-400">
                          已开 {items.filter((i) => isModuleEnabled(state.db.prefs, i.manifest.id)).length} / {items.length}
                        </span>
                      </div>
                      <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-paper/45">
                        {items.map((entry) => {
                          const { manifest } = entry;
                          const enabled = isModuleEnabled(state.db.prefs, manifest.id);
                          return (
                            <div
                              key={manifest.id}
                              data-module-row={manifest.id}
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
                                  <Icon name={entry.icon} className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <p className="text-[13px] font-medium text-ink-900">
                                      {manifest.name}
                                    </p>
                                    {!manifest.defaultEnabled ? (
                                      <span className="rounded bg-black/[0.045] px-1.5 py-px text-[10.5px] font-medium text-ink-500">
                                        按需扩展
                                      </span>
                                    ) : null}
                                  </div>
                                  <p
                                    data-explain=""
                                    className="mt-0.5 text-[11.5px] leading-relaxed text-ink-400"
                                  >
                                    {manifest.description}
                                  </p>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                {manifest.hasWorkspace && enabled ? (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() => {
                                      actions.closeSettings();
                                      actions.openModuleView(manifest.id);
                                    }}
                                  >
                                    打开
                                  </Button>
                                ) : null}
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={enabled}
                                  aria-label={`${enabled ? '关闭' : '开启'}${manifest.name}`}
                                  onClick={() => actions.setModuleEnabled(manifest.id, !enabled)}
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
                      <span>{concise ? '自定义偏好' : '自定义写作与回答偏好（Custom Instructions）'}</span>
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
              </div>
            ) : null}

            {section === 'libraries' ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p data-explain="" className="text-[12px] text-ink-400">
                    删除主库后卡片回到「未归类」；删除视图只删投影，不删卡片。
                  </p>
                  <Button
                    variant="solid"
                    size="xs"
                    onClick={() => {
                      actions.closeSettings();
                      actions.openNewLibrarySheet(false);
                    }}
                  >
                    <Icon name="plus" className="h-3.5 w-3.5" />
                    新建主库
                  </Button>
                </div>

                <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line">
                  {view.libraries.map((library) => {
                    const libraryViews = selectLibraryViews(state.db, library.id);
                    const viewCount = selectLibraryViewCount(state.db, library.id);
                    const cardCount = selectLibraryCardCount(state.db, library.id);
                    const confirming = pending === `library:${library.id}`;
                    const expanded = expandedLibraryIds.includes(library.id);
                    const renaming = renamingLibraryId === library.id;

                    return (
                      <div key={library.id} className="bg-surface">
                        <div className="flex items-center gap-2 px-3 py-2.5">
                          {library.isSystem ? (
                            <span className="w-6 shrink-0" aria-hidden="true" />
                          ) : (
                            <button
                              type="button"
                              onClick={() => toggleLibraryExpanded(library.id)}
                              aria-label={`${expanded ? '收起' : '展开'}「${library.title}」的视图列表`}
                              aria-expanded={expanded}
                              className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-400 hover:bg-black/[0.05] hover:text-ink-800"
                            >
                              <Icon
                                name={expanded ? 'chevronDown' : 'chevronRight'}
                                className="h-3.5 w-3.5"
                              />
                            </button>
                          )}

                          <span className="shrink-0 text-[15px] leading-none" aria-hidden="true">
                            {library.icon}
                          </span>

                          <div className="min-w-0 flex-1">
                            {renaming ? (
                              <div className="flex items-center gap-1.5">
                                <Input
                                  autoFocus
                                  value={libraryTitleDraft}
                                  onChange={(event) => setLibraryTitleDraft(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                      event.preventDefault();
                                      commitLibraryRename();
                                    } else if (event.key === 'Escape') {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      cancelLibraryRename();
                                    }
                                  }}
                                  aria-label={`重命名主库「${library.title}」`}
                                  className="h-7 max-w-[260px] text-[12.5px]"
                                />
                                <IconButton
                                  label="保存主库名称"
                                  size="xs"
                                  onClick={commitLibraryRename}
                                  disabled={!libraryTitleDraft.trim()}
                                >
                                  <Icon name="check" className="h-3.5 w-3.5" />
                                </IconButton>
                                <IconButton label="取消重命名" size="xs" onClick={cancelLibraryRename}>
                                  <Icon name="close" className="h-3.5 w-3.5" />
                                </IconButton>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => startLibraryRename(library)}
                                  disabled={library.isSystem}
                                  title={library.isSystem ? '系统库不可重命名' : '点击重命名'}
                                  className={cn(
                                    'truncate rounded px-1 py-0.5 text-left text-[13px] font-medium text-ink-900',
                                    !library.isSystem && 'hover:bg-black/[0.05]',
                                  )}
                                >
                                  {library.title}
                                </button>
                                {library.isSystem ? (
                                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 ring-1 ring-amber-200/70">
                                    系统暂存
                                  </span>
                                ) : null}
                                <span className="font-mono text-[11px] tabular-nums text-ink-400">
                                  {cardCount} 卡 · {viewCount} 视图
                                </span>
                              </div>
                            )}
                          </div>

                          {library.isSystem ? (
                            <span className="shrink-0 px-2 text-[11px] text-ink-400">不可删除</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                runWithConfirm(`library:${library.id}`, () => actions.deleteLibrary(library.id))
                              }
                              aria-label={
                                confirming ? `确认删除主库「${library.title}」` : `删除主库「${library.title}」`
                              }
                              className={cn(
                                'press inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium',
                                confirming
                                  ? 'bg-rose-600 text-white'
                                  : 'text-ink-400 hover:bg-rose-50 hover:text-rose-600',
                              )}
                            >
                              <Icon name="trash" className="h-3.5 w-3.5" />
                              {confirming ? '再点确认' : '删除'}
                            </button>
                          )}
                        </div>

                        {expanded && !library.isSystem ? (
                          <div className="border-t border-line-soft bg-paper/55 px-10 py-2">
                            {libraryViews.length === 0 ? (
                              <p className="py-1 text-[11.5px] text-ink-400">这个主库还没有视图</p>
                            ) : (
                              <ul aria-label={`「${library.title}」的视图列表`} className="space-y-1">
                                {libraryViews.map((entry) => {
                                  const viewConfirming = pending === `view:${entry.id}`;
                                  return (
                                    <li
                                      key={entry.id}
                                      className="flex h-8 items-center gap-2 rounded-md px-2 hover:bg-black/[0.035]"
                                    >
                                      <Icon
                                        name={VIEW_ICON_NAMES[entry.viewType]}
                                        className="h-3.5 w-3.5 shrink-0 text-ink-400"
                                      />
                                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-700">
                                        {entry.title}
                                      </span>
                                      <span className="rounded bg-black/[0.045] px-1.5 py-0.5 text-[10.5px] text-ink-500">
                                        {VIEW_TYPE_LABELS[entry.viewType]}
                                      </span>
                                      <span className="font-mono text-[11px] tabular-nums text-ink-400">
                                        {selectViewCardCount(state.db, entry.id)} 卡
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          runWithConfirm(`view:${entry.id}`, () => actions.deleteView(entry.id))
                                        }
                                        className={cn(
                                          'press inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium',
                                          viewConfirming
                                            ? 'bg-rose-600 text-white'
                                            : 'text-ink-400 hover:bg-rose-50 hover:text-rose-600',
                                        )}
                                      >
                                        {viewConfirming ? '再点确认' : '删除'}
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {section === 'storage' ? (
              <div className="space-y-5">
                {/* 本地数据概览卡片 */}
                <div className="grid grid-cols-4 gap-2.5">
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

                {/* 备份与导入 */}
                <div className="divide-y divide-line-soft rounded-xl border border-line px-4">
                  <SettingRow
                    label="导入与导出中心"
                    description="支持按卡片、视图或主库导出 Markdown / 图片 / 打印，或导入 Markdown / PDF / JSON。"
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
                  <SettingRow
                    label="一键导出无损完整包 (.lumir)"
                    description="打包全部卡片、视图、PDF 原件与白板/PDF 墨迹（不含 API Key），手机版与电脑版 100% 无损互通。"
                    control={
                      <Button variant="solid" size="sm" onClick={() => void actions.exportArchive()}>
                        <Icon name="download" className="h-3.5 w-3.5" />
                        导出 .lumir
                      </Button>
                    }
                  />
                  <SettingRow
                    label="导出轻量 JSON 备份"
                    description="仅含卡片与视图文本结构（不含 PDF 原件与视图墨迹），自动剔除 API Key。"
                    control={
                      <Button variant="soft" size="sm" onClick={actions.exportData}>
                        <Icon name="download" className="h-3.5 w-3.5" />
                        导出 JSON
                      </Button>
                    }
                  />
                </div>

                {/* 数据重置（危险区） */}
                <div className="divide-y divide-line-soft rounded-xl border border-rose-200/70 bg-rose-50/35 px-4">
                  <SettingRow
                    label="恢复清爽初始状态"
                    description="仅保留 1 个主库与 2 张示例卡，AI 设置与外观偏好保留。"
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
                    description="立即清空所有主库、视图与卡片，建议先导出 JSON 备份。"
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
                    <span className="font-mono text-[11px] text-ink-400">Desktop v1.0 · Schema v5</span>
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
