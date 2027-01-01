/**
 * AI 知识园丁（KnowledgeGardenerModal · 移动端适配版）。
 *
 * 通过 `OPEN_AI_GARDENER_EVENT` 全局呼出（零 props 挂载）：
 * - 实时计算 0–100 知识库健康度分值（本地离线，零 API 成本）；
 * - 4 大体检维度：孤岛卡片补双链 / 疑似重复笔记 / 收集箱归库建议 / 涌现主题簇综合 MOC；
 * - 移动端优先布局：Tabs 横向滚动、卡片列表堆叠、>=44px 触控热区、safe-area 适配；
 * - 所有写入动作均走 `actions.applyAiProposal(...)`，支持撤销。
 */

import { useEffect, useMemo, useState } from 'react';
import {
  analyzeKnowledgeHealth,
  buildInboxOrganizeProposal,
  buildOrphanLinkProposal,
  synthesizeClusterMocProposal,
  type ClusterMocFinding,
} from '@lumir/core/extensions/ai-gardener/gardener';
import { OPEN_AI_GARDENER_EVENT, type OpenAiGardenerDetail } from '@/app/events';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { useI18n } from '@/i18n';

type GardenerTab = 'orphans' | 'duplicates' | 'inbox' | 'clusters';

export function KnowledgeGardenerModal() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();

  const [open, setOpen] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<string>('all');
  const [tab, setTab] = useState<GardenerTab>('orphans');
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedOrphans, setSelectedOrphans] = useState<Record<string, boolean>>({});
  const [selectedInbox, setSelectedInbox] = useState<Record<string, boolean>>({});
  const [synthesizingId, setSynthesizingId] = useState<string | null>(null);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const payload = (event as CustomEvent<OpenAiGardenerDetail>).detail ?? {};
      setLibraryFilter(payload.libraryId || 'all');
      if (payload.initialTab) setTab(payload.initialTab);
      setRefreshTick((n) => n + 1);
      setSelectedOrphans({});
      setSelectedInbox({});
      setOpen(true);
    };
    window.addEventListener(OPEN_AI_GARDENER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_AI_GARDENER_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const report = useMemo(() => {
    if (!open) return null;
    void refreshTick;
    return analyzeKnowledgeHealth(state.db, {
      libraryId: libraryFilter === 'all' ? null : libraryFilter,
      settings: state.db.prefs.ai,
    });
  }, [open, state.db, libraryFilter, refreshTick]);

  if (!open || !report) return null;

  const linkableOrphans = report.orphans.filter((o) => o.suggestedTargetId);
  const checkedOrphans = linkableOrphans.filter((o) => selectedOrphans[o.cardId] !== false);
  const checkedInbox = report.inboxSuggestions.filter((i) => selectedInbox[i.cardId] !== false);

  const scoreTone =
    report.healthScore >= 80
      ? 'bg-jade-50 text-jade-700 border-jade-200'
      : report.healthScore >= 55
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-rose-50 text-rose-600 border-rose-200';

  const handleOpenCard = (cardId: string) => {
    // 移动端编辑器 z-[70] 位于弹窗 z-[85] 下方，打开卡片前先关闭弹窗确保立即可见
    setOpen(false);
    actions.openEditor(cardId);
  };

  const handleApplyOrphanLinks = () => {
    if (checkedOrphans.length === 0) return;
    const proposal = buildOrphanLinkProposal(checkedOrphans);
    actions.applyAiProposal(proposal);
    setRefreshTick((n) => n + 1);
  };

  const handleApplyInboxOrganize = () => {
    if (checkedInbox.length === 0) return;
    const proposal = buildInboxOrganizeProposal(checkedInbox);
    actions.applyAiProposal(proposal);
    setRefreshTick((n) => n + 1);
  };

  const handleSynthesizeMoc = async (cluster: ClusterMocFinding) => {
    setSynthesizingId(cluster.id);
    try {
      const { proposal, warning } = await synthesizeClusterMocProposal(
        state.db,
        cluster,
        state.db.prefs.ai ?? DEFAULT_AI_PREFS,
      );
      actions.applyAiProposal(proposal);
      if (warning) {
        actions.issueToast(
          t(`远程模型异常，已用本地规则生成 MOC（${warning}）`, `Used local synthesis (${warning})`),
        );
      } else {
        actions.issueToast(
          t(`已生成主题 MOC「${cluster.themeLabel}」`, `Created MOC "${cluster.themeLabel}"`),
          true,
        );
      }
      setRefreshTick((n) => n + 1);
    } finally {
      setSynthesizingId(null);
    }
  };

  const tabs: Array<{ id: GardenerTab; label: string; count: number }> = [
    { id: 'orphans', label: t('孤岛连接', 'Orphans'), count: report.orphans.length },
    { id: 'duplicates', label: t('疑似重复', 'Duplicates'), count: report.duplicates.length },
    { id: 'inbox', label: t('收集箱建议', 'Inbox Triage'), count: report.inboxSuggestions.length },
    { id: 'clusters', label: t('主题 MOC', 'Theme MOC'), count: report.clusters.length },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('AI 知识园丁', 'AI Knowledge Gardener')}
      className="fixed inset-0 z-[85] flex flex-col bg-surface min-[760px]:items-center min-[760px]:justify-center min-[760px]:bg-black/40 min-[760px]:p-4 min-[760px]:backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="flex h-full w-full flex-col overflow-hidden bg-surface min-[760px]:h-[min(84vh,680px)] min-[760px]:w-[min(94vw,940px)] min-[760px]:rounded-2xl min-[760px]:border min-[760px]:border-line min-[760px]:shadow-dialog"
        style={{
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          paddingRight: 'env(safe-area-inset-right, 0px)',
        }}
      >
        {/* 顶栏 */}
        <header className="pt-safe shrink-0 space-y-2 border-b border-line-soft px-3 pb-2.5 min-[760px]:flex min-[760px]:items-center min-[760px]:justify-between min-[760px]:space-y-0 min-[760px]:px-4 min-[760px]:py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-50 text-accent-600">
                <Icon name="sparkles" className="h-4 w-4" />
              </div>
              <h2 className="truncate text-[15px] font-semibold text-ink-950">
                {t('AI 知识园丁', 'AI Knowledge Gardener')}
              </h2>
              <span
                className={cn(
                  'shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                  scoreTone,
                )}
              >
                {t(`健康度 ${report.healthScore}`, `Health ${report.healthScore}`)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('关闭', 'Close')}
              className="grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-xl text-ink-500 active:bg-paper-deep min-[760px]:hidden"
            >
              <Icon name="close" className="h-5 w-5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={libraryFilter}
              onChange={(e) => setLibraryFilter(e.target.value)}
              aria-label={t('扫描范围', 'Scan scope')}
              className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-line bg-paper px-3 text-[13.5px] text-ink-800 outline-none focus:border-accent-500 min-[760px]:min-h-[36px] min-[760px]:flex-none min-[760px]:text-[12.5px]"
            >
              <option value="all">{t('全库扫描', 'All Libraries')}</option>
              {view.userLibraries.map((lib) => (
                <option key={lib.id} value={lib.id}>
                  {lib.icon} {lib.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setRefreshTick((n) => n + 1)}
              aria-label={t('重新体检', 'Rescan')}
              className="grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-xl border border-line bg-paper text-ink-600 active:bg-paper-deep hover:bg-paper-deep min-[760px]:min-h-[36px] min-[760px]:min-w-[36px]"
            >
              <Icon name="refresh" className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('关闭', 'Close')}
              className="hidden min-h-[36px] min-w-[36px] shrink-0 place-items-center rounded-xl text-ink-500 hover:bg-black/[0.05] hover:text-ink-900 min-[760px]:grid"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Tab 导航（移动端横向滚动） */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-paper/50 px-3 py-2 min-[760px]:px-4">
          <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto [-webkit-overflow-scrolling:touch]">
            {tabs.map((tb) => (
              <button
                key={tb.id}
                type="button"
                onClick={() => setTab(tb.id)}
                className={cn(
                  'inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[13px] font-medium transition-colors min-[760px]:min-h-[34px] min-[760px]:rounded-lg min-[760px]:text-[12.5px]',
                  tab === tb.id
                    ? 'bg-surface text-ink-950 shadow-hairline'
                    : 'text-ink-500 active:bg-black/[0.04] hover:bg-black/[0.04] hover:text-ink-900',
                )}
              >
                <span>{tb.label}</span>
                <span className="rounded-md bg-paper-deep px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink-500">
                  {tb.count}
                </span>
              </button>
            ))}
          </div>
          <span className="hidden shrink-0 text-[11.5px] text-ink-400 min-[760px]:inline">
            {t(
              `已扫描 ${report.totalCards} 张笔记 · 改动可撤销`,
              `Scanned ${report.totalCards} notes · Undoable`,
            )}
          </span>
        </div>

        {/* 主体（堆叠列表） */}
        <div className="pb-safe min-h-0 flex-1 overflow-y-auto p-3 min-[760px]:p-4">
          {tab === 'orphans' ? (
            <div className="space-y-3">
              {report.orphans.length === 0 ? (
                <p className="py-12 text-center text-[13.5px] text-ink-400">
                  {t(
                    '太棒了，当前没有完全孤立的笔记卡片。',
                    'Great — no completely orphaned notes found.',
                  )}
                </p>
              ) : (
                <>
                  {linkableOrphans.length > 0 ? (
                    <div className="flex flex-col gap-2.5 rounded-xl border border-accent-200 bg-accent-50/60 p-3 min-[760px]:flex-row min-[760px]:items-center min-[760px]:justify-between">
                      <span className="text-[13px] text-ink-800">
                        {t(
                          `已为 ${linkableOrphans.length} 张孤岛卡片找到语义关联推荐对象`,
                          `Found semantic link suggestions for ${linkableOrphans.length} orphan notes`,
                        )}
                      </span>
                      <button
                        type="button"
                        disabled={checkedOrphans.length === 0}
                        onClick={handleApplyOrphanLinks}
                        className="min-h-[44px] w-full shrink-0 rounded-xl bg-ink-950 px-4 text-[13.5px] font-medium text-white active:opacity-90 hover:bg-ink-800 disabled:opacity-40 min-[760px]:min-h-[36px] min-[760px]:w-auto min-[760px]:text-[12.5px]"
                      >
                        {t(
                          `一键补齐双链 (${checkedOrphans.length})`,
                          `Link Selected (${checkedOrphans.length})`,
                        )}
                      </button>
                    </div>
                  ) : null}
                  <div className="space-y-2">
                    {report.orphans.map((o) => {
                      const canLink = Boolean(o.suggestedTargetId);
                      const checked = selectedOrphans[o.cardId] !== false;
                      return (
                        <div
                          key={o.cardId}
                          className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 min-[760px]:flex-row min-[760px]:items-center min-[760px]:justify-between"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            {canLink ? (
                              <label className="grid min-h-[44px] min-w-[44px] shrink-0 cursor-pointer place-items-center">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) =>
                                    setSelectedOrphans((prev) => ({
                                      ...prev,
                                      [o.cardId]: e.target.checked,
                                    }))
                                  }
                                  className="h-4 w-4 rounded border-line-strong accent-accent-600"
                                />
                              </label>
                            ) : (
                              <span className="h-4 w-3 shrink-0" />
                            )}
                            <button
                              type="button"
                              onClick={() => handleOpenCard(o.cardId)}
                              className="min-h-[44px] min-w-0 flex-1 truncate text-left text-[14px] font-medium text-ink-900 active:text-accent-700 hover:text-accent-700"
                            >
                              {o.cardTitle}
                            </button>
                          </div>
                          {canLink ? (
                            <div className="flex flex-wrap items-center gap-1.5 pl-11 text-[12px] text-ink-500 min-[760px]:shrink-0 min-[760px]:pl-0">
                              <span>→</span>
                              <span className="max-w-[220px] truncate rounded-md bg-accent-50 px-2 py-1 font-medium text-accent-700">
                                [[{o.suggestedTargetTitle}]]
                              </span>
                              <span className="font-mono text-[11px] text-ink-400">
                                {Math.round(o.similarity * 100)}%
                              </span>
                            </div>
                          ) : (
                            <span className="pl-3 text-[12px] text-ink-400 min-[760px]:pl-0">
                              {t('暂无高相关候选', 'No close match')}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : null}

          {tab === 'duplicates' ? (
            <div className="space-y-2">
              {report.duplicates.length === 0 ? (
                <p className="py-12 text-center text-[13.5px] text-ink-400">
                  {t('未检测到高度重复或同名的笔记。', 'No near-duplicate notes detected.')}
                </p>
              ) : (
                report.duplicates.map((pair, idx) => (
                  <div
                    key={`${pair.cardAId}_${pair.cardBId}_${idx}`}
                    className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3 min-[760px]:flex-row min-[760px]:items-center min-[760px]:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1 min-[760px]:flex-row min-[760px]:flex-wrap min-[760px]:items-center min-[760px]:gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenCard(pair.cardAId)}
                        className="min-h-[44px] truncate text-left text-[14px] font-medium text-ink-900 active:text-accent-700 hover:text-accent-700 min-[760px]:min-h-[32px]"
                      >
                        {pair.cardATitle}
                      </button>
                      <span className="hidden text-ink-300 min-[760px]:inline">⇄</span>
                      <button
                        type="button"
                        onClick={() => handleOpenCard(pair.cardBId)}
                        className="min-h-[44px] truncate text-left text-[14px] font-medium text-ink-900 active:text-accent-700 hover:text-accent-700 min-[760px]:min-h-[32px]"
                      >
                        {pair.cardBTitle}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 min-[760px]:shrink-0">
                      <span className="rounded-md bg-amber-50 px-2 py-1 font-mono text-[11px] font-medium text-amber-800">
                        {pair.reason === 'same_title'
                          ? t('同名', 'Same Title')
                          : `${Math.round(pair.similarity * 100)}%`}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          actions.applyAiProposal(
                            buildOrphanLinkProposal([
                              {
                                cardId: pair.cardAId,
                                cardTitle: pair.cardATitle,
                                libraryId: '',
                                suggestedTargetId: pair.cardBId,
                                suggestedTargetTitle: pair.cardBTitle,
                                similarity: pair.similarity,
                                sharedTerms: pair.sharedTerms,
                              },
                            ]),
                          );
                          setRefreshTick((n) => n + 1);
                        }}
                        className="min-h-[44px] rounded-xl border border-line bg-paper px-3.5 text-[13px] font-medium text-ink-800 active:bg-paper-deep hover:border-accent-400 hover:text-accent-700 min-[760px]:min-h-[34px] min-[760px]:text-[12px]"
                      >
                        {t('建立互链', 'Cross-Link')}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}

          {tab === 'inbox' ? (
            <div className="space-y-3">
              {report.inboxSuggestions.length === 0 ? (
                <p className="py-12 text-center text-[13.5px] text-ink-400">
                  {t(
                    '收集箱已足够干净，或暂无高置信度归库建议。',
                    'Inbox is clean or no confident suggestions yet.',
                  )}
                </p>
              ) : (
                <>
                  <div className="flex flex-col gap-2.5 rounded-xl border border-accent-200 bg-accent-50/60 p-3 min-[760px]:flex-row min-[760px]:items-center min-[760px]:justify-between">
                    <span className="text-[13px] text-ink-800">
                      {t(
                        `检测到 ${report.inboxSuggestions.length} 张收集箱卡片可自动建议归库`,
                        `${report.inboxSuggestions.length} inbox notes have suggested target libraries`,
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={checkedInbox.length === 0}
                      onClick={handleApplyInboxOrganize}
                      className="min-h-[44px] w-full shrink-0 rounded-xl bg-ink-950 px-4 text-[13.5px] font-medium text-white active:opacity-90 hover:bg-ink-800 disabled:opacity-40 min-[760px]:min-h-[36px] min-[760px]:w-auto min-[760px]:text-[12.5px]"
                    >
                      {t(
                        `一键按建议归库 (${checkedInbox.length})`,
                        `Organize (${checkedInbox.length})`,
                      )}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {report.inboxSuggestions.map((item) => {
                      const checked = selectedInbox[item.cardId] !== false;
                      return (
                        <div
                          key={item.cardId}
                          className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 min-[760px]:flex-row min-[760px]:items-center min-[760px]:justify-between"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <label className="grid min-h-[44px] min-w-[44px] shrink-0 cursor-pointer place-items-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedInbox((prev) => ({
                                    ...prev,
                                    [item.cardId]: e.target.checked,
                                  }))
                                }
                                className="h-4 w-4 rounded border-line-strong accent-accent-600"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => handleOpenCard(item.cardId)}
                              className="min-h-[44px] min-w-0 flex-1 truncate text-left text-[14px] font-medium text-ink-900 active:text-accent-700 hover:text-accent-700"
                            >
                              {item.cardTitle}
                            </button>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pl-11 text-[12px] min-[760px]:shrink-0 min-[760px]:pl-0">
                            <span className="text-ink-400">{item.reason}</span>
                            <span className="rounded-md bg-jade-50 px-2 py-1 font-medium text-jade-700">
                              → {item.suggestedLibraryTitle}
                            </span>
                            <span className="font-mono text-[11px] text-ink-400">
                              {Math.round(item.confidence * 100)}%
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : null}

          {tab === 'clusters' ? (
            <div className="space-y-3">
              {report.clusters.length === 0 ? (
                <p className="py-12 text-center text-[13.5px] text-ink-400">
                  {t(
                    '暂未发现 3 张以上高关联的碎片簇，继续多记录些笔记再来体检吧。',
                    'No clusters of 3+ strongly related notes detected yet.',
                  )}
                </p>
              ) : (
                report.clusters.map((cluster) => (
                  <div
                    key={cluster.id}
                    className="space-y-3 rounded-xl border border-line bg-surface p-3.5"
                  >
                    <div className="flex flex-col gap-2.5 min-[760px]:flex-row min-[760px]:items-center min-[760px]:justify-between">
                      <div className="min-w-0">
                        <h3 className="text-[14.5px] font-semibold text-ink-950">
                          {cluster.themeLabel}
                        </h3>
                        <p className="mt-0.5 text-[12px] text-ink-400">
                          {t(
                            `${cluster.cardIds.length} 张强关联笔记 · 平均相似度 ${Math.round(cluster.avgSimilarity * 100)}%`,
                            `${cluster.cardIds.length} related notes · avg similarity ${Math.round(cluster.avgSimilarity * 100)}%`,
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={synthesizingId === cluster.id}
                        onClick={() => void handleSynthesizeMoc(cluster)}
                        className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-4 text-[13.5px] font-medium text-white active:bg-accent-700 hover:bg-accent-700 disabled:opacity-50 min-[760px]:min-h-[36px] min-[760px]:w-auto min-[760px]:text-[12.5px]"
                      >
                        <Icon name="sparkles" className="h-4 w-4" />
                        <span>
                          {synthesizingId === cluster.id
                            ? t('综合生成中…', 'Synthesizing…')
                            : t('生成主题 MOC 卡', 'Synthesize MOC')}
                        </span>
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {cluster.cardTitles.map((title, i) => (
                        <button
                          key={`${cluster.cardIds[i]}_${i}`}
                          type="button"
                          onClick={() => handleOpenCard(cluster.cardIds[i])}
                          className="min-h-[44px] rounded-xl border border-line-soft bg-paper px-3 text-[12.5px] text-ink-700 active:bg-paper-deep hover:border-accent-400 hover:text-accent-700 min-[760px]:min-h-[32px] min-[760px]:rounded-lg min-[760px]:px-2.5"
                        >
                          {title}
                        </button>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
