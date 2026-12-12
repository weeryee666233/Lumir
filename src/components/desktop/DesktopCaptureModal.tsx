/**
 * 桌面居中「随手记」纸面弹窗（⌘N）：
 * 保留原型里的 720px 暖纸书写质感，同时完整接入真实 CaptureBar 能力
 * （#标签联想、Enter 换行、⌘↵ 记下、放大写、AI 拆卡、连续记录不关窗或 Esc 关闭）。
 */

import { useApp, useCaptureDraft } from '@/app/store';
import { CaptureBar } from '@/components/CaptureBar';
import { Icon } from '@/components/Icon';

export function DesktopCaptureModal() {
  const { state, actions } = useApp();
  const { captureText } = useCaptureDraft();
  const open = state.ui.captureSheetOpen;

  if (!open) return null;

  const close = () => actions.setCaptureSheetOpen(false);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="随手记"
      data-desktop-capture-modal="true"
      className="fixed inset-0 z-[80] flex items-start justify-center pt-[min(12vh,108px)]"
    >
      <button
        type="button"
        aria-label="关闭随手记"
        onClick={close}
        className="animate-fade-in absolute inset-0 cursor-default bg-ink-950/25 backdrop-blur-[2px]"
      />
      <div className="animate-drop-in relative z-10 flex w-[min(700px,calc(100vw-48px))] max-h-[min(72vh,560px)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-float">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft bg-paper/60 px-4">
          <div className="flex items-center gap-2 text-caption text-ink-500">
            <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
            <span className="font-semibold text-ink-800">随手记</span>
            <span className="text-ink-300">·</span>
            <span className="text-micro text-ink-400">支持 #标题 / - 列表 / - [ ] 待办 / #标签</span>
          </div>
          <div className="flex items-center gap-2">
            {captureText.trim() ? (
              <button
                type="button"
                onClick={() => {
                  const draft = captureText.trim();
                  actions.setCaptureSheetOpen(false);
                  actions.openAiSheet({
                    scope: 'vault',
                    initialPrompt: `请把下面这段想法按主题拆成独立卡片，并给出建议归属的主库和 #标签：\n${draft}`,
                    autoSend: true,
                  });
                }}
                className="press inline-flex h-6 items-center gap-1 rounded-md bg-accent-50 px-2 text-[11px] font-medium text-accent-700 hover:bg-accent-100"
              >
                <Icon name="sparkles" className="h-3 w-3" />
                <span>AI 拆成卡片</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={close}
              aria-label="关闭随手记"
              className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05] hover:text-ink-800"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-3">
          <CaptureBar />
        </div>
      </div>
    </div>
  );
}
