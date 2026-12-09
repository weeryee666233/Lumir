/**
 * 桌面平台快捷键文案辅助：
 * macOS 显示 `⌘` / `⇧` / `↵`，Windows / Linux 显示 `Ctrl+` / `Shift+` / `Enter`，
 * 避免在 Windows 桌面端满屏显示 macOS 独有的 `⌘` 符号。
 */

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');

export const isMacPlatform = IS_MAC;

/** 主修饰键符号：`⌘`（macOS）或 `Ctrl+`（Windows/Linux） */
export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

/** 组合快捷键文案，如 `modShortcut('K')` → `⌘K` / `Ctrl+K` */
export function modShortcut(key: string): string {
  return IS_MAC ? `⌘${key}` : `Ctrl+${key}`;
}

/** 带 Shift 的组合快捷键，如 `modShiftShortcut('J')` → `⌘⇧J` / `Ctrl+Shift+J` */
export function modShiftShortcut(key: string): string {
  return IS_MAC ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
}

/** 确认提交快捷键：`⌘↵` / `Ctrl+↵` */
export const MOD_ENTER = IS_MAC ? '⌘↵' : 'Ctrl+↵';

/** 探测当前是否运行在 Tauri 2 桌面原生壳内（浏览器预览 / Vitest 返回 false）。 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}
