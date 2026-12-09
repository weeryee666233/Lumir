/**
 * 剪贴板：优先异步 Clipboard API，失败时回退到隐藏 textarea + execCommand。
 *
 * 为什么需要回退：localhost 是安全上下文，但用户可能通过局域网 IP（手机访问电脑上的预览）
 * 打开应用，此时 navigator.clipboard 不可用；不能因为"复制 Markdown"这个高频动作报错。
 */

export async function writeClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }

  if (typeof document === 'undefined') throw new Error('当前环境不支持剪贴板');

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  try {
    textarea.select();
    const ok = document.execCommand('copy');
    if (!ok) throw new Error('浏览器不允许写入剪贴板');
  } finally {
    document.body.removeChild(textarea);
    active?.focus?.({ preventScroll: true });
  }
}