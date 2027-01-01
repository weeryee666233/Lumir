/**
 * AI 知识园丁（KnowledgeGardenerModal）：全库/单库主动体检与提案式自组织工作台。
 *
 * 通过 `OPEN_AI_GARDENER_EVENT` 全局呼出：
 * - 实时计算 0–100 知识库健康度分值（完全本地离线，零 API 成本）；
 * - 4 大体检维度：孤岛卡片补双链 / 疑似重复笔记 / 收集箱归库建议 / 涌现主题簇综合 MOC；
 * - 所有写入动作均走 `actions.applyAiProposal(...)`，可一键 `Ctrl+Z` 撤回。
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
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
        actions.issueToast(t(`远程模型异常，已用本地规则生成 MOC（${warning}）`, `Used local synthesis (${warning})`));
      } else {
        actions.issueToast(t(`已生成主题 MOC「${cluster.themeLabel}」`, `Created MOC "${cluster.themeLabel}"`), true);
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
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="flex h-[min(84vh,680px)] w-[min(92vw,940px)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-popover">
        {/* 顶栏 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Icon name="sparkles" className="h-4 w-4 text-accent-600" />
            <h2 className="text-[14px] font-semibold text-ink-950">
              {t('AI 知识园丁 · 知识体检', 'AI Knowledge Gardener')}
            </h2>
            <span className={cn('rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums', scoreTone)}>
              {t(`健康度 ${report.healthScore}`, `Health ${report.healthScore}`)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={libraryFilter}
              onChange={(e) => setLibraryFilter(e.target.value)}
              className="h-7 rounded-lg border border-line bg-paper px-2 text-[12px] text-ink-700 outline-none"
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
              title={t('重新体检', 'Rescan')}
              className="press grid h-7 w-7 place-items-center rounded-lg border border-line bg-paper text-ink-600 hover:bg-paper-deep"
            >
              <Icon name="refresh" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('关闭', 'Close')}
              className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05] hover:text-ink-900"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tab 导航 */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-paper/50 px-4 py-2">
          <div className="flex items-center gap-1 overflow-x-auto">
            {tabs.map((tb) => (
              <button
                key={tb.id}
                type="button"
                onClick={() => setTab(tb.id)}
                className={cn(
                  'press inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors',
                  tab === tb.id
                    ? 'bg-surface text-ink-950 shadow-hairline'
                    : 'text-ink-500 hover:bg-black/[0.04] hover:text-ink-900',
                )}
              >
                <span>{tb.label}</span>
                <span className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-500">
                  {tb.count}
                </span>
              </button>
            ))}
          </div>
          <span className="hidden text-[11px] text-ink-400 sm:inline">
            {t(`已扫描 ${report.totalCards} 张笔记 · 所有改动支持 Ctrl+Z 撤销`, `Scanned ${report.totalCards} notes · Undoable`)}
          </span>
        </div>

        {/* 主体 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tab === 'orphans' ? (
            <div className="space-y-3">
              {report.orphans.length === 0 ? (
                <p className="py-12 text-center text-[13px] text-ink-400">
                  {t('太棒了，当前没有完全孤立的笔记卡片。', 'Great — no completely orphaned notes found.')}
                </p>
              ) : (
                <>
                  {linkableOrphans.length > 0 ? (
                    <div className="flex items-center justify-between rounded-xl border border-accent-200 bg-accent-50/50 px-3.5 py-2.5">
                      <span className="text-[12.5px] text-ink-800">
                        {t(
                          `已为 ${linkableOrphans.length} 张孤岛卡片找到语义关联推荐对象`,
                          `Found semantic link suggestions for ${linkableOrphans.length} orphan notes`,
                        )}
                      </span>
                      <button
                        type="button"
                        disabled={checkedOrphans.length === 0}
                        onClick={handleApplyOrphanLinks}
                        className="press h-7 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                      >
                        {t(`一键补齐双链 (${checkedOrphans.length})`, `Link Selected (${checkedOrphans.length})`)}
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
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            {canLink ? (
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedOrphans((prev) => ({ ...prev, [o.cardId]: e.target.checked }))
                                }
                                className="h-3.5 w-3.5 rounded border-line-strong accent-accent-600"
                              />
                            ) : (
                              <span className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                actions.openEditor(o.cardId, 'peek');
                              }}
                              className="truncate text-left text-[13px] font-medium text-ink-900 hover:text-accent-700"
                            >
                              {o.cardTitle}
                            </button>
                          </div>
                          {canLink ? (
                            <div className="flex items-center gap-1.5 text-[11.5px] text-ink-500">
                              <span>→</span>
                              <span className="rounded bg-accent-50 px-2 py-0.5 font-medium text-accent-700">
                                [[{o.suggestedTargetTitle}]]
                              </span>
                              <span className="font-mono text-[10.5px] text-ink-400">
                                {Math.round(o.similarity * 100)}%
                              </span>
                            </div>
                          ) : (
                            <span className="text-[11px] text-ink-400">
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
                <p className="py-12 text-center text-[13px] text-ink-400">
                  {t('未检测到高度重复或同名的笔记。', 'No near-duplicate notes detected.')}
                </p>
              ) : (
                report.duplicates.map((pair, idx) => (
                  <div
                    key={`${pair.cardAId}_${pair.cardBId}_${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[12.5px]">
                      <button
                        type="button"
                        onClick={() => actions.openEditor(pair.cardAId, 'peek')}
                        className="truncate font-medium text-ink-900 hover:text-accent-700"
                      >
                        {pair.cardATitle}
                      </button>
                      <span className="text-ink-300">⇄</span>
                      <button
                        type="button"
                        onClick={() => actions.openEditor(pair.cardBId, 'peek')}
                        className="truncate font-medium text-ink-900 hover:text-accent-700"
                      >
                        {pair.cardBTitle}
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800">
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
                        className="press rounded-md border border-line px-2 py-0.5 text-[11px] text-ink-700 hover:border-accent-400 hover:text-accent-700"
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
                <p className="py-12 text-center text-[13px] text-ink-400">
                  {t('收集箱已足够干净，或暂无高置信度归库建议。', 'Inbox is clean or no confident suggestions yet.')}
                </p>
              ) : (
                <>
                  <div className="flex items-center justify-between rounded-xl border border-accent-200 bg-accent-50/50 px-3.5 py-2.5">
                    <span className="text-[12.5px] text-ink-800">
                      {t(
                        `检测到 ${report.inboxSuggestions.length} 张收集箱卡片可自动建议归库`,
                        `${report.inboxSuggestions.length} inbox notes have suggested target libraries`,
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={checkedInbox.length === 0}
                      onClick={handleApplyInboxOrganize}
                      className="press h-7 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                    >
                      {t(`一键按建议归库 (${checkedInbox.length})`, `Organize (${checkedInbox.length})`)}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {report.inboxSuggestions.map((item) => {
                      const checked = selectedInbox[item.cardId] !== false;
                      return (
                        <div
                          key={item.cardId}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedInbox((prev) => ({ ...prev, [item.cardId]: e.target.checked }))
                              }
                              className="h-3.5 w-3.5 rounded border-line-strong accent-accent-600"
                            />
                            <button
                              type="button"
                              onClick={() => actions.openEditor(item.cardId, 'peek')}
                              className="truncate text-left text-[13px] font-medium text-ink-900 hover:text-accent-700"
                            >
                              {item.cardTitle}
                            </button>
                          </div>
                          <div className="flex items-center gap-2 text-[11.5px]">
                            <span className="text-ink-400">{item.reason}</span>
                            <span className="rounded bg-jade-50 px-2 py-0.5 font-medium text-jade-700">
                              → {item.suggestedLibraryTitle}
                            </span>
                            <span className="font-mono text-[10.5px] text-ink-400">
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
                <p className="py-12 text-center text-[13px] text-ink-400">
                  {t('暂未发现 3 张以上高关联的碎片簇，继续多记录些笔记再来体检吧。', 'No clusters of 3+ strongly related notes detected yet.')}
                </p>
              ) : (
                report.clusters.map((cluster) => (
                  <div
                    key={cluster.id}
                    className="rounded-xl border border-line bg-surface p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-[13.5px] font-semibold text-ink-950">{cluster.themeLabel}</h3>
                        <p className="mt-0.5 text-[11.5px] text-ink-400">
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
                        className="press inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent-600 px-3 text-[12px] font-medium text-white hover:bg-accent-700 disabled:opacity-50"
                      >
                        <Icon name="sparkles" className="h-3.5 w-3.5" />
                        <span>
                          {synthesizingId === cluster.id
                            ? t('综合生成中…', 'Synthesizing…')
                            : t('生成主题 MOC 卡', 'Synthesize MOC')}
                        </span>
                      </button>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {cluster.cardTitles.map((title, i) => (
                        <button
                          key={`${cluster.cardIds[i]}_${i}`}
                          type="button"
                          onClick={() => actions.openEditor(cluster.cardIds[i], 'peek')}
                          className="rounded-md border border-line-soft bg-paper px-2 py-0.5 text-[11.5px] text-ink-700 hover:border-accent-300 hover:text-accent-700"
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
