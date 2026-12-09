/**
 * 编辑器内图片块的长按操作面板 + 全屏大图查看。
 *
 * 为什么单独成文件：DocEditorSheet 已经很大，图片菜单只关心"展示与动作"，
 * 具体删除 / 改 previewWidth 由宿主拿着 BlockNote editor 执行；这里只负责
 * 复制 / 分享这类浏览器能力，以及手感与可达性。
 *
 * 约束：
 * - 只用现有 Sheet / Icon / token，不引入新依赖、不写死颜色；
 * - 复制优先写 image/png；不支持时退回复制地址（复用 lib/clipboard 的 writeClipboard）；
 * - 分享只用 Web Share API（navigator.canShare），没有就下载文件——不假装有 Capacitor 插件；
 * - 大图查看不依赖编辑器工具栏，深色底、contain、Esc / × / 点空白关闭。
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { cn } from '@/components/ui';
import { writeClipboard } from '@/lib/clipboard';
import {
  IMAGE_PREVIEW_WIDTH_MAX,
  IMAGE_PREVIEW_WIDTH_MIN,
  IMAGE_PREVIEW_WIDTH_PRESETS,
  IMAGE_PREVIEW_WIDTH_STEP,
  clampImagePreviewWidth,
  ensureImageFileName,
  formatImageDisplaySize,
  imageBlobToPngBlob,
  imageDisplaySizeOf,
  imageUrlToBlob,
} from '@/lib/image';

export interface ImageActionTarget {
  blockId: string;
  url: string;
  name: string;
  /** BlockNote image 块的 previewWidth；undefined = 原始/全宽 */
  previewWidth?: number;
}

export interface ImageActionSheetProps {
  target: ImageActionTarget | null;
  onClose: () => void;
  onView: () => void;
  /**
   * 改显示宽度（滑条 / 档位）。宿主负责 updateBlock + 自动保存；
   * 面板保持打开，方便连续调。
   */
  onPreviewWidthChange: (width: number) => void;
  /** 复制成功后由宿主删除块（宿主负责编辑器历史与自动保存） */
  onCut: () => void;
  onDelete: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError',
  );
}

/** 当前显示宽度：没设过 previewWidth 的旧图按"全宽"算（它本来就近全宽显示）。 */
export function imagePreviewModeOf(previewWidth: number | undefined): 'compact' | 'wide' {
  return clampImagePreviewWidth(previewWidth) <= 300 ? 'compact' : 'wide';
}

function canWriteImageToClipboard(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  );
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 给浏览器一点时间开始下载再释放
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

interface ActionRowProps {
  icon: ReactNode;
  label: string;
  hint?: string;
  tone?: 'default' | 'danger';
  disabled?: boolean;
  onClick: () => void;
}

function ActionRow({ icon, label, hint, tone = 'default', disabled = false, onClick }: ActionRowProps) {
  const danger = tone === 'danger';
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'press flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left text-body',
        'disabled:pointer-events-none disabled:opacity-40',
        danger ? 'text-rose-600 hover:bg-rose-50' : 'text-ink-700 hover:bg-paper-deep',
      )}
    >
      <span
        className={cn(
          'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
          danger ? 'bg-rose-50 text-rose-500' : 'bg-black/[0.04] text-ink-500',
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint ? <span className="shrink-0 text-micro text-ink-400">{hint}</span> : null}
    </button>
  );
}

interface WidthPickerProps {
  /** 当前显示宽度（已 clamp） */
  value: number;
  /** 原始像素（图片加载完成后才有） */
  natural: { width: number; height: number } | null;
  /** 拖动中：只更新面板里的实时宽高，不写编辑器 */
  onDraft: (width: number) => void;
  /** 松手 / 点档位 / 键盘调整结束：写一次编辑器 */
  onCommit: (width: number) => void;
}

/** 四档快捷宽度（与滑条同一网格）。 */
const WIDTH_TICKS = [
  { width: 180, label: '小' },
  { width: 300, label: '中' },
  { width: 480, label: '大' },
  { width: 720, label: '全宽' },
] as const;

/**
 * 显示宽度选择：120–720 滑条（步长 20）+ 四档快捷 + 实时「宽 × 高」。
 * 手感：拖动滑条时只更新面板里的数字（跟手），松手才落库一次——
 * 避免把一个 drag 拆成几十个撤销步骤。
 */
function ImageWidthPicker({ value, natural, onDraft, onCommit }: WidthPickerProps) {
  const clamped = clampImagePreviewWidth(value);
  const percent = ((clamped - IMAGE_PREVIEW_WIDTH_MIN) / (IMAGE_PREVIEW_WIDTH_MAX - IMAGE_PREVIEW_WIDTH_MIN)) * 100;
  const size = imageDisplaySizeOf(clamped, natural?.width, natural?.height);

  return (
    <div className="rounded-xl bg-black/[0.03] p-2">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <span className="text-micro font-semibold text-ink-400">显示宽度</span>
        <span
          aria-live="polite"
          data-image-size-label="true"
          className="font-mono text-caption font-semibold tabular-nums text-accent-600"
        >
          {formatImageDisplaySize(size, clamped)}
        </span>
      </div>
      <input
        type="range"
        className="range-slider"
        style={{ '--fill': `${percent}%` } as CSSProperties}
        min={IMAGE_PREVIEW_WIDTH_MIN}
        max={IMAGE_PREVIEW_WIDTH_MAX}
        step={IMAGE_PREVIEW_WIDTH_STEP}
        value={clamped}
        aria-label="图片显示宽度"
        aria-valuetext={`${clamped} 像素宽`}
        onChange={(event) => onDraft(Number(event.target.value))}
        onPointerUp={(event) => onCommit(Number(event.currentTarget.value))}
        onPointerCancel={(event) => onCommit(Number(event.currentTarget.value))}
        onKeyUp={(event) => onCommit(Number(event.currentTarget.value))}
        onBlur={(event) => onCommit(Number(event.currentTarget.value))}
      />
      <div className="mt-1.5 grid grid-cols-4 gap-1" role="group" aria-label="图片宽度档位">
        {WIDTH_TICKS.map((tick) => {
          const active = clamped === tick.width;
          return (
            <button
              key={tick.width}
              type="button"
              aria-pressed={active}
              onClick={() => {
                onDraft(tick.width);
                onCommit(tick.width);
              }}
              className={cn(
                'press flex h-9 flex-col items-center justify-center rounded-lg text-caption leading-none transition-colors',
                active
                  ? 'bg-surface font-semibold text-accent-700 shadow-hairline'
                  : 'text-ink-500 hover:bg-paper-deep',
              )}
            >
              <span>{tick.label}</span>
              <span className="mt-0.5 font-mono text-micro tabular-nums text-ink-400">{tick.width}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-1 px-1 text-micro leading-4 text-ink-400">
        拖动滑条实时预览宽 × 高，松手保存；也可以直接点档位。
      </p>
    </div>
  );
}

export function ImageActionSheet({
  target,
  onClose,
  onView,
  onPreviewWidthChange,
  onCut,
  onDelete,
}: ImageActionSheetProps) {
  const { actions } = useApp();
  const [pending, setPending] = useState<'copy' | 'cut' | 'share' | null>(null);
  // 异步动作期间 target 可能被宿主清空，用 ref 保住这一份快照
  const targetRef = useRef<ImageActionTarget | null>(target);
  targetRef.current = target;

  // ---- 显示宽度（滑条草稿 + 松手落库） ----
  const [width, setWidth] = useState(() => clampImagePreviewWidth(target?.previewWidth));
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const previewWidthRef = useRef(target?.previewWidth);
  previewWidthRef.current = target?.previewWidth;
  const targetBlockId = target?.blockId;
  useEffect(() => {
    if (!targetBlockId) return;
    setWidth(clampImagePreviewWidth(previewWidthRef.current));
    setNatural(null);
  }, [targetBlockId]);
  const draftWidth = useCallback((next: number) => setWidth(clampImagePreviewWidth(next)), []);
  const commitWidth = useCallback(
    (next: number) => {
      const clamped = clampImagePreviewWidth(next);
      setWidth(clamped);
      // 跟当前值一样就不写库（避免点开面板 / 点同一档位也压一条撤销记录）
      if (clamped !== clampImagePreviewWidth(previewWidthRef.current)) onPreviewWidthChange(clamped);
    },
    [onPreviewWidthChange],
  );
  /**
   * 长按 / 右键是"按下时就打开面板、松手后才派发 click"：
   * 如果这个 click 落在 Sheet 的遮罩上，会把刚打开的面板立刻关掉。
   * 打开后的 500ms 内忽略关闭请求（Esc 由宿主直接清 state，不受影响）。
   */
  const openedAtRef = useRef(0);
  useLayoutEffect(() => {
    if (target) openedAtRef.current = performance.now();
  }, [target]);
  const requestClose = useCallback(() => {
    if (target && performance.now() - openedAtRef.current < 500) return;
    onClose();
  }, [onClose, target]);

  // 面板关闭时清掉 pending，避免下一次打开残留"正在复制…"
  useEffect(() => {
    if (!target) setPending(null);
  }, [target]);

  /** @returns 'image' = 图片本身已进剪贴板；'text' = 只复制了地址/数据 */
  const copyTarget = useCallback(async (): Promise<'image' | 'text'> => {
    const current = targetRef.current;
    if (!current?.url) throw new Error('图片已不在编辑器里');
    const blob = await imageUrlToBlob(current.url);
    if (canWriteImageToClipboard()) {
      try {
        const png = await imageBlobToPngBlob(blob);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
        return 'image';
      } catch {
        // 某些 WebView 有 ClipboardItem 但仍拒绝 write：退回复制地址
      }
    }
    await writeClipboard(current.url);
    return 'text';
  }, []);

  const handleCopy = useCallback(async () => {
    if (pending) return;
    setPending('copy');
    try {
      const mode = await copyTarget();
      actions.issueToast(
        mode === 'image'
          ? '图片已复制为 PNG，可以直接粘贴到聊天或相册'
          : '当前环境不支持复制图片，已复制图片地址 / 数据',
      );
      onClose();
    } catch (error) {
      actions.reportError(`复制图片失败：${errorMessage(error)}`);
    } finally {
      setPending(null);
    }
  }, [actions, copyTarget, onClose, pending]);

  const handleCut = useCallback(async () => {
    if (pending) return;
    setPending('cut');
    try {
      const mode = await copyTarget();
      onCut();
      actions.issueToast(
        mode === 'image'
          ? '已复制图片并从文档剪切，可用编辑器撤销'
          : '已复制图片地址并从文档剪切，可用编辑器撤销',
      );
    } catch (error) {
      actions.reportError(`剪切图片失败：${errorMessage(error)}`);
    } finally {
      setPending(null);
    }
  }, [actions, copyTarget, onCut, pending]);

  const handleShare = useCallback(async () => {
    if (pending) return;
    const current = targetRef.current;
    if (!current?.url) {
      actions.reportError('分享失败：图片已不在编辑器里');
      return;
    }
    setPending('share');
    try {
      const blob = await imageUrlToBlob(current.url);
      const fileName = ensureImageFileName(current.name, blob.type);
      const file = new File([blob], fileName, { type: blob.type || 'image/png' });
      const shareData: ShareData = { files: [file], title: current.name || '分享图片' };
      const canShareFiles =
        typeof navigator.canShare === 'function' &&
        typeof navigator.share === 'function' &&
        navigator.canShare(shareData);
      if (canShareFiles) {
        try {
          await navigator.share(shareData);
        } catch (error) {
          if (isAbortError(error)) return; // 用户取消：不当成失败
          throw error;
        }
        actions.issueToast('已调起系统分享');
      } else {
        downloadBlob(blob, fileName);
        actions.issueToast('当前环境不支持系统分享，已下载图片文件');
      }
      onClose();
    } catch (error) {
      actions.reportError(`分享图片失败：${errorMessage(error)}`);
    } finally {
      setPending(null);
    }
  }, [actions, onClose, pending]);

  if (!target) return null;

  const busy = pending !== null;

  return (
    <Sheet
      open
      onClose={requestClose}
      size="sm"
      title="图片操作"
      subtitle={target.name || '来自文档的图片'}
      ariaLabel="图片操作"
    >
      <div
        data-image-panel="true"
        className="flex items-center gap-3 border-b border-line-soft px-5 py-3"
      >
        <img
          src={target.url}
          alt=""
          draggable={false}
          onLoad={(event) =>
            setNatural({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          className="h-14 w-14 shrink-0 rounded-xl border border-line bg-paper-deep object-cover"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-caption font-medium text-ink-700">{target.name || '图片'}</p>
          <p className="mt-0.5 text-micro leading-4 text-ink-400">
            右键点击图片可随时打开此面板
          </p>
        </div>
      </div>

      <div className="px-3 py-2">
        <ImageWidthPicker value={width} natural={natural} onDraft={draftWidth} onCommit={commitWidth} />

        <div role="menu" aria-label="图片操作" className="mt-1.5 flex flex-col">
          <ActionRow
            icon={<Icon name="eye" className="h-4 w-4" />}
            label="查看大图"
            hint="全屏"
            onClick={onView}
          />
          <ActionRow
            icon={<Icon name="copy" className="h-4 w-4" />}
            label={pending === 'copy' ? '正在复制…' : '复制图片'}
            hint={busy ? undefined : 'PNG'}
            disabled={busy}
            onClick={() => void handleCopy()}
          />
          <ActionRow
            icon={<Icon name="detach" className="h-4 w-4" />}
            label={pending === 'cut' ? '正在剪切…' : '剪切'}
            hint="复制后移除"
            disabled={busy}
            onClick={() => void handleCut()}
          />
          <ActionRow
            icon={<Icon name="arrowUpRight" className="h-4 w-4" />}
            label={pending === 'share' ? '正在分享…' : '分享'}
            hint="系统分享 / 下载"
            disabled={busy}
            onClick={() => void handleShare()}
          />
          <div className="my-1 h-px bg-line-soft" role="separator" />
          <ActionRow
            icon={<Icon name="trash" className="h-4 w-4" />}
            label="删除图片"
            tone="danger"
            disabled={busy}
            onClick={onDelete}
          />
        </div>

        <p className="px-2 pb-1 pt-1.5 text-micro leading-4 text-ink-300">
          图片只保存在本机文档里。剪切 / 删除后可在编辑器顶部用「撤销」恢复。
        </p>
      </div>
    </Sheet>
  );
}

export interface ImageLightboxProps {
  open: boolean;
  url: string;
  name?: string;
  onClose: () => void;
}

/**
 * 全屏大图：深色底、默认 contain；「原始大小」切到 1:1，超出屏幕时可滚动查看。
 * Esc 由宿主（DocEditorSheet）统一处理，保证一次 Esc 只关一层。
 */
export function ImageLightbox({ open, url, name, onClose }: ImageLightboxProps) {
  const [actualSize, setActualSize] = useState(false);

  useEffect(() => {
    if (!open) setActualSize(false);
  }, [open]);

  if (!open) return null;

  const closeOnBlank = (event: MouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`查看大图${name ? `：${name}` : ''}`}
      className="absolute inset-0 z-[95] flex animate-mask-in flex-col bg-ink-950/98"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-2 pt-safe text-white/75">
        <span className="min-w-0 flex-1 truncate px-2 text-caption">{name || '查看大图'}</span>
        <button
          type="button"
          onClick={() => setActualSize((value) => !value)}
          className="press rounded-lg px-2.5 py-1.5 text-micro font-medium text-white/70 hover:bg-white/10 hover:text-white"
        >
          {actualSize ? '适应屏幕' : '原始大小'}
        </button>
        <button
          type="button"
          aria-label="关闭大图"
          onClick={onClose}
          className="press grid h-9 w-9 place-items-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white"
        >
          <Icon name="close" className="h-[18px] w-[18px]" />
        </button>
      </div>

      <div className="relative min-h-0 flex-1 overflow-auto" onClick={closeOnBlank}>
        <div
          className={cn(
            'flex min-h-full w-full p-4',
            actualSize ? 'w-max min-w-full items-start justify-start' : 'items-center justify-center',
          )}
          onClick={closeOnBlank}
        >
          <img
            src={url}
            alt={name || '大图'}
            draggable={false}
            onClick={(event) => event.stopPropagation()}
            className={cn(
              'select-none rounded-lg',
              actualSize
                ? 'max-h-none max-w-none'
                : 'max-h-[calc(100dvh-7.5rem)] max-w-full object-contain',
            )}
          />
        </div>
      </div>

      <p className="shrink-0 pb-safe pt-1 text-center text-micro text-white/35">
        点击空白处或按 Esc 关闭 · 图片可滚动查看
      </p>
    </div>
  );
}