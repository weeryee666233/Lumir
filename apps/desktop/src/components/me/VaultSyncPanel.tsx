/**
 * 本地透明 Vault 目录 & WebDAV 增量同步设置卡片（P0-1）。
 *
 * 在 Tauri 桌面端提供完整原生能力：
 * - 选择 / 迁移 / 打开本机 Vault 文件夹（自动输出 `.lumir/db.json` + 可读 `notes/*.md` 镜像 + 自动轮转备份）；
 * - 配置坚果云 / Nextcloud / Alist / 群晖 / 自定义 WebDAV，支持连通性测试与一键增量同步。
 * 在纯浏览器预览下温和提示桌面端专享能力，不抛错。
 */

import { useEffect, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, Input, cn } from '@/components/ui';
import {
  DEFAULT_WEBDAV_CONFIG,
  S3_PRESETS,
  WEBDAV_PRESETS,
  isRemoteSyncConfigured,
  remoteSyncProviderLabel,
  type WebDavConfig,
} from '@lumir/sync/protocol';
import {
  getVaultStatus,
  listVaultBackups,
  openVaultInExplorer,
  pickVaultDirectory,
  readVaultBackup,
  type VaultBackupInfo,
  type VaultStatus,
} from '@/data/tauriVault';
import {
  getWebDavConfig,
  setWebDavConfig,
  testWebDavConnection,
} from '@/data/tauriSync';
import { isTauriRuntime } from '@lumir/core/lib/platform';

function formatSyncTime(ts: number | null): string {
  if (!ts) return '尚未同步';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatBackupTime(ts: number): string {
  if (!ts) return '未知时间';
  const d = new Date(ts);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${hh}:${mm}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const BACKUP_KIND_META: Record<VaultBackupInfo['kind'], { label: string; tone: string }> = {
  hourly: { label: '小时轮转', tone: 'bg-black/[0.05] text-ink-600' },
  conflict: { label: '冲突副本', tone: 'bg-rose-50 text-rose-600' },
  'pre-pull': { label: '拉取前快照', tone: 'bg-amber-50 text-amber-700' },
  external: { label: '外部网盘快照', tone: 'bg-sky-50 text-sky-700' },
  other: { label: '历史快照', tone: 'bg-black/[0.05] text-ink-600' },
};

export function VaultSyncPanel() {
  const { state, actions } = useApp();
  const tauri = isTauriRuntime();

  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [switching, setSwitching] = useState(false);
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [backups, setBackups] = useState<VaultBackupInfo[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [confirmRestoreFile, setConfirmRestoreFile] = useState<string | null>(null);
  const [restoringFile, setRestoringFile] = useState<string | null>(null);

  const [dav, setDav] = useState<WebDavConfig>(DEFAULT_WEBDAV_CONFIG);
  const [davLoaded, setDavLoaded] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [activePresetHint, setActivePresetHint] = useState<string | null>(null);
  const [selfHostGuideOpen, setSelfHostGuideOpen] = useState(false);
  const [davTesting, setDavTesting] = useState(false);
  const [davTestResult, setDavTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [davSaving, setDavSaving] = useState(false);

  const refreshBackups = async () => {
    if (!tauri) return;
    setBackupsLoading(true);
    try {
      const [list, status] = await Promise.all([listVaultBackups(), getVaultStatus()]);
      setBackups(list);
      if (status) setVaultStatus(status);
    } catch {
      // 忽略暂未挂载 Vault 时的列举错误
    } finally {
      setBackupsLoading(false);
    }
  };

  useEffect(() => {
    if (!tauri) return;
    let cancelled = false;
    void Promise.all([getVaultStatus(), getWebDavConfig()])
      .then(([status, cfg]) => {
        if (cancelled) return;
        if (status) setVaultStatus(status);
        setDav(cfg);
      })
      .catch(() => {
        /* 忽略初始化读取失败，仍允许手动配置 */
      })
      .finally(() => {
        if (!cancelled) setDavLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [tauri, state.ui.vaultPath]);

  useEffect(() => {
    if (!tauri || !backupsOpen || state.ui.storageKind !== 'tauri-fs') return;
    void refreshBackups();
  }, [tauri, backupsOpen, state.ui.storageKind, state.ui.webdavLastSyncedAt]);

  const handleRestoreBackup = async (fileName: string) => {
    if (!tauri || restoringFile) return;
    if (confirmRestoreFile !== fileName) {
      setConfirmRestoreFile(fileName);
      return;
    }
    setRestoringFile(fileName);
    setConfirmRestoreFile(null);
    try {
      const raw = await readVaultBackup(fileName);
      const ok = actions.restoreBackup(raw);
      if (ok) {
        actions.showToast(`已从快照 ${fileName} 恢复知识库`);
      }
    } catch (err) {
      actions.reportError(`恢复备份失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRestoringFile(null);
    }
  };

  const handlePickAndSwitch = async (mode: 'migrate' | 'open') => {
    if (!tauri || switching) return;
    setSwitching(true);
    try {
      const picked = await pickVaultDirectory(
        state.ui.vaultPath ?? vaultStatus?.defaultSuggestedPath ?? undefined,
      );
      if (!picked) return;
      const ok = await actions.switchToVault(picked, mode);
      if (ok) {
        const nextStatus = await getVaultStatus();
        if (nextStatus) setVaultStatus(nextStatus);
      }
    } finally {
      setSwitching(false);
    }
  };

  const handleQuickDefaultVault = async () => {
    if (!tauri || switching || !vaultStatus?.defaultSuggestedPath) return;
    setSwitching(true);
    try {
      const ok = await actions.switchToVault(vaultStatus.defaultSuggestedPath, 'migrate');
      if (ok) {
        const nextStatus = await getVaultStatus();
        if (nextStatus) setVaultStatus(nextStatus);
      }
    } finally {
      setSwitching(false);
    }
  };

  const handleSaveWebDav = async () => {
    if (!tauri || davSaving) return;
    setDavSaving(true);
    try {
      const saved = await setWebDavConfig(dav);
      setDav(saved);
      actions.showToast(`${remoteSyncProviderLabel(saved)} 同步配置已保存到本机`);
    } catch (err) {
      actions.reportError(`保存同步配置失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDavSaving(false);
    }
  };

  const handleTestWebDav = async () => {
    if (!tauri || davTesting) return;
    setDavTesting(true);
    setDavTestResult(null);
    try {
      const msg = await testWebDavConnection(dav);
      setDavTestResult({ ok: true, text: msg });
    } catch (err) {
      setDavTestResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDavTesting(false);
    }
  };

  const handleSaveAndSync = async () => {
    if (!tauri || davSaving) return;
    setDavSaving(true);
    try {
      const nextCfg = { ...dav, enabled: true };
      const saved = await setWebDavConfig(nextCfg);
      setDav(saved);
      await actions.syncWebDav();
    } catch (err) {
      actions.reportError(`保存或同步失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDavSaving(false);
    }
  };

  const isVaultActive = state.ui.storageKind === 'tauri-fs' && Boolean(state.ui.vaultPath);

  return (
    <div className="space-y-4">
      {/* 1. 本地透明 Vault 文件夹 */}
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Icon name="folder" className="h-4 w-4 text-accent-600" />
              <h3 className="text-[13.5px] font-semibold text-ink-950">本地透明 Vault 文件夹</h3>
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                  isVaultActive
                    ? 'bg-jade-50 text-jade-700 ring-1 ring-jade-200/80'
                    : 'bg-black/[0.05] text-ink-500',
                )}
              >
                {isVaultActive ? '已启用原生存储' : '当前使用内置 IndexedDB'}
              </span>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-ink-500">
              将数据直接落盘到你指定的本机目录：含原子快照 <code className="rounded bg-paper-deep px-1">.lumir/db.json</code>、小时级自动轮转备份、独立 PDF 原件仓，以及自动镜像的可读 <code className="rounded bg-paper-deep px-1">notes/*.md</code> 文件。
            </p>
          </div>
        </div>

        {!tauri ? (
          <div className="mt-3 rounded-lg border border-line-soft bg-paper/70 px-3 py-2 text-[11.5px] text-ink-500">
            当前运行在浏览器预览模式，数据保存在浏览器 IndexedDB。通过 Lumir 桌面端（Tauri）启动即可挂载任意本地文件夹与 WebDAV 同步。
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {isVaultActive ? (
              <div className="rounded-lg border border-jade-200/70 bg-jade-50/40 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] text-ink-400">当前 Vault 路径</p>
                    <p className="mt-0.5 truncate font-mono text-[12px] font-medium text-ink-900">
                      {state.ui.vaultPath}
                    </p>
                    {vaultStatus ? (
                      <div className="mt-1 space-y-1 text-[11px] text-ink-500">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            已自动保留 {vaultStatus.backupCount} 份历史快照 · notes/ 自动同步 Markdown 镜像
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRestoreFile(null);
                              setBackupsOpen((v) => !v);
                            }}
                            className="font-medium text-accent-600 underline-offset-2 hover:underline"
                          >
                            {backupsOpen ? '收起快照列表' : '浏览与恢复快照'}
                          </button>
                        </div>
                        <p className="inline-flex items-center gap-1.5 rounded bg-sky-50/90 px-2 py-0.5 text-[10.5px] text-sky-700 ring-1 ring-sky-200/70">
                          <span className="h-1.5 w-1.5 rounded-full bg-sky-500" aria-hidden="true" />
                          <span>已开启同步盘热重载（兼容 OneDrive / iCloud / 坚果云同步盘 / Syncthing）</span>
                        </p>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => void openVaultInExplorer(state.ui.vaultPath ?? undefined)}
                    >
                      打开目录
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={switching}
                      onClick={() => void handlePickAndSwitch('open')}
                    >
                      切换 Vault
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={switching}
                      onClick={() => void actions.disconnectVault()}
                    >
                      断开
                    </Button>
                  </div>
                </div>

                {backupsOpen ? (
                  <div className="mt-2.5 border-t border-jade-200/70 pt-2.5">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] font-medium text-ink-700">
                        历史快照与冲突副本（.lumir/backups/）
                      </span>
                      <button
                        type="button"
                        disabled={backupsLoading}
                        onClick={() => void refreshBackups()}
                        className="text-[11px] text-ink-500 hover:text-ink-900"
                      >
                        {backupsLoading ? '刷新中…' : '刷新列表'}
                      </button>
                    </div>
                    {backups.length === 0 ? (
                      <p className="text-[11px] text-ink-400">
                        {backupsLoading ? '正在读取本地备份快照…' : '暂无历史快照（每次整点保存或同步拉取前将自动生成）。'}
                      </p>
                    ) : (
                      <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                        {backups.slice(0, 20).map((item) => {
                          const meta = BACKUP_KIND_META[item.kind] ?? BACKUP_KIND_META.other;
                          const isConfirming = confirmRestoreFile === item.fileName;
                          const isRestoring = restoringFile === item.fileName;
                          return (
                            <div
                              key={item.fileName}
                              className="flex items-center justify-between gap-2 rounded-md border border-line-soft bg-surface/90 px-2.5 py-1.5 text-[11px]"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-medium', meta.tone)}>
                                    {meta.label}
                                  </span>
                                  <span className="truncate font-mono text-ink-800">{item.fileName}</span>
                                </div>
                                <p className="mt-0.5 text-[10.5px] text-ink-400">
                                  {formatBackupTime(item.modifiedAt)} · {formatBytes(item.sizeBytes)}
                                </p>
                              </div>
                              <Button
                                variant={isConfirming ? 'solid' : 'outline'}
                                size="xs"
                                disabled={Boolean(restoringFile)}
                                onClick={() => void handleRestoreBackup(item.fileName)}
                              >
                                {isRestoring ? '恢复中…' : isConfirming ? '确认覆盖恢复' : '恢复'}
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {vaultStatus?.defaultSuggestedPath ? (
                  <Button
                    variant="solid"
                    size="sm"
                    disabled={switching}
                    onClick={() => void handleQuickDefaultVault()}
                  >
                    <Icon name="folder" className="h-3.5 w-3.5" />
                    一键迁移到文档目录 (LumirVault)
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={switching}
                  onClick={() => void handlePickAndSwitch('migrate')}
                >
                  选择文件夹并迁移当前数据…
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={switching}
                  onClick={() => void handlePickAndSwitch('open')}
                >
                  打开已有 Vault…
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. 云端增量同步（WebDAV / S3 对象存储） */}
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Icon name="cloud" className="h-4 w-4 text-accent-600" />
              <h3 className="text-[13.5px] font-semibold text-ink-950">
                云端增量同步（WebDAV / S3 对象存储）
              </h3>
              {state.ui.webdavSyncStatus !== 'idle' ? (
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                    state.ui.webdavSyncStatus === 'synced'
                      ? 'bg-jade-50 text-jade-700'
                      : state.ui.webdavSyncStatus === 'conflict' || state.ui.webdavSyncStatus === 'error'
                        ? 'bg-rose-50 text-rose-600'
                        : 'bg-amber-50 text-amber-700',
                  )}
                >
                  {state.ui.webdavSyncStatus === 'syncing'
                    ? '同步中…'
                    : state.ui.webdavSyncStatus === 'synced'
                      ? `已同步 · ${formatSyncTime(state.ui.webdavLastSyncedAt)}`
                      : state.ui.webdavSyncStatus === 'conflict'
                        ? '存在冲突副本'
                        : '同步失败'}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-ink-500">
              直连坚果云 / Nextcloud / Alist / 群晖 NAS，或直连 Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / 自建 MinIO。内置 gzip 压缩、并发附件传输与实体级三方自动合并，API Key 隔离在本地不上传。
            </p>
          </div>
        </div>

        {!tauri ? (
          <div className="mt-3 rounded-lg border border-line-soft bg-paper/70 px-3 py-2 text-[11.5px] text-ink-500">
            远程同步由桌面端原生 Rust 客户端执行（无浏览器 CORS 限制），请在 Lumir 桌面端配置。
          </div>
        ) : !isVaultActive ? (
          <div className="mt-3 rounded-lg border border-amber-200/70 bg-amber-50/50 px-3 py-2 text-[11.5px] text-amber-800">
            请先在上方启用「本地透明 Vault 文件夹」，即可开启 WebDAV / S3 增量同步。
          </div>
        ) : (
          <div className="mt-3.5 space-y-3">
            {/* 协议切换 */}
            <div className="inline-flex rounded-lg border border-line bg-paper p-0.5">
              <button
                type="button"
                onClick={() => {
                  setDav((prev) => ({ ...prev, provider: 'webdav' }));
                  setDavTestResult(null);
                  setActivePresetHint(null);
                }}
                className={cn(
                  'rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
                  dav.provider !== 's3'
                    ? 'bg-surface text-ink-950 shadow-sm'
                    : 'text-ink-500 hover:text-ink-900',
                )}
              >
                WebDAV 网盘 / NAS
              </button>
              <button
                type="button"
                onClick={() => {
                  setDav((prev) => ({ ...prev, provider: 's3' }));
                  setDavTestResult(null);
                  setActivePresetHint(null);
                }}
                className={cn(
                  'rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
                  dav.provider === 's3'
                    ? 'bg-surface text-ink-950 shadow-sm'
                    : 'text-ink-500 hover:text-ink-900',
                )}
              >
                S3 对象存储（R2 / OSS / COS / MinIO）
              </button>
            </div>

            {dav.provider === 's3' ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-ink-400">对象存储预设：</span>
                  {S3_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setDav((prev) => ({
                          ...prev,
                          s3Endpoint: preset.endpoint,
                          s3Region: preset.region,
                          s3ForcePathStyle: preset.forcePathStyle,
                        }));
                        setActivePresetHint(preset.hint);
                        setDavTestResult(null);
                      }}
                      title={preset.hint}
                      className="press rounded-md border border-line-soft bg-paper px-2 py-0.5 text-[11px] font-medium text-ink-600 hover:border-accent-300 hover:text-accent-700"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                {activePresetHint ? (
                  <p className="rounded-md bg-sky-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-sky-800">
                    {activePresetHint}
                  </p>
                ) : null}

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="col-span-2 block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">S3 Endpoint 地址</span>
                    <Input
                      value={dav.s3Endpoint}
                      onChange={(e) => setDav((prev) => ({ ...prev, s3Endpoint: e.target.value }))}
                      placeholder="https://<account-id>.r2.cloudflarestorage.com"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">Bucket 存储桶名</span>
                    <Input
                      value={dav.s3Bucket}
                      onChange={(e) => setDav((prev) => ({ ...prev, s3Bucket: e.target.value }))}
                      placeholder="lumir-vault"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">Region 地域</span>
                    <Input
                      value={dav.s3Region}
                      onChange={(e) => setDav((prev) => ({ ...prev, s3Region: e.target.value }))}
                      placeholder="auto"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">Access Key ID</span>
                    <Input
                      value={dav.s3AccessKeyId}
                      onChange={(e) => setDav((prev) => ({ ...prev, s3AccessKeyId: e.target.value }))}
                      placeholder="Access Key（仅存本机）"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="flex items-center justify-between text-[11.5px] font-medium text-ink-700">
                      <span>Secret Access Key</span>
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="text-[10.5px] text-ink-400 hover:text-ink-700"
                      >
                        {showPassword ? '隐藏' : '显示'}
                      </button>
                    </span>
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      value={dav.s3SecretAccessKey}
                      onChange={(e) => setDav((prev) => ({ ...prev, s3SecretAccessKey: e.target.value }))}
                      placeholder="Secret Key（仅存本机）"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">远端前缀目录</span>
                    <Input
                      value={dav.s3Prefix}
                      onChange={(e) => setDav((prev) => ({ ...prev, s3Prefix: e.target.value }))}
                      placeholder="LumirVault"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="flex flex-col justify-end space-y-1 pb-1">
                    <span className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-ink-700">
                      <input
                        type="checkbox"
                        checked={dav.s3ForcePathStyle}
                        onChange={(e) =>
                          setDav((prev) => ({ ...prev, s3ForcePathStyle: e.target.checked }))
                        }
                        disabled={!davLoaded}
                        className="rounded border-line accent-accent-600"
                      />
                      <span>强制 Path-Style</span>
                    </span>
                    <span className="text-[10.5px] leading-tight text-ink-400">
                      R2 / MinIO / B2 开启；阿里云 OSS / 腾讯云 COS 请关闭
                    </span>
                  </label>
                </div>
              </>
            ) : (
              <>
                {/* WebDAV 快捷预设 */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-ink-400">服务商预设：</span>
                  {WEBDAV_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        if (preset.url) setDav((prev) => ({ ...prev, url: preset.url }));
                        setActivePresetHint(preset.hint);
                        setDavTestResult(null);
                      }}
                      title={preset.hint}
                      className="press rounded-md border border-line-soft bg-paper px-2 py-0.5 text-[11px] font-medium text-ink-600 hover:border-accent-300 hover:text-accent-700"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                {activePresetHint ? (
                  <p className="rounded-md bg-sky-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-sky-800">
                    {activePresetHint}
                  </p>
                ) : null}

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="col-span-2 block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">WebDAV 服务器地址</span>
                    <Input
                      value={dav.url}
                      onChange={(e) => setDav((prev) => ({ ...prev, url: e.target.value }))}
                      placeholder="https://dav.jianguoyun.com/dav/"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">用户名 / 账号</span>
                    <Input
                      value={dav.username}
                      onChange={(e) => setDav((prev) => ({ ...prev, username: e.target.value }))}
                      placeholder="name@example.com"
                      disabled={!davLoaded}
                      className="h-8 text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="flex items-center justify-between text-[11.5px] font-medium text-ink-700">
                      <span>应用专用密码</span>
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="text-[10.5px] text-ink-400 hover:text-ink-700"
                      >
                        {showPassword ? '隐藏' : '显示'}
                      </button>
                    </span>
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      value={dav.password}
                      onChange={(e) => setDav((prev) => ({ ...prev, password: e.target.value }))}
                      placeholder="应用密码（仅存本机）"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>

                  <label className="col-span-2 block space-y-1">
                    <span className="text-[11.5px] font-medium text-ink-700">远端文件夹名</span>
                    <Input
                      value={dav.remoteDir}
                      onChange={(e) => setDav((prev) => ({ ...prev, remoteDir: e.target.value }))}
                      placeholder="LumirVault"
                      disabled={!davLoaded}
                      className="h-8 font-mono text-[12px]"
                    />
                  </label>
                </div>
              </>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <label className="col-span-2 block space-y-1">
                <span className="text-[11.5px] font-medium text-ink-700">兜底轮询（分钟）</span>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    value={dav.autoSyncMinutes}
                    onChange={(e) =>
                      setDav((prev) => ({
                        ...prev,
                        autoSyncMinutes: Math.max(1, Math.min(120, Number(e.target.value) || 5)),
                      }))
                    }
                    disabled={!davLoaded}
                    className="h-8 w-24 font-mono text-[12px]"
                  />
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-700">
                    <input
                      type="checkbox"
                      checked={dav.enabled}
                      onChange={(e) => setDav((prev) => ({ ...prev, enabled: e.target.checked }))}
                      className="rounded border-line accent-accent-600"
                    />
                    <span>启用自动同步</span>
                  </label>
                </div>
              </label>

              <div className="col-span-2 rounded-lg border border-line-soft bg-paper/60 px-3 py-2.5">
                <p className="mb-2 text-[11px] font-medium text-ink-600">智能同步策略（自动合并 + 事件驱动）</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-ink-700">
                    <input
                      type="checkbox"
                      checked={dav.syncOnStartup}
                      onChange={(e) => setDav((prev) => ({ ...prev, syncOnStartup: e.target.checked }))}
                      disabled={!davLoaded}
                      className="rounded border-line accent-accent-600"
                    />
                    <span>启动时自动检查并拉取</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-ink-700">
                    <input
                      type="checkbox"
                      checked={dav.syncOnFocus}
                      onChange={(e) => setDav((prev) => ({ ...prev, syncOnFocus: e.target.checked }))}
                      disabled={!davLoaded}
                      className="rounded border-line accent-accent-600"
                    />
                    <span>切回窗口 / 恢复联网时检查</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-ink-700">
                    <input
                      type="checkbox"
                      checked={dav.syncOnEdit}
                      onChange={(e) => setDav((prev) => ({ ...prev, syncOnEdit: e.target.checked }))}
                      disabled={!davLoaded}
                      className="rounded border-line accent-accent-600"
                    />
                    <span>编辑停笔</span>
                    <Input
                      type="number"
                      min={5}
                      max={300}
                      value={dav.editDebounceSeconds}
                      onChange={(e) =>
                        setDav((prev) => ({
                          ...prev,
                          editDebounceSeconds: Math.max(5, Math.min(300, Number(e.target.value) || 20)),
                        }))
                      }
                      disabled={!davLoaded || !dav.syncOnEdit}
                      className="h-6 w-14 px-1.5 text-center font-mono text-[11px]"
                    />
                    <span>秒后自动推送</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-ink-700">
                    <input
                      type="checkbox"
                      checked={dav.autoMerge}
                      onChange={(e) => setDav((prev) => ({ ...prev, autoMerge: e.target.checked }))}
                      disabled={!davLoaded}
                      className="rounded border-line accent-accent-600"
                    />
                    <span>多端修改自动合并（冲突保留副本卡）</span>
                  </label>
                </div>
              </div>
            </div>

            {davTestResult ? (
              <p
                className={cn(
                  'rounded-lg px-3 py-1.5 text-[11.5px]',
                  davTestResult.ok ? 'bg-jade-50 text-jade-700' : 'bg-rose-50 text-rose-600',
                )}
              >
                {davTestResult.text}
              </p>
            ) : null}

            {state.ui.webdavSyncMessage ? (
              <p className="text-[11.5px] text-ink-500">最近状态：{state.ui.webdavSyncMessage}</p>
            ) : null}

            {state.ui.webdavSyncStatus === 'conflict' ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50/75 p-3">
                <p className="text-[12px] font-semibold text-rose-700">检测到多端并发修改冲突</p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-rose-700/90">
                  {state.ui.webdavInkConflict
                    ? '请先在两端导出完整备份。下方选择会覆盖所有冲突页的另一版墨迹，卡片仍按原规则合并。'
                    : '请选择保留的知识库版本。强制推送或拉取会覆盖另一端的卡片和冲突页墨迹，请先导出备份。'}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    variant="solid"
                    size="xs"
                    onClick={() => void actions.syncWebDav(state.ui.webdavInkConflict ? 'ink_local' : 'force_push')}
                  >
                    {state.ui.webdavInkConflict ? '保留本机墨迹' : '保留本机版本并强推至云端'}
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => void actions.syncWebDav(state.ui.webdavInkConflict ? 'ink_remote' : 'force_pull')}
                  >
                    {state.ui.webdavInkConflict ? '保留云端墨迹' : '采用云端版本覆盖本机'}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                variant="solid"
                size="sm"
                disabled={state.ui.webdavSyncStatus === 'syncing' || !isRemoteSyncConfigured(dav)}
                onClick={() => void handleSaveAndSync()}
              >
                <Icon name="refresh" className="h-3.5 w-3.5" />
                {state.ui.webdavSyncStatus === 'syncing' ? '正在同步…' : '保存并立即同步'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={davTesting || !isRemoteSyncConfigured(dav)}
                onClick={() => void handleTestWebDav()}
              >
                {davTesting ? '测试中…' : '测试连接'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={davSaving}
                onClick={() => void handleSaveWebDav()}
              >
                仅保存配置
              </Button>
            </div>

            <div className="border-t border-line-soft pt-2.5">
              <button
                type="button"
                onClick={() => setSelfHostGuideOpen((v) => !v)}
                className="text-[11.5px] font-medium text-ink-600 hover:text-accent-700"
              >
                {selfHostGuideOpen ? '收起自建同步服务器部署参考' : '展开自建同步服务器部署参考（R2 / Docker / CF Workers）'}
              </button>
              {selfHostGuideOpen ? (
                <div className="mt-2 space-y-1.5 rounded-lg border border-line-soft bg-paper/70 px-3 py-2.5 text-[11px] leading-relaxed text-ink-600">
                  <p>
                    <strong className="text-ink-800">1. Cloudflare R2 直连（推荐，免运维）</strong>：免费 10GB + 零流量费，切到上方「S3 对象存储」选择 Cloudflare R2 预设填入密钥即可。
                  </p>
                  <p>
                    <strong className="text-ink-800">2. Docker 一键 dufs（最轻自建 WebDAV）</strong>：运行{' '}
                    <code className="rounded bg-paper-deep px-1">docker compose -f deploy/self-hosted-sync/docker-compose.dufs.yml up -d</code>，填入{' '}
                    <code className="rounded bg-paper-deep px-1">http://127.0.0.1:5005/</code>。
                  </p>
                  <p>
                    <strong className="text-ink-800">3. Docker 一键 MinIO（自建 S3 对象存储）</strong>：运行{' '}
                    <code className="rounded bg-paper-deep px-1">docker compose -f deploy/self-hosted-sync/docker-compose.minio.yml up -d</code>，切到 S3 预设填入 MinIO。
                  </p>
                  <p>
                    <strong className="text-ink-800">4. Cloudflare Workers + R2（免费无服务器 WebDAV）</strong>：见{' '}
                    <code className="rounded bg-paper-deep px-1">deploy/self-hosted-sync/README.md</code>，部署后供任意 WebDAV 客户端复用。
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
